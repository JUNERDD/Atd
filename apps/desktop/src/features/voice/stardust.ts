const { sin, cos, exp, PI, max, min } = Math;
const TAU = PI * 2;
const BUCKETS = 24;

export interface StardustParams {
  t: number;
  amp: number;
  hue: number;
  reply: number;
  think: number;
  scale: number;
  compact: boolean;
}

/** Packed vertex buffer: 5 floats per point (x, y, z, sinPhase*r, cosPhase*r). */
export interface SphereGeometry {
  readonly data: Float32Array;
  readonly count: number;
}

function buildSphere(rings: number, equator: number): SphereGeometry {
  let count = 0;
  for (let j = 1; j < rings; j++) {
    count += Math.floor(equator * sin((j * PI) / rings));
  }
  const data = new Float32Array(count * 5);
  let offset = 0;
  for (let j = 1; j < rings; j++) {
    const phi = (j * PI) / rings;
    const r = sin(phi);
    const y = cos(phi);
    const n = Math.floor(equator * r);
    for (let i = 0; i < n; i++) {
      const angle = ((i + 0.12 * j) * TAU) / n;
      const wavePhase = 3 * angle + phi * 4;
      data[offset++] = r * cos(angle);
      data[offset++] = y;
      data[offset++] = r * sin(angle);
      data[offset++] = sin(wavePhase) * r;
      data[offset++] = cos(wavePhase) * r;
    }
  }
  return { data, count };
}

let fullSphereCache: SphereGeometry | null = null;
let smallSphereCache: SphereGeometry | null = null;

/** Lazily builds and caches the packed sphere geometry so unused resolutions cost zero RAM. */
export function getSphereGeometry(compact: boolean): SphereGeometry {
  if (compact) {
    smallSphereCache ??= buildSphere(18, 35);
    return smallSphereCache;
  }
  fullSphereCache ??= buildSphere(77, 148);
  return fullSphereCache;
}

// Lazily allocated scratch buffers for the Canvas 2D fallback (0 bytes when WebGL2 is active).
let bucketCoords: Float32Array[] | null = null;
let bucketCapacity = 0;
let bucketCounts: Int32Array | null = null;

function ensureFallbackBuckets(pointCount: number): {
  coords: Float32Array[];
  counts: Int32Array;
} {
  if (!bucketCoords || !bucketCounts || bucketCapacity < pointCount) {
    bucketCapacity = pointCount;
    bucketCoords = Array.from({ length: BUCKETS }, () => new Float32Array(pointCount * 3));
    bucketCounts = new Int32Array(BUCKETS);
  }
  return { coords: bucketCoords, counts: bucketCounts };
}

function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 60;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l - c * 0.5;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 1) [r, g, b] = [c, x, 0];
  else if (h < 2) [r, g, b] = [x, c, 0];
  else if (h < 3) [r, g, b] = [0, c, x];
  else if (h < 4) [r, g, b] = [0, x, c];
  else if (h < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [r + m, g + m, b + m];
}

function formatRgba(hDeg: number, s: number, l: number, alpha: number, compact: boolean): string {
  let [r, g, b] = hslToRgb(hDeg, s, l);
  let a = alpha;
  if (compact) {
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    r = min(1, max(0, (lum + 1.38 * (r - lum)) * 1.18));
    g = min(1, max(0, (lum + 1.38 * (g - lum)) * 1.18));
    b = min(1, max(0, (lum + 1.38 * (b - lum)) * 1.18));
    a = min(1, alpha * 1.48);
  }
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`;
}

function drawHalo2D(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  hue: number,
  alpha: number,
  compact: boolean,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w, h);
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  light.addColorStop(0, formatRgba(hue, 1, 0.69, alpha, compact));
  light.addColorStop(0.52, formatRgba(hue, 0.98, 0.66, alpha * 0.38, compact));
  light.addColorStop(1, formatRgba(hue, 1, 0.62, 0, compact));
  ctx.fillStyle = light;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

/**
 * Allocation-free Canvas 2D fallback used only when WebGL2 is unavailable (e.g., jsdom tests).
 */
export function drawStardust2D(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  { t, amp, hue, reply, think, scale, compact }: StardustParams,
) {
  ctx.setTransform(width / 400, 0, 0, height / 320, width / 2, height / 2);
  ctx.clearRect(-200, -160, 400, 320);
  ctx.save();
  ctx.scale(scale, scale);
  ctx.globalCompositeOperation = 'lighter';

  const sphere = getSphereGeometry(compact);
  const { coords: allBuckets, counts } = ensureFallbackBuckets(sphere.count);
  const data = sphere.data;
  const pointSize = compact ? 4.6 : 1;
  const radius = 105 + amp * 15 + 3.6 * sin(t * 1.7);
  const pitch = 0.38 + 0.29 * sin(t * 0.56) + 0.23 * reply;
  const rotate = 0.36 * t + 0.24 * sin(0.52 * t);
  const cy = cos(rotate);
  const sy = sin(rotate);
  const cx = cos(pitch);
  const sx = sin(pitch);
  const phase = 1.56 * t;
  const sw = sin(phase);
  const cw = cos(phase);
  const glow = 0.5 + 0.38 * sin(t * 0.66);
  const focusSin = 0.68 * sin(2.9 * t);

  drawHalo2D(ctx, 0, 1, 154, 150, hue, 0.157 + 0.07 * amp, compact);
  drawHalo2D(ctx, 36 * cos(0.87 * t), 26 * sin(t), 97, 80, hue + 18, 0.145, compact);

  counts.fill(0);
  for (let idx = 0, len = data.length; idx < len; idx += 5) {
    const x = data[idx]!;
    const y = data[idx + 1]!;
    const z = data[idx + 2]!;
    const a = data[idx + 3]!;
    const b = data[idx + 4]!;
    const wave = a * cw + b * sw;
    const hVal = y + 0.068 * sin(x * 4 + z * 2 + phase) * (1 - y * y);
    const r = radius + (7 + amp * 6) * wave + (4 + amp * 6) * sin(y * 8 + z * 3 - 1.8 * t);
    const u = x * cy + z * sy;
    const v = z * cy - x * sy;
    const depth = hVal * sx + v * cx;
    const py = hVal * cx - v * sx;
    const s = r * (1 + 0.16 * depth);
    const crest = sin(hVal * 10 + 3.3 * x - t * 1.72);
    const stripeD = (py * 0.7 + u * 0.53 - focusSin) * 5;
    const stripe = exp(-stripeD * stripeD);
    const light =
      0.25 + 0.29 * depth + 0.22 * wave + 0.18 * crest + think * 0.52 * stripe + 0.12 * amp;
    const bucketIndex = min(11, max(0, Math.floor(2 + light * 9)));
    const bucket = bucketIndex + (py + u * 0.71 > 0.1 ? 12 : 0);
    const side = pointSize * (0.37 + 0.047 * bucketIndex + 0.1 * glow + 0.11 * depth);
    const pos = counts[bucket]!;
    const coords = allBuckets[bucket]!;
    coords[pos] = u * s;
    coords[pos + 1] = py * s;
    coords[pos + 2] = side;
    counts[bucket] = pos + 3;
  }

  for (let i = 0; i < BUCKETS; i++) {
    const count = counts[i]!;
    if (count === 0) continue;
    const v = (i % 12) / 11;
    const coords = allBuckets[i]!;
    ctx.fillStyle = formatRgba(
      hue + (i >= 12 ? 20 : -7),
      0.98,
      0.62 + 0.26 * v,
      0.139 + 0.76 * v * v,
      compact,
    );
    ctx.beginPath();
    for (let j = 0; j < count; j += 3) {
      const px = coords[j]!;
      const py = coords[j + 1]!;
      const side = coords[j + 2]!;
      ctx.moveTo(px + side, py);
      ctx.arc(px, py, side, 0, TAU);
    }
    ctx.fill();
  }
  ctx.restore();
}
