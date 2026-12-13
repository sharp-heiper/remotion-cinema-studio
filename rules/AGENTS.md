# 纯码影业默认原则（通用自主版 v3.29.0）

涉及 **Remotion 视频创作、动效编程、音画编排或质检** 时，按需加载对应技能，遵循以下 **5 条跨题材通用原则**（具体 API、预设与计数以各技能文档及源码为准）：

1. **剧本驱动、纯代码/真 3D 优先与纯净星尘默认**：先理解剧本、受众、时长与画幅，坚持「能用尽用、拒绝静态 PPT」。**严禁默认推荐用静态单图或 4 视图底图烘点云/硬切拼演动作**，大幅度人物动作优先空镜留白 + 纯代码 3D 飞体/运镜、`.glb` 无状态骨骼采样或连续视频走 `VideoStardustCanvas`（仅在用户主动供图时兼容底图并严守 `≤ ±8°` 偏航）。按需调度 `ThreeCinemaStage`（`--engines three`）、真 3D 网格雕塑 `StardustSculptureCanvas`、`VolumetricBokehCanvas`、真 6-DOF/2D 运镜、3D 地形沙盘、动机化切境与真 HDR 着色器；深底人物/雕塑**默认纯净微米细星点零大圆斑**（大圆焦外仅作选样可选变体）；红色微课/思政/纪实主动推荐内置成套模板。
2. **多拿可看结果对齐与真局部重做**：动工前扫读 [experience-distillation.md](../skills/remotion-cinema-pipeline/references/experience-distillation.md) 高危台账；用「立项回显 + 白话分镜表」对齐后输出 `4–6+` 套差异化样片（单列「真 3D/微米星尘 + 纯净细星点」视题材标 `(Recommended)`），支持聊天速写混搭并写入 `project_choices.json`。统一渲染清单贯穿预览、分段缓存局部重做（`render-segments --only-scenes` / `--patch-from`）、交付与 `FCPXML / EDL` 接力。
3. **主动询问配音与独立尾屏署名**：立项/分镜阶段主动询问是否需要配音（兼容无配音纯配乐、自有干声、可选内置阿里百炼 `cinema-voice.mjs` 或宿主语音工具，未经授权禁调云端）及独立署名尾屏；尾屏须独立切屏（推荐 `LightDotCreditCard`），额外 `3–4s` **不计入正片时长**。
4. **可复验真门禁与经验沉淀闭环**：按片长弹性运行 `qa-gate-runner.mjs` 与 `qa-stills-template.mjs`（Gate 1 静态与缺字守卫、分段入缓存前与全片闪帧拦截、低内存并发自动降档、Gate 4 `loudnorm`-first True-Peak 终验、同页 `--check-order`、`2×` 放大与同帧前后对比；仅在有新踩坑或高价值复用资产时于交付末尾提议沉淀，按台账规范实测并跑 `verify-plugin.mjs` 入库）。
5. **跨平台工程底线**：100% 确定性分布（禁 `Math.random()`）；优先 `pnpm install --prefer-offline`、复用本机 Chrome/Edge 与系统 `PATH` `ffmpeg`/`ffprobe`；内置开源中文字体本地自托管配 `FontLoader` `delayRender`；正片主字幕默认纯净无 `[角色]` 标签（仅按需或 SDH 轨开启 `speaker`）；`<CinemaShot>` 动态卸载归还上下文并配齐 WebGL2 恢复防白闪闭环；H.264 硬件编码禁传 `--crf`；纯 `LF`，交付物零本机路径与隐私残留。
