/**
 * Автономный 3D Canvas-рендерер для букетов и отдельных процедурных цветов.
 * Выполняет перспективную проекцию, z-сортировку полигонов, ботанический шейдинг
 * и отрисовку масштабной сетки/размерных линеек в сантиметрах.
 */

export const CAMERA_PRESETS = {
  'three-quarter': {
    label: 'Вид 3/4 (витрина)',
    yaw: 0.58,
    pitch: 0.36,
    zoom: 1.0,
    showDimensions: false,
  },
  'top-down': {
    label: 'Вид сверху (схема)',
    yaw: 0.08,
    pitch: 1.44,
    zoom: 1.05,
    showDimensions: false,
  },
  'side-scale': {
    label: 'Вид сбоку + масштаб (см)',
    yaw: 0.0,
    pitch: 0.03,
    zoom: 0.96,
    showDimensions: true,
  },
  'single-flower': {
    label: 'Макро одного цветка',
    yaw: 0.45,
    pitch: 0.28,
    zoom: 1.08,
    showDimensions: true,
  },
};

function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function scale3(v, s) {
  return [v[0] * s, v[1] * s, v[2] * s];
}

/** HSL (градусы, %, %) → RGB в [0, 1]. */
function hslToRgb([h, s, l]) {
  const sat = s / 100;
  const lig = l / 100;
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return lig - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/**
 * Поворачивает точку вокруг центра `pivot` на углы камеры `yaw` (вокруг Y) и `pitch` (вокруг X).
 */
function toCameraSpace(p, pivot, yaw, pitch) {
  const dx = p[0] - pivot[0];
  const dy = p[1] - pivot[1];
  const dz = p[2] - pivot[2];

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x1 = dx * cy + dz * sy;
  const z1 = -dx * sy + dz * cy;

  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y2 = dy * cp - z1 * sp;
  const z2 = dy * sp + z1 * cp;

  return [x1, y2, z2];
}

function projectPoint(camPt, cx, cy, camDist, pxPerUnit) {
  const depth = camDist - camPt[2];
  const safeDepth = Math.max(8, depth);
  const persp = camDist / safeDepth;
  return [
    cx + camPt[0] * persp * pxPerUnit,
    cy - camPt[1] * persp * pxPerUnit,
    camPt[2],
    persp,
  ];
}

function drawDimensionLine(ctx, x1, y1, x2, y2, text, labelOffset = { x: 0, y: 0 }, bounds = null) {
  ctx.save();
  ctx.strokeStyle = 'rgba(214, 228, 219, 0.78)';
  ctx.fillStyle = '#e8f0eb';
  ctx.lineWidth = 1.4;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Засечки на концах
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const perp = angle + Math.PI / 2;
  const tick = 5;
  for (const [px, py] of [
    [x1, y1],
    [x2, y2],
  ]) {
    ctx.beginPath();
    ctx.moveTo(px - Math.cos(perp) * tick, py - Math.sin(perp) * tick);
    ctx.lineTo(px + Math.cos(perp) * tick, py + Math.sin(perp) * tick);
    ctx.stroke();
  }

  ctx.font = '600 11px Inter, system-ui, -apple-system, sans-serif';
  const metrics = ctx.measureText(text);
  const padX = 6;
  const boxW = metrics.width + padX * 2;
  const boxH = 18;

  let mx = (x1 + x2) * 0.5 + labelOffset.x;
  let my = (y1 + y2) * 0.5 + labelOffset.y;
  if (bounds) {
    mx = clamp(mx, boxW / 2 + 6, bounds.width - boxW / 2 - 6);
    my = clamp(my, boxH / 2 + 6, bounds.height - boxH / 2 - 6);
  }

  ctx.fillStyle = 'rgba(22, 27, 25, 0.88)';
  ctx.strokeStyle = 'rgba(214, 228, 219, 0.32)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  // Адаптация: в Node-реализации canvas roundRect есть не везде — рисуем скругление сами
  roundedRectPath(ctx, mx - boxW / 2, my - boxH / 2, boxW, boxH, 4);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#eef4f0';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, mx, my + 0.5);
  ctx.restore();
}

/** Прямоугольник со скруглением без ctx.roundRect: он есть не во всех реализациях canvas. */
function roundedRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

let grainTile = null;

/** Плитка зерна 128×128 с фиксированным зерном генератора: при вращении камеры шум не мерцает. */
function grainPattern(ctx) {
  if (!grainTile) {
    const doc = ctx.canvas.ownerDocument;
    if (!doc) return null;
    grainTile = doc.createElement('canvas');
    grainTile.width = 128;
    grainTile.height = 128;
    const g = grainTile.getContext('2d');
    const img = g.createImageData(128, 128);
    let seed = 7;
    for (let i = 0; i < img.data.length; i += 4) {
      seed = (seed * 16807) % 2147483647;
      const v = 128 + (seed / 2147483647 - 0.5) * 96;
      img.data[i] = v;
      img.data[i + 1] = v;
      img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  }
  return ctx.createPattern(grainTile, 'repeat');
}

/**
 * Фотостудийная пост-обработка: свечение светлых мест (bloom), лёгкая цветокоррекция,
 * виньетка объектива и плёночное зерно. Без поддержки ctx.filter остаются виньетка и зерно.
 */
function applyStudioPostFx(ctx, canvas, width, height) {
  if (typeof ctx.filter === 'string') {
    // Адаптация: Node-реализация canvas может не поддержать filter — пост-обработка не должна ронять рендер
    try {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // Размытая копия с поднятым контрастом, сложенная «экраном»: светлые лепестки мягко сияют, тёмный фон не светлеет
    ctx.filter = `blur(${Math.max(2, Math.round(Math.min(canvas.width, canvas.height) * 0.018))}px) contrast(1.7) brightness(0.8)`;
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = 0.3;
    ctx.drawImage(canvas, 0, 0);
    ctx.filter = 'contrast(1.06) saturate(1.12)';
    ctx.globalCompositeOperation = 'copy';
    ctx.globalAlpha = 1;
    ctx.drawImage(canvas, 0, 0);
    ctx.restore();
    } catch {
      // без bloom: остаются виньетка и зерно
    }
  }
  const vignette = ctx.createRadialGradient(width * 0.5, height * 0.48, Math.min(width, height) * 0.38, width * 0.5, height * 0.48, Math.hypot(width, height) * 0.6);
  vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
  vignette.addColorStop(1, 'rgba(0, 0, 0, 0.42)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, width, height);
  const grain = grainPattern(ctx);
  if (grain) {
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = 0.07;
    ctx.fillStyle = grain;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }
}

/**
 * Отрисовывает 3D-меш на Canvas с заданной камерой, освещением и размерными аннотациями.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {{ vertices: number[][], faces: any[], boundsCm: any }} mesh
 * @param {Object} options
 */
export function renderMesh3D(canvas, mesh, options = {}) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const width = canvas.clientWidth || canvas.width;
  const height = canvas.clientHeight || canvas.height;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);

  // Тёмная студия: графитовый градиент, тёплый свет софтбокса за букетом и холодный контровой отсвет снизу
  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, '#2b302e');
  bgGrad.addColorStop(0.6, '#1c201e');
  bgGrad.addColorStop(1, '#121514');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);
  for (const [gx, gy, gr, rgb, alpha] of [
    [0.58, 0.34, 0.62, '255, 222, 184', 0.14],
    [0.3, 0.86, 0.5, '120, 168, 156', 0.08],
  ]) {
    const glow = ctx.createRadialGradient(width * gx, height * gy, 0, width * gx, height * gy, Math.max(width, height) * gr);
    glow.addColorStop(0, `rgba(${rgb}, ${alpha})`);
    glow.addColorStop(1, `rgba(${rgb}, 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
  }

  if (!mesh || mesh.vertices.length === 0 || mesh.faces.length === 0) {
    ctx.fillStyle = '#9aa39e';
    ctx.font = '14px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Нет геометрии для отображения', width / 2, height / 2);
    ctx.restore();
    return;
  }

  const preset = CAMERA_PRESETS[options.preset ?? 'three-quarter'] ?? CAMERA_PRESETS['three-quarter'];
  const yaw = options.yaw ?? preset.yaw;
  const pitch = options.pitch ?? preset.pitch;
  const zoom = options.zoom ?? preset.zoom;

  const { min, max, size } = mesh.boundsCm;
  const pivot = [
    (min[0] + max[0]) * 0.5,
    (min[1] + max[1]) * 0.48,
    (min[2] + max[2]) * 0.5,
  ];

  const maxDim = Math.max(size[0], size[1], size[2], 12);
  const showDimensions = options.showDimensions ?? preset.showDimensions;
  const camDist = maxDim * 3.1;
  const fillRatio = showDimensions ? 0.62 : 0.74;
  const pxPerUnit = (Math.min(width, height) * fillRatio * zoom) / maxDim;
  const cx = width * 0.5;
  const cy = height * (showDimensions ? 0.54 : 0.52);

  // Сетка основания на уровне min[1] (в сантиметрах, шаг 5 см)
  const gridStep = maxDim <= 18 ? 2 : 5;
  const gridHalf = Math.ceil(Math.max(size[0], size[2], 16) / 2 / gridStep + 1) * gridStep;
  const floorY = Math.min(0, min[1]);

  const project = (p) => projectPoint(toCameraSpace(p, pivot, yaw, pitch), cx, cy, camDist, pxPerUnit);
  const floorCenter = [(min[0] + max[0]) * 0.5, floorY, (min[2] + max[2]) * 0.5];

  // Сетка тает к краям: каждая линия рисуется отрезками с убывающей прозрачностью
  ctx.save();
  ctx.lineWidth = 1;
  const gridAlpha = (x, z) => 0.13 * Math.max(0, 1 - (x * x + z * z) / (gridHalf * gridHalf));
  for (let g = -gridHalf; g <= gridHalf; g += gridStep) {
    for (let t = -gridHalf; t < gridHalf; t += gridStep) {
      for (const [x0, z0, x1, z1] of [
        [g, t, g, t + gridStep],
        [t, g, t + gridStep, g],
      ]) {
        const a = gridAlpha((x0 + x1) * 0.5, (z0 + z1) * 0.5);
        if (a < 0.01) continue;
        const p0 = project([x0 + floorCenter[0], floorY, z0 + floorCenter[2]]);
        const p1 = project([x1 + floorCenter[0], floorY, z1 + floorCenter[2]]);
        ctx.strokeStyle = `rgba(206, 224, 214, ${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(p0[0], p0[1]);
        ctx.lineTo(p1[0], p1[1]);
        ctx.stroke();
      }
    }
  }
  ctx.restore();

  // Мягкие тени на полу: широкая полутень под всей композицией и плотная контактная у основания
  const drawFloorShadow = (center, radiusCm, alpha, rgb = '0, 0, 0') => {
    const pc = project(center);
    const rPx = radiusCm * pc[3] * pxPerUnit;
    if (!(rPx > 1)) return;
    ctx.save();
    ctx.translate(pc[0], pc[1]);
    ctx.scale(1, Math.max(0.08, Math.sin(pitch)));
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rPx);
    g.addColorStop(0, `rgba(${rgb}, ${alpha})`);
    g.addColorStop(0.55, `rgba(${rgb}, ${alpha * 0.45})`);
    g.addColorStop(1, `rgba(${rgb}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rPx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };
  drawFloorShadow(floorCenter, Math.max(size[0], size[2], 6) * 0.9, 0.07, '255, 236, 210');
  drawFloorShadow(floorCenter, Math.max(size[0], size[2], 6) * 0.42, 0.3);
  let lowX = 0;
  let lowZ = 0;
  let lowN = 0;
  let lowR = 0;
  for (const v of mesh.vertices) {
    if (v[1] < min[1] + 1.2) {
      lowX += v[0];
      lowZ += v[2];
      lowN += 1;
    }
  }
  if (lowN > 0) {
    lowX /= lowN;
    lowZ /= lowN;
    for (const v of mesh.vertices) {
      if (v[1] < min[1] + 1.2) lowR = Math.max(lowR, Math.hypot(v[0] - lowX, v[2] - lowZ));
    }
    drawFloorShadow([lowX, floorY, lowZ], Math.max(1.2, lowR * 1.5), 0.5);
  }

  // В режиме "Вид сверху" рисуем концентрические окружности масштаба (5 см)
  if (options.preset === 'top-down') {
    ctx.save();
    ctx.strokeStyle = 'rgba(206, 224, 214, 0.2)';
    ctx.setLineDash([3, 4]);
    for (let rad = 5; rad <= 20; rad += 5) {
      ctx.beginPath();
      for (let s = 0; s <= 40; s += 1) {
        const a = (s / 40) * Math.PI * 2;
        const p = projectPoint(
          toCameraSpace([Math.cos(a) * rad, max[1] * 0.75, Math.sin(a) * rad], pivot, yaw, pitch),
          cx,
          cy,
          camDist,
          pxPerUnit,
        );
        if (s === 0) ctx.moveTo(p[0], p[1]);
        else ctx.lineTo(p[0], p[1]);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // Преобразуем все вершины в пространство камеры и на экран
  const camVerts = mesh.vertices.map((v) => toCameraSpace(v, pivot, yaw, pitch));
  const projVerts = camVerts.map((cv) => projectPoint(cv, cx, cy, camDist, pxPerUnit));

  // Сглаженные нормали: площадь-взвешенное усреднение по вершинам (внутри каждой поверхности)
  const faceCount = mesh.faces.length;
  const vNormals = new Float64Array(mesh.vertices.length * 3);
  const faceN = new Float64Array(faceCount * 3);
  for (let i = 0; i < faceCount; i += 1) {
    const [i0, i1, i2] = mesh.faces[i].indices;
    const n = cross3(sub3(camVerts[i1], camVerts[i0]), sub3(camVerts[i2], camVerts[i0]));
    faceN[i * 3] = n[0];
    faceN[i * 3 + 1] = n[1];
    faceN[i * 3 + 2] = n[2];
    for (const idx of [i0, i1, i2]) {
      vNormals[idx * 3] += n[0];
      vNormals[idx * 3 + 1] += n[1];
      vNormals[idx * 3 + 2] += n[2];
    }
  }

  // Свет задан в пространстве камеры: тёплый ключевой сверху-справа, холодный заполняющий слева, контровой сзади
  const keyLight = normalize3([0.45, 0.75, 0.5]);
  const fillLight = normalize3([-0.7, 0.15, 0.6]);
  const rimLight = normalize3([-0.25, 0.5, -0.85]);
  const upCam = [0, Math.cos(pitch), Math.sin(pitch)];
  const SKY = [0.58, 0.59, 0.63];
  const GROUND = [0.42, 0.39, 0.35];
  const KEY = [0.54, 0.51, 0.45];
  const FILL = [0.14, 0.16, 0.2];
  const BG = [0.11, 0.125, 0.118];
  const MATERIAL = {
    petal: { wrap: 0.45, trans: 0.3, ks: 0.05, shin: 8, sss: 0.16 },
    corona: { wrap: 0.3, trans: 0.25, ks: 0.06, shin: 10, sss: 0.12 },
    center: { wrap: 0.1, trans: 0, ks: 0.1, shin: 16 },
    leaf: { wrap: 0.2, trans: 0.16, ks: 0.16, shin: 22, sss: 0.06 },
    stem: { wrap: 0.15, trans: 0.05, ks: 0.14, shin: 18 },
    ribbon: { wrap: 0.3, trans: 0.1, ks: 0.32, shin: 26 },
    kraft: { wrap: 0.35, trans: 0.12, ks: 0.03, shin: 6, sss: 0.04 },
    film: { wrap: 0, trans: 0, ks: 0.8, shin: 60 },
  };
  // Мягкое плечо тон-маппинга: белые лепестки сохраняют светотень и не сливаются с фоном
  const shoulder = (c) => (c <= 0.7 ? c : 0.7 + 0.26 * (1 - Math.exp(-(c - 0.7) / 0.26)));

  const drawList = [];
  for (let i = 0; i < faceCount; i += 1) {
    const face = mesh.faces[i];
    const [i0, i1, i2] = face.indices;
    const c0 = camVerts[i0];
    const c1 = camVerts[i1];
    const c2 = camVerts[i2];
    const centroid = [(c0[0] + c1[0] + c2[0]) / 3, (c0[1] + c1[1] + c2[1]) / 3, (c0[2] + c1[2] + c2[2]) / 3];
    const view = normalize3([-centroid[0], -centroid[1], camDist - centroid[2]]);

    // Нормаль грани = среднее нормалей её вершин; разворачиваем к зрителю (поверхности двусторонние)
    let n = [0, 0, 0];
    for (const idx of [i0, i1, i2]) {
      const vn = normalize3([vNormals[idx * 3], vNormals[idx * 3 + 1], vNormals[idx * 3 + 2]]);
      n = [n[0] + vn[0], n[1] + vn[1], n[2] + vn[2]];
    }
    n = normalize3(n);
    const geomSide = faceN[i * 3] * view[0] + faceN[i * 3 + 1] * view[1] + faceN[i * 3 + 2] * view[2];
    if (geomSide < 0) n = scale3(n, -1);
    const nv = Math.max(0, dot3(n, view));

    const mat = MATERIAL[face.part] ?? MATERIAL.petal;
    const albedo = hslToRgb(face.color);
    const nk = dot3(n, keyLight);
    const keyTerm = Math.max(0, (nk + mat.wrap) / (1 + mat.wrap));
    const fillTerm = Math.max(0, dot3(n, fillLight));
    const hemi = 0.5 + 0.5 * dot3(n, upCam);
    const trans = mat.trans * Math.max(0, -nk);
    const fres = Math.pow(1 - nv, 3);
    const rimTerm = fres * (0.4 + 0.6 * Math.max(0, dot3(n, rimLight))) * 0.32;
    const half = normalize3([keyLight[0] + view[0], keyLight[1] + view[1], keyLight[2] + view[2]]);
    const spec = mat.ks * Math.pow(Math.max(0, dot3(n, half)), mat.shin);
    const fog = clamp(0.5 - centroid[2] / maxDim, 0, 1) * 0.12;

    const rgb = [0, 1, 2].map((k) => {
      const light = GROUND[k] + (SKY[k] - GROUND[k]) * hemi + KEY[k] * keyTerm + FILL[k] * fillTerm + trans * (1 - 0.1 * k);
      // sss — подповерхностное рассеяние: тени лепестка остаются насыщенными, а не серыми
      let c = albedo[k] * light + (mat.sss ?? 0) * albedo[k] * albedo[k] + rimTerm * (0.5 + 0.5 * albedo[k]) + spec;
      c = shoulder(c);
      return c + (BG[k] - c) * fog;
    });

    let opacity = face.opacity ?? 1;
    if (face.part === 'film') {
      // Слюда: прозрачная в центре, плотнее и светлее у силуэта (френель)
      opacity = clamp(opacity * 0.4 + fres * 0.45 + spec * 0.6, 0.04, 0.75);
      for (let k = 0; k < 3; k += 1) rgb[k] = rgb[k] + (1 - rgb[k]) * fres * 0.4;
    }

    drawList.push({
      avgZ: centroid[2],
      p0: projVerts[i0],
      p1: projVerts[i1],
      p2: projVerts[i2],
      css: `rgb(${Math.round(clamp(rgb[0], 0, 1) * 255)}, ${Math.round(clamp(rgb[1], 0, 1) * 255)}, ${Math.round(clamp(rgb[2], 0, 1) * 255)})`,
      opacity,
    });
  }

  // Сортировка от дальних к ближним (слюда с opacity < 1 корректно пропускает стебли)
  drawList.sort((a, b) => a.avgZ - b.avgZ);

  ctx.lineJoin = 'round';
  for (const tri of drawList) {
    ctx.beginPath();
    ctx.moveTo(tri.p0[0], tri.p0[1]);
    ctx.lineTo(tri.p1[0], tri.p1[1]);
    ctx.lineTo(tri.p2[0], tri.p2[1]);
    ctx.closePath();
    if (tri.opacity < 1) {
      ctx.globalAlpha = tri.opacity;
      ctx.fillStyle = tri.css;
      ctx.fill();
      ctx.globalAlpha = 1;
    } else {
      // Обводка цветом самой грани закрывает щели антиалиасинга без тёмного «каркаса»
      ctx.fillStyle = tri.css;
      ctx.strokeStyle = tri.css;
      ctx.lineWidth = 0.6;
      ctx.fill();
      ctx.stroke();
    }
  }

  applyStudioPostFx(ctx, canvas, width, height);

  // Размерные линейки в сантиметрах (поверх пост-обработки, чтобы оставались чёткими)
  if (showDimensions) {
    const dimBounds = { width, height };
    const padX = Math.max(1.5, size[0] * 0.06);
    const padY = Math.max(1.2, size[1] * 0.06);
    const rightBoundX = max[0] + padX;
    const pBottom = projectPoint(toCameraSpace([rightBoundX, min[1], 0], pivot, yaw, pitch), cx, cy, camDist, pxPerUnit);
    const pTop = projectPoint(toCameraSpace([rightBoundX, max[1], 0], pivot, yaw, pitch), cx, cy, camDist, pxPerUnit);
    drawDimensionLine(
      ctx,
      pBottom[0],
      pBottom[1],
      pTop[0],
      pTop[1],
      `H = ${size[1].toFixed(1)} см`,
      { x: 0, y: 0 },
      dimBounds,
    );

    const widthY = max[1] + padY;
    const pLeft = projectPoint(toCameraSpace([min[0], widthY, 0], pivot, yaw, pitch), cx, cy, camDist, pxPerUnit);
    const pRight = projectPoint(toCameraSpace([max[0], widthY, 0], pivot, yaw, pitch), cx, cy, camDist, pxPerUnit);
    drawDimensionLine(
      ctx,
      pLeft[0],
      pLeft[1],
      pRight[0],
      pRight[1],
      `Ø = ${Math.max(size[0], size[2]).toFixed(1)} см`,
      { x: 0, y: -12 },
      dimBounds,
    );
  }

  // Небольшой водяной знак шкалы в левом нижнем углу; витрина покупателя его отключает (hud: false)
  if (options.hud ?? true) {
    ctx.fillStyle = 'rgba(226, 236, 230, 0.58)';
    ctx.font = '500 11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`Шаг сетки: ${gridStep} см • Полигонов: ${mesh.faces.length}`, 12, height - 12);
  }

  ctx.restore();
}
