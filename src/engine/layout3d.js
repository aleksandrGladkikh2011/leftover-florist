/**
 * Алгоритмическая 3D-компоновка букета (Spatial Bouquet Assembler).
 * Единица измерения: 1.0 = 1 см.
 */

const GOLDEN_ANGLE_RAD = (137.507764 * Math.PI) / 180;

function round2(v) {
  return Math.round(v * 100) / 100;
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function add3(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scale3(v, s) {
  return [v[0] * s, v[1] * s, v[2] * s];
}

/**
 * Детерминированный псевдо-шум в [-1, 1] по индексу.
 */
function deterministicJitter(index, salt = 1) {
  const x = Math.sin((index + 1) * 12.9898 + salt * 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

/**
 * Разворачивает позиции букета в упорядоченный список отдельных стеблей.
 * @param {Array<any>} items
 */
function expandStems(items) {
  const byRole = { focal: [], secondary: [], foliage: [] };

  for (const item of items) {
    const bucket = byRole[item.role] ?? byRole.secondary;
    for (let k = 0; k < item.count; k += 1) {
      bucket.push({
        species: item.species,
        role: item.role,
        speciesIndex: k,
      });
    }
  }

  // Интерливинг внутри secondary и foliage, чтобы бутоны одного вида не лепились рядом
  const interleave = (arr) => {
    const groups = new Map();
    for (const el of arr) {
      if (!groups.has(el.species.id)) groups.set(el.species.id, []);
      groups.get(el.species.id).push(el);
    }
    const lists = Array.from(groups.values());
    const out = [];
    let added = true;
    while (added) {
      added = false;
      for (const list of lists) {
        if (list.length > 0) {
          out.push(list.shift());
          added = true;
        }
      }
    }
    return out;
  };

  return [
    ...interleave(byRole.focal),
    ...interleave(byRole.secondary),
    ...interleave(byRole.foliage),
  ];
}

/**
 * Вычисляет целевые координаты бутона на огибающей поверхности формы.
 */
function computeEnvelopeTarget({
  index,
  roleIndex,
  roleTotal,
  role,
  shape,
  crownRadiusCm,
  crownHeightCm,
  crownBaseY,
}) {
  const uRole = (roleIndex + 0.5) / Math.max(1, roleTotal);
  const theta = index * GOLDEN_ANGLE_RAD;

  // Радиальная зона зависит от флористической роли
  let rNorm = 0.5;
  if (role === 'focal') {
    rNorm = roleTotal === 1 ? 0.08 : 0.22 + 0.42 * Math.sqrt(uRole);
  } else if (role === 'secondary') {
    rNorm = 0.38 + 0.52 * Math.sqrt(uRole);
  } else {
    rNorm = 0.72 + 0.34 * Math.sqrt(uRole);
  }

  if (shape === 'triangle') {
    // Высокий конусообразный силуэт: верх задаётся первыми focal/secondary, основание шире
    const r = crownRadiusCm * 1.08 * rNorm;
    const coneFactor = Math.max(0.08, 1 - Math.pow(rNorm, 1.15));
    const y =
      crownBaseY +
      crownHeightCm * (0.18 + 0.85 * coneFactor) +
      (role === 'focal' && roleIndex === 0 ? 2.5 : 0);
    // Лёгкая трёхсторонняя асимметрия
    const asym = 1 + 0.14 * Math.cos(3 * theta);
    return [r * asym * Math.cos(theta), y, r * asym * Math.sin(theta)];
  }

  if (shape === 'crescent') {
    // Форма серпа: крупные focal-цветы в нижней опорной зоне, мелкие и зелень тянутся по дуге вверх
    const t =
      role === 'focal'
        ? (uRole - 0.5) * 0.72
        : (uRole - 0.5) * 1.85;
    const clampedT = Math.max(-1, Math.min(1, t));
    const arcX = clampedT * crownRadiusCm * 1.15;
    const arcY = crownBaseY + crownHeightCm * (0.28 + 0.72 * Math.pow(clampedT, 2));
    const depthOffset =
      (role === 'foliage' ? 1.8 : 1.0) *
      deterministicJitter(index, 3) *
      (crownRadiusCm * 0.32);
    return [arcX, arcY, depthOffset];
  }

  if (shape === 'free') {
    // Свободная садовая форма: растрёпанная полусфера с перепадами высот
    const jitterR = 1 + 0.2 * deterministicJitter(index, 7);
    const jitterY = deterministicJitter(index, 11) * (crownHeightCm * 0.22);
    const r = crownRadiusCm * 1.06 * rNorm * jitterR;
    const dome = Math.sqrt(Math.max(0.05, 1 - Math.min(0.92, rNorm * rNorm * 0.7)));
    const y = crownBaseY + crownHeightCm * (0.22 + 0.78 * dome) + jitterY;
    return [r * Math.cos(theta), y, r * Math.sin(theta)];
  }

  // По умолчанию: 'round' — классическая спиральная полусфера
  const r = crownRadiusCm * rNorm;
  const dome = Math.sqrt(Math.max(0.06, 1 - Math.min(0.92, rNorm * rNorm * 0.78)));
  const y = crownBaseY + crownHeightCm * (0.18 + 0.82 * dome);
  return [r * Math.cos(theta), y, r * Math.sin(theta)];
}

/**
 * Собирает полную 3D-компоновку букета в сантиметрах.
 *
 * @param {any} bouquet — объект композиции от solveBouquets()
 * @param {Object} [options]
 * @param {'round'|'triangle'|'crescent'|'free'} [options.shape]
 * @param {'airy'|'compact'} [options.density]
 * @param {'S'|'M'|'L'} [options.sizeTier]
 */
export function assembleBouquet3D(bouquet, options = {}) {
  const snapshot = bouquet?.querySnapshot ?? {};
  const shape = options.shape ?? snapshot.shape ?? 'round';
  const density = options.density ?? snapshot.density ?? 'airy';
  const sizeTier = options.sizeTier ?? snapshot.sizeTier ?? 'M';

  // Головки в ручном букете почти касаются друг друга: крона компактнее длины стеблей
  const tierCrownRadius = { S: 8.5, M: 11, L: 13.5 }[sizeTier] ?? 11;
  const densityScale = density === 'airy' ? 1.1 : 0.92;
  const crownRadiusCm = tierCrownRadius * densityScale;

  // Размер — это число цветков: крона растёт вширь и ввысь, длина стеблей под перевязкой от размера не зависит
  const crownHeightCm = round2(tierCrownRadius * 1.41);

  const baseY = 1.5;
  const bindY = 17;
  const crownBaseY = round2(bindY + 5);

  const expanded = expandStems(bouquet?.items ?? []);
  const roleTotals = {
    focal: expanded.filter((s) => s.role === 'focal').length,
    secondary: expanded.filter((s) => s.role === 'secondary').length,
    foliage: expanded.filter((s) => s.role === 'foliage').length,
  };
  const roleSeen = { focal: 0, secondary: 0, foliage: 0 };

  const nodes = expanded.map((stem, index) => {
    const roleIndex = roleSeen[stem.role];
    roleSeen[stem.role] += 1;

    const targetPos = computeEnvelopeTarget({
      index,
      roleIndex,
      roleTotal: roleTotals[stem.role],
      role: stem.role,
      shape,
      crownRadiusCm,
      crownHeightCm,
      crownBaseY,
    });

    const radiusCm = stem.species.headRadiusCm;
    return {
      index,
      species: stem.species,
      role: stem.role,
      pos: [...targetPos],
      targetPos,
      radiusCm,
      theta: index * GOLDEN_ANGLE_RAD,
    };
  });

  // Итеративное 3D-расталкивание сфер (Sphere Packing Relaxation)
  const spacingFactor = density === 'airy' ? 1.16 : 0.94;
  const iterations = 18;

  for (let iter = 0; iter < iterations; iter += 1) {
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = nodes[i];
        const b = nodes[j];
        const delta = sub3(a.pos, b.pos);
        const dist = Math.hypot(delta[0], delta[1], delta[2]);
        const minDist = (a.radiusCm + b.radiusCm) * spacingFactor * 0.78;

        if (dist < minDist) {
          const dir =
            dist > 0.001
              ? scale3(delta, 1 / dist)
              : normalize3([Math.cos(a.theta), 0.15, Math.sin(a.theta)]);
          const push = (minDist - dist) * 0.42;
          // Разделяем сильнее по X/Z и мягко по Y, чтобы купол держал форму
          const pushVec = [dir[0] * push, dir[1] * push * 0.45, dir[2] * push];
          a.pos = add3(a.pos, pushVec);
          b.pos = sub3(b.pos, pushVec);
        }
      }
    }

    // Мягкое притяжение обратно к целевой огибающей
    for (const node of nodes) {
      node.pos[0] = node.pos[0] * 0.9 + node.targetPos[0] * 0.1;
      node.pos[1] = node.pos[1] * 0.85 + node.targetPos[1] * 0.15;
      node.pos[2] = node.pos[2] * 0.9 + node.targetPos[2] * 0.1;
      if (node.pos[1] < crownBaseY) {
        node.pos[1] = crownBaseY;
      }
    }
  }

  // Строим спиральные стебли через точку перевязки
  const bindRadius = Math.max(1.1, Math.min(2.6, Math.sqrt(nodes.length) * 0.55));
  const spiralTwistRad = 0.52;

  const stems = nodes.map((node) => {
    const [hx, hy, hz] = node.pos;
    const radialAngle = Math.atan2(hz, hx);
    const bindAngle = radialAngle + spiralTwistRad;

    const bindPos = [
      bindRadius * Math.cos(bindAngle),
      bindY,
      bindRadius * Math.sin(bindAngle),
    ];

    // Вектор от точки перевязки к бутону
    const upperVec = sub3(node.pos, bindPos);
    const upperDir = normalize3(upperVec);

    // С учётом естественного поникания (droopFactor)
    const headNormal = normalize3([
      upperDir[0] * (1 + node.species.droopFactor * 0.8),
      Math.max(0.25, upperDir[1] - node.species.droopFactor * 0.6),
      upperDir[2] * (1 + node.species.droopFactor * 0.8),
    ]);

    const neckOffset = Math.min(3.5, node.species.headHeightCm * 0.55);
    const neckPos = sub3(node.pos, scale3(headNormal, neckOffset));

    // Продолжаем линию через точку перевязки вниз к основанию стеблей (конус ножек)
    const downDir = normalize3([
      bindPos[0] - hx * 0.42,
      -(bindY - baseY),
      bindPos[2] - hz * 0.42,
    ]);
    const tDown = (bindY - baseY) / Math.max(0.2, Math.abs(downDir[1]));
    const baseX = bindPos[0] + downDir[0] * tDown;
    const baseZ = bindPos[2] + downDir[2] * tDown;
    const basePos = [baseX, baseY, baseZ];

    return {
      index: node.index,
      species: node.species,
      role: node.role,
      headPos: node.pos.map(round2),
      headNormal: headNormal.map(round2),
      neckPos: neckPos.map(round2),
      bindPos: bindPos.map(round2),
      basePos: basePos.map(round2),
      stemThicknessCm: node.species.stemThicknessCm,
      headRadiusCm: node.species.headRadiusCm,
    };
  });

  // Вычисляем точные габариты собранного букета в см
  let minX = Infinity;
  let maxX = -Infinity;
  const minY = baseY;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const s of stems) {
    const r = s.headRadiusCm;
    minX = Math.min(minX, s.headPos[0] - r, s.basePos[0]);
    maxX = Math.max(maxX, s.headPos[0] + r, s.basePos[0]);
    minZ = Math.min(minZ, s.headPos[2] - r, s.basePos[2]);
    maxZ = Math.max(maxZ, s.headPos[2] + r, s.basePos[2]);
    maxY = Math.max(maxY, s.headPos[1] + s.species.headHeightCm * 0.65);
  }

  if (!Number.isFinite(minX)) {
    minX = -10;
    maxX = 10;
    minZ = -10;
    maxZ = 10;
    maxY = 30;
  }

  const diameterCm = round2(Math.max(maxX - minX, maxZ - minZ));
  const totalHeightCm = round2(maxY - minY);

  return {
    bouquetId: bouquet?.id ?? 'custom',
    shape,
    density,
    sizeTier,
    binding: {
      yCm: bindY,
      radiusCm: round2(bindRadius + 0.6),
    },
    stems,
    metrics: {
      stemCount: stems.length,
      diameterCm,
      totalHeightCm,
      crownWidthCm: round2(maxX - minX),
      crownDepthCm: round2(maxZ - minZ),
      bindingHeightCm: bindY,
    },
  };
}
