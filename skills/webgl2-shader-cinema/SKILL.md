---
name: webgl2-shader-cinema
description: 通用 WebGL2 真 HDR 4-Pass 离屏光学泛光、变形镜头眩光、ACES 电影影调与 3D 光线步进规范：内置 ShaderCanvas（含 WebGL2 上下文恢复防白闪闭环）、CinemaShaderPresets 多套纯代码空间材质预设与 TerrainSandboxCanvas 3D 地形沙盘，以及 Windows ANGLE D3D11 防编译超时与防漂白配方。
---

# 通用 WebGL2 HDR 着色器与 3D 空间光线步进指南（v3.29.2）

> 全局跨题材创作与工程底线见 [rules/AGENTS.md](../../rules/AGENTS.md)。

本技能在**剧本创意选用 WebGL2 着色器、光学后处理或 3D 空间光线步进**时按需启用，总结不依赖 Three.js、仅用原生 WebGL2（GLSL ES 3.00）构建任意风格空间、大气光学与后期管线的工程规范（内置组件可直接复用，亦可按创意需求自由扩展多 Pass 管线）。

## 内置可复用资产与配方
- **开箱即用真 HDR 4-Pass 电影光学画布引擎**：[resources/ShaderCanvas.tsx](./resources/ShaderCanvas.tsx)（自动探测 `EXT_color_buffer_float` 启用 `RGBA16F` 真 HDR 泛光并安全回退 `RGBA8`；原生支持 `float / vec2 / vec3 / vec4` Uniform 无缝对接 `cameraToShaderUniforms()`；内置 `anamorphic` 变形镜头拉丝眩光、`bloomTint` 自定义泛光染色、`toneMap='aces'` 电影压域、`exposure / contrast / saturation / warmth` 调色、`vignette` 暗角、`filmGrain` 确定性胶片颗粒、内置 `webglcontextrestored` 恢复后重建重绘并 `gl.finish()` 放行 `delayRender` 的防白闪闭环及严格显存回收）。
- **15 套可选纯代码空间与材质着色器预设**：[resources/CinemaShaderPresets.ts](./resources/CinemaShaderPresets.ts)（收录 `SANCTUM_VOLUME_BEAM_SHADER` 丁达尔光束空间、`INK_LAYERED_PEAKS_SHADER` 纸纹层峦、`RIPPLING_WATER_REFLECTION_SHADER` 波光水景、`VOLUMETRIC_CLOUD_SEA_SHADER` 3D 光线步进云海、`WOVEN_FABRIC_MACRO_SHADER` 微距经纬织物、`SILK_WAVE_BANNER_SHADER` 丝绸流光场、`AERIAL_CITYLIGHTS_SHADER` 屏幕空间各向同性反投影航拍万家灯火、`CLIFF_ABYSS_WIND_SHADER` 万丈云海深谷、`DAWN_TERRACE_SUNRISE_SHADER` 青绿破晓群峰与金辉河谷、`GOLDEN_BOKEH_CINEMA_SHADER` 逆光熔金宽幅变形光斑、`LAPIS_GOLD_LACQUER_SHADER` 敦煌石青泥金漆画重峦、`MEMORIAL_STONE_WALL_SHADER` 纪念馆玄武岩铭文墙、`AUTUMN_TERRACE_HILLS_SHADER` 暮秋青金曲线梯田与农家灯火、`STORM_CLIFF_SUMMIT_SHADER` 暗夜风暴花岗岩陡壁与 `CAVE_HEARTH_GLOW_SHADER` 3D 凹凸溶洞石壁与琥珀炉火；前 7 套基础空间预设原生支持自定义 RGB 色板与 3D 机位视差，后 8 套场景预设侧重特定地貌/光照氛围，仅为可选加速起点，AI 亦可从零自研专属着色器）。
- **通用 3D 地形 / 数据高程沙盘引擎**：[resources/TerrainSandboxCanvas.tsx](./resources/TerrainSandboxCanvas.tsx)（纯数据驱动，传入 `peaks`、`routes`、`pins` 与任意主题/色板如 `tactical-slate` / `ivory-topo` / `cyber-neon` / `earth-ochre`；TS/GLSL 同源高程与投影矩阵使 3D 标牌针脚亚像素死锁地形不漂移；内置 `#define ZERO` 防 ANGLE 超时与 `fwidth` 抗锯齿等高线，直接对接 `CinemaCameraRig` 机位）。
- **GLSL 实战防坑代码配方**：[references/raymarch-and-lighting-recipes.md](./references/raymarch-and-lighting-recipes.md)（`#define ZERO` 防超时、局部径向闪光防漂白、各向异性岩理防气泡伪影、3D 相机同步背景视差与 ACES 影调）。

## 1. 4-Pass 光学后处理参数经验值

直接复用 [ShaderCanvas.tsx](./resources/ShaderCanvas.tsx)，按剧本美学路由精细控制参数：
- **精细文字/织物/微距静物**：`bloom={0}`、`chromaticAberration={0}`（保留锐利纤维与字迹）；
- **水墨画卷/历史档案/亮底科普**：`bloom={0.14~0.26}`、`chromaticAberration={0.0008~0.0014}`、`vignette={0.18~0.30}`；
- **深空圣光/夜景灯火/篝火/晨曦**：`bloom={0.38~0.56}`、`bloomThreshold={0.46~0.54}`、`toneMap="aces"`、`filmGrain={0.024}`；
- **科幻发布/赛博霓虹/宽银幕大片**：`anamorphic={0.55~0.85}`、`bloomTint={[0.72, 0.96, 1.15]}`、`toneMap="aces"`、`vignette={0.38}`。

## 2. WebGL2 跨驱动稳定性与光比四条底线

1. **防 Windows ANGLE (D3D11) 循环展开超时**：所有步进次数 `≥ 20` 的 Raymarch 循环必须配合 `#define ZERO (min(int(u_time), 0))`，循环内仅用轻量解析距离场或低阶波函数，严禁在循环内调多倍频 `fbm3`；细节法线与纹理放循环外计算。
2. **局部高频闪光防整屏漂白**：爆发光、闪电、霓虹脉冲或能源闪光必须乘以基于光源坐标的径向衰减，绝不可均匀叠加到全屏吞没前景主体。
3. **各向异性材质防泡泡伪影**：表现层理、拉丝金属、木纹或地质断层等方向性表面时，先旋转并拉伸 UV 做各向异性采样，避免对低频 UV 直接叠各向同性 `ridgeFbm` 出现圆形细胞伪影。
4. **3D 相机视差同步**：若与前景 3D 主体组合，在着色器中预留 `u_camYaw` / `u_camPitch`（可直接通过 `cameraToShaderUniforms()` 传入），让远近背景随机位自然流动。

## 3. 四类通用真 3D 空间模板

1. **3D 倾斜透视地形/数据高程沙盘**：`40°–45°` 俯仰环绕光线步进 + `fwidth` 抗锯齿等高线 + TS/GLSL 同源投影矩阵实现亚像素同步标牌；
2. **3D 纵深隧道/廊道推轨**：沿弯曲中心轴反距离管壁 SDF + 沿 `z` 轴推进机位 + 入口冷光与深处暖源冷暖纵深；
3. **3D 体积云雾/星云穿梭**：`20–24` 步 + `ZERO` 密度积分与前向散射，支持高空俯冲穿云与仰望拉升；
4. **大气丁达尔圣光与法线波光水景**：深邃暗调分层背景 + 斜射体积光束条纹 + 透视法线拉丝长光柱倒影。
