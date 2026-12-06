import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Подключённая мастерская: своя база и свой порт кабинета */
export interface ShopRecord {
  id: string;
  name: string;
  dbPath: string;
  port: number;
  createdAt: string;
}

/** Реестр мастерских платформы в JSON-файле рядом с базами (не в git) */
export class ShopRegistry {
  constructor(private file: string) {}

  list(): ShopRecord[] {
    if (!existsSync(this.file)) return [];
    return JSON.parse(readFileSync(this.file, 'utf8')) as ShopRecord[];
  }

  private save(shops: ShopRecord[]) {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(shops, null, 2));
  }

  add(rec: Omit<ShopRecord, 'createdAt'>): ShopRecord {
    const shops = this.list();
    if (shops.some((s) => s.id === rec.id)) throw new Error(`мастерская ${rec.id} уже есть`);
    const full = { ...rec, createdAt: new Date().toISOString() };
    this.save([...shops, full]);
    return full;
  }

  /** Следующий свободный порт кабинета после занятых */
  nextPort(base: number): number {
    const used = this.list().map((s) => s.port);
    return used.length ? Math.max(base, ...used) + 1 : base;
  }
}

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** Короткий латинский id из названия: «Пион на Арбате» → pion-na-arbate */
export function shopSlug(name: string, taken: string[]): string {
  const base =
    name
      .toLowerCase()
      .split('')
      .map((c) => TRANSLIT[c] ?? c)
      .join('')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'shop';
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}
