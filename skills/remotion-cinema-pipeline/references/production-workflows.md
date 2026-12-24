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

## 5. 验收这组工具

1. **生产工具离线工作流回归**：在插件根目录运行 `node skills/remotion-cinema-pipeline/scripts/verify-plugin.mjs --mode workflow`（需本机 `ffmpeg` 与 `ffprobe`），会以剥离真实云密钥的环境变量通过模拟传输执行 `cinema-voice.mjs --self-test`（不联网、不消耗配音额度），并验证 `project-pack`、`render-variants`（真实 manifest `--dry-run` + 多版本复用/故障隔离闭环）与 `jianying-pack`；看到 `CINEMA_VOICE_SELFTEST_OK=1` 与 `WORKFLOW_TOOLS_REGRESSION_OK=1` 即通过。
2. **真实云端联调（按需手工）**：模拟测试不能替代百炼真实服务联调；如启用百炼配音，请先取得本人授权后运行一句 `preview` 实听确认，再批量合成。
3. **完整发布验证**：另按 [README 的验证顺序](../../../README.md#验证顺序) 运行 `--mode release --type-root <remotion-project-dir>`，一并覆盖 TypeScript 严格编译、Chromium WebGL2 实际渲染及端到端媒体交付回归。
