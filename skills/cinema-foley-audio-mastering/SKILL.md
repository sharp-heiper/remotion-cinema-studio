---
name: cinema-foley-audio-mastering
description: 通用纯代码 Remotion 视频的电影级原声配乐与拟音母带混音规范（不限题材，不含 AI 配音/TTS）：写实物理声优先选用实录拟音（兼容自有授权与合成音效），内置 Python 48kHz 离线母带混音、人声 Ducking、可编辑分轨与 Gate 3 真峰值自动质检模板。
---

# 通用电影级原声配乐与实录拟音混音规范

声音决定影片一半的电影质感。本技能为通用声音设计与离线母带参考，AI 可按剧本题材自由组合原声配乐、实录拟音（写实物理声推荐优先选用 CC0 1.0 实录素材，不强制）、用户自有素材、现代界面/科技音效或纯净留白；需要 Python 离线多轨混缩时，可按需拷贝或扩展内置模板并执行 Gate 3 声学自检：
- **开箱即用 Python 离线母带、SRT 同步、节拍包络提取与 Gate 3 自动质检引擎**：[scripts/audio-mastering-template.py](./scripts/audio-mastering-template.py)（支持 `--self-test` 全链路自测，以及 `--extract-beats score.wav --out src/beats.json --fps 30` 离线提取逐帧 `energy/bass/mid/high` 包络与重拍时间戳供 Remotion 100% 确定性精准踩点；内置 `load_voice_windows_from_srt` 一源多用读取字幕生成人声避让区间、`loop_with_crossfade`、`place_clip`、`synth_dry_micro_impact`、`apply_voice_ducking`、`apply_impact_ducking`、`apply_silent_windows`、`master_soft_limit` 与 `run_gate3_audit`）。
- **频段响度表、推荐免登录 CC0 实录声源速查与多切片混音配方**：[references/mixing-cookbook.md](./references/mixing-cookbook.md)。

## 1. 声音与拟音设计原则（实录拟音优先 · 严禁白噪假枪石 · 必做多模态实听验真）

- **纪实/自然/器物物理声必须优先选用真实户外录音（`CC0 1.0` / `Public Domain` / 免版税实录）**：风、雨、水、火、脚步、枪械击发/拉栓、金属碰撞、落石/石崩与飞鸟等高辨识度物理声，**严禁在写实/历史/纪实题材中用纯白噪/粉噪加包络或廉价正弦滑音硬造枪声、滚石与山风**，推荐优先从免登录公开实录库获取真实采样（见 [references/mixing-cookbook.md](./references/mixing-cookbook.md) 第 2 节渠道与 API 速查）；用户自有/商用授权素材直接优先采用，科技/UI/抽象动效或离线受限环境可自由采用程序化合成音效；
- **渲染前强制多模态实听验真（防 AI 配乐偷塞人声与素材错配）**：切勿盲信音效文件名或 AI 音乐生成器的“纯器乐”标签——在启动长片全量渲染前，必须导出关键混音片段（如开篇配乐、枪石爆发高潮、静默风声空镜）并通过多模态音频读取工具**亲自实听复核**，及时拦截：① AI 纯器乐配乐中混入的无词哼唱/呐喊/重金属电吉他或风格跳脱的轻快短笛；② 搜索关键词误匹配的昆虫振翅或欢快雀鸟啁啾；
- **真实采样防机械复读与爆发瞬态闪避（Impact Ducking）**：连续同类物理动作（如连续击发、多波碎石碰撞）宜从实录长音频切取不同瞬态区间或做微移调与远近场叠混，配合 `apply_impact_ducking()` 在重击瞬间将垫乐快速压低 `-8 ~ -14 dB` 让出冲击动态；
- **短促微响杜绝廉价长混响 + 声画帧级对齐**：金属/轻击/UI 咔嗒等短促瞬态声使用高通滤波与干脆包络（`10–25ms` 阻尼），防止拖尾发糊变成出戏铃铛声；重要视觉冲击点与音效帧级对齐（可联动轻度镜头震动），远景环境善用适度低通与空间衰减营造纵深。

## 2. 情绪弧线、人声净空与静默留白

1. **分段落动态起伏**：随叙事起承转合调节织体与密度，杜绝单段垫乐平铺到底；
2. **旁白/对白净空保护**：有人声段落适度压低配乐电平（参考 `-19 ~ -22 LUFS`）并在人声核心中频（`800Hz–3.5kHz`）留出清晰净空；
3. **呼吸感与静默留白**：在情绪转折或关键揭示点敢于抽空配乐留白，增强张力。

## 3. 两种音频接入路径（由 AI 按项目复杂度自主选择）

- **路径 A · Remotion 原生多轨编排（适合轻量短片 / 已有成品音轨 / 仅需旁白+垫乐）**：直接在 Remotion 组合内用 `<Audio>` / `<Sequence>` 编排用户提供的配乐、旁白与音效，动态控制 `volume` 淡入淡出与避让；
- **路径 B · Python 48kHz 离线母带混缩（适合复杂多轨拟音 / 精细 EQ 避让 / 严格声学门禁的大片）**：拷贝或改造 [scripts/audio-mastering-template.py](./scripts/audio-mastering-template.py) 输出 `public/audio/<project>_score.wav`（`48kHz / 16-bit / 立体声`），经软限幅（True-Peak `≤ -1.0 dBFS`）与 `run_gate3_audit()` 自动核检后，在 Remotion 顶层以单一 `<Audio>` 接入。
