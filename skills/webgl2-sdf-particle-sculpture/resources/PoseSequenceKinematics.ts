/**
 * 纯码影业 · 通用光点人物多阶段连续动作 + 3D 道具轨迹联动引擎（PoseSequenceKinematics.ts · v3.18）
 * 100% 确定性、跨题材通用、单文件零外部相对依赖：
 * - 支持任意 N 阶段关键帧动作链（抛掷 / 拉弓 / 挥剑 / 起跳 / 传递 / 机械装配等）；
 * - 配合 StardustSculptureCanvas 等量层流配对（morphSwirl=0.012..0.025），高速挥臂零横条纹、零重影；
 * - 支持 3D 道具在手持阶段沿真实肩臂三次贝塞尔圆弧紧锁双掌并同步旋转，脱手毫秒以速度连续方式切向转入重力/直线弹道与 3D 翻滚！
 */

export type PoseVec3 = readonly [number, number, number];

export type ActionEaseKind = 'linear' | 'ease-in-out' | 'ease-out' | 'whip-accel' | 'heavy-lift';

export interface PosePhaseSegment {
  /** 起始关键帧姿态索引（例如 0, 1, 2, 3） */
  fromPose: number;
  /** 目标关键帧姿态索引；传 null 表示保持 fromPose 静态蓄力/停顿 */
  toPose: number | null;
  /** 本阶段起始时刻（秒） */
  startSec: number;
  /** 本阶段结束时刻（秒） */
  endSec: number;
  /** 动作缓动曲线（默认 'ease-in-out'；爆发甩臂推荐 'whip-accel'；吃力抬举推荐 'heavy-lift'） */
  ease?: ActionEaseKind;
  /** 起始插值进度偏置（0..1，用于衔接上一阶段的预蓄力微抬，默认 0） */
  fromProgress?: number;
  /** 结束插值进度（0..1，默认 1） */
  toProgress?: number;
  /** GPU 变形旋流幅度（小幅紧凑过渡推荐 0.012..0.022，写意换景可用 0.35..0.45） */
  morphSwirl?: number;
  /** 附着道具模式：'attached' 沿三次贝塞尔弧紧锁手部 | 'ballistic' 切入脱手弹道 | 'hidden' 隐藏 */
  propMode?: 'attached' | 'ballistic' | 'hidden';
  /** propMode === 'attached' 时的局部坐标系三次贝塞尔控制点 [P0, P1, P2, P3] */
  propArc?: readonly [PoseVec3, PoseVec3, PoseVec3, PoseVec3];
  /** propMode === 'attached' 时的起始/结束欧拉角 [rx, ry, rz]（弧度） */
  propRotFrom?: PoseVec3;
  propRotTo?: PoseVec3;
  /** 静态蓄力呼吸微颤振幅（局部单位，默认 0） */
  propBreathAmp?: number;
  /** 道具出现淡入时长（秒，多轮循环拾取新道具时避免瞬现） */
  propFadeInSec?: number;
}

export interface BallisticPropConfig {
  /** 脱手精确时刻（秒） */
  launchSec: number;
  /** 脱手瞬间局部坐标（建议与前一段 propArc[3] 完全重合实现零跳变） */
  originLocal: PoseVec3;
  /** 脱手瞬间局部速度向量 [vx, vy, vz]（单位/秒；省略时自动从甩臂终点切向导出；镜像 mirrorX=true 时自动翻转 vx） */
  velocityLocal?: PoseVec3;
  /** 重力加速度（正值向下，局部单位/秒²，默认 6.2） */
  gravityLocal?: number;
  /** 飞行期 3D 翻滚角速度 [wx, wy, wz]（弧度/秒） */
  angularVel?: PoseVec3;
  /** 脱手瞬间初始欧拉角 [rx, ry, rz]（弧度） */
  initialRot?: PoseVec3;
  /** 飞行最长显示时长（秒） */
  maxFlightDur: number;
  /** 尾段星尘渐溶窗口时长（秒，默认 0.42） */
  dissolveTailSec?: number;
}

export interface PoseSequenceConfig {
  /** 按时间有序排列的动作阶段列表 */
  phases: readonly PosePhaseSegment[];
  /** 可选脱手弹道配置（存在时在 sec >= launchSec 后持续求解 3D 翻滚弹道） */
  ballistic?: BallisticPropConfig;
  /** 是否水平镜像 X 轴与 Y/Z 旋转（true = 镜像朝右，false = 原始朝向，默认 false） */
  mirrorX?: boolean;
  /** 道具相对人物 worldScale 的额外缩放倍率（默认 1.0） */
  propScaleMul?: number;
}

export interface PoseSequencePropState {
  visible: boolean;
  /** 人物局部坐标系下道具中心位置（传给 transformLocalPropToWorld 换算为世界坐标） */
  localPos: [number, number, number];
  /** 3D 欧拉旋转 [rx, ry, rz]（弧度） */
  rot: [number, number, number];
  scaleMul: number;
  inFlight: boolean;
  flightDt: number;
  dissolve: number;
  opacity: number;
}

export interface PoseSequenceFrameState {
  poseA: number;
  poseB: number | null;
  morph: number;
  morphSwirl: number;
  phaseIndex: number;
  prop: PoseSequencePropState;
}

function clamp01Kin(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function evalActionEase(kind: ActionEaseKind, rawT: number): number {
  const t = clamp01Kin(rawT);
  switch (kind) {
    case 'linear':
      return t;
    case 'ease-out':
      return 1 - Math.pow(1 - t, 3);
    case 'whip-accel':
      return Math.pow(t, 1.58);
    case 'heavy-lift': {
      const p = 3.0;
      const q = 2.4;
      const a = q / (p + q);
      return t < 0.5 ? a * Math.pow(2 * t, p) : 1 - (1 - a) * Math.pow(2 * (1 - t), q);
    }
    case 'ease-in-out':
    default:
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }
}

function evalActionEaseDerivative(kind: ActionEaseKind, rawT: number): number {
  const t = clamp01Kin(rawT);
  switch (kind) {
    case 'linear':
      return 1;
    case 'ease-out':
      return 3 * Math.pow(1 - t, 2);
    case 'whip-accel':
      return t <= 0 ? 0 : 1.58 * Math.pow(t, 0.58);
    case 'heavy-lift': {
      const p = 3.0;
      const q = 2.4;
      const a = q / (p + q);
      return t < 0.5
        ? 2 * p * a * Math.pow(2 * t, p - 1)
        : 2 * q * (1 - a) * Math.pow(2 * (1 - t), q - 1);
    }
    case 'ease-in-out':
    default:
      return t < 0.5 ? 12 * t * t : 12 * (1 - t) * (1 - t);
  }
}

function evalCubicBezierDerivativeVec3(
  p0: PoseVec3,
  p1: PoseVec3,
  p2: PoseVec3,
  p3: PoseVec3,
  t: number
): [number, number, number] {
  const c = clamp01Kin(t);
  const u = 1 - c;
  const k0 = 3 * u * u;
  const k1 = 6 * u * c;
  const k2 = 3 * c * c;
  return [
    k0 * (p1[0] - p0[0]) + k1 * (p2[0] - p1[0]) + k2 * (p3[0] - p2[0]),
    k0 * (p1[1] - p0[1]) + k1 * (p2[1] - p1[1]) + k2 * (p3[1] - p2[1]),
    k0 * (p1[2] - p0[2]) + k1 * (p2[2] - p1[2]) + k2 * (p3[2] - p2[2]),
  ];
}

function resolveBallisticLaunchVelocity(
  phases: readonly PosePhaseSegment[],
  ballistic: BallisticPropConfig
): PoseVec3 {
  if (ballistic.velocityLocal) {
    return ballistic.velocityLocal;
  }
  let prevPh: PosePhaseSegment | null = null;
  for (let i = 0; i < phases.length; i++) {
    const cand = phases[i];
    if (cand.propMode === 'attached' && cand.propArc && cand.startSec <= ballistic.launchSec + 1e-5) {
      if (
        !prevPh ||
        Math.abs(cand.endSec - ballistic.launchSec) <= Math.abs(prevPh.endSec - ballistic.launchSec)
      ) {
        prevPh = cand;
      }
    }
  }
  if (!prevPh || !prevPh.propArc || prevPh.toPose === null) {
    return [0, 0, 0];
  }
  const dur = Math.max(1e-4, prevPh.endSec - prevPh.startSec);
  const rawU = clamp01Kin((ballistic.launchSec - prevPh.startSec) / dur);
  const ease = prevPh.ease ?? 'ease-in-out';
  const fromP = prevPh.fromProgress ?? 0;
  const toP = prevPh.toProgress ?? 1;
  const morphAtLaunch = fromP + (toP - fromP) * evalActionEase(ease, rawU);
  const dmDt = ((toP - fromP) * evalActionEaseDerivative(ease, rawU)) / dur;
  const dBdm = evalCubicBezierDerivativeVec3(
    prevPh.propArc[0],
    prevPh.propArc[1],
    prevPh.propArc[2],
    prevPh.propArc[3],
    morphAtLaunch
  );
  return [dBdm[0] * dmDt, dBdm[1] * dmDt, dBdm[2] * dmDt];
}

export function evalCubicBezierVec3(
  p0: PoseVec3,
  p1: PoseVec3,
  p2: PoseVec3,
  p3: PoseVec3,
  t: number
): [number, number, number] {
  const c = clamp01Kin(t);
  const u = 1 - c;
  const u2 = u * u;
  const u3 = u2 * u;
  const t2 = c * c;
  const t3 = t2 * c;
  return [
    u3 * p0[0] + 3 * u2 * c * p1[0] + 3 * u * t2 * p2[0] + t3 * p3[0],
    u3 * p0[1] + 3 * u2 * c * p1[1] + 3 * u * t2 * p2[1] + t3 * p3[1],
    u3 * p0[2] + 3 * u2 * c * p1[2] + 3 * u * t2 * p2[2] + t3 * p3[2],
  ];
}

/** 将局部道具坐标按人物的 worldScale 与 worldOffset 精确映射为 3D 世界坐标 */
export function transformLocalPropToWorld(
  localPos: PoseVec3,
  worldScale: number,
  worldOffset: PoseVec3
): [number, number, number] {
  return [
    localPos[0] * worldScale + worldOffset[0],
    localPos[1] * worldScale + worldOffset[1],
    localPos[2] * worldScale + worldOffset[2],
  ];
}

function mirrorPt(pt: PoseVec3, mirrorX: boolean): [number, number, number] {
  return [mirrorX ? -pt[0] : pt[0], pt[1], pt[2]];
}

function mirrorRot(rot: PoseVec3, mirrorX: boolean): [number, number, number] {
  return [rot[0], mirrorX ? -rot[1] : rot[1], mirrorX ? -rot[2] : rot[2]];
}

/**
 * 确定性求解任意 N 阶段连续动作状态机与 3D 道具轨迹（零跳变、速度连续）
 */
export function evaluatePoseSequence(sec: number, config: PoseSequenceConfig): PoseSequenceFrameState {
  const { phases, ballistic, mirrorX = false, propScaleMul = 1.0 } = config;
  if (phases.length === 0) {
    return {
      poseA: 0,
      poseB: null,
      morph: 0,
      morphSwirl: 0.015,
      phaseIndex: 0,
      prop: {
        visible: false,
        localPos: [0, 0, 0],
        rot: [0, 0, 0],
        scaleMul: propScaleMul,
        inFlight: false,
        flightDt: 0,
        dissolve: 0,
        opacity: 0,
      },
    };
  }

  let phaseIdx = phases.length - 1;
  for (let i = 0; i < phases.length; i++) {
    if (sec < phases[i].endSec) {
      phaseIdx = i;
      break;
    }
  }
  const ph = phases[phaseIdx];
  const dur = Math.max(1e-4, ph.endSec - ph.startSec);
  const rawU = clamp01Kin((sec - ph.startSec) / dur);
  const easedU = evalActionEase(ph.ease ?? 'ease-in-out', rawU);
  const fromP = ph.fromProgress ?? 0;
  const toP = ph.toProgress ?? 1;
  const morph = ph.toPose === null ? 0 : fromP + (toP - fromP) * easedU;
  const morphSwirl = ph.morphSwirl ?? 0.015;

  const propMode = ph.propMode ?? (ballistic && sec >= ballistic.launchSec ? 'ballistic' : 'hidden');

  if (propMode === 'ballistic' && ballistic) {
    const dt = sec - ballistic.launchSec;
    const visible = dt >= 0 && dt <= ballistic.maxFlightDur;
    const orig = mirrorPt(ballistic.originLocal, mirrorX);
    const baseVel = resolveBallisticLaunchVelocity(phases, ballistic);
    const vx = mirrorX ? -baseVel[0] : baseVel[0];
    const vy = baseVel[1];
    const vz = baseVel[2];
    const g = ballistic.gravityLocal ?? 6.2;
    const localPos: [number, number, number] = [
      orig[0] + vx * Math.max(0, dt),
      orig[1] + vy * Math.max(0, dt) - 0.5 * g * Math.max(0, dt) * Math.max(0, dt),
      orig[2] + vz * Math.max(0, dt),
    ];
    const r0 = mirrorRot(ballistic.initialRot ?? [0, 0, 0], mirrorX);
    const av = mirrorRot(ballistic.angularVel ?? [4.0, 3.0, 7.2], mirrorX);
    const rot: [number, number, number] = [
      r0[0] + av[0] * Math.max(0, dt),
      r0[1] + av[1] * Math.max(0, dt),
      r0[2] + av[2] * Math.max(0, dt),
    ];
    const tail = Math.max(0.05, ballistic.dissolveTailSec ?? 0.42);
    const dissolve = clamp01Kin((dt - (ballistic.maxFlightDur - tail)) / tail);
    return {
      poseA: ph.fromPose,
      poseB: ph.toPose,
      morph,
      morphSwirl,
      phaseIndex: phaseIdx,
      prop: {
        visible,
        localPos,
        rot,
        scaleMul: propScaleMul,
        inFlight: true,
        flightDt: Math.max(0, dt),
        dissolve,
        opacity: visible ? clamp01Kin(1 - dissolve * 0.92) : 0,
      },
    };
  }

  if (propMode === 'attached' && ph.propArc) {
    const posRaw = evalCubicBezierVec3(ph.propArc[0], ph.propArc[1], ph.propArc[2], ph.propArc[3], morph);
    const localPos = mirrorPt(posRaw, mirrorX);
    if (ph.propBreathAmp && ph.propBreathAmp > 0) {
      localPos[1] += Math.sin((sec - ph.startSec) * 2.5) * ph.propBreathAmp;
    }
    const rFrom = ph.propRotFrom ?? [0, 0, 0];
    const rTo = ph.propRotTo ?? rFrom;
    const rotRaw: [number, number, number] = [
      rFrom[0] + (rTo[0] - rFrom[0]) * morph,
      rFrom[1] + (rTo[1] - rFrom[1]) * morph,
      rFrom[2] + (rTo[2] - rFrom[2]) * morph,
    ];
    const rot = mirrorRot(rotRaw, mirrorX);
    const op = ph.propFadeInSec && ph.propFadeInSec > 0
      ? clamp01Kin((sec - ph.startSec) / ph.propFadeInSec)
      : 1;
    return {
      poseA: ph.fromPose,
      poseB: ph.toPose,
      morph,
      morphSwirl,
      phaseIndex: phaseIdx,
      prop: {
        visible: op > 0.005,
        localPos,
        rot,
        scaleMul: propScaleMul,
        inFlight: false,
        flightDt: 0,
        dissolve: 0,
        opacity: op,
      },
    };
  }

  return {
    poseA: ph.fromPose,
    poseB: ph.toPose,
    morph,
    morphSwirl,
    phaseIndex: phaseIdx,
    prop: {
      visible: false,
      localPos: [0, 0, 0],
      rot: [0, 0, 0],
      scaleMul: propScaleMul,
      inFlight: false,
      flightDt: 0,
      dissolve: 0,
      opacity: 0,
    },
  };
}

export interface CyclicPoseWindow {
  endSec: number;
  config: PoseSequenceConfig;
}

/** 多轮连续循环动作调度器（例如连续多轮搬举投掷 / 连续挥击） */
export function evaluateCyclicPoseSequence(sec: number, cycles: readonly CyclicPoseWindow[]): PoseSequenceFrameState {
  if (cycles.length === 0) {
    return evaluatePoseSequence(sec, { phases: [] });
  }
  for (let i = 0; i < cycles.length; i++) {
    if (sec < cycles[i].endSec || i === cycles.length - 1) {
      return evaluatePoseSequence(sec, cycles[i].config);
    }
  }
  return evaluatePoseSequence(sec, cycles[cycles.length - 1].config);
}

export interface ThrowActionPresetOptions {
  startSec: number;
  hoistStartSec: number;
  windupPeakSec: number;
  whipStartSec: number;
  launchSec: number;
  followEndSec: number;
  recoverStartSec?: number;
  recoverEndSec?: number;
  /** 三个手持关键帧局部坐标（默认面向左，镜像传 mirrorX=true） */
  gripLow?: PoseVec3;
  gripOverhead?: PoseVec3;
  gripRelease?: PoseVec3;
  mirrorX?: boolean;
  launchVelocity?: PoseVec3;
  gravity?: number;
  maxFlightDur?: number;
  propScaleMul?: number;
  preLiftFraction?: number;
  pickupFadeInSec?: number;
}

/**
 * 开箱即用的四阶段抛掷动作范本工厂：
 * - Pose 0（蹲身低握）→ Pose 1（后仰过顶满弓）→ Pose 2（爆发弓步甩臂脱手）→ Pose 3（空掌惯性收势）
 * - 道具全程自动沿肩臂三次贝塞尔弧举升过顶并切向无缝进入 3D 翻滚抛物线飞行！
 */
export function createThrowActionPreset(opts: ThrowActionPresetOptions): PoseSequenceConfig {
  const pLow: PoseVec3 = opts.gripLow ?? [-0.52, -0.27, 0.03];
  const pOver: PoseVec3 = opts.gripOverhead ?? [0.53, 0.82, 0.03];
  const pRel: PoseVec3 = opts.gripRelease ?? [-0.55, 0.78, 0.03];
  const preLift = clamp01Kin(opts.preLiftFraction ?? 0);

  const hoistArc: readonly [PoseVec3, PoseVec3, PoseVec3, PoseVec3] = [
    pLow,
    [pLow[0] * 0.88, Math.max(pLow[1] + 0.65, 0.42), 0.05],
    [pOver[0] * 0.45, pOver[1] + 0.26, 0.05],
    pOver,
  ];
  const whipDur = Math.max(1e-4, opts.launchSec - opts.whipStartSec);
  const dmDtAt1 = 1.58 / whipDur;
  const vLaunch: PoseVec3 = opts.launchVelocity ?? [-2.85, 0.20, 0.04];
  const p2Whip: PoseVec3 = [
    pRel[0] - vLaunch[0] / (3 * dmDtAt1),
    pRel[1] - vLaunch[1] / (3 * dmDtAt1),
    pRel[2] - vLaunch[2] / (3 * dmDtAt1),
  ];
  const whipArc: readonly [PoseVec3, PoseVec3, PoseVec3, PoseVec3] = [
    pOver,
    [pOver[0] * 0.34, pOver[1] + 0.36, 0.05],
    p2Whip,
    pRel,
  ];

  const phases: PosePhaseSegment[] = [
    {
      fromPose: 0,
      toPose: preLift > 0.002 ? 1 : null,
      startSec: opts.startSec,
      endSec: opts.hoistStartSec,
      ease: 'ease-in-out',
      fromProgress: 0,
      toProgress: preLift,
      morphSwirl: 0.015,
      propMode: 'attached',
      propArc: hoistArc,
      propRotFrom: [0.06, -0.14, -0.34],
      propRotTo: [0.24, 0.14, 0.82],
      propBreathAmp: 0.014,
      propFadeInSec: opts.pickupFadeInSec ?? 0,
    },
    {
      fromPose: 0,
      toPose: 1,
      startSec: opts.hoistStartSec,
      endSec: opts.windupPeakSec,
      ease: 'heavy-lift',
      fromProgress: preLift,
      toProgress: 1,
      morphSwirl: 0.016,
      propMode: 'attached',
      propArc: hoistArc,
      propRotFrom: [0.08, -0.14, -0.34],
      propRotTo: [0.26, 0.14, 0.82],
    },
    {
      fromPose: 1,
      toPose: null,
      startSec: opts.windupPeakSec,
      endSec: opts.whipStartSec,
      ease: 'linear',
      morphSwirl: 0.012,
      propMode: 'attached',
      propArc: [pOver, pOver, pOver, pOver],
      propRotFrom: [0.26, 0.14, 0.82],
      propRotTo: [0.26, 0.14, 0.82],
      propBreathAmp: 0.012,
    },
    {
      fromPose: 1,
      toPose: 2,
      startSec: opts.whipStartSec,
      endSec: opts.launchSec,
      ease: 'whip-accel',
      morphSwirl: 0.012,
      propMode: 'attached',
      propArc: whipArc,
      propRotFrom: [0.26, 0.14, 0.82],
      propRotTo: [0.08, -0.28, -0.63],
    },
    {
      fromPose: 2,
      toPose: 3,
      startSec: opts.launchSec,
      endSec: opts.followEndSec,
      ease: 'ease-out',
      morphSwirl: 0.015,
      propMode: 'ballistic',
    },
  ];

  if (opts.recoverStartSec !== undefined && opts.recoverEndSec !== undefined) {
    if (opts.recoverStartSec > opts.followEndSec + 1e-4) {
      phases.push({
        fromPose: 3,
        toPose: null,
        startSec: opts.followEndSec,
        endSec: opts.recoverStartSec,
        morphSwirl: 0.015,
        propMode: 'ballistic',
      });
    }
    phases.push({
      fromPose: 3,
      toPose: 0,
      startSec: opts.recoverStartSec,
      endSec: opts.recoverEndSec,
      ease: 'ease-in-out',
      morphSwirl: 0.022,
      propMode: 'ballistic',
    });
  } else {
    phases.push({
      fromPose: 3,
      toPose: null,
      startSec: opts.followEndSec,
      endSec: opts.followEndSec + 100,
      morphSwirl: 0.015,
      propMode: 'ballistic',
    });
  }

  return {
    phases,
    mirrorX: opts.mirrorX ?? false,
    propScaleMul: opts.propScaleMul ?? 1.0,
    ballistic: {
      launchSec: opts.launchSec,
      originLocal: pRel,
      velocityLocal: vLaunch,
      gravityLocal: opts.gravity ?? 6.2,
      initialRot: [0.08, -0.28, -0.63],
      angularVel: [4.4, -3.2, -7.6],
      maxFlightDur: opts.maxFlightDur ?? 1.1,
      dissolveTailSec: 0.42,
    },
  };
}
