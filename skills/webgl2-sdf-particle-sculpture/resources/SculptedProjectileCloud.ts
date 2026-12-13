/**
 * 纯代码 3D 多面体抛体微米星尘点云与重力弹道求解器（零骨骼依赖、100% 确定性）
 * 适用于动作空镜留白场景中的飞石、陨石、碎片或实体投掷道具（配合 StardustSculptureCanvas 与撞击音效毫秒对齐）。
 */

function createProjectileRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampUnit(x: number): number {
  return Math.max(0, Math.min(1, x));
}

export interface SculptedProjectileCloudOptions {
  /** 点云粒子总数（默认 24000） */
  count?: number;
  /** 基础半径（默认 0.21） */
  baseRadius?: number;
  /** 三轴非均匀比例 [sx, sy, sz]（默认 [1.18, 0.88, 1.02]，避免规整圆球感） */
  axisScale?: readonly [number, number, number];
  /** 表面棱面粗糙度倍率（默认 1.0） */
  facetRoughness?: number;
  /** 主受光方向向量（默认 [-0.35, 0.72, 0.58]） */
  lightDir?: readonly [number, number, number];
  /** 确定性随机种子（默认 20260301） */
  seed?: number;
}

/**
 * 构建 360° 真多面体风化岩石/碎片微米星尘点云（8-float 交错格式，直通 StardustSculptureCanvas）
 */
export function buildSculptedProjectileCloud(
  options: SculptedProjectileCloudOptions = {}
): Float32Array {
  const {
    count = 24000,
    baseRadius = 0.21,
    axisScale = [1.18, 0.88, 1.02],
    facetRoughness = 1.0,
    lightDir = [-0.35, 0.72, 0.58],
    seed = 20260301,
  } = options;

  const safeCount = Math.max(64, Math.floor(count));
  const rand = createProjectileRng(seed);
  const buf = new Float32Array(safeCount * 8);

  const lLen = Math.hypot(lightDir[0], lightDir[1], lightDir[2]) || 1;
  const lx = lightDir[0] / lLen;
  const ly = lightDir[1] / lLen;
  const lz = lightDir[2] / lLen;

  const surfaceRadiusAt = (dx: number, dy: number, dz: number): number => {
    const f1 = Math.sin(dx * 3.1 + dy * 2.4 - dz * 1.8) * 0.14 * facetRoughness;
    const f2 = Math.cos(dy * 4.7 - dx * 2.9 + dz * 3.5) * 0.09 * facetRoughness;
    const f3 = Math.sin(dz * 6.8 + dx * 5.2 + dy * 4.1) * 0.045 * facetRoughness;
    const ridge = Math.abs(Math.sin(dx * 5.0 + dz * 3.2)) * 0.06 * facetRoughness;
    return baseRadius * (0.94 + f1 + f2 + f3 + ridge);
  };

  for (let i = 0; i < safeCount; i++) {
    const u = rand();
    const v = rand();
    const theta = u * Math.PI * 2;
    const cosPhi = 2 * v - 1;
    const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
    const dx = sinPhi * Math.cos(theta);
    const dy = cosPhi;
    const dz = sinPhi * Math.sin(theta);

    const r = surfaceRadiusAt(dx, dy, dz);
    const px = dx * r * axisScale[0];
    const py = dy * r * axisScale[1];
    const pz = dz * r * axisScale[2];

    const eps = 0.06;
    const rx1 = surfaceRadiusAt(dx + eps, dy, dz);
    const ry1 = surfaceRadiusAt(dx, dy + eps, dz);
    const rz1 = surfaceRadiusAt(dx, dy, dz + eps);
    const nx0 = dx - (rx1 - r) * 1.6;
    const ny0 = dy - (ry1 - r) * 1.6;
    const nz0 = dz - (rz1 - r) * 1.6;
    const nLen = Math.hypot(nx0, ny0, nz0) || 1;
    const nx = nx0 / nLen;
    const ny = ny0 / nLen;
    const nz = nz0 / nLen;

    const gradEdge = clampUnit(Math.hypot(rx1 - r, ry1 - r, rz1 - r) * 28.0);
    const ndotl = Math.max(0, lx * nx + ly * ny + lz * nz);
    const lum = clampUnit(0.22 + 0.52 * ndotl + 0.24 * gradEdge);
    const edge = clampUnit(0.32 + 0.68 * gradEdge);
    const sRand = rand();

    const o = i * 8;
    buf[o] = px;
    buf[o + 1] = py;
    buf[o + 2] = pz;
    buf[o + 3] = 0.86 + Math.pow(sRand, 1.6) * 0.44 + edge * 0.24;
    buf[o + 4] = lum;
    buf[o + 5] = edge;
    buf[o + 6] = sRand;
    buf[o + 7] = 0.0;
  }
  return buf;
}

export interface BallisticProjectileSpec {
  /** 出手/起飞时刻（秒） */
  launchSec: number;
  /** 飞行持续时长（秒） */
  maxFlightDur: number;
  /** 世界空间起点 [x, y, z] */
  origin: readonly [number, number, number];
  /** 初速度向量 [vx, vy, vz] */
  velocity: readonly [number, number, number];
  /** 重力加速度（正值向下，如 2.8..5.5） */
  gravity: number;
  /** 实体缩放 */
  scale: number;
  /** 翻滚方向符号（+1 或 -1） */
  spinSign: number;
  /** 末段星尘溶散起始比例（0..1，默认 0.62） */
  dissolveStartFrac?: number;
}

export interface BallisticProjectileState {
  visible: boolean;
  pos: [number, number, number];
  rot: [number, number, number];
  scale: number;
  opacity: number;
  dissolve: number;
}

/**
 * 确定性重力抛物线与三轴角速度翻滚求解器（供动作留白镜头与撞击帧毫秒对齐）
 */
export function evaluateBallisticProjectile(
  sec: number,
  spec: BallisticProjectileSpec
): BallisticProjectileState {
  const dt = sec - spec.launchSec;
  if (dt < 0 || dt > spec.maxFlightDur || spec.maxFlightDur <= 0) {
    return {
      visible: false,
      pos: [spec.origin[0], spec.origin[1], spec.origin[2]],
      rot: [0, 0, 0],
      scale: spec.scale,
      opacity: 0,
      dissolve: 0,
    };
  }
  const u = clampUnit(dt / spec.maxFlightDur);
  const px = spec.origin[0] + spec.velocity[0] * dt;
  const py = spec.origin[1] + spec.velocity[1] * dt - 0.5 * spec.gravity * dt * dt;
  const pz = spec.origin[2] + spec.velocity[2] * dt;
  const fadeIn = clampUnit(dt / 0.08);
  const fadeOut = clampUnit((1.0 - u) / 0.28);
  const dissolveStart = clampUnit(spec.dissolveStartFrac ?? 0.62);
  const dissolveSpan = Math.max(0.05, 1.0 - dissolveStart);
  return {
    visible: true,
    pos: [px, py, pz],
    rot: [dt * 4.8 * spec.spinSign, dt * 3.1, dt * 6.4 * spec.spinSign],
    scale: spec.scale * (0.94 + fadeIn * 0.06),
    opacity: fadeIn * fadeOut,
    dissolve: Math.pow(clampUnit((u - dissolveStart) / dissolveSpan), 1.3) * 0.65,
  };
}
