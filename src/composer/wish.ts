import type { Rules, Size, Wish } from '../domain/types.js';
import type { Llm } from './llm.js';

const PALETTE_WORDS: [RegExp, string][] = [
  [/нежн|пастел|светл/i, 'нежная'],
  [/ярк|сочн|летн|солнеч/i, 'яркая'],
  [/бел[оы]|моно/i, 'моно-белая'],
  [/романт|любим|свидан|красн/i, 'романтичная'],
  [/сирен|лаванд|фиолет/i, 'сиреневая'],
];

function nextDayAt(now: Date, h: number, m: number, plusDays: number): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + plusDays, h, m);
  return d.toISOString();
}

// Разбор без модели: запасной путь и подстраховка
export function parseWishHeuristic(text: string, now = new Date()): Wish {
  const t = text.toLowerCase();
  let budgetMaxKop = 500000;
  const m = t.match(/до\s*(\d[\d\s]*)\s*(к|тыс|т\.)?/);
  if (m) {
    let n = Number(m[1].replace(/\s/g, ''));
    if (m[2]) n *= 1000;
    if (n > 0) budgetMaxKop = n * 100;
  }
  const palette = PALETTE_WORDS.find(([re]) => re.test(t))?.[1];
  let size: Size = budgetMaxKop >= 1_000_000 ? 'L' : budgetMaxKop >= 550_000 ? 'M' : 'S';
  if (/маленьк|небольш|скромн/.test(t)) size = 'S';
  if (/больш|пышн|огромн/.test(t)) size = 'L';
  const time = t.match(/(\d{1,2})[:.](\d{2})/);
  const h = time ? Number(time[1]) : 12;
  const min = time ? Number(time[2]) : 0;
  const deadline = /послезавтра/.test(t)
    ? nextDayAt(now, h, min, 2)
    : /завтра/.test(t)
      ? nextDayAt(now, h, min, 1)
      : time
        ? nextDayAt(now, h, min, 0)
        : undefined;
  const exclude = [...t.matchAll(/без\s+([а-яё]+)/g)].map((x) => x[1]).filter((w) => !['запаха'].includes(w));
  const occasion = /учител/.test(t)
    ? 'учителю'
    : /мам/.test(t)
      ? 'маме'
      : /свидан|девушк/.test(t)
        ? 'свидание'
        : /день рожд|др\b/.test(t)
          ? 'день рождения'
          : /коллег/.test(t)
            ? 'коллеге'
            : undefined;
  return { text, occasion, palette, size, budgetMaxKop, deadline, exclude };
}

export async function parseWish(text: string, rules: Rules, llm: Llm | undefined, now = new Date()): Promise<Wish> {
  const base = parseWishHeuristic(text, now);
  if (!llm) return base;
  try {
    const out = await llm.tool<{
      occasion?: string;
      palette?: string;
      size?: Size;
      budget_rub?: number;
      deadline_iso?: string;
      exclude?: string[];
    }>({
      system:
        'Ты разбираешь пожелание покупателя цветочной мастерской в структуру. Не выдумывай: если чего-то нет в тексте, не заполняй поле. ' +
        `Палитры магазина: ${Object.keys(rules.palettes).join(', ')}. Размеры: S (5–7 цветков), M (9–11), L (15–21). ` +
        `Сейчас ${now.toISOString()} (часовой пояс покупателя Москва, UTC+3).`,
      user: text,
      name: 'set_wish',
      description: 'Структура пожелания',
      schema: {
        type: 'object',
        properties: {
          occasion: { type: 'string', description: 'повод: учителю, маме, свидание, день рождения…' },
          palette: { type: 'string', enum: Object.keys(rules.palettes) },
          size: { type: 'string', enum: ['S', 'M', 'L'] },
          budget_rub: { type: 'number', description: 'максимальный бюджет в рублях' },
          deadline_iso: { type: 'string', description: 'к какому времени нужен букет, ISO 8601 с часовым поясом' },
          exclude: { type: 'array', items: { type: 'string' }, description: 'что нельзя: виды цветов или цвета' },
        },
      },
    });
    return {
      text,
      occasion: out.occasion ?? base.occasion,
      palette: out.palette && rules.palettes[out.palette] ? out.palette : base.palette,
      size: out.size ?? base.size,
      budgetMaxKop: out.budget_rub ? Math.round(out.budget_rub * 100) : base.budgetMaxKop,
      deadline: out.deadline_iso ?? base.deadline,
      exclude: out.exclude?.length ? out.exclude : base.exclude,
    };
  } catch {
    return base;
  }
}
