import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AbsoluteFill, cancelRender, continueRender, delayRender, useCurrentFrame, useVideoConfig } from 'remotion';

/**
 * 纯码影业 · WebGL2 3D 透视景深柔环光点与斜向星河微粒引擎（VolumetricBokehCanvas v3.24.0）
 *
 * 视觉与工程特性：
 * - 真实三维透视体积场（`persp = 950 / (920 - z)`）与连续浅景深弥散圆（`coc`）计算；
 * - 合焦层呈现针尖高斯星点（`exp(-24*r²)`），前/后景散焦层自动过渡为光学镜头 `disc + ring` 柔环光斑（克制粒径 `1~9px`，绝不产生糊脸巨型脏圆斑）；
 * - 支持斜向星河/丁达尔光束聚集带（`diagonalBand` + `diagonalSlope`）及 6 种叙事氛围模式（`museum` / `archival` / `embers` / `cave-fire` / `wind-cold` / `sunrise`）；
 * - 支持 `activeWindow`、`silentWindows`、`dimWindows` 时间窗自动避让，100% 确定性种子（零 `Math.random()`），卸载时主动调用 `WEBGL_lose_context` 归还上下文。
 */

export type VolumetricBokehMode =
  | 'museum'
  | 'archival'
  | 'embers'
  | 'cave-fire'
  | 'wind-cold'
  | 'sunrise'
  | 'none';

export interface VolumetricBokehCanvasProps {
  mode?: VolumetricBokehMode;
  /** 粒子总数（默认 3200：三档微星 + 柔光中星 + 浅景深柔环光斑） */
  count?: number;
  /** 整体发光强度（默认 0.85；传 <= 0 时自动清屏隐匿） */
  intensity?: number;
  /** 斜向光束/星河带聚集比例（0..1，默认 museum 模式为 0.54，其余模式为 0.18） */
  diagonalBand?: number;
  /** 斜向星河斜率 dx/dy（默认 -0.44，贴合左上至右下约 24° 体积斜射光） */
  diagonalSlope?: number;
  /** 冷暖色温混合（0 = 清冷银白/石青，1 = 炽暖鎏金，默认 0.25） */
  warmth?: number;
  /** 飘动速率倍率（默认 1.0） */
  speed?: number;
  /** 粒径整体缩放（默认 1.0） */
  pointScale?: number;
  /** 仅在指定时间窗 [startSec, endSec] 内激活 */
  activeWindow?: readonly [number, number];
  /** 纯黑/静默避让窗口：区间内平滑降至 0 */
  silentWindows?: readonly (readonly [number, number])[];
  /** 文字/高密信息降密窗口：区间内柔和压低至 32% */
  dimWindows?: readonly (readonly [number, number])[];
  /** 确定性随机种子 */
  seed?: number;
  opacity?: number;
  style?: React.CSSProperties;
  zIndex?: number;
}

export const VOLUMETRIC_BOKEH_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec4 a_posSize; // xyz = 3D base pos, w = base size
layout(location = 1) in vec4 a_meta;    // x = phase, y = speed, z = seed, w = tier(0=fineStar, 1=bokehMote)

uniform vec2 u_res;
uniform float u_time;
uniform float u_mode;       // 0=museum, 1=archival, 2=embers, 3=cave-fire, 4=wind-cold, 5=sunrise
uniform float u_intensity;
uniform float u_warmth;
uniform float u_speed;
uniform float u_pointScale;

out vec3 v_col;
out float v_alpha;
out float v_bokeh;
out float v_streak;

void main() {
  if (u_intensity < 0.002) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    v_col = vec3(0.0);
    v_alpha = 0.0;
    v_bokeh = 0.0;
    v_streak = 0.0;
    return;
  }

  float phase = a_meta.x;
  float spd   = a_meta.y * u_speed;
  float seed  = a_meta.z;
  float tier  = a_meta.w;

  vec3 pos = a_posSize.xyz; // x in [-1120, 1120], y in [-650, 650], z in [-540, 540]
  float streak = 0.0;
  vec3 col = vec3(0.95, 0.89, 0.76);
  float alpha = 0.36;
  float szBoost = 1.0;

  if (u_mode < 0.5) {
    // 0: museum — 圣殿斜射光束中的三档悬浮星尘与 50mm 柔环浅景深光斑（tier: 0=微星, 1=柔光中星, 2=景深柔环斑）
    float driftRate = tier > 1.5 ? 14.0 : (tier > 0.5 ? 9.5 : 4.8);
    pos.y = mod(pos.y + u_time * driftRate * spd + 650.0, 1300.0) - 650.0;
    pos.x += sin(u_time * (tier > 0.5 ? 0.40 : 0.24) + phase) * (tier > 1.5 ? 34.0 : (tier > 0.5 ? 20.0 : 10.0));
    vec3 coolIvory = mix(vec3(0.88, 0.89, 0.92), vec3(0.99, 0.94, 0.84), seed);
    vec3 warmGold  = mix(vec3(0.96, 0.82, 0.56), vec3(1.00, 0.92, 0.68), seed);
    col = mix(coolIvory, warmGold, clamp(u_warmth * 0.82 + seed * 0.34, 0.0, 1.0));
    if (fract(seed * 31.7) > 0.86) {
      col = mix(col, vec3(1.00, 0.60, 0.32), 0.46);
    }
    float tw = 0.52 + 0.48 * sin(u_time * (1.35 + fract(seed * 13.1) * 1.65) + phase);
    alpha = tier > 1.5 ? (0.14 + 0.14 * tw) : (tier > 0.5 ? (0.34 + 0.36 * tw) : (0.48 + 0.50 * tw));
  } else if (u_mode < 1.5) {
    // 1: archival — 史料画卷横向轻柔流金浮尘
    pos.x = mod(pos.x + u_time * 18.0 * spd + 1120.0, 2240.0) - 1120.0;
    pos.y += sin(u_time * 0.55 + phase) * 24.0;
    col = mix(vec3(0.86, 0.78, 0.62), vec3(0.98, 0.88, 0.68), seed);
    alpha = 0.18 + 0.20 * seed;
  } else if (u_mode < 2.5) {
    // 2: embers — 夜渡江风火星余烬
    pos.y = mod(pos.y + u_time * 48.0 * spd + 650.0, 1300.0) - 650.0;
    pos.x = mod(pos.x - u_time * 54.0 * spd + sin(u_time * 1.8 + phase) * 46.0 + 1120.0, 2240.0) - 1120.0;
    float fl = 0.45 + 0.55 * abs(sin(u_time * 4.6 + phase));
    col = mix(vec3(1.00, 0.42, 0.08), vec3(1.00, 0.86, 0.42), pow(seed, 1.7)) * (0.85 + 0.45 * fl);
    alpha = (0.30 + 0.44 * fl) * (seed > 0.36 ? 1.0 : 0.30);
    szBoost = 1.14;
  } else if (u_mode < 3.5) {
    // 3: cave-fire — 篝火热流旋升余烬
    float rise = mod(pos.y + u_time * (60.0 + seed * 44.0) * spd + 650.0, 1300.0) - 650.0;
    float heightNorm = clamp((rise + 650.0) / 1300.0, 0.0, 1.0);
    float vortex = u_time * 1.55 + heightNorm * 5.0 + phase;
    pos.x = pos.x * (0.45 + heightNorm * 0.65) + sin(vortex) * (42.0 + heightNorm * 92.0);
    pos.y = rise;
    float fl = 0.50 + 0.50 * sin(u_time * 6.2 + phase * 2.0);
    col = mix(vec3(1.00, 0.36, 0.06), vec3(1.00, 0.90, 0.48), pow(seed, 1.5)) * (0.90 + 0.48 * fl);
    alpha = (0.28 + 0.45 * fl) * (1.0 - smoothstep(0.15, 1.0, heightNorm)) * (seed > 0.30 ? 1.0 : 0.32);
    szBoost = 1.22;
  } else if (u_mode < 4.5) {
    // 4: wind-cold — 绝壁寒风冷雾掠镜流丝
    pos.x = mod(pos.x + u_time * (340.0 + seed * 250.0) * spd + 1120.0, 2240.0) - 1120.0;
    pos.y = mod(pos.y - u_time * (72.0 + seed * 44.0) * spd + sin(u_time * 2.1 + phase) * 26.0 + 650.0, 1300.0) - 650.0;
    col = mix(vec3(0.68, 0.76, 0.85), vec3(0.90, 0.95, 0.99), seed);
    alpha = 0.16 + 0.24 * seed;
    streak = 1.0;
    szBoost = 1.42;
  } else {
    // 5: sunrise — 破晓暖金晨雾柔斑
    pos.y = mod(pos.y + u_time * (20.0 + seed * 18.0) * spd + 650.0, 1300.0) - 650.0;
    pos.x += sin(u_time * 0.82 + phase) * 42.0;
    float tw = 0.55 + 0.45 * sin(u_time * 2.6 + phase);
    col = mix(vec3(1.00, 0.78, 0.28), vec3(1.00, 0.96, 0.78), seed) * (0.86 + 0.38 * tw);
    alpha = 0.24 + 0.36 * tw;
    szBoost = 1.32;
  }

  float zD = 920.0 - pos.z;
  float persp = 950.0 / max(140.0, zD);
  float ndcX = (pos.x * persp) / 960.0;
  float ndcY = (pos.y * persp) / 540.0;
  gl_Position = vec4(ndcX, ndcY, 0.0, 1.0);

  float resScale = min(u_res.x / 1920.0, u_res.y / 1080.0);
  float coc = clamp(abs(zD - 920.0) / 520.0, 0.0, 1.0);
  float bokehAmt = tier > 1.5 ? clamp(0.55 + coc * 0.42, 0.0, 0.95) : (tier > 0.5 ? clamp(0.24 + coc * 0.50, 0.0, 0.78) : coc * 0.18);
  v_bokeh = bokehAmt;

  float ptSz = a_posSize.w * persp * szBoost * u_pointScale * resScale * (1.0 + coc * (streak > 0.5 ? 1.15 : 0.68));
  float minPx = max(1.05, 1.52 * resScale);
  float maxPx = (streak > 0.5 ? 18.0 : (tier > 1.5 ? 19.5 : (tier > 0.5 ? 7.8 : 3.2))) * max(0.5, resScale * u_pointScale);
  gl_PointSize = clamp(ptSz, minPx, maxPx);

  v_col = col;
  float tierGain = tier > 1.5 ? 0.44 : (tier > 0.5 ? 0.78 : 1.0);
  v_alpha = clamp(alpha * u_intensity * tierGain * (1.0 - coc * 0.24), 0.0, 1.0);
  v_streak = streak;
}
`;

export const VOLUMETRIC_BOKEH_FRAG = `#version 300 es
precision highp float;

in vec3 v_col;
in float v_alpha;
in float v_bokeh;
in float v_streak;

out vec4 fragColor;

void main() {
  vec2 c = gl_PointCoord - 0.5;
  float mask;
  if (v_streak > 0.5) {
    vec2 rot = vec2(c.x * 0.97 + c.y * 0.24, -c.x * 0.24 + c.y * 0.97);
    float d = length(vec2(rot.x, rot.y * 5.2));
    if (d > 0.5) discard;
    mask = 1.0 - smoothstep(0.06, 0.50, d);
  } else {
    float r = length(c);
    if (r > 0.5) discard;
    // 合焦层呈现饱满抗锯齿针尖星点，散焦层自然舒展为光学镜头 disc + ring 柔环光斑
    float innerEdge = clamp(0.20 - v_bokeh * 0.14, 0.02, 0.24);
    float disc = 1.0 - smoothstep(innerEdge, 0.50, r);
    float ringOff = (r - 0.35) / 0.095;
    float ring = exp(-(ringOff * ringOff)) * v_bokeh * 0.38;
    float bokehShape = clamp(disc + ring, 0.0, 1.0);
    float pinStar = mix(1.0 - smoothstep(0.08, 0.48, r), exp(-r * r * 11.5), 0.52);
    mask = mix(pinStar, bokehShape, clamp(v_bokeh * 1.32, 0.0, 1.0));
  }
  float a = mask * v_alpha;
  if (a < 0.006) discard;
  fragColor = vec4(v_col * a, a);
}
`;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function evalWindowGain(
  sec: number,
  windows: readonly (readonly [number, number])[],
  targetGain: number,
  fadeSec = 0.45
): number {
  let gain = 1;
  for (let i = 0; i < windows.length; i++) {
    const [s, e] = windows[i];
    if (sec >= s - fadeSec && sec <= e + fadeSec) {
      const inF = sec < s ? clamp01((sec - (s - fadeSec)) / fadeSec) : 1;
      const outF = sec > e ? clamp01((e + fadeSec - sec) / fadeSec) : 1;
      const inside = Math.min(inF, outF);
      gain = Math.min(gain, 1 - (1 - targetGain) * inside);
    }
  }
  return gain;
}

function createBokehPrng(seed: number): () => number {
  let s = (seed ^ 0x9e3779b9) >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function compileBokehProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const compile = (type: number, src: string): WebGLShader => {
    const sh = gl.createShader(type);
    if (!sh) throw new Error('Failed to allocate WebGLShader');
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(sh) ?? 'unknown shader error';
      gl.deleteShader(sh);
      throw new Error(`VolumetricBokehCanvas shader compile error: ${info}`);
    }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, VOLUMETRIC_BOKEH_VERT);
  const fs = compile(gl.FRAGMENT_SHADER, VOLUMETRIC_BOKEH_FRAG);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to allocate WebGLProgram');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) ?? 'unknown link error';
    gl.deleteProgram(prog);
    throw new Error(`VolumetricBokehCanvas program link error: ${info}`);
  }
  return prog;
}

const MODE_INDEX_MAP: Record<Exclude<VolumetricBokehMode, 'none'>, number> = {
  museum: 0,
  archival: 1,
  embers: 2,
  'cave-fire': 3,
  'wind-cold': 4,
  sunrise: 5,
};

export const VolumetricBokehCanvas: React.FC<VolumetricBokehCanvasProps> = ({
  mode = 'museum',
  count = 4800,
  intensity = 0.85,
  diagonalBand,
  diagonalSlope = -0.44,
  warmth = 0.25,
  speed = 1.0,
  pointScale = 1.0,
  activeWindow,
  silentWindows = [],
  dimWindows = [],
  seed = 20261021,
  opacity = 1.0,
  style,
  zIndex = 20,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const safeCount = Math.max(0, Math.min(24000, Math.round(count)));
  const bandRatio = clamp01(diagonalBand ?? (mode === 'museum' ? 0.54 : 0.18));

  const bufferData = useMemo(() => {
    const stride = 8;
    const buf = new Float32Array(safeCount * stride);
    const rand = createBokehPrng(seed);

    for (let i = 0; i < safeCount; i++) {
      const o = i * stride;
      const inBand = rand() < bandRatio;
      const rTier = rand();
      // 三档粒径：0 = 75% 锐利微星(1.4~2.9px), 1 = 18% 柔光中星(2.9~6.8px), 2 = 7% 50mm 光学柔环景深斑(8.4~19.0px)
      const tier = rTier < 0.75 ? 0.0 : rTier < 0.93 ? 1.0 : 2.0;

      const y = (rand() - 0.5) * 1300;
      let x: number;
      let z: number;
      if (inBand) {
        const gauss = ((rand() + rand() + rand()) / 3 - 0.5) * (tier > 1.5 ? 1200 : 960);
        x = y * diagonalSlope - 45 + gauss;
        if (x < -1120 || x > 1120) {
          x = (rand() - 0.5) * 2240;
        }
        z = tier > 1.5 ? (rand() < 0.45 ? 240 + rand() * 280 : -520 + rand() * 260) : (rand() - 0.5) * 760;
      } else {
        x = (rand() - 0.5) * 2240;
        z = tier > 1.5 ? (rand() < 0.45 ? 220 + rand() * 300 : -520 + rand() * 280) : (rand() - 0.5) * 1040;
      }

      // 大号散焦圆斑自动避让画面中央主体面庞与主标题中心区，自然装点四周与斜射光带
      if (tier > 1.5 && Math.abs(x) < 340 && Math.abs(y - 20) < 240) {
        x += x >= 0 ? 360 : -360;
      }

      const baseSize =
        tier > 1.5
          ? 8.4 + Math.pow(rand(), 1.35) * 9.8
          : tier > 0.5
            ? 2.9 + Math.pow(rand(), 1.65) * 3.8
            : 1.35 + Math.pow(rand(), 1.80) * 1.55;

      buf[o] = x;
      buf[o + 1] = y;
      buf[o + 2] = z;
      buf[o + 3] = baseSize;
      buf[o + 4] = rand() * Math.PI * 2;
      buf[o + 5] = 0.45 + rand() * 1.12;
      buf[o + 6] = rand();
      buf[o + 7] = tier;
    }
    return buf;
  }, [safeCount, bandRatio, diagonalSlope, seed]);

  const [contextEpoch, setContextEpoch] = useState(0);
  const contextLostRef = useRef(false);
  const contextUnavailableRef = useRef(false);
  const disposingRef = useRef(false);
  const pendingRestoreHandleRef = useRef<number | null>(null);
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const glStateRef = useRef<{
    gl: WebGL2RenderingContext;
    prog: WebGLProgram;
    vao: WebGLVertexArrayObject | null;
    vbo: WebGLBuffer | null;
    uRes: WebGLUniformLocation | null;
    uTime: WebGLUniformLocation | null;
    uMode: WebGLUniformLocation | null;
    uIntensity: WebGLUniformLocation | null;
    uWarmth: WebGLUniformLocation | null;
    uSpeed: WebGLUniformLocation | null;
    uPointScale: WebGLUniformLocation | null;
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

  // 组件生命周期监听与卸载释放（独立 [] 依赖，防止 contextEpoch 递增重建时提前放行 pendingRestore）
  useEffect(() => {
    disposingRef.current = false;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const onLost = (e: Event) => {
      if (disposingRef.current) return;
      e.preventDefault();
      glStateRef.current = null;
      console.warn('VolumetricBokehCanvas: WebGL2 context lost, awaiting restore...');
      triggerContextAwait('VolumetricBokehCanvas waiting for WebGL2 context restore');
    };
    const onRestored = () => {
      if (disposingRef.current) return;
      if (restoreTimerRef.current !== null) {
        clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
      contextLostRef.current = false;
      contextUnavailableRef.current = false;
      glStateRef.current = null;
      setContextEpoch((v) => v + 1);
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    return () => {
      disposingRef.current = true;
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      releasePendingRestore();
      const st = glStateRef.current;
      if (!st) return;
      const { gl } = st;
      try {
        if (!gl.isContextLost()) {
          gl.deleteProgram(st.prog);
          if (st.vao) gl.deleteVertexArray(st.vao);
          if (st.vbo) gl.deleteBuffer(st.vbo);
          if (!canvas.isConnected) {
            const lose = gl.getExtension('WEBGL_lose_context');
            if (lose) lose.loseContext();
          }
        }
      } catch {
        // ignore lost context cleanup errors
      }
      glStateRef.current = null;
    };
  }, []);

  // 按 contextEpoch 重建 WebGL2 程序与缓冲区（恢复期间仅重建资源，完成后交由渲染 effect 调用 gl.finish 再 releasePendingRestore）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || contextLostRef.current) return undefined;

    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      contextUnavailableRef.current = true;
      glStateRef.current = null;
      return undefined;
    }
    if (gl.isContextLost()) {
      contextLostRef.current = true;
      glStateRef.current = null;
      return undefined;
    }
    contextUnavailableRef.current = false;

    const prog = compileBokehProgram(gl);
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, bufferData, gl.STATIC_DRAW);

    const byteStride = 32;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, byteStride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, byteStride, 16);
    gl.bindVertexArray(null);

    glStateRef.current = {
      gl,
      prog,
      vao,
      vbo,
      uRes: gl.getUniformLocation(prog, 'u_res'),
      uTime: gl.getUniformLocation(prog, 'u_time'),
      uMode: gl.getUniformLocation(prog, 'u_mode'),
      uIntensity: gl.getUniformLocation(prog, 'u_intensity'),
      uWarmth: gl.getUniformLocation(prog, 'u_warmth'),
      uSpeed: gl.getUniformLocation(prog, 'u_speed'),
      uPointScale: gl.getUniformLocation(prog, 'u_pointScale'),
    };

    return () => {
      if (glStateRef.current?.prog !== prog) return;
      try {
        if (!gl.isContextLost()) {
          gl.deleteProgram(prog);
          if (vao) gl.deleteVertexArray(vao);
          if (vbo) gl.deleteBuffer(vbo);
        }
      } catch {
        // ignore lost context cleanup errors
      }
      glStateRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextEpoch]);

  useEffect(() => {
    const st = glStateRef.current;
    if (!st || st.gl.isContextLost() || contextLostRef.current) return;
    st.gl.bindBuffer(st.gl.ARRAY_BUFFER, st.vbo);
    st.gl.bufferData(st.gl.ARRAY_BUFFER, bufferData, st.gl.STATIC_DRAW);
  }, [bufferData, contextEpoch]);

  let windowGain = 1.0;
  if (activeWindow) {
    const [a0, a1] = activeWindow;
    if (sec < a0 - 0.5 || sec > a1 + 0.5) {
      windowGain = 0;
    } else {
      const inG = sec < a0 ? clamp01((sec - (a0 - 0.5)) / 0.5) : 1;
      const outG = sec > a1 ? clamp01((a1 + 0.5 - sec) / 0.5) : 1;
      windowGain *= Math.min(inG, outG);
    }
  }
  if (silentWindows.length > 0) {
    windowGain *= evalWindowGain(sec, silentWindows, 0, 0.45);
  }
  if (dimWindows.length > 0) {
    windowGain *= evalWindowGain(sec, dimWindows, 0.32, 0.45);
  }

  const effectiveIntensity =
    mode === 'none' || safeCount === 0 ? 0 : Math.max(0, intensity) * windowGain * clamp01(opacity);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const waitForContextRestore = (reason: string) => {
      triggerContextAwait(reason);
      return undefined;
    };

    const st = glStateRef.current;
    if (!st || st.gl.isContextLost() || contextLostRef.current) {
      if (contextUnavailableRef.current && !contextLostRef.current) {
        try {
          cancelRender(new Error('VolumetricBokehCanvas: WebGL2 context unavailable'));
        } catch {
          // cancelRender throws intentionally after recording failure
        }
        releasePendingRestore();
        return undefined;
      }
      glStateRef.current = null;
      contextLostRef.current = true;
      return waitForContextRestore('VolumetricBokehCanvas waiting for WebGL2 context restore');
    }
    const { gl } = st;

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (effectiveIntensity <= 0.002 || mode === 'none' || safeCount === 0) {
      gl.flush();
      if (pendingRestoreHandleRef.current !== null) {
        gl.finish();
        releasePendingRestore();
      }
      return undefined;
    }

    gl.useProgram(st.prog);
    gl.bindVertexArray(st.vao);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.uniform2f(st.uRes, width, height);
    gl.uniform1f(st.uTime, sec);
    gl.uniform1f(st.uMode, MODE_INDEX_MAP[mode]);
    gl.uniform1f(st.uIntensity, effectiveIntensity);
    gl.uniform1f(st.uWarmth, clamp01(warmth));
    gl.uniform1f(st.uSpeed, speed);
    gl.uniform1f(st.uPointScale, pointScale);

    gl.drawArrays(gl.POINTS, 0, safeCount);
    gl.bindVertexArray(null);
    gl.flush();
    if (gl.isContextLost() || contextLostRef.current) {
      glStateRef.current = null;
      contextLostRef.current = true;
      return waitForContextRestore('VolumetricBokehCanvas lost WebGL2 context mid-frame');
    }
    if (pendingRestoreHandleRef.current !== null) {
      gl.finish();
      releasePendingRestore();
    }
    return undefined;
  }, [width, height, sec, mode, effectiveIntensity, warmth, speed, pointScale, safeCount, bufferData, contextEpoch]);

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', zIndex, ...style }}>
      <canvas
        ref={canvasRef}
        width={width}
        height={height}
        style={{ width: '100%', height: '100%', display: 'block' }}
      />
    </AbsoluteFill>
  );
};
