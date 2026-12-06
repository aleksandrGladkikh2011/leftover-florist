/**
 * Подбор букета из фактического склада. Состав выбирает детерминированный подборщик
 * прототипа (`solveBouquets`), а окончательное слово о том, что можно показать покупателю,
 * остаётся за правилами проекта: `validateProposal` + `price`. Вариант, не прошедший
 * проверку, в предложение не попадает; цены прототипа не используются нигде.
 */

import type { PricedProposal, Proposal, ProposalLine, Rules, Size, Wish } from '../domain/types.js';
import { handoverDaysFor, vaseDaysLeft, type StockView } from '../pricing/stock-view.js';
import { validateProposal } from '../pricing/validate.js';
import { solveBouquets } from './solver.js';
import { buildStockCatalog, type CatalogEntry } from './stock-catalog.js';

export interface EngineQuery {
  size: Size;
  density: 'airy' | 'compact';
  colorScheme: 'monochrome' | 'analogous' | 'complementary' | 'triad' | 'any';
  mood: string;
  shape: 'round' | 'triangle' | 'crescent' | 'free';
  includeColors: string[];
  excludeColors: string[];
  /** группы видов склада: в букете должен быть хотя бы один стебель из каждой */
  requiredSpeciesGroups: string[][];
  excludedSpeciesIds: string[];
  pinnedSpeciesIds?: string[];
}

export interface RejectedCandidate {
  name: string;
  errors: string[];
}

export interface ComposeFromStockResult {
  proposals: PricedProposal[];
  candidates: number;
  rejected: RejectedCandidate[];
}

const MAX_PROPOSALS = 3;

export function composeFromStock(wish: Wish, query: EngineQuery, view: StockView, rules: Rules): ComposeFromStockResult {
  const catalog = buildStockCatalog(view, rules);
  const handover = handoverDaysFor(wish.deadline, view.now);
  const entries = catalog.entries.filter((entry) => {
    const lot = view.lots.get(entry.id)!;
    const species = view.species.get(lot.speciesId)!;
    return vaseDaysLeft(lot, species, view.now, handover) >= rules.freshness.minVaseDaysAfterHandover;
  });
  const sizeRule = rules.sizes[wish.size];
  const { labor, wrap } = sizeRule;

  // Бюджет подборщика — те же деньги, но без работы и упаковки: их цена добавит `priceProposal`.
  // Больше бюджета состав не покажем, поэтому дешевле собрать его сразу в рамках.
  const solverBudget = wish.budgetMaxKop - labor - wrap;
  if (!entries.length || solverBudget <= 0) {
    return { proposals: [], candidates: 0, rejected: [] };
  }

  const solvedQuery = {
    budgetMax: solverBudget,
    minPrice: 0,
    sizeTier: wish.size,
    density: query.density,
    colorScheme: query.colorScheme,
    mood: (query.mood || 'any') as 'any',
    shape: query.shape,
    includeColors: query.includeColors,
    excludeColors: query.excludeColors,
    excludedSpeciesIds: query.excludedSpeciesIds.flatMap((speciesId) =>
      entries.filter((e) => e.speciesId === speciesId).map((e) => e.id),
    ),
    requiredSpeciesGroups: query.requiredSpeciesGroups,
    pinnedSpeciesIds: query.pinnedSpeciesIds ?? [],
  };
  // Solver maps filler and greenery to one light role, but project validation separates their shares;
  // an all-filler light role breaks the greenery minimum and filler maximum.
  // Filler-free candidates come first; filler is offered only if fewer than three filler-free
  // candidates pass the existing rules.
  const gardenOnly = entries.filter((e) => view.species.get(e.speciesId)?.role !== 'filler');
  const variants = gardenOnly.length === entries.length ? [entries] : [gardenOnly, entries];
  const candidates: { items: { speciesId: string; species: CatalogEntry; count: number }[]; title: string; explanation: string }[] = [];
  const seenSignatures = new Set<string>();
  for (const candidateCatalog of variants) {
    for (const candidate of solveBouquets(candidateCatalog, solvedQuery, Infinity) as typeof candidates) {
      const signature = candidate.items
        .map((item) => `${item.speciesId}x${item.count}`)
        .sort()
        .join(',');
      if (seenSignatures.has(signature)) continue;
      seenSignatures.add(signature);
      candidates.push(candidate);
    }
  }

  const proposals: PricedProposal[] = [];
  const rejected: RejectedCandidate[] = [];
  for (const candidate of candidates) {
    const lines: ProposalLine[] = candidate.items.map((item) => {
      const lot = view.lots.get(item.speciesId);
      const species = lot ? view.species.get(lot.speciesId) : undefined;
      if (!species) throw new Error(`Партии ${item.speciesId} из подборщика нет на складе`);
      return { lotId: item.speciesId, qty: item.count, role: species.role };
    });
    const proposal: Proposal = {
      name: candidate.title,
      idea: candidate.explanation,
      palette: wish.palette ?? 'по остаткам',
      lines,
    };
    const result = validateProposal(proposal, wish, view, rules);
    if (!result.ok || !result.priced) {
      rejected.push({ name: candidate.title, errors: result.errors });
      continue;
    }
    if (proposals.some((p) => sameLines(p, result.priced!))) continue;
    // Одинаковые названия у разных составов путают: добавляем цвет акцента
    if (proposals.some((p) => p.name === result.priced!.name)) {
      const focalLot = result.priced.lines.find((l) => l.role === 'focal');
      const color = focalLot ? view.lots.get(focalLot.lotId)?.color : undefined;
      if (color) result.priced.name = `${result.priced.name} · ${color}`;
    }
    proposals.push(result.priced);
    if (proposals.length === MAX_PROPOSALS) break;
  }
  return { proposals, candidates: candidates.length, rejected };
}

function sameLines(a: Proposal, b: Proposal): boolean {
  const key = (p: Proposal) => p.lines.map((l) => `${l.lotId}x${l.qty}`).sort().join(',');
  return key(a) === key(b);
}
