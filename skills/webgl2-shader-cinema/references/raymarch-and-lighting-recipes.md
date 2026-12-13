# WebGL2 电影着色器与 3D 空间光线步进实战配方

本文档沉淀 Windows ANGLE (D3D11) 实战中总结的 4 项关键 GLSL 工程配方，避免编译卡死、画面漂白与质感塑料化。

---

## 1. Windows ANGLE (D3D11) 防 HLSL 循环展开超时红线
Windows Chromium 通过 ANGLE 将 GLSL 转为 DirectX HLSL。凡步进次数 `≥ 20` 的 Raymarch 循环，**必须加装防展开屏障**，且循环内严禁调用多倍频 `fbm3`：
```glsl
#define ZERO (min(int(u_time), 0))

float raymarchScene(vec3 ro, vec3 rd) {
  float t = 0.0;
  for (int i = ZERO; i < 48; i++) {
    vec3 p = ro + rd * t;
    // 循环内只用轻量解析 SDF / 2-3 阶三角波起伏
    float d = mapAnalytical(p);
    if (d < 0.004 || t > 18.0) break;
    t += d * 0.78;
  }
  return t;
}
// 命中表面后，再在循环外部做有限差分法线、细密岩石/纹理 fbm 与高光计算！
```

## 2. 局部动态爆发闪光（严禁全屏均匀提亮漂白！）
- **反面教训**：在背景岩石/墙面上直接写 `col += vec3(1.0, 0.82, 0.52) * u_flash * 1.05`，当 `u_flash > 1.0` 时整片背景会瞬间过曝成刺眼纯白，把前景金色发光粒子完全吞没。
- **正确配方（空间径向衰减 + 压暗暗部保对比）**：
  ```glsl
  // 只在光源/爆发点附近局部照亮环境法线高光，其余背景保持深邃反差
  float flashFalloff = exp(-length((uv - u_flashOrigin) * vec2(1.4, 1.1)) * 2.8);
  rockLit += vec3(1.0, 0.68, 0.34) * (0.18 + 0.85 * rim) * u_flash * flashFalloff * 0.82;
  ```

## 3. 各向异性斧劈岩理（杜绝 `ridgeFbm` 圆形气泡伪影）
- **反面教训**：在近景岩石或山崖上直接对低频 UV 叠加各向同性 `ridgeFbm`，会产生类似“肥皂泡/细胞膜”的圆形网格伪影。
- **正确配方**：先将 UV 沿岩层倾角旋转 `55°–65°`，再沿垂直岩层方向做 `3x–4x` 各向异性拉伸，配合普通 `fbm` 阶梯断层与裂隙沟壑：
  ```glsl
  mat2 rotRock = mat2(0.84, 0.54, -0.54, 0.84);
  vec2 strataP = rotRock * (uv * vec2(3.8, 2.2));
  float macroPlane = fbm(vec2(strataP.x * 1.4, strataP.y * 4.8));
  float cleavage   = smoothstep(0.38, 0.64, fbm4(vec2(strataP.x * 2.8, strataP.y * 11.5)));
  float fissure    = smoothstep(0.08, 0.0, abs(fract(strataP.y * 3.4 + macroPlane * 1.65) - 0.5));
  ```

## 4. 与前景 6-DOF 3D 摄影机同步的背景视差联动
在背景着色器中暴露 `uniform float u_camYaw; uniform float u_camPitch;`，按远中近分层乘以不同视差系数，使 3D 摇臂环绕时背景远山、建筑立柱与体积丁达尔光束同步流动：
```glsl
float pxShiftFar  = u_camYaw * 0.14;
float pxShiftNear = u_camYaw * 0.24;
float pyShift     = u_camPitch * 0.08;

float ridgeFar  = 0.24 - pyShift * 0.55 + 0.13 * ridgeFbm(vec2((uv.x + pxShiftFar) * 2.4 + 1.15, 0.42));
float ridgeNear = 0.16 - pyShift * 0.85 + 0.10 * ridgeFbm(vec2((uv.x + pxShiftNear) * 3.3 + 4.7, 1.25));
float slopeX    = p.x - (0.38 - uv.y) * 0.46 + u_camYaw * 0.16; // 体积光束同步偏移
```

## 5. 标准 ACES Filmic 影调与胶片微粒收尾
```glsl
vec3 filmGrade(vec3 col, vec2 uv) {
  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  vec2 q = uv - 0.5;
  col *= clamp(1.0 - dot(q, q) * 0.72, 0.32, 1.0);
  float g = (hash21(uv * u_res + mod(floor(u_time * 15.0), 1024.0) * 19.37) - 0.5) * 0.028;
  return clamp(col + g, 0.0, 1.0);
}
```

## 6. 跨层点光源联动与 Rack-Focus 景深配方（TerrainSandboxCanvas v3.16）
- **跨层 `pointLight`**：当 `ParticleSculptureCanvas` 中的提灯或光核靠近 `TerrainSandboxCanvas` 沙盘时，通过 `pointLight={{ pos: worldPos, color: [1.0, 0.65, 0.28], intensity: 1.4, radius: 3.2 }}` 将世界坐标点光源注入地形 `FRAG_SRC`，实现人物火光/星核在岩脊与河谷壁面的实时按半径指数衰减（`exp(-lDist / max(0.08, u_lightRad))`）漫反射照明；
- **同源景深拉焦（`focusDistance` / `aperture`）**：给相机及地形/点云同时传入相同的 `focusDistance` 与 `aperture` 参数，地形地貌与 3D 标牌、粒子景深失焦圈即可随 `CinemaCameraRig` 同频平滑移焦，消除多层拼贴的塑料硬边。

## 7. 屏幕空间各向同性反投影：航拍“万家灯火”防横向拉伸与防桥底条形码（v3.17）
- **痛点根因**：在透视地平面坐标 `(worldX, perspZ)` 内直接计算灯点距离时，由于透视雅可比在水平与深度方向剧烈各向异性，远处每盏路灯都会被拉成模糊发黄的横向短杠；若在前景高架桥/建筑后方直接堆叠暗色远楼硬底边，又会在桥身下方悬空垂挂杂乱的竖向暗柱“条形码”。
- **根治公式（已内置为 `CinemaShaderPresets.ts` 预设 7 `'aerial-citylights'`）**：
  1. **透视定密 + 屏幕反投影算圆距**：先在 `(worldX, perspZ)` 格网内确定每盏灯的世界位置 `(wp.x, wp.y)`（保证向地平线自然加密汇聚），再反解回屏幕 UV `(luvX, luvY)` 计算屏幕空间各向同性圆距：
     ```glsl
     float ld   = (1.0 / wp.y) - 0.045;
     float luvY = horiz - ld;
     float luvX = 0.5 - camPanX + wp.x / max(0.25, wp.y * 0.42);
     float distIso = length((uv - vec2(luvX, luvY)) * vec2(aspect, 1.0));
     ```
     无论远近深度，每颗灯火皆呈锐利圆润的菱钻光点，彻底消灭横向拉伸；
  2. **`fwidth` 抗锯齿蜿蜒路网**：对弯曲道路坐标用 `max(0.0025, fwidth(roadCoord) * 1.25)` 锁定 ~1.5px 细腻流光线宽，避免远景闪烁摩尔纹；
  3. **谷雾底座溶边 + 升腾微米星屑**：地平线与前景高架/桥梁交界处用指数谷雾 `exp(-d * 34.0)` 柔和托底杜绝悬空暗柱，并可叠加屏幕空间十字微星屑（`u_stardust`）升向夜空。
