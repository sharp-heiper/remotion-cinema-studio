# 动态预演、多画幅渲染、离线审片与剪辑交接

以下命令默认在新建的视频工程根目录中运行。已有工程可先按第 5 节预演升级。渲染使用本地素材，先确认素材授权和交付目录。

## 1. 一次生成多个版本（`render-variants.mjs`）

在工程根目录准备 `variants.json`（示例中的 `headline` 须换成工程实际读取的 Props 字段，不读取的参数不会改变画面）：

```json
{
  "version": 1,
  "composition": "MainComposition",
  "entry": "src/index.ts",
  "muted": true,
  "baseProps": {},
  "variants": [
    { "id": "opening-a", "props": { "headline": "先看实测" } },
    { "id": "opening-b", "props": { "headline": "结果先说" } }
  ]
}
```

```sh
npm run render:variants -- --plan variants.json --out-dir out/variants-preview --dry-run
npm run render:variants -- --plan variants.json --out-dir out/variants-release
```

- 每个版本独立生成对应的 MP4，并在输出目录汇总为 `render-variants-report.json`。输出目录须为尚不存在的新目录，失败版本的临时文件会重命名为 `*.unverified.mp4` 隔离，不会误标为完成。
- 若明确知道仅改了部分镜头，后续版本可声明前面已成功版本的 `reuseFrom` 与 `affectedScenes`（如 `["act-1"]`），工具会校验 `assetHash`、入口文件哈希、分辨率、帧率与分镜时序完全一致后，才通过 `--only-scenes` + `--patch-from` 切片复用；无法确定影响范围时省略这两个字段，按全量渲染执行。

## 2. 工程搬家包（`project-pack.mjs`）

```sh
npm run pack:project -- --out ../movie-relocation.zip
```

- `--out` 可指向工程目录外的新文件夹或 `.zip` 文件，打包后自动生成 `project-pack-manifest.json`。
- 随工程复制的工具脚本也要接受路径检查。分享前请检查注释、带标签的模板字符串、JSON 重复键和网址旁的素材来源。打包不会跟随目录联接，搬家前请将联接素材复制为普通文件。
- 验包会拒绝与隐私扣留计数矛盾的完整状态。普通排除项（如 `node_modules/`）不影响完整性。哈希只核对清单与文件是否一致，收到外部工程时仍需确认来源。
- 工具仅收录工程允许列表中的源码、媒体与配置（含 `.geojson` 地图数据），自动排除 `node_modules`、`out/`、`scratch/`、临时缓存、`public/audio/voice-samples/`（本地参考录音，默认不共享。确认有权随包携带后才使用 `--include-voice-samples`）、私钥/证书名文件及疑似密钥或本机绝对路径；并对源码（含 JS/TS 解码后字符串字面量、JSON/JSONC/GeoJSON 全部字符串值、`.mtl` 贴图与 `.obj` `mtllib`）内的 `staticFile`、相对导入、媒体引用、本地盘符/UNC 路径与本地依赖做静态可移植性扫描（发现缺失、本机绝对路径或越界链接默认拒签，传入 `--allow-missing` 才生成明确标为 `partial` 的部分包）。
- 拷贝或解压到新目录/新机器后，**先在安装依赖前**执行 `node scripts/project-pack.mjs --verify <解包目录>` 做严格全目录校验（逐文件核对 SHA-256 与字节数，并确认目录中无清单外夹带文件；输出 `packageStatus=complete|partial`，若为 `partial` 部分包会列出未解决项而不会提示直接安装，自动化交接可追加 `--require-complete` 强制拦截任何缺项包）；确认 `packageStatus=complete` 后再安装工程依赖并运行渲染。若需在安装依赖后复验原始源码清单，可追加 `--allow-installed` 跳过 `node_modules/` 及未随原包附带、由包管理器新生成的根目录锁文件（原包自带的锁文件仍严格校验 SHA-256，且其他清单外文件仍会被拦截；切勿为通过普通校验盲目删除锁文件）。若需临时使用官方 npm 源，可在新工程目录执行 `npm install --registry=https://registry.npmjs.org`，无需更改全局镜像配置。

## 3. 剪映交付包（`jianying-pack.mjs`）

```sh
npm run pack:jianying -- --mode publish --video out/output.mp4
npm run pack:jianying -- --mode edit --video out/output.mp4 --srt out/deliverables/subtitles.primary.srt
```

- **`publish`（直接发布包）**：核验 MP4 容器与音视频流元数据后，输出 `publish.mp4`、`manifest.json` 与 `剪映导入说明.txt`。
- **`edit`（二剪素材包）**：须选择**未烧录硬字幕**的母片与独立的 UTF-8 `.srt` 字幕（会校对字幕末尾是否超出成片时长），可选附加对齐的整片长度分轨目录 `--stems-dir out/stems` 与严格导出清单 `--nle-manifest out/nle/nle_relay_manifest.json`（当时间线为分段模式时会按镜头收集独立 MP4；母片模式则核对范围与选中视频一致）。输出包中的字幕与导入说明已适配 UTF-8 BOM + CRLF。
- 输出目录必须为新目录；本工具仅整理通用媒体文件包，**不是**剪映原生草稿工程，不会自动重建可编辑时间线，正式二剪需在剪映专业版中导入操作。

## 4. 转场与本地音频

在新工程的 `src/data/timeline.ts` 中设置默认参数，或通过 `--props` 传入下面的 JSON。参数写在要进入的镜头上。下例让第二镜向左展开并叠加低强度的墨卷光效，第三镜直接切换并关闭光效。

~~~json
{
  "sceneOverrides": {
    "act-2": {"transition":"wipe-left","transitionFrames":14,"light":"ink-scroll","strength":0.48},
    "act-3": {"transition":"none","transitionFrames":0,"light":"none"}
  }
}
~~~

把配置保存在 `cuts.json` 后，先检查清单，再输出原帧率试映。

~~~sh
node scripts/qa-gate-runner.mjs manifest MainComposition --props cuts.json
pnpm animatic --mode proof --props cuts.json --out-dir out/cuts-proof
pnpm render:plan --precise --props cuts.json
~~~

- `transition` 可选 [CinemaCutType](../resources/CinemaTransitions.tsx) 中的 16 种切换方式，含 `none`。`light` 可选 18 种光效或 `none`。直接切换时同时关闭光效可避免额外光晕。
- `transitionFrames` 取 0 到 480 的整数。模板还会按帧率与镜头可用时间限制实际过渡，避免短镜头被遮盖。`strength` 以 0 到 1 调节光效。选择新切换时请复核两侧画面。
- 现成旁白可用 `--narration` 加入预演。导出前按字幕时窗核对声音、画面和混音。完整引擎附带 `audio-mastering-template.py`，可用 `--audit-wav master.wav --out gate3.json` 核对实际写盘的 48 kHz、16 位立体声母带与 8 倍过采样真峰值。
- 对已有 MP4 运行 `node scripts/qa-gate-runner.mjs gate4 out/output.mp4 --from-manifest MainComposition --content-audit --report out/quality.json`。执行严格检查时将 `--content-audit` 换成 `--content-strict`。已明确安排的黑场或定帧可在对应场景顶层设置 `allowDark: true` 或 `allowStill: true`。跨镜头异常必须由所有覆盖镜头共同声明。单帧闪烁、媒体解码和音频真峰值检查仍生效。低能量检测不能判断台词是否正确，须抽听关键段落。

## 5. 预演、升级与回滚

在插件根目录执行下列命令，把 `./my-video` 换成已有工程。预演不会向目标工程写入文件。可加 `--json` 查看文件分类、摘要、待补命令与依赖冲突。预演时加 `--diff` 用 Git 展开文本差异，可能包含自定义源码，仅在本地查看。

```sh
node skills/remotion-cinema-pipeline/scripts/upgrade-project.mjs --project ./my-video --dry-run
node skills/remotion-cinema-pipeline/scripts/upgrade-project.mjs --project ./my-video --apply
```

- 升级器根据内置的 v3.29.2、v3.30.0、v3.30.1 原版文件摘要及 `package.json` 中的 `cinemaScaffold` 记录生成计划。工程自报的摘要不能授权覆盖本地修改。只更新受管工具、引擎、脚本入口及受管版本记录。自定义扩展字段、创作入口、时间线、素材、依赖和锁文件保持原样。
- 查看 `--dry-run --json` 返回的 `compatibility`。主要项目分别核对分镜入口、逐镜头构图和智能分段。标为 `manual` 时根据提示对照同模板新工程，保留自己的代码，合并所需接线。标为 `detected` 表示静态检查找到对应结构，仍需实际试渲。工具不会自动重签用户修改过的模板。
- 开源版新工程不带云端配音客户端。对旧版未修改的可选配音工具，升级会移除旧命令及其受管记录，原脚本、素材仍留在用户磁盘。旧脚本不随工程包迁移。检测到自定义冲突时会停止写入。不要混用其他发行版的工程与升级程序。
- 缺少基础引擎或必需工具、已有同名自定义命令、依赖版本无法确认时会列出冲突。Remotion 与 CLI、React 与 React DOM 分别检查声明范围是否有交集。支持完整三段版本号及其 `^`、`~` 范围。请在安装后核对实际解析的版本。
- 本地编辑与新版修改同时存在时，可加 `--base-dir ./old-clean` 提供使用原版插件生成的干净工程。只接受与内置旧版摘要一致的祖先，使用 Git 对文本三方合并。冲突先在自己的副本中处理，再预演。不要用初始化工具强制覆盖现有工程。
- `--apply` 把变更前内容保存到 `out/.cinema-upgrades/<ID>/`，输出 `BACKUP_ID`。完成后校验内容、版本和脚本语法，自检失败自动还原本轮写入。升级会改变工程输入摘要。请先处理旧版批注，升级后重新进行类型检查、渲染和交付检查，再生成审片包。请在清理 `out/` 之前保管备份，避免公开其中的自定义源码。
- 回滚用 `node skills/remotion-cinema-pipeline/scripts/upgrade-project.mjs --project ./my-video --rollback <ID> --dry-run`，把 `<ID>` 替换为上一条命令的备份 ID。检查通过后去掉 `--dry-run` 执行。备份损坏或目标文件有新改动时会停止。

## 6. 排版与平台预留区

在生成的工程目录中运行。首次可用 `pnpm qa:layout`，也可指定疑似遮挡的帧和阅读速度上限。

```sh
node scripts/qa-stills-template.mjs --project . --layout-audit
node scripts/qa-stills-template.mjs --project . --layout-strict --platform short-video --frames f60,3.2 --max-cps 12
```

- 默认对基础合成的目标帧、场景和字幕中点去重抽检。传入 `--frames` 时只查指定帧。`qa_stills/layout_report.json` 记录测量框、问题帧、建议与标注图相对路径。黄框外为预留区，红框需要复核，绿色表示本次抽样未触发规则。预留区按左、上、右、下占画面的比例计算。
- `auto` 横屏使用 `generic` 四边 5%，竖屏使用 `short-video` 的 6%、9%、16%、21%。可选 `douyin`、`reels`、`shorts` 近似遮罩或 `none`。平台界面随设备和版本变化，最终请用实际投放界面复核。
- 内置标题与双语字幕自动标记。自定义组件可加 `data-cinema-role="title"`、`"subtitle"`、`"secondary"` 或 `"subject"`，字幕同时写入秒数 `data-cinema-start` 与 `data-cinema-end`。自动检测其他可见 DOM 文字，装饰元素可用 `data-cinema-ignore` 排除。画布、视频内嵌字和未标记主体仍需目检。
- 同一帧隐藏字形后采背景，按文字行对比度下四分位数低于 3、重叠超过较小行框 12% 等规则给出建议。默认中日韩文字每秒 12 个非空白字符，其他文字 20 个。阴影、描边和动画会影响读数。`--layout-audit` 供复核，`--layout-strict` 在发现提示或整批无可测文字时返回非零。采样失败会阻断两种模式。

## 7. 离线审片与批注回流

在工程目录内执行，母版默认为 `out/output.mp4`。单片审阅可运行 `pnpm review`。有修改前版本和候选片时，按需提供下列参数。所有对比片都要与当前合成的尺寸、帧率和帧数一致。

```sh
node scripts/qa-gate-runner.mjs gate4 out/output.mp4 --project . --from-manifest MainComposition --report out/gate4.json
node scripts/review-studio.mjs --project . --before out/before.mp4 --variants out/a.mp4,out/b.mp4
node scripts/qa-gate-runner.mjs feedback --project . --import-review notes.json --dry-run
node scripts/qa-gate-runner.mjs feedback --project . --import-review notes.json
node scripts/qa-gate-runner.mjs feedback --project . --replay 1 --dry-run
```

1. 按输出的 `REVIEW_STUDIO` 路径双击 `index.html`。第一次默认写入 `out/review/`，再次生成会使用新目录。`--out-dir` 指定工程 `out/` 下尚不存在的目录。可选 `--video`、`--report`、`--layout` 均相对工程根目录。默认读取 `out/gate4.json` 和 `qa_stills/layout_report.json`，已有报告若对应其他素材或工程，先重做检查。无母版记录时，页面会提示来源未核实。
2. 空格播放或暂停，方向键逐帧，点击场景缩略图或拖动时间轴跳转。选择修改前或候选片，切换左右并排或滑动对比。只在当前版点选位置，参考片静音。意见可标记为待修改、已修改或已确认。质检摘要中的排版提示可跳转到问题帧并打开标注图，生成审片包时请保留报告同目录下的原图。
3. 浏览器本地保存受隐私设置影响。交接前导出 JSON，导入命令中的 `notes.json` 替换成实际下载文件。网页、视频、缩略图和已有批注会一并交付。疑含本机路径或凭据的历史批注只留在工程中。原视频、截图和浏览器里手写导出的批注不会自动脱敏，分享前务必核对。选择浏览器支持的编码，建议 H.264 MP4。
4. 导入使用与审片相同的 `--video`、`--comp`、`--entry` 和 `--props`。先校验整批和视频摘要，再从当前工程重算场景与回放区间，写入 `project_choices.json` 的 `feedbackLog`。重复导入相同意见不增行。过期或相互冲突的编辑会停止，避免改错版本。
5. 无渲染记录的视频在导入时需要 `ffprobe` 复核帧数、尺寸和时间戳，可通过 `--ffprobe-bin` 指定位置。同一目录下若多个文件名实际指向同一文件且有多条母版记录，请重新渲染到独立文件后审片。

## 8. 渲染故障诊断

工程内的整片 `render` 和分段 `render-segments` 失败或重试后自动记录诊断。需要保留正常渲染的采样、持续采集可用显存时加 `--diagnostics`，或执行 `pnpm render:diagnose`、`pnpm render:fast:diagnose`。`--diagnostics false` 可显式关闭。预演不生成诊断文件。

`finalFailure` 记录未能恢复的故障，成功时为空。`phases` 给出各阶段的墙钟时间，`performance` 汇总资源峰值、失败尝试累计耗时和单帧耗时最高的成功分段。多路并行时不同分段的耗时可能重叠。

`out/diagnostics/` 中每次调用单独保存 JSON。先看 `status` 和 `firstFailure`，即使重试成功也可查首错。再核对 `attempts` 的分段序号、耗时、重试及并发，与 `samples` 的 CPU、可用内存、磁盘和显存对照。显存依赖本机受支持的 NVIDIA 工具，未取到时为 `null`。采样反映整机负载，无法覆盖所有瞬时峰值。报告仅留分类、允许的错误码与数字，详细堆栈在本机终端。并发建议需按实际素材复测。

## 9. 验收这组工具

1. 在插件根目录运行 `node skills/remotion-cinema-pipeline/scripts/verify-plugin.mjs --mode workflow`。本机需有 FFmpeg 与 ffprobe。核对 `PUBLIC_DISTRIBUTION_OK=1`、`PUBLIC_CONTENT_AUDIT_OK=1`、`WORKFLOW_TOOLS_REGRESSION_OK=1` 与退出码。
2. 检查新建工程的 `package.json`、实际脚本和便携工程包。媒体负例包含持续黑屏、局部黑场、异常定帧与声音中断。普通检查保留提示，严格检查阻断未声明的异常。
3. **完整发布验证**　按 [README 的验证顺序](../../../README.md#验证顺序) 运行 `--mode release --type-root <remotion-project-dir>`，覆盖 TypeScript 严格编译、Chromium WebGL2 实际渲染、工程升级回滚、排版反例、离线浏览器审片、批注回流、故障重试与端到端媒体交付。务必核对退出码和最终发布验证状态。

## 10. 动态分镜与确认出片

新工程在 `src/data/timeline.ts` 维护镜头、字幕和尾屏。旧工程的升级不会替换 `src/Root.tsx`、`src/MainComposition.tsx` 或时间线。可以在旁边新建同模板工程，对照合并 `StudioFilm`、五个命名合成、`CinemaFrameProvider` 与 `StoryScene` 的扩展字段。命令提示“未接入”时先检查这些位置。

```sh
pnpm animatic --dry-run
pnpm animatic --fps 12 --scale 0.5 --captions draft.srt --out-dir out/board
pnpm animatic --mode live --profile vertical --narration voice.wav --out-dir out/live
pnpm animatic --mode proof --profile vertical --scale 0.5 --out-dir out/proof
pnpm animatic --approve out/live/animatic.json --narration voice.wav --out-dir out/master
```

- `board` 用逐帧矢量图形或指定图片模拟动作，显示镜号、时长和进度。临时 SRT 只用于该模式，正式字幕请写入时间线。
- 预演、多平台和智能分段要求镜头从第 0 帧连续覆盖正片，每幕至少占一帧。末镜结束后需要留白时，请把留白单列为镜头。署名从正片结束时开始，不能填补空档。`credit`、`__global` 和对象原型属性名不能用作镜头 ID。过短镜头应提高预演帧率。
- 调度器沿 `registerRoot` 检查目标合成的静态组件绑定。未挂载的包装组件或注释不能启用预演。动态注册或自定义包装无法确认时，请参照新模板提供可静态识别的入口。轻量模板自动按尺寸构图，完整模板的主合成保留原有专用排版；显式选择平台时才采用该平台的构图。
- `visual` 可使用相对 `public/` 的图片路径或带 `src` 的对象。打包和严格验包会检查时间线中直接写出的静态路径，动态拼接、变量和导入数据仍需核对实际素材。预演和智能分段会复核解析后的图片与焦点。
- `live` 使用工程实际场景，默认半尺寸、最高 12 fps，完整模板降低预览粒子数。已有旁白按工程根目录解析，取第一条音轨，短音频补静音。正式渲染也须传入同一份旁白。旁白替换工程原有音轨，需要混音时请先提供混好的音频。
- `proof` 使用正式场景、粒子质量和原帧率，默认半尺寸。无法整除到正偶数尺寸时使用原尺寸。可用 `--scale` 调整像素数量，不可改变帧率或使用临时字幕。查看 `animatic.json` 中的 `cuts`，逐个比对 `cut-*.png`。切点前一帧和切点帧来自实际预演视频，单帧镜头重复引用同一文件。确认时会复核视频、时间线及对照帧摘要。分辨率或编码差异仍可能影响最终细节。
- 预演、多平台和智能渲染会在解析时间线后检查实际使用的 `visual` 文件。路径不得经过目录联接或符号链接。常规图像用 FFmpeg 解码首帧，SVG 只做结构预检，仍需浏览器渲染核对。含图旧预演缺少素材摘要时请重新预演。
- 观看样片后传入 `--approve`。确认时会核对样片摘要、工程输入、合成、参数和旁白。自定义 `--entry`、`--comp`、`--props` 和 `--show-credit` 应与预演保持一致。正式渲染恢复工程帧率与原尺寸，必须通过 Gate 4。确需无声交付时显式传 `--allow-silent`。
- 预演和多平台命令只在工程 `out/` 下创建新目录。默认名称被占用时自动加后缀，显式指定的目录已存在时停止。确认时以实际输出路径为准。

## 11. 多平台构图

在每个 `CinemaShot` 内用 `<CinemaFrameProvider scene={scene} profile={autoLayout?.profile}>` 包住镜头内容。横屏和宽银幕根据横向焦点决定图文左右顺序，方屏、竖屏和信息流根据纵向焦点决定上下顺序。长文案会扩展标题区并缩小主体区。字幕位置在转场中保持稳定，双语字号按剩余空间估算。焦点来自镜头的 `focusX`、`focusY`，缺省取中心。极端焦点由虚化背景补边。超长文字仍应检查字号和阅读速度。

```sh
pnpm platforms --stills-only --frames f12,f36 --out-dir out/check
pnpm platforms --platforms landscape,vertical,feed --layout-strict --allow-silent --out-dir out/delivery
```

| 方案 | 合成后缀 | 尺寸 | 构图 |
| --- | --- | --- | --- |
| landscape | Landscape | 1920×1080 | 文左图右 |
| vertical | Vertical | 1080×1920 | 上方标题、中央主体、避让右侧与底部操作区 |
| feed | Feed | 1080×1440 | 信息流上下分区 |
| square | Square | 1080×1080 | 左对齐标题、下方主体 |
| cinema | Cinema | 2520×1080 | 21∶9 宽幅，增加横向运镜空间 |

五种画幅共用有效镜头与字幕时间线。使用 `--profile feed` 可单独预演其中一种。按需给镜头增加 `visual: { src: 'shots/cover.png', focusX: 0.65, focusY: 0.4 }`，路径相对 `public/`，焦点取 0 到 1。分镜与图片镜头的 `motion` 支持 `push`、`pull`、`pan-left` 和 `pan-right`。自定义图层应读取 `useCinemaFrame()`，将需要检查边界的主体标注为 `data-cinema-role="subject"`。

检查 `platforms.json` 的逐项结果和对应的 `qa/layout_report.json`。默认抽检发现排版风险时记为 `needs-review`，开启 `--layout-strict` 会阻止有问题的画幅出片。任一画幅失败，批次返回非零退出码。未指定 `--stills-only` 时，每个成片还会单独进行 Gate 4 检查。

## 12. 智能增量渲染

需要精细增量时，初次渲染和后续修改都使用 `pnpm render:smart --precise`。查看计划使用 `pnpm render:plan --precise`。直接调用 CLI 时要同时传 `--smart --precise`。首次启用、切换模式或模板签名改变时需要重建基线。

- `SMART_PLAN_JSON` 中 `renderFrames` 为需要交给 Remotion 重绘的帧数，`tasks[].range` 是从零开始、包含首末帧的全片区间。轻量模板中同一位置替换等宽汉字、且其他输入不变时，可仅重绘标题时间窗。换行或构图可能变化时会扩大到整幕，并重绘后续镜头中受叠画影响的开头。接缝颜色和时间调整还会影响前镜头。
- 精细复用仅适用于能确认模板策略及批次、文件摘要和媒体规格的缓存。含内嵌音轨的分片按整段重渲。原分片的未改帧与新画面用 FFmpeg 无损拼接，再按交付规格合成。临时分片可能变大，重绘帧数的减少不会等比例缩短打包和编码时间。
- 已改动模板、手工声明工程或无帧策略的旧工程继续采用镜头级或全片校验。请勿手动修改 `framePolicy` 或模板摘要以强行启用。

```sh
pnpm render:plan
pnpm render:smart
node scripts/qa-gate-runner.mjs render-segments MainComposition-Feed --smart --dry-run
```

计划按镜头列出输入、相邻转场、重渲原因和预计耗时。首次估计按片长，随后按历史分片耗时计算，均不含打包与拼接。改动单幕内容会联动重叠区间，调整画幅、帧率、分段帧界或公共文件通常要全片重渲。尾屏还依赖首幕底色和末幕主题。分片文件必须通过摘要、批次和媒体检查。智能模式不能与手动选段、母版切片或禁用转场扩展混用。

新工程自动生成 `src/data/cinema-deps.json`。原版模板可识别静态 `SCENES`、镜头级选片及 `visual` 图片。没有依赖文件或模板发生变化时按全片输入核验。无法可靠分析的动态依赖会触发保守重渲。不要把新工程的模板摘要复制给自定义工程。

如已核对每个镜头独享的源文件和素材，可将依赖文件改为以下结构。示例中的时间均为秒，填写实际转场影响范围的上限。若代码跨镜头读取某项输入，应将其保留为公共依赖，避免误用旧片段。

```json
{
  "schema": 1,
  "mode": "declared",
  "overlap": { "beforeSec": 0.5, "afterSec": 1.0 },
  "scenes": {
    "act-2": { "sources": ["src/shots/Map.tsx"], "assets": ["public/maps/route.png"] }
  }
}
```

声明模式要求工程遵守分镜边界。未明确列出的传递依赖和多幕共用的文件仍由公共摘要覆盖。改动公共数据流、跨段取样方式或转场长度后，重新核对声明并先运行 `pnpm render:plan`。

## 13. 离线取景与调整

在 `src/data/timeline.ts` 的镜头中设置 `visual: 'images/cover.png'`，将图片放入 `public/images/`。如果使用 `visual: {src:'images/cover.png',focusX:.35,focusY:.62}`，已指定的原稿焦点默认锁定。未设置图片的程序镜头沿用原有运镜。

```sh
pnpm focus --dry-run
pnpm focus --out-dir out/framing
pnpm focus --import edits.json --dry-run
pnpm focus --import edits.json
pnpm animatic --mode proof
```

1. 打开输出的 `index.html`。单击或拖动源图焦点，方向键微调，按 Shift 加大步幅。可输入百分比、放大画幅或撤销操作。播放和拖动时间轴按正文帧号联动各画幅，显示变速后的镜头、运镜及当前双语字幕。正文结束后停止，不播放署名、音轨和转场。程序镜头用示意图占位。字体、转场和最终裁切仍需用预演与排版检查核验。
2. 默认编辑“共用焦点”。选定单一画幅后，第一次修改或锁定会建立独立记录。其他画幅继续跟随共用设置。独立记录可解锁后点“恢复跟随”。点“导出调整”，再将下载路径代入 `edits.json`。导出包含匿名镜头键、画幅、调整内容和版本指纹，离线页面本身含预览图片和脱敏文案。关闭页面不会自动写入工程。
3. 导入时重算图片、工程指纹、选片修订与坐标范围。同一镜头可同时调整多种画幅，重复的镜头与画幅组合、非法坐标、过期或未经解锁的修改会整批拒绝。重复导入相同记录不会增加修订。确认后同步 `project_choices.json` 和 `src/data/projectChoices.ts`，不改写剧本。`node scripts/qa-gate-runner.mjs choice rollback --scene act-1` 回退单镜整次修改。`pnpm focus --clear act-1 --profile vertical` 只移除竖屏覆盖，省略 `--profile` 只清除共用覆盖。换图后重新核对并清除过期记录。升级前导出的调整文件请在原工程中先导入，升级后重新生成取景页。
4. 仅需批量建议时使用 `pnpm focus --apply --dry-run`，核对后运行 `pnpm focus --apply`。会跳过锁定、过期和无法确定焦点的镜头。自动取景使用 FFmpeg 在本地解码并分析首帧，通过色差、明暗边缘和透明轮廓估计显著区域，不识别语义或人脸。显著度表示画面能量的集中程度，不能当作识别准确率。平坦、分散或存在竞争区域时不自动写入。SVG 需人工核对。页面最多嵌入 64 MiB 的去重代理图。

指定 `pnpm focus --apply --profile vertical --dry-run` 可预查只应用到竖屏的建议。命令行选项 `--profile` 只用于 `--apply` 和 `--clear`，导入文件时按文件内的画幅执行。成片按单独画幅、共用覆盖、时间线原稿的优先顺序选取焦点。

**焦点关键帧**适用于至少两帧的图片镜头。在共用或指定画幅下解锁后点“启用关键帧”。时间轴回到该镜头的第一帧，默认建立首尾两点。点下方的帧号跳转，拖动焦点设置位置。在中间帧改坐标即加点，已有点会被更新。可移除中间点，点“固定在当前点”则将整条路径变成当前位置的固定焦点。批量自动建议跳过带关键帧的记录。

路径随焦点记录保存，时间按镜头首帧至最后一帧归一化。每个画幅每镜头最多 64 个点，时间严格递增，首尾分别为 0 与 1，导入时不能有两个点落在同一帧。相邻点间采用平滑缓入缓出。首点决定图文分区，播放时只改变图片取景，避免标题在镜头内跳到另一侧。修改镜头时长后请重新预览。用 `pnpm animatic --mode proof` 核验实际转场。

## 14. 打包复用与实测计时

在新建的标准工程中，`pnpm render:smart` 和 `pnpm render:smart --precise` 会先校验缓存。完整交付过的批次满足以下条件时，即使需要更新部分镜头，也可复用上次的 Remotion 包。

- 入口、脚手架、公共素材、构建配置、实际依赖版本与运行环境相符。仅标准模板且分镜为静态数据时，当前场景与选片才会作为运行参数传递，避免使用包中的旧标题。更换图片等公共文件会触发重新打包。
- 逐个核对包内文件名、长度与 SHA-256，缺失、增添或损坏的产物会失效。链接和异常目录会阻断写入。打包缓存仅适合自己可信工程中的复用，不要接收外部的分段缓存目录。
- `SMART_PLAN_JSON.bundle` 给出预计的命中状态和原因。执行后查看 `SMART_RUN_JSON` 或 `segments_state.json` 的 `timing`。状态为 `hit` 表示复用，`miss` 表示本轮重新打包，`skip` 表示没有待渲染分片或显式禁用了预打包。没有重绘任务时不会为了验证资源包而重新打包。
- `verifyMs`、`bundleMs`、`renderMs`、`stitchMs` 分别记录校验、预打包、并行渲染池和成片拼接的墙钟毫秒数。`totalMs` 还包含计划计算等开销。渲染池包含启动与分片核验，实际节省请以同一工程多次计时为准。可用 `--force-rebuild` 强制重新生成，或 `--no-prebundle` 让各渲染进程直接使用源码。

升级器保留旧工程的入口、主合成和时间线，旧版工程没有运行时场景接线时会回退。需要复用打包时，推荐新建同模板工程并迁移剧本和素材，再执行 `pnpm render:plan --precise`。请勿手改摘要。

## 15. 多平台增量出片

在工程目录执行以下命令，初次和后续运行保持同一套选项。示例用于预期无声的项目，有配音时可用 `--narration voice.wav` 替换 `--allow-silent`。

```sh
pnpm platforms --smart --precise --platforms landscape,vertical --frames f12,f36 --allow-silent --dry-run
pnpm platforms --smart --precise --platforms landscape,vertical --frames f12,f36 --allow-silent
```

- `--smart` 按画幅分别管理 `out/.cinema-platforms/<画幅>` 中的分片和打包产物。每次出片仍创建新的交付目录，不覆盖旧版。仅在可信工程内使用缓存。默认各画幅顺序执行，每个画幅一个工作进程，按需用 `--workers` 调整。`--precise` 和 `--workers` 需配合 `--smart`，静帧模式单独使用。
- 分段渲染默认由 Remotion 启动服务时选择端口。并行运行多个工程时，可通过 `--base-port 3800` 指定探测起点。若服务启动时端口被占用，在剩余重试次数内会换用其他空闲端口，保持原有渲染并发。
- `PLATFORM_PLAN_JSON` 给出各画幅的 `plan.tasks` 和预估重绘量。执行后检查 `platforms.json` 的 `targets[].timing`、`layout.reused` 和 `totals`。总帧数按每个画幅分别累计。失败且缺少实测数据的帧列入 `unverifiedFrames`，请同时核对批次和每个目标的状态。总耗时含检查、拼接与输出，不能仅凭重绘帧数推算。
- 标准模板中，画面和抽检设置未变且所有分片可复用时，会核对前次交付记录、视频、排版报告和图片摘要。通过后复制原抽检图并保留首次测量来源。改变抽检帧或阈值、删除旧交付目录或校验不符时重新抽检。无论是否复用，每版成片均再次解码并执行 Gate 4。
- 智能渲染发现没有待重绘分片时，会核对原批次、母版登记、交付报告、镜头签名、视频摘要和旁白。核验通过直接复制成片。`masterReuse` 给出判定原因，`timing.reusedMaster`、`copyMs`、`stitchMs` 给出实际结果。旁白变化时需要重新合成音轨。旧成片不可核验时仍可用有效分片合成。

## 16. 多画幅审片与批次补跑

在多平台命令中加入 `--review` 即可在成功出片后生成 `review/index.html`。已有成片可指定原批次生成独立审片目录。示例的 `out/delivery` 须换成实际路径。

```sh
pnpm review --batch out/delivery/platforms.json --out-dir out/check-views
node scripts/qa-gate-runner.mjs feedback --batch out/delivery/platforms.json --import-review notes.json --dry-run
node scripts/qa-gate-runner.mjs feedback --batch out/delivery/platforms.json --import-review notes.json
```

1. 打开审片目录的 `index.html`。点击画幅保持同一帧，左右键逐帧查看。点击画面标注位置，或直接输入整帧意见。保存当前草稿再切换画幅。可筛选、编辑和更新处理状态。
2. 分发时保留完整目录。导出 JSON 后在原工程中预检，确认批次再导入。若原出片使用了自定义 `--props` 或 `--entry`，请同时提供原参数。导入会核对清单、成片、画幅和镜头，按原反馈记录写入一次。重复导入不增加条目，原位置变化或旧修订会阻止整批写入。用 `feedback --replay <编号>` 按原合成回放。
3. 使用 `pnpm platforms --retry-from out/failed/platforms.json --allow-silent --dry-run` 检查失败的智能出片批次，核对后去掉 `--dry-run`。仅有意无声的项目使用 `--allow-silent`。有旁白或自定义参数时须传入相同的旁白和参数。重试继承原目标、增量模式和抽检设置，不能与 `--platforms` 或 `--stills-only` 混用。核验通过的成功版直接复制到新目录，失败版按现有缓存补跑。原稿、成片或交付凭据失效时请重新使用 `--smart`。
