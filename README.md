# 纯码影业（remotion-cinema-studio）v4.0.0

纯代码 Remotion 程序化视频创作、WebGL2 / Three.js 视听引擎与自动化工程质检插件。

## v4.0.0 开源版

用一份剧本检查节奏，分别调整五种画幅，改稿后只重绘受影响的镜头。可继续使用 `general` 通用模板与 `red-microcourse` 红色微课模板。插件使用根目录的 `plugin.json`。现有的离线审片页与取景页均可使用。

### 开始一部作品

~~~sh
node skills/remotion-cinema-pipeline/scripts/init-project.mjs my-video --template general --duration 30 --fps 24
cd my-video
pnpm install --prefer-offline
pnpm animatic --mode proof
pnpm platforms --stills-only
pnpm render:plan --precise
~~~

开源版提供本地音频导入、分轨混音、字幕和交付检查。课堂工作台、代制作和声音复刻接入不在本版范围内。旧版的可选云端配音工具已停止随开源包分发。已有项目请先看[升级与回滚](skills/remotion-cinema-pipeline/references/production-workflows.md#5-预演升级与回滚)。

- **逐镜转场** 通过 `sceneOverrides` 选择 16 种切换方式（含直接切换）和 18 种光效，可分别设置帧数与光效强度。详见[转场与本地音频](skills/remotion-cinema-pipeline/references/production-workflows.md#4-转场与本地音频)。
- **内容复查** 在 `gate4` 使用 `--content-audit` 记录持续黑场、异常定帧和静音时段。严格模式 `--content-strict` 会阻止未声明的异常通过。

### 时间线与多平台工具

精确到帧的镜头边界保留小数精度。高保真预演分组抽取长镜头表。临时字幕保留不等式，解码单层常见 HTML 实体。CSV 输入拒绝缺列、多列、重复列名与不完整引号。逐镜参数校验统一识别数字字符串。

本版可在取景台设置焦点关键帧，从多平台成片生成同帧审片页，按画幅导回意见。智能出片会核验并直接复用未变的成片。遇到部分画幅失败，可以从原批次补跑，保留成功版本。旧工程请先预演升级并核对模板接线。

给镜头设置相对 `public/` 的 `visual` 图片后，执行 `pnpm focus`，打开生成的本地页面。默认调整共用焦点。要让竖屏单独运镜，选“竖屏”，点“启用关键帧”，分别设置首尾焦点。拖到中间帧调整位置即可加点。检查运镜和双语字幕，导出后在工程中导入。详见[离线取景与调整](skills/remotion-cinema-pipeline/references/production-workflows.md#13-离线取景与调整)。

| 要做的事 | 命令 | 查看结果 |
| --- | --- | --- |
| 生成取景页 | `pnpm focus` | `out/focus/index.html`，无需服务器 |
| 直接采用未锁定的建议 | `pnpm focus --apply --dry-run`，核对后去掉 `--dry-run` | 跳过锁定、过期或难以判断的画面 |
| 恢复竖屏跟随共用焦点 | `pnpm focus --clear act-2 --profile vertical` | 仅清除第二镜的竖屏覆盖 |
| 导入页面的调整 | `pnpm focus --import edits.json` | 同步 Studio 选片，保留回滚历史 |
| 预演剪辑节奏 | `pnpm animatic` | `out/animatic/animatic.mp4` 和逐镜帧范围 |
| 低成本查看实际场景 | `pnpm animatic --mode live --profile vertical --out-dir out/draft` | 竖屏动态样片 |
| 检查真实转场 | `pnpm animatic --mode proof --out-dir out/proof` | 正式质量参数、原帧率视频和切点前后 PNG |
| 确认静音样片并按工程规格出片 | `pnpm animatic --approve out/draft/animatic.json --allow-silent` | `out/confirmed/output.mp4` 与 Gate 4 报告 |
| 预查五种画幅 | `pnpm platforms --stills-only` | `out/platforms/platforms.json` 和各画幅标注帧 |
| 按画幅查看增量计划 | `pnpm platforms --smart --precise --dry-run` | 各画幅的重绘区间和汇总帧数 |
| 多平台增量出片 | `pnpm platforms --smart --precise --allow-silent` | 预期无声的项目可用此命令。各版分别检查排版和交付，查看 `platforms.json` 的耗时与复用量 |
| 生成多画幅审片页 | `pnpm review --batch out/platforms/platforms.json` | 也可在多平台出片时加 `--review`，在交付目录的 `review/index.html` 切换画幅和标记意见 |
| 预检批注 | `node scripts/qa-gate-runner.mjs feedback --batch out/platforms/platforms.json --import-review notes.json --dry-run` | 核对原批次及变更条数，确认后去掉 `--dry-run` |
| 补跑失败画幅 | `pnpm platforms --retry-from out/platforms/platforms.json --allow-silent --dry-run` | 针对原智能出片批次。核对 `retryTargets`，确认后去掉 `--dry-run` |
| 检查增量计划、渲染 | `pnpm render:plan`，核对后执行 `pnpm render:smart` | 逐镜重渲原因、预计耗时及分片缓存 |
| 逐帧更新 | `pnpm render:plan --precise`，核对后执行 `pnpm render:smart --precise` | 重绘区间、打包命中原因和实测耗时 |

使用已有旁白、按平台批量交付或配置自定义镜头依赖时，参见[生产工具指南](skills/remotion-cinema-pipeline/references/production-workflows.md#10-动态分镜与确认出片)。旧工程升级保留创作文件，接入新构图时要核对入口与时间线。

## v3.30.1 更新说明

- **母版与反馈**　审片、批注导入和自动 NLE 导出按实际文件核对渲染记录。修复 Windows 文件名大小写导致的漏查与误判，保留完整场景 ID。导入未登记成片的批注时，使用 `ffprobe` 复核媒体内容和时间戳。
- **审片分享**　加强标题和字幕中的路径、授权信息过滤。疑含凭据或本机路径的历史批注仅留在原工程。分享前仍需检查原视频、截图和手动导出的批注。
- **升级保护**　支持从 v3.29.2 和 v3.30.0 升级，保留 `package.json` 中的自定义扩展。核心引擎缺失或依赖版本声明互斥时先报告冲突，停止写入。
- **渲染诊断**　多个分段或多次重试出现相同报错时，分别记录首次故障和最终失败的实际尝试。分类时过滤文件路径和网址，避免目录名干扰诊断。

## 常用工作流

- **离线审片工作台**　在工程里运行 `pnpm review`，打开输出的 `index.html` 即可逐帧定位、切换镜头、左右或滑动对比、点选画面并导出批注。意见可导回工程，继续按场景回放。
- **字幕与标题防遮挡**　`pnpm qa:layout` 在实际渲染帧上检查文字重叠、裁切、平台预留区、对比度和阅读速度，输出带框 PNG 和调整建议。可用 `--layout-strict` 阻断问题样片。
- **已有工程升级**　从插件目录运行 `node skills/remotion-cinema-pipeline/scripts/upgrade-project.mjs --project ./my-video --dry-run` 查看变更。支持原版对照、三方合并、备份、自检和按 ID 回滚。
- **渲染诊断**　`pnpm render:diagnose` 或 `pnpm render:fast:diagnose` 记录资源采样、首次故障和重试耗时。诊断建议不会自动修改工程参数。

参见[操作示例与检查边界](./skills/remotion-cinema-pipeline/references/production-workflows.md)。升级后请重新渲染母版和质检报告，保证审片批注对应同一版画面。

## 核心能力与工程架构

1. **剧本驱动与低摩擦五阶段创作工作流**
   - 接到需求先回显简短**立项卡**，只追问会改变成片的缺项，并主动询问是否需要配音与独立署名尾屏。
   - **分镜表**用一句话讲清每幕「观众看到什么、感受到什么」，并写明运镜、转场、星尘焦外与视听看点。
   - **定调选样**提供 `4–6+` 套流派差异明显的候选方案与一句话创作理由，支持用户直接说「按推荐做」或 `"B+C"` 按镜头混搭（`project_choices.json` 持久化）。
   - **自然语言与时间码改稿**：通过 `qa-gate-runner.mjs feedback --at <timecode> --note <text>` 自动定位受影响幕段与缓存，配合 `qa-stills-template.mjs --stamp-hud` 的 `S# MM:SS.d R#` HUD 角标实现前后同框对照。
   - **全局默认规范**：[rules/AGENTS.md](./rules/AGENTS.md)。

2. **统一渲染清单与工程质检 CLI**
   - **一体化门禁与导出脚本**（[qa-gate-runner.mjs](./skills/remotion-cinema-pipeline/scripts/qa-gate-runner.mjs)）：
     - `manifest`：单一权威 `resolveRenderManifest()` 贯穿画幅、帧率、总帧数与独立尾屏（如 `8s @ 60fps` 关署名为 `480` 帧 / `lastFrame=479`）。
     - `choice <show|apply|rollback>`：管理 `project_choices.json` 并自动同步 `src/data/projectChoices.ts`（支持 `"B+C"`、全局 `fontPreset` / `fidelity` / `creditText` 严格校验、`--scene` 逐镜跨历史精确回滚与异常字段拒收）。
     - `feedback --at <timecode> --note <text>`：按有效时长校验时间码（独立尾屏标注为 `credit`），保存批注对应的合成、实际预览帧率/区间与资源哈希。用 `feedback --replay <编号>` 默认优先还原当次归档预览片或按原预览帧率重放当时的区间（加 `--live` 回看最新工程与当前选片）。
     - `preview --scene <id|credit>`：按清单裁剪帧范围，默认输出至 `out/.previews/`（保持 `scratch/` 洁净直通 Gate 4），支持 `--dry-run` 与 `credit` 尾屏小样；Windows 下大型 `inputProps` 自动写临时 JSON 文件免命令行截断或引号破坏。显式指定 `--fps` 时，Remotion CLI 4.0.424 及以上会按该帧率与匹配帧数准确渲染。
     - `render [<CompId>]`：正式出片唯一默认入口（`npm run render` / `render:win` 自动走它），强制带齐已保存选片、混搭与署名状态，严禁 `--crf`，并在出片后用 `ffprobe` 强制校验帧数、帧率与时长与清单严格一致。
     - `render-segments`：默认将分段缓存持久化至 `out/.segments_<CompId>`（保持 `scratch/` 零污染通过 Gate 4），支持按镜头并行渲染、内存安全并发封顶（**未显式指定 `--workers`/`--concurrency` 且空闲内存 `< 4.8 GB` 时自动收敛至 `1×≤2` 页**）、空闲端口探测、**单分片入缓存前白闪/骤黑自动拦截（杜绝脏分片污染断点缓存）与 WebGL2/GPU/闪帧故障保留首错摘要的 `4→2→1`/`3→2→1` 阶梯自动降档重试（确定性 `cancelRender` 立即中止）**；`--only-scenes <id1,id2>` 修改局部代码或素材后仅重渲指定幕、精准复用未改动分片，**v3.19 新增跨切点 `<CinemaShot>`/`<CinemaTransitionDirector>` 重叠相邻幕自动连带重渲**（消零切点闪烁残影），支持 `--patch-from <既有成片.mp4>` 单遍切片热修补（默认音轨对齐与混编防花屏归一化）及严格受目录归属保护的 `--clean-cache`。
     - `deliverables`：输出 `subtitles.srt` 及分轨 SRT（`bilingual` / `primary` / `secondary` / `sdh`，支持 `speaker` 与 `soundCue`）与 `shot_sheet.json/.csv`。
     - `export-nle`：导出严格符合 Apple Official DTD 的 `FCPXML v1.9`（`.fcpxml`，含 `<media-rep kind="original-media">`、标准有理数 NTSC/整数帧率与 `audioRole`）与 `CMX3600 EDL`（`.edl`）供达芬奇 / Final Cut Pro / Premiere Pro 无损二次剪辑，并用 `validateNleTimelineRoundTrip()` 做时间线回读校验。
     - `gate1`：静态编译、激活 `fontPreset` 字体 `cmap` 缺字审计（支持 Ext-G 与兼容区）、反向 `smoothstep` 检查与多模块 `timeline.ts` 校验。
     - `gate4`：`ffprobe` + **`loudnorm`-first True-Peak (`dBTP ≤ -1.0`) 门禁、单分片入缓存前及全片单帧白闪/WebGL 瞬黑自动扫描（`Frame Glitch Audit`）、截断短音轨/中段音频缺口/缺失音轨阻断、`scratch/` 洁净检查（含删除空目录）**与相对路径 `--report` JSON 归档；默认在低空闲内存（`< 4.8 GB`）时分段渲染自动收敛至 `1×≤2` 页防 GPU 重启。全套写命令均受项目保护目录（`src/`、`.git/`、`public/`、`scripts/`、`node_modules/` 及根配置）守卫，并按命令白名单拦截未知拼写参数与非法布尔值。
   - **全景、交接、宫格与 2× 审片**（[qa-stills-template.mjs](./skills/remotion-cinema-pipeline/scripts/qa-stills-template.mjs)）：
     - 支持 `--frames` / `--grid-out` 免改代码快捷抓帧拼图、暗底自适应局部过曝预警（`clipWhite > 1.8%`）、`--cut-pairs` / `--transition-mids` 镜头交接与转场中点抽检、`--only-range` 核对画幅/源码/媒体/输入与 PNG 内容的增量缓存（覆盖单图/拼接带/`--cut-pairs` 并输出 `qa_stills_cache.json` 与 `qa_stills_report.json`）、先查死黑过曝再贴 HUD 的精确检测、同持久页面 `--check-order` 帧序污染拦截，以及 `--stamp-hud`（`S# MM:SS.d R#`）。
   - **一键起盘脚手架**（[init-project.mjs](./skills/remotion-cinema-pipeline/scripts/init-project.mjs)）：
     - 离线内置 6 款 SIL OFL 1.1 免费可商用开源中文艺术字体；通过根目录 `plugin.json` 提供插件清单；支持按需传入 `--engines three` / `--with-three`（自动齐备 2D/3D 引擎）一键装配原生轻量 `three` 与 `ThreeCinemaStage.tsx`；自动生成 `pnpm-workspace.yaml`（兼容 `pnpm v10/v11` 全局硬链接秒装）与 `remotion.config.ts`（自动复用本机 Chrome/Edge 的 `chrome-for-testing` 模式）；支持 `--duration >= 1` 动态 `N` 幕模板（0/3/5+ 幕通用）、`__global` 与 `secondaryColor` 混搭覆写、极短镜头 `interpolate()` 防倒置、`cameraPace` / `elementPace` / `durationScale` 与 `subtitleBottomPx`；`--force` 先做类型冲突预检并事务性提交回滚。

3. **按需 Three.js 统一真 3D 混合舞台、真 3D 网格星尘引擎、视频转微米星尘与 3D 视听组件**
   - **Three.js 统一真 3D 舞台与自定义 GLSL 后期引擎（v3.23 新增，按需 `--engines three` / `--with-three` 启用）**：[ThreeCinemaStage.tsx](./skills/webgl2-sdf-particle-sculpture/resources/ThreeCinemaStage.tsx) 零 `@react-three/fiber`/`@remotion/three` 锁版耦合（仅依赖官方 `three` + `@types/three`，保持纯 2D/纯着色器项目零额外体积），与 `CinemaCameraRig` 亚像素（`<0.01px`）透视矩阵严格对齐；支持 `.glb`/`.gltf` 序号锁定 `delayRender` 加载、6 套雕塑 PBR 材质覆写、无状态骨骼动画采样、程序化山洞/碑台、摇曳篝火 `PCFShadowMap` 软阴影、同深度缓冲 3D 火星/星尘遮挡，以及 `'aces-bloom'` / `'stardust-relief'`（青铜鎏金脊线星尘） / `'eastern-ink'`（国风三维水墨留白）三套 HDR+深度纹理后期。
   - **真 3D 网格（`.glb`/`.obj`）雕塑烘焙器（v3.22）**：[bake-mesh-to-stardust.py](./skills/webgl2-sdf-particle-sculpture/scripts/bake-mesh-to-stardust.py) 零重依赖直接解析 `.glb`/`.obj` 真实三角面与法线曲率 + 6 角度转台自检（`--diag-turntable`），实现 **360° 零扭曲 6-DOF 环绕运镜雕塑**（内置 `--sheet4` 视图雕刻仅作用户主动提供多视图时的可选兼容能力，不作为默认推荐方案）。
   - **视频直转 WebGL2 微米星尘着色器引擎**：[VideoStardustCanvas.tsx](./skills/webgl2-sdf-particle-sculpture/resources/VideoStardustCanvas.tsx) 支持 `'video' | 'sequence' | 'image'` 源输入，优先用于实拍/连续动作视频实时转暗底微米星尘浮雕（Sobel 法线立体塑形、3D 光源与脊线微米星尘闪光）。
   - **三维透视景深柔环光点与斜向星河引擎（v3.24 新增）**：[VolumetricBokehCanvas.tsx](./skills/webgl2-sdf-particle-sculpture/resources/VolumetricBokehCanvas.tsx) 提供 WebGL2 三维透视三档粒径（针尖微星 + 柔光中星 + 自动避让中央主体的 50mm `disc + ring` 光学散焦柔环）、斜向星河光束聚集带（`diagonalBand`）与 `museum/archival/embers/cave-fire/wind-cold/sunrise` 6 种叙事氛围模式。
   - **实体核心星尘雕塑引擎**：[StardustSculptureCanvas.tsx](./skills/webgl2-sdf-particle-sculpture/resources/StardustSculptureCanvas.tsx) 提供双 Pass 硬件 Z-Buffer 实体暗芯（`solidCore`）、`hybrid-c1..c4`/`monument-c1` 材质风格（含 `StardustStyleContext`）、夜戏外景定向电影布光与高光软压（`StardustNightRelight`/`NightLookMode`/`NightPalettePreset`/`fineDetail`）、5 种凝形入场文法（`coalesceMode`）、消散永续流动星海（`dissolvePersist` + `persistStarMix` 保护）、高光阈值软膝盖辉光、WebGL2 上下文恢复防白闪闭环、默认纯净细星海（`monument-stardust`）、3D 欧拉世界旋转、等点数层流形变配对，以及 **v3.26.0 新增的 20 万+ 颗四层暖鎏金双带星河生成器 `buildDualGalaxyRibbonBuffer()` 与防 ACES 漂白色板 `WARM_MOLTEN_GOLD_RIBBON_PALETTE`**。
   - **纯代码 3D 多面体抛体点云与重力弹道引擎（v3.26.0 新增）**：[SculptedProjectileCloud.ts](./skills/webgl2-sdf-particle-sculpture/resources/SculptedProjectileCloud.ts) 提供 100% 确定性 360° 风化多面体岩石/碎片微米点云（`buildSculptedProjectileCloud()`）与重力抛物线/三轴角速度翻滚求解器（`evaluateBallisticProjectile()`），供动作留白空镜与撞击音效帧级对齐。
   - **小幅度姿态插值与 3D 抛体物理工具**：[PoseSequenceKinematics.ts](./skills/webgl2-sdf-particle-sculpture/resources/PoseSequenceKinematics.ts) 适用于小幅度意象过渡与独立 3D 抛体物理轨迹（强动作戏优先采用空镜留白 + 纯代码 3D 飞体/尘浪、真 3D 网格或连续视频流，严禁静态底图硬切动作、僵硬木偶或 4 帧硬 morph）。
   - **可选兼容工具（非默认推荐）—— 离线单图封闭双壳点云烘焙脚本**：[bake-stardust-cloud.py](./skills/webgl2-sdf-particle-sculpture/scripts/bake-stardust-cloud.py) 仅当用户主动提供照片/静态图并要求转点云时按需兼容（严限偏航 `≤ ±8°` 防扭曲），默认创作不主动推荐静态底图路线。
   - **纯代码程序化光影粒子与零重影层流风旋变形**：[PointCloudFigurePresets.ts](./skills/webgl2-sdf-particle-sculpture/resources/PointCloudFigurePresets.ts) 提供 5 种纯数学 Smooth-Union SDF 姿态预设、5 档星尘（含零大光斑 `'stardust-only'`）、`applyFigurePerformance()`、`resolvePerformedLanternLightPos()`、`sortPointsSpatiallyForMorph()`、`morphPointCloudBuffers()` 与默认等点数层流分位配对器 `buildPairedMorphBuffers({ pairingMode: 'laminar' })`（彻底消除快速形变水平条带；图片转浮雕工具仅作用户显式供图时的兼容接口）。
   - **防漂白防发淡与跨层景深画布**：[ParticleSculptureCanvas.tsx](./skills/webgl2-sdf-particle-sculpture/resources/ParticleSculptureCanvas.tsx) 内置近景距离能量补偿（`closeupDamp`）+ 保色相高光软滚降（`highlightKnee`）、`auraOpacity`/`windStrength=0` 零掉屑控制、GPU `morphTargetData` + `morphSwirl` 风旋形变、`terrainDepth` 10 步山脊遮挡、`focusDistance`/`aperture` 景深及快门动态模糊；[ShaderCanvas.tsx](./skills/webgl2-shader-cinema/resources/ShaderCanvas.tsx) 内置 WebGL2 恢复后重绘 `gl.finish()` 防白闪闭环；[CinemaShaderPresets.ts](./skills/webgl2-shader-cinema/resources/CinemaShaderPresets.ts) 提供 15 套真 HDR 预设（含航拍万家灯火、水墨云海深谷、破晓日出河谷、敦煌石青泥金漆画、熔金变形光斑、溶洞炉火等）；[TerrainSandboxCanvas.tsx](./skills/webgl2-shader-cinema/resources/TerrainSandboxCanvas.tsx) 支持跨层 `pointLight` 与同源 `focusDistance`/`defocus` 地貌及标牌移焦虚化。
   - **全栈电影运镜引擎体系（3D 6-DOF + 2.5D 视差 + 2D 聚焦 + 光学接缝与多角色字幕）**：[CinemaCameraRig.ts](./skills/webgl2-sdf-particle-sculpture/resources/CinemaCameraRig.ts) 提供 Fritsch–Carlson 单调防过冲 $C^1$ 样条、3 种运镜意图、4 套声明式运镜预设、连续 $C^1$ 注视点绕行、`createBasReliefJibRig()`、7 项安全预检、切点视线/运动方向连续性审计与跨引擎亚像素锁定投影；[KineticMotionKit.tsx](./skills/motion-graphics-and-data-viz/resources/KineticMotionKit.tsx) 提供 2D 边界防黑边推拉 `<FocusCamera2D>` 与多层景深 `<ParallaxStage25D>`；[CinemaTransitions.tsx](./skills/remotion-cinema-pipeline/resources/CinemaTransitions.tsx) 提供 16 种切境（含 `reverse-iris`/`horizon-split`/`shutter-cut`/`ribbon-sweep`）、18 种无 Hook 光学接缝导演 `<CinemaTransitionDirector>` 与 180° 快门动态模糊 `<ShutterMotionBlur>`（默认子帧等权混合，WebGL2 层可选 `mode="css-filter"` 单实例降级）；[CinemaTypography.tsx](./skills/remotion-cinema-pipeline/resources/CinemaTypography.tsx) 默认纯净电影无标签字幕（正片默认去角色徽标，按需可显式启用 `speaker`/`showSpeaker` 或外挂 `SDH` 轨）；[LightDotCreditCard.tsx](./skills/remotion-cinema-pipeline/resources/LightDotCreditCard.tsx) 支持无缝透明叠层承接前序实时 3D 星海（`backdrop="transparent"` + 衬眉/朱印/副标）。
   - **真实数据与地理导入**：[TimelineSync.ts](./skills/remotion-cinema-pipeline/resources/TimelineSync.ts) 提供 `parseCsvDataset()`、`validateDataSeries()`、`parseGeoJsonToSandbox()`、`buildDataDrivenCues()`。

4. **音频母带、分轨重混与经验沉淀**
   - **音画分轨重混、抗抽吸、实录底噪净化与防沙沙声（v3.29.0 强化）**：[audio-mastering-template.py](./skills/cinema-foley-audio-mastering/scripts/audio-mastering-template.py) 使用共享总母线限幅包络的 `export_audio_stems()`（支持单声道与保留中置的 ITU 多声道下混）与 `reconstruct_master_from_stems()`（双字段增益交叉核验）验证分轨重混一致性，内置既有配乐保原曲强化套件（`cinema_hall_reflections()` / `make_sub_impact_thump()` / `enhance_bgm_stem_cinema()` / `tame_spectral_band_windows()`）、**v3.27.0 抗抽吸及实录风声净化套件**（`depump_bgm_short_gaps()` / `audit_bgm_pumping()` / `scan_ambient_anomalies()` / `shape_real_ambient_bed()`）与 **v3.28.0 裸露静默防沙沙声及独奏去嘶声套件**（`audit_hiss_and_rustle()` / `shape_clean_solo_bed()`），并用 `float64` 防溢出 `run_gate3_audit()` 与严格 RIFF/WAV 块头校验直接核查磁盘 WAV 真峰值。
   - **生产交付工具**　[jianying-pack.mjs](./skills/remotion-cinema-pipeline/scripts/jianying-pack.mjs) 核对视频、字幕和分轨。[project-pack.mjs](./skills/remotion-cinema-pipeline/scripts/project-pack.mjs) 检查媒体引用和工程可移植性。[render-variants.mjs](./skills/remotion-cinema-pipeline/scripts/render-variants.mjs) 按版本出片。
   - **回归自检与经验台账**：[verify-plugin.mjs](./skills/remotion-cinema-pipeline/scripts/verify-plugin.mjs) 覆盖全量编译、Chromium WebGL2 与 FFmpeg 陷阱复现；[experience-distillation.md](./skills/remotion-cinema-pipeline/references/experience-distillation.md) 按「根治范围 + 独立实证状态」拆条追踪。

## 环境要求与依赖清单

### 1. 插件已内置（离线自包含）
- **全部自研视听引擎源码**：WebGL2 4-Pass HDR 着色器与预设、微米星尘雕塑/粒子/景深柔环/视频转星尘、按需 Three.js 舞台、6-DOF 运镜、16 种转场、多轨字幕与光点署名等全部 `.ts/.tsx` 组件。
- **零第三方 npm 依赖的工程与质检脚本**：[init-project.mjs](./skills/remotion-cinema-pipeline/scripts/init-project.mjs)、[qa-gate-runner.mjs](./skills/remotion-cinema-pipeline/scripts/qa-gate-runner.mjs)、[qa-stills-template.mjs](./skills/remotion-cinema-pipeline/scripts/qa-stills-template.mjs)、[render-variants.mjs](./skills/remotion-cinema-pipeline/scripts/render-variants.mjs)、[project-pack.mjs](./skills/remotion-cinema-pipeline/scripts/project-pack.mjs)、[jianying-pack.mjs](./skills/remotion-cinema-pipeline/scripts/jianying-pack.mjs) 与 [verify-plugin.mjs](./skills/remotion-cinema-pipeline/scripts/verify-plugin.mjs) 均仅使用 Node.js 原生内置模块。
- **6 款开源中文艺术字体**：内置于 `skills/remotion-cinema-pipeline/resources/fonts/`（SIL OFL 1.1 免费可商用，新建工程时自动拷入 `public/fonts/`）。
- **Python 离线脚本**：[audio-mastering-template.py](./skills/cinema-foley-audio-mastering/scripts/audio-mastering-template.py)、[bake-mesh-to-stardust.py](./skills/webgl2-sdf-particle-sculpture/scripts/bake-mesh-to-stardust.py) 与 [bake-stardust-cloud.py](./skills/webgl2-sdf-particle-sculpture/scripts/bake-stardust-cloud.py)。

### 2. 宿主机基础环境
- **Node.js（使用受支持的 LTS）与 npm/pnpm**：可直接使用已有包管理器。没有 pnpm 时，初始化加 `--pm npm`，或生成工程后在工程目录运行 npm，不需要全局安装 pnpm。
- **`ffmpeg` 与 `ffprobe`**：需预先安装并加入系统 `PATH`，用于分段拼接、单段热修补、音频处理与 Gate 4 真峰值/闪帧质检。
- **Chrome 或 Edge 浏览器**：新建工程与审片脚本默认以 `chrome-for-testing` 模式自动检测并复用本机浏览器，无需重复下载无头浏览器。
- **Python 3**：仅在运行离线音频母带混音或 3D 点云烘焙脚本时需要。
- **一键环境体检**：在新电脑拉取插件后，可先运行下方命令检测宿主机基础软件、浏览器复用与 Python 依赖就绪状态：
  `node skills/remotion-cinema-pipeline/scripts/init-project.mjs --check-env`

### 3. 新建视频工程自动安装的 npm 依赖
以下包**不打包在插件仓库中**，由 [init-project.mjs](./skills/remotion-cinema-pipeline/scripts/init-project.mjs) 写入目标工程 `package.json` 并在工程目录内安装。试玩可省略 `--install`，进新工程后用 `npm install --registry=https://registry.npmjs.org` 或 `pnpm install --registry=https://registry.npmjs.org`。要试自己的可信镜像，只替换这次命令里的 URL。不需要执行全局 `npm config set registry`，也不用改默认镜像：
- **标配依赖**：`remotion`、`@remotion/cli`、`react`、`react-dom`、`@types/react`、`typescript`。
- **按需依赖**：仅当传入 `--engines three` / `--with-three` 启用 [ThreeCinemaStage.tsx](./skills/webgl2-sdf-particle-sculpture/resources/ThreeCinemaStage.tsx) 时额外安装 `three`、`@types/three`。

### 4. Python 第三方库（仅使用 `.py` 脚本时按需安装）
依赖清单已汇总在 [requirements.txt](./requirements.txt)，按使用场景选择安装命令：
- **基础安装（仅音频母带 + `.glb`/`.obj` 真 3D 网格点云烘焙）**：`pip install -r requirements.txt`（仅装 `numpy`）。
- **完整安装（含兼容静态图烘焙 [bake-stardust-cloud.py](./skills/webgl2-sdf-particle-sculpture/scripts/bake-stardust-cloud.py)、`--sheet4` 多视图雕刻与 `--diag-turntable`）**：`pip install -r requirements.txt scipy Pillow`。
  - 说明：[bake-stardust-cloud.py](./skills/webgl2-sdf-particle-sculpture/scripts/bake-stardust-cloud.py) 实际执行图像烘焙或 `--self-test` 时依赖 `scipy` 与 `Pillow`（`--help` 可直接查看）；[audio-mastering-template.py](./skills/cinema-foley-audio-mastering/scripts/audio-mastering-template.py) 缺少 `scipy` 时自动回退纯 NumPy 窗函数 Sinc / `rfft`。

### 5. 能力边界说明
- **全流程本机离线处理**：脚手架初始化、剧本/分镜代码编制、多版本渲染、工程搬家打包、剪映交付素材打包与多道质检门禁均在本机运行；剪映交付包仅整理媒体素材与导入说明（不生成原生草稿），正式二剪需在剪映等软件中完成。
- **本地音频** 可导入有使用许可的现成人声、环境声和拟音。通过字幕时窗调节人声避让，输出 48 kHz 母带和独立分轨，再查验真峰值与音画同步。

## 快速开始

1. **检查宿主机环境**

   `node skills/remotion-cinema-pipeline/scripts/init-project.mjs --check-env`

2. **创建新视频工程**（`--install` 自动安装依赖，按需加 `--engines three` 启用真 3D 舞台）

   `node skills/remotion-cinema-pipeline/scripts/init-project.mjs <target-dir> --template general --aspect 16:9 --install`

3. **运行插件快速检查**（不验证 Chromium 实际渲染，不能作为发布结论）

   `node skills/remotion-cinema-pipeline/scripts/verify-plugin.mjs --mode quick`

### 先交付一个 4 秒小样

用模板做一支 1920 × 1080、30 fps、共 120 帧的无声样片，不需要准备素材。先在**插件根目录**执行：

```sh
node skills/remotion-cinema-pipeline/scripts/init-project.mjs --check-env
node skills/remotion-cinema-pipeline/scripts/init-project.mjs ../cinema-first-render --template general --aspect 16:9 --fps 30 --duration 4 --engines minimal --install
cd ../cinema-first-render
```

接下来的命令都在**新工程目录**运行：

| 步骤 | 命令 | 预期结果 |
| --- | --- | --- |
| 静态检查 | `npm run qa:gate1` | `GATE1_STATIC_PASS=1` |
| 渲染 MP4 | Windows：`npm run render:win`；macOS/Linux：`npm run render` | `out/output.mp4` |
| 检查成片 | `npm run qa:gate4:silent -- --report out/gate4_report.json` | `GATE4_DELIVERY_PASS=1` 与 `out/gate4_report.json` |
| 导出剪辑时间线 | `node scripts/qa-gate-runner.mjs export-nle MainComposition --project . --require-media --master out/output.mp4 --out-dir out/deliverables` | `timeline.fcpxml`、`timeline.edl` 和 `nle_relay_manifest.json`，均在 `out/deliverables/`；成功标记为 `NLE_RELAY_EXPORT_OK=1` |

- 找不到 Remotion 或 `node_modules`：确认当前目录是新工程，执行 `pnpm install`（未安装 pnpm 时用 `npm install`）后再继续。
- 找不到 `ffmpeg` 或 `ffprobe`：安装 FFmpeg，确认两个命令都能在当前终端运行，再重跑失败步骤。
- 只有故意无声的小样才用 `qa:gate4:silent`；要交付带声音的项目，用 `qa:gate4`。渲染失败时先处理报错，不要把已有的旧 MP4 交给导出命令。

### 多版本、可选配音、工程搬家与剪映交付

新工程提供 `npm run render:variants` 批量出片、`npm run pack:project` 工程搬家与 `npm run pack:jianying` 剪映媒体包。用法见[生产工具指南](skills/remotion-cinema-pipeline/references/production-workflows.md)。

### 验证顺序

在**插件根目录**运行。快速检查不是发布结论。

1. 快速检查：`node skills/remotion-cinema-pipeline/scripts/verify-plugin.mjs --mode quick`。检查宿主、文档代码一致性和内置脚本基础自检；未运行的工作流、TypeScript 和 Chromium 会明确标为未验证。
2. 生产工具回归执行 `node skills/remotion-cinema-pipeline/scripts/verify-plugin.mjs --mode workflow`。本机需有 FFmpeg 与 ffprobe。确认 `PUBLIC_DISTRIBUTION_OK=1`、`PUBLIC_CONTENT_AUDIT_OK=1` 和 `WORKFLOW_TOOLS_REGRESSION_STATUS=passed`。
3. 完整发布验证：创建独立的依赖工程，再跑生产工具工作流回归、TypeScript 严格编译、Chromium WebGL2 实际渲染和短样片交付回归。

```sh
node skills/remotion-cinema-pipeline/scripts/init-project.mjs ../remotion-qa-project --template general --engines three --install
node skills/remotion-cinema-pipeline/scripts/verify-plugin.mjs --mode release --type-root ../remotion-qa-project
```

发布验证须退出码为 0，并同时看到 `WORKFLOW_TOOLS_REGRESSION_OK=1`、`RELEASE_MEDIA_REGRESSION_OK=1` 和 `PLUGIN_RELEASE_VERIFICATION_STATUS=passed`。有测试跳过、FFmpeg 缺失、Chromium 未运行或样片画面不符，都不能算通过。

## 开源协议

- 本项目源代码、技能文档与自动化脚本采用 [MIT License](./LICENSE) 开源发布。
- 内置的 6 款开源中文艺术字体仍分别遵循各自原始版权与 [SIL Open Font License 1.1](./skills/remotion-cinema-pipeline/resources/fonts/FONT_LICENSES.md)。
