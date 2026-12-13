---
name: cinema-foley-audio-mastering
description: 通用纯代码 Remotion 视频的配音接入、原声配乐与拟音母带混音规范（不限题材，立项按需询问是否配音，支持自有干声、可选阿里百炼 CLI 或宿主语音工具）：写实物理声优先选用实录拟音，内置 Python 48kHz 离线母带混音、人声 Ducking、可编辑分轨与 Gate 3 真峰值自动质检模板。
---

# 通用原声配乐与实录拟音母带混音规范

> 全局跨题材创作与工程底线见 [rules/AGENTS.md](../../rules/AGENTS.md)。

声音决定影片一半的电影质感。本技能为通用声音设计与离线母带参考，AI 可按剧本题材自由组合原声配乐、实录拟音（写实物理声推荐优先选用 CC0 1.0 实录素材，不强制）、用户自有素材、现代界面/科技音效或纯净留白；需要 Python 离线多轨混缩时，可按需拷贝或扩展内置模板并执行 Gate 3 声学自检：
- **开箱即用 Python 离线母带、SRT 同步、去抽吸、节拍提取与 Gate 3 自动质检引擎**：[scripts/audio-mastering-template.py](./scripts/audio-mastering-template.py)（支持 `--self-test` 全链路自测，以及 `--extract-beats score.wav --out src/beats.json --fps 30` 离线提取逐帧 `energy/bass/mid/high` 包络与重拍时间戳供 Remotion 100% 确定性精准踩点；内置 `load_voice_windows_from_srt`、`loop_with_crossfade`、`place_clip`、`synth_dry_micro_impact`、`apply_voice_ducking`（支持 `merge_gap_sec` 长桥接）、`depump_bgm_short_gaps`、`audit_bgm_pumping`、`scan_ambient_anomalies`、`shape_real_ambient_bed`、`shape_clean_solo_bed`、`audit_hiss_and_rustle`、`apply_impact_ducking`、`apply_silent_windows`、`master_soft_limit` 与 `run_gate3_audit`）。
- **频段响度表、推荐免登录 CC0 实录声源速查与多切片混音配方**：[references/mixing-cookbook.md](./references/mixing-cookbook.md)。

## 0. 配音需求前置询问（不内置、不绑定单一 TTS 厂商）

立项或分镜确认阶段，主动向用户询问本片**是否需要配音及配音来源**（插件本身不内置本地模型、不强制绑定单一厂商）：
1. **不需要配音**：纯画面 + 原声配乐 / 实录拟音 + 字幕（保留呼吸感与静默留白窗）；
2. **用户自有配音 / 真人录音干声**：直接落地 `public/audio/`，按需配 `.srt` 字幕进入人声避让与 48 kHz 离线母带混音；
3. **内置可选阿里云百炼配音 CLI**：调用 [cinema-voice.mjs](../remotion-cinema-pipeline/scripts/cinema-voice.mjs)（`npm run voice:bailian`），支持音色复刻登记、离线 1 对 1 选角预检（`check-cast`）、单句试听与多角色批量合成、单句表演提示（`instruction`）和发音词典；用户确认启用百炼声音复刻且成员尚无 `voiceId` 时，AI 须先输出「角色 ↔ 小组成员 ↔ 干声/音色」选角对照表，并**主动按成员名单向用户索要每人一份本地 `16-bit` 单/双声道 PCM `.wav` 参考干声（`≥ 16 kHz`、`5–60 秒`、`≤ 10 MB`、本人清晰连续朗读）及明确本人授权**（若成员已有已登记 `voiceId` 则索要 `voiceId` 与本人授权，不再重复要音频）；收齐后逐人 `enroll`、经 `check-cast` 默认严格 1 对 1 预检防串人并逐人 `preview` 试听确认后再 `batch` 批量合成；须本机环境变量 `DASHSCOPE_API_KEY` 就绪，且每次云端调用均须先向用户确认音色本人授权、地域/空间与付费边界（显式传入 `--confirm-cloud --authorized-voice`，未经确认绝不调用），生成的 24 kHz WAV 再导入本管线升采样至 48 kHz 混音与 Gate 3 真峰值验收；
4. **宿主已接入的其他语音合成工具 / 外部配音服务**：由用户确认选用的工具、音色与台词后生成干声，再统一落地导入本管线处理。

## 1. 声音与拟音设计原则（实录拟音优先 · 严禁白噪假枪石 · 必做多模态实听验真）

- **纪实/自然/器物物理声必须优先选用真实户外录音（`CC0 1.0` / `Public Domain` / 免版税单轨实录）**：风、雨、水、火、脚步、枪械击发/拉栓、金属碰撞、落石/石崩与飞鸟等高辨识度物理声，**严禁在写实/历史/纪实题材中用纯白噪/粉噪加包络或廉价正弦滑音硬造枪声、滚石与山风**——尤其无旁白、无音乐的裸露长空镜若用稳态合成低频噪，极易听出飞机机舱/排风扇式闷轰；同时注意：无音乐/稀疏对白的肃穆留白窗**不要默认硬垫带 `800–3800 Hz` 宽带摩擦噪的户外风声实录**（在静默衬底下易被听成电子“沙沙声”），应优先**彻底静默（`< -70 dBFS`）**或调用 `shape_clean_solo_bed(hp_hz=48, lp_hz=2100, lp_order=4)` 去弓毛嘶声的纯低音独奏器乐，仅当剧情明确需要户外风床时在混音遮蔽下使用或压暗压轻（`LPF ≤ 1400–1800 Hz`、`-46 ~ -50 dBFS`）并过 `audit_hiss_and_rustle()` 核验（免费单轨公有领域声源见 [references/mixing-cookbook.md](./references/mixing-cookbook.md) 第 2 节）；用户自有/商用授权素材直接优先采用，科技/UI/抽象动效或离线受限环境可自由采用程序化合成音效；
- **全时长多模态实听验真（防 AI 配乐偷塞人声、中后段隐藏杂响、接缝漏声与成品编码底噪）**：切勿盲信音效文件名或 AI 音乐生成器的“纯器乐”标签，也绝不能只听前 10 秒——必须对素材、母带及**最终封装 MP4 后从成品 AAC 音轨回抽的关键静默/独奏/衔接片段**逐秒实耳听检（杜绝只验 WAV 而忽略编码后底噪），及时拦截：① AI 纯器乐中后段突然插入的无词哼唱/英文演唱/骤起鼓点；② 实录素材中后段混入的碰麦撞击或欢快雀鸟啁啾；③ 跨场环境声衔接点暴露的 1 秒旧底噪或静默段松风“沙沙声”；
- **真实采样防机械复读与爆发瞬态闪避（Impact Ducking）**：连续同类物理动作（如连续击发、多波碎石碰撞）宜从实录长音频切取不同瞬态区间或做微移调与远近场叠混，配合 `apply_impact_ducking()` 在重击瞬间将垫乐快速压低 `-8 ~ -14 dB` 让出冲击动态；
- **短促微响杜绝廉价长混响 + 声画帧级对齐**：金属/轻击/UI 咔嗒等短促瞬态声使用高通滤波与干脆包络（`10–25ms` 阻尼），防止拖尾发糊变成出戏铃铛声；重要视觉冲击点与音效帧级对齐（可联动轻度镜头震动），远景环境善用适度低通与空间衰减营造纵深。

## 2. 情绪弧线、人声净空与静默留白

1. **分段落动态起伏**：随叙事起承转合调节织体与密度，杜绝单段垫乐平铺到底；
2. **旁白/对白净空保护与抗抽吸**：有人声段落适度压低配乐电平（参考 `-19 ~ -22 LUFS`）并在人声核心中频（`800Hz–3.5kHz`）留出清晰净空；句间避让推荐使用 `merge_gap_sec=2.6~3.2s` 长桥接配合半余弦斜坡防止句间“一下大一下小”抽吸（存量多层避让混音可先跑 `audit_bgm_pumping()` 与 `depump_bgm_short_gaps()` 抚平）；
3. **呼吸感与静默留白**：在情绪转折或关键揭示点敢于抽空配乐留白，增强张力。

## 3. 两种音频接入路径（由 AI 按项目复杂度自主选择）

- **路径 A · Remotion 原生多轨编排（适合轻量短片 / 已有成品音轨 / 仅需旁白+垫乐）**：直接在 Remotion 组合内用 `<Audio>` / `<Sequence>` 编排用户提供的配乐、旁白与音效，动态控制 `volume` 淡入淡出与避让；
- **路径 B · Python 48kHz 离线母带混缩（适合复杂多轨拟音 / 精细 EQ 避让 / 严格声学门禁的长片）**：拷贝或改造 [scripts/audio-mastering-template.py](./scripts/audio-mastering-template.py) 输出 `public/audio/<project>_score.wav`（`48kHz / 16-bit / 立体声`），经软限幅（True-Peak `≤ -1.0 dBFS`）与 `run_gate3_audit()` 自动核检后，在 Remotion 顶层以单一 `<Audio>` 接入。
