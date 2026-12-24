---
name: webgl2-sdf-particle-sculpture
description: 通用 WebGL2 与按需 Three.js 真 3D 光影造物及微米星尘雕塑规范（不限题材）：坚持纯代码与真 3D 网格优先（严禁默认推荐静态底图），涵盖 ThreeCinemaStage 混合舞台、bake-mesh-to-stardust 真 3D 点云烘焙、StardustSculptureCanvas 实体核心星尘、VolumetricBokehCanvas 景深柔环、VideoStardustCanvas 视频转星尘、纯净细星尘默认与真 6-DOF 运镜。
---

# 通用 WebGL2 / Three.js 真 3D 粒子雕塑、混合舞台与真 3D 电影运镜规范（v3.29.1）

> 全局跨题材创作与工程底线见 [rules/AGENTS.md](../../rules/AGENTS.md)。

本技能在**剧本驱动美学路由选用真 3D 混合舞台、3D 光影粒子、立体雕塑、微米星尘或星河光流表现手法**时启用，适用于任意题材与任意色板（雕塑、山洞篝火群像、器物、建筑地标、数据光流、抽象隐喻；可自由适配暖金、赛博冷蓝、玉青、绯红、银白或水墨宣纸等配色），坚持**纯代码与真 3D 优先、严禁默认主动推荐静态底图**。

## 可选 3D 引擎工具箱（按需拷贝复用、可自由改造或自研扩展）
- **Three.js 统一真 3D 混合舞台 + 实时软阴影 + 自定义 GLSL 后期引擎（v3.23 新增，按需 `--engines three` / `--with-three` 启用）**：[resources/ThreeCinemaStage.tsx](./resources/ThreeCinemaStage.tsx)（零 `@react-three/fiber`/`@remotion/three` 锁版，仅依赖 `three` + `@types/three`；与 `CinemaCameraRig` 亚像素 `<0.01px` 透视矩阵锁定；支持 `.glb`/`.gltf` 帧序号锁定 `delayRender` 加载 + 6 套雕塑 PBR 材质覆写 + 无状态 `AnimationMixer.setTime()` 确定性骨骼采样 + 程序化山洞/碑台 + 动态篝火 `PCFShadowMap` 软阴影 + 同深度缓冲 3D 火星/星尘遮挡 + `'aces-bloom'`/`'stardust-relief'`/`'eastern-ink'` 三套 HDR+深度纹理后期；卸载自动 `forceContextLoss()` 回收显存）。
- **WebGL2 三维透视景深柔环光点与斜向星河微粒引擎（v3.24 新增）**：[resources/VolumetricBokehCanvas.tsx](./resources/VolumetricBokehCanvas.tsx)（真实三维透视体积场 `persp = 950 / (920 - z)` 与连续浅景深 `coc` 计算；75% 抗锯齿针尖微星 + 18% 柔光中星 + 7% 自动避让中央主体的 50mm f/1.2 光学 `disc + ring` 散焦柔环，搭配斜向星河聚集带 `diagonalBand` / `diagonalSlope` 与 `museum/archival/embers/cave-fire/wind-cold/sunrise` 6 种叙事氛围模式，支持 `activeWindow/silentWindows/dimWindows` 自动避让与 `WEBGL_lose_context` 显存归还）。
- **真 3D 网格（`.glb`/`.obj`）雕塑烘焙脚本（v3.22）**：[scripts/bake-mesh-to-stardust.py](./scripts/bake-mesh-to-stardust.py)（零重依赖：`--mesh model.glb|model.obj` 直接解析真实三角面与法线曲率 + `--diag-turntable` 6 角度转台验收，彻底实现 **360° 大环绕 6-DOF 运镜零扭曲**；内置 `--sheet4` 视图雕刻仅作用户显式提供多视图时的兼容选项，**严禁作为默认推荐**）。
- **连续视频直转 WebGL2 微米星尘着色器引擎**：[resources/VideoStardustCanvas.tsx](./resources/VideoStardustCanvas.tsx)（按需选用：优先接收暗底实拍/连续动作视频实时执行平滑抠像 + Sobel 法线塑形 + 脊线微米星尘闪光）。
- **开箱即用「纯代码写意光点 + 分级星尘调音台」跨题材基础库**：[resources/PointCloudFigurePresets.ts](./resources/PointCloudFigurePresets.ts)（自包含零耦合）：
  - **【纯代码无底图快启】** 内置 `standing-gaze`、`striding-forward`、`holding-lantern`、`reaching-monument`、`seated-contemplation` 5 种 Smooth-Union SDF 姿态预设；
  - **【可选兼容接口（非默认推荐）】** `buildPointCloudFromImageData()` / `buildPointCloudBufferFromImageData()` 仅在用户主动提供静态图片时按需兼容（严限 `≤ ±8°` 偏航）；
  - **【纯净微米星尘默认 + 按需可选焦外】** 人物/雕塑/纪实**默认首选零大圆斑的 `'stardust-only'` 或 `StardustSculptureCanvas` 的 `'monument-stardust'`**（画面干净、无大圆斑糊脸、无人物轮廓乱飞杂尘）；`'galaxy'`（含 480 颗 50mm f/1.2 大圆焦外 + 24% 轮廓光尘）仅作为可选梦幻风格变体由用户选样确认后启用，绝不默认强开。
- **真 6-DOF 3D 摄影机、声明式运镜预设与连续性审计引擎**：[resources/CinemaCameraRig.ts](./resources/CinemaCameraRig.ts)（`evaluateCameraRig()` Fritsch–Carlson 单调 $C^1$ 样条 + 3 种运镜意图、`buildCameraShotKeyframes()` 4 套声明式运镜预设、`createBasReliefJibRig()` 浮雕零扭曲摇臂、`preflightCameraConstraints()` 7 项物理安全预检、`analyzeCutContinuity()` 180° 轴线/跳切连续性审计、`projectRigPointToScreen()` 与 `cameraToShaderUniforms()`）。
- **确定性随机、SDF 表面采样与 3D 光流丝带数学库**：[resources/DeterministicSdfLib.ts](./resources/DeterministicSdfLib.ts)（`createRng(seed)`、`smin`、`sampleSdfSurface()`、`generateRibbonParticles()`）。
- **零 Three.js WebGL2 跨层深度 3D 粒子渲染引擎**：[resources/ParticleSculptureCanvas.tsx](./resources/ParticleSculptureCanvas.tsx)（支持 `terrainDepth` 山脊遮挡、GPU 形变、`closeupDamp` + `highlightKnee` 与严格 GPU 释放）。
- **实体核心星尘雕塑渲染引擎**：[resources/StardustSculptureCanvas.tsx](./resources/StardustSculptureCanvas.tsx)（Pass 1A `DEPTH_COMPONENT16` 硬件 Z-Buffer 实体暗芯 + Pass 1B 针尖 PSF `exp(-29*r²)` + Pass 2 高光阈值软膝盖辉光 `bloomThreshold`；支持 13 种 `StardustRenderStyle` 材质风格（含 `hybrid-c1..c4` / `monument-c1`）与 `StardustStyleContext`、**夜戏外景定向电影布光与高光软压（`StardustNightRelight` / `NightLookMode` / `NightPalettePreset` / `fineDetail`）**、5 种凝形入场文法（`coalesceMode`）、消散永续流动星海（`dissolvePersist` + `persistStarMix` 保护）及 `webglcontextrestored` 恢复重绘 `gl.finish()` 防白闪闭环；默认 `bokehField="monument-stardust"` 提供丰富多层次零大圆斑纯净闪烁星海、`worldRotation` 3D 欧拉旋转、等点数层流配对 `buildStardustMorphPair()`、单股星河丝带 `buildStardustRibbonBuffer()` 以及 **v3.26.0 新增的 20 万+ 颗四层暖鎏金双带星河生成器 `buildDualGalaxyRibbonBuffer()` 与防 ACES 漂白色板 `WARM_MOLTEN_GOLD_RIBBON_PALETTE`**）。
- **纯代码 3D 多面体抛体点云与重力弹道引擎（v3.26.0 新增）**：[resources/SculptedProjectileCloud.ts](./resources/SculptedProjectileCloud.ts)（`buildSculptedProjectileCloud()` 确定性 360° 风化多面体岩石/碎片微米点云 + `evaluateBallisticProjectile()` 重力抛物线与三轴角速度翻滚求解器，直通 `StardustSculptureCanvas` 用于动作留白空镜与撞击帧毫秒对齐）。
- **小幅度姿态插值与 3D 抛体物理工具**：[resources/PoseSequenceKinematics.ts](./resources/PoseSequenceKinematics.ts)（适合小幅度慢节奏意象过渡与独立 3D 抛体物理轨迹；**大幅度动势优先用空镜留白 + 纯代码独立 3D 飞体/尘浪 + 6-DOF 运镜、真 3D 网格或连续视频表现，严禁静态底图硬切动作、4 帧硬 morph 或僵硬骨骼木偶**）。
- **可选遗留兼容脚本（非默认推荐）**：[scripts/bake-stardust-cloud.py](./scripts/bake-stardust-cloud.py)（仅当用户主动提供照片/静态图并要求转星尘点云时按需使用，严限静态/微动、偏航 `≤ ±8°` 且必须清空 `wisp=0` 防糊边；默认创作禁止主动推荐静态底图烘焙）。
- **动工前必读实战避雷宝典**：[references/pitfalls-and-recipes.md](./references/pitfalls-and-recipes.md)（完整收录 20 大实战翻车陷阱与直接可用的 GLSL/SDF/星河/真 3D 配方）。

## 1. 写意粒子人物/器物常见避坑（仅在写意造型风格下适用）

1. **边缘自然溶散**：写意半身/漂浮主体避免生硬水平截断造成悬空断肢，可用底部渐进星雾溶散自然融入场域。
2. **避免廉价骨骼木偶感**：写意粒子风格忌用多节刚性球关节硬演繁琐动作（易退化为低模玩偶）；强抒情或高速动势可优先采用抽象多股 3D 光流丝带；若剧本明确要求精密工程线框/机械结构风格，则按该风格规范精准绘制，不机械套用写意约束。
3. **轮廓比例与负空间**：刻画剪影主体时保证清晰的肩腰比例、自然肢体负空间与层次感，避免糊成无轮廓团块或单一几何圆锥。
4. **头颈与附着器物分离（局部 2× 放大必查）**：人物/器物复合造型须保留独立脖颈轮廓、包围盒顶部裕度及手/器物/头部的清晰分离空隙（具体翻车案例与 GLSL 配方见 [references/pitfalls-and-recipes.md](./references/pitfalls-and-recipes.md)）。

## 2. 纯代码/真 3D 优先与禁用默认底图分轨选型 + 纯净星尘默认规范

### 2.1 四条实现路径的清晰选型边界（默认不推荐静态底图，杜绝硬切动作翻车）
1. **多主体遮挡、实时软阴影与雕塑/水墨光影舞台（按需 `--engines three`）**：当场景需要**多角色/建筑真实前后遮挡、篝火/探照灯实时 `PCFShadowMap` 软阴影投射、`.glb` 实体 PBR 材质或无状态骨骼动画**时，启用 [ThreeCinemaStage.tsx](./resources/ThreeCinemaStage.tsx)，并按美学选择 `'stardust-relief'`（青铜鎏金脊线微米星尘）或 `'eastern-ink'`（国风三维宣纸水墨留白）；
2. **高密度微米星尘雕塑与流沙消散/形变（默认零额外依赖主力）**：当核心意象是 **35万–60万点微米星尘丰碑、多股风带消散（`sand-dissolve`）或等点数层流蜕变**时，走 **真 3D 网格（`.glb`/`.obj` → `bake-mesh-to-stardust.py --mesh` + `--diag-turntable` 验收）** 或纯代码程序化 WebGL2 几何/星河丝带，配合 `StardustSculptureCanvas` 硬件 Z-Buffer 实现 **360° 零扭曲、零重影 6-DOF 环绕运镜**；
3. **强动作戏与连续动态表现（拒绝静态底图硬切）**：**严禁拿静态底图硬切、僵硬骨骼木偶或 4 帧点云硬 morph 强演大幅度人体动作**！强动作段落优先采用**空镜留白 + 纯代码独立 3D 飞体/碎石尘浪/光影震颤 + 6-DOF 运镜**、`.glb` 无状态骨骼动画，或接入实拍/连续动作视频走 `VideoStardustCanvas.tsx` 实时转微米星尘；
4. **静态单图/多视图兼容边界（仅限用户主动供图，严禁主动推荐）**：`bake-stardust-cloud.py`、`--sheet4` 与 `buildPointCloudBufferFromImageData()` 仅在用户主动提供照片/底稿并显式指定转星尘时启用，且单图浮雕**偏航必须严控在 `≤ ±8°` 以内、清空 `wisp=0` 防止糊边**。

### 2.2 分级星尘调音台（人物/雕塑默认纯净细星尘、零大圆斑，大圆焦外仅按需可选）
实战表明，默认强开 480 颗 50mm f/1.2 大圆焦外与 24% 人物轮廓散尘极易在人物/纪实/雕塑画面中形成喧宾夺主的脏圆斑与掉屑感。因此**默认按以下优先级分级选用**：

| 分档预设 | 默认形态与特点 | 适用镜头与情绪 |
| :--- | :--- | :--- |
| **`'monument-stardust'` / `'stardust-only'`（纯净细星尘·默认推荐）** | **零大圆焦外斑**，高密度多景深微米闪烁细星点，画面左右均衡且主体轮廓洁净无杂尘 | **人物雕塑、开篇/终章丰碑、历史纪实、诗卷叙事首选默认** |
| **`'gallery'`（展馆克制档）** | 稀疏细星尘 + 极少量柔和点光，强聚焦主体 | 纪念馆展陈、访谈、高端产品发布、细节特写 |
| **`'mist-veil'`（东方烟岚档）** | 轻柔丝缕星雾，弱化硬星点 | 国风水墨、人文抒情、淡雅山河 |
| **`'galaxy'` / `'cinema'`（梦幻大圆焦外·可选变体）** | 含 50mm f/1.2 光学大圆斑 + 斜向星河；**仅当用户选样明确偏好此风格时开启，绝不默认强加于人物镜头** | 梦幻星空、节日庆典、纯空镜浪漫氛围 |
| **`'clean'` / `'none'`（纯净无星尘）** | 纯净主体零背景星尘 | 纯白/高调亮底极简风、高密度数据图表页 |

## 3. 两条底层写意粒子渲染轨道

- **轨道一：Smooth-Union SDF / 底稿浮雕光影主体**
  - 用 `smin(a, b, k)` 平滑融合躯干、衣褶与器物块面（或由参考底稿经 `buildPointCloudBufferFromImageData` 生成双壳浮雕点云），结合主光、逆光菲涅尔与局部暖色点光源（灯火/炭火/霓虹）塑形；
  - **双 Pass 硬件 Z-Buffer**：Pass 1 开 `DEPTH_TEST` + `depthMask(true)` 画主体；Pass 2 关 `depthMask` 以 `ONE, ONE` 画卷曲风带星尘与 50mm f/1.2 光斑，亮背景上的光斑与光带必须压低输出 Alpha（`outA = a * 0.18..0.28`）。
- **轨道二：抽象多股 3D 星河丝带光流**
  - 高速跃升、跨越、升华与强抒情段落不画人形木偶，改用 35,000–48,000 颗粒子编织多股交织 3D 参数化曲线丝带（彗头收束至 `0.012` 防开叉、尾流渐变舒展），配合 `u_burst` 实现“彗核冲刺 → 旋涡绽散 → 漫天星河升腾”。

## 4. 真 6 自由度 3D 电影摄影机引擎体系（拒绝 2D `scale` 假拉近）

- **全引擎统一透视锁定**：`CinemaCameraRig.ts` 输出完整 6-DOF 状态（`pos`、`target`、`up`、`right`、`fwd`、`fov`、`roll`、`defocus`），跨 `ThreeCinemaStage`（`syncThreeCameraToCinemaRig` `< 0.01px` 亚像素一致 + `u_defocus` 虚焦散景）、`StardustSculptureCanvas`、`ParticleSculptureCanvas`、`TerrainSandboxCanvas` 与 `ShaderCanvas`（`u_camYaw / u_camPitch` 背景空间视差）100% 同步；
- **单调防过冲样条与 3 种运镜意图**：`evaluateCameraRig(sec, keyframes, { intent, allowOvershoot: false, minTargetDistance, handheld, shakes })` 支持 `'pass-through'`（连续平滑穿点）、`'stop-at-keyframes'`（关键帧稳停零漂移）与 `'constant-speed'`（弧长重参数化匀速巡航），内置最小旋转平行传输防翻转（跨过正天顶/正天底 `(0, ±1, 0)` 及大角度俯仰均严格连续，手动单帧运镜跨越正天顶须传入 `parallelTransportUp()` 连续参考 `up` 或显式 `up`）与 $C^1$ 注视点球面平滑绕避；
- **4 套声明式镜头预设与双审计器**：可直接调用 `buildCameraShotKeyframes({ kind: 'push-lock' | 'orbit-frame' | 'crane-rise' | 'track-follow', ... })`（自带起止留白 `holdStartSec/holdEndSec` 与光学拉焦 `rackFocus`），并用 `preflightCameraConstraints()` 预检 7 类穿模/甩镜/出画风险、用 `analyzeCutContinuity()` 核验相邻镜头动势与 180° 轴线衔接。

## 5. 1080p 1:1 原尺寸与局部 2× 放大裁切审片红线（v3.22）

- **严禁仅凭缩略宫格图判通过或直接启动整片 MP4 渲染**：每逢核心人物雕塑、火堆/道具特效、脚底接地或动作定格镜头定稿前，必须渲染关键帧 **1080p 原图**，并对 **人物五官、帽子帽檐下阴影、双手/器物、脚掌接地缝与独立火焰/飞石** 制作真实 **1:1 / 2× 像素放大裁切对比页** 亲自读图验收；
- **多人五官与道具防黑洞/糊斑**：多人单图雕塑或静态群像优先启用 `bake-stardust-cloud.py --stratified-grid --focus-boxes` 做确定性全像素铺底与人脸 `2×2` 亚像素加密（彻底告别 `rng.choice(replace=True)` 的 ~37% 像素空洞）；独立发光主体（火堆/灯火）须单独烘焙高密星尘点云并严格对齐背景暗晕，绝不用大圆斑充当火堆；
- **动作力学与物理逻辑铁律（严禁静态底图硬切动作）**：强动作戏严禁用两张静态底图在同机位硬切充当连续发力动作（极易出现双手变单手、手低物高或次轮凭空瞬移等反物理穿帮），优先改用**空镜留白 + 纯代码独立 3D 飞体（重力与初速度方向严格符合物理常识）+ 声画毫秒卡点**，或使用真实 3D 骨骼动画/连续视频流；仅当用户主动供图使用静态浮雕时，须严锁偏航 `±8°` 内、彻底清空 `wisp=0` 糊边并确保脚掌扎实接地或半身衣摆自然溶入地形、无悬空断腿。
