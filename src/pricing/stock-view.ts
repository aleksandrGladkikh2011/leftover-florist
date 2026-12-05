import type { Species, StemLot } from '../domain/types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface StockView {
  species: Map<string, Species>;
  lots: Map<string, StemLot>;
  free: (lotId: string) => number;
  now: Date;
}

export function makeStockView(
  species: Species[],
  lots: StemLot[],
  reserved: Map<string, number> = new Map(),
  now = new Date(),
): StockView {
  return {
    species: new Map(species.map((s) => [s.id, s])),
    lots: new Map(lots.map((l) => [l.id, l])),
    free: (lotId) => {
      const lot = lots.find((l) => l.id === lotId);
      if (!lot) return 0;
      return Math.max(0, lot.qty - (reserved.get(lotId) ?? 0));
    },
    now,
  };
}

export function ageDays(lot: StemLot, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - new Date(lot.receivedAt).getTime()) / DAY_MS));
}

export function vaseDaysLeft(lot: StemLot, species: Species, now: Date, handoverDays: number): number {
  return species.vaseLifeDays - ageDays(lot, now) - handoverDays;
}

export function handoverDaysFor(deadline: string | undefined, now: Date): number {
  if (!deadline) return 0;
  const d = new Date(deadline);
  if (Number.isNaN(d.getTime())) return 0;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.floor((d.getTime() - startOfToday.getTime()) / DAY_MS));
}
