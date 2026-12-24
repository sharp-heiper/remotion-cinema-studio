# 纯码影业 · 成片复盘与经验沉淀反哺规范（v3.29.1）

本规范用于让插件随每一部新片的真实创作持续自我进化：把高价值的**新踩坑根治方案**与**可跨题材复用的新视觉/音频/质检能力**，以**分类验证、精确标态、双向打通、脱敏去重**的方式稳定反哺回插件资产库，同时杜绝规则膨胀、含糊“已解决”误判与具体影片内容污染。

> **与 `/learn` 的分工**：跨领域的个人沟通/操作习惯通过 `/learn` 写入全局用户规则；属于 Remotion 视频制片、WebGL2 着色器、粒子雕塑、字体排印、音频母带与质检脚本的工程经验与可复用代码，统一沉淀回本插件。

---

## 1. 触发时机、前置回读与高信号筛选（严防「只写不读死档」）

1. **动工前强制扫读（读端闭环）**：每次新建视频动工写代码前，须先按第 4 节高危台账快速核对哪些经验**已通过独立自动回归（可直接信任复用）**、哪些仅在局部环境或基准测例通过（使用前须先复测边界）；
2. **Gate 4 后按需沉淀（写端闭环）**：仅在 **Gate 4 成片终验交付完成**（或攻克某个复杂渲染/视觉/音频阻塞故障后），AI 静默回顾本次创作过程。**仅当至少命中以下 4 类高信号资产之一时**，才在交付汇报末尾用 `2–3` 条简明列出沉淀提案并询问用户是否入库；若本次未遇到新坑、也未产出可复用新模块，则直接跳过：

1. **新踩坑与根治配方**：如 Windows ANGLE / macOS Metal 驱动陷阱、中文字体加载/字重/缺字陷阱、Remotion 并发或单页跳帧竞态、硬件编码异常、或 Gate 2 `2×` 局部放大暴露出的新型视觉瑕疵；
2. **可跨项目复用的新代码资产**：如本片磨出的高质感 GLSL 着色器预设、跨层深度合成/表演动作/2.5D 视差/数据导入/NLE 接力/音频处理函数；
3. **可固化的自动化质检规则**：能转成 `qa-gate-runner.mjs` / `qa-stills-template.mjs` / `audio-mastering-template.py` 确定性断言的新守卫；
4. **高杠杆导演与沟通规律**：对多流派样片、光点写意↔拟真梯度、字体搭配、安全区构图或声画节奏具有跨题材普适价值的实战基准。

---

## 2. 分类落盘与差异化验证机制（严禁技术门禁与创作口味混为一谈）

> **双落盘 + 分治验证原则**：
> - **A. 技术故障与硬门禁经验**：必须优先固化为脚本/组件自动化防线，台账严格记录 **`触发条件 → 根因 → 修复入口 → 复现样例与独立验证命令 → 当前状态`**（明确区分「脚本全量自验通过」与「该条独立复现通过」；多子项同一条目拆开各自标态，绝不笼统写“已固化解决”）。
> - **B. 创作与视听导演经验**：禁止机械写成单一静态规则，而是保留 **`适用情境 → 推荐参数区间 → 同帧/实听对照方法 → 剧本弹性边界`**，供后续项目主动借鉴并按剧本灵活调整。
> - **容量上限**：第 4 节活台账总数严控 **`≤ 20` 行**（当前共 `20 / 20` 行）。

| 沉淀内容类型 | 目标落盘位置 | 写作与验证要求 |
| :--- | :--- | :--- |
| 通用流程、对话协作、排印、渲染与门禁经验 | [quality-gate-checklist.md](./quality-gate-checklist.md) 或 [remotion-cinema-pipeline/SKILL.md](../SKILL.md) + 更新第 4 节索引 | 写明五要素与独立复现命令或同帧对照方式 |
| 3D 粒子雕塑、底稿浮雕、星尘焦外、6-DOF 运镜踩坑 | [webgl2-sdf-particle-sculpture/references/pitfalls-and-recipes.md](../../webgl2-sdf-particle-sculpture/references/pitfalls-and-recipes.md) | 附可复用数学/GLSL 配方或参数区间 |
| WebGL2 着色器、光线步进、3D 沙盘、HDR 光比踩坑 | [webgl2-shader-cinema/references/raymarch-and-lighting-recipes.md](../../webgl2-shader-cinema/references/raymarch-and-lighting-recipes.md) | 附防超时/防漂白/跨层深度配方 |
| 音频母带、分轨重混、SRT 避让、节拍提取与响度经验 | [cinema-foley-audio-mastering/references/mixing-cookbook.md](../../cinema-foley-audio-mastering/references/mixing-cookbook.md) | 附 dBFS/dBTP/LUFS 参数与分轨一致性要求 |
| 可复用组件、着色器预设、工具函数与脚本升级 | 对应技能 `resources/*.ts(x)` 或 `scripts/*`（**若新增独立文件须同步登记 [init-project.mjs](../scripts/init-project.mjs) 与 [README.md](../../../README.md)**） | 零相对跨包导入、零未使用变量、全 Barrel 零重名、100% 确定性（零 `Math.random()`） |
| 极少数跨题材顶层原则调整 | [rules/AGENTS.md](../../../rules/AGENTS.md) | **严守 5 条精简上限**，只合并提炼，不机械追加新条 |

---

## 3. 四步硬核入库红线与宿主行为确认规范

1. **精确定位 + 先提案获批再改插件**：先取当前会话 `<skills>` 提供的 `remotion-cinema-pipeline/SKILL.md` **所在目录**（`path.dirname(skillMdPath)`，注意切勿对文件路径本身直接向上两级而误停在 `skills/` 目录），再从该目录**向上两级**解析得到 `<PLUGIN_ROOT>`，并**强制校验 `<PLUGIN_ROOT>/plugin.json` 或 `<PLUGIN_ROOT>/.zcode-plugin/plugin.json` 存在且 `"name": "remotion-cinema-studio"`**；必须先列出拟改动文件路径与摘要，经用户明确同意后再落盘；
2. **彻底脱敏 + 同步升版本号**：严禁写入本机用户主目录绝对路径、个人隐私信息或具体影片人物/地名/机构/台词（一律参数化）；改动后递增根目录 `plugin.json` 的 `version`，若存在 `.zcode-plugin/plugin.json` 则同步更新（`patch` / `minor`）；
3. **先通读再比对去重（≤ 20 条上限）**：落盘前先通读目标文件，存在重复即合并精简，存在冲突须同步调和；
4. **全量+单条自验 + 安全本地提交 + 清单索引与行为双重热重载确认**：
   - 运行内置全量自验脚本（含联合 Barrel + 逐文件严格 TS 编译 + Chromium WebGL2 同页顺序/遮挡 + 真实超峰 MP4 + manifest/choice/NLE 实测）：
     ```bash
     node "<PLUGIN_ROOT>/skills/remotion-cinema-pipeline/scripts/verify-plugin.mjs" --type-root "<VIDEO_PROJECT_DIR>" --require-full
     ```
   - 若 `<PLUGIN_ROOT>` 下存在 `.git` 目录，**仅执行本地 `git commit`** 并在确认后再决定是否 `git push`（严禁擅自 `git init` 或 `git push`）；
   - 带 `$env:ANTIGRAVITY_CSRF_TOKEN` 向语言服务器查询热重载清单（**强制只投影摘要字段，严禁未过滤打印全文撑爆上下文**）：
     ```powershell
     $addr = if ($env:ANTIGRAVITY_LS_ADDRESS) { $env:ANTIGRAVITY_LS_ADDRESS } else { 'localhost:5387' }
     $r = Invoke-RestMethod -Method Post -Uri "http://$addr/exa.language_server_pb.LanguageServerService/GetAllPlugins" `
       -Headers @{ 'Content-Type'='application/json'; 'x-codeium-csrf-token'=$env:ANTIGRAVITY_CSRF_TOKEN } -Body '{}'
     $r.plugins | Where-Object { $_.name -eq 'remotion-cinema-studio' } |
       ForEach-Object { [PSCustomObject]@{ name=$_.name; version=$_.version; disabled=[bool]$_.disabled; skills=@($_.skills).Count; rules=@($_.rules).Count } }
     ```
   - **区分“清单重索引”与“新行为生效”**：`GetAllPlugins` 仅证明宿主已读入新版本号及技能/规则数量；若本次新增了关键规则、脚本参数或对话流程，**须再用一条最小真实任务/自测命令确认新规则或新入口在新会话/当前宿主中按预期表现**。

---

## 4. 活台账总览（共 20 / 20 行 · 技术故障与创作基准分表记录）

### 4.1 技术故障与硬门禁台账（16 行 · 均附触发条件、修复入口、复现样例与独立状态）

| 编号 | 领域 | 触发条件与根因 | 修复入口 | 复现样例与独立验证命令 | 当前状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **L04** | **离线字体、排印与字幕默认纯净态** | 外链 CDN 断网、未等 `document.fonts.ready` 首帧闪回默认宋体、伪粗体粘连、`getImageData` 回读警告、无缝衔接前序星海缺透明尾屏，或主画面硬加彩色 `[角色]` 标签破坏电影沉浸感 | [init-project.mjs](../scripts/init-project.mjs) (`FontLoader`) + [CinemaTypography.tsx](../resources/CinemaTypography.tsx) (`fontSynthesis: 'none'`；正片主字幕默认 `showSpeaker=false` 去标签，仅显式需求或 SDH 轨开启 `speaker`) + [EditorialOverlays.tsx](../../motion-graphics-and-data-viz/resources/EditorialOverlays.tsx) + [LightDotCreditCard.tsx](../resources/LightDotCreditCard.tsx) (`backdrop="transparent"` + 衬眉/朱印/副标 + `willReadFrequently`) + `qa-gate-runner.mjs` (`Font Integrity & cmap`) | 离线 6 款 SIL OFL 1.1 字体自动拷入；`verify-plugin.mjs` 校验 TTF/OTF 幻数；`qa-gate-runner.mjs --self-test` 注入 Ext-B 缺字 `U+20000` 验证拦截并核对 `subtitles.sdh.srt` `[说话人]` 导出 | **全项通过（自动回归覆盖）** |
| **L05** | **Windows ANGLE** | GLSL 光线步进循环次数 `≥ 20` 在 Windows D3D11 编译展开超时崩溃，或常量 `smoothstep(a, b, x)` 当 `a >= b` 静默退化 | `qa-gate-runner.mjs` (`WebGL2 ANGLE & GLSL Guard`) + [CinemaShaderPresets.ts](../../webgl2-shader-cinema/resources/CinemaShaderPresets.ts)（15 套通过循环与斜率审计） + [TerrainSandboxCanvas.tsx](../../webgl2-shader-cinema/resources/TerrainSandboxCanvas.tsx) | `qa-gate-runner.mjs gate1 --strict-angle`；`--self-test` 注入 `smoothstep(1.0, 0.0, u)` 验证拦截；`verify-plugin.mjs` 在 Chromium ANGLE 下全量编连 15 套 Shader | **全项通过（自动回归 + ANGLE 实测）** |
| **L06** | **硬件编码、内存并发、降档重试与真局部重做热修补** | H.264 误传 `--crf` 退回软编；`bit_rate=N/A` 放行；Windows 空闲内存骤降或 `<4.8GB` 误推高并发（如 `2×3`）致 GPU 崩溃；React 深栈挤掉首行错误致 `isOomOrConnResetError` 漏判且 `2` 无法降至 `1`；改单幕哈希漂移、`scratch/` 空目录拒收、`concat -r` 多帧 | [init-project.mjs](../scripts/init-project.mjs) + `qa-gate-runner.mjs` (`resolveParallelSegmentOptions` `<4.8GB` 锁 `1×≤2` 页 / `createRemotionLogCollector` 保留首部错误摘要 / `isOomOrConnResetError` 涵括 WebGL2·GPU·闪帧 / `4→2→1`·`3→2→1` 降档重试 / `out/.segments_*` + `--patch-from` + 删除空 `scratch/` 目录) | `qa-gate-runner.mjs --self-test`（`SURGICAL_PATCH_E2E_OK=1` + `freeBytes=4.4GB/3.1GB` 锁 `workers=1,concurrency<=2` + 28 行 `commitPassiveMountOnFiber` 栈保留首错 + WebGL2 重分类）+ `verify-plugin.mjs`（`SURGICAL_PARTIAL_RERENDER_OK=1`） | **全项通过（Chromium + 真实 FFmpeg 实测）** |
| **L07** | **WebGL 上下文回收与恢复竞态防白闪** | 常驻 WebGL2 耗尽 16 上下文上限黑屏；`shadow.map` 未释放；`webglcontextrestored` 先调 `continueRender()` 再重绘触发截帧空白 `#FFFFFF` 白闪/瞬黑；扁椭圆渐变切线 | [CinemaTransitions.tsx](../resources/CinemaTransitions.tsx) + [StardustSculptureCanvas.tsx](../../webgl2-sdf-particle-sculpture/resources/StardustSculptureCanvas.tsx) + [ShaderCanvas.tsx](../../webgl2-shader-cinema/resources/ShaderCanvas.tsx) (`pendingRestoreHandleRef` + `gl.finish()` 后放行) + [ThreeCinemaStage.tsx](../../webgl2-sdf-particle-sculpture/resources/ThreeCinemaStage.tsx) + [pitfalls-and-recipes.md](../../webgl2-sdf-particle-sculpture/references/pitfalls-and-recipes.md) | 活跃窗外返回 `null` 销毁 FBO/阴影/`loseContext()`；`webglcontextrestored` 须完成重建、重绘并 `gl.finish()` 后再释放 `delayRender`；经 `14,520` 帧真片回归验证白闪清零 | **源码机制固化 + 真片 0 闪帧实测通过** |
| **L08** | **尾屏时长豁免与统一清单边界** | 尾屏署名挤在正片下方破构图、关闭署名多算 `3.5s`、`npm run render` 未继承 `project_choices.json`，或 `00:09` 署名反馈错归 `act-4`、`03:00` 越界被静默截断、`durationScale` 后切点仍读旧值 | [init-project.mjs](../scripts/init-project.mjs) (`projectChoices.ts` + `qa:gate4 --from-manifest`) + [TimelineSync.ts](../resources/TimelineSync.ts) + `qa-gate-runner.mjs` (`render` / `manifest` / `feedback`) + `qa-stills-template.mjs` | `qa-gate-runner.mjs --self-test` + `qa-stills-template.mjs --self-test` + `verify-plugin.mjs`：验证 `DEFAULT_RENDER_SYNC_OK=1`（Chromium 裸选无 `inputProps` 实得 `345f/E/showCredit=true/brush-monument/sculptural`）与 `TIMECODE_AND_SCALED_CUTS_OK=1`（`00:09->credit`、`03:00` 拒收、`act-1` 拉倍切点同步 `4.48s`） | **全链路通过（编译 + Chromium + CLI 实测）** |
| **L09** | **异步绘帧竞态** | 异步加载 `.bin` 点云、`.glb` 模型、视频帧序列或 `2.5D` 多层图时，`continueRender()` 抢在 WebGL2 画布完成首帧绘制前释放导致首帧空图，或缺素材时挂死超时 | [StardustSculptureCanvas.tsx](../../webgl2-sdf-particle-sculpture/resources/StardustSculptureCanvas.tsx) + [VideoStardustCanvas.tsx](../../webgl2-sdf-particle-sculpture/resources/VideoStardustCanvas.tsx) + [ThreeCinemaStage.tsx](../../webgl2-sdf-particle-sculpture/resources/ThreeCinemaStage.tsx) + [ParticleSculptureCanvas.tsx](../../webgl2-sdf-particle-sculpture/resources/ParticleSculptureCanvas.tsx) + [KineticMotionKit.tsx](../../motion-graphics-and-data-viz/resources/KineticMotionKit.tsx) | 帧序号锁定 `delayRender` 至 WebGL2 绘制 Effect 真正跑完后才释放；`verify-plugin.mjs` 实测 `.glb` 冷启动首帧与缺失序列/视频错误快放不挂死 | **全项通过（Chromium 冷启动 + 缺素材回归）** |
| **L10** | **切境、Z-Buffer 实体核心星尘、夜戏布光与纯代码 3D 飞体** | 遮罩前镜黑闪；底座雾化硬切/永续星海误伤；暗部肢体断腿；低模折面或负缩放法线翻转；单薄星云缺实芯或星河丝带在 ACES 下漂白/偏绿/露尖头；暗夜外景雕塑过亮缺定向光或大动作硬 morph | [CinemaTransitions.tsx](../resources/CinemaTransitions.tsx)（16 切镜 + 18 无 Hook 光学接缝） + [StardustSculptureCanvas.tsx](../../webgl2-sdf-particle-sculpture/resources/StardustSculptureCanvas.tsx) (`hybrid-c1`/`monument-c1` + `StardustNightRelight`/`NightLookMode` + `buildDualGalaxyRibbonBuffer` + `WARM_MOLTEN_GOLD_RIBBON_PALETTE` + `dissolvePersist` 保护) + [SculptedProjectileCloud.ts](../../webgl2-sdf-particle-sculpture/resources/SculptedProjectileCloud.ts) + [ThreeCinemaStage.tsx](../../webgl2-sdf-particle-sculpture/resources/ThreeCinemaStage.tsx) + [bake-stardust-cloud.py](../../webgl2-sdf-particle-sculpture/scripts/bake-stardust-cloud.py) + [bake-mesh-to-stardust.py](../../webgl2-sdf-particle-sculpture/scripts/bake-mesh-to-stardust.py) | `bake-stardust-cloud.py --self-test` + `bake-mesh-to-stardust.py --self-test` + `verify-plugin.mjs`（全部 28+ WebGL2 Shader 编连 + `ThreeCinemaStage` 双后期 + `V326_DISTILLATION_INVARIANTS_OK=1` 双带星河/夜戏接口/3D 抛体回归） | **全项通过（Python + Chromium WebGL2 实测）** |
| **L12** | **同源机位、脚底接地与浮雕防畸变** | 引擎视角差、正俯拍翻转、`minTargetDistance` 穿心跳变；2.5D 底稿浮雕大偏航/滚转拉扁变形；场景缺公开投影工具致人物脚底悬空 | [CinemaCameraRig.ts](../../webgl2-sdf-particle-sculpture/resources/CinemaCameraRig.ts)（`computeCameraBasis` / `enforceContinuousMinTargetDistance` / `projectRigPointToScreen` / `createBasReliefJibRig` / `preflightCameraConstraints` `basReliefMaxAngleDeg`）+ [TerrainSandboxCanvas.tsx](../../webgl2-shader-cinema/resources/TerrainSandboxCanvas.tsx) | `verify-plugin.mjs` 实测近俯拍 `upDot>0.99`、穿心连续绕避、横竖屏 `<1e-2 px` 投影一致、`createBasReliefJibRig()` 零畸变通过及 25° 偏航触发 `bas-relief-skew` 拦截 | **全项通过（自动回归覆盖）** |
| **L13-a** | **Gate 1 静态拦截与 GLB/资源隐私扫描** | `--src` 写错扫描 0 文件仍通过；SRT 负起点、`mm/ss>=60`、缺 `-->` 非空块、同块多 `-->`、相邻重叠或缺失字库字符漏检；`public/` JSON/OBJ 及 `.glb` JSON 块中的隐私路径、密钥或缺失外部贴图 URI 绕过打包与静态审查 | `qa-gate-runner.mjs` (`runGate1`) + [project-pack.mjs](../scripts/project-pack.mjs) (`inspectGlbMetadata`) | `qa-gate-runner.mjs --self-test` + `verify-plugin.mjs --mode workflow` 注入空目录、重叠/缺 `-->` SRT、缺字及 `public/` JSON/OBJ/GLB 隐私/密钥/缺失 URI 验证全部阻断 | **全项通过（自动回归）** |
| **L13-b** | **Gate 3 双源一致性、WAV 严格解析与防溢出** | WAV 采样峰低但 8× 真峰值超标；同传超峰 `wav_path` 与低电平内存数组绕过；`byteRate` 错配、重复 `fmt `/`data` 块或 RIFF 内截断块头漏检；`int16`/`float32` 平方溢出崩毁 JSON 留旧报告；6ch 下混丢中置或空事件列表放行 `NaN`/`bool` 超参数 | [audio-mastering-template.py](../../cinema-foley-audio-mastering/scripts/audio-mastering-template.py) (`inspect_wav_file` / `export_audio_stems` / `run_gate3_audit`) + `jianying-pack.mjs` + `qa-gate-runner.mjs` + `cinema-voice.mjs` | `audio-mastering-template.py --self-test` + `verify-plugin.mjs --mode workflow`：验证 `GATE3_SPLIT_BRAIN_BLOCKED=1`、`AUDIO_V3281_EDGE_GUARDS_PASS=1`（含 `int16(30000)`/`float32(1e20)` 覆写失败报告、5.1 中置保留、WAV 块头拦截且兼容尾部 ID3v1） | **全项通过（独立实测）** |
| **L13-c** | **Gate 4 真峰值、逐包音画完整性与闪帧拦截** | `volumedetect` 误放行真峰值超标；中段音频缺口/错帧率分段/短外挂 WAV/59 帧缺帧母片漏检；`preview` 13 字节伪文件报成功；高并发混入白闪/骤黑污染缓存；自定义 `signalstats` 漏读 `stderr` 致 0 帧误通过 | `qa-gate-runner.mjs` (`analyzeGate4Probe` / `assertSegmentPreCacheClean` / `runRenderMaster` / `render-segments` / `runPreview`) + [jianying-pack.mjs](../scripts/jianying-pack.mjs) (`inspectVideo` / `readNleManifest`) | `qa-gate-runner.mjs --self-test` + `verify-plugin.mjs --mode release`：实测 `GATE4_WHITE_FLASH_BLOCKED=1`、`PRECACHE_SEGMENT_FLASH_BLOCKED=1`、`GATE4_TRUE_PEAK_TRAP_BLOCKED=1`、1s 中段缺音/短外挂 WAV/60fps 错段/59f 缺帧/垃圾预览全阻断 | **全项通过（模拟 + 真实 MP4 双实测）** |
| **L13-d** | **WebGL2 Uniform/清屏** | `ShaderCanvas` 帧 1 省略 Uniform 沿用帧 0 值；`ParticleSculptureCanvas` `count=0` 未清屏 | [ShaderCanvas.tsx](../../webgl2-shader-cinema/resources/ShaderCanvas.tsx) + [ParticleSculptureCanvas.tsx](../../webgl2-sdf-particle-sculpture/resources/ParticleSculptureCanvas.tsx) | `verify-plugin.mjs` 在 Chromium 对 `OrderShader` (`0->1`) 与 `OrderParticle` (`0->1`) 验证帧 1 纯黑 `[0,0,0]` 且与冷启动完全一致 | **全项通过（Chromium 实测）** |
| **L13-e** | **同页持久上下文帧序** | 旧版 `--check-order` 调用两次 `renderStill` 会重开新 Tab 且 `renderFrames` 自动升序排列，无法检出同页持久上下文/全局变量/WebGL 残留污染 | `qa-stills-template.mjs` (`renderFramesInSinglePersistentPage` + `--check-order`) | `verify-plugin.mjs` 在 Chromium 注册 `DirtyStatefulComp`（第 7 帧写入同页持久状态致第 8 帧变色），实测 `qa-stills-template.mjs --check-order 7,8` 阻断退出（`INTRA_PAGE_POLLUTION_CAUGHT=1`），合规合成 `0->1` 与 `1->0` 均通过 | **全项通过（真实 Chromium 单页实测）** |
| **L14-b** | **增量缓存、PNG 完整性、快捷抓帧与暗底过曝审片** | `--only-range` 切竖屏/切 GL 后端/改输入参数误复用旧图；`MOTION_CHECKS` 读旧盘文件或 `diff<0` 误通过；显式 `--cut-pairs` 越界仅告警；坏 PNG 缺 `IEND`/零 CRC/`ftype>4` 漏检；暗底过曝阈值过宽或写路径误覆写 `src/` | `qa-stills-template.mjs`（`evaluateStillCacheDecision` / `decodePngRgb` / `evaluateMotionCheckItem` / `resolveCutPairFramesOrThrow` / `assertSafeStillsOutputPath` / `QA_KNOWN_FLAGS`） | `qa-stills-template.mjs --self-test` + `verify-plugin.mjs`：验证 `PORTRAIT_CACHE_INVALIDATION_OK=1`、坏 PNG/旧盘 `MOTION_CHECKS`/越界切点/保护目录/未知拼写参数与 `--self-test flase` 全拦截 | **全项通过（Chromium + CLI 实测）** |
| **L14-c** | **分轨重混母带一致性** | 各分轨与总轨各自独立跑非线性限幅，致两路同相 `0.785` 分轨直加峰值 `1.57` 与母带 `0.88` 严重偏差 | [audio-mastering-template.py](../../cinema-foley-audio-mastering/scripts/audio-mastering-template.py) (`compute_master_limiter_gain` / `export_audio_stems` / `reconstruct_master_from_stems`) | `audio-mastering-template.py --self-test`：两路同相 `0.785` 导出磁盘 WAV 后累加比对 `master_mix.wav`，实测最大绝对差 `< 1e-4`（门禁判定阈值 `<= 1e-3`，`STEMS_REMIX_PARITY_OK=1`） | **全项通过（WAV 回读实测）** |
| **L14-d** | **全幕调速、选片严格校验、NLE 往返与 CLI 安全守卫** | 首次 `feedback` 误存候选 `props`；数字色值/未知拼写参数/保护目录写覆写/输入输出同路径覆写未拦截；`export-nle` 放行空 `{"stems":{}}` 或增益冲突；FCPXML/EDL 合并双空格、`&amp;lt;` 双重反转义或 `file://` 往返不对称 | [TimelineSync.ts](../resources/TimelineSync.ts) + [init-project.mjs](../scripts/init-project.mjs) + `qa-gate-runner.mjs` (`ALLOWED_FLAGS_BY_CMD` / `assertSafeProjectOutputPath` / `validateNleTimelineRoundTrip`) + [bake-mesh-to-stardust.py](../../webgl2-sdf-particle-sculpture/scripts/bake-mesh-to-stardust.py) | `qa-gate-runner.mjs --self-test` + `verify-plugin.mjs --mode release`：`TIMELINE_SYNC_NLE_ROUNDTRIP_OK=1`、`WORKFLOW_TOOLS_REGRESSION_OK=1`、`ISO_TSC_PASSED=20/20`、`PLUGIN_RELEASE_VERIFICATION_STATUS=passed` | **全项通过（TS 编译 + CLI + Chromium 实测）** |

### 4.2 创作与视听导演经验台账（4 行 · 保留情境基准与剧本弹性）

| 编号 | 领域 | 适用情境 | 推荐参数与入口 | 同帧 / 实听对照方式 | 剧本弹性边界 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **L01** | **Gate 0 多流派比选、Props 架构与对话定调** | 新建视频定调、单幕流派/凝形混搭或战术推演叠加 | `4–6+` 套跨流派样片 + 创作理由（`COMPARE_GROUPS` 多行宫格）+ `MainCompositionProps` 外露枚举热切 + 3D 地形等高线/箭头/浮牌叠加 + `TYPOGRAPHY_PAIRING_PRESETS` + `choice` | 同帧出图 + 角落 HUD 标出 `S# MM:SS.d R#`；观众在意动势或声响差异时，再用 `preview --scene` 出同段 `4–6s` 并排试映 | 样片数不死守 3 套；字体/配色/节奏全部可由用户自然语言（如 `"B+C"` 或“更克制”）按镜微调 |
| **L02** | **纯代码/真 3D 优先、禁止默认推底图与动作留白边界** | 多主体遮挡光影舞台、360° 立体雕塑环绕运镜、强动作戏叙事、写意光流或实拍素材接入 | **禁止默认主动推荐静态单图或 4 视图底图烘点云/拼演动作**：多主体遮挡与实时软阴影场景按需启用 `--engines three` / `ThreeCinemaStage.tsx`（`.glb` PBR + `PCFShadowMap` + 鎏金星尘浮雕/三维水墨后期）；高密星尘丰碑优先真 3D 网格（`.glb`/`.obj` → `bake-mesh-to-stardust.py --mesh` + `--diag-turntable`）或纯代码 WebGL2 几何/3D 星河丝带；**大幅度人物动作严禁静态底图硬切、僵硬木偶或 4 帧点云硬 morph**，优先采用**空镜留白 + 纯代码独立 3D 飞体/尘浪 + 6-DOF 运镜**、`.glb` 无状态骨骼采样，或连续动作视频走 `VideoStardustCanvas` | 涉及 3D 网格用 `--diag-turntable` 核查 6 角度零扭曲/零缺口；动作镜头导出 `1080p` 音画预览核对力学方向、轨迹重力与剪辑逻辑，禁止仅凭缩略图放行 | 仅在用户主动提供照片/档案图或明确要求使用静态底图时才按需兼容 `<ParallaxStage25D>` 或 `bake-stardust-cloud.py`（严守 `≤ ±8°` 偏航与零 `wisp` 糊边） |
| **L03** | **纯净细星尘、极简空镜减法原则、双带暖鎏金星河与无标签字幕** | 深底雕塑、无缝星海尾屏、水墨/极简空镜、诗卷星河丝带与中文电影字幕 | **深底雕塑默认纯净微米细星点（`monument-stardust`/`stardust-only`）**；**正片主字幕默认去 `[角色名]` 标签**（`showSpeaker=false`）；极简意境空镜**先守原版基线慎做加法，优先给 A/B 减法对比**；星河丝带用 `buildDualGalaxyRibbonBuffer()` + `WARM_MOLTEN_GOLD_RIBBON_PALETTE` 防 ACES 漂白并端点越界外扩；光点署名用楷/宋 + `LightDotCreditCard(backdrop="transparent", underglowOpacity=0.055)` | 同帧对照纯净细星尘、原版 vs 减法空镜、双带星河防漂白与楷体光点尾屏（`preview --scene credit`），核查文字留白净空与转场中点 | 亮底或高密数据表切 `'clean'`；仅在用户明确偏爱大光圈虚化、狂草书法、繁复前景细节或显式指定分角色徽标时启用对应样式 |
| **L11** | **实录拟音、保原曲强化、去抽吸、静默防沙沙声与成片实听** | 写实物理拟音、既有配乐升级、句间“一下大一下小”抽吸、静默空镜假风/林风沙沙声及低音独奏去嘶 | 写实物理声优先单轨户外实录配 `apply_impact_ducking()`（`-10~-14 dB`）+ `cuesToVoiceWindows()`；防抽吸用 `apply_voice_ducking(merge_gap_sec=2.8)`、`audit_bgm_pumping()` + `depump_bgm_short_gaps()`；裸露肃穆留白严禁窄带哨风、稳态低频机舱噪及 `800–3800 Hz` 户外林风摩擦沙沙声，优先纯静默（`< -70 dBFS`）或 `shape_clean_solo_bed(hp_hz=48, lp_hz=2100, lp_order=4)` 纯低音独奏（`2k–6k Hz < -58 dBFS`），确需户外微风须压暗至 `LPF 1.4–1.8 kHz / -46~-50 dBFS` 并过 `audit_hiss_and_rustle()`；保原曲强化用相位分离 + `enhance_bgm_stem_cinema` / `make_sub_impact_thump` / `tame_spectral_band_windows`（[audio-mastering-template.py](../../cinema-foley-audio-mastering/scripts/audio-mastering-template.py)） | **全时长 + 成品 MP4 AAC 回抽片段逐秒多模态实听** + `audio-mastering-template.py --self-test`（`AUDIO_DEPUMP_AND_AMBIENT_PASS=1` + `AUDIO_HISS_AND_SOLO_CLEAN_PASS=1` 独立回归）：拦截前导报号、AI 偷塞人声/鼓点、静默沙沙声与弓毛嘶声，干底人声仅实耳确有必要才微门限防剪气口 | 支持自有商用音频或合成音效；强化尺度与配乐密度依旁白留白自由调整 |
