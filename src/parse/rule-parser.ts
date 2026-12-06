/**
 * Разбор пожелания правилами, без внешней модели. Включается, когда ключа OpenRouter
 * нет или WISH_PARSER=rules: бот работает и на ноутбуке без доступа к модели.
 * На выходе тот же ParsedWish, что у разбора через Jev, поэтому подбор, цена и PNG общие.
 */

import type { Rules, Size, Wish } from '../domain/types.js';
import type { EngineQuery } from '../engine/compose.js';
import type { StockView } from '../pricing/stock-view.js';
import { deadlineIso, sizeForBudget, type ResolvedBudget } from './questions.js';
import type { RefinedWish } from './refine.js';
import { DEFAULT_BUDGET_KOP, parseContext, type ParsedWish, type WishParser } from './wish-parser.js';

const OCCASIONS: [RegExp, string][] = [
  [/учител|педагог|классн/, 'учителю'],
  [/мам/, 'маме'],
  [/свидан|девушк|любим/, 'свидание'],
  [/день рожд|\bдр\b|юбиле/, 'день рождения'],
  [/коллег|начальн|руковод/, 'коллеге'],
  [/свадьб/, 'свадьба'],
  [/извин|прост/, 'извинение'],
  [/8 марта|восьм/, '8 марта'],
];

const PALETTES: [RegExp, string][] = [
  [/нежн|пастел|светл|воздуш/, 'нежная'],
  [/ярк|сочн|летн|солнеч|весел/, 'яркая'],
  [/бел(ый|ое|ая|ых|ые|ом)|моно/, 'моно-белая'],
  [/романт|страст|красн/, 'романтичная'],
  [/сирен|лаванд|фиолет/, 'сиреневая'],
];

const MOOD: Record<string, string> = { нежная: 'tender', яркая: 'bright', романтичная: 'romantic', 'моно-белая': 'classic' };

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');
const stem = (w: string) => norm(w).replace(/(ами|ями|ого|его|ому|ему|ыми|ими|ых|их|ые|ие|ый|ий|ой|ая|яя|ое|ее|ую|юю|ов|ев|ей|ам|ям|ах|ях|ы|и|а|я|у|ю|е|о)$/, '');

const MULT = /^(к|т|тр|тыс|тыщ|тысяч)$|^(тыс|тыщ)/;

/** Сумма в рублях из найденного числа и хвоста после него: «3», «3 000», «3к», «3.5 тыс». */
function rubles(num: string, tail: string): number {
  const n = Number(num.replace(/\s/g, '').replace(',', '.'));
  if (!Number.isFinite(n)) return NaN;
  if (MULT.test(tail.trim())) return Math.round(n * 1000);
  return n > 0 && n < 50 ? Math.round(n * 1000) : Math.round(n);
}

export function parseBudget(text: string): ResolvedBudget {
  const t = norm(text).replace(/(\d)[\s ](?=\d{3}\b)/g, '$1');
  // \b в JS не видит границу кириллического слова, поэтому конец слова — через (?![а-я])
  const UNIT = '(к(?![а-я])|т(?![а-я])|тр(?![а-я])|тыс[а-я]*|тыщ[а-я]*|тысяч[а-я]*|₽|р(?![а-я])|руб[а-я]*)';
  const N = '(\\d+(?:[.,]\\d+)?)\\s*';
  const kinds: [RegExp, ResolvedBudget['kind']][] = [
    [new RegExp(`(?:до|не дороже|максимум|не больше|в пределах)\\s*${N}${UNIT}?(?![\\d:.])`), 'max'],
    [new RegExp(`(?:около|примерно|в районе|где-то|~)\\s*${N}${UNIT}?(?![\\d:.])`), 'about'],
    [new RegExp(`(?:^|\\s)от\\s*${N}${UNIT}?(?![\\d:.])`), 'min'],
    [new RegExp(`${N}${UNIT}`), 'max'],
  ];
  for (const [re, kind] of kinds) {
    const m = t.match(re);
    if (!m) continue;
    const rub = rubles(m[1], m[2] ?? '');
    if (!Number.isFinite(rub)) continue;
    if (rub === 0) return { kind: 'max', budgetMaxKop: 0, fromRub: 0, zero: true };
    if (kind === 'about') return { kind, budgetMaxKop: (rub + 250) * 100, fromRub: rub };
    if (kind === 'min') return { kind, budgetMaxKop: Math.round((rub * 1.5) / 100) * 100 * 100, fromRub: rub };
    return { kind: 'max', budgetMaxKop: rub * 100, fromRub: rub };
  }
  return { kind: 'none', budgetMaxKop: 0 };
}

export function parseDeadline(text: string, now: Date): string | undefined {
  const t = norm(text);
  const day = /послезавтра/.test(t) ? 'day_after' : /завтра/.test(t) ? 'tomorrow' : /сегодня/.test(t) ? 'today' : null;
  let h: number | undefined;
  let m = 0;
  const clock = t.match(/(?:^|[^\d])(\d{1,2})[:.](\d{2})(?!\d)/);
  const hourOnly = t.match(/к\s*(\d{1,2})\s*(?:час|утра|вечера|дня)?(?![\d:.])/);
  if (clock) {
    h = Number(clock[1]);
    m = Number(clock[2]);
  } else if (hourOnly) {
    h = Number(hourOnly[1]);
    if (/вечера/.test(t) && h < 12) h += 12;
  } else if (/утр/.test(t)) h = 9;
  else if (/обед|днем/.test(t)) h = 13;
  else if (/вечер/.test(t)) h = 19;
  if (h !== undefined && (h > 23 || m > 59)) h = undefined;
  const hour = h === undefined ? null : `hour${h}`;
  const quarter = h === undefined ? null : `q${String(Math.floor(m / 15) * 15).padStart(2, '0')}`;
  return deadlineIso(day, hour, quarter, now);
}

export class RuleWishParser implements WishParser {
  async parse(text: string, view: StockView, rules: Rules, now = new Date()): Promise<ParsedWish> {
    const t = norm(text);
    const ctx = parseContext(view, rules);
    const recognized: string[] = [];

    const occasion = OCCASIONS.find(([re]) => re.test(t))?.[1];
    const paletteRaw = PALETTES.find(([re]) => re.test(t))?.[1];
    const palette = paletteRaw && rules.palettes[paletteRaw] ? paletteRaw : undefined;

    const parsedBudget = parseBudget(text);
    const budget: ResolvedBudget =
      parsedBudget.kind === 'none' ? { kind: 'none', budgetMaxKop: DEFAULT_BUDGET_KOP } : parsedBudget;

    let size: Size = sizeForBudget(budget.budgetMaxKop);
    if (/маленьк|небольш|скромн|компактн/.test(t)) size = 'S';
    if (/больш|пышн|огромн|шикарн/.test(t)) size = 'L';

    const deadline = parseDeadline(text, now);

    // «без роз», «без желтого»: слово после «без» сверяем с видами и цветами склада
    const banned = [...t.matchAll(/без\s+([а-я-]+)/g)].map((x) => stem(x[1])).filter((s) => s.length >= 3);
    const excludedSpeciesIds: string[] = [];
    const exclude: string[] = [];
    for (const g of ctx.species) {
      const head = norm(g.label.split(/\s+/)[0]);
      if (banned.some((b) => head.startsWith(b) && b.length >= head.length - 2)) {
        excludedSpeciesIds.push(g.speciesId);
        exclude.push(g.label);
      }
    }
    const excludeColors = ctx.colors.filter((c) => banned.some((b) => b === stem(c) || b.startsWith(stem(c))));
    exclude.push(...excludeColors);

    const includeColors = palette === 'моно-белая' ? ctx.colors.filter((c) => norm(c).startsWith('бел')) : [];

    if (occasion) recognized.push(`повод: ${occasion}`);
    if (palette) recognized.push(`палитра ${palette}`);
    if (exclude.length) recognized.push(`без: ${exclude.join(', ')}`);

    const wish: Wish = { text, occasion, palette, size, budgetMaxKop: budget.budgetMaxKop, deadline, exclude };
    const query: EngineQuery = {
      size,
      density: /плотн|компактн/.test(t) ? 'compact' : 'airy',
      colorScheme: palette === 'моно-белая' ? 'monochrome' : 'any',
      mood: (palette && MOOD[palette]) || 'any',
      shape: 'round',
      includeColors,
      excludeColors,
      requiredSpeciesGroups: [],
      excludedSpeciesIds,
    };
    return { wish, query, recognized, decisionModel: 'правила', budget };
  }

  /** Уточнение фильтров разбирает только модель; без неё бот оставляет прежние варианты */
  async refine(): Promise<RefinedWish> {
    throw new Error('уточнение без модели принятия решений недоступно');
  }
}
