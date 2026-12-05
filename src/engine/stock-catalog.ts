/**
 * Каталог подборщика из фактического склада проекта.
 * Одна позиция каталога — складская партия (`stem_lots`), потому что цвет и свободный
 * остаток живут на партии, а не на виде. Свободный остаток — `StockView.free`, то есть
 * количество минус живые резервы.
 */

import type { Rules, Role, Species, StemLot } from '../domain/types.js';
import type { StockView } from '../pricing/stock-view.js';
import { accentHsl, hexToHsl, shadeHsl } from './color.js';
import { visualsFor, type SpeciesVisuals } from './visuals.js';

export type EngineRole = 'focal' | 'secondary' | 'foliage';

/**
 * Роли проекта в роли подборщика. Правила флориста считают цветками только акцент и
 * второстепенные, поэтому заполнитель (гипсофила, хамелациум) идёт в лёгкую третью роль:
 * в букете он занимает место зелени, а не цветка.
 */
export const PROJECT_TO_ENGINE_ROLE: Record<Role, EngineRole> = {
  focal: 'focal',
  secondary: 'secondary',
  filler: 'foliage',
  greenery: 'foliage',
};

export interface CatalogEntry {
  /** id партии: по нему ProposalLine и ссылается на конкретный остаток */
  id: string;
  speciesId: string;
  name: string;
  latinName: string;
  role: EngineRole;
  monoOnly: boolean;
  stockQty: number;
  reservedQty: number;
  costPrice: number;
  retailPrice: number;
  colorHsl: [number, number, number];
  secondaryColorHsl: [number, number, number];
  accentColorHsl: [number, number, number];
  colorName: string;
  accentColorName: string | null;
  moodTags: string[];
  waterGroup: string;
  incompatibleWith: string[];
  headRadiusCm: number;
  headHeightCm: number;
  stemLengthCm: number;
  stemThicknessCm: number;
  droopFactor: number;
  archetype: SpeciesVisuals['archetype'];
  archetypeParams: Record<string, unknown>;
  leafSpec?: SpeciesVisuals['leafSpec'];
}

export interface StockCatalog {
  entries: CatalogEntry[];
  byLotId: Map<string, CatalogEntry>;
}

/**
 * Собирает каталог подборщика. Цена позиции — себестоимость стебля с наценкой проекта:
 * так подборщик сравнивает состав с бюджетом теми же деньгами, что и `priceProposal`,
 * а окончательную цену всё равно считает `price`.
 */
export function buildStockCatalog(view: StockView, rules: Rules): StockCatalog {
  const entries: CatalogEntry[] = [];
  for (const lot of [...view.lots.values()]) {
    const species = view.species.get(lot.speciesId);
    if (!species) continue;
    const visual = visualsFor(species.id);
    if (!visual) throw new Error(`Нет визуальных параметров для вида ${species.id} (партия ${lot.id})`);
    const free = view.free(lot.id);
    const color = hexToHsl(lot.hex);
    entries.push({
      id: lot.id,
      speciesId: lot.speciesId,
      name: `${species.name} ${lot.color}`,
      latinName: species.id,
      role: PROJECT_TO_ENGINE_ROLE[species.role],
      monoOnly: Boolean(species.monoOnly),
      stockQty: free,
      reservedQty: 0,
      costPrice: lot.costKop,
      retailPrice: Math.round(lot.costKop * rules.pricing.markup),
      colorHsl: color,
      secondaryColorHsl: shadeHsl(color, -10, -6),
      accentColorHsl: accentHsl(color),
      colorName: lot.color,
      accentColorName: null,
      moodTags: [...visual.moodTags],
      waterGroup: 'default',
      incompatibleWith: [],
      headRadiusCm: visual.headRadiusCm,
      headHeightCm: visual.headHeightCm,
      stemLengthCm: lot.lengthCm,
      stemThicknessCm: visual.stemThicknessCm,
      droopFactor: visual.droopFactor,
      archetype: visual.archetype,
      archetypeParams: { ...visual.archetypeParams },
      leafSpec: visual.leafSpec,
    });
  }
  return { entries, byLotId: new Map(entries.map((e) => [e.id, e])) };
}

/** Виды склада, сгруппированные по названию: «розы» — все партии роз. */
export function speciesGroups(species: Map<string, Species>, lots: Map<string, StemLot>): {
  key: string;
  label: string;
  speciesId: string;
  lotIds: string[];
}[] {
  const bySpecies = new Map<string, string[]>();
  for (const lot of lots.values()) bySpecies.set(lot.speciesId, [...(bySpecies.get(lot.speciesId) ?? []), lot.id]);
  return [...bySpecies.entries()]
    .map(([speciesId, lotIds]) => {
      const sp = species.get(speciesId);
      return { key: speciesId, label: (sp?.name ?? speciesId).toLowerCase(), speciesId, lotIds };
    })
    .filter((g) => g.lotIds.length > 0);
}
