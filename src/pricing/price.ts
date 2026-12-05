import type { PriceBreakdown, Proposal, Rules, Size } from '../domain/types.js';
import type { StockView } from './stock-view.js';

export function stemsCostKop(p: Proposal, view: StockView): number {
  return p.lines.reduce((sum, l) => sum + (view.lots.get(l.lotId)?.costKop ?? 0) * l.qty, 0);
}

export function priceProposal(p: Proposal, size: Size, view: StockView, rules: Rules): PriceBreakdown {
  const stemsKop = stemsCostKop(p, view);
  const { labor, wrap } = rules.sizes[size];
  const { markup, roundTo, minPrice } = rules.pricing;
  const rawKop = Math.round(stemsKop * markup) + labor + wrap;
  const rounded = Math.ceil(rawKop / roundTo) * roundTo;
  return {
    stemsKop,
    markup,
    laborKop: labor,
    wrapKop: wrap,
    rawKop,
    totalKop: Math.max(rounded, minPrice),
    floorKop: stemsKop + labor + wrap,
  };
}
