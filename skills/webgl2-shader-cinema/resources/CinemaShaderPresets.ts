/**
 * 纯码影业 · 可选纯代码 WebGL2 空间与材质着色器预设库（CinemaShaderPresets v3.25）
 *
 * 定位说明：
 * - 本文件提供 15 套经实战打磨、完全参数化脱敏的 GLSL ES 3.00 片段着色器预设，直接传入 `<ShaderCanvas fragmentShader={...} />` 即可渲染；
 * - 全部 Uniform 均内置安全默认值（即使调用方不传任何额外 uniform 也能即开即美），核心预设原生接入 `cameraToShaderUniforms(cam)` 共享机位与 2π 周期连续视差（彻底消除 ±π 方位角回绕跳变）；
 * - 全部 `smoothstep(edge0, edge1, x)` 均严格保持 `edge0 < edge1`，杜绝跨平台 GLSL 未定义行为。
 */

const PRESET_COMMON_GLSL = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;
uniform vec2 u_res;
uniform float u_time;
uniform int u_skipFilmGrade;

// 共享可选 3D 摄影机 Uniforms（可直接展开传入 CinemaCameraRig.cameraToShaderUniforms(cam)）
uniform float u_camYaw;
uniform float u_camPitch;
uniform float u_camRoll;
uniform float u_camFov;
uniform float u_camDefocus;
uniform vec3 u_camPos;
uniform vec3 u_camTarget;
uniform vec3 u_camFwd;
uniform vec3 u_camRight;
uniform vec3 u_camUp;

// 2π 周期连续背景视差偏移（未传相机时严格为 0，跨越 ±π 零跳变）
vec2 camParallaxShift(float xAmp, float yAmp) {
  if (dot(u_camFwd, u_camFwd) > 0.1) {
    return vec2((u_camFwd.x + 0.35 * (1.0 + u_camFwd.z)) * xAmp, u_camFwd.y * yAmp);
  }
  return vec2((sin(u_camYaw) + 0.35 * (1.0 - cos(u_camYaw))) * xAmp, sin(u_camPitch) * yAmp);
}

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i + vec2(0.0, 0.0)), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 6; i++) {
    v += a * noise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

float fbm4(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = rot * p * 2.02 + vec2(11.3, 27.9);
    a *= 0.5;
  }
  return v;
}

float ridgeFbm(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    float n = 1.0 - abs(noise(p) * 2.0 - 1.0);
    v += a * n * n;
    p = rot * p * 2.12 + vec2(9.2, 19.4);
    a *= 0.48;
  }
  return v;
}

float sq(float x) {
  return x * x;
}

vec3 filmGrade(vec3 col, vec2 uv) {
  col = max(col, vec3(0.0));
  if (u_skipFilmGrade == 1) {
    return col;
  }
  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  vec2 q = uv - 0.5;
  col *= clamp(1.0 - dot(q, q) * 0.62, 0.36, 1.0);
  float g = (hash21(uv * u_res + mod(floor(u_time * 15.0), 1024.0) * 19.37) - 0.5) * 0.024;
  return clamp(col + g, 0.0, 1.0);
}
`;

/**
 * 预设 1：体积丁达尔斜射光束空间（展馆 / 舞台发布 / 建筑光影 / 纪念序幕）
 * 可选 Uniforms: u_warmth (0..1), u_beamAngle, u_lightX, 共享相机视差, u_tintCool (vec3), u_tintWarm (vec3)
 */
export const SANCTUM_VOLUME_BEAM_SHADER = `${PRESET_COMMON_GLSL}
uniform float u_warmth;
uniform float u_beamAngle;
uniform float u_lightX;
uniform vec3 u_tintCool;
uniform vec3 u_tintWarm;

void main() {
  vec2 uv = v_uv;
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / max(1.0, u_res.y);
  float w = clamp(u_warmth, 0.0, 1.0);
  float angle = abs(u_beamAngle) > 0.01 ? u_beamAngle : 0.42;
  vec3 coolBeam = dot(u_tintCool, u_tintCool) > 0.001 ? u_tintCool : vec3(0.66, 0.78, 0.92);
  vec3 warmBeam = dot(u_tintWarm, u_tintWarm) > 0.001 ? u_tintWarm : vec3(1.00, 0.82, 0.48);

  vec2 cFar = camParallaxShift(0.14, 0.08);
  vec2 cNear = camParallaxShift(0.24, 0.08);
  float pxFar = cFar.x;
  float pxNear = cNear.x;
  float pyShift = cFar.y;

  vec3 voidTop = mix(vec3(0.012, 0.018, 0.030), vec3(0.038, 0.026, 0.016), w);
  vec3 voidMid = mix(vec3(0.020, 0.030, 0.044), vec3(0.070, 0.048, 0.026), w);
  vec3 voidBot = mix(vec3(0.008, 0.011, 0.016), vec3(0.022, 0.016, 0.010), w);
  vec3 col = mix(voidBot, voidMid, smoothstep(0.04, 0.45, uv.y - pyShift * 0.5));
  col = mix(col, voidTop, smoothstep(0.55, 1.0, uv.y - pyShift * 0.5));

  col *= (0.94 + 0.06 * cos((uv.x + pxFar * 0.4) * 18.85));

  float ridgeFar = 0.23 - pyShift * 0.55 + 0.13 * ridgeFbm(vec2((uv.x + pxFar) * 2.4 + 1.15, 0.42)) - abs(uv.x - 0.52) * 0.11;
  float ridgeNear = 0.15 - pyShift * 0.85 + 0.10 * ridgeFbm(vec2((uv.x + pxNear) * 3.3 + 4.7, 1.25)) - abs(uv.x - 0.48) * 0.09;
  float driftMist = fbm4(vec2((uv.x + pxFar) * 3.2 - u_time * 0.032, (uv.y + pyShift * 0.4) * 5.0 + 1.2));

  vec3 mistCol = mix(coolBeam * 0.24, warmBeam * 0.36, w);
  col += mistCol * exp(-abs(uv.y - ridgeFar) * 16.0) * (0.48 + 0.52 * driftMist) * mix(0.30, 0.42, w);
  col = mix(col, voidTop * 1.15, (1.0 - smoothstep(ridgeFar - 0.015, ridgeFar + 0.025, uv.y)) * 0.74);
  col = mix(col, voidBot * 1.10, (1.0 - smoothstep(ridgeNear - 0.012, ridgeNear + 0.020, uv.y)) * 0.82);

  float slopeX = p.x - (0.38 - uv.y) * angle + u_lightX * 0.04 + camParallaxShift(0.16, 0.0).x;
  float beamSpread = 0.11 + (1.0 - uv.y) * 0.26;
  float mainShaft = exp(-sq(slopeX / beamSpread)) * smoothstep(0.04, 0.96, uv.y);
  float rayCoord = slopeX * 14.0 / (0.55 + (1.0 - uv.y) * 0.95);
  float rayStreaks = 0.62 + 0.38 * sin(rayCoord * 2.1 + 0.6) * cos(rayCoord * 0.95 - 0.4);
  float shaftMist = 0.68 + 0.32 * fbm4(vec2(p.x * 3.4 - u_time * 0.045, p.y * 2.4 - u_time * 0.035));

  vec3 activeBeam = mix(coolBeam, warmBeam, w);
  col += activeBeam * mainShaft * rayStreaks * shaftMist * mix(0.22, 0.35, w);

  float floorMask = 1.0 - smoothstep(0.03, 0.14, uv.y);
  if (floorMask > 0.01) {
    float ripple = fbm4(vec2(uv.x * 16.0 - u_time * 0.04, (0.16 - uv.y) * 52.0));
    float reflBeam = exp(-abs(p.x - 0.04) * 5.2) * (0.45 + 0.55 * ripple);
    vec3 floorRefl = voidBot + activeBeam * reflBeam * mix(0.11, 0.20, w);
    col = mix(col, floorRefl, floorMask * 0.78);
  }

  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

/**
 * 预设 2：五层视差纸纹皴法层峦（宣纸暖底 / 冷石青模式双切换）
 * 可选 Uniforms: u_pan, u_coldMode (0..1), 共享相机视差, u_paperTint (vec3), u_inkTint (vec3)
 */
export const INK_LAYERED_PEAKS_SHADER = `${PRESET_COMMON_GLSL}
uniform float u_pan;
uniform float u_coldMode;
uniform vec3 u_paperTint;
uniform vec3 u_inkTint;

void main() {
  vec2 uv = v_uv;
  vec2 cShift = camParallaxShift(0.22, 0.08);
  float x = uv.x + u_pan + cShift.x;
  float yShift = cShift.y;
  float cold = clamp(u_coldMode, 0.0, 1.0);

  vec3 customPaper = dot(u_paperTint, u_paperTint) > 0.001 ? u_paperTint : vec3(0.86, 0.82, 0.74);
  vec3 customInk = dot(u_inkTint, u_inkTint) > 0.001 ? u_inkTint : vec3(0.08, 0.085, 0.08);

  float paperGrain = fbm(uv * vec2(95.0, 55.0)) * 0.08 + noise(uv * vec2(320.0, 180.0)) * 0.035;
  vec3 skyTop = mix(customPaper, vec3(0.56, 0.61, 0.62), cold);
  vec3 skyBot = mix(customPaper * 0.79, vec3(0.32, 0.38, 0.39), cold);
  vec3 col = mix(skyBot, skyTop, smoothstep(0.18, 0.96, uv.y - yShift * 0.4)) - paperGrain;

  float skyInk = fbm(vec2((uv.x + cShift.x * 0.35) * 3.2 - u_time * 0.012, uv.y * 2.8)) * smoothstep(0.35, 0.95, uv.y);
  col -= vec3(0.09, 0.09, 0.08) * skyInk;

  vec3 inkDark = mix(customInk, vec3(0.055, 0.085, 0.09), cold);
  for (int layer = 0; layer < 5; layer++) {
    float fl = float(layer);
    float px = x * (0.28 + fl * 0.24) + fl * 3.7;
    float baseH = 0.62 - fl * 0.095 - yShift * (0.25 + fl * 0.12);
    float shape = ridgeFbm(vec2(px * (1.8 + fl * 0.35), fl * 2.3)) * (0.24 - fl * 0.022);
    float ridgeH = baseH + shape - 0.10;

    if (uv.y < ridgeH) {
      float depthBelow = clamp((ridgeH - uv.y) * (5.5 + fl), 0.0, 1.0);
      float strata = fbm(vec2(px * (18.0 + fl * 6.0), uv.y * 12.0 + px * 5.0));
      float mistFade = smoothstep(0.0, 0.42, depthBelow);
      vec3 layerTone = mix(skyBot * 0.85, inkDark, 0.26 + fl * 0.165) * (0.76 + 0.44 * strata);
      float crestInk = exp(-depthBelow * 14.0) * 0.36;
      layerTone *= (1.0 - crestInk);

      float valleyFog = fbm4(vec2(px * 3.2 - u_time * (0.025 + fl * 0.008), uv.y * 5.5));
      float fogMask = smoothstep(0.02, 0.24, ridgeH - uv.y) * (1.0 - smoothstep(0.16, 0.62, uv.y)) * valleyFog * 0.48;
      col = mix(layerTone, skyBot * 0.96, fogMask * (1.0 - fl * 0.15));
      col = mix(col, layerTone, mistFade * 0.35 + 0.65);
    }
  }

  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

/**
 * 预设 3：透视法线水波与天光/岸火倒影（夜景海岸 / 城市河畔 / 诗意水域）
 * 可选 Uniforms: u_lightPos (vec2), u_rippleSpeed, u_reeds (0..1), 共享相机视差, u_skyTint (vec3), u_glowTint (vec3)
 */
export const RIPPLING_WATER_REFLECTION_SHADER = `${PRESET_COMMON_GLSL}
uniform vec2 u_lightPos;
uniform float u_rippleSpeed;
uniform float u_reeds;
uniform vec3 u_skyTint;
uniform vec3 u_glowTint;

void main() {
  vec2 uv = v_uv;
  vec2 cShift = camParallaxShift(0.15, 0.06);
  float aspect = u_res.x / max(1.0, u_res.y);
  float horiz = clamp(0.52 - cShift.y, 0.28, 0.72);
  float spd = u_rippleSpeed > 0.01 ? u_rippleSpeed : 0.25;
  vec2 lightPos = (length(u_lightPos) > 0.001 ? u_lightPos : vec2(0.72, 0.78)) - vec2(cShift.x * 0.45, cShift.y * 0.5);
  vec3 skyColTop = dot(u_skyTint, u_skyTint) > 0.001 ? u_skyTint : vec3(0.014, 0.024, 0.050);
  vec3 glowCol = dot(u_glowTint, u_glowTint) > 0.001 ? u_glowTint : vec3(0.55, 0.76, 0.96);

  vec3 col = mix(skyColTop * 2.4, skyColTop, smoothstep(horiz, 1.0, uv.y));
  float cl = fbm4(vec2((uv.x + cShift.x * 0.5) * 3.4 - u_time * 0.016, uv.y * 4.8));
  col += skyColTop * 1.8 * smoothstep(0.45, 0.85, cl) * smoothstep(horiz, 0.95, uv.y);

  float lDist = length((uv - lightPos) * vec2(aspect, 1.0));
  col += glowCol * exp(-lDist * 3.2) * 0.34;
  col += mix(glowCol, vec3(0.96, 0.97, 1.0), 0.75) * (1.0 - smoothstep(0.025, 0.036, lDist)) * 0.88;

  float bankH = horiz + 0.05 + ridgeFbm(vec2((uv.x + cShift.x) * 3.8 + 0.8, 1.5)) * 0.075;
  if (uv.y < bankH && uv.y >= horiz) {
    col = mix(col, skyColTop * 0.85, 1.0 - smoothstep(bankH - 0.012, bankH, uv.y));
  }

  if (uv.y < horiz) {
    float persp = 1.0 / (0.04 + (horiz - uv.y));
    float rip = fbm4(vec2((uv.x + cShift.x * 0.75) * 16.0 + u_time * spd * 0.5, persp * 1.4 - u_time * spd));
    vec3 wCol = mix(skyColTop * 0.65, skyColTop * 2.8, rip);
    float lightPath = exp(-sq((uv.x - lightPos.x + (rip - 0.5) * 0.06) / (0.028 + (horiz - uv.y) * 0.18)));
    wCol += glowCol * lightPath * (0.35 + 0.65 * sq(rip)) * 0.62;
    col = wCol;
  }

  // 可选前景风吹芦苇岸线遮框（u_reeds > 0.01）
  if (u_reeds > 0.01) {
    float edgeFrame = (1.0 - smoothstep(0.02, 0.26, uv.x)) + smoothstep(0.74, 0.98, uv.x);
    if (edgeFrame > 0.01 && uv.y < 0.54) {
      float rx = uv.x + cShift.x * 0.35;
      float bend = uv.y * uv.y * 0.22 * (uv.x > 0.5 ? -1.0 : 1.0);
      float sway = sin(u_time * 1.35 + rx * 12.0) * 0.02 * uv.y + bend;
      float rf = fract((rx + sway) * 60.0);
      float rid = floor((rx + sway) * 60.0);
      float rh = (0.10 + hash21(vec2(rid, 3.3)) * 0.32) * edgeFrame;
      float taper = mix(0.11, 0.02, clamp(uv.y / max(0.05, rh), 0.0, 1.0));
      float blade = (1.0 - smoothstep(taper * 0.2, taper, abs(rf - 0.5))) * (1.0 - smoothstep(rh - 0.06, rh, uv.y));
      col = mix(col, vec3(0.008, 0.012, 0.020), blade * 0.88 * clamp(u_reeds, 0.0, 1.0));
    }
  }

  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

/**
 * 预设 4：真 3D 光线步进穿云体积云海（含 #define ZERO 防 ANGLE 展开超时，原生支持共享 3D 机位与任意时长）
 * 可选 Uniforms: u_swoop (0..1), 共享 3D 机位 (cameraToShaderUniforms), u_skyTint (vec3), u_sunTint (vec3)
 */
export const VOLUMETRIC_CLOUD_SEA_SHADER = `${PRESET_COMMON_GLSL}
#define ZERO (min(int(u_res.x), 0))

uniform float u_swoop;
uniform vec3 u_skyTint;
uniform vec3 u_sunTint;

float cloudDensity3D(vec3 pos) {
  vec2 drift = vec2(-u_time * 0.24, u_time * 0.10);
  float baseH = -0.34 + fbm4(pos.xz * 0.42 + drift * 0.45) * 0.66;
  float billow = fbm4(pos.xz * 0.88 + drift + vec2(pos.y * 1.15, -pos.y * 0.85));
  float heightMask = smoothstep(baseH - 0.54, baseH - 0.06, pos.y) * (1.0 - smoothstep(baseH + 0.02, baseH + 0.60, pos.y));
  return max(0.0, (billow - 0.34) * 2.25) * heightMask;
}

void main() {
  vec2 uv = v_uv;
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / max(1.0, u_res.y);
  float localT = max(0.0, u_time);
  float swoop = u_swoop > 0.001 ? clamp(u_swoop, 0.0, 1.0) : smoothstep(0.0, 14.0, localT);

  vec3 skyTone = dot(u_skyTint, u_skyTint) > 0.001 ? u_skyTint : vec3(0.24, 0.34, 0.46);
  vec3 sunTone = dot(u_sunTint, u_sunTint) > 0.001 ? u_sunTint : vec3(0.94, 0.86, 0.72);

  vec2 cShift = camParallaxShift(0.18, 0.12);
  vec3 skyCol = mix(skyTone * 0.35, skyTone, smoothstep(0.06, 0.96, clamp(uv.y - cShift.y * 0.5, 0.0, 1.0)));
  float hiCloud = fbm4(vec2((uv.x + cShift.x * 0.5) * 2.4 - u_time * 0.025, uv.y * 3.4));
  skyCol = mix(skyCol, skyTone * 1.55, smoothstep(0.46, 0.85, hiCloud) * smoothstep(0.42, 0.95, uv.y) * 0.40);

  float zenithBeam = exp(-sq((p.x + cShift.x * 0.3 + (0.45 - uv.y) * 0.36) / (0.18 + (1.0 - uv.y) * 0.28))) * smoothstep(0.10, 0.98, uv.y);
  skyCol += sunTone * zenithBeam * 0.24;

  vec3 col = skyCol;
  vec3 ro;
  vec3 rd;
  if (dot(u_camFwd, u_camFwd) > 0.1 && dot(u_camRight, u_camRight) > 0.1 && dot(u_camUp, u_camUp) > 0.1) {
    vec2 pHalf = (gl_FragCoord.xy - 0.5 * u_res) / max(1.0, 0.5 * u_res.y);
    float fov = u_camFov > 0.05 ? u_camFov : 1.52;
    ro = vec3(u_camPos.x + localT * 0.08, clamp(u_camPos.y * 0.35 + 0.62, 0.22, 1.35), u_camPos.z + localT * 0.18);
    rd = normalize(u_camFwd * fov + u_camRight * pHalf.x + u_camUp * pHalf.y);
  } else {
    ro = vec3(localT * 0.14 + cShift.x * 0.5, 0.95 - swoop * 0.22, localT * 0.32);
    rd = normalize(vec3(p.x + cShift.x * 0.25, p.y - 0.24 + swoop * 0.08 + cShift.y * 0.35, 1.38));
  }
  vec3 sunDir = normalize(vec3(-0.35, 0.80, 0.48));

  vec3 volCol = vec3(0.0);
  float trans = 1.0;
  float t = 0.60;
  for (int i = ZERO; i < 22; i++) {
    vec3 pos = ro + rd * t;
    if (pos.y < 0.78 && pos.y > -1.45) {
      float dens = cloudDensity3D(pos);
      if (dens > 0.006) {
        float dUp = cloudDensity3D(pos + sunDir * 0.28);
        float lit = clamp(exp(-dUp * 1.95) * 0.90 + 0.16, 0.12, 1.15);
        vec3 cTone = mix(skyTone * 0.32, mix(vec3(0.84, 0.88, 0.94), sunTone, 0.35), lit);
        cTone = mix(skyCol * 0.85, cTone, exp(-t * 0.13));
        float alpha = 1.0 - exp(-dens * 0.60);
        volCol += trans * cTone * alpha;
        trans *= (1.0 - alpha);
        if (trans < 0.04) break;
      }
    }
    t += 0.27 + t * 0.068;
  }
  col = volCol + col * trans;
  col = mix(skyTone * 0.18, col, smoothstep(0.0, 0.24, uv.y));
  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

/**
 * 预设 5：微距经纬织物 / 手工棉麻画布质感（支持 2D 相机推拉、共享 3D 视差与任意底色）
 * 可选 Uniforms: u_camScale, u_camX, u_camY, u_weaveScale, 共享相机视差, u_baseTint (vec3)
 */
export const WOVEN_FABRIC_MACRO_SHADER = `${PRESET_COMMON_GLSL}
uniform float u_camScale;
uniform float u_camX;
uniform float u_camY;
uniform float u_weaveScale;
uniform vec3 u_baseTint;

void main() {
  float camScale = u_camScale > 0.01 ? u_camScale : 1.0;
  float ws = u_weaveScale > 0.05 ? u_weaveScale : 1.0;
  vec3 baseTone = dot(u_baseTint, u_baseTint) > 0.001 ? u_baseTint : vec3(0.46, 0.44, 0.40);
  vec2 cShift = camParallaxShift(0.08, 0.06);

  vec2 center = 0.5 * u_res;
  vec2 localPx = (gl_FragCoord.xy - center - vec2(u_camX - cShift.x * u_res.x, -u_camY - cShift.y * u_res.y)) / camScale + center;
  vec2 uv = localPx / max(vec2(1.0), u_res);

  float folds = fbm(uv * vec2(6.5, 4.2)) * 0.55 + sin(uv.x * 16.0 + fbm4(uv * 5.0) * 4.2) * 0.18;
  float fx = fbm((uv + vec2(0.004, 0.0)) * vec2(6.5, 4.2)) * 0.55;
  float fy = fbm((uv + vec2(0.0, 0.004)) * vec2(6.5, 4.2)) * 0.55;

  vec2 wUV = uv + vec2(folds * 0.012, folds * 0.008);
  float warp = sin(wUV.x * 780.0 * ws + noise(wUV * 60.0) * 2.4);
  float weft = sin(wUV.y * 480.0 * ws + noise(wUV * 55.0 + 7.3) * 2.4);
  float weave = 0.5 + 0.5 * mix(warp, weft, step(0.0, sin(wUV.x * 390.0 * ws) * sin(wUV.y * 240.0 * ws)));
  float slub = noise(vec2(wUV.x * 36.0 * ws, wUV.y * 250.0 * ws)) * 0.12 + noise(vec2(wUV.x * 280.0 * ws, wUV.y * 34.0 * ws)) * 0.10;

  vec3 nrm = normalize(vec3((folds - fx) * 10.0 + warp * 0.16, (folds - fy) * 10.0 + weft * 0.16, 1.0));
  float lit = 0.64 + 0.44 * max(0.0, dot(nrm, normalize(vec3(-0.35, 0.48, 0.82))));
  float patina = fbm4(uv * vec2(9.0, 7.0));

  vec3 col = mix(baseTone * 0.82, baseTone * 1.16, weave * 0.65 + slub);
  col *= mix(0.86, 1.08, patina) * lit;

  fragColor = vec4(filmGrade(col, v_uv), 1.0);
}
`;

/**
 * 预设 6：解析法线多谐波丝绸流光场（品牌主视觉 / 庆典 / 柔光渐变背景）
 * 可选 Uniforms: u_waveSpeed, 共享相机视差, u_primaryCol (vec3), u_highlightCol (vec3)
 */
export const SILK_WAVE_BANNER_SHADER = `${PRESET_COMMON_GLSL}
uniform float u_waveSpeed;
uniform vec3 u_primaryCol;
uniform vec3 u_highlightCol;

void main() {
  vec2 cShift = camParallaxShift(0.14, 0.08);
  vec2 uv = v_uv + cShift * 0.45;
  float spd = u_waveSpeed > 0.01 ? u_waveSpeed : 1.0;
  float t = u_time * spd;

  vec3 primaryCol = dot(u_primaryCol, u_primaryCol) > 0.001 ? u_primaryCol : vec3(0.42, 0.12, 0.10);
  vec3 hiCol = dot(u_highlightCol, u_highlightCol) > 0.001 ? u_highlightCol : vec3(0.95, 0.66, 0.34);

  float wave1 = sin(uv.x * 7.5 - t * 2.2 + uv.y * 2.4) * 0.55;
  float wave2 = cos(uv.x * 13.0 - t * 3.1 - uv.y * 4.2) * 0.28;
  float wave3 = fbm4(vec2(uv.x * 5.0 - t * 0.55, uv.y * 4.0)) * 0.45;
  float h = wave1 + wave2 + wave3;

  float e = 0.012;
  float hx = sin((uv.x + e) * 7.5 - t * 2.2 + uv.y * 2.4) * 0.55
           + cos((uv.x + e) * 13.0 - t * 3.1 - uv.y * 4.2) * 0.28;
  float hy = sin(uv.x * 7.5 - t * 2.2 + (uv.y + e) * 2.4) * 0.55
           + cos(uv.x * 13.0 - t * 3.1 - (uv.y + e) * 4.2) * 0.28;
  vec3 nrm = normalize(vec3((h - hx) * 18.0, (h - hy) * 14.0, 1.0));

  vec3 lightDir = normalize(vec3(0.42, 0.55, 0.72));
  float diff = clamp(dot(nrm, lightDir), 0.0, 1.0);
  float spec = pow(clamp(dot(reflect(-lightDir, nrm), vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 14.0);
  float weave = 0.94 + 0.06 * sin(uv.x * 420.0) * sin(uv.y * 320.0);

  vec3 col = mix(primaryCol * 0.32, primaryCol * 1.15, diff * 0.88 + 0.12) * weave;
  col += hiCol * spec * 0.34;
  float ray = exp(-sq((uv.x * 0.85 - uv.y * 0.55 - 0.12 + sin(t * 0.15) * 0.08) / 0.26));
  col += hiCol * ray * 0.16;

  fragColor = vec4(filmGrade(col, v_uv), 1.0);
}
`;

/**
 * 预设 7：屏幕空间各向同性反投影 · 航拍万家灯火与升腾微星屑（现代都市 / 时代愿景 / 科技夜景 / 纪实尾声）
 * 核心原理：在透视地面坐标 `(worldX, perspZ)` 内排布街区密度，再反投影回屏幕 UV 做各向同性圆形点距计算，
 * 彻底消除传统透视点阵的横向拉长粗杠，配合 `fwidth` 锐利蜿蜒路网、谷雾地平溶边与升腾微米十字星屑。
 * 可选 Uniforms: u_horizon (0.3..0.75), u_glowIntensity (>0), u_stardust (-1 关闭，默认 0.8), 共享相机视差, u_skyTint (vec3), u_lightTint (vec3), u_roadTint (vec3)
 */
export const AERIAL_CITYLIGHTS_SHADER = `${PRESET_COMMON_GLSL}
uniform float u_horizon;
uniform float u_glowIntensity;
uniform float u_stardust;
uniform vec3 u_skyTint;
uniform vec3 u_lightTint;
uniform vec3 u_roadTint;

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / max(1.0, u_res.y);
  vec2 cShift = camParallaxShift(0.16, 0.07);
  float horiz = clamp((u_horizon > 0.05 ? u_horizon : 0.56) - cShift.y * 0.45, 0.28, 0.78);
  float glowAmp = u_glowIntensity > 0.01 ? clamp(u_glowIntensity, 0.2, 2.2) : 1.0;
  float dustAmp = u_stardust < -0.5 ? 0.0 : (u_stardust > 0.001 ? clamp(u_stardust, 0.0, 2.0) : 0.80);

  vec3 skyDeep = dot(u_skyTint, u_skyTint) > 0.001 ? u_skyTint : vec3(0.016, 0.028, 0.058);
  vec3 lightWarm = dot(u_lightTint, u_lightTint) > 0.001 ? u_lightTint : vec3(1.00, 0.82, 0.48);
  vec3 roadGold = dot(u_roadTint, u_roadTint) > 0.001 ? u_roadTint : vec3(1.00, 0.72, 0.34);
  vec3 lightCool = vec3(0.76, 0.88, 1.00);

  // 1. 深邃夜空、城市暖光穹顶与连绵远山剪影（远景底座自然溶入谷雾防硬边）
  vec3 skyCol = mix(skyDeep * 2.15, skyDeep * 0.72, smoothstep(horiz, 1.0, uv.y));
  float dome = exp(-sq((uv.x - 0.50 + cShift.x * 0.25) / 0.42)) * exp(-max(0.0, uv.y - horiz) * 7.8);
  skyCol += lightWarm * dome * 0.18 * glowAmp;

  float ridgeFar = horiz + 0.045 + ridgeFbm(vec2((uv.x + cShift.x * 0.42) * 2.6 + 0.9, 1.2)) * 0.115;
  float ridgeNear = horiz + 0.018 + ridgeFbm(vec2((uv.x + cShift.x * 0.65) * 3.8 + 3.4, 2.7)) * 0.068;
  vec3 col = skyCol;
  if (uv.y >= horiz) {
    float farMask = 1.0 - smoothstep(ridgeFar - 0.014, ridgeFar + 0.014, uv.y);
    float nearMask = 1.0 - smoothstep(ridgeNear - 0.010, ridgeNear + 0.010, uv.y);
    col = mix(col, skyDeep * 0.92 + lightWarm * 0.03 * dome, farMask * 0.82);
    col = mix(col, skyDeep * 0.56, nearMask * 0.90);
    float mistBand = exp(-max(0.0, uv.y - horiz) * 26.0);
    col = mix(col, skyDeep * 1.45 + lightWarm * 0.12 * dome, mistBand * 0.42);
  } else {
    // 2. 透视地面坐标 + fwidth 抗锯齿蜿蜒金丝路网 + 屏幕空间各向同性反投影菱钻灯火
    float d = max(0.008, horiz - uv.y);
    float perspZ = 1.0 / (d + 0.045);
    float camPanX = cShift.x * 0.65 + u_time * 0.012;
    float worldX = (uv.x - 0.5 + camPanX) * perspZ * 0.42;

    float valleyDepth = smoothstep(0.0, 0.28, d);
    col = mix(skyDeep * 1.15 + lightWarm * 0.07 * dome, skyDeep * 0.34, valleyDepth);

    // 蜿蜒主干道与支路流光（使用 fwidth 锁死 1.5px 抗锯齿线宽）
    float bend1 = sin(perspZ * 0.38 + 0.6) * 0.55 + cos(perspZ * 0.19 - 0.4) * 0.35;
    float roadCoord1 = (worldX - bend1) * 0.85;
    float roadDist1 = abs(fract(roadCoord1 + 0.5) - 0.5);
    float fw1 = max(0.0025, fwidth(roadCoord1) * 1.25);
    float artery1 = (1.0 - smoothstep(fw1 * 0.45, fw1 * 1.85, roadDist1)) * smoothstep(0.008, 0.055, d);

    float bend2 = cos(worldX * 0.46 - 0.5) * 0.45;
    float roadCoord2 = (perspZ * 0.45 - bend2) * 0.72;
    float roadDist2 = abs(fract(roadCoord2 + 0.5) - 0.5);
    float fw2 = max(0.0025, fwidth(roadCoord2) * 1.20);
    float artery2 = (1.0 - smoothstep(fw2 * 0.45, fw2 * 1.80, roadDist2)) * smoothstep(0.012, 0.070, d);

    float district = smoothstep(0.28, 0.74, fbm4(vec2(worldX * 0.22 + 1.7, perspZ * 0.16 + 0.5)));
    float depthAtt = exp(-perspZ * 0.052) * smoothstep(0.006, 0.036, d);
    col += roadGold * (artery1 * 0.62 + artery2 * 0.42) * (0.35 + 0.65 * district) * depthAtt * glowAmp;

    // 透视格点生成街区灯火中心 -> 反投影回屏幕 UV 算各向同性圆形点距（零横向拉伸！）
    vec2 gridScale = vec2(2.6, 2.2);
    vec2 cellBase = floor(vec2(worldX, perspZ) * gridScale);
    vec3 lightsSum = vec3(0.0);
    for (int gy = -1; gy <= 1; gy++) {
      for (int gx = -1; gx <= 1; gx++) {
        vec2 cid = cellBase + vec2(float(gx), float(gy));
        float h1 = hash21(cid + vec2(11.7, 23.1));
        float h2 = hash21(cid + vec2(47.3, 5.9));
        float h3 = hash21(cid + vec2(83.1, 31.7));
        float cluster = smoothstep(0.22, 0.72, fbm4(cid * 0.11 + vec2(2.4, 1.3)));
        if (h1 < 0.20 + cluster * 0.68) {
          vec2 wp = (cid + vec2(0.18 + 0.64 * h2, 0.18 + 0.64 * h3)) / gridScale;
          if (wp.y > 1.05 && wp.y < 24.0) {
            float ld = (1.0 / wp.y) - 0.045;
            if (ld > 0.004) {
              float luvY = horiz - ld;
              float luvX = 0.5 - camPanX + wp.x / max(0.25, wp.y * 0.42);
              float distIso = length((uv - vec2(luvX, luvY)) * vec2(aspect, 1.0));
              float dotRad = mix(0.0014, 0.0044, clamp(ld * 2.2, 0.0, 1.0)) * (0.72 + 0.56 * h3);
              float core = exp(-sq(distIso / max(0.00055, dotRad)));
              float halo = exp(-distIso / max(0.0016, dotRad * 3.1)) * 0.24;
              float twinkle = 0.78 + 0.22 * sin(u_time * (1.8 + h2 * 2.8) + h1 * 6.2831);
              vec3 lc = mix(lightWarm, lightCool, step(0.84, h3) * 0.72);
              float farSoft = smoothstep(0.004, 0.032, ld);
              lightsSum += lc * (core * 1.35 + halo) * twinkle * farSoft * (0.55 + 0.65 * cluster);
            }
          }
        }
      }
    }
    col += lightsSum * glowAmp;

    // 柔和地平谷雾衔接（消除透视无限远处噪点与硬边界）
    float horizMist = exp(-d * 34.0);
    col = mix(col, skyDeep * 1.45 + lightWarm * 0.14 * dome, horizMist * 0.58);
  }

  // 3. 可选升腾微米 HDR 十字星屑（u_stardust >= 0 时由城火袅袅升向夜空）
  if (dustAmp > 0.001) {
    vec2 sp = vec2((uv.x + cShift.x * 0.28) * aspect * 18.0, (uv.y - u_time * 0.036) * 18.0);
    vec2 sc = floor(sp);
    vec2 sf = fract(sp) - 0.5;
    float sh1 = hash21(sc + vec2(9.1, 71.3));
    float sh2 = hash21(sc + vec2(27.4, 15.8));
    if (sh1 > 0.74) {
      vec2 off = vec2(sh2 - 0.5, fract(sh1 * 17.3) - 0.5) * 0.62;
      vec2 q = sf - off;
      float r = length(q);
      float glint = exp(-r * 22.0) + exp(-abs(q.x) * 48.0) * exp(-abs(q.y) * 9.5) * 0.35 + exp(-abs(q.y) * 48.0) * exp(-abs(q.x) * 9.5) * 0.35;
      float tw = 0.55 + 0.45 * sin(u_time * (2.4 + sh2 * 3.0) + sh1 * 6.2831);
      float band = smoothstep(0.06, 0.42, uv.y) * (1.0 - smoothstep(0.76, 0.99, uv.y));
      col += mix(lightWarm, vec3(1.0, 0.96, 0.86), 0.45) * glint * tw * band * 0.52 * dustAmp;
    }
  }

  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

/**
 * 预设 8：万丈云海深谷与苍茫破雾天光（100% 纯代码电影水墨云海意境）
 * - 高空俯瞰深谷，层峦如黛沉入滚滚银金云海，一束空灵苍白暖光斜贯谷心（u_pan）
 */
export const CLIFF_ABYSS_WIND_SHADER = `${PRESET_COMMON_GLSL}
uniform float u_pan;

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / max(1.0, u_res.y);

  // 1. 辽阔苍茫的冷银暮色长空（右上透出空灵微暖天光）
  vec3 zenith = vec3(0.055, 0.082, 0.118);
  vec3 midSky = vec3(0.185, 0.228, 0.276);
  vec3 horiz = vec3(0.48, 0.50, 0.51);
  vec3 col = mix(horiz, midSky, smoothstep(0.38, 0.72, uv.y));
  col = mix(col, zenith, smoothstep(0.68, 1.0, uv.y));

  // 高空柔润流云与右上微暖苍金天光
  vec2 sunPos = vec2(0.76, 0.74);
  float sDist = length((uv - sunPos) * vec2(aspect, 1.0));
  col += vec3(0.96, 0.88, 0.72) * exp(-sDist * 2.3) * 0.42;

  float skyCloud = fbm(vec2(uv.x * 2.5 - u_time * 0.022 + u_pan * 0.2, uv.y * 4.4));
  col = mix(col, vec3(0.72, 0.74, 0.76), smoothstep(0.46, 0.82, skyCloud) * smoothstep(0.42, 0.96, uv.y) * 0.34);

  // 斜贯深谷的寂静丁达尔天光（营造苍茫纵深天光！）
  vec2 dRay = (uv - sunPos) * vec2(aspect, 1.0);
  float rayAxis = dRay.x + dRay.y * 0.45;
  float beam = exp(-sq(rayAxis / 0.32)) * smoothstep(0.05, 0.88, uv.y);
  float streaks = 0.60 + 0.40 * sin(rayAxis * 22.0 + 0.4) * cos(rayAxis * 11.0);
  col += vec3(0.98, 0.90, 0.76) * beam * streaks * 0.24;

  // 2. 五层由远及近的深谷黛青险峰与层叠翻涌云海（彻底拉开千山万壑纵深感！）
  for (int li = 0; li < 5; li++) {
    float fl = float(li);
    float du = fl / 4.0;
    float px = uv.x * (1.65 + fl * 0.55) + u_pan * (0.14 + fl * 0.24) + fl * 3.87;
    // 左侧高耸悬崖压境，右侧豁然塌陷为万丈深谷！
    float gorgeSlope = mix(0.14, -0.14, smoothstep(0.12, 0.88, uv.x));
    float baseH = 0.54 - fl * 0.074 + gorgeSlope * (0.45 + du * 0.55);
    float peak = ridgeFbm(vec2(px, fl * 1.93 + 1.2)) * (0.20 - fl * 0.014);
    float ridgeH = baseH + peak;

    // 峡谷间滚滚流淌的银白云瀑
    float mistH = ridgeH - 0.04;
    float mistBand = exp(-sq((uv.y - mistH) / (0.095 - du * 0.015)));
    float mistBillow = fbm4(vec2(uv.x * 3.4 - u_time * (0.032 + fl * 0.010), uv.y * 6.5 + fl * 2.1));
    vec3 mistCol = mix(vec3(0.58, 0.64, 0.70), vec3(0.88, 0.84, 0.76), exp(-sDist * 2.0) * 0.55);
    col = mix(col, mistCol, mistBand * smoothstep(0.24, 0.78, mistBillow) * (0.58 - du * 0.08));

    if (uv.y < ridgeH) {
      float ridgeN = baseH + ridgeFbm(vec2(px + 0.022, fl * 1.93 + 1.2)) * (0.20 - fl * 0.014);
      float slope = clamp((ridgeN - ridgeH) * 24.0, -1.0, 1.0);
      float below = clamp((ridgeH - uv.y) * 9.0, 0.0, 1.0);
      float tex = fbm(vec2(px * 10.5, uv.y * 24.0 + fl));

      vec3 farBlue = vec3(0.34, 0.42, 0.50);
      vec3 nearSlate = vec3(0.035, 0.052, 0.072);
      vec3 mCol = mix(farBlue, nearSlate, pow(du, 0.74)) * (0.78 + 0.40 * tex);

      // 脊线微暖背光轮廓
      mCol += vec3(0.92, 0.86, 0.74) * smoothstep(-0.2, 0.75, slope) * exp(-below * 13.0) * (0.24 - du * 0.04);
      // 谷底深深漫入乳白翻涌云海
      float valleyFog = smoothstep(0.18, 0.90, below) * (0.72 - du * 0.34);
      mCol = mix(mCol, mistCol * 0.92, valleyFog * (0.5 + 0.5 * mistBillow));

      float aa = 1.0 - smoothstep(ridgeH - 0.0025, ridgeH + 0.0025, uv.y);
      col = mix(col, mCol, aa);
    }
  }

  // 右下深谷底部的深邃翻涌云雾漩涡
  float gorgeMist = (1.0 - smoothstep(0.0, 0.42, uv.y)) * smoothstep(0.28, 0.92, uv.x);
  float gWave = fbm(vec2(uv.x * 3.8 - u_time * 0.045, uv.y * 7.5 - u_time * 0.022));
  col = mix(col, vec3(0.56, 0.62, 0.68), gorgeMist * smoothstep(0.32, 0.82, gWave) * 0.45);

  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

/**
 * 预设 9：青绿破晓群峰、万丈体积朝阳神光与蜿蜒金辉河谷
 * - 矿石质感青绿/石青/泥金法线受光群峰、炽烈白金朝阳神光柱与纵贯谷心的 S 形闪烁金江（u_pan, u_dawnOpen, u_valleyMix）
 */
export const DAWN_TERRACE_SUNRISE_SHADER = `${PRESET_COMMON_GLSL}
uniform float u_pan;
uniform float u_dawnOpen;
uniform float u_valleyMix; // 0 = 壮阔青绿破晓群山, 1 = 敞开清江河谷迎接高铁与今日青绿新城

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / max(1.0, u_res.y);
  float vm = clamp(u_valleyMix, 0.0, 1.0);
  vec2 sunPos = mix(vec2(0.58 - u_pan * 0.08, 0.74 + u_pan * 0.02), vec2(0.75 - u_pan * 0.06, 0.78), vm);

  // 1. 清朗灿烂的青明破晓天穹：钴蓝天顶 -> 翠青中天 -> 暖金杏霞水际
  vec3 skyTop = vec3(0.16, 0.45, 0.68);
  vec3 skyMid = vec3(0.54, 0.76, 0.81);
  vec3 skyHor = vec3(1.00, 0.88, 0.58);
  vec3 col = mix(skyHor, skyMid, smoothstep(0.42, 0.72, uv.y));
  col = mix(col, skyTop, smoothstep(0.68, 1.0, uv.y));

  // 朝阳染金的高空流润晨云
  float cl = fbm(vec2(uv.x * 3.3 + u_pan * 0.25 - u_time * 0.012, uv.y * 5.0));
  col = mix(col, vec3(1.0, 0.96, 0.82), smoothstep(0.46, 0.84, cl) * smoothstep(0.48, 0.94, uv.y) * 0.48);

  // 炽烈 HDR 白金朝阳核心 + 漫射体积丁达尔神光柱
  vec2 toSun = (uv - sunPos) * vec2(aspect, 1.0);
  float sDist = length(toSun);
  float sAng = sDist > 1e-5 ? atan(toSun.y, toSun.x) : 0.0;
  float rays = pow(0.5 + 0.5 * sin(sAng * 14.0 + fbm4(vec2(sAng * 3.0, u_time * 0.07)) * 3.2), 2.4);
  col += vec3(1.0, 0.86, 0.50) * exp(-sDist * 2.15) * (0.48 + 0.34 * rays);
  col += vec3(1.08, 1.02, 0.90) * (1.0 - smoothstep(0.032, 0.056, sDist)) * 1.35;

  // 2. 五层宋画《千里江山》石青/石绿/泥金法线受光矿石群峰
  vec3 hillCols[5];
  hillCols[0] = vec3(0.20, 0.47, 0.56); // 远峰石青
  hillCols[1] = vec3(0.15, 0.46, 0.47); // 中远青黛
  hillCols[2] = vec3(0.13, 0.45, 0.36); // 中景松石绿
  hillCols[3] = vec3(0.15, 0.47, 0.26); // 朝阳翠绿梯田山
  hillCols[4] = vec3(0.11, 0.37, 0.19); // 近景苍翠近景林峦

  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float baseY = 0.62 - fi * 0.066;
    float basinDip = exp(-sq((uv.x - 0.54) / 0.35)) * (0.04 + fi * 0.025) * (0.45 + 0.55 * vm);
    float px = uv.x * (1.82 + fi * 0.42) + u_pan * (0.20 + fi * 0.24) + fi * 2.4;
    float mtnShape = ridgeFbm(vec2(px, 1.2 + fi * 1.5)) * (0.18 - fi * 0.018);
    float ridge = baseY - basinDip + mtnShape - 0.05;

    if (i >= 4 && vm > 0.01) {
      ridge = mix(ridge, 0.38, vm * 0.65);
    }

    if (uv.y < ridge) {
      float depth = clamp((ridge - uv.y) * 7.0, 0.0, 1.0);
      float cun = fbm(vec2(px * (9.0 + fi * 2.5), uv.y * 15.0 + px * 2.0));
      float cunDx = fbm(vec2((px + 0.015) * (9.0 + fi * 2.5), uv.y * 15.0 + (px + 0.015) * 2.0));
      float cunDy = fbm(vec2(px * (9.0 + fi * 2.5), (uv.y + 0.008) * 15.0 + px * 2.0));
      vec3 mNorm = normalize(vec3((cun - cunDx) * 7.2, (cun - cunDy) * 7.2, 1.0));
      float sunSlope = clamp(dot(mNorm, normalize(vec3(0.55, 0.58, 0.60))), 0.0, 1.0);
      vec3 shadowTint = mix(vec3(0.08, 0.22, 0.34), hillCols[i] * 0.62, 0.55);
      vec3 mCol = mix(shadowTint, hillCols[i] * 1.24, sunSlope) * (0.82 + 0.34 * cun);

      // 青绿泥金描边：朝阳倾洒在每道山脊顶缘
      float rimGold = exp(-depth * 11.5) * exp(-abs(uv.x - sunPos.x) * 1.25);
      mCol += vec3(0.98, 0.80, 0.36) * rimGold * 0.72;

      // 中近景山麓梯田流金等高线
      if (i >= 3) {
        float contour = fract((ridge - uv.y) * 14.5 + sin(px * 3.0 + fi) * 0.42);
        float terraceRim = 1.0 - smoothstep(0.0, 0.11, abs(contour - 0.5));
        mCol = mix(mCol, mCol * 1.26 + vec3(0.24, 0.17, 0.04), terraceRim * 0.44);
      }

      // 群山褶皱间流动的乳金晨雾
      float vMist = fbm4(vec2(uv.x * 3.0 - u_time * 0.018, uv.y * 6.0 + fi));
      float fog = smoothstep(0.04, 0.26, ridge - uv.y) * (1.0 - smoothstep(0.22, 0.58, uv.y)) * vMist * (0.56 - fi * 0.08);
      col = mix(mCol, vec3(0.99, 0.93, 0.78), clamp(fog, 0.0, 0.62));
    }
  }

  // 3. 青绿肥沃青绿河谷与纵贯前景的 S 形闪烁江水（随 u_valleyMix 平滑渐显，渐显零水平接缝！）
  if (vm > 0.005 && uv.y < 0.385) {
    float vy = (0.385 - uv.y) / 0.385;
    float perspLand = 1.0 / (0.14 + vy);
    float groveTex = fbm(vec2(uv.x * 26.0 + u_pan * 1.2, perspLand * 2.2));
    float fields = fbm4(vec2(uv.x * 12.0, vy * 18.0));
    vec3 valleyGreen = mix(vec3(0.17, 0.41, 0.21), vec3(0.08, 0.24, 0.13), vy) * (0.72 + 0.50 * groveTex);
    valleyGreen = mix(valleyGreen, vec3(0.28, 0.47, 0.22), smoothstep(0.55, 0.82, fields) * 0.38);
    valleyGreen += vec3(0.16, 0.12, 0.04) * exp(-abs(uv.x - 0.56) * 1.9) * (1.0 - vy * 0.55);
    col = mix(col, valleyGreen, (1.0 - smoothstep(0.362, 0.385, uv.y)) * vm);

    // S 形清江自远山城麓蜿蜒淌向画底前景（粼粼朝阳金光）
    float riverCenter = 0.54 + sin(vy * 3.5 + 0.55) * 0.10;
    float riverHalfW = mix(0.048, 0.195, pow(vy, 1.16));
    float rDist = abs(uv.x - riverCenter);
    float inRiver = 1.0 - smoothstep(riverHalfW - 0.008, riverHalfW + 0.014, rDist);

    if (inRiver > 0.01) {
      float perspW = 1.0 / (0.05 + vy * 0.95);
      float rip = fbm4(vec2(uv.x * 25.0 + u_time * 0.18, perspW * 2.4 - u_time * 0.32));
      float microSparkle = pow(max(0.0, sin(uv.y * 215.0 - u_time * 3.2 + rip * 10.0)), 4.0);
      vec3 riverCol = mix(vec3(0.13, 0.40, 0.49), vec3(0.26, 0.56, 0.63), rip);
      float glint = exp(-sq((uv.x - riverCenter - 0.018 + (rip - 0.5) * 0.042) / (riverHalfW * 0.52)));
      riverCol += vec3(1.0, 0.88, 0.52) * glint * (0.48 + 0.72 * microSparkle);
      float shoreShadow = smoothstep(riverHalfW - 0.038, riverHalfW, rDist);
      riverCol = mix(riverCol, vec3(0.09, 0.24, 0.18), shoreShadow * 0.52);
      col = mix(col, riverCol, inRiver * (1.0 - smoothstep(0.360, 0.385, uv.y)) * vm);
    }

    float horizMist = exp(-sq((uv.y - 0.368) / 0.045)) * (0.45 + 0.55 * fbm4(vec2(uv.x * 4.0 - u_time * 0.02, uv.y * 12.0)));
    col = mix(col, vec3(0.98, 0.93, 0.78), horizMist * 0.44 * vm);
  }

  // 4. 破晓初启瞬间的暖金微光溢散
  float openFlash = 1.0 - clamp(u_dawnOpen, 0.0, 1.0);
  col += vec3(1.0, 0.90, 0.68) * openFlash * openFlash * 0.52;
  col += vec3(1.0, 0.86, 0.52) * exp(-sDist * 1.8) * 0.14;

  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

/**
 * 预设 10：电影逆光熔金剪影 × 宽幅变形镜头眩光（Anamorphic Streak）
 * - 深邃暖棕绛紫破晓天幕 + 低角度熔金朝阳水平变形光斑 + 逆光暖黑远山剪影（u_pan, u_dawnOpen）
 */
export const GOLDEN_BOKEH_CINEMA_SHADER = `${PRESET_COMMON_GLSL}
uniform float u_pan;
uniform float u_dawnOpen;

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / max(1.0, u_res.y);
  vec2 sunPos = vec2(0.68 - u_pan * 0.06, 0.56);
  vec2 toSun = (uv - sunPos) * vec2(aspect, 1.0);
  float sDist = length(toSun);

  // 1. 东方电影感深邃暖棕绛紫 → 熔金破晓天幕
  vec3 zenith = vec3(0.085, 0.088, 0.138);
  vec3 mid    = vec3(0.42, 0.26, 0.20);
  vec3 horiz  = vec3(1.04, 0.70, 0.30);
  vec3 col = mix(horiz, mid, smoothstep(0.36, 0.70, uv.y));
  col = mix(col, zenith, smoothstep(0.64, 1.0, uv.y));

  // 低角度炽烈熔金朝阳 + 变形电影镜头水平暖金眩光条（Anamorphic Streak！）
  col += vec3(1.0, 0.62, 0.22) * exp(-sDist * 2.0) * 0.78;
  col += vec3(1.0, 0.88, 0.56) * exp(-sDist * 6.5) * 0.82;
  col += vec3(1.30, 1.15, 0.88) * (1.0 - smoothstep(0.016, 0.056, sDist)) * 1.15;
  float streak = exp(-abs(uv.y - sunPos.y) * 42.0) * exp(-abs(uv.x - sunPos.x) * 2.2);
  col += vec3(1.0, 0.82, 0.48) * streak * 0.42;

  // 柔焦晨云金边
  float cl = fbm(vec2(uv.x * 2.6 - u_time * 0.012, uv.y * 5.2));
  col = mix(col, vec3(1.0, 0.84, 0.56), smoothstep(0.48, 0.84, cl) * smoothstep(0.42, 0.92, uv.y) * 0.38);

  // 2. 三层极简逆光暖黑远山剪影（留白 68% 给熔金晨光！）
  for (int li = 0; li < 3; li++) {
    float fl = float(li);
    float du = fl / 2.0;
    float px = uv.x * (1.6 + fl * 0.6) + u_pan * (0.14 + fl * 0.22) + fl * 3.7;
    float baseH = 0.43 - fl * 0.075;
    float ridgeH = baseH + ridgeFbm(vec2(px, fl * 2.4 + 1.1)) * (0.14 - fl * 0.02);
    if (uv.y < ridgeH) {
      float below = clamp((ridgeH - uv.y) * 10.0, 0.0, 1.0);
      vec3 sil = mix(vec3(0.24, 0.15, 0.11), vec3(0.032, 0.024, 0.022), pow(du, 0.72));
      // 逆光边缘金晕绕射（Rim Light Bloom）
      float rim = exp(-below * 16.0) * exp(-abs(uv.x - sunPos.x) * 1.35);
      sil += vec3(1.0, 0.74, 0.34) * rim * (0.68 - du * 0.16);
      col = mix(col, sil, 1.0 - smoothstep(ridgeH - 0.003, ridgeH + 0.003, uv.y));
    }
  }

  // 3. 底部逆光熔金水面柔和倒影
  float waterBand = 1.0 - smoothstep(0.0, 0.24, uv.y);
  float rip = fbm4(vec2(uv.x * 30.0 - u_time * 0.16, uv.y * 65.0));
  float sunCol = exp(-sq((uv.x - sunPos.x) / 0.22));
  col += vec3(1.0, 0.74, 0.34) * waterBand * sunCol * (0.32 + 0.68 * rip) * 0.34;

  float openFlash = 1.0 - clamp(u_dawnOpen, 0.0, 1.0);
  col += vec3(1.0, 0.90, 0.68) * openFlash * openFlash * 0.55;
  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

/**
 * 预设 11：浓墨重彩·敦煌石青泥金漆画重峦与洒金河道
 * - 深邃青金石天顶与古漆肌理、石青孔雀绿 24K 泥金勾勒双线山脊与透视碎波河道（u_pan, u_dawnOpen）
 */
export const LAPIS_GOLD_LACQUER_SHADER = `${PRESET_COMMON_GLSL}
uniform float u_pan;
uniform float u_dawnOpen;

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / max(1.0, u_res.y);
  vec2 sunPos = vec2(0.76 - u_pan * 0.04, 0.76);
  float sDist = length((uv - sunPos) * vec2(aspect, 1.0));

  // 1. 古漆烫金底色：深青金石天顶 → 复古宣纸泥金云天
  float lacquerTex = fbm(uv * vec2(55.0, 35.0)) * 0.07 + noise(uv * vec2(220.0, 140.0)) * 0.03;
  vec3 skyTop = vec3(0.052, 0.135, 0.245);
  vec3 skyMid = vec3(0.145, 0.295, 0.375);
  vec3 skyHor = vec3(0.84, 0.68, 0.42);
  vec3 col = mix(skyHor, skyMid, smoothstep(0.36, 0.68, uv.y));
  col = mix(col, skyTop, smoothstep(0.64, 1.0, uv.y)) - lacquerTex;

  // 烫金圆日与工笔金霞晕
  col += vec3(0.98, 0.78, 0.36) * exp(-sDist * 2.8) * 0.45;
  col += vec3(1.12, 0.92, 0.56) * (1.0 - smoothstep(0.034, 0.046, sDist)) * 1.15;

  // 2. 五层敦煌石青/孔雀石绿/朱砂泥金漆画重峦
  vec3 mineral[5];
  mineral[0] = vec3(0.09, 0.24, 0.38); // 极深青金石
  mineral[1] = vec3(0.07, 0.28, 0.34); // 石青孔雀蓝
  mineral[2] = vec3(0.07, 0.30, 0.25); // 浓重石绿
  mineral[3] = vec3(0.11, 0.26, 0.18); // 墨翠松绿
  mineral[4] = vec3(0.16, 0.12, 0.08); // 赭石漆底

  for (int li = 0; li < 5; li++) {
    float fl = float(li);
    float px = uv.x * (1.85 + fl * 0.45) + u_pan * (0.15 + fl * 0.20) + fl * 3.1;
    float baseH = 0.58 - fl * 0.082;
    float ridgeH = baseH + ridgeFbm(vec2(px, fl * 1.9 + 0.5)) * (0.18 - fl * 0.018);

    if (uv.y < ridgeH) {
      float below = clamp((ridgeH - uv.y) * 8.0, 0.0, 1.0);
      float cun = ridgeFbm(vec2(px * 6.5, uv.y * 14.0 + fl * 2.2));
      vec3 mCol = mineral[li] * (0.70 + 0.56 * cun) - lacquerTex * 0.5;

      // 标志性 24K 泥金勾勒双线山脊（国画重彩金碧山水神韵！）
      float goldLine1 = exp(-sq(below * 22.0));
      float goldLine2 = exp(-sq((below - 0.18) * 28.0)) * 0.42;
      mCol += vec3(1.00, 0.80, 0.36) * (goldLine1 * 0.92 + goldLine2);

      // 山脚洒金云烟带
      float goldFog = smoothstep(0.28, 0.95, below) * 0.42 * (0.5 + 0.5 * fbm4(uv * 5.5 - u_time * 0.015));
      mCol = mix(mCol, vec3(0.76, 0.62, 0.38), goldFog);
      col = mix(col, mCol, 1.0 - smoothstep(ridgeH - 0.0022, ridgeH + 0.0022, uv.y));
    }
  }

  // 3. 底部单道蜿蜒青金洒金清江（自然透视河道 + 24K 泥金碎波，彻底去除生硬重复折线！）
  if (uv.y < 0.25) {
    float vy = (0.25 - uv.y) / 0.25;
    float rc = 0.54 + sin(vy * 3.2 + 0.45) * 0.11;
    float rw = mix(0.042, 0.20, pow(vy, 1.15));
    float bankTex = fbm(vec2(uv.x * 16.0, vy * 12.0));
    vec3 bankCol = mix(vec3(0.07, 0.15, 0.13), vec3(0.14, 0.10, 0.06), bankTex) - lacquerTex * 0.4;
    col = mix(col, bankCol, (1.0 - smoothstep(0.21, 0.25, uv.y)) * 0.92);

    float inRiver = (1.0 - smoothstep(rw - 0.008, rw + 0.015, abs(uv.x - rc))) * (1.0 - smoothstep(0.21, 0.25, uv.y));
    if (inRiver > 0.01) {
      float rip = fbm4(vec2(uv.x * 26.0 + u_time * 0.15, (1.0 / (0.06 + vy)) * 2.2 - u_time * 0.25));
      float goldSpark = pow(smoothstep(0.45, 0.92, rip), 1.8);
      vec3 water = mix(vec3(0.04, 0.15, 0.25), vec3(0.10, 0.28, 0.38), rip);
      water += vec3(0.98, 0.78, 0.36) * goldSpark * 0.65;
      col = mix(col, water, inRiver * 0.94);
    }
  }

  float openFlash = 1.0 - clamp(u_dawnOpen, 0.0, 1.0);
  col += vec3(1.0, 0.88, 0.60) * openFlash * openFlash * 0.46;
  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

/**
 * 预设 12：纪念馆级整石玄武岩巨幅铭文墙（法线肌理 + 顶部三联洗墙灯 + 移动聚光）
 * - 细腻玄武岩矿物微闪 + 顶部洗墙射灯与可控移动聚光 u_spotX + 铜线框装饰 u_hideFrame
 */
export const MEMORIAL_STONE_WALL_SHADER = `${PRESET_COMMON_GLSL}
uniform float u_spotX;
uniform float u_hideFrame;

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / max(1.0, u_res.y);
  float frameVis = 1.0 - clamp(u_hideFrame, 0.0, 1.0);

  float broadCloud = fbm(uv * vec2(3.2, 2.1));
  float softVein   = fbm4(vec2(uv.x * 6.5 + broadCloud * 1.1, uv.y * 4.2 - broadCloud * 0.7));
  float fineStone  = fbm4(uv * vec2(28.0, 18.0)) * 0.5 + noise(uv * vec2(180.0, 105.0)) * 0.5;
  float micaGlint  = smoothstep(0.88, 0.99, noise(uv * vec2(280.0, 160.0)));

  float e = 0.004;
  float hC = broadCloud * 0.70 + softVein * 0.30;
  float hR = fbm((uv + vec2(e, 0.0)) * vec2(3.2, 2.1)) * 0.70 + fbm4(vec2((uv.x + e) * 6.5 + broadCloud * 1.1, uv.y * 4.2 - broadCloud * 0.7)) * 0.30;
  float hU = fbm((uv + vec2(0.0, e)) * vec2(3.2, 2.1)) * 0.70 + fbm4(vec2(uv.x * 6.5 + broadCloud * 1.1, (uv.y + e) * 4.2 - broadCloud * 0.7)) * 0.30;
  vec3 nrm = normalize(vec3((hC - hR) * 2.2, (hC - hU) * 2.2, 1.0));

  vec3 basaltDeep = vec3(0.045, 0.050, 0.058);
  vec3 basaltMid  = vec3(0.095, 0.104, 0.114);
  vec3 stoneAlbedo = mix(basaltDeep, basaltMid, clamp(0.30 + broadCloud * 0.45 + softVein * 0.25, 0.0, 1.0));
  stoneAlbedo *= (0.94 + 0.12 * fineStone);
  stoneAlbedo += vec3(0.14, 0.13, 0.11) * micaGlint * 0.10;

  // 保持整石玄武岩质感左右贯通（去除早先切割文字的左右两条竖向拼缝）
  // 中央微微内凹暗红光暖区
  float centerBand = smoothstep(0.36, 0.50, uv.y) * (1.0 - smoothstep(0.50, 0.64, uv.y)) * smoothstep(0.08, 0.22, uv.x) * (1.0 - smoothstep(0.78, 0.92, uv.x));
  stoneAlbedo += vec3(0.022, 0.006, 0.005) * centerBand;

  vec3 col = stoneAlbedo * 0.40;

  // 顶部三道博物馆洗墙射灯
  for (int i = -1; i <= 1; i++) {
    float lx = 0.50 + float(i) * 0.30;
    vec3 lDir = normalize(vec3(lx - uv.x, 1.12 - uv.y, 0.42));
    float spread = 0.16 + (1.0 - uv.y) * 0.26;
    float cone = exp(-sq((uv.x - lx) / spread)) * smoothstep(0.04, 0.96, uv.y);
    float diff = clamp(dot(nrm, lDir), 0.0, 1.0);
    float dust = 0.88 + 0.12 * fbm4(vec2(uv.x * 4.0 + u_time * 0.03, uv.y * 2.5 - u_time * 0.05));
    col += stoneAlbedo * diff * cone * dust * vec3(1.06, 0.99, 0.88) * (i == 0 ? 1.10 : 0.65);
  }

  // 随铭文扫过的温润展馆聚光
  vec3 spotDir = normalize(vec3(u_spotX - uv.x, 0.86 - uv.y, 0.38));
  float sDist = length((uv - vec2(u_spotX, 0.50)) * vec2(aspect * 0.52, 1.18));
  float sPool = exp(-sDist * sDist * 2.2);
  float sDiff = clamp(dot(nrm, spotDir), 0.0, 1.0);
  col += stoneAlbedo * sDiff * 1.40 * sPool * vec3(1.08, 1.00, 0.88);

  float topCornice = smoothstep(0.90, 0.925, uv.y);
  float botPlinth  = 1.0 - smoothstep(0.090, 0.115, uv.y);
  col = mix(col, vec3(0.025, 0.029, 0.034), max(topCornice, botPlinth) * 0.88);

  float bronzeTop = 1.0 - smoothstep(0.0, 0.0026, abs(uv.y - 0.896));
  float bronzeBot = 1.0 - smoothstep(0.0, 0.0026, abs(uv.y - 0.118));
  col += vec3(0.56, 0.46, 0.30) * (bronzeTop + bronzeBot) * (0.45 + 0.55 * sPool) * frameVis;

  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

/**
 * 预设 13：暮秋青金曲线梯田群山与远村星火农家灯（支持昼夜黄昏渐变 u_twilight）
 * - 风吹林浪与水田高光等高线 + 星夜点点灯火，适合田园、纪实或诗意旁白背景（u_twilight）
 */
export const AUTUMN_TERRACE_HILLS_SHADER = `${PRESET_COMMON_GLSL}
uniform float u_twilight;

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / max(1.0, u_res.y);

  vec3 skyTop = mix(vec3(0.07, 0.11, 0.17), vec3(0.016, 0.030, 0.060), u_twilight);
  vec3 skyMid = mix(vec3(0.22, 0.19, 0.17), vec3(0.045, 0.072, 0.115), u_twilight);
  vec3 skyHor = mix(vec3(0.54, 0.36, 0.20), vec3(0.095, 0.135, 0.190), u_twilight);
  vec3 col = mix(skyHor, skyMid, smoothstep(0.42, 0.70, uv.y));
  col = mix(col, skyTop, smoothstep(0.68, 1.0, uv.y));

  float cl = fbm(vec2(uv.x * 2.6 - u_time * 0.014, uv.y * 3.8));
  vec3 cloudTint = mix(vec3(0.72, 0.50, 0.28), vec3(0.14, 0.20, 0.28), u_twilight);
  col = mix(col, cloudTint, smoothstep(0.46, 0.84, cl) * smoothstep(0.44, 0.88, uv.y) * 0.36);

  if (u_twilight > 0.04 && uv.y > 0.48) {
    vec2 grid = uv * vec2(92.0, 52.0);
    vec2 cell = floor(grid);
    vec2 f = fract(grid) - 0.5;
    float st = hash21(cell);
    if (st > 0.976) {
      vec2 jitter = (vec2(hash21(cell + 13.7), hash21(cell + 29.3)) - 0.5) * 0.45;
      float sd = length(f - jitter);
      float dotStar = 1.0 - smoothstep(0.0, 0.21, sd);
      float tw = 0.58 + 0.42 * sin(u_time * 2.2 + st * 90.0);
      col += vec3(0.96, 0.92, 0.82) * dotStar * tw * u_twilight * smoothstep(0.48, 0.78, uv.y) * 0.95;
    }
  }

  for (int m = 0; m < 4; m++) {
    float fm = float(m);
    float mFreq = 1.9 + fm * 0.75;
    float mBase = 0.58 - fm * 0.105;
    float mRidge = mBase + ridgeFbm(vec2(uv.x * mFreq + fm * 2.8, 1.4 + fm)) * (0.14 - fm * 0.016);

    if (uv.y < mRidge) {
      float depth = clamp((mRidge - uv.y) * 5.2, 0.0, 1.0);
      float windWave = sin(uv.x * 6.5 - u_time * 1.6 + fbm4(uv * 3.8) * 3.2);
      float grain = fbm(vec2(uv.x * (16.0 + fm * 8.0) + windWave * 0.45, uv.y * (14.0 + fm * 6.0)));

      vec3 dayBase   = mix(vec3(0.22, 0.19, 0.15), vec3(0.46, 0.34, 0.14), fm * 0.28 + grain * 0.45);
      vec3 nightBase = mix(vec3(0.042, 0.068, 0.102), vec3(0.024, 0.042, 0.062), fm * 0.25) * (0.78 + 0.48 * grain);
      vec3 mCol = mix(dayBase, nightBase, u_twilight);

      if (m >= 2) {
        vec2 domeCenter = m == 2 ? vec2(0.28, 0.10) : vec2(0.76, 0.02);
        float domeDist = length((uv - domeCenter) * vec2(1.0, 2.55)) + fbm4(uv * 3.6) * 0.095;
        float contour = fract(domeDist * (m == 2 ? 10.0 : 12.5));
        float waterSheen = smoothstep(0.18, 0.52, contour) * (1.0 - smoothstep(0.56, 0.88, contour));
        float rimGlow = 1.0 - smoothstep(0.0, 0.08, abs(contour - 0.52));
        vec3 skyRefl = mix(vec3(0.84, 0.62, 0.32), vec3(0.20, 0.29, 0.38), u_twilight);
        mCol = mix(mCol, skyRefl * (0.72 + 0.38 * grain + 0.14 * windWave), waterSheen * 0.34);
        mCol += skyRefl * rimGlow * 0.18;
      }

      float crestRim = exp(-depth * 14.0);
      mCol += mix(vec3(0.88, 0.60, 0.28), vec3(0.22, 0.32, 0.44), u_twilight) * crestRim * 0.24;
      float vMist = fbm4(vec2(uv.x * 3.0 - u_time * 0.025, uv.y * 5.0 + fm));
      float fogMask = smoothstep(0.04, 0.24, mRidge - uv.y) * (1.0 - smoothstep(0.18, 0.56, uv.y)) * vMist * (0.44 - fm * 0.08);
      col = mix(mCol, mix(vec3(0.68, 0.48, 0.28), vec3(0.10, 0.16, 0.23), u_twilight), clamp(fogMask, 0.0, 0.50));
    }
  }

  col *= mix(0.42, 1.0, smoothstep(0.0, 0.20, uv.y));

  // 右下山麓村落微光四点灯火
  vec2 hearths[4];
  hearths[0] = vec2(0.74, 0.345);
  hearths[1] = vec2(0.775, 0.332);
  hearths[2] = vec2(0.825, 0.340);
  hearths[3] = vec2(0.865, 0.352);
  for (int k = 0; k < 4; k++) {
    float dH = length((uv - hearths[k]) * vec2(aspect, 1.0));
    float fl = 0.80 + 0.20 * sin(u_time * 4.2 + float(k) * 2.4);
    col += vec3(1.0, 0.64, 0.24) * exp(-dH * 88.0) * fl * (0.58 + 0.42 * u_twilight);
    col += vec3(1.0, 0.92, 0.68) * (1.0 - smoothstep(0.001, 0.005, dH)) * fl;
  }

  // 左上极柔和暗场衬托侧边书法字幕留白
  float leftShade = (1.0 - smoothstep(0.18, 0.64, uv.x)) * smoothstep(0.28, 0.78, uv.y);
  col *= (1.0 - leftShade * 0.52);

  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

/**
 * 预设 14：暗夜花岗岩陡壁、风暴雷雨云与掠过闪光反射（天地分流 + 硬件 dFdx/dFdy 法线）
 * - 天地噪声分流避免 TDR 超时，支持陡壁闪光反射 u_flash 与机位攀升视差 u_camClimb
 */
export const STORM_CLIFF_SUMMIT_SHADER = `${PRESET_COMMON_GLSL}
uniform float u_flash;
uniform float u_camClimb;

float cliffRidge3(vec2 q) {
  float v = 0.0;
  float a = 0.55;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    float n = 1.0 - abs(noise(q) * 2.0 - 1.0);
    v += a * n * n;
    q = rot * q * 2.08 + vec2(9.2, 19.4);
    a *= 0.48;
  }
  return v;
}

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / max(1.0, u_res.y);
  float climbX = u_camClimb * 0.075;
  float climbY = u_camClimb * 0.045;

  // 先计算主花岗岩斜坡顶缘，实现天地噪声分流
  vec2 ruv = uv - vec2(-climbX, climbY);
  float slopeCoord = 1.0 - ruv.x;
  float cliffH = (0.76 - slopeCoord * 0.56) + fbm4(vec2(slopeCoord * 4.6 + 2.4, 1.2)) * 0.15 + (noise(vec2(slopeCoord * 16.0, 3.1)) - 0.5) * 0.032;

  vec3 col = vec3(0.018, 0.028, 0.046);

  // 1 & 2. 天地分流：仅在主斜坡上方或边缘区域计算风暴夜空、雷雨云与两层远山（零蜂窝圆斑）
  if (uv.y >= cliffH - 0.012) {
    vec3 zenith = vec3(0.012, 0.022, 0.046);
    vec3 midSky = vec3(0.036, 0.060, 0.098);
    vec3 horiz  = vec3(0.072, 0.105, 0.148);
    col = mix(horiz, midSky, smoothstep(0.28, 0.68, uv.y));
    col = mix(col, zenith, smoothstep(0.64, 1.0, uv.y));

    vec2 cWarp = vec2(fbm4(uv * vec2(2.6, 3.8) + vec2(-u_time * 0.03, 0.7)), fbm4(uv * vec2(3.4, 4.6) + vec2(1.9, u_time * 0.015)));
    vec2 cloudUV = vec2((uv.x - climbX * 0.4) * 2.5 - u_time * 0.042, (uv.y - climbY * 0.3) * 3.8) + cWarp * 0.42;
    float cDense = fbm4(cloudUV);
    float cLit = clamp((cDense - fbm4(cloudUV + vec2(0.18, 0.16))) * 2.5 + 0.36, 0.0, 1.0);
    vec3 stormCloud = mix(vec3(0.010, 0.018, 0.036), vec3(0.145, 0.195, 0.265) * (0.58 + 0.42 * cLit), cLit * 0.68);
    col = mix(col, stormCloud, smoothstep(0.26, 0.80, cDense) * smoothstep(0.30, 0.96, uv.y) * 0.86);

    vec2 skyGap = vec2(0.24 - climbX * 0.15, 0.78);
    float gapDist = length((uv - skyGap) * vec2(aspect, 1.0));
    col += vec3(0.14, 0.21, 0.30) * exp(-gapDist * 3.4) * (0.35 + 0.65 * (1.0 - smoothstep(0.32, 0.76, cDense))) * 0.34;

    for (int m = 0; m < 2; m++) {
      float fm = float(m);
      float mFreq = 2.1 + fm * 0.85;
      float farH = (0.48 - fm * 0.065) + cliffRidge3(vec2(uv.x * mFreq + fm * 3.1 - climbX * (0.25 + fm * 0.15), 1.4 + fm * 1.9)) * (0.18 - fm * 0.03);
      float ridgeMist = exp(-sq((uv.y - (farH - 0.03)) / 0.075));
      float mistTex = 0.55 + 0.45 * noise(vec2(uv.x * 3.2 - u_time * 0.025, uv.y * 6.0 + fm));
      col += vec3(0.11, 0.16, 0.23) * ridgeMist * mistTex * (0.30 - fm * 0.08);
      if (uv.y < farH) {
        float belowF = clamp((farH - uv.y) * 6.5, 0.0, 1.0);
        float rockVar = noise(vec2(uv.x * 5.2 + fm * 2.7, uv.y * 4.5));
        vec3 fCol = mix(vec3(0.052, 0.078, 0.114), vec3(0.024, 0.038, 0.060), clamp(fm * 0.45 + belowF * 0.55, 0.0, 1.0)) * (0.82 + 0.34 * rockVar);
        fCol += vec3(0.18, 0.25, 0.34) * exp(-belowF * 18.0) * 0.32;
        col = mix(col, fCol, (1.0 - smoothstep(farH - 0.008, farH + 0.003, uv.y)) * (0.78 + fm * 0.14));
      }
    }
  }

  // 3. 主花岗岩斜坡陡壁（硬件 dFdx/dFdy 零冗余采样求法线，彻底消除斜拉条纹且算力降 5 倍）
  if (uv.y < cliffH + 0.004) {
    mat2 rotRock = mat2(0.86, -0.51, 0.51, 0.86);
    vec2 rp = rotRock * (vec2(slopeCoord, ruv.y) * vec2(3.6, 2.8));
    float hBase = fbm4(rp * 1.85) * 0.56 + cliffRidge3(rp * 3.1 + vec2(1.7, 0.9)) * 0.32 + noise(ruv * vec2(26.0, 20.0)) * 0.12;
    float edgeSafe = 1.0 - smoothstep(cliffH - 0.010, cliffH - 0.002, uv.y);
    vec3 n = normalize(vec3(-dFdx(hBase) * 32.0 * edgeSafe, -dFdy(hBase) * 32.0 * edgeSafe, 1.0));

    float rim = max(0.0, dot(n, normalize(vec3(-0.38, 0.80, 0.46))));
    float depthSlope = clamp((cliffH - uv.y) * 4.2, 0.0, 1.0);
    float crestLight = exp(-depthSlope * 7.5);
    float microGrain = noise(ruv * vec2(44.0, 32.0));
    float crevice = smoothstep(0.22, 0.52, hBase);

    vec3 rockDark = vec3(0.012, 0.018, 0.028);
    vec3 rockMid  = vec3(0.068, 0.090, 0.122);
    vec3 rockLit  = mix(rockDark, rockMid, clamp(rim * 0.78 + microGrain * 0.22, 0.0, 1.0) * (0.48 + 0.52 * crevice));
    rockLit = mix(rockLit, rockDark, smoothstep(0.25, 0.95, depthSlope) * 0.58);
    rockLit += vec3(0.17, 0.23, 0.30) * crestLight * (0.35 + 0.65 * rim) * 0.52;

    float flashFalloff = exp(-length((uv - vec2(0.36, 0.34)) * vec2(aspect * 1.15, 1.0)) * 2.6);
    rockLit += vec3(1.0, 0.64, 0.28) * (0.20 + 0.80 * rim) * clamp(u_flash, 0.0, 1.0) * flashFalloff * 0.92;
    col = mix(col, rockLit, 1.0 - smoothstep(cliffH - 0.005, cliffH + 0.002, uv.y));
  }

  // 4. 寒风斜掠低雾与底部沉暗护幕
  float windMist = fbm4(vec2(uv.x * 3.4 - u_time * 0.30 + uv.y * 1.1, uv.y * 7.2 - u_time * 0.04));
  float mistZone = smoothstep(0.12, 0.42, uv.y) * (1.0 - smoothstep(0.54, 0.88, uv.y));
  col = mix(col, vec3(0.14, 0.19, 0.26), smoothstep(0.42, 0.88, windMist) * mistZone * 0.28);
  col *= mix(0.26, 1.0, smoothstep(0.02, 0.20, uv.y));

  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

/**
 * 预设 15：3D 凹凸溶洞石壁、克制暖琥珀炉火漫射与洞口冷月夜雾
 * - 三尺度域扭曲立体岩壁 + 平方反比篝火漫射 + 洞口冷青漫射（u_entry 控制洞内展开度）
 */
export const CAVE_HEARTH_GLOW_SHADER = `${PRESET_COMMON_GLSL}
#define ZERO (min(int(u_res.x), 0))
uniform float u_entry; // 0 = 洞口初探幽暗, 1 = 洞内围火温暖展开

float caveRockHeight(vec2 uv) {
  mat2 rockRot = mat2(0.92, -0.39, 0.39, 0.92);
  vec2 p = rockRot * (uv * vec2(4.2, 3.0));
  vec2 warp = vec2(fbm4(p * 0.72 + vec2(1.4, 2.7)), fbm4(p * 0.72 + vec2(5.1, 1.3))) * 0.62;
  vec2 wp = p + warp;
  float macro = ridgeFbm(wp * 0.68);
  float med = ridgeFbm(wp * 1.85 + vec2(3.4, 2.1));
  float fine = fbm4(wp * 4.4 + vec2(1.9, 6.3));
  return macro * 0.50 + med * 0.32 + fine * 0.18;
}

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / max(1.0, u_res.y);
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / max(1.0, u_res.y);

  // 1. 三尺度域扭曲花岗岩/溶洞立体块面（彻底移除生硬黑条裂纹 crackLine！）
  float h0 = caveRockHeight(uv);
  float hx = caveRockHeight(uv + vec2(0.0045, 0.0));
  float hy = caveRockHeight(uv + vec2(0.0, 0.0045));
  vec3 normal = normalize(vec3((h0 - hx) * 14.0, (h0 - hy) * 14.0, 1.0));

  float flick = 0.90 + 0.06 * sin(u_time * 8.2) + 0.03 * cos(u_time * 14.9) + 0.015 * sin(u_time * 22.3);
  vec2 firePos = vec2(0.03, -0.26);
  float rDist2 = dot(p - firePos, p - firePos);

  // 洞底粗粝石地线（平稳托住前景火堆与石圈底座）
  float floorEdge = 0.280 + (fbm4(vec2(uv.x * 6.4, 1.8)) - 0.5) * 0.022;
  float isWall = smoothstep(floorEdge - 0.012, floorEdge + 0.014, uv.y);

  // 2. 洞内石壁物理平方反比火光漫射与天然石面掠射光
  vec3 lightDir = normalize(vec3(firePos - p, 0.42));
  float diff = max(0.0, dot(normal, lightDir));
  float atten = 1.0 / (1.0 + rDist2 * 2.45);
  float rockRelief = pow(clamp(h0, 0.0, 1.0), 1.15);

  vec3 rockBase = vec3(0.16, 0.175, 0.20) * (0.42 + 0.88 * rockRelief);
  vec3 wallCol = rockBase * vec3(0.14, 0.19, 0.27);
  wallCol += rockBase * vec3(1.00, 0.62, 0.26) * (0.14 + 0.94 * diff) * atten * 1.44 * flick;
  // 极克制的石棱火光次表面暖反光（取决于岩面斜度而非描边线）
  vec2 toFire = firePos - p;
  vec2 fireDir2 = toFire / max(length(toFire), 1e-5);
  float grazingLit = pow(clamp(1.0 - normal.z, 0.0, 1.0), 1.6) * max(0.0, dot(normal.xy, fireDir2));
  wallCol += vec3(0.56, 0.34, 0.16) * grazingLit * atten * 0.48 * flick;

  // 2B. 右上方不规则自然暗石窟拱口（斜洒柔散冷蓝夜雾，彻底告别硬蓝光圈！）
  vec2 mouthCenter = vec2(0.86, 0.65);
  vec2 mRel = (uv - mouthCenter) * vec2(aspect * 1.15, 0.90);
  float mDist = length(mRel);
  float mAngle = mDist > 1e-5 ? atan(mRel.y, mRel.x) : 0.0;
  float mouthEdgeR = 0.135 + (fbm4(vec2(mAngle * 2.1 + 1.4, 2.7)) - 0.45) * 0.068 + cos(mAngle * 2.0 + 0.4) * 0.024;
  float insideMouth = (1.0 - smoothstep(mouthEdgeR - 0.036, mouthEdgeR + 0.022, mDist)) * isWall;

  if (insideMouth > 0.005) {
    vec3 outSky = mix(vec3(0.048, 0.084, 0.148), vec3(0.018, 0.036, 0.072), smoothstep(0.50, 0.84, uv.y));
    float farPeak = 0.58 + ridgeFbm(vec2(uv.x * 6.5 + 1.2, 2.1)) * 0.07;
    vec3 outCol = uv.y < farPeak ? vec3(0.014, 0.024, 0.042) : outSky;
    wallCol = mix(wallCol, outCol, insideMouth * 0.86);
  }
  // 从洞口斜向涌入洞内的柔散冷青夜雾（无任何环状硬描边）
  vec2 spillCoord = uv - vec2(0.84, 0.64);
  float coolSpill = exp(-dot(spillCoord * vec2(1.9, 2.4), spillCoord * vec2(1.9, 2.4)) * 3.8) * isWall;
  float spillMist = 0.45 + 0.55 * fbm4(vec2(uv.x * 3.6 + u_time * 0.018, uv.y * 4.4));
  wallCol += vec3(0.11, 0.19, 0.30) * coolSpill * spillMist * (0.35 + 0.45 * max(0.0, normal.x)) * 0.44;

  // 2C. 四周幽暗立体石洞穹顶与岩壁阴影过渡（宽柔过渡，彻底删除假亮橘边 rimUnderlit！）
  float archH = 0.88 - sq((uv.x - 0.49) * 1.44) * 0.46 + (ridgeFbm(vec2(uv.x * 5.2, 2.2)) - 0.44) * 0.10;
  float overhang = pow(ridgeFbm(vec2(uv.x * 12.0 + 2.7, 5.1)), 1.45) * 0.12 * smoothstep(0.56, 0.94, uv.y);
  float ceilingLine = archH - overhang;
  float inVaultRim = smoothstep(ceilingLine - 0.09, ceilingLine + 0.04, uv.y);
  float sideWallL = 1.0 - smoothstep(0.02, 0.15, uv.x + (h0 - 0.5) * 0.06);
  float sideWallR = 1.0 - smoothstep(0.03, 0.15, (1.0 - uv.x) + (h0 - 0.5) * 0.05) * (1.0 - insideMouth);
  float vaultMask = clamp(max(inVaultRim, max(sideWallL, sideWallR) * 0.86), 0.0, 1.0);
  vec3 vaultCol = rockBase * vec3(0.055, 0.068, 0.090) + vec3(0.32, 0.19, 0.09) * diff * atten * 0.42 * flick;
  wallCol = mix(wallCol, vaultCol, vaultMask * mix(0.92, 0.84, clamp(u_entry, 0.0, 1.0)));

  // 3. 真实粗糙花岗岩洞底石板与篝火暖光强漫射（uv.y < floorEdge）
  float depthFloor = clamp((floorEdge - uv.y) / max(0.05, floorEdge), 0.0, 1.0);
  float perspF = 1.0 / (0.16 + depthFloor);
  float stoneFacet = ridgeFbm(vec2(uv.x * 7.6, perspF * 0.78));
  float stoneGrain = fbm4(vec2(uv.x * 16.0, perspF * 1.45));
  vec3 floorAlbedo = vec3(0.14, 0.155, 0.175) * (0.44 + 0.72 * stoneGrain + 0.34 * stoneFacet);
  vec3 floorCol = floorAlbedo * vec3(0.18, 0.22, 0.28);
  float hearthProximity = exp(-length((uv - vec2(0.52, floorEdge - 0.078)) * vec2(2.0, 4.0)) * 1.9);
  floorCol += floorAlbedo * vec3(1.00, 0.62, 0.26) * hearthProximity * 1.15 * flick;
  float baseShadow = exp(-sq((uv.y - (floorEdge - 0.014)) / 0.032)) * smoothstep(0.08, 0.22, uv.x) * (1.0 - smoothstep(0.78, 0.92, uv.x));
  floorCol *= (1.0 - baseShadow * 0.56);

  vec3 col = mix(floorCol, wallCol, isWall);
  col *= mix(0.24, 1.0, smoothstep(0.01, 0.12, uv.y));

  fragColor = vec4(filmGrade(col, uv), 1.0);
}
`;

export type CinemaShaderPresetName =
  | 'sanctum-beam'
  | 'ink-peaks'
  | 'water-reflection'
  | 'cloud-sea'
  | 'woven-fabric'
  | 'silk-wave'
  | 'aerial-citylights'
  | 'cliff-abyss-wind'
  | 'dawn-sunrise'
  | 'golden-bokeh-cinema'
  | 'lapis-gold-lacquer'
  | 'memorial-stone-wall'
  | 'autumn-terrace-hills'
  | 'storm-cliff-summit'
  | 'cave-hearth-glow';

export const CINEMA_SHADER_PRESETS: Record<CinemaShaderPresetName, string> = {
  'sanctum-beam': SANCTUM_VOLUME_BEAM_SHADER,
  'ink-peaks': INK_LAYERED_PEAKS_SHADER,
  'water-reflection': RIPPLING_WATER_REFLECTION_SHADER,
  'cloud-sea': VOLUMETRIC_CLOUD_SEA_SHADER,
  'woven-fabric': WOVEN_FABRIC_MACRO_SHADER,
  'silk-wave': SILK_WAVE_BANNER_SHADER,
  'aerial-citylights': AERIAL_CITYLIGHTS_SHADER,
  'cliff-abyss-wind': CLIFF_ABYSS_WIND_SHADER,
  'dawn-sunrise': DAWN_TERRACE_SUNRISE_SHADER,
  'golden-bokeh-cinema': GOLDEN_BOKEH_CINEMA_SHADER,
  'lapis-gold-lacquer': LAPIS_GOLD_LACQUER_SHADER,
  'memorial-stone-wall': MEMORIAL_STONE_WALL_SHADER,
  'autumn-terrace-hills': AUTUMN_TERRACE_HILLS_SHADER,
  'storm-cliff-summit': STORM_CLIFF_SUMMIT_SHADER,
  'cave-hearth-glow': CAVE_HEARTH_GLOW_SHADER,
};
