export type Role = 'focal' | 'secondary' | 'filler' | 'greenery';
export type Size = 'S' | 'M' | 'L';

export interface Species {
  id: string;
  name: string;
  role: Role;
  vaseLifeDays: number;
  fragrant?: boolean;
  monoOnly?: boolean;
}

export interface StemLot {
  id: string;
  speciesId: string;
  color: string;
  colorFamily: string;
  hex: string;
  lengthCm: number;
  receivedAt: string;
  qty: number;
  costKop: number;
}

export interface SizeRule {
  flowers: [number, number];
  labor: number;
  wrap: number;
}

export interface Rules {
  palettes: Record<string, string[]>;
  sizes: Record<Size, SizeRule>;
  proportionsPct: Record<Role, [number, number]>;
  oddCount: { roles: Role[]; until: number };
  stemLengthSpreadCm: number;
  freshness: { minVaseDaysAfterHandover: number; eveningFromAgePct: number };
  occasionAvoid: Record<string, string[]>;
  pricing: { markup: number; roundTo: number; minPrice: number };
  reserveMinutes: number;
}

export interface Wish {
  text: string;
  occasion?: string;
  palette?: string;
  size: Size;
  budgetMaxKop: number;
  deadline?: string;
  exclude: string[];
  includeColors?: string[];
  requiredSpeciesGroups?: string[][];
}

export interface ProposalLine {
  lotId: string;
  qty: number;
  role: Role;
}

export interface Proposal {
  id?: number;
  name: string;
  idea: string;
  palette: string;
  lines: ProposalLine[];
}

export interface PriceBreakdown {
  stemsKop: number;
  markup: number;
  laborKop: number;
  wrapKop: number;
  rawKop: number;
  totalKop: number;
  floorKop: number;
}

export interface PricedProposal extends Proposal {
  price: PriceBreakdown;
  vaseDays: number;
  flowers: number;
}

export type OrderStatus =
  | 'awaiting_payment'
  | 'paid'
  | 'assembling'
  | 'photo_sent'
  | 'ready'
  | 'expired'
  | 'canceled'
  | 'refund_wait'
  | 'refunded';

export interface Stock {
  species: Species[];
  lots: StemLot[];
}

export function kopToRub(kop: number): string {
  return (kop / 100).toFixed(2);
}

export function formatRub(kop: number): string {
  return `${Math.round(kop / 100).toLocaleString('ru-RU').replace(/,/g, ' ')} ₽`;
}

/**
 * Подпись бюджета для покупателя: названная сумма или потолок, если сумма не названа.
 * Одна и та же строка в сводке пожелания и в ответе на уточнение фильтров.
 */
export function budgetLabel(wish: Wish, budget?: { kind: string; fromRub?: number }): string {
  if (budget?.kind === 'max' && budget.fromRub !== undefined) return `до ${formatRub(budget.fromRub * 100)}`;
  if (budget?.kind === 'about' && budget.fromRub !== undefined) return `около ${formatRub(budget.fromRub * 100)}`;
  if (budget?.kind === 'min' && budget.fromRub !== undefined) {
    return `от ${formatRub(budget.fromRub * 100)} (потолок ${formatRub(wish.budgetMaxKop)})`;
  }
  return `до ${formatRub(wish.budgetMaxKop)}`;
}
