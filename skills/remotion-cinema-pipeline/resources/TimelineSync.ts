/**
 * 纯码影业 · 一源多用时间码、SRT/WebVTT 字幕同步、可控变量比选、脏区间计算与可编辑交付工具（TimelineSync v3.16）
 * 纯 TypeScript 零 DOM/React 依赖：
 * - parseSrt()：兼容含空格空行、同块多时间轴、WebVTT STYLE/NOTE 清洗与严格 HH:MM:SS 分秒上限校验；
 * - formatSrt() / exportShotSheetJson() / exportShotSheetCsv()：导出可继续编辑的外挂字幕与镜头表；
 * - sampleBeatTrack() / sampleBeatBand()：支持任意跨帧率线性插值踩点；
 * - getAspectSafeZone()：横屏/竖屏/方屏同源安全区规范；
 * - computeAffectedTimeRanges() / timeRangesToFrameRanges()：按字幕、转场、单镜或全局主题引用精确计算局部重渲脏区间。
 */
/** 与 <CinemaSubtitles> 完全兼容的自包含字幕时间码结构（确保单文件独立拷贝零报错） */
export interface TimelineSubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
  secondaryText?: string;
  /** 可选说话人标识（导出 SDH 无障碍字幕时前缀为 [说话人]） */
  speaker?: string;
  /** 可选关键环境声/拟音说明（导出 SDH 无障碍字幕时标注为 (音效)） */
  soundCue?: string;
}

function parseSrtTimeToSec(token: string): number | null {
  const s = token.trim();
  const mFull = s.match(/^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (mFull) {
    const hh = Number(mFull[1]);
    const mm = Number(mFull[2]);
    const ss = Number(mFull[3]);
    const ms = Number(mFull[4].padEnd(3, '0'));
    if (mm >= 60 || ss >= 60) return null;
    return hh * 3600 + mm * 60 + ss + ms / 1000;
  }
  const mShort = s.match(/^(\d{1,2}):(\d{2})[,.](\d{1,3})$/);
  if (mShort) {
    const mm = Number(mShort[1]);
    const ss = Number(mShort[2]);
    const ms = Number(mShort[3].padEnd(3, '0'));
    if (mm >= 60 || ss >= 60) return null;
    return mm * 60 + ss + ms / 1000;
  }
  return null;
}

const HTML_ENTITY_DECODE_MAP: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/gi, (full, name: string) => {
    return HTML_ENTITY_DECODE_MAP[name.toLowerCase()] ?? full;
  });
}

function sanitizeCueLine(line: string): string {
  return decodeHtmlEntities(
    line.replace(/<\/?(?:i|b|u|s|em|strong|font|span|ruby|rt|c|v|lang)\b[^>]*>|<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}>/gi, '')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ParseSrtOptions {
  /** 当单条字幕包含两行及以上时，是否将第二行自动拆入 secondaryText（适合中英双语字幕，默认 true） */
  splitBilingual?: boolean;
  /** 全局时间偏移（秒，可用于整段字幕微调对齐） */
  offsetSec?: number;
}

const SRT_TIME_TOKEN_RE = /^\d{1,3}:\d{2}(?::\d{2})?[,.]\d{1,3}$/;

function isTimeRangeLine(line: string): boolean {
  const arrow = line.indexOf('-->');
  if (arrow < 0) return false;
  const startTok = line.slice(0, arrow).trim();
  const endTok = line.slice(arrow + 3).trim().split(/\s+/)[0] || '';
  return SRT_TIME_TOKEN_RE.test(startTok) && SRT_TIME_TOKEN_RE.test(endTok);
}

/**
 * 将标准 SRT / WebVTT 字幕文本解析为 <CinemaSubtitles cues={...} /> 可直接消费的 TimelineSubtitleCue[]。
 */
export function parseSrt(rawText: string, options: ParseSrtOptions = {}): TimelineSubtitleCue[] {
  const { splitBilingual = true, offsetSec = 0 } = options;
  const clean = rawText
    .replace(/^\uFEFF/, '')
    .replace(/\r\n|\r/g, '\n')
    .replace(/^WEBVTT[^\n]*(?:\n|$)/i, '');
  const blocks = clean.split(/\n[ \t]*\n+/);
  const cues: TimelineSubtitleCue[] = [];

  for (const blk of blocks) {
    const rawLines = blk
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (rawLines.length === 0) continue;

    // 跳过 WebVTT 元数据块（STYLE / NOTE / REGION）
    const headUpper = rawLines[0].toUpperCase();
    if (
      headUpper === 'STYLE' ||
      headUpper.startsWith('STYLE ') ||
      headUpper === 'NOTE' ||
      headUpper.startsWith('NOTE ') ||
      headUpper === 'REGION' ||
      headUpper.startsWith('REGION ')
    ) {
      continue;
    }

    // 兼容块内紧邻多条 --> 时间轴（无空行分隔时拆成独立字幕段）
    const timeLineIndices: number[] = [];
    for (let i = 0; i < rawLines.length; i++) {
      if (isTimeRangeLine(rawLines[i])) {
        timeLineIndices.push(i);
      }
    }
    if (timeLineIndices.length === 0) continue;

    for (let k = 0; k < timeLineIndices.length; k++) {
      const timeIdx = timeLineIndices[k];
      const nextTimeIdx = k + 1 < timeLineIndices.length ? timeLineIndices[k + 1] : rawLines.length;
      const [startRaw, endRaw] = rawLines[timeIdx].split('-->');
      const parsedStart = parseSrtTimeToSec(startRaw);
      const parsedEnd = parseSrtTimeToSec((endRaw || '').trim().split(/\s+/)[0] || '');
      if (parsedStart === null || parsedEnd === null || parsedEnd < parsedStart) continue;

      const shiftedEnd = parsedEnd + offsetSec;
      const shiftedStart = parsedStart + offsetSec;
      if (shiftedEnd <= 0) continue;
      const startSec = Math.max(0, shiftedStart);
      const endSec = Math.max(startSec, shiftedEnd);

      // 若下一段前面紧跟纯数字 SRT 序号行则跳过序号
      let textEnd = nextTimeIdx;
      if (k + 1 < timeLineIndices.length && textEnd - 1 > timeIdx && /^\d+$/.test(rawLines[textEnd - 1])) {
        textEnd--;
      }
      const textLines = rawLines
        .slice(timeIdx + 1, textEnd)
        .map(sanitizeCueLine)
        .filter((l) => l.length > 0);
      if (textLines.length === 0) continue;

      if (splitBilingual && textLines.length >= 2) {
        cues.push({
          startSec,
          endSec,
          text: textLines[0],
          secondaryText: textLines.slice(1).join(' '),
        });
      } else {
        cues.push({
          startSec,
          endSec,
          text: textLines.join(' '),
        });
      }
    }
  }
  return cues;
}

function formatSrtTimestamp(sec: number): string {
  const safeMs = Math.max(0, Math.round(sec * 1000));
  const ms = safeMs % 1000;
  const totalSec = Math.floor(safeMs / 1000);
  const ss = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mm = totalMin % 60;
  const hh = Math.floor(totalMin / 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export type SubtitleTrackMode = 'bilingual' | 'primary' | 'secondary' | 'sdh';

export interface FormatSrtOptions {
  /** 字幕导出轨道：bilingual(默认双语)、primary(仅主语种)、secondary(仅译文)、sdh(含说话人与音效标注) */
  track?: SubtitleTrackMode;
}

export interface SubtitleTrackBundle {
  bilingual: string;
  primary: string;
  secondary: string;
  sdh: string;
  hasSecondary: boolean;
  hasSdhAnnotations: boolean;
}

const compactSrtField = (val: string | undefined): string =>
  (val ?? '').replace(/\r\n|\r/g, '\n').replace(/\n[ \t]*\n+/g, '\n').trim();

/** 将 TimelineSubtitleCue[] 格式化为可独立复用、继续编辑校译的标准 UTF-8 .srt 外挂字幕文本 */
export function formatSrt(
  cues: readonly TimelineSubtitleCue[],
  options: FormatSrtOptions = {}
): string {
  const track: SubtitleTrackMode = options.track ?? 'bilingual';
  const sorted = [...cues].sort((a, b) => a.startSec - b.startSec);
  const blocks: string[] = [];

  for (const c of sorted) {
    const bodyLines: string[] = [];
    const mainText = compactSrtField(c.text);
    const secText = compactSrtField(c.secondaryText);
    const speaker = compactSrtField(c.speaker).replace(/\s+/g, ' ');
    const soundCue = compactSrtField(c.soundCue).replace(/\s+/g, ' ');

    if (track === 'primary') {
      if (mainText) bodyLines.push(mainText);
    } else if (track === 'secondary') {
      if (secText) bodyLines.push(secText);
    } else if (track === 'sdh') {
      if (mainText) {
        bodyLines.push(speaker ? `[${speaker}] ${mainText}` : mainText);
      }
      if (soundCue) {
        bodyLines.push(`(${soundCue})`);
      }
    } else {
      if (mainText) bodyLines.push(mainText);
      if (secText) bodyLines.push(secText);
    }

    if (bodyLines.length === 0) continue;
    blocks.push(
      [
        String(blocks.length + 1),
        `${formatSrtTimestamp(c.startSec)} --> ${formatSrtTimestamp(Math.max(c.startSec, c.endSec))}`,
        ...bodyLines,
      ].join('\n')
    );
  }

  return blocks.join('\n\n') + (blocks.length > 0 ? '\n' : '');
}

/** 一键拆分导出双语、主语种、副语种译文及 SDH 无障碍（说话人+音效提示）四轨 SRT 文本 */
export function exportSubtitleTracks(cues: readonly TimelineSubtitleCue[]): SubtitleTrackBundle {
  const hasSecondary = cues.some((c) => Boolean(c.secondaryText && c.secondaryText.trim().length > 0));
  const hasSdhAnnotations = cues.some(
    (c) => Boolean((c.speaker && c.speaker.trim().length > 0) || (c.soundCue && c.soundCue.trim().length > 0))
  );
  return {
    bilingual: formatSrt(cues, { track: 'bilingual' }),
    primary: formatSrt(cues, { track: 'primary' }),
    secondary: formatSrt(cues, { track: 'secondary' }),
    sdh: formatSrt(cues, { track: 'sdh' }),
    hasSecondary,
    hasSdhAnnotations,
  };
}

export interface VoiceWindowOptions {
  /** 相邻两条字幕间隔小于该秒数时自动合并为连续避让段，避免配乐频繁抽吸（默认 0.6s） */
  mergeGapSec?: number;
  /** 旁白前提前压低余量（秒，默认 0.1s） */
  padBeforeSec?: number;
  /** 旁白后延迟回升余量（秒，默认 0.15s） */
  padAfterSec?: number;
}

/**
 * 将字幕时间码自动转为音频人声 Ducking 区间（或 AtmosphereLayer dimWindows）。
 */
export function cuesToVoiceWindows(
  cues: readonly Pick<TimelineSubtitleCue, 'startSec' | 'endSec'>[],
  options: VoiceWindowOptions = {}
): [number, number][] {
  const { mergeGapSec = 0.6, padBeforeSec = 0.1, padAfterSec = 0.15 } = options;
  if (cues.length === 0) return [];

  const sorted = [...cues]
    .map((c) => [Math.max(0, c.startSec - padBeforeSec), c.endSec + padAfterSec] as [number, number])
    .sort((a, b) => a[0] - b[0]);

  const merged: [number, number][] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const last = merged[merged.length - 1];
    if (cur[0] <= last[1] + mergeGapSec) {
      last[1] = Math.max(last[1], cur[1]);
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

/** 离线 audio-mastering-template.py --extract-beats 导出的逐帧音频节拍数据结构 */
export interface AudioBeatTrack {
  fps: number;
  durationSec: number;
  totalFrames: number;
  bpmEstimate: number;
  beatsSec: number[];
  beatFrames: number[];
  /** 逐帧总能量包络 [0..1] */
  energy: number[];
  /** 逐帧低音鼓点能量包络 [0..1] */
  bass: number[];
  /** 逐帧中频旋律/人声能量包络 [0..1] */
  mid: number[];
  /** 逐帧高频清脆能量包络 [0..1] */
  high: number[];
}

/** 安全查询任意帧的节拍包络值（支持跨帧率源采样与平滑线性插值，越界自动钳制） */
export function sampleBeatBand(
  band: readonly number[],
  frame: number,
  sourceFps?: number,
  targetFps?: number
): number {
  if (band.length === 0) return 0;
  const pos =
    sourceFps && targetFps && sourceFps > 0 && targetFps > 0
      ? frame * (sourceFps / targetFps)
      : frame;
  const clamped = Math.max(0, Math.min(band.length - 1, pos));
  const lo = Math.floor(clamped);
  const hi = Math.min(band.length - 1, lo + 1);
  const frac = clamped - lo;
  const v0 = band[lo] ?? 0;
  const v1 = band[hi] ?? v0;
  return v0 + (v1 - v0) * frac;
}

/** 按物理秒数直接采样节拍包络（独立于工程合成 FPS，兼容 24/25/30/60fps 多版本发行） */
export function sampleBeatTrack(
  track: AudioBeatTrack,
  bandName: 'energy' | 'bass' | 'mid' | 'high',
  sec: number
): number {
  const band = track[bandName];
  if (!band || band.length === 0) return 0;
  const pos = sec * (track.fps > 0 ? track.fps : 30);
  return sampleBeatBand(band, pos);
}

/** 将离线提取的 beatsSec 直接转换为 CinemaCameraRig 可用的物理震动事件表 */
export function buildBeatShakes(
  beatsSec: readonly number[],
  options: { intensity?: number; duration?: number; freq?: number; minSec?: number; maxSec?: number } = {}
): { t: number; intensity: number; duration: number; freq: number }[] {
  const { intensity = 0.024, duration = 0.28, freq = 20, minSec = 0, maxSec = Number.POSITIVE_INFINITY } = options;
  return beatsSec
    .filter((t) => t >= minSec && t <= maxSec)
    .map((t) => ({ t, intensity, duration, freq }));
}

export interface TimelineScene {
  id: string;
  startSec: number;
  endSec: number;
}

/** 查询当前秒数对应的活跃幕次及幕内局部进度 localProgress ∈ [0, 1] */
export function getActiveScene<T extends TimelineScene>(
  sec: number,
  scenes: readonly T[]
): { scene: T; localSec: number; localProgress: number } | null {
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    if (sec >= s.startSec && sec < s.endSec) {
      const dur = Math.max(1e-5, s.endSec - s.startSec);
      const localSec = sec - s.startSec;
      return { scene: s, localSec, localProgress: Math.max(0, Math.min(1, localSec / dur)) };
    }
  }
  return null;
}

export interface FrameFocus {
  imageKey: string;
  digest: string;
  baseX: number | null;
  baseY: number | null;
  x: number;
  y: number;
  locked: boolean;
  origin: 'manual' | 'auto';
  keyframes?: readonly { t:number; x:number; y:number }[];
}

export type FrameFocusProfiles = Partial<Record<'landscape' | 'vertical' | 'feed' | 'square' | 'cinema', FrameFocus>>;

export interface ScenePacingSpec {
  frameFocus?: FrameFocus;
  frameFocusByProfile?: FrameFocusProfiles;
  paceMultiplier?: number;
  cameraPace?: number;
  elementPace?: number;
  durationScale?: number;
}

export interface ResolvedScenePacing {
  cameraPace: number;
  elementPace: number;
  durationScale: number;
}

/** 统一解析单镜头调速配置（cameraPace / elementPace 默认回退 paceMultiplier，全部安全钳制至 [0.25, 4.0]） */
export function resolveScenePacing(spec?: ScenePacingSpec): ResolvedScenePacing {
  const clampVal = (input: unknown, fallback: number): number => {
    const v = typeof input === 'string' && input.trim() ? Number(input) : input;
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return fallback;
    return Math.max(0.25, Math.min(4.0, v));
  };
  const basePace = clampVal(spec?.paceMultiplier, 1);
  return {
    cameraPace: clampVal(spec?.cameraPace, basePace),
    elementPace: clampVal(spec?.elementPace, basePace),
    durationScale: clampVal(spec?.durationScale, 1),
  };
}

/** 将全局秒数映射为该幕内部按 pace 倍速推进（首段加速或减速并安全钳制）的等效时间 */
export function samplePacedSceneSec(sec: number, scene: TimelineScene, pace: number): number {
  const safePace = typeof pace === 'number' && Number.isFinite(pace) && pace > 0 ? pace : 1;
  const localSec = Math.max(0, sec - scene.startSec);
  const dur = Math.max(0, scene.endSec - scene.startSec);
  if (Math.abs(safePace - 1) < 1e-6) {
    return scene.startSec + Math.min(dur, localSec);
  }
  return scene.startSec + Math.min(dur, localSec * safePace);
}

export interface EffectiveTimelineResult<T extends TimelineScene> {
  scenes: T[];
  contentDurationSec: number;
  hasDurationScaling: boolean;
  remapSec: (baseSec: number) => number;
  remapCues: <C extends TimelineSubtitleCue>(cues: readonly C[]) => C[];
}

/**
 * 合并全局覆写 __global 与单镜头覆写 overrides[sceneId]（单镜头属性优先）。
 */
export function resolveEffectiveSceneOverride<T extends object>(
  overrides: Partial<Record<string, T>> | undefined,
  sceneId: string
): T | undefined {
  const globalPatch = overrides?.__global;
  const scenePatch = overrides?.[sceneId];
  if (!globalPatch && !scenePatch) return undefined;
  return Object.assign({}, globalPatch ?? {}, scenePatch ?? {}) as T;
}

function assertSceneIds(scenes: readonly { id: string }[]): void {
  const ids = new Set<string>();
  for (const { id } of scenes) {
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) throw new Error('SCENES 需要唯一、非空的镜头 ID');
    if (id === 'credit' || id === '__global' || Object.prototype.hasOwnProperty.call(Object.prototype, id)) {
      throw new Error(`SCENES 不能使用保留镜头 ID '${id}'`);
    }
    ids.add(id);
  }
}

/**
 * 根据每幕 durationScale 计算伸缩后的真实连续切点与正文总时长，并提供字幕/事件时间戳重映射。
 * 支持 __global.durationScale、未缩放时 Math.max(lastSceneEnd, baseContentDurationSec) 与缩放时末尾 tailHold。
 */
export function resolveEffectiveScenes<T extends TimelineScene>(
  baseScenes: readonly T[],
  overrides?: Partial<Record<string, ScenePacingSpec>>,
  baseContentDurationSec?: number
): EffectiveTimelineResult<T> {
  assertSceneIds(baseScenes);
  // 调度器和裸 Studio 使用同一镜头级选片记录，切换图片或重设源焦点后不能沿用旧坐标。
  if (overrides) {
    baseScenes = baseScenes.map((scene) => {
      const point = overrides[scene.id]?.frameFocus;
      const profiles = overrides[scene.id]?.frameFocusByProfile;
      if (!point && !profiles) return scene;
      const raw = (scene as T & { visual?: string | { src:string; focusX?:number; focusY?:number } }).visual;
      const visual = typeof raw === 'string' ? {src:raw} : raw;
      const matches = (p: FrameFocus) => visual && p && visual.src === p.imageKey && (visual.focusX ?? null) === p.baseX &&
        (visual.focusY ?? null) === p.baseY && [p.x,p.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
      if (!visual || (point && !matches(point)) || (profiles && Object.entries(profiles).some(([name,p]) =>
          !['landscape','vertical','feed','square','cinema'].includes(name) || !matches(p)))) {
        throw new Error('取景记录与镜头不一致，请重新运行 pnpm focus 核对');
      }
      // 裸 Studio 在计算时长时还没有画幅上下文，由构图器和素材图层按实际画幅选择同一焦点。
      return { ...scene, visual:{...visual, ...(point && {focusX:point.x, focusY:point.y}),
        ...(point?.keyframes && {__cinemaPath:point.keyframes}),
        ...(profiles && {__cinemaProfiles:profiles})} };
    });
  }
  const hasExplicitBaseDur =
    typeof baseContentDurationSec === 'number' && Number.isFinite(baseContentDurationSec) && baseContentDurationSec >= 0;
  if (baseScenes.length === 0) {
    return {
      scenes: [],
      contentDurationSec: hasExplicitBaseDur ? baseContentDurationSec : 0,
      hasDurationScaling: false,
      remapSec: (baseSec: number) => baseSec,
      remapCues: <C extends TimelineSubtitleCue>(cues: readonly C[]) => [...cues],
    };
  }

  const scales = baseScenes.map(
    (s) => resolveScenePacing(resolveEffectiveSceneOverride(overrides, s.id)).durationScale
  );
  const hasDurationScaling = scales.some((sc) => Math.abs(sc - 1) > 1e-6);
  const lastSceneEnd = baseScenes.reduce((acc, s) => Math.max(acc, s.endSec), 0);
  const resolvedBaseDur = hasExplicitBaseDur ? Math.max(lastSceneEnd, baseContentDurationSec) : lastSceneEnd;

  if (!hasDurationScaling) {
    return {
      scenes: [...baseScenes],
      contentDurationSec: resolvedBaseDur,
      hasDurationScaling: false,
      remapSec: (baseSec: number) => baseSec,
      remapCues: <C extends TimelineSubtitleCue>(cues: readonly C[]) => [...cues],
    };
  }

  const mapped: T[] = [];
  let cursor = baseScenes[0].startSec;
  for (let i = 0; i < baseScenes.length; i++) {
    const src = baseScenes[i];
    const baseDur = Math.max(0.05, src.endSec - src.startSec);
    const effDur = Number((baseDur * scales[i]).toFixed(4));
    const startSec = Number(cursor.toFixed(4));
    const endSec = Number((cursor + effDur).toFixed(4));
    mapped.push({ ...src, startSec, endSec });
    cursor = endSec;
  }

  const lastB = baseScenes[baseScenes.length - 1];
  const lastM = mapped[mapped.length - 1];
  const tailHold = Math.max(0, resolvedBaseDur - lastB.endSec);

  const remapSec = (baseSec: number): number => {
    if (baseSec <= baseScenes[0].startSec) return baseSec;
    for (let i = 0; i < baseScenes.length; i++) {
      const b = baseScenes[i];
      const m = mapped[i];
      if (baseSec <= b.endSec + 1e-6) {
        const bDur = Math.max(1e-5, b.endSec - b.startSec);
        const u = Math.max(0, Math.min(1, (baseSec - b.startSec) / bDur));
        return Number((m.startSec + u * (m.endSec - m.startSec)).toFixed(4));
      }
    }
    return Number((lastM.endSec + (baseSec - lastB.endSec)).toFixed(4));
  };

  const remapCues = <C extends TimelineSubtitleCue>(cues: readonly C[]): C[] =>
    cues.map((c) => {
      const startSec = remapSec(c.startSec);
      const endSec = Math.max(startSec + 0.05, remapSec(c.endSec));
      return { ...c, startSec, endSec };
    });

  return {
    scenes: mapped,
    contentDurationSec: Number((lastM.endSec + tailHold).toFixed(4)),
    hasDurationScaling: true,
    remapSec,
    remapCues,
  };
}

export interface AspectSafeZone {
  orientation: 'landscape' | 'portrait' | 'square';
  isPortrait: boolean;
  resScale: number;
  topSafePx: number;
  subtitleBottomPx: number;
  sideMarginPx: number;
  maxTextWidthPct: number;
  subtitleMaxWidthPct: number;
}

/** 根据合成画幅自动计算跨平台安全区（9:16 竖屏抬高底部安全区至 22.5% 避让手机端交互栏） */
export function getAspectSafeZone(width: number, height: number): AspectSafeZone {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const resScale = Math.min(w / 1920, h / 1080);
  const isPortrait = h > w * 1.05;
  const isSquare = !isPortrait && Math.abs(w - h) <= w * 0.08;
  const orientation = isPortrait ? 'portrait' : isSquare ? 'square' : 'landscape';

  const subtitleBottomPx = isPortrait
    ? Math.round(h * 0.225)
    : isSquare
      ? Math.round(h * 0.12)
      : Math.round(92 * resScale);
  const topSafePx = isPortrait
    ? Math.round(h * 0.115)
    : isSquare
      ? Math.round(h * 0.08)
      : Math.round(68 * resScale);
  const sideMarginPx = Math.round((isPortrait ? 72 : 96) * resScale);

  return {
    orientation,
    isPortrait,
    resScale,
    topSafePx,
    subtitleBottomPx,
    sideMarginPx,
    maxTextWidthPct: isPortrait ? 86 : 74,
    subtitleMaxWidthPct: isPortrait ? 84 : 76,
  };
}

export type DirtyTimelineChange =
  | {
      kind: 'subtitle';
      cues: readonly Pick<TimelineSubtitleCue, 'startSec' | 'endSec'>[];
      padSec?: number;
    }
  | {
      kind: 'transition';
      cutSec: number;
      outDur?: number;
      inDur?: number;
    }
  | {
      kind: 'scene';
      sceneIds: readonly string[];
      includeTransitionNeighbors?: boolean;
      overlapPadSec?: number;
    }
  | {
      kind: 'shared-token';
      tokenId: string;
      referencedSceneIds: readonly string[];
      includeTransitionNeighbors?: boolean;
      overlapPadSec?: number;
    }
  | {
      kind: 'global';
    };

export interface FrameRange {
  startFrame: number;
  endFrame: number;
}

export function mergeTimeRanges(ranges: readonly (readonly [number, number])[], mergeGapSec = 0.05): [number, number][] {
  if (ranges.length === 0) return [];
  const sorted = ranges
    .map(([s, e]) => [Math.max(0, Math.min(s, e)), Math.max(0, Math.max(s, e))] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const last = out[out.length - 1];
    if (cur[0] <= last[1] + mergeGapSec) {
      last[1] = Math.max(last[1], cur[1]);
    } else {
      out.push(cur);
    }
  }
  return out;
}

/**
 * 局部改稿脏区间计算器：
 * - 'subtitle'：仅覆盖改动的字幕起止时间窗；
 * - 'transition'：精确覆盖切点前后 [cutSec - outDur, cutSec + inDur] 双镜重叠区；
 * - 'scene' / 'shared-token'：只重算指定镜头（或引用了某全局字体/配色的镜头集合）及其可选相邻转场重叠缘。
 */
export function computeAffectedTimeRanges<T extends TimelineScene>(
  change: DirtyTimelineChange,
  scenes: readonly T[],
  options: { transitionPadSec?: number; totalDurationSec?: number } = {}
): [number, number][] {
  const defaultPad = options.transitionPadSec ?? 0.9;
  const maxTimelineEnd =
    options.totalDurationSec ??
    scenes.reduce((acc, s) => Math.max(acc, s.endSec), 0);

  if (change.kind === 'global') {
    return maxTimelineEnd > 0 ? [[0, maxTimelineEnd]] : [];
  }

  if (change.kind === 'subtitle') {
    const pad = change.padSec ?? 0.2;
    return mergeTimeRanges(
      change.cues.map((c) => [Math.max(0, c.startSec - pad), Math.max(c.startSec, c.endSec + pad)])
    );
  }

  if (change.kind === 'transition') {
    const outD = Math.max(0.15, change.outDur ?? defaultPad);
    const inD = Math.max(0.15, change.inDur ?? defaultPad);
    return mergeTimeRanges([[Math.max(0, change.cutSec - outD), change.cutSec + inD]]);
  }

  const targetIds = new Set(change.kind === 'scene' ? change.sceneIds : change.referencedSceneIds);
  const expand = change.includeTransitionNeighbors ?? true;
  const pad = change.overlapPadSec ?? defaultPad;
  const raw: [number, number][] = [];

  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    if (!targetIds.has(s.id)) continue;
    raw.push([
      Math.max(0, s.startSec - (expand ? pad : 0)),
      s.endSec + (expand ? pad : 0),
    ]);
  }
  return mergeTimeRanges(raw);
}

/** 将秒级脏区间转为 Remotion 闭区间帧号 [startFrame, endFrame] 供局部抽取静帧/快渲预览 */
export function timeRangesToFrameRanges(
  ranges: readonly (readonly [number, number])[],
  fps: number,
  totalFrames: number
): FrameRange[] {
  const maxIdx = Math.max(0, totalFrames - 1);
  const out: FrameRange[] = [];
  for (const [s, e] of ranges) {
    const startFrame = Math.max(0, Math.min(maxIdx, Math.floor(s * fps)));
    const endFrame = Math.max(startFrame, Math.min(maxIdx, Math.ceil(e * fps)));
    out.push({ startFrame, endFrame });
  }
  return out;
}

export interface ShotSheetSceneInput extends TimelineScene {
  title?: string;
  variant?: string;
  cameraHint?: string;
  notes?: string;
}

export interface ShotSheetExportOptions {
  compId?: string;
  width?: number;
  height?: number;
  showCredit?: boolean;
  creditDurationSec?: number;
  contentDurationSec?: number;
}

/** 帧采样边界对齐：优先保留浮点噪声内的整数边界，否则向上取第一帧 */
export function firstFrameAtOrAfter(sec: number, fps: number): number {
  const frame = sec * fps;
  const nearest = Math.round(frame);
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(frame)) * 2;
  return Math.abs(frame - nearest) <= tolerance ? nearest : Math.ceil(frame);
}

/** 导出结构化 JSON 镜头时间码表（Shot Sheet），严格按 showCredit 与连续帧游标计算真实总时长与总帧数 */
export function exportShotSheetJson(
  scenes: readonly ShotSheetSceneInput[],
  fps = 30,
  options: ShotSheetExportOptions = {}
): string {
  assertSceneIds(scenes);
  const safeFps = fps > 0 ? fps : 30;
  const baseContentSec =
    options.contentDurationSec ?? scenes.reduce((acc, s) => Math.max(acc, s.endSec), 0);
  const showCredit = Boolean(options.showCredit);
  const effectiveCreditSec = showCredit ? Math.max(0, options.creditDurationSec ?? 0) : 0;
  const totalDurationSec = Number((baseContentSec + effectiveCreditSec).toFixed(3));
  const totalFrames = Math.round(totalDurationSec * safeFps);
  let cursorFrame = scenes.length > 0 ? Math.max(0, firstFrameAtOrAfter(scenes[0].startSec, safeFps)) : 0;
  const rows = scenes.map((s, idx) => {
    const durationSec = Number(Math.max(0, s.endSec - s.startSec).toFixed(3));
    const startFrame = Math.min(totalFrames, Math.max(cursorFrame, Math.max(0, firstFrameAtOrAfter(s.startSec, safeFps))));
    const isFinalOverall = idx === scenes.length - 1 && effectiveCreditSec <= 0 && Math.abs(s.endSec - totalDurationSec) < 1e-4;
    const rawEnd = isFinalOverall ? totalFrames : firstFrameAtOrAfter(s.endSec, safeFps);
    const endFrame = Math.max(startFrame, Math.min(totalFrames, rawEnd));
    cursorFrame = endFrame;
    return {
      index: idx + 1,
      id: s.id,
      title: s.title ?? s.id,
      startSec: Number(s.startSec.toFixed(3)),
      endSec: Number(s.endSec.toFixed(3)),
      durationSec,
      startFrame,
      endFrame,
      variant: s.variant ?? '',
      cameraHint: s.cameraHint ?? '',
      notes: s.notes ?? '',
    };
  });
  return (
    JSON.stringify(
      {
        compId: options.compId ?? 'MainComposition',
        fps: safeFps,
        width: options.width,
        height: options.height,
        showCredit,
        contentDurationSec: Number(baseContentSec.toFixed(3)),
        effectiveCreditDurationSec: Number(effectiveCreditSec.toFixed(3)),
        totalDurationSec,
        totalFrames,
        sceneCount: rows.length,
        scenes: rows,
      },
      null,
      2
    ) + '\n'
  );
}

function csvCell(val: string | number): string {
  const s = String(val);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 导出表格软件可直接打开校对的 CSV 镜头时间码表（启用独立尾屏时自动追加 credit 行） */
export function exportShotSheetCsv(
  scenes: readonly ShotSheetSceneInput[],
  fps = 30,
  options: ShotSheetExportOptions = {}
): string {
  assertSceneIds(scenes);
  const safeFps = fps > 0 ? fps : 30;
  const header = ['index', 'id', 'title', 'startSec', 'endSec', 'durationSec', 'startFrame', 'endFrame', 'variant', 'cameraHint', 'notes'].join(',');
  const effectiveScenes = [...scenes];
  const baseContentSec =
    options.contentDurationSec ?? scenes.reduce((acc, s) => Math.max(acc, s.endSec), 0);
  const effectiveCreditSec = options.showCredit ? Math.max(0, options.creditDurationSec ?? 0) : 0;
  if (effectiveCreditSec > 0) {
    effectiveScenes.push({
      id: 'credit',
      title: '独立署名尾屏',
      startSec: baseContentSec,
      endSec: baseContentSec + effectiveCreditSec,
    });
  }
  const totalDurationSec = Number((baseContentSec + effectiveCreditSec).toFixed(3));
  const totalFrames = Math.round(totalDurationSec * safeFps);
  let cursorFrame = effectiveScenes.length > 0 ? Math.max(0, firstFrameAtOrAfter(effectiveScenes[0].startSec, safeFps)) : 0;
  const rows = effectiveScenes.map((s, idx) => {
    const durationSec = Number(Math.max(0, s.endSec - s.startSec).toFixed(3));
    const startFrame = Math.min(totalFrames, Math.max(cursorFrame, Math.max(0, firstFrameAtOrAfter(s.startSec, safeFps))));
    const isFinalOverall = idx === effectiveScenes.length - 1 && Math.abs(s.endSec - totalDurationSec) < 1e-4;
    const rawEnd = isFinalOverall ? totalFrames : firstFrameAtOrAfter(s.endSec, safeFps);
    const endFrame = Math.max(startFrame, Math.min(totalFrames, rawEnd));
    cursorFrame = endFrame;
    return [
      idx + 1,
      s.id,
      s.title ?? s.id,
      s.startSec.toFixed(3),
      s.endSec.toFixed(3),
      durationSec.toFixed(3),
      startFrame,
      endFrame,
      s.variant ?? '',
      s.cameraHint ?? '',
      s.notes ?? '',
    ]
      .map(csvCell)
      .join(',');
  });
  return [header, ...rows].join('\n') + '\n';
}

export type ControlledComparisonAxis =
  | 'fontPreset'
  | 'fidelity'
  | 'variant'
  | 'accentColor'
  | 'paceMultiplier'
  | 'cameraPace'
  | 'elementPace'
  | 'durationScale';

export interface ControlledComparisonCandidate<TProps extends Record<string, unknown>> {
  id: string;
  label: string;
  axis: ControlledComparisonAxis;
  value: string | number;
  sceneId?: string;
  inputProps: TProps;
}

/**
 * 受控单变量样片生成器：锁定除目标轴之外的全部画面/机位/字幕/配色参数，支持比较后一键固化到单镜覆写。
 */
export function buildControlledComparisonProps<TProps extends Record<string, unknown>>(
  baseProps: TProps,
  axis: ControlledComparisonAxis,
  values: readonly (string | number)[],
  options: { sceneId?: string } = {}
): ControlledComparisonCandidate<TProps>[] {
  const { sceneId } = options;
  return values.map((val, idx) => {
    const cloned = JSON.parse(JSON.stringify(baseProps)) as Record<string, unknown>;
    if (sceneId) {
      if (axis === 'variant') {
        const sv = { ...((cloned.sceneVariants as Record<string, unknown>) ?? {}) };
        sv[sceneId] = val;
        cloned.sceneVariants = sv;
      } else {
        const so = { ...((cloned.sceneOverrides as Record<string, Record<string, unknown>>) ?? {}) };
        so[sceneId] = { ...(so[sceneId] ?? {}), [axis]: val };
        cloned.sceneOverrides = so;
      }
    } else if (axis === 'fontPreset' || axis === 'fidelity' || axis === 'variant') {
      cloned[axis] = val;
    } else {
      const so = { ...((cloned.sceneOverrides as Record<string, Record<string, unknown>>) ?? {}) };
      so.__global = { ...(so.__global ?? {}), [axis]: val };
      cloned.sceneOverrides = so;
    }
    return {
      id: `${axis}_${idx + 1}_${String(val).replace(/[^A-Za-z0-9_-]+/g, '')}`,
      label: `${axis}=${String(val)}${sceneId ? `@${sceneId}` : ''}`,
      axis,
      value: val,
      sceneId,
      inputProps: cloned as TProps,
    };
  });
}

/** 将受控对比中选中的单一候选轴直接保存为指定镜头的 sceneOverrides 覆写 */
export function promoteCandidateToSceneOverride<
  TOverride extends Record<string, Record<string, unknown>>,
  TProps extends Record<string, unknown>,
>(
  existingOverrides: TOverride | undefined,
  sceneId: string,
  candidate: ControlledComparisonCandidate<TProps>
): TOverride {
  const next = { ...((existingOverrides ?? {}) as Record<string, Record<string, unknown>>) };
  next[sceneId] = { ...(next[sceneId] ?? {}), [candidate.axis]: candidate.value };
  return next as TOverride;
}

/**
 * 解析口语化/审片角标时间码（支持 14、"14.5s"、"00:14"、"01:05.4"、"00:01:05,400"），不合法返回 null
 */
export function parseTimecodeToSec(input: string | number): number | null {
  if (typeof input === 'number') {
    return Number.isFinite(input) && input >= 0 ? input : null;
  }
  const raw = String(input ?? '').trim().replace(/s$/i, '');
  if (!raw || raw.startsWith('-')) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const val = Number(raw);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  const parts = raw.replace(',', '.').split(':');
  if (parts.length === 2) {
    if (!/^\d+$/.test(parts[0]) || !/^\d+(?:\.\d+)?$/.test(parts[1])) return null;
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (!Number.isFinite(m) || !Number.isFinite(s) || m < 0 || s < 0 || s >= 60) return null;
    return m * 60 + s;
  }
  if (parts.length === 3) {
    if (!/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1]) || !/^\d+(?:\.\d+)?$/.test(parts[2])) return null;
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s) || h < 0 || m < 0 || m >= 60 || s < 0 || s >= 60) {
      return null;
    }
    return h * 3600 + m * 60 + s;
  }
  return null;
}

/** 格式化为审片 HUD 角落易读时间码（MM:SS.d，如 00:14.0） */
export function formatReviewTimecode(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const totalTenths = Math.round(safe * 10);
  const tenths = totalTenths % 10;
  const totalSec = Math.floor(totalTenths / 10);
  const ss = totalSec % 60;
  const mm = Math.floor(totalSec / 60);
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${tenths}`;
}

export interface FeedbackTargetLocation {
  sec: number;
  timecode: string;
  sceneId: string | null;
  sceneIndex: number;
  localSec: number;
  previewRangeSec: [number, number];
}

export interface LocateFeedbackOptions {
  padSec?: number;
  showCredit?: boolean;
  creditDurationSec?: number;
  contentDurationSec?: number;
}

/** 将观众或创作者的时间码意见（如 "00:14"）精准定位到镜头 ID（含独立尾屏 credit）、幕内相对时间与局部预览区间；超出真实有效时长返回 null */
export function locateFeedbackTimecode<T extends TimelineScene>(
  input: string | number,
  scenes: readonly T[],
  padOrOptions: number | LocateFeedbackOptions = 1.5
): FeedbackTargetLocation | null {
  const sec = parseTimecodeToSec(input);
  if (sec === null) return null;
  const opts: LocateFeedbackOptions = typeof padOrOptions === 'number' ? { padSec: padOrOptions } : padOrOptions;
  const pad = Math.max(0.3, opts.padSec ?? 1.5);
  const contentEnd = opts.contentDurationSec ?? scenes.reduce((acc, s) => Math.max(acc, s.endSec), 0);
  const creditDur = opts.showCredit ? Math.max(0, opts.creditDurationSec ?? 0) : 0;
  const maxTimelineSec = contentEnd + creditDur;
  if (maxTimelineSec > 0 && sec > maxTimelineSec + 1e-3) {
    return null;
  }
  const clamped = maxTimelineSec > 0 ? Math.min(maxTimelineSec, sec) : sec;

  let sceneIndex = -1;
  let sceneId: string | null = null;
  let localSec = clamped;
  if (creditDur > 0 && clamped >= contentEnd - 1e-4 && clamped <= maxTimelineSec + 1e-3) {
    sceneIndex = scenes.length;
    sceneId = 'credit';
    localSec = Math.max(0, clamped - contentEnd);
  } else {
    for (let i = 0; i < scenes.length; i++) {
      const s = scenes[i];
      const atContentTail = creditDur <= 0 && i === scenes.length - 1 && clamped <= contentEnd + 1e-4 && clamped <= s.endSec + 1e-4;
      if (clamped >= s.startSec - 1e-4 && (clamped < s.endSec - 1e-4 || atContentTail)) {
        sceneIndex = i;
        sceneId = s.id;
        localSec = Math.max(0, clamped - s.startSec);
        break;
      }
    }
  }

  return {
    sec: Number(clamped.toFixed(3)),
    timecode: formatReviewTimecode(clamped),
    sceneId,
    sceneIndex,
    localSec: Number(localSec.toFixed(3)),
    previewRangeSec: [
      Number(Math.max(0, clamped - pad).toFixed(3)),
      Number(Math.min(maxTimelineSec > 0 ? maxTimelineSec : clamped + pad, clamped + pad).toFixed(3)),
    ],
  };
}

export interface ParsedChoiceShorthand {
  variant?: string;
  fidelity?: 'abstract' | 'balanced' | 'sculptural' | 'photoreal';
  fontPreset?: string;
  creditText?: string;
  previewQuality?: 'final' | 'preview';
  showCredit?: boolean;
  subtitleBottomPx?: number;
  sceneVariants: Record<string, string>;
  sceneOverrides: Record<string, Record<string, unknown>>;
  errors: string[];
}

const VALID_CHOICE_VARIANTS = new Set(['A', 'B', 'C', 'D', 'E', 'F']);
const VALID_CHOICE_FIDELITY = new Set(['abstract', 'balanced', 'sculptural', 'photoreal']);
const VALID_CHOICE_FONT_PRESETS = new Set([
  'epic-serif',
  'brush-monument',
  'calligraphy-kaiti',
  'flowing-xingkai',
  'wild-cursive',
  'editorial-light-serif',
  'creative-poster',
  'modern-geometric-sans',
]);
const VALID_CHOICE_PREVIEW_QUALITY = new Set(['final', 'preview']);
const VALID_CHOICE_SCENE_OVERRIDE_KEYS = new Set([
  'transition', 'light', 'transitionFrames', 'strength',
  'variant',
  'fidelity',
  'fontPreset',
  'accentColor',
  'secondaryColor',
  'subtitleBottomPx',
  'paceMultiplier',
  'cameraPace',
  'elementPace',
  'durationScale',
]);
const VALID_CHOICE_JSON_KEYS = new Set([
  'variant',
  'fidelity',
  'fontPreset',
  'creditText',
  'previewQuality',
  'showCredit',
  'subtitleBottomPx',
  'sceneVariants',
  'sceneOverrides',
]);

function splitChoiceTokens(raw: string): { tokens: string[]; error: string | null } {
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === '\\' && i + 1 < raw.length) {
        cur += ch + raw[i + 1];
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ',' || ch === ';') {
      if (cur.trim()) tokens.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (quote) return { tokens: [], error: 'Unclosed quote in choice specification' };
  if (cur.trim()) tokens.push(cur.trim());
  return { tokens, error: null };
}

function unquoteChoiceVal(val: string): string {
  const trimmed = val.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    const q = trimmed[0];
    return trimmed
      .slice(1, -1)
      .replace(new RegExp(`\\\\${q}`, 'g'), q)
      .replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function validateAndSetSceneOverrideProp(
  target: Record<string, unknown>,
  sid: string,
  prop: string,
  rawVal: unknown,
  errors: string[]
): void {
  if (!VALID_CHOICE_SCENE_OVERRIDE_KEYS.has(prop)) {
    errors.push(`Unknown scene override property '${sid}.${prop}'`);
    return;
  }
  const strVal = typeof rawVal === 'string' ? unquoteChoiceVal(rawVal) : String(rawVal ?? '').trim();
  if (prop === 'transition' || prop === 'light') {
    const values = prop === 'transition' ? ["none", "ink-dip", "rack-push", "rack-pull", "wipe-left", "wipe-right", "wipe-up", "iris-warm", "reverse-iris", "horizon-split", "shutter-cut", "whip-push", "whip-dive", "river-pan", "sun-bloom", "ribbon-sweep"] : ["none", "obsidian", "gold-wipe-l", "gold-wipe-r", "warm-bloom", "cloud-dive", "dawn-part", "stardust-veil", "ribbon-stream", "ink-scroll", "stardust-to-torch", "hearth-ignite", "searchlight-slash", "contour-dive", "cliff-mist-lift", "dawn-slit", "golden-converge", "silk-sweep", "radar-scan"];
    if (typeof rawVal !== 'string' || !values.includes(strVal)) errors.push('Invalid '+sid+'.'+prop);
    else target[prop] = strVal;
    return;
  }
  if (prop === 'transitionFrames' || prop === 'strength') {
    const value = typeof rawVal === 'number' ? rawVal : typeof rawVal === 'string' && strVal ? Number(strVal) : NaN;
    if (!Number.isFinite(value) || value < 0 || (prop === 'strength' ? value > 1 : !Number.isSafeInteger(value) || value > 480)) {
      errors.push('Invalid '+sid+'.'+prop);
    } else target[prop] = value;
    return;
  }
  if (prop === 'variant') {
    if (typeof rawVal !== 'string') {
      errors.push(`Invalid variant '${String(rawVal)}' for '${sid}.variant' (expected string)`);
      return;
    }
    const uv = strVal.toUpperCase();
    if (!VALID_CHOICE_VARIANTS.has(uv)) {
      errors.push(`Invalid variant '${String(rawVal)}' for '${sid}.variant'`);
      return;
    }
    target.variant = uv;
    return;
  }
  if (prop === 'fidelity') {
    if (typeof rawVal !== 'string' || !VALID_CHOICE_FIDELITY.has(strVal)) {
      errors.push(`Invalid fidelity '${String(rawVal)}' for '${sid}.fidelity'`);
      return;
    }
    target.fidelity = strVal;
    return;
  }
  if (prop === 'fontPreset') {
    if (typeof rawVal !== 'string' || !VALID_CHOICE_FONT_PRESETS.has(strVal)) {
      errors.push(`Invalid fontPreset '${String(rawVal)}' for '${sid}.fontPreset'`);
      return;
    }
    target.fontPreset = strVal;
    return;
  }
  if (prop === 'accentColor' || prop === 'secondaryColor') {
    if (typeof rawVal !== 'string' || !strVal) {
      errors.push(`Invalid color '${String(rawVal)}' for '${sid}.${prop}' (expected non-empty string)`);
      return;
    }
    target[prop] = strVal;
    return;
  }
  if (typeof rawVal !== 'number' && (typeof rawVal !== 'string' || strVal.length === 0)) {
    errors.push(`Empty numeric value for '${sid}.${prop}'`);
    return;
  }
  const n = typeof rawVal === 'number' ? rawVal : Number(strVal);
  if (prop === 'subtitleBottomPx') {
    if (!Number.isFinite(n) || n < 0) {
      errors.push(`Invalid subtitleBottomPx '${String(rawVal)}' for '${sid}.subtitleBottomPx'`);
      return;
    }
    target.subtitleBottomPx = n;
    return;
  }
  if (!Number.isFinite(n) || n <= 0) {
    errors.push(`Invalid positive numeric value '${String(rawVal)}' for '${sid}.${prop}'`);
    return;
  }
  target[prop] = n;
}

/**
 * 同步支持聊天文字速记（如 "B+C"、"act-1=B,fontPreset=brush-monument,fidelity=sculptural,credit=on,creditText=\"制作：团队\",sub=132" 或 JSON），
 * 进行严格枚举与字段校验后沉淀为统一的逐镜选片参数；未知或非法字段会在 errors 中拒绝而非静默丢弃。
 */
export function parseChoiceShorthand(
  input: string,
  sceneIds: readonly string[],
  options: { strict?: boolean } = {}
): ParsedChoiceShorthand {
  const raw = String(input ?? '').trim();
  const out: ParsedChoiceShorthand = { sceneVariants: {}, sceneOverrides: {}, errors: [] };
  const finish = () => {
    if (options.strict && out.errors.length > 0) {
      throw new Error(out.errors.join('; '));
    }
    return out;
  };
  if (!raw) {
    out.errors.push('Empty choice input');
    return finish();
  }

  const knownScenes = new Set(sceneIds);
  if (raw.startsWith('{')) {
    let parsedObj: unknown;
    try {
      parsedObj = JSON.parse(raw);
    } catch (err) {
      out.errors.push(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
      return finish();
    }
    if (!parsedObj || typeof parsedObj !== 'object' || Array.isArray(parsedObj)) {
      out.errors.push('JSON choice payload must be a plain object');
      return finish();
    }
    const obj = parsedObj as Record<string, unknown>;
    for (const k of Object.keys(obj)) {
      if (!VALID_CHOICE_JSON_KEYS.has(k)) {
        out.errors.push(`Unknown choice key '${k}'`);
      }
    }
    if (obj.variant !== undefined) {
      const uv = typeof obj.variant === 'string' ? obj.variant.trim().toUpperCase() : '';
      if (!VALID_CHOICE_VARIANTS.has(uv)) out.errors.push(`Invalid variant '${String(obj.variant)}'`);
      else out.variant = uv;
    }
    if (obj.fidelity !== undefined) {
      const fid = typeof obj.fidelity === 'string' ? obj.fidelity.trim() : '';
      if (!VALID_CHOICE_FIDELITY.has(fid)) out.errors.push(`Invalid fidelity '${String(obj.fidelity)}'`);
      else out.fidelity = fid as ParsedChoiceShorthand['fidelity'];
    }
    if (obj.fontPreset !== undefined) {
      const fp = typeof obj.fontPreset === 'string' ? obj.fontPreset.trim() : '';
      if (!VALID_CHOICE_FONT_PRESETS.has(fp)) out.errors.push(`Invalid fontPreset '${String(obj.fontPreset)}'`);
      else out.fontPreset = fp;
    }
    if (obj.creditText !== undefined) {
      if (typeof obj.creditText !== 'string' || obj.creditText.trim().length === 0) {
        out.errors.push('Invalid empty or non-string creditText');
      } else {
        out.creditText = obj.creditText;
      }
    }
    if (obj.previewQuality !== undefined) {
      const pq = typeof obj.previewQuality === 'string' ? obj.previewQuality.trim() : '';
      if (!VALID_CHOICE_PREVIEW_QUALITY.has(pq)) out.errors.push(`Invalid previewQuality '${String(obj.previewQuality)}'`);
      else out.previewQuality = pq as ParsedChoiceShorthand['previewQuality'];
    }
    if (obj.showCredit !== undefined) {
      if (typeof obj.showCredit !== 'boolean') out.errors.push(`Invalid boolean showCredit '${String(obj.showCredit)}'`);
      else out.showCredit = obj.showCredit;
    }
    if (obj.subtitleBottomPx !== undefined) {
      if (typeof obj.subtitleBottomPx !== 'number' || !Number.isFinite(obj.subtitleBottomPx) || obj.subtitleBottomPx < 0) {
        out.errors.push(`Invalid subtitleBottomPx '${String(obj.subtitleBottomPx)}'`);
      } else {
        out.subtitleBottomPx = obj.subtitleBottomPx;
      }
    }
    if (obj.sceneVariants !== undefined) {
      if (!obj.sceneVariants || typeof obj.sceneVariants !== 'object' || Array.isArray(obj.sceneVariants)) {
        out.errors.push('sceneVariants must be an object');
      } else {
        for (const [k, v] of Object.entries(obj.sceneVariants as Record<string, unknown>)) {
          if (knownScenes.size > 0 && !knownScenes.has(k)) {
            out.errors.push(`Unknown scene '${k}' in sceneVariants`);
            continue;
          }
          const uv = typeof v === 'string' ? v.trim().toUpperCase() : '';
          if (!VALID_CHOICE_VARIANTS.has(uv)) {
            out.errors.push(`Invalid variant '${String(v)}' for scene '${k}'`);
            continue;
          }
          out.sceneVariants[k] = uv;
        }
      }
    }
    if (obj.sceneOverrides !== undefined) {
      if (!obj.sceneOverrides || typeof obj.sceneOverrides !== 'object' || Array.isArray(obj.sceneOverrides)) {
        out.errors.push('sceneOverrides must be an object');
      } else {
        for (const [sid, patch] of Object.entries(obj.sceneOverrides as Record<string, unknown>)) {
          if (knownScenes.size > 0 && sid !== '__global' && !knownScenes.has(sid)) {
            out.errors.push(`Unknown scene '${sid}' in sceneOverrides`);
            continue;
          }
          if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
            out.errors.push(`sceneOverrides['${sid}'] must be an object`);
            continue;
          }
          const cleanPatch: Record<string, unknown> = {};
          for (const [prop, pVal] of Object.entries(patch as Record<string, unknown>)) {
            validateAndSetSceneOverrideProp(cleanPatch, sid, prop, pVal, out.errors);
          }
          if (Object.keys(cleanPatch).length > 0) {
            out.sceneOverrides[sid] = cleanPatch;
          }
        }
      }
    }
    return finish();
  }

  if (!raw.includes('=') && /^[A-Fa-f](?:\s*[+,/]\s*[A-Fa-f])*$/.test(raw)) {
    const letters = raw.split(/[+,/]/).map((s) => s.trim().toUpperCase()).filter(Boolean);
    if (letters.length === 1) {
      out.variant = letters[0];
    } else if (knownScenes.size > 0 && letters.length > sceneIds.length) {
      out.errors.push(`Too many scene variants (${letters.length} > ${sceneIds.length} scenes)`);
    } else {
      letters.forEach((v, idx) => {
        const sid = sceneIds[idx];
        if (sid) out.sceneVariants[sid] = v;
      });
    }
    return finish();
  }

  const splitRes = splitChoiceTokens(raw);
  if (splitRes.error) {
    out.errors.push(splitRes.error);
    return finish();
  }
  for (const kv of splitRes.tokens) {
    if (!kv.includes('=')) {
      out.errors.push(`Unrecognized choice token '${kv}' (expected key=value)`);
      continue;
    }
    const eqIdx = kv.indexOf('=');
    const key = kv.slice(0, eqIdx).trim();
    const rawVal = kv.slice(eqIdx + 1).trim();
    const val = unquoteChoiceVal(rawVal);

    if (key === 'variant') {
      const uv = val.toUpperCase();
      if (!VALID_CHOICE_VARIANTS.has(uv)) out.errors.push(`Invalid variant '${val}'`);
      else out.variant = uv;
    } else if (key === 'fidelity') {
      if (!VALID_CHOICE_FIDELITY.has(val)) out.errors.push(`Invalid fidelity '${val}'`);
      else out.fidelity = val as ParsedChoiceShorthand['fidelity'];
    } else if (key === 'fontPreset' || key === 'font') {
      if (!VALID_CHOICE_FONT_PRESETS.has(val)) out.errors.push(`Invalid fontPreset '${val}'`);
      else out.fontPreset = val;
    } else if (key === 'creditText' || key === 'credit-text') {
      if (!val) out.errors.push('creditText cannot be empty');
      else out.creditText = val;
    } else if (key === 'previewQuality' || key === 'quality') {
      if (!VALID_CHOICE_PREVIEW_QUALITY.has(val)) out.errors.push(`Invalid previewQuality '${val}'`);
      else out.previewQuality = val as ParsedChoiceShorthand['previewQuality'];
    } else if (key === 'credit' || key === 'showCredit') {
      if (/^(true|1|on|yes)$/i.test(val)) out.showCredit = true;
      else if (/^(false|0|off|no)$/i.test(val)) out.showCredit = false;
      else out.errors.push(`Invalid showCredit boolean '${val}'`);
    } else if (key === 'sub' || key === 'subtitleBottomPx') {
      const n = val.length > 0 ? Number(val) : NaN;
      if (!Number.isFinite(n) || n < 0) out.errors.push(`Invalid subtitleBottomPx '${val}'`);
      else out.subtitleBottomPx = n;
    } else if (key.includes('.')) {
      const dot = key.indexOf('.');
      const sid = key.slice(0, dot).trim();
      const prop = key.slice(dot + 1).trim();
      if (!sid || !prop) {
        out.errors.push(`Malformed scene override key '${key}'`);
        continue;
      }
      if (knownScenes.size > 0 && sid !== '__global' && !knownScenes.has(sid)) {
        out.errors.push(`Unknown scene '${sid}' in '${key}'`);
        continue;
      }
      const stagedPatch: Record<string, unknown> = {};
      validateAndSetSceneOverrideProp(stagedPatch, sid, prop, rawVal, out.errors);
      if (Object.keys(stagedPatch).length > 0) {
        out.sceneOverrides[sid] = { ...(out.sceneOverrides[sid] ?? {}), ...stagedPatch };
      }
    } else if (knownScenes.size > 0 ? knownScenes.has(key) : /^[A-Za-z0-9_-]+$/.test(key)) {
      const uv = val.toUpperCase();
      if (!VALID_CHOICE_VARIANTS.has(uv)) out.errors.push(`Invalid variant '${val}' for scene '${key}'`);
      else out.sceneVariants[key] = uv;
    } else {
      out.errors.push(`Unknown choice option '${key}'`);
    }
  }
  return finish();
}

/** 确定性 RFC-4180 CSV 解析器（兼容 UTF-8 BOM、引号内逗号、换行与 "" 转义） */
export function parseCsvDataset(csvText: string): Record<string, string>[] {
  const clean = csvText.replace(/^\uFEFF/, '');
  const table: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let closed = false;
  const invalid = (why: string): never => {
    throw new Error('CSV 第 '+(table.length+1)+' 条记录，第 '+(row.length+1)+' 列'+why);
  };
  const finishRow = () => {
    row.push(cell);
    if (row.some((c) => c.trim().length > 0) || row.length > 1 || closed) {
      if (table.length && row.length !== table[0].length) {
        throw new Error('CSV 第 '+(table.length+1)+' 条记录有 '+row.length+' 列，表头为 '+table[0].length+' 列。含逗号的数字或文字请加双引号');
      }
      table.push(row);
    }
    row = [];
    cell = '';
    closed = false;
  };

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
          closed = true;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      if (closed || cell.trim()) invalid('存在未转义的双引号');
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
      closed = false;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      finishRow();
    } else {
      if (closed && ch.trim()) invalid('在闭合引号后有多余字符');
      cell += ch;
    }
  }
  if (inQuotes) invalid('双引号未闭合');
  if (cell.length > 0 || row.length > 0 || closed) finishRow();
  if (!table.length) return [];
  const headers = table[0].map((h) => h.trim());
  const seen = new Set<string>();
  headers.forEach((name, i) => {
    if (!name || seen.has(name) || name === '__proto__') throw new Error('CSV 表头第 '+(i+1)+' 列为空、重复或保留字段');
    seen.add(name);
  });
  const out: Record<string, string>[] = [];
  for (let r = 1; r < table.length; r++) {
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = (table[r][c] ?? '').trim();
    }
    out.push(obj);
  }
  return out;
}

export interface DataSeriesValidationSpec {
  valueField: string;
  timeField?: string;
  labelField?: string;
  unit?: string;
  expectedMin?: number;
  expectedMax?: number;
  requireMonotonicTime?: boolean;
}

export interface ValidatedDataPoint {
  index: number;
  timeLabel: string;
  label: string;
  value: number;
  unit: string;
}

export interface DataSeriesValidationReport {
  ok: boolean;
  errors: string[];
  points: ValidatedDataPoint[];
  min: number;
  max: number;
}

/** 解析含可选标准英式千分位（如 "1,000" / "12,345.67 万元"）的数字与单位；拒收歧义逗号分组与非法数字尾串 */
function parseNumericWithUnit(rawVal: string): { value: number; unit: string; error?: string } {
  const s = rawVal.trim();
  if (!s) return { value: NaN, unit: '', error: 'empty numeric string' };

  // 先匹配标准英式千分位格式（如 1,000 / -12,345.67），避免被拆成 "1" + ",000"
  const groupedMatch = s.match(/^([-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?)(\s*)(.*)$/);
  if (groupedMatch) {
    const numStr = groupedMatch[1];
    const ws = groupedMatch[2] ?? '';
    const tail = (groupedMatch[3] ?? '').trim();
    if (tail && (/^[,.\d+-]/.test(tail) || (!ws && /^[eE][-+]?\d/.test(tail)))) {
      return { value: NaN, unit: '', error: `ambiguous/invalid numeric grouping or trailing token in '${rawVal}'` };
    }
    const n = Number(numStr.replace(/,/g, ''));
    if (!Number.isFinite(n)) return { value: NaN, unit: '', error: `non-finite numeric '${rawVal}'` };
    return { value: n, unit: tail };
  }

  // 若含逗号但未匹配标准千分位分组（如 "1,25" / "1,00" / "1,0000" / "1,000e2"），直接拒收防失真
  const normalMatch = s.match(/^([-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?)(?:\s*(.*))?$/);
  if (normalMatch) {
    const numStr = normalMatch[1];
    const tail = (normalMatch[2] ?? '').trim();
    if (tail && /^[,.\d+-]/.test(tail)) {
      return { value: NaN, unit: '', error: `ambiguous/invalid numeric grouping or trailing token in '${rawVal}'` };
    }
    const n = Number(numStr);
    if (!Number.isFinite(n)) return { value: NaN, unit: '', error: `non-finite numeric '${rawVal}'` };
    return { value: n, unit: tail };
  }
  return { value: NaN, unit: '', error: `invalid numeric '${rawVal}'` };
}

/** 校验真实表格/JSON 序列的单位一致性、有限数值范围与单调时间递增，供图表、计数器与沙盘共源消费 */
export function validateDataSeries(
  rows: readonly Record<string, unknown>[],
  spec: DataSeriesValidationSpec
): DataSeriesValidationReport {
  const errors: string[] = [];
  const points: ValidatedDataPoint[] = [];
  let expectedUnit = (spec.unit ?? '').trim();
  let prevTimeSortVal = Number.NEGATIVE_INFINITY;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  rows.forEach((row, idx) => {
    const rawVal = row[spec.valueField];
    let numVal = typeof rawVal === 'number' ? rawVal : NaN;
    let parsedUnit = '';
    if (typeof rawVal === 'string') {
      const parsed = parseNumericWithUnit(rawVal);
      if (parsed.error) {
        errors.push(`Row #${idx + 1}: ${parsed.error} for '${spec.valueField}'`);
        return;
      }
      numVal = parsed.value;
      parsedUnit = parsed.unit;
    }
    if (!Number.isFinite(numVal)) {
      errors.push(`Row #${idx + 1}: invalid numeric '${spec.valueField}' = '${String(rawVal ?? '')}'`);
      return;
    }
    if (parsedUnit) {
      if (!expectedUnit) expectedUnit = parsedUnit;
      else if (parsedUnit.toLowerCase() !== expectedUnit.toLowerCase()) {
        errors.push(`Row #${idx + 1}: unit mismatch '${parsedUnit}' != expected '${expectedUnit}'`);
        return;
      }
    }
    if (spec.expectedMin !== undefined && numVal < spec.expectedMin) {
      errors.push(`Row #${idx + 1}: value ${numVal} < min ${spec.expectedMin}`);
      return;
    }
    if (spec.expectedMax !== undefined && numVal > spec.expectedMax) {
      errors.push(`Row #${idx + 1}: value ${numVal} > max ${spec.expectedMax}`);
      return;
    }
    const timeLabel = spec.timeField ? String(row[spec.timeField] ?? '').trim() : String(idx + 1);
    if (spec.requireMonotonicTime && spec.timeField) {
      const ts = /^\d+(?:\.\d+)?$/.test(timeLabel) ? Number(timeLabel) : Date.parse(timeLabel);
      if (!Number.isFinite(ts)) {
        errors.push(`Row #${idx + 1}: unparseable time '${timeLabel}'`);
        return;
      }
      if (ts < prevTimeSortVal) {
        errors.push(`Row #${idx + 1}: non-monotonic time '${timeLabel}'`);
        return;
      }
      prevTimeSortVal = ts;
    }
    const label = spec.labelField ? String(row[spec.labelField] ?? '').trim() : timeLabel;
    min = Math.min(min, numVal);
    max = Math.max(max, numVal);
    points.push({ index: idx, timeLabel, label, value: numVal, unit: expectedUnit });
  });

  if (rows.length === 0) errors.push('Dataset is empty');
  return {
    ok: errors.length === 0 && points.length > 0,
    errors,
    points,
    min: Number.isFinite(min) ? min : 0,
    max: Number.isFinite(max) ? max : 0,
  };
}

export interface DataSandboxPeak {
  x: number;
  z: number;
  height: number;
  radiusX?: number;
  radiusZ?: number;
  crag?: number;
}

export interface DataSandboxRoute {
  from: readonly [number, number];
  control: readonly [number, number];
  to: readonly [number, number];
  progress: number;
}

export interface DataSandboxPin {
  x: number;
  z: number;
  label: string;
  sublabel?: string;
  appearSec?: number;
}

export const MAX_SANDBOX_PEAKS = 8;
export const MAX_SANDBOX_ROUTES = 16;

export interface GeoJsonSandboxResult {
  peaks: DataSandboxPeak[];
  routes: DataSandboxRoute[];
  pins: DataSandboxPin[];
  bbox: [number, number, number, number];
  simplifiedRouteCount?: number;
  droppedRouteCount?: number;
  warnings?: string[];
}

/** 将标准 GeoJSON (FeatureCollection/Point/MultiPoint/LineString/MultiLineString/Polygon/MultiPolygon/GeometryCollection) 经纬度等比映射为 3D 沙盘峰、路线与标牌（自动处理跨 ±180° 经线与真实数值高度归一化） */
export function parseGeoJsonToSandbox(
  geojson: string | Record<string, unknown>,
  options: {
    worldSpanX?: number;
    worldSpanZ?: number;
    valueProperty?: string;
    labelProperty?: string;
    maxRoutes?: number;
    maxPeaks?: number;
  } = {}
): GeoJsonSandboxResult {
  const {
    worldSpanX = 2.4,
    worldSpanZ = 1.6,
    valueProperty = 'value',
    labelProperty = 'name',
    maxRoutes = MAX_SANDBOX_ROUTES,
    maxPeaks = MAX_SANDBOX_PEAKS,
  } = options;
  const warnings: string[] = [];
  const requestedRoutes = Number.isFinite(maxRoutes) ? Math.floor(maxRoutes) : MAX_SANDBOX_ROUTES;
  const effectiveMaxRoutes = Math.max(1, Math.min(requestedRoutes, MAX_SANDBOX_ROUTES));
  if (requestedRoutes > MAX_SANDBOX_ROUTES) {
    warnings.push(`maxRoutes=${requestedRoutes} exceeds TerrainSandboxCanvas limit (${MAX_SANDBOX_ROUTES}); clamped to ${MAX_SANDBOX_ROUTES}.`);
  }
  const requestedPeaks = Number.isFinite(maxPeaks) ? Math.floor(maxPeaks) : MAX_SANDBOX_PEAKS;
  const effectiveMaxPeaks = Math.max(1, Math.min(requestedPeaks, MAX_SANDBOX_PEAKS));
  if (requestedPeaks > MAX_SANDBOX_PEAKS) {
    warnings.push(`maxPeaks=${requestedPeaks} exceeds TerrainSandboxCanvas limit (${MAX_SANDBOX_PEAKS}); clamped to ${MAX_SANDBOX_PEAKS}.`);
  }
  const doc = (typeof geojson === 'string' ? JSON.parse(geojson) : geojson) as Record<string, unknown>;
  const features: Record<string, unknown>[] =
    doc.type === 'FeatureCollection' && Array.isArray(doc.features)
      ? (doc.features as Record<string, unknown>[])
      : doc.type === 'Feature'
        ? [doc]
        : [{ type: 'Feature', properties: {}, geometry: doc }];

  const parseFinitePropNum = (v: unknown): number => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    if (typeof v === 'string') {
      const t = v.trim();
      if (!t) return NaN;
      const n = Number(t);
      return Number.isFinite(n) ? n : NaN;
    }
    return NaN;
  };
  const allCoords: [number, number][] = [];
  const rawValues: number[] = [];
  const collectCoords = (coords: unknown) => {
    if (!Array.isArray(coords)) return;
    if (
      coords.length >= 2 &&
      typeof coords[0] === 'number' &&
      typeof coords[1] === 'number' &&
      Number.isFinite(coords[0]) &&
      Number.isFinite(coords[1])
    ) {
      allCoords.push([coords[0], coords[1]]);
      return;
    }
    for (const item of coords) collectCoords(item);
  };
  const collectGeom = (geom: Record<string, unknown> | undefined, props: Record<string, unknown>) => {
    if (!geom || typeof geom !== 'object') return;
    if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
      for (const sub of geom.geometries) collectGeom(sub as Record<string, unknown> | undefined, props);
      return;
    }
    if (
      geom.type === 'Point' ||
      geom.type === 'MultiPoint' ||
      geom.type === 'LineString' ||
      geom.type === 'MultiLineString' ||
      geom.type === 'Polygon' ||
      geom.type === 'MultiPolygon'
    ) {
      collectCoords(geom.coordinates);
      const rawVal = parseFinitePropNum(props[valueProperty]);
      if (Number.isFinite(rawVal)) {
        rawValues.push(rawVal);
      }
    }
  };
  for (const f of features) {
    const props = (f.properties as Record<string, unknown> | undefined) ?? {};
    collectGeom(f.geometry as Record<string, unknown> | undefined, props);
  }
  if (allCoords.length === 0) {
    return { peaks: [], routes: [], pins: [], bbox: [0, 0, 0, 0] };
  }

  let minLonRaw = Number.POSITIVE_INFINITY;
  let maxLonRaw = Number.NEGATIVE_INFINITY;
  let wrapMinLon = Number.POSITIVE_INFINITY;
  let wrapMaxLon = Number.NEGATIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  for (const [lon, lat] of allCoords) {
    minLonRaw = Math.min(minLonRaw, lon);
    maxLonRaw = Math.max(maxLonRaw, lon);
    const wLon = lon < 0 ? lon + 360 : lon;
    wrapMinLon = Math.min(wrapMinLon, wLon);
    wrapMaxLon = Math.max(wrapMaxLon, wLon);
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
  }
  const rawLonSpan = maxLonRaw - minLonRaw;
  const wrapLonSpan = wrapMaxLon - wrapMinLon;
  const unwrapAntimeridian = rawLonSpan > 180 && wrapLonSpan < rawLonSpan;
  const projMinLon = unwrapAntimeridian ? wrapMinLon : minLonRaw;
  const projMaxLon = unwrapAntimeridian ? wrapMaxLon : maxLonRaw;
  const lonSpan = Math.max(1e-6, projMaxLon - projMinLon);
  const latSpan = Math.max(1e-6, maxLat - minLat);
  const uniformScale = Math.min(worldSpanX / lonSpan, worldSpanZ / latSpan);
  const midLon = (projMinLon + projMaxLon) * 0.5;
  const midLat = (minLat + maxLat) * 0.5;
  const toXZ = ([lon, lat]: readonly [number, number]): [number, number] => {
    const adjLon = unwrapAntimeridian && lon < 0 ? lon + 360 : lon;
    return [
      Number(((adjLon - midLon) * uniformScale).toFixed(4)),
      Number((-(lat - midLat) * uniformScale).toFixed(4)),
    ];
  };

  const needsValueNormalization = rawValues.some((v) => v < 0.2 || v > 1.2);
  let valMin = Number.POSITIVE_INFINITY;
  let valMax = Number.NEGATIVE_INFINITY;
  if (needsValueNormalization) {
    for (const v of rawValues) {
      valMin = Math.min(valMin, v);
      valMax = Math.max(valMax, v);
    }
  }
  const mapRawValueToHeight = (rawVal: number): number => {
    if (!Number.isFinite(rawVal)) return 0.58;
    if (!needsValueNormalization) return rawVal;
    const span = valMax - valMin;
    if (span <= 1e-9) return 0.72;
    return Number((0.25 + ((rawVal - valMin) / span) * 0.90).toFixed(4));
  };

  const peaks: DataSandboxPeak[] = [];
  const routes: DataSandboxRoute[] = [];
  const pins: DataSandboxPin[] = [];

  const addPoint = (coord: unknown, props: Record<string, unknown>) => {
    if (peaks.length >= effectiveMaxPeaks || !Array.isArray(coord) || coord.length < 2) return;
    if (
      typeof coord[0] !== 'number' ||
      typeof coord[1] !== 'number' ||
      !Number.isFinite(coord[0]) ||
      !Number.isFinite(coord[1])
    ) return;
    const rawVal = parseFinitePropNum(props[valueProperty]);
    const peakHeight = mapRawValueToHeight(rawVal);
    const label = String(props[labelProperty] ?? `Point ${pins.length + 1}`);
    const [x, z] = toXZ([coord[0], coord[1]]);
    peaks.push({ x, z, height: peakHeight, crag: 0.09 });
    pins.push({ x, z, label, sublabel: Number.isFinite(rawVal) ? String(rawVal) : undefined, appearSec: pins.length * 0.3 });
  };

  let simplifiedRouteCount = 0;
  let droppedRouteCount = 0;
  const rawLines: Array<{ pts: [number, number][]; minSegments: number; isRing: boolean }> = [];
  const samePoint = (a: [number, number], b: [number, number]) => a[0] === b[0] && a[1] === b[1];

  const hasRingArea = (pts: [number, number][]) => {
    let twiceArea = 0;
    for (let i = 1; i < pts.length; i++) {
      twiceArea += pts[i - 1][0] * pts[i][1] - pts[i - 1][1] * pts[i][0];
    }
    return Math.abs(twiceArea) > Number.EPSILON;
  };

  // 均匀按下标抽样可能只选中同一条密集边。先选最远点，再按原顺序补入偏离弦最远的顶点。
  const simplifyRing = (pts: [number, number][], limit: number) => {
    const keep = [0, pts.length - 1];
    while (keep.length <= limit) {
      let best = 0, selected = -1, insertAt = 0;
      for (let i = 1; i < keep.length; i++) {
        const [x, z] = pts[keep[i - 1]];
        const dx = pts[keep[i]][0] - x, dz = pts[keep[i]][1] - z;
        const length = Math.hypot(dx, dz);
        for (let j = keep[i - 1] + 1; j < keep[i]; j++) {
          const px = pts[j][0] - x, pz = pts[j][1] - z;
          const distance = length ? Math.abs(px * dz - pz * dx) / length : Math.hypot(px, pz);
          if (distance > best) {
            best = distance;
            selected = j;
            insertAt = i;
          }
        }
      }
      if (selected < 0) break;
      keep.splice(insertAt, 0, selected);
    }
    return keep.map((i) => pts[i]);
  };

  const simplifyPolylineKeepEndpoints = (pts: [number, number][], maxSegments: number): [number, number][] => {
    const targetCount = Math.max(2, maxSegments + 1);
    if (pts.length <= targetCount) return pts;
    const sampled: [number, number][] = [pts[0]];
    const lastIdx = pts.length - 1;
    for (let k = 1; k < targetCount - 1; k++) {
      const idx = Math.round((k * lastIdx) / (targetCount - 1));
      const clampedIdx = Math.max(1, Math.min(lastIdx - 1, idx));
      sampled.push(pts[clampedIdx]);
    }
    sampled.push(pts[lastIdx]);
    return sampled;
  };

  const addLine = (coords: unknown, isRing = false) => {
    if (!Array.isArray(coords) || coords.length < 2) return;
    const valid = coords.filter(
      (c): c is [number, number] =>
        Array.isArray(c) &&
        c.length >= 2 &&
        typeof c[0] === 'number' &&
        typeof c[1] === 'number' &&
        Number.isFinite(c[0]) &&
        Number.isFinite(c[1])
    );
    if (valid.length < 2) return;
    // 投影取整可能合并相邻点。闭合折线也要预留返回起点的预算。
    const pts = valid.map(toXZ).filter((pt, i, all) => !i || !samePoint(pt, all[i - 1]));
    if (pts.length < 2 || (isRing && (pts.length < 4 || !hasRingArea(pts)))) {
      droppedRouteCount++;
      return;
    }
    const closed = samePoint(pts[0], pts[pts.length - 1]);
    rawLines.push({ pts, minSegments: closed ? Math.min(3, pts.length - 1) : 1, isRing });
  };

  const addPolygon = (rings: unknown, props: Record<string, unknown>) => {
    if (!Array.isArray(rings) || rings.length === 0) return;
    const outer = rings[0];
    if (!Array.isArray(outer) || outer.length < 3) return;
    const valid = outer.filter(
      (c): c is [number, number] =>
        Array.isArray(c) &&
        c.length >= 2 &&
        typeof c[0] === 'number' &&
        typeof c[1] === 'number' &&
        Number.isFinite(c[0]) &&
        Number.isFinite(c[1])
    );
    if (valid.length < 3) return;

    const last = valid[valid.length - 1];
    const first = valid[0];
    const isClosed = Math.abs(last[0] - first[0]) < 1e-8 && Math.abs(last[1] - first[1]) < 1e-8;
    const openRing = isClosed ? valid.slice(0, -1) : valid;
    if (openRing.length >= 3) {
      const rawLbl = props[labelProperty];
      const hasLabel = rawLbl !== undefined && rawLbl !== null && String(rawLbl).trim().length > 0;
      const hasMeta = hasLabel || Number.isFinite(parseFinitePropNum(props[valueProperty]));
      if (hasMeta) {
        let sumLon = 0;
        let sumLat = 0;
        for (const [lon, lat] of openRing) {
          sumLon += unwrapAntimeridian && lon < 0 ? lon + 360 : lon;
          sumLat += lat;
        }
        let cLon = sumLon / openRing.length;
        if (unwrapAntimeridian && cLon > 180) cLon -= 360;
        addPoint([cLon, sumLat / openRing.length], props);
      }

      // 预算不足 3 段时也交给统一分配逻辑，计入丢弃数。
      addLine([...openRing, openRing[0]], true);
    } else {
      droppedRouteCount++;
    }
  };

  const processGeometry = (geom: Record<string, unknown> | undefined, props: Record<string, unknown>) => {
    if (!geom || typeof geom !== 'object') return;
    if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
      for (const sub of geom.geometries) {
        processGeometry(sub as Record<string, unknown> | undefined, props);
      }
      return;
    }
    if (!geom.coordinates) return;
    if (geom.type === 'Point') {
      addPoint(geom.coordinates, props);
    } else if (geom.type === 'MultiPoint' && Array.isArray(geom.coordinates)) {
      for (const pt of geom.coordinates) addPoint(pt, props);
    } else if (geom.type === 'LineString') {
      addLine(geom.coordinates);
    } else if (geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)) {
      for (const line of geom.coordinates) addLine(line);
    } else if (geom.type === 'Polygon') {
      addPolygon(geom.coordinates, props);
    } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      for (const poly of geom.coordinates) addPolygon(poly, props);
    }
  };

  for (const f of features) {
    const props = (f.properties as Record<string, unknown> | undefined) ?? {};
    const geom = f.geometry as Record<string, unknown> | undefined;
    processGeometry(geom, props);
  }

  // 两遍法公平分配路线段数预算，避免首条长折线吞噬后续路线
  if (rawLines.length > 0) {
    const activeLines: typeof rawLines = [];
    let remaining = effectiveMaxRoutes;
    for (const line of rawLines) {
      // 整环放不下时跳过该环，后面的短线仍可使用余额。
      if (line.minSegments > remaining) {
        droppedRouteCount++;
        continue;
      }
      activeLines.push(line);
      remaining -= line.minSegments;
    }
    const desired = activeLines.map((l) => l.isRing ? Math.min(8, l.pts.length - 1) : l.pts.length - 1);
    const totalDesired = desired.reduce((a, b) => a + b, 0);
    let quotas: number[];
    if (totalDesired <= effectiveMaxRoutes) {
      quotas = desired;
    } else {
      quotas = activeLines.map((line) => line.minSegments);
      if (remaining > 0) {
        const excess = desired.map((d, i) => Math.max(0, d - quotas[i]));
        const totalExcess = excess.reduce((a, b) => a + b, 0);
        if (totalExcess > 0) {
          const shares = excess.map((ex, i) => {
            const rawShare = (ex * remaining) / totalExcess;
            return { i, floor: Math.floor(rawShare), frac: rawShare - Math.floor(rawShare), desired: desired[i] };
          });
          let assigned = 0;
          for (const sh of shares) {
            const add = Math.min(sh.floor, excess[sh.i]);
            quotas[sh.i] += add;
            assigned += add;
          }
          let left = remaining - assigned;
          shares.sort((a, b) => (b.frac - a.frac) || (b.desired - a.desired) || (a.i - b.i));
          for (let pass = 0; left > 0 && pass < 2; pass++) {
            for (const sh of shares) {
              if (left <= 0) break;
              if (quotas[sh.i] < desired[sh.i]) {
                quotas[sh.i] += 1;
                left -= 1;
              }
            }
          }
        }
      }
    }
    for (let i = 0; i < activeLines.length; i++) {
      const line = activeLines[i];
      const quota = quotas[i];
      let pts = line.pts;
      if (pts.length - 1 > quota) {
        pts = line.isRing ? simplifyRing(pts, quota)
          : simplifyPolylineKeepEndpoints(pts, quota).filter((pt, j, all) => !j || !samePoint(pt, all[j - 1]));
        if (pts.length - 1 < line.minSegments || (line.isRing && !hasRingArea(pts))) {
          droppedRouteCount++;
          continue;
        }
        simplifiedRouteCount += 1;
      }
      for (let j = 0; j < pts.length - 1 && routes.length < effectiveMaxRoutes; j++) {
        const a = pts[j];
        const b = pts[j + 1];
        routes.push({
          from: a,
          control: [Number(((a[0] + b[0]) * 0.5).toFixed(4)), Number(((a[1] + b[1]) * 0.5).toFixed(4))],
          to: b,
          progress: 1,
        });
      }
    }
  }

  if (droppedRouteCount > 0) {
    warnings.push(`GeoJSON dropped ${droppedRouteCount} line(s)/ring(s) due to insufficient segment budget (maxRoutes=${effectiveMaxRoutes}) or collapsed coordinates.`);
  }
  return {
    peaks,
    routes,
    pins,
    bbox: [minLonRaw, minLat, maxLonRaw, maxLat],
    ...(simplifiedRouteCount > 0 ? { simplifiedRouteCount } : {}),
    ...(droppedRouteCount > 0 ? { droppedRouteCount } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/** 根据已校验数据点序列自动生成与动画同步的时间码字幕（支持一源多用驱动数值展示） */
export function buildDataDrivenCues(
  points: readonly ValidatedDataPoint[],
  options: { startSec: number; stepSec: number; prefix?: string }
): TimelineSubtitleCue[] {
  const step = Math.max(0.2, options.stepSec);
  return points.map((pt, idx) => {
    const startSec = Number((options.startSec + idx * step).toFixed(3));
    const endSec = Number((startSec + step * 0.92).toFixed(3));
    const unitPart = pt.unit ? ` ${pt.unit}` : '';
    const prefix = options.prefix ? `${options.prefix} ` : '';
    return {
      startSec,
      endSec,
      text: `${prefix}${pt.label}：${pt.value}${unitPart}`.trim(),
      secondaryText: pt.timeLabel !== pt.label ? pt.timeLabel : undefined,
    };
  });
}

export interface NleSegmentInput {
  id: string;
  title?: string;
  filePath: string;
  startFrame: number;
  endFrame: number;
  /** 可选：该片段是否包含内嵌音频流（默认 true） */
  hasAudio?: boolean;
  /** 可选：磁盘源媒体实测总帧数（供 FCPXML <asset> 如实登记源片长度；CLI export-nle --require-media 会由 ffprobe 实测校验） */
  sourceDurationFrames?: number;
  /** 可选：该片段在源媒体中的入点帧号（默认 0） */
  sourceStartFrame?: number;
}

export interface NleAudioStemInput {
  role: string;
  filePath: string;
  durationFrames: number;
  audioChannels?: number;
  audioRate?: number;
  /** 可选：分轨混音增益（dB，绝对值 >= 0.001 时导出 <adjust-volume>） */
  gainDb?: number;
}

export interface NleExportOptions {
  projectName: string;
  fps: number;
  width: number;
  height: number;
  totalFrames: number;
  segments: readonly NleSegmentInput[];
  audioStems?: readonly NleAudioStemInput[];
  cues?: readonly TimelineSubtitleCue[];
  muteVideoAudioWhenStemsAttached?: boolean;
}

function xmlEsc(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface RationalFrameRate {
  frameNum: number;
  frameDen: number;
  nominalFps: number;
}

/** 将整数或小数帧率（含 23.976 / 29.97 / 59.94）规范化为 FCPXML 1.9 标准有理数帧时长与名义整数帧率 */
export function resolveRationalFrameRate(fps: number): RationalFrameRate {
  const safeFps = typeof fps === 'number' && Number.isFinite(fps) && fps > 0 ? fps : 30;
  if (Math.abs(safeFps - 24000 / 1001) < 0.01) {
    return { frameNum: 1001, frameDen: 24000, nominalFps: 24 };
  }
  if (Math.abs(safeFps - 30000 / 1001) < 0.01) {
    return { frameNum: 1001, frameDen: 30000, nominalFps: 30 };
  }
  if (Math.abs(safeFps - 60000 / 1001) < 0.01) {
    return { frameNum: 1001, frameDen: 60000, nominalFps: 60 };
  }
  if (Math.abs(safeFps - Math.round(safeFps)) < 1e-6) {
    const intFps = Math.max(1, Math.round(safeFps));
    return { frameNum: 1, frameDen: intFps, nominalFps: intFps };
  }
  const target = 1 / safeFps;
  const maxDen = 100000;
  const tol = 1e-6;
  let h1 = 1;
  let h0 = 0;
  let k1 = 0;
  let k0 = 1;
  let b = target;
  for (let iter = 0; iter < 32; iter++) {
    const a = Math.floor(b);
    const h2 = a * h1 + h0;
    const k2 = a * k1 + k0;
    if (k2 > maxDen) break;
    h0 = h1;
    h1 = h2;
    k0 = k1;
    k1 = k2;
    if (k1 > 0 && Math.abs(h1 / k1 - target) <= tol) break;
    const rem = b - a;
    if (rem <= 1e-12) break;
    b = 1 / rem;
  }
  const gcd = (x: number, y: number): number => {
    let a = Math.abs(Math.round(x));
    let c = Math.abs(Math.round(y));
    while (c !== 0) {
      const t = a % c;
      a = c;
      c = t;
    }
    return a || 1;
  };
  if (h1 > 0 && k1 > 0) {
    const g = gcd(h1, k1);
    return {
      frameNum: h1 / g,
      frameDen: k1 / g,
      nominalFps: Math.max(1, Math.round(safeFps)),
    };
  }
  const den = Math.max(1, Math.round(safeFps * 1000));
  const num = 1000;
  const g = gcd(num, den);
  return {
    frameNum: num / g,
    frameDen: den / g,
    nominalFps: Math.max(1, Math.round(safeFps)),
  };
}

function toFcpxmlMediaSrc(filePath: string): string {
  const raw = String(filePath ?? '').trim();
  if (!raw) return '';
  if (/^https?:/i.test(raw)) {
    return raw;
  }
  const encodeUriSeg = (seg: string): string => {
    if (seg === '' || seg === '.' || seg === '..' || /^[A-Za-z]:$/.test(seg)) return seg;
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      decoded = seg;
    }
    return encodeURIComponent(decoded);
  };
  if (/^file:/i.test(raw)) {
    const rest = raw.slice(5).replace(/\\/g, '/');
    if (rest.startsWith('///')) {
      const encodedPath = rest.slice(2).split('/').map(encodeUriSeg).join('/');
      return `file://${encodedPath}`;
    }
    if (rest.startsWith('//')) {
      const afterSlashes = rest.slice(2);
      const firstSlash = afterSlashes.indexOf('/');
      if (firstSlash < 0) return `file://${afterSlashes}`;
      const authority = afterSlashes.slice(0, firstSlash);
      const pathPart = afterSlashes.slice(firstSlash);
      return `file://${authority}${pathPart.split('/').map(encodeUriSeg).join('/')}`;
    }
    return `file:${rest.split('/').map(encodeUriSeg).join('/')}`;
  }
  const posix = raw.replace(/\\/g, '/');
  const encodeRelSegments = (relPath: string): string =>
    relPath
      .split('/')
      .map((seg) => (seg === '' || seg === '.' || seg === '..' ? seg : encodeURIComponent(seg)))
      .join('/');
  if (/^[A-Za-z]:\//.test(posix)) {
    return `file:///${posix.slice(0, 2)}${encodeRelSegments(posix.slice(2))}`;
  }
  if (posix.startsWith('//')) {
    return `file:${encodeRelSegments(posix)}`;
  }
  if (posix.startsWith('/')) {
    return `file://${encodeRelSegments(posix)}`;
  }
  return encodeRelSegments(posix);
}

export function toFcpxmlTime(frames: number, fps: number): string {
  const f = Math.max(0, Math.round(frames));
  if (f === 0) return '0s';
  const { frameNum, frameDen } = resolveRationalFrameRate(fps);
  return `${f * frameNum}/${frameDen}s`;
}

function framesToSmpte(frames: number, fps: number): string {
  const safeFps = resolveRationalFrameRate(fps).nominalFps;
  const f = Math.max(0, Math.round(frames));
  const ff = f % safeFps;
  const totalSec = Math.floor(f / safeFps);
  const ss = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mm = totalMin % 60;
  const hh = Math.floor(totalMin / 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}:${String(ff).padStart(2, '0')}`;
}

/** 导出 Final Cut Pro / DaVinci Resolve / Premiere 通用的 FCPXML v1.9 多轨剪辑工程文件 */
export function exportFcpxml19(options: NleExportOptions): string {
  const exactFps = typeof options.fps === 'number' && Number.isFinite(options.fps) && options.fps > 0 ? options.fps : 30;
  const { frameNum, frameDen, nominalFps } = resolveRationalFrameRate(exactFps);
  const stems = options.audioStems ?? [];
  const cues = options.cues ?? [];
  const segAssetIds = new Map<string, string>();
  const assetGroups: Array<{ id: string; title: string; filePath: string; totalAssetFrames: number; hasAudio: boolean }> = [];
  for (const seg of options.segments) {
    const fLen = Math.max(1, seg.endFrame - seg.startFrame + 1);
    const srcIn = Math.max(0, Math.round(seg.sourceStartFrame ?? 0));
    const reqAssetLen = Math.max(srcIn + fLen, seg.sourceDurationFrames ?? srcIn + fLen);
    const segHasAudio = seg.hasAudio !== false;
    const existingId = segAssetIds.get(seg.filePath);
    if (existingId) {
      const grp = assetGroups.find((g) => g.id === existingId)!;
      grp.totalAssetFrames = Math.max(grp.totalAssetFrames, reqAssetLen);
      grp.hasAudio = grp.hasAudio || segHasAudio;
    } else {
      const id = `r_v${assetGroups.length + 1}`;
      segAssetIds.set(seg.filePath, id);
      assetGroups.push({
        id,
        title: seg.title ?? seg.id,
        filePath: seg.filePath,
        totalAssetFrames: reqAssetLen,
        hasAudio: segHasAudio,
      });
    }
  }
  const segAssets = assetGroups
    .map((grp) => {
      const src = toFcpxmlMediaSrc(grp.filePath);
      return [
        `    <asset id="${grp.id}" name="${xmlEsc(grp.title)}" start="0s" duration="${toFcpxmlTime(grp.totalAssetFrames, exactFps)}" hasVideo="1" format="r1" hasAudio="${grp.hasAudio ? '1' : '0'}">`,
        `      <media-rep kind="original-media" src="${xmlEsc(src)}"/>`,
        '    </asset>',
      ].join('\n');
    })
    .join('\n');
  const stemAssets = stems
    .map((st, i) => {
      const src = toFcpxmlMediaSrc(st.filePath);
      const stemCh = typeof st.audioChannels === 'number' && Number.isFinite(st.audioChannels) && st.audioChannels > 0 ? Math.round(st.audioChannels) : 2;
      const stemRate = typeof st.audioRate === 'number' && Number.isFinite(st.audioRate) && st.audioRate > 0 ? Math.round(st.audioRate) : 48000;
      return [
        `    <asset id="r_a${i + 1}" name="${xmlEsc(st.role)}" start="0s" duration="${toFcpxmlTime(st.durationFrames, exactFps)}" hasAudio="1" audioSources="1" audioChannels="${stemCh}" audioRate="${stemRate}">`,
        `      <media-rep kind="original-media" src="${xmlEsc(src)}"/>`,
        '    </asset>',
      ].join('\n');
    })
    .join('\n');

  const maxContentSec = options.totalFrames > 0 ? options.totalFrames / exactFps : 0;
  const markersBySeg = options.segments.map(() => [] as string[]);
  if (options.segments.length > 0 && maxContentSec > 0) {
    for (const c of cues) {
      const startClamped = Math.max(0, Number(c.startSec) || 0);
      const rawEnd = Math.max(startClamped + 0.05, Number(c.endSec) || startClamped);
      const endClamped = Math.min(maxContentSec, rawEnd);
      if (startClamped >= maxContentSec - 1e-6 || endClamped <= startClamped + 1e-4) continue;
      const sf = Math.max(0, Math.round(startClamped * exactFps));
      const df = Math.max(1, Math.round(Math.max(0.05, endClamped - startClamped) * exactFps));
      let segIdx = options.segments.findIndex((seg) => sf >= seg.startFrame && sf <= seg.endFrame);
      if (segIdx < 0) {
        segIdx = sf < options.segments[0].startFrame ? 0 : options.segments.length - 1;
      }
      const targetSeg = options.segments[segIdx];
      const clampedTimelineStart = Math.max(targetSeg.startFrame, Math.min(targetSeg.endFrame, sf));
      const srcIn = Math.max(0, Math.round(targetSeg.sourceStartFrame ?? 0));
      const localStart = srcIn + (clampedTimelineStart - targetSeg.startFrame);
      const localDur = Math.max(1, Math.min(df, targetSeg.endFrame + 1 - clampedTimelineStart));
      const label = c.speaker ? `[${c.speaker}] ${c.text}` : c.text;
      markersBySeg[segIdx].push(
        `            <marker start="${toFcpxmlTime(localStart, exactFps)}" duration="${toFcpxmlTime(localDur, exactFps)}" value="${xmlEsc(label)}"/>`
      );
    }
  }

  const firstSegSrcIn = options.segments.length > 0 ? Math.max(0, Math.round(options.segments[0].sourceStartFrame ?? 0)) : 0;
  const attachedStems = stems
    .map((st, i) => {
      const attrs = `ref="r_a${i + 1}" lane="-${i + 1}" offset="${toFcpxmlTime(firstSegSrcIn, exactFps)}" name="${xmlEsc(st.role)}" start="0s" duration="${toFcpxmlTime(st.durationFrames, exactFps)}" audioRole="${xmlEsc(st.role)}"`;
      const gDb = typeof st.gainDb === 'number' ? st.gainDb : NaN;
      if (Number.isFinite(gDb) && Math.abs(gDb) >= 0.001) {
        return `            <asset-clip ${attrs}>\n              <adjust-volume amount="${gDb}dB"/>\n            </asset-clip>`;
      }
      return `            <asset-clip ${attrs}/>`;
    })
    .join('\n');

  const muteVideoAudio = stems.length > 0 && options.muteVideoAudioWhenStemsAttached !== false;
  const volumeAdjustLine = muteVideoAudio ? '            <adjust-volume amount="-96dB"/>' : '';

  const spineClips = options.segments
    .map((seg, i) => {
      const fLen = Math.max(1, seg.endFrame - seg.startFrame + 1);
      const srcIn = Math.max(0, Math.round(seg.sourceStartFrame ?? 0));
      const refId = segAssetIds.get(seg.filePath) ?? `r_v${i + 1}`;
      const segMarkers = markersBySeg[i].join('\n');
      const segVolLine = seg.hasAudio === false ? '' : volumeAdjustLine;
      const nestedParts = i === 0
        ? [segVolLine, attachedStems, segMarkers].filter(Boolean)
        : [segVolLine, segMarkers].filter(Boolean);
      const nested = nestedParts.length > 0 ? `\n${nestedParts.join('\n')}\n          ` : '';
      const closeTag = nested ? `>${nested}</asset-clip>` : '/>';
      return `          <asset-clip ref="${refId}" offset="${toFcpxmlTime(seg.startFrame, exactFps)}" name="${xmlEsc(seg.title ?? seg.id)}" start="${toFcpxmlTime(srcIn, exactFps)}" duration="${toFcpxmlTime(fLen, exactFps)}"${closeTag}`;
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE fcpxml>',
    '<fcpxml version="1.9">',
    '  <resources>',
    `    <format id="r1" name="FFVideoFormat${options.height}p${nominalFps}" frameDuration="${frameNum}/${frameDen}s" width="${options.width}" height="${options.height}"/>`,
    segAssets,
    stemAssets,
    '  </resources>',
    `  <library><event name="${xmlEsc(options.projectName)}">`,
    `    <project name="${xmlEsc(options.projectName)}">`,
    `      <sequence format="r1" duration="${toFcpxmlTime(options.totalFrames, exactFps)}" tcStart="0s" tcFormat="NDF">`,
    '        <spine>',
    spineClips,
    '        </spine>',
    '      </sequence>',
    '    </project>',
    '  </event></library>',
    '</fcpxml>\n',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 导出标准 CMX3600 EDL 文本切点表（HH:MM:SS:FF 帧精确，跨全行业剪辑台兼容） */
export function exportCmx3600Edl(options: NleExportOptions): string {
  const exactFps = typeof options.fps === 'number' && Number.isFinite(options.fps) && options.fps > 0 ? options.fps : 30;
  const nominalFps = resolveRationalFrameRate(exactFps).nominalFps;
  const sanitizeEdlText = (v: unknown): string => String(v ?? '').replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  const sanitizeEdlMediaPath = (v: unknown, allowPipe = true): string => {
    const s = String(v ?? '').replace(/\\/g, '/');
    if (!s || /[\x00-\x1f\x7f]/.test(s) || s !== s.trim()) {
      throw new Error(`Invalid EDL media path (unrepresentable control or boundary whitespace): ${JSON.stringify(s)}`);
    }
    if (!allowPipe && s.includes('|')) {
      throw new Error(`Invalid EDL audio stem path containing '|' delimiter: ${JSON.stringify(s)}`);
    }
    return s;
  };
  const lines = [`TITLE: ${sanitizeEdlText(options.projectName)}`, 'FCM: NON-DROP FRAME', ''];
  let evtIdx = 1;

  const stems = options.audioStems ?? [];
  const muteVideoAudio = stems.length > 0 && options.muteVideoAudioWhenStemsAttached !== false;

  for (const seg of options.segments) {
    const num = String(evtIdx++).padStart(3, '0');
    const durF = Math.max(1, seg.endFrame - seg.startFrame + 1);
    const srcInF = Math.max(0, Math.round(seg.sourceStartFrame ?? 0));
    const srcIn = framesToSmpte(srcInF, nominalFps);
    const srcOut = framesToSmpte(srcInF + durF, nominalFps);
    const recIn = framesToSmpte(seg.startFrame, nominalFps);
    const recOut = framesToSmpte(seg.endFrame + 1, nominalFps);
    const rawReel = seg.id.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
    const reel = (rawReel || `REEL${String(evtIdx - 1).padStart(4, '0')}`).padEnd(8, ' ');
    const segHasAudio = seg.hasAudio !== false;
    const edlTrack = segHasAudio && !muteVideoAudio ? 'B' : 'V';
    lines.push(`${num}  ${reel} ${edlTrack}     C        ${srcIn} ${srcOut} ${recIn} ${recOut}`);
    lines.push(`* FROM CLIP NAME: ${sanitizeEdlMediaPath(seg.filePath, true)}`);
  }

  for (const st of stems) {
    const num = String(evtIdx++).padStart(3, '0');
    const rawReel = st.role.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
    const reel = (rawReel || `AUD${String(evtIdx - 1).padStart(5, '0')}`).padEnd(8, ' ');
    lines.push(`${num}  ${reel} A     C        ${framesToSmpte(0, nominalFps)} ${framesToSmpte(st.durationFrames, nominalFps)} ${framesToSmpte(0, nominalFps)} ${framesToSmpte(st.durationFrames, nominalFps)}`);
    const gDb = typeof st.gainDb === 'number' ? st.gainDb : NaN;
    const gainNote = Number.isFinite(gDb) && Math.abs(gDb) >= 0.001 ? ` | GAIN: ${gDb > 0 ? '+' : ''}${gDb}dB` : '';
    lines.push(`* AUDIO STEM ROLE: ${sanitizeEdlMediaPath(st.role, false)} | FILE: ${sanitizeEdlMediaPath(st.filePath, false)}${gainNote}`);
  }

  const maxContentSec = options.totalFrames > 0 ? options.totalFrames / exactFps : 0;
  for (const c of options.cues ?? []) {
    if (!(maxContentSec > 0)) break;
    const startClamped = Math.max(0, Number(c.startSec) || 0);
    const rawEnd = Math.max(startClamped + 0.05, Number(c.endSec) || startClamped);
    const endClamped = Math.min(maxContentSec, rawEnd);
    if (startClamped >= maxContentSec - 1e-6 || endClamped <= startClamped + 1e-4) continue;
    const sf = Math.max(0, Math.round(startClamped * exactFps));
    lines.push(`* LOC: ${framesToSmpte(sf, nominalFps)} YELLOW  ${sanitizeEdlText(c.text)}`);
  }

  return lines.join('\n') + '\n';
}

function smpteToFrames(tc: string, nominalFps: number): number {
  const m = String(tc || '').trim().match(/^(\d{2}):(\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return NaN;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  const ss = Number(m[3]);
  const ff = Number(m[4]);
  if (mm >= 60 || ss >= 60 || ff >= nominalFps) return NaN;
  return ((hh * 3600 + mm * 60 + ss) * nominalFps) + ff;
}

/** 解析校验导出的 FCPXML v1.9 与 CMX3600 EDL，确认 DTD 合规性、有理数帧率、切点无间隙总帧数与分轨数量往返闭环一致 */
export function validateNleTimelineRoundTrip(
  fcpxml: string,
  edl: string,
  expected: {
    fps: number;
    totalFrames: number;
    segmentCount: number;
    stemCount?: number;
    expectMutedVideoAudio?: boolean;
    expectedVideoTracks?: readonly ('V' | 'B')[];
    segments?: readonly {
      id?: string;
      filePath?: string;
      startFrame: number;
      endFrame: number;
      sourceStartFrame?: number;
      assetDurationFrames?: number;
    }[];
    audioStems?: readonly {
      role: string;
      filePath?: string;
      clipDurationFrames: number;
      assetDurationFrames?: number;
      gainDb?: number;
    }[];
  }
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const { frameNum, frameDen, nominalFps } = resolveRationalFrameRate(expected.fps);
  const expectedFrameDuration = `${frameNum}/${frameDen}s`;
  const unescXml = (raw: string): string =>
    String(raw || '').replace(/&(amp|lt|gt|quot|apos);/g, (_m, ent: string) => {
      if (ent === 'amp') return '&';
      if (ent === 'lt') return '<';
      if (ent === 'gt') return '>';
      if (ent === 'quot') return '"';
      return "'";
    });
  const normalizeNleMediaRef = (raw: string, isXmlUri: boolean): string => {
    let s = String(raw ?? '');
    if (!s) return '';
    if (isXmlUri) s = unescXml(s);
    const isFileUri = /^file:\/\//i.test(s);
    if (isFileUri) {
      s = s.replace(/^file:\/\/localhost/i, '').replace(/^file:\/\//i, '');
      if (/^\/[A-Za-z]:\//.test(s)) s = s.slice(1);
    }
    if (isXmlUri || isFileUri) {
      try {
        s = s.split('/').map((seg) => decodeURIComponent(seg)).join('/');
      } catch {
        // preserve raw string when percent-encoding is malformed
      }
    }
    return s.replace(/\\/g, '/').replace(/^\.\//, '');
  };
  const parseRatioFrames = (tok: string): number => {
    if (tok === '0s') return 0;
    const m = tok.match(/^(\d+)\/(\d+)s$/);
    if (m) {
      const n = Number(m[1]);
      const d = Number(m[2]);
      return d > 0 ? Math.round((n * frameDen) / (d * frameNum)) : NaN;
    }
    const s = tok.match(/^(\d+(?:\.\d+)?)s$/);
    if (s) {
      return Math.round((Number(s[1]) * frameDen) / frameNum);
    }
    return NaN;
  };
  if (!fcpxml.includes('<fcpxml version="1.9">')) errors.push('Missing <fcpxml version="1.9"> header');
  if (!fcpxml.includes(`frameDuration="${expectedFrameDuration}"`)) {
    errors.push(`Missing frameDuration="${expectedFrameDuration}"`);
  }
  const seqM = fcpxml.match(/<sequence\b([^>]*?)>/);
  if (!seqM) {
    errors.push('Missing <sequence> element in FCPXML');
  } else {
    const seqDurM = seqM[1].match(/\bduration="([^"]+)"/);
    const seqDurF = seqDurM ? parseRatioFrames(seqDurM[1]) : NaN;
    if (!seqDurM || !Number.isFinite(seqDurF) || seqDurF !== expected.totalFrames) {
      errors.push(`Sequence duration mismatch (expected ${expected.totalFrames} frames @ ${expected.fps}fps, got '${seqDurM?.[1] ?? ''}')`);
    }
  }
  if (/file:\/\/\.\./i.test(fcpxml)) {
    errors.push('FCPXML contains invalid relative file://.. URL');
  }

  const assetRe = /<asset\b(?!-)([^>]*?)(\/>|>([\s\S]*?)<\/asset>)/g;
  let assetM: RegExpExecArray | null;
  let assetCount = 0;
  type DeclaredAsset = {
    id: string;
    startF: number;
    durF: number;
    srcRaw: string;
    srcNorm: string;
    hasVideoAttr: '1' | '0' | null;
    hasAudioAttr: '1' | '0' | null;
  };
  const declaredAssets = new Map<string, DeclaredAsset>();
  const videoAssetsWithoutAudio = new Set<string>();
  while ((assetM = assetRe.exec(fcpxml)) !== null) {
    assetCount++;
    const attrs = assetM[1];
    const idM = attrs.match(/\bid="([^"]+)"/);
    let assetEntry: DeclaredAsset | null = null;
    const hvM = attrs.match(/\bhasVideo="(0|1)"/);
    const haM = attrs.match(/\bhasAudio="(0|1)"/);
    const hasVideoAttr = hvM ? (hvM[1] as '0' | '1') : null;
    const hasAudioAttr = haM ? (haM[1] as '0' | '1') : null;
    if (!idM) {
      errors.push('FCPXML <asset> missing id attribute');
    } else if (declaredAssets.has(idM[1])) {
      errors.push(`FCPXML duplicate <asset id="${idM[1]}">`);
    } else {
      const aStartM = attrs.match(/\bstart="([^"]+)"/);
      const aDurM = attrs.match(/\bduration="([^"]+)"/);
      const aStartF = aStartM ? parseRatioFrames(aStartM[1]) : 0;
      const aDurF = aDurM ? parseRatioFrames(aDurM[1]) : NaN;
      if (!Number.isFinite(aStartF) || aStartF < 0) {
        errors.push(`FCPXML <asset id="${idM[1]}"> invalid start '${aStartM?.[1] ?? ''}'`);
      }
      if (aDurM && (!Number.isFinite(aDurF) || aDurF <= 0)) {
        errors.push(`FCPXML <asset id="${idM[1]}"> invalid duration '${aDurM[1]}'`);
      }
      assetEntry = {
        id: idM[1],
        startF: Number.isFinite(aStartF) ? aStartF : 0,
        durF: aDurF,
        srcRaw: '',
        srcNorm: '',
        hasVideoAttr,
        hasAudioAttr,
      };
      declaredAssets.set(idM[1], assetEntry);
    }
    if (hasVideoAttr === '1' && hasAudioAttr === '0') {
      if (idM) videoAssetsWithoutAudio.add(idM[1]);
    }
    if (/(?:^|\s)src\s*=/.test(attrs)) {
      errors.push('FCPXML <asset> must not carry src= attribute (DTD requires <media-rep>)');
    }
    if (assetM[2] === '/>' || !assetM[3]) {
      errors.push('FCPXML <asset> must contain a <media-rep> child element');
      continue;
    }
    const repM = assetM[3].match(/<media-rep\b([^>]*?)>/);
    const repSrcM = repM ? repM[1].match(/(?:^|\s)src\s*=\s*"([^"]+)"/) : null;
    if (!repM || !repSrcM) {
      errors.push('FCPXML <asset> missing <media-rep ... src="..."/>');
    } else {
      const uriRaw = unescXml(repSrcM[1]);
      if (!/^https?:/i.test(uriRaw) && /[?#]/.test(uriRaw)) {
        errors.push(`FCPXML <media-rep src="${uriRaw}"> contains unescaped '#' or '?' delimiter`);
      }
      if (assetEntry) {
        assetEntry.srcRaw = uriRaw;
        assetEntry.srcNorm = normalizeNleMediaRef(uriRaw, true);
      }
    }
  }
  if (expected.segmentCount > 0 && assetCount === 0) {
    errors.push('FCPXML contains no <asset> elements');
  }

  const anyClipRe = /<asset-clip\b([^>]*?)(?:\/>|>)/g;
  let anyClipM: RegExpExecArray | null;
  let allLaneClipCount = 0;
  while ((anyClipM = anyClipRe.exec(fcpxml)) !== null) {
    const cAttrs = anyClipM[1];
    if (/(?:^|\s)role\s*=/.test(cAttrs)) {
      errors.push('FCPXML <asset-clip> must use audioRole= instead of role=');
    }
    const cRefM = cAttrs.match(/\bref="([^"]+)"/);
    const cStartM = cAttrs.match(/\bstart="([^"]+)"/);
    const cDurM = cAttrs.match(/\bduration="([^"]+)"/);
    const cStartF = cStartM ? parseRatioFrames(cStartM[1]) : 0;
    const cDurF = cDurM ? parseRatioFrames(cDurM[1]) : NaN;
    const cAsset = cRefM ? declaredAssets.get(cRefM[1]) : undefined;
    if (/\blane="-/.test(cAttrs)) {
      allLaneClipCount++;
      if (cAsset && cAsset.hasAudioAttr !== '1') {
        errors.push(`FCPXML audio stem <asset-clip ref="${cAsset.id}"> references non-audio asset (hasAudio=${cAsset.hasAudioAttr ?? 'missing'})`);
      }
    }
    if (!cRefM || !cAsset) {
      errors.push(`FCPXML <asset-clip> references undeclared asset ref="${cRefM?.[1] ?? ''}"`);
    } else {
      if (!Number.isFinite(cStartF) || cStartF < 0) {
        errors.push(`FCPXML <asset-clip ref="${cRefM[1]}"> invalid start '${cStartM?.[1] ?? ''}'`);
      } else if (!Number.isFinite(cDurF) || cDurF <= 0) {
        errors.push(`FCPXML <asset-clip ref="${cRefM[1]}"> invalid duration '${cDurM?.[1] ?? ''}'`);
      } else if (Number.isFinite(cAsset.durF) && (cStartF < cAsset.startF || cStartF + cDurF > cAsset.startF + cAsset.durF)) {
        errors.push(
          `FCPXML <asset-clip ref="${cRefM[1]}"> [${cStartF}, ${cStartF + cDurF}) exceeds <asset id="${cRefM[1]}"> bounds [${cAsset.startF}, ${cAsset.startF + cAsset.durF})`
        );
      }
    }
  }

  const spineM = fcpxml.match(/<spine>([\s\S]*?)<\/spine>/);
  let videoClips = 0;
  let totalVideoDurF = 0;
  const fcpxmlVideoClips: Array<{
    refId: string;
    offF: number;
    startF: number;
    durF: number;
    asset?: DeclaredAsset;
  }> = [];
  const fcpxmlStemClips: Array<{
    refId: string;
    lane: number;
    audioRole: string | null;
    offsetF: number;
    timelineStartF: number;
    startF: number;
    durF: number;
    gainDb: number;
    asset?: DeclaredAsset;
  }> = [];
  if (!spineM) {
    errors.push('Missing <spine> element in FCPXML');
  } else {
    const clipRe = /<asset-clip\b([^>]*?)(?:\/>|>)/g;
    let m: RegExpExecArray | null;
    while ((m = clipRe.exec(spineM[1])) !== null) {
      const attrs = m[1];
      if (/\blane="-/.test(attrs)) continue;
      const refM = attrs.match(/\bref="([^"]+)"/);
      const offM = attrs.match(/\boffset="([^"]+)"/);
      const startM = attrs.match(/\bstart="([^"]+)"/);
      const durM = attrs.match(/\bduration="([^"]+)"/);
      const offF = offM ? parseRatioFrames(offM[1]) : NaN;
      const startF = startM ? parseRatioFrames(startM[1]) : 0;
      const durF = durM ? parseRatioFrames(durM[1]) : NaN;
      const asset = refM ? declaredAssets.get(refM[1]) : undefined;
      if (asset && asset.hasVideoAttr !== '1') {
        errors.push(`FCPXML spine segment #${videoClips + 1} ref="${asset.id}" references non-video asset (hasVideo=${asset.hasVideoAttr ?? 'missing'})`);
      }
      if (offF !== totalVideoDurF) {
        errors.push(`FCPXML segment #${videoClips + 1} offset ${offF} != cursor ${totalVideoDurF}`);
      }
      if (!Number.isFinite(durF) || durF <= 0) {
        errors.push(`FCPXML segment #${videoClips + 1} invalid duration '${durM?.[1] ?? ''}'`);
      } else {
        totalVideoDurF += durF;
      }
      fcpxmlVideoClips.push({ refId: refM?.[1] ?? '', offF, startF, durF, asset });
      videoClips++;
    }
  }
  if (videoClips !== expected.segmentCount) {
    errors.push(`FCPXML spine segment count ${videoClips} != expected ${expected.segmentCount}`);
  }
  if (totalVideoDurF !== expected.totalFrames) {
    errors.push(`FCPXML summed segment frames ${totalVideoDurF} != expected ${expected.totalFrames}`);
  }
  if (spineM) {
    const spineXml = spineM[1];
    const bodyClipRe = /<asset-clip\b([^>]*?)(?<!\/)>/g;
    let bcm: RegExpExecArray | null;
    while ((bcm = bodyClipRe.exec(spineXml)) !== null) {
      const attrs = bcm[1];
      if (/\blane="-/.test(attrs)) continue;
      let clipDepth = 1;
      let cursor = bodyClipRe.lastIndex;
      let closeIdx = -1;
      while (cursor < spineXml.length) {
        const nextOpen = spineXml.indexOf('<asset-clip', cursor);
        const nextClose = spineXml.indexOf('</asset-clip>', cursor);
        if (nextClose < 0) break;
        if (nextOpen >= 0 && nextOpen < nextClose) {
          const gtIdx = spineXml.indexOf('>', nextOpen);
          if (gtIdx < 0) break;
          if (spineXml[gtIdx - 1] !== '/') clipDepth++;
          cursor = gtIdx + 1;
        } else {
          clipDepth--;
          if (clipDepth === 0) {
            closeIdx = nextClose;
            break;
          }
          cursor = nextClose + '</asset-clip>'.length;
        }
      }
      if (closeIdx < 0) {
        errors.push('Malformed FCPXML <asset-clip> missing closing </asset-clip>');
        break;
      }
      const inner = spineXml.slice(bodyClipRe.lastIndex, closeIdx);
      bodyClipRe.lastIndex = closeIdx + '</asset-clip>'.length;
      const offM = attrs.match(/\boffset="([^"]+)"/);
      const startM = attrs.match(/\bstart="([^"]+)"/);
      const durM = attrs.match(/\bduration="([^"]+)"/);
      const clipOffF = offM ? parseRatioFrames(offM[1]) : NaN;
      const clipStartF = startM ? parseRatioFrames(startM[1]) : 0;
      const clipDurF = durM ? parseRatioFrames(durM[1]) : 0;
      const refM = attrs.match(/\bref="([^"]+)"/);
      const isSilentAsset = Boolean(refM && videoAssetsWithoutAudio.has(refM[1]));
      const nestedStemRe = /<asset-clip\b([^>]*?\blane="-[^>]*?)(?:\/>|>([\s\S]*?)<\/asset-clip>)/g;
      let nsm: RegExpExecArray | null;
      while ((nsm = nestedStemRe.exec(inner)) !== null) {
        const sAttrs = nsm[1];
        const sBody = nsm[2] ?? '';
        const sRefM = sAttrs.match(/\bref="([^"]+)"/);
        const sLaneM = sAttrs.match(/\blane="(-\d+)"/);
        const sRoleM = sAttrs.match(/\baudioRole="([^"]+)"/);
        const sOffM = sAttrs.match(/\boffset="([^"]+)"/);
        const sStartM = sAttrs.match(/\bstart="([^"]+)"/);
        const sDurM = sAttrs.match(/\bduration="([^"]+)"/);
        const sOffF = sOffM ? parseRatioFrames(sOffM[1]) : NaN;
        const sStartF = sStartM ? parseRatioFrames(sStartM[1]) : 0;
        const sDurF = sDurM ? parseRatioFrames(sDurM[1]) : NaN;
        const timelineStartF = Number.isFinite(clipOffF) && Number.isFinite(clipStartF) && Number.isFinite(sOffF)
          ? clipOffF + (sOffF - clipStartF)
          : NaN;
        if (!sOffM || !Number.isFinite(sOffF) || sOffF < 0) {
          errors.push(`FCPXML audio stem <asset-clip ref="${sRefM?.[1] ?? ''}"> invalid offset '${sOffM?.[1] ?? ''}'`);
        }
        const volNodes = [...sBody.matchAll(/<adjust-volume\b([^>]*?)\/?>/g)];
        let stemGainDb = 0;
        if (volNodes.length > 1) {
          errors.push(`FCPXML audio stem <asset-clip ref="${sRefM?.[1] ?? ''}"> contains duplicate <adjust-volume> elements`);
        } else if (volNodes.length === 1) {
          const amtM = volNodes[0][1].match(/\bamount="([+-]?\d+(?:\.\d+)?)dB"/);
          if (!amtM || !Number.isFinite(Number(amtM[1]))) {
            errors.push(`FCPXML audio stem <asset-clip ref="${sRefM?.[1] ?? ''}"> malformed <adjust-volume> '${volNodes[0][0]}'`);
          } else {
            stemGainDb = Number(amtM[1]);
          }
        }
        fcpxmlStemClips.push({
          refId: sRefM?.[1] ?? '',
          lane: sLaneM ? Number(sLaneM[1]) : NaN,
          audioRole: sRoleM ? unescXml(sRoleM[1]) : null,
          offsetF: sOffF,
          timelineStartF,
          startF: sStartF,
          durF: sDurF,
          gainDb: stemGainDb,
          asset: sRefM ? declaredAssets.get(sRefM[1]) : undefined,
        });
      }
      const topLevelMasked = inner.replace(
        /<asset-clip\b[^>]*\blane="-[^>]*\/>|<asset-clip\b[^>]*\blane="-[^>]*>[\s\S]*?<\/asset-clip>/g,
        (m) => ' '.repeat(m.length)
      );
      const volMatch = topLevelMasked.match(/<adjust-volume\b[^>]*>/);
      if (expected.expectMutedVideoAudio === true && !isSilentAsset && (!volMatch || !/amount="-96dB"/.test(volMatch[0]))) {
        errors.push('FCPXML spine <asset-clip> missing <adjust-volume amount="-96dB"/> when audio stems are attached');
      }
      if (expected.expectMutedVideoAudio === false && volMatch && /amount="-96dB"/.test(volMatch[0])) {
        errors.push('FCPXML spine <asset-clip> unexpectedly muted with <adjust-volume amount="-96dB"/>');
      }
      if (volMatch) {
        const volIdx = volMatch.index ?? -1;
        const firstAnchorIdx = inner.search(/<(?:asset-clip\b[^>]*\blane="-|marker\b)/);
        if (firstAnchorIdx >= 0 && volIdx > firstAnchorIdx) {
          errors.push('FCPXML <adjust-volume> must appear before <asset-clip lane="-..."> and <marker> per FCPXML 1.9 DTD');
        }
      }
      const markerRe = /<marker\b([^>]*?)\/>/g;
      let mm: RegExpExecArray | null;
      while ((mm = markerRe.exec(inner)) !== null) {
        const mStartM = mm[1].match(/\bstart="([^"]+)"/);
        const mStartF = mStartM ? parseRatioFrames(mStartM[1]) : NaN;
        if (!Number.isFinite(mStartF) || mStartF < clipStartF || mStartF >= clipStartF + clipDurF) {
          errors.push(`FCPXML <marker> start=${mStartM?.[1] ?? 'N/A'} outside parent clip [${clipStartF}, ${clipStartF + clipDurF})`);
        }
      }
    }
    if (expected.expectMutedVideoAudio === true) {
      const selfCloseRe = /<asset-clip\b([^>]*?)\/>/g;
      let scm: RegExpExecArray | null;
      while ((scm = selfCloseRe.exec(spineXml)) !== null) {
        const scRefM = scm[1].match(/\bref="([^"]+)"/);
        if (!/\blane="-/.test(scm[1]) && !(scRefM && videoAssetsWithoutAudio.has(scRefM[1]))) {
          errors.push('FCPXML self-closing spine <asset-clip> cannot mute embedded audio when audio stems are attached');
        }
      }
    }
  }
  const stemMatches = fcpxml.match(/\blane="-\d+"/g) ?? [];
  if (expected.stemCount !== undefined && stemMatches.length !== expected.stemCount) {
    errors.push(`FCPXML audio stem lane count ${stemMatches.length} != expected ${expected.stemCount}`);
  }
  if (fcpxmlStemClips.length !== allLaneClipCount || fcpxmlStemClips.length !== stemMatches.length) {
    errors.push(`FCPXML audio stem placement/structure mismatch (parsed=${fcpxmlStemClips.length}, laneAttrs=${stemMatches.length})`);
  }

  const edlLines = edl.split(/\r?\n/).map((l) => l.trimEnd());
  const edlVideoEvents: Array<{ line: string; clipName: string | null }> = [];
  const edlAudioEvents: Array<{ line: string; role: string | null; filePath: string | null; gainDb: number }> = [];
  let activeEdlEvent: { kind: 'video'; idx: number } | { kind: 'audio'; idx: number } | null = null;
  for (const line of edlLines) {
    if (/^\d{3}\s+\S+\s+(?:V|B)\s+C\s+/.test(line)) {
      edlVideoEvents.push({ line, clipName: null });
      activeEdlEvent = { kind: 'video', idx: edlVideoEvents.length - 1 };
    } else if (/^\d{3}\s+\S+\s+A\s+C\s+/.test(line)) {
      edlAudioEvents.push({ line, role: null, filePath: null, gainDb: 0 });
      activeEdlEvent = { kind: 'audio', idx: edlAudioEvents.length - 1 };
    } else if (/^\d{3}\s/.test(line)) {
      errors.push(`EDL contains unsupported or malformed event line: '${line}'`);
      activeEdlEvent = null;
    } else if (activeEdlEvent?.kind === 'video') {
      const clipM = line.match(/^\*\s+FROM CLIP NAME: (.+)$/i);
      if (clipM && !edlVideoEvents[activeEdlEvent.idx].clipName) {
        edlVideoEvents[activeEdlEvent.idx].clipName = clipM[1];
      }
    } else if (activeEdlEvent?.kind === 'audio') {
      const stemM = line.match(/^\*\s+AUDIO STEM ROLE: (.+?) \| FILE: ([^|]+?)(?: \| (.+))?$/i);
      if (stemM && !edlAudioEvents[activeEdlEvent.idx].filePath) {
        edlAudioEvents[activeEdlEvent.idx].role = stemM[1];
        edlAudioEvents[activeEdlEvent.idx].filePath = stemM[2];
        const tailClause = stemM[3]?.trim();
        if (tailClause) {
          const gainM = tailClause.match(/^GAIN:\s*([+-]?\d+(?:\.\d+)?)dB$/i);
          if (!gainM || !Number.isFinite(Number(gainM[1]))) {
            errors.push(`EDL audio event #${activeEdlEvent.idx + 1} malformed gain comment '${tailClause}'`);
          } else {
            edlAudioEvents[activeEdlEvent.idx].gainDb = Number(gainM[1]);
          }
        }
      }
    }
  }
  const edlVideoLines = edlVideoEvents.map((e) => e.line);
  if (edlVideoLines.length !== expected.segmentCount) {
    errors.push(`EDL video event count ${edlVideoLines.length} != expected ${expected.segmentCount}`);
  }
  if (Array.isArray(expected.segments) && expected.segments.length !== expected.segmentCount) {
    errors.push(`Expected segments count ${expected.segments.length} != segmentCount ${expected.segmentCount}`);
  }
  if (Array.isArray(expected.expectedVideoTracks) && edlVideoLines.length === expected.expectedVideoTracks.length) {
    for (let i = 0; i < expected.expectedVideoTracks.length; i++) {
      const mTrk = edlVideoLines[i].match(/^\d{3}\s+\S+\s+(V|B)\s+C\s+/);
      const actualTrk = mTrk ? mTrk[1] : null;
      if (actualTrk !== expected.expectedVideoTracks[i]) {
        errors.push(`EDL clip #${i + 1} track '${actualTrk}' != expected '${expected.expectedVideoTracks[i]}'`);
      }
    }
  }
  if (expected.expectMutedVideoAudio === true && edlVideoLines.some((l) => /^\d{3}\s+\S+\s+B\s+C\s+/.test(l))) {
    errors.push('EDL clip unexpectedly retains embedded audio (B track) when video audio should be muted');
  }
  let edlRecCursorF = 0;
  let lastEdlRecOutTc = '';
  for (let i = 0; i < edlVideoEvents.length; i++) {
    const ev = edlVideoEvents[i];
    const parts = ev.line.trim().split(/\s+/);
    if (parts.length < 8) {
      errors.push(`EDL video event #${i + 1} malformed timecode fields`);
      continue;
    }
    const srcInF = smpteToFrames(parts[4], nominalFps);
    const srcOutF = smpteToFrames(parts[5], nominalFps);
    const recInF = smpteToFrames(parts[6], nominalFps);
    const recOutF = smpteToFrames(parts[7], nominalFps);
    if (!Number.isFinite(srcInF) || !Number.isFinite(srcOutF) || !Number.isFinite(recInF) || !Number.isFinite(recOutF)) {
      errors.push(`EDL video event #${i + 1} contains invalid SMPTE timecode`);
      continue;
    }
    if (recOutF <= recInF || srcOutF <= srcInF) {
      errors.push(`EDL video event #${i + 1} must have positive duration (src=${parts[4]}..${parts[5]}, rec=${parts[6]}..${parts[7]})`);
    }
    if ((recOutF - recInF) !== (srcOutF - srcInF)) {
      errors.push(`EDL video event #${i + 1} source duration ${srcOutF - srcInF}f != record duration ${recOutF - recInF}f`);
    }
    if (recInF !== edlRecCursorF) {
      errors.push(`EDL video event #${i + 1} record-in ${parts[6]} (${recInF}f) != expected ${framesToSmpte(edlRecCursorF, nominalFps)} (${edlRecCursorF}f)`);
    }
    if (i < fcpxmlVideoClips.length) {
      const fx = fcpxmlVideoClips[i];
      const fxEndF = Number.isFinite(fx.offF) && Number.isFinite(fx.durF) ? fx.offF + fx.durF : NaN;
      const fxSrcEndF = Number.isFinite(fx.startF) && Number.isFinite(fx.durF) ? fx.startF + fx.durF : NaN;
      if (Number.isFinite(fx.offF) && Number.isFinite(fxEndF) && (recInF !== fx.offF || recOutF !== fxEndF)) {
        errors.push(`Segment #${i + 1} record range mismatch: EDL [${recInF}, ${recOutF}) != FCPXML [${fx.offF}, ${fxEndF})`);
      }
      if (Number.isFinite(fx.startF) && Number.isFinite(fxSrcEndF) && (srcInF !== fx.startF || srcOutF !== fxSrcEndF)) {
        errors.push(`Segment #${i + 1} source range mismatch: EDL [${srcInF}, ${srcOutF}) != FCPXML [${fx.startF}, ${fxSrcEndF})`);
      }
      if (fx.asset && Number.isFinite(fx.asset.durF) && (srcInF < fx.asset.startF || srcOutF > fx.asset.startF + fx.asset.durF)) {
        errors.push(
          `EDL video event #${i + 1} source [${srcInF}, ${srcOutF}) exceeds FCPXML <asset id="${fx.asset.id}"> bounds [${fx.asset.startF}, ${fx.asset.startF + fx.asset.durF})`
        );
      }
      if (ev.clipName && fx.asset?.srcNorm) {
        const edlClipNorm = normalizeNleMediaRef(ev.clipName, false);
        if (edlClipNorm && edlClipNorm !== fx.asset.srcNorm) {
          errors.push(`Segment #${i + 1} media mismatch: FCPXML ref="${fx.refId}" (${fx.asset.srcNorm}) != EDL FROM CLIP NAME (${edlClipNorm})`);
        }
      }
    }
    if (Array.isArray(expected.segments) && i < expected.segments.length) {
      const expSeg = expected.segments[i];
      const expStart = Math.max(0, Math.round(expSeg.startFrame));
      const expEndExcl = Math.max(expStart + 1, Math.round(expSeg.endFrame) + 1);
      const expDur = expEndExcl - expStart;
      const expSrcIn = Math.max(0, Math.round(expSeg.sourceStartFrame ?? 0));
      const expSrcOut = expSrcIn + expDur;
      if (recInF !== expStart || recOutF !== expEndExcl || srcInF !== expSrcIn || srcOutF !== expSrcOut) {
        errors.push(
          `EDL video event #${i + 1} [${srcInF}..${srcOutF} -> ${recInF}..${recOutF}] != manifest segment [${expSrcIn}..${expSrcOut} -> ${expStart}..${expEndExcl}]`
        );
      }
      if (i < fcpxmlVideoClips.length) {
        const fx = fcpxmlVideoClips[i];
        if (fx.offF !== expStart || fx.durF !== expDur || fx.startF !== expSrcIn) {
          errors.push(
            `FCPXML segment #${i + 1} [start=${fx.startF}, off=${fx.offF}, dur=${fx.durF}] != manifest [start=${expSrcIn}, off=${expStart}, dur=${expDur}]`
          );
        }
        if (expSeg.filePath) {
          const expNorm = normalizeNleMediaRef(expSeg.filePath, false);
          if (fx.asset?.srcNorm && fx.asset.srcNorm !== expNorm) {
            errors.push(`FCPXML segment #${i + 1} media '${fx.asset.srcNorm}' != manifest '${expNorm}'`);
          }
          if (!ev.clipName || normalizeNleMediaRef(ev.clipName, false) !== expNorm) {
            errors.push(`EDL video event #${i + 1} FROM CLIP NAME '${ev.clipName ?? ''}' != manifest '${expNorm}'`);
          }
        }
      }
    }
    edlRecCursorF = recOutF;
    lastEdlRecOutTc = parts[7];
  }
  const edlAudioLines = edlAudioEvents.map((e) => e.line);
  if (expected.stemCount !== undefined && edlAudioLines.length !== expected.stemCount) {
    errors.push(`EDL audio event count ${edlAudioLines.length} != expected ${expected.stemCount}`);
  }
  for (let i = 0; i < edlAudioEvents.length; i++) {
    const ev = edlAudioEvents[i];
    const parts = ev.line.trim().split(/\s+/);
    if (parts.length < 8) {
      errors.push(`EDL audio event #${i + 1} malformed timecode fields`);
      continue;
    }
    const srcInF = smpteToFrames(parts[4], nominalFps);
    const srcOutF = smpteToFrames(parts[5], nominalFps);
    const recInF = smpteToFrames(parts[6], nominalFps);
    const recOutF = smpteToFrames(parts[7], nominalFps);
    if (!Number.isFinite(srcInF) || !Number.isFinite(srcOutF) || !Number.isFinite(recInF) || !Number.isFinite(recOutF)) {
      errors.push(`EDL audio event #${i + 1} contains invalid SMPTE timecode`);
      continue;
    }
    if (recOutF <= recInF || srcOutF <= srcInF) {
      errors.push(`EDL audio event #${i + 1} must have positive duration`);
    }
    if ((recOutF - recInF) !== (srcOutF - srcInF)) {
      errors.push(`EDL audio event #${i + 1} source duration ${srcOutF - srcInF}f != record duration ${recOutF - recInF}f`);
    }
    if (srcInF !== 0 || recInF !== 0) {
      errors.push(`EDL audio event #${i + 1} unexpected non-zero start timecode (${parts[4]}/${parts[6]})`);
    }
    if (i < fcpxmlStemClips.length) {
      const fxStem = fcpxmlStemClips[i];
      const expectedLane = -(i + 1);
      if (fxStem.lane !== expectedLane) {
        errors.push(`FCPXML audio stem #${i + 1} lane=${fxStem.lane} != expected ${expectedLane}`);
      }
      if (!Number.isFinite(fxStem.timelineStartF) || fxStem.timelineStartF !== recInF) {
        errors.push(`Audio stem #${i + 1} timeline start mismatch: FCPXML ${fxStem.timelineStartF}f != EDL ${recInF}f`);
      }
      if (Number.isFinite(fxStem.durF) && (recOutF - recInF) !== fxStem.durF) {
        errors.push(`EDL audio event #${i + 1} duration ${recOutF - recInF}f != FCPXML stem duration ${fxStem.durF}f`);
      }
      if (Number.isFinite(fxStem.startF) && srcInF !== fxStem.startF) {
        errors.push(`EDL audio event #${i + 1} source-in ${srcInF}f != FCPXML stem start ${fxStem.startF}f`);
      }
      if (Math.abs(fxStem.gainDb - ev.gainDb) >= 0.001) {
        errors.push(`Audio stem #${i + 1} gain mismatch: FCPXML ${fxStem.gainDb}dB != EDL ${ev.gainDb}dB`);
      }
      if (ev.role && fxStem.audioRole && ev.role !== fxStem.audioRole) {
        errors.push(`Audio stem #${i + 1} role mismatch: FCPXML '${fxStem.audioRole}' != EDL '${ev.role}'`);
      }
      if (ev.filePath && fxStem.asset?.srcNorm) {
        const edlStemNorm = normalizeNleMediaRef(ev.filePath, false);
        if (edlStemNorm && edlStemNorm !== fxStem.asset.srcNorm) {
          errors.push(`Audio stem #${i + 1} media mismatch: FCPXML ref="${fxStem.refId}" (${fxStem.asset.srcNorm}) != EDL FILE (${edlStemNorm})`);
        }
      }
    }
    if (Array.isArray(expected.audioStems) && i < expected.audioStems.length) {
      const st = expected.audioStems[i];
      const clipDurF = st.clipDurationFrames;
      const assetDurF = st.assetDurationFrames;
      if (assetDurF !== undefined && clipDurF > assetDurF) {
        errors.push(`Audio stem '${st.role}' clipDurationFrames ${clipDurF} exceeds assetDurationFrames ${assetDurF}`);
      }
      const expOutTc = framesToSmpte(clipDurF, nominalFps);
      if (parts[5] !== expOutTc || parts[7] !== expOutTc) {
        errors.push(`EDL audio stem '${st.role}' out point (${parts[5]}/${parts[7]}) != expected ${expOutTc}`);
      }
      const expGainRaw = st.gainDb !== undefined && st.gainDb !== null ? Number(st.gainDb) : 0;
      const expGain = Number.isFinite(expGainRaw) && Math.abs(expGainRaw) >= 0.001 ? expGainRaw : 0;
      if (Math.abs(ev.gainDb - expGain) >= 0.001) {
        errors.push(`EDL audio stem '${st.role}' gain ${ev.gainDb}dB != expected ${expGain}dB`);
      }
      if (!ev.role || ev.role !== st.role) {
        errors.push(`EDL audio stem #${i + 1} role '${ev.role ?? ''}' != expected '${st.role}'`);
      }
      if (i < fcpxmlStemClips.length) {
        const fxStem = fcpxmlStemClips[i];
        if (fxStem.audioRole !== st.role) {
          errors.push(`FCPXML audio stem #${i + 1} audioRole '${fxStem.audioRole ?? ''}' != expected '${st.role}'`);
        }
        if (Math.abs(fxStem.gainDb - expGain) >= 0.001) {
          errors.push(`FCPXML audio stem '${st.role}' gain ${fxStem.gainDb}dB != expected ${expGain}dB`);
        }
        if (st.filePath) {
          const expStemNorm = normalizeNleMediaRef(st.filePath, false);
          if (!fxStem.asset?.srcNorm || fxStem.asset.srcNorm !== expStemNorm) {
            errors.push(`FCPXML audio stem '${st.role}' media '${fxStem.asset?.srcNorm ?? ''}' != manifest '${expStemNorm}'`);
          }
          if (!ev.filePath || normalizeNleMediaRef(ev.filePath, false) !== expStemNorm) {
            errors.push(`EDL audio stem '${st.role}' FILE '${ev.filePath ?? ''}' != manifest '${expStemNorm}'`);
          }
        }
      }
    }
  }
  const expectedEndTc = framesToSmpte(expected.totalFrames, nominalFps);
  if (edlVideoLines.length > 0 && (edlRecCursorF !== expected.totalFrames || lastEdlRecOutTc !== expectedEndTc)) {
    errors.push(`EDL final record-out timecode '${lastEdlRecOutTc}' (${edlRecCursorF}f) does not match ${expectedEndTc} (${expected.totalFrames}f)`);
  }
  const edlInvalidLines = edlLines.filter((l) => l.trim().length > 0 && !/^(?:TITLE:|FCM:|\d{3}\s|\*\s)/.test(l));
  if (edlInvalidLines.length > 0) {
    errors.push(`EDL contains ${edlInvalidLines.length} malformed non-comment line(s)`);
  }
  return { ok: errors.length === 0, errors };
}
