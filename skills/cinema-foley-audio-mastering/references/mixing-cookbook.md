# 原声配乐与实录拟音混音实战配方（Python 离线母带）

本文档提供离线生成 `48kHz / 16-bit / 立体声` 电影母带音轨的标准声学参数与工程防坑清单。

## 1. 关键频段与响度参考表

| 音频轨层 | 建议响度 / 峰值目标 | 关键均衡与包络处理 |
| :--- | :--- | :--- |
| **背景配乐（有旁白段）** | `-19 ~ -22 LUFS` | `800Hz–3.5kHz` 温和衰减 `2.5–4.0 dB`（为人声清晰度留出净空）；`120Hz` 以下保持干净不轰鸣 |
| **背景配乐（纯画面抒情段）** | `-14 ~ -17 LUFS` | 随转场呼吸渐强（fade 0.8–1.5s），切入旁白前 `0.4s` 预先回落（Ducking） |
| **写实环境底噪（有旁白/配乐衬底）** | `-28 ~ -34 LUFS` | 推荐优先使用 CC0 / Public Domain 单轨户外实录（或自有素材）循环并做交叉淡化无缝拼接（Crossfade ≥ 2s），避免循环接缝咔哒声 |
| **肃穆裸露静默 / 极简独奏 / 户外微风** | 静默 `< -70 dBFS`；独奏 `-31 dBFS`（`2k–6k < -58`）；风床 `-46 ~ -50 dBFS` | 肃穆留白或稀疏对白优先纯静默（`< -70 dBFS`）或 `shape_clean_solo_bed(hp_hz=48, lp_hz=2100, lp_order=4)` 低通去嘶纯独奏；确需户外风床须单轨实录压暗 `LPF 1.4–1.8 kHz`、`-46 ~ -50 dBFS`（避免 `800–3800 Hz` 树叶摩擦沙沙声）并过 `audit_hiss_and_rustle()` |
| **爆发物理拟音（撞击/爆裂/重物）** | 峰值 `-3 ~ -1.5 dBFS` | 毫秒级卡死画面冲击帧；叠加 `apply_impact_ducking` 对垫乐瞬态闪避 `-10 ~ -14 dB`；远景回声叠 `180–340ms` 低通衰减延迟（截止 `2.2kHz`） |
| **细小物体碰撞（金属/石屑/纸张）** | 峰值 `-14 ~ -10 dBFS` | **严禁长尾混响**（否则变廉价铃铛感）；高通 `900Hz` + 超干阻尼衰减（`~13ms`） |
| **情绪绝对静默窗** | `-∞ dBFS`（全抽空） | 在最强情感冲击或纯黑留白前用 `0.25s` 快速淡出，留足 `3–6s` 彻底真空，再以破晓/新乐章柔和拉起 |

## 2. 推荐免登录直连 CC0 实录拟音渠道与叠混配方（推荐选用，不强制）

- **选型弹性与版权核验建议**：写实物理声推荐优先选用免版权纠纷的 `CC0 1.0` / `Public Domain Mark 1.0` 实录素材，但**不作强制约束**——用户提供的自有/商用授权素材直接优先使用；若选用 `CC BY` / `CC BY-SA` 素材须向用户说明署名或同方式共享要求，主动避开 `licenseurl` 不明或含 `NC`（非商用）限制的野生音频；科技/UI/几何动效或离线受限环境可自由使用程序化合成音效。
- **免 Key / 免登录公开 CC0 实录声源速查**：
  - **Internet Archive（CC0 / Public Domain 单轨实录库）**：检索接口 `https://archive.org/advancedsearch.php?q=<关键词>+AND+mediatype:audio+AND+(licenseurl:*zero*+OR+licenseurl:*publicdomain*)&fl[]=identifier&fl[]=title&fl[]=licenseurl&rows=15&output=json`，再读取 `https://archive.org/metadata/<identifier>` 挑选无损 `.wav` / `.flac` 从 `https://archive.org/download/<identifier>/<filename>` 直连获取（含 **Radio Aporee** `aporee_*` · `Public Domain Mark 1.0` 单轨连续户外自然实录库，可避免多轨音效合集内嵌切轨撞击/报号杂响；另有 `GOLD_TAPE_35_Gun_Shots` 枪械与 `SSE_Library_ROCKS` 24-bit 巨石采样）；
  - **GitHub 免鉴权 CC0 音效仓库（`raw.githubusercontent.com` 直连）**：如 `lavenderdotpet/CC0-Public-Domain-Sounds`（聚合 Kenney `kenney_impactsounds` 金属/石材碰撞与自然雷雨等 CC0 采样包）、`Deases/GunLib`（CC0 近场武器击发与金属拉栓机械声）；
  - **Wikimedia Commons API**：通过 `https://commons.wikimedia.org/w/api.php` 搜索 `filetype:audio` 并核查 `extmetadata.LicenseShortName`（优先筛选 `CC0` / `Public domain` 水流、柴火、山风、禽鸣实录）。
- **实录拟音高质感三招**：
  1. **多切片防机械复读**：连续多次同类动作（如多记枪声、连续落石）从实录长音频切取互不重叠的不同瞬态段落，或用 `scipy.signal.resample_poly` 做 `±1.5 ~ ±5` 半音微移调，避免单采样机械连播；
  2. **远近场分层叠混**：主声层保留带自然空间尾韵的户外实录，起振前段按 `20%–35%` 叠一层干脆近场瞬态（或金属机械动作声、`50–90Hz` 短促低频冲击），兼顾开阔空间感与近场冲击力；
  3. **爆发瞬态配乐闪避（Impact Ducking）**：重击发生前 `30–40ms` 快速压低背景配乐 `-10 ~ -14 dB`，保持 `0.4–0.6s` 后经 `0.45–0.6s` 平滑恢复（可直接调用模板 `apply_impact_ducking()`）。

## 3. 防削波总母带软限幅器（Python `numpy` 参考）
```python
import numpy as np

def master_soft_limit(stereo: np.ndarray, ceiling_db: float = -1.0, knee_ratio: float = 0.75) -> np.ndarray:
    """C1 连续单位增益软拐点限幅器：拐点以下保持严格 1:1 零染色零音量跳变，超限瞬态平滑渐近压制在 <= ceiling_db"""
    ceiling = 10.0 ** (ceiling_db / 20.0)
    peak = float(np.max(np.abs(stereo)))
    if peak <= ceiling:
        return stereo.copy()
    knee = ceiling * max(0.1, min(0.95, knee_ratio))
    headroom = max(1e-9, ceiling - knee)
    mag = np.abs(stereo)
    compressed = np.where(mag <= knee, mag, knee + headroom * np.tanh((mag - knee) / headroom))
    return np.clip(np.sign(stereo) * compressed, -ceiling, ceiling)
```

## 4. 分轨重混一致性、磁盘真峰值核验与 Gate 4 终验
脚本混缩完成后必须打印每幕分段的 **RMS (dBFS)** 与 **Peak (dBFS)**，并导出关键高潮片段（开篇配乐 / 战斗撞击 / 静默空镜）亲自多模态实听复核：
- **分轨重混同构一致（Stem Parity）**：使用 [audio-mastering-template.py](../scripts/audio-mastering-template.py) 的 `compute_master_limiter_gain()` 与 `export_audio_stems()`，使各分轨（`dialogue` / `music` / `foley`）携带共享立体声联动母线限幅包络导出；并通过 `reconstruct_master_from_stems()` 验证按导出 manifest 参数重混分轨后与正式交付母带的波形最大绝对误差 `<= 1e-3`；
- **Gate 3 磁盘 WAV 硬门禁**：调用 `run_gate3_audit()` 时一律优先直接读取并审计**最终写盘的 WAV 文件真峰值（True Peak ≤ -1.0 dBFS / dBTP）**，阻断「只测内存数组或只传单个安全文件却放行超标磁盘产物」的分裂核验路径；
- **Gate 4 `loudnorm`-first 真峰值门禁**：最终成片走 `qa-gate-runner.mjs gate4` 时以 `loudnorm` 实测 `True Peak` 为第一准则（`> -1.0 dBTP` 直接拒收，不被 `volumedetect` 的采样峰值误放行），可通过 `--report` 输出审计 JSON 备查；
- **声学与语义基线**：确认纯黑/绝对静默区间 RMS `< -80 dBFS`（零串漏底噪）；确认写实枪声、滚石、山风等均为真实户外实录质感，且纯器乐轨道全程无违和人声抢戏；
- 确认 Remotion 顶层仅用单一 `<Audio src={staticFile('audio/<name>.wav')} volume={1} />` 同步渲染，最终封装为 `AAC 48kHz 立体声 256kbps`。

---

## 5. 既有配乐「保原曲强化」、CC0 老磁带报号与 AI 纯器乐人声拦截配方（v3.26.0）

1. **优先区分「保原曲强化」与「全曲重制」**：若成片已有观众认可的原声主旋律与干净人声分轨，优化配乐时切忌直接整曲替换，应先提供**保原曲母带强化**与**重制新乐章**分档选样。走保原曲强化时，可用已对齐的干净人声总线与原母带做**相位抵消分离**（`bg_est = orig_master - voice_bus`，实测可获 `≥ 25 dB` 人声隔离），再仅对分离出的纯配乐/拟音轨调用 [audio-mastering-template.py](../scripts/audio-mastering-template.py) 的 `enhance_bgm_stem_cinema()`（低频大提琴基座补厚 `40–160Hz +3.2 dB` + 温和模拟饱和暖化 + 柔化 `3.2–5.6kHz` 数码尖刺 + `8.2kHz+` 空气感 + `cinema_hall_reflections()` 音乐厅早期反射展宽近单声道段落）与 `make_sub_impact_thump()`（为既有枪声/落石补 `55Hz` 物理亚低音重击），最后与零染色的原始人声总线合轨并走 8× 真峰值软限幅（`-1.55 dBTP` WAV 裕量），`-c:v copy` 五秒无损替换封装。
2. **CC0 老磁带前导人工报号硬拦截**：公开实录库中的经典广播音效磁带（如 `GOLD_TAPE_*`）开头 `5–14s` 常带有英文人工报号（`"Number three"` / `"One"`）与磁带启停声，任何下载的实录素材在切片循环前必须多模态实听，跳过前导报号区间后再做无缝拼接。
3. **AI 纯器乐全曲实听防中段偷塞人声**：外部 AI 音乐生成模型即便提示词写明 `no vocals / no choir`，遇到 `emotional / uplifting / epic / military` 等触发词仍极易在 `18–25s` 之后突然插入女声吟唱或男声合唱；提示词宜改用具体古典室内乐/管弦器乐编排词，且**必须听完全曲（绝不只听前 10 秒）**，发现中段人声立刻拒收或仅裁取经实听验证绝对纯净的前段乐句。
4. **尖锐风哨与机械复读禽鸣定点减负**：对持续空洞刺耳的风声先跑 FFT 分频定位共振峰（典型如 `380–760Hz`），调用 `tame_spectral_band_windows()` 施以 `-5 dB` 平滑带阻并轻托一层真实户外深风底噪；对同一采样连续机械重复 4–5 声的禽鸣/动物声，先按目标频段（如 `1.2–6.5kHz`）包络精确定位每次起止，保留第 1 声原声并通过 `echo_source_window` 叠远山立体声散射回声，对后续重复声平滑衰减，既保留标志性原音色又彻底消除机械循环出戏感。

---

## 6. 多层避让去抽吸、裸露静默防沙沙声、独奏去嘶声与成片实听规范（v3.28.0）

1. **句间长桥接平滑避让，杜绝多层叠加“一下大一下小”**：
   - 人声避让 `apply_voice_ducking()` 在长对话/独白场景建议传入 `merge_gap_sec=2.6~3.2`（配合 `attack_sec=0.65, release_sec=1.40, duck_db=-3.5`），将句间短停顿桥接为平稳连续声床，仅在 `≥ 4.5s` 真戏剧留白缓缓呼吸；
   - **严禁**在已带人声避让的音轨上再用短窗口（`< 0.8s`）给无声间隙二次加增益（会叠加成 `+12 ~ +18 dB` 锯齿抽吸）；遇到历史工程残留抽吸，先用 `audit_bgm_pumping()` 量化扫描全片，再调用 `depump_bgm_short_gaps()` **仅平滑下拉短停顿冒头尖峰**（严禁反向猛提人声段以免放大分离残余或遮盖对白）。
2. **四类静默与独奏底噪陷阱防治**：对 `15–30s` 无旁白/稀疏对白的肃穆裸露镜头或单件独奏段落，须避开以下四类听感伪影并过 `audit_hiss_and_rustle()`：
   - ① **严禁窄带扫频共振哨风**（`250–750 Hz` 占比超 `70%`，听感如鬼片/UFO）；
   - ② **严禁稳态代码粉/褐噪裸放**（`20–120 Hz` 占比近 `50%` 于 `-28 dBFS`，听感如飞机机舱/排风扇）；
   - ③ **严禁将 `800–3800 Hz` 户外松风/树叶摩擦声直接裸垫于 `-38 ~ -43 dBFS` 静默中**（实录林风虽无低频闷轰，但其树叶宽带摩擦占比常达 `40%–70%`，在静默衬底下听感仍与电子“沙沙声”无异；肃穆留白应优先 `< -70 dBFS` 纯静默，确需户外风床须有配乐/人声遮蔽或压暗 `LPF 1.4–1.8 kHz`、`-46 ~ -50 dBFS`）；
   - ④ **严禁低音独奏弦乐保留过量 `2k–6k Hz` 弓毛空气嘶声**：采用纯低音独奏器乐时，调用 `shape_clean_solo_bed(hp_hz=48.0, lp_hz=2100.0, lp_order=4, target_rms_db=-31.2)` 滚降弓毛嘶声（确保 `2k–6k Hz < -58 dBFS`、`6k–12k Hz < -75 dBFS`）。
3. **纯器乐 AI 伴奏提示词、接缝掩蔽与试听先行**：
   - AI 生成器乐垫乐时，提示词避免堆叠 `NO vocals` 等否定词或泛用 `piano` 词（仍易在中段触发无词吟唱或突入现代鼓点/强齐奏），优先指定具体独奏低音室内乐并听完全曲，仅裁取经实听验证绝对纯净的静谧乐段且对齐全片调性；
   - 跨场替换环境底噪或配乐时，淡入须提前卡在前句尾音结束处（杜绝切换前露 1 秒旧底噪），淡出收束须顺延掩蔽进后场强人声/呐喊内部；大幅改动先导出 `A / B / C`（含无音乐极轻留白对照）试听确认后再无损封装。
4. **最终封装 MP4 的 AAC 回抽实耳听检与干底人声保护**：无损 `-c:v copy` 封装交付前，必须用 `ffmpeg` 直接从**成品 MP4 的 AAC 音轨**回抽关键静默、独奏与转场衔接片段进行多模态实耳复听（确保编码重采样未引入可察觉底噪）；对于干底静默衬托下的人声切片，仅在实耳确能听出明显句间底噪时才施加温和向下扩展门限，避免无故门限剪伤自然字头与尾音气口。
