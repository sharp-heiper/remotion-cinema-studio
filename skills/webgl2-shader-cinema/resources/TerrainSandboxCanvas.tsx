import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AbsoluteFill, cancelRender, continueRender, delayRender, useCurrentFrame, useVideoConfig } from 'remotion';

export type TerrainVec3 = readonly [number, number, number];

export interface TerrainCameraInput {
  pos: TerrainVec3;
  target: TerrainVec3;
  /** 可选参考上方向（传入 CinemaCameraRig.evaluateCameraRig().up 时跨天顶运镜 100% 连续不翻转） */
  up?: TerrainVec3;
  fov?: number;
  roll?: number;
  upPreRolled?: boolean;
  /** 可选物理对焦距离（>0 时标牌与地形纹理随离焦程度平滑虚化，与 ParticleSculptureCanvas 保持一致） */
  focusDistance?: number;
  /** 可选标牌与地形景深虚化系数（默认 0.65） */
  aperture?: number;
  /** 可选光学散焦覆盖（0..1，直接承接 CinemaCameraRig.evaluateCameraRig 的 defocus 输出） */
  defocus?: number;
}

export interface TerrainPointLight {
  pos: TerrainVec3;
  color?: TerrainVec3;
  intensity?: number;
  radius?: number;
}

/** 参数化高程峰（既可表示地理山峰/台地，也可表示商业/科技 3D 数据热力峰），最多支持 8 个 */
export interface TerrainPeak {
  /** X 平面坐标（建议 -1.6 ~ +1.6） */
  x: number;
  /** Z 平面坐标（建议 -1.2 ~ +1.2） */
  z: number;
  /** 峰值高度（建议 0.15 ~ 1.25） */
  height: number;
  /** X 方向衰减半径（默认 0.72） */
  radiusX?: number;
  /** Z 方向衰减半径（默认 0.72） */
  radiusZ?: number;
  /** 脊线峭壁肌理强度（0 = 顺滑数据曲面，0.12~0.25 = 山脊峭壁感，默认 0.08） */
  crag?: number;
}

/** 参数化 3D 贴地动态演进路线（二次贝塞尔曲线），最多支持 4 条 */
export interface TerrainRoute {
  from: readonly [number, number];
  control: readonly [number, number];
  to: readonly [number, number];
  /** 当前演进进度 0..1 */
  progress: number;
  /** 归一化 RGB 颜色（默认取当前主题高亮色） */
  color?: TerrainVec3;
  /** 线宽（世界坐标单位，默认 0.032） */
  width?: number;
}

/** TS/GLSL 同源亚像素贴地 3D 标牌 */
export interface TerrainPin {
  x: number;
  z: number;
  label: string;
  sublabel?: string;
  /** 标牌强调色（CSS 色值，默认随主题） */
  color?: string;
  /** 垂直引线高度（世界单位，默认 0.32） */
  stemHeight?: number;
  /** 标牌淡入起始秒数（默认 0） */
  appearSec?: number;
  /** 是否忽略前景山脊遮挡始终全亮可见（默认 false，被地形遮挡时自动柔化隐退） */
  alwaysVisible?: boolean;
}

export type TerrainThemePreset = 'tactical-slate' | 'ivory-topo' | 'cyber-neon' | 'earth-ochre';

export interface TerrainPalette {
  skyTop: TerrainVec3;
  skyHorizon: TerrainVec3;
  groundLow: TerrainVec3;
  groundHigh: TerrainVec3;
  contourColor: TerrainVec3;
  gridColor: TerrainVec3;
  routeDefault: TerrainVec3;
  pinText: string;
  pinSubText: string;
  pinAccent: string;
  pinBackdrop: string;
  isLight: boolean;
}

const TERRAIN_THEMES: Record<TerrainThemePreset, TerrainPalette> = {
  'tactical-slate': {
    skyTop: [0.012, 0.022, 0.04],
    skyHorizon: [0.055, 0.095, 0.145],
    groundLow: [0.04, 0.072, 0.105],
    groundHigh: [0.16, 0.25, 0.34],
    contourColor: [0.36, 0.68, 0.88],
    gridColor: [0.18, 0.36, 0.52],
    routeDefault: [0.96, 0.68, 0.28],
    pinText: 'rgba(244, 248, 255, 0.96)',
    pinSubText: 'rgba(176, 206, 232, 0.82)',
    pinAccent: '#F4B858',
    pinBackdrop: 'rgba(8, 16, 28, 0.72)',
    isLight: false,
  },
  'ivory-topo': {
    skyTop: [0.95, 0.935, 0.905],
    skyHorizon: [0.91, 0.885, 0.84],
    groundLow: [0.89, 0.86, 0.805],
    groundHigh: [0.76, 0.71, 0.635],
    contourColor: [0.38, 0.33, 0.26],
    gridColor: [0.58, 0.53, 0.46],
    routeDefault: [0.76, 0.26, 0.18],
    pinText: 'rgba(28, 30, 36, 0.95)',
    pinSubText: 'rgba(84, 78, 70, 0.82)',
    pinAccent: '#B8422E',
    pinBackdrop: 'rgba(248, 244, 236, 0.84)',
    isLight: true,
  },
  'cyber-neon': {
    skyTop: [0.015, 0.014, 0.045],
    skyHorizon: [0.06, 0.045, 0.14],
    groundLow: [0.045, 0.04, 0.11],
    groundHigh: [0.13, 0.22, 0.38],
    contourColor: [0.22, 0.88, 1.0],
    gridColor: [0.46, 0.26, 0.88],
    routeDefault: [1.0, 0.34, 0.68],
    pinText: 'rgba(238, 252, 255, 0.96)',
    pinSubText: 'rgba(154, 218, 242, 0.82)',
    pinAccent: '#48E2FF',
    pinBackdrop: 'rgba(10, 12, 30, 0.76)',
    isLight: false,
  },
  'earth-ochre': {
    skyTop: [0.06, 0.052, 0.044],
    skyHorizon: [0.16, 0.125, 0.09],
    groundLow: [0.11, 0.088, 0.066],
    groundHigh: [0.38, 0.28, 0.18],
    contourColor: [0.82, 0.66, 0.44],
    gridColor: [0.42, 0.32, 0.22],
    routeDefault: [0.95, 0.46, 0.24],
    pinText: 'rgba(252, 246, 234, 0.96)',
    pinSubText: 'rgba(222, 198, 166, 0.82)',
    pinAccent: '#E6A65C',
    pinBackdrop: 'rgba(24, 18, 12, 0.74)',
    isLight: false,
  },
};

export interface TerrainSandboxCanvasProps {
  /** 高程峰数组（地理山体或 3D 数据热力峰，最多 8 个） */
  peaks: readonly TerrainPeak[];
  /** 可选贴地动态演进路径（共用 16 段预算，每个多边形轮廓至少占 3 段） */
  routes?: readonly TerrainRoute[];
  /** 可选 3D 亚像素同步标牌 */
  pins?: readonly TerrainPin[];
  /** 3D 机位（可直接传入 CinemaCameraRig.evaluateCameraRig 的返回值） */
  camera?: TerrainCameraInput;
  /** 配色主题（支持深色战术/赛博与亮底纸感等高线，默认 'tactical-slate'） */
  theme?: TerrainThemePreset;
  /** 自定义色板覆写 */
  palette?: Partial<TerrainPalette>;
  /** 等高线密度（默认 16，置 0 关闭等高线） */
  contourDensity?: number;
  /** 网格线强度（0~1，默认 0.28） */
  gridStrength?: number;
  /** 宏观地形自然起伏振幅（0 = 纯数学数据曲面，0.06 = 自然地形，默认 0.04） */
  undulation?: number;
  /** 可选跨层 3D 点光源（如光点人物提灯真实照亮脚下山坡与路线） */
  pointLight?: TerrainPointLight;
  fontFamily?: string;
  opacity?: number;
  width?: number;
  height?: number;
  zIndex?: number;
}

const MAX_PEAKS = 8;
const MAX_ROUTES = 16;

export const MAX_TERRAIN_PEAKS = MAX_PEAKS;
export const MAX_TERRAIN_ROUTES = MAX_ROUTES;

function fract(x: number): number {
  return x - Math.floor(x);
}

function hash21TS(px: number, py: number): number {
  let x = fract(px * 234.34);
  let y = fract(py * 435.345);
  const d = x * (x + 34.23) + y * (y + 34.23);
  x += d;
  y += d;
  return fract(x * y);
}

function noise2TS(px: number, py: number): number {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash21TS(ix, iy);
  const b = hash21TS(ix + 1, iy);
  const c = hash21TS(ix, iy + 1);
  const d = hash21TS(ix + 1, iy + 1);
  return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
}

/** 与 GLSL terrainH 完全同源（含 crag 峭壁脊线项）的 CPU 端高程计算，确保 3D 标牌针脚精确死锁地形表面 */
export function evaluateTerrainHeight(
  x: number,
  z: number,
  peaks: readonly TerrainPeak[],
  undulation: number
): number {
  let h = 0.06;
  const n = Math.min(MAX_PEAKS, peaks.length);
  for (let i = 0; i < n; i++) {
    const pk = peaks[i];
    const rx = Math.max(0.08, pk.radiusX ?? 0.72);
    const rz = Math.max(0.08, pk.radiusZ ?? 0.72);
    const crag = pk.crag ?? 0.08;
    const dx = (x - pk.x) / rx;
    const dz = (z - pk.z) / rz;
    const base = Math.exp(-(dx * dx + dz * dz));
    const spine = crag > 0.001 ? (1 - Math.abs(noise2TS(x * 3.4 + i * 1.7, z * 3.4 + 2.3) * 2 - 1)) * crag * base : 0;
    h += base * pk.height + spine;
  }
  if (undulation > 0.0001) {
    h += undulation * (Math.sin(x * 2.1 + 0.4) * Math.cos(z * 1.9 - 0.3) + 0.55 * Math.sin(x * 4.1 - z * 3.5));
  }
  return Math.max(0.02, h);
}

const VERT_SRC = `#version 300 es
precision highp float;
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
#define ZERO (min(int(u_time), 0))
#define MAX_PEAKS 8
#define MAX_ROUTES 16

in vec2 v_uv;
out vec4 fragColor;

uniform vec2 u_res;
uniform float u_time;
uniform vec3 u_camPos;
uniform vec3 u_camTarget;
uniform vec3 u_camUp;
uniform int u_camUpPreRolled;
uniform float u_fov;
uniform float u_roll;

uniform int u_peakCount;
uniform vec4 u_peakPosH[MAX_PEAKS];   // x, z, height, crag
uniform vec4 u_peakRad[MAX_PEAKS];    // rx, rz, 0, 0

uniform int u_routeCount;
uniform vec4 u_routeAB[MAX_ROUTES];   // ax, az, bx, bz
uniform vec4 u_routeCPW[MAX_ROUTES];  // cx, cz, progress, width
uniform vec3 u_routeCol[MAX_ROUTES];

uniform float u_undul;
uniform float u_contourDensity;
uniform float u_gridStrength;
uniform int u_isLight;

uniform vec3 u_skyTop;
uniform vec3 u_skyHorizon;
uniform vec3 u_groundLow;
uniform vec3 u_groundHigh;
uniform vec3 u_contourCol;
uniform vec3 u_gridCol;
uniform vec3 u_lightPos;
uniform vec3 u_lightCol;
uniform float u_lightInt;
uniform float u_lightRad;
uniform float u_focusDist;
uniform float u_aperture;
uniform float u_defocus;

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

// 轻量解析高程场（供 Raymarch 主循环内部调用，绝对避免循环内多倍频噪声导致 ANGLE 超时）
float terrainH(vec2 p) {
  float h = 0.06;
  for (int i = 0; i < MAX_PEAKS; i++) {
    if (i >= u_peakCount) break;
    vec4 pk = u_peakPosH[i];
    vec2 rad = max(vec2(0.08), u_peakRad[i].xy);
    vec2 d = (p - pk.xy) / rad;
    float base = exp(-dot(d, d));
    float spine = pk.w > 0.001 ? (1.0 - abs(noise2(p * 3.4 + vec2(float(i) * 1.7, 2.3)) * 2.0 - 1.0)) * pk.w * base : 0.0;
    h += base * pk.z + spine;
  }
  if (u_undul > 0.0001) {
    h += u_undul * (sin(p.x * 2.1 + 0.4) * cos(p.y * 1.9 - 0.3) + 0.55 * sin(p.x * 4.1 - p.y * 3.5));
  }
  return max(0.02, h);
}

float distToQuadBezier(vec2 p, vec2 a, vec2 b, vec2 c, float prog) {
  if (prog <= 0.005) return 99.0;
  float minD = 99.0;
  vec2 prev = a;
  for (int i = 1; i <= 16; i++) {
    float t = (float(i) / 16.0) * prog;
    float u = 1.0 - t;
    vec2 cur = u * u * a + 2.0 * u * t * b + t * t * c;
    vec2 pa = p - prev;
    vec2 ba = cur - prev;
    float h = clamp(dot(pa, ba) / max(1e-5, dot(ba, ba)), 0.0, 1.0);
    minD = min(minD, length(pa - ba * h));
    prev = cur;
  }
  return minD;
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / max(1.0, 0.5 * u_res.y);

  // 标准右手系 3D 摄影机（与 TS 端 projectWorldToScreen、ParticleSculptureCanvas 及 CinemaCameraRig 100% 同源）
  vec3 ro = u_camPos;
  vec3 diffCam = u_camTarget - ro;
  vec3 fwd = length(diffCam) > 1e-6 ? normalize(diffCam) : vec3(0.0, 0.0, -1.0);
  vec3 right0 = vec3(1.0, 0.0, 0.0);
  vec3 up0 = vec3(0.0, 1.0, 0.0);
  bool usedHint = false;
  if (dot(u_camUp, u_camUp) > 1e-6) {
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
  float effRoll = (usedHint && u_camUpPreRolled == 1) ? 0.0 : u_roll;
  float cr = cos(effRoll);
  float sr = sin(effRoll);
  vec3 right = right0 * cr + up0 * sr;
  vec3 up = -right0 * sr + up0 * cr;
  vec3 rd = normalize(fwd * u_fov + right * p.x + up * p.y);

  vec3 skyCol = mix(u_skyHorizon, u_skyTop, smoothstep(-0.08, 0.62, rd.y));
  vec3 col = skyCol;

  float t = 0.45;
  bool hit = false;
  for (int i = ZERO; i < 64; i++) {
    vec3 pos = ro + rd * t;
    if (pos.y > 2.6 && rd.y > 0.0) break;
    float h = terrainH(pos.xz);
    float diff = pos.y - h;
    if (diff < 0.0) {
      float tLo = t - max(0.032, t * 0.035);
      float tHi = t;
      for (int r = 0; r < 5; r++) {
        float tm = 0.5 * (tLo + tHi);
        vec3 pm = ro + rd * tm;
        if (pm.y - terrainH(pm.xz) < 0.0) tHi = tm; else tLo = tm;
      }
      t = 0.5 * (tLo + tHi);
      hit = true;
      break;
    }
    t += clamp(diff * 0.56, 0.032, 0.24);
    if (t > 14.0) break;
  }

  if (hit) {
    vec3 pos = ro + rd * t;
    float h = terrainH(pos.xz);
    float eps = 0.018;
    vec3 nrm = normalize(vec3(
      terrainH(pos.xz - vec2(eps, 0.0)) - terrainH(pos.xz + vec2(eps, 0.0)),
      2.0 * eps,
      terrainH(pos.xz - vec2(0.0, eps)) - terrainH(pos.xz + vec2(0.0, eps))
    ));

    vec3 lightDir = normalize(vec3(-0.55, 0.82, 0.42));
    float ndl = clamp(dot(nrm, lightDir), 0.0, 1.0);
    float rim = pow(1.0 - clamp(dot(nrm, -rd), 0.0, 1.0), 2.4);

    vec3 surf = mix(u_groundLow, u_groundHigh, smoothstep(0.06, 1.05, h));
    float shade = u_isLight == 1 ? (0.72 + 0.32 * ndl) : (0.34 + 0.76 * ndl);
    surf *= shade;
    if (u_isLight == 0) {
      surf += u_contourCol * rim * 0.16;
    } else {
      surf -= vec3(0.06) * rim;
    }

    float coc = clamp(
      (u_focusDist > 0.01 ? abs(t - u_focusDist) * u_aperture * 0.22 : 0.0) + u_defocus * 0.85,
      0.0,
      1.0
    );

    // fwidth 抗锯齿等高线
    if (u_contourDensity > 0.5) {
      float ch = h * u_contourDensity;
      float cDist = abs(fract(ch - 0.5) - 0.5) / max(0.001, fwidth(ch));
      float cLine = 1.0 - smoothstep(0.75, 1.65 + coc * 1.4, cDist);
      float major = 1.0 - smoothstep(0.75, 1.65 + coc * 1.4, abs(fract(ch * 0.25 - 0.5) - 0.5) / max(0.001, fwidth(ch * 0.25)));
      float cMix = clamp((cLine * 0.34 + major * 0.42) * (1.0 - coc * 0.72), 0.0, 0.78);
      surf = mix(surf, u_contourCol, cMix);
    }

    // fwidth 抗锯齿坐标网格
    if (u_gridStrength > 0.01) {
      vec2 gp = pos.xz * 2.4;
      vec2 gd = abs(fract(gp - 0.5) - 0.5) / max(vec2(0.001), fwidth(gp));
      float gLine = 1.0 - smoothstep(0.7, 1.5 + coc * 1.3, min(gd.x, gd.y));
      surf = mix(surf, u_gridCol, gLine * u_gridStrength * 0.45 * (1.0 - coc * 0.75));
    }

    // 动态演进贴地路线
    for (int i = 0; i < MAX_ROUTES; i++) {
      if (i >= u_routeCount) break;
      vec4 ab = u_routeAB[i];
      vec4 cpw = u_routeCPW[i];
      float dRoute = distToQuadBezier(pos.xz, ab.xy, ab.zw, cpw.xy, cpw.z);
      float w = max(0.008, cpw.w);
      float core = 1.0 - smoothstep(w * 0.35, w, dRoute);
      float glow = exp(-dRoute / (w * 2.8)) * (u_isLight == 1 ? 0.22 : 0.55);
      surf = mix(surf, u_routeCol[i], clamp(core + glow, 0.0, 1.0));
    }

    // 跨层 3D 点光源照亮山体（与光点人物提灯共享热源坐标）
    if (u_lightInt > 0.001) {
      float lDist = length(pos - u_lightPos);
      float lAtt = exp(-lDist / max(0.08, u_lightRad));
      float lDot = clamp(dot(nrm, (u_lightPos - pos) / max(lDist, 1e-5)), 0.0, 1.0);
      surf += u_lightCol * lAtt * u_lightInt * (0.28 + 0.72 * lDot);
    }

    // 大气距离雾与光学移焦柔化自然融向地平线
    float fog = clamp(smoothstep(4.2, 12.2, t) + coc * 0.28, 0.0, 1.0);
    col = mix(surf, u_skyHorizon, fog);
  }

  // 柔和暗角（亮底极克制，暗底增纵深）
  vec2 q = v_uv - 0.5;
  col *= clamp(1.0 - dot(q, q) * (u_isLight == 1 ? 0.16 : 0.45), 0.55, 1.0);
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

function compileTerrainProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw new Error(`TerrainSandboxCanvas Shader Error:\n${log}`);
    }
    return s;
  };
  const vs = mk(gl.VERTEX_SHADER, VERT_SRC);
  const fs = mk(gl.FRAGMENT_SHADER, FRAG_SRC);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`TerrainSandboxCanvas Link Error:\n${gl.getProgramInfoLog(prog)}`);
  }
  return prog;
}

export type TerrainResolvedCamera = Omit<Required<TerrainCameraInput>, 'up' | 'upPreRolled'> & {
  up?: TerrainVec3;
  upPreRolled?: boolean;
};

function norm3TS(x: number, y: number, z: number, fallback: TerrainVec3 = [0, 0, -1]): [number, number, number] {
  const len = Math.hypot(x, y, z);
  if (len <= 1e-7) return [fallback[0], fallback[1], fallback[2]];
  return [x / len, y / len, z / len];
}

function computeTerrainDefaultUnrolledTS(fwd: TerrainVec3): {
  right0: [number, number, number];
  up0: [number, number, number];
} {
  const ay = Math.abs(fwd[1]);
  const t = Math.max(0, Math.min(1, (ay - 0.85) / 0.145));
  const tPole = t * t * (3 - 2 * t);
  const hMax = Math.max(Math.abs(fwd[0]), Math.abs(fwd[2]));
  const hLen = Math.hypot(fwd[0], fwd[2]);
  const poleSign = fwd[1] <= 0 ? 1 : -1;
  const poleX = hMax > 1e-12 ? poleSign * (fwd[0] / hLen) : 0;
  const poleZ = hMax > 1e-12 ? poleSign * (fwd[2] / hLen) : (fwd[1] <= 0 ? -1 : 1);
  const wu = norm3TS(poleX * tPole, 1 - tPole, poleZ * tPole, [0, 1, 0]);
  let rx0 = fwd[1] * wu[2] - fwd[2] * wu[1];
  let ry0 = fwd[2] * wu[0] - fwd[0] * wu[2];
  let rz0 = fwd[0] * wu[1] - fwd[1] * wu[0];
  if (rx0 * rx0 + ry0 * ry0 + rz0 * rz0 < 1e-6) {
    rx0 = 1;
    ry0 = 0;
    rz0 = 0;
  }
  const right0 = norm3TS(rx0, ry0, rz0, [1, 0, 0]);
  const up0 = norm3TS(
    right0[1] * fwd[2] - right0[2] * fwd[1],
    right0[2] * fwd[0] - right0[0] * fwd[2],
    right0[0] * fwd[1] - right0[1] * fwd[0],
    [0, 1, 0]
  );
  return { right0, up0 };
}

function isTerrainCameraUpPreRolled(cam: TerrainCameraInput): boolean {
  if (cam.upPreRolled === true) return true;
  if (cam.upPreRolled === false) return false;
  if ((cam.up as { __cinemaRigPreRolled?: boolean } | undefined)?.__cinemaRigPreRolled === true) return true;
  const rawRoll = cam.roll ?? 0;
  if (!cam.up || !Number.isFinite(rawRoll) || Math.abs(rawRoll) <= 1e-7) return false;
  const fwd = norm3TS(cam.target[0] - cam.pos[0], cam.target[1] - cam.pos[1], cam.target[2] - cam.pos[2], [0, 0, -1]);
  const d = cam.up[0] * fwd[0] + cam.up[1] * fwd[1] + cam.up[2] * fwd[2];
  const ux = cam.up[0] - fwd[0] * d;
  const uy = cam.up[1] - fwd[1] * d;
  const uz = cam.up[2] - fwd[2] * d;
  if (Math.hypot(ux, uy, uz) <= 1e-5) return false;
  const uNorm = norm3TS(ux, uy, uz, [0, 1, 0]);
  const def = computeTerrainDefaultUnrolledTS(fwd);
  const cr = Math.cos(rawRoll);
  const sr = Math.sin(rawRoll);
  const preUpX = -def.right0[0] * sr + def.up0[0] * cr;
  const preUpY = -def.right0[1] * sr + def.up0[1] * cr;
  const preUpZ = -def.right0[2] * sr + def.up0[2] * cr;
  const diff = Math.hypot(uNorm[0] - preUpX, uNorm[1] - preUpY, uNorm[2] - preUpZ);
  const angMod = Math.abs((((rawRoll + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) - Math.PI);
  const tol = Math.min(1e-4, Math.max(1e-7, angMod * 0.05));
  return diff <= tol;
}

function computeTerrainBasisTS(cam: TerrainCameraInput): {
  fwd: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
} {
  const fwd = norm3TS(cam.target[0] - cam.pos[0], cam.target[1] - cam.pos[1], cam.target[2] - cam.pos[2], [0, 0, -1]);
  let right0: [number, number, number] | null = null;
  let up0: [number, number, number] | null = null;
  let usedHint = false;

  if (cam.up) {
    const d = cam.up[0] * fwd[0] + cam.up[1] * fwd[1] + cam.up[2] * fwd[2];
    const ux = cam.up[0] - fwd[0] * d;
    const uy = cam.up[1] - fwd[1] * d;
    const uz = cam.up[2] - fwd[2] * d;
    if (Math.hypot(ux, uy, uz) > 1e-5) {
      const un = norm3TS(ux, uy, uz);
      const rx0 = fwd[1] * un[2] - fwd[2] * un[1];
      const ry0 = fwd[2] * un[0] - fwd[0] * un[2];
      const rz0 = fwd[0] * un[1] - fwd[1] * un[0];
      if (Math.hypot(rx0, ry0, rz0) > 1e-5) {
        right0 = norm3TS(rx0, ry0, rz0);
        up0 = norm3TS(
          right0[1] * fwd[2] - right0[2] * fwd[1],
          right0[2] * fwd[0] - right0[0] * fwd[2],
          right0[0] * fwd[1] - right0[1] * fwd[0]
        );
        usedHint = true;
      }
    }
  }

  if (!right0 || !up0) {
    const def = computeTerrainDefaultUnrolledTS(fwd);
    right0 = def.right0;
    up0 = def.up0;
  }

  const isPreRolled = usedHint ? isTerrainCameraUpPreRolled(cam) : false;
  const roll = usedHint && isPreRolled ? 0 : (cam.roll ?? 0);
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const right: [number, number, number] = [
    right0[0] * cr + up0[0] * sr,
    right0[1] * cr + up0[1] * sr,
    right0[2] * cr + up0[2] * sr,
  ];
  const up: [number, number, number] = [
    -right0[0] * sr + up0[0] * cr,
    -right0[1] * sr + up0[1] * cr,
    -right0[2] * sr + up0[2] * cr,
  ];
  return { fwd, right, up };
}

function estimateLabelWidthPx(text: string, fontSize: number): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    units += text.charCodeAt(i) > 0x2e80 ? 1.0 : 0.58;
  }
  return Math.max(fontSize * 1.4, units * fontSize);
}

function computePinVisibility(
  pinWorld: TerrainVec3,
  camPos: TerrainVec3,
  peaks: readonly TerrainPeak[],
  undulation: number
): number {
  const steps = 16;
  let maxCover = 0;
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const rx = camPos[0] + (pinWorld[0] - camPos[0]) * t;
    const ry = camPos[1] + (pinWorld[1] - camPos[1]) * t;
    const rz = camPos[2] + (pinWorld[2] - camPos[2]) * t;
    const th = evaluateTerrainHeight(rx, rz, peaks, undulation);
    if (th > ry + 0.015) {
      maxCover = Math.max(maxCover, Math.min(1, (th - ry) / 0.14));
    }
  }
  return Math.max(0.18, 1 - maxCover * 0.82);
}

export function projectWorldToScreen(
  world: TerrainVec3,
  cam: TerrainCameraInput,
  w: number,
  h: number
): { sx: number; sy: number; visible: boolean } {
  const { fwd, right, up } = computeTerrainBasisTS(cam);
  const fov = cam.fov ?? 1.85;

  const relX = world[0] - cam.pos[0];
  const relY = world[1] - cam.pos[1];
  const relZ = world[2] - cam.pos[2];
  const dz = relX * fwd[0] + relY * fwd[1] + relZ * fwd[2];
  if (dz <= 0.1) return { sx: -999, sy: -999, visible: false };

  const dx = relX * right[0] + relY * right[1] + relZ * right[2];
  const dy = relX * up[0] + relY * up[1] + relZ * up[2];
  const px = (dx / dz) * fov;
  const py = (dy / dz) * fov;
  return {
    sx: w * 0.5 + px * (h * 0.5),
    sy: h * 0.5 - py * (h * 0.5),
    visible: true,
  };
}

/**
 * 通用 3D 地形 / 数据高程沙盘引擎（纯码影业 v3.15 引擎）：
 * - 参数化支持地理山峰推演与 3D 商业/科技数据热力曲面，兼容深色与亮底纸图主题；
 * - TS/GLSL 与 ParticleSculptureCanvas / CinemaCameraRig 统一半高投影口径、连续极区正交基与绕视线轴 roll；
 * - 标牌支持 16 步山脊遮挡柔化、圆角底衬与平滑防越界定位，杜绝翻边突跳。
 */
export const TerrainSandboxCanvas: React.FC<TerrainSandboxCanvasProps> = ({
  peaks,
  routes = [],
  pins = [],
  camera,
  theme = 'tactical-slate',
  palette,
  contourDensity = 16,
  gridStrength = 0.28,
  undulation = 0.04,
  pointLight,
  fontFamily = '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "Inter", system-ui, sans-serif',
  opacity = 1,
  width,
  height,
  zIndex = 15,
}) => {
  const frame = useCurrentFrame();
  const { fps, width: compW, height: compH } = useVideoConfig();
  const renderW = width ?? compW;
  const renderH = height ?? compH;
  const sec = frame / fps;

  const pal: TerrainPalette = useMemo(
    () => ({ ...TERRAIN_THEMES[theme], ...palette }),
    [theme, palette]
  );

  const cam: TerrainResolvedCamera = useMemo(
    () => ({
      pos: camera?.pos ?? [Math.sin(sec * 0.14) * 2.6, 2.35, Math.cos(sec * 0.14) * 2.85],
      target: camera?.target ?? [0, 0.32, 0],
      up: camera?.up,
      fov: camera?.fov ?? 1.85,
      roll: camera?.roll ?? 0,
      upPreRolled: camera?.upPreRolled,
      focusDistance: camera?.focusDistance ?? 0,
      aperture: camera?.aperture ?? 0.65,
      defocus: camera?.defocus ?? 0,
    }),
    [camera, sec]
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [contextEpoch, setContextEpoch] = useState(0);
  const contextLostRef = useRef(false);
  const disposingRef = useRef(false);
  const pendingRestoreHandleRef = useRef<number | null>(null);
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const glRef = useRef<{
    gl: WebGL2RenderingContext;
    prog: WebGLProgram;
    vao: WebGLVertexArrayObject | null;
    vbo: WebGLBuffer | null;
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
      glRef.current = null;
      console.warn('TerrainSandboxCanvas: WebGL2 context lost, awaiting restore...');
      triggerContextAwait('TerrainSandboxCanvas waiting for WebGL2 context restore');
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
      try {
        if (!st.gl.isContextLost()) {
          st.gl.deleteProgram(st.prog);
          if (st.vao) st.gl.deleteVertexArray(st.vao);
          if (st.vbo) st.gl.deleteBuffer(st.vbo);
          if (!canvas.isConnected) {
            st.gl.getExtension('WEBGL_lose_context')?.loseContext();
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

    const waitForContextRestore = (reason: string) => {
      triggerContextAwait(reason);
      return undefined;
    };

    let st = glRef.current;
    if (st && (st.gl.isContextLost() || contextLostRef.current)) {
      glRef.current = null;
      st = null;
    }
    if (!st) {
      const gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
      if (!gl || gl.isContextLost() || contextLostRef.current) {
        return waitForContextRestore('TerrainSandboxCanvas waiting for WebGL2 context restore');
      }
      const prog = compileTerrainProgram(gl);
      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      st = { gl, prog, vao, vbo };
      glRef.current = st;
    }

    const { gl, prog, vao } = st;
    gl.bindVertexArray(vao);
    gl.viewport(0, 0, renderW, renderH);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);

    gl.uniform2f(gl.getUniformLocation(prog, 'u_res'), renderW, renderH);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_time'), sec);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_camPos'), cam.pos[0], cam.pos[1], cam.pos[2]);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_camTarget'), cam.target[0], cam.target[1], cam.target[2]);
    const camUp = cam.up;
    const isPreRolled = isTerrainCameraUpPreRolled(cam);
    gl.uniform3f(
      gl.getUniformLocation(prog, 'u_camUp'),
      camUp ? camUp[0] : 0,
      camUp ? camUp[1] : 0,
      camUp ? camUp[2] : 0
    );
    gl.uniform1i(gl.getUniformLocation(prog, 'u_camUpPreRolled'), isPreRolled ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_fov'), cam.fov);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_roll'), cam.roll);

    const pCount = Math.min(MAX_PEAKS, peaks.length);
    const pPosH = new Float32Array(MAX_PEAKS * 4);
    const pRad = new Float32Array(MAX_PEAKS * 4);
    for (let i = 0; i < pCount; i++) {
      const pk = peaks[i];
      pPosH[i * 4] = pk.x;
      pPosH[i * 4 + 1] = pk.z;
      pPosH[i * 4 + 2] = pk.height;
      pPosH[i * 4 + 3] = pk.crag ?? 0.08;
      pRad[i * 4] = pk.radiusX ?? 0.72;
      pRad[i * 4 + 1] = pk.radiusZ ?? 0.72;
    }
    gl.uniform1i(gl.getUniformLocation(prog, 'u_peakCount'), pCount);
    gl.uniform4fv(gl.getUniformLocation(prog, 'u_peakPosH'), pPosH);
    gl.uniform4fv(gl.getUniformLocation(prog, 'u_peakRad'), pRad);

    const rCount = Math.min(MAX_ROUTES, routes.length);
    const rAB = new Float32Array(MAX_ROUTES * 4);
    const rCPW = new Float32Array(MAX_ROUTES * 4);
    const rCol = new Float32Array(MAX_ROUTES * 3);
    for (let i = 0; i < rCount; i++) {
      const rt = routes[i];
      rAB[i * 4] = rt.from[0];
      rAB[i * 4 + 1] = rt.from[1];
      rAB[i * 4 + 2] = rt.control[0];
      rAB[i * 4 + 3] = rt.control[1];
      rCPW[i * 4] = rt.to[0];
      rCPW[i * 4 + 1] = rt.to[1];
      rCPW[i * 4 + 2] = Math.max(0, Math.min(1, rt.progress));
      rCPW[i * 4 + 3] = rt.width ?? 0.032;
      const rc = rt.color ?? pal.routeDefault;
      rCol[i * 3] = rc[0];
      rCol[i * 3 + 1] = rc[1];
      rCol[i * 3 + 2] = rc[2];
    }
    gl.uniform1i(gl.getUniformLocation(prog, 'u_routeCount'), rCount);
    gl.uniform4fv(gl.getUniformLocation(prog, 'u_routeAB'), rAB);
    gl.uniform4fv(gl.getUniformLocation(prog, 'u_routeCPW'), rCPW);
    gl.uniform3fv(gl.getUniformLocation(prog, 'u_routeCol'), rCol);

    gl.uniform1f(gl.getUniformLocation(prog, 'u_undul'), undulation);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_contourDensity'), contourDensity);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_gridStrength'), gridStrength);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_isLight'), pal.isLight ? 1 : 0);

    gl.uniform3fv(gl.getUniformLocation(prog, 'u_skyTop'), pal.skyTop);
    gl.uniform3fv(gl.getUniformLocation(prog, 'u_skyHorizon'), pal.skyHorizon);
    gl.uniform3fv(gl.getUniformLocation(prog, 'u_groundLow'), pal.groundLow);
    gl.uniform3fv(gl.getUniformLocation(prog, 'u_groundHigh'), pal.groundHigh);
    gl.uniform3fv(gl.getUniformLocation(prog, 'u_contourCol'), pal.contourColor);
    gl.uniform3fv(gl.getUniformLocation(prog, 'u_gridCol'), pal.gridColor);
    const lp = pointLight?.pos ?? [0, 0, 0];
    const lc = pointLight?.color ?? [1.0, 0.72, 0.34];
    gl.uniform3f(gl.getUniformLocation(prog, 'u_lightPos'), lp[0], lp[1], lp[2]);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_lightCol'), lc[0], lc[1], lc[2]);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_lightInt'), pointLight?.intensity ?? 0);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_lightRad'), pointLight?.radius ?? 0.9);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_focusDist'), cam.focusDistance);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_aperture'), cam.aperture);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_defocus'), cam.defocus);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.flush();
    if (gl.isContextLost() || contextLostRef.current) {
      glRef.current = null;
      contextLostRef.current = true;
      return waitForContextRestore('TerrainSandboxCanvas lost WebGL2 context mid-frame');
    }
    if (pendingRestoreHandleRef.current !== null) {
      gl.finish();
      releasePendingRestore();
    }
    return undefined;
  }, [peaks, routes, cam, pal, undulation, contourDensity, gridStrength, pointLight, sec, renderW, renderH, contextEpoch]);

  const resScale = Math.min(renderW / 1920, renderH / 1080);

  return (
    <AbsoluteFill style={{ opacity, zIndex }}>
      <canvas ref={canvasRef} width={renderW} height={renderH} style={{ width: '100%', height: '100%', display: 'block' }} />
      {pins.length > 0 && (
        <svg
          width={renderW}
          height={renderH}
          viewBox={`0 0 ${renderW} ${renderH}`}
          style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
        >
          {pins.map((pin, idx) => {
            const appear = pin.appearSec ?? 0;
            const pOpBase = Math.max(0, Math.min(1, (sec - appear) / 0.45));
            if (pOpBase <= 0.01) return null;
            const baseY = evaluateTerrainHeight(pin.x, pin.z, peaks, undulation);
            const topY = baseY + (pin.stemHeight ?? 0.32);
            const pBase = projectWorldToScreen([pin.x, baseY, pin.z], cam, renderW, renderH);
            const pTop = projectWorldToScreen([pin.x, topY, pin.z], cam, renderW, renderH);
            if (!pBase.visible || !pTop.visible) return null;
            const visFactor = pin.alwaysVisible
              ? 1
              : computePinVisibility([pin.x, (baseY + topY) * 0.5, pin.z], cam.pos, peaks, undulation);
            const pOp = pOpBase * visFactor;
            let pinBlurPx = 0;
            if (cam.focusDistance > 0.01) {
              const { fwd } = computeTerrainBasisTS(cam);
              const dFocus =
                (pin.x - cam.pos[0]) * fwd[0] +
                ((baseY + topY) * 0.5 - cam.pos[1]) * fwd[1] +
                (pin.z - cam.pos[2]) * fwd[2];
              pinBlurPx += Math.min(4.2, Math.abs(dFocus - cam.focusDistance) * cam.aperture * 1.4);
            }
            if (cam.defocus > 0.005) {
              pinBlurPx = Math.min(4.8, pinBlurPx + cam.defocus * 3.6);
            }
            const accent = pin.color ?? pal.pinAccent;

            const titleFontSz = Math.round(22 * resScale);
            const subFontSz = Math.round(15 * resScale);
            const padX = 12 * resScale;
            const padY = 8 * resScale;
            const textW = Math.max(
              estimateLabelWidthPx(pin.label, titleFontSz),
              pin.sublabel ? estimateLabelWidthPx(pin.sublabel, subFontSz) : 0
            );
            const boxW = textW + padX * 2;
            const boxH = (pin.sublabel ? 50 : 32) * resScale + padY;
            const marginX = 18 * resScale;
            const marginY = 18 * resScale;
            const idealRightX = pTop.sx + 10 * resScale;
            const maxLeft = Math.max(marginX, renderW - marginX - boxW);
            // 连续平滑钳位防越界：在右边界平滑过渡避免突然反跳数百像素
            const overflow = Math.max(0, idealRightX + boxW - (renderW - marginX));
            const smoothShift = Math.min(boxW + 20 * resScale, overflow * 1.45);
            const boxX = Math.max(marginX, Math.min(maxLeft, idealRightX - smoothShift));
            const boxY = Math.max(
              marginY,
              Math.min(renderH - marginY - boxH, pTop.sy - boxH * 0.62)
            );
            const textX = boxX + padX;
            const titleY = boxY + padY + titleFontSz * 0.88;
            const subY = titleY + 21 * resScale;
            return (
              <g key={`${pin.label}-${idx}`} opacity={pOp} style={pinBlurPx > 0.25 ? { filter: `blur(${pinBlurPx.toFixed(2)}px)` } : undefined}>
                <circle cx={pBase.sx} cy={pBase.sy} r={4.2 * resScale} fill={accent} />
                <circle cx={pBase.sx} cy={pBase.sy} r={9 * resScale} fill="none" stroke={accent} strokeWidth={1.3 * resScale} opacity={0.55} />
                <line
                  x1={pBase.sx}
                  y1={pBase.sy}
                  x2={pTop.sx}
                  y2={pTop.sy}
                  stroke={accent}
                  strokeWidth={1.6 * resScale}
                  strokeDasharray={`${4 * resScale} ${3 * resScale}`}
                />
                <circle cx={pTop.sx} cy={pTop.sy} r={2.8 * resScale} fill={accent} />
                <rect
                  x={boxX}
                  y={boxY}
                  width={boxW}
                  height={boxH}
                  rx={6 * resScale}
                  fill={pal.pinBackdrop}
                  stroke={accent}
                  strokeOpacity={0.34}
                  strokeWidth={1.1 * resScale}
                />
                <text
                  x={textX}
                  y={titleY}
                  textAnchor="start"
                  fill={pal.pinText}
                  fontFamily={fontFamily}
                  fontSize={titleFontSz}
                  fontWeight={600}
                  letterSpacing="0.06em"
                >
                  {pin.label}
                </text>
                {pin.sublabel && (
                  <text
                    x={textX}
                    y={subY}
                    textAnchor="start"
                    fill={pal.pinSubText}
                    fontFamily={fontFamily}
                    fontSize={subFontSz}
                    fontWeight={400}
                    letterSpacing="0.05em"
                  >
                    {pin.sublabel}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
    </AbsoluteFill>
  );
};
