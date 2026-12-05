/**
 * Подбор букета из фактического склада. Состав выбирает детерминированный подборщик
 * прототипа (`solveBouquets`), а окончательное слово о том, что можно показать покупателю,
 * остаётся за правилами проекта: `validateProposal` + `price`. Вариант, не прошедший
 * проверку, в предложение не попадает; цены прототипа не используются нигде.
 */

import type { PricedProposal, Proposal, ProposalLine, Rules, Size, Wish } from '../domain/types.js';
import type { StockView } from '../pricing/stock-view.js';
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

const MAX_CANDIDATES = 24;
const MAX_PROPOSALS = 3;

export function composeFromStock(wish: Wish, query: EngineQuery, view: StockView, rules: Rules): ComposeFromStockResult {
  const { entries, byLotId } = buildStockCatalog(view, rules);
  const sizeRule = rules.sizes[wish.size];
  const { labor, wrap } = sizeRule;

  // Бюджет подборщика — те же деньги, но без работы и упаковки: их цена добавит `priceProposal`.
  // Больше бюджета состав не покажем, поэтому дешевле собрать его сразу в рамках.
  const solverBudget = wish.budgetMaxKop - labor - wrap;
  if (!entries.length || solverBudget <= 0) {
    return { proposals: [], candidates: 0, rejected: [] };
  }

  const candidates = solveBouquets(
    entries,
    {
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
    },
    MAX_CANDIDATES,
  ) as { items: { speciesId: string; species: CatalogEntry; count: number }[]; title: string; explanation: string }[];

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
    proposals.push(result.priced);
    if (proposals.length === MAX_PROPOSALS) break;
  }
  return { proposals, candidates: candidates.length, rejected };
}

function sameLines(a: Proposal, b: Proposal): boolean {
  const key = (p: Proposal) => p.lines.map((l) => `${l.lotId}x${l.qty}`).sort().join(',');
  return key(a) === key(b);
}
