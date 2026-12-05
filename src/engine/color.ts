/** Цвет партии (hex из склада) в HSL, которым пользуется 3D-сцена прототипа. */

export type Hsl = [number, number, number];

export function hexToHsl(hex: string): Hsl {
  const raw = hex.replace('#', '').trim();
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  const num = Number.parseInt(full.slice(0, 6), 16);
  if (!Number.isFinite(num)) throw new Error(`Не разобрал цвет партии: ${hex}`);
  const r = ((num >> 16) & 255) / 255;
  const g = ((num >> 8) & 255) / 255;
  const b = (num & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, Math.round(l * 100)];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === r ? ((g - b) / d + (g < b ? 6 : 0)) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [Math.round(h * 60), Math.round(s * 100), Math.round(l * 100)];
}

/** Тот же тон, темнее и глуше: тени лепестков и внутренние слои. */
export function shadeHsl([h, s, l]: Hsl, dl = -8, ds = 0): Hsl {
  return [h, clamp(s + ds, 0, 100), clamp(l + dl, 0, 100)];
}

/** Смешение двух оттенков на цветовом круге: переход «середина — край». */
export function mixHsl(a: Hsl, b: Hsl, t: number): Hsl {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

/** Акцент (сердцевина, зев, тычинки): контрастнее основного тона. */
export function accentHsl([h, s, l]: Hsl): Hsl {
  const accentHue = (h + 40) % 360;
  return [accentHue, clamp(s + 15, 0, 100), clamp(l - 18, 12, 92)];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
