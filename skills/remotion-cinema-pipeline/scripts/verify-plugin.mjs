#!/usr/bin/env node
/**
 * 纯码影业 · 插件一体化自检与硬核验收脚本（verify-plugin.mjs）
 *
 * 用法：
 *   node verify-plugin.mjs --mode quick
 *   node verify-plugin.mjs --mode workflow
 *   node verify-plugin.mjs --mode release --type-root <remotion-project-dir>
 *   兼容旧入口：无参数相当于 quick；--type-root 可运行扩展自检；--require-full 等同 release。
 *
 * 检查范围（零外部 npm 依赖，自动适配 Windows / macOS / Linux）：
 *   1. 插件文本文件换行符纯净度（严禁双 CR、混排及纯 CRLF，全量纯 LF）；
 *   2. Markdown 相对路径链接有效性（BROKEN_LINKS === 0）；
 *   3. 隐私路径、常见密钥前缀与可选本地扩展词表脱敏检查（PRIVACY_LEAKS === 0）；
 *   3b-3c. 离线字体完整性、版本单一事实源（plugin.json）、YAML frontmatter、源码枚举与文档计数一致性、技能资产覆盖与 requirements.txt 校验；
 *   4. 插件内置四大脚本自检与宿主机体检（init-project --self-test / --check-env、qa-gate-runner、qa-stills-template、audio-mastering-template）；
 *   5. 传入 --type-root <dir>（指向已安装依赖的 Remotion 工程）时，额外实测：
 *      - 全量 TS/TSX 联合 Barrel 导出与逐文件超严格单文件隔离编译（strict + noUnused* + noImplicitReturns）；
 *      - 连续 C1 注视点绕行与 preflightCameraConstraints、角色微表演与 1 对 1 形变、CSV/GeoJSON、4 轨 SRT、NLE (FCPXML 1.9 + CMX3600 EDL) 往返校验；
 *      - 无头 Chromium WebGL2（Windows 使用 --gl=angle）编连全部着色素、真 Remotion 帧序幂等复核、跨层地形深度遮挡与 GPU 形变、2.5D 视差舞台；
 *      - CLI `qa-stills-template.mjs --check-order` 捕获同持久页状态泄漏、`--only-range` 切换竖屏自动失效缓存；
 *      - 内置 ffmpeg 生成真实静音 MP4 与「低采样峰 / 高采样间真峰值 (dBTP > 0)」陷阱 MP4 并验证 Gate 4 (`loudnorm`-first) 双重拦截；
 *      - `v3.16.1` 选择全链路贯穿：默认出片/裸 `selectComposition` 同步（345f/E/credit）、候选反馈隔离、严格选片校验、多镜跨步回滚及 `credit`/`durationScale` 切点对齐。
 */
import assert from 'node:assert/strict';
import { execFileSync as rawExecFileSync, spawnSync as rawSpawnSync } from 'node:child_process';

function withDefaultSubprocessTimeout(opts, defaultTimeoutMs = 240_000) {
  if (!opts || typeof opts !== 'object') return { timeout: defaultTimeoutMs };
  return opts.timeout === undefined ? { ...opts, timeout: defaultTimeoutMs } : opts;
}

function execFileSync(file, args = [], options = undefined) {
  return rawExecFileSync(file, args, withDefaultSubprocessTimeout(options));
}

function spawnSync(command, args = [], options = undefined) {
  return rawSpawnSync(command, args, withDefaultSubprocessTimeout(options));
}
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..');
const GLSL_HDR_TOKEN = '#version ' + '300 es';

const argv = process.argv.slice(2);
let typeRoot = null;
let requireFull = false;
let explicitMode = null;

function usageError(message) {
  console.error(`[FAIL] ${message}`);
  console.error('Usage: node verify-plugin.mjs --mode quick | --mode workflow | --mode release --type-root <remotion-project-dir>');
  process.exit(1);
}

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === '--type-root' || arg.startsWith('--type-root=')) {
    const value = arg === '--type-root' ? argv[++i] : arg.slice('--type-root='.length);
    if (!value || !value.trim() || value.startsWith('--')) usageError('--type-root requires a Remotion project directory.');
    typeRoot = path.resolve(value);
  } else if (arg === '--mode' || arg.startsWith('--mode=')) {
    const value = arg === '--mode' ? argv[++i] : arg.slice('--mode='.length);
    if (!['quick', 'workflow', 'release'].includes(value)) usageError('--mode must be quick, workflow or release.');
    if (explicitMode && explicitMode !== value) usageError('Conflicting --mode values.');
    explicitMode = value;
  } else if (arg === '--require-full') {
    requireFull = true;
  } else if (arg === '--help' || arg === '-h') {
    console.log('Usage: node verify-plugin.mjs --mode quick | --mode workflow | --mode release --type-root <remotion-project-dir>');
    process.exit(0);
  } else {
    usageError(`Unknown argument: ${arg}`);
  }
}

if (['quick', 'workflow'].includes(explicitMode) && (typeRoot || requireFull)) {
  usageError('--mode ' + explicitMode + ' cannot be combined with --type-root or --require-full.');
}
const verificationMode = explicitMode ?? (requireFull ? 'release' : typeRoot ? 'extended' : 'quick');
const releaseMode = verificationMode === 'release';
requireFull ||= releaseMode;
if (requireFull && !typeRoot) usageError('Release verification requires --type-root <remotion-project-dir>.');
if (releaseMode && !fs.statSync(typeRoot, { throwIfNoEntry: false })?.isDirectory()) {
  usageError('Release verification --type-root must point to an existing Remotion project directory.');
}
console.log(`PLUGIN_VERIFICATION_MODE=${verificationMode}`);

function runTimelineSyncNleContractRegression() {
  const tempBase = fs.realpathSync(os.tmpdir());
  const tmpCrossDir = fs.mkdtempSync(path.join(tempBase, 'cinema-tsync-nle-'));
  try {
    // #08 & #04/#06 & #07: TimelineSync.ts public TypeScript exportFcpxml19, exportCmx3600Edl & validateNleTimelineRoundTrip regression
    const tsSrcPath = path.join(PLUGIN_ROOT, 'skills', 'remotion-cinema-pipeline', 'resources', 'TimelineSync.ts');
    const tsCodeRaw = fs.readFileSync(tsSrcPath, 'utf8');
    const tsCompilerPath = (() => {
      for (const baseRoot of [typeRoot, PLUGIN_ROOT]) {
        if (!baseRoot) continue;
        try {
          return createRequire(path.join(baseRoot, 'package.json')).resolve('typescript');
        } catch {
          // try next root
        }
      }
      return null;
    })();
    const syncArg1 = {
      projectName: 'SyncTest',
      fps: 30,
      width: 1920,
      height: 1080,
      totalFrames: 60,
      segments: [
        { id: 's1', filePath: '../cut#02.mp4', startFrame: 0, endFrame: 29, sourceStartFrame: 0 },
        { id: 's2', filePath: '../s2.mp4', startFrame: 30, endFrame: 59, sourceStartFrame: 0 },
      ],
      audioStems: [{ role: 'music', filePath: '../stems/music.wav', durationFrames: 60 }],
      cues: [
        { startSec: 0.2, endSec: 0.5, text: 'first' },
        { startSec: 1.2, endSec: 1.8, text: 'second' },
        { startSec: 2.5, endSec: 3.0, text: 'oob' },
      ],
    };
    const syncArg2 = {
      projectName: 'SyncTest',
      fps: 30,
      width: 1920,
      height: 1080,
      totalFrames: 60,
      segments: [
        { id: 's1', filePath: '../cut#02.mp4', startFrame: 0, endFrame: 29, sourceStartFrame: 0 },
        { id: 's2', filePath: '../s2.mp4', startFrame: 30, endFrame: 59, sourceStartFrame: 0 },
      ],
      audioStems: [{ role: 'music', filePath: '../stems/music.wav', durationFrames: 60 }],
      cues: [
        { startSec: 0.2, endSec: 0.5, text: 'first' },
        { startSec: 2.5, endSec: 3.0, text: 'oob_edl' },
      ],
    };
    const syncArgOffset = {
      ...syncArg1,
      segments: [
        { id: 's1', filePath: '../cut#02.mp4', startFrame: 0, endFrame: 29, sourceStartFrame: 30, sourceDurationFrames: 90 },
        { id: 's2', filePath: '../s2.mp4', startFrame: 30, endFrame: 59, sourceStartFrame: 0 },
      ],
    };
    const syncRtOpts = { fps: 30, totalFrames: 60, segmentCount: 2, stemCount: 1 };
    const buildBadSyncMarkerXml = (xml) => xml
      .replace(/<asset-clip[^>]*name="s2"[^>]*>[\s\S]*?<\/asset-clip>/, '<asset-clip ref="r_v2" offset="30/30s" name="s2" start="0s" duration="30/30s"/>')
      .replace('value="first"/>', 'value="first"/>\n            <marker start="36/30s" duration="18/30s" value="second"/>');
    const crossPairsPayload = [];
    const crossProj = path.join(tmpCrossDir, 'proj');
    const runnerPath = path.join(SCRIPT_DIR, 'qa-gate-runner.mjs');
    execFileSync(process.execPath, [path.join(SCRIPT_DIR, 'init-project.mjs'), crossProj, '--aspect', '9:16', '--fps', '60', '--duration', '8', '--engines', 'minimal', '--fonts', 'core', '--force'], { stdio: 'pipe' });
    const crossMfPath = path.join(tmpCrossDir, 'cross_mf.json');
    execFileSync(process.execPath, [runnerPath, 'manifest', 'MainComposition-Vertical', '--project', crossProj, '--out', crossMfPath], { stdio: 'pipe' });
    const crossMf = JSON.parse(fs.readFileSync(crossMfPath, 'utf8'));
    const nleNoStemDir = path.join(crossProj, 'out', 'nle_nostem');
    execFileSync(process.execPath, [runnerPath, 'export-nle', 'MainComposition-Vertical', '--project', crossProj, '--out-dir', nleNoStemDir], { stdio: 'pipe' });
    crossPairsPayload.push({
      label: 'cli-8s60fps-nostem-B',
      fcpxml: fs.readFileSync(path.join(nleNoStemDir, 'timeline.fcpxml'), 'utf8'),
      edl: fs.readFileSync(path.join(nleNoStemDir, 'timeline.edl'), 'utf8'),
      expected: { fps: 60, totalFrames: 480, segmentCount: crossMf.scenes.length, stemCount: 0, expectMutedVideoAudio: false, expectedVideoTracks: crossMf.scenes.map(() => 'B') },
    });
    fs.mkdirSync(path.join(crossProj, 'out', 'stems'), { recursive: true });
    fs.writeFileSync(path.join(crossProj, 'out', 'stems', 'music.wav'), Buffer.alloc(44), 'utf8');
    fs.writeFileSync(path.join(crossProj, 'out', 'stems', 'stems_manifest.json'), JSON.stringify({ stems: { music: { file: 'music.wav', gainDb: -3.021 } } }), 'utf8');
    const nleMuteGainDir = path.join(crossProj, 'out', 'nle_mute_gain');
    execFileSync(process.execPath, [runnerPath, 'export-nle', 'MainComposition-Vertical', '--project', crossProj, '--out-dir', nleMuteGainDir], { stdio: 'pipe' });
    crossPairsPayload.push({
      label: 'cli-8s60fps-mute-gain-VA',
      fcpxml: fs.readFileSync(path.join(nleMuteGainDir, 'timeline.fcpxml'), 'utf8'),
      edl: fs.readFileSync(path.join(nleMuteGainDir, 'timeline.edl'), 'utf8'),
      expected: { fps: 60, totalFrames: 480, segmentCount: crossMf.scenes.length, stemCount: 1, expectMutedVideoAudio: true, expectedVideoTracks: crossMf.scenes.map(() => 'V') },
    });
    const nleKeepDir = path.join(crossProj, 'out', 'nle_keep_gain');
    execFileSync(process.execPath, [runnerPath, 'export-nle', 'MainComposition-Vertical', '--project', crossProj, '--out-dir', nleKeepDir, '--keep-video-audio'], { stdio: 'pipe' });
    crossPairsPayload.push({
      label: 'cli-8s60fps-keep-gain-BA',
      fcpxml: fs.readFileSync(path.join(nleKeepDir, 'timeline.fcpxml'), 'utf8'),
      edl: fs.readFileSync(path.join(nleKeepDir, 'timeline.edl'), 'utf8'),
      expected: { fps: 60, totalFrames: 480, segmentCount: crossMf.scenes.length, stemCount: 1, expectMutedVideoAudio: false, expectedVideoTracks: crossMf.scenes.map(() => 'B') },
    });
    const runTimelineSyncExtraAssertions = (mod) => {
      for (const csv of ['t,n\n1934,1,000','x,x\n1,2','t,n\n1934,"1,000','t, \n1,2','t,n\n1934','t,n\n1,"34"5']) {
        let caught = false;
        try { mod.parseCsvDataset(csv); } catch (e) { caught = /CSV/.test(e.message); }
        if (!caught) throw new Error('CSV 结构异常未拒绝');
      }
      const realCsv=mod.parseCsvDataset('\uFEFFt,n,label\r\n1934,"1,000","换行\n和""引号"""');
      if (realCsv.length!==1 || realCsv[0].label!=='换行\n和"引号"' ||
          mod.validateDataSeries(realCsv,{valueField:'n'}).points[0].value!==1000) throw new Error('CSV 引号或千分位丢失');
      if (mod.resolveScenePacing({durationScale:'1.8'}).durationScale!==1.8) throw new Error('Studio 倍率未归一化');
      const srtCues = mod.parseSrt('1\n00:00:00,000 --> 00:00:01,000\n&amp;lt;i&amp;gt;hi&amp;lt;/i&amp;gt; x < 10 && y > 5\n');
      const formattedSrt = mod.formatSrt([{ startSec: 0, endSec: 1, text: 'line1\n\nline2' }]);
      const choiceOk = mod.parseChoiceShorthand(
        'fontPreset="brush-monument",creditText="A, B",sceneA.durationScale="1.5",sceneA.accentColor="#D4AF37"',
        ['sceneA']
      );
      const choiceEmptySub = mod.parseChoiceShorthand('sub=', ['sceneA']);
      const choiceBadNum = mod.parseChoiceShorthand('sceneA.durationScale=""', ['sceneA']);
      const geoParsed = mod.parseGeoJsonToSandbox(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [116.4, 39.9] },
              properties: { name: 'P', value: null },
            },
            {
              type: 'Feature',
              geometry: {
                type: 'Polygon',
                coordinates: [[[116.0, 39.5], [116.8, 39.5], [116.8, 40.2], [116.0, 39.5]]],
              },
              properties: { name: '  ', value: null },
            },
          ],
        })
      );
      const creditBoundary = mod.locateFeedbackTimecode(
        8,
        [{ id: 'act-1', startSec: 0, endSec: 4 }, { id: 'act-2', startSec: 4, endSec: 8 }],
        { showCredit: true, creditDurationSec: 3.5, contentDurationSec: 8 }
      );
      const nonCreditTail = mod.locateFeedbackTimecode(
        8,
        [{ id: 'act-1', startSec: 0, endSec: 4 }, { id: 'act-2', startSec: 4, endSec: 8 }],
        { showCredit: false, creditDurationSec: 3.5, contentDurationSec: 8 }
      );
      const multilineInput = {
        projectName: 'Demo\nProj',
        fps: 30,
        width: 1920,
        height: 1080,
        totalFrames: 60,
        segments: [{ id: 's1', filePath: '../s1.mp4', startFrame: 0, endFrame: 59, sourceStartFrame: 0 }],
        cues: [{ startSec: 0.2, endSec: 1.0, text: '第一行\n第二行' }],
      };
      const multilineFcpxml = mod.exportFcpxml19(multilineInput);
      const multilineEdl = mod.exportCmx3600Edl(multilineInput);
      const multilineEdlRtOk = mod.validateNleTimelineRoundTrip(multilineFcpxml, multilineEdl, { fps: 30, totalFrames: 60, segmentCount: 1, stemCount: 0, expectMutedVideoAudio: false, expectedVideoTracks: ['B'] });
      const bareLineEdlBad = mod.validateNleTimelineRoundTrip(multilineFcpxml, multilineEdl + 'BARE_INJECTED_LINE\n', { fps: 30, totalFrames: 60, segmentCount: 1, stemCount: 0 });
      const silentSegFcpxml = mod.exportFcpxml19({ ...multilineInput, segments: [{ id: 's1', filePath: '../s1.mp4', startFrame: 0, endFrame: 59, sourceStartFrame: 0, hasAudio: false }] });
      const silentSegEdl = mod.exportCmx3600Edl({ ...multilineInput, segments: [{ id: 's1', filePath: '../s1.mp4', startFrame: 0, endFrame: 59, sourceStartFrame: 0, hasAudio: false }] });
      const silentSegRtOk = mod.validateNleTimelineRoundTrip(silentSegFcpxml, silentSegEdl, { fps: 30, totalFrames: 60, segmentCount: 1, stemCount: 0, expectedVideoTracks: ['V'] });
      const gainStemBase = {
        projectName: 'GainMatrix',
        fps: 30,
        width: 1920,
        height: 1080,
        totalFrames: 60,
        segments: [{ id: 's1', filePath: '../s1.mp4', startFrame: 0, endFrame: 59, sourceStartFrame: 0 }],
        audioStems: [{ role: 'music', filePath: '../stems/music.wav', durationFrames: 60, gainDb: -3.021 }],
        cues: [{ startSec: 0.2, endSec: 0.8, text: 'cue1' }],
      };
      const gainMuteXml = mod.exportFcpxml19({ ...gainStemBase, muteVideoAudioWhenStemsAttached: true });
      const gainMuteEdl = mod.exportCmx3600Edl({ ...gainStemBase, muteVideoAudioWhenStemsAttached: true });
      const gainMuteRtOk = mod.validateNleTimelineRoundTrip(gainMuteXml, gainMuteEdl, { fps: 30, totalFrames: 60, segmentCount: 1, stemCount: 1, expectMutedVideoAudio: true, expectedVideoTracks: ['V'] });
      const gainKeepXml = mod.exportFcpxml19({ ...gainStemBase, muteVideoAudioWhenStemsAttached: false });
      const gainKeepEdl = mod.exportCmx3600Edl({ ...gainStemBase, muteVideoAudioWhenStemsAttached: false });
      const gainKeepRtOk = mod.validateNleTimelineRoundTrip(gainKeepXml, gainKeepEdl, { fps: 30, totalFrames: 60, segmentCount: 1, stemCount: 1, expectMutedVideoAudio: false, expectedVideoTracks: ['B'] });
      const mixedSilentMuteOpts = {
        ...gainStemBase,
        segments: [
          { id: 's1', filePath: '../s1.mp4', startFrame: 0, endFrame: 29, sourceStartFrame: 0 },
          { id: 's2', filePath: '../s2_silent.mp4', startFrame: 30, endFrame: 59, sourceStartFrame: 0, hasAudio: false },
        ],
        muteVideoAudioWhenStemsAttached: true,
      };
      const mixedSilentMuteXml = mod.exportFcpxml19(mixedSilentMuteOpts);
      const mixedSilentMuteEdl = mod.exportCmx3600Edl(mixedSilentMuteOpts);
      const mixedSilentMuteRtOk = mod.validateNleTimelineRoundTrip(mixedSilentMuteXml, mixedSilentMuteEdl, {
        fps: 30,
        totalFrames: 60,
        segmentCount: 2,
        stemCount: 1,
        expectMutedVideoAudio: true,
        expectedVideoTracks: ['V', 'V'],
      });
      const edlNoAudioTrackBad = mod.validateNleTimelineRoundTrip(
        gainMuteXml,
        gainMuteEdl.split('\n').filter((l) => !/^\d{3}\s+\S+\s+A\s+C\s+/.test(l)).join('\n'),
        { fps: 30, totalFrames: 60, segmentCount: 1, stemCount: 1, expectMutedVideoAudio: true }
      );
      const edlCrlfRtOk = mod.validateNleTimelineRoundTrip(
        mixedSilentMuteXml,
        mixedSilentMuteEdl.replace(/\n/g, '\r\n'),
        { fps: 30, totalFrames: 60, segmentCount: 2, stemCount: 1, expectMutedVideoAudio: true, expectedVideoTracks: ['V', 'V'] }
      );
      const xmlBadSeqDur = mod.validateNleTimelineRoundTrip(
        mixedSilentMuteXml.replace(/(<sequence\b[^>]*\bduration=")[^"]+(")/, '$130/30s$2'),
        mixedSilentMuteEdl,
        { fps: 30, totalFrames: 60, segmentCount: 2, stemCount: 1, expectMutedVideoAudio: true }
      );
      const xmlBadRef = mod.validateNleTimelineRoundTrip(
        mixedSilentMuteXml.replace(/(<asset-clip\b[^>]*\bref=")r_v1(")/, '$1r_missing$2'),
        mixedSilentMuteEdl,
        { fps: 30, totalFrames: 60, segmentCount: 2, stemCount: 1, expectMutedVideoAudio: true }
      );
      const edlMidGapBad = mod.validateNleTimelineRoundTrip(
        mixedSilentMuteXml,
        mixedSilentMuteEdl.replace('00:00:01:00 00:00:02:00', '00:00:01:05 00:00:02:00'),
        { fps: 30, totalFrames: 60, segmentCount: 2, stemCount: 1, expectMutedVideoAudio: true }
      );
      const edlCutShift1fBad = mod.validateNleTimelineRoundTrip(
        mixedSilentMuteXml,
        mixedSilentMuteEdl
          .replace('00:00:00:00 00:00:01:00 00:00:00:00 00:00:01:00', '00:00:00:00 00:00:01:01 00:00:00:00 00:00:01:01')
          .replace('00:00:00:00 00:00:01:00 00:00:01:00 00:00:02:00', '00:00:00:00 00:00:00:29 00:00:01:01 00:00:02:00'),
        { fps: 30, totalFrames: 60, segmentCount: 2, stemCount: 1, expectMutedVideoAudio: true }
      );
      const edlSrcShiftBad = mod.validateNleTimelineRoundTrip(
        mixedSilentMuteXml,
        mixedSilentMuteEdl.replace('00:00:00:00 00:00:01:00 00:00:00:00 00:00:01:00', '00:00:00:05 00:00:01:05 00:00:00:00 00:00:01:00'),
        { fps: 30, totalFrames: 60, segmentCount: 2, stemCount: 1, expectMutedVideoAudio: true }
      );
      const xmlRepointAssetBad = mod.validateNleTimelineRoundTrip(
        mixedSilentMuteXml.replace(/(<asset-clip\b[^>]*\bref=")r_v2(")/, '$1r_v1$2'),
        mixedSilentMuteEdl,
        { fps: 30, totalFrames: 60, segmentCount: 2, stemCount: 1, expectMutedVideoAudio: true }
      );
      const dblSpaceOpts = {
        projectName: 'DoubleSpace',
        fps: 30,
        width: 160,
        height: 90,
        totalFrames: 60,
        segments: [
          { id: 's1', filePath: '../cut  a.mp4', startFrame: 0, endFrame: 29, sourceStartFrame: 0, hasAudio: false },
          { id: 's2', filePath: '../cut  a.mp4', startFrame: 30, endFrame: 59, sourceStartFrame: 30, hasAudio: false },
        ],
        audioStems: [
          { role: 'music', filePath: '../stems/sfx  2.wav', durationFrames: 60, gainDb: 0 },
          { role: 'foley', filePath: '../stems/foley.wav', durationFrames: 60, gainDb: -2.5 },
        ],
      };
      const dblSpaceXml = mod.exportFcpxml19(dblSpaceOpts);
      const dblSpaceEdl = mod.exportCmx3600Edl(dblSpaceOpts);
      const dblSpaceExp = {
        fps: 30,
        totalFrames: 60,
        segmentCount: 2,
        stemCount: 2,
        segments: dblSpaceOpts.segments,
        audioStems: [
          { role: 'music', filePath: '../stems/sfx  2.wav', clipDurationFrames: 60, assetDurationFrames: 60, gainDb: 0 },
          { role: 'foley', filePath: '../stems/foley.wav', clipDurationFrames: 60, assetDurationFrames: 60, gainDb: -2.5 },
        ],
      };
      const dblSpaceRtOk = mod.validateNleTimelineRoundTrip(dblSpaceXml, dblSpaceEdl, dblSpaceExp);
      const dblSpaceBadCases = [
        ['audio-offset-12', dblSpaceXml.replace('lane="-1" offset="0s"', 'lane="-1" offset="12/30s"'), dblSpaceEdl],
        ['audio-xml-negative-offset', dblSpaceXml.replace('lane="-1" offset="0s"', 'lane="-1" offset="-12/30s"'), dblSpaceEdl],
        ['audio-xml-bad-offset', dblSpaceXml.replace('lane="-1" offset="0s"', 'lane="-1" offset="invalid"'), dblSpaceEdl],
        ['audio-both-wrong-file', dblSpaceXml.replace('ref="r_a1" lane="-1"', 'ref="r_a2" lane="-1"'), dblSpaceEdl.replace('FILE: ../stems/sfx  2.wav', 'FILE: ../stems/foley.wav')],
        ['audio-xml-role', dblSpaceXml.replace('audioRole="music"', 'audioRole="foley"'), dblSpaceEdl],
        ['audio-edl-role', dblSpaceXml, dblSpaceEdl.replace('ROLE: music', 'ROLE: foley')],
        ['audio-xml-gain', dblSpaceXml.replace('amount="-2.5dB"', 'amount="+10dB"'), dblSpaceEdl],
        ['audio-zero-drop-xml', dblSpaceXml.replace('<adjust-volume amount="-2.5dB"/>', ''), dblSpaceEdl],
        ['audio-edl-gain', dblSpaceXml, dblSpaceEdl.replace('GAIN: -2.5dB', 'GAIN: +10dB')],
        ['audio-zero-gain', dblSpaceXml.replace('audioRole="music"/>', 'audioRole="music"><adjust-volume amount="+10dB"/></asset-clip>'), dblSpaceEdl],
        ['audio-wrong-xml-lane', dblSpaceXml.replace('lane="-2"', 'lane="-4"').replace('amount="-2.5dB"', 'amount="+10dB"'), dblSpaceEdl],
        ['video-no-stream', dblSpaceXml.replace('hasVideo="1"', 'hasVideo="0"'), dblSpaceEdl],
        ['audio-xml-noaudio', dblSpaceXml.replace('id="r_a1" name="music" start="0s" duration="60/30s" hasAudio="1"', 'id="r_a1" name="music" start="0s" duration="60/30s" hasAudio="0"'), dblSpaceEdl],
        ['video-edl-extra-event', dblSpaceXml, dblSpaceEdl + '005  S2       V     D    010 00:00:00:00 00:00:01:00 00:00:01:00 00:00:02:00\n'],
        ['video-edl-extra-broken', dblSpaceXml, dblSpaceEdl + '099  BROKEN\n'],
      ].map(([label, x, e]) => ({ label, ok: mod.validateNleTimelineRoundTrip(x, e, dblSpaceExp).ok }));
      // #11, #18, #22 twin regressions in TimelineSync.ts
      const escRoleTsOpts = {
        projectName: 'EscRoleTs',
        fps: 30,
        width: 160,
        height: 90,
        totalFrames: 30,
        segments: [{ id: 's1', filePath: 'file:///C:/dir/cut #1.mp4', startFrame: 0, endFrame: 29, sourceStartFrame: 0, hasAudio: false }],
        audioStems: [{ role: 'bgm&lt;main&gt;', filePath: '../stems/m.wav', durationFrames: 30, gainDb: 0 }],
      };
      const escRoleTsXml = mod.exportFcpxml19(escRoleTsOpts);
      const escRoleTsEdl = mod.exportCmx3600Edl(escRoleTsOpts);
      const escRoleTsRtOk = mod.validateNleTimelineRoundTrip(escRoleTsXml, escRoleTsEdl, {
        fps: 30,
        totalFrames: 30,
        segmentCount: 1,
        stemCount: 1,
        segments: escRoleTsOpts.segments,
        audioStems: [{ role: 'bgm&lt;main&gt;', filePath: '../stems/m.wav', clipDurationFrames: 30, assetDurationFrames: 30, gainDb: 0 }],
      });
      const geoNanRes = mod.parseGeoJsonToSandbox({
        type: 'FeatureCollection',
        features: [
          { type: 'Feature', properties: { name: 'BadPt', value: 1 }, geometry: { type: 'Point', coordinates: [NaN, 30] } },
          { type: 'Feature', properties: { name: 'GoodPt', value: 1 }, geometry: { type: 'Point', coordinates: [120, 30] } },
        ],
      });
      const choiceNumColorErr = mod.parseChoiceShorthand(JSON.stringify({ sceneOverrides: { sceneA: { accentColor: 123 } } }));
      return {
        srtText: srtCues[0]?.text ?? '',
        formattedSrt,
        choiceOk,
        choiceEmptySub,
        choiceBadNum,
        geoParsed,
        creditBoundary,
        nonCreditTail,
        multilineEdl,
        multilineEdlRtOk,
        bareLineEdlBad,
        silentSegRtOk,
        gainMuteXml,
        gainMuteEdl,
        gainMuteRtOk,
        gainKeepXml,
        gainKeepEdl,
        gainKeepRtOk,
        mixedSilentMuteRtOk,
        edlNoAudioTrackBad,
        edlCrlfRtOk,
        xmlBadSeqDur,
        xmlBadRef,
        edlMidGapBad,
        edlCutShift1fBad,
        edlSrcShiftBad,
        xmlRepointAssetBad,
        dblSpaceEdl,
        dblSpaceRtOk,
        dblSpaceBadCases,
        escRoleTsXml,
        escRoleTsRtOk,
        geoNanRes,
        choiceNumColorErr,
      };
    };
    const assertTimelineSyncOutputs = ({ twoSegOut, edlSync, offsetXml, rtOk, rtBad, extraSync }) => {
      assert.equal(rtOk.ok, true, `Expected TimelineSync round-trip ok, got ${JSON.stringify(rtOk.errors)}`);
      assert.ok(twoSegOut.includes('../cut%2302.mp4'), 'TimelineSync must encode # to %23');
      assert.ok(!twoSegOut.includes('value="oob"'), 'TimelineSync must omit out-of-range markers beyond totalFrames');
      assert.ok(!edlSync.includes('oob_edl'), 'TimelineSync exportCmx3600Edl must omit out-of-range cues beyond totalFrames');
      const offsetStemM = offsetXml.match(/<asset-clip[^>]*lane="-1"[^>]*>/);
      assert.ok(offsetStemM && offsetStemM[0].includes('offset="30/30s"'), 'TimelineSync must align stem offset with first segment sourceStartFrame=30');
      assert.ok(twoSegOut.includes('<adjust-volume amount="-96dB"/>'), 'TimelineSync must mute video audio when stems attached');
      const stemIdx = twoSegOut.indexOf('lane="-1"');
      const adjIdx = twoSegOut.indexOf('<adjust-volume amount="-96dB"/>');
      assert.ok(adjIdx >= 0 && stemIdx > adjIdx, 'TimelineSync <adjust-volume> must appear before lane="-1" stems per FCPXML DTD');
      const s2ClipM = twoSegOut.match(/<asset-clip[^>]*name="s2"[^>]*>([\s\S]*?)<\/asset-clip>/);
      assert.ok(s2ClipM && s2ClipM[1].includes('start="6/30s"') && s2ClipM[1].includes('value="second"'), 'TimelineSync must place second-segment marker on s2 with local start=6/30s');
      assert.equal(rtBad.ok, false, 'TimelineSync validateNleTimelineRoundTrip must catch out-of-bounds marker inside clip s1');
      assert.equal(extraSync.srtText, '&lt;i&gt;hi&lt;/i&gt; x < 10 && y > 5', 'parseSrt must single-pass decode &amp;lt; and preserve math comparisons');
      assert.ok(extraSync.formattedSrt.includes('line1\nline2') && !extraSync.formattedSrt.includes('line1\n\nline2'), 'formatSrt must fold blank lines inside cue text');
      assert.equal(extraSync.choiceOk?.errors?.length, 0, `parseChoiceShorthand unexpected errors: ${JSON.stringify(extraSync.choiceOk?.errors)}`);
      assert.equal(extraSync.choiceOk?.fontPreset, 'brush-monument');
      assert.equal(extraSync.choiceOk?.creditText, 'A, B');
      assert.equal(extraSync.choiceOk?.sceneOverrides?.sceneA?.durationScale, 1.5);
      assert.equal(extraSync.choiceOk?.sceneOverrides?.sceneA?.accentColor, '#D4AF37');
      assert.ok((extraSync.choiceEmptySub?.errors?.length ?? 0) > 0, 'parseChoiceShorthand must reject empty sub=');
      assert.equal(extraSync.choiceEmptySub?.subtitleBottomPx, undefined);
      assert.ok((extraSync.choiceBadNum?.errors?.length ?? 0) > 0, 'parseChoiceShorthand must reject invalid empty numeric prop');
      assert.equal(Object.prototype.hasOwnProperty.call(extraSync.choiceBadNum?.sceneOverrides ?? {}, 'sceneA'), false, 'parseChoiceShorthand must not leave empty {} key on failed scene.prop');
      assert.equal(extraSync.geoParsed?.pins?.length, 1, 'parseGeoJsonToSandbox must ignore blank polygon without finite value');
      assert.equal(extraSync.geoParsed?.pins?.[0]?.sublabel, undefined, 'parseGeoJsonToSandbox must not coerce null value to 0 in sublabel');
      assert.equal(extraSync.geoParsed?.peaks?.[0]?.height, 0.58, 'parseGeoJsonToSandbox must fall back to default height 0.58 for null value');
      assert.equal(extraSync.creditBoundary?.sceneId, 'credit', 'locateFeedbackTimecode must map sec===contentDurationSec to credit when showCredit=true');
      assert.equal(extraSync.nonCreditTail?.sceneId, 'act-2', 'locateFeedbackTimecode must map tail sec to last scene when showCredit=false');
      assert.equal(
        extraSync.multilineEdl.split(/\r?\n/).some((l) => l.trim().length > 0 && !/^(?:TITLE:|FCM:|\d{3}\s|\*\s)/.test(l)),
        false,
        'exportCmx3600Edl must strip newlines in projectName and cue text'
      );
      assert.equal(extraSync.bareLineEdlBad.ok, false, 'validateNleTimelineRoundTrip must reject malformed bare lines in EDL');
      assert.equal(extraSync.multilineEdlRtOk?.ok, true, `Stemless AV round-trip failed: ${JSON.stringify(extraSync.multilineEdlRtOk?.errors)}`);
      assert.equal(extraSync.silentSegRtOk?.ok, true, `Silent segment V-track round-trip failed: ${JSON.stringify(extraSync.silentSegRtOk?.errors)}`);
      assert.equal(extraSync.gainMuteRtOk?.ok, true, `Muted master + gained stem round-trip failed: ${JSON.stringify(extraSync.gainMuteRtOk?.errors)}`);
      assert.equal(extraSync.gainKeepRtOk?.ok, true, `Keep video audio + gained stem round-trip failed: ${JSON.stringify(extraSync.gainKeepRtOk?.errors)}`);
      assert.equal(extraSync.mixedSilentMuteRtOk?.ok, true, `Mixed audio + silent self-closing segment muted round-trip failed: ${JSON.stringify(extraSync.mixedSilentMuteRtOk?.errors)}`);
      assert.equal(extraSync.edlNoAudioTrackBad?.ok, false, 'TimelineSync validateNleTimelineRoundTrip must reject missing EDL A stem event when stemCount > 0');
      assert.equal(extraSync.edlCrlfRtOk?.ok, true, `TimelineSync CRLF EDL round-trip failed: ${JSON.stringify(extraSync.edlCrlfRtOk?.errors)}`);
      assert.equal(extraSync.xmlBadSeqDur?.ok, false, 'TimelineSync validateNleTimelineRoundTrip must reject mismatched <sequence duration>');
      assert.equal(extraSync.xmlBadRef?.ok, false, 'TimelineSync validateNleTimelineRoundTrip must reject missing <asset-clip ref>');
      assert.equal(extraSync.edlMidGapBad?.ok, false, 'TimelineSync validateNleTimelineRoundTrip must reject tampered intermediate EDL cut');
      assert.equal(extraSync.edlCutShift1fBad?.ok, false, 'TimelineSync validateNleTimelineRoundTrip must reject 1-frame contiguous cut shift between FCPXML and EDL');
      assert.equal(extraSync.edlSrcShiftBad?.ok, false, 'TimelineSync validateNleTimelineRoundTrip must reject simultaneous EDL source in/out shift');
      assert.equal(extraSync.xmlRepointAssetBad?.ok, false, 'TimelineSync validateNleTimelineRoundTrip must reject repointing clip #2 to clip #1 declared asset');
      assert.ok(extraSync.dblSpaceEdl?.includes('* FROM CLIP NAME: ../cut  a.mp4'), 'exportCmx3600Edl must preserve consecutive spaces in video path');
      assert.ok(extraSync.dblSpaceEdl?.includes('FILE: ../stems/sfx  2.wav'), 'exportCmx3600Edl must preserve consecutive spaces in audio stem path');
      assert.equal(extraSync.dblSpaceRtOk?.ok, true, `Double-space two-stem TimelineSync round-trip failed: ${JSON.stringify(extraSync.dblSpaceRtOk?.errors)}`);
      for (const badCase of extraSync.dblSpaceBadCases ?? []) {
        assert.equal(badCase.ok, false, `TimelineSync validateNleTimelineRoundTrip must reject tampered '${badCase.label}'`);
      }
      assert.ok(extraSync.gainKeepXml.includes('amount="-3.021dB"') && !extraSync.gainKeepXml.includes('amount="-96dB"'));
      assert.notEqual(extraSync.gainMuteEdl, extraSync.gainKeepEdl, 'exportCmx3600Edl must change V->B when muteVideoAudioWhenStemsAttached=false');
      assert.ok(extraSync.escRoleTsXml.includes('file:///C:/dir/cut%20%231.mp4'), 'TimelineSync toFcpxmlMediaSrc must percent-encode # and spaces in file:// URIs');
      assert.equal(extraSync.escRoleTsRtOk?.ok, true, `TimelineSync single-pass XML unescape roundtrip failed: ${JSON.stringify(extraSync.escRoleTsRtOk?.errors)}`);
      assert.equal(extraSync.geoNanRes?.pins?.length, 1, 'parseGeoJsonToSandbox must drop NaN coordinate features');
      assert.ok((extraSync.choiceNumColorErr?.errors?.length ?? 0) > 0, 'parseChoiceShorthand JSON must reject numeric accentColor');
    };
    const runCrossNlePairs = (mod) => {
      for (const pair of crossPairsPayload) {
        const res = mod.validateNleTimelineRoundTrip(pair.fcpxml, pair.edl, pair.expected);
        assert.equal(res.ok, true, `Cross CLI -> TimelineSync roundtrip '${pair.label}' failed: ${JSON.stringify(res.errors)}`);
      }
    };
    if (tsCompilerPath) {
      const ts = createRequire(import.meta.url)(tsCompilerPath);
      const compiledSync = ts.transpileModule(tsCodeRaw, {
        compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, strict: true },
      }).outputText;
      const syncMod = { exports: {} };
      const fn = new Function('exports', 'module', 'require', compiledSync);
      fn(syncMod.exports, syncMod, createRequire(tsSrcPath));
      const twoSegOut = syncMod.exports.exportFcpxml19(syncArg1);
      const edlSync = syncMod.exports.exportCmx3600Edl(syncArg2);
      const offsetXml = syncMod.exports.exportFcpxml19(syncArgOffset);
      const rtOk = syncMod.exports.validateNleTimelineRoundTrip(twoSegOut, edlSync, syncRtOpts);
      const rtBad = syncMod.exports.validateNleTimelineRoundTrip(buildBadSyncMarkerXml(twoSegOut), edlSync, syncRtOpts);
      const extraSync = runTimelineSyncExtraAssertions(syncMod.exports);
      assertTimelineSyncOutputs({ twoSegOut, edlSync, offsetXml, rtOk, rtBad, extraSync });
      runCrossNlePairs(syncMod.exports);
    } else if (Number(process.versions.node.split('.')[0]) >= 22) {
      const nodeTsEval = [
        'const mod = await import(process.env.TIMELINE_SYNC_URL);',
        'const p = JSON.parse(process.env.TIMELINE_SYNC_PAYLOAD);',
        'const twoSegOut = mod.exportFcpxml19(p.syncArg1);',
        'const edlSync = mod.exportCmx3600Edl(p.syncArg2);',
        'const offsetXml = mod.exportFcpxml19(p.syncArgOffset);',
        'const rtOk = mod.validateNleTimelineRoundTrip(twoSegOut, edlSync, p.rtOpts);',
        `const badXml = (${buildBadSyncMarkerXml.toString()})(twoSegOut);`,
        'const rtBad = mod.validateNleTimelineRoundTrip(badXml, edlSync, p.rtOpts);',
        `const extraSync = (${runTimelineSyncExtraAssertions.toString()})(mod);`,
        'const crossResults = p.crossPairsPayload.map((pair) => ({ label: pair.label, res: mod.validateNleTimelineRoundTrip(pair.fcpxml, pair.edl, pair.expected) }));',
        'process.stdout.write(JSON.stringify({ twoSegOut, edlSync, offsetXml, rtOk, rtBad, extraSync, crossResults }));',
      ].join(' ');
      const tsRun = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', nodeTsEval], {
        encoding: 'utf8',
        env: {
          ...process.env,
          TIMELINE_SYNC_URL: pathToFileURL(tsSrcPath).href,
          TIMELINE_SYNC_PAYLOAD: JSON.stringify({ syncArg1, syncArg2, syncArgOffset, rtOpts: syncRtOpts, crossPairsPayload }),
        },
      });
      assert.equal(tsRun.status, 0, `TimelineSync Node native TS check failed: ${tsRun.stderr || tsRun.stdout}`);
      const tsParsed = JSON.parse(tsRun.stdout);
      assertTimelineSyncOutputs(tsParsed);
      for (const cr of tsParsed.crossResults) {
        assert.equal(cr.res.ok, true, `Cross CLI -> TimelineSync roundtrip '${cr.label}' failed: ${JSON.stringify(cr.res.errors)}`);
      }
    } else {
      assert.ok(tsCodeRaw.includes('encodeURIComponent') && tsCodeRaw.includes('adjust-volume') && tsCodeRaw.includes('markersBySeg'), 'TimelineSync.ts must contain URI encoding, stem mute, and per-segment marker logic');
    }
    console.log('TIMELINE_SYNC_NLE_ROUNDTRIP_OK=1');
  } finally {
    if (path.dirname(tmpCrossDir) === tempBase && path.basename(tmpCrossDir).startsWith('cinema-tsync-nle-')) {
      fs.rmSync(tmpCrossDir, { recursive: true, force: true });
    }
  }
}

// 发布边界必须检查实际生成的工程与打包结果，不能只检查命令帮助。
function checkDistribution(tmp, runNode, runMediaBin) {
  const init = path.join(SCRIPT_DIR, 'init-project.mjs');
  const pack = path.join(SCRIPT_DIR, 'project-pack.mjs');
  const project = path.join(tmp, 'distribution');
  const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const forbidden = /(?:^|\/)(?:cinema-voice|classroom|story-[^/]+|verify-classroom)\.mjs$|\/(?:CourseFilm|StoryStage)\./i;
  for (const dir of ['scripts', 'resources']) {
    for (const file of fs.readdirSync(path.resolve(SCRIPT_DIR, '..', dir))) {
      assert.ok(!forbidden.test(dir + '/' + file), 'Unexpected module in distribution: ' + file);
    }
  }
  for (const args of [['--template','classroom'],['--story','object']]) {
    const bad = path.join(tmp,'unsupported');
    const result = runNode([init,bad,...args], 'reject unsupported entry', {allowFailure:true});
    assert.equal(result.status,1);
    assert.ok(!fs.existsSync(bad));
  }
  runNode([init,project,'--engines','minimal','--fonts','none','--duration','3','--fps','24'], 'public scaffold');
  const commands=json(path.join(project,'package.json')).scripts;
  for (const key of ['animatic','platforms','focus','render:smart','render:plan','review','pack:project']) assert.ok(commands[key],key);
  assert.ok(!Object.keys(commands).some(k=>/^(?:classroom(?::|$)|voice:)/.test(k)));
  const sampleDir=path.join(project,'public','audio','voice-samples');
  fs.mkdirSync(sampleDir,{recursive:true});
  fs.writeFileSync(path.join(sampleDir,'reference.wav'),'not a public asset');
  const oldTool=path.join(project,'scripts','cinema-voice.mjs');
  fs.writeFileSync(oldTool,'// previous project extension\n',{flag:'wx'});
  const portable=path.join(tmp,'portable-public');
  runNode([pack,'--project',project,'--out',portable], 'pack template');
  runNode([pack,'--verify',portable,'--require-complete'], 'verify clean template package');
  const mf=json(path.join(portable,'project-pack-manifest.json'));
  assert.ok(!mf.files.some(f=>forbidden.test(f.path)||f.path.includes('/voice-samples/')));
  assert.ok(fs.existsSync(oldTool)&&fs.existsSync(path.join(sampleDir,'reference.wav')));
  assert.ok(mf.files.some(f=>f.path==='scripts/content-audit.cjs'));
  const exclusive=path.join(project,'scripts','classroom.mjs');
  fs.writeFileSync(exclusive,'// incompatible extension',{flag:'wx'});
  const blocked=path.join(tmp,'blocked');
  const rejected=runNode([pack,'--project',project,'--out',blocked,'--allow-missing'],'reject cross-edition project',{allowFailure:true});
  assert.notEqual(rejected.status,0);
  assert.ok(!fs.existsSync(blocked));
  const force=runNode([init,project,'--force'],'reject mixed templates',{allowFailure:true});
  assert.notEqual(force.status,0);
  assert.equal(fs.readFileSync(exclusive,'utf8'),'// incompatible extension');
  const upgrade = path.join(SCRIPT_DIR,'upgrade-project.mjs');
  const snapshot=fs.readFileSync(path.join(project,'package.json'));
  const migrate=runNode([upgrade,'--project',project,'--apply'],'reject cross-edition migration',{allowFailure:true});
  assert.notEqual(migrate.status,0);
  assert.deepEqual(fs.readFileSync(path.join(project,'package.json')),snapshot);
  console.log('PUBLIC_DISTRIBUTION_OK=1');

  const runner=path.join(project,'scripts','qa-gate-runner.mjs');
  const clip='testsrc2=size=640x360:rate=24:duration=3';
  const audio='anoisesrc=r=48000:a=0.03:d=3:c=pink:seed=7';
  const cases=[
    ['normal',clip,audio,null],
    ['black','color=c=black:s=640x360:r=24:d=3',audio,'dark'],
    ['still','smptebars=size=640x360:rate=24:duration=3',audio,'still'],
    ['partial',clip+",drawbox=color=black:t=fill:enable='between(n,30,41)'",audio,'dark'],
    ['missing',clip,'anoisesrc=r=48000:a=0.045:d=0.45:c=pink:seed=7,apad=whole_dur=3','silence'],
  ];
  const media=path.join(project,'out');
  fs.mkdirSync(media,{recursive:true});
  for(const [label,image,sound,expected] of cases){
    const master=path.join(media,label+'.mp4');
    runMediaBin('ffmpeg',['-v','error','-nostdin','-n','-f','lavfi','-i',image,'-f','lavfi','-i',sound,
      '-map','0:v','-map','1:a','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-t','3',master],label);
    for(const strict of [false,true]){
      const report=path.join(media,label+(strict?'-strict':'-audit')+'.json');
      const r=runNode([runner,'gate4',master,'--project',project,'--expected-width','640','--expected-height','360',
        '--expected-fps','24','--expected-frames','72',strict?'--content-strict':'--content-audit','--report',report],label,{allowFailure:true});
      const data=json(report);
      assert.equal(data.pass, !(expected&&strict),label);
      assert.equal(r.status, data.pass?0:1);
      assert.equal(data.video.decodedFrames,72);
      if(expected)assert.ok(data.contentAudit.issues.some(q=>q.kind===expected),label);
      else assert.equal(data.contentAudit.status,'clear');
    }
  }
  const {scan}=createRequire(import.meta.url)(path.join(project,'scripts','content-audit.cjs'));
  const declare=(flag,other)=>scan({ffmpeg:'ffmpeg',file:path.join(media,'black.mp4'),duration:3,videoMap:'0:v:0',audioMap:'0:a:0',
    manifest:{scenes:[{id:'first',startSec:0,endSec:1.5,allowDark:flag,allowStill:flag},{id:'second',startSec:1.5,endSec:3,allowDark:other,allowStill:other}]}});
  const planned=declare(true,true);
  assert.equal(planned.issues.length,0);
  assert.ok(planned.allowances.some(x=>x.kind==='dark'&&x.shots.length===2));
  assert.ok(declare(true,false).issues.some(x=>x.kind==='dark'));
  assert.ok(declare('true',true).issues.some(x=>x.kind==='dark'));
  console.log('PUBLIC_CONTENT_AUDIT_OK=1 (5 fixtures, 2 modes)');
}

function runWorkflowToolsRegression() {
  const requiredScripts = [
    'content-audit.cjs',
    'project-pack.mjs',
    'render-variants.mjs',
    'jianying-pack.mjs',
    'init-project.mjs',
    'qa-gate-runner.mjs',
  ];
  for (const file of requiredScripts) {
    assert.ok(
      fs.lstatSync(path.join(SCRIPT_DIR, file), { throwIfNoEntry: false })?.isFile(),
      `Missing required workflow tool script: ${file}`
    );
  }
  const runNode = (args, label, opts = {}) => {
    const res = spawnSync(process.execPath, args, {
      cwd: opts.cwd ?? PLUGIN_ROOT,
      env: opts.env ?? process.env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
      timeout: opts.timeout ?? 240_000,
      windowsHide: true,
    });
    if (res.error) throw res.error;
    if (!opts.allowFailure && res.status !== 0) {
      if (res.stdout) process.stdout.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
      throw new Error(`${label} failed (exit ${res.status ?? res.signal ?? 'unknown'})`);
    }
    return res;
  };
  const runMediaBin = (bin, args, label) => {
    const res = spawnSync(bin, args, {
      cwd: PLUGIN_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
      timeout: 120_000,
      windowsHide: true,
    });
    if (res.error?.code === 'ENOENT') {
      throw new Error(`Workflow tools regression requires ${bin} on PATH.`);
    }
    if (res.error) throw res.error;
    assert.equal(res.status, 0, `${label} failed (${res.stderr || res.status})`);
    return res;
  };
  runMediaBin('ffmpeg', ['-version'], 'Check ffmpeg');
  runMediaBin('ffprobe', ['-version'], 'Check ffprobe');

  const tempBase = fs.realpathSync(os.tmpdir());
  const wfTemp = fs.mkdtempSync(path.join(tempBase, 'cinema-workflow-tools-'));
  try {
    checkDistribution(wfTemp,runNode,runMediaBin);

    // 1. project-pack.mjs regression (portable bundle, verification, tamper detection, privacy & dependency guards)
    const packScript = path.join(SCRIPT_DIR, 'project-pack.mjs');
    const packBase = path.join(wfTemp, 'pack');
    const area1 = path.join(packBase, 'case1');
    const proj1 = path.join(area1, 'source project');
    const writeProj1 = (rel, data) => {
      const dest = path.join(proj1, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    };
    writeProj1('package.json', JSON.stringify({ name: 'project-pack-test', private: true }));
    writeProj1(
      'src/index.ts',
      [
        "import { staticFile } from 'remotion';",
        "import './sub/setup.js';",
        "staticFile('fonts/" + "test.woff2');",
        'staticFile(`media/image.svg`);',
      ].join('\n')
    );
    writeProj1('src/sub/setup.ts', 'export const n = 1;\n');
    writeProj1('public/fonts/test.woff2', Buffer.from('app font'));
    writeProj1('public/media/image.svg', '<svg/>');
    writeProj1('node_modules/package-a/index.js', 'excluded');
    writeProj1('out/old.mp4', 'excluded');
    writeProj1('custom/notes.txt', 'excluded');
    writeProj1('production.env.local', 'excluded');

    const packed1 = path.join(area1, 'published project');
    const pack1Res = runNode([packScript, '--project', proj1, '--out', packed1], 'project-pack clean bundle');
    assert.ok(pack1Res.stdout.includes('PROJECT_PACK_OK=1'), 'Expected PROJECT_PACK_OK=1');
    const manifest1 = JSON.parse(fs.readFileSync(path.join(packed1, 'project-pack-manifest.json'), 'utf8'));
    assert.deepEqual(
      manifest1.files.map(({ path: name }) => name),
      ['package.json', 'public/fonts/test.woff2', 'public/media/image.svg', 'src/index.ts', 'src/sub/setup.ts']
    );
    assert.equal(manifest1.status, 'no-known-blockers');
    assert.deepEqual(manifest1.unresolved, []);

    const relocated1 = path.join(area1, 'independent work');
    fs.renameSync(packed1, relocated1);
    fs.renameSync(proj1, path.join(area1, 'original not available'));
    const verifyOk = runNode([packScript, '--verify', relocated1], 'project-pack verify relocated');
    const relocatedManifest = path.join(relocated1, 'project-pack-manifest.json');
    const validManifestBytes = fs.readFileSync(relocatedManifest);
    for (const status of [undefined, 'unknown']) {
      fs.writeFileSync(relocatedManifest, JSON.stringify({ ...manifest1, status }));
      const invalid = runNode([packScript, '--verify', relocated1, '--require-complete'], 'invalid package status', { allowFailure: true });
      assert.equal(invalid.status, 1);
      assert.match(invalid.stderr, /Invalid project package manifest/);
      assert.doesNotMatch(invalid.stdout, /PROJECT_PACK_VERIFY_OK=1|packageStatus=complete/);
    }
    fs.writeFileSync(relocatedManifest, validManifestBytes);
    assert.ok(verifyOk.stdout.includes('PROJECT_PACK_VERIFY_OK=1'));
    fs.writeFileSync(path.join(relocated1, 'public/media/image.svg'), '<svg changed="1"/>');
    const verifyTampered = runNode([packScript, '--verify', relocated1], 'project-pack detect tampering', { allowFailure: true });
    assert.equal(verifyTampered.status, 1);
    assert.match(verifyTampered.stderr, /missing or changed: public\/media\/image\.svg/);

    const area2 = path.join(packBase, 'case2');
    const proj2 = path.join(area2, 'unsafe project');
    const writeProj2 = (rel, data) => {
      const dest = path.join(proj2, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    };
    writeProj2(
      'package.json',
      JSON.stringify({ name: 'project-pack-test', private: true, dependencies: { 'missing-local': 'file:../missing-local' } })
    );
    writeProj2(
      'src/index.ts',
      [
        "staticFile('assets/missing.png');",
        'staticFile(assetName);',
        "staticFile('junction/personal.svg');",
        "new URL('../../outside/personal.svg', import.meta.url);",
      ].join('\n')
    );
    writeProj2('src/settings.ts', ['export const api', 'Key = "unverified-test-value-1234567";'].join(''));
    writeProj2('src/machine.ts', 'export const media = "C:/' + 'Users/' + 'Example/Desktop/safe";');
    writeProj2('src/credentials.json', '{}');
    writeProj2('.env.local', 'EXAMPLE=1');
    fs.mkdirSync(path.join(proj2, 'public'), { recursive: true });
    const outside2 = path.join(area2, 'outside');
    fs.mkdirSync(outside2, { recursive: true });
    fs.writeFileSync(path.join(outside2, 'personal.svg'), '<svg/>');
    fs.symlinkSync(outside2, path.join(proj2, 'public/junction'), process.platform === 'win32' ? 'junction' : 'dir');

    const blockedOut2 = path.join(area2, 'output');
    const blockedPack2 = runNode([packScript, '--project', proj2, '--out', blockedOut2], 'project-pack reject unsafe', {
      allowFailure: true,
    });
    assert.equal(blockedPack2.status, 1);
    assert.equal(fs.existsSync(blockedOut2), false);
    assert.match(blockedPack2.stderr, /No package created/);

    const partialPack2 = runNode(
      [packScript, '--project', proj2, '--out', blockedOut2, '--allow-missing'],
      'project-pack partial bundle'
    );
    assert.ok(partialPack2.stdout.includes('PROJECT_PACK_OK=1'));
    const mf2 = JSON.parse(fs.readFileSync(path.join(blockedOut2, 'project-pack-manifest.json'), 'utf8'));
    assert.equal(mf2.status, 'partial');
    assert.equal(mf2.unresolved.length, 4);
    assert.ok(mf2.uncertain.some(({ reason }) => reason === 'computed-reference-not-statically-verifiable'));
    assert.equal(mf2.excludedCounts['possible-embedded-secret'], 1);
    assert.equal(mf2.excludedCounts['embedded-private-absolute-path'], 1);
    assert.ok(mf2.unresolved.some(({ reason }) => reason === 'link'));
    assert.ok(mf2.unresolved.some(({ reason }) => reason === 'outside-project'));

    // M13: --verify on partial package must report packageStatus=partial and avoid "Install dependencies now", and fail with --require-complete
    const partialVerify = runNode([packScript, '--verify', blockedOut2], 'project-pack verify partial warning');
    assert.ok(partialVerify.stdout.includes('packageStatus=partial'));
    assert.ok(!partialVerify.stdout.includes('Install dependencies now'));
    const partialRequireComplete = runNode([packScript, '--verify', blockedOut2, '--require-complete'], 'project-pack verify partial rejected with --require-complete', { allowFailure: true });
    assert.notEqual(partialRequireComplete.status, 0);
    assert.doesNotMatch(partialRequireComplete.stdout, /PROJECT_PACK_VERIFY_OK=1/);

    // M10 & L1: plain TS/JSON drive/UNC paths must be blocked, and public/map.geojson must be bundled cleanly
    const geoAndPathProj = path.join(packBase, 'case_geo_and_paths');
    const writeGeoPath = (rel, data) => {
      const dest = path.join(geoAndPathProj, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    };
    writeGeoPath('package.json', JSON.stringify({ name: 'geo-path-test', private: true }));
    writeGeoPath('public/map.geojson', JSON.stringify({ type: 'FeatureCollection', features: [] }));
    writeGeoPath('src/index.ts', "export const mapUrl = staticFile('map.geojson');\n");
    const geoOut = path.join(packBase, 'case_geo_out');
    runNode([packScript, '--project', geoAndPathProj, '--out', geoOut], 'project-pack bundles .geojson cleanly');
    assert.ok(fs.existsSync(path.join(geoOut, 'public', 'map.geojson')));
    const geoVerify = runNode([packScript, '--verify', geoOut, '--require-complete'], 'project-pack verify complete geojson pack');
    assert.ok(geoVerify.stdout.includes('packageStatus=complete'));
    writeGeoPath('src/paths.tsx', 'export const dir = "D:\\\\Client-Example\\\\shoot-01";\nexport const jsxNode = <div data-dir="D:\\\\Client\\\\b" />;\n');
    writeGeoPath('src/meta.json', JSON.stringify({ origin: 'E:/Archive/raw.mp4', machine: '\\\\fileserver\\share\\clip.mp4', list: ['F:\\\\Clip\\\\a.mp4'] }));
    const leakOut = path.join(packBase, 'case_leak_out');
    const leakRes = runNode([packScript, '--project', geoAndPathProj, '--out', leakOut], 'project-pack blocks plain TS/JSON/JSX/array drive & UNC paths', { allowFailure: true });
    assert.equal(leakRes.status, 1);
    assert.ok(!fs.existsSync(leakOut));
    assert.match(leakRes.stderr, /embedded-local-absolute-path/);
    assert.match(leakRes.stderr, /embedded-unc-share-path/);
    assert.ok(leakRes.stderr.includes('src/meta.json') && leakRes.stderr.includes('src/paths.tsx'));

    // M10 extra: --allow-missing must STILL withhold files containing local drive/UNC paths
    const leakPartialOut = path.join(packBase, 'case_leak_partial');
    const leakPartialRes = runNode([packScript, '--project', geoAndPathProj, '--out', leakPartialOut, '--allow-missing'], 'project-pack --allow-missing still withholds local-path files');
    assert.ok(leakPartialRes.stdout.includes('status=partial'));
    const leakPartialMf = JSON.parse(fs.readFileSync(path.join(leakPartialOut, 'project-pack-manifest.json'), 'utf8'));
    assert.equal(leakPartialMf.files.some((f) => f.path === 'src/paths.tsx' || f.path === 'src/meta.json'), false, 'M10: --allow-missing must not bundle files containing local absolute/UNC paths');
    assert.equal(fs.existsSync(path.join(leakPartialOut, 'src', 'paths.tsx')), false);
    assert.equal(fs.existsSync(path.join(leakPartialOut, 'src', 'meta.json')), false);

    // M10 extra: string containing both <title> tag and a drive path must be rejected, while real <user> placeholder remains allowed
    const tagLeakProj = path.join(packBase, 'case_tag_leak');
    const writeTagProj = (rel, data) => {
      const dest = path.join(tagLeakProj, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    };
    writeTagProj('package.json', JSON.stringify({ name: 'tag-leak-test', private: true }));
    writeTagProj('src/index.ts', 'export const doc = "C:\\\\' + 'Users' + '\\\\<user>\\\\Desktop";\n');
    writeTagProj('src/examples.json', JSON.stringify(['https://example.invalid/?file=D:/remote', 'D:\\Demo\\<dir>\\clip.mp4']));
    const tagCleanOut = path.join(packBase, 'case_tag_clean_out');
    runNode([packScript, '--project', tagLeakProj, '--out', tagCleanOut], 'project-pack allows real <user> placeholder example');
    writeTagProj('src/bad.json', JSON.stringify({ html: '<title>D:\\Client\\a.mp4</title>', label: '<title> D:\\Client\\b.mp4' }));
    const tagBadOut = path.join(packBase, 'case_tag_bad_out');
    const tagBadRes = runNode([packScript, '--project', tagLeakProj, '--out', tagBadOut], 'project-pack blocks drive path alongside <title> tag', { allowFailure: true });
    assert.equal(tagBadRes.status, 1);
    assert.ok(!fs.existsSync(tagBadOut));
    assert.match(tagBadRes.stderr, /embedded-local-absolute-path/);

    // M10: each string must be blocked independently, including when partial output is requested.
    const localClip = 'D:\\Client-Example\\clip.mp4';
    const mixedLabels = [
      localClip + '<br>尾注', 'https://example.invalid/ demo ' + localClip, '来源：' + localClip,
      'https://example.invalid/;' + localClip, 'source data:' + localClip,
      'https://example.invalid/tools|' + localClip, '\\\\x\\share\\clip.mp4',
      '来源：\\\\fileserver\\share\\clip.mp4', '来源：/Volumes/Media/clip.mp4',
    ];
    for (const [i, label] of mixedLabels.entries()) {
      writeTagProj('src/bad.json', JSON.stringify({ label }));
      const out = path.join(packBase, 'case_mixed_' + i);
      const args = [packScript, '--project', tagLeakProj, '--out', out];
      const denied = runNode(args, 'project-pack mixed path ' + i, { allowFailure: true });
      assert.equal(denied.status, 1);
      assert.match(denied.stderr, /embedded-(?:local-absolute|unc-share)-path/);
      assert.ok(!fs.existsSync(out));
      runNode([...args, '--allow-missing'], 'project-pack mixed partial ' + i);
      const mf = JSON.parse(fs.readFileSync(path.join(out, 'project-pack-manifest.json'), 'utf8'));
      assert.equal(mf.status, 'partial');
      assert.ok(!mf.files.some((f) => f.path === 'src/bad.json') && !fs.existsSync(path.join(out, 'src', 'bad.json')));
      assert.ok(fs.existsSync(path.join(out, 'src', 'examples.json')));
      const strict = runNode([packScript, '--verify', out, '--require-complete'], 'reject mixed partial ' + i, { allowFailure: true });
      assert.equal(strict.status, 1);
      assert.match(strict.stderr, /rejected by --require-complete/);
    }

    // 文件名、容器和转义方式不同，也不能让同一条本机路径随部分包传播。
    const heterogeneous = {
      'public/clip.srt': '1\n00:00:00,000 --> 00:00:01,000\n' + localClip,
      'assets/meta.csv': 'caption\n' + localClip,
      'assets/note.md': '来源：' + localClip,
      'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { local: { resolved: 'file:' + localClip } } }),
      'src/note.jsonc': '// ' + localClip + '\n{}',
      'src/comment.ts': '// ' + localClip + '\nexport {};',
      'src/block.js': '/* ' + localClip + ' */',
      'src/title.tsx': 'export const Heading = () => <h1>' + localClip + '</h1>;',
      'src/title-attr.tsx': 'export const Label = () => <p title="' + localClip + '"/>;',
      'public/m.obj': '# ' + localClip + '\nv 0 0 0\n',
      'public/label.svg': '<svg><title>' + localClip + '</title></svg>',
      'src/file-map.json': JSON.stringify({ [localClip]: 'clip' }),
      'src/unc.json': JSON.stringify({ source: '\\\\素材库\\项目一\\clip' }),
      'src/unicode.ts': 'export const file = "\\u0044\\x3a\\\\Media\\\\clip";',
      'src/template.ts': 'export const file = `\\u{44}\\x3a\\\\Media\\\\clip`;',
      'src/raw.ts': 'export const source = String.raw`' + localClip + '`;',
      'src/tag.ts': 'const tag = String.raw; export const source = tag`' + localClip + '`;',
      'src/raw-tail.ts': 'export const source = String.raw`${prefix} ' + localClip + '`;',
      'tsconfig.json': '// 来源：' + localClip + '\n{"compilerOptions":{}}',
      'src/duplicate.json': '{"title":' + JSON.stringify(localClip) + ',"title":"current"}',
      'src/escaped.json': '{"title":"\\u0044:\\\\Demo\\\\clip","title":"current"}',
      'scripts/qa-gate-runner.mjs': fs.readFileSync(path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), 'utf8') + '\n// ' + localClip,
    };
    for (const [name, value] of Object.entries(heterogeneous)) writeTagProj(name, value);
    const heldOut = path.join(packBase, 'case_mixed_types');
    runNode([packScript, '--project', tagLeakProj, '--out', heldOut, '--allow-missing'], 'withhold paths across text formats');
    const heldManifest = JSON.parse(fs.readFileSync(path.join(heldOut, 'project-pack-manifest.json'), 'utf8'));
    for (const name of Object.keys(heterogeneous)) {
      assert.equal(fs.existsSync(path.join(heldOut, name)), false, name);
      assert.ok(!heldManifest.files.some((record) => record.path === name), name);
    }
    const csvProj = path.join(packBase, 'withheld-only');
    const csvOut = path.join(packBase, 'withheld-out');
    fs.mkdirSync(path.join(csvProj, 'src'), { recursive: true });
    fs.writeFileSync(path.join(csvProj, 'package.json'), '{"name":"demo"}');
    fs.writeFileSync(path.join(csvProj, 'src', 'index.ts'), 'export {};');
    fs.writeFileSync(path.join(csvProj, 'src', 'source.csv'), 'origin\n' + localClip);
    runNode([packScript, '--project', csvProj, '--out', csvOut, '--allow-missing'], 'withheld CSV without missing references');
    const csvManifest = path.join(csvOut, 'project-pack-manifest.json');
    const partial = JSON.parse(fs.readFileSync(csvManifest, 'utf8'));
    assert.equal(partial.status, 'partial');
    assert.deepEqual(partial.unresolved, []);
    assert.equal(partial.excludedCounts['embedded-private-absolute-path'], 1);
    const strictArgs = [packScript, '--verify', csvOut, '--require-complete'];
    for (const counts of [partial.excludedCounts, null, [], { ignored: -1 }, { ignored: 0.5 }, { ignored: '1' }]) {
      fs.writeFileSync(csvManifest, JSON.stringify({ ...partial, status: 'no-known-blockers', excludedCounts: counts }));
      const bad = runNode(strictArgs, 'reject contradictory or malformed counts', { allowFailure: true });
      assert.equal(bad.status, 1);
      assert.match(bad.stderr, /excludedCounts/);
      assert.doesNotMatch(bad.stdout, /PROJECT_PACK_VERIFY_OK=1|packageStatus=complete/);
    }
    console.log('PACK_PRIVACY_REGRESSION_OK=1');
    writeTagProj('package.json', JSON.stringify({ name: 'demo', description: localClip }));
    const noPkg = path.join(packBase, 'case_missing_package');
    const missingPkg = runNode([packScript, '--project', tagLeakProj, '--out', noPkg, '--allow-missing'], 'reject withheld package metadata', { allowFailure: true });
    assert.equal(missingPkg.status, 1);
    assert.match(missingPkg.stderr, /lacks required package.json/);
    assert.ok(!fs.existsSync(noPkg));

    // H6 & M6 permanent regression: TimelineSync thousands-grouping/unit parsing + GeoJSON multi-route fair budget & clamp
    const tsModuleUrl = new URL('../resources/TimelineSync.ts', import.meta.url).href;
    const terrainFilePath = path.resolve(SCRIPT_DIR, '..', '..', 'webgl2-shader-cinema', 'resources', 'TerrainSandboxCanvas.tsx');
    const h6m6Probe = runNode(
      [
        '--input-type=module',
        '-e',
        [
          `import fs from 'node:fs';`,
          `import assert from 'node:assert/strict';`,
          `import * as ts from ${JSON.stringify(tsModuleUrl)};`,
          `const rMax = ts.validateDataSeries([{ year: '2023', sales: '1,000' }, { year: '2024', sales: '2,000' }], { valueField: 'sales', timeField: 'year', expectedMax: 100 });`,
          `assert.equal(rMax.ok, false);`,
          `const rOk = ts.validateDataSeries([{ year: '2023', sales: '1,000 万元' }, { year: '2024', sales: '2,345.67 万元' }], { valueField: 'sales', timeField: 'year' });`,
          `assert.equal(rOk.ok, true); assert.equal(rOk.points[0].value, 1000); assert.equal(rOk.points[1].value, 2345.67);`,
          `for (const bad of ['1,000e3', '1,25', '1,0000', '1.2.3', '1,000,00']) {`,
          `  const rb = ts.validateDataSeries([{ year: '2023', sales: bad }], { valueField: 'sales', timeField: 'year' });`,
          `  assert.equal(rb.ok, false, 'Expected reject for ' + bad);`,
          `}`,
          `const coords17 = Array.from({ length: 17 }, (_, i) => [100 + i, 20]);`,
          `const g17 = ts.parseGeoJsonToSandbox({ type: 'LineString', coordinates: coords17 });`,
          `assert.equal(g17.routes.length, 16); assert.deepEqual(g17.routes.at(-1).to, [1.2, 0]);`,
          `const coords33 = Array.from({ length: 33 }, (_, i) => [100 + i, 20]);`,
          `const g33 = ts.parseGeoJsonToSandbox({ type: 'LineString', coordinates: coords33 });`,
          `assert.equal(g33.routes.length, 16); assert.deepEqual(g33.routes[0].from, [-1.2, 0]); assert.deepEqual(g33.routes.at(-1).to, [1.2, 0]);`,
          `const multiLine = ts.parseGeoJsonToSandbox({`,
          `  type: 'MultiLineString',`,
          `  coordinates: [`,
          `    Array.from({ length: 17 }, (_, i) => [100 + i, 10]),`,
          `    Array.from({ length: 17 }, (_, i) => [100 + i, 20]),`,
          `  ],`,
          `});`,
          `assert.equal(multiLine.routes.length, 16);`,
          `assert.equal(multiLine.droppedRouteCount ?? 0, 0);`,
          `assert.deepEqual(multiLine.routes[0].from, [-1.2, 0.75]);`,
          `assert.deepEqual(multiLine.routes[7].to, [1.2, 0.75]);`,
          `assert.deepEqual(multiLine.routes[8].from, [-1.2, -0.75]);`,
          `assert.deepEqual(multiLine.routes[15].to, [1.2, -0.75]);`,
          `const overBudget = ts.parseGeoJsonToSandbox({ type: 'LineString', coordinates: coords33 }, { maxRoutes: 32 });`,
          `assert.ok(overBudget.routes.length <= 16); assert.ok(Array.isArray(overBudget.warnings) && overBudget.warnings.length > 0);`,
          `const overCount = ts.parseGeoJsonToSandbox({`,
          `  type: 'MultiLineString',`,
          `  coordinates: Array.from({ length: 20 }, (_, k) => [[100, 10 + k], [101, 10 + k]]),`,
          `});`,
          `assert.equal(overCount.routes.length, 16); assert.equal(overCount.droppedRouteCount, 4); assert.ok(overCount.warnings.length > 0);`,
          `const square = x => [[x,0],[x+1,0],[x+1,1],[x,1],[x,0]];`,
          `for (const n of [3,6,16]) {`,
          `  const rings = ts.parseGeoJsonToSandbox({ type: 'MultiPolygon', coordinates: Array.from({length:n}, (_,i)=>[square(i*3)]) });`,
          `  assert.equal(rings.routes.length, Math.min(n*4,16));`,
          `  assert.equal(rings.droppedRouteCount ?? 0, Math.max(n-5,0));`,
          `  if (n > 5) assert.ok(rings.warnings?.length);`,
          `  let start = 0, kept = 0;`,
          `  for (const [i, edge] of rings.routes.entries()) {`,
          `    assert.notDeepEqual(edge.from, edge.to);`,
          `    if (i > start) assert.deepEqual(edge.from, rings.routes[i-1].to);`,
          `    if (edge.to.every((v,k) => v === rings.routes[start].from[k])) {`,
          `      assert.ok(i-start >= 2); kept++; start = i+1;`,
          `    }`,
          `  }`,
          `  assert.equal(start,rings.routes.length); assert.equal(kept,Math.min(5,n));`,
          `}`,
          `const ring = {type:'Polygon', coordinates:[square(0)]};`,
          `const dense = [...Array.from({length:40},(_,i)=>[i/10,0]),[4,1],[0,1],[0,0]];`,
          `for (const maxRoutes of [3,4,8,16]) {`,
          `  const polygon = ts.parseGeoJsonToSandbox({type:'Polygon',coordinates:[dense]}, {maxRoutes});`,
          `  const area2 = polygon.routes.reduce((a,{from:[x,y],to:[u,v]})=>a+x*v-y*u,0);`,
          `  assert.ok(Math.abs(area2)>0.1 && polygon.routes.length <= Math.min(8,maxRoutes));`,
          `  assert.deepEqual(polygon.routes[0].from,polygon.routes.at(-1).to);`,
          `}`,
          `const flat = ts.parseGeoJsonToSandbox({type:'Polygon', coordinates:[[[0,0],[1,0],[2,0],[0,0]]]});`,
          `assert.equal(flat.routes.length,0); assert.equal(flat.droppedRouteCount,1); assert.ok(flat.warnings?.length);`,
          `for (const maxRoutes of [1,2]) {`,
          `  const tiny = ts.parseGeoJsonToSandbox(ring, {maxRoutes});`,
          `  assert.equal(tiny.routes.length,0); assert.equal(tiny.droppedRouteCount,1); assert.ok(tiny.warnings?.length);`,
          `}`,
          `const mixed = ts.parseGeoJsonToSandbox({type:'GeometryCollection', geometries:[ring,`,
          `  {type:'LineString',coordinates:square(3)}, {type:'LineString',coordinates:[[6,0],[7,1]]}]}, {maxRoutes:4});`,
          `assert.equal(mixed.droppedRouteCount,1); assert.equal(mixed.routes.length,4);`,
          `assert.deepEqual(mixed.routes[2].to, mixed.routes[0].from); assert.equal(mixed.routes[3].to[0],1.2);`,
          `const terrainSrc = fs.readFileSync(${JSON.stringify(terrainFilePath)}, 'utf8');`,
          `assert.match(terrainSrc, /const MAX_ROUTES = 16;/); assert.match(terrainSrc, /#define MAX_ROUTES 16/);`,
          `console.log('H6_M6_PERMANENT_OK=1');`,
        ].join('\n'),
      ],
      'TimelineSync H6/M6 permanent regression'
    );
    assert.ok(h6m6Probe.stdout.includes('H6_M6_PERMANENT_OK=1'));

    // H3 companion assertion: single-pass render must reject --invalidate-transitions
    const h3RenderReject = runNode(
      [path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), 'render', 'MainComposition', '--project', geoAndPathProj, '--invalidate-transitions', '1'],
      'qa-gate-runner render rejects --invalidate-transitions',
      { allowFailure: true }
    );
    assert.notEqual(h3RenderReject.status, 0);
    assert.match(h3RenderReject.stderr, /--invalidate-transitions is only supported by render-segments/);
    assert.ok(!JSON.stringify(mf2).includes(area2));
    assert.deepEqual(
      mf2.files.map(({ path: name }) => name),
      ['package.json', 'src/index.ts']
    );
    assert.equal(
      runNode([packScript, '--project', proj2, '--out', blockedOut2, '--allow-missing'], 'project-pack no overwrite', {
        allowFailure: true,
      }).status,
      1
    );
    assert.equal(
      runNode([packScript, '--project', proj2, '--out', path.join(proj2, 'child')], 'project-pack reject inside project', {
        allowFailure: true,
      }).status,
      1
    );

    const initProj = path.join(packBase, 'scaffolded-red');
    const protectedProj = path.join(packBase, 'output-alias');
    const protectedSrc = path.join(protectedProj, 'src');
    fs.mkdirSync(path.join(protectedSrc, 'data'), { recursive: true });
    fs.writeFileSync(path.join(protectedSrc, 'index.ts'), 'export const x = 1;');
    fs.writeFileSync(path.join(protectedSrc, 'data', 'timeline.ts'),
      "export const FPS=30; export const WIDTH=160; export const HEIGHT=90; export const CONTENT_DURATION_SEC=2; export const SCENES=[{id:'main',startSec:0,endSec:2}];");
    const originalFile = path.join(protectedSrc, 'original.txt');
    const linkedFile = path.join(protectedProj, 'output.json');
    fs.writeFileSync(originalFile, 'original');
    fs.linkSync(originalFile, linkedFile);
    const srcAlias = path.join(protectedProj, 'alias');
    fs.symlinkSync(protectedSrc, srcAlias, process.platform === 'win32' ? 'junction' : 'dir');
    for (const dest of [linkedFile, path.join(srcAlias, 'new', 'result.json')]) {
      const blocked = runNode([path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), 'manifest', 'MainComposition',
        '--project', protectedProj, '--entry', 'src/index.ts', '--out', dest], 'refuse output aliases', { allowFailure: true });
      assert.equal(blocked.status, 1);
      assert.match(blocked.stderr, /Refusing to write/);
    }
    assert.equal(fs.readFileSync(originalFile, 'utf8'), 'original');
    assert.equal(fs.existsSync(path.join(protectedSrc, 'new')), false);
    const runGuard = (args, error) => {
      const res = runNode([path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), ...args, '--project', protectedProj],
        'QA output guard ' + args[0], { allowFailure: Boolean(error) });
      if (error) {
        assert.equal(res.status, 1);
        assert.match(res.stderr, error);
      }
    };
    for (const file of ['variants.json', 'tsconfig.build.json', 'remotion.config.cjs', 'custom-plan.json']) {
      const dest = path.join(protectedProj, file);
      const plan = '{"version":1,"composition":"MainComposition","variants":[{"id":"a","props":{}}]}';
      fs.writeFileSync(dest, plan);
      runGuard(['manifest', 'MainComposition', '--out', dest], /Refusing to overwrite/);
      runGuard(['gate4', path.join(protectedProj, 'missing.mp4'), '--report', dest], /Refusing to overwrite/);
      assert.equal(fs.readFileSync(dest, 'utf8'), plan);
    }
    const guardOut = path.join(protectedProj, 'out');
    fs.mkdirSync(guardOut);
    const cover = path.join(guardOut, 'cover.png');
    fs.writeFileSync(cover, 'original');
    for (const command of ['preview', 'render', 'render-segments']) {
      runGuard([command, 'MainComposition', ...(command === 'preview' ? ['0-0.5'] : []),
        '--out', cover, '--dry-run'], /expected an \.mp4 file/);
      assert.equal(fs.readFileSync(cover, 'utf8'), 'original');
    }
    const video = path.join(guardOut, 'result.mp4');
    for (const file of ['.master_render_state.json', '.master_render_state.json.lock']) {
      const propsFile = path.join(guardOut, file);
      const data = '{"variant":"A"}';
      fs.writeFileSync(propsFile, data);
      for (const command of ['render', 'render-segments']) {
        runGuard([command, 'MainComposition', '--out', video, '--props', propsFile, '--dry-run'], /overwrite --props input/);
        assert.equal(fs.readFileSync(propsFile, 'utf8'), data);
        assert.equal(fs.existsSync(video), false);
      }
      fs.unlinkSync(propsFile);
    }
    const propsInput = path.join(guardOut, 'options.json');
    const propsJson = JSON.stringify({ variant: 'A', nested: [{ original: localClip, token: 'test-only-marker',
      [localClip]: 'private-key-marker', url: 'https://example.invalid/ok', relative: 'shared/tile.svg' }] });
    fs.writeFileSync(propsInput, propsJson);
    const localManifest = path.join(guardOut, 'local.json');
    const delivery = path.join(guardOut, 'delivery');
    runGuard(['manifest', 'MainComposition', '--out', localManifest, '--props', propsInput]);
    runGuard(['deliverables', '--out-dir', delivery, '--props', propsInput]);
    const saved = JSON.parse(fs.readFileSync(localManifest, 'utf8'));
    const sent = JSON.parse(fs.readFileSync(path.join(delivery, 'render_manifest.json'), 'utf8'));
    assert.equal(saved.effectiveProps.variant, 'A');
    assert.equal(saved.effectiveProps.nested[0].url, 'https://example.invalid/ok');
    assert.equal(saved.effectiveProps.nested[0].relative, 'shared/tile.svg');
    assert.doesNotMatch(JSON.stringify(saved), /Client-Example|test-only-marker|private-key-marker/);
    assert.ok(!('effectiveProps' in sent) && sent.propsHash && sent.propsHash === saved.propsHash);
    for (const file of fs.readdirSync(delivery)) {
      assert.doesNotMatch(fs.readFileSync(path.join(delivery, file), 'utf8'), /Client-Example|test-only-marker|private-key-marker/);
    }
    assert.equal(fs.readFileSync(propsInput, 'utf8'), propsJson);
    console.log('RENDER_OUTPUT_PRIVACY_OK=1');
    runNode(
      [path.join(SCRIPT_DIR, 'init-project.mjs'), initProj, '--template', 'red-microcourse', '--aspect', '16:9'],
      'init red-microcourse for project-pack'
    );
    // design-tokens.ts must be packed cleanly without private-name false positive, while auth-token.json remains blocked;
    // nested non-existent --out parent dirs must also succeed without exposing local filesystem paths on errors.
    fs.mkdirSync(path.join(initProj, 'src', 'styles'), { recursive: true });
    fs.writeFileSync(path.join(initProj, 'src', 'styles', 'design-tokens.ts'), "export const TOKEN_GOLD = '#F5C451';\n", 'utf8');
    fs.writeFileSync(path.join(initProj, 'src', 'styles', 'auth-token.json'), '{"secret":true}\n', 'utf8');
    const packedScaffoldDir = path.join(packBase, 'scaffolded-dir');
    const packedNestedZip = path.join(packBase, 'nested-parent', 'sub', 'scaffolded.zip');
    runNode([packScript, '--project', initProj, '--out', packedScaffoldDir], 'project-pack scaffold dir with design-tokens');
    runNode([packScript, '--verify', packedScaffoldDir], 'project-pack verify scaffold dir');
    const nestedMf = JSON.parse(fs.readFileSync(path.join(packedScaffoldDir, 'project-pack-manifest.json'), 'utf8'));
    assert.ok(nestedMf.files.some((f) => f.path === 'src/styles/design-tokens.ts'), 'design-tokens.ts must be included');
    assert.ok(!nestedMf.files.some((f) => f.path.includes('auth-token.json')), 'auth-token.json must stay excluded');
    assert.equal(nestedMf.excludedCounts['private-name'], 1);
    runNode([packScript, '--verify', packedScaffoldDir, '--require-complete'], 'normal exclusions remain complete');
    runNode([packScript, '--project', initProj, '--out', packedNestedZip], 'project-pack nested zip');
    const zipStat = fs.statSync(packedNestedZip, { throwIfNoEntry: false });
    assert.ok(zipStat?.isFile() && zipStat.size > 100_000, 'Expected non-empty ZIP archive from project-pack.mjs');
    const zipHead = fs.readFileSync(packedNestedZip).subarray(0, 512);
    if (zipHead.length >= 30 && zipHead.readUInt32LE(0) === 0x04034b50) {
      const firstNameLen = zipHead.readUInt16LE(26);
      const firstZipEntry = zipHead.subarray(30, 30 + firstNameLen).toString('utf8');
      assert.ok(!firstZipEntry.startsWith('./'), `Expected portable ZIP entries without './' prefix, got '${firstZipEntry}'`);
    }

    const blockedNoTrailDir = path.join(area2, 'notrail_src');
    const blockedNoTrailOut = path.join(area2, 'notrail_out');
    fs.mkdirSync(path.join(blockedNoTrailDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(blockedNoTrailDir, 'package.json'), JSON.stringify({ name: 'notrail', version: '1.0.0' }), 'utf8');
    fs.writeFileSync(path.join(blockedNoTrailDir, 'src', 'index.ts'), 'export const ok = 1;\n', 'utf8');
    fs.writeFileSync(
      path.join(blockedNoTrailDir, 'src', 'leak.ts'),
      'export const w = "C:\\\\' + 'Users' + '\\\\alice";\nexport const u = "/' + 'home' + '/bob";\n',
      'utf8'
    );
    const blockedNoTrailRes = runNode([packScript, '--project', blockedNoTrailDir, '--out', blockedNoTrailOut], 'project-pack reject home path without trailing slash', {
      allowFailure: true,
    });
    assert.equal(blockedNoTrailRes.status, 1);
    assert.equal(fs.existsSync(blockedNoTrailOut), false);
    const allowNoTrailRes = runNode([packScript, '--project', blockedNoTrailDir, '--out', blockedNoTrailOut, '--allow-missing'], 'project-pack exclude home path without trailing slash');
    assert.ok(allowNoTrailRes.stdout.includes('PROJECT_PACK_OK=1'));
    const noTrailMf = JSON.parse(fs.readFileSync(path.join(blockedNoTrailOut, 'project-pack-manifest.json'), 'utf8'));
    assert.equal(noTrailMf.excludedCounts['embedded-private-absolute-path'], 1);

    // #14: .mtl missing texture & .obj missing .mtl checks; voice-samples privacy exclusion by default + --include-voice-samples opt-in
    const mtlProj = path.join(packBase, 'mtl-voice-proj');
    const writeMtlProj = (rel, data) => {
      const dest = path.join(mtlProj, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    };
    writeMtlProj('package.json', JSON.stringify({ name: 'mtl-voice-proj', private: true }));
    writeMtlProj('src/index.ts', 'export const M = 1;\n');
    writeMtlProj('public/models/scene.obj', 'mtllib scene.mtl\nv 0 0 0\n');
    writeMtlProj('public/models/scene.mtl', 'newmtl mat0\nmap_Kd missing-texture.png\n');
    writeMtlProj('public/audio/voice-samples/member1.wav', 'FAKE-WAV-BYTES');
    const blockedMtlPack = runNode([packScript, '--project', mtlProj, '--out', path.join(packBase, 'mtl-blocked')], 'project-pack reject missing .mtl texture', { allowFailure: true });
    assert.equal(blockedMtlPack.status, 1);
    assert.match(blockedMtlPack.stderr, /missing-texture\.png/);

    writeMtlProj('public/models/missing-texture.png', Buffer.from([137, 80, 78, 71]));
    const voiceExcludedOut = path.join(packBase, 'mtl-voice-default');
    runNode([packScript, '--project', mtlProj, '--out', voiceExcludedOut], 'project-pack default exclude voice-samples');
    const voiceExMf = JSON.parse(fs.readFileSync(path.join(voiceExcludedOut, 'project-pack-manifest.json'), 'utf8'));
    assert.equal(voiceExMf.files.some((f) => f.path.includes('voice-samples')), false, 'voice-samples must be excluded by default');
    assert.equal(voiceExMf.excludedCounts['voice-samples-excluded'], 1);

    const voiceIncludedOut = path.join(packBase, 'mtl-voice-included');
    runNode([packScript, '--project', mtlProj, '--out', voiceIncludedOut, '--include-voice-samples'], 'project-pack --include-voice-samples');
    const voiceInMf = JSON.parse(fs.readFileSync(path.join(voiceIncludedOut, 'project-pack-manifest.json'), 'utf8'));
    assert.equal(voiceInMf.files.some((f) => f.path === 'public/audio/voice-samples/member1.wav'), true, '--include-voice-samples must include member voice WAV');

    writeMtlProj('public/models/broken.obj', 'mtllib nonexistent.mtl\nv 0 0 0\n');
    assert.equal(runNode([packScript, '--project', mtlProj, '--out', path.join(packBase, 'obj-missing-mtl')], 'project-pack reject missing obj mtllib', { allowFailure: true }).status, 1);

    // P2-2: .mtl optioned map_*, multi-file mtllib, staticFile('../package.json'), block comments, bare CSS @import
    const scanProj = path.join(packBase, 'scan-edge-proj');
    const writeScanProj = (rel, data) => {
      const dest = path.join(scanProj, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    };
    writeScanProj('package.json', JSON.stringify({ name: 'scan-edge-proj', private: true }));
    writeScanProj('src/index.ts', "/*\nimport './removed_legacy_file';\n*/\nexport const OK = 1;\n");
    writeScanProj('public/models/multi.obj', 'mtllib m1.mtl m2.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
    writeScanProj('public/models/m1.mtl', 'newmtl M1\n');
    writeScanProj('public/models/m2.mtl', 'newmtl M2\n');
    const cleanCommentMultiOut = path.join(packBase, 'scan-edge-clean-out');
    runNode([packScript, '--project', scanProj, '--out', cleanCommentMultiOut], 'project-pack allow block-comment imports and multi-file mtllib');

    writeScanProj('public/models/m2.mtl', 'newmtl M2\nmap_Bump -bm 1.0 missing-bump.png\n');
    assert.equal(runNode([packScript, '--project', scanProj, '--out', path.join(packBase, 'mtl-opt-bad')], 'project-pack reject missing optioned .mtl texture', { allowFailure: true }).status, 1);
    writeScanProj('public/models/m2.mtl', 'newmtl M2\n');

    writeScanProj('src/index.ts', "import { staticFile } from 'remotion';\nexport const P = staticFile('../package.json');\n");
    assert.equal(runNode([packScript, '--project', scanProj, '--out', path.join(packBase, 'static-escape-bad')], 'project-pack reject staticFile escaping public/', { allowFailure: true }).status, 1);

    writeScanProj('src/index.ts', "import './app.css';\nexport const OK = 1;\n");
    writeScanProj('src/app.css', "@import '../shared/missing.css';\n");
    assert.equal(runNode([packScript, '--project', scanProj, '--out', path.join(packBase, 'css-import-bad')], 'project-pack reject missing bare CSS @import', { allowFailure: true }).status, 1);

    // 2026-12 audit regressions: regex literal /[/*]/ before staticFile + >64KiB chunk-boundary UTF-8 mtllib
    writeScanProj('src/app.css', "body { color: #fff; }\n");
    writeScanProj(
      'src/index.ts',
      "import { staticFile } from 'remotion';\nexport const rx = /[/*]/;\nexport const IMG = staticFile('missing-after-regex.png');\n"
    );
    assert.equal(
      runNode([packScript, '--project', scanProj, '--out', path.join(packBase, 'regex-class-static-bad')], 'project-pack /[/*]/ regex class still catches missing staticFile', { allowFailure: true }).status,
      1
    );
    writeScanProj('src/index.ts', "export const OK = 1;\n");
    const boundaryPad = '# ' + 'a'.repeat(65525) + '\nmtllib 雕塑.mtl\nv 0 0 0\n';
    writeScanProj('public/models/boundary-utf8.obj', boundaryPad);
    assert.equal(
      runNode([packScript, '--project', scanProj, '--out', path.join(packBase, 'obj-utf8-chunk-bad')], 'project-pack catch missing UTF-8 mtllib across 64KiB boundary', { allowFailure: true }).status,
      1
    );
    writeScanProj('public/models/雕塑.mtl', 'newmtl M_UTF8\n');
    runNode([packScript, '--project', scanProj, '--out', path.join(packBase, 'obj-utf8-chunk-ok')], 'project-pack accept present UTF-8 mtllib across 64KiB boundary');
    writeScanProj('src/index.ts', 'export const x = 1\nimport "./missing-style.css"\n');
    assert.equal(
      runNode([packScript, '--project', scanProj, '--out', path.join(packBase, 'semi-less-missing-import-bad')], 'project-pack catch semi-less missing import after export', { allowFailure: true }).status,
      1
    );
    writeScanProj('src/index.ts', 'export const safe = (x: string) => `v:${x.replace("`", "")}`; // import "./commented-missing.css"\n');
    runNode([packScript, '--project', scanProj, '--out', path.join(packBase, 'odd-backtick-comment-ok')], 'project-pack keep template backtick nested quotes isolated from // comment');
    writeScanProj('src/index.ts', 'export const OK = 1;\n');
    writeScanProj('public/models/m2.mtl', 'newmtl M2\nmap_Kd metal_50%.png\n');
    assert.equal(
      runNode([packScript, '--project', scanProj, '--out', path.join(packBase, 'mtl-pct-missing-bad')], 'project-pack catch missing .mtl texture containing percent sign', { allowFailure: true }).status,
      1
    );
    writeScanProj('public/models/metal_50%.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    runNode([packScript, '--project', scanProj, '--out', path.join(packBase, 'mtl-pct-present-ok')], 'project-pack accept present .mtl texture containing percent sign');
    // JSON/CSS descriptive strings containing JS-like snippets must not false-fail or trigger uncertain notes
    writeScanProj('public/models/m2.mtl', 'newmtl M2\n');
    writeScanProj('src/data/copy.json', JSON.stringify({ note: "示例说明：使用 staticFile('demo.png') 与 import './example' 加载本地资源" }, null, 2) + '\n');
    writeScanProj('src/app.css', ".tip::after { content: \"import './ghost'\"; }\n");
    const jsonCssLiteralOut = path.join(packBase, 'json-css-literal-ok');
    runNode([packScript, '--project', scanProj, '--out', jsonCssLiteralOut], 'project-pack ignore JS tokens inside JSON/CSS literals');
    const jsonCssLiteralMf = JSON.parse(fs.readFileSync(path.join(jsonCssLiteralOut, 'project-pack-manifest.json'), 'utf8'));
    assert.equal(jsonCssLiteralMf.unresolved.length, 0);
    assert.equal(jsonCssLiteralMf.uncertain.length, 0);
    // Genuine JSON media key reference still catches missing file
    writeScanProj('src/data/copy.json', JSON.stringify({ audioPath: 'audio/missing_track.wav' }, null, 2) + '\n');
    assert.equal(
      runNode([packScript, '--project', scanProj, '--out', path.join(packBase, 'json-real-media-missing-bad')], 'project-pack still catch genuine missing JSON media key', { allowFailure: true }).status,
      1
    );
    // #27: pre-install strict verify vs post-install --allow-installed (node_modules + newly-generated root package-lock.json, still rejecting .env and tampered shipped lockfile)
    const lockVerifyOut = path.join(packBase, 'post-install-lock-verify');
    fs.cpSync(jsonCssLiteralOut, lockVerifyOut, { recursive: true });
    runNode([packScript, '--verify', lockVerifyOut], 'project-pack strict pre-install verify passes');
    fs.mkdirSync(path.join(lockVerifyOut, 'node_modules', 'dummy'), { recursive: true });
    fs.writeFileSync(path.join(lockVerifyOut, 'node_modules', 'dummy', 'index.js'), 'module.exports = 1;\n', 'utf8');
    fs.writeFileSync(path.join(lockVerifyOut, 'package-lock.json'), JSON.stringify({ name: 'scan-edge-proj', lockfileVersion: 3 }) + '\n', 'utf8');
    assert.equal(
      runNode([packScript, '--verify', lockVerifyOut], 'project-pack strict verify rejects post-install node_modules/package-lock.json', { allowFailure: true }).status,
      1
    );
    runNode([packScript, '--verify', lockVerifyOut, '--allow-installed'], 'project-pack --allow-installed accepts post-install node_modules and generated root package-lock.json');
    fs.writeFileSync(path.join(lockVerifyOut, '.env'), 'SECRET=1\n', 'utf8');
    assert.equal(
      runNode([packScript, '--verify', lockVerifyOut, '--allow-installed'], 'project-pack --allow-installed still rejects unexpected .env', { allowFailure: true }).status,
      1
    );
    console.log('PROJECT_PACK_REGRESSION_OK=1');

    // 2. render-variants.mjs regression (CLI validation, real manifest dry-run, mock-runner patch reuse & failure isolation)
    const variantsScript = path.join(SCRIPT_DIR, 'render-variants.mjs');
    const varBase = path.join(wfTemp, 'variants');
    const varProj = path.join(varBase, 'proj');
    fs.mkdirSync(path.join(varProj, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(varProj, 'src', 'index.ts'), 'export const entry = true;\n', 'utf8');
    fs.writeFileSync(
      path.join(varProj, 'src', 'data', 'timeline.ts'),
      [
        'export const FPS = 30;',
        'export const WIDTH = 160;',
        'export const HEIGHT = 90;',
        'export const CONTENT_DURATION_SEC = 2;',
        'export const CREDIT_DURATION_SEC = 3.5;',
        "export const SCENES = [{ id: 'a', startSec: 0, endSec: 1 }, { id: 'b', startSec: 1, endSec: 2 }];",
        "export const SUBTITLE_CUES = [{ startSec: 0.2, endSec: 1.5, text: '字幕' }];",
        '',
      ].join('\n'),
      'utf8'
    );

    const helpRes = runNode([variantsScript, '--help'], 'render-variants --help');
    assert.ok(helpRes.stdout.includes('--dry-run'));

    const writePlan = (name, doc) => {
      const p = path.join(varBase, name);
      fs.writeFileSync(p, JSON.stringify(doc, null, 2) + '\n', 'utf8');
      return p;
    };
    const badMissingAffected = writePlan('bad-missing-affected.json', {
      version: 1,
      variants: [{ id: 'base', props: {} }, { id: 'b', props: {}, reuseFrom: 'base' }],
    });
    const badForwardRef = writePlan('bad-forward.json', {
      version: 1,
      variants: [
        { id: 'first', props: {}, reuseFrom: 'second', affectedScenes: ['a'] },
        { id: 'second', props: {} },
      ],
    });
    const badSceneId = writePlan('bad-scene.json', {
      version: 1,
      variants: [
        { id: 'base', props: {} },
        { id: 'alt', props: {}, reuseFrom: 'base', affectedScenes: ['unknown-scene'] },
      ],
    });
    const okMiniPlan = writePlan('ok-mini.json', { version: 1, variants: [{ id: 'v1', props: {} }] });
    for (const [label, extraArgs] of [
      ['missing-affected', ['--plan', badMissingAffected]],
      ['forward-ref', ['--plan', badForwardRef]],
      ['unknown-scene', ['--plan', badSceneId]],
      ['out-in-src', ['--plan', okMiniPlan, '--out-dir', path.join(varProj, 'src', 'bad')]],
      ['out-in-scripts', ['--plan', okMiniPlan, '--out-dir', path.join(varProj, 'scripts', 'bad')]],
      ['out-in-scratch', ['--plan', okMiniPlan, '--out-dir', path.join(varProj, 'scratch', 'bad')]],
    ]) {
      const r = runNode([variantsScript, '--project', varProj, ...extraArgs, '--dry-run'], `render-variants reject ${label}`, {
        allowFailure: true,
      });
      assert.notEqual(r.status, 0, `Expected render-variants to reject ${label}`);
    }

    const dryPlanPath = writePlan('dry-plan.json', {
      version: 1,
      composition: 'MainComposition',
      entry: 'src/index.ts',
      muted: true,
      baseProps: { sceneOverrides: { a: { accentColor: '#111111' } } },
      variants: [
        { id: 'base', props: {} },
        { id: 'patch-a', props: { sceneOverrides: { a: { accentColor: '#222222' } } }, reuseFrom: 'base', affectedScenes: ['a'] },
        { id: 're-all', props: { headline: 'both' }, reuseFrom: 'base', affectedScenes: ['a', 'b'] },
        { id: 'credit-on', props: { showCredit: true }, reuseFrom: 'base', affectedScenes: ['a'] },
      ],
    });
    const dryOutDir = path.join(varBase, 'dry-out-never-created');
    const dryRes = runNode(
      [variantsScript, '--project', varProj, '--plan', dryPlanPath, '--out-dir', dryOutDir, '--dry-run'],
      'render-variants --dry-run'
    );
    assert.ok(dryRes.stdout.includes('RENDER_VARIANTS_DRY_RUN_OK=1'), 'Expected RENDER_VARIANTS_DRY_RUN_OK=1');
    assert.equal(fs.existsSync(dryOutDir), false, '--dry-run must not create output directory');
    const dryJsonText = dryRes.stdout.slice(dryRes.stdout.indexOf('{'), dryRes.stdout.lastIndexOf('}') + 1);
    const dryReport = JSON.parse(dryJsonText);
    assert.equal(dryReport.status, 'planned');
    assert.deepEqual(
      dryReport.variants.map((v) => [v.id, v.plannedMode, v.plannedReason]),
      [
        ['base', 'full', 'no_scene_mapping'],
        ['patch-a', 'reuse', 'explicit_scene_mapping'],
        ['re-all', 'full', 'all_scenes_affected'],
        ['credit-on', 'full', 'incompatible_reference_timing_or_assets'],
      ]
    );
    assert.equal(dryReport.variants[0].frames, 60);
    assert.ok(dryReport.variants[3].frames > 60, 'Expected showCredit variant to expand total frames');

    const varFixtureMp4 = path.join(varBase, 'fixture.mp4');
    runMediaBin(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=green:s=160x90:r=30:d=1', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', varFixtureMp4],
      'Generate variants MP4 fixture'
    );
    const harnessDir = path.join(varBase, 'harness');
    fs.mkdirSync(harnessDir, { recursive: true });
    const harnessVariants = path.join(harnessDir, 'render-variants.mjs');
    fs.copyFileSync(variantsScript, harnessVariants);
    const stubRunnerSource = [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "import { spawnSync } from 'node:child_process';",
      'const argv = process.argv.slice(2);',
      'const cmd = argv[0];',
      "const val = (k) => { const idx = argv.indexOf(k); return idx >= 0 ? argv[idx + 1] : undefined; };",
      "if (cmd === 'manifest') {",
      '  const real = process.env.REAL_QA_RUNNER_PATH;',
      "  const res = spawnSync(process.execPath, [real, ...argv], { encoding: 'utf8', windowsHide: true });",
      '  if (res.stdout) process.stdout.write(res.stdout);',
      '  if (res.stderr) process.stderr.write(res.stderr);',
      '  process.exit(res.status ?? 1);',
      '}',
      "if (cmd === 'render-segments') {",
      "  const segDir = val('--seg-dir');",
      "  const out = val('--out');",
      "  const propsPath = val('--props');",
      "  const onlyScenes = val('--only-scenes') ?? null;",
      "  const patchFrom = val('--patch-from') ?? null;",
      "  const muted = argv.includes('--muted');",
      "  const props = propsPath ? JSON.parse(fs.readFileSync(propsPath, 'utf8')) : {};",
      '  const logFile = process.env.VARIANTS_CALL_LOG;',
      "  if (logFile) fs.appendFileSync(logFile, JSON.stringify({ onlyScenes, patchFrom, muted, props }) + '\\n');",
      "  if (props.failMode === 'partial') {",
      '    fs.mkdirSync(path.dirname(out), { recursive: true });',
      "    fs.writeFileSync(out, 'unverified partial mp4');",
      '    process.exit(1);',
      '  }',
      '  fs.mkdirSync(segDir, { recursive: true });',
      '  fs.mkdirSync(path.dirname(out), { recursive: true });',
      '  fs.copyFileSync(process.env.VARIANTS_FIXTURE_MP4, out);',
      '  const runId = "vr-run-1";',
      '  const usePatch = Boolean(patchFrom) && !props.rebuildAll;',
      '  const state = {',
      "    status: 'completed',",
      '    renderRunId: runId,',
      '    pendingSegments: [],',
      '    segments: {',
      "      a: { status: 'ready', renderRunId: runId, provenance: { kind: 'rendered', reason: props.rebuildAll ? 'cache_reset' : (usePatch ? 'requested_or_required_rerender' : 'no_matching_cache') } },",
      "      b: { status: 'ready', renderRunId: runId, provenance: usePatch ? { kind: 'patch_master_slice', reason: 'sliced_patch_master' } : { kind: 'rendered', reason: props.rebuildAll ? 'cache_reset' : 'no_matching_cache' } },",
      '    },',
      '  };',
      "  fs.writeFileSync(path.join(segDir, 'segments_state.json'), JSON.stringify(state));",
      "  console.log('SEGMENTS_RENDER_OK=1');",
      '  process.exit(0);',
      '}',
      'process.exit(1);',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(harnessDir, 'qa-gate-runner.mjs'), stubRunnerSource, 'utf8');

    const callLogSuccess = path.join(varBase, 'calls-ok.jsonl');
    const okPlanPath = writePlan('render-ok-plan.json', {
      version: 1,
      composition: 'MainComposition',
      entry: 'src/index.ts',
      muted: true,
      variants: [
        { id: 'base', props: {} },
        { id: 'patch-a', props: { variantTag: 'patch' }, reuseFrom: 'base', affectedScenes: ['a'] },
        { id: 'rebuild-all', props: { rebuildAll: true }, reuseFrom: 'base', affectedScenes: ['a'] },
      ],
    });
    const okOutDir = path.join(varBase, 'render-ok-out');
    const okRes = runNode([harnessVariants, '--project', varProj, '--plan', okPlanPath, '--out-dir', okOutDir], 'render-variants full workflow', {
      env: {
        ...process.env,
        REAL_QA_RUNNER_PATH: path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'),
        VARIANTS_FIXTURE_MP4: varFixtureMp4,
        VARIANTS_CALL_LOG: callLogSuccess,
      },
    });
    assert.ok(okRes.stdout.includes('RENDER_VARIANTS_OK=1'), 'Expected RENDER_VARIANTS_OK=1');
    const okReport = JSON.parse(fs.readFileSync(path.join(okOutDir, 'render-variants-report.json'), 'utf8'));
    assert.equal(okReport.status, 'complete');
    assert.equal(okReport.variants[0].mode, 'full');
    assert.deepEqual(okReport.variants[0].segments, { rendered: 2, referenceSlices: 0, verifiedCache: 0 });
    assert.equal(okReport.variants[1].mode, 'reuse');
    assert.deepEqual(okReport.variants[1].segments, { rendered: 1, referenceSlices: 1, verifiedCache: 0 });
    assert.equal(okReport.variants[2].mode, 'full');
    assert.equal(okReport.variants[2].reason, 'runner_rebuilt_all_scenes');
    assert.ok(okReport.variants.every((v) => v.status === 'complete' && /^[a-f0-9]{64}$/.test(v.sha256) && fs.statSync(path.join(okOutDir, v.file)).isFile()));
    assert.deepEqual(
      fs.readdirSync(okOutDir).filter((name) => name.includes('.tmp')),
      [],
      'Expected zero leftover report temp files in render-variants output'
    );
    const callEntries = fs.readFileSync(callLogSuccess, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.equal(callEntries.length, 3);
    assert.equal(callEntries[0].onlyScenes, null);
    assert.equal(callEntries[0].patchFrom, null);
    assert.equal(callEntries[0].muted, true);
    assert.equal(callEntries[1].onlyScenes, 'a');
    assert.equal(path.resolve(callEntries[1].patchFrom), path.resolve(path.join(okOutDir, 'base.mp4')));

    assert.equal(
      runNode([harnessVariants, '--project', varProj, '--plan', okPlanPath, '--out-dir', okOutDir], 'render-variants reject existing out-dir', {
        allowFailure: true,
        env: { ...process.env, REAL_QA_RUNNER_PATH: path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), VARIANTS_FIXTURE_MP4: varFixtureMp4 },
      }).status,
      1
    );

    // #09: Two-level sceneOverrides merge preserves baseProps.sceneOverrides.a.durationScale when variant sets a.fidelity
    const deepMergePlan = writePlan('deep-merge-plan.json', {
      version: 1,
      composition: 'MainComposition',
      entry: 'src/index.ts',
      muted: true,
      baseProps: { sceneOverrides: { a: { durationScale: 2 } } },
      variants: [
        { id: 'base', props: {} },
        { id: 'fidelity-only', props: { sceneOverrides: { a: { fidelity: 'photoreal' } } } },
      ],
    });
    const deepMergeDry = runNode([variantsScript, '--project', varProj, '--plan', deepMergePlan, '--out-dir', path.join(varBase, 'deep-merge-never-created'), '--dry-run'], 'render-variants deep merge sceneOverrides --dry-run');
    const deepJson = JSON.parse(deepMergeDry.stdout.slice(deepMergeDry.stdout.indexOf('{'), deepMergeDry.stdout.lastIndexOf('}') + 1));
    assert.equal(deepJson.variants[0].frames, 90);
    assert.equal(deepJson.variants[1].frames, 90, 'Expected sceneOverrides.a.durationScale=2 preserved when overriding fidelity');

    const failPlanPath = writePlan('render-fail-plan.json', {
      version: 1,
      composition: 'MainComposition',
      entry: 'src/index.ts',
      variants: [
        { id: 'base', props: {} },
        { id: 'broken', props: { failMode: 'partial' }, reuseFrom: 'base', affectedScenes: ['a'] },
      ],
    });
    const failOutDir = path.join(varBase, 'render-fail-out');
    const failRes = runNode([harnessVariants, '--project', varProj, '--plan', failPlanPath, '--out-dir', failOutDir], 'render-variants failure quarantine', {
      allowFailure: true,
      env: { ...process.env, REAL_QA_RUNNER_PATH: path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), VARIANTS_FIXTURE_MP4: varFixtureMp4 },
    });
    assert.notEqual(failRes.status, 0);
    const failReport = JSON.parse(fs.readFileSync(path.join(failOutDir, 'render-variants-report.json'), 'utf8'));
    assert.equal(failReport.status, 'failed');
    assert.equal(failReport.variants[0].status, 'complete');
    assert.equal(failReport.variants[1].status, 'failed');
    assert.equal(failReport.variants[1].file, undefined);
    assert.equal(failReport.variants[1].unverifiedFile, 'broken.unverified.mp4');
    assert.equal(fs.existsSync(path.join(failOutDir, 'broken.mp4')), false);
    assert.equal(fs.existsSync(path.join(failOutDir, 'broken.unverified.mp4')), true);
    assert.deepEqual(
      fs.readdirSync(failOutDir).filter((name) => name.includes('.tmp')),
      []
    );
    console.log('RENDER_VARIANTS_REGRESSION_OK=1');

    // 3. jianying-pack.mjs offline media packaging regression
    const mediaProject = path.join(wfTemp, 'jianying-proj');
    const src = path.join(mediaProject, 'media');
    const stems = path.join(mediaProject, 'stems');
    fs.mkdirSync(src, { recursive: true });
    fs.mkdirSync(stems, { recursive: true });
    const master = path.join(src, 'source.mp4');
    const narration = path.join(stems, 'narration.wav');
    runMediaBin(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=1', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-t', '1', master],
      'Generate Jianying MP4 fixture'
    );
    runMediaBin(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', '-c:a', 'pcm_s16le', narration],
      'Generate Jianying WAV fixture'
    );
    const srt = (end) => `1\n00:00:00,000 --> 00:00:0${end},000\n本地字幕\n`;
    fs.writeFileSync(path.join(src, 'captions.srt'), srt(1), 'utf8');
    fs.writeFileSync(path.join(src, 'bad.srt'), srt(4), 'utf8');
    const pack = [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', mediaProject, '--video', 'media/source.mp4'];
    runNode([...pack, '--mode', 'publish'], 'Jianying publish packaging');
    runNode([...pack, '--mode', 'edit', '--srt', 'media/captions.srt', '--stems-dir', 'stems'], 'Jianying edit packaging');
    const publishDir = path.join(mediaProject, 'out', 'jianying-publish');
    const editDir = path.join(mediaProject, 'out', 'jianying-edit');
    const read = (dir, file) => fs.readFileSync(path.join(dir, file));
    const publish = JSON.parse(read(publishDir, 'manifest.json'));
    const edit = JSON.parse(read(editDir, 'manifest.json'));
    assert.equal(publish.mode, 'publish');
    assert.equal(publish.subtitles, null);
    assert.equal(edit.mode, 'edit');
    assert.equal(edit.nativeJianyingDraft, false);
    assert.equal(edit.burnedSubtitlesChecked, false);
    assert.equal(edit.subtitles?.cueCount, 1);
    assert.equal(edit.stems.length, 1);
    assert.equal(edit.stems[0].file, 'stems/001-narration.wav');
    assert.deepEqual(read(publishDir, 'publish.mp4'), fs.readFileSync(master));
    assert.deepEqual(read(editDir, 'master.mp4'), fs.readFileSync(master));
    assert.deepEqual(read(editDir, edit.stems[0].file), fs.readFileSync(narration));
    assert.ok(read(editDir, 'captions.srt').toString('utf8').includes('本地字幕'));
    const badSrt = runNode(
      [...pack, '--mode', 'edit', '--srt', 'media/bad.srt', '--out-dir', 'out/rejected-captions'],
      'Jianying reject over-long SRT',
      { allowFailure: true }
    );
    assert.equal(badSrt.status, 1);
    assert.ok((badSrt.stderr ?? '').includes('exceeds master duration'), 'Jianying did not reject the out-of-range subtitle');
    assert.ok(!fs.existsSync(path.join(mediaProject, 'out', 'rejected-captions')));

    // #03: Truncated/corrupt MP4 (header 60 frames, only ~30 decodable) must fail jianying-pack publish & edit
    const master60 = path.join(src, 'source60.mp4');
    const corrupt60 = path.join(src, 'corrupt60.mp4');
    runMediaBin(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=2', '-frames:v', '60', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', master60],
      'Generate 60f MP4 fixture for jianying-pack'
    );
    const corruptBuf = Buffer.from(fs.readFileSync(master60));
    const mdatPos = corruptBuf.indexOf(Buffer.from('mdat'));
    if (mdatPos >= 8) {
      const mdatSize = corruptBuf.readUInt32BE(mdatPos - 4);
      const dataStart = mdatPos + 4;
      const halfStart = dataStart + Math.floor((mdatSize - 8) / 2);
      const dataEnd = Math.min(corruptBuf.length, mdatPos - 4 + mdatSize);
      if (dataEnd > halfStart) corruptBuf.fill(0, halfStart, dataEnd);
    }
    fs.writeFileSync(corrupt60, corruptBuf);
    const badPackRes = runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', mediaProject, '--video', 'media/corrupt60.mp4', '--mode', 'publish', '--out-dir', 'out/rejected-corrupt'],
      'Jianying reject truncated/corrupt MP4',
      { allowFailure: true }
    );
    assert.equal(badPackRes.status, 1, 'Expected jianying-pack publish to reject corrupted MP4');
    assert.ok(!fs.existsSync(path.join(mediaProject, 'out', 'rejected-corrupt')), 'Expected rejected publish pack dir not created');

    // P1-2 & P2-1: jianying-pack rejects 1s video + 2s audio mismatched MP4 & tail-truncated WAV stem
    const avMismatchMp4 = path.join(src, 'v1s_a2s.mp4');
    runMediaBin(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', avMismatchMp4],
      'Generate 1sV+2sA mismatched MP4 fixture'
    );
    const badAvRes = runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', mediaProject, '--video', 'media/v1s_a2s.mp4', '--mode', 'publish', '--out-dir', 'out/rejected-av-mismatch'],
      'Jianying reject 1sV+2sA duration mismatch MP4',
      { allowFailure: true }
    );
    assert.equal(badAvRes.status, 1, 'Expected jianying-pack publish to reject 1sV+2sA mismatched MP4');
    const badStemsDir = path.join(mediaProject, 'bad_stems');
    fs.mkdirSync(badStemsDir, { recursive: true });
    const fullNarBytes = fs.readFileSync(narration);
    fs.writeFileSync(path.join(badStemsDir, 'narration.wav'), fullNarBytes.subarray(0, fullNarBytes.length - 4000));
    const badWavRes = runNode(
      [...pack, '--mode', 'edit', '--srt', 'media/captions.srt', '--stems-dir', 'bad_stems', '--out-dir', 'out/rejected-trunc-wav'],
      'Jianying reject tail-truncated WAV stem',
      { allowFailure: true }
    );
    assert.equal(badWavRes.status, 1, 'Expected jianying-pack edit to reject tail-truncated WAV stem');

    const badBlockAlignDir = path.join(mediaProject, 'bad_blockalign_stems');
    fs.mkdirSync(badBlockAlignDir, { recursive: true });
    const badBaWav = Buffer.alloc(60, 0);
    badBaWav.write('RIFF', 0, 'ascii');
    badBaWav.writeUInt32LE(52, 4);
    badBaWav.write('WAVEfmt ', 8, 'ascii');
    badBaWav.writeUInt32LE(16, 16);
    badBaWav.writeUInt16LE(1, 20); // PCM
    badBaWav.writeUInt16LE(2, 22); // stereo
    badBaWav.writeUInt32LE(48000, 24);
    badBaWav.writeUInt32LE(192000, 28);
    badBaWav.writeUInt16LE(2, 32); // corrupt blockAlign (must be 4)
    badBaWav.writeUInt16LE(16, 34);
    badBaWav.write('data', 36, 'ascii');
    badBaWav.writeUInt32LE(16, 40);
    fs.writeFileSync(path.join(badBlockAlignDir, 'narration.wav'), badBaWav);
    const badBaRes = runNode(
      [...pack, '--mode', 'edit', '--srt', 'media/captions.srt', '--stems-dir', 'bad_blockalign_stems', '--out-dir', 'out/rejected-blockalign-wav'],
      'Jianying reject corrupt blockAlign WAV stem',
      { allowFailure: true }
    );
    assert.equal(badBaRes.status, 1, 'Expected jianying-pack edit to reject corrupt blockAlign WAV stem');

    const multiTruncAv = path.join(src, 'v2s_a2s_a03s_trunc.mp4');
    runMediaBin(
      'ffmpeg',
      [
        '-v', 'error', '-nostdin',
        '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=2',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
        '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=0.3',
        '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0',
        '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
        multiTruncAv,
      ],
      'Generate 2sV+2sA+0.3sA2 multi-audio truncated MP4 fixture'
    );
    const badMultiAudioRes = runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', mediaProject, '--video', 'media/v2s_a2s_a03s_trunc.mp4', '--mode', 'publish', '--out-dir', 'out/rejected-multi-audio-trunc'],
      'Jianying reject truncated secondary audio stream MP4',
      { allowFailure: true }
    );
    assert.equal(badMultiAudioRes.status, 1, 'Expected jianying-pack publish to reject MP4 with truncated secondary audio stream');
    assert.ok(!fs.existsSync(path.join(mediaProject, 'out', 'rejected-multi-audio-trunc')), 'Expected rejected multi-audio pack dir not created');

    // Deep-audit regressions: bad WAVE_FORMAT_EXTENSIBLE (cbSize=40, validBits=33), 0.25s A/V start_time offset, and VFR (60/20fps) MP4
    const badExtDir = path.join(mediaProject, 'bad_ext_stems');
    fs.mkdirSync(badExtDir, { recursive: true });
    const extDataLen = 48000 * 8; // 1s @ 48kHz 2ch 32-bit matching source.mp4
    const badExtWav = Buffer.alloc(12 + 8 + 40 + 8 + extDataLen);
    badExtWav.write('RIFF', 0, 'ascii');
    badExtWav.writeUInt32LE(badExtWav.length - 8, 4);
    badExtWav.write('WAVEfmt ', 8, 'ascii');
    badExtWav.writeUInt32LE(40, 16);
    badExtWav.writeUInt16LE(0xfffe, 20);
    badExtWav.writeUInt16LE(2, 22);
    badExtWav.writeUInt32LE(48000, 24);
    badExtWav.writeUInt32LE(48000 * 8, 28);
    badExtWav.writeUInt16LE(8, 32);
    badExtWav.writeUInt16LE(32, 34);
    badExtWav.writeUInt16LE(40, 36); // invalid cbSize=40 for 40-byte fmt
    badExtWav.writeUInt16LE(33, 38); // invalid validBits=33 > 32
    badExtWav.writeUInt32LE(3, 40);
    badExtWav.writeUInt16LE(1, 44);
    Buffer.from('000000001000800000aa00389b71', 'hex').copy(badExtWav, 46);
    badExtWav.write('data', 60, 'ascii');
    badExtWav.writeUInt32LE(extDataLen, 64);
    fs.writeFileSync(path.join(badExtDir, 'narration.wav'), badExtWav);
    const badExtRes = runNode(
      [...pack, '--mode', 'edit', '--srt', 'media/captions.srt', '--stems-dir', 'bad_ext_stems', '--out-dir', 'out/rejected-bad-ext-wav'],
      'Jianying reject invalid cbSize=40 / validBits=33 WAVE_FORMAT_EXTENSIBLE WAV stem',
      { allowFailure: true }
    );
    assert.equal(badExtRes.status, 1, 'Expected jianying-pack edit to reject cbSize=40 / validBits=33 WAV stem');

    const offsetAv = path.join(src, 'offset_av_025s.mp4');
    runMediaBin(
      'ffmpeg',
      [
        '-v', 'error', '-nostdin',
        '-f', 'lavfi', '-i', 'color=c=green:s=160x90:r=30:d=2',
        '-itsoffset', '0.25',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.92',
        '-af', 'volume=-18dB',
        '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
        offsetAv,
      ],
      'Generate 0.25s audio start_time offset MP4 fixture'
    );
    const badOffsetRes = runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', mediaProject, '--video', 'media/offset_av_025s.mp4', '--mode', 'publish', '--out-dir', 'out/rejected-av-offset'],
      'Jianying reject 0.25s A/V start_time offset MP4',
      { allowFailure: true }
    );
    assert.equal(badOffsetRes.status, 1, 'Expected jianying-pack publish to reject 0.25s A/V start_time offset MP4');

    const jyVfr1 = path.join(src, 'jy_vfr_p1.mp4');
    const jyVfr2 = path.join(src, 'jy_vfr_p2.mp4');
    const jyVfrList = path.join(src, 'jy_vfr_list.txt');
    const jyVfr = path.join(src, 'jy_vfr.mp4');
    runMediaBin(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=60:d=0.5', '-frames:v', '30', '-video_track_timescale', '90000', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-an', jyVfr1],
      'Generate VFR part 1'
    );
    runMediaBin(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=20:d=1.5', '-frames:v', '30', '-video_track_timescale', '90000', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-an', jyVfr2],
      'Generate VFR part 2'
    );
    fs.writeFileSync(jyVfrList, `file '${jyVfr1.replace(/\\/g, '/')}'\nfile '${jyVfr2.replace(/\\/g, '/')}'\n`, 'utf8');
    runMediaBin(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-f', 'concat', '-safe', '0', '-i', jyVfrList, '-c', 'copy', jyVfr],
      'Concat VFR MP4 fixture for jianying-pack'
    );
    const badVfrRes = runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', mediaProject, '--video', 'media/jy_vfr.mp4', '--mode', 'publish', '--out-dir', 'out/rejected-vfr'],
      'Jianying reject VFR 60/20fps MP4',
      { allowFailure: true }
    );
    assert.equal(badVfrRes.status, 1, 'Expected jianying-pack publish to reject VFR MP4');

    // P1-01 + P1-02: attached_pic cover at 0:v:0 + VFR main stream at 0:v:1 across jianying-pack, gate4, and export-nle
    const coverPng = path.join(src, 'cover_thumb.png');
    const vfrWithCover = path.join(src, 'jy_vfr_cover_v1.mp4');
    runMediaBin(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=red:s=64x64', '-frames:v', '1', coverPng],
      'Generate PNG cover for attached_pic regression'
    );
    runMediaBin(
      'ffmpeg',
      [
        '-v', 'error', '-nostdin',
        '-i', coverPng,
        '-i', jyVfr,
        '-map', '0:v:0', '-map', '1:v:0',
        '-c:v:0', 'png', '-disposition:v:0', 'attached_pic',
        '-c:v:1', 'copy', '-an',
        vfrWithCover,
      ],
      'Mux attached_pic at 0:v:0 with VFR video at 0:v:1'
    );
    const badCoverVfrJy = runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', mediaProject, '--video', 'media/jy_vfr_cover_v1.mp4', '--mode', 'publish', '--out-dir', 'out/rejected-cover-vfr'],
      'Jianying reject attached_pic + VFR 0:v:1 MP4',
      { allowFailure: true }
    );
    assert.equal(badCoverVfrJy.status, 1, 'Expected jianying-pack publish to reject attached_pic + VFR 0:v:1');

    const qaRunnerScript = path.join(SCRIPT_DIR, 'qa-gate-runner.mjs');
    const regProj = path.join(wfTemp, 'reg16_proj');
    fs.mkdirSync(path.join(regProj, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(regProj, 'package.json'), JSON.stringify({ name: 'reg16', private: true }), 'utf8');
    fs.writeFileSync(path.join(regProj, 'src', 'index.tsx'), 'export const RemotionRoot = () => null;\n', 'utf8');
    fs.writeFileSync(
      path.join(regProj, 'src', 'data', 'timeline.ts'),
      "export const FPS = 30;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const CONTENT_DURATION_SEC = 2;\nexport const CREDIT_DURATION_SEC = 0;\nexport const SCENES = [{ id: 'act-1', startSec: 0, endSec: 2 }];\n",
      'utf8'
    );

    const g4CoverVfrFail = runNode(
      [qaRunnerScript, 'gate4', vfrWithCover, '--project', regProj, '--allow-silent'],
      'Gate 4 reject attached_pic + VFR 0:v:1',
      { allowFailure: true }
    );
    assert.equal(g4CoverVfrFail.status, 1, 'Expected Gate 4 to reject attached_pic + VFR 0:v:1');
    assert.ok((g4CoverVfrFail.stderr ?? '').includes('Variable frame rate (VFR)'), 'Expected Gate 4 VFR diagnostic');

    const g4CoverVfrAllow = runNode(
      [qaRunnerScript, 'gate4', vfrWithCover, '--project', regProj, '--allow-silent', '--allow-vfr'],
      'Gate 4 --allow-vfr skips VFR rejection on attached_pic + VFR',
      { allowFailure: true }
    );
    assert.ok(!(g4CoverVfrAllow.stderr ?? '').includes('Variable frame rate (VFR)'), 'Expected --allow-vfr to suppress Gate 4 VFR rejection');

    const nleCoverVfrFail = runNode(
      [qaRunnerScript, 'export-nle', 'MainComposition', '--project', regProj, '--master', vfrWithCover, '--require-media', '--out-dir', path.join(regProj, 'out', 'nle_cover_vfr')],
      'export-nle reject attached_pic + VFR 0:v:1',
      { allowFailure: true }
    );
    assert.equal(nleCoverVfrFail.status, 1, 'Expected export-nle --require-media to reject attached_pic + VFR 0:v:1');
    assert.ok((nleCoverVfrFail.stderr ?? '').includes('variable frame rate (VFR)'), 'Expected export-nle VFR diagnostic');

    // P2-02: <0.5s loud clip must pass Gate 4 without loudnorm -inf false silence rejection
    const shortLoudMp4 = path.join(src, 'short_loud_030s.mp4');
    runMediaBin(
      'ffmpeg',
      [
        '-v', 'error', '-nostdin',
        '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=0.3',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.3',
        '-af', 'volume=-10dB',
        '-frames:v', '9',
        '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
        shortLoudMp4,
      ],
      'Generate 0.3s loud clip fixture'
    );
    const g4ShortPass = runNode(
      [qaRunnerScript, 'gate4', shortLoudMp4, '--project', regProj],
      'Gate 4 pass <0.5s loud audio clip without --allow-silent'
    );
    assert.equal(g4ShortPass.status, 0);

    // P1-05: stems_manifest.json out/ subdir, missing stem vs invalidMedia, bad gainDb type, non-file directory entry
    const sync2sMp4 = path.join(src, 'sync_2s_160x90.mp4');
    runMediaBin(
      'ffmpeg',
      [
        '-v', 'error', '-nostdin',
        '-f', 'lavfi', '-i', 'color=c=green:s=160x90:r=30:d=2',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
        '-af', 'volume=-18dB',
        '-frames:v', '60',
        '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
        sync2sMp4,
      ],
      'Generate 2s 160x90 sync MP4 fixture'
    );
    const stemSubOutDir = path.join(regProj, 'out', 'stems_sub', 'out');
    fs.mkdirSync(stemSubOutDir, { recursive: true });
    runMediaBin(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=2', '-af', 'volume=-18dB', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', path.join(stemSubOutDir, 'music.wav')],
      'Generate 2s 48kHz stereo WAV stem inside stems/out/'
    );
    const stemsSubRoot = path.join(regProj, 'out', 'stems_sub');
    fs.writeFileSync(
      path.join(stemsSubRoot, 'stems_manifest.json'),
      JSON.stringify({ remixGainDb: 0, stems: { music: { file: 'out/music.wav', gainDb: -2.0 } } }),
      'utf8'
    );
    runNode(
      [qaRunnerScript, 'export-nle', 'MainComposition', '--project', regProj, '--master', sync2sMp4, '--stems-dir', stemsSubRoot, '--require-media', '--out-dir', path.join(regProj, 'out', 'nle_stem_sub_ok')],
      'export-nle allows stems_manifest stem inside stems/out/'
    );
    fs.writeFileSync(
      path.join(stemsSubRoot, 'stems_manifest.json'),
      JSON.stringify({ remixGainDb: 0, stems: { music: { file: 'missing_stem.wav', gainDb: 0 } } }),
      'utf8'
    );
    const missStemRes = runNode(
      [qaRunnerScript, 'export-nle', 'MainComposition', '--project', regProj, '--master', sync2sMp4, '--stems-dir', stemsSubRoot, '--require-media', '--out-dir', path.join(regProj, 'out', 'nle_miss_stem')],
      'export-nle classifies missing manifest stem cleanly',
      { allowFailure: true }
    );
    assert.equal(missStemRes.status, 1, 'Expected export-nle --require-media to fail on missing stem');
    assert.ok((missStemRes.stderr ?? '').includes('(1 missing, 0 invalid)'), `Expected missing stem classified as 1 missing, 0 invalid; got: ${missStemRes.stderr}`);
    runNode(
      [qaRunnerScript, 'export-nle', 'MainComposition', '--project', regProj, '--master', sync2sMp4, '--stems-dir', stemsSubRoot, '--out-dir', path.join(regProj, 'out', 'nle_miss_stem_draft')],
      'export-nle without --require-media writes manifest recording missingMedia'
    );
    const missStemManifest = JSON.parse(fs.readFileSync(path.join(regProj, 'out', 'nle_miss_stem_draft', 'nle_relay_manifest.json'), 'utf8'));
    assert.ok(Array.isArray(missStemManifest.missingMedia) && missStemManifest.missingMedia.length === 1, 'Expected missing stem in missingMedia');
    assert.ok(Array.isArray(missStemManifest.invalidMedia) && missStemManifest.invalidMedia.length === 0, 'Expected missing stem NOT misclassified into invalidMedia');
    fs.writeFileSync(
      path.join(stemsSubRoot, 'stems_manifest.json'),
      JSON.stringify({ remixGainDb: 0, stems: { music: { file: 'out/music.wav', gainDb: 'loud' } } }),
      'utf8'
    );
    const badGainRes = runNode(
      [qaRunnerScript, 'export-nle', 'MainComposition', '--project', regProj, '--master', sync2sMp4, '--stems-dir', stemsSubRoot, '--require-media', '--out-dir', path.join(regProj, 'out', 'nle_bad_gain')],
      'export-nle rejects non-numeric gainDb in stems_manifest',
      { allowFailure: true }
    );
    assert.equal(badGainRes.status, 1, 'Expected export-nle --require-media to reject non-numeric gainDb');

    // P1-04: project-pack rejects file:// home and WSL /mnt/<drive>/Users/<user> local path leaks
    const packLeakProj = path.join(wfTemp, 'pack_leak_proj');
    fs.mkdirSync(path.join(packLeakProj, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(packLeakProj, 'package.json'), JSON.stringify({ name: 'pack-leak', private: true }), 'utf8');
    fs.writeFileSync(path.join(packLeakProj, 'src', 'data', 'timeline.ts'), 'export const FPS = 30;\n', 'utf8');
    for (const [tag, body] of [
      ['home', 'export const l = "file://' + '/home/' + 'bob/proj";\n'],
      ['mnt', 'export const l = "file://' + '/mnt/c/' + 'Users' + '/bob/proj";\n'],
    ]) {
      fs.writeFileSync(path.join(packLeakProj, 'src', 'index.tsx'), body, 'utf8');
      const pkRes = runNode(
        [packScript, '--project', packLeakProj, '--out', path.join(wfTemp, `leak_${tag}.zip`)],
        `project-pack reject ${tag} file:// leak`,
        { allowFailure: true }
      );
      assert.notEqual(pkRes.status, 0, `Expected project-pack to reject ${tag} file:// leak`);
    }

    // P2-08: render-variants resolves relative --out-dir against --project (not CWD)
    const relVarPlan = path.join(wfTemp, 'rel-var-plan.json');
    fs.writeFileSync(relVarPlan, JSON.stringify({ version: 1, variants: [{ id: 'v1', props: {} }] }), 'utf8');
    const relSrcRes = runNode(
      [path.join(SCRIPT_DIR, 'render-variants.mjs'), '--project', regProj, '--plan', relVarPlan, '--out-dir', 'src/rel_bad', '--dry-run'],
      'render-variants relative --out-dir src/rel_bad resolves under --project and rejects protected dir',
      { cwd: wfTemp, allowFailure: true }
    );
    assert.notEqual(relSrcRes.status, 0, 'Expected relative --out-dir src/rel_bad to resolve against --project src and fail');
    fs.mkdirSync(path.join(regProj, 'existing_rel_out'), { recursive: true });
    const relExistRes = runNode(
      [path.join(SCRIPT_DIR, 'render-variants.mjs'), '--project', regProj, '--plan', relVarPlan, '--out-dir', 'existing_rel_out', '--dry-run'],
      'render-variants relative --out-dir existing_rel_out resolves under --project and detects existing dir',
      { cwd: wfTemp, allowFailure: true }
    );
    assert.notEqual(relExistRes.status, 0, 'Expected relative --out-dir existing_rel_out to resolve against --project');

    // v3.28.1 merged audit regressions: #06 local bare dep, #08 OBJ privacy leak, #17 jianying 29f shortage,
    // #18/#19 jianying stem gainDb & corrupt stems_manifest, #20 SRT missing blank line, #25/#26/#27 project-pack, #28 .git/src protected dirs
    const relGitRes = runNode(
      [path.join(SCRIPT_DIR, 'render-variants.mjs'), '--project', regProj, '--plan', relVarPlan, '--out-dir', '.git/var_bad', '--dry-run'],
      'render-variants rejects .git protected dir',
      { cwd: wfTemp, allowFailure: true }
    );
    assert.notEqual(relGitRes.status, 0, 'Expected render-variants to reject --out-dir inside .git');

    const jySrcRes = runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', mediaProject, '--video', 'media/source.mp4', '--mode', 'publish', '--out-dir', 'src/jy_bad'],
      'jianying-pack rejects protected src dir',
      { allowFailure: true }
    );
    assert.notEqual(jySrcRes.status, 0, 'Expected jianying-pack to reject --out-dir inside src');

    const jyGainStemsDir = path.join(mediaProject, 'gain_stems_v3281');
    fs.mkdirSync(jyGainStemsDir, { recursive: true });
    fs.copyFileSync(path.join(mediaProject, 'stems', 'narration.wav'), path.join(jyGainStemsDir, 'music.wav'));
    fs.writeFileSync(path.join(jyGainStemsDir, 'stems_manifest.json'), 'null', 'utf8');
    const jyNullStemsRes = runNode(
      [...pack, '--mode', 'edit', '--srt', 'media/captions.srt', '--stems-dir', 'gain_stems_v3281', '--out-dir', 'out/jy_null_stems'],
      'jianying-pack rejects null stems_manifest.json',
      { allowFailure: true }
    );
    assert.notEqual(jyNullStemsRes.status, 0, 'Expected jianying-pack --stems-dir to reject null stems_manifest.json');
    fs.writeFileSync(
      path.join(jyGainStemsDir, 'stems_manifest.json'),
      JSON.stringify({ remixGainDb: -12, stems: { music: { file: 'music.wav', gainDb: 0 } } }),
      'utf8'
    );
    runNode(
      [...pack, '--mode', 'edit', '--srt', 'media/captions.srt', '--stems-dir', 'gain_stems_v3281', '--out-dir', 'out/jy_gain_ok'],
      'jianying-pack preserves stems_manifest gainDb'
    );
    const jyGainMf = JSON.parse(fs.readFileSync(path.join(mediaProject, 'out', 'jy_gain_ok', 'manifest.json'), 'utf8'));
    const jyGainGuide = fs.readFileSync(path.join(mediaProject, 'out', 'jy_gain_ok', '剪映导入说明.txt'), 'utf8');
    assert.equal(jyGainMf.stems[0]?.file, 'stems/001-music.wav', 'Expected jianying-pack manifest stem filename');
    assert.equal(jyGainMf.stems[0]?.role, 'music', 'Expected jianying-pack manifest stem role');
    assert.equal(jyGainMf.stems[0]?.gainDb, -12, 'Expected jianying-pack manifest to preserve -12 dB stem gain');
    assert.ok(jyGainGuide.includes('- stems/001-music.wav（music）：-12 dB'), 'Expected jianying-pack guide to list exact -12 dB stem line');
    fs.writeFileSync(
      path.join(jyGainStemsDir, 'stems_manifest.json'),
      JSON.stringify({ remixGainDb: 0, stems: { music: { file: 'music.wav', gainDb: 0 } } }),
      'utf8'
    );
    runNode(
      [...pack, '--mode', 'edit', '--srt', 'media/captions.srt', '--stems-dir', 'gain_stems_v3281', '--out-dir', 'out/jy_gain_zero_ok'],
      'jianying-pack lists 0 dB stem gain explicitly in manifest and guide'
    );
    const jyZeroMf = JSON.parse(fs.readFileSync(path.join(mediaProject, 'out', 'jy_gain_zero_ok', 'manifest.json'), 'utf8'));
    const jyZeroGuide = fs.readFileSync(path.join(mediaProject, 'out', 'jy_gain_zero_ok', '剪映导入说明.txt'), 'utf8');
    assert.equal(jyZeroMf.stems[0]?.file, 'stems/001-music.wav', 'Expected jianying-pack manifest zero-gain stem filename');
    assert.equal(jyZeroMf.stems[0]?.role, 'music', 'Expected jianying-pack manifest zero-gain stem role');
    assert.equal(jyZeroMf.stems[0]?.gainDb, 0, 'Expected jianying-pack manifest to preserve 0 dB stem gain');
    assert.ok(jyZeroGuide.includes('- stems/001-music.wav（music）：0 dB（原音量）'), 'Expected jianying-pack guide to list exact 0 dB stem line');

    // #16 P1 real CLI export-nle double-space filename regression (with & without single-space decoy)
    const dblNleDir = path.join(regProj, 'out', 'dbl_space_media');
    const dblStemsDir = path.join(regProj, 'out', 'dbl_space_stems');
    fs.mkdirSync(dblNleDir, { recursive: true });
    fs.mkdirSync(dblStemsDir, { recursive: true });
    const dblVideo = path.join(dblNleDir, 'cut  a.mp4');
    const singleDecoyVideo = path.join(dblNleDir, 'cut a.mp4');
    const dblStandaloneVideo = path.join(dblNleDir, 'cut  v2.mp4');
    const dblStemWav = path.join(dblStemsDir, 'sfx  2.wav');
    fs.copyFileSync(sync2sMp4, dblVideo);
    fs.copyFileSync(sync2sMp4, singleDecoyVideo);
    fs.copyFileSync(sync2sMp4, dblStandaloneVideo);
    fs.copyFileSync(path.join(stemSubOutDir, 'music.wav'), dblStemWav);
    const dblOut1 = path.join(regProj, 'out', 'nle_dbl_with_decoy');
    runNode(
      [qaRunnerScript, 'export-nle', 'MainComposition', '--project', regProj, '--master', dblVideo, '--stems-dir', dblStemsDir, '--require-media', '--out-dir', dblOut1],
      'export-nle preserves double-space video & stem paths with single-space decoy present'
    );
    const dblEdl1 = fs.readFileSync(path.join(dblOut1, 'timeline.edl'), 'utf8');
    const dblXml1 = fs.readFileSync(path.join(dblOut1, 'timeline.fcpxml'), 'utf8');
    assert.ok(dblEdl1.includes('* FROM CLIP NAME: ../dbl_space_media/cut  a.mp4'), 'Expected EDL to preserve exact double-space video path');
    assert.ok(!dblEdl1.includes('cut a.mp4'), 'Expected EDL NOT to collapse double space into decoy single-space video');
    assert.ok(dblEdl1.includes('FILE: ../dbl_space_stems/sfx  2.wav'), 'Expected EDL to preserve exact double-space WAV path');
    assert.ok(dblXml1.includes('cut%20%20a.mp4') && dblXml1.includes('sfx%20%202.wav'), 'Expected FCPXML to URI-encode double spaces');
    const dblOut2 = path.join(regProj, 'out', 'nle_dbl_no_decoy');
    runNode(
      [qaRunnerScript, 'export-nle', 'MainComposition', '--project', regProj, '--master', dblStandaloneVideo, '--stems-dir', dblStemsDir, '--require-media', '--out-dir', dblOut2],
      'export-nle preserves standalone double-space video & stem paths without decoy'
    );
    const dblEdl2 = fs.readFileSync(path.join(dblOut2, 'timeline.edl'), 'utf8');
    assert.ok(dblEdl2.includes('* FROM CLIP NAME: ../dbl_space_media/cut  v2.mp4'), 'Expected EDL to preserve standalone double-space video path');

    const badJoinedSrt = path.join(src, 'joined_oob.srt');
    fs.writeFileSync(badJoinedSrt, '1\n00:00:00,000 --> 00:00:00,500\nok\n2\n00:00:00,600 --> 00:00:20,000\noob\n', 'utf8');
    const jyJoinedSrtRes = runNode(
      [...pack, '--mode', 'edit', '--srt', 'media/joined_oob.srt', '--out-dir', 'out/jy_bad_srt'],
      'jianying-pack rejects SRT block with multiple timing lines without blank separator',
      { allowFailure: true }
    );
    assert.notEqual(jyJoinedSrtRes.status, 0, 'Expected jianying-pack to reject joined multi-cue SRT block');

    const seg29a = path.join(src, 'seg29a.mp4');
    const seg29b = path.join(src, 'seg29b.mp4');
    runMediaBin('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=1', '-frames:v', '29', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-an', seg29a], 'Generate 29-frame shot A');
    runMediaBin('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=1', '-frames:v', '29', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-an', seg29b], 'Generate 29-frame shot B');
    const nleShortShotsPath = path.join(mediaProject, 'out', 'nle_short_shots.json');
    fs.writeFileSync(
      nleShortShotsPath,
      JSON.stringify({
        mediaMode: 'segments',
        width: 160,
        height: 90,
        fps: 30,
        totalFrames: 60,
        missingMedia: [],
        invalidMedia: [],
        segments: [
          { id: 's1', filePath: '../media/seg29a.mp4', startFrame: 0, endFrame: 29, sourceStartFrame: 0, assetDurationFrames: 30 },
          { id: 's2', filePath: '../media/seg29b.mp4', startFrame: 30, endFrame: 59, sourceStartFrame: 0, assetDurationFrames: 30 },
        ],
      }),
      'utf8'
    );
    // M12: pass required --srt so test actually hits the shot-frame-shortage check instead of arg parser
    const jyShortShotsRes = runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', mediaProject, '--video', 'media/sync_2s_160x90.mp4', '--mode', 'edit', '--srt', 'media/captions.srt', '--nle-manifest', 'out/nle_short_shots.json', '--out-dir', 'out/jy_short_shots'],
      'jianying-pack rejects cumulative 2x29=58f shortage vs 60f master',
      { allowFailure: true }
    );
    assert.notEqual(jyShortShotsRes.status, 0, 'Expected jianying-pack to reject 29f shot shortage');
    assert.match(jyShortShotsRes.stderr, /invalid dimensions, rate or length|does not match master/i);
    assert.equal(fs.existsSync(path.join(mediaProject, 'out', 'jy_short_shots')), false);

    const packAuditProj = path.join(wfTemp, 'pack_audit_v3281');
    fs.mkdirSync(path.join(packAuditProj, 'src'), { recursive: true });
    fs.mkdirSync(path.join(packAuditProj, 'public', 'models'), { recursive: true });
    fs.mkdirSync(path.join(packAuditProj, 'vendor', 'local-effects'), { recursive: true });
    fs.writeFileSync(
      path.join(packAuditProj, 'package.json'),
      JSON.stringify({ name: 'pack-audit', private: true, dependencies: { 'local-effects': './vendor/local-effects' } }),
      'utf8'
    );
    fs.writeFileSync(path.join(packAuditProj, 'vendor', 'local-effects', 'package.json'), JSON.stringify({ name: 'local-effects', version: '1.0.0', main: 'index.js' }), 'utf8');
    fs.writeFileSync(path.join(packAuditProj, 'vendor', 'local-effects', 'index.js'), 'module.exports = { ok: 1 };\n', 'utf8');
    fs.writeFileSync(path.join(packAuditProj, 'src', 'tools.core.ts'), 'export const VAL = 1;\n', 'utf8');
    fs.writeFileSync(
      path.join(packAuditProj, 'src', 'index.tsx'),
      'import { VAL } from "./tools.core";\nexport const doc = "import \'./fake-missing\'";\nexport const v = VAL;\n',
      'utf8'
    );
    fs.writeFileSync(path.join(packAuditProj, 'public', 'models', 'clean.obj'), 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n', 'utf8');
    const packAuditOut = path.join(wfTemp, 'pack_audit_out');
    runNode([packScript, '--project', packAuditProj, '--out', packAuditOut], 'project-pack includes bare ./vendor local dep and dotted TS import');
    assert.ok(fs.existsSync(path.join(packAuditOut, 'vendor', 'local-effects', 'index.js')), 'Expected ./vendor/local-effects bundled into project pack');
    runNode([packScript, '--verify', packAuditOut], 'project-pack --verify passes clean pack');
    fs.writeFileSync(path.join(packAuditOut, '.env'), 'DEMO_SECRET=12345678901234567890\n', 'utf8');
    assert.notEqual(
      runNode([packScript, '--verify', packAuditOut], 'project-pack --verify rejects extra injected .env', { allowFailure: true }).status,
      0,
      'Expected project-pack --verify to reject unlisted extra .env'
    );
    fs.unlinkSync(path.join(packAuditOut, '.env'));
    const emptyVerifyDir = path.join(wfTemp, 'pack_empty_verify');
    fs.mkdirSync(emptyVerifyDir, { recursive: true });
    fs.writeFileSync(path.join(emptyVerifyDir, 'project-pack-manifest.json'), JSON.stringify({ schemaVersion: 1, status: 'no-known-blockers', files: [], unresolved: [] }), 'utf8');
    assert.notEqual(
      runNode([packScript, '--verify', emptyVerifyDir], 'project-pack --verify rejects empty manifest files[]', { allowFailure: true }).status,
      0,
      'Expected project-pack --verify to reject empty files manifest'
    );
    fs.writeFileSync(path.join(packAuditProj, 'public', 'models', 'clean.obj'), '# Exported from C:\\' + 'Users\\alice\\secret.blend\nv 0 0 0\n', 'utf8');
    assert.notEqual(
      runNode([packScript, '--project', packAuditProj, '--out', path.join(wfTemp, 'pack_obj_leak')], 'project-pack rejects private path in .obj', { allowFailure: true }).status,
      0,
      'Expected project-pack to block private path inside .obj'
    );
    fs.writeFileSync(path.join(packAuditProj, 'public', 'models', 'clean.obj'), 'v 0 0 0\n', 'utf8');
    fs.writeFileSync(path.join(packAuditProj, 'src', 'index.tsx'), 'export const bad = staticFile("missing.png",);\n', 'utf8');
    assert.notEqual(
      runNode([packScript, '--project', packAuditProj, '--out', path.join(wfTemp, 'pack_trailing_comma')], 'project-pack catches trailing-comma missing staticFile', { allowFailure: true }).status,
      0,
      'Expected project-pack to catch missing staticFile with trailing comma'
    );
    fs.writeFileSync(path.join(packAuditProj, 'src', 'index.tsx'), 'export const Img = () => <img src="/../src/index.tsx" />;\n', 'utf8');
    assert.notEqual(
      runNode([packScript, '--project', packAuditProj, '--out', path.join(wfTemp, 'pack_pub_escape')], 'project-pack blocks /../src escape from public/', { allowFailure: true }).status,
      0,
      'Expected project-pack to block /../src/index.tsx public media escape'
    );

    // P3-01: init-project rejects invalid --engines even for red-microcourse
    const badRedDir = path.join(wfTemp, 'bad_red_engines_proj');
    const badRedRes = runNode(
      [path.join(SCRIPT_DIR, 'init-project.mjs'), badRedDir, '--template', 'red-microcourse', '--engines', 'bogus'],
      'init-project red-microcourse rejects --engines bogus',
      { allowFailure: true }
    );
    assert.notEqual(badRedRes.status, 0, 'Expected init-project --template red-microcourse --engines bogus to fail');
    assert.equal(fs.existsSync(badRedDir), false, 'Expected failed init-project not to create target directory');

    // P2-01, P2-07, P2-09, P2-03 via qa-gate-runner CLI
    const prevBoolRes = runNode(
      [qaRunnerScript, 'preview', 'MainComposition', '--scene', 'act-1', '--show-credit', 'flase', '--dry-run', '--project', regProj],
      'qa-gate-runner preview rejects --show-credit flase',
      { allowFailure: true }
    );
    assert.notEqual(prevBoolRes.status, 0);
    assert.ok((prevBoolRes.stderr ?? '').includes('--show-credit'));

    const rendPatchRes = runNode(
      [qaRunnerScript, 'render', 'MainComposition', '--patch-from', 'x.mp4', '--dry-run', '--project', regProj],
      'qa-gate-runner render rejects --patch-from',
      { allowFailure: true }
    );
    assert.notEqual(rendPatchRes.status, 0);

    const existingG4Dir = path.join(regProj, 'out', 'g4_existing_rep_dir');
    fs.mkdirSync(existingG4Dir, { recursive: true });
    const g4DirRepRes = runNode(
      [qaRunnerScript, 'gate4', shortLoudMp4, '--project', regProj, '--report', existingG4Dir],
      'qa-gate-runner gate4 rejects existing directory --report',
      { allowFailure: true }
    );
    assert.equal(g4DirRepRes.status, 1);

    fs.writeFileSync(path.join(regProj, 'src', 'data', 'broken.srt'), '1\n00:00:00,000 -> 00:00:01,000\nBad cue\n', 'utf8');
    const g1BadSrtRes = runNode(
      [qaRunnerScript, 'gate1', '--no-tsc', '--project', regProj],
      'qa-gate-runner gate1 rejects corrupted SRT',
      { allowFailure: true }
    );
    assert.equal(g1BadSrtRes.status, 1);

    // #1: project-pack scans GLB JSON chunks for private paths, secrets, and missing external URIs
    const makeSimpleGlb = (gltfObj) => {
      const jRaw = Buffer.from(JSON.stringify(gltfObj), 'utf8');
      const pad = (4 - (jRaw.length % 4)) % 4;
      const jBuf = Buffer.concat([jRaw, Buffer.alloc(pad, 0x20)]);
      const hdr = Buffer.alloc(20);
      hdr.write('glTF', 0, 'ascii');
      hdr.writeUInt32LE(2, 4);
      hdr.writeUInt32LE(20 + jBuf.length, 8);
      hdr.writeUInt32LE(jBuf.length, 12);
      hdr.writeUInt32LE(0x4e4f534a, 16);
      return Buffer.concat([hdr, jBuf]);
    };
    const glbPackProj = path.join(wfTemp, 'pack_glb_audit');
    fs.mkdirSync(path.join(glbPackProj, 'src'), { recursive: true });
    fs.mkdirSync(path.join(glbPackProj, 'public', 'models'), { recursive: true });
    fs.writeFileSync(path.join(glbPackProj, 'package.json'), JSON.stringify({ name: 'glb-audit', private: true }), 'utf8');
    fs.writeFileSync(path.join(glbPackProj, 'src', 'index.tsx'), 'export const m = staticFile("models/hero.glb");\n', 'utf8');
    const glbHeroPath = path.join(glbPackProj, 'public', 'models', 'hero.glb');
    fs.writeFileSync(glbHeroPath, makeSimpleGlb({ asset: { version: '2.0', extras: { source: localClip } } }));
    const partialGlb = path.join(wfTemp, 'pack_glb_local');
    runNode([packScript, '--project', glbPackProj, '--out', partialGlb, '--allow-missing'], 'withhold GLB containing local metadata');
    assert.ok(!fs.existsSync(path.join(partialGlb, 'public', 'models', 'hero.glb')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(partialGlb, 'project-pack-manifest.json'), 'utf8')).status, 'partial');
    fs.writeFileSync(glbHeroPath, makeSimpleGlb({ asset: { version: '2.0', extras: { src: 'C:\\' + 'Users\\alice\\hero.blend' } } }));
    assert.notEqual(
      runNode([packScript, '--project', glbPackProj, '--out', path.join(wfTemp, 'pack_glb_priv')], 'project-pack blocks private path inside GLB', { allowFailure: true }).status,
      0,
      'Expected project-pack to block private path inside .glb JSON chunk'
    );
    fs.writeFileSync(glbHeroPath, makeSimpleGlb({ asset: { version: '2.0', extras: { token: 'sk' + '-1234567890abcdef1234567890' } } }));
    assert.notEqual(
      runNode([packScript, '--project', glbPackProj, '--out', path.join(wfTemp, 'pack_glb_sec')], 'project-pack blocks secret inside GLB', { allowFailure: true }).status,
      0,
      'Expected project-pack to block secret inside .glb JSON chunk'
    );
    fs.writeFileSync(glbHeroPath, makeSimpleGlb({ asset: { version: '2.0' }, images: [{ uri: 'missing_tex.png' }] }));
    assert.notEqual(
      runNode([packScript, '--project', glbPackProj, '--out', path.join(wfTemp, 'pack_glb_uri')], 'project-pack blocks missing external GLB image URI', { allowFailure: true }).status,
      0,
      'Expected project-pack to block missing external image URI inside .glb'
    );
    fs.writeFileSync(glbHeroPath, makeSimpleGlb({ asset: { version: '2.0' } }));
    runNode([packScript, '--project', glbPackProj, '--out', path.join(wfTemp, 'pack_glb_clean')], 'project-pack passes clean GLB');

    // #2, #3, #10, #15, #4, #14, N1, N2, N3, N7: media gap / frame shortage / WAV integrity / empty stems / mock render & segment guards
    const gapAudioA = path.join(wfTemp, 'gap_a.mp4');
    const gapAudioB = path.join(wfTemp, 'gap_b.mp4');
    const gapConcatList = path.join(wfTemp, 'gap_concat.txt');
    const gapMidMp4 = path.join(src, 'mid_audio_gap_2s.mp4');
    runMediaBin('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=1', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=1', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-shortest', gapAudioA], 'Generate 1s AV part A');
    runMediaBin('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=1', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-an', gapAudioB], 'Generate 1s video-only part B');
    fs.writeFileSync(gapConcatList, `file '${gapAudioA.replace(/\\/g, '/').replace(/'/g, "'\\''")}'\nfile '${gapAudioB.replace(/\\/g, '/').replace(/'/g, "'\\''")}'\n`, 'utf8');
    runMediaBin('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'concat', '-safe', '0', '-i', gapConcatList, '-c', 'copy', gapMidMp4], 'Concat 2s MP4 with 1s missing audio tail/gap');

    // #2: jianying-pack rejects MP4 with 1s missing audio gap
    const jyGapRes = runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', mediaProject, '--video', 'media/mid_audio_gap_2s.mp4', '--mode', 'publish', '--out-dir', 'out/jy_audio_gap'],
      'jianying-pack rejects MP4 with 1s missing audio gap',
      { allowFailure: true }
    );
    assert.notEqual(jyGapRes.status, 0, 'Expected jianying-pack to reject MP4 with 1s missing audio gap');

    // #10: jianying-pack rejects 59-frame master against 60-frame NLE manifest
    const master59 = path.join(src, 'master_59f.mp4');
    runMediaBin('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=green:s=160x90:r=30:d=2', '-frames:v', '59', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-an', master59], 'Generate 59-frame master');
    const nle60Path = path.join(mediaProject, 'out', 'nle_expect_60.json');
    fs.writeFileSync(
      nle60Path,
      JSON.stringify({
        mediaMode: 'master-explicit',
        width: 160,
        height: 90,
        fps: 30,
        totalFrames: 60,
        missingMedia: [],
        invalidMedia: [],
        segments: [{ id: 's1', filePath: '../media/master_59f.mp4', startFrame: 0, endFrame: 59, sourceStartFrame: 0, assetDurationFrames: 60 }],
      }),
      'utf8'
    );
    // M12: pass required --srt so test actually hits the 59f vs 60f NLE frame mismatch check
    const jy59Res = runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', mediaProject, '--video', 'media/master_59f.mp4', '--mode', 'edit', '--srt', 'media/captions.srt', '--nle-manifest', 'out/nle_expect_60.json', '--out-dir', 'out/jy_59f'],
      'jianying-pack rejects 59-frame master vs 60-frame NLE manifest',
      { allowFailure: true }
    );
    assert.notEqual(jy59Res.status, 0, 'Expected jianying-pack to reject 59-frame master against 60-frame NLE manifest');
    assert.match(jy59Res.stderr, /dimensions, frame rate or timeline length do not match/i);
    assert.equal(fs.existsSync(path.join(mediaProject, 'out', 'jy_59f')), false);

    // #15 / M12: jianying-pack rejects WAV with bad byteRate via valid --stems-dir + --srt
    const badBrStemsDir = path.join(mediaProject, 'out', 'bad_br_stems_dir');
    fs.mkdirSync(badBrStemsDir, { recursive: true });
    const badBrWavPath = path.join(badBrStemsDir, 'music.wav');
    const pcm2s = Buffer.alloc(48000 * 2 * 4);
    const fmtBadBr = Buffer.alloc(16);
    fmtBadBr.writeUInt16LE(1, 0);
    fmtBadBr.writeUInt16LE(2, 2);
    fmtBadBr.writeUInt32LE(48000, 4);
    fmtBadBr.writeUInt32LE(1, 8);
    fmtBadBr.writeUInt16LE(4, 12);
    fmtBadBr.writeUInt16LE(16, 14);
    const jyWavBody = Buffer.concat([
      Buffer.from('WAVEfmt ', 'ascii'),
      Buffer.from([16, 0, 0, 0]),
      fmtBadBr,
      Buffer.from('data', 'ascii'),
      (() => { const b = Buffer.alloc(4); b.writeUInt32LE(pcm2s.length, 0); return b; })(),
      pcm2s,
    ]);
    const jyWavRiff = Buffer.alloc(8);
    jyWavRiff.write('RIFF', 0, 'ascii');
    jyWavRiff.writeUInt32LE(jyWavBody.length, 4);
    fs.writeFileSync(badBrWavPath, Buffer.concat([jyWavRiff, jyWavBody]));
    const jyBadBrRes = runNode(
      [...pack, '--mode', 'edit', '--srt', 'media/captions.srt', '--stems-dir', 'out/bad_br_stems_dir', '--out-dir', 'out/jy_bad_br'],
      'jianying-pack rejects WAV with mismatched byteRate',
      { allowFailure: true }
    );
    assert.notEqual(jyBadBrRes.status, 0, 'Expected jianying-pack to reject WAV with mismatched byteRate');
    assert.match(jyBadBrRes.stderr, /blockAlign|byteRate/i);
    assert.equal(fs.existsSync(path.join(mediaProject, 'out', 'jy_bad_br')), false);

    // M5: jianying-pack must propagate videoAudioMuted=true/false from export-nle manifest to manifest.json & guide
    const nleKeepOut = path.join(regProj, 'out', 'nle_keep_audio_m5');
    const nleMuteOut = path.join(regProj, 'out', 'nle_mute_audio_m5');
    runNode(
      [qaRunnerScript, 'export-nle', 'MainComposition', '--project', regProj, '--master', dblStandaloneVideo, '--stems-dir', dblStemsDir, '--keep-video-audio', '--out-dir', nleKeepOut],
      'export-nle --keep-video-audio records videoAudioMuted=false'
    );
    runNode(
      [qaRunnerScript, 'export-nle', 'MainComposition', '--project', regProj, '--master', dblStandaloneVideo, '--stems-dir', dblStemsDir, '--out-dir', nleMuteOut],
      'export-nle default records videoAudioMuted=true'
    );
    const jyKeepDir = path.join(regProj, 'out', 'jy_keep_m5');
    const jyMuteDir = path.join(regProj, 'out', 'jy_mute_m5');
    const m5Srt = path.join(regProj, 'out', 'm5.srt');
    fs.writeFileSync(m5Srt, '1\n00:00:00,000 --> 00:00:01,000\nTest\n', 'utf8');
    runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', regProj, '--video', 'out/dbl_space_media/cut  v2.mp4', '--mode', 'edit', '--srt', 'out/m5.srt', '--nle-manifest', 'out/nle_keep_audio_m5/nle_relay_manifest.json', '--out-dir', 'out/jy_keep_m5'],
      'jianying-pack preserves keep-video-audio decision'
    );
    runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', regProj, '--video', 'out/dbl_space_media/cut  v2.mp4', '--mode', 'edit', '--srt', 'out/m5.srt', '--nle-manifest', 'out/nle_mute_audio_m5/nle_relay_manifest.json', '--out-dir', 'out/jy_mute_m5'],
      'jianying-pack preserves mute-video-audio decision'
    );
    const jyKeepMf = JSON.parse(fs.readFileSync(path.join(jyKeepDir, 'manifest.json'), 'utf8'));
    const jyMuteMf = JSON.parse(fs.readFileSync(path.join(jyMuteDir, 'manifest.json'), 'utf8'));
    const jyKeepGuide = fs.readFileSync(path.join(jyKeepDir, '剪映导入说明.txt'), 'utf8');
    const jyMuteGuide = fs.readFileSync(path.join(jyMuteDir, '剪映导入说明.txt'), 'utf8');
    assert.equal(jyKeepMf.videoAudioMuted, false, 'M5: keep-video-audio manifest must preserve videoAudioMuted=false');
    assert.equal(jyMuteMf.videoAudioMuted, true, 'M5: default manifest must preserve videoAudioMuted=true');
    assert.ok(jyKeepGuide.includes('勿静音母片'), 'M5: keep-video-audio guide must instruct keeping master audio');
    assert.ok(jyMuteGuide.includes('将 master.mp4 音轨静音'), 'M5: default guide must instruct muting master audio');

    // M5 extra: silent master (-an) + external WAV stems must NOT tell user to keep master audio
    const silentMasterM5 = path.join(regProj, 'out', 'dbl_space_media', 'silent_m5.mp4');
    runMediaBin('ffmpeg', ['-y', '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30:d=2', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-an', silentMasterM5], 'Generate silent master for M5');
    const nleSilentOut = path.join(regProj, 'out', 'nle_silent_m5');
    runNode(
      [qaRunnerScript, 'export-nle', 'MainComposition', '--project', regProj, '--master', silentMasterM5, '--stems-dir', dblStemsDir, '--out-dir', nleSilentOut],
      'export-nle on silent master records videoHasAudio=false'
    );
    const jySilentDir = path.join(regProj, 'out', 'jy_silent_m5');
    runNode(
      [path.join(SCRIPT_DIR, 'jianying-pack.mjs'), '--project', regProj, '--video', 'out/dbl_space_media/silent_m5.mp4', '--mode', 'edit', '--srt', 'out/m5.srt', '--nle-manifest', 'out/nle_silent_m5/nle_relay_manifest.json', '--out-dir', 'out/jy_silent_m5'],
      'jianying-pack silent master guide omits keep-video-audio instruction'
    );
    const jySilentMf = JSON.parse(fs.readFileSync(path.join(jySilentDir, 'manifest.json'), 'utf8'));
    const jySilentGuide = fs.readFileSync(path.join(jySilentDir, '剪映导入说明.txt'), 'utf8');
    assert.equal(jySilentMf.videoHasAudio, false, 'M5: silent master manifest must set videoHasAudio=false');
    assert.equal(jySilentMf.videoAudioMuted, null, 'M5: silent master manifest must set videoAudioMuted=null');
    assert.ok(jySilentGuide.includes('本身无音轨，无需静音母片'), 'M5: silent master guide must explain video has no audio track');
    assert.ok(!jySilentGuide.includes('保留母片音轨') && !jySilentGuide.includes('--keep-video-audio'), 'M5: silent master guide must NOT tell user to keep master audio');

    // #4 & #14: export-nle --require-media rejects empty {"stems":{}} manifest and conflicting remixLinearGain
    const emptyStemsDir = path.join(regProj, 'out', 'empty_stems_obj');
    fs.mkdirSync(emptyStemsDir, { recursive: true });
    fs.writeFileSync(path.join(emptyStemsDir, 'stems_manifest.json'), JSON.stringify({ sampleRate: 48000, stems: {} }), 'utf8');
    const nleEmptyStemsRes = runNode(
      [qaRunnerScript, 'export-nle', 'MainComposition', '--project', regProj, '--master', dblStandaloneVideo, '--stems-dir', emptyStemsDir, '--require-media', '--out-dir', path.join(regProj, 'out', 'nle_empty_stems')],
      'export-nle --require-media rejects empty stems object manifest',
      { allowFailure: true }
    );
    assert.notEqual(nleEmptyStemsRes.status, 0, 'Expected export-nle --require-media to reject {"stems":{}}');

    const conflictStemsDir = path.join(regProj, 'out', 'conflict_stems_gain');
    fs.mkdirSync(conflictStemsDir, { recursive: true });
    fs.copyFileSync(dblStemWav, path.join(conflictStemsDir, 'music.wav'));
    fs.writeFileSync(
      path.join(conflictStemsDir, 'stems_manifest.json'),
      JSON.stringify({ sampleRate: 48000, remixGainDb: 0, remixLinearGain: 0.25, stems: { music: { file: 'music.wav', gainDb: 0 } } }),
      'utf8'
    );
    const nleConflictGainRes = runNode(
      [qaRunnerScript, 'export-nle', 'MainComposition', '--project', regProj, '--master', dblStandaloneVideo, '--stems-dir', conflictStemsDir, '--require-media', '--out-dir', path.join(regProj, 'out', 'nle_conflict_gain')],
      'export-nle --require-media rejects conflicting remixGainDb and remixLinearGain',
      { allowFailure: true }
    );
    assert.notEqual(nleConflictGainRes.status, 0, 'Expected export-nle --require-media to reject conflicting remixGainDb/remixLinearGain');

    // #3, N1, N2, N3, N7: mock Remotion CLI workflow checks for render/render-segments/preview
    const mockWfProj = path.join(wfTemp, 'mock_wf_v3281');
    fs.mkdirSync(path.join(mockWfProj, 'src', 'data'), { recursive: true });
    fs.mkdirSync(path.join(mockWfProj, 'node_modules', '@remotion', 'cli'), { recursive: true });
    fs.writeFileSync(path.join(mockWfProj, 'package.json'), JSON.stringify({ name: 'mock-wf', private: true }), 'utf8');
    fs.writeFileSync(path.join(mockWfProj, 'node_modules', '@remotion', 'cli', 'package.json'), JSON.stringify({ name: '@remotion/cli', version: '4.0.500' }), 'utf8');
    fs.writeFileSync(
      path.join(mockWfProj, 'src', 'data', 'timeline.ts'),
      "export const FPS = 30;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const CONTENT_DURATION_SEC = 2;\nexport const SCENES = [{id:'act-1',startSec:0,endSec:1},{id:'act-2',startSec:1,endSec:2}];\n",
      'utf8'
    );
    fs.writeFileSync(
      path.join(mockWfProj, 'src', 'index.tsx'),
      'import { FPS, WIDTH, HEIGHT } from "./data/timeline";\nexport const Root = () => <Composition id="MainComposition" fps={FPS} width={WIDTH} height={HEIGHT} durationInFrames={60} />;\n',
      'utf8'
    );
    const mockSeg30 = path.join(wfTemp, 'mock_seg_30fps.mp4');
    const mockSeg60 = path.join(wfTemp, 'mock_seg_60fps.mp4');
    const mockShortWav = path.join(wfTemp, 'mock_short_03s.wav');
    runMediaBin('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=1', '-frames:v', '30', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-an', mockSeg30], 'Generate 30fps 1s segment');
    runMediaBin('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=60:d=0.5', '-frames:v', '30', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-an', mockSeg60], 'Generate 60fps 30f wrong-fps segment');
    runMediaBin('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=0.3', '-ac', '2', '-c:a', 'pcm_s16le', mockShortWav], 'Generate 0.3s short WAV');
    fs.writeFileSync(
      path.join(mockWfProj, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'),
      [
        "const fs = require('fs');",
        "const path = require('path');",
        "const args = process.argv.slice(2);",
        "if (args[0] === 'bundle') {",
        "  let outDir = '';",
        "  for (let i = 1; i < args.length; i++) {",
        "    if (args[i].startsWith('--out-dir=')) outDir = args[i].slice('--out-dir='.length);",
        "    else if (args[i] === '--out-dir' && args[i + 1]) outDir = args[++i];",
        "  }",
        "  if (!outDir) outDir = args[2] || 'build';",
        "  fs.mkdirSync(outDir, { recursive: true });",
        "  fs.writeFileSync(path.join(outDir, 'index.html'), '<html></html>', 'utf8');",
        "  process.exit(0);",
        "}",
        "const outIdx = args.findIndex((a) => a.endsWith('.mp4'));",
        "const outFile = outIdx >= 0 ? args[outIdx] : '';",
        "if (!outFile) process.exit(1);",
        "fs.mkdirSync(path.dirname(outFile), { recursive: true });",
        "const mode = process.env.MOCK_REMOTION_MODE || 'seg30';",
        "if (mode === 'gap') fs.copyFileSync(process.env.MOCK_GAP_MP4, outFile);",
        "else if (mode === 'seg60') fs.copyFileSync(process.env.MOCK_SEG60_MP4, outFile);",
        "else if (mode === 'garbage') fs.writeFileSync(outFile, 'not a mp4!!!\\n', 'utf8');",
        "else fs.copyFileSync(process.env.MOCK_SEG30_MP4, outFile);",
      ].join('\n') + '\n',
      'utf8'
    );
    const mockEnv = { ...process.env, MOCK_GAP_MP4: gapMidMp4, MOCK_SEG30_MP4: mockSeg30, MOCK_SEG60_MP4: mockSeg60 };
    // #3: render rejects 1s middle-audio-gap MP4
    const renderGapRes = spawnSync(
      process.execPath,
      [qaRunnerScript, 'render', 'MainComposition', '--project', mockWfProj, '--out', path.join(mockWfProj, 'out', 'gap_out.mp4')],
      { encoding: 'utf8', env: { ...mockEnv, MOCK_REMOTION_MODE: 'gap' } }
    );
    assert.notEqual(renderGapRes.status, 0, 'Expected render to reject MP4 with 1s missing audio gap');

    // N1: render-segments --patch-from rejects 1s middle-audio-gap MP4
    const patchGapRes = spawnSync(
      process.execPath,
      [qaRunnerScript, 'render-segments', 'MainComposition', '--project', mockWfProj, '--patch-from', gapMidMp4, '--only-scenes', 'act-2', '--out', path.join(mockWfProj, 'out', 'patch_gap.mp4')],
      { encoding: 'utf8', env: { ...mockEnv, MOCK_REMOTION_MODE: 'seg30' } }
    );
    assert.notEqual(patchGapRes.status, 0, 'Expected render-segments --patch-from to reject MP4 with 1s missing audio gap');

    // N2: render-segments --audio rejects 0.3s short WAV by default, accepts with --allow-short-audio
    const segShortAudRej = spawnSync(
      process.execPath,
      [qaRunnerScript, 'render-segments', 'MainComposition', '--project', mockWfProj, '--audio', mockShortWav, '--out', path.join(mockWfProj, 'out', 'seg_short_rej.mp4')],
      { encoding: 'utf8', env: { ...mockEnv, MOCK_REMOTION_MODE: 'seg30' } }
    );
    assert.notEqual(segShortAudRej.status, 0, 'Expected render-segments --audio to reject 0.3s WAV on 2s timeline without --allow-short-audio');
    const segShortAudAllow = spawnSync(
      process.execPath,
      [qaRunnerScript, 'render-segments', 'MainComposition', '--project', mockWfProj, '--audio', mockShortWav, '--allow-short-audio', '--out', path.join(mockWfProj, 'out', 'seg_short_ok.mp4')],
      { encoding: 'utf8', env: { ...mockEnv, MOCK_REMOTION_MODE: 'seg30' } }
    );
    assert.equal(segShortAudAllow.status, 0, `Expected render-segments --audio --allow-short-audio to pass, got: ${segShortAudAllow.stderr || segShortAudAllow.stdout}`);

    // N7: render-segments rejects wrong-fps 60fps segment on 30fps project
    const segBadFpsRes = spawnSync(
      process.execPath,
      [qaRunnerScript, 'render-segments', 'MainComposition', '--project', mockWfProj, '--clean-cache', '--out', path.join(mockWfProj, 'out', 'seg_bad_fps.mp4')],
      { encoding: 'utf8', env: { ...mockEnv, MOCK_REMOTION_MODE: 'seg60' } }
    );
    assert.notEqual(segBadFpsRes.status, 0, 'Expected render-segments to reject 60fps segment on 30fps project');

    // N3: preview rejects 13-byte plain-text garbage output
    const prevGarbageRes = spawnSync(
      process.execPath,
      [qaRunnerScript, 'preview', 'MainComposition', '--scene', 'act-1', '--project', mockWfProj, '--out', path.join(mockWfProj, 'out', 'prev_bad.mp4')],
      { encoding: 'utf8', env: { ...mockEnv, MOCK_REMOTION_MODE: 'garbage' } }
    );
    assert.notEqual(prevGarbageRes.status, 0, 'Expected preview to reject 13-byte garbage output instead of reporting PREVIEW_RENDER_OK=1');

    runTimelineSyncNleContractRegression();
  } finally {
    if (path.dirname(wfTemp) === tempBase && path.basename(wfTemp).startsWith('cinema-workflow-tools-')) {
      fs.rmSync(wfTemp, { recursive: true, force: true });
    }
  }
  console.log('JIANYING_PACK_OFFLINE_OK=1');
  console.log('WORKFLOW_TOOLS_REGRESSION_OK=1');
  console.log('WORKFLOW_TOOLS_REGRESSION_STATUS=passed');
}

function runStudioRegression() {
  const args = [path.join(SCRIPT_DIR, 'verify-studio.mjs')];
  if (releaseMode) {
    const browser = resolveSystemBrowser();
    assert.ok(browser?.executable, '发布前须使用本机 Chrome 或 Edge 运行离线审片回归');
    args.push(typeRoot, browser.executable);
  }
  // 发布检查额外运行高保真预演、智能区域重绘和多路逐帧对照。
  execFileSync(process.execPath, args, { stdio: 'inherit', timeout: releaseMode ? 1_500_000 : 900_000 });
}

if (verificationMode === 'workflow') {
  runStudioRegression();
  runWorkflowToolsRegression();
  console.log('PLUGIN_RELEASE_VERIFICATION_STATUS=unverified');
  await Promise.all([process.stdout, process.stderr].map((stream) =>
    new Promise((resolve) => stream.write('', resolve))));
  process.exit(0);
}

function decodePngRgba(pngPath) {
  const file = fs.readFileSync(pngPath);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(file.length >= 24 && file.subarray(0, 8).equals(sig), `Invalid PNG: ${pngPath}`);
  let pos = 8;
  let w = 0;
  let h = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (pos + 8 <= file.length) {
    const len = file.readUInt32BE(pos);
    const type = file.toString('ascii', pos + 4, pos + 8);
    const data = file.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  const bppMap = { 2: 3, 6: 4 };
  assert.ok(bitDepth === 8 && (colorType in bppMap), `Unsupported PNG bitDepth=${bitDepth} colorType=${colorType}`);
  const bpp = bppMap[colorType];
  const stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const recon = Buffer.alloc(h * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[src + x];
      const a = x >= bpp ? recon[dst + x - bpp] : 0;
      const b = y > 0 ? recon[dst - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[dst - stride + x - bpp] : 0;
      let out = val;
      if (ft === 1) out = (val + a) & 0xff;
      else if (ft === 2) out = (val + b) & 0xff;
      else if (ft === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (ft === 4) out = (val + paeth(a, b, c)) & 0xff;
      recon[dst + x] = out;
    }
  }
  const rgb = Buffer.alloc(w * h * 3);
  if (colorType === 2) {
    recon.copy(rgb);
  } else {
    for (let i = 0; i < w * h; i++) {
      rgb[i * 3] = recon[i * 4];
      rgb[i * 3 + 1] = recon[i * 4 + 1];
      rgb[i * 3 + 2] = recon[i * 4 + 2];
    }
  }
  return { w, h, rgb };
}

function findBundledBin(rootDir, name) {
  try {
    execFileSync(name, ['-version'], { stdio: 'ignore' });
    return name;
  } catch {
    // fallback to Remotion bundled compositor binary
  }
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

function resolveSystemBrowser() {
  const rawOverride = (process.env.REMOTION_BROWSER_EXECUTABLE || '').trim();
  if (rawOverride.toLowerCase() === 'download' || rawOverride.toLowerCase() === 'none') {
    return null;
  }
  let executable = null;
  if (rawOverride && fs.existsSync(rawOverride)) {
    executable = rawOverride;
  } else {
    const candidates = [];
    if (process.platform === 'win32') {
      for (const root of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)) {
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
    executable = candidates.find((p) => fs.existsSync(p)) || null;
  }
  if (!executable) return null;
  const isHeadlessShell = path.basename(executable).toLowerCase().includes('headless-shell');
  return { executable, chromeMode: isHeadlessShell ? 'headless-shell' : 'chrome-for-testing' };
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'scratch', 'dist', 'out', '__pycache__', '.mimosa']);
const TEXT_EXTS = new Set(['.ts', '.tsx', '.cts', '.cjs', '.mjs', '.js', '.py', '.md', '.json', '.svg', '.gitattributes', '.txt']);

const allFiles = [];
(function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p);
    else if (ent.isFile()) allFiles.push(p);
  }
})(PLUGIN_ROOT);
allFiles.sort();

const tsFiles = allFiles.filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));
const mdFiles = allFiles.filter((f) => f.endsWith('.md'));

// 1. Line endings check
let mixedEolFiles = 0;
let crlfOnlyFiles = 0;
for (const f of allFiles) {
  const base = path.basename(f);
  const ext = path.extname(f);
  if (!TEXT_EXTS.has(ext) && base !== 'LICENSE' && base !== '.gitattributes') continue;
  const s = fs.readFileSync(f, 'utf8');
  if (s.includes('\r\r\n')) {
    console.error(`[FAIL] Double-CR EOL in ${path.relative(PLUGIN_ROOT, f)}`);
    mixedEolFiles++;
    continue;
  }
  const hasCrlf = s.includes('\r\n');
  const stripped = s.replace(/\r\n/g, '');
  if (stripped.includes('\r') || (hasCrlf && stripped.includes('\n'))) {
    console.error(`[FAIL] Mixed EOL in ${path.relative(PLUGIN_ROOT, f)}`);
    mixedEolFiles++;
  } else if (hasCrlf) {
    crlfOnlyFiles++;
  }
}
console.log(`PLUGIN_NON_GIT_FILES=${allFiles.length} TS_MODULES=${tsFiles.length} MD_FILES=${mdFiles.length} MIXED_EOL=${mixedEolFiles} CRLF_ONLY=${crlfOnlyFiles}`);
assert.equal(mixedEolFiles, 0, 'Mixed EOL files must be 0');
assert.equal(crlfOnlyFiles, 0, 'CRLF-only text files must be 0 (pure LF required)');

// 2. Markdown relative link integrity
let brokenLinks = 0;
for (const mdPath of mdFiles) {
  const md = fs.readFileSync(mdPath, 'utf8');
  const dir = path.dirname(mdPath);
  const linkRe = /!?\[[^\]]*\]\(([^)#\s]+)(?:#[^)]*)?\)/g;
  let m;
  while ((m = linkRe.exec(md)) !== null) {
    const target = m[1];
    if (/^(https?:|mailto:|customization:|file:)/.test(target)) continue;
    const resolved = path.resolve(dir, target);
    if (!fs.existsSync(resolved)) {
      console.error(`[FAIL] Broken link in ${path.relative(PLUGIN_ROOT, mdPath)}: ${target}`);
      brokenLinks++;
    }
  }
}
console.log(`BROKEN_LINKS=${brokenLinks}`);
assert.equal(brokenLinks, 0, 'Broken markdown links must be 0');

// 3. Privacy path, secret-prefix & optional local-wordlist scan
const escapeRegexLiteral = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const extraForbiddenWords = [];
const envWordsRaw = String(process.env.VERIFY_EXTRA_FORBIDDEN_WORDS || '').trim();
if (envWordsRaw) {
  for (const w of envWordsRaw.split(/[\r\n,]+/)) {
    const t = w.trim();
    if (t) extraForbiddenWords.push(t);
  }
}
const localPrivacyWordsPath = path.join(PLUGIN_ROOT, '.privacy-words.local');
if (fs.existsSync(localPrivacyWordsPath)) {
  for (const line of fs.readFileSync(localPrivacyWordsPath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (t && !t.startsWith('#')) extraForbiddenWords.push(t);
  }
}

const customPrivacyRedactions = extraForbiddenWords.map((word) => new RegExp(escapeRegexLiteral(word), 'gi'));
const PRIVACY_RULES = [
  { kind: 'local filesystem path', pattern: /[A-Za-z]:[\\/]+Users[\\/]+(?!<)/i },
  { kind: 'local filesystem path', pattern: /\/Users\/(?!<)[A-Za-z0-9._-]+/ },
  { kind: 'local filesystem path', pattern: /(?:^|[\s"'`(=,:]|file:\/\/)\/home\/(?!<)[A-Za-z0-9._-]+/ },
  { kind: 'local filesystem path', pattern: /(?:^|[\s"'`(=,:]|file:\/\/)\/mnt\/[a-z]\/Users\/(?!<)[A-Za-z0-9._-]+/i },
  { kind: 'GitHub token', pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { kind: 'AWS access key ID', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: 'API key', pattern: /\bsk-[A-Za-z0-9_-]{24,}\b/ },
  ...customPrivacyRedactions.map((pattern) => ({ kind: 'custom privacy word', pattern: new RegExp(pattern.source, 'i') })),
];

let privacyLeaks = 0;
for (const f of allFiles) {
  const base = path.basename(f);
  if (base === '.privacy-words.local') continue;
  const ext = path.extname(f);
  if (!TEXT_EXTS.has(ext) && base !== 'LICENSE' && base !== '.gitattributes') continue;
  const content = fs.readFileSync(f, 'utf8');
  const reportPath = customPrivacyRedactions.reduce(
    (filePath, pattern) => filePath.replace(pattern, '[redacted]'),
    path.relative(PLUGIN_ROOT, f)
  );
  for (const { kind, pattern } of PRIVACY_RULES) {
    if (pattern.test(content)) {
      console.error(`[FAIL] Privacy/secret leak match in ${reportPath}: ${kind}`);
      privacyLeaks++;
    }
  }
}
console.log(`PRIVACY_LEAKS=${privacyLeaks}`);
if (extraForbiddenWords.length > 0) {
  console.log(`EXTRA_PRIVACY_WORDS=${extraForbiddenWords.length}`);
}
assert.equal(privacyLeaks, 0, 'Privacy leaks must be 0');

// 3b. Bundled SIL OFL 1.1 artistic fonts integrity check
const BUNDLED_FONTS_DIR = path.join(PLUGIN_ROOT, 'skills/remotion-cinema-pipeline/resources/fonts');
const EXPECTED_FONTS = [
  'MaShanZheng-Regular.ttf',
  'ZhiMangXing-Regular.ttf',
  'LongCang-Regular.ttf',
  'LiuJianMaoCao-Regular.ttf',
  'ZCOOLXiaoWei-Regular.ttf',
  'ZCOOLQingKeHuangYou-Regular.ttf',
];
assert.ok(fs.existsSync(path.join(BUNDLED_FONTS_DIR, 'FONT_LICENSES.md')), 'Missing FONT_LICENSES.md in bundled fonts dir');
let bundledFontBytes = 0;
for (const fontFile of EXPECTED_FONTS) {
  const fp = path.join(BUNDLED_FONTS_DIR, fontFile);
  assert.ok(fs.existsSync(fp), `Missing bundled font: ${fontFile}`);
  const st = fs.statSync(fp);
  assert.ok(st.size > 100_000, `Bundled font suspiciously small: ${fontFile} (${st.size} bytes)`);
  const fd = fs.openSync(fp, 'r');
  const hdr = Buffer.alloc(4);
  fs.readSync(fd, hdr, 0, 4, 0);
  fs.closeSync(fd);
  const magic = hdr.toString('hex');
  assert.ok(['00010000', '4f54544f', '74727565', '74746366'].includes(magic), `Invalid TTF/OTF header in ${fontFile}: ${magic}`);
  bundledFontBytes += st.size;
}
console.log(`BUNDLED_FONTS_OK=${EXPECTED_FONTS.length}/${EXPECTED_FONTS.length} (${(bundledFontBytes / 1024 / 1024).toFixed(2)} MB)`);

// 3c. Doc-Code parity, version SSOT, YAML frontmatter & skill asset coverage
function readPluginManifests(rootDir) {
  const rootManifestPath = path.join(rootDir, 'plugin.json');
  const zcodeManifestPath = path.join(rootDir, '.zcode-plugin', 'plugin.json');
  const hasRoot = fs.existsSync(rootManifestPath);
  const hasZcode = fs.existsSync(zcodeManifestPath);
  assert.ok(hasRoot || hasZcode, 'Missing plugin manifest (expected plugin.json or .zcode-plugin/plugin.json)');
  const rootManifest = hasRoot ? JSON.parse(fs.readFileSync(rootManifestPath, 'utf8')) : null;
  const zcodeManifest = hasZcode ? JSON.parse(fs.readFileSync(zcodeManifestPath, 'utf8')) : null;
  if (rootManifest && zcodeManifest) {
    assert.equal(zcodeManifest.name, rootManifest.name, '.zcode-plugin/plugin.json name must match root plugin.json');
    assert.equal(zcodeManifest.version, rootManifest.version, '.zcode-plugin/plugin.json version must match root plugin.json');
    if (zcodeManifest.license !== undefined) {
      assert.equal(zcodeManifest.license, rootManifest.license, '.zcode-plugin/plugin.json license must match root plugin.json');
    }
  }
  return { primary: rootManifest || zcodeManifest, rootManifest, zcodeManifest };
}

const { primary: pluginManifestRaw, rootManifest: rootPluginManifest } = readPluginManifests(PLUGIN_ROOT);
const pluginVersion = String(pluginManifestRaw.version || '').trim();
assert.ok(/^\d+\.\d+\.\d+$/.test(pluginVersion), `Invalid plugin manifest version: ${pluginVersion}`);

const VERSIONED_CORE_DOCS = [
  'README.md',
  'rules/AGENTS.md',
  'skills/remotion-cinema-pipeline/SKILL.md',
  'skills/remotion-cinema-pipeline/references/experience-distillation.md',
  'skills/remotion-cinema-pipeline/references/quality-gate-checklist.md',
  'skills/webgl2-sdf-particle-sculpture/SKILL.md',
  'skills/webgl2-shader-cinema/SKILL.md',
];
for (const relDoc of VERSIONED_CORE_DOCS) {
  const docText = fs.readFileSync(path.join(PLUGIN_ROOT, relDoc), 'utf8');
  const h1Line = docText.split('\n').find((line) => /^#\s+/.test(line)) || '';
  assert.ok(h1Line.includes(`v${pluginVersion}`), `Core doc H1 version mismatch in ${relDoc}: expected v${pluginVersion}, got "${h1Line}"`);
}
for (const mdPath of mdFiles) {
  const relDoc = path.relative(PLUGIN_ROOT, mdPath).replace(/\\/g, '/');
  const docText = fs.readFileSync(mdPath, 'utf8');
  for (const line of docText.split('\n')) {
    if (!/^#\s+/.test(line)) continue;
    const verMatch = line.match(/v(\d+\.\d+(?:\.\d+)?)/);
    if (verMatch) {
      assert.equal(verMatch[1], pluginVersion, `Stale H1 version v${verMatch[1]} in ${relDoc} (expected v${pluginVersion})`);
    }
  }
}

const SCRIPT_FALLBACK_VERSIONS = [
  ['skills/remotion-cinema-pipeline/scripts/qa-gate-runner.mjs', 'RUNNER_PLUGIN_FALLBACK_VERSION'],
  ['skills/remotion-cinema-pipeline/scripts/qa-stills-template.mjs', 'STILLS_PLUGIN_FALLBACK_VERSION'],
];
for (const [relScript, constName] of SCRIPT_FALLBACK_VERSIONS) {
  const scriptSrc = fs.readFileSync(path.join(PLUGIN_ROOT, relScript), 'utf8');
  const m = scriptSrc.match(new RegExp(`const\\s+${constName}\\s*=\\s*['"]([^'"]+)['"]`));
  assert.ok(m, `Missing ${constName} in ${relScript}`);
  assert.equal(m[1], pluginVersion, `Stale fallback version ${m[1]} in ${relScript} (expected ${pluginVersion})`);
}

const agentsText = fs.readFileSync(path.join(PLUGIN_ROOT, 'rules/AGENTS.md'), 'utf8');
assert.ok(agentsText.length <= 1600, `rules/AGENTS.md bloated (${agentsText.length} chars > 1600 limit)`);

const skillMdFiles = mdFiles.filter((f) => path.basename(f) === 'SKILL.md');
assert.ok(skillMdFiles.length >= 5, `Expected at least 5 SKILL.md files, found ${skillMdFiles.length}`);

function validateSkillFrontmatter(txt, expectedSkillDirName, relDoc) {
  const errors = [];
  const fmMatch = txt.match(/^---\n([\s\S]*?)\n---\n/);
  if (!fmMatch) {
    errors.push(`Missing or invalid YAML frontmatter in ${relDoc}`);
    return { ok: false, errors, name: null, description: null };
  }
  const fmLines = fmMatch[1].split('\n');
  if (fmLines.length !== 2) {
    errors.push(`Multiline frontmatter description or unexpected YAML fields in ${relDoc} (expected 2 lines, got ${fmLines.length})`);
  }
  const nameLine = fmLines.find((l) => l.startsWith('name:'));
  const descLine = fmLines.find((l) => l.startsWith('description:'));
  const nameVal = nameLine ? nameLine.slice('name:'.length).trim() : null;
  if (!nameLine) errors.push(`Missing name in frontmatter: ${relDoc}`);
  else if (nameVal !== expectedSkillDirName) errors.push(`Frontmatter name mismatch in ${relDoc}: '${nameVal}' != '${expectedSkillDirName}'`);
  const descText = descLine ? descLine.slice('description:'.length).trim() : null;
  if (!descLine) {
    errors.push(`Missing single-line description in frontmatter: ${relDoc}`);
  } else if (descText.length === 0 || descText.length > 300) {
    errors.push(`Frontmatter description length invalid (${descText.length}) in ${relDoc}`);
  } else if (descText.startsWith('"') || descText.startsWith("'")) {
    const q = descText[0];
    if (descText.length < 2 || !descText.endsWith(q)) {
      errors.push(`Unclosed quoted description in ${relDoc}`);
    } else {
      const inner = descText.slice(1, -1);
      if (q === "'" && inner.replace(/''/g, '').includes("'")) {
        errors.push(`Unescaped single quote inside quoted description in ${relDoc}`);
      }
      if (q === '"' && inner.replace(/\\\\/g, '').replace(/\\"/g, '').includes('"')) {
        errors.push(`Unescaped double quote inside quoted description in ${relDoc}`);
      }
    }
  } else {
    if (/^[\[\]{}&*!|>'"%@`,?-]/.test(descText)) {
      errors.push(`Plain YAML scalar starts with reserved YAML indicator in ${relDoc}`);
    }
    if (/:(?:\s|$)/.test(descText)) {
      errors.push(`Plain YAML scalar contains ASCII ': ' or trailing ':' in ${relDoc}`);
    }
    if (/\s#/.test(descText)) {
      errors.push(`Plain YAML scalar contains unquoted ' #' comment token in ${relDoc}`);
    }
    if (/[\[\]{}]/.test(descText)) {
      errors.push(`Plain YAML scalar contains unquoted flow-collection bracket in ${relDoc}`);
    }
  }
  return { ok: errors.length === 0, errors, name: nameVal, description: descText };
}

// Negative regression fixtures for YAML frontmatter scalar guard
const sampleSkillPath = skillMdFiles[0];
const sampleSkillDirName = path.basename(path.dirname(sampleSkillPath));
const sampleSkillRaw = fs.readFileSync(sampleSkillPath, 'utf8');
assert.equal(
  validateSkillFrontmatter(sampleSkillRaw.replace(/^description:.*$/m, (m) => `${m} [`), sampleSkillDirName, 'fixture-unclosed-bracket').ok,
  false,
  'YAML frontmatter guard failed to catch unclosed [ at end of description'
);
assert.equal(
  validateSkillFrontmatter(sampleSkillRaw.replace(/^description:\s*(.*)$/m, 'description: [$1'), sampleSkillDirName, 'fixture-leading-bracket').ok,
  false,
  'YAML frontmatter guard failed to catch leading [ in description'
);
assert.equal(
  validateSkillFrontmatter(sampleSkillRaw.replace(/^description:\s*(.*)$/m, 'description: foo: bar $1'), sampleSkillDirName, 'fixture-ascii-colon').ok,
  false,
  'YAML frontmatter guard failed to catch unquoted ASCII ": " in description'
);

const parsedSkillsForPyYaml = [];
for (const skMdPath of skillMdFiles) {
  const relDoc = path.relative(PLUGIN_ROOT, skMdPath).replace(/\\/g, '/');
  const expectedSkillDirName = path.basename(path.dirname(skMdPath));
  const txt = fs.readFileSync(skMdPath, 'utf8');
  const check = validateSkillFrontmatter(txt, expectedSkillDirName, relDoc);
  assert.ok(check.ok, check.errors.join('; '));
  parsedSkillsForPyYaml.push({ relDoc, expectedSkillDirName, yamlBlock: txt.match(/^---\n([\s\S]*?)\n---\n/)[1] });
}

// Optional cross-check via PyYAML if installed in host Python
const pyYamlProbe = ['python', 'python3'].find((cmd) => spawnSync(cmd, ['-c', 'import yaml'], { stdio: 'ignore' }).status === 0);
if (pyYamlProbe) {
  const pyCheckOut = execFileSync(
    pyYamlProbe,
    [
      '-c',
      "import json, sys, yaml; items = json.loads(sys.stdin.buffer.read().decode('utf-8')); parsed = [(it, yaml.safe_load(it['yamlBlock'])) for it in items]; assert all(isinstance(d, dict) and d.get('name') == it['expectedSkillDirName'] and isinstance(d.get('description'), str) and bool(d.get('description').strip()) for it, d in parsed); print('PYYAML_OK=1')",
    ],
    {
      input: JSON.stringify(parsedSkillsForPyYaml),
      encoding: 'utf8',
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    }
  );
  assert.ok(pyCheckOut.includes('PYYAML_OK=1'), 'PyYAML safe_load cross-check failed');
}

function countUnionLiterals(tsText, typeName) {
  const typeMatch = tsText.match(new RegExp(`export\\s+type\\s+${typeName}\\s*=\\s*([^;]+);`));
  assert.ok(typeMatch, `Could not find union type '${typeName}' in source`);
  const cleaned = typeMatch[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const literals = cleaned.match(/'[^']+'/g) || [];
  assert.ok(literals.length > 0, `Empty union literals for '${typeName}'`);
  return literals.length;
}

const presetsSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills/webgl2-shader-cinema/resources/CinemaShaderPresets.ts'), 'utf8');
const transitionsSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills/remotion-cinema-pipeline/resources/CinemaTransitions.tsx'), 'utf8');
const stardustSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/StardustSculptureCanvas.tsx'), 'utf8');

const docCounts = {
  shaderCount: (presetsSrc.match(/^export const [A-Z0-9_]+_SHADER\b/gm) || []).length,
  cutCount: countUnionLiterals(transitionsSrc, 'CinemaCutType'),
  seamCount: countUnionLiterals(transitionsSrc, 'CreativeTransitionKind'),
  stardustStyleCount: countUnionLiterals(stardustSrc, 'StardustRenderStyle'),
  coalesceCount: countUnionLiterals(stardustSrc, 'StardustCoalesceMode'),
};
assert.ok(docCounts.shaderCount > 0, 'CinemaShaderPresets.ts must export > 0 *_SHADER presets');

function findStaleDocCounts(text, counts) {
  const issues = [];
  const rules = [
    {
      label: 'shaderCount',
      expected: counts.shaderCount,
      re: /(\d+)\s*套(?:可选)?(?:纯代码)?(?:空间(?:与材质)?|空间材质|真\s*HDR(?:\s*4-Pass)?)\s*(?:空间|材质|空间材质)?\s*(?:着色器)?\s*(?:预设|着色器)/g,
    },
    {
      label: 'shaderCount(Shader)',
      expected: counts.shaderCount,
      re: /(\d+)\s*套\s*(?:真\s*HDR(?:\s*4-Pass)?\s*)?Shader\b/gi,
    },
    {
      label: 'shaderCount(CinemaShaderPresets)',
      expected: counts.shaderCount,
      re: /CinemaShaderPresets\.ts[^\n]{0,120}?[（(]\s*(\d+)\s*套/g,
    },
    { label: 'cutCount', expected: counts.cutCount, re: /(\d+)\s*种(?:切境|转场)(?:文法)?/g },
    { label: 'seamCount', expected: counts.seamCount, re: /(\d+)\s*种(?:无\s*Hook\s*)?光学接缝/g },
    { label: 'stardustStyleCount', expected: counts.stardustStyleCount, re: /(\d+)\s*种\s*(?:`?StardustRenderStyle`?\s*)?材质风格/g },
    { label: 'coalesceCount', expected: counts.coalesceCount, re: /(\d+)\s*种\s*(?:`?coalesceMode`?\s*)?凝形(?:入场)?(?:文法)?/g },
  ];
  for (const rule of rules) {
    let m;
    while ((m = rule.re.exec(text)) !== null) {
      const actual = Number(m[1]);
      if (actual !== rule.expected) {
        issues.push(`${rule.label}: doc="${m[0]}" (${actual}) != code=${rule.expected}`);
      }
    }
  }
  return issues;
}

// Self-check stale count detector with synthetic negative & positive fixtures + real experience-distillation mutation
assert.equal(findStaleDocCounts('7 套真 HDR 空间着色器 + 13 种转场文法', docCounts).length, 2, 'Stale count detector failed negative fixture');
assert.equal(findStaleDocCounts(`${docCounts.shaderCount} 套真 HDR 着色器 + ${docCounts.cutCount} 种切境文法`, docCounts).length, 0, 'Stale count detector failed positive fixture');
const expDocRawForTest = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills/remotion-cinema-pipeline/references/experience-distillation.md'), 'utf8');
const mutatedExpDoc = expDocRawForTest.split(`${docCounts.shaderCount} 套`).join(`${docCounts.shaderCount - 1} 套`);
assert.equal(
  findStaleDocCounts(mutatedExpDoc, docCounts).length,
  2,
  'Stale shader count detector failed to catch mutating both 15->14 mentions in experience-distillation.md'
);

const staleDocIssues = [];
for (const mdPath of mdFiles) {
  const relDoc = path.relative(PLUGIN_ROOT, mdPath).replace(/\\/g, '/');
  const txt = fs.readFileSync(mdPath, 'utf8');
  for (const issue of findStaleDocCounts(txt, docCounts)) {
    staleDocIssues.push(`${relDoc}: ${issue}`);
  }
}
assert.equal(staleDocIssues.length, 0, `Stale doc counts detected:\n${staleDocIssues.join('\n')}`);

const shaderSkillText = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills/webgl2-shader-cinema/SKILL.md'), 'utf8');
const pipelineSkillText = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills/remotion-cinema-pipeline/SKILL.md'), 'utf8');
const stardustSkillText = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/SKILL.md'), 'utf8');
assert.ok(shaderSkillText.includes(`${docCounts.shaderCount} 套`), `webgl2-shader-cinema/SKILL.md must mention '${docCounts.shaderCount} 套'`);
assert.ok(pipelineSkillText.includes(`${docCounts.cutCount} 种`), `remotion-cinema-pipeline/SKILL.md must mention '${docCounts.cutCount} 种'`);
assert.ok(pipelineSkillText.includes(`${docCounts.seamCount} 种`), `remotion-cinema-pipeline/SKILL.md must mention '${docCounts.seamCount} 种'`);
assert.ok(stardustSkillText.includes(`${docCounts.stardustStyleCount} 种`), `webgl2-sdf-particle-sculpture/SKILL.md must mention '${docCounts.stardustStyleCount} 种'`);
assert.ok(stardustSkillText.includes(`${docCounts.coalesceCount} 种`), `webgl2-sdf-particle-sculpture/SKILL.md must mention '${docCounts.coalesceCount} 种'`);

let skillAssetCount = 0;
for (const skMdPath of skillMdFiles) {
  const skDir = path.dirname(skMdPath);
  const skName = path.basename(skDir);
  const skText = fs.readFileSync(skMdPath, 'utf8');
  for (const subDirName of ['resources', 'scripts']) {
    const subDir = path.join(skDir, subDirName);
    if (!fs.existsSync(subDir)) continue;
    for (const ent of fs.readdirSync(subDir, { withFileTypes: true })) {
      if (!ent.isFile() || !/\.(ts|tsx|py|mjs|cjs|cts)$/.test(ent.name)) continue;
      skillAssetCount++;
      assert.ok(skText.includes(ent.name), `Skill asset '${skName}/${subDirName}/${ent.name}' is not documented in skills/${skName}/SKILL.md`);
    }
  }
}

const reqTxtPath = path.join(PLUGIN_ROOT, 'requirements.txt');
assert.ok(fs.existsSync(reqTxtPath), 'Missing requirements.txt at plugin root');
const reqTxt = fs.readFileSync(reqTxtPath, 'utf8');
assert.ok(/^\s*numpy\b/m.test(reqTxt), 'requirements.txt must declare numpy');

assert.equal(pluginManifestRaw.license, 'MIT', `plugin.json license must be 'MIT', got '${pluginManifestRaw.license}'`);
const licenseText = fs.readFileSync(path.join(PLUGIN_ROOT, 'LICENSE'), 'utf8');
assert.ok(licenseText.includes('MIT License') && !licenseText.includes('PROPRIETARY LICENSE'), 'Root LICENSE must be MIT License without PROPRIETARY LICENSE notice');

console.log(
  `DOC_CODE_PARITY_OK=1 (v=${pluginVersion}, shaders=${docCounts.shaderCount}, cuts=${docCounts.cutCount}, seams=${docCounts.seamCount}, styles=${docCounts.stardustStyleCount}, coalesce=${docCounts.coalesceCount}, skills=${skillMdFiles.length}, assets=${skillAssetCount}, agentsChars=${agentsText.length})`
);

// 4. Built-in script self-tests & Gate 1 audit
runStudioRegression();
if (releaseMode) {
  runWorkflowToolsRegression();
} else {
  runTimelineSyncNleContractRegression();
}
const checkEnvArgs = [path.join(SCRIPT_DIR, 'init-project.mjs'), '--check-env'];
if (typeRoot) checkEnvArgs.push('--type-root', typeRoot);
const checkEnvRes = spawnSync(process.execPath, checkEnvArgs, { encoding: 'utf8' });
const checkEnvOut = `${checkEnvRes.stdout || ''}${checkEnvRes.stderr || ''}`;
process.stdout.write(checkEnvOut);
assert.ok(checkEnvOut.includes('HOST_ENV_CHECK_OK='), 'init-project.mjs --check-env must emit HOST_ENV_CHECK_OK marker');
if (requireFull) {
  assert.equal(checkEnvRes.status, 0, 'init-project.mjs --check-env must exit 0 under --require-full');
  assert.ok(checkEnvOut.includes('HOST_ENV_CHECK_OK=1'), 'init-project.mjs --check-env must print HOST_ENV_CHECK_OK=1');
} else if (checkEnvRes.status !== 0) {
  console.log('[WARN] init-project.mjs --check-env reported missing host tools (non-blocking without --require-full)');
}

const initArgs = [path.join(SCRIPT_DIR, 'init-project.mjs'), '--self-test'];
if (typeRoot) initArgs.push('--type-root', typeRoot);
execFileSync(process.execPath, initArgs, { stdio: 'inherit', timeout: 360_000 });

const gateSelfTestArgs = [path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), '--self-test'];
if (releaseMode) {
  // Optional ffmpeg-gated cases must explicitly run and pass before release can pass.
  const result = spawnSync(process.execPath, gateSelfTestArgs, {
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'inherit'],
    maxBuffer: 32 * 1024 * 1024,
  });
  const gateOutput = result.stdout ?? '';
  process.stdout.write(gateOutput);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Gate runner self-test failed (${result.status ?? result.signal ?? 'no status'}).`);
  const passedMarkers = new Set(gateOutput.split(/\r?\n/).map((line) => line.trim()));
  const requiredMarkers = [
    'LINKED_RENDER_INPUTS_OK=1',
    'RELEASE_MEDIA_STALE_MASTER_OK=1',
    'RELEASE_MEDIA_MULTI_COMP_OK=1',
    'RELEASE_MEDIA_LEGACY_MIX_OK=1',
  ];
  for (const marker of requiredMarkers) {
    assert.ok(passedMarkers.has(marker), `Release media regression did not pass or was skipped: ${marker}`);
  }
  console.log('RELEASE_MEDIA_REGRESSION_OK=1');
} else {
  execFileSync(process.execPath, gateSelfTestArgs, { stdio: 'inherit' });
}
execFileSync(
  process.execPath,
  [path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), 'gate1', '--project', PLUGIN_ROOT, '--src', 'skills', '--no-tsc', '--strict-angle'],
  { stdio: 'inherit' }
);
execFileSync(process.execPath, [path.join(SCRIPT_DIR, 'qa-stills-template.mjs'), '--self-test'], { stdio: 'inherit' });

const pyBin = ['python', 'python3'].find((cmd) => {
  const r = spawnSync(cmd, ['-c', 'import numpy'], { stdio: 'ignore' });
  return r.status === 0;
});
if (pyBin) {
  const pyOut = execFileSync(
    pyBin,
    [path.join(PLUGIN_ROOT, 'skills/cinema-foley-audio-mastering/scripts/audio-mastering-template.py'), '--self-test'],
    { encoding: 'utf8' }
  );
  process.stdout.write(pyOut);
  assert.ok(pyOut.includes('GATE3_AUDIO_PASS=1'), 'audio-mastering-template.py must print GATE3_AUDIO_PASS=1');
  assert.ok(pyOut.includes('IMPACT_DUCK_PASS=1'), 'audio-mastering-template.py must print IMPACT_DUCK_PASS=1');
  assert.ok(pyOut.includes('GATE3_SPLIT_BRAIN_BLOCKED=1'), 'audio-mastering-template.py must print GATE3_SPLIT_BRAIN_BLOCKED=1');
  assert.ok(pyOut.includes('STEMS_REMIX_PARITY_OK=1'), 'audio-mastering-template.py must print STEMS_REMIX_PARITY_OK=1');
  assert.ok(pyOut.includes('CINEMA_ENHANCE_DSP_PASS=1'), 'audio-mastering-template.py must print CINEMA_ENHANCE_DSP_PASS=1');
  assert.ok(pyOut.includes('AUDIO_DEPUMP_AND_AMBIENT_PASS=1'), 'audio-mastering-template.py must print AUDIO_DEPUMP_AND_AMBIENT_PASS=1');
  assert.ok(pyOut.includes('AUDIO_HISS_AND_SOLO_CLEAN_PASS=1'), 'audio-mastering-template.py must print AUDIO_HISS_AND_SOLO_CLEAN_PASS=1');
  assert.ok(pyOut.includes('AUDIO_V3281_EDGE_GUARDS_PASS=1'), 'audio-mastering-template.py must print AUDIO_V3281_EDGE_GUARDS_PASS=1');

  const hasPil = spawnSync(pyBin, ['-c', 'import PIL'], { stdio: 'ignore' }).status === 0;
  const hasScipy = spawnSync(pyBin, ['-c', 'import scipy'], { stdio: 'ignore' }).status === 0;
  const meshOut = execFileSync(
    pyBin,
    [
      path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/scripts/bake-mesh-to-stardust.py'),
      '--self-test',
      ...(requireFull ? ['--require-full'] : []),
    ],
    { encoding: 'utf8' }
  );
  process.stdout.write(meshOut);
  assert.ok(meshOut.includes('BAKE_MESH_SELF_TEST_OK=1'), 'bake-mesh-to-stardust.py must print BAKE_MESH_SELF_TEST_OK=1');
  if (hasPil || requireFull) {
    assert.ok(meshOut.includes('multiview=pass'), `bake-mesh-to-stardust.py must execute multiview self-test when Pillow is present: ${meshOut}`);
  }
  if ((hasPil && hasScipy) || requireFull) {
    assert.ok(meshOut.includes('ccFilter=pass'), `bake-mesh-to-stardust.py must execute ccFilter self-test when Pillow+SciPy are present: ${meshOut}`);
  }
  if (hasPil && hasScipy) {
    const bakeOut = execFileSync(
      pyBin,
      [path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/scripts/bake-stardust-cloud.py'), '--self-test'],
      { encoding: 'utf8' }
    );
    process.stdout.write(bakeOut);
    assert.ok(bakeOut.includes('BAKE_STARDUST_SELF_TEST_OK=1'), 'bake-stardust-cloud.py must print BAKE_STARDUST_SELF_TEST_OK=1');
  } else {
    const missingOpt = [!hasScipy && 'scipy', !hasPil && 'Pillow'].filter(Boolean);
    if (requireFull) {
      throw new Error(
        `Python optional dependencies missing for bake-stardust-cloud.py --self-test: ${missingOpt.join(', ')} (install with: pip install -r requirements.txt scipy Pillow)`
      );
    }
    console.log(`[SKIP] Python optional deps unavailable (missing: ${missingOpt.join(', ')}); skipped bake-stardust-cloud.py --self-test`);
  }
} else if (requireFull) {
  throw new Error('Python with numpy not found for audio-mastering-template.py / bake-mesh-to-stardust.py --self-test');
} else {
  console.log('[SKIP] Python + numpy unavailable; skipped audio-mastering-template.py & bake-mesh-to-stardust.py --self-test');
}

// 5. Strict TS compile, v3.15 invariants, Chromium WebGL2 compilation & order idempotency, real silent MP4 Gate 4
let isolatedTscStatus = 'unverified';
if (typeRoot) {
  const reqRef = Module.createRequire(path.join(typeRoot, 'package.json'));
  const resolvePkgEntry = (pkgName) => {
    try {
      return reqRef.resolve(pkgName);
    } catch {
      const cliPkg = reqRef.resolve('@remotion/cli/package.json');
      return Module.createRequire(cliPkg).resolve(pkgName);
    }
  };

  const ts = reqRef(resolvePkgEntry('typescript'));
  const remPkgPath = resolvePkgEntry('remotion/package.json');
  const remPkg = JSON.parse(fs.readFileSync(remPkgPath, 'utf8'));
  const remTypes = path.join(path.dirname(remPkgPath), remPkg.types);
  const reactTypesPkgPath = resolvePkgEntry('@types/react/package.json');
  const reactTypesDir = path.dirname(reactTypesPkgPath);
  const reactTypesPkg = JSON.parse(fs.readFileSync(reactTypesPkgPath, 'utf8'));
  const reactTypesEntry = path.join(reactTypesDir, reactTypesPkg.types || 'index.d.ts');
  const typesRootDir = path.dirname(reactTypesDir);

  let typesThreeDir = null;
  let hasThreeRuntime = false;
  try {
    const typesThreePkgPath = resolvePkgEntry('@types/three/package.json');
    typesThreeDir = path.dirname(typesThreePkgPath);
    resolvePkgEntry('three');
    hasThreeRuntime = true;
  } catch {
    typesThreeDir = null;
    hasThreeRuntime = false;
  }
  if (requireFull && (!typesThreeDir || !hasThreeRuntime)) {
    throw new Error('--require-full requires three and @types/three installed in --type-root');
  }

  const compilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    jsx: ts.JsxEmit.React,
    strict: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
    noImplicitReturns: true,
    noFallthroughCasesInSwitch: true,
    esModuleInterop: true,
    skipLibCheck: true,
    noEmit: true,
    baseUrl: typeRoot,
    typeRoots: [typesRootDir],
    types: ['react'],
    paths: {
      react: [reactTypesEntry],
      'react/*': [path.join(reactTypesDir, '*')],
      remotion: [remTypes],
      ...(typesThreeDir
        ? {
            three: [path.join(typesThreeDir, 'index.d.ts')],
            'three/examples/jsm/*': [path.join(typesThreeDir, 'examples', 'jsm', '*')],
            'three/addons/*': [path.join(typesThreeDir, 'examples', 'jsm', '*')],
          }
        : {}),
    },
  };

  const runTsc = (filesList, label) => {
    const prog = ts.createProgram(filesList, compilerOptions);
    const diags = ts.getPreEmitDiagnostics(prog);
    if (diags.length > 0) {
      const formatted = ts.formatDiagnosticsWithColorAndContext(diags, {
        getCurrentDirectory: () => PLUGIN_ROOT,
        getCanonicalFileName: (f) => f,
        getNewLine: () => '\n',
      });
      throw new Error(`Strict TSC failed [${label}]:\n${formatted}`);
    }
  };

  const tscFiles = typesThreeDir
    ? tsFiles
    : tsFiles.filter((f) => path.basename(f) !== 'ThreeCinemaStage.tsx');
  isolatedTscStatus = typesThreeDir ? 'passed' : 'passed_with_optional_skips';
  if (!typesThreeDir) {
    console.log('[SKIP] @types/three absent in --type-root; skipped ThreeCinemaStage.tsx TSC check (pass --require-full with three sandbox)');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc_plugin_verify_'));
  try {
    const barrelPath = path.join(tmpDir, 'barrel.ts');
    fs.writeFileSync(
      barrelPath,
      tscFiles.map((f) => `export * from ${JSON.stringify(f.replace(/\.(tsx|ts)$/, '').replace(/\\/g, '/'))};`).join('\n') + '\n',
      'utf8'
    );
    runTsc([...tscFiles, barrelPath], 'joint+barrel');
    console.log('JOINT_AND_BARREL_TSC_EXIT=0');

    let isoPassed = 0;
    for (const f of tscFiles) {
      runTsc([f], path.relative(PLUGIN_ROOT, f));
      isoPassed++;
    }
    console.log(`ISO_TSC_PASSED=${isoPassed}/${tscFiles.length}`);
    assert.equal(isoPassed, tscFiles.length);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 验证器把本地 TS 转成 CommonJS，Three.js 及其扩展统一使用同一套 ES 模块。
  const threeModules = new Map();
  if (hasThreeRuntime) {
    const pkg = path.resolve(path.dirname(resolvePkgEntry('three')), '..');
    const moduleEntry = JSON.parse(fs.readFileSync(path.join(pkg,'package.json'),'utf8')).module;
    threeModules.set('three', await import(pathToFileURL(path.resolve(pkg,moduleEntry)).href));
    for (const sub of ['loaders/DRACOLoader.js','loaders/GLTFLoader.js','utils/SkeletonUtils.js']) {
      const spec = 'three/examples/jsm/' + sub;
      threeModules.set(spec, await import(pathToFileURL(resolvePkgEntry(spec)).href));
    }
  }
  const loadTsModule = (absPath) => {
    const src = fs.readFileSync(absPath, 'utf8');
    const transpiled = ts.transpileModule(src, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.React,
        esModuleInterop: true,
      },
      fileName: absPath,
    });
    const mod = { exports: {} };
    const dir = path.dirname(absPath);
    const localReq = (spec) => {
      if (threeModules.has(spec)) return threeModules.get(spec);
      if (spec === 'react' || spec === 'remotion') return reqRef(resolvePkgEntry(spec));
      if (spec.startsWith('.')) {
        for (const ext of ['.ts', '.tsx', '.js', '']) {
          const cand = path.resolve(dir, spec + ext);
          if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return loadTsModule(cand);
        }
      }
      return reqRef(spec);
    };
    const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', transpiled.outputText);
    fn(localReq, mod, mod.exports, absPath, dir);
    return mod.exports;
  };

  const ccr = loadTsModule(path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/CinemaCameraRig.ts'));
  const sdfLib = loadTsModule(path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/DeterministicSdfLib.ts'));
  const pcf = loadTsModule(path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/PointCloudFigurePresets.ts'));
  const psc = loadTsModule(path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/ParticleSculptureCanvas.tsx'));
  const ssc = loadTsModule(path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/StardustSculptureCanvas.tsx'));
  const vsc = loadTsModule(path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/VideoStardustCanvas.tsx'));
  const psk = loadTsModule(path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/PoseSequenceKinematics.ts'));
  const ct = loadTsModule(path.join(PLUGIN_ROOT, 'skills/remotion-cinema-pipeline/resources/CinemaTransitions.tsx'));
  const tsync = loadTsModule(path.join(PLUGIN_ROOT, 'skills/remotion-cinema-pipeline/resources/TimelineSync.ts'));
  const framing = loadTsModule(path.join(PLUGIN_ROOT,'skills/remotion-cinema-pipeline/resources/CinemaComposition.tsx'));
  const overlap = (a,b) => a.left < b.left+b.width && a.left+a.width > b.left &&
    a.top < b.top+b.height && a.top+a.height > b.top;
  let layouts = 0, moves = 0;
  for (const [w,h] of [[1920,1080],[1080,1920],[1080,1440],[1080,1080],[2520,1080]]) {
    for (const scale of [1, .5, .25, 2]) {
      const width = w*scale, height = h*scale;
      const profile = framing.inferFrameProfile(width,height);
      const base = framing.composeFrame(width,height,profile);
      for (const focusX of [0,.05,.41,.42,.5,.95,1]) for (const focusY of [0,.05,.41,.42,.5,.95,1]) {
        const scene = {title:'潮汐的刻度'.repeat(14),visual:{src:'subject.png',focusX,focusY}};
        const {subject,heading,captions,safe,camera} = framing.composeFrame(width,height,profile,scene);
        for (const box of [subject,heading,captions]) {
          assert.ok(box.left>=safe.left && box.top>=safe.top && box.width>0 && box.height>0);
          assert.ok(box.left+box.width<=safe.left+safe.width && box.top+box.height<=safe.top+safe.height);
        }
        assert.ok(!overlap(subject,heading) && !overlap(heading,captions) && !overlap(subject,captions));
        assert.deepEqual(captions,base.captions);
        assert.ok(heading.width*heading.height > base.heading.width*base.heading.height);
        assert.equal(w>h ? subject.left<heading.left : subject.top<heading.top, (w>h ? focusX : focusY)<.42);
        for (let j=0;j<4;j++) for (let k=0;k<=10;k++) {
          const pose = framing.shotMotion(j,k/10,{camera});
          const {dx,dy} = framing.focusMotion(focusX,focusY,pose);
          assert.ok(focusX+dx>=.06-1e-9 && focusX+dx<=.94+1e-9 && focusY+dy>=.06-1e-9 && focusY+dy<=.94+1e-9);
          moves++;
        }
        layouts++;
      }
    }
  }
  console.log(`ADAPTIVE_FRAME_OK=1 layouts=${layouts} moves=${moves}`);
  const csp = loadTsModule(path.join(PLUGIN_ROOT, 'skills/webgl2-shader-cinema/resources/CinemaShaderPresets.ts'));
  const tsMod = loadTsModule(path.join(PLUGIN_ROOT, 'skills/webgl2-shader-cinema/resources/TerrainSandboxCanvas.tsx'));
  const kmk = loadTsModule(path.join(PLUGIN_ROOT, 'skills/motion-graphics-and-data-viz/resources/KineticMotionKit.tsx'));
  const tcs = hasThreeRuntime
    ? loadTsModule(path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/ThreeCinemaStage.tsx'))
    : null;

  // Base invariants
  const galaxyBuf = pcf.buildStarfieldBokehBuffer({ style: 'galaxy' });
  assert.equal(galaxyBuf.length / 8, 9880);
  for (let i = 0; i < galaxyBuf.length; i++) assert.ok(Number.isFinite(galaxyBuf[i]));
  assert.equal(ct.CinemaTransitionDirector({ sec: 2.0, events: [{ t: 2.0, halfDur: 0, kind: 'dawn-part' }] }), null);
  assert.equal(ct.CinemaTransitionDirector({sec:2,events:[{t:2,halfDur:0.45,kind:'ink-scroll',strength:0}]}),null);
  assert.ok(ct.CinemaTransitionDirector({sec:2,events:[{t:2,halfDur:0.45,kind:'ink-scroll',strength:0.6}]}));
  assert.equal(ct.CinemaShot({sec:1.99,startSec:0,endSec:2,inType:'none',outType:'rack-push',outDur:0,outLingerDur:0,outOverlap:false,children:'clip'}).props.style.opacity,1);
  const overlapOut = ct.CinemaShot({
    sec: 10.70,
    startSec: 0,
    endSec: 10,
    inType: 'none',
    outType: 'wipe-right',
    outDur: 0.85,
    children: 'ok',
  });
  assert.ok(overlapOut !== null);
  assert.equal(overlapOut.props.style.opacity, 1);
  assert.equal(typeof psc.useImageDraftPointCloud, 'function');

  // (a) Unified camera & trajectory parity
  const projectCamManual = (wp, cam, w, h) => {
    const rel = [wp[0] - cam.pos[0], wp[1] - cam.pos[1], wp[2] - cam.pos[2]];
    const dz = rel[0] * cam.fwd[0] + rel[1] * cam.fwd[1] + rel[2] * cam.fwd[2];
    const dx = rel[0] * cam.right[0] + rel[1] * cam.right[1] + rel[2] * cam.right[2];
    const dy = rel[0] * cam.up[0] + rel[1] * cam.up[1] + rel[2] * cam.up[2];
    return { sx: w * 0.5 + (dx / dz) * cam.fov * (h * 0.5), sy: h * 0.5 - (dy / dz) * cam.fov * (h * 0.5) };
  };
  const rollKfs = [
    { sec: 0, pos: [-1.4, 2.1, 2.5], target: [0.2, 0.3, -0.1], roll: 0.42, fov: 1.65 },
    { sec: 3, pos: [1.3, 1.9, 2.3], target: [-0.1, 0.4, 0.1], roll: -0.2, fov: 1.72 },
  ];
  const rollCam = ccr.evaluateCameraRig(1.2, rollKfs);
  const wpTest = [0.4, 0.65, -0.25];
  for (const [w, h] of [[1920, 1080], [1080, 1920]]) {
    const projA = projectCamManual(wpTest, rollCam, w, h);
    const projB = tsMod.projectWorldToScreen(wpTest, { pos: rollCam.pos, target: rollCam.target, up: rollCam.up, fov: rollCam.fov, roll: rollCam.roll }, w, h);
    assert.ok(projB.visible, `Point must be visible on ${w}x${h}`);
    assert.ok(Math.hypot(projA.sx - projB.sx, projA.sy - projB.sy) < 1e-4, `Cross-engine projection parity mismatch on ${w}x${h}`);
    if (tcs) {
      const projT = tcs.projectThreeWorldToScreen(wpTest, { pos: rollCam.pos, target: rollCam.target, up: rollCam.up, fov: rollCam.fov, roll: rollCam.roll }, w, h);
      assert.ok(projT.visible, `Three.js point must be visible on ${w}x${h}`);
      assert.ok(Math.hypot(projA.sx - projT.sx, projA.sy - projT.sy) < 1e-3, `ThreeCinemaStage projection parity mismatch on ${w}x${h}: expected (${projA.sx},${projA.sy}), got (${projT.sx},${projT.sy})`);
    }
  }
  // Manual sideways camera without upHint + PI/4 roll
  const sideBasis = ccr.computeCameraBasis([3, 0, 0], [0, 0, 0], Math.PI / 4);
  const sideCam = { pos: [3, 0, 0], target: [0, 0, 0], fov: 1.6, roll: Math.PI / 4 };
  const projSideA = projectCamManual([0, 0.5, 0.4], { ...sideCam, ...sideBasis }, 1920, 1080);
  const projSideB = tsMod.projectWorldToScreen([0, 0.5, 0.4], sideCam, 1920, 1080);
  assert.ok(Math.hypot(projSideA.sx - projSideB.sx, projSideA.sy - projSideB.sy) < 1e-4);
  if (tcs) {
    const projSideT = tcs.projectThreeWorldToScreen([0, 0.5, 0.4], sideCam, 1920, 1080);
    assert.ok(Math.hypot(projSideA.sx - projSideT.sx, projSideA.sy - projSideT.sy) < 1e-3, 'ThreeCinemaStage sideways roll PI/4 projection parity mismatch');
  }

  // #22: JSON round-trip of { pos, target, up: computeCameraBasis(...).up, roll } must not double-apply roll,
  // while ordinary unrolled up=[0,1,0] and explicit upPreRolled:false must still apply roll cleanly.
  const rollRefBasis = ccr.computeCameraBasis([0, 0, 3], [0, 0, 0], Math.PI / 6);
  assert.equal(rollRefBasis.upPreRolled, true, 'computeCameraBasis with non-zero roll must mark upPreRolled=true');
  assert.equal(ccr.computeCameraBasis([0, 0, 3], [0, 0, 0], 0).upPreRolled, false, 'computeCameraBasis with zero roll must mark upPreRolled=false');
  const rollAssembledRaw = { pos: [0, 0, 3], target: [0, 0, 0], up: rollRefBasis.up, fov: 1.55, roll: Math.PI / 6 };
  const rollAssembledJson = JSON.parse(JSON.stringify(rollAssembledRaw));
  const rollUnrolledPlain = { pos: [0, 0, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 1.55, roll: Math.PI / 6 };
  const rollExplicitFalse = { ...rollAssembledJson, upPreRolled: false };
  const rollTestPt = [0.45, 0.25, 0];
  const projRollRef = projectCamManual(rollTestPt, { ...rollAssembledRaw, ...rollRefBasis }, 1920, 1080);
  const projRollTsJson = tsMod.projectWorldToScreen(rollTestPt, rollAssembledJson, 1920, 1080);
  const projRollTsPlain = tsMod.projectWorldToScreen(rollTestPt, rollUnrolledPlain, 1920, 1080);
  const projRollTsFalse = tsMod.projectWorldToScreen(rollTestPt, rollExplicitFalse, 1920, 1080);
  assert.ok(Math.hypot(projRollRef.sx - projRollTsJson.sx, projRollRef.sy - projRollTsJson.sy) < 1e-4, 'TerrainSandboxCanvas must not double-roll JSON-serialized computeCameraBasis.up');
  assert.ok(Math.hypot(projRollRef.sx - projRollTsPlain.sx, projRollRef.sy - projRollTsPlain.sy) < 1e-4, 'TerrainSandboxCanvas must still apply roll to plain unrolled up=[0,1,0]');
  assert.ok(Math.hypot(projRollRef.sx - projRollTsFalse.sx, projRollRef.sy - projRollTsFalse.sy) > 20, 'TerrainSandboxCanvas must honor explicit upPreRolled:false');
  if (tcs) {
    const projRollThreeJson = tcs.projectThreeWorldToScreen(rollTestPt, rollAssembledJson, 1920, 1080);
    const projRollThreePlain = tcs.projectThreeWorldToScreen(rollTestPt, rollUnrolledPlain, 1920, 1080);
    const projRollThreeFalse = tcs.projectThreeWorldToScreen(rollTestPt, rollExplicitFalse, 1920, 1080);
    assert.ok(Math.hypot(projRollRef.sx - projRollThreeJson.sx, projRollRef.sy - projRollThreeJson.sy) < 1e-3, 'ThreeCinemaStage must not double-roll JSON-serialized computeCameraBasis.up');
    assert.ok(Math.hypot(projRollRef.sx - projRollThreePlain.sx, projRollRef.sy - projRollThreePlain.sy) < 1e-3, 'ThreeCinemaStage must still apply roll to plain unrolled up=[0,1,0]');
    assert.ok(Math.hypot(projRollRef.sx - projRollThreeFalse.sx, projRollRef.sy - projRollThreeFalse.sy) > 20, 'ThreeCinemaStage must honor explicit upPreRolled:false');
  }

  // Near-pole & straight-over-zenith continuity (#21): evaluateCameraRig & parallelTransportUp must stay +X continuous
  const poleKfs = [
    { sec: 0, pos: [0, 2.2, 1.8], target: [0, 0, 0] },
    { sec: 1, pos: [0, 3.0, 0.0003], target: [0, 0, 0] },
    { sec: 2, pos: [0, 3.0, -0.0003], target: [0, 0, 0] },
    { sec: 3, pos: [0, 2.2, -1.8], target: [0, 0, 0] },
  ];
  const camBeforePole = ccr.evaluateCameraRig(0.9999, poleKfs);
  const camAfterPole = ccr.evaluateCameraRig(1.0001, poleKfs);
  const upDotPole = camBeforePole.up[0] * camAfterPole.up[0] + camBeforePole.up[1] * camAfterPole.up[1] + camBeforePole.up[2] * camAfterPole.up[2];
  assert.ok(upDotPole > 0.99, `Overhead pole transition must stay continuous (dot=${upDotPole})`);
  const zenithWideKfs = [
    { sec: 0, pos: [0, 0, 2.0], target: [0, 0, 0] },
    { sec: 1, pos: [0, -2.0, -1.0], target: [0, 0, 0] },
  ];
  for (const tCheck of [0, 0.25, 0.5, 0.75, 1.0]) {
    const zCam = ccr.evaluateCameraRig(tCheck, zenithWideKfs);
    assert.ok(zCam.right[0] > 0.999, `Wide zenith-crossing arc flipped right axis at t=${tCheck}: right=${JSON.stringify(zCam.right)}`);
  }
  const epsZ = 0.001;
  const fwdPreZ = [0, Math.cos(epsZ), -Math.sin(epsZ)];
  const fwdPostZ = [0, Math.cos(epsZ), Math.sin(epsZ)];
  const preZBasis = ccr.computeCameraBasis([0, -Math.cos(epsZ), Math.sin(epsZ)], [0, 0, 0], 0);
  const ptUp = ccr.parallelTransportUp(fwdPreZ, fwdPostZ, preZBasis.up);
  const postZBasis = ccr.computeCameraBasis([0, -Math.cos(epsZ), -Math.sin(epsZ)], [0, 0, 0], 0, ptUp);
  assert.ok(postZBasis.right[0] > 0.9999, `parallelTransportUp must preserve +X right across zenith, got ${JSON.stringify(postZBasis.right)}`);
  // #21 micro-angle same-side near-zenith continuity (5e-7 vs 1.5e-6 rad without upHint must not flip at old 1e-6 cutoff)
  const microA = 5e-7;
  const microB = 1.5e-6;
  const microCamA = { pos: [0, -3 * Math.cos(microA), -3 * Math.sin(microA)], target: [0, 0, 0], fov: 1.5, roll: 0 };
  const microCamB = { pos: [0, -3 * Math.cos(microB), -3 * Math.sin(microB)], target: [0, 0, 0], fov: 1.5, roll: 0 };
  const microBasisA = ccr.computeCameraBasis(microCamA.pos, microCamA.target, 0);
  const microBasisB = ccr.computeCameraBasis(microCamB.pos, microCamB.target, 0);
  assert.ok(microBasisA.right[0] < -0.9999 && microBasisB.right[0] < -0.9999, `Same-side micro-angle near zenith must not flip sign: A=${microBasisA.right[0]}, B=${microBasisB.right[0]}`);
  const microTsA = tsMod.projectWorldToScreen([0.3, 0, 0], microCamA, 1920, 1080);
  const microTsB = tsMod.projectWorldToScreen([0.3, 0, 0], microCamB, 1920, 1080);
  assert.ok(Math.hypot(microTsA.sx - microTsB.sx, microTsA.sy - microTsB.sy) < 1e-2, `Terrain micro-angle near zenith jumped: (${microTsA.sx},${microTsA.sy}) vs (${microTsB.sx},${microTsB.sy})`);
  if (tcs) {
    const microThreeA = tcs.projectThreeWorldToScreen([0.3, 0, 0], microCamA, 1920, 1080);
    const microThreeB = tcs.projectThreeWorldToScreen([0.3, 0, 0], microCamB, 1920, 1080);
    assert.ok(Math.hypot(microThreeA.sx - microThreeB.sx, microThreeA.sy - microThreeB.sy) < 1e-2, `Three micro-angle near zenith jumped: (${microThreeA.sx},${microThreeA.sy}) vs (${microThreeB.sx},${microThreeB.sy})`);
  }

  // Monotone non-overshoot, stop-at-keyframes, constant-speed, minTargetDistance, debug & cut-continuity
  const monoKfs = [
    { sec: 0, pos: [0, 0, 4], target: [0, 0, 0] },
    { sec: 1, pos: [0, 0, 2], target: [0, 0, 0] },
    { sec: 2, pos: [0, 0, 2], target: [0, 0, 0] },
  ];
  for (let t = 0; t <= 2.0; t += 0.1) {
    const st = ccr.evaluateCameraRig(t, monoKfs, { intent: 'pass-through', allowOvershoot: false });
    assert.ok(st.pos[2] >= 1.9999 && st.pos[2] <= 4.0001, `Monotone spline overshot z=${st.pos[2]} at t=${t}`);
  }
  const stoppedMid = ccr.evaluateCameraRig(1.5, monoKfs, { intent: 'stop-at-keyframes' });
  assert.ok(Math.abs(stoppedMid.pos[2] - 2.0) < 1e-5, 'Identical plateau keyframes must hold position in stop-at-keyframes');
  const constKfs = [
    { sec: 0, pos: [0, 0, 5], target: [0, 0, 0] },
    { sec: 1, pos: [1, 0, 5], target: [0, 0, 0] },
    { sec: 4, pos: [7, 0, 5], target: [0, 0, 0] },
  ];
  const constMid = ccr.evaluateCameraRig(2.0, constKfs, { intent: 'constant-speed' });
  assert.ok(Math.abs(constMid.pos[0] - 3.5) < 0.08, `Constant-speed midpoint expected ~3.5, got ${constMid.pos[0]}`);
  const minDistCam = ccr.evaluateCameraRig(0.5, [
    { sec: 0, pos: [0, 0, 0.5], target: [0, 0, 0] },
    { sec: 1, pos: [0, 0, -0.5], target: [0, 0, 0] },
  ], { minTargetDistance: 0.45 });
  assert.ok(Math.hypot(minDistCam.pos[0], minDistCam.pos[1], minDistCam.pos[2]) >= 0.449, 'minTargetDistance must prevent passing through target');
  const shotKfs = ccr.buildCameraShotKeyframes({ kind: 'push-lock', startSec: 0, endSec: 4, target: [0, 0, 0], fromPos: [0, 0, 4], toPos: [0, 0, 2.5], holdStartSec: 0.4 });
  assert.ok(shotKfs.length >= 3);
  const dbg = ccr.buildCameraRigDebugData(shotKfs, { intent: 'pass-through', allowOvershoot: false });
  assert.ok(dbg.topViewPath.startsWith('M ') && dbg.sideViewPath.startsWith('M ') && dbg.minTargetDist >= 2.4);
  const cutRep = ccr.analyzeCutContinuity(
    { keyframes: [{ sec: 0, pos: [-2, 0, 3], target: [0, 0, 0] }, { sec: 2, pos: [1.5, 0, 3], target: [0, 0, 0] }], cutSec: 2, subjectWorld: [0, 0, 0] },
    { keyframes: [{ sec: 2, pos: [1.5, 0, 3], target: [0, 0, 0] }, { sec: 4, pos: [-2, 0, 3], target: [0, 0, 0] }], cutSec: 2, subjectWorld: [0, 0, 0] }
  );
  assert.ok(cutRep.advisories.some((a) => a.startsWith('direction-reversal')), `Expected direction-reversal advisory: ${cutRep.advisories}`);

  // (b) Image draft black cutout & truncated buffer RangeError
  const blackCutout = new Uint8ClampedArray(8 * 8 * 4);
  for (let y = 2; y <= 5; y++) {
    for (let x = 2; x <= 5; x++) {
      blackCutout[(y * 8 + x) * 4 + 3] = 255;
    }
  }
  const inspBlack = pcf.inspectImageDraftPointCloud({ rgba: blackCutout, width: 8, height: 8, count: 100, starfield: 'clean' });
  assert.equal(inspBlack.resolvedMode, 'alpha-cutout');
  assert.ok(inspBlack.subjectCount > 0, 'Opaque black cutout on transparent PNG must yield subject points');
  assert.throws(() => pcf.inspectImageDraftPointCloud({ rgba: new Uint8ClampedArray(10), width: 8, height: 8 }), RangeError);

  // (c) Thin ellipsoid SDF & ribbon RMF continuity
  const ellipSdf = ([x, y, z]) => (Math.hypot(x / 0.42, y / 0.03, z / 0.42) - 1) * 0.03;
  const ellipPts = sdfLib.sampleSdfSurface(ellipSdf, { min: [-0.55, -0.18, -0.55], max: [0.55, 0.18, 0.55] }, { count: 120, jitter: 0, shellThickness: 0.04, surfaceTolerance: 0.01, strictCount: true });
  assert.ok(ellipPts.length >= 60);
  for (const pt of ellipPts) {
    assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y) && Number.isFinite(pt.z));
    assert.ok(Math.abs(ellipSdf([pt.x, pt.y, pt.z])) <= 0.012);
  }
  const rmFrames = sdfLib.buildParallelTransportRibbonFrames((u) => [Math.cos(u * 6.28), Math.sin(u * 3.14), Math.sin(u * 6.28)], 1.0, 64);
  assert.ok(rmFrames.length >= 32);
  for (let i = 1; i < rmFrames.length; i++) {
    const dn = rmFrames[i - 1].norm[0] * rmFrames[i].norm[0] + rmFrames[i - 1].norm[1] * rmFrames[i].norm[1] + rmFrames[i - 1].norm[2] * rmFrames[i].norm[2];
    assert.ok(dn > 0.8, `RMF ribbon normal jumped between steps (dot=${dn})`);
  }
  const ribPts = sdfLib.generateRibbonParticles((u) => [u * 2 - 1, Math.sin(u * 4) * 0.4, 0], { count: 400 });
  assert.equal(ribPts.length, 400);

  // (d) TimelineSync & deliverables regressions
  const vttParsed = tsync.parseSrt(
    'WEBVTT\n\nSTYLE\n::cue { color: white; }\n\nNOTE ignore --> note\n\n1\n00:00:01,000 --> 00:00:02,500\n<b>第一句</b>\n2\n00:00:03,000 --> 00:00:04,500\n第二句\n',
    { stripHtmlTags: true }
  );
  assert.equal(vttParsed.length, 2);
  assert.equal(vttParsed[0].text, '第一句');
  assert.equal(tsync.sampleBeatBand([0, 10], 1, 30, 60), 5);
  assert.equal(tsync.getAspectSafeZone(1080, 1920).isPortrait, true);
  const dirtyTrans = tsync.computeAffectedTimeRanges({ kind: 'transition', cutSec: 10, outDur: 0.8, inDur: 0.9 }, [{ id: 'a', startSec: 0, endSec: 10 }]);
  assert.ok(Math.abs(dirtyTrans[0][0] - 9.2) < 1e-6 && Math.abs(dirtyTrans[0][1] - 10.9) < 1e-6);
  assert.ok(tsync.formatSrt(vttParsed).includes('00:00:01,000 --> 00:00:02,500'));
  assert.ok(JSON.parse(tsync.exportShotSheetJson([{ id: 's1', startSec: 0, endSec: 4, title: '幕一' }], 24)).scenes[0].endFrame === 96);
  assert.ok(tsync.exportShotSheetCsv([{ id: 's1', startSec: 0, endSec: 4, title: '幕一' }], 24).includes('s1'));
  console.log('V315_RUNTIME_INVARIANTS_OK=1');

  // v3.16 runtime invariants: (e) C1 target-pass-through bypass & preflight
  const passKfs = [
    { sec: 0, pos: [0, 0, 0.18], target: [0, 0, 0] },
    { sec: 1, pos: [0, 0, -0.18], target: [0, 0, 0] },
  ];
  const camPassBefore = ccr.evaluateCameraRig(0.49999, passKfs, { minTargetDistance: 0.8 });
  const camPassAfter = ccr.evaluateCameraRig(0.50001, passKfs, { minTargetDistance: 0.8 });
  const passDistA = Math.hypot(...camPassBefore.pos);
  const passDistB = Math.hypot(...camPassAfter.pos);
  const passFwdDot = camPassBefore.fwd[0] * camPassAfter.fwd[0] + camPassBefore.fwd[1] * camPassAfter.fwd[1] + camPassBefore.fwd[2] * camPassAfter.fwd[2];
  const passPosDelta = Math.hypot(
    camPassBefore.pos[0] - camPassAfter.pos[0],
    camPassBefore.pos[1] - camPassAfter.pos[1],
    camPassBefore.pos[2] - camPassAfter.pos[2]
  );
  assert.ok(passDistA >= 0.799 && passDistB >= 0.799, `Continuous bypass violated minTargetDistance: ${passDistA}, ${passDistB}`);
  assert.ok(passFwdDot > 0.99 && passPosDelta < 0.01, `Bypass jumped across midpoint (fwdDot=${passFwdDot}, posDelta=${passPosDelta})`);
  const pfWarn = ccr.preflightCameraConstraints(
    [
      { sec: 0, pos: [0, 0, 0.25], target: [0, 0, 0] },
      { sec: 1, pos: [0, 0, -0.25], target: [0, 0, 0] },
    ],
    {},
    { minTargetDistance: 0.6, fps: 30 }
  );
  assert.equal(pfWarn.ok, false);
  assert.ok(pfWarn.issues.some((it) => it.kind === 'target-pass-through'), `Expected target-pass-through preflight issue: ${JSON.stringify(pfWarn.issues)}`);
  console.log('CAMERA_PREFLIGHT_AND_BYPASS_OK=1');

  // (f) Figure local performance, lantern tracking & spatial morph
  const baseFigPts = pcf.buildPointCloudFigurePoints({ pose: 'holding-lantern', count: 800, starfield: 'clean', fidelity: 'balanced' });
  const perfPose = { headYaw: 0.25, rightArmRaise: 0.65, lanternSwing: 0.15, torsoLean: 0.08 };
  const perfFigPts = pcf.applyFigurePerformance(baseFigPts, perfPose);
  assert.equal(perfFigPts.length, baseFigPts.length);
  for (let i = 0; i < baseFigPts.length; i++) {
    assert.equal(perfFigPts[i].seed, baseFigPts[i].seed, 'applyFigurePerformance must keep deterministic point seed/index');
  }
  const lanternBase = pcf.resolvePerformedLanternLightPos({});
  const lanternRaised = pcf.resolvePerformedLanternLightPos(perfPose);
  assert.ok(lanternRaised[1] > lanternBase[1] + 0.1, `Raised arm must lift lantern pointLight Y (${lanternBase[1]} -> ${lanternRaised[1]})`);
  const sortedA = pcf.sortPointsSpatiallyForMorph(baseFigPts);
  const sortedB = pcf.sortPointsSpatiallyForMorph(pcf.buildPointCloudFigurePoints({ pose: 'standing-gaze', count: 800, starfield: 'clean' }));
  const morphBufA = pcf.buildPerformedFigureBuffer(sortedA, {});
  const morphBufB = pcf.buildPerformedFigureBuffer(sortedB, {});
  const morphMid = pcf.morphPointCloudBuffers(morphBufA, morphBufB, 0.5, { arcLift: 0.12, swirl: 0.2 });
  assert.equal(morphMid.length, Math.max(morphBufA.length, morphBufB.length));
  for (let i = 0; i < morphMid.length; i++) assert.ok(Number.isFinite(morphMid[i]));
  console.log('FIGURE_PERFORMANCE_AND_MORPH_OK=1');

  // (g) Real CSV/GeoJSON ingestion & conversational timecode/choice utilities
  const csvRows = tsync.parseCsvDataset('\uFEFFyear,label,value\n2021,"Step, One",12.5 km\n2022,Step Two,18.0 km\n');
  assert.equal(csvRows.length, 2);
  assert.equal(csvRows[0].label, 'Step, One');
  const valOk = tsync.validateDataSeries(csvRows, { valueField: 'value', timeField: 'year', labelField: 'label', requireMonotonicTime: true });
  assert.ok(valOk.ok && valOk.points.length === 2 && valOk.min === 12.5 && valOk.max === 18);
  const valUnitErr = tsync.validateDataSeries(
    [{ year: '2021', value: '12 km' }, { year: '2022', value: '50 m' }],
    { valueField: 'value', timeField: 'year' }
  );
  assert.equal(valUnitErr.ok, false);
  assert.ok(valUnitErr.errors.some((e) => e.includes('unit mismatch')));
  const geoRes = tsync.parseGeoJsonToSandbox({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { name: 'Alpha', value: 0.8 }, geometry: { type: 'Point', coordinates: [115.0, 26.0] } },
      { type: 'Feature', properties: { name: 'Beta', value: 0.5 }, geometry: { type: 'Point', coordinates: [115.5, 26.4] } },
      { type: 'Feature', properties: { name: 'Route1' }, geometry: { type: 'LineString', coordinates: [[115.0, 26.0], [115.5, 26.4]] } },
    ],
  });
  assert.ok(geoRes.peaks.length === 2 && geoRes.pins.length === 2 && geoRes.routes.length === 1);
  const dataCues = tsync.buildDataDrivenCues(valOk.points, { startSec: 1, stepSec: 2, prefix: '里程' });
  assert.ok(dataCues.length === 2 && dataCues[0].startSec === 1 && dataCues[1].text.includes('18 km'));
  assert.equal(tsync.parseTimecodeToSec('01:05.5'), 65.5);
  assert.equal(tsync.formatReviewTimecode(65.5), '01:05.5');
  assert.equal(tsync.locateFeedbackTimecode('00:05', [{ id: 's1', startSec: 0, endSec: 4 }, { id: 's2', startSec: 4, endSec: 8 }])?.sceneId, 's2');
  assert.equal(tsync.parseChoiceShorthand('B+C', ['act-1', 'act-2']).sceneVariants['act-2'], 'C');
  assert.equal(tsync.locateFeedbackTimecode('00:09', [{ id: 'act-4', startSec: 6.56, endSec: 8 }], { showCredit: true, creditDurationSec: 3.5, contentDurationSec: 8 })?.sceneId, 'credit');
  assert.equal(tsync.locateFeedbackTimecode('03:00', [{ id: 'act-4', startSec: 6.56, endSec: 8 }], { showCredit: false, contentDurationSec: 8 }), null);
  const fullParsedTs = tsync.parseChoiceShorthand('fontPreset=brush-monument,fidelity=sculptural,creditText="出品：测试组"', ['act-1']);
  assert.equal(fullParsedTs.errors.length, 0);
  assert.equal(fullParsedTs.fontPreset, 'brush-monument');
  assert.equal(fullParsedTs.fidelity, 'sculptural');
  assert.equal(fullParsedTs.creditText, '出品：测试组');
  assert.ok(tsync.parseChoiceShorthand('unknownKey=1', ['act-1']).errors.length > 0);
  console.log('DATA_INGEST_AND_GEOJSON_OK=1');

  // (h) Four-track subtitles & NLE relay (FCPXML 1.9 + CMX3600 EDL) round-trip
  const subTracks = tsync.exportSubtitleTracks([
    { startSec: 0.5, endSec: 2.0, text: '主语行', secondaryText: 'Secondary line', speaker: '旁白', soundCue: '风雷' },
  ]);
  assert.ok(subTracks.hasSecondary && subTracks.hasSdhAnnotations);
  assert.ok(subTracks.primary.includes('主语行') && !subTracks.primary.includes('Secondary line'));
  assert.ok(subTracks.secondary.includes('Secondary line'));
  assert.ok(subTracks.sdh.includes('[旁白] 主语行') && subTracks.sdh.includes('(风雷)'));
  const nleInput = {
    projectName: 'VerifyProj',
    fps: 60,
    width: 1080,
    height: 1920,
    totalFrames: 480,
    segments: [
      { id: 'act-1', filePath: 'segments/act-1.mp4', startFrame: 0, endFrame: 239 },
      { id: 'act-2', filePath: 'segments/act-2.mp4', startFrame: 240, endFrame: 479 },
    ],
    audioStems: [
      { role: 'dialogue', filePath: 'stems/dialogue.wav', durationFrames: 480 },
      { role: 'music', filePath: 'stems/music.wav', durationFrames: 480 },
    ],
    cues: dataCues,
  };
  const fcpxmlSample = tsync.exportFcpxml19(nleInput);
  const edlSample = tsync.exportCmx3600Edl(nleInput);
  const nleRound = tsync.validateNleTimelineRoundTrip(fcpxmlSample, edlSample, { fps: 60, totalFrames: 480, segmentCount: 2, stemCount: 2 });
  assert.ok(nleRound.ok, `NLE roundtrip failed: ${nleRound.errors.join('; ')}`);

  // P2/P3 regression: NLE sourceStartFrame offset + deduplicated <asset> + non-ASCII reel fallback + ShaderCanvas toneMap='none' bypass
  const nleSrcInput = {
    projectName: 'VerifySrcProj',
    fps: 24,
    width: 1920,
    height: 1080,
    totalFrames: 96,
    segments: [
      { id: '第一幕', filePath: 'renders/shared_master.mp4', startFrame: 0, endFrame: 47, sourceStartFrame: 48 },
      { id: '第二幕', filePath: 'renders/shared_master.mp4', startFrame: 48, endFrame: 95, sourceStartFrame: 96 },
    ],
    audioStems: [{ role: '旁白', filePath: 'audio/vo.wav', durationFrames: 96 }],
  };
  const fcpxmlSrc = tsync.exportFcpxml19(nleSrcInput);
  const edlSrc = tsync.exportCmx3600Edl(nleSrcInput);
  assert.equal((fcpxmlSrc.match(/<asset\b(?!-)/g) || []).length, 2, 'FCPXML must deduplicate <asset> by shared filePath (1 video + 1 audio stem)');
  assert.equal((fcpxmlSrc.match(/\bref="r_v1"/g) || []).length, 2, 'Both video <asset-clip> entries must share ref="r_v1"');
  assert.ok(fcpxmlSrc.includes('<asset id="r_v1"'), 'FCPXML deduplicated asset must use id="r_v1"');
  assert.ok(fcpxmlSrc.includes('start="48/24s"'), 'FCPXML clip start= must reflect sourceStartFrame');
  assert.ok(edlSrc.includes('REEL0001') && edlSrc.includes('00:00:02:00 00:00:04:00 00:00:00:00 00:00:02:00'), 'CMX3600 EDL must emit REEL0001 and sourceStartFrame srcIn');
  assert.ok(edlSrc.includes('AUD00003'), 'CMX3600 EDL must fall back to AUD##### for non-ASCII audio role');
  const nleSrcRound = tsync.validateNleTimelineRoundTrip(fcpxmlSrc, edlSrc, { fps: 24, totalFrames: 96, segmentCount: 2, stemCount: 1 });
  assert.ok(nleSrcRound.ok, `NLE sourceStartFrame roundtrip failed: ${nleSrcRound.errors.join('; ')}`);
  console.log('NLE_RELAY_ROUNDTRIP_OK=1');

  // (i) ShutterMotionBlur React structure verification & v3.17 engine invariants
  const blurOn = ct.ShutterMotionBlur({ velocityPx: [14, 0], shutterAngleDeg: 180, samples: 4, children: 'frame' });
  const blurOff = ct.ShutterMotionBlur({ velocityPx: [14, 0], shutterAngleDeg: 0, samples: 4, children: 'frame' });
  assert.ok(Array.isArray(blurOn.props.children) && blurOn.props.children.length === 4);
  assert.equal(blurOff.props.children, 'frame');
  assert.equal(typeof kmk.ParallaxStage25D, 'function');

  // v3.17 invariants: stardust-only preset (0 bokeh), default zero-bokeh rule, paired mismatched morph buffers, bas-relief jib/preflight, rig screen projection, stardust-veil & aerial-citylights preset
  const sdOnlyBuf = pcf.buildStarfieldBokehBuffer({ style: 'stardust-only' });
  assert.ok(sdOnlyBuf.length > 0 && sdOnlyBuf.length % 8 === 0, 'stardust-only must emit valid 8-float buffer');
  let sdBokehCount = 0;
  for (let i = 0; i < sdOnlyBuf.length; i += 8) {
    if (sdOnlyBuf[i + 7] > 0.88) sdBokehCount++;
  }
  assert.equal(sdBokehCount, 0, 'stardust-only preset must emit zero big bokeh orbs');
  const defaultStarBuf = pcf.buildStarfieldBokehBuffer();
  assert.equal(defaultStarBuf.length, sdOnlyBuf.length, 'Default buildStarfieldBokehBuffer() must use stardust-only');
  const defaultFigPts = pcf.buildPointCloudFigurePoints({ count: 600 });
  assert.equal(defaultFigPts.filter((pt) => pt.soft > 0.88).length, 0, 'Default buildPointCloudFigurePoints() must emit zero big bokeh orbs');
  if (rootPluginManifest) {
    assert.ok(
      Array.isArray(rootPluginManifest.suggestedPrompts) && rootPluginManifest.suggestedPrompts.length <= 3,
      'plugin.json suggestedPrompts must not exceed 3 items'
    );
  }

  const smallBufA = pcf.buildPointCloudFigureBuffer({ pose: 'standing-gaze', count: 320, starfield: 'clean' });
  const largerBufB = pcf.buildPointCloudFigureBuffer({ pose: 'striding-forward', count: 520, starfield: 'clean' });
  assert.notEqual(smallBufA.length, largerBufB.length, 'Test fixture must use mismatched point counts');
  const pairedMorph = pcf.buildPairedMorphBuffers(smallBufA, largerBufB, { strata: 48, scaleA: 1.1, offsetB: [0.2, 0.05, 0] });
  assert.equal(pairedMorph.fromBuffer.length, pairedMorph.count * 8);
  assert.equal(pairedMorph.toBuffer.length, pairedMorph.count * 8);
  for (let i = 0; i < pairedMorph.fromBuffer.length; i++) {
    assert.ok(Number.isFinite(pairedMorph.fromBuffer[i]) && Number.isFinite(pairedMorph.toBuffer[i]));
  }

  const jibKfs = ccr.createBasReliefJibRig({ startSec: 0, endSec: 4, fromY: -0.35, toY: 0.2, fromZ: 2.4, toZ: 3.6 });
  const jibPreflight = ccr.preflightCameraConstraints(jibKfs, { intent: 'stop-at-keyframes' }, { basReliefMaxAngleDeg: 5, fps: 30 });
  assert.equal(jibPreflight.ok, true, `createBasReliefJibRig must pass basReliefMaxAngleDeg=5: ${JSON.stringify(jibPreflight.issues)}`);
  const jibDefaultAt1 = ccr.evaluateCameraRig(1.0, jibKfs);
  const expCubicAtQuarter = 4 * 0.25 * 0.25 * 0.25;
  assert.ok(
    Math.abs(jibDefaultAt1.pos[1] - (-0.35 + (0.2 - -0.35) * expCubicAtQuarter)) < 1e-4,
    `createBasReliefJibRig must apply cubic-in-out easing by default: got y=${jibDefaultAt1.pos[1]}`
  );
  const unsortedKfs = [
    { sec: 2, pos: [1, 0, 3], target: [0, 0, 0] },
    { sec: 0, pos: [0, 0, 3], target: [0, 0, 0] },
    { sec: 0, pos: [0.2, 0, 3], target: [0, 0, 0] },
  ];
  const unsortedCam = ccr.evaluateCameraRig(1.0, unsortedKfs);
  assert.ok(unsortedCam.pos.every((v) => Number.isFinite(v)) && unsortedCam.fwd.every((v) => Number.isFinite(v)));
  const unsortedPre = ccr.preflightCameraConstraints(unsortedKfs, {}, { fps: 30 });
  assert.ok(unsortedPre.issues.some((it) => it.kind === 'speed-spike' && it.detail.includes('sec')));
  const skewKfs = [
    { sec: 0, pos: [1.5, 0.2, 2.5], target: [0, 0, 0] },
    { sec: 2, pos: [-1.5, 0.2, 2.5], target: [0, 0, 0] },
  ];
  const skewPreflight = ccr.preflightCameraConstraints(skewKfs, {}, { basReliefMaxAngleDeg: 5, fps: 30 });
  assert.equal(skewPreflight.ok, false);
  assert.ok(skewPreflight.issues.some((it) => it.kind === 'bas-relief-skew'), `Expected bas-relief-skew preflight issue: ${JSON.stringify(skewPreflight.issues)}`);

  const rigProj = ccr.projectRigPointToScreen(rollCam, wpTest, { width: 1920, height: 1080 });
  const tsProj = tsMod.projectWorldToScreen(wpTest, { pos: rollCam.pos, target: rollCam.target, up: rollCam.up, fov: rollCam.fov, roll: rollCam.roll }, 1920, 1080);
  assert.ok(rigProj.visible && Math.hypot(rigProj.x - tsProj.sx, rigProj.y - tsProj.sy) < 0.05, 'projectRigPointToScreen parity check failed');

  const veilEl = ct.CinemaTransitionDirector({ sec: 2.0, events: [{ t: 2.0, halfDur: 0.6, kind: 'stardust-veil' }] });
  assert.ok(veilEl !== null, 'CinemaTransitionDirector must render stardust-veil');
  assert.ok(typeof csp.CINEMA_SHADER_PRESETS['aerial-citylights'] === 'string' && csp.CINEMA_SHADER_PRESETS['aerial-citylights'].includes(GLSL_HDR_TOKEN), 'Missing aerial-citylights WebGL2 preset');
  console.log('V317_ENGINE_INVARIANTS_OK=1');

  // v3.18 invariants: StardustSculptureCanvas laminar morph & ribbon, PoseSequenceKinematics ballistic continuity & mirror, laminar buildPairedMorphBuffers, ribbon-sweep & ribbon-stream
  const pairedLaminar = pcf.buildPairedMorphBuffers(smallBufA, largerBufB, { pairingMode: 'laminar', strata: 48 });
  const pairedStrata = pcf.buildPairedMorphBuffers(smallBufA, largerBufB, { pairingMode: 'strata', strata: 48 });
  assert.equal(pairedLaminar.count, pairedStrata.count);
  for (let i = 0; i < pairedLaminar.fromBuffer.length; i++) {
    assert.ok(Number.isFinite(pairedLaminar.fromBuffer[i]) && Number.isFinite(pairedLaminar.toBuffer[i]));
  }

  const sdRib = ssc.buildStardustRibbonBuffer((u) => [u * 2 - 1, Math.sin(u * Math.PI) * 0.3, 0], { count: 360, seed: 42 });
  assert.equal(sdRib.length, 360 * 8);
  for (let i = 0; i < sdRib.length; i++) assert.ok(Number.isFinite(sdRib[i]));
  const sdDataA = sdRib.slice(0, 240 * 8);
  const sdDataB = ssc.buildStardustRibbonBuffer((u) => [u * 2 - 1, Math.cos(u * Math.PI) * 0.35, 0.1], { count: 360, seed: 99 });
  const sdPaired = ssc.buildStardustMorphPair(sdDataA, sdDataB, 1.0, [0, 0, 0], 1.0, [0, 0.05, 0]);
  assert.equal(sdPaired.primary.length, 360 * 8);
  assert.equal(sdPaired.target.length, 360 * 8);
  for (let i = 0; i < sdPaired.primary.length; i++) {
    assert.ok(Number.isFinite(sdPaired.primary[i]) && Number.isFinite(sdPaired.target[i]));
  }
  const sdZeroStrand = ssc.buildStardustRibbonBuffer(() => [0, 0, 0], { count: 16, strands: 0 });
  assert.equal(sdZeroStrand.length, 16 * 8);
  for (let i = 0; i < sdZeroStrand.length; i++) assert.ok(Number.isFinite(sdZeroStrand[i]));
  const sdEmptyPair = ssc.buildStardustMorphPair(new Float32Array(0), sdDataA, 1, [0, 0, 0], 1, [0, 0, 0]);
  assert.equal(sdEmptyPair.primary.length, 0);
  assert.equal(sdEmptyPair.target.length, 0);

  // v3.26.0 invariants: buildDualGalaxyRibbonBuffer + WARM_MOLTEN_GOLD_RIBBON_PALETTE + NightRelight + SculptedProjectileCloud
  assert.ok(Array.isArray(ssc.WARM_MOLTEN_GOLD_RIBBON_PALETTE?.highlight) && ssc.WARM_MOLTEN_GOLD_RIBBON_PALETTE.highlight[2] <= 0.45, 'WARM_MOLTEN_GOLD_RIBBON_PALETTE must suppress blue channel against ACES whiteout');
  assert.ok(ssc.NIGHT_CHARACTER_PALETTES && typeof ssc.useNightLookMode === 'function' && typeof ssc.useNightCharacterPalette === 'function', 'StardustSculptureCanvas must export night-relight contexts and hooks');
  const dualRibA = ssc.buildDualGalaxyRibbonBuffer((u) => [-5.4 + u * 10.2, -0.8 + u * u * 2.0, 0], {
    coreCount: 120,
    bodyCount: 160,
    harmonicCount: 80,
    sprayCount: 40,
    seed: 20260309,
  });
  const dualRibB = ssc.buildDualGalaxyRibbonBuffer((u) => [-5.4 + u * 10.2, -0.8 + u * u * 2.0, 0], {
    coreCount: 120,
    bodyCount: 160,
    harmonicCount: 80,
    sprayCount: 40,
    seed: 20260309,
  });
  assert.equal(dualRibA.length, 400 * 8);
  for (let i = 0; i < dualRibA.length; i++) {
    assert.ok(Number.isFinite(dualRibA[i]) && dualRibA[i] === dualRibB[i], 'buildDualGalaxyRibbonBuffer must be deterministic and finite');
  }
  const spc = loadTsModule(path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/SculptedProjectileCloud.ts'));
  const projA = spc.buildSculptedProjectileCloud({ count: 256, baseRadius: 0.22, seed: 20260301 });
  const projB = spc.buildSculptedProjectileCloud({ count: 256, baseRadius: 0.22, seed: 20260301 });
  assert.equal(projA.length, 256 * 8);
  for (let i = 0; i < projA.length; i++) {
    assert.ok(Number.isFinite(projA[i]) && projA[i] === projB[i], 'buildSculptedProjectileCloud must be deterministic and finite');
  }
  const bSpec = { launchSec: 1.0, maxFlightDur: 1.2, origin: [0, 1.0, 0], velocity: [0.8, 0.5, 0], gravity: 4.0, scale: 1.0, spinSign: 1 };
  const bPre = spc.evaluateBallisticProjectile(0.5, bSpec);
  const bMid = spc.evaluateBallisticProjectile(1.4, bSpec);
  const bLate = spc.evaluateBallisticProjectile(2.0, bSpec);
  assert.equal(bPre.visible, false);
  assert.equal(bMid.visible, true);
  assert.ok(bLate.pos[1] < bMid.pos[1], 'Gravity must curve projectile downward');
  assert.ok(bLate.dissolve > bMid.dissolve, 'Projectile should dissolve near end of flight');
  console.log('V326_DISTILLATION_INVARIANTS_OK=1');

  const throwCfg = psk.createThrowActionPreset({
    startSec: 0,
    hoistStartSec: 0.35,
    windupPeakSec: 1.05,
    whipStartSec: 1.25,
    launchSec: 1.56,
    followEndSec: 2.8,
  });
  const throwPre = psk.evaluatePoseSequence(1.559, throwCfg);
  const throwPost = psk.evaluatePoseSequence(1.561, throwCfg);
  const throwLate = psk.evaluatePoseSequence(2.2, throwCfg);
  assert.equal(throwPre.prop.inFlight, false);
  assert.equal(throwPost.prop.inFlight, true);
  const launchJump = Math.hypot(
    throwPost.prop.localPos[0] - throwPre.prop.localPos[0],
    throwPost.prop.localPos[1] - throwPre.prop.localPos[1],
    throwPost.prop.localPos[2] - throwPre.prop.localPos[2]
  );
  assert.ok(launchJump < 0.04, `Ballistic launch discontinuity too large: ${launchJump}`);
  assert.ok(throwLate.prop.localPos[1] < throwPost.prop.localPos[1], 'Gravity must curve launched prop downward');
  assert.ok(Math.abs(throwLate.prop.rot[2] - throwPost.prop.rot[2]) > 0.5, 'Ballistic prop must tumble continuously');
  const throwMirror = psk.evaluatePoseSequence(2.0, psk.createThrowActionPreset({
    startSec: 0,
    hoistStartSec: 0.35,
    windupPeakSec: 1.05,
    whipStartSec: 1.25,
    launchSec: 1.56,
    followEndSec: 2.8,
    mirrorX: true,
  }));
  const throwNorm = psk.evaluatePoseSequence(2.0, throwCfg);
  assert.ok(Math.abs(throwMirror.prop.localPos[0] + throwNorm.prop.localPos[0]) < 1e-4 && Math.abs(throwMirror.prop.localPos[1] - throwNorm.prop.localPos[1]) < 1e-4, 'mirrorX must mirror X while preserving Y');
  const cycState = psk.evaluateCyclicPoseSequence(3.4, [
    { endSec: 2.8, config: throwCfg },
    { endSec: 5.6, config: psk.createThrowActionPreset({ startSec: 2.8, hoistStartSec: 3.15, windupPeakSec: 3.85, whipStartSec: 4.05, launchSec: 4.36, followEndSec: 5.6, mirrorX: true }) },
  ]);
  assert.equal(cycState.prop.inFlight, false);
  assert.ok(cycState.morph >= 0 && cycState.morph <= 1);

  const ribSweepEl = ct.CinemaShot({ sec: 5.3, startSec: 5.0, endSec: 10.0, inType: 'ribbon-sweep', outType: 'ribbon-sweep', inDur: 1.0, outDur: 1.0, children: 'ok' });
  assert.ok(ribSweepEl !== null && String(ribSweepEl.props.style.WebkitMaskImage || '').includes('radial-gradient(ellipse 145% 110%'), 'ribbon-sweep must emit wide feathered elliptical radial mask');
  for (const preCutKind of ['iris-warm', 'ribbon-sweep', 'horizon-split']) {
    const preWarm = ct.CinemaShot({ sec: 4.97, startSec: 5.0, endSec: 9.0, inType: preCutKind, outType: 'none', inDur: 0.85, children: 'ok' });
    assert.ok(preWarm !== null && preWarm.props.style.opacity === 0, `Pre-warm window must keep opacity=0 for ${preCutKind}`);
  }
  const lingeredOut = ct.CinemaShot({ sec: 6.2, startSec: 0, endSec: 5.0, inType: 'none', outType: 'wipe-right', outDur: 0.5, outLingerDur: 1.5, children: 'ok' });
  assert.ok(lingeredOut !== null && lingeredOut.props.style.opacity > 0, 'outLingerDur must extend outgoing shot lifetime');
  const findReactNodesByType = (node, tag) => {
    const found = [];
    const visit = (cur) => {
      if (!cur || typeof cur !== 'object') return;
      if (Array.isArray(cur)) {
        cur.forEach(visit);
        return;
      }
      if (cur.type === tag) found.push(cur);
      if (cur.props && cur.props.children !== undefined) visit(cur.props.children);
    };
    visit(node);
    return found;
  };
  const portraitStreamEl = ct.CinemaTransitionDirector({ sec: 5.0, width: 1080, height: 1920, events: [{ t: 5.0, halfDur: 0.7, kind: 'ribbon-stream' }] });
  const portraitSvgs = findReactNodesByType(portraitStreamEl, 'svg');
  assert.equal(portraitSvgs.length, 1);
  assert.equal(portraitSvgs[0].props.viewBox, '0 0 1080 1920');
  const defaultSvgs = findReactNodesByType(veilEl, 'svg');
  assert.equal(defaultSvgs[0].props.preserveAspectRatio, 'xMidYMid slice');
  const sl1 = ct.CinemaTransitionDirector({ sec: 2.0, events: [{ t: 2.0, halfDur: 0.6, kind: 'searchlight-slash' }] });
  const sl2 = ct.CinemaTransitionDirector({ sec: 6.0, events: [{ t: 6.0, halfDur: 0.6, kind: 'searchlight-slash' }] });
  const lg1 = findReactNodesByType(sl1, 'linearGradient')[0];
  const lg2 = findReactNodesByType(sl2, 'linearGradient')[0];
  assert.ok(lg1 && lg2 && lg1.props.id !== lg2.props.id, 'searchlight-slash gradient IDs must differ across events');
  const ribStreamEl = ct.CinemaTransitionDirector({ sec: 5.0, events: [{ t: 5.0, halfDur: 0.7, kind: 'ribbon-stream' }] });
  assert.ok(ribStreamEl !== null, 'CinemaTransitionDirector must render ribbon-stream');
  console.log('V318_ENGINE_INVARIANTS_OK=1');

  // v3.21 / v3.22 invariants: VideoStardustCanvas sequence resolver (zero IEEE-754 off-by-one across 1800/1440 frames)
  const seqFrame = vsc.resolveVideoStardustSequenceFrame(1.5, { dir: 'frames/throw', frameCount: 48, sourceFps: 24, startSec: 1.0 });
  assert.equal(seqFrame.frameIndex, 12);
  assert.equal(seqFrame.relPath, 'frames/throw/frame_0013.jpg');
  for (let f = 0; f < 1800; f++) {
    const rSec = vsc.resolveVideoStardustSequenceFrame(f / 30, { dir: 'frames/s30', frameCount: 1800, sourceFps: 30 });
    const rCtx = vsc.resolveVideoStardustSequenceFrame(f / 30, { dir: 'frames/s30', frameCount: 1800, sourceFps: 30 }, { frame: f, fps: 30 });
    assert.equal(rSec.frameIndex, f, `Expected 30->30 sec frame ${f} to map cleanly, got ${rSec.frameIndex}`);
    assert.equal(rCtx.frameIndex, f, `Expected 30->30 ctx frame ${f} to map cleanly, got ${rCtx.frameIndex}`);
  }
  for (let f = 0; f < 1440; f++) {
    const exp = Math.floor((f * 5) / 4);
    const rSec = vsc.resolveVideoStardustSequenceFrame(f / 24, { dir: 'frames/s30', frameCount: 1800, sourceFps: 30 });
    const rCtx = vsc.resolveVideoStardustSequenceFrame(f / 24, { dir: 'frames/s30', frameCount: 1800, sourceFps: 30 }, { frame: f, fps: 24 });
    assert.equal(rSec.frameIndex, exp, `Expected 24->30 sec frame ${f} -> ${exp}, got ${rSec.frameIndex}`);
    assert.equal(rCtx.frameIndex, exp, `Expected 24->30 ctx frame ${f} -> ${exp}, got ${rCtx.frameIndex}`);
  }
  console.log('V321_TRUE3D_SCULPTURE_AND_VIDEO_STARDUST_OK=1');

  // v3.19 invariants: ShutterMotionBlur 5-layer equal harmonic weights + css-filter mode, PoseSequenceKinematics C1 continuity + optional velocityLocal, TimelineSync __global/fidelity/Sci/MultiGeoJSON/23.976 FCPXML
  const blur5 = ct.ShutterMotionBlur({ velocityPx: [20, 0], shutterAngleDeg: 180, samples: 5, children: 'frame' });
  const blur5Layers = blur5.props.children;
  assert.equal(blur5Layers.length, 5);
  const effWeights = new Array(5).fill(0);
  for (let idx = 0; idx < 5; idx++) {
    const a = blur5Layers[idx].props.style.opacity;
    assert.ok(Math.abs(a - 1 / (idx + 1)) < 1e-5, `Layer ${idx} harmonic opacity expected ${1 / (idx + 1)}, got ${a}`);
    for (let prev = 0; prev < idx; prev++) effWeights[prev] *= (1 - a);
    effWeights[idx] = a;
  }
  for (let idx = 0; idx < 5; idx++) {
    assert.ok(Math.abs(effWeights[idx] - 0.2) < 1e-4, `Layer ${idx} effective weight expected 0.20, got ${effWeights[idx]}`);
  }
  const blurCss = ct.ShutterMotionBlur({ velocityPx: [20, 0], shutterAngleDeg: 180, samples: 5, mode: 'css-filter', children: 'webgl' });
  assert.ok(!Array.isArray(blurCss.props.children) && String(blurCss.props.children.props.style.filter || '').startsWith('blur('), 'css-filter mode must keep single child wrapper');

  const heavySeq = { phases: [{ fromPose: 0, toPose: 1, startSec: 0, endSec: 1, ease: 'heavy-lift' }] };
  const heavyDt = 1e-5;
  const hLeft = (psk.evaluatePoseSequence(0.5, heavySeq).morph - psk.evaluatePoseSequence(0.5 - heavyDt, heavySeq).morph) / heavyDt;
  const hRight = (psk.evaluatePoseSequence(0.5 + heavyDt, heavySeq).morph - psk.evaluatePoseSequence(0.5, heavySeq).morph) / heavyDt;
  assert.ok(Math.abs(hLeft - hRight) < 1e-3, `heavy-lift C1 discontinuity at t=0.5: ${hLeft} vs ${hRight}`);

  const launchDt = 1e-5;
  const thPre1 = psk.evaluatePoseSequence(throwCfg.ballistic.launchSec - launchDt, throwCfg).prop.localPos;
  const thPre2 = psk.evaluatePoseSequence(throwCfg.ballistic.launchSec, throwCfg).prop.localPos;
  const thPost2 = psk.evaluatePoseSequence(throwCfg.ballistic.launchSec + launchDt, throwCfg).prop.localPos;
  const velDiff = Math.hypot(
    (thPost2[0] - thPre2[0]) / launchDt - (thPre2[0] - thPre1[0]) / launchDt,
    (thPost2[1] - thPre2[1]) / launchDt - (thPre2[1] - thPre1[1]) / launchDt,
    (thPost2[2] - thPre2[2]) / launchDt - (thPre2[2] - thPre1[2]) / launchDt
  );
  assert.ok(velDiff < 0.05, `Throw preset launch 3-axis velocity jump too large: ${velDiff}`);

  const autoVelMid = psk.evaluatePoseSequence(1.5, {
    phases: [
      { fromPose: 0, toPose: 1, startSec: 0, endSec: 1, ease: 'linear', propMode: 'attached', propArc: [[0, 0, 0], [0.2, 0.5, 0], [0.6, 0.8, 0], [1.0, 1.0, 0]] },
      { fromPose: 1, toPose: 2, startSec: 1, endSec: 2, ease: 'linear', propMode: 'ballistic' },
    ],
    ballistic: { launchSec: 1, originLocal: [1, 1, 0], gravityLocal: 0, maxFlightDur: 1 },
  }).prop.localPos;
  assert.ok(Math.abs(autoVelMid[0] - 1.6) < 1e-3 && Math.abs(autoVelMid[1] - 1.3) < 1e-3, `Optional velocityLocal derivative fallback mismatch: ${JSON.stringify(autoVelMid)}`);

  const effGlobal = tsync.resolveEffectiveScenes(
    [{ id: 'a1', startSec: 0, endSec: 4 }, { id: 'a2', startSec: 4, endSec: 8 }],
    { __global: { durationScale: 1.5 } },
    10
  );
  assert.equal(effGlobal.scenes[0].endSec, 6);
  assert.equal(effGlobal.scenes[1].endSec, 12);
  assert.equal(effGlobal.contentDurationSec, 14);
  const reservedScene = [{ id: 'credit', startSec: 0, endSec: 2 }];
  assert.throws(() => tsync.resolveEffectiveScenes(reservedScene, {}, 2), /保留镜头 ID/);
  assert.throws(() => tsync.exportShotSheetCsv(reservedScene, 30, {showCredit:true, creditDurationSec:3}), /保留镜头 ID/);
  assert.throws(() => tsync.exportShotSheetJson(reservedScene, 30, {showCredit:false}), /保留镜头 ID/);
  const fidParse = tsync.parseChoiceShorthand('fidelity=sculptural,act-1.fidelity=photoreal', ['act-1']);
  assert.equal(fidParse.errors.length, 0);
  assert.equal(fidParse.fidelity, 'sculptural');
  assert.equal(fidParse.sceneOverrides['act-1']?.fidelity, 'photoreal');
  const sciSeries = tsync.validateDataSeries(
    [{ year: '2021', value: '1.25e3 km' }, { year: '2022', value: '2.5e3 km' }],
    { valueField: 'value', timeField: 'year', requireMonotonicTime: true }
  );
  assert.ok(sciSeries.ok && sciSeries.points[0].value === 1250 && sciSeries.points[0].unit === 'km');
  const multiGeo = tsync.parseGeoJsonToSandbox({
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: { name: 'Multi' },
      geometry: {
        type: 'GeometryCollection',
        geometries: [
          { type: 'MultiPoint', coordinates: [[110, 25], [111, 26]] },
          { type: 'MultiLineString', coordinates: [[[110, 25], [111, 26]]] },
        ],
      },
    }],
  });
  assert.equal(multiGeo.peaks.length, 2);
  assert.equal(multiGeo.routes.length, 1);

  const antimeridianPolyGeo = tsync.parseGeoJsonToSandbox({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: 'FijiZone', value: 2400 },
        geometry: {
          type: 'Polygon',
          coordinates: [[[178.0, -18.0], [-179.0, -18.0], [-179.0, -16.0], [178.0, -16.0], [178.0, -18.0]]],
        },
      },
      {
        type: 'Feature',
        properties: { name: 'SamoaPeak', value: 4800 },
        geometry: { type: 'Point', coordinates: [-172.0, -14.0] },
      },
    ],
  });
  assert.equal(antimeridianPolyGeo.peaks.length, 2, 'Polygon with label/value must yield centroid peak');
  assert.ok(antimeridianPolyGeo.routes.length >= 4, `Polygon ring must emit closed border routes, got ${antimeridianPolyGeo.routes.length}`);
  assert.ok(
    antimeridianPolyGeo.peaks[1].height > antimeridianPolyGeo.peaks[0].height &&
      antimeridianPolyGeo.peaks[1].height <= 1.2 &&
      antimeridianPolyGeo.peaks[0].height >= 0.2,
    `Large values (2400 vs 4800) must normalize linearly into [0.25, 1.15], got ${JSON.stringify(antimeridianPolyGeo.peaks)}`
  );
  assert.ok(
    antimeridianPolyGeo.peaks[0].x < antimeridianPolyGeo.peaks[1].x,
    `Antimeridian unwrap failed: Fiji (178..-179) should map west of Samoa (-172), got x0=${antimeridianPolyGeo.peaks[0].x}, x1=${antimeridianPolyGeo.peaks[1].x}`
  );
  const ntscNleIn = {
    projectName: 'NtscProj',
    fps: 23.976,
    width: 1920,
    height: 1080,
    totalFrames: 96,
    segments: [
      { id: 'act-1', filePath: 'segments/act-1.mp4', startFrame: 0, endFrame: 47 },
      { id: 'act-2', filePath: 'segments/act-2.mp4', startFrame: 48, endFrame: 95 },
    ],
    audioStems: [{ role: 'dialogue', filePath: 'stems/dialogue.wav', durationFrames: 96 }],
  };
  const ntscFcpxml = tsync.exportFcpxml19(ntscNleIn);
  const ntscEdl = tsync.exportCmx3600Edl(ntscNleIn);
  assert.ok(
    ntscFcpxml.includes('frameDuration="1001/24000s"') &&
    ntscFcpxml.includes('<media-rep kind="original-media"') &&
    ntscFcpxml.includes('audioRole="dialogue"') &&
    !/<asset-clip\b[^>]*\brole=/.test(ntscFcpxml) &&
    !ntscFcpxml.includes('file://..')
  );
  assert.ok(tsync.validateNleTimelineRoundTrip(ntscFcpxml, ntscEdl, { fps: 23.976, totalFrames: 96, segmentCount: 2, stemCount: 1 }).ok);
  console.log('V319_ENGINE_AND_SYNC_REGRESSIONS_OK=1');

  // Chromium WebGL2 compile & link + real Remotion WebGL2 frame-order idempotency
  const extractConstShader = (fileSrc, constName) => {
    const esc = constName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = fileSrc.match(new RegExp(`const\\s+${esc}\\s*=\\s*\`([\\s\\S]*?)\`;`));
    if (!m) throw new Error(`Failed to extract shader constant ${constName}`);
    return m[1];
  };
  const pscPath = path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/ParticleSculptureCanvas.tsx');
  const sscPath = path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/StardustSculptureCanvas.tsx');
  const vscPath = path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/VideoStardustCanvas.tsx');
  const vbcPath = path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/VolumetricBokehCanvas.tsx');
  const scPath = path.join(PLUGIN_ROOT, 'skills/webgl2-shader-cinema/resources/ShaderCanvas.tsx');
  const tcsPath = path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/resources/ThreeCinemaStage.tsx');
  const pscSrc = fs.readFileSync(pscPath, 'utf8');
  const sscSrc = fs.readFileSync(sscPath, 'utf8');
  const vscSrc = fs.readFileSync(vscPath, 'utf8');
  const vbcSrc = fs.readFileSync(vbcPath, 'utf8');
  const scSrc = fs.readFileSync(scPath, 'utf8');
  const tsSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills/webgl2-shader-cinema/resources/TerrainSandboxCanvas.tsx'), 'utf8');
  const tcsSrc = fs.readFileSync(tcsPath, 'utf8');
  const scVert = extractConstShader(scSrc, 'VERT_SRC');
  const sscQuadVert = extractConstShader(sscSrc, 'STARDUST_QUAD_VERT');
  const tcsQuadVert = extractConstShader(tcsSrc, 'THREE_POST_QUAD_VERT');

  const shaderPrograms = [
    { name: 'ParticleSculptureCanvas', vert: extractConstShader(pscSrc, 'VERT_SRC'), frag: extractConstShader(pscSrc, 'FRAG_SRC') },
    { name: 'StardustSculptureCanvas.Points', vert: extractConstShader(sscSrc, 'STARDUST_VERT'), frag: extractConstShader(sscSrc, 'STARDUST_FRAG') },
    { name: 'StardustSculptureCanvas.Blur', vert: sscQuadVert, frag: extractConstShader(sscSrc, 'STARDUST_BLUR_FRAG') },
    { name: 'StardustSculptureCanvas.Composite', vert: sscQuadVert, frag: extractConstShader(sscSrc, 'STARDUST_COMP_FRAG') },
    { name: 'VideoStardustCanvas', vert: extractConstShader(vscSrc, 'VIDEO_STARDUST_VERT'), frag: extractConstShader(vscSrc, 'VIDEO_STARDUST_FRAG') },
    { name: 'VolumetricBokehCanvas', vert: extractConstShader(vbcSrc, 'VOLUMETRIC_BOKEH_VERT'), frag: extractConstShader(vbcSrc, 'VOLUMETRIC_BOKEH_FRAG') },
    { name: 'ShaderCanvas.BloomH', vert: scVert, frag: extractConstShader(scSrc, 'BLOOM_H_FRAG') },
    { name: 'ShaderCanvas.BloomV', vert: scVert, frag: extractConstShader(scSrc, 'BLOOM_V_FRAG') },
    { name: 'ShaderCanvas.Composite', vert: scVert, frag: extractConstShader(scSrc, 'COMPOSITE_FRAG') },
    { name: 'TerrainSandboxCanvas', vert: extractConstShader(tsSrc, 'VERT_SRC'), frag: extractConstShader(tsSrc, 'FRAG_SRC') },
    { name: 'ThreeCinemaStage.Embers', vert: extractConstShader(tcsSrc, 'THREE_EMBER_VERT'), frag: extractConstShader(tcsSrc, 'THREE_EMBER_FRAG') },
    { name: 'ThreeCinemaStage.Flame', vert: extractConstShader(tcsSrc, 'THREE_FLAME_VERT'), frag: extractConstShader(tcsSrc, 'THREE_FLAME_FRAG') },
    { name: 'ThreeCinemaStage.Blur', vert: tcsQuadVert, frag: extractConstShader(tcsSrc, 'THREE_POST_BLUR_FRAG') },
    { name: 'ThreeCinemaStage.Composite', vert: tcsQuadVert, frag: extractConstShader(tcsSrc, 'THREE_POST_COMP_FRAG') },
  ];
  for (const [k, v] of Object.entries(csp)) {
    if (typeof v === 'string' && v.includes(GLSL_HDR_TOKEN)) {
      shaderPrograms.push({ name: `CinemaShaderPresets.${k}`, vert: scVert, frag: v });
    }
  }

  const bundlerEntry = resolvePkgEntry('@remotion/bundler');
  const rendererEntry = resolvePkgEntry('@remotion/renderer');
  const { bundle } = await import(pathToFileURL(bundlerEntry).href);
  const { openBrowser, selectComposition, renderStill } = await import(pathToFileURL(rendererEntry).href);
  const chromeOpts = process.platform === 'win32' ? { gl: 'angle', headless: true } : { headless: true };
  const sysBrowser = resolveSystemBrowser();
  const browserLaunchOpts = {
    chromiumOptions: chromeOpts,
    ...(sysBrowser ? { browserExecutable: sysBrowser.executable, chromeMode: sysBrowser.chromeMode } : {}),
  };
  const browser = await openBrowser('chrome', browserLaunchOpts);

  const orderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc_order_webgl_'));
  let orderBundleUrl = null;
  let isoBrowser = null;
  let browserClosed = false;
  try {
    const page = await browser.newPage({});
    const res = await page.evaluate((progs) => {
      const cvs = document.createElement('canvas');
      cvs.width = 64;
      cvs.height = 64;
      const gl = cvs.getContext('webgl2');
      if (!gl) return { ok: false, error: 'WebGL2 unavailable', items: [] };
      const items = [];
      for (const p of progs) {
        const vs = gl.createShader(gl.VERTEX_SHADER);
        gl.shaderSource(vs, p.vert);
        gl.compileShader(vs);
        if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
          items.push({ name: p.name, ok: false, err: 'VS: ' + gl.getShaderInfoLog(vs) });
          gl.deleteShader(vs);
          continue;
        }
        const fsSh = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(fsSh, p.frag);
        gl.compileShader(fsSh);
        if (!gl.getShaderParameter(fsSh, gl.COMPILE_STATUS)) {
          items.push({ name: p.name, ok: false, err: 'FS: ' + gl.getShaderInfoLog(fsSh) });
          gl.deleteShader(vs);
          gl.deleteShader(fsSh);
          continue;
        }
        const prog = gl.createProgram();
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fsSh);
        gl.linkProgram(prog);
        const linked = gl.getProgramParameter(prog, gl.LINK_STATUS);
        const err = linked ? null : gl.getProgramInfoLog(prog);
        gl.deleteProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fsSh);
        items.push({ name: p.name, ok: linked, err });
      }
      return { ok: items.every((x) => x.ok), items };
    }, shaderPrograms);
    if (!res.ok) throw new Error(`WebGL2 shader failure: ${JSON.stringify(res, null, 2)}`);
    console.log(`WEBGL2_GLSL_PASSED=${res.items.length}/${shaderPrograms.length}`);

    // Real Remotion bundle + order idempotency renders, cross-layer depth, 2.5D stage, intra-page order CLI & portrait cache invalidation
    fs.mkdirSync(path.join(orderDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(orderDir, 'package.json'), JSON.stringify({ name: 'rc-order-fixture', private: true }, null, 2), 'utf8');
    const nmLink = path.join(orderDir, 'node_modules');
    if (!fs.existsSync(nmLink)) {
      fs.symlinkSync(path.join(typeRoot, 'node_modules'), nmLink, process.platform === 'win32' ? 'junction' : 'dir');
    }
    const tsSandboxPath = path.join(PLUGIN_ROOT, 'skills/webgl2-shader-cinema/resources/TerrainSandboxCanvas.tsx');
    const kmkPath = path.join(PLUGIN_ROOT, 'skills/motion-graphics-and-data-viz/resources/KineticMotionKit.tsx');
    const buildMiniOctahedronGlbDataUri = () => {
      const pos = new Float32Array([0, 0.65, 0, 0, -0.65, 0, 0.48, 0, 0, -0.48, 0, 0, 0, 0, 0.48, 0, 0, -0.48]);
      const idx = new Uint16Array([0, 4, 2, 0, 2, 5, 0, 5, 3, 0, 3, 4, 1, 2, 4, 1, 5, 2, 1, 3, 5, 1, 4, 3]);
      const binBuf = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(idx.buffer)]);
      const gltfJson = JSON.stringify({
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
        buffers: [{ byteLength: binBuf.length }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 72, target: 34962 },
          { buffer: 0, byteOffset: 72, byteLength: 48, target: 34963 },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 6, type: 'VEC3', min: [-0.48, -0.65, -0.48], max: [0.48, 0.65, 0.48] },
          { bufferView: 1, componentType: 5123, count: 24, type: 'SCALAR' },
        ],
      });
      let jsonBuf = Buffer.from(gltfJson, 'utf8');
      const pad = (4 - (jsonBuf.length % 4)) % 4;
      if (pad > 0) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(pad, 0x20)]);
      const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
      const glb = Buffer.alloc(totalLen);
      glb.writeUInt32LE(0x46546c67, 0);
      glb.writeUInt32LE(2, 4);
      glb.writeUInt32LE(totalLen, 8);
      glb.writeUInt32LE(jsonBuf.length, 12);
      glb.writeUInt32LE(0x4e4f534a, 16);
      jsonBuf.copy(glb, 20);
      const binOff = 20 + jsonBuf.length;
      glb.writeUInt32LE(binBuf.length, binOff);
      glb.writeUInt32LE(0x004e4942, binOff + 4);
      binBuf.copy(glb, binOff + 8);
      return `data:model/gltf-binary;base64,${glb.toString('base64')}`;
    };
    const miniGlbDataUri = buildMiniOctahedronGlbDataUri();
    fs.writeFileSync(
      path.join(orderDir, 'src', 'Root.tsx'),
      [
        "import React, { useMemo } from 'react';",
        "import { AbsoluteFill, Composition, useCurrentFrame } from 'remotion';",
        `import { ShaderCanvas } from ${JSON.stringify(scPath.replace(/\\/g, '/'))};`,
        `import { ParticleSculptureCanvas } from ${JSON.stringify(pscPath.replace(/\\/g, '/'))};`,
        `import { StardustSculptureCanvas } from ${JSON.stringify(sscPath.replace(/\\/g, '/'))};`,
        `import { VideoStardustCanvas } from ${JSON.stringify(vscPath.replace(/\\/g, '/'))};`,
        `import { VolumetricBokehCanvas } from ${JSON.stringify(vbcPath.replace(/\\/g, '/'))};`,
        `import { TerrainSandboxCanvas } from ${JSON.stringify(tsSandboxPath.replace(/\\/g, '/'))};`,
        `import { ParallaxStage25D } from ${JSON.stringify(kmkPath.replace(/\\/g, '/'))};`,
        ...(hasThreeRuntime ? [`import { ThreeCinemaStage } from ${JSON.stringify(tcsPath.replace(/\\/g, '/'))};`] : []),
        'let dirtyModuleWarmFlag = false;',
        `const ORDER_FRAG = ${JSON.stringify(GLSL_HDR_TOKEN)} + \`\nprecision highp float;\nin vec2 v_uv;\nuniform float u_flash;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(clamp(u_flash, 0.0, 1.0), 0.0, 0.0, 1.0); }\`;`,
        'const OrderShader: React.FC = () => {',
        '  const frame = useCurrentFrame();',
        '  return <ShaderCanvas fragmentShader={ORDER_FRAG} uniforms={frame === 0 ? { u_flash: 1.0 } : {}} bloom={0} chromaticAberration={0} toneMap="none" />;',
        '};',
        `const TONEMAP_BEHAVIOR_FRAG = ${JSON.stringify(GLSL_HDR_TOKEN + '\nprecision highp float;\nin vec2 v_uv;\nuniform int u_skipFilmGrade;\nout vec4 fragColor;\nvec3 acesTest(vec3 x) { return (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14); }\nvoid main() {\n  vec3 col = vec3(0.80, 0.20, 0.0);\n  if (u_skipFilmGrade == 0) { col = acesTest(col); }\n  fragColor = vec4(col, 1.0);\n}')};`,
        'const ShaderToneMapComp: React.FC = () => {',
        '  const frame = useCurrentFrame();',
        '  const mode: "none" | "aces" | "soft-rolloff" = frame === 0 ? "none" : frame === 1 ? "aces" : "soft-rolloff";',
        '  const ca = frame === 3 ? 0 : 0.002;',
        '  return <ShaderCanvas fragmentShader={TONEMAP_BEHAVIOR_FRAG} bloom={0} chromaticAberration={ca} toneMap={mode} />;',
        '};',
        'const OrderParticle: React.FC = () => {',
        '  const frame = useCurrentFrame();',
        '  const pts = useMemo(() => new Float32Array([',
        '    0, 0, 0, 48, 1, 1, 0.5, 0.1,',
        '    0.02, 0.02, 0, 48, 1, 1, 0.5, 0.1,',
        '    -0.02, -0.02, 0, 48, 1, 1, 0.5, 0.1,',
        '    0.02, -0.02, 0, 48, 1, 1, 0.5, 0.1,',
        '  ]), []);',
        '  return (',
        '    <AbsoluteFill style={{ backgroundColor: "#000000" }}>',
        '      <ParticleSculptureCanvas data={pts} count={frame === 0 ? 4 : 0} camera={{ pos: [0, 0, 3], target: [0, 0, 0], fov: 1.5, roll: 0, defocus: 0 }} palette={{ primary: [1, 1, 1], secondary: [1, 1, 1], accent: [1, 1, 1], rim: [1, 1, 1] }} />',
        '    </AbsoluteFill>',
        '  );',
        '};',
        'const OrderStardust: React.FC = () => {',
        '  const frame = useCurrentFrame();',
        '  const pts = useMemo(() => new Float32Array([',
        '    0.0, 0.0, 0.0, 3.2, 0.98, 0.95, 0.25, 0.0,',
        '    0.03, 0.02, 0.01, 3.2, 0.96, 0.92, 0.45, 0.0,',
        '    -0.03, -0.02, 0.01, 3.2, 0.96, 0.92, 0.65, 0.0,',
        '    0.02, -0.03, 0.01, 3.2, 0.94, 0.90, 0.85, 0.0,',
        '  ]), []);',
        '  const empty = useMemo(() => new Float32Array(0), []);',
        '  return (',
        '    <AbsoluteFill style={{ backgroundColor: "#000000" }}>',
        '      <StardustSculptureCanvas data={frame === 0 ? pts : empty} solidCore={1} bokehField="none" camera={{ pos: [0, 0, 2.6], target: [0, 0, 0], fov: 1.5 }} pointScale={2.6} />',
        '    </AbsoluteFill>',
        '  );',
        '};',
        'const OrderBokeh: React.FC = () => {',
        '  const frame = useCurrentFrame();',
        '  return (',
        '    <AbsoluteFill style={{ backgroundColor: "#000000" }}>',
        '      <VolumetricBokehCanvas mode="museum" count={1600} intensity={frame === 0 ? 1.4 : 0} pointScale={3.0} />',
        '    </AbsoluteFill>',
        '  );',
        '};',
        'const DirtyStatefulComp: React.FC = () => {',
        '  const frame = useCurrentFrame();',
        '  if (frame === 7) dirtyModuleWarmFlag = true;',
        '  const polluted = frame === 8 && dirtyModuleWarmFlag;',
        '  return (',
        '    <AbsoluteFill style={{ background: polluted ? "repeating-linear-gradient(45deg, #FF1E1E 0px, #FF1E1E 12px, #FFE600 12px, #FFE600 24px)" : "repeating-linear-gradient(45deg, #091B3A 0px, #091B3A 12px, #1D4B8F 12px, #1D4B8F 24px)" }}>',
        '      <div style={{ color: "#FFFFFF", fontSize: 18, padding: 12 }}>f={frame}:{polluted ? "DIRTY" : "CLEAN"}</div>',
        '    </AbsoluteFill>',
        '  );',
        '};',
        'const CrossLayerDepthComp: React.FC = () => {',
        '  const frame = useCurrentFrame();',
        '  const pts = useMemo(() => new Float32Array([',
        '    -0.45, 0.35, 1.4, 48, 1, 1, 0.25, 0.1,',
        '     0.45, 0.35, -1.4, 48, 1, 1, 0.75, 0.1,',
        '  ]), []);',
        '  const terrainDepth = frame === 0 ? { peaks: [{ x: 0.32, z: -0.14, height: 1.85, radiusX: 0.55, radiusZ: 0.55, crag: 0 }], undulation: 0 } : undefined;',
        '  return (',
        '    <AbsoluteFill style={{ backgroundColor: "#000000" }}>',
        '      <ParticleSculptureCanvas data={pts} count={2} windStrength={0} pointScale={3.5} terrainDepth={terrainDepth} camera={{ pos: [0, 1.2, 3.0], target: [0, 0.4, 0], fov: 1.5, roll: 0, defocus: 0 }} palette={{ primary: [1, 1, 1], secondary: [1, 1, 1], accent: [1, 1, 1], rim: [1, 1, 1] }} />',
        '    </AbsoluteFill>',
        '  );',
        '};',
        'const MorphComp: React.FC = () => {',
        '  const a = useMemo(() => new Float32Array([-0.2, 0, 0, 32, 1, 1, 0.2, 0.1, 0.2, 0.1, 0, 32, 2, 1, 0.8, 0.1]), []);',
        '  const b = useMemo(() => new Float32Array([0.1, 0.2, 0, 32, 1, 1, 0.2, 0.1, -0.1, -0.2, 0, 32, 2, 1, 0.8, 0.1]), []);',
        '  return (',
        '    <AbsoluteFill style={{ backgroundColor: "#000000" }}>',
        '      <ParticleSculptureCanvas data={a} morphTargetData={b} morphProgress={0.5} windStrength={0} pointScale={3.0} camera={{ pos: [0, 0, 2.5], target: [0, 0, 0], fov: 1.5, roll: 0, defocus: 0 }} />',
        '    </AbsoluteFill>',
        '  );',
        '};',
        'const TerrainLightComp: React.FC = () => (',
        '  <AbsoluteFill>',
        '    <TerrainSandboxCanvas peaks={[{ x: 0, z: 0, height: 0.7 }]} pointLight={{ pos: [0, 0.85, 0.3], color: [1, 0.55, 0.15], intensity: 2.0, radius: 1.6 }} camera={{ pos: [0, 1.5, 2.8], target: [0, 0.3, 0], fov: 1.5, roll: 0, defocus: 0, focusDistance: 2.8, aperture: 0.35 }} />',
        '  </AbsoluteFill>',
        ');',
        'const SVG_LAYER_URI = "data:image/svg+xml," + encodeURIComponent("<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'160\' height=\'120\'><defs><linearGradient id=\'g\' x1=\'0\' y1=\'0\' x2=\'1\' y2=\'1\'><stop offset=\'0\' stop-color=\'#2563EB\'/><stop offset=\'1\' stop-color=\'#F59E0B\'/></linearGradient></defs><rect width=\'160\' height=\'120\' fill=\'url(#g)\'/><circle cx=\'80\' cy=\'60\' r=\'28\' fill=\'#FFF7ED\'/></svg>");',
        'const Stage25DComp: React.FC = () => (',
        '  <ParallaxStage25D panX={0.08} dolly={1.08} layers={[{ depth: 0.4, src: SVG_LAYER_URI, opacity: 0.9 }, { depth: -0.35, content: <div style={{ width: "100%", height: "100%", background: "radial-gradient(circle at 50% 50%, rgba(255,210,120,0.65), transparent 65%)" }} /> }]} />',
        ');',
        'const AspectSwitchComp: React.FC<{ portrait?: boolean }> = ({ portrait }) => (',
        '  <AbsoluteFill style={{ background: portrait ? "repeating-linear-gradient(135deg, #1E1B4B 0px, #1E1B4B 14px, #BE123C 14px, #BE123C 28px)" : "repeating-linear-gradient(135deg, #064E3B 0px, #064E3B 14px, #0284C7 14px, #0284C7 28px)" }}>',
        '    <div style={{ color: "#FFFFFF", fontSize: 18, padding: 14 }}>{portrait ? "PORTRAIT" : "LANDSCAPE"}</div>',
        '  </AbsoluteFill>',
        ');',
        `const CLEAN_ORDER_FRAG = ${JSON.stringify(GLSL_HDR_TOKEN)} + \`\nprecision highp float;\nin vec2 v_uv;\nuniform float u_flash;\nout vec4 fragColor;\nfloat h2(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}\nvoid main(){float n=h2(floor(v_uv*160.0));fragColor=vec4(0.15+0.35*v_uv.x+0.3*clamp(u_flash,0.0,1.0),0.12+0.4*v_uv.y,0.2+0.4*n,1.0);}\`;`,
        'const CleanShaderOrderComp: React.FC = () => {',
        '  const frame = useCurrentFrame();',
        '  return <ShaderCanvas fragmentShader={CLEAN_ORDER_FRAG} uniforms={frame === 0 ? { u_flash: 1.0 } : {}} bloom={0} chromaticAberration={0} toneMap="none" />;',
        '};',
        'const StardustRollTest: React.FC<{ rollDeg?: number }> = ({ rollDeg = 0 }) => {',
        '  const pts = useMemo(() => {',
        '    const buf = new Float32Array(16 * 8);',
        '    for (let i = 0; i < 16; i++) {',
        '      const y = 0.08 + (i / 15) * 0.68;',
        '      const o = i * 8;',
        '      buf[o] = 0; buf[o + 1] = y; buf[o + 2] = 0; buf[o + 3] = 7.0;',
        '      buf[o + 4] = 1.0; buf[o + 5] = 0.98; buf[o + 6] = i / 16; buf[o + 7] = 0.0;',
        '    }',
        '    return buf;',
        '  }, []);',
        '  return (',
        '    <AbsoluteFill style={{ backgroundColor: "#000000" }}>',
        '      <StardustSculptureCanvas data={pts} solidCore={1} bokehField="none" pointScale={5.0} exposure={1.8} camera={{ pos: [3, 0, 0], target: [0, 0, 0], fov: 1.5, roll: (rollDeg * Math.PI) / 180 }} />',
        '    </AbsoluteFill>',
        '  );',
        '};',
        'const StardustMorphRotTest: React.FC<{ rz?: number }> = ({ rz = 0 }) => {',
        '  const [a, b] = useMemo(() => {',
        '    const bA = new Float32Array(16 * 8);',
        '    const bB = new Float32Array(16 * 8);',
        '    for (let i = 0; i < 16; i++) {',
        '      const x = 0.08 + (i / 15) * 0.62;',
        '      const o = i * 8;',
        '      bA[o] = x; bA[o + 1] = 0; bA[o + 2] = 0; bA[o + 3] = 7.0;',
        '      bA[o + 4] = 1.0; bA[o + 5] = 0.98; bA[o + 6] = i / 16; bA[o + 7] = 0.0;',
        '      bB[o] = x * 1.1; bB[o + 1] = 0; bB[o + 2] = 0; bB[o + 3] = 7.0;',
        '      bB[o + 4] = 1.0; bB[o + 5] = 0.98; bB[o + 6] = i / 16; bB[o + 7] = 0.0;',
        '    }',
        '    return [bA, bB];',
        '  }, []);',
        '  return (',
        '    <AbsoluteFill style={{ backgroundColor: "#000000" }}>',
        '      <StardustSculptureCanvas data={a} morphData={b} morphProgress={0.5} morphSwirl={0} worldRotation={[0, 0, rz]} morphTargetRotation={[0, 0, rz]} solidCore={1} bokehField="none" pointScale={5.0} exposure={1.8} camera={{ pos: [0, 0, 2.4], target: [0, 0, 0], fov: 1.5 }} />',
        '    </AbsoluteFill>',
        '  );',
        '};',
        'const VideoStardustComp: React.FC = () => {',
        '  const frame = useCurrentFrame();',
        '  return (',
        '    <AbsoluteFill style={{ backgroundColor: "#000000" }}>',
        '      <VideoStardustCanvas sourceKind="image" src={SVG_LAYER_URI} opacity={frame === 0 ? 1 : 0} bgKeyLow={0.05} bgKeyHigh={0.16} stardustIntensity={0.9} groundShadow={0.6} />',
        '    </AbsoluteFill>',
        '  );',
        '};',
        'const VideoStardustMissingSeqComp: React.FC = () => (',
        '  <AbsoluteFill style={{ backgroundColor: "#000000" }}>',
        '    <VideoStardustCanvas sourceKind="sequence" sequence={{ dir: "/__missing_seq_dir__", frameCount: 3, sourceFps: 30 }} />',
        '  </AbsoluteFill>',
        ');',
        'const VideoStardustMissingVidComp: React.FC = () => (',
        '  <AbsoluteFill style={{ backgroundColor: "#000000" }}>',
        '    <VideoStardustCanvas sourceKind="video" src="/__missing_video_asset__.mp4" />',
        '  </AbsoluteFill>',
        ');',
        ...(hasThreeRuntime
          ? [
              `const MINI_GLB_URI = ${JSON.stringify(miniGlbDataUri)};`,
              "const ThreeStageComp: React.FC<{ post?: 'stardust-relief' | 'eastern-ink' }> = ({ post = 'stardust-relief' }) => (",
              '  <AbsoluteFill style={{ backgroundColor: "#000000" }}>',
              '    <ThreeCinemaStage',
              '      proceduralSet="rocky-cave"',
              '      models={[{ id: "monument", src: MINI_GLB_URI, position: [-0.35, -0.92, -0.15], normalizeHeight: 1.25, materialPreset: "aged-bronze" }]}',
              '      campfire={{ enabled: true, position: [0.18, -0.88, 0.48], intensity: 4.2, castShadow: true }}',
              '      embers={{ enabled: true, mode: "campfire-embers", count: 160, origin: [0.18, -0.84, 0.48], pointScale: 1.4 }}',
              '      camera={{ pos: [0, 0.05, 2.75], target: [0, -0.25, 0], fov: 1.52 }}',
              '      postProcess={post}',
              '      exposure={1.25}',
              '    />',
              '  </AbsoluteFill>',
              ');',
            ]
          : []),
        'export const RemotionRoot: React.FC = () => (',
        '  <>',
        '    <Composition id="OrderShader" component={OrderShader} durationInFrames={2} fps={30} width={160} height={120} />',
        '    <Composition id="CleanShaderOrderComp" component={CleanShaderOrderComp} durationInFrames={2} fps={30} width={160} height={120} />',
        '    <Composition id="OrderParticle" component={OrderParticle} durationInFrames={2} fps={30} width={160} height={120} />',
        '    <Composition id="OrderStardust" component={OrderStardust} durationInFrames={2} fps={30} width={160} height={120} />',
        '    <Composition id="OrderBokeh" component={OrderBokeh} durationInFrames={2} fps={30} width={160} height={120} />',
        '    <Composition id="DirtyStatefulComp" component={DirtyStatefulComp} durationInFrames={12} fps={30} width={160} height={120} />',
        '    <Composition id="CrossLayerDepthComp" component={CrossLayerDepthComp} durationInFrames={2} fps={30} width={200} height={140} />',
        '    <Composition id="MorphComp" component={MorphComp} durationInFrames={2} fps={30} width={160} height={120} />',
        '    <Composition id="TerrainLightComp" component={TerrainLightComp} durationInFrames={2} fps={30} width={160} height={120} />',
        '    <Composition id="ShaderToneMapComp" component={ShaderToneMapComp} durationInFrames={4} fps={30} width={64} height={64} />',
        '    <Composition id="Stage25DComp" component={Stage25DComp} durationInFrames={2} fps={30} width={160} height={120} />',
        '    <Composition id="AspectSwitchComp" component={AspectSwitchComp} durationInFrames={12} fps={30} width={256} height={144} defaultProps={{ portrait: false }} calculateMetadata={({ props }: { props: { portrait?: boolean } }) => ({ width: props?.portrait ? 144 : 256, height: props?.portrait ? 256 : 144, fps: 30, durationInFrames: 12 })} />',
        '    <Composition id="StardustRollTest" component={StardustRollTest} durationInFrames={2} fps={30} width={160} height={120} defaultProps={{ rollDeg: 0 }} />',
        '    <Composition id="StardustMorphRotTest" component={StardustMorphRotTest} durationInFrames={2} fps={30} width={160} height={120} defaultProps={{ rz: 0 }} />',
        '    <Composition id="VideoStardustComp" component={VideoStardustComp} durationInFrames={2} fps={30} width={160} height={120} />',
        '    <Composition id="VideoStardustMissingSeqComp" component={VideoStardustMissingSeqComp} durationInFrames={2} fps={30} width={160} height={120} />',
        '    <Composition id="VideoStardustMissingVidComp" component={VideoStardustMissingVidComp} durationInFrames={2} fps={30} width={160} height={120} />',
        ...(hasThreeRuntime ? ['    <Composition id="ThreeStageComp" component={ThreeStageComp} durationInFrames={2} fps={30} width={240} height={135} defaultProps={{ post: "stardust-relief" }} />'] : []),
        '  </>',
        ');',
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(orderDir, 'src', 'index.ts'),
      "import { registerRoot } from 'remotion';\nimport { RemotionRoot } from './Root';\nregisterRoot(RemotionRoot);\n",
      'utf8'
    );

    orderBundleUrl = await bundle({
      entryPoint: path.join(orderDir, 'src', 'index.ts'),
      rootDir: orderDir,
      enableCaching: false,
      webpackOverride: (cfg) => ({
        ...cfg,
        resolve: {
          ...cfg.resolve,
          modules: [path.join(typeRoot, 'node_modules'), ...(cfg.resolve?.modules || ['node_modules'])],
        },
      }),
    });

    const shComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'OrderShader', puppeteerInstance: browser });
    const ptComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'OrderParticle', puppeteerInstance: browser });
    const sdComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'OrderStardust', puppeteerInstance: browser });
    const bkComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'OrderBokeh', puppeteerInstance: browser });

    const sh0 = path.join(orderDir, 'sh0.png');
    const sh1Seq = path.join(orderDir, 'sh1_seq.png');
    const sh1Iso = path.join(orderDir, 'sh1_iso.png');
    const pt0 = path.join(orderDir, 'pt0.png');
    const pt1Seq = path.join(orderDir, 'pt1_seq.png');
    const pt1Iso = path.join(orderDir, 'pt1_iso.png');
    const sd0 = path.join(orderDir, 'sd0.png');
    const sd1Seq = path.join(orderDir, 'sd1_seq.png');
    const sd1Iso = path.join(orderDir, 'sd1_iso.png');
    const bk0 = path.join(orderDir, 'bk0.png');
    const bk1Seq = path.join(orderDir, 'bk1_seq.png');
    const bk1Iso = path.join(orderDir, 'bk1_iso.png');

    await renderStill({ composition: shComp, serveUrl: orderBundleUrl, frame: 0, output: sh0, chromiumOptions: chromeOpts, puppeteerInstance: browser });
    await renderStill({ composition: shComp, serveUrl: orderBundleUrl, frame: 1, output: sh1Seq, chromiumOptions: chromeOpts, puppeteerInstance: browser });
    await renderStill({ composition: ptComp, serveUrl: orderBundleUrl, frame: 0, output: pt0, chromiumOptions: chromeOpts, puppeteerInstance: browser });
    await renderStill({ composition: ptComp, serveUrl: orderBundleUrl, frame: 1, output: pt1Seq, chromiumOptions: chromeOpts, puppeteerInstance: browser });
    await renderStill({ composition: sdComp, serveUrl: orderBundleUrl, frame: 0, output: sd0, chromiumOptions: chromeOpts, puppeteerInstance: browser });
    await renderStill({ composition: sdComp, serveUrl: orderBundleUrl, frame: 1, output: sd1Seq, chromiumOptions: chromeOpts, puppeteerInstance: browser });
    await renderStill({ composition: bkComp, serveUrl: orderBundleUrl, frame: 0, output: bk0, chromiumOptions: chromeOpts, puppeteerInstance: browser });
    await renderStill({ composition: bkComp, serveUrl: orderBundleUrl, frame: 1, output: bk1Seq, chromiumOptions: chromeOpts, puppeteerInstance: browser });

    isoBrowser = await openBrowser('chrome', browserLaunchOpts);
    await renderStill({ composition: shComp, serveUrl: orderBundleUrl, frame: 1, output: sh1Iso, chromiumOptions: chromeOpts, puppeteerInstance: isoBrowser });
    await renderStill({ composition: ptComp, serveUrl: orderBundleUrl, frame: 1, output: pt1Iso, chromiumOptions: chromeOpts, puppeteerInstance: isoBrowser });
    await renderStill({ composition: sdComp, serveUrl: orderBundleUrl, frame: 1, output: sd1Iso, chromiumOptions: chromeOpts, puppeteerInstance: isoBrowser });
    await renderStill({ composition: bkComp, serveUrl: orderBundleUrl, frame: 1, output: bk1Iso, chromiumOptions: chromeOpts, puppeteerInstance: isoBrowser });

    const centerPx = (img) => {
      const o = ((Math.floor(img.h / 2) * img.w) + Math.floor(img.w / 2)) * 3;
      return [img.rgb[o], img.rgb[o + 1], img.rgb[o + 2]];
    };
    const imgSh0 = decodePngRgba(sh0);
    const imgSh1Seq = decodePngRgba(sh1Seq);
    const imgSh1Iso = decodePngRgba(sh1Iso);
    const imgPt0 = decodePngRgba(pt0);
    const imgPt1Seq = decodePngRgba(pt1Seq);
    const imgPt1Iso = decodePngRgba(pt1Iso);
    const imgSd0 = decodePngRgba(sd0);
    const imgSd1Seq = decodePngRgba(sd1Seq);
    const imgSd1Iso = decodePngRgba(sd1Iso);
    const imgBk0 = decodePngRgba(bk0);
    const imgBk1Seq = decodePngRgba(bk1Seq);
    const imgBk1Iso = decodePngRgba(bk1Iso);

    const [s0r, s0g, s0b] = centerPx(imgSh0);
    const [s1r, s1g, s1b] = centerPx(imgSh1Seq);
    const [p0r] = centerPx(imgPt0);
    const [p1r, p1g, p1b] = centerPx(imgPt1Seq);
    const [d1r, d1g, d1b] = centerPx(imgSd1Seq);
    let sd0Max = 0;
    for (let i = 0; i < imgSd0.rgb.length; i++) if (imgSd0.rgb[i] > sd0Max) sd0Max = imgSd0.rgb[i];
    let bk0Max = 0;
    let bk1Max = 0;
    for (let i = 0; i < imgBk0.rgb.length; i++) if (imgBk0.rgb[i] > bk0Max) bk0Max = imgBk0.rgb[i];
    for (let i = 0; i < imgBk1Seq.rgb.length; i++) if (imgBk1Seq.rgb[i] > bk1Max) bk1Max = imgBk1Seq.rgb[i];
    assert.ok(s0r >= 200 && s0g <= 10 && s0b <= 10, `OrderShader frame 0 expected red, got [${s0r},${s0g},${s0b}]`);
    assert.ok(s1r === 0 && s1g === 0 && s1b === 0, `OrderShader frame 1 omitted u_flash must clear to black, got [${s1r},${s1g},${s1b}]`);
    assert.ok(imgSh1Seq.rgb.equals(imgSh1Iso.rgb), 'OrderShader sequential vs isolated frame 1 pixel mismatch');
    assert.ok(p0r >= 40, `OrderParticle frame 0 center expected bright particle, got R=${p0r}`);
    assert.ok(p1r === 0 && p1g === 0 && p1b === 0, `OrderParticle frame 1 count=0 must clear to black, got [${p1r},${p1g},${p1b}]`);
    assert.ok(imgPt1Seq.rgb.equals(imgPt1Iso.rgb), 'OrderParticle sequential vs isolated frame 1 pixel mismatch');
    assert.ok(sd0Max >= 35, `OrderStardust frame 0 expected bright stardust, got max=${sd0Max}`);
    assert.ok(d1r === 0 && d1g === 0 && d1b === 0, `OrderStardust frame 1 particleCount=0 must clear to black, got [${d1r},${d1g},${d1b}]`);
    assert.ok(imgSd1Seq.rgb.equals(imgSd1Iso.rgb), 'OrderStardust sequential vs isolated frame 1 pixel mismatch');
    assert.ok(bk0Max >= 35, `OrderBokeh frame 0 expected bright volumetric bokeh stars, got max=${bk0Max}`);
    assert.equal(bk1Max, 0, `OrderBokeh frame 1 intensity=0 must clear cleanly to black, got max=${bk1Max}`);
    assert.ok(imgBk1Seq.rgb.equals(imgBk1Iso.rgb), 'OrderBokeh sequential vs isolated frame 1 pixel mismatch');
    console.log('WEBGL2_ORDER_IDEMPOTENCY_OK=1');

    const tmComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'ShaderToneMapComp', puppeteerInstance: browser });
    const tmPngPaths = [0, 1, 2, 3].map((f) => path.join(orderDir, `shader_tm_${f}.png`));
    for (let f = 0; f < 4; f++) {
      await renderStill({
        composition: tmComp,
        serveUrl: orderBundleUrl,
        frame: f,
        output: tmPngPaths[f],
        chromiumOptions: chromeOpts,
        puppeteerInstance: browser,
      });
    }
    const [r0, g0] = centerPx(decodePngRgba(tmPngPaths[0]));
    const [r1, g1] = centerPx(decodePngRgba(tmPngPaths[1]));
    const [r2, g2] = centerPx(decodePngRgba(tmPngPaths[2]));
    const [r3, g3] = centerPx(decodePngRgba(tmPngPaths[3]));
    assert.ok(g0 >= 70 && g0 <= 82 && r0 >= 186 && r0 <= 198, `toneMap='none' expected ~[192,76], got [${r0},${g0}]`);
    assert.ok(Math.abs(g1 - g0) <= 2 && Math.abs(r1 - r0) <= 2, `toneMap='aces' must ACES-grade once matching 'none': [${r1},${g1}] vs [${r0},${g0}]`);
    assert.ok(g2 >= 45 && g2 <= 57 && g2 <= g0 - 15, `toneMap='soft-rolloff' (usePost=true) must skip internal ACES (~51): [${r2},${g2}] vs [${r0},${g0}]`);
    assert.ok(Math.abs(g3 - g0) <= 2 && Math.abs(r3 - r0) <= 2, `toneMap='soft-rolloff' single-pass fallback (usePost=false) must keep internal ACES: [${r3},${g3}] vs [${r0},${g0}]`);
    console.log(`SHADER_TONEMAP_BEHAVIOR_OK=1 (none=[${r0},${g0}], aces=[${r1},${g1}], soft=[${r2},${g2}], singlePass=[${r3},${g3}])`);

    // (e2) Cross-layer terrainDepth occlusion, GPU morph, Terrain pointLight & ParallaxStage25D in real Chromium
    const patchMaxRgb = (img, sx, sy, rad = 10) => {
      let mx = 0;
      const x0 = Math.max(0, Math.round(sx) - rad);
      const x1 = Math.min(img.w - 1, Math.round(sx) + rad);
      const y0 = Math.max(0, Math.round(sy) - rad);
      const y1 = Math.min(img.h - 1, Math.round(sy) + rad);
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          const o = (yy * img.w + xx) * 3;
          mx = Math.max(mx, img.rgb[o], img.rgb[o + 1], img.rgb[o + 2]);
        }
      }
      return mx;
    };
    const depthComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'CrossLayerDepthComp', puppeteerInstance: browser });
    const morphComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'MorphComp', puppeteerInstance: browser });
    const tlightComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'TerrainLightComp', puppeteerInstance: browser });
    const stageComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'Stage25DComp', puppeteerInstance: browser });

    const depthOccOut = path.join(orderDir, 'depth_occ.png');
    const depthClearOut = path.join(orderDir, 'depth_clear.png');
    const morphOut = path.join(orderDir, 'morph_out.png');
    const tlightOut = path.join(orderDir, 'tlight_out.png');
    const stageOut = path.join(orderDir, 'stage25d_out.png');
    const clLogs = [];
    const onClLog = (l) => {
      if (l?.type === 'error' || /Shader Error|Link Error|CONTEXT_LOST/i.test(String(l?.text || ''))) clLogs.push(String(l?.text || ''));
    };
    await renderStill({ composition: depthComp, serveUrl: orderBundleUrl, frame: 0, output: depthOccOut, chromiumOptions: chromeOpts, puppeteerInstance: browser, onBrowserLog: onClLog });
    await renderStill({ composition: depthComp, serveUrl: orderBundleUrl, frame: 1, output: depthClearOut, chromiumOptions: chromeOpts, puppeteerInstance: browser, onBrowserLog: onClLog });
    await renderStill({ composition: morphComp, serveUrl: orderBundleUrl, frame: 0, output: morphOut, chromiumOptions: chromeOpts, puppeteerInstance: browser, onBrowserLog: onClLog });
    await renderStill({ composition: tlightComp, serveUrl: orderBundleUrl, frame: 0, output: tlightOut, chromiumOptions: chromeOpts, puppeteerInstance: browser, onBrowserLog: onClLog });
    await renderStill({ composition: stageComp, serveUrl: orderBundleUrl, frame: 0, output: stageOut, chromiumOptions: chromeOpts, puppeteerInstance: browser, onBrowserLog: onClLog });
    assert.equal(clLogs.length, 0, `Chromium browser/WebGL error in v3.16 compositions: ${clLogs.join(' | ')}`);

    const depthCam = { pos: [0, 1.2, 3.0], target: [0, 0.4, 0], fov: 1.5, roll: 0 };
    const pFront = tsMod.projectWorldToScreen([-0.45, 0.35, 1.4], depthCam, 200, 140);
    const pBack = tsMod.projectWorldToScreen([0.45, 0.35, -1.4], depthCam, 200, 140);
    const imgDepthOcc = decodePngRgba(depthOccOut);
    const imgDepthClear = decodePngRgba(depthClearOut);
    const frontOccMax = patchMaxRgb(imgDepthOcc, pFront.sx, pFront.sy, 12);
    const backOccMax = patchMaxRgb(imgDepthOcc, pBack.sx, pBack.sy, 12);
    const backClearMax = patchMaxRgb(imgDepthClear, pBack.sx, pBack.sy, 12);
    assert.ok(frontOccMax >= 50, `Front particle should remain bright with terrainDepth enabled (got ${frontOccMax})`);
    assert.ok(backOccMax <= 10, `Back particle behind terrain ridge must be occluded (got ${backOccMax})`);
    assert.ok(backClearMax >= 50, `Back particle without terrainDepth should render brightly (got ${backClearMax})`);
    const imgMorph = decodePngRgba(morphOut);
    assert.ok(patchMaxRgb(imgMorph, 80, 60, 40) >= 35, 'GPU morphTargetData frame should render non-black particles');
    const imgTLight = decodePngRgba(tlightOut);
    assert.ok(patchMaxRgb(imgTLight, 80, 75, 45) >= 25, 'TerrainSandboxCanvas with pointLight + focusDistance should render cleanly');
    console.log('CROSS_LAYER_DEPTH_OCCLUSION_OK=1');

    const imgStage25D = decodePngRgba(stageOut);
    assert.ok(patchMaxRgb(imgStage25D, 80, 60, 30) >= 60, 'ParallaxStage25D SVG + JSX layer should render non-black');
    console.log('PARALLAX_25D_AND_MOTION_BLUR_OK=1');

    const vscComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'VideoStardustComp', puppeteerInstance: browser });
    const vsc0Out = path.join(orderDir, 'vsc_0.png');
    const vsc1Out = path.join(orderDir, 'vsc_1.png');
    await renderStill({ composition: vscComp, serveUrl: orderBundleUrl, frame: 0, output: vsc0Out, chromiumOptions: chromeOpts, puppeteerInstance: browser, onBrowserLog: onClLog });
    await renderStill({ composition: vscComp, serveUrl: orderBundleUrl, frame: 1, output: vsc1Out, chromiumOptions: chromeOpts, puppeteerInstance: browser, onBrowserLog: onClLog });
    const imgVsc0 = decodePngRgba(vsc0Out);
    const imgVsc1 = decodePngRgba(vsc1Out);
    assert.ok(patchMaxRgb(imgVsc0, 80, 60, 35) >= 80, 'VideoStardustCanvas frame 0 must render bright bronze-gold stardust figure');
    assert.ok(patchMaxRgb(imgVsc1, 80, 60, 60) === 0, 'VideoStardustCanvas frame 1 opacity=0 must clear cleanly to black');
    const missSeqComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'VideoStardustMissingSeqComp', puppeteerInstance: browser });
    const missVidComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'VideoStardustMissingVidComp', puppeteerInstance: browser });
    const missSeqOut = path.join(orderDir, 'vsc_missing_seq.png');
    const missVidOut = path.join(orderDir, 'vsc_missing_vid.png');
    await assert.rejects(
      () => renderStill({ composition: missSeqComp, serveUrl: orderBundleUrl, frame: 0, output: missSeqOut, chromiumOptions: chromeOpts, puppeteerInstance: browser }),
      'Missing sequence frame must trigger cancelRender instead of emitting a black frame'
    );
    await assert.rejects(
      () => renderStill({ composition: missVidComp, serveUrl: orderBundleUrl, frame: 0, output: missVidOut, chromiumOptions: chromeOpts, puppeteerInstance: browser }),
      'Missing video asset must trigger cancelRender instead of timing out into a black frame'
    );
    assert.ok(!fs.existsSync(missSeqOut) && !fs.existsSync(missVidOut), 'Missing-media renders must not produce silent black PNG outputs');
    console.log('VIDEO_STARDUST_RENDER_OK=1');

    const countChangedPixels = (a, b, tol = 20) => {
      assert.equal(a.rgb.length, b.rgb.length);
      let diff = 0;
      for (let i = 0; i < a.rgb.length; i += 3) {
        if (Math.max(Math.abs(a.rgb[i] - b.rgb[i]), Math.abs(a.rgb[i + 1] - b.rgb[i + 1]), Math.abs(a.rgb[i + 2] - b.rgb[i + 2])) > tol) {
          diff++;
        }
      }
      return diff;
    };
    const sdRollComp0 = await selectComposition({ serveUrl: orderBundleUrl, id: 'StardustRollTest', inputProps: { rollDeg: 0 }, puppeteerInstance: browser });
    const sdRollComp45 = await selectComposition({ serveUrl: orderBundleUrl, id: 'StardustRollTest', inputProps: { rollDeg: 45 }, puppeteerInstance: browser });
    const sdRoll0Out = path.join(orderDir, 'sd_roll0.png');
    const sdRoll45Out = path.join(orderDir, 'sd_roll45.png');
    await renderStill({ composition: sdRollComp0, serveUrl: orderBundleUrl, frame: 0, output: sdRoll0Out, chromiumOptions: chromeOpts, puppeteerInstance: browser });
    await renderStill({ composition: sdRollComp45, serveUrl: orderBundleUrl, frame: 0, output: sdRoll45Out, chromiumOptions: chromeOpts, puppeteerInstance: browser });
    const rollDiffPx = countChangedPixels(decodePngRgba(sdRoll0Out), decodePngRgba(sdRoll45Out));
    assert.ok(rollDiffPx > 50, `Expected Stardust sideways roll 45deg to rotate pixels (>50), got ${rollDiffPx}`);

    const sdRotComp0 = await selectComposition({ serveUrl: orderBundleUrl, id: 'StardustMorphRotTest', inputProps: { rz: 0 }, puppeteerInstance: browser });
    const sdRotComp90 = await selectComposition({ serveUrl: orderBundleUrl, id: 'StardustMorphRotTest', inputProps: { rz: Math.PI / 2 }, puppeteerInstance: browser });
    const sdRot0Out = path.join(orderDir, 'sd_mrot0.png');
    const sdRot90Out = path.join(orderDir, 'sd_mrot90.png');
    await renderStill({ composition: sdRotComp0, serveUrl: orderBundleUrl, frame: 0, output: sdRot0Out, chromiumOptions: chromeOpts, puppeteerInstance: browser });
    await renderStill({ composition: sdRotComp90, serveUrl: orderBundleUrl, frame: 0, output: sdRot90Out, chromiumOptions: chromeOpts, puppeteerInstance: browser });
    const mrotDiffPx = countChangedPixels(decodePngRgba(sdRot0Out), decodePngRgba(sdRot90Out));
    assert.ok(mrotDiffPx > 50, `Expected Stardust worldRotation during morph to change pixels (>50), got ${mrotDiffPx}`);
    console.log(`STARDUST_ROLL_AND_MORPH_ROT_OK=1 (rollDiffPx=${rollDiffPx}, morphRotDiffPx=${mrotDiffPx})`);

    if (hasThreeRuntime) {
      const threeLogs = [];
      const onThreeLog = (l) => {
        if (l?.type === 'error' || /Shader Error|Link Error|CONTEXT_LOST|ThreeCinemaStage/i.test(String(l?.text || ''))) {
          threeLogs.push(String(l?.text || ''));
        }
      };
      const threeReliefComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'ThreeStageComp', inputProps: { post: 'stardust-relief' }, puppeteerInstance: browser });
      const threeInkComp = await selectComposition({ serveUrl: orderBundleUrl, id: 'ThreeStageComp', inputProps: { post: 'eastern-ink' }, puppeteerInstance: browser });
      const threeRelief0Out = path.join(orderDir, 'three_relief_0.png');
      const threeRelief1SeqOut = path.join(orderDir, 'three_relief_1_seq.png');
      const threeRelief1IsoOut = path.join(orderDir, 'three_relief_1_iso.png');
      const threeInk0Out = path.join(orderDir, 'three_ink_0.png');
      await renderStill({ composition: threeReliefComp, serveUrl: orderBundleUrl, frame: 0, output: threeRelief0Out, chromiumOptions: chromeOpts, puppeteerInstance: browser, onBrowserLog: onThreeLog });
      await renderStill({ composition: threeReliefComp, serveUrl: orderBundleUrl, frame: 1, output: threeRelief1SeqOut, chromiumOptions: chromeOpts, puppeteerInstance: browser, onBrowserLog: onThreeLog });
      await renderStill({ composition: threeReliefComp, serveUrl: orderBundleUrl, frame: 1, output: threeRelief1IsoOut, chromiumOptions: chromeOpts, puppeteerInstance: isoBrowser, onBrowserLog: onThreeLog });
      await renderStill({ composition: threeInkComp, serveUrl: orderBundleUrl, frame: 0, output: threeInk0Out, chromiumOptions: chromeOpts, puppeteerInstance: browser, onBrowserLog: onThreeLog });
      assert.equal(threeLogs.length, 0, `ThreeCinemaStage WebGL/GLTF errors: ${threeLogs.join(' | ')}`);
      const imgTr0 = decodePngRgba(threeRelief0Out);
      const imgTr1Seq = decodePngRgba(threeRelief1SeqOut);
      const imgTr1Iso = decodePngRgba(threeRelief1IsoOut);
      const imgTi0 = decodePngRgba(threeInk0Out);
      assert.ok(patchMaxRgb(imgTr0, 120, 80, 60) >= 85, 'ThreeCinemaStage stardust-relief frame 0 must render bright bronze/campfire scene');
      assert.ok(imgTr1Seq.rgb.equals(imgTr1Iso.rgb), 'ThreeCinemaStage sequential vs isolated frame 1 must be pixel-identical');
      let paperPx = 0;
      let inkPx = 0;
      for (let i = 0; i < imgTi0.rgb.length; i += 3) {
        const lum = 0.299 * imgTi0.rgb[i] + 0.587 * imgTi0.rgb[i + 1] + 0.114 * imgTi0.rgb[i + 2];
        if (lum >= 180) paperPx++;
        else if (lum <= 75) inkPx++;
      }
      const postDiffPx = countChangedPixels(imgTr0, imgTi0, 30);
      assert.ok(paperPx > 400 && inkPx > 20 && postDiffPx > 1500, `ThreeCinemaStage eastern-ink expected paper+ink wash (paper=${paperPx}, ink=${inkPx}, diff=${postDiffPx})`);
      console.log(`THREE_CINEMA_STAGE_RENDER_OK=1 (paperPx=${paperPx}, inkPx=${inkPx}, styleDiffPx=${postDiffPx})`);
    }

    // Close verify-plugin Chromium instances before running qa-stills-template.mjs subprocesses
    if (isoBrowser) {
      await isoBrowser.close({ silent: true });
      isoBrowser = null;
    }
    await browser.close({ silent: true });
    browserClosed = true;

    // M11: exercise the actual failure report, including an empty and an invalid props file.
    const propsDir = path.join(orderDir, 'Client Demo', 'private-project');
    fs.mkdirSync(propsDir, { recursive: true });
    for (const [kind, contents, message] of [
      ['missing', null, '文件不存在'], ['empty', '', '文件为空'], ['invalid', '{', '文件 JSON 解析失败'],
    ]) {
      const propsFile = path.join(propsDir, kind + ' props.json');
      if (contents !== null) fs.writeFileSync(propsFile, contents);
      const out = path.join(orderDir, 'qa_props_' + kind);
      const failure = spawnSync(process.execPath, [
        path.join(SCRIPT_DIR, 'qa-stills-template.mjs'), '--project', typeRoot, '--props', propsFile, '--out-dir', out,
        '--grid-out', '../Client Demo/private-project/thumb.png',
      ], { encoding: 'utf8' });
      assert.equal(failure.status, 1);
      const report = JSON.parse(fs.readFileSync(path.join(out, 'qa_stills_report.json'), 'utf8'));
      assert.equal(report.pass, false);
      assert.ok(report.error.includes(message) && report.error.includes(path.basename(propsFile)));
      assert.doesNotMatch(report.error, /Client Demo|private-project/);
      assert.equal(report.gridOutput.requestedPath, 'thumb.png');
      assert.equal(report.gridOutput.outputPath, 'thumb.png');
    }
    console.log('STILLS_PROPS_PATH_REDACTION_OK=1');

    // (e3) CLI qa-stills-template.mjs: single-page --check-order catches dirty module/useRef leak & clean comp passes
    const dirtyOutDir = path.join(orderDir, 'qa_dirty');
    const dirtyRes = spawnSync(
      process.execPath,
      [path.join(SCRIPT_DIR, 'qa-stills-template.mjs'), '--project', orderDir, '--comp', 'DirtyStatefulComp', '--check-order', '7,8', '--out-dir', dirtyOutDir],
      { encoding: 'utf8' }
    );
    assert.notEqual(dirtyRes.status, 0, 'qa-stills-template.mjs --check-order MUST fail on intra-page module state pollution');
    const dirtyCombined = `${dirtyRes.stderr || ''}\n${dirtyRes.stdout || ''}`;
    assert.ok(dirtyCombined.includes('maxChannelDiff') || dirtyCombined.includes('Order check'), `Expected Order check diff detail, got: ${dirtyCombined}`);

    const cleanOutDir = path.join(orderDir, 'qa_clean');
    const cleanRes = spawnSync(
      process.execPath,
      [path.join(SCRIPT_DIR, 'qa-stills-template.mjs'), '--project', orderDir, '--comp', 'CleanShaderOrderComp', '--check-order', '0,1', '--stamp-hud', '--out-dir', cleanOutDir],
      { encoding: 'utf8' }
    );
    assert.equal(cleanRes.status, 0, `Clean single-page --check-order failed: ${cleanRes.stderr || cleanRes.stdout}`);
    const cleanReport = JSON.parse(fs.readFileSync(path.join(cleanOutDir, 'qa_stills_report.json'), 'utf8'));
    assert.equal(cleanReport.orderChecks?.[0]?.pass, true);
    console.log('INTRA_PAGE_POLLUTION_CAUGHT=1');

    // (e4) CLI qa-stills-template.mjs: landscape->portrait switch auto-invalidates cache under --only-range
    const cacheOutDir = path.join(orderDir, 'qa_cache');
    const landRes = spawnSync(
      process.execPath,
      [path.join(SCRIPT_DIR, 'qa-stills-template.mjs'), '--project', orderDir, '--comp', 'AspectSwitchComp', '--props', '{"portrait":false}', '--out-dir', cacheOutDir],
      { encoding: 'utf8' }
    );
    assert.equal(landRes.status, 0, `Landscape stills render failed: ${landRes.stderr || landRes.stdout}`);
    const landImg = decodePngRgba(path.join(cacheOutDir, '01_opening_shot.png'));
    assert.ok(landImg.w === 256 && landImg.h === 144);

    const portRes = spawnSync(
      process.execPath,
      [path.join(SCRIPT_DIR, 'qa-stills-template.mjs'), '--project', orderDir, '--comp', 'AspectSwitchComp', '--only-range', '0-99', '--props', '{"portrait":true}', '--out-dir', cacheOutDir],
      { encoding: 'utf8' }
    );
    assert.equal(portRes.status, 0, `Portrait stills invalidation failed: ${portRes.stderr || portRes.stdout}`);
    assert.ok((portRes.stdout || '').includes('dimension-changed'), `Expected dimension-changed log, got: ${portRes.stdout}`);
    const portImg = decodePngRgba(path.join(cacheOutDir, '01_opening_shot.png'));
    assert.ok(portImg.w === 144 && portImg.h === 256);
    const cacheRep = JSON.parse(fs.readFileSync(path.join(cacheOutDir, 'qa_stills_report.json'), 'utf8'));
    const cacheReason = String(cacheRep.targets?.[0]?.reason || '');
    assert.ok(cacheRep.width === 144 && cacheRep.height === 256 && cacheReason.startsWith('dimension-changed(256x144->144x256)'), `Unexpected cache report: ${JSON.stringify(cacheRep)}`);
    console.log('PORTRAIT_CACHE_INVALIDATION_OK=1');

    // (f) Real bundled ffmpeg silent MP4 & low-sample-peak/high-true-peak trap MP4 blocked by Gate 4
    const ffmpegBin = findBundledBin(typeRoot, 'ffmpeg');
    if (ffmpegBin) {
      const silentMp4 = path.join(orderDir, 'silent_test.mp4');
      const genRes = spawnSync(
        ffmpegBin,
        [
          '-y', '-hide_banner', '-v', 'error',
          '-loop', '1', '-framerate', '30', '-t', '1', '-i', sh0,
          '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
          '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
          silentMp4,
        ],
        { encoding: 'utf8' }
      );
      if (genRes.status === 0 && fs.existsSync(silentMp4)) {
        const g4Deny = spawnSync(
          process.execPath,
          // 只审计样片所在的临时工程。typeRoot 只提供依赖，不应决定样片的交付状态。
          [path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), 'gate4', silentMp4, '--project', orderDir],
          { encoding: 'utf8' }
        );
        assert.notEqual(g4Deny.status, 0, 'Gate 4 must reject digital-silent MP4');
        assert.ok((g4Deny.stdout || '').includes('GATE4_DELIVERY_PASS=0'));

        const g4Allow = spawnSync(
          process.execPath,
          [path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), 'gate4', silentMp4, '--project', orderDir, '--allow-silent'],
          { encoding: 'utf8' }
        );
        assert.equal(g4Allow.status, 0, `Gate 4 --allow-silent failed: ${g4Allow.stderr || ''}`);
        assert.ok((g4Allow.stdout || '').includes('GATE4_DELIVERY_PASS=1'));
        const dirtyFixture = path.join(orderDir, 'gate4-dirty');
        fs.mkdirSync(path.join(dirtyFixture, 'scratch'), { recursive:true });
        const dirty = spawnSync(process.execPath,
          [path.join(SCRIPT_DIR,'qa-gate-runner.mjs'), 'gate4', silentMp4, '--project', dirtyFixture, '--allow-silent'],
          { encoding:'utf8' });
        assert.equal(dirty.status, 1, 'Gate 4 must still reject the selected project with scratch/');
        assert.match(dirty.stdout, /GATE4_DELIVERY_PASS=0/);
        assert.match(dirty.stderr, /Dirty scratch/);
        console.log('GATE4_PROJECT_ISOLATION_OK=1');
        console.log('GATE4_SILENT_MP4_BLOCKED=1');
      } else {
        throw new Error(`Bundled ffmpeg failed generating synthetic silent MP4: ${genRes.stderr || genRes.stdout}`);
      }

      // Synthetic inter-sample true-peak trap WAV: alternating [+0.84, +0.84, -0.84, -0.84] (~ -1.51 dBFS sample peak, > +1.5 dBTP true peak)
      const sr = 48000;
      const nSmp = sr;
      const dataBytes = nSmp * 4;
      const wavBuf = Buffer.alloc(44 + dataBytes);
      wavBuf.write('RIFF', 0);
      wavBuf.writeUInt32LE(36 + dataBytes, 4);
      wavBuf.write('WAVE', 8);
      wavBuf.write('fmt ', 12);
      wavBuf.writeUInt32LE(16, 16);
      wavBuf.writeUInt16LE(1, 20);
      wavBuf.writeUInt16LE(2, 22);
      wavBuf.writeUInt32LE(sr, 24);
      wavBuf.writeUInt32LE(sr * 4, 28);
      wavBuf.writeUInt16LE(4, 32);
      wavBuf.writeUInt16LE(16, 34);
      wavBuf.write('data', 36);
      wavBuf.writeUInt32LE(dataBytes, 40);
      const amp = 27525; // 27525 / 32768 = 0.8400 (-1.514 dBFS)
      for (let i = 0; i < nSmp; i++) {
        const s = (i % 4) < 2 ? amp : -amp;
        wavBuf.writeInt16LE(s, 44 + i * 4);
        wavBuf.writeInt16LE(s, 44 + i * 4 + 2);
      }
      const tpWav = path.join(orderDir, 'tp_trap.wav');
      const tpMp4 = path.join(orderDir, 'tp_trap.mp4');
      const tpRep = path.join(orderDir, 'tp_report.json');
      fs.writeFileSync(tpWav, wavBuf);
      const tpMux = spawnSync(
        ffmpegBin,
        [
          '-y', '-hide_banner', '-v', 'error',
          '-loop', '1', '-framerate', '30', '-t', '1', '-i', sh0,
          '-i', tpWav,
          '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '256k',
          tpMp4,
        ],
        { encoding: 'utf8' }
      );
      if (tpMux.status !== 0 || !fs.existsSync(tpMp4)) {
        throw new Error(`Bundled ffmpeg failed generating true-peak trap MP4: ${tpMux.stderr || tpMux.stdout}`);
      }
      const tpGate = spawnSync(
        process.execPath,
        [path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), 'gate4', tpMp4, '--project', orderDir, '--report', tpRep],
        { encoding: 'utf8' }
      );
      assert.notEqual(tpGate.status, 0, 'Gate 4 must reject low-sample-peak / high-true-peak trap MP4');
      assert.ok((tpGate.stdout || '').includes('GATE4_DELIVERY_PASS=0'));
      const tpJson = JSON.parse(fs.readFileSync(tpRep, 'utf8'));
      assert.equal(tpJson.pass, false);
      assert.equal(tpJson.audio?.analyzer, 'loudnorm');
      assert.ok(Number(tpJson.audio?.truePeakDbtp) > -0.1, `Expected truePeakDbtp > -0.1, got ${tpJson.audio?.truePeakDbtp}`);
      console.log(`GATE4_TRUE_PEAK_TRAP_BLOCKED=1 (truePeakDbtp=${tpJson.audio.truePeakDbtp})`);
    } else if (requireFull) {
      throw new Error('ffmpeg unavailable for GATE4_SILENT_MP4_BLOCKED check');
    }

    // (g) End-to-end 8s@60fps portrait scaffold CLI chain: init -> choice -> rollback -> feedback -> manifest -> preview -> deliverables -> export-nle
    const cliProj = path.join(orderDir, 'cli_8s_60fps');
    execFileSync(
      process.execPath,
      [path.join(SCRIPT_DIR, 'init-project.mjs'), cliProj, '--aspect', '9:16', '--fps', '60', '--duration', '8', '--engines', '3d', '--fonts', 'core', '--force'],
      { stdio: 'pipe' }
    );
    const runner = path.join(cliProj, 'scripts', 'qa-gate-runner.mjs');
    const unknownSubRes = spawnSync(process.execPath, [runner, 'gate-4', '--project', cliProj], { encoding: 'utf8' });
    assert.equal(unknownSubRes.status, 1, `qa-gate-runner unknown subcommand must exit 1 (got ${unknownSubRes.status})`);
    const badAspectRes = spawnSync(
      process.execPath,
      [path.join(SCRIPT_DIR, 'init-project.mjs'), path.join(orderDir, 'bad_aspect'), '--aspect', 'constructor'],
      { encoding: 'utf8' }
    );
    assert.notEqual(badAspectRes.status, 0, 'init-project must reject inherited Object.prototype key as --aspect');
    execFileSync(process.execPath, [runner, 'choice', 'apply', 'B+C', '--note', 'pick BC', '--project', cliProj], { stdio: 'pipe' });
    execFileSync(process.execPath, [runner, 'choice', 'apply', 'act-2=D,credit=off,sub=132', '--note', 'tune act2', '--project', cliProj], { stdio: 'pipe' });
    execFileSync(process.execPath, [runner, 'choice', 'rollback', '--scene', 'act-2', '--project', cliProj], { stdio: 'pipe' });
    const choicesState = JSON.parse(fs.readFileSync(path.join(cliProj, 'project_choices.json'), 'utf8'));
    assert.equal(choicesState.current?.sceneVariants?.['act-1'], 'B');
    assert.equal(choicesState.current?.sceneVariants?.['act-2'], 'C');
    assert.equal(choicesState.current?.showCredit, false);
    assert.equal(choicesState.current?.subtitleBottomPx, 132);

    execFileSync(process.execPath, [runner, 'feedback', '--at', '00:05', '--note', '字幕提高一点', '--project', cliProj], { stdio: 'pipe' });
    const mfPath = path.join(cliProj, 'out', 'render_manifest.json');
    execFileSync(process.execPath, [runner, 'manifest', 'MainComposition-Vertical', '--project', cliProj, '--out', mfPath], { stdio: 'pipe' });
    const mfData = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
    assert.equal(mfData.width, 1080);
    assert.equal(mfData.height, 1920);
    assert.equal(mfData.fps, 60);
    assert.equal(mfData.showCredit, false);
    assert.equal(mfData.durationInFrames, 480);
    assert.equal(mfData.lastFrame, 479);

    const prevDry = execFileSync(process.execPath, [runner, 'preview', 'MainComposition-Vertical', '--scene', 'act-4', '--project', cliProj, '--dry-run'], { encoding: 'utf8' });
    const act4 = mfData.scenes[mfData.scenes.length - 1];
    const expAct4Start = Math.max(0, Math.round(Math.max(0, act4.startSec - 0.9) * 60));
    assert.ok(prevDry.includes(`frames ${expAct4Start}-479/479 @ 60fps`), `Unexpected preview range: ${prevDry}`);

    const delivDir = path.join(cliProj, 'out', 'deliv');
    execFileSync(process.execPath, [runner, 'deliverables', '--comp', 'MainComposition-Vertical', '--project', cliProj, '--out-dir', delivDir], { stdio: 'pipe' });
    const ssJson = JSON.parse(fs.readFileSync(path.join(delivDir, 'shot_sheet.json'), 'utf8'));
    assert.equal(ssJson.totalDurationSec, 8);
    assert.equal(ssJson.totalFrames, 480);
    assert.ok(fs.existsSync(path.join(delivDir, 'subtitles.srt')));
    assert.ok(fs.existsSync(path.join(delivDir, 'subtitles.primary.srt')));

    const nleOutDir = path.join(cliProj, 'out', 'nle');
    execFileSync(process.execPath, [runner, 'export-nle', 'MainComposition-Vertical', '--project', cliProj, '--out-dir', nleOutDir], { stdio: 'pipe' });
    const nleCheck = tsync.validateNleTimelineRoundTrip(
      fs.readFileSync(path.join(nleOutDir, 'timeline.fcpxml'), 'utf8'),
      fs.readFileSync(path.join(nleOutDir, 'timeline.edl'), 'utf8'),
      { fps: 60, totalFrames: 480, segmentCount: mfData.scenes.length }
    );
    assert.ok(nleCheck.ok, `CLI NLE roundtrip failed: ${nleCheck.errors.join('; ')}`);
    console.log('MANIFEST_CHOICES_FEEDBACK_OK=1');

    // (h) v3.16.1 choice sync across default render + Chromium selectComposition without inputProps, feedback isolation, strict validation, multi-scene rollback, and credit/scaled-cut alignment
    const junctionLinks = [path.join(orderDir, 'node_modules')];
    const linkNodeModules = (targetProj) => {
      const nm = path.join(targetProj, 'node_modules');
      if (!fs.existsSync(nm)) {
        fs.symlinkSync(path.join(typeRoot, 'node_modules'), nm, process.platform === 'win32' ? 'junction' : 'dir');
        junctionLinks.push(nm);
      }
    };

    try {
      // Repro 1: Saved choice sync into npm run render AND bare selectComposition (8s@30fps + 3.5s credit -> 345 frames)
      const repro1Dir = path.join(orderDir, 'repro1_sync');
      execFileSync(
        process.execPath,
        [path.join(SCRIPT_DIR, 'init-project.mjs'), repro1Dir, '--aspect', '16:9', '--fps', '30', '--duration', '8', '--engines', 'minimal', '--fonts', 'core', '--force'],
        { stdio: 'pipe' }
      );
      const r1Pkg = JSON.parse(fs.readFileSync(path.join(repro1Dir, 'package.json'), 'utf8'));
      assert.ok(r1Pkg.scripts.render.includes('qa-gate-runner.mjs render MainComposition'));
      assert.ok(r1Pkg.scripts['qa:gate4'].includes('--from-manifest MainComposition'));
      const r1Runner = path.join(repro1Dir, 'scripts', 'qa-gate-runner.mjs');
      execFileSync(
        process.execPath,
        [r1Runner, 'choice', 'apply', 'variant=E,act-2=C,credit=on,fontPreset=brush-monument,fidelity=sculptural,creditText="出品：测试组"', '--project', repro1Dir],
        { stdio: 'pipe' }
      );
      const r1ChoicesTs = fs.readFileSync(path.join(repro1Dir, 'src', 'data', 'projectChoices.ts'), 'utf8');
      assert.ok(r1ChoicesTs.includes('brush-monument') && r1ChoicesTs.includes('sculptural'));
      const renderDryOut = execFileSync(
        process.execPath,
        [r1Runner, 'render', 'MainComposition', '--dry-run', '--project', repro1Dir],
        { encoding: 'utf8' }
      );
      assert.ok(renderDryOut.includes('(345 frames)'), `Expected 345 frames in render --dry-run, got: ${renderDryOut}`);
      assert.ok(renderDryOut.includes('"variant":"E"') && renderDryOut.includes('"showCredit":true') && renderDryOut.includes('"fontPreset":"brush-monument"') && renderDryOut.includes('"fidelity":"sculptural"') && renderDryOut.includes('"creditText":"出品：测试组"'));

      linkNodeModules(repro1Dir);
      let r1ServeUrl = null;
      let r1Browser = null;
      try {
        r1ServeUrl = await bundle({
          entryPoint: path.join(repro1Dir, 'src', 'index.ts'),
          rootDir: repro1Dir,
          enableCaching: false,
        });
        r1Browser = await openBrowser('chrome', browserLaunchOpts);
        const bareComp = await selectComposition({ serveUrl: r1ServeUrl, id: 'MainComposition', puppeteerInstance: r1Browser });
        assert.equal(bareComp.durationInFrames, 345);
        assert.equal(bareComp.props?.variant, 'E');
        assert.equal(bareComp.props?.sceneVariants?.['act-2'], 'C');
        assert.equal(bareComp.props?.showCredit, true);
        assert.equal(bareComp.props?.fontPreset, 'brush-monument');
        assert.equal(bareComp.props?.fidelity, 'sculptural');
        assert.equal(bareComp.props?.creditText, '出品：测试组');
      } finally {
        if (r1Browser) await r1Browser.close({ silent: true });
        if (r1ServeUrl && !/^https?:\/\//i.test(r1ServeUrl)) {
          const resR1 = path.resolve(r1ServeUrl);
          if (resR1.startsWith(path.resolve(os.tmpdir())) && fs.existsSync(resR1)) fs.rmSync(resR1, { recursive: true, force: true });
        }
      }
      console.log('DEFAULT_RENDER_SYNC_OK=1');

      // Repro 2: Feedback with candidate props must NEVER overwrite saved project choices
      const repro2Dir = path.join(orderDir, 'repro2_fb_iso');
      execFileSync(
        process.execPath,
        [path.join(SCRIPT_DIR, 'init-project.mjs'), repro2Dir, '--aspect', '16:9', '--fps', '30', '--duration', '8', '--engines', 'minimal', '--fonts', 'core', '--force'],
        { stdio: 'pipe' }
      );
      const r2Runner = path.join(repro2Dir, 'scripts', 'qa-gate-runner.mjs');
      execFileSync(
        process.execPath,
        [r2Runner, 'feedback', '--at', '00:08', '--comp', 'MainComposition-Vertical', '--props', '{"variant":"B"}',
          '--show-credit', 'true', '--note', '只针对候选B写批注', '--project', repro2Dir],
        { stdio: 'pipe' }
      );
      const r2MfPath = path.join(repro2Dir, 'out', 'mf.json');
      execFileSync(process.execPath, [r2Runner, 'manifest', 'MainComposition', '--project', repro2Dir, '--out', r2MfPath], { stdio: 'pipe' });
      const r2Mf = JSON.parse(fs.readFileSync(r2MfPath, 'utf8'));
      assert.equal(r2Mf.effectiveProps?.variant, 'A');
      assert.equal(r2Mf.choiceRevision, 0);
      assert.equal(r2Mf.hasProjectChoices, false);
      const r2ChoicePath = path.join(repro2Dir, 'project_choices.json');
      const r2State = JSON.parse(fs.readFileSync(r2ChoicePath, 'utf8'));
      assert.equal(r2State.feedbackLog?.[0]?.note, '只针对候选B写批注');
      assert.equal(r2State.feedbackLog[0].sceneId, 'credit');
      execFileSync(process.execPath, [r2Runner, 'choice', 'apply', 'act-1=C', '--project', repro2Dir], { stdio: 'pipe' });
      const r2Approved = fs.readFileSync(r2ChoicePath, 'utf8');
      const r2Replay = execFileSync(process.execPath, [r2Runner, 'feedback', '--replay', '1', '--dry-run', '--project', repro2Dir], { encoding: 'utf8' });
      const replayArgs = r2Replay.split(/\r?\n/).find((line) => line.startsWith('PREVIEW_DRY_RUN_ARGS='));
      assert.ok(replayArgs?.includes(' MainComposition-Vertical '));
      const propsRaw = replayArgs.slice(replayArgs.indexOf('--props=') + '--props='.length).replace(/ --(?:gl|browser-executable|chrome-mode)=.*$/, '');
      const replayProps = JSON.parse(propsRaw);
      assert.deepEqual(replayProps, r2State.feedbackLog[0].previewProps);
      assert.equal(replayProps.variant, 'B');
      assert.equal(replayProps.showCredit, true);
      assert.equal(replayProps.sceneVariants?.['act-1'], undefined);
      assert.equal(fs.readFileSync(r2ChoicePath, 'utf8'), r2Approved);
      console.log('CANDIDATE_FEEDBACK_ISOLATION_OK=1');

      // Repro 3: Strict choice validation rejects unknown keys & bad enums without bumping revision
      const revBeforeBad = JSON.parse(fs.readFileSync(path.join(repro1Dir, 'project_choices.json'), 'utf8')).revision;
      for (const badSpec of ['unknownKey=1', '{"badKey":true}', 'act-99=B', 'fidelity=invalid']) {
        const badRes = spawnSync(process.execPath, [r1Runner, 'choice', 'apply', badSpec, '--project', repro1Dir], { encoding: 'utf8' });
        assert.notEqual(badRes.status, 0, `Expected invalid choice '${badSpec}' to fail`);
      }
      const revAfterBad = JSON.parse(fs.readFileSync(path.join(repro1Dir, 'project_choices.json'), 'utf8')).revision;
      assert.equal(revAfterBad, revBeforeBad);
      console.log('STRICT_CHOICE_VALIDATION_OK=1');

      // Repro 4: Multi-step cross-scene modifications + targeted scene rollback
      const repro4Dir = path.join(orderDir, 'repro4_rb');
      execFileSync(
        process.execPath,
        [path.join(SCRIPT_DIR, 'init-project.mjs'), repro4Dir, '--aspect', '16:9', '--fps', '30', '--duration', '8', '--engines', 'minimal', '--fonts', 'core', '--force'],
        { stdio: 'pipe' }
      );
      const r4Runner = path.join(repro4Dir, 'scripts', 'qa-gate-runner.mjs');
      execFileSync(process.execPath, [r4Runner, 'choice', 'apply', 'B+C', '--project', repro4Dir], { stdio: 'pipe' });
      execFileSync(process.execPath, [r4Runner, 'choice', 'apply', 'act-2=D', '--project', repro4Dir], { stdio: 'pipe' });
      execFileSync(process.execPath, [r4Runner, 'choice', 'apply', 'act-1=E', '--project', repro4Dir], { stdio: 'pipe' });
      execFileSync(process.execPath, [r4Runner, 'choice', 'rollback', '--scene', 'act-2', '--project', repro4Dir], { stdio: 'pipe' });
      const r4State = JSON.parse(fs.readFileSync(path.join(repro4Dir, 'project_choices.json'), 'utf8'));
      assert.equal(r4State.current?.sceneVariants?.['act-2'], 'C');
      assert.equal(r4State.current?.sceneVariants?.['act-1'], 'E');
      const r4BadRb = spawnSync(process.execPath, [r4Runner, 'choice', 'rollback', '--scene', 'act-4', '--project', repro4Dir], { encoding: 'utf8' });
      assert.notEqual(r4BadRb.status, 0, 'Rolling back untouched act-4 must fail');
      console.log('MULTI_SCENE_ROLLBACK_OK=1');

      // Repro 5: Credit timecode boundary (00:09 -> credit), out-of-range rejection (03:00), and durationScale cut-pair alignment (2.24s -> 4.48s)
      execFileSync(process.execPath, [r1Runner, 'feedback', '--at', '00:09', '--note', '署名意见', '--project', repro1Dir], { stdio: 'pipe' });
      const r1FbLog = JSON.parse(fs.readFileSync(path.join(repro1Dir, 'project_choices.json'), 'utf8')).feedbackLog;
      assert.equal(r1FbLog[r1FbLog.length - 1]?.sceneId, 'credit');
      const outRangeFb = spawnSync(process.execPath, [r1Runner, 'feedback', '--at', '03:00', '--note', '越界时间', '--project', repro1Dir], { encoding: 'utf8' });
      assert.notEqual(outRangeFb.status, 0, 'Expected out-of-range feedback 03:00 to fail');

      const repro5Dir = path.join(orderDir, 'repro5_scaled');
      execFileSync(
        process.execPath,
        [path.join(SCRIPT_DIR, 'init-project.mjs'), repro5Dir, '--aspect', '16:9', '--fps', '30', '--duration', '8', '--engines', 'minimal', '--fonts', 'core', '--force'],
        { stdio: 'pipe' }
      );
      const r5Runner = path.join(repro5Dir, 'scripts', 'qa-gate-runner.mjs');
      execFileSync(process.execPath, [r5Runner, 'choice', 'apply', 'act-1.durationScale=2', '--project', repro5Dir], { stdio: 'pipe' });
      execFileSync(process.execPath, [r5Runner, 'feedback', '--at', '00:02.8', '--note', '延长后仍是第一幕', '--project', repro5Dir], { stdio: 'pipe' });
      const r5Fb = JSON.parse(fs.readFileSync(path.join(repro5Dir, 'project_choices.json'), 'utf8')).feedbackLog;
      assert.equal(r5Fb[0]?.sceneId, 'act-1');

      linkNodeModules(repro5Dir);
      const r5QaDir = path.join(repro5Dir, 'qa_scaled');
      execFileSync(
        process.execPath,
        [path.join(repro5Dir, 'scripts', 'qa-stills-template.mjs'), '--project', repro5Dir, '--cut-pairs', 'auto', '--stamp-hud', '--out-dir', r5QaDir],
        { stdio: 'pipe' }
      );
      const r5Report = JSON.parse(fs.readFileSync(path.join(r5QaDir, 'qa_stills_report.json'), 'utf8'));
      assert.equal(r5Report.cutPairs?.[0]?.cutSec, 4.48, `Expected scaled cut at 4.48s, got ${JSON.stringify(r5Report.cutPairs)}`);
      assert.equal(r5Report.targets?.[1]?.sceneId, 'act-1', `Expected ~3.57s target under durationScale=2 to label act-1, got ${JSON.stringify(r5Report.targets?.[1])}`);
      console.log('TIMECODE_AND_SCALED_CUTS_OK=1');

      // Repro 6: Faithful --duration 4 (120f, showCredit=false), rejection of --duration 0, dynamic 5-scene title & last-write-wins choice pixel parity
      const dur0Bad = spawnSync(
        process.execPath,
        [path.join(SCRIPT_DIR, 'init-project.mjs'), path.join(orderDir, 'bad_dur0'), '--duration', '0', '--engines', 'minimal', '--fonts', 'none', '--force'],
        { encoding: 'utf8' }
      );
      assert.notEqual(dur0Bad.status, 0, 'Expected --duration 0 to be rejected cleanly');

      const dyn5Dir = path.join(orderDir, 'repro6_dyn5');
      execFileSync(
        process.execPath,
        [path.join(SCRIPT_DIR, 'init-project.mjs'), dyn5Dir, '--aspect', '16:9', '--fps', '30', '--duration', '4', '--engines', 'minimal', '--fonts', 'none', '--force'],
        { stdio: 'pipe' }
      );
      const dynRunner = path.join(dyn5Dir, 'scripts', 'qa-gate-runner.mjs');
      const dynMf4s = path.join(dyn5Dir, 'out', 'mf4s.json');
      execFileSync(process.execPath, [dynRunner, 'manifest', 'MainComposition', '--project', dyn5Dir, '--out', dynMf4s], { stdio: 'pipe' });
      const mf4Obj = JSON.parse(fs.readFileSync(dynMf4s, 'utf8'));
      assert.equal(mf4Obj.showCredit, false);
      assert.equal(mf4Obj.contentDurationSec, 4);
      assert.equal(mf4Obj.durationInFrames, 120);

      const dynTlPath = path.join(dyn5Dir, 'src', 'data', 'timeline.ts');
      const baseDynTl = fs.readFileSync(dynTlPath, 'utf8');
      const make5ScenesTl = (act5Title) => baseDynTl
        .replace('export const CONTENT_DURATION_SEC = 4;', 'export const CONTENT_DURATION_SEC = 5;')
        .replace(
          /export const SCENES: readonly StoryScene\[\] = \[[\s\S]*?\];/,
          `export const SCENES: readonly StoryScene[] = [\n  { id: 'act-1', startSec: 0, endSec: 1, eyebrow: '01', title: '一幕', subtitle: '副一' },\n  { id: 'act-2', startSec: 1, endSec: 2, eyebrow: '02', title: '二幕', subtitle: '副二' },\n  { id: 'act-3', startSec: 2, endSec: 3, eyebrow: '03', title: '三幕', subtitle: '副三' },\n  { id: 'act-4', startSec: 3, endSec: 3.4, eyebrow: '04', title: '短尾四幕', subtitle: '短尾' },\n  { id: 'act-5', startSec: 3.4, endSec: 5, eyebrow: '05', title: ${JSON.stringify(act5Title)}, subtitle: '动态第五幕' },\n];`
        );
      fs.writeFileSync(dynTlPath, make5ScenesTl('第五幕原始标题ABC'), 'utf8');
      execFileSync(process.execPath, [dynRunner, 'choice', 'apply', 'act-1.variant=B,act-4.durationScale=0.25', '--project', dyn5Dir], { stdio: 'pipe' });
      linkNodeModules(dyn5Dir);

      const renderDynStills = async (outA1, outA4, outA5) => {
        let srv = null;
        let br = null;
        try {
          srv = await bundle({ entryPoint: path.join(dyn5Dir, 'src', 'index.ts'), rootDir: dyn5Dir, enableCaching: false });
          br = await openBrowser('chrome', browserLaunchOpts);
          const comp = await selectComposition({ serveUrl: srv, id: 'MainComposition', puppeteerInstance: br });
          await renderStill({ composition: comp, serveUrl: srv, frame: 15, output: outA1, chromiumOptions: chromeOpts, puppeteerInstance: br });
          await renderStill({ composition: comp, serveUrl: srv, frame: 91, output: outA4, chromiumOptions: chromeOpts, puppeteerInstance: br });
          await renderStill({ composition: comp, serveUrl: srv, frame: 125, output: outA5, chromiumOptions: chromeOpts, puppeteerInstance: br });
          return comp;
        } finally {
          if (br) await br.close({ silent: true });
          if (srv && !/^https?:\/\//i.test(srv)) {
            const resSrv = path.resolve(srv);
            if (resSrv.startsWith(path.resolve(os.tmpdir())) && fs.existsSync(resSrv)) fs.rmSync(resSrv, { recursive: true, force: true });
          }
        }
      };

      const d1A1 = path.join(dyn5Dir, 'd1_a1.png');
      const d1A4 = path.join(dyn5Dir, 'd1_a4.png');
      const d1A5 = path.join(dyn5Dir, 'd1_a5.png');
      await renderDynStills(d1A1, d1A4, d1A5);

      fs.writeFileSync(dynTlPath, make5ScenesTl('第五幕改版后新标题XYZ'), 'utf8');
      execFileSync(process.execPath, [dynRunner, 'choice', 'apply', 'act-1=C', '--project', dyn5Dir], { stdio: 'pipe' });
      const dynChoices = JSON.parse(fs.readFileSync(path.join(dyn5Dir, 'project_choices.json'), 'utf8'));
      assert.equal(dynChoices.current?.sceneVariants?.['act-1'], 'C');
      assert.equal(dynChoices.current?.sceneOverrides?.['act-1']?.variant, undefined);

      const d2A1 = path.join(dyn5Dir, 'd2_a1.png');
      const d2A4 = path.join(dyn5Dir, 'd2_a4.png');
      const d2A5 = path.join(dyn5Dir, 'd2_a5.png');
      const dynComp2 = await renderDynStills(d2A1, d2A4, d2A5);
      assert.equal(dynComp2.props?.sceneVariants?.['act-1'], 'C');
      const diffAct1 = countChangedPixels(decodePngRgba(d1A1), decodePngRgba(d2A1), 15);
      const diffAct5 = countChangedPixels(decodePngRgba(d1A5), decodePngRgba(d2A5), 15);
      assert.ok(diffAct1 > 100, `Expected act-1.variant=B -> act-1=C to change rendered pixels (>100), got ${diffAct1}`);
      assert.ok(diffAct5 > 100, `Expected editing 5th scene title to change act-5 rendered pixels (>100), got ${diffAct5}`);
      console.log(`DYNAMIC_SCENES_AND_CHOICES_OK=1 (dur4=120f, shortAct4=rendered, act1DiffPx=${diffAct1}, act5DiffPx=${diffAct5})`);
      const ffprobeBin = findBundledBin(typeRoot, 'ffprobe');
      if (ffmpegBin && ffprobeBin) {
        // Real two-worker export: the opening scene has no audio, and the alternate master is shorter than the picture.
        const segmentProject = path.join(orderDir, 'segment_audio');
        fs.mkdirSync(path.join(segmentProject, 'src', 'data'), { recursive: true });
        fs.mkdirSync(path.join(segmentProject, 'public'));
        fs.writeFileSync(path.join(segmentProject, 'package.json'), '{"name":"segment-audio-fixture","private":true}');
        fs.copyFileSync(path.join(orderDir, 'tp_trap.wav'), path.join(segmentProject, 'public', 'tone.wav'));
        fs.writeFileSync(path.join(segmentProject, 'src', 'data', 'timeline.ts'), [
          'export const FPS = 30; export const WIDTH = 160; export const HEIGHT = 90;',
          'export const CONTENT_DURATION_SEC = 2;',
          "export const SCENES = [{id:'opening',startSec:0,endSec:1},{id:'ending',startSec:1,endSec:2}];",
        ].join('\n'));
        fs.writeFileSync(path.join(segmentProject, 'src', 'index.tsx'), [
          "import React from 'react';",
          "import { AbsoluteFill, Composition, Html5Audio, Sequence, registerRoot, staticFile } from 'remotion';",
          "const Film = () => <AbsoluteFill style={{backgroundColor:'#123456'}}><Sequence from={30} durationInFrames={30}><Html5Audio src={staticFile('tone.wav')}/></Sequence></AbsoluteFill>;",
          'registerRoot(() => <Composition id="MainComposition" width={160} height={90} fps={30} durationInFrames={60} component={Film}/>);',
        ].join('\n'));
        linkNodeModules(segmentProject);
        const segmentArgs = [
          path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), 'render-segments', 'MainComposition', '--project', segmentProject,
          '--entry', 'src/index.tsx', '--workers', '2', '--concurrency', '1', '--stagger-ms', '0',
        ];
        const exportSegments = (name, ...flags) => {
          const output = path.join(segmentProject, name);
          const result = execFileSync(process.execPath, [...segmentArgs, '--out', output, ...flags], {
            encoding: 'utf8', timeout: 180_000,
          });
          assert.match(result, /SEGMENTS_RENDER_OK=1 .*workers=2/);
          const { streams } = JSON.parse(execFileSync(ffprobeBin, [
            '-v', 'error', '-show_entries', 'stream=codec_type,nb_frames,duration', '-of', 'json', output,
          ], { encoding: 'utf8' }));
          assert.equal(Number(streams.find((stream) => stream.codec_type === 'video')?.nb_frames), 60);
          assert.ok(Number(streams.find((stream) => stream.codec_type === 'audio')?.duration) >= 1.99);
          return output;
        };
        const peakAt = (file, sec) => {
          const { status, stderr } = spawnSync(ffmpegBin, [
            '-hide_banner', '-nostats', '-ss', String(sec), '-t', '0.25', '-i', file,
            '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-',
          ], { encoding: 'utf8' });
          assert.equal(status, 0, stderr);
          const peak = /max_volume:\s+(-?[\d.]+) dB/.exec(stderr)?.[1];
          assert.ok(peak, stderr);
          return Number(peak);
        };
        const nativeAudio = exportSegments('internal-audio.mp4');
        assert.ok(peakAt(nativeAudio, 0.25) < -80 && peakAt(nativeAudio, 1.25) > -30);

        // Surgical partial re-render after source mutation: --only-scenes ending reuses cached opening via REUSED_PATCH (rendered=1, reused=1)
        const mutatedSrc = fs.readFileSync(path.join(segmentProject, 'src', 'index.tsx'), 'utf8').replace('#123456', '#654321');
        fs.writeFileSync(path.join(segmentProject, 'src', 'index.tsx'), mutatedSrc, 'utf8');
        const patchCacheOut = path.join(segmentProject, 'patched-cache.mp4');
        const patchCacheLog = execFileSync(
          process.execPath,
          [...segmentArgs, '--only-scenes', 'ending', '--out', patchCacheOut],
          { encoding: 'utf8', timeout: 180_000 }
        );
        assert.match(patchCacheLog, /SEGMENTS_RENDER_OK=1 .*rendered=1, reused=1/);
        const patchCacheProbe = JSON.parse(execFileSync(ffprobeBin, [
          '-v', 'error', '-show_entries', 'stream=codec_type,nb_frames,duration', '-of', 'json', patchCacheOut,
        ], { encoding: 'utf8' }));
        assert.equal(Number(patchCacheProbe.streams.find((s) => s.codec_type === 'video')?.nb_frames), 60);

        // Direct existing-MP4 surgical patch after clearing cache: --clean-cache --patch-from internal-audio.mp4 --only-scenes ending
        const patchMp4Out = path.join(segmentProject, 'patched-from-mp4.mp4');
        const patchMp4Log = execFileSync(
          process.execPath,
          [...segmentArgs, '--clean-cache', '--patch-from', nativeAudio, '--only-scenes', 'ending', '--out', patchMp4Out],
          { encoding: 'utf8', timeout: 180_000 }
        );
        assert.match(patchMp4Log, /SEGMENTS_RENDER_OK=1 .*rendered=1, reused=1/);
        const patchMp4Probe = JSON.parse(execFileSync(ffprobeBin, [
          '-v', 'error', '-show_entries', 'stream=codec_type,nb_frames,duration', '-of', 'json', patchMp4Out,
        ], { encoding: 'utf8' }));
        assert.equal(Number(patchMp4Probe.streams.find((s) => s.codec_type === 'video')?.nb_frames), 60);
        assert.ok(peakAt(patchMp4Out, 0.25) < -80 && peakAt(patchMp4Out, 1.25) > -30);
        console.log('SURGICAL_PARTIAL_RERENDER_OK=1');

        const shortMasterRej = spawnSync(
          process.execPath,
          [...segmentArgs, '--audio', path.join(segmentProject, 'public', 'tone.wav'), '--out', path.join(segmentProject, 'external-short-rejected.mp4')],
          { encoding: 'utf8', timeout: 180_000 }
        );
        assert.notEqual(shortMasterRej.status, 0, 'render-segments --audio must reject 1s external WAV on 2s timeline unless --allow-short-audio is passed');
        const shortMaster = exportSegments('external-short-master.mp4', '--audio', path.join(segmentProject, 'public', 'tone.wav'), '--allow-short-audio');
        assert.ok(peakAt(shortMaster, 0.25) > -30 && peakAt(shortMaster, 1.25) < -80);
        console.log('SEGMENTS_AUDIO_AND_FRAME_COUNT_OK=1');

        // Cross-cut <CinemaShot outDur={0.5}> overlap expansion during --only-scenes opening (no stale red bleed into ending frames)
        const ovProj = path.join(orderDir, 'overlap_rerender_e2e');
        fs.mkdirSync(path.join(ovProj, 'src', 'data'), { recursive: true });
        fs.writeFileSync(path.join(ovProj, 'package.json'), '{"name":"overlap-rerender-fixture","private":true}', 'utf8');
        fs.writeFileSync(
          path.join(ovProj, 'src', 'data', 'timeline.ts'),
          "export const FPS = 15;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const CONTENT_DURATION_SEC = 2;\nexport const SCENES = [{id:'opening',startSec:0,endSec:1},{id:'ending',startSec:1,endSec:2}];\n",
          'utf8'
        );
        const ctImportPath = path.join(PLUGIN_ROOT, 'skills/remotion-cinema-pipeline/resources/CinemaTransitions.tsx').replace(/\\/g, '/');
        const makeOvEntry = (openHex) => [
          "import React from 'react';",
          "import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from 'remotion';",
          `import { CinemaShot } from ${JSON.stringify(ctImportPath)};`,
          'const Film: React.FC = () => {',
          '  const sec = useCurrentFrame() / 15;',
          '  return (',
          '    <AbsoluteFill style={{ backgroundColor: "#000000" }}>',
          '      <CinemaShot sec={sec} startSec={0} endSec={1} inType="none" outType="wipe-right" outDur={0.5} zIndex={10}>',
          `        <AbsoluteFill style={{ backgroundColor: ${JSON.stringify(openHex)} }} />`,
          '      </CinemaShot>',
          '      <CinemaShot sec={sec} startSec={1} endSec={2} inType="wipe-right" inDur={0.5} outType="none" zIndex={20}>',
          '        <AbsoluteFill style={{ backgroundColor: "#1D4ED8" }} />',
          '      </CinemaShot>',
          '    </AbsoluteFill>',
          '  );',
          '};',
          'registerRoot(() => <Composition id="MainComposition" width={160} height={90} fps={15} durationInFrames={30} component={Film} />);',
        ].join('\n');
        fs.writeFileSync(path.join(ovProj, 'src', 'index.tsx'), makeOvEntry('#DC2626'), 'utf8');
        linkNodeModules(ovProj);
        const ovRunner = path.join(SCRIPT_DIR, 'qa-gate-runner.mjs');
        const ovFull1 = path.join(ovProj, 'full_v1.mp4');
        execFileSync(
          process.execPath,
          [ovRunner, 'render-segments', 'MainComposition', '--project', ovProj, '--entry', 'src/index.tsx', '--workers', '1', '--concurrency', '1', '--out', ovFull1],
          { encoding: 'utf8', timeout: 180_000 }
        );
        fs.writeFileSync(path.join(ovProj, 'src', 'index.tsx'), makeOvEntry('#16A34A'), 'utf8');
        const ovPatched = path.join(ovProj, 'patched_opening.mp4');
        const ovPatchLog = execFileSync(
          process.execPath,
          [ovRunner, 'render-segments', 'MainComposition', '--project', ovProj, '--entry', 'src/index.tsx', '--workers', '1', '--concurrency', '1', '--only-scenes', 'opening', '--out', ovPatched],
          { encoding: 'utf8', timeout: 180_000 }
        );
        assert.match(ovPatchLog, /rendered=2, reused=0/);
        const ovFrame17 = path.join(ovProj, 'frame17.png');
        execFileSync(
          ffmpegBin,
          ['-y', '-v', 'error', '-i', ovPatched, '-vf', "select='eq(n\\,17)'", '-frames:v', '1', ovFrame17],
          { stdio: 'pipe' }
        );
        const imgOv17 = decodePngRgba(ovFrame17);
        let staleRedPx = 0;
        let freshGreenPx = 0;
        for (let i = 0; i < imgOv17.rgb.length; i += 3) {
          const r = imgOv17.rgb[i];
          const g = imgOv17.rgb[i + 1];
          const b = imgOv17.rgb[i + 2];
          if (r > 170 && g < 70 && b < 70) staleRedPx++;
          if (g > 130 && r < 60) freshGreenPx++;
        }
        assert.equal(staleRedPx, 0, `Cross-cut overlap frame 17 leaked ${staleRedPx} stale red pixels`);
        assert.ok(freshGreenPx > 100, `Cross-cut overlap frame 17 missing fresh green pixels (${freshGreenPx})`);
        console.log(`SURGICAL_OVERLAP_CLEAN_OK=1 (frame17 staleRed=${staleRedPx}, freshGreen=${freshGreenPx})`);
      } else if (requireFull) {
        throw new Error('ffmpeg and ffprobe are required for the two-worker segment export check');
      }

    } finally {
      for (const nmPath of junctionLinks) {
        if (fs.existsSync(nmPath)) {
          try { fs.rmdirSync(nmPath); } catch { fs.unlinkSync(nmPath); }
        }
      }
    }
  } finally {
    if (isoBrowser) await isoBrowser.close({ silent: true });
    if (typeof browserClosed === 'undefined' || !browserClosed) await browser.close({ silent: true });
    if (orderBundleUrl && !/^https?:\/\//i.test(orderBundleUrl)) {
      const resB = path.resolve(orderBundleUrl);
      if (resB.startsWith(path.resolve(os.tmpdir())) && fs.existsSync(resB)) {
        fs.rmSync(resB, { recursive: true, force: true });
      }
    }
    const nmCleanup = path.join(orderDir, 'node_modules');
    if (fs.existsSync(nmCleanup)) {
      try { fs.rmdirSync(nmCleanup); } catch { fs.unlinkSync(nmCleanup); }
    }
    fs.rmSync(orderDir, { recursive: true, force: true });
  }
} else {
  console.log('[UNVERIFIED] Isolated TypeScript compilation and Chromium/WebGL2 were not run (static and script self-tests passed).');
}
console.log(`ISOLATED_TSC_STATUS=${isolatedTscStatus}`);
console.log(`CHROMIUM_WEBGL2_STATUS=${typeRoot ? 'passed' : 'unverified'}`);
if (releaseMode) {
  console.log('PLUGIN_RELEASE_VERIFICATION_STATUS=passed');
} else {
  console.log('[UNVERIFIED] Release verification was not run; use --mode release --type-root <remotion-project-dir>.');
  console.log('PLUGIN_RELEASE_VERIFICATION_STATUS=unverified');
  console.log('WORKFLOW_TOOLS_REGRESSION_STATUS=unverified');
}
// Historical success sentinel means the chosen mode succeeded, not that release checks ran.
console.log('PLUGIN_VERIFICATION_OK=1');
