import { describe, expect, it } from 'vitest';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { makeStockView } from '../src/pricing/stock-view.js';
import { validateProposal } from '../src/pricing/validate.js';
import { hexToHsl } from '../src/engine/color.js';
import { composeFromStock, type EngineQuery } from '../src/engine/compose.js';
import { buildBouquetScene, renderBouquetPng } from '../src/engine/render.js';
import { buildStockCatalog } from '../src/engine/stock-catalog.js';
import type { Role, Wish } from '../src/domain/types.js';

const now = new Date('2026-12-05T20:00:00+03:00');
const rules = loadRules();
const stock = loadStockSeed(now);

const wish: Wish = {
  text: 'Нежный букет до 3 000 ₽',
  occasion: 'учителю',
  palette: 'нежная',
  size: 'S',
  budgetMaxKop: 300000,
  exclude: [],
};

const query: EngineQuery = {
  size: 'S',
  density: 'airy',
  colorScheme: 'any',
  mood: 'tender',
  shape: 'round',
  includeColors: [],
  excludeColors: [],
  requiredSpeciesGroups: [],
  excludedSpeciesIds: [],
};

const view = makeStockView(stock.species, stock.lots, new Map(), now);

describe('каталог подборщика из склада', () => {
  it('каждая позиция — партия, цвет из lot.hex, остаток — свободный', () => {
    const reserved = new Map([['L01', 4]]);
    const reservedView = makeStockView(stock.species, stock.lots, reserved, now);
    const catalog = buildStockCatalog(reservedView, rules);
    expect(catalog.entries.length).toBe(reservedView.lots.size);
    const l01 = catalog.byLotId.get('L01')!;
    expect(l01.stockQty).toBe(view.lots.get('L01')!.qty - 4);
    expect(l01.colorHsl).toEqual(hexToHsl(view.lots.get('L01')!.hex));
    expect(l01.retailPrice).toBe(Math.round(view.lots.get('L01')!.costKop * rules.pricing.markup));
    // роль проекта переводится в роль подборщика: заполнитель занимает лёгкую роль
    const fillerLot = [...reservedView.lots.values()].find((l) => reservedView.species.get(l.speciesId)?.role === 'filler')!;
    expect(catalog.byLotId.get(fillerLot.id)!.role).toBe('foliage');
  });
});

describe('подбор из свободных остатков', () => {
  it('три варианта проходят правила флориста и не берут больше свободного', () => {
    const res = composeFromStock(wish, query, view, rules);
    expect(res.proposals).toHaveLength(3);
    for (const p of res.proposals) {
      const check = validateProposal(p, wish, view, rules);
      expect(check.errors).toEqual([]);
      for (const line of p.lines) expect(line.qty).toBeLessThanOrEqual(view.free(line.lotId));
      expect(p.price.totalKop).toBeLessThanOrEqual(wish.budgetMaxKop);
    }
  });

  it('валидный кандидат за пределами первых 24 ранжированных попадает в предложение', () => {
    const focal = stock.lots.find((lot) => lot.speciesId === 'rose_spray')!;
    const secondary = stock.lots.find((lot) => lot.speciesId === 'eustoma')!;
    const greenery = stock.lots.find((lot) => lot.speciesId === 'eucalyptus')!;
    const rejectedFront = Array.from({ length: 25 }, (_, i) => ({
      ...focal,
      id: `A-${String(i).padStart(2, '0')}`,
      color: 'красный',
      colorFamily: 'красный',
      hex: '#B3122E',
      receivedAt: now.toISOString(),
      qty: 2,
    }));
    const validFocal = {
      ...focal,
      id: 'Z-valid',
      color: 'розовый',
      colorFamily: 'розовый',
      hex: '#E89AB0',
      receivedAt: now.toISOString(),
      qty: 2,
    };
    const fixtureLots = [
      ...rejectedFront,
      validFocal,
      { ...secondary, id: 'S-secondary', receivedAt: now.toISOString(), qty: 3 },
      { ...greenery, id: 'Y-greenery', receivedAt: now.toISOString(), qty: 2 },
    ];
    const fixtureView = makeStockView(stock.species, fixtureLots, new Map(), now);
    const paletteWish = { ...wish, palette: 'нежная' };
    const res = composeFromStock(paletteWish, { ...query, mood: 'any' }, fixtureView, rules);

    expect(res.proposals).toHaveLength(1);
    expect(res.proposals[0].lines.some((line) => line.lotId === 'Z-valid')).toBe(true);
    expect(validateProposal(res.proposals[0], paletteWish, fixtureView, rules).ok).toBe(true);
  });

  it('при нехватке остатков вариант не берёт больше свободного, а если не собрать — вариантов нет', () => {
    const thin = stock.lots.map((l) => ({ ...l, qty: 1 }));
    const thinView = makeStockView(stock.species, thin, new Map(), now);
    const res = composeFromStock(wish, query, thinView, rules);
    for (const p of res.proposals) {
      for (const line of p.lines) expect(line.qty).toBeLessThanOrEqual(thinView.free(line.lotId));
    }
    const empty = stock.lots.map((l) => ({ ...l, qty: 0 }));
    const emptyView = makeStockView(stock.species, empty, new Map(), now);
    expect(composeFromStock(wish, query, emptyView, rules).proposals).toEqual([]);
  });

  it('резерв уменьшает свободный остаток и попадает в подбор', () => {
    const reservedView = makeStockView(stock.species, stock.lots, new Map([['L01', 100]]), now);
    const res = composeFromStock(wish, query, reservedView, rules);
    for (const p of res.proposals) {
      for (const line of p.lines) expect(line.qty).toBeLessThanOrEqual(reservedView.free(line.lotId));
      expect(p.lines.some((l) => l.lotId === 'L01')).toBe(false);
    }
  });

  it('отбрасывает старые партии до ограничения ранжирования кандидатов', () => {
    const focal = stock.lots.find((lot) => lot.speciesId === 'rose_spray')!;
    const secondary = stock.lots.find((lot) => lot.speciesId === 'eustoma')!;
    const foliage = stock.lots.find((lot) => lot.speciesId === 'eucalyptus')!;
    const staleReceivedAt = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const staleFocal = Array.from({ length: 25 }, (_, i) => ({
      ...focal,
      id: `A-${String(i).padStart(2, '0')}`,
      receivedAt: staleReceivedAt,
      qty: 50,
    }));
    const freshLots = [
      { ...focal, id: 'Z-fresh', receivedAt: now.toISOString(), qty: 50 },
      { ...secondary, id: 'M-secondary', receivedAt: now.toISOString(), qty: 50 },
      { ...foliage, id: 'N-foliage', receivedAt: now.toISOString(), qty: 50 },
    ];
    const freshView = makeStockView(stock.species, [...staleFocal, ...freshLots], new Map(), now);
    const freshWish = { ...wish, palette: undefined, occasion: undefined };
    const res = composeFromStock(freshWish, query, freshView, rules);

    expect(res.proposals.length).toBeGreaterThan(0);
    expect(res.proposals.some((proposal) => proposal.lines.some((line) => line.lotId === 'Z-fresh'))).toBe(true);
    for (const proposal of res.proposals) expect(validateProposal(proposal, freshWish, freshView, rules).ok).toBe(true);
  });
});

describe('сцена и PNG', () => {
  it('сцена содержит ровно строки предложения: вид, партию и количество', () => {
    const p = composeFromStock(wish, query, view, rules).proposals[0];
    const { layout, mesh } = buildBouquetScene(p.lines, view, rules, { size: wish.size });
    const expected = new Map<string, number>();
    for (const line of p.lines) expected.set(line.lotId, (expected.get(line.lotId) ?? 0) + line.qty);
    const actual = new Map<string, number>();
    for (const stem of layout.stems as { species: { id: string } }[]) {
      actual.set(stem.species.id, (actual.get(stem.species.id) ?? 0) + 1);
    }
    expect(Object.fromEntries(actual)).toEqual(Object.fromEntries(expected));
    // цвета сцены — цвета партий
    for (const stem of layout.stems as { species: { id: string; colorHsl: number[] } }[]) {
      const lot = view.lots.get(stem.species.id)!;
      expect(stem.species.colorHsl).toEqual(hexToHsl(lot.hex));
    }
    const faceSpecies = new Set((mesh.faces as { speciesId: string }[]).map((f) => f.speciesId));
    for (const lotId of expected.keys()) expect(faceSpecies.has(lotId)).toBe(true);
  });

  it('PNG — валидный растр с ненулевой вариативностью пикселей', async () => {
    const p = composeFromStock(wish, query, view, rules).proposals[0];
    const { png, width, height } = renderBouquetPng(p.lines, view, rules, { size: wish.size });
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.readUInt32BE(16)).toBe(width);
    expect(png.readUInt32BE(20)).toBe(height);

    const img = await loadImage(png);
    expect(img.width).toBe(width);
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, width, height).data;
    let sum = 0;
    let sum2 = 0;
    const pixels = width * height;
    for (let i = 0; i < data.length; i += 4) {
      const v = (data[i] + data[i + 1] + data[i + 2]) / 3;
      sum += v;
      sum2 += v * v;
    }
    const variance = sum2 / pixels - (sum / pixels) ** 2;
    expect(variance).toBeGreaterThan(10);
  });

  it('роли строк совпадают с ролями видов склада', () => {
    const p = composeFromStock(wish, query, view, rules).proposals[0];
    for (const line of p.lines) {
      const lot = view.lots.get(line.lotId)!;
      const role = view.species.get(lot.speciesId)!.role as Role;
      expect(line.role).toBe(role);
    }
  });
});
