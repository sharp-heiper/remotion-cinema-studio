import React, { useEffect, useRef, useState } from 'react';
import { AbsoluteFill, cancelRender, continueRender, delayRender, useCurrentFrame, useVideoConfig } from 'remotion';

const VERT_SRC = `#version 300 es
precision highp float;
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// Pass 2A: 高光柔拐点提取 + 宽银幕水平高斯泛光（支持变形镜头拉丝扩展）
const BLOOM_H_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_thresh;
uniform float u_anamorphic;

vec3 brightExtract(vec3 c) {
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float knee = smoothstep(u_thresh - 0.14, u_thresh + 0.24, lum);
  // 真 HDR 模式下超过 1.0 的高亮自动产生更自然的物理能量溢出
  float hdrBoost = 1.0 + max(0.0, lum - 1.0) * 0.85;
  return c * knee * hdrBoost;
}

void main() {
  float w[5] = float[](0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);
  float stretch = 2.65 + u_anamorphic * 6.5;
  vec3 sum = brightExtract(texture(u_tex, v_uv).rgb) * w[0];
  for (int i = 1; i < 5; i++) {
    float off = float(i) * stretch;
    sum += brightExtract(texture(u_tex, v_uv + vec2(u_texel.x * off, 0.0)).rgb) * w[i];
    sum += brightExtract(texture(u_tex, v_uv - vec2(u_texel.x * off, 0.0)).rgb) * w[i];
  }
  fragColor = vec4(sum, 1.0);
}
`;

// Pass 2B: 垂直可分离高斯模糊完成光学 Halation 光晕（变形镜头模式下压低纵向扩散保持横拉光斑）
const BLOOM_V_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_anamorphic;

void main() {
  float w[5] = float[](0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);
  float vStretch = mix(2.15, 0.72, clamp(u_anamorphic, 0.0, 1.0));
  vec3 sum = texture(u_tex, v_uv).rgb * w[0];
  for (int i = 1; i < 5; i++) {
    float off = float(i) * vStretch;
    sum += texture(u_tex, v_uv + vec2(0.0, u_texel.y * off)).rgb * w[i];
    sum += texture(u_tex, v_uv - vec2(0.0, u_texel.y * off)).rgb * w[i];
  }
  fragColor = vec4(sum, 1.0);
}
`;

// Pass 3: 电影光学终合（微色散 + 自定义泛光染色 + ACES 影调映射 + 调色 + 光学暗角 + 确定性胶片细颗粒）
const COMPOSITE_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;
uniform sampler2D u_scene;
uniform sampler2D u_bloom;
uniform vec2 u_res;
uniform float u_time;
uniform float u_bloomStrength;
uniform vec3 u_bloomTint;
uniform float u_caStrength;
uniform int u_toneMap;
uniform float u_exposure;
uniform float u_contrast;
uniform float u_saturation;
uniform float u_warmth;
uniform float u_vignette;
uniform float u_grain;

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

vec3 acesFilmic(vec3 x) {
  return (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
}

void main() {
  vec2 q = v_uv - 0.5;
  float r2 = dot(q, q);
  vec2 caOff = q * r2 * u_caStrength;

  vec3 base;
  if (u_caStrength > 0.0001) {
    base.r = texture(u_scene, v_uv + caOff).r;
    base.g = texture(u_scene, v_uv).g;
    base.b = texture(u_scene, v_uv - caOff).b;
  } else {
    base = texture(u_scene, v_uv).rgb;
  }

  vec3 col = base;
  if (u_bloomStrength > 0.005) {
    vec3 bl = texture(u_bloom, v_uv).rgb;
    col += bl * u_bloomTint * u_bloomStrength;
  }

  // 曝光与冷暖白平衡微调
  col *= u_exposure;
  if (abs(u_warmth) > 0.001) {
    col *= vec3(1.0 + u_warmth * 0.12, 1.0 + u_warmth * 0.02, 1.0 - u_warmth * 0.12);
  }

  // 电影影调映射（0 = 经典高光柔滚降，1 = ACES Filmic 真 HDR 压域，2 = 直通不重复压域）
  if (u_toneMap == 1) {
    col = acesFilmic(max(col, vec3(0.0)));
  } else if (u_toneMap == 0) {
    col = col / (1.0 + max(vec3(0.0), col - 0.85) * 0.48);
  }

  // 饱和度与对比度
  if (abs(u_saturation - 1.0) > 0.001) {
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(luma), col, u_saturation);
  }
  if (abs(u_contrast - 1.0) > 0.001) {
    col = (col - 0.5) * u_contrast + 0.5;
  }

  // 可选光学暗角
  if (u_vignette > 0.001) {
    float vig = clamp(1.0 - r2 * (1.55 * u_vignette), 0.25, 1.0);
    col *= vig;
  }

  // 可选确定性胶片细颗粒（按 15Hz 电影微粒节奏跳动并折回防长片浮点精度衰减）
  if (u_grain > 0.0005) {
    float g = (hash21(v_uv * u_res + mod(floor(u_time * 15.0), 1024.0) * 19.37) - 0.5) * u_grain;
    col += g;
  }

  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

/** 原生支持 float / vec2 / vec3 / vec4 uniform，可直接传入 3D 机位与剧本动态 RGB 色板 */
export type ShaderUniformValue =
  | number
  | readonly [number, number]
  | readonly [number, number, number]
  | readonly [number, number, number, number];

export interface ShaderCanvasProps {
  fragmentShader: string;
  uniforms?: Record<string, ShaderUniformValue>;
  width?: number;
  height?: number;
  opacity?: number;
  timeOffset?: number;
  /** 是否优先启用真 HDR RGBA16F 半浮点 FBO（设备不支持时自动安全回退 RGBA8，默认 true） */
  hdr?: boolean;
  /** 光学泛光强度（微距文字/细节可置 0 关闭后处理，默认 0.36） */
  bloom?: number;
  /** 高光提取亮度阈值（默认 0.54；真 HDR 着色器可设为 0.85~1.1） */
  bloomThreshold?: number;
  /** 泛光染色 RGB（默认微暖胶片光晕 [1.06, 0.99, 0.93]，科幻片可改冷青等匹配全片色板） */
  bloomTint?: readonly [number, number, number];
  /** 宽银幕变形镜头水平拉丝眩光强度（0 = 标准圆形光晕，0.5~1.0 = 变形镜头横拉眩光，默认 0） */
  anamorphic?: number;
  /** 边缘镜头微色散强度（默认 0.0022） */
  chromaticAberration?: number;
  /** 影调映射：'soft-rolloff'（默认兼容原有着色器）| 'aces'（ACES Filmic 真 HDR 电影影调）| 'none'（直通，供已自行压域的着色器使用） */
  toneMap?: 'soft-rolloff' | 'aces' | 'none';
  /** 曝光倍率（默认 1.0） */
  exposure?: number;
  /** 对比度（默认 1.0） */
  contrast?: number;
  /** 饱和度（默认 1.0） */
  saturation?: number;
  /** 冷暖色温倾向（-1 偏冷蓝 ~ +1 偏暖琥珀，默认 0） */
  warmth?: number;
  /** 内置光学暗角强度（0 = 关闭，建议 0.28 ~ 0.55，默认 0 避免与场景自带暗角叠加） */
  vignette?: number;
  /** 内置确定性胶片颗粒强度（0 = 关闭，建议 0.02 ~ 0.038，默认 0） */
  filmGrain?: number;
  /** 渲染质量档位：'final' 全分辨率后处理 | 'preview' 1/4 泛光缓冲加速试渲（默认 'final'） */
  quality?: 'final' | 'preview';
  zIndex?: number;
}

interface FboTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
  isHdr: boolean;
}

interface CachedSceneUniform {
  name: string;
  type: number;
  loc: WebGLUniformLocation;
}

interface CachedBloomHUniforms {
  uTex: WebGLUniformLocation | null;
  uTexel: WebGLUniformLocation | null;
  uThresh: WebGLUniformLocation | null;
  uAnamorphic: WebGLUniformLocation | null;
}

interface CachedBloomVUniforms {
  uTex: WebGLUniformLocation | null;
  uTexel: WebGLUniformLocation | null;
  uAnamorphic: WebGLUniformLocation | null;
}

interface CachedCompositeUniforms {
  uScene: WebGLUniformLocation | null;
  uBloom: WebGLUniformLocation | null;
  uRes: WebGLUniformLocation | null;
  uTime: WebGLUniformLocation | null;
  uBloomStrength: WebGLUniformLocation | null;
  uBloomTint: WebGLUniformLocation | null;
  uCaStrength: WebGLUniformLocation | null;
  uToneMap: WebGLUniformLocation | null;
  uExposure: WebGLUniformLocation | null;
  uContrast: WebGLUniformLocation | null;
  uSaturation: WebGLUniformLocation | null;
  uWarmth: WebGLUniformLocation | null;
  uVignette: WebGLUniformLocation | null;
  uGrain: WebGLUniformLocation | null;
}

function createFbo(gl: WebGL2RenderingContext, w: number, h: number, tryHdr: boolean): FboTarget {
  gl.activeTexture(gl.TEXTURE0);
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);

  let isHdr = false;
  if (tryHdr) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
      isHdr = true;
    }
  }
  if (!isHdr) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, tex, w, h, isHdr };
}

function createZeroTexture(gl: WebGL2RenderingContext): WebGLTexture {
  gl.activeTexture(gl.TEXTURE0);
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA8,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array([0, 0, 0, 255])
  );
  return tex;
}

function introspectSceneUniforms(
  gl: WebGL2RenderingContext,
  prog: WebGLProgram
): {
  uRes: WebGLUniformLocation | null;
  uTime: WebGLUniformLocation | null;
  uSkipGrade: WebGLUniformLocation | null;
  custom: CachedSceneUniform[];
} {
  const builtinNames = new Set(['u_res', 'u_time', 'u_skipFilmGrade']);
  const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number;
  const custom: CachedSceneUniform[] = [];
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(prog, i);
    if (!info) continue;
    const baseName = info.name.replace(/\[0\]$/, '');
    if (builtinNames.has(baseName)) continue;
    const loc = gl.getUniformLocation(prog, baseName);
    if (loc) {
      custom.push({ name: baseName, type: info.type, loc });
    }
  }
  return {
    uRes: gl.getUniformLocation(prog, 'u_res'),
    uTime: gl.getUniformLocation(prog, 'u_time'),
    uSkipGrade: gl.getUniformLocation(prog, 'u_skipFilmGrade'),
    custom,
  };
}

function applyOrZeroCustomUniform(
  gl: WebGL2RenderingContext,
  entry: CachedSceneUniform,
  raw: ShaderUniformValue | undefined
): void {
  const { type, loc } = entry;
  if (type === gl.FLOAT) {
    const v = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
    gl.uniform1f(loc, v);
  } else if (type === gl.INT || type === gl.BOOL || type === gl.SAMPLER_2D) {
    const v = typeof raw === 'number' && Number.isFinite(raw) ? Math.trunc(raw) : 0;
    gl.uniform1i(loc, v);
  } else if (type === gl.FLOAT_VEC2) {
    if (Array.isArray(raw) && raw.length >= 2 && Number.isFinite(raw[0]) && Number.isFinite(raw[1])) {
      gl.uniform2f(loc, raw[0], raw[1]);
    } else {
      gl.uniform2f(loc, 0, 0);
    }
  } else if (type === gl.FLOAT_VEC3) {
    if (
      Array.isArray(raw) &&
      raw.length >= 3 &&
      Number.isFinite(raw[0]) &&
      Number.isFinite(raw[1]) &&
      Number.isFinite(raw[2])
    ) {
      gl.uniform3f(loc, raw[0], raw[1], raw[2]);
    } else {
      gl.uniform3f(loc, 0, 0, 0);
    }
  } else if (type === gl.FLOAT_VEC4) {
    if (
      Array.isArray(raw) &&
      raw.length >= 4 &&
      Number.isFinite(raw[0]) &&
      Number.isFinite(raw[1]) &&
      Number.isFinite(raw[2]) &&
      Number.isFinite(raw[3])
    ) {
      gl.uniform4f(loc, raw[0], raw[1], raw[2], raw[3]);
    } else {
      gl.uniform4f(loc, 0, 0, 0, 0);
    }
  }
}

function compileProgram(gl: WebGL2RenderingContext, fragSrc: string): WebGLProgram {
  const compile = (type: number, source: string) => {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`WebGL2 Shader Compile Error:\n${log}`);
    }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
  let fs: WebGLShader;
  try {
    fs = compile(gl.FRAGMENT_SHADER, fragSrc);
  } catch (err) {
    gl.deleteShader(vs);
    throw err;
  }
  const program = gl.createProgram()!;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const linkLog = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`WebGL2 Program Link Error:\n${linkLog}`);
  }
  return program;
}

/**
 * 通用真 HDR 4-Pass 电影光学 WebGL2 画布组件（纯码影业 v3.15 标准引擎）：
 * - 编译期 ACTIVE_UNIFORMS 反射缓存，每帧对缺省/非有限值自定义 uniform 自动归零，确保乱序/顺序/独立抽帧 100% 像素幂等；
 * - 按 usePost / useBloom 懒分配离屏 FBO 与后处理着色器（直绘单 Pass 零 FBO 开销）；
 * - 原生支持 float / vec2 / vec3 / vec4 Uniform（无缝对接 CinemaCameraRig 视差与剧本色板）。
 */
export const ShaderCanvas: React.FC<ShaderCanvasProps> = ({
  fragmentShader,
  uniforms = {},
  width,
  height,
  opacity = 1,
  timeOffset = 0,
  hdr = true,
  bloom = 0.36,
  bloomThreshold = 0.54,
  bloomTint = [1.06, 0.99, 0.93],
  anamorphic = 0,
  chromaticAberration = 0.0022,
  toneMap,
  exposure = 1,
  contrast = 1,
  saturation = 1,
  warmth = 0,
  vignette = 0,
  filmGrain = 0,
  quality = 'final',
  zIndex,
}) => {
  const frame = useCurrentFrame();
  const { fps, width: compW, height: compH } = useVideoConfig();
  const renderW = width ?? compW;
  const renderH = height ?? compH;
  const sec = frame / fps - timeOffset;
  const resolvedToneMap: 'soft-rolloff' | 'aces' | 'none' =
    toneMap ?? (fragmentShader.includes('u_skipFilmGrade') ? 'aces' : 'soft-rolloff');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [contextEpoch, setContextEpoch] = useState(0);
  const contextLostRef = useRef(false);
  const disposingRef = useRef(false);
  const pendingRestoreHandleRef = useRef<number | null>(null);
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const glStateRef = useRef<{
    gl: WebGL2RenderingContext;
    sceneProg: WebGLProgram;
    sceneUniforms: ReturnType<typeof introspectSceneUniforms>;
    bloomHProg: WebGLProgram | null;
    bloomHUniforms: CachedBloomHUniforms | null;
    bloomVProg: WebGLProgram | null;
    bloomVUniforms: CachedBloomVUniforms | null;
    compProg: WebGLProgram | null;
    compUniforms: CachedCompositeUniforms | null;
    vao: WebGLVertexArrayObject | null;
    vbo: WebGLBuffer | null;
    sceneFbo: FboTarget | null;
    bloomFboA: FboTarget | null;
    bloomFboB: FboTarget | null;
    zeroTex: WebGLTexture | null;
    src: string;
    w: number;
    h: number;
    bloomDownscale: number;
    hdrPref: boolean;
    canHdr: boolean;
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
    if (!canvas) return undefined;
    const onLost = (e: Event) => {
      if (disposingRef.current) return;
      e.preventDefault();
      glStateRef.current = null;
      console.warn('ShaderCanvas: WebGL2 context lost, awaiting restore...');
      triggerContextAwait('ShaderCanvas waiting for WebGL2 context restore');
    };
    const onRestored = () => {
      if (disposingRef.current) return;
      if (restoreTimerRef.current !== null) {
        clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
      contextLostRef.current = false;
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
          gl.deleteProgram(st.sceneProg);
          if (st.bloomHProg) gl.deleteProgram(st.bloomHProg);
          if (st.bloomVProg) gl.deleteProgram(st.bloomVProg);
          if (st.compProg) gl.deleteProgram(st.compProg);
          if (st.vao) gl.deleteVertexArray(st.vao);
          if (st.vbo) gl.deleteBuffer(st.vbo);
          [st.sceneFbo, st.bloomFboA, st.bloomFboB].forEach((t) => {
            if (!t) return;
            gl.deleteFramebuffer(t.fbo);
            gl.deleteTexture(t.tex);
          });
          if (st.zeroTex) gl.deleteTexture(st.zeroTex);
          if (!canvas.isConnected) {
            gl.getExtension('WEBGL_lose_context')?.loseContext();
          }
        }
      } catch {
        // Ignore cleanup errors when context is already lost
      }
      glStateRef.current = null;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    // 必须在上下文重建完成并真正重绘（且 gl.finish）之后再 continueRender，严禁先放行截帧导致白屏/黑帧
    const waitForContextRestore = (reason: string) => {
      triggerContextAwait(reason);
      return undefined;
    };

    const useBloom = bloom > 0.005;
    const usePost =
      useBloom ||
      chromaticAberration > 0.0001 ||
      resolvedToneMap === 'aces' ||
      vignette > 0.001 ||
      filmGrain > 0.0005 ||
      Math.abs(exposure - 1) > 0.001 ||
      Math.abs(contrast - 1) > 0.001 ||
      Math.abs(saturation - 1) > 0.001 ||
      Math.abs(warmth) > 0.001;
    const bloomDownscale = quality === 'preview' ? 4 : 2;

    let state = glStateRef.current;
    if (state && (state.gl.isContextLost() || contextLostRef.current)) {
      glStateRef.current = null;
      state = null;
    }
    if (!state) {
      const gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
      if (!gl || gl.isContextLost() || contextLostRef.current) {
        return waitForContextRestore('ShaderCanvas waiting for WebGL2 context restore');
      }
      const canHdr =
        hdr &&
        Boolean(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
      const sceneProg = compileProgram(gl, fragmentShader);
      const sceneUniforms = introspectSceneUniforms(gl, sceneProg);
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW
      );
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      state = {
        gl,
        sceneProg,
        sceneUniforms,
        bloomHProg: null,
        bloomHUniforms: null,
        bloomVProg: null,
        bloomVUniforms: null,
        compProg: null,
        compUniforms: null,
        vao,
        vbo,
        sceneFbo: null,
        bloomFboA: null,
        bloomFboB: null,
        zeroTex: null,
        src: fragmentShader,
        w: renderW,
        h: renderH,
        bloomDownscale,
        hdrPref: hdr,
        canHdr,
      };
      glStateRef.current = state;
    } else {
      const { gl } = state;
      if (state.src !== fragmentShader) {
        const nextSceneProg = compileProgram(gl, fragmentShader);
        const nextSceneUniforms = introspectSceneUniforms(gl, nextSceneProg);
        gl.deleteProgram(state.sceneProg);
        state.sceneProg = nextSceneProg;
        state.sceneUniforms = nextSceneUniforms;
        state.src = fragmentShader;
      }
      if (state.w !== renderW || state.h !== renderH || state.hdrPref !== hdr) {
        state.canHdr =
          hdr &&
          Boolean(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
        [state.sceneFbo, state.bloomFboA, state.bloomFboB].forEach((t) => {
          if (!t) return;
          gl.deleteFramebuffer(t.fbo);
          gl.deleteTexture(t.tex);
        });
        state.sceneFbo = null;
        state.bloomFboA = null;
        state.bloomFboB = null;
        state.w = renderW;
        state.h = renderH;
        state.hdrPref = hdr;
        state.bloomDownscale = bloomDownscale;
      } else if (state.bloomDownscale !== bloomDownscale) {
        [state.bloomFboA, state.bloomFboB].forEach((t) => {
          if (!t) return;
          gl.deleteFramebuffer(t.fbo);
          gl.deleteTexture(t.tex);
        });
        state.bloomFboA = null;
        state.bloomFboB = null;
        state.bloomDownscale = bloomDownscale;
      }
    }

    const { gl } = state;

    // 按需懒初始化后处理与泛光资源（直绘单 Pass 零 FBO 分配）
    if (usePost) {
      if (!state.compProg) {
        const cp = compileProgram(gl, COMPOSITE_FRAG);
        state.compProg = cp;
        state.compUniforms = {
          uScene: gl.getUniformLocation(cp, 'u_scene'),
          uBloom: gl.getUniformLocation(cp, 'u_bloom'),
          uRes: gl.getUniformLocation(cp, 'u_res'),
          uTime: gl.getUniformLocation(cp, 'u_time'),
          uBloomStrength: gl.getUniformLocation(cp, 'u_bloomStrength'),
          uBloomTint: gl.getUniformLocation(cp, 'u_bloomTint'),
          uCaStrength: gl.getUniformLocation(cp, 'u_caStrength'),
          uToneMap: gl.getUniformLocation(cp, 'u_toneMap'),
          uExposure: gl.getUniformLocation(cp, 'u_exposure'),
          uContrast: gl.getUniformLocation(cp, 'u_contrast'),
          uSaturation: gl.getUniformLocation(cp, 'u_saturation'),
          uWarmth: gl.getUniformLocation(cp, 'u_warmth'),
          uVignette: gl.getUniformLocation(cp, 'u_vignette'),
          uGrain: gl.getUniformLocation(cp, 'u_grain'),
        };
      }
      if (!state.sceneFbo) {
        state.sceneFbo = createFbo(gl, renderW, renderH, state.canHdr);
      }
      if (useBloom) {
        if (!state.bloomHProg) {
          const bhp = compileProgram(gl, BLOOM_H_FRAG);
          state.bloomHProg = bhp;
          state.bloomHUniforms = {
            uTex: gl.getUniformLocation(bhp, 'u_tex'),
            uTexel: gl.getUniformLocation(bhp, 'u_texel'),
            uThresh: gl.getUniformLocation(bhp, 'u_thresh'),
            uAnamorphic: gl.getUniformLocation(bhp, 'u_anamorphic'),
          };
        }
        if (!state.bloomVProg) {
          const bvp = compileProgram(gl, BLOOM_V_FRAG);
          state.bloomVProg = bvp;
          state.bloomVUniforms = {
            uTex: gl.getUniformLocation(bvp, 'u_tex'),
            uTexel: gl.getUniformLocation(bvp, 'u_texel'),
            uAnamorphic: gl.getUniformLocation(bvp, 'u_anamorphic'),
          };
        }
        if (!state.bloomFboA || !state.bloomFboB) {
          const bw = Math.max(2, Math.floor(renderW / bloomDownscale));
          const bh = Math.max(2, Math.floor(renderH / bloomDownscale));
          state.bloomFboA = createFbo(gl, bw, bh, state.canHdr);
          state.bloomFboB = createFbo(gl, bw, bh, state.canHdr);
        }
      } else if (!state.zeroTex) {
        state.zeroTex = createZeroTexture(gl);
      }
    }

    gl.bindVertexArray(state.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    gl.bindFramebuffer(gl.FRAMEBUFFER, usePost && state.sceneFbo ? state.sceneFbo.fbo : null);
    gl.viewport(0, 0, renderW, renderH);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(state.sceneProg);

    const { uRes, uTime, uSkipGrade, custom } = state.sceneUniforms;
    if (uRes) gl.uniform2f(uRes, renderW, renderH);
    if (uTime) gl.uniform1f(uTime, sec);
    if (uSkipGrade) gl.uniform1i(uSkipGrade, usePost && resolvedToneMap !== 'none' ? 1 : 0);

    for (let i = 0; i < custom.length; i++) {
      const entry = custom[i];
      const raw = Object.prototype.hasOwnProperty.call(uniforms, entry.name)
        ? uniforms[entry.name]
        : undefined;
      applyOrZeroCustomUniform(gl, entry, raw);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    if (!usePost || !state.sceneFbo || !state.compProg || !state.compUniforms) {
      gl.flush();
      if (gl.isContextLost() || contextLostRef.current) {
        glStateRef.current = null;
        contextLostRef.current = true;
        return waitForContextRestore('ShaderCanvas lost WebGL2 context mid-frame');
      }
      if (pendingRestoreHandleRef.current !== null) {
        gl.finish();
        releasePendingRestore();
      }
      return undefined;
    }

    if (useBloom && state.bloomFboA && state.bloomFboB && state.bloomHProg && state.bloomHUniforms && state.bloomVProg && state.bloomVUniforms) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, state.bloomFboA.fbo);
      gl.viewport(0, 0, state.bloomFboA.w, state.bloomFboA.h);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(state.bloomHProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, state.sceneFbo.tex);
      if (state.bloomHUniforms.uTex) gl.uniform1i(state.bloomHUniforms.uTex, 0);
      if (state.bloomHUniforms.uTexel) {
        gl.uniform2f(state.bloomHUniforms.uTexel, 1.0 / state.bloomFboA.w, 1.0 / state.bloomFboA.h);
      }
      if (state.bloomHUniforms.uThresh) gl.uniform1f(state.bloomHUniforms.uThresh, bloomThreshold);
      if (state.bloomHUniforms.uAnamorphic) gl.uniform1f(state.bloomHUniforms.uAnamorphic, anamorphic);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.bindFramebuffer(gl.FRAMEBUFFER, state.bloomFboB.fbo);
      gl.viewport(0, 0, state.bloomFboB.w, state.bloomFboB.h);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(state.bloomVProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, state.bloomFboA.tex);
      if (state.bloomVUniforms.uTex) gl.uniform1i(state.bloomVUniforms.uTex, 0);
      if (state.bloomVUniforms.uTexel) {
        gl.uniform2f(state.bloomVUniforms.uTexel, 1.0 / state.bloomFboB.w, 1.0 / state.bloomFboB.h);
      }
      if (state.bloomVUniforms.uAnamorphic) gl.uniform1f(state.bloomVUniforms.uAnamorphic, anamorphic);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, renderW, renderH);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(state.compProg);
    const cu = state.compUniforms;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, state.sceneFbo.tex);
    if (cu.uScene) gl.uniform1i(cu.uScene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(
      gl.TEXTURE_2D,
      useBloom && state.bloomFboB ? state.bloomFboB.tex : state.zeroTex
    );
    if (cu.uBloom) gl.uniform1i(cu.uBloom, 1);
    if (cu.uRes) gl.uniform2f(cu.uRes, renderW, renderH);
    if (cu.uTime) gl.uniform1f(cu.uTime, sec);
    if (cu.uBloomStrength) gl.uniform1f(cu.uBloomStrength, useBloom ? bloom : 0);
    if (cu.uBloomTint) gl.uniform3f(cu.uBloomTint, bloomTint[0], bloomTint[1], bloomTint[2]);
    if (cu.uCaStrength) gl.uniform1f(cu.uCaStrength, chromaticAberration);
    if (cu.uToneMap) gl.uniform1i(cu.uToneMap, resolvedToneMap === 'aces' ? 1 : resolvedToneMap === 'none' ? 2 : 0);
    if (cu.uExposure) gl.uniform1f(cu.uExposure, exposure);
    if (cu.uContrast) gl.uniform1f(cu.uContrast, contrast);
    if (cu.uSaturation) gl.uniform1f(cu.uSaturation, saturation);
    if (cu.uWarmth) gl.uniform1f(cu.uWarmth, warmth);
    if (cu.uVignette) gl.uniform1f(cu.uVignette, vignette);
    if (cu.uGrain) gl.uniform1f(cu.uGrain, filmGrain);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.activeTexture(gl.TEXTURE0);
    gl.flush();
    if (gl.isContextLost() || contextLostRef.current) {
      glStateRef.current = null;
      contextLostRef.current = true;
      return waitForContextRestore('ShaderCanvas lost WebGL2 context mid-frame');
    }
    if (pendingRestoreHandleRef.current !== null) {
      gl.finish();
      releasePendingRestore();
    }
    return undefined;
  }, [
    fragmentShader,
    sec,
    renderW,
    renderH,
    uniforms,
    hdr,
    bloom,
    bloomThreshold,
    bloomTint,
    anamorphic,
    chromaticAberration,
    resolvedToneMap,
    exposure,
    contrast,
    saturation,
    warmth,
    vignette,
    filmGrain,
    quality,
    contextEpoch,
  ]);

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', opacity, zIndex }}>
      <canvas ref={canvasRef} width={renderW} height={renderH} style={{ width: '100%', height: '100%', display: 'block' }} />
    </AbsoluteFill>
  );
};
