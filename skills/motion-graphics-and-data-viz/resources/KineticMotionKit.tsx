import React, { useEffect, useMemo } from 'react';
import { AbsoluteFill, cancelRender, continueRender, delayRender, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';

/**
 * 纯码影业 · 2D 动态排印、数据叙事、SVG 路径演进与 2D 虚拟聚焦镜头积木（KineticMotionKit v3.4）
 * 零风格偏见、零硬编码配色：只封装高复用的确定性运动力学原语，把版式、色彩与视觉创意 100% 留给剧本与 AI。
 */

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function easeVal(t: number, mode: 'cubic-out' | 'cubic-in-out' | 'expo-out' | 'linear'): number {
  const x = clamp01(t);
  switch (mode) {
    case 'linear':
      return x;
    case 'expo-out':
      return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
    case 'cubic-in-out':
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case 'cubic-out':
    default:
      return 1 - Math.pow(1 - x, 3);
  }
}

/** 1. 动态字体排印（KineticText）：支持按字/词/行错峰遮罩擦出、弹簧弹出与字距呼吸，继承任意外层样式 */
export interface KineticTextProps {
  text: string;
  startSec: number;
  splitBy?: 'char' | 'word' | 'line';
  /** 每个切片之间的错峰帧数（默认 2 帧） */
  staggerFrames?: number;
  /** 入场力学模式：'mask-up' 基线遮罩上浮 | 'spring-pop' 物理弹性弹出 | 'fade-track' 柔焦字距舒展 */
  mode?: 'mask-up' | 'spring-pop' | 'fade-track';
  damping?: number;
  stiffness?: number;
  style?: React.CSSProperties;
  className?: string;
}

function segmentText(text: string, splitBy: 'char' | 'word' | 'line'): string[] {
  if (splitBy === 'line') return text.split('\n');
  const IntlAny = Intl as unknown as {
    Segmenter?: new (
      locale: string,
      opts: { granularity: 'grapheme' | 'word' }
    ) => { segment(input: string): Iterable<{ segment: string }> };
  };
  if (splitBy === 'word') {
    if (typeof IntlAny.Segmenter === 'function') {
      const seg = new IntlAny.Segmenter('zh-CN', { granularity: 'word' });
      return Array.from(seg.segment(text), (s) => s.segment);
    }
    return text.split(/(\s+)/);
  }
  if (typeof IntlAny.Segmenter === 'function') {
    const seg = new IntlAny.Segmenter('zh-CN', { granularity: 'grapheme' });
    return Array.from(seg.segment(text), (s) => s.segment);
  }
  return Array.from<string>(text);
}

export const KineticText: React.FC<KineticTextProps> = ({
  text,
  startSec,
  splitBy = 'char',
  staggerFrames = 2,
  mode = 'mask-up',
  damping = 18,
  stiffness = 160,
  style,
  className,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const startFrame = Math.round(startSec * fps);

  const tokens = segmentText(text, splitBy);

  return (
    <span style={{ display: splitBy === 'line' ? 'inline-flex' : 'inline', flexDirection: 'column', ...style }} className={className}>
      {tokens.map((tok, idx) => {
        const localF = frame - (startFrame + idx * staggerFrames);
        const sp = spring({
          frame: Math.max(0, localF),
          fps,
          config: { damping, stiffness, mass: 0.9 },
        });
        const p = localF < 0 ? 0 : sp;

        if (splitBy === 'word' && /^\s+$/.test(tok)) {
          return <span key={idx}>{tok}</span>;
        }

        if (mode === 'mask-up') {
          const ty = interpolate(p, [0, 1], [115, 0]);
          return (
            <span
              key={idx}
              style={{
                display: splitBy === 'line' ? 'block' : 'inline-block',
                overflow: 'hidden',
                verticalAlign: 'bottom',
              }}
            >
              <span
                style={{
                  display: 'inline-block',
                  transform: `translate3d(0, ${ty.toFixed(1)}%, 0)`,
                  opacity: clamp01(p * 1.4),
                  whiteSpace: 'pre',
                }}
              >
                {tok}
              </span>
            </span>
          );
        }

        if (mode === 'spring-pop') {
          const sc = interpolate(p, [0, 1], [0.68, 1]);
          const ty = interpolate(p, [0, 1], [18, 0]);
          return (
            <span
              key={idx}
              style={{
                display: splitBy === 'line' ? 'block' : 'inline-block',
                transform: `translate3d(0, ${ty.toFixed(1)}px, 0) scale(${sc.toFixed(3)})`,
                opacity: clamp01(p * 1.35),
                whiteSpace: 'pre',
              }}
            >
              {tok}
            </span>
          );
        }

        const blurPx = (1 - clamp01(p)) * 8;
        return (
          <span
            key={idx}
            style={{
              display: splitBy === 'line' ? 'block' : 'inline-block',
              opacity: clamp01(p),
              filter: blurPx > 0.15 ? `blur(${blurPx.toFixed(2)}px)` : undefined,
              whiteSpace: 'pre',
            }}
          >
            {tok}
          </span>
        );
      })}
    </span>
  );
};

/** 2. 数据叙事平滑计数（AnimatedCounter）：自动开启 tabular-nums 防止数字跳动抖动 */
export interface AnimatedCounterProps {
  from?: number;
  to: number;
  startSec: number;
  durationSec?: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  useGrouping?: boolean;
  easing?: 'cubic-out' | 'expo-out' | 'cubic-in-out' | 'linear';
  style?: React.CSSProperties;
  className?: string;
}

export const AnimatedCounter: React.FC<AnimatedCounterProps> = ({
  from = 0,
  to,
  startSec,
  durationSec = 1.2,
  decimals = 0,
  prefix = '',
  suffix = '',
  useGrouping = true,
  easing = 'expo-out',
  style,
  className,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const sec = frame / fps;
  const t = durationSec > 0 ? easeVal((sec - startSec) / durationSec, easing) : sec >= startSec ? 1 : 0;
  const val = from + (to - from) * t;
  const formatted = val.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping,
  });

  return (
    <span style={{ fontVariantNumeric: 'tabular-nums', ...style }} className={className}>
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
};

/**
 * 3. SVG 精密路径演进（SvgPathReveal）：
 * 使用标准 SVG pathLength={1} 归一化方案，零 DOM 测量开销，任意贝塞尔路径在 8 路并发渲染中 100% 确定性平滑生长。
 */
export interface SvgPathRevealProps {
  d: string;
  startSec: number;
  durationSec?: number;
  stroke?: string;
  strokeWidth?: number;
  strokeLinecap?: 'round' | 'butt' | 'square';
  strokeLinejoin?: 'round' | 'miter' | 'bevel';
  easing?: 'cubic-in-out' | 'cubic-out' | 'expo-out' | 'linear';
  opacity?: number;
  style?: React.CSSProperties;
}

export const SvgPathReveal: React.FC<SvgPathRevealProps> = ({
  d,
  startSec,
  durationSec = 1.1,
  stroke = 'currentColor',
  strokeWidth = 2.5,
  strokeLinecap = 'round',
  strokeLinejoin = 'round',
  easing = 'cubic-in-out',
  opacity = 1,
  style,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const sec = frame / fps;
  const prog = durationSec > 0 ? easeVal((sec - startSec) / durationSec, easing) : sec >= startSec ? 1 : 0;
  if (prog <= 0.001) return null;

  return (
    <path
      d={d}
      fill="none"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinecap={strokeLinecap}
      strokeLinejoin={strokeLinejoin}
      pathLength={1}
      strokeDasharray="1"
      strokeDashoffset={1 - prog}
      opacity={opacity}
      style={style}
    />
  );
};

/**
 * 4. 2D 虚拟推拉聚焦摄影机（FocusCamera2D）：
 * 专为信息图、架构图、UI 演示与平面插画打造，按归一化焦点坐标 (x, y ∈ [0,1]) 平滑推拉、摇移与微倾，告别静态 PPT 感。
 */
export interface Focus2DKeyframe {
  sec: number;
  /** 归一化焦点水平位置（0.5 = 画面正中） */
  x: number;
  /** 归一化焦点垂直位置（0.5 = 画面正中） */
  y: number;
  /** 缩放倍率（1 = 全画幅，2.2 = 推近聚焦局部） */
  zoom: number;
  /** 可选微倾角度（度，默认 0） */
  rotateDeg?: number;
  easing?: 'cubic-in-out' | 'cubic-out' | 'expo-out' | 'linear';
}

export interface FocusCamera2DProps {
  keyframes: readonly Focus2DKeyframe[];
  /** 画幅越界保护模式：'allow-bleed' 自由留白构图 | 'cover' 全幅图文视频自动夹逼缩放防露黑边（默认 'allow-bleed'） */
  boundsMode?: 'allow-bleed' | 'cover';
  /** 与 boundsMode='cover' 等效的显式开关（若传入 true 则开启全幅防露边夹逼） */
  clampToBounds?: boolean;
  children: React.ReactNode;
  zIndex?: number;
}

export const FocusCamera2D: React.FC<FocusCamera2DProps> = ({
  keyframes,
  boundsMode = 'allow-bleed',
  clampToBounds,
  children,
  zIndex,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;

  let fx = 0.5;
  let fy = 0.5;
  let zoom = 1;
  let rot = 0;

  if (keyframes.length === 1 || (keyframes.length > 1 && sec <= keyframes[0].sec)) {
    const k = keyframes[0];
    fx = k.x;
    fy = k.y;
    zoom = k.zoom;
    rot = k.rotateDeg ?? 0;
  } else if (keyframes.length > 1 && sec >= keyframes[keyframes.length - 1].sec) {
    const k = keyframes[keyframes.length - 1];
    fx = k.x;
    fy = k.y;
    zoom = k.zoom;
    rot = k.rotateDeg ?? 0;
  } else if (keyframes.length > 1) {
    let idx = 0;
    for (let i = 0; i < keyframes.length - 1; i++) {
      if (sec >= keyframes[i].sec && sec <= keyframes[i + 1].sec) {
        idx = i;
        break;
      }
    }
    const a = keyframes[idx];
    const b = keyframes[idx + 1];
    const span = Math.max(1e-5, b.sec - a.sec);
    const t = easeVal((sec - a.sec) / span, a.easing ?? 'cubic-in-out');
    fx = a.x + (b.x - a.x) * t;
    fy = a.y + (b.y - a.y) * t;
    zoom = a.zoom + (b.zoom - a.zoom) * t;
    rot = (a.rotateDeg ?? 0) + ((b.rotateDeg ?? 0) - (a.rotateDeg ?? 0)) * t;
  }

  let effZoom = zoom;
  let effFx = fx;
  let effFy = fy;
  const enforceCover = clampToBounds ?? boundsMode === 'cover';
  if (enforceCover) {
    const theta = Math.abs(rot) * (Math.PI / 180);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const aspect = width / Math.max(1, height);
    // 旋转后保证内切全画幅不露底角的最低安全放大倍率
    const minRotZoom = cosT + Math.max(aspect, 1 / Math.max(0.1, aspect)) * sinT;
    effZoom = Math.max(1, zoom, minRotZoom);
    const safeSpan = Math.max(0, 0.5 - 0.5 / effZoom);
    // 计算经旋转后仍能覆盖四角的最大平移半径
    const halfX = Math.max(0, (0.5 - (0.5 * cosT + (0.5 / Math.max(0.2, aspect)) * sinT) / effZoom) * 0.96);
    const halfY = Math.max(0, (0.5 - (0.5 * cosT + 0.5 * aspect * sinT) / effZoom) * 0.96);
    const limitX = Math.min(safeSpan, halfX);
    const limitY = Math.min(safeSpan, halfY);
    effFx = Math.max(0.5 - limitX, Math.min(0.5 + limitX, fx));
    effFy = Math.max(0.5 - limitY, Math.min(0.5 + limitY, fy));
  }

  // CSS 从右向左应用变换：先平移焦点到画面中心，再旋转再缩放，确保任意 zoom 与 rotateDeg 下焦点 100% 死锁屏幕正中
  const tx = (0.5 - effFx) * width;
  const ty = (0.5 - effFy) * height;

  return (
    <AbsoluteFill style={{ overflow: 'hidden', zIndex }}>
      <AbsoluteFill
        style={{
          transformOrigin: '50% 50%',
          transform: `scale(${effZoom.toFixed(4)}) rotate(${rot.toFixed(3)}deg) translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`,
          willChange: 'transform',
        }}
      >
        {children}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export interface ParallaxLayerSpec {
  id?: string;
  /** 本地或静态图片地址（支持 staticFile），自动以 delayRender 锁帧防 8 路并发首帧漏图 */
  src?: string;
  /** 可选自定义 JSX 前/中/远景层（与 src 可二选一或叠加） */
  content?: React.ReactNode;
  /** 景深平面位置：负数 = 近景前景（视差位移最大）、0 = 中景焦点、正数 = 远景天际（视差位移小且自动叠空气薄雾） */
  depth: number;
  scale?: number;
  opacity?: number;
  objectFit?: 'cover' | 'contain';
  blendMode?: React.CSSProperties['mixBlendMode'];
  blurPx?: number;
  zIndex?: number;
}

export interface ParallaxStage25DProps {
  layers: readonly ParallaxLayerSpec[];
  /** 可选沿用 FocusCamera2D 关键帧（按 x/y/zoom 同步驱动各景深分层差异化视差） */
  keyframes?: readonly Focus2DKeyframe[];
  /** 未传 keyframes 时的归一化水平偏移 [-0.5, 0.5] */
  panX?: number;
  /** 未传 keyframes 时的归一化垂直偏移 [-0.5, 0.5] */
  panY?: number;
  /** 未传 keyframes 时的推拉倍率（默认 1.06） */
  dolly?: number;
  /** 景深分层之间可选空气透视薄雾色与强度（默认微柔薄雾 0.28） */
  hazeColor?: string;
  hazeStrength?: number;
  backgroundColor?: string;
  /** 额外安全出血百分比防止边缘露黑（默认 8%） */
  overscanPct?: number;
  zIndex?: number;
}

/**
 * 5. 2.5D 分层档案照片 / 插画视差舞台（ParallaxStage25D）：
 * 保留真实历史档案照或商业插画原有纹理，无需硬转 3D，直接通过前/中/远多平面深度视差、空气薄雾与并发锁帧实现微动推近感。
 */
export const ParallaxStage25D: React.FC<ParallaxStage25DProps> = ({
  layers,
  keyframes,
  panX = 0,
  panY = 0,
  dolly = 1.06,
  hazeColor = 'rgba(18, 22, 32, 1)',
  hazeStrength = 0.24,
  backgroundColor = '#07090E',
  overscanPct = 8,
  zIndex = 12,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;

  const srcKey = useMemo(() => JSON.stringify(layers.map((l) => l.src ?? '').filter(Boolean)), [layers]);

  useEffect(() => {
    const urls: string[] = JSON.parse(srcKey);
    if (urls.length === 0 || typeof document === 'undefined' || typeof Image === 'undefined') return;
    let cancelled = false;
    let released = false;
    const handle = delayRender(`ParallaxStage25D: waiting for ${urls.length} layer(s)`);
    const finish = () => {
      if (released) return;
      released = true;
      continueRender(handle);
    };
    const abortRender = (errMsg: string) => {
      if (cancelled || released) return;
      cancelled = true;
      console.error(errMsg);
      try {
        cancelRender(new Error(errMsg));
      } catch {
        // ignore cancelRender unavailability outside Remotion render
      }
      finish();
    };
    const timer = setTimeout(() => {
      abortRender(`[KineticMotionKit] ParallaxStage25D timed out after 4500ms waiting for ${urls.length} layer(s)`);
    }, 4500);
    Promise.all(
      urls.map(
        (u) =>
          new Promise<void>((res, rej) => {
            const img = new Image();
            img.onload = () => res();
            img.onerror = () => rej(new Error(`[KineticMotionKit] ParallaxStage25D failed to load layer image '${u}'`));
            img.src = u;
          })
      )
    )
      .then(() => {
        clearTimeout(timer);
        if (!cancelled) finish();
      })
      .catch((err) => {
        clearTimeout(timer);
        abortRender(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      finish();
    };
  }, [srcKey]);

  let fx = 0.5 + panX;
  let fy = 0.5 + panY;
  let zoom = dolly;
  let rot = 0;
  if (keyframes && keyframes.length > 0) {
    if (keyframes.length === 1 || sec <= keyframes[0].sec) {
      fx = keyframes[0].x;
      fy = keyframes[0].y;
      zoom = keyframes[0].zoom;
      rot = keyframes[0].rotateDeg ?? 0;
    } else if (sec >= keyframes[keyframes.length - 1].sec) {
      const k = keyframes[keyframes.length - 1];
      fx = k.x;
      fy = k.y;
      zoom = k.zoom;
      rot = k.rotateDeg ?? 0;
    } else {
      let idx = 0;
      for (let i = 0; i < keyframes.length - 1; i++) {
        if (sec >= keyframes[i].sec && sec <= keyframes[i + 1].sec) {
          idx = i;
          break;
        }
      }
      const a = keyframes[idx];
      const b = keyframes[idx + 1];
      const t = easeVal((sec - a.sec) / Math.max(1e-5, b.sec - a.sec), a.easing ?? 'cubic-in-out');
      fx = a.x + (b.x - a.x) * t;
      fy = a.y + (b.y - a.y) * t;
      zoom = a.zoom + (b.zoom - a.zoom) * t;
      rot = (a.rotateDeg ?? 0) + ((b.rotateDeg ?? 0) - (a.rotateDeg ?? 0)) * t;
    }
  }

  const baseTx = (0.5 - fx) * width;
  const baseTy = (0.5 - fy) * height;
  const bleedScale = 1 + Math.max(0, overscanPct) / 100;
  const sortedLayers = useMemo(() => [...layers].sort((a, b) => b.depth - a.depth), [layers]);

  return (
    <AbsoluteFill style={{ overflow: 'hidden', backgroundColor, zIndex }}>
      {sortedLayers.map((layer, idx) => {
        const moveMul = Math.max(0.18, Math.min(2.2, 1 - layer.depth * 0.45));
        const zoomMul = Math.max(1, 1 + (zoom - 1) * Math.max(0.25, 1 - layer.depth * 0.30)) * bleedScale * (layer.scale ?? 1);
        const lTx = baseTx * moveMul;
        const lTy = baseTy * moveMul;
        const hazeOp = layer.depth > 0.05 ? Math.min(0.65, layer.depth * hazeStrength) : 0;
        return (
          <AbsoluteFill
            key={layer.id ?? `${idx}_${layer.src ?? 'node'}`}
            style={{
              zIndex: layer.zIndex ?? idx + 1,
              opacity: layer.opacity ?? 1,
              mixBlendMode: layer.blendMode,
              filter: layer.blurPx && layer.blurPx > 0.1 ? `blur(${layer.blurPx.toFixed(2)}px)` : undefined,
              transform: `scale(${zoomMul.toFixed(4)}) rotate(${(rot * Math.min(1, moveMul)).toFixed(3)}deg) translate3d(${lTx.toFixed(2)}px, ${lTy.toFixed(2)}px, 0)`,
              willChange: 'transform',
            }}
          >
            {layer.src && (
              <img
                src={layer.src}
                alt={layer.id ?? ''}
                style={{ width: '100%', height: '100%', objectFit: layer.objectFit ?? 'cover', display: 'block' }}
              />
            )}
            {layer.content}
            {hazeOp > 0.01 && (
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  backgroundColor: hazeColor,
                  opacity: hazeOp,
                  pointerEvents: 'none',
                }}
              />
            )}
          </AbsoluteFill>
        );
      })}
    </AbsoluteFill>
  );
};
