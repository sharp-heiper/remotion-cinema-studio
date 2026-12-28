#!/usr/bin/env node
/**
 * 纯码影业 · 跨平台一键 Remotion 新项目起盘脚手架（init-project.mjs v4.0.0）
 * 零外部 npm 依赖，适用于 Windows / macOS / Linux：
 * - 模板起盘：'--template general' | '--template red-microcourse'，原子暂存 + `--force` 类型冲突预检与备份回滚；
 * - 依赖/浏览器/FFmpeg 零重复下载复用：生成 pnpm-workspace.yaml（兼容 pnpm v10/v11 自动放行 esbuild 硬链接秒装）、remotion.config.ts 自动检测并复用本机 Chrome/Edge（chrome-for-testing 模式跳过 ~130 MB 无头浏览器重复下载），支持 `--install` 与 `--pm auto|pnpm|npm`；
 * - 按镜头混搭与全 4 幕单镜精细调速：MainCompositionProps 支持 sceneVariants + sceneOverrides（fontPreset/配色/paceMultiplier/cameraPace/elementPace/durationScale）；
 * - 同一剧本多版本同源发行：Root.tsx 动态解析 durationScale 与 showCredit 精确计算 durationInFrames，并同源注册 MainComposition + Landscape / Vertical / Feed / Square / Cinema；
 * - 竖屏自动切换跟随路线局部运镜并抬高主标牌与字幕安全区，按实际使用变体懒构建点云缓冲；
 * - 内置 --self-test 全量覆盖 minimal / 2d / 3d / all@9:16 / red-microcourse 5 套真实 tsc 编译 + 缺资源与 --force 冲突双负向回滚。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..');
const PLUGIN_NOTICE_NAME = 'LICENSE.remotion-cinema-studio';

const ASPECT_MAP = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '3:4': { width: 1080, height: 1440 },
  '1:1': { width: 1080, height: 1080 },
  '21:9': { width: 2520, height: 1080 },
};

const MINIMAL_ENGINES = [
  'skills/remotion-cinema-pipeline/resources/CinemaGeometry.cjs',
  'skills/remotion-cinema-pipeline/resources/CinemaGeometry.d.cts',
  'skills/remotion-cinema-pipeline/resources/CinemaComposition.tsx',
  'skills/remotion-cinema-pipeline/resources/TimelineSync.ts',
  'skills/remotion-cinema-pipeline/resources/CinemaTransitions.tsx',
  'skills/remotion-cinema-pipeline/resources/CinemaTypography.tsx',
  'skills/remotion-cinema-pipeline/resources/LightDotCreditCard.tsx',
];

const EXTRA_2D_ENGINES = [
  'skills/remotion-cinema-pipeline/resources/AtmosphereLayer.tsx',
  'skills/motion-graphics-and-data-viz/resources/KineticMotionKit.tsx',
  'skills/motion-graphics-and-data-viz/resources/EditorialOverlays.tsx',
];

const EXTRA_3D_ENGINES = [
  'skills/remotion-cinema-pipeline/resources/AtmosphereLayer.tsx',
  'skills/motion-graphics-and-data-viz/resources/KineticMotionKit.tsx',
  'skills/motion-graphics-and-data-viz/resources/EditorialOverlays.tsx',
  'skills/webgl2-sdf-particle-sculpture/resources/CinemaCameraRig.ts',
  'skills/webgl2-sdf-particle-sculpture/resources/DeterministicSdfLib.ts',
  'skills/webgl2-sdf-particle-sculpture/resources/ParticleSculptureCanvas.tsx',
  'skills/webgl2-sdf-particle-sculpture/resources/PointCloudFigurePresets.ts',
  'skills/webgl2-sdf-particle-sculpture/resources/StardustSculptureCanvas.tsx',
  'skills/webgl2-sdf-particle-sculpture/resources/VideoStardustCanvas.tsx',
  'skills/webgl2-sdf-particle-sculpture/resources/VolumetricBokehCanvas.tsx',
  'skills/webgl2-sdf-particle-sculpture/resources/PoseSequenceKinematics.ts',
  'skills/webgl2-sdf-particle-sculpture/resources/SculptedProjectileCloud.ts',
  'skills/webgl2-shader-cinema/resources/ShaderCanvas.tsx',
  'skills/webgl2-shader-cinema/resources/TerrainSandboxCanvas.tsx',
  'skills/webgl2-shader-cinema/resources/CinemaShaderPresets.ts',
];

const THREE_HYBRID_ENGINES = [
  'skills/webgl2-sdf-particle-sculpture/resources/ThreeCinemaStage.tsx',
];

const BUNDLED_FONT_DIR_REL = 'skills/remotion-cinema-pipeline/resources/fonts';

const BUNDLED_ARTISTIC_FONTS = [
  { family: 'MaShanZheng', file: 'MaShanZheng-Regular.ttf', weight: '400', format: 'truetype', core: true },
  { family: 'ZhiMangXing', file: 'ZhiMangXing-Regular.ttf', weight: '400', format: 'truetype', core: true },
  { family: 'LongCang', file: 'LongCang-Regular.ttf', weight: '400', format: 'truetype', core: false },
  { family: 'LiuJianMaoCao', file: 'LiuJianMaoCao-Regular.ttf', weight: '400', format: 'truetype', core: false },
  { family: 'ZCOOLXiaoWei', file: 'ZCOOLXiaoWei-Regular.ttf', weight: '400', format: 'truetype', core: true },
  { family: 'ZCOOLQingKeHuangYou', file: 'ZCOOLQingKeHuangYou-Regular.ttf', weight: '400', format: 'truetype', core: false },
];

function resolveBundledFonts(mode) {
  if (mode === 'none') return [];
  if (mode === 'core') return BUNDLED_ARTISTIC_FONTS.filter((f) => f.core);
  if (mode === 'all') return [...BUNDLED_ARTISTIC_FONTS];
  throw new Error(`Unsupported --fonts '${mode}'. Use all, core, or none.`);
}

const BOOLEAN_FLAGS = new Set(['force', 'install', 'self-test', 'check-env', 'help', 'with-three']);
const VALUE_FLAGS = new Set(['template', 'name', 'aspect', 'fps', 'duration', 'engines', 'fonts', 'pm', 'type-root']);
const KNOWN_FLAGS = new Set([...BOOLEAN_FLAGS, ...VALUE_FLAGS]);
const BOOL_LITERAL_RE = /^(true|false|1|0|yes|no|on|off)$/i;

function parseBoolLiteral(val) {
  return /^(true|1|yes|on)$/i.test(String(val).trim());
}

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  const invalidBoolFlags = [];
  const unknownFlags = [];
  const bareBoolNextTokens = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const eqIdx = tok.indexOf('=');
      if (eqIdx > 2) {
        const key = tok.slice(2, eqIdx);
        const rawVal = tok.slice(eqIdx + 1);
        if (!KNOWN_FLAGS.has(key)) {
          unknownFlags.push(`--${key}`);
        } else if (BOOLEAN_FLAGS.has(key)) {
          if (BOOL_LITERAL_RE.test(rawVal)) {
            flags[key] = parseBoolLiteral(rawVal);
          } else {
            invalidBoolFlags.push({ flag: `--${key}`, rawValue: rawVal });
            flags[key] = false;
          }
        } else {
          flags[key] = rawVal;
        }
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (!KNOWN_FLAGS.has(key)) {
          unknownFlags.push(`--${key}`);
          if (next !== undefined && !next.startsWith('--')) i++;
        } else if (BOOLEAN_FLAGS.has(key)) {
          if (next !== undefined && BOOL_LITERAL_RE.test(next)) {
            flags[key] = parseBoolLiteral(next);
            i++;
          } else {
            flags[key] = true;
            if (next !== undefined && !next.startsWith('--')) {
              bareBoolNextTokens.push({ flag: `--${key}`, rawValue: next, posIndex: pos.length });
            }
          }
        } else if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      pos.push(tok);
    }
  }
  const maxPos = (flags['self-test'] || flags['check-env'] || flags.help) ? 0 : 1;
  if (bareBoolNextTokens.length > 0 && pos.length > maxPos) {
    const offending = bareBoolNextTokens.find((x) => x.posIndex >= maxPos) || bareBoolNextTokens[0];
    invalidBoolFlags.push({ flag: offending.flag, rawValue: offending.rawValue });
  }
  return { pos, flags, invalidBoolFlags, unknownFlags };
}

function resolveEngineList(tier, withThree = false) {
  const unique = new Set(MINIMAL_ENGINES);
  if (tier === '2d' || tier === 'all' || tier === 'three' || withThree) {
    for (const f of EXTRA_2D_ENGINES) unique.add(f);
  }
  if (tier === '3d' || tier === 'all' || tier === 'three' || withThree) {
    for (const f of EXTRA_3D_ENGINES) unique.add(f);
  }
  if (tier === 'three' || withThree) {
    for (const f of THREE_HYBRID_ENGINES) unique.add(f);
  }
  return [...unique];
}

function writeTextFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function buildMainCompositionLight(templateName) {
  return `import React, { useMemo } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { FontLoader } from './components/FontLoader';
import { CinemaFrameProvider, CinemaSubject, MotionStudy, useCinemaFrame } from './engine/CinemaComposition';
import { CinemaShot, CinemaTransitionDirector, OpticalSeamEvent } from './engine/CinemaTransitions';
import { CinemaLetterbox, CinemaSubtitles, CinemaTitle, TypographyPairingPreset } from './engine/CinemaTypography';
import { CreditThemePreset, LightDotCreditCard } from './engine/LightDotCreditCard';
import {
  EffectiveTimelineResult,
  getActiveScene,
  getAspectSafeZone,
  resolveEffectiveScenes,
  resolveScenePacing,
} from './engine/TimelineSync';
import {
  CONTENT_DURATION_SEC,
  CREDIT_DURATION_SEC,
  MainCompositionProps,
  SceneOverrideSpec,
  SCENES as DEFAULT_SCENES,
  StoryScene,
  SUBTITLE_CUES,
  VariantId,
} from './data/timeline';

interface VariantLook {
  bg: string;
  tone: 'dark-bg' | 'light-bg';
  accent: string;
  creditTheme: CreditThemePreset;
  letterboxAspect: number;
}

const safeRange = (a: number, b: number, minSpan = 0.02): [number, number] => [a, Math.max(a + minSpan, b)];
const propPad = (fixedPad: number, scDur: number): number => Math.min(fixedPad, scDur * 0.22);

const NAMED_CSS_RGB255: Record<string, readonly [number, number, number]> = {
  red: [235, 74, 74],
  blue: [74, 144, 240],
  green: [74, 200, 120],
  cyan: [72, 226, 255],
  magenta: [236, 92, 224],
  yellow: [248, 212, 82],
  orange: [255, 148, 66],
  purple: [168, 112, 248],
  pink: [255, 118, 178],
  white: [248, 246, 240],
  black: [12, 14, 18],
  gold: [240, 198, 116],
  teal: [56, 198, 190],
  coral: [255, 118, 92],
  crimson: [220, 48, 72],
};

function parseCssColorToRgbTuple(color?: string): string | undefined {
  if (!color) return undefined;
  const raw = color.trim().toLowerCase();
  if (!raw) return undefined;
  if (NAMED_CSS_RGB255[raw]) return NAMED_CSS_RGB255[raw].join(',');
  const hex3 = raw.match(/^#([0-9a-f]{3})$/);
  if (hex3) {
    const h = hex3[1];
    return \`\${parseInt(h[0] + h[0], 16)},\${parseInt(h[1] + h[1], 16)},\${parseInt(h[2] + h[2], 16)}\`;
  }
  const hex6 = raw.match(/^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/);
  if (hex6) {
    const h = hex6[1];
    return \`\${parseInt(h.slice(0, 2), 16)},\${parseInt(h.slice(2, 4), 16)},\${parseInt(h.slice(4, 6), 16)}\`;
  }
  const rgbM = raw.match(/^rgba?\\(\\s*([\\d.]+)\\s*[,\\s]\\s*([\\d.]+)\\s*[,\\s]\\s*([\\d.]+)/);
  if (rgbM) {
    const clamp255 = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
    return \`\${clamp255(Number(rgbM[1]))},\${clamp255(Number(rgbM[2]))},\${clamp255(Number(rgbM[3]))}\`;
  }
  return undefined;
}

// 模板 "${templateName}" 轻量级 6 套差异化样片 + 动态幕数 + __global/secondaryColor 混搭 + 多画幅安全区适配（v3.18）
const VARIANT_LOOKS: Record<VariantId, VariantLook> = {
  A: {
    bg: 'radial-gradient(ellipse 84% 72% at 50% 45%, #1A2130 0%, #090C12 100%)',
    tone: 'dark-bg',
    accent: '#F0C674',
    creditTheme: 'obsidian-gold',
    letterboxAspect: 0,
  },
  B: {
    bg: 'radial-gradient(ellipse 85% 75% at 50% 42%, #1C1814 0%, #07080B 100%)',
    tone: 'dark-bg',
    accent: '#E5B96E',
    creditTheme: 'obsidian-gold',
    letterboxAspect: 2.35,
  },
  C: {
    bg: 'radial-gradient(ellipse 86% 74% at 50% 46%, #10202C 0%, #060B12 100%)',
    tone: 'dark-bg',
    accent: '#58C4E8',
    creditTheme: 'cyber-cyan',
    letterboxAspect: 0,
  },
  D: {
    bg: 'radial-gradient(ellipse 90% 80% at 50% 45%, #F8F5EE 0%, #EAE3D5 100%)',
    tone: 'light-bg',
    accent: '#B84B32',
    creditTheme: 'minimal-ivory',
    letterboxAspect: 0,
  },
  E: {
    bg: 'radial-gradient(ellipse 88% 76% at 50% 46%, #0D1B2A 0%, #040810 100%)',
    tone: 'dark-bg',
    accent: '#48E2FF',
    creditTheme: 'cyber-cyan',
    letterboxAspect: 0,
  },
  F: {
    bg: 'radial-gradient(ellipse 82% 72% at 50% 46%, #241014 0%, #090406 100%)',
    tone: 'dark-bg',
    accent: '#FF6B58',
    creditTheme: 'crimson-noir',
    letterboxAspect: 1.85,
  },
};

export const MainComposition: React.FC<MainCompositionProps & { cinemaScenes?: typeof DEFAULT_SCENES }> = ({
  cinemaScenes: SCENES = DEFAULT_SCENES,
  variant,
  showCredit,
  creditText,
  fontPreset,
  subtitleBottomPx,
  sceneVariants,
  sceneOverrides,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;

  const getEffOverride = (sceneId: string): SceneOverrideSpec => ({
    ...(sceneOverrides?.__global ?? {}),
    ...(sceneOverrides?.[sceneId] ?? {}),
  });

  const timelineResolved = useMemo(() => {
    const effMap: Partial<Record<string, SceneOverrideSpec>> | undefined = sceneOverrides?.__global
      ? Object.fromEntries([
          ...Object.entries(sceneOverrides),
          ...SCENES.map((s) => [s.id, { ...(sceneOverrides.__global ?? {}), ...(sceneOverrides[s.id] ?? {}) }]),
        ])
      : sceneOverrides;
    return (
      resolveEffectiveScenes as (
        s: typeof SCENES,
        o: typeof sceneOverrides,
        d?: number
      ) => EffectiveTimelineResult<StoryScene>
    )(SCENES, effMap, CONTENT_DURATION_SEC);
  }, [SCENES, sceneOverrides]);
  const scenes = timelineResolved.scenes;
  const effectiveContentDur = timelineResolved.contentDurationSec;
  const effectiveCues = useMemo(() => timelineResolved.remapCues(SUBTITLE_CUES), [timelineResolved]);
  const active = getActiveScene(sec, scenes);
  const safeZone = getAspectSafeZone(width, height);
  const autoLayout = useCinemaFrame();

  const resolveSceneVariant = (sceneId: string): VariantId =>
    getEffOverride(sceneId).variant ?? sceneVariants?.[sceneId] ?? variant;
  const resolveSceneFont = (sceneId: string): TypographyPairingPreset | undefined =>
    getEffOverride(sceneId).fontPreset ?? fontPreset;

  const activeSceneId = active?.scene.id ?? scenes[0]?.id ?? 'act-1';
  const activeVariant = resolveSceneVariant(activeSceneId);
  const look = VARIANT_LOOKS[activeVariant] ?? VARIANT_LOOKS.A;
  const activeOv = getEffOverride(activeSceneId);
  const activeSecondary = activeOv.secondaryColor;
  const activeFont = resolveSceneFont(activeSceneId);
  const activeSubBottom = activeOv.subtitleBottomPx ?? subtitleBottomPx;
  const lastSceneId = scenes[scenes.length - 1]?.id ?? activeSceneId;
  const creditLook = VARIANT_LOOKS[resolveSceneVariant(lastSceneId)] ?? look;
  const creditFont = getEffOverride(lastSceneId).fontPreset ?? fontPreset;

  const seamKinds: OpticalSeamEvent['kind'][] = ['gold-wipe-r', 'warm-bloom', 'dawn-part'];
  const seamEvents: OpticalSeamEvent[] = scenes.slice(1).map((s, idx) => {
    const nextOv = getEffOverride(s.id);
    const prevDur = Math.max(0.05, scenes[idx].endSec - scenes[idx].startSec);
    const curDur = Math.max(0.05, s.endSec - s.startSec);
    return {
      t: s.startSec,
      halfDur: Math.min(0.45, Math.min(prevDur, curDur) * 0.35),
      kind: nextOv.light && nextOv.light !== 'none' ? nextOv.light : seamKinds[idx % seamKinds.length],
      strength: nextOv.light === 'none' || (!nextOv.light && (nextOv.transition === 'none' || nextOv.transitionFrames === 0)) ? 0 : nextOv.strength,
      tintRgb: parseCssColorToRgbTuple(nextOv.secondaryColor ?? nextOv.accentColor),
    };
  });

  const cuts = ['ink-dip', 'wipe-right', 'rack-push', 'whip-push', 'sun-bloom'] as const;
  const overlayBaseZ = Math.max(29, 10 + scenes.length + 2);

  return (
    <AbsoluteFill style={{ background: look.bg }}>
      <FontLoader />
      {activeSecondary && (
        <AbsoluteFill
          style={{
            pointerEvents: 'none',
            opacity: 0.28,
            background: \`radial-gradient(ellipse 78% 66% at 74% 30%, \${activeSecondary} 0%, transparent 72%)\`,
          }}
        />
      )}

      {scenes.map((scene, idx) => {
        const scOv = getEffOverride(scene.id);
        const scVar = resolveSceneVariant(scene.id);
        const scLook = VARIANT_LOOKS[scVar] ?? VARIANT_LOOKS.A;
        const scAccent = scOv.accentColor ?? scLook.accent;
        const scSecondary = scOv.secondaryColor;
        const scFont = resolveSceneFont(scene.id);
        const pace = resolveScenePacing(scOv);
        const dur = Math.max(0.05, scene.endSec - scene.startSec);
        const effectiveIn = Math.min(dur * 0.35, scOv.transitionFrames === undefined ? 0.85 / pace.elementPace : Math.min(3.4, scOv.transitionFrames / fps));
        const effectiveOut = Math.min(dur * 0.35, 0.85);
        const nextScene = idx < scenes.length - 1 ? scenes[idx + 1] : null;
        const nextPace = nextScene ? resolveScenePacing(getEffOverride(nextScene.id)) : null;
        const nextDur = nextScene ? Math.max(0.05, nextScene.endSec - nextScene.startSec) : 0;
        const nx=nextScene ? getEffOverride(nextScene.id) : {};
        const nextInDur = nextScene && nextPace ? Math.min(nextDur * 0.35, nx.transitionFrames === undefined ? 0.85 / nextPace.elementPace : Math.min(3.4,nx.transitionFrames/fps)) : 0;
        const titlePad = propPad(0.12, dur);
        const [titleStart, titleEnd] = safeRange(
          scene.startSec + Math.min(dur * 0.25, titlePad / pace.elementPace),
          scene.endSec - titlePad,
          0.03
        );
        return (
          <CinemaShot
            key={scene.id}
            sec={sec}
            startSec={scene.startSec}
            endSec={scene.endSec}
            inDur={effectiveIn}
            outDur={nx.transitionFrames === undefined ? effectiveOut : nextInDur}
            outLingerDur={nextInDur}
            inType={idx === 0 ? 'ink-dip' : scOv.transition ?? cuts[idx % cuts.length]}
            outType={idx === scenes.length - 1 ? 'sun-bloom' : nx.transition ?? cuts[(idx + 1) % cuts.length]}
            outOverlap={idx < scenes.length - 1 && nx.transition !== 'none' && nx.transitionFrames !== 0}
            zIndex={10 + idx}
          >
            <CinemaFrameProvider scene={scene} profile={autoLayout?.profile}>
            {scene.visual ? <CinemaSubject scene={scene} index={idx} progress={(sec - scene.startSec) / dur} accent={scAccent} /> :
              autoLayout && <MotionStudy layout={autoLayout} scene={scene} index={idx} progress={(sec - scene.startSec) / dur} />}
            {scSecondary && !autoLayout && (
              <AbsoluteFill style={{ pointerEvents: 'none', zIndex: 18 }}>
                <div
                  style={{
                    position: 'absolute',
                    left: safeZone.isPortrait ? '18%' : \`\${safeZone.sideMarginPx}px\`,
                    right: safeZone.isPortrait ? '18%' : undefined,
                    width: safeZone.isPortrait ? undefined : '28%',
                    bottom: safeZone.subtitleBottomPx + 76,
                    height: 2,
                    opacity: 0.82,
                    background: safeZone.isPortrait
                      ? \`linear-gradient(90deg, transparent, \${scSecondary}, transparent)\`
                      : \`linear-gradient(90deg, \${scSecondary}, transparent)\`,
                  }}
                />
              </AbsoluteFill>
            )}
            <CinemaTitle
              eyebrow={scene.eyebrow}
              title={scene.title}
              subtitle={scene.subtitle}
              startSec={titleStart}
              endSec={titleEnd}
              inDur={Math.min(0.85, dur * 0.35)}
              outDur={Math.min(0.65, dur * 0.30)}
              align={safeZone.isPortrait ? 'center' : 'left'}
              tone={scene.visual ? 'dark-bg' : scLook.tone}
              accentColor={scAccent}
              fontPreset={scFont}
              zIndex={20}
            />
            </CinemaFrameProvider>
          </CinemaShot>
        );
      })}

      <CinemaTransitionDirector sec={sec} events={seamEvents} width={width} height={height} zIndex={overlayBaseZ} />
      {active && (
        <CinemaSubtitles
          cues={effectiveCues}
          tone={active.scene.visual ? 'dark-bg' : look.tone}
          bottomSafePx={activeSubBottom}
          fontPreset={activeFont}
          maxWidthPct={safeZone.subtitleMaxWidthPct}
          zIndex={overlayBaseZ + 29}
        />
      )}

      {!autoLayout && !safeZone.isPortrait && look.letterboxAspect > 0 && sec < effectiveContentDur && (
        <CinemaLetterbox aspectRatio={look.letterboxAspect} zIndex={overlayBaseZ + 23} />
      )}

      {showCredit && (
        <LightDotCreditCard
          text={creditText}
          startSec={effectiveContentDur}
          endSec={effectiveContentDur + CREDIT_DURATION_SEC}
          theme={creditLook.creditTheme}
          fontPreset={creditFont}
          zIndex={overlayBaseZ + 36}
        />
      )}
    </AbsoluteFill>
  );
};
`;
}

function buildMainCompositionFull(templateName, includeThree = false) {
  const isRed = templateName === 'red-microcourse';
  return `import React, { useMemo } from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { FontLoader } from './components/FontLoader';
import { CinemaFrameProvider, CinemaSubject, useCinemaFrame } from './engine/CinemaComposition';
import { AtmosphereLayer } from './engine/AtmosphereLayer';
import { CameraRigOptions, cameraToShaderUniforms, evaluateCameraRig } from './engine/CinemaCameraRig';
import {
  INK_LAYERED_PEAKS_SHADER,
${includeThree ? '' : '  RIPPLING_WATER_REFLECTION_SHADER,\n'}  SANCTUM_VOLUME_BEAM_SHADER,
  VOLUMETRIC_CLOUD_SEA_SHADER,
} from './engine/CinemaShaderPresets';
import { CinemaShot, CinemaTransitionDirector, OpticalSeamEvent } from './engine/CinemaTransitions';
${isRed ? `import { CinemaLetterbox, CinemaSubtitles, CinemaTitle, TypographyPairingPreset } from './engine/CinemaTypography';` : `import { CinemaLetterbox, CinemaSubtitles, CinemaTitle, TYPOGRAPHY_PAIRING_PRESETS, TypographyPairingPreset } from './engine/CinemaTypography';`}
import { generateRibbonParticles } from './engine/DeterministicSdfLib';
${isRed ? `import {
  EngravedPlaque,
  FramelessContrastStat,
  MetallicSheenTitle,
  ThreePillarTakeaways,
} from './engine/EditorialOverlays';` : `import { FramelessContrastStat, MetallicSheenTitle } from './engine/EditorialOverlays';
import { AnimatedCounter, FocusCamera2D, KineticText, SvgPathReveal } from './engine/KineticMotionKit';`}
import { CreditThemePreset, LightDotCreditCard } from './engine/LightDotCreditCard';
import { packParticles, ParticlePalette, ParticleSculptureCanvas } from './engine/ParticleSculptureCanvas';
import { buildPointCloudFigureBuffer, SUGGESTED_LANTERN_LIGHT_POS } from './engine/PointCloudFigurePresets';
import { ShaderCanvas } from './engine/ShaderCanvas';
import { TerrainPeak, TerrainPin, TerrainRoute, TerrainSandboxCanvas, TerrainThemePreset, TerrainVec3 } from './engine/TerrainSandboxCanvas';
${includeThree ? `import { ThreeCinemaStage } from './engine/ThreeCinemaStage';\n` : ''}import {
  cuesToVoiceWindows,
  EffectiveTimelineResult,
  getActiveScene,
  getAspectSafeZone,
  resolveEffectiveScenes,
  ResolvedScenePacing,
  resolveScenePacing,
  samplePacedSceneSec,
} from './engine/TimelineSync';
import {
  CONTENT_DURATION_SEC,
  CREDIT_DURATION_SEC,
  FidelityId,
  MainCompositionProps,
  SceneOverrideSpec,
  SCENES as DEFAULT_SCENES,
  StoryScene,
  SUBTITLE_CUES,
  VariantId,
} from './data/timeline';

const safeRange = (a: number, b: number, minSpan = 0.02): [number, number] => [a, Math.max(a + minSpan, b)];
const propPad = (fixedPad: number, scDur: number): number => Math.min(fixedPad, scDur * 0.22);

const NAMED_CSS_COLORS: Record<string, TerrainVec3> = {
  red: [0.92, 0.29, 0.29],
  blue: [0.29, 0.56, 0.94],
  green: [0.29, 0.78, 0.47],
  cyan: [0.28, 0.89, 1.0],
  magenta: [0.93, 0.36, 0.88],
  yellow: [0.97, 0.83, 0.32],
  orange: [1.0, 0.58, 0.26],
  purple: [0.66, 0.44, 0.97],
  pink: [1.0, 0.46, 0.70],
  white: [0.97, 0.96, 0.94],
  black: [0.05, 0.05, 0.07],
  gold: [0.94, 0.78, 0.45],
  teal: [0.22, 0.78, 0.75],
  coral: [1.0, 0.46, 0.36],
  crimson: [0.86, 0.19, 0.28],
};

function parseCssColorToRgb01(color?: string): TerrainVec3 | undefined {
  if (!color) return undefined;
  const raw = color.trim().toLowerCase();
  if (!raw) return undefined;
  if (NAMED_CSS_COLORS[raw]) return NAMED_CSS_COLORS[raw];
  const hex3 = raw.match(/^#([0-9a-f]{3})$/);
  if (hex3) {
    const h = hex3[1];
    return [
      parseInt(h[0] + h[0], 16) / 255,
      parseInt(h[1] + h[1], 16) / 255,
      parseInt(h[2] + h[2], 16) / 255,
    ];
  }
  const hex6 = raw.match(/^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/);
  if (hex6) {
    const h = hex6[1];
    return [
      parseInt(h.slice(0, 2), 16) / 255,
      parseInt(h.slice(2, 4), 16) / 255,
      parseInt(h.slice(4, 6), 16) / 255,
    ];
  }
  const rgbM = raw.match(/^rgba?\\(\\s*([\\d.]+)\\s*[,\\s]\\s*([\\d.]+)\\s*[,\\s]\\s*([\\d.]+)/);
  if (rgbM) {
    const clamp01 = (n: number) => Math.max(0, Math.min(1, n / 255));
    return [clamp01(Number(rgbM[1])), clamp01(Number(rgbM[2])), clamp01(Number(rgbM[3]))];
  }
  return undefined;
}

function rgb01ToCssTuple(rgb?: TerrainVec3): string | undefined {
  if (!rgb) return undefined;
  return \`\${Math.round(rgb[0] * 255)},\${Math.round(rgb[1] * 255)},\${Math.round(rgb[2] * 255)}\`;
}

function buildSceneParticlePalette(
  v: VariantId,
  accentRgb?: TerrainVec3,
  secondaryRgb?: TerrainVec3
): Partial<ParticlePalette> | undefined {
  if (v !== 'E' && !accentRgb && !secondaryRgb) return undefined;
  const base: ParticlePalette =
    v === 'E'
      ? {
          primary: [0.62, 0.88, 1.0],
          secondary: [0.90, 0.98, 1.0],
          accent: [0.42, 0.82, 1.0],
          rim: [0.70, 0.94, 1.0],
        }
      : {
          primary: [0.84, 0.87, 0.92],
          secondary: [0.98, 0.95, 0.88],
          accent: [0.98, 0.62, 0.32],
          rim: [0.76, 0.86, 1.0],
        };
  return {
    primary: base.primary,
    secondary: secondaryRgb ?? base.secondary,
    accent: accentRgb ?? base.accent,
    rim: secondaryRgb ?? base.rim,
  };
}

const resolveSandboxTheme = (v: VariantId): TerrainThemePreset =>
  v === 'D' ? 'ivory-topo' : v === 'E' ? 'cyber-neon' : v === 'B' ? 'earth-ochre' : 'tactical-slate';

const makeTerrainPeaks = (v: VariantId): TerrainPeak[] => [
  { x: -0.95, z: 0.45, height: 0.56, crag: v === 'E' ? 0.02 : 0.12 },
  { x: 0.15, z: -0.25, height: 0.92, crag: v === 'E' ? 0.03 : 0.18 },
  { x: 1.05, z: 0.35, height: 0.68, crag: v === 'E' ? 0.02 : 0.14 },
];

const makeRoutes = (sc: StoryScene, prog: number, accentRgb?: TerrainVec3, secondaryRgb?: TerrainVec3): TerrainRoute[] =>
  sc.routes ? sc.routes.map(route=>({...route,progress:prog})) : ${isRed} ? [] : [
  {
    from: [-0.95, 0.45],
    control: [-0.35, 0.72],
    to: [0.15, -0.25],
    progress: prog,
    ...(accentRgb ? { color: accentRgb } : {}),
  },
  {
    from: [0.15, -0.25],
    control: [0.62, -0.45],
    to: [1.05, 0.35],
    progress: Math.max(0, prog * 1.15 - 0.15),
    ...(secondaryRgb ? { color: secondaryRgb } : {}),
  },
];

interface DynamicSceneShotProps {
  sc: StoryScene;
  idx: number;
  sec: number;
  scVar: VariantId;
  scFont?: TypographyPairingPreset;
  scAccent: string;
  scSecondary?: string;
  scAccentRgb?: TerrainVec3;
  scSecondaryRgb?: TerrainVec3;
  scPace: ResolvedScenePacing;
  isLandscape: boolean;
  isPortrait: boolean;
  previewQuality: 'final' | 'preview';
  figureBuf: Float32Array | null;
  ascendRibbonBuf: Float32Array | null;
}

const DynamicSceneShot: React.FC<DynamicSceneShotProps> = ({
  sc,
  idx,
  sec,
  scVar,
  scFont,
  scAccent,
  scSecondary,
  scAccentRgb,
  scSecondaryRgb,
  scPace,
  isLandscape,
  isPortrait,
  previewQuality,
  figureBuf,
  ascendRibbonBuf,
}) => {
  const scDur = Math.max(0.05, sc.endSec - sc.startSec);
  const framing = useCinemaFrame();
  if (sc.visual) {
    const pad = Math.min(0.12, scDur * 0.08);
    return <>
      <CinemaSubject scene={sc} index={idx} progress={(sec - sc.startSec) / scDur} accent={scAccent} />
      <CinemaTitle eyebrow={sc.eyebrow} title={sc.title} subtitle={sc.subtitle}
        startSec={sc.startSec + pad} endSec={sc.endSec - pad} inDur={Math.min(.6, scDur*.27)}
        outDur={Math.min(.4, scDur*.23)} accentColor={scAccent} fontPreset={scFont} />
    </>;
  }
  const scCamSec = samplePacedSceneSec(sec, sc, scPace.cameraPace);
  const scElSec = samplePacedSceneSec(sec, sc, scPace.elementPace);
  const rigOpts: CameraRigOptions = { handheld: 0.005, intent: 'pass-through', allowOvershoot: false };
  const masterKind = idx % 4;
  const scParticlePalette = buildSceneParticlePalette(scVar, scAccentRgb, scSecondaryRgb);

  if (masterKind === 0) {
    const hasFigure = scVar === 'A' || scVar === 'B' || scVar === 'E';
    const heroTargetX = hasFigure && isLandscape ? -1.22 * (framing?.camera.depth ?? 1) : 0;
    const heroPosShiftX = hasFigure && isLandscape ? -0.35 * (framing?.camera.depth ?? 1) : 0;
    const t0 = sc.startSec;
    const t1 = t0 + Math.max(0.01, scDur * 0.55);
    const t2 = Math.max(t1 + 0.01, sc.endSec);
    const camHero = evaluateCameraRig(
      scCamSec,
      [
        { sec: t0, pos: [-0.30 + heroPosShiftX, -0.06, isPortrait ? 3.55 : 3.25], target: [heroTargetX, 0.14, 0], fov: isPortrait ? 1.38 : 1.52 },
        { sec: t1, pos: [0.32 + heroPosShiftX, 0.14, isPortrait ? 3.25 : 2.95], target: [heroTargetX, 0.18, 0], fov: isPortrait ? 1.42 : 1.56 },
        { sec: t2, pos: [0.08 + heroPosShiftX, 0.22, isPortrait ? 2.98 : 2.72], target: [heroTargetX, 0.22, 0], fov: isPortrait ? 1.46 : 1.60 },
      ],
      rigOpts
    );
    const camSandbox = evaluateCameraRig(
      scCamSec,
      isPortrait
        ? [
            { sec: t0, pos: [-1.10, 1.85, 2.25], target: [-0.45, 0.38, 0.15], fov: 1.55 },
            { sec: t2, pos: [0.65, 1.75, 2.05], target: [0.20, 0.46, -0.05], fov: 1.68 },
          ]
        : [
            { sec: t0, pos: [-1.55, 2.05, 2.65], target: [-0.15, 0.30, 0.10], fov: 1.62 },
            { sec: t2, pos: [1.45, 1.92, 2.50], target: [0.15, 0.36, 0.0], fov: 1.74 },
          ],
      { intent: 'pass-through', allowOvershoot: false }
    );
    const routeProg = interpolate(
      scElSec,
      safeRange(sc.startSec + propPad(0.15, scDur), sc.endSec - propPad(0.15, scDur)),
      [0.22, 1],
      { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
    );
    const pins: TerrainPin[] = sc.pins ?? (${isRed} ? [] : [
      { x: -0.95, z: 0.45, label: '起点 · A', sublabel: 'Node 01', appearSec: sc.startSec + Math.min(0.2, scDur * 0.10) / scPace.elementPace },
      { x: 0.15, z: -0.25, label: '核心高地 · B', sublabel: 'Peak 02', appearSec: sc.startSec + Math.min(0.4, scDur * 0.22) / scPace.elementPace },
      { x: 1.05, z: 0.35, label: '终达枢纽 · C', sublabel: 'Target 03', appearSec: sc.startSec + Math.min(0.6, scDur * 0.34) / scPace.elementPace },
    ]);
    const coalesce = interpolate(
      scElSec,
      safeRange(sc.startSec, sc.startSec + Math.min(1.6, scDur * 0.65)),
      [0.28, 1],
      { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
    );
    const titlePad = propPad(0.15, scDur);
    const [titleStart, titleEnd] = safeRange(
      sc.startSec + Math.min(scDur * 0.25, titlePad / scPace.elementPace),
      sc.endSec - titlePad
    );
    return (
      <>
        {scVar === 'C' ? (
          <TerrainSandboxCanvas
            peaks={makeTerrainPeaks(scVar)}
            routes={makeRoutes(sc, routeProg, scAccentRgb, scSecondaryRgb)}
            pins={pins}
            camera={camSandbox}
            theme={resolveSandboxTheme(scVar)}
            palette={scSecondaryRgb ? { contourColor: scSecondaryRgb, pinAccent: scSecondary ?? scAccent } : undefined}
            zIndex={12}
          />
        ) : scVar === 'D' ? (
          <ShaderCanvas
            fragmentShader={INK_LAYERED_PEAKS_SHADER}
            uniforms={{
              ...cameraToShaderUniforms(camHero),
              u_pan: scElSec * 0.014,
              u_coldMode: scSecondaryRgb ? 0.42 : 0,
              ...(scSecondaryRgb ? { u_inkTint: scSecondaryRgb } : {}),
            }}
            toneMap="aces"
            bloom={0.18}
            bloomTint={scSecondaryRgb}
            chromaticAberration={0.0008}
            quality={previewQuality}
          />
        ) : scVar === 'F' ? (
          ${includeThree ? `<ThreeCinemaStage
            proceduralSet="rocky-cave"
            campfire={{ enabled: true, position: [0, -0.86, 0.42], intensity: 3.8, castShadow: true }}
            embers={{ enabled: true, mode: 'campfire-embers', count: 220, origin: [0, -0.82, 0.42] }}
            camera={camHero}
            postProcess="stardust-relief"
            quality={previewQuality}
            zIndex={12}
          />` : `<ShaderCanvas
            fragmentShader={RIPPLING_WATER_REFLECTION_SHADER}
            uniforms={{
              ...cameraToShaderUniforms(camHero),
              u_reeds: 0.85,
              u_rippleSpeed: 0.28,
              ...(scSecondaryRgb ? { u_glowTint: scSecondaryRgb } : {}),
            }}
            toneMap="aces"
            bloom={0.38}
            bloomTint={scSecondaryRgb}
            quality={previewQuality}
          />`}
        ) : (
          <ShaderCanvas
            fragmentShader={SANCTUM_VOLUME_BEAM_SHADER}
            uniforms={{
              ...cameraToShaderUniforms(camHero),
              u_warmth: scSecondaryRgb ? 0.62 : scVar === 'B' ? 0.78 : scVar === 'E' ? 0.08 : 0.38,
              ...(scSecondaryRgb
                ? scVar === 'E'
                  ? { u_tintCool: scSecondaryRgb }
                  : { u_tintWarm: scSecondaryRgb }
                : {}),
            }}
            toneMap="aces"
            bloom={0.42}
            bloomTint={scSecondaryRgb}
            filmGrain={0.020}
            quality={previewQuality}
          />
        )}

        {scSecondary && (
          <AbsoluteFill
            style={{
              pointerEvents: 'none',
              zIndex: 14,
              opacity: 0.22,
              background: \`radial-gradient(ellipse 75% 65% at 72% 32%, \${scSecondary} 0%, transparent 72%)\`,
            }}
          />
        )}

        {hasFigure && figureBuf && (
          <ParticleSculptureCanvas
            data={figureBuf}
            camera={camHero}
            coalesce={coalesce}
            lowerMistRange={[-0.75, -0.22]}
            pointLight={
              scVar === 'E'
                ? { pos: SUGGESTED_LANTERN_LIGHT_POS, intensity: 1.75, radius: 0.72, color: scSecondaryRgb }
                : undefined
            }
            palette={scParticlePalette}
            quality={previewQuality}
            zIndex={16}
          />
        )}

        {!framing && (scVar === 'B' || ${isRed}) ? (
          <MetallicSheenTitle
            eyebrow={sc.eyebrow}
            title={sc.title}
            subtitle={sc.subtitle}
            sealText="映像"
            align={hasFigure && isLandscape ? 'left' : 'center'}
            startSec={titleStart}
            endSec={titleEnd}
            accentColor={scAccent}
            sheenColors={scSecondary ? ['#EAE2D3', '#FFFFFF', scSecondary] : undefined}
            fontPreset={scFont}
            zIndex={24}
          />
        ) : (
          <CinemaTitle
            eyebrow={sc.eyebrow}
            title={sc.title}
            subtitle={sc.subtitle}
            align={hasFigure && isLandscape ? 'left' : 'center'}
            startSec={titleStart}
            endSec={titleEnd}
            inDur={Math.min(0.85, scDur * 0.35)}
            outDur={Math.min(0.65, scDur * 0.30)}
            tone={scVar === 'D' ? 'light-bg' : 'dark-bg'}
            accentColor={scAccent}
            fontPreset={scFont}
            zIndex={24}
          />
        )}
      </>
    );
  }

  if (masterKind === 1) {
    const t0 = sc.startSec;
    const t1 = t0 + Math.max(0.01, scDur * 0.5);
    const t2 = Math.max(t1 + 0.01, sc.endSec);
    const camSandbox = evaluateCameraRig(
      scCamSec,
      isPortrait
        ? [
            { sec: t0, pos: [-1.05, 1.90, 2.15], target: [-0.42, 0.36, 0.25], fov: 1.52 },
            { sec: t1, pos: [0.05, 1.80, 1.95], target: [0.15, 0.52, -0.22], fov: 1.66 },
            { sec: t2, pos: [1.18, 1.72, 2.05], target: [0.68, 0.42, 0.18], fov: 1.60 },
          ]
        : [
            { sec: t0, pos: [-1.85, 2.25, 2.70], target: [0, 0.30, 0], fov: 1.68 },
            { sec: t2, pos: [1.95, 2.05, 2.55], target: [0.08, 0.36, 0], fov: 1.78 },
          ],
      { intent: 'constant-speed', minTargetDistance: 0.65 }
    );
    const routeProg = interpolate(
      scElSec,
      safeRange(sc.startSec + propPad(0.2, scDur), sc.endSec - propPad(0.3, scDur)),
      [0, 1],
      { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
    );
    const pins: TerrainPin[] = sc.pins ?? (${isRed} ? [] : [
      { x: -0.95, z: 0.45, label: '起点 · A', sublabel: 'Node 01', appearSec: sc.startSec + Math.min(0.2, scDur * 0.10) / scPace.elementPace },
      { x: 0.15, z: -0.25, label: '核心高地 · B', sublabel: 'Peak 02', appearSec: sc.startSec + Math.min(0.6, scDur * 0.28) / scPace.elementPace },
      { x: 1.05, z: 0.35, label: '终达枢纽 · C', sublabel: 'Target 03', appearSec: sc.startSec + Math.min(1.0, scDur * 0.46) / scPace.elementPace },
    ]);
    const statInPad = propPad(0.25, scDur);
    const statOutPad = propPad(0.20, scDur);
    const [statStart, statEnd] = safeRange(
      sc.startSec + Math.min(scDur * 0.25, statInPad / scPace.elementPace),
      sc.endSec - statOutPad
    );
    return (
      <>
        <TerrainSandboxCanvas
          peaks={makeTerrainPeaks(scVar)}
          routes={makeRoutes(sc, routeProg, scAccentRgb, scSecondaryRgb)}
          pins={pins}
          camera={camSandbox}
          theme={resolveSandboxTheme(scVar)}
          palette={scSecondaryRgb ? { contourColor: scSecondaryRgb, pinAccent: scSecondary ?? scAccent } : undefined}
          zIndex={12}
        />
        {framing ? (
          <CinemaTitle eyebrow={sc.eyebrow} title={sc.title} subtitle={sc.subtitle} startSec={statStart} endSec={statEnd}
            accentColor={scAccent} fontPreset={scFont} tone={scVar === 'D' ? 'light-bg' : 'dark-bg'} zIndex={24} />
        ) : <FramelessContrastStat
          metric={String(idx + 1).padStart(2, '0')}
          headline={sc.title}
          description={sc.subtitle}
          align={isPortrait ? 'center' : 'right'}
          topPct={isPortrait ? 0.11 : 0.20}
          startSec={statStart}
          endSec={statEnd}
          tone={scVar === 'D' ? 'light-bg' : 'dark-bg'}
          accentColor={scAccent}
          fontPreset={scFont}
          zIndex={24}
        />}
      </>
    );
  }

  if (masterKind === 2) {
    if (framing) {
      const pad = Math.min(.15, scDur * .08);
      const progress = Math.max(0, Math.min(1, (scElSec - sc.startSec) / scDur));
      return <>
        <CinemaTitle eyebrow={sc.eyebrow} title={sc.title} subtitle={sc.subtitle}
          startSec={sc.startSec + pad} endSec={sc.endSec - pad} inDur={Math.min(.6, scDur*.27)}
          outDur={Math.min(.4, scDur*.23)} tone={scVar === 'D' ? 'light-bg' : 'dark-bg'}
          accentColor={scAccent} fontPreset={scFont} zIndex={24} />
        <div data-cinema-role="subject" style={{ position:'absolute', ...framing.subject, display:'grid',
          placeItems:'center', color:scSecondary ?? scAccent, zIndex:18 }}>
          <svg width="100%" height="100%" viewBox="0 0 480 300" aria-hidden="true">
            {Array.from({length: 24}, (_, i) => {
              const h = (50 + 138 * Math.pow(Math.sin(i * .24), 2)) * Math.max(0, Math.min(1, progress * 3 - i / 14));
              return <rect key={i} x={15 + 19 * i} y={250 - h} width="11" height={h} rx="5"
                fill="currentColor" opacity={.25 + i / 34} />;
            })}
            <path d="M 14 265 H 466" stroke="currentColor" strokeWidth="2" />
          </svg>
        </div>
      </>;
    }
    ${isRed ? `const tpInPad = propPad(0.3, scDur);
    const tpOutPad = propPad(0.2, scDur);
    const [tpStart, tpEnd] = safeRange(
      sc.startSec + Math.min(scDur * 0.22, tpInPad / scPace.elementPace),
      sc.endSec - tpOutPad
    );
    return (
      <>
        <EngravedPlaque
          eyebrow={sc.eyebrow}
          text={sc.title}
          attribution={sc.subtitle}
          sealText="铭刻"
          startSec={sc.startSec}
          endSec={Math.max(sc.startSec + 0.05, sc.endSec)}
          accentColor={scSecondary ?? scAccent}
          fontPreset={scFont}
          zIndex={18}
        />
        {!!sc.takeaways?.length && <ThreePillarTakeaways
          items={sc.takeaways.slice(0,3).map((row,i)=>({...row,
            startSec:sc.startSec+Math.min(.4*(i+1),scDur*.14*(i+1))/scPace.elementPace}))}
          startSec={tpStart}
          endSec={tpEnd}
          tone="dark-bg"
          accentColor={scSecondary ?? scAccent}
          zIndex={22}
        />}
      </>
    );` : `const camSpan = Math.max(0.02, scDur / Math.max(0.25, scPace.cameraPace));
    const kf0 = sc.startSec;
    const kf1 = kf0 + camSpan * 0.5;
    const kf2 = kf0 + camSpan;
    const strokeCol = scSecondary ?? scAccent;
    return (
      <FocusCamera2D
        boundsMode="cover"
        keyframes={[
          { sec: kf0, x: 0.38, y: 0.45, zoom: 1.04, rotateDeg: 0 },
          { sec: kf1, x: 0.52, y: 0.50, zoom: 1.26, rotateDeg: -1.2 },
          { sec: kf2, x: 0.60, y: 0.54, zoom: 1.12, rotateDeg: 0.6 },
        ]}
        zIndex={16}
      >
        <AbsoluteFill
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 28,
            color: scVar === 'D' ? '#181B22' : '#F4F1EA',
          }}
        >
          <KineticText
            text={sc.title}
            startSec={sc.startSec + Math.min(0.15, scDur * 0.14) / scPace.elementPace}
            splitBy="char"
            mode="mask-up"
            style={{
              fontFamily: scFont ? TYPOGRAPHY_PAIRING_PRESETS[scFont].titleFontFamily : undefined,
              fontSize: isPortrait ? 48 : 64,
              fontWeight: scFont ? TYPOGRAPHY_PAIRING_PRESETS[scFont].titleWeight : 700,
              fontSynthesis: 'none',
              letterSpacing: '0.14em',
              textAlign: 'center',
              maxWidth: '86%',
            }}
          />
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 18 }}>
            <AnimatedCounter
              to={100}
              startSec={sc.startSec + Math.min(0.35, scDur * 0.24) / scPace.elementPace}
              durationSec={Math.max(0.08, Math.min(1.4, scDur * 0.55) / scPace.elementPace)}
              suffix="%"
              style={{ fontSize: isPortrait ? 72 : 92, fontWeight: 800, fontSynthesis: 'none', color: scAccent }}
            />
            <span
              style={{
                fontFamily: scFont ? TYPOGRAPHY_PAIRING_PRESETS[scFont].subtitleFontFamily : undefined,
                fontSize: isPortrait ? 22 : 28,
                color: scSecondary ?? undefined,
                opacity: scSecondary ? 0.94 : 0.82,
                borderBottom: scSecondary ? \`2px solid \${scSecondary}\` : undefined,
                paddingBottom: scSecondary ? 4 : undefined,
              }}
            >
              {sc.subtitle}
            </span>
          </div>
          <svg width="460" height="48" viewBox="0 0 460 48">
            <SvgPathReveal
              d="M 10 24 Q 140 6 230 24 T 450 24"
              startSec={sc.startSec + Math.min(0.25, scDur * 0.18) / scPace.elementPace}
              durationSec={Math.max(0.08, Math.min(1.2, scDur * 0.50) / scPace.elementPace)}
              stroke={strokeCol}
              strokeWidth={3}
            />
          </svg>
        </AbsoluteFill>
      </FocusCamera2D>
    );`}
  }

  const t0 = sc.startSec;
  const t1 = Math.max(t0 + 0.01, sc.endSec);
  const camFinale = evaluateCameraRig(
    scCamSec,
    [
      { sec: t0, pos: [-0.25, -0.05, isPortrait ? 3.35 : 3.10], target: [0, 0.15, 0], fov: isPortrait ? 1.40 : 1.54 },
      { sec: t1, pos: [0.35, 0.28, isPortrait ? 2.90 : 2.65], target: [0.12, 0.42, 0], fov: isPortrait ? 1.48 : 1.62 },
    ],
    rigOpts
  );
  const ascend = interpolate(
    scElSec,
    safeRange(sc.startSec + propPad(0.4, scDur), sc.endSec - propPad(0.2, scDur)),
    [0, 0.88],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );
  const cloudSwoop = interpolate(
    scElSec,
    safeRange(sc.startSec, sc.endSec),
    [0.15, 0.88],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );
  const finPad = propPad(0.15, scDur);
  const [finStart, finEnd] = safeRange(
    sc.startSec + Math.min(scDur * 0.25, finPad / scPace.elementPace),
    sc.endSec - finPad
  );

  return (
    <>
      <ShaderCanvas
        fragmentShader={VOLUMETRIC_CLOUD_SEA_SHADER}
        timeOffset={sc.startSec}
        uniforms={{
          u_swoop: cloudSwoop,
          ...cameraToShaderUniforms(camFinale),
          ...(scSecondaryRgb ? { u_sunTint: scSecondaryRgb } : {}),
        }}
        toneMap="aces"
        bloom={0.40}
        bloomTint={scSecondaryRgb}
        quality={previewQuality}
      />
      {ascendRibbonBuf && (
        <ParticleSculptureCanvas
          data={ascendRibbonBuf}
          camera={camFinale}
          ascend={ascend}
          palette={scParticlePalette}
          quality={previewQuality}
          zIndex={18}
        />
      )}
      <CinemaTitle
        eyebrow={sc.eyebrow}
        title={sc.title}
        subtitle={sc.subtitle}
        startSec={finStart}
        endSec={finEnd}
        inDur={Math.min(0.85, scDur * 0.35)}
        outDur={Math.min(0.65, scDur * 0.30)}
        tone="dark-bg"
        accentColor={scAccent}
        fontPreset={scFont}
        zIndex={24}
      />
    </>
  );
};

/**
 * 全能力“能用尽用” 动态 N 幕全套工程骨架（template="${templateName}" v3.18）：
 * - 支持 Gate 0 多流派样片比选 + 按镜头混搭 (sceneVariants / sceneOverrides / __global)；
 * - 彻底消除 4 幕硬编码，支持 0/1..N 幕动态分镜、极短镜头插值保护与 secondaryColor 真实像素接入；
 * - 支持横屏 (16:9) / 竖屏 (9:16) / 方屏 (1:1) 同源剧本动态适配与按需懒构建点云缓存。
 */
export const MainComposition: React.FC<MainCompositionProps & { cinemaScenes?: typeof DEFAULT_SCENES }> = ({
  cinemaScenes: SCENES = DEFAULT_SCENES,
  variant,
  showCredit,
  creditText,
  fidelity,
  fontPreset,
  subtitleBottomPx,
  sceneVariants,
  sceneOverrides,
  previewQuality = 'final',
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const sec = frame / fps;

  const getEffOverride = (sceneId: string): SceneOverrideSpec => ({
    ...(sceneOverrides?.__global ?? {}),
    ...(sceneOverrides?.[sceneId] ?? {}),
  });

  const timelineResolved = useMemo(() => {
    const effMap: Partial<Record<string, SceneOverrideSpec>> | undefined = sceneOverrides?.__global
      ? Object.fromEntries([
          ...Object.entries(sceneOverrides),
          ...SCENES.map((s) => [s.id, { ...(sceneOverrides.__global ?? {}), ...(sceneOverrides[s.id] ?? {}) }]),
        ])
      : sceneOverrides;
    return (
      resolveEffectiveScenes as (
        s: typeof SCENES,
        o: typeof sceneOverrides,
        d?: number
      ) => EffectiveTimelineResult<StoryScene>
    )(SCENES, effMap, CONTENT_DURATION_SEC);
  }, [SCENES, sceneOverrides]);
  const scenes = timelineResolved.scenes;
  const effectiveContentDur = timelineResolved.contentDurationSec;
  const effectiveCues = useMemo(() => timelineResolved.remapCues(SUBTITLE_CUES), [timelineResolved]);
  const active = getActiveScene(sec, scenes);
  const safeZone = getAspectSafeZone(width, height);
  const autoLayout = useCinemaFrame();
  const isLandscape = autoLayout ? ['landscape', 'cinema'].includes(autoLayout.profile) : width >= height;
  const isPortrait = autoLayout ? !isLandscape : safeZone.isPortrait;

  const getSceneVariant = (sceneId: string): VariantId =>
    getEffOverride(sceneId).variant ?? sceneVariants?.[sceneId] ?? variant;
  const getSceneFidelity = (sceneId: string): FidelityId | undefined =>
    getEffOverride(sceneId).fidelity ?? fidelity;
  const getSceneFont = (sceneId: string): TypographyPairingPreset | undefined =>
    getEffOverride(sceneId).fontPreset ?? fontPreset;

  // 按实际激活的 (变体, 精度) 组合懒构建点云缓冲，避免未使用角色消耗首帧 CPU 与显存
  const figureBufMap = useMemo(() => {
    const map = new Map<string, Float32Array>();
    scenes.forEach((sc, idx) => {
      if (idx % 4 !== 0 || sc.visual) return;
      const scVar = getEffOverride(sc.id).variant ?? sceneVariants?.[sc.id] ?? variant;
      const scFid = getEffOverride(sc.id).fidelity ?? fidelity;
      if (scVar !== 'A' && scVar !== 'B' && scVar !== 'E') return;
      const key = \`\${scVar}:\${scFid ?? 'balanced'}\`;
      if (map.has(key)) return;
      if (scVar === 'E') {
        map.set(
          key,
          buildPointCloudFigureBuffer({
            pose: 'holding-lantern',
            headwear: ${isRed} ? 'peaked-cap' : 'none',
            pedestal: 'mist-disc',
            fidelity: scFid,
            starfield: 'galaxy',
            count: previewQuality === 'preview' ? 6000 : 24000,
          })
        );
      } else {
        map.set(
          key,
          buildPointCloudFigureBuffer({
            pose: scVar === 'B' ? 'reaching-monument' : 'standing-gaze',
            headwear: ${isRed} ? 'peaked-cap' : 'none',
            pedestal: ${isRed} || scVar === 'B' ? 'diagonal-crag' : 'mist-disc',
            fidelity: scFid,
            starfield: 'stardust-only',
            count: previewQuality === 'preview' ? 6500 : 26000,
          })
        );
      }
    });
    return map;
  }, [scenes, sceneVariants, sceneOverrides, variant, fidelity, previewQuality]);

  const needAscendRibbon = scenes.some((_, idx) => idx % 4 === 3);
  const ascendRibbonBuf = useMemo(() => {
    if (!needAscendRibbon) return null;
    const pts = generateRibbonParticles(
      (u) => [
        -1.15 + u * 2.30,
        -0.45 + Math.sin(u * Math.PI * 1.4) * 0.65 + u * 0.55,
        -0.30 + Math.cos(u * 4.2) * 0.35,
      ],
      { count: previewQuality === 'preview' ? 4000 : 16000, strands: 5, twistTurns: 1.25 }
    );
    return packParticles(pts);
  }, [needAscendRibbon, previewQuality]);

  const resolveAccent = (sceneId: string, v: VariantId): string =>
    getEffOverride(sceneId).accentColor ??
    (v === 'D' ? '#B83D28' : v === 'E' ? '#48E2FF' : v === 'F' ? '#FF785A' : '#E8BC72');

  const activeSceneId = active?.scene.id ?? scenes[0]?.id ?? 'act-1';
  const activeVar = getSceneVariant(activeSceneId);
  const isLightNow = activeVar === 'D' && !active?.scene.visual;
  const activeOv = getEffOverride(activeSceneId);
  const activeFont = getSceneFont(activeSceneId);
  const activeSubBottom = activeOv.subtitleBottomPx ?? subtitleBottomPx;
  const activeAtmoColor = rgb01ToCssTuple(parseCssColorToRgb01(activeOv.secondaryColor));

  const lastSceneId = scenes[scenes.length - 1]?.id ?? activeSceneId;
  const lastVar = getSceneVariant(lastSceneId);
  const creditTheme: CreditThemePreset =
    lastVar === 'D' ? 'minimal-ivory' : lastVar === 'E' || lastVar === 'F' ? 'cyber-cyan' : 'obsidian-gold';
  const creditFont = getSceneFont(lastSceneId);

  const voiceDimWindows = useMemo(() => cuesToVoiceWindows(effectiveCues), [effectiveCues]);
  const seamKinds: OpticalSeamEvent['kind'][] = ['gold-wipe-r', 'warm-bloom', 'dawn-part'];
  const seamEvents: OpticalSeamEvent[] = scenes.slice(1).map((s, idx) => {
    const nextVar = getSceneVariant(s.id);
    const nextOv = getEffOverride(s.id);
    const prevDur = Math.max(0.05, scenes[idx].endSec - scenes[idx].startSec);
    const curDur = Math.max(0.05, s.endSec - s.startSec);
    const kind = nextOv.light && nextOv.light !== 'none' ? nextOv.light : seamKinds[idx % seamKinds.length];
    const customTint = rgb01ToCssTuple(parseCssColorToRgb01(nextOv.secondaryColor ?? nextOv.accentColor));
    return {
      t: s.startSec,
      halfDur: Math.min(0.48, Math.min(prevDur, curDur) * 0.35),
      kind,
      strength: nextOv.light === 'none' || (!nextOv.light && (nextOv.transition === 'none' || nextOv.transitionFrames === 0)) ? 0 : nextOv.strength,
      tintRgb: customTint ?? (nextVar === 'E' ? '100,226,255' : kind === 'warm-bloom' ? '255,228,176' : '240,204,138'),
    };
  });

  const transitionCycle = ['ink-dip', 'wipe-right', 'rack-push', 'whip-push'] as const;
  const overlayBaseZ = Math.max(28, 10 + scenes.length + 2);

  return (
    <AbsoluteFill style={{ backgroundColor: isLightNow ? '#ECE5D8' : '#05070B' }}>
      <FontLoader />

      {scenes.map((sc, idx) => {
        const scOv = getEffOverride(sc.id);
        const scVar = getSceneVariant(sc.id);
        const scFid = getSceneFidelity(sc.id);
        const scFont = getSceneFont(sc.id);
        const scAccent = resolveAccent(sc.id, scVar);
        const scSecondary = scOv.secondaryColor;
        const scSecondaryRgb = parseCssColorToRgb01(scSecondary);
        const scAccentRgb = scOv.accentColor ? parseCssColorToRgb01(scOv.accentColor) : undefined;
        const scPace = resolveScenePacing(scOv);
        const scDur = Math.max(0.05, sc.endSec - sc.startSec);
        const effInDur = Math.min(scDur * 0.35, scOv.transitionFrames === undefined ? 0.85 / scPace.elementPace : Math.min(3.4, scOv.transitionFrames / fps));
        const effOutDur = Math.min(scDur * 0.35, 0.85);
        const nextSc = idx < scenes.length - 1 ? scenes[idx + 1] : null;
        const nextPace = nextSc ? resolveScenePacing(getEffOverride(nextSc.id)) : null;
        const nextDur = nextSc ? Math.max(0.05, nextSc.endSec - nextSc.startSec) : 0;
        const nx=nextSc ? getEffOverride(nextSc.id) : {};
        const nextInDur = nextSc && nextPace ? Math.min(nextDur * 0.35, nx.transitionFrames === undefined ? 0.85 / nextPace.elementPace : Math.min(3.4,nx.transitionFrames/fps)) : 0;
        const figKey = \`\${scVar}:\${scFid ?? 'balanced'}\`;
        const figBuf = idx % 4 === 0 ? figureBufMap.get(figKey) ?? null : null;
        return (
          <CinemaShot
            key={sc.id}
            sec={sec}
            startSec={sc.startSec}
            endSec={sc.endSec}
            inDur={effInDur}
            outDur={nx.transitionFrames === undefined ? effOutDur : nextInDur}
            outLingerDur={nextInDur}
            inType={idx === 0 ? 'ink-dip' : scOv.transition ?? transitionCycle[idx % transitionCycle.length]}
            outType={idx === scenes.length - 1 ? 'sun-bloom' : nx.transition ?? transitionCycle[(idx + 1) % transitionCycle.length]}
            outOverlap={idx < scenes.length - 1 && nx.transition !== 'none' && nx.transitionFrames !== 0}
            zIndex={10 + idx}
          >
            <CinemaFrameProvider scene={sc} profile={autoLayout?.profile}>
            <DynamicSceneShot
              sc={sc}
              idx={idx}
              sec={sec}
              scVar={scVar}
              scFont={scFont}
              scAccent={scAccent}
              scSecondary={scSecondary}
              scAccentRgb={scAccentRgb}
              scSecondaryRgb={scSecondaryRgb}
              scPace={scPace}
              isLandscape={isLandscape}
              isPortrait={isPortrait}
              previewQuality={previewQuality}
              figureBuf={figBuf}
              ascendRibbonBuf={idx % 4 === 3 ? ascendRibbonBuf : null}
            />
            </CinemaFrameProvider>
          </CinemaShot>
        );
      })}

      {/* 全局氛围避让层、光学切境光缝导演、全画幅自适应安全区字幕与独立署名尾屏 */}
      <AtmosphereLayer
        mode={isLightNow ? 'dust' : activeVar === 'E' ? 'grid-pulse' : 'starfield-bokeh'}
        tone={isLightNow ? 'light-bg' : 'dark-bg'}
        colorRgb={activeAtmoColor}
        dimWindows={voiceDimWindows}
        zIndex={overlayBaseZ}
      />
      <CinemaTransitionDirector sec={sec} events={seamEvents} width={width} height={height} zIndex={overlayBaseZ + 1} />
      {active && (
        <CinemaSubtitles
          cues={effectiveCues}
          tone={isLightNow ? 'light-bg' : 'dark-bg'}
          bottomSafePx={activeSubBottom}
          fontPreset={activeFont}
          maxWidthPct={safeZone.subtitleMaxWidthPct}
          zIndex={overlayBaseZ + 30}
        />
      )}

      {!autoLayout && !isPortrait && (activeVar === 'B' || ${isRed}) && sec < effectiveContentDur && (
        <CinemaLetterbox aspectRatio={2.35} zIndex={overlayBaseZ + 24} />
      )}

      {showCredit && (
        <LightDotCreditCard
          text={creditText}
          startSec={effectiveContentDur}
          endSec={effectiveContentDur + CREDIT_DURATION_SEC}
          theme={creditTheme}
          fontPreset={creditFont}
          layout="layered"
          subLabel="制作"
          zIndex={overlayBaseZ + 37}
        />
      )}
    </AbsoluteFill>
  );
};
`;
}

function collectStageEntries(baseDir, rel = '', dirs = [], files = []) {
  for (const ent of fs.readdirSync(baseDir, { withFileTypes: true })) {
    const relPath = rel ? path.join(rel, ent.name) : ent.name;
    const full = path.join(baseDir, ent.name);
    if (ent.isDirectory()) {
      dirs.push(relPath);
      collectStageEntries(full, relPath, dirs, files);
    } else if (ent.isFile()) {
      files.push(relPath);
    }
  }
  return { dirs, files };
}

function lstatIfExists(file) {
  try {
    return fs.lstatSync(file);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return null;
  }
}

function findStagingParent(absDir) {
  let parent = path.dirname(absDir);
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  return parent;
}

function removeTemporaryDirectory(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    console.warn(`Could not remove temporary directory ${dir}: ${err.message}`);
  }
}

function commitStageTransactionally(stageDir, absDir, targetExistedBefore, installDependencies) {
  const target = lstatIfExists(absDir);
  if (Boolean(target) !== targetExistedBefore) {
    throw new Error(`Target changed during initialization: ${absDir}`);
  }
  if (!target) {
    fs.mkdirSync(path.dirname(absDir), { recursive: true });
    fs.renameSync(stageDir, absDir);
    try {
      if (installDependencies) installDependencies(absDir);
    } catch (err) {
      console.warn(
        `[WARN] Project files were generated at ${absDir}, but dependency installation failed (${err?.message || err}). Fix network/registry issues and re-run install inside the project directory.`
      );
      throw err;
    }
    return;
  }

  // Check the entire generated tree before replacing any existing project paths.
  const { dirs, files } = collectStageEntries(stageDir);
  if (!target.isDirectory()) {
    throw new Error(`Target path exists and is not a directory: ${absDir}`);
  }
  for (const relDir of dirs) {
    const current = lstatIfExists(path.join(absDir, relDir));
    if (current && !current.isDirectory()) {
      throw new Error(`Cannot overwrite existing file with directory (--force preflight conflict): ${relDir}`);
    }
  }
  for (const relFile of files) {
    const current = lstatIfExists(path.join(absDir, relFile));
    if (current && !current.isFile()) {
      throw new Error(`Cannot overwrite existing non-file with file (--force preflight conflict): ${relFile}`);
    }
  }

  const destModules = path.join(absDir, 'node_modules');
  const existingModules = installDependencies ? lstatIfExists(destModules) : null;
  if (existingModules && !existingModules.isDirectory() && !existingModules.isSymbolicLink()) {
    throw new Error('Cannot replace existing node_modules file with installed dependencies.');
  }

  const lockFiles = installDependencies ? ['pnpm-lock.yaml', 'package-lock.json', 'npm-shrinkwrap.json'] : [];
  for (const relFile of lockFiles) {
    const current = lstatIfExists(path.join(absDir, relFile));
    if (current && !current.isFile()) {
      throw new Error(`Cannot back up dependency lockfile: ${relFile}`);
    }
  }

  const backupDir = fs.mkdtempSync(path.join(path.dirname(stageDir), 'rc_init_bak_'));
  const savedModules = path.join(backupDir, 'node_modules');
  const overwrittenBackups = [];
  const createdFiles = [];
  const createdDirs = [];
  let modulesBackedUp = false;
  let installStarted = false;
  let keepBackup = false;
  const backUpFile = (relFile) => {
    const destFile = path.join(absDir, relFile);
    const current = lstatIfExists(destFile);
    if (current) {
      if (!current.isFile()) throw new Error(`Cannot back up non-file: ${relFile}`);
      const bakFile = path.join(backupDir, relFile);
      fs.mkdirSync(path.dirname(bakFile), { recursive: true });
      fs.copyFileSync(destFile, bakFile);
      overwrittenBackups.push({ destFile, bakFile });
    } else {
      createdFiles.push(destFile);
    }
    return destFile;
  };
  try {
    for (const relDir of dirs) {
      const destDir = path.join(absDir, relDir);
      if (!fs.existsSync(destDir)) {
        fs.mkdirSync(destDir);
        createdDirs.push(destDir);
      }
    }
    for (const relFile of files) {
      const destFile = backUpFile(relFile);
      fs.copyFileSync(path.join(stageDir, relFile), destFile);
    }
    if (installDependencies) {
      for (const relFile of lockFiles) backUpFile(relFile);
      if (existingModules) {
        fs.renameSync(destModules, savedModules);
        modulesBackedUp = true;
      }
      // Install at the final path because pnpm on Windows creates absolute junctions.
      installStarted = true;
      installDependencies(absDir);
    }
  } catch (err) {
    const recoveryErrors = [];
    const restore = (action) => {
      try {
        action();
      } catch (recoveryError) {
        recoveryErrors.push(recoveryError);
      }
    };
    if (installStarted) {
      restore(() => {
        if (lstatIfExists(destModules)) fs.renameSync(destModules, path.join(stageDir, 'node_modules'));
        if (modulesBackedUp) fs.renameSync(savedModules, destModules);
      });
    }
    for (const { destFile, bakFile } of overwrittenBackups.reverse()) {
      restore(() => fs.copyFileSync(bakFile, destFile));
    }
    for (const file of createdFiles.reverse()) {
      restore(() => {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      });
    }
    for (const dir of createdDirs.reverse()) {
      restore(() => {
        if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
      });
    }
    if (recoveryErrors.length > 0) {
      keepBackup = true;
      const detail = recoveryErrors.map((error) => error.message).join(', ');
      throw new AggregateError([err, ...recoveryErrors], `Project initialization failed: ${err.message}. Rollback incomplete: ${detail}. Backups retained at: ${backupDir}`);
    }
    throw err;
  } finally {
    if (!keepBackup) removeTemporaryDirectory(backupDir);
  }
}
function scaffoldProject(targetDir, opts) {
  const absDir = path.resolve(targetDir);
  if (['scripts/classroom.mjs', 'scripts/story-cast.mjs', 'src/engine/CourseFilm.tsx'].some((key) =>
      fs.lstatSync(path.join(absDir,key),{throwIfNoEntry:false}))) {
    throw new Error('目标目录含其他发行版的专属模块，请另选空目录。');
  }
  const template = opts.template || 'general';
  if (!['general', 'red-microcourse'].includes(template)) {
    throw new Error(`Unsupported --template '${template}'. Use general or red-microcourse.`);
  }
  const aspectSpec = Object.prototype.hasOwnProperty.call(ASPECT_MAP, opts.aspect) ? ASPECT_MAP[opts.aspect] : undefined;
  if (!aspectSpec) {
    throw new Error(`Unsupported --aspect '${opts.aspect}'. Use 16:9, 9:16, 3:4, 1:1, or 21:9.`);
  }

  let effectiveEngines = opts.engines || 'all';
  if (!['minimal', '2d', '3d', 'all', 'three'].includes(effectiveEngines)) {
    throw new Error(`Unsupported --engines '${effectiveEngines}'. Use minimal, 2d, 3d, all, or three.`);
  }
  if (template === 'red-microcourse' && effectiveEngines !== 'all' && effectiveEngines !== 'three') {
    console.log(`[Note] Template 'red-microcourse' requires full studio bundle; upgrading --engines '${effectiveEngines}' -> 'all'.`);
    effectiveEngines = 'all';
  }
  const includeThree = effectiveEngines === 'three' || Boolean(opts.withThree);
  if (opts.withThree && effectiveEngines !== 'three' && effectiveEngines !== 'all') {
    console.log(`[Note] --with-three requires full 2D/3D studio engines; upgrading --engines '${effectiveEngines}' -> 'three'.`);
    effectiveEngines = 'three';
  }

  let dur = 60;
  if (opts.duration !== undefined) {
    const emptyStr = typeof opts.duration === 'string' && opts.duration.trim() === '';
    const parsedDur = Number(opts.duration);
    if (
      opts.duration === true ||
      opts.duration === false ||
      opts.duration === null ||
      emptyStr ||
      !Number.isFinite(parsedDur) ||
      parsedDur < 1.0
    ) {
      throw new Error(`Invalid --duration '${opts.duration}': expected a finite number >= 1.0.`);
    }
    dur = parsedDur;
  }
  const fps = opts.fps === undefined ? 30 : Number(opts.fps);
  if (
    opts.fps === true ||
    opts.fps === false ||
    opts.fps === null ||
    (typeof opts.fps === 'string' && opts.fps.trim() === '') ||
    !Number.isFinite(fps) ||
    fps <= 0
  ) {
    throw new Error(`Invalid --fps '${opts.fps}': expected a positive number.`);
  }

  const existingTarget = lstatIfExists(absDir);
  if (existingTarget) {
    if (!existingTarget.isDirectory()) throw new Error(`Target path exists and is not a directory: ${absDir}`);
    const existing = fs.readdirSync(absDir);
    if (existing.length > 0 && !opts.force) {
      throw new Error(`Target directory is not empty: ${absDir} (pass --force to overwrite)`);
    }
  }

  // 前置核验所需引擎、脚本、字体和上游许可，任一缺失在触碰目标目录前立即失败。
  const fontMode = opts.fonts || 'all';
  const fontsToCopy = resolveBundledFonts(fontMode);
  const engineFiles = resolveEngineList(effectiveEngines, includeThree);
  const scriptsToCopy = [
    'skills/remotion-cinema-pipeline/scripts/qa-gate-runner.mjs',
    'skills/remotion-cinema-pipeline/scripts/qa-stills-template.mjs',
    'skills/remotion-cinema-pipeline/scripts/render-variants.mjs',
    'skills/remotion-cinema-pipeline/scripts/project-pack.mjs',
    'skills/remotion-cinema-pipeline/scripts/jianying-pack.mjs',
    'skills/remotion-cinema-pipeline/scripts/review-studio.mjs',
    'skills/remotion-cinema-pipeline/scripts/batch-review.mjs',
    'skills/remotion-cinema-pipeline/scripts/layout-audit.mjs',
    'skills/remotion-cinema-pipeline/scripts/render-diagnostics.mjs',
    'skills/remotion-cinema-pipeline/scripts/incremental-render.mjs',
    'skills/remotion-cinema-pipeline/scripts/production.mjs',
    'skills/remotion-cinema-pipeline/scripts/focus-studio.mjs',
    'skills/remotion-cinema-pipeline/scripts/focus-board.mjs',
    'skills/remotion-cinema-pipeline/scripts/bundle-cache.mjs',
    'skills/remotion-cinema-pipeline/scripts/content-audit.cjs',
  ];
  if (effectiveEngines === '3d' || effectiveEngines === 'all' || includeThree) {
    scriptsToCopy.push('skills/webgl2-sdf-particle-sculpture/scripts/bake-stardust-cloud.py');
    scriptsToCopy.push('skills/webgl2-sdf-particle-sculpture/scripts/bake-mesh-to-stardust.py');
  }
  if (effectiveEngines === 'all' || effectiveEngines === 'three') {
    scriptsToCopy.push('skills/cinema-foley-audio-mastering/scripts/audio-mastering-template.py');
  }
  if (Array.isArray(opts._extraRequiredAssets)) {
    for (const rel of opts._extraRequiredAssets) {
      engineFiles.push(rel);
    }
  }

  const pluginLicenseSrc = path.join(PLUGIN_ROOT, 'LICENSE');
  if (!fs.existsSync(pluginLicenseSrc)) throw new Error(`Missing plugin license: ${pluginLicenseSrc}`);
  const assetCopies = [{ src: pluginLicenseSrc, destRel: PLUGIN_NOTICE_NAME }];
  for (const relSrc of engineFiles) {
    const srcPath = path.join(PLUGIN_ROOT, relSrc);
    if (!fs.existsSync(srcPath)) throw new Error(`Missing plugin resource: ${srcPath}`);
    assetCopies.push({ src: srcPath, destRel: path.join('src', 'engine', path.basename(srcPath)) });
  }
  for (const relScr of scriptsToCopy) {
    const srcPath = path.join(PLUGIN_ROOT, relScr);
    if (!fs.existsSync(srcPath)) throw new Error(`Missing plugin script: ${srcPath}`);
    assetCopies.push({ src: srcPath, destRel: path.join('scripts', path.basename(srcPath)) });
  }
  if (fontsToCopy.length > 0) {
    for (const f of fontsToCopy) {
      const srcFont = path.join(PLUGIN_ROOT, BUNDLED_FONT_DIR_REL, f.file);
      if (!fs.existsSync(srcFont)) throw new Error(`Missing bundled plugin font: ${srcFont}`);
      assetCopies.push({ src: srcFont, destRel: path.join('public', 'fonts', f.file) });
    }
    const licenseSrc = path.join(PLUGIN_ROOT, BUNDLED_FONT_DIR_REL, 'FONT_LICENSES.md');
    if (fs.existsSync(licenseSrc)) {
      assetCopies.push({ src: licenseSrc, destRel: path.join('public', 'fonts', 'FONT_LICENSES.md') });
    }
  }

  const pkgName = (opts.name || path.basename(absDir))
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'remotion-cinema-video';

  const packageJson = {
    name: pkgName,
    version: '1.0.0',
    private: true,
    description: `${pkgName} - 纯码影业 Remotion 工程 (${template})`,
    scripts: {
      studio: 'remotion studio src/index.ts',
      typecheck: 'tsc --noEmit',
      'qa:gate1': 'node scripts/qa-gate-runner.mjs gate1 --project .',
      'qa:preview': 'node scripts/qa-gate-runner.mjs preview MainComposition 0-5 --project .',
      'export:deliverables': 'node scripts/qa-gate-runner.mjs deliverables --project . --out-dir out/deliverables',
      render: 'node scripts/qa-gate-runner.mjs render MainComposition --out out/output.mp4 --project .',
      'render:win': 'node scripts/qa-gate-runner.mjs render MainComposition --out out/output.mp4 --project . --gl angle',
      'render:fast': 'node scripts/qa-gate-runner.mjs render-segments MainComposition --out out/output.mp4 --project .',
      'render:patch': 'node scripts/qa-gate-runner.mjs render-segments MainComposition --out out/output.mp4 --project . --only-scenes',
      'qa:gate4': 'node scripts/qa-gate-runner.mjs gate4 out/output.mp4 --project . --from-manifest MainComposition',
      'qa:gate4:silent': 'node scripts/qa-gate-runner.mjs gate4 out/output.mp4 --project . --from-manifest MainComposition --allow-silent',
      'render:variants': 'node scripts/render-variants.mjs --project .',
      'pack:project': 'node scripts/project-pack.mjs --project .',
      'pack:jianying': 'node scripts/jianying-pack.mjs --project .',
      review: 'node scripts/review-studio.mjs --project .',
      'qa:layout': 'node scripts/qa-stills-template.mjs --project . --layout-audit',
      'render:diagnose': 'node scripts/qa-gate-runner.mjs render MainComposition --out out/output.mp4 --project . --diagnostics',
      'render:fast:diagnose': 'node scripts/qa-gate-runner.mjs render-segments MainComposition --out out/output.mp4 --project . --diagnostics',
      'render:smart': 'node scripts/qa-gate-runner.mjs render-segments MainComposition --out out/output.mp4 --project . --smart',
      'render:plan': 'node scripts/qa-gate-runner.mjs render-segments MainComposition --out out/output.mp4 --project . --smart --dry-run',
      animatic: 'node scripts/production.mjs animatic --project .',
      platforms: 'node scripts/production.mjs platforms --project .',
      focus: 'node scripts/qa-gate-runner.mjs focus --project .',
    },
    cinemaScaffold: {
      schema: 1,
      version: readPluginVersion(),
      managed: Object.fromEntries(assetCopies.filter(({ destRel }) => !destRel.startsWith('public' + path.sep))
        .map(({ destRel, src }) => [destRel.split(path.sep).join('/'), crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex')])),
    },
    dependencies: {
      '@remotion/cli': '^4.0.551',
      react: '^19.3.1',
      'react-dom': '^19.3.1',
      remotion: '^4.0.551',
      ...(includeThree ? { three: '^0.188.0' } : {}),
    },
    devDependencies: {
      '@types/react': '^19.3.4',
      ...(includeThree ? { '@types/three': '^0.188.0' } : {}),
      typescript: '^5.9.3',
    },
  };

  const tsconfigJson = {
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
      strict: true,
      noUnusedLocals: true,
      noUnusedParameters: true,
      noImplicitReturns: true,
      esModuleInterop: true,
      skipLibCheck: true,
      forceConsistentCasingInFileNames: true,
      noEmit: true,
    },
    include: ['src'],
  };

  const remotionConfigTs = `import fs from 'node:fs';
import path from 'node:path';
import { Config } from '@remotion/cli/config';

Config.setVideoImageFormat('jpeg');
Config.setOverwriteOutput(true);

function detectSystemBrowser(): string | null {
  const envBin = (process.env.REMOTION_BROWSER_EXECUTABLE || '').trim();
  if (envBin.toLowerCase() === 'download' || envBin.toLowerCase() === 'none') {
    return null;
  }
  if (envBin && fs.existsSync(envBin)) {
    return envBin;
  }
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(
      Boolean
    ) as string[];
    for (const root of roots) {
      candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge'
    );
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const systemBrowser = detectSystemBrowser();
if (systemBrowser) {
  const isHeadlessShell = path.basename(systemBrowser).toLowerCase().includes('headless-shell');
  Config.setBrowserExecutable(systemBrowser);
  Config.setChromeMode(isHeadlessShell ? 'headless-shell' : 'chrome-for-testing');
}
`;

  const pnpmWorkspaceYaml = `allowBuilds:
  esbuild: true
`;

  const gitignore = `node_modules/
out/
out/.segments_*/
scratch/
qa_stills/
.remotion/
*.log
*.mp4
*.mov
`;

  const indexTs = `import { registerRoot } from 'remotion';
import { RemotionRoot } from './Root';

registerRoot(RemotionRoot);
`;

  const localFontFacesCode = fontsToCopy.length > 0
    ? fontsToCopy
        .map(
          (f) =>
            `  { family: '${f.family}', publicPath: 'fonts/${f.file}', weight: '${f.weight}', format: '${f.format}' },`
        )
        .join('\n')
    : `  // { family: 'MaShanZheng', publicPath: 'fonts/MaShanZheng-Regular.ttf', weight: '400', format: 'truetype' },\n  // { family: 'ZCOOLXiaoWei', publicPath: 'fonts/ZCOOLXiaoWei-Regular.ttf', weight: '400', format: 'truetype' },`;

  const fontLoaderTsx = `import React, { useEffect, useMemo } from 'react';
import { continueRender, delayRender, staticFile } from 'remotion';

export interface LocalFontFaceSpec {
  /** CSS font-family 名称，须与标题/字幕/光点署名引用的字体族名一致 */
  family: string;
  /** 位于 public/ 下的本地相对路径（如 'fonts/MaShanZheng-Regular.ttf'），严禁依赖外网字体 CDN */
  publicPath: string;
  /** 可变字体填字重区间（如 '200 900'），静态字重填单值（如 '400'），防止浏览器合成伪粗体粘连 */
  weight?: string;
  /** 字体文件格式 */
  format?: 'truetype' | 'woff2' | 'opentype';
}

/**
 * 本地自托管字体清单（默认预置 6 款 SIL OFL 1.1 免费可商用开源中文艺术字体，授权说明见 public/fonts/FONT_LICENSES.md）：
 * 可按需通过 activeFamilies 按当前预设只预载启用字库。
 */
export const LOCAL_FONT_FACES: readonly LocalFontFaceSpec[] = [
${localFontFacesCode}
];

export interface FontLoaderProps {
  /** 可选仅预载指定字体族列表（默认预载 LOCAL_FONT_FACES 全部本地字库） */
  activeFamilies?: readonly string[];
}

export const FontLoader: React.FC<FontLoaderProps> = ({ activeFamilies }) => {
  const faces = useMemo(() => {
    if (!activeFamilies || activeFamilies.length === 0) return LOCAL_FONT_FACES;
    const set = new Set(activeFamilies);
    const filtered = LOCAL_FONT_FACES.filter((f) => set.has(f.family));
    return filtered.length > 0 ? filtered : LOCAL_FONT_FACES;
  }, [activeFamilies]);

  const css = useMemo(() => {
    const faceRules = faces.map(
      (f) =>
        \`@font-face { font-family: '\${f.family}'; src: url('\${staticFile(f.publicPath)}') format('\${f.format ?? 'truetype'}'); font-weight: \${f.weight ?? '400'}; font-display: block; }\`
    ).join('\\n');
    return \`\${faceRules}\\n* { box-sizing: border-box; }\\n\`;
  }, [faces]);

  useEffect(() => {
    if (faces.length === 0 || typeof document === 'undefined' || !document.fonts) {
      return;
    }
    let finished = false;
    const handle = delayRender('FontLoader: waiting for local fonts');
    const done = () => {
      if (finished) return;
      finished = true;
      continueRender(handle);
    };
    const timer = setTimeout(done, 4000);
    const resolveWeights = (specWeight?: string): string[] => {
      const raw = (specWeight ?? '400').trim().split(/\\s+/).filter(Boolean);
      if (raw.length >= 2) {
        return Array.from(new Set([raw[0], '400', '700', raw[raw.length - 1]]));
      }
      return [raw[0] || '400'];
    };
    const loads = faces.flatMap((f) =>
      resolveWeights(f.weight).map((w) => document.fonts.load(\`\${w} 32px "\${f.family}"\`, '永Aa01'))
    );
    Promise.allSettled([...loads, document.fonts.ready]).then(() => {
      clearTimeout(timer);
      done();
    });
    return () => {
      clearTimeout(timer);
      done();
    };
  }, [faces]);

  return <style>{css}</style>;
};
`;

  const t1 = Number((dur * 0.28).toFixed(2));
  const t2 = Number((dur * 0.55).toFixed(2));
  const t3 = Number((dur * 0.82).toFixed(2));
  const cueStart = Number(Math.min(0.8, dur * 0.12).toFixed(2));
  const cueEnd = Number(Math.min(dur - 0.1, Math.max(cueStart + 0.25, t1 - 0.1)).toFixed(2));
  const isRed = template === 'red-microcourse';

  const timelineTs = `import type { TypographyPairingPreset } from '../engine/CinemaTypography';
import type { TimelineScene, TimelineSubtitleCue } from '../engine/TimelineSync';

/**
 * Gate 0 多流派候选样片标识（开箱预置 6 套；A 为招牌推荐「写意光点人物 + 满屏星尘焦外」）
 */
export type VariantId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
/** 光点雕塑写意 ↔ 拟真 4 档梯度（与 PointCloudFigurePresets.FigureFidelityLevel 同构） */
export type FidelityId = 'abstract' | 'balanced' | 'sculptural' | 'photoreal';

export interface SceneOverrideSpec {
  transition?: import('../engine/CinemaTransitions').CinemaCutType;
  light?: import('../engine/CinemaTransitions').CreativeTransitionKind | 'none';
  transitionFrames?: number;
  strength?: number;
  frameFocus?: import('../engine/TimelineSync').FrameFocus;
  frameFocusByProfile?: import('../engine/TimelineSync').FrameFocusProfiles;
  variant?: VariantId;
  fidelity?: FidelityId;
  fontPreset?: TypographyPairingPreset;
  accentColor?: string;
  secondaryColor?: string;
  /** 单镜头字幕底部安全距微调（像素，如 "字幕提一点" -> 132） */
  subtitleBottomPx?: number;
  /** 整幕通用节奏倍率（当未单独指定 cameraPace / elementPace 时作为回退默认值） */
  paceMultiplier?: number;
  /** 单独调节该幕摄影机运镜推进倍速（1 = 原速，>1 加快） */
  cameraPace?: number;
  /** 单独调节该幕标题/标牌/路径/计数器元素出场节奏倍速 */
  elementPace?: number;
  /** 单独缩放该幕总时长（>0，如 0.75 缩短或 1.25 延长，并自动连带推移后续切点与字幕） */
  durationScale?: number;
}

export type MainCompositionProps = {
  /** Gate 0 全局默认候选样片开关 */
  variant: VariantId;
  /** 按镜头混搭映射（例如 { 'act-1': 'B', 'act-2': 'C', 'act-4': 'A' }，直接让样片局部进入成片） */
  sceneVariants?: Partial<Record<string, VariantId>>;
  /** 单镜头精细调整覆写（独立字体、主配色、字幕安全距与节奏倍率） */
  sceneOverrides?: Partial<Record<string, SceneOverrideSpec>>;
  /** Gate 0 光点雕塑写意 ↔ 拟真梯度开关 */
  fidelity?: FidelityId;
  /** Gate 0 全局字体排印预设开关 */
  fontPreset?: TypographyPairingPreset;
  /** 全局字幕底部安全距覆写（像素） */
  subtitleBottomPx?: number;
  /** 渲染质量档位（'final' 成片 | 'preview' 预览加速） */
  previewQuality?: 'final' | 'preview';
  /** 是否开启片尾独立署名画面（独立切屏呈现，额外时长不计入正片时长要求） */
  showCredit: boolean;
  /** 独立尾屏署名文案 */
  creditText: string;
};

export const FPS = ${fps};
export const WIDTH = ${aspectSpec.width};
export const HEIGHT = ${aspectSpec.height};

/** 正片正文严格时长（秒） */
export const CONTENT_DURATION_SEC = ${dur};
/** 独立尾屏附加时长（秒，不占用正片正文时长预算） */
export const CREDIT_DURATION_SEC = 3.5;

export const DEFAULT_COMPOSITION_PROPS: MainCompositionProps = {
  variant: 'A',
  fidelity: 'balanced',
  fontPreset: '${isRed ? 'epic-serif' : 'editorial-light-serif'}',
  previewQuality: 'final',
  showCredit: false,
  creditText: '${isRed ? '' : '制作：Studio'}',
};

export interface StoryScene extends TimelineScene {
  /** 仅供内容质检识别事先安排的黑场或定帧，单帧闪烁检查始终独立执行。 */
  allowDark?: boolean;
  allowStill?: boolean;
  pins?: {x:number;z:number;label:string;sublabel?:string;appearSec?:number}[];
  routes?: {from:readonly [number,number];control:readonly [number,number];to:readonly [number,number]}[];
  takeaways?: {badge:string;title:string;subtitle:string}[];
  /** 相对于 public 的主体图片，可声明 0–1 焦点及分镜运镜。 */
  visual?: string | { src: string; focusX?: number; focusY?: number };
  motion?: 'push' | 'pull' | 'pan-left' | 'pan-right';
  title: string;
  subtitle: string;
  eyebrow: string;
}

export const SCENES: readonly StoryScene[] = [
  {
    id: 'act-1',
    startSec: 0,
    endSec: ${t1},
    eyebrow: '${isRed ? '第一幕 · 追问' : 'ACT 01 · OPENING CONCEPT'}',
    title: '${isRed ? '从一件旧物说起' : '第一幕 · 光点凝魂与开篇定调'}',
    subtitle: '${isRed ? '它曾经属于谁，又为什么被留下？' : '6-DOF 运镜、空间光影与核心意象亮相'}',
  },
  {
    id: 'act-2',
    startSec: ${t1},
    endSec: ${t2},
    eyebrow: '${isRed ? '第二幕 · 寻访' : 'ACT 02 · 3D DATA & MAP SANDBOX'}',
    title: '${isRed ? '回到故事发生的地方' : '第二幕 · 3D 高程沙盘与路径推演'}',
    subtitle: '${isRed ? '对照年代与地点，寻找当事人的记述。' : '环绕俯拍运镜与三维数据热力峰直观对照'}',
  },
  {
    id: 'act-3',
    startSec: ${t2},
    endSec: ${t3},
    eyebrow: '${isRed ? '第三幕 · 抉择' : 'ACT 03 · KINETIC FOCUS'}',
    title: '${isRed ? '当时的人做了什么选择？' : '第三幕 · 聚焦运镜与动态排印'}',
    subtitle: '${isRed ? '从一个具体的动作，理解彼此的信任。' : '2D 虚拟推拉聚焦、平滑计数与 SVG 路径生长'}',
  },
  {
    id: 'act-4',
    startSec: ${t3},
    endSec: CONTENT_DURATION_SEC,
    eyebrow: '${isRed ? '第四幕 · 今天' : 'ACT 04 · FINALE & ASCENSION'}',
    title: '${isRed ? '把故事带回课堂' : '第四幕 · 星河升腾与余韵留白'}',
    subtitle: '${isRed ? '如果是我们，可以从哪件小事做起？' : '穿云视界升腾收束，静待可选独立尾屏切入'}',
  },
];

export const SUBTITLE_CUES: readonly TimelineSubtitleCue[] = [
  {
    startSec: ${cueStart},
    endSec: ${cueEnd},
    text: '${isRed ? '一件旧物，能留下怎样的记忆？' : '请替换为真实旁白或导入 .srt 字幕（一源多用）。'}',
    ${isRed ? '' : "secondaryText: 'Replace with real narration or parse .srt via TimelineSync.',"}
  },
];
`;

  const projectChoicesTs = `import type { MainCompositionProps } from './timeline';

/**
 * 由 scripts/qa-gate-runner.mjs choice apply / rollback 自动同步的已拍板定稿覆写：
 * 使 npm run studio、裸调 remotion render 与 qa-gate-runner.mjs 始终读取同一份配置。
 */
export const SAVED_CHOICE_PROPS: Partial<MainCompositionProps> = {};
`;

  const useFullComposition = template === 'red-microcourse' || effectiveEngines === '3d' || effectiveEngines === 'all' || includeThree;
  const rootTsx = `import React from 'react';
import { Composition, useVideoConfig } from 'remotion';
import { MainComposition } from './MainComposition';
import { CinemaFrameProvider, CinemaStoryboard, inferFrameProfile, StudioOptions } from './engine/CinemaComposition';
import { FontLoader } from './components/FontLoader';
import { resolveEffectiveScenes } from './engine/TimelineSync';
import { SAVED_CHOICE_PROPS } from './data/projectChoices';
import {
  CONTENT_DURATION_SEC,
  CREDIT_DURATION_SEC,
  DEFAULT_COMPOSITION_PROPS,
  FPS,
  HEIGHT,
  MainCompositionProps,
  SceneOverrideSpec,
  SCENES as DEFAULT_SCENES,
  SUBTITLE_CUES,
  WIDTH,
} from './data/timeline';

const mergeSceneOverrides = (
  base?: Partial<Record<string, SceneOverrideSpec>>,
  saved?: Partial<Record<string, SceneOverrideSpec>>
): Partial<Record<string, SceneOverrideSpec>> | undefined => {
  if (!base && !saved) return undefined;
  const out: Partial<Record<string, SceneOverrideSpec>> = { ...(base ?? {}) };
  if (saved) {
    for (const [k, v] of Object.entries(saved)) {
      if (v) out[k] = { ...(out[k] ?? {}), ...v };
    }
  }
  return out;
};

const EFFECTIVE_DEFAULT_PROPS: MainCompositionProps = {
  ...DEFAULT_COMPOSITION_PROPS,
  ...SAVED_CHOICE_PROPS,
  sceneVariants: {
    ...(DEFAULT_COMPOSITION_PROPS.sceneVariants ?? {}),
    ...(SAVED_CHOICE_PROPS.sceneVariants ?? {}),
  },
  sceneOverrides: mergeSceneOverrides(
    DEFAULT_COMPOSITION_PROPS.sceneOverrides,
    SAVED_CHOICE_PROPS.sceneOverrides
  ),
};

// 内部输入不依赖用户时间线里的类型声明，便于直接复用已有剧本。
type StudioProps = MainCompositionProps & StudioOptions & { cinemaScenes?: typeof DEFAULT_SCENES };
type FilmInput = StudioProps & { __cinemaInput?: StudioProps };

const StudioFilm: React.FC<FilmInput> = (input) => {
  const props = input.__cinemaInput ?? input;
  const SCENES = props.cinemaScenes ?? DEFAULT_SCENES;
  const { id, width, height } = useVideoConfig();
  // 轻量模板依靠构图层绘制主体，完整模板的默认合成保留专用运镜和排版。
  const defaultFraming = ${!useFullComposition};
  const profile = props.cinemaFrame ?? (defaultFraming || id !== 'MainComposition' || SCENES.some((scene) => scene.visual)
    ? inferFrameProfile(width, height) : undefined);
  if (!props.cinemaBoard) {
    return <CinemaFrameProvider profile={profile}><MainComposition {...props} /></CinemaFrameProvider>;
  }
  const timing = resolveEffectiveScenes(SCENES, props.sceneOverrides, CONTENT_DURATION_SEC);
  return <CinemaFrameProvider profile={profile}>
    <FontLoader />
    <CinemaStoryboard scenes={timing.scenes} contentDurationSec={timing.contentDurationSec}
      cues={props.cinemaDraftCues ?? timing.remapCues(SUBTITLE_CUES)}
      showCredit={props.showCredit} creditText={props.creditText} />
  </CinemaFrameProvider>;
};

const resolveMeta = ({ props: input }: { props: FilmInput }) => {
  const props = input.__cinemaInput ?? input;
  const SCENES = props.cinemaScenes ?? DEFAULT_SCENES;
  const { contentDurationSec } = (
    resolveEffectiveScenes as (
      s: typeof SCENES,
      o: typeof props.sceneOverrides,
      d?: number
    ) => ReturnType<typeof resolveEffectiveScenes>
  )(SCENES, props.sceneOverrides, CONTENT_DURATION_SEC);
  const totalSec = contentDurationSec + (props.showCredit ? CREDIT_DURATION_SEC : 0);
  return { durationInFrames: Math.max(1, Math.round(totalSec * FPS)) };
};

/**
 * 同一剧本与时间码同源注册多画幅发行版本：
 * - MainComposition           : 立项首选画幅 (${aspectSpec.width}x${aspectSpec.height})
 * - MainComposition-Landscape : 16:9 横屏版 (1920x1080)
 * - MainComposition-Vertical  : 9:16 竖屏版 (1080x1920)
 * - MainComposition-Feed      : 3:4  信息流版 (1080x1440)
 * - MainComposition-Square    : 1:1  方屏版 (1080x1080)
 * - MainComposition-Cinema    : 21:9 宽银幕版 (2520x1080)
 */
export const RemotionRoot: React.FC = () => {
  const baseFrames = Math.round(CONTENT_DURATION_SEC * FPS);
  return (
    <>
      <Composition
        id="MainComposition"
        component={StudioFilm}
        durationInFrames={baseFrames}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
        defaultProps={EFFECTIVE_DEFAULT_PROPS}
        calculateMetadata={resolveMeta}
      />
      <Composition
        id="MainComposition-Landscape"
        component={StudioFilm}
        durationInFrames={baseFrames}
        fps={FPS}
        width={1920}
        height={1080}
        defaultProps={EFFECTIVE_DEFAULT_PROPS}
        calculateMetadata={resolveMeta}
      />
      <Composition
        id="MainComposition-Vertical"
        component={StudioFilm}
        durationInFrames={baseFrames}
        fps={FPS}
        width={1080}
        height={1920}
        defaultProps={EFFECTIVE_DEFAULT_PROPS}
        calculateMetadata={resolveMeta}
      />
      <Composition
        id="MainComposition-Square"
        component={StudioFilm}
        durationInFrames={baseFrames}
        fps={FPS}
        width={1080}
        height={1080}
        defaultProps={EFFECTIVE_DEFAULT_PROPS}
        calculateMetadata={resolveMeta}
      />
      <Composition id="MainComposition-Feed" component={StudioFilm} durationInFrames={baseFrames}
        fps={FPS} width={1080} height={1440} defaultProps={EFFECTIVE_DEFAULT_PROPS} calculateMetadata={resolveMeta} />
      <Composition id="MainComposition-Cinema" component={StudioFilm} durationInFrames={baseFrames}
        fps={FPS} width={2520} height={1080} defaultProps={EFFECTIVE_DEFAULT_PROPS} calculateMetadata={resolveMeta} />
    </>
  );
};
`;

  const mainCompTsx = useFullComposition ? buildMainCompositionFull(template, includeThree) : buildMainCompositionLight(template);

  // Stage on the target volume so a new project can be published with one rename.
  const stageDir = fs.mkdtempSync(path.join(findStagingParent(absDir), 'rc_init_stage_'));
  try {
    writeTextFile(path.join(stageDir, 'package.json'), JSON.stringify(packageJson, null, 2) + '\n');
    writeTextFile(path.join(stageDir, 'pnpm-workspace.yaml'), pnpmWorkspaceYaml);
    writeTextFile(path.join(stageDir, 'tsconfig.json'), JSON.stringify(tsconfigJson, null, 2) + '\n');
    writeTextFile(path.join(stageDir, 'remotion.config.ts'), remotionConfigTs);
    writeTextFile(path.join(stageDir, '.gitignore'), gitignore);
    writeTextFile(path.join(stageDir, 'public', 'fonts', '.gitkeep'), '');
    writeTextFile(path.join(stageDir, 'public', 'audio', '.gitkeep'), '');
    writeTextFile(path.join(stageDir, 'public', 'assets', '.gitkeep'), '');
    if (includeThree) {
      writeTextFile(path.join(stageDir, 'public', 'models', '.gitkeep'), '');
    }
    writeTextFile(path.join(stageDir, 'src', 'index.ts'), indexTs);
    writeTextFile(path.join(stageDir, 'src', 'components', 'FontLoader.tsx'), fontLoaderTsx);
    writeTextFile(path.join(stageDir, 'src', 'data', 'timeline.ts'), timelineTs);
    writeTextFile(path.join(stageDir, 'src', 'data', 'projectChoices.ts'), projectChoicesTs);
    writeTextFile(path.join(stageDir, 'src', 'Root.tsx'), rootTsx);
    writeTextFile(path.join(stageDir, 'src', 'MainComposition.tsx'), mainCompTsx);

    for (const ac of assetCopies) {
      const destPath = path.join(stageDir, ac.destRel);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.copyFileSync(ac.src, destPath);
    }

    const template = Object.fromEntries(['src/index.ts','src/Root.tsx','src/MainComposition.tsx','src/components/FontLoader.tsx','remotion.config.ts',
      ...Object.keys(packageJson.cinemaScaffold.managed).filter((key) => key.startsWith('src/engine/'))]
      .map((key) => [key, crypto.createHash('sha256').update(fs.readFileSync(path.join(stageDir, key))).digest('hex')]));
    writeTextFile(path.join(stageDir, 'src/data/cinema-deps.json'),
      JSON.stringify({ schema: 1, mode: 'scaffold', template, scenes: {},
        framePolicy: useFullComposition ? 'cinema-1' : 'light-1' }, null, 2) + '\n');

    commitStageTransactionally(stageDir, absDir, Boolean(existingTarget), opts.installDependencies);
  } finally {
    removeTemporaryDirectory(stageDir);
  }

  return {
    dir: absDir,
    template,
    engines: effectiveEngines,
    fontMode,
    pkgName,
    width: aspectSpec.width,
    height: aspectSpec.height,
    fps,
    durationSec: dur,
    enginesCopied: engineFiles.map((f) => path.basename(f)),
    scriptsCopied: scriptsToCopy.map((f) => path.basename(f)),
    fontsCopied: fontsToCopy.map((f) => f.file),
  };
}

function runStrictTscCheck(projDir, typeRoot, label) {
  if (!typeRoot) return;
  const absTypeRoot = path.resolve(typeRoot);
  const tscJs = path.join(absTypeRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  const remPkg = JSON.parse(fs.readFileSync(path.join(absTypeRoot, 'node_modules', 'remotion', 'package.json'), 'utf8'));
  const remTypes = path.join(absTypeRoot, 'node_modules', 'remotion', remPkg.types);
  const baseTsConfig = JSON.parse(fs.readFileSync(path.join(projDir, 'tsconfig.json'), 'utf8'));

  const srcFiles = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ts') || e.name.endsWith('.tsx')) srcFiles.push(p);
    }
  };
  walk(path.join(projDir, 'src'));

  const usesThreeStage = srcFiles.some((f) => path.basename(f) === 'ThreeCinemaStage.tsx');
  const typesThreeDir = path.join(absTypeRoot, 'node_modules', '@types', 'three');
  const hasTypesThree = fs.existsSync(path.join(typesThreeDir, 'index.d.ts'));
  if (usesThreeStage && !hasTypesThree) {
    console.log(`[SKIP-TSC] ${label}: @types/three not installed in --type-root (use a --engines three project to verify ThreeCinemaStage types)`);
    return;
  }

  const tmpTypeCfg = path.join(os.tmpdir(), `init_selftest_tsc_${Date.now()}_${crypto.randomUUID()}.json`);
  try {
    const cfg = {
      compilerOptions: {
        ...baseTsConfig.compilerOptions,
        baseUrl: absTypeRoot,
        typeRoots: [path.join(absTypeRoot, 'node_modules', '@types')],
        paths: {
          react: [path.join(absTypeRoot, 'node_modules', '@types', 'react', 'index.d.ts')],
          'react/*': [path.join(absTypeRoot, 'node_modules', '@types', 'react', '*')],
          remotion: [remTypes],
          ...(hasTypesThree
            ? {
                three: [path.join(typesThreeDir, 'index.d.ts')],
                'three/examples/jsm/*': [path.join(typesThreeDir, 'examples', 'jsm', '*')],
                'three/addons/*': [path.join(typesThreeDir, 'examples', 'jsm', '*')],
              }
            : {}),
        },
      },
      files: srcFiles,
    };
    fs.writeFileSync(tmpTypeCfg, JSON.stringify(cfg, null, 2), 'utf8');
    execFileSync(process.execPath, [tscJs, '-p', tmpTypeCfg], { cwd: absTypeRoot, stdio: 'inherit' });
    console.log(`INIT_CASE_STRICT_TSC_OK ${label} files=${srcFiles.length}`);
  } finally {
    if (fs.existsSync(tmpTypeCfg)) fs.unlinkSync(tmpTypeCfg);
  }
}

function testSingleCase(caseOpts, typeRoot) {
  const tempProj = fs.mkdtempSync(path.join(os.tmpdir(), 'remotion_cinema_init_test_'));
  try {
    const info = scaffoldProject(tempProj, { ...caseOpts, force: true });
    const pluginNotice = fs.readFileSync(path.join(tempProj, PLUGIN_NOTICE_NAME));
    const pluginLicense = fs.readFileSync(path.join(PLUGIN_ROOT, 'LICENSE'));
    if (!pluginNotice.equals(pluginLicense)) {
      throw new Error(`Generated ${PLUGIN_NOTICE_NAME} does not match the plugin license`);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(tempProj, 'package.json'), 'utf8'));
    if (pkg.scripts.render.includes('--crf') || pkg.scripts['render:win'].includes('--crf') || !pkg.scripts['render:fast'] || pkg.scripts['render:fast'].includes('--crf')) {
      throw new Error('Generated render scripts missing render:fast or contain forbidden --crf flag!');
    }
    const workflowCommands = {
      'render:variants': 'render-variants.mjs',
      'pack:project': 'project-pack.mjs',
      'pack:jianying': 'jianying-pack.mjs',
    };
    for (const [alias, file] of Object.entries(workflowCommands)) {
      if (pkg.scripts[alias] !== 'node scripts/' + file + ' --project .' ||
          !fs.statSync(path.join(tempProj, 'scripts', file), { throwIfNoEntry: false })?.isFile()) {
        throw new Error('Generated workflow is missing: ' + alias);
      }
    }
    if (Object.keys(pkg.scripts).some((k) => /^(?:voice:|classroom(?::|$))/.test(k)) ||
        Object.keys(pkg.cinemaScaffold.managed).some((name) => /\/(?:cinema-voice|classroom|story-[^/]+)\.mjs$|\/(?:CourseFilm|StoryStage)\./i.test(name))) {
      throw new Error('生成工程含未公开的入口或不受支持的工具');
    }
    const rootCmdFiles = fs.readdirSync(tempProj).filter((name) => /\.(?:cmd|bat|html)$/i.test(name));
    if (rootCmdFiles.length > 0) {
      throw new Error('Unexpected root launcher/UI file scaffolded: ' + rootCmdFiles.join(', '));
    }
    const actualScripts = fs.readdirSync(path.join(tempProj, 'scripts')).sort();
    const expectedScripts = [...info.scriptsCopied].sort();
    if (JSON.stringify(actualScripts) !== JSON.stringify(expectedScripts) ||
        !actualScripts.includes('content-audit.cjs') ||
        actualScripts.some((name) => name !== 'content-audit.cjs' && !/\.(?:mjs|py)$/i.test(name))) {
      throw new Error(`Unexpected scripts directory contents: actual=${actualScripts.join(',')} expected=${expectedScripts.join(',')}`);
    }
    const pnpmWs = fs.readFileSync(path.join(tempProj, 'pnpm-workspace.yaml'), 'utf8');
    if (!pnpmWs.includes('esbuild: true')) {
      throw new Error('Generated pnpm-workspace.yaml missing esbuild allowBuilds entry!');
    }
    const remCfg = fs.readFileSync(path.join(tempProj, 'remotion.config.ts'), 'utf8');
    if (!remCfg.includes('Config.setBrowserExecutable') || !remCfg.includes('Config.setChromeMode')) {
      throw new Error('Generated remotion.config.ts missing system browser reuse config!');
    }

    const fontLoaderSrc = fs.readFileSync(path.join(tempProj, 'src', 'components', 'FontLoader.tsx'), 'utf8');
    if (!fontLoaderSrc.includes('split(/\\s+/)')) {
      throw new Error('FontLoader.tsx missing valid whitespace regex /\\s+/!');
    }

    const gateRunner = path.join(tempProj, 'scripts', 'qa-gate-runner.mjs');
    const gateOut = execFileSync(process.execPath, [gateRunner, 'gate1', '--project', tempProj, '--no-tsc', '--strict-angle'], {
      cwd: tempProj,
      encoding: 'utf8',
    });
    if (gateOut) process.stdout.write(gateOut);

    runStrictTscCheck(tempProj, typeRoot, `template=${info.template} engines=${info.engines}`);
    return info;
  } finally {
    fs.rmSync(tempProj, { recursive: true, force: true });
  }
}

function runSelfTest(typeRoot) {
  // 0. parseArgs 布尔开关防贪婪吞参回归测试
  const pForce = parseArgs(['--force', 'my-video', '--duration', '4']);
  if (pForce.pos[0] !== 'my-video' || pForce.flags.force !== true || pForce.flags.duration !== '4') {
    throw new Error(`parseArgs failed --force <dir>: ${JSON.stringify(pForce)}`);
  }
  const pForceFalse = parseArgs(['--force', 'false', 'my-video']);
  if (pForceFalse.pos[0] !== 'my-video' || pForceFalse.flags.force !== false) {
    throw new Error(`parseArgs failed --force false <dir>: ${JSON.stringify(pForceFalse)}`);
  }
  const pInstall = parseArgs(['--install', 'my-video', '--help']);
  if (pInstall.pos[0] !== 'my-video' || pInstall.flags.install !== true || pInstall.flags.help !== true) {
    throw new Error(`parseArgs failed --install <dir> --help: ${JSON.stringify(pInstall)}`);
  }
  const pBadForceEq = parseArgs(['./dir', '--force=flase']);
  const pBadForceSpace = parseArgs(['./dir', '--force', 'flase']);
  const pBadInstallEq = parseArgs(['./dir', '--install=garbage']);
  if (pBadForceEq.invalidBoolFlags.length !== 1 || pBadForceEq.flags.force !== false ||
      pBadForceSpace.invalidBoolFlags.length !== 1 || pBadForceSpace.invalidBoolFlags[0].flag !== '--force' ||
      pBadInstallEq.invalidBoolFlags.length !== 1 || pBadInstallEq.flags.install !== false) {
    throw new Error(`parseArgs must collect invalid boolean flags instead of coercing truthy: ${JSON.stringify({ pBadForceEq, pBadForceSpace, pBadInstallEq })}`);
  }
  const protectProj = fs.mkdtempSync(path.join(os.tmpdir(), 'remotion_force_bool_guard_'));
  try {
    const sentinelPkg = '{"name":"user-precious-project"}\n';
    const pkgFile = path.join(protectProj, 'package.json');
    fs.writeFileSync(pkgFile, sentinelPkg, 'utf8');
    for (const badArgs of [['--force=flase'], ['--force', 'flase']]) {
      const res = spawnSync(
        process.execPath,
        [fileURLToPath(import.meta.url), protectProj, '--engines', 'minimal', '--fonts', 'none', ...badArgs],
        { encoding: 'utf8' }
      );
      if (res.status === 0) {
        throw new Error(`Expected init-project ${badArgs.join(' ')} to fail cleanly without overwriting existing project`);
      }
      if (fs.readFileSync(pkgFile, 'utf8') !== sentinelPkg) {
        throw new Error(`init-project ${badArgs.join(' ')} mutated existing package.json on failure`);
      }
    }
  } finally {
    fs.rmSync(protectProj, { recursive: true, force: true });
  }

  // 0b. 非法 --duration 拒收回归测试（严禁 0 变 60 或 -2 变 8）
  for (const badDur of [0, -2, 0.5, 'abc', '', true, false]) {
    const badTarget = path.join(os.tmpdir(), `remotion_bad_dur_${Date.now()}_${crypto.randomUUID()}`);
    let rejected = false;
    try {
      scaffoldProject(badTarget, { name: 'bad-dur', template: 'general', aspect: '16:9', fps: 30, duration: badDur, engines: 'minimal', fonts: 'none' });
    } catch {
      rejected = !fs.existsSync(badTarget);
    } finally {
      if (fs.existsSync(badTarget)) fs.rmSync(badTarget, { recursive: true, force: true });
    }
    if (!rejected) {
      throw new Error(`Invalid --duration '${String(badDur)}' was not rejected cleanly!`);
    }
  }

  // 0c. CLI 实测 `--force <dir> --duration 4` 前置解析、4s 忠实建项与自适应字幕校验
  const cliShortProj = path.join(os.tmpdir(), `remotion_cli_short4s_${Date.now()}`);
  try {
    fs.mkdirSync(cliShortProj, { recursive: true });
    fs.writeFileSync(path.join(cliShortProj, 'keep.txt'), 'ok\n', 'utf8');
    execFileSync(
      process.execPath,
      [fileURLToPath(import.meta.url), '--force', cliShortProj, '--duration', '4', '--engines', 'minimal', '--fonts', 'none'],
      { encoding: 'utf8' }
    );
    const shortTl = fs.readFileSync(path.join(cliShortProj, 'src', 'data', 'timeline.ts'), 'utf8');
    if (!shortTl.includes('export const CONTENT_DURATION_SEC = 4;') || !shortTl.includes('startSec: 0.48') || !shortTl.includes('endSec: 1.02')) {
      throw new Error('4s short-film CLI scaffold did not faithfully emit CONTENT_DURATION_SEC=4 and adaptive SUBTITLE_CUES[0]!');
    }
    if (!shortTl.includes('fidelity?: FidelityId;')) {
      throw new Error('SceneOverrideSpec missing fidelity?: FidelityId!');
    }
    const shortRoot = fs.readFileSync(path.join(cliShortProj, 'src', 'Root.tsx'), 'utf8');
    if (!shortRoot.includes('CONTENT_DURATION_SEC)')) {
      throw new Error('Root.tsx resolveMeta must pass CONTENT_DURATION_SEC to resolveEffectiveScenes!');
    }
    execFileSync(process.execPath, [path.join(cliShortProj, 'scripts', 'qa-gate-runner.mjs'), 'gate1', '--project', cliShortProj, '--no-tsc', '--strict-angle'], {
      cwd: cliShortProj,
      stdio: 'pipe',
    });
    runStrictTscCheck(cliShortProj, typeRoot, 'cli-4s-short');
  } finally {
    fs.rmSync(cliShortProj, { recursive: true, force: true });
  }

  // 0d. 全模板动态幕数（3 幕 / 5 幕 / 0 幕）与极短片尾防倒置编译检查
  const dynProj = fs.mkdtempSync(path.join(os.tmpdir(), 'remotion_dyn_scenes_'));
  try {
    scaffoldProject(dynProj, { name: 'dyn-scenes', template: 'general', aspect: '16:9', fps: 30, duration: 4, engines: '3d', fonts: 'none', force: true });
    const mainCompSrc = fs.readFileSync(path.join(dynProj, 'src', 'MainComposition.tsx'), 'utf8');
    if (
      mainCompSrc.includes('const act1 = scenes[0]') ||
      !mainCompSrc.includes('getEffOverride') ||
      !mainCompSrc.includes('safeRange') ||
      !mainCompSrc.includes('scenes.slice(1)') ||
      !mainCompSrc.includes('scenes.map(') ||
      !mainCompSrc.includes('secondaryColor')
    ) {
      throw new Error('MainComposition.tsx missing dynamic scenes, safeRange, __global or secondaryColor wiring!');
    }
    const tlPath = path.join(dynProj, 'src', 'data', 'timeline.ts');
    const baseTl = fs.readFileSync(tlPath, 'utf8');
    for (const [label, scenesLiteral] of [
      [
        '3-acts',
        `[
  { id: 'act-1', startSec: 0, endSec: 1.4, eyebrow: '01', title: '一幕', subtitle: '副题一' },
  { id: 'act-2', startSec: 1.4, endSec: 2.8, eyebrow: '02', title: '二幕', subtitle: '副题二' },
  { id: 'act-3', startSec: 2.8, endSec: 4, eyebrow: '03', title: '三幕', subtitle: '副题三' },
]`,
      ],
      [
        '5-acts-short-tail',
        `[
  { id: 'act-1', startSec: 0, endSec: 0.9, eyebrow: '01', title: '一幕', subtitle: '副题一' },
  { id: 'act-2', startSec: 0.9, endSec: 1.8, eyebrow: '02', title: '二幕', subtitle: '副题二' },
  { id: 'act-3', startSec: 1.8, endSec: 2.7, eyebrow: '03', title: '三幕', subtitle: '副题三' },
  { id: 'act-4', startSec: 2.7, endSec: 3.1, eyebrow: '04', title: '四幕', subtitle: '副题四' },
  { id: 'act-5', startSec: 3.1, endSec: 4, eyebrow: '05', title: '五幕自定义标题', subtitle: '副题五' },
]`,
      ],
      ['0-acts', '[]'],
    ]) {
      const patchedTl = baseTl.replace(/export const SCENES: readonly StoryScene\[\] = \[[\s\S]*?\];/, `export const SCENES: readonly StoryScene[] = ${scenesLiteral};`);
      fs.writeFileSync(tlPath, patchedTl, 'utf8');
      runStrictTscCheck(dynProj, typeRoot, `dynamic-${label}`);
    }
  } finally {
    fs.rmSync(dynProj, { recursive: true, force: true });
  }

  // 全量 9 档编译矩阵（覆盖 minimal / 2d / 3d / all@9:16 / red-microcourse / three / red-microcourse+with-three / minimal+with-three / 2d+with-three）
  const c1 = testSingleCase({ name: 'test-min', template: 'general', aspect: '16:9', fps: 30, duration: 16, engines: 'minimal', fonts: 'none' }, typeRoot);
  const c2 = testSingleCase({ name: 'test-2d', template: 'general', aspect: '16:9', fps: 30, duration: 16, engines: '2d', fonts: 'core' }, typeRoot);
  const c3 = testSingleCase({ name: 'test-3d', template: 'general', aspect: '16:9', fps: 30, duration: 20, engines: '3d', fonts: 'all' }, typeRoot);
  const c4 = testSingleCase({ name: 'test-all-vert', template: 'general', aspect: '9:16', fps: 30, duration: 16, engines: 'all', fonts: 'core' }, typeRoot);
  const c5 = testSingleCase({ name: 'test-red-mc', template: 'red-microcourse', aspect: '16:9', fps: 30, duration: 20, engines: 'all', fonts: 'all' }, typeRoot);
  const c6 = testSingleCase({ name: 'test-three', template: 'general', aspect: '16:9', fps: 30, duration: 16, engines: 'three', fonts: 'core' }, typeRoot);
  const c7 = testSingleCase({ name: 'test-red-three', template: 'red-microcourse', aspect: '16:9', fps: 30, duration: 16, engines: 'all', withThree: true, fonts: 'core' }, typeRoot);
  const c8 = testSingleCase({ name: 'test-min-with-three', template: 'general', aspect: '16:9', fps: 30, duration: 16, engines: 'minimal', withThree: true, fonts: 'core' }, typeRoot);
  const c9 = testSingleCase({ name: 'test-2d-with-three', template: 'general', aspect: '16:9', fps: 30, duration: 16, engines: '2d', withThree: true, fonts: 'core' }, typeRoot);

  // 新建空目录且依赖安装失败时，应保留已生成源码骨架供用户重跑 install
  const newInstallFailParent = fs.mkdtempSync(path.join(os.tmpdir(), 'remotion_install_keep_'));
  const newInstallFailDir = path.join(newInstallFailParent, 'proj');
  let keptOnInstallFail = false;
  try {
    let threwInstall = false;
    try {
      scaffoldProject(newInstallFailDir, {
        name: 'install-fail-keep',
        template: 'general',
        aspect: '16:9',
        fps: 30,
        duration: 16,
        engines: 'minimal',
        fonts: 'none',
        installDependencies: () => {
          throw new Error('simulated network timeout');
        },
      });
    } catch {
      threwInstall = true;
    }
    keptOnInstallFail = threwInstall && fs.existsSync(path.join(newInstallFailDir, 'package.json')) && fs.existsSync(path.join(newInstallFailDir, 'src', 'MainComposition.tsx'));
  } finally {
    fs.rmSync(newInstallFailParent, { recursive: true, force: true });
  }
  if (!keptOnInstallFail) {
    throw new Error('Install-failure preservation test failed: newly scaffolded project was deleted on install error!');
  }

  // 负向原子回滚测试：缺省资产必须在目标目录创建前干净中止，不留半残工程
  const ghostTarget = path.join(os.tmpdir(), `remotion_atomic_rollback_${Date.now()}`);
  let rollbackBlocked = false;
  try {
    scaffoldProject(ghostTarget, {
      name: 'rollback-test',
      template: 'general',
      aspect: '16:9',
      fps: 30,
      duration: 16,
      engines: 'minimal',
      fonts: 'none',
      _extraRequiredAssets: ['skills/nonexistent/NonExistentModule.ts'],
    });
  } catch {
    rollbackBlocked = !fs.existsSync(ghostTarget);
  } finally {
    if (fs.existsSync(ghostTarget)) fs.rmSync(ghostTarget, { recursive: true, force: true });
  }
  if (!rollbackBlocked) {
    throw new Error('Atomic rollback negative test failed: missing asset did not abort before creating target!');
  }

  // 负向 --force 类型冲突预检与事务保真测试：目标目录存在普通文件 'src' 且已有 'package.json' 时绝不能半覆盖破损原文件
  const forceTarget = fs.mkdtempSync(path.join(os.tmpdir(), 'remotion_force_rollback_'));
  let forceConflictBlocked = false;
  try {
    const sentinelPkg = '{"name":"user-existing-project","keep":true}\n';
    fs.writeFileSync(path.join(forceTarget, 'package.json'), sentinelPkg, 'utf8');
    fs.writeFileSync(path.join(forceTarget, 'src'), 'file-blocking-src-dir\n', 'utf8');
    let threw = false;
    try {
      scaffoldProject(forceTarget, {
        name: 'force-conflict',
        template: 'general',
        aspect: '16:9',
        fps: 30,
        duration: 16,
        engines: 'minimal',
        fonts: 'none',
        force: true,
      });
    } catch {
      threw = true;
    }
    const pkgAfter = fs.readFileSync(path.join(forceTarget, 'package.json'), 'utf8');
    forceConflictBlocked = threw && pkgAfter === sentinelPkg;
  } finally {
    fs.rmSync(forceTarget, { recursive: true, force: true });
  }
  if (!forceConflictBlocked) {
    throw new Error('Force conflict rollback test failed: existing package.json was overwritten or conflict not rejected!');
  }

  const expMin = resolveEngineList('minimal').length;
  const exp2d = resolveEngineList('2d').length;
  const exp3d = resolveEngineList('3d').length;
  const expAll = resolveEngineList('all').length;
  const expThree = resolveEngineList('three').length;
  const expCoreFonts = resolveBundledFonts('core').length;
  const expAllFonts = resolveBundledFonts('all').length;
  if (
    c1.enginesCopied.length !== expMin ||
    c2.enginesCopied.length !== exp2d ||
    c3.enginesCopied.length !== exp3d ||
    c4.enginesCopied.length !== expAll ||
    c5.enginesCopied.length !== expAll ||
    c6.enginesCopied.length !== expThree ||
    c7.enginesCopied.length !== expThree ||
    c8.engines !== 'three' ||
    c9.engines !== 'three' ||
    c8.enginesCopied.length !== expThree ||
    c9.enginesCopied.length !== expThree ||
    !c6.enginesCopied.includes('ThreeCinemaStage.tsx') ||
    !c7.enginesCopied.includes('ThreeCinemaStage.tsx') ||
    !c8.enginesCopied.includes('ThreeCinemaStage.tsx') ||
    !c9.enginesCopied.includes('ThreeCinemaStage.tsx') ||
    c3.scriptsCopied.length !== c1.scriptsCopied.length + 2 ||
    c5.scriptsCopied.length !== c1.scriptsCopied.length + 3 ||
    c6.scriptsCopied.length !== c1.scriptsCopied.length + 3 ||
    !c3.scriptsCopied.includes('bake-stardust-cloud.py') ||
    !c3.scriptsCopied.includes('bake-mesh-to-stardust.py') ||
    !c5.scriptsCopied.includes('bake-stardust-cloud.py') ||
    !c5.scriptsCopied.includes('bake-mesh-to-stardust.py') ||
    c1.fontsCopied.length !== 0 ||
    c2.fontsCopied.length !== expCoreFonts ||
    c3.fontsCopied.length !== expAllFonts
  ) {
    throw new Error('Unexpected scaffold engine/script/font counts in self-test!');
  }
  const pCheckEnv = parseArgs(['--check-env', '--type-root', 'demo-proj']);
  if (pCheckEnv.flags['check-env'] !== true || pCheckEnv.flags['type-root'] !== 'demo-proj') {
    throw new Error(`parseArgs failed --check-env --type-root: ${JSON.stringify(pCheckEnv)}`);
  }
  const envCheckProbe = detectHostEnvironmentSummary(typeRoot);
  if (
    typeof envCheckProbe.nodeVersion !== 'string' ||
    typeof envCheckProbe.hasSystemFfprobe !== 'boolean' ||
    typeof envCheckProbe.hasFfmpeg !== 'boolean' ||
    typeof envCheckProbe.hasFfprobe !== 'boolean' ||
    !envCheckProbe.pythonPackages ||
    typeof envCheckProbe.pythonPackages.numpy !== 'boolean'
  ) {
    throw new Error(`detectHostEnvironmentSummary missing expected fields: ${JSON.stringify(envCheckProbe)}`);
  }
  const fakeBundledRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remotion_cinema_bundled_bin_'));
  try {
    const exeExt = process.platform === 'win32' ? '.exe' : '';
    const compDir = path.join(fakeBundledRoot, 'node_modules', '@remotion', 'compositor-test');
    fs.mkdirSync(compDir, { recursive: true });
    const fakeFfmpeg = path.join(compDir, `ffmpeg${exeExt}`);
    const fakeFfprobe = path.join(compDir, `ffprobe${exeExt}`);
    fs.writeFileSync(fakeFfmpeg, '');
    fs.writeFileSync(fakeFfprobe, '');
    if (findBundledRemotionBin(fakeBundledRoot, 'ffmpeg') !== fakeFfmpeg || findBundledRemotionBin(fakeBundledRoot, 'ffprobe') !== fakeFfprobe) {
      throw new Error('findBundledRemotionBin failed to resolve Remotion compositor binaries in self-test');
    }
  } finally {
    fs.rmSync(fakeBundledRoot, { recursive: true, force: true });
  }
  const strFlagTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remotion_init_strflag_'));
  try {
    const selfUrlPath = fileURLToPath(import.meta.url);
    for (const [idx, badArgs] of [
      ['--pm'],
      ['--pm='],
      ['--template'],
      ['--aspect'],
      ['--engines'],
      ['--fonts'],
      ['--name'],
      ['--name='],
    ].entries()) {
      const targetSub = path.join(strFlagTmp, `bad_${idx}`);
      const subRes = spawnSync(process.execPath, [selfUrlPath, targetSub, ...badArgs], { encoding: 'utf8' });
      if (subRes.status === 0 || fs.existsSync(targetSub)) {
        throw new Error(`Expected init-project.mjs ${badArgs.join(' ')} to fail cleanly without creating target`);
      }
    }
    const badTypeRootRes = spawnSync(process.execPath, [selfUrlPath, '--check-env', '--type-root='], { encoding: 'utf8' });
    if (badTypeRootRes.status === 0) {
      throw new Error('Expected init-project.mjs --type-root= to fail cleanly');
    }
    const typoTarget = path.join(strFlagTmp, 'typo_flag_proj');
    const typoFlagRes = spawnSync(process.execPath, [selfUrlPath, typoTarget, '--fsp', '60'], { encoding: 'utf8' });
    if (typoFlagRes.status === 0 || fs.existsSync(typoTarget)) {
      throw new Error('Expected init-project.mjs to reject unknown option --fsp without creating target directory');
    }
  } finally {
    fs.rmSync(strFlagTmp, { recursive: true, force: true });
  }
  console.log(`INIT_PROJECT_SELFTEST_OK=1 (cases=9, min=${expMin}, 2d=${exp2d}, 3d=${exp3d}, all=${expAll}@9:16, red=${expAll}, three=${expThree}, minThree=${expThree}, 2dThree=${expThree}, short4s=ok, dynScenes=ok, rollback=ok, installKeep=ok, forceConflictSafe=ok, bundledBinLookup=ok)`);
  return 0;
}

const { pos, flags, invalidBoolFlags, unknownFlags } = parseArgs(process.argv.slice(2));
if (unknownFlags.length > 0) {
  console.error(`[FAIL] Unknown option(s): ${unknownFlags.join(', ')}. Run with --help to view supported flags.`);
  process.exit(1);
}
if (invalidBoolFlags.length > 0) {
  const first = invalidBoolFlags[0];
  console.error(`[FAIL] Invalid boolean value '${first.rawValue}' for ${first.flag} (expected true|false|1|0|yes|no|on|off)`);
  process.exit(1);
}
if (Object.prototype.hasOwnProperty.call(flags, 'type-root')) {
  const trVal = flags['type-root'];
  if (trVal === true || typeof trVal !== 'string' || !trVal.trim()) {
    console.error('[FAIL] Option --type-root requires a non-empty value.');
    process.exit(1);
  }
}
const cliTypeRoot = typeof flags['type-root'] === 'string' && flags['type-root'].trim() ? path.resolve(flags['type-root']) : null;
if (flags['self-test']) {
  process.exit(runSelfTest(cliTypeRoot));
}
if (flags['check-env']) {
  process.exit(runHostEnvCheck(cliTypeRoot));
}

function readPluginVersion() {
  for (const rel of ['plugin.json', path.join('.zcode-plugin', 'plugin.json')]) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, rel), 'utf8'));
      if (typeof raw.version === 'string' && raw.version.trim()) {
        return raw.version.trim();
      }
    } catch {
      // try next manifest location
    }
  }
  return 'unknown';
}

function runPkgMgrSync(cmd, args, opts = {}) {
  if (process.platform === 'win32') {
    return execFileSync('cmd.exe', ['/d', '/s', '/c', cmd, ...args], opts);
  }
  return execFileSync(cmd, args, opts);
}

function detectPackageManager(pref = 'auto', install = false) {
  const norm = String(pref || 'auto').toLowerCase();
  if (!['auto', 'npm', 'pnpm'].includes(norm)) {
    throw new Error(`Invalid --pm '${pref}': expected auto, pnpm, or npm.`);
  }
  const checkCmd = (cmd) => {
    try {
      runPkgMgrSync(cmd, ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  if (norm !== 'auto') {
    if (!checkCmd(norm)) throw new Error(`Requested --pm ${norm}, but ${norm} was not found in PATH.`);
    return norm;
  }
  if (checkCmd('pnpm')) return 'pnpm';
  if (install && !checkCmd('npm')) throw new Error('Cannot install dependencies: pnpm and npm were not found in PATH.');
  return 'npm';
}

function installProjectDependencies(pm, targetDir) {
  const installArgs = pm === 'pnpm' ? ['install', '--prefer-offline'] : ['install', '--no-audit', '--no-fund'];
  console.log(`Installing dependencies via ${pm} (${installArgs.join(' ')})...`);
  runPkgMgrSync(pm, installArgs, { cwd: targetDir, stdio: 'inherit' });
}

function probePkgMgrVersion(cmd) {
  try {
    const out = runPkgMgrSync(cmd, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const ver = String(out || '').trim();
    return ver || null;
  } catch {
    return null;
  }
}

function probePythonEnvironment() {
  const candidates = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
  const script = [
    'import importlib.util, json, platform',
    "print(json.dumps({'version': platform.python_version(), 'numpy': importlib.util.find_spec('numpy') is not None, 'scipy': importlib.util.find_spec('scipy') is not None, 'PIL': importlib.util.find_spec('PIL') is not None}))",
  ].join('; ');
  for (const pyCmd of candidates) {
    try {
      const out = execFileSync(pyCmd, ['-c', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const parsed = JSON.parse(String(out || '').trim());
      if (parsed && typeof parsed.version === 'string') {
        return {
          pythonBin: pyCmd,
          pythonVersion: parsed.version,
          pythonPackages: {
            numpy: Boolean(parsed.numpy),
            scipy: Boolean(parsed.scipy),
            PIL: Boolean(parsed.PIL),
          },
        };
      }
    } catch {
      // Ignore missing executable or non-JSON Windows Store alias stub
    }
  }
  return {
    pythonBin: null,
    pythonVersion: null,
    pythonPackages: { numpy: false, scipy: false, PIL: false },
  };
}

function findBundledRemotionBin(rootDir, name) {
  if (!rootDir) return null;
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const remotionDirs = [path.join(rootDir, 'node_modules', '@remotion')];
  try {
    const req = createRequire(path.join(rootDir, 'package.json'));
    for (const hostPkg of ['@remotion/renderer/package.json', '@remotion/cli/package.json']) {
      try {
        const resolved = req.resolve(hostPkg);
        const scopeDir = path.dirname(path.dirname(resolved));
        if (!remotionDirs.includes(scopeDir)) remotionDirs.push(scopeDir);
        if (hostPkg === '@remotion/cli/package.json') {
          try {
            const cliReq = createRequire(resolved);
            const rendPkg = cliReq.resolve('@remotion/renderer/package.json');
            const rendScope = path.dirname(path.dirname(rendPkg));
            if (!remotionDirs.includes(rendScope)) remotionDirs.push(rendScope);
          } catch {
            // ignore
          }
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
  for (const remotionDir of remotionDirs) {
    if (!fs.existsSync(remotionDir)) continue;
    for (const ent of fs.readdirSync(remotionDir)) {
      if (!ent.startsWith('compositor-')) continue;
      const cand = path.join(remotionDir, ent, exe);
      if (fs.existsSync(cand)) return cand;
    }
  }
  return null;
}

function detectHostEnvironmentSummary(typeRoot = null) {
  let browserPath = null;
  const envBin = (process.env.REMOTION_BROWSER_EXECUTABLE || '').trim();
  if (envBin && envBin.toLowerCase() !== 'download' && envBin.toLowerCase() !== 'none' && fs.existsSync(envBin)) {
    browserPath = envBin;
  } else if (envBin.toLowerCase() !== 'download' && envBin.toLowerCase() !== 'none') {
    const candidates = [];
    if (process.platform === 'win32') {
      for (const r of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)) {
        candidates.push(path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'));
        candidates.push(path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      }
    } else if (process.platform === 'darwin') {
      candidates.push(
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Chromium.app/Contents/MacOS/Chromium'
      );
    } else {
      candidates.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
    }
    browserPath = candidates.find((p) => fs.existsSync(p)) || null;
  }
  let hasSystemFfmpeg = false;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    hasSystemFfmpeg = true;
  } catch {
    hasSystemFfmpeg = false;
  }
  let hasSystemFfprobe = false;
  try {
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    hasSystemFfprobe = true;
  } catch {
    hasSystemFfprobe = false;
  }
  const bundledFfmpeg = !hasSystemFfmpeg && typeRoot ? findBundledRemotionBin(typeRoot, 'ffmpeg') : null;
  const bundledFfprobe = !hasSystemFfprobe && typeRoot ? findBundledRemotionBin(typeRoot, 'ffprobe') : null;
  const ffmpegSource = hasSystemFfmpeg ? 'PATH' : bundledFfmpeg ? 'bundled' : null;
  const ffprobeSource = hasSystemFfprobe ? 'PATH' : bundledFfprobe ? 'bundled' : null;
  const ffmpegBin = hasSystemFfmpeg ? 'ffmpeg' : bundledFfmpeg;
  let ffmpegHasH264 = false;
  let ffmpegHasLibx264 = false;
  let ffmpegHasLoudnorm = false;
  if (ffmpegBin) {
    try {
      const encOut = execFileSync(ffmpegBin, ['-hide_banner', '-encoders'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 8000,
      });
      ffmpegHasLibx264 = /\blibx264\b/i.test(encOut);
      ffmpegHasH264 = /\b(?:libx264|h264_nvenc|h264_mf|h264_qsv|h264_amf|h264_videotoolbox)\b/i.test(encOut);
    } catch {
      ffmpegHasH264 = false;
      ffmpegHasLibx264 = false;
    }
    try {
      const fltOut = execFileSync(ffmpegBin, ['-hide_banner', '-filters'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 8000,
      });
      ffmpegHasLoudnorm = /\bloudnorm\b/i.test(fltOut);
    } catch {
      ffmpegHasLoudnorm = false;
    }
  }
  const nodeMajor = Number(String(process.versions.node || '0').split('.')[0]);
  const pnpmVersion = probePkgMgrVersion('pnpm');
  const npmVersion = probePkgMgrVersion('npm');
  const pyEnv = probePythonEnvironment();
  return {
    browserPath,
    hasSystemFfmpeg,
    hasSystemFfprobe,
    ffmpegSource,
    ffprobeSource,
    hasFfmpeg: Boolean(ffmpegSource),
    hasFfprobe: Boolean(ffprobeSource),
    ffmpegHasH264,
    ffmpegHasLibx264,
    ffmpegHasLoudnorm,
    nodeVersion: process.version,
    nodeMajorOk: Number.isFinite(nodeMajor) && nodeMajor >= 18,
    pnpmVersion,
    npmVersion,
    ...pyEnv,
  };
}

function runHostEnvCheck(typeRoot = null) {
  const env = detectHostEnvironmentSummary(typeRoot);
  const ver = readPluginVersion();
  const hasPkgMgr = Boolean(env.pnpmVersion || env.npmVersion);
  const fmtBinLabel = (src, missMsg) =>
    src === 'PATH' ? '已就绪 (PATH)' : src === 'bundled' ? '已就绪 (Remotion bundled)' : missMsg;
  console.log(`纯码影业 · 宿主机运行环境体检 (v${ver})`);
  console.log('[必需基础环境]');
  console.log(`  [${env.nodeMajorOk ? 'OK' : 'MISSING'}] Node.js: ${env.nodeVersion} (推荐 >= v18)`);
  console.log(
    `  [${hasPkgMgr ? 'OK' : 'MISSING'}] 包管理器: ${env.pnpmVersion ? `pnpm ${env.pnpmVersion}` : 'pnpm 未安装'}${
      env.npmVersion ? ` | npm ${env.npmVersion}` : ''
    }${!env.pnpmVersion && env.npmVersion ? ' (建议安装 pnpm 以启用全局硬链接秒装)' : ''}`
  );
  console.log(
    `  [${env.hasFfmpeg ? 'OK' : 'MISSING'}] ffmpeg: ${fmtBinLabel(
      env.ffmpegSource,
      '未在 PATH 中找到 (分段拼接、热修补与 Gate 4 必需；或传 --type-root 复用工程内置二进制)'
    )}`
  );
  if (env.hasFfmpeg) {
    if (!env.ffmpegHasH264) {
      console.log('  [WARN] ffmpeg 编码器能力: 未检测到 libx264 或硬件 H.264 编码器，正式 H.264 成片封装可能失败');
    } else if (!env.ffmpegHasLibx264) {
      console.log('  [WARN] ffmpeg 编码器能力: 未检测到 libx264（仅见硬件 H.264 编码器），软编回退可能不可用');
    }
    if (!env.ffmpegHasLoudnorm) {
      console.log('  [WARN] ffmpeg 滤镜能力: 未检测到 loudnorm 滤镜，Gate 4 True-Peak (dBTP) 检测将被阻断');
    }
  }
  console.log(
    `  [${env.hasFfprobe ? 'OK' : 'MISSING'}] ffprobe: ${fmtBinLabel(
      env.ffprobeSource,
      '未在 PATH 中找到 (成片帧数/音频门禁必需；或传 --type-root 复用工程内置二进制)'
    )}`
  );
  console.log('[推荐浏览器复用]');
  console.log(
    `  [${env.browserPath ? 'OK' : 'WARN'}] Chrome / Edge: ${
      env.browserPath ? `${path.basename(env.browserPath)} (已就绪，免下载无头浏览器)` : '未检测到系统 Chrome/Edge (首次渲染将尝试下载 chrome-for-testing)'
    }`
  );
  console.log('[按需 Python 环境（仅使用离线母带或 3D 点云烘焙时需要）]');
  console.log(`  [${env.pythonBin ? 'OK' : 'WARN'}] Python 3: ${env.pythonBin ? `${env.pythonBin} ${env.pythonVersion}` : '未检测到 Python 3'}`);
  console.log(
    `  [${env.pythonPackages.numpy ? 'OK' : 'WARN'}] numpy: ${
      env.pythonPackages.numpy
        ? '已安装 (audio-mastering-template.py / bake-mesh-to-stardust.py 必装)'
        : '未安装 (基础: pip install -r requirements.txt | 完整: pip install -r requirements.txt scipy Pillow)'
    }`
  );
  console.log(`  [${env.pythonPackages.scipy ? 'OK' : 'INFO'}] scipy: ${env.pythonPackages.scipy ? '已安装' : '未安装 (可选增强；bake-stardust-cloud.py / --sheet4 必需)'}`);
  console.log(`  [${env.pythonPackages.PIL ? 'OK' : 'INFO'}] Pillow (PIL): ${env.pythonPackages.PIL ? '已安装' : '未安装 (可选；bake-stardust-cloud.py / --diag-turntable / --sheet4 必需)'}`);

  const requiredOk = env.nodeMajorOk && hasPkgMgr && env.hasFfmpeg && env.hasFfprobe;
  if (!requiredOk) {
    console.log('建议补齐 [MISSING] 项后再进行全流程视频渲染与 Gate 4 验收。');
    console.log('HOST_ENV_CHECK_OK=0');
    return 1;
  }
  console.log('HOST_ENV_CHECK_OK=1');
  return 0;
}

if (flags.help === true || !pos[0]) {
  console.log(`纯码影业 · 跨平台一键 Remotion 新项目起盘脚手架 (v${readPluginVersion()})`);
  console.log('用法:');
  console.log('  node init-project.mjs <target-dir> [--template general|red-microcourse] [--name my-video]');
  console.log('                                     [--aspect 16:9|9:16|3:4|1:1|21:9] [--fps 30] [--duration 60]');
  console.log('                                     [--engines minimal|2d|3d|all|three] [--with-three] [--fonts all|core|none] [--force]');
  console.log('                                     [--install] [--pm auto|pnpm|npm]');
  console.log('  node init-project.mjs --check-env [--type-root <remotion-project-with-node_modules>]');
  console.log('  node init-project.mjs --self-test [--type-root <remotion-project-with-node_modules>]');
  process.exit(0);
}

for (const reqKey of ['pm', 'name', 'template','story', 'aspect', 'engines', 'fonts']) {
  if (Object.prototype.hasOwnProperty.call(flags, reqKey)) {
    const val = flags[reqKey];
    if (val === true || typeof val !== 'string' || !val.trim()) {
      console.error(`[FAIL] Option --${reqKey} requires a non-empty value.`);
      process.exit(1);
    }
  }
}

const pm = detectPackageManager(typeof flags.pm === 'string' ? flags.pm : 'auto', Boolean(flags.install));
const result = scaffoldProject(pos[0], {
  name: typeof flags.name === 'string' ? flags.name : undefined,
  template: typeof flags.template === 'string' ? flags.template : 'general',
  story: flags.story,
  aspect: typeof flags.aspect === 'string' ? flags.aspect : '16:9',
  fps: flags.fps,
  duration: flags.duration,
  engines: typeof flags.engines === 'string' ? flags.engines : 'all',
  withThree: Boolean(flags['with-three']),
  fonts: typeof flags.fonts === 'string' ? flags.fonts : 'all',
  force: Boolean(flags.force),
  installDependencies: flags.install ? (targetDir) => installProjectDependencies(pm, targetDir) : undefined,
});
const hostEnv = detectHostEnvironmentSummary();
console.log(`PROJECT_INITIALIZED=${result.dir} (template=${result.template})`);
console.log(`  Resolution: ${result.width}x${result.height} @ ${result.fps}fps (${result.durationSec}s + optional credit)`);
console.log(`  MultiAspect: MainComposition, MainComposition-Landscape, MainComposition-Vertical, MainComposition-Square, MainComposition-Feed, MainComposition-Cinema`);
console.log(`  Engines (${result.enginesCopied.length}): ${result.enginesCopied.join(', ')}`);
console.log(`  Scripts (${result.scriptsCopied.length}): ${result.scriptsCopied.join(', ')}`);
console.log(`  Fonts (${result.fontsCopied.length}, mode=${result.fontMode}): ${result.fontsCopied.length ? result.fontsCopied.join(', ') : '(none)'}`);
console.log(`  EnvReuse: pm=${pm}${pm === 'pnpm' ? ' (hardlink store)' : ''}, systemBrowser=${hostEnv.browserPath ? path.basename(hostEnv.browserPath) : 'auto-download'}, systemFfmpeg=${hostEnv.hasSystemFfmpeg ? 'PATH' : 'bundled-fallback'}`);
if (flags.install) {
  console.log(`  Next: cd into project -> ${pm} run qa:gate1`);
} else if (pm === 'pnpm') {
  console.log('  Next: cd into project -> pnpm install --prefer-offline -> pnpm run qa:gate1');
} else {
  console.log('  Next: cd into project -> npm install -> npm run qa:gate1');
}
