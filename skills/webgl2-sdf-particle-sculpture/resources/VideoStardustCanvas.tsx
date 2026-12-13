import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AbsoluteFill, cancelRender, continueRender, delayRender, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';

/**
 * 纯码影业 · 视频 / 高清序列 / 高清底稿直转 WebGL2 微米星尘青铜浮雕着色器引擎（VideoStardustCanvas.tsx v3.19.0）
 *
 * 彻底根治两大实战顽疾：
 * 1. 多人画面随机点云采样五官发糙锯齿 -> 直接对高分辨率清晰底稿做 WebGL2 Sobel 法线塑形 + 3D 光照 + 脊线微米星尘闪光；
 * 2. 4 帧静态点云硬 morph 导致大幅度人体动作（抛石/行走）帧数不足与抽象撕裂 -> 直接读取 24-30fps 暗底动作视频或帧序列，
 *    实时执行暗底平滑透明抠像 + 金铜雕塑影调 + 闪烁微米星尘叠层，无缝融入任何 WebGL2 背景（悬崖/寒林/溶洞）！
 *
 * 工程底线：单文件自包含、零相对导入、100% 确定性（零 Math.random()）、Windows ANGLE D3D11 安全、L13-d 帧序幂等清屏。
 */

export type VideoStardustVec3 = readonly [number, number, number];

export interface VideoStardustPalette {
  shadow: VideoStardustVec3;
  mid: VideoStardustVec3;
  highlight: VideoStardustVec3;
  ember: VideoStardustVec3;
}

export const VIDEO_STARDUST_PALETTE_BRONZE_GOLD: VideoStardustPalette = {
  shadow: [0.26, 0.11, 0.04],
  mid: [0.84, 0.50, 0.20],
  highlight: [1.0, 0.89, 0.68],
  ember: [1.0, 0.42, 0.14],
};

export const VIDEO_STARDUST_PALETTE_SILVER_MIST: VideoStardustPalette = {
  shadow: [0.14, 0.19, 0.28],
  mid: [0.62, 0.61, 0.58],
  highlight: [0.98, 0.94, 0.84],
  ember: [0.96, 0.68, 0.36],
};

export const VIDEO_STARDUST_PALETTE_HEARTH_EMBER: VideoStardustPalette = {
  shadow: [0.28, 0.10, 0.04],
  mid: [0.90, 0.48, 0.16],
  highlight: [1.0, 0.87, 0.62],
  ember: [1.0, 0.36, 0.10],
};

export interface VideoStardustSequenceSpec {
  /** public/ 下的帧序列目录（例如 'frames/act6_throw'） */
  dir: string;
  /** 文件名前缀（默认 'frame_'） */
  prefix?: string;
  /** 零填充位数（默认 4 -> frame_0001.jpg） */
  padDigits?: number;
  /** 起始索引（默认 1） */
  startIndex?: number;
  /** 总帧数 */
  frameCount: number;
  /** 源序列帧率（默认 24） */
  sourceFps?: number;
  /** 扩展名（默认 'jpg'） */
  ext?: string;
  /** 播放起始秒数（按主时间轴 sec - startSec 驱动，默认 0） */
  startSec?: number;
  /** 播放倍速（默认 1.0） */
  playbackRate?: number;
  /** 是否循环播放（默认 false，到达尾帧保持末帧） */
  loop?: boolean;
}

export interface VideoStardustCanvasProps {
  /** 输入源模式：'image'（单张高清底稿）| 'sequence'（高帧率提取帧序列，并发 100% 确定性推荐）| 'video'（MP4/WebM） */
  sourceKind: 'image' | 'sequence' | 'video';
  /** 'image' 或 'video' 模式在 public/ 下的相对路径（或 data:/http: URL） */
  src?: string;
  /** 'sequence' 模式下的序列配置 */
  sequence?: VideoStardustSequenceSpec;
  /** 'video' 模式下视频在主时间轴上的起播秒数（默认 0） */
  videoStartSec?: number;
  /** 'video' 模式下的播放倍速（默认 1.0） */
  videoPlaybackRate?: number;
  /** 画面色板（默认青铜鎏金） */
  palette?: Partial<VideoStardustPalette>;
  /** 暗底透明抠像下阈值（低于此亮度完全透明，默认 0.065） */
  bgKeyLow?: number;
  /** 暗底透明抠像上阈值（高于此亮度完全实心，默认 0.18） */
  bgKeyHigh?: number;
  /** 四周边框柔和羽化（防画面切边露黑框，默认 [0.04, 0.04, 0.04, 0.04] = 左/右/上/下） */
  edgeFeather?: readonly [number, number, number, number];
  /** 局部裁切窗口 [uMin, vMin, uMax, vMax]（归一化 0..1，默认 [0, 0, 1, 1]） */
  cropUv?: readonly [number, number, number, number];
  /** 在屏幕中的放置盒 [leftNorm, topNorm, widthNorm, heightNorm]（默认全屏 [0, 0, 1, 1]） */
  placement?: readonly [number, number, number, number];
  /** 是否水平镜像翻转 */
  flipX?: boolean;
  /** 雕塑微米星尘闪烁密度与强度（0..2，默认 0.85） */
  stardustIntensity?: number;
  /** 微米星尘颗粒细度（越大越细腻，默认 240） */
  stardustDensity?: number;
  /** 轮廓边缘金光勾骨强度（默认 0.72） */
  rimStrength?: number;
  /** 雕塑立体浮雕法线强度（默认 1.15） */
  reliefStrength?: number;
  /** 动态光方向/点光（屏幕归一化 [x, y, z]，默认 [-0.35, 0.65, 0.68]） */
  lightDir?: VideoStardustVec3;
  /** 动态暖火/环境光闪烁增益（默认 1.0） */
  exposure?: number;
  /** 底部接地软投影强度（0..1，默认 0，开启时在人物脚底压出柔和接触暗影） */
  groundShadow?: number;
  /** 底部接地投影中心 Y（在放置盒内归一化 0=顶 1=底，默认 0.94） */
  groundShadowY?: number;
  /** 整体透明度（0..1） */
  opacity?: number;
  /** 覆盖渲染分辨率（默认继承合成宽高） */
  width?: number;
  height?: number;
  zIndex?: number;
}

const VIDEO_STARDUST_VERT = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 p = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  v_uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const VIDEO_STARDUST_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_tex;
uniform vec2 u_texSize;
uniform vec4 u_placement;     // left, top, width, height (0..1, top-down)
uniform vec4 u_cropUv;        // uMin, vMin, uMax, vMax
uniform vec4 u_edgeFeather;   // left, right, top, bottom
uniform float u_flipX;
uniform float u_time;
uniform float u_bgKeyLow;
uniform float u_bgKeyHigh;
uniform float u_stardustInt;
uniform float u_stardustDens;
uniform float u_rimStrength;
uniform float u_reliefStrength;
uniform float u_exposure;
uniform float u_groundShadow;
uniform float u_groundShadowY;
uniform vec3 u_lightDir;
uniform vec3 u_colShadow;
uniform vec3 u_colMid;
uniform vec3 u_colHighlight;
uniform vec3 u_colEmber;

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float lumaOf(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

void main() {
  // Convert WebGL bottom-up v_uv to top-down screen uv
  vec2 scr = vec2(v_uv.x, 1.0 - v_uv.y);
  vec2 boxPos = (scr - u_placement.xy) / max(vec2(1e-4), u_placement.zw);
  if (boxPos.x < 0.0 || boxPos.x > 1.0 || boxPos.y < 0.0 || boxPos.y > 1.0) {
    fragColor = vec4(0.0);
    return;
  }

  // Optional grounded contact shadow underneath feet
  float shadowA = 0.0;
  if (u_groundShadow > 0.005) {
    vec2 sd = vec2((boxPos.x - 0.5) / 0.34, (boxPos.y - u_groundShadowY) / 0.045);
    float d2 = dot(sd, sd);
    shadowA = exp(-d2 * 2.2) * 0.72 * u_groundShadow;
  }

  float bx = u_flipX > 0.5 ? (1.0 - boxPos.x) : boxPos.x;
  vec2 uv = mix(u_cropUv.xy, u_cropUv.zw, vec2(bx, boxPos.y));

  vec4 raw = texture(u_tex, uv);
  float lumC = lumaOf(raw.rgb);

  // Smooth matte edge feathering
  float fL = u_edgeFeather.x > 0.001 ? smoothstep(0.0, u_edgeFeather.x, boxPos.x) : 1.0;
  float fR = u_edgeFeather.y > 0.001 ? smoothstep(0.0, u_edgeFeather.y, 1.0 - boxPos.x) : 1.0;
  float fT = u_edgeFeather.z > 0.001 ? smoothstep(0.0, u_edgeFeather.z, boxPos.y) : 1.0;
  float fB = u_edgeFeather.w > 0.001 ? smoothstep(0.0, u_edgeFeather.w, 1.0 - boxPos.y) : 1.0;
  float borderMask = fL * fR * fT * fB;

  // Dual-path alpha: respect source alpha if transparent PNG, else smooth dark-studio luma key
  float keyA = smoothstep(u_bgKeyLow, max(u_bgKeyLow + 0.015, u_bgKeyHigh), lumC);
  float alpha = raw.a * keyA * borderMask;

  if (alpha < 0.006 && shadowA < 0.006) {
    fragColor = vec4(0.0);
    return;
  }

  // 3x3 Sobel height gradient for razor-sharp sculptural normals & contour ridge highlights
  vec2 texel = 1.0 / max(vec2(64.0), u_texSize);
  float lTL = lumaOf(texture(u_tex, uv + texel * vec2(-1.0, -1.0)).rgb);
  float lT  = lumaOf(texture(u_tex, uv + texel * vec2( 0.0, -1.0)).rgb);
  float lTR = lumaOf(texture(u_tex, uv + texel * vec2( 1.0, -1.0)).rgb);
  float lL  = lumaOf(texture(u_tex, uv + texel * vec2(-1.0,  0.0)).rgb);
  float lR  = lumaOf(texture(u_tex, uv + texel * vec2( 1.0,  0.0)).rgb);
  float lBL = lumaOf(texture(u_tex, uv + texel * vec2(-1.0,  1.0)).rgb);
  float lB  = lumaOf(texture(u_tex, uv + texel * vec2( 0.0,  1.0)).rgb);
  float lBR = lumaOf(texture(u_tex, uv + texel * vec2( 1.0,  1.0)).rgb);

  float gx = (lTR + 2.0 * lR + lBR) - (lTL + 2.0 * lL + lBL);
  float gy = (lBL + 2.0 * lB + lBR) - (lTL + 2.0 * lT + lTR);
  float edgeMag = clamp(length(vec2(gx, gy)) * 2.45, 0.0, 1.0);

  vec3 nrm = normalize(vec3(-gx * u_reliefStrength * 2.6, -gy * u_reliefStrength * 2.6, 1.0));
  float lLen = length(u_lightDir);
  vec3 lDir = lLen > 1e-5 ? (u_lightDir / lLen) : vec3(0.0, 0.0, 1.0);
  float ndotl = clamp(dot(nrm, lDir), 0.0, 1.0);
  float rim = pow(clamp(1.0 - nrm.z, 0.0, 1.0), 1.35) * u_rimStrength;

  // Sculptural bronze-gold / custom palette mapping preserving 100% crisp facial & cloth anatomy
  float sculptVal = clamp(pow(clamp(lumC, 0.0, 1.0), 0.88) * (0.68 + 0.48 * ndotl) + edgeMag * 0.14, 0.0, 1.25);
  vec3 col = mix(u_colShadow, u_colMid, smoothstep(0.05, 0.56, sculptVal));
  col = mix(col, u_colHighlight, smoothstep(0.48, 1.02, sculptVal + rim * 0.42));

  // Fine tactile micro-stardust crystalline sparkle locked tightly to sculpture ridges & lit planes
  vec2 cell = floor(boxPos * u_stardustDens);
  vec2 fracCell = fract(boxPos * u_stardustDens) - 0.5;
  float h1 = hash21(cell);
  float h2 = hash21(cell + 19.73);
  vec2 jitter = (vec2(h1, h2) - 0.5) * 0.55;
  float dist2 = dot(fracCell - jitter, fracCell - jitter);
  float pinpoint = exp(-dist2 * 44.0);
  float twinkle = 0.42 + 0.58 * sin(u_time * (2.4 + h1 * 4.2) + h2 * 6.28318);
  float grainGate = step(0.62 - edgeMag * 0.30, h1);
  float sparkle = pinpoint * twinkle * grainGate * u_stardustInt * (0.28 + 0.72 * edgeMag + 0.45 * smoothstep(0.45, 0.95, lumC));

  vec3 dustCol = mix(u_colHighlight, u_colEmber, step(0.86, h2) * 0.45);
  col += dustCol * sparkle * 0.95;

  // Subtle metallic micro-grain so the surface visually unifies with WebGL2 stardust point clouds
  float microTex = (hash21(floor(boxPos * (u_stardustDens * 1.85))) - 0.5) * 0.08 * u_stardustInt;
  col = max(vec3(0.0), col * (1.0 + microTex) * u_exposure);

  // Soft highlight knee preventing harsh 3-channel white clipping
  col = col / (1.0 + max(vec3(0.0), col - 0.92) * 0.55);

  // Composite figure over optional grounded contact shadow (premultiplied alpha output)
  vec3 outRgb = col * alpha;
  float outA = alpha + shadowA * (1.0 - alpha);
  fragColor = vec4(outRgb, clamp(outA, 0.0, 1.0));
}
`;

/** 计算帧序列在当前主时间轴秒数下的确定性路径（公开导出便于单元测试与预览校验） */
export function resolveVideoStardustSequenceFrame(
  sec: number,
  spec: VideoStardustSequenceSpec,
  frameContext?: { frame: number; fps: number }
): {
  frameIndex: number;
  relPath: string;
} {
  const fps = Math.max(1, spec.sourceFps ?? 24);
  const rate = spec.playbackRate ?? 1.0;
  const startSec = spec.startSec ?? 0;
  const count = Math.max(1, Math.floor(spec.frameCount));
  let exactIdx: number;
  if (frameContext && Number.isFinite(frameContext.frame) && Number.isFinite(frameContext.fps) && frameContext.fps > 0) {
    exactIdx = Math.max(0, ((frameContext.frame - startSec * frameContext.fps) * rate * fps) / frameContext.fps);
  } else {
    const localSec = Math.max(0, (sec - startSec) * rate);
    exactIdx = localSec * fps;
  }
  const nearest = Math.round(exactIdx);
  const rawIdx = Math.abs(exactIdx - nearest) <= 1e-7 ? nearest : Math.floor(exactIdx + 1e-9);
  const clamped = spec.loop ? ((rawIdx % count) + count) % count : Math.min(count - 1, Math.max(0, rawIdx));
  const fileNum = (spec.startIndex ?? 1) + clamped;
  const digits = Math.max(1, spec.padDigits ?? 4);
  const prefix = spec.prefix ?? 'frame_';
  const ext = (spec.ext ?? 'jpg').replace(/^\./, '');
  const cleanDir = spec.dir.replace(/\\/g, '/').replace(/\/+$/, '');
  const relPath = `${cleanDir}/${prefix}${String(fileNum).padStart(digits, '0')}.${ext}`;
  return { frameIndex: clamped, relPath };
}

function resolvePublicUrl(rawPath: string): string {
  if (/^(https?:|data:|blob:|\/)/i.test(rawPath)) return rawPath;
  return staticFile(rawPath);
}

interface VideoStardustGlState {
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  vao: WebGLVertexArrayObject;
  tex: WebGLTexture;
}

const imageElementCache = new Map<string, Promise<HTMLImageElement>>();

function loadCachedImage(url: string): Promise<HTMLImageElement> {
  const existing = imageElementCache.get(url);
  if (existing) return existing;
  const p = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => {
      imageElementCache.delete(url);
      reject(new Error(`VideoStardustCanvas failed to load image frame: ${url}`));
    };
    img.src = url;
  });
  imageElementCache.set(url, p);
  return p;
}

function compileVideoStardustProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = gl.createShader(gl.VERTEX_SHADER)!;
  gl.shaderSource(vs, VIDEO_STARDUST_VERT);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    throw new Error(`VideoStardust VS compile error: ${gl.getShaderInfoLog(vs)}`);
  }
  const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
  gl.shaderSource(fs, VIDEO_STARDUST_FRAG);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    throw new Error(`VideoStardust FS compile error: ${gl.getShaderInfoLog(fs)}`);
  }
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`VideoStardust link error: ${gl.getProgramInfoLog(prog)}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

export const VideoStardustCanvas: React.FC<VideoStardustCanvasProps> = ({
  sourceKind,
  src,
  sequence,
  videoStartSec = 0,
  videoPlaybackRate = 1.0,
  palette,
  bgKeyLow = 0.065,
  bgKeyHigh = 0.18,
  edgeFeather = [0.04, 0.04, 0.04, 0.04],
  cropUv = [0, 0, 1, 1],
  placement = [0, 0, 1, 1],
  flipX = false,
  stardustIntensity = 0.85,
  stardustDensity = 240,
  rimStrength = 0.72,
  reliefStrength = 1.15,
  lightDir = [-0.35, 0.65, 0.68],
  exposure = 1.08,
  groundShadow = 0,
  groundShadowY = 0.94,
  opacity = 1,
  width,
  height,
  zIndex = 18,
}) => {
  const frame = useCurrentFrame();
  const { fps, width: compW, height: compH } = useVideoConfig();
  const renderW = width ?? compW;
  const renderH = height ?? compH;
  const sec = frame / fps;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [contextEpoch, setContextEpoch] = useState(0);
  const contextLostRef = useRef(false);
  const disposingRef = useRef(false);
  const pendingRestoreHandleRef = useRef<number | null>(null);
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const glRef = useRef<VideoStardustGlState | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const seqRef = useRef(0);
  const pendingReleasesRef = useRef<Map<number, () => void>>(new Map());
  const [activeMedia, setActiveMedia] = useState<{
    el: HTMLImageElement | HTMLVideoElement;
    w: number;
    h: number;
    seq: number;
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
    const locks = pendingReleasesRef.current;
    return () => {
      for (const fn of Array.from(locks.values())) fn();
      locks.clear();
    };
  }, []);

  const activeImageUrl = useMemo(() => {
    if (sourceKind === 'image' && src) return resolvePublicUrl(src);
    if (sourceKind === 'sequence' && sequence) {
      return resolvePublicUrl(resolveVideoStardustSequenceFrame(sec, sequence, { frame, fps }).relPath);
    }
    return null;
  }, [sourceKind, src, sequence, sec, frame, fps]);

  const activeVideoUrl = useMemo(() => {
    if (sourceKind === 'video' && src) return resolvePublicUrl(src);
    return null;
  }, [sourceKind, src]);

  // Strictly gate loading by visibility boolean to avoid reloading on every animated opacity step
  const isVisible = opacity > 0.004;

  // Load image / sequence frame with strict Remotion delayRender synchronization (fail loudly on missing frame)
  useEffect(() => {
    if (!isVisible || sourceKind === 'video') {
      if (sourceKind !== 'video') setActiveMedia(null);
      return;
    }
    if (!activeImageUrl) {
      const err = new Error(
        `VideoStardustCanvas missing ${sourceKind === 'sequence' ? 'sequence spec' : 'src'} while opacity=${opacity.toFixed(3)}`
      );
      try {
        cancelRender(err);
      } catch {
        // ignore cancelRender unavailability outside Remotion render
      }
      return;
    }
    const mySeq = ++seqRef.current;
    let cancelled = false;
    let settled = false;
    const handle = delayRender(`VideoStardust#${mySeq} loading ${activeImageUrl}`);
    const releaseOwn = () => {
      if (settled) return;
      settled = true;
      pendingReleasesRef.current.delete(mySeq);
      continueRender(handle);
    };
    pendingReleasesRef.current.set(mySeq, releaseOwn);

    loadCachedImage(activeImageUrl)
      .then((img) => {
        if (cancelled) {
          releaseOwn();
          return;
        }
        setActiveMedia({ el: img, w: img.naturalWidth || 1, h: img.naturalHeight || 1, seq: mySeq });
      })
      .catch((err) => {
        if (cancelled) {
          releaseOwn();
          return;
        }
        setActiveMedia(null);
        settled = true;
        pendingReleasesRef.current.delete(mySeq);
        const failure = err instanceof Error ? err : new Error(`VideoStardustCanvas failed to load ${activeImageUrl}: ${String(err)}`);
        try {
          cancelRender(failure);
        } catch {
          continueRender(handle);
        }
      });
    return () => {
      cancelled = true;
      releaseOwn();
    };
  }, [activeImageUrl, isVisible, sourceKind]);

  // Deterministic seek for 'video' source mode (fail loudly via cancelRender on missing/corrupt/timed-out video)
  useEffect(() => {
    if (sourceKind !== 'video' || !isVisible) return;
    if (!activeVideoUrl) {
      const err = new Error(`VideoStardustCanvas missing src for sourceKind="video" while opacity=${opacity.toFixed(3)}`);
      try {
        cancelRender(err);
      } catch {
        // ignore cancelRender unavailability outside Remotion render
      }
      return;
    }
    let vid = videoRef.current;
    if (!vid) {
      vid = document.createElement('video');
      vid.crossOrigin = 'anonymous';
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = 'auto';
      videoRef.current = vid;
    }
    const mySeq = ++seqRef.current;
    let cancelled = false;
    const handle = delayRender(`VideoStardust#${mySeq} seeking ${activeVideoUrl} @ ${sec.toFixed(3)}s`);
    let settled = false;
    let deferredToDraw = false;
    let loadedHandler: (() => void) | null = null;
    let seekedHandler: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const releaseOwn = () => {
      if (settled) return;
      settled = true;
      pendingReleasesRef.current.delete(mySeq);
      continueRender(handle);
    };
    pendingReleasesRef.current.set(mySeq, releaseOwn);

    const cleanupListeners = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (loadedHandler) {
        vid?.removeEventListener('loadeddata', loadedHandler);
        loadedHandler = null;
      }
      if (seekedHandler) {
        vid?.removeEventListener('seeked', seekedHandler);
        seekedHandler = null;
      }
      vid?.removeEventListener('error', onError);
    };

    const failVideo = (reason: string) => {
      if (cancelled) {
        cleanupListeners();
        releaseOwn();
        return;
      }
      if (settled || deferredToDraw) return;
      cleanupListeners();
      setActiveMedia(null);
      settled = true;
      pendingReleasesRef.current.delete(mySeq);
      const failure = new Error(`VideoStardustCanvas video failed (${activeVideoUrl}): ${reason}`);
      try {
        cancelRender(failure);
      } catch {
        continueRender(handle);
      }
    };

    const succeed = () => {
      if (cancelled) {
        cleanupListeners();
        releaseOwn();
        return;
      }
      if (settled || deferredToDraw) return;
      if (!vid || vid.videoWidth <= 0 || vid.videoHeight <= 0) {
        failVideo('decoded video frame has zero dimensions');
        return;
      }
      cleanupListeners();
      deferredToDraw = true;
      setActiveMedia({ el: vid, w: vid.videoWidth, h: vid.videoHeight, seq: mySeq });
    };

    const onError = () => {
      if (cancelled || settled) return;
      const mediaErr = vid?.error;
      const detail = mediaErr
        ? `media error code ${mediaErr.code}${mediaErr.message ? ` (${mediaErr.message})` : ''}`
        : 'video element load error';
      failVideo(detail);
    };

    timer = setTimeout(() => failVideo('video load/seek timed out after 4500ms'), 4500);
    vid.addEventListener('error', onError);

    const doSeek = () => {
      if (!vid || cancelled || settled) return;
      const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 60;
      const targetTime = Math.max(0, Math.min(Math.max(0, dur - 1 / 120), (sec - videoStartSec) * videoPlaybackRate));
      if (Math.abs(vid.currentTime - targetTime) < 0.0005 && vid.readyState >= 2) {
        succeed();
        return;
      }
      seekedHandler = () => {
        succeed();
      };
      vid.addEventListener('seeked', seekedHandler);
      try {
        vid.currentTime = targetTime;
      } catch (err) {
        failVideo(err instanceof Error ? err.message : String(err));
      }
    };

    const sameSrc = vid.getAttribute('src') === activeVideoUrl;
    if (!sameSrc || vid.error) {
      loadedHandler = () => {
        doSeek();
      };
      vid.addEventListener('loadeddata', loadedHandler);
      vid.src = activeVideoUrl;
      vid.load();
    } else if (vid.readyState >= 2) {
      doSeek();
    } else {
      loadedHandler = () => {
        doSeek();
      };
      vid.addEventListener('loadeddata', loadedHandler);
    }

    return () => {
      cancelled = true;
      cleanupListeners();
      releaseOwn();
    };
  }, [sourceKind, activeVideoUrl, sec, videoStartSec, videoPlaybackRate, isVisible]);

  // Release WebGL2 resources & register context lost/restored lifecycle cleanly
  useEffect(() => {
    disposingRef.current = false;
    const canvas = canvasRef.current;
    const onLost = (e: Event) => {
      if (disposingRef.current) return;
      e.preventDefault();
      glRef.current = null;
      console.warn('VideoStardustCanvas: WebGL2 context lost, awaiting restore...');
      triggerContextAwait('VideoStardustCanvas waiting for WebGL2 context restore');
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
    if (canvas) {
      canvas.addEventListener('webglcontextlost', onLost);
      canvas.addEventListener('webglcontextrestored', onRestored);
    }
    return () => {
      disposingRef.current = true;
      if (canvas) {
        canvas.removeEventListener('webglcontextlost', onLost);
        canvas.removeEventListener('webglcontextrestored', onRestored);
      }
      releasePendingRestore();
      const v = videoRef.current;
      if (v) {
        try {
          v.pause();
          v.removeAttribute('src');
          v.load();
        } catch {
          // ignore media element cleanup error during unmount
        }
        videoRef.current = null;
      }
      const st = glRef.current;
      if (st) {
        const { gl } = st;
        try {
          if (!gl.isContextLost()) {
            gl.deleteTexture(st.tex);
            gl.deleteVertexArray(st.vao);
            gl.deleteProgram(st.prog);
            if (!canvas || !canvas.isConnected) {
              gl.getExtension('WEBGL_lose_context')?.loseContext();
            }
          }
        } catch {
          // Ignore cleanup errors when context is already lost
        }
        glRef.current = null;
      }
    };
  }, []);

  // Draw current image/video frame through WebGL2 Micro-Stardust Bronze-Gold Relief Shader
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const waitForContextRestore = (reason: string) => {
      triggerContextAwait(reason);
      return undefined;
    };

    let st = glRef.current;
    if (st && (st.gl.isContextLost() || contextLostRef.current)) {
      glRef.current = null;
      st = null;
    }

    const finishFrameSeq = () => {
      if (activeMedia && activeMedia.seq > 0) {
        const fn = pendingReleasesRef.current.get(activeMedia.seq);
        if (fn) fn();
      }
    };

    if (!activeMedia || opacity <= 0.004) {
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
      } else if (pendingRestoreHandleRef.current !== null && !contextLostRef.current) {
        const gl = canvas.getContext('webgl2', {
          alpha: true,
          premultipliedAlpha: true,
          antialias: false,
          depth: false,
          preserveDrawingBuffer: true,
          powerPreference: 'high-performance',
        });
        if (!gl || gl.isContextLost()) {
          finishFrameSeq();
          return waitForContextRestore('VideoStardustCanvas waiting for WebGL2 context restore');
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
      finishFrameSeq();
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
        return waitForContextRestore('VideoStardustCanvas waiting for WebGL2 context restore');
      }
      const prog = compileVideoStardustProgram(gl);
      const vao = gl.createVertexArray()!;
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      st = { gl, prog, vao, tex };
      glRef.current = st;
    }

    const { gl, prog, vao, tex } = st;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, renderW, renderH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, activeMedia.el);

    const pal: VideoStardustPalette = {
      shadow: palette?.shadow ?? VIDEO_STARDUST_PALETTE_BRONZE_GOLD.shadow,
      mid: palette?.mid ?? VIDEO_STARDUST_PALETTE_BRONZE_GOLD.mid,
      highlight: palette?.highlight ?? VIDEO_STARDUST_PALETTE_BRONZE_GOLD.highlight,
      ember: palette?.ember ?? VIDEO_STARDUST_PALETTE_BRONZE_GOLD.ember,
    };

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(prog);
    gl.bindVertexArray(vao);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_tex'), 0);
    gl.uniform2f(gl.getUniformLocation(prog, 'u_texSize'), activeMedia.w, activeMedia.h);
    gl.uniform4f(gl.getUniformLocation(prog, 'u_placement'), placement[0], placement[1], placement[2], placement[3]);
    gl.uniform4f(gl.getUniformLocation(prog, 'u_cropUv'), cropUv[0], cropUv[1], cropUv[2], cropUv[3]);
    gl.uniform4f(gl.getUniformLocation(prog, 'u_edgeFeather'), edgeFeather[0], edgeFeather[1], edgeFeather[2], edgeFeather[3]);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_flipX'), flipX ? 1.0 : 0.0);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_time'), sec);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_bgKeyLow'), bgKeyLow);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_bgKeyHigh'), bgKeyHigh);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_stardustInt'), stardustIntensity);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_stardustDens'), stardustDensity);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_rimStrength'), rimStrength);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_reliefStrength'), reliefStrength);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_exposure'), exposure);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_groundShadow'), groundShadow);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_groundShadowY'), groundShadowY);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_lightDir'), lightDir[0], lightDir[1], lightDir[2]);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_colShadow'), pal.shadow[0], pal.shadow[1], pal.shadow[2]);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_colMid'), pal.mid[0], pal.mid[1], pal.mid[2]);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_colHighlight'), pal.highlight[0], pal.highlight[1], pal.highlight[2]);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_colEmber'), pal.ember[0], pal.ember[1], pal.ember[2]);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.flush();
    if (gl.isContextLost() || contextLostRef.current) {
      glRef.current = null;
      contextLostRef.current = true;
      return waitForContextRestore('VideoStardustCanvas lost WebGL2 context mid-frame');
    }
    if (pendingRestoreHandleRef.current !== null) {
      gl.finish();
      releasePendingRestore();
    }
    finishFrameSeq();
    return undefined;
  }, [
    activeMedia,
    opacity,
    renderW,
    renderH,
    sec,
    palette,
    placement,
    cropUv,
    edgeFeather,
    flipX,
    bgKeyLow,
    bgKeyHigh,
    stardustIntensity,
    stardustDensity,
    rimStrength,
    reliefStrength,
    exposure,
    groundShadow,
    groundShadowY,
    lightDir,
    contextEpoch,
  ]);

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', opacity, zIndex }}>
      <canvas ref={canvasRef} width={renderW} height={renderH} style={{ width: '100%', height: '100%', display: 'block' }} />
    </AbsoluteFill>
  );
};
