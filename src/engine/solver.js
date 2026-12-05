import {
  areSpeciesWaterCompatible,
  cloneCatalog,
  getAvailableQty,
  getSpeciesById,
} from './catalog.js';

/**
 * Дефолтные параметры запроса покупателя.
 * @type {Required<BouquetQuery>}
 */
export const DEFAULT_QUERY = {
  budgetMax: 2500,
  minPrice: 800,
  sizeTier: 'M',
  density: 'airy',
  colorScheme: 'analogous',
  mood: 'any',
  shape: 'round',
  pinnedSpeciesIds: [],
  excludedSpeciesIds: [],
  requiredSpeciesGroups: [],
  includeColors: [],
  excludeColors: [],
};

/**
 * @typedef {Object} BouquetQuery
 * @property {number} [budgetMax]
 * @property {number} [minPrice]
 * @property {'S'|'M'|'L'} [sizeTier]
 * @property {'airy'|'compact'} [density]
 * @property {'monochrome'|'analogous'|'complementary'|'triad'|'any'} [colorScheme]
 * @property {'any'|'tender'|'spring'|'bright'|'classic'|'warm'|'romantic'|'airy'} [mood]
 * @property {'round'|'triangle'|'crescent'|'free'} [shape]
 * @property {string[]} [pinnedSpeciesIds]
 * @property {string[]} [excludedSpeciesIds]
 * @property {string[][]} [requiredSpeciesGroups] в букете есть хотя бы один вид из каждой группы («розы» — обе розы каталога)
 * @property {string[]} [includeColors] основной цвет каждого цветущего вида из этого списка; зелень и наполнитель не проверяются
 * @property {string[]} [excludeColors] ни у одного вида основной или акцентный цвет не из этого списка
 */

/**
 * Угловое расстояние между оттенками на цветовом круге HSL (в градусах 0..180).
 * @param {number} h1
 * @param {number} h2
 * @returns {number}
 */
export function hueDistance(h1, h2) {
  const diff = Math.abs(((h1 % 360) + 360) % 360 - (((h2 % 360) + 360) % 360));
  return Math.min(diff, 360 - diff);
}

/**
 * Определяет, является ли оттенок нейтрально-светлым (белый / кремовый).
 * @param {[number, number, number]} hsl
 * @returns {boolean}
 */
export function isNeutralLightColor(hsl) {
  const [, s, l] = hsl;
  return s <= 26 || l >= 92;
}

/**
 * Проверяет совместимость кандидата с опорным главным цветком по схеме HSL.
 * @param {import('./catalog.js').FlowerSpeciesMeta} focalSpecies
 * @param {import('./catalog.js').FlowerSpeciesMeta} candidateSpecies
 * @param {string} scheme
 * @returns {{ ok: boolean, quality: number }}
 */
export function checkColorHarmony(focalSpecies, candidateSpecies, scheme = 'analogous') {
  if (!focalSpecies || !candidateSpecies) return { ok: false, quality: 0 };
  if (candidateSpecies.role === 'foliage') return { ok: true, quality: 0.92 };
  if (candidateSpecies.id === focalSpecies.id) return { ok: true, quality: 1.0 };

  if (scheme === 'any') return { ok: true, quality: 0.82 };

  const focalNeutral = isNeutralLightColor(focalSpecies.colorHsl);
  const candNeutral = isNeutralLightColor(candidateSpecies.colorHsl);

  if (focalNeutral || candNeutral) {
    // Нейтральный белый/кремовый сочетается с любой палитрой,
    // но при строгом монохроме получает чуть меньше баллов, чем точное совпадение тона.
    return { ok: true, quality: scheme === 'monochrome' ? 0.86 : 0.92 };
  }

  const d = hueDistance(focalSpecies.colorHsl[0], candidateSpecies.colorHsl[0]);

  if (scheme === 'monochrome') {
    if (d <= 22) return { ok: true, quality: 1.0 - (d / 28) * 0.25 };
    return { ok: false, quality: 0 };
  }

  if (scheme === 'analogous') {
    if (d <= 55) return { ok: true, quality: 1.0 - (d / 75) * 0.25 };
    return { ok: false, quality: 0 };
  }

  if (scheme === 'complementary') {
    const compDist = Math.abs(d - 180);
    if (compDist <= 42) return { ok: true, quality: 1.0 - (compDist / 55) * 0.2 };
    if (d <= 24) return { ok: true, quality: 0.78 };
    return { ok: false, quality: 0 };
  }

  if (scheme === 'triad') {
    const triadDist = Math.abs(d - 120);
    if (triadDist <= 38) return { ok: true, quality: 1.0 - (triadDist / 50) * 0.2 };
    if (d <= 24) return { ok: true, quality: 0.78 };
    return { ok: false, quality: 0 };
  }

  return { ok: true, quality: 0.8 };
}

/**
 * Вычисляет квоты стеблей по ролям для размера (S/M/L) и плотности (airy/compact).
 * Гарантирует нечётное количество цветущих стеблей (focal + secondary).
 * @param {'S'|'M'|'L'} sizeTier
 * @param {'airy'|'compact'} density
 */
export function computeRoleQuotas(sizeTier = 'M', density = 'airy') {
  // Адаптация под правила проекта (data/rules.json): размер задаёт число цветков
  // focal + secondary в диапазонах S 5–7, M 9–11, L 15–21, число цветков нечётное,
  // доли ролей по стеблям укладываются в proportionsPct.
  const table = {
    S: {
      airy: { total: 7, focal: 2, secondary: 3, foliage: 2 },
      compact: { total: 9, focal: 3, secondary: 4, foliage: 2 },
    },
    M: {
      airy: { total: 13, focal: 4, secondary: 5, foliage: 4 },
      compact: { total: 15, focal: 5, secondary: 6, foliage: 4 },
    },
    L: {
      airy: { total: 19, focal: 5, secondary: 10, foliage: 4 },
      compact: { total: 23, focal: 7, secondary: 10, foliage: 6 },
    },
  };

  const tier = table[sizeTier] ?? table.M;
  const base = tier[density] ?? tier.airy;
  return {
    ...base,
    flowerStemCount: base.focal + base.secondary,
  };
}

/**
 * Возвращает список допустимых вариантов распределения квот (начинается с точной квоты).
 * Позволяет находить состав при жестком бюджете или нехватке остатков, не нарушая нечётность.
 */
function buildQuotaVariants(baseQuota) {
  const variants = [{ ...baseQuota, penalty: 0 }];

  // Вариант со сдвигом от дорогих focal к secondary с сохранением точной суммы цветущих стеблей
  if (baseQuota.focal >= 2) {
    variants.push({
      total: baseQuota.total,
      focal: baseQuota.focal - 1,
      secondary: baseQuota.secondary + 1,
      foliage: baseQuota.foliage,
      flowerStemCount: baseQuota.flowerStemCount,
      penalty: 4,
    });
  }

  // Лёгкое уменьшение (минус 2 цветка — сохраняет нечётность) на случай узкого бюджета
  if (baseQuota.flowerStemCount >= 7) {
    const newFocal = Math.max(1, baseQuota.focal - 1);
    const newSecondary = Math.max(2, baseQuota.secondary - 1);
    const flowerCount = newFocal + newSecondary;
    const adjustedSecondary = flowerCount % 2 === 0 ? newSecondary + 1 : newSecondary;
    const newFoliage = Math.max(1, baseQuota.foliage - 1);
    variants.push({
      total: newFocal + adjustedSecondary + newFoliage,
      focal: newFocal,
      secondary: adjustedSecondary,
      foliage: newFoliage,
      flowerStemCount: newFocal + adjustedSecondary,
      penalty: 9,
    });
  }

  // Уменьшение зелени на 1–2 ветки для экономии бюджета
  if (baseQuota.foliage >= 3) {
    variants.push({
      total: baseQuota.total - 1,
      focal: baseQuota.focal,
      secondary: baseQuota.secondary,
      foliage: baseQuota.foliage - 1,
      flowerStemCount: baseQuota.flowerStemCount,
      penalty: 5,
    });
  }

  return variants;
}

/**
 * Генерирует допустимые разбиения роли на 1 или 2 вида цветов в заданном количестве.
 * @param {import('./catalog.js').FlowerSpeciesMeta[]} candidates
 * @param {number} requiredCount
 * @param {number} maxSpecies
 * @returns {Array<Array<{ species: import('./catalog.js').FlowerSpeciesMeta, count: number }>>}
 */
function generateRoleSplits(candidates, requiredCount, maxSpecies = 2) {
  const results = [];
  if (requiredCount <= 0) return [[]];

  // 1 вид
  for (const sp of candidates) {
    if (getAvailableQty(sp) >= requiredCount) {
      results.push([{ species: sp, count: requiredCount }]);
    }
  }

  // 2 вида
  if (maxSpecies >= 2 && requiredCount >= 2) {
    for (let i = 0; i < candidates.length; i += 1) {
      const a = candidates[i];
      const maxA = getAvailableQty(a);
      if (maxA < 1) continue;

      for (let j = i + 1; j < candidates.length; j += 1) {
        const b = candidates[j];
        if (!areSpeciesWaterCompatible(a, b)) continue;
        const maxB = getAvailableQty(b);
        if (maxB < 1) continue;

        // Детерминированные пропорции разбиения: пополам и асимметрично (примерно 60/40)
        const candidateSplits = new Set([
          Math.ceil(requiredCount / 2),
          Math.floor(requiredCount / 2),
          Math.max(1, requiredCount - 1),
          1,
        ]);

        for (const countA of candidateSplits) {
          const countB = requiredCount - countA;
          if (countA >= 1 && countB >= 1 && countA <= maxA && countB <= maxB) {
            results.push([
              { species: a, count: countA },
              { species: b, count: countB },
            ]);
          }
        }
      }
    }
  }

  return results;
}

/**
 * Проверяет взаимную совместимость всех выбранных позиций в одной воде.
 */
function isCombinationWaterSafe(items) {
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (!areSpeciesWaterCompatible(items[i].species, items[j].species)) {
        return false;
      }
    }
  }
  return true;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Формирует человекочитаемое объяснение выбора состава для покупателя и флориста.
 */
function buildExplanation(items, query, scoreBreakdown, waterNote) {
  const focalNames = items
    .filter((i) => i.role === 'focal')
    .map((i) => `${i.species.name} (${i.count} шт.)`)
    .join(', ');
  const secondaryNames = items
    .filter((i) => i.role === 'secondary')
    .map((i) => `${i.species.name} (${i.count} шт.)`)
    .join(', ');
  const foliageNames = items
    .filter((i) => i.role === 'foliage')
    .map((i) => `${i.species.name} (${i.count} шт.)`)
    .join(', ');

  const parts = [
    `Основа: ${focalNames}`,
    secondaryNames ? `ритм и акценты: ${secondaryNames}` : null,
    foliageNames ? `зелень и воздух: ${foliageNames}` : null,
  ].filter(Boolean);

  if (scoreBreakdown.clearanceBonus >= 75) {
    parts.push('помогает забрать последние остатки со склада без списания');
  }
  if (waterNote) {
    parts.push(waterNote);
  }
  return parts.join('; ') + '.';
}

/**
 * Генерирует краткое название букета на основе главного и второстепенного вида.
 */
function buildBouquetTitle(items, mood) {
  const moodLabelMap = {
    tender: 'Нежный',
    spring: 'Весенний',
    bright: 'Солнечный',
    classic: 'Классический',
    warm: 'Тёплый',
    romantic: 'Романтичный',
    airy: 'Воздушный',
    any: 'Авторский',
  };
  const prefix = moodLabelMap[mood] ?? 'Авторский';
  const main = items.find((i) => i.role === 'focal')?.species.name.split(' ')[0] ?? 'Микс';
  const sec = items.find((i) => i.role === 'secondary')?.species.name.split(' ')[0];
  return sec ? `${prefix} «${main} и ${sec.toLowerCase()}»` : `${prefix} «${main}»`;
}

/**
 * Детерминированно подбирает лучшие композиции из остатков мастерской (по умолчанию топ-3).
 *
 * @param {import('./catalog.js').FlowerSpeciesMeta[]} catalog
 * @param {BouquetQuery} rawQuery
 * @param {number} [limit] сколько вариантов вернуть; Infinity — весь пул для лайков и дизлайков
 */
export function solveBouquets(catalog, rawQuery = {}, limit = 3) {
  const query = {
    ...DEFAULT_QUERY,
    ...rawQuery,
    pinnedSpeciesIds: [...(rawQuery.pinnedSpeciesIds ?? [])],
    excludedSpeciesIds: [...(rawQuery.excludedSpeciesIds ?? [])],
  };

  const excludedSet = new Set(query.excludedSpeciesIds);
  const pinnedSet = new Set(query.pinnedSpeciesIds);

  const includeColors = new Set(query.includeColors);
  const excludeColors = new Set(query.excludeColors);
  const availableSpecies = catalog.filter(
    (sp) =>
      !excludedSet.has(sp.id) &&
      getAvailableQty(sp) > 0 &&
      !excludeColors.has(sp.colorName) &&
      !excludeColors.has(sp.accentColorName) &&
      (includeColors.size === 0 || sp.role === 'foliage' || includeColors.has(sp.colorName)),
  );

  const focalPool = availableSpecies.filter((sp) => sp.role === 'focal');
  const secondaryPool = availableSpecies.filter((sp) => sp.role === 'secondary');
  const foliagePool = availableSpecies.filter((sp) => sp.role === 'foliage');

  const baseQuota = computeRoleQuotas(query.sizeTier, query.density);
  const quotaVariants = buildQuotaVariants(baseQuota);

  /** @type {Map<string, any>} */
  const bestByFlowerCore = new Map();

  for (const quota of quotaVariants) {
    const focalSplits = generateRoleSplits(focalPool, quota.focal, 2);

    for (const focalItems of focalSplits) {
      const anchorFocal = focalItems[0].species;

      // Если выбрано два главных вида, проверяем их взаимную цветовую гармонию
      if (focalItems.length > 1) {
        const focalHarmony = checkColorHarmony(
          anchorFocal,
          focalItems[1].species,
          query.colorScheme,
        );
        if (!focalHarmony.ok) continue;
      }

      // Фильтруем secondary по водной совместимости с focal и гармонии цвета
      const compatibleSecondary = secondaryPool.filter((sp) => {
        if (!focalItems.every((f) => areSpeciesWaterCompatible(f.species, sp))) {
          return false;
        }
        return checkColorHarmony(anchorFocal, sp, query.colorScheme).ok;
      });

      const secondarySplits = generateRoleSplits(compatibleSecondary, quota.secondary, 2);
      if (secondarySplits.length === 0) continue;

      const compatibleFoliage = foliagePool.filter((sp) =>
        focalItems.every((f) => areSpeciesWaterCompatible(f.species, sp)),
      );
      const foliageSplits =
        quota.foliage > 0
          ? generateRoleSplits(compatibleFoliage, quota.foliage, 2)
          : [[]];
      const effectiveFoliageSplits = foliageSplits.length > 0 ? foliageSplits : [[]];

      for (const secondaryItems of secondarySplits) {
        const flowerItems = [...focalItems, ...secondaryItems];
        if (!isCombinationWaterSafe(flowerItems)) continue;

        const flowerStemCount = flowerItems.reduce((acc, item) => acc + item.count, 0);
        if (flowerStemCount % 2 === 0) continue; // Строгая нечётность цветущих стеблей

        for (const foliageItems of effectiveFoliageSplits) {
          const allItemsRaw = [...flowerItems, ...foliageItems];
          if (!isCombinationWaterSafe(allItemsRaw)) continue;

          // Проверяем суммарный бюджет и минимальную цену
          let totalPrice = 0;
          let totalCost = 0;
          let totalStemCount = 0;

          const items = allItemsRaw.map((entry) => {
            const subtotal = entry.count * entry.species.retailPrice;
            const costSubtotal = entry.count * entry.species.costPrice;
            totalPrice += subtotal;
            totalCost += costSubtotal;
            totalStemCount += entry.count;
            return {
              speciesId: entry.species.id,
              species: entry.species,
              role: entry.species.role,
              count: entry.count,
              unitPrice: entry.species.retailPrice,
              subtotal,
              costSubtotal,
            };
          });

          if (totalPrice > query.budgetMax || totalPrice < query.minPrice) continue;
          // «Букет роз»: запрошенные виды вместе дают не меньше половины цветков, каждая группа — свою равную долю
          const groups = query.requiredSpeciesGroups;
          const flowers = items.reduce((n, i) => (i.role === 'foliage' ? n : n + i.count), 0);
          const stemsOf = (g) => items.reduce((n, i) => (g.includes(i.speciesId) ? n + i.count : n), 0);
          if (!groups.every((g) => stemsOf(g) * 2 * groups.length >= flowers)) continue;
          if (totalPrice <= totalCost) continue;

          // --- Расчёт детерминированных компонент скоринга (0..100) ---

          // 1. Цветовая гармония и попадание в настроение
          const harmonyQualities = secondaryItems.map(
            (s) => checkColorHarmony(anchorFocal, s.species, query.colorScheme).quality,
          );
          if (focalItems.length > 1) {
            harmonyQualities.push(
              checkColorHarmony(anchorFocal, focalItems[1].species, query.colorScheme).quality,
            );
          }
          const avgHarmony =
            harmonyQualities.length > 0
              ? harmonyQualities.reduce((a, b) => a + b, 0) / harmonyQualities.length
              : 1.0;

          let moodHits = 0;
          let moodChecks = 0;
          for (const entry of flowerItems) {
            moodChecks += 1;
            if (query.mood === 'any' || entry.species.moodTags.includes(query.mood)) {
              moodHits += 1;
            }
          }
          const moodScore = moodChecks > 0 ? moodHits / moodChecks : 1.0;

          // Для complementary дополнительно поощряем наличие реального контраста оттенков
          let contrastBonus = 0;
          if (query.colorScheme === 'complementary') {
            const allNonAnchor = [...focalItems.slice(1), ...secondaryItems];
            const hasRealContrast = allNonAnchor.some((s) => {
              if (isNeutralLightColor(s.species.colorHsl)) return false;
              const d = hueDistance(anchorFocal.colorHsl[0], s.species.colorHsl[0]);
              return Math.abs(d - 180) <= 42;
            });
            contrastBonus = hasRealContrast ? 0.14 : -0.1;
          }

          const moodWeight = query.mood === 'any' ? 0.25 : 0.45;
          const harmonyWeight = 1 - moodWeight;
          const colorScore = Math.min(
            100,
            Math.max(0, (avgHarmony * harmonyWeight + moodScore * moodWeight + contrastBonus) * 100),
          );

          // 2. Попадание в бюджет (оптимум около 85-96% от budgetMax)
          const budgetRatio = totalPrice / query.budgetMax;
          const budgetFitScore = Math.max(
            0,
            100 - Math.abs(0.92 - budgetRatio) * 130,
          );

          // 3. Вымывание горящих остатков (чем выше доля использованного остатка вида, тем выше бонус)
          const clearanceRatios = items.map((entry) => {
            const avail = getAvailableQty(entry.species);
            const ratio = avail > 0 ? entry.count / avail : 0;
            // Полная выработка остатка ("в ноль") или небольшого хвоста получает 1.0
            return ratio >= 0.85 ? 1.0 : ratio;
          });
          const clearanceScore =
            (clearanceRatios.reduce((a, b) => a + b, 0) / clearanceRatios.length) * 100;

          // 4. Визуальный баланс (полнота квоты, наличие всех 3 ролей, разнообразие)
          const hasFoliage = foliageItems.length > 0;
          const varietyBonus = items.length >= 3 ? 12 : items.length === 2 ? 4 : 0;
          const balanceScore = Math.max(
            0,
            Math.min(100, 88 + varietyBonus - quota.penalty * 4 - (hasFoliage ? 0 : 18)),
          );

          // Бонус закреплённых видов (при перестройке состава после изменения склада)
          let pinnedMatches = 0;
          for (const entry of items) {
            if (pinnedSet.has(entry.speciesId)) pinnedMatches += 1;
          }
          const pinnedBonus = pinnedSet.size > 0 ? (pinnedMatches / pinnedSet.size) * 18 : 0;

          const rawScore =
            0.30 * colorScore +
            0.25 * budgetFitScore +
            0.25 * clearanceScore +
            0.20 * balanceScore +
            pinnedBonus;

          const score = round2(Math.min(100, rawScore));

          const marginRub = totalPrice - totalCost;
          const marginPct = round2((marginRub / totalPrice) * 100);

          const signature = items
            .map((i) => `${i.speciesId}:${i.count}`)
            .sort()
            .join('|');
          const coreKey = flowerItems
            .map((i) => i.species.id)
            .sort()
            .join('+');

          const waterSafetyNote = 'Все виды совместимы в одной воде';
          const scoreBreakdown = {
            colorHarmony: round2(colorScore),
            budgetFit: round2(budgetFitScore),
            clearanceBonus: round2(clearanceScore),
            visualBalance: round2(balanceScore),
          };

          const candidate = {
            id: `bouquet-${signature.replace(/[:|]/g, '_')}`,
            signature,
            coreKey,
            title: buildBouquetTitle(items, query.mood),
            items,
            totalPrice,
            totalCost,
            marginRub,
            marginPct,
            flowerStemCount,
            totalStemCount,
            score,
            pinnedMatches,
            scoreBreakdown,
            querySnapshot: {
              sizeTier: query.sizeTier,
              density: query.density,
              colorScheme: query.colorScheme,
              mood: query.mood,
              shape: query.shape,
            },
            waterSafetyNote,
            explanation: buildExplanation(items, query, scoreBreakdown, waterSafetyNote),
          };

          // Дедупликация: по каждому уникальному ядру цветущих видов храним лучший вариант
          const prev = bestByFlowerCore.get(coreKey);
          if (
            !prev ||
            candidate.score > prev.score ||
            (candidate.score === prev.score && candidate.totalPrice > prev.totalPrice)
          ) {
            bestByFlowerCore.set(coreKey, candidate);
          }
        }
      }
    }
  }

  const ranked = Array.from(bestByFlowerCore.values()).sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.pinnedMatches !== a.pinnedMatches) return b.pinnedMatches - a.pinnedMatches;
    if (b.totalPrice !== a.totalPrice) return b.totalPrice - a.totalPrice;
    return a.signature.localeCompare(b.signature);
  });

  return ranked.slice(0, limit);
}

/**
 * Перестраивает букет при изменении остатка одного из видов в ходе диалога.
 *
 * @param {import('./catalog.js').FlowerSpeciesMeta[]} catalog
 * @param {ReturnType<typeof solveBouquets>[number]} currentBouquet
 * @param {string} depletedSpeciesId
 * @param {number} newStockQty
 * @param {BouquetQuery} rawQuery
 */
export function rebuildOnStockChange(
  catalog,
  currentBouquet,
  depletedSpeciesId,
  newStockQty,
  rawQuery = {},
) {
  const updatedCatalog = cloneCatalog(catalog);
  const target = getSpeciesById(updatedCatalog, depletedSpeciesId);
  const oldStockQty = target ? target.stockQty : 0;

  if (target) {
    target.stockQty = Math.max(0, newStockQty);
    if (target.stockQty === 0) {
      target.reservedQty = 0;
    } else if (target.reservedQty > target.stockQty) {
      target.reservedQty = target.stockQty;
    }
  }

  const currentItems = currentBouquet?.items ?? [];
  const remainingIds = currentItems
    .filter((i) => i.speciesId !== depletedSpeciesId)
    .map((i) => i.speciesId);

  const prevExcluded = new Set(rawQuery.excludedSpeciesIds ?? []);
  if (newStockQty <= 0) {
    prevExcluded.add(depletedSpeciesId);
  }

  const candidates = solveBouquets(updatedCatalog, {
    ...rawQuery,
    pinnedSpeciesIds: remainingIds,
    excludedSpeciesIds: Array.from(prevExcluded),
  });

  const newBouquet = candidates[0] ?? null;
  const depletedItem = currentItems.find((i) => i.speciesId === depletedSpeciesId) ?? null;

  const oldMap = new Map(currentItems.map((i) => [i.speciesId, i.count]));
  const newMap = new Map((newBouquet?.items ?? []).map((i) => [i.speciesId, i]));

  const addedItems = [];
  for (const [id, item] of newMap.entries()) {
    const prevCount = oldMap.get(id) ?? 0;
    if (item.count > prevCount) {
      addedItems.push({
        speciesId: id,
        name: item.species.name,
        deltaCount: item.count - prevCount,
        newCount: item.count,
      });
    }
  }

  const depletedName = target?.name ?? depletedSpeciesId;
  let diffExplanation = '';
  if (!newBouquet) {
    diffExplanation = `Вид «${depletedName}» закончился (было ${oldStockQty}, стало ${newStockQty}), подобрать замену в текущих ограничениях не удалось.`;
  } else {
    const addedText =
      addedItems.length > 0
        ? addedItems.map((a) => `${a.name} (+${a.deltaCount} шт.)`).join(', ')
        : 'перераспределены оставшиеся позиции';
    const priceDiff = newBouquet.totalPrice - (currentBouquet?.totalPrice ?? newBouquet.totalPrice);
    const priceNote =
      priceDiff === 0
        ? 'цена не изменилась'
        : priceDiff < 0
          ? `дешевле на ${Math.abs(priceDiff)} ₽`
          : `дороже на ${priceDiff} ₽ (в рамках бюджета)`;
    diffExplanation = `«${depletedName}» закончился на складе (остаток ${newStockQty} шт.). Замена: ${addedText}; итого ${newBouquet.totalPrice} ₽ (${priceNote}), все правила воды и нечётности соблюдены.`;
  }

  return {
    updatedCatalog,
    newBouquet,
    alternatives: candidates,
    replacedItem: depletedItem
      ? {
          speciesId: depletedSpeciesId,
          name: depletedName,
          previousCount: depletedItem.count,
          newStockQty,
        }
      : null,
    addedItems,
    diffExplanation,
  };
}
