# 纯码影业 · 五道质检门禁、导演分级路由与快修闭环（v4.0.0）

> **铁律**：全量渲染启动前，**必须依次通过 Gate 0 → Gate 1 → Gate 2 → Gate 3（有音轨时）**；成片落地后必须完成 **Gate 4** 才允许交付，且全程预览、分镜导出与验收均以 `qa-gate-runner.mjs manifest` 唯一清单为事实源。具体核查深度由 AI 按下方**导演分级路由**弹性适配片长与题材，杜绝“轻量片拖沓”或“大制作漏检”。

---

## 低摩擦对话协作路由（五阶段零术语打扰）

| 阶段 | 对话策略 | 对应 CLI / 工件 |
| :--- | :--- | :--- |
| **立项** | 先回显已知信息（用途/受众/时长/画幅/素材）卡片，仅追问会影响成片走向的缺项 | `init-project.mjs` + `manifest` |
| **分镜** | 每幕用一句话说清视觉所见与情绪所感，再附运镜、转场、星尘焦外与 3D 沙盘/光点/动效 | `timeline.ts` + 数据/GeoJSON 校验 |
| **选样** | 输出 `4–6+` 套真实拉开流派的样片 + 一句创作理由，支持直接选「按推荐做」或 `"B+C"` 混搭 | `choice <show\|apply\|rollback>` -> `project_choices.json` |
| **改稿** | 接受 `"00:05 字幕提一点"` 类自然语言/时间码意见，直接映射为可逆调整与局部对照重渲 | `feedback --at` + `qa-stills-template.mjs --stamp-hud --only-range` |
| **交付** | 展示改稿前后对照与实测 `loudnorm dBTP` 报告，按需附带多轨字幕、分轨音频与 NLE 工程 | `render-segments` / `deliverables` / `export-nle` / `gate4 --report` |

渲染前确认 `src/`、`public/` 下的联接目标位于工程内且无循环。视频输出使用 `.mp4`，清单和质检报告分开使用 `.json`。参数文件请避开输出目录中的 `render_manifest.json`、`.master_render_state.json` 及其锁文件。交付时使用 `deliverables` 生成的清单，凭 `propsHash` 核对参数，原始参数文件留在本地。

---

## 导演流程分级自适应路由（兼顾严谨度与高效自主）

| 项目分级 | 适用场景 | 建议工作流节奏（均守住多流派比选与不带病交付底线） |
| :--- | :--- | :--- |
| **Tier 1 · 轻快短片（≤ 30s）** | 社媒竖屏、产品亮点卡片、动态排印快闪、单幕片头 | 精简分镜 → **Gate 0 多套（建议 `4–6` 套，含推荐「真 3D / 微米星尘雕塑 + 纯净细星点」独立选项）跨流派样图必选** → `qa-gate-runner.mjs gate1` 静检 → 关键帧 + 局部 2× 放大 + 可选安全区审片 → 音频检查 → 全量渲染 + `qa-gate-runner.mjs gate4` 终验 |
| **Tier 2 · 叙事中长片（> 30s）** | 纪录片、红色/思政微课、发布会主片、多幕科普、品牌电影 | 完整分镜（微课/纪实题材主动推荐内置成套模板） → **Gate 0 `4–6+` 套跨流派样图必选（含「真 3D / 微米星尘雕塑 + 纯净细星点」推荐项）** → `qa-gate-runner.mjs gate1` 静检 → **运动序列拼图（`STRIPS`）+ 全景 + 关键细节 2× 放大 + 运镜像素差初筛** → Gate 3 声学门禁 → GPU 全量/分段渲染 + `qa-gate-runner.mjs gate4` 终验 |

---

## Gate 0：剧本驱动创意路由 + 模板推荐 + 4–6+ 套多流派样图必选门禁（不可跳过！）

即使需求中未主动要求，凡新建视频或重大视觉改版，必须先完成本关并获用户明确选定：
1. **剧本驱动自主路由与专项模板主动推荐**：先解析剧本题材、受众、画幅与情绪曲线，由 AI 自主推导最贴合的视觉流派与技术栈；若属于**红色微课、思政金课、人物传记纪实或历史人文**，主动向用户推荐启用内置**「红色/纪实微课成套模板」**（`init-project.mjs --template red-microcourse [--engines three]` + 丁达尔圣光/纸纹层峦 `CinemaShaderPresets.ts` + 真 3D / 微米星尘丰碑 `StardustSculptureCanvas.tsx` / `ThreeCinemaStage.tsx` / `PointCloudFigurePresets.ts` + 3D 地形沙盘 `TerrainSandboxCanvas.tsx` + 金属扫字/方印/阴刻铭文/竖排诗卷 `EditorialOverlays.tsx` + `LightDotCreditCard.tsx`）。
2. **分镜与“能用尽用”调度对齐（纯代码/真 3D 优先、禁止默认推底图与纯净星尘默认）**：向用户呈现分镜表——**逐幕明确摄影机运镜方式（6-DOF `CinemaCameraRig` 或 2D `FocusCamera2D`）、动机化切境文法与光学光缝（`CinemaShot` + `CinemaTransitionDirector`，含丝带散开 `ribbon-sweep`），以及何时启用按需 Three.js 统一真 3D 舞台（`ThreeCinemaStage`，支持 `.glb` 软阴影、篝火同深度火星与鎏金浮雕/三维水墨后期）、3D 地形沙盘（`TerrainSandboxCanvas`）、真 3D 网格雕塑（`.glb`/`.obj` → `bake-mesh-to-stardust.py --mesh`，360° 环绕运镜零扭曲）、纯净微米星尘（深底人物/雕塑默认零大圆斑 `monument-stardust` / `stardust-only`，按需可启用 `VolumetricBokehCanvas` 三维透视景深柔环，大圆焦外 `'galaxy'` 仅作可选样片由用户确认）、空镜留白 + 纯代码 3D 飞体、3D 星河丝带或 15 套真 HDR 空间着色器**，严禁退化为静态 PPT，**严禁默认主动推荐静态单图/4 视图底图烘点云，严禁静态底图硬切、僵硬骨骼木偶或 4 帧硬 morph 强演大幅度动作**；并主动询问是否需要独立尾屏署名（明确告知该 `3–4s` 尾屏不计入正片正文时长要求）。
3. **核心场景 `4–6+` 套跨流派样图必选（含纯净星尘 vs 大圆焦外对照、写意↔拟真梯度与字体组合样图比选）**：
   - 用 `inputProps` 同帧渲染 **至少 `4–6` 套**（复杂度高或题材跨界大时可更多）风格、色板、技术路径真正拉开差距的样图；
   - **将跨题材百搭的「微米星尘雕塑 + 纯净细星点（零大圆斑）」单独列为常驻推荐选项**（优先标为 `(Recommended)` 供直选，大圆焦外 `'galaxy'` 仅作可选对照分支，不默认强加）；
   - **光点写意↔拟真梯度与字体多方案样图比选**：选用光点雕塑时，支持用 `fidelity: 'abstract' | 'balanced' | 'sculptural' | 'photoreal'` 出 3–4 档写意至拟真梯度样图供挑；确定主标题/字幕/尾屏字体时，同样用 `TYPOGRAPHY_PAIRING_PRESETS` 同帧渲染 3–5 套字体组合样图（如厚重衬线 / 楷书 / 行楷 / 细衬线 / 现代无衬线）供用户亲自挑选；
   - 可用 `qa-stills-template.mjs` 的 `COMPARE_GROUPS` 生成 `2×2` / `3×2` 多行宫格对比图，同时保留高清原图以轮播 + `ask_question` 交由用户亲自目视挑选或混搭（若启用独立尾屏署名，同样推荐提供多套契合影调的方案供选）。
4. **锁定定稿分支**：按用户选择锁定最终美学方案并清理未选中临时分支，方可进入全片构建与 Gate 1–4 质检。

---

## Gate 1：自动化代码与安全静检（Pre-Render Static Gate）

优先直接运行跨平台自动化门禁脚本（零外部依赖）：
```bash
node qa-gate-runner.mjs gate1 --project <PROJECT_DIR>
```
自动核验以下 7 项（输出 `GATE1_STATIC_PASS=1` 方可放行，零源码扫描即判失败）：
1. **TypeScript 类型校验**：`tsc --noEmit` 零报错；
2. **渲染确定性扫描**：`src/` 下零非确定性 `Math.random()` 调用（杜绝多线程渲染逐帧闪烁）；
3. **隐私与绝对路径防泄漏**：源码与文档中零本机用户目录绝对路径；
4. **条件化 WebGL2 循环与参数保护**：仅当项目包含 `#version 300 es` 着色器时自动检查步进 `≥ 20` 的循环是否具备 `#define ZERO` 防超时屏障，同时阻断常量反向/退化 `smoothstep(a, b, x)`（`a >= b`）；
5. **字体完整性与 OpenType `cmap` 缺字守卫**：阻断外网字体 CDN，核验 `public/fonts/*` 本地文件真实存在、`@font-face` 配齐 `delayRender` 守卫，并用纯 Node OpenType Format 4/12 `cmap` 解析核验剧本台词/字幕全部 CJK 字符均在本地字库覆盖（除非显式 `--allow-system-font-fallback`）；
6. **字幕与时间轴守卫（Subtitle & Timeline Guard）**：严格按空行切分与逐行 `-->` 扫描核验 `.srt` / `.vtt` 及字幕数组——阻断负时间戳、`mm/ss >= 60`、同块多时间码、倒挂区间、相邻重叠与越界侵入独立署名尾屏，并对超长单行输出安全区溢出告警。

---

## Gate 2：镜头交接 + HUD 审片 + 帧序污染拦截与局部 2× 放大门禁（Visual QA Gate）

台词密集、双语字幕或竖屏工程建议增加 `--layout-audit`。先看 `layout_report.json` 的采样帧、测量文字数与标注图，再按镜头复核调整建议。`--layout-strict` 遇到问题或整批无可测文字会阻断。若字幕已烧入视频或由 Canvas 绘制，请直接复核成片。完整操作见[排版与审片工作流](./production-workflows.md)。

使用 [qa-stills-template.mjs](../scripts/qa-stills-template.mjs)（兼容 `npm` / `pnpm`，单浏览器实例复用 + 自动读取 `project_choices.json` + 等比例帧号自适应防短片越界）输出关键帧全景图、**快捷指定帧抓图与一键拼图（`--frames <12.5,01:20,f360> --grid-out sheet.png`）**、**关键细节区 2× 放大裁切图（`crops`）**、**镜头交接连续性对比卡与转场中点抽检（`--cut-pairs` + `--transition-mids`）**，并按需开启 **审片 HUD 角标（`--stamp-hud` 烧录 `S# MM:SS.d R#` 标识）**、**运动序列轨迹拼图（`STRIPS`）**、**暗底自适应局部过曝预警（均值 `< 90` 时 `clipWhite > 1.8%` 即报警）**、**可追溯增量缓存（`--only-range`，按合成 ID、宽高尺寸、素材签名与输入哈希自动失效并在 `qa_stills_report.json` 记录重渲/复用原因）**、**单持久页面连续渲染与冷启动对比的 `--check-order`（精准捕获 `useRef`/模块全局状态残余污染）**、**安全区参考线临时副本（`safeZone: true`）** 与 **运镜像素差初筛（`MOTION_CHECKS`）**；可用 `node qa-gate-runner.mjs preview <CompId> --scene <id>` 导出严格裁剪至 `[0, lastFrame]` 的局部动态小样或用 `feedback --at <timecode> --note <text>` 定位改稿区间，随后**逐张目视核查**：

| # | 质检维度 | 适用范围 | 必须达标的标准（不达标即阻断） |
| :--- | :--- | :--- | :--- |
| **1** | **核心主体结构、动作力学逻辑、真 3D 防扭曲与排印对齐（局部 2× 必查）** | 全部题材 | 人物五官细腻零 `wisp` 糊边、独立脖颈完整轮廓；大角度环绕须为真 3D 网格（`.glb`/`.obj`）并通过 6 角度转台验真（仅在用户主动供图兼容 2.5D 时严守偏航 `≤ ±8°`）；动作戏严禁用静态底图硬切强演大幅度动作、僵硬木偶或 4 帧硬 morph，优先核查空镜留白 + 纯代码独立 3D 飞体/尘浪（重力与抛物线方向合乎物理逻辑）或连续视频流；人物双脚扎实接地或衣摆自然溶入地形、杜绝悬空断腿；时间轴竖线/圆点/文字像素级对齐，独立标题居中视觉平衡 |
| **2** | **手持/附着元素、火光星尘范围与负空间（局部 2× 必查）** | 人物/器物/复杂构图 | 手持发光器物与手腕分离（防“肿拳头”）；火堆/光源上升火星严格收束在火源正上方窄柱内不漫屏散开；画面左右星尘密度均衡、默认零大圆斑糊脸；丝带/装饰不压诗句正文 |
| **3** | **动态节奏与运镜跨度（`STRIPS` / `MOTION_CHECKS`）** | 全部题材 | 运动轨迹拼图与前后帧比对确认节奏流畅、无卡死静止帧：3D 镜头具真实机位透视与视差；2D/排印片具弹性呼吸与清晰视线引导 |
| **4** | **切境转场中点（`--transition-mids`）** | 全部题材 | 关键切点中帧无脏重影、无硬切裂边、无窄边硬圆孔或粗大圆点遮脸；非刻意深沉情绪转折时不滥用纯黑 `ink-dip` 制造死黑中点；情绪纯黑静默窗未被转场层污染 |
| **5** | **色彩、光比与混合安全** | 全部题材 | 符合 Gate 0 选定色板与流派；无意外纯黑/纯白死帧；暗底镜头局部死白 `clipWhite <= 1.8%`（特写防漂白且中景不发淡透底）；亮背景柔光无预乘灰斑；爆发闪光带局部衰减未漂白整屏 |
| **6** | **安全距、字体真实生效与排印可读性（可开 `safeZone` 复核）** | 全部题材 | 确认目标字体已真实加载生效（未静默回退默认宋体/微软雅黑、无缺字豆腐块 `□`、无伪粗体粘连、大字距居中已补 `paddingLeft`）；**电影/纪实正片主画面字幕默认不加 `[角色名]` 彩色标签徽标**（保持纯净银幕观感，仅在用户明确要求或外挂 `subtitles.sdh.srt` 轨启用 `speaker` 标识）；中文长字幕优先按自然语义断行，**慎用 `text-wrap: balance` 防粗暴割裂地名或专有名词**；主体高点不顶画幅边缘，底部图形不压字幕与平台 UI 区 |
| **7** | **独立尾屏署名（如启用）** | 启用尾屏时 | 独立切屏展示（不挤在正片尾卡下方）；风格/色板/字体契合全片影调；2× 放大核查笔画清晰无糊团与硬边脏斑 |
| **8** | **剧情-台词-声音卡点** | 全部题材 | 关键视觉高潮/动作切换帧与字幕语义及音频重拍/拟音时间戳吻合 |

### 缺陷定点快修闭环（Targeted Fix Loop）
一旦 Gate 2 目视审片或用户圈出局部瑕疵：
1. **严禁直接重跑全量渲染**；
2. 先仅修复目标组件/着色器，并用 `qa-stills-template.mjs` **单帧重渲该瑕疵帧的全景 + 2× 局部特写**，对照修复前后图像确认彻底根治；
3. 必要时向用户展示修复前后 2× 对比确认，验收无误后再进入全量 GPU 渲染。

---

## Gate 3：音频母带与分轨重混一致性门禁（Audio Mastering Gate，含音轨项目必填）

1. 从实际写盘 WAV 文件读取并校验 `48000 Hz / 16-bit / 立体声`（调用 `audio-mastering-template.py` 内置 `run_gate3_audit()`，直接审计磁盘 WAV 真峰值并防内存-磁盘分裂漏放，缺一或超限即拦截 `GATE3_AUDIO_PASS=0`）；
2. 总总线 **8× 过采样真峰值 `≤ -1.0 dBTP`**（非仅采样峰值）且样本全有限（zero NaN/Inf），零削波爆音；
3. 有旁白段落配乐响度克制（参考 `-19 ~ -22 LUFS`）且人声清晰无掩蔽；使用共享立体声联动限幅包络的 `export_audio_stems()` 导出 `dialogue` / `music` / `foley`（或兼容 `vocals/music/sfx`）分轨，并用 `reconstruct_master_from_stems()` 验证重混母带波形误差 `<= 1e-3`；
4. 待核验的情绪静默窗与场景必须真实落在音频总时长覆盖区间内，绝对静默窗口 RMS `< -80 dBFS`；含裸露静默留白或低音独奏段时，建议同步执行 `audit_hiss_and_rustle()` 审计（静默 `< -70 dBFS` 无 `800–4000 Hz` 摩擦沙沙声、独奏 `2k–6k Hz < -58 dBFS`），并在 Gate 4 封装后从成品 MP4 的 AAC 音轨回抽关键片段实耳复核。

---

## Gate 4：自动化 `ffprobe` + `loudnorm` 真峰值终验、分段恢复与 NLE 可编辑交付

通过 `gate4 --from-manifest MainComposition --content-audit` 记录持续黑场、定帧和低能量时段。`--content-strict` 遇未声明的异常会返回失败。仅在有计划的镜头上显式设置 `allowStill` 或 `allowDark`，并核对开始和结束帧。保留单帧闪烁、解码、时长和真峰值检查。能量检测无法证明旁白内容正确，请回听关键段落。

成片渲染与终验推荐统一走脚本链路，确保已确认选片、`durationScale` 与尾屏时长全程一致：
```bash
node qa-gate-runner.mjs render <CompId> --out out/<output>.mp4 --project <PROJECT_DIR>
node qa-gate-runner.mjs gate4 out/<output>.mp4 --project <PROJECT_DIR> --from-manifest <CompId> --min-bitrate-mbps 10 --report out/gate4_report.json
node qa-gate-runner.mjs deliverables --project <PROJECT_DIR> --out-dir out/deliverables
node qa-gate-runner.mjs export-nle --project <PROJECT_DIR> --out-dir out/deliverables
```
> 提示：`export-nle` 检测到独立音频分轨时默认静音主视频内嵌音轨（`<adjust-volume amount="-96dB"/>`）防同源响度叠加；确需保留原内嵌音轨时传 `--keep-video-audio`。
核验通过标志（每项均独立打印 `[PASS]` / `[FAIL]` / `[UNVERIFIED]`，任一项失败或无法核验均返回 `GATE4_DELIVERY_PASS=0` 阻断交付）：
1. 分辨率、帧率、有限码率（`N/A`/`NaN` 直接拦断）与精确总帧数匹配 `resolveRenderManifest()`（如 `8s @ 60fps` 关署名为 `480` 帧 / `lastFrame=479`，开启独立尾屏则叠加对应秒数）；
2. **全部交付音轨**采样率均 `≥ 44100 Hz`，逐轨强制执行 **`loudnorm=print_format=json` 优先的 True-Peak (`dBTP`) 审计**（`max_true_peak > -1.0 dBTP` 直接拒收，不被 `volumedetect` 的采样峰值误放行，同时保留 `volumedetect` 双路核验与 `--report` 逐轨 `audio.tracks` 机器可读归档；缺工具或无法解析一律标 `[UNVERIFIED]` 阻断；无声片须显式传 `--allow-silent`）；
3. **单分片入缓存前、旧缓存复用补扫与全片白闪/WebGL 瞬黑审计（`Frame Glitch Audit`）**：`render-segments` 每段渲染/切片写入缓存前即先跑单分片亮度扫描（未通过则直接丢弃临时文件、**绝不污染 `segments_state.json`**，并自动降并发重渲）；严格模式复用未按当前策略扫描过的缓存分片前会强制补扫；`Gate 4` 终验按视频色彩范围（有限范围 TV / 全范围 PC）统一亮度尺度并覆盖首尾边界帧，拦截孤立纯白闪（双侧均回落，放行暗切白底硬切）与骤降黑帧（含 TV 黑位 16，放行平滑淡暗过渡；确实需要刻意纯白/频闪特效时显式传 `--allow-flash-frames`）；
4. 支持 `render-segments` 分段断点恢复（自动基于 `os.freemem()` 估算安全并发；**空闲内存 `< 4.8 GB` 自动锁单路 `1×≤2` 页**防重负载 GPU 崩溃、跳过占用端口并在 WebGL2/GPU/OOM/闪帧故障时保留首部错误摘要并执行 `4→2→1` / `3→2→1` 阶梯自动降档重试），`gate4 --report` 仅输出相对 POSIX 路径杜绝本机绝对路径泄漏，可编辑交付物齐备（4 轨 SRT：`bilingual` / `primary` / `secondary` / `sdh` 含 `speaker`/`soundCue`、`shot_sheet.json/.csv`、`FCPXML v1.9` `.fcpxml`、`CMX3600 EDL` `.edl` 及同构分轨 WAV）；**注意收尾清理必须直接删除空的 `scratch/` 目录本身**（仅清空内部文件但留空壳仍会被 `SCRATCH_EXISTS=true` 拒收），并复核用户原有文件与历史交付物完好无损。

---

### NLE 交付时核对镜头来源

打开导出目录里的 `nle_relay_manifest.json`，通过 `segments[].provenance` 查看每个镜头是本轮重渲、复用已验证缓存、从指定母片切出，还是直接引用母片；`provenanceSummary` 汇总各类镜头数。旧报告或没有足够记录的来源应视为未知，不可推断成「本轮新渲染」。局部重渲时，如果某个未点名镜头的旧批次未经验证，报告会注明为何自动重渲。

### 插件维护者：发布前验证

日常修改可先跑快速检查；发布前必须再跑发布验证。以下命令在插件仓库根目录执行，第二条中的 `./cinema-demo` 换成已安装 Remotion、TypeScript 和 Three.js 依赖的测试工程路径。发布验证也需要可用的 FFmpeg、ffprobe 和 Chromium。

```sh
node skills/remotion-cinema-pipeline/scripts/verify-plugin.mjs --mode quick
node skills/remotion-cinema-pipeline/scripts/verify-plugin.mjs --mode release --type-root "./cinema-demo"
```

快速检查没有跑独立 TypeScript 编译和 Chromium 真实渲染，对应项应显示为未验证。发布验证必须同时通过真实红蓝视频检查（旧分段混片、失败后回退旧母片、多合成选错母片）与运行时回归。只有退出码为 0，且输出 `RELEASE_MEDIA_REGRESSION_OK=1` 和 `PLUGIN_RELEASE_VERIFICATION_STATUS=passed`，才算通过发布验证。

## Gate 4+（可选闭环）：成片复盘与双向经验反哺沉淀

详见 [experience-distillation.md](./experience-distillation.md)：
1. **高信号筛选 + 动工前必读打通**：动工前同步扫读台账防重复踩坑；交付后仅在确实攻克**新踩坑**或产出**可跨片复用新资产**时在末尾用 `2–3` 条简明提议沉淀回插件；
2. **四步入库底线**：用户确认先于改动（双落盘：优先进门禁/动工必读文件再同步台账） → 彻底脱敏并递增版本 → 通读比对去重（台账严控 `≤ 20` 条）→ 运行 `verify-plugin.mjs --type-root <dir> --require-full` 全量实测与安全热重载确认。
