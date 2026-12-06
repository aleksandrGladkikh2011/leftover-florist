import type { PricedProposal, Proposal, ProposalLine, Role, Rules, Size, StemLot, Wish } from '../domain/types.js';
import { formatRub } from '../domain/types.js';
import { ageDays, handoverDaysFor, vaseDaysLeft, type StockView } from '../pricing/stock-view.js';
import { validateProposal } from '../pricing/validate.js';
import type { Llm } from './llm.js';

export interface ComposeResult {
  proposals: PricedProposal[];
  source: 'llm' | 'rules';
  attempts: number;
  rejected: string[];
}

const COUNTS: Record<Size, Record<Role, number>> = {
  S: { focal: 3, secondary: 2, filler: 1, greenery: 2 },
  M: { focal: 5, secondary: 4, filler: 2, greenery: 3 },
  L: { focal: 9, secondary: 6, filler: 3, greenery: 5 },
};
const ROLE_RU: Record<Role, string> = { focal: 'акцент', secondary: 'второстепенный', filler: 'заполнитель', greenery: 'зелень' };

function freeLots(wish: Wish, view: StockView, rules: Rules): StemLot[] {
  const handover = handoverDaysFor(wish.deadline, view.now);
  return [...view.lots.values()].filter((lot) => {
    const sp = view.species.get(lot.speciesId);
    if (!sp || view.free(lot.id) < 1) return false;
    return vaseDaysLeft(lot, sp, view.now, handover) >= rules.freshness.minVaseDaysAfterHandover;
  });
}

function stockTable(lots: StemLot[], wish: Wish, view: StockView): string {
  const handover = handoverDaysFor(wish.deadline, view.now);
  return lots
    .map((l) => {
      const sp = view.species.get(l.speciesId)!;
      return [
        l.id,
        sp.name,
        l.color,
        `${l.lengthCm} см`,
        `роль: ${ROLE_RU[sp.role]}`,
        `свободно ${view.free(l.id)}`,
        `возраст ${ageDays(l, view.now)} дн.`,
        `простоит после вручения ${vaseDaysLeft(l, sp, view.now, handover)} дн.`,
        `${formatRub(l.costKop)} за стебель`,
        sp.monoOnly ? 'ТОЛЬКО МОНОБУКЕТ' : '',
        sp.fragrant ? 'с запахом' : '',
      ]
        .filter(Boolean)
        .join(' | ');
    })
    .join('\n');
}

function rulesText(rules: Rules, wish: Wish): string {
  const s = rules.sizes[wish.size];
  return [
    `Размер ${wish.size}: цветков (акцент + второстепенные) от ${s.flowers[0]} до ${s.flowers[1]}, и число цветков нечётное.`,
    `Доли стеблей по ролям, %: ${Object.entries(rules.proportionsPct).map(([r, [a, b]]) => `${ROLE_RU[r as Role]} ${a}–${b}`).join(', ')}.`,
    `Хотя бы один акцент. Разброс длин цветков не больше ${rules.stemLengthSpreadCm} см.`,
    wish.palette ? `Палитра «${wish.palette}»: цвета не-зелени только из: ${rules.palettes[wish.palette].join(', ')}.` : 'Палитру выбери сам и держи не больше трёх цветов плюс зелень.',
    'Вид с пометкой ТОЛЬКО МОНОБУКЕТ нельзя смешивать с другими.',
    `Цена = себестоимость стеблей × ${rules.pricing.markup} + работа ${formatRub(s.labor)} + упаковка ${formatRub(s.wrap)}, округление вверх до ${formatRub(rules.pricing.roundTo)}. Цена не выше бюджета ${formatRub(wish.budgetMaxKop)}.`,
    'Роль в строке ставь как у вида. Количество не больше «свободно». Бери в первую очередь стебли постарше, если они проходят по свежести: мы продаём остатки.',
  ].join('\n');
}

interface LlmBouquet {
  name: string;
  idea: string;
  palette: string;
  lines: ProposalLine[];
  self_score: number;
}

const BOUQUET_SCHEMA = {
  type: 'object',
  properties: {
    bouquets: {
      type: 'array',
      minItems: 1,
      maxItems: 3,
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'короткое название букета по-русски, 2–3 слова' },
          idea: { type: 'string', description: 'замысел одной фразой: что в фокусе, как переходит цвет' },
          palette: { type: 'string' },
          lines: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                lotId: { type: 'string' },
                qty: { type: 'integer', minimum: 1 },
                role: { type: 'string', enum: ['focal', 'secondary', 'filler', 'greenery'] },
              },
              required: ['lotId', 'qty', 'role'],
            },
          },
          self_score: { type: 'integer', minimum: 1, maximum: 5, description: 'оценка старшего флориста: фокус, цветовой переход, фактуры, силуэт' },
        },
        required: ['name', 'idea', 'palette', 'lines', 'self_score'],
      },
    },
  },
  required: ['bouquets'],
};

const SYSTEM =
  'Ты опытный флорист мастерской. Собираешь букеты только из свободных стеблей, которые тебе перечислили. ' +
  'Сначала придумай замысел: что в фокусе, как переходит цвет, где лёгкость. Потом состав. ' +
  'Строго соблюдай правила: код всё равно проверит каждое правило и вернёт ошибки. ' +
  'Оцени каждый вариант как старший флорист по шкале 1–5 и не предлагай то, что сам оценил ниже 4.';

export async function compose(wish: Wish, view: StockView, rules: Rules, llm?: Llm): Promise<ComposeResult> {
  const lots = freeLots(wish, view, rules);
  const valid: PricedProposal[] = [];
  const rejected: string[] = [];
  let attempts = 0;

  if (llm && lots.length) {
    let feedback = '';
    for (attempts = 1; attempts <= 3 && valid.length < 3; attempts++) {
      try {
        const out = await llm.tool<{ bouquets: LlmBouquet[] }>({
          system: SYSTEM,
          name: 'submit_bouquets',
          description: 'Три варианта букета',
          schema: BOUQUET_SCHEMA,
          maxTokens: 2500,
          user: [
            `Пожелание покупателя: ${wish.text}`,
            `Разобрано: ${JSON.stringify({ occasion: wish.occasion, palette: wish.palette, size: wish.size, budget: formatRub(wish.budgetMaxKop), deadline: wish.deadline, exclude: wish.exclude })}`,
            '',
            'Правила магазина:',
            rulesText(rules, wish),
            '',
            'Свободные стебли:',
            stockTable(lots, wish, view),
            '',
            valid.length ? `Уже приняты варианты: ${valid.map((v) => v.name).join(', ')}. Нужно ещё ${3 - valid.length}, не повторяй их.` : `Нужно ${3 - valid.length} разных варианта.`,
            feedback,
          ].join('\n'),
        });
        const errs: string[] = [];
        for (const b of out.bouquets ?? []) {
          if (valid.length >= 3) break;
          if (b.self_score < 4) {
            rejected.push(`${b.name}: самооценка ${b.self_score}`);
            continue;
          }
          const r = validateProposal({ name: b.name, idea: b.idea, palette: b.palette, lines: b.lines }, wish, view, rules);
          if (r.ok && r.priced && !valid.some((v) => sameLines(v, r.priced!))) valid.push(r.priced);
          else if (!r.ok) {
            errs.push(`Вариант «${b.name}»: ${r.errors.join(' ')}`);
            rejected.push(`${b.name}: ${r.errors.join(' ')}`);
          }
        }
        feedback = errs.length ? `Код отклонил варианты, исправь:\n${errs.join('\n')}` : '';
      } catch (e) {
        rejected.push(`модель: ${(e as Error).message}`);
        break;
      }
    }
    if (valid.length) return { proposals: valid, source: 'llm', attempts, rejected };
  }

  return { proposals: composeByRules(wish, view, rules, lots), source: 'rules', attempts, rejected };
}

function sameLines(a: Proposal, b: Proposal): boolean {
  const k = (p: Proposal) => p.lines.map((l) => `${l.lotId}x${l.qty}`).sort().join(',');
  return k(a) === k(b);
}

// Запасной сборщик на правилах: перебор сочетаний, старые стебли в приоритете
export function composeByRules(wish: Wish, view: StockView, rules: Rules, lots = freeLots(wish, view, rules)): PricedProposal[] {
  const counts = COUNTS[wish.size];
  const byRole = (role: Role) =>
    lots
      .filter((l) => view.species.get(l.speciesId)!.role === role && !view.species.get(l.speciesId)!.monoOnly)
      .sort((a, b) => ageDays(b, view.now) - ageDays(a, view.now));
  const focal = byRole('focal').filter((l) => view.free(l.id) >= counts.focal);
  const secondary = byRole('secondary').filter((l) => view.free(l.id) >= counts.secondary);
  const filler = [undefined, ...byRole('filler').filter((l) => view.free(l.id) >= counts.filler)];
  const greenery = byRole('greenery').filter((l) => view.free(l.id) >= counts.greenery);

  const found: { p: PricedProposal; score: number }[] = [];
  for (const f of focal)
    for (const s of secondary)
      for (const fi of filler)
        for (const g of greenery) {
          const lines: ProposalLine[] = [
            { lotId: f.id, qty: counts.focal, role: 'focal' },
            { lotId: s.id, qty: counts.secondary, role: 'secondary' },
            ...(fi ? [{ lotId: fi.id, qty: counts.filler, role: 'filler' as Role }] : []),
            { lotId: g.id, qty: counts.greenery + (fi ? 0 : counts.filler), role: 'greenery' },
          ];
          const fs = view.species.get(f.speciesId)!.name.toLowerCase();
          const ss = view.species.get(s.speciesId)!.name.toLowerCase();
          const p: Proposal = {
            name: `${capital(fs)} и ${ss}`,
            idea: `${capital(fs)} ${f.color} в центре, ${ss} ${s.color} вокруг${fi ? ', ' + view.species.get(fi.speciesId)!.name.toLowerCase() + ' для лёгкости' : ''}.`,
            palette: wish.palette ?? 'по остаткам',
            lines,
          };
          const r = validateProposal(p, wish, view, rules);
          if (r.ok && r.priced) {
            const age = lines.reduce((sum, l) => sum + ageDays(view.lots.get(l.lotId)!, view.now) * l.qty, 0);
            found.push({ p: r.priced, score: age });
          }
        }
  found.sort((a, b) => b.score - a.score);
  const out: PricedProposal[] = [];
  const usedFocal = new Set<string>();
  for (const { p } of found) {
    const fl = p.lines[0].lotId;
    if (usedFocal.has(fl)) continue;
    usedFocal.add(fl);
    out.push(p);
    if (out.length === 3) break;
  }
  return out;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface Substitute {
  proposal: PricedProposal;
  note: string;
}

// Замена недостающей партии: та же роль и цветовое семейство, в рамках бюджета, с проверкой всех правил
export function findSubstitutes(p: PricedProposal, missingLotId: string, wish: Wish, view: StockView, rules: Rules): { options: Substitute[]; rejected: string[] } {
  const missing = view.lots.get(missingLotId);
  const line = p.lines.find((l) => l.lotId === missingLotId);
  if (!missing || !line) return { options: [], rejected: [] };
  const role = view.species.get(missing.speciesId)!.role;
  const rejected: string[] = [];
  const options: Substitute[] = [];
  const candidates = freeLots(wish, view, rules).filter(
    (l) => l.id !== missingLotId && view.species.get(l.speciesId)!.role === role && !view.species.get(l.speciesId)!.monoOnly && !p.lines.some((x) => x.lotId === l.id),
  );
  candidates.sort((a, b) => Number(b.colorFamily === missing.colorFamily) - Number(a.colorFamily === missing.colorFamily));
  for (const c of candidates) {
    for (const qty of [line.qty, line.qty + 1, line.qty - 1].filter((q) => q > 0)) {
      const lines = p.lines.map((l) => (l.lotId === missingLotId ? { ...l, lotId: c.id, qty } : l));
      const cand: Proposal = { name: p.name, idea: p.idea, palette: p.palette, lines };
      const sp = view.species.get(c.speciesId)!;
      const r = validateProposal(cand, wish, view, rules);
      if (r.ok && r.priced && preservesSubstitutionConstraints(lines, wish, view)) {
        const diff = r.priced.price.totalKop - p.price.totalKop;
        const same = c.colorFamily === missing.colorFamily;
        options.push({
          proposal: r.priced,
          note: `${sp.name} ${c.color} × ${qty}: ${same ? 'тот же цвет' : `цвет ${c.color}`}, та же роль${sp.fragrant ? ', с заметным ароматом' : ''}; ${diff === 0 ? 'цена та же' : diff > 0 ? `дороже на ${formatRub(diff)}` : `дешевле на ${formatRub(-diff)}`}.`,
        });
        break;
      } else if (r.errors.length) {
        rejected.push(`${sp.name} ${c.color} × ${qty}: ${r.errors[0]}`);
      }
    }
    if (options.length >= 2) break;
  }
  options.sort((a, b) => Math.abs(a.proposal.price.totalKop - p.price.totalKop) - Math.abs(b.proposal.price.totalKop - p.price.totalKop));
  return { options, rejected };
}

function preservesSubstitutionConstraints(lines: ProposalLine[], wish: Wish, view: StockView): boolean {
  const includeColors = wish.includeColors ?? [];
  if (
    includeColors.length &&
    lines.some((candidateLine) => {
      const lot = view.lots.get(candidateLine.lotId);
      const species = lot ? view.species.get(lot.speciesId) : undefined;
      return Boolean(
        lot &&
          species &&
          (species.role === 'focal' || species.role === 'secondary') &&
          !includeColors.includes(lot.color),
      );
    })
  ) {
    return false;
  }
  return (wish.requiredSpeciesGroups ?? []).every((group) => lines.some((candidateLine) => group.includes(candidateLine.lotId)));
}
