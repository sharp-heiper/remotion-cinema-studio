/**
 * 纯码影业 · 真 6 自由度电影摄影机调度、统一连续正交基与镜头约束预检引擎（CinemaCameraRig v3.16.0）
 * - 统一导出 computeCameraBasis()（与 TerrainSandboxCanvas / ParticleSculptureCanvas / ShaderCanvas 完全同源）；
 * - 支持绕当前视轴真荷兰角滚转（任何朝向均有生效 roll）与跨天顶平行传输连续防翻转；
 * - 支持三种轨迹意图：'pass-through' / 'stop-at-keyframes' / 'constant-speed'；
 * - 内置 C¹ 连续绕避目标球保护（穿越注视点零跳变）与 preflightCameraConstraints() 镜头约束预检器。
 */

export type Vec3 = readonly [number, number, number];

export type CameraEasing = 'linear' | 'smooth' | 'cubic-in-out' | 'cubic-out';

export type CameraTrajectoryIntent = 'pass-through' | 'stop-at-keyframes' | 'constant-speed';

export interface CameraKeyframe {
  /** 关键帧所在绝对秒数（数组需按 sec 升序排列） */
  sec: number;
  /** 3D 相机位置 [x, y, z] */
  pos: Vec3;
  /** 3D 相机注视目标点 [x, y, z] */
  target: Vec3;
  /** 焦距视场系数（建议 1.35 ~ 1.85，默认 1.52） */
  fov?: number;
  /** 镜头荷兰角滚转（弧度，绕当前视线 fwd 旋转，建议 ±0.015 ~ 0.25，默认 0） */
  roll?: number;
  /** 光学散焦强度（0 = 锐利合焦，1 = 浅景深柔化散焦，默认 0） */
  defocus?: number;
  /** 可选物理对焦距离（>0 时同步驱动 TerrainSandboxCanvas / ParticleSculptureCanvas 景深移焦） */
  focusDistance?: number;
  /** 可选景深光圈系数（默认 0.65） */
  aperture?: number;
  /** 仅在 intent='stop-at-keyframes' 或 mode='keyframe' 时生效：从本关键帧过渡到下一关键帧的缓动曲线 */
  easing?: CameraEasing;
}

export interface CameraShakeEvent {
  /** 冲击发生的绝对秒数（与画面爆发帧及拟音时间戳毫秒对齐） */
  t: number;
  /** 震动振幅（世界坐标量级，建议 0.015 ~ 0.08，默认 0.035） */
  intensity?: number;
  /** 阻尼衰减时长（秒，建议 0.28 ~ 0.75，默认 0.42） */
  duration?: number;
  /** 主震荡频率（Hz，建议 16 ~ 28，默认 22） */
  freq?: number;
}

export interface CameraRigOptions {
  /** 路径插值模式（兼容旧字段）：'catmull-rom' 默认对应 'pass-through' | 'keyframe' 默认对应 'stop-at-keyframes' */
  mode?: 'catmull-rom' | 'keyframe';
  /** 显式轨迹意图：'pass-through' 连续经过 | 'stop-at-keyframes' 停靠关键帧 | 'constant-speed' 等弧长近似匀速 */
  intent?: CameraTrajectoryIntent;
  /** 是否允许样条过冲（仅 'pass-through' 有效，默认 false 严格单调无回摆） */
  allowOvershoot?: boolean;
  /** 相机与注视目标之间的最小安全距离（默认 0.18，防推近/环绕插值穿过主体导致朝向翻转） */
  minTargetDistance?: number;
  /** 手持呼吸微晃参考起始秒数（默认取首个关键帧 sec，确保按镜头本地时间独立抽帧一致） */
  localOriginSec?: number;
  /** 极轻微手持呼吸微晃强度（0 = 绝对三脚架锁定，建议 0.004 ~ 0.014，默认 0） */
  handheld?: number;
  /** 物理冲击镜头震动事件表 */
  shakes?: readonly CameraShakeEvent[];
  /** 确定性随机种子（用于手持微晃相位区分） */
  seed?: number;
}

export interface CameraBasis {
  fwd: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  /** 标记返回的 up 是否已预施加非零横滚角 roll（可枚举，经 JSON 往返保留） */
  upPreRolled?: boolean;
}

export interface CameraState {
  pos: [number, number, number];
  target: [number, number, number];
  fwd: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  fov: number;
  roll: number;
  /** 标记 up 向量是否已预施加横滚角 roll（可经 JSON 往返保留，防消费端二次叠加横滚） */
  upPreRolled?: boolean;
  defocus: number;
  focusDistance?: number;
  aperture?: number;
  /** 自动解算的连续水平方位角（弧度），直接驱动背景着色器 u_camYaw 视差 */
  yaw: number;
  /** 自动解算的垂直俯仰角（弧度），直接驱动背景着色器 u_camPitch 视差 */
  pitch: number;
  /** 当前帧累计的屏幕空间震动偏移 [dx, dy]（可用于同步 2D 前景层微震） */
  shakeOffset: [number, number];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

function applyEasing(t: number, mode: CameraEasing): number {
  const x = clamp(t, 0, 1);
  switch (mode) {
    case 'linear':
      return x;
    case 'smooth':
      return x * x * (3 - 2 * x);
    case 'cubic-out':
      return 1 - Math.pow(1 - x, 3);
    case 'cubic-in-out':
    default:
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }
}

function normalize3(x: number, y: number, z: number, fallback: Vec3 = [0, 0, -1]): [number, number, number] {
  const len = Math.hypot(x, y, z);
  if (len <= 1e-7) return [fallback[0], fallback[1], fallback[2]];
  return [x / len, y / len, z / len];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/**
 * 最小旋转平行传输（Bishop Frame / 最短弧罗德里格斯旋转）：
 * 将上一帧参考上向量 prevUp 沿 prevFwd -> nextFwd 的最短球面测地线无扭转搬运至新视线，
 * 使摄影机直接跨过天顶 (0, +1, 0) 或天底 (0, -1, 0) 时右轴与画面严格连续零翻转。
 */
export function parallelTransportUp(
  prevFwd: Vec3,
  nextFwd: Vec3,
  prevUp: Vec3
): [number, number, number] {
  const f0 = normalize3(prevFwd[0], prevFwd[1], prevFwd[2], [0, 0, -1]);
  const f1 = normalize3(nextFwd[0], nextFwd[1], nextFwd[2], f0);
  const d0 = dot3(prevUp, f0);
  const u0 = normalize3(
    prevUp[0] - f0[0] * d0,
    prevUp[1] - f0[1] * d0,
    prevUp[2] - f0[2] * d0,
    [0, 1, 0]
  );
  const c = clamp(dot3(f0, f1), -1, 1);
  const axisRaw = cross3(f0, f1);
  const s = Math.hypot(axisRaw[0], axisRaw[1], axisRaw[2]);
  let u1: [number, number, number];
  if (s > 1e-7) {
    const kx = axisRaw[0] / s;
    const ky = axisRaw[1] / s;
    const kz = axisRaw[2] / s;
    const kCrossU = cross3([kx, ky, kz], u0);
    const kDotU = kx * u0[0] + ky * u0[1] + kz * u0[2];
    const oneMinusC = 1 - c;
    u1 = [
      u0[0] * c + kCrossU[0] * s + kx * kDotU * oneMinusC,
      u0[1] * c + kCrossU[1] * s + ky * kDotU * oneMinusC,
      u0[2] * c + kCrossU[2] * s + kz * kDotU * oneMinusC,
    ];
  } else {
    u1 = u0;
  }
  const d1 = dot3(u1, f1);
  return normalize3(u1[0] - f1[0] * d1, u1[1] - f1[1] * d1, u1[2] - f1[2] * d1, u0);
}

/**
 * 统一连续右手系 3D 摄影机正交基求解（所有 max(|fwd.x|, |fwd.z|) > 1e-12 方位角平滑无翻转，横滚 roll 严格绕视线 fwd 施加）：
 * - 数学拓扑边界（Poincaré–Hopf 定理）：无状态单帧调用（省略 upHint）在水平赤道保持地平线水平时，
 *   唯一不可避免的退化回退阈值严格收敛在 max(|fwd.x|, |fwd.z|) <= 1e-12 的正天顶/正天底 (0, ±1, 0)。
 * - 若运镜轨迹需直接跨越正天顶/正天底，请通过 evaluateCameraRig()（内置最小旋转平行传输）、
 *   parallelTransportUp() 逐帧搬运参考方向，或显式传入连续的 upHint。
 * - 自定义 upHint 经 JSON 往返的兼容边界：若向 computeCameraBasis 传入了非默认 upHint 并带非零 roll，
 *   序列化为 JSON 时须保留返回的 upPreRolled 标记（如展开 `{ pos, target, ...basis, roll }` 或使用 `evaluateCameraRig()`），
 *   不要仅提取纯数组 `up` 丢弃 `upPreRolled`。
 * - TerrainSandboxCanvas、ParticleSculptureCanvas、StardustSculptureCanvas 与 ThreeCinemaStage 与此函数 100% 数学同构。
 */
export function computeCameraBasis(
  pos: Vec3,
  target: Vec3,
  roll = 0,
  upHint?: Vec3
): CameraBasis {
  const fwd = normalize3(target[0] - pos[0], target[1] - pos[1], target[2] - pos[2], [0, 0, -1]);

  let right0: [number, number, number] | null = null;
  let up0: [number, number, number] | null = null;

  if (upHint) {
    const d = dot3(upHint, fwd);
    const ux = upHint[0] - fwd[0] * d;
    const uy = upHint[1] - fwd[1] * d;
    const uz = upHint[2] - fwd[2] * d;
    if (Math.hypot(ux, uy, uz) > 1e-5) {
      up0 = normalize3(ux, uy, uz);
      right0 = normalize3(...cross3(fwd, up0));
      up0 = normalize3(...cross3(right0, fwd));
    }
  }

  if (!right0 || !up0) {
    // 连续极区过渡（|fwd.y| 从 0.85 平滑过渡到 0.995），沿水平视线方向对称俯仰，杜绝任意方位角亚天顶翻转
    const ay = Math.abs(fwd[1]);
    const tPole = smoothstep01((ay - 0.85) / 0.145);
    const hMax = Math.max(Math.abs(fwd[0]), Math.abs(fwd[2]));
    const hLen = Math.hypot(fwd[0], fwd[2]);
    const poleSign = fwd[1] <= 0 ? 1 : -1;
    const poleX = hMax > 1e-12 ? poleSign * (fwd[0] / hLen) : 0;
    const poleZ = hMax > 1e-12 ? poleSign * (fwd[2] / hLen) : (fwd[1] <= 0 ? -1 : 1);
    const worldUp = normalize3(poleX * tPole, 1 - tPole, poleZ * tPole, [0, 1, 0]);
    let rc = cross3(fwd, worldUp);
    if (dot3(rc, rc) < 1e-6) {
      rc = [1, 0, 0];
    }
    right0 = normalize3(...rc);
    up0 = normalize3(...cross3(right0, fwd));
  }

  // 绕视线轴 fwd 做罗德里格斯滚转（任意水平/仰俯角均严格生效）
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const right: [number, number, number] = [
    right0[0] * cr + up0[0] * sr,
    right0[1] * cr + up0[1] * sr,
    right0[2] * cr + up0[2] * sr,
  ];
  const up: [number, number, number] = [
    -right0[0] * sr + up0[0] * cr,
    -right0[1] * sr + up0[1] * cr,
    -right0[2] * sr + up0[2] * cr,
  ];
  const isPreRolled = Number.isFinite(roll) && Math.abs(roll) > 1e-7;
  if (isPreRolled) {
    Object.defineProperty(up, '__cinemaRigPreRolled', { value: true, enumerable: false });
  }

  return { fwd, right, up, upPreRolled: isPreRolled };
}

/** 最小旋转平行传输计算关键帧序列对应的连续 (fwd, up) 参考系，使俯仰/大角度跨越天顶或天底时严格零翻转 */
function computeSequentialUpHints(
  keyframes: readonly CameraKeyframe[]
): Array<{ fwd: [number, number, number]; up: [number, number, number] }> {
  const hints: Array<{ fwd: [number, number, number]; up: [number, number, number] }> = [];
  let prevFwd: [number, number, number] | null = null;
  let prevUp: [number, number, number] | null = null;
  for (let i = 0; i < keyframes.length; i++) {
    const k = keyframes[i];
    const curFwd = normalize3(k.target[0] - k.pos[0], k.target[1] - k.pos[1], k.target[2] - k.pos[2], prevFwd ?? [0, 0, -1]);
    let nextUp: [number, number, number];
    if (prevFwd && prevUp) {
      nextUp = parallelTransportUp(prevFwd, curFwd, prevUp);
    } else {
      nextUp = computeCameraBasis(k.pos, k.target, 0).up;
    }
    // 在非正俯/正仰正常角度区间温和锚定世界 +Y（防止长段累积滚转漂移），跨过天顶倒置（dot <= 0）或接近极区时交由平行传输保持连续
    const ay = Math.abs(curFwd[1]);
    if (ay < 0.90) {
      const horizonKeep = smoothstep01((0.90 - ay) / 0.15) * 0.65;
      const worldYDot = dot3([0, 1, 0], curFwd);
      const yOrtho = normalize3(-curFwd[0] * worldYDot, 1 - curFwd[1] * worldYDot, -curFwd[2] * worldYDot, nextUp);
      if (dot3(yOrtho, nextUp) > 0) {
        nextUp = normalize3(
          lerp(nextUp[0], yOrtho[0], horizonKeep),
          lerp(nextUp[1], yOrtho[1], horizonKeep),
          lerp(nextUp[2], yOrtho[2], horizonKeep)
        );
        const dFix = dot3(nextUp, curFwd);
        nextUp = normalize3(nextUp[0] - curFwd[0] * dFix, nextUp[1] - curFwd[1] * dFix, nextUp[2] - curFwd[2] * dFix, nextUp);
      }
    }
    hints.push({ fwd: curFwd, up: nextUp });
    prevFwd = curFwd;
    prevUp = nextUp;
  }
  return hints;
}

/** 计算标量数组的一阶时间导数（dy/dt），默认采用 Fritsch–Carlson 保单调 C1 斜率（严格零回摆过冲） */
function computeScalarSlopes(
  times: readonly number[],
  values: readonly number[],
  allowOvershoot: boolean
): number[] {
  const n = values.length;
  const slopes = new Array<number>(n).fill(0);
  if (n < 2) return slopes;

  const h = new Array<number>(n - 1);
  const d = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) {
    h[i] = Math.max(1e-5, times[i + 1] - times[i]);
    d[i] = (values[i + 1] - values[i]) / h[i];
  }

  if (allowOvershoot) {
    slopes[0] = d[0];
    slopes[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) {
      slopes[i] = (values[i + 1] - values[i - 1]) / Math.max(1e-5, times[i + 1] - times[i - 1]);
    }
    return slopes;
  }

  // Fritsch–Carlson 保单调三次 Hermite 切线
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) {
      slopes[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      slopes[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
  }
  slopes[0] = d[0];
  slopes[n - 1] = d[n - 2];
  if (n > 2) {
    if (d[0] === 0 || d[0] * d[1] <= 0) {
      if (Math.abs(slopes[0]) > 3 * Math.abs(d[0])) slopes[0] = 3 * d[0];
    }
    if (d[n - 2] === 0 || d[n - 2] * d[n - 3] <= 0) {
      if (Math.abs(slopes[n - 1]) > 3 * Math.abs(d[n - 2])) slopes[n - 1] = 3 * d[n - 2];
    }
  }
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(d[i]) <= 1e-12) {
      slopes[i] = 0;
      slopes[i + 1] = 0;
    } else {
      const a = slopes[i] / d[i];
      const b = slopes[i + 1] / d[i];
      const mag = Math.hypot(a, b);
      if (mag > 3.0) {
        const tau = 3.0 / mag;
        slopes[i] = tau * a * d[i];
        slopes[i + 1] = tau * b * d[i];
      }
    }
  }
  return slopes;
}

function evalHermiteScalar(
  y0: number,
  y1: number,
  m0: number,
  m1: number,
  h: number,
  u: number
): number {
  const t = clamp(u, 0, 1);
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  return h00 * y0 + h10 * h * m0 + h01 * y1 + h11 * h * m1;
}

function computeChordLateralAxis(keyframes: readonly CameraKeyframe[], fallbackBack: Vec3): [number, number, number] {
  const first = keyframes[0];
  const last = keyframes[keyframes.length - 1];
  const v0x = first.pos[0] - first.target[0];
  const v0y = first.pos[1] - first.target[1];
  const v0z = first.pos[2] - first.target[2];
  const v1x = last.pos[0] - last.target[0];
  const v1y = last.pos[1] - last.target[1];
  const v1z = last.pos[2] - last.target[2];
  const cx = v1x - v0x;
  const cy = v1y - v0y;
  const cz = v1z - v0z;
  const axisDir = Math.hypot(cx, cy, cz) > 1e-4 ? normalize3(cx, cy, cz, fallbackBack) : fallbackBack;
  const refUp: Vec3 = Math.abs(dot3(axisDir, [0, 1, 0])) < 0.92 ? [0, 1, 0] : [1, 0, 0];
  return normalize3(...cross3(refUp, axisDir), [1, 0, 0]);
}

function enforceContinuousMinTargetDistance(
  pos: Vec3,
  target: Vec3,
  minDist: number,
  lateralDir: Vec3
): [number, number, number] {
  if (minDist <= 0) return [pos[0], pos[1], pos[2]];
  const dx = pos[0] - target[0];
  const dy = pos[1] - target[1];
  const dz = pos[2] - target[2];
  const r = Math.hypot(dx, dy, dz);
  const zoneR = 2 * minDist;
  if (r >= zoneR) return [pos[0], pos[1], pos[2]];

  // 使用 C¹ 光滑钟形侧向偏移绕过目标球面：穿越 target 时不反向跳变且严格维持 >= minDist
  const u = r / Math.max(1e-6, zoneR);
  const s = 1 - u * u;
  const bell = s * s;
  const deflect = 1.15 * minDist * bell;
  let vx = dx + lateralDir[0] * deflect;
  let vy = dy + lateralDir[1] * deflect;
  let vz = dz + lateralDir[2] * deflect;
  const vLen = Math.hypot(vx, vy, vz);
  if (vLen < minDist) {
    if (vLen > 1e-6) {
      const k = minDist / vLen;
      vx *= k;
      vy *= k;
      vz *= k;
    } else {
      vx = lateralDir[0] * minDist;
      vy = lateralDir[1] * minDist;
      vz = lateralDir[2] * minDist;
    }
  }
  return [target[0] + vx, target[1] + vy, target[2] + vz];
}

function evalRawPoseAtTime(
  sec: number,
  keyframes: readonly CameraKeyframe[],
  intent: CameraTrajectoryIntent,
  allowOvershoot: boolean,
  times: readonly number[],
  posSlopes: readonly [number[], number[], number[]],
  tgtSlopes: readonly [number[], number[], number[]]
): {
  pos: [number, number, number];
  target: [number, number, number];
  fov: number;
  roll: number;
  /** 标记 up 向量是否已预施加横滚角 roll（可经 JSON 往返保留，防消费端二次叠加横滚） */
  upPreRolled?: boolean;
  defocus: number;
  focusDistance?: number;
  aperture?: number;
  segIdx: number;
  segT: number;
} {
  const interpOpt = (a: number | undefined, b: number | undefined, t: number): number | undefined => {
    if (a === undefined && b === undefined) return undefined;
    const va = a ?? b ?? 0;
    const vb = b ?? a ?? 0;
    return lerp(va, vb, t);
  };
  const first = keyframes[0];
  const last = keyframes[keyframes.length - 1];
  if (keyframes.length === 1 || sec <= first.sec) {
    return {
      pos: [first.pos[0], first.pos[1], first.pos[2]],
      target: [first.target[0], first.target[1], first.target[2]],
      fov: first.fov ?? 1.52,
      roll: first.roll ?? 0,
      defocus: first.defocus ?? 0,
      focusDistance: first.focusDistance,
      aperture: first.aperture,
      segIdx: 0,
      segT: 0,
    };
  }
  if (sec >= last.sec) {
    return {
      pos: [last.pos[0], last.pos[1], last.pos[2]],
      target: [last.target[0], last.target[1], last.target[2]],
      fov: last.fov ?? 1.52,
      roll: last.roll ?? 0,
      defocus: last.defocus ?? 0,
      focusDistance: last.focusDistance,
      aperture: last.aperture,
      segIdx: Math.max(0, keyframes.length - 2),
      segT: 1,
    };
  }

  let idx = 0;
  for (let i = 0; i < keyframes.length - 1; i++) {
    if (sec >= keyframes[i].sec && sec <= keyframes[i + 1].sec) {
      idx = i;
      break;
    }
  }
  const k1 = keyframes[idx];
  const k2 = keyframes[idx + 1];
  const span = Math.max(1e-5, times[idx + 1] - times[idx]);
  const rawT = clamp((sec - k1.sec) / span, 0, 1);

  if (intent === 'stop-at-keyframes') {
    const et = applyEasing(rawT, k1.easing ?? 'cubic-in-out');
    return {
      pos: [lerp(k1.pos[0], k2.pos[0], et), lerp(k1.pos[1], k2.pos[1], et), lerp(k1.pos[2], k2.pos[2], et)],
      target: [lerp(k1.target[0], k2.target[0], et), lerp(k1.target[1], k2.target[1], et), lerp(k1.target[2], k2.target[2], et)],
      fov: lerp(k1.fov ?? 1.52, k2.fov ?? 1.52, et),
      roll: lerp(k1.roll ?? 0, k2.roll ?? 0, et),
      defocus: lerp(k1.defocus ?? 0, k2.defocus ?? 0, et),
      focusDistance: interpOpt(k1.focusDistance, k2.focusDistance, et),
      aperture: interpOpt(k1.aperture, k2.aperture, et),
      segIdx: idx,
      segT: et,
    };
  }

  // 'pass-through' 或 'constant-speed' 基础样条值
  void allowOvershoot;
  return {
    pos: [
      evalHermiteScalar(k1.pos[0], k2.pos[0], posSlopes[0][idx], posSlopes[0][idx + 1], span, rawT),
      evalHermiteScalar(k1.pos[1], k2.pos[1], posSlopes[1][idx], posSlopes[1][idx + 1], span, rawT),
      evalHermiteScalar(k1.pos[2], k2.pos[2], posSlopes[2][idx], posSlopes[2][idx + 1], span, rawT),
    ],
    target: [
      evalHermiteScalar(k1.target[0], k2.target[0], tgtSlopes[0][idx], tgtSlopes[0][idx + 1], span, rawT),
      evalHermiteScalar(k1.target[1], k2.target[1], tgtSlopes[1][idx], tgtSlopes[1][idx + 1], span, rawT),
      evalHermiteScalar(k1.target[2], k2.target[2], tgtSlopes[2][idx], tgtSlopes[2][idx + 1], span, rawT),
    ],
    fov: lerp(k1.fov ?? 1.52, k2.fov ?? 1.52, rawT),
    roll: lerp(k1.roll ?? 0, k2.roll ?? 0, rawT),
    defocus: lerp(k1.defocus ?? 0, k2.defocus ?? 0, rawT),
    focusDistance: interpOpt(k1.focusDistance, k2.focusDistance, rawT),
    aperture: interpOpt(k1.aperture, k2.aperture, rawT),
    segIdx: idx,
    segT: rawT,
  };
}

/** 对关键帧序列按时间戳 sec 稳定升序并消除重复/零间距以防插值除零 */
function normalizeKeyframesOrder(keyframes: readonly CameraKeyframe[]): {
  sorted: CameraKeyframe[];
  hadOrderIssue: boolean;
} {
  if (keyframes.length <= 1) {
    return { sorted: keyframes.map((k) => ({ ...k })), hadOrderIssue: false };
  }
  let nonIncreasing = false;
  for (let i = 1; i < keyframes.length; i++) {
    if (keyframes[i].sec <= keyframes[i - 1].sec + 1e-6) {
      nonIncreasing = true;
      break;
    }
  }
  const indexed = keyframes.map((kf, origIdx) => ({ kf, origIdx }));
  if (nonIncreasing) {
    indexed.sort((a, b) => (a.kf.sec !== b.kf.sec ? a.kf.sec - b.kf.sec : a.origIdx - b.origIdx));
  }
  const sorted: CameraKeyframe[] = indexed.map(({ kf }, i) => {
    const prevSec = i > 0 ? indexed[i - 1].kf.sec : -Infinity;
    const adjustedSec = i > 0 && kf.sec <= prevSec + 1e-4 ? prevSec + 1e-4 : kf.sec;
    indexed[i] = { ...indexed[i], kf: { ...kf, sec: adjustedSec } };
    return indexed[i].kf;
  });
  return { sorted, hadOrderIssue: nonIncreasing };
}

function buildConstantSpeedArcTable(
  orderedKfs: readonly CameraKeyframe[],
  allowOvershoot: boolean,
  times: number[],
  posSlopes: [number[], number[], number[]],
  tgtSlopes: [number[], number[], number[]]
): { sampleT: number[]; cumLen: number[]; totalLen: number; t0: number; tEnd: number } | null {
  if (orderedKfs.length < 2) return null;
  const t0 = times[0];
  const tEnd = times[times.length - 1];
  if (!(tEnd > t0 + 1e-5)) return null;
  const N = 64;
  const sampleT = new Array<number>(N + 1);
  const cumLen = new Array<number>(N + 1);
  cumLen[0] = 0;
  let prevP: [number, number, number] | null = null;
  for (let i = 0; i <= N; i++) {
    const ti = lerp(t0, tEnd, i / N);
    sampleT[i] = ti;
    const raw = evalRawPoseAtTime(ti, orderedKfs, 'pass-through', allowOvershoot, times, posSlopes, tgtSlopes);
    if (prevP) {
      cumLen[i] = cumLen[i - 1] + Math.hypot(raw.pos[0] - prevP[0], raw.pos[1] - prevP[1], raw.pos[2] - prevP[2]);
    }
    prevP = raw.pos;
  }
  const totalLen = cumLen[N];
  return totalLen > 1e-5 ? { sampleT, cumLen, totalLen, t0, tEnd } : null;
}

function remapConstantSpeedTime(
  sec: number,
  table: { sampleT: number[]; cumLen: number[]; totalLen: number; t0: number; tEnd: number } | null
): number {
  if (!table || sec <= table.t0 || sec >= table.tEnd) return sec;
  const { sampleT, cumLen, totalLen, t0, tEnd } = table;
  const frac = (sec - t0) / (tEnd - t0);
  const targetArc = frac * totalLen;
  const N = sampleT.length - 1;
  for (let i = 0; i < N; i++) {
    if (targetArc <= cumLen[i + 1] || i === N - 1) {
      const segArc = Math.max(1e-7, cumLen[i + 1] - cumLen[i]);
      const localFrac = clamp((targetArc - cumLen[i]) / segArc, 0, 1);
      return lerp(sampleT[i], sampleT[i + 1], localFrac);
    }
  }
  return sec;
}

/**
 * 评估任意秒数 sec 下的真 6-DOF 电影摄影机状态（100% 确定性纯函数）。
 */
export function evaluateCameraRig(
  sec: number,
  keyframes: readonly CameraKeyframe[],
  options: CameraRigOptions = {}
): CameraState {
  if (keyframes.length === 0) {
    const basis = computeCameraBasis([0, 0, 3.2], [0, 0, 0], 0);
    return {
      pos: [0, 0, 3.2],
      target: [0, 0, 0],
      fwd: basis.fwd,
      right: basis.right,
      up: basis.up,
      fov: 1.52,
      roll: 0,
      upPreRolled: false,
      defocus: 0,
      yaw: 0,
      pitch: 0,
      shakeOffset: [0, 0],
    };
  }

  const { sorted: orderedKfs } = normalizeKeyframesOrder(keyframes);
  const mode = options.mode ?? 'catmull-rom';
  const intent: CameraTrajectoryIntent =
    options.intent ??
    (mode === 'keyframe' || (options.mode === undefined && orderedKfs.length === 2 && orderedKfs[0].easing !== undefined)
      ? 'stop-at-keyframes'
      : 'pass-through');
  const allowOvershoot = options.allowOvershoot ?? false;
  const minTargetDist = options.minTargetDistance ?? 0.18;
  const handheld = options.handheld ?? 0;
  const shakes = options.shakes ?? [];
  const seed = options.seed ?? 137;
  const localOriginSec = options.localOriginSec ?? orderedKfs[0].sec;
  const localSec = sec - localOriginSec;

  const times = orderedKfs.map((k) => k.sec);
  const posSlopes: [number[], number[], number[]] = [
    computeScalarSlopes(times, orderedKfs.map((k) => k.pos[0]), allowOvershoot),
    computeScalarSlopes(times, orderedKfs.map((k) => k.pos[1]), allowOvershoot),
    computeScalarSlopes(times, orderedKfs.map((k) => k.pos[2]), allowOvershoot),
  ];
  const tgtSlopes: [number[], number[], number[]] = [
    computeScalarSlopes(times, orderedKfs.map((k) => k.target[0]), allowOvershoot),
    computeScalarSlopes(times, orderedKfs.map((k) => k.target[1]), allowOvershoot),
    computeScalarSlopes(times, orderedKfs.map((k) => k.target[2]), allowOvershoot),
  ];

  // 'constant-speed' 模式：通过 64 段弧长重映射确保不等距关键帧区间匀速前进
  const arcTable = intent === 'constant-speed'
    ? buildConstantSpeedArcTable(orderedKfs, allowOvershoot, times, posSlopes, tgtSlopes)
    : null;
  const evalSec = remapConstantSpeedTime(sec, arcTable);

  const rawPose = evalRawPoseAtTime(evalSec, orderedKfs, intent, allowOvershoot, times, posSlopes, tgtSlopes);
  let { pos, target, fov, roll, defocus, focusDistance, aperture, segIdx, segT } = rawPose;

  // C¹ 连续最小安全目标距离绕避保护，杜绝穿模与经过注视点时的反向跳变
  const firstFallbackBack = normalize3(
    orderedKfs[0].pos[0] - orderedKfs[0].target[0],
    orderedKfs[0].pos[1] - orderedKfs[0].target[1],
    orderedKfs[0].pos[2] - orderedKfs[0].target[2],
    [0, 0, 1]
  );
  const lateralAxis = computeChordLateralAxis(orderedKfs, firstFallbackBack);
  pos = enforceContinuousMinTargetDistance(pos, target, minTargetDist, lateralAxis);

  // 关键帧序列最小旋转平行传输参考 up，跨过正天顶/正天底及大角度俯仰时严格连续无翻转
  const upHints = computeSequentialUpHints(orderedKfs);
  let baseUpHint: [number, number, number] | undefined;
  if (upHints.length > 0) {
    const curFwd = normalize3(target[0] - pos[0], target[1] - pos[1], target[2] - pos[2], [0, 0, -1]);
    const h0 = upHints[Math.min(segIdx, upHints.length - 1)];
    const h1 = upHints[Math.min(segIdx + 1, upHints.length - 1)];
    const uStart = parallelTransportUp(h0.fwd, curFwd, h0.up);
    const uEnd = parallelTransportUp(h1.fwd, curFwd, h1.up);
    const rStart = normalize3(...cross3(curFwd, uStart), [1, 0, 0]);
    const deltaAng = Math.atan2(dot3(uEnd, rStart), dot3(uEnd, uStart));
    const ca = Math.cos(deltaAng * segT);
    const sa = Math.sin(deltaAng * segT);
    baseUpHint = normalize3(
      uStart[0] * ca + rStart[0] * sa,
      uStart[1] * ca + rStart[1] * sa,
      uStart[2] * ca + rStart[2] * sa,
      uStart
    );
  }

  // 计算确定性手持呼吸微晃与冲击震动（按镜头本地时间 localSec 与绝对冲击时间戳工作）
  let sx = 0;
  let sy = 0;
  let sRoll = 0;

  if (handheld > 0) {
    const p1 = seed * 0.73;
    const p2 = seed * 1.41;
    sx += (Math.sin(localSec * 0.85 + p1) * 0.65 + Math.sin(localSec * 1.93 + p2) * 0.35) * handheld;
    sy += (Math.cos(localSec * 0.72 + p2) * 0.68 + Math.sin(localSec * 1.61 + p1) * 0.32) * handheld * 0.78;
    sRoll += Math.sin(localSec * 0.58 + p1 * 1.7) * handheld * 0.45;
  }

  for (let i = 0; i < shakes.length; i++) {
    const ev = shakes[i];
    const dt = sec - ev.t;
    const dur = ev.duration ?? 0.42;
    if (dt < 0 || dt > dur) continue;
    const amp = ev.intensity ?? 0.035;
    const freq = ev.freq ?? 22;
    const decay = Math.exp((-dt / dur) * 4.6) * (1 - dt / dur);
    const ph = i * 2.399 + seed * 0.19;
    sx += Math.sin(dt * freq * Math.PI * 2 + ph) * amp * decay;
    sy += Math.cos(dt * freq * 1.27 * Math.PI * 2 + ph * 1.4) * amp * decay * 0.85;
    sRoll += Math.sin(dt * freq * 0.83 * Math.PI * 2 + ph) * amp * decay * 0.6;
  }

  if (Math.abs(sx) > 1e-6 || Math.abs(sy) > 1e-6) {
    const shakeBasis = computeCameraBasis(pos, target, roll, baseUpHint);
    pos = [
      pos[0] + shakeBasis.right[0] * sx + shakeBasis.up[0] * sy,
      pos[1] + shakeBasis.right[1] * sx + shakeBasis.up[1] * sy,
      pos[2] + shakeBasis.right[2] * sx + shakeBasis.up[2] * sy,
    ];
    target = [
      target[0] + shakeBasis.right[0] * sx * 0.35 + shakeBasis.up[0] * sy * 0.35,
      target[1] + shakeBasis.right[1] * sx * 0.35 + shakeBasis.up[1] * sy * 0.35,
      target[2] + shakeBasis.right[2] * sx * 0.35 + shakeBasis.up[2] * sy * 0.35,
    ];
  }
  if (Math.abs(sRoll) > 1e-6) {
    roll += sRoll;
  }

  const finalBasis = computeCameraBasis(pos, target, roll, baseUpHint);
  const yaw = Math.atan2(finalBasis.fwd[0], -finalBasis.fwd[2]);
  const pitch = Math.asin(clamp(finalBasis.fwd[1], -0.999, 0.999));

  return {
    pos,
    target,
    fwd: finalBasis.fwd,
    right: finalBasis.right,
    up: finalBasis.up,
    fov,
    roll,
    upPreRolled: Boolean(finalBasis.upPreRolled),
    defocus,
    ...(focusDistance !== undefined ? { focusDistance } : {}),
    ...(aperture !== undefined ? { aperture } : {}),
    yaw,
    pitch,
    shakeOffset: [sx, sy],
  };
}

/** 可复用的标准 4 类 6-DOF 镜头语言预设参数 */
export type CameraShotPresetSpec =
  | {
      kind: 'push-lock';
      startSec: number;
      endSec: number;
      target: Vec3;
      fromPos: Vec3;
      toPos: Vec3;
      fov?: number;
      fovEnd?: number;
      roll?: number;
      rollEnd?: number;
      rackFocus?: readonly [number, number];
      holdStartSec?: number;
      holdEndSec?: number;
    }
  | {
      kind: 'orbit-frame';
      startSec: number;
      endSec: number;
      target: Vec3;
      radius: number;
      elevation: number;
      startAngleRad: number;
      endAngleRad: number;
      segments?: number;
      fov?: number;
      roll?: number;
      rollEnd?: number;
      rackFocus?: readonly [number, number];
      holdStartSec?: number;
      holdEndSec?: number;
    }
  | {
      kind: 'crane-rise';
      startSec: number;
      endSec: number;
      targetStart: Vec3;
      targetEnd?: Vec3;
      posStart: Vec3;
      posEnd: Vec3;
      fov?: number;
      fovEnd?: number;
      roll?: number;
      rollEnd?: number;
      rackFocus?: readonly [number, number];
      holdStartSec?: number;
      holdEndSec?: number;
    }
  | {
      kind: 'track-follow';
      startSec: number;
      endSec: number;
      targetStart: Vec3;
      targetEnd: Vec3;
      offset: Vec3;
      endOffset?: Vec3;
      fov?: number;
      roll?: number;
      rollEnd?: number;
      rackFocus?: readonly [number, number];
      holdStartSec?: number;
      holdEndSec?: number;
    };

/** 一键构建可复用的标准镜头关键帧（支持首尾停顿留白、拉焦与滚转） */
export function buildCameraShotKeyframes(spec: CameraShotPresetSpec): CameraKeyframe[] {
  const holdS = Math.max(0, spec.holdStartSec ?? 0);
  const holdE = Math.max(0, spec.holdEndSec ?? 0);
  const tMoveStart = Math.min(spec.endSec, spec.startSec + holdS);
  const tMoveEnd = Math.max(tMoveStart + 1e-4, spec.endSec - holdE);
  const fov0 = spec.fov ?? 1.52;
  const roll0 = spec.roll ?? 0;
  const roll1 = spec.rollEnd ?? roll0;
  const def0 = spec.rackFocus ? spec.rackFocus[0] : 0;
  const def1 = spec.rackFocus ? spec.rackFocus[1] : 0;

  let core: CameraKeyframe[];
  if (spec.kind === 'push-lock') {
    core = [
      { sec: tMoveStart, pos: spec.fromPos, target: spec.target, fov: fov0, roll: roll0, defocus: def0 },
      { sec: tMoveEnd, pos: spec.toPos, target: spec.target, fov: spec.fovEnd ?? fov0, roll: roll1, defocus: def1 },
    ];
  } else if (spec.kind === 'orbit-frame') {
    const segs = Math.max(2, spec.segments ?? 5);
    core = [];
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const ang = lerp(spec.startAngleRad, spec.endAngleRad, u);
      const pos: Vec3 = [
        spec.target[0] + Math.sin(ang) * spec.radius,
        spec.target[1] + spec.elevation,
        spec.target[2] + Math.cos(ang) * spec.radius,
      ];
      core.push({
        sec: lerp(tMoveStart, tMoveEnd, u),
        pos,
        target: spec.target,
        fov: fov0,
        roll: lerp(roll0, roll1, u),
        defocus: lerp(def0, def1, u),
      });
    }
  } else if (spec.kind === 'crane-rise') {
    const tgt1 = spec.targetEnd ?? spec.targetStart;
    core = [
      { sec: tMoveStart, pos: spec.posStart, target: spec.targetStart, fov: fov0, roll: roll0, defocus: def0 },
      { sec: tMoveEnd, pos: spec.posEnd, target: tgt1, fov: spec.fovEnd ?? fov0, roll: roll1, defocus: def1 },
    ];
  } else {
    const off1 = spec.endOffset ?? spec.offset;
    core = [
      {
        sec: tMoveStart,
        pos: [spec.targetStart[0] + spec.offset[0], spec.targetStart[1] + spec.offset[1], spec.targetStart[2] + spec.offset[2]],
        target: spec.targetStart,
        fov: fov0,
        roll: roll0,
        defocus: def0,
      },
      {
        sec: tMoveEnd,
        pos: [spec.targetEnd[0] + off1[0], spec.targetEnd[1] + off1[1], spec.targetEnd[2] + off1[2]],
        target: spec.targetEnd,
        fov: fov0,
        roll: roll1,
        defocus: def1,
      },
    ];
  }

  const out: CameraKeyframe[] = [];
  if (holdS > 1e-4) {
    out.push({ ...core[0], sec: spec.startSec });
  }
  out.push(...core);
  if (holdE > 1e-4) {
    out.push({ ...core[core.length - 1], sec: spec.endSec });
  }
  return out;
}

export interface CameraRigDebugData {
  /** 归一化俯视 (X-Z) SVG 轨迹路径与相机/目标关键点 */
  topViewPath: string;
  /** 归一化侧视 (Z-Y) SVG 轨迹路径 */
  sideViewPath: string;
  samples: { sec: number; pos: Vec3; target: Vec3; speed: number; fov: number }[];
  maxSpeed: number;
  minTargetDist: number;
}

/** 生成轻量 2D 轨迹预览数据（俯视/侧视 SVG Path + 逐段速度与最小目标距） */
export function buildCameraRigDebugData(
  keyframes: readonly CameraKeyframe[],
  options: CameraRigOptions = {},
  viewport: { width?: number; height?: number; samples?: number } = {}
): CameraRigDebugData {
  const w = viewport.width ?? 320;
  const h = viewport.height ?? 180;
  const count = Math.max(8, viewport.samples ?? 24);
  if (keyframes.length === 0) {
    return { topViewPath: '', sideViewPath: '', samples: [], maxSpeed: 0, minTargetDist: 0 };
  }
  const { sorted: orderedKfs } = normalizeKeyframesOrder(keyframes);
  const t0 = orderedKfs[0].sec;
  const t1 = orderedKfs[orderedKfs.length - 1].sec;
  const raw: { sec: number; pos: Vec3; target: Vec3; speed: number; fov: number }[] = [];
  let minTargetDist = Number.POSITIVE_INFINITY;
  let maxSpeed = 0;

  let minX = Number.POSITIVE_INFINITY, maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY, maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY, maxZ = Number.NEGATIVE_INFINITY;

  for (let i = 0; i <= count; i++) {
    const s = lerp(t0, t1, i / count);
    const st = evaluateCameraRig(s, orderedKfs, options);
    const dTgt = Math.hypot(st.pos[0] - st.target[0], st.pos[1] - st.target[1], st.pos[2] - st.target[2]);
    minTargetDist = Math.min(minTargetDist, dTgt);
    let speed = 0;
    if (i > 0) {
      const prev = raw[i - 1];
      const dt = Math.max(1e-5, s - prev.sec);
      speed = Math.hypot(st.pos[0] - prev.pos[0], st.pos[1] - prev.pos[1], st.pos[2] - prev.pos[2]) / dt;
      maxSpeed = Math.max(maxSpeed, speed);
    }
    raw.push({ sec: Number(s.toFixed(3)), pos: st.pos, target: st.target, speed: Number(speed.toFixed(4)), fov: st.fov });
    for (const pt of [st.pos, st.target]) {
      minX = Math.min(minX, pt[0]); maxX = Math.max(maxX, pt[0]);
      minY = Math.min(minY, pt[1]); maxY = Math.max(maxY, pt[1]);
      minZ = Math.min(minZ, pt[2]); maxZ = Math.max(maxZ, pt[2]);
    }
  }

  const pad = 14;
  const spanX = Math.max(0.5, maxX - minX);
  const spanY = Math.max(0.5, maxY - minY);
  const spanZ = Math.max(0.5, maxZ - minZ);
  const mapTop = (p: Vec3) => [
    pad + ((p[0] - minX) / spanX) * (w - pad * 2),
    pad + ((p[2] - minZ) / spanZ) * (h - pad * 2),
  ];
  const mapSide = (p: Vec3) => [
    pad + ((p[2] - minZ) / spanZ) * (w - pad * 2),
    h - pad - ((p[1] - minY) / spanY) * (h - pad * 2),
  ];

  const topViewPath = raw
    .map((r, i) => {
      const [px, pz] = mapTop(r.pos);
      return `${i === 0 ? 'M' : 'L'} ${px.toFixed(1)} ${pz.toFixed(1)}`;
    })
    .join(' ');
  const sideViewPath = raw
    .map((r, i) => {
      const [pz, py] = mapSide(r.pos);
      return `${i === 0 ? 'M' : 'L'} ${pz.toFixed(1)} ${py.toFixed(1)}`;
    })
    .join(' ');

  return { topViewPath, sideViewPath, samples: raw, maxSpeed, minTargetDist };
}

/**
 * 一键导出可直接展开传入 <ShaderCanvas uniforms={{ ...cameraToShaderUniforms(cam) }} /> 与各引擎的统一共享机位包。
 */
export function cameraToShaderUniforms(
  cam: CameraState
): Record<string, number | [number, number, number]> {
  return {
    u_camPos: cam.pos,
    u_camTarget: cam.target,
    u_camFwd: cam.fwd,
    u_camRight: cam.right,
    u_camUp: cam.up,
    u_camYaw: cam.yaw,
    u_camPitch: cam.pitch,
    u_camFov: cam.fov,
    u_camRoll: cam.roll,
    u_camDefocus: cam.defocus,
  };
}

export interface CutShotSegmentInput {
  keyframes: readonly CameraKeyframe[];
  options?: CameraRigOptions;
  cutSec: number;
  subjectWorld?: Vec3;
  /** 可选：主体在世界空间中的面向/视线方向向量（例如人物朝向），用于核验切点前后视线衔接与反打 */
  subjectFacingWorld?: Vec3;
}

export interface CutFocusProjection {
  nx: number;
  ny: number;
  depth: number;
  visible: boolean;
}

export interface CutContinuityReport {
  outFocus: CutFocusProjection;
  inFocus: CutFocusProjection;
  focusJumpNorm: number;
  scaleRatio: number;
  outScreenVel: readonly [number, number];
  inScreenVel: readonly [number, number];
  /** 上一镜末主体/视线在屏幕空间的归一化朝向向量 */
  outGazeDir: readonly [number, number];
  /** 下一镜首主体/视线在屏幕空间的归一化朝向向量 */
  inGazeDir: readonly [number, number];
  outDollyVel: number;
  inDollyVel: number;
  motionAngleDeg: number;
  advisories: string[];
}

function projectSubjectNormalized(
  cam: CameraState,
  worldPt: Vec3,
  width: number,
  height: number
): CutFocusProjection {
  const rx = worldPt[0] - cam.pos[0];
  const ry = worldPt[1] - cam.pos[1];
  const rz = worldPt[2] - cam.pos[2];
  const depth = rx * cam.fwd[0] + ry * cam.fwd[1] + rz * cam.fwd[2];
  const visible = depth > 0.1;
  const safeDz = Math.max(1e-4, depth);
  const dx = rx * cam.right[0] + ry * cam.right[1] + rz * cam.right[2];
  const dy = rx * cam.up[0] + ry * cam.up[1] + rz * cam.up[2];
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const nx = 0.5 + ((dx / safeDz) * cam.fov * (0.5 * h)) / w;
  const ny = 0.5 - (dy / safeDz) * cam.fov * 0.5;
  return {
    nx: Number(nx.toFixed(5)),
    ny: Number(ny.toFixed(5)),
    depth: Number(depth.toFixed(5)),
    visible,
  };
}

function projectScreenDirection(
  cam: CameraState,
  anchorWorld: Vec3,
  facingWorld: Vec3 | undefined,
  fallbackScreenVel: readonly [number, number],
  width: number,
  height: number
): readonly [number, number] {
  if (facingWorld) {
    const fLen = Math.hypot(facingWorld[0], facingWorld[1], facingWorld[2]);
    if (fLen > 1e-5) {
      const p0 = projectSubjectNormalized(cam, anchorWorld, width, height);
      const p1 = projectSubjectNormalized(
        cam,
        [
          anchorWorld[0] + (facingWorld[0] / fLen) * 0.25,
          anchorWorld[1] + (facingWorld[1] / fLen) * 0.25,
          anchorWorld[2] + (facingWorld[2] / fLen) * 0.25,
        ],
        width,
        height
      );
      const vx = p1.nx - p0.nx;
      const vy = p1.ny - p0.ny;
      const len = Math.hypot(vx, vy);
      if (len > 1e-4) {
        return [Number((vx / len).toFixed(4)), Number((vy / len).toFixed(4))];
      }
    }
  }
  const vLen = Math.hypot(fallbackScreenVel[0], fallbackScreenVel[1]);
  if (vLen > 0.02) {
    return [Number((fallbackScreenVel[0] / vLen).toFixed(4)), Number((fallbackScreenVel[1] / vLen).toFixed(4))];
  }
  const camCenterDx = 0.5 - projectSubjectNormalized(cam, anchorWorld, width, height).nx;
  const gx = Math.abs(camCenterDx) > 0.05 ? Math.sign(camCenterDx) : Number((cam.fwd[0] >= 0 ? 1 : -1));
  return [gx, 0];
}

/**
 * 切点前后构图与运动方向连续性诊断：
 * 比较上一镜末段 [cutSec - dtSec, cutSec] 与下一镜首段 [cutSec, cutSec + dtSec] 的主体落点、景别突变、视线朝向与屏幕/推拉运动方向，
 * 输出非阻断导演提示（direction-reversal / side-flip / eyeline-flip / jump-cut-risk / momentum-drop），把艺术判断留给创作者。
 */
export function analyzeCutContinuity(
  outgoing: CutShotSegmentInput,
  incoming: CutShotSegmentInput,
  viewport: { width: number; height: number } = { width: 1920, height: 1080 },
  dtSec = 1 / 30
): CutContinuityReport {
  const dt = Math.max(1e-3, dtSec);
  const w = Math.max(1, viewport.width);
  const h = Math.max(1, viewport.height);

  const camOutPrev = evaluateCameraRig(outgoing.cutSec - dt, outgoing.keyframes, outgoing.options);
  const camOutEnd = evaluateCameraRig(outgoing.cutSec, outgoing.keyframes, outgoing.options);
  const camInStart = evaluateCameraRig(incoming.cutSec, incoming.keyframes, incoming.options);
  const camInNext = evaluateCameraRig(incoming.cutSec + dt, incoming.keyframes, incoming.options);

  const subjOut = outgoing.subjectWorld ?? camOutEnd.target;
  const subjIn = incoming.subjectWorld ?? camInStart.target;

  const pOutPrev = projectSubjectNormalized(camOutPrev, subjOut, w, h);
  const pOutEnd = projectSubjectNormalized(camOutEnd, subjOut, w, h);
  const pInStart = projectSubjectNormalized(camInStart, subjIn, w, h);
  const pInNext = projectSubjectNormalized(camInNext, subjIn, w, h);

  const outScreenVel: [number, number] = [
    Number(((pOutEnd.nx - pOutPrev.nx) / dt).toFixed(4)),
    Number(((pOutEnd.ny - pOutPrev.ny) / dt).toFixed(4)),
  ];
  const inScreenVel: [number, number] = [
    Number(((pInNext.nx - pInStart.nx) / dt).toFixed(4)),
    Number(((pInNext.ny - pInStart.ny) / dt).toFixed(4)),
  ];

  const outGazeDir = projectScreenDirection(camOutEnd, subjOut, outgoing.subjectFacingWorld, outScreenVel, w, h);
  const inGazeDir = projectScreenDirection(camInStart, subjIn, incoming.subjectFacingWorld, inScreenVel, w, h);

  // 正值代表相机靠近主体（推近），负值代表远离主体（拉远）
  const outDollyVel = Number(((pOutPrev.depth - pOutEnd.depth) / dt).toFixed(4));
  const inDollyVel = Number(((pInStart.depth - pInNext.depth) / dt).toFixed(4));

  const focusJumpNorm = Number(
    Math.hypot(pInStart.nx - pOutEnd.nx, pInStart.ny - pOutEnd.ny).toFixed(5)
  );
  const outApparentScale = camOutEnd.fov / Math.max(1e-4, pOutEnd.depth);
  const inApparentScale = camInStart.fov / Math.max(1e-4, pInStart.depth);
  const scaleRatio = Number((inApparentScale / Math.max(1e-6, outApparentScale)).toFixed(4));

  const outSpd = Math.hypot(outScreenVel[0], outScreenVel[1]);
  const inSpd = Math.hypot(inScreenVel[0], inScreenVel[1]);
  let motionAngleDeg = 0;
  if (outSpd > 0.035 && inSpd > 0.035) {
    const cosAng = clamp(
      (outScreenVel[0] * inScreenVel[0] + outScreenVel[1] * inScreenVel[1]) / (outSpd * inSpd),
      -1,
      1
    );
    motionAngleDeg = Number(((Math.acos(cosAng) * 180) / Math.PI).toFixed(2));
  } else if (Math.abs(outDollyVel) > 0.08 && Math.abs(inDollyVel) > 0.08) {
    motionAngleDeg = outDollyVel * inDollyVel < 0 ? 180 : 0;
  }

  const advisories: string[] = [];
  if (
    (outSpd > 0.035 && inSpd > 0.035 && motionAngleDeg > 120) ||
    (outSpd <= 0.035 &&
      inSpd <= 0.035 &&
      Math.abs(outDollyVel) > 0.08 &&
      Math.abs(inDollyVel) > 0.08 &&
      outDollyVel * inDollyVel < 0)
  ) {
    advisories.push('direction-reversal: 切点前后镜头/主体运动方向大幅反向（> 120°），请确认是否为有意反打');
  }

  if (
    outgoing.subjectFacingWorld &&
    incoming.subjectFacingWorld &&
    outGazeDir[0] * inGazeDir[0] < -0.25 &&
    Math.abs(outGazeDir[0]) > 0.35 &&
    Math.abs(inGazeDir[0]) > 0.35
  ) {
    advisories.push('eyeline-flip: 主体屏幕朝向/视线方向在切点左右反转，请确认是否为正反打视线匹配');
  }

  if (
    pOutEnd.visible &&
    pInStart.visible &&
    (pOutEnd.nx - 0.5) * (pInStart.nx - 0.5) < 0 &&
    Math.abs(pInStart.nx - pOutEnd.nx) > 0.22
  ) {
    advisories.push('side-flip: 主体落点在切点跨越画面中轴大幅换边，请注意视线衔接连贯性');
  }

  if (
    pOutEnd.visible &&
    pInStart.visible &&
    focusJumpNorm < 0.08 &&
    Math.abs(scaleRatio - 1) < 0.1
  ) {
    advisories.push('jump-cut-risk: 上下两镜主体落点与景别高度重合（差值 < 10%），存在跳切感风险');
  }

  if (
    (outSpd > 0.12 && inSpd < 0.02 && Math.abs(inDollyVel) < 0.03) ||
    (Math.abs(outDollyVel) > 0.15 && Math.abs(inDollyVel) < 0.02 && inSpd < 0.02)
  ) {
    advisories.push('momentum-drop: 上一镜推拉或横移动势在切点骤然静止，建议补入停稳缓冲或匹配动接动');
  }

  return {
    outFocus: pOutEnd,
    inFocus: pInStart,
    focusJumpNorm,
    scaleRatio,
    outScreenVel,
    inScreenVel,
    outGazeDir,
    inGazeDir,
    outDollyVel,
    inDollyVel,
    motionAngleDeg,
    advisories,
  };
}

export interface RigScreenProjection {
  /** 像素横坐标（左上角为原点） */
  x: number;
  /** 像素纵坐标（左上角为原点） */
  y: number;
  /** 归一化横坐标 [0, 1] */
  nx: number;
  /** 归一化纵坐标 [0, 1] */
  ny: number;
  /** 沿相机主光轴的深度距离 dz */
  depth: number;
  visible: boolean;
}

/**
 * 公开 3D 世界坐标 → 2D 画布屏幕坐标投影工具（与 ParticleSculptureCanvas / TerrainSandboxCanvas 100% 数学同构）：
 * 适用于校验人物脚底精确接地、悬崖边缘安全距离、2D 标签/光晕锚点对齐等。
 */
export function projectRigPointToScreen(
  cam: CameraState,
  worldPt: Vec3,
  viewport: { width: number; height: number } = { width: 1920, height: 1080 }
): RigScreenProjection {
  const w = Math.max(1, viewport.width);
  const h = Math.max(1, viewport.height);
  const p = projectSubjectNormalized(cam, worldPt, w, h);
  return {
    x: Number((p.nx * w).toFixed(2)),
    y: Number((p.ny * h).toFixed(2)),
    nx: p.nx,
    ny: p.ny,
    depth: p.depth,
    visible: p.visible,
  };
}

export interface BasReliefJibRigSpec {
  startSec: number;
  endSec: number;
  /** 起始注视点 X（光轴严格平行：pos.x === target.x，杜绝 2.5D 浮雕侧向拉扁畸变） */
  fromX?: number;
  toX?: number;
  /** 摇臂垂直升降高度区间（如从底座 -0.45 缓缓摇升至胸像 +0.18） */
  fromY: number;
  toY: number;
  /** 推拉景深距离区间（如从特写 2.35 拉远至全景 3.55） */
  fromZ: number;
  toZ: number;
  /** 浮雕所在基准 Z 平面（默认 0） */
  targetZ?: number;
  fromFov?: number;
  toFov?: number;
  easing?: CameraEasing;
}

/**
 * 2.5D 底稿浮雕零畸变摇臂推拉机位构造器：
 * 严格保持光轴近平行（pos.xy === target.xy, roll === 0），通过垂直摇臂升降（Pedestal/Jib）+ 宏大推拉（Dolly）
 * + 3D 景深星尘视差塑造宏阔电影感，彻底避免大偏航/俯仰导致的浮雕拉扁歪斜。
 */
export function createBasReliefJibRig(spec: BasReliefJibRigSpec): CameraKeyframe[] {
  const fromX = spec.fromX ?? 0;
  const toX = spec.toX ?? fromX;
  const targetZ = spec.targetZ ?? 0;
  const fromFov = spec.fromFov ?? 1.56;
  const toFov = spec.toFov ?? fromFov;
  const easing = spec.easing ?? 'cubic-in-out';
  return [
    {
      sec: spec.startSec,
      pos: [fromX, spec.fromY, spec.fromZ],
      target: [fromX, spec.fromY, targetZ],
      fov: fromFov,
      roll: 0,
      easing,
    },
    {
      sec: spec.endSec,
      pos: [toX, spec.toY, spec.toZ],
      target: [toX, spec.toY, targetZ],
      fov: toFov,
      roll: 0,
      easing,
    },
  ];
}

export interface CameraConstraintSpec {
  fps?: number;
  width?: number;
  height?: number;
  subjectWorld?: Vec3;
  /** 主体屏幕安全区间 [minNx, maxNx, minNy, maxNy]（默认 [0.12, 0.88, 0.12, 0.85]） */
  safeBox?: readonly [number, number, number, number];
  /** 期望表观景别区间 [minApparentScale, maxApparentScale]（fov / depth） */
  scaleRange?: readonly [number, number];
  minTargetDistance?: number;
  /** 最大视角翻转速率上限（度/秒，默认 150） */
  maxAngularDegPerSec?: number;
  /** 相邻帧速度突变倍率上限（默认 4.5） */
  maxSpeedJumpRatio?: number;
  /** 可选 2.5D 底稿浮雕安全光轴偏角上限（度，如传 5 则当 |yaw| 或 |pitch| > 5° 时报警防拉扁变形） */
  basReliefMaxAngleDeg?: number;
  /** 可选 2.5D 底稿浮雕安全滚转角上限（弧度，默认 0.015） */
  basReliefMaxRollRad?: number;
}

export type CameraConstraintIssueKind =
  | 'target-pass-through'
  | 'subject-out-of-frame'
  | 'subject-outside-safe-box'
  | 'scale-out-of-range'
  | 'angular-whip'
  | 'speed-spike'
  | 'bas-relief-skew';

export interface CameraConstraintIssue {
  kind: CameraConstraintIssueKind;
  startSec: number;
  endSec: number;
  worstSec: number;
  detail: string;
}

export interface CameraPreflightReport {
  ok: boolean;
  sampleCount: number;
  minRawTargetDist: number;
  minResolvedTargetDist: number;
  maxAngularDegPerSec: number;
  issues: CameraConstraintIssue[];
}

/**
 * 镜头约束时间轴预检器：在全片渲染前定位主体出框、目标穿透、景别越界与急停/突变时刻，供创作者按需放行或修正。
 */
export function preflightCameraConstraints(
  keyframes: readonly CameraKeyframe[],
  options: CameraRigOptions = {},
  constraints: CameraConstraintSpec = {}
): CameraPreflightReport {
  if (keyframes.length === 0) {
    return {
      ok: true,
      sampleCount: 0,
      minRawTargetDist: 0,
      minResolvedTargetDist: 0,
      maxAngularDegPerSec: 0,
      issues: [],
    };
  }

  const { sorted: orderedKfs, hadOrderIssue } = normalizeKeyframesOrder(keyframes);
  const fps = Math.max(1, constraints.fps ?? 30);
  const dt = 1 / fps;
  const w = constraints.width ?? 1920;
  const h = constraints.height ?? 1080;
  const safeBox = constraints.safeBox ?? [0.12, 0.88, 0.12, 0.85];
  const minTargetDist = constraints.minTargetDistance ?? options.minTargetDistance ?? 0.18;
  const maxAngLimit = constraints.maxAngularDegPerSec ?? 150;
  const maxSpdJump = constraints.maxSpeedJumpRatio ?? 4.5;

  const t0 = orderedKfs[0].sec;
  const t1 = orderedKfs[orderedKfs.length - 1].sec;
  const steps = Math.max(2, Math.ceil(Math.max(dt, t1 - t0) / dt) + 1);

  const times = orderedKfs.map((k) => k.sec);
  const allowOvershoot = options.allowOvershoot ?? false;
  const intent: CameraTrajectoryIntent =
    options.intent ??
    (options.mode === 'keyframe' || (options.mode === undefined && orderedKfs.length === 2 && orderedKfs[0].easing !== undefined)
      ? 'stop-at-keyframes'
      : 'pass-through');
  const posSlopes: [number[], number[], number[]] = [
    computeScalarSlopes(times, orderedKfs.map((k) => k.pos[0]), allowOvershoot),
    computeScalarSlopes(times, orderedKfs.map((k) => k.pos[1]), allowOvershoot),
    computeScalarSlopes(times, orderedKfs.map((k) => k.pos[2]), allowOvershoot),
  ];
  const tgtSlopes: [number[], number[], number[]] = [
    computeScalarSlopes(times, orderedKfs.map((k) => k.target[0]), allowOvershoot),
    computeScalarSlopes(times, orderedKfs.map((k) => k.target[1]), allowOvershoot),
    computeScalarSlopes(times, orderedKfs.map((k) => k.target[2]), allowOvershoot),
  ];

  let minRawDist = Number.POSITIVE_INFINITY;
  let minResolvedDist = Number.POSITIVE_INFINITY;
  let maxAngular = 0;

  const active = new Map<CameraConstraintIssueKind, { startSec: number; endSec: number; worstSec: number; worstVal: number; detail: string }>();
  const issues: CameraConstraintIssue[] = [];
  if (hadOrderIssue) {
    issues.push({
      kind: 'speed-spike',
      startSec: Number(t0.toFixed(4)),
      endSec: Number(t1.toFixed(4)),
      worstSec: Number(t0.toFixed(4)),
      detail: '关键帧存在重复或非严格递增时间戳 sec，已按升序归一化防除零爆速；建议修正关键帧时间',
    });
  }

  const pushOrExtend = (kind: CameraConstraintIssueKind, secVal: number, severity: number, detail: string) => {
    const cur = active.get(kind);
    if (cur && secVal - cur.endSec <= dt * 1.6) {
      cur.endSec = Number(secVal.toFixed(4));
      if (severity > cur.worstVal) {
        cur.worstVal = severity;
        cur.worstSec = Number(secVal.toFixed(4));
        cur.detail = detail;
      }
    } else {
      if (cur) {
        issues.push({ kind, startSec: cur.startSec, endSec: cur.endSec, worstSec: cur.worstSec, detail: cur.detail });
      }
      active.set(kind, {
        startSec: Number(secVal.toFixed(4)),
        endSec: Number(secVal.toFixed(4)),
        worstSec: Number(secVal.toFixed(4)),
        worstVal: severity,
        detail,
      });
    }
  };

  const closeMissing = (kind: CameraConstraintIssueKind, secVal: number) => {
    const cur = active.get(kind);
    if (cur && secVal - cur.endSec > dt * 1.6) {
      issues.push({ kind, startSec: cur.startSec, endSec: cur.endSec, worstSec: cur.worstSec, detail: cur.detail });
      active.delete(kind);
    }
  };

  let prevCam: CameraState | null = null;
  let prevSpd = 0;
  const arcTable = intent === 'constant-speed'
    ? buildConstantSpeedArcTable(orderedKfs, allowOvershoot, times, posSlopes, tgtSlopes)
    : null;

  for (let i = 0; i < steps; i++) {
    const u = steps === 1 ? 0 : i / (steps - 1);
    const secVal = lerp(t0, t1, u);
    const evalSec = remapConstantSpeedTime(secVal, arcTable);
    const rawPose = evalRawPoseAtTime(evalSec, orderedKfs, intent, allowOvershoot, times, posSlopes, tgtSlopes);
    const rawDist = Math.hypot(
      rawPose.pos[0] - rawPose.target[0],
      rawPose.pos[1] - rawPose.target[1],
      rawPose.pos[2] - rawPose.target[2]
    );
    if (rawDist < minRawDist) minRawDist = rawDist;

    const cam = evaluateCameraRig(secVal, orderedKfs, { ...options, minTargetDistance: minTargetDist });
    const resDist = Math.hypot(
      cam.pos[0] - cam.target[0],
      cam.pos[1] - cam.target[1],
      cam.pos[2] - cam.target[2]
    );
    if (resDist < minResolvedDist) minResolvedDist = resDist;

    if (rawDist < minTargetDist) {
      pushOrExtend(
        'target-pass-through',
        secVal,
        minTargetDist - rawDist,
        `原始插值距目标仅 ${rawDist.toFixed(3)} < minTargetDistance(${minTargetDist.toFixed(3)})，已触发连续绕避`
      );
    } else {
      closeMissing('target-pass-through', secVal);
    }

    const subj = constraints.subjectWorld ?? cam.target;
    const proj = projectSubjectNormalized(cam, subj, w, h);
    if (!proj.visible || proj.nx < 0 || proj.nx > 1 || proj.ny < 0 || proj.ny > 1) {
      pushOrExtend(
        'subject-out-of-frame',
        secVal,
        Math.abs(proj.nx - 0.5) + Math.abs(proj.ny - 0.5),
        `主体超出画幅边界 (nx=${proj.nx.toFixed(2)}, ny=${proj.ny.toFixed(2)}, visible=${proj.visible})`
      );
    } else {
      closeMissing('subject-out-of-frame', secVal);
      if (proj.nx < safeBox[0] || proj.nx > safeBox[1] || proj.ny < safeBox[2] || proj.ny > safeBox[3]) {
        pushOrExtend(
          'subject-outside-safe-box',
          secVal,
          Math.abs(proj.nx - 0.5),
          `主体偏离画面安全区 (${proj.nx.toFixed(2)}, ${proj.ny.toFixed(2)})`
        );
      } else {
        closeMissing('subject-outside-safe-box', secVal);
      }
    }

    if (constraints.scaleRange && proj.visible) {
      const appScale = cam.fov / Math.max(1e-4, proj.depth);
      const [minS, maxS] = constraints.scaleRange;
      if (appScale < minS || appScale > maxS) {
        pushOrExtend(
          'scale-out-of-range',
          secVal,
          Math.max(minS - appScale, appScale - maxS),
          `表观景别 ${appScale.toFixed(2)} 超出范围 [${minS}, ${maxS}]`
        );
      } else {
        closeMissing('scale-out-of-range', secVal);
      }
    }

    if (constraints.basReliefMaxAngleDeg !== undefined && constraints.basReliefMaxAngleDeg > 0) {
      const yawDevDeg = (Math.atan2(Math.abs(cam.fwd[0]), Math.max(1e-5, Math.abs(cam.fwd[2]))) * 180) / Math.PI;
      const pitchDevDeg = (Math.asin(clamp(Math.abs(cam.fwd[1]), 0, 1)) * 180) / Math.PI;
      const rollLimit = constraints.basReliefMaxRollRad ?? 0.015;
      const maxAxisDeg = Math.max(yawDevDeg, pitchDevDeg);
      if (maxAxisDeg > constraints.basReliefMaxAngleDeg || Math.abs(cam.roll) > rollLimit) {
        pushOrExtend(
          'bas-relief-skew',
          secVal,
          maxAxisDeg + Math.abs(cam.roll) * 57.3,
          `2.5D 浮雕光轴偏斜超限 (yaw=${yawDevDeg.toFixed(1)}°, pitch=${pitchDevDeg.toFixed(1)}°, roll=${cam.roll.toFixed(3)} rad > 上限 ${constraints.basReliefMaxAngleDeg}°)`
        );
      } else {
        closeMissing('bas-relief-skew', secVal);
      }
    }

    if (prevCam) {
      const stepDt = Math.max(1e-5, (t1 - t0) / Math.max(1, steps - 1));
      const cosFwd = clamp(dot3(prevCam.fwd, cam.fwd), -1, 1);
      const angDegPerSec = ((Math.acos(cosFwd) * 180) / Math.PI) / stepDt;
      if (angDegPerSec > maxAngular) maxAngular = angDegPerSec;
      if (angDegPerSec > maxAngLimit) {
        pushOrExtend(
          'angular-whip',
          secVal,
          angDegPerSec,
          `视角角速度过大 (${angDegPerSec.toFixed(1)}°/s > ${maxAngLimit}°/s)`
        );
      } else {
        closeMissing('angular-whip', secVal);
      }

      const spd = Math.hypot(
        cam.pos[0] - prevCam.pos[0],
        cam.pos[1] - prevCam.pos[1],
        cam.pos[2] - prevCam.pos[2]
      ) / stepDt;
      if (i >= 2 && prevSpd > 0.08 && spd > prevSpd * maxSpdJump) {
        pushOrExtend(
          'speed-spike',
          secVal,
          spd / prevSpd,
          `运镜瞬时速度突增 ${(spd / prevSpd).toFixed(2)}x`
        );
      } else {
        closeMissing('speed-spike', secVal);
      }
      prevSpd = spd;
    }
    prevCam = cam;
  }

  for (const [kind, item] of active.entries()) {
    issues.push({ kind, startSec: item.startSec, endSec: item.endSec, worstSec: item.worstSec, detail: item.detail });
  }
  issues.sort((a, b) => a.startSec - b.startSec);

  return {
    ok: issues.length === 0,
    sampleCount: steps,
    minRawTargetDist: Number((Number.isFinite(minRawDist) ? minRawDist : 0).toFixed(4)),
    minResolvedTargetDist: Number((Number.isFinite(minResolvedDist) ? minResolvedDist : 0).toFixed(4)),
    maxAngularDegPerSec: Number(maxAngular.toFixed(2)),
    issues,
  };
}
