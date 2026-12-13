import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';

/**
 * 纯码影业 · 无框电影叙事版式与强调积木库（EditorialOverlays v3.6）
 * 100% 自包含（零外部或兄弟模块依赖），支持 1080p / 4K / 9:16 竖屏自适应与深浅自由配色：
 * - <CinemaSealBadge>       ：通用东方方印/角章（1-4 字自动单双列排布）
 * - <MetallicSheenTitle>    ：光学拉焦 + 金属/高光扫字主标题
 * - <EngravedPlaque>        ：掠射聚光灯逐字阴刻/浮雕铭文展板
 * - <FramelessContrastStat> ：无框柔光托底强反差核心数据/人物定调卡
 * - <VerticalScrollColumns> ：竖排错峰引文/诗卷列（vertical-rl）
 * - <ThreePillarTakeaways>  ：无框极细竖线分隔的三栏要点归纳柱
 */

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function safeSpan(a: number, b: number): [number, number] {
  return b > a + 0.02 ? [a, b] : [a, a + 0.02];
}

export interface CinemaSealBadgeProps {
  text: string;
  size?: number;
  color?: string;
  backdropColor?: string;
  fontFamily?: string;
  opacity?: number;
}

export const CinemaSealBadge: React.FC<CinemaSealBadgeProps> = ({
  text,
  size = 54,
  color = '#D64236',
  backdropColor = 'rgba(182, 34, 28, 0.16)',
  fontFamily = '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif',
  opacity = 0.9,
}) => {
  const chars = Array.from<string>(text).slice(0, 4);
  return (
    <div
      style={{
        width: size,
        height: size,
        border: `2px solid ${color}`,
        borderRadius: Math.max(3, Math.round(size * 0.08)),
        backgroundColor: backdropColor,
        display: 'grid',
        gridTemplateColumns: chars.length > 2 ? '1fr 1fr' : '1fr',
        alignItems: 'center',
        justifyItems: 'center',
        padding: Math.max(2, Math.round(size * 0.06)),
        opacity,
        boxSizing: 'border-box',
      }}
    >
      {chars.map((c: string, i: number) => (
        <span
          key={i}
          style={{
            fontFamily,
            fontSize: chars.length > 2 ? size * 0.34 : size * 0.42,
            lineHeight: 1.05,
            fontWeight: 700,
            fontSynthesis: 'none',
            color,
          }}
        >
          {c}
        </span>
      ))}
    </div>
  );
};

export type EditorialFontPreset =
  | 'epic-serif'
  | 'brush-monument'
  | 'calligraphy-kaiti'
  | 'flowing-xingkai'
  | 'wild-cursive'
  | 'editorial-light-serif'
  | 'creative-poster'
  | 'modern-geometric-sans';

const EDITORIAL_FONT_PRESETS: Record<EditorialFontPreset, { title: string; sub: string; weight: number }> = {
  'epic-serif': {
    title: '"ZCOOLXiaoWei", "SourceHanHeavy", "NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif',
    sub: '"ZCOOLXiaoWei", "NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    weight: 400,
  },
  'brush-monument': {
    title: '"MaShanZheng", "ZhiMangXing", "Source Han Serif SC", "Songti SC", serif',
    sub: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", serif',
    weight: 400,
  },
  'calligraphy-kaiti': {
    title: '"MaShanZheng", "ZCOOLXiaoWei", "LXGWWenKai", "STKaitiLocal", "STKaiti", "Kaiti SC", "KaiTi", "NotoSerifSC", serif',
    sub: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", serif',
    weight: 400,
  },
  'flowing-xingkai': {
    title: '"ZhiMangXing", "LongCang", "MaShanZheng", "STXingkaiLocal", "STXingkai", "Xingkai SC", "NotoSerifSC", serif',
    sub: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", serif',
    weight: 400,
  },
  'wild-cursive': {
    title: '"LiuJianMaoCao", "LongCang", "ZhiMangXing", "MaShanZheng", serif',
    sub: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", serif',
    weight: 400,
  },
  'editorial-light-serif': {
    title: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif',
    sub: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    weight: 400,
  },
  'creative-poster': {
    title: '"ZCOOLQingKeHuangYou", "NotoSansSC", "Source Han Sans SC", "PingFang SC", sans-serif',
    sub: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    weight: 400,
  },
  'modern-geometric-sans': {
    title: '"ZCOOLQingKeHuangYou", "NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "Inter", system-ui, sans-serif',
    sub: '"Inter", "NotoSansSC", "Source Han Sans SC", "PingFang SC", sans-serif',
    weight: 400,
  },
};

export interface MetallicSheenTitleProps {
  title: string;
  eyebrow?: string;
  subtitle?: string;
  sealText?: string;
  align?: 'center' | 'left';
  startSec: number;
  endSec: number;
  accentColor?: string;
  sheenColors?: readonly [string, string, string];
  fontPreset?: EditorialFontPreset;
  fontFamily?: string;
  subtitleFontFamily?: string;
  sizeScale?: number;
  zIndex?: number;
}

export const MetallicSheenTitle: React.FC<MetallicSheenTitleProps> = ({
  title,
  eyebrow,
  subtitle,
  sealText,
  align = 'center',
  startSec,
  endSec,
  accentColor = '#E6B87A',
  sheenColors = ['#EAE2D3', '#FFFFFF', '#DFCFAF'],
  fontPreset,
  fontFamily,
  subtitleFontFamily,
  sizeScale = 1,
  zIndex = 42,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;

  if (sec < startSec - 0.1 || sec > endSec + 0.1) return null;

  const presetSpec = fontPreset ? EDITORIAL_FONT_PRESETS[fontPreset] : null;
  const resolvedFont =
    fontFamily ?? presetSpec?.title ?? '"NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif';
  const resolvedSubFont =
    subtitleFontFamily ??
    presetSpec?.sub ??
    '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "Inter", system-ui, sans-serif';
  const titleWeight = presetSpec ? presetSpec.weight : 700;

  const span = Math.max(1.2, endSec - startSec);
  const inEnd = startSec + Math.min(1.1, span * 0.28);
  const outStart = endSec - Math.min(0.9, span * 0.25);

  const op =
    interpolate(sec, safeSpan(startSec, inEnd), [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) *
    interpolate(sec, safeSpan(outStart, endSec), [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  if (op <= 0.005) return null;

  const resScale = Math.min(width / 1920, height / 1080) * sizeScale;
  const tracking = interpolate(sec, safeSpan(startSec, endSec), [0.24, 0.42], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const focusBlur = interpolate(sec, safeSpan(startSec, inEnd), [10, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const sheenPos = interpolate(sec, safeSpan(startSec + 0.35, endSec - 0.35), [-30, 130], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const lineW = interpolate(sec, safeSpan(startSec + 0.2, inEnd + 0.6), [0, 320 * resScale], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const isLeft = align === 'left';
  const effTrack = isLeft ? tracking * 0.52 : tracking;
  return (
    <AbsoluteFill
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: isLeft ? 'flex-start' : 'center',
        justifyContent: 'center',
        paddingLeft: isLeft ? Math.round(96 * resScale) : undefined,
        paddingRight: isLeft ? Math.round(80 * resScale) : undefined,
        opacity: op,
        filter: focusBlur > 0.15 ? `blur(${focusBlur.toFixed(2)}px)` : undefined,
        pointerEvents: 'none',
        zIndex,
        background: isLeft
          ? 'radial-gradient(ellipse 56% 52% at 32% 50%, rgba(5,6,9,0.56) 0%, rgba(5,6,9,0) 76%)'
          : 'radial-gradient(ellipse 64% 48% at 50% 50%, rgba(5,6,9,0.56) 0%, rgba(5,6,9,0) 76%)',
      }}
    >
      {eyebrow && (
        <div style={{ display: 'flex', alignItems: 'center', gap: Math.round(18 * resScale), marginBottom: Math.round(22 * resScale) }}>
          {!isLeft && <div style={{ width: Math.round(52 * resScale), height: 1, background: `linear-gradient(to right, transparent, ${accentColor})` }} />}
          <span
            style={{
              fontFamily: resolvedSubFont,
              fontSize: Math.round(18 * resScale),
              color: 'rgba(242, 236, 224, 0.88)',
              letterSpacing: '0.38em',
              paddingLeft: isLeft ? undefined : '0.38em',
            }}
          >
            {eyebrow}
          </span>
          <div style={{ width: Math.round(52 * resScale), height: 1, background: `linear-gradient(to left, transparent, ${accentColor})` }} />
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: Math.round(24 * resScale), maxWidth: isLeft ? '52%' : '88%', justifyContent: isLeft ? 'flex-start' : 'center' }}>
        <div
          style={{
            fontFamily: resolvedFont,
            fontSize: Math.round((isLeft ? 66 : 112) * resScale),
            fontWeight: titleWeight,
            fontSynthesis: 'none',
            letterSpacing: `${effTrack.toFixed(3)}em`,
            paddingLeft: isLeft ? undefined : `${effTrack.toFixed(3)}em`,
            lineHeight: 1.12,
            backgroundImage: `linear-gradient(108deg, ${sheenColors[0]} ${sheenPos - 26}%, ${sheenColors[1]} ${sheenPos}%, ${sheenColors[2]} ${sheenPos + 26}%)`,
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
            filter: 'drop-shadow(0 8px 28px rgba(0, 0, 0, 0.72))',
            textAlign: isLeft ? 'left' : 'center',
          }}
        >
          {title}
        </div>
        {sealText && <CinemaSealBadge text={sealText} size={Math.round((isLeft ? 48 : 58) * resScale)} color={accentColor} />}
      </div>

      <div
        style={{
          width: lineW,
          height: Math.max(1, Math.round(1.5 * resScale)),
          marginTop: Math.round(22 * resScale),
          background: isLeft
            ? `linear-gradient(to right, ${accentColor}, transparent)`
            : `linear-gradient(to right, transparent, ${accentColor}, transparent)`,
        }}
      />

      {subtitle && (
        <div
          style={{
            marginTop: Math.round(18 * resScale),
            fontFamily: resolvedSubFont,
            fontSize: Math.round(24 * resScale),
            letterSpacing: '0.18em',
            paddingLeft: isLeft ? undefined : '0.18em',
            color: 'rgba(232, 226, 214, 0.78)',
            textShadow: '0 2px 14px rgba(0,0,0,0.85)',
          }}
        >
          {subtitle}
        </div>
      )}
    </AbsoluteFill>
  );
};

export interface EngravedPlaqueProps {
  text: string;
  eyebrow?: string;
  attribution?: string;
  sealText?: string;
  startSec: number;
  endSec: number;
  bgColor?: string;
  accentColor?: string;
  baseRgb?: readonly [number, number, number];
  boostRgb?: readonly [number, number, number];
  fontPreset?: EditorialFontPreset;
  fontFamily?: string;
  subtitleFontFamily?: string;
  zIndex?: number;
}

export const EngravedPlaque: React.FC<EngravedPlaqueProps> = ({
  text,
  eyebrow,
  attribution,
  sealText,
  startSec,
  endSec,
  bgColor = '#090B0E',
  accentColor = 'rgba(220, 194, 146, 0.68)',
  baseRgb = [196, 170, 126],
  boostRgb = [38, 38, 36],
  fontPreset,
  fontFamily,
  subtitleFontFamily,
  zIndex = 25,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;

  if (sec < startSec - 0.1 || sec > endSec + 0.1) return null;

  const presetSpec = fontPreset ? EDITORIAL_FONT_PRESETS[fontPreset] : null;
  const resolvedFont =
    fontFamily ?? presetSpec?.title ?? '"NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif';
  const resolvedSubFont =
    subtitleFontFamily ?? presetSpec?.sub ?? '"NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif';

  const span = Math.max(1.5, endSec - startSec);
  const op =
    interpolate(sec, safeSpan(startSec, startSec + 0.8), [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) *
    interpolate(sec, safeSpan(endSec - 0.9, endSec), [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  if (op <= 0.005) return null;

  const resScale = Math.min(width / 1920, height / 1080);
  const slowPush = interpolate(sec, safeSpan(startSec, endSec), [0.995, 1.04], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const spotNorm = interpolate(sec, safeSpan(startSec, endSec), [0.14, 0.86], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const reveal = interpolate(sec, safeSpan(startSec + 0.4, startSec + span * 0.58), [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const chars = Array.from<string>(text);
  const nChars = chars.length;
  const charDur = nChars <= 1 ? 1 : Math.min(0.42, 1.8 / nChars);
  const fitFactor = nChars > 14 ? 14 / nChars : 1;
  const charPx = Math.round(86 * resScale * fitFactor);

  return (
    <AbsoluteFill
      style={{
        opacity: op,
        backgroundColor: bgColor,
        backgroundImage: `radial-gradient(ellipse 46% 65% at ${Math.round(spotNorm * 100)}% 46%, rgba(255,244,224,0.08) 0%, rgba(0,0,0,0) 72%)`,
        overflow: 'hidden',
        zIndex,
        pointerEvents: 'none',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: Math.round(32 * resScale),
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: Math.round(30 * resScale),
          transform: `scale(${slowPush.toFixed(4)})`,
          maxWidth: '90%',
        }}
      >
        {eyebrow && (
          <div style={{ display: 'flex', alignItems: 'center', gap: Math.round(18 * resScale) }}>
            <div style={{ width: Math.round(52 * resScale), height: 1, background: accentColor }} />
            <span
              style={{
                fontFamily: resolvedSubFont,
                fontSize: Math.round(18 * resScale),
                letterSpacing: '0.46em',
                paddingLeft: '0.46em',
                color: accentColor,
              }}
            >
              {eyebrow}
            </span>
            <div style={{ width: Math.round(52 * resScale), height: 1, background: accentColor }} />
          </div>
        )}

        <div
          style={{
            width: interpolate(sec, safeSpan(startSec + 0.2, startSec + span * 0.35), [0, Math.round(width * 0.78)], {
              extrapolateLeft: 'clamp',
              extrapolateRight: 'clamp',
            }),
            height: 1,
            background: `linear-gradient(to right, transparent, ${accentColor}, transparent)`,
          }}
        />

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: Math.round(3 * resScale) }}>
          {chars.map((ch: string, idx: number) => {
            const threshold = nChars <= 1 ? 0 : (idx / (nChars - 1)) * (1 - charDur);
            const endThresh = nChars <= 1 ? 1 : Math.min(1, threshold + charDur);
            const p =
              nChars <= 1
                ? clamp01(reveal)
                : interpolate(reveal, [threshold, endThresh], [0, 1], {
                    extrapolateLeft: 'clamp',
                    extrapolateRight: 'clamp',
                  });
            const isPunct = ch === '，' || ch === '。' || ch === ',';
            const distToSpot = Math.abs((idx + 0.5) / Math.max(1, nChars) - spotNorm);
            const boost = Math.exp(-distToSpot * distToSpot * 14);
            const rC = Math.min(255, Math.round(baseRgb[0] + boost * boostRgb[0]));
            const gC = Math.min(255, Math.round(baseRgb[1] + boost * boostRgb[1]));
            const bC = Math.min(255, Math.round(baseRgb[2] + boost * boostRgb[2]));
            return (
              <span
                key={idx}
                style={{
                  fontFamily: resolvedFont,
                  fontSize: isPunct ? Math.round(charPx * 0.72) : charPx,
                  width: isPunct ? Math.round(charPx * 0.45) : undefined,
                  lineHeight: 1.1,
                  textAlign: 'center',
                  color: `rgb(${rC}, ${gC}, ${bC})`,
                  opacity: p,
                  transform: `translate3d(0, ${((1 - p) * 8 * resScale).toFixed(1)}px, 0)`,
                  textShadow: '0 -1px 0 rgba(248, 238, 214, 0.32), 0 3px 8px rgba(0, 0, 0, 0.88)',
                }}
              >
                {ch}
              </span>
            );
          })}
          {sealText && (
            <div style={{ marginLeft: Math.round(16 * resScale), opacity: clamp01((reveal - 0.75) * 4) }}>
              <CinemaSealBadge text={sealText} size={Math.round(40 * resScale)} />
            </div>
          )}
        </div>

        <div
          style={{
            width: interpolate(sec, safeSpan(startSec + 0.4, startSec + span * 0.48), [0, Math.round(width * 0.78)], {
              extrapolateLeft: 'clamp',
              extrapolateRight: 'clamp',
            }),
            height: 1,
            background: `linear-gradient(to right, transparent, ${accentColor}, transparent)`,
          }}
        />

        {attribution && (
          <div
            style={{
              fontFamily: resolvedSubFont,
              fontSize: Math.round(18 * resScale),
              letterSpacing: '0.3em',
              paddingLeft: '0.3em',
              color: accentColor,
              opacity: clamp01((reveal - 0.7) * 3.5),
            }}
          >
            {attribution}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
};

export interface FramelessContrastStatProps {
  metric: string;
  headline: string;
  description: string;
  startSec: number;
  endSec: number;
  align?: 'left' | 'right' | 'center';
  topPct?: number;
  tone?: 'dark-bg' | 'light-bg';
  accentColor?: string;
  fontPreset?: EditorialFontPreset;
  fontFamily?: string;
  bodyFontFamily?: string;
  zIndex?: number;
}

export const FramelessContrastStat: React.FC<FramelessContrastStatProps> = ({
  metric,
  headline,
  description,
  startSec,
  endSec,
  align = 'right',
  topPct = 0.2,
  tone = 'dark-bg',
  accentColor,
  fontPreset,
  fontFamily,
  bodyFontFamily,
  zIndex = 26,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;

  if (sec < startSec - 0.1 || sec > endSec + 0.1) return null;

  const presetSpec = fontPreset ? EDITORIAL_FONT_PRESETS[fontPreset] : null;
  const resolvedFont =
    fontFamily ?? presetSpec?.title ?? '"NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif';
  const resolvedBodyFont =
    bodyFontFamily ??
    presetSpec?.sub ??
    '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "Inter", system-ui, sans-serif';
  const metricWeight = presetSpec ? presetSpec.weight : 800;
  const headWeight = presetSpec ? Math.min(700, presetSpec.weight) : 700;

  const op =
    interpolate(sec, safeSpan(startSec, startSec + 0.75), [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) *
    interpolate(sec, safeSpan(endSec - 0.75, endSec), [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  if (op <= 0.005) return null;

  const resScale = Math.min(width / 1920, height / 1080);
  const focusBlur = interpolate(sec, safeSpan(startSec, startSec + 0.7), [8, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const ruleW = interpolate(sec, safeSpan(startSec + 0.15, startSec + 1.1), [0, Math.round(520 * resScale)], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const isDark = tone === 'dark-bg';
  const accent = accentColor ?? (isDark ? '#EC624E' : '#C83E2B');
  const headCol = isDark ? '#F7F1E5' : '#161920';
  const bodyCol = isDark ? 'rgba(244, 238, 228, 0.90)' : 'rgba(42, 48, 58, 0.88)';
  const scrimCol = isDark ? 'rgba(8,10,14,0.64)' : 'rgba(248,245,239,0.72)';

  const posStyle: React.CSSProperties =
    align === 'center'
      ? { left: '50%', transform: 'translateX(-50%)', alignItems: 'center', textAlign: 'center' }
      : align === 'left'
        ? { left: Math.round(96 * resScale), alignItems: 'flex-start', textAlign: 'left' }
        : { right: Math.round(96 * resScale), alignItems: 'flex-start', textAlign: 'left' };

  return (
    <div
      style={{
        position: 'absolute',
        top: Math.round(height * topPct),
        width: Math.min(Math.round(width * 0.82), Math.round(660 * resScale)),
        padding: `${Math.round(24 * resScale)}px ${Math.round(16 * resScale)}px`,
        opacity: op,
        filter: focusBlur > 0.15 ? `blur(${focusBlur.toFixed(2)}px)` : undefined,
        pointerEvents: 'none',
        zIndex,
        display: 'flex',
        flexDirection: 'column',
        gap: Math.round(18 * resScale),
        ...posStyle,
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: `${-Math.round(44 * resScale)}px ${-Math.round(64 * resScale)}px`,
          background: `radial-gradient(ellipse 68% 66% at 50% 50%, ${scrimCol} 0%, rgba(0,0,0,0) 76%)`,
          zIndex: -1,
        }}
      />
      <div style={{ display: 'flex', alignItems: 'baseline', gap: Math.round(20 * resScale), flexWrap: 'wrap' }}>
        <span
          style={{
            fontFamily: resolvedFont,
            fontSize: Math.round(104 * resScale),
            fontWeight: metricWeight,
            fontSynthesis: 'none',
            color: accent,
            lineHeight: 0.92,
            fontVariantNumeric: 'tabular-nums',
            textShadow: isDark ? '0 6px 28px rgba(0,0,0,0.85)' : undefined,
          }}
        >
          {metric}
        </span>
        <span
          style={{
            fontFamily: resolvedFont,
            fontSize: Math.round(34 * resScale),
            fontWeight: headWeight,
            fontSynthesis: 'none',
            color: headCol,
            letterSpacing: '0.14em',
          }}
        >
          {headline}
        </span>
      </div>
      <div
        style={{
          width: ruleW,
          height: Math.max(1, Math.round(1.5 * resScale)),
          background: `linear-gradient(to right, ${accent}, transparent)`,
        }}
      />
      <div
        style={{
          fontFamily: resolvedBodyFont,
          fontSize: Math.round(28 * resScale),
          lineHeight: 1.62,
          color: bodyCol,
          letterSpacing: '0.08em',
        }}
      >
        {description}
      </div>
    </div>
  );
};

export interface VerticalScrollColumn {
  text: string;
  startSec: number;
  highlight?: boolean;
}

export interface VerticalScrollColumnsProps {
  columns: readonly VerticalScrollColumn[];
  sideLabel?: string;
  sealText?: string;
  startSec: number;
  endSec: number;
  tone?: 'dark-bg' | 'light-bg';
  accentColor?: string;
  fontFamily?: string;
  subtitleFontFamily?: string;
  zIndex?: number;
}

export const VerticalScrollColumns: React.FC<VerticalScrollColumnsProps> = ({
  columns,
  sideLabel,
  sealText,
  startSec,
  endSec,
  tone = 'dark-bg',
  accentColor,
  fontFamily = '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif',
  subtitleFontFamily = '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "Inter", system-ui, sans-serif',
  zIndex = 26,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;

  if (sec < startSec - 0.1 || sec > endSec + 0.1) return null;

  const op =
    interpolate(sec, safeSpan(startSec, startSec + 0.85), [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) *
    interpolate(sec, safeSpan(endSec - 0.85, endSec), [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  if (op <= 0.005) return null;

  const resScale = Math.min(width / 1920, height / 1080);
  const availH = Math.round(height * 0.74);
  const maxColChars = Math.max(1, ...columns.map((c) => Array.from(c.text).length));
  const colFontSize = Math.max(
    Math.round(24 * resScale),
    Math.min(Math.round(58 * resScale), Math.floor(availH / (maxColChars * 1.24)))
  );
  const isDark = tone === 'dark-bg';
  const hiCol = accentColor ?? (isDark ? '#FCE6C2' : '#B53B28');
  const normCol = isDark ? '#EFE9DC' : '#1E222A';
  const sideCol = isDark ? 'rgba(222, 214, 198, 0.72)' : 'rgba(72, 76, 86, 0.75)';
  const ruleCol = isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(20, 24, 30, 0.12)';

  return (
    <AbsoluteFill
      style={{
        opacity: op,
        background: isDark
          ? 'linear-gradient(105deg, rgba(8,12,14,0.72) 0%, rgba(8,12,14,0.46) 55%, rgba(8,12,14,0.18) 100%)'
          : 'linear-gradient(105deg, rgba(246,242,234,0.76) 0%, rgba(246,242,234,0.48) 55%, rgba(246,242,234,0.16) 100%)',
        pointerEvents: 'none',
        zIndex,
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: Math.round(height * 0.14),
          left: Math.round(width * 0.085),
          maxHeight: availH,
          display: 'flex',
          gap: Math.round(54 * resScale),
          alignItems: 'flex-start',
        }}
      >
        {(sideLabel || sealText) && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: Math.round(20 * resScale), paddingTop: 10 }}>
            {sideLabel && (
              <div
                style={{
                  writingMode: 'vertical-rl',
                  maxHeight: availH,
                  fontFamily: subtitleFontFamily,
                  fontSize: Math.round(19 * resScale),
                  letterSpacing: '0.4em',
                  color: sideCol,
                  borderLeft: `1px solid ${ruleCol}`,
                  paddingLeft: Math.round(12 * resScale),
                }}
              >
                {sideLabel}
              </div>
            )}
            {sealText && <CinemaSealBadge text={sealText} size={Math.round(48 * resScale)} color={hiCol} />}
          </div>
        )}

        {columns.map((col, idx) => {
          const p = interpolate(sec, [col.startSec, col.startSec + 0.95], [0, 1], {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
          return (
            <div
              key={idx}
              style={{
                writingMode: 'vertical-rl',
                maxHeight: availH,
                fontFamily,
                fontSynthesis: 'none',
                fontSize: colFontSize,
                letterSpacing: '0.2em',
                color: col.highlight ? hiCol : normCol,
                opacity: p,
                transform: `translate3d(0, ${((1 - p) * 22 * resScale).toFixed(1)}px, 0)`,
                textShadow: isDark ? '0 4px 22px rgba(0,0,0,0.88)' : undefined,
                borderRight: `1px solid ${ruleCol}`,
                paddingRight: Math.round(20 * resScale),
              }}
            >
              {col.text}
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

export interface PillarTakeawayItem {
  badge: string;
  title: string;
  subtitle: string;
  startSec: number;
}

export interface ThreePillarTakeawaysProps {
  items: readonly PillarTakeawayItem[];
  startSec: number;
  endSec: number;
  tone?: 'dark-bg' | 'light-bg';
  accentColor?: string;
  fontFamily?: string;
  bodyFontFamily?: string;
  zIndex?: number;
}

export const ThreePillarTakeaways: React.FC<ThreePillarTakeawaysProps> = ({
  items,
  startSec,
  endSec,
  tone = 'dark-bg',
  accentColor = '#D64236',
  fontFamily = '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif',
  bodyFontFamily = '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "Inter", system-ui, sans-serif',
  zIndex = 26,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;

  if (sec < startSec - 0.1 || sec > endSec + 0.1) return null;

  const op =
    interpolate(sec, safeSpan(startSec, startSec + 0.7), [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) *
    interpolate(sec, safeSpan(endSec - 0.75, endSec), [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  if (op <= 0.005) return null;

  const resScale = Math.min(width / 1920, height / 1080);
  const isVertical = height > width;
  const isDark = tone === 'dark-bg';
  const titleCol = isDark ? '#F6F0E4' : '#161920';
  const subCol = isDark ? 'rgba(226, 220, 210, 0.76)' : 'rgba(64, 70, 82, 0.78)';
  const divCol = isDark ? 'rgba(232, 214, 184, 0.22)' : 'rgba(24, 28, 36, 0.14)';
  const scrimCol = isDark ? 'rgba(6,10,14,0.62)' : 'rgba(248,245,239,0.72)';

  return (
    <div
      style={{
        position: 'absolute',
        top: isVertical ? Math.round(height * 0.22) : Math.round(height * 0.27),
        left: Math.round(width * 0.08),
        right: Math.round(width * 0.08),
        display: 'grid',
        gridTemplateColumns: isVertical ? '1fr' : `repeat(${Math.max(1, items.length)}, 1fr)`,
        gap: Math.round((isVertical ? 28 : 56) * resScale),
        opacity: op,
        pointerEvents: 'none',
        zIndex,
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: `${-Math.round(60 * resScale)}px ${-Math.round(90 * resScale)}px`,
          background: `radial-gradient(ellipse 74% 62% at 50% 50%, ${scrimCol} 0%, rgba(0,0,0,0) 76%)`,
          zIndex: -1,
        }}
      />
      {items.map((it, idx) => {
        const p = interpolate(sec, [it.startSec, it.startSec + 0.72], [0, 1], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        });
        const blurPx = (1 - p) * 7;
        return (
          <div
            key={idx}
            style={{
              padding: `${Math.round(18 * resScale)}px ${Math.round(12 * resScale)}px`,
              borderLeft: !isVertical && idx > 0 ? `1px solid ${divCol}` : 'none',
              paddingLeft: !isVertical && idx > 0 ? Math.round(40 * resScale) : Math.round(12 * resScale),
              opacity: p,
              filter: blurPx > 0.15 ? `blur(${blurPx.toFixed(2)}px)` : undefined,
              transform: `translate3d(0, ${((1 - p) * 16 * resScale).toFixed(1)}px, 0)`,
              display: 'flex',
              flexDirection: 'column',
              gap: Math.round(14 * resScale),
            }}
          >
            <CinemaSealBadge text={it.badge} size={Math.round(46 * resScale)} color={accentColor} />
            <div
              style={{
                fontFamily,
                fontSize: Math.round(32 * resScale),
                fontWeight: 700,
                fontSynthesis: 'none',
                color: titleCol,
                letterSpacing: '0.1em',
                textShadow: isDark ? '0 3px 14px rgba(0,0,0,0.86)' : undefined,
              }}
            >
              {it.title}
            </div>
            <div
              style={{
                fontFamily: bodyFontFamily,
                fontSize: Math.round(21 * resScale),
                lineHeight: 1.55,
                color: subCol,
              }}
            >
              {it.subtitle}
            </div>
          </div>
        );
      })}
    </div>
  );
};
