import React from 'react';
import { AbsoluteFill, interpolate } from 'remotion';

/**
 * 通用多文法动机化切境引擎（纯码影业标准模板，适用于任意题材）
 * 彻底告别千篇一律的线性 opacity 叠化（脏重影），按相邻镜头的空间与情绪关系选用：
 * 1. ink-dip                : 零重影黑场呼吸（前镜过中点前压暗收束 → 后镜自暗中绽开）
 * 2. rack-push / rack-pull  : 光学镜头拉焦推拉（scale 推拉 + 光学散焦 blur 0↔13px）
 * 3. wipe-left / wipe-right / wipe-up : 柔边画卷拭擦（宽羽化 CSS mask-image + 轻微定向运镜）
 * 4. iris-warm              : 光心径向绽放（从光源或视觉焦点向外铺开）
 * 5. whip-push / whip-dive  : 动势急推与俯冲匹配剪辑（高速三次缓动位移 + 方向虚化）
 * 6. river-pan              : 水平摇镜衔接（同向横移 + 软边交接）
 * 7. sun-bloom              : 暖光微过曝/破晓衔接
 * 8. ribbon-sweep           : 星河丝带波峰绽放（自画面右中下 74% 62% 超宽 76% 柔边羽化向外铺开，零硬圈洞）
 */
export type CinemaCutType =
  | 'none'
  | 'ink-dip'
  | 'rack-push'
  | 'rack-pull'
  | 'wipe-left'
  | 'wipe-right'
  | 'wipe-up'
  | 'iris-warm'
  | 'reverse-iris'
  | 'horizon-split'
  | 'shutter-cut'
  | 'whip-push'
  | 'whip-dive'
  | 'river-pan'
  | 'sun-bloom'
  | 'ribbon-sweep';

function easeInOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function easeOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - x, 3);
}

function easeInCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * x;
}

export interface CinemaShotProps {
  sec: number;
  startSec: number;
  endSec: number;
  inType?: CinemaCutType;
  outType?: CinemaCutType;
  inDur?: number;
  outDur?: number;
  /** 窄画幅可按主体到平台边界的余量收窄摇镜距离。 */
  panPixels?: number;
  /** 当下一镜头入场时长大于本镜 outDur 时，可选延长离场垫底时长以杜绝遮罩未扫完提前卸载闪黑 */
  outLingerDur?: number;
  /**
   * 连续分幕下是否在 [endSec, endSec + max(outDur, outLingerDur)] 将离场镜头顺延垫在下层供后镜覆盖。
   * 遮罩擦除/推拉类切境默认 true（消除连续时间轴切点闪黑），ink-dip / sun-bloom 黑白呼吸默认 false；
   * 若下一画面是独立切屏尾屏，建议传 false。
   */
  outOverlap?: boolean;
  /** 图层层级：注意使用 wipe-* / iris-warm / river-pan 时，入场镜头 zIndex 必须高于离场镜头，确保柔边遮罩正常覆盖前镜 */
  zIndex?: number;
  children: React.ReactNode;
}

function isOverlapCut(t: CinemaCutType): boolean {
  return t !== 'none' && t !== 'ink-dip' && t !== 'sun-bloom';
}

/**
 * 单个电影镜头容器：非活跃时间窗直接返回 null 释放 WebGL 上下文，活跃时自动驱动入场/离场光学变换。
 */
export const CinemaShot: React.FC<CinemaShotProps> = ({
  sec,
  startSec,
  endSec,
  inType = 'ink-dip',
  outType = 'ink-dip',
  inDur = 0.85,
  outDur = 0.85,
  outLingerDur,
  outOverlap,
  panPixels = 64,
  zIndex = 10,
  children,
}) => {
  const lingerSpan = Math.max(outDur, outLingerDur ?? 0);
  const lingerOut = lingerSpan > 0 && (outOverlap ?? isOverlapCut(outType)) ? lingerSpan : 0;
  if (sec < startSec - 0.05 || sec > endSec + lingerOut + 0.05) return null;

  // 切点前 50ms 仅挂载预热 WebGL/Canvas，保持全透明不可见以杜绝提前露底
  if (sec < startSec - 1e-6) {
    if (inType === 'none' || inDur <= 0) return null;
    return (
      <AbsoluteFill style={{ zIndex, opacity: 0, pointerEvents: 'none' }}>
        {children}
      </AbsoluteFill>
    );
  }

  const pIn = inDur > 0 && inType !== 'none' ? Math.max(0, Math.min(1, (sec - startSec) / inDur)) : 1;
  const pOut =
    lingerSpan > 0 && outType !== 'none'
      ? Math.max(0, Math.min(1, (endSec + lingerOut - sec) / lingerSpan))
      : 1;

  let opacity = 1;
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let blur = 0;
  let bright = 1;
  let maskImage: string | undefined;

  if (pIn < 1) {
    const e = easeOutCubic(pIn);
    const eIO = easeInOutCubic(pIn);
    switch (inType) {
      case 'ink-dip': {
        const local = Math.max(0, Math.min(1, (pIn - 0.32) / 0.68));
        const el = easeOutCubic(local);
        opacity = el;
        scale = 1.035 - 0.035 * el;
        bright = 0.42 + 0.58 * el;
        break;
      }
      case 'rack-push': {
        opacity = eIO;
        scale = 1.09 - 0.09 * e;
        blur = (1 - e) * 13;
        bright = 0.72 + 0.28 * e;
        break;
      }
      case 'rack-pull': {
        opacity = eIO;
        scale = 0.94 + 0.06 * e;
        blur = (1 - e) * 11;
        bright = 0.75 + 0.25 * e;
        break;
      }
      case 'wipe-left': {
        const front = -2 + eIO * 144;
        const back = front - 40;
        maskImage = `linear-gradient(264deg, #000 ${Math.max(0, back).toFixed(1)}%, transparent ${Math.min(100, front).toFixed(1)}%)`;
        tx = (1 - e) * 32;
        scale = 1.015 - 0.015 * e;
        break;
      }
      case 'wipe-right': {
        const front = -2 + eIO * 144;
        const back = front - 40;
        maskImage = `linear-gradient(94deg, #000 ${Math.max(0, back).toFixed(1)}%, transparent ${Math.min(100, front).toFixed(1)}%)`;
        tx = -(1 - e) * 32;
        scale = 1.015 - 0.015 * e;
        break;
      }
      case 'wipe-up': {
        const front = -2 + eIO * 144;
        const back = front - 40;
        maskImage = `linear-gradient(0deg, #000 ${Math.max(0, back).toFixed(1)}%, transparent ${Math.min(100, front).toFixed(1)}%)`;
        ty = (1 - e) * 36;
        scale = 1.02 - 0.02 * e;
        break;
      }
      case 'iris-warm': {
        // 宽羽化径向光幕（64% 柔边过渡，彻底消除窄边缘形成的硬圈洞观感；pIn=0 时从全透明平滑启幕）
        const r = eIO * 162;
        maskImage = `radial-gradient(circle at 50% 52%, #000 ${Math.max(0, r - 64).toFixed(1)}%, transparent ${Math.min(168, r + 6 * eIO).toFixed(1)}%)`;
        scale = 1.028 - 0.028 * e;
        bright = 0.90 + 0.10 * e;
        break;
      }
      case 'reverse-iris': {
        // 由四周柔焦聚拢回中心后绽开主体画面
        const local = Math.max(0, Math.min(1, (pIn - 0.18) / 0.82));
        const el = easeOutCubic(local);
        const r = 18 + el * 124;
        maskImage = `radial-gradient(ellipse ${r.toFixed(1)}% ${(r * 0.92).toFixed(1)}% at 50% 48%, #000 ${Math.max(0, r - 30).toFixed(1)}%, transparent ${Math.min(150, r + 6).toFixed(1)}%)`;
        opacity = Math.min(1, el * 1.35);
        scale = 0.965 + 0.035 * el;
        blur = (1 - el) * 8;
        break;
      }
      case 'horizon-split': {
        // 地平线水平裂开全彩破晓（沿 y = 44% 上下温柔豁然拉开）
        const openHalf = Math.pow(eIO, 1.15) * 74;
        const topPct = Math.max(0, 44 - openHalf);
        const botPct = Math.min(100, 44 + openHalf);
        const feather = eIO * 24;
        maskImage = `linear-gradient(180deg, transparent ${Math.max(0, topPct - feather).toFixed(1)}%, #000 ${topPct.toFixed(1)}%, #000 ${botPct.toFixed(1)}%, transparent ${Math.min(100, botPct + feather).toFixed(1)}%)`;
        opacity = Math.min(1, pIn / 0.06);
        scale = 1.035 - 0.035 * e;
        bright = 1.34 - 0.34 * e;
        blur = (1 - e) * 4.5;
        break;
      }
      case 'shutter-cut': {
        // 光束斜切瞬间宽羽化显现后续场景
        const front = -2 + eIO * 142;
        const back = front - 36;
        maskImage = `linear-gradient(114deg, #000 ${Math.max(0, back).toFixed(1)}%, transparent ${Math.min(100, front).toFixed(1)}%)`;
        scale = 1.042 - 0.042 * e;
        bright = 1.18 - 0.18 * e;
        break;
      }
      case 'whip-push': {
        opacity = easeOutCubic(Math.min(1, pIn * 1.45));
        scale = 1.14 - 0.14 * e;
        tx = (1 - e) * 75;
        blur = (1 - e) * 8;
        break;
      }
      case 'whip-dive': {
        opacity = easeOutCubic(Math.min(1, pIn * 1.4));
        scale = 1.12 - 0.12 * e;
        ty = (1 - e) * 115;
        blur = (1 - e) * 9;
        break;
      }
      case 'river-pan': {
        const front = -2 + eIO * 144;
        const back = front - 40;
        maskImage = `linear-gradient(90deg, #000 ${Math.max(0, back).toFixed(1)}%, transparent ${Math.min(100, front).toFixed(1)}%)`;
        tx = (1 - eIO) * panPixels;
        break;
      }
      case 'sun-bloom': {
        // 两段式零重叠破晓绽放：中点前离场收尽，中点后入场缓启，峰值克制在 1.26 防漂白
        const el = easeOutCubic(Math.max(0, Math.min(1, (pIn - 0.46) / 0.54)));
        opacity = el;
        scale = 1.028 - 0.028 * el;
        bright = 1.26 - 0.26 * el;
        blur = (1 - el) * 5;
        break;
      }
      case 'ribbon-sweep': {
        // 自星河丝带波峰（右中下 74% 62%）以 76% 超宽柔边椭圆向全屏自然绽开，杜绝硬边圆洞与首帧露底
        const r = eIO * 195;
        maskImage = `radial-gradient(ellipse 145% 110% at 74% 62%, #000 ${Math.max(0, r - 76).toFixed(1)}%, transparent ${Math.min(205, r + 8 * eIO).toFixed(1)}%)`;
        scale = 1.024 - 0.024 * e;
        tx = (1 - e) * 28;
        bright = 0.92 + 0.08 * e;
        break;
      }
      default:
        break;
    }
  }

  if (pOut < 1) {
    const rem = pOut;
    const prog = 1 - rem;
    const eIn = easeInCubic(prog);
    const eIO = easeInOutCubic(prog);
    switch (outType) {
      case 'ink-dip': {
        const local = Math.max(0, Math.min(1, (rem - 0.32) / 0.68));
        const el = easeOutCubic(local);
        opacity *= el;
        scale *= 1.0 + 0.025 * (1 - el);
        bright *= 0.38 + 0.62 * el;
        break;
      }
      case 'rack-push': {
        opacity *= lingerOut > 0 ? 1 - easeInCubic(Math.max(0, (prog - 0.55) / 0.45)) : 1 - eIO;
        scale *= 1.0 + 0.095 * eIn;
        blur += eIn * 14;
        bright *= 1 - 0.32 * eIn;
        break;
      }
      case 'rack-pull': {
        opacity *= lingerOut > 0 ? 1 - easeInCubic(Math.max(0, (prog - 0.55) / 0.45)) : 1 - eIO;
        scale *= 1.0 - 0.055 * eIn;
        blur += eIn * 11;
        bright *= 1 - 0.28 * eIn;
        break;
      }
      // 遮罩类切境：离场镜头在后镜柔边遮罩完全扫过之前（prog <= 0.90）必须保持 100% 满不透明且不压暗，
      // 彻底杜绝底画提前发黑/透底闪黑；若镜头尾段含暗幕标题，暗底幕布须独立于淡出文字保持常驻至切境结束（防底层虚影闪回）。
      case 'wipe-left': {
        opacity *= prog > 0.90 ? 1 - (prog - 0.90) / 0.10 : 1;
        tx -= eIO * 30;
        break;
      }
      case 'wipe-right': {
        opacity *= prog > 0.90 ? 1 - (prog - 0.90) / 0.10 : 1;
        tx += eIO * 30;
        break;
      }
      case 'wipe-up': {
        opacity *= prog > 0.90 ? 1 - (prog - 0.90) / 0.10 : 1;
        ty -= eIO * 32;
        break;
      }
      case 'iris-warm': {
        opacity *= prog > 0.90 ? 1 - (prog - 0.90) / 0.10 : 1;
        scale *= 1.0 + 0.03 * eIO;
        break;
      }
      case 'reverse-iris': {
        opacity *= prog > 0.62 ? 1 - (prog - 0.62) / 0.38 : 1;
        scale *= 1.0 + 0.035 * eIn;
        bright *= 1.0 + 0.18 * Math.sin(prog * Math.PI);
        blur += eIn * 6;
        break;
      }
      case 'horizon-split': {
        opacity *= prog > 0.85 ? 1 - (prog - 0.85) / 0.15 : 1;
        break;
      }
      case 'shutter-cut': {
        opacity *= prog > 0.88 ? 1 - (prog - 0.88) / 0.12 : 1;
        break;
      }
      case 'whip-push': {
        opacity *=
          lingerOut > 0
            ? 1 - easeInCubic(Math.max(0, (prog - 0.55) / 0.45))
            : 1 - easeInCubic(Math.min(1, prog * 1.25));
        scale *= 1.0 + 0.12 * eIn;
        tx -= eIn * 78;
        blur += eIn * 9;
        break;
      }
      case 'whip-dive': {
        opacity *=
          lingerOut > 0
            ? 1 - easeInCubic(Math.max(0, (prog - 0.55) / 0.45))
            : 1 - easeInCubic(Math.min(1, prog * 1.2));
        scale *= 1.0 + 0.14 * eIn;
        ty -= eIn * 120;
        blur += eIn * 10;
        break;
      }
      case 'river-pan': {
        opacity *= prog > 0.90 ? 1 - (prog - 0.90) / 0.10 : 1;
        tx -= eIO * panPixels;
        break;
      }
      case 'sun-bloom': {
        const el = Math.max(0, Math.min(1, (rem - 0.46) / 0.54));
        opacity *= easeOutCubic(el);
        scale *= 1.0 + 0.035 * (1 - el);
        bright *= 1.0 + 0.26 * (1 - el);
        blur += (1 - el) * 5;
        break;
      }
      case 'ribbon-sweep': {
        opacity *= prog > 0.90 ? 1 - (prog - 0.90) / 0.10 : 1;
        tx -= eIO * 26;
        scale *= 1.0 + 0.022 * eIO;
        break;
      }
      default:
        break;
    }
  }

  if (opacity <= 0.004) return null;

  const filterParts: string[] = [];
  if (blur > 0.12) filterParts.push(`blur(${blur.toFixed(2)}px)`);
  if (Math.abs(bright - 1) > 0.01) filterParts.push(`brightness(${bright.toFixed(3)})`);
  const hasTransform = Math.abs(scale - 1) > 0.0005 || Math.abs(tx) > 0.2 || Math.abs(ty) > 0.2;

  return (
    <AbsoluteFill
      style={{
        zIndex,
        opacity,
        transform: hasTransform
          ? `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`
          : undefined,
        filter: filterParts.length > 0 ? filterParts.join(' ') : undefined,
        WebkitMaskImage: maskImage,
        maskImage,
        willChange: hasTransform || blur > 0 ? 'transform, opacity, filter' : undefined,
      }}
    >
      {children}
    </AbsoluteFill>
  );
};

export type CreativeTransitionKind =
  | 'obsidian'
  | 'gold-wipe-l'
  | 'gold-wipe-r'
  | 'warm-bloom'
  | 'cloud-dive'
  | 'dawn-part'
  | 'stardust-veil'
  | 'ribbon-stream'
  | 'ink-scroll'
  | 'stardust-to-torch'
  | 'hearth-ignite'
  | 'searchlight-slash'
  | 'contour-dive'
  | 'cliff-mist-lift'
  | 'dawn-slit'
  | 'golden-converge'
  | 'silk-sweep'
  | 'radar-scan';

export interface OpticalSeamEvent {
  /** 切点中心秒数 */
  t: number;
  /** 半时长（秒），总持续时间为 2 * halfDur */
  halfDur: number;
  kind: CreativeTransitionKind;
  /** 可选光效强度，0 表示关闭。 */
  strength?: number;
  /** 可选光缝/光晕主色 RGB 字符串（如 "110,226,255" 赛博青或 "255,112,96" 绯红，默认暖光向下兼容） */
  tintRgb?: string;
  /** 可选流光起点归一化坐标 [x0..1, y0..1]（用于 ribbon-stream / stardust-to-torch，默认 [0.56, 0.72]） */
  anchorFrom?: [number, number];
  /** 可选流光终点归一化坐标 [x0..1, y0..1]（用于 ribbon-stream / stardust-to-torch，默认 [0.84, 0.54]） */
  anchorTo?: [number, number];
}

/**
 * 全片光学切境光韵层：按传入的时间表在切换瞬间渲染墨韵压暗、金墨光缝、动势风雾或暖光破晓光晕。
 * 可通过 silentWindows 自动避让全片神圣纯黑/静默留白区间。
 */
export const CinemaTransitionDirector: React.FC<{
  sec: number;
  events: OpticalSeamEvent[];
  silentWindows?: [number, number][];
  width?: number;
  height?: number;
  zIndex?: number;
}> = ({ sec, events, silentWindows = [], width, height, zIndex = 29 }) => {
  let silentEdgeFade = 1;
  for (let i = 0; i < silentWindows.length; i++) {
    const [w0, w1] = silentWindows[i];
    if (sec >= w0 && sec < w1) return null;
    if (sec < w0 && w0 - sec < 0.18) {
      silentEdgeFade = Math.min(silentEdgeFade, (w0 - sec) / 0.18);
    } else if (sec >= w1 && sec - w1 < 0.18) {
      silentEdgeFade = Math.min(silentEdgeFade, (sec - w1) / 0.18);
    }
  }
  const edge = silentEdgeFade < 1 ? silentEdgeFade * silentEdgeFade * (3 - 2 * silentEdgeFade) : 1;

  let activeEvt: OpticalSeamEvent | null = null;
  let rel = 0;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!(ev.halfDur > 0)) continue;
    const d = (sec - ev.t) / ev.halfDur;
    if (Math.abs(d) < 1.0) {
      activeEvt = ev;
      rel = d;
      break;
    }
  }
  if (!activeEvt) return null;
  const silentFade=edge*Math.min(1,Math.max(0,activeEvt.strength??1));
  if (silentFade===0) return null;

  const hasExplicitViewport = typeof width === 'number' && width > 0 && typeof height === 'number' && height > 0;
  const vw = hasExplicitViewport ? width : 1920;
  const vh = hasExplicitViewport ? height : 1080;
  const vScale = Math.min(vw / 1920, vh / 1080);
  const vDiag = Math.hypot(vw, vh) / Math.hypot(1920, 1080);
  const svgPar = hasExplicitViewport ? undefined : 'xMidYMid slice';

  const peak = Math.pow(1 - Math.abs(rel), 1.85) * silentFade;
  const progress = Math.max(0, Math.min(1, (rel + 1) * 0.5));
  const eP = easeInOutCubic(progress);
  const bell = Math.pow(Math.sin(progress * Math.PI), 1.25) * silentFade;

  if (activeEvt.kind === 'ink-scroll') {
    const seamPct = -2 + eP * 144 - 21;
    const tint = activeEvt.tintRgb ?? '255,224,158';
    return (
      <AbsoluteFill style={{ pointerEvents: 'none', zIndex, opacity: bell * 0.84 }}>
        <AbsoluteFill
          style={{
            background: `linear-gradient(96deg, transparent ${seamPct - 18}%, rgba(218,198,166,0.16) ${seamPct - 4}%, rgba(${tint},0.30) ${seamPct}%, rgba(232,174,96,0.14) ${seamPct + 6}%, transparent ${seamPct + 20}%)`,
          }}
        />
        <svg viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio={svgPar} style={{ width: '100%', height: '100%', display: 'block', mixBlendMode: 'screen' }}>
          {Array.from({ length: 56 }, (_, idx) => {
            const h1 = ((idx * 179 + 31) % 997) / 997;
            const h2 = ((idx * 347 + 67) % 991) / 991;
            const y = h1 * vh;
            const slantX = (0.5 - h1) * 104 * vScale;
            const spread = (h2 - 0.5) * 420 * vScale;
            const px = (seamPct / 100) * vw + slantX + spread;
            const py = y - eP * 38 * vScale;
            const distNorm = Math.min(1, Math.abs(spread) / Math.max(1, 210 * vScale));
            const a = bell * (0.28 + 0.64 * h2) * (1 - distNorm * distNorm);
            const r = (0.9 + Math.pow(h1, 1.8) * 2.2) * vScale;
            return (
              <circle
                key={idx}
                cx={px.toFixed(1)}
                cy={py.toFixed(1)}
                r={r.toFixed(2)}
                fill={`rgba(${idx % 3 === 0 ? '255,238,190' : idx % 3 === 1 ? tint : '255,134,56'},${Math.max(0, Math.min(0.92, a)).toFixed(3)})`}
              />
            );
          })}
        </svg>
      </AbsoluteFill>
    );
  }

  if (activeEvt.kind === 'stardust-to-torch') {
    const tint = activeEvt.tintRgb ?? '250,192,98';
    const [fx, fy] = activeEvt.anchorFrom ?? [0.36, 0.67];
    const [txNorm, tyNorm] = activeEvt.anchorTo ?? [0.68, 0.405];
    const morphMix = easeInOutCubic(Math.max(0, Math.min(1, (eP - 0.18) / 0.56)));
    const headX = fx + (txNorm - fx) * eP;
    const headY = fy + (tyNorm - fy) * eP;
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          opacity: bell * 0.88,
          background: `radial-gradient(ellipse 34% 26% at ${(headX * 100).toFixed(1)}% ${(headY * 100).toFixed(1)}%, rgba(255,226,152,0.24) 0%, rgba(246,162,68,0.12) 45%, rgba(220,110,32,0) 100%)`,
        }}
      >
        <svg viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio={svgPar} style={{ width: '100%', height: '100%', display: 'block', mixBlendMode: 'screen' }}>
          {Array.from({ length: 72 }, (_, idx) => {
            const seedU = ((idx * 151 + 19) % 997) / 997;
            const h2 = ((idx * 389 + 53) % 991) / 991;
            const localU = Math.max(0, Math.min(1, seedU * 0.84 + eP * 0.34 - 0.08));
            const u = 1 - localU;
            const rx = (u * u * u * fx + 3 * u * u * localU * 0.56 + 3 * u * localU * localU * 0.78 + localU * localU * localU * 0.98) * vw;
            const ry = (u * u * u * fy + 3 * u * u * localU * 0.80 + 3 * u * localU * localU * 0.72 + localU * localU * localU * 0.54) * vh;
            const bx = (u * u * u * 1.06 + 3 * u * u * localU * 0.56 + 3 * u * localU * localU * 0.36 + localU * localU * localU * txNorm) * vw;
            const by = (1 - (u * u * u * 0.17 + 3 * u * u * localU * 0.34 + 3 * u * localU * localU * 0.52 + localU * localU * localU * (1 - tyNorm))) * vh;
            const midArc = Math.sin(morphMix * Math.PI);
            const lat = (h2 - 0.5) * 2 * ((18 + Math.sin(localU * Math.PI) * 58) * (1 - morphMix * 0.68) + (7 + (1 - localU) * 28) * morphMix + midArc * 46) * vScale;
            const px = rx + (bx - rx) * morphMix + lat * 0.65 + Math.sin(localU * 9.0 + idx * 0.37 + eP * 6.5) * (12 + midArc * 30) * vScale;
            const py = ry + (by - ry) * morphMix + lat * 0.48 + Math.cos(localU * 7.5 + idx * 0.51 - eP * 5.2) * (10 + midArc * 24) * vScale - midArc * 20 * vScale;
            const a = bell * Math.max(0, Math.min(1, (eP * 1.55 - seedU * 0.46) * 2.2)) * (0.4 + 0.55 * h2);
            const col = morphMix > 0.30 && idx % 4 === 0 ? '255,148,56' : idx % 3 === 0 ? '255,244,206' : tint;
            return (
              <circle key={idx} cx={px.toFixed(1)} cy={py.toFixed(1)} r={((0.8 + (idx % 4) * 0.25) * vScale).toFixed(2)} fill={`rgba(${col},${Math.max(0, Math.min(0.95, a)).toFixed(3)})`} />
            );
          })}
        </svg>
      </AbsoluteFill>
    );
  }

  if (activeEvt.kind === 'hearth-ignite') {
    const tint = activeEvt.tintRgb ?? '248,166,72';
    const ringPct = eP * 115;
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          opacity: bell * 0.85,
          mixBlendMode: 'screen',
          background: `radial-gradient(ellipse 95% 85% at 50% 56%, rgba(${tint},0) ${Math.max(0, ringPct - 28).toFixed(1)}%, rgba(${tint},0.22) ${ringPct.toFixed(1)}%, rgba(255,212,138,0.14) ${(ringPct + 16).toFixed(1)}%, rgba(180,68,22,0) ${(ringPct + 34).toFixed(1)}%)`,
        }}
      >
        <svg viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio={svgPar} style={{ width: '100%', height: '100%', display: 'block' }}>
          {Array.from({ length: 48 }, (_, idx) => {
            const h1 = ((idx * 197 + 17) % 997) / 997;
            const h2 = ((idx * 353 + 73) % 991) / 991;
            const swirl = h1 * Math.PI * 2 + eP * (1.1 + h2 * 0.8);
            const rDist = eP * 1100 * vDiag * (0.42 + h2 * 0.64);
            const px = vw * 0.5 + Math.cos(swirl) * rDist;
            const py = vh * 0.56 + Math.sin(swirl) * rDist * 0.78 - eP * (38 + h1 * 88) * vScale;
            const a = bell * (0.28 + 0.60 * h2);
            return <circle key={idx} cx={px.toFixed(1)} cy={py.toFixed(1)} r={((0.85 + (idx % 4) * 0.25) * vScale).toFixed(2)} fill={`rgba(${idx % 3 === 0 ? '255,238,192' : tint},${a.toFixed(3)})`} />;
          })}
        </svg>
      </AbsoluteFill>
    );
  }

  if (activeEvt.kind === 'searchlight-slash') {
    const tint = activeEvt.tintRgb ?? '218,238,255';
    const gradId = `rct_searchlight_g_${zIndex}_${Math.round(activeEvt.t * 1000)}_${tint.replace(/[^0-9]/g, '')}`;
    const angA = interpolate(eP, [0, 1], [-1.42, -0.36]);
    const angB = interpolate(eP, [0, 1], [-1.70, -2.52]);
    const spread = 0.068 + bell * 0.042;
    const len = Math.hypot(vw, vh) * 1.1;
    const polyPts = (ox: number, oy: number, ang: number) => {
      return `${ox.toFixed(1)},${oy.toFixed(1)} ${(ox + Math.cos(ang - spread) * len).toFixed(1)},${(oy + Math.sin(ang - spread) * len).toFixed(1)} ${(ox + Math.cos(ang + spread) * len).toFixed(1)},${(oy + Math.sin(ang + spread) * len).toFixed(1)}`;
    };
    return (
      <AbsoluteFill style={{ pointerEvents: 'none', zIndex, opacity: bell * 0.86, mixBlendMode: 'screen' }}>
        <svg viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio={svgPar} style={{ width: '100%', height: '100%', display: 'block' }}>
          <defs>
            <linearGradient id={gradId} x1="0%" y1="100%" x2="50%" y2="0%">
              <stop offset="0%" stopColor={`rgba(${tint},0.72)`} />
              <stop offset="45%" stopColor="rgba(128,184,238,0.34)" />
              <stop offset="100%" stopColor="rgba(68,124,196,0)" />
            </linearGradient>
          </defs>
          <g style={{ filter: 'blur(26px)' }}>
            <polygon points={polyPts(vw * 0.10, vh * 1.08, angA)} fill={`url(#${gradId})`} />
            <polygon points={polyPts(vw * 0.78, vh * 1.08, angB)} fill={`url(#${gradId})`} />
          </g>
          {Array.from({ length: 42 }, (_, idx) => {
            const h1 = ((idx * 223 + 11) % 997) / 997;
            const h2 = ((idx * 409 + 47) % 991) / 991;
            const rx = h1 * vw;
            const ry = ((h2 * vh + progress * 520 * vScale) % (vh + 120 * vScale)) - 60 * vScale;
            const rLen = (32 + h1 * 44) * vScale;
            return (
              <line
                key={idx}
                x1={rx.toFixed(1)}
                y1={ry.toFixed(1)}
                x2={(rx - rLen * 0.24).toFixed(1)}
                y2={(ry + rLen).toFixed(1)}
                stroke={`rgba(196,224,248,${(0.32 * bell).toFixed(3)})`}
                strokeWidth={(1.2 * vScale).toFixed(2)}
              />
            );
          })}
        </svg>
      </AbsoluteFill>
    );
  }

  if (activeEvt.kind === 'contour-dive') {
    const veilAlpha = Math.pow(Math.sin(progress * Math.PI), 0.92) * silentFade;
    const centerX = 58 - eP * 16;
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          background: `radial-gradient(ellipse 78% 72% at ${centerX.toFixed(1)}% 46%, rgba(14,21,32,${(0.86 * veilAlpha).toFixed(3)}) 0%, rgba(8,12,20,${(0.92 * veilAlpha).toFixed(3)}) 55%, rgba(5,7,12,${(0.96 * veilAlpha).toFixed(3)}) 100%)`,
        }}
      >
        <svg viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio={svgPar} style={{ width: '100%', height: '100%', display: 'block', mixBlendMode: 'screen' }}>
          {Array.from({ length: 36 }, (_, idx) => {
            const h1 = ((idx * 163 + 29) % 997) / 997;
            const h2 = ((idx * 331 + 89) % 991) / 991;
            const px = (((h1 * 1.4 - eP * 0.55 + 1.4) % 1.4) - 0.2) * vw;
            const py = h2 * vh + (eP - 0.5) * 55 * vScale;
            const a = bell * (0.20 + 0.45 * h2);
            return <circle key={idx} cx={px.toFixed(1)} cy={py.toFixed(1)} r={((0.9 + (idx % 4) * 0.35) * vScale).toFixed(2)} fill={`rgba(${idx % 4 === 0 ? '242,198,132' : '178,204,232'},${a.toFixed(3)})`} />;
          })}
        </svg>
      </AbsoluteFill>
    );
  }

  if (activeEvt.kind === 'cliff-mist-lift') {
    const frontPct = 116 - eP * 132;
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          opacity: bell * 0.88,
          background: `linear-gradient(180deg, rgba(176,194,212,0) ${Math.max(-20, frontPct - 24).toFixed(1)}%, rgba(156,178,200,0.34) ${frontPct.toFixed(1)}%, rgba(12,18,28,0) ${Math.min(125, frontPct + 28).toFixed(1)}%)`,
        }}
      >
        <svg viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio={svgPar} style={{ width: '100%', height: '100%', display: 'block', mixBlendMode: 'screen' }}>
          {Array.from({ length: 48 }, (_, idx) => {
            const h1 = ((idx * 181 + 43) % 997) / 997;
            const h2 = ((idx * 367 + 19) % 991) / 991;
            const px = h1 * vw + Math.sin(progress * 4.2 + idx) * 30 * vScale;
            const py = (frontPct / 100) * vh + (h2 - 0.35) * 340 * vScale - eP * 115 * vScale;
            const a = bell * (0.26 + 0.60 * h2);
            return <circle key={idx} cx={px.toFixed(1)} cy={py.toFixed(1)} r={((0.8 + (idx % 4) * 0.25) * vScale).toFixed(2)} fill={`rgba(${idx % 4 === 0 ? '224,92,68' : '252,212,142'},${a.toFixed(3)})`} />;
          })}
        </svg>
      </AbsoluteFill>
    );
  }

  if (activeEvt.kind === 'dawn-slit') {
    const tint = activeEvt.tintRgb ?? '255,212,126';
    const slitGrow = easeOutCubic(Math.min(1, progress * 1.85));
    const slitFade = Math.pow(1 - progress, 1.35) * silentFade;
    const rayStrength = Math.sin(progress * Math.PI) * (1 - progress * 0.35) * silentFade;
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          mixBlendMode: 'screen',
          background: `radial-gradient(ellipse ${(64 * slitGrow).toFixed(1)}% ${(1 + Math.pow(progress, 1.4) * 18).toFixed(1)}% at 56% 44%, rgba(255,250,224,${(0.95 * slitFade).toFixed(3)}) 0%, rgba(${tint},${(0.58 * slitFade).toFixed(3)}) 34%, rgba(255,168,68,0) 100%)`,
        }}
      >
        <svg viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio={svgPar} style={{ width: '100%', height: '100%', display: 'block', opacity: rayStrength }}>
          {Array.from({ length: 40 }, (_, idx) => {
            const h1 = ((idx * 199 + 13) % 997) / 997;
            const h2 = ((idx * 373 + 61) % 991) / 991;
            const px = h1 * vw;
            const py = vh * 0.44 + (h2 - 0.52) * vh * (0.25 + progress * 0.85);
            const a = 0.25 + 0.65 * h2;
            return <circle key={idx} cx={px.toFixed(1)} cy={py.toFixed(1)} r={((1.0 + h1 * 1.8) * vScale).toFixed(2)} fill={`rgba(255,224,146,${a.toFixed(3)})`} />;
          })}
        </svg>
      </AbsoluteFill>
    );
  }

  if (activeEvt.kind === 'golden-converge') {
    const tint = activeEvt.tintRgb ?? '255,224,158';
    const veilA = Math.pow(Math.sin(progress * Math.PI), 0.88) * silentFade;
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          background: `radial-gradient(ellipse 75% 68% at 50% 48%, rgba(42,30,18,${(0.88 * veilA).toFixed(3)}) 0%, rgba(16,13,12,${(0.92 * veilA).toFixed(3)}) 55%, rgba(6,7,10,${(0.96 * veilA).toFixed(3)}) 100%)`,
        }}
      >
        <AbsoluteFill
          style={{
            opacity: bell,
            mixBlendMode: 'screen',
            background: `radial-gradient(ellipse 46% 42% at 50% 48%, rgba(${tint},0.24) 0%, rgba(232,174,92,0.10) 45%, rgba(120,72,24,0) 100%)`,
          }}
        />
        <svg viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio={svgPar} style={{ width: '100%', height: '100%', display: 'block', mixBlendMode: 'screen' }}>
          {Array.from({ length: 44 }, (_, idx) => {
            const h1 = ((idx * 149 + 37) % 997) / 997;
            const h2 = ((idx * 317 + 71) % 991) / 991;
            const ang0 = h1 * Math.PI * 2;
            const rStart = (180 + h2 * 1010) * vDiag;
            const rEnd = (40 + h1 * 240) * vDiag;
            const curR = rStart + (rEnd - rStart) * eP;
            const curAng = ang0 + eP * (0.42 + h2 * 0.35);
            const px = vw * 0.5 + Math.cos(curAng) * curR;
            const py = vh * 0.48 + Math.sin(curAng) * curR * 0.68 - eP * 24 * vScale;
            const a = bell * (0.24 + 0.54 * h2);
            return <circle key={idx} cx={px.toFixed(1)} cy={py.toFixed(1)} r={((0.9 + (idx % 4) * 0.35) * vScale).toFixed(2)} fill={`rgba(${idx % 3 === 0 ? '255,238,194' : '236,178,96'},${a.toFixed(3)})`} />;
          })}
        </svg>
      </AbsoluteFill>
    );
  }

  if (activeEvt.kind === 'silk-sweep') {
    const xPct = -18 + eP * 136;
    const tint = activeEvt.tintRgb ?? '244,186,102';
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          opacity: bell * 0.82,
          background: `linear-gradient(108deg, transparent ${xPct - 18}%, rgba(148,22,18,0.64) ${xPct - 2}%, rgba(${tint},0.36) ${xPct + 6}%, transparent ${xPct + 20}%)`,
        }}
      />
    );
  }

  if (activeEvt.kind === 'radar-scan') {
    const tint = activeEvt.tintRgb ?? '98,198,244';
    return (
      <AbsoluteFill style={{ pointerEvents: 'none', zIndex }}>
        <svg viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio={svgPar} style={{ width: '100%', height: '100%', display: 'block', mixBlendMode: 'screen' }}>
          {Array.from({ length: 5 }, (_, k) => {
            const rp = Math.max(0, Math.min(1, eP * 1.25 - k * 0.12));
            const rad = rp * 1360 * vDiag;
            const a = Math.sin(rp * Math.PI) * bell * (0.48 - k * 0.07);
            const col = k === 0 ? '232,184,106' : tint;
            return (
              <ellipse
                key={k}
                cx={(vw * 0.5).toFixed(1)}
                cy={(vh * 0.52).toFixed(1)}
                rx={rad.toFixed(1)}
                ry={(rad * 0.64).toFixed(1)}
                fill="none"
                stroke={`rgba(${col},${Math.max(0, a).toFixed(3)})`}
                strokeWidth={k === 0 ? (2.4 * vScale).toFixed(2) : (1.4 * vScale).toFixed(2)}
              />
            );
          })}
        </svg>
      </AbsoluteFill>
    );
  }

  if (activeEvt.kind === 'obsidian') {
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          opacity: peak * 0.88,
          background: 'radial-gradient(ellipse 75% 70% at 50% 50%, rgba(4,5,8,0.78) 0%, rgba(2,3,5,0.98) 100%)',
        }}
      />
    );
  }

  if (activeEvt.kind === 'gold-wipe-l' || activeEvt.kind === 'gold-wipe-r') {
    const xPct = activeEvt.kind === 'gold-wipe-l' ? 112 - progress * 124 : -12 + progress * 124;
    const tint = activeEvt.tintRgb ?? '238,208,150';
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          opacity: peak * 0.72,
          background: `linear-gradient(96deg, transparent ${xPct - 14}%, rgba(16,14,12,0.52) ${xPct - 4}%, rgba(${tint},0.44) ${xPct}%, rgba(16,14,12,0.45) ${xPct + 4}%, transparent ${xPct + 14}%)`,
        }}
      />
    );
  }

  if (activeEvt.kind === 'warm-bloom') {
    const tint = activeEvt.tintRgb ?? '255,236,192';
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          opacity: peak * 0.68,
          mixBlendMode: 'screen',
          background: `radial-gradient(ellipse 85% 75% at 50% 48%, rgba(${tint},0.88) 0%, rgba(${tint},0.34) 48%, rgba(20,12,6,0) 85%)`,
        }}
      />
    );
  }

  if (activeEvt.kind === 'cloud-dive') {
    const yPct = 110 - progress * 120;
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          opacity: peak * 0.78,
          background: `linear-gradient(180deg, rgba(210,224,238,0.12) ${yPct - 35}%, rgba(244,242,232,0.62) ${yPct}%, rgba(18,26,38,0.35) ${yPct + 35}%)`,
        }}
      />
    );
  }

  if (activeEvt.kind === 'stardust-veil') {
    const tint = activeEvt.tintRgb ?? '248,224,168';
    const sweepPct = -16 + progress * 132;
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          opacity: peak * 0.74,
          background: `linear-gradient(102deg, transparent ${sweepPct - 26}%, rgba(14,16,22,0.44) ${sweepPct - 8}%, rgba(${tint},0.22) ${sweepPct}%, rgba(14,16,22,0.38) ${sweepPct + 8}%, transparent ${sweepPct + 26}%)`,
        }}
      >
        <svg viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio={svgPar} style={{ width: '100%', height: '100%', display: 'block' }}>
          {Array.from({ length: 28 }, (_, idx) => {
            const h1 = ((idx * 137 + 29) % 997) / 997;
            const h2 = ((idx * 313 + 71) % 991) / 991;
            const cx = (((sweepPct / 100) * vw + (h1 - 0.5) * 420 * vScale) % vw + vw) % vw;
            const cy = vh * 0.08 + h2 * vh * 0.84;
            const r = (0.75 + (idx % 4) * 0.22) * vScale;
            const a = (0.38 + 0.52 * (1 - Math.abs(h1 - 0.5) * 1.8)) * peak;
            return (
              <circle
                key={idx}
                cx={cx.toFixed(1)}
                cy={cy.toFixed(1)}
                r={r.toFixed(2)}
                fill={`rgba(${tint},${Math.max(0.05, Math.min(0.92, a)).toFixed(3)})`}
              />
            );
          })}
        </svg>
      </AbsoluteFill>
    );
  }

  if (activeEvt.kind === 'ribbon-stream') {
    const tint = activeEvt.tintRgb ?? '248,214,148';
    const [fx, fy] = activeEvt.anchorFrom ?? [0.56, 0.72];
    const [txNorm, tyNorm] = activeEvt.anchorTo ?? [0.84, 0.54];
    const x0 = fx * vw;
    const y0 = fy * vh;
    const x3 = txNorm * vw;
    const y3 = tyNorm * vh;
    const cx1 = x0 + (x3 - x0) * 0.36;
    const cy1 = y0 + 115 * vScale;
    const cx2 = x0 + (x3 - x0) * 0.72;
    const cy2 = y3 - 70 * vScale;
    const headX = fx + (txNorm - fx) * progress;
    const headY = fy + (tyNorm - fy) * progress;
    return (
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          zIndex,
          opacity: peak * 0.86,
          background: `radial-gradient(ellipse 46% 34% at ${(headX * 100).toFixed(1)}% ${(headY * 100).toFixed(1)}%, rgba(${tint},0.22) 0%, rgba(16,12,8,0.16) 46%, rgba(4,4,6,0) 82%)`,
        }}
      >
        <svg viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio={svgPar} style={{ width: '100%', height: '100%', display: 'block' }}>
          {Array.from({ length: 48 }, (_, idx) => {
            const h1 = ((idx * 173 + 41) % 997) / 997;
            const h2 = ((idx * 359 + 83) % 991) / 991;
            const uRaw = (progress * 1.15 - h1 * 0.42);
            const u = Math.max(0, Math.min(1, uRaw));
            const inv = 1 - u;
            const bx = inv * inv * inv * x0 + 3 * inv * inv * u * cx1 + 3 * inv * u * u * cx2 + u * u * u * x3;
            const by = inv * inv * inv * y0 + 3 * inv * inv * u * cy1 + 3 * inv * u * u * cy2 + u * u * u * y3;
            const spread = (h2 - 0.5) * (36 + 88 * Math.sin(u * Math.PI)) * vScale;
            const cx = bx + (h1 - 0.5) * 44 * vScale;
            const cy = by + spread;
            const r = (0.8 + (idx % 5) * 0.18) * vScale;
            const inSpan = uRaw >= 0 && uRaw <= 1 ? Math.sin(u * Math.PI) : 0;
            const a = (0.28 + 0.64 * inSpan) * peak;
            return (
              <circle
                key={idx}
                cx={cx.toFixed(1)}
                cy={cy.toFixed(1)}
                r={r.toFixed(2)}
                fill={`rgba(${tint},${Math.max(0, Math.min(0.92, a)).toFixed(3)})`}
              />
            );
          })}
        </svg>
      </AbsoluteFill>
    );
  }

  const open = interpolate(progress, [0, 1], [0.1, 1.0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return (
    <AbsoluteFill
      style={{
        pointerEvents: 'none',
        zIndex,
        opacity: peak * (1 - progress * 0.45) * 0.82,
        background: `radial-gradient(ellipse ${Math.round(24 + open * 95)}% ${Math.round(18 + open * 82)}% at 54% 38%, rgba(255,222,146,0.42) 0%, rgba(18,14,10,0.72) 52%, rgba(2,3,4,0.98) 100%)`,
      }}
    />
  );
};

export interface ShutterMotionBlurProps {
  /** 本帧瞬时位移速度 [vxPxPerFrame, vyPxPerFrame] */
  velocityPx?: readonly [number, number];
  /** 本帧瞬时缩放变化率（如急推 +0.04） */
  zoomVelocity?: number;
  /** 电影快门角度（度，默认 180 = 1/2 帧积分，0 = 关闭零额外开销） */
  shutterAngleDeg?: number;
  /** 子帧重采样个数（默认 5，建议 3~8；运动幅度低于阈值时自动回退 1 层原样输出） */
  samples?: number;
  /**
   * 模糊实现模式：
   * - 'subframe'（默认）：多子帧 Porter-Duff 等权调和叠加（适合纯 DOM/SVG 矢量层；注意会按 samples 倍增子组件挂载，切勿直接包裹 WebGL2 画布）
   * - 'css-filter'：单实例轻量降级模式（仅渲染 1 个子实例并叠加与运动速度匹配的 CSS blur，供 WebGL2 场景规避上下文倍增）
   */
  mode?: 'subframe' | 'css-filter';
  zIndex?: number;
  children: React.ReactNode;
}

/**
 * 可选物理快门角运动模糊容器（ShutterMotionBlur）：
 * - 默认 'subframe' 使用精确 Porter-Duff source-over 调和透明度 (1 / (idx + 1)) 实现各子帧严格等权叠加；
 * - 涉及 WebGL2 画布时可传 mode="css-filter" 单实例降级（或使用画布内置 3D 快门采样），避免上下文倍增。
 * 创作者应将标题与字幕放在本容器外层以保持文字绝对锐利清晰。
 */
export const ShutterMotionBlur: React.FC<ShutterMotionBlurProps> = ({
  velocityPx,
  zoomVelocity = 0,
  shutterAngleDeg = 180,
  samples = 5,
  mode = 'subframe',
  zIndex,
  children,
}) => {
  const vx = velocityPx?.[0] ?? 0;
  const vy = velocityPx?.[1] ?? 0;
  const speedPx = Math.hypot(vx, vy);
  const angle = Math.max(0, Math.min(360, shutterAngleDeg));
  const shutterFrac = angle / 360;

  if (angle <= 0.5 || (speedPx < 1.2 && Math.abs(zoomVelocity) < 0.004)) {
    return <AbsoluteFill style={{ zIndex }}>{children}</AbsoluteFill>;
  }

  if (mode === 'css-filter') {
    const blurPx = Math.min(24, Math.max(0.35, speedPx * shutterFrac * 0.35 + Math.abs(zoomVelocity) * shutterFrac * 160));
    const zoomComp = 1 + Math.abs(zoomVelocity) * shutterFrac * 0.15;
    return (
      <AbsoluteFill style={{ zIndex, overflow: 'hidden' }}>
        <AbsoluteFill
          style={{
            filter: `blur(${blurPx.toFixed(2)}px)`,
            transform: zoomComp > 1.0005 ? `scale(${zoomComp.toFixed(4)})` : undefined,
            willChange: 'filter, transform',
          }}
        >
          {children}
        </AbsoluteFill>
      </AbsoluteFill>
    );
  }

  const count = Math.max(2, Math.min(8, Math.round(samples)));
  const offsets: number[] = [];
  for (let i = 0; i < count; i++) {
    offsets.push((i / (count - 1) - 0.5) * shutterFrac);
  }

  return (
    <AbsoluteFill style={{ zIndex, overflow: 'hidden' }}>
      {offsets.map((off, idx) => {
        const tx = off * vx;
        const ty = off * vy;
        const sc = 1 + off * zoomVelocity;
        // Porter-Duff source-over 等权调和透明度：第 idx 层以 1/(idx+1) 叠加，使 N 层最终像素权重严格均等 (1/N)
        const harmonicOpacity = Number((1 / (idx + 1)).toFixed(6));
        return (
          <AbsoluteFill
            key={idx}
            style={{
              opacity: harmonicOpacity,
              transform: `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${sc.toFixed(4)})`,
              pointerEvents: idx === 0 ? undefined : 'none',
            }}
          >
            {children}
          </AbsoluteFill>
        );
      })}
    </AbsoluteFill>
  );
};
