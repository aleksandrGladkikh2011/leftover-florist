/**
 * Визуальные параметры видов проекта для 3D-сцены: архетип головки, размеры, лепестки, листья.
 * Таблица явная и лежит в коде, потому что это свойство вида, а не складской партии:
 * цвет и остаток приходят из `stem_lots`, форма головки — отсюда.
 *
 * Значения подобраны по прототипу last-bouquet-engine (его виды идут теми же архетипами)
 * и по ботаническому размеру цветка в сантиметрах.
 */

export type Archetype = 'CoronaStar' | 'LayeredSpiralCup' | 'ClosedGoblet' | 'RadialDisk' | 'ClusterBranch';

export interface LeafSpec {
  kind?: 'compound';
  leaflets?: number;
  len: number;
  wid: number;
  color: [number, number, number];
  fold?: number;
  reflex?: number;
  splay?: number;
  attach?: [number, number];
  perPair?: number;
  ruffle?: number;
}

export interface SpeciesVisuals {
  archetype: Archetype;
  headRadiusCm: number;
  headHeightCm: number;
  stemThicknessCm: number;
  droopFactor: number;
  moodTags: string[];
  archetypeParams: Record<string, unknown>;
  leafSpec?: LeafSpec;
  /** Вид нельзя ставить рядом с другими: сок губит соседей (нарцисс). */
  monoOnly?: boolean;
}

const compoundRose: LeafSpec = { kind: 'compound', leaflets: 5, len: 2.6, wid: 1.6, color: [128, 34, 28] };
const leafStrap: LeafSpec = { len: 9, wid: 1.4, color: [116, 36, 34], reflex: 0.7 };
const leafBroad: LeafSpec = { len: 6, wid: 2.4, color: [118, 40, 30], fold: 0.2 };

export const SPECIES_VISUALS: Record<string, SpeciesVisuals> = {
  rose_spray: {
    archetype: 'LayeredSpiralCup',
    headRadiusCm: 3.4,
    headHeightCm: 3.5,
    stemThicknessCm: 0.5,
    droopFactor: 0.08,
    moodTags: ['tender', 'classic', 'romantic'],
    archetypeParams: { petalCount: 26, curlTip: 0.32, ruffleAmp: 0.12, ruffleFreq: 3, leafPairs: 2 },
    leafSpec: compoundRose,
  },
  rose: {
    archetype: 'LayeredSpiralCup',
    headRadiusCm: 4.2,
    headHeightCm: 4.4,
    stemThicknessCm: 0.55,
    droopFactor: 0.08,
    moodTags: ['tender', 'classic', 'romantic'],
    archetypeParams: { petalCount: 30, curlTip: 0.35, ruffleAmp: 0.14, ruffleFreq: 3, leafPairs: 2 },
    leafSpec: compoundRose,
  },
  ranunculus: {
    archetype: 'LayeredSpiralCup',
    headRadiusCm: 3.0,
    headHeightCm: 3.0,
    stemThicknessCm: 0.45,
    droopFactor: 0.1,
    moodTags: ['tender', 'spring', 'romantic'],
    archetypeParams: { petalCount: 34, curlTip: 0.2, ruffleAmp: 0.2, ruffleFreq: 4, leafPairs: 2 },
    leafSpec: { kind: 'compound', leaflets: 3, len: 3.2, wid: 1.4, color: [120, 32, 30] },
  },
  tulip: {
    archetype: 'ClosedGoblet',
    headRadiusCm: 2.3,
    headHeightCm: 4.8,
    stemThicknessCm: 0.5,
    droopFactor: 0.06,
    moodTags: ['spring', 'bright', 'classic'],
    archetypeParams: { gobletRadiusCm: 2.35, gobletHeightCm: 4.8, leafPairs: 2 },
    leafSpec: { len: 10, wid: 3.0, color: [100, 26, 44], fold: 0.3, splay: 0.35, reflex: 0.9, attach: [0.05, 0.3] },
  },
  peony: {
    archetype: 'LayeredSpiralCup',
    headRadiusCm: 5.6,
    headHeightCm: 5.0,
    stemThicknessCm: 0.65,
    droopFactor: 0.14,
    moodTags: ['tender', 'spring', 'romantic'],
    archetypeParams: { petalCount: 36, curlTip: 0.25, ruffleAmp: 0.28, ruffleFreq: 5, leafPairs: 2 },
    leafSpec: { kind: 'compound', leaflets: 3, len: 4.2, wid: 1.7, color: [120, 30, 32] },
  },
  gerbera: {
    archetype: 'RadialDisk',
    headRadiusCm: 4.2,
    headHeightCm: 2.0,
    stemThicknessCm: 0.55,
    droopFactor: 0.12,
    moodTags: ['bright', 'spring', 'airy'],
    archetypeParams: {
      variant: 'gerbera',
      diskRadiusCm: 1.3,
      diskHeightCm: 0.6,
      rayRings: 2,
      raysPerRing: 26,
      rayLengthCm: 3.2,
      rayWidthCm: 0.7,
      leafPairs: 1,
    },
    leafSpec: leafBroad,
  },
  narcissus: {
    archetype: 'CoronaStar',
    headRadiusCm: 3.4,
    headHeightCm: 3.4,
    stemThicknessCm: 0.5,
    droopFactor: 0.18,
    moodTags: ['spring', 'tender'],
    archetypeParams: {
      variant: 'narcissus',
      petalCount: 6,
      petalLengthCm: 3.2,
      petalWidthCm: 1.6,
      coronaRadiusCm: 1.1,
      coronaHeightCm: 2.2,
      coronaRuffleAmp: 0.06,
      coronaRuffleFreq: 6,
      tiltDeg: 30,
    },
    monoOnly: true,
    leafSpec: leafStrap,
  },
  eustoma: {
    archetype: 'LayeredSpiralCup',
    headRadiusCm: 3.2,
    headHeightCm: 3.4,
    stemThicknessCm: 0.5,
    droopFactor: 0.1,
    moodTags: ['tender', 'classic', 'romantic'],
    archetypeParams: { petalCount: 26, curlTip: 0.22, ruffleAmp: 0.16, ruffleFreq: 4, leafPairs: 2 },
    leafSpec: { len: 5, wid: 2.1, color: [150, 18, 46], fold: 0.15 },
  },
  matthiola: {
    archetype: 'ClusterBranch',
    headRadiusCm: 2.6,
    headHeightCm: 4.2,
    stemThicknessCm: 0.45,
    droopFactor: 0.08,
    moodTags: ['tender', 'warm', 'romantic'],
    archetypeParams: { variant: 'hydrangea', floretCount: 20, floretRadiusCm: 0.9, clusterSpreadCm: 3.4, leafPairs: 1 },
    leafSpec: { len: 5, wid: 1.6, color: [120, 34, 34], fold: 0.12 },
  },
  carnation_spray: {
    archetype: 'RadialDisk',
    headRadiusCm: 3.0,
    headHeightCm: 2.6,
    stemThicknessCm: 0.45,
    droopFactor: 0.06,
    moodTags: ['classic', 'bright'],
    archetypeParams: { variant: 'carnation', diskRadiusCm: 1.1, rayonRings: 2, leafPairs: 1 },
    leafSpec: { len: 6, wid: 0.55, color: [160, 18, 50], reflex: 1.2 },
  },
  alstroemeria: {
    archetype: 'CoronaStar',
    headRadiusCm: 3.4,
    headHeightCm: 3.0,
    stemThicknessCm: 0.5,
    droopFactor: 0.14,
    moodTags: ['bright', 'tender', 'warm'],
    archetypeParams: {
      variant: 'alstroemeria',
      petalCount: 6,
      petalLengthCm: 3.4,
      petalWidthCm: 1.8,
      coronaRadiusCm: 0.4,
      coronaHeightCm: 0.4,
      tiltDeg: 35,
      leafPairs: 2,
    },
    leafSpec: { len: 6, wid: 1.1, color: [112, 40, 34], reflex: 0.6 },
  },
  chrysanthemum_spray: {
    archetype: 'RadialDisk',
    headRadiusCm: 3.4,
    headHeightCm: 2.2,
    stemThicknessCm: 0.5,
    droopFactor: 0.06,
    moodTags: ['classic', 'warm', 'bright'],
    archetypeParams: {
      variant: 'chrysanthemum',
      diskRadiusCm: 0.9,
      diskHeightCm: 0.5,
      rayRings: 3,
      raysPerRing: 22,
      rayLengthCm: 2.6,
      rayWidthCm: 0.6,
      ruffleAmp: 0.05,
      leafPairs: 1,
    },
    leafSpec: { len: 5.2, wid: 2.2, color: [118, 36, 30], ruffle: 0.12 },
  },
  gypsophila: {
    archetype: 'ClusterBranch',
    headRadiusCm: 2.2,
    headHeightCm: 3.0,
    stemThicknessCm: 0.35,
    droopFactor: 0.18,
    moodTags: ['tender', 'airy', 'romantic'],
    archetypeParams: { variant: 'gypsophila', clusterSpreadCm: 5.5, floretRadiusCm: 0.45, leafPairs: 0 },
  },
  waxflower: {
    archetype: 'ClusterBranch',
    headRadiusCm: 2.0,
    headHeightCm: 2.6,
    stemThicknessCm: 0.35,
    droopFactor: 0.16,
    moodTags: ['tender', 'airy', 'warm'],
    archetypeParams: { variant: 'hydrangea', floretCount: 16, floretRadiusCm: 0.55, clusterSpreadCm: 3.0, leafPairs: 0 },
  },
  eucalyptus: {
    archetype: 'ClusterBranch',
    headRadiusCm: 3.0,
    headHeightCm: 4.0,
    stemThicknessCm: 0.4,
    droopFactor: 0.1,
    moodTags: ['airy', 'classic'],
    archetypeParams: { variant: 'eucalyptus', branchSpanCm: 13.0, leafRadiusCm: 1.4, pairCount: 7, leafPairs: 0 },
  },
  pistacia: {
    archetype: 'ClusterBranch',
    headRadiusCm: 3.2,
    headHeightCm: 4.2,
    stemThicknessCm: 0.42,
    droopFactor: 0.1,
    moodTags: ['airy', 'classic'],
    archetypeParams: { variant: 'eucalyptus', branchSpanCm: 12.0, leafRadiusCm: 2.0, pairCount: 5, leafPairs: 0 },
  },
  ruscus: {
    archetype: 'ClusterBranch',
    headRadiusCm: 2.8,
    headHeightCm: 3.6,
    stemThicknessCm: 0.38,
    droopFactor: 0.08,
    moodTags: ['airy', 'classic'],
    archetypeParams: { variant: 'ruscus', branchSpanCm: 12.0, leafRadiusCm: 1.2, pairCount: 6, leafPairs: 0 },
  },
};

/** Вид без визуальной таблицы не рисуем: лучше честная ошибка, чем выдуманная форма. */
export function visualsFor(speciesId: string): SpeciesVisuals | undefined {
  return SPECIES_VISUALS[speciesId];
}
