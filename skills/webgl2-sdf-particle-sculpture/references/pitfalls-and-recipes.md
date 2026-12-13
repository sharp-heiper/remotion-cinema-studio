# WebGL2 写意粒子造物实战踩坑宝典与核心代码配方

本文档浓缩多轮高强度视觉审校中真实踩过的 **20 大高频翻车陷阱** 与精确修复配方，新建任何粒子/3D 人物项目前必读。

---

## 陷阱 1：过度具象骨骼木偶（“太具体、看着很丑”）
- **症状**：试图用 12–16 节胶囊 + 骨骼蒙皮驱使全身粒子在画面里硬演“弯腰、抬腿、双臂平伸、高举线框物体、空中大字跃起”等琐碎具象动作，结果肩/膝出现重叠球节环，画面退化为僵硬低模玩偶。
- **根治原则**：
  - 静态/慢韵主体（雕像、守望剪影、器物、建筑）：用 **Smooth-Union SDF (`smin`)** 一体融合躯干与肢体大形，辅以微呼吸、衣袂随风扰动、点光源明暗与粒子星雾流动表达生命感；
  - 高速跃升/强抒情/能量爆发瞬间：彻底放弃人形摆拍，改用 **35,000–48,000 颗粒子编织的多股 3D 参数化星河丝带光流**（见下方配方 B），视觉张力远超僵硬木偶。

## 陷阱 2：偷懒删手臂或大裙摆导致“花瓶/保龄球瓶/无臂棋子”
- **症状**：为躲避木偶感，把人物简化为“头 + 宽大椭球披风（下摆比肩宽）且不画手臂”，渲染出来像陶瓷花瓶、保龄球瓶或断臂维纳斯。
- **根治原则**：
  - **严格干练 V 字比例**：肩宽（如 `±0.12`）明显宽于束腰（如 `0.088`），衣摆适度收束，绝不做下宽上窄的梨形大肚；
  - **完整自然双臂 + 清晰负空间**：用 `smin` 将自然下垂/手持器物/交叠的双臂柔和并入肩颈，同时在**手臂内侧与腰身之间留出可见缝隙**，一眼辨出挺拔完整的人体轮廓；
  - **对坐构图采用 3/4 侧面**：双人对坐围火/交谈时绝不可正面直坐（易成并排花瓶），须转向 `±65°–70°` 3/4 侧面屈膝向内，视觉叙事立刻成立。

## 陷阱 3：截断悬空导致“残缺断肢”
- **症状**：简单用包围盒或 `y > cutY` 硬截断下半身，造成悬浮腿根或整齐刀切边缘。
- **根治配方（泼墨星雾溶散）**：
  ```glsl
  // 在底座/衣摆下沿区段施加渐进星雾飘散与透明度衰减（绝不硬裁切）
  float lowerSoft = smoothstep(-0.74, -0.18, a_pos.y);
  float mistDrift = (1.0 - lowerSoft) * (0.06 + fract(seed * 11.3) * 0.22);
  pos.x += mistDrift * (0.4 + u_windStrength * 0.65);
  pos.y -= mistDrift * 0.28;
  windFade *= (0.12 + 0.88 * lowerSoft);
  ```

## 陷阱 4：几何圆锥假火焰（“尖顶三角帽子”）
- **症状**：用 `r = (1 - h) * R` 单一圆锥分布采样火焰粒子，视觉上像一顶立在地上的锐利尖帽。
- **根治配方**：拆分为 **宽矮余烬炭堆（60% 粒子，扁平宽半径 `r = sqrt(rand) * R`）+ 3–4 股相位错开的正弦扭动火舌与上浮火星（40% 粒子）**。

## 陷阱 5：亮背景（云海/白昼天空）出现脏灰圆斑
- **症状**：柔焦光斑在暗夜里很美，一叠到浅色天空/云海上就变成一圈发黑发灰的脏斑。
- **成因**：WebGL2 `premultipliedAlpha: true` 合成到网页层时，标准源覆盖公式为 `dst = srcRGB + dst * (1 - srcA)`；若光斑输出 `srcA = a`，即使 `srcRGB` 是亮色，半透明边缘仍会衰减底层高亮像素。
- **根治配方**：
  ```glsl
  // 发光柔焦光斑与飘散光带大幅压低输出 Alpha，近似真物理叠光（Additive）且不吃底色！
  if (v_soft > 0.88) {
    float disk = smoothstep(0.50, 0.24, r);
    float a = disk * v_alpha;
    if (a < 0.008) discard;
    fragColor = vec4(v_col * (0.84 + 0.34 * smoothstep(0.46, 0.0, r)) * a, a * 0.20);
    return;
  }
  float outA = v_soft > 0.44 ? (a * 0.30) : a;
  fragColor = vec4(c * a, outA);
  ```

## 陷阱 6：用 2D `scale` / `offsetY` 跳变冒充 3D 运镜
- **症状**：镜头固定在正面 `z` 轴，靠突然切大 `scale` 和下移 `offsetY` 实现“特写”，看着像 PPT 放大图片。
- **根治配方 A（真 6 自由度 3D 摄影机 GLSL 核心）**：
  ```glsl
  uniform vec3 u_camPos;
  uniform vec3 u_camTarget;
  uniform float u_fov;     // 建议 1.44 ~ 1.64
  uniform float u_roll;    // 建议 ±0.015 ~ 0.025 rad
  uniform float u_defocus; // 0 = 锐利合焦，1 = 光学浅景深虚化（用于绕肩推镜转场）

  vec3 ro = u_camPos;
  vec3 fwd = normalize(u_camTarget - ro);
  vec3 worldUp = abs(fwd.y) > 0.98 ? vec3(0.0, 0.0, -1.0) : vec3(sin(u_roll), cos(u_roll), 0.0);
  vec3 right = normalize(cross(fwd, worldUp));
  vec3 up = cross(right, fwd);

  vec3 rel = pos - ro;
  float dz = dot(rel, fwd);
  float aspect = u_res.x / max(1.0, u_res.y);
  float px = (dot(rel, right) * (u_fov / dz)) / aspect;
  float py = (dot(rel, up)    * (u_fov / dz));
  // 光学散焦：放大点径并同步柔化轮廓、微降透明度
  float defocusSpread = 1.0 + u_defocus * 2.65;
  gl_PointSize = clamp(baseSz * defocusSpread * (4.28 / dz), 1.25, 5.8 + u_defocus * 14.0);
  v_alpha = clamp(alpha * (1.0 - u_defocus * 0.42), 0.0, 1.0);
  v_soft  = mix(soft, 0.92, clamp(u_defocus * 0.85, 0.0, 0.85));
  ```

## 陷阱 7：安全距裁切与字幕遮挡
- **症状**：高举物体或向上推进镜头撞到顶部宽银幕压边（通常 `50px`），或人物下肢/坐姿被底部字幕区（`188px`）压住。
- **根治原则**：粒子系统在向上推移或切换高大剪影时，同步用平滑插值回调垂直基准偏移，并在 `qa-stills-template.mjs` 中必抽高点帧与有台词帧逐帧目视核验。

## 陷阱 8：伏身/前倾姿态“无颈陷头”与“持物臂粘连成象鼻”（局部放大高频雷区！）
- **症状**：绘制伏身、前倾瞄准或操作器物的人物剪影时，若省略独立脖颈直接把头叠在肩顶，且采样包围盒 `maxY` 偏小削到帽顶，画面会出现“无颈驼背怪 + 扁平帽饼浮在背上”；若双臂与长条器物排在同一条直线上，会融合成一根僵硬长棍/象鼻。
- **根治配方**：
  1. **必建独立脖颈段**：肩顶与头部之间必须用独立 `sdCapsule` 留出清晰的脖颈缩窄段与下颌转折，同时将 `sampleSdfBox` 的 `maxY` 至少高出帽顶 `+0.10`；
  2. **肘部下折留三角负空间**：前托手臂须先向下方折至肘部，再向上托住长条器物中前段，在胸、肘与长物之间形成清晰可辨的**三角形透空负空间**。

## 陷阱 9：手持发光器物贴腕变“发光肿拳头”与背负长物贴帽变“头顶天线”
- **症状**：把提灯/灯笼直接用椭球采样在手腕末端坐标上，且与人物同属亮金白色系，局部看就像手腕长出一只发光的巨大肿拳头；背负的长物若紧贴耳侧竖直伸出，会像从帽子里长出的天线或羽毛。
- **根治配方（垂挂器物三层结构法）**：
  1. 手腕收细停在上方，下方留出清晰夜空空隙，用**细弧形提梁/提绳（~160 点低亮度框架点）**垂挂起独立器物轮廓（顶盖 + 两侧细支架 + 平底底座，使用材质 `kind=0` 暗金属轮廓）；
  2. 仅在器物玻璃罩内部中央放置**紧凑小体积暖橙焰心（`kind=2`，半径控制在人体头宽的 35%–40% 内）**，再以点光源 `u_pointPos` 向上轻柔反照衣袖与肩头；
  3. 背负长物须加大斜角（`30°–40°`）斜移远离头帽外轮廓，确保头部剪影纯净无杂物。

## 陷阱 10：粒子“特写死白”与“中远景半透明发淡”两难（v3.17 实战解耦配方）
- **症状**：简单调低 `opacity` 或整体曝光以压制特写过曝时，中远景人物立即变半透明，背景山脊直接穿透胸膛；反之拉高密度与曝光，镜头推近（`dz < 2.25`）时叠加星点立刻三通道爆纯白丢失质感。
- **根治配方（实心不透明与高光压缩解耦）**：
  1. 在 [ParticleSculptureCanvas.tsx](../resources/ParticleSculptureCanvas.tsx) 中启用内置 **近景距离能量补偿**（`closeupDamp`, 默认 `0.45`：仅在 `dz < 2.25` 区间生效，中远景保持 `1.0` 不降亮度）+ **保色相高光软滚降**（`highlightKnee`, 默认 `1.42`：超过拐点后对数压缩 RGB 峰值而非三通道截断成白块）；
  2. 需要强实心立体感时保持高 Alpha 包络，绝不靠全局降 `opacity` 来防白。

## 陷阱 11：2.5D 底稿浮雕大偏航/滚转运镜导致人物拉扁歪斜
- **症状**：从平面底稿生成的 3D 浮雕点云厚度仅约 `0.30–0.40`，一旦 6-DOF 摄影机施加较大水平偏航（`pos.x != target.x`）、仰俯角或滚转（`roll`），人物会出现明显的侧向压扁、透视梯形畸变或头重脚轻。
- **根治配方**：
  1. 使用 [CinemaCameraRig.ts](../resources/CinemaCameraRig.ts) 新增的 `createBasReliefJibRig()` 保持近平行光轴（`pos.xy ≈ target.xy`, `roll = 0`），通过**垂直摇臂升降（Pedestal/Jib）+ 宏大推拉（Dolly）+ 3D 焦外星尘视差**营造史诗运镜；
  2. 渲染前调用 `preflightCameraConstraints(kfs, opts, { basReliefMaxAngleDeg: 5 })` 自动拦截偏角超限（`bas-relief-skew`）；
  3. 人物落脚接地或崖边站位务必用 `projectRigPointToScreen(cam, footWorldPos, { width, height })` 实算脚底屏幕像素坐标，严禁靠目测猜坐标导致悬空踩空气或探出崖边。

## 陷阱 12：多人底稿重烘掏空躯干、手物裁切断腕与 2D/3D 材质割裂
- **症状**：重烘多人底稿时过度给头部加权（如 `> 2.5×`）或将平均点径压低至 `< 1.45`，会吸干躯干与下肢预算使人物变空心幽灵；用粗暴椭圆直接从人物手中裁下投掷物/道具会切掉手腕并把断指残影印到飞出的道具上；把扁平暗灰 2D 矢量道具叠在 3D 金光点云人物旁会产生强烈材质割裂。
- **根治配方**：
  1. **多人物底稿烘焙稳态**：头部加权严控在 `≤ 1.35×`，保持 `sz_mean ≈ 1.48–1.60`、`gamma ≈ 0.78`，优先保障头/躯干/下肢整体凝实连贯；
  2. **手物分离与材质统一**：沿解剖手腕/指缘精确分离道具并保留完整张开手形；飞出或独立运动的道具优先烘焙为**同材质 3D 多面体光点点云**，碰撞火花使用微米细线（`lineWidth = 0.65–1.2px`）而非粗大黄圆块。

## 陷阱 13：跨姿态 CSS 叠化重影与多余大光斑/轮廓掉屑干扰
- **症状**：两尊点数不等或坐标偏移的雕塑用 CSS `opacity` 交叉叠化会暴露双影重影；静谧诗卷或强调轮廓纯净的镜头中，大圆焦外光斑喧宾夺主，且轮廓柔雾在风力为 0 时仍从人物身上飘出碎屑。
- **根治配方**：
  1. 使用 [PointCloudFigurePresets.ts](../resources/PointCloudFigurePresets.ts) 的 `buildPairedMorphBuffers(bufA, bufB, { pairingMode: 'laminar', strata: 48, ... })` 或 [StardustSculptureCanvas.tsx](../resources/StardustSculptureCanvas.tsx) 的 `buildStardustMorphPair()` 做等点数层流配对，彻底消除固定 Y 桶造成的快速形变水平斑马条带；
  2. 需要“关大光斑、只留精致星屑”时直接选用 `starfield: 'stardust-only'` 或 `bokehField: 'monument-stardust'`；需要人物轮廓绝对凝实、环境星屑仅由外部独立吹入时传 `windStrength={0}` 与 `auraOpacity={0}`。

## 陷阱 14：纯 Additive 叠光人物发糊、双壳 3D 环绕重影与硬切假动作（v3.18 根治配方）
- **症状**：
  1. 人物点云若仅用单 Pass Additive 叠光加全屏无阈值 Bloom，前后层粒子互相透射叠加且中低亮度肌理全被模糊，人物面部与衣褶糊成一片发光雾团；
  2. 双壳点云若在剪影边缘保留固定厚度（如 `z = ±0.06`）且背面复制正面同亮度高亮轮廓，摄影机绕到 `±18°–26°` 侧角时，背面壳层从边缘伸出形成刺眼的“双轮廓残影”；
  3. 仅靠单张静态摆拍人物加独立平飞物体表现抛掷/发力动作，缺乏蓄力、出手的生物力学连贯感，观感僵硬。
- **根治配方**：
  1. **实体核心 + 高光阈值辉光**：启用 [StardustSculptureCanvas.tsx](../resources/StardustSculptureCanvas.tsx)（Pass 1A 开启 `DEPTH_COMPONENT16` 写实体暗芯深度并遮挡后层杂散光点，Pass 1B 用 `-0.0055` 微偏置叠加针尖 PSF `exp(-29*r²)` 光核，Pass 2A 仅对超过 `bloomThreshold`（默认 `0.58`）的真正高光做软膝盖辉光）；
  2. **真立体封闭双壳（零残影几何约束）**：使用 [bake-stardust-cloud.py](../scripts/bake-stardust-cloud.py) `--double-shell`，通过距离变换强制剪影边缘处厚度 `R_true = 0`（前后壳自然闭合无悬空缝隙），同时将背面半球压暗为均匀暗影面（`edge = 0, lum ≤ 0.26`），消除侧角双轮廓残影（注：单图 2.5D 浮雕仍受限于缺真实侧面厚度，实拍偏航严限 `≤ ±8°` 防透视拉扁；`>10°` 大环绕请走下方陷阱 15 真 3D 烘焙）；
  3. **动作张力表达 + 抛体无缝衔接**：小幅度慢节奏意象过渡可由 [PoseSequenceKinematics.ts](../resources/PoseSequenceKinematics.ts) 配合等点数分位层流配对及独立 3D 抛体物理驱动；**凡大幅度动作（抛石/冲锋/行走）严禁靠 4 帧静态点云硬 morph 或僵硬骨骼木偶强演，见下方陷阱 15 改走真 3D 动态定格雕塑 + 6-DOF 运镜 + 独立 3D 飞体**。

## 陷阱 15：静态底图硬切假动作、单图大角度扭曲、暗肢误抠断腿与低模折面硬边（v3.23.1 根治配方）
- **症状**：
  1. 将单张或 4 视图静态底图作为默认工作流并在强动作戏里同机位硬切两张摆拍图，极易产生**发力姿态违背常识**（如双手高举重物下一帧变单手甩臂）、**抛体轨迹反物理**（手已下压而物体仍向上漂浮）、**半身断腿悬空浮于前景之上**以及**次轮道具凭空闪现**；
  2. 稀疏点云（`< 25万`）叠加过大粒径（`sz > 1.0`）与数千颗外溢 `wisp` 粒子会导致五官衣纹发糊泛虚影；对单图 2.5D 点云做 `±20°–45°` 水平环绕则会拉扁扭曲；单阈值亮度抠像会吞没受暗光照射的小腿、绑腿或木拐杖导致“悬空断腿”；
  3. 盲目默认开启 `'galaxy'`（480 颗大圆焦外 + 24% 轮廓散尘）或火堆全屏飘散大圆晕，导致严肃人物/纪实镜头满屏脏圆斑喧宾夺主；在 Three.js 后期描边管线中对岩石开 `flatShading: true` 或用几何圆锥 `ConeGeometry` 充当火苗，会被 Sobel 边缘算子勾出低模三角铁丝网与三角形假火堆。
- **根治配方（纯代码/真 3D 优先，严禁默认推静态底图）**：
  1. **真 3D 舞台、真 3D 网格与程序化 3D 优先**：多主体遮挡与软阴影场景按需启用 [ThreeCinemaStage.tsx](../resources/ThreeCinemaStage.tsx)（程序化岩石须经顶点焊接生成平滑连续法线 `flatShading: false`，篝火须用多层高斯柔边流体火舌着色器并开启高热源护色）；高密星尘丰碑优先采用真 3D 网格（`.glb`/`.obj` → [bake-mesh-to-stardust.py](../scripts/bake-mesh-to-stardust.py) `--mesh` + `--diag-turntable`，自动处理 `det < 0` 镜像缩放法线与基础色贴图调制）或纯代码 WebGL2 几何/3D 星河丝带，**不再将单图或 4 视图静态底图作为默认推荐方案**；
  2. **强动作戏走空镜留白 + 纯代码 3D 飞体或连续视频**：严禁靠静态底图硬切、4 帧硬 morph 或僵硬木偶强演大幅度肢体动作；优先采用**环境留白 + 纯代码程序化 3D 飞体（初速度与重力方向严格一致、毫秒对齐撞击音效与碎屑尘浪）+ 6-DOF 运镜**，或接入连续动作视频走 `VideoStardustCanvas`；仅当用户主动供图兼容单图点云时，须启用 `bake-stardust-cloud.py` 双阈值迟滞连通域保护暗部小腿/拐杖不断裂、保证 `≥ 45万` 零孔洞采样、彻底清零 `wisp = 0`、收紧 `sz ≈ 0.62–0.86` 且严守 `≤ ±8°` 偏航；
  3. **纯净微米星尘默认 + 局部物理收束**：深底人物/雕塑默认采用零大圆斑的多层次高密微米细星点（`monument-stardust` / `stardust-only`），保证画面左右星尘均衡，火堆与灯火必须精准收束在光源上方热柱内，严禁用全屏散焦大圆斑敷衍冒充火堆。

---

## 配方 B：纯抽象多股 3D 星河丝带光流（高潮跃升/穿越特效）
在 CPU 端将 `a_pos` 编码为 `(u ∈ [0,1] 沿程比例, strand ∈ {0..4} 丝带股号, radialOff ∈ [0,1] 截面向外偏置)`，顶点着色器零 CPU 重建即可实时驱动 40,000+ 粒子沿 3D 样条曲线冲刺并绽散成星河：
```glsl
float headT = clamp(u_diveProg * 1.18, 0.0, 1.0);
float tailLen = mix(0.36, 0.88, smoothstep(0.05, 0.72, u_diveProg));
float s = clamp(headT - u * tailLen, -0.05, 1.05);
// 关键：彗头处宽度收束至 0.012（避免双叉开裂），尾流按 pow(u, 1.32) 渐宽舒展！
float strandAng = strand * 1.2566 + s * 5.8 - u_time * 1.4 + seed * 1.2;
float ribWidth = (0.012 + pow(u, 1.32) * 0.42) * (0.55 + 0.75 * radialOff);
```

---

## 配方 C：跨层地形遮挡、角色微表演、1 对 1 空间配对形变与连续注视点绕行（v3.16）

1. **跨层地形遮挡与山谷雾化（`terrainDepth`）**：当 3D 光点人物与 [TerrainSandboxCanvas.tsx](../../webgl2-shader-cinema/resources/TerrainSandboxCanvas.tsx) 同场构图时，给 `ParticleSculptureCanvas` 传入同源 `terrainDepth={{ peaks, undulation, mistDensity, mistHeight, mistColor }}`，顶点着色器执行带 `#define ZERO` 守卫的 10 步视线地形碰撞穿切遮挡，并同步山谷雾衰，让后山背后的粒子被山脊真实遮挡、同时用 `TerrainSandboxCanvas` 的 `pointLight={{ pos: resolvePerformedLanternLightPos(pose), ... }}` 让提灯反向照亮山脊；
2. **局部性能姿态与 GPU zero-copy 形变（`applyFigurePerformance` + `morphTargetData`）**：用 `applyFigurePerformance(basePts, { headYaw, rightArmRaise, lanternSwing, torsoLean })` 基于平滑枢轴权重驱动微表演，并始终配合 `resolvePerformedLanternLightPos(pose)` 同步点光源位置；当雕塑在两态之间蜕变时，使用 `sortPointsSpatiallyForMorph()` + `morphPointCloudBuffers()` 或直接把目标 `Float32Array` 传给 `<ParticleSculptureCanvas morphTargetData={...} morphProgress={t} />` 走 `location=3/4/5` GPU 顶点形变；
3. **连续 $C^1$ 注视点绕行与运镜预检**：在 [CinemaCameraRig.ts](../resources/CinemaCameraRig.ts) 中启用 `minTargetDistance` 时，推近轨迹穿越目标中心会自动沿 `computeChordLateralAxis()` 连续侧向绕过（杜绝过中心瞬跳），关键帧锁定前先跑 `preflightCameraConstraints(keyframes, options, constraints)` 提前拦截硬穿心、天顶极区锁死、停帧漂移与段间速率跳变；
4. **Props 驱动多流派选样与 3D 地形态势叠加范式**：多流派同帧比选、开篇凝形手法（`coalesceMode`）、雕塑质感切换（`StardustStyleContext`）与尾屏方案统一外露为 `MainCompositionProps` 枚举字段，支持零重构热切样片；战略路线推演可用透明 Canvas2D 等高线 + 虚线推进箭头 + 标注浮牌叠于深暗地形之上，无需重型 GIS 引擎即可出电影感。

---

## 陷阱 16：缩略宫格图掩盖五官黑洞/浮空双脚与虚浮火堆（1080p 1:1 / 2× 放大强制验收）
- **症状**：缩小的多宫格预览图看着整体氛围不错，放大到全屏（1080p）后立刻暴露人脸黑麻坑、帽檐下黑洞、鞋底连着平直地面黄条、底座缺失豁口或模糊暖圆点冒充火堆等低级瑕疵，直到最终整片渲染才被发现并返工。
- **根治配方（交付及整片渲染前强制关卡）**：
  1. 抽帧脚本导出完整 `1920×1080` PNG 后，生成审片拼图时必须额外包含 **1:1 原像素切片** 与 **真正 `2×` 像素放大局部特写框**，重点锁定：**每张人脸五官、帽檐与脖颈阴影、双手与道具、鞋底与地面接触缝（含双脚之间是否残余连接白/黄条）、独立火堆/光源位置**；
  2. 主智能体必须亲眼检视含 `2×` 特写的审片大图，并将高清对照图呈交用户确认后再启动全片/分段 MP4 渲染。

## 陷阱 17：高并发 GPU 重启引发 WebGL2 恢复竞态与缓存污染白闪/瞬黑
- **症状**：多路多页并发（如 `--workers 2 --concurrency 3` 及以上）超出 16GB 内存 / 8GB 显存主机负载上限时，Windows ANGLE GPU 进程易重启（`webglcontextlost`）。Windows 运行多轮编译与渲染期间空闲内存常剧烈波动（短时间可从 `6.8 GB` 骤降至 `3.6 GB`），不仅容易因多行 `at commitPassiveMountOnFiber` React 栈挤掉首行真实错误导致旧重试逻辑漏判、卡在原并发反复重试，更严重的是偶发「某段返回 0 退出码却混入 1 帧 `#FFFFFF` 纯白崩溃帧并被写入分段缓存」，而顶层 HTML 字幕却安然无恙。
- **根治配方**：
  1. 在 [ShaderCanvas.tsx](../../webgl2-shader-cinema/resources/ShaderCanvas.tsx) 与 [StardustSculptureCanvas.tsx](../resources/StardustSculptureCanvas.tsx) 内将 `delayRender` 句柄挂在 Ref 上：`webglcontextrestored` 仅负责递增 `contextEpoch` 触发重绘，直到 `useEffect` 完成整帧渲染、复核 `!gl.isContextLost()` 且执行 `gl.finish()` 后再释放 `continueRender()`；
  2. 重负载 WebGL2/多点云项目严禁主动推荐或手配超预算高并发（如在 16GB/8GB 主机硬推 `2×3`）；[qa-gate-runner.mjs](../../remotion-cinema-pipeline/scripts/qa-gate-runner.mjs) 在空闲内存 **`< 4.8 GB`** 时自动收紧至 `--workers 1 --concurrency <= 2`；
  3. **单分片入缓存前隔离 + `3→2→1` 阶梯降档**：`render-segments` 在每段写入 `segments_state.json` 缓存前强制执行 `assertSegmentPreCacheClean()` 亮度审计（检出白闪/骤黑立刻丢弃临时文件不污染缓存），日志采集同时保留首部 `[Error Summary]` 防止深栈挤掉根因，WebGL2/GPU/闪帧类故障统一触发 `4→2→1` / `3→2→1` / `2→1` 自动降档重试，最后再由 `Gate 4` 全片扫一遍兜底。

## 陷阱 18：底座雾化残留硬边、永续星海误伤与光点字“钢丝球乱缠”反模式
- **症状**：半身或裁切底座仅把 `lowerMistRange` 收窄或保底 `0.05` 时，底缘仍漂着一层碎亮噪点；雕塑消散为永续背景星海（`dissolvePersist > 0`）后若继续套用底座裁切，会把底部整片星空压黑；用“单字紧缩圆环 + `1px` 细折线轨迹 + 尖锐狂草艺术字”做片尾光点字时，视觉上会拧成一团混乱的“钢丝球毛线团”。
- **根治配方**：
  1. 启用 `persistStarMix <= 0.001` 保护门控让消散留存星点免受底座雾化裁切，同时用二次衰减 `lowerFade = lf * lf` 让裁切底缘归零渐隐；
  2. 光点署名（[LightDotCreditCard.tsx](../../remotion-cinema-pipeline/resources/LightDotCreditCard.tsx)）严禁用 `lineTo` 连线缠绕，保持简洁宽弧星涡入位 + 庄重纪实优先经典楷/宋体 + `0.055` 极微暖金底衬消除笔画 pinholes，无缝衔接请设 `backdrop="transparent"`。

## 陷阱 19：Canvas2D 扁椭圆径向渐变硬切线陷阱
- **症状**：直接在长宽比悬殊的 `ctx.ellipse(cx, cy, rx, ry, ...)`（`rx >> ry`）里填充圆形 `createRadialGradient(cx, cy, 0, cx, cy, rx)`，会沿上下平坦椭圆边界骤然截断，出现一条生硬的横向黑线/亮线。
- **根治配方**：一律先 `ctx.save(); ctx.translate(cx, cy); ctx.scale(rx, ry);`，再创建单位圆渐变 `createRadialGradient(0, 0, 0, 0, 0, 1)` 并 `ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.fill(); ctx.restore();`，让椭圆形径向晕光全方向零截断平滑过渡。

## 陷阱 20：星河丝带稀疏断头、ACES 漂白/偏橄榄黄绿与镜头横移露尖头（v3.26.0 根治配方）
- **症状**：
  1. 单层星河丝带粒子不足（`< 10 万`）、曝光偏低（`< 0.85`）且按尾程强衰减（`lum = 0.98 - tailFrac * 0.62`）时，尾段面积摊大但亮度掉半，观感显得又淡又少、半屏断尾；
  2. 为救淡而盲目拉高曝光并沿用高蓝通道高光色（`b >= 0.60`）时，Additive 叠光经 ACES 影调会瞬间漂白成惨灰银条；反之单纯压成高绿低蓝（如 `[1.0, 0.80, 0.28]`）又会在暗墨背景上泛出哑光橄榄黄绿；
  3. 丝带端点仅设在视口边缘附近（如 `x ≈ ±3.8`），镜头在 `6–10s` 内缓慢横移后，左/右端会退入画面内露出突兀尖头或钝尾，或上拱压住竖排书法诗句底字。
- **根治配方**：
  1. **四层 20 万+ 颗双带暖鎏金星河**：直接调用 [StardustSculptureCanvas.tsx](../resources/StardustSculptureCanvas.tsx) 导出的 `buildDualGalaxyRibbonBuffer(mainCurve)`（4 股紧编炽金丝绸核心脊 + 7 股宽阔星河主体 + 清晰分流的凌空副和声丝带 + 扬风星尘微星），配合低阈值柔和泛光（`exposure ≈ 1.35..1.48`、`bloomStrength ≈ 0.88..1.0`、`bloomThreshold ≈ 0.22..0.28`）；
  2. **防 ACES 漂白且杜绝偏绿的暖鎏金色板**：直接使用 `WARM_MOLTEN_GOLD_RIBBON_PALETTE`（`shadow: [0.76, 0.24, 0.03]`、`mid: [1.0, 0.50, 0.09]`、`highlight: [1.0, 0.82, 0.42]`、`ember: [1.0, 0.44, 0.08]`）；
  3. **端点越界外扩与文字谷底净空**：曲线左右起点按摄影机最大横移量向屏外多延展 `1.2–1.6` 世界单位（如 `x ∈ [-5.6, +4.8]`），确保全镜头起止两端无缝出入画；遇竖排诗卷或大标题区，主曲线须先顺势下沉让出清晰文字留白，再向开阔天幕双带分流跃升。
