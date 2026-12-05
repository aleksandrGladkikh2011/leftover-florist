import type { PricedProposal } from '../domain/types.js';
import type { StockView } from '../pricing/stock-view.js';

// Состав зашит в ссылку: 3D-странице на GitHub Pages не нужен бэкенд
export interface PreviewPayload {
  n: string;
  i: string;
  s: { sp: string; name: string; c: string; r: string; q: number; l: number }[];
}

export function previewUrl(base: string, p: PricedProposal, view: StockView): string {
  const payload: PreviewPayload = {
    n: p.name,
    i: p.idea,
    s: p.lines.map((l) => {
      const lot = view.lots.get(l.lotId)!;
      const sp = view.species.get(lot.speciesId)!;
      return { sp: sp.id, name: `${sp.name} ${lot.color}`, c: lot.hex, r: l.role, q: l.qty, l: lot.lengthCm };
    }),
  };
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${base}#${b64}`;
}
