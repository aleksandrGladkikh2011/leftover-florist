/**
 * Часть каталога из прототипа last-bouquet-engine, нужная подборщику и 3D-сцене:
 * роли прототипа, архетипы головок и правила совместимости в одной воде.
 * Готовый каталог видов проект не берёт из прототипа: он собирается из складских партий
 * (см. src/engine/stock-catalog.ts), визуальные параметры вида — из src/engine/visuals.ts.
 */

export const FLOWER_ROLES = /** @type {const} */ ({
  FOCAL: 'focal',
  SECONDARY: 'secondary',
  FOLIAGE: 'foliage',
});

export const ARCHETYPES = /** @type {const} */ ({
  CORONA_STAR: 'CoronaStar',
  LAYERED_SPIRAL_CUP: 'LayeredSpiralCup',
  CLOSED_GOBLET: 'ClosedGoblet',
  RADIAL_DISK: 'RadialDisk',
  CLUSTER_BRANCH: 'ClusterBranch',
});

/**
 * Копия каталога для пересборки: остатки меняются в ходе диалога.
 * @param {import('./catalog.js').FlowerSpeciesMeta[]} catalog
 */
export function cloneCatalog(catalog = []) {
  return catalog.map((item) => ({
    ...item,
    archetypeParams: { ...item.archetypeParams },
    moodTags: [...(item.moodTags ?? [])],
    incompatibleWith: [...(item.incompatibleWith ?? [])],
    colorHsl: [...item.colorHsl],
    secondaryColorHsl: [...item.secondaryColorHsl],
    accentColorHsl: [...item.accentColorHsl],
  }));
}

/** Свободный остаток позиции каталога. */
export function getAvailableQty(item) {
  return Math.max(0, (item?.stockQty ?? 0) - (item?.reservedQty ?? 0));
}

/**
 * Совместимость в одной воде. Проект знает про нарцисс: его сок губит соседей,
 * поэтому вид с пометкой monoOnly не ставится ни с чем.
 */
export function areSpeciesWaterCompatible(a, b) {
  if (!a || !b) return false;
  if (a.monoOnly || b.monoOnly) return false;
  if (a.id === b.id) return true;
  if ((a.incompatibleWith ?? []).includes(b.id) || (b.incompatibleWith ?? []).includes(a.id)) return false;
  if (a.waterGroup && b.waterGroup && a.waterGroup !== b.waterGroup) {
    return a.waterGroup === 'default' || b.waterGroup === 'default';
  }
  return true;
}

/** Позиция каталога по id. */
export function getSpeciesById(catalog, speciesId) {
  return catalog.find((item) => item.id === speciesId) ?? null;
}
