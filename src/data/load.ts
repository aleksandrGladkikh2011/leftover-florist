import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { Rules, Species, StemLot } from '../domain/types.js';

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data');
const DAY_MS = 24 * 60 * 60 * 1000;

interface StockFileLot extends Omit<StemLot, 'receivedAt'> {
  ageDays: number;
}

export function loadRules(): Rules {
  return JSON.parse(readFileSync(join(DATA_DIR, 'rules.json'), 'utf8')) as Rules;
}

export function loadStockSeed(now = new Date()): { species: Species[]; lots: StemLot[] } {
  const raw = JSON.parse(readFileSync(join(DATA_DIR, 'stock.json'), 'utf8')) as {
    species: Species[];
    lots: StockFileLot[];
  };
  const lots = raw.lots.map(({ ageDays, ...rest }) => ({
    ...rest,
    receivedAt: new Date(now.getTime() - ageDays * DAY_MS).toISOString(),
  }));
  return { species: raw.species, lots };
}
