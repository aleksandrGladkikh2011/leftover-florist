/**
 * Процедурные 3D-модели 5 архетипов цветов, сборка 3D-сцены букета и экспорт в .OBJ.
 * Все координаты в сантиметрах (1.0 = 1 см).
 */

const GOLDEN_ANGLE_RAD = (137.507764 * Math.PI) / 180;

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(v, s) {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function lerp3(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Детерминированный псевдо-шум в [-1, 1]: модели одинаковы при каждой сборке. */
function jitter(index, salt = 1) {
  const x = Math.sin((index + 1) * 12.9898 + salt * 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

/** Направление «к зрителю» пресета single-flower (yaw 0.45): одиночный цветок повёрнут лицом к камере. */
const VIEW_FACING_DIR = normalize3([-0.43, 0, 0.9]);

/**
 * Строит ортонормированный базис { right, up, forward } так, чтобы `up` совпадал с targetDir.
 */
function basisFromUp(targetDir) {
  const up = normalize3(targetDir);
  const ref = Math.abs(up[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
  const right = normalize3(cross3(ref, up));
  const forward = normalize3(cross3(up, right));
  return { right, up, forward };
}

/** Базис с осью `up` и `forward`, повёрнутым к forwardHint (лицо цветка к зрителю или наружу букета). */
function basisFromUpForward(upDir, forwardHint) {
  const up = normalize3(upDir);
  const f = sub3(forwardHint, scale3(up, dot3(forwardHint, up)));
  if (Math.hypot(f[0], f[1], f[2]) < 1e-3) return basisFromUp(upDir);
  const forward = normalize3(f);
  return { right: cross3(forward, up), up, forward };
}

function transformPoint(p, origin, basis) {
  return [
    origin[0] + p[0] * basis.right[0] + p[1] * basis.up[0] + p[2] * basis.forward[0],
    origin[1] + p[0] * basis.right[1] + p[1] * basis.up[1] + p[2] * basis.forward[1],
    origin[2] + p[0] * basis.right[2] + p[1] * basis.up[2] + p[2] * basis.forward[2],
  ];
}

function rotateX(p, rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c];
}

function rotateY(p, rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c];
}

/** Квадратичная кривая Безье p0 → p2 с контрольной точкой p1 (n + 1 точек). */
function bezierPoints(p0, p1, p2, n) {
  const pts = [];
  for (let i = 0; i <= n; i += 1) {
    const t = i / n;
    const a = (1 - t) * (1 - t);
    const b = 2 * (1 - t) * t;
    const c = t * t;
    pts.push([
      a * p0[0] + b * p1[0] + c * p2[0],
      a * p0[1] + b * p1[1] + c * p2[1],
      a * p0[2] + b * p1[2] + c * p2[2],
    ]);
  }
  return pts;
}

/**
 * Вспомогательный билдер треугольного меша с автоматическим расчётом габаритов.
 */
function createMeshBuilder() {
  /** @type {number[][]} */
  const vertices = [];
  /** @type {Array<{ indices: [number, number, number], color: [number, number, number], part: string, role: string, speciesId: string, opacity?: number }>} */
  const faces = [];

  function addVertex(v) {
    vertices.push([v[0], v[1], v[2]]);
    return vertices.length - 1;
  }

  function addTriangle(i0, i1, i2, meta) {
    faces.push({
      indices: [i0, i1, i2],
      color: meta.color,
      part: meta.part ?? 'petal',
      role: meta.role ?? 'secondary',
      speciesId: meta.speciesId ?? 'unknown',
      opacity: meta.opacity ?? 1,
    });
  }

  function addQuad(i0, i1, i2, i3, meta) {
    addTriangle(i0, i1, i2, meta);
    addTriangle(i0, i2, i3, meta);
  }

  /**
   * Добавляет сетку вершин (rows x cols) как треугольные полосы.
   */
  function addGrid(gridPoints, meta, closedCols = false) {
    const rows = gridPoints.length;
    const cols = gridPoints[0]?.length ?? 0;
    if (rows < 2 || cols < 2) return;

    const indexGrid = gridPoints.map((row) => row.map((pt) => addVertex(pt)));

    for (let r = 0; r < rows - 1; r += 1) {
      const colLimit = closedCols ? cols : cols - 1;
      for (let c = 0; c < colLimit; c += 1) {
        const cNext = (c + 1) % cols;
        const color =
          typeof meta.colorFn === 'function' ? meta.colorFn(r, c, rows, cols) : meta.color;
        addQuad(
          indexGrid[r][c],
          indexGrid[r + 1][c],
          indexGrid[r + 1][cNext],
          indexGrid[r][cNext],
          { ...meta, color },
        );
      }
    }
  }

  /**
   * Добавляет трубку вдоль полилинии точек.
   */
  function addTube(points, radiusStart, radiusEnd, sides, meta) {
    if (points.length < 2) return;
    const rings = [];
    for (let i = 0; i < points.length; i += 1) {
      const t = i / (points.length - 1);
      const r = radiusStart + (radiusEnd - radiusStart) * t;
      const tangent =
        i === 0
          ? sub3(points[1], points[0])
          : i === points.length - 1
            ? sub3(points[i], points[i - 1])
            : sub3(points[i + 1], points[i - 1]);
      const basis = basisFromUp(tangent);
      const ring = [];
      for (let s = 0; s < sides; s += 1) {
        const a = (s / sides) * Math.PI * 2;
        const p = add3(
          points[i],
          add3(scale3(basis.right, Math.cos(a) * r), scale3(basis.forward, Math.sin(a) * r)),
        );
        ring.push(p);
      }
      rings.push(ring);
    }
    addGrid(rings, meta, true);
  }

  /**
   * Добавляет сферу/эллипсоид.
   */
  function addEllipsoid(center, rx, ry, rz, latSteps, lonSteps, meta) {
    const grid = [];
    for (let i = 0; i <= latSteps; i += 1) {
      const phi = (i / latSteps) * Math.PI;
      const row = [];
      for (let j = 0; j < lonSteps; j += 1) {
        const theta = (j / lonSteps) * Math.PI * 2;
        row.push([
          center[0] + rx * Math.sin(phi) * Math.cos(theta),
          center[1] + ry * Math.cos(phi),
          center[2] + rz * Math.sin(phi) * Math.sin(theta),
        ]);
      }
      grid.push(row);
    }
    addGrid(grid, meta, true);
  }

  function build() {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (const v of vertices) {
      if (v[0] < minX) minX = v[0];
      if (v[0] > maxX) maxX = v[0];
      if (v[1] < minY) minY = v[1];
      if (v[1] > maxY) maxY = v[1];
      if (v[2] < minZ) minZ = v[2];
      if (v[2] > maxZ) maxZ = v[2];
    }

    if (!Number.isFinite(minX)) {
      minX = maxX = minY = maxY = minZ = maxZ = 0;
    }

    return {
      vertices,
      faces,
      boundsCm: {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
        size: [maxX - minX, maxY - minY, maxZ - minZ],
      },
    };
  }

  return { addVertex, addTriangle, addQuad, addGrid, addTube, addEllipsoid, build };
}

/**
 * Тело вращения вокруг локальной оси Y: profile — пары [y, r], toWorld — перевод в мировые координаты.
 */
function addLathe(builder, profile, sides, toWorld, meta) {
  const grid = profile.map(([y, r]) => {
    const row = [];
    for (let s = 0; s < sides; s += 1) {
      const th = (s / sides) * Math.PI * 2;
      row.push(toWorld([r * Math.cos(th), y, r * Math.sin(th)]));
    }
    return row;
  });
  builder.addGrid(grid, meta, true);
}

/**
 * Ботанический лепесток / лист как поверхность (rows x cols) в локальных координатах:
 * x — поперёк, y — нормаль (внутренняя сторона, к оси цветка), z — от основания к кончику.
 * Средняя линия интегрируется по углу изгиба, поэтому отгиб не растягивает лепесток.
 *
 * shape: 'lanceolate' (заострённый), 'obovate' (округлая верхушка), 'strap' (язычковый),
 *        'fan' (веер с усечённым краем, гвоздика), 'round' (монетка эвкалипта).
 * incurve — изгиб внутрь по всей длине (рад), reflex — отгиб кончика наружу (рад).
 */
function makePetalPoints({
  lengthCm,
  widthCm,
  shape = 'lanceolate',
  pointiness = 0.72,
  baseWidth = 0.2,
  widest = 0.6,
  apex = 0,
  cupDepth = 0.2,
  fold = 0,
  incurve = 0,
  reflex = 0,
  edgeRoll = 0,
  ruffleAmp = 0,
  ruffleFreq = 4,
  serrate = 0,
  uSteps = 5,
  vSteps = 4,
}) {
  const widthAt = (u) => {
    switch (shape) {
      case 'obovate': {
        if (u <= widest) return baseWidth + (1 - baseWidth) * Math.sin((Math.PI / 2) * (u / widest));
        const s = (u - widest) / (1 - widest);
        return Math.pow(Math.max(0, 1 - s * s), 0.5 + apex);
      }
      case 'strap': {
        if (u < 0.14) return baseWidth + (1 - baseWidth) * Math.sin((Math.PI / 2) * (u / 0.14));
        if (u < 0.84) return 1;
        const s = (u - 0.84) / 0.16;
        return Math.sqrt(Math.max(0, 1 - s * s));
      }
      case 'fan':
        return baseWidth + (1 - baseWidth) * Math.pow(u, 0.6);
      case 'round':
        return Math.sqrt(Math.max(0, 1 - (2 * u - 1) * (2 * u - 1)));
      default:
        return Math.sin(Math.PI * Math.pow(u, pointiness));
    }
  };
  const bendAt = (u) => reflex * Math.pow(u, 2.5) - incurve * Math.pow(u, 1.2);
  // У округлых форм строки сгущаются к кончику, чтобы скругление не было гранёным
  const tipDense = shape === 'obovate' || shape === 'strap';

  const grid = [];
  let cy = 0;
  let cz = 0;
  let prevU = 0;
  for (let i = 0; i <= uSteps; i += 1) {
    const s = i / uSteps;
    const u = tipDense ? 1 - Math.pow(1 - s, 1.3) : s;
    for (let k = 0; k < 6; k += 1) {
      const um = prevU + ((k + 0.5) / 6) * (u - prevU);
      const a = bendAt(um);
      const ds = ((u - prevU) / 6) * lengthCm;
      cy -= Math.sin(a) * ds;
      cz += Math.cos(a) * ds;
    }
    prevU = u;

    const a = bendAt(u);
    const ny = Math.cos(a);
    const nz = Math.sin(a);
    const ty = -Math.sin(a);
    const tz = Math.cos(a);
    const f = widthAt(u);
    const halfW = widthCm * 0.5 * f;

    const row = [];
    for (let j = 0; j <= vSteps; j += 1) {
      const v = (j / vSteps) * 2 - 1; // [-1, 1] поперёк лепестка
      const av = Math.abs(v);
      let off = (v * v - 0.3) * cupDepth * f + fold * av * f - edgeRoll * av * av * av * u * u;
      if (ruffleAmp > 0) off += ruffleAmp * Math.pow(u, 1.3) * Math.sin(v * Math.PI * ruffleFreq);
      const along = serrate > 0 && i === uSteps ? serrate * (j % 2 === 0 ? 1 : -1) : 0;
      row.push([v * halfW, cy + ny * off + ty * along, cz + nz * off + tz * along]);
    }
    grid.push(row);
  }
  return grid;
}

function transformGrid(grid, fn) {
  return grid.map((row) => row.map(fn));
}

/**
 * Ставит лепесток вокруг оси цветка: splay — отклонение от оси (0 — вертикально, π/2 — горизонтально),
 * angle — азимут, radial — отступ от оси, lift — подъём вдоль оси.
 */
function placePetal(grid, { splay, angle, radial = 0, lift = 0 }, toWorld) {
  return transformGrid(grid, (pt) => {
    const upright = rotateX(pt, -(Math.PI * 0.5 - splay));
    return toWorld(rotateY([upright[0], upright[1] + lift, upright[2] + radial], angle));
  });
}

function shadeHsl(hsl, dl = 0, ds = 0, dh = 0) {
  return [
    ((hsl[0] + dh) % 360 + 360) % 360,
    Math.max(0, Math.min(100, hsl[1] + ds)),
    Math.max(4, Math.min(98, hsl[2] + dl)),
  ];
}

function mixHsl(a, b, t) {
  const dh = ((b[0] - a[0] + 540) % 360) - 180;
  return [(a[0] + dh * t + 360) % 360, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Цвет по строкам сетки: от основания (base) к кончику (tip). */
function rowGradient(base, tip, ease = 0.6) {
  return (r, _c, rows) => mixHsl(base, tip, smoothstep(0, ease, (r + 0.5) / Math.max(1, rows - 1)));
}

function metaFor(species, part, color, extra = {}) {
  return { part, color, role: species.role, speciesId: species.id, ...extra };
}

// ==================== 5 ПРОЦЕДУРНЫХ 3D-АРХЕТИПОВ ====================

/**
 * 1. CoronaStar: Нарцисс (плоский белый околоцветник + короткая коронка с алой каймой),
 *    Лилия (трубчатый цветок с отогнутыми лепестками и тычинками), Фрезия (однобокий колос).
 */
function appendCoronaStarHead(builder, species, origin, basis, highDetail) {
  const p = species.archetypeParams;
  if (p.variant === 'freesia') {
    appendFreesiaSpike(builder, species, origin, basis, highDetail);
    return;
  }

  const isLily = p.variant === 'lily';
  const tiltRad = ((p.tiltDeg ?? 45) * Math.PI) / 180;
  const pedicel = isLily ? 0.9 : 1.3; // цветоножка с завязью между стеблем и цветком
  const toStem = (pt) => transformPoint(pt, origin, basis);
  const toHead = (pt) => transformPoint(rotateX([pt[0], pt[1] + pedicel, pt[2]], tiltRad), origin, basis);

  // Цветоножка плавно переходит из оси стебля в ось наклонённого цветка
  builder.addTube(
    [origin, toStem([0, pedicel * 0.45, 0]), toHead([0, -pedicel * 0.35, 0]), toHead([0, 0.05, 0])],
    species.stemThicknessCm * 0.42,
    isLily ? 0.3 : 0.26,
    highDetail ? 7 : 5,
    metaFor(species, 'stem', isLily ? [95, 34, 50] : [78, 42, 50]),
  );

  // Плёнчатый прицветник нарцисса у верхушки стебля
  if (!isLily) {
    const spathe = makePetalPoints({
      lengthCm: 2.4,
      widthCm: 0.7,
      pointiness: 0.55,
      cupDepth: 0.12,
      reflex: 0.5,
      uSteps: highDetail ? 4 : 2,
      vSteps: 2,
    });
    builder.addGrid(
      placePetal(spathe, { splay: 0.4, angle: Math.PI, radial: 0.15, lift: -0.3 }, toStem),
      metaFor(species, 'leaf', [38, 40, 70], { colorFn: rowGradient([60, 30, 60], [34, 42, 74], 0.7) }),
    );
  }

  const petalCount = p.petalCount ?? 6;
  const L = p.petalLengthCm ?? 3.4;
  const W = p.petalWidthCm ?? 1.85;
  const vSteps = highDetail ? 6 : 3;
  const petalBase = isLily ? species.secondaryColorHsl : mixHsl([58, 60, 84], species.colorHsl, 0.4);

  for (let k = 0; k < petalCount; k += 1) {
    const isOuter = k % 2 === 0;
    const grid = isLily
      ? makePetalPoints({
          lengthCm: L * (isOuter ? 1 : 0.97),
          widthCm: W * (isOuter ? 0.88 : 1),
          shape: 'obovate',
          baseWidth: 0.16,
          widest: 0.5,
          apex: 1.2,
          cupDepth: 0.42,
          reflex: isOuter ? 1.95 : 1.75,
          edgeRoll: 0.18,
          ruffleAmp: 0.05,
          ruffleFreq: 2,
          uSteps: highDetail ? 10 : 5,
          vSteps,
        })
      : makePetalPoints({
          lengthCm: L * (isOuter ? 1 : 0.95),
          widthCm: W * (isOuter ? 1.08 : 0.94),
          shape: 'obovate',
          baseWidth: 0.34,
          widest: 0.52,
          apex: 0.7,
          cupDepth: 0.14,
          reflex: 0.24,
          ruffleAmp: 0.03,
          ruffleFreq: 1.5,
          uSteps: highDetail ? 7 : 4,
          vSteps,
        });

    const placed = placePetal(
      grid,
      {
        splay: isLily ? (isOuter ? 0.44 : 0.38) : isOuter ? 1.38 : 1.3,
        angle: (k / petalCount) * Math.PI * 2,
        radial: isLily ? 0.18 : 0.3,
        lift: isOuter || isLily ? 0 : 0.07,
      },
      toHead,
    );
    builder.addGrid(
      placed,
      metaFor(species, 'petal', species.colorHsl, {
        colorFn: rowGradient(petalBase, species.colorHsl, isLily ? 0.5 : 0.35),
      }),
    );
  }

  if (isLily) {
    // Зеленоватое горло, тычинки на изогнутых нитях и пестик с трёхлопастным рыльцем
    addLathe(
      builder,
      [
        [0, 0.12],
        [0.9, 0.42],
        [1.9, 0.78],
      ],
      highDetail ? 12 : 6,
      toHead,
      metaFor(species, 'corona', species.secondaryColorHsl),
    );
    const stamenLen = p.stamenLengthCm ?? 5.6;
    const stamenCount = p.stamenCount ?? 6;
    for (let s = 0; s < stamenCount; s += 1) {
      const th = (s / stamenCount) * Math.PI * 2 + 0.3;
      const reach = 1.3 + 0.25 * jitter(s, 4);
      const tip = [Math.cos(th) * reach, stamenLen, Math.sin(th) * reach];
      builder.addTube(
        bezierPoints([0, 0.4, 0], [Math.cos(th) * 0.25, stamenLen * 0.6, Math.sin(th) * 0.25], tip, 4).map(toHead),
        0.05,
        0.035,
        4,
        metaFor(species, 'center', [80, 30, 84]),
      );
      builder.addEllipsoid(toHead(tip), 0.2, 0.13, 0.2, 3, 6, metaFor(species, 'center', species.accentColorHsl));
    }
    const styleTip = [0.2, stamenLen + 0.7, 0];
    builder.addTube([toHead([0, 0.4, 0]), toHead(styleTip)], 0.07, 0.06, 4, metaFor(species, 'center', [86, 34, 76]));
    builder.addEllipsoid(toHead(styleTip), 0.2, 0.16, 0.2, 3, 6, metaFor(species, 'center', [90, 36, 66]));
    return;
  }

  // Короткая чашевидная коронка: зелёный «глазок», жёлтые стенки, гофрированная алая кайма
  const coronaRows = highDetail ? 6 : 3;
  const coronaCols = highDetail ? 36 : 18;
  const cRadius = p.coronaRadiusCm ?? 0.8;
  const cHeight = p.coronaHeightCm ?? 0.55;
  const rAmp = p.coronaRuffleAmp ?? 0.09;
  const rFreq = p.coronaRuffleFreq ?? 14;

  const coronaGrid = [];
  for (let r = 0; r <= coronaRows; r += 1) {
    const u = r / coronaRows;
    const row = [];
    for (let c = 0; c < coronaCols; c += 1) {
      const th = (c / coronaCols) * Math.PI * 2;
      const rad = cRadius * (0.5 + 0.5 * Math.pow(u, 0.7)) + Math.pow(u, 1.5) * rAmp * Math.sin(rFreq * th);
      const y = 0.1 + u * cHeight + u * u * rAmp * 0.7 * Math.cos(rFreq * th);
      row.push(toHead([rad * Math.cos(th), y, rad * Math.sin(th)]));
    }
    coronaGrid.push(row);
  }
  builder.addGrid(
    coronaGrid,
    metaFor(species, 'corona', species.secondaryColorHsl, {
      colorFn: (r, _c, rows) => {
        const u = (r + 0.5) / (rows - 1);
        if (u >= 0.7) return species.accentColorHsl;
        if (u < 0.25) return mixHsl([80, 55, 42], species.secondaryColorHsl, u / 0.25);
        return species.secondaryColorHsl;
      },
    }),
    true,
  );
  // Донце коронки закрывает просвет в трубку
  addLathe(
    builder,
    [
      [0.1, 0],
      [0.1, cRadius * 0.52],
    ],
    highDetail ? 12 : 6,
    toHead,
    metaFor(species, 'corona', [78, 52, 40]),
  );
  const stamenCount = Math.min(3, p.stamenCount ?? 3);
  for (let s = 0; s < stamenCount; s += 1) {
    const th = (s / stamenCount) * Math.PI * 2 + 0.4;
    builder.addEllipsoid(
      toHead([Math.cos(th) * 0.16, 0.28, Math.sin(th) * 0.16]),
      0.08,
      0.11,
      0.08,
      2,
      5,
      metaFor(species, 'center', [46, 90, 58]),
    );
  }
}

/**
 * Фрезия: ось соцветия выгибается вбок почти горизонтально, на ней воронковидные цветки
 * убывающего размера и бутоны к концу колоса.
 */
function appendFreesiaSpike(builder, species, origin, basis, highDetail) {
  const p = species.archetypeParams;
  const toWorld = (pt) => transformPoint(pt, origin, basis);
  const dirToWorld = (d) => transformPoint(d, [0, 0, 0], basis);

  const segs = highDetail ? 10 : 6;
  const spikeLen = 6.5;
  const pts = [];
  const tangents = [];
  let pos = [0, 0, 0];
  for (let i = 0; i <= segs; i += 1) {
    const a = 1.5 * Math.pow(i / segs, 0.75); // угол от вертикали
    const dir = [Math.sin(a), Math.cos(a), 0];
    pts.push(pos);
    tangents.push(dir);
    pos = add3(pos, scale3(dir, spikeLen / segs));
  }
  builder.addTube(pts.map(toWorld), 0.13, 0.06, highDetail ? 6 : 4, metaFor(species, 'stem', [105, 38, 40]));

  const cR = p.coronaRadiusCm ?? 0.8;
  const cH = p.coronaHeightCm ?? 1.9;
  const L = p.petalLengthCm ?? 2.6;
  const W = p.petalWidthCm ?? 1.25;
  const throat = species.accentColorHsl;
  const blooms = [
    { s: 0.16, k: 1.0, open: true },
    { s: 0.34, k: 0.86, open: true },
    { s: 0.5, k: 0.72, open: true },
    { s: 0.64, k: 0.62, open: false },
    { s: 0.76, k: 0.5, open: false },
    { s: 0.87, k: 0.4, open: false },
    { s: 0.97, k: 0.32, open: false },
  ];

  for (const [idx, bloom] of blooms.entries()) {
    const i = Math.round(bloom.s * segs);
    const tan = tangents[i];
    const at = pts[i];
    const k = bloom.k;

    if (bloom.open) {
      const axis = dirToWorld(normalize3([tan[0] * 0.45, 0.85, 0.35]));
      const fb = basisFromUpForward(axis, dirToWorld([0, 0, 1]));
      const fOrigin = toWorld(add3(at, [0, 0.08, 0]));
      const toFlower = (pt) => transformPoint(pt, fOrigin, fb);
      // Воронка с жёлтым горлом
      addLathe(
        builder,
        [
          [0, 0.12 * k],
          [cH * 0.45 * k, cR * 0.42 * k],
          [cH * k, cR * k],
        ],
        highDetail ? 12 : 7,
        toFlower,
        metaFor(species, 'corona', species.colorHsl, {
          colorFn: rowGradient(mixHsl(throat, [60, 30, 92], 0.4), species.colorHsl, 0.9),
        }),
      );
      for (let t = 0; t < 6; t += 1) {
        const isOuter = t % 2 === 0;
        const grid = makePetalPoints({
          lengthCm: L * k * (isOuter ? 1 : 0.92),
          widthCm: W * k * 1.15,
          shape: 'obovate',
          baseWidth: 0.4,
          widest: 0.55,
          cupDepth: 0.14 * k,
          reflex: 0.55,
          uSteps: highDetail ? 5 : 3,
          vSteps: highDetail ? 4 : 2,
        });
        builder.addGrid(
          placePetal(
            grid,
            { splay: isOuter ? 1.12 : 1.0, angle: (t / 6) * Math.PI * 2 + idx * 0.4, radial: cR * k * 0.82, lift: cH * k * 0.9 },
            toFlower,
          ),
          metaFor(species, 'petal', species.colorHsl, {
            colorFn: rowGradient(shadeHsl(species.colorHsl, 10, -18), isOuter ? species.colorHsl : species.secondaryColorHsl, 0.55),
          }),
        );
      }
    } else {
      // Бутон: веретено, у кончика колоса зеленее
      const axis = dirToWorld(normalize3([tan[0] * 0.75, 0.7, 0.15]));
      const bb = basisFromUp(axis);
      const bOrigin = toWorld(at);
      const len = 2.1 * k;
      const rad = 0.42 * k;
      const ripe = 1 - bloom.s;
      addLathe(
        builder,
        [
          [0, 0.1 * k],
          [len * 0.25, rad * 0.85],
          [len * 0.55, rad],
          [len * 0.85, rad * 0.6],
          [len, 0],
        ],
        highDetail ? 8 : 5,
        (pt) => transformPoint(pt, bOrigin, bb),
        metaFor(species, 'petal', species.colorHsl, {
          colorFn: rowGradient([95, 38, 48], mixHsl([95, 38, 52], species.secondaryColorHsl, ripe * 1.4), 0.9),
        }),
      );
    }
  }
}

/**
 * 2. LayeredSpiralCup: Роза, Пион, Эустома, Кустовая роза.
 *    Широкие вогнутые лепестки по золотому углу: плотный завёрнутый центр,
 *    чашевидная середина, наружные лепестки с отвёрнутыми краями.
 */
function appendLayeredSpiralCupHead(builder, species, origin, basis, highDetail) {
  const p = species.archetypeParams;
  const total = p.petalCount ?? 28;
  const count = highDetail ? total : Math.max(10, Math.min(16, Math.round(total * 0.5)));
  const R = species.headRadiusCm;
  const H = species.headHeightCm;
  const curl = p.curlTip ?? 0.25;
  const ruffle = p.ruffleAmp ?? 0.14;
  const toWorld = (pt) => transformPoint(pt, origin, basis);
  const uSteps = highDetail ? 9 : 4;
  const vSteps = highDetail ? 8 : 3;
  const deep = species.secondaryColorHsl;
  const light = shadeHsl(species.colorHsl, 5, -4);

  for (let k = 0; k < count; k += 1) {
    const t = k / Math.max(1, count - 1); // 0: сердцевина, 1: наружный лепесток
    const len = H * (0.5 + 0.55 * t);
    const wid = R * (0.45 + 0.95 * t);
    const grid = makePetalPoints({
      lengthCm: len,
      widthCm: wid,
      shape: 'obovate',
      baseWidth: 0.24,
      widest: 0.62,
      cupDepth: wid * (0.34 - 0.14 * t),
      incurve: 0.7 * (1 - t) + 0.12,
      reflex: curl * 2.4 * t * t,
      edgeRoll: curl * 0.9 * t * t,
      ruffleAmp: ruffle * (0.3 + 0.7 * t),
      ruffleFreq: p.ruffleFreq ?? 3,
      uSteps,
      vSteps,
    });
    const placed = placePetal(
      grid,
      {
        splay: 0.02 + 1.04 * Math.pow(t, 1.5),
        angle: k * GOLDEN_ANGLE_RAD,
        radial: 0.35 + R * 0.1 * t,
        lift: -0.45 * t,
      },
      toWorld,
    );
    const base = shadeHsl(mixHsl(deep, species.colorHsl, 0.2 + 0.4 * t), -6 + 3 * t);
    const tip = mixHsl(species.colorHsl, light, t);
    builder.addGrid(placed, metaFor(species, 'petal', species.colorHsl, { colorFn: rowGradient(base, tip, 0.8) }));
  }

  // Чашелистики, отогнутые вниз, и цветоложе
  for (let s = 0; s < 5; s += 1) {
    const sepal = makePetalPoints({
      lengthCm: R * 0.55,
      widthCm: 0.6,
      pointiness: 0.6,
      cupDepth: 0.08,
      reflex: 0.5,
      uSteps: highDetail ? 4 : 2,
      vSteps: 2,
    });
    builder.addGrid(
      placePetal(sepal, { splay: 2.05, angle: s * ((Math.PI * 2) / 5) + 0.3, radial: 0.35, lift: -1.1 }, toWorld),
      metaFor(species, 'leaf', [112, 36, 32]),
    );
  }
  addLathe(
    builder,
    [
      [-1.4, 0.1],
      [-1.15, 0.38],
      [-0.75, R * 0.16],
      [-0.3, R * 0.15],
      [0.05, 0.3],
    ],
    highDetail ? 10 : 6,
    toWorld,
    metaFor(species, 'stem', [108, 38, 34]),
  );
}

/**
 * 3. ClosedGoblet: Тюльпан. Шесть листочков околоцветника в два яруса (3+3) лежат
 *    на яйцевидной поверхности вращения и перекрывают друг друга.
 */
function appendClosedGobletHead(builder, species, origin, basis, highDetail) {
  const p = species.archetypeParams;
  const gH = p.gobletHeightCm ?? 4.8;
  const gR = p.gobletRadiusCm ?? 2.35;
  const toWorld = (pt) => transformPoint(pt, origin, basis);
  const uSteps = highDetail ? 10 : 5;
  const vSteps = highDetail ? 8 : 4;

  const radiusAt = (u) =>
    gR * (0.26 + 0.9 * Math.pow(Math.sin(Math.PI * u * 0.7), 0.7) - 0.45 * Math.pow(u, 2.5));
  const spanAt = (u) =>
    u < 0.55
      ? 0.62 + 0.38 * Math.sin((Math.PI / 2) * (u / 0.55))
      : Math.pow(Math.max(0, 1 - Math.pow((u - 0.55) / 0.45, 2.6)), 0.55);
  const greenBase = mixHsl(species.accentColorHsl, species.secondaryColorHsl, 0.45);

  for (let k = 0; k < 6; k += 1) {
    const isOuter = k % 2 === 0;
    const theta0 = (k / 6) * Math.PI * 2;
    const rScale = isOuter ? 1 : 0.94;
    const halfSpan = isOuter ? 1.22 : 1.12;
    const grid = [];
    for (let i = 0; i <= uSteps; i += 1) {
      const u = i / uSteps;
      const row = [];
      for (let j = 0; j <= vSteps; j += 1) {
        const v = (j / vSteps) * 2 - 1;
        const phi = theta0 + v * halfSpan * spanAt(u);
        const keel = 0.07 * gR * (1 - v * v) * Math.sin(Math.PI * u);
        const flare = 0.04 * gR * Math.pow(u, 4) * (isOuter ? 1 : 0.6);
        const r = radiusAt(u) * rScale + keel + flare;
        row.push(toWorld([r * Math.cos(phi), gH * (isOuter ? 1 : 0.97) * u - 0.25, r * Math.sin(phi)]));
      }
      grid.push(row);
    }
    const base = isOuter ? species.colorHsl : mixHsl(species.colorHsl, species.secondaryColorHsl, 0.35);
    builder.addGrid(
      grid,
      metaFor(species, 'petal', base, {
        colorFn: (r, _c, rows) => {
          const u = (r + 0.5) / (rows - 1);
          return u < 0.32 ? mixHsl(greenBase, base, smoothstep(0.02, 0.32, u)) : shadeHsl(base, (u - 0.32) * 7);
        },
      }),
    );
  }

  addLathe(
    builder,
    [
      [-0.7, 0.3],
      [-0.35, gR * 0.24],
      [-0.1, gR * 0.27],
    ],
    highDetail ? 10 : 6,
    toWorld,
    metaFor(species, 'stem', [96, 40, 40]),
  );
}

/**
 * 4. RadialDisk: Гербера, Хризантема ромашковая, Гвоздика.
 */
function appendRadialDiskHead(builder, species, origin, basis, highDetail) {
  const p = species.archetypeParams;
  const toWorld = (pt) => transformPoint(pt, origin, basis);
  if (p.variant === 'carnation') {
    appendCarnationHead(builder, species, toWorld, highDetail);
    return;
  }

  const isGerbera = p.variant === 'gerbera';
  const diskR = p.diskRadiusCm ?? 1.2;
  const diskH = p.diskHeightCm ?? 0.65;
  const dome = isGerbera ? 0.45 : 0.9;
  const accent = species.accentColorHsl;

  // Сердцевина: полярная сетка с концентрическими зонами (глазок, трубчатые цветки, пыльца)
  const dRings = highDetail ? 7 : 4;
  const dCols = highDetail ? 28 : 14;
  const diskGrid = [];
  for (let r = 0; r <= dRings; r += 1) {
    const s = r / dRings;
    const y = diskH * dome * Math.pow(1 - s * s, 0.8) + 0.05;
    const row = [];
    for (let c = 0; c < dCols; c += 1) {
      const th = (c / dCols) * Math.PI * 2;
      row.push(toWorld([diskR * s * Math.cos(th), y, diskR * s * Math.sin(th)]));
    }
    diskGrid.push(row);
  }
  const eye = isGerbera ? [36, 40, 12] : mixHsl(accent, [75, 70, 34], 0.6);
  const pollen = isGerbera ? [42, 70, 50] : shadeHsl(accent, 6);
  builder.addGrid(
    diskGrid,
    metaFor(species, 'center', accent, {
      colorFn: (r, _c, rows) => {
        const s = (r + 0.5) / (rows - 1);
        if (s < 0.32) return eye;
        if (s < 0.72) return mixHsl(eye, accent, smoothstep(0.32, 0.6, s));
        return mixHsl(accent, pollen, smoothstep(0.72, 0.95, s));
      },
    }),
    true,
  );
  // Зелёная обёртка соцветия снизу
  addLathe(
    builder,
    [
      [-1.0, 0.25],
      [-0.65, diskR * 0.65],
      [-0.2, diskR * 1.05],
      [0.06, diskR * 1.12],
    ],
    highDetail ? 14 : 8,
    toWorld,
    metaFor(species, 'stem', [100, 34, 36]),
  );

  // Короткие внутренние «полуязычковые» цветки герберы
  if (isGerbera && highDetail) {
    const n = p.raysPerRing ?? 26;
    for (let k = 0; k < n; k += 1) {
      const grid = makePetalPoints({ lengthCm: 0.6, widthCm: 0.24, shape: 'strap', baseWidth: 0.5, cupDepth: 0.03, uSteps: 2, vSteps: 1 });
      builder.addGrid(
        placePetal(grid, { splay: 0.8, angle: ((k + 0.25) / n) * Math.PI * 2, radial: diskR * 0.86, lift: 0.08 }, toWorld),
        metaFor(species, 'petal', species.secondaryColorHsl),
      );
    }
  }

  const rings = p.rayRings ?? 2;
  const perRing = highDetail
    ? p.raysPerRing ?? 20
    : Math.max(12, Math.round((p.raysPerRing ?? 20) * 0.65));
  const len0 = p.rayLengthCm ?? 3.2;
  const wid = (p.rayWidthCm ?? 0.7) * 1.15;
  const rayBase = isGerbera ? shadeHsl(species.colorHsl, -8, 4) : mixHsl([60, 50, 82], species.colorHsl, 0.5);

  for (let ring = 0; ring < rings; ring += 1) {
    const tRing = rings > 1 ? ring / (rings - 1) : 0; // 0 — нижний длинный ряд, 1 — верхний
    const len = len0 * (1 - 0.14 * tRing);
    const ringColor = mixHsl(species.colorHsl, species.secondaryColorHsl, tRing * 0.5);
    for (let k = 0; k < perRing; k += 1) {
      const j = jitter(k + ring * 97, 3);
      const grid = makePetalPoints({
        lengthCm: len * (1 + 0.06 * j),
        widthCm: wid,
        shape: 'strap',
        baseWidth: 0.35,
        cupDepth: isGerbera ? 0.07 : 0.05,
        reflex: isGerbera ? 0.3 : 0.45,
        ruffleAmp: p.ruffleAmp ?? 0.02,
        ruffleFreq: 1.5,
        uSteps: highDetail ? 6 : 3,
        vSteps: highDetail ? 2 : 1,
      });
      const placed = placePetal(
        grid,
        {
          splay: (isGerbera ? 1.42 : 1.36) - 0.14 * tRing + 0.03 * j,
          angle: ((k + 0.5 * ring) / perRing) * Math.PI * 2 + 0.02 * j,
          radial: diskR * 0.92,
          lift: 0.04 + 0.1 * tRing,
        },
        toWorld,
      );
      builder.addGrid(
        placed,
        metaFor(species, 'petal', ringColor, {
          colorFn: rowGradient(rayBase, shadeHsl(ringColor, 2 * j), 0.35),
        }),
      );
    }
  }
}

/**
 * Гвоздика: зелёная трубчатая чашечка и плотная махровая «шапка» из веерных лепестков
 * с зубчатым гофрированным краем.
 */
function appendCarnationHead(builder, species, toWorld, highDetail) {
  const p = species.archetypeParams;
  const calyx = species.accentColorHsl;
  addLathe(
    builder,
    [
      [-2.6, 0.3],
      [-2.2, 0.48],
      [-0.8, 0.6],
      [-0.1, 0.7],
      [0.15, 0.72],
    ],
    highDetail ? 10 : 6,
    toWorld,
    metaFor(species, 'stem', calyx, { colorFn: rowGradient(shadeHsl(calyx, -4), shadeHsl(calyx, 6), 1) }),
  );
  for (let s = 0; s < 5; s += 1) {
    const tooth = makePetalPoints({ lengthCm: 0.75, widthCm: 0.42, pointiness: 0.55, cupDepth: 0.05, uSteps: 2, vSteps: 2 });
    builder.addGrid(
      placePetal(tooth, { splay: 0.25, angle: s * ((Math.PI * 2) / 5), radial: 0.62, lift: -0.35 }, toWorld),
      metaFor(species, 'stem', calyx),
    );
  }

  const rings = highDetail ? (p.rayRings ?? 4) + 1 : 3;
  const perRing = highDetail ? p.raysPerRing ?? 14 : 9;
  const paleBase = shadeHsl(species.colorHsl, 10, -24);
  for (let ring = 0; ring < rings; ring += 1) {
    const tRing = ring / Math.max(1, rings - 1); // 0 — центр, 1 — наружный ряд
    const len = (p.rayLengthCm ?? 2.5) * (0.8 + 0.3 * tRing);
    const tip = mixHsl(species.secondaryColorHsl, species.colorHsl, 0.4 + 0.6 * tRing);
    for (let k = 0; k < perRing; k += 1) {
      const j = jitter(k + ring * 31, 5);
      const grid = makePetalPoints({
        lengthCm: len,
        widthCm: (p.rayWidthCm ?? 1.35) * (1.05 + 0.3 * tRing),
        shape: 'fan',
        baseWidth: 0.12,
        cupDepth: 0.22,
        incurve: 0.3 * (1 - tRing),
        reflex: 0.25 + 0.6 * tRing,
        ruffleAmp: (p.ruffleAmp ?? 0.3) * 0.45,
        ruffleFreq: 3.5,
        serrate: 0.09,
        uSteps: highDetail ? 4 : 3,
        vSteps: highDetail ? 6 : 4,
      });
      builder.addGrid(
        placePetal(
          grid,
          {
            splay: 0.15 + 1.2 * Math.pow(tRing, 1.1) + 0.06 * j,
            angle: ((k + 0.5 * ring + 0.13 * ring * ring) / perRing) * Math.PI * 2 + 0.1 * j,
            radial: 0.12 + 0.35 * tRing,
            lift: 0.1 - 0.25 * tRing,
          },
          toWorld,
        ),
        metaFor(species, 'petal', tip, { colorFn: rowGradient(paleBase, tip, 0.7) }),
      );
    }
  }
}

/**
 * 5. ClusterBranch: Гортензия (шар из 4-лепестковых цветков), Гипсофила (метёлка),
 *    Эвкалипт (монетки), Рускус (очерёдные кладодии).
 */
function appendClusterBranchHead(builder, species, origin, basis, highDetail) {
  const p = species.archetypeParams;
  const variant = p.variant ?? 'hydrangea';
  const toWorld = (pt) => transformPoint(pt, origin, basis);
  const dirToWorld = (d) => transformPoint(d, [0, 0, 0], basis);

  if (variant === 'eucalyptus' || variant === 'ruscus') {
    appendFoliageBranch(builder, species, toWorld, dirToWorld, highDetail);
    return;
  }

  if (variant === 'gypsophila') {
    appendGypsophilaPanicle(builder, species, toWorld, highDetail);
    return;
  }

  // Гортензия: тёмное ядро скрывает просветы, сверху — купол из 4-лепестковых цветков
  const count = highDetail
    ? Math.round((p.floretCount ?? 28) * 2.8)
    : Math.round((p.floretCount ?? 28) * 1.6);
  const ballR = (p.clusterSpreadCm ?? 6.4) * 0.9;
  const fR = p.floretRadiusCm ?? 1.5;
  const centerY = ballR * 0.72;
  const maxPhi = 1.95;

  const core = [];
  for (let i = 0; i <= 6; i += 1) {
    const phi = (i / 6) * Math.PI;
    core.push([centerY + ballR * 0.86 * Math.cos(phi), ballR * 0.86 * Math.sin(phi)]);
  }
  addLathe(builder, core, highDetail ? 12 : 8, toWorld, metaFor(species, 'center', shadeHsl(species.colorHsl, -16, -12)));

  for (let i = 0; i < count; i += 1) {
    const u = (i + 0.5) / count;
    const cosPhi = 1 - u * (1 - Math.cos(maxPhi));
    const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
    const theta = i * GOLDEN_ANGLE_RAD;
    const dir = [sinPhi * Math.cos(theta), cosPhi, sinPhi * Math.sin(theta)];
    const rr = ballR * (1 + 0.06 * jitter(i, 5));
    const fCenter = toWorld([dir[0] * rr, centerY + dir[1] * rr * 0.92, dir[2] * rr]);
    const fBasis = basisFromUp(dirToWorld(dir));
    const size = fR * (0.95 + 0.15 * jitter(i, 9));
    const tint = shadeHsl(
      mixHsl(species.colorHsl, species.secondaryColorHsl, ((jitter(i, 13) + 1) / 2) * 0.6),
      5 * jitter(i, 17),
      0,
      8 * jitter(i, 19),
    );
    for (let s = 0; s < 4; s += 1) {
      const grid = makePetalPoints({
        lengthCm: size,
        widthCm: size * 0.95,
        shape: 'obovate',
        baseWidth: 0.2,
        widest: 0.55,
        apex: 0.8,
        cupDepth: 0.12,
        reflex: 0.25,
        uSteps: highDetail ? 3 : 2,
        vSteps: highDetail ? 2 : 1,
      });
      builder.addGrid(
        placePetal(
          grid,
          { splay: 1.3, angle: (s / 4) * Math.PI * 2 + i * 0.7, radial: 0.06 },
          (pt) => transformPoint(pt, fCenter, fBasis),
        ),
        metaFor(species, 'petal', tint, { colorFn: rowGradient(shadeHsl(tint, -8, 6), shadeHsl(tint, 4, -4), 0.7) }),
      );
    }
  }
}

/** Гипсофила: ветвящаяся метёлка, на концах веточек — облачка мелких белых цветков. */
function appendGypsophilaPanicle(builder, species, toWorld, highDetail) {
  const p = species.archetypeParams;
  const spread = p.clusterSpreadCm ?? 5.5;
  const fR = p.floretRadiusCm ?? 0.45;
  const branches = highDetail ? 7 : 4;
  const puffsPer = highDetail ? 3 : 2;
  const twig = metaFor(species, 'stem', species.secondaryColorHsl);
  const dirAt = (az, el) => [Math.sin(el) * Math.cos(az), Math.cos(el), Math.sin(el) * Math.sin(az)];

  builder.addTube([toWorld([0, -1.6, 0]), toWorld([0, 0.6, 0])], 0.09, 0.07, 4, twig);
  for (let b = 0; b < branches; b += 1) {
    const az = b * GOLDEN_ANGLE_RAD + 0.4;
    const el = 0.25 + 0.75 * ((b + 0.5) / branches);
    const bLen = spread * (0.75 + 0.2 * jitter(b, 2));
    const start = [0, -1.5 + 2.0 * (b / branches), 0];
    const end = add3(start, scale3(dirAt(az, el), bLen));
    const mid = add3(lerp3(start, end, 0.5), [0, 0.35, 0]);
    builder.addTube([start, mid, end].map(toWorld), 0.06, 0.035, 3, twig);

    for (let t = 0; t < 3; t += 1) {
      const tStart = lerp3(start, end, 0.55 + 0.2 * t);
      const tEnd = add3(tStart, scale3(dirAt(az + (t - 1) * 0.75 + 0.2 * jitter(b * 3 + t, 6), el * 0.6 + 0.12 * t), spread * 0.32));
      builder.addTube([toWorld(tStart), toWorld(tEnd)], 0.035, 0.025, 3, twig);
      for (let q = 0; q < puffsPer; q += 1) {
        const n = b * 9 + t * 3 + q;
        const c = add3(tEnd, [0.32 * jitter(n, 7), 0.25 * jitter(n, 8) + 0.1, 0.32 * jitter(n, 9)]);
        const r = fR * (0.8 + 0.3 * jitter(n, 10));
        const isBud = n % 7 === 3;
        builder.addEllipsoid(
          toWorld(c),
          r * (isBud ? 0.6 : 1),
          r * (isBud ? 0.6 : 0.85),
          r * (isBud ? 0.6 : 1),
          highDetail ? 4 : 3,
          highDetail ? 7 : 5,
          metaFor(species, 'petal', isBud ? [80, 25, 82] : shadeHsl(species.colorHsl, 2 * jitter(n, 11))),
        );
      }
    }
  }
}

/** Эвкалипт (парные округлые листья крест-накрест) и рускус (очерёдные ланцетные кладодии). */
function appendFoliageBranch(builder, species, toWorld, dirToWorld, highDetail) {
  const p = species.archetypeParams;
  const isRuscus = p.variant === 'ruscus';
  const span = p.branchSpanCm ?? 13.0;
  const leafR = p.leafRadiusCm ?? 1.45;
  const segs = highDetail ? 10 : 6;

  const curve = (u) => [Math.sin(u * 1.2) * span * (isRuscus ? 0.24 : 0.16), (u - 0.25) * span, Math.sin(u * 3) * 0.4];
  const pts = [];
  for (let i = 0; i <= segs; i += 1) pts.push(curve(i / segs));
  builder.addTube(pts.map(toWorld), 0.2, 0.07, highDetail ? 6 : 4, metaFor(species, 'stem', species.accentColorHsl));

  const nodes = isRuscus
    ? highDetail
      ? (p.pairCount ?? 6) * 2
      : (p.pairCount ?? 6) + 2
    : highDetail
      ? Math.round((p.pairCount ?? 7) * 1.6)
      : (p.pairCount ?? 7) + 1;

  for (let k = 0; k < nodes; k += 1) {
    const u = 0.08 + 0.9 * ((k + 0.5) / nodes);
    const at = toWorld(curve(u));
    const tangent = dirToWorld(sub3(curve(u + 0.01), curve(u - 0.01)));
    const nb = basisFromUpForward(tangent, dirToWorld([1, 0, 0]));
    const toNode = (pt) => transformPoint(pt, at, nb);
    const scale = 1.15 - 0.55 * u;
    const tint = shadeHsl(
      mixHsl(species.colorHsl, species.secondaryColorHsl, ((jitter(k, 3) + 1) / 2) * 0.5),
      3 * jitter(k, 4),
    );
    const meta = metaFor(species, 'leaf', tint, {
      colorFn: rowGradient(shadeHsl(tint, 5), shadeHsl(tint, -3), 0.9),
    });

    if (isRuscus) {
      const grid = makePetalPoints({
        lengthCm: leafR * 2.7 * scale,
        widthCm: leafR * 1.05 * scale,
        pointiness: 0.85,
        cupDepth: 0.06,
        fold: 0.12,
        reflex: 0.35,
        uSteps: highDetail ? 6 : 3,
        vSteps: highDetail ? 4 : 2,
      });
      builder.addGrid(
        placePetal(grid, { splay: 0.85 + 0.1 * jitter(k, 6), angle: k % 2 === 0 ? 0.15 : Math.PI - 0.15, radial: 0.08 }, toNode),
        meta,
      );
    } else {
      for (const side of [0, Math.PI]) {
        const grid = makePetalPoints({
          lengthCm: leafR * 2 * scale,
          widthCm: leafR * 1.9 * scale,
          shape: 'round',
          cupDepth: 0.18 * scale,
          reflex: 0.25,
          uSteps: highDetail ? 6 : 3,
          vSteps: highDetail ? 4 : 2,
        });
        builder.addGrid(
          placePetal(grid, { splay: 1.15, angle: side + (k % 2) * (Math.PI / 2), radial: 0.12 }, toNode),
          meta,
        );
      }
    }
  }
}

// ==================== ЛИСТЬЯ НА СТЕБЛЕ ====================

/**
 * Форма и цвет стеблевых листьев по виду; attach — доля стебля, где растут листья.
 * Адаптация для проекта: вид проекта задаёт лист явно в leafSpec (см. src/engine/visuals.ts),
 * иначе работает таблица прототипа по его id.
 */
function leafSpecFor(species) {
  if (species.leafSpec) return species.leafSpec;
  switch (species.id) {
    case 'rose-peony':
    case 'spray-rose-blush':
      return { kind: 'compound', leaflets: 5, len: 2.6, wid: 1.6, color: [128, 34, 28] };
    case 'peony-sarah':
      return { kind: 'compound', leaflets: 3, len: 4.2, wid: 1.7, color: [120, 30, 32] };
    case 'eustoma-cream':
      return { len: 5, wid: 2.1, color: [150, 18, 46], fold: 0.15 };
    case 'tulip-yellow':
      return { len: 10, wid: 3.0, color: [100, 26, 44], fold: 0.3, splay: 0.35, reflex: 0.9, attach: [0.05, 0.3] };
    case 'carnation-peach':
      return { len: 6, wid: 0.55, color: [160, 18, 50], reflex: 1.2 };
    case 'chrysanthemum-daisy':
      return { len: 5.2, wid: 2.2, color: [118, 36, 30], ruffle: 0.12 };
    case 'lily-white':
      return { len: 6, wid: 1.1, color: [112, 42, 32], reflex: 0.7, attach: [0.2, 0.8], perPair: 2 };
    case 'freesia-lilac':
      return { len: 9, wid: 1.0, color: [118, 36, 38], splay: 0.25, reflex: 0.4, attach: [0.02, 0.15] };
    case 'hydrangea-blue':
      return { len: 8, wid: 4.6, color: [116, 40, 28], fold: 0.25 };
    default:
      return { len: 5.4, wid: 2.3, color: [118, 42, 32] };
  }
}

/** Непарноперистый лист (роза, пион): черешок-рахис, пары листочков и верхушечный листочек. */
function appendCompoundLeaf(builder, species, spec, attach, stemBasis, angle, scale, highDetail) {
  const out = transformPoint(rotateY(rotateX([0, 0, 1], -(Math.PI * 0.5 - 0.9)), angle), [0, 0, 0], stemBasis);
  const rachisLen = spec.len * scale * 1.5;
  const rachis = [];
  for (let i = 0; i <= 3; i += 1) {
    const t = i / 3;
    rachis.push(add3(attach, add3(scale3(out, rachisLen * t), [0, -0.5 * t * t, 0])));
  }
  builder.addTube(rachis, 0.07, 0.04, 3, metaFor(species, 'stem', [110, 36, 32]));

  const leafletMeta = metaFor(species, 'leaf', spec.color, {
    colorFn: rowGradient(shadeHsl(spec.color, 6), shadeHsl(spec.color, -3), 0.9),
  });
  const pairs = (spec.leaflets - 1) / 2;
  const grid = (k) =>
    makePetalPoints({
      lengthCm: spec.len * scale * k,
      widthCm: spec.wid * scale * k,
      pointiness: 0.6,
      cupDepth: 0.08,
      fold: 0.06,
      reflex: 0.3,
      uSteps: highDetail ? 4 : 2,
      vSteps: 2,
    });
  for (let i = 0; i < pairs; i += 1) {
    const f = 0.4 + 0.5 * (i / Math.max(1, pairs));
    const at = add3(attach, add3(scale3(out, rachisLen * f), [0, -0.5 * f * f, 0]));
    const lb = basisFromUpForward(out, [0, 1, 0]);
    for (const side of [-1, 1]) {
      builder.addGrid(
        placePetal(grid(0.8 + 0.2 * (i / Math.max(1, pairs))), { splay: 1.0, angle: side * Math.PI * 0.5 }, (pt) =>
          transformPoint(pt, at, lb),
        ),
        leafletMeta,
      );
    }
  }
  const tipBasis = basisFromUpForward(out, [0, 1, 0]);
  builder.addGrid(
    placePetal(grid(1.05), { splay: 0.15, angle: 0 }, (pt) => transformPoint(pt, rachis[3], tipBasis)),
    leafletMeta,
  );
}

/**
 * Добавляет стеблевые листья между точками from и to (очерёдно по спирали, верхние мельче).
 */
function appendStemLeaves(builder, species, from, to, count, highDetail, radial = 0.2) {
  if (!count) return;
  const spec = leafSpecFor(species);
  const stemBasis = basisFromUp(sub3(to, from));
  const [a0, a1] = spec.attach ?? [0, 1];

  for (let i = 0; i < count; i += 1) {
    const t = a0 + (a1 - a0) * (count === 1 ? 0.5 : i / (count - 1));
    const attach = lerp3(from, to, t);
    const angle = i * 2.4 + 0.6;
    const scale = 1 - 0.25 * t;

    if (spec.kind === 'compound') {
      appendCompoundLeaf(builder, species, spec, attach, stemBasis, angle, scale, highDetail);
      continue;
    }
    const grid = makePetalPoints({
      lengthCm: spec.len * scale,
      widthCm: spec.wid * scale,
      pointiness: 0.7,
      cupDepth: 0.1,
      fold: spec.fold ?? 0.15,
      reflex: spec.reflex ?? 0.8,
      ruffleAmp: spec.ruffle ?? 0,
      ruffleFreq: 3,
      uSteps: highDetail ? 6 : 3,
      vSteps: highDetail ? 4 : 2,
    });
    builder.addGrid(
      placePetal(grid, { splay: spec.splay ?? 0.6, angle, radial }, (pt) => transformPoint(pt, attach, stemBasis)),
      metaFor(species, 'leaf', spec.color, {
        colorFn: rowGradient(shadeHsl(spec.color, 6), shadeHsl(spec.color, -4), 0.9),
      }),
    );
  }
}

function appendHeadByArchetype(builder, species, origin, basis, highDetail) {
  switch (species.archetype) {
    case 'CoronaStar':
      appendCoronaStarHead(builder, species, origin, basis, highDetail);
      break;
    case 'LayeredSpiralCup':
      appendLayeredSpiralCupHead(builder, species, origin, basis, highDetail);
      break;
    case 'ClosedGoblet':
      appendClosedGobletHead(builder, species, origin, basis, highDetail);
      break;
    case 'RadialDisk':
      appendRadialDiskHead(builder, species, origin, basis, highDetail);
      break;
    case 'ClusterBranch':
    default:
      appendClusterBranchHead(builder, species, origin, basis, highDetail);
      break;
  }
}

/** Наклон головки одиночного цветка к зрителю (рад): ромашки показывают «лицо», тюльпан стоит прямо. */
const SINGLE_HEAD_TILT = {
  RadialDisk: 0.55,
  LayeredSpiralCup: 0.32,
  ClosedGoblet: 0.06,
  CoronaStar: 0,
  ClusterBranch: 0.12,
};

/**
 * Генерирует автономную 3D-модель одного цветка в масштабе 1:1 (в см).
 * @param {import('./catalog.js').FlowerSpeciesMeta} species
 * @param {{ detail?: 'high'|'bouquet', stemLengthCm?: number }} [options]
 */
export function buildFlowerMesh3D(species, options = {}) {
  const highDetail = (options.detail ?? 'high') === 'high';
  const stemLen = options.stemLengthCm ?? Math.min(13.5, species.stemLengthCm * 0.35);
  const builder = createMeshBuilder();
  const variant = species.archetypeParams.variant;
  const isBranch = variant === 'eucalyptus' || variant === 'ruscus' || variant === 'gypsophila';

  const tilt = isBranch ? 0.05 : (SINGLE_HEAD_TILT[species.archetype] ?? 0.2) + species.droopFactor * 0.4;
  const axis = normalize3(add3([0, Math.cos(tilt), 0], scale3(VIEW_FACING_DIR, Math.sin(tilt))));
  const headOrigin = add3([0, stemLen, 0], scale3(VIEW_FACING_DIR, Math.sin(tilt) * stemLen * 0.12));
  const control = sub3(headOrigin, scale3(axis, stemLen * 0.45));
  const stemPts = bezierPoints([0, 0, 0], control, headOrigin, highDetail ? 8 : 5);

  builder.addTube(
    stemPts,
    species.stemThicknessCm * 0.5,
    species.stemThicknessCm * 0.42,
    highDetail ? 8 : 5,
    metaFor(species, 'stem', [112, 40, 36], { colorFn: rowGradient([108, 34, 30], [100, 42, 42], 1) }),
  );

  // Листья: у нарцисса — узкие ремневидные от основания, у остальных — стеблевые по виду
  if (species.archetypeParams.variant === 'narcissus') {
    for (let i = 0; i < 2; i += 1) {
      const side = i === 0 ? 1 : -1;
      const leafGrid = makePetalPoints({
        lengthCm: stemLen * 0.8,
        widthCm: 0.8,
        shape: 'strap',
        baseWidth: 0.7,
        cupDepth: 0.14,
        reflex: 0.7,
        uSteps: highDetail ? 8 : 4,
        vSteps: 2,
      });
      builder.addGrid(
        placePetal(leafGrid, { splay: 0.24, angle: side * 1.3 + 0.5, radial: 0.3, lift: 0.3 }, (pt) => pt),
        metaFor(species, 'leaf', [104, 30, 40], { colorFn: rowGradient([100, 26, 46], [106, 32, 36], 1) }),
      );
    }
  } else if (!isBranch) {
    const spec = leafSpecFor(species);
    const leaves = (species.archetypeParams.leafPairs ?? 1) * (spec.perPair ?? 1);
    appendStemLeaves(builder, species, stemPts[1], stemPts[Math.round(stemPts.length * 0.7)], leaves, highDetail);
  }

  const basis = basisFromUpForward(axis, VIEW_FACING_DIR);
  appendHeadByArchetype(builder, species, headOrigin, basis, highDetail);

  return builder.build();
}

/**
 * Атласная лента: бант с двумя петлями и хвостами с V-образным срезом, обращённый наружу.
 */
function appendRibbonBow(builder, center, outward, color) {
  const meta = { part: 'ribbon', role: 'props', speciesId: 'ribbon', color };
  const zAxis = normalize3([outward[0], 0, outward[2]]);
  const yAxis = [0, 1, 0];
  const xAxis = cross3(yAxis, zAxis);
  const toW = (p) => add3(center, add3(add3(scale3(xAxis, p[0]), scale3(yAxis, p[1])), scale3(zAxis, p[2])));
  const halfW = 0.55;

  for (const side of [-1, 1]) {
    const loop = [];
    for (let i = 0; i <= 18; i += 1) {
      const a = (i / 18) * Math.PI * 2;
      const x = side * 3.0 * (1 - Math.cos(a)) * 0.5;
      const c = [x, 0.9 * Math.sin(a) + 0.28 * Math.abs(x), 0.5 + 0.5 * Math.sin(a * 0.5)];
      const w = normalize3([0, 0.35, 1]);
      loop.push([toW(sub3(c, scale3(w, halfW))), toW(add3(c, scale3(w, halfW)))]);
    }
    builder.addGrid(loop, meta);

    const tail = [];
    for (let i = 0; i <= 9; i += 1) {
      const t = i / 9;
      const c = [side * (0.3 + 1.2 * t + 0.4 * t * t), -0.3 - 6.2 * t, 0.55 + 0.5 * t];
      const w = normalize3([1, 0.08 * side, side * 0.35 * t]);
      const notch = i === 9 ? 0.7 : 0;
      tail.push([toW(sub3(c, scale3(w, halfW))), toW(add3(c, [0, notch, 0])), toW(add3(c, scale3(w, halfW)))]);
    }
    builder.addGrid(tail, meta);
  }
  builder.addEllipsoid(toW([0, 0, 0.75]), 0.6, 0.55, 0.6, 4, 8, { ...meta, color: shadeHsl(color, -6, -2) });
}

/** Материалы упаковки: крафт — матовая плотная бумага, слюда — прозрачная плёнка с частой волной. */
const WRAP_STYLES = {
  kraft: { part: 'kraft', sheets: 7, base: [30, 30, 46], tip: [33, 40, 63], opacity: 1, ruffleAmp: 0.45, ruffleFreq: 2.5, reflex: 0.6, pleat: 0.1 },
  film: { part: 'film', sheets: 5, base: [195, 18, 90], tip: [195, 22, 96], opacity: 0.2, ruffleAmp: 0.8, ruffleFreq: 4.5, reflex: 0.4, pleat: 0.16 },
};

/**
 * Упаковка-конверт: листы веером от перевязки, сзади выше, спереди ниже — букет лежит в листах,
 * как в раскрытом конверте; ниже перевязки листы собраны в юбку со складками.
 */
function appendWrap(builder, layout, styleId, front) {
  const style = WRAP_STYLES[styleId];
  if (!style || layout.stems.length === 0) return;
  const yB = layout.binding.yCm;
  const rB = layout.binding.radiusCm;
  const pct = (arr, q) => arr.sort((a, b) => a - b)[Math.floor((arr.length - 1) * q)];
  const height = Math.max(8, (pct(layout.stems.map((s) => s.headPos[1]), 0.5) - yB) * 0.8);
  // Наклон конуса стеблей над перевязкой: листы облегают его, а не расходятся веером
  const slope = pct(layout.stems.map((s) => (Math.hypot(s.neckPos[0], s.neckPos[2]) - rB) / Math.max(1, s.neckPos[1] - yB)), 0.75);
  const span = ((Math.PI * 2) / style.sheets) * 1.6;
  const frontAngle = Math.atan2(front[0], front[2]);
  const toWorld = (p) => [p[0], p[1] + yB, p[2]];
  const meta = { part: style.part, role: 'props', speciesId: 'wrap', opacity: style.opacity, color: style.base };

  for (let i = 0; i < style.sheets; i += 1) {
    const angle = frontAngle + Math.PI + (i / style.sheets) * Math.PI * 2 + 0.15 * jitter(i, 41);
    const facing = Math.cos(angle - frontAngle);
    const h = height * (0.8 - 0.26 * facing) * (0.94 + 0.08 * jitter(i, 42));
    // Передние листы снаружи задних, чтобы перекрытия не пересекались
    const r = rB + slope * h * 1.1 + 1.2 + 0.5 * (1 + facing);
    const rise = h + 1.5;
    const grid = makePetalPoints({
      lengthCm: Math.hypot(rise, r - rB * 0.8),
      widthCm: r * span,
      shape: 'fan',
      baseWidth: Math.min(0.5, Math.max(0.15, rB / r)),
      cupDepth: r * (1 - Math.cos(span / 2)),
      reflex: style.reflex,
      ruffleAmp: style.ruffleAmp,
      ruffleFreq: style.ruffleFreq,
      uSteps: 10,
      vSteps: 10,
    });
    builder.addGrid(
      placePetal(grid, { splay: Math.atan2(r - rB * 0.8, rise), angle, radial: rB * 0.8, lift: -1.5 }, toWorld),
      { ...meta, colorFn: rowGradient(style.base, style.tip, 0.9) },
    );
  }

  // Юбка ниже перевязки: у ленты складки сжаты, книзу расходятся
  const skirtLen = Math.min(9, (yB - Math.min(...layout.stems.map((s) => s.basePos[1]))) * 0.55);
  const skirt = [];
  for (let row = 0; row <= 4; row += 1) {
    const t = row / 4;
    const ring = [];
    for (let c = 0; c < 36; c += 1) {
      const th = (c / 36) * Math.PI * 2;
      const rr = (rB + 0.35 + 1.6 * t) * (1 + style.pleat * (0.3 + 0.7 * t) * Math.sin(9 * th + 1.3 * t));
      ring.push(toWorld([rr * Math.cos(th), 0.6 - skirtLen * t + 0.8 * t * Math.sin(3 * th), rr * Math.sin(th)]));
    }
    skirt.push(ring);
  }
  builder.addGrid(skirt, meta, true);
}

/**
 * Генерирует полную 3D-сцену букета из результата assembleBouquet3D().
 * @param {ReturnType<import('./layout3d.js').assembleBouquet3D>} layout
 * @param {{ filterRole?: 'all'|'foliage'|'focal'|'secondary',
 *   ribbonColorHsl?: [number, number, number], wrap?: 'none'|'film'|'kraft' }} [options]
 */
export function buildBouquetSceneMesh3D(layout, options = {}) {
  const filterRole = options.filterRole ?? 'all';
  const ribbonColor = options.ribbonColorHsl ?? [36, 40, 88];
  // Упаковка — последний шаг сборки, на слоях флориста её нет
  const wrap = filterRole === 'all' ? (options.wrap ?? 'none') : 'none';
  const builder = createMeshBuilder();

  for (const stem of layout.stems) {
    if (filterRole !== 'all' && stem.role !== filterRole) continue;

    // Ниже перевязки стебель прямой, выше — плавная дуга к головке
    const upper = bezierPoints(stem.bindPos, stem.neckPos, stem.headPos, 4);
    builder.addTube(
      [stem.basePos, ...upper],
      stem.stemThicknessCm * 0.5,
      stem.stemThicknessCm * 0.42,
      5,
      {
        color: [112, 40, 36],
        part: 'stem',
        role: stem.role,
        speciesId: stem.species.id,
      },
    );

    // Листья выше перевязки (ниже флористы их обрывают)
    if ((stem.species.archetypeParams.leafPairs ?? 0) > 0) {
      appendStemLeaves(builder, stem.species, stem.bindPos, stem.neckPos, stem.index % 2 === 0 ? 2 : 1, false, 0.15);
    }

    const outward = [stem.headPos[0], 0, stem.headPos[2]];
    const headBasis = basisFromUpForward(stem.headNormal, Math.hypot(outward[0], outward[2]) > 0.5 ? outward : [0, 0, 1]);
    appendHeadByArchetype(builder, stem.species, stem.headPos, headBasis, false);
  }

  // Лента на перевязке спирали + бант, обращённый к камере витринного ракурса
  const front = [-0.55, 0, 0.84];
  appendWrap(builder, layout, wrap, front);
  if (layout.stems.length > 0) {
    // Поверх упаковки лента лежит на слое бумаги
    const rBind = layout.binding.radiusCm + (WRAP_STYLES[wrap] ? 0.7 : 0);
    const yBind = layout.binding.yCm;
    const ribbonGrid = [];
    const cols = 28;
    for (let r = 0; r <= 2; r += 1) {
      const dy = (r - 1) * 0.8;
      const rr = rBind + (r === 1 ? 0.08 : 0);
      const row = [];
      for (let c = 0; c < cols; c += 1) {
        const th = (c / cols) * Math.PI * 2;
        row.push([rr * Math.cos(th), yBind + dy, rr * Math.sin(th)]);
      }
      ribbonGrid.push(row);
    }
    builder.addGrid(ribbonGrid, { color: ribbonColor, part: 'ribbon', role: 'props', speciesId: 'ribbon' }, true);
    appendRibbonBow(builder, [front[0] * rBind, yBind, front[2] * rBind], front, ribbonColor);
  }

  return builder.build();
}

/**
 * Экспортирует 3D-меш в стандартный формат Wavefront .OBJ (единица = 1 см).
 * @param {{ vertices: number[][], faces: any[], boundsCm: any }} mesh
 * @param {string} [objectName]
 * @returns {string}
 */
export function exportMeshToOBJ(mesh, objectName = 'LastBouquetModel') {
  const [sx, sy, sz] = mesh.boundsCm.size.map((n) => n.toFixed(2));
  const lines = [
    `# Last Bouquet Procedural 3D Engine`,
    `# Unit: 1.0 = 1 cm`,
    `# Dimensions (cm): W=${sx}, H=${sy}, D=${sz}`,
    `o ${objectName}`,
  ];

  for (const v of mesh.vertices) {
    lines.push(`v ${v[0].toFixed(4)} ${v[1].toFixed(4)} ${v[2].toFixed(4)}`);
  }

  let currentPart = null;
  for (const face of mesh.faces) {
    const groupName = `${face.speciesId}_${face.part}`;
    if (groupName !== currentPart) {
      lines.push(`g ${groupName}`);
      currentPart = groupName;
    }
    const [a, b, c] = face.indices;
    lines.push(`f ${a + 1} ${b + 1} ${c + 1}`);
  }

  return lines.join('\n') + '\n';
}
