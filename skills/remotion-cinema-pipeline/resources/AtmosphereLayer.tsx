import React, { useEffect, useMemo, useRef } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';

export type AtmosphereMode = 'none' | 'dust' | 'rain' | 'snow' | 'sparks' | 'bokeh' | 'starfield-bokeh' | 'grid-pulse';

export interface AtmosphereLayerProps {
  /** 氛围形态（按剧本题材自由选择，密集信息图/静默段可用 'none'） */
  mode: AtmosphereMode;
  /** 粒子密度倍率（默认 1.0） */
  density?: number;
  /** 底层影调：自动切换发光叠加（dark-bg）或克制源覆盖（light-bg），避免亮底发白失真 */
  tone?: 'dark-bg' | 'light-bg';
  /** 自定义主色 RGB 字符串，如 "110, 226, 255" / "255, 224, 160" / "52, 58, 70" */
  colorRgb?: string;
  /** 水平风速系数（默认 1.0） */
  windX?: number;
  /** 运动速度倍率（默认 1.0） */
  speed?: number;
  /** 整体不透明度（0..1，默认 0.72） */
  opacity?: number;
  /** 情绪纯黑/静默避让窗口：区间内平滑降至 0 彻底隐匿 */
  silentWindows?: readonly (readonly [number, number])[];
  /** 密集文字/图表降密窗口：区间内自动柔和衰减至 28% 不抢视线 */
  dimWindows?: readonly (readonly [number, number])[];
  /** 确定性随机种子（100% 替代 Math.random()，8 路并发零闪烁） */
  seed?: number;
  zIndex?: number;
}

interface AtmoParticle {
  x: number;
  y: number;
  z: number;
  r: number;
  vx: number;
  vy: number;
  phase: number;
  alpha: number;
  isBokehOrb?: boolean;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function windowEnvelope(sec: number, windows: readonly (readonly [number, number])[], minGain: number, fadeSec = 0.35): number {
  let gain = 1;
  for (let i = 0; i < windows.length; i++) {
    const [s, e] = windows[i];
    if (sec >= s - fadeSec && sec <= e + fadeSec) {
      const inF = sec < s ? clamp01((sec - (s - fadeSec)) / fadeSec) : 1;
      const outF = sec > e ? clamp01((e + fadeSec - sec) / fadeSec) : 1;
      const inside = Math.min(inF, outF);
      gain = Math.min(gain, 1 - (1 - minGain) * inside);
    }
  }
  return gain;
}

/**
 * 轻量确定性全片氛围微粒层（纯码影业 v3.12 可选引擎）：
 * - 纯 Canvas2D 实现，不占用宝贵的 WebGL2 上下文配额；
 * - 支持暗底与亮底双混合安全适配、多分辨率缩放，以及文字图表自动降密与静默窗彻底避让。
 */
export const AtmosphereLayer: React.FC<AtmosphereLayerProps> = ({
  mode,
  density = 1,
  tone = 'dark-bg',
  colorRgb,
  windX = 1,
  speed = 1,
  opacity = 0.72,
  silentWindows = [],
  dimWindows = [],
  seed = 20260304,
  zIndex = 36,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const resScale = Math.min(width / 1920, height / 1080);

  const particles = useMemo<AtmoParticle[]>(() => {
    if (mode === 'none') return [];
    let s = (seed ^ 0x9e3779b9) >>> 0;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    const baseCounts: Record<Exclude<AtmosphereMode, 'none'>, number> = {
      dust: 360,
      rain: 220,
      snow: 180,
      sparks: 120,
      bokeh: 48,
      'starfield-bokeh': 680,
      'grid-pulse': 56,
    };
    const gridCols = Math.max(6, Math.round((width / (140 * resScale)) * Math.sqrt(Math.max(0.25, density))));
    const gridRows = Math.max(4, Math.round((height / (140 * resScale)) * Math.sqrt(Math.max(0.25, density))));
    const count =
      mode === 'grid-pulse'
        ? gridCols * gridRows
        : Math.max(8, Math.round(baseCounts[mode] * density));
    const list: AtmoParticle[] = [];

    for (let i = 0; i < count; i++) {
      const z = 0.35 + rand() * 0.65;
      if (mode === 'rain') {
        list.push({
          x: rand() * width,
          y: rand() * height,
          z,
          r: (14 + rand() * 24) * z * resScale,
          vx: -(65 + rand() * 55) * z * resScale,
          vy: (620 + rand() * 440) * z * resScale,
          phase: rand() * Math.PI * 2,
          alpha: 0.16 + rand() * 0.34,
        });
      } else if (mode === 'snow') {
        list.push({
          x: rand() * width,
          y: rand() * height,
          z,
          r: (1.6 + rand() * 4.2) * z * resScale,
          vx: (18 + rand() * 34) * z * resScale,
          vy: (38 + rand() * 64) * z * resScale,
          phase: rand() * Math.PI * 2,
          alpha: 0.25 + rand() * 0.55,
        });
      } else if (mode === 'sparks') {
        list.push({
          x: rand() * width,
          y: rand() * height,
          z,
          r: (1.2 + rand() * 2.8) * z * resScale,
          vx: (24 + rand() * 52) * z * resScale,
          vy: -(48 + rand() * 96) * z * resScale,
          phase: rand() * Math.PI * 2,
          alpha: 0.32 + rand() * 0.62,
        });
      } else if (mode === 'bokeh') {
        list.push({
          x: rand() * width,
          y: rand() * height,
          z,
          r: (16 + rand() * 42) * z * resScale,
          vx: (6 + rand() * 14) * z * resScale,
          vy: -(4 + rand() * 12) * z * resScale,
          phase: rand() * Math.PI * 2,
          alpha: 0.05 + rand() * 0.11,
          isBokehOrb: true,
        });
      } else if (mode === 'starfield-bokeh') {
        // 满屏星尘焦外感（86% 闪烁微星尘 + 14% 50mm f/1.2 光学焦外大圆斑）
        const isOrb = rand() < 0.14;
        list.push({
          x: rand() * width,
          y: rand() * height,
          z,
          r: isOrb ? (14 + Math.pow(rand(), 1.25) * 34) * z * resScale : (1.0 + Math.pow(rand(), 1.8) * 3.0) * z * resScale,
          vx: (isOrb ? 7 + rand() * 12 : 11 + rand() * 20) * z * resScale,
          vy: -(isOrb ? 5 + rand() * 10 : 8 + rand() * 16) * z * resScale,
          phase: rand() * Math.PI * 2,
          alpha: isOrb ? 0.07 + rand() * 0.13 : 0.28 + rand() * 0.56,
          isBokehOrb: isOrb,
        });
      } else if (mode === 'grid-pulse') {
        const gx = ((i % gridCols) + 0.5) * (width / gridCols);
        const gy = (Math.floor(i / gridCols) + 0.5) * (height / gridRows);
        list.push({
          x: gx,
          y: gy,
          z,
          r: (2.2 + rand() * 2.4) * resScale,
          vx: 0,
          vy: 0,
          phase: rand() * Math.PI * 2,
          alpha: 0.18 + rand() * 0.35,
        });
      } else {
        list.push({
          x: rand() * width,
          y: rand() * height,
          z,
          r: (0.9 + Math.pow(rand(), 1.6) * 2.4) * z * resScale,
          vx: (8 + rand() * 18) * z * resScale,
          vy: -(4 + rand() * 14) * z * resScale,
          phase: rand() * Math.PI * 2,
          alpha: 0.18 + rand() * 0.44,
        });
      }
    }
    return list;
  }, [mode, density, seed, width, height, resScale]);

  const effectiveOpacity = useMemo(() => {
    if (mode === 'none') return 0;
    const sGain = windowEnvelope(sec, silentWindows, 0, 0.3);
    const dGain = windowEnvelope(sec, dimWindows, 0.28, 0.45);
    return opacity * sGain * dGain;
  }, [mode, sec, silentWindows, dimWindows, opacity]);

  useEffect(() => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, width, height);
    if (mode === 'none' || effectiveOpacity <= 0.005) return;

    const rgb =
      colorRgb ??
      (tone === 'light-bg'
        ? mode === 'sparks'
          ? '196, 112, 48'
          : '86, 94, 110'
        : mode === 'sparks'
          ? '255, 168, 92'
          : mode === 'grid-pulse'
            ? '112, 218, 255'
            : mode === 'starfield-bokeh'
              ? '252, 224, 168'
              : '242, 240, 232');

    ctx.save();
    ctx.globalCompositeOperation = tone === 'dark-bg' ? 'lighter' : 'source-over';

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const t = sec * speed;
      const sway = mode === 'snow' || mode === 'dust' || mode === 'starfield-bokeh' ? Math.sin(t * 1.15 + p.phase) * 16 * p.z * resScale : 0;
      const px = ((p.x + p.vx * windX * t + sway) % width + width) % width;
      const py = ((p.y + p.vy * t) % height + height) % height;
      const tw = 0.62 + 0.38 * Math.sin(t * (mode === 'grid-pulse' ? 2.4 : 3.2) + p.phase);
      const a = clamp01(p.alpha * tw * effectiveOpacity);

      if (mode === 'rain') {
        ctx.strokeStyle = `rgba(${rgb}, ${a.toFixed(3)})`;
        ctx.lineWidth = Math.max(0.8, 1.15 * p.z * resScale);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + (p.vx * windX) * 0.032, py + p.r);
        ctx.stroke();
      } else if (mode === 'bokeh' || (mode === 'starfield-bokeh' && p.isBokehOrb)) {
        const g = ctx.createRadialGradient(px, py, 0, px, py, p.r);
        g.addColorStop(0, `rgba(${rgb}, ${(a * 0.78).toFixed(3)})`);
        g.addColorStop(0.58, `rgba(${rgb}, ${(a * 0.36).toFixed(3)})`);
        g.addColorStop(0.76, `rgba(${rgb}, ${(a * 0.50).toFixed(3)})`);
        g.addColorStop(1, `rgba(${rgb}, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, p.r, 0, Math.PI * 2);
        ctx.fill();
      } else if (mode === 'grid-pulse') {
        const arm = p.r * 2.4;
        ctx.strokeStyle = `rgba(${rgb}, ${a.toFixed(3)})`;
        ctx.lineWidth = Math.max(1, 1.2 * resScale);
        ctx.beginPath();
        ctx.moveTo(px - arm, py);
        ctx.lineTo(px + arm, py);
        ctx.moveTo(px, py - arm);
        ctx.lineTo(px, py + arm);
        ctx.stroke();
      } else {
        ctx.fillStyle = `rgba(${rgb}, ${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(px, py, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }, [particles, mode, tone, colorRgb, windX, speed, effectiveOpacity, sec, width, height, resScale]);

  if (mode === 'none' || effectiveOpacity <= 0.005) return null;

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', zIndex }}>
      <canvas ref={canvasRef} width={width} height={height} style={{ width: '100%', height: '100%', display: 'block' }} />
    </AbsoluteFill>
  );
};
