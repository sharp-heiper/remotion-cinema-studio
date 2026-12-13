/**
 * 纯码影业 · 写意光点人物造物、底稿转 3D 浮雕与 4 层星尘焦外预设库（PointCloudFigurePresets v3.22.1）
 *
 * 定位与特性：
 * - 100% 自包含零兄弟依赖（可直接单文件拷贝或配合 ParticleSculptureCanvas 使用）；
 * - 两条造物路径：
 *   1. 「纯代码 5 姿态预设（默认首选）」：无底稿起盘时直接选用 5 种 Smooth-Union SDF 姿态预设（'standing-gaze' | 'striding-forward' | 'holding-lantern' | 'reaching-monument' | 'seated-contemplation'）；
 *   2. 「参考底稿转浮雕（可选兼容）」：仅当用户主动供图时，通过 buildPointCloudFromImageData / buildPointCloudBufferFromImageData 将底稿转为 3D 浮雕点云；
 * - 星尘与焦外分档调音台（默认启用 `'stardust-only'` 纯净微米细星点零大圆斑；50mm f/1.2 大圆焦外 `'galaxy'` / `'gallery'` / `'mist-veil'` 作为可选风格变体按需切换，或通过 `layers` 逐层独立调密）。
 */

export type FigureVec3 = readonly [number, number, number];

export type FigurePosePreset =
  | 'standing-gaze'
  | 'striding-forward'
  | 'holding-lantern'
  | 'reaching-monument'
  | 'seated-contemplation';

export type FigureHeadwear = 'none' | 'peaked-cap' | 'brim-hat';
export type FigurePedestal = 'none' | 'diagonal-crag' | 'mist-disc';
/**
 * 光点雕塑「写意 ↔ 拟真」风格梯度预设（供 Gate 0 同帧渲染多梯度样图给用户挑选）：
 * - 'abstract'   （极写意星雾）：疏朗大星点 + 较高散逸抖动 + 充盈轮廓星雾，意境空灵留白多
 * - 'balanced'   （平衡雕塑感·默认）：颗粒光点美学与躯干/衣褶体积感黄金平衡
 * - 'sculptural' （凝实精雕感）：1.45× 加密细粒子 + 低抖动 + 清晰折面明暗与收敛光雾
 * - 'photoreal'  （高密拟真浮雕）：2.0× 高密微粒 + 极低抖动紧贴曲面 + 精细明暗与锐利轮廓（搭配参考底稿效果最佳）
 */
export type FigureFidelityLevel = 'abstract' | 'balanced' | 'sculptural' | 'photoreal';

export interface FigureFidelitySpec {
  countMul: number;
  sizeMul: number;
  jitterMul: number;
  thicknessMul: number;
  auraMul: number;
  lumaPower: number;
}

export const FIGURE_FIDELITY_PRESETS: Record<FigureFidelityLevel, FigureFidelitySpec> = {
  abstract: { countMul: 0.68, sizeMul: 1.24, jitterMul: 2.3, thicknessMul: 1.55, auraMul: 1.45, lumaPower: 0.82 },
  balanced: { countMul: 1.0, sizeMul: 1.0, jitterMul: 1.0, thicknessMul: 1.0, auraMul: 1.0, lumaPower: 1.0 },
  sculptural: { countMul: 1.45, sizeMul: 0.82, jitterMul: 0.48, thicknessMul: 0.70, auraMul: 0.62, lumaPower: 1.15 },
  photoreal: { countMul: 2.0, sizeMul: 0.66, jitterMul: 0.22, thicknessMul: 0.45, auraMul: 0.28, lumaPower: 1.32 },
};
/**
 * 满屏星尘与可选 50mm f/1.2 光学焦外分档预设（默认启用 `'stardust-only'` 纯净微米细星点零大圆斑；大圆焦外 `'galaxy'` 仅作可选风格变体由用户选样确认）：
 * - 'stardust-only' （纯净微米星屑档·默认推荐）：零大圆焦外光斑、零人物轮廓掉屑，仅保留克制精细的满屏悬浮微米星屑（人物雕塑、纪实、诗卷书法默认首选）
 * - 'galaxy'        （璀璨星海焦外档·可选变体）：4 层满载全开——6,200 斜向星河光带 + 3,200 满屏闪烁星光珍珠 + 480 颗前后景 50mm f/1.2 大圆焦外 + 24% 轮廓散逸光尘
 * - 'gallery'       （展馆焦外档）：关星河、大幅收窄星点、保留温润 50mm f/1.2 焦外圆斑与微弱空气感（适合庄重展馆、高端产品、细节特写）
 * - 'mist-veil'     （东方烟岚档）：轻柔丝缕星河薄雾与轮廓飘散，压低硬星点与大圆斑（适合国风、水墨、人文抒情）
 * - 'clean'         （纯净无星尘）：4 层全关，仅保留雕塑主体（适合纯白亮底极简、高密信息图）
 */
export type FigureStarfieldStyle = 'galaxy' | 'gallery' | 'mist-veil' | 'stardust-only' | 'clean';

/** 4 层装饰粒子独立倍率控制（0 = 关闭该层，1 = 标准满载，可按镜头需求自由混搭） */
export interface StarfieldLayerWeights {
  /** 第 1 层：横贯 16:9 / 9:16 的 3 层斜向流动星河光带 */
  river?: number;
  /** 第 2 层：满屏 3D 悬浮闪烁星光珍珠（带中心保护区） */
  stars?: number;
  /** 第 3 层：前景/背景分层 50mm f/1.2 电影大光圈光学焦外圆斑 */
  bokeh?: number;
  /** 第 4 层：主体边缘向外散逸的柔光星尘（仅雕塑/底稿造物生效） */
  aura?: number;
}

export interface StarfieldBokehOptions {
  /** 星尘焦外分档预设（默认 'stardust-only' 纯净细星点；可选 'galaxy' | 'gallery' | 'mist-veil' | 'clean'） */
  style?: FigureStarfieldStyle;
  /** 覆盖预设的逐层独立倍率（如只开大圆焦外：{ river: 0, stars: 0.2, bokeh: 1.0 }） */
  layers?: StarfieldLayerWeights;
  /** 整体粒子密度倍率（默认 1.0；'galaxy' 满载约 9,880 颗独立全屏星尘+焦外光斑，叠加雕塑 24% 轮廓散逸光尘） */
  density?: number;
  /** 横向铺展半宽（世界坐标，默认 3.35 完整覆盖 16:9 宽屏） */
  spanX?: number;
  /** 纵向铺展半高（世界坐标，默认 1.95 兼顾 16:9 与 9:16） */
  spanY?: number;
  /** 是否在画面正中主体区保留净空避让，防止大光斑糊住人脸或主标题（默认 true） */
  protectCenter?: boolean;
  /** 100% 确定性种子 */
  seed?: number;
}

export interface FigureParticlePoint {
  x: number;
  y: number;
  z: number;
  size: number;
  kind: 0 | 1 | 2;
  ao: number;
  seed: number;
  soft: number;
}

export interface PointCloudFigureOptions {
  /** 写意人物姿态预设（默认 'standing-gaze'） */
  pose?: FigurePosePreset;
  /** 人物与底座核心粒子预算（建议 18,000 ~ 48,000，默认 26,000；满屏星尘层将按比例额外叠加，不稀释人物清晰度） */
  count?: number;
  /** 头部造型：'none' 纯粹古典无帽廓形（通用首选）| 'peaked-cap' 八角软帽（历史纪实）| 'brim-hat' 宽檐礼帽/风帽 */
  headwear?: FigureHeadwear;
  /** 底座/承托形态：'mist-disc' 柔和地雾底座 | 'diagonal-crag' 45° 斜向花岗岩崖基 | 'none' 纯悬浮全身 */
  pedestal?: FigurePedestal;
  /** 是否启用环绕星尘与 50mm f/1.2 焦外光斑（默认 true；设为 false 等同 starfield='clean'） */
  ambientStars?: boolean;
  /** 写意 ↔ 拟真风格梯度（默认 'balanced'；Gate 0 可渲染 'abstract' / 'balanced' / 'sculptural' / 'photoreal' 梯度样图供挑选） */
  fidelity?: FigureFidelityLevel;
  /** 满屏星尘焦外档位（默认 'stardust-only' 纯净细星点；可按镜头需求切换 'galaxy' | 'gallery' | 'mist-veil' | 'clean'） */
  starfield?: FigureStarfieldStyle;
  /** 可选逐层独立倍率微调（覆盖 starfield 预设中的对应层权重） */
  layers?: StarfieldLayerWeights;
  /** 100% 确定性种子 */
  seed?: number;
}

export type ImageDraftSamplingMode = 'auto' | 'alpha-cutout' | 'dark-bg-bright' | 'white-bg-lineart';

/**
 * 有底稿直转 3D 写意光点浮雕雕塑选项：
 * 支持透明 PNG 抠图（含黑色剪影）、黑底高光雕塑照、或白底黑色剪影/线稿。
 */
export interface ImageDraftPointCloudOptions {
  /** 底稿像素宽度 */
  width: number;
  /** 底稿像素高度 */
  height: number;
  /** 长度为 width * height * 4 的 RGBA 字节数组（来自 Canvas2D getImageData 或解码 PNG） */
  rgba: Uint8Array | Uint8ClampedArray;
  /** 主体光点预算（建议 20,000 ~ 52,000，默认 28,000；将随 fidelity 自动加密/疏朗） */
  count?: number;
  /** 写意 ↔ 拟真风格梯度（默认 'balanced'；'photoreal' 将高密细粒还原精细明暗轮廓，'abstract' 则疏朗飘逸留白多） */
  fidelity?: FigureFidelityLevel;
  /** 取样模式：'auto' 自动识别透明抠图/亮部/白底反相 | 'alpha-cutout' 按透明通道保留任意明暗主体 | 'dark-bg-bright' 黑底亮部 | 'white-bg-lineart' 白底黑线稿 */
  samplingMode?: ImageDraftSamplingMode;
  /** 前景亮度阈值（0..1，默认 0.12，仅用于非纯透明抠图模式过滤背景） */
  lumaThreshold?: number;
  /** 前景透明度阈值（0..1，默认 0.15，适配透明 PNG 抠图） */
  alphaThreshold?: number;
  /** 是否反相亮度（白底黑剪影/线稿/墨迹底稿设为 true，等效 samplingMode='white-bg-lineart'） */
  invertLuma?: boolean;
  /** 3D 雕塑浮雕体积厚度（世界坐标，默认 0.36） */
  depthScale?: number;
  /** 是否生成前后双壳体积曲面（默认 true，令 6-DOF 侧向环绕运镜呈现立体雕塑感而非薄纸片） */
  doubleSided?: boolean;
  /** 映射至 3D 世界的总高度（默认 1.68，自然匹配标准 6-DOF 摄影机取景框） */
  worldHeight?: number;
  /** 3D 垂直中心偏移（默认 0.06） */
  offsetY?: number;
  /** 满屏星尘焦外档位（默认 'stardust-only' 纯净细星点；可按需切 'galaxy' | 'gallery' | 'mist-veil' | 'clean'） */
  starfield?: FigureStarfieldStyle;
  /** 可选逐层独立倍率微调 */
  layers?: StarfieldLayerWeights;
  /** 100% 确定性种子 */
  seed?: number;
}

export interface ImageDraftInspection {
  points: FigureParticlePoint[];
  buffer: Float32Array;
  resolvedMode: Exclude<ImageDraftSamplingMode, 'auto'>;
  subjectCount: number;
  auraCount: number;
  starfieldCount: number;
  foregroundPixels: number;
  bounds: { minX: number; maxX: number; minY: number; maxY: number } | null;
}

export const STARFIELD_PRESET_WEIGHTS: Record<
  FigureStarfieldStyle,
  { river: number; stars: number; bokeh: number; aura: number }
> = {
  galaxy: { river: 1.0, stars: 1.0, bokeh: 1.0, aura: 1.0 },
  gallery: { river: 0.0, stars: 0.32, bokeh: 0.48, aura: 0.45 },
  'mist-veil': { river: 0.52, stars: 0.22, bokeh: 0.35, aura: 0.85 },
  'stardust-only': { river: 0.0, stars: 0.48, bokeh: 0.0, aura: 0.0 },
  clean: { river: 0.0, stars: 0.0, bokeh: 0.0, aura: 0.0 },
};

function resolveStarfieldWeights(
  style: FigureStarfieldStyle,
  layers?: StarfieldLayerWeights
): { river: number; stars: number; bokeh: number; aura: number } {
  const base = STARFIELD_PRESET_WEIGHTS[style] ?? STARFIELD_PRESET_WEIGHTS.galaxy;
  return {
    river: Math.max(0, layers?.river ?? base.river),
    stars: Math.max(0, layers?.stars ?? base.stars),
    bokeh: Math.max(0, layers?.bokeh ?? base.bokeh),
    aura: Math.max(0, layers?.aura ?? base.aura),
  };
}

/** 选 'holding-lantern' 姿态时建议配合传给 <ParticleSculptureCanvas pointLight={...} /> 的灯焰热源位置 */
export const SUGGESTED_LANTERN_LIGHT_POS: FigureVec3 = [0.275, -0.115, 0.08];

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smin(a: number, b: number, k: number): number {
  if (k <= 1e-6) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function sdCapsuleVar(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  r1: number,
  r2: number
): number {
  const pax = px - ax;
  const pay = py - ay;
  const paz = pz - az;
  const bax = bx - ax;
  const bay = by - ay;
  const baz = bz - az;
  const ba2 = bax * bax + bay * bay + baz * baz;
  const h = ba2 > 1e-8 ? Math.max(0, Math.min(1, (pax * bax + pay * bay + paz * baz) / ba2)) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h, paz - baz * h) - (r1 + (r2 - r1) * h);
}

function sdEllipsoid(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number
): number {
  const dx = px - cx;
  const dy = py - cy;
  const dz = pz - cz;
  const k0 = Math.hypot(dx / rx, dy / ry, dz / rz);
  if (k0 < 1e-5) return -Math.min(rx, ry, rz);
  const k1 = Math.hypot(dx / (rx * rx), dy / (ry * ry), dz / (rz * rz));
  return (k0 * (k0 - 1)) / Math.max(1e-6, k1);
}

function foldRelief(x: number, y: number, z: number): number {
  return (Math.sin(x * 28 + y * 18 + z * 14) * 0.6 + Math.cos(y * 32 - x * 20) * 0.4) * 0.0045;
}

function stoneRelief(x: number, y: number, z: number): number {
  const s1 = Math.sin(x * 13.5 + y * 9.2 + z * 7.8) * Math.cos(y * 11.4 - z * 10.6 + x * 5.2);
  const s2 = Math.sin(x * 27.0 - z * 23.0 + y * 15.0) * Math.cos(y * 24.0 + x * 19.0);
  return s1 * 0.65 + s2 * 0.35;
}

/** 独立脖颈 + 古典无五官抽象头颅（杜绝无颈陷头畸形） */
function evalNeckAndHead(
  x: number,
  y: number,
  z: number,
  neckBase: FigureVec3,
  headCenter: FigureVec3,
  yawRad: number,
  pitchRad: number,
  headwear: FigureHeadwear
): number {
  const neckTopY = headCenter[1] - 0.052;
  const neck = sdCapsuleVar(
    x,
    y,
    z,
    neckBase[0],
    neckBase[1],
    neckBase[2],
    headCenter[0],
    neckTopY,
    headCenter[2],
    0.044,
    0.036
  );

  const dx = x - headCenter[0];
  const dy = y - headCenter[1];
  const dz = z - headCenter[2];
  const cy = Math.cos(yawRad);
  const sy = Math.sin(yawRad);
  const hx = dx * cy - dz * sy;
  const hz1 = dx * sy + dz * cy;
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  const hy = dy * cp - hz1 * sp;
  const hz = dy * sp + hz1 * cp;

  const cranium = sdEllipsoid(hx, hy, hz, 0, 0.007, -0.002, 0.056, 0.070, 0.066);
  const jaw = sdEllipsoid(hx, hy, hz, 0, -0.038, 0.016, 0.041, 0.038, 0.047);
  let head = smin(cranium, jaw, 0.030);

  if (headwear === 'peaked-cap') {
    const crown = sdEllipsoid(hx, hy, hz, 0, 0.056, -0.006, 0.068, 0.035, 0.074);
    const visor = sdEllipsoid(hx, hy, hz, 0, 0.025, 0.064, 0.048, 0.011, 0.038);
    head = smin(smin(head, crown, 0.018), visor, 0.014);
  } else if (headwear === 'brim-hat') {
    const crown = sdEllipsoid(hx, hy, hz, 0, 0.062, 0, 0.062, 0.038, 0.064);
    const brim = sdEllipsoid(hx, hy, hz, 0, 0.034, 0.004, 0.105, 0.009, 0.108);
    head = smin(smin(head, crown, 0.016), brim, 0.014);
  }

  return smin(neck, head, 0.022);
}

function buildPoseSdf(pose: FigurePosePreset, headwear: FigureHeadwear): (x: number, y: number, z: number) => number {
  if (pose === 'seated-contemplation') {
    // 3/4 侧面静坐沉思姿态（屈膝向前 + 自然双臂垂落护膝）
    return (x, y, z) => {
      const upperTorso = sdCapsuleVar(x, y, z, -0.05, -0.02, 0.0, 0.015, 0.25, 0.02, 0.092, 0.102);
      const shoulders = sdCapsuleVar(x, y, z, 0.01, 0.25, -0.075, 0.02, 0.25, 0.085, 0.060, 0.060);
      const pelvis = sdEllipsoid(x, y, z, -0.06, -0.11, 0.0, 0.108, 0.095, 0.102);

      const thighF = sdCapsuleVar(x, y, z, -0.04, -0.12, 0.05, 0.18, -0.04, 0.09, 0.062, 0.050);
      const shinF = sdCapsuleVar(x, y, z, 0.18, -0.04, 0.09, 0.20, -0.34, 0.07, 0.045, 0.036);
      const thighB = sdCapsuleVar(x, y, z, -0.05, -0.12, -0.05, 0.15, -0.06, -0.04, 0.060, 0.048);
      const shinB = sdCapsuleVar(x, y, z, 0.15, -0.06, -0.04, 0.17, -0.34, -0.04, 0.043, 0.034);

      const armNear = smin(
        sdCapsuleVar(x, y, z, 0.01, 0.22, 0.088, 0.06, 0.04, 0.118, 0.045, 0.037),
        sdCapsuleVar(x, y, z, 0.06, 0.04, 0.118, 0.18, -0.01, 0.085, 0.035, 0.028),
        0.028
      );
      const armFar = smin(
        sdCapsuleVar(x, y, z, 0.01, 0.22, -0.078, 0.08, 0.04, -0.068, 0.043, 0.035),
        sdCapsuleVar(x, y, z, 0.08, 0.04, -0.068, 0.17, -0.02, -0.025, 0.033, 0.027),
        0.026
      );

      let d = smin(smin(upperTorso, shoulders, 0.050), pelvis, 0.055);
      d = smin(d, smin(thighF, shinF, 0.032), 0.040);
      d = smin(d, smin(thighB, shinB, 0.030), 0.038);
      d = smin(d, smin(armNear, armFar, 0.038), 0.036);
      d = smin(d, evalNeckAndHead(x, y, z, [0.015, 0.275, 0.015], [0.046, 0.435, 0.020], 1.15, 0.05, headwear), 0.035);
      return d + foldRelief(x, y, z) * (y < 0.30 ? 0.72 : 0.0);
    };
  }

  if (pose === 'reaching-monument') {
    // 昂扬双臂向上托举姿态（7.8 头身 V 字比例，零断臂）
    return (x, y, z) => {
      const upperBack = sdCapsuleVar(x, y, z, -0.108, 0.456, 0.004, 0.116, 0.464, 0.012, 0.062, 0.062);
      const chest = sdEllipsoid(x, y, z, 0.004, 0.372, 0.008, 0.118, 0.138, 0.076);
      const waist = sdEllipsoid(x, y, z, 0.005, 0.225, 0.008, 0.086, 0.098, 0.066);
      const skirt = sdCapsuleVar(x, y, z, 0.004, 0.195, 0.006, 0.008, 0.065, 0.012, 0.090, 0.112);
      let d = smin(smin(chest, upperBack, 0.055), smin(waist, skirt, 0.032), 0.052);

      const armL = smin(
        sdCapsuleVar(x, y, z, -0.125, 0.474, 0.008, -0.214, 0.658, 0.024, 0.048, 0.040),
        sdCapsuleVar(x, y, z, -0.214, 0.658, 0.024, -0.148, 0.858, 0.032, 0.038, 0.028),
        0.032
      );
      const armR = smin(
        sdCapsuleVar(x, y, z, 0.136, 0.484, 0.016, 0.226, 0.672, 0.034, 0.048, 0.040),
        sdCapsuleVar(x, y, z, 0.226, 0.672, 0.034, 0.162, 0.870, 0.036, 0.038, 0.028),
        0.032
      );
      const legL = smin(
        sdCapsuleVar(x, y, z, -0.062, 0.068, 0.004, -0.116, -0.182, 0.022, 0.058, 0.045),
        sdCapsuleVar(x, y, z, -0.116, -0.182, 0.022, -0.156, -0.435, 0.016, 0.040, 0.030),
        0.028
      );
      const legR = smin(
        sdCapsuleVar(x, y, z, 0.072, 0.076, 0.016, 0.238, 0.002, 0.068, 0.060, 0.046),
        sdCapsuleVar(x, y, z, 0.238, 0.002, 0.068, 0.228, -0.235, 0.050, 0.041, 0.031),
        0.028
      );
      d = smin(d, smin(armL, armR, 0.048), 0.042);
      d = smin(d, legL, 0.018);
      d = smin(d, legR, 0.018);
      d = smin(d, evalNeckAndHead(x, y, z, [0.008, 0.478, 0.004], [0.014, 0.635, 0.018], 0.24, -0.14, headwear), 0.034);
      // 托举意象石/晶石体块
      const crownObj = sdEllipsoid(x, y, z, 0.01, 0.94, 0.03, 0.185, 0.125, 0.145) + stoneRelief(x * 1.4, y * 1.6, z * 1.4) * 0.022;
      d = smin(d, crownObj, 0.024);
      return d + foldRelief(x, y, z) * (y < 0.50 ? 0.85 : 0.0);
    };
  }

  // 'standing-gaze' / 'striding-forward' / 'holding-lantern' 共用干练 V 字立姿主躯干 + 按姿态变化手足
  return (x, y, z) => {
    const isStriding = pose === 'striding-forward';
    const isLantern = pose === 'holding-lantern';

    const upperBack = sdCapsuleVar(x, y, z, -0.118, 0.40, 0.0, 0.122, 0.405, 0.005, 0.064, 0.064);
    const chest = sdEllipsoid(x, y, z, 0.0, 0.31, 0.0, 0.122, 0.142, 0.076);
    const waist = sdEllipsoid(x, y, z, 0.0, 0.155, 0.0, 0.088, 0.102, 0.066);
    const skirt = sdCapsuleVar(x, y, z, 0.0, 0.12, 0.0, 0.006, -0.055, 0.0, 0.090, 0.116);
    let d = smin(smin(upperBack, chest, 0.054), smin(waist, skirt, 0.030), 0.054);

    // 腿部（行走迈步 vs 稳健凝立）
    const legL = smin(
      sdCapsuleVar(x, y, z, -0.062, -0.04, 0.0, isStriding ? -0.11 : -0.082, -0.34, isStriding ? -0.06 : 0.01, 0.058, 0.046),
      sdCapsuleVar(
        x,
        y,
        z,
        isStriding ? -0.11 : -0.082,
        -0.34,
        isStriding ? -0.06 : 0.01,
        isStriding ? -0.145 : -0.095,
        -0.66,
        isStriding ? -0.12 : 0.0,
        0.043,
        0.034
      ),
      0.028
    );
    const legR = smin(
      sdCapsuleVar(x, y, z, 0.064, -0.04, 0.0, isStriding ? 0.13 : 0.086, -0.34, isStriding ? 0.09 : 0.015, 0.058, 0.046),
      sdCapsuleVar(
        x,
        y,
        z,
        isStriding ? 0.13 : 0.086,
        -0.34,
        isStriding ? 0.09 : 0.015,
        isStriding ? 0.165 : 0.102,
        -0.66,
        isStriding ? 0.15 : 0.01,
        0.043,
        0.034
      ),
      0.028
    );
    d = smin(d, legL, 0.022);
    d = smin(d, legR, 0.022);

    // 双臂与身侧保持清晰负空间（绝不粘连成花瓶）
    const armL = smin(
      sdCapsuleVar(x, y, z, -0.140, 0.405, 0.0, -0.186, 0.175, isStriding ? 0.05 : 0.015, 0.046, 0.036),
      sdCapsuleVar(x, y, z, -0.186, 0.175, isStriding ? 0.05 : 0.015, -0.175, -0.035, isStriding ? 0.10 : 0.035, 0.035, 0.027),
      0.028
    );
    const rightHandX = isLantern ? 0.258 : isStriding ? 0.185 : 0.178;
    const rightHandY = isLantern ? 0.052 : isStriding ? 0.01 : -0.035;
    const rightHandZ = isLantern ? 0.072 : isStriding ? -0.07 : 0.032;
    const armR = smin(
      sdCapsuleVar(x, y, z, 0.144, 0.408, 0.005, isLantern ? 0.212 : 0.188, 0.215, isLantern ? 0.032 : 0.0, 0.046, 0.036),
      sdCapsuleVar(
        x,
        y,
        z,
        isLantern ? 0.212 : 0.188,
        0.215,
        isLantern ? 0.032 : 0.0,
        rightHandX,
        rightHandY,
        rightHandZ,
        0.034,
        0.024
      ),
      0.026
    );
    d = smin(d, armL, 0.036);
    d = smin(d, armR, 0.036);

    d = smin(
      d,
      evalNeckAndHead(x, y, z, [0.0, 0.43, 0.0], [0.012, 0.598, 0.01], isLantern ? 0.42 : 0.22, -0.10, headwear),
      0.034
    );
    return d + foldRelief(x, y, z) * (y < 0.44 ? 0.82 : 0.0);
  };
}

function buildPedestalSdf(pedestal: FigurePedestal): ((x: number, y: number, z: number) => number) | null {
  if (pedestal === 'none') return null;
  if (pedestal === 'mist-disc') {
    return (x, y, z) => sdEllipsoid(x, y, z, 0.0, -0.70, 0.0, 0.46, 0.14, 0.36) + stoneRelief(x * 1.2, y * 1.4, z * 1.2) * 0.016;
  }
  // 45° 斜向花岗岩山岩基座
  return (x, y, z) => {
    const ridgeMain = sdCapsuleVar(x, y, z, -0.38, -1.02, 0.01, 0.30, -0.36, 0.04, 0.28, 0.15);
    const peakR = sdEllipsoid(x, y, z, 0.28, -0.38, 0.05, 0.18, 0.14, 0.16);
    const baseBody = sdEllipsoid(x, y, z, -0.04, -0.94, 0.0, 0.46, 0.34, 0.28);
    let d = smin(smin(ridgeMain, peakR, 0.075), baseBody, 0.10);
    const strata = Math.sin((x * 1.15 - y * 1.25) * 16.0) * 0.014;
    return d + strata + stoneRelief(x * 0.85, y * 0.85, z * 0.95) * 0.028;
  };
}

function sampleImplicitSurface(
  sdf: (x: number, y: number, z: number) => number,
  bounds: { min: FigureVec3; max: FigureVec3 },
  count: number,
  rand: () => number,
  options: { baseSize: number; thickness: number; jitter: number; kindFn: (x: number, y: number, z: number, ao: number) => 0 | 1 | 2; softBase: number }
): FigureParticlePoint[] {
  const pts: FigureParticlePoint[] = [];
  const dx = bounds.max[0] - bounds.min[0];
  const dy = bounds.max[1] - bounds.min[1];
  const dz = bounds.max[2] - bounds.min[2];
  const eps = 0.0055;
  const maxAttempts = Math.max(count * 26, 4000);

  for (let a = 0; a < maxAttempts && pts.length < count; a++) {
    let x = bounds.min[0] + rand() * dx;
    let y = bounds.min[1] + rand() * dy;
    let z = bounds.min[2] + rand() * dz;

    let d = sdf(x, y, z);
    if (Math.abs(d) > options.thickness) continue;

    let nx = 0;
    let ny = 1;
    let nz = 0;
    for (let s = 0; s < 2; s++) {
      const gx = sdf(x + eps, y, z) - sdf(x - eps, y, z);
      const gy = sdf(x, y + eps, z) - sdf(x, y - eps, z);
      const gz = sdf(x, y, z + eps) - sdf(x, y, z - eps);
      const gLen = Math.hypot(gx, gy, gz) || 1;
      nx = gx / gLen;
      ny = gy / gLen;
      nz = gz / gLen;
      x -= nx * d;
      y -= ny * d;
      z -= nz * d;
      d = sdf(x, y, z);
    }
    if (Math.abs(d) > options.thickness * 0.65) continue;

    const probe = 0.055;
    const dOut = sdf(x + nx * probe, y + ny * probe, z + nz * probe);
    const ao = Math.max(0.20, Math.min(1.0, 0.28 + (dOut / probe) * 0.72));
    const pSeed = rand();

    pts.push({
      x: x + (rand() - 0.5) * options.jitter,
      y: y + (rand() - 0.5) * options.jitter,
      z: z + (rand() - 0.5) * options.jitter,
      size: options.baseSize * (0.76 + rand() * 0.52),
      kind: options.kindFn(x, y, z, ao),
      ao,
      seed: pSeed,
      soft: rand() > 0.90 ? 0.52 : options.softBase,
    });
  }
  return pts;
}

/** 独立防肿拳头垂挂提灯结构（细弧提梁 + 暗色灯框 + 中央紧致暖焰） */
function appendHangingLanternPoints(out: FigureParticlePoint[], rand: () => number): void {
  const hx = 0.258;
  const hy = 0.048;
  const hz = 0.072;
  const cx = hx + 0.017;
  const topY = hy - 0.075;
  const botY = hy - 0.215;

  // 细弧提梁
  for (let i = 0; i < 140; i++) {
    const t = i / 139;
    const ang = t * Math.PI;
    out.push({
      x: hx + 0.017 * t + (rand() - 0.5) * 0.003,
      y: hy - 0.015 - Math.sin(ang) * 0.055 - t * 0.06,
      z: hz + (rand() - 0.5) * 0.004,
      size: 1.85,
      kind: 0,
      ao: 0.78,
      seed: rand(),
      soft: 0.16,
    });
  }
  // 灯顶盖与灯底座支架
  for (let i = 0; i < 240; i++) {
    const a = rand() * Math.PI * 2;
    const isTop = i < 110;
    const rr = (isTop ? 0.032 : 0.028) * Math.sqrt(rand());
    out.push({
      x: cx + Math.cos(a) * rr,
      y: (isTop ? topY : botY) + (rand() - 0.5) * 0.01,
      z: hz + Math.sin(a) * rr,
      size: 1.9,
      kind: 0,
      ao: isTop ? 0.85 : 0.55,
      seed: rand(),
      soft: 0.18,
    });
  }
  // 紧致内焰核心（半径控制在 0.018 严防变肿拳头）
  for (let i = 0; i < 320; i++) {
    const a = rand() * Math.PI * 2;
    const rr = Math.pow(rand(), 0.7) * 0.018;
    const yy = botY + 0.025 + rand() * (topY - botY - 0.04);
    out.push({
      x: cx + Math.cos(a) * rr,
      y: yy,
      z: hz + Math.sin(a) * rr,
      size: 2.3 + rand() * 1.4,
      kind: 2,
      ao: 1.0,
      seed: rand(),
      soft: 0.34,
    });
  }
}

function packFigurePoints(pts: readonly FigureParticlePoint[]): Float32Array {
  const out = new Float32Array(pts.length * 8);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const o = i * 8;
    out[o] = p.x;
    out[o + 1] = p.y;
    out[o + 2] = p.z;
    out[o + 3] = p.size;
    out[o + 4] = p.kind;
    out[o + 5] = p.ao;
    out[o + 6] = p.seed;
    out[o + 7] = p.soft;
  }
  return out;
}

/**
 * 独立生成「满屏微米星尘 / 可选 50mm f/1.2 光学焦外光斑」3D 点云数组（默认启用 `'stardust-only'` 纯净细星点零大圆斑，内置中心人脸/主标题避让）：
 * - 'stardust-only'（默认推荐）：纯净微米星屑（48% 满屏闪烁星尘，零大圆焦外光斑）
 * - 'galaxy'       （可选变体）：6,200 颗 3 层斜向横贯星河光带（soft=0.68）+ 3,200 颗满屏 3D 悬浮闪烁星光珍珠（soft=0.64）+ 480 颗前后景分层 50mm f/1.2 大圆焦外光斑（soft=0.94）
 * - 'gallery'      ：展馆轻焦外（关斜向星河，保留 32% 闪烁微尘与 48% 温润焦外圆斑）
 * - 'mist-veil'    ：东方烟岚（保留 52% 轻柔星河薄纱，压低硬星点至 22% 与光斑至 35%）
 * - 'clean'        ：返回空数组（除非通过 layers 显式开启某层）
 */
export function generateStarfieldBokehPoints(options: StarfieldBokehOptions = {}): FigureParticlePoint[] {
  const {
    style = 'stardust-only',
    layers,
    density = 1.0,
    spanX = 3.35,
    spanY = 1.95,
    protectCenter = true,
    seed = 20260719,
  } = options;

  const w = resolveStarfieldWeights(style, layers);
  const rand = mulberry32(seed);
  const dScale = Math.max(0.05, density);
  const riverCount = Math.round(6200 * dScale * w.river);
  const starCount = Math.round(3200 * dScale * w.stars);
  const bokehCount = Math.round(480 * dScale * w.bokeh);

  const pts: FigureParticlePoint[] = [];

  // 1. 横贯 16:9 / 9:16 全屏的 3 层斜向柔散星河光带（soft = 0.68）
  for (let i = 0; i < riverCount; i++) {
    const band = i % 3;
    const rx = (rand() - 0.5) * spanX * 2.04;
    const baseY = band === 0 ? -0.46 : band === 1 ? 0.14 : 0.68;
    const baseZ = band === 0 ? -1.25 : band === 1 ? -0.35 : 0.55;
    const gSpread = ((rand() + rand() + rand()) / 3.0 - 0.5) * 1.05;
    const ry = baseY + Math.sin(rx * 0.95 + band * 2.1) * 0.24 + rx * 0.10 + gSpread;
    const rz = baseZ + (rand() - 0.5) * 0.78;
    pts.push({
      x: rx,
      y: ry,
      z: rz,
      size: 1.25 + Math.pow(rand(), 1.8) * 2.25,
      kind: rand() > 0.94 ? 2 : 1,
      ao: 0.72 + rand() * 0.28,
      seed: rand(),
      soft: 0.68,
    });
  }

  // 2. 铺满全屏的 3D 闪烁星光珍珠（soft = 0.64，自动避开主体面部/胸口核心区）
  for (let i = 0; i < starCount; i++) {
    let mx = (rand() - 0.5) * spanX * 1.92;
    const my = (rand() - 0.5) * spanY * 1.92;
    const mz = (rand() - 0.5) * 4.2;
    if (protectCenter && Math.hypot(mx, mz) < 0.44 && my > -0.10 && my < 1.15) {
      mx += mx >= 0 ? 0.46 : -0.46;
    }
    pts.push({
      x: mx,
      y: my,
      z: mz,
      size: 1.65 + Math.pow(rand(), 1.7) * 4.2,
      kind: rand() > 0.92 ? 2 : 1,
      ao: 0.76 + rand() * 0.24,
      seed: rand(),
      soft: 0.64,
    });
  }

  // 3. 前景/背景双景深 50mm f/1.2 电影大光圈光学焦外圆斑（soft = 0.94）
  for (let i = 0; i < bokehCount; i++) {
    const isForeground = rand() < 0.38;
    let bx = (rand() - 0.5) * spanX * 1.94;
    const by = (rand() - 0.5) * spanY * 1.88;
    const bz = isForeground ? 0.95 + rand() * 1.35 : -2.50 + rand() * 1.85;
    if (protectCenter && isForeground && Math.abs(bx) < 0.58 && by > -0.25 && by < 1.18) {
      bx += bx >= 0 ? 0.62 : -0.62;
    }
    const bSz = isForeground ? 12.0 + Math.pow(rand(), 1.2) * 24.0 : 8.5 + Math.pow(rand(), 1.2) * 18.0;
    pts.push({
      x: bx,
      y: by,
      z: bz,
      size: bSz,
      kind: rand() > 0.91 ? 2 : 1,
      ao: 0.80 + rand() * 0.20,
      seed: rand(),
      soft: 0.94,
    });
  }

  return pts;
}

/**
 * 一键构建独立的「满屏星尘焦外感」8-float 交错缓冲，可直接传给 `<ParticleSculptureCanvas data={...} />`。
 */
export function buildStarfieldBokehBuffer(options: StarfieldBokehOptions = {}): Float32Array {
  return packFigurePoints(generateStarfieldBokehPoints(options));
}

function appendContourAura(
  all: FigureParticlePoint[],
  coreLen: number,
  auraBudget: number,
  rand: () => number
): void {
  if (auraBudget <= 0 || coreLen <= 0) return;
  for (let i = 0; i < auraBudget; i++) {
    const src = all[Math.floor(rand() * coreLen)];
    const spread = 0.05 + Math.pow(rand(), 1.35) * 0.46;
    const theta = rand() * Math.PI * 2;
    all.push({
      x: src.x + Math.cos(theta) * spread * 1.15 + spread * 0.22,
      y: src.y + (rand() - 0.35) * spread * 0.72,
      z: src.z + Math.sin(theta) * spread * 0.85,
      size: 1.2 + rand() * 2.0,
      kind: rand() > 0.92 ? 2 : 1,
      ao: Math.min(1, src.ao + 0.18),
      seed: rand(),
      soft: 0.54,
    });
  }
}

/**
 * 【可选兼容 · 可检视诊断】仅当用户主动供图时，将参考底稿（透明 PNG 抠图含黑色剪影、黑底亮部雕塑照、白底线稿/墨迹）
 * 转为具备 3D 浮雕体积感的写意光点点云，并返回模式诊断、主体/星尘分项计数与归一化边界。
 */
export function inspectImageDraftPointCloud(options: ImageDraftPointCloudOptions): ImageDraftInspection {
  const {
    width,
    height,
    rgba,
    count = 28000,
    fidelity = 'balanced',
    samplingMode = 'auto',
    lumaThreshold = 0.12,
    alphaThreshold = 0.15,
    invertLuma = false,
    depthScale = 0.36,
    doubleSided = true,
    worldHeight = 1.68,
    offsetY = 0.06,
    starfield = 'stardust-only',
    layers,
    seed = 20260731,
  } = options;

  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 1 ||
    height <= 1 ||
    !rgba ||
    rgba.length < width * height * 4
  ) {
    throw new RangeError(
      `Invalid image draft buffer: expected at least ${Math.max(0, width * height * 4)} bytes for ${width}x${height} RGBA`
    );
  }

  const totalPx = width * height;
  let resolvedMode: Exclude<ImageDraftSamplingMode, 'auto'>;
  if (samplingMode !== 'auto') {
    resolvedMode = samplingMode;
  } else if (invertLuma) {
    resolvedMode = 'white-bg-lineart';
  } else {
    let transparentCount = 0;
    for (let idx = 0; idx < totalPx; idx++) {
      const a = rgba[idx * 4 + 3] / 255;
      if (a < alphaThreshold) transparentCount++;
    }
    const transparentRatio = transparentCount / totalPx;
    resolvedMode = transparentRatio >= 0.05 ? 'alpha-cutout' : 'dark-bg-bright';
  }

  const fid = FIGURE_FIDELITY_PRESETS[fidelity] ?? FIGURE_FIDELITY_PRESETS.balanced;
  const effectiveCount = Math.max(0, Math.round(count * fid.countMul));
  const w = resolveStarfieldWeights(starfield, layers);
  const rand = mulberry32(seed);
  const all: FigureParticlePoint[] = [];

  const mask = new Float32Array(totalPx);
  const lumaArr = new Float32Array(totalPx);

  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  const activeIndices: number[] = [];

  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const idx = py * width + px;
      const o = idx * 4;
      const a = rgba[o + 3] / 255;
      if (a < alphaThreshold) continue;
      const rawLuma = (0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2]) / 255;
      let val: number;
      let weight: number;
      if (resolvedMode === 'alpha-cutout') {
        val = invertLuma ? 1 - rawLuma : rawLuma;
        const shapedVal = Math.pow(Math.max(0.08, val), fid.lumaPower);
        // 透明抠图模式下即使纯黑剪影 (rawLuma=0) 亦稳健保留完整轮廓权重
        weight = a * (0.55 + 0.45 * shapedVal);
      } else {
        val = resolvedMode === 'white-bg-lineart' || invertLuma ? 1 - rawLuma : rawLuma;
        if (val < lumaThreshold) continue;
        const shapedVal = Math.pow(Math.max(0.001, val), fid.lumaPower);
        weight = a * (0.24 + 0.76 * shapedVal);
      }
      mask[idx] = weight;
      lumaArr[idx] = val;
      activeIndices.push(idx);
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }

  let subjectCount = 0;
  let auraCount = 0;
  let bounds: ImageDraftInspection['bounds'] = null;

  if (activeIndices.length > 0 && effectiveCount > 0) {
    const boxW = Math.max(1, maxX - minX + 1);
    const boxH = Math.max(1, maxY - minY + 1);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const scale = worldHeight / boxH;

    bounds = {
      minX: (minX - cx) * scale,
      maxX: (maxX - cx) * scale,
      minY: -(maxY - cy) * scale + offsetY,
      maxY: -(minY - cy) * scale + offsetY,
    };

    // 构建前缀和表以实现 O(log N) 确定性亮度加权采样
    const cdf = new Float64Array(activeIndices.length);
    let sum = 0;
    for (let i = 0; i < activeIndices.length; i++) {
      sum += mask[activeIndices[i]];
      cdf[i] = sum;
    }

    const pickIndex = (u: number): number => {
      const target = u * sum;
      let lo = 0;
      let hi = activeIndices.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cdf[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      return activeIndices[lo];
    };

    const xyJitterPx = 0.5 * Math.min(2.2, fid.jitterMul);
    const mistProb = Math.max(0.02, Math.min(0.28, 0.09 * fid.auraMul));
    for (let i = 0; i < effectiveCount; i++) {
      const idx = pickIndex(rand());
      const px = idx % width;
      const py = (idx - px) / width;

      const l0 = lumaArr[idx];
      const lL = px > 0 ? lumaArr[idx - 1] : 0;
      const lR = px + 1 < width ? lumaArr[idx + 1] : 0;
      const lU = py > 0 ? lumaArr[idx - width] : 0;
      const lD = py + 1 < height ? lumaArr[idx + width] : 0;
      const neighborAvg = (lL + lR + lU + lD) * 0.25;
      const aL = px > 0 ? rgba[(idx - 1) * 4 + 3] / 255 : 0;
      const aR = px + 1 < width ? rgba[(idx + 1) * 4 + 3] / 255 : 0;
      const aU = py > 0 ? rgba[(idx - width) * 4 + 3] / 255 : 0;
      const aD = py + 1 < height ? rgba[(idx + width) * 4 + 3] / 255 : 0;
      const edgeGrad = Math.min(
        1,
        Math.max(Math.hypot(lR - lL, lD - lU), Math.hypot(aR - aL, aD - aU)) * 1.8
      );

      const normX = (px - cx) / Math.max(1, boxW * 0.5);
      const normY = (py - cy) / Math.max(1, boxH * 0.5);
      const radial = Math.max(0, 1 - (normX * normX * 0.55 + normY * normY * 0.28));
      const baseDepthMul = resolvedMode === 'alpha-cutout' ? 0.52 + 0.48 * l0 : 0.45 + 0.55 * l0;
      const relief = Math.sqrt(Math.max(0.04, radial * 0.55 + neighborAvg * 0.45)) * baseDepthMul;

      const sideSign = doubleSided ? (rand() < 0.5 ? 1 : -1) : 1;
      const shellJitter = (rand() - 0.5) * depthScale * 0.16 * fid.jitterMul;
      const wx = (px + (rand() - 0.5) * 2 * xyJitterPx - cx) * scale;
      const wy = -(py + (rand() - 0.5) * 2 * xyJitterPx - cy) * scale + offsetY;
      const wz = sideSign * relief * depthScale * 0.5 + shellJitter;

      const ao =
        resolvedMode === 'alpha-cutout'
          ? Math.max(0.28, Math.min(1.0, 0.34 + 0.48 * l0 + 0.22 * edgeGrad))
          : Math.max(0.24, Math.min(1.0, 0.3 + 0.56 * l0 + 0.18 * edgeGrad));
      const kind: 0 | 1 | 2 = l0 > 0.78 && edgeGrad > 0.25 ? 2 : l0 > 0.56 || (resolvedMode === 'alpha-cutout' && edgeGrad > 0.45) ? 1 : 0;

      all.push({
        x: wx,
        y: wy,
        z: wz,
        size: (1.55 + l0 * 1.15 + edgeGrad * 0.45) * (0.85 + rand() * 0.35) * fid.sizeMul,
        kind,
        ao,
        seed: rand(),
        soft: rand() < mistProb ? 0.52 : 0.14,
      });
    }

    subjectCount = all.length;
    const auraBudget = Math.round(count * 0.24 * w.aura * fid.auraMul);
    appendContourAura(all, subjectCount, auraBudget, rand);
    auraCount = all.length - subjectCount;
  }

  let starfieldCount = 0;
  if (w.river > 0 || w.stars > 0 || w.bokeh > 0) {
    const starPts = generateStarfieldBokehPoints({
      style: starfield,
      layers: w,
      density: Math.max(0.08, count / 26000),
      protectCenter: true,
      seed: (seed ^ 0x4d7a1f09) >>> 0,
    });
    starfieldCount = starPts.length;
    for (let i = 0; i < starPts.length; i++) all.push(starPts[i]);
  }

  return {
    points: all,
    buffer: packFigurePoints(all),
    resolvedMode,
    subjectCount,
    auraCount,
    starfieldCount,
    foregroundPixels: activeIndices.length,
    bounds,
  };
}

/**
 * 【可选兼容接口】当用户主动提供参考底稿时，将其转为具备 3D 浮雕体积感的写意光点点云（偏航运镜请控制在 ≤ ±8° 内）。
 */
export function buildPointCloudFromImageData(options: ImageDraftPointCloudOptions): FigureParticlePoint[] {
  return inspectImageDraftPointCloud(options).points;
}

/**
 * 一键将参考底稿 RGBA 像素转为可直接喂给 `<ParticleSculptureCanvas data={...} />` 的 8-float 缓冲。
 */
export function buildPointCloudBufferFromImageData(options: ImageDraftPointCloudOptions): Float32Array {
  return inspectImageDraftPointCloud(options).buffer;
}

/**
 * 生成写意光点人物（默认自带 `'stardust-only'` 纯净微米细星点零大圆斑，支持按镜头切换 `'galaxy'` 等焦外档位或逐层调密）的对象点云数组。
 */
export function buildPointCloudFigurePoints(options: PointCloudFigureOptions = {}): FigureParticlePoint[] {
  const {
    pose = 'standing-gaze',
    count = 26000,
    headwear = 'none',
    pedestal = 'mist-disc',
    ambientStars = true,
    fidelity = 'balanced',
    starfield,
    layers,
    seed = 20260701,
  } = options;

  const fid = FIGURE_FIDELITY_PRESETS[fidelity] ?? FIGURE_FIDELITY_PRESETS.balanced;
  const effectiveStarfield: FigureStarfieldStyle = starfield ?? (ambientStars ? 'stardust-only' : 'clean');
  const w = resolveStarfieldWeights(effectiveStarfield, layers);
  const rand = mulberry32(seed);
  const figureBudget = Math.round(count * (pedestal === 'none' ? 0.90 : 0.80) * fid.countMul);
  const pedestalBudget = pedestal === 'none' ? 0 : Math.round(count * 0.14 * fid.countMul);
  const auraBudget = Math.round(count * 0.24 * w.aura * fid.auraMul);

  const figureSdf = buildPoseSdf(pose, headwear);
  // maxY 严格留出 +0.16 顶部富余，杜绝头顶/帽顶平切
  const figureBounds: { min: FigureVec3; max: FigureVec3 } =
    pose === 'reaching-monument'
      ? { min: [-0.42, -0.58, -0.32], max: [0.42, 1.24, 0.32] }
      : pose === 'seated-contemplation'
        ? { min: [-0.36, -0.48, -0.30], max: [0.38, 0.72, 0.30] }
        : { min: [-0.40, -0.78, -0.30], max: [0.42, 0.88, 0.30] };

  const all = sampleImplicitSurface(figureSdf, figureBounds, figureBudget, rand, {
    baseSize: 2.35 * fid.sizeMul,
    thickness: 0.046 * fid.thicknessMul,
    jitter: 0.009 * fid.jitterMul,
    softBase: 0.14,
    kindFn: (_x, y, _z, ao) => (y > 0.36 && ao > 0.72 ? 1 : ao > 0.82 ? 1 : 0),
  });

  if (pose === 'holding-lantern') {
    appendHangingLanternPoints(all, rand);
  }

  const pedSdf = buildPedestalSdf(pedestal);
  if (pedSdf && pedestalBudget > 0) {
    const pedPts = sampleImplicitSurface(
      pedSdf,
      { min: [-0.62, -1.25, -0.45], max: [0.58, -0.18, 0.45] },
      pedestalBudget,
      rand,
      {
        baseSize: 2.2 * fid.sizeMul,
        thickness: 0.055 * fid.thicknessMul,
        jitter: 0.015 * fid.jitterMul,
        softBase: 0.26,
        kindFn: () => 0,
      }
    );
    for (let i = 0; i < pedPts.length; i++) all.push(pedPts[i]);
  }

  // 雕塑边缘散逸光尘（soft = 0.54）：令人物与底座轮廓自然化入丁达尔光束
  appendContourAura(all, all.length, auraBudget, rand);

  // 满屏 3D 星河光带 + 闪烁星光珍珠 + 50mm f/1.2 光学焦外圆斑（按档位或 layers 逐层权重按需生成）
  if (w.river > 0 || w.stars > 0 || w.bokeh > 0) {
    const starPts = generateStarfieldBokehPoints({
      style: effectiveStarfield,
      layers: w,
      density: Math.max(0.08, count / 26000),
      protectCenter: true,
      seed: (seed ^ 0x51a7f1ed) >>> 0,
    });
    for (let i = 0; i < starPts.length; i++) all.push(starPts[i]);
  }

  return all;
}

/**
 * 一键构建可直接传入 `<ParticleSculptureCanvas data={...} />` 的 8-float 交错点云缓冲。
 */
export function buildPointCloudFigureBuffer(options: PointCloudFigureOptions = {}): Float32Array {
  return packFigurePoints(buildPointCloudFigurePoints(options));
}

export type FigurePartId =
  | 'head'
  | 'torso'
  | 'left-arm'
  | 'right-arm'
  | 'lower'
  | 'prop'
  | 'pedestal'
  | 'aura'
  | 'starfield';

export interface FigurePerformancePose {
  /** 转头偏航角（弧度，正值向右转，建议 [-0.55, 0.55]） */
  headYaw?: number;
  /** 点头/仰头俯仰角（弧度，正值微微仰望，建议 [-0.35, 0.35]） */
  headPitch?: number;
  /** 右臂抬起角（弧度，正值沿前上方抬手/高举提灯，建议 [-0.3, 1.35]） */
  rightArmRaise?: number;
  /** 左臂微抬角（弧度，建议 [-0.3, 1.1]） */
  leftArmRaise?: number;
  /** 手持垂挂提灯自然物理摆角（弧度，建议 [-0.35, 0.35]） */
  lanternSwing?: number;
  /** 上身微倾角（弧度，建议 [-0.25, 0.25]） */
  torsoLean?: number;
}

function clamp01Fig(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function rotateAroundPivotXZ(
  p: readonly [number, number, number],
  pivot: readonly [number, number, number],
  yaw: number,
  pitch: number
): [number, number, number] {
  const dx = p[0] - pivot[0];
  const dy = p[1] - pivot[1];
  const dz = p[2] - pivot[2];
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const rx = dx * cy + dz * sy;
  const rz1 = -dx * sy + dz * cy;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const ry = dy * cp - rz1 * sp;
  const rz = dy * sp + rz1 * cp;
  return [pivot[0] + rx, pivot[1] + ry, pivot[2] + rz];
}

function classifyPointPart(p: FigureParticlePoint): FigurePartId {
  if (p.soft >= 0.60) return 'starfield';
  if (p.soft >= 0.45) return 'aura';
  if (p.y < -0.66 || (p.y < -0.35 && Math.abs(p.x) > 0.24)) return 'pedestal';
  if (p.x >= 0.22 && p.y <= 0.08 && p.y >= -0.26 && p.z >= 0.04) return 'prop';
  if (p.y >= 0.44) return 'head';
  if (p.x >= 0.13 && p.y > -0.10 && p.y < 0.49) return 'right-arm';
  if (p.x <= -0.13 && p.y > -0.10 && p.y < 0.49) return 'left-arm';
  if (p.y >= 0.02 && p.y < 0.45) return 'torso';
  return 'lower';
}

const RIGHT_SHOULDER_PIVOT: readonly [number, number, number] = [0.144, 0.408, 0.005];
const LEFT_SHOULDER_PIVOT: readonly [number, number, number] = [-0.140, 0.405, 0.0];
const BASE_RIGHT_HAND: readonly [number, number, number] = [0.258, 0.048, 0.072];
const HEAD_NECK_PIVOT: readonly [number, number, number] = [0.0, 0.43, 0.0];
const WAIST_PIVOT: readonly [number, number, number] = [0.0, -0.04, 0.0];

/**
 * 计算镜头内动作表演后提灯灯焰点光源的精准 3D 世界坐标（可直接传给 ParticleSculptureCanvas / TerrainSandboxCanvas pointLight）
 */
export function resolvePerformedLanternLightPos(pose: FigurePerformancePose = {}): [number, number, number] {
  const rArm = pose.rightArmRaise ?? 0;
  const swing = pose.lanternSwing ?? 0;
  const lean = pose.torsoLean ?? 0;
  let handPos: [number, number, number] = [...BASE_RIGHT_HAND];
  if (Math.abs(rArm) > 1e-4) {
    // 抬手时沿前上弧线旋转并略向内自然收肘
    handPos = rotateAroundPivotXZ(handPos, RIGHT_SHOULDER_PIVOT, -rArm * 0.18, -rArm);
  }
  const hangX = 0.017 + Math.sin(swing) * 0.15;
  const hangY = -0.163 * Math.cos(swing * 0.5);
  const hangZ = 0.008;
  let flame: [number, number, number] = [handPos[0] + hangX, handPos[1] + hangY, handPos[2] + hangZ];
  if (Math.abs(lean) > 1e-4) {
    flame = rotateAroundPivotXZ(flame, WAIST_PIVOT, 0, lean * 0.7);
  }
  return flame;
}

/**
 * 保持每颗粒子索引与 seed 100% 恒定的镜头内自然表演蒙皮（转头、点头、抬臂举灯、提灯垂摆与上身微倾），
 * 采用关节平滑权重过渡防止肩/颈撕裂，绝不退化为僵硬骨骼木偶或产生并发闪帧。
 */
export function applyFigurePerformance(
  basePoints: readonly FigureParticlePoint[],
  pose: FigurePerformancePose
): FigureParticlePoint[] {
  const headYaw = pose.headYaw ?? 0;
  const headPitch = pose.headPitch ?? 0;
  const rightArmRaise = pose.rightArmRaise ?? 0;
  const leftArmRaise = pose.leftArmRaise ?? 0;
  const lanternSwing = pose.lanternSwing ?? 0;
  const torsoLean = pose.torsoLean ?? 0;

  let movedRightHand: [number, number, number] = [...BASE_RIGHT_HAND];
  if (Math.abs(rightArmRaise) > 1e-4) {
    movedRightHand = rotateAroundPivotXZ(movedRightHand, RIGHT_SHOULDER_PIVOT, -rightArmRaise * 0.18, -rightArmRaise);
  }
  const handDelta: [number, number, number] = [
    movedRightHand[0] - BASE_RIGHT_HAND[0],
    movedRightHand[1] - BASE_RIGHT_HAND[1],
    movedRightHand[2] - BASE_RIGHT_HAND[2],
  ];

  return basePoints.map((p) => {
    const part = classifyPointPart(p);
    if (part === 'starfield' || part === 'pedestal') {
      return { ...p };
    }
    let pos: [number, number, number] = [p.x, p.y, p.z];

    if (part === 'head' && (Math.abs(headYaw) > 1e-4 || Math.abs(headPitch) > 1e-4)) {
      const hw = clamp01Fig((p.y - 0.42) / 0.09);
      pos = rotateAroundPivotXZ(pos, HEAD_NECK_PIVOT, headYaw * hw, headPitch * hw);
    } else if (part === 'right-arm' && Math.abs(rightArmRaise) > 1e-4) {
      const aw = clamp01Fig((p.x - 0.115) / 0.065);
      pos = rotateAroundPivotXZ(pos, RIGHT_SHOULDER_PIVOT, -rightArmRaise * 0.18 * aw, -rightArmRaise * aw);
    } else if (part === 'left-arm' && Math.abs(leftArmRaise) > 1e-4) {
      const aw = clamp01Fig((-0.115 - p.x) / 0.065);
      pos = rotateAroundPivotXZ(pos, LEFT_SHOULDER_PIVOT, leftArmRaise * 0.18 * aw, -leftArmRaise * aw);
    } else if (part === 'prop') {
      pos = [pos[0] + handDelta[0], pos[1] + handDelta[1], pos[2] + handDelta[2]];
      if (Math.abs(lanternSwing) > 1e-4) {
        const drop = Math.max(0, movedRightHand[1] - pos[1]);
        const cS = Math.cos(lanternSwing);
        const sS = Math.sin(lanternSwing);
        const relX = pos[0] - movedRightHand[0];
        pos[0] = movedRightHand[0] + relX * cS + drop * sS * 0.65;
        pos[1] = movedRightHand[1] - drop * (0.35 + 0.65 * cS);
      }
    }

    if (part !== 'lower' && Math.abs(torsoLean) > 1e-4) {
      const lw = clamp01Fig((p.y - WAIST_PIVOT[1]) / 0.42);
      const effLean = part === 'aura' ? torsoLean * 0.4 * lw : torsoLean * lw;
      pos = rotateAroundPivotXZ(pos, WAIST_PIVOT, 0, effLean);
    }

    return { ...p, x: pos[0], y: pos[1], z: pos[2] };
  });
}

/** 一键对基准点云施加自然表演姿态并打包为可直接传入 <ParticleSculptureCanvas> 或 morphTargetData 的 8-float 缓冲 */
export function buildPerformedFigureBuffer(
  basePoints: readonly FigureParticlePoint[],
  pose: FigurePerformancePose
): Float32Array {
  return packFigurePoints(applyFigurePerformance(basePoints, pose));
}

/**
 * 为跨姿态/跨底稿变形建立确定性空间对应排序（主体按高度分层+方位角排序，星尘置后），减少变形过程空中乱飞交叉
 */
export function sortPointsSpatiallyForMorph(points: readonly FigureParticlePoint[]): FigureParticlePoint[] {
  const core: FigureParticlePoint[] = [];
  const decor: FigureParticlePoint[] = [];
  for (const p of points) {
    if (p.soft >= 0.45) decor.push(p);
    else core.push(p);
  }
  const sortKey = (p: FigureParticlePoint) => {
    const band = Math.floor((p.y + 1.5) * 8);
    const ang = Math.atan2(p.z, p.x);
    return band * 10 + ang;
  };
  core.sort((a, b) => sortKey(a) - sortKey(b));
  decor.sort((a, b) => a.seed - b.seed);
  return [...core, ...decor];
}

/**
 * 将任意两份 8-float 粒子缓冲按进度 progress ∈ [0, 1] 进行 1-to-1 平滑弧线对应变形（兼容不等长缓冲自动映射）
 */
export function morphPointCloudBuffers(
  bufA: Float32Array,
  bufB: Float32Array,
  progress: number,
  options: { arcLift?: number; swirl?: number } = {}
): Float32Array {
  const countA = Math.floor(bufA.length / 8);
  const countB = Math.floor(bufB.length / 8);
  const count = Math.max(countA, countB);
  if (count === 0) return new Float32Array(0);
  const p = clamp01Fig(progress);
  const t = p * p * (3 - 2 * p);
  const arc = Math.sin(Math.PI * t) * (options.arcLift ?? 0.14);
  const swirl = Math.sin(Math.PI * t) * (options.swirl ?? 0.35);

  const out = new Float32Array(count * 8);
  const srcA = countA > 0 ? bufA : bufB;
  const srcB = countB > 0 ? bufB : bufA;
  const effCountA = countA > 0 ? countA : countB;
  const effCountB = countB > 0 ? countB : countA;

  for (let i = 0; i < count; i++) {
    const oa = (i % effCountA) * 8;
    const ob = (i % effCountB) * 8;
    const od = i * 8;
    const seed = srcA[oa + 6] ?? srcB[ob + 6] ?? 0.5;
    let x = srcA[oa] + (srcB[ob] - srcA[oa]) * t;
    let y = srcA[oa + 1] + (srcB[ob + 1] - srcA[oa + 1]) * t;
    let z = srcA[oa + 2] + (srcB[ob + 2] - srcA[oa + 2]) * t;

    const sizeA = countA > 0 ? srcA[oa + 3] : 0.01;
    const sizeB = countB > 0 ? srcB[ob + 3] : 0.01;
    const wispA = countA > 0 ? srcA[oa + 7] : srcB[ob + 7];
    const wispB = countB > 0 ? srcB[ob + 7] : srcA[oa + 7];

    if (arc > 1e-4 && wispA < 0.60) {
      y += arc * (0.4 + 0.6 * seed);
    }
    if (Math.abs(swirl) > 1e-4 && wispA < 0.60) {
      const ang = swirl * (seed - 0.5);
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      const rx = x * c - z * s;
      const rz = x * s + z * c;
      x = rx;
      z = rz;
    }

    out[od] = x;
    out[od + 1] = y;
    out[od + 2] = z;
    out[od + 3] = sizeA + (sizeB - sizeA) * t;
    out[od + 4] = t < 0.5 ? srcA[oa + 4] : srcB[ob + 4];
    out[od + 5] = srcA[oa + 5] + (srcB[ob + 5] - srcA[oa + 5]) * t;
    out[od + 6] = seed;
    out[od + 7] = wispA + (wispB - wispA) * t;
  }
  return out;
}

export interface PairedMorphBufferOptions {
  /** 竖向空间分层数（laminar 模式默认 28 个等粒子数切片；strata 模式默认 48 层） */
  strata?: number;
  /** 配对算法：'laminar' 等粒子数同向层流配对（默认，高速动作变形零横向条纹）| 'strata' 经典归一化分层 */
  pairingMode?: 'laminar' | 'strata';
  /** 源点云整体世界缩放倍率（默认 1） */
  scaleA?: number;
  /** 源点云世界偏移 [dx, dy, dz]（默认 [0, 0, 0]） */
  offsetA?: FigureVec3;
  /** 目标点云整体世界缩放倍率（默认 1） */
  scaleB?: number;
  /** 目标点云世界偏移 [dx, dy, dz]（默认 [0, 0, 0]） */
  offsetB?: FigureVec3;
}

export interface PairedMorphBuffersResult {
  fromBuffer: Float32Array;
  toBuffer: Float32Array;
  count: number;
}

/**
 * 构建可直接喂给 `<ParticleSculptureCanvas data={fromBuffer} morphTargetData={toBuffer} morphProgress={p} morphSwirl={0.35} />`
 * 的空间配对等长双缓冲：
 * - 自动兼容两份不等长点云（确定性均匀重采样，零 Math.random）；
 * - 默认采用 'laminar' 等粒子数水平切片 + 片内恒定同向 X 排序，令连续动作与姿态切换零横向条纹、零重影。
 */
export function buildPairedMorphBuffers(
  bufA: Float32Array,
  bufB: Float32Array,
  options: PairedMorphBufferOptions = {}
): PairedMorphBuffersResult {
  const mode = options.pairingMode ?? 'laminar';
  const strata = Math.max(4, Math.round(options.strata ?? (mode === 'laminar' ? 28 : 48)));
  const scaleA = options.scaleA ?? 1;
  const offA = options.offsetA ?? [0, 0, 0];
  const scaleB = options.scaleB ?? 1;
  const offB = options.offsetB ?? [0, 0, 0];

  const extractSortedIndices = (buf: Float32Array, sc: number, off: FigureVec3): { core: number[]; decor: number[] } => {
    const n = Math.floor(buf.length / 8);
    const core: number[] = [];
    const decor: number[] = [];
    let minY = Infinity;
    let maxY = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < n; i++) {
      const o = i * 8;
      if (buf[o + 7] >= 0.45) {
        decor.push(i);
      } else {
        core.push(i);
        const x = buf[o] * sc + off[0];
        const y = buf[o + 1] * sc + off[1];
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    if (mode === 'laminar') {
      core.sort((i, j) => {
        const yi = buf[i * 8 + 1] * sc + off[1] + (buf[i * 8 + 6] - 0.5) * 0.042;
        const yj = buf[j * 8 + 1] * sc + off[1] + (buf[j * 8 + 6] - 0.5) * 0.042;
        return yi - yj;
      });
      const nc = core.length;
      for (let s = 0; s < strata; s++) {
        const st = Math.floor((s * nc) / strata);
        const en = Math.floor(((s + 1) * nc) / strata);
        if (en - st <= 1) continue;
        const slice = core.slice(st, en);
        slice.sort((i, j) => (buf[i * 8] * sc + off[0]) - (buf[j * 8] * sc + off[0]));
        for (let k = 0; k < slice.length; k++) core[st + k] = slice[k];
      }
    } else {
      const spanY = Math.max(1e-5, maxY - minY);
      const spanX = Math.max(1e-5, maxX - minX);
      const coreKey = (idx: number) => {
        const o = idx * 8;
        const yn = (buf[o + 1] * sc + off[1] - minY) / spanY;
        const xn = (buf[o] * sc + off[0] - minX) / spanX;
        const band = Math.min(strata - 1, Math.max(0, Math.floor(yn * strata)));
        return band * 10 + xn;
      };
      core.sort((i, j) => coreKey(i) - coreKey(j));
    }
    decor.sort((i, j) => buf[i * 8 + 6] - buf[j * 8 + 6]);
    return { core, decor };
  };

  const partsA = extractSortedIndices(bufA, scaleA, offA);
  const partsB = extractSortedIndices(bufB, scaleB, offB);
  const coreCount = Math.max(partsA.core.length, partsB.core.length);
  const decorCount = Math.max(partsA.decor.length, partsB.decor.length);
  const totalCount = coreCount + decorCount;

  const fromBuffer = new Float32Array(totalCount * 8);
  const toBuffer = new Float32Array(totalCount * 8);

  const writeMapped = (
    dst: Float32Array,
    dstSlot: number,
    src: Float32Array,
    srcIndex: number,
    sc: number,
    off: FigureVec3,
    fallback?: { src: Float32Array; idx: number; sc: number; off: FigureVec3 }
  ) => {
    const dOff = dstSlot * 8;
    if (srcIndex >= 0) {
      const sOff = srcIndex * 8;
      dst[dOff] = src[sOff] * sc + off[0];
      dst[dOff + 1] = src[sOff + 1] * sc + off[1];
      dst[dOff + 2] = src[sOff + 2] * sc + off[2];
      dst[dOff + 3] = src[sOff + 3];
      dst[dOff + 4] = src[sOff + 4];
      dst[dOff + 5] = src[sOff + 5];
      dst[dOff + 6] = src[sOff + 6];
      dst[dOff + 7] = src[sOff + 7];
    } else if (fallback && fallback.idx >= 0) {
      const fOff = fallback.idx * 8;
      dst[dOff] = fallback.src[fOff] * fallback.sc + fallback.off[0];
      dst[dOff + 1] = fallback.src[fOff + 1] * fallback.sc + fallback.off[1];
      dst[dOff + 2] = fallback.src[fOff + 2] * fallback.sc + fallback.off[2];
      dst[dOff + 3] = 0.01;
      dst[dOff + 4] = fallback.src[fOff + 4];
      dst[dOff + 5] = fallback.src[fOff + 5];
      dst[dOff + 6] = fallback.src[fOff + 6];
      dst[dOff + 7] = fallback.src[fOff + 7];
    }
  };

  const sampleIndex = (arr: readonly number[], i: number, outLen: number): number => {
    if (arr.length === 0) return -1;
    if (arr.length === outLen) return arr[i];
    return arr[Math.min(arr.length - 1, Math.floor((i * arr.length) / Math.max(1, outLen)))];
  };

  for (let i = 0; i < coreCount; i++) {
    const ia = sampleIndex(partsA.core, i, coreCount);
    const ib = sampleIndex(partsB.core, i, coreCount);
    writeMapped(fromBuffer, i, bufA, ia, scaleA, offA, { src: bufB, idx: ib, sc: scaleB, off: offB });
    writeMapped(toBuffer, i, bufB, ib, scaleB, offB, { src: bufA, idx: ia, sc: scaleA, off: offA });
  }
  for (let i = 0; i < decorCount; i++) {
    const slot = coreCount + i;
    const ia = sampleIndex(partsA.decor, i, decorCount);
    const ib = sampleIndex(partsB.decor, i, decorCount);
    writeMapped(fromBuffer, slot, bufA, ia, scaleA, offA, { src: bufB, idx: ib, sc: scaleB, off: offB });
    writeMapped(toBuffer, slot, bufB, ib, scaleB, offB, { src: bufA, idx: ia, sc: scaleA, off: offA });
  }

  return { fromBuffer, toBuffer, count: totalCount };
}
