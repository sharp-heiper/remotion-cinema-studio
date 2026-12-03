/**
 * 纯码影业 · 确定性随机数、真牛顿 3D SDF 表面采样与平行传输多股光流丝带点云数学库（DeterministicSdfLib v3.15.0）
 * 纯 TypeScript 零 DOM/React 依赖：
 * - createRng(seed)：高质量 Mulberry32 确定性随机数（全项目通用，彻底替代 Math.random()）；
 * - 常用 3D SDF 几何原语 + Smooth-Union (smin) 平滑融合；
 * - sampleSdfSurface()：真实 3 步牛顿法零等值面投影 + 非有限值过滤 + 几何表面误差门槛控制 + 烘焙 AO；
 * - generateRibbonParticles()：平行传输局部标架（Rotation-Minimizing Frame）防垂直翻转折扭。
 */
/** 自包含 3D 向量与粒子结构（与 CinemaCameraRig / ParticleSculptureCanvas 完全同构，支持单文件独立拷贝零报错） */
export type SdfVec3 = readonly [number, number, number];

export interface SdfParticlePoint {
  x: number;
  y: number;
  z: number;
  size: number;
  kind: 0 | 1 | 2;
  ao: number;
  seed: number;
  soft: number;
}

/** 100% 确定性伪随机数生成器（Mulberry32），返回 [0, 1) 均匀分布 */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- 通用 3D SDF 距离场图元与平滑布尔运算 ---

export function sdSphere(p: SdfVec3, center: SdfVec3, r: number): number {
  return Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]) - r;
}

export function sdEllipsoid(p: SdfVec3, center: SdfVec3, radii: SdfVec3): number {
  const qx = p[0] - center[0];
  const qy = p[1] - center[1];
  const qz = p[2] - center[2];
  const k0 = Math.hypot(qx / radii[0], qy / radii[1], qz / radii[2]);
  if (k0 < 1e-6) return -Math.min(radii[0], radii[1], radii[2]);
  const k1 = Math.hypot(qx / (radii[0] * radii[0]), qy / (radii[1] * radii[1]), qz / (radii[2] * radii[2]));
  return (k0 * (k0 - 1)) / Math.max(1e-6, k1);
}

export function sdCapsule(p: SdfVec3, a: SdfVec3, b: SdfVec3, r: number): number {
  const pax = p[0] - a[0];
  const pay = p[1] - a[1];
  const paz = p[2] - a[2];
  const bax = b[0] - a[0];
  const bay = b[1] - a[1];
  const baz = b[2] - a[2];
  const baDot = bax * bax + bay * bay + baz * baz;
  const h = baDot > 1e-8 ? Math.max(0, Math.min(1, (pax * bax + pay * bay + paz * baz) / baDot)) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h, paz - baz * h) - r;
}

export function sdBox(p: SdfVec3, center: SdfVec3, halfExtents: SdfVec3): number {
  const qx = Math.abs(p[0] - center[0]) - halfExtents[0];
  const qy = Math.abs(p[1] - center[1]) - halfExtents[1];
  const qz = Math.abs(p[2] - center[2]) - halfExtents[2];
  const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0));
  return out + Math.min(Math.max(qx, Math.max(qy, qz)), 0);
}

export function sdTorus(p: SdfVec3, center: SdfVec3, majorR: number, minorR: number): number {
  const dx = p[0] - center[0];
  const dy = p[1] - center[1];
  const dz = p[2] - center[2];
  const qx = Math.hypot(dx, dz) - majorR;
  return Math.hypot(qx, dy) - minorR;
}

/** 多项式平滑并集（Smooth-Union），用于消除刚性关节拼缝 */
export function smin(a: number, b: number, k: number): number {
  if (k <= 1e-6) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** 平滑差集/交集辅助函数 */
export function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

export interface SdfBounds {
  min: SdfVec3;
  max: SdfVec3;
}

export interface SampleSdfOptions {
  /** 目标采样粒子数量 */
  count: number;
  /** 确定性种子 */
  seed?: number;
  /** 表面微呼吸弥散抖动幅度（建议 0.008 ~ 0.016，默认 0.011；置 0 时严格贴合等值面） */
  jitter?: number;
  /** 基础粒子点径（默认 2.4） */
  baseSize?: number;
  /** 表面壳层接收阈值（默认 0.045） */
  shellThickness?: number;
  /** 牛顿迭代收敛后允许的最大归一化几何表面误差（默认 min(0.012, shellThickness * 0.35)） */
  surfaceTolerance?: number;
  /** 最大尝试次数倍率（防止极端稀疏 SDF 死循环，默认 32） */
  maxAttemptsFactor?: number;
  /** 若采样数低于期望值是否抛错提示（默认 false 保持宽容并在严格质检下可选开启） */
  strictCount?: boolean;
  /** 可选自定义分类回调：按 3D 坐标决定材质 kind (0/1/2)、soft 与点径缩放 */
  classify?: (p: SdfVec3, ao: number, r: number) => { kind?: 0 | 1 | 2; soft?: number; sizeScale?: number };
}

/**
 * 通用 3D SDF 零等值面点云采样器：
 * - 显式拦截 NaN / Inf 非有限距离值；
 * - 包围盒均匀采样 + 真 3 步梯度牛顿法精准吸附至零等值面（沿 x -= d * ∇f / |∇f|²，细椭球零偏离）；
 * - 沿法线向外探测一步烘焙真实缝隙 AO（凹陷衣褶/结构深处自动变暗、凸面迎光提亮）。
 */
export function sampleSdfSurface(
  sdf: (p: SdfVec3) => number,
  bounds: SdfBounds,
  options: SampleSdfOptions
): SdfParticlePoint[] {
  const {
    count,
    seed = 20260401,
    jitter = 0.011,
    baseSize = 2.4,
    shellThickness = 0.045,
    surfaceTolerance,
    maxAttemptsFactor = 32,
    strictCount = false,
    classify,
  } = options;

  const rand = createRng(seed);
  const pts: SdfParticlePoint[] = [];
  const dx = bounds.max[0] - bounds.min[0];
  const dy = bounds.max[1] - bounds.min[1];
  const dz = bounds.max[2] - bounds.min[2];
  const boxScale = Math.max(0.25, Math.cbrt(Math.max(1e-6, Math.abs(dx * dy * dz))));
  // 宽包围盒或稀疏模型自动放大候选步进预算，避免静默少给点
  const acceptShell = Math.max(shellThickness, Math.min(shellThickness * 2.5, boxScale * 0.06));
  const tol = surfaceTolerance ?? Math.min(0.012, shellThickness * 0.35);
  const maxAttempts = Math.max(count * maxAttemptsFactor, 8000);
  const eps = 0.004;

  for (let attempt = 0; attempt < maxAttempts && pts.length < count; attempt++) {
    let x = bounds.min[0] + rand() * dx;
    let y = bounds.min[1] + rand() * dy;
    let z = bounds.min[2] + rand() * dz;

    let d = sdf([x, y, z]);
    if (!Number.isFinite(d) || Math.abs(d) > acceptShell) continue;

    // 真 3 步牛顿法沿 x -= d * grad / |grad|² 精确落回零等值面
    let nx = 0;
    let ny = 1;
    let nz = 0;
    let gradLen = 1;
    let validStep = true;
    for (let step = 0; step < 3; step++) {
      const fxP = sdf([x + eps, y, z]);
      const fxM = sdf([x - eps, y, z]);
      const fyP = sdf([x, y + eps, z]);
      const fyM = sdf([x, y - eps, z]);
      const fzP = sdf([x, y, z + eps]);
      const fzM = sdf([x, y, z - eps]);
      if (
        !Number.isFinite(fxP) || !Number.isFinite(fxM) ||
        !Number.isFinite(fyP) || !Number.isFinite(fyM) ||
        !Number.isFinite(fzP) || !Number.isFinite(fzM)
      ) {
        validStep = false;
        break;
      }
      const gx = (fxP - fxM) / (2 * eps);
      const gy = (fyP - fyM) / (2 * eps);
      const gz = (fzP - fzM) / (2 * eps);
      const gradSq = gx * gx + gy * gy + gz * gz;
      gradLen = Math.sqrt(gradSq);
      if (!Number.isFinite(gradLen) || gradLen < 1e-4) {
        validStep = false;
        break;
      }
      nx = gx / gradLen;
      ny = gy / gradLen;
      nz = gz / gradLen;
      const moveLen = Math.max(-acceptShell * 1.5, Math.min(acceptShell * 1.5, d / gradLen));
      x -= nx * moveLen;
      y -= ny * moveLen;
      z -= nz * moveLen;
      d = sdf([x, y, z]);
      if (!Number.isFinite(d)) {
        validStep = false;
        break;
      }
    }
    if (!validStep || !Number.isFinite(d)) continue;
    const surfaceErr = Math.abs(d) / Math.max(0.1, gradLen);
    if (!Number.isFinite(surfaceErr) || surfaceErr > tol) continue;

    const probeDist = 0.055;
    const dOut = sdf([x + nx * probeDist, y + ny * probeDist, z + nz * probeDist]);
    const ao = Number.isFinite(dOut) ? Math.max(0.18, Math.min(1.0, 0.28 + (dOut / probeDist) * 0.72)) : 0.72;

    const pSeed = rand();
    const meta = classify ? classify([x, y, z], ao, pSeed) : undefined;
    const isMist = (meta?.soft ?? 0) >= 0.45;
    const jit = jitter * (isMist ? 2.2 : 1.0);
    const fx = x + (rand() - 0.5) * jit;
    const fy = y + (rand() - 0.5) * jit;
    const fz = z + (rand() - 0.5) * jit;
    if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fz)) continue;

    pts.push({
      x: fx,
      y: fy,
      z: fz,
      size: baseSize * (0.72 + rand() * 0.56) * (meta?.sizeScale ?? 1),
      kind: meta?.kind ?? (ao > 0.78 ? 1 : 0),
      ao,
      seed: pSeed,
      soft: meta?.soft ?? (rand() > 0.92 ? 0.58 : 0.14),
    });
  }

  if (strictCount && pts.length < Math.floor(count * 0.5)) {
    throw new Error(`sampleSdfSurface generated only ${pts.length}/${count} points; check bounds or shellThickness.`);
  }
  return pts;
}

export interface RibbonGeneratorOptions {
  /** 总粒子数（建议 12,000 ~ 46,000） */
  count: number;
  /** 交织丝带股数（默认 5 股） */
  strands?: number;
  /** 彗头收束半径（默认 0.012，严防头部双叉开裂） */
  headWidth?: number;
  /** 尾流舒展半径（默认 0.34） */
  tailWidth?: number;
  /** 沿程螺旋缠绕圈数（默认 1.15） */
  twistTurns?: number;
  /** 当前展示沿程进度 0..1（1 = 完整曲线） */
  progress?: number;
  seed?: number;
}

function normVec3(x: number, y: number, z: number, fb: [number, number, number]): [number, number, number] {
  const len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len < 1e-7) return [fb[0], fb[1], fb[2]];
  return [x / len, y / len, z / len];
}

function crossVec3(a: SdfVec3, b: SdfVec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export interface RibbonFrame {
  pos: [number, number, number];
  fwd: [number, number, number];
  norm: [number, number, number];
  binorm: [number, number, number];
}

/** 沿参数曲线预构建平行传输连续标架（Rotation-Minimizing Frames），彻底消除固定参考轴阈值导致的突然折扭 */
export function buildParallelTransportRibbonFrames(
  curve: (u: number) => SdfVec3,
  headU: number,
  steps = 128
): RibbonFrame[] {
  const nSteps = Math.max(8, steps);
  const du = Math.max(1e-4, headU * 0.004);
  const frames: RibbonFrame[] = [];

  for (let i = 0; i <= nSteps; i++) {
    const u = (i / nSteps) * headU;
    const ua = Math.max(0, u - du * 0.5);
    const ub = Math.min(1, u + du * 0.5);
    const pa = curve(ua);
    const pb = curve(ub);
    const p0 = curve(u);
    const fwd = normVec3(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2], [1, 0, 0]);

    let norm: [number, number, number];
    if (i === 0) {
      // 从最小主分量坐标轴起步选出正交基
      const ax = Math.abs(fwd[0]);
      const ay = Math.abs(fwd[1]);
      const az = Math.abs(fwd[2]);
      const ref: [number, number, number] =
        ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
      const bn0 = normVec3(...crossVec3(fwd, ref), [0, 0, 1]);
      norm = normVec3(...crossVec3(bn0, fwd), [0, 1, 0]);
    } else {
      // 双反射最小旋转传输（Double Reflection RMF）：将前一帧 norm 无扭转投影到垂直 fwd 的平面
      const prev = frames[i - 1];
      const dotNF = prev.norm[0] * fwd[0] + prev.norm[1] * fwd[1] + prev.norm[2] * fwd[2];
      const px = prev.norm[0] - fwd[0] * dotNF;
      const py = prev.norm[1] - fwd[1] * dotNF;
      const pz = prev.norm[2] - fwd[2] * dotNF;
      if (Math.hypot(px, py, pz) > 1e-5) {
        norm = normVec3(px, py, pz, prev.norm);
      } else {
        const bn0 = normVec3(...crossVec3(fwd, prev.binorm), prev.binorm);
        norm = normVec3(...crossVec3(bn0, fwd), prev.norm);
      }
    }
    const binorm = normVec3(...crossVec3(fwd, norm), [0, 0, 1]);
    frames.push({ pos: [p0[0], p0[1], p0[2]], fwd, norm, binorm });
  }
  return frames;
}

/**
 * 通用多股 3D 参数化光流丝带点云生成器（适用于跃升、数据流、能量轨迹与强抒情高潮）：
 * 传入任意中心轨迹函数 curve(u ∈ [0,1]) => [x, y, z]，自动沿平行传输连续标架生成丝带，跨垂直段零折扭。
 */
export function generateRibbonParticles(
  curve: (u: number) => SdfVec3,
  options: RibbonGeneratorOptions
): SdfParticlePoint[] {
  const {
    count,
    strands = 5,
    headWidth = 0.012,
    tailWidth = 0.34,
    twistTurns = 1.15,
    progress = 1,
    seed = 20260501,
  } = options;

  const rand = createRng(seed);
  const pts: SdfParticlePoint[] = [];
  const headU = Math.max(0.02, Math.min(1, progress));
  const nFrames = 128;
  const frames = buildParallelTransportRibbonFrames(curve, headU, nFrames);

  for (let i = 0; i < count; i++) {
    const tailFrac = rand(); // 0 = 彗头，1 = 尾端
    const u = Math.max(0, headU * (1 - tailFrac));
    const p0 = curve(u);
    const fPos = Math.max(0, Math.min(nFrames, (u / headU) * nFrames));
    const i0 = Math.min(nFrames - 1, Math.floor(fPos));
    const alpha = fPos - i0;
    const fA = frames[i0];
    const fB = frames[i0 + 1];

    const fwd = normVec3(
      fA.fwd[0] + (fB.fwd[0] - fA.fwd[0]) * alpha,
      fA.fwd[1] + (fB.fwd[1] - fA.fwd[1]) * alpha,
      fA.fwd[2] + (fB.fwd[2] - fA.fwd[2]) * alpha,
      fA.fwd
    );
    const nInterp = [
      fA.norm[0] + (fB.norm[0] - fA.norm[0]) * alpha,
      fA.norm[1] + (fB.norm[1] - fA.norm[1]) * alpha,
      fA.norm[2] + (fB.norm[2] - fA.norm[2]) * alpha,
    ];
    const dNF = nInterp[0] * fwd[0] + nInterp[1] * fwd[1] + nInterp[2] * fwd[2];
    const norm = normVec3(
      nInterp[0] - fwd[0] * dNF,
      nInterp[1] - fwd[1] * dNF,
      nInterp[2] - fwd[2] * dNF,
      fA.norm
    );
    const binorm = normVec3(...crossVec3(fwd, norm), fA.binorm);

    const strandIdx = i % Math.max(1, strands);
    const radialBias = 0.45 + rand() * 0.75;
    const widthAt = (headWidth + Math.pow(tailFrac, 1.32) * tailWidth) * radialBias;
    const ang = (strandIdx / Math.max(1, strands)) * Math.PI * 2 + tailFrac * twistTurns * Math.PI * 2 + (rand() - 0.5) * 0.45;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);

    const x = p0[0] + (norm[0] * ca + binorm[0] * sa) * widthAt;
    const y = p0[1] + (norm[1] * ca + binorm[1] * sa) * widthAt;
    const z = p0[2] + (norm[2] * ca + binorm[2] * sa) * widthAt;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

    const pSeed = rand();
    const isBokeh = tailFrac > 0.25 && pSeed > 0.965;
    const isAccent = tailFrac < 0.14 || pSeed > 0.93;

    pts.push({
      x,
      y,
      z,
      size: isBokeh ? 7.5 + rand() * 11 : (1.5 + (1 - tailFrac) * 1.9 + rand() * 1.1),
      kind: isAccent ? 2 : tailFrac < 0.42 ? 1 : 0,
      ao: Math.max(0.25, 1.0 - tailFrac * 0.62),
      seed: pSeed,
      soft: isBokeh ? 0.93 : tailFrac > 0.55 ? 0.58 : 0.18,
    });
  }

  return pts;
}
