/**
 * Серверный рендер букета в PNG: та же сцена, что уходит покупателю, без браузера.
 * Композиция и геометрия — из прототипа last-bouquet-engine, отрисовка — на Node-canvas.
 */

import { createCanvas } from '@napi-rs/canvas';
import type { ProposalLine, Rules } from '../domain/types.js';
import type { StockView } from '../pricing/stock-view.js';
import { assembleBouquet3D } from './layout3d.js';
import { buildBouquetSceneMesh3D } from './geometry3d.js';
import { renderMesh3D } from './renderer3d.js';
import { buildStockCatalog } from './stock-catalog.js';

export interface RenderOptions {
  width?: number;
  height?: number;
  shape?: 'round' | 'triangle' | 'crescent' | 'free';
  density?: 'airy' | 'compact';
  size?: 'S' | 'M' | 'L';
}

export interface RenderedBouquet {
  png: Buffer;
  width: number;
  height: number;
  /** Сцена в сантиметрах: головки, стебли, перевязка */
  layout: { stems: { species: { id: string; speciesId: string; colorHsl: number[] }; role: string }[]; metrics: Record<string, unknown> };
  /** Меш треугольников: у каждой грани есть speciesId и цвет (HSL) */
  mesh: { faces: { speciesId: string; part: string; color: number[] }[]; vertices: number[][]; boundsCm: unknown };
}

/**
 * Собирает сцену строго по строкам предложения: вид, партия (цвет), количество.
 * Ничего не добавляет и не убирает — иначе картинка перестанет совпадать с заказом.
 */
export function buildBouquetScene(lines: ProposalLine[], view: StockView, rules: Rules, options: RenderOptions = {}) {
  const { byLotId } = buildStockCatalog(view, rules);
  const items = lines.map((line) => {
    const entry = byLotId.get(line.lotId);
    if (!entry) throw new Error(`Партии ${line.lotId} нет в каталоге сцены`);
    return { speciesId: entry.id, species: entry, role: entry.role, count: line.qty };
  });
  const bouquet = {
    id: 'proposal',
    items,
    querySnapshot: {
      shape: options.shape ?? 'round',
      density: options.density ?? 'airy',
      sizeTier: options.size ?? 'M',
    },
  };
  const layout = assembleBouquet3D(bouquet, {
    shape: options.shape,
    density: options.density,
    sizeTier: options.size,
  });
  const mesh = buildBouquetSceneMesh3D(layout, { ribbonColorHsl: [36, 40, 88] });
  return { layout, mesh };
}

/** Рисует сцену предложения в PNG-буфер. */
export function renderBouquetPng(lines: ProposalLine[], view: StockView, rules: Rules, options: RenderOptions = {}): RenderedBouquet {
  const width = options.width ?? 900;
  const height = options.height ?? 1100;
  const { layout, mesh } = buildBouquetScene(lines, view, rules, options);
  const canvas = createCanvas(width, height);
  renderMesh3D(canvas as unknown as HTMLCanvasElement, mesh, { preset: 'three-quarter', hud: false });
  const png = canvas.toBuffer('image/png');
  return { png, width, height, layout, mesh };
}
