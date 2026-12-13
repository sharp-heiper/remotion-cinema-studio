import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AbsoluteFill, cancelRender, continueRender, delayRender, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';

/** 与 CinemaCameraRig.ts 同构的自包含 3D 向量与机位接口（单文件零外部相对依赖） */
export type StardustVec3 = readonly [number, number, number];

export interface StardustCameraInput {
  pos: StardustVec3;
  target: StardustVec3;
  /** 可选参考上方向（传入 CinemaCameraRig.evaluateCameraRig().up 时跨天顶运镜 100% 连续不翻转） */
  up?: StardustVec3;
  fov?: number;
  roll?: number;
  upPreRolled?: boolean;
  defocus?: number;
}

export interface StardustPointLight {
  pos: StardustVec3;
  color?: StardustVec3;
  intensity?: number;
  radius?: number;
}

/** 夜戏外景人物定向电影布光与高光软压参数（未传入时完全关闭，绝不影响纪念馆/室内暖场雕塑） */
export interface StardustNightRelight {
  /** 启用强度 0..1（默认 1.0） */
  strength?: number;
  /** 人物局部 X 轴中心与半宽 [centerX, halfSpanX]，用于区分受光侧与背光侧 */
  xBounds?: readonly [number, number];
  /** 人物局部 Y 轴底部与顶部区间 [minY, maxY]，用于脚底接地压暗与上身受光 */
  yBounds?: readonly [number, number];
  /** 主光水平朝向：-1 = 左侧来光（枪口火光/左侧月光），+1 = 右侧来光（渡江火把/右侧洞火） */
  keySide?: number;
  /** 背光侧压暗深度 0..0.75（默认 0.35） */
  backShade?: number;
  /** 底部脚踝与鞋靴接地压暗深度 0..0.70（默认 0.45） */
  bottomShade?: number;
  /** 360° 贴纸亮白轮廓边抑制强度 0..1（默认 0.85） */
  rimDamp?: number;
  /** 高光防银白金属漂白软压膝强度 0..1（默认 0.85） */
  highlightSoft?: number;
  /** 夜间山雨冷青空气透视色 [r, g, b]（默认 [0.05, 0.10, 0.19]） */
  hazeColor?: StardustVec3;
  /** 暗部与低处夜间空气包裹比例 0..0.38（默认 0.15） */
  hazeMix?: number;
}

/** 微米星尘 HDR 色板（跨题材完全参数化，严禁写死单一配色） */
export interface StardustPalette {
  /** 暗部影调（雕塑暗缝与背光面） */
  shadow: StardustVec3;
  /** 中间调（雕塑主受光体块） */
  mid: StardustVec3;
  /** 亮部脊线与轮廓高光勾骨 */
  highlight: StardustVec3;
  /** 极少量余烬/能核点缀色 */
  ember: StardustVec3;
}

export const STARDUST_PALETTE_BRONZE_GOLD: StardustPalette = {
  shadow: [0.36, 0.14, 0.06],
  mid: [0.88, 0.48, 0.17],
  highlight: [1.0, 0.87, 0.66],
  ember: [1.0, 0.34, 0.11],
};

export const STARDUST_PALETTE_SILVER_MIST: StardustPalette = {
  shadow: [0.18, 0.23, 0.32],
  mid: [0.64, 0.62, 0.58],
  highlight: [0.99, 0.94, 0.82],
  ember: [0.94, 0.64, 0.36],
};

export const STARDUST_PALETTE_HEARTH_EMBER: StardustPalette = {
  shadow: [0.34, 0.13, 0.05],
  mid: [0.92, 0.46, 0.14],
  highlight: [1.0, 0.86, 0.60],
  ember: [1.0, 0.32, 0.09],
};

export const STARDUST_PALETTE_CYAN_HOLO: StardustPalette = {
  shadow: [0.06, 0.18, 0.32],
  mid: [0.22, 0.68, 0.92],
  highlight: [0.86, 0.97, 1.0],
  ember: [0.45, 0.95, 0.88],
};

// 扩展场景星尘 HDR 色板预设（展馆暖金/夜河灯影/晚林暖火/风崖银烬/暖鎏金星河）
export const MUSEUM_EMBER_STARDUST: StardustPalette = STARDUST_PALETTE_BRONZE_GOLD;
/** 暖鎏金/赤金双带星河防 ACES 漂白色板（严控低蓝通道，确保 Additive 叠加曝光后呈现纯正璀璨暖金、杜绝发灰惨白或偏橄榄黄绿） */
export const WARM_MOLTEN_GOLD_RIBBON_PALETTE: StardustPalette = {
  shadow: [0.76, 0.24, 0.03],
  mid: [1.0, 0.50, 0.09],
  highlight: [1.0, 0.82, 0.42],
  ember: [1.0, 0.44, 0.08],
};


export const RIVER_NIGHT_STARDUST: StardustPalette = {
  shadow: [0.22, 0.12, 0.08],
  mid: [0.82, 0.44, 0.16],
  highlight: [1.0, 0.84, 0.58],
  ember: [1.0, 0.38, 0.13],
};

export const CAVE_HEARTH_STARDUST: StardustPalette = STARDUST_PALETTE_HEARTH_EMBER;

export const FOREST_DUSK_STARDUST: StardustPalette = {
  shadow: [0.26, 0.16, 0.10],
  mid: [0.80, 0.50, 0.24],
  highlight: [0.98, 0.86, 0.68],
  ember: [1.0, 0.38, 0.14],
};

export const CLIFF_SILVER_EMBER_STARDUST: StardustPalette = {
  shadow: [0.18, 0.23, 0.32],
  mid: [0.64, 0.60, 0.54],
  highlight: [0.99, 0.92, 0.76],
  ember: [0.94, 0.62, 0.32],
};

export type StardustBokehFieldMode =
  | 'monument-stardust'
  | 'cinema'
  | 'gallery'
  | 'stardust-only'
  | 'mist-veil'
  | 'none';

export type StardustCoalesceMode = 'cinema21' | 'beam-pour' | 'spiral-vortex' | 'wind-carve' | 'mist-reveal';

export type StardustRenderStyle =
  | 'original'
  | 'airy-stardust'
  | 'dark-bronze'
  | 'hybrid-rim'
  | 'airy-a1'
  | 'airy-a2'
  | 'airy-a3'
  | 'airy-a4'
  | 'hybrid-c1'
  | 'hybrid-c2'
  | 'hybrid-c3'
  | 'hybrid-c4'
  | 'monument-c1';

export const StardustStyleContext = React.createContext<StardustRenderStyle>('original');

export type NightPalettePreset =
  | 'default'
  | 'burnished-bronze'
  | 'moonlit-bronze'
  | 'moon-silver'
  | 'stone-champagne'
  | 'cold-indigo';

export type NightLookMode =
  | 'default'
  | 'cinema-dual'
  | 'airy-stardust'
  | 'obsidian-rim'
  | 'ink-celadon'
  | 'heroic-bronze'
  | 'sculpt-monument'
  | 'sculpt-warm-night'
  | 'sculpt-moonstone'
  | 'sculpt-bronze'
  | 'sculpt-obsidian'
  | 'pure-dots-crisp'
  | 'pure-dots-uniform';

export const NightLookContext = React.createContext<NightLookMode>('default');

export function useNightLookMode(): NightLookMode {
  return useContext(NightLookContext);
}

export const NIGHT_CHARACTER_PALETTES: Record<Exclude<NightPalettePreset, 'default'>, StardustPalette> = {
  'burnished-bronze': {
    shadow: [0.06, 0.10, 0.18],
    mid: [0.62, 0.41, 0.25],
    highlight: [0.95, 0.81, 0.60],
    ember: [1.0, 0.44, 0.16],
  },
  'moonlit-bronze': {
    shadow: [0.05, 0.11, 0.21],
    mid: [0.44, 0.41, 0.40],
    highlight: [1.00, 0.80, 0.46],
    ember: [1.0, 0.40, 0.12],
  },
  'moon-silver': {
    shadow: [0.07, 0.11, 0.18],
    mid: [0.38, 0.44, 0.52],
    highlight: [0.84, 0.88, 0.92],
    ember: [1.0, 0.62, 0.26],
  },
  'stone-champagne': {
    shadow: [0.11, 0.12, 0.15],
    mid: [0.50, 0.47, 0.42],
    highlight: [0.90, 0.88, 0.82],
    ember: [0.98, 0.66, 0.32],
  },
  'cold-indigo': {
    shadow: [0.05, 0.10, 0.18],
    mid: [0.26, 0.42, 0.58],
    highlight: [0.78, 0.90, 0.98],
    ember: [1.0, 0.54, 0.22],
  },
};

export const NightPaletteContext = React.createContext<NightPalettePreset>('default');

export function useNightPalettePreset(): NightPalettePreset {
  return useContext(NightPaletteContext);
}

export function useNightCharacterPalette(fallback: StardustPalette): StardustPalette {
  const preset = useContext(NightPaletteContext);
  if (preset === 'default') return fallback;
  return NIGHT_CHARACTER_PALETTES[preset] ?? fallback;
}

/** 内置 100% 确定性 Mulberry32 伪随机数生成器（零 Math.random） */
function createStardustRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 全局确定性二进制点云缓存（每个 worker 仅加载一次，零重复 IO / GC） */
const stardustCloudCache = new Map<string, Float32Array>();
const stardustPendingCache = new Map<string, Promise<Float32Array>>();

export interface UseStardustCloudOptions {
  /** 加载失败时可选退回的本地点云缓冲；未提供时将调用 cancelRender 阻断导出空白黑帧 */
  fallbackData?: Float32Array;
}

export function loadStardustCloud(publicRelPath: string): Promise<Float32Array> {
  const cached = stardustCloudCache.get(publicRelPath);
  if (cached) return Promise.resolve(cached);
  const existing = stardustPendingCache.get(publicRelPath);
  if (existing) return existing;

  const url = staticFile(publicRelPath);
  const p = fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`Failed to fetch stardust cloud: ${publicRelPath} (${res.status})`);
      return res.arrayBuffer();
    })
    .then((buf) => {
      if (!buf || buf.byteLength === 0 || buf.byteLength % 32 !== 0) {
        throw new Error(
          `Invalid stardust cloud binary: ${publicRelPath} (byteLength=${buf ? buf.byteLength : 0}, expected non-empty multiple of 32)`
        );
      }
      const arr = new Float32Array(buf);
      for (let i = 0; i < arr.length; i++) {
        if (!Number.isFinite(arr[i])) {
          throw new Error(
            `Invalid stardust cloud binary: ${publicRelPath} contains non-finite float at index ${i}`
          );
        }
      }
      stardustCloudCache.set(publicRelPath, arr);
      stardustPendingCache.delete(publicRelPath);
      return arr;
    })
    .catch((err) => {
      stardustPendingCache.delete(publicRelPath);
      throw err;
    });
  stardustPendingCache.set(publicRelPath, p);
  return p;
}

/** Remotion 安全异步 .bin 点云加载 Hook（双层 useEffect 序列锁：等待 React 提交且子画布完成首帧 WebGL2 绘制后再 continueRender，根治 L09 首帧截屏丢图竞态） */
export function useStardustCloud(
  publicRelPath: string,
  options?: UseStardustCloudOptions
): Float32Array | null {
  const fallbackData = options?.fallbackData;
  const seqRef = useRef(0);
  const pendingReleasesRef = useRef<Map<number, () => void>>(new Map());
  const [state, setState] = useState<{ data: Float32Array | null; completedSeq: number }>(() => ({
    data: stardustCloudCache.get(publicRelPath) ?? null,
    completedSeq: 0,
  }));

  useEffect(() => {
    const locks = pendingReleasesRef.current;
    return () => {
      for (const fn of Array.from(locks.values())) fn();
      locks.clear();
    };
  }, []);

  useEffect(() => {
    const cached = stardustCloudCache.get(publicRelPath);
    if (cached) {
      setState((prev) => (prev.data === cached ? prev : { data: cached, completedSeq: 0 }));
      return;
    }
    const mySeq = ++seqRef.current;
    let cancelled = false;
    let settled = false;
    const handle = delayRender(`Loading stardust cloud#${mySeq} ${publicRelPath}`);
    const releaseOwn = () => {
      if (settled) return;
      settled = true;
      pendingReleasesRef.current.delete(mySeq);
      continueRender(handle);
    };
    pendingReleasesRef.current.set(mySeq, releaseOwn);

    loadStardustCloud(publicRelPath)
      .then((arr) => {
        if (cancelled) {
          releaseOwn();
          return;
        }
        setState({ data: arr, completedSeq: mySeq });
      })
      .catch((err) => {
        if (fallbackData && !cancelled) {
          console.warn(`[StardustSculptureCanvas] Failed to load '${publicRelPath}', falling back to inline fallbackData:`, err);
          setState({ data: fallbackData, completedSeq: mySeq });
          return;
        }
        console.error(err);
        if (!cancelled) {
          try {
            cancelRender(err);
          } catch {
            // cancelRender() intentionally throws after recording error on Remotion scope
          }
        }
        releaseOwn();
      });
    return () => {
      cancelled = true;
      releaseOwn();
    };
  }, [publicRelPath, fallbackData]);

  // 父组件 useEffect 在子组件 StardustSculptureCanvas 的 WebGL2 绘制 useEffect 完成后才触发，确保截屏时必已上屏
  useEffect(() => {
    if (state.completedSeq > 0) {
      const fn = pendingReleasesRef.current.get(state.completedSeq);
      if (fn) fn();
    }
  }, [state.completedSeq]);

  return state.data;
}

export interface StardustSculptureCanvasProps {
  /** 8-float 交错微米星尘点云：[x, y, z, size, brightness, edgeWeight, seed, wispMask] */
  data: Float32Array | null;
  camera: StardustCameraInput;
  palette?: Partial<StardustPalette>;
  pointLight?: StardustPointLight;
  /** 整体世界空间偏移 [dx, dy, dz] */
  worldOffset?: StardustVec3;
  /** 整体世界空间欧拉旋转 [rx, ry, rz]（弧度，绕局部原点旋转后再缩放偏移，供 3D 翻滚道具/雕塑使用） */
  worldRotation?: StardustVec3;
  /** 整体世界空间缩放 */
  worldScale?: number;
  /** 微风漂移方向 */
  windDir?: StardustVec3;
  /** 风动边缘微尘飘散强度（默认 0.35） */
  windStrength?: number;
  /** 底部渐进星雾溶散 Y 区间 [溶散底界, 凝实界]；传 null 关闭 */
  lowerMistRange?: readonly [number, number] | null;
  /** 整体微米粒子缩放倍率（默认 1.0） */
  pointScale?: number;
  /** 粒子曝光增益（默认 1.0） */
  exposure?: number;
  /** 双尺度光学泛光强度（默认 0.50，配合高光阈值提取仅晕染高光脊线、绝不糊五官） */
  bloomStrength?: number;
  /** 高光泛光软膝提取阈值（默认 0.72；丝带段默认 0.34） */
  bloomThreshold?: number;
  /** 硬件 Z-Buffer 暗铜深缝遮挡核强度（0..1，默认 1.0；自动在丝带/旋聚/飘散/虚焦段退让，令双壳雕塑零穿帮、眼窝衣褶刀刻锐利） */
  solidCore?: number;
  /**
   * 3D 景深星尘情绪档位：
   * - 'monument-stardust' ：零大圆光斑满天纯净闪烁星点（推荐丰碑/开篇/终章雕塑）；
   * - 'cinema'            ：含 50mm f/1.2 金色大光圈圆斑；
   * - 'gallery'           ：克制展馆轻焦外；
   * - 'stardust-only'     ：零圆斑轻盈微米星屑；
   * - 'mist-veil'         ：零圆斑极稀疏微尘；
   * - 'none'              ：纯雕塑本体零背景星尘。
   */
  bokehField?: StardustBokehFieldMode;
  /** 景深星尘层明度系数（默认 1.0） */
  bokehIntensity?: number;
  /** 景深星尘确定性种子 */
  bokehSeed?: number;
  /** 可选目标形态点云，启用真 1-to-1 等量层流 GPU 变形（零重影、零横条纹） */
  morphData?: Float32Array | null;
  /** 目标形态世界偏移 */
  morphTargetOffset?: StardustVec3;
  /** 目标形态世界欧拉旋转 [rx, ry, rz]（弧度） */
  morphTargetRotation?: StardustVec3;
  /** 目标形态世界缩放 */
  morphTargetScale?: number;
  /** 1-to-1 变形进度 0..1 */
  morphProgress?: number;
  /** 变形旋流幅度（0.01~0.04 = 小幅紧凑连贯形变；0.30~0.50 = 写意山风星尘重组，默认 0.36） */
  morphSwirl?: number;
  /** 星尘旋聚成形进度 0..1（默认 1） */
  coalesce?: number;
  /** 星尘凝形风格：beam-pour=光柱倾泻 | spiral-vortex=星河螺旋 | wind-carve=山风金沙 | mist-reveal=柔光显影推焦 */
  coalesceMode?: StardustCoalesceMode;
  /** 雕塑随风飘散进度 0..1（默认 0） */
  dissolve?: number;
  /** 飘散后保留化作满天长明微星的雕塑粒子比例（0 = 全部消散淡灭；推荐 0.028 即约 2.8% 化星不灭） */
  dissolvePersist?: number;
  /** 动态丝带沿程生长进度 0..1（默认 1） */
  ribbonProgress?: number;
  /** 动态丝带流动波浪振幅（>0 启用丝绸光流模式，默认 0） */
  ribbonWave?: number;
  /** 3D 人物点云渲染风格：未传时继承 StardustStyleContext */
  renderStyle?: StardustRenderStyle;
  /** 人物轮廓与亮脊微米光点缓慢逸出强度（默认关闭 0，按需传 >0 启用） */
  emanate?: number;
  /** 夜戏外景人物定向电影布光与高光软压参数（未传入时完全关闭，绝不影响纪念馆/室内暖场雕塑） */
  nightRelight?: StardustNightRelight;
  /** 夜戏人物专属默认视觉流派（仅当上层 NightLookContext 为 'default' 时生效） */
  nightLookMode?: NightLookMode;
  /** 高密度群像/近景雕塑超细点径雕工模式（缩细 Pass 1A 实芯点径至 1.65–2.85px，零穿帮且显著提纯五官与褶皱） */
  fineDetail?: boolean;
  opacity?: number;
  width?: number;
  height?: number;
  zIndex?: number;
}

/** 生成适配 StardustSculptureCanvas 的 8-float 微米丝绸光流丝带缓冲 */
export function buildStardustRibbonBuffer(
  curve: (u: number) => StardustVec3,
  options: { count?: number; strands?: number; headWidth?: number; tailWidth?: number; twistTurns?: number; seed?: number } = {}
): Float32Array {
  const { count = 26000, strands = 5, headWidth = 0.015, tailWidth = 0.38, twistTurns = 1.15, seed = 20250201 } = options;
  const safeCount = Math.max(0, Math.round(count));
  const safeStrands = Math.max(1, Math.round(strands));
  const rand = createStardustRng(seed);
  const out = new Float32Array(safeCount * 8);
  const du = 0.005;

  for (let i = 0; i < safeCount; i++) {
    const tailFrac = rand();
    const u = Math.max(0, 1 - tailFrac);
    const p0 = curve(u);
    const p1 = curve(Math.min(1, u + du));

    const tx = p1[0] - p0[0];
    const ty = p1[1] - p0[1];
    const tz = p1[2] - p0[2];
    const tLen = Math.hypot(tx, ty, tz) || 1;
    const fwd: [number, number, number] = [tx / tLen, ty / tLen, tz / tLen];
    const refUp: [number, number, number] = Math.abs(fwd[1]) > 0.92 ? [1, 0, 0] : [0, 1, 0];
    const bx0 = refUp[1] * fwd[2] - refUp[2] * fwd[1];
    const by0 = refUp[2] * fwd[0] - refUp[0] * fwd[2];
    const bz0 = refUp[0] * fwd[1] - refUp[1] * fwd[0];
    const bLen = Math.hypot(bx0, by0, bz0) || 1;
    const binorm: [number, number, number] = [bx0 / bLen, by0 / bLen, bz0 / bLen];
    const norm: [number, number, number] = [
      fwd[1] * binorm[2] - fwd[2] * binorm[1],
      fwd[2] * binorm[0] - fwd[0] * binorm[2],
      fwd[0] * binorm[1] - fwd[1] * binorm[0],
    ];

    const strandIdx = i % safeStrands;
    const radialBias = 0.35 + rand() * 0.85;
    const widthAt = (headWidth + Math.pow(tailFrac, 1.25) * tailWidth) * radialBias;
    const ang = (strandIdx / safeStrands) * Math.PI * 2 + tailFrac * twistTurns * Math.PI * 2 + (rand() - 0.5) * 0.45;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);

    const o = i * 8;
    out[o] = p0[0] + (norm[0] * ca + binorm[0] * sa) * widthAt;
    out[o + 1] = p0[1] + (norm[1] * ca + binorm[1] * sa) * widthAt;
    out[o + 2] = p0[2] + (norm[2] * ca + binorm[2] * sa) * widthAt;
    out[o + 3] = 1.05 + (1 - tailFrac) * 1.25 + rand() * 0.75;
    out[o + 4] = Math.max(0.22, 0.98 - tailFrac * 0.62);
    out[o + 5] = u;
    out[o + 6] = rand();
    out[o + 7] = tailFrac > 0.58 && rand() > 0.50 ? 0.1 + rand() * 0.8 : 0.0;
  }
  return out;
}

export interface DualGalaxyRibbonOptions {
  /** 主星河核心丝绸亮脊粒子数（默认 72000） */
  coreCount?: number;
  /** 主星河宽阔主体粒子数（默认 88000） */
  bodyCount?: number;
  /** 分流回旋副和声丝带粒子数（默认 45000） */
  harmonicCount?: number;
  /** 沿星河边缘扬风星尘微星粒子数（默认 30000） */
  sprayCount?: number;
  /** 副和声丝带自定义 3D 弧线（未传时自动基于主曲线右侧分流舒展） */
  harmonicCurve?: (u: number) => StardustVec3;
  /** 副和声丝带最大纵向分流幅度（默认 0.62） */
  harmonicArchOffset?: number;
  /** 主体宽度基数（默认 0.22） */
  bodyWidthBase?: number;
  /** 确定性随机种子（默认 20260309） */
  seed?: number;
}

/**
 * 生成 20 万+ 颗四层璀璨双带微米星河光流缓冲（紧编丝绸核心亮脊 + 丰茂多股星河主体 + 清晰分流凌空副丝带 + 扬风星尘微星）
 * 建议配合 WARM_MOLTEN_GOLD_RIBBON_PALETTE、exposure ≈ 1.35..1.48、bloomThreshold ≈ 0.22..0.28 及越过视口左右边界的曲线端点使用。
 */
export function buildDualGalaxyRibbonBuffer(
  mainCurve: (u: number) => StardustVec3,
  options: DualGalaxyRibbonOptions = {}
): Float32Array {
  const {
    coreCount = 72000,
    bodyCount = 88000,
    harmonicCount = 45000,
    sprayCount = 30000,
    harmonicCurve,
    harmonicArchOffset = 0.62,
    bodyWidthBase = 0.22,
    seed = 20260309,
  } = options;

  const nCore = Math.max(0, Math.floor(coreCount));
  const nBody = Math.max(0, Math.floor(bodyCount));
  const nHarm = Math.max(0, Math.floor(harmonicCount));
  const nSpray = Math.max(0, Math.floor(sprayCount));
  const total = nCore + nBody + nHarm + nSpray;
  const out = new Float32Array(total * 8);
  const rand = createStardustRng(seed);
  const clamp01Local = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

  const evalHarmonic =
    harmonicCurve ??
    ((u: number): StardustVec3 => {
      const [mx, my, mz] = mainCurve(u);
      const rightOpen = clamp01Local((u - 0.34) / 0.66);
      const phase = u * Math.PI * 2.55 + 0.55;
      const valleyCross = -Math.sin(clamp01Local((u - 0.14) / 0.30) * Math.PI) * (harmonicArchOffset * 0.35);
      const archOffset =
        valleyCross + Math.sin(rightOpen * Math.PI * 0.86) * harmonicArchOffset + Math.sin(phase) * 0.18 * rightOpen;
      return [
        mx + Math.cos(phase) * 0.18 * rightOpen,
        my + archOffset,
        mz + Math.cos(phase) * 0.45 * (0.35 + 0.65 * rightOpen),
      ];
    });

  const getFrame = (
    curveFn: (u: number) => StardustVec3,
    u: number
  ): { p: StardustVec3; n: [number, number, number]; b: [number, number, number] } => {
    const p0 = curveFn(u);
    const p1 = curveFn(Math.min(1, u + 0.004));
    const tx = p1[0] - p0[0];
    const ty = p1[1] - p0[1];
    const tz = p1[2] - p0[2];
    const tLen = Math.hypot(tx, ty, tz) || 1;
    const fx = tx / tLen;
    const fy = ty / tLen;
    const fz = tz / tLen;
    const rux = Math.abs(fy) > 0.92 ? 1 : 0;
    const ruy = Math.abs(fy) > 0.92 ? 0 : 1;
    const bx0 = ruy * fz;
    const by0 = -rux * fz;
    const bz0 = rux * fy - ruy * fx;
    const bLen = Math.hypot(bx0, by0, bz0) || 1;
    const bx = bx0 / bLen;
    const by = by0 / bLen;
    const bz = bz0 / bLen;
    const nx = fy * bz - fz * by;
    const ny = fz * bx - fx * bz;
    const nz = fx * by - fy * bx;
    return { p: p0, n: [nx, ny, nz], b: [bx, by, bz] };
  };

  let idx = 0;
  const push = (
    x: number,
    y: number,
    z: number,
    size: number,
    lum: number,
    arcU: number,
    pSeed: number,
    wisp: number
  ) => {
    const o = idx * 8;
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = z;
    out[o + 3] = size;
    out[o + 4] = lum;
    out[o + 5] = arcU;
    out[o + 6] = pSeed;
    out[o + 7] = wisp;
    idx++;
  };

  for (let i = 0; i < nCore; i++) {
    const u = rand();
    const { p, n, b } = getFrame(mainCurve, u);
    const strand = i % 4;
    const twist = (strand / 4) * Math.PI * 2 + u * Math.PI * 6.0 + (rand() - 0.5) * 0.18;
    const ribbonEnv = 0.78 + 0.46 * Math.sin(u * Math.PI * 0.90);
    const coreRad = (0.012 + Math.pow(rand(), 1.65) * 0.082) * ribbonEnv;
    const ca = Math.cos(twist);
    const sa = Math.sin(twist);
    const isSpark = i % 9 === 0;
    const size = isSpark
      ? 1.85 + rand() * 0.95
      : 1.24 + Math.pow(rand(), 1.20) * 1.32 + (strand === 0 ? 0.26 : 0);
    const lum = isSpark
      ? 0.96 + rand() * 0.04
      : Math.min(0.96, 0.70 + 0.22 * (1 - coreRad / 0.13) + u * 0.06 + (rand() - 0.5) * 0.06);
    push(
      p[0] + (n[0] * ca + b[0] * sa) * coreRad,
      p[1] + (n[1] * ca + b[1] * sa) * coreRad * 0.68,
      p[2] + (n[2] * ca + b[2] * sa) * coreRad,
      size,
      lum,
      u,
      rand(),
      0.0
    );
  }

  for (let i = 0; i < nBody; i++) {
    const u = rand();
    const { p, n, b } = getFrame(mainCurve, u);
    const strand = i % 7;
    const twist = (strand / 7) * Math.PI * 2 + u * Math.PI * 5.0 + (rand() - 0.5) * 0.52;
    const widthProfile = bodyWidthBase + Math.sin(u * Math.PI * 0.90) * (bodyWidthBase * 0.95) + Math.pow(u, 1.45) * 0.09;
    const rFrac = 0.14 + Math.pow(rand(), 0.80) * 0.98;
    const rad = widthProfile * rFrac;
    const ca = Math.cos(twist);
    const sa = Math.sin(twist);
    const size = 1.12 + Math.pow(rand(), 1.30) * 1.48;
    const lum = Math.max(0.42, Math.min(0.90, 0.80 - rFrac * 0.28 + u * 0.08 + (rand() - 0.5) * 0.12));
    const wisp = rFrac > 0.70 && rand() > 0.50 ? 0.08 + rand() * 0.75 : 0.0;
    push(
      p[0] + (n[0] * ca + b[0] * sa) * rad,
      p[1] + (n[1] * ca + b[1] * sa) * rad * 0.66,
      p[2] + (n[2] * ca + b[2] * sa) * rad * 1.18,
      size,
      lum,
      u,
      rand(),
      wisp
    );
  }

  for (let i = 0; i < nHarm; i++) {
    const u = 0.14 + rand() * 0.86;
    const { p, n, b } = getFrame(evalHarmonic, u);
    const strand = i % 3;
    const twist = (strand / 3) * Math.PI * 2 - u * Math.PI * 4.2 + (rand() - 0.5) * 0.32;
    const rad = (0.022 + Math.pow(rand(), 1.35) * 0.115) * (0.68 + 0.52 * Math.sin(u * Math.PI));
    const ca = Math.cos(twist);
    const sa = Math.sin(twist);
    const isCoreSpark = i % 10 === 0;
    const size = isCoreSpark ? 1.72 + rand() * 0.80 : 1.08 + Math.pow(rand(), 1.28) * 1.32;
    const lum = isCoreSpark ? 0.94 : Math.max(0.54, Math.min(0.92, 0.78 + (rand() - 0.4) * 0.16));
    const wisp = rand() > 0.76 ? 0.10 + rand() * 0.74 : 0.0;
    push(
      p[0] + (n[0] * ca + b[0] * sa) * rad,
      p[1] + (n[1] * ca + b[1] * sa) * rad * 0.68,
      p[2] + (n[2] * ca + b[2] * sa) * rad,
      size,
      lum,
      u,
      rand(),
      wisp
    );
  }

  for (let i = 0; i < nSpray; i++) {
    const u = Math.pow(rand(), 0.72);
    const { p, n, b } = getFrame(mainCurve, u);
    const ang = rand() * Math.PI * 2;
    const rad = 0.18 + Math.pow(rand(), 0.70) * (0.68 + u * 0.58);
    const liftY = rand() * (0.36 + u * 0.54);
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const isBrightStar = i % 8 === 0;
    const size = isBrightStar ? 1.55 + rand() * 0.95 : 0.96 + Math.pow(rand(), 1.65) * 1.48;
    const lum = isBrightStar ? 0.92 + rand() * 0.08 : 0.54 + rand() * 0.38;
    const wisp = 0.05 + rand() * 0.88;
    push(
      p[0] + (n[0] * ca + b[0] * sa) * rad,
      p[1] + (n[1] * ca + b[1] * sa) * rad * 0.65 + liftY,
      p[2] + (n[2] * ca + b[2] * sa) * rad,
      size,
      lum,
      u,
      rand(),
      wisp
    );
  }

  return out;
}

const stardustBokehFieldCache = new Map<string, Float32Array>();
function getStardustBokehField(
  mode: Exclude<StardustBokehFieldMode, 'none'>,
  seed: number
): Float32Array {
  const key = `${mode}:${seed}`;
  const cached = stardustBokehFieldCache.get(key);
  if (cached) return cached;

  const rand = createStardustRng(seed);
  const nBand = mode === 'cinema' ? 8800 : mode === 'monument-stardust' ? 3800 : mode === 'gallery' ? 520 : 0;
  const nStars =
    mode === 'cinema'
      ? 7200
      : mode === 'monument-stardust'
        ? 7200
        : mode === 'stardust-only'
          ? 2400
          : mode === 'gallery'
            ? 420
            : 340;
  const nBokeh = mode === 'cinema' ? 520 : mode === 'gallery' ? 24 : 0;
  const total = nBand + nStars + nBokeh;
  const out = new Float32Array(total * 8);
  let idx = 0;

  const push = (x: number, y: number, z: number, size: number, lum: number, edge: number, pSeed: number, tag: number) => {
    const o = idx * 8;
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = z;
    out[o + 3] = size;
    out[o + 4] = lum;
    out[o + 5] = edge;
    out[o + 6] = pSeed;
    out[o + 7] = tag;
    idx++;
  };

  const isMonDust = mode === 'monument-stardust';
  for (let i = 0; i < nBand; i++) {
    const band = i % 3;
    if (isMonDust) {
      const y = (rand() - 0.5) * 3.9;
      let x =
        i % 2 === 0
          ? -0.35 - y * 0.36 + ((rand() + rand()) * 0.5 - 0.5) * 2.6
          : (rand() - 0.5) * 7.8;
      const z = -2.2 + rand() * 3.1;
      const tier = rand();
      const sz =
        tier < 0.76
          ? 0.85 + Math.pow(rand(), 1.5) * 1.15
          : tier < 0.94
            ? 2.80 + rand() * 2.30
            : 5.60 + Math.pow(rand(), 1.2) * 4.80;
      if (tier >= 0.76 && Math.abs(x) < 0.68 && y > -0.92 && y < 1.08 && z > -0.45) {
        x += x >= 0 ? 0.72 : -0.72;
      }
      const lum = tier < 0.76 ? 0.40 + rand() * 0.56 : 0.52 + rand() * 0.40;
      const edgeVal = tier < 0.76 ? 0.45 : tier < 0.94 ? 0.14 : 0.04;
      push(x, y, z, sz, lum, edgeVal, rand(), 2.0);
      continue;
    }
    const innerFocus = rand() < 0.52;
    const x = (rand() - 0.5) * (innerFocus ? 4.4 : 7.6);
    const baseY = band === 0 ? -0.52 : band === 1 ? 0.12 : 0.72;
    const baseZ = band === 0 ? -1.85 : band === 1 ? -0.65 : 0.72;
    const gSpread = ((rand() + rand() + rand()) / 3 - 0.5) * (innerFocus ? 1.55 : 1.75);
    const y = baseY + Math.sin(x * 0.78 + band * 2.1) * 0.26 + x * 0.12 + gSpread;
    const z = baseZ + (rand() - 0.5) * 1.15;
    const sz = 1.35 + Math.pow(rand(), 1.70) * 2.85;
    push(x, y, z, sz, 0.44 + rand() * 0.56, 0.54, rand(), 2.0);
  }

  const isMist = mode === 'mist-veil';
  const isStardustOnly = mode === 'stardust-only';
  for (let i = 0; i < nStars; i++) {
    const innerStar = mode === 'cinema' && rand() < 0.50;
    let x = (rand() - 0.5) * (isMonDust ? 7.8 : innerStar ? 4.2 : 7.2);
    const y = (rand() - 0.5) * (isMonDust ? 3.9 : innerStar ? 2.8 : 4.1);
    const z = isMonDust ? -2.2 + rand() * 3.1 : -2.4 + rand() * 4.3;
    if (isMonDust) {
      const tier = rand();
      const sz =
        tier < 0.76
          ? 0.85 + Math.pow(rand(), 1.5) * 1.15
          : tier < 0.94
            ? 2.80 + rand() * 2.30
            : 5.60 + Math.pow(rand(), 1.2) * 4.80;
      if (tier >= 0.76 && Math.abs(x) < 0.68 && y > -0.92 && y < 1.08 && z > -0.45) {
        x += x >= 0 ? 0.72 : -0.72;
      } else if (Math.abs(x) < 0.62 && Math.abs(z) < 0.80 && y > -0.20 && y < 1.15) {
        x += x >= 0 ? 0.66 : -0.66;
      }
      const lum = tier < 0.76 ? 0.40 + rand() * 0.56 : 0.52 + rand() * 0.40;
      const edgeVal = tier < 0.76 ? 0.45 : tier < 0.94 ? 0.14 : 0.04;
      push(x, y, z, sz, lum, edgeVal, rand(), 2.0);
      continue;
    }
    if (!isStardustOnly && Math.abs(x) < 0.62 && Math.abs(z) < 0.80 && y > -0.20 && y < 1.15) {
      x += x >= 0 ? 0.66 : -0.66;
    }
    const sz = isMist
      ? 0.90 + Math.pow(rand(), 2.1) * 1.55
      : isStardustOnly
        ? 0.88 + Math.pow(rand(), 2.0) * 1.65
        : 1.55 + Math.pow(rand(), 1.65) * 3.6;
    const lum = isMist
      ? 0.22 + rand() * 0.34
      : isStardustOnly
        ? 0.34 + rand() * 0.54
        : 0.58 + rand() * 0.42;
    push(x, y, z, sz, lum, isMist ? 0.25 : isStardustOnly ? 0.58 : 0.72, rand(), 2.0);
  }

  for (let i = 0; i < nBokeh; i++) {
    const isFg = mode === 'cinema' ? rand() < 0.42 : rand() < 0.14;
    const innerOrb = mode === 'cinema' && rand() < 0.52;
    let x = (rand() - 0.5) * (mode === 'gallery' ? 5.4 : innerOrb ? 4.0 : 6.8);
    const y = (rand() - 0.5) * (mode === 'gallery' ? 2.8 : innerOrb ? 2.6 : 3.7);
    const z = isFg ? 0.60 + rand() * 1.38 : -2.55 + rand() * 1.95;
    if (isFg && Math.abs(x) < 0.56 && y > 0.12 && y < 1.15) {
      x += x >= 0 ? 0.62 : -0.62;
    }
    const scaleDown = mode === 'gallery' ? 0.52 : 1.0;
    const sz = (isFg ? 11.5 + Math.pow(rand(), 1.25) * 20.5 : 8.0 + Math.pow(rand(), 1.25) * 14.5) * scaleDown;
    const lum = (mode === 'gallery' ? 0.26 : 0.56) + rand() * 0.44;
    push(x, y, z, sz, lum, isFg ? 0.90 : 0.52, rand(), 3.0);
  }

  stardustBokehFieldCache.set(key, out);
  return out;
}

function rotateEulerTS(
  x: number,
  y: number,
  z: number,
  r: StardustVec3
): [number, number, number] {
  if (Math.abs(r[0]) + Math.abs(r[1]) + Math.abs(r[2]) < 0.0001) {
    return [x, y, z];
  }
  const cx = Math.cos(r[0]);
  const sx = Math.sin(r[0]);
  const y1 = y * cx - z * sx;
  const z1 = y * sx + z * cx;
  const cy = Math.cos(r[1]);
  const sy = Math.sin(r[1]);
  const x2 = x * cy + z1 * sy;
  const z2 = -x * sy + z1 * cy;
  const cz = Math.cos(r[2]);
  const sz = Math.sin(r[2]);
  return [x2 * cz - y1 * sz, x2 * sz + y1 * cz, z2];
}

/**
 * 等粒子数分层 + 恒定同向 X 轴层流配对（Laminar Quantile Pairing）：
 * - 将点云按平滑 Y 均分为 K 个等粒子数水平切片，片内恒定按 X 升序（左对左、右对右、零奇偶翻转）；
 * - 彻底消灭 48 层离散横带与蛇形奇偶错相导致的高速动作变形横向百叶窗条纹！
 */
export function sortStardustIndicesLaminar(
  data: Float32Array,
  scale = 1,
  off: StardustVec3 = [0, 0, 0],
  slices = 28,
  rot: StardustVec3 = [0, 0, 0]
): Uint32Array {
  const n = Math.floor(data.length / 8);
  const idx = new Uint32Array(n);
  const yKeys = new Float32Array(n);
  const xVals = new Float32Array(n);
  const hasRot = Math.abs(rot[0]) + Math.abs(rot[1]) + Math.abs(rot[2]) >= 0.0001;
  for (let i = 0; i < n; i++) {
    const o = i * 8;
    let lx = data[o];
    let ly = data[o + 1];
    if (hasRot) {
      const rp = rotateEulerTS(lx, ly, data[o + 2], rot);
      lx = rp[0];
      ly = rp[1];
    }
    const wx = lx * scale + off[0];
    const wy = ly * scale + off[1];
    const seed = data[o + 6];
    yKeys[i] = wy + (seed - 0.5) * 0.042;
    xVals[i] = wx;
    idx[i] = i;
  }
  idx.sort((a, b) => yKeys[a] - yKeys[b]);

  const k = Math.max(4, Math.round(slices));
  for (let s = 0; s < k; s++) {
    const start = Math.floor((s * n) / k);
    const end = Math.floor(((s + 1) * n) / k);
    if (end - start <= 1) continue;
    const sub = idx.subarray(start, end);
    sub.sort((a, b) => xVals[a] - xVals[b]);
  }
  return idx;
}

export function buildStardustMorphPair(
  dataA: Float32Array,
  dataB: Float32Array,
  scaleA: number,
  offA: StardustVec3,
  scaleB: number,
  offB: StardustVec3,
  bokehBuf: Float32Array | null = null,
  rotA: StardustVec3 = [0, 0, 0],
  rotB: StardustVec3 = [0, 0, 0],
  bakeTransforms = true
): { primary: Float32Array; target: Float32Array } {
  const nA = Math.floor(dataA.length / 8);
  const nB = Math.floor(dataB.length / 8);
  if (nA === 0 || nB === 0) {
    const emptyLen = (bokehBuf ? Math.floor(bokehBuf.length / 8) : 0) * 8;
    const emptyA = new Float32Array(emptyLen);
    const emptyB = new Float32Array(emptyLen);
    if (bokehBuf && emptyLen > 0) {
      emptyA.set(bokehBuf.subarray(0, emptyLen));
      emptyB.set(bokehBuf.subarray(0, emptyLen));
    }
    return { primary: emptyA, target: emptyB };
  }
  const nMain = Math.max(nA, nB);
  const nBokeh = bokehBuf ? Math.floor(bokehBuf.length / 8) : 0;
  const total = nMain + nBokeh;

  const ordA = sortStardustIndicesLaminar(dataA, scaleA, offA, 28, rotA);
  const ordB = sortStardustIndicesLaminar(dataB, scaleB, offB, 28, rotB);

  const primary = new Float32Array(total * 8);
  const target = new Float32Array(total * 8);

  for (let i = 0; i < nMain; i++) {
    const ia = ordA[Math.min(nA - 1, Math.floor((i * nA) / Math.max(1, nMain)))] * 8;
    const ib = ordB[Math.min(nB - 1, Math.floor((i * nB) / Math.max(1, nMain)))] * 8;
    const o = i * 8;

    if (bakeTransforms) {
      const rpA = rotateEulerTS(dataA[ia], dataA[ia + 1], dataA[ia + 2], rotA);
      primary[o] = rpA[0] * scaleA + offA[0];
      primary[o + 1] = rpA[1] * scaleA + offA[1];
      primary[o + 2] = rpA[2] * scaleA + offA[2];
    } else {
      primary[o] = dataA[ia];
      primary[o + 1] = dataA[ia + 1];
      primary[o + 2] = dataA[ia + 2];
    }
    primary[o + 3] = dataA[ia + 3];
    primary[o + 4] = dataA[ia + 4];
    primary[o + 5] = dataA[ia + 5];
    primary[o + 6] = dataA[ia + 6];
    primary[o + 7] = dataA[ia + 7];

    if (bakeTransforms) {
      const rpB = rotateEulerTS(dataB[ib], dataB[ib + 1], dataB[ib + 2], rotB);
      target[o] = rpB[0] * scaleB + offB[0];
      target[o + 1] = rpB[1] * scaleB + offB[1];
      target[o + 2] = rpB[2] * scaleB + offB[2];
    } else {
      target[o] = dataB[ib];
      target[o + 1] = dataB[ib + 1];
      target[o + 2] = dataB[ib + 2];
    }
    target[o + 3] = dataB[ib + 3];
    target[o + 4] = dataB[ib + 4];
    target[o + 5] = dataB[ib + 5];
    target[o + 6] = dataB[ib + 6];
    target[o + 7] = dataB[ib + 7];
  }

  if (bokehBuf && nBokeh > 0) {
    primary.set(bokehBuf, nMain * 8);
    target.set(bokehBuf, nMain * 8);
  }

  return { primary, target };
}

const STARDUST_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec3 a_pos;
layout(location = 1) in float a_size;
layout(location = 2) in vec4 a_meta;
layout(location = 3) in vec3 a_posB;
layout(location = 4) in float a_sizeB;
layout(location = 5) in vec4 a_metaB;

uniform vec2 u_res;
uniform float u_time;
uniform vec3 u_camPos;
uniform vec3 u_camTarget;
uniform vec3 u_camUp;
uniform float u_hasCamUp;
uniform float u_fov;
uniform float u_roll;
uniform float u_defocus;
uniform vec3 u_worldOffset;
uniform vec3 u_worldRot;
uniform float u_worldScale;
uniform vec3 u_worldOffsetB;
uniform vec3 u_worldRotB;
uniform float u_worldScaleB;
uniform float u_isMorphMode;
uniform vec3 u_windDir;
uniform float u_windStrength;
uniform float u_emanate;
uniform float u_pointScale;
uniform float u_exposure;
uniform float u_bokehIntensity;
uniform float u_coalesce;
uniform float u_coalesceMode;
uniform float u_dissolve;
uniform float u_dissolvePersist;
uniform float u_morph;
uniform float u_morphSwirl;
uniform float u_ribbonProgress;
uniform float u_ribbonWave;
uniform float u_passMode;
uniform float u_coreWeight;
uniform float u_styleMode;
uniform vec2 u_mistRange;
uniform vec3 u_colShadow;
uniform vec3 u_colMid;
uniform vec3 u_colHighlight;
uniform vec3 u_colEmber;
uniform vec3 u_lightPos;
uniform vec3 u_lightCol;
uniform float u_lightInt;
uniform float u_lightRad;
uniform vec4 u_nightRelightA;
uniform vec4 u_nightRelightB;
uniform vec4 u_nightRelightC;
uniform vec3 u_nightHazeCol;
uniform float u_fineDetail;

out vec3 v_col;
out float v_energy;
out float v_soft;
out float v_mode;
out float v_glint;

vec3 rotateEuler(vec3 p, vec3 r) {
  if (abs(r.x) + abs(r.y) + abs(r.z) < 0.0001) return p;
  float cx = cos(r.x), sx = sin(r.x);
  p = vec3(p.x, p.y * cx - p.z * sx, p.y * sx + p.z * cx);
  float cy = cos(r.y), sy = sin(r.y);
  p = vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);
  float cz = cos(r.z), sz = sin(r.z);
  return vec3(p.x * cz - p.y * sz, p.x * sz + p.y * cz, p.z);
}

void main() {
  v_glint = 0.0;
  float lum = clamp(a_meta.x, 0.0, 1.0);
  float edge = clamp(a_meta.y, 0.0, 1.0);
  float seed = a_meta.z;
  float rawTag = a_meta.w;
  bool isStarField = rawTag > 1.5 && rawTag < 2.5;
  bool isBokehOrb = rawTag >= 2.5;
  float wisp = (isStarField || isBokehOrb) ? 0.0 : clamp(rawTag, 0.0, 1.0);
  float ptSizeBase = a_size;
  bool isCorePass = u_passMode < 0.5;

  if (isCorePass && (isStarField || isBokehOrb || wisp > 0.01)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  vec3 pos = (isStarField || isBokehOrb) ? a_pos : (rotateEuler(a_pos, u_worldRot) * u_worldScale + u_worldOffset);
  float ph = seed * 6.2831853;

  if (!isStarField && !isBokehOrb && u_isMorphMode > 0.5 && u_morph > 0.0005) {
    vec3 posB = rotateEuler(a_posB, u_worldRotB) * u_worldScaleB + u_worldOffsetB;
    float swirlMix = clamp(u_morphSwirl * 3.0, 0.0, 1.0);
    float stagger = clamp((pos.y + 1.0) * 0.18 + seed * 0.44, 0.0, 0.62) * swirlMix;
    float lm = clamp((u_morph * (1.0 + 0.48 * swirlMix) - stagger * 0.48), 0.0, 1.0);
    float m = lm * lm * (3.0 - 2.0 * lm);
    float arc = sin(m * 3.14159265);
    vec3 windArc = normalize(u_windDir + vec3(0.0001)) * (0.12 + seed * 0.26) * u_morphSwirl;
    vec3 curlArc = vec3(
      sin(pos.y * 4.2 + ph) * 0.16,
      cos(pos.x * 3.4 + ph) * 0.12 + 0.07,
      sin(pos.x * 2.8 + pos.y * 2.4 + ph) * 0.18
    ) * u_morphSwirl;
    pos = mix(pos, posB, m) + (windArc + curlArc) * arc;
    lum = mix(lum, clamp(a_metaB.x, 0.0, 1.0), m);
    edge = mix(edge, clamp(a_metaB.y, 0.0, 1.0), m);
    ptSizeBase = mix(ptSizeBase, a_sizeB, m);
    wisp = mix(wisp, clamp(a_metaB.w, 0.0, 1.0), m);
  }

  float dynFade = 1.0;
  float ribbonHeadGlow = 0.0;
  float localDissolve = 0.0;
  float peelRim = 0.0;
  float persistStarMix = 0.0;
  float partCore = u_coreWeight;

  if (isStarField || isBokehOrb) {
    float sizeNorm0 = clamp((a_size - 1.2) / 8.5, 0.0, 1.0);
    float floatAmp = isBokehOrb ? 0.065 : (0.045 + 0.075 * sizeNorm0) * (0.50 + u_windStrength * 0.65);
    float freq = 0.24 + 0.20 * fract(seed * 17.3);
    pos.x += sin(u_time * freq + ph) * floatAmp + cos(u_time * (freq * 0.61) + ph * 1.7) * floatAmp * 0.48;
    pos.y += cos(u_time * (freq * 0.83) + ph * 1.3) * floatAmp * 1.22 + sin(u_time * (freq * 0.47) + ph * 2.3) * floatAmp * 0.54;
    pos.z += sin(u_time * (freq * 0.71) + ph * 0.9) * floatAmp * 0.75;
    if (u_dissolve > 0.001) {
      vec3 windN = normalize(u_windDir + vec3(0.0001));
      float gust = pow(u_dissolve, 1.35);
      float pSpd = 0.75 + 1.35 * fract(seed * 11.3);
      float persistFlow = step(0.0005, u_dissolvePersist) * max(0.0, u_time) * 0.042 * u_dissolve;
      vec3 windFlow = windN * ((gust * 3.85 + persistFlow) * pSpd);
      vec3 gustCurl = vec3(
        sin(pos.y * 2.4 + u_time * 1.4 + ph) * 0.14,
        cos(pos.x * 2.1 - u_time * 1.1 + ph) * 0.16 + 0.10 * pSpd,
        sin(pos.x * 1.8 + pos.y * 1.9 + ph) * 0.14
      ) * u_dissolve;
      pos += windFlow + gustCurl;
      pos.x = mod(pos.x + 6.2, 12.4) - 6.2;
      pos.y = mod(pos.y + 3.2, 6.4) - 3.2;
    }
  } else {
    if (u_ribbonWave > 0.001) {
      float arcU = edge;
      float revMask = 1.0 - smoothstep(u_ribbonProgress - 0.08, u_ribbonProgress + 0.03, arcU);
      dynFade *= revMask;
      float rg = (arcU - u_ribbonProgress) / 0.055;
      ribbonHeadGlow = exp(-(rg * rg)) * step(0.02, u_ribbonProgress) * step(u_ribbonProgress, 0.99);
      float flowWave = sin(arcU * 9.5 - u_time * 2.1 + ph * 0.4) * 0.16 * u_ribbonWave;
      float swirlZ = cos(arcU * 7.2 - u_time * 1.6 + ph) * 0.18 * u_ribbonWave;
      float gustLift = sin(u_time * 0.9 + arcU * 4.0) * 0.10 * u_ribbonWave;
      pos.y += flowWave + gustLift;
      pos.z += swirlZ;
      pos.x += sin(u_time * 1.2 + arcU * 5.0) * 0.04 * u_ribbonWave;
    } else {
      float microBreath = 0.0028 * (0.4 + u_windStrength * 0.6);
      pos.x += sin(u_time * 1.15 + ph + pos.y * 2.4) * microBreath;
      pos.y += cos(u_time * 0.95 + ph * 1.2) * microBreath * 0.7;
      pos.z += sin(u_time * 0.85 + ph * 0.7) * microBreath;
    }

    if (u_coalesce < 0.999) {
      if (u_coalesceMode < 0.5) {
        // Mode 0: beam-pour — 光柱自上倾泻凝形（顺 22° 丁达尔光柱自巨石向底座丝滑垂落）
        vec3 beamAxis = normalize(vec3(-0.42, 0.96, 0.14));
        float hTop = clamp((1.10 - pos.y) / 2.15, 0.0, 1.0);
        float beamProj = clamp(0.5 - dot(pos.xy, normalize(vec2(-0.42, 0.96))) * 0.42, 0.0, 1.0);
        float waveJitter = (sin(pos.x * 5.2 + pos.z * 4.1) * 0.55 + cos(pos.y * 6.8 - pos.x * 3.7) * 0.45) * 0.035;
        float cDelay = clamp(beamProj * 0.28 + hTop * 0.08 + (1.0 - lum) * 0.06 + seed * 0.10 + waveJitter, 0.0, 0.50);
        float localC = clamp((u_coalesce - cDelay) / 0.50, 0.0, 1.0);
        float disp = pow(1.0 - localC, 2.20);

        float driftLen = (0.72 + seed * 1.45) * disp;
        float sway = (0.14 + seed * 0.34) * disp;
        vec3 beamSide = normalize(vec3(0.90, 0.40, 0.15));
        vec3 beamDepth = vec3(0.0, -0.15, 0.98);
        float swayPh = ph * 1.7 + pos.y * 2.1 - u_time * 0.9;
        pos += beamAxis * driftLen + beamSide * (cos(swayPh) * sway) + beamDepth * (sin(swayPh * 1.13) * sway * 0.85);

        partCore = smoothstep(0.74, 0.98, localC) * u_coreWeight;
        float swirlAtten = mix(1.0, 0.42, smoothstep(0.03, 0.48, disp));
        float sg = (localC - 0.80) / 0.11;
        float settleGleam = exp(-(sg * sg)) * 0.18 * (1.0 - smoothstep(0.94, 1.0, u_coalesce));
        dynFade *= mix(0.42, 1.0, smoothstep(0.0, 0.72, localC)) * swirlAtten * (1.0 + settleGleam);
      } else if (u_coalesceMode < 1.5) {
        // Mode 1: spiral-vortex — 星河螺旋向心卷聚（由中心躯干向外同向旋臂收拢，无水平/斜向扫描缝）
        float radialNorm = clamp(length(pos.xy - vec2(0.0, 0.08)) / 1.18, 0.0, 1.0);
        float waveJitter = sin(pos.x * 4.4 + pos.y * 3.8 + pos.z * 4.2) * 0.030;
        float cDelay = clamp(radialNorm * 0.24 + (1.0 - lum) * 0.06 + seed * 0.20 + waveJitter, 0.0, 0.48);
        float localC = clamp((u_coalesce - cDelay) / 0.52, 0.0, 1.0);
        float disp = pow(1.0 - localC, 2.15);

        float ang = disp * (2.6 + seed * 1.45) + disp * sin(u_time * 0.45 + ph) * 0.14;
        float ca = cos(ang);
        float sa = sin(ang);
        vec2 rotXZ = vec2(pos.x * ca - pos.z * sa, pos.x * sa + pos.z * ca);
        float armAng = atan(pos.y - 0.05, pos.x + 0.0001) + disp * 2.4 + (seed - 0.5) * 1.4;
        float outR = (0.52 + seed * 1.35) * disp;
        pos.x = rotXZ.x + cos(armAng) * outR;
        pos.z = rotXZ.y + sin(armAng) * outR * 0.85;
        pos.y += sin(armAng * 1.3 + ph) * (0.28 + seed * 0.62) * disp;

        partCore = smoothstep(0.74, 0.98, localC) * u_coreWeight;
        float swirlAtten = mix(1.0, 0.40, smoothstep(0.03, 0.46, disp));
        dynFade *= mix(0.45, 1.0, smoothstep(0.0, 0.70, localC)) * swirlAtten;
      } else if (u_coalesceMode < 2.5) {
        // Mode 2: wind-carve — 山风金沙逆风雕琢（场九飘散的镜像前奏：金沙沿 -windN 自左下层流浮雕塑形）
        vec3 windN = normalize(u_windDir + vec3(0.0001));
        float w1 = sin(pos.y * 4.6 + pos.x * 2.8 + pos.z * 3.2);
        float w2 = cos(pos.y * 9.8 - pos.x * 5.8 + pos.z * 4.8);
        float w3 = sin(pos.x * 13.5 + pos.y * 12.0);
        float organicW = (w1 * 0.50 + w2 * 0.30 + w3 * 0.20) * 0.5 + 0.5;
        float uAlong = clamp(0.5 + dot(pos.xy, normalize(windN.xy)) * 0.42, 0.0, 1.0);
        float cDelay = clamp(uAlong * 0.28 + organicW * 0.12 + seed * 0.10, 0.0, 0.50);
        float localC = clamp((u_coalesce - cDelay) / 0.50, 0.0, 1.0);
        float disp = pow(1.0 - localC, 2.20);

        float strandId = floor((pos.y + 1.2) * 4.5 + organicW * 2.0);
        float strandPh = strandId * 1.41 - u_time * 0.85;
        vec3 sandArrival = -windN * (0.95 + 1.45 * pow(seed, 0.82)) * disp;
        vec3 sandEddy = vec3(
          sin(pos.y * 3.2 + strandPh + ph * 0.5) * 0.24,
          cos(pos.x * 2.8 - strandPh + ph * 0.5) * 0.22 - 0.12 * disp,
          sin(pos.x * 2.4 + pos.y * 2.6 + ph) * 0.36
        ) * disp;
        pos += sandArrival + sandEddy;

        partCore = smoothstep(0.75, 0.98, localC) * u_coreWeight;
        float swirlAtten = mix(1.0, 0.42, smoothstep(0.03, 0.48, disp));
        float carveOff = (localC - 0.82) / 0.10;
        float carveGleam = exp(-(carveOff * carveOff)) * 0.16 * (1.0 - smoothstep(0.94, 1.0, u_coalesce));
        dynFade *= mix(0.44, 1.0, smoothstep(0.0, 0.70, localC)) * swirlAtten * (1.0 + carveGleam);
      } else if (u_coalesceMode < 3.5) {
        // Mode 3: mist-reveal — 柔光星雾显影 · 光学推焦（克制博物馆纪录片风：高光脊线先浮现，极轻呼吸微漂，无散乱飞粒）
        float brightFirst = 1.0 - clamp(lum * 0.72 + edge * 0.28, 0.0, 1.0);
        float waveJitter = sin(pos.x * 4.0 + pos.y * 3.5 + pos.z * 4.0) * 0.025;
        float cDelay = clamp(0.20 + brightFirst * 0.26 + seed * 0.10 + waveJitter, 0.18, 0.58);
        float localC = clamp((u_coalesce - cDelay) / 0.42, 0.0, 1.0);
        float disp = pow(1.0 - localC, 2.0);

        vec3 mistDrift = vec3(
          sin(pos.y * 3.1 + ph + u_time * 0.65) * 0.09,
          (0.06 + seed * 0.12) + cos(pos.x * 2.8 + ph - u_time * 0.55) * 0.05,
          sin(pos.x * 2.4 + pos.y * 2.2 + ph) * 0.08
        ) * disp;
        pos += mistDrift;

        partCore = smoothstep(0.48, 0.95, localC) * u_coreWeight;
        float revealAlpha = smoothstep(0.0, 0.78, localC);
        dynFade *= revealAlpha * mix(0.68, 1.0, smoothstep(0.20, 0.92, localC));
      } else {
        // Mode 4: cinema21 — 经典饱满金色光束星涡 + 2.2s 全身等亮收实
        float vLin = clamp(u_coalesce / 0.78, 0.0, 1.0);
        float vortexU = 1.0 - pow(1.0 - vLin, 2.35);
        float cDelay = clamp((pos.y + 1.15) * 0.22 + seed * 0.26, 0.0, 0.45);
        float localC = clamp((vortexU - cDelay) / max(0.05, 1.0 - cDelay), 0.0, 1.0);
        float sC = localC * localC * (3.0 - 2.0 * localC);
        float invC = 1.0 - sC;
        float ang = invC * (2.6 + seed * 2.8);
        float ca = cos(ang);
        float sa = sin(ang);
        vec2 rotXZ = vec2(pos.x * ca - pos.z * sa, pos.x * sa + pos.z * ca);
        pos.x = mix(pos.x, rotXZ.x + cos(ph * 2.1) * 0.55 * invC, invC);
        pos.z = mix(pos.z, rotXZ.y + sin(ph * 1.7) * 0.55 * invC, invC);
        pos.y += invC * (0.35 + (seed - 0.35) * 0.95);

        float solidDelay = seed * 0.16;
        float solidT = clamp((u_coalesce - (0.52 + solidDelay)) / 0.30, 0.0, 1.0);
        float solidU = smoothstep(0.0, 1.0, solidT);
        partCore = solidU * smoothstep(0.76, 0.99, localC) * u_coreWeight;
        float introGate = smoothstep(0.0, 0.16, u_coalesce);
        dynFade *= introGate * (0.28 + 0.72 * localC);
      }
    }

    if (u_dissolve > 0.001) {
      vec3 windN = normalize(u_windDir + vec3(0.0001));
      // 有机多频 3D 波浪侵蚀前沿：不再像直尺斜切，而是自顶部与背风侧一缕缕层流剥离成旋涡金沙丝带
      float wWave1 = sin(pos.y * 4.8 + pos.x * 2.6 + pos.z * 3.4);
      float wWave2 = cos(pos.y * 10.6 - pos.x * 6.4 + pos.z * 5.2);
      float wWave3 = sin(pos.x * 15.0 + pos.y * 13.5);
      float organicNoise = (wWave1 * 0.50 + wWave2 * 0.30 + wWave3 * 0.20) * 0.5 + 0.5;

      float windSign = windN.x >= 0.0 ? 1.0 : -1.0;
      float uAlong = clamp(0.5 - (pos.x * windSign) / 1.15, 0.0, 1.0);
      float uTop = clamp((1.15 - pos.y) / 2.15, 0.0, 1.0);
      float windOrder = clamp(
        uAlong * 0.40 +
        uTop * 0.30 +
        organicNoise * 0.22 +
        seed * 0.08,
        0.0,
        1.0
      );
      float localD = clamp((u_dissolve * 1.72 - windOrder * 0.92) / 0.80, 0.0, 1.0);
      localDissolve = localD;
      float pr = (localD - 0.085) / 0.085;
      peelRim = exp(-(pr * pr)) * smoothstep(0.0, 0.025, localD);

      float dAccel = pow(localD, 1.55);
      float dDrift = pow(localD, 1.15);
      float strandId = floor((pos.y + 1.2) * 5.2 + organicNoise * 2.4);
      float strandPhase = strandId * 1.37 + u_time * 0.92;
      vec3 baseWind = windN * (0.55 + 0.95 * pow(seed, 0.75));
      vec3 curlEddy = vec3(
        sin(pos.y * 3.4 - u_time * 1.45 + strandPhase) * 0.24 + cos(dDrift * 5.0 + ph) * 0.14,
        cos(pos.x * 2.8 + u_time * 1.10 + strandPhase) * 0.22 + sin(dDrift * 4.2 + pos.y * 2.5) * 0.18 + dAccel * 0.65,
        sin(pos.x * 2.5 - pos.y * 2.9 + u_time * 1.20 + ph * 0.6) * 0.38
      );
      vec3 blownPos = pos + baseWind * dAccel * 3.15 + curlEddy * dDrift;
      float isPersistStar = step(0.0005, u_dissolvePersist) * step(1.0 - clamp(u_dissolvePersist, 0.0, 0.08), fract(seed * 53.71));
      if (isPersistStar > 0.5) {
        float skyMix = smoothstep(0.32, 0.96, localD);
        persistStarMix = skyMix;
        // 去线性相关三维哈希，彻底根除单种子线性乘法导致的斜向星链条纹
        float hx = fract(sin(seed * 127.13 + a_pos.x * 31.71 + a_pos.y * 17.37) * 43758.5453);
        float hy = fract(sin(seed * 269.51 + a_pos.y * 41.33 + a_pos.z * 23.19) * 28461.3719);
        float hz = fract(sin(seed * 419.27 + a_pos.x * 19.17 - a_pos.z * 37.73) * 19283.7461);
        float hSpd = fract(sin(seed * 613.41 + a_pos.x * 11.9 - a_pos.y * 29.3) * 15731.743);
        vec3 skyAnchor = vec3(
          (hx - 0.5) * 11.4,
          (hy - 0.5) * 6.0,
          -1.8 + hz * 3.2
        );
        vec3 starFlow = vec3(0.072, 0.036, 0.0) * max(0.0, u_time) * (0.45 + 0.75 * hSpd);
        vec3 skyPos = skyAnchor + starFlow;
        skyPos.x = mod(skyPos.x + 5.8, 11.6) - 5.8;
        skyPos.y = mod(skyPos.y + 3.1, 6.2) - 3.1;
        pos = mix(blownPos, skyPos, skyMix);
        dynFade *= mix(1.0, 0.36 + 0.54 * pow(hSpd, 0.75), skyMix);
      } else {
        pos = blownPos;
        dynFade *= (1.0 - smoothstep(0.62, 1.0, localD));
      }
    }
  }

  float wispFade = 1.0;
  if (wisp > 0.01) {
    float flowPhase = fract(wisp + u_time * (0.028 + seed * 0.024) * (0.45 + u_windStrength));
    float travel = pow(flowPhase, 1.18) * (0.42 + u_windStrength * 0.64);
    vec3 radialDrift = vec3(
      cos(ph * 1.9 + pos.y * 2.5) * 0.16,
      sin(ph * 1.3 + pos.x * 2.2) * 0.12 + flowPhase * 0.16,
      sin(ph * 2.3 + pos.y * 1.8) * 0.14
    );
    pos += u_windDir * travel + radialDrift * flowPhase;
    wispFade = smoothstep(0.0, 0.12, flowPhase) * (1.0 - smoothstep(0.42, 1.0, flowPhase)) * smoothstep(0.0, 0.12, u_windStrength);
  }

  float lowerFade = 1.0;
  if (!isStarField && !isBokehOrb && persistStarMix <= 0.001 && u_mistRange.y > u_mistRange.x) {
    float lf = smoothstep(u_mistRange.x, u_mistRange.y, pos.y);
    if (u_styleMode > 11.5) {
      // monument-c1 底座专属柔和羽化消融：归零彻底无 5% 噪点残留，极轻微顺风山雾抬升
      float drift = (1.0 - lf) * (0.010 + fract(seed * 17.3) * 0.036);
      pos.x += u_windDir.x * drift * (0.25 + u_windStrength * 0.25);
      pos.y += drift * 0.08;
      lowerFade = lf * lf;
    } else {
      float drift = (1.0 - lf) * (0.03 + fract(seed * 17.3) * 0.11);
      pos.x += u_windDir.x * drift * (0.3 + u_windStrength * 0.5);
      pos.y -= drift * 0.18;
      lowerFade = mix(0.05, 1.0, lf * lf);
    }
  }

  float styleHash = fract(sin(seed * 91.73 + a_pos.x * 19.1 + a_pos.y * 27.3) * 43758.5453);
  float isTrailParticle = 0.0;
  float emanHash = fract(sin(seed * 173.17 + a_pos.x * 41.3 + a_pos.y * 59.7) * 43758.5453);
  float isEmanateDot = 0.0;
  float emanatePhase = 0.0;
  float emanateFade = 0.0;
  if (
    u_emanate > 0.01 &&
    !isCorePass &&
    !isStarField &&
    !isBokehOrb &&
    wisp <= 0.01 &&
    u_ribbonWave <= 0.001 &&
    persistStarMix <= 0.001 &&
    u_coalesce > 0.72 &&
    u_dissolve < 0.35 &&
    lowerFade > 0.25 &&
    emanHash > 0.9932 &&
    (edge > 0.22 || lum > 0.54)
  ) {
    isEmanateDot = 1.0;
    float eSpeed = 0.056 + 0.048 * fract(seed * 13.7);
    emanatePhase = fract(seed * 9.31 + u_time * eSpeed);
    float eDist = pow(emanatePhase, 1.12) * (0.22 + 0.58 * fract(seed * 29.1)) * u_emanate;
    vec3 rawEDir = u_windDir + vec3(0.0, 0.38, 0.0);
    float eDirLen = length(rawEDir);
    vec3 eDir = eDirLen > 1e-5 ? (rawEDir / eDirLen) : vec3(0.0, 1.0, 0.0);
    vec3 eCurl = vec3(
      sin(a_pos.y * 4.5 + ph + u_time * 0.95) * 0.046,
      cos(a_pos.x * 3.8 + ph - u_time * 0.80) * 0.036 + eDist * 0.20,
      sin(a_pos.z * 4.2 + ph + u_time * 0.70) * 0.040
    ) * smoothstep(0.0, 0.55, emanatePhase);
    pos += eDir * eDist + eCurl;
    emanateFade =
      smoothstep(0.0, 0.12, emanatePhase) *
      (1.0 - smoothstep(0.46, 1.0, emanatePhase)) *
      smoothstep(0.72, 0.98, u_coalesce) *
      (1.0 - smoothstep(0.0, 0.35, u_dissolve));
  }
  if (!isCorePass && !isStarField && !isBokehOrb && wisp <= 0.01 && u_ribbonWave <= 0.001 && persistStarMix <= 0.001) {
    bool isRimDisperse = (u_styleMode > 2.5 && u_styleMode < 3.5) || (u_styleMode > 7.5 && u_styleMode < 8.5) || (u_styleMode > 9.5 && u_styleMode < 11.5);
    bool isMonumentRim = u_styleMode > 11.5;
    bool isWindSwirl = (u_styleMode > 6.5 && u_styleMode < 7.5) || (u_styleMode > 8.5 && u_styleMode < 9.5);
    if (isRimDisperse) {
      pos += u_windDir * smoothstep(0.35, 0.85, edge) * 0.015 * (0.4 + 0.6 * styleHash);
    } else if (isMonumentRim) {
      pos += u_windDir * smoothstep(0.52, 0.92, edge) * 0.012 * (0.4 + 0.6 * styleHash);
    } else if (isWindSwirl) {
      float edgeMin = u_styleMode > 8.5 ? 0.30 : 0.26;
      float edgeMax = u_styleMode > 8.5 ? 0.80 : 0.78;
      float hashCut = u_styleMode > 8.5 ? 0.78 : 0.80;
      if (step(hashCut, styleHash) * smoothstep(edgeMin, edgeMax, edge) > 0.5) {
        isTrailParticle = 1.0;
        float tPhase = fract(seed * 7.3 + u_time * 0.14);
        float distW = (u_styleMode > 8.5 ? 0.035 : 0.04) + (u_styleMode > 8.5 ? 0.085 : 0.09) * tPhase;
        vec3 windDirN = normalize(u_windDir + vec3(0.0001));
        vec3 eddy = vec3(
          sin(a_pos.y * 5.2 + ph + u_time * 1.1) * 0.018,
          cos(a_pos.x * 4.8 + ph - u_time * 0.9) * 0.014 + distW * 0.25,
          sin(a_pos.z * 4.4 + ph) * 0.018
        ) * smoothstep(0.0, 0.65, tPhase);
        pos += windDirN * distW + eddy;
      }
    }
  }

  vec3 ro = u_camPos;
  vec3 diffCam = u_camTarget - ro;
  float camDist = length(diffCam);
  vec3 fwd = camDist > 1e-6 ? (diffCam / camDist) : vec3(0.0, 0.0, -1.0);

  vec3 right0 = vec3(1.0, 0.0, 0.0);
  vec3 up0 = vec3(0.0, 1.0, 0.0);
  bool usedHint = false;
  if (u_hasCamUp > 0.5 && dot(u_camUp, u_camUp) > 1e-6) {
    vec3 uOrtho = u_camUp - fwd * dot(u_camUp, fwd);
    float uLen = length(uOrtho);
    if (uLen > 1e-5) {
      vec3 uNorm = uOrtho / uLen;
      vec3 rVec = cross(fwd, uNorm);
      float rLen = length(rVec);
      if (rLen > 1e-5) {
        right0 = rVec / rLen;
        up0 = normalize(cross(right0, fwd));
        usedHint = true;
      }
    }
  }
  if (!usedHint) {
    float ay = abs(fwd.y);
    float tPole = smoothstep(0.85, 0.995, ay);
    float hMax = max(abs(fwd.x), abs(fwd.z));
    float poleSign = fwd.y <= 0.0 ? 1.0 : -1.0;
    vec2 hDir = hMax > 1e-12 ? normalize(fwd.xz / hMax) : vec2(0.0, fwd.y <= 0.0 ? -1.0 : 1.0);
    vec3 poleDir = hMax > 1e-12
      ? vec3(poleSign * hDir.x, 0.0, poleSign * hDir.y)
      : vec3(0.0, 0.0, fwd.y <= 0.0 ? -1.0 : 1.0);
    vec3 worldUp = normalize(vec3(poleDir.x * tPole, 1.0 - tPole, poleDir.z * tPole));
    vec3 rc = cross(fwd, worldUp);
    if (dot(rc, rc) < 1e-6) rc = vec3(1.0, 0.0, 0.0);
    right0 = normalize(rc);
    up0 = normalize(cross(right0, fwd));
  }
  float effRoll = u_roll;
  float cr = cos(effRoll);
  float sr = sin(effRoll);
  vec3 right = right0 * cr + up0 * sr;
  vec3 up = -right0 * sr + up0 * cr;

  vec3 rel = pos - ro;
  float dz = dot(rel, fwd);
  if (dz <= 0.18) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  float aspect = u_res.x / max(1.0, u_res.y);
  float px = (dot(rel, right) * (u_fov / dz)) / aspect;
  float py = (dot(rel, up) * (u_fov / dz));
  float ndcZ = clamp((dz - 0.1) / 24.0, 0.0, 1.0) * 2.0 - 1.0;

  float coc = clamp(abs(dz - camDist) / 1.55, 0.0, 1.0);
  float twRate = (isStarField || isBokehOrb) ? (0.85 + fract(seed * 7.1) * 0.85) : (1.5 + fract(seed * 7.1) * 1.5);
  float twinkle = 0.84 + 0.16 * sin(u_time * twRate + ph);
  float resScale = min(u_res.x / 1920.0, u_res.y / 1080.0);

  float nrStr = (!isStarField && !isBokehOrb && wisp <= 0.01 && u_ribbonWave <= 0.001 && persistStarMix <= 0.001)
    ? clamp(u_nightRelightA.x, 0.0, 1.0)
    : 0.0;
  float nrLitSide = 0.5;
  float nrDirMul = 1.0;
  float nrVertMul = 1.0;
  float nrRimGate = 1.0;
  float nrMode = 0.0;
  float nrYNorm = 0.5;
  if (nrStr > 0.01) {
    float xNorm = clamp((a_pos.x - u_nightRelightB.x) / max(0.05, u_nightRelightB.y), -1.0, 1.0);
    float yNorm = clamp((a_pos.y - u_nightRelightB.z) / max(0.10, u_nightRelightB.w - u_nightRelightB.z), 0.0, 1.0);
    nrYNorm = yNorm;
    nrMode = u_nightRelightC.w;
    nrLitSide = smoothstep(-0.78, 0.62, xNorm * u_nightRelightC.x);
    nrDirMul = mix(1.0, mix(1.0 - clamp(u_nightRelightA.y, 0.0, 0.80), 1.04, nrLitSide), nrStr);
    nrVertMul = mix(1.0, mix(1.0 - clamp(u_nightRelightA.z, 0.0, 0.78), 1.0, smoothstep(0.04, 0.56, yNorm)), nrStr);
    float rimRaw = (0.12 + 0.88 * nrLitSide) * smoothstep(0.08, 0.46, yNorm);
    nrRimGate = mix(1.0, mix(1.0, 0.05 + 0.42 * rimRaw, clamp(u_nightRelightA.w, 0.0, 1.0)), nrStr);
  }

  if (isCorePass) {
    float solidDissolveMask = 1.0 - smoothstep(0.015, 0.14, localDissolve);
    float keepProb = lowerFade * solidDissolveMask;
    if (u_styleMode > 0.5 && u_styleMode < 1.5) {
      // 方向 A（空灵微米星尘）：仅保留 18% 极稀疏深透暗底防背面穿帮，充分透气
      if (styleHash > 0.18) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    } else if (u_styleMode > 2.5 && u_styleMode < 3.5) {
      // 方向 C（暗金实芯 + 边缘星散）：外轮廓边缘与最深暗部稀疏化，彻底瓦解贴纸轮廓
      float coreKeepC = clamp(smoothstep(0.18, 0.52, lum) * (1.0 - smoothstep(0.36, 0.78, edge) * 0.88), 0.04, 0.92);
      if (styleHash > coreKeepC) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    } else if (u_styleMode >= 3.5 && u_styleMode < 7.5) {
      float coreKeepAPlus = u_styleMode < 4.5 ? 0.24 : (u_styleMode < 5.5 ? 0.34 : (u_styleMode < 6.5 ? 0.28 : 0.26));
      if (styleHash > coreKeepAPlus) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    } else if (u_styleMode >= 7.5) {
      float coreKeepCPlus = 0.9;
      if (u_styleMode < 8.5) {
        coreKeepCPlus = clamp(
          smoothstep(0.16, 0.48, lum) * (1.0 - smoothstep(mix(0.40, 0.50, nrStr), mix(0.82, 0.90, nrStr), edge) * mix(0.82, 0.46, nrStr)),
          0.06,
          0.94
        );
        if (nrStr > 0.01) {
          if (nrMode >= 1.5 && nrMode < 2.5) {
            // 流派 ②（空灵微米星尘）：仅保留 20% 极稀疏深暗核防穿帮，彻底释放通透星尘感
            coreKeepCPlus = clamp(0.20 * smoothstep(0.12, 0.55, lum), 0.04, 0.24);
          } else if (nrMode >= 3.5 && nrMode < 4.5) {
            // 流派 ④（东方水墨青铜）：外缘像宣纸淡墨柔和羽化
            coreKeepCPlus *= (1.0 - smoothstep(0.34, 0.84, edge) * 0.52);
          }
        }
      } else if (u_styleMode < 9.5) {
        coreKeepCPlus = clamp(smoothstep(0.18, 0.52, lum) * (1.0 - smoothstep(0.34, 0.76, edge) * 0.88), 0.04, 0.92);
      } else if (u_styleMode < 10.5) {
        coreKeepCPlus = clamp(smoothstep(0.16, 0.50, lum) * (1.0 - smoothstep(0.38, 0.80, edge) * 0.84), 0.05, 0.93);
      } else if (u_styleMode < 11.5) {
        coreKeepCPlus = clamp(smoothstep(0.24, 0.58, lum) * (1.0 - smoothstep(0.28, 0.70, edge) * 0.92), 0.02, 0.80);
      } else {
        // monument-c1（典藏高精暗金雕塑）：实体与暗缝 100% 实密零黑孔；纯光点模式仅写入不可见深度遮挡壁
        coreKeepCPlus = (nrStr > 0.01 && nrMode >= 15.5) ? 1.0 : clamp(1.0 - smoothstep(0.72, 0.98, edge) * 0.36, 0.64, 1.0);
      }
      if (styleHash > coreKeepCPlus) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    }
    if (partCore < 0.015 || keepProb < 0.03 || fract(seed * 73.17) > keepProb) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    float settleZBias = (1.0 - partCore) * 0.015;
    gl_Position = vec4(px, py, clamp(ndcZ + settleZBias, -0.999, 0.999), 1.0);

    float lightBoost = 0.0;
    if (u_lightInt > 0.001) {
      float ld = length(pos - u_lightPos);
      lightBoost = exp(-ld / max(0.08, u_lightRad)) * u_lightInt;
    }
    float rawSize = ptSizeBase * u_pointScale * resScale * (3.15 / dz);
    float expScale = clamp(u_exposure, 0.40, 1.35);
    vec3 coreCol;
    float coreEnergy = clamp(0.96 * partCore, 0.0, 0.96);
    if (u_styleMode < 0.5) {
      coreCol = mix(u_colShadow * 0.44, u_colMid * 0.72, smoothstep(0.14, 0.80, lum));
      coreCol += u_colHighlight * smoothstep(0.54, 1.0, lum) * 0.34;
      coreCol += u_lightCol * lightBoost * (0.08 + 0.24 * lum);
      coreCol *= expScale;
      gl_PointSize = clamp(rawSize * 1.92, 2.85, 7.2);
    } else if (u_styleMode < 1.5) {
      coreCol = u_colShadow * 0.14 * expScale;
      gl_PointSize = clamp(rawSize * 1.12, 1.4, 3.0);
      coreEnergy = 0.18 * partCore;
    } else if (u_styleMode < 2.5) {
      float sLum = pow(max(lum, 0.0), 1.95);
      coreCol = mix(u_colShadow * 0.10, u_colMid * 0.38, smoothstep(0.08, 0.78, sLum));
      coreCol += u_colHighlight * smoothstep(0.56, 0.96, lum) * 0.38;
      coreCol += u_lightCol * lightBoost * (0.03 + 0.28 * sLum);
      coreCol *= expScale;
      gl_PointSize = clamp(rawSize * 1.92, 2.85, 7.2);
    } else if (u_styleMode < 3.5) {
      float sLum = pow(max(lum, 0.0), 1.75);
      coreCol = mix(u_colShadow * 0.12, u_colMid * 0.46, smoothstep(0.10, 0.80, sLum));
      coreCol += u_colHighlight * smoothstep(0.54, 0.96, lum) * 0.36;
      coreCol += u_lightCol * lightBoost * (0.04 + 0.28 * sLum);
      coreCol *= expScale;
      gl_PointSize = clamp(rawSize * 1.72, 2.2, 6.2);
    } else if (u_styleMode < 4.5) {
      coreCol = u_colShadow * 0.18 * expScale;
      gl_PointSize = clamp(rawSize * 1.18, 1.5, 3.3);
      coreEnergy = 0.22 * partCore;
    } else if (u_styleMode < 5.5) {
      coreCol = u_colShadow * 0.22 * expScale;
      gl_PointSize = clamp(rawSize * 1.24, 1.6, 3.6);
      coreEnergy = 0.26 * partCore;
    } else if (u_styleMode < 6.5) {
      coreCol = vec3(0.04, 0.07, 0.12) * expScale;
      gl_PointSize = clamp(rawSize * 1.20, 1.5, 3.4);
      coreEnergy = 0.24 * partCore;
    } else if (u_styleMode < 7.5) {
      coreCol = u_colShadow * 0.20 * expScale;
      gl_PointSize = clamp(rawSize * 1.18, 1.5, 3.3);
      coreEnergy = 0.23 * partCore;
    } else if (u_styleMode < 8.5) {
      // C1：典藏暗金精修（面部微提亮 + 细腻边缘）
      float sLum = pow(max(lum, 0.0), 1.58);
      coreCol = mix(u_colShadow * 0.14, u_colMid * 0.56, smoothstep(0.08, 0.78, sLum));
      coreCol += u_colHighlight * smoothstep(0.50, 0.94, lum) * 0.44;
      coreCol += u_lightCol * lightBoost * (0.05 + 0.30 * sLum);
      coreCol *= expScale;
      gl_PointSize = clamp(rawSize * 1.78, 2.3, 6.4);
    } else if (u_styleMode < 9.5) {
      // C2：暗金实芯 + 旋流风缕
      float sLum = pow(max(lum, 0.0), 1.68);
      coreCol = mix(u_colShadow * 0.12, u_colMid * 0.50, smoothstep(0.10, 0.80, sLum));
      coreCol += u_colHighlight * smoothstep(0.52, 0.96, lum) * 0.40;
      coreCol += u_lightCol * lightBoost * (0.04 + 0.28 * sLum);
      coreCol *= expScale;
      gl_PointSize = clamp(rawSize * 1.70, 2.2, 6.0);
    } else if (u_styleMode < 10.5) {
      // C3：冷月银蓝暗影 / 暖金受光面双色暗铜
      vec3 coolShadow = mix(u_colShadow * 0.10, vec3(0.04, 0.08, 0.15), 0.65);
      float sLum = pow(max(lum, 0.0), 1.65);
      coreCol = mix(coolShadow, u_colMid * 0.50, smoothstep(0.10, 0.78, sLum));
      coreCol += u_colHighlight * smoothstep(0.52, 0.96, lum) * 0.40;
      coreCol += u_lightCol * lightBoost * (0.04 + 0.28 * sLum);
      coreCol *= expScale;
      gl_PointSize = clamp(rawSize * 1.74, 2.2, 6.2);
    } else if (u_styleMode < 11.5) {
      // C4：半透星雾暗金（轻实体核心）
      float sLum = pow(max(lum, 0.0), 1.60);
      coreCol = mix(u_colShadow * 0.12, u_colMid * 0.46, smoothstep(0.12, 0.80, sLum));
      coreCol += u_colHighlight * smoothstep(0.54, 0.96, lum) * 0.36;
      coreCol += u_lightCol * lightBoost * (0.04 + 0.26 * sLum);
      coreCol *= expScale;
      gl_PointSize = clamp(rawSize * 1.48, 1.8, 4.8);
      coreEnergy = 0.64 * partCore;
    } else {
      // monument-c1：典藏高精暗金雕塑（夜戏/细雕高密度雕塑自动缩细点径至 1.60–2.85px，彻底保全 1px 级别五官刻画！）
      bool isFineDetailOnly = u_fineDetail > 0.5 && nrStr <= 0.01;
      float sLum = pow(max(lum, 0.0), isFineDetailOnly ? 1.56 : 1.44);
      coreCol = mix(u_colShadow * 0.22, u_colMid * 0.66, smoothstep(0.06, 0.80, sLum));
      coreCol += u_colHighlight * (smoothstep(0.46, 0.94, lum) * 0.44 + smoothstep(0.32, 0.86, edge) * (isFineDetailOnly ? (0.02 + 0.06 * lum) : (0.06 + 0.14 * lum)));
      coreCol += u_lightCol * lightBoost * (0.06 + 0.30 * sLum);
      coreCol *= expScale;
      bool isPureDotWall = nrStr > 0.01 && nrMode >= 15.5;
      bool isFineNightSculpt = (nrStr > 0.01 && nrMode >= 10.5 && nrMode < 15.5) || u_fineDetail > 0.5;
      gl_PointSize = isPureDotWall
        ? clamp(rawSize * 1.48, 2.20, 3.80)
        : isFineNightSculpt
          ? clamp(rawSize * (isFineDetailOnly ? 1.32 : 1.26), 1.60, isFineDetailOnly ? 2.85 : 2.75)
          : clamp(rawSize * 1.92, 2.80, 7.2);
      if (u_mistRange.y > u_mistRange.x) {
        coreCol *= mix(0.28, 1.0, smoothstep(0.05, 0.80, lowerFade));
        coreEnergy *= smoothstep(0.08, 0.85, lowerFade);
        gl_PointSize *= mix(0.62, 1.0, sqrt(clamp(lowerFade, 0.0, 1.0)));
      }
    }

    if (nrStr > 0.01) {
      float hiSoft = clamp(u_nightRelightC.y, 0.0, 1.0);
      float nrSLum = pow(max(lum, 0.0), 1.48);
      vec3 nrCol;
      if (nrMode < 0.5) {
        nrCol = mix(u_colShadow * 0.24, u_colMid * 0.54, smoothstep(0.08, 0.82, nrSLum));
        nrCol += u_colHighlight * smoothstep(0.56, 0.98, lum) * (0.20 * (1.0 - 0.58 * hiSoft) + 0.13 * nrLitSide);
        nrCol += u_lightCol * lightBoost * (0.04 + 0.24 * nrSLum) * (0.30 + 0.70 * nrLitSide);
        nrCol *= expScale * nrDirMul * nrVertMul;
        nrCol = nrCol / (1.0 + nrCol * (0.58 * hiSoft));
        float hazeAmt = clamp(u_nightRelightC.z, 0.0, 0.45) * (1.0 - 0.65 * smoothstep(0.22, 0.82, lum * nrDirMul * nrVertMul));
        hazeAmt *= mix(1.30, 0.65, nrLitSide);
        nrCol = mix(nrCol, u_nightHazeCol, clamp(hazeAmt, 0.0, 0.45));
      } else if (nrMode < 1.5) {
        // 流派 ①：电影实拍冷蓝月影 × 炽烈局部火光（深钴蓝夜影 + 鲜明冷暖双色温大片感）
        float cL = pow(max(lum, 0.0), 1.72);
        nrCol = mix(vec3(0.006, 0.016, 0.044), vec3(0.13, 0.26, 0.48), smoothstep(0.08, 0.84, cL));
        nrCol += vec3(0.54, 0.76, 1.00) * smoothstep(0.54, 0.96, lum) * 0.28;
        nrCol += u_lightCol * lightBoost * (0.14 + 0.70 * cL) * (0.42 + 0.58 * nrLitSide);
        nrCol *= max(0.84, expScale * 1.12) * nrDirMul * nrVertMul;
        nrCol = nrCol / (1.0 + nrCol * 0.38);
      } else if (nrMode < 2.5) {
        // 流派 ②：空灵微米星尘（仅深靛半透阴影底，主体交由 Pass 1B 晶莹微米星粒塑形）
        nrCol = vec3(0.012, 0.026, 0.056) * expScale * nrVertMul;
        coreEnergy *= 0.44;
        gl_PointSize *= 0.74;
      } else if (nrMode < 3.5) {
        // 流派 ③：暗夜黑金浮雕（深邃墨黑实体剪影 × 刀刻高反差受光面）
        float oL = pow(max(lum, 0.0), 2.30);
        nrCol = mix(vec3(0.004, 0.008, 0.018), vec3(0.075, 0.115, 0.175), smoothstep(0.12, 0.86, oL));
        nrCol += vec3(0.45, 0.64, 0.88) * smoothstep(0.68, 0.98, lum) * 0.22;
        nrCol += u_lightCol * lightBoost * (0.04 + 0.56 * oL) * (0.28 + 0.72 * nrLitSide);
        nrCol *= max(0.86, expScale * 1.15) * nrDirMul * nrVertMul;
        nrCol = nrCol / (1.0 + nrCol * 0.34);
      } else if (nrMode < 4.5) {
        // 流派 ④：东方水墨青黛（松烟墨绿深缝 × 宋画石青玉绿中间调 × 温润宣纸米白）
        float iL = pow(max(lum, 0.0), 1.54);
        nrCol = mix(vec3(0.008, 0.022, 0.024), vec3(0.14, 0.34, 0.34), smoothstep(0.08, 0.82, iL));
        nrCol += vec3(0.76, 0.88, 0.78) * smoothstep(0.52, 0.96, lum) * 0.32;
        nrCol += u_lightCol * lightBoost * (0.03 + 0.14 * iL) * (0.35 + 0.65 * nrLitSide);
        nrCol *= max(0.84, expScale * 1.10) * nrDirMul * nrVertMul;
        nrCol = nrCol / (1.0 + nrCol * 0.44);
      } else if (nrMode < 10.5) {
        // 流派 ⑤：高对比赤金古铜雕塑 × 深蓝夜影（深黑蓝暗缝 + 醇厚赤金受光面，彻底告别灰闷土褐）
        float hL = pow(max(lum, 0.0), 1.78);
        nrCol = mix(vec3(0.008, 0.015, 0.034), vec3(0.56, 0.34, 0.15), smoothstep(0.08, 0.82, hL));
        nrCol += vec3(0.96, 0.78, 0.46) * smoothstep(0.52, 0.96, lum) * (0.28 + 0.14 * nrLitSide);
        nrCol += u_lightCol * lightBoost * (0.07 + 0.42 * hL) * (0.35 + 0.65 * nrLitSide);
        nrCol *= max(0.84, expScale * 1.12) * nrDirMul * nrVertMul;
        nrCol = nrCol / (1.0 + nrCol * 0.38);
      } else {
        // 真·典藏雕塑「柔暗星尘增强版」Pass 1A：100% 实密零穿帮底托 + 略柔化暗部厚重感（告别死黑泥塑）+ 刀刻清晰五官！
        float scLum = pow(max(lum, 0.0), 1.16);
        float scFoot = mix(1.0 - clamp(u_nightRelightA.z, 0.0, 0.78) * 0.56, 1.0, smoothstep(0.03, 0.34, nrYNorm));
        float scDirSoft = mix(1.0, nrDirMul, 0.36);
        vec3 scShadow;
        vec3 scMid;
        vec3 scHi;
        float scLightGain = 0.26;
        float scDirMix = 1.0;
        if (nrMode < 11.5) {
          // 雕塑 ①：场一同款 · 柔暗香槟金星尘雕塑（柔化暗部厚重感 + 温润金光透彻）
          scShadow = vec3(0.068, 0.054, 0.038);
          scMid = vec3(0.60, 0.50, 0.35);
          scHi = vec3(1.00, 0.96, 0.84);
          scLightGain = 0.24;
          scDirMix = mix(1.0, nrDirMul, 0.14);
        } else if (nrMode < 12.5) {
          // 雕塑 ②：柔暗典藏金 × 夜色星尘融光（轻靛夜影 + 柔和火光与细腻五官刻痕）
          scShadow = vec3(0.036, 0.044, 0.068);
          scMid = vec3(0.54, 0.43, 0.29);
          scHi = vec3(0.99, 0.91, 0.74);
          scLightGain = 0.42;
          scDirMix = scDirSoft;
        } else if (nrMode < 13.5) {
          // 雕塑 ③：人民英雄纪念碑 · 寒月汉白玉石雕
          scShadow = vec3(0.036, 0.048, 0.072);
          scMid = vec3(0.44, 0.52, 0.62);
          scHi = vec3(0.92, 0.96, 1.00);
          scLightGain = 0.38;
          scDirMix = scDirSoft;
        } else if (nrMode < 14.5) {
          // 雕塑 ④：柔暗重铸青铜星尘雕像（保留沉厚青铜气质，减轻暗部黑闷，凸显五官与金色星尘包浆！）
          scShadow = vec3(0.046, 0.034, 0.028);
          scMid = vec3(0.52, 0.33, 0.18);
          scHi = vec3(0.98, 0.78, 0.48);
          scLightGain = 0.38;
          scDirMix = scDirSoft;
        } else {
          // 雕塑 ⑤：玄武整石 · 霜银鎏金雕塑
          scShadow = vec3(0.028, 0.036, 0.052);
          scMid = vec3(0.24, 0.28, 0.36);
          scHi = vec3(0.80, 0.86, 0.92);
          scLightGain = 0.42;
          scDirMix = scDirSoft;
        }
        nrCol = mix(scShadow, scMid, smoothstep(0.05, 0.72, scLum));
        // 严格以真实明暗脊线 (lum) 塑形五官，大幅抑制高 edge 通道导致的脸部糊白与硬轮廓边！
        nrCol += scHi * (smoothstep(0.42, 0.90, lum) * 0.40 + smoothstep(0.66, 0.96, edge) * (0.015 + 0.035 * lum) * smoothstep(0.12, 0.48, nrYNorm));
        nrCol += u_lightCol * lightBoost * (0.04 + scLightGain * scLum) * (0.38 + 0.62 * nrLitSide);
        nrCol *= expScale * scDirMix * scFoot;
        nrCol = nrCol / (1.0 + nrCol * 0.28);
      }
      coreCol = mix(coreCol, nrCol, nrStr);
    }

    v_col = coreCol;
    v_energy = coreEnergy;
    v_soft = 0.0;
    v_mode = -1.0;
    return;
  }

  float depthBias = (!isStarField && !isBokehOrb && wisp <= 0.01) ? 0.0095 : 0.0;
  float emanZBias = isEmanateDot > 0.5 ? 0.012 : 0.0;
  gl_Position = vec4(px, py, max(-0.999, ndcZ - depthBias - emanZBias), 1.0);

  if (isBokehOrb) {
    vec3 bCol = mix(u_colMid, u_colHighlight, 0.35 + 0.55 * lum);
    if (fract(seed * 19.3) > 0.78) bCol = mix(bCol, u_colEmber, 0.55);
    float rawSz = a_size * (1.0 + coc * 0.72) * resScale * (3.15 / dz);
    gl_PointSize = clamp(rawSz, 7.5, 58.0);
    v_col = bCol;
    v_energy = (0.085 + 0.140 * lum) * twinkle * u_bokehIntensity * (0.76 + 0.24 * (1.0 - coc * 0.30));
    v_soft = coc;
    v_mode = 2.0;
    return;
  }

  if (isStarField) {
    vec3 pearlWhite = vec3(1.0, 0.96, 0.88);
    float sizeNorm = clamp((a_size - 1.2) / 8.5, 0.0, 1.0);
    vec3 warmGold = mix(u_colMid, u_colHighlight, 0.38 + 0.52 * lum);
    vec3 sCol = mix(warmGold, pearlWhite, edge * 0.55 * (1.0 - sizeNorm * 0.88));
    if (fract(seed * 23.7) > 0.82) sCol = mix(sCol, u_colEmber, 0.62);
    float glint = step(0.84, fract(seed * 41.3)) * (0.5 + 0.5 * sin(u_time * 1.15 + ph)) * (1.0 - sizeNorm * 0.65);
    float rawSz = (a_size + glint * 1.25) * (1.0 + coc * 0.28) * resScale * (3.15 / dz);
    gl_PointSize = dynFade < 0.01 ? 0.0 : clamp(rawSz, 1.20, 18.0);
    float areaDamp = mix(1.0, 0.54, pow(sizeNorm, 0.80));
    v_col = sCol * (1.14 + glint * 0.62);
    v_energy = (0.36 + 0.68 * lum + glint * 0.36) * areaDamp * twinkle * u_bokehIntensity * dynFade;
    v_soft = clamp(0.08 + sizeNorm * 0.86 + coc * 0.20, 0.0, 0.96);
    v_mode = 1.0;
    return;
  }

  float nrEdge = mix(edge, edge * nrRimGate, nrStr);

  if (u_styleMode >= 0.5 && wisp <= 0.01 && u_ribbonWave <= 0.001 && persistStarMix <= 0.001 && isEmanateDot <= 0.5) {
    if (u_styleMode < 1.5) {
      float keepRateA = clamp(0.07 + edge * 0.22 + pow(max(lum, 0.0), 1.35) * 0.20, 0.06, 0.42);
      if (styleHash > keepRateA) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    } else if (u_styleMode < 2.5) {
      float rimSignal = smoothstep(0.42, 0.88, lum) * 0.65 + smoothstep(0.45, 0.88, edge) * 0.45;
      if (rimSignal < 0.05 || styleHash > rimSignal * 0.55) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    } else if (u_styleMode < 3.5) {
      float keepRateC = clamp(0.10 + edge * 0.34 + pow(max(lum, 0.0), 1.35) * 0.20, 0.08, 0.52);
      if (styleHash > keepRateC) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    } else if (u_styleMode < 4.5) {
      float keepRateA1 = clamp(0.13 + edge * 0.30 + pow(max(lum, 0.0), 1.30) * 0.28, 0.12, 0.56);
      if (styleHash > keepRateA1) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    } else if (u_styleMode < 5.5) {
      float keepRateA2 = clamp(0.20 + edge * 0.36 + pow(max(lum, 0.0), 1.25) * 0.32, 0.18, 0.68);
      if (styleHash > keepRateA2) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    } else if (u_styleMode < 6.5) {
      float keepRateA3 = clamp(0.16 + edge * 0.34 + pow(max(lum, 0.0), 1.30) * 0.30, 0.14, 0.62);
      if (styleHash > keepRateA3) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    } else if (u_styleMode < 7.5) {
      if (isTrailParticle < 0.5) {
        float keepRateA4 = clamp(0.17 + edge * 0.34 + pow(max(lum, 0.0), 1.28) * 0.30, 0.15, 0.64);
        if (styleHash > keepRateA4) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          gl_PointSize = 0.0;
          return;
        }
      }
    } else if (u_styleMode < 8.5) {
      float keepRateC1 = clamp(0.11 + nrEdge * 0.36 + pow(max(lum, 0.0), 1.35) * 0.22, 0.09, 0.56);
      if (nrStr > 0.01) {
        if (nrMode >= 1.5 && nrMode < 2.5) {
          // 流派 ②（空灵微米星尘）：纯净细腻微星点勾勒五官与衣褶，透气发光
          keepRateC1 = clamp(0.14 + edge * (0.22 + 0.16 * smoothstep(0.12, 0.55, nrYNorm)) + pow(max(lum, 0.0), 1.25) * 0.34, 0.12, 0.60);
        } else if (nrMode >= 2.5 && nrMode < 3.5) {
          // 流派 ③（暗夜黑金浮雕）：仅在亮面脊线与上身受光轮廓线保留锐利光刃
          float rimMaskObs = smoothstep(0.42, 0.90, lum) * 0.48 + edge * smoothstep(0.22, 0.65, nrYNorm) * 0.42;
          keepRateC1 = clamp(rimMaskObs, 0.03, 0.52);
        } else {
          keepRateC1 *= mix(1.0, 0.60 + 0.32 * nrLitSide, nrStr);
        }
      }
      if (styleHash > keepRateC1) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    } else if (u_styleMode < 9.5) {
      if (isTrailParticle < 0.5) {
        float keepRateC2 = clamp(0.11 + edge * 0.36 + pow(max(lum, 0.0), 1.35) * 0.22, 0.09, 0.56);
        if (styleHash > keepRateC2) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          gl_PointSize = 0.0;
          return;
        }
      }
    } else if (u_styleMode < 10.5) {
      float keepRateC3 = clamp(0.12 + edge * 0.38 + pow(max(lum, 0.0), 1.32) * 0.22, 0.10, 0.58);
      if (styleHash > keepRateC3) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    } else if (u_styleMode < 11.5) {
      float keepRateC4 = clamp(0.14 + edge * 0.38 + pow(max(lum, 0.0), 1.30) * 0.26, 0.12, 0.60);
      if (styleHash > keepRateC4) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    } else {
      float keepRateMonC1 = mix(
        1.0,
        clamp(0.48 + edge * 0.38 + pow(max(lum, 0.0), 1.18) * 0.32, 0.48, 0.96),
        partCore
      );
      if (nrStr > 0.01 && nrMode >= 15.5) {
        if (nrMode < 16.5) {
          // 方案 B：纯光点 · 疏密显五官（零实心底膜！仅保留 3%–40% 稀疏透气微米星点，靠光点疏密透出夜空并清晰勾勒眉眼与衣褶！）
          keepRateMonC1 = clamp(0.03 + pow(max(lum, 0.0), 1.45) * 0.28 + smoothstep(0.50, 0.92, edge) * 0.14, 0.03, 0.40);
        } else {
          // 方案 C：纯光点 · 均匀无明暗星光（彻底取消内部明暗区分，全身 15% 均匀分布等亮星点 + 极轻轮廓凝聚人形！）
          keepRateMonC1 = clamp(0.14 + smoothstep(0.58, 0.95, edge) * 0.14, 0.14, 0.28);
        }
      }
      if (styleHash > keepRateMonC1) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    }
  }

  float ridgeFactor = u_ribbonWave > 0.001 ? clamp(0.45 + ribbonHeadGlow * 0.8, 0.0, 1.0) : nrEdge;
  vec3 col = mix(u_colShadow, u_colMid, smoothstep(0.14, 0.64, lum));
  float ridgeBoost = clamp(
    ridgeFactor * mix(0.76, 0.46, nrStr) + smoothstep(0.56, 0.96, lum) * mix(0.72, 0.36, nrStr),
    0.0,
    1.0
  );
  col = mix(col, u_colHighlight, ridgeBoost);
  if (u_coalesce < 0.999 && u_coalesceMode > 3.5) {
    vec3 vortexGold = mix(vec3(0.36, 0.14, 0.06), vec3(0.92, 0.54, 0.20), smoothstep(0.10, 0.62, lum));
    vortexGold = mix(vortexGold, vec3(1.0, 0.88, 0.66), ridgeBoost);
    col = mix(col, vortexGold, (1.0 - partCore) * 0.68);
  }
  col += vec3(1.0, 0.94, 0.78) * ribbonHeadGlow * 0.85;
  col += vec3(1.0, 0.88, 0.56) * peelRim * 0.78;

  if (u_styleMode > 5.5 && u_styleMode < 6.5 && wisp <= 0.01 && u_ribbonWave <= 0.001) {
    float warmSide = smoothstep(0.20, 0.78, clamp((a_pos.x * 0.75 + lum * 0.95) * 0.65 + 0.35 + edge * 0.22, 0.0, 1.0));
    col = mix(vec3(0.56, 0.78, 1.0), col, warmSide);
  } else if (u_styleMode > 9.5 && u_styleMode < 10.5 && wisp <= 0.01 && u_ribbonWave <= 0.001) {
    float warmSideC3 = smoothstep(0.24, 0.78, clamp((a_pos.x * 0.72 + lum * 0.95) * 0.62 + 0.36 + edge * 0.18, 0.0, 1.0));
    col = mix(vec3(0.54, 0.76, 1.0), col, warmSideC3);
  }

  float isEmber = step(0.92, fract(seed * 29.7)) * (0.35 + 0.65 * max(wisp, localDissolve));
  col = mix(col, u_colEmber, isEmber * 0.85);

  float lightBoost = 0.0;
  if (u_lightInt > 0.001) {
    float ld = length(pos - u_lightPos);
    float att = exp(-ld / max(0.08, u_lightRad));
    lightBoost = att * u_lightInt;
    col += u_lightCol * lightBoost * (0.24 + 0.58 * lum) * mix(1.0, (0.25 + 0.75 * nrLitSide) * 0.62, nrStr);
  }

  if (persistStarMix > 0.001) {
    vec3 skyStarTone = isEmber > 0.5 ? u_colEmber : vec3(1.0, 0.95, 0.84);
    col = mix(col, skyStarTone, persistStarMix * 0.62);
  }
  float dissolveRefine = mix(1.0, 0.82, smoothstep(0.14, 0.82, localDissolve)) + peelRim * 0.38;
  float sharpSizeMul = mix(0.95, 1.04, partCore);
  float rawSize = (ptSizeBase + ribbonHeadGlow * 1.6) * u_pointScale * sharpSizeMul * resScale * dissolveRefine * (3.15 / dz);
  if (persistStarMix > 0.001) {
    float starSz = (1.10 + pow(fract(seed * 37.3), 1.8) * 1.45) * resScale * (3.15 / dz);
    rawSize = mix(rawSize, starSz, persistStarMix);
  }
  float maxPtSz = mix(3.6, 4.2, partCore);
  float minPtSz = 1.15;
  if (u_coalesce < 0.999 && u_coalesceMode > 3.5) {
    rawSize *= mix(2.35, 1.0, partCore);
    minPtSz = mix(1.75, 1.15, partCore);
    maxPtSz = mix(5.2, 4.2, partCore);
  }

  float distEnergyComp = clamp(pow(min(dz, 2.25) / 2.25, 1.22), 0.46, 1.0);
  if (u_ribbonWave > 0.001) {
    distEnergyComp = 1.0;
  }

  float glintVal = 0.0;
  float baseEnergy;
  if (u_styleMode >= 0.5 && wisp <= 0.01 && u_ribbonWave <= 0.001 && persistStarMix <= 0.001 && isEmanateDot <= 0.5) {
    if (u_styleMode < 1.5) {
      rawSize *= 0.62;
      minPtSz = 1.0;
      maxPtSz = 2.35;
      baseEnergy = mix(0.015, 0.34, pow(max(lum, 0.0), 1.40)) + ridgeFactor * 0.36 + step(0.92, styleHash) * 0.22 * (0.4 + 0.6 * lum) + lightBoost * 0.18;
    } else if (u_styleMode < 2.5) {
      rawSize *= 0.68;
      minPtSz = 1.0;
      maxPtSz = 2.60;
      baseEnergy = pow(max(lum, 0.0), 2.1) * 0.18 + ridgeFactor * 0.24 * smoothstep(0.32, 0.85, lum) + lightBoost * 0.16;
    } else if (u_styleMode < 3.5) {
      rawSize *= 0.64;
      minPtSz = 1.0;
      maxPtSz = 2.50;
      baseEnergy = mix(0.018, 0.24, pow(max(lum, 0.0), 1.55)) + ridgeFactor * 0.34 + lightBoost * 0.16;
    } else if (u_styleMode < 4.5) {
      rawSize *= 0.64;
      minPtSz = 1.0;
      maxPtSz = 2.45;
      baseEnergy = mix(0.022, 0.40, pow(max(lum, 0.0), 1.35)) + ridgeFactor * 0.42 + step(0.92, styleHash) * 0.24 * (0.4 + 0.6 * lum) + lightBoost * 0.18;
    } else if (u_styleMode < 5.5) {
      glintVal = step(0.94, styleHash) * smoothstep(0.32, 0.84, max(lum, edge)) * 0.90;
      if (glintVal > 0.01) {
        rawSize *= 1.45;
        minPtSz = 3.4;
        maxPtSz = 5.2;
      } else {
        rawSize *= 0.66;
        minPtSz = 1.0;
        maxPtSz = 2.55;
      }
      baseEnergy = mix(0.026, 0.42, pow(max(lum, 0.0), 1.32)) + ridgeFactor * 0.44 + glintVal * 0.32 + lightBoost * 0.18;
    } else if (u_styleMode < 6.5) {
      glintVal = step(0.95, styleHash) * smoothstep(0.36, 0.86, max(lum, edge)) * 0.80;
      if (glintVal > 0.01) {
        rawSize *= 1.40;
        minPtSz = 3.2;
        maxPtSz = 4.9;
      } else {
        rawSize *= 0.65;
        minPtSz = 1.0;
        maxPtSz = 2.50;
      }
      baseEnergy = mix(0.024, 0.40, pow(max(lum, 0.0), 1.34)) + ridgeFactor * 0.42 + glintVal * 0.30 + lightBoost * 0.18;
    } else if (u_styleMode < 7.5) {
      if (isTrailParticle > 0.5) {
        rawSize *= 0.72;
        minPtSz = 1.1;
        maxPtSz = 2.7;
        baseEnergy = mix(0.32, 0.05, fract(seed * 7.3 + u_time * 0.14));
      } else {
        glintVal = step(0.95, styleHash) * smoothstep(0.36, 0.86, max(lum, edge)) * 0.75;
        if (glintVal > 0.01) {
          rawSize *= 1.38;
          minPtSz = 3.1;
          maxPtSz = 4.8;
        } else {
          rawSize *= 0.65;
          minPtSz = 1.0;
          maxPtSz = 2.50;
        }
        baseEnergy = mix(0.024, 0.40, pow(max(lum, 0.0), 1.32)) + ridgeFactor * 0.42 + glintVal * 0.28 + lightBoost * 0.18;
      }
    } else if (u_styleMode < 8.5) {
      // C1：典藏暗金精修
      rawSize *= 0.64;
      minPtSz = 1.0;
      maxPtSz = 2.50;
      baseEnergy = mix(0.020, 0.28, pow(max(lum, 0.0), 1.50)) + ridgeFactor * 0.36 + lightBoost * 0.17;
    } else if (u_styleMode < 9.5) {
      // C2：暗金实芯 + 旋流风缕 + 光学十字星芒
      if (isTrailParticle > 0.5) {
        rawSize *= 0.72;
        minPtSz = 1.1;
        maxPtSz = 2.7;
        baseEnergy = mix(0.34, 0.05, fract(seed * 7.3 + u_time * 0.14));
      } else {
        glintVal = step(0.95, styleHash) * smoothstep(0.36, 0.86, max(lum, edge)) * 0.80;
        if (glintVal > 0.01) {
          rawSize *= 1.40;
          minPtSz = 3.1;
          maxPtSz = 4.8;
        } else {
          rawSize *= 0.65;
          minPtSz = 1.0;
          maxPtSz = 2.50;
        }
        baseEnergy = mix(0.020, 0.26, pow(max(lum, 0.0), 1.52)) + ridgeFactor * 0.36 + glintVal * 0.28 + lightBoost * 0.17;
      }
    } else if (u_styleMode < 10.5) {
      // C3：冷月银蓝背光 / 暖金双色暗铜 + 光学十字星芒
      glintVal = step(0.95, styleHash) * smoothstep(0.36, 0.86, max(lum, edge)) * 0.78;
      if (glintVal > 0.01) {
        rawSize *= 1.38;
        minPtSz = 3.1;
        maxPtSz = 4.7;
      } else {
        rawSize *= 0.65;
        minPtSz = 1.0;
        maxPtSz = 2.50;
      }
      baseEnergy = mix(0.022, 0.28, pow(max(lum, 0.0), 1.48)) + ridgeFactor * 0.38 + glintVal * 0.28 + lightBoost * 0.18;
    } else if (u_styleMode < 11.5) {
      // C4：半透星雾暗金 + 光学十字星芒
      glintVal = step(0.95, styleHash) * smoothstep(0.36, 0.86, max(lum, edge)) * 0.76;
      if (glintVal > 0.01) {
        rawSize *= 1.38;
        minPtSz = 3.1;
        maxPtSz = 4.7;
      } else {
        rawSize *= 0.64;
        minPtSz = 1.0;
        maxPtSz = 2.50;
      }
      baseEnergy = mix(0.022, 0.32, pow(max(lum, 0.0), 1.42)) + ridgeFactor * 0.38 + glintVal * 0.28 + lightBoost * 0.18;
    } else {
      // monument-c1：高精雕微米星尘高光勾骨（细腻点径 + 丝绒微光 + 凝形平滑过渡）
      bool isFineDetailB = u_fineDetail > 0.5 && nrStr <= 0.01;
      rawSize *= mix(0.92, isFineDetailB ? 0.58 : 0.72, partCore);
      minPtSz = mix(1.25, 1.0, partCore);
      maxPtSz = mix(3.8, isFineDetailB ? 2.05 : 2.75, partCore);
      float monSwirlE = (u_coalesce < 0.999 && u_coalesceMode > 3.5)
        ? (mix(0.052, 0.30, pow(max(lum, 0.0), 1.25)) + ridgeFactor * 0.24)
        : (mix(0.20, 0.58, pow(max(lum, 0.0), 1.15)) + ridgeFactor * 0.28);
      float monDetailE = isFineDetailB
        ? (mix(0.012, 0.19, pow(max(lum, 0.0), 1.56)) + ridgeFactor * (0.14 + 0.12 * lum))
        : (mix(0.016, 0.22, pow(max(lum, 0.0), 1.48)) + ridgeFactor * (0.24 + 0.16 * lum));
      baseEnergy = mix(monSwirlE, monDetailE, partCore) + lightBoost * 0.15;
    }
    baseEnergy += peelRim * 0.52 + smoothstep(0.04, 0.35, localDissolve) * 0.22;
  } else {
    float pureStardustE = mix(0.22, 0.68, pow(lum, 1.10)) + ridgeFactor * 0.30;
    if (u_coalesce < 0.999 && u_coalesceMode > 3.5) {
      pureStardustE = mix(0.052, 0.30, pow(lum, 1.25)) + ridgeFactor * 0.24;
    }
    float sculptedHdE = mix(0.014, 0.19, pow(lum, 1.55)) + ridgeFactor * 0.22 * (0.35 + 0.65 * lum);
    baseEnergy = mix(pureStardustE, sculptedHdE, partCore) + lightBoost * 0.13 + ribbonHeadGlow * 0.44 + peelRim * 0.52 + smoothstep(0.04, 0.35, localDissolve) * 0.22;
  }
  gl_PointSize = dynFade < 0.01 ? 0.0 : clamp(rawSize, minPtSz, maxPtSz);
  if (persistStarMix > 0.001) {
    float skyStarE = 0.26 + 0.50 * pow(fract(seed * 23.1), 1.2);
    baseEnergy = mix(baseEnergy, skyStarE, persistStarMix);
  }
  if (wisp > 0.01) {
    baseEnergy = mix(0.22, 0.48, seed) * wispFade;
  }

  if (u_styleMode > 11.5 && u_mistRange.y > u_mistRange.x && persistStarMix <= 0.001) {
    col *= mix(0.28, 1.0, smoothstep(0.05, 0.82, lowerFade));
  }
  if (isEmanateDot > 0.5) {
    vec3 pearlWarm = mix(u_colHighlight, vec3(1.0, 0.95, 0.80), 0.52 + 0.32 * fract(seed * 31.3));
    col = mix(pearlWarm, u_colEmber * 1.20, step(0.80, fract(seed * 47.9)) * 0.52);
    float eSize = (2.15 + 2.25 * fract(seed * 23.1)) * (1.0 - emanatePhase * 0.22) * resScale * (3.15 / dz);
    gl_PointSize = dynFade < 0.01 ? 0.0 : clamp(eSize, 1.65, 4.45);
    baseEnergy = (0.95 + 0.92 * fract(seed * 19.7)) * emanateFade;
  } else if (nrStr > 0.01) {
    float hiSoftB = clamp(u_nightRelightC.y, 0.0, 1.0);
    if (nrMode < 0.5) {
      col = col / (1.0 + col * (0.50 * hiSoftB));
      col = mix(col, u_nightHazeCol * 1.45, clamp(u_nightRelightC.z * (1.0 - nrLitSide) * 0.55, 0.0, 0.32));
      baseEnergy *= mix(1.0, 0.54 * nrDirMul * nrVertMul, nrStr);
    } else if (nrMode < 1.5) {
      // 流派 ①：电影实拍冷蓝月影 × 炽烈局部火光
      vec3 cBase = mix(vec3(0.07, 0.18, 0.36), vec3(0.60, 0.80, 1.00), smoothstep(0.18, 0.88, lum));
      cBase += u_lightCol * lightBoost * (0.58 + 1.15 * lum) * (0.38 + 0.62 * nrLitSide);
      col = cBase / (1.0 + cBase * 0.38);
      baseEnergy *= (0.58 + 0.24 * smoothstep(0.45, 0.92, lum)) * nrDirMul * nrVertMul;
    } else if (nrMode < 2.5) {
      // 流派 ②：空灵微米星尘（晶莹冷月星粒 + 火光暖金微尘 + 极细针尖星芒；纯月夜下亦清晰通透）
      vec3 aBase = mix(vec3(0.22, 0.38, 0.62), vec3(0.90, 0.96, 1.00), smoothstep(0.14, 0.84, lum));
      aBase += u_lightCol * lightBoost * (0.56 + 0.98 * lum) * (0.40 + 0.60 * nrLitSide);
      float spark = step(0.90, styleHash) * smoothstep(0.28, 0.86, max(lum, edge));
      col = aBase / (1.0 + aBase * 0.34);
      gl_PointSize = clamp(gl_PointSize * 0.88, 1.05, 2.35);
      baseEnergy = (mix(0.058, 0.56, pow(max(lum, 0.0), 1.24)) + edge * smoothstep(0.08, 0.46, nrYNorm) * 0.40 + spark * 0.42 + lightBoost * 0.30) * nrDirMul * nrVertMul;
    } else if (nrMode < 3.5) {
      // 流派 ③：暗夜黑金浮雕（刀刻冷蓝月边 + 炽金火光棱线）
      vec3 coolRimCol = vec3(0.42, 0.72, 1.00);
      vec3 warmKeyCol = mix(vec3(0.96, 0.78, 0.46), u_lightCol * 1.15, clamp(lightBoost * 0.85, 0.0, 1.0));
      float fireMix = clamp(lightBoost * 0.95 * (0.35 + 0.65 * nrLitSide), 0.0, 1.0);
      vec3 oBase = mix(coolRimCol, warmKeyCol, fireMix);
      col = oBase / (1.0 + oBase * 0.34);
      float sharpSel = smoothstep(0.46, 0.94, lum) * 0.42 + edge * smoothstep(0.20, 0.62, nrYNorm) * 0.48;
      baseEnergy = (sharpSel + lightBoost * 0.30 * smoothstep(0.25, 0.85, lum)) * nrDirMul * nrVertMul;
    } else if (nrMode < 4.5) {
      // 流派 ④：东方水墨青黛（石青松烟 + 温润青玉淡宣柔光）
      vec3 iBase = mix(vec3(0.10, 0.28, 0.30), vec3(0.78, 0.90, 0.80), smoothstep(0.18, 0.86, lum));
      iBase += u_lightCol * lightBoost * (0.12 + 0.26 * lum) * (0.35 + 0.65 * nrLitSide);
      col = iBase / (1.0 + iBase * 0.44);
      baseEnergy *= 0.60 * nrDirMul * nrVertMul;
    } else if (nrMode < 10.5) {
      // 流派 ⑤：高对比赤金古铜雕塑 × 深蓝夜影（暖金受光 + 背光边一丝冷月蓝空气隔离）
      vec3 hBase = mix(vec3(0.30, 0.16, 0.07), vec3(1.00, 0.82, 0.46), smoothstep(0.18, 0.86, lum));
      hBase += u_lightCol * lightBoost * (0.36 + 0.76 * lum) * (0.35 + 0.65 * nrLitSide);
      float nightEdgeKiss = edge * (1.0 - nrLitSide * 0.70) * smoothstep(0.25, 0.72, nrYNorm);
      hBase = mix(hBase, vec3(0.32, 0.58, 0.94), clamp(nightEdgeKiss * 0.65, 0.0, 0.58));
      col = hBase / (1.0 + hBase * 0.38);
      baseEnergy *= 0.62 * nrDirMul * nrVertMul;
    } else if (nrMode < 15.5) {
      // 真·典藏雕塑「柔暗星尘增强版」Pass 1B：
      // 在保留 100% 实底五官清晰度的前提下，显著增强表面微米金沙光泽与 11% 针尖呼吸闪星（告别静滞泥塑感，真正星尘凝聚！）
      float scFootB = mix(1.0 - clamp(u_nightRelightA.z, 0.0, 0.78) * 0.58, 1.0, smoothstep(0.03, 0.36, nrYNorm));
      float scDirB = mix(1.0, nrDirMul, nrMode < 11.5 ? 0.14 : 0.34);
      vec3 scMidB;
      vec3 scHiB;
      float scEnergyGain = 0.58;
      if (nrMode < 11.5) {
        // 雕塑 ①：柔暗香槟金星尘微光
        scMidB = vec3(0.88, 0.74, 0.50);
        scHiB = vec3(1.00, 0.96, 0.84);
        scEnergyGain = 0.60;
      } else if (nrMode < 12.5) {
        // 雕塑 ②：柔暗典藏金夜色星尘微光
        scMidB = vec3(0.80, 0.62, 0.38);
        scHiB = vec3(1.00, 0.93, 0.76);
        scEnergyGain = 0.56;
      } else if (nrMode < 13.5) {
        // 雕塑 ③：寒月汉白玉石雕丝绒高光
        scMidB = vec3(0.62, 0.74, 0.88);
        scHiB = vec3(0.95, 0.98, 1.00);
        scEnergyGain = 0.56;
      } else if (nrMode < 14.5) {
        // 雕塑 ④：柔暗重铸青铜 · 赤金星尘微光
        scMidB = vec3(0.82, 0.52, 0.24);
        scHiB = vec3(1.00, 0.86, 0.56);
        scEnergyGain = 0.58;
      } else {
        // 雕塑 ⑤：玄武整石霜银鎏金高光
        scMidB = vec3(0.42, 0.52, 0.66);
        scHiB = vec3(0.90, 0.94, 0.98);
        scEnergyGain = 0.52;
      }
      // 11% 确定性表面针尖金星闪点 + 3.5% 极细腻光学十字微芒（动态呼吸闪烁，绝不糊五官、零大圆斑！）
      float stardustSpark = step(0.89, styleHash) * smoothstep(0.14, 0.84, max(lum, edge * 0.90));
      float sparkTwinkle = 0.54 + 0.46 * sin(u_time * (2.2 + fract(seed * 29.7) * 3.2) + ph);
      float microCross = step(0.965, styleHash) * smoothstep(0.40, 0.92, max(lum, edge * 0.82));
      glintVal = microCross * sparkTwinkle * 0.42;

      float scRidgeB = clamp(smoothstep(0.40, 0.90, lum) * 0.78 + smoothstep(0.58, 0.95, edge) * smoothstep(0.12, 0.48, nrYNorm) * 0.24, 0.0, 1.0);
      vec3 scColB = mix(scMidB * 0.56, scMidB, smoothstep(0.12, 0.66, lum));
      scColB = mix(scColB, scHiB, scRidgeB);
      scColB = mix(scColB, vec3(1.00, 0.96, 0.84), stardustSpark * 0.72);
      scColB += u_lightCol * lightBoost * (0.18 + 0.46 * lum) * (0.38 + 0.62 * nrLitSide);
      col = scColB / (1.0 + scColB * 0.25);
      gl_PointSize = microCross > 0.5
        ? clamp(rawSize * 1.15, 2.20, 3.25)
        : stardustSpark > 0.5
          ? clamp(rawSize * 0.92, 1.55, 2.45)
          : clamp(gl_PointSize * 0.78, 1.05, 1.90);
      baseEnergy =
        baseEnergy * scEnergyGain * (0.46 + 0.54 * smoothstep(0.18, 0.76, lum)) * scDirB * scFootB +
        stardustSpark * sparkTwinkle * 0.34 * scFootB +
        microCross * sparkTwinkle * 0.22 * scFootB;
    } else {
      // 纯光点微米星尘流派（Pass 1A 零色彩写入、仅做硬件 Z 遮挡防背面穿帮，画面 100% 由颗颗分明的纯净发光微米光点组成！）
      float pdFoot = mix(1.0 - clamp(u_nightRelightA.z, 0.0, 0.78) * 0.42, 1.0, smoothstep(0.02, 0.28, nrYNorm));
      float pdSpark = step(0.91, styleHash);
      if (nrMode < 16.5) {
        // 方案 B：纯光点 · 疏密显五官（零泥塑实底，暗隙直接透夜空，靠微米光点疏密与柔和亮度浮现立体五官！）
        vec3 pdCol = mix(vec3(0.84, 0.64, 0.36), vec3(1.00, 0.96, 0.84), smoothstep(0.20, 0.88, lum));
        pdCol += u_lightCol * lightBoost * (0.16 + 0.34 * lum) * (0.45 + 0.55 * nrLitSide);
        col = pdCol / (1.0 + pdCol * 0.22);
        gl_PointSize = clamp(rawSize * (pdSpark > 0.5 ? 1.15 : 0.78), 1.15, pdSpark > 0.5 ? 2.85 : 2.15);
        baseEnergy = (0.28 + 0.68 * pow(max(lum, 0.0), 1.10) + smoothstep(0.48, 0.92, edge) * 0.22 + pdSpark * 0.42 + lightBoost * 0.16) * pdFoot;
      } else {
        // 方案 C：纯光点 · 均匀无明暗星光（彻底去除明暗区分，所有光点均匀明亮闪烁，直观展示无明暗时的空灵星群效果！）
        vec3 puCol = mix(vec3(0.96, 0.82, 0.56), vec3(1.00, 0.97, 0.88), 0.45 + 0.55 * pdSpark);
        col = puCol;
        gl_PointSize = clamp(rawSize * (pdSpark > 0.5 ? 1.12 : 0.78), 1.15, pdSpark > 0.5 ? 2.75 : 2.10);
        baseEnergy = (0.56 + smoothstep(0.55, 0.95, edge) * 0.18 + pdSpark * 0.38) * pdFoot;
      }
    }
  }
  v_col = col;
  v_energy = baseEnergy * twinkle * lowerFade * dynFade * u_exposure * distEnergyComp;
  float vortexSoft = (u_coalesce < 0.999 && u_coalesceMode > 3.5) ? (1.0 - partCore) * 0.28 : 0.0;
  float emanSoft = isEmanateDot > 0.5 ? (0.24 + 0.44 * emanatePhase) : 0.0;
  v_soft = mix(clamp(wisp * 0.65 + localDissolve * 0.28 + vortexSoft + emanSoft, 0.0, 1.0), 0.08 + 0.22 * fract(seed * 41.9), persistStarMix);
  v_mode = 0.0;
  v_glint = glintVal;
}
`;

const STARDUST_FRAG = `#version 300 es
precision highp float;

in vec3 v_col;
in float v_energy;
in float v_soft;
in float v_mode;
in float v_glint;

uniform float u_coreWeight;

out vec4 fragColor;

void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;

  if (v_mode < -0.5) {
    if (r2 > 0.21) discard;
    fragColor = vec4(v_col, v_energy);
    return;
  }

  float r = sqrt(r2);

  if (v_mode > 1.5) {
    float softCore = exp(-r2 * mix(9.5, 5.8, v_soft));
    float softDisc = 1.0 - smoothstep(0.18, 0.50, r);
    float shape = mix(softCore, softDisc, 0.48) * (1.0 - smoothstep(0.40, 0.50, r));
    float e = shape * v_energy * 0.78;
    if (e < 0.001) discard;
    fragColor = vec4(v_col * e, e);
    return;
  }

  if (v_mode > 0.5) {
    float edgeZero = pow(clamp(1.0 - r2 * 4.0, 0.0, 1.0), 1.6);
    float psf = exp(-r2 * mix(22.0, 5.4, v_soft)) * edgeZero;
    float e = psf * v_energy;
    if (e < 0.001) discard;
    fragColor = vec4(v_col * e, e);
    return;
  }

  float baseSharp = mix(15.5, 15.0, u_coreWeight);
  float sharp = mix(baseSharp, 6.2, v_soft);
  float psf = exp(-r2 * sharp) * (1.0 - smoothstep(0.16, 0.25, r2));
  float crossSpike = 0.0;
  if (v_glint > 0.01) {
    float sx = exp(-abs(d.x) * 26.0) * exp(-abs(d.y) * 5.2);
    float sy = exp(-abs(d.y) * 26.0) * exp(-abs(d.x) * 5.2);
    crossSpike = (sx + sy) * (1.0 - smoothstep(0.18, 0.25, r2)) * v_glint * 0.52;
  }
  float e = (psf + crossSpike) * v_energy;
  if (e < 0.0015) discard;

  fragColor = vec4(v_col * e, e);
}
`;

const STARDUST_QUAD_VERT = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 v_uv;
void main() {
  vec2 p = POS[gl_VertexID];
  v_uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const STARDUST_BLUR_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_dir;
uniform float u_threshold;
out vec4 fragColor;

vec4 sampleWithThreshold(vec2 uv) {
  vec4 c = texture(u_tex, uv);
  if (u_threshold <= 0.001) return c;
  float br = max(c.r, max(c.g, c.b));
  float knee = 0.22;
  float soft = clamp(br - u_threshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / max(0.0001, 4.0 * knee);
  float contrib = max(soft, br - u_threshold) / max(0.0001, br);
  return vec4(c.rgb * contrib, c.a * contrib);
}

void main() {
  const float W[5] = float[5](0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);
  vec4 acc = sampleWithThreshold(v_uv) * W[0];
  for (int i = 1; i < 5; i++) {
    vec2 off = u_dir * float(i);
    acc += sampleWithThreshold(v_uv + off) * W[i];
    acc += sampleWithThreshold(v_uv - off) * W[i];
  }
  fragColor = acc;
}
`;

const STARDUST_COMP_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_sharp;
uniform sampler2D u_bloomTight;
uniform sampler2D u_bloomWide;
uniform float u_bloomStrength;
uniform float u_defocus;
uniform vec2 u_res;
out vec4 fragColor;

vec3 acesFilmic(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec4 evalDisplaySample(vec2 uv) {
  vec4 sharpTex = texture(u_sharp, uv);
  vec3 sharp = sharpTex.rgb;
  float coreAlpha = clamp(sharpTex.a, 0.0, 1.0);
  vec3 bTight = texture(u_bloomTight, uv).rgb;
  vec3 bWide = texture(u_bloomWide, uv).rgb;

  // 仅对最外层 1px 轮廓像素做光学抗锯齿羽化；对远离外轮廓的雕塑实心内部做克制 USM 浮雕微锐化（零白边/黑圈，刀刻五官与褶皱！）
  vec2 tx = 1.0 / max(u_res, vec2(1.0));
  vec4 sL = texture(u_sharp, uv - vec2(tx.x, 0.0));
  vec4 sR = texture(u_sharp, uv + vec2(tx.x, 0.0));
  vec4 sT = texture(u_sharp, uv + vec2(0.0, tx.y));
  vec4 sB = texture(u_sharp, uv - vec2(0.0, tx.y));
  float aL = sL.a;
  float aR = sR.a;
  float aT = sT.a;
  float aB = sB.a;
  float minN = min(min(aL, aR), min(aT, aB));
  float avgN = 0.25 * (aL + aR + aT + aB);
  float isOuterEdge = step(0.15, coreAlpha) * (1.0 - smoothstep(0.05, 0.65, minN));
  float edgeAaMul = mix(1.0, 0.42 + 0.58 * avgN, isOuterEdge);
  float edgeToneMul = mix(1.0, 0.78 + 0.22 * avgN, isOuterEdge);

  float isInterior = smoothstep(0.76, 0.94, coreAlpha) * smoothstep(0.78, 0.94, minN);
  vec3 avgRgb = 0.25 * (sL.rgb + sR.rgb + sT.rgb + sB.rgb);
  vec3 detailDelta = clamp(sharp - avgRgb, vec3(-0.22), vec3(0.26));
  sharp = max(vec3(0.0), sharp + detailDelta * (0.36 * isInterior));

  vec3 linearHdr = sharp * 1.15 * edgeToneMul + (bTight * 0.48 + bWide * 0.34) * u_bloomStrength;
  float energy = max(linearHdr.r, max(linearHdr.g, linearHdr.b));
  float glowAlpha = clamp(1.0 - exp(-energy * 3.95), 0.0, 1.0);
  float alpha = max(coreAlpha * edgeAaMul, smoothstep(0.0, 0.90, glowAlpha) * mix(1.0, 0.72, isOuterEdge));
  if (alpha < 0.002) {
    return vec4(0.0);
  }
  if (energy > 1.48) {
    float softPeak = 1.48 + log(1.0 + (energy - 1.48) * 0.85) * 0.70;
    linearHdr *= (softPeak / energy);
  }
  vec3 mapped = acesFilmic(linearHdr * 0.98);
  mapped = pow(max(mapped, vec3(0.0)), vec3(1.0 / 2.15));
  return vec4(mapped * alpha, alpha);
}

void main() {
  float df = clamp(u_defocus, 0.0, 1.0);
  if (df <= 0.005) {
    fragColor = evalDisplaySample(v_uv);
    return;
  }
  vec2 texel = 1.0 / max(u_res, vec2(1.0));
  float maxRadiusPx = df * 15.0 * min(u_res.x / 1920.0, u_res.y / 1080.0);
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    float fi = float(i);
    float r = sqrt((fi + 0.5) / 16.0) * maxRadiusPx;
    float ang = fi * 2.39996323;
    vec2 off = vec2(cos(ang), sin(ang)) * r * texel;
    acc += evalDisplaySample(clamp(v_uv + off, vec2(0.001), vec2(0.999)));
  }
  fragColor = acc * (1.0 / 16.0);
}
`;

function compileStardustProg(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) throw new Error('StardustSculptureCanvas failed to create shader');
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw new Error(`StardustSculptureCanvas Shader Error:\n${log}`);
    }
    return s;
  };
  const vs = mk(gl.VERTEX_SHADER, vsSrc);
  const fs = mk(gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('StardustSculptureCanvas failed to create program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`StardustSculptureCanvas Link Error:\n${gl.getProgramInfoLog(prog)}`);
  }
  return prog;
}

interface StardustFboTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  depthRb?: WebGLRenderbuffer | null;
  w: number;
  h: number;
}

function createStardustFbo(
  gl: WebGL2RenderingContext,
  w: number,
  h: number,
  useHalfFloat: boolean,
  withDepth = false
): StardustFboTarget {
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  if (!tex || !fbo) throw new Error('StardustSculptureCanvas failed to allocate FBO');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (useHalfFloat) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  let depthRb: WebGLRenderbuffer | null = null;
  if (withDepth) {
    depthRb = gl.createRenderbuffer();
    if (depthRb) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    }
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, tex, depthRb, w, h };
}

/**
 * 博物馆级 WebGL2 超清微米星尘 HDR 光学泛光雕塑渲染器（v3.18）：
 * - Pass 1A：硬件 Z-Buffer 深缝遮挡核，杜绝背面双壳与后方星尘透穿面部、守住五官与衣褶高对比；
 * - Pass 1B：针尖光学 PSF（exp(-29*r²)）微米星尘高光与 3D 景深光点；
 * - Pass 2 & 3：高光软膝阈值提取 + 1/4 & 1/8 双尺度分离高斯光学泛光（仅晕染高光脊线，绝不糊脸）；
 * - Pass 4：ACES 电影软肩色调映射 + 核心不透明度与 HDR 光晕融合预乘合成。
 */
export const StardustSculptureCanvas: React.FC<StardustSculptureCanvasProps> = ({
  data,
  camera,
  palette,
  pointLight,
  worldOffset = [0, 0, 0],
  worldRotation = [0, 0, 0],
  worldScale = 1,
  windDir = [0.85, 0.35, -0.15],
  windStrength = 0.35,
  lowerMistRange = null,
  pointScale = 1,
  exposure = 1,
  bloomStrength = 0.50,
  bloomThreshold,
  solidCore = 1.0,
  bokehField = 'monument-stardust',
  bokehIntensity = 1,
  bokehSeed = 202509,
  morphData = null,
  morphTargetOffset = [0, 0, 0],
  morphTargetRotation = [0, 0, 0],
  morphTargetScale = 1,
  morphProgress = 0,
  morphSwirl = 0.36,
  coalesce = 1,
  coalesceMode = 'spiral-vortex',
  dissolve = 0,
  dissolvePersist = 0,
  ribbonProgress = 1,
  ribbonWave = 0,
  renderStyle,
  emanate,
  nightRelight,
  nightLookMode: nightLookModeProp,
  fineDetail = false,
  opacity = 1,
  width,
  height,
  zIndex = 20,
}) => {
  const inheritedStyle = useContext(StardustStyleContext);
  const contextNightLook = useContext(NightLookContext);
  const nightLookMode: NightLookMode = contextNightLook !== 'default' ? contextNightLook : (nightLookModeProp ?? 'default');
  const activeStyle = renderStyle ?? inheritedStyle;
  const effectiveEmanate = emanate ?? 0.0;
  const frame = useCurrentFrame();
  const { fps, width: compW, height: compH } = useVideoConfig();
  const renderW = width ?? compW;
  const renderH = height ?? compH;
  const sec = frame / fps;

  const isMorphMode = Boolean(data && morphData);
  const offAX = worldOffset[0];
  const offAY = worldOffset[1];
  const offAZ = worldOffset[2];
  const rotAX = worldRotation[0];
  const rotAY = worldRotation[1];
  const rotAZ = worldRotation[2];
  const offBX = morphTargetOffset[0];
  const offBY = morphTargetOffset[1];
  const offBZ = morphTargetOffset[2];
  const rotBX = morphTargetRotation[0];
  const rotBY = morphTargetRotation[1];
  const rotBZ = morphTargetRotation[2];

  const { combinedData, targetData, mainParticleCount } = useMemo(() => {
    if (!data || data.length < 8) {
      return {
        combinedData: null as Float32Array | null,
        targetData: null as Float32Array | null,
        mainParticleCount: 0,
      };
    }
    const bokehBuf = bokehField === 'none' ? null : getStardustBokehField(bokehField, bokehSeed);
    if (morphData && morphData.length >= 8) {
      const pair = buildStardustMorphPair(
        data,
        morphData,
        worldScale,
        [offAX, offAY, offAZ],
        morphTargetScale,
        [offBX, offBY, offBZ],
        bokehBuf,
        [rotAX, rotAY, rotAZ],
        [rotBX, rotBY, rotBZ],
        false
      );
      const nMain = Math.max(Math.floor(data.length / 8), Math.floor(morphData.length / 8));
      return { combinedData: pair.primary, targetData: pair.target, mainParticleCount: nMain };
    }
    const nMain = Math.floor(data.length / 8);
    if (!bokehBuf) return { combinedData: data, targetData: null as Float32Array | null, mainParticleCount: nMain };
    const merged = new Float32Array(data.length + bokehBuf.length);
    merged.set(data, 0);
    merged.set(bokehBuf, data.length);
    return { combinedData: merged, targetData: null as Float32Array | null, mainParticleCount: nMain };
  }, [
    data,
    morphData,
    bokehField,
    bokehSeed,
    worldScale,
    offAX,
    offAY,
    offAZ,
    rotAX,
    rotAY,
    rotAZ,
    morphTargetScale,
    offBX,
    offBY,
    offBZ,
    rotBX,
    rotBY,
    rotBZ,
  ]);

  const particleCount = combinedData ? Math.floor(combinedData.length / 8) : 0;
  const isVisible = opacity > 0.001;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [contextEpoch, setContextEpoch] = useState(0);
  const contextLostRef = useRef(false);
  const disposingRef = useRef(false);
  const pendingRestoreHandleRef = useRef<number | null>(null);
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const glRef = useRef<{
    gl: WebGL2RenderingContext;
    pStar: WebGLProgram;
    pBlur: WebGLProgram;
    pComp: WebGLProgram;
    uStar: {
      res: WebGLUniformLocation | null;
      time: WebGLUniformLocation | null;
      camPos: WebGLUniformLocation | null;
      camTarget: WebGLUniformLocation | null;
      camUp: WebGLUniformLocation | null;
      hasCamUp: WebGLUniformLocation | null;
      fov: WebGLUniformLocation | null;
      roll: WebGLUniformLocation | null;
      defocus: WebGLUniformLocation | null;
      worldOffset: WebGLUniformLocation | null;
      worldRot: WebGLUniformLocation | null;
      worldScale: WebGLUniformLocation | null;
      worldOffsetB: WebGLUniformLocation | null;
      worldRotB: WebGLUniformLocation | null;
      worldScaleB: WebGLUniformLocation | null;
      isMorphMode: WebGLUniformLocation | null;
      windDir: WebGLUniformLocation | null;
      windStrength: WebGLUniformLocation | null;
    emanate: WebGLUniformLocation | null;
      pointScale: WebGLUniformLocation | null;
      exposure: WebGLUniformLocation | null;
      bokehIntensity: WebGLUniformLocation | null;
      coalesce: WebGLUniformLocation | null;
      coalesceMode: WebGLUniformLocation | null;
      dissolve: WebGLUniformLocation | null;
      dissolvePersist: WebGLUniformLocation | null;
      morph: WebGLUniformLocation | null;
      morphSwirl: WebGLUniformLocation | null;
      ribbonProgress: WebGLUniformLocation | null;
      ribbonWave: WebGLUniformLocation | null;
      coreWeight: WebGLUniformLocation | null;
      styleMode: WebGLUniformLocation | null;
      mistRange: WebGLUniformLocation | null;
      colShadow: WebGLUniformLocation | null;
      colMid: WebGLUniformLocation | null;
      colHighlight: WebGLUniformLocation | null;
      colEmber: WebGLUniformLocation | null;
      lightPos: WebGLUniformLocation | null;
      lightCol: WebGLUniformLocation | null;
      lightInt: WebGLUniformLocation | null;
      lightRad: WebGLUniformLocation | null;
      nightRelightA: WebGLUniformLocation | null;
      nightRelightB: WebGLUniformLocation | null;
      nightRelightC: WebGLUniformLocation | null;
      nightHazeCol: WebGLUniformLocation | null;
      fineDetail: WebGLUniformLocation | null;
      passMode: WebGLUniformLocation | null;
    };
    uBlur: {
      tex: WebGLUniformLocation | null;
      dir: WebGLUniformLocation | null;
      threshold: WebGLUniformLocation | null;
    };
    uComp: {
      sharp: WebGLUniformLocation | null;
      bloomTight: WebGLUniformLocation | null;
      bloomWide: WebGLUniformLocation | null;
      bloomStrength: WebGLUniformLocation | null;
      defocus: WebGLUniformLocation | null;
      res: WebGLUniformLocation | null;
    };
    vao: WebGLVertexArrayObject | null;
    quadVao: WebGLVertexArrayObject | null;
    vbo: WebGLBuffer | null;
    vboMorph: WebGLBuffer | null;
    morphEnabled: boolean;
    uploadedData: Float32Array | null;
    uploadedMorphData: Float32Array | null;
    fboSharp: StardustFboTarget;
    fboQ1: StardustFboTarget;
    fboQ2: StardustFboTarget;
    fboE1: StardustFboTarget;
    fboE2: StardustFboTarget;
    w: number;
    h: number;
    hasHalfFloat: boolean;
  } | null>(null);

  const releasePendingRestore = () => {
    if (restoreTimerRef.current !== null) {
      clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    const h = pendingRestoreHandleRef.current;
    if (h !== null) {
      pendingRestoreHandleRef.current = null;
      continueRender(h);
    }
  };

  const triggerContextAwait = (reason: string) => {
    contextLostRef.current = true;
    if (pendingRestoreHandleRef.current === null) {
      pendingRestoreHandleRef.current = delayRender(reason);
    }
    if (restoreTimerRef.current === null) {
      restoreTimerRef.current = setTimeout(() => {
        restoreTimerRef.current = null;
        try {
          cancelRender(new Error(`${reason} timed out after 8000ms.`));
        } catch {
          // cancelRender throws intentionally after recording failure
        }
        releasePendingRestore();
      }, 8000);
    }
  };

  useEffect(() => {
    disposingRef.current = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onLost = (e: Event) => {
      if (disposingRef.current) return;
      e.preventDefault();
      glRef.current = null;
      console.warn('StardustSculptureCanvas: WebGL2 context lost, awaiting restore...');
      triggerContextAwait('StardustSculptureCanvas waiting for WebGL2 context restore');
    };
    const onRestored = () => {
      if (disposingRef.current) return;
      if (restoreTimerRef.current !== null) {
        clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
      contextLostRef.current = false;
      glRef.current = null;
      setContextEpoch((v) => v + 1);
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    return () => {
      disposingRef.current = true;
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      releasePendingRestore();
      const st = glRef.current;
      if (!st) return;
      const { gl } = st;
      try {
        if (!gl.isContextLost()) {
          gl.deleteProgram(st.pStar);
          gl.deleteProgram(st.pBlur);
          gl.deleteProgram(st.pComp);
          if (st.vao) gl.deleteVertexArray(st.vao);
          if (st.quadVao) gl.deleteVertexArray(st.quadVao);
          if (st.vbo) gl.deleteBuffer(st.vbo);
          if (st.vboMorph) gl.deleteBuffer(st.vboMorph);
          for (const f of [st.fboSharp, st.fboQ1, st.fboQ2, st.fboE1, st.fboE2]) {
            gl.deleteFramebuffer(f.fbo);
            gl.deleteTexture(f.tex);
            if (f.depthRb) gl.deleteRenderbuffer(f.depthRb);
          }
          if (!canvas.isConnected) {
            gl.getExtension('WEBGL_lose_context')?.loseContext();
          }
        }
      } catch {
        // Ignore cleanup errors when context is already lost
      }
      glRef.current = null;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    if (!isVisible) {
      releasePendingRestore();
      return undefined;
    }

    // 必须在上下文重建完成并真正重绘（且 gl.finish）之后再 continueRender，严禁先放行截帧导致白屏/黑帧
    const waitForContextRestore = (reason: string) => {
      triggerContextAwait(reason);
      return undefined;
    };

    let st = glRef.current;
    if (st && (st.gl.isContextLost() || contextLostRef.current)) {
      glRef.current = null;
      st = null;
    }
    if (!combinedData || particleCount <= 0) {
      if (st && !st.gl.isContextLost() && !contextLostRef.current) {
        const { gl } = st;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, renderW, renderH);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.flush();
        if (pendingRestoreHandleRef.current !== null) {
          gl.finish();
          releasePendingRestore();
        }
      } else if (!contextLostRef.current && pendingRestoreHandleRef.current !== null) {
        const gl = canvas.getContext('webgl2', {
          alpha: true,
          premultipliedAlpha: true,
          antialias: false,
          depth: false,
          preserveDrawingBuffer: true,
          powerPreference: 'high-performance',
        });
        if (!gl || gl.isContextLost()) {
          return waitForContextRestore('StardustSculptureCanvas waiting for WebGL2 context restore');
        }
        if (canvas.width !== renderW || canvas.height !== renderH) {
          canvas.width = renderW;
          canvas.height = renderH;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, renderW, renderH);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.flush();
        gl.finish();
        releasePendingRestore();
      }
      return undefined;
    }

    if (!st) {
      const gl = canvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
      if (!gl || gl.isContextLost() || contextLostRef.current) {
        return waitForContextRestore('StardustSculptureCanvas waiting for WebGL2 context restore');
      }

      const hasHalfFloat = Boolean(gl.getExtension('EXT_color_buffer_float'));
      const pStar = compileStardustProg(gl, STARDUST_VERT, STARDUST_FRAG);
      const pBlur = compileStardustProg(gl, STARDUST_QUAD_VERT, STARDUST_BLUR_FRAG);
      const pComp = compileStardustProg(gl, STARDUST_QUAD_VERT, STARDUST_COMP_FRAG);

      const uStar = {
        res: gl.getUniformLocation(pStar, 'u_res'),
        time: gl.getUniformLocation(pStar, 'u_time'),
        camPos: gl.getUniformLocation(pStar, 'u_camPos'),
        camTarget: gl.getUniformLocation(pStar, 'u_camTarget'),
        camUp: gl.getUniformLocation(pStar, 'u_camUp'),
        hasCamUp: gl.getUniformLocation(pStar, 'u_hasCamUp'),
        fov: gl.getUniformLocation(pStar, 'u_fov'),
        roll: gl.getUniformLocation(pStar, 'u_roll'),
        defocus: gl.getUniformLocation(pStar, 'u_defocus'),
        worldOffset: gl.getUniformLocation(pStar, 'u_worldOffset'),
        worldRot: gl.getUniformLocation(pStar, 'u_worldRot'),
        worldScale: gl.getUniformLocation(pStar, 'u_worldScale'),
        worldOffsetB: gl.getUniformLocation(pStar, 'u_worldOffsetB'),
        worldRotB: gl.getUniformLocation(pStar, 'u_worldRotB'),
        worldScaleB: gl.getUniformLocation(pStar, 'u_worldScaleB'),
        isMorphMode: gl.getUniformLocation(pStar, 'u_isMorphMode'),
        windDir: gl.getUniformLocation(pStar, 'u_windDir'),
        windStrength: gl.getUniformLocation(pStar, 'u_windStrength'),
        emanate: gl.getUniformLocation(pStar, 'u_emanate'),
        pointScale: gl.getUniformLocation(pStar, 'u_pointScale'),
        exposure: gl.getUniformLocation(pStar, 'u_exposure'),
        bokehIntensity: gl.getUniformLocation(pStar, 'u_bokehIntensity'),
        coalesce: gl.getUniformLocation(pStar, 'u_coalesce'),
        coalesceMode: gl.getUniformLocation(pStar, 'u_coalesceMode'),
        dissolve: gl.getUniformLocation(pStar, 'u_dissolve'),
        dissolvePersist: gl.getUniformLocation(pStar, 'u_dissolvePersist'),
        morph: gl.getUniformLocation(pStar, 'u_morph'),
        morphSwirl: gl.getUniformLocation(pStar, 'u_morphSwirl'),
        ribbonProgress: gl.getUniformLocation(pStar, 'u_ribbonProgress'),
        ribbonWave: gl.getUniformLocation(pStar, 'u_ribbonWave'),
        coreWeight: gl.getUniformLocation(pStar, 'u_coreWeight'),
        styleMode: gl.getUniformLocation(pStar, 'u_styleMode'),
        mistRange: gl.getUniformLocation(pStar, 'u_mistRange'),
        colShadow: gl.getUniformLocation(pStar, 'u_colShadow'),
        colMid: gl.getUniformLocation(pStar, 'u_colMid'),
        colHighlight: gl.getUniformLocation(pStar, 'u_colHighlight'),
        colEmber: gl.getUniformLocation(pStar, 'u_colEmber'),
        lightPos: gl.getUniformLocation(pStar, 'u_lightPos'),
        lightCol: gl.getUniformLocation(pStar, 'u_lightCol'),
        lightInt: gl.getUniformLocation(pStar, 'u_lightInt'),
        lightRad: gl.getUniformLocation(pStar, 'u_lightRad'),
        nightRelightA: gl.getUniformLocation(pStar, 'u_nightRelightA'),
        nightRelightB: gl.getUniformLocation(pStar, 'u_nightRelightB'),
        nightRelightC: gl.getUniformLocation(pStar, 'u_nightRelightC'),
        nightHazeCol: gl.getUniformLocation(pStar, 'u_nightHazeCol'),
        fineDetail: gl.getUniformLocation(pStar, 'u_fineDetail'),
        passMode: gl.getUniformLocation(pStar, 'u_passMode'),
      };
      const uBlur = {
        tex: gl.getUniformLocation(pBlur, 'u_tex'),
        dir: gl.getUniformLocation(pBlur, 'u_dir'),
        threshold: gl.getUniformLocation(pBlur, 'u_threshold'),
      };
      const uComp = {
        sharp: gl.getUniformLocation(pComp, 'u_sharp'),
        bloomTight: gl.getUniformLocation(pComp, 'u_bloomTight'),
        bloomWide: gl.getUniformLocation(pComp, 'u_bloomWide'),
        bloomStrength: gl.getUniformLocation(pComp, 'u_bloomStrength'),
        defocus: gl.getUniformLocation(pComp, 'u_defocus'),
        res: gl.getUniformLocation(pComp, 'u_res'),
      };

      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      const vboMorph = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      const stride = 8 * 4;
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 1, gl.FLOAT, false, stride, 3 * 4);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 4 * 4);

      // 非变形模式下默认禁用 a_posB/a_sizeB/a_metaB 并仅占 32 字节占位缓冲，避免 13.8MB 冗余显存与双倍顶点带宽
      gl.bindBuffer(gl.ARRAY_BUFFER, vboMorph);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(8), gl.STATIC_DRAW);
      gl.vertexAttribPointer(3, 3, gl.FLOAT, false, stride, 0);
      gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 3 * 4);
      gl.vertexAttribPointer(5, 4, gl.FLOAT, false, stride, 4 * 4);
      gl.disableVertexAttribArray(3);
      gl.disableVertexAttribArray(4);
      gl.disableVertexAttribArray(5);
      gl.vertexAttrib3f(3, 0, 0, 0);
      gl.vertexAttrib1f(4, 0);
      gl.vertexAttrib4f(5, 0, 0, 0, 0);

      const quadVao = gl.createVertexArray();
      const qw = Math.max(64, Math.floor(renderW / 4));
      const qh = Math.max(64, Math.floor(renderH / 4));
      const ew = Math.max(32, Math.floor(renderW / 8));
      const eh = Math.max(32, Math.floor(renderH / 8));

      st = {
        gl,
        pStar,
        pBlur,
        pComp,
        uStar,
        uBlur,
        uComp,
        vao,
        quadVao,
        vbo,
        vboMorph,
        morphEnabled: false,
        uploadedData: null,
        uploadedMorphData: null,
        fboSharp: createStardustFbo(gl, renderW, renderH, hasHalfFloat, true),
        fboQ1: createStardustFbo(gl, qw, qh, hasHalfFloat),
        fboQ2: createStardustFbo(gl, qw, qh, hasHalfFloat),
        fboE1: createStardustFbo(gl, ew, eh, hasHalfFloat),
        fboE2: createStardustFbo(gl, ew, eh, hasHalfFloat),
        w: renderW,
        h: renderH,
        hasHalfFloat,
      };
      glRef.current = st;
    } else if (st.w !== renderW || st.h !== renderH) {
      const { gl } = st;
      for (const f of [st.fboSharp, st.fboQ1, st.fboQ2, st.fboE1, st.fboE2]) {
        gl.deleteFramebuffer(f.fbo);
        gl.deleteTexture(f.tex);
        if (f.depthRb) gl.deleteRenderbuffer(f.depthRb);
      }
      const qw = Math.max(64, Math.floor(renderW / 4));
      const qh = Math.max(64, Math.floor(renderH / 4));
      const ew = Math.max(32, Math.floor(renderW / 8));
      const eh = Math.max(32, Math.floor(renderH / 8));
      st.fboSharp = createStardustFbo(gl, renderW, renderH, st.hasHalfFloat, true);
      st.fboQ1 = createStardustFbo(gl, qw, qh, st.hasHalfFloat);
      st.fboQ2 = createStardustFbo(gl, qw, qh, st.hasHalfFloat);
      st.fboE1 = createStardustFbo(gl, ew, eh, st.hasHalfFloat);
      st.fboE2 = createStardustFbo(gl, ew, eh, st.hasHalfFloat);
      st.w = renderW;
      st.h = renderH;
    }

    const { gl, pStar, pBlur, pComp, uStar, uBlur, uComp, vao, quadVao, vbo, vboMorph, fboSharp, fboQ1, fboQ2, fboE1, fboE2 } = st;
    if (st.uploadedData !== combinedData) {
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, combinedData, gl.STATIC_DRAW);
      st.uploadedData = combinedData;
    }
    const wantMorph = Boolean(isMorphMode && targetData && targetData.length >= 8);
    if (wantMorph !== st.morphEnabled) {
      gl.bindVertexArray(vao);
      if (wantMorph) {
        gl.enableVertexAttribArray(3);
        gl.enableVertexAttribArray(4);
        gl.enableVertexAttribArray(5);
      } else {
        gl.disableVertexAttribArray(3);
        gl.disableVertexAttribArray(4);
        gl.disableVertexAttribArray(5);
      }
      st.morphEnabled = wantMorph;
    }
    if (wantMorph && targetData && st.uploadedMorphData !== targetData) {
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vboMorph);
      gl.bufferData(gl.ARRAY_BUFFER, targetData, gl.STATIC_DRAW);
      st.uploadedMorphData = targetData;
    }

    const pal: StardustPalette = {
      shadow: palette?.shadow ?? STARDUST_PALETTE_BRONZE_GOLD.shadow,
      mid: palette?.mid ?? STARDUST_PALETTE_BRONZE_GOLD.mid,
      highlight: palette?.highlight ?? STARDUST_PALETTE_BRONZE_GOLD.highlight,
      ember: palette?.ember ?? STARDUST_PALETTE_BRONZE_GOLD.ember,
    };

    const camFov = typeof camera.fov === 'number' && Number.isFinite(camera.fov) ? camera.fov : 1.5;
    const camRoll = typeof camera.roll === 'number' && Number.isFinite(camera.roll) ? camera.roll : 0;
    const camDefocus = typeof camera.defocus === 'number' && Number.isFinite(camera.defocus) ? camera.defocus : 0;

    const sStep = (e0: number, e1: number, x: number) => {
      const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-5, e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    // 旋聚期间由单粒子 partCore 逐粒滑入表面后再结晶，Pass 1A 全程柔滑 SRC_ALPHA 零急刹、零跳亮
    const coreCoalesceGate =
      coalesceMode === 'cinema21' ? sStep(0.46, 0.54, coalesce) : sStep(0.32, 0.52, coalesce);
    const coreCaps: Record<StardustRenderStyle, number> = {
      original: 1.0,
      'airy-stardust': 0.16,
      'dark-bronze': 1.0,
      'hybrid-rim': 0.78,
      'airy-a1': 0.24,
      'airy-a2': 0.34,
      'airy-a3': 0.28,
      'airy-a4': 0.26,
      'hybrid-c1': 0.82,
      'hybrid-c2': 0.76,
      'hybrid-c3': 0.80,
      'hybrid-c4': 0.56,
      'monument-c1': 0.98,
    };
    const isPureDots = Boolean(
      nightRelight && (nightRelight.strength ?? 1.0) > 0.001 && nightLookMode.startsWith('pure-dots-')
    );
    const isNightSculpt = Boolean(
      nightRelight && (nightRelight.strength ?? 1.0) > 0.001 && (nightLookMode.startsWith('sculpt-') || isPureDots)
    );
    const effectiveStyle: StardustRenderStyle = isNightSculpt ? 'monument-c1' : activeStyle;
    const effectiveWindStrength = isNightSculpt ? (dissolve > 0.01 ? windStrength : 0.0) : windStrength;
    const effectivePointScale = isPureDots ? Math.max(pointScale, 0.92) : isNightSculpt ? Math.max(pointScale, 0.88) : pointScale;
    const effectiveExposure = isNightSculpt ? Math.max(exposure, 0.92) : exposure;
    const effectiveBloomStrength = isPureDots
      ? 0.24
      : isNightSculpt
        ? Math.min(Math.max(bloomStrength, 0.21), 0.24)
        : bloomStrength;
    const effectiveSolidCore = Math.min(solidCore, coreCaps[effectiveStyle] ?? 1.0);
    const activeCoreWeight =
      ribbonWave > 0.001
        ? 0
        : Math.max(0, Math.min(1, effectiveSolidCore)) *
          coreCoalesceGate *
          (1 - sStep(0.90, 0.995, dissolve));
    const effectiveBloomThreshold = isPureDots
      ? 0.68
      : isNightSculpt
        ? Math.min(bloomThreshold ?? 0.78, 0.78)
        : (bloomThreshold ?? (ribbonWave > 0.001 ? 0.34 : 0.72));

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboSharp.fbo);
    gl.viewport(0, 0, fboSharp.w, fboSharp.h);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(pStar);
    gl.bindVertexArray(vao);
    gl.uniform2f(uStar.res, fboSharp.w, fboSharp.h);
    gl.uniform1f(uStar.time, sec);
    gl.uniform3f(uStar.camPos, camera.pos[0], camera.pos[1], camera.pos[2]);
    gl.uniform3f(uStar.camTarget, camera.target[0], camera.target[1], camera.target[2]);
    const camUp = camera.up;
    const hasCamUp = Boolean(
      camUp &&
        Number.isFinite(camUp[0]) &&
        Number.isFinite(camUp[1]) &&
        Number.isFinite(camUp[2]) &&
        camUp[0] * camUp[0] + camUp[1] * camUp[1] + camUp[2] * camUp[2] > 1e-6
    );
    const isStardustCameraUpPreRolled = (): boolean => {
      if (camera.upPreRolled === true) return true;
      if (camera.upPreRolled === false) return false;
      if ((camUp as { __cinemaRigPreRolled?: boolean } | undefined)?.__cinemaRigPreRolled === true) return true;
      if (!hasCamUp || !camUp || !Number.isFinite(camRoll) || Math.abs(camRoll) <= 1e-7) return false;
      const norm = (x: number, y: number, z: number, fb: [number, number, number]): [number, number, number] => {
        const l = Math.hypot(x, y, z);
        return l > 1e-7 ? [x / l, y / l, z / l] : fb;
      };
      const fwd = norm(
        camera.target[0] - camera.pos[0],
        camera.target[1] - camera.pos[1],
        camera.target[2] - camera.pos[2],
        [0, 0, -1]
      );
      const d = camUp[0] * fwd[0] + camUp[1] * fwd[1] + camUp[2] * fwd[2];
      const ux = camUp[0] - fwd[0] * d;
      const uy = camUp[1] - fwd[1] * d;
      const uz = camUp[2] - fwd[2] * d;
      if (Math.hypot(ux, uy, uz) <= 1e-5) return false;
      const uNorm = norm(ux, uy, uz, [0, 1, 0]);
      const ay = Math.abs(fwd[1]);
      const t = Math.max(0, Math.min(1, (ay - 0.85) / 0.145));
      const tPole = t * t * (3 - 2 * t);
      const hMax = Math.max(Math.abs(fwd[0]), Math.abs(fwd[2]));
      const hLen = Math.hypot(fwd[0], fwd[2]);
      const poleSign = fwd[1] <= 0 ? 1 : -1;
      const poleX = hMax > 1e-12 ? poleSign * (fwd[0] / hLen) : 0;
      const poleZ = hMax > 1e-12 ? poleSign * (fwd[2] / hLen) : (fwd[1] <= 0 ? -1 : 1);
      const wu = norm(poleX * tPole, 1 - tPole, poleZ * tPole, [0, 1, 0]);
      let rx0 = fwd[1] * wu[2] - fwd[2] * wu[1];
      let ry0 = fwd[2] * wu[0] - fwd[0] * wu[2];
      let rz0 = fwd[0] * wu[1] - fwd[1] * wu[0];
      if (rx0 * rx0 + ry0 * ry0 + rz0 * rz0 < 1e-6) { rx0 = 1; ry0 = 0; rz0 = 0; }
      const r0 = norm(rx0, ry0, rz0, [1, 0, 0]);
      const u0 = norm(r0[1] * fwd[2] - r0[2] * fwd[1], r0[2] * fwd[0] - r0[0] * fwd[2], r0[0] * fwd[1] - r0[1] * fwd[0], [0, 1, 0]);
      const cr = Math.cos(camRoll);
      const sr = Math.sin(camRoll);
      const diff = Math.hypot(
        uNorm[0] - (-r0[0] * sr + u0[0] * cr),
        uNorm[1] - (-r0[1] * sr + u0[1] * cr),
        uNorm[2] - (-r0[2] * sr + u0[2] * cr)
      );
      const angMod = Math.abs((((camRoll + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) - Math.PI);
      const tol = Math.min(1e-4, Math.max(1e-7, angMod * 0.05));
      return diff <= tol;
    };
    const isPreRolled = isStardustCameraUpPreRolled();
    const effRoll = hasCamUp && isPreRolled ? 0 : camRoll;
    gl.uniform3f(
      uStar.camUp,
      hasCamUp ? camUp![0] : 0,
      hasCamUp ? camUp![1] : 0,
      hasCamUp ? camUp![2] : 0
    );
    gl.uniform1f(uStar.hasCamUp, hasCamUp ? 1.0 : 0.0);
    gl.uniform1f(uStar.fov, camFov);
    gl.uniform1f(uStar.roll, effRoll);
    gl.uniform1f(uStar.defocus, camDefocus);
    gl.uniform3f(uStar.worldOffset, worldOffset[0], worldOffset[1], worldOffset[2]);
    gl.uniform3f(uStar.worldRot, worldRotation[0], worldRotation[1], worldRotation[2]);
    gl.uniform1f(uStar.worldScale, worldScale);
    gl.uniform3f(uStar.worldOffsetB, morphTargetOffset[0], morphTargetOffset[1], morphTargetOffset[2]);
    gl.uniform3f(uStar.worldRotB, morphTargetRotation[0], morphTargetRotation[1], morphTargetRotation[2]);
    gl.uniform1f(uStar.worldScaleB, morphTargetScale);
    gl.uniform1f(uStar.isMorphMode, wantMorph ? 1.0 : 0.0);
    gl.uniform3f(uStar.windDir, windDir[0], windDir[1], windDir[2]);
    gl.uniform1f(uStar.windStrength, effectiveWindStrength);
    gl.uniform1f(uStar.emanate, effectiveEmanate);
    gl.uniform1f(uStar.pointScale, effectivePointScale);
    gl.uniform1f(uStar.exposure, effectiveExposure);
    gl.uniform1f(uStar.bokehIntensity, bokehIntensity);
    gl.uniform1f(uStar.coalesce, coalesce);
    const coalesceModeNum =
      coalesceMode === 'beam-pour'
        ? 0
        : coalesceMode === 'wind-carve'
          ? 2
          : coalesceMode === 'mist-reveal'
            ? 3
            : coalesceMode === 'cinema21'
              ? 4
              : 1;
    gl.uniform1f(uStar.coalesceMode, coalesceModeNum);
    gl.uniform1f(uStar.dissolve, dissolve);
    gl.uniform1f(uStar.dissolvePersist, dissolvePersist);
    gl.uniform1f(uStar.morph, wantMorph ? Math.max(0, Math.min(1, morphProgress)) : 0);
    gl.uniform1f(uStar.morphSwirl, morphSwirl);
    gl.uniform1f(uStar.ribbonProgress, ribbonProgress);
    gl.uniform1f(uStar.ribbonWave, ribbonWave);
    gl.uniform1f(uStar.coreWeight, activeCoreWeight);
    const styleNums: Record<StardustRenderStyle, number> = {
      original: 0.0,
      'airy-stardust': 1.0,
      'dark-bronze': 2.0,
      'hybrid-rim': 3.0,
      'airy-a1': 4.0,
      'airy-a2': 5.0,
      'airy-a3': 6.0,
      'airy-a4': 7.0,
      'hybrid-c1': 8.0,
      'hybrid-c2': 9.0,
      'hybrid-c3': 10.0,
      'hybrid-c4': 11.0,
      'monument-c1': 12.0,
    };
    const styleModeNum = styleNums[effectiveStyle] ?? 0.0;
    gl.uniform1f(uStar.styleMode, styleModeNum);
    gl.uniform2f(
      uStar.mistRange,
      lowerMistRange ? lowerMistRange[0] : 0,
      lowerMistRange ? lowerMistRange[1] : -1
    );
    gl.uniform3f(uStar.colShadow, pal.shadow[0], pal.shadow[1], pal.shadow[2]);
    gl.uniform3f(uStar.colMid, pal.mid[0], pal.mid[1], pal.mid[2]);
    gl.uniform3f(uStar.colHighlight, pal.highlight[0], pal.highlight[1], pal.highlight[2]);
    gl.uniform3f(uStar.colEmber, pal.ember[0], pal.ember[1], pal.ember[2]);

    const lp = pointLight?.pos ?? [0, 0, 0];
    const lc = pointLight?.color ?? pal.ember;
    gl.uniform3f(uStar.lightPos, lp[0], lp[1], lp[2]);
    gl.uniform3f(uStar.lightCol, lc[0], lc[1], lc[2]);
    gl.uniform1f(uStar.lightInt, pointLight?.intensity ?? 0);
    gl.uniform1f(uStar.lightRad, pointLight?.radius ?? 0.8);

    if (nightRelight && (nightRelight.strength ?? 1.0) > 0.001) {
      const xb = nightRelight.xBounds ?? [0, 1];
      const yb = nightRelight.yBounds ?? [-0.85, 0.85];
      const hc = nightRelight.hazeColor ?? [0.05, 0.10, 0.19];
      gl.uniform4f(
        uStar.nightRelightA,
        nightRelight.strength ?? 1.0,
        nightRelight.backShade ?? 0.35,
        nightRelight.bottomShade ?? 0.45,
        nightRelight.rimDamp ?? 0.85
      );
      gl.uniform4f(uStar.nightRelightB, xb[0], xb[1], yb[0], yb[1]);
      const nightLookNum =
        nightLookMode === 'cinema-dual'
          ? 1.0
          : nightLookMode === 'airy-stardust'
            ? 2.0
            : nightLookMode === 'obsidian-rim'
              ? 3.0
              : nightLookMode === 'ink-celadon'
                ? 4.0
                : nightLookMode === 'heroic-bronze'
                  ? 5.0
                  : nightLookMode === 'sculpt-monument'
                    ? 11.0
                    : nightLookMode === 'sculpt-warm-night'
                      ? 12.0
                      : nightLookMode === 'sculpt-moonstone'
                        ? 13.0
                        : nightLookMode === 'sculpt-bronze'
                          ? 14.0
                          : nightLookMode === 'sculpt-obsidian'
                            ? 15.0
                            : nightLookMode === 'pure-dots-crisp'
                              ? 16.0
                              : nightLookMode === 'pure-dots-uniform'
                                ? 17.0
                                : 0.0;
      gl.uniform4f(
        uStar.nightRelightC,
        nightRelight.keySide ?? 0.0,
        nightRelight.highlightSoft ?? 0.85,
        nightRelight.hazeMix ?? 0.15,
        nightLookNum
      );
      gl.uniform3f(uStar.nightHazeCol, hc[0], hc[1], hc[2]);
    } else {
      gl.uniform4f(uStar.nightRelightA, 0, 0, 0, 0);
      gl.uniform4f(uStar.nightRelightB, 0, 1, -1, 1);
      gl.uniform4f(uStar.nightRelightC, 0, 0, 0, 0);
      gl.uniform3f(uStar.nightHazeCol, 0.05, 0.10, 0.19);
    }
    gl.uniform1f(uStar.fineDetail, fineDetail ? 1.0 : 0.0);

    if (activeCoreWeight > 0.02 && mainParticleCount > 0) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      if (isPureDots) {
        // 纯光点模式：Pass 1A 仅写入不可见硬件深度遮挡壁（零泥塑色彩！），彻底杜绝背面粒子穿帮又保持 100% 通透光点！
        gl.colorMask(false, false, false, false);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.uniform1f(uStar.passMode, 0.0);
        gl.drawArrays(gl.POINTS, 0, mainParticleCount);
        gl.colorMask(true, true, true, true);
      } else {
        if (activeCoreWeight >= 0.96 && coalesce >= 0.999) {
          gl.depthMask(true);
          gl.disable(gl.BLEND);
        } else {
          gl.depthMask(true);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        }
        gl.uniform1f(uStar.passMode, 0.0);
        gl.drawArrays(gl.POINTS, 0, mainParticleCount);
      }
    }

    if (activeCoreWeight > 0.02) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(false);
    } else {
      gl.disable(gl.DEPTH_TEST);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.uniform1f(uStar.passMode, 1.0);
    gl.drawArrays(gl.POINTS, 0, particleCount);

    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(true);

    gl.disable(gl.BLEND);
    gl.useProgram(pBlur);
    gl.bindVertexArray(quadVao);
    gl.uniform1i(uBlur.tex, 0);

    const runBlur = (srcTex: WebGLTexture, dst: StardustFboTarget, dx: number, dy: number, threshold: number) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, dst.w, dst.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.uniform2f(uBlur.dir, dx, dy);
      gl.uniform1f(uBlur.threshold, threshold);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    runBlur(fboSharp.tex, fboQ1, 1.35 / fboQ1.w, 0, effectiveBloomThreshold);
    runBlur(fboQ1.tex, fboQ2, 0, 1.35 / fboQ2.h, 0);
    runBlur(fboQ2.tex, fboE1, 2.0 / fboE1.w, 0, 0);
    runBlur(fboE1.tex, fboE2, 0, 2.0 / fboE2.h, 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, renderW, renderH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(pComp);
    gl.bindVertexArray(quadVao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fboSharp.tex);
    gl.uniform1i(uComp.sharp, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, fboQ2.tex);
    gl.uniform1i(uComp.bloomTight, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, fboE2.tex);
    gl.uniform1i(uComp.bloomWide, 2);

    gl.uniform1f(uComp.bloomStrength, effectiveBloomStrength);
    gl.uniform1f(uComp.defocus, camDefocus);
    gl.uniform2f(uComp.res, renderW, renderH);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
    gl.flush();
    if (gl.isContextLost() || contextLostRef.current) {
      glRef.current = null;
      contextLostRef.current = true;
      return waitForContextRestore('StardustSculptureCanvas lost WebGL2 context mid-frame');
    }
    if (pendingRestoreHandleRef.current !== null) {
      gl.finish();
      releasePendingRestore();
    }
    return undefined;
  }, [
    combinedData,
    targetData,
    isMorphMode,
    morphProgress,
    morphSwirl,
    particleCount,
    mainParticleCount,
    isVisible,
    contextEpoch,
    camera,
    palette,
    pointLight,
    worldOffset,
    worldRotation,
    worldScale,
    morphTargetOffset,
    morphTargetRotation,
    morphTargetScale,
    windDir,
    windStrength,
    lowerMistRange,
    pointScale,
    exposure,
    bloomStrength,
    bloomThreshold,
    solidCore,
    activeStyle,
    nightLookMode,
    fineDetail,
    effectiveEmanate,
    nightRelight,
    bokehIntensity,
    coalesce,
    coalesceMode,
    dissolve,
    dissolvePersist,
    ribbonProgress,
    ribbonWave,
    sec,
    renderW,
    renderH,
  ]);

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', opacity, zIndex }}>
      <canvas ref={canvasRef} width={renderW} height={renderH} style={{ width: '100%', height: '100%', display: 'block' }} />
    </AbsoluteFill>
  );
};
