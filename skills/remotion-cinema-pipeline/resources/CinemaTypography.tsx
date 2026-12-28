import React from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { fitCaptions, fitTitleBlock, useCinemaFrame } from './CinemaComposition';

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

/**
 * 0. 内置 6 款 SIL OFL 1.1 开源中文艺术字体目录与 8 套 Gate 0 排印预设：
 * 由 init-project.mjs 默认离线拷贝至 public/fonts/ 并自动注册到 FontLoader，零联网开箱即用；
 * 6 款内置字体主司标题/碑铭/海报排印（各预设 titleFontFamily 第一顺位均为内置字体），正文字幕 captionFontFamily 默认采用宿主机系统无衬线黑体栈（若需跨机像素级固定字幕字形，可将开源黑体放入 public/fonts/ 并在 FontLoader 注册）：
 * - 'epic-serif'            ：史诗厚重衬线（内置 ZCOOLXiaoWei 首选，兼顾思源/宋体回退）
 * - 'brush-monument'        ：雄浑毛笔碑铭（内置 MaShanZheng 马善政毛笔楷书）
 * - 'calligraphy-kaiti'     ：清雅楷书人文（内置 MaShanZheng / ZCOOLXiaoWei 首选，兼顾霞鹜文楷）
 * - 'flowing-xingkai'       ：行楷飞白气韵（内置 ZhiMangXing 志莽行书 / LongCang 龙藏体）
 * - 'wild-cursive'          ：狂草泼墨张力（内置 LiuJianMaoCao 钟齐流江毛草 / LongCang）
 * - 'editorial-light-serif' ：国风人文细衬线（内置 ZCOOLXiaoWei 站酷小薇体 / 文化展陈）
 * - 'creative-poster'       ：现代几何创意（内置 ZCOOLQingKeHuangYou 站酷庆科黄油体）
 * - 'modern-geometric-sans' ：现代无衬线数据（内置 ZCOOLQingKeHuangYou 站酷庆科黄油体与无衬线黑体搭配）
 */
export interface BundledArtisticFontMeta {
  family: string;
  file: string;
  label: string;
  category: 'brush' | 'running' | 'cursive' | 'serif' | 'creative-sans';
  license: 'SIL OFL 1.1';
}

export const BUNDLED_ARTISTIC_FONT_CATALOG: readonly BundledArtisticFontMeta[] = [
  { family: 'MaShanZheng', file: 'MaShanZheng-Regular.ttf', label: '马善政毛笔楷书', category: 'brush', license: 'SIL OFL 1.1' },
  { family: 'ZhiMangXing', file: 'ZhiMangXing-Regular.ttf', label: '志莽行书', category: 'running', license: 'SIL OFL 1.1' },
  { family: 'LongCang', file: 'LongCang-Regular.ttf', label: '龙藏行草', category: 'running', license: 'SIL OFL 1.1' },
  { family: 'LiuJianMaoCao', file: 'LiuJianMaoCao-Regular.ttf', label: '钟齐流江毛草', category: 'cursive', license: 'SIL OFL 1.1' },
  { family: 'ZCOOLXiaoWei', file: 'ZCOOLXiaoWei-Regular.ttf', label: '站酷小薇国风衬线', category: 'serif', license: 'SIL OFL 1.1' },
  { family: 'ZCOOLQingKeHuangYou', file: 'ZCOOLQingKeHuangYou-Regular.ttf', label: '站酷庆科黄油现代体', category: 'creative-sans', license: 'SIL OFL 1.1' },
];

export type TypographyPairingPreset =
  | 'epic-serif'
  | 'brush-monument'
  | 'calligraphy-kaiti'
  | 'flowing-xingkai'
  | 'wild-cursive'
  | 'editorial-light-serif'
  | 'creative-poster'
  | 'modern-geometric-sans';

export interface TypographyPairingSpec {
  label: string;
  titleFontFamily: string;
  subtitleFontFamily: string;
  captionFontFamily: string;
  titleWeight: number;
  baseTrackingEm: number;
}

export const TYPOGRAPHY_PAIRING_PRESETS: Record<TypographyPairingPreset, TypographyPairingSpec> = {
  'epic-serif': {
    label: '史诗厚重衬线',
    titleFontFamily: '"ZCOOLXiaoWei", "SourceHanHeavy", "NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif',
    subtitleFontFamily: '"ZCOOLXiaoWei", "NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "Inter", system-ui, sans-serif',
    captionFontFamily: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    titleWeight: 400,
    baseTrackingEm: 0.20,
  },
  'brush-monument': {
    label: '雄浑毛笔碑铭',
    titleFontFamily: '"MaShanZheng", "ZhiMangXing", "Source Han Serif SC", "Songti SC", serif',
    subtitleFontFamily: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", Georgia, serif',
    captionFontFamily: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    titleWeight: 400,
    baseTrackingEm: 0.16,
  },
  'calligraphy-kaiti': {
    label: '清雅楷书人文',
    titleFontFamily: '"MaShanZheng", "ZCOOLXiaoWei", "LXGWWenKai", "STKaitiLocal", "STKaiti", "Kaiti SC", "KaiTi", "NotoSerifSC", serif',
    subtitleFontFamily: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif',
    captionFontFamily: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    titleWeight: 400,
    baseTrackingEm: 0.16,
  },
  'flowing-xingkai': {
    label: '行楷飞白气韵',
    titleFontFamily: '"ZhiMangXing", "LongCang", "MaShanZheng", "LXGWWenKai", "STXingkaiLocal", "STXingkai", "Xingkai SC", "NotoSerifSC", serif',
    subtitleFontFamily: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif',
    captionFontFamily: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    titleWeight: 400,
    baseTrackingEm: 0.14,
  },
  'wild-cursive': {
    label: '狂草泼墨张力',
    titleFontFamily: '"LiuJianMaoCao", "LongCang", "ZhiMangXing", "MaShanZheng", serif',
    subtitleFontFamily: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", serif',
    captionFontFamily: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    titleWeight: 400,
    baseTrackingEm: 0.12,
  },
  'editorial-light-serif': {
    label: '国风人文细衬线',
    titleFontFamily: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "SourceHanSerifCN", "Songti SC", "STSong", Georgia, serif',
    subtitleFontFamily: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "Inter", system-ui, sans-serif',
    captionFontFamily: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    titleWeight: 400,
    baseTrackingEm: 0.15,
  },
  'creative-poster': {
    label: '现代几何创意',
    titleFontFamily: '"ZCOOLQingKeHuangYou", "NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    subtitleFontFamily: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "Inter", system-ui, sans-serif',
    captionFontFamily: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    titleWeight: 400,
    baseTrackingEm: 0.12,
  },
  'modern-geometric-sans': {
    label: '现代几何无衬线',
    titleFontFamily: '"ZCOOLQingKeHuangYou", "NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "Inter", system-ui, sans-serif',
    subtitleFontFamily: '"Inter", "NotoSansSC", "Source Han Sans SC", "PingFang SC", system-ui, sans-serif',
    captionFontFamily: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    titleWeight: 400,
    baseTrackingEm: 0.10,
  },
};

export function getTypographyPairing(preset: TypographyPairingPreset): TypographyPairingSpec {
  return TYPOGRAPHY_PAIRING_PRESETS[preset] ?? TYPOGRAPHY_PAIRING_PRESETS['editorial-light-serif'];
}

/**
 * 1. 电影宽银幕压边遮幅（CinemaLetterbox）：
 * 按目标纵横比（2.39:1 变形宽银幕 / 2.00:1 Univisium / 1.85:1 院线标准）自动计算任意分辨率下的上下黑边，
 * 支持通过 openProgress (0=闭合遮幕, 1=展开至目标画幅) 做片头/片尾动态开合。
 */
export interface CinemaLetterboxProps {
  /** 目标宽银幕纵横比（默认 2.35，竖屏项目可传 0 关闭） */
  aspectRatio?: number;
  /** 开合进度（1 = 正常宽银幕遮幅，0 = 全屏合拢纯黑，默认 1） */
  openProgress?: number;
  color?: string;
  zIndex?: number;
}

export const CinemaLetterbox: React.FC<CinemaLetterboxProps> = ({
  aspectRatio = 2.35,
  openProgress = 1,
  color = '#030406',
  zIndex = 52,
}) => {
  const { width, height } = useVideoConfig();
  if (aspectRatio <= 0 || width <= height) return null;

  const targetActiveH = Math.min(height, width / aspectRatio);
  const baseBarH = Math.max(0, (height - targetActiveH) / 2);
  const open = clamp01(openProgress);
  const barH = Math.round(height * 0.5 - (height * 0.5 - baseBarH) * open);
  if (barH <= 0) return null;

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', zIndex }}>
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: barH, backgroundColor: color }} />
      <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: barH, backgroundColor: color }} />
    </AbsoluteFill>
  );
};

/**
 * 2. 无框电影标题与章节导视卡（CinemaTitle）：
 * 拒绝廉价矩形底框与重阴影，采用光学拉焦（blur + tracking 呼吸舒展）入场，自动适配深色与亮底画幅。
 */
export interface CinemaTitleProps {
  title: string;
  subtitle?: string;
  eyebrow?: string;
  startSec: number;
  endSec: number;
  inDur?: number;
  outDur?: number;
  align?: 'center' | 'left' | 'bottom-left';
  tone?: 'dark-bg' | 'light-bg';
  accentColor?: string;
  /** 可选一键字体排印组合预设（未显式传入 fontFamily / subtitleFontFamily 时自动生效，便于 Gate 0 多套字体样图比选） */
  fontPreset?: TypographyPairingPreset;
  fontFamily?: string;
  subtitleFontFamily?: string;
  sizeScale?: number;
  zIndex?: number;
}

export const CinemaTitle: React.FC<CinemaTitleProps> = ({
  title,
  subtitle,
  eyebrow,
  startSec,
  endSec,
  inDur = 0.85,
  outDur = 0.65,
  align = 'center',
  tone = 'dark-bg',
  accentColor,
  fontPreset,
  fontFamily,
  subtitleFontFamily,
  sizeScale = 1,
  zIndex = 56,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const layout = useCinemaFrame();
  const sec = frame / fps;

  if (sec < startSec - 0.05 || sec > endSec + 0.05) return null;

  const pIn = inDur > 0 ? easeOutCubic((sec - startSec) / inDur) : 1;
  const pOut = outDur > 0 ? easeOutCubic((endSec - sec) / outDur) : 1;
  const op = Math.min(pIn, pOut);
  if (op <= 0.005) return null;

  const pairing = getTypographyPairing(fontPreset ?? 'editorial-light-serif');
  const resolvedFont = fontFamily ?? pairing.titleFontFamily;
  const resolvedSubFont = subtitleFontFamily ?? pairing.subtitleFontFamily;
  const titleWeight = fontPreset ? pairing.titleWeight : 500;
  const baseTrack = fontPreset ? pairing.baseTrackingEm : 0.14;

  const resScale = (layout?.scale ?? Math.min(width / 1920, height / 1080)) * sizeScale;
  const fonts = layout && fitTitleBlock({title, eyebrow, subtitle}, layout.heading, resScale);
  if (layout) align = layout.align;
  const blurPx = (1 - pIn) * 10 + (1 - pOut) * 6;
  const driftY = (1 - pIn) * 16 * resScale - (1 - pOut) * 8 * resScale;
  const trackingEm = baseTrack + 0.06 * pIn;

  const isDark = tone === 'dark-bg';
  const mainCol = isDark ? 'rgba(248, 246, 240, 0.96)' : 'rgba(22, 26, 34, 0.94)';
  const subCol = isDark ? 'rgba(226, 224, 218, 0.78)' : 'rgba(54, 60, 72, 0.78)';
  const accent = accentColor ?? (isDark ? 'rgba(232, 198, 134, 0.85)' : 'rgba(138, 102, 54, 0.85)');
  const shadow = isDark ? '0 4px 26px rgba(0, 0, 0, 0.55)' : '0 2px 16px rgba(255, 255, 255, 0.45)';

  const justifyContent = align === 'bottom-left' ? 'flex-end' : 'center';
  const alignItems = align === 'center' ? 'center' : 'flex-start';
  const textAlign = align === 'center' ? 'center' : 'left';
  const padX = Math.round(96 * resScale);
  const padBottom = align === 'bottom-left' ? Math.round(215 * resScale) : 0;

  return (
    <AbsoluteFill
      style={{
        pointerEvents: 'none',
        zIndex,
        display: 'flex',
        flexDirection: 'column',
        justifyContent,
        alignItems,
        paddingLeft: padX,
        paddingRight: padX,
        paddingBottom: padBottom,
        ...(layout && { ...layout.heading, paddingLeft: 0, paddingRight: 0, paddingBottom: 0 }),
      }}
    >
      <div
        data-cinema-role="title"
        style={{
          opacity: op,
          textAlign,
          maxWidth: layout ? '100%' : align === 'center' ? '88%' : '52%',
          ...(layout && { width: '100%', overflowWrap: 'anywhere', textWrap: 'balance' }),
          transform: `translate3d(0, ${driftY.toFixed(1)}px, 0)`,
          filter: blurPx > 0.15 ? `blur(${blurPx.toFixed(2)}px)` : undefined,
        }}
      >
        {eyebrow && (
          <div
            style={{
              fontFamily: resolvedSubFont,
              fontSize: fonts?.eyebrow ?? Math.round(20 * resScale),
              lineHeight: fonts ? 1.4 : undefined,
              letterSpacing: '0.32em',
              paddingLeft: align === 'center' ? '0.32em' : undefined,
              textTransform: 'uppercase',
              color: accent,
              marginBottom: fonts?.gap ?? Math.round(14 * resScale),
              fontWeight: 500,
            }}
          >
            {eyebrow}
          </div>
        )}
        <div
          style={{
            fontFamily: resolvedFont,
            fontSize: fonts?.title ?? Math.round((align === 'center' ? 74 : 60) * resScale),
            fontWeight: titleWeight,
            fontSynthesis: 'none',
            lineHeight: 1.24,
            letterSpacing: `${trackingEm.toFixed(3)}em`,
            paddingLeft: align === 'center' ? `${trackingEm.toFixed(3)}em` : undefined,
            color: mainCol,
            textShadow: shadow,
          }}
        >
          {title}
        </div>
        {subtitle && (
          <div
            style={{
              fontFamily: resolvedSubFont,
              fontSize: fonts?.subtitle ?? Math.round(26 * resScale),
              fontWeight: 300,
              lineHeight: 1.55,
              letterSpacing: '0.16em',
              paddingLeft: align === 'center' ? '0.16em' : undefined,
              color: subCol,
              marginTop: fonts?.gap ?? Math.round(18 * resScale),
              textShadow: shadow,
            }}
          >
            {subtitle}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
};

/**
 * 3. 安全区时间码电影字幕引擎（CinemaSubtitles）：
 * - 内置底部安全区防遮挡（默认距底 92px，与 2.35:1 宽银幕压边和主体脚部安全距完美衔接）；
 * - 极柔边底部渐变托底仅在有台词时显现，支持单语与中英双语、多分辨率自适应。
 */
export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
  secondaryText?: string;
  /** 可选发言人角色名（主画面默认不渲染，主要供无障碍 subtitles.sdh.srt 导出或显式开启时使用） */
  speaker?: string;
  /** 是否在正片主画面字幕前渲染彩色角色徽标（默认不传或 false，电影/纪实正片须保持纯净无标签字幕；仅用户明确要求时传 true） */
  showSpeaker?: boolean;
}

export interface SpeakerBadgeStyle {
  color: string;
  bg: string;
  border: string;
}

const DEFAULT_SPEAKER_BADGE_PALETTE: readonly SpeakerBadgeStyle[] = [
  { color: '#F5CA78', bg: 'rgba(245, 202, 120, 0.14)', border: 'rgba(245, 202, 120, 0.44)' },
  { color: '#DFBE94', bg: 'rgba(223, 190, 148, 0.13)', border: 'rgba(223, 190, 148, 0.38)' },
  { color: '#9ECBC0', bg: 'rgba(158, 203, 192, 0.13)', border: 'rgba(158, 203, 192, 0.40)' },
  { color: '#F3A272', bg: 'rgba(243, 162, 114, 0.14)', border: 'rgba(243, 162, 114, 0.44)' },
  { color: '#C2D4EE', bg: 'rgba(194, 212, 238, 0.13)', border: 'rgba(194, 212, 238, 0.40)' },
  { color: '#F08076', bg: 'rgba(240, 128, 118, 0.15)', border: 'rgba(240, 128, 118, 0.46)' },
];

function pickSpeakerBadgeStyle(
  speaker: string,
  custom?: Record<string, SpeakerBadgeStyle>
): SpeakerBadgeStyle {
  if (custom && Object.prototype.hasOwnProperty.call(custom, speaker)) {
    return custom[speaker];
  }
  let hash = 0;
  for (let i = 0; i < speaker.length; i++) {
    hash = (hash * 31 + speaker.charCodeAt(i)) >>> 0;
  }
  return DEFAULT_SPEAKER_BADGE_PALETTE[hash % DEFAULT_SPEAKER_BADGE_PALETTE.length];
}

export interface CinemaSubtitlesProps {
  cues: readonly SubtitleCue[];
  tone?: 'dark-bg' | 'light-bg';
  /** 1080p 基准下的底部安全距（横屏默认 92px，9:16 竖屏未显式传参时自动抬高至画幅 22.5% 避让底栏） */
  bottomSafePx?: number;
  /** 可选一键字体排印组合预设（未显式传 fontFamily 时自动采用对应字幕字体栈） */
  fontPreset?: TypographyPairingPreset;
  fontFamily?: string;
  secondaryFontFamily?: string;
  /** 可选自定义角色名→徽标配色表（仅在显式开启 cue.showSpeaker=true 时按角色名确定性分配色调） */
  speakerStyles?: Record<string, SpeakerBadgeStyle>;
  maxWidthPct?: number;
  zIndex?: number;
}

export const CinemaSubtitles: React.FC<CinemaSubtitlesProps> = ({
  cues,
  tone = 'dark-bg',
  bottomSafePx,
  fontPreset,
  fontFamily,
  secondaryFontFamily = '"Inter", "Helvetica Neue", sans-serif',
  speakerStyles,
  maxWidthPct,
  zIndex = 58,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const layout = useCinemaFrame();
  const sec = frame / fps;
  const resolvedFont = fontFamily ?? getTypographyPairing(fontPreset ?? 'editorial-light-serif').captionFontFamily;

  let active: SubtitleCue | null = null;
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (sec >= c.startSec && sec <= c.endSec) {
      active = c;
      break;
    }
  }
  if (!active) return null;

  const fade = 0.18;
  const op = Math.min(clamp01((sec - active.startSec) / fade), clamp01((active.endSec - sec) / fade));
  if (op <= 0.005) return null;

  const resScale = layout?.scale ?? Math.min(width / 1920, height / 1080);
  const isPortrait = height > width;
  const bottom = layout ? height - layout.captions.top - layout.captions.height : 0;
  const resolvedBottomPx = layout
    ? Math.min(bottom + Math.round(layout.captions.height * .25), Math.max(bottom, Math.round((bottomSafePx ?? 0) * resScale))) :
    bottomSafePx !== undefined
      ? Math.round(bottomSafePx * resScale)
      : isPortrait
        ? Math.round(height * 0.225)
        : Math.round(92 * resScale);
  const resolvedMaxWidthPct = layout ? 100 * layout.captions.width / width : maxWidthPct ?? (isPortrait ? 84 : 76);
  const badgeText = active.showSpeaker && active.speaker ? active.speaker + '　　' : '';
  const fonts = layout && fitCaptions(badgeText + active.text, active.secondaryText, {
    ...layout.captions, height: layout.captions.height - (resolvedBottomPx - bottom),
  }, resScale);
  const scrimHeight = Math.max(Math.round(210 * resScale), resolvedBottomPx + Math.round(135 * resScale));

  const isDark = tone === 'dark-bg';
  const primaryCol = isDark ? 'rgba(248, 246, 242, 0.96)' : 'rgba(18, 22, 28, 0.95)';
  const secondaryCol = isDark ? 'rgba(218, 220, 224, 0.80)' : 'rgba(48, 54, 66, 0.80)';
  const shadow = isDark
    ? '0 2px 12px rgba(0, 0, 0, 0.88), 0 0 24px rgba(0, 0, 0, 0.55)'
    : '0 1px 10px rgba(255, 255, 255, 0.85)';

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', zIndex }}>
      {/* 仅在台词活跃时淡入的极柔边缘渐变托底，提升高亮画面字幕可读性且无生硬黑条 */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: scrimHeight,
          opacity: op * 0.82,
          background: isDark
            ? 'linear-gradient(180deg, rgba(4,5,8,0) 0%, rgba(4,5,8,0.48) 65%, rgba(4,5,8,0.72) 100%)'
            : 'linear-gradient(180deg, rgba(246,243,237,0) 0%, rgba(246,243,237,0.52) 68%, rgba(246,243,237,0.78) 100%)',
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: layout ? layout.captions.left + layout.captions.width / 2 : '50%',
          bottom: resolvedBottomPx,
          transform: 'translateX(-50%)',
          width: `${resolvedMaxWidthPct}%`,
          textAlign: 'center',
          opacity: op,
        }}
      >
        <div
          data-cinema-role="subtitle"
          data-cinema-start={active.startSec}
          data-cinema-end={active.endSec}
          style={{
            fontFamily: resolvedFont,
            fontSize: fonts?.primary ?? Math.round(34 * resScale),
            fontWeight: 400,
            lineHeight: 1.45,
            letterSpacing: '0.06em',
            lineBreak: 'strict',
            wordBreak: layout ? 'normal' : 'keep-all',
            overflowWrap: 'anywhere',
            textWrap: 'balance',
            color: primaryCol,
            textShadow: shadow,
          }}
        >
          {active.showSpeaker && active.speaker && (() => {
            const badge = pickSpeakerBadgeStyle(active.speaker, speakerStyles);
            return (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  verticalAlign: 'middle',
                  fontFamily: '"NotoSansSC", sans-serif',
                  fontSize: fonts ? '.68em' : Math.round(23 * resScale),
                  fontWeight: 600,
                  lineHeight: 1.15,
                  letterSpacing: '0.08em',
                  color: badge.color,
                  backgroundColor: badge.bg,
                  border: `1px solid ${badge.border}`,
                  borderLeft: `${Math.max(2, Math.round(3 * resScale))}px solid ${badge.color}`,
                  padding: `${Math.round(3 * resScale)}px ${Math.round(12 * resScale)}px`,
                  marginRight: Math.round(14 * resScale),
                  borderRadius: Math.round(5 * resScale),
                  transform: `translateY(${Math.round(-2 * resScale)}px)`,
                  textShadow: 'none',
                }}
              >
                {active.speaker}
              </span>
            );
          })()}
          {active.text}
        </div>
        {active.secondaryText && (
          <div
            data-cinema-role="secondary"
            data-cinema-start={active.startSec}
            data-cinema-end={active.endSec}
            style={{
              fontFamily: secondaryFontFamily,
              fontSize: fonts?.translation ?? Math.round(21 * resScale),
              fontWeight: 300,
              lineHeight: 1.4,
              letterSpacing: '0.04em',
              lineBreak: 'strict',
              wordBreak: 'normal',
              overflowWrap: 'break-word',
              textWrap: 'balance',
              color: secondaryCol,
              marginTop: fonts?.gap ?? Math.round(6 * resScale),
              textShadow: shadow,
            }}
          >
            {active.secondaryText}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
};

export interface TypographyComparisonCardProps {
  /** 待并排展示对比的排印预设键列表（默认展示 4 套代表性流派） */
  presets?: readonly TypographyPairingPreset[];
  /** 主标题样字文案 */
  sampleTitle?: string;
  /** 尾屏署名样字文案 */
  sampleCredit?: string;
  tone?: 'dark-bg' | 'light-bg';
  accentColor?: string;
  zIndex?: number;
}

/**
 * 4. 多流派字体排印对比样卡（TypographyComparisonCard）：
 * 用于 Gate 0 定调阶段同帧直观预览不同「主标题 + 尾屏署名」字库组合的笔画质感与疏朗度。
 */
export const TypographyComparisonCard: React.FC<TypographyComparisonCardProps> = ({
  presets = ['epic-serif', 'brush-monument', 'flowing-xingkai', 'modern-geometric-sans'],
  sampleTitle = '山河长卷·序章',
  sampleCredit = '制作 · 影像工作室',
  tone = 'dark-bg',
  accentColor,
  zIndex = 60,
}) => {
  const { width, height } = useVideoConfig();
  const resScale = Math.min(width / 1920, height / 1080);
  const isDark = tone === 'dark-bg';
  const bg = isDark ? 'rgba(10, 12, 18, 0.94)' : 'rgba(246, 243, 236, 0.96)';
  const fg = isDark ? '#F5F1E8' : '#181C24';
  const subFg = isDark ? 'rgba(218, 214, 206, 0.78)' : 'rgba(62, 68, 80, 0.80)';
  const accent = accentColor ?? (isDark ? '#E4B76C' : '#B6422C');
  const cols = height > width ? 1 : Math.min(2, Math.max(1, presets.length));

  return (
    <AbsoluteFill
      style={{
        backgroundColor: bg,
        padding: Math.round(56 * resScale),
        zIndex,
        display: 'grid',
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gap: Math.round(28 * resScale),
        alignContent: 'center',
      }}
    >
      {presets.map((presetId, idx) => {
        const spec = getTypographyPairing(presetId);
        return (
          <div
            key={`${presetId}-${idx}`}
            style={{
              padding: `${Math.round(28 * resScale)}px ${Math.round(32 * resScale)}px`,
              borderLeft: `2px solid ${accent}`,
              background: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)',
            }}
          >
            <div
              style={{
                fontFamily: spec.captionFontFamily,
                fontSize: Math.round(16 * resScale),
                letterSpacing: '0.18em',
                color: accent,
                marginBottom: Math.round(10 * resScale),
              }}
            >
              {presetId} · {spec.label}
            </div>
            <div
              style={{
                fontFamily: spec.titleFontFamily,
                fontWeight: spec.titleWeight,
                fontSynthesis: 'none',
                fontSize: Math.round(46 * resScale),
                letterSpacing: `${spec.baseTrackingEm}em`,
                color: fg,
                lineHeight: 1.25,
                marginBottom: Math.round(10 * resScale),
              }}
            >
              {sampleTitle}
            </div>
            <div
              style={{
                fontFamily: spec.subtitleFontFamily,
                fontSize: Math.round(22 * resScale),
                letterSpacing: '0.14em',
                color: subFg,
              }}
            >
              {sampleCredit}
            </div>
          </div>
        );
      })}
    </AbsoluteFill>
  );
};
