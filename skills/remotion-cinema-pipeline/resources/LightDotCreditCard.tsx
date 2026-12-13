import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AbsoluteFill, continueRender, delayRender, useCurrentFrame, useVideoConfig } from 'remotion';

/** 内置尾屏光点主题：按剧本题材与全片影调自由切换，亦可配合 palette 覆盖任意色值 */
export type CreditThemePreset = 'obsidian-gold' | 'cyber-cyan' | 'minimal-ivory' | 'crimson-noir';

export interface CreditPalette {
  /** 背景中心/中段/边缘 RGB 字符串，格式如 "18, 18, 22" */
  bgInner: string;
  bgMid: string;
  bgOuter: string;
  /** 斜向微光光束 RGB（亮底主题可置浅暖或极低不透明度） */
  beamPrimary: string;
  beamSecondary: string;
  beamPeakOpacity: number;
  /** 分层模式分隔细线 RGB */
  lineRgb: string;
  /** 笔画边缘/高光核心粒子 RGB */
  dotEdgeRgb: string;
  /** 笔画内部填充粒子 RGB */
  dotFillRgb: string;
  /** 稀疏点缀色粒子 RGB（如暖烬、电光紫、朱砂点） */
  dotAccentRgb: string;
  /** 高光星芒光晕内外圈 RGB */
  glintInnerRgb: string;
  glintOuterRgb: string;
  /** 尾部飘散微粒 RGB */
  tailRgb: string;
  /** 背景氛围星点与焦外光斑 RGB */
  starRgb: string;
  starAccentRgb: string;
  bokehInnerRgb: string;
  bokehMidRgb: string;
  bokehOuterRgb: string;
  /** 画布混合模式：深底主题用 'lighter' 实现发光叠加，亮底主题用 'source-over' 实现清雅墨韵/金砂点阵 */
  blendMode: 'lighter' | 'source-over';
  /** 粒子整体不透明度倍率（亮底主题适度增强对比度） */
  dotOpacityBoost: number;
}

const THEME_PALETTES: Record<CreditThemePreset, CreditPalette> = {
  'obsidian-gold': {
    bgInner: '18, 18, 22',
    bgMid: '8, 10, 14',
    bgOuter: '4, 5, 7',
    beamPrimary: '255, 224, 156',
    beamSecondary: '232, 178, 92',
    beamPeakOpacity: 0.048,
    lineRgb: '242, 206, 138',
    dotEdgeRgb: '255, 250, 236',
    dotFillRgb: '244, 206, 134',
    dotAccentRgb: '255, 162, 112',
    glintInnerRgb: '255, 238, 184',
    glintOuterRgb: '244, 188, 92',
    tailRgb: '255, 232, 168',
    starRgb: '255, 244, 212',
    starAccentRgb: '255, 134, 84',
    bokehInnerRgb: '255, 228, 168',
    bokehMidRgb: '242, 194, 114',
    bokehOuterRgb: '220, 158, 72',
    blendMode: 'lighter',
    dotOpacityBoost: 1.0,
  },
  'cyber-cyan': {
    bgInner: '10, 20, 32',
    bgMid: '6, 11, 20',
    bgOuter: '3, 5, 10',
    beamPrimary: '110, 226, 255',
    beamSecondary: '126, 132, 255',
    beamPeakOpacity: 0.055,
    lineRgb: '128, 228, 255',
    dotEdgeRgb: '235, 252, 255',
    dotFillRgb: '104, 212, 248',
    dotAccentRgb: '164, 132, 255',
    glintInnerRgb: '184, 246, 255',
    glintOuterRgb: '82, 182, 255',
    tailRgb: '146, 232, 255',
    starRgb: '214, 244, 255',
    starAccentRgb: '158, 128, 255',
    bokehInnerRgb: '132, 228, 255',
    bokehMidRgb: '96, 168, 248',
    bokehOuterRgb: '124, 102, 240',
    blendMode: 'lighter',
    dotOpacityBoost: 1.0,
  },
  'minimal-ivory': {
    bgInner: '248, 245, 239',
    bgMid: '240, 235, 226',
    bgOuter: '229, 222, 210',
    beamPrimary: '255, 252, 244',
    beamSecondary: '214, 194, 162',
    beamPeakOpacity: 0.14,
    lineRgb: '142, 126, 104',
    dotEdgeRgb: '34, 38, 46',
    dotFillRgb: '78, 84, 96',
    dotAccentRgb: '176, 118, 56',
    glintInnerRgb: '196, 142, 72',
    glintOuterRgb: '196, 142, 72',
    tailRgb: '122, 114, 102',
    starRgb: '138, 130, 118',
    starAccentRgb: '182, 126, 68',
    bokehInnerRgb: '206, 184, 148',
    bokehMidRgb: '196, 174, 140',
    bokehOuterRgb: '188, 168, 136',
    blendMode: 'source-over',
    dotOpacityBoost: 1.15,
  },
  'crimson-noir': {
    bgInner: '26, 12, 15',
    bgMid: '13, 6, 9',
    bgOuter: '5, 3, 5',
    beamPrimary: '255, 134, 112',
    beamSecondary: '196, 56, 66',
    beamPeakOpacity: 0.055,
    lineRgb: '240, 148, 126',
    dotEdgeRgb: '255, 242, 236',
    dotFillRgb: '238, 142, 126',
    dotAccentRgb: '255, 86, 78',
    glintInnerRgb: '255, 198, 176',
    glintOuterRgb: '226, 74, 72',
    tailRgb: '252, 162, 136',
    starRgb: '255, 228, 220',
    starAccentRgb: '255, 82, 74',
    bokehInnerRgb: '255, 152, 128',
    bokehMidRgb: '218, 78, 76',
    bokehOuterRgb: '156, 36, 44',
    blendMode: 'lighter',
    dotOpacityBoost: 1.0,
  },
};

export type CreditTypographyPreset =
  | 'epic-serif'
  | 'brush-monument'
  | 'calligraphy-kaiti'
  | 'flowing-xingkai'
  | 'wild-cursive'
  | 'editorial-light-serif'
  | 'creative-poster'
  | 'modern-geometric-sans';

const CREDIT_FONT_PRESETS: Record<CreditTypographyPreset, { main: string; sub: string }> = {
  'epic-serif': {
    main: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif',
    sub: '"NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", serif',
  },
  'brush-monument': {
    main: '"MaShanZheng", "ZhiMangXing", "Source Han Serif SC", "Songti SC", serif',
    sub: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", serif',
  },
  'calligraphy-kaiti': {
    main: '"MaShanZheng", "ZCOOLXiaoWei", "LXGWWenKai", "STKaitiLocal", "STKaiti", "Kaiti SC", "KaiTi", "NotoSerifSC", serif',
    sub: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", serif',
  },
  'flowing-xingkai': {
    main: '"ZhiMangXing", "LongCang", "MaShanZheng", "STXingkaiLocal", "STXingkai", "Xingkai SC", "NotoSerifSC", serif',
    sub: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", serif',
  },
  'wild-cursive': {
    main: '"LiuJianMaoCao", "LongCang", "ZhiMangXing", "MaShanZheng", serif',
    sub: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", serif',
  },
  'editorial-light-serif': {
    main: '"ZCOOLXiaoWei", "NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif',
    sub: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
  },
  'creative-poster': {
    main: '"ZCOOLQingKeHuangYou", "NotoSansSC", "Source Han Sans SC", "PingFang SC", sans-serif',
    sub: '"NotoSansSC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
  },
  'modern-geometric-sans': {
    main: '"ZCOOLQingKeHuangYou", "NotoSansSC", "Source Han Sans SC", "PingFang SC", "Inter", system-ui, sans-serif',
    sub: '"Inter", "NotoSansSC", "Source Han Sans SC", "PingFang SC", sans-serif',
  },
};

export interface LightDotCreditCardProps {
  /** 主署名文本（如 "制作：XXX" 或分层模式下的署名主体 "XXX"） */
  text: string;
  /** 独立尾屏切入的起始秒数（应接在正片尾帧彻底淡出之后，且该 3-4s 额外尾屏不计入正片时长要求） */
  startSec: number;
  /** 可选淡出结束秒数（若希望尾屏在最后渐黑/渐隐收尾可设置） */
  endSec?: number;
  /** 尾屏结束淡出时长（秒，仅在设置 endSec 时生效，默认 0.55s） */
  fadeOutDur?: number;
  /** 内置配色主题（按全片影调自由选择，默认 'obsidian-gold'） */
  theme?: CreditThemePreset;
  /** 自定义色板覆写项（用于精确匹配任意剧本的专属主色） */
  palette?: Partial<CreditPalette>;
  /** 排版模式：'single' 单行居中光点 | 'layered' 上方极细副标题 + 中央大号光点 */
  layout?: 'single' | 'layered';
  /** 分层模式下的上方副标签（如 "制 作" / "出 品" / "导 演"） */
  subLabel?: string;
  /** 背景模式：'opaque' 独立暗/亮底+星空（默认） | 'transparent' 无缝承接前序实时 3D 星海 */
  backdrop?: 'opaque' | 'transparent';
  /** 可选顶部细线衬眉文字（如 "制作团队" / "联合出品"） */
  eyebrowText?: string;
  /** 可选主署名右侧朱砂方印文字（1–4 字，如 "出品"） */
  sealText?: string;
  /** 可选底部副标题（如 "实践微课作品"） */
  footerText?: string;
  /** 主字底衬极微柔光不透明度（防止细笔画镂空发散；opaque 默认 0，transparent 默认 0.055） */
  underglowOpacity?: number;
  /** 可选与主片字体排印一致的预设名（未传 fontFamily 时生效） */
  fontPreset?: CreditTypographyPreset;
  /** 主字体族名（人文推荐清雅楷书/细衬线，科技推荐极细几何无衬线，避免笨重粗黑体糊团） */
  fontFamily?: string;
  /** 副标签字体族名 */
  subFontFamily?: string;
  /** 主字号（1080p 下单行建议 88-108，分层主名建议 120-140） */
  fontSize?: number;
  /** 字符间距（像素步进，留足呼吸感避免复杂汉字笔画粘连） */
  charPitch?: number;
  /** 旋聚成形基准时长（秒，默认 1.25s；末批粒子约于 1.6s × (coalesceDur/1.25) 停稳） */
  coalesceDur?: number;
  /** 确定性随机种子（保证多线程并发渲染逐帧零闪烁） */
  seed?: number;
  zIndex?: number;
}

interface CreditDot {
  x: number;
  y: number;
  r: number;
  seed: number;
  phase: number;
  order: number;
  isEdge: boolean;
  isAccent: boolean;
  isSubLabel: boolean;
}

const GENERIC_FONT_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'emoji',
  'math',
  'fangsong',
]);

function extractFontFamilies(stack: string): string[] {
  return stack
    .split(',')
    .map((s) => s.replace(/["']/g, '').trim())
    .filter((s) => s.length > 0 && !GENERIC_FONT_FAMILIES.has(s.toLowerCase()));
}

/**
 * 通用多主题独立尾屏光点署名组件（纯码影业标准模板，适用于任意题材与画幅）：
 * - 支持深色发光粒子（lighter）与亮底清雅墨点（source-over）双视觉模式，随剧本影调自由切换；
 * - 通过 delayRender + document.fonts.load 确保 8 路并发渲染严格采样真实已加载字体；
 * - 独立切屏展示，绝不与正片落款杂糅；动态适配 1080p / 4K / 9:16 竖屏与长文案防裁切。
 */
export const LightDotCreditCard: React.FC<LightDotCreditCardProps> = ({
  text,
  startSec,
  endSec,
  fadeOutDur = 0.55,
  theme = 'obsidian-gold',
  palette,
  layout = 'single',
  subLabel = '制作',
  backdrop = 'opaque',
  eyebrowText,
  sealText,
  footerText,
  underglowOpacity,
  fontPreset,
  fontFamily,
  subFontFamily,
  fontSize,
  charPitch,
  coalesceDur = 1.25,
  seed: baseSeed = 20260101,
  zIndex = 65,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;

  const resolvedFontFamily =
    fontFamily ??
    (fontPreset
      ? CREDIT_FONT_PRESETS[fontPreset].main
      : '"ZCOOLXiaoWei", "MaShanZheng", "LXGWWenKai", "STKaitiLocal", "STKaiti", "Kaiti SC", "KaiTi", "STXingkaiLocal", "NotoSerifSC", "Songti SC", serif');
  const resolvedSubFontFamily =
    subFontFamily ??
    (fontPreset
      ? CREDIT_FONT_PRESETS[fontPreset].sub
      : '"NotoSerifSC", "Source Han Serif SC", "Songti SC", "STSong", serif');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [dotsState, setDotsState] = useState<{ items: CreditDot[]; gen: number } | null>(null);
  const samplingGenRef = useRef(0);
  const pendingReleasesRef = useRef<Map<number, () => void>>(new Map());

  const releaseGen = useCallback((genId: number) => {
    const fn = pendingReleasesRef.current.get(genId);
    if (fn) {
      pendingReleasesRef.current.delete(genId);
      fn();
    }
  }, []);

  useEffect(() => {
    const locks = pendingReleasesRef.current;
    return () => {
      for (const fn of Array.from(locks.values())) {
        fn();
      }
      locks.clear();
    };
  }, []);

  const pal: CreditPalette = useMemo(
    () => ({ ...THEME_PALETTES[theme], ...palette }),
    [theme, palette]
  );

  const effectiveText = useMemo(() => {
    if (layout !== 'layered') return text;
    const prefix = subLabel.trim();
    if (!prefix) return text;
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const stripped = text.replace(new RegExp(`^${escaped}\\s*[：:]\\s*`), '').trim();
    return stripped.length > 0 ? stripped : text;
  }, [text, layout, subLabel]);

  // 自适应 1080p / 4K / 9:16 竖屏：以画布尺寸动态缩放，防止非 16:9 画幅拉伸变形或长文案左右裁切
  const resScale = Math.min(width / 1920, height / 1080);
  const baseMainSize = fontSize ?? (layout === 'layered' ? 132 : 96);
  const basePitch = charPitch ?? (layout === 'layered' ? 188 : 114);
  const charCount = Math.max(1, Array.from<string>(effectiveText).length);
  const estSpan = ((charCount - 1) * basePitch + baseMainSize * 1.35) * resScale;
  const fitFactor = estSpan > width * 0.84 ? (width * 0.84) / estSpan : 1;
  const effScale = resScale * fitFactor;
  const mainSize = Math.round(baseMainSize * effScale);
  const pitch = basePitch * effScale;
  const subSize = Math.round(36 * effScale);
  const offH = Math.max(240, Math.round(460 * effScale));
  const hasSeal = Boolean(sealText && sealText.trim().length > 0);
  const cx = width / 2 - (hasSeal ? Math.round(26 * effScale) : 0);
  const cy = height / 2;
  const resolvedUnderglow = underglowOpacity ?? (backdrop === 'transparent' ? 0.055 : 0);

  const mainCharMetrics = useMemo(() => {
    const chars: string[] = Array.from<string>(effectiveText);
    const offsets: number[] = [];
    let cursor = 0;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (i > 0) {
        const prev = chars[i - 1];
        const isNarrow = ch === '：' || ch === ':' || ch === '·' || prev === '：' || prev === ':' || prev === '·';
        cursor += layout === 'layered' ? pitch : isNarrow ? pitch * 0.86 : pitch;
      }
      offsets.push(cursor);
    }
    const totalSpan = offsets.length > 0 ? offsets[offsets.length - 1] : 0;
    return { chars, offsets, totalSpan };
  }, [effectiveText, layout, pitch]);

  useEffect(() => {
    const gen = ++samplingGenRef.current;
    let cancelled = false;
    let released = false;
    const handle = delayRender(`LightDotCreditCard#${gen} font sampling (${effectiveText})`);
    const timer = setTimeout(() => {
      if (!released) {
        console.warn(`[LightDotCreditCard] Font/dot sampling timed out after 5000ms for "${effectiveText}"; continuing render.`);
      }
      releaseOwn();
    }, 5000);

    const releaseOwn = () => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      pendingReleasesRef.current.delete(gen);
      continueRender(handle);
    };
    pendingReleasesRef.current.set(gen, releaseOwn);

    const buildDots = async () => {
      try {
        if (typeof document !== 'undefined' && document.fonts) {
          const mainFamilies = extractFontFamilies(resolvedFontFamily);
          const subFamilies = extractFontFamilies(resolvedSubFontFamily);
          const fontLoads: Promise<FontFace[]>[] = [];
          for (const fam of mainFamilies) {
            fontLoads.push(document.fonts.load(`400 ${mainSize}px "${fam}"`, effectiveText));
          }
          for (const fam of subFamilies) {
            fontLoads.push(document.fonts.load(`300 ${subSize}px "${fam}"`, subLabel));
          }
          await Promise.allSettled([...fontLoads, document.fonts.ready]);
        }
      } catch {
        // Fallback gracefully if Font Loading API unavailable
      }
      if (cancelled) {
        releaseOwn();
        return;
      }

      const W = Math.max(400, Math.round(width * 0.92));
      const H = offH;
      const off = document.createElement('canvas');
      off.width = W;
      off.height = H;
      const ctx = off.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        releaseOwn();
        return;
      }

      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      let splitY = -1;
      const mainChars: string[] = Array.from<string>(effectiveText);

      if (layout === 'layered') {
        splitY = Math.round(H * 0.38);
        const subChars: string[] = Array.from<string>(subLabel);
        ctx.font = `300 ${subSize}px ${resolvedSubFontFamily}`;
        const subPitch = 78 * effScale;
        const subStartX = W / 2 - ((subChars.length - 1) * subPitch) / 2;
        subChars.forEach((ch: string, idx: number) => ctx.fillText(ch, subStartX + idx * subPitch, Math.round(H * 0.255)));

        ctx.font = `400 ${mainSize}px ${resolvedFontFamily}`;
        const mainStartX = W / 2 - ((mainChars.length - 1) * pitch) / 2;
        mainChars.forEach((ch: string, idx: number) => ctx.fillText(ch, mainStartX + idx * pitch, Math.round(H * 0.622)));
      } else {
        ctx.font = `400 ${mainSize}px ${resolvedFontFamily}`;
        const offsets: number[] = [];
        let cursor = 0;
        for (let i = 0; i < mainChars.length; i++) {
          const ch = mainChars[i];
          if (i > 0) {
            const prev = mainChars[i - 1];
            const isNarrow = ch === '：' || ch === ':' || ch === '·' || prev === '：' || prev === ':' || prev === '·';
            cursor += isNarrow ? pitch * 0.86 : pitch;
          }
          offsets.push(cursor);
        }
        const totalSpan = offsets.length > 0 ? offsets[offsets.length - 1] : 0;
        const startX = W / 2 - totalSpan / 2;
        mainChars.forEach((ch: string, idx: number) => ctx.fillText(ch, startX + offsets[idx], H / 2));
      }

      const img = ctx.getImageData(0, 0, W, H).data;
      let seed = baseSeed >>> 0;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };

      const step = Math.max(2, Math.round(2 * resScale));
      const sampled: CreditDot[] = [];
      let minX = W;
      let maxX = 0;

      for (let py = step; py < H - step; py += step) {
        for (let px = step; px < W - step; px += step) {
          const a = img[(py * W + px) * 4 + 3];
          if (a < 105) continue;
          const aL = img[(py * W + (px - step)) * 4 + 3];
          const aR = img[(py * W + (px + step)) * 4 + 3];
          const aU = img[((py - step) * W + px) * 4 + 3];
          const aD = img[((py + step) * W + px) * 4 + 3];
          const isEdge = aL < 85 || aR < 85 || aU < 85 || aD < 85;
          const isSub = splitY > 0 && py < splitY;

          if (!isSub && !isEdge && rand() > 0.56) continue;

          const jit = (isSub ? 0.35 : 0.72) * effScale;
          const gx = cx - W / 2 + px + (rand() - 0.5) * jit;
          const gy = cy - H / 2 + py + (rand() - 0.5) * jit;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          sampled.push({
            x: gx,
            y: gy,
            r: (isSub ? 0.68 + rand() * 0.42 : isEdge ? 0.72 + rand() * 0.62 : 0.62 + rand() * 0.68) * effScale,
            seed: rand(),
            phase: rand() * Math.PI * 2,
            order: 0,
            isEdge,
            isAccent: !isSub && rand() > 0.962,
            isSubLabel: isSub,
          });
        }
      }

      const spanX = Math.max(1, maxX - minX);
      for (let i = 0; i < sampled.length; i++) {
        const localX = sampled[i].x - (cx - W / 2);
        sampled[i].order = Math.max(0, Math.min(1, (localX - minX) / spanX));
      }

      if (!cancelled) {
        // 延后到下方 Canvas2D 绘制 useEffect 完成首帧绘点后再按本代 gen 释放 continueRender，杜绝旧采样任务误释放新锁
        setDotsState({ items: sampled, gen });
      } else {
        releaseOwn();
      }
    };

    buildDots().catch(() => {
      releaseOwn();
    });
    return () => {
      cancelled = true;
      releaseOwn();
    };
  }, [effectiveText, subLabel, layout, resolvedFontFamily, resolvedSubFontFamily, mainSize, subSize, pitch, offH, baseSeed, width, height, cx, cy, resScale, effScale]);

  const cosmosStars = useMemo(() => {
    let seed = (baseSeed ^ 0x5f3759df) >>> 0;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    return Array.from({ length: 420 }, () => {
      const bokeh = rand() < 0.085;
      return {
        x: rand() * width,
        y: rand() * height,
        r: (bokeh ? 8 + rand() * 16 : 0.65 + Math.pow(rand(), 1.8) * 1.9) * resScale,
        bokeh,
        vx: (4 + rand() * 14) * resScale,
        vy: -(3 + rand() * 10) * resScale,
        phase: rand() * Math.PI * 2,
        accent: rand() > 0.94,
      };
    });
  }, [baseSeed, width, height, resScale]);

  useEffect(() => {
    if (!dotsState) return;
    if (dotsState.gen !== samplingGenRef.current) {
      releaseGen(dotsState.gen);
      return;
    }
    const dots = dotsState.items;
    const cvs = canvasRef.current;
    if (!cvs || sec < startSec - 0.1 || (endSec !== undefined && sec > endSec + 0.1)) {
      // 当前帧不在尾屏时间窗（Canvas 未挂载），立即释放本代 delayRender 避免第 0 帧空等超时
      releaseGen(dotsState.gen);
      return;
    }
    const ctx = cvs.getContext('2d');
    if (!ctx) {
      releaseGen(dotsState.gen);
      return;
    }

    ctx.clearRect(0, 0, width, height);
    const local = sec - startSec;
    if (local < 0) {
      releaseGen(dotsState.gen);
      return;
    }

    const screenIn = Math.max(0, Math.min(1, local / 0.55));
    const screenOut =
      endSec !== undefined && fadeOutDur > 0
        ? Math.max(0, Math.min(1, (endSec - sec) / fadeOutDur))
        : 1;
    const masterOp = screenIn * screenOut;
    if (masterOp <= 0.005) {
      releaseGen(dotsState.gen);
      return;
    }

    if (backdrop === 'transparent') {
      const cushion = ctx.createRadialGradient(
        width / 2,
        cy,
        40 * resScale,
        width / 2,
        cy,
        620 * resScale
      );
      cushion.addColorStop(0, `rgba(5, 6, 9, ${(0.34 * masterOp).toFixed(3)})`);
      cushion.addColorStop(0.55, `rgba(5, 6, 9, ${(0.17 * masterOp).toFixed(3)})`);
      cushion.addColorStop(1, 'rgba(5, 6, 9, 0)');
      ctx.fillStyle = cushion;
      ctx.fillRect(0, 0, width, height);
    } else {
      const maxR = Math.hypot(width, height) * 0.56;
      const bgGrad = ctx.createRadialGradient(cx, cy * 0.96, 40 * resScale, cx, cy, maxR);
      bgGrad.addColorStop(0, `rgba(${pal.bgInner}, ${masterOp.toFixed(3)})`);
      bgGrad.addColorStop(0.55, `rgba(${pal.bgMid}, ${masterOp.toFixed(3)})`);
      bgGrad.addColorStop(1, `rgba(${pal.bgOuter}, ${masterOp.toFixed(3)})`);
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);
    }

    ctx.save();
    ctx.globalCompositeOperation = pal.blendMode;

    const beamPeak = backdrop === 'transparent' ? pal.beamPeakOpacity * 0.75 : pal.beamPeakOpacity;
    const beam = ctx.createLinearGradient(width * 0.27, 0, width * 0.70, height);
    beam.addColorStop(0, `rgba(${pal.beamPrimary}, 0)`);
    beam.addColorStop(0.45, `rgba(${pal.beamPrimary}, ${(beamPeak * masterOp).toFixed(3)})`);
    beam.addColorStop(0.60, `rgba(${pal.beamSecondary}, ${(beamPeak * 0.62 * masterOp).toFixed(3)})`);
    beam.addColorStop(1, `rgba(${pal.beamSecondary}, 0)`);
    ctx.fillStyle = beam;
    ctx.fillRect(0, 0, width, height);

    if (layout === 'layered') {
      const lineP = Math.max(0, Math.min(1, (local - 0.15) / 0.85)) * screenOut;
      const lw = 110 * effScale * lineP;
      const ly = cy - offH * 0.14;
      const lg = ctx.createLinearGradient(cx - lw, ly, cx + lw, ly);
      lg.addColorStop(0, `rgba(${pal.lineRgb}, 0)`);
      lg.addColorStop(0.5, `rgba(${pal.lineRgb}, ${(0.48 * lineP).toFixed(3)})`);
      lg.addColorStop(1, `rgba(${pal.lineRgb}, 0)`);
      ctx.fillStyle = lg;
      ctx.fillRect(cx - lw, ly, lw * 2, Math.max(1, resScale));
    }

    const isLight = pal.blendMode === 'source-over';
    if (backdrop !== 'transparent') {
      for (let i = 0; i < cosmosStars.length; i++) {
        const s = cosmosStars[i];
        const px = ((s.x + s.vx * local) % width + width) % width;
        const py = ((s.y + s.vy * local) % height + height) % height;
        const tw = 0.55 + 0.45 * Math.sin(sec * 2.5 + s.phase);
        const baseStarA = s.bokeh ? (isLight ? 0.065 : 0.085) : isLight ? 0.24 : 0.42;
        const a = baseStarA * tw * masterOp;
        if (s.bokeh) {
          const rr = s.r * 2.5;
          const g = ctx.createRadialGradient(px, py, 0, px, py, rr);
          g.addColorStop(0, `rgba(${pal.bokehInnerRgb}, ${(a * 0.72).toFixed(3)})`);
          g.addColorStop(0.35, `rgba(${pal.bokehMidRgb}, ${(a * 0.34).toFixed(3)})`);
          g.addColorStop(0.72, `rgba(${pal.bokehOuterRgb}, ${(a * 0.08).toFixed(3)})`);
          g.addColorStop(1, `rgba(${pal.bokehOuterRgb}, 0)`);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(px, py, rr, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = s.accent
            ? `rgba(${pal.starAccentRgb}, ${a.toFixed(3)})`
            : `rgba(${pal.starRgb}, ${a.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px, py, s.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    const durScale = Math.max(0.5, coalesceDur) / 1.25;
    if (resolvedUnderglow > 0.001) {
      const ugP = Math.max(0, Math.min(1, (local - 0.38 * durScale) / (0.82 * durScale)));
      if (ugP > 0.01) {
        const ugEase = ugP * ugP * (3 - 2 * ugP);
        const ugAlpha = Math.min(0.35, resolvedUnderglow * ugEase * screenOut);
        ctx.save();
        ctx.fillStyle = `rgba(${pal.dotFillRgb}, ${ugAlpha.toFixed(4)})`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `400 ${mainSize}px ${resolvedFontFamily}`;
        const textY = layout === 'layered' ? cy + offH * 0.122 : cy;
        const startX = cx - mainCharMetrics.totalSpan / 2;
        mainCharMetrics.chars.forEach((ch: string, idx: number) => {
          ctx.fillText(ch, startX + mainCharMetrics.offsets[idx], textY);
        });
        ctx.restore();
      }
    }
    for (let i = 0; i < dots.length; i++) {
      const d = dots[i];
      const startAt = ((d.isSubLabel ? 0.05 : 0.14) + d.order * 0.52 + d.seed * 0.16) * durScale;
      const prog = Math.max(0, Math.min(1, (local - startAt) / (0.78 * durScale)));
      if (prog <= 0.005) continue;

      const ease = prog * prog * (3 - 2 * prog);
      const disp = 1 - ease;

      const ang = d.phase + disp * (2.4 + d.seed * 2.0) * (d.seed > 0.5 ? 1 : -1);
      const spread = disp * (24 + d.seed * 88) * effScale;
      const breathX = Math.sin(sec * 1.6 + d.phase) * 0.38 * effScale;
      const breathY = Math.cos(sec * 1.4 + d.phase) * 0.38 * effScale;

      const px = d.x + Math.cos(ang) * spread - disp * 36 * effScale + breathX;
      const py = d.y + Math.sin(ang) * spread * 0.62 + disp * 22 * effScale + breathY;

      const twinkle = 0.76 + 0.24 * Math.sin(sec * 4.0 + d.phase);
      const glint = !d.isSubLabel && d.seed > 0.94 ? 0.55 + 0.45 * Math.sin(sec * 6.2 + d.phase) : 0;
      const baseAlpha = d.isSubLabel ? 0.68 : d.isEdge ? 0.78 : 0.54;
      const alpha = Math.min(1, (baseAlpha + glint * 0.26) * pal.dotOpacityBoost * twinkle * ease * screenOut);

      if (glint > 0.35) {
        const hr = d.r * (4.2 + glint * 2.4);
        const hg = ctx.createRadialGradient(px, py, 0, px, py, hr);
        const haloStrength = isLight ? 0.22 : 0.38;
        if (d.isAccent) {
          hg.addColorStop(0, `rgba(${pal.dotAccentRgb}, ${(alpha * (haloStrength + 0.04)).toFixed(3)})`);
          hg.addColorStop(1, `rgba(${pal.dotAccentRgb}, 0)`);
        } else {
          hg.addColorStop(0, `rgba(${pal.glintInnerRgb}, ${(alpha * haloStrength).toFixed(3)})`);
          hg.addColorStop(1, `rgba(${pal.glintOuterRgb}, 0)`);
        }
        ctx.fillStyle = hg;
        ctx.beginPath();
        ctx.arc(px, py, hr, 0, Math.PI * 2);
        ctx.fill();
      }

      if (!d.isSubLabel && d.isEdge && d.seed > 0.95 && ease > 0.85) {
        const life = (d.seed * 7.3 + sec * 0.26) % 1;
        const tailA = Math.sin(life * Math.PI) * (isLight ? 0.36 : 0.52) * ease * screenOut;
        ctx.fillStyle = `rgba(${pal.tailRgb}, ${tailA.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(
          px + life * 64 * effScale,
          py - life * 24 * effScale + Math.sin(life * 5 + d.phase) * 7 * effScale,
          0.9 * effScale,
          0,
          Math.PI * 2
        );
        ctx.fill();
      }

      if (d.isAccent) {
        ctx.fillStyle = `rgba(${pal.dotAccentRgb}, ${alpha.toFixed(3)})`;
      } else if (d.isEdge || glint > 0.35) {
        ctx.fillStyle = `rgba(${pal.dotEdgeRgb}, ${alpha.toFixed(3)})`;
      } else {
        ctx.fillStyle = `rgba(${pal.dotFillRgb}, ${(alpha * 0.85).toFixed(3)})`;
      }
      ctx.beginPath();
      ctx.arc(px, py, d.r * (0.94 + glint * 0.30), 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
    releaseGen(dotsState.gen);
  }, [dotsState, cosmosStars, pal, sec, startSec, endSec, fadeOutDur, layout, backdrop, coalesceDur, width, height, offH, cx, cy, resScale, effScale, mainSize, resolvedFontFamily, resolvedUnderglow, mainCharMetrics, releaseGen]);

  if (sec < startSec - 0.1 || (endSec !== undefined && sec > endSec + 0.1)) return null;

  const localSec = Math.max(0, sec - startSec);
  const screenOut =
    endSec !== undefined && fadeOutDur > 0
      ? Math.max(0, Math.min(1, (endSec - sec) / fadeOutDur))
      : 1;
  const eyebrowOp = Math.max(0, Math.min(1, (localSec - 0.15) / 0.65)) * screenOut;
  const lineProg = Math.max(0, Math.min(1, (localSec - 0.15) / 0.80));
  const durScale = Math.max(0.5, coalesceDur) / 1.25;
  const eyebrowLineW = 96 * effScale * lineProg * (2 - lineProg);
  const sealP = Math.max(0, Math.min(1, (localSec - 1.25 * durScale) / (0.45 * durScale)));
  const sealEase = sealP * sealP * (3 - 2 * sealP);
  const sealScale = 1.32 - 0.32 * sealEase;
  const sealSize = Math.round(48 * effScale);
  const sealLeft = Math.round(cx + mainCharMetrics.totalSpan / 2 + mainSize * 0.88);
  const sealTop = Math.round((layout === 'layered' ? cy + offH * 0.122 : cy) - sealSize * 0.5);
  const footerP = Math.max(0, Math.min(1, (localSec - 1.15 * durScale) / (0.60 * durScale)));
  const sealChars = sealText ? Array.from<string>(sealText.trim()) : [];

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', zIndex }}>
      <canvas ref={canvasRef} width={width} height={height} style={{ width: '100%', height: '100%', display: 'block' }} />

      {eyebrowText && eyebrowText.trim().length > 0 && (
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: Math.round(cy - (layout === 'layered' ? 208 : 152) * effScale),
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            gap: Math.round(24 * effScale),
            opacity: eyebrowOp,
            whiteSpace: 'nowrap',
          }}
        >
          <div
            style={{
              width: eyebrowLineW,
              height: Math.max(1, 1.5 * effScale),
              background: `linear-gradient(90deg, rgba(${pal.lineRgb}, 0) 0%, rgba(${pal.lineRgb}, 0.72) 100%)`,
            }}
          />
          <div
            style={{
              fontFamily: resolvedSubFontFamily,
              fontSize: Math.round(22 * effScale),
              letterSpacing: '0.48em',
              paddingLeft: '0.48em',
              color: `rgb(${pal.lineRgb})`,
              textShadow: isLightBgTheme(pal) ? 'none' : '0 2px 14px rgba(0, 0, 0, 0.92)',
            }}
          >
            {eyebrowText}
          </div>
          <div
            style={{
              width: eyebrowLineW,
              height: Math.max(1, 1.5 * effScale),
              background: `linear-gradient(90deg, rgba(${pal.lineRgb}, 0.72) 0%, rgba(${pal.lineRgb}, 0) 100%)`,
            }}
          />
        </div>
      )}

      {sealChars.length > 0 && (
        <div
          style={{
            position: 'absolute',
            left: sealLeft,
            top: sealTop,
            width: sealSize,
            height: sealSize,
            border: `${Math.max(1.5, 2.2 * effScale).toFixed(1)}px solid #C63228`,
            borderRadius: Math.max(2, Math.round(4 * effScale)),
            backgroundColor: 'rgba(176, 34, 26, 0.20)',
            display: 'grid',
            gridTemplateColumns: sealChars.length > 2 ? '1fr 1fr' : '1fr',
            alignItems: 'center',
            justifyItems: 'center',
            padding: Math.max(2, Math.round(3 * effScale)),
            opacity: sealP * screenOut * 0.92,
            transform: `scale(${sealScale.toFixed(3)})`,
            boxShadow: '0 0 18px rgba(198, 50, 40, 0.36)',
          }}
        >
          {sealChars.map((ch: string, idx: number) => (
            <span
              key={idx}
              style={{
                fontFamily: resolvedSubFontFamily,
                fontSize: sealChars.length > 2 ? sealSize * 0.34 : sealSize * 0.38,
                fontWeight: 900,
                fontSynthesis: 'none',
                lineHeight: 1.05,
                color: '#E54E41',
              }}
            >
              {ch}
            </span>
          ))}
        </div>
      )}

      {footerText && footerText.trim().length > 0 && (
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: Math.round(cy + (layout === 'layered' ? 168 : 128) * effScale),
            transform: `translate(-50%, ${((1 - footerP) * 8 * effScale).toFixed(1)}px)`,
            opacity: footerP * screenOut,
            fontFamily: resolvedSubFontFamily,
            fontSize: Math.round(20 * effScale),
            letterSpacing: '0.36em',
            paddingLeft: '0.36em',
            whiteSpace: 'nowrap',
            color: `rgba(${pal.dotFillRgb}, 0.78)`,
            textShadow: isLightBgTheme(pal) ? 'none' : '0 2px 14px rgba(0, 0, 0, 0.92)',
          }}
        >
          {footerText}
        </div>
      )}
    </AbsoluteFill>
  );
};

function isLightBgTheme(pal: CreditPalette): boolean {
  return pal.blendMode === 'source-over';
}
