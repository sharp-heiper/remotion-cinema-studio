# 电影级原声与实录拟音混音实战配方（Python 离线母带）

本文档提供离线生成 `48kHz / 16-bit / 立体声` 电影母带音轨的标准声学参数与工程防坑清单。

## 1. 关键频段与响度参考表

| 音频轨层 | 建议响度 / 峰值目标 | 关键均衡与包络处理 |
| :--- | :--- | :--- |
| **背景配乐（有旁白段）** | `-19 ~ -22 LUFS` | `800Hz–3.5kHz` 温和衰减 `2.5–4.0 dB`（为人声清晰度留出净空）；`120Hz` 以下保持干净不轰鸣 |
| **背景配乐（纯画面抒情段）** | `-14 ~ -17 LUFS` | 随转场呼吸渐强（fade 0.8–1.5s），切入旁白前 `0.4s` 预先回落（Ducking） |
| **写实环境底噪（风/水/火/林）** | `-28 ~ -34 LUFS` | 推荐优先使用 CC0 实录长段（或用户自有素材）循环并做交叉淡化无缝拼接（Crossfade ≥ 2s），避免循环接缝咔哒声 |
| **爆发物理拟音（撞击/爆裂/重物）** | 峰值 `-3 ~ -1.5 dBFS` | 毫秒级卡死画面冲击帧；叠加 `apply_impact_ducking` 对垫乐瞬态闪避 `-10 ~ -14 dB`；远景回声叠 `180–340ms` 低通衰减延迟（截止 `2.2kHz`） |
| **细小物体碰撞（金属/石屑/纸张）** | 峰值 `-14 ~ -10 dBFS` | **严禁长尾混响**（否则变廉价铃铛感）；高通 `900Hz` + 超干阻尼衰减（`~13ms`） |
| **情绪绝对静默窗** | `-∞ dBFS`（全抽空） | 在最强情感冲击或纯黑留白前用 `0.25s` 快速淡出，留足 `3–6s` 彻底真空，再以破晓/新乐章柔和拉起 |

## 2. 推荐免登录直连 CC0 实录拟音渠道与叠混配方（推荐选用，不强制）

- **选型弹性与版权核验建议**：写实物理声推荐优先选用免版权纠纷的 `CC0 1.0` / `Public Domain Mark 1.0` 实录素材，但**不作强制约束**——用户提供的自有/商用授权素材直接优先使用；若选用 `CC BY` / `CC BY-SA` 素材须向用户说明署名或同方式共享要求，主动避开 `licenseurl` 不明或含 `NC`（非商用）限制的野生音频；科技/UI/几何动效或离线受限环境可自由使用程序化合成音效。
- **免 Key / 免登录公开 CC0 实录声源速查**：
  - **Internet Archive（CC0 检索 API 与直链）**：检索接口 `https://archive.org/advancedsearch.php?q=<关键词>+AND+mediatype:audio+AND+licenseurl:*zero*&fl[]=identifier&fl[]=title&fl[]=licenseurl&rows=15&output=json`，再读取 `https://archive.org/metadata/<identifier>` 挑选无损 `.wav` / `.flac` 从 `https://archive.org/download/<identifier>/<filename>` 直连获取（经典 CC0 实录馆藏如 `GOLD_TAPE_35_Gun_Shots` 户外老式枪械连发与山谷回声、`SSE_Library_ROCKS` 24-bit 巨石崩落撞击）；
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
- **分轨重混同构一致（Stem Parity）**：使用 [audio-mastering-template.py](../scripts/audio-mastering-template.py) 的 `compute_master_limiter_gain()` 与 `export_audio_stems()`，使各分轨（`dialogue` / `music` / `foley`）携带共享立体声联动母线限幅包络导出；并通过 `reconstruct_master_from_stems()` 验证按导出 manifest 参数重混分轨后与正式交付母带的波形最大绝对误差 `< 1e-4`；
- **Gate 3 磁盘 WAV 硬门禁**：调用 `run_gate3_audit()` 时一律优先直接读取并审计**最终写盘的 WAV 文件真峰值（True Peak ≤ -1.0 dBFS / dBTP）**，阻断「只测内存数组或只传单个安全文件却放行超标磁盘产物」的分裂核验路径；
- **Gate 4 `loudnorm`-first 真峰值门禁**：最终成片走 `qa-gate-runner.mjs gate4` 时以 `loudnorm` 实测 `True Peak` 为第一准则（`> -1.0 dBTP` 直接拒收，不被 `volumedetect` 的采样峰值误放行），可通过 `--report` 输出审计 JSON 备查；
- **声学与语义基线**：确认纯黑/绝对静默区间 RMS `< -80 dBFS`（零串漏底噪）；确认写实枪声、滚石、山风等均为真实户外实录质感，且纯器乐轨道全程无违和人声抢戏；
- 确认 Remotion 顶层仅用单一 `<Audio src={staticFile('audio/<name>.wav')} volume={1} />` 同步渲染，最终封装为 `AAC 48kHz 立体声 256kbps`。
