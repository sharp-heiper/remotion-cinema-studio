---
name: remotion-cinema-pipeline
description: 通用纯代码 Remotion 视频全流程工程与质检规范（全题材/全画幅）：坚持剧本驱动与纯代码/真 3D 优先（严禁默认推静态底图），按需调度 Three.js 混合舞台、真 3D 网格星尘雕塑、6-DOF 运镜、3D 地形沙盘、动机化切境、真 HDR 着色器与红色微课模板；强制分镜确认、4–6+ 套跨流派样片比选及五道硬质检门禁（2× 审片、分段热修补、闪帧与 True-Peak 验收）。
---

# 通用纯代码 Remotion 视频制片与质检规范（v4.0.0）

## 通用创作与多画幅交付

选择 `general` 或 `red-microcourse`。旁白使用现成的本地录音，依据字幕时窗混音。先用 `pnpm animatic --mode proof` 预演，再检查转场前后帧。可在 `sceneOverrides` 指定 `transition`、`transitionFrames`、`light` 和 `strength`。成片用 [content-audit.cjs](./scripts/content-audit.cjs) 配合 `gate4 --content-strict` 检查持续黑场、异常定帧与缺声。

用 `pnpm focus` 生成[离线取景页](./scripts/focus-board.mjs)，播放或拖动时间轴核对五个画幅的构图、运镜和双语字幕。已有图片的镜头可设固定焦点、首尾与中间关键帧，按画幅调整或恢复跟随。[focus-studio.mjs](./scripts/focus-studio.mjs) 在本地分析、核对锁定与版本、导入调整。取景页和渲染器共用 [CinemaGeometry.cjs](./resources/CinemaGeometry.cjs) 及[类型声明](./resources/CinemaGeometry.d.cts)。[bundle-cache.mjs](./scripts/bundle-cache.mjs) 验证分段打包产物。多平台出片先执行 `pnpm platforms --smart --precise --dry-run`。确认后执行实际渲染，可加 `--review` 生成[多画幅审片页](./scripts/batch-review.mjs)。在 `platforms.json` 核对每版交付状态和成片复用结果。详见[取景与复用指南](./references/production-workflows.md#13-离线取景与调整)。

新工程的 [CinemaComposition.tsx](./resources/CinemaComposition.tsx) 统一分镜、画幅安全区、标题和主体焦点。[production.mjs](./scripts/production.mjs) 支持先用 `pnpm animatic` 检查镜头节奏，再按已确认记录出片。用 `pnpm platforms --stills-only` 抽查五种构图，阅读排版报告后再批量出片。[incremental-render.mjs](./scripts/incremental-render.mjs) 为 `pnpm render:plan` 和 `pnpm render:smart` 计算镜头与转场依赖。细节见[生产指南](./references/production-workflows.md)。

> 全局跨题材创作与工程底线见 [rules/AGENTS.md](../../rules/AGENTS.md)。

本技能沉淀不限题材、不限画幅（16:9 / 9:16 竖屏 / 1:1 / 2.39:1 宽银幕）的纯代码 **Remotion 视频**全流程制作与质量保障标准。

> **「能用尽用 + 纯代码/真 3D 优先（不默认推荐静态底图）」核心导向**：拒绝“静态图文配字幕”的廉价 PPT 做法，也**严禁默认向用户推荐用单张静态底图或 4 视图底图烘点云/拼切大幅度人物动作**！AI 应先根据剧本与受众确定专属美学方向，随后**按物理边界精准选型**：**真 6-DOF / 2D 推拉聚焦运镜**、**真 3D 地形/数据高程沙盘地图**、**多文法动机化切境与星河丝带散开转场**、**纯代码/真 3D 立体雕塑与动作留白分轨体系**（需 `>10°` 环绕运镜的立体雕塑优先走真 3D 网格 `.glb`/`.obj` → `bake-mesh-to-stardust.py --mesh` 或纯代码 WebGL2 几何/星河丝带；**大幅度人物动作严禁静态底图硬切、僵硬骨骼木偶或 4 帧硬 morph**，优先采用**空镜留白 + 纯代码独立 3D 飞体/尘浪 + 6-DOF 运镜**，或按需用连续动作视频走 `VideoStardustCanvas`；仅当用户主动提供照片/底稿并明确要求时才按需兼容单图烘焙脚本）、**纯净微米星尘默认规范**（深底/人物/雕塑/纪实默认启用**纯净细星点 `monument-stardust` / `stardust-only`（零大圆斑、零人物轮廓杂尘）**，仅在用户选样明确偏好梦幻大光圈散景时才开启 `'galaxy'` 50mm f/1.2 焦外大圆斑）、**15 套真 HDR 4-Pass 着色器**与**无框动态排印/叙事版式**；若剧本题材属于**红色微课、思政金课、人物传记纪实、纪念馆展陈或历史人文纪录片**，应主动推荐内置「红色/纪实微课成套高配模板」。

## 视听引擎与专项技能工具箱（能用尽用、可改可扩、允许自研）
- **一键新项目起盘脚手架**：[scripts/init-project.mjs](./scripts/init-project.mjs)（`node init-project.mjs <dir> --template general|red-microcourse --aspect 16:9|9:16|3:4|1:1|21:9 --fonts all|core|none [--engines three|--with-three] [--install] [--pm auto|pnpm|npm]`，开箱预置 `pnpm-workspace.yaml` 全局硬链接秒装、`remotion.config.ts` 自动复用本机 Chrome/Edge（跳过每项目 ~130 MB 无头浏览器下载）、系统 `PATH` `ffmpeg`/`ffprobe` 优先调用、4 幕全能力串联——含同源 6-DOF 运镜、3D 沙盘地图、动机化切境光缝、`4–6+` 套 `A..F` 跨流派候选样片并支持 `sceneVariants`/`sceneOverrides` 按镜头混搭、全 4 幕统一步调与布局缩放（`cameraPace`/`elementPace`/`durationScale`/`subtitleBottomPx`）与多画幅同源合成、**离线内置 6 款 SIL OFL 1.1 免费可商用开源中文艺术字体自动拷入与注册**、独立尾屏时长豁免、事务性 `--force` 预检回滚与 `export:deliverables`）。
- **2D 动效、动态排印、2.5D 视差与数据可视化指南**：[motion-graphics-and-data-viz](../motion-graphics-and-data-viz/SKILL.md)（内置 [KineticMotionKit.tsx](../motion-graphics-and-data-viz/resources/KineticMotionKit.tsx) 与 [EditorialOverlays.tsx](../motion-graphics-and-data-viz/resources/EditorialOverlays.tsx)：`FocusCamera2D` 2D 虚拟聚焦运镜、`<ParallaxStage25D>` 2.5D 照片/插画分层视差舞台（内置 `delayRender` 资源锁）、`KineticText` 动态排印、`AnimatedCounter` 数据计数、`SvgPathReveal` SVG 路径演进及 6 款无框电影叙事版式）。
- **跨平台自动化质检门禁、小样预演、意见驱动迭代、真局部重做与 NLE 交接脚本**：[scripts/qa-gate-runner.mjs](./scripts/qa-gate-runner.mjs)（零外部依赖，以 `resolveRenderManifest()` 作为唯一事实源，一键跑 `manifest`、`choice <show|apply|rollback>`（持久化 `project_choices.json`，支持 `"B+C"` 速写混搭与按幕回滚）、`feedback --at <timecode> --note <text>`、`preview --scene` 局部动态小样、`render-segments` 分段并行渲染（默认缓存持久化至 `out/.segments_<CompId>` 零污染 `scratch/`；未显式指定 `--workers`/`--concurrency` 且空闲内存 `< 4.8 GB` 时自动收敛至 `1×≤2` 页、单分片入缓存前白闪/骤黑自动拦截与 WebGL2/GPU 故障 `4→2→1`/`3→2→1` 阶梯降档重试；支持 `--only-scenes <id1,id2>` 跨改代码/素材真局部重做复用未改动分片、`--patch-from <已有成片.mp4>` 单遍精准切片热修补与 `--clean-cache`）、`deliverables` 导出 4 轨 SRT（`bilingual`/`primary`/`secondary`/`sdh`，含 `speaker` 与 `soundCue`）+ `shot_sheet.json/.csv`、`export-nle` 导出 `FCPXML v1.9`（`.fcpxml`）与 `CMX3600 EDL`（`.edl`）并用 `validateNleTimelineRoundTrip()` 校验回读（挂载独立分轨时默认静音视频内嵌音轨 `<adjust-volume amount="-96dB"/>` 防混音 `+6 dB` 叠加，传 `--keep-video-audio` 可保留）、`gate1` 静检含 OpenType `cmap` 缺字审计与反向 `smoothstep` 拦截，以及 `gate4` `ffprobe` + **`loudnorm`-first True-Peak (`dBTP`)** 终验及全片单帧白闪/WebGL 瞬黑自动扫描（`Frame Glitch Audit`）与 `--report` JSON 归档）。
- **全景 + 镜头交接对照 + 运动序列拼图 + HUD 审片与局部 2× 放大审片脚本**：[scripts/qa-stills-template.mjs](./scripts/qa-stills-template.mjs)（零外部 npm 依赖，纯 `node:zlib` 图像管线 + `--cut-pairs` 镜头交接叠加对照 + `--only-range` 核对画幅、源码、媒体、输入与 PNG 内容的增量缓存并输出 `qa_stills_report.json` + 单持久页面 `--check-order` 同帧顺序污染拦截 + `--stamp-hud` 烧录 `S# MM:SS.d R#` 审片角标 + 自动读取 `project_choices.json`）。
- **一源多用时间码、真实数据/GeoJSON 导入、4 轨字幕与 NLE 交接工具**：[resources/TimelineSync.ts](./resources/TimelineSync.ts)（`parseSrt()`、`formatSrt()`、`exportSubtitleTracks()`、`exportShotSheetJson()`、`exportShotSheetCsv()`、`cuesToVoiceWindows()`、`sampleBeatBand()`、`getAspectSafeZone()`、`computeAffectedTimeRanges()`、`getActiveScene()`、`resolveEffectiveScenes()`、`parseCsvDataset()`、`validateDataSeries()`、`parseGeoJsonToSandbox()`、`buildDataDrivenCues()`、`parseTimecodeToSec()`、`locateFeedbackTimecode()`、`parseChoiceShorthand()`、`exportFcpxml19()`、`exportCmx3600Edl()` 与 `validateNleTimelineRoundTrip()`）。
- **多文法动机化切境与光学光缝引擎**：[resources/CinemaTransitions.tsx](./resources/CinemaTransitions.tsx)（`<CinemaShot>` 按时间窗自动挂载/卸载省上下文 + 16 种切境文法（含 `reverse-iris` / `horizon-split` / `shutter-cut` / `ribbon-sweep` 星河丝带波峰绽放）+ 18 种无 Hook 光学接缝导演 `<CinemaTransitionDirector>`（含 `ribbon-stream` 流光））。
- **轻量确定性氛围微粒层**：[resources/AtmosphereLayer.tsx](./resources/AtmosphereLayer.tsx)（纯 Canvas2D 零 WebGL 上下文占用，支持 `dust/rain/snow/sparks/bokeh/starfield-bokeh/grid-pulse`、亮暗双底及密集文字/静默窗自动避让；深底纯 2D 镜头推荐直接启用 `mode="starfield-bokeh"`）。
- **无框电影排版、内置艺术字库、画幅压边与安全区字幕引擎**：[resources/CinemaTypography.tsx](./resources/CinemaTypography.tsx) + [resources/fonts/FONT_LICENSES.md](./resources/fonts/FONT_LICENSES.md)（离线内置 6 款 SIL OFL 1.1 中文艺术字体：马善政毛笔楷书 `MaShanZheng`、志莽行书 `ZhiMangXing`、龙藏行草 `LongCang`、钟齐流江毛草 `LiuJianMaoCao`、站酷小薇国风衬线 `ZCOOLXiaoWei`、站酷庆科黄油现代体 `ZCOOLQingKeHuangYou`；内置 8 套 Gate 0 字体排印对比预设 `TYPOGRAPHY_PAIRING_PRESETS`、`<CinemaLetterbox>` 可按需开关、`<CinemaTitle>` 光学拉焦入场、`<CinemaSubtitles>` 双语安全区保护（正片默认纯净无 `[角色]` 徽标 `showSpeaker=false`，仅按需或外挂 SDH 轨显式开启 `speaker`））。
- **多主题独立尾屏光点署名引擎**：[resources/LightDotCreditCard.tsx](./resources/LightDotCreditCard.tsx)（支持深色光点与亮底墨点双混合模式、4 套内置主题、自定义 `palette` 及无缝透明叠层承接前序实时 3D 星海（`backdrop="transparent"` + 衬眉/朱印/副标））。
- **高配 3D / WebGL2 / 离线音频专项能力库（能用尽用）**：
  - 写意光点人物与多档星尘预设库：[PointCloudFigurePresets.ts](../webgl2-sdf-particle-sculpture/resources/PointCloudFigurePresets.ts)（5 种 Smooth-Union SDF 姿态预设、参考底稿直转 2.5D 浮雕、5 档星尘预设——人物/纪实首选零大圆斑 `'stardust-only'`，梦幻浅景深可选 `'galaxy'`；提供 `applyFigurePerformance()`、`resolvePerformedLanternLightPos()`、`buildPairedMorphBuffers({ pairingMode: 'laminar' })` 与独立 `buildStarfieldBokehBuffer()`）
  - 真 6-DOF 样条摄影机、预设调度、连续绕行保护与运镜预检：[CinemaCameraRig.ts](../webgl2-sdf-particle-sculpture/resources/CinemaCameraRig.ts)（Fritsch–Carlson 单调 $C^1$ 样条、4 套声明式运镜预设 `buildCameraShotKeyframes`、自动解算 `u_camYaw / u_camPitch` 同步背景视差、$C^1$ 注视点绕行保护、`createBasReliefJibRig()`、`preflightCameraConstraints()` 与切点连续性审计 `analyzeCutContinuity()`）
  - 确定性 PRNG、SDF 采样与多股 3D 星河丝带光流：[DeterministicSdfLib.ts](../webgl2-sdf-particle-sculpture/resources/DeterministicSdfLib.ts)
  - **Three.js 统一真 3D 混合舞台引擎（v3.23 按需可选 `--engines three` / `--with-three`）**：[ThreeCinemaStage.tsx](../webgl2-sdf-particle-sculpture/resources/ThreeCinemaStage.tsx)（零 R3F 锁版耦合，与 `CinemaCameraRig` 亚像素投影锁定，支持 `.glb` PBR/雕塑材质、程序化山洞/碑台、篝火 `PCFShadowMap` 软阴影、同深度缓冲火星/星尘与 `'aces-bloom'`/`'stardust-relief'`/`'eastern-ink'` 三套自定义 GLSL 后期）
  - **真 3D 网格雕塑、三维景深柔环光点与微米星尘核心引擎（v3.25）**：[StardustSculptureCanvas.tsx](../webgl2-sdf-particle-sculpture/resources/StardustSculptureCanvas.tsx)（硬件 Z-Buffer 实体暗芯 + 高光阈值辉光 + 针尖 PSF + 零大圆斑 `monument-stardust` + 13 种材质风格 `hybrid-c1..c4` / `monument-c1` + `StardustStyleContext` + 5 种凝形入场文法 `coalesceMode` + 消散永续流动星海 `dissolvePersist` + WebGL2 上下文恢复重绘 `gl.finish()` 防白闪闭环）、[VolumetricBokehCanvas.tsx](../webgl2-sdf-particle-sculpture/resources/VolumetricBokehCanvas.tsx)（WebGL2 3D 透视三档星尘 + 中央主体避让 50mm `disc + ring` 光学柔环光斑 + 斜向星河聚集带 + 6 种叙事氛围）、[bake-mesh-to-stardust.py](../webgl2-sdf-particle-sculpture/scripts/bake-mesh-to-stardust.py)（优先真 3D `.glb`/`.obj` 网格表面采样 + 6 角度转台诊断；`--sheet4` 仅作兼容能力不默认推荐）、[VideoStardustCanvas.tsx](../webgl2-sdf-particle-sculpture/resources/VideoStardustCanvas.tsx)（实拍/连续动作视频直转 WebGL2 微米星尘着色器）、[PoseSequenceKinematics.ts](../webgl2-sdf-particle-sculpture/resources/PoseSequenceKinematics.ts)（小幅度慢节奏姿态插值与独立 3D 抛体物理）及可选遗留兼容脚本 [bake-stardust-cloud.py](../webgl2-sdf-particle-sculpture/scripts/bake-stardust-cloud.py)（仅当用户显式供图时按需兼容，严限 `≤ ±8°` 偏航，不作为默认推荐）
  - WebGL2 跨层深度合成 3D 粒子渲染：[ParticleSculptureCanvas.tsx](../webgl2-sdf-particle-sculpture/resources/ParticleSculptureCanvas.tsx)（支持多档星尘、`terrainDepth` 10 步地形山脊遮挡与山谷雾化、GPU `morphTargetData` VBO 零拷贝形变、`focusDistance`/`aperture` 景深及 `shutterAngleDeg`/`prevCamera` 快门动态模糊）
  - 真 HDR 4-Pass 光学着色画布与 **15 套可选空间材质预设**：[ShaderCanvas.tsx](../webgl2-shader-cinema/resources/ShaderCanvas.tsx)（内置 WebGL2 恢复后重绘 `gl.finish()` 防白闪闭环）、[CinemaShaderPresets.ts](../webgl2-shader-cinema/resources/CinemaShaderPresets.ts)（含 `aerial-citylights` 航拍万家灯火、`cliff-abyss-wind` 云海深谷、`dawn-terrace-sunrise` 破晓日出河谷、`lapis-gold-lacquer` 敦煌石青泥金漆画、`cave-hearth-glow` 溶洞炉火等 15 套预设）
  - **真 3D 地形 / 数据高程与动态路线沙盘地图引擎**：[TerrainSandboxCanvas.tsx](../webgl2-shader-cinema/resources/TerrainSandboxCanvas.tsx)（多峰高程 + 生长贝塞尔路线 + TS/GLSL 亚像素死锁 3D 标牌 + 跨层 `pointLight` 点光源照亮与 `focusDistance` 焦外，深浅 4 主题）
  - **动机化切境、光缝导演与可选快门动态模糊**：[CinemaTransitions.tsx](./resources/CinemaTransitions.tsx)（多文法转场、`LightSeam` 与可选 `<ShutterMotionBlur>` 子帧混合）
  - Python 离线 48kHz 音频母带与 Gate 3 质检：[audio-mastering-template.py](../cinema-foley-audio-mastering/scripts/audio-mastering-template.py)
- **五道门禁、导演分级路由与快修闭环清单**：[references/quality-gate-checklist.md](./references/quality-gate-checklist.md)（动工前同步扫读下方高危实战台账防重蹈覆辙）。
- **插件一体化自验与经验沉淀闭环（双向自我进化）**：[references/experience-distillation.md](./references/experience-distillation.md) + [scripts/verify-plugin.mjs](./scripts/verify-plugin.mjs)（`L01`–`L14` 活台账**动工前必扫读防坑** + Gate 4 交付后按双落盘红线沉淀，并用 `verify-plugin.mjs --type-root <dir> --require-full` 一键实测入库）。

- **多版本与剪辑交接**　按[生产工具指南](./references/production-workflows.md)，通过 [render-variants.mjs](./scripts/render-variants.mjs) 按版本出片，[project-pack.mjs](./scripts/project-pack.mjs) 校验可移植工程，[jianying-pack.mjs](./scripts/jianying-pack.mjs) 生成发布或二剪媒体包。

## 0. 强制前置环节：高配能力调度 + 专项模板推荐 + 4–6+ 套样图必选（含独立光点风）

**风格与配色由剧本生长，高配视听能力坚持「能用尽用」，候选样片打破死板 3 套局限。新建视频或重大视觉改版必须先完成以下拍板**：

### 0.1 「能用尽用」六维能力核查表（分镜规划阶段逐项落实，拒绝静态 PPT）

| 能力维度 | 何时启用与如何协同 | 推荐引擎/预设 |
| :--- | :--- | :--- |
| **招牌首选 · 纯代码/真 3D 舞台、雕塑与动作留白分轨** | ① **严禁默认主动推荐静态单图或 4 视图底图烘点云**；② 复杂多主体遮挡与实时软阴影场景（山洞篝火、室内外建筑、雕塑群像）可按需启用 `--engines three` / `ThreeCinemaStage` 加载 `.glb` + `PCFShadowMap` 软阴影 + 鎏金星尘浮雕/国风水墨后期；大环绕高密星尘丰碑优先走 `.glb`/`.obj` → `bake-mesh-to-stardust.py --mesh` + `StardustSculptureCanvas` 或纯代码 WebGL2 几何/星河丝带；③ **大幅度人物动作严禁静态底图硬切、僵硬骨骼木偶或 4 帧点云硬 morph**，优先用**空镜留白 + 纯代码独立 3D 飞体/尘浪 + 6-DOF 运镜**、`.glb` 无状态骨骼采样或连续动作视频走 `VideoStardustCanvas` | `ThreeCinemaStage.tsx` + `StardustSculptureCanvas.tsx` + `bake-mesh-to-stardust.py` + `VideoStardustCanvas.tsx` + `PointCloudFigurePresets.ts` |
| **招牌氛围 · 纯净微米星尘默认 + 按需分级焦外** | **深底/人物/雕塑/纪实默认纯净微米细星点（零大圆斑）**：选用 `bokehField="monument-stardust"` 或 `starfield="stardust-only"`（画面左右均衡、轮廓干净不掉屑）；**仅当用户选样明确偏好浅景深大圆焦外时**，才切换 `'galaxy'` / `'cinema'`（大圆斑+斜向星河）；亮底/高密图表切 `'gallery'` / `'mist-veil'` / `'clean'` | `StardustSculptureCanvas.tsx` (`bokehField`) + `ThreeCinemaStage.tsx` (`embers`) + `PointCloudFigurePresets.ts` + `AtmosphereLayer` |
| **每幕必动 · 真 6-DOF / 2D 聚焦运镜与预检** | **全片任何镜头绝不呆滞静止**：真 3D 舞台/网格与程序化几何支持大角度推轨环绕、横滚与拉焦（`buildCameraShotKeyframes` + `preflightCameraConstraints` + `analyzeCutContinuity`）；仅在用户主动供图使用 2.5D 浮雕时严守 `createBasReliefJibRig()`（偏航 `≤ ±8°` 零扭曲）并联动背景 `u_camYaw/Pitch` 视差；2D/图表场景用虚拟镜头平滑推进局部 | `CinemaCameraRig.ts` + `syncThreeCameraToCinemaRig` + `FocusCamera2D` + `ParallaxStage25D` |
| **空间叙事 · 3D 地形与数据高程沙盘地图** | **凡涉及地理方位、战役/行进/运输路线、城市区域对比或 3D 热力分布**时优先启用真 3D 沙盘与贴地生长路线+标牌，告别平面地图截图 | `TerrainSandboxCanvas.tsx`（深色战术/赛博/红土 或 亮底纸感等高线） |
| **流畅衔接 · 动机化切境与星河丝带散开转场** | 每幕交接禁止千篇一律线性渐变：结合动势搭配 `rack-push/pull`、`wipe-*`、`whip-push/dive`、`iris-warm`、`sun-bloom`、`ribbon-sweep`（支持由丝带直接散开成星尘流切入下幕），并配光学切点光缝；用 `<CinemaShot>` 自动卸载非活跃 WebGL2 | `CinemaTransitions.tsx` (`CinemaShot` + `CinemaTransitionDirector`) |
| **红色/思政/人物纪实专项成套模板** | 识别到**红色微课、思政金课、革命人物传记或历史纪录片**时主动向用户推荐，一键全套起盘提效 | `init-project.mjs --template red-microcourse` + `CinemaShaderPresets.ts` + `EditorialOverlays.tsx` |

### 0.2 五阶段低摩擦对话工作流（少问技术参数，拿可看可听结果对齐）

| 阶段 | AI 协作与沟通原则 | 工程落盘命令 / 动作 |
|---|---|---|
| **1. 接到需求** | 简述用途、受众、时长、画幅和已有素材。确认是否需要导入已授权的本地旁白与字幕，沿用已确定的要求。 | `init-project.mjs` + `qa-gate-runner.mjs manifest --project <dir>` |
| **2. 分镜确认** | 每幕用**一句话**说清「观众看到什么、感受到什么」，再附运镜曲线、转场、星尘焦外与沙盘/真 3D/留白/动效看点（不主动推销静态底图）；主动确认是否需要配音及配音来源、以及是否追加独立署名尾屏。 | 真实数据先跑 `parseCsvDataset()` / `parseGeoJsonToSandbox()`，再锁定 `timeline.ts` |
| **3. 定调选样** | 输出 `4–6+` 套流派差异明显的候选与一句创作理由；支持「按推荐做」、`"B+C"` 混搭或「更克制」；仅当在意运动/声音差异时，才并排试映同一段 `4–6s` 动效对比。 | `qa-gate-runner.mjs choice apply "<expr>" --project <dir>` 写入 `project_choices.json` |
| **4. 自然语言/时间码改稿** | 接收自然语言或时间码意见（如「`00:05` 眼神挺好，字幕提一点，第三幕再紧凑些」），不反问像素/缓动系数，直接映射 `subtitleBottomPx`/`durationScale`/`cameraPace`。 | `feedback --at <timecode> --note <text>` 保存批注版本，`feedback --replay <编号>` 回看当时的合成与候选（预览默认落盘 `out/.previews/` 零污染 `scratch/`）。用 `qa-stills-template.mjs --stamp-hud --only-range` 制作对照图 |
| **5. 验收与二创交付** | 出示前后对照图与 `gate4` 真峰值结果；交付成片时按需附带 4 轨外挂字幕、`speaker/soundCue` 镜头表、分轨 WAV 与可二次剪辑工程。 | `render-segments` / `deliverables` / `export-nle` + `gate4 --report` |

### 0.3 分镜确认与核心关键帧 4–6+ 套跨流派样图必选

1. **分镜与创意方案确认**　呈现分镜表，标出各幕运镜、转场、画面重点和适合的三维表现。红色微课可用 `red-microcourse`。确认旁白、字幕与署名安排，说明独立尾屏占用的时长。
2. **核心关键帧多套（建议 `4–6` 套，可更多）跨流派样图必选（含纯净微米星尘 vs 大圆焦外对照、写意↔拟真梯度与多套字体样图）**：
   - 同帧渲染 **`4–6` 套（或更多）真正拉开流派、色调与技术差距的候选样图**（建议覆盖：推荐「真 3D/微米星尘雕塑 + 纯净细星点（零大圆斑）」、按需 Three.js 真 3D 鎏金浮雕/三维水墨、3D 地形沙盘/空间视角、宣纸水墨层峦、极简亮底排版、赛博/体积光影、可选大圆斑浅景深风格等）；
   - 将**「真 3D/微米星尘雕塑 + 纯净细星点」**列为常驻重点推荐候选项（有人物或核心意象时优先标 `(Recommended)`，严禁在未获用户确认前默认套满大圆焦外圆斑）；
   - **细粒度二次/同步比选（避免盲猜）**：
     - **光点雕塑写意 ↔ 拟真梯度样图**：使用 `fidelity: 'abstract' | 'balanced' | 'sculptural' | 'photoreal'` 同帧产出 3–4 档梯度样图（从疏朗空灵星雾到高密拟真浮雕点云）供用户挑准颗粒感与写实度；
     - **字体排印多方案样图**：使用 `TYPOGRAPHY_PAIRING_PRESETS`（8 套预设，开箱直连内置 6 款 SIL OFL 1.1 艺术字体：`brush-monument` 雄浑毛笔 / `flowing-xingkai` 志莽行楷 / `wild-cursive` 狂草泼墨 / `editorial-light-serif` 站酷小薇国风细衬线 / `creative-poster` 站酷庆科黄油现代创意 / `epic-serif` 厚重衬线 / `calligraphy-kaiti` 清雅楷书 / `modern-geometric-sans` 现代无衬线）同帧渲染 3–6 套片名/字幕/尾屏字体样图供用户直观定调；
   - 统一用 `qa-stills-template.mjs` 的 `COMPARE_GROUPS` 生成 `2×2` / `3×2` 带标多行宫格总览图 + 高清单图轮播 + `ask_question` 交由用户挑选或混搭定调。

### 0.4 维护已有工程与交接审片

- 用 [upgrade-project.mjs](./scripts/upgrade-project.mjs) 预演升级。通过 [v3.29.2](./scripts/scaffold-v3.29.2.json)、[v3.30.0](./scripts/scaffold-v3.30.0.json) 和 [v3.30.1](./scripts/scaffold-v3.30.1.json) 的受管摘要识别原件。自定义入口、依赖和素材保留。遇到冲突先核对预演报告。
- 需要确认运镜和转场时用 `pnpm animatic --mode proof`，检查原帧率预演和切点前后对照。以 `pnpm platforms --stills-only --layout-strict` 验证逐镜头文案与焦点避让。小改先看 `pnpm render:plan --precise`，再用同参数的 `pnpm render:smart --precise` 重绘受影响帧。
- Gate 2 按需启用 [layout-audit.mjs](./scripts/layout-audit.mjs) 的 `--layout-audit`。检查标注帧，结合实际底图和文字行复核遮挡。渲染出错时启用 [render-diagnostics.mjs](./scripts/render-diagnostics.mjs) 的 `--diagnostics`，先看首错和失败分段，再调整并发。
- 用 [review-studio.mjs](./scripts/review-studio.mjs) 导出离线审片包。收到 JSON 批注后先运行 `feedback --import-review notes.json --dry-run`。确认素材版本和意见后再导入，按原有反馈流程局部修订。
- 参见[使用示例与限制](./references/production-workflows.md)。[verify-studio.mjs](./scripts/verify-studio.mjs) 随插件自检运行，发布模式额外验证真实浏览器、渲染、批注往返及重试。

## 1. 参考分层渲染架构（可按题材自由裁剪与重组）

复杂电影感项目可参考以下 `zIndex` 分层组织代码；极简排印、纯矢量或轻量化短片可自由精简合并，**不必强凑 6 层**：

| 层级 | 可选角色 | 参考实现（按需选用或自研） |
| :--- | :--- | :--- |
| **L1 背景场域** | 氛围背景 / 光影空间 / 纸纹底色 | `ShaderCanvas` + `CinemaShaderPresets`、`ThreeCinemaStage` 环境雾/天穹、Canvas2D 纹理或纯净 CSS 渐变场 |
| **L2 核心视觉主体** | 真 3D 混合舞台 / 微米星尘雕塑 / 3D 沙盘 / 2D 动效 | `ThreeCinemaStage`、`StardustSculptureCanvas`、`VideoStardustCanvas`、`PointCloudFigurePresets` + `ParticleSculptureCanvas`、`TerrainSandboxCanvas` 或 `FocusCamera2D` + `KineticMotionKit` |
| **L3 叙事细节层** | 前景静物、标注线、局部特写与辅助图形 | 确定性 Canvas2D / SVG 组件（严禁 `Math.random()`） |
| **L4 氛围呼吸层** | 光尘、雨雪、星火、焦外或网格脉冲 | 按需复用 `AtmosphereLayer`（零 WebGL 上下文占用，自动避让密集图表与静默段）或留白关闭 |
| **L5 切境与画幅层** | 镜头衔接、调色与可选画幅压边 | `CinemaShot` / `CinemaTransitionDirector` / `CinemaLetterbox` 或原创转场 |
| **L6 排版字幕与尾屏** | 片名、章节导视、字幕与可选独立尾屏 | `CinemaTitle` / `CinemaSubtitles` / `LightDotCreditCard` 或定制排版 |

## 2. 独立尾屏署名流程（主动询问 + 时长豁免 + 风格自主）

1. **主动询问确认**：立项阶段或全片定稿渲染前，主动询问用户是否需要在片尾追加独立署名（如 `制作：XXX`、`出品：XXX`、`导演：XXX`）。
2. **不计入正片时长限制（关键政策）**：若用户选择启用，该 `3–4s` 独立署名尾屏作为**正片正文之外的独立尾缀附加画面**，**不占用**剧本、比赛或课程对正片正文的时长预算（正片主体严格遵循原定时间轴，总成片顺延 `3–4s` 且音频自然留尾）。
3. **独立切屏、形式随片定制**：
   - 必须先将正片尾帧干净淡出（`0.5–0.6s`），再独立切入署名尾屏，绝不挤在正片主标题/落款下方；
   - 表现形式由 AI 贴合全片美学自主选择：推荐优先选用与之呼应的光点旋聚尾屏 [LightDotCreditCard.tsx](./resources/LightDotCreditCard.tsx)（支持深底发光与亮底墨点、任意 `palette`），也可为极简商业片/矢量片原创光学拉焦文字、印章落款或精密几何尾屏，并出多套样图供用户挑选。

## 3. 剧情动机化切境原则

严禁全片套用呆板线性 `opacity` 交叉淡化。可直接复用 [CinemaTransitions.tsx](./resources/CinemaTransitions.tsx) 的 16 种切境文法（`ink-dip`、`rack-push/pull`、`wipe-*`、`iris-warm`、`reverse-iris`、`horizon-split`、`shutter-cut`、`whip-push/dive`、`river-pan`、`sun-bloom`、`ribbon-sweep`）与 18 种无 Hook 光学接缝，也鼓励 AI 基于画面图形做匹配剪辑（Match Cut）、形状遮罩扩张、色彩推进等原创切境；情绪纯黑静默段须严格避让。
- **遮罩切境与暗幕防虚影守则**：所有遮罩擦除/光圈切境（`wipe-*` / `iris-warm` / `river-pan`）的离场镜头在后镜柔边遮罩完全扫过之前（`prog ≤ 0.90`）必须保持 100% 满不透明、不提前压暗，且切点光雾严禁使用未羽化的生硬纯黑多边形；若镜头尾段含暗幕标题（如开篇压暗出片名），**暗底幕布层必须与淡出文字层彻底分离**并持续常驻至切境结束，杜绝标题淡出时底层画面/雕塑虚影突然闪回。

## 4. 字体自托管、并发防回退与中文排印红线

字体加载失败是 Remotion 并发渲染与跨平台交付中最隐蔽的观感杀手（往往静默回退为粗糙系统宋体/微软雅黑、首帧闪字或出现缺字豆腐块 `□`），必须严格遵循以下 5 条底线：
1. **本地自托管、内置 6 款开源艺术字零联网即用、严禁外网字体 CDN**：插件已在 [resources/fonts/](./resources/fonts/FONT_LICENSES.md) 离线内置 6 款 SIL OFL 1.1 免费可商用中文艺术字体（`MaShanZheng`、`ZhiMangXing`、`LongCang`、`LiuJianMaoCao`、`ZCOOLXiaoWei`、`ZCOOLQingKeHuangYou`），`init-project.mjs` 默认自动拷入 `public/fonts/` 并注册至 `FontLoader`；如需补充思源宋体 `NotoSerifSC`、思源黑体 `NotoSansSC`、霞鹜文楷 `LXGWWenKai` 等正文字体，同样一律落地 `public/fonts/` 并以 `staticFile('fonts/...')` 加载，严禁分发未获授权的操作系统闭源商业字库，严禁 `@import` 外网 Google Fonts / Typekit（Gate 1 会自动阻断外链 CDN 与缺失字体文件）。
2. **`delayRender` + `document.fonts.ready` 并发锁帧**：`FontLoader`（已由 `init-project.mjs` 预置）与 Canvas2D 文字采样组件（如 `LightDotCreditCard`）均须以 `delayRender` 等待 `document.fonts.load(..., '永Aa01')` 与 `document.fonts.ready` 后再 `continueRender`（并加超时兜底防死锁），杜绝 `--concurrency=8` 多页首帧闪回默认字体。
3. **声明真实字重区间并显式关闭伪粗/伪斜合成，严防糊笔**：可变字体（VF）必须显式声明 `font-weight: 100 900`（或 `200 900`）；内置 6 款单字重（`400`）SIL OFL 艺术书法体须按 `font-weight: 400` 登记并在排印层设置 `fontSynthesis: 'none'`（`CinemaTypography` 与 `EditorialOverlays` 已内置），杜绝浏览器强行加粗合成导致笔画粘连发虚。
4. **中文排印与居中细节**：
   - 居中标题设置较大 `letterSpacing`（如 `0.28em`）时，须配等量 `paddingLeft: '0.28em'` 抵消尾字右侧空距偏移；
   - 动态滚动数字与统计指标统一加 `fontVariantNumeric: 'tabular-nums'` 防左右抖动；
   - 光点采样署名（`LightDotCreditCard`）与 2× 细字优先用骨架清朗的楷书/细衬线/几何无衬线，避开笨重超粗黑体糊团或极细游丝断笔。
5. **优雅的跨平台中文回退栈 + Gate 2 目视复核**：组件默认回退链须包含中文字体族（如 `"Source Han Serif SC", "Songti SC", "STSong"` / `"Source Han Sans SC", "PingFang SC", "Microsoft YaHei"`），并在 Gate 2 审片及 2× 局部放大中肉眼核验目标字体已真实生效、无缺字方块与孤字断行。

## 5. 导演分级路由、五道门禁与缺陷快修闭环

按片长与复杂度自适应执行 [references/quality-gate-checklist.md](./references/quality-gate-checklist.md) 中的分级流程（≤ 30s 轻量快节奏，> 30s 全套审片）：
1. **Gate 0 + 历史高危台账回读**：剧本自主路由（含红色/纪实微课成套模板主动推荐）+ 动工前快速扫读 [experience-distillation.md](./references/experience-distillation.md) 第 4 节高危台账 + 分镜对齐 + **核心帧 `4–6+` 套跨流派样图（单列推荐「微米星尘雕塑 + 纯净细星点」常驻选项，大圆焦外仅作可选对照）用户必选**（可用 `COMPARE_GROUPS` 自动排成多行宫格总览图辅助比选或混搭）；
2. **Gate 1**：运行 `node qa-gate-runner.mjs gate1 --project <dir>` 自动完成 `tsc`、零源码拦截、`Math.random()`、隐私路径、条件化 WebGL2 循环及反向 `smoothstep`、**Font Integrity & OpenType `cmap` 缺字审计**与 **严格 SRT/WebVTT 时间轴守卫**；
3. **Gate 2**：运行 `qa-stills-template.mjs`（可选 `--stamp-hud` 在左上角烧录 `S# MM:SS.d R#` 审片角标）产出关键帧全景（等比例适配防短片越界）+ 2× 局部放大（`crops`）+ **镜头交接对比卡（`--cut-pairs`）** + 运动序列拼图（`STRIPS`）+ 局部高光死白过曝量化 + `onBrowserLog` 报错拦截 + 可选 `--only-range` 绑定尺寸/哈希的可追溯缓存（生成 `qa_stills_report.json`）/ 单持久页面 `--check-order` 帧序污染拦截；必要时用 `node qa-gate-runner.mjs preview <CompId> --scene act-2 --project <dir>` 秒出严格裁剪到清单区间的局部 540p 动态小样，或用 `feedback --at <tc> --note "..."` 记录改稿意见；若发现局部瑕疵，走**缺陷定点快修闭环**；
4. **Gate 3**：有音轨时完成 48kHz 立体声 / 磁盘 WAV 优先 `8×` 过采样真峰值（`dBTP`） / 静默覆盖核查，并用共享立体声联动限幅包络的 `export_audio_stems()` 导出可与 `reconstruct_master_from_stems()` `<= 1e-3` 重混一致的分轨 WAV；
5. **Gate 4**：成片落地后运行 `node qa-gate-runner.mjs gate4 out/<output>.mp4 --project <dir> --expected-frames <N> --report out/gate4_report.json`（**`loudnorm`-first True-Peak (`dBTP`) 主导判定** + 采样峰值兜底，叠加**单分片入缓存前及全片单帧白闪/WebGL 瞬黑扫描（`Frame Glitch Audit`）**，严禁高采样间峰或 `[UNVERIFIED]`/`NaN` 误放行），再跑 `deliverables` 导出 4 轨 SRT（`bilingual`/`primary`/`secondary`/`sdh`）+ `shot_sheet.json/.csv` 与 `export-nle` 导出 `FCPXML v1.9` + `CMX3600 EDL`（挂载音频分轨时默认静音视频内嵌音轨，需要保留时传 `--keep-video-audio`），随后清理临时目录；
6. **Gate 4+（可选 · 双向经验沉淀反哺）**：若本片出现新踩坑根治经验或可跨项目复用的新组件/着色器/配方，按 [references/experience-distillation.md](./references/experience-distillation.md) 在交付末尾简明提案，经用户确认后执行双落盘（先固化进代码/动工必读指南，再同步索引）并用 `verify-plugin.mjs` 全量实测入库（无新发现则跳过）。

## 6. 跨平台 GPU 硬件加速渲染与终验闭环（Gate 4）

按目标平台、画幅与机器内存合理配置码率与并发数（1080p 参考 `12M`，4K 参考 `25M–40M`；Windows 推荐加 `--gl=angle`，macOS/Linux 使用系统默认 GL 即可）：

```powershell
# 推荐：统一通过项目脚本或 qa-gate-runner.mjs render / render-segments 出片
# （自动根据可用内存计算防 OOM 安全并发、复用本机 Chrome/Edge 并带齐 project_choices.json 与 --gl=angle，严禁 --crf）
Set-Location "<PROJECT_DIR>"
npx tsc --noEmit
if ($LASTEXITCODE -eq 0) {
  node scripts/qa-gate-runner.mjs render <CompositionId> --out out/<output>.mp4 --project . --video-bitrate 12M
}
```
- **严禁传 `--crf`**（会令 H.264 硬件编码退回慢速 CPU 软编）；若裸调 `npx remotion render`，`src/Root.tsx` 已通过 `src/data/projectChoices.ts` 自动继承最后一次 `choice apply/rollback` 拍板配置；
- 成片后须用 `ffprobe` 实测分辨率、帧率、精确总帧数与音视频码率，核查零隐私路径残留并清理临时验收目录。
