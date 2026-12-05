import type { PricedProposal, Proposal, Role, Rules, Wish } from '../domain/types.js';
import { formatRub } from '../domain/types.js';
import { priceProposal } from './price.js';
import { handoverDaysFor, vaseDaysLeft, type StockView } from './stock-view.js';

const ROLES: Role[] = ['focal', 'secondary', 'filler', 'greenery'];
const ROLE_RU: Record<Role, string> = {
  focal: 'акцент',
  secondary: 'второстепенные',
  filler: 'заполнитель',
  greenery: 'зелень',
};

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  priced?: PricedProposal;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Совпадение целым словом, без основ: «без роз» запрещает розы, но не розовый цвет
 * у гвоздики и герберы. Запрет приходит из разбора пожелания готовым названием вида
 * или цвета, поэтому угадывать окончания не нужно.
 */
function excluded(wish: Wish, ...words: string[]): string | undefined {
  const hay = words.join(' ').toLowerCase();
  return wish.exclude.find((x) => {
    const term = x.trim().toLowerCase();
    if (!term) return false;
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(term)}(?=$|[^\\p{L}\\p{N}])`, 'u');
    return re.test(hay);
  });
}

export function validateProposal(p: Proposal, wish: Wish, view: StockView, rules: Rules): ValidationResult {
  const errors: string[] = [];
  const handover = handoverDaysFor(wish.deadline, view.now);
  const byRole: Record<Role, number> = { focal: 0, secondary: 0, filler: 0, greenery: 0 };
  const flowering: number[] = [];
  let total = 0;
  let vaseDays = Infinity;
  let hasMono = false;

  if (!p.lines.length) errors.push('Пустой состав.');

  const usedPerLot = new Map<string, number>();
  for (const line of p.lines) {
    usedPerLot.set(line.lotId, (usedPerLot.get(line.lotId) ?? 0) + line.qty);
  }

  for (const line of p.lines) {
    const lot = view.lots.get(line.lotId);
    if (!lot) {
      errors.push(`Партии ${line.lotId} нет на складе.`);
      continue;
    }
    const sp = view.species.get(lot.speciesId);
    if (!sp) {
      errors.push(`Неизвестный вид у партии ${lot.id}.`);
      continue;
    }
    if (!Number.isInteger(line.qty) || line.qty < 1) errors.push(`${sp.name} (${lot.id}): количество должно быть целым и больше нуля.`);
    const free = view.free(lot.id);
    if ((usedPerLot.get(lot.id) ?? 0) > free) {
      errors.push(`${sp.name} ${lot.color} (${lot.id}): нужно ${usedPerLot.get(lot.id)}, свободно ${free}.`);
    }
    const role = sp.role;
    byRole[role] += line.qty;
    total += line.qty;
    if (role === 'focal' || role === 'secondary') flowering.push(lot.lengthCm);
    if (sp.monoOnly) hasMono = true;

    const ex = excluded(wish, sp.name, lot.color);
    if (ex) errors.push(`${sp.name} ${lot.color}: покупатель просил без «${ex}».`);

    if (role !== 'greenery' && wish.palette && rules.palettes[wish.palette]) {
      if (!rules.palettes[wish.palette].includes(lot.colorFamily)) {
        errors.push(`${sp.name} ${lot.color}: цвет не входит в палитру «${wish.palette}».`);
      }
    }
    if (wish.occasion) {
      const avoid = Object.entries(rules.occasionAvoid).find(([k]) => wish.occasion!.toLowerCase().includes(k));
      if (avoid && avoid[1].includes(lot.colorFamily)) {
        errors.push(`${sp.name} ${lot.color}: магазин не использует этот цвет для повода «${avoid[0]}».`);
      }
    }
    vaseDays = Math.min(vaseDays, vaseDaysLeft(lot, sp, view.now, handover));
  }

  if (hasMono && new Set(p.lines.map((l) => view.lots.get(l.lotId)?.speciesId)).size > 1) {
    errors.push('Нарцисс выделяет сок, от которого вянут соседи: его можно только в монобукет.');
  }

  const flowers = byRole.focal + byRole.secondary;
  const sizeRule = rules.sizes[wish.size];
  if (flowers < sizeRule.flowers[0] || flowers > sizeRule.flowers[1]) {
    errors.push(`Цветков (акцент + второстепенные) ${flowers}, для размера ${wish.size} нужно от ${sizeRule.flowers[0]} до ${sizeRule.flowers[1]}.`);
  }
  if (flowers < rules.oddCount.until && flowers % 2 === 0 && flowers > 0) {
    errors.push(`Цветков ${flowers} — чётное число, в России так дарят только на похороны. Нужно ${flowers - 1} или ${flowers + 1}.`);
  }
  if (byRole.focal < 1) errors.push('Нет ни одного цветка-акцента.');

  if (total > 0) {
    for (const role of ROLES) {
      const pct = (byRole[role] / total) * 100;
      const [lo, hi] = rules.proportionsPct[role];
      if (pct < lo - 0.01 || pct > hi + 0.01) {
        errors.push(`Доля роли «${ROLE_RU[role]}» ${Math.round(pct)}%, нужно ${lo}–${hi}%.`);
      }
    }
  }

  if (flowering.length > 1) {
    const spread = Math.max(...flowering) - Math.min(...flowering);
    if (spread > rules.stemLengthSpreadCm) {
      errors.push(`Разброс длин цветков ${spread} см, допустимо до ${rules.stemLengthSpreadCm} см.`);
    }
  }

  if (Number.isFinite(vaseDays) && vaseDays < rules.freshness.minVaseDaysAfterHandover) {
    errors.push(`Букет простоит около ${Math.max(vaseDays, 0)} дн. после вручения, нужно не меньше ${rules.freshness.minVaseDaysAfterHandover}. Замените самые старые стебли.`);
  }

  const price = priceProposal(p, wish.size, view, rules);
  if (price.totalKop > wish.budgetMaxKop) {
    errors.push(`Цена ${formatRub(price.totalKop)} выше бюджета ${formatRub(wish.budgetMaxKop)}: уберите стебель или возьмите подешевле.`);
  }

  const priced: PricedProposal = { ...p, price, vaseDays: Number.isFinite(vaseDays) ? vaseDays : 0, flowers };
  return { ok: errors.length === 0, errors, priced };
}
