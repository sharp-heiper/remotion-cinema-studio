# 多版本渲染、工程搬家、剪映交付与可选百炼配音指南

以下命令在**新生成的视频工程根目录**执行；已有老工程可从插件仓库根目录直接运行对应脚本，并按需传入 `--project "<工程目录>"`（`cinema-voice.mjs` 除外，它直接接收输入输出路径）。除明确确认调用百炼配音外，其余流程均在本机离线执行，不上传素材，也不会自动覆盖原成片。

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
- 工具仅收录工程允许列表中的源码、媒体与配置（含 `.geojson` 地图数据），自动排除 `node_modules`、`out/`、`scratch/`、临时缓存、`public/audio/voice-samples/`（小组成员复刻参考干声，防外泄声纹隐私；确需随包带走时追加 `--include-voice-samples`）、私钥/证书名文件及疑似密钥或本机绝对路径；并对源码（含 JS/TS 解码后字符串字面量、JSON/JSONC/GeoJSON 全部字符串值、`.mtl` 贴图与 `.obj` `mtllib`）内的 `staticFile`、相对导入、媒体引用、本地盘符/UNC 路径与本地依赖做静态可移植性扫描（发现缺失、本机绝对路径或越界链接默认拒签，传入 `--allow-missing` 才生成明确标为 `partial` 的部分包）。
- 拷贝或解压到新目录/新机器后，**先在安装依赖前**执行 `node scripts/project-pack.mjs --verify <解包目录>` 做严格全目录校验（逐文件核对 SHA-256 与字节数，并确认目录中无清单外夹带文件；输出 `packageStatus=complete|partial`，若为 `partial` 部分包会列出未解决项而不会提示直接安装，自动化交接可追加 `--require-complete` 强制拦截任何缺项包）；确认 `packageStatus=complete` 后再安装工程依赖并运行渲染。若需在安装依赖后复验原始源码清单，可追加 `--allow-installed` 跳过 `node_modules/` 及未随原包附带、由包管理器新生成的根目录锁文件（原包自带的锁文件仍严格校验 SHA-256，且其他清单外文件仍会被拦截；切勿为通过普通校验盲目删除锁文件）。若需临时使用官方 npm 源，可在新工程目录执行 `npm install --registry=https://registry.npmjs.org`，无需更改全局镜像配置。

## 3. 剪映交付包（`jianying-pack.mjs`）

```sh
npm run pack:jianying -- --mode publish --video out/output.mp4
npm run pack:jianying -- --mode edit --video out/output.mp4 --srt out/deliverables/subtitles.primary.srt
```

- **`publish`（直接发布包）**：核验 MP4 容器与音视频流元数据后，输出 `publish.mp4`、`manifest.json` 与 `剪映导入说明.txt`。
- **`edit`（二剪素材包）**：须选择**未烧录硬字幕**的母片与独立的 UTF-8 `.srt` 字幕（会校对字幕末尾是否超出成片时长），可选附加对齐的整片长度分轨目录 `--stems-dir out/stems` 与严格导出清单 `--nle-manifest out/nle/nle_relay_manifest.json`（当时间线为分段模式时会按镜头收集独立 MP4；母片模式则核对范围与选中视频一致）。输出包中的字幕与导入说明已适配 UTF-8 BOM + CRLF。
- 输出目录必须为新目录；本工具仅整理通用媒体文件包，**不是**剪映原生草稿工程，不会自动重建可编辑时间线，正式二剪需在剪映专业版中导入操作。

## 4. 可选阿里云百炼配音与声音复刻（`cinema-voice.mjs`）

[cinema-voice.mjs](../scripts/cinema-voice.mjs)（新工程入口 `npm run voice:bailian -- ...`）直接调用阿里云百炼官方文档接口（`cn-beijing` / `ap-southeast-1` 专属业务空间域名 `qwen-audio-3.1-tts-plus` / `qwen-audio-3.1-tts-flash`），支持音色登记、状态查询、单句试听与多角色批量合成；**默认不会自动执行，仅在用户确认需要该服务时按操作显式发起**。

- **安全与授权前提**：
  - API Key 只通过当前进程环境变量 `DASHSCOPE_API_KEY` 提供，严禁写入剧本、命令行参数、代码或日志（脚本亦会在本地拦截含 Key 的请求与结果记录，并拒绝任何非官方域名或重定向）。
  - 仅可使用本人已明确授权复刻与合成的声音样本；涉及上传录音或发送台词均须显式同时传递 `--region <cn-beijing|ap-southeast-1> --workspace <ws-id> --confirm-cloud --authorized-voice`，且云端合成可能产生费用。
  - 脚本底层原生 HTTPS 直连官方域名并校验公网 IPv4（拦截包括 RFC 2544 `198.18.0.0/15` 在内的保留网段），且不读取代理环境变量；Windows 如开启 TUN / Fake-IP 代理，需将 `*.maas.aliyuncs.com` 加入直连分流。
- **常用子命令与推荐「角色 ↔ 小组成员严格一对一匹配」流程**（已有文件/目录绝不覆盖）：
  1. **按成员唯一前缀登记音色**：每位小组成员使用唯一 `1–10` 位纯英文字母或数字编号作 `--prefix`（不含 `_` / `-`，如 `zhangsan`、`lisi`），`enroll` 会同时返回 `voiceId` 与干声样本 `sampleSha256`；
  2. **编写单一事实源选角映射表（`voice-plan.json`）**：在 `roles` 中为每个角色完整绑定 `roleName`、`memberId`、`memberName`、`sampleSha256`、`voiceId`、`model` 与 `authorized: true`；
  3. **先跑离线选角预检 `check-cast`（不耗额度、不联网）**：多角色模式下默认禁止共享音色/成员/样本（`noSharedVoice: true`），并单独报告绑定元数据完整性 `castMetadataComplete` 与 `verifiedBindingFields`——仅当同时满足禁止共享**且**所有角色均填写 `memberId` 与 `sampleSha256` 时 `oneToOneStrict` 才为 `true`；仅用已有 `voiceId` 的简化多角色方案或省略 `roles` 的单默认 `--voice-id` 方案（`castMode: "single-voice"`、`noSharedVoice: null`、`castMetadataComplete: false`、`oneToOneStrict: false`）仍可通过，但会明示缺失字段（确需一人分饰多角或仅跑部分场次时，显式追加 `--allow-shared-voice` / `--allow-unused-roles`）；
  4. **逐人一句试听后再批量合成**：先让每位成员用 `preview` 试听一句“自报家门/代表台词”确认本人声线无误，再运行 `batch`（产出 `cinema-voice-manifest.json` 自带 `cast` 选角台账）。

```sh
# 1. 上传已授权干声（16 kHz+、5–60 秒 PCM WAV）登记音色，记录返回的 voiceId 与 sampleSha256
npm run voice:bailian -- enroll --region cn-beijing --workspace ws-example --model qwen-audio-3.1-tts-plus --wav public/audio/voice-samples/zhangsan.wav --prefix zhangsan --confirm-cloud --authorized-voice

# 2. 查询音色就绪状态（无需 --authorized-voice，仍须 --confirm-cloud）
npm run voice:bailian -- status --region cn-beijing --workspace ws-example --model qwen-audio-3.1-tts-plus --voice-id <voiceId> --confirm-cloud

# 3. 离线校对角色 <-> 小组成员 <-> 音色一对一匹配关系（无云端请求）
npm run voice:bailian -- check-cast --plan voice-plan.json

# 4. 每位成员先试听一句确认声音无误（可选 --instruction-file 传表演提示，--pronunciation 传读音词典）
npm run voice:bailian -- preview --region cn-beijing --workspace ws-example --voice-id <voiceId> --text-file sample.txt --out out/voice-preview.wav --confirm-cloud --authorized-voice

# 5. 确认无误后批量生成多角色 WAV
npm run voice:bailian -- batch --region cn-beijing --workspace ws-example --plan voice-plan.json --out-dir out/voices --confirm-cloud --authorized-voice
```

- **`batch` 计划 JSON 格式（v1）**：包含 `version: 1`、`chapters`（每项含 `id`、`text`、`role`，可选 `language` 与单句表演提示 `instruction`（仅控制语气/节奏/停连，不读出也不写入字幕））、`roles`（每个角色含 `{ "voiceId": "...", "model": "...", "authorized": true, "roleName": "主讲人", "memberId": "zhangsan", "memberName": "张三", "sampleSha256": "..." }`）及可选 `pronunciation`（`[{ "term": "AI", "reading": "人工智能" }]`，只影响送去合成的读音，不改原始文本与字幕）。
- **接入成片与母带验收**：生成的 24 kHz WAV 可直接用于 Remotion `<Audio>` 或通过 `skills/cinema-foley-audio-mastering/scripts/audio-mastering-template.py` 升采样至 48 kHz 与配乐、拟音混音并执行 Gate 3 / Gate 4 真峰值门禁验收。

## 5. 预演、升级与回滚

在插件根目录执行下列命令，把 `./my-video` 换成已有工程。预演不会向目标工程写入文件。可加 `--json` 查看文件分类、摘要、待补命令与依赖冲突。预演时加 `--diff` 用 Git 展开文本差异，可能包含自定义源码，仅在本地查看。

```sh
node skills/remotion-cinema-pipeline/scripts/upgrade-project.mjs --project ./my-video --dry-run
node skills/remotion-cinema-pipeline/scripts/upgrade-project.mjs --project ./my-video --apply
```

- 升级器根据内置的 v3.29.2、v3.30.0 原版文件摘要及 `package.json` 中的 `cinemaScaffold` 记录生成计划。工程自报的摘要不能授权覆盖本地修改。只更新受管工具、引擎、脚本入口及受管版本记录。自定义扩展字段、创作入口、时间线、素材、依赖和锁文件保持原样。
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

1. **生产工具离线工作流回归**：在插件根目录运行 `node skills/remotion-cinema-pipeline/scripts/verify-plugin.mjs --mode workflow`（需本机 `ffmpeg` 与 `ffprobe`），会以剥离真实云密钥的环境变量通过模拟传输执行 `cinema-voice.mjs --self-test`（不联网、不消耗配音额度），并验证 `project-pack`、`render-variants`（真实 manifest `--dry-run` + 多版本复用/故障隔离闭环）与 `jianying-pack`；看到 `CINEMA_VOICE_SELFTEST_OK=1` 与 `WORKFLOW_TOOLS_REGRESSION_OK=1` 即通过。
2. **真实云端联调（按需手工）**：模拟测试不能替代百炼真实服务联调；如启用百炼配音，请先取得本人授权后运行一句 `preview` 实听确认，再批量合成。
3. **完整发布验证**　按 [README 的验证顺序](../../../README.md#验证顺序) 运行 `--mode release --type-root <remotion-project-dir>`，覆盖 TypeScript 严格编译、Chromium WebGL2 实际渲染、工程升级回滚、排版反例、离线浏览器审片、批注回流、故障重试与端到端媒体交付。务必核对退出码和最终发布验证状态。
