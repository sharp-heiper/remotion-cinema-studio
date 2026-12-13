import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AbsoluteFill, cancelRender, continueRender, delayRender, useCurrentFrame, useVideoConfig } from 'remotion';
import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';

/**
 * 纯码影业 · Three.js 统一真 3D 舞台 + 实时阴影 + 同深度缓冲星尘火星 + 自定义 GLSL 电影后期引擎（ThreeCinemaStage v3.23.1）
 *
 * 核心能力与工程特性：
 * - 零 `@react-three/fiber` / `@remotion/three` 锁版耦合，仅依赖官方 `three` + `@types/three`，兼容任意 React 19.x 与 Remotion `^4.0.424`；
 * - 与 `CinemaCameraRig` 亚像素（`< 0.01px`）透视矩阵严格锁定（支持任意俯仰/横滚 `roll`、光学虚焦 `defocus`、极点防翻转与 16:9 / 9:16 / 1:1 / 21:9 全画幅）；
 * - 真 `.glb`/`.gltf` 模型异步加载 + 帧序号锁定 `delayRender`（L09 零首帧空白竞态）+ `AnimationMixer.setTime()` 无状态逐帧确定性骨骼/形变采样；
 * - 内置 6 套雕塑级 PBR 材质预设（青铜鎏金 `'aged-bronze'`、暖砂岩 `'warm-sandstone'`、黑曜金 `'obsidian-gold'` 等），白模 `.glb` 一键化为纪念碑级立体群像；
 * - 内置 `PCFShadowMap` 软阴影、无缝连续法线山洞/碑台布景、多层体积舔动火舌篝火（实时照亮人物侧脸并投射岩壁阴影）与同深度缓冲 3D 火星/星尘遮挡；
 * - 内置 HDR FBO + 硬件深度纹理（`DepthTexture`）自定义 GLSL 后期管线：
 *   1. `'aces-bloom'`      ：ACES Filmic 电影影调 + 阈值双环 Kawase 柔光泛光 + 胶片微颗粒；
 *   2. `'stardust-relief'` ：屏幕空间深度/法线脊线检测，令真 3D 模型轮廓与受光折面绽放微米鎏金星尘，同时保留实心立体暗部与投射阴影；
 *   3. `'eastern-ink'`     ：线性深度水墨飞白勾边 + 远景宣纸留白晕染 + 高热火源朱砂护色，一键呈现国风三维水墨电影质感；
 * - 配合 `<CinemaShot>` 切镜卸载时自动销毁全部几何/材质/纹理/阴影贴图/FBO 并调用 `forceContextLoss()` 立即归还 WebGL2 上下文。
 */

export type ThreeVec3 = readonly [number, number, number];

export interface ThreeCinemaCameraInput {
  pos: ThreeVec3;
  target: ThreeVec3;
  up?: ThreeVec3;
  /** 与 CinemaCameraRig 一致的垂直焦距标尺 cot(fovY / 2)，默认 1.55 */
  fov?: number;
  /** 横滚角（弧度），当未显式传入已含 roll 的 up 向量时自动绕视线轴旋转 */
  roll?: number;
  /** 可 JSON 序列化的预滚转标记（为 true 时表示 up 已含 roll，不重复叠加横滚） */
  upPreRolled?: boolean;
  /** 光学虚焦散景程度 0..1（无缝承接 CinemaCameraRig.evaluateCameraRig 的 defocus 输出） */
  defocus?: number;
  near?: number;
  far?: number;
}

export type ThreeMaterialPreset =
  | 'keep'
  | 'aged-bronze'
  | 'warm-sandstone'
  | 'obsidian-gold'
  | 'jade-celadon'
  | 'matte-clay';

export type ThreePostProcessStyle =
  | 'aces-bloom'
  | 'stardust-relief'
  | 'eastern-ink'
  | 'none';

export type ThreeProceduralSetKind =
  | 'none'
  | 'rocky-cave'
  | 'monument-plaza';

export interface ThreeModelSpec {
  /** 模型唯一键（省略时默认取 `${src}#${index}`） */
  id?: string;
  /** `.glb` / `.gltf` 路径（支持 `staticFile('models/hero.glb')`、`data:model/gltf-binary;base64,...` 或 URL） */
  src: string;
  position?: ThreeVec3;
  /** 欧拉角 XYZ（弧度） */
  rotation?: ThreeVec3;
  /** 统一缩放倍率或三轴缩放 */
  scale?: number | ThreeVec3;
  /** 是否自动将模型底部居中对齐至局部原点 `(0, 0, 0)` 并归一化高度为 `normalizeHeight`（默认 false） */
  normalizeHeight?: number;
  /** 材质风格覆写（默认 `'keep'` 保留模型自带 PBR 贴图；白模推荐 `'aged-bronze'` 或 `'warm-sandstone'`） */
  materialPreset?: ThreeMaterialPreset;
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** 骨骼/关键帧动画索引或名称（配合 `animationTimeSec` 逐帧确定性驱动） */
  clipIndex?: number;
  clipName?: string;
  animationTimeSec?: number;
  visible?: boolean;
}

export interface ThreeLightSpec {
  kind: 'ambient' | 'hemisphere' | 'directional' | 'point' | 'spot';
  color?: string | ThreeVec3;
  groundColor?: string | ThreeVec3;
  intensity?: number;
  position?: ThreeVec3;
  target?: ThreeVec3;
  distance?: number;
  decay?: number;
  angleRad?: number;
  penumbra?: number;
  castShadow?: boolean;
  shadowMapSize?: number;
  shadowBias?: number;
}

export interface ThreeCampfireSpec {
  enabled?: boolean;
  position?: ThreeVec3;
  scale?: number;
  intensity?: number;
  color?: ThreeVec3;
  distance?: number;
  flickerSpeed?: number;
  castShadow?: boolean;
  seed?: number;
}

export interface ThreeEmberFieldSpec {
  enabled?: boolean;
  mode?: 'campfire-embers' | 'ambient-stardust';
  count?: number;
  origin?: ThreeVec3;
  span?: ThreeVec3;
  riseSpeed?: number;
  turbulence?: number;
  pointScale?: number;
  colorCore?: ThreeVec3;
  colorEdge?: ThreeVec3;
  opacity?: number;
  seed?: number;
}

export interface ThreeStageFrameContext {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  sec: number;
  frame: number;
  fps: number;
  width: number;
  height: number;
  userGroup: THREE.Group;
  loadedModels: ReadonlyMap<string, THREE.Object3D>;
}

export interface ThreeCinemaStageProps {
  camera: ThreeCinemaCameraInput;
  models?: readonly ThreeModelSpec[];
  lights?: readonly ThreeLightSpec[];
  proceduralSet?: ThreeProceduralSetKind;
  proceduralSetScale?: number;
  proceduralSetSeed?: number;
  campfire?: ThreeCampfireSpec;
  embers?: ThreeEmberFieldSpec;
  backgroundColor?: string | ThreeVec3;
  /** 指数体积雾密度（默认 0.095；传 0 关闭） */
  fogDensity?: number;
  fogColor?: string | ThreeVec3;
  postProcess?: ThreePostProcessStyle;
  /** 曝光增益（默认 1.08） */
  exposure?: number;
  /** 泛光强度（默认 0.46） */
  bloomIntensity?: number;
  /** 泛光提取阈值（默认 0.68） */
  bloomThreshold?: number;
  /** `'stardust-relief'` 鎏金星尘脊线强度 或 `'eastern-ink'` 焦墨勾边浓度（0..2，默认 1.0） */
  styleStrength?: number;
  /** 暗角强度（0..1，默认 0.28） */
  vignette?: number;
  /** 确定性胶片颗粒强度（0..0.15，默认 0.018） */
  filmGrain?: number;
  /** 光学虚焦散景覆盖（0..1，未传时自动读取 camera.defocus） */
  defocus?: number;
  quality?: 'final' | 'preview';
  /** 可选本地自托管 Draco 解码器目录（如 `staticFile('draco/')`；不依赖外网 CDN） */
  dracoDecoderPath?: string;
  /** 用户自定义一次性构建回调（返回值若是清理函数将在卸载时调用） */
  onSetup?: (ctx: Omit<ThreeStageFrameContext, 'sec' | 'frame'>) => void | (() => void);
  /** 用户自定义逐帧同步确定性更新回调（在 `renderer.render` 之前同步调用） */
  onFrame?: (ctx: ThreeStageFrameContext) => void;
  style?: React.CSSProperties;
  zIndex?: number;
}

export const THREE_EMBER_VERT = `#version 300 es
precision highp float;

in vec3 position;
in vec4 a_meta; // x: size, y: phase, z: radialSeed, w: kind(0=ember, 1=stardust)

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float u_time;
uniform float u_mode; // 0 = campfire-embers, 1 = ambient-stardust
uniform vec3 u_origin;
uniform vec3 u_span;
uniform float u_riseSpeed;
uniform float u_turbulence;
uniform float u_pointScale;
uniform float u_viewportH;

out float v_alpha;
out float v_heat;
out float v_seed;

void main() {
  float seed = a_meta.y;
  float rSeed = a_meta.z;
  vec3 worldPos = position;

  if (u_mode < 0.5) {
    float life = fract(seed + u_time * u_riseSpeed * (0.55 + 0.75 * rSeed));
    float h = life * u_span.y;
    float ConeExpand = 0.16 + life * 1.15;
    float swirlAng = seed * 6.2831853 + u_time * (1.35 + rSeed * 1.2) + life * 4.2;
    float rad = (0.04 + 0.46 * pow(rSeed, 0.7)) * ConeExpand;
    float gustX = sin(u_time * 1.9 + seed * 17.3 + h * 2.6) * u_turbulence * (0.15 + life * 0.85);
    float gustZ = cos(u_time * 1.5 + seed * 13.1 + h * 2.2) * u_turbulence * (0.15 + life * 0.85);
    worldPos = u_origin + vec3(
      cos(swirlAng) * rad * u_span.x + gustX,
      h,
      sin(swirlAng) * rad * u_span.z + gustZ
    );
    float fadeIn = smoothstep(0.0, 0.10, life);
    float fadeOut = 1.0 - smoothstep(0.62, 1.0, life);
    float flicker = 0.68 + 0.32 * sin(u_time * 14.0 + seed * 43.0);
    v_alpha = fadeIn * fadeOut * flicker;
    v_heat = clamp(1.0 - life * 0.78 + 0.18 * rSeed, 0.0, 1.0);
  } else {
    vec3 drift = vec3(
      sin(u_time * 0.42 + seed * 19.7) * u_turbulence * 0.24,
      fract(position.y + u_time * u_riseSpeed * 0.12) * u_span.y - u_span.y * 0.5,
      cos(u_time * 0.36 + rSeed * 23.1) * u_turbulence * 0.24
    );
    worldPos = u_origin + vec3(position.x * u_span.x + drift.x, drift.y, position.z * u_span.z + drift.z);
    float tw = 0.52 + 0.48 * sin(u_time * (2.6 + rSeed * 3.4) + seed * 31.4);
    v_alpha = tw;
    v_heat = 0.45 + 0.55 * rSeed;
  }

  v_seed = seed;
  vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
  gl_Position = projectionMatrix * mvPos;
  float dist = max(0.35, -mvPos.z);
  float px = a_meta.x * u_pointScale * (u_viewportH / 1080.0) * (2.4 / dist);
  gl_PointSize = clamp(px, 1.2, 42.0);
}
`;

export const THREE_EMBER_FRAG = `#version 300 es
precision highp float;

uniform vec3 u_colorCore;
uniform vec3 u_colorEdge;
uniform float u_opacity;

in float v_alpha;
in float v_heat;
in float v_seed;

out vec4 fragColor;

void main() {
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(uv, uv);
  if (r2 > 1.0) discard;
  float r = sqrt(r2);
  float pinCore = exp(-r2 * 10.5);
  float softHalo = exp(-r2 * 2.8) * (1.0 - smoothstep(0.55, 1.0, r));
  vec3 col = mix(u_colorEdge, u_colorCore, clamp(pinCore * 0.85 + v_heat * 0.45, 0.0, 1.0));
  float energy = (pinCore * 1.35 + softHalo * 0.65) * v_alpha * u_opacity;
  fragColor = vec4(col * energy, clamp(energy, 0.0, 1.0));
}
`;

export const THREE_FLAME_VERT = `#version 300 es
precision highp float;

in vec3 position;
in vec2 uv;

uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform float u_time;
uniform float u_phase;

out vec2 v_uv;

void main() {
  v_uv = uv;
  vec3 p = position;
  float h = clamp(uv.y, 0.0, 1.0);
  p.x += sin(u_time * 6.4 + u_phase + h * 4.2) * 0.036 * h * h;
  p.z += cos(u_time * 5.3 + u_phase * 1.7 + h * 3.6) * 0.026 * h * h;
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(p, 1.0);
}
`;

export const THREE_FLAME_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;

uniform float u_time;
uniform float u_phase;
uniform float u_flicker;

out vec4 fragColor;

void main() {
  float x = (v_uv.x - 0.5) * 2.0;
  float y = clamp(v_uv.y, 0.0, 1.0);

  // 多股向上舔动的有机火舌湍流，彻底消除几何圆锥硬折边
  float wisp1 = sin(y * 7.5 - u_time * 8.6 + u_phase) * 0.22 * pow(y, 0.85);
  float wisp2 = sin(y * 14.0 - u_time * 13.2 + u_phase * 2.3 + x * 2.4) * 0.12 * y;
  float wisp3 = cos(y * 21.0 - u_time * 17.5 - u_phase * 1.4) * 0.07 * y * y;
  float cx = x + wisp1 + wisp2 + wisp3;

  // 水滴形火舌包络：底部柔和收拢、中腰饱满、焰尖丝状消散
  float widthEnv = sin(clamp(pow(y, 0.58), 0.02, 0.99) * 3.14159265) * (1.05 - 0.42 * y);
  float normX = abs(cx) / max(0.08, widthEnv * 0.76);
  float fork = 0.82 + 0.18 * sin(x * 9.0 + y * 6.0 - u_time * 9.5 + u_phase);
  float body = exp(-normX * normX * 2.75) * (1.0 - smoothstep(0.16, 1.16, normX * fork));
  float vertFade = smoothstep(0.0, 0.15, y) * (1.0 - smoothstep(0.50, 0.98, y));
  float intensity = body * vertFade * u_flicker;

  if (intensity < 0.004) discard;

  float coreMask = exp(-normX * normX * 6.8) * (1.0 - smoothstep(0.14, 0.70, y));
  vec3 colOuter = vec3(0.95, 0.26, 0.04);
  vec3 colMid = vec3(1.00, 0.62, 0.14);
  vec3 colCore = vec3(1.00, 0.95, 0.76);
  vec3 col = mix(colOuter, colMid, clamp(intensity * 1.35, 0.0, 1.0));
  col = mix(col, colCore, clamp(coreMask * 1.25, 0.0, 1.0));

  fragColor = vec4(col * intensity * 1.25, clamp(intensity, 0.0, 1.0));
}
`;

export const THREE_POST_QUAD_VERT = `#version 300 es
precision highp float;

in vec3 position;
in vec2 uv;

out vec2 v_uv;

void main() {
  v_uv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const THREE_POST_BLUR_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;

uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_threshold;
uniform float u_pass; // 0 = extract+ring1, 1 = ring2

out vec4 fragColor;

vec3 extractBright(vec3 c, float thresh) {
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float knee = max(0.08, thresh * 0.45);
  float soft = clamp(lum - thresh + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee + 1e-5);
  float contrib = max(soft, lum - thresh) / max(lum, 1e-4);
  return c * clamp(contrib, 0.0, 3.0);
}

void main() {
  float rad = u_pass < 0.5 ? 1.65 : 3.40;
  vec2 d = u_texel * rad;
  vec3 acc = vec3(0.0);
  float wSum = 0.0;

  for (int iy = -1; iy <= 1; iy++) {
    for (int ix = -1; ix <= 1; ix++) {
      float w = (ix == 0 && iy == 0) ? 0.25 : ((ix == 0 || iy == 0) ? 0.125 : 0.0625);
      vec2 sampleUv = clamp(v_uv + vec2(float(ix), float(iy)) * d, vec2(0.001), vec2(0.999));
      vec3 c = texture(u_tex, sampleUv).rgb;
      if (u_pass < 0.5) {
        c = extractBright(c, u_threshold);
      }
      acc += c * w;
      wSum += w;
    }
  }
  fragColor = vec4(acc / max(wSum, 1e-4), 1.0);
}
`;

export const THREE_POST_COMP_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;

uniform sampler2D u_sceneTex;
uniform sampler2D u_bloomTex;
uniform sampler2D u_depthTex;
uniform vec2 u_texel;
uniform vec2 u_resolution;
uniform float u_near;
uniform float u_far;
uniform float u_time;
uniform float u_style; // 0 = aces-bloom, 1 = stardust-relief, 2 = eastern-ink, 3 = none
uniform float u_exposure;
uniform float u_bloomIntensity;
uniform float u_styleStrength;
uniform float u_vignette;
uniform float u_filmGrain;
uniform float u_defocus;

out vec4 fragColor;

float linearViewZ(float rawD) {
  float zNdc = rawD * 2.0 - 1.0;
  return (2.0 * u_near * u_far) / max(1e-4, u_far + u_near - zNdc * (u_far - u_near));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec4 baseSample = texture(u_sceneTex, v_uv);
  float defocusAmt = clamp(u_defocus, 0.0, 1.0);
  if (defocusAmt > 0.001) {
    vec2 coc = u_texel * (1.2 + defocusAmt * 9.0);
    vec3 blurAcc = baseSample.rgb * 0.20;
    blurAcc += texture(u_sceneTex, clamp(v_uv + coc * vec2( 1.000,  0.000), vec2(0.001), vec2(0.999))).rgb * 0.10;
    blurAcc += texture(u_sceneTex, clamp(v_uv + coc * vec2( 0.707,  0.707), vec2(0.001), vec2(0.999))).rgb * 0.10;
    blurAcc += texture(u_sceneTex, clamp(v_uv + coc * vec2( 0.000,  1.000), vec2(0.001), vec2(0.999))).rgb * 0.10;
    blurAcc += texture(u_sceneTex, clamp(v_uv + coc * vec2(-0.707,  0.707), vec2(0.001), vec2(0.999))).rgb * 0.10;
    blurAcc += texture(u_sceneTex, clamp(v_uv + coc * vec2(-1.000,  0.000), vec2(0.001), vec2(0.999))).rgb * 0.10;
    blurAcc += texture(u_sceneTex, clamp(v_uv + coc * vec2(-0.707, -0.707), vec2(0.001), vec2(0.999))).rgb * 0.10;
    blurAcc += texture(u_sceneTex, clamp(v_uv + coc * vec2( 0.000, -1.000), vec2(0.001), vec2(0.999))).rgb * 0.10;
    blurAcc += texture(u_sceneTex, clamp(v_uv + coc * vec2( 0.707, -0.707), vec2(0.001), vec2(0.999))).rgb * 0.10;
    baseSample.rgb = mix(baseSample.rgb, blurAcc, defocusAmt);
  }
  vec3 hdr = baseSample.rgb * u_exposure;
  vec3 bloom = texture(u_bloomTex, v_uv).rgb * u_bloomIntensity;

  if (u_style > 2.5) {
    fragColor = vec4(clamp(hdr, 0.0, 1.0), 1.0);
    return;
  }

  float rawDepthCenter = texture(u_depthTex, v_uv).r;
  float viewZC = linearViewZ(rawDepthCenter);
  float vZL = linearViewZ(texture(u_depthTex, clamp(v_uv - vec2(u_texel.x * 1.5, 0.0), vec2(0.001), vec2(0.999))).r);
  float vZR = linearViewZ(texture(u_depthTex, clamp(v_uv + vec2(u_texel.x * 1.5, 0.0), vec2(0.001), vec2(0.999))).r);
  float vZD = linearViewZ(texture(u_depthTex, clamp(v_uv - vec2(0.0, u_texel.y * 1.5), vec2(0.001), vec2(0.999))).r);
  float vZU = linearViewZ(texture(u_depthTex, clamp(v_uv + vec2(0.0, u_texel.y * 1.5), vec2(0.001), vec2(0.999))).r);
  float sharpness = 1.0 - defocusAmt * 0.72;
  float depthEdge = clamp(length(vec2(vZR - vZL, vZU - vZD)) / max(0.35, viewZC * 0.16), 0.0, 1.0) * sharpness;

  vec3 cL = texture(u_sceneTex, clamp(v_uv - vec2(u_texel.x, 0.0), vec2(0.001), vec2(0.999))).rgb;
  vec3 cR = texture(u_sceneTex, clamp(v_uv + vec2(u_texel.x, 0.0), vec2(0.001), vec2(0.999))).rgb;
  vec3 cD = texture(u_sceneTex, clamp(v_uv - vec2(0.0, u_texel.y), vec2(0.001), vec2(0.999))).rgb;
  vec3 cU = texture(u_sceneTex, clamp(v_uv + vec2(0.0, u_texel.y), vec2(0.001), vec2(0.999))).rgb;
  float lL = dot(cL, vec3(0.299, 0.587, 0.114));
  float lR = dot(cR, vec3(0.299, 0.587, 0.114));
  float lD = dot(cD, vec3(0.299, 0.587, 0.114));
  float lU = dot(cU, vec3(0.299, 0.587, 0.114));
  float lumaEdge = clamp(length(vec2(lR - lL, lU - lD)) * 2.8, 0.0, 1.0) * sharpness;
  // 自发光高热火舌/火星掩码：避免后期的脊线或焦墨在柔边火焰上勾出硬框
  float selfFlameMask = clamp((max(hdr.r, max(hdr.g, hdr.b)) - 0.72) * 0.85, 0.0, 1.0) * clamp((hdr.r - hdr.b) * 1.15, 0.0, 1.0);

  vec3 composed = hdr + bloom;

  if (u_style > 0.5 && u_style < 1.5) {
    // 'stardust-relief': 实心 3D 青铜暗芯 + 受光脊线微米鎏金星尘闪光
    float skyMask = 1.0 - smoothstep(0.9995, 0.99995, rawDepthCenter);
    float fgMask = skyMask * (1.0 - smoothstep(u_far * 0.72, u_far * 0.96, viewZC)) * (1.0 - selfFlameMask * 0.85);
    vec2 cell = floor(v_uv * u_resolution * 0.55);
    float sparkSeed = hash12(cell);
    float twinkle = 0.55 + 0.45 * sin(u_time * 3.6 + sparkSeed * 37.7);
    float microPin = smoothstep(0.42, 0.96, sparkSeed) * twinkle;
    float ridge = clamp(depthEdge * 0.88 + lumaEdge * 0.65, 0.0, 1.0) * fgMask;
    float litSurface = smoothstep(0.04, 0.52, dot(hdr, vec3(0.333))) * fgMask;
    vec3 goldDust = mix(vec3(0.86, 0.62, 0.28), vec3(1.0, 0.91, 0.68), microPin);
    composed += goldDust * (ridge * (0.55 + 0.95 * microPin) + litSurface * microPin * 0.22) * u_styleStrength;
  } else if (u_style >= 1.5 && u_style < 2.5) {
    // 'eastern-ink': 宣纸留白底韵 + 线性视距焦墨飞白勾勒 + 近中景淡墨皴擦 + 火舌朱砂护色
    vec3 paperWarm = vec3(0.93, 0.90, 0.84);
    vec3 inkCharcoal = vec3(0.08, 0.09, 0.11);
    float lum = clamp(dot(acesFilm(hdr), vec3(0.299, 0.587, 0.114)), 0.0, 1.0);
    float brushGrain = hash12(floor(v_uv * u_resolution * 0.42));
    // 远景（>3.4m 洞壁/远山/天空）自然化入宣纸水墨留白，近景主体保留浓淡墨层次
    float fgPresence = 1.0 - smoothstep(3.15, 5.20, viewZC);
    float mistFade = smoothstep(3.35, 6.20, viewZC);
    float shadeInk = (1.0 - smoothstep(0.03, 0.46, lum)) * 0.58 * fgPresence;
    float stroke = clamp((depthEdge * 1.18 + lumaEdge * 0.78) * (0.72 + 0.50 * brushGrain) * u_styleStrength, 0.0, 1.0) * (1.0 - mistFade * 0.72);
    float totalInk = clamp(max(shadeInk, stroke * 0.92), 0.0, 0.95) * (1.0 - selfFlameMask * 0.90);
    vec3 inkFinal = mix(paperWarm, inkCharcoal, totalInk);
    // 保留高热源（如篝火/提灯朱砂点染）的克制暖意与自发光通透感
    float warmAccent = clamp((hdr.r - hdr.b) * 0.72, 0.0, 0.85) * (1.0 - mistFade * 0.65);
    inkFinal = mix(inkFinal, vec3(0.86, 0.36, 0.16), clamp(warmAccent * 0.58 + selfFlameMask * 0.52, 0.0, 0.88));
    composed = inkFinal;
  }

  vec3 mapped = (u_style >= 1.5 && u_style < 2.5) ? clamp(composed, 0.0, 1.0) : acesFilm(composed);

  if (u_vignette > 0.001) {
    vec2 centered = (v_uv - 0.5) * vec2(1.12, 1.0);
    float vig = 1.0 - u_vignette * smoothstep(0.22, 0.88, dot(centered, centered) * 1.65);
    mapped *= clamp(vig, 0.0, 1.0);
  }

  if (u_filmGrain > 0.0005) {
    float g = hash12(v_uv * u_resolution + vec2(fract(u_time * 7.13) * 131.0, fract(u_time * 5.71) * 97.0)) - 0.5;
    mapped = clamp(mapped + g * u_filmGrain, 0.0, 1.0);
  }

  fragColor = vec4(mapped, 1.0);
}
`;

function stripGlsl3Directive(glsl: string): string {
  return glsl.replace(/^\s*#version\s+300\s+es\s*\r?\n/, '');
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toThreeColor(input: string | ThreeVec3 | undefined, fallbackHex: string): THREE.Color {
  if (!input) return new THREE.Color(fallbackHex);
  if (typeof input === 'string') return new THREE.Color(input);
  return new THREE.Color(input[0], input[1], input[2]);
}

function computeDefaultUnrolledRigBasis(fwd: ThreeVec3): { right0: ThreeVec3; up0: ThreeVec3 } {
  const normVec = (x: number, y: number, z: number, fallback: ThreeVec3 = [0, 1, 0]): ThreeVec3 => {
    const l = Math.hypot(x, y, z);
    return l > 1e-7 ? [x / l, y / l, z / l] : fallback;
  };
  const ay = Math.abs(fwd[1]);
  const t = Math.max(0, Math.min(1, (ay - 0.85) / 0.145));
  const tPole = t * t * (3 - 2 * t);
  const hMax = Math.max(Math.abs(fwd[0]), Math.abs(fwd[2]));
  const hLen = Math.hypot(fwd[0], fwd[2]);
  const poleSign = fwd[1] <= 0 ? 1 : -1;
  const poleX = hMax > 1e-12 ? poleSign * (fwd[0] / hLen) : 0;
  const poleZ = hMax > 1e-12 ? poleSign * (fwd[2] / hLen) : (fwd[1] <= 0 ? -1 : 1);
  const refUp = normVec(poleX * tPole, 1 - tPole, poleZ * tPole, [0, 1, 0]);
  let rx0 = fwd[1] * refUp[2] - fwd[2] * refUp[1];
  let ry0 = fwd[2] * refUp[0] - fwd[0] * refUp[2];
  let rz0 = fwd[0] * refUp[1] - fwd[1] * refUp[0];
  if (rx0 * rx0 + ry0 * ry0 + rz0 * rz0 < 1e-6) {
    rx0 = 1;
    ry0 = 0;
    rz0 = 0;
  }
  const right0 = normVec(rx0, ry0, rz0, [1, 0, 0]);
  const up0 = normVec(
    right0[1] * fwd[2] - right0[2] * fwd[1],
    right0[2] * fwd[0] - right0[0] * fwd[2],
    right0[0] * fwd[1] - right0[1] * fwd[0],
    [0, 1, 0]
  );
  return { right0, up0 };
}

function isThreeCameraUpPreRolled(
  fwd: ThreeVec3,
  uNorm: ThreeVec3,
  roll: number,
  explicitFlag: boolean | undefined,
  rawUp: ThreeVec3 | undefined
): boolean {
  if (explicitFlag === true) return true;
  if (explicitFlag === false) return false;
  if ((rawUp as { __cinemaRigPreRolled?: boolean } | undefined)?.__cinemaRigPreRolled === true) return true;
  if (!Number.isFinite(roll) || Math.abs(roll) <= 1e-7) return false;
  const def = computeDefaultUnrolledRigBasis(fwd);
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const preUpX = -def.right0[0] * sr + def.up0[0] * cr;
  const preUpY = -def.right0[1] * sr + def.up0[1] * cr;
  const preUpZ = -def.right0[2] * sr + def.up0[2] * cr;
  const diff = Math.hypot(uNorm[0] - preUpX, uNorm[1] - preUpY, uNorm[2] - preUpZ);
  const angMod = Math.abs((((roll + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) - Math.PI);
  const tol = Math.min(1e-4, Math.max(1e-7, angMod * 0.05));
  return diff <= tol;
}

function computeResolvedRigBasis(cam: ThreeCinemaCameraInput): {
  right: ThreeVec3;
  up: ThreeVec3;
  fwd: ThreeVec3;
} {
  const normVec = (x: number, y: number, z: number, fallback: ThreeVec3 = [0, 1, 0]): ThreeVec3 => {
    const l = Math.hypot(x, y, z);
    return l > 1e-7 ? [x / l, y / l, z / l] : fallback;
  };
  const dx = cam.target[0] - cam.pos[0];
  const dy = cam.target[1] - cam.pos[1];
  const dz = cam.target[2] - cam.pos[2];
  const fLen = Math.hypot(dx, dy, dz) || 1;
  const fwd: ThreeVec3 = [dx / fLen, dy / fLen, dz / fLen];

  let right0: ThreeVec3 | null = null;
  let up0: ThreeVec3 | null = null;
  let usedHint = false;
  let hintUpNorm: ThreeVec3 | null = null;

  if (cam.up) {
    const dotFU = fwd[0] * cam.up[0] + fwd[1] * cam.up[1] + fwd[2] * cam.up[2];
    const ux = cam.up[0] - fwd[0] * dotFU;
    const uy = cam.up[1] - fwd[1] * dotFU;
    const uz = cam.up[2] - fwd[2] * dotFU;
    if (Math.hypot(ux, uy, uz) > 1e-5) {
      const un = normVec(ux, uy, uz);
      // 右手系屏幕右轴 right = cross(fwd, up)
      const rx0 = fwd[1] * un[2] - fwd[2] * un[1];
      const ry0 = fwd[2] * un[0] - fwd[0] * un[2];
      const rz0 = fwd[0] * un[1] - fwd[1] * un[0];
      if (Math.hypot(rx0, ry0, rz0) > 1e-5) {
        right0 = normVec(rx0, ry0, rz0, [1, 0, 0]);
        up0 = normVec(
          right0[1] * fwd[2] - right0[2] * fwd[1],
          right0[2] * fwd[0] - right0[0] * fwd[2],
          right0[0] * fwd[1] - right0[1] * fwd[0],
          [0, 1, 0]
        );
        hintUpNorm = up0;
        usedHint = true;
      }
    }
  }

  if (!right0 || !up0) {
    const def = computeDefaultUnrolledRigBasis(fwd);
    right0 = def.right0;
    up0 = def.up0;
  }

  const rawRoll = cam.roll ?? 0;
  const isPreRolled = usedHint && hintUpNorm
    ? isThreeCameraUpPreRolled(fwd, hintUpNorm, rawRoll, cam.upPreRolled, cam.up)
    : false;
  const roll = usedHint && isPreRolled ? 0 : rawRoll;
  if (Math.abs(roll) <= 1e-7) {
    return { right: right0, up: up0, fwd };
  }

  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const right: ThreeVec3 = [
    right0[0] * cr + up0[0] * sr,
    right0[1] * cr + up0[1] * sr,
    right0[2] * cr + up0[2] * sr,
  ];
  const up: ThreeVec3 = [
    up0[0] * cr - right0[0] * sr,
    up0[1] * cr - right0[1] * sr,
    up0[2] * cr - right0[2] * sr,
  ];
  return { right, up, fwd };
}

/**
 * 将 Three.js `PerspectiveCamera` 与插件统一的 `CinemaCameraRig` 6-DOF 状态精确锁定（亚像素级 `< 0.01px` 投影一致）。
 */
export function syncThreeCameraToCinemaRig(
  threeCam: THREE.PerspectiveCamera,
  rigCam: ThreeCinemaCameraInput,
  width: number,
  height: number
): THREE.PerspectiveCamera {
  const fovScale = Math.max(0.2, rigCam.fov ?? 1.55);
  const fovDeg = 2 * Math.atan(1 / fovScale) * (180 / Math.PI);
  threeCam.fov = fovDeg;
  threeCam.aspect = Math.max(1, width) / Math.max(1, height);
  threeCam.near = rigCam.near ?? 0.08;
  threeCam.far = rigCam.far ?? 48.0;
  threeCam.updateProjectionMatrix();

  const basis = computeResolvedRigBasis(rigCam);
  const xAxis = new THREE.Vector3(basis.right[0], basis.right[1], basis.right[2]);
  const yAxis = new THREE.Vector3(basis.up[0], basis.up[1], basis.up[2]);
  const zAxis = new THREE.Vector3(-basis.fwd[0], -basis.fwd[1], -basis.fwd[2]);

  threeCam.matrixAutoUpdate = false;
  threeCam.position.set(rigCam.pos[0], rigCam.pos[1], rigCam.pos[2]);
  threeCam.matrixWorld.makeBasis(xAxis, yAxis, zAxis);
  threeCam.matrixWorld.setPosition(threeCam.position);
  threeCam.matrix.copy(threeCam.matrixWorld);
  threeCam.matrixWorldInverse.copy(threeCam.matrixWorld).invert();
  return threeCam;
}

/**
 * 用同步后的 Three.js `PerspectiveCamera` 将 3D 世界坐标投影至屏幕像素坐标（用于与 `CinemaCameraRig` / 2D HUD 标牌对齐检验）。
 */
export function projectThreeWorldToScreen(
  worldPt: ThreeVec3,
  rigCam: ThreeCinemaCameraInput,
  width: number,
  height: number
): { sx: number; sy: number; ndcZ: number; visible: boolean } {
  const cam = new THREE.PerspectiveCamera();
  syncThreeCameraToCinemaRig(cam, rigCam, width, height);
  const v = new THREE.Vector3(worldPt[0], worldPt[1], worldPt[2]);
  const viewSpace = v.clone().applyMatrix4(cam.matrixWorldInverse);
  const inFront = viewSpace.z < -cam.near;
  v.applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix);
  const sx = (v.x * 0.5 + 0.5) * width;
  const sy = (0.5 - v.y * 0.5) * height;
  const visible = inFront && v.x >= -1.0 && v.x <= 1.0 && v.y >= -1.0 && v.y <= 1.0;
  return { sx, sy, ndcZ: v.z, visible };
}

function createMaterialForPreset(preset: ThreeMaterialPreset): THREE.MeshStandardMaterial | null {
  if (preset === 'keep') return null;
  if (preset === 'aged-bronze') {
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color('#8E6A42'),
      roughness: 0.44,
      metalness: 0.72,
      emissive: new THREE.Color('#1B1107'),
      emissiveIntensity: 0.22,
    });
  }
  if (preset === 'warm-sandstone') {
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color('#B59772'),
      roughness: 0.82,
      metalness: 0.08,
    });
  }
  if (preset === 'obsidian-gold') {
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color('#2A2623'),
      roughness: 0.30,
      metalness: 0.86,
      emissive: new THREE.Color('#3A2810'),
      emissiveIntensity: 0.25,
    });
  }
  if (preset === 'jade-celadon') {
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color('#6E9387'),
      roughness: 0.36,
      metalness: 0.14,
    });
  }
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color('#9C958B'),
    roughness: 0.76,
    metalness: 0.05,
  });
}

function disposeObject3DGpu(root: THREE.Object3D, skipSharedGeometry = false): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!skipSharedGeometry && mesh.geometry) {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    const disposeMat = (m: THREE.Material) => {
      const rec = m as unknown as Record<string, unknown>;
      for (const val of Object.values(rec)) {
        if (val && typeof val === 'object' && (val as THREE.Texture).isTexture && !skipSharedGeometry) {
          (val as THREE.Texture).dispose();
        }
      }
      m.dispose();
    };
    if (Array.isArray(mat)) {
      mat.forEach(disposeMat);
    } else if (mat) {
      disposeMat(mat);
    }
  });
}

function disposeLightsInObject(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const maybeLight = obj as THREE.Light;
    if (maybeLight.isLight && typeof maybeLight.dispose === 'function') {
      maybeLight.dispose();
    }
  });
}

function weldSmoothGeometry(rawGeo: THREE.BufferGeometry): THREE.BufferGeometry {
  const posAttr = rawGeo.attributes.position;
  const vertMap = new Map<string, number>();
  const weldedPos: number[] = [];
  const indices: number[] = [];

  const pushVertex = (vIdx: number): number => {
    const x = posAttr.getX(vIdx);
    const y = posAttr.getY(vIdx);
    const z = posAttr.getZ(vIdx);
    const key = `${Math.round(x * 8192)},${Math.round(y * 8192)},${Math.round(z * 8192)}`;
    const existing = vertMap.get(key);
    if (existing !== undefined) return existing;
    const nextIdx = weldedPos.length / 3;
    weldedPos.push(x, y, z);
    vertMap.set(key, nextIdx);
    return nextIdx;
  };

  if (rawGeo.index) {
    const idxArr = rawGeo.index.array;
    for (let i = 0; i < idxArr.length; i++) {
      indices.push(pushVertex(idxArr[i]));
    }
  } else {
    for (let i = 0; i < posAttr.count; i++) {
      indices.push(pushVertex(i));
    }
  }

  const smoothGeo = new THREE.BufferGeometry();
  smoothGeo.setAttribute('position', new THREE.Float32BufferAttribute(weldedPos, 3));
  smoothGeo.setIndex(indices);
  smoothGeo.computeVertexNormals();
  rawGeo.dispose();
  return smoothGeo;
}

/**
 * 构建 100% 确定性的程序化山洞岩壁或纪念碑台基网格组（自带焊接连续平滑法线与阴影投射/接收，零低模三角棱线）。
 */
export function buildProceduralSetGroup(
  kind: ThreeProceduralSetKind,
  scale = 1,
  seed = 20260808
): THREE.Group {
  const group = new THREE.Group();
  if (kind === 'none') return group;

  const rand = mulberry32(seed);

  if (kind === 'rocky-cave') {
    const rockMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#2C2520'),
      roughness: 0.90,
      metalness: 0.08,
      flatShading: false,
    });
    const floorGeo = new THREE.PlaneGeometry(11.0, 9.5, 48, 42);
    floorGeo.rotateX(-Math.PI / 2);
    const fPos = floorGeo.attributes.position;
    for (let i = 0; i < fPos.count; i++) {
      const x = fPos.getX(i);
      const z = fPos.getZ(i);
      const distCenter = Math.hypot(x * 0.7, z - 0.3);
      const tBasin = Math.min(1, Math.max(0, (distCenter - 1.1) / 2.6));
      const basin = tBasin * tBasin * (3 - 2 * tBasin);
      const undul =
        Math.sin(x * 1.4 + 0.5) * Math.cos(z * 1.3 - 0.3) * 0.11 +
        Math.sin(x * 3.4 - z * 2.7) * 0.038;
      fPos.setY(i, -0.98 + basin * 0.28 + undul);
    }
    floorGeo.computeVertexNormals();
    const floorMesh = new THREE.Mesh(floorGeo, rockMat);
    floorMesh.receiveShadow = true;
    group.add(floorMesh);

    // 后景弧形穹顶山洞岩壁（连续空间谐波起伏 + 顶点焊接，消除 UV 接缝与低模网格线）
    const domePhaseA = rand() * Math.PI * 2;
    const domePhaseB = rand() * Math.PI * 2;
    const rawDomeGeo = new THREE.SphereGeometry(4.85, 44, 28, 0, Math.PI * 2, 0, Math.PI * 0.62);
    const dPos = rawDomeGeo.attributes.position;
    for (let i = 0; i < dPos.count; i++) {
      const vx = dPos.getX(i);
      const vy = dPos.getY(i);
      const vz = dPos.getZ(i);
      const mouthT = Math.min(1, Math.max(0, (vz - 1.05) / 1.15));
      const mouthMask = mouthT * mouthT * (3 - 2 * mouthT);
      const strata =
        Math.sin(vy * 3.6 + vx * 1.1 + domePhaseA) * 0.16 +
        Math.cos(vx * 2.5 - vz * 2.2 + domePhaseB) * 0.14 +
        Math.sin(vz * 3.9 + vy * 2.3) * 0.06;
      const rMul = 1.0 + strata * 0.12 + mouthMask * 0.45;
      dPos.setXYZ(i, vx * rMul * 1.18, vy * 0.78 - 0.35, vz * rMul - 0.85);
    }
    const domeGeo = weldSmoothGeometry(rawDomeGeo);
    const caveWallMat = rockMat.clone();
    caveWallMat.side = THREE.BackSide;
    const domeMesh = new THREE.Mesh(domeGeo, caveWallMat);
    domeMesh.receiveShadow = true;
    group.add(domeMesh);

    // 左右前景与中景错落自然岩台（3 阶细分焊接二十面体，零三角网格折面）
    const boulderConfigs: Array<{ pos: ThreeVec3; rad: ThreeVec3; rotY: number }> = [
      { pos: [-1.45, -0.62, -0.15], rad: [0.68, 0.38, 0.52], rotY: 0.35 },
      { pos: [1.48, -0.58, -0.10], rad: [0.64, 0.42, 0.50], rotY: -0.42 },
      { pos: [-2.25, -0.35, 0.85], rad: [0.55, 0.62, 0.58], rotY: 0.8 },
      { pos: [2.30, -0.30, 0.78], rad: [0.58, 0.68, 0.54], rotY: -0.7 },
      { pos: [0.05, -0.82, -1.65], rad: [1.15, 0.28, 0.55], rotY: 0.12 },
    ];
    for (const cfg of boulderConfigs) {
      const pA = rand() * Math.PI * 2;
      const pB = rand() * Math.PI * 2;
      const rawBGeo = new THREE.IcosahedronGeometry(1.0, 3);
      const bPos = rawBGeo.attributes.position;
      for (let i = 0; i < bPos.count; i++) {
        const bx = bPos.getX(i);
        const by = bPos.getY(i);
        const bz = bPos.getZ(i);
        const crag =
          1.0 +
          Math.sin(bx * 3.4 + by * 2.6 + pA) * 0.12 +
          Math.cos(bz * 3.8 - bx * 2.4 + pB) * 0.08;
        bPos.setXYZ(i, bx * cfg.rad[0] * crag, by * cfg.rad[1] * crag, bz * cfg.rad[2] * crag);
      }
      const bGeo = weldSmoothGeometry(rawBGeo);
      const boulder = new THREE.Mesh(bGeo, rockMat.clone());
      boulder.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
      boulder.rotation.y = cfg.rotY;
      boulder.castShadow = true;
      boulder.receiveShadow = true;
      group.add(boulder);
    }
  } else if (kind === 'monument-plaza') {
    const stoneMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#23262D'),
      roughness: 0.68,
      metalness: 0.22,
    });
    const ground = new THREE.Mesh(new THREE.CylinderGeometry(6.5, 6.8, 0.24, 48), stoneMat);
    ground.position.set(0, -1.08, 0);
    ground.receiveShadow = true;
    group.add(ground);

    const plinth = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.42, 1.55), stoneMat.clone());
    plinth.position.set(0, -0.76, 0);
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    group.add(plinth);
  }

  group.scale.setScalar(scale);
  return group;
}

interface CampfireRigHandles {
  group: THREE.Group;
  light: THREE.PointLight;
  flameCluster: THREE.Group;
  flameMaterials: THREE.RawShaderMaterial[];
  emberBed: THREE.Mesh;
}

function buildCampfireRig(spec: ThreeCampfireSpec): CampfireRigHandles {
  const group = new THREE.Group();
  const pos = spec.position ?? [0, -0.86, 0.42];
  const sc = spec.scale ?? 1.0;
  const seed = spec.seed ?? 20260404;
  const rand = mulberry32(seed);
  group.position.set(pos[0], pos[1], pos[2]);

  const woodMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#241710'),
    roughness: 0.92,
    metalness: 0.04,
    emissive: new THREE.Color('#5A1A05'),
    emissiveIntensity: 0.42,
  });

  const logCount = 5;
  for (let i = 0; i < logCount; i++) {
    const ang = (i / logCount) * Math.PI * 2 + (rand() - 0.5) * 0.28;
    const logGeo = new THREE.CylinderGeometry(0.032 * sc, 0.044 * sc, 0.42 * sc, 10);
    const logMesh = new THREE.Mesh(logGeo, i === 0 ? woodMat : woodMat.clone());
    logMesh.position.set(Math.cos(ang) * 0.085 * sc, 0.045 * sc, Math.sin(ang) * 0.085 * sc);
    logMesh.rotation.z = Math.cos(ang) * 1.12;
    logMesh.rotation.x = Math.sin(ang) * 1.12;
    logMesh.castShadow = Boolean(spec.castShadow ?? true);
    logMesh.receiveShadow = true;
    group.add(logMesh);
  }

  const emberBedMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#FF5A14'),
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const emberBed = new THREE.Mesh(new THREE.SphereGeometry(0.095 * sc, 16, 12), emberBedMat);
  emberBed.scale.set(1.30, 0.30, 1.30);
  emberBed.position.y = 0.025 * sc;
  group.add(emberBed);

  // 4 片交错有机流体的体积火舌面片（高斯柔边 + 多频火苗舔动，零几何圆锥硬边）
  const flameCluster = new THREE.Group();
  flameCluster.position.y = 0.02 * sc;
  const flameMaterials: THREE.RawShaderMaterial[] = [];
  const planeCount = 4;
  for (let i = 0; i < planeCount; i++) {
    const hScale = (0.46 + (i % 2) * 0.07) * sc;
    const wScale = (0.34 + ((i + 1) % 2) * 0.05) * sc;
    const planeGeo = new THREE.PlaneGeometry(wScale, hScale, 8, 18);
    planeGeo.translate(0, hScale * 0.5, 0);
    const fMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: stripGlsl3Directive(THREE_FLAME_VERT),
      fragmentShader: stripGlsl3Directive(THREE_FLAME_FRAG),
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        u_time: { value: 0 },
        u_phase: { value: i * 1.62 + rand() * 0.8 },
        u_flicker: { value: 1.0 },
      },
    });
    const wispMesh = new THREE.Mesh(planeGeo, fMat);
    wispMesh.rotation.y = (i / planeCount) * Math.PI + (rand() - 0.5) * 0.16;
    wispMesh.frustumCulled = false;
    flameCluster.add(wispMesh);
    flameMaterials.push(fMat);
  }
  group.add(flameCluster);

  const col = spec.color ? toThreeColor(spec.color, '#FF8B38') : new THREE.Color('#FF8B38');
  const light = new THREE.PointLight(col, spec.intensity ?? 3.6, spec.distance ?? 7.5, 1.65);
  light.position.set(0, 0.30 * sc, 0);
  if (spec.castShadow ?? true) {
    light.castShadow = true;
    light.shadow.mapSize.set(1024, 1024);
    light.shadow.bias = -0.0008;
    light.shadow.camera.near = 0.08;
    light.shadow.camera.far = spec.distance ?? 7.5;
  }
  group.add(light);

  return { group, light, flameCluster, flameMaterials, emberBed };
}

function buildEmberPoints(spec: ThreeEmberFieldSpec): {
  points: THREE.Points;
  material: THREE.RawShaderMaterial;
} {
  const count = Math.max(8, Math.min(24000, Math.round(spec.count ?? 220)));
  const rand = mulberry32(spec.seed ?? 20260909);
  const positions = new Float32Array(count * 3);
  const meta = new Float32Array(count * 4);

  for (let i = 0; i < count; i++) {
    positions[i * 3] = (rand() - 0.5) * 2.0;
    positions[i * 3 + 1] = rand();
    positions[i * 3 + 2] = (rand() - 0.5) * 2.0;

    meta[i * 4] = 2.6 + Math.pow(rand(), 1.6) * 4.8;
    meta[i * 4 + 1] = rand();
    meta[i * 4 + 2] = rand();
    meta[i * 4 + 3] = spec.mode === 'ambient-stardust' ? 1.0 : 0.0;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('a_meta', new THREE.BufferAttribute(meta, 4));
  // 扩大包围球以防 GPU 顶点着色器位移后被视锥误剔除
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 64.0);

  const cCore = spec.colorCore ?? (spec.mode === 'ambient-stardust' ? [1.0, 0.94, 0.78] : [1.0, 0.92, 0.62]);
  const cEdge = spec.colorEdge ?? (spec.mode === 'ambient-stardust' ? [0.84, 0.62, 0.30] : [1.0, 0.38, 0.08]);
  const origin = spec.origin ?? [0, -0.82, 0.42];
  const span = spec.span ?? (spec.mode === 'ambient-stardust' ? [3.4, 2.4, 2.8] : [0.55, 1.65, 0.55]);

  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: stripGlsl3Directive(THREE_EMBER_VERT),
    fragmentShader: stripGlsl3Directive(THREE_EMBER_FRAG),
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      u_time: { value: 0 },
      u_mode: { value: spec.mode === 'ambient-stardust' ? 1.0 : 0.0 },
      u_origin: { value: new THREE.Vector3(origin[0], origin[1], origin[2]) },
      u_span: { value: new THREE.Vector3(span[0], span[1], span[2]) },
      u_riseSpeed: { value: spec.riseSpeed ?? 0.34 },
      u_turbulence: { value: spec.turbulence ?? 0.22 },
      u_pointScale: { value: spec.pointScale ?? 1.0 },
      u_viewportH: { value: 1080 },
      u_colorCore: { value: new THREE.Vector3(cCore[0], cCore[1], cCore[2]) },
      u_colorEdge: { value: new THREE.Vector3(cEdge[0], cEdge[1], cEdge[2]) },
      u_opacity: { value: spec.opacity ?? 0.92 },
    },
  });

  const points = new THREE.Points(geo, material);
  points.frustumCulled = false;
  return { points, material };
}

const gltfPromiseCache = new Map<string, Promise<GLTF>>();

function loadCachedGltf(src: string, dracoDecoderPath?: string): Promise<GLTF> {
  const cacheKey = `${src}||${dracoDecoderPath ?? ''}`;
  const hit = gltfPromiseCache.get(cacheKey);
  if (hit) return hit;
  const loader = new GLTFLoader();
  let dracoLoader: DRACOLoader | null = null;
  if (dracoDecoderPath) {
    dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath(dracoDecoderPath);
    loader.setDRACOLoader(dracoLoader);
  }
  const p = new Promise<GLTF>((resolve, reject) => {
    loader.load(
      src,
      (gltf) => {
        if (dracoLoader) dracoLoader.dispose();
        resolve(gltf);
      },
      undefined,
      (err) => {
        if (dracoLoader) dracoLoader.dispose();
        gltfPromiseCache.delete(cacheKey);
        reject(err);
      }
    );
  });
  gltfPromiseCache.set(cacheKey, p);
  return p;
}

interface PostComposerResources {
  sceneTarget: THREE.WebGLRenderTarget;
  bloomTargetA: THREE.WebGLRenderTarget;
  bloomTargetB: THREE.WebGLRenderTarget;
  quadScene: THREE.Scene;
  quadCam: THREE.OrthographicCamera;
  quadMesh: THREE.Mesh;
  blurMat: THREE.RawShaderMaterial;
  compMat: THREE.RawShaderMaterial;
  w: number;
  h: number;
  quality: 'final' | 'preview';
  dispose: () => void;
}

function createPostComposer(
  renderer: THREE.WebGLRenderer,
  w: number,
  h: number,
  quality: 'final' | 'preview'
): PostComposerResources {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const canHalfFloat = Boolean(gl.getExtension('EXT_color_buffer_float'));
  const rtType = canHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;

  const depthTex = new THREE.DepthTexture(w, h);
  depthTex.type = THREE.UnsignedIntType;
  depthTex.format = THREE.DepthFormat;
  depthTex.minFilter = THREE.NearestFilter;
  depthTex.magFilter = THREE.NearestFilter;

  const sceneTarget = new THREE.WebGLRenderTarget(w, h, {
    type: rtType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    depthTexture: depthTex,
  });

  const bloomScale = quality === 'preview' ? 0.35 : 0.5;
  const bw = Math.max(16, Math.round(w * bloomScale));
  const bh = Math.max(16, Math.round(h * bloomScale));
  const bloomTargetA = new THREE.WebGLRenderTarget(bw, bh, {
    type: rtType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
  });
  const bloomTargetB = new THREE.WebGLRenderTarget(bw, bh, {
    type: rtType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
  });

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const blurMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: stripGlsl3Directive(THREE_POST_QUAD_VERT),
    fragmentShader: stripGlsl3Directive(THREE_POST_BLUR_FRAG),
    depthTest: false,
    depthWrite: false,
    uniforms: {
      u_tex: { value: null },
      u_texel: { value: new THREE.Vector2(1 / bw, 1 / bh) },
      u_threshold: { value: 0.68 },
      u_pass: { value: 0 },
    },
  });

  const compMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: stripGlsl3Directive(THREE_POST_QUAD_VERT),
    fragmentShader: stripGlsl3Directive(THREE_POST_COMP_FRAG),
    depthTest: false,
    depthWrite: false,
    uniforms: {
      u_sceneTex: { value: sceneTarget.texture },
      u_bloomTex: { value: bloomTargetB.texture },
      u_depthTex: { value: depthTex },
      u_texel: { value: new THREE.Vector2(1 / w, 1 / h) },
      u_resolution: { value: new THREE.Vector2(w, h) },
      u_near: { value: 0.08 },
      u_far: { value: 48.0 },
      u_time: { value: 0 },
      u_style: { value: 0 },
      u_exposure: { value: 1.08 },
      u_bloomIntensity: { value: 0.46 },
      u_styleStrength: { value: 1.0 },
      u_vignette: { value: 0.28 },
      u_filmGrain: { value: 0.018 },
      u_defocus: { value: 0.0 },
    },
  });

  const quadMesh = new THREE.Mesh(quadGeo, compMat);
  quadMesh.frustumCulled = false;
  const quadScene = new THREE.Scene();
  quadScene.add(quadMesh);
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  return {
    sceneTarget,
    bloomTargetA,
    bloomTargetB,
    quadScene,
    quadCam,
    quadMesh,
    blurMat,
    compMat,
    w,
    h,
    quality,
    dispose: () => {
      depthTex.dispose();
      sceneTarget.dispose();
      bloomTargetA.dispose();
      bloomTargetB.dispose();
      quadGeo.dispose();
      blurMat.dispose();
      compMat.dispose();
    },
  };
}

interface NodeInitialPose {
  node: THREE.Object3D;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
  visible: boolean;
  morphTargetInfluences: number[] | null;
}

interface MountedModelEntry {
  wrapper: THREE.Group;
  gltf: GLTF;
  clonedRoot: THREE.Object3D;
  overrideMaterial: THREE.Material | null;
  mixer: THREE.AnimationMixer | null;
  activeClip: THREE.AnimationClip | null;
  initialPose: NodeInitialPose[];
  skeletons: THREE.Skeleton[];
  poseModified: boolean;
}

function captureModelInitialPose(root: THREE.Object3D): {
  initialPose: NodeInitialPose[];
  skeletons: THREE.Skeleton[];
} {
  const initialPose: NodeInitialPose[] = [];
  const skeletonSet = new Set<THREE.Skeleton>();
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    const skinned = node as THREE.SkinnedMesh;
    if (skinned.isSkinnedMesh && skinned.skeleton) {
      skeletonSet.add(skinned.skeleton);
    }
    initialPose.push({
      node,
      position: node.position.clone(),
      quaternion: node.quaternion.clone(),
      scale: node.scale.clone(),
      visible: node.visible,
      morphTargetInfluences: Array.isArray(mesh.morphTargetInfluences)
        ? [...mesh.morphTargetInfluences]
        : null,
    });
  });
  return { initialPose, skeletons: Array.from(skeletonSet) };
}

function restoreModelInitialPose(entry: MountedModelEntry): void {
  for (const sk of entry.skeletons) {
    sk.pose();
  }
  for (const snap of entry.initialPose) {
    snap.node.position.copy(snap.position);
    snap.node.quaternion.copy(snap.quaternion);
    snap.node.scale.copy(snap.scale);
    snap.node.visible = snap.visible;
    if (snap.morphTargetInfluences) {
      const mesh = snap.node as THREE.Mesh;
      if (Array.isArray(mesh.morphTargetInfluences)) {
        const len = Math.min(mesh.morphTargetInfluences.length, snap.morphTargetInfluences.length);
        for (let i = 0; i < len; i++) {
          mesh.morphTargetInfluences[i] = snap.morphTargetInfluences[i];
        }
      }
    }
  }
  entry.clonedRoot.updateMatrixWorld(true);
  for (const sk of entry.skeletons) {
    sk.update();
  }
}

export const ThreeCinemaStage: React.FC<ThreeCinemaStageProps> = ({
  camera: rigCamera,
  models = [],
  lights,
  proceduralSet = 'none',
  proceduralSetScale = 1,
  proceduralSetSeed = 20260808,
  campfire,
  embers,
  backgroundColor = '#050608',
  fogDensity = 0.095,
  fogColor,
  postProcess = 'aces-bloom',
  exposure = 1.08,
  bloomIntensity = 0.46,
  bloomThreshold = 0.68,
  styleStrength = 1.0,
  vignette = 0.28,
  filmGrain = 0.018,
  defocus,
  quality = 'final',
  dracoDecoderPath,
  onSetup,
  onFrame,
  style,
  zIndex = 12,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [contextEpoch, setContextEpoch] = useState(0);
  const contextLostRef = useRef(false);
  const disposingRef = useRef(false);
  const isRestoringRef = useRef(false);
  const pendingRestoreHandleRef = useRef<number | null>(null);
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const engineRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    lightsGroup: THREE.Group;
    setGroup: THREE.Group;
    modelsGroup: THREE.Group;
    campfireGroup: THREE.Group;
    embersGroup: THREE.Group;
    userGroup: THREE.Group;
    campfireHandles: CampfireRigHandles | null;
    emberHandles: { points: THREE.Points; material: THREE.RawShaderMaterial } | null;
    composer: PostComposerResources | null;
    userCleanup: (() => void) | null;
  } | null>(null);

  const modelsLoadKey = useMemo(
    () =>
      `${dracoDecoderPath ?? ''}::` +
      models
        .map(
          (m, idx) =>
            `${m.id ?? idx}:${m.src}:${m.materialPreset ?? 'keep'}:${m.normalizeHeight ?? 0}:${m.castShadow ?? true}:${m.receiveShadow ?? true}`
        )
        .join('|'),
    [models, dracoDecoderPath]
  );

  // L09 防竞态：加载 GLTF 期间由 delayRender 锁帧，且必须等模型挂入场景并完成当前帧绘制后才释放 continueRender
  const modelSeqRef = useRef(0);
  const pendingModelHandlesRef = useRef<Map<number, number>>(new Map());
  const mountedModelsRef = useRef<Map<string, MountedModelEntry>>(new Map());
  const [loadedModelSeq, setLoadedModelSeq] = useState(0);

  const renderScale = quality === 'preview' ? 0.68 : 1.0;
  const targetW = Math.max(16, Math.round(width * renderScale));
  const targetH = Math.max(16, Math.round(height * renderScale));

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

  // 1. 初始化 WebGLRenderer 与根场景树，卸载时彻底释放 GPU 资源并归还上下文（含 webglcontextlost/restored 防白闪闭环）
  useEffect(() => {
    disposingRef.current = false;
    isRestoringRef.current = false;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const onLost = (e: Event) => {
      if (disposingRef.current) return;
      e.preventDefault();
      console.warn('[ThreeCinemaStage] WebGL2 context lost, awaiting restore...');
      triggerContextAwait('ThreeCinemaStage waiting for WebGL2 context restore');
    };
    const onRestored = () => {
      if (disposingRef.current) return;
      contextLostRef.current = false;
      isRestoringRef.current = true;
      if (restoreTimerRef.current !== null) {
        clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
      setContextEpoch((v) => v + 1);
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: postProcess === 'none',
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    renderer.setPixelRatio(1);
    renderer.setSize(targetW, targetH, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.outputColorSpace = postProcess === 'none' ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, targetW / targetH, 0.08, 48.0);
    const lightsGroup = new THREE.Group();
    const setGroup = new THREE.Group();
    const modelsGroup = new THREE.Group();
    const campfireGroup = new THREE.Group();
    const embersGroup = new THREE.Group();
    const userGroup = new THREE.Group();

    scene.add(lightsGroup, setGroup, modelsGroup, campfireGroup, embersGroup, userGroup);

    let userCleanup: (() => void) | null = null;
    if (onSetup) {
      const maybeCleanup = onSetup({
        scene,
        camera,
        renderer,
        fps,
        width: targetW,
        height: targetH,
        userGroup,
        loadedModels: new Map(),
      });
      if (typeof maybeCleanup === 'function') userCleanup = maybeCleanup;
    }

    engineRef.current = {
      renderer,
      scene,
      camera,
      lightsGroup,
      setGroup,
      modelsGroup,
      campfireGroup,
      embersGroup,
      userGroup,
      campfireHandles: null,
      emberHandles: null,
      composer: null,
      userCleanup,
    };

    return () => {
      const rebuildingForRestore = isRestoringRef.current;
      isRestoringRef.current = false;
      disposingRef.current = true;
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      if (!rebuildingForRestore) {
        releasePendingRestore();
      }

      for (const [, handle] of pendingModelHandlesRef.current) {
        continueRender(handle);
      }
      pendingModelHandlesRef.current.clear();

      if (userCleanup) {
        try {
          userCleanup();
        } catch {
          // ignore user cleanup error
        }
      }
      const cur = engineRef.current;
      if (cur) {
        if (cur.composer) cur.composer.dispose();
        disposeLightsInObject(cur.lightsGroup);
        disposeLightsInObject(cur.campfireGroup);
        disposeObject3DGpu(cur.setGroup);
        disposeObject3DGpu(cur.campfireGroup);
        disposeObject3DGpu(cur.embersGroup);
        disposeObject3DGpu(cur.userGroup);
        for (const [, entry] of mountedModelsRef.current) {
          if (entry.overrideMaterial) entry.overrideMaterial.dispose();
        }
        mountedModelsRef.current.clear();
        cur.renderer.dispose();
        if (!rebuildingForRestore) {
          try {
            if (!cur.renderer.getContext().isContextLost()) {
              cur.renderer.forceContextLoss();
            }
          } catch {
            // ignore if headless context doesn't expose WEBGL_lose_context
          }
        }
      }
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextEpoch]);

  // 2. 重建程序化布景（山洞 / 碑台）
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return;
    disposeObject3DGpu(eng.setGroup);
    eng.setGroup.clear();
    if (proceduralSet !== 'none') {
      eng.setGroup.add(buildProceduralSetGroup(proceduralSet, proceduralSetScale, proceduralSetSeed));
    }
  }, [proceduralSet, proceduralSetScale, proceduralSetSeed, contextEpoch]);

  // 3. 重建灯光组（未显式传 lights 时提供默认三点冷暖环境布光）
  const lightsKey = useMemo(() => JSON.stringify(lights ?? 'default-cinema-rig'), [lights]);
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return;
    disposeLightsInObject(eng.lightsGroup);
    eng.lightsGroup.clear();

    const effectiveLights: readonly ThreeLightSpec[] =
      lights && lights.length > 0
        ? lights
        : [
            { kind: 'hemisphere', color: '#8CA8D8', groundColor: '#2A1D14', intensity: 0.55 },
            {
              kind: 'directional',
              color: '#F6DFB8',
              intensity: 1.55,
              position: [2.6, 3.8, 2.4],
              target: [0, -0.2, 0],
              castShadow: true,
              shadowMapSize: 1024,
            },
            { kind: 'directional', color: '#4E6B9C', intensity: 0.48, position: [-2.8, 1.6, -2.2] },
          ];

    for (const sp of effectiveLights) {
      const col = toThreeColor(sp.color, '#FFFFFF');
      const inten = sp.intensity ?? 1.0;
      if (sp.kind === 'ambient') {
        eng.lightsGroup.add(new THREE.AmbientLight(col, inten));
      } else if (sp.kind === 'hemisphere') {
        const gCol = toThreeColor(sp.groundColor, '#1D1814');
        eng.lightsGroup.add(new THREE.HemisphereLight(col, gCol, inten));
      } else if (sp.kind === 'directional') {
        const dl = new THREE.DirectionalLight(col, inten);
        const p = sp.position ?? [2, 4, 2];
        dl.position.set(p[0], p[1], p[2]);
        if (sp.target) {
          dl.target.position.set(sp.target[0], sp.target[1], sp.target[2]);
          eng.lightsGroup.add(dl.target);
        }
        if (sp.castShadow) {
          dl.castShadow = true;
          const mapSz = sp.shadowMapSize ?? 1024;
          dl.shadow.mapSize.set(mapSz, mapSz);
          dl.shadow.bias = sp.shadowBias ?? -0.0006;
          dl.shadow.camera.near = 0.2;
          dl.shadow.camera.far = 18;
          dl.shadow.camera.left = -4.2;
          dl.shadow.camera.right = 4.2;
          dl.shadow.camera.top = 4.2;
          dl.shadow.camera.bottom = -4.2;
        }
        eng.lightsGroup.add(dl);
      } else if (sp.kind === 'point') {
        const pl = new THREE.PointLight(col, inten, sp.distance ?? 10, sp.decay ?? 1.7);
        const p = sp.position ?? [0, 1, 1];
        pl.position.set(p[0], p[1], p[2]);
        if (sp.castShadow) {
          pl.castShadow = true;
          const mapSz = sp.shadowMapSize ?? 1024;
          pl.shadow.mapSize.set(mapSz, mapSz);
          pl.shadow.bias = sp.shadowBias ?? -0.0008;
        }
        eng.lightsGroup.add(pl);
      } else if (sp.kind === 'spot') {
        const sl = new THREE.SpotLight(
          col,
          inten,
          sp.distance ?? 14,
          sp.angleRad ?? Math.PI / 5,
          sp.penumbra ?? 0.45,
          sp.decay ?? 1.5
        );
        const p = sp.position ?? [0, 3.5, 2];
        sl.position.set(p[0], p[1], p[2]);
        if (sp.target) {
          sl.target.position.set(sp.target[0], sp.target[1], sp.target[2]);
          eng.lightsGroup.add(sl.target);
        }
        if (sp.castShadow) {
          sl.castShadow = true;
          const mapSz = sp.shadowMapSize ?? 1024;
          sl.shadow.mapSize.set(mapSz, mapSz);
          sl.shadow.bias = sp.shadowBias ?? -0.0006;
        }
        eng.lightsGroup.add(sl);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightsKey, contextEpoch]);

  // 4. 重建程序化篝火与同深度缓冲火星/星尘粒子
  const campfireKey = useMemo(() => JSON.stringify(campfire ?? null), [campfire]);
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return;
    disposeLightsInObject(eng.campfireGroup);
    disposeObject3DGpu(eng.campfireGroup);
    eng.campfireGroup.clear();
    eng.campfireHandles = null;
    if (campfire && campfire.enabled !== false) {
      const handles = buildCampfireRig(campfire);
      eng.campfireGroup.add(handles.group);
      eng.campfireHandles = handles;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campfireKey, contextEpoch]);

  const embersKey = useMemo(() => JSON.stringify(embers ?? null), [embers]);
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return;
    disposeObject3DGpu(eng.embersGroup);
    eng.embersGroup.clear();
    eng.emberHandles = null;
    if (embers && embers.enabled !== false) {
      const handles = buildEmberPoints(embers);
      eng.embersGroup.add(handles.points);
      eng.emberHandles = handles;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embersKey, contextEpoch]);

  // 5. 加载 `.glb`/`.gltf` 模型（带序号锁定 delayRender，待真正绘制完再释放）
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return undefined;

    for (const [, entry] of mountedModelsRef.current) {
      if (entry.mixer) {
        entry.mixer.stopAllAction();
        entry.mixer.uncacheRoot(entry.clonedRoot);
      }
      if (entry.overrideMaterial) entry.overrideMaterial.dispose();
    }
    mountedModelsRef.current.clear();
    eng.modelsGroup.clear();

    if (models.length === 0) {
      const emptySeq = ++modelSeqRef.current;
      setLoadedModelSeq(emptySeq);
      return undefined;
    }

    const mySeq = ++modelSeqRef.current;
    const handle = delayRender(`ThreeCinemaStage:models#${mySeq}`);
    pendingModelHandlesRef.current.set(mySeq, handle);
    let cancelled = false;

    Promise.all(
      models.map(async (spec, idx) => {
        const gltf = await loadCachedGltf(spec.src, dracoDecoderPath);
        return { spec, idx, gltf };
      })
    )
      .then((loadedList) => {
        if (cancelled || !engineRef.current) {
          const h = pendingModelHandlesRef.current.get(mySeq);
          if (h !== undefined) {
            pendingModelHandlesRef.current.delete(mySeq);
            continueRender(h);
          }
          return;
        }
        const curEng = engineRef.current;
        for (const { spec, idx, gltf } of loadedList) {
          const id = spec.id ?? `${spec.src}#${idx}`;
          const clonedRoot = SkeletonUtils.clone(gltf.scene);
          const presetMat = createMaterialForPreset(spec.materialPreset ?? 'keep');

          clonedRoot.traverse((node) => {
            const mesh = node as THREE.Mesh;
            if (mesh.isMesh) {
              mesh.castShadow = spec.castShadow ?? true;
              mesh.receiveShadow = spec.receiveShadow ?? true;
              if (presetMat) {
                mesh.material = presetMat;
              }
            }
          });

          if (spec.normalizeHeight && spec.normalizeHeight > 0) {
            clonedRoot.updateMatrixWorld(true);
            const box = new THREE.Box3().setFromObject(clonedRoot);
            const size = new THREE.Vector3();
            box.getSize(size);
            if (!box.isEmpty() && Number.isFinite(size.y) && size.y > 1e-6) {
              const normScale = spec.normalizeHeight / size.y;
              clonedRoot.scale.multiplyScalar(normScale);
              clonedRoot.updateMatrixWorld(true);
              const b2 = new THREE.Box3().setFromObject(clonedRoot);
              const c2 = new THREE.Vector3();
              b2.getCenter(c2);
              if (Number.isFinite(c2.x) && Number.isFinite(b2.min.y) && Number.isFinite(c2.z)) {
                clonedRoot.position.x -= c2.x;
                clonedRoot.position.y -= b2.min.y;
                clonedRoot.position.z -= c2.z;
                clonedRoot.updateMatrixWorld(true);
              }
            }
          }

          const wrapper = new THREE.Group();
          wrapper.add(clonedRoot);
          curEng.modelsGroup.add(wrapper);
          const { initialPose, skeletons } = captureModelInitialPose(clonedRoot);
          mountedModelsRef.current.set(id, {
            wrapper,
            gltf,
            clonedRoot,
            overrideMaterial: presetMat,
            mixer: gltf.animations.length > 0 ? new THREE.AnimationMixer(clonedRoot) : null,
            activeClip: null,
            initialPose,
            skeletons,
            poseModified: false,
          });
        }
        setLoadedModelSeq(mySeq);
      })
      .catch((err) => {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const isDraco = /draco|KHR_draco_mesh_compression/i.test(rawMsg);
        const detail =
          isDraco && !dracoDecoderPath
            ? `Draco-compressed GLB/glTF requires dracoDecoderPath (local decoder directory) or decompressing via 'npx @gltf-transform/cli copy in.glb out.glb': ${rawMsg}`
            : rawMsg;
        const loadErr = new Error(`[ThreeCinemaStage] Failed to load GLTF model: ${detail}`);
        console.error(loadErr.message);
        if (!cancelled) {
          try {
            cancelRender(loadErr);
          } catch {
            // cancelRender throws intentionally after recording failure
          }
        }
        const h = pendingModelHandlesRef.current.get(mySeq);
        if (h !== undefined) {
          pendingModelHandlesRef.current.delete(mySeq);
          continueRender(h);
        }
      });

    return () => {
      cancelled = true;
      const h = pendingModelHandlesRef.current.get(mySeq);
      if (h !== undefined) {
        pendingModelHandlesRef.current.delete(mySeq);
        continueRender(h);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelsLoadKey, contextEpoch]);

  // 6. 逐帧同步确定性更新与渲染（含 HDR 后期管线与 delayRender 解锁）
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng || contextLostRef.current) return;

    const { renderer, scene, camera } = eng;
    const rawGl = renderer.getContext();
    if (rawGl.isContextLost()) {
      triggerContextAwait('ThreeCinemaStage waiting for WebGL2 context restore');
      return;
    }
    if (renderer.domElement.width !== targetW || renderer.domElement.height !== targetH) {
      renderer.setSize(targetW, targetH, false);
    }

    const bgCol = toThreeColor(backgroundColor, '#050608');
    scene.background = bgCol;
    if (fogDensity > 0) {
      const fCol = fogColor ? toThreeColor(fogColor, '#08090D') : bgCol;
      scene.fog = new THREE.FogExp2(fCol, fogDensity);
    } else {
      scene.fog = null;
    }

    syncThreeCameraToCinemaRig(camera, rigCamera, targetW, targetH);

    // 同步更新各 `.glb` 实例变换与无状态骨骼/变形时间
    const modelObjMap = new Map<string, THREE.Object3D>();
    models.forEach((spec, idx) => {
      const id = spec.id ?? `${spec.src}#${idx}`;
      const entry = mountedModelsRef.current.get(id);
      if (!entry) return;
      entry.wrapper.visible = spec.visible ?? true;
      const p = spec.position ?? [0, 0, 0];
      const r = spec.rotation ?? [0, 0, 0];
      entry.wrapper.position.set(p[0], p[1], p[2]);
      entry.wrapper.rotation.set(r[0], r[1], r[2]);
      if (typeof spec.scale === 'number') {
        entry.wrapper.scale.setScalar(spec.scale);
      } else if (Array.isArray(spec.scale)) {
        entry.wrapper.scale.set(spec.scale[0], spec.scale[1], spec.scale[2]);
      } else {
        entry.wrapper.scale.setScalar(1);
      }

      const hasAnimProps =
        spec.clipName !== undefined ||
        spec.clipIndex !== undefined ||
        spec.animationTimeSec !== undefined;
      if (entry.mixer && entry.gltf.animations.length > 0 && hasAnimProps) {
        const clip =
          spec.clipName !== undefined
            ? (THREE.AnimationClip.findByName(entry.gltf.animations, spec.clipName) ?? null)
            : (entry.gltf.animations[spec.clipIndex ?? 0] ?? null);
        if (clip) {
          if (entry.activeClip !== clip) {
            entry.mixer.stopAllAction();
            restoreModelInitialPose(entry);
            const act = entry.mixer.clipAction(clip);
            act.reset();
            act.play();
            entry.activeClip = clip;
          }
          const rawAnimT = spec.animationTimeSec ?? sec;
          const safeAnimT = Number.isFinite(rawAnimT) ? Math.max(0, rawAnimT) : 0;
          entry.mixer.setTime(safeAnimT);
          entry.poseModified = true;
        } else if (entry.activeClip !== null || entry.poseModified) {
          entry.mixer.stopAllAction();
          entry.activeClip = null;
          restoreModelInitialPose(entry);
          entry.poseModified = false;
        }
      } else if (entry.mixer && (entry.activeClip !== null || entry.poseModified)) {
        entry.mixer.stopAllAction();
        entry.activeClip = null;
        restoreModelInitialPose(entry);
        entry.poseModified = false;
      }
      modelObjMap.set(id, entry.wrapper);
    });

    // 同步更新篝火多频确定性跳动与阴影热源
    if (eng.campfireHandles && campfire && campfire.enabled !== false) {
      const spd = campfire.flickerSpeed ?? 1.0;
      const t = sec * spd;
      const flick =
        0.84 +
        0.10 * Math.sin(t * 9.3 + 0.4) +
        0.06 * Math.sin(t * 17.7 + 1.9) +
        0.04 * Math.cos(t * 27.1 + 0.8);
      const baseInten = campfire.intensity ?? 3.6;
      const sc = campfire.scale ?? 1.0;
      eng.campfireHandles.light.intensity = baseInten * flick;
      eng.campfireHandles.light.position.set(
        Math.sin(t * 8.1) * 0.022 * sc,
        (0.29 + 0.025 * Math.sin(t * 13.4)) * sc,
        Math.cos(t * 7.3) * 0.022 * sc
      );
      for (const fMat of eng.campfireHandles.flameMaterials) {
        fMat.uniforms.u_time.value = t;
        fMat.uniforms.u_flicker.value = 0.86 + 0.22 * flick;
      }
      eng.campfireHandles.flameCluster.scale.set(
        0.96 + 0.07 * Math.sin(t * 9.8),
        0.92 + 0.15 * flick,
        0.96 + 0.07 * Math.cos(t * 8.9)
      );
      eng.campfireHandles.emberBed.scale.set(1.30, 0.28 + 0.05 * flick, 1.30);
    }

    // 同步更新同深度缓冲火星/星尘粒子 Uniform
    if (eng.emberHandles && embers && embers.enabled !== false) {
      const u = eng.emberHandles.material.uniforms;
      u.u_time.value = sec;
      u.u_viewportH.value = targetH;
      u.u_pointScale.value = embers.pointScale ?? 1.0;
      u.u_opacity.value = embers.opacity ?? 0.92;
    }

    if (onFrame) {
      onFrame({
        scene,
        camera,
        renderer,
        sec,
        frame,
        fps,
        width: targetW,
        height: targetH,
        userGroup: eng.userGroup,
        loadedModels: modelObjMap,
      });
    }

    if (postProcess === 'none') {
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    } else {
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      if (!eng.composer || eng.composer.w !== targetW || eng.composer.h !== targetH || eng.composer.quality !== quality) {
        if (eng.composer) eng.composer.dispose();
        eng.composer = createPostComposer(renderer, targetW, targetH, quality);
      }
      const comp = eng.composer;

      // Pass 1: 渲染含真实阴影 + 同深度火星的 3D 场景至 HDR Color + DepthTexture FBO
      renderer.setRenderTarget(comp.sceneTarget);
      renderer.clear(true, true, false);
      renderer.render(scene, camera);

      // Pass 2A & 2B: 双环 Kawase 阈值泛光提取与柔化
      comp.quadMesh.material = comp.blurMat;
      comp.blurMat.uniforms.u_tex.value = comp.sceneTarget.texture;
      comp.blurMat.uniforms.u_threshold.value = bloomThreshold;
      comp.blurMat.uniforms.u_pass.value = 0.0;
      renderer.setRenderTarget(comp.bloomTargetA);
      renderer.render(comp.quadScene, comp.quadCam);

      comp.blurMat.uniforms.u_tex.value = comp.bloomTargetA.texture;
      comp.blurMat.uniforms.u_pass.value = 1.0;
      renderer.setRenderTarget(comp.bloomTargetB);
      renderer.render(comp.quadScene, comp.quadCam);

      // Pass 3: 自定义 GLSL 电影合成（ACES / 微米鎏金星尘脊线浮雕 / 国风水墨留白）
      comp.quadMesh.material = comp.compMat;
      const cu = comp.compMat.uniforms;
      cu.u_near.value = camera.near;
      cu.u_far.value = camera.far;
      cu.u_time.value = sec;
      cu.u_style.value =
        postProcess === 'stardust-relief' ? 1.0 : postProcess === 'eastern-ink' ? 2.0 : 0.0;
      cu.u_exposure.value = exposure;
      cu.u_bloomIntensity.value = bloomIntensity;
      cu.u_styleStrength.value = styleStrength;
      cu.u_vignette.value = vignette;
      cu.u_filmGrain.value = filmGrain;
      cu.u_defocus.value = Math.max(0, Math.min(1, defocus ?? rigCamera.defocus ?? 0));

      renderer.setRenderTarget(null);
      renderer.render(comp.quadScene, comp.quadCam);
    }

    rawGl.flush();
    if (rawGl.isContextLost() || contextLostRef.current) {
      triggerContextAwait('ThreeCinemaStage lost WebGL2 context mid-frame');
      return;
    }
    if (pendingRestoreHandleRef.current !== null) {
      rawGl.finish();
      releasePendingRestore();
    }

    // 当前帧已完成真实 WebGL2 + 后期绘制，解锁已就绪的模型加载句柄
    if (loadedModelSeq > 0) {
      for (const [seq, h] of pendingModelHandlesRef.current) {
        if (seq <= loadedModelSeq) {
          pendingModelHandlesRef.current.delete(seq);
          continueRender(h);
        }
      }
    }
  });

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', zIndex, ...style }}>
      <canvas
        ref={canvasRef}
        width={targetW}
        height={targetH}
        style={{ width: '100%', height: '100%', display: 'block' }}
      />
    </AbsoluteFill>
  );
};
