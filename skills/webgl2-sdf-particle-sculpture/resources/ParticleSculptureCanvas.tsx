import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AbsoluteFill, cancelRender, continueRender, delayRender, useCurrentFrame, useVideoConfig } from 'remotion';
/** 与 CinemaCameraRig.ts 同构的自包含 3D 向量与机位接口（支持单文件独立拷贝零报错） */
export type ParticleVec3 = readonly [number, number, number];

export interface ParticleCameraInput {
  pos: ParticleVec3;
  target: ParticleVec3;
  /** 可选参考上方向（传入 evaluateCameraRig().up 时跨天顶运镜与地形 100% 同源连续） */
  up?: ParticleVec3;
  fov: number;
  roll: number;
  upPreRolled?: boolean;
  defocus: number;
  /** 可选物理对焦距离（>0 时驱动前景/远景拉焦景深虚化，与 TerrainSandboxCanvas 同步） */
  focusDistance?: number;
  /** 可选景深虚化光圈倍率（默认 0.62） */
  aperture?: number;
}

export interface ParticleTerrainDepthPeak {
  x: number;
  z: number;
  height: number;
  radiusX?: number;
  radiusZ?: number;
  crag?: number;
}

export interface ParticleTerrainDepthConfig {
  /** 与 TerrainSandboxCanvas 完全同源的高程峰列表（最多 8 个），用于粒子与地形真实 Z 深度相互遮挡 */
  peaks: readonly ParticleTerrainDepthPeak[];
  /** 宏观地形起伏振幅（需与 TerrainSandboxCanvas undulation 一致，默认 0.04） */
  undulation?: number;
  /** 谷间大气薄雾浓度（0 = 关闭，推荐 0.25~0.55 让粒子自然融入远山岚气） */
  mistDensity?: number;
  /** 薄雾上界世界高度（默认 0.48） */
  mistHeight?: number;
  /** 薄雾色调归一化 RGB（默认随当前夜色/纸面环境） */
  mistColor?: ParticleVec3;
}

/** 单颗粒子结构（用于 packParticles 打包进 8-float 交错 Float32Array，零每帧 GC） */
export interface ParticlePoint {
  x: number;
  y: number;
  z: number;
  /** 基础点径（1080p 基准像素，建议主体 2.0~3.8，光斑 6~18） */
  size: number;
  /** 材质类别：0 = 主体基础色 | 1 = 辅助高光/边缘色 | 2 = 强调发光色（如焰心/数据核） */
  kind: 0 | 1 | 2;
  /** 烘焙环境光遮蔽（0.15 = 缝隙深暗，1.0 = 迎光高亮） */
  ao: number;
  /** 确定性随机种子 [0, 1]（驱动呼吸微颤与星雾漂移） */
  seed: number;
  /** 柔焦程度：< 0.45 进入 Pass 1 实心深度测试层；>= 0.45 进入 Pass 2 星雾光斑层；> 0.88 渲染为 50mm f/1.2 光学焦外圆斑 */
  soft: number;
}

/** 将粒子对象数组高效打包为 8-float 交错 Float32Array 供 WebGL2 零开销上传 */
export function packParticles(points: readonly ParticlePoint[]): Float32Array {
  const out = new Float32Array(points.length * 8);
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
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

/** 剧本驱动的动态粒子色板（归一化 RGB 0..1，任意题材自由定制，严禁写死暗金） */
export interface ParticlePalette {
  /** kind=0 主体基色 */
  primary: ParticleVec3;
  /** kind=1 次要/轮廓高光色 */
  secondary: ParticleVec3;
  /** kind=2 强调发光/能量核色 */
  accent: ParticleVec3;
  /** 逆光菲涅尔边缘光色 */
  rim: ParticleVec3;
}

export interface ParticlePointLight {
  pos: ParticleVec3;
  color?: ParticleVec3;
  intensity?: number;
  radius?: number;
}

export interface ParticleSculptureCanvasProps {
  /** 8-float 交错点云缓冲（[x,y,z,size,kind,ao,seed,soft,...]，可用 packParticles 生成） */
  data: Float32Array;
  /** 活跃粒子数量（默认按 data.length / 8 自动计算） */
  count?: number;
  /** 来自 CinemaCameraRig.evaluateCameraRig 的真 6-DOF 3D 机位状态 */
  camera: ParticleCameraInput;
  /** 剧本派生 RGB 色板（默认中性银白+微暖，按题材自定义） */
  palette?: Partial<ParticlePalette>;
  /** 底层画幅影调：'dark' 暗底叠加发光 | 'light' 亮底自动压低柔光 Alpha 杜绝灰斑 */
  backgroundTone?: 'dark' | 'light';
  /** 可选 3D 局部点光源（如提灯、篝火、全息核照亮邻近衣褶与材质） */
  pointLight?: ParticlePointLight;
  /** 风动与自然呼吸微颤强度（默认 0.35） */
  windStrength?: number;
  /** 星尘旋聚成形进度（0 = 漫天散落星尘，1 = 凝结为雕塑主体，默认 1） */
  coalesce?: number;
  /** 尾声星河升腾消融进度（0 = 凝实呈现，1 = 自上而下化作上升星河微粒，默认 0） */
  ascend?: number;
  /** 可选底部渐进星雾溶散 Y 区间 [溶散底界, 完全凝实界]，用于杜绝悬空断肢；传 null 关闭 */
  lowerMistRange?: readonly [number, number] | null;
  /** 整体粒子缩放基准（适配不同画幅或局部特写，默认 1.0） */
  pointScale?: number;
  /** 可选 GPU 零拷贝形态目标点云（8-float 交错，与 data 同长度，可用 buildPairedMorphBuffers 生成） */
  morphTargetData?: Float32Array;
  /** 形态变形进度 0..1 */
  morphProgress?: number;
  /** 形态变形中段的风旋弧线振幅（0 = 仅轻微竖向拱起，推荐 0.25~0.55 实现零重影星尘旋散重组，默认 0） */
  morphSwirl?: number;
  /** 形态变形风旋主方向向量（默认 [0.22, 0.08, -0.06]） */
  morphWindDir?: ParticleVec3;
  /** 主体线性能量曝光倍率（在保色相高光软滚降前生效，默认 1.0） */
  exposure?: number;
  /** 近景距离能量补偿强度（0..1，仅在相机距主体 dz < 2.25 特写区间温和抑制过曝漂白，中远景 100% 不掉亮度，默认 0.45） */
  closeupDamp?: number;
  /** 保色相高光软滚降拐点（超过后按对数压缩防三通道爆纯白，同时保持实心不透明不发淡，默认 1.42） */
  highlightKnee?: number;
  /** 主体边缘轮廓散逸柔雾倍率（0 = 彻底关闭人物轮廓掉屑仅留凝实主体与环境星尘，默认 1.0） */
  auraOpacity?: number;
  /** 可选跨层地形深度遮挡与谷雾配置（与 TerrainSandboxCanvas 共享高程峰） */
  terrainDepth?: ParticleTerrainDepthConfig;
  /** 可选 3D 快门运动模糊角度（度，0 = 关闭，180 = 电影标准快门角；需同时传 prevCamera） */
  shutterAngleDeg?: number;
  /** 上一帧摄影机状态（用于 3D 子帧快门积分运动模糊，外层标题/字幕完全保持锐利） */
  prevCamera?: ParticleCameraInput;
  /** 快门积分采样数（默认 4，最大 6） */
  shutterSamples?: number;
  /** 渲染质量档位：'final' 全量输出 | 'preview' 降采样快渲预览（默认 'final'） */
  quality?: 'final' | 'preview';
  opacity?: number;
  width?: number;
  height?: number;
  zIndex?: number;
}

const DEFAULT_PALETTE: ParticlePalette = {
  primary: [0.84, 0.87, 0.92],
  secondary: [0.98, 0.95, 0.88],
  accent: [0.98, 0.62, 0.32],
  rim: [0.76, 0.86, 1.0],
};

const VERT_SRC = `#version 300 es
precision highp float;
#define ZERO (min(int(u_time), 0))
#define MAX_TD_PEAKS 8

layout(location = 0) in vec3 a_pos;
layout(location = 1) in float a_size;
layout(location = 2) in vec4 a_meta; // x=kind, y=ao, z=seed, w=soft
layout(location = 3) in vec3 a_morphPos;
layout(location = 4) in float a_morphSize;
layout(location = 5) in float a_morphSoft;

uniform vec2 u_res;
uniform float u_time;
uniform vec3 u_camPos;
uniform vec3 u_camTarget;
uniform vec3 u_camUp;
uniform float u_fov;
uniform float u_roll;
uniform float u_defocus;
uniform float u_focusDist;
uniform float u_aperture;
uniform float u_wind;
uniform float u_coalesce;
uniform float u_ascend;
uniform float u_pointScale;
uniform float u_morph;
uniform float u_morphSwirl;
uniform vec3 u_morphWindDir;
uniform float u_exposure;
uniform float u_closeupDamp;
uniform float u_auraOpacity;
uniform float u_opacityScale;
uniform int u_pass; // 0 = solid Z-Buffer core, 1 = soft mist & optical bokeh
uniform int u_previewMod; // 1 = 全量最终成片, >1 = 快渲预览按顶点号周期抽样
uniform vec2 u_mistRange; // x < y 时启用底部渐进溶散
uniform vec3 u_colPrimary;
uniform vec3 u_colSecondary;
uniform vec3 u_colAccent;
uniform vec3 u_colRim;
uniform vec3 u_lightPos;
uniform vec3 u_lightCol;
uniform float u_lightInt;
uniform float u_lightRad;

uniform int u_tdEnabled;
uniform int u_tdPeakCount;
uniform vec4 u_tdPeakPosH[MAX_TD_PEAKS];
uniform vec4 u_tdPeakRad[MAX_TD_PEAKS];
uniform float u_tdUndul;
uniform float u_tdMistDensity;
uniform float u_tdMistHeight;
uniform vec3 u_tdMistColor;

out vec3 v_col;
out float v_alpha;
out float v_soft;
out float v_ring;

float pHash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float pNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(pHash21(i), pHash21(i + vec2(1.0, 0.0)), u.x),
    mix(pHash21(i + vec2(0.0, 1.0)), pHash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float pTerrainH(vec2 q) {
  float h = 0.06;
  for (int i = 0; i < MAX_TD_PEAKS; i++) {
    if (i >= u_tdPeakCount) break;
    vec4 pk = u_tdPeakPosH[i];
    vec2 rad = max(vec2(0.08), u_tdPeakRad[i].xy);
    vec2 d = (q - pk.xy) / rad;
    float base = exp(-dot(d, d));
    float spine = pk.w > 0.001 ? (1.0 - abs(pNoise2(q * 3.4 + vec2(float(i) * 1.7, 2.3)) * 2.0 - 1.0)) * pk.w * base : 0.0;
    h += base * pk.z + spine;
  }
  if (u_tdUndul > 0.0001) {
    h += u_tdUndul * (sin(q.x * 2.1 + 0.4) * cos(q.y * 1.9 - 0.3) + 0.55 * sin(q.x * 4.1 - q.y * 3.5));
  }
  return max(0.02, h);
}

void main() {
  float kind = a_meta.x;
  float ao = a_meta.y;
  float seed = a_meta.z;
  float baseSoft = u_morph > 0.0005 ? mix(a_meta.w, a_morphSoft, u_morph) : a_meta.w;
  float soft = baseSoft;
  float baseSz = u_morph > 0.0005 ? mix(a_size, a_morphSize, u_morph) : a_size;

  bool isSoftLayer = soft >= 0.45;
  bool isStarfield = soft >= 0.60 && soft <= 0.88;
  bool isBokeh = soft > 0.88;
  if ((u_pass == 0 && isSoftLayer) || (u_pass == 1 && !isSoftLayer) || (u_previewMod > 1 && (gl_VertexID % u_previewMod) != 0)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  vec3 pos = a_pos;
  if (u_morph > 0.0005) {
    float mt = u_morph * u_morph * (3.0 - 2.0 * u_morph);
    pos = mix(a_pos, a_morphPos, mt);
    if (!isStarfield && !isBokeh) {
      float midWave = sin(3.1415926 * mt);
      pos.y += midWave * 0.09 * (0.4 + 0.6 * seed);
      if (u_morphSwirl > 0.001) {
        float ang = seed * 6.283185 + pos.y * 2.4;
        vec3 curl = vec3(cos(ang), sin(ang * 0.7) * 0.45, sin(ang)) * (0.35 + 0.65 * fract(seed * 7.13));
        pos += (u_morphWindDir * (0.55 + 0.9 * seed) + curl * 0.35) * midWave * u_morphSwirl;
      }
    }
  }
  float fade = 1.0;
  float aspect = u_res.x / max(1.0, u_res.y);

  // 自然呼吸微颤 + 满屏星尘/焦外光斑缓慢 3D 环绕漂流（自适应 21:9 超宽与 9:16 竖屏边界）
  float ph = seed * 6.28318;
  if (isStarfield || isBokeh) {
    float widenX = max(1.0, aspect / 1.7778);
    float tallY = aspect < 1.0 ? 1.24 : 1.0;
    float halfW = aspect < 1.0 ? 2.35 : (3.85 * widenX);
    float halfH = 2.20 * tallY;
    pos.x *= widenX;
    pos.y *= tallY;
    float rotAng = u_time * (isBokeh ? 0.036 : 0.048) * (0.65 + u_wind * 0.35);
    float ca = cos(rotAng);
    float sa = sin(rotAng);
    pos.xz = mat2(ca, -sa, sa, ca) * pos.xz;
    float driftX = u_time * (isBokeh ? 0.042 : 0.082) * (0.65 + u_wind * 0.55);
    float driftY = u_time * (isBokeh ? 0.036 : 0.062) + u_ascend * 0.95 * (0.55 + seed * 0.8);
    pos.x = mod(pos.x + driftX + halfW, halfW * 2.0) - halfW;
    pos.y = mod(pos.y + driftY + halfH, halfH * 2.0) - halfH + sin(u_time * 0.58 + ph) * 0.06;
    fade *= (1.0 - smoothstep(halfW * 0.72, halfW - 0.04, abs(pos.x))) * (1.0 - smoothstep(halfH * 0.68, halfH - 0.04, abs(pos.y)));
  } else {
    // u_wind == 0 时静默呼吸扰动，杜绝不期望的轮廓掉屑与抖动；auraOpacity 可独立压低轮廓柔雾
    float breath = (isSoftLayer ? 0.022 : 0.0045) * u_wind;
    pos.x += sin(u_time * 1.35 + ph + pos.y * 2.1) * breath;
    pos.y += cos(u_time * 1.15 + ph * 1.3) * breath * 0.65;
    pos.z += sin(u_time * 0.95 + ph * 0.7) * breath * 0.8;
    if (isSoftLayer) {
      fade *= clamp(u_auraOpacity, 0.0, 1.5);
    }
  }

  // 星尘旋聚成形过渡（u_coalesce: 0 -> 1，仅作用雕塑主体与轮廓散逸光尘，背景星尘保持漫天通透）
  if (!isStarfield && !isBokeh && u_coalesce < 0.999) {
    float cDelay = clamp((u_coalesce - seed * 0.34) / 0.66, 0.0, 1.0);
    float cEase = cDelay * cDelay * (3.0 - 2.0 * cDelay);
    float disp = 1.0 - cEase;
    if (disp > 0.001) {
      float sw = disp * (2.4 + seed * 2.1) * (seed > 0.5 ? 1.0 : -1.0);
      float cs = cos(sw);
      float ss = sin(sw);
      pos.xz = mat2(cs, -ss, ss, cs) * (pos.xz + vec2(cos(ph), sin(ph)) * disp * (0.36 + seed * 0.68));
      pos.y += (seed - 0.35) * disp * 0.82;
      fade *= (0.18 + 0.82 * cEase);
    }
  }

  // 尾声星河升腾消融（u_ascend: 0 -> 1）
  if (!isStarfield && !isBokeh && u_ascend > 0.001) {
    float hNorm = clamp((pos.y + 1.15) / 2.30, 0.0, 1.0);
    float aLocal = clamp((u_ascend * 1.48 - (1.0 - hNorm) * 0.42 - seed * 0.22), 0.0, 1.0);
    float aEase = aLocal * aLocal;
    pos.y += aEase * (1.15 + seed * 1.45);
    pos.x += sin(ph * 2.1 + u_time * 1.25) * aEase * 0.32;
    pos.z += cos(ph * 1.7 + u_time * 1.05) * aEase * 0.24;
    fade *= (1.0 - aEase * 0.68);
  }

  // 可选底部星雾渐进溶散（仅作用雕塑主体，不截断满屏背景星尘与焦外光斑）
  if (!isStarfield && !isBokeh && u_mistRange.y > u_mistRange.x) {
    float lowerSoft = smoothstep(u_mistRange.x, u_mistRange.y, pos.y);
    float drift = (1.0 - lowerSoft) * (0.05 + fract(seed * 11.3) * 0.20);
    pos.x += drift * (0.4 + u_wind * 0.65);
    pos.y -= drift * 0.25;
    fade *= (0.10 + 0.90 * lowerSoft);
  }

  // 真 6-DOF 标准右手系 3D 摄影机投影（与 CinemaCameraRig.computeCameraBasis / TerrainSandboxCanvas 100% 数学同构）
  vec3 ro = u_camPos;
  vec3 diffCam = u_camTarget - ro;
  float camDist = length(diffCam);
  vec3 fwd = camDist > 1e-6 ? (diffCam / camDist) : vec3(0.0, 0.0, -1.0);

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

  // 跨层地形深度合成：沿视线检查是否被前方山脊真实遮挡（与 TerrainSandboxCanvas 同一数学高程场）
  if (u_tdEnabled == 1 && !isBokeh) {
    for (int k = 1; k <= 10; k++) {
      float rayT = float(k) / 10.5;
      vec3 sp = mix(ro, pos, rayT);
      if (sp.y < pTerrainH(sp.xz) - 0.015) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    }
  }

  float px = (dot(rel, right) * (u_fov / dz)) / aspect;
  float py = (dot(rel, up)    * (u_fov / dz));
  float ndcZ = clamp((dz - 0.1) / 24.0, 0.0, 1.0) * 2.0 - 1.0;

  gl_Position = vec4(px, py, ndcZ, 1.0);

  // 基础色 + 烘焙 AO + 视角边缘菲涅尔 + 星芒高亮闪烁 + 可选 3D 点光源 + 跨层谷雾混溶
  vec3 baseCol = u_colPrimary;
  if (kind > 1.5) {
    baseCol = u_colAccent;
  } else if (kind > 0.5) {
    baseCol = u_colSecondary;
  }

  float rimHint = clamp(1.0 - ao * 0.65, 0.0, 1.0);
  float glint = step(0.92, fract(seed * 37.17)) * (0.45 + 0.55 * sin(u_time * 3.1 + ph));
  vec3 lit = baseCol * (0.38 + 0.72 * ao) + u_colRim * rimHint * 0.24 + u_colSecondary * glint * 0.32;

  if (u_lightInt > 0.001) {
    float ld = length(pos - u_lightPos);
    float att = exp(-ld / max(0.05, u_lightRad));
    lit += u_lightCol * att * u_lightInt * (0.45 + 0.55 * ao);
  }
  if (kind > 1.5) {
    lit = max(lit, u_colAccent * 1.15);
  }
  if (u_tdEnabled == 1 && u_tdMistDensity > 0.001 && pos.y < u_tdMistHeight) {
    float mistFactor = clamp((u_tdMistHeight - pos.y) * u_tdMistDensity * (0.45 + 0.55 * clamp(dz / 4.2, 0.0, 1.0)), 0.0, 0.85);
    lit = mix(lit, u_tdMistColor, mistFactor);
  }

  float effFocusDist = u_focusDist > 0.01 ? u_focusDist : camDist;
  float effApt = u_aperture > 0.001 ? u_aperture : (1.0 / 1.65);
  float coc = clamp(abs(dz - effFocusDist) * effApt, 0.0, 1.0);
  float rackBlur = u_focusDist > 0.01 && !isStarfield && !isBokeh ? coc : 0.0;
  float twinkle = 0.80 + 0.20 * sin(u_time * 3.2 + ph);
  float resScale = min(u_res.x / 1920.0, u_res.y / 1080.0);
  float defocusSpread = (isStarfield || isBokeh) ? (1.0 + u_defocus * 0.85) : (1.0 + u_defocus * 2.65 + rackBlur * 1.45);
  float bokehBoost = isBokeh ? (1.10 + coc * 0.48) : 1.0;
  float rawSize = (baseSz + (!isBokeh ? glint * 1.4 : 0.0)) * bokehBoost * u_pointScale * resScale * defocusSpread * (3.6 / dz);
  float maxSz = (isBokeh ? 52.0 : (isStarfield ? 10.5 : (isSoftLayer ? 7.5 : 6.2))) + u_defocus * 14.0 + rackBlur * 10.0;
  gl_PointSize = fade < 0.01 ? 0.0 : clamp(rawSize, 1.15, maxSz);

  // 近景专属距离能量守恒：仅在 dz < 2.25 推近特写时温和收敛重叠辉度，中远景保持 1.0 不发淡
  float rawDistComp = clamp(pow(min(dz, 2.25) / 2.25, 1.22), 0.46, 1.0);
  float distEnergyComp = (!isStarfield && !isBokeh) ? mix(1.0, rawDistComp, clamp(u_closeupDamp, 0.0, 1.0)) : 1.0;

  v_col = lit * max(0.05, u_exposure) * distEnergyComp;
  v_soft = max(mix(soft, 0.92, clamp(u_defocus * 0.85, 0.0, 0.85)), rackBlur * 0.72);
  v_ring = isBokeh ? (0.24 + 0.34 * coc) : 0.0;
  float baseA = isBokeh ? (0.18 + 0.18 * twinkle) : (isStarfield ? (0.42 + 0.38 * twinkle) : (isSoftLayer ? 0.54 : 0.92));
  v_alpha = clamp(baseA * fade * twinkle * (1.0 - u_defocus * 0.42) * (1.0 - rackBlur * 0.35) * u_opacityScale, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec3 v_col;
in float v_alpha;
in float v_soft;
in float v_ring;

uniform int u_isLightBg;
uniform float u_highlightKnee;

out vec4 fragColor;

vec3 softHighlightRolloff(vec3 rgb, float knee) {
  float peak = max(rgb.r, max(rgb.g, rgb.b));
  if (knee > 0.2 && peak > knee) {
    float softPeak = knee + log(1.0 + (peak - knee) * 0.85) * 0.68;
    return rgb * (softPeak / max(peak, 1e-5));
  }
  return rgb;
}

void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r = length(d);
  if (r > 0.5) discard;

  // 50mm f/1.2 电影大光圈光学焦外光斑（带细腻光学镜环，亮底按预乘 Alpha 压低输出防偏灰泛脏）
  if (v_soft > 0.88) {
    float disk = 1.0 - smoothstep(0.22, 0.50, r);
    float ringOff = (r - 0.35) / 0.10;
    float ring = exp(-(ringOff * ringOff)) * v_ring;
    float a = clamp(disk + ring, 0.0, 1.0) * v_alpha;
    if (a < 0.008) discard;
    vec3 glow = softHighlightRolloff(v_col * (0.76 + 0.28 * (1.0 - smoothstep(0.0, 0.46, r))), u_highlightKnee);
    float outA = u_isLightBg == 1 ? (a * 0.18) : a;
    fragColor = vec4(glow * outA, outA);
    return;
  }

  // 宝石感圆润星点与热核微芒（保色相高光滚降 + strict premultiplied alpha：rgb = color * outA）
  float core = 1.0 - smoothstep(mix(0.14, 0.02, v_soft), 0.50, r);
  float hot = exp(-r * r * 11.5) * (1.0 - v_soft * 0.45);
  float a = core * v_alpha;
  if (a < 0.01) discard;
  vec3 c = softHighlightRolloff(v_col * (0.94 + 0.40 * hot), u_highlightKnee);
  float outA = (u_isLightBg == 1 && v_soft > 0.44) ? (a * 0.28) : a;
  fragColor = vec4(c * outA, outA);
}
`;

function compileParticleProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw new Error(`ParticleSculptureCanvas Shader Error:\n${log}`);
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
    throw new Error(`ParticleSculptureCanvas Link Error:\n${gl.getProgramInfoLog(prog)}`);
  }
  return prog;
}

/**
 * 通用零 Three.js WebGL2 双 Pass 硬件 Z-Buffer 3D 写意粒子渲染引擎（纯码影业 v3.0）：
 * - 直接对接 CinemaCameraRig 6-DOF 机位与剧本动态色板；
 * - 内置 Pass 1 实心深度测试 + Pass 2 星雾/焦外光斑、亮底防灰斑 Alpha 安全混合与严格 GPU 显存释放。
 */
export const ParticleSculptureCanvas: React.FC<ParticleSculptureCanvasProps> = ({
  data,
  count,
  camera,
  palette,
  backgroundTone = 'dark',
  pointLight,
  windStrength = 0.35,
  coalesce = 1,
  ascend = 0,
  lowerMistRange = null,
  pointScale = 1,
  morphTargetData,
  morphProgress = 0,
  morphSwirl = 0,
  morphWindDir,
  exposure = 1,
  closeupDamp = 0.45,
  highlightKnee = 1.42,
  auraOpacity = 1,
  terrainDepth,
  shutterAngleDeg = 0,
  prevCamera,
  shutterSamples = 4,
  quality = 'final',
  opacity = 1,
  width,
  height,
  zIndex = 20,
}) => {
  const frame = useCurrentFrame();
  const { fps, width: compW, height: compH } = useVideoConfig();
  const renderW = width ?? compW;
  const renderH = height ?? compH;
  const sec = frame / fps;
  const particleCount = count ?? Math.floor(data.length / 8);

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
    morphVbo: WebGLBuffer | null;
    uploadedData: Float32Array | null;
    uploadedMorphData: Float32Array | null;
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
      console.warn('ParticleSculptureCanvas: WebGL2 context lost, awaiting restore...');
      triggerContextAwait('ParticleSculptureCanvas waiting for WebGL2 context restore');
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
          if (st.morphVbo) st.gl.deleteBuffer(st.morphVbo);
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

    if (particleCount <= 0) {
      const existing = glRef.current;
      if (existing && !existing.gl.isContextLost() && !contextLostRef.current) {
        const { gl } = existing;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, renderW, renderH);
        gl.clearColor(0, 0, 0, 0);
        gl.depthMask(true);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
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
          depth: true,
          preserveDrawingBuffer: true,
          powerPreference: 'high-performance',
        });
        if (!gl || gl.isContextLost()) {
          return waitForContextRestore('ParticleSculptureCanvas waiting for WebGL2 context restore');
        }
        if (canvas.width !== renderW || canvas.height !== renderH) {
          canvas.width = renderW;
          canvas.height = renderH;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, renderW, renderH);
        gl.clearColor(0, 0, 0, 0);
        gl.depthMask(true);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.flush();
        gl.finish();
        releasePendingRestore();
      }
      return undefined;
    }

    let st = glRef.current;
    if (st && (st.gl.isContextLost() || contextLostRef.current)) {
      glRef.current = null;
      st = null;
    }
    if (!st) {
      const gl = canvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: true,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
      if (!gl || gl.isContextLost() || contextLostRef.current) {
        return waitForContextRestore('ParticleSculptureCanvas waiting for WebGL2 context restore');
      }
      const prog = compileParticleProgram(gl);
      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      const morphVbo = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      const stride = 8 * 4;
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 1, gl.FLOAT, false, stride, 3 * 4);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 4 * 4);
      st = { gl, prog, vao, vbo, morphVbo, uploadedData: null, uploadedMorphData: null };
      glRef.current = st;
    }

    const { gl, prog, vao, vbo, morphVbo } = st;
    gl.bindVertexArray(vao);
    if (st.uploadedData !== data) {
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      st.uploadedData = data;
    }

    const hasMorphTarget = Boolean(morphTargetData && morphTargetData.length >= particleCount * 8 && morphProgress > 0.0005);
    if (hasMorphTarget && morphTargetData && morphVbo) {
      if (st.uploadedMorphData !== morphTargetData) {
        gl.bindBuffer(gl.ARRAY_BUFFER, morphVbo);
        gl.bufferData(gl.ARRAY_BUFFER, morphTargetData, gl.STATIC_DRAW);
        st.uploadedMorphData = morphTargetData;
      } else {
        gl.bindBuffer(gl.ARRAY_BUFFER, morphVbo);
      }
      const mStride = 8 * 4;
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 3, gl.FLOAT, false, mStride, 0);
      gl.enableVertexAttribArray(4);
      gl.vertexAttribPointer(4, 1, gl.FLOAT, false, mStride, 3 * 4);
      gl.enableVertexAttribArray(5);
      gl.vertexAttribPointer(5, 1, gl.FLOAT, false, mStride, 7 * 4);
    } else {
      gl.disableVertexAttribArray(3);
      gl.disableVertexAttribArray(4);
      gl.disableVertexAttribArray(5);
      gl.vertexAttrib3f(3, 0, 0, 0);
      gl.vertexAttrib1f(4, 2);
      gl.vertexAttrib1f(5, 0.14);
    }

    const pal: ParticlePalette = {
      primary: palette?.primary ?? DEFAULT_PALETTE.primary,
      secondary: palette?.secondary ?? DEFAULT_PALETTE.secondary,
      accent: palette?.accent ?? DEFAULT_PALETTE.accent,
      rim: palette?.rim ?? DEFAULT_PALETTE.rim,
    };

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, renderW, renderH);
    gl.clearColor(0, 0, 0, 0);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(prog);
    gl.uniform2f(gl.getUniformLocation(prog, 'u_res'), renderW, renderH);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_time'), sec);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_wind'), windStrength);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_coalesce'), coalesce);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_ascend'), ascend);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_pointScale'), pointScale);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_morph'), hasMorphTarget ? Math.max(0, Math.min(1, morphProgress)) : 0);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_morphSwirl'), Math.max(0, morphSwirl));
    const mwd = morphWindDir ?? [0.22, 0.08, -0.06];
    gl.uniform3f(gl.getUniformLocation(prog, 'u_morphWindDir'), mwd[0], mwd[1], mwd[2]);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_exposure'), exposure);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_closeupDamp'), closeupDamp);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_highlightKnee'), highlightKnee);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_auraOpacity'), auraOpacity);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_previewMod'), quality === 'preview' ? 2 : 1);
    gl.uniform2f(
      gl.getUniformLocation(prog, 'u_mistRange'),
      lowerMistRange ? lowerMistRange[0] : 0,
      lowerMistRange ? lowerMistRange[1] : -1
    );
    gl.uniform3f(gl.getUniformLocation(prog, 'u_colPrimary'), pal.primary[0], pal.primary[1], pal.primary[2]);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_colSecondary'), pal.secondary[0], pal.secondary[1], pal.secondary[2]);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_colAccent'), pal.accent[0], pal.accent[1], pal.accent[2]);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_colRim'), pal.rim[0], pal.rim[1], pal.rim[2]);

    const lp = pointLight?.pos ?? [0, 0, 0];
    const lc = pointLight?.color ?? pal.accent;
    gl.uniform3f(gl.getUniformLocation(prog, 'u_lightPos'), lp[0], lp[1], lp[2]);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_lightCol'), lc[0], lc[1], lc[2]);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_lightInt'), pointLight?.intensity ?? 0);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_lightRad'), pointLight?.radius ?? 0.65);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_isLightBg'), backgroundTone === 'light' ? 1 : 0);

    // 跨层地形深度合成（共享高程峰遮挡 + 谷底大气岚雾）
    const tdEnabled = Boolean(terrainDepth && terrainDepth.peaks.length > 0);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_tdEnabled'), tdEnabled ? 1 : 0);
    const tdCount = tdEnabled ? Math.min(8, terrainDepth!.peaks.length) : 0;
    const tdPosH = new Float32Array(8 * 4);
    const tdRad = new Float32Array(8 * 4);
    if (tdEnabled) {
      for (let i = 0; i < tdCount; i++) {
        const pk = terrainDepth!.peaks[i];
        tdPosH[i * 4] = pk.x;
        tdPosH[i * 4 + 1] = pk.z;
        tdPosH[i * 4 + 2] = pk.height;
        tdPosH[i * 4 + 3] = pk.crag ?? 0.08;
        tdRad[i * 4] = pk.radiusX ?? 0.72;
        tdRad[i * 4 + 1] = pk.radiusZ ?? 0.72;
      }
    }
    gl.uniform1i(gl.getUniformLocation(prog, 'u_tdPeakCount'), tdCount);
    gl.uniform4fv(gl.getUniformLocation(prog, 'u_tdPeakPosH'), tdPosH);
    gl.uniform4fv(gl.getUniformLocation(prog, 'u_tdPeakRad'), tdRad);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_tdUndul'), terrainDepth?.undulation ?? 0.04);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_tdMistDensity'), terrainDepth?.mistDensity ?? 0);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_tdMistHeight'), terrainDepth?.mistHeight ?? 0.48);
    const mc = terrainDepth?.mistColor ?? (backgroundTone === 'light' ? [0.91, 0.88, 0.84] : [0.08, 0.12, 0.18]);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_tdMistColor'), mc[0], mc[1], mc[2]);

    const uCamPosLoc = gl.getUniformLocation(prog, 'u_camPos');
    const uCamTargetLoc = gl.getUniformLocation(prog, 'u_camTarget');
    const uCamUpLoc = gl.getUniformLocation(prog, 'u_camUp');
    const uFovLoc = gl.getUniformLocation(prog, 'u_fov');
    const uRollLoc = gl.getUniformLocation(prog, 'u_roll');
    const uDefocusLoc = gl.getUniformLocation(prog, 'u_defocus');
    const uFocusDistLoc = gl.getUniformLocation(prog, 'u_focusDist');
    const uApertureLoc = gl.getUniformLocation(prog, 'u_aperture');
    const uOpacityScaleLoc = gl.getUniformLocation(prog, 'u_opacityScale');
    const uPass = gl.getUniformLocation(prog, 'u_pass');

    const subCount = shutterAngleDeg > 0.5 && prevCamera ? Math.max(2, Math.min(6, Math.round(shutterSamples))) : 1;
    const shutterFrac = subCount > 1 ? Math.max(0, Math.min(1, shutterAngleDeg / 360)) : 0;
    gl.uniform1f(uOpacityScaleLoc, 1 / subCount);

    for (let sub = 0; sub < subCount; sub++) {
      const wCam = subCount === 1 ? 1 : 1 - (sub / (subCount - 1)) * shutterFrac;
      const lerpv = (a: number, b: number) => a + (b - a) * wCam;
      const cPrev = prevCamera ?? camera;
      gl.uniform3f(uCamPosLoc, lerpv(cPrev.pos[0], camera.pos[0]), lerpv(cPrev.pos[1], camera.pos[1]), lerpv(cPrev.pos[2], camera.pos[2]));
      gl.uniform3f(uCamTargetLoc, lerpv(cPrev.target[0], camera.target[0]), lerpv(cPrev.target[1], camera.target[1]), lerpv(cPrev.target[2], camera.target[2]));
      const upCur = camera.up;
      const upPre = cPrev.up ?? upCur;
      const curHasValidUp = Boolean(
        upCur && (upCur[0] * upCur[0] + upCur[1] * upCur[1] + upCur[2] * upCur[2]) > 1e-6
      );
      const prevHasValidUp = Boolean(
        upPre && (upPre[0] * upPre[0] + upPre[1] * upPre[1] + upPre[2] * upPre[2]) > 1e-6
      );
      const isParticleCameraUpPreRolled = (
        pos: readonly [number, number, number],
        target: readonly [number, number, number],
        upVec: readonly [number, number, number] | undefined,
        rollVal: number,
        explicitFlag: boolean | undefined
      ): boolean => {
        if (explicitFlag === true) return true;
        if (explicitFlag === false) return false;
        if ((upVec as { __cinemaRigPreRolled?: boolean } | undefined)?.__cinemaRigPreRolled === true) return true;
        if (!upVec || !Number.isFinite(rollVal) || Math.abs(rollVal) <= 1e-7) return false;
        const norm = (x: number, y: number, z: number, fb: [number, number, number]): [number, number, number] => {
          const l = Math.hypot(x, y, z);
          return l > 1e-7 ? [x / l, y / l, z / l] : fb;
        };
        const fwd = norm(target[0] - pos[0], target[1] - pos[1], target[2] - pos[2], [0, 0, -1]);
        const d = upVec[0] * fwd[0] + upVec[1] * fwd[1] + upVec[2] * fwd[2];
        const ux = upVec[0] - fwd[0] * d;
        const uy = upVec[1] - fwd[1] * d;
        const uz = upVec[2] - fwd[2] * d;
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
        const cr = Math.cos(rollVal);
        const sr = Math.sin(rollVal);
        const diff = Math.hypot(
          uNorm[0] - (-r0[0] * sr + u0[0] * cr),
          uNorm[1] - (-r0[1] * sr + u0[1] * cr),
          uNorm[2] - (-r0[2] * sr + u0[2] * cr)
        );
        const angMod = Math.abs((((rollVal + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) - Math.PI);
        const tol = Math.min(1e-4, Math.max(1e-7, angMod * 0.05));
        return diff <= tol;
      };
      const curPreRolled = curHasValidUp && isParticleCameraUpPreRolled(
        camera.pos, camera.target, upCur, camera.roll ?? 0, camera.upPreRolled
      );
      const prevPreRolled = prevHasValidUp && (
        cPrev.up
          ? isParticleCameraUpPreRolled(cPrev.pos, cPrev.target, cPrev.up, cPrev.roll ?? 0, cPrev.upPreRolled)
          : curPreRolled
      );
      const effRollCur = curPreRolled ? 0 : (camera.roll ?? 0);
      const effRollPre = prevCamera ? (prevPreRolled ? 0 : (cPrev.roll ?? 0)) : effRollCur;
      gl.uniform3f(
        uCamUpLoc,
        upCur ? lerpv(upPre![0], upCur[0]) : 0,
        upCur ? lerpv(upPre![1], upCur[1]) : 0,
        upCur ? lerpv(upPre![2], upCur[2]) : 0
      );
      gl.uniform1f(uFovLoc, lerpv(cPrev.fov, camera.fov));
      gl.uniform1f(uRollLoc, lerpv(effRollPre, effRollCur));
      gl.uniform1f(uDefocusLoc, lerpv(cPrev.defocus, camera.defocus));
      gl.uniform1f(uFocusDistLoc, camera.focusDistance ?? 0);
      gl.uniform1f(uApertureLoc, camera.aperture ?? 0);

      // Pass 1: 主体实心核（开启硬件 Z-Buffer 深度测试）
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(sub === 0 ? gl.LESS : gl.LEQUAL);
      gl.depthMask(sub === 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1i(uPass, 0);
      gl.drawArrays(gl.POINTS, 0, particleCount);

      // Pass 2: 星雾飘带与 50mm f/1.2 光学光斑
      gl.depthMask(false);
      if (backgroundTone === 'dark') {
        gl.blendFunc(gl.ONE, gl.ONE);
      } else {
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }
      gl.uniform1i(uPass, 1);
      gl.drawArrays(gl.POINTS, 0, particleCount);
    }
    gl.depthMask(true);
    gl.flush();
    if (gl.isContextLost() || contextLostRef.current) {
      glRef.current = null;
      contextLostRef.current = true;
      return waitForContextRestore('ParticleSculptureCanvas lost WebGL2 context mid-frame');
    }
    if (pendingRestoreHandleRef.current !== null) {
      gl.finish();
      releasePendingRestore();
    }
    return undefined;
  }, [
    data,
    particleCount,
    camera,
    palette,
    backgroundTone,
    pointLight,
    windStrength,
    coalesce,
    ascend,
    lowerMistRange,
    pointScale,
    morphTargetData,
    morphProgress,
    morphSwirl,
    morphWindDir,
    exposure,
    closeupDamp,
    highlightKnee,
    auraOpacity,
    terrainDepth,
    shutterAngleDeg,
    prevCamera,
    shutterSamples,
    quality,
    sec,
    renderW,
    renderH,
    contextEpoch,
  ]);

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', opacity, zIndex }}>
      <canvas ref={canvasRef} width={renderW} height={renderH} style={{ width: '100%', height: '100%', display: 'block' }} />
    </AbsoluteFill>
  );
};

export interface ImageDraftRgbaFrame {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface UseImageDraftPointCloudOptions {
  /** 解码采样最长边像素上限（默认 512，防止 4K 参考图全像素扫描拖慢首帧） */
  maxDimension?: number;
  /** 当构建参数（如 fidelity / starfield）变化时更新此键即可触发重算，且避免内联回调导致死循环 */
  cacheKey?: string;
  /** 超时兜底毫秒数（默认 5000，确保异常图片绝不卡死 delayRender） */
  timeoutMs?: number;
}

/**
 * Remotion 并发安全参考底稿加载 Hook（零兄弟依赖，可直接搭配 PointCloudFigurePresets.buildPointCloudBufferFromImageData）：
 * - 每次加载独立持有局部 delayRender 锁与超时计时器，切换底稿时自动解绑旧监听，杜绝旧图迟到回调误放行新图；
 * - 自动按 maxDimension 等比缩放至轻量化离屏 Canvas 提取 RGBA，兼顾轮廓锐度与构建速度。
 */
export function useImageDraftPointCloud(
  src: string | null | undefined,
  buildBuffer: (frame: ImageDraftRgbaFrame) => Float32Array,
  options: UseImageDraftPointCloudOptions = {}
): Float32Array | null {
  const { maxDimension = 512, cacheKey = '', timeoutMs = 5000 } = options;
  const [state, setState] = useState<{ buffer: Float32Array | null; completedSeq: number }>({
    buffer: null,
    completedSeq: 0,
  });
  const builderRef = useRef(buildBuffer);
  builderRef.current = buildBuffer;
  const seqCounterRef = useRef(0);
  const pendingReleasesRef = useRef<Map<number, () => void>>(new Map());

  const releaseSeq = useCallback((seqId: number) => {
    const fn = pendingReleasesRef.current.get(seqId);
    if (fn) {
      pendingReleasesRef.current.delete(seqId);
      fn();
    }
  }, []);

  useEffect(() => {
    const locks = pendingReleasesRef.current;
    return () => {
      for (const fn of Array.from(locks.values())) {
        fn();
      }
      locks.clear();
    };
  }, []);

  useEffect(() => {
    if (!src || typeof document === 'undefined' || typeof Image === 'undefined') {
      setState((s) => (s.buffer === null ? s : { buffer: null, completedSeq: 0 }));
      return;
    }

    const mySeq = ++seqCounterRef.current;
    let cancelled = false;
    let released = false;
    const handle = delayRender(`useImageDraftPointCloud#${mySeq}: ${src}`);
    const timeoutDelay = Math.max(500, timeoutMs);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const img = new Image();
    img.crossOrigin = 'anonymous';

    const releaseOwn = () => {
      if (released) return;
      released = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pendingReleasesRef.current.delete(mySeq);
      continueRender(handle);
    };
    pendingReleasesRef.current.set(mySeq, releaseOwn);

    timer = setTimeout(() => {
      if (cancelled || released) return;
      cancelled = true;
      img.onload = null;
      img.onerror = null;
      const errMsg = `[ParticleSculptureCanvas] useImageDraftPointCloud timed out after ${timeoutDelay}ms loading '${src}'`;
      console.warn(errMsg);
      setState((s) => (s.buffer === null && s.completedSeq === 0 ? s : { buffer: null, completedSeq: 0 }));
      try {
        cancelRender(new Error(errMsg));
      } catch {
        // ignore cancelRender unavailability outside Remotion render
      }
      releaseOwn();
    }, timeoutDelay);

    img.onload = () => {
      if (cancelled) {
        releaseOwn();
        return;
      }
      try {
        const natW = Math.max(1, img.naturalWidth || img.width);
        const natH = Math.max(1, img.naturalHeight || img.height);
        const scale = Math.min(1, Math.max(32, maxDimension) / Math.max(natW, natH));
        const w = Math.max(2, Math.round(natW * scale));
        const h = Math.max(2, Math.round(natH * scale));
        const cvs = document.createElement('canvas');
        cvs.width = w;
        cvs.height = h;
        const ctx = cvs.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.clearRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const rgba = ctx.getImageData(0, 0, w, h).data;
          const nextBuf = builderRef.current({ width: w, height: h, rgba });
          if (!cancelled) {
            setState({ buffer: nextBuf, completedSeq: mySeq });
            return;
          }
        } else if (!cancelled) {
          const errMsg = `[ParticleSculptureCanvas] useImageDraftPointCloud failed to acquire 2D canvas context for '${src}'`;
          console.error(errMsg);
          setState((s) => (s.buffer === null ? s : { buffer: null, completedSeq: 0 }));
          try {
            cancelRender(new Error(errMsg));
          } catch {
            // ignore cancelRender unavailability outside Remotion render
          }
        }
      } catch (err) {
        const errMsg = `[ParticleSculptureCanvas] useImageDraftPointCloud failed extracting pixels from '${src}': ${err instanceof Error ? err.message : String(err)}`;
        console.error(errMsg);
        if (!cancelled) {
          setState((s) => (s.buffer === null ? s : { buffer: null, completedSeq: 0 }));
          try {
            cancelRender(new Error(errMsg));
          } catch {
            // ignore cancelRender unavailability outside Remotion render
          }
        }
      }
      releaseOwn();
    };
    img.onerror = () => {
      if (cancelled) {
        releaseOwn();
        return;
      }
      const errMsg = `[ParticleSculptureCanvas] useImageDraftPointCloud failed to load image '${src}'`;
      console.error(errMsg);
      setState((s) => (s.buffer === null ? s : { buffer: null, completedSeq: 0 }));
      try {
        cancelRender(new Error(errMsg));
      } catch {
        // ignore cancelRender unavailability outside Remotion render
      }
      releaseOwn();
    };
    img.src = src;

    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
      releaseOwn();
    };
  }, [src, maxDimension, cacheKey, timeoutMs]);

  useEffect(() => {
    if (state.completedSeq > 0) {
      releaseSeq(state.completedSeq);
    }
  }, [state.completedSeq, releaseSeq]);

  return state.buffer;
}
