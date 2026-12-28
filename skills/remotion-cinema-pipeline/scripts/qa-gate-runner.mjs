#!/usr/bin/env node
/**
 * 纯码影业 · 跨平台自动化质检门禁、统一渲染清单、并行预打包分段续渲、真局部重做热修补与多轨交付导出脚本（qa-gate-runner.mjs v4.0.0）
 * 零外部 npm 依赖，支持 Windows / macOS / Linux，优先复用系统 PATH 的 ffprobe / ffmpeg 与本机 Chrome/Edge（chrome-for-testing），缺省再自动回退至 Remotion 内置二进制。
 *
 * 用法：
 *   node qa-gate-runner.mjs gate1 [--project <dir>] [--src <relDir>] [--no-tsc] [--strict-angle] [--allow-system-font-fallback]
 *   node qa-gate-runner.mjs manifest [<CompId>] [--project <dir>] [--props <jsonOrFile>] [--show-credit <true|false>] [--out <file.json>]
 *   node qa-gate-runner.mjs choice <show|apply|rollback> [<spec>] [--scene <id>] [--note <text>] [--project <dir>]
 *   node qa-gate-runner.mjs feedback --at <00:14|14.5> --note "<反馈原话>" [--comp <CompId>] [--props <jsonOrFile>] [--project <dir>]
 *   node qa-gate-runner.mjs feedback --replay <number> [--project <dir>] [--out <file.mp4>] [--dry-run]
 *   node qa-gate-runner.mjs preview <CompId> [<startSec-endSec>] [--scene <sceneId|credit> | --cut <sec>] [--pad <sec>]
 *                                   [--project <dir>] [--entry src/index.ts] [--fps <N>] [--scale 0.5] [--every-nth-frame 2]
 *                                   [--props <jsonOrFile>] [--show-credit <true|false>] [--out <file.mp4>] [--dry-run]
 *   node qa-gate-runner.mjs render [<CompId>] [--project <dir>] [--out <out/output.mp4>] [--gl angle] [--props <jsonOrFile>] [--dry-run]
 *   node qa-gate-runner.mjs deliverables [--project <dir>] [--comp <CompId>] [--out-dir <dir>] [--props <jsonOrFile>] [--show-credit <true|false>]
 *   node qa-gate-runner.mjs render-segments <CompId> [--project <dir>] [--seg-dir <dir>] [--out <file.mp4>]
 *                                           [--workers auto|N] [--concurrency auto|N] [--base-port 3110] [--stagger-ms 2500]
 *                                           [--audio <master.wav>] [--only-scenes <id1,id2>] [--patch-from <existing.mp4>]
 *                                           [--clean-cache] [--props <jsonOrFile>] [--show-credit <true|false>] [--dry-run]
 *   node qa-gate-runner.mjs gate4 <video.mp4> [--project <dir>] [--from-manifest [CompId]] [--expected-frames N]
 *                                 [--expected-width W] [--expected-height H]
 *                                 [--expected-fps FPS] [--min-bitrate-mbps M] [--allow-silent] [--allow-hot-audio]
 *                                 [--allow-short-audio] [--allow-flash-frames] [--skip-flash-scan]
 *                                 [--ffmpeg-bin <path|none>] [--report <path.json>]
 *   node qa-gate-runner.mjs --self-test
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RUNNER_PLUGIN_FALLBACK_VERSION = '4.0.0';
function resolveRuntimePluginVersion() {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const root = path.resolve(dir, '..', '..', '..');
    for (const rel of ['plugin.json', path.join('.zcode-plugin', 'plugin.json')]) {
      const cand = path.join(root, rel);
      if (!fs.existsSync(cand)) continue;
      const raw = JSON.parse(fs.readFileSync(cand, 'utf8').replace(/^\uFEFF/, ''));
      if (typeof raw?.version === 'string' && raw.version.trim()) {
        return raw.version.trim();
      }
    }
  } catch {
    // standalone project scripts/ copy falls back to bundled release version
  }
  return RUNNER_PLUGIN_FALLBACK_VERSION;
}

const VALID_REMOTION_GL_BACKENDS = new Set(['angle', 'egl', 'swiftshader', 'swangle', 'vulkan', 'angle-egl', 'auto']);

function resolveValidatedGlBackend(flags = {}, envObj = process.env, platform = process.platform) {
  let raw = flags?.gl;
  if (raw === true || (typeof raw === 'string' && raw.trim() === '')) {
    return {
      ok: false,
      gl: null,
      error: `Invalid --gl '${String(raw)}' (expected angle|egl|swiftshader|swangle|vulkan|angle-egl|auto)`,
    };
  }
  if (typeof raw !== 'string') {
    const envGl = envObj?.REMOTION_GL;
    if (typeof envGl === 'string' && envGl.trim()) raw = envGl;
  }
  if (typeof raw === 'string') {
    const gl = raw.trim().toLowerCase();
    if (!VALID_REMOTION_GL_BACKENDS.has(gl)) {
      return {
        ok: false,
        gl: null,
        error: `Unsupported --gl '${raw}' (expected angle|egl|swiftshader|swangle|vulkan|angle-egl|auto)`,
      };
    }
    return { ok: true, gl: gl === 'auto' ? null : gl, error: null };
  }
  return { ok: true, gl: platform === 'win32' ? 'angle' : null, error: null };
}

function validateNonEmptyStringFlag(flags, flagName) {
  if (!flags || !Object.prototype.hasOwnProperty.call(flags, flagName)) return { ok: true, value: null, error: null };
  const raw = flags[flagName];
  if (raw === undefined || raw === false) return { ok: true, value: null, error: null };
  if (raw === true || typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, value: null, error: `Invalid --${flagName}: expected a non-empty string value` };
  }
  return { ok: true, value: raw.trim(), error: null };
}

const BOOLEAN_FLAGS = new Set([
  'review',
  'apply',
  'smart', 'precise',
  'layout-strict', 'stills-only',
  'diagnostics',
  'self-test',
  'help',
  'dry-run',
  'clean-cache',
  'force-rebuild',
  'no-prebundle',
  'no-tsc',
  'strict-angle',
  'allow-system-font-fallback',
  'allow-silent',
  'allow-hot-audio',
  'allow-short-audio',
  'allow-audio-offset',
  'allow-vfr',
  'allow-flash-frames',
  'skip-flash-scan',
  'allow-dirty-scratch',
  'content-audit','content-strict',
  'live',
  'require-media',
  'no-overlap-expand',
  'muted',
  'show-credit',
  'keep-video-audio',
]);

function parseArgs(argv) {
  const cleanArgv = argv.filter((tok) => tok !== '--');
  const pos = [];
  const flags = {};
  const invalidBoolFlags = [];
  const bareBoolNextTokens = [];
  for (let i = 0; i < cleanArgv.length; i++) {
    const tok = cleanArgv[i];
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq > 2) {
        const key = tok.slice(2, eq);
        const rawVal = tok.slice(eq + 1);
        if (BOOLEAN_FLAGS.has(key)) {
          const parsedBool = parseBoolFlag(rawVal);
          if (parsedBool === undefined) {
            invalidBoolFlags.push({ flag: `--${key}`, rawValue: rawVal });
            flags[key] = false;
          } else {
            flags[key] = parsedBool;
          }
        } else {
          flags[key] = rawVal;
        }
      } else {
        const key = tok.slice(2);
        const next = cleanArgv[i + 1];
        if (BOOLEAN_FLAGS.has(key)) {
          if (next !== undefined && /^(true|false|1|0|yes|no|on|off)$/i.test(next)) {
            flags[key] = parseBoolFlag(next);
            i++;
          } else {
            flags[key] = true;
            if (next !== undefined && !next.startsWith('--')) {
              bareBoolNextTokens.push({ flag: `--${key}`, rawValue: next, posIndex: pos.length });
            }
          }
        } else if (key === 'from-manifest') {
          if (next !== undefined && !next.startsWith('--') && /^[A-Za-z0-9_-]+$/.test(next)) {
            flags[key] = next;
            i++;
          } else {
            flags[key] = true;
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
  if (invalidBoolFlags.length > 0) flags.__invalidBoolFlags = invalidBoolFlags;
  if (bareBoolNextTokens.length > 0) {
    Object.defineProperty(flags, '__bareBoolNextTokens', { value: bareBoolNextTokens, enumerable: false, configurable: true });
  }
  return { pos, flags };
}

const PRODUCTION_FLAGS = ['project','help','out-dir','entry','props','show-credit','dry-run','allow-silent','narration',
  'ffmpeg-bin','ffprobe-bin','browser-executable','chrome-mode','gl','concurrency','timeout','process-timeout'];
const ALLOWED_FLAGS_BY_CMD = {
  focus: new Set(['project','help','out-dir','ffmpeg-bin','apply','import','clear','dry-run','profile']),
  animatic: new Set([...PRODUCTION_FLAGS,'mode','comp','fps','scale','captions','approve','profile']),
  platforms: new Set([...PRODUCTION_FLAGS,'platforms','stills-only','frames','layout-strict','max-cps','smart','precise','workers','base-port','retry-from','review']),
  'self-test': new Set(['self-test', 'help', 'project', 'ffmpeg-bin', 'ffprobe-bin']),
  gate1: new Set(['project', 'help', 'src', 'no-tsc', 'strict-angle', 'allow-system-font-fallback']),
  manifest: new Set(['project', 'help', 'comp', 'entry', 'props', 'show-credit', 'fps', 'out']),
  choice: new Set(['project', 'help', 'scene', 'note', 'spec']),
  review: new Set([
    'project', 'help', 'comp', 'entry', 'props', 'fps', 'show-credit', 'video', 'before',
    'variants', 'report', 'layout', 'out-dir', 'ffmpeg-bin', 'ffprobe-bin', 'batch',
  ]),
  feedback: new Set([
    'import-review', 'video', 'batch',
    'project', 'help', 'at', 'note', 'comp', 'entry', 'props', 'preview-file', 'replay', 'live',
    'out', 'dry-run', 'fps', 'scale', 'every-nth-frame', 'show-credit', 'gl', 'concurrency',
    'timeout', 'port', 'base-port', 'process-timeout', 'browser-executable', 'chrome-mode',
    'ffmpeg-bin', 'ffprobe-bin',
  ]),
  preview: new Set([
    'project', 'help', 'comp', 'entry', 'scene', 'cut', 'pad', 'fps', 'scale', 'every-nth-frame',
    'props', 'show-credit', 'out', 'gl', 'concurrency', 'timeout', 'port', 'base-port',
    'process-timeout', 'browser-executable', 'chrome-mode', 'ffmpeg-bin', 'ffprobe-bin', 'dry-run',
  ]),
  render: new Set([
    'diagnostics',
    'project', 'help', 'comp', 'entry', 'fps', 'out', 'gl', 'props', 'show-credit',
    'video-bitrate', 'audio-bitrate', 'concurrency', 'timeout', 'port', 'base-port',
    'process-timeout', 'browser-executable', 'chrome-mode', 'ffmpeg-bin', 'ffprobe-bin',
    'allow-short-audio', 'allow-audio-offset', 'muted', 'crf', 'dry-run',
    'only-scenes', 'invalidate-transitions', 'patch-from',
  ]),
  deliverables: new Set(['project', 'help', 'comp', 'entry', 'props', 'show-credit', 'fps', 'out-dir', 'out']),
  'render-segments': new Set([
    'diagnostics', 'smart', 'precise',
    'project', 'help', 'comp', 'entry', 'seg-dir', 'fps', 'workers', 'concurrency',
    'base-port', 'port', 'stagger-ms', 'timeout', 'process-timeout', 'retries', 'audio',
    'only-scenes', 'invalidate-transitions', 'no-overlap-expand', 'patch-from', 'clean-cache',
    'force-rebuild', 'no-prebundle', 'muted', 'video-bitrate', 'audio-bitrate', 'gl', 'props',
    'show-credit', 'out', 'browser-executable', 'chrome-mode', 'ffmpeg-bin', 'ffprobe-bin',
    'allow-short-audio', 'allow-flash-frames', 'skip-flash-scan', 'crf', 'dry-run',
  ]),
  'export-nle': new Set([
    'project', 'help', 'comp', 'entry', 'props', 'show-credit', 'fps', 'seg-dir', 'stems-dir',
    'master', 'require-media', 'keep-video-audio', 'out-dir', 'ffmpeg-bin', 'ffprobe-bin',
    'allow-short-audio', 'allow-audio-offset', 'allow-vfr',
  ]),
  gate4: new Set([
    'project', 'help', 'from-manifest', 'comp', 'entry', 'props', 'show-credit', 'fps',
    'expected-frames', 'expected-width', 'expected-height', 'expected-fps', 'min-bitrate-mbps',
    'max-true-peak-dbtp', 'allow-silent', 'allow-hot-audio', 'allow-short-audio',
    'allow-audio-offset', 'allow-vfr', 'allow-flash-frames', 'skip-flash-scan',
    'allow-dirty-scratch', 'content-audit','content-strict', 'report', 'ffmpeg-bin', 'ffprobe-bin',
  ]),
};

function validateKnownFlagsForCommand(cmdKey, flags) {
  const allowed = ALLOWED_FLAGS_BY_CMD[cmdKey];
  if (!allowed || !flags || typeof flags !== 'object') return { ok: true, error: null };
  const unknown = [];
  for (const key of Object.keys(flags)) {
    if (key.startsWith('__')) continue;
    if (!allowed.has(key)) unknown.push(`--${key}`);
  }
  if (unknown.length > 0) {
    return {
      ok: false,
      error: `Unknown option(s) for '${cmdKey}': ${unknown.join(', ')}. Run with --help to view supported flags.`,
    };
  }
  return { ok: true, error: null };
}

const PROTECTED_PROJECT_ROOT_DIRS = new Set(['src', '.git', 'public', 'scripts', 'node_modules']);
const PROTECTED_PROJECT_ROOT_FILES = /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-(?:lock|workspace)\.ya?ml|yarn\.lock|bun\.lockb?|tsconfig(?:\.[\w.-]+)?\.json|jsconfig\.json|(?:remotion|postcss|tailwind|vite)\.config\.[cm]?[jt]s|(?:index|root)\.[cm]?[jt]sx?|project_choices\.json|variants\.json)$/i;

function projectFileInputs(projectDir, flags) {
  const props = typeof flags.props === 'string' ? flags.props.trim() : '';
  const entry = typeof flags.entry === 'string' ? flags.entry.trim() : '';
  return [
    ['props', props && !props.startsWith('{') && !props.startsWith('[') ? props : null],
    ['entry', entry ? path.resolve(projectDir, entry) : null],
    ...['master', 'audio', 'patch-from', 'ffprobe-bin', 'ffmpeg-bin'].map((key) => [key, flags[key]]),
  ].filter(([, file]) => typeof file === 'string' && file.trim());
}

function matchesExistingJsonOutput(file, kind) {
  let old;
  try {
    old = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return false;
  }
  if (!isPlainJsonObject(old)) return false;
  if (kind === 'gate4') {
    // 旧版最小报告只有 pass 字段，失败时也必须能将旧的通过状态撤销。
    return typeof old.pass === 'boolean' && (Object.keys(old).length === 1 || typeof old.videoPath === 'string');
  }
  return typeof old.compId === 'string' && typeof old.propsHash === 'string' && Array.isArray(old.scenes);
}

function assertSafeProjectOutputPath(projectDir, targetPath, label, {
  requireVideoExt = false, flags, outputs = [], sidecars = [], jsonKind,
} = {}) {
  const projAbs = path.resolve(projectDir);
  const tgtAbs = path.resolve(targetPath);
  const checkRel = (baseDir, candPath) => {
    const rel = path.relative(baseDir, candPath);
    if (rel === '') {
      return `Refusing to target project root via ${label}: ${targetPath}`;
    }
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      const segs = rel.split(/[\\/]/).filter(Boolean);
      const top = (segs[0] || '').toLowerCase();
      if (PROTECTED_PROJECT_ROOT_DIRS.has(top)) {
        return `Refusing to write ${label} inside protected project directory '${segs[0]}/': ${targetPath}`;
      }
      if (segs.length === 1 && PROTECTED_PROJECT_ROOT_FILES.test(top)) {
        return `Refusing to overwrite protected project file '${segs[0]}' via ${label}: ${targetPath}`;
      }
    }
    return null;
  };
  const lexErr = checkRel(projAbs, tgtAbs);
  if (lexErr) return { ok: false, error: lexErr };
  // 新文件也可能经父目录的链接落进 src/。原地写入多硬链接文件会同时改掉另一份输入。
  try {
    const realErr = checkRel(resolveCanonicalPathForCompare(projAbs), resolveCanonicalPathForCompare(tgtAbs));
    if (realErr) return { ok: false, error: realErr };
    const st = fs.lstatSync(tgtAbs, { throwIfNoEntry: false });
    if ((st?.isSymbolicLink() && !fs.statSync(tgtAbs, { throwIfNoEntry: false })?.isDirectory()) ||
        (st?.isFile() && st.nlink > 1)) {
      return { ok: false, error: `Refusing to write ${label} through a linked output file: ${targetPath}` };
    }
    if (flags) {
      for (const [key, file] of projectFileInputs(projAbs, flags)) {
        if (isSameTargetFilePath(tgtAbs, file.trim())) {
          return { ok: false, error: `Refusing to overwrite --${key} input via ${label}` };
        }
      }
    }
    if (requireVideoExt && path.extname(tgtAbs).toLowerCase() !== '.mp4') {
      return { ok: false, error: `Refusing to write video output ${label}: expected an .mp4 file, got ${targetPath}` };
    }
    if (jsonKind && (path.extname(tgtAbs).toLowerCase() !== '.json' ||
        (st && (!st.isFile() || !matchesExistingJsonOutput(tgtAbs, jsonKind))))) {
      return { ok: false, error: `Refusing to overwrite an unrelated file via ${label}: expected ${jsonKind} JSON output` };
    }
    for (const file of [...outputs.map((name) => path.join(tgtAbs, name)), ...sidecars]) {
      const name = path.basename(file);
      const safe = assertSafeProjectOutputPath(projectDir, file, label, {
        flags, jsonKind: name === 'render_manifest.json' ? 'manifest' : undefined,
      });
      if (!safe.ok) return safe;
      if (fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) {
        return { ok: false, error: `Refusing to overwrite a directory via ${label}: ${name}` };
      }
    }
  } catch (err) {
    return { ok: false, error: `Cannot validate ${label} output: ${err.message}` };
  }
  return { ok: true, error: null };
}

function validateBooleanFlags(flags) {
  if (!flags || typeof flags !== 'object') return { ok: true, error: null };
  const invalidList = Array.isArray(flags.__invalidBoolFlags) ? flags.__invalidBoolFlags : [];
  if (invalidList.length > 0) {
    const first = invalidList[0];
    return {
      ok: false,
      error: `Invalid boolean value '${first.rawValue}' for ${first.flag} (expected true|false|1|0|yes|no|on|off)`,
    };
  }
  for (const key of BOOLEAN_FLAGS) {
    if (!Object.prototype.hasOwnProperty.call(flags, key) || flags[key] === undefined) continue;
    const parsed = parseBoolFlag(flags[key]);
    if (parsed === undefined) {
      return {
        ok: false,
        error: `Invalid boolean value '${String(flags[key])}' for --${key} (expected true|false|1|0|yes|no|on|off)`,
      };
    }
    flags[key] = parsed;
  }
  return { ok: true, error: null };
}

function findBin(projectDir, name) {
  // 1. 优先直接复用系统 PATH 中已安装的完整版 ffmpeg / ffprobe（零项目依赖体积，滤镜与编码器更新）
  try {
    execFileSync(name, ['-version'], { stdio: 'ignore' });
    return name;
  } catch {
    // fallback to Remotion bundled compositor binary
  }
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const remotionDirs = [path.join(projectDir, 'node_modules', '@remotion')];
  try {
    const req = createRequire(path.join(projectDir, 'package.json'));
    for (const hostPkg of ['@remotion/renderer/package.json', '@remotion/cli/package.json']) {
      try {
        const resolved = req.resolve(hostPkg);
        const scopeDir = path.dirname(path.dirname(resolved));
        if (!remotionDirs.includes(scopeDir)) remotionDirs.push(scopeDir);
        // pnpm 严格虚拟存储布局下，compositor-* 位于 @remotion/renderer 的同级解析域内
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
        // ignore missing package
      }
    }
  } catch {
    // ignore createRequire fallback
  }
  for (const remotionDir of remotionDirs) {
    if (!fs.existsSync(remotionDir)) continue;
    for (const entry of fs.readdirSync(remotionDir)) {
      if (!entry.startsWith('compositor-')) continue;
      const candidate = path.join(remotionDir, entry, exe);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function resolveFfprobeBin(projectDir, flags = {}) {
  const raw = flags?.['ffprobe-bin'];
  if (raw === 'none') return null;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const trimmed = raw.trim();
    return trimmed.toLowerCase() === 'none' ? null : trimmed;
  }
  return findBin(projectDir, 'ffprobe');
}

function resolveFfmpegBin(projectDir, flags = {}) {
  const raw = flags?.['ffmpeg-bin'];
  if (raw === 'none') return null;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const trimmed = raw.trim();
    return trimmed.toLowerCase() === 'none' ? null : trimmed;
  }
  return findBin(projectDir, 'ffmpeg');
}

function resolveSystemBrowser(flags = {}) {
  const rawOverride = typeof flags['browser-executable'] === 'string'
    ? flags['browser-executable'].trim()
    : (process.env.REMOTION_BROWSER_EXECUTABLE || '').trim();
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
  const chromeMode = typeof flags['chrome-mode'] === 'string'
    ? flags['chrome-mode']
    : (isHeadlessShell ? 'headless-shell' : 'chrome-for-testing');
  return { executable, chromeMode };
}

function resolveRemotionCli(projectDir) {
  const direct = path.join(projectDir, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
  if (fs.existsSync(direct)) return direct;
  try {
    const req = createRequire(path.join(projectDir, 'package.json'));
    const pkgJson = req.resolve('@remotion/cli/package.json');
    const cand = path.join(path.dirname(pkgJson), 'remotion-cli.js');
    if (fs.existsSync(cand)) return cand;
  } catch {
    // ignore
  }
  return null;
}

const INTERNAL_SKIP_DIRS = new Set(['node_modules', '.git', '.remotion', '__pycache__', '.cache']);
const ROOT_SKIP_DIRS = new Set(['out', 'dist', 'build', 'scratch', 'qa_stills', 'coverage', '.next']);

function walkFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!INTERNAL_SKIP_DIRS.has(entry.name.toLowerCase())) walkFiles(path.join(dir, entry.name), exts, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!exts || exts.has(ext)) out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

function stripJsComments(code) {
  return stripCommentsPreservingStrings(code);
}

function unescapeJsString(raw) {
  return raw
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\(.)/g, '$1');
}

function parseOpenTypeCmapCodepoints(fontPath) {
  const buf = fs.readFileSync(fontPath);
  if (buf.length < 12) return new Set();
  const numTables = buf.readUInt16BE(4);
  let cmapOffset = 0;
  for (let i = 0; i < numTables; i++) {
    const recOff = 12 + i * 16;
    if (recOff + 16 > buf.length) break;
    const tag = buf.toString('ascii', recOff, recOff + 4);
    if (tag === 'cmap') {
      cmapOffset = buf.readUInt32BE(recOff + 8);
      break;
    }
  }
  const codepoints = new Set();
  if (!cmapOffset || cmapOffset + 4 > buf.length) return codepoints;

  const numSubtables = buf.readUInt16BE(cmapOffset + 2);
  for (let i = 0; i < numSubtables; i++) {
    const subRec = cmapOffset + 4 + i * 8;
    if (subRec + 8 > buf.length) break;
    const platformID = buf.readUInt16BE(subRec);
    const encodingID = buf.readUInt16BE(subRec + 2);
    const subOffset = cmapOffset + buf.readUInt32BE(subRec + 4);
    if (!((platformID === 3 && (encodingID === 1 || encodingID === 10)) || platformID === 0)) continue;
    if (subOffset + 4 > buf.length) continue;

    const format = buf.readUInt16BE(subOffset);
    if (format === 4 && subOffset + 14 <= buf.length) {
      const segCount = buf.readUInt16BE(subOffset + 6) >> 1;
      const endCountOff = subOffset + 14;
      const startCountOff = endCountOff + segCount * 2 + 2;
      const idDeltaOff = startCountOff + segCount * 2;
      const idRangeOffsetOff = idDeltaOff + segCount * 2;
      if (idRangeOffsetOff + segCount * 2 > buf.length) continue;

      for (let s = 0; s < segCount; s++) {
        const endCode = buf.readUInt16BE(endCountOff + s * 2);
        const startCode = buf.readUInt16BE(startCountOff + s * 2);
        const idDelta = buf.readInt16BE(idDeltaOff + s * 2);
        const rangeOffset = buf.readUInt16BE(idRangeOffsetOff + s * 2);
        if (startCode === 0xffff) continue;
        for (let cp = startCode; cp <= endCode; cp++) {
          if (rangeOffset === 0) {
            if (((cp + idDelta) & 0xffff) !== 0) codepoints.add(cp);
          } else {
            const idx = idRangeOffsetOff + s * 2 + rangeOffset + (cp - startCode) * 2;
            if (idx + 2 <= buf.length && buf.readUInt16BE(idx) !== 0) {
              codepoints.add(cp);
            }
          }
        }
      }
    } else if (format === 12 && subOffset + 16 <= buf.length) {
      const numGroups = buf.readUInt32BE(subOffset + 12);
      for (let g = 0; g < numGroups; g++) {
        const gOff = subOffset + 16 + g * 12;
        if (gOff + 12 > buf.length) break;
        const startCharCode = buf.readUInt32BE(gOff);
        const endCharCode = buf.readUInt32BE(gOff + 4);
        for (let cp = startCharCode; cp <= endCharCode && cp <= 0x323af; cp++) {
          codepoints.add(cp);
        }
      }
    }
  }
  return codepoints;
}

function isCjkCodePoint(cp) {
  return (
    (cp >= 0x3400 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x323af)
  );
}

function collectCjkChars(text, outSet) {
  for (const ch of String(text || '')) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && isCjkCodePoint(cp)) outSet.add(ch);
  }
}

const JS_REGEX_PREFIX_WORDS = new Set(['return', 'throw', 'case', 'default', 'in', 'instanceof', 'of', 'typeof', 'void', 'delete', 'yield', 'await', 'new', 'else', 'do']);

function tryScanJsRegexLiteral(code, slashPos) {
  let i = slashPos + 1;
  let inClass = false;
  while (i < code.length) {
    const c = code[i];
    if (c === '\r' || c === '\n') return -1;
    if (c === '\\') {
      if (i + 1 >= code.length || code[i + 1] === '\r' || code[i + 1] === '\n') return -1;
      i += 2;
      continue;
    }
    if (c === '[') {
      inClass = true;
      i++;
      continue;
    }
    if (c === ']' && inClass) {
      inClass = false;
      i++;
      continue;
    }
    if (c === '/' && !inClass) {
      let end = i + 1;
      while (end < code.length && /[a-zA-Z]/.test(code[end])) end++;
      return end;
    }
    i++;
  }
  return -1;
}

function canPrecedeJsRegexLiteral(lastSigCh, prevSigCh, lastWord, wordPrecededByDot) {
  if (!lastSigCh) return true;
  if (lastWord && !wordPrecededByDot && JS_REGEX_PREFIX_WORDS.has(lastWord)) return true;
  if ('([{:,;=!?&|~%^'.includes(lastSigCh)) return true;
  if (lastSigCh === '>' && prevSigCh === '=') return true;
  if ((lastSigCh === '+' || lastSigCh === '-' || lastSigCh === '*') && prevSigCh !== lastSigCh) return true;
  return false;
}

function stripCommentsPreservingStrings(code, options = {}) {
  const stripInsideStrings = Boolean(options?.stripInsideStrings);
  const blankStringLiterals = Boolean(options?.blankStringLiterals);
  const maskKeepNl = (text) => text.replace(/[^\r\n]/g, ' ');
  let out = '';
  let i = 0;
  let quote = null;
  const tplStack = [];
  let lastSigCh = '';
  let prevSigCh = '';
  let lastWord = '';
  let wordPrecededByDot = false;
  const recordSig = (ch, wordPart = false, dotBeforeWord = false) => {
    prevSigCh = lastSigCh;
    lastSigCh = ch;
    if (!wordPart) {
      lastWord = '';
      wordPrecededByDot = false;
    } else {
      wordPrecededByDot = dotBeforeWord;
    }
  };
  while (i < code.length) {
    const ch = code[i];
    if (quote) {
      if (ch === '\\' && i + 1 < code.length) {
        const escPair = ch + code[i + 1];
        out += blankStringLiterals ? maskKeepNl(escPair) : escPair;
        i += 2;
        continue;
      }
      if (stripInsideStrings && ch === '/' && code[i + 1] === '*') {
        out += '  ';
        let k = i + 2;
        while (k < code.length) {
          const c = code[k];
          if (c === '\\' && k + 1 < code.length) {
            out += '  ';
            k += 2;
            continue;
          }
          if (c === quote) break;
          if (c === '*' && code[k + 1] === '/') {
            out += '  ';
            k += 2;
            break;
          }
          out += c === '\n' ? '\n' : c === '\r' ? '\r' : ' ';
          k++;
        }
        i = k;
        continue;
      }
      if (stripInsideStrings && ch === '/' && code[i + 1] === '/') {
        const prev = i > 0 ? code[i - 1] : '';
        if (prev !== ':' && prev !== '\\') {
          out += '  ';
          let k = i + 2;
          while (k < code.length && code[k] !== '\n' && code[k] !== '\r') {
            if (code[k] === '\\' && k + 1 < code.length) {
              out += '  ';
              k += 2;
              continue;
            }
            if (code[k] === quote) break;
            out += ' ';
            k++;
          }
          i = k;
          continue;
        }
      }
      if (ch === quote) {
        quote = null;
        out += ch;
        recordSig(ch);
      } else {
        out += blankStringLiterals ? (ch === '\n' || ch === '\r' ? ch : ' ') : ch;
      }
      i++;
      continue;
    }
    if (tplStack.length > 0 && tplStack[tplStack.length - 1] === 0) {
      if (ch === '\\' && i + 1 < code.length) {
        const escPair = ch + code[i + 1];
        out += blankStringLiterals ? maskKeepNl(escPair) : escPair;
        i += 2;
        continue;
      }
      if (ch === '`') {
        tplStack.pop();
        out += ch;
        recordSig('`');
        i++;
        continue;
      }
      if (ch === '$' && code[i + 1] === '{') {
        tplStack[tplStack.length - 1] = 1;
        out += '${';
        recordSig('{');
        i += 2;
        continue;
      }
      if (stripInsideStrings && ch === '/' && code[i + 1] === '*') {
        out += '  ';
        let k = i + 2;
        while (k < code.length) {
          const c = code[k];
          if (c === '\\' && k + 1 < code.length) {
            out += '  ';
            k += 2;
            continue;
          }
          if (c === '`' || (c === '$' && code[k + 1] === '{')) break;
          if (c === '*' && code[k + 1] === '/') {
            out += '  ';
            k += 2;
            break;
          }
          out += c === '\n' ? '\n' : c === '\r' ? '\r' : ' ';
          k++;
        }
        i = k;
        continue;
      }
      if (stripInsideStrings && ch === '/' && code[i + 1] === '/') {
        const prev = i > 0 ? code[i - 1] : '';
        if (prev !== ':' && prev !== '\\') {
          out += '  ';
          let k = i + 2;
          while (k < code.length && code[k] !== '\n' && code[k] !== '\r') {
            if (code[k] === '\\' && k + 1 < code.length) {
              out += '  ';
              k += 2;
              continue;
            }
            if (code[k] === '`' || (code[k] === '$' && code[k + 1] === '{')) break;
            out += ' ';
            k++;
          }
          i = k;
          continue;
        }
      }
      out += blankStringLiterals ? (ch === '\n' || ch === '\r' ? ch : ' ') : ch;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '`') {
      tplStack.push(0);
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      const slice = end >= 0 ? code.slice(i, end + 2) : code.slice(i);
      out += maskKeepNl(slice);
      i = end >= 0 ? end + 2 : code.length;
      continue;
    }
    if (ch === '/' && code[i + 1] === '/') {
      const prev = i > 0 ? code[i - 1] : '';
      if (prev !== ':' && prev !== '\\') {
        const nl = code.indexOf('\n', i + 2);
        if (nl < 0) break;
        i = nl;
        continue;
      }
    }
    if (ch === '/' && code[i + 1] !== '>' && canPrecedeJsRegexLiteral(lastSigCh, prevSigCh, lastWord, wordPrecededByDot)) {
      const rxEnd = tryScanJsRegexLiteral(code, i);
      if (rxEnd > i) {
        out += blankStringLiterals ? ' '.repeat(rxEnd - i) : code.slice(i, rxEnd);
        recordSig('/');
        i = rxEnd;
        continue;
      }
    }
    out += ch;
    if (tplStack.length > 0) {
      if (ch === '{') tplStack[tplStack.length - 1] += 1;
      else if (ch === '}') tplStack[tplStack.length - 1] -= 1;
    }
    if (!/\s/.test(ch)) {
      if (/[A-Za-z0-9_$]/.test(ch)) {
        const startNewWord = !lastWord && /[A-Za-z_$]/.test(ch);
        const dotBefore = startNewWord ? lastSigCh === '.' : wordPrecededByDot;
        lastWord = /[A-Za-z0-9_$]/.test(lastSigCh) && lastWord ? lastWord + ch : (/[A-Za-z_$]/.test(ch) ? ch : '');
        recordSig(ch, Boolean(lastWord), dotBefore);
      } else {
        recordSig(ch);
      }
    }
    i++;
  }
  return out;
}

function transpileTsFallback(src) {
  let code = stripCommentsPreservingStrings(src);
  let impCounter = 0;
  const rewriteNamedImportList = (rawList) =>
    rawList
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item && !/^type\s+/.test(item))
      .map((item) => item.replace(/^(\w+)\s+as\s+(\w+)$/, '$1: $2'))
      .join(', ');

  // Convert ESM imports into CommonJS require() calls
  code = code.replace(/^\s*import\s+type\b[\s\S]*?;\s*$/gm, '');
  code = code.replace(/^\s*import\s+(['"])([^'"]+)\1\s*;?\s*$/gm, (_, q, modPath) => `require(${q}${modPath}${q});`);
  code = code.replace(
    /^\s*import\s+(\w+)\s*,\s*\*\s+as\s+(\w+)\s+from\s+(['"])([^'"]+)\3\s*;?\s*$/gm,
    (_, defName, nsName, q, modPath) =>
      `const ${nsName} = require(${q}${modPath}${q}); const ${defName} = ${nsName} && ${nsName}.default !== undefined ? ${nsName}.default : ${nsName};`
  );
  code = code.replace(
    /^\s*import\s+\*\s+as\s+(\w+)\s+from\s+(['"])([^'"]+)\2\s*;?\s*$/gm,
    (_, nsName, q, modPath) => `const ${nsName} = require(${q}${modPath}${q});`
  );
  code = code.replace(
    /^\s*import\s+(\w+)\s*,\s*\{([\s\S]*?)\}\s+from\s+(['"])([^'"]+)\3\s*;?\s*$/gm,
    (_, defName, named, q, modPath) => {
      const tmp = `__imp${impCounter++}`;
      const cleanNamed = rewriteNamedImportList(named);
      return `const ${tmp} = require(${q}${modPath}${q}); const ${defName} = ${tmp} && ${tmp}.default !== undefined ? ${tmp}.default : ${tmp};${cleanNamed ? ` const { ${cleanNamed} } = ${tmp};` : ''}`;
    }
  );
  code = code.replace(
    /^\s*import\s+\{([\s\S]*?)\}\s+from\s+(['"])([^'"]+)\2\s*;?\s*$/gm,
    (_, named, q, modPath) => {
      const cleanNamed = rewriteNamedImportList(named);
      return cleanNamed ? `const { ${cleanNamed} } = require(${q}${modPath}${q});` : '';
    }
  );
  code = code.replace(
    /^\s*import\s+(\w+)\s+from\s+(['"])([^'"]+)\2\s*;?\s*$/gm,
    (_, defName, q, modPath) => {
      const tmp = `__imp${impCounter++}`;
      return `const ${tmp} = require(${q}${modPath}${q}); const ${defName} = ${tmp} && ${tmp}.default !== undefined ? ${tmp}.default : ${tmp};`;
    }
  );

  // Strip interface / type declarations (supporting semicolonless multi-line or single-line TS type aliases)
  while (true) {
    const m = code.match(/(?:^|\n)\s*(?:export\s+)?(interface|type)\s+\w+/);
    if (!m || m.index === undefined) break;
    const isIface = m[1] === 'interface';
    let i = m.index + m[0].length;
    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    let angleDepth = 0;
    let strQ = null;
    let sawBrace = false;
    while (i < code.length) {
      const ch = code[i];
      if (strQ) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === strQ) strQ = null;
        i++;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        strQ = ch;
        i++;
        continue;
      }
      if (ch === '=' && code[i + 1] === '>') {
        i += 2;
        continue;
      }
      if (ch === '{') {
        braceDepth++;
        sawBrace = true;
      } else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        if (isIface && sawBrace && braceDepth === 0) {
          i++;
          break;
        }
      } else if (!isIface) {
        if (ch === '(') parenDepth++;
        else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
        else if (ch === '[') bracketDepth++;
        else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
        else if (ch === '<') angleDepth++;
        else if (ch === '>') angleDepth = Math.max(0, angleDepth - 1);
        else if (ch === ';' && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0 && angleDepth === 0) {
          i++;
          break;
        } else if (ch === '\n' && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0 && angleDepth === 0) {
          const curLine = code.slice(m.index, i).trimEnd();
          const rest = code.slice(i + 1);
          const nextNonEmpty = rest.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() || '';
          const endsWithCont = /[=|&,:?]$|\b(?:extends|infer)$/.test(curLine);
          const nextIsCont = /^[|&?:]/.test(nextNonEmpty);
          if (!endsWithCont && !nextIsCont) {
            i++;
            break;
          }
        }
      }
      i++;
    }
    code = code.slice(0, m.index) + (m[0].startsWith('\n') ? '\n' : '') + code.slice(i);
  }

  // Strip variable type annotations (`const|let|var NAME: Type =`) without breaking `=>` or `{ k: v }`
  {
    let result = '';
    let pos = 0;
    const declRe = /\b(?:export\s+)?(const|let|var)\s+(\w+)\s*:/g;
    let dm;
    while ((dm = declRe.exec(code)) !== null) {
      const colonIdx = dm.index + dm[0].length - 1;
      let j = colonIdx + 1;
      let pDepth = 0;
      let bDepth = 0;
      let sDepth = 0;
      let aDepth = 0;
      let strQ = null;
      let eqIdx = -1;
      while (j < code.length) {
        const ch = code[j];
        if (strQ) {
          if (ch === '\\' && j + 1 < code.length) {
            j += 2;
            continue;
          }
          if (ch === strQ) strQ = null;
          j++;
          continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
          strQ = ch;
        } else if (ch === '(') pDepth++;
        else if (ch === ')') pDepth = Math.max(0, pDepth - 1);
        else if (ch === '{') bDepth++;
        else if (ch === '}') bDepth = Math.max(0, bDepth - 1);
        else if (ch === '[') sDepth++;
        else if (ch === ']') sDepth = Math.max(0, sDepth - 1);
        else if (ch === '<') aDepth++;
        else if (ch === '>' && code[j - 1] !== '=') aDepth = Math.max(0, aDepth - 1);
        else if (ch === '=' && code[j + 1] !== '>' && pDepth === 0 && bDepth === 0 && sDepth === 0 && aDepth === 0) {
          eqIdx = j;
          break;
        } else if (ch === ';' && pDepth === 0 && bDepth === 0 && sDepth === 0) {
          break;
        }
        j++;
      }
      if (eqIdx > colonIdx) {
        result += code.slice(pos, colonIdx) + ' ';
        pos = eqIdx;
        declRe.lastIndex = eqIdx + 1;
      }
    }
    result += code.slice(pos);
    code = result;
  }

  const exportedNames = new Set();
  code = code.replace(/^\s*export\s+type\s+\{[\s\S]*?\}(?:\s+from\s+(['"])[^'"]+\1)?\s*;?\s*$/gm, '');
  code = code.replace(
    /^\s*export\s+\{([\s\S]*?)\}\s+from\s+(['"])([^'"]+)\2\s*;?\s*$/gm,
    (_, list, q, modPath) => {
      const tmp = `__exp${impCounter++}`;
      const entries = list
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && !/^type\s+/.test(s))
        .map((s) => {
          const m = s.match(/^(\w+)\s+as\s+(\w+)$/);
          return m ? `exports.${m[2]} = ${tmp}.${m[1]};` : `exports.${s} = ${tmp}.${s};`;
        });
      return `const ${tmp} = require(${q}${modPath}${q}); ${entries.join(' ')}`;
    }
  );
  code = code.replace(/^\s*export\s+\{([\s\S]*?)\}\s*;?\s*$/gm, (_, list) => {
    const entries = list
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !/^type\s+/.test(s))
      .map((s) => {
        const m = s.match(/^(\w+)\s+as\s+(\w+)$/);
        return m ? `exports.${m[2]} = ${m[1]};` : `exports.${s} = ${s};`;
      });
    return entries.join(' ');
  });
  code = code.replace(/^\s*export\s+default\s+/gm, 'exports.default = ');
  code = code.replace(/\bexport\s+(const|let|var)\s+(\w+)/g, (_, kw, name) => {
    exportedNames.add(name);
    return `${kw} ${name}`;
  });
  code = code.replace(/\bexport\s+(?:async\s+)?function\s+(\w+)/g, (full, name) => {
    exportedNames.add(name);
    return full.replace(/\bexport\s+/, '');
  });
  code = code.replace(/\bas\s+const\b/g, '');

  const exportLines = Array.from(exportedNames).map((name) => `exports.${name} = ${name};`).join(' ');
  return `${code}\n${exportLines}\n`;
}

function stripTsAndRunTimeline(projectDir) {
  const tlPath = path.join(projectDir, 'src', 'data', 'timeline.ts');
  if (!fs.existsSync(tlPath)) return null;

  let tsCompiler = null;
  let baseRequire;
  try {
    baseRequire = createRequire(path.join(projectDir, 'package.json'));
    tsCompiler = baseRequire('typescript');
  } catch {
    try {
      baseRequire = createRequire(import.meta.url);
    } catch {
      baseRequire = null;
    }
  }

  const moduleCache = new Map();
  const resolveLocalFile = (spec, fromDir) => {
    const base = path.resolve(fromDir, spec);
    const candidates = [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      `${base}.js`,
      `${base}.mjs`,
      `${base}.cjs`,
      `${base}.json`,
      path.join(base, 'index.ts'),
      path.join(base, 'index.tsx'),
      path.join(base, 'index.js'),
      path.join(base, 'index.mjs'),
      path.join(base, 'index.json'),
    ];
    if (/\.(?:mjs|cjs|js)$/i.test(spec)) {
      const stem = base.replace(/\.(?:mjs|cjs|js)$/i, '');
      candidates.push(`${stem}.ts`, `${stem}.tsx`);
    }
    for (const cand of candidates) {
      try {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
      } catch {
        // ignore stat errors
      }
    }
    return null;
  };

  const loadLocalModule = (filePath) => {
    const normKey = path.resolve(filePath);
    if (moduleCache.has(normKey)) {
      return moduleCache.get(normKey).exports;
    }
    if (path.extname(normKey).toLowerCase() === '.json') {
      const parsed = JSON.parse(fs.readFileSync(normKey, 'utf8').replace(/^\uFEFF/, ''));
      moduleCache.set(normKey, { exports: parsed });
      return parsed;
    }
    const mod = { exports: {} };
    moduleCache.set(normKey, mod);
    const src = fs.readFileSync(normKey, 'utf8');
    const jsText = tsCompiler
      ? tsCompiler.transpileModule(src, {
          compilerOptions: {
            target: tsCompiler.ScriptTarget.ES2020,
            module: tsCompiler.ModuleKind.CommonJS,
            jsx: tsCompiler.JsxEmit.React,
            esModuleInterop: true,
          },
          fileName: normKey,
        }).outputText
      : transpileTsFallback(src);

    const dir = path.dirname(normKey);
    const localRequire = (spec) => {
      if (spec.startsWith('./') || spec.startsWith('../') || path.isAbsolute(spec)) {
        const resolved = resolveLocalFile(spec, dir);
        if (resolved) return loadLocalModule(resolved);
      }
      if (baseRequire) {
        return baseRequire(spec);
      }
      throw new Error(`Cannot find module '${spec}' from '${normKey}'`);
    };
    const ctx = vm.createContext({
      module: mod,
      exports: mod.exports,
      require: localRequire,
      __filename: normKey,
      __dirname: dir,
      console,
      process,
      Buffer,
      URL,
    });
    vm.runInContext(jsText, ctx, { filename: normKey, timeout: 2000 });
    return mod.exports;
  };

  const exp = loadLocalModule(tlPath) || {};
  const scenes = Array.isArray(exp.SCENES) ? exp.SCENES : [];
  const ids = new Set();
  for (const scene of scenes) {
    const id = scene?.id;
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) {
      throw new ProjectChoicesError('SCENES 需要唯一、非空的镜头 ID');
    }
    if (id === 'credit' || id === '__global' || Object.hasOwn(Object.prototype, id)) {
      throw new ProjectChoicesError(`SCENES 不能使用保留镜头 ID '${id}'`);
    }
    ids.add(id);
  }
  const lastSceneEnd = scenes.reduce((acc, s) => Math.max(acc, Number(s?.endSec) || 0), 0);
  const rawContentDur = Number(exp.CONTENT_DURATION_SEC);
  return {
    fps: Number.isFinite(Number(exp.FPS)) ? Number(exp.FPS) : 30,
    width: Number.isFinite(Number(exp.WIDTH)) ? Number(exp.WIDTH) : 1920,
    height: Number.isFinite(Number(exp.HEIGHT)) ? Number(exp.HEIGHT) : 1080,
    contentDurationSec: Number.isFinite(rawContentDur) && rawContentDur > 0 ? rawContentDur : (lastSceneEnd > 0 ? lastSceneEnd : 60),
    creditDurationSec: Number.isFinite(Number(exp.CREDIT_DURATION_SEC)) ? Number(exp.CREDIT_DURATION_SEC) : 0,
    defaultProps: exp.DEFAULT_COMPOSITION_PROPS && typeof exp.DEFAULT_COMPOSITION_PROPS === 'object' ? exp.DEFAULT_COMPOSITION_PROPS : {},
    scenes,
    cues: Array.isArray(exp.SUBTITLE_CUES) ? exp.SUBTITLE_CUES : [],
  };
}

function sha256File(filePath) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(65536);
    let n = 0;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

const MASTER_RENDER_STATE_FILE = '.master_render_state.json';

function isPlainJsonObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function extractVideoRotationDeg(vs) {
  if (!isPlainJsonObject(vs)) return 0;
  if (Array.isArray(vs.side_data_list)) {
    const dm = vs.side_data_list.find(
      (sd) =>
        isPlainJsonObject(sd) &&
        typeof sd.side_data_type === 'string' &&
        /display\s*matrix/i.test(sd.side_data_type) &&
        Number.isFinite(Number(sd.rotation))
    );
    if (dm) return Number(dm.rotation);
    const anyRot = vs.side_data_list.find(
      (sd) => isPlainJsonObject(sd) && sd.rotation !== undefined && sd.rotation !== null && Number.isFinite(Number(sd.rotation))
    );
    if (anyRot) return Number(anyRot.rotation);
  }
  const tagRot = vs.tags?.rotate ?? vs.tags?.ROTATE;
  if (tagRot !== undefined && tagRot !== null && String(tagRot).trim() !== '' && Number.isFinite(Number(tagRot))) {
    return Number(tagRot);
  }
  return 0;
}

function resolveDisplayDimensions(vs) {
  const codedWidth = Number(vs?.width) || 0;
  const codedHeight = Number(vs?.height) || 0;
  const rotationDeg = extractVideoRotationDeg(vs);
  const mod180 = ((rotationDeg % 180) + 180) % 180;
  const swapDims = Math.abs(mod180 - 90) < 1;
  return {
    codedWidth,
    codedHeight,
    rotationDeg,
    width: swapDims ? codedHeight : codedWidth,
    height: swapDims ? codedWidth : codedHeight,
  };
}

function selectPrimaryVideoStream(streams) {
  if (!Array.isArray(streams)) return undefined;
  return streams.find((st) => st && st.codec_type === 'video' && st.disposition?.attached_pic !== 1);
}

function getMasterRenderStatePath(targetVideoPath) {
  return path.join(path.dirname(path.resolve(targetVideoPath)), MASTER_RENDER_STATE_FILE);
}

function masterStateOutputs(targetVideoPath) {
  const statePath = getMasterRenderStatePath(targetVideoPath);
  return [statePath, `${statePath}.lock`];
}

function readMasterRenderState(targetVideoPath) {
  const statePath = getMasterRenderStatePath(targetVideoPath);
  const info = fs.lstatSync(statePath, { throwIfNoEntry: false });
  if (!info) {
    return { exists: false, statePath, data: null, error: null };
  }
  if (!info.isFile() || info.nlink !== 1) {
    return { exists: true, statePath, data: null, error: `${MASTER_RENDER_STATE_FILE}: invalid or linked render state file` };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8').replace(/^\uFEFF/, ''));
    if (!isPlainJsonObject(parsed) || !isPlainJsonObject(parsed.outputs)) {
      return {
        exists: true,
        statePath,
        data: null,
        error: `${MASTER_RENDER_STATE_FILE}: invalid master render state (expected JSON object with outputs map)`,
      };
    }
    return { exists: true, statePath, data: parsed, error: null };
  } catch {
    return {
      exists: true,
      statePath,
      data: null,
      error: `${MASTER_RENDER_STATE_FILE}: corrupt/unparseable master render state`,
    };
  }
}

// 不能仅比较小写字符串。大小写敏感目录允许两部同名异大小写影片并存。
// 读取时也核对同目录硬链接，写入替换一个目录项时则保留其余硬链接的记录。
function masterOutputKeys(file, outputs, includeHardLinks) {
  const base = path.basename(file);
  const options = { bigint: true, throwIfNoEntry: false };
  const current = fs.lstatSync(file, options);
  const real = current?.isFile() ? fs.realpathSync.native(file) : null;
  return Object.keys(outputs).filter((name) => {
    if (name === base) return true;
    if (!real || /[\x00-\x1f/\\:]/.test(name) || !/\.(?:mp4|webm)$/i.test(name)) return false;
    const other = path.join(path.dirname(file), name);
    const info = fs.lstatSync(other, options);
    if (!info?.isFile()) return false;
    if (fs.realpathSync.native(other) === real) return true;
    return (includeHardLinks || current.nlink === 1n) && current.ino !== 0n &&
      current.dev === info.dev && current.ino === info.ino;
  });
}

function readMasterOutput(file) {
  const state = readMasterRenderState(file);
  if (!state.data) return state;
  const { outputs } = state.data;
  const keys = masterOutputKeys(file, outputs, true);
  if (keys.length > 1) return { ...state, error: `${MASTER_RENDER_STATE_FILE}: ambiguous master video records; re-run render` };
  if (!keys.length) return state;
  const [key] = keys;
  const record = outputs[key];
  if (!isPlainJsonObject(record) || (record.fileName !== undefined && record.fileName !== key)) {
    return { ...state, error: `${MASTER_RENDER_STATE_FILE}: inconsistent master file name or record` };
  }
  return { ...state, record };
}

function readMaxStateTimestampMs(filePath) {
  let maxMs = 0;
  try {
    if (!filePath || !fs.statSync(filePath, { throwIfNoEntry: false })?.isFile()) return 0;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    if (isPlainJsonObject(parsed)) {
      if (typeof parsed.updatedAtMs === 'number' && Number.isFinite(parsed.updatedAtMs)) {
        maxMs = Math.max(maxMs, parsed.updatedAtMs);
      }
      if (isPlainJsonObject(parsed.outputs)) {
        for (const rec of Object.values(parsed.outputs)) {
          if (isPlainJsonObject(rec) && typeof rec.updatedAtMs === 'number' && Number.isFinite(rec.updatedAtMs)) {
            maxMs = Math.max(maxMs, rec.updatedAtMs);
          }
        }
      }
    }
  } catch {
    return 0;
  }
  return maxMs;
}

function nextMonotonicStateMs(peerPaths = []) {
  let maxFound = 0;
  for (const fp of peerPaths) {
    maxFound = Math.max(maxFound, readMaxStateTimestampMs(fp));
  }
  return Math.max(Date.now(), maxFound + 1);
}

const FLASH_AUDIT_POLICY_VERSION = 2;

function sleepSyncMs(ms) {
  try {
    const sab = new SharedArrayBuffer(4);
    Atomics.wait(new Int32Array(sab), 0, 0, Math.max(1, ms));
  } catch {
    const end = Date.now() + Math.max(1, ms);
    while (Date.now() < end) {
      // spin fallback
    }
  }
}

function renameFileSyncWithRetry(src, dest, maxAttempts = 6) {
  let lastErr = null;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      lastErr = err;
      const code = err?.code;
      if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') && i + 1 < maxAttempts) {
        sleepSyncMs(15 * (i + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function withFileLockSync(lockPath, fn, { timeoutMs = 15000, staleMs = 30000 } = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let fd = null;
  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, `${process.pid}\n${Date.now()}\n`, 'utf8');
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        const st = fs.statSync(lockPath, { throwIfNoEntry: false });
        if (st && Date.now() - st.mtimeMs > staleMs) {
          fs.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        // ignore race during stale check
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out acquiring state lock: ${path.basename(lockPath)}`);
      }
      sleepSyncMs(20);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
    try { fs.rmSync(lockPath, { force: true }); } catch { /* ignore */ }
  }
}

function writeMasterRenderStateEntry(targetVideoPath, entry) {
  const absTarget = path.resolve(targetVideoPath);
  const statePath = getMasterRenderStatePath(absTarget);
  const lockPath = `${statePath}.lock`;
  const fileName = path.basename(absTarget);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  return withFileLockSync(lockPath, () => {
    let outputs = {};
    const existing = readMasterRenderState(absTarget);
    if (existing.exists && existing.data?.outputs) {
      outputs = { ...existing.data.outputs };
      for (const name of masterOutputKeys(absTarget, outputs, false)) {
        if (name !== fileName) delete outputs[name];
      }
    }
    const peerPaths = [statePath];
    if (typeof entry?.compId === 'string' && entry.compId.trim().length > 0) {
      peerPaths.push(path.join(path.dirname(absTarget), `.segments_${entry.compId}`, 'segments_state.json'));
    }
    const nowMs = nextMonotonicStateMs(peerPaths);
    const nowIso = new Date(nowMs).toISOString();
    outputs[fileName] = {
      ...entry,
      fileName,
      updatedAtMs: nowMs,
      updatedAtIso: nowIso,
    };
    const payload = {
      version: resolveRuntimePluginVersion(),
      outputs,
      updatedAtMs: nowMs,
      updatedAtIso: nowIso,
    };
    const stagePath = `${statePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(stagePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
      renameFileSyncWithRetry(stagePath, statePath);
    } finally {
      fs.rmSync(stagePath, { force: true });
    }
    return statePath;
  });
}

const LOCAL_DEP_CODE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts',
  '.css', '.scss', '.sass', '.less',
]);
const LOCAL_DEP_TRY_EXTS = [
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts',
  '.json', '.css', '.scss', '.sass', '.less',
];

function normalizeRelPosix(projectDir, targetAbs) {
  return path.relative(projectDir, targetAbs).replace(/\\/g, '/');
}

function isPathWithinDir(rootDir, candidateAbs) {
  const resRoot = path.resolve(rootDir);
  const resCand = path.resolve(candidateAbs);
  const rel = path.relative(resRoot, resCand);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
  const parts = rel.split(/[\\/]/).filter(Boolean);
  if (parts.some((p) => INTERNAL_SKIP_DIRS.has(p.toLowerCase()))) return false;
  if (parts.length > 0 && ROOT_SKIP_DIRS.has(parts[0].toLowerCase())) return false;
  try {
    const realRoot = fs.realpathSync(resRoot);
    const realCand = fs.realpathSync(resCand);
    const realRel = path.relative(realRoot, realCand);
    if (realRel === '' || realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) return false;
  } catch {
    return false;
  }
  return true;
}

function isPathWithinProjectDir(projectDir, candidateAbs) {
  return isPathWithinDir(projectDir, candidateAbs);
}

/** Check containment within a data/stems directory (ignores ROOT_SKIP_DIRS and works for missing paths before realpath). */
function isPathContainedInDataDir(rootDir, candidateAbs) {
  const resRoot = path.resolve(rootDir);
  const resCand = path.resolve(candidateAbs);
  const rel = path.relative(resRoot, resCand);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
  const parts = rel.split(/[\\/]/).filter(Boolean);
  if (parts.some((p) => p === '.git' || p.toLowerCase() === 'node_modules')) return false;
  return true;
}

/** Check raw containment within projectDir (allowing out/ and scratch/, blocking traversal or VCS internals). */
function isAssetContainedInProjectDir(projectDir, candidateAbs) {
  const resRoot = path.resolve(projectDir);
  const resCand = path.resolve(candidateAbs);
  const rel = path.relative(resRoot, resCand);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
  const parts = rel.split(/[\\/]/).filter(Boolean);
  if (parts.some((p) => p === '.git' || p.toLowerCase() === 'node_modules')) return false;
  try {
    const realRoot = fs.realpathSync(resRoot);
    const realCand = fs.realpathSync(resCand);
    const realRel = path.relative(realRoot, realCand);
    return realRel !== '' && realRel !== '..' && !realRel.startsWith(`..${path.sep}`) && !path.isAbsolute(realRel);
  } catch {
    return false;
  }
}

function isPathWithinAllowedRoots(allowedRoots, candidateAbs) {
  const roots = Array.isArray(allowedRoots) ? allowedRoots : [allowedRoots];
  return roots.some((rootDir) => rootDir && isPathWithinDir(rootDir, candidateAbs));
}

function getExtraRootsForFile(projectDir, fileAbs) {
  if (!fileAbs || isPathWithinProjectDir(projectDir, fileAbs)) return [];
  const dir = path.dirname(path.resolve(fileAbs));
  return path.dirname(dir) !== dir ? [dir] : [];
}

function resolveProjectEntryInfo(projectDir, flags = {}) {
  const entryChk = validateNonEmptyStringFlag(flags, 'entry');
  if (!entryChk.ok) {
    throw new ProjectChoicesError(entryChk.error);
  }
  const resProj = path.resolve(projectDir);
  const rawFlag = entryChk.value;
  let entryRel;
  let candidateAbs;
  if (rawFlag) {
    candidateAbs = path.isAbsolute(rawFlag) ? path.resolve(rawFlag) : path.resolve(resProj, rawFlag);
    const rel = path.relative(resProj, candidateAbs).replace(/\\/g, '/');
    if (rel && !path.isAbsolute(rel)) {
      entryRel = rel.replace(/^\.\//, '');
    } else {
      entryRel = rawFlag.replace(/\\/g, '/').replace(/^\.\//, '');
    }
  } else {
    const detected = ['src/index.ts', 'src/index.tsx', 'src/index.js', 'src/index.jsx']
      .find((cand) => fs.statSync(path.join(resProj, cand), { throwIfNoEntry: false })?.isFile());
    entryRel = detected || 'src/index.ts';
    candidateAbs = path.resolve(resProj, entryRel);
  }
  const existsAsFile = Boolean(fs.statSync(candidateAbs, { throwIfNoEntry: false })?.isFile());
  const resolvedAbs = existsAsFile && (Boolean(rawFlag) || isPathWithinProjectDir(resProj, candidateAbs)) ? candidateAbs : null;
  const entryHash = resolvedAbs ? sha256File(resolvedAbs) : null;
  return {
    entryRel,
    entryAbs: resolvedAbs,
    entryHash,
  };
}

function resolveRelativeImportTarget(fromFileAbs, rawSpec, allowedRoots) {
  const cleanSpec = String(rawSpec || '').split(/[?#]/)[0].trim();
  if (!cleanSpec) return null;
  const isExplicitRel = cleanSpec.startsWith('./') || cleanSpec.startsWith('../') || cleanSpec === '.' || cleanSpec === '..';
  if (!isExplicitRel) return null;
  const fromDir = path.dirname(fromFileAbs);
  const baseAbs = path.resolve(fromDir, cleanSpec);
  const candidates = [baseAbs];
  const baseExt = path.extname(baseAbs).toLowerCase();
  if (/\.(?:mjs|cjs|js|jsx)$/i.test(baseAbs)) {
    const stem = baseAbs.slice(0, -baseExt.length);
    const alts = baseExt === '.js' ? ['.ts', '.tsx']
      : baseExt === '.jsx' ? ['.tsx']
        : baseExt === '.mjs' ? ['.mts']
          : ['.cts'];
    for (const alt of alts) candidates.push(`${stem}${alt}`);
  }
  // Support dotted extensionless basenames such as './tools.core' -> './tools.core.ts' or './dir.v1/index.ts'
  if (!baseExt || !LOCAL_DEP_TRY_EXTS.includes(baseExt)) {
    for (const ext of LOCAL_DEP_TRY_EXTS) candidates.push(`${baseAbs}${ext}`);
    for (const ext of LOCAL_DEP_TRY_EXTS) candidates.push(path.join(baseAbs, `index${ext}`));
  }
  for (const cand of candidates) {
    const st = fs.statSync(cand, { throwIfNoEntry: false });
    if (st?.isFile() && isPathWithinAllowedRoots(allowedRoots, cand)) {
      return path.resolve(cand);
    }
  }
  return null;
}

function stripCssCommentsNode(src, allowLineComments = false) {
  let out = '';
  let i = 0;
  let quote = '';
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) {
        out += src[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : src[i] === '\r' ? '\r' : ' ';
        i += 1;
      }
      if (i < src.length) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    if (allowLineComments && ch === '/' && next === '/') {
      const prev = i > 0 ? src[i - 1] : '';
      if (prev !== ':' && prev !== '(') {
        out += '  ';
        i += 2;
        while (i < src.length && src[i] !== '\n' && src[i] !== '\r') {
          out += ' ';
          i += 1;
        }
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function tokenizeJsForImportScan(rawSrc) {
  const tokens = [];
  let i = 0;
  const tplStack = [];
  let lastSig = '';
  let prevSig = '';
  let lastWord = '';
  let wordAfterDot = false;
  let buildingWord = false;
  const pushSig = (ch) => {
    prevSig = lastSig;
    lastSig = ch;
  };
  const scanQuotedString = (quoteCh, startIdx) => {
    let k = startIdx + 1;
    let val = '';
    while (k < rawSrc.length) {
      const c = rawSrc[k];
      if (c === '\\' && k + 1 < rawSrc.length) {
        const nxt = rawSrc[k + 1];
        if (nxt === 'n') val += '\n';
        else if (nxt === 'r') val += '\r';
        else if (nxt === 't') val += '\t';
        else val += nxt;
        k += 2;
        continue;
      }
      if (c === quoteCh) return { val, nextIdx: k + 1, closed: true };
      if (c === '\n' || c === '\r') return { val, nextIdx: k, closed: false };
      val += c;
      k += 1;
    }
    return { val, nextIdx: k, closed: false };
  };
  while (i < rawSrc.length) {
    const ch = rawSrc[i];
    const next = rawSrc[i + 1];
    if (tplStack.length > 0 && tplStack[tplStack.length - 1].braceDepth === 0) {
      const topTpl = tplStack[tplStack.length - 1];
      if (ch === '\\' && i + 1 < rawSrc.length) {
        const nxt = rawSrc[i + 1];
        if (!topTpl.hasExpr) {
          if (nxt === 'n') topTpl.rawText += '\n';
          else if (nxt === 'r') topTpl.rawText += '\r';
          else if (nxt === 't') topTpl.rawText += '\t';
          else topTpl.rawText += nxt;
        }
        i += 2;
        continue;
      }
      if (ch === '`') {
        const finished = tplStack.pop();
        if (!finished.hasExpr) {
          tokens.push({ kind: 'tpl', value: finished.rawText });
        } else {
          tokens.push({ kind: 'tpl_end', value: '' });
        }
        pushSig('0');
        lastWord = '';
        wordAfterDot = false;
        buildingWord = false;
        i += 1;
        continue;
      }
      if (ch === '$' && next === '{') {
        topTpl.hasExpr = true;
        topTpl.braceDepth = 1;
        tokens.push({ kind: 'punct', value: '${' });
        pushSig('{');
        lastWord = '';
        wordAfterDot = false;
        buildingWord = false;
        i += 2;
        continue;
      }
      if (!topTpl.hasExpr) topTpl.rawText += ch;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      buildingWord = false;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      buildingWord = false;
      i += 2;
      while (i < rawSrc.length && !(rawSrc[i] === '*' && rawSrc[i + 1] === '/')) i += 1;
      i = Math.min(rawSrc.length, i + 2);
      continue;
    }
    if (ch === '/' && next === '/') {
      buildingWord = false;
      i += 2;
      while (i < rawSrc.length && rawSrc[i] !== '\n' && rawSrc[i] !== '\r') i += 1;
      continue;
    }
    if (ch === '/' && canPrecedeJsRegexLiteral(lastSig, prevSig, lastWord, wordAfterDot)) {
      const endRe = tryScanJsRegexLiteral(rawSrc, i);
      if (endRe > i) {
        tokens.push({ kind: 'regex', value: rawSrc.slice(i, endRe) });
        prevSig = '';
        lastSig = '0';
        lastWord = '';
        wordAfterDot = false;
        buildingWord = false;
        i = endRe;
        continue;
      }
    }
    if (ch === '\'' || ch === '"') {
      const res = scanQuotedString(ch, i);
      tokens.push({ kind: 'str', value: res.val });
      pushSig('0');
      lastWord = '';
      wordAfterDot = false;
      buildingWord = false;
      i = res.nextIdx;
      continue;
    }
    if (ch === '`') {
      tplStack.push({ braceDepth: 0, hasExpr: false, rawText: '' });
      i += 1;
      continue;
    }
    if (tplStack.length > 0) {
      if (ch === '{') tplStack[tplStack.length - 1].braceDepth += 1;
      else if (ch === '}') {
        tplStack[tplStack.length - 1].braceDepth -= 1;
        if (tplStack[tplStack.length - 1].braceDepth === 0) {
          tokens.push({ kind: 'punct', value: '}' });
          pushSig('}');
          lastWord = '';
          wordAfterDot = false;
          buildingWord = false;
          i += 1;
          continue;
        }
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < rawSrc.length && /[A-Za-z0-9_$]/.test(rawSrc[end])) end += 1;
      const word = rawSrc.slice(i, end);
      tokens.push({ kind: 'id', value: word });
      wordAfterDot = lastSig === '.';
      lastWord = word;
      buildingWord = false;
      pushSig(word[word.length - 1]);
      i = end;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let end = i + 1;
      while (end < rawSrc.length && /[A-Za-z0-9_.]/.test(rawSrc[end])) end += 1;
      tokens.push({ kind: 'num', value: rawSrc.slice(i, end) });
      pushSig('0');
      lastWord = '';
      wordAfterDot = false;
      buildingWord = false;
      i = end;
      continue;
    }
    tokens.push({ kind: 'punct', value: ch });
    if (ch !== '.') lastWord = '';
    wordAfterDot = false;
    buildingWord = false;
    pushSig(ch);
    i += 1;
  }
  return tokens;
}

function extractCssRelativeSpecsNode(rawCss, allowLineComments = false) {
  const clean = stripCssCommentsNode(rawCss, allowLineComments);
  const specs = new Set();
  const isCssRelSpec = (val) =>
    Boolean(val) &&
    !val.startsWith('#') &&
    !val.startsWith('/') &&
    !val.startsWith('\\') &&
    !val.startsWith('~') &&
    !/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/|var\(|env\()/i.test(val);
  const addCssSpec = (val) => {
    const trimmed = String(val || '').trim();
    if (isCssRelSpec(trimmed)) {
      specs.add(trimmed.startsWith('.') ? trimmed : `./${trimmed}`);
    }
  };
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === '\'' || ch === '"') {
      i += 1;
      while (i < clean.length) {
        if (clean[i] === '\\') { i += 2; continue; }
        if (clean[i] === ch) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (ch === '@' && clean.slice(i, i + 7).toLowerCase() === '@import' && !/[A-Za-z0-9_-]/.test(clean[i + 7] || '')) {
      let j = i + 7;
      while (j < clean.length && /\s/.test(clean[j])) j += 1;
      if (clean.slice(j, j + 3).toLowerCase() === 'url' && /^\s*\(/.test(clean.slice(j + 3))) {
        const parenOpen = clean.indexOf('(', j + 3);
        const closeM = clean.slice(parenOpen + 1).match(/^\s*(?:(['"])([^'"\r\n]+)\1|([^'")\s\r\n]+))\s*\)/);
        if (closeM) {
          addCssSpec(closeM[2] ?? closeM[3] ?? '');
          i = parenOpen + 1 + closeM[0].length;
          continue;
        }
      } else if (clean[j] === '\'' || clean[j] === '"') {
        const q = clean[j];
        let k = j + 1;
        let val = '';
        while (k < clean.length && clean[k] !== q && clean[k] !== '\r' && clean[k] !== '\n') {
          if (clean[k] === '\\' && k + 1 < clean.length) { val += clean[k + 1]; k += 2; continue; }
          val += clean[k];
          k += 1;
        }
        if (clean[k] === q) {
          addCssSpec(val);
          i = k + 1;
          continue;
        }
      }
    }
    if ((ch === 'u' || ch === 'U') && clean.slice(i, i + 3).toLowerCase() === 'url') {
      const prev = i > 0 ? clean[i - 1] : '';
      if (!/[A-Za-z0-9_-]/.test(prev)) {
        const rest = clean.slice(i + 3);
        const um = rest.match(/^\s*\(\s*(?:(['"])([^'"\r\n]+)\1|([^'")\s\r\n]+))\s*\)/);
        if (um) {
          addCssSpec(um[2] ?? um[3] ?? '');
          i += 3 + um[0].length;
          continue;
        }
      }
    }
    i += 1;
  }
  return [...specs];
}

function extractJsTsRelativeSpecsNode(rawSource) {
  const specs = new Set();
  const addRelSpec = (val) => {
    const trimmed = String(val || '').trim();
    if (trimmed.startsWith('./') || trimmed.startsWith('../') || trimmed === '.' || trimmed === '..') {
      specs.add(trimmed);
    }
  };
  const tokens = tokenizeJsForImportScan(rawSource);
  const skipBraced = (idx) => {
    let depth = 0;
    let j = idx;
    while (j < tokens.length) {
      if (tokens[j].kind === 'punct' && (tokens[j].value === '{' || tokens[j].value === '${')) depth += 1;
      else if (tokens[j].kind === 'punct' && tokens[j].value === '}') {
        depth -= 1;
        if (depth <= 0) return j + 1;
      }
      j += 1;
    }
    return j;
  };
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.kind !== 'id') continue;
    const prev = tokens[i - 1];
    const isPropAfterDot = prev?.kind === 'punct' && prev.value === '.';
    const nextIsColon = tokens[i + 1]?.kind === 'punct' && tokens[i + 1].value === ':';
    if (isPropAfterDot || nextIsColon) continue;

    if (tok.value === 'import') {
      let j = i + 1;
      if (tokens[j]?.kind === 'punct' && tokens[j].value === '.') continue;
      if (tokens[j]?.kind === 'punct' && tokens[j].value === '(') {
        const arg = tokens[j + 1];
        const after = tokens[j + 2];
        if ((arg?.kind === 'str' || arg?.kind === 'tpl') &&
            after?.kind === 'punct' && (after.value === ')' || after.value === ',')) {
          addRelSpec(arg.value);
        }
        continue;
      }
      if (
        tokens[j]?.kind === 'id' &&
        tokens[j].value === 'type' &&
        tokens[j + 1] &&
        !(tokens[j + 1].kind === 'id' && tokens[j + 1].value === 'from') &&
        !(tokens[j + 1].kind === 'punct' && tokens[j + 1].value === ',')
      ) {
        j += 1;
      }
      if (tokens[j]?.kind === 'str') {
        addRelSpec(tokens[j].value);
        continue;
      }
      if (tokens[j]?.kind === 'id' && tokens[j].value !== 'from') {
        j += 1;
        if (tokens[j]?.kind === 'punct' && tokens[j].value === ',') j += 1;
      }
      if (tokens[j]?.kind === 'punct' && tokens[j].value === '*') {
        j += 1;
        if (tokens[j]?.kind === 'id' && tokens[j].value === 'as' && tokens[j + 1]?.kind === 'id') j += 2;
      } else if (tokens[j]?.kind === 'punct' && tokens[j].value === '{') {
        j = skipBraced(j);
      }
      if (tokens[j]?.kind === 'id' && tokens[j].value === 'from' && tokens[j + 1]?.kind === 'str') {
        addRelSpec(tokens[j + 1].value);
      }
      continue;
    }

    if (tok.value === 'export') {
      let j = i + 1;
      if (tokens[j]?.kind === 'id' && tokens[j].value === 'type') j += 1;
      if (tokens[j]?.kind === 'punct' && tokens[j].value === '*') {
        j += 1;
        if (tokens[j]?.kind === 'id' && tokens[j].value === 'as' && tokens[j + 1]?.kind === 'id') j += 2;
      } else if (tokens[j]?.kind === 'punct' && tokens[j].value === '{') {
        j = skipBraced(j);
      } else {
        continue;
      }
      if (tokens[j]?.kind === 'id' && tokens[j].value === 'from' && tokens[j + 1]?.kind === 'str') {
        addRelSpec(tokens[j + 1].value);
      }
      continue;
    }

    if (tok.value === 'require') {
      if (prev?.kind === 'id' && prev.value === 'function') continue;
      let argStart = i + 1;
      if (
        tokens[argStart]?.kind === 'punct' && tokens[argStart].value === '.' &&
        tokens[argStart + 1]?.kind === 'id' && tokens[argStart + 1].value === 'resolve'
      ) {
        argStart += 2;
      }
      if (tokens[argStart]?.kind === 'punct' && tokens[argStart].value === '(') {
        const arg = tokens[argStart + 1];
        const close = tokens[argStart + 2];
        if ((arg?.kind === 'str' || arg?.kind === 'tpl') && close?.kind === 'punct' && close.value === ')') {
          addRelSpec(arg.value);
        }
      }
      continue;
    }

    if (tok.value === 'new') {
      if (
        tokens[i + 1]?.kind === 'id' && tokens[i + 1].value === 'URL' &&
        tokens[i + 2]?.kind === 'punct' && tokens[i + 2].value === '(' &&
        (tokens[i + 3]?.kind === 'str' || tokens[i + 3]?.kind === 'tpl') &&
        tokens[i + 4]?.kind === 'punct' && tokens[i + 4].value === ',' &&
        tokens[i + 5]?.kind === 'id' && tokens[i + 5].value === 'import' &&
        tokens[i + 6]?.kind === 'punct' && tokens[i + 6].value === '.' &&
        tokens[i + 7]?.kind === 'id' && tokens[i + 7].value === 'meta' &&
        tokens[i + 8]?.kind === 'punct' && tokens[i + 8].value === '.' &&
        tokens[i + 9]?.kind === 'id' && tokens[i + 9].value === 'url' &&
        tokens[i + 10]?.kind === 'punct' && tokens[i + 10].value === ')'
      ) {
        addRelSpec(tokens[i + 3].value);
      }
    }
  }
  return [...specs];
}

function extractRelativeImportSpecs(fileAbs, rawSource) {
  const ext = path.extname(fileAbs).toLowerCase();
  if (ext === '.css' || ext === '.scss' || ext === '.sass' || ext === '.less') {
    return extractCssRelativeSpecsNode(rawSource, ext !== '.css');
  }
  return extractJsTsRelativeSpecsNode(rawSource);
}

function collectLocalImportedFiles(projectDir, seedFiles = [], { maxFiles = seedFiles.length + 2000, extraAllowedRoots = [] } = {}) {
  const resProj = path.resolve(projectDir);
  const allowedRoots = [resProj];
  for (const r of extraAllowedRoots) {
    if (!r) continue;
    const resR = path.resolve(r);
    if (path.dirname(resR) !== resR) allowedRoots.push(resR);
  }
  const visited = new Map();
  const queue = [];
  const enqueue = (absFile) => {
    if (visited.size >= maxFiles) return;
    if (!absFile) return;
    const resAbs = path.resolve(absFile);
    if (!isPathWithinAllowedRoots(allowedRoots, resAbs)) return;
    if (!fs.statSync(resAbs, { throwIfNoEntry: false })?.isFile()) return;
    const key = normalizeFsPathCompare(resAbs);
    if (visited.has(key)) return;
    visited.set(key, resAbs);
    queue.push(resAbs);
  };
  for (const s of seedFiles) enqueue(s);

  let idx = 0;
  while (idx < queue.length && visited.size < maxFiles) {
    const cur = queue[idx++];
    const ext = path.extname(cur).toLowerCase();
    if (!LOCAL_DEP_CODE_EXTS.has(ext)) continue;
    let rawSrc = '';
    try {
      rawSrc = fs.readFileSync(cur, 'utf8');
    } catch {
      continue;
    }
    const specs = extractRelativeImportSpecs(cur, rawSrc);
    for (const sp of specs) {
      const resolved = resolveRelativeImportTarget(cur, sp, allowedRoots);
      if (resolved) enqueue(resolved);
    }
  }
  return [...visited.values()];
}

// 两个 QA 脚本均可独立复制。保留逻辑路径，按真实目录检查越界和当前递归链上的环。
function collectRenderInputs(projectDir, dir, skipDirs) {
  const files = [];
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) return files;
  const root = fs.realpathSync.native(projectDir);
  const ancestors = new Set();
  const visit = (file, entry) => {
    const real = fs.realpathSync.native(file);
    const rel = path.relative(root, real);
    if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep) ||
        rel.split(path.sep).some((part) => skipDirs.has(part.toLowerCase()))) {
      throw new Error(`Render input outside allowed project directories: ${file}`);
    }
    const stat = entry?.isDirectory() ? entry : fs.statSync(file);
    if (stat.isFile()) {
      files.push(file);
      return;
    }
    if (!stat.isDirectory() || ancestors.has(real)) {
      throw new Error(`Invalid or cyclic render input: ${file}`);
    }
    ancestors.add(real);
    for (const child of fs.readdirSync(file, { withFileTypes: true })) {
      const next = path.join(file, child.name);
      if (child.isFile()) files.push(next);
      else if ((child.isDirectory() || child.isSymbolicLink()) && !skipDirs.has(child.name.toLowerCase())) visit(next, child);
    }
    ancestors.delete(real);
  };
  visit(dir);
  return files;
}

function computeProjectAssetHash(projectDir, entryRel = null, inputs) {
  const h = crypto.createHash('sha256');
  const resProj = path.resolve(projectDir);
  const srcFiles = collectRenderInputs(resProj, path.join(resProj, 'src'), INTERNAL_SKIP_DIRS);
  const pubFiles = collectRenderInputs(resProj, path.join(resProj, 'public'), INTERNAL_SKIP_DIRS);
  const seedFiles = [...srcFiles];
  let extraAllowedRoots = [];
  if (typeof entryRel === 'string' && entryRel.trim().length > 0) {
    const entryAbs = path.resolve(resProj, entryRel.trim());
    if (fs.statSync(entryAbs, { throwIfNoEntry: false })?.isFile()) {
      seedFiles.push(entryAbs);
      extraAllowedRoots = getExtraRootsForFile(resProj, entryAbs);
    }
  }
  const depFiles = collectLocalImportedFiles(resProj, seedFiles, { extraAllowedRoots });
  const rootConfigFiles = [
    'remotion.config.ts',
    'remotion.config.js',
    'remotion.config.mjs',
    'remotion.config.cjs',
    'tsconfig.json',
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
  ]
    .map((name) => path.join(resProj, name))
    .filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());

  const byNorm = new Map();
  for (const fp of [...srcFiles, ...pubFiles, ...depFiles, ...rootConfigFiles]) {
    const resFp = path.resolve(fp);
    const key = normalizeFsPathCompare(resFp);
    if (!byNorm.has(key)) byNorm.set(key, resFp);
  }
  const files = [...byNorm.values()].sort((a, b) => normalizeRelPosix(resProj, a).localeCompare(normalizeRelPosix(resProj, b), 'en'));
  for (const fp of files) {
    const rel = normalizeRelPosix(resProj, fp);
    const st = fs.statSync(fp);
    h.update(`${rel}:${st.size}:`);
    const fileHash = sha256File(fp);
    inputs?.push([rel, fileHash]);
    h.update(fileHash);
    h.update('\n');
  }
  return h.digest('hex').slice(0, 16);
}

function parseBoolFlag(val) {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'boolean') return val;
  const s = String(val).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true;
  if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
  return undefined;
}

function parsePropsInput(flags) {
  const raw = flags.props;
  if (raw === undefined || raw === null) return {};
  if (raw === true || typeof raw !== 'string') {
    throw new Error('--props requires a JSON string or existing file path');
  }
  const trimmed = raw.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new Error('--props must not be empty');
  }
  let parsed;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    parsed = JSON.parse(trimmed);
  } else {
    const abs = path.resolve(trimmed);
    if (!fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`--props '${raw}' is neither valid JSON nor an existing file path`);
    }
    const fileText = fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!fileText) {
      throw new Error(`--props file is empty: ${trimmed}`);
    }
    parsed = JSON.parse(fileText);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('--props must parse to a JSON object');
  }
  return parsed;
}

function extractJsxCompositionTags(src) {
  const tags = [];
  const codeStack = [];
  const skipQuoted = (pos, q) => {
    pos++;
    while (pos < src.length) {
      if (src[pos] === '\\') { pos += 2; continue; }
      if (src[pos] === q) return pos + 1;
      pos++;
    }
    return src.length;
  };
  const skipAngleTypeArgs = (pos) => {
    let depth = 0;
    let gQuote = null;
    for (let g = pos; g < src.length; g++) {
      const c = src[g];
      if (gQuote) {
        if (c === '\\') { g++; continue; }
        if (c === gQuote) gQuote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') { gQuote = c; continue; }
      if (c === '<') depth++;
      else if (c === '>') {
        if (g > pos && src[g - 1] === '=') continue;
        depth--;
        if (depth === 0) return g + 1;
      }
    }
    return -1;
  };
  let lastSigCh = '';
  let prevSigCh = '';
  let lastWord = '';
  let wordPrecededByDot = false;
  const recordSig = (ch, wordPart = false, dotBeforeWord = false) => {
    prevSigCh = lastSigCh;
    lastSigCh = ch;
    if (!wordPart) { lastWord = ''; wordPrecededByDot = false; }
    else wordPrecededByDot = dotBeforeWord;
  };
  let i = 0;
  while (i < src.length) {
    const top = codeStack[codeStack.length - 1];
    if (top === '`') {
      if (src[i] === '\\') { i += 2; continue; }
      if (src[i] === '`') { codeStack.pop(); recordSig('`'); i++; continue; }
      if (src[i] === '$' && src[i + 1] === '{') { codeStack.push('${'); recordSig('{'); i += 2; continue; }
      i++;
      continue;
    }
    const ch = src[i];
    if (ch === '"' || ch === "'") { i = skipQuoted(i, ch); recordSig(ch); continue; }
    if (ch === '`') { codeStack.push('`'); i++; continue; }
    if (ch === '{') { codeStack.push('{'); recordSig('{'); i++; continue; }
    if (ch === '}' && (top === '{' || top === '${')) { codeStack.pop(); recordSig('}'); i++; continue; }
    if (ch === '/' && src[i + 1] !== '*' && src[i + 1] !== '/' && src[i + 1] !== '>' && canPrecedeJsRegexLiteral(lastSigCh, prevSigCh, lastWord, wordPrecededByDot)) {
      const rxEnd = tryScanJsRegexLiteral(src, i);
      if (rxEnd > i) { recordSig('/'); i = rxEnd; continue; }
    }
    if (ch === '<' && src.startsWith('<Composition', i)) {
      let bodyStart = i + 12;
      if (src[bodyStart] === '<') {
        const afterGenerics = skipAngleTypeArgs(bodyStart);
        if (afterGenerics < 0) { i += 12; recordSig('<'); continue; }
        bodyStart = afterGenerics;
      }
      const nextCh = src[bodyStart];
      if (nextCh === '/' || nextCh === '>' || /\s/.test(nextCh || '')) {
        const attrStack = [];
        let aLastSig = '';
        let aPrevSig = '';
        let aLastWord = '';
        let aWordDot = false;
        const recAttrSig = (ch, wordPart = false, dotBefore = false) => {
          aPrevSig = aLastSig;
          aLastSig = ch;
          if (!wordPart) { aLastWord = ''; aWordDot = false; }
          else aWordDot = dotBefore;
        };
        let j = bodyStart;
        while (j < src.length) {
          const aTop = attrStack[attrStack.length - 1];
          const c = src[j];
          if (aTop === '"' || aTop === "'") {
            if (c === '\\') { j += 2; continue; }
            if (c === aTop) {
              attrStack.pop();
              recAttrSig(c);
            }
            j++;
            continue;
          }
          if (aTop === '`') {
            if (c === '\\') { j += 2; continue; }
            if (c === '`') {
              attrStack.pop();
              recAttrSig('`');
              j++;
              continue;
            }
            if (c === '$' && src[j + 1] === '{') {
              attrStack.push('${');
              recAttrSig('{');
              j += 2;
              continue;
            }
            j++;
            continue;
          }
          if (attrStack.length > 0) {
            if (c === '/' && src[j + 1] === '*') {
              const end = src.indexOf('*/', j + 2);
              j = end >= 0 ? end + 2 : src.length;
              continue;
            }
            if (c === '/' && src[j + 1] === '/') {
              const nl = src.indexOf('\n', j + 2);
              j = nl >= 0 ? nl + 1 : src.length;
              continue;
            }
            if (c === '/' && src[j + 1] !== '>' && canPrecedeJsRegexLiteral(aLastSig, aPrevSig, aLastWord, aWordDot)) {
              const rxEnd = tryScanJsRegexLiteral(src, j);
              if (rxEnd > j) { recAttrSig('/'); j = rxEnd; continue; }
            }
            if (c === '"' || c === "'" || c === '`') { attrStack.push(c); j++; continue; }
            if (c === '{') { attrStack.push('{'); recAttrSig('{'); j++; continue; }
            if (c === '}') { attrStack.pop(); recAttrSig('}'); j++; continue; }
            if (!/\s/.test(c)) {
              if (/[A-Za-z0-9_$]/.test(c)) {
                const startNewWord = !aLastWord && /[A-Za-z_$]/.test(c);
                const dotBefore = startNewWord ? aLastSig === '.' : aWordDot;
                aLastWord = /[A-Za-z0-9_$]/.test(aLastSig) && aLastWord ? aLastWord + c : (/[A-Za-z_$]/.test(c) ? c : '');
                recAttrSig(c, Boolean(aLastWord), dotBefore);
              } else {
                recAttrSig(c);
              }
            }
            j++;
            continue;
          }
          if (c === '"' || c === "'") { attrStack.push(c); j++; continue; }
          if (c === '{') { attrStack.push('{'); aLastSig = '{'; aPrevSig = ''; aLastWord = ''; aWordDot = false; j++; continue; }
          if (c === '/' && src[j + 1] === '>') {
            tags.push(src.slice(bodyStart, j));
            j += 2;
            break;
          }
          if (c === '>') {
            tags.push(src.slice(bodyStart, j));
            j += 1;
            break;
          }
          j++;
        }
        recordSig('>');
        i = j;
        continue;
      }
    }
    if (!/\s/.test(ch)) {
      if (/[A-Za-z0-9_$]/.test(ch)) {
        const startNewWord = !lastWord && /[A-Za-z_$]/.test(ch);
        const dotBefore = startNewWord ? lastSigCh === '.' : wordPrecededByDot;
        lastWord = /[A-Za-z0-9_$]/.test(lastSigCh) && lastWord ? lastWord + ch : (/[A-Za-z_$]/.test(ch) ? ch : '');
        recordSig(ch, Boolean(lastWord), dotBefore);
      } else {
        recordSig(ch);
      }
    }
    i++;
  }
  return tags;
}

function readJsxAttributeList(tagBody) {
  const attrs = [];
  let i = 0;
  const skipWs = () => {
    while (i < tagBody.length && /\s/.test(tagBody[i])) i++;
  };
  const scanBalanced = (openCh, closeCh) => {
    const stack = [openCh];
    const start = i + 1;
    let sLastSig = openCh;
    let sPrevSig = '';
    let sLastWord = '';
    let sWordDot = false;
    const recScanSig = (ch, wordPart = false, dotBefore = false) => {
      sPrevSig = sLastSig;
      sLastSig = ch;
      if (!wordPart) { sLastWord = ''; sWordDot = false; }
      else sWordDot = dotBefore;
    };
    i++;
    while (i < tagBody.length && stack.length > 0) {
      const top = stack[stack.length - 1];
      const c = tagBody[i];
      if (top === '"' || top === "'") {
        if (c === '\\') { i += 2; continue; }
        if (c === top) {
          stack.pop();
          recScanSig(c);
        }
        i++;
        continue;
      }
      if (top === '`') {
        if (c === '\\') { i += 2; continue; }
        if (c === '`') { stack.pop(); recScanSig('`'); i++; continue; }
        if (c === '$' && tagBody[i + 1] === '{') { stack.push('${'); recScanSig('{'); i += 2; continue; }
        i++;
        continue;
      }
      if (c === '/' && tagBody[i + 1] === '*') {
        const end = tagBody.indexOf('*/', i + 2);
        i = end >= 0 ? end + 2 : tagBody.length;
        continue;
      }
      if (c === '/' && tagBody[i + 1] === '/') {
        const nl = tagBody.indexOf('\n', i + 2);
        i = nl >= 0 ? nl + 1 : tagBody.length;
        continue;
      }
      if (c === '/' && tagBody[i + 1] !== '>' && canPrecedeJsRegexLiteral(sLastSig, sPrevSig, sLastWord, sWordDot)) {
        const rxEnd = tryScanJsRegexLiteral(tagBody, i);
        if (rxEnd > i) { recScanSig('/'); i = rxEnd; continue; }
      }
      if (c === '"' || c === "'" || c === '`') { stack.push(c); i++; continue; }
      if (c === openCh) { stack.push(openCh); recScanSig(openCh); i++; continue; }
      if (c === closeCh) {
        stack.pop();
        recScanSig(closeCh);
        if (stack.length === 0) {
          const inner = tagBody.slice(start, i);
          i++;
          return inner;
        }
        i++;
        continue;
      }
      if (!/\s/.test(c)) {
        if (/[A-Za-z0-9_$]/.test(c)) {
          const startNewWord = !sLastWord && /[A-Za-z_$]/.test(c);
          const dotBefore = startNewWord ? sLastSig === '.' : sWordDot;
          sLastWord = /[A-Za-z0-9_$]/.test(sLastSig) && sLastWord ? sLastWord + c : (/[A-Za-z_$]/.test(c) ? c : '');
          recScanSig(c, Boolean(sLastWord), dotBefore);
        } else {
          recScanSig(c);
        }
      }
      i++;
    }
    return tagBody.slice(start, i);
  };
  while (i < tagBody.length) {
    skipWs();
    if (i >= tagBody.length) break;
    if (tagBody[i] === '{') {
      scanBalanced('{', '}');
      continue;
    }
    const nameMatch = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(tagBody.slice(i));
    if (!nameMatch) { i++; continue; }
    const name = nameMatch[0];
    i += name.length;
    skipWs();
    if (tagBody[i] !== '=') {
      attrs.push({ name, raw: 'true', quoted: false, isBooleanShorthand: true });
      continue;
    }
    i++;
    skipWs();
    if (tagBody[i] === '"' || tagBody[i] === "'") {
      const q = tagBody[i];
      const start = i + 1;
      i++;
      while (i < tagBody.length) {
        if (tagBody[i] === '\\') { i += 2; continue; }
        if (tagBody[i] === q) break;
        i++;
      }
      attrs.push({ name, raw: tagBody.slice(start, i), quoted: true, isBooleanShorthand: false });
      if (tagBody[i] === q) i++;
    } else if (tagBody[i] === '{') {
      const raw = scanBalanced('{', '}').trim();
      attrs.push({ name, raw, quoted: false, isBooleanShorthand: false });
    } else {
      const valMatch = /^[^\s/>]+/.exec(tagBody.slice(i));
      const raw = valMatch ? valMatch[0] : '';
      i += raw.length;
      attrs.push({ name, raw, quoted: false, isBooleanShorthand: false });
    }
  }
  return attrs;
}

function parseRootCompositionSpecs(projectDir, timeline, entryRel = null, hasExplicitEntry = false) {
  const defaultFps = timeline?.fps || 30;
  const specs = {
    MainComposition: { width: timeline?.width || 1920, height: timeline?.height || 1080, fps: defaultFps, durationInFrames: undefined, hasCalculateMetadata: false },
    'MainComposition-Landscape': { width: 1920, height: 1080, fps: defaultFps, durationInFrames: undefined, hasCalculateMetadata: false },
    'MainComposition-Vertical': { width: 1080, height: 1920, fps: defaultFps, durationInFrames: undefined, hasCalculateMetadata: false },
    'MainComposition-Square': { width: 1080, height: 1080, fps: defaultFps, durationInFrames: undefined, hasCalculateMetadata: false },
  };
  const declaredIds = new Set();
  let hasDynamicRegistration = false;
  const resProj = path.resolve(projectDir);
  const seedAbsList = [];
  let extraSeedRoots = [];
  if (typeof entryRel === 'string' && entryRel.trim().length > 0) {
    const entryAbs = path.resolve(resProj, entryRel.trim());
    if (fs.statSync(entryAbs, { throwIfNoEntry: false })?.isFile()) {
      seedAbsList.push(entryAbs);
      extraSeedRoots = getExtraRootsForFile(resProj, entryAbs);
    }
  }
  const seedFiles = seedAbsList.length > 0
    ? collectLocalImportedFiles(resProj, seedAbsList, { maxFiles: 300, extraAllowedRoots: extraSeedRoots }).filter((fp) => /\.[cm]?[jt]sx?$/i.test(fp))
    : [];
  const fallbackRootFiles = ['src/Root.tsx', 'src/Root.ts', 'src/index.tsx', 'src/index.ts']
    .map((rel) => path.resolve(resProj, rel))
    .filter((fp) => fs.statSync(fp, { throwIfNoEntry: false })?.isFile());
  const fallbackFiles = fallbackRootFiles.length > 0
    ? collectLocalImportedFiles(resProj, fallbackRootFiles, { maxFiles: 300 }).filter((fp) => /\.[cm]?[jt]sx?$/i.test(fp))
    : [];

  const seenFiles = new Set();
  const evalNumExpr = (expr, fallback) => {
    if (expr === undefined || expr === null) return fallback;
    const t = String(expr).trim();
    if (!t) return fallback;
    if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t);
    try {
      const val = vm.runInNewContext(
        t,
        {
          WIDTH: timeline?.width,
          HEIGHT: timeline?.height,
          FPS: timeline?.fps,
          CONTENT_DURATION_SEC: timeline?.contentDurationSec,
          CREDIT_DURATION_SEC: timeline?.creditDurationSec,
          Math,
        },
        { timeout: 50 }
      );
      return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : fallback;
    } catch {
      return fallback;
    }
  };
  const scanFilesForCompositions = (filesList) => {
    for (const candPath of filesList) {
      const normKey = normalizeFsPathCompare(candPath);
      if (seenFiles.has(normKey) || !fs.statSync(candPath, { throwIfNoEntry: false })?.isFile()) continue;
      seenFiles.add(normKey);
      const src = stripJsComments(fs.readFileSync(candPath, 'utf8'));
      if (/\b(?:createElement|jsxs?)\s*\(\s*Composition\b/.test(src)) {
        hasDynamicRegistration = true;
      }
      for (const body of extractJsxCompositionTags(src)) {
        const attrs = readJsxAttributeList(body);
        const byName = new Map(attrs.map((a) => [a.name, a]));
        const idAttr = byName.get('id');
        let compName = null;
        if (idAttr && !idAttr.isBooleanShorthand) {
          if (idAttr.quoted) {
            compName = idAttr.raw;
          } else {
            const litM = /^(?:["']([^"']+)["']|`([^`${}]+)`)$/.exec(idAttr.raw);
            if (litM) compName = litM[1] ?? litM[2];
            else hasDynamicRegistration = true;
          }
        } else if (idAttr) {
          hasDynamicRegistration = true;
        }
        if (!compName) continue;
        declaredIds.add(compName);
        const wAttr = byName.get('width');
        const hAttr = byName.get('height');
        const fpsAttr = byName.get('fps');
        const durAttr = byName.get('durationInFrames');
        const hasCalculateMetadata = byName.has('calculateMetadata');
        const prev = specs[compName] || {
          width: timeline?.width || 1920,
          height: timeline?.height || 1080,
          fps: defaultFps,
          durationInFrames: undefined,
          hasCalculateMetadata: false,
        };
        specs[compName] = {
          width: evalNumExpr(wAttr && !wAttr.isBooleanShorthand ? wAttr.raw : undefined, prev.width),
          height: evalNumExpr(hAttr && !hAttr.isBooleanShorthand ? hAttr.raw : undefined, prev.height),
          fps: evalNumExpr(fpsAttr && !fpsAttr.isBooleanShorthand ? fpsAttr.raw : undefined, prev.fps),
          durationInFrames: evalNumExpr(durAttr && !durAttr.isBooleanShorthand ? durAttr.raw : undefined, prev.durationInFrames),
          hasCalculateMetadata,
        };
      }
    }
  };
  scanFilesForCompositions(seedFiles);
  if (declaredIds.size === 0 && !hasDynamicRegistration && !(hasExplicitEntry && seedFiles.length > 0)) {
    scanFilesForCompositions(fallbackFiles);
  }
  Object.defineProperty(specs, '__meta', {
    value: { declaredIds, hasDynamicRegistration },
    enumerable: false,
    configurable: true,
  });
  return specs;
}

function resolveEffectiveSceneOverrideNode(overrides, sceneId) {
  const globalPatch = overrides?.__global;
  const scenePatch = overrides?.[sceneId];
  if (!globalPatch && !scenePatch) return undefined;
  return { ...(globalPatch || {}), ...(scenePatch || {}) };
}

function resolveEffectiveScenesNode(baseScenes, baseContentDur, sceneOverrides) {
  const hasExplicitBaseDur =
    typeof baseContentDur === 'number' && Number.isFinite(baseContentDur) && baseContentDur >= 0;
  if (!Array.isArray(baseScenes) || baseScenes.length === 0) {
    return {
      scenes: [],
      contentDurationSec: hasExplicitBaseDur ? baseContentDur : 0,
      hasDurationScaling: false,
      remapSec: (s) => s,
    };
  }
  const scales = baseScenes.map((s) => {
    const eff = resolveEffectiveSceneOverrideNode(sceneOverrides, s.id);
    const raw = typeof eff?.durationScale === 'string' ? Number(eff.durationScale) : eff?.durationScale;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.max(0.25, Math.min(4.0, raw)) : 1;
  });
  const hasScaling = scales.some((sc) => Math.abs(sc - 1) > 1e-6);
  const lastSceneEnd = baseScenes.reduce((acc, s) => Math.max(acc, Number(s.endSec) || 0), 0);
  const resolvedBaseDur = hasExplicitBaseDur ? Math.max(lastSceneEnd, baseContentDur) : lastSceneEnd;
  if (!hasScaling) {
    return {
      scenes: baseScenes.map((s) => ({ ...s })),
      contentDurationSec: resolvedBaseDur,
      hasDurationScaling: false,
      remapSec: (s) => s,
    };
  }
  const mapped = [];
  let cursor = Number(baseScenes[0].startSec) || 0;
  for (let i = 0; i < baseScenes.length; i++) {
    const src = baseScenes[i];
    const baseDur = Math.max(0.05, Number(src.endSec) - Number(src.startSec));
    const effDur = Number((baseDur * scales[i]).toFixed(4));
    const startSec = Number(cursor.toFixed(4));
    const endSec = Number((cursor + effDur).toFixed(4));
    mapped.push({ ...src, startSec, endSec });
    cursor = endSec;
  }
  const lastB = baseScenes[baseScenes.length - 1];
  const lastM = mapped[mapped.length - 1];
  const tailHold = Math.max(0, resolvedBaseDur - Number(lastB.endSec));
  const remapSec = (baseSec) => {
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
  return {
    scenes: mapped,
    contentDurationSec: Number((lastM.endSec + tailHold).toFixed(4)),
    hasDurationScaling: true,
    remapSec,
  };
}

function getProjectChoicesPath(projectDir) {
  return path.join(projectDir, 'project_choices.json');
}

class ProjectChoicesError extends Error {}

const choiceFileSnapshots = new WeakMap();

function readChoiceFile(filename) {
  try {
    const stat = fs.lstatSync(filename);
    if (!stat.isFile()) throw new Error('expected a regular file');
    return { bytes: fs.readFileSync(filename), mode: stat.mode & 0o777 };
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new ProjectChoicesError(`Cannot read choice file '${filename}': ${err.message}`);
  }
}

function isChoiceRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function loadProjectChoices(projectDir) {
  const cp = getProjectChoicesPath(projectDir);
  const file = readChoiceFile(cp);
  if (!file) return null;
  let state;
  try {
    state = JSON.parse(file.bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new ProjectChoicesError(`Invalid project choices JSON in '${cp}'. Repair or restore the file before retrying (${err.message}).`);
  }
  if (!isChoiceRecord(state) ||
      (state.revision !== undefined && (!Number.isSafeInteger(state.revision) || state.revision < 0)) ||
      !isChoiceRecord(state.current) ||
      ['history', 'feedbackLog'].some((key) => state[key] !== undefined &&
        (!Array.isArray(state[key]) || !state[key].every(isChoiceRecord)))) {
    throw new ProjectChoicesError(`Invalid project choices structure in '${cp}'. Repair or restore the file before retrying.`);
  }
  choiceFileSnapshots.set(state, file.bytes);
  return state;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function saveProjectChoices(projectDir, state, { syncStudio = false } = {}) {
  const cp = getProjectChoicesPath(projectDir);
  const lockPath = `${cp}.lock`;
  const removeTemp = (filename) => {
    try {
      fs.unlinkSync(filename);
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn(`[WARN] Could not remove choice temporary file '${filename}': ${err.message}`);
    }
  };
  let lockFd;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      lockFd = fs.openSync(lockPath, 'wx');
      break;
    } catch (err) {
      if (err.code === 'EEXIST' && attempt === 0) {
        let shouldReclaim = false;
        try {
          const st = fs.lstatSync(lockPath);
          const rawLock = st.isFile() ? fs.readFileSync(lockPath, 'utf8').trim() : '';
          if (rawLock) {
            try {
              const meta = JSON.parse(rawLock);
              if (meta && typeof meta === 'object' && Number.isInteger(meta.pid)) {
                if (!isPidAlive(meta.pid)) shouldReclaim = true;
              } else if (Date.now() - st.mtimeMs > 5000) {
                shouldReclaim = true;
              }
            } catch {
              if (Date.now() - st.mtimeMs > 5000) shouldReclaim = true;
            }
          } else if (Date.now() - st.mtimeMs > 5000) {
            shouldReclaim = true;
          }
        } catch (inspectErr) {
          if (inspectErr && inspectErr.code === 'ENOENT') {
            continue;
          }
        }
        if (shouldReclaim) {
          try {
            fs.unlinkSync(lockPath);
          } catch (unlinkErr) {
            if (unlinkErr.code !== 'ENOENT') {
              throw new ProjectChoicesError(`Cannot reclaim stale project choices write lock '${lockPath}': ${unlinkErr.message}`);
            }
          }
          continue;
        }
      }
      const hint = err.code === 'EEXIST' ? ' Another choice write may be in progress. Re-run after it finishes.' : '';
      throw new ProjectChoicesError(`Cannot acquire project choices write lock '${lockPath}': ${err.message}${hint}`);
    }
  }
  if (lockFd === undefined) {
    throw new ProjectChoicesError(`Cannot acquire project choices write lock '${lockPath}': EEXIST`);
  }
  try {
    fs.writeSync(lockFd, JSON.stringify({ pid: process.pid, createdAtMs: Date.now() }) + '\n', null, 'utf8');
  } catch (writeLockErr) {
    try { fs.closeSync(lockFd); } catch {}
    removeTemp(lockPath);
    throw new ProjectChoicesError(`Cannot write project choices write lock metadata '${lockPath}': ${writeLockErr.message}`);
  }

  const prepared = [];
  const applied = [];
  const retain = new Set();
  const token = crypto.randomUUID();
  try {
    const existingJson = readChoiceFile(cp);
    const expected = choiceFileSnapshots.get(state);
    if (expected ? !existingJson?.bytes.equals(expected) : existingJson !== null) {
      throw new ProjectChoicesError('Project choices changed since they were read. Re-run the command to use the latest state.');
    }
    const targets = [];
    if (syncStudio) {
      const tsPath = path.join(projectDir, 'src', 'data', 'projectChoices.ts');
      const existingTs = readChoiceFile(tsPath);
      // Older projects have no Studio module and still use the JSON selection.
      if (existingTs) {
        if (!isManagedProjectChoicesTs(existingTs.bytes)) {
          throw new ProjectChoicesError(`Studio choice file '${tsPath}' is not in the generated format. Preserve your changes and restore the generated module before retrying.`);
        }
        targets.push({ filename: tsPath, original: existingTs, bytes: makeProjectChoicesTsContent(state.current) });
      }
    }
    const json = Buffer.from(JSON.stringify(state, null, 2) + '\n', 'utf8');
    // Commit JSON last so CLI consumers continue seeing the prior selection until Studio is ready.
    targets.push({ filename: cp, original: existingJson, bytes: json });

    for (const target of targets) {
      const staged = `${target.filename}.${token}.next`;
      const backup = target.original ? `${target.filename}.${token}.backup` : null;
      prepared.push({ ...target, staged, backup });
      const options = { flag: 'wx', ...(target.original ? { mode: target.original.mode } : {}) };
      fs.writeFileSync(staged, target.bytes, options);
      if (backup) fs.writeFileSync(backup, target.original.bytes, options);
    }
    for (const target of prepared) {
      const now = readChoiceFile(target.filename);
      if (target.original ? !now?.bytes.equals(target.original.bytes) : now !== null) {
        throw new ProjectChoicesError(`Choice file '${target.filename}' changed while staging. Re-run the command.`);
      }
      fs.renameSync(target.staged, target.filename);
      applied.push(target);
    }
    choiceFileSnapshots.set(state, json);
  } catch (err) {
    const recoveryErrors = [];
    for (const target of applied.reverse()) {
      try {
        if (target.backup) fs.renameSync(target.backup, target.filename);
        else fs.unlinkSync(target.filename);
      } catch (restoreErr) {
        if (target.backup) retain.add(target.backup);
        recoveryErrors.push(`${target.filename}: ${restoreErr.message}${target.backup ? `; backup: ${target.backup}` : ''}`);
      }
    }
    const recovery = recoveryErrors.length > 0 ? ` Restoration needs attention: ${recoveryErrors.join('; ')}` : '';
    throw new ProjectChoicesError(`Could not save project choices: ${err.message}${recovery}`);
  } finally {
    for (const target of prepared) {
      removeTemp(target.staged);
      if (target.backup && !retain.has(target.backup)) removeTemp(target.backup);
    }
    try { fs.closeSync(lockFd); } catch {}
    removeTemp(lockPath);
  }
}

function parseTimecodeToSecNode(input) {
  if (typeof input === 'number') {
    return Number.isFinite(input) && input >= 0 ? input : null;
  }
  const raw = String(input ?? '').trim().replace(/s$/i, '');
  if (!raw || raw.startsWith('-')) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const v = Number(raw);
    return Number.isFinite(v) && v >= 0 ? v : null;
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
    if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s) || h < 0 || m < 0 || m >= 60 || s < 0 || s >= 60) return null;
    return h * 3600 + m * 60 + s;
  }
  return null;
}

function formatReviewTimecodeNode(sec) {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const tenths = Math.round(safe * 10);
  const totalSec = Math.floor(tenths / 10);
  return `${String(Math.floor(totalSec / 60)).padStart(2, '0')}:${String(totalSec % 60).padStart(2, '0')}.${tenths % 10}`;
}

const VALID_CHOICE_VARIANTS_NODE = new Set(['A', 'B', 'C', 'D', 'E', 'F']);
const VALID_CHOICE_FIDELITY_NODE = new Set(['abstract', 'balanced', 'sculptural', 'photoreal']);
const VALID_CHOICE_FONT_PRESETS_NODE = new Set([
  'epic-serif',
  'brush-monument',
  'calligraphy-kaiti',
  'flowing-xingkai',
  'wild-cursive',
  'editorial-light-serif',
  'creative-poster',
  'modern-geometric-sans',
]);
const VALID_CHOICE_PREVIEW_QUALITY_NODE = new Set(['final', 'preview']);
const VALID_CHOICE_SCENE_OVERRIDE_KEYS_NODE = new Set([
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
const VALID_CHOICE_JSON_KEYS_NODE = new Set([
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

function splitChoiceTokensNode(raw) {
  const tokens = [];
  let cur = '';
  let quote = null;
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

function unquoteChoiceValNode(val) {
  const trimmed = String(val ?? '').trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    const q = trimmed[0];
    return trimmed
      .slice(1, -1)
      .replace(new RegExp(`\\\\${q}`, 'g'), q)
      .replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function validateSceneOverridePropNode(target, sid, prop, rawVal, errors) {
  if (!VALID_CHOICE_SCENE_OVERRIDE_KEYS_NODE.has(prop)) {
    errors.push(`Unknown scene override property '${sid}.${prop}'`);
    return;
  }
  const strVal = typeof rawVal === 'string' ? unquoteChoiceValNode(rawVal) : String(rawVal ?? '').trim();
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
    if (!VALID_CHOICE_VARIANTS_NODE.has(uv)) {
      errors.push(`Invalid variant '${String(rawVal)}' for '${sid}.variant'`);
      return;
    }
    target.variant = uv;
    return;
  }
  if (prop === 'fidelity') {
    if (typeof rawVal !== 'string' || !VALID_CHOICE_FIDELITY_NODE.has(strVal)) {
      errors.push(`Invalid fidelity '${String(rawVal)}' for '${sid}.fidelity'`);
      return;
    }
    target.fidelity = strVal;
    return;
  }
  if (prop === 'fontPreset') {
    if (typeof rawVal !== 'string' || !VALID_CHOICE_FONT_PRESETS_NODE.has(strVal)) {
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

function parseChoiceShorthandNode(input, sceneIds) {
  const raw = String(input ?? '').trim();
  const out = { sceneVariants: {}, sceneOverrides: {}, errors: [] };
  if (!raw) {
    out.errors.push('Empty choice input');
    return out;
  }
  const knownScenes = new Set(Array.isArray(sceneIds) ? sceneIds : []);

  if (raw.startsWith('{')) {
    let obj;
    try {
      obj = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch (err) {
      out.errors.push(`Invalid JSON: ${err?.message || err}`);
      return out;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      out.errors.push('JSON choice payload must be a plain object');
      return out;
    }
    for (const k of Object.keys(obj)) {
      if (!VALID_CHOICE_JSON_KEYS_NODE.has(k)) {
        out.errors.push(`Unknown choice key '${k}'`);
      }
    }
    if (obj.variant !== undefined) {
      const uv = typeof obj.variant === 'string' ? obj.variant.trim().toUpperCase() : '';
      if (!VALID_CHOICE_VARIANTS_NODE.has(uv)) out.errors.push(`Invalid variant '${String(obj.variant)}'`);
      else out.variant = uv;
    }
    if (obj.fidelity !== undefined) {
      const fid = typeof obj.fidelity === 'string' ? obj.fidelity.trim() : '';
      if (!VALID_CHOICE_FIDELITY_NODE.has(fid)) out.errors.push(`Invalid fidelity '${String(obj.fidelity)}'`);
      else out.fidelity = fid;
    }
    if (obj.fontPreset !== undefined) {
      const fp = typeof obj.fontPreset === 'string' ? obj.fontPreset.trim() : '';
      if (!VALID_CHOICE_FONT_PRESETS_NODE.has(fp)) out.errors.push(`Invalid fontPreset '${String(obj.fontPreset)}'`);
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
      if (!VALID_CHOICE_PREVIEW_QUALITY_NODE.has(pq)) out.errors.push(`Invalid previewQuality '${String(obj.previewQuality)}'`);
      else out.previewQuality = pq;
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
        for (const [k, v] of Object.entries(obj.sceneVariants)) {
          if (knownScenes.size > 0 && !knownScenes.has(k)) {
            out.errors.push(`Unknown scene '${k}' in sceneVariants`);
            continue;
          }
          const uv = typeof v === 'string' ? v.trim().toUpperCase() : '';
          if (!VALID_CHOICE_VARIANTS_NODE.has(uv)) {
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
        for (const [sid, patch] of Object.entries(obj.sceneOverrides)) {
          if (knownScenes.size > 0 && sid !== '__global' && !knownScenes.has(sid)) {
            out.errors.push(`Unknown scene '${sid}' in sceneOverrides`);
            continue;
          }
          if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
            out.errors.push(`sceneOverrides['${sid}'] must be an object`);
            continue;
          }
          const cleanPatch = {};
          for (const [prop, pVal] of Object.entries(patch)) {
            validateSceneOverridePropNode(cleanPatch, sid, prop, pVal, out.errors);
          }
          if (Object.keys(cleanPatch).length > 0) out.sceneOverrides[sid] = cleanPatch;
        }
      }
    }
    return out;
  }

  if (!raw.includes('=') && /^[A-Fa-f](?:\s*[+,/]\s*[A-Fa-f])*$/.test(raw)) {
    const letters = raw.split(/[+,/]/).map((s) => s.trim().toUpperCase()).filter(Boolean);
    if (letters.length === 1) {
      out.variant = letters[0];
    } else if (knownScenes.size > 0 && letters.length > sceneIds.length) {
      out.errors.push(`Too many scene variants (${letters.length} > ${sceneIds.length} scenes)`);
    } else {
      letters.forEach((v, idx) => {
        if (sceneIds[idx]) out.sceneVariants[sceneIds[idx]] = v;
      });
    }
    return out;
  }

  const splitRes = splitChoiceTokensNode(raw);
  if (splitRes.error) {
    out.errors.push(splitRes.error);
    return out;
  }
  for (const kv of splitRes.tokens) {
    if (!kv.includes('=')) {
      out.errors.push(`Unrecognized choice token '${kv}' (expected key=value)`);
      continue;
    }
    const eqIdx = kv.indexOf('=');
    const key = kv.slice(0, eqIdx).trim();
    const rawVal = kv.slice(eqIdx + 1).trim();
    const val = unquoteChoiceValNode(rawVal);

    if (key === 'variant') {
      const uv = val.toUpperCase();
      if (!VALID_CHOICE_VARIANTS_NODE.has(uv)) out.errors.push(`Invalid variant '${val}'`);
      else out.variant = uv;
    } else if (key === 'fidelity') {
      if (!VALID_CHOICE_FIDELITY_NODE.has(val)) out.errors.push(`Invalid fidelity '${val}'`);
      else out.fidelity = val;
    } else if (key === 'fontPreset' || key === 'font') {
      if (!VALID_CHOICE_FONT_PRESETS_NODE.has(val)) out.errors.push(`Invalid fontPreset '${val}'`);
      else out.fontPreset = val;
    } else if (key === 'creditText' || key === 'credit-text') {
      if (!val) out.errors.push('creditText cannot be empty');
      else out.creditText = val;
    } else if (key === 'previewQuality' || key === 'quality') {
      if (!VALID_CHOICE_PREVIEW_QUALITY_NODE.has(val)) out.errors.push(`Invalid previewQuality '${val}'`);
      else out.previewQuality = val;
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
      const stagedPatch = {};
      validateSceneOverridePropNode(stagedPatch, sid, prop, rawVal, out.errors);
      if (Object.keys(stagedPatch).length > 0) {
        out.sceneOverrides[sid] = { ...(out.sceneOverrides[sid] || {}), ...stagedPatch };
      }
    } else if (knownScenes.size > 0 ? knownScenes.has(key) : /^[A-Za-z0-9_-]+$/.test(key)) {
      const uv = val.toUpperCase();
      if (!VALID_CHOICE_VARIANTS_NODE.has(uv)) out.errors.push(`Invalid variant '${val}' for scene '${key}'`);
      else out.sceneVariants[key] = uv;
    } else {
      out.errors.push(`Unknown choice option '${key}'`);
    }
  }
  return out;
}

function hasParsedChoiceChanges(parsed) {
  return (
    parsed.variant !== undefined ||
    parsed.fidelity !== undefined ||
    parsed.fontPreset !== undefined ||
    parsed.creditText !== undefined ||
    parsed.previewQuality !== undefined ||
    parsed.showCredit !== undefined ||
    parsed.subtitleBottomPx !== undefined ||
    Object.keys(parsed.sceneVariants || {}).length > 0 ||
    Object.keys(parsed.sceneOverrides || {}).length > 0
  );
}

function mergeSceneOverridesNode(...maps) {
  const merged = {};
  for (const m of maps) {
    if (!m || typeof m !== 'object') continue;
    for (const [sid, patch] of Object.entries(m)) {
      if (!patch || typeof patch !== 'object') continue;
      merged[sid] = { ...(merged[sid] || {}), ...patch };
    }
  }
  return merged;
}

function projectGeometry() {
  const req = createRequire(import.meta.url);
  return req(fs.existsSync(new URL('../resources/CinemaGeometry.cjs',import.meta.url))
    ? '../resources/CinemaGeometry.cjs' : '../src/engine/CinemaGeometry.cjs').createGeometry();
}

// 只把当前画幅的有效取景送入渲染参数和镜头签名。保留其他选片字段及原始工程记录。
function scopeFrameFocus(props, spec) {
  const overrides = { ...props.sceneOverrides };
  let profile;
  for (const [id,row] of Object.entries(overrides)) {
    if (row?.frameFocusByProfile === undefined) continue;
    if (!profile) {
      profile = props.cinemaFrame ?? projectGeometry().inferFrameProfile(spec.width,spec.height);
    }
    const { frameFocusByProfile:byProfile, ...local } = row;
    const names = ['landscape','vertical','feed','square','cinema'];
    if (!names.includes(profile) || ['__global','credit'].includes(id) || !isPlainJsonObject(byProfile) ||
        Object.entries(byProfile).some(([name,p]) => !names.includes(name) || !isPlainJsonObject(p))) {
      throw new ProjectChoicesError('取景记录存在无效画幅或镜头');
    }
    if (Object.hasOwn(byProfile,profile)) local.frameFocus=byProfile[profile];
    if (Object.keys(local).length) overrides[id]=local;
    else delete overrides[id];
  }
  if (profile) props.sceneOverrides=overrides;
}

function checkedSceneInput(props, scenes) {
  const ids = new Set(scenes.map(s => s.id));
  const clean = {...props};
  const errors = [];
  for (const field of ['sceneVariants','sceneOverrides']) {
    const given = props[field];
    if (given === undefined) continue;
    if (!isPlainJsonObject(given)) throw new ProjectChoicesError(field+' must be an object');
    const rows = {};
    for (const [id, entry] of Object.entries(given)) {
      if (!ids.has(id) && id!=='credit' && id!=='__global') throw new ProjectChoicesError("Unknown scene '"+id+"' in "+field);
      if (field === 'sceneVariants') {
        const variant = typeof entry === 'string' ? entry.trim().toUpperCase() : '';
        if (!VALID_CHOICE_VARIANTS_NODE.has(variant)) throw new ProjectChoicesError('Invalid variant for '+id);
        rows[id] = variant;
      } else {
        if (!isPlainJsonObject(entry)) throw new ProjectChoicesError('Invalid sceneOverrides for '+id);
        const row = {};
        for (const [prop,value] of Object.entries(entry)) {
          if (prop === 'frameFocus' || prop === 'frameFocusByProfile') row[prop] = value;
          else validateSceneOverridePropNode(row, id, prop, value, errors);
        }
        rows[id] = row;
      }
    }
    clean[field] = rows;
  }
  if (errors.length) throw new ProjectChoicesError(errors.join(' / '));
  return clean;
}

function resolveRenderManifest(projectDir, compId = 'MainComposition', flags = {}, choicesContext = {}) {
  const timeline = stripTsAndRunTimeline(projectDir);
  if (!timeline) return null;

  const { savedChoices = loadProjectChoices(projectDir), reviewedProps } = choicesContext;
  const savedProps = savedChoices?.current && typeof savedChoices.current === 'object' ? savedChoices.current : {};
  const passedProps = reviewedProps ? {} : checkedSceneInput(parsePropsInput(flags), timeline.scenes);
  const effectiveProps = reviewedProps ? { ...reviewedProps } : {
    ...(timeline.defaultProps || {}),
    ...savedProps,
    ...passedProps,
    sceneVariants: {
      ...(timeline.defaultProps?.sceneVariants || {}),
      ...(savedProps.sceneVariants || {}),
      ...(passedProps.sceneVariants || {}),
    },
    sceneOverrides: mergeSceneOverridesNode(
      timeline.defaultProps?.sceneOverrides,
      savedProps.sceneOverrides,
      passedProps.sceneOverrides
    ),
  };
  const flagCredit = parseBoolFlag(flags['show-credit']);
  const showCredit = flagCredit !== undefined
    ? flagCredit
    : typeof effectiveProps.showCredit === 'boolean'
      ? effectiveProps.showCredit
      : false;
  effectiveProps.showCredit = showCredit;
  if (Object.hasOwn(effectiveProps,'__cinemaInput') || Object.hasOwn(effectiveProps,'cinemaScenes') ||
      effectiveProps.sceneOverrides?.__global?.frameFocus !== undefined ||
      effectiveProps.sceneOverrides?.__global?.frameFocusByProfile !== undefined ||
      timeline.scenes.some((scene) => scene.visual?.__cinemaProfiles !== undefined || scene.visual?.__cinemaPath !== undefined)) {
    throw new ProjectChoicesError('内部渲染参数不可覆盖，取景请按镜头设置');
  }
  if (choicesContext.bundleInput) choicesContext.bundleInput.scenes = timeline.scenes;

  const hasExplicitEntry = typeof flags?.entry === 'string' && flags.entry.trim().length > 0;
  const entryInfo = resolveProjectEntryInfo(projectDir, flags);
  const rootSpecs = parseRootCompositionSpecs(projectDir, timeline, entryInfo.entryRel, hasExplicitEntry);
  const rootMeta = rootSpecs.__meta;
  if (rootMeta && rootMeta.declaredIds.size > 0 && !rootMeta.hasDynamicRegistration && !rootMeta.declaredIds.has(compId)) {
    throw new ProjectChoicesError(
      `Unknown composition '${compId}': not registered in ${entryInfo.entryRel}. Registered compositions: ${[...rootMeta.declaredIds].join(', ')}`
    );
  }
  const dimSpec = rootSpecs[compId] || rootSpecs.MainComposition || { width: timeline.width, height: timeline.height, fps: timeline.fps };
  if (!choicesContext.inspectFocus) scopeFrameFocus(effectiveProps,dimSpec);
  const baseFps = dimSpec.fps ?? timeline.fps;
  const fps = flags.fps !== undefined ? Number(flags.fps) : baseFps;
  if (flags.fps !== undefined && (flags.fps === true || !Number.isFinite(fps) || fps <= 0)) {
    throw new ProjectChoicesError(`Invalid --fps '${flags.fps}': expected a positive finite number`);
  }

  const { scenes: effScenes, contentDurationSec: scaledContentDur, hasDurationScaling, remapSec } = resolveEffectiveScenesNode(
    timeline.scenes,
    timeline.contentDurationSec,
    effectiveProps.sceneOverrides
  );
  let contentDurationSec = scaledContentDur;
  let effectiveCreditDurationSec = showCredit ? Math.max(0, timeline.creditDurationSec) : 0;
  let totalDurationSec = Number((contentDurationSec + effectiveCreditDurationSec).toFixed(4));
  let durationInFrames = Math.max(1, Math.round(totalDurationSec * fps));

  if (!dimSpec.hasCalculateMetadata && Number.isFinite(dimSpec.durationInFrames) && dimSpec.durationInFrames > 0 && !hasDurationScaling && !showCredit) {
    durationInFrames = flags.fps !== undefined
      ? Math.max(1, Math.round((dimSpec.durationInFrames / baseFps) * fps))
      : Math.max(1, Math.round(dimSpec.durationInFrames));
    contentDurationSec = Number((durationInFrames / fps).toFixed(4));
    totalDurationSec = contentDurationSec;
  }

  const finalScenes = [];
  for (const s of effScenes) {
    const st = Math.max(0, Number(s.startSec) || 0);
    const en = Number(s.endSec) || 0;
    if (st >= contentDurationSec - 1e-6) continue;
    const clampedEn = Math.min(en, contentDurationSec);
    if (clampedEn <= st + 1e-6) continue;
    // 相邻镜头保留同一精度，按原值取帧，不能只在结束侧提前舍入。
    finalScenes.push({ ...s, startSec: st, endSec: clampedEn });
  }

  if (!choicesContext.inspectFocus) {
    const checked = new Map();
    for (const scene of finalScenes) {
      const point = effectiveProps.sceneOverrides?.[scene.id]?.frameFocus;
      if (!point) continue;
      const raw = typeof scene.visual === 'string' ? {src:scene.visual} : scene.visual;
      const src = raw?.src;
      if (typeof src !== 'string' || !src || /[\\:#?]/.test(src) ||
          src.split('/').some((part) => ['', '.', '..'].includes(part)) ||
          src !== point.imageKey || (raw.focusX ?? null) !== point.baseX || (raw.focusY ?? null) !== point.baseY ||
          ![point.x,point.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) {
        throw new ProjectChoicesError('取景记录与镜头不一致，请重新运行 pnpm focus 核对');
      }
      if (!checked.has(src)) {
        let file = projectDir;
        for (const part of ['public', ...src.split('/')]) {
          file = path.join(file,part);
          const st = fs.lstatSync(file, {throwIfNoEntry:false});
          if (!st || st.isSymbolicLink()) throw new ProjectChoicesError('取景图片缺失或经过链接');
        }
        if (!fs.lstatSync(file).isFile()) throw new ProjectChoicesError('取景图片无效');
        checked.set(src,sha256File(file));
      }
      if (point.digest !== checked.get(src)) throw new ProjectChoicesError('取景图片已变化，请重新运行 pnpm focus 核对');
      if (point.keyframes!==undefined && (point.origin!=='manual' || !projectGeometry().validPath(point.keyframes,point.x,point.y))) {
        throw new ProjectChoicesError('焦点关键帧与镜头记录不一致，请核对取景页');
      }
      scene.visual = {...raw,focusX:point.x,focusY:point.y,...(point.keyframes&&{__cinemaPath:point.keyframes})};
    }
  }

  if (choicesContext.requireContinuousShots) {
    // 预演和智能分段必须覆盖正文。普通交付的时间码表仍允许显式的尾部留白。
    const contentEnd = Math.min(durationInFrames, firstFrameAtOrAfter(contentDurationSec, fps));
    let cursor = 0;
    for (const scene of finalScenes) {
      if (scene.visual !== undefined) {
        const image = typeof scene.visual === 'string' ? { src:scene.visual } : scene.visual;
        const src = image?.src;
        if (typeof src !== 'string' || !src || src !== src.trim() || /[\\:#?]/.test(src) ||
            src.split('/').some((part) => ['', '.', '..'].includes(part)) ||
            !fs.statSync(path.join(projectDir,'public',src), { throwIfNoEntry:false })?.isFile()) {
          throw new ProjectChoicesError('镜头图片缺失或不是 public 下的有效相对路径');
        }
        if ([image.focusX,image.focusY].some((n) => n !== undefined && (!Number.isFinite(n) || n < 0 || n > 1))) {
          throw new ProjectChoicesError('镜头焦点坐标应在 0 到 1 之间');
        }
      }
      const start = firstFrameAtOrAfter(scene.startSec, fps);
      const end = Math.min(contentEnd, firstFrameAtOrAfter(scene.endSec, fps));
      if (start !== cursor || end <= start) throw new ProjectChoicesError('分镜需要连续且至少一帧的镜头');
      cursor = end;
    }
    if (!cursor || cursor !== contentEnd || finalScenes.length !== timeline.scenes.length ||
        (effectiveCreditDurationSec > 0 && contentEnd === durationInFrames)) {
      throw new ProjectChoicesError('分镜无法覆盖正片或尾屏不足一帧，请检查末镜结束时间与帧率');
    }
  }

  const effCues = [];
  for (const c of (timeline.cues || [])) {
    const rawStart = remapSec(Number(c.startSec) || 0);
    const rawEnd = Math.max(rawStart + 0.05, remapSec(Number(c.endSec) || rawStart));
    const startSec = Math.max(0, rawStart);
    const endSec = Math.min(contentDurationSec, rawEnd);
    if (startSec >= contentDurationSec - 1e-6 || endSec <= startSec + 1e-4) continue;
    effCues.push({ ...c, startSec, endSec });
  }

  const lastFrame = Math.max(0, durationInFrames - 1);
  const propsHash = crypto.createHash('sha256').update(JSON.stringify(effectiveProps)).digest('hex').slice(0, 16);
  const assetHash = computeProjectAssetHash(projectDir, entryInfo.entryRel, choicesContext.inputHashes);

  return {
    version: resolveRuntimePluginVersion(),
    projectDir,
    projectName: path.basename(projectDir),
    entry: entryInfo.entryRel,
    entryHash: entryInfo.entryHash,
    compId,
    width: dimSpec.width,
    height: dimSpec.height,
    fps,
    timelineFps: timeline.fps,
    showCredit,
    hasProjectChoices: Object.keys(savedProps).length > 0,
    choiceRevision: Number(savedChoices?.revision || 0),
    creditDurationSec: timeline.creditDurationSec,
    effectiveCreditDurationSec,
    contentDurationSec: Number(contentDurationSec.toFixed(4)),
    totalDurationSec,
    durationInFrames,
    lastFrame,
    propsHash,
    assetHash,
    effectiveProps,
    scenes: finalScenes,
    cues: effCues,
  };
}

function sanitizeManifestProps(value) {
  const localPath = /(?:^|[^\w./\\-])(?:[a-z]:[\\/]|\\\\|file:\/\/|\.\.[\\/])|(?:^|[\s"'(=,|：])\//i;
  if (typeof value === 'string') return localPath.test(value) ? '[redacted]' : value;
  if (Array.isArray(value)) return value.map(sanitizeManifestProps);
  if (!isPlainJsonObject(value)) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !localPath.test(key))
    .map(([key, item]) => [key, /(?:password|passwd|secret|token|api[_-]?key|authorization|cookie|private[_-]?key)$/i.test(key)
      ? '[redacted]' : sanitizeManifestProps(item)]));
}

function sanitizeRenderManifest(manifest, { forDelivery = false } = {}) {
  if (!manifest || typeof manifest !== 'object') return manifest;
  const { projectDir: pDir, timelineFps: _tfps, effectiveProps, ...rest } = manifest;
  return {
    ...rest,
    entry: path.isAbsolute(rest.entry) || rest.entry.startsWith('../') ? path.basename(rest.entry) : rest.entry,
    // 交付清单只需 propsHash 对照渲染输入，无需携带用户的任意参数。
    ...(!forDelivery && { effectiveProps: sanitizeManifestProps(effectiveProps) }),
    projectName: manifest.projectName || (pDir ? path.basename(pDir) : ''),
  };
}

function resolveRationalFrameRateNode(fps) {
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
  const gcd = (x, y) => {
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
    return { frameNum: h1 / g, frameDen: k1 / g, nominalFps: Math.max(1, Math.round(safeFps)) };
  }
  const den = Math.max(1, Math.round(safeFps * 1000));
  const num = 1000;
  const g = gcd(num, den);
  return { frameNum: num / g, frameDen: den / g, nominalFps: Math.max(1, Math.round(safeFps)) };
}

function toFcpxmlMediaSrcNode(filePath) {
  const raw = String(filePath ?? '').trim();
  if (!raw) return '';
  if (/^https?:/i.test(raw)) return raw;
  const encodeUriSeg = (seg) => {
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
      return `file://${rest.slice(2).split('/').map(encodeUriSeg).join('/')}`;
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
  if (path.isAbsolute(raw)) return pathToFileURL(raw).href;
  return raw
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => (seg === '' || seg === '.' || seg === '..' ? seg : encodeURIComponent(seg)))
    .join('/');
}

function checkRemotionCliMinVersionForFpsOverride(projectDir, cmdLabel) {
  const localRemotionCli = resolveRemotionCli(projectDir);
  const cliPackage = localRemotionCli ? path.join(path.dirname(localRemotionCli), 'package.json') : null;
  if (cliPackage && fs.existsSync(cliPackage)) {
    const { version } = JSON.parse(fs.readFileSync(cliPackage, 'utf8').replace(/^\uFEFF/, ''));
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
    if (match && (Number(match[1]) < 4 || (match[1] === '4' && match[2] === '0' && Number(match[3]) < 424))) {
      console.error(`[FAIL] ${cmdLabel} --fps requires Remotion CLI 4.0.424 or newer (found ${version}).`);
      return false;
    }
  }
  return true;
}

function formatSrtTimeNode(secInput) {
  const totalMs = Math.max(0, Math.round(secInput * 1000));
  const h = Math.floor(totalMs / 3600000);
  const m = Math.floor((totalMs % 3600000) / 60000);
  const s = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function csvCell(val) {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

const SRT_TIME_RE = /^(\d{1,3}):(\d{2})(?::(\d{2}))?[,.](\d{1,3})$/;

function parseStrictSrtToken(tok) {
  const clean = String(tok || '').trim();
  if (!clean || clean.startsWith('-') || clean.startsWith('+')) return null;
  const m = clean.match(SRT_TIME_RE);
  if (!m) return null;
  const h = m[3] !== undefined ? Number(m[1]) : 0;
  const min = m[3] !== undefined ? Number(m[2]) : Number(m[1]);
  const sec = m[3] !== undefined ? Number(m[3]) : Number(m[2]);
  const ms = Number(m[4].padEnd(3, '0'));
  if (!Number.isFinite(h) || !Number.isFinite(min) || !Number.isFinite(sec) || !Number.isFinite(ms)) return null;
  if (min >= 60 || sec >= 60) return null;
  return h * 3600 + min * 60 + sec + ms / 1000;
}

// 与 TimelineSync.sanitizeCueLine 保持一致，只去掉已知标记，再将实体解码一层。
function captionLine(text) {
  const entities = {nbsp:' ',amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",'#39':"'"};
  return text.replace(/<\/?(?:i|b|u|s|em|strong|font|span|ruby|rt|c|v|lang)\b[^>]*>|<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}>/gi, '')
    .replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/gi, (_, name) => entities[name.toLowerCase()])
    .replace(/\s+/g,' ').trim();
}

function parseSrtFileStrict(raw, relPath, subErrors) {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const cues = [];
  const errCountBefore = subErrors.length;
  let sawContentBlock = false;
  const blocks = normalized.split(/\n[ \t]*\n+/);
  for (let b = 0; b < blocks.length; b++) {
    const blk = blocks[b].trim();
    if (!blk) continue;
    const lines = blk.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    if (/^(?:WEBVTT(?:\s|$)|NOTE(?:\s|$)|STYLE(?:\s|$)|REGION(?:\s|$))/i.test(lines[0])) continue;
    sawContentBlock = true;

    const arrowIndices = [];
    for (let li = 0; li < lines.length; li++) {
      if (lines[li].includes('-->')) arrowIndices.push(li);
    }
    if (arrowIndices.length === 0) {
      subErrors.push(`${relPath}#block${b + 1} missing '-->' timing line ('${lines[0].slice(0, 60)}')`);
      continue;
    }
    if (arrowIndices.length > 1) {
      subErrors.push(`${relPath}#block${b + 1} contains ${arrowIndices.length} '-->' timing lines without blank-line separator`);
    }
    for (let k = 0; k < arrowIndices.length; k++) {
      const idx = arrowIndices[k];
      const line = lines[idx];
      const arrowPos = line.indexOf('-->');
      const leftTok = line.slice(0, arrowPos).trim();
      const rightRest = line.slice(arrowPos + 3).trim();
      const rightTok = rightRest.split(/\s+/)[0] || '';
      const s = parseStrictSrtToken(leftTok);
      const e = parseStrictSrtToken(rightTok);
      if (s === null || e === null) {
        subErrors.push(`${relPath}#block${b + 1} invalid timestamp line '${line}'`);
        continue;
      }
      const nextArrow = k + 1 < arrowIndices.length ? arrowIndices[k + 1] : lines.length;
      const text = lines.slice(idx + 1, nextArrow).map(captionLine).filter(Boolean).join('\n');
      cues.push({ startSec: s, endSec: e, text });
    }
  }
  if (sawContentBlock && cues.length === 0 && subErrors.length === errCountBefore) {
    subErrors.push(`${relPath}: non-empty subtitle file produced 0 valid cues (check '-->' timestamp syntax)`);
  }
  return cues;
}

function runGate1(projectDir, flags) {
  const srcChk = validateNonEmptyStringFlag(flags, 'src');
  if (!srcChk.ok) {
    console.error(`[FAIL] ${srcChk.error}`);
    return 1;
  }
  const srcRel = srcChk.value ?? 'src';
  const srcDir = path.join(projectDir, srcRel);
  let ok = true;

  console.log(`[Gate 1] Static & Safety Audit on: ${projectDir}`);

  if (!flags['no-tsc']) {
    const localTscJs = path.join(projectDir, 'node_modules', 'typescript', 'bin', 'tsc');
    const tsconfig = path.join(projectDir, 'tsconfig.json');
    if (fs.existsSync(localTscJs) && fs.existsSync(tsconfig)) {
      try {
        execFileSync(process.execPath, [localTscJs, '--noEmit', '-p', tsconfig], {
          cwd: projectDir,
          stdio: 'pipe',
          encoding: 'utf8',
        });
        console.log('  [PASS] TypeScript (--noEmit): 0 errors');
      } catch (err) {
        ok = false;
        console.error('  [FAIL] TypeScript (--noEmit) failed:');
        if (err.stdout) console.error(String(err.stdout).trim());
        if (err.stderr) console.error(String(err.stderr).trim());
      }
    } else {
      console.log('  [SKIP] TypeScript: local typescript or tsconfig.json not found');
    }
  }

  const codeFiles = walkFiles(srcDir, new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']));
  if (!fs.existsSync(srcDir) || codeFiles.length === 0) {
    ok = false;
    console.error(`  [FAIL] Zero source files scanned under '${srcRel}' (${srcDir})`);
    console.log('GATE1_STATIC_PASS=0');
    return 1;
  }

  const randomCallRe = new RegExp(`\\b${['Math', 'random'].join('\\.')}\\s*\\(`);
  const randomHits = [];
  for (const fp of codeFiles) {
    const stripped = stripCommentsPreservingStrings(fs.readFileSync(fp, 'utf8'), { blankStringLiterals: true });
    const lines = stripped.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (randomCallRe.test(line)) {
        randomHits.push(`${path.relative(projectDir, fp)}:${idx + 1}`);
      }
    });
  }
  if (randomHits.length === 0) {
    console.log(`  [PASS] Determinism (Math.random): 0 hits across ${codeFiles.length} source files`);
  } else {
    ok = false;
    console.error(`  [FAIL] Non-deterministic Math.random() detected (${randomHits.length}): ${randomHits.slice(0, 8).join(', ')}`);
  }

  const publicDir = path.join(projectDir, 'public');
  const publicTextTargets = walkFiles(
    publicDir,
    new Set(['.json', '.txt', '.srt', '.vtt', '.svg', '.obj', '.mtl', '.gltf', '.csv', '.tsv', '.xml', '.md'])
  );
  const publicGlbTargets = walkFiles(publicDir, new Set(['.glb']));
  const scanTargets = [
    ...codeFiles,
    ...walkFiles(path.join(projectDir, 'docs'), new Set(['.md', '.txt', '.json'])),
    ...publicTextTargets,
  ];
  const readmePath = path.join(projectDir, 'README.md');
  if (fs.existsSync(readmePath)) scanTargets.push(readmePath);

  const leakPattern = /(?:[A-Za-z]:[\\/]+Users[\\/]+(?!<)[^\s\\/"'`<>]+|(?:^|[\s"'`(=,:]|file:\/\/)\/(?:Users|home)\/(?!<)[^\s\\/"'`<>]+|(?:^|[\s"'`(=,:]|file:\/\/)\/mnt\/[a-z]\/Users\/(?!<)[^\s\\/"'`<>]+)/;
  const leakHits = [];
  for (const fp of scanTargets) {
    const st = fs.statSync(fp, { throwIfNoEntry: false });
    if (!st?.isFile() || st.size > 32 * 1024 * 1024) continue;
    const lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (leakPattern.test(line)) {
        leakHits.push(`${path.relative(projectDir, fp)}:${idx + 1}`);
      }
    });
  }
  for (const fp of publicGlbTargets) {
    const st = fs.statSync(fp, { throwIfNoEntry: false });
    if (!st?.isFile() || st.size < 20) continue;
    let fd;
    try {
      fd = fs.openSync(fp, 'r');
      const hdr = Buffer.allocUnsafe(20);
      if (fs.readSync(fd, hdr, 0, 20, 0) !== 20) continue;
      if (hdr.readUInt32LE(0) !== 0x46546c67 || hdr.readUInt32LE(4) !== 2) continue;
      const totalLen = hdr.readUInt32LE(8);
      const chunkLen = hdr.readUInt32LE(12);
      const chunkType = hdr.readUInt32LE(16);
      if (chunkType !== 0x4e4f534a || chunkLen === 0 || 20 + chunkLen > Math.min(st.size, totalLen) || chunkLen > 12 * 1024 * 1024) continue;
      const jBuf = Buffer.allocUnsafe(chunkLen);
      if (fs.readSync(fd, jBuf, 0, chunkLen, 20) !== chunkLen) continue;
      const rawJson = jBuf.toString('utf8').replace(/\0+$/, '');
      let leaked = leakPattern.test(rawJson);
      if (!leaked) {
        try {
          const parsedGlb = JSON.parse(rawJson.replace(/^\uFEFF/, ''));
          const walkGlbStrings = (node) => {
            if (leaked) return;
            if (typeof node === 'string') {
              if (leakPattern.test(node)) leaked = true;
              return;
            }
            if (Array.isArray(node)) {
              for (const item of node) walkGlbStrings(item);
              return;
            }
            if (node && typeof node === 'object') {
              for (const v of Object.values(node)) walkGlbStrings(v);
            }
          };
          walkGlbStrings(parsedGlb);
        } catch {
          // rawJson already scanned above
        }
      }
      if (leaked) {
        leakHits.push(`${path.relative(projectDir, fp)}:glb-json`);
      }
    } catch {
      // ignore unreadable binary
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  const totalPrivacyScanned = scanTargets.length + publicGlbTargets.length;
  if (leakHits.length === 0) {
    console.log(`  [PASS] Privacy Paths: 0 local home-directory leaks across ${totalPrivacyScanned} files`);
  } else {
    ok = false;
    console.error(`  [FAIL] Local absolute path leak detected (${leakHits.length}): ${leakHits.slice(0, 8).join(', ')}`);
  }

  const glslHeaderToken = '#version ' + '300 es';
  const glslFiles = codeFiles.filter((fp) => fs.readFileSync(fp, 'utf8').includes(glslHeaderToken));
  if (glslFiles.length === 0) {
    console.log('  [SKIP] WebGL2 Raymarch Guard: no #version 300 es shaders in src/ (2D/SVG/Canvas auto-exempt)');
  } else {
    const strictAngle = Boolean(flags['strict-angle']);
    const unguardedHighRisk = [];
    const unguardedWarn = [];
    const reversedSmoothsteps = [];

    const splitGlslShaders = (sourceText) => {
      const slices = [];
      let pos = 0;
      while (true) {
        const idx = sourceText.indexOf(glslHeaderToken, pos);
        if (idx < 0) break;
        const nextHeader = sourceText.indexOf(glslHeaderToken, idx + glslHeaderToken.length);
        const rawEnd = nextHeader >= 0 ? nextHeader : sourceText.length;
        const nextBacktick = sourceText.indexOf('`', idx + glslHeaderToken.length);
        const segEnd = nextBacktick >= 0 && nextBacktick < rawEnd ? nextBacktick : rawEnd;
        slices.push(sourceText.slice(idx, segEnd));
        pos = idx + glslHeaderToken.length;
      }
      return slices;
    };

    const GLSL_NON_RUNTIME_TOKENS = new Set([
      'int', 'uint', 'float', 'bool', 'true', 'false', 'const', 'ZERO',
      'lowp', 'mediump', 'highp', 'precision',
      'min', 'max', 'abs', 'clamp', 'floor', 'ceil', 'round', 'trunc', 'sign',
      'mod', 'fract', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sqrt',
      'inversesqrt', 'pow', 'exp', 'exp2', 'log', 'log2', 'mix', 'step',
      'smoothstep', 'length', 'distance', 'dot', 'cross', 'normalize',
      'vec2', 'vec3', 'vec4', 'ivec2', 'ivec3', 'ivec4', 'uvec2', 'uvec3', 'uvec4',
    ]);
    const stripOuterBalancedParens = (expr) => {
      let cur = String(expr || '').trim();
      while (cur.startsWith('(') && cur.endsWith(')')) {
        let d = 0;
        let closesAll = true;
        for (let i = 0; i < cur.length; i++) {
          if (cur[i] === '(') d++;
          else if (cur[i] === ')') {
            d--;
            if (d === 0 && i < cur.length - 1) {
              closesAll = false;
              break;
            }
          }
        }
        if (!closesAll || d !== 0) break;
        cur = cur.slice(1, -1).trim();
      }
      return cur;
    };
    const coerceStaticScalar = (value, { isFloat = false, isUint = false, isBool = false } = {}) => {
      if (!Number.isFinite(value)) return null;
      if (isBool) return { value: value !== 0 ? 1 : 0, isFloat: false, isUint: false, isBool: true, unknown: false };
      if (isFloat) return { value: Math.fround(value), isFloat: true, isUint: false, isBool: false, unknown: false };
      if (isUint) return { value: Math.trunc(value) >>> 0, isFloat: false, isUint: true, isBool: false, unknown: false };
      return { value: Math.trunc(value) | 0, isFloat: false, isUint: false, isBool: false, unknown: false };
    };
    const tokenizeStaticExpr = (expr, opts = {}) => {
      const tokens = [];
      let idx = 0;
      const isPreproc = Boolean(opts.isPreprocessorIf);
      while (idx < expr.length) {
        const ch = expr[idx];
        if (/\s/.test(ch)) { idx++; continue; }
        const slice = expr.slice(idx);
        const hexM = slice.match(/^0[xX][0-9a-fA-F]+[uU]?/);
        if (hexM) {
          const isUint = /[uU]$/.test(hexM[0]);
          const rawHex = Number.parseInt(hexM[0].replace(/[uU]$/, ''), 16);
          if (!Number.isFinite(rawHex)) return null;
          tokens.push({
            kind: 'num',
            value: isUint ? (rawHex >>> 0) : (isPreproc ? Math.trunc(rawHex) : (rawHex | 0)),
            isFloat: false,
            isUint,
          });
          idx += hexM[0].length;
          continue;
        }
        const octM = slice.match(/^0[0-7]+[uU]?(?![.\deE89])/);
        if (octM) {
          const isUint = /[uU]$/.test(octM[0]);
          const rawOct = Number.parseInt(octM[0].replace(/[uU]$/, ''), 8);
          if (!Number.isFinite(rawOct)) return null;
          tokens.push({
            kind: 'num',
            value: isUint ? (rawOct >>> 0) : (isPreproc ? Math.trunc(rawOct) : (rawOct | 0)),
            isFloat: false,
            isUint,
          });
          idx += octM[0].length;
          continue;
        }
        const numM = slice.match(/^(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fFuU]?/);
        if (numM) {
          const rawNum = numM[0];
          const isFloat = /[.]|[eE]|[fF]$/.test(rawNum);
          const isUint = !isFloat && /[uU]$/.test(rawNum);
          const parsed = Number(rawNum.replace(/[fFuU]$/, ''));
          if (!Number.isFinite(parsed)) return null;
          const val = isFloat
            ? Math.fround(parsed)
            : isUint
              ? (Math.trunc(parsed) >>> 0)
              : (isPreproc ? Math.trunc(parsed) : (Math.trunc(parsed) | 0));
          tokens.push({ kind: 'num', value: val, isFloat, isUint });
          idx += rawNum.length;
          continue;
        }
        const idM = slice.match(/^[A-Za-z_][A-Za-z0-9_]*/);
        if (idM) {
          tokens.push({ kind: 'id', value: idM[0] });
          idx += idM[0].length;
          continue;
        }
        const twoChar = slice.slice(0, 2);
        if (['<<', '>>', '<=', '>=', '==', '!=', '&&', '||'].includes(twoChar)) {
          tokens.push({ kind: 'op', value: twoChar });
          idx += 2;
          continue;
        }
        if ('+-*/%<>!&|^~?:(),'.includes(ch)) {
          tokens.push({ kind: 'op', value: ch });
          idx++;
          continue;
        }
        return null;
      }
      return tokens;
    };
    const evalStaticTyped = (expr, constEnv = new Map(), opts = {}) => {
      if (typeof expr !== 'string' || !expr.trim()) return null;
      const tokens = tokenizeStaticExpr(expr, opts);
      if (!tokens || tokens.length === 0) return null;
      const isPreprocessorIf = Boolean(opts.isPreprocessorIf);
      const allowUnknown = Boolean(opts.allowUnknown);
      const definedMacros = opts.definedMacros || new Map();
      let pos = 0;
      const peek = () => tokens[pos] || null;
      const consume = () => tokens[pos++];
      const makeInt = (val, isUint = false) => isPreprocessorIf
        ? { value: Math.trunc(val), isFloat: false, isUint, isBool: false, unknown: false }
        : coerceStaticScalar(val, { isUint });
      const evalBuiltin = (fnName, args) => {
        if (args.some((a) => !a)) return null;
        if (args.some((a) => a.unknown)) return allowUnknown ? { unknown: true } : null;
        if (args.some((a) => !Number.isFinite(a.value))) return null;
        const anyFloat = args.some((a) => a.isFloat);
        const anyUint = !anyFloat && args.some((a) => a.isUint);
        if ((fnName === 'int' || fnName === 'trunc') && args.length === 1) return coerceStaticScalar(Math.trunc(args[0].value), {});
        if (fnName === 'uint' && args.length === 1) return coerceStaticScalar(Math.trunc(args[0].value), { isUint: true });
        if (fnName === 'float' && args.length === 1) return coerceStaticScalar(args[0].value, { isFloat: true });
        if (fnName === 'bool' && args.length === 1) return coerceStaticScalar(args[0].value !== 0 ? 1 : 0, { isBool: true });
        if (fnName === 'abs' && args.length === 1) return coerceStaticScalar(Math.abs(args[0].value), { isFloat: args[0].isFloat, isUint: args[0].isUint });
        if (fnName === 'floor' && args.length === 1) return coerceStaticScalar(Math.floor(args[0].value), { isFloat: true });
        if (fnName === 'ceil' && args.length === 1) return coerceStaticScalar(Math.ceil(args[0].value), { isFloat: true });
        if (fnName === 'round' && args.length === 1) return coerceStaticScalar(Math.round(args[0].value), { isFloat: true });
        if (fnName === 'min' && args.length >= 2) return coerceStaticScalar(Math.min(...args.map((a) => a.value)), { isFloat: anyFloat, isUint: anyUint });
        if (fnName === 'max' && args.length >= 2) return coerceStaticScalar(Math.max(...args.map((a) => a.value)), { isFloat: anyFloat, isUint: anyUint });
        if (fnName === 'clamp' && args.length === 3) {
          return coerceStaticScalar(Math.min(Math.max(args[0].value, args[1].value), args[2].value), { isFloat: anyFloat, isUint: anyUint });
        }
        if (fnName === 'sqrt' && args.length === 1 && args[0].value >= 0) return coerceStaticScalar(Math.sqrt(args[0].value), { isFloat: true });
        if (fnName === 'inversesqrt' && args.length === 1 && args[0].value > 0) return coerceStaticScalar(1 / Math.sqrt(args[0].value), { isFloat: true });
        if (fnName === 'pow' && args.length === 2) {
          const r = Math.pow(args[0].value, args[1].value);
          return Number.isFinite(r) ? coerceStaticScalar(r, { isFloat: true }) : null;
        }
        if (fnName === 'exp' && args.length === 1) {
          const r = Math.exp(args[0].value);
          return Number.isFinite(r) ? coerceStaticScalar(r, { isFloat: true }) : null;
        }
        if (fnName === 'exp2' && args.length === 1) {
          const r = Math.pow(2, args[0].value);
          return Number.isFinite(r) ? coerceStaticScalar(r, { isFloat: true }) : null;
        }
        if (fnName === 'log' && args.length === 1 && args[0].value > 0) return coerceStaticScalar(Math.log(args[0].value), { isFloat: true });
        if (fnName === 'log2' && args.length === 1 && args[0].value > 0) return coerceStaticScalar(Math.log2(args[0].value), { isFloat: true });
        if (fnName === 'sin' && args.length === 1) return coerceStaticScalar(Math.sin(args[0].value), { isFloat: true });
        if (fnName === 'cos' && args.length === 1) return coerceStaticScalar(Math.cos(args[0].value), { isFloat: true });
        if (fnName === 'tan' && args.length === 1) {
          const r = Math.tan(args[0].value);
          return Number.isFinite(r) ? coerceStaticScalar(r, { isFloat: true }) : null;
        }
        if (fnName === 'asin' && args.length === 1 && args[0].value >= -1 && args[0].value <= 1) return coerceStaticScalar(Math.asin(args[0].value), { isFloat: true });
        if (fnName === 'acos' && args.length === 1 && args[0].value >= -1 && args[0].value <= 1) return coerceStaticScalar(Math.acos(args[0].value), { isFloat: true });
        if (fnName === 'atan' && args.length === 1) return coerceStaticScalar(Math.atan(args[0].value), { isFloat: true });
        if (fnName === 'atan' && args.length === 2) return coerceStaticScalar(Math.atan2(args[0].value, args[1].value), { isFloat: true });
        if (fnName === 'sign' && args.length === 1) return coerceStaticScalar(Math.sign(args[0].value), { isFloat: args[0].isFloat, isUint: args[0].isUint });
        if (fnName === 'fract' && args.length === 1) return coerceStaticScalar(args[0].value - Math.floor(args[0].value), { isFloat: true });
        if (fnName === 'mod' && args.length === 2 && args[1].value !== 0) {
          return coerceStaticScalar(args[0].value - args[1].value * Math.floor(args[0].value / args[1].value), { isFloat: true });
        }
        if (fnName === 'mix' && args.length === 3) {
          return coerceStaticScalar(args[0].value * (1 - args[2].value) + args[1].value * args[2].value, { isFloat: true });
        }
        if (fnName === 'step' && args.length === 2) {
          return coerceStaticScalar(args[1].value < args[0].value ? 0 : 1, { isFloat: true });
        }
        if (fnName === 'smoothstep' && args.length === 3 && args[1].value > args[0].value) {
          const t = Math.min(Math.max((args[2].value - args[0].value) / (args[1].value - args[0].value), 0), 1);
          return coerceStaticScalar(t * t * (3 - 2 * t), { isFloat: true });
        }
        return allowUnknown ? { unknown: true } : null;
      };
      const parseTernary = () => {
        const cond = parseLogicalOr();
        if (!cond) return null;
        if (peek()?.kind === 'op' && peek().value === '?') {
          consume();
          const tBranch = parseTernary();
          if (!tBranch || peek()?.kind !== 'op' || peek().value !== ':') return null;
          consume();
          const fBranch = parseTernary();
          if (!fBranch) return null;
          if (cond.unknown) return allowUnknown ? { unknown: true } : null;
          return cond.value !== 0 ? tBranch : fBranch;
        }
        return cond;
      };
      const parseLogicalOr = () => {
        let left = parseLogicalAnd();
        if (!left) return null;
        while (peek()?.kind === 'op' && peek().value === '||') {
          consume();
          const right = parseLogicalAnd();
          if (!right) return null;
          if ((!left.unknown && left.value !== 0) || (!right.unknown && right.value !== 0)) {
            left = coerceStaticScalar(1, { isBool: true });
          } else if (left.unknown || right.unknown) {
            left = allowUnknown ? { unknown: true, isBool: true } : null;
            if (!left) return null;
          } else {
            left = coerceStaticScalar(0, { isBool: true });
          }
        }
        return left;
      };
      const parseLogicalAnd = () => {
        let left = parseBitOr();
        if (!left) return null;
        while (peek()?.kind === 'op' && peek().value === '&&') {
          consume();
          const right = parseBitOr();
          if (!right) return null;
          if ((!left.unknown && left.value === 0) || (!right.unknown && right.value === 0)) {
            left = coerceStaticScalar(0, { isBool: true });
          } else if (left.unknown || right.unknown) {
            left = allowUnknown ? { unknown: true, isBool: true } : null;
            if (!left) return null;
          } else {
            left = coerceStaticScalar(1, { isBool: true });
          }
        }
        return left;
      };
      const parseBitOr = () => {
        let left = parseBitXor();
        if (!left) return null;
        while (peek()?.kind === 'op' && peek().value === '|') {
          consume();
          const right = parseBitXor();
          if (!right) return null;
          if (left.unknown || right.unknown) {
            if (!allowUnknown) return null;
            left = { unknown: true };
            continue;
          }
          if (left.isFloat || right.isFloat) return null;
          left = makeInt(Math.trunc(left.value) | Math.trunc(right.value), Boolean(left.isUint || right.isUint));
        }
        return left;
      };
      const parseBitXor = () => {
        let left = parseBitAnd();
        if (!left) return null;
        while (peek()?.kind === 'op' && peek().value === '^') {
          consume();
          const right = parseBitAnd();
          if (!right) return null;
          if (left.unknown || right.unknown) {
            if (!allowUnknown) return null;
            left = { unknown: true };
            continue;
          }
          if (left.isFloat || right.isFloat) return null;
          left = makeInt(Math.trunc(left.value) ^ Math.trunc(right.value), Boolean(left.isUint || right.isUint));
        }
        return left;
      };
      const parseBitAnd = () => {
        let left = parseEq();
        if (!left) return null;
        while (peek()?.kind === 'op' && peek().value === '&') {
          consume();
          const right = parseEq();
          if (!right) return null;
          if (left.unknown || right.unknown) {
            if (!allowUnknown) return null;
            left = { unknown: true };
            continue;
          }
          if (left.isFloat || right.isFloat) return null;
          left = makeInt(Math.trunc(left.value) & Math.trunc(right.value), Boolean(left.isUint || right.isUint));
        }
        return left;
      };
      const parseEq = () => {
        let left = parseRel();
        if (!left) return null;
        while (peek()?.kind === 'op' && (peek().value === '==' || peek().value === '!=')) {
          const op = consume().value;
          const right = parseRel();
          if (!right) return null;
          if (left.unknown || right.unknown) {
            if (!allowUnknown) return null;
            left = { unknown: true, isBool: true };
            continue;
          }
          left = coerceStaticScalar((op === '==' ? left.value === right.value : left.value !== right.value) ? 1 : 0, { isBool: true });
        }
        return left;
      };
      const parseRel = () => {
        let left = parseShift();
        if (!left) return null;
        while (peek()?.kind === 'op' && ['<', '<=', '>', '>='].includes(peek().value)) {
          const op = consume().value;
          const right = parseShift();
          if (!right) return null;
          if (left.unknown || right.unknown) {
            if (!allowUnknown) return null;
            left = { unknown: true, isBool: true };
            continue;
          }
          const okRel = op === '<' ? left.value < right.value
            : op === '<=' ? left.value <= right.value
              : op === '>' ? left.value > right.value
                : left.value >= right.value;
          left = coerceStaticScalar(okRel ? 1 : 0, { isBool: true });
        }
        return left;
      };
      const parseShift = () => {
        let left = parseAdd();
        if (!left) return null;
        while (peek()?.kind === 'op' && (peek().value === '<<' || peek().value === '>>')) {
          const op = consume().value;
          const right = parseAdd();
          if (!right) return null;
          if (left.unknown || right.unknown) {
            if (!allowUnknown) return null;
            left = { unknown: true };
            continue;
          }
          if (left.isFloat || right.isFloat) return null;
          const rInt = right.isUint ? (Math.trunc(right.value) >>> 0) : Math.trunc(right.value);
          if (rInt < 0 || rInt >= 32) return null;
          if (left.isUint) {
            const uLeft = Math.trunc(left.value) >>> 0;
            left = makeInt(op === '<<' ? (uLeft << rInt) : (uLeft >>> rInt), true);
          } else {
            const sLeft = Math.trunc(left.value) | 0;
            left = makeInt(op === '<<' ? (sLeft << rInt) : (sLeft >> rInt), false);
          }
        }
        return left;
      };
      const parseAdd = () => {
        let left = parseMul();
        if (!left) return null;
        while (peek()?.kind === 'op' && (peek().value === '+' || peek().value === '-')) {
          const op = consume().value;
          const right = parseMul();
          if (!right) return null;
          if (left.unknown || right.unknown) {
            if (!allowUnknown) return null;
            left = { unknown: true };
            continue;
          }
          const resFloat = Boolean(left.isFloat || right.isFloat);
          const resUint = !resFloat && Boolean(left.isUint || right.isUint);
          const val = op === '+' ? left.value + right.value : left.value - right.value;
          left = resFloat ? coerceStaticScalar(val, { isFloat: true }) : makeInt(val, resUint);
        }
        return left;
      };
      const parseMul = () => {
        let left = parseUnary();
        if (!left) return null;
        while (peek()?.kind === 'op' && ['*', '/', '%'].includes(peek().value)) {
          const op = consume().value;
          const right = parseUnary();
          if (!right) return null;
          if (left.unknown || right.unknown) {
            if (!allowUnknown) return null;
            left = { unknown: true };
            continue;
          }
          const resFloat = Boolean(left.isFloat || right.isFloat);
          const resUint = !resFloat && Boolean(left.isUint || right.isUint);
          if (op === '*') {
            const val = left.value * right.value;
            left = resFloat ? coerceStaticScalar(val, { isFloat: true }) : makeInt(val, resUint);
          } else if (op === '/') {
            if (right.value === 0) return null;
            if (!resFloat) {
              left = makeInt(Math.trunc(left.value / right.value), resUint);
            } else {
              left = coerceStaticScalar(left.value / right.value, { isFloat: true });
            }
          } else {
            if (resFloat || right.value === 0) return null;
            left = makeInt(Math.trunc(left.value) % Math.trunc(right.value), resUint);
          }
        }
        return left;
      };
      const parseUnary = () => {
        if (peek()?.kind === 'op' && ['+', '-', '!', '~'].includes(peek().value)) {
          const op = consume().value;
          const v = parseUnary();
          if (!v) return null;
          if (v.unknown) return allowUnknown ? { unknown: true } : null;
          if (op === '-') return v.isFloat ? coerceStaticScalar(-v.value, { isFloat: true }) : makeInt(-v.value, v.isUint);
          if (op === '+') return v;
          if (op === '!') return coerceStaticScalar(v.value === 0 ? 1 : 0, { isBool: true });
          if (v.isFloat) return null;
          return makeInt(~Math.trunc(v.value), v.isUint);
        }
        return parsePrimary();
      };
      const parsePrimary = () => {
        const tok = peek();
        if (!tok) return null;
        if (tok.kind === 'num') { consume(); return { value: tok.value, isFloat: tok.isFloat, isUint: Boolean(tok.isUint), isBool: false, unknown: false }; }
        if (tok.kind === 'op' && tok.value === '(') {
          consume();
          const v = parseTernary();
          if (!v || peek()?.kind !== 'op' || peek().value !== ')') return null;
          consume();
          return v;
        }
        if (tok.kind === 'id') {
          consume();
          if (isPreprocessorIf && tok.value === 'defined') {
            if (peek()?.kind === 'op' && peek().value === '(') {
              consume();
              const nt = peek();
              if (!nt || nt.kind !== 'id') return null;
              consume();
              if (peek()?.kind !== 'op' || peek().value !== ')') return null;
              consume();
              return coerceStaticScalar(definedMacros.has(nt.value) ? 1 : 0, { isBool: true });
            }
            const nt = peek();
            if (!nt || nt.kind !== 'id') return null;
            consume();
            return coerceStaticScalar(definedMacros.has(nt.value) ? 1 : 0, { isBool: true });
          }
          if (peek()?.kind === 'op' && peek().value === '(') {
            consume();
            const args = [];
            if (!(peek()?.kind === 'op' && peek().value === ')')) {
              while (true) {
                const av = parseTernary();
                if (!av) return null;
                args.push(av);
                if (peek()?.kind === 'op' && peek().value === ',') { consume(); continue; }
                break;
              }
            }
            if (peek()?.kind !== 'op' || peek().value !== ')') return null;
            consume();
            return evalBuiltin(tok.value, args);
          }
          if (tok.value === 'true') return coerceStaticScalar(1, { isBool: true });
          if (tok.value === 'false') return coerceStaticScalar(0, { isBool: true });
          if (constEnv.has(tok.value)) {
            const sym = constEnv.get(tok.value);
            return sym ? { ...sym, unknown: false } : (allowUnknown ? { unknown: true } : null);
          }
          if (isPreprocessorIf) return coerceStaticScalar(0, {});
          return allowUnknown ? { unknown: true } : null;
        }
        return null;
      };
      const result = parseTernary();
      if (!result || pos !== tokens.length) return null;
      if (result.unknown) return allowUnknown ? result : null;
      if (!Number.isFinite(result.value)) return null;
      return result;
    };
    const expandMacrosText = (text, activeMacros, funcMacros = new Map()) => {
      if (typeof text !== 'string') return text;
      const hasObj = activeMacros && activeMacros.size > 0;
      const hasFunc = funcMacros && funcMacros.size > 0;
      if (!hasObj && !hasFunc) return text;
      const splitTopMacroArgs = (argStr) => {
        const trimmed = argStr.trim();
        if (!trimmed) return [];
        const args = [];
        let start = 0;
        let d = 0;
        for (let k = 0; k < argStr.length; k++) {
          const ch = argStr[k];
          if (ch === '(') d++;
          else if (ch === ')') d = Math.max(0, d - 1);
          else if (ch === ',' && d === 0) {
            args.push(argStr.slice(start, k).trim());
            start = k + 1;
          }
        }
        args.push(argStr.slice(start).trim());
        return args;
      };
      let cur = text;
      for (let round = 0; round < 16; round++) {
        let changed = false;
        if (hasFunc) {
          let rebuilt = '';
          let idx = 0;
          const callRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
          let cm;
          while ((cm = callRe.exec(cur)) !== null) {
            const name = cm[1];
            if (!funcMacros.has(name)) continue;
            if (cm.index > 0 && cur[cm.index - 1] === '.') continue;
            const macro = funcMacros.get(name);
            let depth = 1;
            let k = cm.index + cm[0].length;
            while (k < cur.length && depth > 0) {
              if (cur[k] === '(') depth++;
              else if (cur[k] === ')') depth--;
              k++;
            }
            if (depth !== 0) continue;
            const inner = cur.slice(cm.index + cm[0].length, k - 1);
            const args = splitTopMacroArgs(inner);
            if (args.length !== macro.params.length) continue;
            const pMap = new Map();
            for (let pi = 0; pi < macro.params.length; pi++) pMap.set(macro.params[pi], args[pi]);
            const expandedBody = macro.body.replace(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g, (m, p, off, str) => {
              if (off > 0 && str[off - 1] === '.') return m;
              return pMap.has(p) ? pMap.get(p) : m;
            });
            rebuilt += cur.slice(idx, cm.index) + expandedBody;
            idx = k;
            callRe.lastIndex = k;
            changed = true;
          }
          if (idx > 0) cur = rebuilt + cur.slice(idx);
        }
        if (hasObj) {
          const next = cur.replace(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g, (full, id, offset, fullStr) => {
            if (!activeMacros.has(id)) return full;
            if (offset > 0 && fullStr[offset - 1] === '.') return full;
            const rhs = activeMacros.get(id);
            if (typeof rhs !== 'string') return full;
            changed = true;
            return rhs;
          });
          cur = next;
        }
        if (!changed) break;
      }
      return cur;
    };
    const evalPreprocessorIf = (condText, activeMacros, funcMacros = new Map()) => {
      let cur = String(condText || '');
      const isMacroDefined = (name) => activeMacros.has(name) || funcMacros.has(name);
      cur = cur.replace(/\bdefined\s*\(\s*([A-Za-z_]\w*)\s*\)/g, (_, name) => (isMacroDefined(name) ? ' 1 ' : ' 0 '));
      cur = cur.replace(/\bdefined\s+([A-Za-z_]\w*)\b/g, (_, name) => (isMacroDefined(name) ? ' 1 ' : ' 0 '));
      const expanded = expandMacrosText(cur, activeMacros, funcMacros);
      const definedUnion = new Map(activeMacros);
      for (const k of funcMacros.keys()) {
        if (!definedUnion.has(k)) definedUnion.set(k, '1');
      }
      const res = evalStaticTyped(expanded, new Map(), { isPreprocessorIf: true, definedMacros: definedUnion });
      return res !== null ? res.value !== 0 : false;
    };
    const preprocessActiveGlsl = (shaderSrc) => {
      const lines = String(shaderSrc || '').replace(/\\\r?\n/g, ' ').split(/\r?\n/);
      const activeMacros = new Map([['GL_ES', '1'], ['__VERSION__', '300'], ['GL_FRAGMENT_PRECISION_HIGH', '1']]);
      const funcMacros = new Map();
      const condStack = [];
      const isLineActive = () => condStack.length === 0 || condStack[condStack.length - 1].active;
      const outLines = [];
      for (const line of lines) {
        const pm = line.match(/^\s*#\s*([A-Za-z_]\w*)(.*)$/);
        if (pm) {
          const dir = pm[1];
          const rest = (pm[2] || '').trim();
          if (dir === 'version') {
            if (isLineActive()) {
              const vm = rest.match(/^(\d+)/);
              if (vm) activeMacros.set('__VERSION__', vm[1]);
            }
            continue;
          }
          if (dir === 'ifdef' || dir === 'ifndef') {
            const nm = rest.match(/^([A-Za-z_]\w*)/)?.[1] || '';
            const parentActive = isLineActive();
            const isDef = activeMacros.has(nm) || funcMacros.has(nm);
            const hit = dir === 'ifdef' ? isDef : !isDef;
            const active = parentActive && hit;
            condStack.push({ parentActive, branchTaken: active, active });
            continue;
          }
          if (dir === 'if') {
            const parentActive = isLineActive();
            const hit = parentActive ? evalPreprocessorIf(rest, activeMacros, funcMacros) : false;
            const active = parentActive && hit;
            condStack.push({ parentActive, branchTaken: active, active });
            continue;
          }
          if (dir === 'elif') {
            if (condStack.length > 0) {
              const top = condStack[condStack.length - 1];
              const hit = (top.parentActive && !top.branchTaken) ? evalPreprocessorIf(rest, activeMacros, funcMacros) : false;
              top.active = hit;
              if (hit) top.branchTaken = true;
            }
            continue;
          }
          if (dir === 'else') {
            if (condStack.length > 0) {
              const top = condStack[condStack.length - 1];
              top.active = top.parentActive && !top.branchTaken;
              if (top.active) top.branchTaken = true;
            }
            continue;
          }
          if (dir === 'endif') {
            if (condStack.length > 0) condStack.pop();
            continue;
          }
          if (!isLineActive()) continue;
          if (dir === 'define') {
            const fnDef = line.match(/^\s*#\s*define\s+([A-Za-z_]\w*)\(([^)]*)\)(?:\s+(.*))?$/);
            if (fnDef) {
              activeMacros.delete(fnDef[1]);
              const params = fnDef[2].split(',').map((p) => p.trim()).filter(Boolean);
              funcMacros.set(fnDef[1], { params, body: (fnDef[3] || '').trim() });
              continue;
            }
            const objDef = line.match(/^\s*#\s*define\s+([A-Za-z_]\w*)(?:\s+(.*))?$/);
            if (objDef) {
              funcMacros.delete(objDef[1]);
              const rhs = (objDef[2] || '').trim();
              activeMacros.set(objDef[1], rhs);
            }
            continue;
          }
          if (dir === 'undef') {
            const um = rest.match(/^([A-Za-z_]\w*)/);
            if (um) {
              activeMacros.delete(um[1]);
              funcMacros.delete(um[1]);
            }
            continue;
          }
          continue;
        }
        if (!isLineActive()) continue;
        outLines.push(expandMacrosText(line, activeMacros, funcMacros));
      }
      return outLines.join('\n');
    };
    const isDynamicAngleMinExpr = (expr, constEnv) => {
      if (evalStaticTyped(expr, constEnv) !== null) return false;
      const minRe = /\bmin\s*\(/g;
      let mm;
      while ((mm = minRe.exec(expr)) !== null) {
        let depth = 1;
        let i = mm.index + mm[0].length;
        while (i < expr.length && depth > 0) {
          if (expr[i] === '(') depth++;
          else if (expr[i] === ')') depth--;
          i++;
        }
        if (depth !== 0) continue;
        const inner = expr.slice(mm.index + mm[0].length, i - 1);
        if (evalStaticTyped(`min(${inner})`, constEnv) !== null) continue;
        const ids = inner.match(/\b[A-Za-z_][A-Za-z0-9_]*/g) || [];
        const hasRuntimeId = ids.some((id) => {
          if (GLSL_NON_RUNTIME_TOKENS.has(id)) return false;
          if (constEnv.has(id)) return constEnv.get(id) === null;
          return true;
        });
        if (hasRuntimeId) return true;
      }
      return false;
    };
    const collectTopAndClauses = (expr) => {
      const stripped = stripOuterBalancedParens(expr);
      const clauses = [];
      let pStart = 0;
      let d = 0;
      let foundTopAnd = false;
      for (let k = 0; k < stripped.length; k++) {
        const ch = stripped[k];
        if (ch === '(') d++;
        else if (ch === ')') d = Math.max(0, d - 1);
        else if (d === 0 && stripped.slice(k, k + 2) === '&&') {
          foundTopAnd = true;
          clauses.push(stripped.slice(pStart, k));
          pStart = k + 2;
          k++;
        }
      }
      if (!foundTopAnd) return [stripped];
      clauses.push(stripped.slice(pStart));
      return clauses.flatMap((c) => collectTopAndClauses(c));
    };
    const parseForLoopHeaderParts = ({ initClause, condClause, updateClause }, visibleConsts) => {
      const initClean = stripOuterBalancedParens(initClause);
      const initM = initClean.match(/^(?:(?:(?:lowp|mediump|highp)\s+)*(?:(int|uint|float)\s+)(?:(?:lowp|mediump|highp)\s+)?)?([A-Za-z_]\w*)\s*=\s*(.+)$/);
      if (!initM) return null;
      if (/^(?:lowp|mediump|highp|int|uint|float|bool|vec[234]|mat[234])$/.test(initM[2])) return null;
      const declVarKind = initM[1] || null;
      const varName = initM[2];
      const initExpr = initM[3].trim();
      const startTypedRaw = evalStaticTyped(initExpr, visibleConsts);
      const effVarKind = declVarKind || (startTypedRaw?.isFloat ? 'float' : startTypedRaw?.isUint ? 'uint' : 'int');
      const oneLit = effVarKind === 'uint' ? '1u' : effVarKind === 'float' ? '1.0' : '1';

      const upd = stripOuterBalancedParens(updateClause);
      let stepExpr = null;
      const prefixM = upd.match(/^(\+\+|--)\s*(.+)$/);
      const postfixM = upd.match(/^(.+?)\s*(\+\+|--)$/);
      if (prefixM && stripOuterBalancedParens(prefixM[2]) === varName) {
        stepExpr = `(${varName}) ${prefixM[1][0]} ${oneLit}`;
      } else if (postfixM && stripOuterBalancedParens(postfixM[1]) === varName) {
        stepExpr = `(${varName}) ${postfixM[2][0]} ${oneLit}`;
      } else {
        let depth = 0;
        let assignOp = null;
        let opIdx = -1;
        for (let k = 0; k < upd.length; k++) {
          const ch = upd[k];
          if (ch === '(') depth++;
          else if (ch === ')') depth = Math.max(0, depth - 1);
          else if (depth === 0) {
            const two = upd.slice(k, k + 2);
            if (['+=', '-=', '*=', '/='].includes(two)) {
              assignOp = two;
              opIdx = k;
              break;
            }
            if (ch === '=' && upd[k - 1] !== '!' && upd[k - 1] !== '<' && upd[k - 1] !== '>' && upd[k - 1] !== '=' && upd[k + 1] !== '=') {
              assignOp = '=';
              opIdx = k;
              break;
            }
          }
        }
        if (assignOp && opIdx > 0) {
          const lhs = stripOuterBalancedParens(upd.slice(0, opIdx));
          const rhs = upd.slice(opIdx + assignOp.length).trim();
          if (lhs === varName && rhs.length > 0) {
            stepExpr = assignOp === '='
              ? rhs
              : `(${varName}) ${assignOp[0]} (${rhs})`;
          }
        }
      }

      const condPieces = collectTopAndClauses(condClause);
      const flipOp = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '!=': '!=' };
      const varCheckReL = /^(.+?)\s*(<=|<|>=|>|!=)\s*(.+)$/;
      const constraints = [];
      for (const rawPiece of condPieces) {
        const piece = stripOuterBalancedParens(rawPiece);
        const m = piece.match(varCheckReL);
        if (!m) continue;
        const lhsClean = stripOuterBalancedParens(m[1]);
        const rhsClean = stripOuterBalancedParens(m[3]);
        if (lhsClean === varName) {
          constraints.push({ op: m[2], boundExpr: rhsClean });
        } else if (rhsClean === varName) {
          constraints.push({ op: flipOp[m[2]], boundExpr: lhsClean });
        }
      }
      return { varName, varKind: effVarKind, initExpr, condClause, stepExpr, constraints };
    };
    const scanExpandedShaderLoops = (expandedSrc) => {
      const scopeStack = [new Map()];
      const snapshotConsts = () => {
        const snap = new Map();
        for (const sc of scopeStack) {
          for (const [k, v] of sc.entries()) snap.set(k, v);
        }
        return snap;
      };
      const foundLoops = [];
      const foundSmoothsteps = [];
      let pos = 0;
      const len = expandedSrc.length;
      const constDeclPrefixRe = /^(?:(?:lowp|mediump|highp)\s+)*const\s+(?:(?:lowp|mediump|highp)\s+)*(?:int|uint|float|bool)\s+/;
      while (pos < len) {
        const ch = expandedSrc[pos];
        if (ch === '{') {
          scopeStack.push(new Map());
          pos++;
          continue;
        }
        if (ch === '}') {
          if (scopeStack.length > 1) scopeStack.pop();
          pos++;
          continue;
        }
        const atWordStart = pos === 0 || !/[A-Za-z0-9_]/.test(expandedSrc[pos - 1]);
        if (atWordStart) {
          const sub = expandedSrc.slice(pos);
          const constM = sub.match(constDeclPrefixRe);
          if (constM) {
            let scan = pos + constM[0].length;
            let pDepth = 0;
            let semiIdx = -1;
            let aborted = false;
            while (scan < len) {
              const sc = expandedSrc[scan];
              if (sc === '(') pDepth++;
              else if (sc === ')') {
                if (pDepth === 0) { aborted = true; break; }
                pDepth--;
              } else if (sc === '{' || sc === '}') {
                aborted = true;
                break;
              } else if (sc === ';' && pDepth === 0) {
                semiIdx = scan;
                break;
              }
              scan++;
            }
            if (!aborted && semiIdx > pos) {
              const declTypeM = constM[0].match(/\b(int|uint|float|bool)\b/);
              const declType = declTypeM ? declTypeM[1] : null;
              const declListStr = expandedSrc.slice(pos + constM[0].length, semiIdx);
              const declarators = [];
              let ds = 0;
              let dp = 0;
              for (let k = 0; k < declListStr.length; k++) {
                if (declListStr[k] === '(') dp++;
                else if (declListStr[k] === ')') dp = Math.max(0, dp - 1);
                else if (declListStr[k] === ',' && dp === 0) {
                  declarators.push(declListStr.slice(ds, k));
                  ds = k + 1;
                }
              }
              declarators.push(declListStr.slice(ds));
              const curSnap = snapshotConsts();
              for (const dItem of declarators) {
                const dm = dItem.trim().match(/^([A-Za-z_]\w*)\s*=\s*(.+)$/);
                if (dm) {
                  const rawVal = evalStaticTyped(dm[2].trim(), curSnap);
                  const valObj = rawVal && declType
                    ? coerceStaticScalar(rawVal.value, {
                        isFloat: declType === 'float',
                        isUint: declType === 'uint',
                        isBool: declType === 'bool',
                      })
                    : rawVal;
                  scopeStack[scopeStack.length - 1].set(dm[1], valObj);
                  curSnap.set(dm[1], valObj);
                }
              }
              pos = semiIdx + 1;
              continue;
            }
          }
          const forM = sub.match(/^for\s*\(/);
          if (forM) {
            let depth = 1;
            let k = pos + forM[0].length;
            while (k < len && depth > 0) {
              if (expandedSrc[k] === '(') depth++;
              else if (expandedSrc[k] === ')') depth--;
              k++;
            }
            if (depth === 0) {
              const headerRaw = expandedSrc.slice(pos + forM[0].length, k - 1);
              const parts = [];
              let pStart = 0;
              let pDepth = 0;
              for (let m = 0; m < headerRaw.length; m++) {
                const c = headerRaw[m];
                if (c === '(') pDepth++;
                else if (c === ')') pDepth = Math.max(0, pDepth - 1);
                else if (c === ';' && pDepth === 0) {
                  parts.push(headerRaw.slice(pStart, m));
                  pStart = m + 1;
                }
              }
              parts.push(headerRaw.slice(pStart));
              if (parts.length === 3) {
                foundLoops.push({
                  header: { initClause: parts[0].trim(), condClause: parts[1].trim(), updateClause: parts[2].trim() },
                  visibleConsts: snapshotConsts(),
                });
              }
              pos = k;
              continue;
            }
          }
          const smoothM = sub.match(/^smoothstep\s*\(/);
          if (smoothM) {
            let depth = 1;
            let k = pos + smoothM[0].length;
            while (k < len && depth > 0) {
              if (expandedSrc[k] === '(') depth++;
              else if (expandedSrc[k] === ')') depth--;
              k++;
            }
            if (depth === 0) {
              const inner = expandedSrc.slice(pos + smoothM[0].length, k - 1);
              const smArgs = [];
              let aStart = 0;
              let aDepth = 0;
              for (let m = 0; m < inner.length; m++) {
                const c = inner[m];
                if (c === '(') aDepth++;
                else if (c === ')') aDepth = Math.max(0, aDepth - 1);
                else if (c === ',' && aDepth === 0) {
                  smArgs.push(inner.slice(aStart, m).trim());
                  aStart = m + 1;
                }
              }
              smArgs.push(inner.slice(aStart).trim());
              if (smArgs.length === 3) {
                foundSmoothsteps.push({
                  arg0: smArgs[0],
                  arg1: smArgs[1],
                  visibleConsts: snapshotConsts(),
                });
              }
              pos += smoothM[0].length;
              continue;
            }
          }
        }
        pos++;
      }
      return { loops: foundLoops, smoothsteps: foundSmoothsteps };
    };

    const MAX_ANGLE_SIM_STEPS = 10000;
    for (const fp of glslFiles) {
      const raw = fs.readFileSync(fp, 'utf8');
      const stripped = stripCommentsPreservingStrings(raw, { stripInsideStrings: true });
      const shaders = splitGlslShaders(stripped);
      if (shaders.length === 0) continue;
      for (let sIdx = 0; sIdx < shaders.length; sIdx++) {
        const shaderSrc = shaders[sIdx];
        const expandedSrc = preprocessActiveGlsl(shaderSrc);
        const hasHeavy3DNoise = /\bfbm3\s*\(/.test(expandedSrc);
        const { loops: loopEntries, smoothsteps: smoothEntries } = scanExpandedShaderLoops(expandedSrc);
        for (const { header, visibleConsts } of loopEntries) {
          const parsedLoop = parseForLoopHeaderParts(header, visibleConsts);
          if (!parsedLoop) continue;
          const { varName, varKind, initExpr, condClause, stepExpr, constraints } = parsedLoop;
          if (isDynamicAngleMinExpr(initExpr, visibleConsts)) continue;
          const startTypedRaw = evalStaticTyped(initExpr, visibleConsts);
          const startTyped = startTypedRaw
            ? coerceStaticScalar(startTypedRaw.value, { isFloat: varKind === 'float', isUint: varKind === 'uint' })
            : null;

          let knownMinIter = null;
          const indeterminateBounds = [];
          if (startTyped && stepExpr) {
            const simEnv = new Map(visibleConsts);
            let cur = startTyped;
            let iters = 0;
            let sawUnknown = false;
            let terminated = false;
            let failedStep = false;
            while (iters < MAX_ANGLE_SIM_STEPS) {
              simEnv.set(varName, cur);
              const condRes = evalStaticTyped(condClause, simEnv, { allowUnknown: true });
              if (!condRes) {
                failedStep = true;
                break;
              }
              if (condRes.unknown) {
                sawUnknown = true;
              } else if (condRes.value === 0) {
                terminated = true;
                break;
              }
              iters++;
              const nextVal = evalStaticTyped(stepExpr, simEnv);
              if (!nextVal) {
                failedStep = true;
                break;
              }
              const coercedNext = coerceStaticScalar(nextVal.value, { isFloat: varKind === 'float', isUint: varKind === 'uint' });
              if (!coercedNext || coercedNext.value === cur.value) {
                if (!sawUnknown) {
                  iters = MAX_ANGLE_SIM_STEPS;
                  terminated = true;
                } else {
                  failedStep = true;
                }
                break;
              }
              cur = coercedNext;
            }
            if (!failedStep && (terminated || !sawUnknown)) {
              knownMinIter = iters;
            }
          }

          if (knownMinIter === null) {
            for (const { op, boundExpr } of constraints) {
              const bt = evalStaticTyped(boundExpr, visibleConsts);
              const bVal = bt ? bt.value : null;
              if (bVal === null) continue;
              const effMag = (op === '<=' || op === '>=') ? Math.abs(bVal) + 1 : Math.abs(bVal);
              indeterminateBounds.push({ op, boundExpr, effMag });
            }
          }

          const violates =
            (knownMinIter !== null && knownMinIter >= 20) ||
            (knownMinIter === null && indeterminateBounds.some((b) => b.effMag >= 20));
          if (violates) {
            const tag = shaders.length > 1 ? `#${sIdx + 1}, ` : '';
            const firstInd = indeterminateBounds.find((b) => b.effMag >= 20);
            const countDesc = knownMinIter !== null
              ? `iters=${knownMinIter}`
              : `bound=${firstInd.op}${firstInd.boundExpr}, iter=indeterminate`;
            const item = `${path.relative(projectDir, fp)} (${tag}${countDesc})`;
            if (hasHeavy3DNoise || strictAngle) unguardedHighRisk.push(item);
            else unguardedWarn.push(item);
          }
        }
        for (const { arg0, arg1, visibleConsts } of smoothEntries) {
          const e0 = evalStaticTyped(arg0, visibleConsts);
          const e1 = evalStaticTyped(arg1, visibleConsts);
          if (e0 && e1 && Number.isFinite(e0.value) && Number.isFinite(e1.value) && e0.value >= e1.value) {
            const tag = shaders.length > 1 ? `#${sIdx + 1}, ` : '';
            reversedSmoothsteps.push(`${path.relative(projectDir, fp)} (${tag}${arg0} [${e0.value}] >= ${arg1} [${e1.value}])`);
          }
        }
      }
    }
    if (reversedSmoothsteps.length > 0) {
      ok = false;
      console.error(`  [FAIL] Reversed/degenerate GLSL smoothstep(a, b, x) with a >= b: ${reversedSmoothsteps.slice(0, 6).join(', ')}`);
    }
    if (unguardedHighRisk.length > 0) {
      ok = false;
      console.error(`  [FAIL] High-risk WebGL2 loops (>=20 with fbm3 or --strict-angle) missing #define ZERO: ${unguardedHighRisk.join(', ')}`);
    } else if (unguardedWarn.length > 0) {
      console.warn(`  [WARN] WebGL2 loops >= 20 without #define ZERO (recommend adding on Windows ANGLE): ${unguardedWarn.join(', ')}`);
    } else if (reversedSmoothsteps.length === 0) {
      console.log(`  [PASS] WebGL2 ANGLE & GLSL Guard: checked ${glslFiles.length} shader files, 0 unguarded loops (>=20) and 0 reversed smoothsteps`);
    }
  }

  const remoteFontCdnRe = /(?:https?:)?\/\/(?:fonts\.googleapis\.com|fonts\.gstatic\.com|fonts\.bunny\.net|use\.typekit\.net|fonts\.cdnfonts\.com)/i;
  const remoteFontHits = [];
  const missingLocalFonts = [];
  let hasAtFontFace = false;
  let hasDocFontsWait = false;
  const isPluginRepoScan =
    srcRel === 'skills' &&
    (fs.existsSync(path.join(projectDir, 'plugin.json')) ||
      fs.existsSync(path.join(projectDir, '.zcode-plugin', 'plugin.json')));
  const checkFontFileExists = (relPath, srcFile) => {
    const cleanRel = relPath.replace(/^\/+/, '');
    const fullFontPath = path.join(projectDir, 'public', cleanRel);
    const hasPublicFont = fs.existsSync(fullFontPath) && fs.statSync(fullFontPath).size > 0;
    const pluginAssetPath = isPluginRepoScan
      ? path.join(projectDir, 'skills', 'remotion-cinema-pipeline', 'resources', cleanRel)
      : null;
    const hasPluginAssetFont = Boolean(pluginAssetPath && fs.existsSync(pluginAssetPath) && fs.statSync(pluginAssetPath).size > 0);
    if (!hasPublicFont && !hasPluginAssetFont) {
      missingLocalFonts.push(`${cleanRel} (ref in ${path.relative(projectDir, srcFile)})`);
    }
  };
  for (const fp of codeFiles) {
    const stripped = stripJsComments(fs.readFileSync(fp, 'utf8'));
    if (/@font-face\b/.test(stripped)) hasAtFontFace = true;
    if (/\bdocument\.fonts\b/.test(stripped)) hasDocFontsWait = true;
    const lines = stripped.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (remoteFontCdnRe.test(line)) {
        remoteFontHits.push(`${path.relative(projectDir, fp)}:${idx + 1}`);
      }
      for (const m of line.matchAll(/staticFile\s*\(\s*['"`](\/?fonts\/[^'"`$]+)['"`]\s*\)/g)) {
        checkFontFileExists(m[1], fp);
      }
      for (const m of line.matchAll(/publicPath\s*:\s*['"`](\/?fonts\/[^'"`$]+)['"`]/g)) {
        checkFontFileExists(m[1], fp);
      }
    });
  }
  if (remoteFontHits.length > 0) {
    ok = false;
    console.error(`  [FAIL] Remote font CDN URL detected (use local public/fonts/ + staticFile instead): ${remoteFontHits.slice(0, 8).join(', ')}`);
  } else if (missingLocalFonts.length > 0) {
    ok = false;
    console.error(`  [FAIL] Declared local font file missing or empty under public/: ${missingLocalFonts.slice(0, 8).join(', ')}`);
  } else {
    console.log('  [PASS] Font Integrity Guard: 0 remote font CDNs, 0 missing public/fonts/* references');
    if (hasAtFontFace && !hasDocFontsWait) {
      console.warn('  [WARN] @font-face found without document.fonts / delayRender guard — risk of FOUT fallback in concurrent renders');
    }
  }

  let gateManifest = null;
  if (srcRel === 'src') {
    try {
      const gateHasExplicitEntry = typeof flags?.entry === 'string' && flags.entry.trim().length > 0;
      const gateSpecs = parseRootCompositionSpecs(projectDir, null, resolveProjectEntryInfo(projectDir, flags).entryRel, gateHasExplicitEntry);
      const gateIds = gateSpecs.__meta?.declaredIds;
      const gateComp = gateIds && gateIds.size > 0 && !gateSpecs.__meta?.hasDynamicRegistration && !gateIds.has('MainComposition')
        ? [...gateIds][0]
        : 'MainComposition';
      gateManifest = resolveRenderManifest(projectDir, gateComp, flags);
    } catch {
      gateManifest = null;
    }
  }
  let contentDurLimit = gateManifest && Number.isFinite(gateManifest.contentDurationSec) && gateManifest.contentDurationSec > 0
    ? gateManifest.contentDurationSec
    : null;
  if (contentDurLimit === null) {
    for (const fp of codeFiles) {
      const stripped = stripJsComments(fs.readFileSync(fp, 'utf8'));
      const dm = stripped.match(/\bCONTENT_DURATION_SEC\s*=\s*(\d+(?:\.\d+)?)/);
      if (dm) contentDurLimit = Number(dm[1]);
    }
  }
  const subErrors = [];
  const subWarnings = [];
  const cjkCharsToCheck = new Set();

  const checkCueSeq = (cues, label) => {
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      if (!Number.isFinite(c.startSec) || !Number.isFinite(c.endSec) || c.startSec < 0) {
        subErrors.push(`${label}#${i + 1} invalid/negative startSec=${c.startSec}`);
      } else if (!(c.endSec > c.startSec)) {
        subErrors.push(`${label}#${i + 1} (startSec=${c.startSec} >= endSec=${c.endSec})`);
      }
      if (i > 0 && c.startSec < cues[i - 1].endSec - 0.02) {
        subErrors.push(`${label}#${i + 1} overlaps prev cue (${c.startSec}s < ${cues[i - 1].endSec}s)`);
      }
      if (contentDurLimit !== null && c.endSec > contentDurLimit + 0.05) {
        subErrors.push(`${label}#${i + 1} exceeds CONTENT_DURATION_SEC (${c.endSec}s > ${contentDurLimit}s)`);
      }
      if (c.text && Array.from(c.text.trim()).length > 36) {
        subWarnings.push(`${label}#${i + 1} line length ${Array.from(c.text.trim()).length} > 36 chars`);
      }
      if (c.text) collectCjkChars(c.text, cjkCharsToCheck);
      if (c.secondaryText) collectCjkChars(c.secondaryText, cjkCharsToCheck);
    }
  };

  const srtFiles = [
    ...walkFiles(srcDir, new Set(['.srt', '.vtt'])),
    ...walkFiles(path.join(projectDir, 'public'), new Set(['.srt', '.vtt'])),
  ];
  for (const sf of srtFiles) {
    const raw = fs.readFileSync(sf, 'utf8');
    const cues = parseSrtFileStrict(raw, path.relative(projectDir, sf), subErrors);
    if (cues.length > 0) checkCueSeq(cues, path.relative(projectDir, sf));
  }
  const collectStringsAndJsxCjk = (code, includeJsxText = false) => {
    const strRe = /(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
    let sm;
    while ((sm = strRe.exec(code)) !== null) {
      collectCjkChars(unescapeJsString(sm[2]), cjkCharsToCheck);
    }
    if (includeJsxText) {
      const jsxRe = />([^<>{}]+)</g;
      let jm;
      while ((jm = jsxRe.exec(code)) !== null) {
        collectCjkChars(jm[1], cjkCharsToCheck);
      }
    }
  };
  const dataDirPath = path.join(srcDir, 'data');
  for (const df of walkFiles(dataDirPath, new Set(['.json']))) {
    try {
      const jsonDoc = JSON.parse(fs.readFileSync(df, 'utf8').replace(/^\uFEFF/, ''));
      const walkJson = (v) => {
        if (typeof v === 'string') collectCjkChars(v, cjkCharsToCheck);
        else if (Array.isArray(v)) v.forEach(walkJson);
        else if (v && typeof v === 'object') Object.values(v).forEach(walkJson);
      };
      walkJson(jsonDoc);
    } catch {
      // ignore invalid JSON data file here
    }
  }
  const skipQuotedOrTemplate = (code, pos) => {
    const q = code[pos];
    if (q === '\'' || q === '"') {
      let k = pos + 1;
      while (k < code.length) {
        if (code[k] === '\\') { k += 2; continue; }
        if (code[k] === q) return k + 1;
        k++;
      }
      return code.length;
    }
    if (q === '`') {
      let k = pos + 1;
      while (k < code.length) {
        if (code[k] === '\\') { k += 2; continue; }
        if (code[k] === '`') return k + 1;
        if (code[k] === '$' && code[k + 1] === '{') {
          let braceDepth = 1;
          k += 2;
          while (k < code.length && braceDepth > 0) {
            const c = code[k];
            if (c === '\'' || c === '"' || c === '`') { k = skipQuotedOrTemplate(code, k); continue; }
            if (c === '{') braceDepth++;
            else if (c === '}') braceDepth--;
            k++;
          }
          continue;
        }
        k++;
      }
      return code.length;
    }
    return pos + 1;
  };
  const extractBalancedBracketSlice = (code, openIdx) => {
    if (code[openIdx] !== '[') return null;
    let depth = 0;
    let i = openIdx;
    while (i < code.length) {
      const ch = code[i];
      if (ch === '\'' || ch === '"' || ch === '`') {
        i = skipQuotedOrTemplate(code, i);
        continue;
      }
      if (ch === '[') depth++;
      else if (ch === ']') {
        depth--;
        if (depth === 0) return { inner: code.slice(openIdx + 1, i), endIdx: i + 1 };
      }
      i++;
    }
    return null;
  };
  const extractTopLevelObjectLiterals = (inner) => {
    const objs = [];
    let i = 0;
    while (i < inner.length) {
      const ch = inner[i];
      if (ch === '\'' || ch === '"' || ch === '`') {
        i = skipQuotedOrTemplate(inner, i);
        continue;
      }
      if (ch === '{') {
        const start = i;
        let depth = 0;
        while (i < inner.length) {
          const c = inner[i];
          if (c === '\'' || c === '"' || c === '`') {
            i = skipQuotedOrTemplate(inner, i);
            continue;
          }
          if (c === '{') depth++;
          else if (c === '}') {
            depth--;
            if (depth === 0) {
              objs.push(inner.slice(start, i + 1));
              i++;
              break;
            }
          }
          i++;
        }
        continue;
      }
      i++;
    }
    return objs;
  };
  const stripNestedBlocksFromObjectLiteral = (objLiteral) => {
    if (typeof objLiteral !== 'string' || objLiteral.length < 2) return '';
    let out = '{';
    let braceDepth = 1;
    let bracketDepth = 0;
    let i = 1;
    while (i < objLiteral.length) {
      const ch = objLiteral[i];
      if (ch === '\'' || ch === '"' || ch === '`') {
        const end = skipQuotedOrTemplate(objLiteral, i);
        if (braceDepth === 1 && bracketDepth === 0) out += objLiteral.slice(i, end);
        i = end;
        continue;
      }
      if (ch === '{') {
        braceDepth++;
        out += ' ';
        i++;
        continue;
      }
      if (ch === '}') {
        braceDepth--;
        if (braceDepth === 0) {
          out += '}';
          break;
        }
        out += ' ';
        i++;
        continue;
      }
      if (ch === '[') {
        bracketDepth++;
        out += ' ';
        i++;
        continue;
      }
      if (ch === ']') {
        if (bracketDepth > 0) bracketDepth--;
        out += ' ';
        i++;
        continue;
      }
      out += (braceDepth === 1 && bracketDepth === 0) ? ch : ' ';
      i++;
    }
    return out;
  };
  const findNamedArrayLiteralStarts = (text, nameRe) => {
    const starts = [];
    const re = new RegExp(nameRe.source, nameRe.flags.includes('g') ? nameRe.flags : `${nameRe.flags}g`);
    let m;
    while ((m = re.exec(text)) !== null) {
      let j = m.index + m[0].length;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === ':') {
        j++;
        let pDepth = 0;
        let bDepth = 0;
        let kDepth = 0;
        let aDepth = 0;
        let strQ = null;
        let eqIdx = -1;
        const scanLimit = Math.min(text.length, j + 800);
        while (j < scanLimit) {
          const c = text[j];
          if (strQ) {
            if (c === '\\') {
              j += 2;
              continue;
            }
            if (c === strQ) strQ = null;
            j++;
            continue;
          }
          if (c === "'" || c === '"' || c === '`') {
            strQ = c;
            j++;
            continue;
          }
          if (c === '=' && text[j + 1] === '>') {
            j += 2;
            continue;
          }
          if (c === '(') pDepth++;
          else if (c === ')') pDepth = Math.max(0, pDepth - 1);
          else if (c === '{') bDepth++;
          else if (c === '}') bDepth = Math.max(0, bDepth - 1);
          else if (c === '[') kDepth++;
          else if (c === ']') kDepth = Math.max(0, kDepth - 1);
          else if (c === '<') aDepth++;
          else if (c === '>') aDepth = Math.max(0, aDepth - 1);
          else if (c === ';' && pDepth === 0 && bDepth === 0 && kDepth === 0 && aDepth === 0) break;
          else if (c === '=' && pDepth === 0 && bDepth === 0 && kDepth === 0 && aDepth === 0) {
            eqIdx = j;
            break;
          }
          j++;
        }
        if (eqIdx < 0) continue;
        j = eqIdx + 1;
        while (j < text.length && /\s/.test(text[j])) j++;
      } else if (text[j] === '=') {
        j++;
        while (j < text.length && /\s/.test(text[j])) j++;
      } else {
        continue;
      }
      if (text[j] === '[') {
        starts.push(j);
        re.lastIndex = j + 1;
      }
    }
    return starts;
  };
  for (const fp of codeFiles) {
    const stripped = stripJsComments(fs.readFileSync(fp, 'utf8'));
    const relToSrc = path.relative(srcDir, fp).replace(/\\/g, '/');
    if (relToSrc.startsWith('data/') || relToSrc === 'MainComposition.tsx' || relToSrc === 'Root.tsx') {
      collectStringsAndJsxCjk(stripped, relToSrc.endsWith('.tsx'));
    } else {
      for (const bracketIdx of findNamedArrayLiteralStarts(stripped, /\b(?:SCENES|SUBTITLE_CUES|CREDIT_LINES|CUES)\b/g)) {
        const sliced = extractBalancedBracketSlice(stripped, bracketIdx);
        if (sliced) {
          collectStringsAndJsxCjk(sliced.inner, false);
        }
      }
    }
    if (!/\bstartSec\b/.test(stripped) || !/\bendSec\b/.test(stripped)) continue;
    for (const bracketIdx of findNamedArrayLiteralStarts(stripped, /\b(?:SUBTITLE_CUES|CUES|cues)\b/g)) {
      const sliced = extractBalancedBracketSlice(stripped, bracketIdx);
      if (!sliced) continue;
      const cues = [];
      for (const block of extractTopLevelObjectLiterals(sliced.inner)) {
        const topLevelBlock = stripNestedBlocksFromObjectLiteral(block);
        const sm = topLevelBlock.match(/\bstartSec\s*:\s*(-?\d+(?:\.\d+)?)/);
        const em = topLevelBlock.match(/\bendSec\s*:\s*(-?\d+(?:\.\d+)?)/);
        if (!sm || !em) continue;
        const tm = topLevelBlock.match(/\btext\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/);
        const stm = topLevelBlock.match(/\bsecondaryText\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/);
        cues.push({
          startSec: Number(sm[1]),
          endSec: Number(em[1]),
          text: tm ? unescapeJsString(tm[2]) : '',
          secondaryText: stm ? unescapeJsString(stm[2]) : '',
        });
      }
      if (cues.length > 0) checkCueSeq(cues, path.relative(projectDir, fp));
    }
  }
  let gateSavedChoices = null;
  try {
    gateSavedChoices = loadProjectChoices(projectDir);
  } catch {
    gateSavedChoices = null;
  }
  if (typeof gateSavedChoices?.current?.creditText === 'string') {
    collectCjkChars(gateSavedChoices.current.creditText, cjkCharsToCheck);
  }
  if (subErrors.length > 0) {
    ok = false;
    console.error(`  [FAIL] Subtitle & Timeline Guard (${subErrors.length}): ${subErrors.slice(0, 6).join('; ')}`);
  } else {
    console.log('  [PASS] Subtitle & Timeline Guard: 0 timing overlaps or out-of-bounds cues');
  }
  if (subWarnings.length > 0) {
    console.warn(`  [WARN] Subtitle line-length caution (${subWarnings.length}): ${subWarnings.slice(0, 4).join('; ')}`);
  }

  // OpenType cmap glyph coverage check on public/fonts/*.ttf|*.otf (scoped to active fontPreset fonts when matched)
  const publicFontsDir = path.join(projectDir, 'public', 'fonts');
  const fontFiles = walkFiles(publicFontsDir, new Set(['.ttf', '.otf']));
  if (fontFiles.length === 0) {
    console.log('  [SKIP] Font Glyph Cmap Guard: no .ttf/.otf found under public/fonts/');
  } else {
    const parsedFonts = fontFiles.map((fp) => ({
      name: path.basename(fp),
      relKey: `fonts/${path.relative(publicFontsDir, fp).replace(/\\/g, '/')}`.toLowerCase(),
      cps: parseOpenTypeCmapCodepoints(fp),
    }));

    const familyToFontKeys = new Map();
    const registerFamFont = (fam, relFontPath) => {
      const fKey = String(fam || '').trim().replace(/^["']|["']$/g, '').toLowerCase();
      const pKey = String(relFontPath || '').trim().replace(/^\/+/, '').toLowerCase();
      if (!fKey || !pKey) return;
      if (!familyToFontKeys.has(fKey)) familyToFontKeys.set(fKey, new Set());
      familyToFontKeys.get(fKey).add(pKey);
    };
    for (const pf of parsedFonts) {
      const baseStem = pf.name.replace(/\.(?:ttf|otf)$/i, '').replace(/-(?:Regular|Bold|Light|Medium|SemiBold|Heavy|Black)$/i, '');
      registerFamFont(baseStem, pf.relKey);
    }
    for (const fp of codeFiles) {
      const stripped = stripJsComments(fs.readFileSync(fp, 'utf8'));
      for (const objM of stripped.matchAll(/\{[^{}]{0,300}\}/g)) {
        const blk = objM[0];
        const famM = blk.match(/\bfamily\s*:\s*(['"])([^'"]+)\1/);
        const pubM = blk.match(/\b(?:publicPath|src)\s*:\s*(['"])\/?(fonts\/[^'"]+)\1/);
        if (famM && pubM) registerFamFont(famM[2], pubM[2]);
      }
      for (const ffM of stripped.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
        const blk = ffM[1];
        const famM = blk.match(/font-family\s*:\s*(['"]?)([^'";}]+)\1/i);
        const pathM = blk.match(/(?:staticFile\s*\(\s*['"]|['"]\/?)(fonts\/[^'"\s)]+)/i);
        if (famM && pathM) registerFamFont(famM[2], pathM[1]);
      }
    }

    const presetFamiliesMap = {
      'epic-serif': ['ZCOOLXiaoWei', 'SourceHanHeavy', 'NotoSerifSC', 'NotoSansSC'],
      'brush-monument': ['MaShanZheng', 'ZhiMangXing', 'ZCOOLXiaoWei', 'NotoSerifSC', 'NotoSansSC'],
      'calligraphy-kaiti': ['MaShanZheng', 'ZCOOLXiaoWei', 'LXGWWenKai', 'STKaitiLocal', 'NotoSerifSC', 'NotoSansSC'],
      'flowing-xingkai': ['ZhiMangXing', 'LongCang', 'MaShanZheng', 'LXGWWenKai', 'STXingkaiLocal', 'ZCOOLXiaoWei', 'NotoSerifSC', 'NotoSansSC'],
      'wild-cursive': ['LiuJianMaoCao', 'LongCang', 'ZhiMangXing', 'MaShanZheng', 'ZCOOLXiaoWei', 'NotoSerifSC', 'NotoSansSC'],
      'editorial-light-serif': ['ZCOOLXiaoWei', 'NotoSerifSC', 'NotoSansSC'],
      'creative-poster': ['ZCOOLQingKeHuangYou', 'NotoSansSC'],
      'modern-geometric-sans': ['ZCOOLQingKeHuangYou', 'NotoSansSC', 'Inter'],
    };
    const typoFile = codeFiles.find((fp) => path.basename(fp) === 'CinemaTypography.tsx');
    if (typoFile) {
      const typoSrc = stripJsComments(fs.readFileSync(typoFile, 'utf8'));
      const presetsMatch = typoSrc.match(/TYPOGRAPHY_PAIRING_PRESETS[\s\S]*?=\s*\{([\s\S]*?)\n\};/);
      if (presetsMatch) {
        const entryRe = /(['"])([a-z0-9-]+)\1\s*:\s*\{([\s\S]*?)\}/g;
        let em;
        while ((em = entryRe.exec(presetsMatch[1])) !== null) {
          const famSet = new Set();
          for (const stackM of em[3].matchAll(/\b(?:titleFontFamily|subtitleFontFamily|captionFontFamily)\s*:\s*(['"`])([\s\S]*?)\1/g)) {
            for (const fam of stackM[2].split(',')) {
              const cleaned = fam.replace(/["']/g, '').trim();
              if (cleaned) famSet.add(cleaned);
            }
          }
          if (famSet.size > 0) presetFamiliesMap[em[2]] = Array.from(famSet);
        }
      }
    }

    const activePresets = new Set();
    const effProps = gateManifest?.effectiveProps || gateSavedChoices?.current || {};
    if (gateManifest?.scenes?.length > 0) {
      for (const s of gateManifest.scenes) {
        const scOv = resolveEffectiveSceneOverrideNode(effProps.sceneOverrides, s.id);
        activePresets.add(scOv?.fontPreset || effProps.fontPreset || 'editorial-light-serif');
      }
      if (gateManifest.showCredit) {
        activePresets.add(effProps.fontPreset || 'editorial-light-serif');
      }
    } else if (effProps.fontPreset || effProps.sceneOverrides) {
      if (effProps.sceneOverrides && typeof effProps.sceneOverrides === 'object') {
        for (const patch of Object.values(effProps.sceneOverrides)) {
          if (patch && typeof patch.fontPreset === 'string') activePresets.add(patch.fontPreset);
        }
      }
      activePresets.add(effProps.sceneOverrides?.__global?.fontPreset || effProps.fontPreset || 'editorial-light-serif');
    } else {
      let foundPresetInCode = false;
      for (const fp of codeFiles) {
        const relToSrc = path.relative(srcDir, fp).replace(/\\/g, '/');
        if (relToSrc.startsWith('engine/') || relToSrc === 'components/FontLoader.tsx') continue;
        const stripped = stripJsComments(fs.readFileSync(fp, 'utf8'));
        for (const pm of stripped.matchAll(/\bfontPreset\s*[:=]\s*(['"])([a-z0-9-]+)\1/g)) {
          activePresets.add(pm[2]);
          foundPresetInCode = true;
        }
      }
      if (!foundPresetInCode) activePresets.add('editorial-light-serif');
    }

    const activeFontKeys = new Set();
    const primaryFontChecks = [];
    for (const preset of activePresets) {
      const fams = presetFamiliesMap[preset] || [];
      if (fams.length > 0) {
        const primaryFam = fams[0];
        const primaryKeys = familyToFontKeys.get(primaryFam.toLowerCase());
        if (!primaryKeys || primaryKeys.size === 0) {
          console.warn(
            `  [WARN] Font Preset Fallback: active preset '${preset}' primary font '${primaryFam}' is not bundled in public/fonts/; cross-machine glyphs may vary.`
          );
        } else {
          const primaryFonts = parsedFonts.filter((pf) => primaryKeys.has(pf.relKey));
          if (primaryFonts.length > 0) {
            primaryFontChecks.push({ preset, primaryFam, primaryFonts });
          }
        }
      }
      for (const fam of fams) {
        const keys = familyToFontKeys.get(fam.toLowerCase());
        if (keys) {
          for (const k of keys) activeFontKeys.add(k);
        }
      }
    }
    for (const fp of codeFiles) {
      const relToSrc = path.relative(srcDir, fp).replace(/\\/g, '/');
      if (relToSrc.startsWith('engine/') || relToSrc === 'components/FontLoader.tsx') continue;
      const stripped = stripJsComments(fs.readFileSync(fp, 'utf8'));
      for (const sm of stripped.matchAll(/staticFile\s*\(\s*['"`]\/?(fonts\/[^'"`$]+)['"`]\s*\)/g)) {
        activeFontKeys.add(sm[1].replace(/^\/+/, '').toLowerCase());
      }
      for (const fm of stripped.matchAll(/\b(?:fontFamily|subFontFamily|subtitleFontFamily)\s*:\s*(['"`])([^'"`$]+)\1/g)) {
        for (const part of fm[2].split(',')) {
          const keys = familyToFontKeys.get(part.replace(/["']/g, '').trim().toLowerCase());
          if (keys) {
            for (const k of keys) activeFontKeys.add(k);
          }
        }
      }
    }

    const matchedFonts = parsedFonts.filter((pf) => activeFontKeys.has(pf.relKey));
    const fontsToCheck = matchedFonts.length > 0 ? matchedFonts : parsedFonts;
    const unusedFonts = matchedFonts.length > 0 ? parsedFonts.filter((pf) => !activeFontKeys.has(pf.relKey)) : [];

    const activeUnionCps = new Set();
    for (const pf of fontsToCheck) {
      for (const cp of pf.cps) activeUnionCps.add(cp);
    }
    const unusedUnionCps = new Set();
    for (const pf of unusedFonts) {
      for (const cp of pf.cps) unusedUnionCps.add(cp);
    }

    const allChars = Array.from(cjkCharsToCheck);
    const missingFromActive = [];
    const missingOnlyInActive = [];
    const missingFromSubset = [];
    for (const ch of allChars) {
      const cp = ch.codePointAt(0);
      if (!activeUnionCps.has(cp)) {
        missingFromActive.push(ch);
        if (unusedUnionCps.has(cp)) missingOnlyInActive.push(ch);
      } else {
        const missingFonts = fontsToCheck.filter((pf) => !pf.cps.has(cp)).map((pf) => pf.name);
        if (missingFonts.length > 0) missingFromSubset.push(`${ch}(${missingFonts.join(',')})`);
      }
    }
    if (missingFromActive.length > 0) {
      const fontListStr = fontsToCheck.map((f) => f.name).join(', ');
      const scopeHint = missingOnlyInActive.length > 0
        ? `active fontPreset font(s) [${fontListStr}] (present only in unused local font(s))`
        : (unusedFonts.length > 0 ? `active fontPreset font(s) [${fontListStr}]` : 'ALL local fonts');
      const msg = `${missingFromActive.length} CJK char(s) missing from ${scopeHint} (${missingFromActive.slice(0, 12).join('')})`;
      if (flags['allow-system-font-fallback']) {
        console.warn(`  [WARN] Font Glyph Cmap Guard: ${msg} (--allow-system-font-fallback enabled)`);
      } else {
        ok = false;
        console.error(`  [FAIL] Font Glyph Cmap Guard: ${msg}`);
      }
    } else {
      console.log(`  [PASS] Font Glyph Cmap Guard: all ${allChars.length} CJK chars covered across ${fontsToCheck.length} active local font(s)`);
      if (missingFromSubset.length > 0) {
        console.warn(`  [WARN] Font Glyph Cmap subset notice (${missingFromSubset.length} chars absent in some active font weights/styles): ${missingFromSubset.slice(0, 6).join(', ')}`);
      }
      for (const pChk of primaryFontChecks) {
        const primaryMissing = allChars.filter((ch) => {
          const cp = ch.codePointAt(0);
          return !pChk.primaryFonts.some((pf) => pf.cps.has(cp));
        });
        if (primaryMissing.length > 0) {
          console.warn(
            `  [WARN] Font Preset Primary Glyph Fallback: preset '${pChk.preset}' primary font '${pChk.primaryFam}' lacks ${primaryMissing.length} CJK char(s) (${primaryMissing.slice(0, 10).join('')}); fallback font will be used.`
          );
        }
      }
    }
  }

  console.log(`GATE1_STATIC_PASS=${ok ? 1 : 0}`);
  return ok ? 0 : 1;
}

function parseFraction(str) {
  if (!str) return 0;
  const parts = String(str).split('/');
  if (parts.length === 2) {
    const den = Number(parts[1]);
    return den ? Number(parts[0]) / den : 0;
  }
  return Number(str);
}

function resolveStreamStartSec(stream) {
  if (!stream || typeof stream !== 'object') return 0;
  if (stream.start_time !== undefined && stream.start_time !== null && String(stream.start_time).toUpperCase() !== 'N/A') {
    const t = Number(stream.start_time);
    if (Number.isFinite(t)) return t;
  }
  if (stream.start_pts !== undefined && stream.start_pts !== null && stream.time_base) {
    const pts = Number(stream.start_pts);
    const tb = parseFraction(stream.time_base);
    if (Number.isFinite(pts) && Number.isFinite(tb) && tb > 0) {
      return pts * tb;
    }
  }
  return 0;
}

function parsePositiveBitrate(val) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!s || s.toUpperCase() === 'N/A') return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function probeVideoPacketBitrate(ffprobe, absVideo, durationSec, videoStreamIndex = null) {
  if (!ffprobe || !absVideo || !Number.isFinite(durationSec) || durationSec <= 0) return null;
  const selectSpec = Number.isInteger(videoStreamIndex) && videoStreamIndex >= 0 ? String(videoStreamIndex) : 'v:0';
  const pktRes = spawnSync(
    ffprobe,
    ['-v', 'error', '-select_streams', selectSpec, '-show_entries', 'packet=size', '-of', 'csv=p=0', absVideo],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  if (pktRes.error || pktRes.status !== 0) return null;
  let totalBytes = 0;
  let pktCount = 0;
  for (const line of String(pktRes.stdout || '').split(/\r?\n/)) {
    const trimmed = line.trim().replace(/,+$/, '');
    if (!trimmed) continue;
    const sz = Number(trimmed);
    if (Number.isFinite(sz) && sz >= 0) {
      totalBytes += sz;
      pktCount++;
    }
  }
  if (pktCount === 0 || totalBytes <= 0) return null;
  return (totalBytes * 8) / durationSec;
}

function resolveVideoRawBitrate(probe, vStream) {
  const direct = parsePositiveBitrate(vStream?.bit_rate);
  if (direct !== null) return direct;
  const packetComputed = parsePositiveBitrate(probe?._computedVideoBitrate);
  if (packetComputed !== null) return packetComputed;
  const tagBps = parsePositiveBitrate(vStream?.tags?.BPS ?? vStream?.tags?.bps);
  if (tagBps !== null) return tagBps;
  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const hasOtherStreams = streams.some((st) => st && st !== vStream);
  if (!hasOtherStreams) {
    return parsePositiveBitrate(probe?.format?.bit_rate);
  }
  return null;
}

function parseStrictFiniteFlag(val) {
  if (val === undefined || val === null || typeof val === 'boolean') return NaN;
  const trimmed = String(val).trim();
  if (!trimmed) return NaN;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : NaN;
}

function evaluateBitrateCheck(rawBitrate, minBitrateMbps) {
  if (minBitrateMbps === undefined || minBitrateMbps === null || minBitrateMbps === false) {
    const val = rawBitrate !== undefined && rawBitrate !== null && String(rawBitrate).toUpperCase() !== 'N/A'
      ? Number(rawBitrate) / 1_000_000
      : NaN;
    return { ok: true, mbps: val };
  }
  const minReq = parseStrictFiniteFlag(minBitrateMbps);
  if (!Number.isFinite(minReq) || minReq < 0) {
    return { ok: false, mbps: NaN, reason: `invalid --min-bitrate-mbps '${minBitrateMbps}'` };
  }
  if (rawBitrate === undefined || rawBitrate === null || String(rawBitrate).trim() === '' || String(rawBitrate).toUpperCase() === 'N/A') {
    return { ok: false, mbps: NaN, reason: 'missing/N/A video bit_rate' };
  }
  const vBitrateMbps = Number(rawBitrate) / 1_000_000;
  if (!Number.isFinite(vBitrateMbps) || vBitrateMbps <= 0) {
    return { ok: false, mbps: vBitrateMbps, reason: `non-finite or zero video bitrate (${rawBitrate})` };
  }
  if (vBitrateMbps < minReq) {
    return { ok: false, mbps: vBitrateMbps, reason: `${vBitrateMbps.toFixed(2)} Mbps < min ${minReq} Mbps (check --crf or hardware encoder)` };
  }
  return { ok: true, mbps: vBitrateMbps };
}

function parseAudioAnalysisOutput(tool, status, outputText) {
  if (status !== 0) return null;
  if (tool === 'volumedetect') {
    const mMean = outputText.match(/mean_volume:\s*(-?\d+(?:\.\d+)?|-inf)\s*dB/i);
    const mMax = outputText.match(/max_volume:\s*(-?\d+(?:\.\d+)?|-inf)\s*dB/i);
    if (!mMean || !mMax) return null;
    const meanDb = mMean[1].toLowerCase() === '-inf' ? -Infinity : Number(mMean[1]);
    const maxDb = mMax[1].toLowerCase() === '-inf' ? -Infinity : Number(mMax[1]);
    if (Number.isNaN(meanDb) || Number.isNaN(maxDb)) return null;
    const sampleMatches = [...outputText.matchAll(/n_samples:\s*(\d+)/gi)];
    const nSamples = sampleMatches.length > 0 ? Number(sampleMatches[sampleMatches.length - 1][1]) : undefined;
    return {
      tool: 'volumedetect',
      meanDb,
      peakDb: maxDb,
      unit: 'dB',
      ...(nSamples !== undefined && Number.isFinite(nSamples) ? { nSamples } : {}),
    };
  }
  if (tool === 'loudnorm') {
    const jsonMatch = outputText.match(/\{[\s\S]*?"input_i"\s*:[\s\S]*?"input_tp"\s*:[\s\S]*?\}/);
    if (!jsonMatch) return null;
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      const parseLnNum = (v) => {
        const s = String(v ?? '').trim().toLowerCase();
        if (s === '-inf') return -Infinity;
        if (s === 'inf' || s === '+inf') return Infinity;
        return Number(s);
      };
      const inputI = parseLnNum(parsed.input_i);
      const inputTp = parseLnNum(parsed.input_tp);
      if (Number.isNaN(inputI) || Number.isNaN(inputTp)) return null;
      return { tool: 'loudnorm', meanDb: inputI, peakDb: inputTp, unit: 'LUFS/dBTP' };
    } catch {
      return null;
    }
  }
  return null;
}

function formatAudioDbMetric(val) {
  if (Number.isFinite(val)) return val.toFixed(2);
  if (val === Infinity) return '+inf';
  if (val === -Infinity) return '-inf';
  return 'NaN';
}

function evaluateAudioMetricsDecision(lnMetrics, vdMetrics, flags = {}, audioDurSec = null) {
  let maxTruePeakDbtp = -1.0;
  if (flags['max-true-peak-dbtp'] !== undefined) {
    const parsedTp = parseStrictFiniteFlag(flags['max-true-peak-dbtp']);
    if (!Number.isFinite(parsedTp)) {
      return {
        ok: false,
        unverified: false,
        analyzer: lnMetrics ? 'loudnorm' : 'none',
        reason: `Invalid --max-true-peak-dbtp '${flags['max-true-peak-dbtp']}'`,
        metrics: lnMetrics,
        supplementary: vdMetrics,
      };
    }
    maxTruePeakDbtp = parsedTp;
  }

  if (!lnMetrics) {
    if (flags['allow-hot-audio'] && vdMetrics) {
      const silentThresh = -75.0;
      const meanOk = flags['allow-silent'] || (Number.isFinite(vdMetrics.meanDb) && vdMetrics.meanDb >= silentThresh);
      return {
        ok: meanOk,
        analyzer: 'volumedetect-override',
        reason: meanOk ? null : `Audio stream appears silent (volumedetect level=${vdMetrics.meanDb} < ${silentThresh})`,
        metrics: lnMetrics || vdMetrics,
        supplementary: vdMetrics,
      };
    }
    return {
      ok: false,
      unverified: true,
      analyzer: vdMetrics ? 'volumedetect-insufficient' : 'none',
      reason: 'loudnorm=print_format=json unavailable or unparseable — refusing sample-peak-only bypass of True Peak (dBTP)',
      metrics: null,
      supplementary: vdMetrics,
    };
  }

  const silentThresh = -70.0;
  const meanStr = formatAudioDbMetric(lnMetrics.meanDb);
  const tpStr = formatAudioDbMetric(lnMetrics.peakDb);
  const failures = [];
  if (!flags['allow-hot-audio']) {
    if (lnMetrics.peakDb === Infinity) {
      failures.push(`Audio True-Peak overflow/clipping (loudnorm input_tp=+inf dBTP > ${maxTruePeakDbtp} dBTP; pass --allow-hot-audio or --max-true-peak-dbtp to override)`);
    } else if (Number.isFinite(lnMetrics.peakDb) && lnMetrics.peakDb > maxTruePeakDbtp) {
      failures.push(`Audio True-Peak clipping risk (loudnorm input_tp=${tpStr} dBTP > ${maxTruePeakDbtp} dBTP; pass --allow-hot-audio or --max-true-peak-dbtp to override)`);
    }
  }
  if (lnMetrics.meanDb === Infinity) {
    failures.push('Audio loudness overflow/non-finite (loudnorm input_i=+inf LUFS)');
  } else {
    const shortClipNonSilentFallback =
      lnMetrics.meanDb === -Infinity &&
      Number.isFinite(audioDurSec) &&
      audioDurSec > 0 &&
      audioDurSec < 0.5 &&
      vdMetrics &&
      Number.isFinite(vdMetrics.meanDb) &&
      vdMetrics.meanDb >= silentThresh;
    if (!flags['allow-silent'] && !shortClipNonSilentFallback && (!Number.isFinite(lnMetrics.meanDb) || lnMetrics.meanDb < silentThresh)) {
      failures.push(`Audio stream appears silent (loudnorm input_i=${meanStr} LUFS < ${silentThresh}; pass --allow-silent to override)`);
    }
  }
  return {
    ok: failures.length === 0,
    unverified: false,
    analyzer: 'loudnorm',
    reason: failures.join('; ') || null,
    metrics: lnMetrics,
    supplementary: vdMetrics,
  };
}

function selectDefaultAudioStream(streams) {
  const audioStreams = (streams || []).filter((stream) => stream.codec_type === 'audio');
  const audio = audioStreams.find((stream) => Number(stream.disposition?.default) === 1) ?? audioStreams[0] ?? null;
  const audioStreamIndex = audio && Number.isInteger(audio.index) && audio.index >= 0 ? audio.index : null;
  const fallbackPos = audio ? Math.max(0, audioStreams.indexOf(audio)) : 0;
  const audioMap = audio
    ? (audioStreamIndex !== null ? `0:${audioStreamIndex}` : `0:a:${fallbackPos}`)
    : '0:a:0';
  return { audioStreams, audio, audioStreamIndex, audioMap };
}

function medianOf3(a, b, c) {
  let x = a;
  let y = b;
  let z = c;
  if (x > y) [x, y] = [y, x];
  if (y > z) [y, z] = [z, y];
  if (x > y) [x, y] = [y, x];
  return y;
}

function resolveVideoLumaColorRange(vStream) {
  if (!vStream || typeof vStream !== 'object') return 'full';
  const cr = String(vStream.color_range || '').toLowerCase();
  if (cr === 'pc' || cr === 'jpeg' || cr === 'full') return 'full';
  if (cr === 'tv' || cr === 'mpeg' || cr === 'limited') return 'tv';
  const pf = String(vStream.pix_fmt || '').toLowerCase();
  if (pf.startsWith('yuvj')) return 'full';
  if (pf.startsWith('yuv') || pf.startsWith('nv12') || pf.startsWith('p010')) return 'tv';
  return 'full';
}

function normalizeLumaSample(y, colorRange = 'full') {
  if (colorRange === 'tv' || colorRange === 'limited' || colorRange === 'mpeg') {
    return Math.max(0, Math.min(255, ((y - 16) * 255) / (235 - 16)));
  }
  return y;
}

function medianOfArray(arr) {
  if (!arr || arr.length === 0) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) * 0.5;
}

function detectFrameLumaAnomalies(yavgs, fps = 30, options = {}) {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const colorRange = options?.colorRange ?? 'full';
  const reviewWarnings = [];
  if (!Array.isArray(yavgs) || yavgs.length === 0) {
    return {
      scannedFrames: 0,
      whiteFlashes: [],
      blackDrops: [],
      reviewWarnings: ['No frames available for automated flash/drop audit'],
      colorRange,
      pass: true,
    };
  }
  const ys = yavgs.map((v) => normalizeLumaSample(v, colorRange));
  const n = ys.length;
  const whiteFlashes = [];
  const blackDrops = [];
  const pushWhite = (i, refVal) => {
    whiteFlashes.push({
      frame: i,
      sec: Number((i / safeFps).toFixed(3)),
      yavg: Number(yavgs[i].toFixed(2)),
      normYavg: Number(ys[i].toFixed(2)),
      refYavg: Number(refVal.toFixed(2)),
    });
  };
  const pushBlack = (i, refVal) => {
    blackDrops.push({
      frame: i,
      sec: Number((i / safeFps).toFixed(3)),
      yavg: Number(yavgs[i].toFixed(2)),
      normYavg: Number(ys[i].toFixed(2)),
      refYavg: Number(refVal.toFixed(2)),
    });
  };

  if (n < 4) {
    reviewWarnings.push(`Clip too short (${n} frames < 4) for automated edge flash/drop classification; inspect frames manually`);
  }

  for (let i = 0; i < n; i++) {
    const y = ys[i];
    if (i >= 4 && i <= n - 5) {
      const prevMed = medianOf3(ys[i - 4], ys[i - 3], ys[i - 2]);
      const nextMed = medianOf3(ys[i + 2], ys[i + 3], ys[i + 4]);
      const bothRef = (prevMed + nextMed) * 0.5;
      // 白闪必须相对前后双侧均明显回落，避免暗底硬切白底误报
      if (y >= 220 && prevMed <= 175 && nextMed <= 175 && (y - prevMed) >= 45 && (y - nextMed) >= 45) {
        pushWhite(i, bothRef);
      } else if (
        Math.abs(prevMed - nextMed) < 12 &&
        prevMed >= 24 &&
        nextMed >= 24 &&
        y <= 12.5 &&
        (Math.min(prevMed, nextMed) - y) >= 16
      ) {
        // 仅拦截孤立骤降（邻帧差 >= 14），放行平滑黑场过渡
        if ((ys[i - 1] - y >= 14) || (ys[i + 1] - y >= 14)) {
          pushBlack(i, bothRef);
        }
      }
    } else if (i >= 1 && i <= n - 2) {
      // 首尾过渡区（含 3~8 帧短片中间帧）：使用两侧可用邻域中位数，仍要求双侧回落以排除硬切
      const leftSlice = i >= 3 ? ys.slice(Math.max(0, i - 4), i - 1) : ys.slice(0, i);
      const rightSlice = i <= n - 4 ? ys.slice(i + 2, Math.min(n, i + 5)) : ys.slice(i + 1, n);
      if (leftSlice.length === 0 || rightSlice.length === 0) continue;
      const prevMed = medianOfArray(leftSlice);
      const nextMed = medianOfArray(rightSlice);
      const bothRef = (prevMed + nextMed) * 0.5;
      if (y >= 220 && prevMed <= 175 && nextMed <= 175 && (y - prevMed) >= 45 && (y - nextMed) >= 45) {
        pushWhite(i, bothRef);
      } else if (
        Math.abs(prevMed - nextMed) < 12 &&
        prevMed >= 24 &&
        nextMed >= 24 &&
        y <= 12.5 &&
        (Math.min(prevMed, nextMed) - y) >= 16 &&
        ((ys[i - 1] - y >= 14) || (ys[i + 1] - y >= 14))
      ) {
        pushBlack(i, bothRef);
      }
    } else if (n >= 4 && i === 0) {
      const nextWin = ys.slice(1, 4);
      const nextSpread = Math.max(...nextWin) - Math.min(...nextWin);
      const nextMed = medianOfArray(nextWin);
      if (nextSpread < 12) {
        if (y >= 220 && nextMed <= 165 && (y - ys[1]) >= 50) pushWhite(i, nextMed);
        else if (y <= 12.5 && nextMed >= 30 && (ys[1] - y) >= 25) pushBlack(i, nextMed);
      }
    } else if (n >= 4 && i === n - 1) {
      const prevWin = ys.slice(n - 4, n - 1);
      const prevSpread = Math.max(...prevWin) - Math.min(...prevWin);
      const prevMed = medianOfArray(prevWin);
      if (prevSpread < 12) {
        if (y >= 220 && prevMed <= 165 && (y - ys[n - 2]) >= 50) pushWhite(i, prevMed);
        else if (y <= 12.5 && prevMed >= 30 && (ys[n - 2] - y) >= 25) pushBlack(i, prevMed);
      }
    }
  }
  return {
    scannedFrames: n,
    whiteFlashes,
    blackDrops,
    reviewWarnings,
    colorRange,
    pass: whiteFlashes.length === 0 && blackDrops.length === 0,
  };
}

function runGate4FrameGlitchAudit(absVideo, ffmpeg, fps, videoMap = null, options = {}) {
  const ffArgs = ['-hide_banner', '-v', 'error', '-xerror', '-i', absVideo];
  if (typeof videoMap === 'string' && videoMap.trim().length > 0) {
    ffArgs.push('-map', videoMap.trim());
  }
  ffArgs.push('-vf', 'scale=160:90,signalstats,metadata=print:file=-', '-an', '-f', 'null', '-');
  const scan = spawnSync(
    ffmpeg,
    ffArgs,
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  const raw = `${scan.stdout || ''}\n${scan.stderr || ''}`;
  const yavgs = [];
  const re = /lavfi\.signalstats\.YAVG=([0-9]+(?:\.[0-9]+)?)/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    yavgs.push(Number(m[1]));
  }
  const stderrErrorLines = String(scan.stderr || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('frame:') && !line.includes('lavfi.signalstats.'));
  const hasStderrErrors = stderrErrorLines.length > 0;
  if (scan.error || scan.status !== 0 || hasStderrErrors || yavgs.length === 0) {
    const errMsg = scan.error
      ? scan.error.message
      : hasStderrErrors
        ? `${stderrErrorLines[0]} (exit=${scan.status}, frames=${yavgs.length})`
        : `exit=${scan.status}, frames=${yavgs.length}`;
    const decodeError = Boolean(scan.error || scan.status !== 0 || hasStderrErrors);
    return {
      scannedFrames: yavgs.length,
      whiteFlashes: [],
      blackDrops: [],
      pass: false,
      unverified: true,
      decodeError,
      reason: `Frame signalstats scan failed (${errMsg})`,
    };
  }
  return {
    ...detectFrameLumaAnomalies(yavgs, fps, { colorRange: options?.colorRange ?? 'full' }),
    unverified: false,
    decodeError: false,
    reason: null,
  };
}

function resolveCanonicalPathForCompare(p) {
  const abs = path.resolve(p);
  try {
    return (fs.realpathSync.native || fs.realpathSync)(abs);
  } catch {
    const tail = [];
    let cur = abs;
    while (cur && cur !== path.dirname(cur)) {
      try {
        const realCur = (fs.realpathSync.native || fs.realpathSync)(cur);
        return tail.length > 0 ? path.join(realCur, ...tail.reverse()) : realCur;
      } catch {
        tail.push(path.basename(cur));
        cur = path.dirname(cur);
      }
    }
    return abs;
  }
}

function isSameTargetFilePath(pathA, pathB) {
  if (typeof pathA !== 'string' || typeof pathB !== 'string' || !pathA.trim() || !pathB.trim()) return false;
  if (normalizeFsPathCompare(pathA) === normalizeFsPathCompare(pathB)) return true;
  if (normalizeFsPathCompare(resolveCanonicalPathForCompare(pathA)) === normalizeFsPathCompare(resolveCanonicalPathForCompare(pathB))) {
    return true;
  }
  try {
    const stA = fs.statSync(pathA, { throwIfNoEntry: false });
    const stB = fs.statSync(pathB, { throwIfNoEntry: false });
    if (stA && stB && stA.dev && stA.ino && stA.dev === stB.dev && stA.ino === stB.ino) return true;
  } catch {
    // ignore stat failure
  }
  return false;
}

function parseStreamDurationMeta(st) {
  const direct = Number(st?.duration);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const tagRaw = st?.tags?.DURATION ?? st?.tags?.duration;
  if (typeof tagRaw === 'string' && tagRaw.trim().length > 0) {
    const sec = parseTimecodeToSecNode(tagRaw.trim());
    if (sec !== null && Number.isFinite(sec) && sec > 0) return sec;
  }
  return NaN;
}

function probeAudioStreamDecodedTiming(ffprobe, absFile, streamObj, audioPosIdx = 0) {
  if (!ffprobe || !absFile || !fs.statSync(absFile, { throwIfNoEntry: false })?.isFile()) {
    return { ok: false, unverified: true, error: 'ffprobe unavailable for audio frame timing check' };
  }
  const selectSpec = Number.isInteger(streamObj?.index) && streamObj.index >= 0
    ? String(streamObj.index)
    : `a:${audioPosIdx}`;
  const res = spawnSync(
    ffprobe,
    [
      '-v', 'error',
      '-select_streams', selectSpec,
      '-show_frames',
      '-show_entries', 'frame=best_effort_timestamp_time,pts_time,pkt_pts_time,pkt_dts_time,duration_time,nb_samples,sample_rate',
      '-of', 'compact=p=0',
      absFile,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  if (res.error || res.status !== 0) {
    const errMsg = res.error ? res.error.message : (String(res.stderr || '').trim() || `ffprobe exit ${res.status}`);
    return { ok: false, unverified: false, error: `audio frame decode failed (${errMsg.split(/\r?\n/)[0]})` };
  }
  const stderrErr = String(res.stderr || '').trim();
  if (stderrErr) {
    return { ok: false, unverified: false, error: `audio frame decode error (${stderrErr.split(/\r?\n/)[0]})` };
  }
  const streamSr = Number(streamObj?.sample_rate);
  let totalSamples = 0;
  let fallbackDurSum = 0;
  const timedFrames = [];
  let frameCount = 0;
  for (const rawLine of String(res.stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const kv = {};
    for (const part of line.split('|')) {
      const eq = part.indexOf('=');
      if (eq > 0) kv[part.slice(0, eq)] = part.slice(eq + 1);
    }
    frameCount++;
    const nbSamples = Number(kv.nb_samples);
    const frameSr = Number(kv.sample_rate);
    const effSr = Number.isFinite(frameSr) && frameSr > 0 ? frameSr : (Number.isFinite(streamSr) && streamSr > 0 ? streamSr : 0);
    const rawDur = Number(kv.duration_time);
    const sampleDur = (effSr > 0 && Number.isFinite(nbSamples) && nbSamples > 0)
      ? nbSamples / effSr
      : (Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0);
    if (Number.isFinite(nbSamples) && nbSamples > 0) totalSamples += nbSamples;
    if (sampleDur > 0) fallbackDurSum += sampleDur;
    let ts = NaN;
    for (const key of ['best_effort_timestamp_time', 'pts_time', 'pkt_pts_time', 'pkt_dts_time']) {
      const n = Number(kv[key]);
      if (Number.isFinite(n)) {
        ts = n;
        break;
      }
    }
    if (Number.isFinite(ts)) {
      timedFrames.push({ ts, dur: sampleDur });
    }
  }
  if (frameCount === 0) {
    return { ok: false, unverified: false, error: 'audio stream decoded 0 frames' };
  }
  const decodedDurSec = (Number.isFinite(streamSr) && streamSr > 0 && totalSamples > 0)
    ? totalSamples / streamSr
    : fallbackDurSum;
  if (!Number.isFinite(decodedDurSec) || decodedDurSec <= 0) {
    return { ok: false, unverified: false, error: 'audio stream decoded 0 samples' };
  }
  timedFrames.sort((a, b) => a.ts - b.ts);
  let firstPtsSec = null;
  let lastEndSec = null;
  let maxGapSec = 0;
  if (timedFrames.length > 0) {
    firstPtsSec = timedFrames[0].ts;
    let curEnd = timedFrames[0].ts + timedFrames[0].dur;
    lastEndSec = curEnd;
    for (let i = 1; i < timedFrames.length; i++) {
      const f = timedFrames[i];
      const gap = f.ts - curEnd;
      if (gap > maxGapSec) maxGapSec = gap;
      const end = f.ts + f.dur;
      if (end > curEnd) curEnd = end;
      if (end > lastEndSec) lastEndSec = end;
    }
  }
  return {
    ok: true,
    unverified: false,
    frameCount,
    totalSamples,
    decodedDurSec,
    firstPtsSec,
    lastEndSec,
    maxGapSec,
    error: null,
  };
}

function sanitizeReportTextPaths(text, projectDir, extraAbsPaths = []) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  // 1) 优先替换已知完整路径（按长度降序，避免先被目录前缀或主目录截断残留子目录层级）
  // spawnSync 的错误可能原样包含相对工具路径，需同时匹配调用时的拼写。
  const known = [...new Set(extraAbsPaths.filter((p) => typeof p === 'string' && p.trim())
    .flatMap((p) => /[\\/]/.test(p) ? [path.resolve(p.trim()), p.trim()] : [path.resolve(p.trim())]))]
    .sort((a, b) => b.length - a.length);
  for (const absP of known) {
    const safeP = projectDir ? toSafeReportPath(absP, projectDir) : path.basename(absP);
    out = out.split(absP).join(safeP);
    const posixAbs = absP.replace(/\\/g, '/');
    if (posixAbs !== absP) out = out.split(posixAbs).join(safeP);
  }
  // 目录段允许空格，文件名后的空格仍保留错误码等上下文。
  out = out.replace(/[A-Za-z]:[\\/](?:[^\r\n"'<>|:*?\\/]+[\\/])*[^\s"'<>|:*?\\/]+/g, (hit) => {
    const trimmed = hit.replace(/[),.;:\]]+$/, '');
    const suffix = hit.slice(trimmed.length);
    if (process.platform !== 'win32') return path.win32.basename(trimmed) + suffix;
    return (projectDir ? toSafeReportPath(trimmed, projectDir) : path.basename(trimmed)) + suffix;
  });
  out = out.replace(/\\\\[^\s"'<>|:*?\\]+\\(?:[^\r\n"'<>|:*?\\]+\\)*[^\s"'<>|:*?\\]+/g, '[unc-path]');
  out = out.replace(/(?:^|(?<=[\s"'`(=,:：]))\/(?:Users|home|mnt\/[a-z]|Volumes|private\/var|tmp)\/(?:[^\r\n"'<>|:*?\/]+\/)*[^\s"'<>|:*?\/]+/g, (hit) => {
    const trimmed = hit.replace(/[),.;:\]]+$/, '');
    const suffix = hit.slice(trimmed.length);
    return (projectDir ? toSafeReportPath(trimmed, projectDir) : path.basename(trimmed)) + suffix;
  });
  // 3) 兜底处理含空格的用户主目录残余路径
  const homeDir = os.homedir();
  if (typeof homeDir === 'string' && homeDir.trim()) {
    const absHome = path.resolve(homeDir);
    for (const hVariant of [...new Set([absHome, absHome.replace(/\\/g, '/')])]) {
      const escHome = hVariant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`${escHome}([\\\\/][^\\r\\n"'<>|:*?]+)?`, 'g'), (_m, sub) => {
        if (!sub) return '~';
        const trimmed = (hVariant + sub).replace(/[),.;:\]]+$/, '');
        const suffix = (hVariant + sub).slice(trimmed.length);
        return (projectDir ? toSafeReportPath(trimmed, projectDir) : path.basename(trimmed)) + suffix;
      });
    }
  }
  return out;
}

function writeGate4FailureReport(absVideo, projectDir, flags, reason, extra = {}) {
  if (typeof flags.report !== 'string' || flags.report.trim().length === 0) return false;
  const repPath = path.resolve(flags.report.trim());
  const safeRepChk = assertSafeProjectOutputPath(projectDir, repPath, 'gate4 --report', { flags, jsonKind: 'gate4' });
  if (!safeRepChk.ok) {
    console.error(`[FAIL] ${safeRepChk.error}`);
    return false;
  }
  if (fs.statSync(repPath, { throwIfNoEntry: false })?.isDirectory()) return false;
  if (absVideo && isSameTargetFilePath(repPath, absVideo)) {
    console.error(`[FAIL] Refusing to overwrite input media file with --report: ${repPath}`);
    return false;
  }
  const safeVideoPath = toSafeReportPath(absVideo, projectDir);
  const safeReason = sanitizeReportTextPaths(String(reason ?? ''), projectDir, [absVideo, repPath, projectDir, extra.toolPath]);
  const scratchExists = fs.existsSync(path.join(projectDir, 'scratch'));
  try {
    fs.mkdirSync(path.dirname(repPath), { recursive: true });
    fs.writeFileSync(
      repPath,
      JSON.stringify(
        {
          version: resolveRuntimePluginVersion(),
          pass: false,
          error: safeReason,
          videoPath: safeVideoPath,
          videoSha256: extra.videoSha256 ?? null,
          sizeMiB: extra.sizeMiB ?? null,
          video: null,
          audio: { present: false, analyzer: 'none' },
          frameGlitchAudit: null,
          scratchClean: !scratchExists,
          auditedAtIso: new Date().toISOString(),
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    console.log(`GATE4_REPORT_WRITTEN=${toSafeReportPath(repPath, projectDir)}`);
    return true;
  } catch (wErr) {
    console.error(`[WARN] Failed to write Gate 4 failure report: ${wErr?.message || wErr}`);
    return false;
  }
}

function analyzeGate4Probe(absVideo, sizeMiB, probe, projectDir, flags) {
  const streams = probe.streams || [];
  const vStream = selectPrimaryVideoStream(streams);
  const { audio: aStream, audioStreamIndex: streamIndex, audioMap } = selectDefaultAudioStream(streams);
  const videoSha256 = fs.existsSync(absVideo) && fs.statSync(absVideo).isFile() ? sha256File(absVideo) : null;

  if (typeof flags.report === 'string' && flags.report.trim().length > 0 && isSameTargetFilePath(flags.report.trim(), absVideo)) {
    console.error(`[FAIL] Refusing to overwrite input media file with --report: ${path.resolve(flags.report.trim())}`);
    console.log('GATE4_DELIVERY_PASS=0');
    return 1;
  }

  let ok = true;
  console.log(`[Gate 4] Delivery Audit: ${path.basename(absVideo)} (${sizeMiB} MiB, sha256=${(videoSha256 || '').slice(0, 12)})`);

  if (!vStream) {
    const errMsg = 'Missing video stream';
    console.error(`  [FAIL] ${errMsg}!`);
    writeGate4FailureReport(absVideo, projectDir, flags, errMsg, { videoSha256, sizeMiB: Number(sizeMiB) });
    console.log('GATE4_DELIVERY_PASS=0');
    return 1;
  }

  const fps = parseFraction(vStream.r_frame_rate || vStream.avg_frame_rate);
  const avgFps = parseFraction(vStream.avg_frame_rate);
  const vStreamDur = parseStreamDurationMeta(vStream);
  const fmtDur = Number(probe.format?.duration);
  const dur = Number.isFinite(vStreamDur) && vStreamDur > 0 ? vStreamDur : fmtDur;
  const rawContainerFrames = vStream.nb_frames !== undefined && vStream.nb_frames !== null ? Number(vStream.nb_frames) : NaN;
  const hasRawDecodedFrames = vStream.nb_read_frames !== undefined && vStream.nb_read_frames !== null;
  const decodedFrames = hasRawDecodedFrames
    ? Number(vStream.nb_read_frames)
    : (probe._countFramesRan ? 0 : null);
  const frames = Number.isFinite(rawContainerFrames) && rawContainerFrames > 0
    ? rawContainerFrames
    : (decodedFrames !== null && Number.isFinite(decodedFrames) && decodedFrames > 0 ? decodedFrames : Math.round(dur * fps));
  const disp = resolveDisplayDimensions(vStream);
  const rotNote = disp.rotationDeg !== 0 ? ` (coded ${disp.codedWidth}x${disp.codedHeight}, rotate=${disp.rotationDeg}°)` : '';
  const rawBitrate = resolveVideoRawBitrate(probe, vStream);
  const brCheck = evaluateBitrateCheck(rawBitrate, flags['min-bitrate-mbps']);
  const brText = Number.isFinite(brCheck.mbps) ? `${brCheck.mbps.toFixed(2)} Mbps` : 'N/A';
  const hasExpectedFrames = flags['expected-frames'] !== undefined;
  const expFramesVal = hasExpectedFrames ? parseStrictFiniteFlag(flags['expected-frames']) : NaN;
  const validExpectedFrames = Number.isInteger(expFramesVal) && expFramesVal > 0;

  console.log(
    `  Video: ${vStream.codec_name} | ${disp.width}x${disp.height}${rotNote} | ${Number.isFinite(fps) ? fps.toFixed(2) : 'NaN'} fps | ${Number.isFinite(frames) ? frames : 'NaN'} frames${decodedFrames !== null ? ` (decoded=${Number.isFinite(decodedFrames) ? decodedFrames : 'NaN'})` : ''} (${Number.isFinite(dur) ? dur.toFixed(2) : 'NaN'}s) | ${brText} | ${vStream.pix_fmt || 'unknown'}`
  );

  if (!(disp.width > 0) || !(disp.height > 0) || !Number.isFinite(fps) || fps <= 0 || !Number.isFinite(dur) || dur <= 0 || !Number.isFinite(frames) || frames <= 0) {
    ok = false;
    console.error(`  [FAIL] Invalid/non-finite video stream metadata (dims=${disp.width}x${disp.height}, fps=${fps}, dur=${dur}, frames=${frames})`);
  } else {
    console.log(`  [PASS] Video Metadata: ${disp.width}x${disp.height}${rotNote} @ ${fps.toFixed(2)} fps, ${frames} frames`);
  }

  if (probe._ffprobeDecodeError) {
    ok = false;
    console.error(`  [FAIL] Video bitstream decode error detected by ffprobe: ${probe._ffprobeDecodeError}`);
  }

  let vfrCheck = { measured: false, isVfr: null, maxDriftSec: null, maxDriftIdx: null, tolSec: null, timestampSpanSec: null };
  const vStreamIdx = Number.isInteger(vStream.index) && vStream.index >= 0 ? vStream.index : null;
  const ffprobeChk = validateNonEmptyStringFlag(flags, 'ffprobe-bin');
  const ffmpegChk = validateNonEmptyStringFlag(flags, 'ffmpeg-bin');
  const ffprobe = ffprobeChk.ok ? resolveFfprobeBin(projectDir, flags) : null;
  const ffmpeg = ffmpegChk.ok ? resolveFfmpegBin(projectDir, flags) : null;
  if (!ffprobeChk.ok) {
    ok = false;
    console.error(`  [FAIL] ${ffprobeChk.error}`);
  }
  if (!ffmpegChk.ok) {
    ok = false;
    console.error(`  [FAIL] ${ffmpegChk.error}`);
  }
  if (ffprobe && fs.existsSync(absVideo) && fs.statSync(absVideo).isFile() && Number.isFinite(decodedFrames) && decodedFrames >= 2) {
    const vfrRefFps = (Number.isFinite(avgFps) && avgFps > 0 ? avgFps : fps);
    vfrCheck = detectVideoVfrDrift(ffprobe, absVideo, vfrRefFps, decodedFrames, vStreamIdx);
  }

  if (decodedFrames !== null) {
    if (!Number.isFinite(decodedFrames) || decodedFrames <= 0) {
      ok = false;
      console.error(`  [FAIL] Decoded video frame count invalid (${decodedFrames})`);
    } else if (Number.isFinite(rawContainerFrames) && rawContainerFrames > 0 && decodedFrames !== rawContainerFrames) {
      ok = false;
      console.error(
        `  [FAIL] Decoded video frames (${decodedFrames}) != container nb_frames (${rawContainerFrames}) — video stream truncated/corrupted`
      );
    } else if (validExpectedFrames && decodedFrames !== expFramesVal) {
      ok = false;
      console.error(`  [FAIL] Decoded frames ${decodedFrames} != expected ${flags['expected-frames']}`);
    } else if (Number.isFinite(fps) && fps > 0 && Number.isFinite(dur) && dur > 0) {
      let decodedDur = decodedFrames / fps;
      let effDurFps = fps;
      if (vfrCheck.measured && (vfrCheck.isVfr || flags['allow-vfr'])) {
        if (Number.isFinite(vfrCheck.timestampSpanSec) && vfrCheck.timestampSpanSec > 0) {
          decodedDur = vfrCheck.timestampSpanSec;
        } else if (Number.isFinite(avgFps) && avgFps > 0) {
          decodedDur = decodedFrames / avgFps;
        }
        if (Number.isFinite(avgFps) && avgFps > 0) effDurFps = avgFps;
      } else if (Number.isFinite(avgFps) && avgFps > 0 && Math.abs(avgFps - fps) > 0.01 && Number.isFinite(vfrCheck.timestampSpanSec) && vfrCheck.timestampSpanSec > 0) {
        decodedDur = vfrCheck.timestampSpanSec;
        effDurFps = avgFps;
      }
      const durDiffTol = Math.max(0.15, 3 / Math.min(fps, effDurFps));
      if (Math.abs(decodedDur - dur) > durDiffTol) {
        ok = false;
        console.error(
          `  [FAIL] Decoded video duration mismatch (${decodedDur.toFixed(3)}s from ${decodedFrames} frames vs stream/container ${dur.toFixed(3)}s)`
        );
      }
    }
  }

  if (flags['expected-width'] !== undefined) {
    const expW = parseStrictFiniteFlag(flags['expected-width']);
    if (!Number.isInteger(expW) || expW <= 0 || disp.width !== expW) {
      ok = false;
      console.error(`  [FAIL] Width ${disp.width}${rotNote} != expected ${flags['expected-width']}`);
    }
  }
  if (flags['expected-height'] !== undefined) {
    const expH = parseStrictFiniteFlag(flags['expected-height']);
    if (!Number.isInteger(expH) || expH <= 0 || disp.height !== expH) {
      ok = false;
      console.error(`  [FAIL] Height ${disp.height}${rotNote} != expected ${flags['expected-height']}`);
    }
  }
  if (flags['expected-fps'] !== undefined) {
    const expFps = parseStrictFiniteFlag(flags['expected-fps']);
    if (!Number.isFinite(expFps) || expFps <= 0 || !Number.isFinite(fps) || Math.abs(fps - expFps) > 0.01) {
      ok = false;
      console.error(`  [FAIL] FPS ${Number.isFinite(fps) ? fps.toFixed(2) : 'NaN'} != expected ${flags['expected-fps']}`);
    }
  }
  if (hasExpectedFrames && !validExpectedFrames) {
    ok = false;
    console.error(`  [FAIL] Invalid --expected-frames '${flags['expected-frames']}' (expected positive integer)`);
  } else if (validExpectedFrames && frames !== expFramesVal) {
    ok = false;
    console.error(`  [FAIL] Frames ${frames} != expected ${flags['expected-frames']}`);
  }
  if (flags['min-bitrate-mbps'] !== undefined && flags['min-bitrate-mbps'] !== false) {
    if (!brCheck.ok) {
      ok = false;
      console.error(`  [FAIL] Video bitrate check failed: ${brCheck.reason}`);
    } else {
      console.log(`  [PASS] Video Bitrate: ${brCheck.mbps.toFixed(2)} Mbps >= ${flags['min-bitrate-mbps']} Mbps`);
    }
  }

  if (vfrCheck.measured) {
    if (vfrCheck.isVfr) {
      if (!flags['allow-vfr']) {
        ok = false;
        console.error(
          `  [FAIL] Variable frame rate (VFR) detected at frame #${vfrCheck.maxDriftIdx} (PTS drift ${vfrCheck.maxDriftSec.toFixed(3)}s > ${vfrCheck.tolSec.toFixed(3)}s; transcode to CFR or pass --allow-vfr)`
        );
      } else {
        console.log(
          `  [PASS] Video Frame Timing: irregular frame pacing permitted via --allow-vfr (frame #${vfrCheck.maxDriftIdx}, maxDrift=${vfrCheck.maxDriftSec.toFixed(4)}s)`
        );
      }
    } else {
      console.log('  [PASS] Video Frame Timing: constant frame rate (CFR)');
    }
  }

  let audioAuditSummary = { present: Boolean(aStream), analyzer: null, truePeakDbtp: null, loudnessI_Lufs: null, samplePeakDb: null, durationSec: null, trackCount: 0, tracks: [] };

  if (aStream) {
    const allAudioStreams = streams.filter((st) => st.codec_type === 'audio');
    audioAuditSummary.trackCount = allAudioStreams.length;
    const sampleRate = Number(aStream.sample_rate);
    const channels = Number(aStream.channels || 0);
    const aKbps = Number(aStream.bit_rate || 0) / 1000;
    audioAuditSummary.streamIndex = streamIndex;
    audioAuditSummary.sampleRate = sampleRate;
    audioAuditSummary.channels = channels;
    console.log(
      `  Audio: ${aStream.codec_name} | ${aStream.sample_rate} Hz | ${aStream.channels}ch | ${Number.isFinite(aKbps) ? aKbps.toFixed(1) : 'N/A'} kbps (stream ${audioMap})`
    );
    if (!Number.isFinite(sampleRate) || sampleRate < 44100) {
      ok = false;
      console.error(`  [FAIL] Audio sample rate '${aStream.sample_rate}' invalid or < 44100 Hz`);
    } else {
      console.log(`  [PASS] Audio Sample Rate: ${sampleRate} Hz >= 44100 Hz`);
    }

    let vdMetrics = null;
    let primaryDecision = null;
    let primaryLnMetrics = null;
    if (!ffmpeg) {
      ok = false;
      console.error('  [UNVERIFIED] Audio Levels: ffmpeg unavailable — cannot verify silence or true-peak clipping');
    } else {
      // Use the same track for metadata, true peak, and the supplementary sample peak.
      const audioInputArgs = ['-hide_banner', '-nostats', '-i', absVideo, '-map', audioMap, '-vn'];
      const ln = spawnSync(
        ffmpeg,
        [...audioInputArgs, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'],
        { encoding: 'utf8' }
      );
      const lnMetrics = parseAudioAnalysisOutput('loudnorm', ln.status, `${ln.stderr || ''}\n${ln.stdout || ''}`);
      primaryLnMetrics = lnMetrics;
      const vd = spawnSync(
        ffmpeg,
        [...audioInputArgs, '-af', 'volumedetect', '-f', 'null', '-'],
        { encoding: 'utf8' }
      );
      vdMetrics = parseAudioAnalysisOutput('volumedetect', vd.status, `${vd.stderr || ''}\n${vd.stdout || ''}`);
      const prelimStreamDur = parseStreamDurationMeta(aStream);
      const prelimVdDur =
        vdMetrics && Number.isFinite(vdMetrics.nSamples) && vdMetrics.nSamples > 0 && Number.isFinite(sampleRate) && sampleRate > 0 && channels > 0
          ? vdMetrics.nSamples / (sampleRate * channels)
          : NaN;
      const effAudioDurSec = Number.isFinite(prelimStreamDur) && prelimStreamDur > 0
        ? prelimStreamDur
        : (Number.isFinite(prelimVdDur) && prelimVdDur > 0 ? prelimVdDur : dur);

      const decision = evaluateAudioMetricsDecision(lnMetrics, vdMetrics, flags, effAudioDurSec);
      primaryDecision = decision;
      audioAuditSummary = {
        ...audioAuditSummary,
        analyzer: decision.analyzer,
        loudnessI_Lufs: lnMetrics && Number.isFinite(lnMetrics.meanDb) ? lnMetrics.meanDb : null,
        truePeakDbtp: lnMetrics && Number.isFinite(lnMetrics.peakDb) ? lnMetrics.peakDb : null,
        samplePeakDb: vdMetrics && Number.isFinite(vdMetrics.peakDb) ? vdMetrics.peakDb : null,
      };
      if (!decision.ok) {
        ok = false;
        const tag = decision.unverified ? '[UNVERIFIED]' : '[FAIL]';
        const vdNote = vdMetrics ? ` [supplementary volumedetect max=${vdMetrics.peakDb} dB]` : '';
        console.error(`  ${tag} Audio Levels: ${decision.reason}${vdNote}`);
      } else {
        const m = decision.metrics;
        const meanStr = formatAudioDbMetric(m.meanDb);
        const peakStr = formatAudioDbMetric(m.peakDb);
        console.log(`  [PASS] Audio Levels (${decision.analyzer}): level=${meanStr} | truePeak=${peakStr} (${m.unit})`);
      }
    }

    const primaryAudioPos = Math.max(0, allAudioStreams.indexOf(aStream));
    const primaryTiming = ffprobe && fs.statSync(absVideo, { throwIfNoEntry: false })?.isFile()
      ? probeAudioStreamDecodedTiming(ffprobe, absVideo, aStream, primaryAudioPos)
      : null;
    if (primaryTiming && !primaryTiming.ok && !primaryTiming.unverified) {
      ok = false;
      console.error(`  [FAIL] Primary audio stream (${audioMap}) decode timing check failed: ${primaryTiming.error}`);
    }
    const streamAudioDur = parseStreamDurationMeta(aStream);
    const vdAudioDur = vdMetrics && Number.isFinite(vdMetrics.nSamples) && vdMetrics.nSamples > 0 && Number.isFinite(sampleRate) && sampleRate > 0 && channels > 0
      ? vdMetrics.nSamples / (sampleRate * channels)
      : NaN;
    const primaryDecodedDur = primaryTiming?.ok ? primaryTiming.decodedDurSec : NaN;
    const audioDurCandidates = [streamAudioDur, vdAudioDur, primaryDecodedDur].filter((d) => Number.isFinite(d) && d > 0);
    const minAudioDur = audioDurCandidates.length > 0 ? Math.min(...audioDurCandidates) : null;
    const maxAudioDur = audioDurCandidates.length > 0 ? Math.max(...audioDurCandidates) : null;
    const vStartSec = resolveStreamStartSec(vStream);
    const aStartSec = resolveStreamStartSec(aStream);
    const startOffsetSec = aStartSec - vStartSec;
    audioAuditSummary.durationSec = minAudioDur !== null ? Number(minAudioDur.toFixed(4)) : null;
    audioAuditSummary.videoStartTimeSec = Number(vStartSec.toFixed(4));
    audioAuditSummary.startTimeSec = Number(aStartSec.toFixed(4));
    audioAuditSummary.startOffsetSec = Number(startOffsetSec.toFixed(4));
    const primaryTrackRecord = {
      streamIndex,
      streamMap: audioMap,
      isDefault: true,
      codec: aStream.codec_name || null,
      sampleRate: Number.isFinite(sampleRate) ? sampleRate : null,
      channels: Number.isFinite(channels) ? channels : null,
      analyzer: primaryDecision?.analyzer ?? null,
      loudnessI_Lufs: primaryLnMetrics && Number.isFinite(primaryLnMetrics.meanDb) ? primaryLnMetrics.meanDb : null,
      truePeakDbtp: primaryLnMetrics && Number.isFinite(primaryLnMetrics.peakDb) ? primaryLnMetrics.peakDb : null,
      samplePeakDb: vdMetrics && Number.isFinite(vdMetrics.peakDb) ? vdMetrics.peakDb : null,
      durationSec: minAudioDur !== null ? Number(minAudioDur.toFixed(4)) : null,
      startOffsetSec: Number(startOffsetSec.toFixed(4)),
      pass: Boolean(Number.isFinite(sampleRate) && sampleRate >= 44100 && (!primaryDecision || primaryDecision.ok) && (!primaryTiming || primaryTiming.ok || primaryTiming.unverified)),
    };
    const trackRecords = [primaryTrackRecord];
    if (Number.isFinite(dur) && Number.isFinite(fps) && fps > 0) {
      const shortTol = Math.max(0.08, 2 / fps);
      const longTol = Math.max(0.15, 3 / fps);
      const startTol = Math.max(0.08, 2 / fps);
      const allowAudioOffset = Boolean(flags['allow-audio-offset']);
      const vEndSec = vStartSec + dur;
      let extraAudioMismatch = false;
      for (let aIdx = 0; aIdx < allAudioStreams.length; aIdx++) {
        const st = allAudioStreams[aIdx];
        if (st === aStream) continue;
        const trackTag = st.index !== undefined ? `#${st.index}` : `audio:${aIdx}`;
        const stMap = Number.isInteger(st.index) && st.index >= 0 ? `0:${st.index}` : `0:a:${aIdx}`;
        const stSr = Number(st.sample_rate);
        const stCh = Number(st.channels || 0);
        let stPass = true;
        if (!Number.isFinite(stSr) || stSr < 44100) {
          ok = false;
          stPass = false;
          extraAudioMismatch = true;
          console.error(`  [FAIL] Secondary audio stream (${trackTag}) sample rate '${st.sample_rate}' invalid or < 44100 Hz`);
        }
        const stStartSec = resolveStreamStartSec(st);
        const stOffsetSec = stStartSec - vStartSec;
        if (!allowAudioOffset && Math.abs(stOffsetSec) > startTol) {
          ok = false;
          stPass = false;
          extraAudioMismatch = true;
          console.error(
            `  [FAIL] Secondary audio stream (${trackTag}) start_time offset (${stStartSec.toFixed(3)}s vs video ${vStartSec.toFixed(3)}s, offset=${stOffsetSec >= 0 ? '+' : ''}${stOffsetSec.toFixed(3)}s > ${startTol.toFixed(3)}s; pass --allow-audio-offset to override)`
          );
        }
        let stVdDur = NaN;
        let stLnMetrics = null;
        let stVdMetrics = null;
        let stDecision = null;
        if (!ffmpeg) {
          ok = false;
          stPass = false;
          extraAudioMismatch = true;
          console.error(`  [UNVERIFIED] Secondary audio stream (${trackTag}) levels: ffmpeg unavailable`);
        } else if (fs.statSync(absVideo, { throwIfNoEntry: false })?.isFile()) {
          const stInputArgs = ['-hide_banner', '-nostats', '-i', absVideo, '-map', stMap, '-vn'];
          const stLn = spawnSync(
            ffmpeg,
            [...stInputArgs, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'],
            { encoding: 'utf8' }
          );
          stLnMetrics = parseAudioAnalysisOutput('loudnorm', stLn.status, `${stLn.stderr || ''}\n${stLn.stdout || ''}`);
          const stVd = spawnSync(
            ffmpeg,
            [...stInputArgs, '-af', 'volumedetect', '-f', 'null', '-'],
            { encoding: 'utf8' }
          );
          stVdMetrics = parseAudioAnalysisOutput('volumedetect', stVd.status, `${stVd.stderr || ''}\n${stVd.stdout || ''}`);
          if (stVdMetrics && Number.isFinite(stVdMetrics.nSamples) && stVdMetrics.nSamples > 0 && Number.isFinite(stSr) && stSr > 0 && stCh > 0) {
            stVdDur = stVdMetrics.nSamples / (stSr * stCh);
          }
          const stPrelimDur = parseStreamDurationMeta(st);
          const stEffDur = Number.isFinite(stPrelimDur) && stPrelimDur > 0
            ? stPrelimDur
            : (Number.isFinite(stVdDur) && stVdDur > 0 ? stVdDur : dur);
          stDecision = evaluateAudioMetricsDecision(stLnMetrics, stVdMetrics, flags, stEffDur);
          if (!stDecision.ok) {
            ok = false;
            stPass = false;
            extraAudioMismatch = true;
            const stTag = stDecision.unverified ? '[UNVERIFIED]' : '[FAIL]';
            const stVdNote = stVdMetrics ? ` [supplementary volumedetect max=${stVdMetrics.peakDb} dB]` : '';
            console.error(`  ${stTag} Secondary audio stream (${trackTag}) levels: ${stDecision.reason}${stVdNote}`);
          } else {
            const sm = stDecision.metrics;
            console.log(`  [PASS] Secondary Audio (${trackTag}, ${stDecision.analyzer}): sr=${stSr}Hz | level=${formatAudioDbMetric(sm.meanDb)} | truePeak=${formatAudioDbMetric(sm.peakDb)} (${sm.unit})`);
          }
        }
        const stTiming = ffprobe && fs.statSync(absVideo, { throwIfNoEntry: false })?.isFile()
          ? probeAudioStreamDecodedTiming(ffprobe, absVideo, st, aIdx)
          : null;
        if (stTiming && !stTiming.ok && !stTiming.unverified) {
          ok = false;
          stPass = false;
          extraAudioMismatch = true;
          console.error(`  [FAIL] Secondary audio stream (${trackTag}) decode timing check failed: ${stTiming.error}`);
        }
        const stMetaDur = parseStreamDurationMeta(st);
        const stDurCandidates = [stMetaDur, stVdDur, stTiming?.ok ? stTiming.decodedDurSec : NaN].filter((d) => Number.isFinite(d) && d > 0);
        if (stDurCandidates.length === 0) {
          ok = false;
          stPass = false;
          extraAudioMismatch = true;
          console.error(
            `  [UNVERIFIED] Secondary audio stream (${trackTag}) duration missing/unverified (stream metadata and decoded sample duration unavailable)`
          );
          trackRecords.push({
            streamIndex: Number.isInteger(st.index) ? st.index : null,
            streamMap: stMap,
            isDefault: false,
            codec: st.codec_name || null,
            sampleRate: Number.isFinite(stSr) ? stSr : null,
            channels: Number.isFinite(stCh) ? stCh : null,
            analyzer: stDecision?.analyzer ?? null,
            loudnessI_Lufs: stLnMetrics && Number.isFinite(stLnMetrics.meanDb) ? stLnMetrics.meanDb : null,
            truePeakDbtp: stLnMetrics && Number.isFinite(stLnMetrics.peakDb) ? stLnMetrics.peakDb : null,
            samplePeakDb: stVdMetrics && Number.isFinite(stVdMetrics.peakDb) ? stVdMetrics.peakDb : null,
            durationSec: null,
            startOffsetSec: Number(stOffsetSec.toFixed(4)),
            pass: false,
          });
          continue;
        }
        const stMinDur = Math.min(...stDurCandidates);
        const stMaxDur = Math.max(...stDurCandidates);
        const stGap = stTiming?.ok ? stTiming.maxGapSec : 0;
        if (!flags['allow-short-audio'] && stGap > shortTol) {
          ok = false;
          stPass = false;
          extraAudioMismatch = true;
          console.error(
            `  [FAIL] Secondary audio stream (${trackTag}) contains middle gap (${stGap.toFixed(3)}s > ${shortTol.toFixed(3)}s, decoded=${stMinDur.toFixed(3)}s; pass --allow-short-audio to override)`
          );
        }
        const stEndMinSec = stStartSec + stMinDur;
        const stEndMaxSec = stStartSec + stMaxDur;
        if (!flags['allow-short-audio'] && (dur - stMinDur > shortTol || (!allowAudioOffset && vEndSec - stEndMinSec > shortTol))) {
          ok = false;
          stPass = false;
          extraAudioMismatch = true;
          console.error(
            `  [FAIL] Secondary audio stream (${trackTag}) truncated/ends early vs video (audio=[${stStartSec.toFixed(3)}..${stEndMinSec.toFixed(3)}s] vs video=[${vStartSec.toFixed(3)}..${vEndSec.toFixed(3)}s]; pass --allow-short-audio to override)`
          );
        }
        if (stMaxDur - dur > longTol || (!allowAudioOffset && stEndMaxSec - vEndSec > longTol)) {
          ok = false;
          stPass = false;
          extraAudioMismatch = true;
          console.error(
            `  [FAIL] Secondary audio stream (${trackTag}) extends past video end (audio=[${stStartSec.toFixed(3)}..${stEndMaxSec.toFixed(3)}s] vs video=[${vStartSec.toFixed(3)}..${vEndSec.toFixed(3)}s]; video stream may be truncated or audio offset)`
          );
        }
        trackRecords.push({
          streamIndex: Number.isInteger(st.index) ? st.index : null,
          streamMap: stMap,
          isDefault: false,
          codec: st.codec_name || null,
          sampleRate: Number.isFinite(stSr) ? stSr : null,
          channels: Number.isFinite(stCh) ? stCh : null,
          analyzer: stDecision?.analyzer ?? null,
          loudnessI_Lufs: stLnMetrics && Number.isFinite(stLnMetrics.meanDb) ? stLnMetrics.meanDb : null,
          truePeakDbtp: stLnMetrics && Number.isFinite(stLnMetrics.peakDb) ? stLnMetrics.peakDb : null,
          samplePeakDb: stVdMetrics && Number.isFinite(stVdMetrics.peakDb) ? stVdMetrics.peakDb : null,
          durationSec: Number(stMinDur.toFixed(4)),
          startOffsetSec: Number(stOffsetSec.toFixed(4)),
          pass: stPass,
        });
      }
      audioAuditSummary.tracks = trackRecords;
      const audioStartMisaligned = !allowAudioOffset && Math.abs(startOffsetSec) > startTol;
      if (audioStartMisaligned) {
        ok = false;
        console.error(
          `  [FAIL] Audio/video start_time desync (audio start=${aStartSec.toFixed(3)}s, video start=${vStartSec.toFixed(3)}s, offset=${startOffsetSec >= 0 ? '+' : ''}${startOffsetSec.toFixed(3)}s, |offset| > ${startTol.toFixed(3)}s; pass --allow-audio-offset to override)`
        );
      }
      const primaryGapSec = primaryTiming?.ok ? primaryTiming.maxGapSec : 0;
      const audioGapDetected = !flags['allow-short-audio'] && primaryGapSec > shortTol;
      if (audioGapDetected) {
        ok = false;
        console.error(
          `  [FAIL] Audio stream (${audioMap}) contains middle gap (${primaryGapSec.toFixed(3)}s > ${shortTol.toFixed(3)}s, decoded=${minAudioDur !== null ? minAudioDur.toFixed(3) : 'N/A'}s; pass --allow-short-audio to override)`
        );
      }
      let audioShort = false;
      let audioLong = false;
      if (minAudioDur === null || maxAudioDur === null) {
        ok = false;
        console.error(
          `  [UNVERIFIED] Audio stream (${audioMap}) duration missing/unverified (stream metadata and decoded sample duration unavailable)`
        );
      } else {
        const aEndMinSec = aStartSec + minAudioDur;
        const aEndMaxSec = aStartSec + maxAudioDur;
        audioShort = !flags['allow-short-audio'] && (dur - minAudioDur > shortTol || (!allowAudioOffset && vEndSec - aEndMinSec > shortTol));
        audioLong = maxAudioDur - dur > longTol || (!allowAudioOffset && aEndMaxSec - vEndSec > longTol);
        if (audioShort) {
          ok = false;
          console.error(
            `  [FAIL] Audio stream truncated/ends before video (audio=[${aStartSec.toFixed(3)}..${aEndMinSec.toFixed(3)}s] (${minAudioDur.toFixed(3)}s) vs video=[${vStartSec.toFixed(3)}..${vEndSec.toFixed(3)}s] (${dur.toFixed(3)}s); pass --allow-short-audio to override)`
          );
        }
        if (audioLong) {
          ok = false;
          console.error(
            `  [FAIL] Audio stream extends past video bounds (audio=[${aStartSec.toFixed(3)}..${aEndMaxSec.toFixed(3)}s] (${maxAudioDur.toFixed(3)}s) vs video=[${vStartSec.toFixed(3)}..${vEndSec.toFixed(3)}s] (${dur.toFixed(3)}s); video may be truncated or audio delayed/misaligned)`
          );
        }
        if (!audioStartMisaligned && !audioShort && !audioLong && !audioGapDetected && !extraAudioMismatch) {
          console.log(`  [PASS] Audio Sync: dur=${minAudioDur.toFixed(2)}s vs video ${dur.toFixed(2)}s (startOffset=${startOffsetSec >= 0 ? '+' : ''}${startOffsetSec.toFixed(3)}s)`);
        }
      }
      if (audioStartMisaligned || audioGapDetected || minAudioDur === null || maxAudioDur === null || audioShort || audioLong) {
        primaryTrackRecord.pass = false;
      }
    } else {
      audioAuditSummary.tracks = trackRecords;
    }
  } else if (!flags['allow-silent']) {
    ok = false;
    console.error('  [FAIL] Missing audio stream (pass --allow-silent if video is intentionally silent)');
  } else {
    console.log('  [PASS] Audio: none (--allow-silent enabled)');
  }

  let frameGlitchAudit = { skipped: true, scannedFrames: 0, whiteFlashes: 0, blackDrops: 0, decodeError: false, samples: [] };
  if (!flags['skip-flash-scan'] && ffmpeg) {
    const vMapArg = vStreamIdx !== null ? `0:${vStreamIdx}` : '0:v:0';
    const vColorRange = resolveVideoLumaColorRange(vStream);
    const glitchRes = runGate4FrameGlitchAudit(absVideo, ffmpeg, Number.isFinite(fps) && fps > 0 ? fps : 30, vMapArg, { colorRange: vColorRange });
    const sampleList = [
      ...glitchRes.whiteFlashes.slice(0, 3).map((x) => ({ type: 'white-flash', ...x })),
      ...glitchRes.blackDrops.slice(0, 2).map((x) => ({ type: 'webgl-drop', ...x })),
    ];
    frameGlitchAudit = {
      skipped: false,
      scannedFrames: glitchRes.scannedFrames,
      whiteFlashes: glitchRes.whiteFlashes.length,
      blackDrops: glitchRes.blackDrops.length,
      colorRange: glitchRes.colorRange || vColorRange,
      decodeError: Boolean(glitchRes.decodeError),
      samples: sampleList,
      ...(glitchRes.reason ? { reason: sanitizeReportTextPaths(String(glitchRes.reason), projectDir, [absVideo, projectDir, ffmpeg]) } : {}),
      ...(Array.isArray(glitchRes.reviewWarnings) && glitchRes.reviewWarnings.length > 0
        ? { reviewWarnings: glitchRes.reviewWarnings }
        : {}),
    };
    if (Array.isArray(glitchRes.reviewWarnings) && glitchRes.reviewWarnings.length > 0) {
      for (const rw of glitchRes.reviewWarnings) {
        console.warn(`  [REVIEW] Frame Glitch Audit: ${rw}`);
      }
    }
    const expectedScanTargets = [];
    if (Number.isFinite(rawContainerFrames) && rawContainerFrames > 0) expectedScanTargets.push(rawContainerFrames);
    if (decodedFrames !== null && Number.isFinite(decodedFrames) && decodedFrames > 0) expectedScanTargets.push(decodedFrames);
    if (validExpectedFrames) expectedScanTargets.push(expFramesVal);
    const scanCountMismatch = expectedScanTargets.some((exp) => Number.isFinite(exp) && glitchRes.scannedFrames !== exp);

    if (glitchRes.decodeError) {
      ok = false;
      console.error(`  [FAIL] Video decode error during frame scan: ${glitchRes.reason}`);
    } else if (glitchRes.unverified) {
      if (!flags['allow-flash-frames']) {
        ok = false;
        console.error(`  [UNVERIFIED] Frame Glitch Audit: ${glitchRes.reason}`);
      } else {
        console.warn(`  [WARN] Frame Glitch Audit (${glitchRes.reason}, bypassed via --allow-flash-frames)`);
      }
    } else if (scanCountMismatch) {
      ok = false;
      console.error(
        `  [FAIL] Frame scan count mismatch (scanned=${glitchRes.scannedFrames}, container=${Number.isFinite(rawContainerFrames) ? rawContainerFrames : 'N/A'}, decoded=${decodedFrames ?? 'N/A'}, expected=${flags['expected-frames'] ?? 'N/A'})`
      );
    } else if (!glitchRes.pass && !flags['allow-flash-frames']) {
      ok = false;
      const sampleDesc = sampleList.map((s) => `${s.type}@${s.sec}s(f${s.frame},Y=${s.yavg})`).join(', ');
      console.error(
        `  [FAIL] Frame Glitch Audit: ${glitchRes.whiteFlashes.length} white flash(es) and ${glitchRes.blackDrops.length} isolated black drop(s) across ${glitchRes.scannedFrames} frames (${sampleDesc}; re-render affected segments at lower concurrency or pass --allow-flash-frames)`
      );
    } else {
      console.log(
        `  [PASS] Frame Glitch Audit: ${glitchRes.whiteFlashes.length} white flashes, ${glitchRes.blackDrops.length} isolated WebGL black drops across ${glitchRes.scannedFrames} frames`
      );
    }
  } else if (flags['skip-flash-scan']) {
    console.log('  [SKIP] Frame Glitch Audit: skipped via --skip-flash-scan');
  } else {
    frameGlitchAudit.reason = 'ffmpeg unavailable';
    if (!flags['allow-flash-frames']) {
      ok = false;
      console.error('  [UNVERIFIED] Frame Glitch Audit: ffmpeg unavailable (install ffmpeg, pass --ffmpeg-bin <path>, or explicitly pass --skip-flash-scan)');
    } else {
      console.warn('  [WARN] Frame Glitch Audit: ffmpeg unavailable (bypassed via --allow-flash-frames)');
    }
  }

  let contentAudit;
  if (flags['content-audit'] || flags['content-strict']) {
    const {scan}=createRequire(import.meta.url)('./content-audit.cjs');
    contentAudit=scan({ffmpeg,file:absVideo,duration:dur,videoMap:vStreamIdx!==null?'0:'+vStreamIdx:'0:v:0',
      audioMap:aStream?audioMap:null,manifest:flags.contentManifest,allowSilent:!!flags['allow-silent']});
    if (flags['content-strict'] && contentAudit.issues.length) ok=false;
    console.log('CONTENT_AUDIT='+contentAudit.status+' issues='+contentAudit.issues.length);
  }
  const scratchExists = fs.existsSync(path.join(projectDir, 'scratch'));
  console.log(`  Scratch Dir Clean: ${!scratchExists} (SCRATCH_EXISTS=${scratchExists})`);
  if (scratchExists && !flags['allow-dirty-scratch']) {
    ok = false;
    console.error(`  [FAIL] Dirty scratch/ directory detected (${toSafeReportPath(path.join(projectDir, 'scratch'), projectDir)}); clean up or pass --allow-dirty-scratch`);
  }
  if (typeof flags.report === 'string' && flags.report.trim().length > 0) {
    const repPath = path.resolve(flags.report.trim());
    if (isSameTargetFilePath(repPath, absVideo)) {
      ok = false;
      console.error(`[FAIL] Refusing to overwrite input media file with --report: ${repPath}`);
    } else {
      const safeVideoPath = toSafeReportPath(absVideo, projectDir);
      fs.mkdirSync(path.dirname(repPath), { recursive: true });
      fs.writeFileSync(
        repPath,
        JSON.stringify(
          {
            version: resolveRuntimePluginVersion(),
            pass: ok,
            videoPath: safeVideoPath,
            videoSha256,
            sizeMiB: Number(sizeMiB),
            video: {
              codec: vStream.codec_name,
              width: disp.width,
              height: disp.height,
              codedWidth: disp.codedWidth,
              codedHeight: disp.codedHeight,
              rotationDeg: disp.rotationDeg,
              fps,
              frames,
              decodedFrames,
              durationSec: dur,
              bitrateMbps: Number.isFinite(brCheck.mbps) ? Number(brCheck.mbps.toFixed(3)) : null,
              pixFmt: vStream.pix_fmt || null,
              isVfr: vfrCheck.measured ? Boolean(vfrCheck.isVfr) : null,
              vfrMaxDriftSec: vfrCheck.measured ? Number(vfrCheck.maxDriftSec.toFixed(4)) : null,
              vfrAllowed: Boolean(flags['allow-vfr']),
            },
            audio: audioAuditSummary,
            frameGlitchAudit,
            ...(contentAudit && {contentAudit}),
            scratchClean: !scratchExists,
            auditedAtIso: new Date().toISOString(),
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
      console.log(`GATE4_REPORT_WRITTEN=${toSafeReportPath(repPath, projectDir)}`);
    }
  }
  console.log(`GATE4_DELIVERY_PASS=${ok ? 1 : 0}`);
  return ok ? 0 : 1;
}

function runGate4(videoPath, projectDir, flags) {
  if (
    Object.prototype.hasOwnProperty.call(flags, 'report') &&
    flags.report !== undefined &&
    (typeof flags.report !== 'string' || flags.report.trim().length === 0)
  ) {
    console.error('[FAIL] Invalid --report value (expected non-empty output file path)');
    console.log('GATE4_DELIVERY_PASS=0');
    return 1;
  }
  if (typeof flags.report === 'string') {
    const safeRep = assertSafeProjectOutputPath(projectDir, path.resolve(flags.report.trim()), 'gate4 --report', { flags, jsonKind: 'gate4' });
    if (!safeRep.ok) {
      console.error(`[FAIL] ${safeRep.error}`);
      console.log('GATE4_DELIVERY_PASS=0');
      return 1;
    }
    if (fs.statSync(path.resolve(flags.report.trim()), { throwIfNoEntry: false })?.isDirectory()) {
      console.error(`[FAIL] Invalid --report path: '${flags.report}' is an existing directory (expected JSON file path)`);
      console.log('GATE4_DELIVERY_PASS=0');
      return 1;
    }
  }
  const knownChk = validateKnownFlagsForCommand('gate4', flags);
  if (!knownChk.ok) {
    console.error(`[FAIL] ${knownChk.error}`);
    writeGate4FailureReport(videoPath ? path.resolve(videoPath) : '', projectDir, flags, knownChk.error);
    console.log('GATE4_DELIVERY_PASS=0');
    return 1;
  }
  const boolChk = validateBooleanFlags(flags);
  if (!boolChk.ok) {
    console.error(`[FAIL] ${boolChk.error}`);
    writeGate4FailureReport(videoPath ? path.resolve(videoPath) : '', projectDir, flags, boolChk.error);
    console.log('GATE4_DELIVERY_PASS=0');
    return 1;
  }
  if (!videoPath) {
    console.error('Usage: node qa-gate-runner.mjs gate4 <video.mp4> [--project <dir>] [--expected-frames N] ...');
    writeGate4FailureReport('', projectDir, flags, 'Missing video path argument');
    console.log('GATE4_DELIVERY_PASS=0');
    return 1;
  }
  const absVideo = path.resolve(videoPath);
  if (typeof flags.report === 'string' && isSameTargetFilePath(flags.report.trim(), absVideo)) {
    console.error(`[FAIL] Refusing to overwrite input media file with --report: ${path.resolve(flags.report.trim())}`);
    console.log('GATE4_DELIVERY_PASS=0');
    return 1;
  }
  let reportVideoSha256 = null;
  let reportSizeMiB = null;
  try {
    if (!fs.existsSync(absVideo)) {
      const errMsg = `Video file not found: ${absVideo}`;
      console.error(`[FAIL] ${errMsg}`);
      writeGate4FailureReport(absVideo, projectDir, flags, errMsg);
      console.log('GATE4_DELIVERY_PASS=0');
      return 1;
    }

    for (const toolFlag of ['ffprobe-bin', 'ffmpeg-bin']) {
      const toolChk = validateNonEmptyStringFlag(flags, toolFlag);
      if (!toolChk.ok) {
        console.error(`[FAIL] ${toolChk.error}`);
        writeGate4FailureReport(absVideo, projectDir, flags, toolChk.error);
        console.log('GATE4_DELIVERY_PASS=0');
        return 1;
      }
    }

    const ffprobe = resolveFfprobeBin(projectDir, flags);
    if (!ffprobe) {
      const errMsg = 'ffprobe not found in node_modules/@remotion/compositor-* or system PATH.';
      console.error(`[UNVERIFIED] ${errMsg}`);
      writeGate4FailureReport(absVideo, projectDir, flags, errMsg);
      console.log('GATE4_DELIVERY_PASS=0');
      return 1;
    }

    const stat = fs.statSync(absVideo);
    const sizeMiB = (stat.size / (1024 * 1024)).toFixed(2);
    reportSizeMiB = Number(sizeMiB);
    reportVideoSha256 = stat.isFile() ? sha256File(absVideo) : null;
    let probe;
    const probeRes = spawnSync(
      ffprobe,
      ['-v', 'error', '-count_frames', '-print_format', 'json', '-show_format', '-show_streams', absVideo],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    );
    if (probeRes.error || probeRes.status !== 0) {
      const errMsg = probeRes.error ? probeRes.error.message : (String(probeRes.stderr || '').trim() || `exit=${probeRes.status}`);
      console.error(`[FAIL] ffprobe failed on ${absVideo}: ${errMsg}`);
      writeGate4FailureReport(absVideo, projectDir, flags, `ffprobe failed: ${errMsg}`, { videoSha256: reportVideoSha256, sizeMiB: reportSizeMiB, toolPath: ffprobe });
      console.log('GATE4_DELIVERY_PASS=0');
      return 1;
    }
    try {
      probe = JSON.parse(probeRes.stdout || '{}');
      probe._countFramesRan = true;
      const ffprobeErr = String(probeRes.stderr || '').trim();
      if (ffprobeErr) {
        probe._ffprobeDecodeError = ffprobeErr.split(/\r?\n/)[0];
      }
      const probeVs = selectPrimaryVideoStream(probe.streams);
      if (probeVs && parsePositiveBitrate(probeVs.bit_rate) === null) {
        const vDurVal = Number(probeVs.duration);
        const fDurVal = Number(probe.format?.duration);
        const refDur = Number.isFinite(vDurVal) && vDurVal > 0 ? vDurVal : fDurVal;
        const pktBr = probeVideoPacketBitrate(ffprobe, absVideo, refDur, Number.isInteger(probeVs.index) ? probeVs.index : null);
        if (pktBr !== null) probe._computedVideoBitrate = pktBr;
      }
    } catch (err) {
      const errMsg = `ffprobe failed: ${err.message || err}`;
      console.error(`[FAIL] ffprobe failed on ${absVideo}: ${err.message || err}`);
      writeGate4FailureReport(absVideo, projectDir, flags, errMsg, { videoSha256: reportVideoSha256, sizeMiB: reportSizeMiB });
      console.log('GATE4_DELIVERY_PASS=0');
      return 1;
    }
    const effectiveFlags = { ...flags };
    if (Object.prototype.hasOwnProperty.call(flags, 'from-manifest') && flags['from-manifest'] !== undefined && flags['from-manifest'] !== false) {
      if (typeof flags['from-manifest'] === 'string' && flags['from-manifest'].trim().length === 0) {
        const errMsg = '--from-manifest cannot be empty (omit value for MainComposition or pass a composition ID)';
        console.error(`[FAIL] ${errMsg}`);
        writeGate4FailureReport(absVideo, projectDir, flags, errMsg, { videoSha256: reportVideoSha256, sizeMiB: reportSizeMiB });
        console.log('GATE4_DELIVERY_PASS=0');
        return 1;
      }
      const mfComp = flags['from-manifest'] === true
        ? 'MainComposition'
        : String(flags['from-manifest']).trim();
      const mf = resolveRenderManifest(projectDir, mfComp, flags);
      if (!mf) {
        const errMsg = `--from-manifest could not resolve render manifest (comp=${mfComp}) in ${projectDir}`;
        console.error(`[FAIL] ${errMsg}`);
        writeGate4FailureReport(absVideo, projectDir, flags, errMsg, { videoSha256: reportVideoSha256, sizeMiB: reportSizeMiB });
        console.log('GATE4_DELIVERY_PASS=0');
        return 1;
      }
      if (effectiveFlags['expected-width'] === undefined) effectiveFlags['expected-width'] = String(mf.width);
      if (effectiveFlags['expected-height'] === undefined) effectiveFlags['expected-height'] = String(mf.height);
      if (effectiveFlags['expected-fps'] === undefined) effectiveFlags['expected-fps'] = String(mf.fps);
      if (effectiveFlags['expected-frames'] === undefined) effectiveFlags['expected-frames'] = String(mf.durationInFrames);
      effectiveFlags.contentManifest = mf;
    }
    return analyzeGate4Probe(absVideo, sizeMiB, probe, projectDir, effectiveFlags);
  } catch (err) {
    const errMsg = err?.message || String(err);
    console.error(`[FAIL] ${errMsg}`);
    writeGate4FailureReport(absVideo, projectDir, flags, errMsg, { videoSha256: reportVideoSha256, sizeMiB: reportSizeMiB });
    console.log('GATE4_DELIVERY_PASS=0');
    return 1;
  }
}

function runManifest(compId, projectDir, flags) {
  for (const k of ['comp', 'out']) {
    const chk = validateNonEmptyStringFlag(flags, k);
    if (!chk.ok) {
      console.error(`[FAIL] ${chk.error}`);
      return 1;
    }
  }
  const resolvedComp = compId && !String(compId).startsWith('--') ? compId : (typeof flags.comp === 'string' ? flags.comp.trim() : 'MainComposition');
  const manifest = resolveRenderManifest(projectDir, resolvedComp, flags);
  if (!manifest) {
    console.error(`[FAIL] Cannot generate render manifest: missing src/data/timeline.ts in ${projectDir}`);
    return 1;
  }
  const outPath = typeof flags.out === 'string'
    ? path.resolve(flags.out.trim())
    : path.join(projectDir, 'out', 'render_manifest.json');
  const safeManifestOut = assertSafeProjectOutputPath(projectDir, outPath, 'manifest --out', { flags, jsonKind: 'manifest' });
  if (!safeManifestOut.ok) {
    console.error(`[FAIL] ${safeManifestOut.error}`);
    return 1;
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(sanitizeRenderManifest(manifest), null, 2) + '\n', 'utf8');
  console.log(`[Manifest] ${manifest.compId} | ${manifest.width}x${manifest.height} @ ${manifest.fps}fps | showCredit=${manifest.showCredit} | ${manifest.totalDurationSec}s (${manifest.durationInFrames} frames, lastFrame=${manifest.lastFrame}) -> ${outPath}`);
  console.log('RENDER_MANIFEST_OK=1');
  return 0;
}

// A renderer samples frame n at n / fps. Preserve integer boundaries despite floating-point noise.
function firstFrameAtOrAfter(sec, fps) {
  const frame = sec * fps;
  const nearest = Math.round(frame);
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(frame)) * 2;
  return Math.abs(frame - nearest) <= tolerance ? nearest : Math.ceil(frame);
}

function parseOptionalSinglePort(flags) {
  const raw = flags.port ?? flags['base-port'];
  if (raw === undefined || raw === null) return null;
  if (raw === true || String(raw).trim() === '') {
    throw new Error('Invalid --port (expected integer 1024..65000)');
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65000) {
    throw new Error(`Invalid --port '${raw}' (expected integer 1024..65000)`);
  }
  return parsed;
}

function prepareSpawnArgsWithTempPropsFile(args, tmpDir = os.tmpdir()) {
  const createdFiles = [];
  const baseTmpDir = tmpDir && fs.existsSync(tmpDir) ? tmpDir : os.tmpdir();
  const spawnArgs = args.map((arg) => {
    if (typeof arg === 'string' && arg.startsWith('--props=')) {
      const rawPayload = arg.slice('--props='.length);
      if (rawPayload.startsWith('{') || rawPayload.startsWith('[')) {
        const tmpPropsFile = path.join(
          baseTmpDir,
          `remotion_props_${process.pid}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.json`
        );
        fs.writeFileSync(tmpPropsFile, rawPayload, 'utf8');
        installProcessCleanupHandlers();
        activeTempFiles.add(tmpPropsFile);
        createdFiles.push(tmpPropsFile);
        return `--props=${tmpPropsFile}`;
      }
    }
    return arg;
  });
  return {
    spawnArgs,
    cleanup() {
      for (const f of createdFiles) {
        activeTempFiles.delete(f);
        try {
          fs.rmSync(f, { force: true });
        } catch {
          // ignore cleanup errors
        }
      }
    },
  };
}

function appendRemotionAudioFlags(args, { muted = false, audioBitrate = '256k' } = {}) {
  if (muted) {
    args.push('--muted');
  } else {
    args.push('--audio-codec=aac', `--audio-bitrate=${audioBitrate}`);
  }
  return args;
}

function runPreview(compId, rangeArg, projectDir, flags, reviewedManifest = null) {
  if (!compId || String(compId).startsWith('--')) {
    console.error('Usage: node qa-gate-runner.mjs preview <CompId> [<startSec-endSec>] [--scene <sceneId> | --cut <sec>] [--project <dir>]');
    return 1;
  }
  const glChk = resolveValidatedGlBackend(flags, process.env, process.platform);
  if (!glChk.ok) {
    console.error(`[FAIL] ${glChk.error}`);
    return 1;
  }
  for (const k of ['out', 'scene', 'props']) {
    const chk = validateNonEmptyStringFlag(flags, k);
    if (!chk.ok) {
      console.error(`[FAIL] ${chk.error}`);
      return 1;
    }
  }
  if ((flags.scene !== undefined && flags.scene !== false) && rangeArg) {
    console.error(`[FAIL] Unexpected positional range '${rangeArg}' alongside --scene`);
    return 1;
  }
  if ((flags.cut !== undefined && flags.cut !== false) && rangeArg) {
    console.error(`[FAIL] Unexpected positional range '${rangeArg}' alongside --cut`);
    return 1;
  }

  const manifest = reviewedManifest ?? resolveRenderManifest(projectDir, compId, flags);
  if (flags.fps !== undefined) {
    const rawFlagFps = parseStrictFiniteFlag(flags.fps);
    if (!Number.isFinite(rawFlagFps) || rawFlagFps <= 0) {
      console.error(`[FAIL] Invalid --fps '${flags.fps}'`);
      return 1;
    }
  }
  const fps = manifest ? manifest.fps : (flags.fps !== undefined ? parseStrictFiniteFlag(flags.fps) : 30);
  if (!Number.isFinite(fps) || fps <= 0) {
    console.error(`[FAIL] Invalid fps '${flags.fps}'`);
    return 1;
  }

  let startSec = NaN;
  let endSec = NaN;
  const pad = flags.pad !== undefined ? parseStrictFiniteFlag(flags.pad) : 0.9;
  if (!Number.isFinite(pad) || pad < 0) {
    console.error(`[FAIL] Invalid --pad '${flags.pad}'`);
    return 1;
  }

  const maxTotalDur = manifest ? manifest.totalDurationSec : Number.POSITIVE_INFINITY;
  const maxAllowedFrame = manifest ? manifest.lastFrame : Number.MAX_SAFE_INTEGER;

  if (typeof flags.scene === 'string') {
    if (!manifest || manifest.scenes.length === 0) {
      console.error(`[FAIL] Cannot resolve --scene '${flags.scene}': src/data/timeline.ts missing or empty SCENES`);
      return 1;
    }
    const sc = flags.scene === 'credit' && manifest.showCredit && manifest.effectiveCreditDurationSec > 0
      ? { id: 'credit', startSec: manifest.contentDurationSec, endSec: manifest.totalDurationSec }
      : manifest.scenes.find((s) => s.id === flags.scene);
    if (!sc) {
      const avail = manifest.scenes.map((s) => s.id);
      if (manifest.showCredit && manifest.effectiveCreditDurationSec > 0) avail.push('credit');
      console.error(`[FAIL] Scene '${flags.scene}' not found (available: ${avail.join(', ')})`);
      return 1;
    }
    startSec = Math.max(0, sc.startSec - pad);
    endSec = Math.min(maxTotalDur, sc.endSec + pad);
  } else if (flags.cut !== undefined) {
    const cutSec = parseStrictFiniteFlag(flags.cut);
    if (!Number.isFinite(cutSec) || cutSec < 0) {
      console.error(`[FAIL] Invalid --cut '${flags.cut}'`);
      return 1;
    }
    const cutLimit = manifest ? maxTotalDur : cutSec + pad;
    startSec = Math.max(0, cutSec - pad);
    endSec = Math.min(cutLimit, cutSec + pad);
  } else if (rangeArg && String(rangeArg).includes('-')) {
    const parts = String(rangeArg).split('-');
    if (parts.length !== 2 || parts[0].trim() === '' || parts[1].trim() === '') {
      console.error(`[FAIL] Invalid range '${rangeArg}'`);
      return 1;
    }
    startSec = Number(parts[0]);
    endSec = Number(parts[1]);
  } else {
    console.error('Usage: node qa-gate-runner.mjs preview <CompId> <startSec-endSec> | --scene <sceneId> | --cut <sec>');
    return 1;
  }

  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec) {
    console.error(`[FAIL] Invalid range startSec=${startSec}, endSec=${endSec}`);
    return 1;
  }

  const scale = flags.scale !== undefined ? parseStrictFiniteFlag(flags.scale) : 0.5;
  const nth = flags['every-nth-frame'] !== undefined ? parseStrictFiniteFlag(flags['every-nth-frame']) : 2;
  if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(nth) || nth < 1) {
    console.error(`[FAIL] Invalid --scale '${flags.scale}' or --every-nth-frame '${flags['every-nth-frame']}'`);
    return 1;
  }

  const startFrame = firstFrameAtOrAfter(startSec, fps);
  const endFrame = Math.min(maxAllowedFrame, firstFrameAtOrAfter(endSec, fps) - 1);
  if (startFrame > endFrame) {
    console.error(`[FAIL] Preview range ${startSec}s-${endSec}s contains no available frames at ${fps}fps`);
    return 1;
  }
  const nthInt = Math.max(1, Math.round(nth));
  const entryInfo = resolveProjectEntryInfo(projectDir, flags);
  const entry = manifest?.entry || entryInfo.entryRel;
  const entryHash = manifest?.entryHash ?? entryInfo.entryHash ?? null;
  const displayStart = Number(startSec.toFixed(4));
  const displayEnd = Number(endSec.toFixed(4));
  const rangeTag = `${displayStart}s_${displayEnd}s`;
  const tag = typeof flags.scene === 'string' ? `${flags.scene}_${rangeTag}` : rangeTag;
  const previewHash = computePreviewMediaHash(entry, compId, startFrame, endFrame, fps, scale, nthInt, manifest, entryHash);
  const outPath = typeof flags.out === 'string'
    ? path.resolve(flags.out.trim())
    : path.join(projectDir, 'out', '.previews', `preview_${compId}_${tag}_${previewHash}.mp4`);
  const safePreviewOut = assertSafeProjectOutputPath(projectDir, outPath, 'preview --out', {
    requireVideoExt: true, flags, sidecars: flags.out ? [] : [`${outPath}.meta.json`],
  });
  if (!safePreviewOut.ok) {
    console.error(`[FAIL] ${safePreviewOut.error}`);
    return 1;
  }

  let previewPar;
  let explicitPort = null;
  try {
    previewPar = resolveParallelSegmentOptions(
      { workers: 1, concurrency: flags.concurrency, timeout: flags.timeout ?? '120000' },
      1
    );
    explicitPort = parseOptionalSinglePort(flags);
  } catch (err) {
    console.error(`[FAIL] ${err.message || err}`);
    return 1;
  }
  const autoPreviewConc = flags.concurrency === undefined || (typeof flags.concurrency === 'string' && flags.concurrency.trim().toLowerCase() === 'auto');
  const previewConcurrency = autoPreviewConc && previewPar.ramInfo.totalGB <= 16.5
    ? Math.min(4, previewPar.concurrency)
    : previewPar.concurrency;

  const args = [
    'render',
    entry,
    compId,
    outPath,
    `--frames=${startFrame}-${endFrame}`,
    `--scale=${scale}`,
    `--every-nth-frame=${nthInt}`,
    '--codec=h264',
    '--video-bitrate=4M',
    '--pixel-format=yuv420p',
    '--audio-codec=aac',
    '--audio-bitrate=128k',
    '--hardware-acceleration=if-possible',
    `--concurrency=${previewConcurrency}`,
    `--timeout=${previewPar.timeoutMs}`,
  ];
  if (explicitPort !== null) {
    args.push(`--port=${explicitPort}`);
  }
  const localRemotionCli = resolveRemotionCli(projectDir);
  if (flags.fps !== undefined) {
    const cliPackage = localRemotionCli ? path.join(path.dirname(localRemotionCli), 'package.json') : null;
    if (cliPackage && fs.existsSync(cliPackage)) {
      const { version } = JSON.parse(fs.readFileSync(cliPackage, 'utf8').replace(/^\uFEFF/, ''));
      const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
      if (match && (Number(match[1]) < 4 || (match[1] === '4' && match[2] === '0' && Number(match[3]) < 424))) {
        console.error(`[FAIL] preview --fps requires Remotion CLI 4.0.424 or newer (found ${version}).`);
        return 1;
      }
    }
    args.push(`--fps=${fps}`);
    // Keep timeline seconds stable when the override changes the number of frames.
    if (manifest) args.push(`--duration=${manifest.durationInFrames}`);
  }
  const glBackend = glChk.gl;
  if (glBackend) args.push(`--gl=${glBackend}`);
  const sysBrowser = resolveSystemBrowser(flags);
  if (sysBrowser) {
    args.push(`--browser-executable=${sysBrowser.executable}`, `--chrome-mode=${sysBrowser.chromeMode}`);
  }
  if (manifest && Object.keys(manifest.effectiveProps).length > 0 &&
      (reviewedManifest || flags.props || flags['show-credit'] !== undefined || manifest.hasProjectChoices)) {
    args.push(`--props=${JSON.stringify(manifest.effectiveProps)}`);
  }

  console.log(`[Preview] ${compId} | ${displayStart}s-${displayEnd}s (frames ${startFrame}-${endFrame}/${maxAllowedFrame === Number.MAX_SAFE_INTEGER ? '?' : maxAllowedFrame} @ ${fps}fps, showCredit=${manifest ? manifest.showCredit : 'unknown'}, scale=${scale}, every=${nthInt}) -> ${outPath}`);
  if (flags['dry-run']) {
    console.log(`PREVIEW_DRY_RUN_FPS=${fps}`);
    console.log(`PREVIEW_DRY_RUN_RANGE=${displayStart}-${displayEnd}`);
    console.log(`PREVIEW_DRY_RUN_FRAMES=${startFrame}-${endFrame}`);
    console.log(`PREVIEW_DRY_RUN_ARGS=${args.join(' ')}`);
    return 0;
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmpPreviewPath = path.join(path.dirname(outPath), `.tmp_${path.basename(outPath)}.${process.pid}.mp4`);
  args[3] = tmpPreviewPath;
  const { spawnArgs, cleanup } = prepareSpawnArgsWithTempPropsFile(args);
  const hostTimeoutMs = resolveProcessTimeoutMs(flags, 900_000);
  installProcessCleanupHandlers();
  activeTempFiles.add(tmpPreviewPath);
  return (async () => {
    try {
      try {
        await runRemotionInheritAsync(localRemotionCli, spawnArgs, projectDir, hostTimeoutMs);
      } finally {
        cleanup();
      }
      const tmpStat = fs.statSync(tmpPreviewPath, { throwIfNoEntry: false });
      if (!tmpStat || !tmpStat.isFile() || tmpStat.size <= 0) {
        console.error(`[FAIL] Preview render exited 0 without producing a non-empty output file: ${outPath}`);
        return 1;
      }
      const ffprobe = resolveFfprobeBin(projectDir, flags);
      if (ffprobe) {
        let outProbe;
        try {
          outProbe = probeSegmentMedia(ffprobe, tmpPreviewPath, true);
        } catch (err) {
          console.error(`[FAIL] Preview output ffprobe verification failed: ${err?.message || err}`);
          return 1;
        }
        if (!outProbe.video || !(outProbe.video.width > 0) || !(outProbe.video.height > 0) || outProbe.decodeError || !Number.isFinite(outProbe.frames) || outProbe.frames <= 0) {
          console.error(`[FAIL] Preview output is not a valid decodable video (frames=${outProbe.frames ?? 0}, decodeError=${outProbe.decodeError || 'none'})`);
          return 1;
        }
      } else {
        const probeBuf = Buffer.alloc(16);
        const fd = fs.openSync(tmpPreviewPath, 'r');
        let nRead = 0;
        try {
          nRead = fs.readSync(fd, probeBuf, 0, 16, 0);
        } finally {
          fs.closeSync(fd);
        }
        if (nRead < 12 || probeBuf.toString('ascii', 4, 8) !== 'ftyp') {
          console.error(`[FAIL] Preview output does not appear to be a valid MP4 container (missing ftyp box): ${outPath}`);
          return 1;
        }
      }
      fs.renameSync(tmpPreviewPath, outPath);
      if (!flags.out && fs.statSync(outPath, { throwIfNoEntry: false })?.isFile()) {
        const metaPath = `${outPath}.meta.json`;
        const metaStage = `${metaPath}.${process.pid}.tmp`;
        try {
          const metaPayload = {
            version: 1,
            compId,
            entry,
            entryHash,
            startSec: displayStart,
            endSec: displayEnd,
            startFrame,
            endFrame,
            fps,
            scale,
            everyNthFrame: nthInt,
            propsHash: manifest?.propsHash ?? null,
            assetHash: manifest?.assetHash ?? null,
            sha256: sha256File(outPath),
          };
          fs.writeFileSync(metaStage, JSON.stringify(metaPayload, null, 2) + '\n', 'utf8');
          fs.renameSync(metaStage, metaPath);
        } catch {
          fs.rmSync(metaStage, { force: true });
        }
      }
      console.log('PREVIEW_RENDER_OK=1');
      return 0;
    } finally {
      fs.rmSync(tmpPreviewPath, { force: true });
      activeTempFiles.delete(tmpPreviewPath);
    }
  })();
}

function formatSrtTrackNode(cues, track = 'bilingual') {
  const sorted = [...cues].sort((a, b) => a.startSec - b.startSec);
  const compactField = (v) => String(v || '').replace(/\r\n|\r/g, '\n').replace(/\n[ \t]*\n+/g, '\n').trim();
  const blocks = [];
  for (const c of sorted) {
    const bodyLines = [];
    const mainText = compactField(c.text);
    const secText = compactField(c.secondaryText);
    const speaker = compactField(c.speaker).replace(/\s+/g, ' ');
    const soundCue = compactField(c.soundCue).replace(/\s+/g, ' ');

    if (track === 'primary') {
      if (mainText) bodyLines.push(mainText);
    } else if (track === 'secondary') {
      if (secText) bodyLines.push(secText);
    } else if (track === 'sdh') {
      if (mainText) bodyLines.push(speaker ? `[${speaker}] ${mainText}` : mainText);
      if (soundCue) bodyLines.push(`(${soundCue})`);
    } else {
      if (mainText) bodyLines.push(mainText);
      if (secText) bodyLines.push(secText);
    }

    if (bodyLines.length === 0) continue;
    blocks.push(
      `${blocks.length + 1}\n${formatSrtTimeNode(c.startSec)} --> ${formatSrtTimeNode(Math.max(c.startSec, c.endSec))}\n${bodyLines.join('\n')}\n`
    );
  }
  return blocks.join('\n');
}

function runDeliverables(projectDir, flags) {
  for (const k of ['comp', 'out-dir', 'out']) {
    const chk = validateNonEmptyStringFlag(flags, k);
    if (!chk.ok) {
      console.error(`[FAIL] ${chk.error}`);
      return 1;
    }
  }
  const compId = typeof flags.comp === 'string' ? flags.comp.trim() : 'MainComposition';
  const manifest = resolveRenderManifest(projectDir, compId, flags);
  if (!manifest) {
    console.error(`[FAIL] Cannot export deliverables: missing src/data/timeline.ts in ${projectDir}`);
    return 1;
  }
  const rawOutDir = typeof flags['out-dir'] === 'string'
    ? flags['out-dir'].trim()
    : typeof flags.out === 'string'
      ? flags.out.trim()
      : null;
  const outDir = rawOutDir ? path.resolve(rawOutDir) : path.join(projectDir, 'out', 'deliverables');
  const safeDelivOut = assertSafeProjectOutputPath(projectDir, outDir, 'deliverables --out-dir', {
    flags, outputs: ['subtitles.srt', 'subtitles.primary.srt', 'subtitles.sdh.srt', 'subtitles.secondary.srt',
      'render_manifest.json', 'shot_sheet.json', 'shot_sheet.csv'],
  });
  if (!safeDelivOut.ok) {
    console.error(`[FAIL] ${safeDelivOut.error}`);
    return 1;
  }
  fs.mkdirSync(outDir, { recursive: true });

  const srtPath = path.join(outDir, 'subtitles.srt');
  const primarySrtPath = path.join(outDir, 'subtitles.primary.srt');
  const sdhSrtPath = path.join(outDir, 'subtitles.sdh.srt');
  fs.writeFileSync(srtPath, formatSrtTrackNode(manifest.cues, 'bilingual'), 'utf8');
  fs.writeFileSync(primarySrtPath, formatSrtTrackNode(manifest.cues, 'primary'), 'utf8');
  fs.writeFileSync(sdhSrtPath, formatSrtTrackNode(manifest.cues, 'sdh'), 'utf8');

  const secondarySrt = formatSrtTrackNode(manifest.cues, 'secondary');
  const secondarySrtPath = path.join(outDir, 'subtitles.secondary.srt');
  if (secondarySrt.length > 0) {
    fs.writeFileSync(secondarySrtPath, secondarySrt, 'utf8');
  } else {
    fs.rmSync(secondarySrtPath, { force: true });
  }

  const manifestPath = path.join(outDir, 'render_manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(sanitizeRenderManifest(manifest, { forDelivery: true }), null, 2) + '\n', 'utf8');

  const fps = manifest.fps;
  const totalFrames = manifest.durationInFrames;
  const hasCredit = Boolean(manifest.showCredit && manifest.effectiveCreditDurationSec > 0);
  let cursorFrame = manifest.scenes.length > 0 ? Math.max(0, firstFrameAtOrAfter(manifest.scenes[0].startSec, fps)) : 0;
  const sceneRows = manifest.scenes.map((s, idx) => {
    const startFrame = Math.min(totalFrames, Math.max(cursorFrame, Math.max(0, firstFrameAtOrAfter(s.startSec, fps))));
    const isFinalOverall = idx === manifest.scenes.length - 1 && !hasCredit && Math.abs(s.endSec - manifest.totalDurationSec) < 1e-4;
    const rawEnd = isFinalOverall ? totalFrames : firstFrameAtOrAfter(s.endSec, fps);
    const endFrame = Math.max(startFrame, Math.min(totalFrames, rawEnd));
    cursorFrame = endFrame;
    return {
      id: s.id,
      startSec: s.startSec,
      endSec: s.endSec,
      durationSec: Number((s.endSec - s.startSec).toFixed(3)),
      startFrame,
      endFrame,
      frameCount: Math.max(0, endFrame - startFrame),
      eyebrow: s.eyebrow || '',
      title: s.title || '',
      subtitle: s.subtitle || '',
    };
  });

  const csvRows = [...sceneRows];
  if (hasCredit) {
    const cStart = manifest.contentDurationSec;
    const cEnd = manifest.totalDurationSec;
    const sf = Math.min(totalFrames, Math.max(cursorFrame, Math.max(0, firstFrameAtOrAfter(cStart, fps))));
    const ef = Math.max(
      sf,
      Math.min(
        totalFrames,
        Math.abs(cEnd - manifest.totalDurationSec) < 1e-4 ? totalFrames : firstFrameAtOrAfter(cEnd, fps)
      )
    );
    csvRows.push({
      id: 'credit',
      startSec: cStart,
      endSec: cEnd,
      durationSec: Number((cEnd - cStart).toFixed(3)),
      startFrame: sf,
      endFrame: ef,
      frameCount: Math.max(0, ef - sf),
      eyebrow: 'CREDIT',
      title: '独立署名尾屏',
      subtitle: '',
    });
  }

  const shotJson = {
    version: resolveRuntimePluginVersion(),
    compId: manifest.compId,
    fps,
    width: manifest.width,
    height: manifest.height,
    showCredit: manifest.showCredit,
    contentDurationSec: manifest.contentDurationSec,
    creditDurationSec: manifest.creditDurationSec,
    effectiveCreditDurationSec: manifest.effectiveCreditDurationSec,
    totalDurationSec: manifest.totalDurationSec,
    totalFrames: manifest.durationInFrames,
    propsHash: manifest.propsHash,
    assetHash: manifest.assetHash,
    scenes: sceneRows,
    cues: manifest.cues,
  };
  const jsonPath = path.join(outDir, 'shot_sheet.json');
  fs.writeFileSync(jsonPath, JSON.stringify(shotJson, null, 2) + '\n', 'utf8');

  const csvLines = [
    'id,startSec,endSec,durationSec,startFrame,endFrame,frameCount,eyebrow,title,subtitle',
    ...csvRows.map((r) =>
      [r.id, r.startSec, r.endSec, r.durationSec, r.startFrame, r.endFrame, r.frameCount, r.eyebrow, r.title, r.subtitle]
        .map(csvCell)
        .join(',')
    ),
  ];
  const csvPath = path.join(outDir, 'shot_sheet.csv');
  fs.writeFileSync(csvPath, csvLines.join('\n') + '\n', 'utf8');

  console.log(`[Deliverables] Exported (${manifest.compId}, ${manifest.totalDurationSec}s, ${manifest.durationInFrames} frames, showCredit=${manifest.showCredit}) to ${outDir}:`);
  console.log(`  - ${manifestPath}`);
  console.log(`  - ${srtPath}`);
  console.log(`  - ${primarySrtPath}`);
  if (secondarySrt.length > 0) console.log(`  - ${secondarySrtPath}`);
  console.log(`  - ${sdhSrtPath}`);
  console.log(`  - ${jsonPath}`);
  console.log(`  - ${csvPath}`);
  console.log('DELIVERABLES_EXPORT_OK=1');
  return 0;
}

function parseOnlyScenesFlag(flags) {
  const raw = flags['only-scenes'];
  if (raw === undefined) {
    return { ok: true, scenes: [] };
  }
  if (raw === true || typeof raw !== 'string') {
    return {
      ok: false,
      scenes: [],
      error: '--only-scenes requires a comma-separated scene ID list (e.g. --only-scenes act-1,act-2 or pnpm run render:patch -- act-2).',
    };
  }
  const scenes = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (scenes.length === 0) {
    return {
      ok: false,
      scenes: [],
      error: '--only-scenes requires at least one non-empty scene ID (e.g. --only-scenes act-1,act-2).',
    };
  }
  return { ok: true, scenes };
}

function parseInvalidateTransitionsFlag(flags) {
  if (!Object.prototype.hasOwnProperty.call(flags || {}, 'invalidate-transitions') || flags['invalidate-transitions'] === undefined) {
    return { ok: true, times: [] };
  }
  const raw = flags['invalidate-transitions'];
  if (raw === true || typeof raw !== 'string') {
    return {
      ok: false,
      times: [],
      error: '--invalidate-transitions requires comma-separated non-negative seconds (e.g. --invalidate-transitions 5,10).',
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      times: [],
      error: '--invalidate-transitions cannot be empty (expected comma-separated non-negative seconds, e.g. --invalidate-transitions 5,10).',
    };
  }
  const times = [];
  for (const part of trimmed.split(',')) {
    const tok = part.trim();
    if (!tok) {
      return {
        ok: false,
        times: [],
        error: `Invalid empty timestamp in --invalidate-transitions '${raw}' (expected comma-separated non-negative seconds).`,
      };
    }
    const sec = Number(tok);
    if (!Number.isFinite(sec) || sec < 0) {
      return {
        ok: false,
        times: [],
        error: `Invalid timestamp '${tok}' in --invalidate-transitions (expected finite non-negative seconds).`,
      };
    }
    times.push(sec);
  }
  return { ok: true, times };
}

function buildSegmentPlan(manifest, flags, renderCacheKey) {
  const parsedOnly = parseOnlyScenesFlag(flags);
  if (!parsedOnly.ok) {
    throw new Error(parsedOnly.error);
  }
  const parsedInvTrans = parseInvalidateTransitionsFlag(flags);
  if (!parsedInvTrans.ok) {
    throw new Error(parsedInvTrans.error);
  }
  const fps = manifest.fps;
  const segList = [...manifest.scenes];
  if (manifest.showCredit && manifest.effectiveCreditDurationSec > 0) {
    segList.push({
      id: 'credit',
      startSec: manifest.contentDurationSec,
      endSec: manifest.totalDurationSec,
      title: '独立署名尾屏',
    });
  }
  const forceSet = new Set(parsedOnly.scenes);
  const unmatchedTransitions = [];
  for (const cutSec of parsedInvTrans.times) {
    let matchedAny = false;
    for (const s of segList) {
      if (Math.abs(s.startSec - cutSec) <= 1.0 || Math.abs(s.endSec - cutSec) <= 1.0) {
        forceSet.add(s.id);
        matchedAny = true;
      }
    }
    if (!matchedAny) unmatchedTransitions.push(cutSec);
  }
  if (unmatchedTransitions.length > 0) {
    const validBounds = [...new Set(segList.flatMap((s) => [Number(s.startSec.toFixed(3)), Number(s.endSec.toFixed(3))]))].sort((a, b) => a - b);
    throw new Error(
      `--invalidate-transitions timestamp(s) did not match any scene boundary within +-1.0s: ${unmatchedTransitions.join(', ')}s (valid boundaries: ${validBounds.join(', ')}s)`
    );
  }

  const out = [];
  let cursorFrame = 0;
  for (let i = 0; i < segList.length; i++) {
    const s = segList[i];
    const startFrame = cursorFrame;
    const endExclusive = i === segList.length - 1
      ? manifest.durationInFrames
      : Math.min(manifest.durationInFrames, firstFrameAtOrAfter(s.endSec, fps));
    if (endExclusive <= startFrame) continue;
    const endFrame = endExclusive - 1;
    cursorFrame = endExclusive;
    const sigPayload = {
      compId: manifest.compId,
      width: manifest.width,
      height: manifest.height,
      fps,
      startFrame,
      endFrame,
      scene: s,
      propsHash: manifest.propsHash,
      assetHash: manifest.assetHash,
      renderCacheKey,
    };
    const signature = crypto.createHash('sha256').update(JSON.stringify(sigPayload)).digest('hex').slice(0, 16);
    out.push({
      id: s.id,
      fileName: `seg_${String(i + 1).padStart(2, '0')}_${s.id.replace(/[^A-Za-z0-9_-]+/g, '_')}.mp4`,
      startFrame,
      endFrame,
      frameCount: endFrame - startFrame + 1,
      signature,
      forceRebuild: Boolean(flags['force-rebuild']) || forceSet.has(s.id),
    });
  }
  return out;
}

function toSafeReportPath(absTarget, projectDir) {
  const rel = path.relative(path.resolve(projectDir), path.resolve(absTarget));
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.replace(/\\/g, '/');
  }
  return path.basename(absTarget);
}

function isOomOrConnResetError(err) {
  const msg = String(err && err.message ? err.message : err || '');
  return /got no response|ECONNRESET|ECONNREFUSED|Target closed|Session closed|out of memory|Out of Memory|Protocol error|Navigation timeout|socket hang up|WebGL2?|context lost|GL_|ANGLE|GPU process|Frame Glitch Audit|commitPassiveMountOnFiber|timed out after/i.test(msg);
}

function isRenderPortConflict(err) {
  return /\bEADDRINUSE\b|address already in use|specified port \d+ to be used for the HTTP server, but it is not available/i
    .test(String(err?.message ?? err));
}

function isDeterministicCancelRenderError(err) {
  const msg = String(err && err.message ? err.message : err || '');
  if (!/\bcancelRender\b/i.test(msg)) return false;
  return !/context restore|WebGL2? context lost|timed out after/i.test(msg);
}

function assertSegmentPreCacheClean(seg, stagedSegment, ffmpeg, fps, flags = {}, options = {}) {
  if (!ffmpeg || flags['skip-flash-scan'] || flags['allow-flash-frames']) {
    return null;
  }
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const colorRange = options?.colorRange ?? 'tv';
  const segGlitch = runGate4FrameGlitchAudit(stagedSegment, ffmpeg, safeFps, null, { colorRange });
  if (segGlitch.decodeError) {
    throw new Error(`Frame Glitch Audit decode error on segment ${seg.id}: ${segGlitch.reason || 'decode failure'}`);
  }
  if (!segGlitch.pass) {
    if (segGlitch.unverified) {
      throw new Error(`Frame Glitch Audit failed on segment ${seg.id} (${segGlitch.reason || 'scan error'})`);
    }
    const firstHit = segGlitch.whiteFlashes[0] || segGlitch.blackDrops[0];
    const hitKind = segGlitch.whiteFlashes.length > 0 ? 'white-flash' : 'black-drop';
    const globalFrame = Number.isFinite(Number(seg.startFrame)) && firstHit
      ? seg.startFrame + firstHit.frame
      : (firstHit ? firstHit.frame : 0);
    throw new Error(
      `Frame Glitch Audit failed on segment ${seg.id}: WebGL2 GPU ${hitKind} detected before cache (segFrame=${firstHit ? firstHit.frame : 0}, global f${globalFrame}, YAVG=${firstHit ? firstHit.yavg : 'N/A'})`
    );
  }
  if (Number.isFinite(Number(seg.frameCount)) && Number(seg.frameCount) > 0 && segGlitch.scannedFrames !== Number(seg.frameCount)) {
    throw new Error(
      `Frame Glitch Audit scanned frame count mismatch on segment ${seg.id}: scanned ${segGlitch.scannedFrames}, expected ${seg.frameCount}`
    );
  }
  return segGlitch;
}

function checkPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    try {
      srv.listen(port, host);
    } catch {
      resolve(false);
    }
  });
}

async function allocateFreePorts(startPort, count, exclude = new Set()) {
  const ports = [];
  const ipv6=Object.values(os.networkInterfaces()).flat().some((item)=>item?.internal && item.address==='::1');
  let cand = Math.max(1024, Math.min(65000, Math.round(startPort)));
  let guard = 0;
  while (ports.length < count && guard < 200 && cand <= 65400) {
    guard++;
    if (!exclude.has(cand) && await checkPortFree(cand) && (!ipv6 || await checkPortFree(cand,'::1'))) {
      ports.push(cand);
      exclude.add(cand);
    }
    cand++;
  }
  if (ports.length<count) throw new Error('No available render ports. 请调整 --base-port 后重试。');
  return ports;
}

function resolveParallelSegmentOptions(flags, pendingCount, memStats = null) {
  const cpuCount = Math.max(1, Number(memStats?.cpuCount) || (os.cpus() || []).length);
  const freeBytes = Number.isFinite(Number(memStats?.freeBytes)) ? Number(memStats.freeBytes) : os.freemem();
  const totalBytes = Number.isFinite(Number(memStats?.totalBytes)) ? Number(memStats.totalBytes) : os.totalmem();
  const freeGB = freeBytes / (1024 ** 3);
  const totalGB = totalBytes / (1024 ** 3);
  // 实测多点云/WebGL2 页面单标签内存峰值约 0.72 GB，并预留 1.2 GB 系统缓冲；<=16 GB 主机默认封顶 8 总页防页池 OOM
  let maxSafePages = Math.max(2, Math.min(16, Math.floor(Math.max(1.44, freeGB - 1.2) / 0.72)));
  if (totalGB <= 16.5) {
    maxSafePages = Math.min(maxSafePages, 8);
  }

  const rawWorkers = flags.workers;
  if (rawWorkers === true || (typeof rawWorkers === 'string' && rawWorkers.trim() === '')) {
    throw new Error(`Invalid --workers '${rawWorkers}' (expected 'auto' or integer 1..6)`);
  }
  let workers = 1;
  let ramNote = null;
  const autoWorkers = rawWorkers === undefined || String(rawWorkers).trim().toLowerCase() === 'auto';
  if (pendingCount <= 1) {
    workers = 1;
  } else if (autoWorkers) {
    if (freeGB < 4.8 || maxSafePages < 4) {
      workers = 1;
      ramNote = `当前空闲内存仅约 ${freeGB.toFixed(1)} GB（< 4.8 GB 安全线），自动收缩为单路渲染以防高并发 WebGL2 GPU 进程崩溃（白闪/瞬黑）或页池 OOM`;
    } else {
      // 默认在 8+ 线程主机启用 2 个独立 Chrome GPU 进程（兼顾 6–8GB 独显与 16GB 内存安全上限）；高显存/高内存主机可显式传 --workers=3/4
      workers = cpuCount >= 8 ? Math.min(2, pendingCount) : 1;
    }
  } else {
    const parsed = parseStrictFiniteFlag(rawWorkers);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 6) {
      throw new Error(`Invalid --workers '${rawWorkers}' (expected 'auto' or integer 1..6)`);
    }
    workers = Math.min(parsed, pendingCount);
  }

  if (flags.concurrency === true || (typeof flags.concurrency === 'string' && flags.concurrency.trim() === '')) {
    throw new Error(`Invalid --concurrency '${flags.concurrency}' (expected 'auto' or integer 1..16)`);
  }
  const autoConc = flags.concurrency === undefined || String(flags.concurrency).trim().toLowerCase() === 'auto';
  let concurrency = workers > 1
    ? Math.max(2, Math.min(4, Math.floor(maxSafePages / workers)))
    : Math.max(2, Math.min(8, maxSafePages));
  if (freeGB < 4.8 && autoConc && workers === 1) {
    concurrency = Math.min(concurrency, 2);
  }
  if (!autoConc) {
    const parsedC = parseStrictFiniteFlag(flags.concurrency);
    if (!Number.isInteger(parsedC) || parsedC < 1 || parsedC > 16) {
      throw new Error(`Invalid --concurrency '${flags.concurrency}' (expected 'auto' or integer 1..16)`);
    }
    concurrency = parsedC;
  } else if (workers > 1 && concurrency < 4) {
    ramNote = ramNote || `当前空闲内存约 ${freeGB.toFixed(1)} GB（总 ${totalGB.toFixed(1)} GB），自动将每路并发封顶为 ${concurrency}（共 ${workers * concurrency} 页）以防内存断连`;
  }

  const totalPages = workers * concurrency;
  const ramWarning = totalPages > maxSafePages
    ? `当前请求总并发 ${workers}×${concurrency}=${totalPages} 页，超过本机空闲内存估算安全上限 ${maxSafePages} 页（空闲 ${freeGB.toFixed(1)} / 总 ${totalGB.toFixed(1)} GB）；过高并发可能触发 Chromium ANGLE GPU 进程重启导致单帧白闪或断连重试`
    : null;

  let basePort = 3110;
  if (flags['base-port'] !== undefined) {
    const parsedP = parseStrictFiniteFlag(flags['base-port']);
    if (!Number.isInteger(parsedP) || parsedP < 1024 || parsedP > 65000) {
      throw new Error(`Invalid --base-port '${flags['base-port']}' (expected integer 1024..65000)`);
    }
    basePort = parsedP;
  }

  let staggerMs = 2500;
  if (flags['stagger-ms'] !== undefined) {
    const parsedS = parseStrictFiniteFlag(flags['stagger-ms']);
    if (!Number.isFinite(parsedS) || parsedS < 0 || parsedS > 30000) {
      throw new Error(`Invalid --stagger-ms '${flags['stagger-ms']}' (expected 0..30000)`);
    }
    staggerMs = Math.round(parsedS);
  }

  let timeoutMs = 180000;
  if (flags.timeout !== undefined) {
    const parsedT = parseStrictFiniteFlag(flags.timeout);
    if (!Number.isFinite(parsedT) || parsedT < 10000) {
      throw new Error(`Invalid --timeout '${flags.timeout}' (expected >= 10000 ms)`);
    }
    timeoutMs = Math.round(parsedT);
  }

  let retries = 1;
  if (flags.retries !== undefined) {
    const parsedR = parseStrictFiniteFlag(flags.retries);
    if (!Number.isInteger(parsedR) || parsedR < 0 || parsedR > 3) {
      throw new Error(`Invalid --retries '${flags.retries}' (expected integer 0..3)`);
    }
    retries = parsedR;
  }

  return {
    workers,
    concurrency,
    basePort,
    staggerMs,
    timeoutMs,
    retries,
    ramInfo: {
      freeGB: Number(freeGB.toFixed(2)),
      totalGB: Number(totalGB.toFixed(2)),
      maxSafePages,
      ramNote,
      ramWarning,
    },
  };
}

function buildSegmentRenderArgs(seg, opts) {
  const range = seg.preciseRange ?? seg;
  const args = [
    'render',
    opts.serveSource,
    opts.compId,
    seg.segFile,
    `--frames=${range.startFrame}-${range.endFrame}`,
    '--codec=h264',
    `--video-bitrate=${opts.bitrate}`,
    '--pixel-format=yuv420p',
    '--hardware-acceleration=if-possible',
    `--concurrency=${opts.concurrency}`,
    `--timeout=${opts.timeoutMs}`,
  ];
  if (opts.port) {
    args.push(`--port=${opts.port}`);
  }
  appendRemotionAudioFlags(args, { muted: opts.mutedSegments, audioBitrate: opts.audioBitrate });
  if (opts.fps !== undefined) {
    args.push(`--fps=${opts.fps}`);
    if (opts.durationInFrames !== undefined) {
      args.push(`--duration=${opts.durationInFrames}`);
    }
  }
  if (opts.propsJson) {
    args.push(`--props=${opts.propsJson}`);
  }
  if (opts.glBackend) {
    args.push(`--gl=${opts.glBackend}`);
  }
  if (opts.segBrowser) {
    args.push(`--browser-executable=${opts.segBrowser.executable}`, `--chrome-mode=${opts.segBrowser.chromeMode}`);
  }
  return args;
}

function parseRemotionProgressLine(rawLine) {
  const clean = String(rawLine || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
  const m = clean.match(/\bRendered\s+(\d+)\s*\/\s*(\d+)\b/);
  if (!m) return null;
  const current = Number(m[1]);
  const total = Number(m[2]);
  if (!Number.isFinite(current) || !Number.isFinite(total) || total <= 0) return null;
  return { current: Math.min(total, Math.max(0, current)), total };
}

function formatDurationZh(secVal) {
  const s = Math.max(0, Math.round(Number(secVal) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h} 小时 ${String(m).padStart(2, '0')} 分`;
  if (m > 0) return `${m} 分 ${String(r).padStart(2, '0')} 秒`;
  return `${r} 秒`;
}

function createRemotionLogCollector(onProgress = null) {
  const headErrorLines = [];
  const headErrorSet = new Set();
  const tailLines = [];
  const errHeadlineRe = /Error:|ERR_|CancelRender|WebGL|context lost|FAIL|Exception|Timed out|Cannot |TypeError|ReferenceError|Frame Glitch|GPU process/i;
  const feed = (buf) => {
    const text = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '');
    for (const line of text.split(/[\r\n]+/)) {
      const trimmed = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
      if (!trimmed) continue;
      if (typeof onProgress === 'function') {
        const prog = parseRemotionProgressLine(trimmed);
        if (prog) onProgress(prog.current, prog.total);
      }
      if (!/^Rendered\s+\d+\/\d+/.test(trimmed) && !/^Encoded\s+\d+\/\d+/.test(trimmed)) {
        if (errHeadlineRe.test(trimmed) && !headErrorSet.has(trimmed) && headErrorLines.length < 8) {
          headErrorSet.add(trimmed);
          headErrorLines.push(trimmed);
        }
        tailLines.push(trimmed);
        if (tailLines.length > 24) tailLines.shift();
      }
    }
  };
  const formatExitError = (code) => {
    if (headErrorLines.length > 0) {
      return `Remotion exited with code ${code}:\n[Error Summary]\n${headErrorLines.join('\n')}\n[Tail]\n${tailLines.join('\n')}`;
    }
    return `Remotion exited with code ${code}:\n${tailLines.join('\n')}`;
  };
  return { feed, formatExitError, headErrorLines, tailLines };
}

const activeChildProcesses = new Set();
const activeTempFiles = new Set();
let cleanupHandlersInstalled = false;

function killChildProcessTree(child) {
  if (!child || !child.pid || child.killed) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    // ignore cleanup kill errors
  }
}

function installProcessCleanupHandlers() {
  if (cleanupHandlersInstalled) return;
  cleanupHandlersInstalled = true;
  const handleSignal = (sig) => {
    for (const ch of Array.from(activeChildProcesses)) {
      killChildProcessTree(ch);
    }
    activeChildProcesses.clear();
    for (const tmpFile of Array.from(activeTempFiles)) {
      try {
        fs.rmSync(tmpFile, { force: true });
      } catch {
        // ignore cleanup errors
      }
    }
    activeTempFiles.clear();
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
}

function resolveProcessTimeoutMs(flags, defaultMs) {
  const raw = flags?.['process-timeout'];
  if (raw === undefined || raw === true || raw === false || String(raw).trim() === '') {
    return defaultMs;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 5000) {
    throw new Error(`Invalid --process-timeout '${raw}' (expected >= 5000 ms)`);
  }
  return Math.round(parsed);
}

function runRemotionInheritAsync(localRemotionCli, args, projectDir, hostTimeoutMs = 2_700_000, monitor = null) {
  installProcessCleanupHandlers();
  return new Promise((resolve, reject) => {
    const stdio = monitor ? ['inherit', 'pipe', 'pipe'] : 'inherit';
    const collector = monitor && createRemotionLogCollector();
    let child;
    if (localRemotionCli) {
      child = spawn(process.execPath, [localRemotionCli, ...args], {
        cwd: projectDir,
        env: process.env,
        stdio,
      });
    } else {
      const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      child = spawn(npxBin, ['remotion', ...args], {
        cwd: projectDir,
        env: process.env,
        shell: process.platform === 'win32',
        stdio,
      });
    }
    if (collector) {
      for (const stream of ['stdout', 'stderr']) {
        child[stream].on('data', collector.feed);
        child[stream].pipe(process[stream], { end: false });
      }
    }
    activeChildProcesses.add(child);
    let settled = false;
    let timer = null;
    if (Number.isFinite(hostTimeoutMs) && hostTimeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        activeChildProcesses.delete(child);
        killChildProcessTree(child);
        reject(new Error(`Remotion subprocess timed out after ${hostTimeoutMs}ms`));
      }, hostTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    }
    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      activeChildProcesses.delete(child);
      if (err) reject(err);
      else resolve();
    };
    child.on('error', (err) => finish(err));
    child.on('close', (code, signal) => {
      if (code === 0) finish(null);
      else if (collector && !signal) finish(new Error(collector.formatExitError(code)));
      else finish(new Error(`Remotion exited with ${signal ? `signal ${signal}` : `code ${code}`}`));
    });
  });
}

function spawnRemotionAsync(localRemotionCli, args, projectDir, envOverrides = {}, onProgress = null, hostTimeoutMs = 900_000) {
  installProcessCleanupHandlers();
  const tmpPropsDir = envOverrides?.TEMP || envOverrides?.TMP || os.tmpdir();
  const { spawnArgs, cleanup } = prepareSpawnArgsWithTempPropsFile(args, tmpPropsDir);
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...envOverrides };
    let child;
    try {
      if (localRemotionCli) {
        child = spawn(process.execPath, [localRemotionCli, ...spawnArgs], {
          cwd: projectDir,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } else {
        const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
        child = spawn(npxBin, ['remotion', ...spawnArgs], {
          cwd: projectDir,
          env,
          shell: process.platform === 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      }
    } catch (spawnErr) {
      cleanup();
      reject(spawnErr);
      return;
    }
    activeChildProcesses.add(child);
    const logCollector = createRemotionLogCollector(onProgress);
    child.stdout.on('data', logCollector.feed);
    child.stderr.on('data', logCollector.feed);
    let settled = false;
    let timer = null;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      activeChildProcesses.delete(child);
      cleanup();
      if (err) reject(err);
      else resolve();
    };
    if (Number.isFinite(hostTimeoutMs) && hostTimeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        killChildProcessTree(child);
        finish(new Error(`Remotion subprocess timed out after ${hostTimeoutMs}ms`));
      }, hostTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    }
    child.on('error', (err) => finish(err));
    child.on('close', (code, signal) => {
      if (code === 0) finish(null);
      else if (signal) finish(new Error(`Remotion terminated by signal ${signal}`));
      else finish(new Error(logCollector.formatExitError(code)));
    });
  });
}

function parseFrameRateRational(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return NaN;
  const parts = raw.trim().split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    return den > 0 ? num / den : NaN;
  }
  return Number(raw);
}

function probeSegmentMedia(ffprobe, file, countFrames = false) {
  const args = [
    '-v', 'error',
    '-show_entries', 'stream=index,codec_type,codec_name,profile,pix_fmt,color_range,width,height,r_frame_rate,time_base,nb_frames,nb_read_frames,duration,start_time,start_pts,sample_rate:stream_disposition=default,attached_pic:stream_tags=encoder,rotate:stream_side_data=side_data_type,rotation:format=duration',
    '-of', 'json',
  ];
  if (countFrames) args.push('-count_frames');
  const res = spawnSync(ffprobe, [...args, file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (res.error || res.status !== 0) {
    const errMsg = res.error ? res.error.message : (String(res.stderr || '').trim() || `ffprobe exit ${res.status}`);
    throw new Error(errMsg);
  }
  const parsed = JSON.parse(res.stdout || '{}');
  const streams = parsed.streams || [];
  const formatDuration = Number(parsed.format?.duration);
  const video = selectPrimaryVideoStream(streams);
  const audioStreams = streams.filter((s) => s.codec_type === 'audio');
  const { audio, audioMap } = selectDefaultAudioStream(streams);
  const containerFrames = video?.nb_frames !== undefined && video?.nb_frames !== null ? Number(video.nb_frames) : NaN;
  const readFrames = video?.nb_read_frames !== undefined && video?.nb_read_frames !== null ? Number(video.nb_read_frames) : NaN;
  const frames = countFrames
    ? (video ? (Number.isFinite(readFrames) ? readFrames : 0) : NaN)
    : containerFrames;
  const decodedFrames = countFrames ? frames : null;
  const decodeError = String(res.stderr || '').trim() || null;
  const disp = video ? resolveDisplayDimensions(video) : null;
  const resolveStartSec = (st) => {
    if (!st || typeof st !== 'object') return 0;
    const t = Number(st.start_time);
    if (Number.isFinite(t)) return t;
    const pts = Number(st.start_pts);
    const tb = parseFrameRateRational(st.time_base);
    if (Number.isFinite(pts) && Number.isFinite(tb) && tb > 0) return pts * tb;
    return 0;
  };
  const videoMeta = video ? {
    index: Number.isInteger(video.index) && video.index >= 0 ? video.index : null,
    codecName: video.codec_name || null,
    profile: video.profile || null,
    pixFmt: video.pix_fmt || null,
    width: disp.width,
    height: disp.height,
    codedWidth: disp.codedWidth,
    codedHeight: disp.codedHeight,
    rotationDeg: disp.rotationDeg,
    fps: parseFrameRateRational(video.r_frame_rate),
    duration: Number(video.duration),
    startTime: resolveStartSec(video),
    timeBase: video.time_base || null,
    encoder: video.tags?.encoder || null,
  } : null;
  return { frames, containerFrames, decodedFrames, decodeError, formatDuration, audio, audioStreams, audioMap, video: videoMeta };
}

function validateMediaAudioStreamsTiming(
  ffprobe,
  absFile,
  probe,
  { expectedVideoDurSec, fps, allowShortAudio = false, allowAudioOffset = false, label = 'Media' }
) {
  const streamsToCheck = Array.isArray(probe?.audioStreams) && probe.audioStreams.length > 0
    ? probe.audioStreams
    : (probe?.audio ? [probe.audio] : []);
  if (streamsToCheck.length === 0) return { ok: true, error: null };
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const durTol = Math.max(0.15, 3 / safeFps);
  const shortTol = Math.max(0.08, 2 / safeFps);
  const startTol = Math.max(0.08, 2 / safeFps);
  const gapTol = 0.08;
  const vStart = Number.isFinite(probe?.video?.startTime) ? probe.video.startTime : 0;
  for (let aIdx = 0; aIdx < streamsToCheck.length; aIdx++) {
    const st = streamsToCheck[aIdx];
    const trackTag = streamsToCheck.length > 1 ? ` #${st?.index ?? aIdx}` : '';
    const aStart = Number(st?.start_time);
    if (!allowAudioOffset && Number.isFinite(aStart) && Math.abs(aStart - vStart) > startTol) {
      return {
        ok: false,
        error: `${label} audio stream${trackTag} start_time (${aStart.toFixed(3)}s) does not match video start (${vStart.toFixed(3)}s)`,
      };
    }
    const headerAudioDur = Number(st?.duration);
    if (Number.isFinite(headerAudioDur) && headerAudioDur > 0) {
      if (headerAudioDur - expectedVideoDurSec > durTol) {
        return {
          ok: false,
          error: `${label} audio stream${trackTag} longer than video (${headerAudioDur.toFixed(3)}s > ${expectedVideoDurSec.toFixed(3)}s)`,
        };
      }
      if (!allowShortAudio && expectedVideoDurSec - headerAudioDur > shortTol) {
        return {
          ok: false,
          error: `${label} audio stream${trackTag} shorter than video (${headerAudioDur.toFixed(3)}s < ${expectedVideoDurSec.toFixed(3)}s)`,
        };
      }
    }
    const timing = probeAudioStreamDecodedTiming(ffprobe, absFile, st, aIdx);
    if (!timing.ok) {
      return { ok: false, error: `${label} audio stream${trackTag} timing verification failed: ${timing.error}` };
    }
    if (!allowAudioOffset && timing.firstPtsSec !== null && Math.abs(timing.firstPtsSec - vStart) > startTol) {
      return {
        ok: false,
        error: `${label} audio stream${trackTag} first decoded packet (${timing.firstPtsSec.toFixed(3)}s) does not match video start (${vStart.toFixed(3)}s)`,
      };
    }
    if (timing.maxGapSec > gapTol) {
      return {
        ok: false,
        error: `${label} audio stream${trackTag} has middle gap ${timing.maxGapSec.toFixed(3)}s > ${gapTol.toFixed(3)}s`,
      };
    }
    if (timing.decodedDurSec - expectedVideoDurSec > durTol) {
      return {
        ok: false,
        error: `${label} audio stream${trackTag} decoded duration (${timing.decodedDurSec.toFixed(3)}s) longer than video (${expectedVideoDurSec.toFixed(3)}s)`,
      };
    }
    if (!allowShortAudio && expectedVideoDurSec - timing.decodedDurSec > shortTol) {
      return {
        ok: false,
        error: `${label} audio stream${trackTag} decoded duration (${timing.decodedDurSec.toFixed(3)}s) shorter than video (${expectedVideoDurSec.toFixed(3)}s)`,
      };
    }
    if (!allowShortAudio && !allowAudioOffset && timing.lastEndSec !== null) {
      const expectedEnd = vStart + expectedVideoDurSec;
      if (Math.abs(timing.lastEndSec - expectedEnd) > durTol) {
        return {
          ok: false,
          error: `${label} audio stream${trackTag} decoded end (${timing.lastEndSec.toFixed(3)}s) does not match video end (${expectedEnd.toFixed(3)}s)`,
        };
      }
    }
  }
  return { ok: true, error: null };
}

function resolveDefaultSegDir(projectDir, compId, flags = {}, { preferLegacyIfPresent = false } = {}) {
  if (typeof flags['seg-dir'] === 'string' && flags['seg-dir'].trim().length > 0) {
    return path.resolve(flags['seg-dir'].trim());
  }
  const primary = path.join(projectDir, 'out', `.segments_${compId}`);
  if (preferLegacyIfPresent && !fs.existsSync(primary)) {
    const legacy = path.join(projectDir, 'scratch', `segments_${compId}`);
    if (fs.existsSync(legacy)) return legacy;
  }
  return primary;
}

function isStructurallyCompatibleSegment(seg, previous, prevManifest, manifest, mutedSegments) {
  if (!previous || typeof previous !== 'object') return false;
  if (previous.startFrame !== seg.startFrame || previous.endFrame !== seg.endFrame) return false;
  const prevFrames = previous.frameCount ?? (previous.endFrame - previous.startFrame + 1);
  if (prevFrames !== seg.frameCount) return false;
  const prevComp = previous.compId ?? prevManifest?.compId;
  if (prevComp && prevComp !== manifest.compId) return false;
  const prevW = previous.width ?? prevManifest?.width;
  const prevH = previous.height ?? prevManifest?.height;
  const prevFps = previous.fps ?? prevManifest?.fps;
  if (prevManifest?.entry && manifest?.entry && prevManifest.entry !== manifest.entry) return false;
  if (prevW && prevW !== manifest.width) return false;
  if (prevH && prevH !== manifest.height) return false;
  if (prevFps && Math.abs(prevFps - manifest.fps) > 1e-4) return false;
  // 若目标成片需保留分片内嵌音轨（未传 --audio/--muted），则不能复用无音轨分片
  if (!mutedSegments && previous.mutedSegments === true) return false;
  return true;
}

function isVerifiedCompletedSegment(prevState, previous) {
  if (!isPlainJsonObject(prevState) || !isPlainJsonObject(previous)) return false;
  if (prevState.status !== 'completed') return false;
  if (typeof prevState.renderRunId !== 'string' || prevState.renderRunId.trim().length === 0) return false;
  if (Array.isArray(prevState.pendingSegments) && prevState.pendingSegments.length > 0) return false;
  if (previous.status !== 'ready') return false;
  return typeof previous.renderRunId === 'string' && previous.renderRunId === prevState.renderRunId;
}

function isVerifiedResumableSegment(prevState, previous) {
  if (!isPlainJsonObject(prevState) || !isPlainJsonObject(previous)) return false;
  if (prevState.status !== 'completed' && prevState.status !== 'in_progress') return false;
  if (typeof prevState.renderRunId !== 'string' || prevState.renderRunId.trim().length === 0) return false;
  if (previous.status !== 'ready') return false;
  return typeof previous.renderRunId === 'string' && previous.renderRunId === prevState.renderRunId;
}

function evaluateSegmentReuseDecision({
  seg,
  segFile,
  previous,
  prevState = null,
  prevManifest,
  manifest,
  mutedSegments,
  surgicalMode,
  hasPatchFrom,
  patchFromSha256 = null,
}) {
  if (seg.forceRebuild) return 'RENDER';
  if (previous?.status === 'pending') {
    return surgicalMode && hasPatchFrom ? 'EXTRACT_PATCH' : 'RENDER';
  }
  const hasFile = Boolean(fs.statSync(segFile, { throwIfNoEntry: false })?.isFile());
  const hasValidSha = Boolean(hasFile && previous?.sha256 && sha256File(segFile) === previous.sha256);
  const effectivePrevManifest = prevManifest ?? (isPlainJsonObject(prevState) ? prevState.manifest : null);
  const completedPriorSeg = isVerifiedCompletedSegment(prevState, previous);
  const resumablePriorSeg = isVerifiedResumableSegment(prevState, previous);
  if (surgicalMode && hasPatchFrom) {
    if (
      completedPriorSeg &&
      previous?.source === 'patched-from-mp4' &&
      hasValidSha &&
      patchFromSha256 &&
      previous?.patchFromSha256 === patchFromSha256 &&
      isStructurallyCompatibleSegment(seg, previous, effectivePrevManifest, manifest, mutedSegments)
    ) {
      return 'REUSED_PATCH';
    }
    return 'EXTRACT_PATCH';
  }
  // 来自 --patch-from 外部成片的切片仅允许在局部手术模式下复用，全量模式下必须从当前工程重新渲染
  if (previous?.source === 'patched-from-mp4') {
    if (!surgicalMode) return 'RENDER';
    if (
      completedPriorSeg &&
      hasValidSha &&
      isStructurallyCompatibleSegment(seg, previous, effectivePrevManifest, manifest, mutedSegments)
    ) {
      return 'REUSED_PATCH';
    }
    return 'RENDER';
  }
  if (resumablePriorSeg && hasValidSha && previous?.signature === seg.signature) {
    return 'REUSED';
  }
  if (
    surgicalMode &&
    completedPriorSeg &&
    hasValidSha &&
    isStructurallyCompatibleSegment(seg, previous, effectivePrevManifest, manifest, mutedSegments)
  ) {
    return 'REUSED_PATCH';
  }
  return 'RENDER';
}

function canStreamCopySegments(segmentProbes, segmentSources = [], targetFps = null) {
  if (!Array.isArray(segmentProbes) || segmentProbes.length === 0) return false;
  const distinctSources = new Set(segmentSources.filter(Boolean));
  // 混拼不同编码来源（如硬件 NVENC 渲染段 + ffmpeg libx264 切片段）可能存在 H.264 SPS/PPS 不兼容，自动安全转码归一化
  if (distinctSources.size > 1) return false;
  const first = segmentProbes[0]?.video;
  if (!first || !first.codecName || !first.pixFmt || !first.width || !first.height) return false;
  if (Math.abs(first.rotationDeg ?? 0) > 1e-3) return false;
  const hasTargetFps = Number.isFinite(targetFps) && targetFps > 0;
  if (hasTargetFps && (!Number.isFinite(first.fps) || Math.abs(first.fps - targetFps) > 0.01)) return false;
  for (let i = 1; i < segmentProbes.length; i++) {
    const cur = segmentProbes[i]?.video;
    if (!cur) return false;
    if (
      cur.codecName !== first.codecName ||
      cur.profile !== first.profile ||
      cur.pixFmt !== first.pixFmt ||
      cur.width !== first.width ||
      cur.height !== first.height ||
      (cur.codedWidth ?? cur.width) !== (first.codedWidth ?? first.width) ||
      (cur.codedHeight ?? cur.height) !== (first.codedHeight ?? first.height) ||
      Math.abs((cur.rotationDeg ?? 0) - (first.rotationDeg ?? 0)) > 1e-3 ||
      cur.timeBase !== first.timeBase
    ) {
      return false;
    }
    if (hasTargetFps && (!Number.isFinite(cur.fps) || Math.abs(cur.fps - targetFps) > 0.01)) {
      return false;
    }
    if (Number.isFinite(first.fps) && Number.isFinite(cur.fps) && Math.abs(cur.fps - first.fps) > 0.01) {
      return false;
    }
  }
  return true;
}

function extractPatchSegmentsFromMp4({
  patchFromPath,
  extractSegs,
  manifest,
  ffmpeg,
  ffprobe,
  bitrate,
  audioBitrate,
  mutedSegments,
}) {
  if (extractSegs.length === 0) return new Map();
  const srcProbe = probeSegmentMedia(ffprobe, patchFromPath, true);
  if (!srcProbe.video) {
    throw new Error(`--patch-from source has no video stream: ${patchFromPath}`);
  }
  if (srcProbe.decodeError) {
    throw new Error(`--patch-from source decode error: ${srcProbe.decodeError.split(/\r?\n/)[0]}`);
  }
  if (Number.isFinite(srcProbe.containerFrames) && srcProbe.containerFrames > 0 && srcProbe.frames !== srcProbe.containerFrames) {
    throw new Error(
      `--patch-from source truncated/corrupted: decoded ${srcProbe.frames} frames != container ${srcProbe.containerFrames}`
    );
  }
  const maxRequiredFrame = extractSegs.reduce((acc, s) => Math.max(acc, s.endFrame + 1), 0);
  if (srcProbe.video.width !== manifest.width || srcProbe.video.height !== manifest.height) {
    throw new Error(
      `--patch-from resolution mismatch: source is ${srcProbe.video.width}x${srcProbe.video.height}, project requires ${manifest.width}x${manifest.height}`
    );
  }
  if (!Number.isFinite(srcProbe.video.fps) || Math.abs(srcProbe.video.fps - manifest.fps) > 0.01) {
    throw new Error(
      `--patch-from fps mismatch: source is ${srcProbe.video.fps}, project requires ${manifest.fps}`
    );
  }
  if (!Number.isFinite(srcProbe.frames) || srcProbe.frames < maxRequiredFrame) {
    throw new Error(
      `--patch-from frame count too short: source has ${srcProbe.frames} frames, need at least ${maxRequiredFrame}`
    );
  }
  const srcVideoIdx = Number.isInteger(srcProbe.video.index) && srcProbe.video.index >= 0 ? srcProbe.video.index : null;
  const vfrCheck = detectVideoVfrDrift(ffprobe, patchFromPath, manifest.fps, srcProbe.frames, srcVideoIdx);
  if (vfrCheck.isVfr) {
    throw new Error(
      `--patch-from source has variable frame rate (VFR) at frame #${vfrCheck.maxDriftIdx} (PTS drift ${vfrCheck.maxDriftSec.toFixed(3)}s > ${vfrCheck.tolSec.toFixed(3)}s); transcode to CFR before surgical patching`
    );
  }

  const samplesAt = (frame) => Math.round(frame * 48000 / manifest.fps);
  const { frameNum, frameDen } = resolveRationalFrameRateNode(manifest.fps);
  const keepAudio = !mutedSegments && Boolean(srcProbe.audio);
  if (keepAudio) {
    const srcVideoDurSec = srcProbe.frames / manifest.fps;
    const patchAudioTiming = validateMediaAudioStreamsTiming(ffprobe, patchFromPath, srcProbe, {
      expectedVideoDurSec: srcVideoDurSec,
      fps: manifest.fps,
      allowShortAudio: false,
      allowAudioOffset: false,
      label: '--patch-from source',
    });
    if (!patchAudioTiming.ok) {
      throw new Error(patchAudioTiming.error);
    }
  }
  const patchVideoMap = srcVideoIdx !== null ? `0:${srcVideoIdx}` : '0:v:0';
  const patchAudioMap = srcProbe.audioMap || '0:a:0';
  const stagePairs = extractSegs.map((seg) => ({
    seg,
    stagedFile: path.join(path.dirname(seg.segFile), `.patch_${process.pid}_${seg.fileName}`),
  }));

  try {
    const ffArgs = ['-y', '-v', 'error', '-i', patchFromPath];
    for (const { seg, stagedFile } of stagePairs) {
      ffArgs.push(
        '-map', patchVideoMap,
        '-vf', `trim=start_frame=${seg.startFrame}:end_frame=${seg.endFrame + 1},settb=expr=${frameNum}/${frameDen},setpts=N,fps=${frameDen}/${frameNum}`,
        '-fps_mode', 'passthrough',
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-b:v', bitrate || '12M',
        '-pix_fmt', 'yuv420p'
      );
      if (keepAudio) {
        const s0 = samplesAt(seg.startFrame);
        const s1 = samplesAt(seg.endFrame + 1);
        ffArgs.push(
          '-map', patchAudioMap,
          '-af', `aresample=48000,atrim=start_sample=${s0}:end_sample=${s1},asetpts=PTS-STARTPTS`,
          '-c:a', 'aac',
          '-b:a', audioBitrate || '256k',
          '-ar', '48000',
          '-ac', '2'
        );
      } else {
        ffArgs.push('-an');
      }
      ffArgs.push(stagedFile);
    }
    execFileSync(ffmpeg, ffArgs, { stdio: 'inherit' });

    const resultMap = new Map();
    for (const { seg, stagedFile } of stagePairs) {
      const probe = probeSegmentMedia(ffprobe, stagedFile, true);
      if (probe.frames !== seg.frameCount) {
        throw new Error(`Patch-extracted segment ${seg.id} expected ${seg.frameCount} frames, found ${probe.frames}`);
      }
      const sha256 = sha256File(stagedFile);
      fs.renameSync(stagedFile, seg.segFile);
      resultMap.set(seg.id, { sha256, probe });
    }
    return resultMap;
  } finally {
    for (const { stagedFile } of stagePairs) {
      fs.rmSync(stagedFile, { force: true });
    }
  }
}

function writeSegmentConcatList(listPath, clips) {
  const lines = clips.flatMap(({ file, duration }) => {
    const escapedFile = file.replace(/\\/g, '/').replace(/'/g, "'\\''");
    const entry = `file '${escapedFile}'`;
    return duration === undefined ? [entry] : [entry, `duration ${duration.toFixed(9)}`];
  });
  fs.writeFileSync(listPath, lines.join('\n') + '\n', 'utf8');
}

function validateExternalAudioSource(
  audioPath,
  { ffmpeg = null, ffprobe = null, expectedDurationSec = null, fps = 30, allowShortAudio = false } = {}
) {
  if (!audioPath || !fs.statSync(audioPath, { throwIfNoEntry: false })?.isFile()) {
    return { ok: false, error: `Specified --audio file not found: ${audioPath}` };
  }
  let isRiffWave = /\.wav$/i.test(audioPath);
  if (!isRiffWave) {
    try {
      const fd = fs.openSync(audioPath, 'r');
      try {
        const hdr = Buffer.allocUnsafe(12);
        if (fs.readSync(fd, hdr, 0, 12, 0) === 12 &&
            hdr.toString('ascii', 0, 4) === 'RIFF' &&
            hdr.toString('ascii', 8, 12) === 'WAVE') {
          isRiffWave = true;
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // ignore magic header probe failure; ffmpeg/ffprobe will report unreadable input
    }
  }
  if (isRiffWave) {
    const wavChk = verifyWavBinaryIntegrityNode(audioPath);
    if (!wavChk.ok) {
      return { ok: false, error: `corrupted/invalid WAV audio (${wavChk.error})` };
    }
  }
  let probedAudioDur = null;
  if (ffprobe) {
    const probeChk = probeNleMediaFile(ffprobe, audioPath, 'audio');
    if (!probeChk.ok) {
      return { ok: false, error: `invalid external audio (${probeChk.error})` };
    }
    if (Number.isFinite(probeChk.durationSec) && probeChk.durationSec > 0) {
      probedAudioDur = probeChk.durationSec;
    }
    const timing = probeAudioStreamDecodedTiming(ffprobe, audioPath, null, 0);
    if (!timing.ok) {
      return { ok: false, error: `external audio timing verification failed (${timing.error})` };
    }
    if (timing.maxGapSec > 0.08) {
      return { ok: false, error: `external audio contains middle gap ${timing.maxGapSec.toFixed(3)}s > 0.080s` };
    }
    if (Number.isFinite(timing.decodedDurSec) && timing.decodedDurSec > 0) {
      probedAudioDur = probedAudioDur !== null ? Math.min(probedAudioDur, timing.decodedDurSec) : timing.decodedDurSec;
    }
    if (!allowShortAudio && Number.isFinite(expectedDurationSec) && expectedDurationSec > 0) {
      const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
      const shortTol = Math.max(0.08, 2 / safeFps);
      if (!Number.isFinite(probedAudioDur) || expectedDurationSec - probedAudioDur > shortTol) {
        return {
          ok: false,
          error: `external audio duration (${Number.isFinite(probedAudioDur) ? probedAudioDur.toFixed(3) : 'unknown'}s) is shorter than timeline (${expectedDurationSec.toFixed(3)}s; pass --allow-short-audio to override)`,
        };
      }
    }
  }
  if (ffmpeg) {
    const decRes = spawnSync(
      ffmpeg,
      ['-hide_banner', '-v', 'error', '-xerror', '-i', audioPath, '-vn', '-f', 'null', '-'],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
    const decErr = String(decRes.stderr || '').trim();
    if (decRes.error || decRes.status !== 0 || decErr.length > 0) {
      const detail = decRes.error ? decRes.error.message : (decErr.split(/\r?\n/)[0] || `ffmpeg exit ${decRes.status}`);
      return { ok: false, error: `strict audio decode failed (${detail})` };
    }
  }
  return { ok: true, error: null };
}

function runFfmpegStrictSync(ffmpeg, ffArgs, contextLabel) {
  const res = spawnSync(ffmpeg, ffArgs, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const stderrText = String(res.stderr || '').trim();
  if (res.error || res.status !== 0 || stderrText.length > 0) {
    if (stderrText) console.error(stderrText);
    const detail = res.error ? res.error.message : (stderrText.split(/\r?\n/)[0] || `exit ${res.status}`);
    throw new Error(`${contextLabel} ffmpeg failed: ${detail}`);
  }
}

function fitSegmentAudio(samples) {
  return `aresample=48000,apad=whole_len=${samples},atrim=end_sample=${samples},asetpts=N/SR/TB`;
}

// 不同 H.264 参数集不能共用 concat 解复用器的解码器。先独立解码，再按帧序拼接。
// 分批限制同时打开的文件和命令行长度；中间层只在镜头较多时落盘。
function decodedVideoInputs(plan, manifest, stageDir, ffmpeg) {
  const {frameNum,frameDen} = resolveRationalFrameRateNode(manifest.fps);
  const rate = frameDen + '/' + frameNum;
  const join = (files) => {
    const inputs = files.flatMap((file) => ['-threads','2','-i',file]);
    const parts = files.map((_,i) => `[${i}:v:0]setsar=1,setpts=PTS-STARTPTS[v${i}]`);
    const labels = files.map((_,i) => `[v${i}]`).join('');
    parts.push(labels + `concat=n=${files.length}:v=1:a=0,settb=expr=${frameNum}/${frameDen},setpts=N[joined]`);
    return { inputs, output:['-filter_complex',parts.join(';'),'-map','[joined]','-fps_mode','cfr','-r',rate] };
  };
  const limit = 12;
  let files = plan.map((seg) => seg.segFile);
  for (let level = 0; files.length > limit; level++) {
    const next = [];
    for (let i = 0; i < files.length; i += limit) {
      const chunk = join(files.slice(i,i+limit));
      const file = path.join(stageDir,`decoded-${level}-${i}.mkv`);
      runFfmpegStrictSync(ffmpeg,['-nostdin','-v','error','-xerror',...chunk.inputs,...chunk.output,
        '-an','-c:v','ffv1','-n',file],'独立解码分段');
      next.push(file);
    }
    files = next;
  }
  return {...join(files),audioIndex:files.length};
}

function assembleSegmentOutput({
  plan,
  manifest,
  segmentProbes,
  segmentSources = [],
  ffmpeg,
  ffprobe,
  finalOut,
  audioMuxPath,
  bitrate,
  audioBitrate,
  mutedSegments,
  allowShortAudio = false,
}) {
  if (audioMuxPath) {
    const audioChk = validateExternalAudioSource(audioMuxPath, {
      ffmpeg,
      ffprobe,
      expectedDurationSec: manifest.totalDurationSec,
      fps: manifest.fps,
      allowShortAudio,
    });
    if (!audioChk.ok) {
      throw new Error(`External --audio validation failed for ${audioMuxPath}: ${audioChk.error}`);
    }
  }
  const outputDir = path.dirname(finalOut);
  fs.mkdirSync(outputDir, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(outputDir, '.cinema-segments-'));
  try {
    const stagedOutput = path.join(stageDir, path.basename(finalOut));
    const streamCopyVideo = canStreamCopySegments(segmentProbes, segmentSources, manifest.fps);
    const args = ['-y', '-v', 'error', '-xerror'];
    let decoded = null;
    if (streamCopyVideo) {
      const videoList = path.join(stageDir, 'video.ffconcat');
      writeSegmentConcatList(videoList, plan.map((seg) => ({ file: seg.segFile, duration: seg.frameCount / manifest.fps })));
      args.push('-f','concat','-safe','0','-i',videoList);
    } else {
      decoded = decodedVideoInputs(plan,manifest,stageDir,ffmpeg);
      args.push(...decoded.inputs);
    }
    const withSegmentAudio = !mutedSegments && segmentProbes.some((probe) => probe.audio);
    const samplesAt = (frame) => Math.round(frame * 48000 / manifest.fps);
    if (withSegmentAudio) {
      const audioParts = plan.map((seg, index) => {
        const file = path.join(stageDir, `audio-${index}.wav`);
        const segProbe = segmentProbes[index];
        const hasSegAudio = Boolean(segProbe?.audio);
        const segAudioMap = hasSegAudio ? (segProbe.audioMap || '0:a:0') : '0:a:0';
        const input = hasSegAudio
          ? ['-i', seg.segFile]
          : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'];
        const samples = samplesAt(seg.endFrame + 1) - samplesAt(seg.startFrame);
        runFfmpegStrictSync(ffmpeg, [
          '-y', '-v', 'error', '-xerror', ...input, '-map', segAudioMap, '-af', fitSegmentAudio(samples),
          '-c:a', 'pcm_s24le', '-ar', '48000', '-ac', '2', file,
        ], `Segment #${index + 1} audio prep`);
        return { file };
      });
      const audioList = path.join(stageDir, 'audio.ffconcat');
      writeSegmentConcatList(audioList, audioParts);
      args.push('-f', 'concat', '-safe', '0', '-i', audioList);
    } else if (audioMuxPath) {
      args.push('-i', audioMuxPath);
    }
    if (streamCopyVideo) {
      args.push('-map', '0:v:0', '-c:v', 'copy');
    } else {
      console.log('【编码归一化】检测到分片来自混合编码来源或参数差异，自动安全重编码视频轨防 SPS/PPS 花屏...');
      args.push(
        ...decoded.output,
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-b:v', bitrate || '12M',
        '-pix_fmt', 'yuv420p'
      );
    }
    const withAudio = Boolean(audioMuxPath) || withSegmentAudio;
    const audioSamples = samplesAt(manifest.durationInFrames);
    if (withAudio) {
      args.push('-map', (decoded?.audioIndex ?? 1) + ':a:0', '-af', fitSegmentAudio(audioSamples), '-c:a', 'aac',
        '-b:a', audioBitrate, '-ar', '48000', '-ac', '2');
    }
    runFfmpegStrictSync(ffmpeg, [...args, '-movflags', '+faststart', stagedOutput], 'Segment stitch/mux');

    const output = probeSegmentMedia(ffprobe, stagedOutput, true);
    if (output.decodeError) {
      throw new Error(`Stitched output decode error: ${output.decodeError.split(/\r?\n/)[0]}`);
    }
    if (!output.video || output.video.width !== manifest.width || output.video.height !== manifest.height) {
      throw new Error(
        `Stitched output dimensions mismatch: expected ${manifest.width}x${manifest.height}, found ${output.video?.width ?? 0}x${output.video?.height ?? 0}`
      );
    }
    if (Number.isFinite(output.containerFrames) && output.containerFrames > 0 && output.frames !== output.containerFrames) {
      throw new Error(`Stitched output truncated: decoded ${output.frames} frames != container ${output.containerFrames}`);
    }
    if (output.frames !== manifest.durationInFrames) {
      throw new Error(`Expected ${manifest.durationInFrames} decoded video frames in the stitched file, found ${output.frames}`);
    }
    if (!Number.isFinite(output.video?.fps) || Math.abs(output.video.fps - manifest.fps) > 0.01) {
      throw new Error(`Stitched video fps ${output.video?.fps ?? 'unknown'} mismatches expected ${manifest.fps}`);
    }
    const expectedVideoSec = manifest.durationInFrames / manifest.fps;
    const videoDurTol = Math.max(0.05, 1.5 / manifest.fps);
    if (!Number.isFinite(output.video?.duration) || Math.abs(output.video.duration - expectedVideoSec) > videoDurTol) {
      throw new Error(`Stitched video duration ${output.video?.duration ?? 'missing'}s mismatches expected ${expectedVideoSec.toFixed(3)}s`);
    }
    const audioSec = Number(output.audio?.duration);
    if (withAudio && (!Number.isFinite(audioSec) || Math.abs(audioSec - audioSamples / 48000) > 0.002)) {
      throw new Error(`Stitched audio duration ${output.audio?.duration ?? 'missing'}s does not match the video timeline`);
    }
    fs.renameSync(stagedOutput, finalOut);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function normalizeFsPathCompare(p) {
  const abs = path.resolve(p);
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

function validateSegDirForClean(segDir, projectDir, finalOut, flags) {
  const resSeg = resolveCanonicalPathForCompare(segDir);
  const resProj = resolveCanonicalPathForCompare(projectDir);
  const normSeg = normalizeFsPathCompare(resSeg);
  const relProjFromSeg = path.relative(resSeg, resProj);
  if (relProjFromSeg === '' || (!relProjFromSeg.startsWith('..') && !path.isAbsolute(relProjFromSeg))) {
    throw new Error(`--clean-cache refused: --seg-dir cannot be the project directory or an ancestor (${toSafeReportPath(resSeg, resProj)})`);
  }
  const protectedDirs = [
    path.join(resProj, 'src'),
    path.join(resProj, 'public'),
    path.join(resProj, 'out'),
    path.dirname(resolveCanonicalPathForCompare(finalOut)),
  ];
  for (const dirPath of protectedDirs) {
    if (normSeg === normalizeFsPathCompare(resolveCanonicalPathForCompare(dirPath))) {
      throw new Error(`--clean-cache refused: --seg-dir cannot target protected directory (${toSafeReportPath(resSeg, resProj)})`);
    }
  }
  const hasExplicitSegDir = typeof flags?.['seg-dir'] === 'string' && flags['seg-dir'].trim().length > 0;
  if (hasExplicitSegDir && fs.existsSync(resSeg)) {
    const st = fs.statSync(resSeg);
    if (!st.isDirectory()) {
      throw new Error('--clean-cache refused: explicit --seg-dir path is not a directory');
    }
    const entries = fs.readdirSync(resSeg);
    if (entries.length > 0 && !entries.includes('segments_state.json')) {
      throw new Error('--clean-cache refused: explicit --seg-dir is non-empty and lacks plugin segments_state.json');
    }
  }
}

function managedSegmentEntry(name) {
  if (name === '_bundle' || /^_tmp_w\d+$/.test(name)) return 'dir';
  if (/^segments_state\.json(?:\.\d+\.tmp)?$/.test(name) ||
      /^seg_\d{2,}_[A-Za-z0-9_-]+\.mp4$/.test(name) ||
      /^\.patch_\d+_[A-Za-z0-9_-]+\.mp4$/.test(name)) return 'file';
  return null;
}

function validateSegmentCachePaths(segDir, projectDir, finalOut, flags) {
  // 缓存目录可与其他文件共存，但输入和成片不能位于会被清理或重写的条目内。
  const realSeg = resolveCanonicalPathForCompare(segDir);
  for (const [key, file] of [...projectFileInputs(projectDir, flags), ['out', finalOut]]) {
    const rels = [path.relative(segDir, file.trim()), path.relative(realSeg, resolveCanonicalPathForCompare(file.trim()))];
    if (rels.some((rel) => !path.isAbsolute(rel) && managedSegmentEntry(rel.split(path.sep)[0].toLowerCase()))) {
      throw new Error(`Refusing to use --${key} inside managed segment cache entries`);
    }
  }
  if (!fs.existsSync(segDir)) return;
  for (const ent of fs.readdirSync(segDir, { withFileTypes: true })) {
    const kind = managedSegmentEntry(ent.name.toLowerCase());
    if (kind && !(kind === 'dir' ? ent.isDirectory() : ent.isFile())) {
      throw new Error('Refusing linked or unexpected segment cache entry');
    }
  }
}

function cleanManagedSegmentCache(segDir) {
  if (!fs.existsSync(segDir)) return;
  const st = fs.statSync(segDir);
  if (!st.isDirectory()) return;
  for (const ent of fs.readdirSync(segDir, { withFileTypes: true })) {
    const kind = managedSegmentEntry(ent.name);
    if ((kind === 'dir' && ent.isDirectory()) || (kind === 'file' && ent.isFile())) {
      fs.rmSync(path.join(segDir, ent.name), { recursive: kind === 'dir', force: true });
    }
  }
}

function extractJsxOpeningTags(cleanCode, componentName) {
  const tags = [];
  const escaped = String(componentName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<${escaped}(?=[\\s/>])`, 'g');
  let m;
  while ((m = re.exec(cleanCode)) !== null) {
    let i = m.index + m[0].length;
    let braceDepth = 0;
    let quote = null;
    while (i < cleanCode.length) {
      const ch = cleanCode[i];
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '\'' || ch === '"' || ch === '`') {
        quote = ch;
      } else if (ch === '{') {
        braceDepth++;
      } else if (ch === '}' && braceDepth > 0) {
        braceDepth--;
      } else if (ch === '>' && braceDepth === 0) {
        tags.push(cleanCode.slice(m.index, i + 1));
        break;
      }
      i++;
    }
  }
  return tags;
}

function collectNamedSpecifiers(clause) {
  const pairs = [];
  for (const part of clause.split(',')) {
    const clean = part.replace(/^\s*type\s+/, '').trim();
    if (!clean) continue;
    const m = clean.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
    if (m) {
      pairs.push({ imported: m[1], local: m[2] || m[1] });
    }
  }
  return pairs;
}

function detectProjectSceneOverlapConfig(projectDir) {
  const srcRoot = path.join(projectDir, 'src');
  let usesCinemaShot = false;
  let usesTransitionDirector = false;
  let maxOutDur = 0;
  let maxHalfDur = 0;
  if (!fs.existsSync(srcRoot)) {
    return { usesCinemaShot: false, usesTransitionDirector: false, outOverlapSec: 0, seamHalfSec: 0, hasOverlap: false };
  }
  const files = walkFiles(srcRoot, new Set(['.ts', '.tsx', '.js', '.jsx'])).filter((f) => {
    const rel = path.relative(srcRoot, f).replace(/\\/g, '/');
    return !/^engine\/CinemaTransitions\.(?:t|j)sx?$/i.test(rel);
  });

  const fileContents = [];
  const exportedShotNames = new Set(['CinemaShot']);
  const exportedDirNames = new Set(['CinemaTransitionDirector']);
  for (const file of files) {
    try {
      const clean = stripCommentsPreservingStrings(fs.readFileSync(file, 'utf8'));
      fileContents.push(clean);
    } catch {
      // skip unreadable file
    }
  }
  // Collect re-exports like `export { CinemaShot as MyShot }` (up to 2 passes for chained barrels)
  for (let pass = 0; pass < 2; pass++) {
    for (const clean of fileContents) {
      const expRe = /export\s*\{([\s\S]*?)\}/g;
      let em;
      while ((em = expRe.exec(clean)) !== null) {
        for (const { imported, local } of collectNamedSpecifiers(em[1])) {
          if (exportedShotNames.has(imported)) exportedShotNames.add(local);
          if (exportedDirNames.has(imported)) exportedDirNames.add(local);
        }
      }
      const assignRe = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$.]*)/g;
      let am;
      while ((am = assignRe.exec(clean)) !== null) {
        const rhsTail = am[2].split('.').pop();
        if (exportedShotNames.has(am[2]) || (rhsTail && exportedShotNames.has(rhsTail))) exportedShotNames.add(am[1]);
        if (exportedDirNames.has(am[2]) || (rhsTail && exportedDirNames.has(rhsTail))) exportedDirNames.add(am[1]);
      }
    }
  }

  for (const clean of fileContents) {
    const localShotTags = new Set(exportedShotNames);
    const localDirTags = new Set(exportedDirNames);

    const impNamedRe = /import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([\s\S]*?)\}\s*from\s*['"][^'"]+['"]/g;
    let im;
    while ((im = impNamedRe.exec(clean)) !== null) {
      for (const { imported, local } of collectNamedSpecifiers(im[1])) {
        if (exportedShotNames.has(imported)) localShotTags.add(local);
        if (exportedDirNames.has(imported)) localDirTags.add(local);
      }
    }
    const impNsRe = /import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*['"][^'"]+['"]/g;
    let nm;
    while ((nm = impNsRe.exec(clean)) !== null) {
      const ns = nm[1];
      for (const expName of exportedShotNames) localShotTags.add(`${ns}.${expName}`);
      for (const expName of exportedDirNames) localDirTags.add(`${ns}.${expName}`);
    }
    const localAssignRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$.]*)/g;
    let lam;
    while ((lam = localAssignRe.exec(clean)) !== null) {
      const rhsTail = lam[2].split('.').pop();
      if (localShotTags.has(lam[2]) || (rhsTail && exportedShotNames.has(rhsTail))) localShotTags.add(lam[1]);
      if (localDirTags.has(lam[2]) || (rhsTail && exportedDirNames.has(rhsTail))) localDirTags.add(lam[1]);
    }
    const destructRe = /\b(?:const|let|var)\s*\{([^}]+)\}\s*=/g;
    let dm;
    while ((dm = destructRe.exec(clean)) !== null) {
      for (const item of dm[1].split(',')) {
        const pm = item.trim().match(/^([A-Za-z_$][\w$]*)\s*(?::\s*([A-Za-z_$][\w$]*))?/);
        if (!pm) continue;
        const prop = pm[1];
        const alias = pm[2] || pm[1];
        if (exportedShotNames.has(prop)) localShotTags.add(alias);
        if (exportedDirNames.has(prop)) localDirTags.add(alias);
      }
    }

    for (const tagName of localShotTags) {
      const shotTags = extractJsxOpeningTags(clean, tagName);
      if (shotTags.length > 0) {
        usesCinemaShot = true;
        for (const tag of shotTags) {
          const outMatch = /\boutDur\s*=\s*(?:\{\s*([0-9]+(?:\.[0-9]+)?)\s*\}|([0-9]+(?:\.[0-9]+)?))/.exec(tag);
          const lingerMatch = /\boutLingerDur\s*=\s*(?:\{\s*([0-9]+(?:\.[0-9]+)?)\s*\}|([0-9]+(?:\.[0-9]+)?))/.exec(tag);
          if (outMatch) {
            const val = Number(outMatch[1] ?? outMatch[2]);
            if (Number.isFinite(val) && val > maxOutDur) maxOutDur = val;
          } else {
            maxOutDur = Math.max(maxOutDur, 0.90);
          }
          if (lingerMatch) {
            const lVal = Number(lingerMatch[1] ?? lingerMatch[2]);
            if (Number.isFinite(lVal) && lVal > maxOutDur) maxOutDur = lVal;
          }
        }
      }
    }
    for (const tagName of localDirTags) {
      const dirTags = extractJsxOpeningTags(clean, tagName);
      if (dirTags.length > 0) {
        usesTransitionDirector = true;
        let foundExplicitHalf = false;
        for (const tag of dirTags) {
          const halfMatch = /\bhalfDur\s*=\s*(?:\{\s*([0-9]+(?:\.[0-9]+)?)\s*\}|([0-9]+(?:\.[0-9]+)?))/.exec(tag);
          if (halfMatch) {
            const val = Number(halfMatch[1] ?? halfMatch[2]);
            if (Number.isFinite(val)) {
              maxHalfDur = Math.max(maxHalfDur, val);
              foundExplicitHalf = true;
            }
          }
        }
        const eventHalfRe = /\bhalfDur\s*[:=]\s*\{\s*([0-9]+(?:\.[0-9]+)?)\s*\}|\bhalfDur\s*:\s*([0-9]+(?:\.[0-9]+)?)/g;
        let hm;
        while ((hm = eventHalfRe.exec(clean)) !== null) {
          const val = Number(hm[1] ?? hm[2]);
          if (Number.isFinite(val)) {
            maxHalfDur = Math.max(maxHalfDur, val);
            foundExplicitHalf = true;
          }
        }
        if (!foundExplicitHalf) {
          maxHalfDur = Math.max(maxHalfDur, 0.50);
        }
      }
    }
  }
  const outOverlapSec = usesCinemaShot ? (maxOutDur > 0 ? maxOutDur : 0.90) : 0;
  const seamHalfSec = usesTransitionDirector ? (maxHalfDur > 0 ? maxHalfDur : 0.50) : 0;
  return {
    usesCinemaShot,
    usesTransitionDirector,
    outOverlapSec,
    seamHalfSec,
    hasOverlap: usesCinemaShot || usesTransitionDirector,
  };
}

function canPatchRange(seg, file, previous, state, ffprobe, manifest) {
  if (!ffprobe || seg.forceRebuild || !isVerifiedCompletedSegment(state,previous) ||
      !fs.lstatSync(file,{throwIfNoEntry:false})?.isFile() || previous.sha256 !== sha256File(file)) return false;
  try {
    const media = probeSegmentMedia(ffprobe,file,true);
    return !media.decodeError && media.video?.width === manifest.width && media.video.height === manifest.height &&
      Math.abs(media.video.fps-manifest.fps) < .01 && media.frames === seg.frameCount && media.audioStreams.length === 0 &&
      ['yuv420p','yuvj420p'].includes(media.video.pixFmt);
  } catch (err) {
    console.warn('旧分片无法解码，将整段重渲：' + err.message);
    return false;
  }
}

// 保留原分段边界和文件名，避免影响断点续渲、NLE 与后续手动修补。
// 对已解码的旧帧进行无损拼接，不在反复修订时对未改画面累积有损编码。
function spliceRenderedRange(seg, windowFile, output, ffmpeg, ffprobe, manifest) {
  const range = seg.preciseRange;
  const incoming = probeSegmentMedia(ffprobe,windowFile,true);
  const old = probeSegmentMedia(ffprobe,seg.segFile,true);
  if (incoming.decodeError || !incoming.video || incoming.frames !== range.endFrame - range.startFrame + 1 ||
      incoming.audioStreams.length || old.audioStreams.length || old.decodeError || !old.video ||
      incoming.video.width !== manifest.width || incoming.video.height !== manifest.height ||
      Math.abs(incoming.video.fps-manifest.fps) > .01 || incoming.video.pixFmt !== old.video.pixFmt ||
      sha256File(seg.segFile) !== seg.baseDigest) throw new Error('分片来源或渲染窗口不匹配，不能复用旧帧');
  const before = range.startFrame-seg.startFrame;
  const after = range.endFrame-seg.startFrame+1;
  const parts = [];
  if (before) parts.push('[0:v]trim=end_frame=' + before);
  parts.push('[1:v]trim=end_frame=' + incoming.frames);
  if (after < seg.frameCount) parts.push('[0:v]trim=start_frame=' + after);
  const {frameNum,frameDen} = resolveRationalFrameRateNode(manifest.fps);
  const slices = parts.map((part,i) => part + ',setpts=PTS-STARTPTS[v' + i + ']').join(';');
  const concat = parts.map((_,i) => '[v' + i + ']').join('') + 'concat=n=' + parts.length +
    ':v=1:a=0,settb=expr=' + frameNum + '/' + frameDen + ',setpts=N[out]';
  runFfmpegStrictSync(ffmpeg,['-nostdin','-v','error','-xerror','-i',seg.segFile,'-i',windowFile,
    '-filter_complex',slices+';'+concat,'-map','[out]','-an','-fps_mode','cfr','-r',frameDen+'/'+frameNum,
    '-c:v','libx264','-preset','fast','-qp','0','-pix_fmt',old.video.pixFmt,'-n',output],'智能帧区间拼接');
  if (sha256File(seg.segFile) !== seg.baseDigest) throw new Error('拼接时旧分片变化，停止写入');
}

function runRenderSegments(compId, projectDir, flags, monitor = null, smart = null) {
  const runStarted = Date.now();
  if (flags.precise && !flags.smart) {
    console.error('[FAIL] --precise 必须与 --smart 一起使用');
    return 1;
  }
  if (flags.smart && (flags['only-scenes'] !== undefined || flags['patch-from'] !== undefined ||
      flags['invalidate-transitions'] !== undefined || flags['no-overlap-expand'])) {
    console.error('[FAIL] --smart 自动判定修改范围，不能与手动修补或禁用转场扩展的选项混用');
    return 1;
  }
  if (!compId || String(compId).startsWith('--')) {
    console.error('Usage: node qa-gate-runner.mjs render-segments <CompId> [--project <dir>] [--seg-dir <dir>] [--out <out.mp4>] [--workers auto|N] [--concurrency N] [--base-port 3110] [--stagger-ms 2500] [--audio <master.wav>] [--only-scenes <id1,id2>] [--patch-from <existing.mp4>] [--clean-cache] [--dry-run]');
    return 1;
  }
  if (flags.crf !== undefined) {
    console.error('[FAIL] Forbidden --crf flag: disables GPU hardware acceleration in Remotion H.264 render.');
    return 1;
  }
  const parsedOnlyScenes = parseOnlyScenesFlag(flags);
  if (!parsedOnlyScenes.ok) {
    console.error(`[FAIL] ${parsedOnlyScenes.error}`);
    return 1;
  }
  const parsedInvalidTrans = parseInvalidateTransitionsFlag(flags);
  if (!parsedInvalidTrans.ok) {
    console.error(`[FAIL] ${parsedInvalidTrans.error}`);
    return 1;
  }
  const glChk = resolveValidatedGlBackend(flags, process.env, process.platform);
  if (!glChk.ok) {
    console.error(`[FAIL] ${glChk.error}`);
    return 1;
  }
  for (const k of ['out', 'patch-from', 'audio', 'seg-dir', 'props', 'comp', 'ffmpeg-bin', 'ffprobe-bin']) {
    const chk = validateNonEmptyStringFlag(flags, k);
    if (!chk.ok) {
      console.error(`[FAIL] ${chk.error}`);
      return 1;
    }
  }
  const inputHashes = smart ? [] : undefined;
  const bundleInput = smart ? {} : undefined;
  const savedChoices = smart ? loadProjectChoices(projectDir) : undefined;
  const manifest = resolveRenderManifest(projectDir, compId, flags, { savedChoices, inputHashes, bundleInput, requireContinuousShots: Boolean(smart) });
  if (!manifest) {
    console.error(`[FAIL] Cannot plan segments: missing src/data/timeline.ts in ${projectDir}`);
    return 1;
  }
  const images = smart && { projectDir, ffmpeg:resolveFfmpegBin(projectDir,flags), sha256File, decodedImages:new Set() };
  const visualHash = smart?.visualInputs(images,manifest);
  const hasFpsOverride = flags.fps !== undefined || Math.abs(manifest.fps - manifest.timelineFps) > 1e-6;
  if (hasFpsOverride && !checkRemotionCliMinVersionForFpsOverride(projectDir, 'render-segments')) {
    return 1;
  }
  const segDir = resolveDefaultSegDir(projectDir, compId, flags);
  const finalOut = typeof flags.out === 'string'
    ? path.resolve(flags.out.trim())
    : path.join(projectDir, 'out', `${compId}_stitched.mp4`);
  const safeSegDir = assertSafeProjectOutputPath(projectDir, segDir, 'render-segments --seg-dir', {
    flags, outputs: ['segments_state.json'],
  });
  if (!safeSegDir.ok) {
    console.error(`[FAIL] ${safeSegDir.error}`);
    return 1;
  }
  const safeSegOut = assertSafeProjectOutputPath(projectDir, finalOut, 'render-segments --out', {
    requireVideoExt: true, flags, sidecars: masterStateOutputs(finalOut),
  });
  if (!safeSegOut.ok) {
    console.error(`[FAIL] ${safeSegOut.error}`);
    return 1;
  }
  const cleanCache = Boolean(flags['clean-cache']);
  const statePath = path.join(segDir, 'segments_state.json');
  try {
    validateSegmentCachePaths(segDir, projectDir, finalOut, flags);
  } catch (err) {
    console.error(`[FAIL] ${err.message}`);
    return 1;
  }

  const patchFromPath = typeof flags['patch-from'] === 'string' && flags['patch-from'].trim().length > 0
    ? path.resolve(flags['patch-from'].trim())
    : null;
  if (patchFromPath && !fs.statSync(patchFromPath, { throwIfNoEntry: false })?.isFile()) {
    console.error(`[FAIL] Specified --patch-from video not found: ${patchFromPath}`);
    return 1;
  }
  const patchFromSha256 = patchFromPath ? sha256File(patchFromPath) : null;
  const requestedOnlyScenes = parsedOnlyScenes.scenes;
  const hasSurgicalFilter = requestedOnlyScenes.length > 0 || parsedInvalidTrans.times.length > 0;
  if (patchFromPath && !hasSurgicalFilter) {
    console.error('[FAIL] --patch-from requires --only-scenes <id1,id2> or --invalidate-transitions <sec> to specify which segment(s) to re-render.');
    return 1;
  }
  const surgicalMode = hasSurgicalFilter && !Boolean(flags['force-rebuild']);

  const audioMuxPath = typeof flags.audio === 'string' && flags.audio.trim().length > 0
    ? path.resolve(flags.audio.trim())
    : null;
  if (audioMuxPath && !fs.statSync(audioMuxPath, { throwIfNoEntry: false })?.isFile()) {
    console.error(`[FAIL] Specified --audio file not found: ${audioMuxPath}`);
    return 1;
  }
  if (audioMuxPath) {
    const preFfmpeg = resolveFfmpegBin(projectDir, flags);
    const preFfprobe = resolveFfprobeBin(projectDir, flags);
    if (!flags['dry-run'] && (!preFfmpeg || !preFfprobe)) {
      console.error('[FAIL] ffmpeg and ffprobe are required to verify external --audio before segment rendering');
      return 1;
    }
    const audioChk = validateExternalAudioSource(audioMuxPath, {
      ffmpeg: preFfmpeg,
      ffprobe: preFfprobe,
      expectedDurationSec: manifest.totalDurationSec,
      fps: manifest.fps,
      allowShortAudio: Boolean(flags['allow-short-audio']),
    });
    if (!audioChk.ok) {
      console.error(`[FAIL] Invalid external --audio '${audioMuxPath}': ${audioChk.error}`);
      return 1;
    }
  }
  const mutedSegments = Boolean(audioMuxPath) || (parseBoolFlag(flags.muted) ?? Boolean(flags.muted));
  const preBundle = !Boolean(flags['no-prebundle']);
  const entry = manifest.entry;
  const entryHash = manifest.entryHash;
  const bitrate = typeof flags['video-bitrate'] === 'string' ? flags['video-bitrate'] : '12M';
  const audioBitrate = typeof flags['audio-bitrate'] === 'string' ? flags['audio-bitrate'] : '256k';
  const glBackend = glChk.gl;
  const segBrowser = resolveSystemBrowser(flags);
  const propsJson = Object.keys(manifest.effectiveProps).length > 0 &&
    (flags.props || flags['show-credit'] !== undefined || manifest.hasProjectChoices)
    ? JSON.stringify(manifest.effectiveProps)
    : null;
  const renderOptions = {
    compId,
    bitrate,
    audioBitrate,
    mutedSegments,
    propsJson,
    glBackend,
    segBrowser,
    ...(hasFpsOverride ? { fps: manifest.fps, durationInFrames: manifest.durationInFrames } : {}),
  };
  const renderCacheKey = { entry, entryHash, preBundle, ...renderOptions };
  if (smart) renderCacheKey.environment=smart.bundleEnvironment(projectDir,sha256File);
  if (mutedSegments) renderCacheKey.audioBitrate = null;
  const bundleDir = path.join(segDir, '_bundle');

  let rawPlan;
  try {
    rawPlan = buildSegmentPlan(manifest, flags, renderCacheKey);
  } catch (err) {
    console.error(`[FAIL] ${err?.message || err}`);
    return 1;
  }
  if (rawPlan.length === 0) {
    console.error('[FAIL] No renderable scene segments in the project timeline');
    return 1;
  }
  if (requestedOnlyScenes.length > 0) {
    const validIds = new Set(rawPlan.map((s) => s.id));
    const unknownIds = requestedOnlyScenes.filter((id) => !validIds.has(id));
    if (unknownIds.length > 0) {
      console.error(`[FAIL] Unknown scene ID(s) in --only-scenes: ${unknownIds.join(', ')}. Valid IDs: ${[...validIds].join(', ')}`);
      return 1;
    }
    if (!Boolean(flags['no-overlap-expand'])) {
      const overlapCfg = detectProjectSceneOverlapConfig(projectDir);
      if (overlapCfg.hasOverlap) {
        const prePad = overlapCfg.usesTransitionDirector ? overlapCfg.seamHalfSec : 0;
        const postPad = Math.max(
          overlapCfg.usesCinemaShot ? overlapCfg.outOverlapSec : 0,
          overlapCfg.usesTransitionDirector ? overlapCfg.seamHalfSec : 0
        );
        const sceneBounds = new Map();
        for (const sc of manifest.scenes || []) {
          sceneBounds.set(sc.id, { startSec: sc.startSec, endSec: sc.endSec });
        }
        if (manifest.showCredit && manifest.effectiveCreditDurationSec > 0) {
          sceneBounds.set('credit', { startSec: manifest.contentDurationSec, endSec: manifest.totalDurationSec });
        }
        const expandedIds = [];
        for (const reqId of requestedOnlyScenes) {
          const reqSeg = rawPlan.find((seg) => seg.id === reqId);
          const bounds = sceneBounds.get(reqId) || (reqSeg
            ? { startSec: reqSeg.startFrame / manifest.fps, endSec: (reqSeg.endFrame + 1) / manifest.fps }
            : null);
          if (!bounds) continue;
          const wStart = bounds.startSec - prePad;
          const wEnd = bounds.endSec + postPad;
          for (const seg of rawPlan) {
            if (seg.forceRebuild) continue;
            const segStart = seg.startFrame / manifest.fps;
            const segEnd = (seg.endFrame + 1) / manifest.fps;
            if (segEnd > wStart + 1e-6 && segStart < wEnd - 1e-6) {
              seg.forceRebuild = true;
              expandedIds.push(seg.id);
            }
          }
        }
        if (expandedIds.length > 0) {
          console.log(`【重叠转场保护】检测到跨切点重叠组件，已自动连带重渲相邻分段：${expandedIds.join(', ')}（可传 --no-overlap-expand 禁用）`);
        }
      }
    }
  }
  if (hasSurgicalFilter && !Boolean(flags['force-rebuild']) && rawPlan.every((seg) => !seg.forceRebuild)) {
    console.error('[FAIL] Local re-render filter (--only-scenes / --invalidate-transitions) did not mark any segment for re-render.');
    return 1;
  }

  let prevState = {};
  const hasPrevStateFile = Boolean(!cleanCache && fs.statSync(statePath, { throwIfNoEntry: false })?.isFile());
  if (hasPrevStateFile) {
    try {
      const parsedPrev = JSON.parse(fs.readFileSync(statePath, 'utf8').replace(/^\uFEFF/, ''));
      prevState = isPlainJsonObject(parsedPrev) ? parsedPrev : {};
    } catch {
      prevState = {};
    }
  }

  const incremental = smart?.prepareIncremental({
    manifest, projectDir, rawPlan, prevState, inputHashes, renderCacheKey, flags, savedChoices, bundleInput,
    overlap: detectProjectSceneOverlapConfig(projectDir), isManagedProjectChoicesTs,
    resolveRelativeImportTarget, extractRelativeImportSpecs,
  });
  const plan = rawPlan.map((seg) => {
    const segFile = path.join(segDir, seg.fileName);
    const previous = isPlainJsonObject(prevState.segments) ? prevState.segments[seg.id] : undefined;
    if (incremental && previous && (previous.source !== 'rendered' || previous.fileName !== seg.fileName ||
        !isStructurallyCompatibleSegment(seg, previous, prevState.manifest, manifest, mutedSegments) ||
        (!isVerifiedCompletedSegment(prevState, previous) && !(isVerifiedResumableSegment(prevState, previous) &&
          prevState.manifest?.assetHash === manifest.assetHash && prevState.manifest?.propsHash === manifest.propsHash)))) {
      seg.forceRebuild = true;
      seg.smartReason = 'manual-or-incomplete';
    }
    if (seg.preciseRange) {
      if (canPatchRange(seg,segFile,previous,prevState,resolveFfprobeBin(projectDir,flags),manifest)) {
        seg.baseDigest = previous.sha256;
        seg.smartReason = seg.smartReason === 'transition' ? 'overlap-window' : 'text-window';
      } else {
        delete seg.preciseRange;
        seg.smartReason = seg.forceRebuild ? 'manual-or-incomplete' : 'media-changed';
      }
    }
    const action = evaluateSegmentReuseDecision({
      seg,
      segFile,
      previous,
      prevState,
      prevManifest: prevState?.manifest,
      manifest,
      mutedSegments,
      surgicalMode,
      hasPatchFrom: Boolean(patchFromPath),
      patchFromSha256,
    });
    const untrustedPriorBatch =
      action === 'RENDER' && !seg.forceRebuild && !cleanCache &&
      (hasPrevStateFile || fs.statSync(segFile, { throwIfNoEntry: false })?.isFile()) &&
      !isVerifiedCompletedSegment(prevState, previous) &&
      !isVerifiedResumableSegment(prevState, previous);
    const renderReason = seg.forceRebuild ? 'requested_or_required_rerender'
      : cleanCache ? 'cache_reset'
        : untrustedPriorBatch ? 'untrusted_prior_batch'
          : 'no_matching_cache';
    return { ...seg, segFile, action, renderReason };
  });

  const pending = plan.filter((p) => p.action === 'RENDER');
  // 传递变速前的场景，由元数据和合成统一执行一次变速。
  if (bundleInput?.key && preBundle) {
    renderOptions.propsJson = JSON.stringify({__cinemaInput:{...manifest.effectiveProps,cinemaScenes:bundleInput.scenes}});
  }
  const checkBundle = () => smart?.inspectBundle({ projectDir,bundleDir,digest:sha256File,previous:prevState,
    input:bundleInput.key,flags,needed:pending.length>0,environment:renderCacheKey.environment });
  const extractPatchSegs = plan.filter((p) => p.action === 'EXTRACT_PATCH');
  let reusedCount = plan.length - pending.length;
  const uncachedUntouchedCount = surgicalMode
    ? plan.filter((p) => !p.forceRebuild && p.action === 'RENDER').length
    : 0;
  let par;
  try {
    par = resolveParallelSegmentOptions(flags, pending.length);
    monitor?.plan(par.workers, par.concurrency, plan.length, pending.length);
    if (incremental && flags['dry-run']) {
      const preview = smart.describeIncremental(plan, prevState, incremental, par.workers, manifest.fps, checkBundle().plan);
      smart.onPlan?.(preview,incremental,prevState);
    }
  } catch (err) {
    console.error(`[FAIL] ${err.message || err}`);
    return 1;
  }

  if (cleanCache) {
    try {
      validateSegDirForClean(segDir, projectDir, finalOut, flags);
    } catch (err) {
      console.error(`[FAIL] ${err.message || err}`);
      return 1;
    }
    if (!flags['dry-run'] && fs.existsSync(segDir)) {
      cleanManagedSegmentCache(segDir);
      console.log(`【清理缓存】已清空持久化分段缓存目录的插件缓存条目：${toSafeReportPath(segDir, projectDir)}`);
    }
  }

  const totalDurMin = Math.floor(manifest.totalDurationSec / 60);
  const totalDurRemSec = Math.round(manifest.totalDurationSec - totalDurMin * 60);
  const durLabel = totalDurMin > 0
    ? `${totalDurMin} 分 ${String(totalDurRemSec).padStart(2, '0')} 秒`
    : `${totalDurRemSec} 秒`;
  const fmtEta = formatDurationZh;
  const sceneTitleMap = new Map((manifest.scenes || []).map((s) => [s.id, s.title || s.id]));
  const segLabel = (seg) => {
    if (seg.id === 'credit') return '片尾署名';
    const title = sceneTitleMap.get(seg.id);
    return title && title !== seg.id ? `${seg.id}（${title}）` : seg.id;
  };

  console.log(
    `【${surgicalMode ? '局部重做' : '并行渲染'}】共 ${plan.length} 段（${durLabel} · ${manifest.width}×${manifest.height} @ ${manifest.fps}fps），开启 ${par.workers} 路并行加速（每路 ${par.concurrency} 页）` +
      (reusedCount > 0
        ? `（复用 ${reusedCount} 段${extractPatchSegs.length > 0 ? `，含成品切片 ${extractPatchSegs.length} 段` : ''}，仅重渲 ${pending.length} 段）`
        : '')
  );
  if (uncachedUntouchedCount > 0 && !patchFromPath) {
    const legacyOrIncompletePrior =
      hasPrevStateFile &&
      (prevState.status !== 'completed' ||
        typeof prevState.renderRunId !== 'string' ||
        prevState.renderRunId.trim().length === 0 ||
        (Array.isArray(prevState.pendingSegments) && prevState.pendingSegments.length > 0));
    if (legacyOrIncompletePrior) {
      console.log(
        `【局部重做防混片】检测到旧版/未完成批次缓存（${toSafeReportPath(segDir, projectDir)}），已禁用未验证分片保底复用，将安全重渲 ${uncachedUntouchedCount} 段未改动分片以杜绝新旧混片。`
      );
    } else {
      console.log(
        `【局部重做提示】检测到 ${uncachedUntouchedCount} 段未改动分片尚无本地缓存（${toSafeReportPath(segDir, projectDir)}），本次将补齐渲染并持久化缓存；若已有成片，可追加 --patch-from <已有成片.mp4> 直接切片复用。`
      );
    }
  }
  if (par.ramInfo?.ramNote) {
    console.log(`【内存自适应】${par.ramInfo.ramNote}`);
  }
  if (par.ramInfo?.ramWarning) {
    console.warn(`【内存预警】${par.ramInfo.ramWarning}`);
  }

  if (flags['dry-run']) {
    for (let i = 0; i < plan.length; i++) {
      const seg = plan[i];
      const tag = seg.action === 'REUSED'
        ? '复用缓存'
        : seg.action === 'REUSED_PATCH'
          ? '局部保底复用'
          : seg.action === 'EXTRACT_PATCH'
            ? '成品切片复用'
            : '待渲染';
      console.log(`  ${i + 1}/${plan.length} [${tag}] ${segLabel(seg)}（约 ${(seg.frameCount / manifest.fps).toFixed(1)} 秒）`);
    }
    const sampleSeg = pending[0] || plan[0];
    const sampleArgs = sampleSeg
      ? buildSegmentRenderArgs(sampleSeg, {
          ...renderOptions,
          serveSource: preBundle ? bundleDir : entry,
          concurrency: par.concurrency,
          timeoutMs: par.timeoutMs,
          port: flags['base-port']===undefined ? undefined : par.basePort,
        })
      : [];
    console.log(`SEGMENTS_DRY_RUN_WORKERS=${par.workers}`);
    console.log(`SEGMENTS_DRY_RUN_CONCURRENCY=${par.concurrency}`);
    console.log(`SEGMENTS_DRY_RUN_PREBUNDLE=${preBundle ? 1 : 0}`);
    console.log(`SEGMENTS_DRY_RUN_SURGICAL=${surgicalMode ? 1 : 0}`);
    console.log(`SEGMENTS_DRY_RUN_SEG_DIR=${toSafeReportPath(segDir, projectDir)}`);
    const displayArgs = bundleInput?.key ? sampleArgs.map((arg)=>arg.startsWith('--props=')?'--props=<当前分镜与选片>':arg) : sampleArgs;
    console.log(`SEGMENTS_DRY_RUN_SAMPLE_ARGS=${displayArgs.join(' ')}`);
    console.log(
      `SEGMENTS_DRY_RUN_OK=1 (count=${plan.length}, durationInFrames=${manifest.durationInFrames}, renderCount=${pending.length}, reusedCount=${reusedCount}, patchExtractCount=${extractPatchSegs.length}, workers=${par.workers})`
    );
    return 0;
  }

  return (async () => {
    const t0 = Date.now();
    fs.mkdirSync(segDir, { recursive: true });
    const localRemotionCli = resolveRemotionCli(projectDir);
    const ffmpeg = resolveFfmpegBin(projectDir, flags);
    const ffprobe = resolveFfprobeBin(projectDir, flags);
    if (!ffmpeg || !ffprobe) {
      console.error('[FAIL] ffmpeg and ffprobe are required to concatenate and verify rendered segments');
      return 1;
    }

    // 实时落盘分段缓存状态，任意单段完成即持久化断点（支持随时断点续渲与局部重做零返工！）
    const renderRunId = crypto.randomUUID();
    const completedMap = Object.create(null);
    for (const seg of plan) {
      const prevRec = isPlainJsonObject(prevState.segments) ? prevState.segments[seg.id] : undefined;
      const canReuseExact = seg.action === 'REUSED' && isVerifiedResumableSegment(prevState, prevRec);
      const canReuseSurgical = seg.action === 'REUSED_PATCH' && isVerifiedCompletedSegment(prevState, prevRec);
      if ((canReuseExact || canReuseSurgical) && prevRec) {
        completedMap[seg.id] = {
          ...prevRec,
          provenance: {
            kind: 'verified_cache',
            reason: canReuseSurgical ? 'verified_partial_cache' : 'matching_segment_signature',
          },
          renderRunId,
          status: 'ready',
        };
      } else {
        completedMap[seg.id] = {
          fileName: seg.fileName,
          compId: manifest.compId,
          width: manifest.width,
          height: manifest.height,
          fps: manifest.fps,
          startFrame: seg.startFrame,
          endFrame: seg.endFrame,
          frameCount: seg.frameCount,
          renderRunId: null,
          status: 'pending',
        };
      }
    }
    const renderedProbes = new Map();
    let bundleRecord, timing, platformAudit;
    const saveStateCheckpoint = (runStatus = 'in_progress') => {
      const pendingSegments = plan
        .filter((s) => completedMap[s.id]?.status !== 'ready' || completedMap[s.id]?.renderRunId !== renderRunId)
        .map((s) => s.id);
      const nowMs = nextMonotonicStateMs([
        statePath,
        getMasterRenderStatePath(finalOut),
        path.join(projectDir, 'out', MASTER_RENDER_STATE_FILE),
      ]);
      const stateRecord = {
        version: resolveRuntimePluginVersion(),
        status: runStatus,
        renderRunId,
        ...(incremental && { incremental }),
        ...(bundleRecord && { bundle:bundleRecord }),
        ...(timing && runStatus==='completed' && { timing }),
        ...(platformAudit && runStatus==='completed' && { platformAudit }),
        manifest: {
          compId: manifest.compId,
          entry: manifest.entry,
          entryHash: manifest.entryHash,
          width: manifest.width,
          height: manifest.height,
          fps: manifest.fps,
          durationInFrames: manifest.durationInFrames,
          propsHash: manifest.propsHash,
          assetHash: manifest.assetHash,
        },
        pendingSegments,
        segments: completedMap,
        updatedAtMs: nowMs,
        updatedAtIso: new Date(nowMs).toISOString(),
      };
      const stagePath = `${statePath}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(stagePath, JSON.stringify(stateRecord, null, 2) + '\n', 'utf8');
        fs.renameSync(stagePath, statePath);
      } finally {
        fs.rmSync(stagePath, { force: true });
      }
    };
    const markSegMasterState = (status, sha256 = null) => {
      writeMasterRenderStateEntry(finalOut, {
        renderRunId,
        compId: manifest.compId,
        entry: manifest.entry,
        entryHash: manifest.entryHash,
        width: manifest.width,
        height: manifest.height,
        fps: manifest.fps,
        durationInFrames: manifest.durationInFrames,
        propsHash: manifest.propsHash,
        assetHash: manifest.assetHash,
        status,
        sha256,
      });
    };
    markSegMasterState('in_progress');
    monitor?.phase('cache');
    try {

    // 严格闪帧模式下，复用未按当前策略验证过的缓存分片前先补扫；若补扫命中闪帧/骤黑则降级重渲
    const strictFlashMode = !Boolean(flags['skip-flash-scan']) && !Boolean(flags['allow-flash-frames']);
    if (strictFlashMode) {
      for (const seg of plan) {
        if (seg.action !== 'REUSED' && seg.action !== 'REUSED_PATCH') continue;
        const prevRec = completedMap[seg.id];
        const fa = prevRec?.flashAudit;
        const validCachedAudit = Boolean(
          fa &&
          fa.scanned === true &&
          fa.passed === true &&
          fa.policyVersion === FLASH_AUDIT_POLICY_VERSION &&
          fa.sha256 === prevRec.sha256
        );
        if (validCachedAudit) continue;
        let cachedColorRange = 'tv';
        try {
          const cProbe = probeSegmentMedia(ffprobe, seg.segFile, false);
          cachedColorRange = resolveVideoLumaColorRange(cProbe.video);
        } catch {
          cachedColorRange = 'tv';
        }
        try {
          const backfilled = assertSegmentPreCacheClean(seg, seg.segFile, ffmpeg, manifest.fps, flags, { colorRange: cachedColorRange });
          completedMap[seg.id] = {
            ...prevRec,
            flashAudit: {
              scanned: Boolean(backfilled),
              passed: Boolean(backfilled?.pass),
              policyVersion: FLASH_AUDIT_POLICY_VERSION,
              sha256: prevRec.sha256,
            },
          };
        } catch (auditErr) {
          console.warn(
            `【缓存补扫拦截】第 ${plan.findIndex((p) => p.id === seg.id) + 1}/${plan.length} 段 ${segLabel(seg)} 旧缓存未通过闪帧审计（${auditErr?.message || auditErr}），已强制降级为重新渲染。`
          );
          seg.action = 'RENDER';
          seg.renderReason = 'cache_failed_flash_audit';
          if (incremental) seg.smartReason = 'media-changed';
          completedMap[seg.id] = {
            fileName: seg.fileName,
            compId: manifest.compId,
            width: manifest.width,
            height: manifest.height,
            fps: manifest.fps,
            startFrame: seg.startFrame,
            endFrame: seg.endFrame,
            frameCount: seg.frameCount,
            renderRunId: null,
            status: 'pending',
          };
          pending.push(seg);
          reusedCount = Math.max(0, reusedCount - 1);
        }
      }
    }
    const pack = checkBundle();
    bundleRecord = pack?.record;
    const actualPlan = incremental && smart.describeIncremental(plan,prevState,incremental,par.workers,manifest.fps,pack.plan);
    let reusableMaster;
    if (actualPlan) {
      reusableMaster=smart.onPlan?.(actualPlan,incremental,prevState);
      if (reusableMaster && (pending.length || extractPatchSegs.length || actualPlan.renderFrames)) throw new Error('重绘任务不能复用整片');
      platformAudit=smart.checkLayout?.(incremental,prevState);
    }
    const metrics = {verifyMs:pack?.verifiedMs??0,bundleMs:0,renderMs:0,stitchMs:0};
    if (extractPatchSegs.length > 0 || pending.length > 0) {
      monitor?.plan(par.workers, par.concurrency, plan.length, pending.length);
      monitor?.phase('prepare');
      saveStateCheckpoint('in_progress');
    }

    // 0. 若启用 --patch-from 且存在待切片复用的未改动分片，先单遍精准切片落盘（保证帧数 100% 对齐）
    if (extractPatchSegs.length > 0) {
      const pT0 = Date.now();
      console.log(`【成品热修补】正从既有成片单遍无漂移切片提取 ${extractPatchSegs.length} 个未改动分片...`);
      const extractedMap = extractPatchSegmentsFromMp4({
        patchFromPath,
        extractSegs: extractPatchSegs,
        manifest,
        ffmpeg,
        ffprobe,
        bitrate,
        audioBitrate,
        mutedSegments,
      });
      const resolvedPatchSha = patchFromSha256 || sha256File(patchFromPath);
      for (const seg of extractPatchSegs) {
        const info = extractedMap.get(seg.id);
        const patchColorRange = resolveVideoLumaColorRange(info.probe?.video);
        const patchGlitch = strictFlashMode
          ? assertSegmentPreCacheClean(seg, seg.segFile, ffmpeg, manifest.fps, flags, { colorRange: patchColorRange })
          : null;
        completedMap[seg.id] = {
          fileName: seg.fileName,
          compId: manifest.compId,
          width: manifest.width,
          height: manifest.height,
          fps: manifest.fps,
          startFrame: seg.startFrame,
          endFrame: seg.endFrame,
          frameCount: seg.frameCount,
          mutedSegments,
          signature: null,
          patchFromSha256: resolvedPatchSha,
          sha256: info.sha256,
          flashAudit: strictFlashMode
            ? {
                scanned: Boolean(patchGlitch),
                passed: Boolean(patchGlitch?.pass),
                policyVersion: FLASH_AUDIT_POLICY_VERSION,
                sha256: info.sha256,
              }
            : {
                scanned: false,
                passed: null,
                policyVersion: FLASH_AUDIT_POLICY_VERSION,
                sha256: info.sha256,
                skippedReason: flags['skip-flash-scan'] ? 'skip-flash-scan' : 'allow-flash-frames',
              },
          source: 'patched-from-mp4',
          provenance: { kind: 'patch_master_slice', reason: 'sliced_patch_master' },
          renderRunId,
          status: 'ready',
        };
        renderedProbes.set(seg.id, info.probe);
      }
      saveStateCheckpoint('in_progress');
      console.log(`【切片完成】耗时 ${fmtEta((Date.now() - pT0) / 1000)}，已缓存 ${extractPatchSegs.length} 段未改动画面。`);
    }

    // 1. 一次性预打包（静默过滤百分比刷屏，只报开始与耗时）
    const segHostTimeoutMs = resolveProcessTimeoutMs(flags, Math.max(900_000, par.timeoutMs * 4));
    let serveSource = entry;
    if (pending.length > 0 && preBundle) {
      if (pack?.plan.status==='hit') {
        console.log('【复用打包】已核对输入和打包文件，直接渲染变更镜头');
      } else {
        const bT0 = Date.now();
        console.log('【准备环境】正在一次性打包工程资源（仅需打包一次，所有分段共用）...');
        const bundleArgs = ['bundle', entry, `--out-dir=${bundleDir}`];
        await spawnRemotionAsync(localRemotionCli, bundleArgs, projectDir, {}, null, segHostTimeoutMs);
        metrics.bundleMs = Date.now() - bT0;
        const verifyStart = Date.now();
        bundleRecord = pack?.seal();
        metrics.verifyMs += Date.now() - verifyStart;
        console.log(`【准备完成】耗时 ${fmtEta(metrics.bundleMs / 1000)}，开始并行渲染各段...`);
      }
      serveSource = bundleDir;
    }

    // 2. 多进程错峰并行渲染池（每 worker 独立 --port 与独立 TEMP/TMP，每 15 秒实时中文播报总进度与剩余时间）
    if (pending.length > 0) {
      const frameWork = (s) => s.preciseRange ? s.preciseRange.endFrame - s.preciseRange.startFrame + 1 : s.frameCount;
      const totalRenderFrames = pending.reduce((acc, s) => acc + frameWork(s), 0);
      let doneRenderFrames = 0;
      let doneSegCount = plan.length - pending.length;
      const activeFrames = new Map();
      const renderPoolT0 = Date.now();
      let lastProgressLogMs = renderPoolT0;
      const getLiveProgress = () => {
        let inFlight = 0;
        for (const v of activeFrames.values()) inFlight += v;
        const liveDone = Math.min(totalRenderFrames, doneRenderFrames + inFlight);
        const rawPct = (liveDone / Math.max(1, totalRenderFrames)) * 100;
        const pct = doneSegCount < plan.length ? Math.min(99.9, rawPct) : 100;
        const elapsedSec = (Date.now() - renderPoolT0) / 1000;
        const avgFps = elapsedSec >= 3 && liveDone >= 16 ? liveDone / elapsedSec : 0;
        const remFrames = Math.max(0, totalRenderFrames - liveDone);
        const remSec = avgFps > 0.5 ? remFrames / avgFps : null;
        return { liveDone, pct, remSec };
      };
      const formatEtaSuffix = (remSec, isAllDone) => {
        if (isAllDone) return '';
        if (remSec === null) return '，正在估算剩余时间...';
        if (remSec <= 2) return '，即将进入成片合成';
        return `，预计还剩约 ${fmtEta(remSec)}`;
      };

      const progressTimer = setInterval(() => {
        if (Date.now() - lastProgressLogMs < 15000) return;
        const { pct, remSec } = getLiveProgress();
        const isAllDone = doneSegCount >= plan.length;
        console.log(
          `【实时进度】${pct.toFixed(1)}%（已完成 ${doneSegCount}/${plan.length} 段）${formatEtaSuffix(remSec, isAllDone)}`
        );
        lastProgressLogMs = Date.now();
      }, 5000);
      if (typeof progressTimer.unref === 'function') progressTimer.unref();

      let nextIdx = 0;
      let workerError = null;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const claimedPorts = new Set();
      // 默认由 Remotion 在真正启动 HTTP 服务时选端口，避免多个工程提前探测到同一空闲端口。
      const workerPorts = flags['base-port']===undefined ? [] : await allocateFreePorts(par.basePort, par.workers, claimedPorts);
      const runWorker = async (slot) => {
        if (slot > 0 && par.staggerMs > 0) {
          await sleep(slot * par.staggerMs);
        }
        let workerPort = workerPorts[slot];
        let workerConcurrency = par.concurrency;
        const workerTmp = path.join(segDir, `_tmp_w${slot}`);
        fs.mkdirSync(workerTmp, { recursive: true });
        // 启动前清理上次中断可能残留的孤立临时分片
        try {
          for (const ent of fs.readdirSync(workerTmp)) {
            if (ent.endsWith('.tmp') || ent.endsWith('.mp4')) {
              fs.rmSync(path.join(workerTmp, ent), { force: true });
            }
          }
        } catch {
          // ignore cleanup failures
        }

        while (!workerError) {
          const idx = nextIdx++;
          if (idx >= pending.length) break;
          const seg = pending[idx];
          const planPos = plan.findIndex((p) => p.id === seg.id) + 1;
          const stagedSegment = path.join(workerTmp, `${crypto.randomUUID()}.mp4`);
          let attempt = 0;
          const maxRetries = Math.max(par.retries, workerConcurrency > 2 ? 2 : par.retries);
          while (true) {
            attempt++;
            const windowFile = seg.preciseRange ? path.join(workerTmp,crypto.randomUUID()+'.mp4') : stagedSegment;
            const args = buildSegmentRenderArgs({ ...seg, segFile: windowFile }, {
              ...renderOptions,
              serveSource,
              concurrency: workerConcurrency,
              timeoutMs: par.timeoutMs,
              port: workerPort,
            });
            const segT0 = Date.now();
            activeFrames.set(seg.id, 0);
            console.log(
              `【渲染中】第 ${planPos}/${plan.length} 段：${segLabel(seg)}（约 ${(seg.frameCount / manifest.fps).toFixed(0)} 秒${attempt > 1 ? `，第 ${attempt - 1} 次自动重试 · 并发 ${workerConcurrency}` : ''}）...`
            );
            try {
              await spawnRemotionAsync(
                localRemotionCli,
                args,
                projectDir,
                { TEMP: workerTmp, TMP: workerTmp },
                (rendered) => {
                  const prev = activeFrames.get(seg.id) || 0;
                  const clamped = Math.min(frameWork(seg), Math.max(prev, rendered));
                  activeFrames.set(seg.id, clamped);
                },
                segHostTimeoutMs
              );
              if (seg.preciseRange) {
                spliceRenderedRange(seg,windowFile,stagedSegment,ffmpeg,ffprobe,manifest);
                fs.rmSync(windowFile,{force:true});
              }
              const rendered = probeSegmentMedia(ffprobe, stagedSegment, true);
              if (!rendered.video) {
                throw new Error(`Segment ${seg.id} has no valid video stream`);
              }
              if (rendered.decodeError) {
                throw new Error(`Segment ${seg.id} decode error: ${rendered.decodeError.split(/\r?\n/)[0]}`);
              }
              if (Number.isFinite(rendered.containerFrames) && rendered.containerFrames > 0 && rendered.frames !== rendered.containerFrames) {
                throw new Error(`Segment ${seg.id} truncated: decoded ${rendered.frames} frames != container ${rendered.containerFrames}`);
              }
              if (rendered.video.width !== manifest.width || rendered.video.height !== manifest.height) {
                throw new Error(
                  `Segment ${seg.id} dimensions mismatch: expected ${manifest.width}x${manifest.height}, found ${rendered.video.width}x${rendered.video.height}`
                );
              }
              if (!Number.isFinite(rendered.video.fps) || Math.abs(rendered.video.fps - manifest.fps) > 0.05) {
                throw new Error(
                  `Segment ${seg.id} fps mismatch: expected ${manifest.fps}, found ${rendered.video.fps ?? 'unknown'}`
                );
              }
              if (rendered.frames !== seg.frameCount) {
                throw new Error(`Segment ${seg.id} expected ${seg.frameCount} frames, found ${rendered.frames}`);
              }
              const segGlitch = assertSegmentPreCacheClean(seg, stagedSegment, ffmpeg, manifest.fps, flags, {
                colorRange: resolveVideoLumaColorRange(rendered.video),
              });
              const sha256 = sha256File(stagedSegment);
              fs.renameSync(stagedSegment, seg.segFile);
              completedMap[seg.id] = {
                fileName: seg.fileName,
                compId: manifest.compId,
                width: manifest.width,
                height: manifest.height,
                fps: manifest.fps,
                startFrame: seg.startFrame,
                endFrame: seg.endFrame,
                frameCount: seg.frameCount,
                mutedSegments,
                signature: seg.signature,
                sha256,
                flashAudit: strictFlashMode
                  ? {
                      scanned: Boolean(segGlitch),
                      passed: Boolean(segGlitch?.pass),
                      policyVersion: FLASH_AUDIT_POLICY_VERSION,
                      sha256,
                    }
                  : {
                      scanned: false,
                      passed: null,
                      policyVersion: FLASH_AUDIT_POLICY_VERSION,
                      sha256,
                      skippedReason: flags['skip-flash-scan'] ? 'skip-flash-scan' : 'allow-flash-frames',
                    },
                source: 'rendered',
                ...(incremental && { renderMs: Math.max(1, Date.now() - segT0) }),
                ...(seg.preciseRange && { renderedRange:seg.preciseRange, reusedFromSha256:seg.baseDigest }),
                provenance: { kind: 'rendered', reason: seg.renderReason },
                renderRunId,
                status: 'ready',
              };
              saveStateCheckpoint('in_progress');
              renderedProbes.set(seg.id, rendered);
              const dtSec = (Date.now() - segT0) / 1000;
              activeFrames.delete(seg.id);
              doneRenderFrames += frameWork(seg);
              doneSegCount += 1;
              const { pct, remSec } = getLiveProgress();
              const isAllDone = doneSegCount >= plan.length;
              console.log(
                `【已完成】第 ${planPos}/${plan.length} 段：${segLabel(seg)}（用时 ${fmtEta(dtSec)}）｜ 总进度 ${pct.toFixed(1)}%（${doneSegCount}/${plan.length} 段）${formatEtaSuffix(remSec, isAllDone)}`
              );
              lastProgressLogMs = Date.now();
              monitor?.record(planPos, attempt, segT0, frameWork(seg), workerConcurrency);
              break;
            } catch (err) {
              monitor?.record(planPos, attempt, segT0, frameWork(seg), workerConcurrency, err);
              if (seg.preciseRange) fs.rmSync(windowFile,{force:true});
              activeFrames.delete(seg.id);
              fs.rmSync(stagedSegment, { force: true });
              if (isDeterministicCancelRenderError(err) || /dimensions mismatch|fps mismatch/i.test(String(err?.message || err || ''))) {
                throw err;
              }
              if (attempt <= maxRetries && !workerError) {
                if (isRenderPortConflict(err)) {
                  // 探测与进程绑定之间仍可能被占用。只切换端口，保留用户的渲染并发。
                  [workerPort]=await allocateFreePorts((workerPort??par.basePort)+par.workers+attempt*4,1,claimedPorts);
                  console.warn('【端口冲突】改用空闲端口 '+workerPort+' 重试（'+attempt+'/'+maxRetries+'）');
                } else if (isOomOrConnResetError(err)) {
                  const prevConc = workerConcurrency;
                  if (workerConcurrency > 1) {
                    workerConcurrency = workerConcurrency > 3 ? Math.max(2, workerConcurrency - 2) : workerConcurrency - 1;
                  }
                  const [freshPort] = await allocateFreePorts((workerPort??par.basePort) + par.workers + attempt * 4, 1, claimedPorts);
                  workerPort = freshPort;
                  const reasonHint = /Frame Glitch Audit/i.test(String(err && err.message ? err.message : err))
                    ? '检测到单段白闪/骤黑异常（已拦截丢弃、未污染缓存）'
                    : '疑似 WebGL2/GPU 崩溃、内存或端口压力触发断连';
                  console.warn(
                    `【自动降档重试】第 ${planPos}/${plan.length} 段 ${segLabel(seg)} ${reasonHint}，已将单路并发 ${prevConc}→${workerConcurrency} 并切换空闲端口 ${workerPort}，3 秒后重渲（${attempt}/${maxRetries}）...`
                  );
                  await sleep(3000);
                } else {
                  console.warn(`【重试】第 ${planPos}/${plan.length} 段 ${segLabel(seg)} 遇到临时波动，2 秒后自动重试（${attempt}/${maxRetries}）...`);
                  await sleep(2000);
                }
              } else {
                throw err;
              }
            }
          }
        }
      };

      monitor?.phase('render');
      const workerTasks = [];
      for (let w = 0; w < par.workers; w++) {
        workerTasks.push(runWorker(w).catch((err) => { workerError ??= err; }));
      }
      try {
        await Promise.all(workerTasks);
        if (workerError) throw workerError;
      } finally {
        clearInterval(progressTimer);
        metrics.renderMs = Date.now()-renderPoolT0;
      }
    }

    monitor?.phase('stitch');
    console.log(reusableMaster ? '【复用成片】核对通过，复制成片并复检交付规格' : '【合成成片】全部分段就绪，正在拼接画面并合成音轨...');
    const segmentProbes = reusableMaster ? [] : plan.map((seg) => {
      const probe = renderedProbes.get(seg.id) ?? probeSegmentMedia(ffprobe, seg.segFile, true);
      if (!probe.video) {
        throw new Error(`Segment ${seg.id} has no valid video stream`);
      }
      if (probe.decodeError) {
        throw new Error(`Segment ${seg.id} decode error: ${probe.decodeError.split(/\r?\n/)[0]}`);
      }
      if (Number.isFinite(probe.containerFrames) && probe.containerFrames > 0 && probe.frames !== probe.containerFrames) {
        throw new Error(`Segment ${seg.id} truncated: decoded ${probe.frames} frames != container ${probe.containerFrames}`);
      }
      if (probe.video.width !== manifest.width || probe.video.height !== manifest.height) {
        throw new Error(
          `Segment ${seg.id} dimensions mismatch: expected ${manifest.width}x${manifest.height}, found ${probe.video.width}x${probe.video.height}`
        );
      }
      if (!Number.isFinite(probe.video.fps) || Math.abs(probe.video.fps - manifest.fps) > 0.05) {
        throw new Error(
          `Segment ${seg.id} fps mismatch: expected ${manifest.fps}, found ${probe.video.fps ?? 'unknown'}`
        );
      }
      if (probe.frames !== seg.frameCount) {
        throw new Error(`Segment ${seg.id} expected ${seg.frameCount} frames, found ${probe.frames}`);
      }
      return probe;
    });
    const segmentSources = plan.map((seg) => completedMap[seg.id]?.source || 'rendered');
    if (incremental) {
      const verifyStart = Date.now();
      try {
        if (pending.length) pack.validate(bundleRecord);
        const fresh = resolveRenderManifest(projectDir, compId, flags, {requireContinuousShots:true});
        if (!fresh || fresh.assetHash !== manifest.assetHash || fresh.propsHash !== manifest.propsHash ||
            smart.visualInputs(images,fresh) !== visualHash ||
            smart.bundleEnvironment(projectDir,sha256File)!==renderCacheKey.environment) {
          throw new Error('智能渲染期间工程输入已变化，停止合成，请重新生成计划');
        }
      } catch (error) {
        saveStateCheckpoint('failed');
        throw error;
      }
      metrics.verifyMs += Date.now()-verifyStart;
    }
    const stitchStart=Date.now();
    if (reusableMaster) {
      fs.copyFileSync(reusableMaster.file,finalOut,fs.constants.COPYFILE_EXCL);
      if (sha256File(finalOut)!==reusableMaster.digest) throw new Error('复制期间成片变化，已停止交付');
    } else assembleSegmentOutput({
      plan,
      manifest,
      segmentProbes,
      segmentSources,
      ffmpeg,
      ffprobe,
      finalOut,
      audioMuxPath,
      bitrate,
      audioBitrate,
      mutedSegments,
      allowShortAudio: Boolean(flags['allow-short-audio']),
    });
    if (incremental) {
      if (smart.onPlan) {
        metrics.reusedMaster=!!reusableMaster;
        metrics.copyMs=reusableMaster ? Date.now()-stitchStart : 0;
      }
      metrics.stitchMs=reusableMaster ? 0 : Date.now()-stitchStart;
      timing={...metrics,totalMs:Date.now()-runStarted,renderFrames:actualPlan.renderFrames,
        reusedFrames:actualPlan.reusedFrames,bundle:pack.plan};
    }
    const mediaSha256=sha256File(finalOut);
    if (platformAudit) platformAudit.videoSha256=mediaSha256;
    saveStateCheckpoint('completed');
    markSegMasterState('completed', mediaSha256);
    if (timing) {
      smart.reportBundle(timing.bundle,timing);
      smart.onTiming?.(timing);
    }
    } catch (err) {
      markSegMasterState('failed');
      throw err;
    }
    const totalSec = (Date.now() - t0) / 1000;
    console.log(`【全部完成】成片已导出：${finalOut}（总耗时 ${fmtEta(totalSec)}）`);
    console.log(`SEGMENTS_RENDER_OK=1 (${finalOut}, total=${totalSec.toFixed(1)}s, workers=${par.workers}, rendered=${pending.length}, reused=${reusedCount})`);
    return 0;
  })();
}

function makeProjectChoicesTsContent(currentProps) {
  const resolvedPropsJson = JSON.stringify(isChoiceRecord(currentProps) ? currentProps : {}, null, 2);
  return [
    "import type { MainCompositionProps } from './timeline';",
    '',
    '/**',
    ' * 由 scripts/qa-gate-runner.mjs choice apply / rollback 自动同步的已拍板定稿覆写：',
    ' * 使 npm run studio、裸调 remotion render 与 qa-gate-runner.mjs 始终读取同一份配置。',
    ' */',
    `export const SAVED_CHOICE_PROPS: Partial<MainCompositionProps> = ${resolvedPropsJson} as Partial<MainCompositionProps>;`,
    '',
  ].join('\n');
}

function isManagedProjectChoicesTs(bytes) {
  const template = makeProjectChoicesTsContent({}).trim();
  const objectStart = template.lastIndexOf('{}');
  const prefix = template.slice(0, objectStart);
  const suffix = template.slice(objectStart + 2);
  const source = bytes.toString('utf8').replace(/\r\n/g, '\n').trim();
  // New scaffolds omit the generated type assertion until the first choice.
  if (source === prefix + '{};') return true;
  if (!source.startsWith(prefix) || !source.endsWith(suffix)) return false;
  try {
    return isChoiceRecord(JSON.parse(source.slice(prefix.length, -suffix.length)));
  } catch {
    return false;
  }
}

function runRenderMaster(compId, projectDir, flags, monitor = null) {
  if (flags.crf !== undefined) {
    console.error('[FAIL] Forbidden --crf flag: disables GPU hardware acceleration in Remotion H.264 render.');
    return 1;
  }
  const parsedOnlyScenes = parseOnlyScenesFlag(flags);
  if (!parsedOnlyScenes.ok) {
    console.error(`[FAIL] ${parsedOnlyScenes.error}`);
    return 1;
  }
  const parsedInvalidTrans = parseInvalidateTransitionsFlag(flags);
  if (!parsedInvalidTrans.ok) {
    console.error(`[FAIL] ${parsedInvalidTrans.error}`);
    return 1;
  }
  if (parsedOnlyScenes.scenes.length > 0) {
    console.error('[FAIL] --only-scenes is only supported by render-segments, not single-pass render.');
    return 1;
  }
  if (parsedInvalidTrans.times.length > 0) {
    console.error('[FAIL] --invalidate-transitions is only supported by render-segments, not single-pass render.');
    return 1;
  }
  if (flags['patch-from'] !== undefined && flags['patch-from'] !== false) {
    console.error('[FAIL] --patch-from is only supported by render-segments, not single-pass render.');
    return 1;
  }
  const glChk = resolveValidatedGlBackend(flags, process.env, process.platform);
  if (!glChk.ok) {
    console.error(`[FAIL] ${glChk.error}`);
    return 1;
  }
  for (const k of ['out', 'props', 'comp', 'ffmpeg-bin', 'ffprobe-bin']) {
    const chk = validateNonEmptyStringFlag(flags, k);
    if (!chk.ok) {
      console.error(`[FAIL] ${chk.error}`);
      return 1;
    }
  }
  const resolvedComp = compId && !String(compId).startsWith('--')
    ? compId
    : (typeof flags.comp === 'string' ? flags.comp : 'MainComposition');
  const manifest = resolveRenderManifest(projectDir, resolvedComp, flags);
  if (!manifest && fs.existsSync(path.join(projectDir, 'src', 'data', 'timeline.ts'))) {
    console.error(`[FAIL] Unable to resolve manifest for '${resolvedComp}' in ${projectDir}`);
    return 1;
  }
  const rawFlagFps = flags.fps !== undefined ? parseStrictFiniteFlag(flags.fps) : NaN;
  if (flags.fps !== undefined && (!Number.isFinite(rawFlagFps) || rawFlagFps <= 0)) {
    console.error(`[FAIL] Invalid --fps '${flags.fps}': expected a positive finite number`);
    return 1;
  }
  const hasFpsOverride = flags.fps !== undefined || Boolean(manifest && Math.abs(manifest.fps - manifest.timelineFps) > 1e-6);
  if (hasFpsOverride && !checkRemotionCliMinVersionForFpsOverride(projectDir, 'render')) {
    return 1;
  }
  const entry = manifest ? manifest.entry : resolveProjectEntryInfo(projectDir, flags).entryRel;
  const outPath = typeof flags.out === 'string'
    ? path.resolve(flags.out.trim())
    : path.join(projectDir, 'out', 'output.mp4');
  const safeMasterOut = assertSafeProjectOutputPath(projectDir, outPath, 'render --out', {
    requireVideoExt: true, flags, sidecars: manifest ? [...masterStateOutputs(outPath), path.join(path.dirname(outPath), 'render_manifest.json')] : [],
  });
  if (!safeMasterOut.ok) {
    console.error(`[FAIL] ${safeMasterOut.error}`);
    return 1;
  }
  const bitrate = typeof flags['video-bitrate'] === 'string' ? flags['video-bitrate'] : '12M';
  const audioBitrate = typeof flags['audio-bitrate'] === 'string' ? flags['audio-bitrate'] : '256k';
  let masterPar;
  let explicitPort = null;
  try {
    masterPar = resolveParallelSegmentOptions(
      { workers: 1, concurrency: flags.concurrency, timeout: flags.timeout ?? '180000' },
      1
    );
    explicitPort = parseOptionalSinglePort(flags);
  } catch (err) {
    console.error(`[FAIL] ${err.message || err}`);
    return 1;
  }
  const concurrency = String(masterPar.concurrency);
  monitor?.plan(1, masterPar.concurrency, 1, 1);
  const glBackend = glChk.gl;

  const mutedMaster = parseBoolFlag(flags.muted) ?? Boolean(flags.muted);
  const args = [
    'render',
    entry,
    resolvedComp,
    outPath,
    '--codec=h264',
    `--video-bitrate=${bitrate}`,
    '--pixel-format=yuv420p',
    '--hardware-acceleration=if-possible',
    `--concurrency=${concurrency}`,
    `--timeout=${masterPar.timeoutMs}`,
  ];
  appendRemotionAudioFlags(args, { muted: mutedMaster, audioBitrate });
  if (explicitPort !== null) {
    args.push(`--port=${explicitPort}`);
  }
  if (hasFpsOverride) {
    const overrideFps = manifest ? manifest.fps : rawFlagFps;
    args.push(`--fps=${overrideFps}`);
    if (manifest) {
      args.push(`--duration=${manifest.durationInFrames}`);
    }
  }
  if (glBackend) args.push(`--gl=${glBackend}`);
  const masterBrowser = resolveSystemBrowser(flags);
  if (masterBrowser) {
    args.push(`--browser-executable=${masterBrowser.executable}`, `--chrome-mode=${masterBrowser.chromeMode}`);
  }
  if (manifest) {
    args.push(`--props=${JSON.stringify(manifest.effectiveProps)}`);
  }

  if (manifest) {
    console.log(
      `[Render] ${resolvedComp} | ${manifest.width}x${manifest.height} @ ${manifest.fps}fps | showCredit=${manifest.showCredit} | ${manifest.totalDurationSec}s (${manifest.durationInFrames} frames) -> ${outPath}`
    );
  } else {
    console.log(`[Render] ${resolvedComp} -> ${outPath}`);
  }
  if (flags['dry-run']) {
    console.log(`RENDER_DRY_RUN_FRAMES=${manifest ? manifest.durationInFrames : 0}`);
    console.log(`RENDER_DRY_RUN_PROPS=${JSON.stringify(manifest ? manifest.effectiveProps : {})}`);
    console.log(`RENDER_DRY_RUN_ARGS=${args.join(' ')}`);
    console.log('RENDER_DRY_RUN_OK=1');
    return 0;
  }

  const finalOutPath = outPath;
  const tmpOutPath = path.join(path.dirname(finalOutPath), `.tmp_${path.basename(finalOutPath)}.${process.pid}.mp4`);
  fs.mkdirSync(path.dirname(finalOutPath), { recursive: true });
  args[3] = tmpOutPath;
  const localRemotionCli = resolveRemotionCli(projectDir);
  const { spawnArgs, cleanup } = prepareSpawnArgsWithTempPropsFile(args);
  const hostTimeoutMs = resolveProcessTimeoutMs(flags, 2_700_000);
  const masterRenderRunId = manifest ? crypto.randomUUID() : null;
  const markMasterState = (status, sha256 = null) => {
    if (!manifest) return;
    writeMasterRenderStateEntry(finalOutPath, {
      renderRunId: masterRenderRunId,
      compId: manifest.compId,
      entry: manifest.entry,
      entryHash: manifest.entryHash,
      width: manifest.width,
      height: manifest.height,
      fps: manifest.fps,
      durationInFrames: manifest.durationInFrames,
      propsHash: manifest.propsHash,
      assetHash: manifest.assetHash,
      status,
      sha256,
    });
  };
  installProcessCleanupHandlers();
  activeTempFiles.add(tmpOutPath);
  return (async () => {
    markMasterState('in_progress');
    try {
      try {
        monitor?.phase('render');
        await runRemotionInheritAsync(localRemotionCli, spawnArgs, projectDir, hostTimeoutMs, monitor);
        monitor?.phase('verify');
      } finally {
        cleanup();
      }
      const tmpStat = fs.statSync(tmpOutPath, { throwIfNoEntry: false });
      if (!tmpStat || !tmpStat.isFile() || tmpStat.size <= 0) {
        fs.rmSync(tmpOutPath, { force: true });
        markMasterState('failed');
        console.error(`[FAIL] Master render exited 0 without producing a non-empty output file: ${finalOutPath}`);
        return 1;
      }
      const ffprobe = resolveFfprobeBin(projectDir, flags);
      if (!ffprobe) {
        fs.rmSync(tmpOutPath, { force: true });
        markMasterState('failed');
        console.error('[FAIL] Master render output verification requires ffprobe (existing output preserved).');
        return 1;
      }
      let outProbe;
      try {
        outProbe = probeSegmentMedia(ffprobe, tmpOutPath, true);
      } catch (err) {
        fs.rmSync(tmpOutPath, { force: true });
        markMasterState('failed');
        console.error(`[FAIL] Master output ffprobe verification failed: ${err?.message || err}`);
        return 1;
      }
      if (!outProbe.video || !(outProbe.video.width > 0) || !(outProbe.video.height > 0)) {
        fs.rmSync(tmpOutPath, { force: true });
        markMasterState('failed');
        console.error('[FAIL] Master output has no valid video stream');
        return 1;
      }
      if (outProbe.decodeError) {
        fs.rmSync(tmpOutPath, { force: true });
        markMasterState('failed');
        console.error(`[FAIL] Master output decode error: ${outProbe.decodeError.split(/\r?\n/)[0]}`);
        return 1;
      }
      if (!Number.isFinite(outProbe.frames) || outProbe.frames <= 0) {
        fs.rmSync(tmpOutPath, { force: true });
        markMasterState('failed');
        console.error(`[FAIL] Master output decoded zero video frames (${outProbe.frames ?? 0})`);
        return 1;
      }
      if (Number.isFinite(outProbe.containerFrames) && outProbe.containerFrames > 0 && outProbe.frames !== outProbe.containerFrames) {
        fs.rmSync(tmpOutPath, { force: true });
        markMasterState('failed');
        console.error(`[FAIL] Master output truncated/corrupted: decoded ${outProbe.frames} frames != container ${outProbe.containerFrames}`);
        return 1;
      }
      const outFps = outProbe.video.fps;
      if (Number.isFinite(outFps) && outFps > 0) {
        const outDecodedDur = outProbe.frames / outFps;
        const outDurTol = Math.max(0.15, 3 / outFps);
        const outShortTol = Math.max(0.08, 2 / outFps);
        const refVideoDur = Number.isFinite(outProbe.video.duration) && outProbe.video.duration > 0
          ? outProbe.video.duration
          : outDecodedDur;
        if (Math.abs(outDecodedDur - refVideoDur) > outDurTol) {
          fs.rmSync(tmpOutPath, { force: true });
          markMasterState('failed');
          console.error(`[FAIL] Master output decoded duration mismatch: ${outDecodedDur.toFixed(3)}s vs stream ${refVideoDur.toFixed(3)}s`);
          return 1;
        }
        if (Number.isFinite(outProbe.formatDuration) && outProbe.formatDuration > 0 && Math.abs(outDecodedDur - outProbe.formatDuration) > outDurTol) {
          fs.rmSync(tmpOutPath, { force: true });
          markMasterState('failed');
          console.error(`[FAIL] Master output container duration mismatch: decoded ${outDecodedDur.toFixed(3)}s vs container ${outProbe.formatDuration.toFixed(3)}s`);
          return 1;
        }
        if (mutedMaster && (outProbe.audio || (Array.isArray(outProbe.audioStreams) && outProbe.audioStreams.length > 0))) {
          fs.rmSync(tmpOutPath, { force: true });
          markMasterState('failed');
          console.error('[FAIL] Master output contains audio stream despite --muted');
          return 1;
        }
        if (outProbe.audio || (Array.isArray(outProbe.audioStreams) && outProbe.audioStreams.length > 0)) {
          const audioTimingChk = validateMediaAudioStreamsTiming(ffprobe, tmpOutPath, outProbe, {
            expectedVideoDurSec: refVideoDur,
            fps: outFps,
            allowShortAudio: Boolean(flags['allow-short-audio']),
            allowAudioOffset: Boolean(flags['allow-audio-offset']),
            label: 'Master output',
          });
          if (!audioTimingChk.ok) {
            fs.rmSync(tmpOutPath, { force: true });
            markMasterState('failed');
            console.error(`[FAIL] ${audioTimingChk.error}`);
            return 1;
          }
        }
      }
      if (manifest) {
        if (outProbe.video.width !== manifest.width || outProbe.video.height !== manifest.height) {
          fs.rmSync(tmpOutPath, { force: true });
          markMasterState('failed');
          console.error(
            `[FAIL] Master output dimensions mismatch: expected ${manifest.width}x${manifest.height}, found ${outProbe.video.width}x${outProbe.video.height}`
          );
          return 1;
        }
        if (outProbe.frames !== manifest.durationInFrames) {
          fs.rmSync(tmpOutPath, { force: true });
          markMasterState('failed');
          console.error(`[FAIL] Master output frame count mismatch: expected ${manifest.durationInFrames}, found ${outProbe.frames}`);
          return 1;
        }
        if (!Number.isFinite(outProbe.video?.fps) || Math.abs(outProbe.video.fps - manifest.fps) > 0.01) {
          fs.rmSync(tmpOutPath, { force: true });
          markMasterState('failed');
          console.error(`[FAIL] Master output fps mismatch: expected ${manifest.fps}, found ${outProbe.video?.fps ?? 'unknown'}`);
          return 1;
        }
        const expectedVideoSec = manifest.durationInFrames / manifest.fps;
        const videoDurTol = Math.max(0.05, 1.5 / manifest.fps);
        if (!Number.isFinite(outProbe.video?.duration) || Math.abs(outProbe.video.duration - expectedVideoSec) > videoDurTol) {
          fs.rmSync(tmpOutPath, { force: true });
          markMasterState('failed');
          console.error(`[FAIL] Master output duration mismatch: expected ${expectedVideoSec.toFixed(3)}s, found ${outProbe.video?.duration ?? 'missing'}s`);
          return 1;
        }
      }
      fs.renameSync(tmpOutPath, finalOutPath);
      markMasterState('completed', sha256File(finalOutPath));
      if (manifest) {
        fs.writeFileSync(path.join(path.dirname(finalOutPath), 'render_manifest.json'), JSON.stringify(sanitizeRenderManifest(manifest), null, 2) + '\n', 'utf8');
      }
      console.log('MASTER_RENDER_OK=1');
      return 0;
    } catch (err) {
      fs.rmSync(tmpOutPath, { force: true });
      markMasterState('failed');
      throw err;
    } finally {
      fs.rmSync(tmpOutPath, { force: true });
      activeTempFiles.delete(tmpOutPath);
    }
  })();
}

function sceneChoiceSliceKey(propsObj, sid) {
  return JSON.stringify({
    v: propsObj?.sceneVariants?.[sid] ?? null,
    o: propsObj?.sceneOverrides?.[sid] ?? null,
  });
}

function runChoiceCommand(subCmd, arg, projectDir, flags) {
  const timeline = stripTsAndRunTimeline(projectDir);
  if (!timeline) {
    console.error(`[FAIL] Missing src/data/timeline.ts in ${projectDir}`);
    return 1;
  }
  const sceneIds = (timeline.scenes || []).map((s) => s.id);
  const baseDefaults = timeline.defaultProps || {};
  const loaded = loadProjectChoices(projectDir);
  let state = loaded || {
    version: resolveRuntimePluginVersion(),
    revision: 0,
    current: {},
    history: [],
    feedbackLog: [],
    updatedAtIso: new Date().toISOString(),
  };

  if (!subCmd || subCmd === 'show') {
    const effective = {
      ...baseDefaults,
      ...(state.current || {}),
      sceneVariants: { ...(baseDefaults.sceneVariants || {}), ...(state.current?.sceneVariants || {}) },
      sceneOverrides: mergeSceneOverridesNode(baseDefaults.sceneOverrides, state.current?.sceneOverrides),
    };
    console.log(`[Choice] revision=R${state.revision} current=${JSON.stringify(state.current)} effective=${JSON.stringify(effective)} feedbackCount=${(state.feedbackLog || []).length}`);
    console.log('CHOICE_STATE_OK=1');
    return 0;
  }

  if (subCmd === 'apply') {
    const rawInput = arg || (typeof flags.spec === 'string' ? flags.spec : '');
    if (!rawInput) {
      console.error('Usage: node qa-gate-runner.mjs choice apply "<B+C|act-1=B,fontPreset=brush-monument,fidelity=sculptural,credit=on,creditText=\\"...\\",sub=132|json>" [--note <text>] [--project <dir>]');
      return 1;
    }
    const parsed = parseChoiceShorthandNode(rawInput, sceneIds);
    if (parsed.errors.length > 0 || !hasParsedChoiceChanges(parsed)) {
      console.error(`[FAIL] Invalid choice specification: ${parsed.errors.join('; ') || 'no recognized options'}`);
      return 1;
    }

    const isUntouchedSeed = Number(state.revision || 0) === 0 &&
      Object.keys(state.current || {}).length === 0 &&
      (state.history || []).length === 0;
    const snapBase = isUntouchedSeed ? baseDefaults : (state.current || {});
    const snap = JSON.parse(JSON.stringify(snapBase));
    state.history = [...(state.history || []), { revision: state.revision, savedAtIso: new Date().toISOString(), note: flags.note || rawInput, current: snap }];
    const nextCur = JSON.parse(JSON.stringify(snapBase));
    if (parsed.variant !== undefined) nextCur.variant = parsed.variant;
    if (parsed.fidelity !== undefined) nextCur.fidelity = parsed.fidelity;
    if (parsed.fontPreset !== undefined) nextCur.fontPreset = parsed.fontPreset;
    if (parsed.creditText !== undefined) nextCur.creditText = parsed.creditText;
    if (parsed.previewQuality !== undefined) nextCur.previewQuality = parsed.previewQuality;
    if (parsed.showCredit !== undefined) nextCur.showCredit = parsed.showCredit;
    if (parsed.subtitleBottomPx !== undefined) nextCur.subtitleBottomPx = parsed.subtitleBottomPx;
    if (Object.keys(parsed.sceneOverrides).length > 0) {
      nextCur.sceneOverrides = mergeSceneOverridesNode(nextCur.sceneOverrides, parsed.sceneOverrides);
    }
    if (Object.keys(parsed.sceneVariants).length > 0) {
      nextCur.sceneVariants = { ...(nextCur.sceneVariants || {}), ...parsed.sceneVariants };
      if (nextCur.sceneOverrides && typeof nextCur.sceneOverrides === 'object') {
        for (const sid of Object.keys(parsed.sceneVariants)) {
          if (parsed.sceneOverrides?.[sid]?.variant !== undefined) continue;
          const existingOv = nextCur.sceneOverrides[sid];
          if (existingOv && typeof existingOv === 'object' && 'variant' in existingOv) {
            const cleaned = { ...existingOv };
            delete cleaned.variant;
            if (Object.keys(cleaned).length === 0) {
              delete nextCur.sceneOverrides[sid];
            } else {
              nextCur.sceneOverrides[sid] = cleaned;
            }
          }
        }
        if (Object.keys(nextCur.sceneOverrides).length === 0) {
          delete nextCur.sceneOverrides;
        }
      }
    }
    state.version = resolveRuntimePluginVersion();
    delete state.rollbackCursor;
    delete state.sceneRollbackCursors;
    state.current = nextCur;
    state.revision = Number(state.revision || 0) + 1;
    state.updatedAtIso = new Date().toISOString();
    saveProjectChoices(projectDir, state, { syncStudio: true });
    console.log(`[Choice] Applied R${state.revision}: ${JSON.stringify(state.current)}`);
    console.log(`CHOICE_APPLIED_OK=1 (revision=R${state.revision})`);
    return 0;
  }

  if (subCmd === 'rollback') {
    if (flags.scene !== undefined && (typeof flags.scene !== 'string' || !flags.scene.trim())) {
      console.error('[FAIL] --scene requires a scene ID. Omit --scene for full rollback.');
      return 1;
    }
    const hist = state.history || [];
    if (hist.length === 0) {
      console.error('[FAIL] No previous choice history available to rollback');
      return 1;
    }
    const targetScene = typeof flags.scene === 'string' ? flags.scene.trim() : null;
    if (targetScene) {
      if (sceneIds.length > 0 && !sceneIds.includes(targetScene)) {
        console.error(`[FAIL] Unknown scene '${targetScene}' (available: ${sceneIds.join(', ')})`);
        return 1;
      }
      const curKey = sceneChoiceSliceKey(state.current, targetScene);
      const startIdx =
        typeof state.sceneRollbackCursors?.[targetScene] === 'number'
          ? state.sceneRollbackCursors[targetScene] - 1
          : hist.length - 1;
      let matchedEntry = null;
      let matchedIdx = -1;
      for (let i = Math.min(startIdx, hist.length - 1); i >= 0; i--) {
        if (hist[i]?.note === `rollback:${targetScene}`) continue;
        if (sceneChoiceSliceKey(hist[i]?.current, targetScene) !== curKey) {
          matchedEntry = hist[i];
          matchedIdx = i;
          break;
        }
      }
      if (!matchedEntry) {
        console.error(`[FAIL] No prior change found in history for scene '${targetScene}' to rollback`);
        return 1;
      }
      const preSnap = JSON.parse(JSON.stringify(state.current || {}));
      state.history = [...hist, { revision: state.revision, savedAtIso: new Date().toISOString(), note: `rollback:${targetScene}`, current: preSnap }];
      const prevSv = matchedEntry.current?.sceneVariants?.[targetScene];
      const prevSo = matchedEntry.current?.sceneOverrides?.[targetScene];
      state.current.sceneVariants = { ...(state.current.sceneVariants || {}) };
      if (prevSv === undefined) delete state.current.sceneVariants[targetScene];
      else state.current.sceneVariants[targetScene] = prevSv;
      state.current.sceneOverrides = { ...(state.current.sceneOverrides || {}) };
      if (prevSo === undefined) delete state.current.sceneOverrides[targetScene];
      else state.current.sceneOverrides[targetScene] = JSON.parse(JSON.stringify(prevSo));
      state.sceneRollbackCursors = { ...(state.sceneRollbackCursors || {}), [targetScene]: matchedIdx };
    } else {
      const curStr = JSON.stringify(state.current || {});
      const startIdx =
        typeof state.rollbackCursor === 'number' ? state.rollbackCursor - 1 : hist.length - 1;
      let matchedEntry = null;
      let matchedIdx = -1;
      for (let i = Math.min(startIdx, hist.length - 1); i >= 0; i--) {
        if (hist[i]?.note === 'rollback:full') continue;
        if (JSON.stringify(hist[i]?.current || {}) !== curStr) {
          matchedEntry = hist[i];
          matchedIdx = i;
          break;
        }
      }
      if (!matchedEntry) {
        console.error('[FAIL] No distinct prior revision available to rollback');
        return 1;
      }
      const preSnap = JSON.parse(JSON.stringify(state.current || {}));
      state.history = [...hist, { revision: state.revision, savedAtIso: new Date().toISOString(), note: 'rollback:full', current: preSnap }];
      state.current = JSON.parse(JSON.stringify(matchedEntry.current || {}));
      state.rollbackCursor = matchedIdx;
    }
    state.version = resolveRuntimePluginVersion();
    state.revision = Number(state.revision || 0) + 1;
    state.updatedAtIso = new Date().toISOString();
    saveProjectChoices(projectDir, state, { syncStudio: true });
    console.log(`[Choice] Rolled back (${targetScene || 'full'}) -> R${state.revision}`);
    console.log(`CHOICE_ROLLBACK_OK=1 (revision=R${state.revision})`);
    return 0;
  }

  console.error(`Unknown choice subcommand '${subCmd}'. Use show | apply | rollback.`);
  return 1;
}

function computePreviewMediaHash(entryName, compId, startFrame, endFrame, fps, scale, nthInt, manifest, entryHash = manifest?.entryHash ?? null) {
  return crypto.createHash('sha256').update(JSON.stringify({
    entry: entryName,
    entryHash: entryHash ?? null,
    compId,
    startFrame,
    endFrame,
    fps,
    scale,
    everyNthFrame: nthInt,
    propsHash: manifest?.propsHash,
    assetHash: manifest?.assetHash,
  })).digest('hex').slice(0, 12);
}

function readVerifiedPreviewSidecar(mp4Abs) {
  const metaPath = `${mp4Abs}.meta.json`;
  if (!fs.statSync(metaPath, { throwIfNoEntry: false })?.isFile()) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8').replace(/^\uFEFF/, ''));
    if (!isPlainJsonObject(parsed)) return null;
    if (typeof parsed.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(parsed.sha256)) return null;
    if (sha256File(mp4Abs) !== parsed.sha256.toLowerCase()) return null;
    return parsed;
  } catch {
    return null;
  }
}

function previewSidecarMatchesContext(meta, ctx) {
  if (!meta) return false;
  if (meta.compId !== ctx.compId) return false;
  if (meta.entry !== ctx.entryName) return false;
  if ((meta.entryHash ?? null) !== (ctx.entryHash ?? null)) return false;
  if ((meta.assetHash ?? null) !== (ctx.manifest?.assetHash ?? null)) return false;
  if ((meta.propsHash ?? null) !== (ctx.manifest?.propsHash ?? null)) return false;
  if (!Number.isFinite(Number(meta.startSec)) || Math.abs(Number(meta.startSec) - ctx.displayStart) > 1e-4) return false;
  if (!Number.isFinite(Number(meta.endSec)) || Math.abs(Number(meta.endSec) - ctx.displayEnd) > 1e-4) return false;
  if (ctx.flags.fps !== undefined) {
    const reqFps = Number(ctx.flags.fps);
    if (!Number.isFinite(reqFps) || Math.abs(Number(meta.fps) - reqFps) > 1e-4) return false;
  }
  if (ctx.flags.scale !== undefined) {
    if (Math.abs(Number(meta.scale) - ctx.scale) > 1e-6) return false;
  }
  if (ctx.flags['every-nth-frame'] !== undefined) {
    if (Number(meta.everyNthFrame) !== ctx.nthInt) return false;
  }
  return true;
}

function findMatchingArchivedPreviewFile(projectDir, compId, manifest, startSec, endSec, flags = {}) {
  const searchDirs = [
    path.join(projectDir, 'out', '.previews'),
    path.join(projectDir, 'scratch'),
  ].filter((d) => fs.existsSync(d));
  if (searchDirs.length === 0) return null;
  const scale = flags.scale !== undefined ? Number(flags.scale) : 0.5;
  const nth = flags['every-nth-frame'] !== undefined ? Number(flags['every-nth-frame']) : 2;
  if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(nth) || nth < 1) return null;
  const nthInt = Math.max(1, Math.round(nth));
  const fps = manifest.fps;
  const startFrame = firstFrameAtOrAfter(startSec, fps);
  const endFrame = Math.min(manifest.lastFrame, firstFrameAtOrAfter(endSec, fps) - 1);
  if (startFrame > endFrame) return null;
  const entryInfo = resolveProjectEntryInfo(projectDir, flags);
  const entryName = manifest?.entry || entryInfo.entryRel;
  const entryHash = manifest?.entryHash ?? entryInfo.entryHash ?? null;
  const displayStart = Number(startSec.toFixed(4));
  const displayEnd = Number(endSec.toFixed(4));
  const dirEntries = [];
  for (const dir of searchDirs) {
    try {
      for (const name of fs.readdirSync(dir)) {
        dirEntries.push({ dir, name });
      }
    } catch {
      // ignore unreadable directory
    }
  }
  if (dirEntries.length === 0) return null;

  const ctx = { compId, entryName, entryHash, manifest, displayStart, displayEnd, flags, scale, nthInt };
  const prefix = `preview_${compId}_`;
  const nthCandidates = flags['every-nth-frame'] !== undefined ? [nthInt] : [nthInt, nthInt === 2 ? 1 : 2];
  for (const candNth of nthCandidates) {
    const expectedHash = computePreviewMediaHash(entryName, compId, startFrame, endFrame, fps, scale, candNth, manifest, entryHash);
    const suffix = `_${expectedHash}.mp4`;
    const hit = dirEntries.find(({ name }) => name.startsWith(prefix) && name.endsWith(suffix));
    if (hit) {
      const abs = path.join(hit.dir, hit.name);
      if (fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) {
        const metaExists = fs.statSync(`${abs}.meta.json`, { throwIfNoEntry: false })?.isFile();
        if (!metaExists) return abs;
        const sidecar = readVerifiedPreviewSidecar(abs);
        if (previewSidecarMatchesContext(sidecar, { ...ctx, nthInt: candNth })) return abs;
      }
    }
  }

  if (!flags['preview-file']) {
    const escComp = compId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escRange = `${displayStart}s_${displayEnd}s`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rangeRe = new RegExp(`^preview_${escComp}_(?:.+_)?${escRange}_[0-9a-f]{8,16}\\.mp4$`);
    const candidates = dirEntries
      .filter(({ name }) => rangeRe.test(name))
      .map(({ dir, name }) => {
        const abs = path.join(dir, name);
        const st = fs.statSync(abs, { throwIfNoEntry: false });
        if (!st?.isFile()) return null;
        const sidecar = readVerifiedPreviewSidecar(abs);
        if (!previewSidecarMatchesContext(sidecar, ctx)) return null;
        return { abs, mtimeMs: st.mtimeMs };
      })
      .filter(Boolean)
      .sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.abs.localeCompare(b.abs));
    if (candidates.length > 0) return candidates[0].abs;
  }
  return null;
}

function replayFeedback(projectDir, flags, savedChoices) {
  for (const k of ['comp', 'entry', 'out', 'props', 'ffmpeg-bin', 'ffprobe-bin']) {
    const chk = validateNonEmptyStringFlag(flags, k);
    if (!chk.ok) {
      console.error(`[FAIL] ${chk.error}`);
      return 1;
    }
  }
  const number = typeof flags.replay === 'string' && /^[1-9][0-9]*$/.test(flags.replay)
    ? Number(flags.replay)
    : NaN;
  const entry = Number.isSafeInteger(number) ? savedChoices?.feedbackLog?.[number - 1] : null;
  if (!entry || typeof entry.previewRange !== 'string') {
    console.error('[FAIL] Pass an existing feedback number to --replay.');
    return 1;
  }
  const isLive = Boolean(flags.live);
  if (!isLive && entry.previewProps !== undefined &&
      (!entry.previewProps || typeof entry.previewProps !== 'object' || Array.isArray(entry.previewProps))) {
    console.error('[FAIL] Feedback preview snapshot is invalid.');
    return 1;
  }

  const compId = entry.compId ?? (typeof flags.comp === 'string' ? flags.comp : 'MainComposition');
  const previewFlags = {};
  for (const key of ['out', 'dry-run', 'scale', 'every-nth-frame', 'fps', 'gl', 'entry', 'concurrency', 'port', 'timeout']) {
    if (flags[key] !== undefined) previewFlags[key] = flags[key];
  }
  if (previewFlags.entry === undefined && typeof entry.entry === 'string' && entry.entry.trim().length > 0) {
    previewFlags.entry = entry.entry;
  }
  if (flags.scale === undefined && entry.previewScale !== undefined) {
    previewFlags.scale = entry.previewScale;
  }
  if (flags['every-nth-frame'] === undefined && entry.previewEveryNthFrame !== undefined) {
    previewFlags['every-nth-frame'] = entry.previewEveryNthFrame;
  }

  if (isLive) {
    const liveManifest = resolveRenderManifest(projectDir, compId, previewFlags, { savedChoices });
    if (!liveManifest) {
      console.error('[FAIL] Cannot replay feedback without src/data/timeline.ts.');
      return 1;
    }
    console.log(`[Feedback Replay --live] #${number} -> ${compId} @ ${liveManifest.fps}fps (propsHash=${liveManifest.propsHash?.slice(0, 8) || 'n/a'})`);
    return runPreview(compId, entry.previewRange, projectDir, previewFlags, liveManifest);
  }

  if (!entry.previewProps && entry.reviewedProps) {
    previewFlags.props = JSON.stringify(entry.reviewedProps);
  }
  if (!entry.previewProps) {
    console.warn('[WARN] This older feedback has no saved preview snapshot. Replaying with the available choices and review overrides.');
  }
  const baseManifest = resolveRenderManifest(
    projectDir,
    compId,
    previewFlags.fps !== undefined ? previewFlags : { ...previewFlags, fps: undefined },
    { savedChoices, reviewedProps: entry.previewProps }
  );
  if (!baseManifest) {
    console.error('[FAIL] Cannot replay feedback without src/data/timeline.ts.');
    return 1;
  }
  const savedPreviewFps = Number(entry.previewFps);
  const shouldApplySavedFps =
    flags.fps === undefined &&
    Number.isFinite(savedPreviewFps) &&
    savedPreviewFps > 0 &&
    (Math.abs(savedPreviewFps - baseManifest.fps) > 1e-6 || Math.abs(savedPreviewFps - baseManifest.timelineFps) > 1e-6);
  if (shouldApplySavedFps) {
    previewFlags.fps = savedPreviewFps;
  }
  const manifest = shouldApplySavedFps
    ? resolveRenderManifest(projectDir, compId, previewFlags, { savedChoices, reviewedProps: entry.previewProps })
    : baseManifest;
  if (!manifest) {
    console.error('[FAIL] Cannot replay feedback without src/data/timeline.ts.');
    return 1;
  }

  let validArchivedAbs = null;
  if (typeof entry.previewFile === 'string' && entry.previewFile.trim().length > 0) {
    const resProj = path.resolve(projectDir);
    const candidateAbs = path.resolve(resProj, entry.previewFile.trim());
    const relCand = path.relative(resProj, candidateAbs);
    const segs = relCand.split(/[\\/]/).filter(Boolean);
    const lexicallyContained =
      relCand !== '' &&
      relCand !== '..' &&
      !relCand.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relCand) &&
      !segs.some((p) => p === '.git' || p.toLowerCase() === 'node_modules');
    if (!lexicallyContained) {
      console.error(`[FAIL] Archived previewFile must be inside project directory: ${entry.previewFile}`);
      return 1;
    }
    const candLstat = fs.lstatSync(candidateAbs, { throwIfNoEntry: false });
    if (candLstat) {
      if (!isAssetContainedInProjectDir(resProj, candidateAbs)) {
        console.error(`[FAIL] Archived previewFile resolves outside project directory: ${entry.previewFile}`);
        return 1;
      }
      if (fs.statSync(candidateAbs, { throwIfNoEntry: false })?.isFile()) {
        const actualSha = sha256File(candidateAbs);
        if (!entry.previewFileSha256 || actualSha === entry.previewFileSha256) {
          validArchivedAbs = candidateAbs;
        } else {
          console.warn(`[WARN] Archived preview media hash mismatch (${toSafeReportPath(candidateAbs, projectDir)}); will re-render preview.`);
        }
      } else {
        console.warn(`[WARN] Archived preview media missing (${entry.previewFile}); will re-render preview.`);
      }
    } else {
      console.warn(`[WARN] Archived preview media missing (${entry.previewFile}); will re-render preview.`);
    }
  }
  if (validArchivedAbs) {
    const safeArchived = toSafeReportPath(validArchivedAbs, projectDir);
    console.log(`FEEDBACK_REPLAY_ARCHIVED_MEDIA=${safeArchived}`);
    const requestedEntryDiffers =
      typeof flags.entry === 'string' &&
      flags.entry.trim().length > 0 &&
      (!entry.entry || resolveProjectEntryInfo(projectDir, { entry: flags.entry }).entryRel !== entry.entry);
    const hasCustomRenderParams =
      flags.fps !== undefined ||
      flags.scale !== undefined ||
      flags['every-nth-frame'] !== undefined ||
      requestedEntryDiffers;
    if (!flags['dry-run'] && !hasCustomRenderParams) {
      let targetOut = validArchivedAbs;
      if (typeof flags.out === 'string' && flags.out.trim().length > 0) {
        targetOut = path.resolve(flags.out.trim());
        const safeReplayOut = assertSafeProjectOutputPath(projectDir, targetOut, 'feedback --replay --out', { requireVideoExt: true, flags });
        if (!safeReplayOut.ok) {
          console.error(`[FAIL] ${safeReplayOut.error}`);
          return 1;
        }
        if (normalizeFsPathCompare(targetOut) !== normalizeFsPathCompare(validArchivedAbs)) {
          fs.mkdirSync(path.dirname(targetOut), { recursive: true });
          fs.copyFileSync(validArchivedAbs, targetOut);
        }
      }
      console.log(`[Feedback Replay] Restored archived preview media -> ${toSafeReportPath(targetOut, projectDir)}`);
      console.log(`PREVIEW_REPLAY_MEDIA_RESTORED=1`);
      return 0;
    }
  } else if (entry.assetHash && manifest.assetHash !== entry.assetHash) {
    console.warn(`[WARN] Project source/assets changed since feedback #${number} was recorded; re-rendered preview may differ from original review media.`);
  }
  return runPreview(compId, entry.previewRange, projectDir, previewFlags, manifest);
}

function runFeedbackCommand(projectDir, flags) {
  if (flags['import-review'] !== undefined) return runReview(projectDir, flags, true);
  if (flags.video !== undefined) throw new Error('feedback --video 仅用于 --import-review');
  const savedChoices = loadProjectChoices(projectDir);
  if (flags.replay !== undefined) return replayFeedback(projectDir, flags, savedChoices);

  for (const k of ['comp', 'entry', 'props', 'note', 'preview-file', 'ffmpeg-bin', 'ffprobe-bin']) {
    const chk = validateNonEmptyStringFlag(flags, k);
    if (!chk.ok) {
      console.error(`[FAIL] ${chk.error}`);
      return 1;
    }
  }
  const compId = typeof flags.comp === 'string' ? flags.comp.trim() : 'MainComposition';
  const manifest = resolveRenderManifest(projectDir, compId, flags, { savedChoices });
  if (!manifest) {
    console.error(`[FAIL] Missing src/data/timeline.ts in ${projectDir}`);
    return 1;
  }
  const atRaw = flags.at;
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  const sec = parseTimecodeToSecNode(atRaw);
  if (sec === null || !note) {
    console.error('Usage: node qa-gate-runner.mjs feedback --at <00:14|14.5> --note "<反馈原话>" [--comp MainComposition] [--project <dir>]');
    return 1;
  }
  if (sec < 0 || sec > manifest.totalDurationSec + 1e-3) {
    console.error(
      `[FAIL] Feedback timecode '${atRaw}' (${sec}s) exceeds active duration ${manifest.totalDurationSec}s (comp=${compId}, showCredit=${manifest.showCredit})`
    );
    return 1;
  }
  const explicitPreviewFile = typeof flags['preview-file'] === 'string' && flags['preview-file'].trim().length > 0
    ? path.resolve(flags['preview-file'].trim())
    : null;
  if (explicitPreviewFile && !fs.statSync(explicitPreviewFile, { throwIfNoEntry: false })?.isFile()) {
    console.error(`[FAIL] Specified --preview-file not found: ${explicitPreviewFile}`);
    return 1;
  }
  if (explicitPreviewFile && !isAssetContainedInProjectDir(projectDir, explicitPreviewFile)) {
    console.error(`[FAIL] Specified --preview-file must be inside project directory: ${flags['preview-file']}`);
    return 1;
  }
  const clamped = Math.min(manifest.totalDurationSec, Math.max(0, sec));
  const hasCredit = manifest.showCredit && manifest.effectiveCreditDurationSec > 0;
  const inCredit = hasCredit && clamped >= manifest.contentDurationSec;
  const sceneIndex = inCredit ? manifest.scenes.length : manifest.scenes.findIndex((scene, index) => {
    const atLastSceneEnd = !hasCredit && index === manifest.scenes.length - 1 &&
      clamped === manifest.contentDurationSec && clamped === Number(scene.endSec.toFixed(4));
    return clamped >= scene.startSec && (clamped < scene.endSec || atLastSceneEnd);
  });
  const sceneId = inCredit ? 'credit' : (manifest.scenes[sceneIndex]?.id ?? null);
  const requestedPad = flags.pad === undefined ? 1.5 : parseStrictFiniteFlag(flags.pad);
  if (!Number.isFinite(requestedPad) || requestedPad < 0) {
    console.error('[FAIL] Feedback --pad must be a non-negative number.');
    return 1;
  }
  const pad = Math.max(0.3, requestedPad);
  const rangeStart = Number(Math.max(0, clamped - pad).toFixed(4));
  const rangeEnd = Number(Math.min(manifest.totalDurationSec, clamped + pad).toFixed(4));
  const tc = formatReviewTimecodeNode(clamped);

  const state = savedChoices || {
    version: resolveRuntimePluginVersion(),
    revision: 0,
    current: {},
    history: [],
    feedbackLog: [],
    updatedAtIso: new Date().toISOString(),
  };
  const passedProps = parsePropsInput(flags);
  const flagCredit = parseBoolFlag(flags['show-credit']);
  const reviewedOverlay = {
    ...passedProps,
    ...(flagCredit !== undefined ? { showCredit: flagCredit } : {}),
  };
  const archivedPreviewAbs = explicitPreviewFile
    ?? findMatchingArchivedPreviewFile(projectDir, compId, manifest, rangeStart, rangeEnd, flags);
  const previewFileRel = archivedPreviewAbs
    ? path.relative(path.resolve(projectDir), archivedPreviewAbs).replace(/\\/g, '/')
    : null;
  const previewFileSha256 = archivedPreviewAbs ? sha256File(archivedPreviewAbs) : null;
  let recordedPreviewFps = manifest.fps;
  const rawScale = flags.scale !== undefined ? parseStrictFiniteFlag(flags.scale) : NaN;
  if (flags.scale !== undefined && (!Number.isFinite(rawScale) || rawScale <= 0)) {
    console.error(`[FAIL] Invalid --scale '${flags.scale}': expected a positive finite number.`);
    return 1;
  }
  const rawEveryNth = flags['every-nth-frame'] !== undefined ? parseStrictFiniteFlag(flags['every-nth-frame']) : NaN;
  if (flags['every-nth-frame'] !== undefined && (!Number.isFinite(rawEveryNth) || rawEveryNth < 1)) {
    console.error(`[FAIL] Invalid --every-nth-frame '${flags['every-nth-frame']}': expected a finite number >= 1.`);
    return 1;
  }
  const recordedScale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : undefined;
  let recordedEveryNth = Number.isFinite(rawEveryNth) && rawEveryNth >= 1 ? Math.max(1, Math.round(rawEveryNth)) : undefined;
  if (archivedPreviewAbs) {
    const ffprobe = resolveFfprobeBin(projectDir, flags);
    if (ffprobe) {
      try {
        const probed = probeSegmentMedia(ffprobe, archivedPreviewAbs, true);
        if (flags.fps === undefined && probed?.video && Number.isFinite(probed.video.fps) && probed.video.fps > 0) {
          recordedPreviewFps = probed.video.fps;
        }
        const checkStartFrame = firstFrameAtOrAfter(rangeStart, recordedPreviewFps);
        const checkLastFrame = Math.max(0, Math.round(manifest.totalDurationSec * recordedPreviewFps) - 1);
        const checkEndFrame = Math.min(checkLastFrame, firstFrameAtOrAfter(rangeEnd, recordedPreviewFps) - 1);
        const fullRangeFrames = Math.max(0, checkEndFrame - checkStartFrame + 1);
        if (recordedEveryNth === undefined && Number.isFinite(probed?.frames) && probed.frames > 1 && probed.frames === fullRangeFrames) {
          recordedEveryNth = 1;
        }
      } catch {
        // Ignore probe errors on synthetic/stub preview files.
      }
    }
  }
  const entry = {
    revision: `R${state.revision || 0}`,
    timecode: tc,
    compId,
    entry: manifest.entry,
    ...(manifest.entryHash ? { entryHash: manifest.entryHash } : {}),
    previewFps: recordedPreviewFps,
    ...(recordedScale !== undefined ? { previewScale: recordedScale } : {}),
    ...(recordedEveryNth !== undefined ? { previewEveryNthFrame: recordedEveryNth } : {}),
    assetHash: manifest.assetHash,
    propsHash: manifest.propsHash,
    previewProps: manifest.effectiveProps,
    ...(previewFileRel ? { previewFile: previewFileRel, previewFileSha256 } : {}),
    sec: Number(clamped.toFixed(3)),
    sceneId,
    sceneIndex,
    previewRange: `${rangeStart}-${rangeEnd}`,
    note,
    createdAtIso: new Date().toISOString(),
  };
  if (Object.keys(reviewedOverlay).length > 0) {
    entry.reviewedProps = reviewedOverlay;
  }
  state.feedbackLog = [...(state.feedbackLog || []), entry];
  state.updatedAtIso = new Date().toISOString();
  saveProjectChoices(projectDir, state);
  console.log(`[Feedback] @ ${tc} (${clamped.toFixed(2)}s -> ${sceneId || 'out-of-bounds'}) note="${note}"`);
  console.log(`  Suggested preview: node scripts/qa-gate-runner.mjs feedback --replay ${state.feedbackLog.length} --project .`);
  console.log(`FEEDBACK_RECORDED_OK=1 (scene=${sceneId}, sec=${clamped.toFixed(2)}, range=${rangeStart}-${rangeEnd})`);
  return 0;
}

function xmlEscNode(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function framesToSmpteNode(frames, fps) {
  const safeFps = Math.max(1, Math.round(fps));
  const f = Math.max(0, Math.round(frames));
  const ff = f % safeFps;
  const totalSec = Math.floor(f / safeFps);
  const ss = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  return `${String(Math.floor(totalMin / 60)).padStart(2, '0')}:${String(totalMin % 60).padStart(2, '0')}:${String(ss).padStart(2, '0')}:${String(ff).padStart(2, '0')}`;
}

function verifyWavBinaryIntegrityNode(absFile) {
  let fd;
  try {
    fd = fs.openSync(absFile, 'r');
    const fileSize = fs.fstatSync(fd).size;
    if (fileSize < 44) return { ok: false, error: 'corrupt/too-short WAV file' };
    const hdr = Buffer.allocUnsafe(12);
    if (fs.readSync(fd, hdr, 0, 12, 0) !== 12 ||
        hdr.toString('ascii', 0, 4) !== 'RIFF' ||
        hdr.toString('ascii', 8, 12) !== 'WAVE') {
      return { ok: false, error: 'invalid RIFF/WAVE header' };
    }
    const riffDeclaredSize = hdr.readUInt32LE(4) + 8;
    if (riffDeclaredSize > fileSize) {
      return { ok: false, error: `truncated RIFF WAV container (declared ${riffDeclaredSize} > actual ${fileSize})` };
    }
    const limit = Math.min(fileSize, riffDeclaredSize);
    let pos = 12;
    let fmt = null;
    let dataSize = null;
    const chunkHdr = Buffer.allocUnsafe(8);
    while (pos + 8 <= limit) {
      if (fs.readSync(fd, chunkHdr, 0, 8, pos) !== 8) break;
      const tag = chunkHdr.toString('ascii', 0, 4);
      const size = chunkHdr.readUInt32LE(4);
      const start = pos + 8;
      const end = start + size;
      if (end > limit) {
        return { ok: false, error: `truncated WAV '${tag}' chunk (declared end ${end} > limit ${limit})` };
      }
      if (tag === 'fmt ') {
        if (fmt) return { ok: false, error: 'duplicate WAV fmt chunk' };
        if (size < 16 || size === 17) return { ok: false, error: `invalid WAV fmt chunk size (${size})` };
        const readLen = size >= 40 ? 40 : (size >= 18 ? 18 : 16);
        const fmtBuf = Buffer.allocUnsafe(readLen);
        if (fs.readSync(fd, fmtBuf, 0, readLen, start) !== readLen) return { ok: false, error: 'unreadable WAV fmt chunk' };
        const rawFmt = fmtBuf.readUInt16LE(0);
        const channels = fmtBuf.readUInt16LE(2);
        const sampleRate = fmtBuf.readUInt32LE(4);
        const byteRate = fmtBuf.readUInt32LE(8);
        const blockAlign = fmtBuf.readUInt16LE(12);
        const bitsPerSample = fmtBuf.readUInt16LE(14);
        let effFmt = rawFmt;
        if (rawFmt === 0xfffe) {
          if (size < 40) return { ok: false, error: 'invalid WAVE_FORMAT_EXTENSIBLE fmt chunk' };
          const cbSize = fmtBuf.readUInt16LE(16);
          if (cbSize < 22 || 18 + cbSize > size) {
            return { ok: false, error: `invalid WAVE_FORMAT_EXTENSIBLE cbSize (${cbSize}) for fmt chunk size ${size}` };
          }
          const validBitsExt = fmtBuf.readUInt16LE(18);
          if (validBitsExt === 0 || validBitsExt > bitsPerSample) {
            return { ok: false, error: `invalid WAVE_FORMAT_EXTENSIBLE wValidBitsPerSample (${validBitsExt}) for bitsPerSample (${bitsPerSample})` };
          }
          effFmt = fmtBuf.readUInt16LE(24);
          if (fmtBuf.subarray(26, 40).toString('hex') !== '000000001000800000aa00389b71') {
            return { ok: false, error: 'unsupported WAVE_FORMAT_EXTENSIBLE SubFormat GUID' };
          }
        } else if (size >= 18) {
          const extCbSize = fmtBuf.readUInt16LE(16);
          if (18 + extCbSize > size) {
            return { ok: false, error: `invalid WAV fmt cbSize (${extCbSize}) for fmt chunk size ${size}` };
          }
        }
        const validBits = effFmt === 1
          ? [8, 16, 24, 32].includes(bitsPerSample)
          : effFmt === 3
            ? [32, 64].includes(bitsPerSample)
            : false;
        const expectedBlockAlign = channels * Math.floor(bitsPerSample / 8);
        const expectedByteRate = sampleRate * expectedBlockAlign;
        if (!validBits || channels <= 0 || sampleRate <= 0 || expectedBlockAlign <= 0 ||
            blockAlign !== expectedBlockAlign || byteRate !== expectedByteRate) {
          return { ok: false, error: `invalid WAV blockAlign (${blockAlign}) / byteRate (${byteRate}) or unsupported format` };
        }
        fmt = { blockAlign: expectedBlockAlign };
      } else if (tag === 'data') {
        if (dataSize !== null) return { ok: false, error: 'duplicate WAV data chunk' };
        dataSize = size;
      }
      pos = end + (size % 2);
    }
    if (pos !== limit) {
      return { ok: false, error: `trailing truncated WAV chunk header or unframed bytes at offset ${pos}/${limit}` };
    }
    if (!fmt || dataSize === null || dataSize < fmt.blockAlign || (dataSize % fmt.blockAlign) !== 0) {
      return { ok: false, error: 'missing or frame-misaligned WAV data chunk' };
    }
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: `unreadable WAV (${err?.message || 'IO failure'})` };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function probeVideoVfrTimestamps(ffprobe, absFile, videoStreamIndex = null) {
  const parseTsLines = (rawOut) => {
    const out = [];
    for (const line of String(rawOut || '').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const cols = trimmed.split(',').map((c) => c.trim());
      let val = NaN;
      for (const col of cols) {
        if (!col || col.toUpperCase() === 'N/A') continue;
        const n = Number(col);
        if (Number.isFinite(n)) {
          val = n;
          break;
        }
      }
      if (Number.isFinite(val)) out.push(val);
    }
    return out;
  };
  const selectSpec = Number.isInteger(videoStreamIndex) && videoStreamIndex >= 0 ? String(videoStreamIndex) : 'v:0';
  const pktRes = spawnSync(
    ffprobe,
    ['-v', 'error', '-select_streams', selectSpec, '-show_entries', 'packet=pts_time,dts_time', '-of', 'csv=p=0', absFile],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  if (!pktRes.error && pktRes.status === 0) {
    const ts = parseTsLines(pktRes.stdout);
    if (ts.length >= 2) return ts;
  }
  const frmRes = spawnSync(
    ffprobe,
    ['-v', 'error', '-select_streams', selectSpec, '-show_entries', 'frame=best_effort_timestamp_time,pkt_dts_time', '-of', 'csv=p=0', absFile],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  if (!frmRes.error && frmRes.status === 0) {
    const ts = parseTsLines(frmRes.stdout);
    if (ts.length >= 2) return ts;
  }
  return null;
}

function detectVideoVfrDrift(ffprobe, absFile, fps, decodedFrames, videoStreamIndex = null) {
  if (!(Number.isFinite(fps) && fps > 0) || !(Number.isFinite(decodedFrames) && decodedFrames >= 2) || !ffprobe) {
    return { measured: false, isVfr: null, maxDriftSec: null, maxDriftIdx: null, tolSec: null, timestampSpanSec: null };
  }
  const rawTs = probeVideoVfrTimestamps(ffprobe, absFile, videoStreamIndex);
  if (!rawTs || rawTs.length < 2) {
    return { measured: false, isVfr: null, maxDriftSec: null, maxDriftIdx: null, tolSec: null, timestampSpanSec: null };
  }
  const sortedTs = [...rawTs].sort((a, b) => a - b);
  const t0 = sortedTs[0];
  const vfrTolSec = Math.max(0.45 / fps, 0.015);
  let maxDriftSec = 0;
  let maxDriftIdx = 0;
  for (let fi = 0; fi < sortedTs.length; fi++) {
    const expectedT = t0 + fi / fps;
    const drift = Math.abs(sortedTs[fi] - expectedT);
    if (drift > maxDriftSec) {
      maxDriftSec = drift;
      maxDriftIdx = fi;
    }
  }
  const lastDelta = sortedTs[sortedTs.length - 1] - sortedTs[sortedTs.length - 2];
  const avgStep = (sortedTs[sortedTs.length - 1] - t0) / Math.max(1, sortedTs.length - 1);
  const tailDur = Number.isFinite(lastDelta) && lastDelta > 0
    ? lastDelta
    : (Number.isFinite(avgStep) && avgStep > 0 ? avgStep : 1 / fps);
  const timestampSpanSec = (sortedTs[sortedTs.length - 1] - t0) + tailDur;
  return {
    measured: true,
    isVfr: maxDriftSec > vfrTolSec,
    maxDriftSec,
    maxDriftIdx,
    tolSec: vfrTolSec,
    timestampSpanSec,
  };
}

function probeNleMediaFile(ffprobe, absFile, expectedKind, { countFrames = expectedKind === 'video', allowShortAudio = false, allowAudioOffset = false } = {}) {
  try {
    const args = [
      '-v', 'error',
      '-show_entries', 'stream=index,codec_type,width,height,r_frame_rate,avg_frame_rate,nb_frames,nb_read_frames,duration,start_time,start_pts,time_base,sample_rate,channels:stream_disposition=attached_pic:stream_tags=rotate,DURATION:stream_side_data=side_data_type,rotation:format=duration',
      '-of', 'json',
    ];
    if (expectedKind === 'video' && countFrames) {
      args.push('-count_frames');
    }
    const res = spawnSync(ffprobe, [...args, absFile], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (res.error || res.status !== 0) {
      const errMsg = res.error ? res.error.message : (String(res.stderr || '').trim() || `exit ${res.status}`);
      return { ok: false, error: `ffprobe unreadable media (${errMsg})` };
    }
    const parsed = JSON.parse(res.stdout || '{}');
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const fmtDur = Number(parsed.format?.duration);
    const ffprobeErr = String(res.stderr || '').trim();
    const parseRate = (raw) => {
      if (typeof raw !== 'string') return 0;
      const m = raw.trim().match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
      if (m) {
        const d = Number(m[2]);
        return d > 0 ? Number(m[1]) / d : 0;
      }
      const v = Number(raw);
      return Number.isFinite(v) && v > 0 ? v : 0;
    };
    if (expectedKind === 'video') {
      const vs = selectPrimaryVideoStream(streams);
      const disp = vs ? resolveDisplayDimensions(vs) : null;
      if (!vs || !(disp.width > 0) || !(disp.height > 0)) {
        return { ok: false, error: 'missing valid video stream' };
      }
      if (ffprobeErr) {
        return { ok: false, error: `corrupt video stream (${ffprobeErr.split(/\r?\n/)[0]})` };
      }
      const fps = parseRate(vs.avg_frame_rate) || parseRate(vs.r_frame_rate);
      if (!(fps > 0)) {
        return { ok: false, error: 'indeterminate video frame rate' };
      }
      const sDur = parseStreamDurationMeta(vs);
      const durationSec = Number.isFinite(sDur) && sDur > 0 ? sDur : fmtDur;
      if (!(Number.isFinite(durationSec) && durationSec > 0)) {
        return { ok: false, error: 'missing video duration' };
      }
      const nbFrames = Number(vs.nb_frames);
      let actualFrames;
      if (countFrames) {
        const nbReadFrames = Number(vs.nb_read_frames);
        if (!Number.isFinite(nbReadFrames) || nbReadFrames <= 0) {
          return { ok: false, error: `corrupt/empty video stream (decoded ${vs.nb_read_frames ?? 0} frames)` };
        }
        if (Number.isFinite(nbFrames) && nbFrames > 0 && nbReadFrames < nbFrames) {
          return {
            ok: false,
            error: `corrupt/truncated video stream (decoded ${Math.round(nbReadFrames)} < container ${Math.round(nbFrames)} frames)`,
          };
        }
        actualFrames = Math.round(nbReadFrames);
        const decodedDur = actualFrames / fps;
        const durTol = Math.max(0.15, 3 / fps);
        if (Math.abs(decodedDur - durationSec) > durTol) {
          return {
            ok: false,
            error: `corrupt/misaligned video stream (decoded ${decodedDur.toFixed(3)}s != stream duration ${durationSec.toFixed(3)}s)`,
          };
        }
        if (Number.isFinite(fmtDur) && fmtDur > 0 && Math.abs(decodedDur - fmtDur) > durTol) {
          return {
            ok: false,
            error: `corrupt/misaligned container duration (decoded ${decodedDur.toFixed(3)}s != container ${fmtDur.toFixed(3)}s)`,
          };
        }
        const vStreamIdx = Number.isInteger(vs.index) && vs.index >= 0 ? vs.index : null;
        const vfrCheck = detectVideoVfrDrift(ffprobe, absFile, fps, actualFrames, vStreamIdx);
        if (vfrCheck.isVfr) {
          return {
            ok: false,
            error: `variable frame rate (VFR) detected: frame #${vfrCheck.maxDriftIdx} PTS drift ${vfrCheck.maxDriftSec.toFixed(3)}s (~${(vfrCheck.maxDriftSec * fps).toFixed(1)} frames > tolerance ${vfrCheck.tolSec.toFixed(3)}s); transcode to constant frame rate (CFR) before NLE export`,
          };
        }
      } else {
        actualFrames = Number.isFinite(nbFrames) && nbFrames > 0 ? Math.round(nbFrames) : Math.max(1, Math.round(durationSec * fps));
      }
      const embAudioStreams = streams.filter((st) => st.codec_type === 'audio');
      const avRefDur = countFrames ? actualFrames / fps : durationSec;
      const vStartSec = resolveStreamStartSec(vs);
      const longTol = Math.max(0.15, 3 / fps);
      const shortTol = Math.max(0.08, 2 / fps);
      const startTol = Math.max(0.08, 2 / fps);
      for (let aIdx = 0; aIdx < embAudioStreams.length; aIdx++) {
        const embAudio = embAudioStreams[aIdx];
        const trackTag = embAudioStreams.length > 1 ? ` #${embAudio.index ?? aIdx}` : '';
        const embStartSec = resolveStreamStartSec(embAudio);
        const startOffSec = embStartSec - vStartSec;
        if (!allowAudioOffset && Math.abs(startOffSec) > startTol) {
          return {
            ok: false,
            error: `embedded audio${trackTag} start_time desync (audio=${embStartSec.toFixed(3)}s vs video=${vStartSec.toFixed(3)}s, offset=${startOffSec >= 0 ? '+' : ''}${startOffSec.toFixed(3)}s; pass --allow-audio-offset to override)`,
          };
        }
        const embTiming = probeAudioStreamDecodedTiming(ffprobe, absFile, embAudio, aIdx);
        if (!embTiming.ok && !embTiming.unverified) {
          return {
            ok: false,
            error: `embedded audio${trackTag} ${embTiming.error}`,
          };
        }
        const embMetaDur = parseStreamDurationMeta(embAudio);
        const embDurCandidates = [embMetaDur, embTiming.ok ? embTiming.decodedDurSec : NaN].filter((d) => Number.isFinite(d) && d > 0);
        if (embDurCandidates.length === 0) {
          return {
            ok: false,
            error: `embedded audio${trackTag} missing/unverified duration (stream metadata and decoded sample duration unavailable)`,
          };
        }
        const minEmbDur = Math.min(...embDurCandidates);
        const maxEmbDur = Math.max(...embDurCandidates);
        if (!allowShortAudio && embTiming.ok && embTiming.maxGapSec > shortTol) {
          return {
            ok: false,
            error: `embedded audio${trackTag} contains middle gap (${embTiming.maxGapSec.toFixed(3)}s > ${shortTol.toFixed(3)}s, decoded=${minEmbDur.toFixed(3)}s; pass --allow-short-audio to override)`,
          };
        }
        if (maxEmbDur - avRefDur > longTol) {
          return {
            ok: false,
            error: `embedded audio${trackTag} longer than video (${maxEmbDur.toFixed(3)}s > ${avRefDur.toFixed(3)}s)`,
          };
        }
        if (!allowShortAudio && avRefDur - minEmbDur > shortTol) {
          return {
            ok: false,
            error: `embedded audio${trackTag} truncated/shorter than video (${minEmbDur.toFixed(3)}s < ${avRefDur.toFixed(3)}s; pass --allow-short-audio to override)`,
          };
        }
      }
      return {
        ok: true,
        width: disp.width,
        height: disp.height,
        codedWidth: disp.codedWidth,
        codedHeight: disp.codedHeight,
        rotationDeg: disp.rotationDeg,
        fps,
        durationSec,
        actualFrames,
        hasAudio: embAudioStreams.length > 0,
      };
    }
    const as = streams.find((st) => st.codec_type === 'audio');
    if (!as) {
      return { ok: false, error: 'missing valid audio stream' };
    }
    if (ffprobeErr) {
      return { ok: false, error: `corrupt audio stream (${ffprobeErr.split(/\r?\n/)[0]})` };
    }
    if (/\.wav$/i.test(absFile)) {
      const wavChk = verifyWavBinaryIntegrityNode(absFile);
      if (!wavChk.ok) {
        return { ok: false, error: wavChk.error };
      }
    }
    const aTiming = probeAudioStreamDecodedTiming(ffprobe, absFile, as, 0);
    if (!aTiming.ok && !aTiming.unverified) {
      return { ok: false, error: aTiming.error };
    }
    const sDur = parseStreamDurationMeta(as);
    const metaDur = Number.isFinite(sDur) && sDur > 0 ? sDur : fmtDur;
    const durCandidates = [metaDur, aTiming.ok ? aTiming.decodedDurSec : NaN].filter((d) => Number.isFinite(d) && d > 0);
    if (durCandidates.length === 0) {
      return { ok: false, error: 'missing audio duration' };
    }
    const durationSec = Math.min(...durCandidates);
    if (!allowShortAudio && aTiming.ok && aTiming.maxGapSec > 0.08) {
      return {
        ok: false,
        error: `audio stream contains middle gap (${aTiming.maxGapSec.toFixed(3)}s > 0.080s, decoded=${durationSec.toFixed(3)}s)`,
      };
    }
    const srNum = Number(as.sample_rate);
    const chNum = Number(as.channels);
    return {
      ok: true,
      durationSec,
      sampleRate: Number.isFinite(srNum) && srNum > 0 ? Math.round(srNum) : null,
      channels: Number.isFinite(chNum) && chNum > 0 ? Math.round(chNum) : null,
    };
  } catch (err) {
    return { ok: false, error: `ffprobe unreadable media (${err?.message || 'decode failure'})` };
  }
}

function smpteToFramesNode(tc, nominalFps) {
  const m = String(tc || '').trim().match(/^(\d{2}):(\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return NaN;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  const ss = Number(m[3]);
  const ff = Number(m[4]);
  if (mm >= 60 || ss >= 60 || ff >= nominalFps) return NaN;
  return ((hh * 3600 + mm * 60 + ss) * nominalFps) + ff;
}

function validateNleTimelineRoundTrip(fcpxml, edl, expected) {
  const errors = [];
  const { frameNum, frameDen, nominalFps } = resolveRationalFrameRateNode(expected.fps);
  const expectedFrameDuration = `${frameNum}/${frameDen}s`;
  const unescXmlNode = (raw) =>
    String(raw || '').replace(/&(amp|lt|gt|quot|apos);/g, (_m, ent) => {
      if (ent === 'amp') return '&';
      if (ent === 'lt') return '<';
      if (ent === 'gt') return '>';
      if (ent === 'quot') return '"';
      return "'";
    });
  const normalizeNleMediaRef = (raw, isXmlUri) => {
    let s = String(raw ?? '');
    if (!s) return '';
    if (isXmlUri) s = unescXmlNode(s);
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
  const parseRatioFramesNode = (tok) => {
    if (tok === '0s') return 0;
    const m = tok.match(/^(\d+)\/(\d+)s$/);
    if (m) {
      const n = Number(m[1]);
      const d = Number(m[2]);
      return d > 0 ? Math.round((n * frameDen) / (d * frameNum)) : NaN;
    }
    const s = tok.match(/^(\d+(?:\.\d+)?)s$/);
    return s ? Math.round((Number(s[1]) * frameDen) / frameNum) : NaN;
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
    const seqDurF = seqDurM ? parseRatioFramesNode(seqDurM[1]) : NaN;
    if (!seqDurM || !Number.isFinite(seqDurF) || seqDurF !== expected.totalFrames) {
      errors.push(`Sequence duration mismatch (expected ${expected.totalFrames} frames @ ${expected.fps}fps, got '${seqDurM?.[1] ?? ''}')`);
    }
  }
  if (/file:\/\/\.\./i.test(fcpxml)) errors.push('FCPXML contains invalid relative file://.. URL');

  const assetRe = /<asset\b(?!-)([^>]*?)(\/>|>([\s\S]*?)<\/asset>)/g;
  let assetM;
  let assetCount = 0;
  const repUris = [];
  const declaredAssets = new Map();
  const videoAssetsWithoutAudio = new Set();
  while ((assetM = assetRe.exec(fcpxml)) !== null) {
    assetCount++;
    const attrs = assetM[1];
    const idM = attrs.match(/\bid="([^"]+)"/);
    let assetEntry = null;
    const hvM = attrs.match(/\bhasVideo="(0|1)"/);
    const haM = attrs.match(/\bhasAudio="(0|1)"/);
    const hasVideoAttr = hvM ? hvM[1] : null;
    const hasAudioAttr = haM ? haM[1] : null;
    if (!idM) {
      errors.push('FCPXML <asset> missing id attribute');
    } else if (declaredAssets.has(idM[1])) {
      errors.push(`FCPXML duplicate <asset id="${idM[1]}">`);
    } else {
      const aStartM = attrs.match(/\bstart="([^"]+)"/);
      const aDurM = attrs.match(/\bduration="([^"]+)"/);
      const aStartF = aStartM ? parseRatioFramesNode(aStartM[1]) : 0;
      const aDurF = aDurM ? parseRatioFramesNode(aDurM[1]) : NaN;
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
      const uriRaw = unescXmlNode(repSrcM[1]);
      if (!/^https?:/i.test(uriRaw) && /[?#]/.test(uriRaw)) {
        errors.push(`FCPXML <media-rep src="${uriRaw}"> contains unescaped '#' or '?' delimiter`);
      }
      repUris.push(uriRaw);
      if (assetEntry) {
        assetEntry.srcRaw = uriRaw;
        assetEntry.srcNorm = normalizeNleMediaRef(uriRaw, true);
      }
    }
  }
  if (expected.outDir && expected.verifyExistingMedia) {
    for (const uriRaw of repUris) {
      if (/^https?:/i.test(uriRaw)) continue;
      let resolvedPath = null;
      try {
        if (/^file:/i.test(uriRaw)) {
          resolvedPath = fileURLToPath(uriRaw);
        } else {
          const decodedRel = uriRaw.split('/').map((seg) => decodeURIComponent(seg)).join('/');
          resolvedPath = path.resolve(expected.outDir, decodedRel);
        }
      } catch {
        errors.push(`FCPXML <media-rep src="${uriRaw}"> could not be URI-decoded`);
        continue;
      }
      if (!resolvedPath || !fs.statSync(resolvedPath, { throwIfNoEntry: false })?.isFile()) {
        errors.push(`FCPXML <media-rep src="${uriRaw}"> does not resolve to an existing file`);
      }
    }
  }
  if (expected.segmentCount > 0 && assetCount === 0) {
    errors.push('FCPXML contains no <asset> elements');
  }

  const anyClipRe = /<asset-clip\b([^>]*?)(?:\/>|>)/g;
  let anyClipM;
  let allLaneClipCount = 0;
  while ((anyClipM = anyClipRe.exec(fcpxml)) !== null) {
    const cAttrs = anyClipM[1];
    if (/(?:^|\s)role\s*=/.test(cAttrs)) {
      errors.push('FCPXML <asset-clip> must use audioRole= instead of role=');
    }
    const cRefM = cAttrs.match(/\bref="([^"]+)"/);
    const cStartM = cAttrs.match(/\bstart="([^"]+)"/);
    const cDurM = cAttrs.match(/\bduration="([^"]+)"/);
    const cStartF = cStartM ? parseRatioFramesNode(cStartM[1]) : 0;
    const cDurF = cDurM ? parseRatioFramesNode(cDurM[1]) : NaN;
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

  const spineMatch = fcpxml.match(/<spine>([\s\S]*?)<\/spine>/);
  let rtVideoClips = 0;
  let rtTotalFrames = 0;
  const fcpxmlVideoClips = [];
  const fcpxmlStemClips = [];
  if (!spineMatch) {
    errors.push('Missing <spine> element in FCPXML');
  } else {
    const clipRe = /<asset-clip\b([^>]*?)(?:\/>|>)/g;
    let cm;
    while ((cm = clipRe.exec(spineMatch[1])) !== null) {
      const attrs = cm[1];
      if (/\blane="-/.test(attrs)) continue;
      const refM = attrs.match(/\bref="([^"]+)"/);
      const offM = attrs.match(/\boffset="([^"]+)"/);
      const startM = attrs.match(/\bstart="([^"]+)"/);
      const durM = attrs.match(/\bduration="([^"]+)"/);
      const offF = offM ? parseRatioFramesNode(offM[1]) : NaN;
      const startF = startM ? parseRatioFramesNode(startM[1]) : 0;
      const durF = durM ? parseRatioFramesNode(durM[1]) : NaN;
      const asset = refM ? declaredAssets.get(refM[1]) : undefined;
      if (asset && asset.hasVideoAttr !== '1') {
        errors.push(`FCPXML spine segment #${rtVideoClips + 1} ref="${asset.id}" references non-video asset (hasVideo=${asset.hasVideoAttr ?? 'missing'})`);
      }
      if (offF !== rtTotalFrames) {
        errors.push(`FCPXML segment #${rtVideoClips + 1} offset ${offF} != cursor ${rtTotalFrames}`);
      }
      if (!Number.isFinite(durF) || durF <= 0) {
        errors.push(`FCPXML segment #${rtVideoClips + 1} invalid duration '${durM?.[1] ?? ''}'`);
      } else {
        rtTotalFrames += durF;
      }
      fcpxmlVideoClips.push({ refId: refM?.[1] ?? '', offF, startF, durF, asset });
      rtVideoClips++;
    }
  }
  if (expected.totalFrames > 0) {
    if (expected.segmentCount <= 0 || rtVideoClips === 0) {
      errors.push('NLE timeline has positive duration but zero video clips');
    }
    if (rtTotalFrames !== expected.totalFrames) {
      errors.push(`FCPXML summed segment frames ${rtTotalFrames} != expected ${expected.totalFrames}`);
    }
  }
  if (rtVideoClips !== expected.segmentCount) {
    errors.push(`FCPXML spine segment count ${rtVideoClips} != expected ${expected.segmentCount}`);
  }
  if (spineMatch) {
    const bodyClipRe = /<asset-clip\b([^>]*?)(?:\/>|>)/g;
    let bcm;
    const spineXml = spineMatch[1];
    while ((bcm = bodyClipRe.exec(spineXml)) !== null) {
      const attrs = bcm[1];
      if (/\blane="-/.test(attrs) || bcm[0].endsWith('/>')) continue;
      // Extract matching </asset-clip> respecting nested lane="-..." <asset-clip> children
      let cursor = bodyClipRe.lastIndex;
      let clipDepth = 1;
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
      const clipOffF = offM ? parseRatioFramesNode(offM[1]) : NaN;
      const clipStartF = startM ? parseRatioFramesNode(startM[1]) : 0;
      const clipDurF = durM ? parseRatioFramesNode(durM[1]) : 0;
      const refM = attrs.match(/\bref="([^"]+)"/);
      const isSilentAsset = Boolean(refM && videoAssetsWithoutAudio.has(refM[1]));
      const nestedStemRe = /<asset-clip\b([^>]*?\blane="-[^>]*?)(?:\/>|>([\s\S]*?)<\/asset-clip>)/g;
      let nsm;
      while ((nsm = nestedStemRe.exec(inner)) !== null) {
        const sAttrs = nsm[1];
        const sBody = nsm[2] ?? '';
        const sRefM = sAttrs.match(/\bref="([^"]+)"/);
        const sLaneM = sAttrs.match(/\blane="(-\d+)"/);
        const sRoleM = sAttrs.match(/\baudioRole="([^"]+)"/);
        const sOffM = sAttrs.match(/\boffset="([^"]+)"/);
        const sStartM = sAttrs.match(/\bstart="([^"]+)"/);
        const sDurM = sAttrs.match(/\bduration="([^"]+)"/);
        const sOffF = sOffM ? parseRatioFramesNode(sOffM[1]) : NaN;
        const sStartF = sStartM ? parseRatioFramesNode(sStartM[1]) : 0;
        const sDurF = sDurM ? parseRatioFramesNode(sDurM[1]) : NaN;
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
          audioRole: sRoleM ? unescXmlNode(sRoleM[1]) : null,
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
      let mm;
      while ((mm = markerRe.exec(inner)) !== null) {
        const mStartM = mm[1].match(/\bstart="([^"]+)"/);
        const mStartF = mStartM ? parseRatioFramesNode(mStartM[1]) : NaN;
        if (!Number.isFinite(mStartF) || mStartF < clipStartF || mStartF >= clipStartF + clipDurF) {
          errors.push(`FCPXML <marker> start=${mStartM?.[1] ?? 'N/A'} outside parent clip [${clipStartF}, ${clipStartF + clipDurF})`);
        }
      }
    }
    if (expected.expectMutedVideoAudio === true) {
      const selfCloseRe = /<asset-clip\b([^>]*?)\/>/g;
      let scm;
      while ((scm = selfCloseRe.exec(spineMatch[1])) !== null) {
        const scRefM = scm[1].match(/\bref="([^"]+)"/);
        if (!/\blane="-/.test(scm[1]) && !(scRefM && videoAssetsWithoutAudio.has(scRefM[1]))) {
          errors.push('FCPXML self-closing spine <asset-clip> cannot mute embedded audio when audio stems are attached');
        }
      }
    }
  }
  const rtStemMatches = fcpxml.match(/\blane="-\d+"/g) ?? [];
  if (expected.stemCount !== undefined && rtStemMatches.length !== expected.stemCount) {
    errors.push(`FCPXML audio stem lane count ${rtStemMatches.length} != expected ${expected.stemCount}`);
  }
  if (fcpxmlStemClips.length !== allLaneClipCount || fcpxmlStemClips.length !== rtStemMatches.length) {
    errors.push(`FCPXML audio stem placement/structure mismatch (parsed=${fcpxmlStemClips.length}, laneAttrs=${rtStemMatches.length})`);
  }
  const edlLines = edl.split(/\r?\n/).map((l) => l.trimEnd());
  const edlVideoEvents = [];
  const edlAudioEvents = [];
  let activeEdlEvent = null;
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
    const srcInF = smpteToFramesNode(parts[4], nominalFps);
    const srcOutF = smpteToFramesNode(parts[5], nominalFps);
    const recInF = smpteToFramesNode(parts[6], nominalFps);
    const recOutF = smpteToFramesNode(parts[7], nominalFps);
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
      errors.push(`EDL video event #${i + 1} record-in ${parts[6]} (${recInF}f) != expected ${framesToSmpteNode(edlRecCursorF, nominalFps)} (${edlRecCursorF}f)`);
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
  if (expected.totalFrames > 0 && edlVideoLines.length === 0) {
    errors.push('EDL contains zero video events for positive timeline');
  }
  const expectedEndTc = framesToSmpteNode(expected.totalFrames, nominalFps);
  if (edlVideoLines.length > 0 && (edlRecCursorF !== expected.totalFrames || lastEdlRecOutTc !== expectedEndTc)) {
    errors.push(`EDL final record-out timecode '${lastEdlRecOutTc}' (${edlRecCursorF}f) does not match ${expectedEndTc} (${expected.totalFrames}f)`);
  }
  const edlAudioLines = edlAudioEvents.map((e) => e.line);
  if (expected.stemCount !== undefined && edlAudioLines.length !== expected.stemCount) {
    errors.push(`EDL audio event count ${edlAudioLines.length} != expected ${expected.stemCount}`);
  }
  if (Array.isArray(expected.audioStems) && edlAudioLines.length !== expected.audioStems.length) {
    errors.push(`EDL audio event count ${edlAudioLines.length} != expected ${expected.audioStems.length}`);
  }
  for (let i = 0; i < edlAudioEvents.length; i++) {
    const ev = edlAudioEvents[i];
    const parts = ev.line.trim().split(/\s+/);
    if (parts.length < 8) {
      errors.push(`EDL audio event #${i + 1} malformed timecode fields`);
      continue;
    }
    const srcInF = smpteToFramesNode(parts[4], nominalFps);
    const srcOutF = smpteToFramesNode(parts[5], nominalFps);
    const recInF = smpteToFramesNode(parts[6], nominalFps);
    const recOutF = smpteToFramesNode(parts[7], nominalFps);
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
      const expOutTc = framesToSmpteNode(clipDurF, nominalFps);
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
  if (expected.outDir && expected.verifyExistingMedia) {
    const checkEdlFileExists = (rawPath, label) => {
      if (!rawPath || /^https?:/i.test(rawPath)) return;
      const resolved = /^file:/i.test(rawPath)
        ? (() => { try { return fileURLToPath(rawPath); } catch { return null; } })()
        : path.resolve(expected.outDir, rawPath);
      if (!resolved || !fs.statSync(resolved, { throwIfNoEntry: false })?.isFile()) {
        errors.push(`EDL ${label} '${rawPath}' does not resolve to an existing file`);
      }
    };
    for (let i = 0; i < edlVideoEvents.length; i++) {
      if (edlVideoEvents[i].clipName) checkEdlFileExists(edlVideoEvents[i].clipName, `video event #${i + 1} FROM CLIP NAME`);
    }
    for (let i = 0; i < edlAudioEvents.length; i++) {
      if (edlAudioEvents[i].filePath) checkEdlFileExists(edlAudioEvents[i].filePath, `audio event #${i + 1} FILE`);
    }
  }
  const edlInvalidLines = edlLines
    .filter((l) => l.trim().length > 0 && !/^(?:TITLE:|FCM:|\d{3}\s|\*\s)/.test(l));
  if (edlInvalidLines.length > 0) {
    errors.push(`EDL contains ${edlInvalidLines.length} malformed non-comment line(s)`);
  }
  return { ok: errors.length === 0, errors };
}

const SEGMENT_PROVENANCE_REASONS = new Map([
  ['rendered', new Set(['requested_or_required_rerender', 'cache_reset', 'untrusted_prior_batch', 'no_matching_cache', 'cache_failed_flash_audit'])],
  ['verified_cache', new Set(['verified_partial_cache', 'matching_segment_signature'])],
  ['patch_master_slice', new Set(['sliced_patch_master'])],
]);

function readSegmentDeliveryProvenance(record) {
  const provenance = record?.provenance;
  if (isPlainJsonObject(provenance) && SEGMENT_PROVENANCE_REASONS.get(provenance.kind)?.has(provenance.reason)) {
    return { kind: provenance.kind, reason: provenance.reason };
  }
  return { kind: 'unknown', reason: 'operation_not_recorded' };
}

function renderDeliveryProvenanceSummary(segments) {
  const counts = { rendered: 0, verified_cache: 0, patch_master_slice: 0, explicit_master: 0, tracked_master: 0, unknown: 0 };
  for (const { provenance } of segments) counts[provenance.kind] += 1;
  return { counts, rerenderedUntrustedPriorBatch: segments.filter((s) => s.provenance.reason === 'untrusted_prior_batch').length };
}

function runExportNle(compId, projectDir, flags) {
  const boolChk = validateBooleanFlags(flags);
  if (!boolChk.ok) {
    console.error(`[FAIL] ${boolChk.error}`);
    return 1;
  }
  for (const k of ['comp', 'master', 'out-dir', 'stems-dir', 'seg-dir', 'ffprobe-bin', 'ffmpeg-bin']) {
    const chk = validateNonEmptyStringFlag(flags, k);
    if (!chk.ok) {
      console.error(`[FAIL] ${chk.error}`);
      return 1;
    }
  }
  const resolvedComp = compId && !String(compId).startsWith('--') ? compId : (typeof flags.comp === 'string' ? flags.comp.trim() : 'MainComposition');
  const manifest = resolveRenderManifest(projectDir, resolvedComp, flags);
  if (!manifest) {
    console.error(`[FAIL] Cannot export NLE timeline: missing src/data/timeline.ts in ${projectDir}`);
    return 1;
  }
  const segDir = resolveDefaultSegDir(projectDir, resolvedComp, flags, { preferLegacyIfPresent: true });
  const outDir = typeof flags['out-dir'] === 'string'
    ? path.resolve(flags['out-dir'].trim())
    : path.join(projectDir, 'out', 'nle_relay');
  const safeNleOut = assertSafeProjectOutputPath(projectDir, outDir, 'export-nle --out-dir', {
    flags, outputs: ['timeline.fcpxml', 'timeline.edl', 'nle_relay_manifest.json'],
  });
  if (!safeNleOut.ok) {
    console.error(`[FAIL] ${safeNleOut.error}`);
    return 1;
  }
  fs.mkdirSync(outDir, { recursive: true });

  const plan = buildSegmentPlan(manifest, flags);
  const exactFps = manifest.fps;
  const ffprobe = resolveFfprobeBin(projectDir, flags);
  const { frameNum, frameDen, nominalFps } = resolveRationalFrameRateNode(exactFps);
  const frameDuration = `${frameNum}/${frameDen}s`;
  const toTime = (f) => {
    const rf = Math.max(0, Math.round(f));
    return rf === 0 ? '0s' : `${rf * frameNum}/${frameDen}s`;
  };
  const segItems = plan.map((seg) => {
    const absPath = path.join(segDir, seg.fileName);
    return {
      id: seg.id,
      title: seg.id,
      absPath,
      filePath: path.relative(outDir, absPath).replace(/\\/g, '/'),
      startFrame: seg.startFrame,
      endFrame: seg.endFrame,
      sourceStartFrame: 0,
      assetDurationFrames: Math.max(1, seg.endFrame - seg.startFrame + 1),
    };
  });
  const existingSegCount = segItems.filter((s) => fs.statSync(s.absPath, { throwIfNoEntry: false })?.isFile()).length;
  const missingMediaSet = new Set();
  const invalidMedia = [];
  const fpsTol = 0.01;
  const timelineDurSec = manifest.durationInFrames / exactFps;

  const segStatePath = path.join(segDir, 'segments_state.json');
  const hasSegStateFile = Boolean(fs.statSync(segStatePath, { throwIfNoEntry: false })?.isFile());
  const explicitMasterPath = typeof flags.master === 'string' && flags.master.trim().length > 0
    ? path.resolve(flags.master.trim())
    : null;
  let masterRelPath = null;
  let masterAbsPath = null;
  let masterAssetDurationFrames = manifest.durationInFrames;
  let masterHasAudio = true;
  const inspectMasterCandidate = (candidateAbs) => {
    const relHit = path.relative(outDir, candidateAbs).replace(/\\/g, '/');
    if (!fs.statSync(candidateAbs, { throwIfNoEntry: false })?.isFile()) {
      missingMediaSet.add(relHit);
      return false;
    }
    if (ffprobe) {
      const mp = probeNleMediaFile(ffprobe, candidateAbs, 'video', { allowShortAudio: Boolean(flags['allow-short-audio']), allowAudioOffset: Boolean(flags['allow-audio-offset']) });
      if (!mp.ok) {
        invalidMedia.push(`${relHit}: ${mp.error}`);
        return false;
      }
      if (mp.width !== manifest.width || mp.height !== manifest.height) {
        invalidMedia.push(`${relHit}: dimensions mismatch (actual ${mp.width}x${mp.height} vs timeline ${manifest.width}x${manifest.height})`);
        return false;
      }
      if (Math.abs(mp.fps - exactFps) > fpsTol) {
        invalidMedia.push(`${relHit}: fps mismatch (actual ${mp.fps.toFixed(3)} vs timeline ${exactFps})`);
        return false;
      }
      if (mp.actualFrames < manifest.durationInFrames) {
        invalidMedia.push(`${relHit}: decodable frames ${mp.actualFrames} < required ${manifest.durationInFrames}`);
        masterAssetDurationFrames = mp.actualFrames;
        return false;
      }
      masterAssetDurationFrames = mp.actualFrames;
      masterHasAudio = Boolean(mp.hasAudio);
    }
    return true;
  };
  const extractStateTimeMs = (record, filePath = null) => {
    if (isPlainJsonObject(record)) {
      if (typeof record.updatedAtMs === 'number' && Number.isFinite(record.updatedAtMs) && record.updatedAtMs > 0) {
        return record.updatedAtMs;
      }
      if (typeof record.updatedAtIso === 'string') {
        const parsedMs = Date.parse(record.updatedAtIso);
        if (Number.isFinite(parsedMs) && parsedMs > 0) return parsedMs;
      }
    }
    if (filePath) {
      const st = fs.statSync(filePath, { throwIfNoEntry: false });
      if (st && Number.isFinite(st.mtimeMs) && st.mtimeMs > 0) return st.mtimeMs;
    }
    return 0;
  };
  let preSegState = null;
  let preSegParseError = null;
  if (hasSegStateFile) {
    try {
      const parsedPre = JSON.parse(fs.readFileSync(segStatePath, 'utf8').replace(/^\uFEFF/, ''));
      if (isPlainJsonObject(parsedPre)) preSegState = parsedPre;
      else preSegParseError = 'segments_state.json: invalid segment cache state (expected JSON object)';
    } catch {
      preSegParseError = 'segments_state.json: corrupt/unparseable segment cache state';
    }
  }
  const segStateTimestampMs = hasSegStateFile ? extractStateTimeMs(preSegState, segStatePath) : 0;
  const isSegCacheHealthyForCurrent = () => {
    if (preSegState && !preSegParseError) {
      const sm = preSegState.manifest;
      const smMatch =
        isPlainJsonObject(sm) &&
        sm.compId === manifest.compId &&
        typeof sm.entry === 'string' &&
        sm.entry === manifest.entry &&
        (manifest.entryHash === null ? sm.entryHash === null : sm.entryHash === manifest.entryHash) &&
        sm.width === manifest.width &&
        sm.height === manifest.height &&
        sm.durationInFrames === manifest.durationInFrames &&
        Number.isFinite(sm.fps) &&
        Math.abs(sm.fps - exactFps) <= fpsTol &&
        typeof sm.propsHash === 'string' &&
        sm.propsHash === manifest.propsHash &&
        typeof sm.assetHash === 'string' &&
        sm.assetHash === manifest.assetHash;
      const hasPending = Array.isArray(preSegState.pendingSegments) && preSegState.pendingSegments.length > 0;
      const healthyMeta =
        typeof preSegState.status === 'string' &&
        preSegState.status === 'completed' &&
        typeof preSegState.renderRunId === 'string' &&
        preSegState.renderRunId.trim().length > 0 &&
        !hasPending &&
        isPlainJsonObject(preSegState.segments);
      if (smMatch && healthyMeta && segItems.every((s) => fs.statSync(s.absPath, { throwIfNoEntry: false })?.isFile())) {
        return true;
      }
    }
    return false;
  };
  const segManifestMatchesCurrent = Boolean(
    preSegState &&
      isPlainJsonObject(preSegState.manifest) &&
      preSegState.manifest.compId === manifest.compId &&
      preSegState.manifest.entry === manifest.entry &&
      (manifest.entryHash === null
        ? preSegState.manifest.entryHash === null
        : preSegState.manifest.entryHash === manifest.entryHash) &&
      preSegState.manifest.assetHash === manifest.assetHash &&
      preSegState.manifest.propsHash === manifest.propsHash
  );
  const validateAutoMasterProvenance = (candidateAbs) => {
    const relHit = path.relative(outDir, candidateAbs).replace(/\\/g, '/');
    const state = readMasterOutput(candidateAbs);
    if (!state.exists) {
      return {
        ok: false,
        error: `${relHit}: untracked master video missing ${MASTER_RENDER_STATE_FILE} (re-run render or pass --master)`,
      };
    }
    if (state.error || !state.data) {
      return { ok: false, error: `${relHit}: ${state.error || 'corrupt master render state'}` };
    }
    const rec = state.record;
    if (!isPlainJsonObject(rec)) {
      return {
        ok: false,
        error: `${relHit}: untracked master video missing from ${MASTER_RENDER_STATE_FILE} (re-run render or pass --master)`,
      };
    }
    const recTimeMs = extractStateTimeMs(rec, candidateAbs);
    if (rec.status !== 'completed') {
      return {
        ok: false,
        isBlockingFailure: rec.compId === manifest.compId,
        updatedAtMs: recTimeMs,
        error: `${relHit}: incomplete/failed master render (status=${rec.status ?? 'missing'}; re-run render or pass --master)`,
      };
    }
    if (typeof rec.renderRunId !== 'string' || rec.renderRunId.trim().length === 0) {
      return {
        ok: false,
        error: `${relHit}: untracked master render missing renderRunId (re-run render or pass --master)`,
      };
    }
    if (rec.compId !== manifest.compId) {
      return {
        ok: false,
        error: `${relHit}: master render belongs to composition '${rec.compId ?? 'unknown'}', expected '${manifest.compId}' (re-run render for ${manifest.compId} or pass --master)`,
      };
    }
    const entryMismatch =
      typeof rec.entry !== 'string' ||
      rec.entry !== manifest.entry ||
      (manifest.entryHash === null ? rec.entryHash !== null : rec.entryHash !== manifest.entryHash);
    if (entryMismatch) {
      return {
        ok: false,
        error: `${relHit}: master render belongs to entry '${rec.entry ?? 'unknown'}', expected '${manifest.entry}' (re-run render with --entry ${manifest.entry} or pass --master)`,
      };
    }
    const staleSpec =
      rec.width !== manifest.width ||
      rec.height !== manifest.height ||
      rec.durationInFrames !== manifest.durationInFrames ||
      !Number.isFinite(rec.fps) ||
      Math.abs(rec.fps - exactFps) > fpsTol ||
      typeof rec.propsHash !== 'string' ||
      rec.propsHash !== manifest.propsHash ||
      typeof rec.assetHash !== 'string' ||
      rec.assetHash !== manifest.assetHash;
    if (staleSpec) {
      return {
        ok: false,
        error: `${relHit}: stale master render (project, timeline, or props changed since render; re-run render or pass --master)`,
      };
    }
    if (typeof rec.sha256 !== 'string' || rec.sha256.trim().length === 0 || sha256File(candidateAbs) !== rec.sha256) {
      return {
        ok: false,
        error: `${relHit}: master video sha256 mismatch against ${MASTER_RENDER_STATE_FILE} (re-run render or pass --master)`,
      };
    }
    return { ok: true, updatedAtMs: recTimeMs };
  };
  if (explicitMasterPath) {
    masterRelPath = path.relative(outDir, explicitMasterPath).replace(/\\/g, '/');
    masterAbsPath = explicitMasterPath;
    inspectMasterCandidate(explicitMasterPath);
  } else if (!isSegCacheHealthyForCurrent()) {
    const hasSegArtifacts = existingSegCount > 0 || hasSegStateFile;
    const masterCandidates = [
      path.join(projectDir, 'out', `${resolvedComp}.mp4`),
      path.join(projectDir, 'out', `${resolvedComp}_stitched.mp4`),
      path.join(projectDir, 'out', 'output.mp4'),
    ];
    const existingCandidates = masterCandidates.filter((p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile());
    const dirState = readMasterRenderState(path.join(projectDir, 'out', 'output.mp4'));
    let latestFailedMasterMs = 0;
    let latestFailedMasterRec = null;
    if (dirState.exists && dirState.data?.outputs) {
      for (const rec of Object.values(dirState.data.outputs)) {
        if (!isPlainJsonObject(rec) || rec.compId !== manifest.compId || rec.status === 'completed') continue;
        if (typeof rec.entry === 'string' && rec.entry !== manifest.entry) continue;
        const recMs = extractStateTimeMs(rec);
        if (recMs >= latestFailedMasterMs) {
          latestFailedMasterMs = recMs;
          latestFailedMasterRec = rec;
        }
      }
    }
    if (existingCandidates.length > 0) {
      const checkedCandidates = existingCandidates.map((cand) => ({
        cand,
        provenance: validateAutoMasterProvenance(cand),
      }));
      const eligibleVerified = checkedCandidates
        .filter((c) => {
          if (!c.provenance.ok) return false;
          const candMs = c.provenance.updatedAtMs || 0;
          if (latestFailedMasterMs > 0 && candMs <= latestFailedMasterMs) return false;
          if (!hasSegArtifacts) return true;
          if (hasSegStateFile) {
            return segManifestMatchesCurrent ? candMs > segStateTimestampMs : candMs >= segStateTimestampMs;
          }
          return false;
        })
        .sort((a, b) => (b.provenance.updatedAtMs || 0) - (a.provenance.updatedAtMs || 0));
      const verified = eligibleVerified[0] || null;
      if (verified) {
        if (hasSegStateFile) {
          console.log(`[NLE Relay] Detected verified single-pass master (${path.basename(verified.cand)}) completed after prior segment cache; using recovered master.`);
        }
        if (inspectMasterCandidate(verified.cand)) {
          masterRelPath = path.relative(outDir, verified.cand).replace(/\\/g, '/');
          masterAbsPath = verified.cand;
        }
      } else if (!hasSegArtifacts) {
        const blockingFail = checkedCandidates.find((c) => !c.provenance.ok && c.provenance.isBlockingFailure);
        const firstErr =
          blockingFail?.provenance?.error ||
          checkedCandidates.find((c) => !c.provenance.ok && typeof c.provenance.error === 'string' && c.provenance.error.trim().length > 0)?.provenance?.error;
        if (firstErr) {
          invalidMedia.push(firstErr);
        } else if (latestFailedMasterRec) {
          const prevLabel = checkedCandidates
            .map((c) => path.relative(outDir, c.cand).replace(/\\/g, '/'))
            .filter(Boolean)
            .join(', ');
          invalidMedia.push(
            `${latestFailedMasterRec.fileName || `${resolvedComp}.mp4`}: newer incomplete/failed master render (status=${latestFailedMasterRec.status ?? 'missing'}${prevLabel ? `; supersedes prior ${prevLabel}` : ''}; re-run render or pass --master)`
          );
        } else {
          const fallbackRel = path.relative(outDir, checkedCandidates[0].cand).replace(/\\/g, '/');
          invalidMedia.push(`${fallbackRel}: master video is not eligible for current render state (re-run render or pass --master)`);
        }
      }
    } else if (!hasSegArtifacts) {
      if (dirState.exists && dirState.data?.outputs) {
        const failedRec = Object.values(dirState.data.outputs).find(
          (rec) =>
            isPlainJsonObject(rec) &&
            rec.compId === manifest.compId &&
            rec.status !== 'completed' &&
            (typeof rec.entry !== 'string' || rec.entry === manifest.entry)
        );
        if (failedRec) {
          invalidMedia.push(
            `${failedRec.fileName || `${resolvedComp}.mp4`}: incomplete/failed master render (status=${failedRec.status ?? 'missing'}; re-run render or pass --master)`
          );
        }
      }
    }
  }
  let segments;
  if (segItems.length === 0) {
    if (masterRelPath && manifest.durationInFrames > 0) {
      segments = [{
        id: resolvedComp,
        title: resolvedComp,
        absPath: masterAbsPath,
        filePath: masterRelPath,
        startFrame: 0,
        endFrame: manifest.durationInFrames - 1,
        sourceStartFrame: 0,
        assetDurationFrames: masterAssetDurationFrames,
      }];
    } else {
      console.error('[FAIL] Cannot export NLE timeline: no renderable scenes and no master video available (define SCENES or pass --master <video.mp4>).');
      return 1;
    }
  } else {
    segments = masterRelPath
      ? segItems.map((s) => ({
          id: s.id,
          title: s.title,
          absPath: masterAbsPath,
          filePath: masterRelPath,
          startFrame: s.startFrame,
          endFrame: s.endFrame,
          sourceStartFrame: s.startFrame,
          assetDurationFrames: masterAssetDurationFrames,
        }))
      : segItems;
  }

  const stemsDir = typeof flags['stems-dir'] === 'string' ? path.resolve(flags['stems-dir'].trim()) : path.join(projectDir, 'out', 'stems');
  const stemsManifestPath = path.join(stemsDir, 'stems_manifest.json');
  const audioStems = [];
  let stemsRemixGainDb = 0;
  if (fs.existsSync(stemsDir) && fs.existsSync(stemsManifestPath)) {
    let stemsManifest = null;
    let stemsManifestParseFailed = false;
    try {
      stemsManifest = JSON.parse(fs.readFileSync(stemsManifestPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      stemsManifestParseFailed = true;
      invalidMedia.push('stems_manifest.json: corrupt/unparseable audio stems manifest');
    }
    if (!stemsManifestParseFailed && (!isPlainJsonObject(stemsManifest) || !isPlainJsonObject(stemsManifest.stems))) {
      invalidMedia.push('stems_manifest.json: invalid audio stems manifest (expected object with stems map)');
    } else if (!stemsManifestParseFailed && stemsManifest) {
      if (Object.keys(stemsManifest.stems).length === 0) {
        invalidMedia.push('stems_manifest.json: stems map is empty (expected at least one audio stem entry)');
      }
      let parsedGainDb = null;
      let parsedLinGain = null;
      if (stemsManifest.remixGainDb !== undefined && stemsManifest.remixGainDb !== null) {
        if (typeof stemsManifest.remixGainDb !== 'number' || !Number.isFinite(stemsManifest.remixGainDb)) {
          invalidMedia.push(`stems_manifest.json: non-finite or non-numeric remixGainDb (${JSON.stringify(stemsManifest.remixGainDb)})`);
        } else {
          parsedGainDb = stemsManifest.remixGainDb;
        }
      }
      if (stemsManifest.remixLinearGain !== undefined && stemsManifest.remixLinearGain !== null) {
        if (typeof stemsManifest.remixLinearGain !== 'number' || !Number.isFinite(stemsManifest.remixLinearGain) || stemsManifest.remixLinearGain <= 0) {
          invalidMedia.push(`stems_manifest.json: invalid remixLinearGain (${JSON.stringify(stemsManifest.remixLinearGain)})`);
        } else {
          parsedLinGain = stemsManifest.remixLinearGain;
        }
      }
      if (parsedGainDb !== null && parsedLinGain !== null) {
        const linAsDb = 20 * Math.log10(parsedLinGain);
        if (Math.abs(linAsDb - parsedGainDb) > 0.05) {
          invalidMedia.push(
            `stems_manifest.json: conflicting remixGainDb (${parsedGainDb} dB) and remixLinearGain (${parsedLinGain} -> ${linAsDb.toFixed(3)} dB)`
          );
        }
        stemsRemixGainDb = parsedGainDb;
      } else if (parsedGainDb !== null) {
        stemsRemixGainDb = parsedGainDb;
      } else if (parsedLinGain !== null) {
        stemsRemixGainDb = 20 * Math.log10(parsedLinGain);
      }
      let realStemsRoot = null;
      try {
        realStemsRoot = fs.realpathSync(stemsDir);
      } catch {
        realStemsRoot = null;
      }
      for (const [role, info] of Object.entries(stemsManifest.stems)) {
        const relFile = typeof info === 'string' ? info : info?.file;
        if (typeof relFile !== 'string' || relFile.trim().length === 0) {
          invalidMedia.push(`stems_manifest.json[${role}]: missing stem file path`);
          continue;
        }
        const absStem = path.resolve(stemsDir, relFile);
        if (!isPathContainedInDataDir(stemsDir, absStem)) {
          invalidMedia.push(`stems_manifest.json[${role}]: stem path '${relFile}' escapes stems directory`);
          continue;
        }
        if (realStemsRoot && fs.existsSync(absStem)) {
          try {
            const realStem = fs.realpathSync(absStem);
            if (!isPathContainedInDataDir(realStemsRoot, realStem)) {
              invalidMedia.push(`stems_manifest.json[${role}]: stem symlink '${relFile}' escapes stems directory`);
              continue;
            }
          } catch {
            // IO errors surface during missing/ffprobe validation below
          }
        }
        let stemGainDb = 0;
        if (isPlainJsonObject(info) && info.gainDb !== undefined && info.gainDb !== null) {
          if (typeof info.gainDb !== 'number' || !Number.isFinite(info.gainDb)) {
            invalidMedia.push(`stems_manifest.json[${role}]: non-finite or non-numeric gainDb (${JSON.stringify(info.gainDb)})`);
          } else {
            stemGainDb = info.gainDb;
          }
        }
        const effectiveGainDb = Number((stemGainDb + stemsRemixGainDb).toFixed(3));
        audioStems.push({
          role,
          absPath: absStem,
          filePath: path.relative(outDir, absStem).replace(/\\/g, '/'),
          durationFrames: manifest.durationInFrames,
          gainDb: effectiveGainDb,
        });
      }
    }
  } else if (fs.existsSync(stemsDir)) {
    let realStemsRoot = null;
    try {
      realStemsRoot = fs.realpathSync(stemsDir);
    } catch {
      realStemsRoot = null;
    }
    for (const entry of fs.readdirSync(stemsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const f = entry.name;
      const lower = f.toLowerCase();
      if (!lower.endsWith('.wav') || lower === 'master_mix.wav') continue;
      const absStem = path.join(stemsDir, f);
      const stInfo = fs.statSync(absStem, { throwIfNoEntry: false });
      if (!stInfo || !stInfo.isFile()) continue;
      if (realStemsRoot) {
        try {
          const realStem = fs.realpathSync(absStem);
          if (!isPathContainedInDataDir(realStemsRoot, realStem)) {
            invalidMedia.push(`${path.relative(outDir, absStem).replace(/\\/g, '/')}: stem symlink '${f}' escapes stems directory`);
            continue;
          }
        } catch {
          continue;
        }
      }
      audioStems.push({
        role: f.slice(0, -4),
        absPath: absStem,
        filePath: path.relative(outDir, absStem).replace(/\\/g, '/'),
        durationFrames: manifest.durationInFrames,
        gainDb: 0,
      });
    }
  }

  if (flags['require-media'] && !ffprobe) {
    console.error('[FAIL] --require-media aborted export: ffprobe binary is required to verify source media fps & duration.');
    return 1;
  }
  const segmentDeliveryProvenance = new Map();
  if (!masterRelPath) {
    const priorInvalidCount = invalidMedia.length;
    let segState = null;
    if (hasSegStateFile) {
      try {
        const parsedSegState = JSON.parse(fs.readFileSync(segStatePath, 'utf8').replace(/^\uFEFF/, ''));
        if (!isPlainJsonObject(parsedSegState)) {
          invalidMedia.push('segments_state.json: invalid segment cache state (expected JSON object)');
        } else {
          segState = parsedSegState;
        }
      } catch {
        invalidMedia.push('segments_state.json: corrupt/unparseable segment cache state');
      }
      if (segState) {
        const sm = segState.manifest;
        if (!isPlainJsonObject(sm)) {
          invalidMedia.push('segments_state.json: missing/invalid manifest snapshot in segment cache (re-run render-segments or pass --master)');
        } else {
          const manifestStale =
            sm.compId !== manifest.compId ||
            typeof sm.entry !== 'string' ||
            sm.entry !== manifest.entry ||
            (manifest.entryHash === null ? sm.entryHash !== null : sm.entryHash !== manifest.entryHash) ||
            sm.width !== manifest.width ||
            sm.height !== manifest.height ||
            sm.durationInFrames !== manifest.durationInFrames ||
            !Number.isFinite(sm.fps) ||
            Math.abs(sm.fps - exactFps) > fpsTol ||
            typeof sm.propsHash !== 'string' ||
            sm.propsHash !== manifest.propsHash ||
            typeof sm.assetHash !== 'string' ||
            sm.assetHash !== manifest.assetHash;
          if (manifestStale) {
            invalidMedia.push('segments_state.json: stale segment cache (manifest differs from current project; re-run render-segments or pass --master)');
          }
        }
        const hasPendingSegs = Array.isArray(segState.pendingSegments) && segState.pendingSegments.length > 0;
        const missingStateMeta =
          typeof segState.status !== 'string' ||
          segState.status.trim().length === 0 ||
          typeof segState.renderRunId !== 'string' ||
          segState.renderRunId.trim().length === 0;
        if (missingStateMeta) {
          invalidMedia.push(
            'segments_state.json: legacy/untracked segment cache missing completion status or renderRunId (re-run render-segments to verify or pass --master)'
          );
        } else if (segState.status !== 'completed' || hasPendingSegs) {
          const pendingDesc = hasPendingSegs ? `, pending=${segState.pendingSegments.join(',')}` : '';
          invalidMedia.push(
            `segments_state.json: incomplete/interrupted segment render (status=${segState.status}${pendingDesc}; re-run render-segments to complete or pass --master)`
          );
        } else if (!isPlainJsonObject(segState.segments)) {
          invalidMedia.push('segments_state.json: invalid segments map (re-run render-segments or pass --master)');
        }
      }
    } else if (existingSegCount > 0) {
      invalidMedia.push('segments_state.json: missing segment cache state for existing segments (re-run render-segments or pass --master)');
    }
    const verifiedState = Boolean(segState) && invalidMedia.length === priorInvalidCount;
    for (const s of segments) {
      if (!fs.statSync(s.absPath, { throwIfNoEntry: false })?.isFile()) {
        missingMediaSet.add(s.filePath);
      } else {
        const invalidBeforeSegment = invalidMedia.length;
        let trackedRecord;
        if (segState && isPlainJsonObject(segState.segments)) {
          const rec = segState.segments[s.id];
          const expectedDurF = Math.max(1, s.endFrame - s.startFrame + 1);
          if (!isPlainJsonObject(rec)) {
            invalidMedia.push(`${s.filePath}: segment '${s.id}' missing or invalid in segments_state.json (stale/untracked segment cache)`);
          } else if (rec.status !== 'ready') {
            invalidMedia.push(`${s.filePath}: segment '${s.id}' is incomplete (status=${rec.status ?? 'missing'})`);
          } else if (
            typeof rec.renderRunId !== 'string' ||
            rec.renderRunId.trim().length === 0 ||
            typeof segState.renderRunId !== 'string' ||
            rec.renderRunId !== segState.renderRunId
          ) {
            invalidMedia.push(`${s.filePath}: segment '${s.id}' belongs to a stale or untracked render run`);
          } else if (
            (rec.width !== undefined && rec.width !== manifest.width) ||
            (rec.height !== undefined && rec.height !== manifest.height)
          ) {
            invalidMedia.push(`${s.filePath}: segment '${s.id}' dimensions mismatch in segments_state.json (${rec.width}x${rec.height} vs ${manifest.width}x${manifest.height})`);
          } else if (
            rec.startFrame !== s.startFrame ||
            rec.endFrame !== s.endFrame ||
            (rec.frameCount !== undefined && rec.frameCount !== expectedDurF)
          ) {
            invalidMedia.push(`${s.filePath}: stale segment range in segments_state.json (cached ${rec.startFrame}-${rec.endFrame} vs current ${s.startFrame}-${s.endFrame})`);
          } else if (typeof rec.sha256 !== 'string' || rec.sha256.trim().length === 0 || sha256File(s.absPath) !== rec.sha256) {
            invalidMedia.push(`${s.filePath}: segment sha256 mismatch or missing against segments_state.json`);
          } else {
            trackedRecord = rec;
          }
        }
        if (ffprobe) {
          const vp = probeNleMediaFile(ffprobe, s.absPath, 'video', { allowShortAudio: Boolean(flags['allow-short-audio']), allowAudioOffset: Boolean(flags['allow-audio-offset']) });
          const durF = Math.max(1, s.endFrame - s.startFrame + 1);
          const reqOutFrame = s.sourceStartFrame + durF;
          if (!vp.ok) {
            invalidMedia.push(`${s.filePath}: ${vp.error}`);
          } else if (vp.width !== manifest.width || vp.height !== manifest.height) {
            invalidMedia.push(`${s.filePath}: dimensions mismatch (actual ${vp.width}x${vp.height} vs timeline ${manifest.width}x${manifest.height})`);
          } else if (Math.abs(vp.fps - exactFps) > fpsTol) {
            invalidMedia.push(`${s.filePath}: fps mismatch (actual ${vp.fps.toFixed(3)} vs timeline ${exactFps})`);
          } else if (vp.actualFrames < reqOutFrame) {
            invalidMedia.push(`${s.filePath}: decodable frames ${vp.actualFrames} < required ${reqOutFrame}`);
            s.assetDurationFrames = vp.actualFrames;
            s.hasAudio = Boolean(vp.hasAudio);
          } else {
            s.assetDurationFrames = vp.actualFrames;
            s.hasAudio = Boolean(vp.hasAudio);
          }
        }
        if (verifiedState && trackedRecord && invalidMedia.length === invalidBeforeSegment) {
          segmentDeliveryProvenance.set(s.id, readSegmentDeliveryProvenance(trackedRecord));
        }
      }
    }
  }
  for (const st of audioStems) {
    if (!fs.statSync(st.absPath, { throwIfNoEntry: false })?.isFile()) {
      missingMediaSet.add(st.filePath);
    } else if (ffprobe) {
      const ap = probeNleMediaFile(ffprobe, st.absPath, 'audio');
      if (!ap.ok) {
        invalidMedia.push(`${st.filePath}: ${ap.error}`);
      } else {
        const actualAudioFrames = Math.max(1, Math.round(ap.durationSec * exactFps));
        st.assetDurationFrames = actualAudioFrames;
        st.clipDurationFrames = Math.min(st.durationFrames, actualAudioFrames);
        if (ap.channels) st.audioChannels = ap.channels;
        if (ap.sampleRate) st.audioRate = ap.sampleRate;
        if (!flags['allow-short-audio'] && ap.durationSec < timelineDurSec - 0.15) {
          invalidMedia.push(`${st.filePath}: duration ${ap.durationSec.toFixed(3)}s < timeline ${timelineDurSec.toFixed(3)}s`);
        }
      }
    }
  }
  const missingMedia = [...missingMediaSet];
  if (missingMedia.length > 0) {
    console.warn(`[WARN] NLE export references ${missingMedia.length} missing media file(s): ${missingMedia.join(', ')}`);
  }
  if (invalidMedia.length > 0) {
    console.warn(`[WARN] NLE export detected ${invalidMedia.length} invalid/incompatible media file(s): ${invalidMedia.join(' | ')}`);
  }
  if (flags['require-media'] && (missingMedia.length > 0 || invalidMedia.length > 0)) {
    console.error(`[FAIL] --require-media aborted export due to missing/invalid media (${missingMedia.length} missing, ${invalidMedia.length} invalid).`);
    return 1;
  }

  const projectName = path.basename(projectDir);
  const segAssets = masterRelPath
    ? [
        `    <asset id="r_v1" name="${xmlEscNode(resolvedComp)}" start="0s" duration="${toTime(masterAssetDurationFrames)}" hasVideo="1" format="r1" hasAudio="${masterHasAudio ? '1' : '0'}">`,
        `      <media-rep kind="original-media" src="${xmlEscNode(toFcpxmlMediaSrcNode(masterRelPath))}"/>`,
        '    </asset>',
      ].join('\n')
    : segments.map((s, i) => {
        const assetDurF = Math.max(1, s.assetDurationFrames || (s.endFrame - s.startFrame + 1));
        return [
          `    <asset id="r_v${i + 1}" name="${xmlEscNode(s.id)}" start="0s" duration="${toTime(assetDurF)}" hasVideo="1" format="r1" hasAudio="${s.hasAudio !== false ? '1' : '0'}">`,
          `      <media-rep kind="original-media" src="${xmlEscNode(toFcpxmlMediaSrcNode(s.filePath))}"/>`,
          '    </asset>',
        ].join('\n');
      }).join('\n');
  const stemAssets = audioStems.map((st, i) => {
    const stemCh = Number.isFinite(Number(st.audioChannels)) && Number(st.audioChannels) > 0 ? Math.round(Number(st.audioChannels)) : 2;
    const stemRate = Number.isFinite(Number(st.audioRate)) && Number(st.audioRate) > 0 ? Math.round(Number(st.audioRate)) : 48000;
    return [
      `    <asset id="r_a${i + 1}" name="${xmlEscNode(st.role)}" start="0s" duration="${toTime(st.assetDurationFrames ?? st.durationFrames)}" hasAudio="1" audioSources="1" audioChannels="${stemCh}" audioRate="${stemRate}">`,
      `      <media-rep kind="original-media" src="${xmlEscNode(toFcpxmlMediaSrcNode(st.filePath))}"/>`,
      '    </asset>',
    ].join('\n');
  }).join('\n');
  const firstSegSrcIn = segments.length > 0 ? Math.max(0, Math.round(segments[0].sourceStartFrame ?? 0)) : 0;
  const attachedStems = audioStems.map((st, i) => {
    const attrs = `ref="r_a${i + 1}" lane="-${i + 1}" offset="${toTime(firstSegSrcIn)}" name="${xmlEscNode(st.role)}" start="0s" duration="${toTime(st.clipDurationFrames ?? st.durationFrames)}" audioRole="${xmlEscNode(st.role)}"`;
    const gDb = Number(st.gainDb);
    if (Number.isFinite(gDb) && Math.abs(gDb) >= 0.001) {
      return `            <asset-clip ${attrs}>\n              <adjust-volume amount="${gDb}dB"/>\n            </asset-clip>`;
    }
    return `            <asset-clip ${attrs}/>`;
  }).join('\n');
  const markersBySeg = segments.map(() => []);
  for (const c of manifest.cues) {
    const sf = Math.max(0, Math.round(c.startSec * exactFps));
    const df = Math.max(1, Math.round(Math.max(0.05, c.endSec - c.startSec) * exactFps));
    let segIdx = segments.findIndex((seg) => sf >= seg.startFrame && sf <= seg.endFrame);
    if (segIdx < 0) {
      segIdx = sf < segments[0].startFrame ? 0 : segments.length - 1;
    }
    const targetSeg = segments[segIdx];
    const clampedTimelineStart = Math.max(targetSeg.startFrame, Math.min(targetSeg.endFrame, sf));
    const localStart = targetSeg.sourceStartFrame + (clampedTimelineStart - targetSeg.startFrame);
    const localDur = Math.max(1, Math.min(df, (targetSeg.endFrame + 1) - clampedTimelineStart));
    markersBySeg[segIdx].push(
      `            <marker start="${toTime(localStart)}" duration="${toTime(localDur)}" value="${xmlEscNode(c.speaker ? `[${c.speaker}] ${c.text}` : c.text)}"/>`
    );
  }
  const videoHasAudio = masterRelPath ? Boolean(masterHasAudio) : segments.some((s) => s.hasAudio !== false);
  const muteVideoAudio = videoHasAudio && audioStems.length > 0 && !Boolean(flags['keep-video-audio']);
  const volumeAdjustLine = muteVideoAudio ? '            <adjust-volume amount="-96dB"/>' : '';
  const spineClips = segments.map((s, i) => {
    const durF = Math.max(1, s.endFrame - s.startFrame + 1);
    const refId = masterRelPath ? 'r_v1' : `r_v${i + 1}`;
    const segHasAudio = masterRelPath ? Boolean(masterHasAudio) : s.hasAudio !== false;
    const segVolLine = segHasAudio ? volumeAdjustLine : '';
    const segMarkers = markersBySeg[i].join('\n');
    const nestedParts = i === 0
      ? [segVolLine, attachedStems, segMarkers].filter(Boolean)
      : [segVolLine, segMarkers].filter(Boolean);
    const nested = nestedParts.length > 0 ? `\n${nestedParts.join('\n')}\n          ` : '';
    return `          <asset-clip ref="${refId}" offset="${toTime(s.startFrame)}" name="${xmlEscNode(s.id)}" start="${toTime(s.sourceStartFrame)}" duration="${toTime(durF)}"${nested ? `>${nested}</asset-clip>` : '/>'}`;
  }).join('\n');

  const fcpxml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE fcpxml>',
    '<fcpxml version="1.9">',
    '  <resources>',
    `    <format id="r1" name="FFVideoFormat${manifest.height}p${nominalFps}" frameDuration="${frameDuration}" width="${manifest.width}" height="${manifest.height}"/>`,
    segAssets,
    stemAssets,
    '  </resources>',
    `  <library><event name="${xmlEscNode(projectName)}">`,
    `    <project name="${xmlEscNode(projectName)}">`,
    `      <sequence format="r1" duration="${toTime(manifest.durationInFrames)}" tcStart="0s" tcFormat="NDF">`,
    '        <spine>',
    spineClips,
    '        </spine>',
    '      </sequence>',
    '    </project>',
    '  </event></library>',
    '</fcpxml>\n',
  ].filter(Boolean).join('\n');

  const sanitizeEdlTextNode = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  const sanitizeEdlMediaPathNode = (v, { allowPipe = true } = {}) => {
    const s = String(v ?? '').replace(/\\/g, '/');
    if (!s || /[\x00-\x1f\x7f]/.test(s) || s !== s.trim()) {
      return { ok: false, value: '', error: `unrepresentable control or boundary whitespace in media path ${JSON.stringify(s)}` };
    }
    if (!allowPipe && s.includes('|')) {
      return { ok: false, value: '', error: `audio stem path contains '|' delimiter (${JSON.stringify(s)})` };
    }
    return { ok: true, value: s, error: null };
  };
  const edlLines = [`TITLE: ${sanitizeEdlTextNode(projectName)}`, 'FCM: NON-DROP FRAME', ''];
  let evtIdx = 1;
  const expectedVideoTracks = [];
  for (const s of segments) {
    const durF = Math.max(1, s.endFrame - s.startFrame + 1);
    const rawReel = s.id.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
    const reel = (rawReel || `REEL${String(evtIdx).padStart(4, '0')}`).padEnd(8, ' ');
    const srcIn = s.sourceStartFrame;
    const srcOut = s.sourceStartFrame + durF;
    const segHasAudio = masterRelPath ? Boolean(masterHasAudio) : s.hasAudio !== false;
    const edlTrack = (segHasAudio && !muteVideoAudio) ? 'B' : 'V';
    expectedVideoTracks.push(edlTrack);
    const safeSegPath = sanitizeEdlMediaPathNode(s.filePath, { allowPipe: true });
    if (!safeSegPath.ok) {
      console.error(`[FAIL] Cannot write EDL video clip path: ${safeSegPath.error}`);
      return 1;
    }
    edlLines.push(`${String(evtIdx++).padStart(3, '0')}  ${reel} ${edlTrack}     C        ${framesToSmpteNode(srcIn, nominalFps)} ${framesToSmpteNode(srcOut, nominalFps)} ${framesToSmpteNode(s.startFrame, nominalFps)} ${framesToSmpteNode(s.endFrame + 1, nominalFps)}`);
    edlLines.push(`* FROM CLIP NAME: ${safeSegPath.value}`);
  }
  for (const st of audioStems) {
    const clipDurF = st.clipDurationFrames ?? st.durationFrames;
    const rawReel = st.role.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
    const reel = (rawReel || `AUD${String(evtIdx).padStart(5, '0')}`).padEnd(8, ' ');
    const safeStemRole = sanitizeEdlMediaPathNode(st.role, { allowPipe: false });
    if (!safeStemRole.ok) {
      console.error(`[FAIL] Cannot write EDL audio stem role: ${safeStemRole.error}`);
      return 1;
    }
    const safeStemPath = sanitizeEdlMediaPathNode(st.filePath, { allowPipe: false });
    if (!safeStemPath.ok) {
      console.error(`[FAIL] Cannot write EDL audio stem path: ${safeStemPath.error}`);
      return 1;
    }
    edlLines.push(`${String(evtIdx++).padStart(3, '0')}  ${reel} A     C        ${framesToSmpteNode(0, nominalFps)} ${framesToSmpteNode(clipDurF, nominalFps)} ${framesToSmpteNode(0, nominalFps)} ${framesToSmpteNode(clipDurF, nominalFps)}`);
    const gDb = Number(st.gainDb);
    const gainNote = Number.isFinite(gDb) && Math.abs(gDb) >= 0.001 ? ` | GAIN: ${gDb > 0 ? '+' : ''}${gDb}dB` : '';
    edlLines.push(`* AUDIO STEM ROLE: ${safeStemRole.value} | FILE: ${safeStemPath.value}${gainNote}`);
  }
  for (const c of manifest.cues) {
    edlLines.push(`* LOC: ${framesToSmpteNode(Math.round(c.startSec * exactFps), nominalFps)} YELLOW  ${sanitizeEdlTextNode(c.text)}`);
  }
  const edl = edlLines.join('\n') + '\n';

  // Round-trip self-check before writing NLE relay files to disk
  const roundTripCheck = validateNleTimelineRoundTrip(fcpxml, edl, {
    fps: exactFps,
    totalFrames: manifest.durationInFrames,
    segmentCount: segments.length,
    stemCount: audioStems.length,
    outDir,
    verifyExistingMedia: Boolean(flags['require-media']),
    expectMutedVideoAudio: muteVideoAudio,
    expectedVideoTracks,
    segments: segments.map((s) => ({
      id: s.id,
      filePath: s.filePath,
      startFrame: s.startFrame,
      endFrame: s.endFrame,
      sourceStartFrame: s.sourceStartFrame,
      assetDurationFrames: s.assetDurationFrames,
    })),
    audioStems: audioStems.map((st) => ({
      role: st.role,
      filePath: st.filePath,
      clipDurationFrames: st.clipDurationFrames ?? st.durationFrames,
      assetDurationFrames: st.assetDurationFrames ?? st.durationFrames,
      gainDb: st.gainDb ?? 0,
    })),
  });
  if (!roundTripCheck.ok) {
    console.error(`[FAIL] NLE round-trip validation failed: ${roundTripCheck.errors.join('; ')}`);
    return 1;
  }

  const masterDeliveryProvenance = masterRelPath
    ? explicitMasterPath
      ? { kind: 'explicit_master', reason: 'selected_with_master_option' }
      : { kind: 'tracked_master', reason: 'matched_master_render_record' }
    : null;
  const cleanSegments = segments.map(({ absPath: _abs, ...rest }) => ({
    ...rest,
    provenance: masterDeliveryProvenance || segmentDeliveryProvenance.get(rest.id) || {
      kind: 'unknown',
      reason: 'segment_not_verified',
    },
  }));
  const provenanceSummary = renderDeliveryProvenanceSummary(cleanSegments);
  const cleanAudioStems = audioStems.map(({ absPath: _abs, ...rest }) => rest);
  const fcpxmlPath = path.join(outDir, 'timeline.fcpxml');
  const edlPath = path.join(outDir, 'timeline.edl');
  const metaPath = path.join(outDir, 'nle_relay_manifest.json');
  fs.writeFileSync(fcpxmlPath, fcpxml, 'utf8');
  fs.writeFileSync(edlPath, edl, 'utf8');
  fs.writeFileSync(
    metaPath,
    JSON.stringify({
      version: resolveRuntimePluginVersion(),
      compId: manifest.compId,
      entry: manifest.entry,
      entryHash: manifest.entryHash,
      fps: exactFps,
      frameDuration,
      width: manifest.width,
      height: manifest.height,
      totalFrames: manifest.durationInFrames,
      mediaMode: masterRelPath ? (explicitMasterPath ? 'master-explicit' : 'master-fallback') : 'segments',
      videoHasAudio,
      videoAudioMuted: muteVideoAudio,
      stemsRemixGainDb: Number(stemsRemixGainDb.toFixed(3)),
      missingMedia,
      invalidMedia,
      segments: cleanSegments,
      provenanceSummary,
      audioStems: cleanAudioStems,
      cueCount: manifest.cues.length,
    }, null, 2) + '\n',
    'utf8'
  );

  console.log(`[NLE Relay] Exported FCPXML v1.9 + CMX3600 EDL (${segments.length} segments, ${audioStems.length} audio stems, ${manifest.durationInFrames} frames @ ${exactFps}fps):`);
  console.log(`  - ${fcpxmlPath}`);
  console.log(`  - ${edlPath}`);
  const { counts, rerenderedUntrustedPriorBatch } = provenanceSummary;
  console.log(`【素材来源】本轮渲染 ${counts.rendered} 段 · 可信缓存 ${counts.verified_cache} 段 · 成片切片 ${counts.patch_master_slice} 段 · 手选母片 ${counts.explicit_master} 段 · 自动匹配母片 ${counts.tracked_master} 段 · 未知 ${counts.unknown} 段`);
  if (rerenderedUntrustedPriorBatch > 0) {
    const rerendered = cleanSegments.filter((s) => s.provenance.reason === 'untrusted_prior_batch');
    const listed = rerendered.slice(0, 8).map((s) => JSON.stringify(s.id)).join('、');
    console.log(`【素材来源】${rerenderedUntrustedPriorBatch} 段因旧缓存批次未经验证而重新渲染：${listed}${rerendered.length > 8 ? ' 等（详见 JSON）' : ''}。`);
  }
  console.log('NLE_RELAY_EXPORT_OK=1');
  return 0;
}

async function runSelfTest() {
  const td = fs.mkdtempSync(path.join(os.tmpdir(), 'qa_gate_selftest_'));
  let code = 1;
  try {
    const srcDir = path.join(td, 'src');
    const dataDir = path.join(srcDir, 'data');
    const pubDir = path.join(td, 'public');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(pubDir, { recursive: true });

    const durKey = ['CONTENT', 'DURATION', 'SEC'].join('_');
    const cuesKey = ['SUBTITLE', 'CUES'].join('_');
    const goodTl = [
      'export const FPS = 24;',
      'export const WIDTH = 1920;',
      'export const HEIGHT = 1080;',
      `export const ${durKey} = 10;`,
      'export const CREDIT_DURATION_SEC = 3.5;',
      "export const SCENES = [{ id: 'act-1', startSec: 0, endSec: 5, eyebrow: 'A1', title: '山河序', subtitle: '第一幕' }, { id: 'act-2', startSec: 5, endSec: 10, eyebrow: 'A2', title: '星海途', subtitle: '第二幕' }];",
      `export const ${cuesKey} = [\n  { startSec: 0.5, endSec: 3.0, text: '首句合规字幕' },\n  { startSec: 3.2, endSec: 6.0, text: '第二句合规字幕' },\n];`,
    ].join('\n');
    fs.writeFileSync(path.join(dataDir, 'timeline.ts'), goodTl, 'utf8');
    {
      const errors=[];
      const cues=parseSrtFileStrict('1\n00:00:00,000 --> 00:00:01,000\n1 < 2，3 > 2\n<i>守纪 &amp; 互助</i>\n\n2\n00:00:02,000 --> 00:00:03,000\n&amp;lt;b&amp;gt;\n','test.srt',errors);
      if (errors.length || cues[0]?.text!=='1 < 2，3 > 2\n守纪 & 互助' || cues[1]?.text!=='&lt;b&gt;') throw new Error('SRT 正文被误删或二次解码');
      const prop=(v)=>({props:JSON.stringify({customFlag:true,sceneOverrides:{'act-1':{durationScale:v}}})});
      for (const scale of [1.8,'1.8']) {
        const m=resolveRenderManifest(td,'MainComposition',prop(scale));
        if (m.durationInFrames!==336 || m.effectiveProps.sceneOverrides['act-1'].durationScale!==1.8 ||
            !m.effectiveProps.customFlag) throw new Error('倍率或扩展参数不一致');
      }
      for (const value of [true,[2],null,'','invalid',0,-1]) {
        let caught=false;
        try { resolveRenderManifest(td,'MainComposition',prop(value)); }
        catch(e) { caught=e instanceof ProjectChoicesError && /durationScale/.test(e.message); }
        if (!caught) throw new Error('应拒绝非法倍率');
      }
    }
    fs.writeFileSync(path.join(pubDir, 'ok.srt'), '1\n00:00:00,500 --> 00:00:02,000\n第一行\n\n2\n00:00:02,200 --> 00:00:04,500\n第二行\n', 'utf8');
    if (runGate1(td, { 'no-tsc': true }) !== 0) {
      throw new Error('Expected compliant fixture to pass Gate 1');
    }

    // 1. Zero-file directory must fail Gate 1
    const emptyDir = path.join(td, 'empty_proj');
    fs.mkdirSync(emptyDir, { recursive: true });
    if (runGate1(emptyDir, { 'no-tsc': true, src: 'missing_src' }) === 0) {
      throw new Error('Expected zero-file directory to fail Gate 1');
    }

    // 2. Overlapping, negative & mm>=60 SRT must fail Gate 1
    fs.writeFileSync(path.join(pubDir, 'bad.srt'), '1\n00:00:01,000 --> 00:00:03,000\n第一行\n\n2\n00:00:02,500 --> 00:00:04,000\n重叠\n', 'utf8');
    if (runGate1(td, { 'no-tsc': true }) === 0) throw new Error('Expected overlapping SRT to fail Gate 1');
    fs.writeFileSync(path.join(pubDir, 'bad.srt'), '1\n-00:00:01,000 --> 00:00:02,000\n负时间\n', 'utf8');
    if (runGate1(td, { 'no-tsc': true }) === 0) throw new Error('Expected negative SRT timestamp to fail Gate 1');
    fs.writeFileSync(path.join(pubDir, 'bad.srt'), '1\n00:65:01,000 --> 00:66:02,000\n超限分秒\n', 'utf8');
    if (runGate1(td, { 'no-tsc': true }) === 0) throw new Error('Expected mm>=60 SRT timestamp to fail Gate 1');
    fs.unlinkSync(path.join(pubDir, 'bad.srt'));

    // 3. Reversed constant GLSL smoothstep must fail Gate 1
    const shaderPath = path.join(srcDir, 'bad_shader.ts');
    fs.writeFileSync(
      shaderPath,
      `export const SH = \`${'#version ' + '300 es'}\nprecision highp float;\nfloat f(float u){ return ${'smooth' + 'step'}(1.0, 0.0, u); }\n\`;\n`,
      'utf8'
    );
    if (runGate1(td, { 'no-tsc': true }) === 0) throw new Error('Expected reversed smoothstep to fail Gate 1');
    fs.unlinkSync(shaderPath);

    // 4. Negative TS startSec and out-of-bounds cue must fail Gate 1
    fs.writeFileSync(
      path.join(dataDir, 'timeline.ts'),
      `export const ${durKey} = 10;\nexport const ${cuesKey} = [{ startSec: -0.5, endSec: 2.0, text: '负起点' }];\n`,
      'utf8'
    );
    if (runGate1(td, { 'no-tsc': true }) === 0) throw new Error('Expected negative startSec cue to fail Gate 1');
    fs.writeFileSync(
      path.join(dataDir, 'timeline.ts'),
      `export const ${durKey} = 10;\nexport const ${cuesKey} = [{ startSec: 8, endSec: 11.5, text: '越界尾屏' }];\n`,
      'utf8'
    );
    if (runGate1(td, { 'no-tsc': true }) === 0) throw new Error('Expected out-of-bounds cue to fail Gate 1');

    // Restore valid 24fps timeline
    fs.writeFileSync(path.join(dataDir, 'timeline.ts'), goodTl, 'utf8');

    // 5. OpenType cmap missing glyph test against bundled ZCOOLXiaoWei-Regular.ttf
    const bundledXiaoWei = path.resolve(
      path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')),
      '../resources/fonts/ZCOOLXiaoWei-Regular.ttf'
    );
    if (fs.existsSync(bundledXiaoWei)) {
      const fontsDir = path.join(pubDir, 'fonts');
      fs.mkdirSync(fontsDir, { recursive: true });
      fs.copyFileSync(bundledXiaoWei, path.join(fontsDir, 'ZCOOLXiaoWei-Regular.ttf'));
      if (runGate1(td, { 'no-tsc': true }) !== 0) {
        throw new Error('Expected bundled ZCOOLXiaoWei-Regular.ttf to cover compliant cues');
      }
      fs.writeFileSync(path.join(pubDir, 'rare.srt'), `1\n00:00:06,200 --> 00:00:07,500\n${String.fromCodePoint(0x20000)}\n`, 'utf8');
      if (runGate1(td, { 'no-tsc': true }) === 0) {
        throw new Error('Expected rare Ext-B CJK char missing from local cmap to fail Gate 1');
      }
      fs.unlinkSync(path.join(pubDir, 'rare.srt'));
    }

    // 6. Preview validation (--dry-run must NOT bypass NaN; --scene auto reads FPS=24)
    if (runPreview('MainComposition', '0-NaN', td, { 'dry-run': true }) === 0) {
      throw new Error('Expected NaN preview range to fail even under --dry-run');
    }
    if (runPreview('MainComposition', '0-4', td, { 'dry-run': true, scale: 'NaN' }) === 0) {
      throw new Error('Expected NaN scale to fail even under --dry-run');
    }
    if (runPreview('MainComposition', undefined, td, { scene: 'act-2', 'dry-run': true }) !== 0) {
      throw new Error('Expected preview --scene act-2 --dry-run to succeed');
    }
    const previewCheck = spawnSync(process.execPath, [
      process.argv[1], 'preview', 'MainComposition', '9.8-10', '--project', td, '--fps', '30', '--dry-run',
    ], { encoding: 'utf8' });
    if (previewCheck.status !== 0 ||
        !previewCheck.stdout.includes('--frames=294-299') ||
        !previewCheck.stdout.includes('--fps=30 --duration=300')) {
      throw new Error('Preview did not pass the override frame rate and matching frame count to Remotion');
    }

    // 7. Deliverables export
    const delivOut = path.join(td, 'out', 'deliverables');
    if (runDeliverables(td, { 'out-dir': delivOut }) !== 0) {
      throw new Error('Expected deliverables export to succeed');
    }
    if (!fs.existsSync(path.join(delivOut, 'subtitles.srt')) ||
        !fs.existsSync(path.join(delivOut, 'shot_sheet.json')) ||
        !fs.existsSync(path.join(delivOut, 'shot_sheet.csv'))) {
      throw new Error('Expected deliverables files to be created');
    }

    // 输出组必须整体预检，避免写完字幕才发现清单覆盖了输入参数。
    const guardDir = path.join(td, 'out', 'input-collision');
    fs.mkdirSync(guardDir, { recursive: true });
    const guardProps = path.join(guardDir, 'render_manifest.json');
    const guardText = '{"variant":"A"}';
    fs.writeFileSync(guardProps, guardText);
    if (runManifest('MainComposition', td, { props: guardProps, out: guardProps }) !== 1 ||
        runDeliverables(td, { props: guardProps, 'out-dir': guardDir }) !== 1 ||
        fs.readFileSync(guardProps, 'utf8') !== guardText || fs.readdirSync(guardDir).length !== 1) {
      throw new Error('Manifest or deliverables overwrote an input or wrote a partial output set');
    }
    const relayProps = path.join(guardDir, 'nle_relay_manifest.json');
    fs.writeFileSync(relayProps, guardText);
    if (runExportNle('MainComposition', td, { props: relayProps, 'out-dir': guardDir }) !== 1 ||
        fs.readFileSync(relayProps, 'utf8') !== guardText || fs.readdirSync(guardDir).length !== 2) {
      throw new Error('NLE output must not replace --props');
    }
    console.log('OUTPUT_INPUT_COLLISION_GUARD_OK=1');

    const linkedLibrary = path.join(td, 'library');
    const linkedAsset = path.join(linkedLibrary, 'tile.svg');
    const linkedDir = path.join(pubDir, 'shared');
    fs.mkdirSync(linkedLibrary);
    fs.symlinkSync(linkedLibrary, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      fs.writeFileSync(linkedAsset, 'red');
      const linkedHash = computeProjectAssetHash(td);
      fs.writeFileSync(linkedAsset, 'tan');
      if (linkedHash === computeProjectAssetHash(td)) throw new Error('Linked asset content missing from segment fingerprint');
      for (const target of [pubDir, path.dirname(td)]) {
        const loop = path.join(linkedLibrary, 'invalid');
        fs.symlinkSync(target, loop, process.platform === 'win32' ? 'junction' : 'dir');
        try {
          computeProjectAssetHash(td);
          throw new Error('Unsafe render input was accepted');
        } catch (err) {
          if (!/cyclic render input|outside allowed project directories/.test(err.message)) throw err;
        } finally {
          fs.unlinkSync(loop);
        }
      }
    } finally {
      fs.unlinkSync(linkedDir);
    }
    console.log('LINKED_RENDER_INPUTS_OK=1');

    // 8. Gate 4 unit regressions: NaN bitrate, missing ffmpeg -> UNVERIFIED, loudnorm -inf -> fail, volumedetect=-1.4dB vs loudnorm=+2.52dBTP -> BLOCKED
    if (evaluateBitrateCheck('NaN', 10).ok !== false) {
      throw new Error('Expected NaN bitrate to fail check');
    }
    const lnSilent = parseAudioAnalysisOutput('loudnorm', 0, '[Parsed_loudnorm_0] {\n  "input_i" : "-inf",\n  "input_tp" : "-inf"\n}');
    if (!lnSilent || lnSilent.meanDb !== -Infinity) {
      throw new Error('Expected loudnorm -inf LUFS parser to succeed');
    }
    const tpTrapDec = evaluateAudioMetricsDecision(
      { tool: 'loudnorm', meanDb: -14.2, peakDb: 2.52, unit: 'LUFS/dBTP' },
      { tool: 'volumedetect', meanDb: -16.0, peakDb: -1.4, unit: 'dB' },
      {}
    );
    if (tpTrapDec.ok !== false) {
      throw new Error('Expected loudnorm +2.52 dBTP to reject even when volumedetect=-1.4 dB');
    }
    const missingLnDec = evaluateAudioMetricsDecision(
      null,
      { tool: 'volumedetect', meanDb: -16.0, peakDb: -1.4, unit: 'dB' },
      {}
    );
    if (missingLnDec.ok !== false || !missingLnDec.unverified) {
      throw new Error('Expected missing loudnorm without --allow-hot-audio to return UNVERIFIED block');
    }

    // 9. Render Manifest, 8s@60fps showCredit=false preview clamp (340-479), deliverables (8s/480f + multi-track SRT), and segments --dry-run
    const tl60 = [
      'export const FPS = 60;',
      'export const WIDTH = 1080;',
      'export const HEIGHT = 1920;',
      `export const ${durKey} = 8;`,
      'export const CREDIT_DURATION_SEC = 3.5;',
      'export const DEFAULT_COMPOSITION_PROPS = { variant: "A", showCredit: false, creditText: "Studio" };',
      'export const SCENES = [{ id: "act-1", startSec: 0, endSec: 2, title: "S1" }, { id: "act-2", startSec: 2, endSec: 4, title: "S2" }, { id: "act-3", startSec: 4, endSec: 6.56, title: "S3" }, { id: "act-4", startSec: 6.56, endSec: 8, title: "S4" }];',
      `export const ${cuesKey} = [{ startSec: 0.4, endSec: 2.0, text: "中文主字", secondaryText: "English line", speaker: "旁白", soundCue: "鼓声" }];`,
    ].join('\n');
    const proj60 = path.join(td, 'proj_8s_60fps');
    fs.mkdirSync(path.join(proj60, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(proj60, 'src', 'data', 'timeline.ts'), tl60, 'utf8');
    const mf60 = resolveRenderManifest(proj60, 'MainComposition-Vertical', {});
    if (!mf60 || mf60.showCredit !== false || mf60.totalDurationSec !== 8 || mf60.durationInFrames !== 480 || mf60.lastFrame !== 479) {
      throw new Error(`Expected 8s@60fps showCredit=false manifest to have 480 frames, got ${JSON.stringify(mf60)}`);
    }
    if (runManifest('MainComposition-Vertical', proj60, {}) !== 0) {
      throw new Error('Expected manifest command to pass');
    }
    const deliv60 = path.join(proj60, 'out', 'deliv60');
    if (runDeliverables(proj60, { out: deliv60, comp: 'MainComposition-Vertical' }) !== 0) {
      throw new Error('Expected deliverables on 8s@60fps with --out alias to succeed');
    }
    const sheet60 = JSON.parse(fs.readFileSync(path.join(deliv60, 'shot_sheet.json'), 'utf8'));
    if (sheet60.totalDurationSec !== 8 || sheet60.totalFrames !== 480 || sheet60.showCredit !== false) {
      throw new Error(`Expected 8s/480f shot_sheet.json, got dur=${sheet60.totalDurationSec}, frames=${sheet60.totalFrames}`);
    }
    const sdhSrt = fs.readFileSync(path.join(deliv60, 'subtitles.sdh.srt'), 'utf8');
    if (!sdhSrt.includes('[旁白] 中文主字') || !sdhSrt.includes('(鼓声)')) {
      throw new Error(`Unexpected subtitles.sdh.srt content: ${sdhSrt}`);
    }
    if (runRenderSegments('MainComposition-Vertical', proj60, { 'dry-run': true }) !== 0) {
      throw new Error('Expected render-segments --dry-run to pass');
    }
    const fixtureMedia = path.join(proj60, 'public', 'clip.mp4');
    fs.mkdirSync(path.dirname(fixtureMedia), { recursive: true });
    fs.writeFileSync(fixtureMedia, Buffer.from([0, 1, 2]));
    const firstAssetHash = computeProjectAssetHash(proj60);
    fs.writeFileSync(fixtureMedia, Buffer.from([0, 1, 3]));
    if (computeProjectAssetHash(proj60) === firstAssetHash) {
      throw new Error('Replacing an embedded MP4 must invalidate the render asset hash');
    }
    const verifiedSettings = { mutedSegments: true, bitrate: '12M', entry: 'src/index.ts', segBrowser: { chromeMode: 'headless-shell' } };
    const mutedSignature = buildSegmentPlan(mf60, {}, verifiedSettings)[0].signature;
    const changedSettings = [
      { mutedSegments: false },
      { bitrate: '8M' },
      { entry: 'src/alternate.ts' },
      { segBrowser: { chromeMode: 'chrome-for-testing' } },
    ];
    if (changedSettings.some((change) => buildSegmentPlan(mf60, {}, { ...verifiedSettings, ...change })[0].signature === mutedSignature)) {
      throw new Error('Changing render options must invalidate the matching segment cache');
    }

    // 9b. True surgical partial re-render (--only-scenes REUSED_PATCH + --patch-from single-pass ffmpeg slice + stream-copy safety)
    const surgicalSegDir = resolveDefaultSegDir(proj60, 'MainComposition-Vertical', {});
    if (!surgicalSegDir.endsWith(path.join('out', '.segments_MainComposition-Vertical'))) {
      throw new Error(`Expected persistent default segDir under out/.segments_*, got ${surgicalSegDir}`);
    }
    fs.mkdirSync(surgicalSegDir, { recursive: true });
    const oldPlan = buildSegmentPlan(mf60, {}, { ...verifiedSettings, entry: 'src/old_entry.ts' });
    const fakeSegmentsState = {
      version: resolveRuntimePluginVersion(),
      status: 'completed',
      renderRunId: 'run-surgical-base',
      pendingSegments: [],
      manifest: { compId: mf60.compId, width: mf60.width, height: mf60.height, fps: mf60.fps },
      segments: {},
    };
    for (const seg of oldPlan) {
      const fp = path.join(surgicalSegDir, seg.fileName);
      fs.writeFileSync(fp, Buffer.from(`fake-mp4-${seg.id}`), 'binary');
      fakeSegmentsState.segments[seg.id] = {
        fileName: seg.fileName,
        compId: mf60.compId,
        width: mf60.width,
        height: mf60.height,
        fps: mf60.fps,
        startFrame: seg.startFrame,
        endFrame: seg.endFrame,
        frameCount: seg.frameCount,
        mutedSegments: true,
        signature: seg.signature,
        sha256: sha256File(fp),
        source: 'rendered',
        status: 'ready',
        renderRunId: 'run-surgical-base',
      };
    }
    fs.writeFileSync(path.join(surgicalSegDir, 'segments_state.json'), JSON.stringify(fakeSegmentsState, null, 2), 'utf8');
    // Simulate code/asset mutation: full-auto mode MUST still invalidate all 4 segments, whereas --only-scenes act-2 MUST reuse 3 segments via REUSED_PATCH
    const newPlanNoFilter = buildSegmentPlan(mf60, {}, { ...verifiedSettings, entry: 'src/mutated_entry.ts' });
    const autoDecisions = newPlanNoFilter.map((seg) => evaluateSegmentReuseDecision({
      seg,
      segFile: path.join(surgicalSegDir, seg.fileName),
      previous: fakeSegmentsState.segments[seg.id],
      prevState: fakeSegmentsState,
      prevManifest: fakeSegmentsState.manifest,
      manifest: mf60,
      mutedSegments: true,
      surgicalMode: false,
      hasPatchFrom: false,
    }));
    if (autoDecisions.some((d) => d !== 'RENDER')) {
      throw new Error(`Full-auto mode must re-render after global mutation, got ${JSON.stringify(autoDecisions)}`);
    }
    const newPlanOnlyAct2 = buildSegmentPlan(mf60, { 'only-scenes': 'act-2' }, { ...verifiedSettings, entry: 'src/mutated_entry.ts' });
    const surgicalDecisions = newPlanOnlyAct2.map((seg) => [
      seg.id,
      evaluateSegmentReuseDecision({
        seg,
        segFile: path.join(surgicalSegDir, seg.fileName),
        previous: fakeSegmentsState.segments[seg.id],
        prevState: fakeSegmentsState,
        prevManifest: fakeSegmentsState.manifest,
        manifest: mf60,
        mutedSegments: true,
        surgicalMode: true,
        hasPatchFrom: false,
      }),
    ]);
    if (JSON.stringify(surgicalDecisions) !== JSON.stringify([['act-1', 'REUSED_PATCH'], ['act-2', 'RENDER'], ['act-3', 'REUSED_PATCH'], ['act-4', 'REUSED_PATCH']])) {
      throw new Error(`Surgical --only-scenes act-2 must reuse untouched segments via REUSED_PATCH, got ${JSON.stringify(surgicalDecisions)}`);
    }
    if (runRenderSegments('MainComposition-Vertical', proj60, { 'dry-run': true, 'only-scenes': 'act-99' }) === 0) {
      throw new Error('Expected unknown scene ID in --only-scenes to fail');
    }
    if (runRenderSegments('MainComposition-Vertical', proj60, { 'dry-run': true, 'patch-from': path.join(surgicalSegDir, oldPlan[0].fileName) }) === 0) {
      throw new Error('Expected --patch-from without --only-scenes to fail');
    }
    const probeA = { video: { codecName: 'h264', profile: 'High', pixFmt: 'yuv420p', width: 1920, height: 1080, timeBase: '1/15360' } };
    const probeB = { video: { codecName: 'h264', profile: 'High', pixFmt: 'yuv420p', width: 1920, height: 1080, timeBase: '1/90000' } };
    if (!canStreamCopySegments([probeA, probeA], ['rendered', 'rendered'])) {
      throw new Error('Matching same-source probes should allow stream copy');
    }
    if (canStreamCopySegments([probeA, probeA], ['rendered', 'patched-from-mp4']) ||
        canStreamCopySegments([probeA, probeB], ['rendered', 'rendered'])) {
      throw new Error('Mixed sources or differing time_base must disable raw stream copy');
    }
    // Real ffmpeg end-to-end --patch-from slice + surgical stitch check (if ffmpeg & ffprobe available)
    const testFfmpeg = findBin(proj60, 'ffmpeg');
    const testFfprobe = findBin(proj60, 'ffprobe');
    if (testFfmpeg && testFfprobe) {
      const patchDir = path.join(td, 'patch_e2e');
      fs.mkdirSync(patchDir, { recursive: true });
      const origMp4 = path.join(patchDir, 'orig_30f.mp4');
      const newAct2Mp4 = path.join(patchDir, 'seg_02_act-2.mp4');
      const stitchedMp4 = path.join(patchDir, 'patched_30f.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=navy:s=160x90:r=30:d=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
        origMp4,
      ], { stdio: 'ignore' });
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=gold:s=160x90:r=30:d=0.333334',
        '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=0.333334',
        '-frames:v', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
        newAct2Mp4,
      ], { stdio: 'ignore' });
      const miniMf = { compId: 'Mini', width: 160, height: 90, fps: 30, durationInFrames: 30 };
      const miniPlan = [
        { id: 'act-1', fileName: 'seg_01_act-1.mp4', segFile: path.join(patchDir, 'seg_01_act-1.mp4'), startFrame: 0, endFrame: 9, frameCount: 10 },
        { id: 'act-2', fileName: 'seg_02_act-2.mp4', segFile: newAct2Mp4, startFrame: 10, endFrame: 19, frameCount: 10 },
        { id: 'act-3', fileName: 'seg_03_act-3.mp4', segFile: path.join(patchDir, 'seg_03_act-3.mp4'), startFrame: 20, endFrame: 29, frameCount: 10 },
      ];
      const extracted = extractPatchSegmentsFromMp4({
        patchFromPath: origMp4,
        extractSegs: [miniPlan[0], miniPlan[2]],
        manifest: miniMf,
        ffmpeg: testFfmpeg,
        ffprobe: testFfprobe,
        bitrate: '2M',
        audioBitrate: '128k',
        mutedSegments: false,
      });
      if (extracted.get('act-1')?.probe.frames !== 10 || extracted.get('act-3')?.probe.frames !== 10) {
        throw new Error('Expected single-pass --patch-from extraction to yield exact 10 frames per slice');
      }
      const miniProbes = [
        extracted.get('act-1').probe,
        probeSegmentMedia(testFfprobe, newAct2Mp4, true),
        extracted.get('act-3').probe,
      ];
      assembleSegmentOutput({
        plan: miniPlan,
        manifest: miniMf,
        segmentProbes: miniProbes,
        segmentSources: ['patched-from-mp4', 'rendered', 'patched-from-mp4'],
        ffmpeg: testFfmpeg,
        ffprobe: testFfprobe,
        finalOut: stitchedMp4,
        audioMuxPath: null,
        bitrate: '2M',
        audioBitrate: '128k',
        mutedSegments: false,
      });
      const finalProbe = probeSegmentMedia(testFfprobe, stitchedMp4, true);
      if (finalProbe.frames !== 30 || !finalProbe.audio) {
        throw new Error(`Expected patched stitched MP4 to have 30 decoded frames + audio, got ${JSON.stringify(finalProbe)}`);
      }
      console.log('SURGICAL_PATCH_E2E_OK=1');
    }
    if (runRenderSegments('MainComposition-Vertical', proj60, { 'dry-run': true, crf: '18' }) === 0) {
      throw new Error('Expected render-segments with forbidden --crf to fail');
    }
    if (runRenderSegments('MainComposition-Vertical', proj60, { 'dry-run': true, 'only-scenes': true }) === 0 ||
        runRenderSegments('MainComposition-Vertical', proj60, { 'dry-run': true, 'only-scenes': ' , ' }) === 0 ||
        runRenderMaster('MainComposition-Vertical', proj60, { 'dry-run': true, 'only-scenes': 'act-1' }) === 0) {
      throw new Error('Expected bare/empty --only-scenes or render --only-scenes to fail cleanly');
    }
    const parsedDashPatch = parseArgs(['render-segments', 'MainComposition', '--only-scenes', '--', 'act-2']);
    if (parsedDashPatch.flags['only-scenes'] !== 'act-2') {
      throw new Error(`Expected pnpm '--' separator before scene ID to bind cleanly: ${JSON.stringify(parsedDashPatch)}`);
    }
    const tmpPropsPrep = prepareSpawnArgsWithTempPropsFile([
      'render',
      'src/index.ts',
      'MainComposition',
      'out.mp4',
      '--props={"variant":"B","creditText":"Studio \\"Test\\""}',
    ]);
    const propsArgAfter = tmpPropsPrep.spawnArgs.find((a) => a.startsWith('--props='));
    const propsTmpPath = propsArgAfter ? propsArgAfter.slice('--props='.length) : '';
    if (!propsTmpPath || propsTmpPath.startsWith('{') || !fs.existsSync(propsTmpPath)) {
      tmpPropsPrep.cleanup();
      throw new Error(`Expected prepareSpawnArgsWithTempPropsFile to write temp JSON file, got '${propsArgAfter}'`);
    }
    const roundtripProps = JSON.parse(fs.readFileSync(propsTmpPath, 'utf8'));
    tmpPropsPrep.cleanup();
    if (roundtripProps.variant !== 'B' || roundtripProps.creditText !== 'Studio "Test"' || fs.existsSync(propsTmpPath)) {
      throw new Error('Expected temp props JSON roundtrip and cleanup to succeed');
    }
    const parTest = resolveParallelSegmentOptions({ workers: '3', concurrency: '4', 'base-port': '3200' }, 5);
    if (parTest.workers !== 3 || parTest.concurrency !== 4 || parTest.basePort !== 3200) {
      throw new Error(`Unexpected parallel segment options: ${JSON.stringify(parTest)}`);
    }
    const parLowRamAuto = resolveParallelSegmentOptions(
      { workers: 'auto' },
      6,
      { cpuCount: 24, freeBytes: 5.0 * (1024 ** 3), totalBytes: 15.7 * (1024 ** 3) }
    );
    if (parLowRamAuto.workers !== 2 || parLowRamAuto.concurrency > 3 || !parLowRamAuto.ramInfo?.ramNote) {
      throw new Error(`Expected low-RAM auto planner to cap concurrency cleanly: ${JSON.stringify(parLowRamAuto)}`);
    }
    const parTightRam = resolveParallelSegmentOptions(
      { workers: 'auto' },
      6,
      { cpuCount: 24, freeBytes: 3.2 * (1024 ** 3), totalBytes: 15.7 * (1024 ** 3) }
    );
    if (parTightRam.workers !== 1 || !parTightRam.ramInfo?.ramNote) {
      throw new Error(`Expected tight-RAM auto planner to drop to 1 worker: ${JSON.stringify(parTightRam)}`);
    }
    const par44 = resolveParallelSegmentOptions(
      { workers: 'auto' },
      6,
      { cpuCount: 24, freeBytes: 4.4 * (1024 ** 3), totalBytes: 15.7 * (1024 ** 3) }
    );
    if (par44.workers !== 1 || par44.concurrency > 2 || !par44.ramInfo?.ramNote) {
      throw new Error(`Expected <4.8GB free RAM (4.4GB) auto planner to lock workers=1 & concurrency<=2: ${JSON.stringify(par44)}`);
    }
    const parOverRequest = resolveParallelSegmentOptions(
      { workers: '2', concurrency: '6' },
      6,
      { cpuCount: 24, freeBytes: 6.5 * (1024 ** 3), totalBytes: 15.7 * (1024 ** 3) }
    );
    if (parOverRequest.workers !== 2 || parOverRequest.concurrency !== 6 || !parOverRequest.ramInfo?.ramWarning) {
      throw new Error(`Expected explicit over-budget concurrency to honor flags with ramWarning: ${JSON.stringify(parOverRequest)}`);
    }
    if (!isOomOrConnResetError(new Error('Visited "http://localhost:3111/index.html" but got no response.')) ||
        !isOomOrConnResetError(new Error('WebGL2 context lost on canvas')) ||
        !isOomOrConnResetError(new Error('at commitPassiveMountOnFiber (bundle.js:123:45)')) ||
        !isOomOrConnResetError(new Error('Frame Glitch Audit failed on segment act-3: white-flash')) ||
        isOomOrConnResetError(new Error('TypeScript syntax error')) ||
        isOomOrConnResetError(new Error('cancelRender: Asset not found')) ||
        !isDeterministicCancelRenderError(new Error('cancelRender: Asset not found')) ||
        isDeterministicCancelRenderError(new Error('cancelRender: ShaderCanvas waiting for WebGL2 context restore timed out after 8000ms.'))) {
      throw new Error('Unexpected isOomOrConnResetError classification');
    }
    const collector = createRemotionLogCollector();
    collector.feed('Error: WebGL2 context lost during frame render\n');
    for (let s = 0; s < 28; s++) {
      collector.feed(`    at commitPassiveMountOnFiber (bundle.js:${100 + s}:12)\n`);
    }
    const formattedStackErr = collector.formatExitError(1);
    if (!formattedStackErr.includes('[Error Summary]') ||
        !formattedStackErr.includes('Error: WebGL2 context lost during frame render') ||
        !isOomOrConnResetError(new Error(formattedStackErr))) {
      throw new Error(`Expected log collector to preserve top error headline across deep React stacks: ${formattedStackErr}`);
    }
    const segArgsMuted = buildSegmentRenderArgs(
      { id: 'act-1', startFrame: 0, endFrame: 59, segFile: 'seg1.mp4' },
      { serveSource: '_bundle', compId: 'MainComposition', bitrate: '12M', audioBitrate: '256k', concurrency: 4, timeoutMs: 180000, port: 3201, mutedSegments: true, propsJson: null, glBackend: 'angle', segBrowser: null }
    );
    if (!segArgsMuted.includes('--port=3201') || !segArgsMuted.includes('--muted') || !segArgsMuted.includes('--concurrency=4') || segArgsMuted.includes('--crf')) {
      throw new Error(`Unexpected muted parallel segment args: ${segArgsMuted.join(' ')}`);
    }
    const parsedProg = parseRemotionProgressLine('\x1b[2KRendered 342/1020, time remaining: 42s');
    if (!parsedProg || parsedProg.current !== 342 || parsedProg.total !== 1020) {
      throw new Error(`Unexpected parseRemotionProgressLine result: ${JSON.stringify(parsedProg)}`);
    }
    if (formatDurationZh(45) !== '45 秒' || formatDurationZh(125) !== '2 分 05 秒' || formatDurationZh(3720) !== '1 小时 02 分') {
      throw new Error('Unexpected formatDurationZh output');
    }

    const fractionalPlan = buildSegmentPlan({
      fps: 30,
      durationInFrames: 240,
      scenes: [
        { id: 'act-1', startSec: 0, endSec: 4.48 },
        { id: 'act-2', startSec: 4.48, endSec: 4.49 },
        { id: 'act-3', startSec: 4.49, endSec: 8 },
      ],
    }, {});
    if (JSON.stringify(fractionalPlan.map((s) => [s.id, s.startFrame, s.endFrame])) !==
        JSON.stringify([['act-1', 0, 134], ['act-3', 135, 239]])) {
      throw new Error('Expected fractional segment boundaries to stay contiguous and omit scenes with no sampled frames');
    }
    if (firstFrameAtOrAfter(0.07, 100) !== 7 || firstFrameAtOrAfter(4.48, 30) !== 135 ||
        firstFrameAtOrAfter(6.64, 30) !== 200) {
      throw new Error('Expected half-open frame boundaries with exact integer cutoff preservation');
    }

    // 10. Project choice persistence, strict validation, feedback isolation, sequential multi-scene rollback, credit/duration bounds & render --dry-run
    const isoProj = path.join(td, 'proj_feedback_iso');
    fs.mkdirSync(path.join(isoProj, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(isoProj, 'src', 'data', 'timeline.ts'), tl60, 'utf8');
    if (runFeedbackCommand(isoProj, { at: '00:03', props: '{"variant":"B"}', note: '临时看B版' }) !== 0) {
      throw new Error('Expected candidate feedback recording to pass');
    }
    const isoMf = resolveRenderManifest(isoProj, 'MainComposition-Vertical', {});
    if (!isoMf || isoMf.effectiveProps.variant !== 'A' || isoMf.choiceRevision !== 0 || isoMf.hasProjectChoices !== false) {
      throw new Error(`Candidate feedback must NOT alter saved choice state: ${JSON.stringify(isoMf?.effectiveProps)}`);
    }

    if (runChoiceCommand('apply', 'B+C', proj60, { note: 'pick BC' }) !== 0) {
      throw new Error('Expected choice apply B+C to pass');
    }
    if (runChoiceCommand('apply', 'act-2=D,sub=132,fontPreset=brush-monument,fidelity=sculptural,creditText="出品：测试组"', proj60, { note: 'override act-2 to D' }) !== 0) {
      throw new Error('Expected second choice apply with fontPreset/fidelity/creditText to pass');
    }
    if (runChoiceCommand('apply', 'act-1=E', proj60, { note: 'override act-1 after act-2' }) !== 0) {
      throw new Error('Expected third sequential choice apply on act-1 to pass');
    }
    const revBeforeBad = loadProjectChoices(proj60)?.revision;
    if (runChoiceCommand('apply', 'unknownOption=1', proj60, {}) === 0 || runChoiceCommand('apply', '{"bad":1}', proj60, {}) === 0 || runChoiceCommand('apply', 'fidelity=wrong', proj60, {}) === 0) {
      throw new Error('Expected invalid/unknown choice inputs to fail without saving');
    }
    if (loadProjectChoices(proj60)?.revision !== revBeforeBad) {
      throw new Error('Invalid choice input incremented revision!');
    }
    if (runChoiceCommand('rollback', undefined, proj60, { scene: 'act-2' }) !== 0) {
      throw new Error('Expected selective choice rollback --scene act-2 to pass');
    }
    if (runChoiceCommand('rollback', undefined, proj60, { scene: 'act-4' }) === 0) {
      throw new Error('Expected rollback of untouched act-4 to fail');
    }
    const chAfterRb = loadProjectChoices(proj60);
    if (!chAfterRb ||
        chAfterRb.current?.sceneVariants?.['act-1'] !== 'E' ||
        chAfterRb.current?.sceneVariants?.['act-2'] !== 'C' ||
        chAfterRb.current?.fontPreset !== 'brush-monument' ||
        chAfterRb.current?.fidelity !== 'sculptural' ||
        chAfterRb.current?.creditText !== '出品：测试组') {
      throw new Error(`Expected sequential selective rollback + full field retention, got ${JSON.stringify(chAfterRb?.current)}`);
    }
    if (runRenderMaster('MainComposition-Vertical', proj60, { 'dry-run': true }) !== 0) {
      throw new Error('Expected render --dry-run to succeed');
    }
    if (runFeedbackCommand(proj60, { at: '00:05', note: '字幕抬高一点' }) !== 0) {
      throw new Error('Expected timecode feedback command to pass');
    }
    if (runFeedbackCommand(proj60, { at: '03:00', note: '越界时间' }) === 0) {
      throw new Error('Expected out-of-range feedback 03:00 on 8s timeline to fail');
    }
    if (runFeedbackCommand(proj60, { at: '00:09', 'show-credit': 'true', note: '署名位置调整' }) !== 0) {
      throw new Error('Expected 00:09 feedback with showCredit=true to succeed');
    }
    const fbLog = loadProjectChoices(proj60)?.feedbackLog || [];
    if (fbLog[fbLog.length - 1]?.sceneId !== 'credit') {
      throw new Error(`Expected 00:09 feedback to target credit, got ${JSON.stringify(fbLog[fbLog.length - 1])}`);
    }
    const nleOut = path.join(proj60, 'out', 'nle');
    if (runExportNle('MainComposition-Vertical', proj60, { 'out-dir': nleOut }) !== 0) {
      throw new Error('Expected export-nle command to pass');
    }
    const fcpxmlOut = fs.readFileSync(path.join(nleOut, 'timeline.fcpxml'), 'utf8');
    const edlOut = fs.readFileSync(path.join(nleOut, 'timeline.edl'), 'utf8');
    if (!fcpxmlOut.includes('<fcpxml version="1.9">') || !fcpxmlOut.includes('duration="480/60s"') || !edlOut.includes('FCM: NON-DROP FRAME')) {
      throw new Error('NLE relay files missing expected FCPXML 1.9 or CMX3600 EDL markers');
    }
    const nleRtOk = validateNleTimelineRoundTrip(fcpxmlOut, edlOut, { fps: 60, totalFrames: 480, segmentCount: 4, stemCount: 0 });
    if (!nleRtOk.ok) {
      throw new Error(`Expected validateNleTimelineRoundTrip to pass, got: ${nleRtOk.errors.join('; ')}`);
    }
    const nleRtBadAsset = validateNleTimelineRoundTrip(
      fcpxmlOut.replace('<asset id="r_v1"', '<asset id="r_v1" src="bad.mp4"'),
      edlOut,
      { fps: 60, totalFrames: 480, segmentCount: 4, stemCount: 0 }
    );
    if (nleRtBadAsset.ok || !nleRtBadAsset.errors.some((e) => e.includes('must not carry src='))) {
      throw new Error('Expected validateNleTimelineRoundTrip to reject <asset src=...>');
    }
    const nleRtBadRole = validateNleTimelineRoundTrip(
      fcpxmlOut.replace('<asset-clip ref="r_v1"', '<asset-clip ref="r_v1" role="dialogue"'),
      edlOut,
      { fps: 60, totalFrames: 480, segmentCount: 4, stemCount: 0 }
    );
    if (nleRtBadRole.ok || !nleRtBadRole.errors.some((e) => e.includes('must use audioRole='))) {
      throw new Error('Expected validateNleTimelineRoundTrip to reject <asset-clip role=...>');
    }

    // Sequential full choice rollback must walk backward monotonically without ping-ponging
    const rbProj = path.join(td, 'proj_seq_rollback');
    fs.mkdirSync(path.join(rbProj, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(rbProj, 'src', 'data', 'timeline.ts'), tl60, 'utf8');
    if (runChoiceCommand('apply', 'B+C', rbProj, {}) !== 0 ||
        runChoiceCommand('apply', 'act-2=D', rbProj, {}) !== 0 ||
        runChoiceCommand('apply', 'act-1=E', rbProj, {}) !== 0) {
      throw new Error('Failed to seed choice history for sequential rollback test');
    }
    if (runChoiceCommand('rollback', undefined, rbProj, {}) !== 0 ||
        loadProjectChoices(rbProj)?.current?.sceneVariants?.['act-1'] !== 'B' ||
        loadProjectChoices(rbProj)?.current?.sceneVariants?.['act-2'] !== 'D') {
      throw new Error(`First full rollback mismatch: ${JSON.stringify(loadProjectChoices(rbProj)?.current)}`);
    }
    if (runChoiceCommand('rollback', undefined, rbProj, {}) !== 0 ||
        loadProjectChoices(rbProj)?.current?.sceneVariants?.['act-1'] !== 'B' ||
        loadProjectChoices(rbProj)?.current?.sceneVariants?.['act-2'] !== 'C') {
      throw new Error(`Second consecutive full rollback ping-ponged: ${JSON.stringify(loadProjectChoices(rbProj)?.current)}`);
    }
    if (runChoiceCommand('rollback', undefined, rbProj, {}) !== 0) {
      throw new Error('Third rollback expected to return to seed R0');
    }
    if (runChoiceCommand('rollback', undefined, rbProj, {}) === 0) {
      throw new Error('Fourth rollback beyond oldest seed history must fail cleanly');
    }

    // Choice files are authoritative. Their corruption or an unavailable Studio target must not erase prior choices.
    const choicesPath = getProjectChoicesPath(proj60);
    const savedChoicesText = fs.readFileSync(choicesPath, 'utf8');
    if (runChoiceCommand('rollback', undefined, proj60, { scene: true }) === 0 ||
        fs.readFileSync(choicesPath, 'utf8') !== savedChoicesText) {
      throw new Error('Missing --scene unexpectedly ran a full rollback');
    }
    const corruptChoices = savedChoicesText + '{invalid';
    fs.writeFileSync(choicesPath, corruptChoices, 'utf8');
    try {
      runChoiceCommand('show', undefined, proj60, {});
      throw new Error('Malformed choice file unexpectedly passed validation');
    } catch (err) {
      if (!(err instanceof ProjectChoicesError) || fs.readFileSync(choicesPath, 'utf8') !== corruptChoices) throw err;
    } finally {
      fs.writeFileSync(choicesPath, savedChoicesText, 'utf8');
    }
    const studioTarget = path.join(proj60, 'src', 'data', 'projectChoices.ts');
    fs.mkdirSync(studioTarget);
    try {
      runChoiceCommand('apply', 'variant=F', proj60, {});
      throw new Error('Invalid Studio destination unexpectedly passed preflight');
    } catch (err) {
      if (!(err instanceof ProjectChoicesError) || fs.readFileSync(choicesPath, 'utf8') !== savedChoicesText) throw err;
    } finally {
      fs.rmdirSync(studioTarget);
    }
    const customStudioSource = '// Custom Studio code must be preserved.\n';
    fs.writeFileSync(studioTarget, customStudioSource, 'utf8');
    try {
      runChoiceCommand('apply', 'variant=F', proj60, {});
      throw new Error('Unmanaged Studio module unexpectedly passed preflight');
    } catch (err) {
      if (!(err instanceof ProjectChoicesError) ||
          fs.readFileSync(choicesPath, 'utf8') !== savedChoicesText ||
          fs.readFileSync(studioTarget, 'utf8') !== customStudioSource) throw err;
    }
    console.log('CHOICE_STATE_RECOVERY_OK=1');

    const fakeProbe = {
      format: { duration: '8.0', bit_rate: '12000000' },
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, r_frame_rate: '30/1', nb_frames: '240', bit_rate: '12000000', pix_fmt: 'yuv420p' },
        { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2, bit_rate: '192000' },
      ],
    };
    const fakeVideo = path.join(td, 'dummy.mp4');
    fs.writeFileSync(fakeVideo, 'dummy');
    if (analyzeGate4Probe(fakeVideo, '1.00', fakeProbe, td, { 'ffmpeg-bin': 'none', 'min-bitrate-mbps': '10' }) === 0) {
      throw new Error('Expected missing ffmpeg audio probe to return UNVERIFIED / exit 1');
    }
    const multiAudioReport = path.join(td, 'multi-audio-report.json');
    const multiAudioProbe = {
      ...fakeProbe,
      streams: [
        ...fakeProbe.streams,
        { codec_type: 'audio', codec_name: 'aac', index: 2, sample_rate: '8000', channels: 1, disposition: { default: 1 } },
      ],
    };
    analyzeGate4Probe(fakeVideo, '1.00', multiAudioProbe, td, { 'ffmpeg-bin': 'none', report: multiAudioReport });
    const reportedDoc = JSON.parse(fs.readFileSync(multiAudioReport, 'utf8'));
    const reportedAudio = reportedDoc.audio;
    if (reportedAudio.streamIndex !== 2 || reportedAudio.sampleRate !== 8000 || reportedAudio.channels !== 1) {
      throw new Error('Gate 4 did not select the container default audio track');
    }
    if (reportedDoc.videoPath !== 'dummy.mp4' || path.isAbsolute(reportedDoc.videoPath)) {
      throw new Error(`Gate 4 report must store relative/basename videoPath without leaking local paths, got '${reportedDoc.videoPath}'`);
    }
    const nanProbe = {
      format: { duration: '8.0', bit_rate: 'N/A' },
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, r_frame_rate: '30/1', nb_frames: '240', bit_rate: 'N/A', pix_fmt: 'yuv420p' },
      ],
    };
    if (analyzeGate4Probe(fakeVideo, '1.00', nanProbe, td, { 'allow-silent': true, 'skip-flash-scan': true, 'min-bitrate-mbps': '10' }) === 0) {
      throw new Error('Expected N/A/NaN video bitrate with --min-bitrate-mbps to fail Gate 4');
    }
    const silentVideoProbe = { ...fakeProbe, streams: [fakeProbe.streams[0]] };
    if (analyzeGate4Probe(fakeVideo, '1.00', silentVideoProbe, td, { 'allow-silent': true, 'min-bitrate-mbps': '10', 'ffmpeg-bin': 'none' }) === 0 ||
        analyzeGate4Probe(fakeVideo, '1.00', silentVideoProbe, td, { 'allow-silent': true, 'skip-flash-scan': true, 'min-bitrate-mbps': '10', 'ffmpeg-bin': 'none' }) !== 0) {
      throw new Error('Expected missing ffmpeg flash-scan without --skip-flash-scan to return UNVERIFIED (exit 1)');
    }

    // 11. CLI boolean flags & --from-manifest non-greedy parsing
    const p1 = parseArgs(['gate4', '--allow-silent', 'out/video.mp4']);
    if (p1.flags['allow-silent'] !== true || p1.pos[0] !== 'gate4' || p1.pos[1] !== 'out/video.mp4') {
      throw new Error(`Boolean flag swallowed positional arg: ${JSON.stringify(p1)}`);
    }
    const p2 = parseArgs(['render-segments', '--clean-cache', 'MainComposition', '--show-credit', 'true', '--dry-run']);
    const p2b = parseArgs(['render-segments', '--show-credit', 'false', 'MainComposition']);
    if (p2.flags['clean-cache'] !== true || p2.flags['show-credit'] !== true || p2.flags['dry-run'] !== true || p2.pos[1] !== 'MainComposition' ||
        p2b.flags['show-credit'] !== false || p2b.pos[1] !== 'MainComposition') {
      throw new Error(`Unexpected boolean/explicit arg parse: ${JSON.stringify({ p2, p2b })}`);
    }
    const p3 = parseArgs(['gate4', '--from-manifest', '--project', '.', 'out/v.mp4']);
    const p4 = parseArgs(['gate4', '--from-manifest', 'MainComposition-Vertical', 'out/v.mp4']);
    if (p3.flags['from-manifest'] !== true || p3.pos[1] !== 'out/v.mp4' ||
        p4.flags['from-manifest'] !== 'MainComposition-Vertical' || p4.pos[1] !== 'out/v.mp4') {
      throw new Error(`Unexpected --from-manifest parse: p3=${JSON.stringify(p3)}, p4=${JSON.stringify(p4)}`);
    }

    // 12. Deferred --clean-cache + segDir ownership guard + selective managed cache cleanup
    const cleanProj = path.join(td, 'proj_clean_guard');
    fs.mkdirSync(path.join(cleanProj, 'src', 'data'), { recursive: true });
    fs.mkdirSync(path.join(cleanProj, 'public'), { recursive: true });
    fs.mkdirSync(path.join(cleanProj, 'out'), { recursive: true });
    fs.writeFileSync(path.join(cleanProj, 'src', 'data', 'timeline.ts'), goodTl, 'utf8');
    const managedSegDir = resolveDefaultSegDir(cleanProj, 'MainComposition', {});
    fs.mkdirSync(path.join(managedSegDir, '_bundle'), { recursive: true });
    fs.mkdirSync(path.join(managedSegDir, '_tmp_w0'), { recursive: true });
    fs.writeFileSync(path.join(managedSegDir, 'segments_state.json'), '{"segments":{}}', 'utf8');
    fs.writeFileSync(path.join(managedSegDir, 'seg_01_act-1.mp4'), 'seg1', 'utf8');
    fs.writeFileSync(path.join(managedSegDir, '.patch_99_tmp.mp4'), 'patchtmp', 'utf8');
    fs.writeFileSync(path.join(managedSegDir, 'user_keep.txt'), 'preserve-me', 'utf8');
    const neighbors = ['seg_interview.mp4', '.patch_notes', 'segments_state.json.notes.tmp', '_tmp_work'];
    for (const name of neighbors) fs.writeFileSync(path.join(managedSegDir, name), 'keep', 'utf8');
    const cachedProps = path.join(managedSegDir, '_tmp_w0', 'props.json');
    fs.writeFileSync(cachedProps, '{"variant":"B"}');
    if (runRenderSegments('MainComposition', cleanProj, { 'clean-cache': true, props: cachedProps }) !== 1 ||
        fs.readFileSync(cachedProps, 'utf8') !== '{"variant":"B"}') {
      throw new Error('Cache cleanup must stop before removing an input file');
    }
    const dirtyUserDir = path.join(cleanProj, 'custom_user_dir');
    fs.mkdirSync(dirtyUserDir, { recursive: true });
    fs.writeFileSync(path.join(dirtyUserDir, 'important.dat'), 'do-not-delete', 'utf8');
    const sharedOutConflict = path.join(cleanProj, 'out', 'custom_shared');
    fs.mkdirSync(sharedOutConflict, { recursive: true });
    const badCleanInvocations = [
      { 'dry-run': true, out: path.join(managedSegDir, 'seg_01_act-1.mp4') },
      { 'dry-run': true, 'patch-from': path.join(managedSegDir, 'seg_01_act-1.mp4'), 'only-scenes': 'act-1' },
      { 'clean-cache': true, 'only-scenes': 'act-999' },
      { 'clean-cache': true, audio: path.join(cleanProj, 'missing.wav') },
      { 'clean-cache': true, 'patch-from': path.join(cleanProj, 'missing.mp4'), 'only-scenes': 'act-1' },
      { 'clean-cache': true, workers: '0' },
      { 'clean-cache': true, 'seg-dir': cleanProj, 'dry-run': true },
      { 'clean-cache': true, 'seg-dir': path.dirname(cleanProj), 'dry-run': true },
      { 'clean-cache': true, 'seg-dir': path.join(cleanProj, 'src'), 'dry-run': true },
      { 'clean-cache': true, 'seg-dir': path.join(cleanProj, 'public'), 'dry-run': true },
      { 'clean-cache': true, 'seg-dir': path.join(cleanProj, 'out'), 'dry-run': true },
      { 'clean-cache': true, 'seg-dir': sharedOutConflict, out: path.join(sharedOutConflict, 'final.mp4'), 'dry-run': true },
      { 'clean-cache': true, 'seg-dir': dirtyUserDir, 'dry-run': true },
    ];
    for (const badF of badCleanInvocations) {
      if (runRenderSegments('MainComposition', cleanProj, badF) === 0) {
        throw new Error(`Expected unsafe/invalid --clean-cache flags to fail: ${JSON.stringify(badF)}`);
      }
      if (!fs.existsSync(path.join(managedSegDir, 'segments_state.json')) ||
          !fs.existsSync(path.join(dirtyUserDir, 'important.dat'))) {
        throw new Error(`Refused --clean-cache must NOT touch disk: ${JSON.stringify(badF)}`);
      }
    }
    if (runRenderSegments('MainComposition', cleanProj, { 'clean-cache': true, 'dry-run': true }) !== 0 ||
        !fs.existsSync(path.join(managedSegDir, 'segments_state.json'))) {
      throw new Error('--clean-cache --dry-run must succeed without deleting files');
    }
    cleanManagedSegmentCache(managedSegDir);
    if (neighbors.some((name) => fs.readFileSync(path.join(managedSegDir, name), 'utf8') !== 'keep')) {
      throw new Error('Cache cleanup removed unrelated files with similar names');
    }
    if (fs.existsSync(path.join(managedSegDir, 'segments_state.json')) ||
        fs.existsSync(path.join(managedSegDir, 'seg_01_act-1.mp4')) ||
        fs.existsSync(path.join(managedSegDir, '_bundle')) ||
        fs.existsSync(path.join(managedSegDir, '_tmp_w0')) ||
        fs.existsSync(path.join(managedSegDir, '.patch_99_tmp.mp4')) ||
        !fs.existsSync(path.join(managedSegDir, 'user_keep.txt'))) {
      throw new Error('Selective cache cleanup must remove only managed entries and preserve non-cache files');
    }

    // 13. FCPXML 1.9 DTD + fractional FPS (23.976/29.97/59.94) + offline media / master fallback / --require-media / stems_manifest.json
    const r23976 = resolveRationalFrameRateNode(23.976);
    const r2997 = resolveRationalFrameRateNode(29.97);
    const r5994 = resolveRationalFrameRateNode(59.94);
    const r60 = resolveRationalFrameRateNode(60);
    if (r23976.frameNum !== 1001 || r23976.frameDen !== 24000 || r2997.frameDen !== 30000 || r5994.frameDen !== 60000 || r60.frameNum !== 1 || r60.frameDen !== 60) {
      throw new Error(`Unexpected rational frame rates: ${JSON.stringify({ r23976, r2997, r5994, r60 })}`);
    }
    const ntscProj = path.join(td, 'proj_ntsc');
    fs.mkdirSync(path.join(ntscProj, 'src', 'data'), { recursive: true });
    fs.mkdirSync(path.join(ntscProj, 'out', 'stems'), { recursive: true });
    fs.writeFileSync(
      path.join(ntscProj, 'src', 'data', 'timeline.ts'),
      [
        'export const FPS = 23.976;',
        'export const WIDTH = 160;',
        'export const HEIGHT = 90;',
        `export const ${durKey} = 4;`,
        "export const SCENES = [{ id: 'act-1', startSec: 0, endSec: 2 }, { id: 'act-2', startSec: 2, endSec: 4 }];",
        `export const ${cuesKey} = [{ startSec: 0.2, endSec: 1.5, text: '测试片段' }];`,
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(path.join(ntscProj, 'out', 'stems', 'dialogue.wav'), 'wav-data', 'utf8');
    fs.writeFileSync(path.join(ntscProj, 'out', 'stems', 'stale_old_stem.wav'), 'stale', 'utf8');
    fs.writeFileSync(
      path.join(ntscProj, 'out', 'stems', 'stems_manifest.json'),
      JSON.stringify({ stems: { dialogue: { file: 'dialogue.wav' } } }),
      'utf8'
    );
    const ntscNleDir = path.join(ntscProj, 'out', 'nle_missing');
    if (runExportNle('MainComposition', ntscProj, { 'out-dir': ntscNleDir, 'require-media': true }) === 0) {
      throw new Error('Expected export-nle --require-media to fail when video media files are missing');
    }
    if (runExportNle('MainComposition', ntscProj, { 'out-dir': ntscNleDir }) !== 0) {
      throw new Error('Expected export-nle without --require-media to warn and succeed');
    }
    const ntscFcpxml = fs.readFileSync(path.join(ntscNleDir, 'timeline.fcpxml'), 'utf8');
    const ntscMeta = JSON.parse(fs.readFileSync(path.join(ntscNleDir, 'nle_relay_manifest.json'), 'utf8'));
    if (!ntscFcpxml.includes('frameDuration="1001/24000s"') ||
        /<asset\b[^>]*\bsrc=/.test(ntscFcpxml) ||
        !ntscFcpxml.includes('<media-rep kind="original-media" src="') ||
        ntscFcpxml.includes('file://..') ||
        !/<asset-clip/.test(ntscFcpxml) ||
        /<asset-clip\b[^>]*\brole=/.test(ntscFcpxml) ||
        !ntscFcpxml.includes('audioRole="dialogue"') ||
        ntscFcpxml.includes('stale_old_stem') ||
        ntscMeta.fps !== 23.976 ||
        ntscMeta.frameDuration !== '1001/24000s' ||
        !Array.isArray(ntscMeta.missingMedia) || ntscMeta.missingMedia.length !== 2 ||
        ntscMeta.audioStems.length !== 1 || ntscMeta.audioStems[0].role !== 'dialogue') {
      throw new Error(`Unexpected FCPXML/manifest output for 23.976 + stems_manifest: meta=${JSON.stringify(ntscMeta)}`);
    }
    const ntscMasterOut = path.join(ntscProj, 'out', 'output.mp4');
    if (testFfmpeg && testFfprobe) {
      // Negative test: 2.0s @ 30fps master fallback must be rejected by --require-media on 4s @ 23.976fps project
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=2.0',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=2.0',
        '-frames:v', '60', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
        ntscMasterOut,
      ], { stdio: 'ignore' });
      const badNleDir = path.join(ntscProj, 'out', 'nle_bad_media');
      if (runExportNle('MainComposition', ntscProj, { 'out-dir': badNleDir, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('Expected export-nle --require-media to reject 2.0s/30fps source on 4s/23.976fps timeline');
      }
      // Positive test: real 96-frame 24000/1001 fps MP4 + 4.1s 48kHz stereo WAV
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=4.1',
        '-ac', '2', '-c:a', 'pcm_s16le',
        path.join(ntscProj, 'out', 'stems', 'dialogue.wav'),
      ], { stdio: 'ignore' });
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=24000/1001:d=4.05',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4.05',
        '-frames:v', '96', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
        ntscMasterOut,
      ], { stdio: 'ignore' });
      const ntscManifestPre = resolveRenderManifest(ntscProj, 'MainComposition', {});
      const ntscNleMasterDir = path.join(ntscProj, 'out', 'nle_master');
      if (runExportNle('MainComposition', ntscProj, { 'out-dir': ntscNleMasterDir, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('Expected export-nle --require-media to reject untracked output.mp4 without .master_render_state.json');
      }
      writeMasterRenderStateEntry(ntscMasterOut, {
        renderRunId: 'ntsc-test-run-1',
        compId: ntscManifestPre.compId,
        entry: ntscManifestPre.entry,
        entryHash: ntscManifestPre.entryHash,
        width: ntscManifestPre.width,
        height: ntscManifestPre.height,
        fps: ntscManifestPre.fps,
        durationInFrames: ntscManifestPre.durationInFrames,
        propsHash: ntscManifestPre.propsHash,
        assetHash: ntscManifestPre.assetHash,
        status: 'completed',
        sha256: sha256File(ntscMasterOut),
      });
      if (runExportNle('MainComposition', ntscProj, { 'out-dir': ntscNleMasterDir, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
        throw new Error('Expected export-nle --require-media to succeed with verified 96f 23.976fps output.mp4 + valid WAV stem');
      }
      const masterFcpxml = fs.readFileSync(path.join(ntscNleMasterDir, 'timeline.fcpxml'), 'utf8');
      const masterNleMeta = JSON.parse(fs.readFileSync(path.join(ntscNleMasterDir, 'nle_relay_manifest.json'), 'utf8'));
      if (!masterFcpxml.includes('output.mp4') ||
          !masterFcpxml.includes('name="act-2" start="48048/24000s"') ||
          masterNleMeta.mediaMode !== 'master-fallback' ||
          masterNleMeta.missingMedia.length !== 0 ||
          masterNleMeta.invalidMedia.length !== 0) {
        throw new Error(`Expected master fallback asset slicing in FCPXML: ${masterFcpxml}`);
      }
      const ntscManifest = resolveRenderManifest(ntscProj, 'MainComposition', {});
      const ntscPlan = buildSegmentPlan(ntscManifest, {});
      const ntscSegDir = path.join(ntscProj, 'out', '.segments_MainComposition');
      fs.mkdirSync(ntscSegDir, { recursive: true });
      for (const seg of ntscPlan) {
        fs.copyFileSync(ntscMasterOut, path.join(ntscSegDir, seg.fileName));
      }
      fs.writeFileSync(
        path.join(ntscSegDir, 'segments_state.json'),
        JSON.stringify({
          version: '3.27.0',
          manifest: {
            compId: ntscManifest.compId,
            width: ntscManifest.width,
            height: ntscManifest.height,
            fps: ntscManifest.fps,
            durationInFrames: ntscManifest.durationInFrames,
            propsHash: 'stale_props_hash',
            assetHash: ntscManifest.assetHash,
          },
          segments: {},
        }, null, 2),
        'utf8'
      );
      const staleSegNleDir = path.join(ntscProj, 'out', 'nle_stale_segs');
      if (runExportNle('MainComposition', ntscProj, { 'out-dir': staleSegNleDir, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('Expected export-nle --require-media to reject stale segments_state.json cache');
      }
      const explicitMasterNleDir = path.join(ntscProj, 'out', 'nle_explicit_master');
      if (runExportNle('MainComposition', ntscProj, { 'out-dir': explicitMasterNleDir, master: ntscMasterOut, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
        throw new Error('Expected export-nle --master to override existing segments directory');
      }
      const explicitFcpxml = fs.readFileSync(path.join(explicitMasterNleDir, 'timeline.fcpxml'), 'utf8');
      const explicitMeta = JSON.parse(fs.readFileSync(path.join(explicitMasterNleDir, 'nle_relay_manifest.json'), 'utf8'));
      if (explicitMeta.mediaMode !== 'master-explicit' || !explicitFcpxml.includes('output.mp4')) {
        throw new Error(`Expected master-explicit NLE export to use output.mp4: meta=${JSON.stringify(explicitMeta)}`);
      }
    }

    // 14. --fps override args ordering + Remotion version gate + stream-copy fps tolerance + post-render ffprobe verify + patch-from isolation
    const mockCliProj = path.join(td, 'proj_fps_cli');
    fs.mkdirSync(path.join(mockCliProj, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(mockCliProj, 'src', 'data', 'timeline.ts'), goodTl, 'utf8');
    const mockRemotionDir = path.join(mockCliProj, 'node_modules', '@remotion', 'cli');
    fs.mkdirSync(mockRemotionDir, { recursive: true });
    fs.writeFileSync(path.join(mockRemotionDir, 'package.json'), JSON.stringify({ name: '@remotion/cli', version: '4.0.400' }), 'utf8');
    fs.writeFileSync(path.join(mockRemotionDir, 'remotion-cli.js'), 'process.exit(0);\n', 'utf8');
    if (runRenderMaster('MainComposition', mockCliProj, { fps: '60', 'dry-run': true }) === 0 ||
        runRenderSegments('MainComposition', mockCliProj, { fps: '60', 'dry-run': true }) === 0) {
      throw new Error('Expected --fps with Remotion CLI < 4.0.424 to fail');
    }
    fs.writeFileSync(path.join(mockRemotionDir, 'package.json'), JSON.stringify({ name: '@remotion/cli', version: '4.0.500' }), 'utf8');
    const renderDryRes = spawnSync(
      process.execPath,
      [process.argv[1], 'render', 'MainComposition', '--project', mockCliProj, '--fps', '60', '--dry-run'],
      { encoding: 'utf8' }
    );
    const renderDryLine = renderDryRes.stdout.split(/\r?\n/).find((l) => l.startsWith('RENDER_DRY_RUN_ARGS=')) || '';
    if (renderDryRes.status !== 0 ||
        !renderDryLine.includes('--fps=60 --duration=600') ||
        renderDryLine.indexOf('--fps=60') > renderDryLine.indexOf('--props=')) {
      throw new Error(`Unexpected render --fps dry-run args: ${renderDryRes.stdout}\n${renderDryRes.stderr}`);
    }
    const fpsSegArgs = buildSegmentRenderArgs(
      { id: 'act-1', startFrame: 0, endFrame: 59, segFile: 'seg1.mp4' },
      { serveSource: '_bundle', compId: 'MainComposition', bitrate: '12M', audioBitrate: '256k', concurrency: 2, timeoutMs: 120000, port: 3201, mutedSegments: true, fps: 60, durationInFrames: 600, propsJson: '{"variant":"A"}', glBackend: null, segBrowser: null }
    );
    if (!fpsSegArgs.includes('--fps=60') || !fpsSegArgs.includes('--duration=600') ||
        fpsSegArgs.indexOf('--fps=60') > fpsSegArgs.indexOf('--props={"variant":"A"}')) {
      throw new Error(`Expected --fps and --duration before --props in buildSegmentRenderArgs: ${fpsSegArgs.join(' ')}`);
    }
    const probe30 = { video: { codecName: 'h264', profile: 'High', pixFmt: 'yuv420p', width: 1920, height: 1080, timeBase: '1/15360', fps: 30 } };
    const probe2997 = { video: { codecName: 'h264', profile: 'High', pixFmt: 'yuv420p', width: 1920, height: 1080, timeBase: '1/15360', fps: 29.97 } };
    const probe23976 = { video: { codecName: 'h264', profile: 'High', pixFmt: 'yuv420p', width: 1920, height: 1080, timeBase: '1/15360', fps: 24000 / 1001 } };
    if (!canStreamCopySegments([probe30, probe30], ['rendered', 'rendered'], 30) ||
        canStreamCopySegments([probe30, probe30], ['rendered', 'rendered'], 60) ||
        canStreamCopySegments([probe2997, probe2997], ['rendered', 'rendered'], 30) ||
        !canStreamCopySegments([probe23976, probe23976], ['rendered', 'rendered'], 23.976)) {
      throw new Error('canStreamCopySegments must reject fps deviation > 0.01 against targetFps (including 29.97 vs 30)');
    }
    const patchIsoSeg = { id: 'act-1', startFrame: 0, endFrame: 29, frameCount: 30, signature: 'sig-current' };
    const patchIsoFile = path.join(td, 'patched_seg.mp4');
    fs.writeFileSync(patchIsoFile, 'patched-bytes', 'utf8');
    const patchPrevRec = {
      fileName: 'seg_01_act-1.mp4',
      compId: 'MainComposition',
      width: 1920,
      height: 1080,
      fps: 30,
      startFrame: 0,
      endFrame: 29,
      frameCount: 30,
      mutedSegments: true,
      signature: null,
      source: 'patched-from-mp4',
      sha256: sha256File(patchIsoFile),
      status: 'ready',
      renderRunId: 'run-patch-iso',
    };
    const patchPrevFullState = {
      version: resolveRuntimePluginVersion(),
      status: 'completed',
      renderRunId: 'run-patch-iso',
      pendingSegments: [],
      manifest: { compId: 'MainComposition', width: 1920, height: 1080, fps: 30 },
      segments: { 'act-1': patchPrevRec },
    };
    const isoAutoAction = evaluateSegmentReuseDecision({
      seg: patchIsoSeg,
      segFile: patchIsoFile,
      previous: patchPrevRec,
      prevState: patchPrevFullState,
      prevManifest: patchPrevFullState.manifest,
      manifest: { compId: 'MainComposition', width: 1920, height: 1080, fps: 30 },
      mutedSegments: true,
      surgicalMode: false,
      hasPatchFrom: false,
    });
    const isoSurgicalAction = evaluateSegmentReuseDecision({
      seg: patchIsoSeg,
      segFile: patchIsoFile,
      previous: patchPrevRec,
      prevState: patchPrevFullState,
      prevManifest: patchPrevFullState.manifest,
      manifest: { compId: 'MainComposition', width: 1920, height: 1080, fps: 30 },
      mutedSegments: true,
      surgicalMode: true,
      hasPatchFrom: false,
    });
    if (isoAutoAction !== 'RENDER' || isoSurgicalAction !== 'REUSED_PATCH') {
      throw new Error(`Expected patched-from-mp4 cache isolation: auto=${isoAutoAction}, surgical=${isoSurgicalAction}`);
    }

    // 15. Gate 4 true-peak -1.0 dBTP ceiling + truncated audio detection + dirty scratch fail consistency + default audio stream alignment
    if (evaluateAudioMetricsDecision({ tool: 'loudnorm', meanDb: -18, peakDb: -0.72 }, null, {}).ok ||
        !evaluateAudioMetricsDecision({ tool: 'loudnorm', meanDb: -18, peakDb: -0.72 }, null, { 'max-true-peak-dbtp': '-0.5' }).ok) {
      throw new Error('Gate 4 true-peak decision must enforce -1.0 dBTP by default and allow --max-true-peak-dbtp override');
    }
    const vdParsed = parseAudioAnalysisOutput('volumedetect', 0, 'n_samples: 0\n[Parsed_volumedetect_0 @ 0] n_samples: 96000\nmean_volume: -16.0 dB\nmax_volume: -1.5 dB');
    if (!vdParsed || vdParsed.nSamples !== 96000) {
      throw new Error(`Expected last n_samples=96000 from volumedetect, got ${JSON.stringify(vdParsed)}`);
    }
    const dirtyScratchProj = path.join(td, 'proj_dirty_scratch');
    fs.mkdirSync(path.join(dirtyScratchProj, 'scratch'), { recursive: true });
    fs.writeFileSync(path.join(dirtyScratchProj, 'scratch', 'leftover.mp4'), 'dirty', 'utf8');
    if (analyzeGate4Probe(fakeVideo, '1.00', { ...fakeProbe, streams: [fakeProbe.streams[0]] }, dirtyScratchProj, { 'allow-silent': true, 'skip-flash-scan': true, 'min-bitrate-mbps': '10' }) !== 1 ||
        analyzeGate4Probe(fakeVideo, '1.00', { ...fakeProbe, streams: [fakeProbe.streams[0]] }, dirtyScratchProj, { 'allow-silent': true, 'skip-flash-scan': true, 'allow-dirty-scratch': true, 'min-bitrate-mbps': '10' }) !== 0) {
      throw new Error('Gate 4 dirty scratch dir must fail unless --allow-dirty-scratch is passed');
    }

    // 15b. Frame Glitch Audit (detectFrameLumaAnomalies + low-RAM concurrency <=2 guard + real white-flash MP4 rejection)
    const smoothDip = [32, 31, 31, 30, 27, 19, 12.7, 9.4, 8.2, 8.2, 15.8, 22.1, 26, 29, 30];
    const smoothRes = detectFrameLumaAnomalies(smoothDip, 30);
    if (!smoothRes.pass || smoothRes.whiteFlashes.length !== 0 || smoothRes.blackDrops.length !== 0) {
      throw new Error(`Smooth fade-through-black must NOT trigger false flash/drop alert: ${JSON.stringify(smoothRes)}`);
    }
    const crashSeq = [29, 29, 29, 29, 8.5, 240.3, 8.5, 28.6, 240.3, 28.5, 28.5, 28.5, 28.5];
    const crashRes = detectFrameLumaAnomalies(crashSeq, 30);
    if (crashRes.pass || crashRes.whiteFlashes.length !== 2 || crashRes.blackDrops.length < 1) {
      throw new Error(`WebGL crash white/black sequence must be caught cleanly: ${JSON.stringify(crashRes)}`);
    }
    const par31 = resolveParallelSegmentOptions(
      { workers: 'auto' },
      6,
      { cpuCount: 24, freeBytes: 3.1 * (1024 ** 3), totalBytes: 15.7 * (1024 ** 3) }
    );
    if (par31.workers !== 1 || par31.concurrency > 2) {
      throw new Error(`Expected <4GB free RAM auto planner to lock workers=1 & concurrency<=2: ${JSON.stringify(par31)}`);
    }
    if (testFfmpeg && testFfprobe) {
      const flashDir = path.join(td, 'proj_flash_audit');
      fs.mkdirSync(flashDir, { recursive: true });
      const flashMp4 = path.join(flashDir, 'white_flash_f15.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', "color=c=black:s=160x90:r=30:d=1,drawbox=enable='eq(n,15)':color=white:t=fill",
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
        '-af', 'volume=-14dB',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k',
        flashMp4,
      ], { stdio: 'ignore' });
      const flashFail = runGate4(flashMp4, flashDir, { 'min-bitrate-mbps': '0.001', 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe });
      const flashAllow = runGate4(flashMp4, flashDir, { 'min-bitrate-mbps': '0.001', 'allow-flash-frames': true, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe });
      if (flashFail === 0 || flashAllow !== 0) {
        throw new Error(`Gate 4 must reject injected single-frame white flash (fail=${flashFail}, allow=${flashAllow})`);
      }
      console.log('GATE4_WHITE_FLASH_BLOCKED=1');
      let preCacheErr = null;
      try {
        assertSegmentPreCacheClean({ id: 'act-3', startFrame: 4000 }, flashMp4, testFfmpeg, 30, {});
      } catch (err) {
        preCacheErr = err;
      }
      if (!preCacheErr ||
          !String(preCacheErr.message || '').includes('Frame Glitch Audit failed on segment act-3') ||
          !String(preCacheErr.message || '').includes('global f4015') ||
          !isOomOrConnResetError(preCacheErr)) {
        throw new Error(`Expected pre-cache segment flash check to reject dirty segment cleanly: ${preCacheErr && preCacheErr.message}`);
      }
      assertSegmentPreCacheClean({ id: 'act-3', startFrame: 4000 }, flashMp4, testFfmpeg, 30, { 'allow-flash-frames': true });
      console.log('PRECACHE_SEGMENT_FLASH_BLOCKED=1');

      // H5: TV-range black drop, early white flash at frame 2, sustained hard cut to white, and M2 dual-track audio gate
      const h5BlackMp4 = path.join(flashDir, 'h5_black_f30.mp4');
      const h5EarlyMp4 = path.join(flashDir, 'h5_early_f2.mp4');
      const h5CutMp4 = path.join(flashDir, 'h5_cut_to_white.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi',
        '-i', "color=c=0x555555:s=160x90:r=30:d=2,drawbox=enable='eq(n,30)':color=black:t=fill",
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', h5BlackMp4,
      ], { stdio: 'ignore' });
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi',
        '-i', "color=c=black:s=160x90:r=30:d=2,drawbox=enable='eq(n,2)':color=white:t=fill",
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', h5EarlyMp4,
      ], { stdio: 'ignore' });
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi',
        '-i', "color=c=black:s=160x90:r=30:d=2,drawbox=enable='gte(n,30)':color=white:t=fill",
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', h5CutMp4,
      ], { stdio: 'ignore' });
      if (runGate4(h5BlackMp4, flashDir, { 'allow-silent': true, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('H5: Gate 4 must reject TV-range isolated pure-black drop at frame 30');
      }
      if (runGate4(h5EarlyMp4, flashDir, { 'allow-silent': true, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('H5: Gate 4 must reject early single-frame white flash at frame 2');
      }
      if (runGate4(h5CutMp4, flashDir, { 'allow-silent': true, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 0) {
        throw new Error('H5: Gate 4 must allow clean hard cut from black to sustained white');
      }
      const m2DualMp4 = path.join(flashDir, 'm2_dual_bad_track2.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=gray:s=160x90:r=30:d=2',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
        '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=32000:duration=2',
        '-filter_complex', '[1:a]volume=-18dB[a0];[2:a]volume=+2dB[a1]',
        '-map', '0:v:0', '-map', '[a0]', '-map', '[a1]',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a:0', 'aac', '-b:a:0', '128k',
        '-c:a:1', 'aac', '-b:a:1', '128k',
        m2DualMp4,
      ], { stdio: 'ignore' });
      const m2Rep = path.join(flashDir, 'm2_report.json');
      const m2Rc = runGate4(m2DualMp4, flashDir, { 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe, report: m2Rep });
      const m2Doc = JSON.parse(fs.readFileSync(m2Rep, 'utf8'));
      if (m2Rc === 0 || m2Doc?.audio?.trackCount !== 2 || m2Doc?.audio?.tracks?.[1]?.pass !== false) {
        throw new Error(`M2: Gate 4 must reject hot/low-SR secondary audio track (rc=${m2Rc}, audio=${JSON.stringify(m2Doc?.audio)})`);
      }
      // M11: missing video failure report must not contain absolute host paths or home-relative directory hierarchy (~\\... / ~/...)
      const m11Missing = path.join(flashDir, 'definitely_missing.mp4');
      const m11Rep = path.join(flashDir, 'm11_fail_report.json');
      runGate4(m11Missing, flashDir, { 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe, report: m11Rep });
      const m11Text = fs.readFileSync(m11Rep, 'utf8');
      if (m11Text.includes(flashDir) || m11Text.includes(flashDir.replace(/\\/g, '/'))) {
        throw new Error(`M11: Gate 4 failure report leaked absolute path: ${m11Text}`);
      }
      const m11OutsideProj = path.join(os.homedir(), '__cinema_m11_missing_dir__', 'outside_missing.mp4');
      const m11OutsideRep = path.join(flashDir, 'm11_outside_report.json');
      runGate4(m11OutsideProj, flashDir, { 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe, report: m11OutsideRep });
      const m11OutDoc = JSON.parse(fs.readFileSync(m11OutsideRep, 'utf8'));
      const m11ErrStr = String(m11OutDoc?.error || '');
      if (
        m11ErrStr.includes(os.homedir()) ||
        m11ErrStr.includes('~\\') ||
        m11ErrStr.includes('~/') ||
        m11ErrStr.includes('__cinema_m11_missing_dir__') ||
        m11OutDoc?.videoPath !== 'outside_missing.mp4'
      ) {
        throw new Error(`M11: Gate 4 outside failure report leaked directory hierarchy: ${JSON.stringify(m11OutDoc)}`);
      }
      const toolReport = path.join(flashDir, 'm11_probe_report.json');
      const missingTool = path.join(td, 'Client Demo', 'private-project', 'missing probe.exe');
      for (const toolPath of [missingTool, path.relative(process.cwd(), missingTool)]) {
        const toolRc = runGate4(flashMp4, flashDir, { 'ffprobe-bin': toolPath, report: toolReport });
        const toolError = JSON.parse(fs.readFileSync(toolReport, 'utf8')).error;
        if (toolRc !== 1 || !toolError?.includes('missing probe.exe') || !toolError.includes('ENOENT') ||
            /Client Demo|private-project/.test(toolError)) {
          throw new Error('M11: Gate 4 must keep the tool name and error code without external directories');
        }
      }
      // H3: unmatched --invalidate-transitions must fail without --patch-from
      let h3Failed = false;
      try {
        buildSegmentPlan(
          { compId: 'Test', width: 160, height: 90, fps: 30, durationInFrames: 60, scenes: [{ id: 's1', startSec: 0, endSec: 1 }, { id: 's2', startSec: 1, endSec: 2 }], showCredit: false, effectiveCreditDurationSec: 0, contentDurationSec: 2, totalDurationSec: 2, propsHash: 'p', assetHash: 'a' },
          { 'invalidate-transitions': '100' },
          {}
        );
      } catch {
        h3Failed = true;
      }
      if (!h3Failed) throw new Error('H3: buildSegmentPlan must reject unmatched --invalidate-transitions timestamp');
      // H4: runRenderMaster --dry-run --muted must pass --muted and omit --audio-codec
      const h4Args = [];
      appendRemotionAudioFlags(h4Args, { muted: true, audioBitrate: '256k' });
      if (!h4Args.includes('--muted') || h4Args.some((a) => a.startsWith('--audio-codec'))) {
        throw new Error(`H4: muted audio flags malformed: ${JSON.stringify(h4Args)}`);
      }
      // M9: large inline props must be rewritten to temp JSON file
      const bigProps = JSON.stringify({ caption: 'a'.repeat(40000) });
      const m9Prep = prepareSpawnArgsWithTempPropsFile([`--props=${bigProps}`], flashDir);
      try {
        if (!m9Prep.spawnArgs[0].startsWith('--props=') || m9Prep.spawnArgs[0].length > 512) {
          throw new Error('M9: large inline --props must be spilled to temp file');
        }
        const spilledFile = m9Prep.spawnArgs[0].slice('--props='.length);
        if (JSON.parse(fs.readFileSync(spilledFile, 'utf8')).caption.length !== 40000) {
          throw new Error('M9: spilled props file content mismatch');
        }
      } finally {
        m9Prep.cleanup();
      }
      console.log('H3_H4_H5_M2_M9_M11_SELFTEST_OK=1');
    }
    if (testFfmpeg && testFfprobe) {
      const g4Proj = path.join(td, 'proj_gate4_media');
      fs.mkdirSync(g4Proj, { recursive: true });
      const shortAudioMp4 = path.join(g4Proj, 'short_audio.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30:d=2',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.4',
        '-af', 'volume=-14dB',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k',
        shortAudioMp4,
      ], { stdio: 'ignore' });
      if (runGate4(shortAudioMp4, g4Proj, { 'min-bitrate-mbps': '0.001', 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0 ||
          runGate4(shortAudioMp4, g4Proj, { 'min-bitrate-mbps': '0.001', 'allow-short-audio': true, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 0) {
        throw new Error('Gate 4 must reject truncated audio unless --allow-short-audio is specified');
      }
      // 2-audio-stream probe + extractPatchSegmentsFromMp4 honoring disposition.default=1 + runRenderMaster post-probe
      const multiTrackMp4 = path.join(g4Proj, 'multi_audio_patch.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=1',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=1',
        '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=1',
        '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0',
        '-disposition:a:0', '0', '-disposition:a:1', 'default',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
        multiTrackMp4,
      ], { stdio: 'ignore' });
      const multiProbe = probeSegmentMedia(testFfprobe, multiTrackMp4, true);
      if (multiProbe.audioMap !== '0:2') {
        throw new Error(`Expected probeSegmentMedia to select default audio stream 0:2, got ${multiProbe.audioMap}`);
      }
      const patchRes = extractPatchSegmentsFromMp4({
        patchFromPath: multiTrackMp4,
        extractSegs: [{ id: 'act-1', fileName: 'seg_01_act-1.mp4', segFile: path.join(g4Proj, 'seg_01.mp4'), startFrame: 0, endFrame: 14, frameCount: 15 }],
        manifest: { compId: 'Mini', width: 160, height: 90, fps: 30, durationInFrames: 30 },
        ffmpeg: testFfmpeg,
        ffprobe: testFfprobe,
        bitrate: '1M',
        audioBitrate: '128k',
        mutedSegments: false,
      });
      if (patchRes.get('act-1')?.probe.frames !== 15 || !patchRes.get('act-1')?.probe.audio) {
        throw new Error('extractPatchSegmentsFromMp4 failed on multi-audio source with default stream on track 2');
      }
      // Mock remotion CLI verifying runRenderMaster ffprobe stream validation + sanitizeRenderManifest
      const verifyProj = path.join(td, 'proj_master_probe');
      fs.mkdirSync(path.join(verifyProj, 'src', 'data'), { recursive: true });
      fs.mkdirSync(path.join(verifyProj, 'node_modules', '@remotion', 'cli'), { recursive: true });
      fs.writeFileSync(
        path.join(verifyProj, 'src', 'data', 'timeline.ts'),
        `export const FPS = 30;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const ${durKey} = 1;\nexport const SCENES = [{ id: 'act-1', startSec: 0, endSec: 1 }];\n`,
        'utf8'
      );
      fs.writeFileSync(path.join(verifyProj, 'node_modules', '@remotion', 'cli', 'package.json'), '{"name":"@remotion/cli","version":"4.0.500"}', 'utf8');
      const goodVideoSrc = path.join(verifyProj, 'good_src.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=160x90:r=30:d=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', goodVideoSrc,
      ], { stdio: 'ignore' });
      const badVideoSrc = path.join(verifyProj, 'bad_src.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=20:d=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', badVideoSrc,
      ], { stdio: 'ignore' });
      fs.writeFileSync(
        path.join(verifyProj, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'),
        "const fs = require('fs'); if (process.env.MOCK_ACTION === 'noop') process.exit(0); if (process.env.MOCK_TEXT !== undefined) { fs.writeFileSync(process.argv[5], process.env.MOCK_TEXT); process.exit(0); } fs.copyFileSync(process.env.MOCK_SRC, process.argv[5]);\n",
        'utf8'
      );
      process.env.MOCK_SRC = badVideoSrc;
      const badOut = path.join(verifyProj, 'out', 'bad_out.mp4');
      const verifyManifestPath = path.join(verifyProj, 'out', 'render_manifest.json');
      if ((await runRenderMaster('MainComposition', verifyProj, { out: badOut })) === 0 ||
          fs.existsSync(badOut) ||
          fs.existsSync(verifyManifestPath)) {
        throw new Error('runRenderMaster must fail ffprobe verification cleanly without leaving bad mp4 or render_manifest.json');
      }
      process.env.MOCK_SRC = goodVideoSrc;
      const goodOut = path.join(verifyProj, 'out', 'good_out.mp4');
      if ((await runRenderMaster('MainComposition', verifyProj, { out: goodOut })) !== 0) {
        throw new Error('runRenderMaster expected to pass when output matches manifest frames/fps/duration');
      }
      const rmJson = JSON.parse(fs.readFileSync(path.join(verifyProj, 'out', 'render_manifest.json'), 'utf8'));
      if ('projectDir' in rmJson || rmJson.projectName !== path.basename(verifyProj)) {
        throw new Error(`Expected sanitized render_manifest.json with projectName and no projectDir: ${JSON.stringify(rmJson)}`);
      }
      // #05: runRenderMaster must fail cleanly and preserve existing output when CLI exits 0 with no file or ffprobe is unavailable
      const keepBytes = fs.readFileSync(goodOut);
      delete process.env.MOCK_SRC;
      process.env.MOCK_ACTION = 'noop';
      if ((await runRenderMaster('MainComposition', verifyProj, { out: goodOut })) === 0 ||
          !fs.readFileSync(goodOut).equals(keepBytes)) {
        throw new Error('runRenderMaster must fail and preserve prior output when subprocess exits 0 without writing output');
      }
      delete process.env.MOCK_ACTION;
      process.env.MOCK_TEXT = 'Not MP4';
      if ((await runRenderMaster('MainComposition', verifyProj, { out: goodOut, 'ffprobe-bin': 'none' })) === 0 ||
          !fs.readFileSync(goodOut).equals(keepBytes)) {
        throw new Error('runRenderMaster must fail and preserve prior output when ffprobe is unavailable with manifest');
      }
      delete process.env.MOCK_TEXT;
    }

    // 16. Multi-module stripTsAndRunTimeline + <CinemaShot>/<CinemaTransitionDirector> overlap expansion + --no-overlap-expand
    const overlapProj = path.join(td, 'proj_overlap_multimod');
    fs.mkdirSync(path.join(overlapProj, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(overlapProj, 'src', 'data', 'meta.json'), JSON.stringify({ dur: 6, fps: 24 }), 'utf8');
    fs.writeFileSync(path.join(overlapProj, 'src', 'data', 'constants.ts'), 'export const BAND_W = 1920;\nexport const BAND_H = 1080;\n', 'utf8');
    fs.writeFileSync(
      path.join(overlapProj, 'src', 'data', 'timeline.ts'),
      [
        "import meta from './meta.json';",
        "import { BAND_W, BAND_H } from './constants';",
        'export const FPS = meta.fps;',
        'export const WIDTH = BAND_W;',
        'export const HEIGHT = BAND_H;',
        `export const ${durKey} = meta.dur;`,
        "export const SCENES = [{ id: 'act-1', startSec: 0, endSec: 2 }, { id: 'act-2', startSec: 2, endSec: 4 }, { id: 'act-3', startSec: 4, endSec: 6 }];",
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(overlapProj, 'src', 'MainComposition.tsx'),
      'export const MainComposition = () => (<><CinemaShot outDur={1.2} /><CinemaShot /></>);\n',
      'utf8'
    );
    const overlapMf = resolveRenderManifest(overlapProj, 'MainComposition', {});
    if (!overlapMf || overlapMf.fps !== 24 || overlapMf.width !== 1920 || overlapMf.totalDurationSec !== 6) {
      throw new Error(`Multi-module stripTsAndRunTimeline failed: ${JSON.stringify(overlapMf)}`);
    }
    const ovCfg = detectProjectSceneOverlapConfig(overlapProj);
    if (!ovCfg.usesCinemaShot || Math.abs(ovCfg.outOverlapSec - 1.2) > 1e-6 || ovCfg.usesTransitionDirector) {
      throw new Error(`Unexpected detectProjectSceneOverlapConfig result: ${JSON.stringify(ovCfg)}`);
    }
    const ovSegDir = resolveDefaultSegDir(overlapProj, 'MainComposition', {});
    fs.mkdirSync(ovSegDir, { recursive: true });
    const ovRenderOpts = { compId: 'MainComposition', bitrate: '12M', audioBitrate: '256k', mutedSegments: false, propsJson: null, glBackend: process.platform === 'win32' ? 'angle' : null, segBrowser: null };
    const ovPlanBase = buildSegmentPlan(overlapMf, {}, { entry: 'src/index.ts', entryHash: null, preBundle: true, ...ovRenderOpts });
    const ovState = { version: resolveRuntimePluginVersion(), status: 'completed', renderRunId: 'run-ov-base', pendingSegments: [], manifest: { compId: 'MainComposition', entry: overlapMf.entry, entryHash: overlapMf.entryHash, width: 1920, height: 1080, fps: 24 }, segments: {} };
    for (const seg of ovPlanBase) {
      const fp = path.join(ovSegDir, seg.fileName);
      fs.writeFileSync(fp, `cached-${seg.id}`, 'utf8');
      ovState.segments[seg.id] = { fileName: seg.fileName, compId: 'MainComposition', width: 1920, height: 1080, fps: 24, startFrame: seg.startFrame, endFrame: seg.endFrame, frameCount: seg.frameCount, mutedSegments: false, signature: seg.signature, sha256: sha256File(fp), source: 'rendered', status: 'ready', renderRunId: 'run-ov-base' };
    }
    fs.writeFileSync(path.join(ovSegDir, 'segments_state.json'), JSON.stringify(ovState), 'utf8');
    const ovExpandRun = spawnSync(
      process.execPath,
      [process.argv[1], 'render-segments', 'MainComposition', '--project', overlapProj, '--only-scenes', 'act-1', '--dry-run'],
      { encoding: 'utf8' }
    );
    const ovNoExpandRun = spawnSync(
      process.execPath,
      [process.argv[1], 'render-segments', 'MainComposition', '--project', overlapProj, '--only-scenes', 'act-1', '--no-overlap-expand', '--dry-run'],
      { encoding: 'utf8' }
    );
    if (ovExpandRun.status !== 0 || !ovExpandRun.stdout.includes('renderCount=2, reusedCount=1') ||
        ovNoExpandRun.status !== 0 || !ovNoExpandRun.stdout.includes('renderCount=1, reusedCount=2')) {
      throw new Error(`Expected CinemaShot overlap expansion vs --no-overlap-expand mismatch:\nEXPAND:${ovExpandRun.stdout}\nNOEXP:${ovNoExpandRun.stdout}`);
    }
    // Aliased import `CinemaShot as Shot` must still trigger overlap expansion
    fs.writeFileSync(
      path.join(overlapProj, 'src', 'MainComposition.tsx'),
      "import { CinemaShot as Shot } from './engine/CinemaTransitions';\nexport const MainComposition = () => (<><Shot outDur={1.2} /><Shot /></>);\n",
      'utf8'
    );
    const aliasCfg = detectProjectSceneOverlapConfig(overlapProj);
    const ovAliasRun = spawnSync(
      process.execPath,
      [process.argv[1], 'render-segments', 'MainComposition', '--project', overlapProj, '--only-scenes', 'act-1', '--dry-run'],
      { encoding: 'utf8' }
    );
    if (!aliasCfg.usesCinemaShot || Math.abs(aliasCfg.outOverlapSec - 1.2) > 1e-6 ||
        ovAliasRun.status !== 0 || !ovAliasRun.stdout.includes('renderCount=2, reusedCount=1') ||
        !ovAliasRun.stdout.includes('重叠转场保护')) {
      throw new Error(`Expected CinemaShot alias import overlap expansion:\ncfg=${JSON.stringify(aliasCfg)}\nOUT:${ovAliasRun.stdout}`);
    }
    fs.writeFileSync(
      path.join(overlapProj, 'src', 'MainComposition.tsx'),
      'export const MainComposition = () => (<CinemaTransitionDirector halfDur={0.6} />);\n',
      'utf8'
    );
    const ovDirRun = spawnSync(
      process.execPath,
      [process.argv[1], 'render-segments', 'MainComposition', '--project', overlapProj, '--only-scenes', 'act-2', '--dry-run'],
      { encoding: 'utf8' }
    );
    if (ovDirRun.status !== 0 || !ovDirRun.stdout.includes('renderCount=3, reusedCount=0')) {
      throw new Error(`Expected CinemaTransitionDirector to expand both adjacent scenes: ${ovDirRun.stdout}`);
    }

    // 17. Choice last-write-wins (act-1.variant=B -> act-1=C), __global & fidelity & tailHold, deliverables stale SRT & shot_sheet continuous cursor
    const lwwProj = path.join(td, 'proj_lww_global');
    fs.mkdirSync(path.join(lwwProj, 'src', 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(lwwProj, 'src', 'data', 'timeline.ts'),
      [
        'export const FPS = 24;',
        'export const WIDTH = 1920;',
        'export const HEIGHT = 1080;',
        `export const ${durKey} = 5;`,
        "export const SCENES = [{ id: 'act-1', startSec: 0, endSec: 2 }, { id: 'act-2', startSec: 2, endSec: 4 }];",
        `export const ${cuesKey} = [{ startSec: 0.5, endSec: 2.0, text: '主语文字幕' }];`,
      ].join('\n'),
      'utf8'
    );
    if (runChoiceCommand('apply', 'act-1.variant=B,act-1.fidelity=sculptural,__global.durationScale=2,__global.fontPreset=creative-poster', lwwProj, {}) !== 0 ||
        runChoiceCommand('apply', 'act-1=C', lwwProj, {}) !== 0) {
      throw new Error('Expected last-write-wins choice apply sequence to pass');
    }
    const lwwState = loadProjectChoices(lwwProj);
    const lwwAct1Ov = resolveEffectiveSceneOverrideNode(lwwState.current.sceneOverrides, 'act-1');
    const lwwMf = resolveRenderManifest(lwwProj, 'MainComposition', {});
    if (lwwState.current.sceneOverrides?.['act-1']?.variant !== undefined ||
        lwwState.current.sceneVariants?.['act-1'] !== 'C' ||
        lwwAct1Ov.fidelity !== 'sculptural' ||
        lwwAct1Ov.fontPreset !== 'creative-poster' ||
        Math.abs(lwwMf.contentDurationSec - 9) > 1e-3 ||
        Math.abs(lwwMf.scenes[1].endSec - 8) > 1e-3) {
      throw new Error(`Unexpected __global / tailHold / last-write-wins resolution: state=${JSON.stringify(lwwState.current)}, mf=${JSON.stringify(lwwMf)}`);
    }
    const delivStaleDir = path.join(lwwProj, 'out', 'deliv_clean');
    fs.mkdirSync(delivStaleDir, { recursive: true });
    fs.writeFileSync(path.join(delivStaleDir, 'subtitles.secondary.srt'), 'stale-secondary', 'utf8');
    if (runDeliverables(lwwProj, { 'out-dir': delivStaleDir }) !== 0) {
      throw new Error('runDeliverables failed on lwwProj');
    }
    const delivMf = JSON.parse(fs.readFileSync(path.join(delivStaleDir, 'render_manifest.json'), 'utf8'));
    const delivSs = JSON.parse(fs.readFileSync(path.join(delivStaleDir, 'shot_sheet.json'), 'utf8'));
    if (fs.existsSync(path.join(delivStaleDir, 'subtitles.secondary.srt')) ||
        'projectDir' in delivMf || delivMf.projectName !== path.basename(lwwProj) ||
        delivSs.scenes[0].startFrame !== 0 || delivSs.scenes[0].endFrame !== 96 || delivSs.scenes[1].endFrame !== 192) {
      throw new Error('Deliverables failed stale secondary SRT removal, manifest sanitization, or continuous shot_sheet cursor');
    }

    // 18. Feedback --replay fps/media restore & --live (including scratch range-fallback + src/index.tsx spec + missing-media assetHash warning)
    const fbProj = path.join(td, 'proj_fb_media');
    fs.mkdirSync(path.join(fbProj, 'src', 'data'), { recursive: true });
    fs.mkdirSync(path.join(fbProj, 'scratch'), { recursive: true });
    fs.writeFileSync(path.join(fbProj, 'src', 'data', 'timeline.ts'), goodTl, 'utf8');
    const archivedMp4 = path.join(fbProj, 'scratch', 'archived_preview.mp4');
    fs.writeFileSync(archivedMp4, 'ARCHIVED-MP4-BYTES', 'utf8');
    if (runFeedbackCommand(fbProj, { at: '00:02', fps: '60', 'preview-file': archivedMp4, note: '记住60fps和预览片' }) !== 0) {
      throw new Error('Expected feedback with --fps and --preview-file to succeed');
    }
    const fbEntry = loadProjectChoices(fbProj)?.feedbackLog?.[0];
    if (!fbEntry || fbEntry.previewFps !== 60 || !fbEntry.assetHash || !fbEntry.propsHash || fbEntry.previewFile !== 'scratch/archived_preview.mp4') {
      throw new Error(`Missing feedback previewFps/hashes/previewFile: ${JSON.stringify(fbEntry)}`);
    }
    const restoredOut = path.join(fbProj, 'out', 'restored_preview.mp4');
    if (runFeedbackCommand(fbProj, { replay: '1', out: restoredOut }) !== 0 ||
        fs.readFileSync(restoredOut, 'utf8') !== 'ARCHIVED-MP4-BYTES') {
      throw new Error('Expected non-dry-run feedback --replay 1 to restore archived media');
    }
    fs.writeFileSync(path.join(fbProj, 'src', 'data', 'timeline.ts'), goodTl.replace('FPS = 24;', 'FPS = 30;'), 'utf8');
    const replaySnapRes = spawnSync(process.execPath, [process.argv[1], 'feedback', '--replay', '1', '--dry-run', '--project', fbProj], { encoding: 'utf8' });
    const replayLiveRes = spawnSync(process.execPath, [process.argv[1], 'feedback', '--replay', '1', '--live', '--dry-run', '--project', fbProj], { encoding: 'utf8' });
    if (replaySnapRes.status !== 0 || !replaySnapRes.stdout.includes('PREVIEW_DRY_RUN_FPS=60') || !replaySnapRes.stdout.includes('--fps=60 --duration=') ||
        replayLiveRes.status !== 0 || !replayLiveRes.stdout.includes('PREVIEW_DRY_RUN_FPS=30')) {
      throw new Error(`Expected snapshot vs --live replay mismatch:\nSNAP:${replaySnapRes.stdout}\nLIVE:${replayLiveRes.stdout}`);
    }
    if (testFfmpeg && testFfprobe) {
      // Simulate 24fps preview in scratch (every-nth-frame=1, 15 frames for 0.11-0.71), feedback recorded without --fps, then timeline edited to 30fps
      const fbRangeProj = path.join(td, 'proj_fb_range_fallback');
      fs.mkdirSync(path.join(fbRangeProj, 'src', 'data'), { recursive: true });
      fs.mkdirSync(path.join(fbRangeProj, 'scratch'), { recursive: true });
      fs.writeFileSync(path.join(fbRangeProj, 'src', 'data', 'timeline.ts'), goodTl, 'utf8');
      fs.writeFileSync(path.join(fbRangeProj, 'src', 'index.tsx'), 'import { Composition } from "remotion"; export const Reg = () => (<><Composition id="MainComposition" fps={24} durationInFrames={240} width={1920} height={1080} /><Composition id="AltComp" fps={60} durationInFrames={120} width={320} height={180} /></>);', 'utf8');
      const idxSpecs = parseRootCompositionSpecs(fbRangeProj, { width: 1920, height: 1080, fps: 24 }, 'src/index.tsx');
      if (idxSpecs.AltComp?.fps !== 60 || idxSpecs.AltComp?.durationInFrames !== 120 || idxSpecs.AltComp?.width !== 320) {
        throw new Error(`Expected parseRootCompositionSpecs to parse src/index.tsx: ${JSON.stringify(idxSpecs)}`);
      }
      const scratch24Path = path.join(fbRangeProj, 'scratch', 'preview_MainComposition_0.11s_0.71s_deadbeef1234.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=24:d=0.625',
        '-frames:v', '15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', scratch24Path,
      ], { stdio: 'ignore' });
      const fbRangeMf = resolveRenderManifest(fbRangeProj, 'MainComposition', {});
      fs.writeFileSync(
        `${scratch24Path}.meta.json`,
        JSON.stringify({
          version: 1,
          compId: 'MainComposition',
          entry: fbRangeMf.entry,
          entryHash: fbRangeMf.entryHash,
          startSec: 0.11,
          endSec: 0.71,
          fps: 24,
          scale: 0.5,
          everyNthFrame: 1,
          propsHash: fbRangeMf.propsHash,
          assetHash: fbRangeMf.assetHash,
          sha256: sha256File(scratch24Path),
        }, null, 2) + '\n',
        'utf8'
      );
      if (runFeedbackCommand(fbRangeProj, { at: '0.41', pad: '0.3', note: '24fps red flash' }) !== 0) {
        throw new Error('Expected feedback without --fps to auto-match 24fps scratch preview');
      }
      const fb24Entry = loadProjectChoices(fbRangeProj)?.feedbackLog?.[0];
      if (!fb24Entry || Math.abs(fb24Entry.previewFps - 24) > 1e-4 || fb24Entry.previewEveryNthFrame !== 1 || fb24Entry.previewFile !== 'scratch/preview_MainComposition_0.11s_0.71s_deadbeef1234.mp4') {
        throw new Error(`Expected auto-matched 24fps/everyNth=1 scratch preview, got ${JSON.stringify(fb24Entry)}`);
      }
      fs.writeFileSync(path.join(fbRangeProj, 'src', 'data', 'timeline.ts'), goodTl.replace('FPS = 24;', 'FPS = 30;'), 'utf8');
      const fb24RestoredOut = path.join(fbRangeProj, 'out', 'restored_24fps.mp4');
      if (runFeedbackCommand(fbRangeProj, { replay: '1', out: fb24RestoredOut }) !== 0) {
        throw new Error('Expected feedback --replay 1 to restore 24fps archived file after timeline FPS change');
      }
      const fb24Probe = probeSegmentMedia(testFfprobe, fb24RestoredOut, true);
      if (fb24Probe.frames !== 15 || Math.abs((fb24Probe.video?.fps || 0) - 24) > 0.01) {
        throw new Error(`Expected restored replay file to stay 24fps/15f, got ${JSON.stringify(fb24Probe)}`);
      }
      fs.rmSync(scratch24Path, { force: true });
      const missingArchivedReplay = spawnSync(process.execPath, [process.argv[1], 'feedback', '--replay', '1', '--dry-run', '--project', fbRangeProj], { encoding: 'utf8' });
      if (missingArchivedReplay.status !== 0 ||
          !missingArchivedReplay.stdout.includes('PREVIEW_DRY_RUN_FPS=24') ||
          !missingArchivedReplay.stdout.includes('--fps=24 --duration=240') ||
          !(missingArchivedReplay.stderr || '').includes('changed since feedback #1 was recorded')) {
        throw new Error(`Expected deleted-archive fallback to warn and keep 24fps:\nSTDOUT:${missingArchivedReplay.stdout}\nSTDERR:${missingArchivedReplay.stderr}`);
      }
    }

    // 19. Gate 1 fixes (scaled cue limit, key-order-agnostic cues, 0x323af/0xf900 cmap, creditText/MainComposition/Root, active fontPreset scope, parseRootCompositionSpecs, stale lock recovery)
    const makeMiniTtf = (ranges) => {
      const numGroups = ranges.length;
      const cmapOffset = 28;
      const subOff = 12;
      const subLen = 16 + numGroups * 12;
      const buf = Buffer.alloc(cmapOffset + subOff + subLen);
      buf.writeUInt32BE(0x00010000, 0);
      buf.writeUInt16BE(1, 4);
      buf.write('cmap', 12, 'ascii');
      buf.writeUInt32BE(cmapOffset, 20);
      buf.writeUInt32BE(subOff + subLen, 24);
      buf.writeUInt16BE(1, cmapOffset + 2);
      buf.writeUInt16BE(3, cmapOffset + 4);
      buf.writeUInt16BE(10, cmapOffset + 6);
      buf.writeUInt32BE(subOff, cmapOffset + 8);
      const sub = cmapOffset + subOff;
      buf.writeUInt16BE(12, sub);
      buf.writeUInt32BE(subLen, sub + 4);
      buf.writeUInt32BE(numGroups, sub + 12);
      ranges.forEach(([s, e], idx) => {
        const gOff = sub + 16 + idx * 12;
        buf.writeUInt32BE(s, gOff);
        buf.writeUInt32BE(e, gOff + 4);
        buf.writeUInt32BE(idx + 1, gOff + 8);
      });
      return buf;
    };
    const g1Proj = path.join(td, 'proj_gate1_v2');
    fs.mkdirSync(path.join(g1Proj, 'src', 'data'), { recursive: true });
    fs.mkdirSync(path.join(g1Proj, 'public', 'fonts'), { recursive: true });
    fs.writeFileSync(
      path.join(g1Proj, 'src', 'data', 'timeline.ts'),
      [
        'export const FPS = 24;',
        'export const WIDTH = 1920;',
        'export const HEIGHT = 1080;',
        `export const ${durKey} = 5;`,
        "export const SCENES = [{ id: 'act-1', startSec: 0, endSec: 5 }];",
        `export const ${cuesKey} = [\n  { text: '反序有效字幕', endSec: 8.5, startSec: 1.0 },\n];`,
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(g1Proj, 'src', 'Root.tsx'),
      'import { Composition } from "remotion"; export const Root = () => (<Composition id="SingleComp" fps={60} durationInFrames={360} width={1920} height={1080} />);',
      'utf8'
    );
    fs.writeFileSync(path.join(g1Proj, 'src', 'MainComposition.tsx'), 'export const TITLE_CN = "主片汉字";\n', 'utf8');
    // Stale lock recovery test + creditText + __global.durationScale=2 (extends 5s -> 10s so 8.5s cue passes)
    const g1ChoicePath = getProjectChoicesPath(g1Proj);
    const g1LockPath = `${g1ChoicePath}.lock`;
    fs.writeFileSync(g1LockPath, JSON.stringify({ pid: 99999999, createdAtMs: Date.now() - 60000 }), 'utf8');
    if (runChoiceCommand('apply', '__global.durationScale=2,fontPreset=creative-poster,creditText="署名徽"', g1Proj, {}) !== 0) {
      throw new Error('Expected stale lock recovery + choice apply to succeed');
    }
    const specRoot = parseRootCompositionSpecs(g1Proj);
    if (specRoot.SingleComp?.fps !== 60 || specRoot.SingleComp?.durationInFrames !== 360) {
      throw new Error(`parseRootCompositionSpecs missed SingleComp fps/durationInFrames: ${JSON.stringify(specRoot)}`);
    }
    const activeCp = [0x4e00, 0x9fff];
    const rareCompat = 0xf900; // CJK Compatibility Ideograph
    const rareExtG = 0x31350; // <= 0x323af Ext-G
    // Unused ZCOOLXiaoWei covers everything including 0xF900 & 0x31350, whereas active ZCOOLQingKeHuangYou (creative-poster) omits 0xF900 & 0x31350!
    fs.writeFileSync(path.join(g1Proj, 'public', 'fonts', 'ZCOOLXiaoWei-Regular.ttf'), makeMiniTtf([[0x4e00, 0x9fff], [rareCompat, rareCompat], [rareExtG, rareExtG]]));
    fs.writeFileSync(path.join(g1Proj, 'public', 'fonts', 'ZCOOLQingKeHuangYou-Regular.ttf'), makeMiniTtf([activeCp]));
    if (runGate1(g1Proj, { 'no-tsc': true }) !== 0) {
      throw new Error('Expected Gate 1 to pass swapped cue keys within __global.durationScale=2 + active font coverage');
    }
    // Inject U+F900 in MainComposition.tsx -> active creative-poster font lacks it even though unused ZCOOLXiaoWei has it -> MUST FAIL
    fs.writeFileSync(path.join(g1Proj, 'src', 'MainComposition.tsx'), `export const TITLE_CN = "主片${String.fromCodePoint(rareCompat)}";\n`, 'utf8');
    if (runGate1(g1Proj, { 'no-tsc': true }) === 0) {
      throw new Error('Expected Gate 1 to fail when active fontPreset font misses U+F900 present only in unused font');
    }
    // Inject U+31350 (CJK Ext-G <= 0x323af) in creditText -> MUST FAIL until active font adds it
    fs.writeFileSync(path.join(g1Proj, 'src', 'MainComposition.tsx'), 'export const TITLE_CN = "主片";\n', 'utf8');
    runChoiceCommand('apply', `creditText="署名${String.fromCodePoint(rareExtG)}"`, g1Proj, {});
    if (runGate1(g1Proj, { 'no-tsc': true }) === 0) {
      throw new Error('Expected Gate 1 to scan creditText and fail on missing Ext-G codepoint <= 0x323af');
    }
    fs.writeFileSync(path.join(g1Proj, 'public', 'fonts', 'ZCOOLQingKeHuangYou-Regular.ttf'), makeMiniTtf([activeCp, [rareExtG, rareExtG]]));
    if (runGate1(g1Proj, { 'no-tsc': true }) !== 0) {
      throw new Error('Expected Gate 1 to pass once active font includes Ext-G codepoint <= 0x323af');
    }
    const strippedUrlCheck = stripJsComments('const u = "http://a/*b*/"; // Math.random()\n/* multi\nline */ const x = 1;');
    if (!strippedUrlCheck.includes('"http://a/*b*/"') || strippedUrlCheck.includes('Math.random') || (strippedUrlCheck.match(/\n/g) || []).length !== 2) {
      throw new Error(`stripJsComments failed string preservation or line-count parity: ${strippedUrlCheck}`);
    }

    // 20. v3.28.1 Regressions: Gate 4 corrupted video & probeSegmentMedia countFrames (#01/S2), interrupted segment state (#02),
    //     --patch-from sha256 cache check (#03), and NLE strict frames / zero-scene / short-audio EDL / multi-scene markers (#06-#09)
    const patchChangeSeg = { id: 'act-1', startFrame: 0, endFrame: 29, frameCount: 30, signature: 'sig-current' };
    const patchChangeFile = path.join(td, 'patched_hash_seg.mp4');
    fs.writeFileSync(patchChangeFile, 'patched-bytes-red', 'utf8');
    const patchHashPrev = {
      fileName: 'seg_01_act-1.mp4',
      compId: 'MainComposition',
      width: 1920,
      height: 1080,
      fps: 30,
      startFrame: 0,
      endFrame: 29,
      frameCount: 30,
      mutedSegments: true,
      signature: null,
      source: 'patched-from-mp4',
      patchFromSha256: 'sha_red_master',
      sha256: sha256File(patchChangeFile),
      status: 'ready',
      renderRunId: 'run-a',
    };
    const patchHashPrevState = {
      version: resolveRuntimePluginVersion(),
      status: 'completed',
      renderRunId: 'run-a',
      pendingSegments: [],
      manifest: { compId: 'MainComposition', width: 1920, height: 1080, fps: 30 },
      segments: { 'act-1': patchHashPrev },
    };
    const samePatchAction = evaluateSegmentReuseDecision({
      seg: patchChangeSeg,
      segFile: patchChangeFile,
      previous: patchHashPrev,
      prevState: patchHashPrevState,
      prevManifest: patchHashPrevState.manifest,
      manifest: { compId: 'MainComposition', width: 1920, height: 1080, fps: 30 },
      mutedSegments: true,
      surgicalMode: true,
      hasPatchFrom: true,
      patchFromSha256: 'sha_red_master',
    });
    const switchedPatchAction = evaluateSegmentReuseDecision({
      seg: patchChangeSeg,
      segFile: patchChangeFile,
      previous: patchHashPrev,
      prevState: patchHashPrevState,
      prevManifest: patchHashPrevState.manifest,
      manifest: { compId: 'MainComposition', width: 1920, height: 1080, fps: 30 },
      mutedSegments: true,
      surgicalMode: true,
      hasPatchFrom: true,
      patchFromSha256: 'sha_blue_master',
    });
    const pendingReuseAction = evaluateSegmentReuseDecision({
      seg: patchChangeSeg,
      segFile: patchChangeFile,
      previous: { ...patchHashPrev, status: 'pending' },
      prevState: patchHashPrevState,
      prevManifest: patchHashPrevState.manifest,
      manifest: { compId: 'MainComposition', width: 1920, height: 1080, fps: 30 },
      mutedSegments: true,
      surgicalMode: true,
      hasPatchFrom: false,
    });
    if (samePatchAction !== 'REUSED_PATCH' || switchedPatchAction !== 'EXTRACT_PATCH' || pendingReuseAction !== 'RENDER') {
      throw new Error(`Unexpected patch-from hash / pending reuse decisions: same=${samePatchAction}, switched=${switchedPatchAction}, pending=${pendingReuseAction}`);
    }

    if (testFfmpeg && testFfprobe) {
      const v328Dir = path.join(td, 'proj_v328_reg');
      fs.mkdirSync(path.join(v328Dir, 'src', 'data'), { recursive: true });
      fs.mkdirSync(path.join(v328Dir, 'out', 'stems'), { recursive: true });
      const tlTwoAct = [
        'export const FPS = 30;',
        'export const WIDTH = 160;',
        'export const HEIGHT = 90;',
        `export const ${durKey} = 2;`,
        "export const SCENES = [{ id: 'a', startSec: 0, endSec: 1 }, { id: 'b', startSec: 1, endSec: 2 }];",
        `export const ${cuesKey} = [{ startSec: 0.5, endSec: 0.8, text: 'first' }, { startSec: 1.2, endSec: 1.8, text: 'last' }];`,
      ].join('\n');
      fs.writeFileSync(path.join(v328Dir, 'src', 'data', 'timeline.ts'), tlTwoAct, 'utf8');

      // #01 & S2: Build 60-frame MP4 with intact AAC audio and zero out video samples 30..59 in mdat
      const avFull = path.join(v328Dir, 'avfull.mp4');
      const avDamaged = path.join(v328Dir, 'avdamaged.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=2',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
        '-af', 'volume=-14dB',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
        '-movflags', '+faststart',
        avFull,
      ], { stdio: 'ignore' });

      const corruptTailVideoSamples = (srcFile, dstFile, keepSamples = 30) => {
        const buf = Buffer.from(fs.readFileSync(srcFile));
        const iterBoxes = (start, end) => {
          const list = [];
          let pos = start;
          while (pos + 8 <= end) {
            let size = buf.readUInt32BE(pos);
            const type = buf.toString('ascii', pos + 4, pos + 8);
            let hdr = 8;
            if (size === 1 && pos + 16 <= end) {
              size = Number(buf.readBigUInt64BE(pos + 8));
              hdr = 16;
            } else if (size === 0) {
              size = end - pos;
            }
            if (size < hdr || pos + size > end) break;
            list.push({ type, start: pos, dataStart: pos + hdr, end: pos + size });
            pos += size;
          }
          return list;
        };
        const findChild = (start, end, target) => iterBoxes(start, end).find((b) => b.type === target);
        const moov = findChild(0, buf.length, 'moov');
        if (!moov) throw new Error('Test MP4 missing moov box');
        for (const trak of iterBoxes(moov.dataStart, moov.end).filter((b) => b.type === 'trak')) {
          const mdia = findChild(trak.dataStart, trak.end, 'mdia');
          const hdlr = mdia && findChild(mdia.dataStart, mdia.end, 'hdlr');
          if (!hdlr || buf.toString('ascii', hdlr.dataStart + 8, hdlr.dataStart + 12) !== 'vide') continue;
          const minf = findChild(mdia.dataStart, mdia.end, 'minf');
          const stbl = minf && findChild(minf.dataStart, minf.end, 'stbl');
          const stsz = stbl && findChild(stbl.dataStart, stbl.end, 'stsz');
          const stsc = stbl && findChild(stbl.dataStart, stbl.end, 'stsc');
          const stco = stbl && findChild(stbl.dataStart, stbl.end, 'stco');
          if (!stsz || !stsc || !stco) continue;
          const uniformSize = buf.readUInt32BE(stsz.dataStart + 4);
          const sampleCount = buf.readUInt32BE(stsz.dataStart + 8);
          const sampleSizes = [];
          for (let i = 0; i < sampleCount; i++) {
            sampleSizes.push(uniformSize !== 0 ? uniformSize : buf.readUInt32BE(stsz.dataStart + 12 + i * 4));
          }
          const scCount = buf.readUInt32BE(stsc.dataStart + 4);
          const scEntries = [];
          for (let i = 0; i < scCount; i++) {
            scEntries.push({
              firstChunk: buf.readUInt32BE(stsc.dataStart + 8 + i * 12),
              samplesPerChunk: buf.readUInt32BE(stsc.dataStart + 12 + i * 12),
            });
          }
          const coCount = buf.readUInt32BE(stco.dataStart + 4);
          let sIdx = 0;
          for (let c = 0; c < coCount && sIdx < sampleCount; c++) {
            const chunkNum = c + 1;
            let spc = scEntries[0].samplesPerChunk;
            for (const entry of scEntries) {
              if (chunkNum >= entry.firstChunk) spc = entry.samplesPerChunk;
            }
            let off = buf.readUInt32BE(stco.dataStart + 8 + c * 4);
            for (let k = 0; k < spc && sIdx < sampleCount; k++, sIdx++) {
              const sz = sampleSizes[sIdx];
              if (sIdx >= keepSamples && off + sz <= buf.length) {
                buf.fill(0, off, off + sz);
              }
              off += sz;
            }
          }
        }
        fs.writeFileSync(dstFile, buf);
      };
      corruptTailVideoSamples(avFull, avDamaged, 30);

      if (runGate4(avFull, v328Dir, { 'from-manifest': 'MainComposition', 'min-bitrate-mbps': '0.001', 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 0) {
        throw new Error('Expected intact 60f MP4 to pass Gate 4');
      }
      const damagedProbe = probeSegmentMedia(testFfprobe, avDamaged, true);
      if (damagedProbe.frames >= 60 || damagedProbe.containerFrames !== 60) {
        throw new Error(`Expected probeSegmentMedia(..., true) on damaged MP4 not to fall back to container 60 frames: ${JSON.stringify(damagedProbe)}`);
      }
      if (runGate4(avDamaged, v328Dir, { 'from-manifest': 'MainComposition', 'min-bitrate-mbps': '0.001', 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0 ||
          runGate4(avDamaged, v328Dir, { 'from-manifest': 'MainComposition', 'min-bitrate-mbps': '0.001', 'allow-flash-frames': true, 'skip-flash-scan': true, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('Gate 4 must reject corrupted half-decoded MP4 even with --allow-flash-frames / --skip-flash-scan');
      }
      console.log('GATE4_CORRUPT_VIDEO_BLOCKED=1');

      // #03 end-to-end --patch-from MP4 switch (red -> blue)
      const redMaster = path.join(v328Dir, 'red_master.mp4');
      const blueMaster = path.join(v328Dir, 'blue_master.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', redMaster,
      ], { stdio: 'ignore' });
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', blueMaster,
      ], { stdio: 'ignore' });
      const mfTwo = resolveRenderManifest(v328Dir, 'MainComposition', {});
      const planTwo = buildSegmentPlan(mfTwo, { 'only-scenes': 'a' }, {});
      const segDirTwo = resolveDefaultSegDir(v328Dir, 'MainComposition', {});
      fs.mkdirSync(segDirTwo, { recursive: true });
      const segAFile = path.join(segDirTwo, planTwo[0].fileName);
      const segBFile = path.join(segDirTwo, planTwo[1].fileName);
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=160x90:r=30:d=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', segAFile,
      ], { stdio: 'ignore' });
      const redSlice = extractPatchSegmentsFromMp4({
        patchFromPath: redMaster,
        extractSegs: [{ ...planTwo[1], segFile: segBFile }],
        manifest: mfTwo,
        ffmpeg: testFfmpeg,
        ffprobe: testFfprobe,
        bitrate: '2M',
        audioBitrate: '128k',
        mutedSegments: true,
      });
      const prevPatchState = {
        version: resolveRuntimePluginVersion(),
        status: 'completed',
        renderRunId: 'run-patch-1',
        pendingSegments: [],
        manifest: { compId: mfTwo.compId, entry: mfTwo.entry, entryHash: mfTwo.entryHash, width: mfTwo.width, height: mfTwo.height, fps: mfTwo.fps, durationInFrames: mfTwo.durationInFrames, propsHash: mfTwo.propsHash, assetHash: mfTwo.assetHash },
        segments: {
          a: { fileName: planTwo[0].fileName, compId: mfTwo.compId, width: mfTwo.width, height: mfTwo.height, fps: mfTwo.fps, startFrame: 0, endFrame: 29, frameCount: 30, mutedSegments: true, signature: planTwo[0].signature, sha256: sha256File(segAFile), source: 'rendered', status: 'ready', renderRunId: 'run-patch-1' },
          b: { fileName: planTwo[1].fileName, compId: mfTwo.compId, width: mfTwo.width, height: mfTwo.height, fps: mfTwo.fps, startFrame: 30, endFrame: 59, frameCount: 30, mutedSegments: true, signature: null, patchFromSha256: sha256File(redMaster), sha256: redSlice.get('b').sha256, source: 'patched-from-mp4', status: 'ready', renderRunId: 'run-patch-1' },
        },
      };
      const switchAct = evaluateSegmentReuseDecision({
        seg: planTwo[1],
        segFile: segBFile,
        previous: prevPatchState.segments.b,
        prevState: prevPatchState,
        prevManifest: prevPatchState.manifest,
        manifest: mfTwo,
        mutedSegments: true,
        surgicalMode: true,
        hasPatchFrom: true,
        patchFromSha256: sha256File(blueMaster),
      });
      if (switchAct !== 'EXTRACT_PATCH') {
        throw new Error(`Expected switching --patch-from from red to blue MP4 to re-extract, got ${switchAct}`);
      }

      // #02: Interrupted render state must be rejected by export-nle --require-media even with matching manifest & valid mp4 files
      const interruptedState = {
        ...prevPatchState,
        status: 'in_progress',
        renderRunId: 'run-interrupted-2',
        pendingSegments: ['b'],
        segments: {
          a: { ...prevPatchState.segments.a, renderRunId: 'run-interrupted-2', status: 'ready' },
          b: { ...prevPatchState.segments.b, renderRunId: 'run-patch-1', status: 'pending' },
        },
      };
      fs.writeFileSync(path.join(segDirTwo, 'segments_state.json'), JSON.stringify(interruptedState, null, 2), 'utf8');
      if (runExportNle('MainComposition', v328Dir, { 'out-dir': path.join(v328Dir, 'nle_interrupted'), 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('Expected export-nle --require-media to reject interrupted in_progress / mixed-run segments');
      }

      // #09 (segment mode): completing segments allows export-nle and places 'last' marker (frame 36) inside segment b at start=6/30s
      const completedSegState = {
        ...prevPatchState,
        status: 'completed',
        renderRunId: 'run-patch-1',
        pendingSegments: [],
        segments: {
          a: { ...prevPatchState.segments.a, renderRunId: 'run-patch-1', status: 'ready' },
          b: { ...prevPatchState.segments.b, renderRunId: 'run-patch-1', status: 'ready' },
        },
      };
      fs.writeFileSync(path.join(segDirTwo, 'segments_state.json'), JSON.stringify(completedSegState, null, 2), 'utf8');
      const segNleDir = path.join(v328Dir, 'nle_seg_markers');
      if (runExportNle('MainComposition', v328Dir, { 'out-dir': segNleDir, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
        throw new Error('Expected export-nle --require-media on completed two-segment project to pass');
      }
      const segFcpxml = fs.readFileSync(path.join(segNleDir, 'timeline.fcpxml'), 'utf8');
      const segBClipMatch = segFcpxml.match(/<asset-clip[^>]*name="b"[^>]*>([\s\S]*?)<\/asset-clip>/);
      if (!segBClipMatch || !segBClipMatch[1].includes('start="6/30s"') || !segBClipMatch[1].includes('value="last"')) {
        throw new Error(`Expected second-scene cue marker at 6/30s inside segment b clip:\n${segFcpxml}`);
      }
      const badMarkerFcpxml = segFcpxml
        .replace(/<asset-clip[^>]*name="b"[^>]*>[\s\S]*?<\/asset-clip>/, '<asset-clip ref="r_v2" offset="30/30s" name="b" start="0s" duration="30/30s"/>')
        .replace('value="first"/>', 'value="first"/>\n            <marker start="36/30s" duration="18/30s" value="last"/>');
      const badMarkerCheck = validateNleTimelineRoundTrip(
        badMarkerFcpxml,
        fs.readFileSync(path.join(segNleDir, 'timeline.edl'), 'utf8'),
        { fps: 30, totalFrames: 60, segmentCount: 2, stemCount: 0 }
      );
      if (badMarkerCheck.ok || !badMarkerCheck.errors.some((e) => e.includes('outside parent clip'))) {
        throw new Error('Expected validateNleTimelineRoundTrip to catch out-of-bounds marker inside clip a');
      }

      // #06: 59-frame complete MP4 & damaged 30/60 MP4 must fail export-nle --require-media
      const red59 = path.join(v328Dir, 'red59.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=2',
        '-frames:v', '59', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', red59,
      ], { stdio: 'ignore' });
      if (runExportNle('MainComposition', v328Dir, { 'out-dir': path.join(v328Dir, 'nle_59'), master: red59, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0 ||
          runExportNle('MainComposition', v328Dir, { 'out-dir': path.join(v328Dir, 'nle_dmg'), master: avDamaged, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('Expected export-nle --require-media to reject 59-frame short master and corrupted 30/60 master');
      }

      // #08: 0.5s short audio stem + --allow-short-audio -> both FCPXML & EDL out points equal 15 frames (00:00:00:15)
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.5',
        '-ac', '2', '-c:a', 'pcm_s16le', path.join(v328Dir, 'out', 'stems', 'music.wav'),
      ], { stdio: 'ignore' });
      const shortAudNleDir = path.join(v328Dir, 'nle_short_audio');
      if (runExportNle('MainComposition', v328Dir, { 'out-dir': shortAudNleDir, master: avFull, 'require-media': true, 'allow-short-audio': true, 'ffprobe-bin': testFfprobe }) !== 0) {
        throw new Error('Expected export-nle --allow-short-audio with intact 60f master to pass');
      }
      const shortAudEdl = fs.readFileSync(path.join(shortAudNleDir, 'timeline.edl'), 'utf8');
      const shortAudFcpxml = fs.readFileSync(path.join(shortAudNleDir, 'timeline.fcpxml'), 'utf8');
      if (!shortAudEdl.includes('00:00:00:00 00:00:00:15 00:00:00:00 00:00:00:15') ||
          !shortAudFcpxml.includes('duration="15/30s"') ||
          !shortAudFcpxml.includes('start="36/30s"')) {
        throw new Error(`Expected matching 15f audio out point in EDL & master marker at 36/30s:\nEDL:\n${shortAudEdl}\nXML:\n${shortAudFcpxml}`);
      }

      // #07: zero-scene timeline (SCENES=[]) must fail when no master exists and export single full clip when master provided
      const zeroSceneProj = path.join(td, 'proj_zero_scenes');
      fs.mkdirSync(path.join(zeroSceneProj, 'src', 'data'), { recursive: true });
      fs.writeFileSync(
        path.join(zeroSceneProj, 'src', 'data', 'timeline.ts'),
        `export const FPS = 30;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const ${durKey} = 2;\nexport const SCENES = [];\n`,
        'utf8'
      );
      if (runExportNle('MainComposition', zeroSceneProj, { 'out-dir': path.join(zeroSceneProj, 'nle_none'), 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('Expected zero-scene export-nle without any master video to fail');
      }
      const zeroWithMasterDir = path.join(zeroSceneProj, 'nle_master');
      if (runExportNle('MainComposition', zeroSceneProj, { 'out-dir': zeroWithMasterDir, master: avFull, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
        throw new Error('Expected zero-scene export-nle with intact 60f master to generate single full clip');
      }
      const zeroMeta = JSON.parse(fs.readFileSync(path.join(zeroWithMasterDir, 'nle_relay_manifest.json'), 'utf8'));
      if (zeroMeta.segments.length !== 1 || zeroMeta.segments[0].startFrame !== 0 || zeroMeta.segments[0].endFrame !== 59) {
        throw new Error(`Expected single 0..59 clip for zero-scene master export, got ${JSON.stringify(zeroMeta.segments)}`);
      }

      // #09 regression: two scenes with no audio stems and cues ONLY in scene b (clip a is self-closing <asset-clip .../>)
      const onlyAct2CueProj = path.join(td, 'proj_only_act2_cue');
      fs.mkdirSync(path.join(onlyAct2CueProj, 'src', 'data'), { recursive: true });
      fs.writeFileSync(
        path.join(onlyAct2CueProj, 'src', 'data', 'timeline.ts'),
        [
          'export const FPS = 30;',
          'export const WIDTH = 160;',
          'export const HEIGHT = 90;',
          `export const ${durKey} = 2;`,
          "export const SCENES = [{ id: 'a', startSec: 0, endSec: 1 }, { id: 'b', startSec: 1, endSec: 2 }];",
          `export const ${cuesKey} = [{ startSec: 1.2, endSec: 1.8, text: 'only-act2' }];`,
        ].join('\n'),
        'utf8'
      );
      const onlyAct2OutDir = path.join(onlyAct2CueProj, 'out', 'nle_only_act2');
      if (runExportNle('MainComposition', onlyAct2CueProj, { 'out-dir': onlyAct2OutDir, master: avFull, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
        throw new Error('Expected export-nle with self-closing clip a and marker-bearing clip b to pass round-trip validation');
      }
      const onlyAct2Xml = fs.readFileSync(path.join(onlyAct2OutDir, 'timeline.fcpxml'), 'utf8');
      const act2SelfCloseCheck = onlyAct2Xml.match(/<asset-clip[^>]*name="a"[^>]*\/>/);
      const act2MarkerCheck = onlyAct2Xml.match(/<asset-clip[^>]*name="b"[^>]*>([\s\S]*?)<\/asset-clip>/);
      if (!act2SelfCloseCheck || !act2MarkerCheck || !act2MarkerCheck[1].includes('start="36/30s"') || !act2MarkerCheck[1].includes('value="only-act2"')) {
        throw new Error(`Unexpected FCPXML for self-closing clip a + marker in clip b:\n${onlyAct2Xml}`);
      }

      // 21. v3.28.1 recheck regressions: legacy untracked cache (#1), failed-first-render no fallback (#2),
      //     dimension mismatch (#3), fragmented MP4 decoded frame fallback (#4), custom render decodability guard (#5)
      // #1: Legacy v3.28.0 segments_state.json missing status/renderRunId must be rejected under --require-media
      const legacySegDir = path.join(td, 'legacy_seg_cache');
      fs.mkdirSync(legacySegDir, { recursive: true });
      const legacyAFile = path.join(legacySegDir, planTwo[0].fileName);
      const legacyBFile = path.join(legacySegDir, planTwo[1].fileName);
      fs.copyFileSync(segAFile, legacyAFile);
      fs.copyFileSync(segBFile, legacyBFile);
      const legacyState = {
        version: '3.28.0',
        manifest: { compId: mfTwo.compId, entry: mfTwo.entry, entryHash: mfTwo.entryHash, width: mfTwo.width, height: mfTwo.height, fps: mfTwo.fps, durationInFrames: mfTwo.durationInFrames, propsHash: mfTwo.propsHash, assetHash: mfTwo.assetHash },
        segments: {
          a: { fileName: planTwo[0].fileName, compId: mfTwo.compId, width: mfTwo.width, height: mfTwo.height, fps: mfTwo.fps, startFrame: 0, endFrame: 29, frameCount: 30, mutedSegments: true, signature: planTwo[0].signature, sha256: sha256File(legacyAFile), source: 'rendered' },
          b: { fileName: planTwo[1].fileName, compId: mfTwo.compId, width: mfTwo.width, height: mfTwo.height, fps: mfTwo.fps, startFrame: 30, endFrame: 59, frameCount: 30, mutedSegments: true, signature: planTwo[1].signature, sha256: sha256File(legacyBFile), source: 'rendered' },
        },
      };
      fs.writeFileSync(path.join(legacySegDir, 'segments_state.json'), JSON.stringify(legacyState, null, 2), 'utf8');
      if (runExportNle('MainComposition', v328Dir, { 'seg-dir': legacySegDir, 'out-dir': path.join(v328Dir, 'nle_legacy'), 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('Expected export-nle --require-media to reject legacy segments_state.json lacking status/renderRunId');
      }

      // #2: Incomplete segments_state.json with 0 segment MP4s must NOT silently fall back to stale out/output.mp4
      const staleMasterPath = path.join(v328Dir, 'out', 'output.mp4');
      fs.copyFileSync(avFull, staleMasterPath);
      const failedFirstSegDir = path.join(td, 'failed_first_seg');
      fs.mkdirSync(failedFirstSegDir, { recursive: true });
      const failedFirstState = {
        version: resolveRuntimePluginVersion(),
        status: 'in_progress',
        renderRunId: 'run-failed-first',
        manifest: { compId: mfTwo.compId, entry: mfTwo.entry, entryHash: mfTwo.entryHash, width: mfTwo.width, height: mfTwo.height, fps: mfTwo.fps, durationInFrames: mfTwo.durationInFrames, propsHash: mfTwo.propsHash, assetHash: mfTwo.assetHash },
        pendingSegments: ['a', 'b'],
        segments: {
          a: { fileName: planTwo[0].fileName, compId: mfTwo.compId, width: mfTwo.width, height: mfTwo.height, fps: mfTwo.fps, startFrame: 0, endFrame: 29, frameCount: 30, renderRunId: null, status: 'pending' },
          b: { fileName: planTwo[1].fileName, compId: mfTwo.compId, width: mfTwo.width, height: mfTwo.height, fps: mfTwo.fps, startFrame: 30, endFrame: 59, frameCount: 30, renderRunId: null, status: 'pending' },
        },
      };
      fs.writeFileSync(path.join(failedFirstSegDir, 'segments_state.json'), JSON.stringify(failedFirstState, null, 2), 'utf8');
      if (runExportNle('MainComposition', v328Dir, { 'seg-dir': failedFirstSegDir, 'out-dir': path.join(v328Dir, 'nle_failed_first'), 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('Expected export-nle --require-media with pending segments_state.json (0 seg files) to fail instead of delivering stale out/output.mp4');
      }
      fs.rmSync(staleMasterPath, { force: true });

      // #3: Dynamic dimensions mismatch (manifest 90x160 vs actual 160x90) must fail both runRenderMaster & export-nle
      const dimProj = path.join(td, 'proj_dim_mismatch');
      fs.mkdirSync(path.join(dimProj, 'src', 'data'), { recursive: true });
      fs.mkdirSync(path.join(dimProj, 'node_modules', '@remotion', 'cli'), { recursive: true });
      fs.writeFileSync(path.join(dimProj, 'node_modules', '@remotion', 'cli', 'package.json'), JSON.stringify({ name: '@remotion/cli', version: '4.0.500' }), 'utf8');
      fs.writeFileSync(
        path.join(dimProj, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'),
        `const fs = require('fs'); fs.copyFileSync(${JSON.stringify(avFull)}, process.argv[5]);\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(dimProj, 'src', 'data', 'timeline.ts'),
        [
          'export const FPS = 30;',
          'export const WIDTH = 90;',
          'export const HEIGHT = 160;',
          `export const ${durKey} = 2;`,
          "export const SCENES = [{ id: 'a', startSec: 0, endSec: 1 }, { id: 'b', startSec: 1, endSec: 2 }];",
        ].join('\n'),
        'utf8'
      );
      const dimOut = path.join(dimProj, 'out', 'output.mp4');
      fs.mkdirSync(path.dirname(dimOut), { recursive: true });
      fs.writeFileSync(dimOut, 'PRESERVE_ORIGINAL', 'utf8');
      if ((await runRenderMaster('MainComposition', dimProj, { entry: 'src/index.tsx', out: dimOut, 'ffprobe-bin': testFfprobe })) === 0) {
        throw new Error('Expected runRenderMaster to reject 160x90 output against 90x160 manifest');
      }
      if (fs.readFileSync(dimOut, 'utf8') !== 'PRESERVE_ORIGINAL') {
        throw new Error('Expected failed runRenderMaster dimension check to preserve existing output');
      }
      if (runExportNle('MainComposition', dimProj, { 'out-dir': path.join(dimProj, 'nle_master'), master: avFull, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('Expected export-nle --require-media to reject 160x90 master against 90x160 manifest');
      }
      const dimMf = resolveRenderManifest(dimProj, 'MainComposition', {});
      const dimSegDir = path.join(dimProj, 'out', '.segments_MainComposition');
      fs.mkdirSync(dimSegDir, { recursive: true });
      const dimPlan = buildSegmentPlan(dimMf, {});
      fs.copyFileSync(segAFile, path.join(dimSegDir, dimPlan[0].fileName));
      fs.copyFileSync(segBFile, path.join(dimSegDir, dimPlan[1].fileName));
      fs.writeFileSync(
        path.join(dimSegDir, 'segments_state.json'),
        JSON.stringify({
          version: resolveRuntimePluginVersion(),
          status: 'completed',
          renderRunId: 'run-dim',
          manifest: { compId: dimMf.compId, entry: dimMf.entry, entryHash: dimMf.entryHash, width: dimMf.width, height: dimMf.height, fps: dimMf.fps, durationInFrames: dimMf.durationInFrames, propsHash: dimMf.propsHash, assetHash: dimMf.assetHash },
          pendingSegments: [],
          segments: {
            a: { fileName: dimPlan[0].fileName, compId: dimMf.compId, width: dimMf.width, height: dimMf.height, fps: dimMf.fps, startFrame: 0, endFrame: 29, frameCount: 30, signature: dimPlan[0].signature, sha256: sha256File(path.join(dimSegDir, dimPlan[0].fileName)), renderRunId: 'run-dim', status: 'ready' },
            b: { fileName: dimPlan[1].fileName, compId: dimMf.compId, width: dimMf.width, height: dimMf.height, fps: dimMf.fps, startFrame: 30, endFrame: 59, frameCount: 30, signature: dimPlan[1].signature, sha256: sha256File(path.join(dimSegDir, dimPlan[1].fileName)), renderRunId: 'run-dim', status: 'ready' },
          },
        }, null, 2),
        'utf8'
      );
      if (runExportNle('MainComposition', dimProj, { 'out-dir': path.join(dimProj, 'nle_segs'), 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('Expected export-nle --require-media to reject 160x90 segment files against 90x160 manifest');
      }

      // #4: Fragmented MP4 (no nb_frames + >2.016s padded AAC duration, exact 60 decoded frames) must pass Gate 4
      const fragMp4 = path.join(v328Dir, 'frag_60f.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=2',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2.12',
        '-af', 'volume=-14dB',
        '-frames:v', '60', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k',
        '-movflags', '+frag_keyframe+empty_moov',
        fragMp4,
      ], { stdio: 'ignore' });
      const fragProbe = probeSegmentMedia(testFfprobe, fragMp4, true);
      if (fragProbe.decodedFrames !== 60) {
        throw new Error(`Expected fragmented MP4 fixture to have 60 decoded frames, got ${fragProbe.decodedFrames}`);
      }
      if (runGate4(fragMp4, v328Dir, { 'from-manifest': 'MainComposition', 'min-bitrate-mbps': '0.001', 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 0) {
        throw new Error('Expected Gate 4 to pass valid 60-frame fragmented MP4 using decodedFrames');
      }

      // #5: Custom project without src/data/timeline.ts must reject undecodable output and preserve existing MP4
      const customProj = path.join(td, 'proj_custom_no_manifest');
      fs.mkdirSync(path.join(customProj, 'node_modules', '@remotion', 'cli'), { recursive: true });
      fs.writeFileSync(path.join(customProj, 'node_modules', '@remotion', 'cli', 'package.json'), JSON.stringify({ name: '@remotion/cli', version: '4.0.500' }), 'utf8');
      fs.writeFileSync(
        path.join(customProj, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'),
        "require('fs').writeFileSync(process.argv[5], 'invalid video');\n",
        'utf8'
      );
      const customOut = path.join(customProj, 'out', 'existing.mp4');
      fs.mkdirSync(path.dirname(customOut), { recursive: true });
      fs.copyFileSync(avFull, customOut);
      const origCustomSha = sha256File(customOut);
      if ((await runRenderMaster('MainComposition', customProj, { entry: 'src/index.tsx', out: customOut, 'ffprobe-bin': testFfprobe })) === 0) {
        throw new Error('Expected runRenderMaster without manifest to reject plain-text garbage output when ffprobe is available');
      }
      if (sha256File(customOut) !== origCustomSha) {
        throw new Error('Expected rejected custom render to preserve valid existing output file');
      }

      // 22. v3.28.1 five audit regressions:
      //     #4 block overwrite when !manifest & !ffprobe, #1 block stale/failed master fallback,
      //     #2 multi-comp prefers CompId.mp4 and rejects wrong-comp output.mp4,
      //     #3 null / non-object segments_state.json bypass, #5 display rotation swapped width/height

      // #4: Custom project without src/data/timeline.ts AND without ffprobe must refuse overwrite and keep existing MP4 intact
      if ((await runRenderMaster('MainComposition', customProj, { entry: 'src/index.tsx', out: customOut, 'ffprobe-bin': 'none' })) === 0) {
        throw new Error('Expected runRenderMaster without manifest AND without ffprobe to refuse overwriting existing MP4');
      }
      if (sha256File(customOut) !== origCustomSha) {
        throw new Error('Expected custom render without ffprobe to preserve valid existing output bytes');
      }

      // #1 & #2: Master provenance tracking (failed/stale render rejection + multi-composition isolation)
      const provProj = path.join(td, 'proj_master_provenance');
      fs.mkdirSync(path.join(provProj, 'src', 'data'), { recursive: true });
      fs.mkdirSync(path.join(provProj, 'node_modules', '@remotion', 'cli'), { recursive: true });
      fs.writeFileSync(path.join(provProj, 'node_modules', '@remotion', 'cli', 'package.json'), JSON.stringify({ name: '@remotion/cli', version: '4.0.547' }), 'utf8');
      const provBlueMaster = path.join(provProj, 'blue_src.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=2',
        '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=48000:duration=2',
        '-af', 'volume=-14dB',
        '-frames:v', '60', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
        provBlueMaster,
      ], { stdio: 'ignore' });
      fs.writeFileSync(
        path.join(provProj, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'),
        "const fs = require('fs'); if (process.env.PROV_FAIL === '1') process.exit(1); fs.copyFileSync(process.env.PROV_SRC, process.argv[5]);\n",
        'utf8'
      );
      fs.writeFileSync(
        path.join(provProj, 'src', 'data', 'timeline.ts'),
        [
          'export const FPS = 30;',
          'export const WIDTH = 160;',
          'export const HEIGHT = 90;',
          `export const ${durKey} = 2;`,
          "export const SCENES = [{ id: 'a', startSec: 0, endSec: 1 }, { id: 'b', startSec: 1, endSec: 2 }];",
        ].join('\n'),
        'utf8'
      );
      fs.writeFileSync(
        path.join(provProj, 'src', 'Root.tsx'),
        [
          "import React from 'react';",
          "import { Composition } from 'remotion';",
          'export const Root = () => (',
          '  <>',
          '    <Composition id="MainComposition" width={160} height={90} fps={30} durationInFrames={60} component={() => null} />',
          '    <Composition id="Alternate" width={160} height={90} fps={30} durationInFrames={60} component={() => null} />',
          '  </>',
          ');',
        ].join('\n'),
        'utf8'
      );
      fs.writeFileSync(path.join(provProj, 'src', 'index.tsx'), "export const VER = 'v1';\n", 'utf8');
      const assertReleaseFrameColor = (file, sec, expected, label) => {
        const rgb = Array.from(execFileSync(testFfmpeg, [
          '-v', 'error', '-i', file, '-ss', String(sec), '-map', '0:v:0',
          '-frames:v', '1', '-vf', 'scale=1:1', '-pix_fmt', 'rgb24',
          '-threads', '1', '-f', 'rawvideo', 'pipe:1',
        ], { timeout: 30_000, maxBuffer: 1024 * 1024 }));
        const wanted = expected === 'red' ? 0 : 2;
        if (rgb.length !== 3 || rgb[wanted] < 175 || rgb.some((v, i) => i !== wanted && v > 80)) {
          throw new Error(label + ': expected ' + expected + ' frame at ' + sec + 's, received RGB ' + rgb.join(','));
        }
      };
      const assertNoExportTimeline = (dir, label) => {
        for (const file of ['timeline.fcpxml', 'timeline.edl']) {
          if (fs.existsSync(path.join(dir, file))) {
            throw new Error(label + ': strict export left behind ' + file);
          }
        }
      };
      try {
        // Render MainComposition (red) to default out/output.mp4
        process.env.PROV_SRC = avFull;
        delete process.env.PROV_FAIL;
        if ((await runRenderMaster('MainComposition', provProj, { entry: 'src/index.tsx', 'ffprobe-bin': testFfprobe })) !== 0) {
          throw new Error('Expected initial MainComposition render to succeed');
        }
        if (runExportNle('MainComposition', provProj, { 'out-dir': path.join(provProj, 'out', 'nle_main_v1'), 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
          throw new Error('Expected export-nle for freshly rendered MainComposition to pass');
        }
        const defaultRedMaster = path.join(provProj, 'out', 'output.mp4');
        const defaultRedSha = sha256File(defaultRedMaster);
        assertReleaseFrameColor(defaultRedMaster, 0.5, 'red', 'Default master control');
        // #2a: Export Alternate when only MainComposition (out/output.mp4) was rendered -> MUST FAIL
        if (runExportNle('Alternate', provProj, { 'out-dir': path.join(provProj, 'out', 'nle_alt_wrong'), 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error('Expected export-nle Alternate --require-media to reject MainComposition out/output.mp4');
        }
        assertNoExportTimeline(path.join(provProj, 'out', 'nle_alt_wrong'), 'Wrong composition');
        // #2b: Render Alternate (blue) to out/Alternate.mp4 -> MUST pick Alternate.mp4 over out/output.mp4
        process.env.PROV_SRC = provBlueMaster;
        const altOutPath = path.join(provProj, 'out', 'Alternate.mp4');
        if ((await runRenderMaster('Alternate', provProj, { entry: 'src/index.tsx', out: altOutPath, 'ffprobe-bin': testFfprobe })) !== 0) {
          throw new Error('Expected Alternate render to out/Alternate.mp4 to succeed');
        }
        const altNleDir = path.join(provProj, 'out', 'nle_alt_blue');
        if (runExportNle('Alternate', provProj, { 'out-dir': altNleDir, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
          throw new Error('Expected export-nle Alternate --require-media to succeed with out/Alternate.mp4');
        }
        const altFcpxml = fs.readFileSync(path.join(altNleDir, 'timeline.fcpxml'), 'utf8');
        if (!altFcpxml.includes('Alternate.mp4') || altFcpxml.includes('output.mp4')) {
          throw new Error(`Expected Alternate NLE export to reference Alternate.mp4 rather than output.mp4:\n${altFcpxml}`);
        }
        const altRelay = JSON.parse(fs.readFileSync(path.join(altNleDir, 'nle_relay_manifest.json'), 'utf8'));
        if (!Array.isArray(altRelay.segments) || altRelay.segments.length !== 2) {
          throw new Error('Alternate export must reference two test scenes');
        }
        for (const segment of altRelay.segments) {
          const file = path.resolve(altNleDir, segment.filePath);
          if (file !== altOutPath) throw new Error('Alternate scene references the wrong source video');
          assertReleaseFrameColor(file, (segment.startFrame + 15) / 30, 'blue', 'Alternate exported source');
        }
        console.log('RELEASE_MEDIA_MULTI_COMP_OK=1');
        // #1: Mutate source -> stale before re-render -> subsequent failed render preserves file on disk but MUST block export-nle --require-media
        fs.writeFileSync(path.join(provProj, 'src', 'index.tsx'), "export const VER = 'v2_broken';\n", 'utf8');
        if (runExportNle('MainComposition', provProj, { 'out-dir': path.join(provProj, 'out', 'nle_stale'), 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error('Expected export-nle --require-media to reject stale out/output.mp4 after project source edit');
        }
        process.env.PROV_FAIL = '1';
        let renderThrew = false;
        try {
          await runRenderMaster('MainComposition', provProj, { entry: 'src/index.tsx', 'ffprobe-bin': testFfprobe });
        } catch {
          renderThrew = true;
        }
        if (!renderThrew) {
          throw new Error('Expected failed re-render subprocess to reject');
        }
        if (runExportNle('MainComposition', provProj, { 'out-dir': path.join(provProj, 'out', 'nle_after_fail'), 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error('Expected export-nle --require-media to block delivering prior out/output.mp4 after failed render');
        }
        assertNoExportTimeline(path.join(provProj, 'out', 'nle_stale'), 'Changed project');
        assertNoExportTimeline(path.join(provProj, 'out', 'nle_after_fail'), 'Failed render');
        if (sha256File(defaultRedMaster) !== defaultRedSha) {
          throw new Error('Failed render unexpectedly changed the preserved prior master');
        }
        assertReleaseFrameColor(defaultRedMaster, 0.5, 'red', 'Preserved prior master');
        // Even if source is reverted back to match stale hash, failed status still blocks until a clean render completes
        fs.writeFileSync(path.join(provProj, 'src', 'index.tsx'), "export const VER = 'v1';\n", 'utf8');
        if (runExportNle('MainComposition', provProj, { 'out-dir': path.join(provProj, 'out', 'nle_still_failed'), 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error('Expected failed master render status to block export-nle --require-media even if files match prior code');
        }
        assertNoExportTimeline(path.join(provProj, 'out', 'nle_still_failed'), 'Reverted project with failed render status');
        console.log('RELEASE_MEDIA_STALE_MASTER_OK=1');
      } finally {
        delete process.env.PROV_SRC;
        delete process.env.PROV_FAIL;
      }

      // #3: Null / non-object / missing-manifest segments_state.json must never bypass segment checks under --require-media
      const nullSegProj = path.join(td, 'proj_null_seg_clean');
      fs.mkdirSync(path.join(nullSegProj, 'src', 'data'), { recursive: true });
      fs.writeFileSync(path.join(nullSegProj, 'src', 'data', 'timeline.ts'), tlTwoAct, 'utf8');
      const nullSegDir = resolveDefaultSegDir(nullSegProj, 'MainComposition', {});
      fs.mkdirSync(nullSegDir, { recursive: true });
      fs.copyFileSync(segAFile, path.join(nullSegDir, planTwo[0].fileName));
      fs.copyFileSync(segBFile, path.join(nullSegDir, planTwo[1].fileName));
      const nullPayloads = [
        'null',
        '[]',
        'false',
        '123',
        '"ok"',
        JSON.stringify({ version: resolveRuntimePluginVersion(), status: 'completed', renderRunId: 'run-null-mf', manifest: null, segments: completedSegState.segments }),
        JSON.stringify({ version: resolveRuntimePluginVersion(), status: 'completed', renderRunId: 'run-null-rec', manifest: completedSegState.manifest, segments: { a: null, b: completedSegState.segments.b } }),
      ];
      for (let i = 0; i < nullPayloads.length; i++) {
        fs.writeFileSync(path.join(nullSegDir, 'segments_state.json'), nullPayloads[i], 'utf8');
        if (runExportNle('MainComposition', nullSegProj, { 'out-dir': path.join(nullSegProj, `nle_null_${i}`), 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error(`Expected export-nle --require-media to reject invalid segments_state.json payload #${i}: ${nullPayloads[i]}`);
        }
      }

      // #5: Rotated video (coded 160x90 + display_rotation +/-90/270 -> display 90x160; 180 -> display 160x90)
      const makeRotated = (deg, name) => {
        const outFile = path.join(v328Dir, name);
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error', '-display_rotation', String(deg), '-i', avFull, '-c', 'copy', outFile,
        ], { stdio: 'ignore' });
        return outFile;
      };
      const rot90 = makeRotated(90, 'rot90_portrait.mp4');
      const rotNeg90 = makeRotated(-90, 'rot_neg90_portrait.mp4');
      const rot270 = makeRotated(270, 'rot270_portrait.mp4');
      const rot180 = makeRotated(180, 'rot180_landscape.mp4');
      for (const rf of [rot90, rotNeg90, rot270]) {
        const np = probeNleMediaFile(testFfprobe, rf, 'video');
        const sp = probeSegmentMedia(testFfprobe, rf, true).video;
        if (!np.ok || np.width !== 90 || np.height !== 160 || np.codedWidth !== 160 || np.codedHeight !== 90 ||
            !sp || sp.width !== 90 || sp.height !== 160) {
          throw new Error(`Expected rotated portrait ${path.basename(rf)} to probe as display 90x160 (coded 160x90): nle=${JSON.stringify(np)}, seg=${JSON.stringify(sp)}`);
        }
      }
      const n180 = probeNleMediaFile(testFfprobe, rot180, 'video');
      if (!n180.ok || n180.width !== 160 || n180.height !== 90) {
        throw new Error(`Expected 180-deg rotated video to probe as display 160x90, got ${JSON.stringify(n180)}`);
      }
      // Landscape 160x90 project must REJECT 90x160-display rotated video, while Portrait 90x160 project (dimProj) MUST PASS
      if (runExportNle('MainComposition', v328Dir, { 'out-dir': path.join(v328Dir, 'nle_rot90_landscape_fail'), master: rot90, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
        throw new Error('Expected 160x90 landscape project to reject coded 160x90 / display 90x160 rotated video');
      }
      if (runExportNle('MainComposition', dimProj, { 'out-dir': path.join(dimProj, 'nle_rot90_portrait_ok'), master: rot90, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
        throw new Error('Expected 90x160 portrait project to accept coded 160x90 / display 90x160 rotated video');
      }
      if (runGate4(rot90, v328Dir, { 'expected-width': '90', 'expected-height': '160', 'expected-fps': '30', 'expected-frames': '60', 'min-bitrate-mbps': '0.001', 'ffmpeg-bin': testFfmpeg }) !== 0) {
        throw new Error('Expected Gate 4 to pass rotated video with expected display dimensions 90x160');
      }
      if (runGate4(rot90, v328Dir, { 'expected-width': '160', 'expected-height': '90', 'expected-fps': '30', 'expected-frames': '60', 'min-bitrate-mbps': '0.001', 'ffmpeg-bin': testFfmpeg }) === 0) {
        throw new Error('Expected Gate 4 to reject rotated 90x160-display video when 160x90 is expected');
      }
      const rotSegProbe = probeSegmentMedia(testFfprobe, rot90, true);
      const rawSegProbe = probeSegmentMedia(testFfprobe, avFull, true);
      if (canStreamCopySegments([rotSegProbe, rawSegProbe], ['rendered', 'rendered'], 30) ||
          canStreamCopySegments([rotSegProbe, rotSegProbe], ['rendered', 'rendered'], 30)) {
        throw new Error('canStreamCopySegments must disable stream copy for rotated segments');
      }

      // 23. Block surgical (--only-scenes) reuse of legacy/untracked, interrupted, or cross-run segments (#mixed-batch guard)
      {
        const guardSeg = { id: 'b', startFrame: 30, endFrame: 59, frameCount: 30, signature: 'sig-b-cur', forceRebuild: false };
        const guardFile = path.join(td, 'guard_seg_b.mp4');
        fs.writeFileSync(guardFile, 'guard-seg-b-bytes', 'utf8');
        const guardSha = sha256File(guardFile);
        const guardMf = { compId: 'MainComposition', width: 160, height: 90, fps: 30 };
        const validRec = {
          fileName: 'seg_02_b.mp4',
          compId: 'MainComposition',
          width: 160,
          height: 90,
          fps: 30,
          startFrame: 30,
          endFrame: 59,
          frameCount: 30,
          mutedSegments: true,
          signature: 'sig-b-old',
          sha256: guardSha,
          source: 'rendered',
          status: 'ready',
          renderRunId: 'run-cur',
        };
        const badSurgicalCases = [
          { label: 'legacy-no-status-or-run', st: { version: '3.28.0', manifest: guardMf }, rec: { ...validRec, status: undefined, renderRunId: undefined } },
          { label: 'in_progress-state', st: { status: 'in_progress', renderRunId: 'run-cur', manifest: guardMf }, rec: validRec },
          { label: 'pending-list-nonempty', st: { status: 'completed', renderRunId: 'run-cur', pendingSegments: ['b'], manifest: guardMf }, rec: validRec },
          { label: 'cross-run-segment', st: { status: 'completed', renderRunId: 'run-cur', pendingSegments: [], manifest: guardMf }, rec: { ...validRec, renderRunId: 'run-old' } },
          { label: 'segment-not-ready', st: { status: 'completed', renderRunId: 'run-cur', pendingSegments: [], manifest: guardMf }, rec: { ...validRec, status: 'failed' } },
        ];
        for (const c of badSurgicalCases) {
          const dec = evaluateSegmentReuseDecision({
            seg: guardSeg,
            segFile: guardFile,
            previous: c.rec,
            prevState: c.st,
            prevManifest: guardMf,
            manifest: guardMf,
            mutedSegments: true,
            surgicalMode: true,
            hasPatchFrom: false,
          });
          if (dec !== 'RENDER') {
            throw new Error(`Expected surgical reuse guard (${c.label}) to return RENDER, got ${dec}`);
          }
        }
        // Legitimate same-run in_progress exact signature match still resumes under full mode; completed prior batch allows surgical REUSED_PATCH
        const exactResumeDec = evaluateSegmentReuseDecision({
          seg: { ...guardSeg, signature: 'sig-b-same' },
          segFile: guardFile,
          previous: { ...validRec, signature: 'sig-b-same' },
          prevState: { status: 'in_progress', renderRunId: 'run-cur', manifest: guardMf },
          prevManifest: guardMf,
          manifest: guardMf,
          mutedSegments: true,
          surgicalMode: false,
          hasPatchFrom: false,
        });
        const validSurgicalDec = evaluateSegmentReuseDecision({
          seg: guardSeg,
          segFile: guardFile,
          previous: validRec,
          prevState: { status: 'completed', renderRunId: 'run-cur', pendingSegments: [], manifest: guardMf },
          prevManifest: guardMf,
          manifest: guardMf,
          mutedSegments: true,
          surgicalMode: true,
          hasPatchFrom: false,
        });
        if (exactResumeDec !== 'REUSED' || validSurgicalDec !== 'REUSED_PATCH') {
          throw new Error(`Unexpected valid resume decisions: exactResume=${exactResumeDec}, validSurgical=${validSurgicalDec}`);
        }

        // E2E runRenderSegments --only-scenes a on legacy v3.28.0 & cross-run interrupted mixed caches (a=blue, b=red -> b MUST re-render blue)
        const mixProj = path.join(td, 'proj_surgical_mix_guard');
        fs.mkdirSync(path.join(mixProj, 'src', 'data'), { recursive: true });
        fs.mkdirSync(path.join(mixProj, 'node_modules', '@remotion', 'cli'), { recursive: true });
        fs.writeFileSync(path.join(mixProj, 'node_modules', '@remotion', 'cli', 'package.json'), JSON.stringify({ name: '@remotion/cli', version: '4.0.547' }), 'utf8');
        fs.writeFileSync(
          path.join(mixProj, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'),
          "const fs = require('fs'); fs.copyFileSync(process.env.MIX_SEG_SRC, process.argv[5]);\n",
          'utf8'
        );
        fs.writeFileSync(
          path.join(mixProj, 'src', 'data', 'timeline.ts'),
          [
            'export const FPS = 30;',
            'export const WIDTH = 160;',
            'export const HEIGHT = 90;',
            `export const ${durKey} = 2;`,
            "export const SCENES = [{ id: 'a', startSec: 0, endSec: 1 }, { id: 'b', startSec: 1, endSec: 2 }];",
          ].join('\n'),
          'utf8'
        );
        fs.writeFileSync(path.join(mixProj, 'src', 'index.tsx'), "export const COLOR = 'blue';\n", 'utf8');

        const segRed30 = path.join(mixProj, 'src_red_30f.mp4');
        const segBlue30 = path.join(mixProj, 'src_blue_30f.mp4');
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=1',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
          '-af', 'volume=-14dB', '-frames:v', '30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
          segRed30,
        ], { stdio: 'ignore' });
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=1',
          '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=48000:duration=1',
          '-af', 'volume=-14dB', '-frames:v', '30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
          segBlue30,
        ], { stdio: 'ignore' });
        const redSegSha = sha256File(segRed30);
        const blueSegSha = sha256File(segBlue30);

        const mixMf = resolveRenderManifest(mixProj, 'MainComposition', {});
        const mixSegDir = resolveDefaultSegDir(mixProj, 'MainComposition', {});
        fs.mkdirSync(mixSegDir, { recursive: true });
        const mixPlan = buildSegmentPlan(mixMf, {}, {});
        const mixSegA = path.join(mixSegDir, mixPlan[0].fileName);
        const mixSegB = path.join(mixSegDir, mixPlan[1].fileName);

        // Scenario A: Legacy v3.28.0 state missing status & renderRunId (seg a is blue, seg b is old red)
        fs.copyFileSync(segBlue30, mixSegA);
        fs.copyFileSync(segRed30, mixSegB);
        fs.writeFileSync(
          path.join(mixSegDir, 'segments_state.json'),
          JSON.stringify({
            version: '3.28.0',
            manifest: { compId: mixMf.compId, width: mixMf.width, height: mixMf.height, fps: mixMf.fps, durationInFrames: mixMf.durationInFrames, propsHash: mixMf.propsHash, assetHash: mixMf.assetHash },
            segments: {
              a: { fileName: mixPlan[0].fileName, compId: mixMf.compId, width: mixMf.width, height: mixMf.height, fps: mixMf.fps, startFrame: 0, endFrame: 29, frameCount: 30, mutedSegments: false, signature: mixPlan[0].signature, sha256: blueSegSha, source: 'rendered' },
              b: { fileName: mixPlan[1].fileName, compId: mixMf.compId, width: mixMf.width, height: mixMf.height, fps: mixMf.fps, startFrame: 30, endFrame: 59, frameCount: 30, mutedSegments: false, signature: 'old-red-sig', sha256: redSegSha, source: 'rendered' },
            },
          }, null, 2),
          'utf8'
        );
        const mixDryLegacy = spawnSync(
          process.execPath,
          [process.argv[1], 'render-segments', 'MainComposition', '--project', mixProj, '--entry', 'src/index.tsx', '--only-scenes', 'a', '--no-prebundle', '--dry-run'],
          { encoding: 'utf8' }
        );
        if (mixDryLegacy.status !== 0 || !mixDryLegacy.stdout.includes('renderCount=2, reusedCount=0')) {
          throw new Error(`Expected legacy untracked cache under --only-scenes a to invalidate both segments:\n${mixDryLegacy.stdout}`);
        }
        try {
          process.env.MIX_SEG_SRC = segBlue30;
          const outLegacy = path.join(mixProj, 'out', 'legacy_repaired.mp4');
          if ((await runRenderSegments('MainComposition', mixProj, { entry: 'src/index.tsx', 'only-scenes': 'a', workers: '1', concurrency: '1', 'stagger-ms': '0', 'no-prebundle': true, out: outLegacy })) !== 0) {
            throw new Error('Expected runRenderSegments --only-scenes a on legacy cache to re-render both segments cleanly');
          }
          if (sha256File(mixSegA) !== blueSegSha || sha256File(mixSegB) !== blueSegSha) {
            throw new Error(`Expected stale red seg b to be overwritten with freshly rendered blue segment (a=${sha256File(mixSegA)}, b=${sha256File(mixSegB)}, blue=${blueSegSha}, red=${redSegSha})`);
          }
          if (runExportNle('MainComposition', mixProj, { 'out-dir': path.join(mixProj, 'out', 'nle_legacy_fixed'), 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
            throw new Error('Expected export-nle --require-media to pass after surgical repair re-rendered all unverified segments');
          }

          const legacyDelivery = JSON.parse(fs.readFileSync(path.join(mixProj, 'out', 'nle_legacy_fixed', 'nle_relay_manifest.json'), 'utf8'));
          const legacyDeliveryB = legacyDelivery.segments.find((s) => s.id === 'b')?.provenance;
          if (legacyDelivery.provenanceSummary?.counts?.rendered !== 2 ||
              legacyDelivery.provenanceSummary?.rerenderedUntrustedPriorBatch !== 1 ||
              legacyDeliveryB?.kind !== 'rendered' || legacyDeliveryB.reason !== 'untrusted_prior_batch') {
            throw new Error('Legacy repair report must identify freshly rendered B and its untrusted prior batch');
          }
          assertReleaseFrameColor(outLegacy, 0.5, 'blue', 'Legacy repair first half');
          assertReleaseFrameColor(outLegacy, 1.5, 'blue', 'Legacy repair second half');

          // Scenario B: Cross-run interrupted state (status=in_progress, a=run-cur blue, b=run-old red) -> MUST re-render b blue
          fs.copyFileSync(segBlue30, mixSegA);
          fs.copyFileSync(segRed30, mixSegB);
          fs.writeFileSync(
            path.join(mixSegDir, 'segments_state.json'),
            JSON.stringify({
              version: resolveRuntimePluginVersion(),
              status: 'in_progress',
              renderRunId: 'run-cur',
              pendingSegments: [],
              manifest: { compId: mixMf.compId, entry: mixMf.entry, entryHash: mixMf.entryHash, width: mixMf.width, height: mixMf.height, fps: mixMf.fps, durationInFrames: mixMf.durationInFrames, propsHash: mixMf.propsHash, assetHash: mixMf.assetHash },
              segments: {
                a: { fileName: mixPlan[0].fileName, compId: mixMf.compId, width: mixMf.width, height: mixMf.height, fps: mixMf.fps, startFrame: 0, endFrame: 29, frameCount: 30, mutedSegments: false, signature: mixPlan[0].signature, sha256: blueSegSha, source: 'rendered', status: 'ready', renderRunId: 'run-cur' },
                b: { fileName: mixPlan[1].fileName, compId: mixMf.compId, width: mixMf.width, height: mixMf.height, fps: mixMf.fps, startFrame: 30, endFrame: 59, frameCount: 30, mutedSegments: false, signature: 'old-sig', sha256: redSegSha, source: 'rendered', status: 'ready', renderRunId: 'run-old' },
              },
            }, null, 2),
            'utf8'
          );
          const outCrossRun = path.join(mixProj, 'out', 'cross_run_repaired.mp4');
          if ((await runRenderSegments('MainComposition', mixProj, { entry: 'src/index.tsx', 'only-scenes': 'a', workers: '1', concurrency: '1', 'stagger-ms': '0', 'no-prebundle': true, out: outCrossRun })) !== 0) {
            throw new Error('Expected runRenderSegments --only-scenes a on cross-run interrupted cache to succeed by re-rendering unverified segment b');
          }
          if (sha256File(mixSegB) !== blueSegSha) {
            throw new Error('Expected cross-run stale red seg b to be replaced by fresh blue render');
          }

          assertReleaseFrameColor(outCrossRun, 0.5, 'blue', 'Interrupted repair first half');
          assertReleaseFrameColor(outCrossRun, 1.5, 'blue', 'Interrupted repair second half');

          // Scenario C: Completed verified cache + source edit + --only-scenes a MUST genuinely reuse verified segment b (rendered=1, reused=1)
          fs.writeFileSync(path.join(mixProj, 'src', 'index.tsx'), "export const COLOR = 'red-act-a';\n", 'utf8');
          process.env.MIX_SEG_SRC = segRed30;
          const outPartial = path.join(mixProj, 'out', 'partial_ok.mp4');
          if ((await runRenderSegments('MainComposition', mixProj, { entry: 'src/index.tsx', 'only-scenes': 'a', workers: '1', concurrency: '1', 'stagger-ms': '0', 'no-prebundle': true, out: outPartial })) !== 0) {
            throw new Error('Expected runRenderSegments --only-scenes a on completed batch to succeed');
          }
          if (sha256File(mixSegA) !== redSegSha || sha256File(mixSegB) !== blueSegSha) {
            throw new Error('Expected completed prior batch --only-scenes a to re-render only a and genuinely reuse b');
          }
          const partialNleDir = path.join(mixProj, 'out', 'nle_partial_provenance');
          if (runExportNle('MainComposition', mixProj, { entry: 'src/index.tsx', 'out-dir': partialNleDir, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
            throw new Error('Expected strict NLE export from verified partial rebuild to pass');
          }
          const partialDelivery = JSON.parse(fs.readFileSync(path.join(partialNleDir, 'nle_relay_manifest.json'), 'utf8'));
          const partialDeliveryB = partialDelivery.segments.find((s) => s.id === 'b')?.provenance;
          if (partialDelivery.provenanceSummary?.counts?.rendered !== 1 ||
              partialDelivery.provenanceSummary?.counts?.verified_cache !== 1 ||
              partialDeliveryB?.kind !== 'verified_cache' || partialDeliveryB.reason !== 'verified_partial_cache') {
            throw new Error('Verified partial report must identify freshly rendered A and verified cached B');
          }
          assertReleaseFrameColor(outPartial, 0.5, 'red', 'Verified partial rebuild first half');
          assertReleaseFrameColor(outPartial, 1.5, 'blue', 'Verified partial reuse second half');
          console.log('RELEASE_MEDIA_LEGACY_MIX_OK=1');
        } finally {
          delete process.env.MIX_SEG_SRC;
        }

        // #4: export-nle must NOT sweep public/audio/*.wav (voice samples / SFX) as full-length audio stems
        const sampleProj = path.join(td, 'proj_public_audio_isolated');
        fs.mkdirSync(path.join(sampleProj, 'src', 'data'), { recursive: true });
        fs.mkdirSync(path.join(sampleProj, 'public', 'audio'), { recursive: true });
        fs.writeFileSync(
          path.join(sampleProj, 'src', 'data', 'timeline.ts'),
          [
            'export const FPS = 30;',
            'export const WIDTH = 160;',
            'export const HEIGHT = 90;',
            `export const ${durKey} = 2;`,
            "export const SCENES = [{ id: 'a', startSec: 0, endSec: 2 }];",
          ].join('\n'),
          'utf8'
        );
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=320:sample_rate=24000:duration=1',
          '-c:a', 'pcm_s16le', path.join(sampleProj, 'public', 'audio', 'short_sample.wav'),
        ], { stdio: 'ignore' });
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=320:sample_rate=24000:duration=2',
          '-c:a', 'pcm_s16le', path.join(sampleProj, 'public', 'audio', 'same_len_sample.wav'),
        ], { stdio: 'ignore' });
        const sampleNleDir = path.join(sampleProj, 'out', 'nle_no_sweep');
        if (runExportNle('MainComposition', sampleProj, { 'out-dir': sampleNleDir, master: avFull, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
          throw new Error('export-nle --require-media must ignore public/audio/*.wav when out/stems is absent');
        }
        const sampleMeta = JSON.parse(fs.readFileSync(path.join(sampleNleDir, 'nle_relay_manifest.json'), 'utf8'));
        const sampleFcpxml = fs.readFileSync(path.join(sampleNleDir, 'timeline.fcpxml'), 'utf8');
        if (sampleMeta.audioStems.length !== 0 || sampleFcpxml.includes('short_sample') || sampleFcpxml.includes('same_len_sample')) {
          throw new Error(`public/audio voice samples leaked into NLE stems: ${JSON.stringify(sampleMeta.audioStems)}`);
        }

        // #5: runRenderMaster rename error cleans temp file, preserves destination, and marks master state failed
        const rmErrProj = path.join(td, 'proj_master_rename_fail');
        fs.mkdirSync(path.join(rmErrProj, 'src', 'data'), { recursive: true });
        fs.mkdirSync(path.join(rmErrProj, 'node_modules', '@remotion', 'cli'), { recursive: true });
        const blockedMasterDest = path.join(rmErrProj, 'out', 'output.mp4');
        fs.mkdirSync(blockedMasterDest, { recursive: true });
        fs.writeFileSync(path.join(blockedMasterDest, 'keep.txt'), 'keep', 'utf8');
        fs.writeFileSync(path.join(rmErrProj, 'src', 'index.tsx'), 'export const V = 1;\n', 'utf8');
        fs.writeFileSync(
          path.join(rmErrProj, 'src', 'data', 'timeline.ts'),
          [
            'export const FPS = 30;',
            'export const WIDTH = 160;',
            'export const HEIGHT = 90;',
            `export const ${durKey} = 2;`,
            "export const SCENES = [{ id: 'a', startSec: 0, endSec: 2 }];",
          ].join('\n'),
          'utf8'
        );
        fs.writeFileSync(path.join(rmErrProj, 'node_modules', '@remotion', 'cli', 'package.json'), JSON.stringify({ name: '@remotion/cli', version: '4.0.547' }), 'utf8');
        fs.writeFileSync(
          path.join(rmErrProj, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'),
          `const fs = require('fs'); fs.copyFileSync(${JSON.stringify(avFull)}, process.argv[5]);\n`,
          'utf8'
        );
        let renameThrew = false;
        try {
          await runRenderMaster('MainComposition', rmErrProj, { entry: 'src/index.tsx', out: blockedMasterDest, 'ffprobe-bin': testFfprobe });
        } catch {
          renameThrew = true;
        }
        const rmOutEntries = fs.readdirSync(path.join(rmErrProj, 'out'));
        const rmErrState = readMasterRenderState(blockedMasterDest);
        if (!renameThrew || rmOutEntries.some((f) => f.includes('.tmp_')) || rmErrState.data?.outputs?.['output.mp4']?.status !== 'failed') {
          throw new Error(`runRenderMaster error recovery failed: threw=${renameThrew}, out=${JSON.stringify(rmOutEntries)}, status=${rmErrState.data?.outputs?.['output.mp4']?.status}`);
        }

        // #6: consistent --ffprobe-bin none handling across gate4 and export-nle
        if (runGate4(avFull, sampleProj, { 'ffprobe-bin': 'none' }) !== 1 ||
            runExportNle('MainComposition', sampleProj, { 'out-dir': path.join(sampleProj, 'out', 'nle_noprobe'), master: avFull, 'require-media': true, 'ffprobe-bin': 'none' }) !== 1) {
          throw new Error('Expected --ffprobe-bin none to cleanly fail gate4 and export-nle --require-media');
        }
      }

      // 24. Deep audit 16-item regressions (#01 deps hash, #02 multi-entry provenance, #04 stem mute & --keep-video-audio,
      //     #05 newer master recovery after failed segments, #06 '#' filename URI encoding, #07 short comp cue intersection, #10 unregistered compId guard)
      {
        // #01: External-to-src imported dataset/color.json must invalidate assetHash and segment cache
        const extDepProj = path.join(td, 'proj_ext_dep_hash');
        fs.mkdirSync(path.join(extDepProj, 'src', 'data'), { recursive: true });
        fs.mkdirSync(path.join(extDepProj, 'dataset'), { recursive: true });
        fs.writeFileSync(path.join(extDepProj, 'src', 'index.tsx'), "import c from '../dataset/color.json'; export const C = c.val;\n", 'utf8');
        fs.writeFileSync(path.join(extDepProj, 'dataset', 'color.json'), '{"val":"red"}\n', 'utf8');
        fs.writeFileSync(
          path.join(extDepProj, 'src', 'data', 'timeline.ts'),
          `export const FPS = 30;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const ${durKey} = 2;\nexport const SCENES = [{ id: 'a', startSec: 0, endSec: 2 }];\n`,
          'utf8'
        );
        const mfExtRed = resolveRenderManifest(extDepProj, 'MainComposition', {});
        const planExtRed = buildSegmentPlan(mfExtRed, {}, {});
        const extSegDir = resolveDefaultSegDir(extDepProj, 'MainComposition', {});
        fs.mkdirSync(extSegDir, { recursive: true });
        const extSegFile = path.join(extSegDir, planExtRed[0].fileName);
        fs.writeFileSync(extSegFile, 'red-bytes', 'utf8');
        const extState = {
          version: resolveRuntimePluginVersion(),
          status: 'completed',
          renderRunId: 'run-ext-1',
          pendingSegments: [],
          manifest: { compId: mfExtRed.compId, entry: mfExtRed.entry, entryHash: mfExtRed.entryHash, width: mfExtRed.width, height: mfExtRed.height, fps: mfExtRed.fps, durationInFrames: mfExtRed.durationInFrames, propsHash: mfExtRed.propsHash, assetHash: mfExtRed.assetHash },
          segments: {
            a: { fileName: planExtRed[0].fileName, compId: mfExtRed.compId, width: mfExtRed.width, height: mfExtRed.height, fps: mfExtRed.fps, startFrame: 0, endFrame: 59, frameCount: 60, signature: planExtRed[0].signature, sha256: sha256File(extSegFile), source: 'rendered', status: 'ready', renderRunId: 'run-ext-1' },
          },
        };
        fs.writeFileSync(path.join(extSegDir, 'segments_state.json'), JSON.stringify(extState), 'utf8');
        fs.writeFileSync(path.join(extDepProj, 'dataset', 'color.json'), '{"val":"blue"}\n', 'utf8');
        const mfExtBlue = resolveRenderManifest(extDepProj, 'MainComposition', {});
        if (mfExtRed.assetHash === mfExtBlue.assetHash) {
          throw new Error('Modifying ../dataset/color.json imported from src/index.tsx must invalidate assetHash');
        }
        const planExtBlue = buildSegmentPlan(mfExtBlue, {}, {});
        const extAct = evaluateSegmentReuseDecision({
          seg: planExtBlue[0],
          segFile: extSegFile,
          previous: extState.segments.a,
          prevState: extState,
          prevManifest: extState.manifest,
          manifest: mfExtBlue,
          mutedSegments: false,
          surgicalMode: false,
          hasPatchFrom: false,
        });
        if (extAct !== 'RENDER') {
          throw new Error(`Expected changed ../dataset/color.json to invalidate segment reuse, got ${extAct}`);
        }

        // #02: Dual entry projects with identical CompId and specs must isolate master provenance
        if (testFfmpeg && testFfprobe) {
          const dualEntryProj = path.join(td, 'proj_dual_entry');
          fs.mkdirSync(path.join(dualEntryProj, 'src', 'data'), { recursive: true });
          fs.mkdirSync(path.join(dualEntryProj, 'node_modules', '@remotion', 'cli'), { recursive: true });
          fs.writeFileSync(path.join(dualEntryProj, 'node_modules', '@remotion', 'cli', 'package.json'), JSON.stringify({ name: '@remotion/cli', version: '4.0.547' }), 'utf8');
          fs.writeFileSync(
            path.join(dualEntryProj, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'),
            "const fs = require('fs'); fs.copyFileSync(process.env.DUAL_MASTER_SRC, process.argv[5]);\n",
            'utf8'
          );
          fs.writeFileSync(
            path.join(dualEntryProj, 'src', 'data', 'timeline.ts'),
            `export const FPS = 30;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const ${durKey} = 2;\nexport const SCENES = [{ id: 'a', startSec: 0, endSec: 2 }];\n`,
            'utf8'
          );
          fs.writeFileSync(path.join(dualEntryProj, 'src', 'entryRed.tsx'), 'import { Composition } from "remotion"; export const R = () => <Composition id="MainComposition" width={160} height={90} fps={30} durationInFrames={60} />;', 'utf8');
          fs.writeFileSync(path.join(dualEntryProj, 'src', 'entryGreen.tsx'), 'import { Composition } from "remotion"; export const G = () => <Composition id="MainComposition" width={160} height={90} fps={30} durationInFrames={60} />;', 'utf8');
          const dualRedSrc = path.join(dualEntryProj, 'red_in.mp4');
          execFileSync(testFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=2', '-frames:v', '60', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', dualRedSrc], { stdio: 'ignore' });
          process.env.DUAL_MASTER_SRC = dualRedSrc;
          try {
            if ((await runRenderMaster('MainComposition', dualEntryProj, { entry: 'src/entryRed.tsx', 'ffprobe-bin': testFfprobe })) !== 0) {
              throw new Error('Expected dual-entry red master render to succeed');
            }
          } finally {
            delete process.env.DUAL_MASTER_SRC;
          }
          if (runExportNle('MainComposition', dualEntryProj, { entry: 'src/entryGreen.tsx', 'out-dir': path.join(dualEntryProj, 'out', 'nle_wrong_entry'), 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
            throw new Error('Expected export-nle --entry src/entryGreen.tsx --require-media to reject red master built from src/entryRed.tsx');
          }
          if (runExportNle('MainComposition', dualEntryProj, { entry: 'src/entryRed.tsx', 'out-dir': path.join(dualEntryProj, 'out', 'nle_right_entry'), 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
            throw new Error('Expected export-nle --entry src/entryRed.tsx --require-media to accept its matching master');
          }

          // #04 & #06: Attached stems mute video audio by default (with DTD element order), --keep-video-audio preserves it, and '#' filename encodes/decodes cleanly
          const stemProj = path.join(td, 'proj_stem_mute_hash');
          fs.mkdirSync(path.join(stemProj, 'src', 'data'), { recursive: true });
          fs.mkdirSync(path.join(stemProj, 'out', 'stems'), { recursive: true });
          fs.writeFileSync(
            path.join(stemProj, 'src', 'data', 'timeline.ts'),
            `export const FPS = 30;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const ${durKey} = 2;\nexport const SCENES = [{ id: 'a', startSec: 0, endSec: 1 }, { id: 'b', startSec: 1, endSec: 2 }];\nexport const ${cuesKey} = [{ startSec: 0.2, endSec: 0.8, text: 'cue1' }];\n`,
            'utf8'
          );
          const hashMaster = path.join(stemProj, 'cut#02.mp4');
          execFileSync(
            testFfmpeg,
            [
              '-y', '-v', 'error',
              '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=2',
              '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
              '-af', 'volume=-18dB',
              '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
              hashMaster,
            ],
            { stdio: 'ignore' }
          );
          execFileSync(testFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', '-ac', '2', '-c:a', 'pcm_s16le', path.join(stemProj, 'out', 'stems', 'music.wav')], { stdio: 'ignore' });
          const nleMuteDir = path.join(stemProj, 'out', 'nle_muted');
          if (runExportNle('MainComposition', stemProj, { 'out-dir': nleMuteDir, master: hashMaster, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
            throw new Error('Expected export-nle with stem + cut#02.mp4 master to pass');
          }
          const muteXml = fs.readFileSync(path.join(nleMuteDir, 'timeline.fcpxml'), 'utf8');
          const muteMeta = JSON.parse(fs.readFileSync(path.join(nleMuteDir, 'nle_relay_manifest.json'), 'utf8'));
          const muteClipA = muteXml.match(/<asset-clip[^>]*name="a"[^>]*>([\s\S]*?)<\/asset-clip>/);
          const muteClipB = muteXml.match(/<asset-clip[^>]*name="b"[^>]*>([\s\S]*?)<\/asset-clip>/);
          if (!muteXml.includes('cut%2302.mp4') || muteXml.includes('cut#02.mp4') ||
              !muteClipA || !muteClipA[1].includes('<adjust-volume amount="-96dB"/>') ||
              !muteClipB || !muteClipB[1].includes('<adjust-volume amount="-96dB"/>') ||
              muteClipB[1].includes('<marker') ||
              muteClipA[1].indexOf('<adjust-volume') > muteClipA[1].indexOf('<marker') ||
              muteXml.indexOf('<adjust-volume') > muteXml.indexOf('lane="-1"') ||
              muteMeta.videoAudioMuted !== true) {
            throw new Error(`Expected muted video audio on both clips a & b (before stems & markers) + %23 encoded filename:\n${muteXml}`);
          }
          const nleKeepDir = path.join(stemProj, 'out', 'nle_keep_audio');
          if (runExportNle('MainComposition', stemProj, { 'out-dir': nleKeepDir, master: hashMaster, 'require-media': true, 'keep-video-audio': true, 'ffprobe-bin': testFfprobe }) !== 0) {
            throw new Error('Expected export-nle --keep-video-audio to pass');
          }
          const keepXml = fs.readFileSync(path.join(nleKeepDir, 'timeline.fcpxml'), 'utf8');
          const keepMeta = JSON.parse(fs.readFileSync(path.join(nleKeepDir, 'nle_relay_manifest.json'), 'utf8'));
          if (keepXml.includes('<adjust-volume') || keepMeta.videoAudioMuted !== false) {
            throw new Error(`Expected --keep-video-audio to omit <adjust-volume>:\n${keepXml}`);
          }

          // #05: Single-pass render strictly newer than failed segment state recovers auto export-nle, while older master stays blocked
          const recProj = path.join(td, 'proj_master_recovery');
          fs.mkdirSync(path.join(recProj, 'src', 'data'), { recursive: true });
          fs.writeFileSync(
            path.join(recProj, 'src', 'data', 'timeline.ts'),
            `export const FPS = 30;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const ${durKey} = 2;\nexport const SCENES = [{ id: 'a', startSec: 0, endSec: 1 }, { id: 'b', startSec: 1, endSec: 2 }];\n`,
            'utf8'
          );
          const recMf = resolveRenderManifest(recProj, 'MainComposition', {});
          const recSegDir = resolveDefaultSegDir(recProj, 'MainComposition', {});
          fs.mkdirSync(recSegDir, { recursive: true });
          const recOutMp4 = path.join(recProj, 'out', 'output.mp4');
          fs.copyFileSync(dualRedSrc, recOutMp4);
          // Older master before failed segment state -> MUST STILL FAIL
          writeMasterRenderStateEntry(recOutMp4, {
            renderRunId: 'rec-run-1',
            compId: recMf.compId,
            entry: recMf.entry,
            entryHash: recMf.entryHash,
            width: recMf.width,
            height: recMf.height,
            fps: recMf.fps,
            durationInFrames: recMf.durationInFrames,
            propsHash: recMf.propsHash,
            assetHash: recMf.assetHash,
            status: 'completed',
            sha256: sha256File(recOutMp4),
          });
          const masterStateObj = JSON.parse(fs.readFileSync(getMasterRenderStatePath(recOutMp4), 'utf8'));
          const masterMs = masterStateObj.outputs['output.mp4'].updatedAtMs;
          const failSegTime = masterMs + 5000;
          fs.writeFileSync(
            path.join(recSegDir, 'segments_state.json'),
            JSON.stringify({
              version: resolveRuntimePluginVersion(),
              status: 'in_progress',
              renderRunId: 'seg-fail-newer',
              manifest: { compId: recMf.compId, entry: recMf.entry, entryHash: recMf.entryHash, width: recMf.width, height: recMf.height, fps: recMf.fps, durationInFrames: recMf.durationInFrames, propsHash: recMf.propsHash, assetHash: recMf.assetHash },
              pendingSegments: ['a', 'b'],
              segments: {},
              updatedAtMs: failSegTime,
              updatedAtIso: new Date(failSegTime).toISOString(),
            }, null, 2),
            'utf8'
          );
          if (runExportNle('MainComposition', recProj, { 'out-dir': path.join(recProj, 'out', 'nle_fail_older_master'), 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
            throw new Error('Expected export-nle to reject older master when a newer segment render failed');
          }
          // Now simulate newer single-pass render completed AFTER the failed segment run -> MUST RECOVER
          masterStateObj.outputs['output.mp4'].updatedAtMs = failSegTime + 5000;
          masterStateObj.outputs['output.mp4'].updatedAtIso = new Date(failSegTime + 5000).toISOString();
          fs.writeFileSync(getMasterRenderStatePath(recOutMp4), JSON.stringify(masterStateObj, null, 2) + '\n', 'utf8');
          const recOkDir = path.join(recProj, 'out', 'nle_recovered_ok');
          if (runExportNle('MainComposition', recProj, { 'out-dir': recOkDir, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
            throw new Error('Expected export-nle to recover using verified master completed after failed segments_state.json');
          }
          const recOkMeta = JSON.parse(fs.readFileSync(path.join(recOkDir, 'nle_relay_manifest.json'), 'utf8'));
          if (recOkMeta.mediaMode !== 'master-fallback') {
            throw new Error(`Expected master-fallback after recovery, got ${recOkMeta.mediaMode}`);
          }
        }

        // #07 & #10: Short derived composition intersects subtitle cues to [0, contentDurationSec] & rejects typo compId (keeps dynamic id={...})
        const shortCueProj = path.join(td, 'proj_short_comp_cues');
        fs.mkdirSync(path.join(shortCueProj, 'src', 'data'), { recursive: true });
        fs.writeFileSync(
          path.join(shortCueProj, 'src', 'data', 'timeline.ts'),
          `export const FPS = 30;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const ${durKey} = 4;\nexport const SCENES = [{ id: 'a', startSec: 0, endSec: 4 }];\nexport const ${cuesKey} = [\n  { startSec: 0.2, endSec: 0.8, text: 'in-range' },\n  { startSec: 0.7, endSec: 1.5, text: 'clamped-edge' },\n  { startSec: 2.1, endSec: 3.2, text: 'out-of-range' },\n];\n`,
          'utf8'
        );
        fs.writeFileSync(
          path.join(shortCueProj, 'src', 'Root.tsx'),
          'import { Composition } from "remotion"; export const Root = () => (<><Composition id="MainComposition" width={160} height={90} fps={30} durationInFrames={120} /><Composition id="ShortOneSec" width={160} height={90} fps={30} durationInFrames={30} /></>);',
          'utf8'
        );
        fs.writeFileSync(path.join(shortCueProj, 'src', 'index.tsx'), "import './Root';\n", 'utf8');
        const shortDelivDir = path.join(shortCueProj, 'out', 'deliv_short');
        if (runDeliverables(shortCueProj, { comp: 'ShortOneSec', 'out-dir': shortDelivDir }) !== 0) {
          throw new Error('Expected runDeliverables on ShortOneSec to succeed');
        }
        const shortSrt = fs.readFileSync(path.join(shortDelivDir, 'subtitles.primary.srt'), 'utf8');
        const shortMf = JSON.parse(fs.readFileSync(path.join(shortDelivDir, 'render_manifest.json'), 'utf8'));
        if (shortMf.durationInFrames !== 30 || !shortSrt.includes('in-range') || shortSrt.includes('out-of-range') ||
            !shortSrt.includes('clamped-edge') || shortMf.cues.find((c) => c.text === 'clamped-edge')?.endSec !== 1) {
          throw new Error(`Expected ShortOneSec deliverables to clip cues to 1s:\n${shortSrt}`);
        }
        let typoThrew = false;
        try {
          resolveRenderManifest(shortCueProj, 'TypoDoesNotExist', {});
        } catch (err) {
          if (String(err?.message || '').includes("Unknown composition 'TypoDoesNotExist'")) {
            typoThrew = true;
          }
        }
        if (!typoThrew) {
          throw new Error('Expected resolveRenderManifest to reject unregistered TypoDoesNotExist on static Root');
        }
        // Dynamic composition registration (`id={...}`) must remain compatible
        fs.writeFileSync(
          path.join(shortCueProj, 'src', 'Root.tsx'),
          'import { Composition } from "remotion"; export const Root = () => ["A","B"].map((k) => <Composition key={k} id={k} width={160} height={90} fps={30} durationInFrames={60} />);',
          'utf8'
        );
        const dynMf = resolveRenderManifest(shortCueProj, 'DynB', {});
        if (!dynMf || dynMf.compId !== 'DynB') {
          throw new Error('Expected dynamic <Composition id={...}> project to remain compatible');
        }

        // Regression tests for P1-2, P1-3, P2-1, P2-3, P2-6, P2-8
        // 24b (P2-3): Bare CSS @import '../shared/theme.css'; must invalidate assetHash
        const bareCssProj = path.join(td, 'proj_bare_css_import');
        fs.mkdirSync(path.join(bareCssProj, 'src', 'data'), { recursive: true });
        fs.mkdirSync(path.join(bareCssProj, 'shared'), { recursive: true });
        fs.writeFileSync(path.join(bareCssProj, 'src', 'data', 'timeline.ts'), `export const FPS=30;\nexport const WIDTH=160;\nexport const HEIGHT=90;\nexport const ${durKey}=2;\nexport const SCENES=[{id:'a',startSec:0,endSec:2}];\n`, 'utf8');
        fs.writeFileSync(path.join(bareCssProj, 'src', 'index.ts'), "import './app.css';\nexport const X = 1;\n", 'utf8');
        fs.writeFileSync(path.join(bareCssProj, 'src', 'app.css'), "@import '../shared/theme.css';\nbody { color: red; }\n", 'utf8');
        fs.writeFileSync(path.join(bareCssProj, 'shared', 'theme.css'), ':root { --c: red; }\n', 'utf8');
        const cssHash1 = resolveRenderManifest(bareCssProj, 'MainComposition', {}).assetHash;
        fs.writeFileSync(path.join(bareCssProj, 'shared', 'theme.css'), ':root { --c: blue; }\n', 'utf8');
        const cssHash2 = resolveRenderManifest(bareCssProj, 'MainComposition', {}).assetHash;
        if (cssHash1 === cssHash2) {
          throw new Error('Modifying CSS file imported via bare @import "../shared/theme.css" must invalidate assetHash');
        }

        // 24c (P1-3): <Composition> with inline JSX prop `component={() => <div />}` + custom React.createElement entry isolation
        const jsxCompProj = path.join(td, 'proj_jsx_comp_parser');
        fs.mkdirSync(path.join(jsxCompProj, 'src', 'data'), { recursive: true });
        fs.writeFileSync(path.join(jsxCompProj, 'src', 'data', 'timeline.ts'), `export const FPS=30;\nexport const WIDTH=1920;\nexport const HEIGHT=1080;\nexport const ${durKey}=4;\nexport const SCENES=[{id:'a',startSec:0,endSec:2},{id:'b',startSec:2,endSec:4}];\n`, 'utf8');
        fs.writeFileSync(path.join(jsxCompProj, 'src', 'Root.tsx'), 'import { Composition } from "remotion";\nexport const Root = () => <Composition id="MainComposition" component={() => <div />} width={1080} height={1920} fps={60} durationInFrames={120} />;\n', 'utf8');
        fs.writeFileSync(path.join(jsxCompProj, 'src', 'index.tsx'), 'import { registerRoot } from "remotion"; import { Root } from "./Root"; registerRoot(Root);\n', 'utf8');
        const jsxMf = resolveRenderManifest(jsxCompProj, 'MainComposition', {});
        if (jsxMf.width !== 1080 || jsxMf.height !== 1920 || jsxMf.fps !== 60 || jsxMf.durationInFrames !== 120) {
          throw new Error(`Inline JSX <Composition component={() => <div />} /> misparsed: ${JSON.stringify({ w: jsxMf.width, h: jsxMf.height, fps: jsxMf.fps, f: jsxMf.durationInFrames })}`);
        }
        fs.writeFileSync(path.join(jsxCompProj, 'src', 'customEntry.tsx'), 'import React from "react"; import { Composition, registerRoot } from "remotion";\nregisterRoot(() => React.createElement(Composition, { id: "CustomOnly", width: 160, height: 90, fps: 30, durationInFrames: 60, component: () => null }));\n', 'utf8');
        const customEntryMf = resolveRenderManifest(jsxCompProj, 'CustomOnly', { entry: 'src/customEntry.tsx' });
        if (customEntryMf.compId !== 'CustomOnly' || customEntryMf.entry !== 'src/customEntry.tsx') {
          throw new Error(`Expected --entry src/customEntry.tsx using React.createElement not to fallback to Root.tsx: ${JSON.stringify(customEntryMf)}`);
        }

        // 24d (P2-6): Derived shorter composition clips scenes in deliverables shot_sheet.json / shot_sheet.csv
        fs.writeFileSync(path.join(jsxCompProj, 'src', 'Root.tsx'), 'import { Composition } from "remotion"; export const Root = () => (<><Composition id="MainComposition" width={160} height={90} fps={30} durationInFrames={120} /><Composition id="ShortOneSec" width={160} height={90} fps={30} durationInFrames={30} /></>);', 'utf8');
        const shortClampDir = path.join(jsxCompProj, 'out', 'deliv_clamp');
        if (runDeliverables(jsxCompProj, { comp: 'ShortOneSec', 'out-dir': shortClampDir }) !== 0) {
          throw new Error('Expected runDeliverables on ShortOneSec multi-scene proj to pass');
        }
        const clampSheet = JSON.parse(fs.readFileSync(path.join(shortClampDir, 'shot_sheet.json'), 'utf8'));
        if (clampSheet.totalFrames !== 30 || clampSheet.scenes.length !== 1 || clampSheet.scenes[0].id !== 'a' || clampSheet.scenes[0].endFrame !== 30) {
          throw new Error(`Expected ShortOneSec deliverables scenes clipped to [a:0..30], got ${JSON.stringify(clampSheet.scenes)}`);
        }

        // 24e (P1-2 & P2-1 & P2-8): Gate4 rejects 1sV+2sA; export-nle rejects corrupt truncated WAV & picks newest valid master even rapidly
        if (testFfmpeg && testFfprobe) {
          const avBadMp4 = path.join(td, 'v1s_a2s_bad.mp4');
          execFileSync(testFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', avBadMp4], { stdio: 'ignore' });
          if (runGate4(avBadMp4, td, { 'allow-dirty-scratch': true, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0) {
            throw new Error('Expected Gate 4 to reject 1s video paired with 2s audio stream');
          }

          const truncWavProj = path.join(td, 'proj_trunc_wav_nle');
          fs.mkdirSync(path.join(truncWavProj, 'src', 'data'), { recursive: true });
          fs.mkdirSync(path.join(truncWavProj, 'out', 'stems'), { recursive: true });
          fs.writeFileSync(path.join(truncWavProj, 'src', 'data', 'timeline.ts'), `export const FPS=30;\nexport const WIDTH=160;\nexport const HEIGHT=90;\nexport const ${durKey}=2;\nexport const SCENES=[{id:'a',startSec:0,endSec:1},{id:'b',startSec:1,endSec:2}];\n`, 'utf8');
          const m2WavProj = path.join(truncWavProj, 'master.mp4');
          execFileSync(testFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=2', '-frames:v', '60', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', m2WavProj], { stdio: 'ignore' });
          const fullWavNle = path.join(truncWavProj, 'full_tmp.wav');
          execFileSync(testFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', '-ac', '2', '-c:a', 'pcm_s16le', fullWavNle], { stdio: 'ignore' });
          const fullWavBuf = fs.readFileSync(fullWavNle);
          fs.writeFileSync(path.join(truncWavProj, 'out', 'stems', 'music.wav'), fullWavBuf.subarray(0, fullWavBuf.length - 4000));
          if (runExportNle('MainComposition', truncWavProj, { 'out-dir': path.join(truncWavProj, 'out', 'nle_bad_wav'), master: m2WavProj, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
            throw new Error('Expected export-nle --require-media to reject WAV truncated at tail by 4000 bytes');
          }

          // P2-8: Rapid monotonic recovery after failed segment checkpoint + newest master candidate selection
          const monoProj = path.join(td, 'proj_monotonic_master_pick');
          fs.mkdirSync(path.join(monoProj, 'src', 'data'), { recursive: true });
          fs.mkdirSync(path.join(monoProj, 'out', '.segments_MainComposition'), { recursive: true });
          fs.writeFileSync(path.join(monoProj, 'src', 'data', 'timeline.ts'), `export const FPS=30;\nexport const WIDTH=160;\nexport const HEIGHT=90;\nexport const ${durKey}=2;\nexport const SCENES=[{id:'a',startSec:0,endSec:1},{id:'b',startSec:1,endSec:2}];\n`, 'utf8');
          const monoMf = resolveRenderManifest(monoProj, 'MainComposition', {});
          const nowSyncTs = Date.now();
          fs.writeFileSync(
            path.join(monoProj, 'out', '.segments_MainComposition', 'segments_state.json'),
            JSON.stringify({
              version: resolveRuntimePluginVersion(), status: 'in_progress', renderRunId: 'seg-fail-fast',
              manifest: { compId: monoMf.compId, entry: monoMf.entry, entryHash: monoMf.entryHash, width: monoMf.width, height: monoMf.height, fps: monoMf.fps, durationInFrames: monoMf.durationInFrames, propsHash: monoMf.propsHash, assetHash: monoMf.assetHash },
              pendingSegments: ['a', 'b'], segments: {}, updatedAtMs: nowSyncTs, updatedAtIso: new Date(nowSyncTs).toISOString(),
            }, null, 2),
            'utf8'
          );
          const cand1 = path.join(monoProj, 'out', 'MainComposition.mp4');
          const cand2 = path.join(monoProj, 'out', 'output.mp4');
          fs.copyFileSync(m2WavProj, cand1);
          fs.copyFileSync(m2WavProj, cand2);
          const candSha = sha256File(cand1);
          // Write cand1 first, then cand2 immediately -> writeMasterRenderStateEntry guarantees strictly monotonic timestamps > seg_state & cand2 > cand1
          writeMasterRenderStateEntry(cand1, { renderRunId: 'm1', compId: monoMf.compId, entry: monoMf.entry, entryHash: monoMf.entryHash, width: monoMf.width, height: monoMf.height, fps: monoMf.fps, durationInFrames: monoMf.durationInFrames, propsHash: monoMf.propsHash, assetHash: monoMf.assetHash, status: 'completed', sha256: candSha });
          writeMasterRenderStateEntry(cand2, { renderRunId: 'm2', compId: monoMf.compId, entry: monoMf.entry, entryHash: monoMf.entryHash, width: monoMf.width, height: monoMf.height, fps: monoMf.fps, durationInFrames: monoMf.durationInFrames, propsHash: monoMf.propsHash, assetHash: monoMf.assetHash, status: 'completed', sha256: candSha });
          const monoNleDir = path.join(monoProj, 'out', 'nle_mono_ok');
          if (runExportNle('MainComposition', monoProj, { 'out-dir': monoNleDir, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
            throw new Error('Expected rapid monotonic single-pass master after failed segment checkpoint to recover export-nle');
          }
          const monoRelMf = JSON.parse(fs.readFileSync(path.join(monoNleDir, 'nle_relay_manifest.json'), 'utf8'));
          if (path.basename(monoRelMf.segments[0].filePath) !== 'output.mp4') {
            throw new Error(`Expected newest completed master 'output.mp4', got ${monoRelMf.segments[0].filePath}`);
          }

          // 24f: TypeScript generic <Composition<MyProps>> & regex apostrophe /'/ before Composition
          const genCompProj = path.join(td, 'proj_generic_comp');
          fs.mkdirSync(path.join(genCompProj, 'src', 'data'), { recursive: true });
          fs.writeFileSync(path.join(genCompProj, 'package.json'), '{"name":"gen-comp","private":true}', 'utf8');
          fs.writeFileSync(path.join(genCompProj, 'src', 'index.ts'), "import { RemotionRoot } from './Root'; export default RemotionRoot;\n", 'utf8');
          fs.writeFileSync(
            path.join(genCompProj, 'src', 'Root.tsx'),
            [
              "const stripApos = /'/g;",
              'export const RemotionRoot = () => (<>',
              '  <Composition id="MainComposition" width={1920} height={1080} fps={30} durationInFrames={120} />',
              '  <Composition<Record<string, unknown>> id="TypedHero" component={() => null} width={1280} height={720} fps={24} durationInFrames={96} />',
              '  <Composition id="AfterRegex" width={640} height={360} fps={30} durationInFrames={60} />',
              '</>);',
            ].join('\n'),
            'utf8'
          );
          fs.writeFileSync(
            path.join(genCompProj, 'src', 'data', 'timeline.ts'),
            `export const FPS=30;\nexport const WIDTH=1920;\nexport const HEIGHT=1080;\nexport const ${durKey}=4;\nexport const SCENES=[{id:'a',startSec:0,endSec:4}];\n`,
            'utf8'
          );
          const typedMf = resolveRenderManifest(genCompProj, 'TypedHero', {});
          const afterRegexMf = resolveRenderManifest(genCompProj, 'AfterRegex', {});
          if (!typedMf || typedMf.width !== 1280 || typedMf.fps !== 24 || typedMf.durationInFrames !== 96 ||
              !afterRegexMf || afterRegexMf.width !== 640 || afterRegexMf.durationInFrames !== 60) {
            throw new Error(`Expected generic <Composition<...>> & post-regex specs, got typed=${JSON.stringify(typedMf)} after=${JSON.stringify(afterRegexMf)}`);
          }

          // 24g: JS regex char class /[/*]/ must NOT blind gate1 Math.random() detection; commented GLSL loop must NOT false-positive
          const regexProj = path.join(td, 'proj_regex_gate1');
          fs.mkdirSync(path.join(regexProj, 'src'), { recursive: true });
          fs.writeFileSync(
            path.join(regexProj, 'src', 'index.ts'),
            [
              'export const slashOrStar = (s) => /[/*]/.test(s);',
              'export const badRnd = Math.random();',
            ].join('\n'),
            'utf8'
          );
          if (runGate1(regexProj, { 'no-tsc': true }) === 0) {
            throw new Error('Expected gate1 to catch Math.random() after /[/*]/ regex literal');
          }
          const commentedGlslProj = path.join(td, 'proj_glsl_comment_only');
          fs.mkdirSync(path.join(commentedGlslProj, 'src'), { recursive: true });
          fs.writeFileSync(
            path.join(commentedGlslProj, 'src', 'shader.ts'),
            [
              'const FRAG = `#version 300 es',
              'precision highp float;',
              'float fbm3(vec3 p) { return p.x; }',
              '// for (int i = 0; i < 64; i++) { }',
              'void main() {}`;',
            ].join('\n'),
            'utf8'
          );
          if (runGate1(commentedGlslProj, { 'no-tsc': true }) !== 0) {
            throw new Error('Expected commented-out GLSL loop in gate1 not to trigger false positive');
          }

          // 24h: Bare relative CSS @import "theme.css" & url("tile.png") change assetHash
          const bareCssProj = path.join(td, 'proj_bare_css_rel');
          fs.mkdirSync(path.join(bareCssProj, 'src', 'data'), { recursive: true });
          fs.mkdirSync(path.join(bareCssProj, 'shared'), { recursive: true });
          fs.writeFileSync(path.join(bareCssProj, 'src', 'index.ts'), "import '../shared/main.css';\n", 'utf8');
          fs.writeFileSync(path.join(bareCssProj, 'shared', 'main.css'), '@import "theme.css";\n.bg { background: url("tile.png"); }\n', 'utf8');
          fs.writeFileSync(path.join(bareCssProj, 'shared', 'theme.css'), ':root { --c: red; }\n', 'utf8');
          fs.writeFileSync(path.join(bareCssProj, 'shared', 'tile.png'), Buffer.from('V1'));
          fs.writeFileSync(
            path.join(bareCssProj, 'src', 'data', 'timeline.ts'),
            `export const FPS=30;\nexport const WIDTH=160;\nexport const HEIGHT=90;\nexport const ${durKey}=1;\nexport const SCENES=[{id:'a',startSec:0,endSec:1}];\n`,
            'utf8'
          );
          const cssHash1 = resolveRenderManifest(bareCssProj, 'MainComposition', {}).assetHash;
          fs.writeFileSync(path.join(bareCssProj, 'shared', 'theme.css'), ':root { --c: blue; }\n', 'utf8');
          const cssHash2 = resolveRenderManifest(bareCssProj, 'MainComposition', {}).assetHash;
          fs.writeFileSync(path.join(bareCssProj, 'shared', 'tile.png'), Buffer.from('V2_BIN'));
          const cssHash3 = resolveRenderManifest(bareCssProj, 'MainComposition', {}).assetHash;
          if (cssHash1 === cssHash2 || cssHash2 === cssHash3) {
            throw new Error(`Expected bare relative CSS @import/url changes to bust assetHash: ${cssHash1} / ${cssHash2} / ${cssHash3}`);
          }

          // 24i: Mismatched AV master rejected by export-nle & runRenderMaster; bad blockAlign WAV rejected; quoted shorthand & blank SRT folded
          const fmp4BadAv = path.join(td, 'frag_v1s_a2s_bad.mp4');
          execFileSync(testFfmpeg, [
            '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=1',
            '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
            '-movflags', 'frag_keyframe+empty_moov', fmp4BadAv,
          ], { stdio: 'ignore' });
          if (runExportNle('MainComposition', bareCssProj, { 'out-dir': path.join(bareCssProj, 'nle_v1_a2_std'), master: avBadMp4, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0 ||
              runExportNle('MainComposition', bareCssProj, { 'out-dir': path.join(bareCssProj, 'nle_v1_a2_fmp4'), master: fmp4BadAv, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
            throw new Error('Expected export-nle --require-media to reject 1s-video + 2s-audio MP4 and fMP4');
          }
          const rmBadAvProj = path.join(td, 'proj_render_bad_av');
          fs.mkdirSync(path.join(rmBadAvProj, 'src', 'data'), { recursive: true });
          fs.mkdirSync(path.join(rmBadAvProj, 'node_modules', '@remotion', 'cli'), { recursive: true });
          fs.writeFileSync(path.join(rmBadAvProj, 'package.json'), '{"name":"rm-bad-av","private":true}', 'utf8');
          fs.writeFileSync(path.join(rmBadAvProj, 'src', 'index.ts'), 'export const x = 1;\n', 'utf8');
          fs.writeFileSync(path.join(rmBadAvProj, 'src', 'Root.tsx'), '<Composition id="MainComposition" width={160} height={90} fps={30} durationInFrames={30} />\n', 'utf8');
          fs.writeFileSync(path.join(rmBadAvProj, 'src', 'data', 'timeline.ts'), `export const FPS=30;\nexport const WIDTH=160;\nexport const HEIGHT=90;\nexport const ${durKey}=1;\nexport const SCENES=[{id:'a',startSec:0,endSec:1}];\n`, 'utf8');
          fs.writeFileSync(path.join(rmBadAvProj, 'node_modules', '@remotion', 'cli', 'package.json'), '{"name":"@remotion/cli","version":"4.0.547"}', 'utf8');
          fs.writeFileSync(path.join(rmBadAvProj, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'), `const fs=require('fs'); fs.copyFileSync(${JSON.stringify(avBadMp4)}, process.argv[5]);`, 'utf8');
          const rmBadCode = await runRenderMaster('MainComposition', rmBadAvProj, { out: path.join(rmBadAvProj, 'out', 'bad_av.mp4'), 'ffprobe-bin': testFfprobe });
          if (rmBadCode === 0) {
            throw new Error('Expected runRenderMaster to reject 1s-video + 2s-audio mismatched MP4');
          }

          const baProj = path.join(td, 'proj_bad_ba_nle');
          fs.mkdirSync(path.join(baProj, 'src', 'data'), { recursive: true });
          fs.mkdirSync(path.join(baProj, 'out', 'stems'), { recursive: true });
          fs.writeFileSync(path.join(baProj, 'src', 'data', 'timeline.ts'), `export const FPS=30;\nexport const WIDTH=160;\nexport const HEIGHT=90;\nexport const ${durKey}=1;\nexport const SCENES=[{id:'a',startSec:0,endSec:1}];\n`, 'utf8');
          const badBaData = 192010; // divisible by 10, misaligned for 2ch 16-bit PCM (%4 === 2)
          const badBaBuf = Buffer.alloc(44 + badBaData);
          badBaBuf.write('RIFF'); badBaBuf.writeUInt32LE(badBaBuf.length - 8, 4); badBaBuf.write('WAVEfmt ', 8);
          badBaBuf.writeUInt32LE(16, 16); badBaBuf.writeUInt16LE(1, 20); badBaBuf.writeUInt16LE(2, 22);
          badBaBuf.writeUInt32LE(48000, 24); badBaBuf.writeUInt32LE(48000 * 4, 28);
          badBaBuf.writeUInt16LE(10, 32); badBaBuf.writeUInt16LE(16, 34); badBaBuf.write('data', 36); badBaBuf.writeUInt32LE(badBaData, 40);
          fs.writeFileSync(path.join(baProj, 'out', 'stems', 'music.wav'), badBaBuf);
          const baMaster = path.join(baProj, 'out', 'ok1s.mp4');
          execFileSync(testFfmpeg, [
            '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=1',
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', baMaster,
          ], { stdio: 'ignore' });
          if (runExportNle('MainComposition', baProj, { 'out-dir': path.join(baProj, 'out', 'nle_ba'), master: baMaster, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
            throw new Error('Expected export-nle --require-media to reject WAV with corrupt blockAlign=10');
          }

          const chQ = parseChoiceShorthandNode('act-1.fontPreset="brush-monument",act-1.variant="B",sub=', ['act-1']);
          const chBadProp = parseChoiceShorthandNode('act-1.bogusProp=1', ['act-1']);
          if (chQ.sceneOverrides['act-1']?.fontPreset !== 'brush-monument' ||
              chQ.sceneOverrides['act-1']?.variant !== 'B' ||
              chQ.subtitleBottomPx !== undefined ||
              !chQ.errors.some((e) => /subtitleBottomPx/i.test(e)) ||
              Object.hasOwn(chBadProp.sceneOverrides, 'act-1')) {
            throw new Error(`Unexpected parseChoiceShorthandNode edge behavior: ${JSON.stringify({ chQ, chBadProp })}`);
          }
          const foldedSrt = formatSrtTrackNode([{ startSec: 0, endSec: 2, text: '第一行\n\n第二行' }], 'primary');
          if (!foldedSrt.includes('第一行\n第二行') || foldedSrt.includes('第一行\n\n第二行')) {
            throw new Error(`Expected formatSrtTrackNode to collapse blank lines inside cue block:\n${foldedSrt}`);
          }

          // 24j (media): Multi-audio truncated secondary stream rejected; 24kHz mono WAV stem metadata in FCPXML
          const multiTruncAv = path.join(td, 'v2s_a2s_a03s_trunc.mp4');
          execFileSync(testFfmpeg, [
            '-y', '-v', 'error',
            '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=2',
            '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
            '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=0.3',
            '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0',
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
            multiTruncAv,
          ], { stdio: 'ignore' });
          if (analyzeGate4Probe(
            multiTruncAv,
            '0.10',
            JSON.parse(execFileSync(testFfprobe, ['-v', 'error', '-show_format', '-show_streams', '-count_frames', '-of', 'json', multiTruncAv], { encoding: 'utf8' })),
            td,
            { 'ffmpeg-bin': testFfmpeg, 'skip-flash-scan': true }
          ) === 0) {
            throw new Error('Expected Gate 4 to reject MP4 with truncated secondary audio stream');
          }
          if (runExportNle('MainComposition', baProj, { 'out-dir': path.join(baProj, 'out', 'nle_trunc2'), master: multiTruncAv, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
            throw new Error('Expected export-nle --require-media to reject MP4 with truncated secondary audio stream');
          }

          const mono24Proj = path.join(td, 'proj_mono_24k_nle');
          fs.mkdirSync(path.join(mono24Proj, 'src', 'data'), { recursive: true });
          fs.mkdirSync(path.join(mono24Proj, 'out', 'stems'), { recursive: true });
          fs.writeFileSync(path.join(mono24Proj, 'src', 'data', 'timeline.ts'), `export const FPS=30;\nexport const WIDTH=160;\nexport const HEIGHT=90;\nexport const ${durKey}=1;\nexport const SCENES=[{id:'a',startSec:0,endSec:1}];\n`, 'utf8');
          const mono24Wav = path.join(mono24Proj, 'out', 'stems', 'dialogue.wav');
          execFileSync(testFfmpeg, [
            '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=24000:duration=1',
            '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', mono24Wav,
          ], { stdio: 'ignore' });
          const mono24NleDir = path.join(mono24Proj, 'out', 'nle_mono24');
          if (runExportNle('MainComposition', mono24Proj, { 'out-dir': mono24NleDir, master: baMaster, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
            throw new Error('Expected export-nle with 24kHz mono WAV stem to succeed');
          }
          const mono24Fcpxml = fs.readFileSync(path.join(mono24NleDir, 'timeline.fcpxml'), 'utf8');
          if (!mono24Fcpxml.includes('audioChannels="1"') || !mono24Fcpxml.includes('audioRate="24000"')) {
            throw new Error(`Expected FCPXML stem asset to reflect 1ch 24000Hz WAV, got:\n${mono24Fcpxml}`);
          }
        }
      }
    }

    // 24j (static): JSX regex prop /'/; template ${Math.random()} vs odd-backtick comment; css url(//...) + @import; ext --entry hash; BOM --props
    {
      const jProj = path.join(td, 'proj_audit_v3281_r2');
      const jExtDir = path.join(td, 'ext_audit_v3281_r2');
      fs.mkdirSync(path.join(jProj, 'src', 'data'), { recursive: true });
      fs.mkdirSync(path.join(jProj, 'shared'), { recursive: true });
      fs.mkdirSync(jExtDir, { recursive: true });
      fs.writeFileSync(path.join(jProj, 'package.json'), '{"name":"audit-r2","private":true}', 'utf8');
      fs.writeFileSync(
        path.join(jProj, 'src', 'index.ts'),
        "import '../shared/app.css';\nexport const OK = 1;\n",
        'utf8'
      );
      fs.writeFileSync(
        path.join(jProj, 'shared', 'app.css'),
        '.a{background:url(//cdn.example.com/bg.png)}@import "theme.css";\n',
        'utf8'
      );
      fs.writeFileSync(path.join(jProj, 'shared', 'theme.css'), ':root{--t:1}\n', 'utf8');
      fs.writeFileSync(
        path.join(jProj, 'src', 'Root.tsx'),
        '<Composition id="MainComposition" defaultProps={{ re: /\'/ }} width={1280} height={720} fps={24} durationInFrames={48} />\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(jProj, 'src', 'data', 'timeline.ts'),
        `export const FPS=30;\nexport const WIDTH=160;\nexport const HEIGHT=90;\nexport const ${durKey}=2;\nexport const SCENES=[{id:'a',startSec:0,endSec:2}];\n`,
        'utf8'
      );
      const regexAttrMf = resolveRenderManifest(jProj, 'MainComposition', {});
      if (regexAttrMf.width !== 1280 || regexAttrMf.height !== 720 || regexAttrMf.fps !== 24 || regexAttrMf.durationInFrames !== 48) {
        throw new Error(`Expected <Composition defaultProps={{ re: /'/ }}> to parse 1280x720@24fps, got ${JSON.stringify(regexAttrMf)}`);
      }
      fs.writeFileSync(path.join(jProj, 'shared', 'theme.css'), ':root{--t:2}\n', 'utf8');
      const regexAttrMfAfterCss = resolveRenderManifest(jProj, 'MainComposition', {});
      if (regexAttrMf.assetHash === regexAttrMfAfterCss.assetHash) {
        throw new Error('Expected @import "theme.css" after url(//cdn.example.com/bg.png) to bust assetHash');
      }

      const extHelperPath = path.join(jExtDir, 'extHelper.ts');
      const extEntryPath = path.join(jExtDir, 'OutsideEntry.tsx');
      fs.writeFileSync(extHelperPath, 'export const EXT_VAL = 1;\n', 'utf8');
      fs.writeFileSync(extEntryPath, "import { EXT_VAL } from './extHelper';\nexport const E = EXT_VAL;\n", 'utf8');
      const extRelFlag = path.relative(jProj, extEntryPath).replace(/\\/g, '/');
      const extMf1 = resolveRenderManifest(jProj, 'MainComposition', { entry: extRelFlag });
      fs.writeFileSync(extEntryPath, "import { EXT_VAL } from './extHelper';\nexport const E = EXT_VAL + 1;\n", 'utf8');
      const extMf2 = resolveRenderManifest(jProj, 'MainComposition', { entry: extRelFlag });
      fs.writeFileSync(extHelperPath, 'export const EXT_VAL = 2;\n', 'utf8');
      const extMf3 = resolveRenderManifest(jProj, 'MainComposition', { entry: extRelFlag });
      if (!extMf1.entryHash || extMf1.entryHash === extMf2.entryHash || extMf1.assetHash === extMf2.assetHash || extMf2.assetHash === extMf3.assetHash) {
        throw new Error(`Expected external --entry edits to update entryHash & assetHash: ${JSON.stringify({ extMf1, extMf2, extMf3 })}`);
      }

      const bomPropsPath = path.join(td, 'bom_props.json');
      fs.writeFileSync(bomPropsPath, '\uFEFF{"showCredit":false,"theme":"ok"}', 'utf8');
      const parsedBomProps = parsePropsInput({ props: bomPropsPath });
      if (parsedBomProps.theme !== 'ok' || parsedBomProps.showCredit !== false) {
        throw new Error(`Expected UTF-8 BOM --props parsing, got ${JSON.stringify(parsedBomProps)}`);
      }

      const g1TplBad = path.join(td, 'proj_g1_tpl_rnd');
      fs.mkdirSync(path.join(g1TplBad, 'src'), { recursive: true });
      fs.writeFileSync(path.join(g1TplBad, 'src', 'index.ts'), 'export const k = `seed-${' + 'Math' + '.random()}`;\n', 'utf8');
      if (runGate1(g1TplBad, { 'no-tsc': true }) === 0) {
        throw new Error('Expected Gate 1 to catch template interpolation Math.random()');
      }
      const g1OddBtOk = path.join(td, 'proj_g1_odd_bt');
      fs.mkdirSync(path.join(g1OddBtOk, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(g1OddBtOk, 'src', 'index.ts'),
        'export const safe = (x: string) => `v:${x.replace("`", "")}`; // ' + 'Math' + '.random()\n',
        'utf8'
      );
      if (runGate1(g1OddBtOk, { 'no-tsc': true }) !== 0) {
        throw new Error('Expected Gate 1 not to desync on backtick inside string before // comment');
      }
    }

    // 24k: v3.28.1 deep-audit fixes: preview/feedback entry+hash isolation, Gate 1 no-semi/bracket/BOM JSON/leading-slash font, BOM choices, EDL multiline sanitize, --preview-file containment
    {
      const auditKProj = path.join(td, 'proj_audit_v3281_k');
      fs.mkdirSync(path.join(auditKProj, 'src', 'data'), { recursive: true });
      fs.mkdirSync(path.join(auditKProj, 'public', 'fonts'), { recursive: true });
      fs.writeFileSync(path.join(auditKProj, 'package.json'), '{"name":"audit-k","private":true}\n', 'utf8');
      fs.writeFileSync(path.join(auditKProj, 'src', 'index.tsx'), 'export const V = 1;\n', 'utf8');
      fs.writeFileSync(path.join(auditKProj, 'src', 'alt.tsx'), 'export const V = 2;\n', 'utf8');
      fs.writeFileSync(
        path.join(auditKProj, 'src', 'data', 'timeline.ts'),
        [
          'export const FPS = 30;',
          'export const WIDTH = 1920;',
          'export const HEIGHT = 1080;',
          `export const ${durKey} = 4;`,
          'export const DEFAULT_COMPOSITION_PROPS = { variant: "A", showCredit: false };',
          "export const SCENES = [{ id: 'act-1', startSec: 0, endSec: 4, title: '第一幕\\n换行副题' }];",
          `export const ${cuesKey} = [{ startSec: 0.5, endSec: 2.0, text: '首行\\n次行字幕' }];`,
        ].join('\n') + '\n',
        'utf8'
      );
      // 1) runPreview must detect src/index.tsx rather than hardcoding src/index.ts
      const tsxPrevRes = spawnSync(
        process.execPath,
        [process.argv[1], 'preview', 'MainComposition', '0-2', '--project', auditKProj, '--dry-run'],
        { encoding: 'utf8' }
      );
      if (tsxPrevRes.status !== 0 || !tsxPrevRes.stdout.includes('PREVIEW_DRY_RUN_ARGS=render src/index.tsx ')) {
        throw new Error(`Expected preview to honor src/index.tsx entry, got:\n${tsxPrevRes.stdout}`);
      }
      // 2) Stale archived preview from old source/props must NOT bind to feedback after code edit
      const kMf1 = resolveRenderManifest(auditKProj, 'MainComposition', {});
      const oldPrevHash = computePreviewMediaHash('src/index.tsx', 'MainComposition', 15, 74, 30, 0.5, 2, kMf1, kMf1.entryHash);
      const oldPrevMp4 = path.join(auditKProj, 'out', '.previews', `preview_MainComposition_0.5s_2.5s_${oldPrevHash}.mp4`);
      fs.mkdirSync(path.dirname(oldPrevMp4), { recursive: true });
      fs.writeFileSync(oldPrevMp4, 'OLD-RED-PREVIEW', 'utf8');
      fs.writeFileSync(
        `${oldPrevMp4}.meta.json`,
        JSON.stringify({
          version: 1,
          compId: 'MainComposition',
          entry: 'src/index.tsx',
          entryHash: kMf1.entryHash,
          startSec: 0.5,
          endSec: 2.5,
          fps: 30,
          scale: 0.5,
          everyNthFrame: 2,
          propsHash: kMf1.propsHash,
          assetHash: kMf1.assetHash,
          sha256: sha256File(oldPrevMp4),
        }),
        'utf8'
      );
      // Mutate source -> assetHash/entryHash changes
      fs.writeFileSync(path.join(auditKProj, 'src', 'index.tsx'), 'export const V = 999;\n', 'utf8');
      if (runFeedbackCommand(auditKProj, { at: '1.5', pad: '1', note: '新源码批注' }) !== 0) {
        throw new Error('Expected feedback after source edit to succeed');
      }
      const kLogAfterMut = loadProjectChoices(auditKProj)?.feedbackLog || [];
      if (kLogAfterMut[0]?.previewFile) {
        throw new Error(`Expected stale archived preview NOT to bind after assetHash change, got: ${kLogAfterMut[0].previewFile}`);
      }
      // 3) --entry on feedback is persisted, honored by --replay, and mismatched --entry blocks stale archive restore
      const altMf = resolveRenderManifest(auditKProj, 'MainComposition', { entry: 'src/alt.tsx' });
      const altHash = computePreviewMediaHash('src/alt.tsx', 'MainComposition', 15, 74, 30, 0.5, 2, altMf, altMf.entryHash);
      const altMp4 = path.join(auditKProj, 'out', '.previews', `preview_MainComposition_0.5s_2.5s_${altHash}.mp4`);
      fs.writeFileSync(altMp4, 'ALT-GREEN-PREVIEW', 'utf8');
      if (runFeedbackCommand(auditKProj, { at: '1.5', pad: '1', entry: 'src/alt.tsx', note: 'alt入口' }) !== 0) {
        throw new Error('Expected feedback with --entry src/alt.tsx to succeed');
      }
      const kLogAlt = loadProjectChoices(auditKProj)?.feedbackLog || [];
      if (kLogAlt[1]?.entry !== 'src/alt.tsx' || !kLogAlt[1]?.previewFile?.endsWith(`${altHash}.mp4`)) {
        throw new Error(`Expected feedback #2 to persist entry=src/alt.tsx and match alt archive: ${JSON.stringify(kLogAlt[1])}`);
      }
      const altReplayDry = spawnSync(
        process.execPath,
        [process.argv[1], 'feedback', '--replay', '2', '--project', auditKProj, '--dry-run'],
        { encoding: 'utf8' }
      );
      if (altReplayDry.status !== 0 || !altReplayDry.stdout.includes('PREVIEW_DRY_RUN_ARGS=render src/alt.tsx ')) {
        throw new Error(`Expected feedback --replay 2 to keep src/alt.tsx entry, got:\n${altReplayDry.stdout}`);
      }
      const switchedEntryReplay = spawnSync(
        process.execPath,
        [process.argv[1], 'feedback', '--replay', '2', '--entry', 'src/index.tsx', '--project', auditKProj],
        { encoding: 'utf8' }
      );
      if (switchedEntryReplay.stdout.includes('PREVIEW_REPLAY_MEDIA_RESTORED=1')) {
        throw new Error('Expected feedback --replay with different --entry NOT to restore old entry archived media');
      }
      // 4) Outside-project --preview-file rejected
      const extPreview = path.join(td, 'outside_preview.mp4');
      fs.writeFileSync(extPreview, 'OUTSIDE', 'utf8');
      if (runFeedbackCommand(auditKProj, { at: '1', note: '外链预览应被拒', 'preview-file': extPreview }) === 0) {
        throw new Error('Expected outside-project --preview-file to be rejected');
      }
      // 5) UTF-8 BOM project_choices.json supported by loadProjectChoices & manifest
      const bomChoiceRaw = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from(JSON.stringify({ version: resolveRuntimePluginVersion(), revision: 1, current: { variant: 'E' }, history: [], feedbackLog: [] }), 'utf8'),
      ]);
      fs.writeFileSync(getProjectChoicesPath(auditKProj), bomChoiceRaw);
      if (loadProjectChoices(auditKProj)?.current?.variant !== 'E') {
        throw new Error('Expected loadProjectChoices to parse UTF-8 BOM project_choices.json');
      }
      // 6) Multiline cues/scenes EDL sanitization + malformed EDL rejection in round-trip check
      const edlNleDir = path.join(auditKProj, 'out', 'nle_multiline');
      if (runExportNle('MainComposition', auditKProj, { 'out-dir': edlNleDir }) !== 0) {
        throw new Error('Expected export-nle with multiline cue/title to sanitize cleanly');
      }
      const sanitizedEdl = fs.readFileSync(path.join(edlNleDir, 'timeline.edl'), 'utf8');
      if (sanitizedEdl.split(/\r?\n/).some((l) => l.trim().length > 0 && !/^(?:TITLE:|FCM:|\d{3}\s|\*\s)/.test(l))) {
        throw new Error(`Expected sanitized EDL with zero bare non-comment lines:\n${sanitizedEdl}`);
      }
      const badEdlRt = validateNleTimelineRoundTrip(
        fs.readFileSync(path.join(edlNleDir, 'timeline.fcpxml'), 'utf8'),
        sanitizedEdl + 'BARE_INJECTED_LINE\n',
        { fps: 30, totalFrames: 120, segmentCount: 1, stemCount: 0 }
      );
      if (badEdlRt.ok) {
        throw new Error('Expected validateNleTimelineRoundTrip to reject bare non-comment lines in EDL');
      }
      // 7) Gate 1 bypasses closed: no-semicolon cues, '];' inside string, nested object literal, UTF-8 BOM JSON missing CJK glyph, leading '/fonts/'
      const g1EdgeCases = [
        [
          'no-semi',
          {
            'src/data/timeline.ts': `export const ${durKey} = 8\nexport const ${cuesKey} = [\n  { startSec: 2, endSec: 1, text: '倒挂' },\n]\n`,
          },
        ],
        [
          'bracket-in-str',
          {
            'src/data/timeline.ts': `export const ${durKey} = 8;\nexport const ${cuesKey} = [\n  { startSec: 0.5, endSec: 1.5, text: '注[1]; 续' },\n  { startSec: 1.0, endSec: 2.0, text: '重叠' },\n];\n`,
          },
        ],
        [
          'nested-obj',
          {
            'src/data/timeline.ts': `export const ${durKey} = 8;\nexport const ${cuesKey} = [\n  { startSec: 0.5, endSec: 1.5, text: '第一', meta: { a: 1 } },\n  { startSec: 1.0, endSec: 2.0, text: '与嵌套重叠' },\n];\n`,
          },
        ],
        [
          'leading-slash-font',
          {
            'src/components/FontLoader.tsx': "import { delayRender, continueRender, staticFile } from 'remotion';\nexport const F = () => { const h = delayRender('f'); continueRender(h); return `@font-face{font-family:'X';src:url('${staticFile('" + '/fonts/' + "Missing.ttf')}')}`; };\n",
          },
        ],
      ];
      for (const [edgeLabel, fileMap] of g1EdgeCases) {
        const ep = path.join(td, `proj_g1_edge_${edgeLabel}`);
        fs.mkdirSync(path.join(ep, 'src', 'data'), { recursive: true });
        fs.mkdirSync(path.join(ep, 'public', 'fonts'), { recursive: true });
        fs.writeFileSync(path.join(ep, 'src', 'index.ts'), 'export const E = 1;\n', 'utf8');
        if (!fileMap['src/data/timeline.ts']) {
          fs.writeFileSync(path.join(ep, 'src', 'data', 'timeline.ts'), `export const ${durKey} = 4;\n`, 'utf8');
        }
        for (const [rel, body] of Object.entries(fileMap)) {
          const dst = path.join(ep, rel);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.writeFileSync(dst, body, 'utf8');
        }
        if (runGate1(ep, { 'no-tsc': true, 'allow-system-font-fallback': true }) === 0) {
          throw new Error(`Expected Gate 1 to fail on bypass case: ${edgeLabel}`);
        }
      }
      // UTF-8 BOM JSON missing glyph check
      const epBomJson = path.join(td, 'proj_g1_edge_bom_json');
      fs.mkdirSync(path.join(epBomJson, 'src', 'data'), { recursive: true });
      fs.mkdirSync(path.join(epBomJson, 'public', 'fonts'), { recursive: true });
      fs.writeFileSync(path.join(epBomJson, 'src', 'index.ts'), 'export const E = 1;\n', 'utf8');
      fs.writeFileSync(path.join(epBomJson, 'src', 'data', 'timeline.ts'), `export const ${durKey} = 4;\n`, 'utf8');
      fs.writeFileSync(path.join(epBomJson, 'public', 'fonts', 'MaShanZheng-Regular.ttf'), makeMiniTtf([[0x4e00, 0x4e10]]));
      fs.writeFileSync(
        path.join(epBomJson, 'src', 'components_FontLoader.tsx'),
        "import { delayRender, continueRender, staticFile } from 'remotion';\nexport const F = () => { const h = delayRender('f'); continueRender(h); return `@font-face{font-family:'MaShanZheng';src:url('${staticFile('fonts/MaShanZheng-Regular.ttf')}')}`; };\n",
        'utf8'
      );
      fs.writeFileSync(
        path.join(epBomJson, 'src', 'data', 'extra.json'),
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"line":"龘靐"}\n', 'utf8')])
      );
      if (runGate1(epBomJson, { 'no-tsc': true }) === 0) {
        throw new Error('Expected Gate 1 to catch missing CJK glyphs inside UTF-8 BOM data/*.json');
      }

      // Leading '/fonts/' cmap binding, nested-subobject cue overlap detection, feedback --replay containment, --gl flag, tailHold credit frame, & non-null export-nle invalidMedia
      const rV3281Proj = path.join(td, 'proj_v3281_regressions');
      fs.mkdirSync(path.join(rV3281Proj, 'src', 'data'), { recursive: true });
      fs.mkdirSync(path.join(rV3281Proj, 'public', 'fonts'), { recursive: true });
      fs.writeFileSync(path.join(rV3281Proj, 'src', 'index.ts'), 'export const R = 1;\n', 'utf8');
      fs.writeFileSync(path.join(rV3281Proj, 'public', 'fonts', 'RareLead-Regular.ttf'), makeMiniTtf([[0x9f98, 0x9f98]]));
      fs.writeFileSync(path.join(rV3281Proj, 'public', 'fonts', 'ZCOOLXiaoWei-Regular.ttf'), makeMiniTtf([[0x4e00, 0x4e10]]));
      const rareLeadPath = '/' + 'fonts/' + 'RareLead-Regular.ttf';
      fs.writeFileSync(
        path.join(rV3281Proj, 'src', 'FontUser.tsx'),
        `import { staticFile } from 'remotion';\nexport const F = { family: 'RareLead', publicPath: '${rareLeadPath}' };\nexport const U = staticFile('${rareLeadPath}');\nexport const S = { fontFamily: 'RareLead' };\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(rV3281Proj, 'src', 'data', 'timeline.ts'),
        [
          'export const FPS = 30;',
          `export const ${durKey} = 5;`,
          'export const CREDIT_DURATION_SEC = 3;',
          "export const SCENES = [{ id: 'act-1', startSec: 0, endSec: 3, title: '一' }];",
          `export const ${cuesKey} = [{ startSec: 0.2, endSec: 1.5, text: '龘' }];`,
        ].join('\n'),
        'utf8'
      );
      if (runGate1(rV3281Proj, { 'no-tsc': true }) !== 0) {
        throw new Error('Expected Gate 1 to include leading-slash /fonts/ assets in active cmap check');
      }
      fs.writeFileSync(
        path.join(rV3281Proj, 'src', 'data', 'timeline.ts'),
        [
          'export const FPS = 30;',
          `export const ${durKey} = 5;`,
          'export const CREDIT_DURATION_SEC = 3;',
          "export const SCENES = [{ id: 'act-1', startSec: 0, endSec: 3, title: '一' }];",
          `export const ${cuesKey} = [\n  { meta: { startSec: 0, endSec: 0.4, text: '龘' }, startSec: 0.2, endSec: 2.5, text: '龘' },\n  { startSec: 1.0, endSec: 3.0, text: '龘' },\n];`,
        ].join('\n'),
        'utf8'
      );
      if (runGate1(rV3281Proj, { 'no-tsc': true }) === 0) {
        throw new Error('Expected Gate 1 to detect overlap on cues containing nested startSec/endSec metadata');
      }

      // deliverables credit startFrame aligns with contentDurationSec after tailHold (5s -> frame 150, not act-1 end 90)
      fs.writeFileSync(
        path.join(rV3281Proj, 'src', 'data', 'timeline.ts'),
        [
          'export const FPS = 30;',
          `export const ${durKey} = 5;`,
          'export const CREDIT_DURATION_SEC = 3;',
          "export const SCENES = [{ id: 'act-1', startSec: 0, endSec: 3, title: '一' }];",
          `export const ${cuesKey} = [{ startSec: 0.2, endSec: 1.5, text: '龘' }];`,
        ].join('\n'),
        'utf8'
      );
      const delivRes = spawnSync(
        process.execPath,
        [process.argv[1], 'deliverables', '--comp', 'MainComposition', '--project', rV3281Proj, '--show-credit', 'true'],
        { encoding: 'utf8' }
      );
      if (delivRes.status !== 0) {
        throw new Error(`Expected deliverables to succeed, got:\n${delivRes.stderr}`);
      }
      const delivCsv = fs.readFileSync(path.join(rV3281Proj, 'out', 'deliverables', 'shot_sheet.csv'), 'utf8');
      if (!delivCsv.includes('credit,5,8,3,150,240,90,')) {
        throw new Error(`Expected credit row in shot_sheet.csv to start at frame 150 after tailHold, got:\n${delivCsv}`);
      }

      // preview --gl flag honored
      const prevGlRes = spawnSync(
        process.execPath,
        [process.argv[1], 'preview', 'MainComposition', '0-2', '--project', rV3281Proj, '--gl', 'swangle', '--dry-run'],
        { encoding: 'utf8' }
      );
      if (prevGlRes.status !== 0 || !prevGlRes.stdout.includes('--gl=swangle')) {
        throw new Error(`Expected preview --gl swangle to pass --gl=swangle, got:\n${prevGlRes.stdout}`);
      }

      // feedback --replay rejects external previewFile path traversal
      const rOutsideSecret = path.join(td, 'replay_outside_secret.txt');
      fs.writeFileSync(rOutsideSecret, 'SECRET_NO_COPY', 'utf8');
      fs.writeFileSync(
        getProjectChoicesPath(rV3281Proj),
        JSON.stringify({
          version: resolveRuntimePluginVersion(),
          revision: 1,
          current: { variant: 'A', showCredit: true },
          history: [],
          feedbackLog: [
            {
              timestamp: '2026-12-10T00:00:00Z',
              timecode: '00:01.0',
              note: 'traversal',
              compId: 'MainComposition',
              previewRange: '0-2',
              previewFile: path.relative(rV3281Proj, rOutsideSecret).replace(/\\/g, '/'),
            },
          ],
        }),
        'utf8'
      );
      const exfilTarget = path.join(rV3281Proj, 'out', 'should_not_copy.mp4');
      const replayTravRes = spawnSync(
        process.execPath,
        [process.argv[1], 'feedback', '--replay', '1', '--out', exfilTarget, '--project', rV3281Proj],
        { encoding: 'utf8' }
      );
      if (replayTravRes.status === 0 || fs.existsSync(exfilTarget)) {
        throw new Error('Expected feedback --replay to block outside-project previewFile path traversal');
      }

      // export-nle produces non-null descriptive invalidMedia when older completed master is superseded by newer failed render on another filename
      const nleSuperProj = path.join(td, 'proj_nle_superseded_fail');
      fs.mkdirSync(path.join(nleSuperProj, 'src', 'data'), { recursive: true });
      fs.mkdirSync(path.join(nleSuperProj, 'out'), { recursive: true });
      fs.writeFileSync(path.join(nleSuperProj, 'src', 'index.ts'), 'export const S = 1;\n', 'utf8');
      fs.writeFileSync(
        path.join(nleSuperProj, 'src', 'data', 'timeline.ts'),
        `export const FPS = 30;\nexport const ${durKey} = 2;\nexport const SCENES = [{ id: 'a', startSec: 0, endSec: 2 }];\nexport const ${cuesKey} = [];\n`,
        'utf8'
      );
      const supMf = resolveRenderManifest(nleSuperProj, 'MainComposition', {});
      const supOutMp4 = path.join(nleSuperProj, 'out', 'output.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=1920x1080:r=30:d=2',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '2',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', supOutMp4,
      ], { stdio: 'ignore' });
      fs.writeFileSync(
        path.join(nleSuperProj, 'out', '.master_render_state.json'),
        JSON.stringify({
          version: 1,
          outputs: {
            'output.mp4': {
              fileName: 'output.mp4',
              status: 'completed',
              renderRunId: 'run_old',
              compId: supMf.compId,
              entry: supMf.entry,
              entryHash: supMf.entryHash,
              assetHash: supMf.assetHash,
              propsHash: supMf.propsHash,
              width: supMf.width,
              height: supMf.height,
              fps: supMf.fps,
              durationInFrames: supMf.durationInFrames,
              sha256: sha256File(supOutMp4),
              updatedAtMs: 1000000,
            },
            'alt_failed.mp4': {
              fileName: 'alt_failed.mp4',
              status: 'failed',
              renderRunId: 'run_new_fail',
              compId: supMf.compId,
              entry: supMf.entry,
              entryHash: supMf.entryHash,
              assetHash: supMf.assetHash,
              propsHash: supMf.propsHash,
              updatedAtMs: 2000000,
            },
          },
        }),
        'utf8'
      );
      if (runExportNle('MainComposition', nleSuperProj, {}) !== 0) {
        throw new Error('Expected export-nle without --require-media to succeed with diagnostic invalidMedia');
      }
      const supNleMf = JSON.parse(fs.readFileSync(path.join(nleSuperProj, 'out', 'nle_relay', 'nle_relay_manifest.json'), 'utf8'));
      if (!Array.isArray(supNleMf.invalidMedia) || supNleMf.invalidMedia.length === 0 || supNleMf.invalidMedia.some((x) => typeof x !== 'string' || !x.trim())) {
        throw new Error(`Expected non-null descriptive invalidMedia strings, got: ${JSON.stringify(supNleMf.invalidMedia)}`);
      }
      // #1/#2/#3/#4a/#5/#6/#13 regressions
      const plusInfLn = parseAudioAnalysisOutput('loudnorm', 0, '{"input_i":"-14.0","input_tp":"+inf","input_lra":"2.0","input_thresh":"-24.0"}');
      const plusInfDec = evaluateAudioMetricsDecision(plusInfLn, null, {});
      if (!plusInfLn || plusInfDec.ok !== false || !String(plusInfDec.reason || '').includes('+inf')) {
        throw new Error(`Expected loudnorm input_tp=+inf to fail clipping guard, got: ${JSON.stringify(plusInfDec)}`);
      }
      const plusInfI = parseAudioAnalysisOutput('loudnorm', 0, '{"input_i":"+inf","input_tp":"-2.0","input_lra":"2.0","input_thresh":"-24.0"}');
      const plusInfIDec = evaluateAudioMetricsDecision(plusInfI, null, {});
      if (plusInfIDec.ok !== false || !String(plusInfIDec.reason || '').includes('+inf')) {
        throw new Error(`Expected loudnorm input_i=+inf to report +inf overflow (not silent), got: ${JSON.stringify(plusInfIDec)}`);
      }

      const slProj = path.join(td, 'proj_semicolonless_inline');
      fs.mkdirSync(path.join(slProj, 'src', 'data'), { recursive: true });
      fs.mkdirSync(path.join(slProj, 'src', 'shaders'), { recursive: true });
      fs.writeFileSync(path.join(slProj, 'src', 'index.ts'), 'export const S = 1;\n', 'utf8');
      fs.writeFileSync(
        path.join(slProj, 'src', 'data', 'timeline.ts'),
        [
          "export type VariantId = 'A' | 'B'",
          'export const FPS = 60',
          'export const WIDTH = 1080',
          'export const HEIGHT = 1920',
          `export const ${durKey} = 4`,
          'export const CREDIT_DURATION_SEC = 0',
          "export const SCENES = [{ id: 's1', startSec: 0, endSec: 4, title: '一' }]",
          `export const ${cuesKey}: Array<{ startSec: number; endSec: number; text: string }> = [`,
          "  { startSec: 1.5, endSec: 0.5, text: '倒挂' }",
          ']',
        ].join('\n') + '\n',
        'utf8'
      );
      const slMf = resolveRenderManifest(slProj, 'MainComposition', {});
      if (!slMf || slMf.fps !== 60 || slMf.width !== 1080 || slMf.durationInFrames !== 240 || slMf.scenes.length !== 1) {
        throw new Error(`Expected semicolonless type alias not to eat timeline.ts, got: ${JSON.stringify(slMf)}`);
      }
      if (runGate1(slProj, { 'no-tsc': true }) === 0) {
        throw new Error('Expected Gate 1 to catch inverted cue under Array<{...}> inline type annotation');
      }
      fs.writeFileSync(
        path.join(slProj, 'src', 'data', 'timeline.ts'),
        [
          'export const FPS = 60;',
          'export const WIDTH = 1080;',
          'export const HEIGHT = 1920;',
          `export const ${durKey} = 4;`,
          "export const SCENES = [{ id: 's1', startSec: 0, endSec: 4, title: '一' }];",
          `export const ${cuesKey}: Array<{ startSec: number; endSec: number; text: string }> = [{ startSec: 0.2, endSec: 1.5, text: '一' }];`,
        ].join('\n') + '\n',
        'utf8'
      );
      const glslTokenSelf = '#version ' + '300 es';
      fs.writeFileSync(
        path.join(slProj, 'src', 'shaders', 'Mix.ts'),
        [
          `export const SAFE_S = \`${glslTokenSelf}`,
          '#define ZERO (min(u_frame, 0))',
          'void main() { for (int i = ZERO; i < 32; i++) {} }`;',
          `export const UNSAFE_S = \`${glslTokenSelf}`,
          'float fbm3(vec3 p) { return p.x; }',
          'void main() { for (int i = 0; i < 40; i++) { fbm3(vec3(float(i))); } }`;',
        ].join('\n') + '\n',
        'utf8'
      );
      if (runGate1(slProj, { 'no-tsc': true, 'strict-angle': true }) === 0) {
        throw new Error('Expected Gate 1 --strict-angle to catch unguarded shader loop even when another shader in the same file has #define ZERO');
      }
      fs.writeFileSync(
        path.join(slProj, 'src', 'shaders', 'Mix.ts'),
        [
          `export const UNUSED_ZERO_S = \`${glslTokenSelf}`,
          '#define ZERO (min(u_frame, 0))',
          'void main() { for (int i = 0; i < 40; i++) {} }`;',
        ].join('\n') + '\n',
        'utf8'
      );
      if (runGate1(slProj, { 'no-tsc': true, 'strict-angle': true }) === 0) {
        throw new Error('Expected Gate 1 --strict-angle to catch loop initialized from 0 even when unused #define ZERO exists in the same shader');
      }
      for (const [badLabel, badBody] of [
        ['lte40', 'void main() { for (int i = 0; i <= 40; i++) {} }'],
        ['staticZeroMacro', '#define ZERO min(0, 0)\nvoid main() { for (int i = ZERO; i < 40; i++) {} }'],
        ['inlineConstMin', 'void main() { for (int i = min(int(0), 0); i < 40; i++) {} }'],
        ['constVarMin', 'const int K = 0;\n#define ZERO min(K, 0)\nvoid main() { for (int i = ZERO; i < 40; i++) {} }'],
        ['macroAliasMin', '#define K 0\n#define ZERO min(K, 0)\nvoid main() { for (int i = ZERO; i < 40; i++) {} }'],
        ['constUpperBound', 'const int STEPS = 40;\nvoid main() { for (int i = 0; i < STEPS; i++) {} }'],
        ['macroUpperBound', '#define STEPS 40\nvoid main() { for (int i = 0; i < STEPS; i++) {} }'],
        ['condParens', 'void main() { for (int i = 0; (i < 40); i++) {} }'],
        ['heavyFbmParens', 'float fbm3(vec3 p) { return p.x; }\nvoid main() { for (int i = 0; (i < 40); i++) { fbm3(vec3(float(i))); } }'],
        ['intDivStep', 'void main() { for (int i = 0; i < 20; i += 3 / 2) {} }'],
        ['scopeShadow', 'const int N = 20;\nint helper() { const int N = 1; return N; }\nvoid main() { for (int i = 0; i < N; i++) {} }'],
        ['defOrder', '#define K 40\nconst int N = K;\n#undef K\n#define K 1\nvoid main() { for (int i = 0; i < N; i++) {} }'],
        ['inactiveElse', '#if 0\nconst int N = 1;\n#else\nconst int N = 40;\n#endif\nvoid main() { for (int i = 0; i < N; i++) {} }'],
        ['constPrecision', 'const highp int N = 40;\nvoid main() { for (int i = 0; i < N; i++) {} }'],
        ['loopPrecision', 'void main() { for (highp int i = 0; i < 40; i++) {} }'],
        ['shiftBound', 'void main() { for (int i = 0; i < (1 << 5); i++) {} }'],
        ['versionLong', '#if __VERSION__ >= 300\n#define STEPS 24\n#else\n#define STEPS 3\n#endif\nvoid main() { for (int i = 0; i < STEPS; i++) {} }'],
        ['precHighLong', '#ifdef GL_FRAGMENT_PRECISION_HIGH\n#define STEPS 24\n#else\n#define STEPS 3\n#endif\nvoid main() { for (int i = 0; i < STEPS; i++) {} }'],
        ['funcMacroLong', '#define DOUBLE_IT(x) ((x)*2)\nvoid main() { for (int i = 0; i < DOUBLE_IT(12); i++) {} }'],
        ['funcMacroDefined', '#define TAPS(x) (x)\n#ifdef TAPS\n#define STEPS 24\n#else\n#define STEPS 3\n#endif\nvoid main() { for (int i = 0; i < STEPS; i++) {} }'],
        ['notEqualLong', 'void main() { for (int i = 0; i != 24; i++) {} }'],
        ['spacedPreIncLong', 'void main() { for (int i = 0; i < 24; ++ i) {} }'],
        ['ternaryLong', 'const bool HIGH = true; const int N = HIGH ? 24 : 3;\nvoid main() { for (int i = 0; i < N; i++) {} }'],
        ['constBuiltinSqrt', 'const int N = int(sqrt(576.0));\nvoid main() { for (int i = 0; i < N; i++) {} }'],
        ['chainedConstDecl', 'const int A = 12, B = A * 2;\nvoid main() { for (int i = 0; i < B; i++) {} }'],
      ]) {
        fs.writeFileSync(
          path.join(slProj, 'src', 'shaders', 'Mix.ts'),
          `export const BAD_${badLabel} = \`${glslTokenSelf}\n${badBody}\`;\n`,
          'utf8'
        );
        if (runGate1(slProj, { 'no-tsc': true, 'strict-angle': true }) === 0) {
          throw new Error(`Expected Gate 1 --strict-angle to reject ${badLabel}`);
        }
      }
      // Default mode (non-strict) heavy fbm3 version check
      fs.writeFileSync(
        path.join(slProj, 'src', 'shaders', 'Mix.ts'),
        `export const HEAVY_VER_LONG = \`${glslTokenSelf}\nfloat fbm3(vec3 p) { return dot(p, p); }\n#if __VERSION__ >= 300\n#define N 24\n#else\n#define N 3\n#endif\nvoid main() { for (int i = 0; i < N; i++) { fbm3(vec3(float(i))); } }\`;\n`,
        'utf8'
      );
      if (runGate1(slProj, { 'no-tsc': true }) === 0) {
        throw new Error('Expected Gate 1 default mode to catch heavy fbm3 #if __VERSION__ >= 300 loop');
      }
      fs.writeFileSync(
        path.join(slProj, 'src', 'shaders', 'Mix.ts'),
        `export const HEAVY_VER_SHORT = \`${glslTokenSelf}\nfloat fbm3(vec3 p) { return dot(p, p); }\n#if __VERSION__ >= 300\n#define N 3\n#else\n#define N 24\n#endif\nvoid main() { for (int i = 0; i < N; i++) { fbm3(vec3(float(i))); } }\`;\n`,
        'utf8'
      );
      if (runGate1(slProj, { 'no-tsc': true }) !== 0) {
        throw new Error('Expected Gate 1 default mode to allow short fbm3 #if __VERSION__ >= 300 loop');
      }
      for (const [goodLabel, goodBody] of [
        ['dynZeroLte40', '#define ZERO (min(u_frame, 0))\nvoid main() { for (int i = ZERO; i <= 40; i++) {} }'],
        ['shortStart39', 'void main() { for (int i = 39; i < 40; i++) {} }'],
        ['shortStep10', 'void main() { for (int i = 0; i < 40; i += 10) {} }'],
        ['updateParens', 'void main() { for (int i = 0; i < 40; i += (10)) {} }'],
        ['updateCast', 'void main() { for (int i = 0; i < 40; i += int(10)) {} }'],
        ['intDivBound', 'void main() { for (int i = 0; i < 39 / 2; i++) {} }'],
        ['macroTextExpand', '#define BASE 9+1\nvoid main() { for (int i = 0; i < 2 * BASE; i++) {} }'],
        ['andTightBound', 'void main() { for (int i = 0; i < 40 && i < 4; i++) {} }'],
        ['dynZeroConstBound', 'const int STEPS = 40;\n#define ZERO (min(u_frame, 0))\nvoid main() { for (int i = ZERO; i < STEPS; i++) {} }'],
        ['versionShort', '#if __VERSION__ >= 300\n#define STEPS 3\n#else\n#define STEPS 24\n#endif\nvoid main() { for (int i = 0; i < STEPS; i++) {} }'],
        ['octal19', 'void main() { for (int i = 0; i < 023; i++) {} }'],
        ['andNotEqual3', 'void main() { for (int i = 0; i < 24 && i != 3; i++) {} }'],
        ['spacedPreIncShort', 'void main() { for (int i = 22; i < 24; ++ i) {} }'],
      ]) {
        fs.writeFileSync(
          path.join(slProj, 'src', 'shaders', 'Mix.ts'),
          `export const GOOD_${goodLabel} = \`${glslTokenSelf}\n${goodBody}\`;\n`,
          'utf8'
        );
        if (runGate1(slProj, { 'no-tsc': true, 'strict-angle': true }) !== 0) {
          throw new Error(`Expected Gate 1 --strict-angle to allow ${goodLabel}`);
        }
      }
      const badPadPrev = spawnSync(process.execPath, [process.argv[1], 'preview', 'MainComposition', '--scene', 's1', '--pad', '--dry-run', '--project', slProj], { encoding: 'utf8' });
      const badScalePrev = spawnSync(process.execPath, [process.argv[1], 'preview', 'MainComposition', '0-1', '--scale', '--dry-run', '--project', slProj], { encoding: 'utf8' });
      if (badPadPrev.status === 0 || badScalePrev.status === 0) {
        throw new Error('Expected preview to reject bare boolean --pad / --scale flags');
      }

      if (testFfmpeg && testFfprobe) {
        const g4OutDir = path.join(slProj, 'out');
        fs.mkdirSync(g4OutDir, { recursive: true });
        const g4RepPath = path.join(g4OutDir, 'gate4_rep.json');
        const g4GoodMp4 = path.join(g4OutDir, 'g4_good.mp4');
        execFileSync(testFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=2', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', '-af', 'volume=-18dB', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', g4GoodMp4], { stdio: 'ignore' });
        if (runGate4(g4GoodMp4, slProj, { report: g4RepPath, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 0 || JSON.parse(fs.readFileSync(g4RepPath, 'utf8')).pass !== true) {
          throw new Error('Expected Gate 4 report to record pass=true on valid MP4');
        }
        if (runGate4(path.join(slProj, 'out', 'missing_g4.mp4'), slProj, { report: g4RepPath, 'ffprobe-bin': testFfprobe }) === 0 || JSON.parse(fs.readFileSync(g4RepPath, 'utf8')).pass !== false) {
          throw new Error('Expected Gate 4 early failure on missing file to overwrite report with pass=false');
        }
        // #1 follow-up: thrown errors from --from-manifest (corrupt project_choices.json / --fps nope) MUST also overwrite stale pass=true report
        if (runGate4(g4GoodMp4, slProj, { report: g4RepPath, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 0 || JSON.parse(fs.readFileSync(g4RepPath, 'utf8')).pass !== true) {
          throw new Error('Expected Gate 4 to restore pass=true report before thrown-error checks');
        }
        if (runGate4(g4GoodMp4, slProj, { 'from-manifest': true, fps: 'nope', report: g4RepPath, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0 || JSON.parse(fs.readFileSync(g4RepPath, 'utf8')).pass !== false) {
          throw new Error('Expected Gate 4 --from-manifest --fps nope error to overwrite stale pass=true report with pass=false');
        }
        if (runGate4(g4GoodMp4, slProj, { report: g4RepPath, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 0 || JSON.parse(fs.readFileSync(g4RepPath, 'utf8')).pass !== true) {
          throw new Error('Expected Gate 4 to restore pass=true report before corrupt choices check');
        }
        fs.writeFileSync(getProjectChoicesPath(slProj), '{corrupt choices json', 'utf8');
        if (runGate4(g4GoodMp4, slProj, { 'from-manifest': true, report: g4RepPath, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0 || JSON.parse(fs.readFileSync(g4RepPath, 'utf8')).pass !== false) {
          throw new Error('Expected Gate 4 --from-manifest with corrupt project_choices.json to overwrite stale pass=true report with pass=false');
        }
        fs.unlinkSync(getProjectChoicesPath(slProj));

        // #3: export-nle remixGainDb propagation, path traversal block, corrupt manifest block, case-insensitive fallback, video hasAudio="0"
        const nleStemProj = path.join(td, 'proj_nle_stems_v2');
        fs.mkdirSync(path.join(nleStemProj, 'src', 'data'), { recursive: true });
        fs.mkdirSync(path.join(nleStemProj, 'out', 'stems'), { recursive: true });
        fs.writeFileSync(path.join(nleStemProj, 'src', 'index.ts'), 'export const S = 1;\n', 'utf8');
        fs.writeFileSync(
          path.join(nleStemProj, 'src', 'data', 'timeline.ts'),
          `export const FPS = 30;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const ${durKey} = 2;\nexport const SCENES = [{ id: 's1', startSec: 0, endSec: 2 }];\n`,
          'utf8'
        );
        const mutedVid = path.join(nleStemProj, 'out', 'video_only.mp4');
        execFileSync(testFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', mutedVid], { stdio: 'ignore' });
        const stWav = path.join(nleStemProj, 'out', 'stems', 'music.wav');
        execFileSync(testFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', '-ac', '2', '-ar', '48000', stWav], { stdio: 'ignore' });
        fs.writeFileSync(path.join(nleStemProj, 'out', 'stems', 'stems_manifest.json'), JSON.stringify({ remixGainDb: 4.5, stems: { music: { file: 'music.wav', gainDb: 0 } } }), 'utf8');
        if (runExportNle('MainComposition', nleStemProj, { 'out-dir': path.join(nleStemProj, 'out', 'nle_gain'), master: mutedVid, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
          throw new Error('Expected export-nle with remixGainDb manifest to succeed');
        }
        const gainXml = fs.readFileSync(path.join(nleStemProj, 'out', 'nle_gain', 'timeline.fcpxml'), 'utf8');
        if (!gainXml.includes('amount="4.5dB"') || !gainXml.includes('hasAudio="0"')) {
          throw new Error(`Expected FCPXML stem adjust-volume 4.5dB and video-only hasAudio="0":\n${gainXml}`);
        }
        fs.copyFileSync(stWav, path.join(nleStemProj, 'outside.wav'));
        fs.writeFileSync(path.join(nleStemProj, 'out', 'stems', 'stems_manifest.json'), JSON.stringify({ stems: { leak: { file: '../../outside.wav' } } }), 'utf8');
        if (runExportNle('MainComposition', nleStemProj, { 'out-dir': path.join(nleStemProj, 'out', 'nle_trav'), master: mutedVid, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error('Expected export-nle --require-media to block ../ stem path traversal');
        }
        fs.writeFileSync(path.join(nleStemProj, 'out', 'stems', 'stems_manifest.json'), '{corrupt', 'utf8');
        if (runExportNle('MainComposition', nleStemProj, { 'out-dir': path.join(nleStemProj, 'out', 'nle_corrupt'), master: mutedVid, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error('Expected export-nle --require-media to block corrupt stems_manifest.json');
        }
        fs.writeFileSync(path.join(nleStemProj, 'out', 'stems', 'stems_manifest.json'), 'null', 'utf8');
        if (runExportNle('MainComposition', nleStemProj, { 'out-dir': path.join(nleStemProj, 'out', 'nle_null_manifest'), master: mutedVid, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error('Expected export-nle --require-media to block JSON null stems_manifest.json');
        }
        fs.unlinkSync(path.join(nleStemProj, 'out', 'stems', 'stems_manifest.json'));
        fs.unlinkSync(stWav);
        fs.copyFileSync(path.join(nleStemProj, 'outside.wav'), path.join(nleStemProj, 'out', 'stems', 'Master_Mix.wav'));
        fs.copyFileSync(path.join(nleStemProj, 'outside.wav'), path.join(nleStemProj, 'out', 'stems', 'MUSIC.WAV'));
        if (runExportNle('MainComposition', nleStemProj, { 'out-dir': path.join(nleStemProj, 'out', 'nle_case'), master: mutedVid, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0) {
          throw new Error('Expected export-nle case-insensitive fallback scan to pass');
        }
        const caseMeta = JSON.parse(fs.readFileSync(path.join(nleStemProj, 'out', 'nle_case', 'nle_relay_manifest.json'), 'utf8'));
        if (caseMeta.audioStems.some((s) => /master_mix/i.test(s.role)) || !caseMeta.audioStems.some((s) => s.role === 'MUSIC')) {
          throw new Error(`Expected case-insensitive fallback to skip Master_Mix.wav and keep MUSIC.WAV, got: ${JSON.stringify(caseMeta.audioStems)}`);
        }

        // #01 nested dist/build/out inside public/ and src/ must NOT be skipped in computeProjectAssetHash
        const nestedDistDir = path.join(nleStemProj, 'public', 'art', 'dist');
        const nestedBuildDir = path.join(nleStemProj, 'src', 'build');
        fs.mkdirSync(nestedDistDir, { recursive: true });
        fs.mkdirSync(nestedBuildDir, { recursive: true });
        fs.writeFileSync(path.join(nestedDistDir, 'cover.bin'), 'nested-red', 'utf8');
        fs.writeFileSync(path.join(nestedBuildDir, 'palette.ts'), 'export const PAL = "red";\n', 'utf8');
        fs.writeFileSync(path.join(nleStemProj, 'src', 'index.ts'), 'export { PAL } from "./build/palette";\n', 'utf8');
        const nh1 = computeProjectAssetHash(nleStemProj, 'src/index.ts');
        fs.writeFileSync(path.join(nestedDistDir, 'cover.bin'), 'nested-blue', 'utf8');
        const nh2 = computeProjectAssetHash(nleStemProj, 'src/index.ts');
        fs.writeFileSync(path.join(nestedBuildDir, 'palette.ts'), 'export const PAL = "blue";\n', 'utf8');
        const nh3 = computeProjectAssetHash(nleStemProj, 'src/index.ts');
        if (nh1 === nh2 || nh2 === nh3) {
          throw new Error(`Expected nested public/art/dist and src/build changes to invalidate projectAssetHash (${nh1} -> ${nh2} -> ${nh3})`);
        }

        // #02 Gate 4 must reject 1s audio/video start_time desync (even when audio dur == video dur), and allow only with --allow-audio-offset
        const desyncMp4 = path.join(nleStemProj, 'out', 'desync_1s.mp4');
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=2',
          '-itsoffset', '1.0',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
          '-af', 'volume=-18dB',
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
          desyncMp4,
        ], { stdio: 'ignore' });
        const desyncRep = path.join(nleStemProj, 'out', 'desync_rep.json');
        if (runGate4(desyncMp4, nleStemProj, { report: desyncRep, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error('Expected Gate 4 to reject 1s delayed audio stream even when its duration matches video');
        }
        const desyncJson = JSON.parse(fs.readFileSync(desyncRep, 'utf8'));
        if (desyncJson.pass !== false || !(Math.abs(desyncJson.audio?.startOffsetSec || 0) > 0.5)) {
          throw new Error(`Expected desync report pass=false & |startOffsetSec|>0.5, got: ${JSON.stringify(desyncJson.audio)}`);
        }

        // #04 Gate 4 must NOT attribute container PCM audio bitrate to low-bitrate video stream
        const lowVidMkv = path.join(nleStemProj, 'out', 'lowvid_hi_pcm.mkv');
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30:d=2',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
          '-af', 'volume=-18dB',
          '-c:v', 'libx264', '-b:v', '10k', '-maxrate', '10k', '-bufsize', '10k', '-pix_fmt', 'yuv420p',
          '-c:a', 'pcm_s24le',
          lowVidMkv,
        ], { stdio: 'ignore' });
        const brRep = path.join(nleStemProj, 'out', 'mkv_br_rep.json');
        if (runGate4(lowVidMkv, nleStemProj, { 'min-bitrate-mbps': '1', report: brRep, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error('Expected Gate 4 --min-bitrate-mbps 1 to reject low-bitrate MKV video even with 2.3 Mbps PCM audio');
        }
        const brJson = JSON.parse(fs.readFileSync(brRep, 'utf8'));
        if (!(typeof brJson.video?.bitrateMbps === 'number' && brJson.video.bitrateMbps < 0.5)) {
          throw new Error(`Expected MKV video bitrateMbps < 0.5 Mbps (measured packet bitrate), got: ${JSON.stringify(brJson.video)}`);
        }

        // #07 EDL must reflect embedded video audio (B when kept, V when muted or video-only)
        const avMaster2s = path.join(nleStemProj, 'out', 'av_master_2s.mp4');
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'color=c=green:s=160x90:r=30:d=2',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
          '-af', 'volume=-18dB',
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
          avMaster2s,
        ], { stdio: 'ignore' });
        const nleEdlMuteDir = path.join(nleStemProj, 'out', 'nle_edl_mute');
        const nleEdlKeepDir = path.join(nleStemProj, 'out', 'nle_edl_keep');
        if (runExportNle('MainComposition', nleStemProj, { 'out-dir': nleEdlMuteDir, master: avMaster2s, 'require-media': true, 'ffprobe-bin': testFfprobe }) !== 0 ||
            runExportNle('MainComposition', nleStemProj, { 'out-dir': nleEdlKeepDir, master: avMaster2s, 'require-media': true, 'keep-video-audio': true, 'ffprobe-bin': testFfprobe }) !== 0) {
          throw new Error('Expected EDL mute & keep-video-audio export-nle runs to succeed');
        }
        const edlMuteText = fs.readFileSync(path.join(nleEdlMuteDir, 'timeline.edl'), 'utf8');
        const edlKeepText = fs.readFileSync(path.join(nleEdlKeepDir, 'timeline.edl'), 'utf8');
        if (!/^\d{3}\s+\S+\s+V\s+C\s+/m.test(edlMuteText) || !/^\d{3}\s+\S+\s+B\s+C\s+/m.test(edlKeepText) || edlMuteText === edlKeepText) {
          throw new Error(`Expected EDL mute vs --keep-video-audio to emit V vs B tracks:\nMUTE:\n${edlMuteText}\nKEEP:\n${edlKeepText}`);
        }

        // #08 VFR source with matching average FPS & duration must fail export-nle --require-media while true CFR passes
        const vfrSeg1 = path.join(nleStemProj, 'out', 'vfr_p1.mp4');
        const vfrSeg2 = path.join(nleStemProj, 'out', 'vfr_p2.mp4');
        const vfrMaster = path.join(nleStemProj, 'out', 'vfr_master.mp4');
        execFileSync(testFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=60:d=0.5', '-frames:v', '30', '-video_track_timescale', '90000', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', vfrSeg1], { stdio: 'ignore' });
        execFileSync(testFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=20:d=1.5', '-frames:v', '30', '-video_track_timescale', '90000', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', vfrSeg2], { stdio: 'ignore' });
        const concatTxt = path.join(nleStemProj, 'out', 'vfr_concat.txt');
        fs.writeFileSync(concatTxt, `file '${vfrSeg1.replace(/\\/g, '/')}'\nfile '${vfrSeg2.replace(/\\/g, '/')}'\n`, 'utf8');
        execFileSync(testFfmpeg, ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', concatTxt, '-c', 'copy', vfrMaster], { stdio: 'ignore' });
        if (runExportNle('MainComposition', nleStemProj, { 'out-dir': path.join(nleStemProj, 'out', 'nle_vfr'), master: vfrMaster, 'require-media': true, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error('Expected export-nle --require-media to reject VFR master with 60/20fps switch');
        }

        // #03 boolean flags validation: invalid --allow-audio-offset=flase/garbage/'' must fail (NOT silently truthy) in CLI & API
        const g4BoolRep = path.join(nleStemProj, 'out', 'bool_flag_rep.json');
        const syncGoodMp4 = avMaster2s;
        if (runGate4(syncGoodMp4, nleStemProj, { report: g4BoolRep, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 0 || JSON.parse(fs.readFileSync(g4BoolRep, 'utf8')).pass !== true) {
          throw new Error('Expected baseline Gate 4 report to pass before invalid boolean flag check');
        }
        const offset279Mp4 = path.join(nleStemProj, 'out', 'offset_0279s.mp4');
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=2',
          '-itsoffset', '0.28',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.72',
          '-af', 'volume=-18dB', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', offset279Mp4,
        ], { stdio: 'ignore' });
        for (const badVal of ['flase', 'garbage', '']) {
          const parsedBad = parseArgs(['gate4', offset279Mp4, `--allow-audio-offset=${badVal}`, '--allow-short-audio', '--project', nleStemProj, '--report', g4BoolRep]);
          if (runGate4(parsedBad.pos[1], nleStemProj, { ...parsedBad.flags, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0) {
            throw new Error(`Expected Gate 4 --allow-audio-offset=${badVal} to fail rather than pass`);
          }
          if (JSON.parse(fs.readFileSync(g4BoolRep, 'utf8')).pass !== false) {
            throw new Error(`Expected Gate 4 --allow-audio-offset=${badVal} to overwrite stale pass=true report with pass=false`);
          }
          if (runGate4(syncGoodMp4, nleStemProj, { ...parsedBad.flags, report: g4BoolRep, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0 ||
              JSON.parse(fs.readFileSync(g4BoolRep, 'utf8')).pass !== false) {
            throw new Error(`Expected spread flags with --allow-audio-offset=${badVal} to fail even on valid synced video`);
          }
          const nleCliBad = spawnSync(
            process.execPath,
            [process.argv[1], 'export-nle', 'MainComposition', '--project', nleStemProj, '--master', offset279Mp4, '--require-media', '--allow-short-audio', `--allow-audio-offset=${badVal}`, '--out-dir', path.join(nleStemProj, 'out', 'nle_bad_bool'), '--ffprobe-bin', testFfprobe],
            { encoding: 'utf8' }
          );
          if (nleCliBad.status === 0) {
            throw new Error(`Expected CLI export-nle --allow-audio-offset=${badVal} to fail`);
          }
        }
        const g4SpaceBad = spawnSync(
          process.execPath,
          [process.argv[1], 'gate4', syncGoodMp4, '--project', nleStemProj, '--report', g4BoolRep, '--allow-audio-offset', 'flase', '--ffmpeg-bin', testFfmpeg, '--ffprobe-bin', testFfprobe],
          { encoding: 'utf8' }
        );
        if (g4SpaceBad.status === 0 || JSON.parse(fs.readFileSync(g4BoolRep, 'utf8')).pass !== false) {
          throw new Error('Expected space-separated gate4 --allow-audio-offset flase to fail and overwrite report pass=false');
        }
        const nleSpaceBad = spawnSync(
          process.execPath,
          [process.argv[1], 'export-nle', 'MainComposition', '--project', nleStemProj, '--master', syncGoodMp4, '--require-media', '--allow-audio-offset', 'flase', '--out-dir', path.join(nleStemProj, 'out', 'nle_space_bad'), '--ffprobe-bin', testFfprobe],
          { encoding: 'utf8' }
        );
        if (nleSpaceBad.status === 0) {
          throw new Error('Expected space-separated export-nle --allow-audio-offset flase to fail');
        }
        const selfTestBadEq = spawnSync(process.execPath, [process.argv[1], '--self-test=flase'], { encoding: 'utf8' });
        if (selfTestBadEq.status === 0) {
          throw new Error('Expected --self-test=flase to exit non-zero');
        }
        for (const denyFlags of [{ 'allow-short-audio': true }, { 'allow-short-audio': true, 'allow-audio-offset': false }]) {
          if (runGate4(offset279Mp4, nleStemProj, { ...denyFlags, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0) {
            throw new Error(`Expected Gate 4 to reject 0.28s offset with ${JSON.stringify(denyFlags)}`);
          }
          if (runExportNle('MainComposition', nleStemProj, { ...denyFlags, master: offset279Mp4, 'require-media': true, 'out-dir': path.join(nleStemProj, 'out', 'nle_off_deny'), 'ffprobe-bin': testFfprobe }) === 0) {
            throw new Error(`Expected export-nle to reject 0.28s offset with ${JSON.stringify(denyFlags)}`);
          }
        }
        if (runGate4(offset279Mp4, nleStemProj, { 'allow-short-audio': true, 'allow-audio-offset': true, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 0 ||
            runExportNle('MainComposition', nleStemProj, { 'allow-short-audio': true, 'allow-audio-offset': true, master: offset279Mp4, 'require-media': true, 'out-dir': path.join(nleStemProj, 'out', 'nle_off_allow'), 'ffprobe-bin': testFfprobe }) !== 0) {
          throw new Error('Expected explicit --allow-audio-offset=true to allow 0.28s offset across Gate 4 and export-nle');
        }
        const badHotParsed = parseArgs(['gate4', syncGoodMp4, '--allow-hot-audio=flase']);
        if (validateBooleanFlags(badHotParsed.flags).ok !== false) {
          throw new Error('Expected validateBooleanFlags to reject --allow-hot-audio=flase');
        }

        // Strict numeric Gate 4 flags, space-separated offending blame, and video-only export-nle symmetry
        const hot04Mp4 = path.join(nleStemProj, 'out', 'hot_04dbtp.mp4');
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=2',
          '-f', 'lavfi', '-i', 'sine=frequency=997:sample_rate=48000:duration=2',
          '-af', 'volume=+17.6dB', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest', hot04Mp4,
        ], { stdio: 'ignore' });
        if (runGate4(hot04Mp4, nleStemProj, { 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0 ||
            runGate4(hot04Mp4, nleStemProj, { 'max-true-peak-dbtp': '', 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0 ||
            runGate4(hot04Mp4, nleStemProj, { 'max-true-peak-dbtp': '   ', 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error('Expected Gate 4 to reject ~ -0.4 dBTP audio under default and empty/whitespace --max-true-peak-dbtp');
        }
        for (const badNumFlags of [
          { 'allow-hot-audio': true, 'expected-width': '' },
          { 'allow-hot-audio': true, 'expected-height': '' },
          { 'allow-hot-audio': true, 'expected-frames': '' },
          { 'allow-hot-audio': true, 'expected-frames': 'abc' },
          { 'allow-hot-audio': true, 'min-bitrate-mbps': '' },
          { 'allow-hot-audio': true, 'min-bitrate-mbps': true },
        ]) {
          if (runGate4(syncGoodMp4, nleStemProj, { ...badNumFlags, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0) {
            throw new Error(`Expected Gate 4 to reject invalid numeric flag: ${JSON.stringify(badNumFlags)}`);
          }
        }
        const g4BlameRes = spawnSync(
          process.execPath,
          [process.argv[1], 'gate4', '--allow-short-audio', syncGoodMp4, '--project', nleStemProj, '--allow-audio-offset', 'flase', '--ffmpeg-bin', testFfmpeg, '--ffprobe-bin', testFfprobe],
          { encoding: 'utf8' }
        );
        if (g4BlameRes.status === 0 || !String(g4BlameRes.stderr || '').includes('--allow-audio-offset')) {
          throw new Error(`Expected space-separated boolean error to blame '--allow-audio-offset', got: ${g4BlameRes.stderr}`);
        }
        const silentVideoOnlyMp4 = path.join(nleStemProj, 'out', 'silent_video_only.mp4');
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30:d=2',
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', silentVideoOnlyMp4,
        ], { stdio: 'ignore' });
        const nleSilentDir = path.join(nleStemProj, 'out', 'nle_silent_master');
        if (runExportNle('MainComposition', nleStemProj, { master: silentVideoOnlyMp4, 'require-media': true, 'out-dir': nleSilentDir, 'ffprobe-bin': testFfprobe }) !== 0) {
          throw new Error('Expected export-nle with video-only master and stems to succeed');
        }
        const silentNleXml = fs.readFileSync(path.join(nleSilentDir, 'timeline.fcpxml'), 'utf8');
        if (!silentNleXml.includes('hasAudio="0"') || silentNleXml.includes('amount="-96dB"')) {
          throw new Error('Expected video-only master export-nle to emit hasAudio="0" without redundant -96dB mute');
        }
        const silentNleMf = JSON.parse(fs.readFileSync(path.join(nleSilentDir, 'nle_relay_manifest.json'), 'utf8'));
        if (silentNleMf.videoHasAudio !== false || silentNleMf.videoAudioMuted !== false) {
          throw new Error(`Expected silent master NLE manifest videoHasAudio=false & videoAudioMuted=false, got ${JSON.stringify({ videoHasAudio: silentNleMf.videoHasAudio, videoAudioMuted: silentNleMf.videoAudioMuted })}`);
        }

        // #1: Gate 4 empty --from-manifest= and bare/empty --report must fail without false pass
        const emptyMfRep = path.join(nleStemProj, 'out', 'empty_mf_rep.json');
        const g4EmptyMf = spawnSync(
          process.execPath,
          [process.argv[1], 'gate4', syncGoodMp4, '--project', nleStemProj, '--from-manifest=', '--report', emptyMfRep, '--ffmpeg-bin', testFfmpeg, '--ffprobe-bin', testFfprobe],
          { encoding: 'utf8' }
        );
        if (g4EmptyMf.status === 0 || !fs.existsSync(emptyMfRep) || JSON.parse(fs.readFileSync(emptyMfRep, 'utf8')).pass !== false) {
          throw new Error('Expected gate4 --from-manifest= to fail and write pass=false report');
        }
        if (runGate4(syncGoodMp4, nleStemProj, { report: '', 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0 ||
            runGate4(syncGoodMp4, nleStemProj, { report: true, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) === 0) {
          throw new Error('Expected gate4 --report= and bare --report to fail');
        }

        // #2 & #3: render-segments --patch-from must reject VFR source, invalid --invalidate-transitions, and 0-hit boundary
        let patchVfrRejected = false;
        try {
          extractPatchSegmentsFromMp4({
            patchFromPath: vfrMaster,
            extractSegs: [{ id: 'act-1', fileName: 'seg_01_act-1.mp4', segFile: path.join(nleStemProj, 'out', 'vfr_patch_seg1.mp4'), startFrame: 0, endFrame: 29 }],
            manifest: { width: 160, height: 90, fps: 30 },
            ffmpeg: testFfmpeg,
            ffprobe: testFfprobe,
            mutedSegments: true,
          });
        } catch (err) {
          patchVfrRejected = /VFR|fps mismatch/i.test(err?.message || '');
        }
        if (!patchVfrRejected) {
          throw new Error('Expected extractPatchSegmentsFromMp4 to reject VFR --patch-from source');
        }
        for (const badInvArgs of [
          ['--invalidate-transitions=garbage'],
          ['--invalidate-transitions='],
          ['--invalidate-transitions'],
          ['--invalidate-transitions=99'],
        ]) {
          const rsBadInv = spawnSync(
            process.execPath,
            [process.argv[1], 'render-segments', 'MainComposition', '--project', nleStemProj, '--patch-from', syncGoodMp4, ...badInvArgs],
            { encoding: 'utf8' }
          );
          if (rsBadInv.status === 0) {
            throw new Error(`Expected render-segments --patch-from ${badInvArgs.join(' ')} to fail`);
          }
        }

        // #4a: verifyWavBinaryIntegrityNode rejects WAVE_FORMAT_EXTENSIBLE cbSize overflow / invalid validBits and 17-byte fmt
        const badWavDir = path.join(nleStemProj, 'out', 'bad_wav_sym');
        fs.mkdirSync(badWavDir, { recursive: true });
        const buildRawWav = ({ fmtSize, audioFormat, channels = 2, sr = 48000, bits = 16, cbSize = 0, validBits = 16, frames = 480 }) => {
          const blockAlign = channels * (bits / 8);
          const dataSize = frames * blockAlign;
          const fmtBuf = Buffer.alloc(fmtSize);
          fmtBuf.writeUInt16LE(audioFormat, 0);
          fmtBuf.writeUInt16LE(channels, 2);
          fmtBuf.writeUInt32LE(sr, 4);
          fmtBuf.writeUInt32LE(sr * blockAlign, 8);
          fmtBuf.writeUInt16LE(blockAlign, 12);
          fmtBuf.writeUInt16LE(bits, 14);
          if (fmtSize >= 18) fmtBuf.writeUInt16LE(cbSize, 16);
          if (audioFormat === 0xfffe && fmtSize >= 40) {
            fmtBuf.writeUInt16LE(validBits, 18);
            fmtBuf.writeUInt32LE(3, 20);
            fmtBuf.writeUInt16LE(1, 24);
            Buffer.from('000000001000800000aa00389b71', 'hex').copy(fmtBuf, 26);
          }
          const padFmt = fmtSize % 2;
          const out = Buffer.alloc(12 + 8 + fmtSize + padFmt + 8 + dataSize);
          out.write('RIFF', 0, 'ascii');
          out.writeUInt32LE(4 + 8 + fmtSize + padFmt + 8 + dataSize, 4);
          out.write('WAVE', 8, 'ascii');
          out.write('fmt ', 12, 'ascii');
          out.writeUInt32LE(fmtSize, 16);
          fmtBuf.copy(out, 20);
          const dataPos = 20 + fmtSize + padFmt;
          out.write('data', dataPos, 'ascii');
          out.writeUInt32LE(dataSize, dataPos + 4);
          return out;
        };
        const wavExtBad = path.join(badWavDir, 'ext_bad.wav');
        const wavFmt17Bad = path.join(badWavDir, 'fmt17_bad.wav');
        fs.writeFileSync(wavExtBad, buildRawWav({ fmtSize: 40, audioFormat: 0xfffe, cbSize: 40, validBits: 33 }));
        fs.writeFileSync(wavFmt17Bad, buildRawWav({ fmtSize: 17, audioFormat: 1 }));
        if (verifyWavBinaryIntegrityNode(wavExtBad).ok || verifyWavBinaryIntegrityNode(wavFmt17Bad).ok) {
          throw new Error('Expected verifyWavBinaryIntegrityNode to reject malformed extensible cbSize/validBits and 17-byte fmt');
        }

        // #01: Gate 4 --report colliding with input media must exit 1 without overwriting input video
        const g4CollideBeforeSha = sha256File(syncGoodMp4);
        if (runGate4(syncGoodMp4, nleStemProj, { report: syncGoodMp4, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 1) {
          throw new Error('Expected Gate 4 to block when --report collides with pass input video');
        }
        if (sha256File(syncGoodMp4) !== g4CollideBeforeSha) {
          throw new Error('Expected Gate 4 --report collision guard not to overwrite pass input video');
        }
        const dotSameVideo = path.join(nleStemProj, 'out', '.', path.basename(hot04Mp4));
        const g4FailCollideSha = sha256File(hot04Mp4);
        if (!isSameTargetFilePath(hot04Mp4, dotSameVideo) ||
            runGate4(hot04Mp4, nleStemProj, { report: dotSameVideo, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 1 ||
            sha256File(hot04Mp4) !== g4FailCollideSha) {
          throw new Error('Expected failing Gate 4 branch to refuse overwriting input video via normalized --report path');
        }

        // #03: Corrupt/truncated external WAV rejected while intact short WAV allowed via apad
        const wavShortGood = path.join(badWavDir, 'short_good_05s.wav');
        const wavFullGood = path.join(badWavDir, 'full_good_2s.wav');
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=523:sample_rate=48000:duration=0.5',
          '-af', 'volume=-12dB', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', wavShortGood,
        ], { stdio: 'ignore' });
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=523:sample_rate=48000:duration=2',
          '-af', 'volume=-12dB', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', wavFullGood,
        ], { stdio: 'ignore' });
        const fullWavBuf = fs.readFileSync(wavFullGood);
        const wavTruncAligned = path.join(badWavDir, 'trunc_aligned.wav');
        const wavTruncOdd = path.join(badWavDir, 'trunc_odd.wav');
        fs.writeFileSync(wavTruncAligned, fullWavBuf.subarray(0, fullWavBuf.length - 4));
        fs.writeFileSync(wavTruncOdd, fullWavBuf.subarray(0, fullWavBuf.length - 3));
        if (!validateExternalAudioSource(wavShortGood, { ffmpeg: testFfmpeg, ffprobe: testFfprobe }).ok) {
          throw new Error('Expected intact short WAV (0.5s) to pass external audio validation for apad muxing');
        }
        if (validateExternalAudioSource(wavTruncAligned, { ffmpeg: testFfmpeg, ffprobe: testFfprobe }).ok ||
            validateExternalAudioSource(wavTruncOdd, { ffmpeg: testFfmpeg, ffprobe: testFfprobe }).ok) {
          throw new Error('Expected truncated WAV files (aligned and unaligned) to fail external audio validation');
        }
        let badMuxRejected = false;
        try {
          assembleSegmentOutput({
            plan: [{ id: 's0', startFrame: 0, endFrame: 59, frameCount: 60, segFile: silentVideoOnlyMp4 }],
            manifest: { width: 160, height: 90, fps: 30, durationInFrames: 60 },
            segmentProbes: [{ audio: null }],
            segmentSources: [{ file: silentVideoOnlyMp4 }],
            ffmpeg: testFfmpeg,
            ffprobe: testFfprobe,
            finalOut: path.join(badWavDir, 'mux_should_fail.mp4'),
            audioMuxPath: wavTruncAligned,
            bitrate: '2M',
            audioBitrate: '192k',
            mutedSegments: true,
          });
        } catch {
          badMuxRejected = true;
        }
        const goodMuxOut = path.join(badWavDir, 'mux_short_wav_ok.mp4');
        assembleSegmentOutput({
          plan: [{ id: 's0', startFrame: 0, endFrame: 59, frameCount: 60, segFile: silentVideoOnlyMp4 }],
          manifest: { width: 160, height: 90, fps: 30, durationInFrames: 60 },
          segmentProbes: [{ audio: null }],
          segmentSources: [{ file: silentVideoOnlyMp4 }],
          ffmpeg: testFfmpeg,
          ffprobe: testFfprobe,
          finalOut: goodMuxOut,
          audioMuxPath: wavShortGood,
          bitrate: '2M',
          audioBitrate: '192k',
          mutedSegments: true,
        });
        if (!badMuxRejected || runGate4(goodMuxOut, nleStemProj, { 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 0) {
          throw new Error('Expected assembleSegmentOutput to block truncated WAV and allow intact short WAV via apad');
        }

        // #04: MKV short secondary audio track & MP4/MKV middle audio gap must fail Gate 4 and export-nle unless --allow-short-audio
        const dualShortMkv = path.join(nleStemProj, 'out', 'dual_short_sec.mkv');
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=2',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
          '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=0.6',
          '-filter_complex', '[1:a]volume=-12dB[a0];[2:a]volume=-12dB[a1]',
          '-map', '0:v:0', '-map', '[a0]', '-map', '[a1]',
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', dualShortMkv,
        ], { stdio: 'ignore' });
        const singleGapMp4 = path.join(nleStemProj, 'out', 'single_gap_audio.mp4');
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=2',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
          '-map', '0:v:0', '-map', '1:a:0',
          '-af', "volume=-12dB,aselect='not(between(t,0.48,1.56))'",
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', singleGapMp4,
        ], { stdio: 'ignore' });
        if (runGate4(dualShortMkv, nleStemProj, { 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 1 ||
            runExportNle('MainComposition', nleStemProj, { master: dualShortMkv, 'require-media': true, 'out-dir': path.join(nleStemProj, 'out', 'nle_dual_short'), 'ffprobe-bin': testFfprobe }) !== 1 ||
            runGate4(dualShortMkv, nleStemProj, { 'allow-short-audio': true, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 0 ||
            runExportNle('MainComposition', nleStemProj, { master: dualShortMkv, 'allow-short-audio': true, 'require-media': true, 'out-dir': path.join(nleStemProj, 'out', 'nle_dual_allow'), 'ffprobe-bin': testFfprobe }) !== 0) {
          throw new Error('Expected MKV short secondary audio track to fail Gate 4 and export-nle by default and pass with --allow-short-audio');
        }
        if (runGate4(singleGapMp4, nleStemProj, { 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 1 ||
            runExportNle('MainComposition', nleStemProj, { master: singleGapMp4, 'require-media': true, 'out-dir': path.join(nleStemProj, 'out', 'nle_gap_deny'), 'ffprobe-bin': testFfprobe }) !== 1 ||
            runGate4(singleGapMp4, nleStemProj, { 'allow-short-audio': true, 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 0) {
          throw new Error('Expected middle audio gap MP4 to fail Gate 4 and export-nle by default and pass with --allow-short-audio');
        }

        // #14: --allow-vfr preserves real VFR drift in report JSON and uses real timestamp span / avgFps for duration
        const vfr60f2sMp4 = path.join(nleStemProj, 'out', 'vfr_60f_2s.mp4');
        execFileSync(testFfmpeg, [
          '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=2',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
          '-vf', "setpts='if(lt(N,30),N*0.02/TB,(0.60+(N-30)*0.046667)/TB)'",
          '-af', 'volume=-12dB',
          '-fps_mode', 'vfr', '-video_track_timescale', '90000',
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', vfr60f2sMp4,
        ], { stdio: 'ignore' });
        const vfrRepAllow = path.join(nleStemProj, 'out', 'vfr_allow_rep.json');
        const vfrCliAllow = spawnSync(
          process.execPath,
          [process.argv[1], 'gate4', vfr60f2sMp4, '--project', nleStemProj, '--allow-vfr', '--report', vfrRepAllow, '--ffmpeg-bin', testFfmpeg, '--ffprobe-bin', testFfprobe],
          { encoding: 'utf8' }
        );
        const vfrAllowJson = fs.existsSync(vfrRepAllow) ? JSON.parse(fs.readFileSync(vfrRepAllow, 'utf8')) : null;
        if (vfrCliAllow.status !== 0 ||
            String(vfrCliAllow.stderr || '').includes('Variable frame rate (VFR)') ||
            !vfrAllowJson ||
            vfrAllowJson.pass !== true ||
            vfrAllowJson.video?.isVfr !== true ||
            !(Number(vfrAllowJson.video?.vfrMaxDriftSec) > 0.1) ||
            vfrAllowJson.video?.vfrAllowed !== true ||
            !(Number(vfrAllowJson.video?.durationSec) >= 1.8 && Number(vfrAllowJson.video?.durationSec) <= 2.2) ||
            runGate4(vfr60f2sMp4, nleStemProj, { 'ffmpeg-bin': testFfmpeg, 'ffprobe-bin': testFfprobe }) !== 1) {
          throw new Error(`Expected --allow-vfr to pass cleanly without stderr VFR line while preserving real isVfr/vfrMaxDriftSec/duration in report: ${JSON.stringify(vfrAllowJson?.video)}`);
        }
      }
    }

    // Multi-round audit regressions (ANGLE float/smoothstep preprocessor, privacy path, timecode, bare/empty CLI flags)
    for (const badTc of [':', ':05', '00:', '00:01:', '0.5:01', '01:02.5:03']) {
      if (parseTimecodeToSecNode(badTc) !== null) {
        throw new Error(`Expected parseTimecodeToSecNode to reject malformed timecode '${badTc}'`);
      }
    }
    const g1AdvProj = path.join(td, 'proj_g1_adv');
    fs.mkdirSync(path.join(g1AdvProj, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(g1AdvProj, 'src', 'shader_float_loop.ts'),
      'export const S = `#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){ float s=0.0; for(float i=0.0; i<40.0; i+=1.0){ s+=i; } fragColor=vec4(s); }\n`;\n',
      'utf8'
    );
    if (runGate1(g1AdvProj, { 'no-tsc': true, 'strict-angle': true }) === 0) {
      throw new Error('Expected Gate 1 --strict-angle to reject unguarded float loop >= 20');
    }
    fs.writeFileSync(
      path.join(g1AdvProj, 'src', 'shader_float_loop.ts'),
      'export const S = `#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){ float x=0.5; float v=0.0;\n#if 0\n v = smoothstep(1.0, 0.0, x);\n#endif\n fragColor=vec4(v); }\n`;\n',
      'utf8'
    );
    if (runGate1(g1AdvProj, { 'no-tsc': true, 'strict-angle': true }) !== 0) {
      throw new Error('Expected Gate 1 to ignore reversed smoothstep inside #if 0 block');
    }
    for (const badSmoothCode of [
      '#define HI 1.0\n#define LO 0.0\nvoid main(){ fragColor=vec4(smoothstep(HI, LO, 0.5)); }',
      'void main(){ fragColor=vec4(smoothstep(1., 0., 0.5)); }',
      'void main(){ fragColor=vec4(smoothstep(1.0f, 0.0f, 0.5)); }',
    ]) {
      fs.writeFileSync(path.join(g1AdvProj, 'src', 'shader_float_loop.ts'), `export const S = \`#version 300 es\nprecision highp float;\nout vec4 fragColor;\n${badSmoothCode}\n\`;\n`, 'utf8');
      if (runGate1(g1AdvProj, { 'no-tsc': true }) === 0) {
        throw new Error(`Expected Gate 1 to reject reversed smoothstep: ${badSmoothCode}`);
      }
    }
    fs.writeFileSync(
      path.join(g1AdvProj, 'src', 'shader_float_loop.ts'),
      'export const urlOk = "https://example.com/home/page";\nexport const p = "' + 'C:/' + 'Users/' + 'alice";\n',
      'utf8'
    );
    if (runGate1(g1AdvProj, { 'no-tsc': true }) === 0) {
      throw new Error('Expected Gate 1 privacy check to reject home-dir path without trailing slash');
    }
    fs.writeFileSync(
      path.join(g1AdvProj, 'src', 'shader_float_loop.ts'),
      'export const urlOk = "https://example.com/home/page";\nexport const placeholderOk = "' + 'C:/' + 'Users/<user>/proj";\n',
      'utf8'
    );
    if (runGate1(g1AdvProj, { 'no-tsc': true }) !== 0) {
      throw new Error('Expected Gate 1 privacy check to allow remote URL path and <user> placeholder');
    }
    for (const badParFlags of [
      { workers: true },
      { workers: '' },
      { concurrency: true },
      { concurrency: '' },
      { 'base-port': '' },
      { 'stagger-ms': '' },
      { timeout: '' },
      { retries: '' },
    ]) {
      let threw = false;
      try {
        resolveParallelSegmentOptions(badParFlags, 2);
      } catch {
        threw = true;
      }
      if (!threw) {
        throw new Error(`Expected resolveParallelSegmentOptions to reject ${JSON.stringify(badParFlags)}`);
      }
    }
    if (runRenderMaster('MainComposition', g1AdvProj, { fps: true }) === 0 ||
        runPreview('MainComposition', '0-1', g1AdvProj, { pad: '' }) === 0 ||
        runPreview('MainComposition', undefined, g1AdvProj, { cut: '' }) === 0) {
      throw new Error('Expected bare --fps and empty --pad/--cut to fail cleanly');
    }

    // P1-04 + P2-03 + P2-01 + P2-07 + P2-09 regressions
    const regProj = path.join(td, 'proj_16fix_reg');
    fs.mkdirSync(path.join(regProj, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(regProj, 'package.json'), JSON.stringify({ name: 'reg16', private: true }), 'utf8');
    fs.writeFileSync(path.join(regProj, 'src', 'index.tsx'), 'export const RemotionRoot = () => null;\n', 'utf8');
    fs.writeFileSync(
      path.join(regProj, 'src', 'data', 'timeline.ts'),
      "export const FPS = 30;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const CONTENT_DURATION_SEC = 2;\nexport const CREDIT_DURATION_SEC = 0;\nexport const SCENES = [{ id: 'act-1', startSec: 0, endSec: 2 }];\n",
      'utf8'
    );
    for (const fileLeak of [
      'export const leakA = "file://' + '/home/' + 'alice/repo";\n',
      'export const leakB = "file://' + '/mnt/c/' + 'Users' + '/alice/repo";\n',
    ]) {
      fs.writeFileSync(path.join(regProj, 'src', 'leak.ts'), fileLeak, 'utf8');
      if (runGate1(regProj, { 'no-tsc': true }) === 0) {
        throw new Error(`Expected Gate 1 to reject file:// local path leak: ${fileLeak}`);
      }
    }
    fs.rmSync(path.join(regProj, 'src', 'leak.ts'), { force: true });

    fs.writeFileSync(path.join(regProj, 'src', 'data', 'captions.srt'), '1\n00:00:00,000 -> 00:00:01,000\nCorrupt arrow\n', 'utf8');
    if (runGate1(regProj, { 'no-tsc': true }) === 0) {
      throw new Error('Expected Gate 1 to reject non-empty corrupted SRT with 0 parsed cues');
    }
    fs.writeFileSync(path.join(regProj, 'src', 'data', 'captions.srt'), '1\n00:00:00,000 --> 00:00:01,000\nValid cue\n', 'utf8');
    if (runGate1(regProj, { 'no-tsc': true }) !== 0) {
      throw new Error('Expected Gate 1 to pass once SRT arrow is valid');
    }

    const cliShowCreditRes = spawnSync(
      process.execPath,
      [process.argv[1], 'preview', 'MainComposition', '--scene', 'act-1', '--show-credit', 'flase', '--dry-run', '--project', regProj],
      { encoding: 'utf8' }
    );
    if (cliShowCreditRes.status === 0 || !String(cliShowCreditRes.stderr || '').includes('--show-credit')) {
      throw new Error(`Expected CLI preview --show-credit flase to fail cleanly blaming --show-credit, got status=${cliShowCreditRes.status} stderr=${cliShowCreditRes.stderr}`);
    }
    const bareProjRes = spawnSync(process.execPath, [process.argv[1], 'gate1', '--no-tsc', '--project'], { encoding: 'utf8' });
    if (bareProjRes.status === 0) {
      throw new Error('Expected bare --project flag to fail cleanly');
    }
    if (
      runRenderMaster('MainComposition', regProj, { 'patch-from': 'existing.mp4', 'dry-run': true }) === 0 ||
      runRenderMaster('MainComposition', regProj, { gl: 'bogus', 'dry-run': true }) === 0 ||
      runPreview('MainComposition', '0-1', regProj, { gl: 'bogus', 'dry-run': true }) === 0 ||
      runPreview('MainComposition', '0-1', regProj, { out: '', 'dry-run': true }) === 0 ||
      runManifest('MainComposition', regProj, { out: '' }) === 0 ||
      runDeliverables(regProj, { 'out-dir': '' }) === 0 ||
      runExportNle('MainComposition', regProj, { master: '' }) === 0 ||
      runExportNle('MainComposition', regProj, { 'out-dir': '' }) === 0 ||
      runExportNle('MainComposition', regProj, { 'stems-dir': '' }) === 0
    ) {
      throw new Error('Expected --patch-from on render, invalid --gl, and empty path flags to fail cleanly');
    }
    const existingRepDir = path.join(regProj, 'out', 'existing_rep_dir');
    fs.mkdirSync(existingRepDir, { recursive: true });
    if (runGate4(path.join(regProj, 'out', 'none.mp4'), regProj, { report: existingRepDir }) !== 1) {
      throw new Error('Expected Gate 4 --report <existing-dir> to return exit 1 cleanly without EISDIR throw');
    }

    // #02: Compact JS/TS/CSS imports & dotted extensionless module resolution (./tools.core)
    const compactDepProj = path.join(td, 'compact_dep_proj');
    fs.mkdirSync(path.join(compactDepProj, 'src', 'styles'), { recursive: true });
    fs.writeFileSync(path.join(compactDepProj, 'src', 'tools.core.ts'), 'export const C = 1;\n', 'utf8');
    fs.writeFileSync(path.join(compactDepProj, 'src', 'ns.mod.ts'), 'export const N = 2;\n', 'utf8');
    fs.writeFileSync(path.join(compactDepProj, 'src', 'side.js'), 'globalThis.__s = 1;\n', 'utf8');
    fs.writeFileSync(path.join(compactDepProj, 'src', 'reexp.ts'), 'export const R = 3;\n', 'utf8');
    fs.writeFileSync(path.join(compactDepProj, 'src', 'star.ts'), 'export const S = 4;\n', 'utf8');
    fs.writeFileSync(path.join(compactDepProj, 'src', 'req.ts'), 'export const Q = 5;\n', 'utf8');
    fs.writeFileSync(path.join(compactDepProj, 'src', 'worker.mjs'), 'export const W = 6;\n', 'utf8');
    fs.writeFileSync(path.join(compactDepProj, 'src', 'ignored.ts'), 'export const IGNORED = 0;\n', 'utf8');
    fs.writeFileSync(path.join(compactDepProj, 'src', 'styles', 'tokens.css'), ':root{--x:1;}\n', 'utf8');
    fs.writeFileSync(path.join(compactDepProj, 'src', 'styles', 'app.css'), '@import"tokens.css";\n', 'utf8');
    const compactEntry = path.join(compactDepProj, 'src', 'entry.ts');
    fs.writeFileSync(
      compactEntry,
      [
        "import{C}from'./tools.core';",
        "import*as NS from'./ns.mod';",
        "import'./side.js';",
        "export{R}from'./reexp';",
        "export*from'./star';",
        "const q=require('./req');",
        "const u=new URL('./worker.mjs',import.meta.url);",
        "import'./styles/app.css';",
        "// import './ignored';",
        "const fake = \"import'./ignored'\";",
        "export const OUT = [C, NS.N, q, u, fake];",
      ].join('\n') + '\n',
      'utf8'
    );
    const collectedCompact = collectLocalImportedFiles(compactDepProj, [compactEntry]).map((fp) => path.basename(fp));
    for (const mustHave of ['tools.core.ts', 'ns.mod.ts', 'side.js', 'reexp.ts', 'star.ts', 'req.ts', 'worker.mjs', 'app.css', 'tokens.css']) {
      if (!collectedCompact.includes(mustHave)) {
        throw new Error(`Expected collectLocalImportedFiles to detect compact import target ${mustHave}, got: ${collectedCompact.join(', ')}`);
      }
    }
    if (collectedCompact.includes('ignored.ts')) {
      throw new Error('Expected collectLocalImportedFiles to ignore imports inside comments/strings');
    }

    // #13: ANGLE matrix regression suite (parens, macros, 3-valued predicates, float32 precision, uint32 shift, line cont)
    const angleMatrixProj = path.join(td, 'angle_matrix_proj');
    fs.mkdirSync(path.join(angleMatrixProj, 'src', 'shaders'), { recursive: true });
    fs.writeFileSync(path.join(angleMatrixProj, 'package.json'), JSON.stringify({ name: 'angle_reg', private: true }), 'utf8');
    fs.writeFileSync(path.join(angleMatrixProj, 'src', 'index.tsx'), 'export const Root = () => null;\n', 'utf8');
    const angleCases = [
      ['control-long', '', 'int i=0; i<24; i++', 1],
      ['control-short', '', 'int i=0; i<3; i++', 0],
      ['parens-left', '', 'int i=0; (i)<24; i++', 1],
      ['parens-right', '', 'int i=0; 24>(i); i++', 1],
      ['parens-update', '', 'int i=0; i<24; (i)++', 1],
      ['macro-guard', '#define BEFORE(I,N) ((I)<(N))', 'int i=0; BEFORE(i,24); i++', 1],
      ['macro-bound', '#define BEFORE(I,N) ((I)<(N))', 'int i=0; BEFORE(i,3); i++', 0],
      ['pred-or', '', 'int i=0; (i<3 || i<24); i++', 1],
      ['pred-not', '', 'int i=0; !(i>=24); i++', 1],
      ['pred-and', '', 'int i=0; i<24 && (i)<3; i++', 0],
      ['empty', '', 'int i=0; i<24 && false; i++', 0],
      ['const-compound', 'const int A=2,B=3;', 'int i=0; i<24 && A>B; i++', 0],
      ['complex-and', '', 'int i=0; i<24 && i+1<=3; i++', 0],
      ['floatthreshold', '', 'float i=0.;i<2.;i+=0.1', 1],
      ['float-1', 'const int N=int(19.9999999);', 'int i=0;i<N;i++', 1],
      ['float-2', 'const int N=int(20.0-0.0000001);', 'int i=0;i<N;i++', 1],
      ['float-case', 'const int N=int(23.9999999)-4;', 'int i=0;i<N;i++', 1],
      ['uint-shift', 'const uint N=(0x80000000u >> 29u) * 6u;', 'uint i=0u;i<N;i++', 1],
      ['uint-small', 'const uint N=0xffffffffu >> 30u;', 'uint i=0u;i<N;i++', 0],
      ['detect-sign', 'const int N = int(sign(5.0)) * 24;', 'int i=0;i<N;i++', 1],
      ['cond-macro', '#define LT(a,b) ((a) < (b))\n#define MORE(x) LT(x,24)', 'int i=0; MORE(i);i++', 1],
      ['code-cont', '#define STEPS 20 + \\\n 4', 'int i=0; i<STEPS; i++', 1],
      ['zero-safe', '#define ZERO min(u_frame,0)', 'int i=ZERO; i<24; i++', 0],
      ['zero-inert', '#define ZERO min(u_frame,0)', 'int i=0; i<24; i++', 1],
      ['rare-suffix', 'const float N=24.0f;', 'int i=0; i<int(N); i++', 1],
      ['exp', 'const float N=2.4e+1;', 'int i=0; i<int(N); i++', 1],
    ];
    for (const [name, mac, loopHdr, expExit] of angleCases) {
      const glsl = `#version 300 es\nprecision highp float;\nuniform int u_frame;\nout vec4 color;\n${mac}\nvoid main(){int count=0;for(${loopHdr}){count++;} color=vec4(float(count)/255.0,0.,0.,1.);}`;
      fs.writeFileSync(path.join(angleMatrixProj, 'src', 'shaders', 'Loop.ts'), `export const frag = \`${glsl}\`;\n`, 'utf8');
      const gotExit = runGate1(angleMatrixProj, { 'no-tsc': true, 'strict-angle': true });
      if (gotExit !== expExit) {
        throw new Error(`Expected ANGLE matrix case '${name}' (${loopHdr}) to exit ${expExit}, got ${gotExit}`);
      }
    }

    // #16 & #30: NLE round-trip CRLF EDL + single-point FCPXML & EDL tampering guards
    const nleGoodXml =
      '<fcpxml version="1.9">\n<resources>\n<format id="r1" frameDuration="1/30s" width="160" height="90" />\n' +
      '<asset id="r2" name="master.mp4" start="0s" duration="60/30s" hasVideo="1" hasAudio="1"><media-rep kind="original-media" src="master.mp4" /></asset>\n' +
      '<asset id="r3" name="stem.wav" start="0s" duration="60/30s" hasVideo="0" hasAudio="1"><media-rep kind="original-media" src="stem.wav" /></asset>\n' +
      '</resources>\n<library><event><project><sequence format="r1" duration="60/30s"><spine>\n' +
      '<asset-clip name="seg_01" ref="r2" offset="0s" start="0s" duration="30/30s">\n' +
      '<asset-clip lane="-1" audioRole="dialogue" ref="r3" offset="0s" start="0s" duration="60/30s" />\n</asset-clip>\n' +
      '<asset-clip name="seg_02" ref="r2" offset="30/30s" start="30/30s" duration="30/30s">\n</asset-clip>\n' +
      '</spine></sequence></project></event></library></fcpxml>\n';
    const nleGoodEdlLines = [
      'TITLE: MAIN',
      'FCM: NON-DROP FRAME',
      '001  SEG_01  V  C  00:00:00:00 00:00:01:00 00:00:00:00 00:00:01:00',
      '* FROM CLIP NAME: master.mp4',
      '002  SEG_02  V  C  00:00:01:00 00:00:02:00 00:00:01:00 00:00:02:00',
      '* FROM CLIP NAME: master.mp4',
      '003  STEM_01 A  C  00:00:00:00 00:00:02:00 00:00:00:00 00:00:02:00',
      '* AUDIO STEM ROLE: dialogue | FILE: stem.wav',
    ];
    const nleGoodExpected = {
      fps: 30,
      totalFrames: 60,
      segmentCount: 2,
      stemCount: 1,
      audioStems: [{ role: 'dialogue', clipDurationFrames: 60, assetDurationFrames: 60 }],
    };
    const nleGoodCheck = validateNleTimelineRoundTrip(nleGoodXml, nleGoodEdlLines.join('\r\n') + '\r\n', nleGoodExpected);
    if (!nleGoodCheck.ok) {
      throw new Error(`Expected validateNleTimelineRoundTrip to accept valid CRLF EDL and FCPXML, got: ${nleGoodCheck.errors.join('; ')}`);
    }
    for (const [desc, badXml, badEdl] of [
      ['wrong sequence duration', nleGoodXml.replace('duration="60/30s"', 'duration="30/30s"'), nleGoodEdlLines.join('\n')],
      ['missing ref asset', nleGoodXml.replace('ref="r3"', 'ref="r999"'), nleGoodEdlLines.join('\n')],
      ['asset too short', nleGoodXml.replace('<asset id="r3" name="stem.wav" start="0s" duration="60/30s"', '<asset id="r3" name="stem.wav" start="0s" duration="30/30s"'), nleGoodEdlLines.join('\n')],
      ['middle EDL record discontinuity', nleGoodXml, nleGoodEdlLines.join('\n').replace('00:00:01:00 00:00:02:00 00:00:01:00 00:00:02:00', '00:00:01:00 00:00:02:00 00:00:01:05 00:00:02:05')],
      ['EDL src duration mismatch', nleGoodXml, nleGoodEdlLines.join('\n').replace('00:00:01:00 00:00:02:00 00:00:01:00 00:00:02:00', '00:00:01:00 00:00:01:15 00:00:01:00 00:00:02:00')],
      ['EDL audio stem short', nleGoodXml, nleGoodEdlLines.join('\n').replace('00:00:00:00 00:00:02:00 00:00:00:00 00:00:02:00', '00:00:00:00 00:00:01:00 00:00:00:00 00:00:01:00')],
    ]) {
      if (validateNleTimelineRoundTrip(badXml, badEdl, nleGoodExpected).ok) {
        throw new Error(`Expected validateNleTimelineRoundTrip to catch tampered ${desc}`);
      }
    }
    // #16 extended cross-timeline regression: 1f/12f cut shift, simultaneous src in/out shift, and repointing clip #2 to clip #1's declared asset
    const nleCrossXml =
      '<fcpxml version="1.9">\n<resources>\n<format id="r1" frameDuration="1/60s" width="160" height="90" />\n' +
      '<asset id="r_v1" name="act-1" start="0s" duration="150/60s" hasVideo="1" hasAudio="0"><media-rep kind="original-media" src="../seg_01_act-1.mp4" /></asset>\n' +
      '<asset id="r_v2" name="act-2" start="0s" duration="150/60s" hasVideo="1" hasAudio="0"><media-rep kind="original-media" src="../seg_02_act-2.mp4" /></asset>\n' +
      '</resources>\n<library><event><project><sequence format="r1" duration="240/60s"><spine>\n' +
      '<asset-clip name="act-1" ref="r_v1" offset="0s" start="0s" duration="135/60s" />\n' +
      '<asset-clip name="act-2" ref="r_v2" offset="135/60s" start="0s" duration="105/60s" />\n' +
      '</spine></sequence></project></event></library></fcpxml>\n';
    const nleCrossEdl = [
      'TITLE: CROSS',
      'FCM: NON-DROP FRAME',
      '001  ACT1     V     C        00:00:00:00 00:00:02:15 00:00:00:00 00:00:02:15',
      '* FROM CLIP NAME: ../seg_01_act-1.mp4',
      '002  ACT2     V     C        00:00:00:00 00:00:01:45 00:00:02:15 00:00:04:00',
      '* FROM CLIP NAME: ../seg_02_act-2.mp4',
      '',
    ].join('\n');
    const nleCrossExpected = { fps: 60, totalFrames: 240, segmentCount: 2, stemCount: 0 };
    if (!validateNleTimelineRoundTrip(nleCrossXml, nleCrossEdl, nleCrossExpected).ok) {
      throw new Error('Expected valid multi-segment cross-timeline pair to pass');
    }
    const nleCrossShift1f = nleCrossEdl
      .replace('00:00:00:00 00:00:02:15 00:00:00:00 00:00:02:15', '00:00:00:00 00:00:02:16 00:00:00:00 00:00:02:16')
      .replace('00:00:00:00 00:00:01:45 00:00:02:15 00:00:04:00', '00:00:00:00 00:00:01:44 00:00:02:16 00:00:04:00');
    const nleCrossShift12f = nleCrossEdl
      .replace('00:00:00:00 00:00:02:15 00:00:00:00 00:00:02:15', '00:00:00:00 00:00:02:27 00:00:00:00 00:00:02:27')
      .replace('00:00:00:00 00:00:01:45 00:00:02:15 00:00:04:00', '00:00:00:00 00:00:01:33 00:00:02:27 00:00:04:00');
    const nleCrossSrcShift12f = nleCrossEdl
      .replace('00:00:00:00 00:00:02:15 00:00:00:00 00:00:02:15', '00:00:00:12 00:00:02:27 00:00:00:00 00:00:02:15');
    const nleCrossRepointXml = nleCrossXml.replace('name="act-2" ref="r_v2"', 'name="act-2" ref="r_v1"');
    for (const [desc, badXml, badEdl] of [
      ['1-frame intermediate cut shift', nleCrossXml, nleCrossShift1f],
      ['12-frame intermediate cut shift', nleCrossXml, nleCrossShift12f],
      ['12-frame source in/out shift', nleCrossXml, nleCrossSrcShift12f],
      ['repointed clip #2 to declared asset #1', nleCrossRepointXml, nleCrossEdl],
    ]) {
      if (validateNleTimelineRoundTrip(badXml, badEdl, nleCrossExpected).ok) {
        throw new Error(`Expected validateNleTimelineRoundTrip to catch ${desc}`);
      }
    }
    if (
      validateNleTimelineRoundTrip(nleCrossXml, nleCrossEdl, {
        ...nleCrossExpected,
        segments: [
          { id: 'act-1', filePath: '../seg_01_act-1.mp4', startFrame: 0, endFrame: 119, sourceStartFrame: 0 },
          { id: 'act-2', filePath: '../seg_02_act-2.mp4', startFrame: 120, endFrame: 239, sourceStartFrame: 0 },
        ],
      }).ok
    ) {
      throw new Error('Expected validateNleTimelineRoundTrip to catch manifest segment cut mismatch');
    }
    // #16 P1/P2/P3 deep regressions: double-space filenames, audio offset/identity/role/gain/lane, asset stream flags, unsupported/broken EDL events
    const nleTwoStemXml =
      '<fcpxml version="1.9">\n<resources>\n<format id="r1" frameDuration="1/30s" width="160" height="90" />\n' +
      '<asset id="r_v1" name="Main" start="0s" duration="60/30s" hasVideo="1" hasAudio="0"><media-rep kind="original-media" src="../cut%20%20a.mp4" /></asset>\n' +
      '<asset id="r_a1" name="music" start="0s" duration="60/30s" hasAudio="1"><media-rep kind="original-media" src="../stems/music%20%201.wav" /></asset>\n' +
      '<asset id="r_a2" name="foley" start="0s" duration="60/30s" hasAudio="1"><media-rep kind="original-media" src="../stems/foley.wav" /></asset>\n' +
      '</resources>\n<library><event><project><sequence format="r1" duration="60/30s"><spine>\n' +
      '<asset-clip name="a" ref="r_v1" offset="0s" start="0s" duration="30/30s">\n' +
      '<asset-clip ref="r_a1" lane="-1" offset="0s" name="music" start="0s" duration="60/30s" audioRole="music"/>\n' +
      '<asset-clip ref="r_a2" lane="-2" offset="0s" name="foley" start="0s" duration="60/30s" audioRole="foley">\n' +
      '<adjust-volume amount="-2.5dB"/>\n' +
      '</asset-clip>\n' +
      '</asset-clip>\n' +
      '<asset-clip name="b" ref="r_v1" offset="30/30s" start="30/30s" duration="30/30s"/>\n' +
      '</spine></sequence></project></event></library></fcpxml>\n';
    const nleTwoStemEdl = [
      'TITLE: DOUBLE_SPACE',
      'FCM: NON-DROP FRAME',
      '001  A        V     C        00:00:00:00 00:00:01:00 00:00:00:00 00:00:01:00',
      '* FROM CLIP NAME: ../cut  a.mp4',
      '002  B        V     C        00:00:01:00 00:00:02:00 00:00:01:00 00:00:02:00',
      '* FROM CLIP NAME: ../cut  a.mp4',
      '003  MUSIC    A     C        00:00:00:00 00:00:02:00 00:00:00:00 00:00:02:00',
      '* AUDIO STEM ROLE: music | FILE: ../stems/music  1.wav',
      '004  FOLEY    A     C        00:00:00:00 00:00:02:00 00:00:00:00 00:00:02:00',
      '* AUDIO STEM ROLE: foley | FILE: ../stems/foley.wav | GAIN: -2.5dB',
      '',
    ].join('\n');
    const nleTwoStemExpected = {
      fps: 30,
      totalFrames: 60,
      segmentCount: 2,
      stemCount: 2,
      segments: [
        { id: 'a', filePath: '../cut  a.mp4', startFrame: 0, endFrame: 29, sourceStartFrame: 0 },
        { id: 'b', filePath: '../cut  a.mp4', startFrame: 30, endFrame: 59, sourceStartFrame: 30 },
      ],
      audioStems: [
        { role: 'music', filePath: '../stems/music  1.wav', clipDurationFrames: 60, assetDurationFrames: 60, gainDb: 0 },
        { role: 'foley', filePath: '../stems/foley.wav', clipDurationFrames: 60, assetDurationFrames: 60, gainDb: -2.5 },
      ],
    };
    const twoStemOk = validateNleTimelineRoundTrip(nleTwoStemXml, nleTwoStemEdl, nleTwoStemExpected);
    if (!twoStemOk.ok) {
      throw new Error(`Expected valid double-space two-stem NLE round-trip to pass, got: ${twoStemOk.errors.join('; ')}`);
    }
    for (const [desc, badXml, badEdl] of [
      ['collapsed single-space EDL video path', nleTwoStemXml, nleTwoStemEdl.replace('../cut  a.mp4', '../cut a.mp4')],
      ['collapsed single-space EDL audio path', nleTwoStemXml, nleTwoStemEdl.replace('../stems/music  1.wav', '../stems/music 1.wav')],
      ['audio XML offset +12f', nleTwoStemXml.replace('lane="-1" offset="0s"', 'lane="-1" offset="12/30s"'), nleTwoStemEdl],
      ['audio XML negative offset', nleTwoStemXml.replace('lane="-1" offset="0s"', 'lane="-1" offset="-12/30s"'), nleTwoStemEdl],
      ['audio XML invalid offset', nleTwoStemXml.replace('lane="-1" offset="0s"', 'lane="-1" offset="invalid"'), nleTwoStemEdl],
      ['audio both wrong file vs manifest', nleTwoStemXml.replace('ref="r_a1" lane="-1"', 'ref="r_a2" lane="-1"'), nleTwoStemEdl.replace('FILE: ../stems/music  1.wav', 'FILE: ../stems/foley.wav')],
      ['audio drop EDL note and swap ref', nleTwoStemXml.replace('ref="r_a1" lane="-1"', 'ref="r_a2" lane="-1"'), nleTwoStemEdl.replace('* AUDIO STEM ROLE: music | FILE: ../stems/music  1.wav\n', '')],
      ['audio XML role mismatch', nleTwoStemXml.replace('audioRole="music"', 'audioRole="foley"'), nleTwoStemEdl],
      ['audio EDL role mismatch', nleTwoStemXml, nleTwoStemEdl.replace('ROLE: music', 'ROLE: foley')],
      ['audio XML gain mutated', nleTwoStemXml.replace('amount="-2.5dB"', 'amount="+10dB"'), nleTwoStemEdl],
      ['audio XML gain dropped', nleTwoStemXml.replace('<adjust-volume amount="-2.5dB"/>\n', ''), nleTwoStemEdl],
      ['audio EDL gain mutated', nleTwoStemXml, nleTwoStemEdl.replace('GAIN: -2.5dB', 'GAIN: +10dB')],
      ['audio zero-gain XML injected +10dB', nleTwoStemXml.replace('audioRole="music"/>', 'audioRole="music"><adjust-volume amount="+10dB"/></asset-clip>'), nleTwoStemEdl],
      ['audio XML wrong lane + gain', nleTwoStemXml.replace('lane="-2"', 'lane="-4"').replace('amount="-2.5dB"', 'amount="+10dB"'), nleTwoStemEdl],
      ['video asset hasVideo=0 hasAudio=0', nleTwoStemXml.replace('hasVideo="1" hasAudio="0"', 'hasVideo="0" hasAudio="0"'), nleTwoStemEdl],
      ['audio asset hasAudio=0', nleTwoStemXml.replace('id="r_a1" name="music" start="0s" duration="60/30s" hasAudio="1"', 'id="r_a1" name="music" start="0s" duration="60/30s" hasAudio="0"'), nleTwoStemEdl],
      ['audio asset missing hasAudio', nleTwoStemXml.replace('id="r_a1" name="music" start="0s" duration="60/30s" hasAudio="1"', 'id="r_a1" name="music" start="0s" duration="60/30s"'), nleTwoStemEdl],
      ['unsupported EDL dissolve event', nleTwoStemXml, nleTwoStemEdl + '005  B        V     D    010 00:00:00:00 00:00:01:00 00:00:01:00 00:00:02:00\n'],
      ['broken numbered EDL line', nleTwoStemXml, nleTwoStemEdl + '099  BROKEN\n'],
    ]) {
      if (validateNleTimelineRoundTrip(badXml, badEdl, nleTwoStemExpected).ok) {
        throw new Error(`Expected validateNleTimelineRoundTrip to catch ${desc}`);
      }
    }

    // #31: CLI parameter hardening for empty --ffprobe-bin / --ffmpeg-bin, whitespace feedback --note, and bare --preview-file
    if (
      runGate4(path.join(regProj, 'out', 'none.mp4'), regProj, { 'ffprobe-bin': '' }) !== 1 ||
      runExportNle('MainComposition', regProj, { 'ffprobe-bin': '' }) !== 1 ||
      runRenderSegments('MainComposition', regProj, { 'ffmpeg-bin': '', 'dry-run': true }) !== 1 ||
      runRenderMaster('MainComposition', regProj, { 'ffmpeg-bin': '', 'dry-run': true }) !== 1 ||
      runFeedbackCommand(regProj, { at: '00:01', note: '   ' }) !== 1 ||
      runFeedbackCommand(regProj, { at: '00:01', note: 'valid note', 'preview-file': true }) !== 1
    ) {
      throw new Error('Expected empty --ffprobe-bin/--ffmpeg-bin, whitespace feedback --note, and bare --preview-file to exit 1');
    }

    // #11, #12, #13, #15, #18 twin, #22, #5, N3, N8, N9 regressions
    // #11: single-pass XML unescape preserves &amp;lt; as literal &lt; instead of double-unescaping to <
    const uriPrefix = 'file:///' + 'C:' + '/dir/cut';
    const encFileUri = toFcpxmlMediaSrcNode(uriPrefix + ' #1.mp4');
    if (encFileUri !== uriPrefix + '%20%231.mp4') {
      throw new Error(`Expected toFcpxmlMediaSrcNode to encode '#' and space in file:// URI, got: ${encFileUri}`);
    }
    const escRoleXml =
      '<fcpxml version="1.9">\n<resources>\n<format id="r1" frameDuration="1/30s" width="160" height="90" />\n' +
      `<asset id="r_v1" name="s1" start="0s" duration="30/30s" hasVideo="1" hasAudio="0"><media-rep kind="original-media" src="${xmlEscNode(encFileUri)}" /></asset>\n` +
      '<asset id="r_a1" name="bgm" start="0s" duration="30/30s" hasAudio="1"><media-rep kind="original-media" src="../stems/m.wav" /></asset>\n' +
      '</resources>\n<library><event><project><sequence format="r1" duration="30/30s"><spine>\n' +
      '<asset-clip name="s1" ref="r_v1" offset="0s" start="0s" duration="30/30s">\n' +
      `<asset-clip ref="r_a1" lane="-1" offset="0s" name="bgm" start="0s" duration="30/30s" audioRole="${xmlEscNode('bgm&lt;main&gt;')}"/>\n` +
      '</asset-clip>\n</spine></sequence></project></event></library></fcpxml>\n';
    const escRoleEdl = [
      'TITLE: ESC_ROLE',
      'FCM: NON-DROP FRAME',
      '001  S1       V     C        00:00:00:00 00:00:01:00 00:00:00:00 00:00:01:00',
      '* FROM CLIP NAME: ' + uriPrefix + ' #1.mp4',
      '002  BGM      A     C        00:00:00:00 00:00:01:00 00:00:00:00 00:00:01:00',
      '* AUDIO STEM ROLE: bgm&lt;main&gt; | FILE: ../stems/m.wav',
      '',
    ].join('\n');
    const escRoleRt = validateNleTimelineRoundTrip(escRoleXml, escRoleEdl, {
      fps: 30,
      totalFrames: 30,
      segmentCount: 1,
      stemCount: 1,
      segments: [{ id: 's1', filePath: uriPrefix + ' #1.mp4', startFrame: 0, endFrame: 29, sourceStartFrame: 0 }],
      audioStems: [{ role: 'bgm&lt;main&gt;', filePath: '../stems/m.wav', clipDurationFrames: 30, assetDurationFrames: 30, gainDb: 0 }],
    });
    if (!escRoleRt.ok) {
      throw new Error(`Expected single-pass XML unescape & file:// roundtrip to pass, got: ${escRoleRt.errors.join('; ')}`);
    }

    // #12: Gate 1 rejects non-empty SRT block missing '-->' alongside valid cues
    const srtMixedFile = path.join(regProj, 'src', 'data', 'captions.srt');
    fs.writeFileSync(srtMixedFile, '1\n00:00:00,000 --> 00:00:01,000\nValid\n\n2\n00:00:01,000 -> 00:00:02,000\nBroken second block\n', 'utf8');
    if (runGate1(regProj, { 'no-tsc': true }) === 0) {
      throw new Error('Expected Gate 1 to reject non-empty SRT block missing --> even when another cue is valid');
    }
    fs.writeFileSync(srtMixedFile, '1\n00:00:00,000 --> 00:00:01,000\nValid\n', 'utf8');

    // #13: Gate 1 scans public/ JSON, OBJ, and GLB JSON chunk for local privacy path leaks
    const g1PubDir = path.join(regProj, 'public', 'leak_probe');
    fs.mkdirSync(g1PubDir, { recursive: true });
    const leakHomeSample = 'C:\\' + 'Users\\alice\\secret_asset.blend';
    const g1JsonLeak = path.join(g1PubDir, 'meta.json');
    fs.writeFileSync(g1JsonLeak, JSON.stringify({ exportedFrom: leakHomeSample }), 'utf8');
    if (runGate1(regProj, { 'no-tsc': true }) === 0) {
      throw new Error('Expected Gate 1 to catch local privacy path inside public/ JSON');
    }
    fs.unlinkSync(g1JsonLeak);
    const g1ObjLeak = path.join(g1PubDir, 'mesh.obj');
    fs.writeFileSync(g1ObjLeak, `# ${leakHomeSample}\nv 0 0 0\n`, 'utf8');
    if (runGate1(regProj, { 'no-tsc': true }) === 0) {
      throw new Error('Expected Gate 1 to catch local privacy path inside public/ OBJ');
    }
    fs.unlinkSync(g1ObjLeak);
    const g1GlbLeak = path.join(g1PubDir, 'model.glb');
    const glbJsonRaw = Buffer.from(JSON.stringify({ asset: { version: '2.0', extras: { src: leakHomeSample } } }), 'utf8');
    const glbPadLen = (4 - (glbJsonRaw.length % 4)) % 4;
    const glbJsonChunk = Buffer.concat([glbJsonRaw, Buffer.alloc(glbPadLen, 0x20)]);
    const glbHdr = Buffer.alloc(20);
    glbHdr.write('glTF', 0, 'ascii');
    glbHdr.writeUInt32LE(2, 4);
    glbHdr.writeUInt32LE(20 + glbJsonChunk.length, 8);
    glbHdr.writeUInt32LE(glbJsonChunk.length, 12);
    glbHdr.writeUInt32LE(0x4e4f534a, 16);
    fs.writeFileSync(g1GlbLeak, Buffer.concat([glbHdr, glbJsonChunk]));
    if (runGate1(regProj, { 'no-tsc': true }) === 0) {
      throw new Error('Expected Gate 1 to catch local privacy path inside public/ GLB JSON chunk');
    }
    fs.rmSync(g1PubDir, { recursive: true, force: true });

    // #15: verifyWavBinaryIntegrityNode rejects bad byteRate, duplicate data/fmt, RIFF-internal truncated JUNK4, and allows trailing ID3v1
    const mkWavTestBuf = (fmtBuf, dataBuf, extraInside = Buffer.alloc(0), trailingOutside = Buffer.alloc(0)) => {
      const mkChunk = (id, b) => {
        const h = Buffer.alloc(8);
        h.write(id, 0, 'ascii');
        h.writeUInt32LE(b.length, 4);
        return Buffer.concat([h, b, b.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
      };
      const body = Buffer.concat([Buffer.from('WAVE', 'ascii'), mkChunk('fmt ', fmtBuf), mkChunk('data', dataBuf), extraInside]);
      const riff = Buffer.alloc(8);
      riff.write('RIFF', 0, 'ascii');
      riff.writeUInt32LE(body.length, 4);
      return Buffer.concat([riff, body, trailingOutside]);
    };
    const mkFmt16 = (byteRateVal) => {
      const f = Buffer.alloc(16);
      f.writeUInt16LE(1, 0);
      f.writeUInt16LE(2, 2);
      f.writeUInt32LE(48000, 4);
      f.writeUInt32LE(byteRateVal, 8);
      f.writeUInt16LE(4, 12);
      f.writeUInt16LE(16, 14);
      return f;
    };
    const wavGoodFmt = mkFmt16(48000 * 4);
    const wavBadBrFmt = mkFmt16(1);
    const wavTinyPcm = Buffer.alloc(64);
    const wavTestDir = path.join(td, 'wav_hard15');
    fs.mkdirSync(wavTestDir, { recursive: true });
    const wavBadCases = [
      ['bad_br.wav', mkWavTestBuf(wavBadBrFmt, wavTinyPcm)],
      ['dup_data.wav', mkWavTestBuf(wavGoodFmt, wavTinyPcm, Buffer.concat([Buffer.from('data', 'ascii'), Buffer.from([4, 0, 0, 0, 0, 0, 0, 0])]))],
      ['trunc_junk4.wav', mkWavTestBuf(wavGoodFmt, wavTinyPcm, Buffer.from('JUNK', 'ascii'))],
    ];
    for (const [wn, wb] of wavBadCases) {
      const wp = path.join(wavTestDir, wn);
      fs.writeFileSync(wp, wb);
      if (verifyWavBinaryIntegrityNode(wp).ok) {
        throw new Error(`Expected verifyWavBinaryIntegrityNode to reject ${wn}`);
      }
    }
    const wavId3Path = path.join(wavTestDir, 'valid_id3.wav');
    fs.writeFileSync(wavId3Path, mkWavTestBuf(wavGoodFmt, wavTinyPcm, Buffer.alloc(0), Buffer.concat([Buffer.from('TAG', 'ascii'), Buffer.alloc(125, 0x20)])));
    if (!verifyWavBinaryIntegrityNode(wavId3Path).ok) {
      throw new Error('Expected verifyWavBinaryIntegrityNode to allow valid WAV with trailing ID3v1 tag');
    }

    // #22: choice apply JSON rejects numeric/boolean color values instead of coercing to string
    for (const badColorJson of [
      JSON.stringify({ sceneOverrides: { 'act-1': { accentColor: 123 } } }),
      JSON.stringify({ sceneOverrides: { 'act-1': { accentColor: true } } }),
    ]) {
      let rejectedColor = false;
      try {
        if (runChoiceCommand('apply', badColorJson, regProj, {}) !== 0) rejectedColor = true;
      } catch {
        rejectedColor = true;
      }
      if (!rejectedColor) {
        throw new Error(`Expected choice apply to reject non-string color JSON: ${badColorJson}`);
      }
    }

    // #5, N3, N8: protected project directories/files cannot be overwritten by write commands
    const regSrcSentinel = path.join(regProj, 'src', 'index.tsx');
    const regSrcBefore = fs.readFileSync(regSrcSentinel, 'utf8');
    if (
      runManifest('MainComposition', regProj, { out: path.join(regProj, 'src', 'manifest.json') }) === 0 ||
      runDeliverables(regProj, { 'out-dir': path.join(regProj, 'src') }) === 0 ||
      runPreview('MainComposition', '0-1', regProj, { out: regSrcSentinel, 'dry-run': true }) === 0 ||
      runRenderMaster('MainComposition', regProj, { out: regSrcSentinel, 'dry-run': true }) === 0 ||
      runRenderSegments('MainComposition', regProj, { out: regSrcSentinel, 'dry-run': true }) === 0 ||
      runExportNle('MainComposition', regProj, { 'out-dir': path.join(regProj, 'src') }) === 0 ||
      runFeedbackCommand(regProj, { replay: true, out: regSrcSentinel, 'dry-run': true }) === 0 ||
      runGate4(path.join(regProj, 'out', 'none.mp4'), regProj, { report: regSrcSentinel }) === 0 ||
      fs.readFileSync(regSrcSentinel, 'utf8') !== regSrcBefore
    ) {
      throw new Error('Expected protected project dir/file guards to reject writing into src/ and keep src/index.tsx intact');
    }

    // N9: unknown/typo CLI flags rejected across commands, and gate4 overwrites stale pass:true report
    const staleTypoRep = path.join(regProj, 'out', 'stale_typo_g4.json');
    fs.mkdirSync(path.dirname(staleTypoRep), { recursive: true });
    fs.writeFileSync(staleTypoRep, JSON.stringify({ pass: true }), 'utf8');
    const g4TypoRes = spawnSync(
      process.execPath,
      [process.argv[1], 'gate4', path.join(regProj, 'out', 'none.mp4'), '--project', regProj, '--expected-framse', '60', '--report', staleTypoRep],
      { encoding: 'utf8' }
    );
    const nleTypoRes = spawnSync(
      process.execPath,
      [process.argv[1], 'export-nle', 'MainComposition', '--project', regProj, '--require-medai'],
      { encoding: 'utf8' }
    );
    const g1TypoRes = spawnSync(
      process.execPath,
      [process.argv[1], 'gate1', '--project', regProj, '--no-tsc', '--strcit-angle'],
      { encoding: 'utf8' }
    );
    if (
      g4TypoRes.status === 0 ||
      !String(g4TypoRes.stderr || '').includes('--expected-framse') ||
      JSON.parse(fs.readFileSync(staleTypoRep, 'utf8')).pass !== false ||
      nleTypoRes.status === 0 ||
      !String(nleTypoRes.stderr || '').includes('--require-medai') ||
      g1TypoRes.status === 0 ||
      !String(g1TypoRes.stderr || '').includes('--strcit-angle')
    ) {
      throw new Error('Expected typo CLI flags to fail with clear unknown-option diagnostics and overwrite stale gate4 report');
    }

    // #8: Standalone script fallback version matches current plugin manifest version
    if (RUNNER_PLUGIN_FALLBACK_VERSION !== resolveRuntimePluginVersion()) {
      throw new Error(`RUNNER_PLUGIN_FALLBACK_VERSION mismatch: ${RUNNER_PLUGIN_FALLBACK_VERSION} != ${resolveRuntimePluginVersion()}`);
    }

    console.log('QA_GATE_RUNNER_SELFTEST_OK=1 (good=pass, empty=caught, badSrt=caught, smoothstep=caught, cmap=caught, previewScene24fps=pass, manifest8s60fps=480f, multiTrackSrt=pass, segmentsDryRun=pass, truePeakPriority=pass, choiceFeedbackHardened=1, regressionsV2=allPass)');
    code = 0;
  } finally {
    fs.rmSync(td, { recursive: true, force: true });
  }
  return code;
}

function exitWithChoiceDiagnostics(run) {
  try {
    const res = run();
    if (res && typeof res.then === 'function') {
      res
        .then((code) => process.exit(typeof code === 'number' ? code : 0))
        .catch((err) => {
          if (err instanceof ProjectChoicesError) {
            console.error(`[FAIL] ${err.message}`);
          } else {
            console.error(`[FAIL] ${err && err.stack ? err.stack : err}`);
          }
          process.exit(1);
        });
      return;
    }
    process.exit(res);
  } catch (err) {
    if (!(err instanceof ProjectChoicesError)) throw err;
    console.error(`[FAIL] ${err.message}`);
    process.exit(1);
  }
}

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmd = pos[0];
const projectFlagChk = validateNonEmptyStringFlag(flags, 'project');
if (!projectFlagChk.ok) {
  console.error(`[FAIL] ${projectFlagChk.error}`);
  process.exit(1);
}
const projectDir = path.resolve(projectFlagChk.value || process.cwd());

const MAX_POS_BY_CMD = {
  focus: 1,
  animatic: 1,
  platforms: 1,
  gate1: 1,
  manifest: flags.comp !== undefined ? 1 : 2,
  preview: (flags.scene !== undefined || flags.cut !== undefined) ? 2 : 3,
  render: flags.comp !== undefined ? 1 : 2,
  deliverables: 1,
  'render-segments': flags.comp !== undefined ? 1 : 2,
  choice: 3,
  review: 1,
  feedback: 1,
  'export-nle': flags.comp !== undefined ? 1 : 2,
  gate4: 2,
  'self-test': 1,
};
const bareNextList = Array.isArray(flags.__bareBoolNextTokens) ? flags.__bareBoolNextTokens : [];
const maxPos = (flags['self-test'] && cmd !== 'self-test') ? 0 : (MAX_POS_BY_CMD[cmd] ?? (cmd ? Infinity : 0));
const barePreviewBadRange = cmd === 'preview'
  ? bareNextList.find((x) => x.posIndex === 2 && !/^\d+(?:\.\d+)?-\d+(?:\.\d+)?$/.test(String(x.rawValue)))
  : null;
if ((bareNextList.length > 0 && pos.length > maxPos) || barePreviewBadRange) {
  const offending = bareNextList.find((x) => x.posIndex >= maxPos) || barePreviewBadRange || bareNextList[0];
  const existingInvalid = Array.isArray(flags.__invalidBoolFlags) ? flags.__invalidBoolFlags : [];
  flags.__invalidBoolFlags = [...existingInvalid, { flag: offending.flag, rawValue: offending.rawValue }];
}

if (cmd !== 'gate4') {
  const effectiveCmdKey = (flags['self-test'] || cmd === 'self-test') ? 'self-test' : cmd;
  if (effectiveCmdKey && ALLOWED_FLAGS_BY_CMD[effectiveCmdKey]) {
    const knownChk = validateKnownFlagsForCommand(effectiveCmdKey, flags);
    if (!knownChk.ok) {
      console.error(`[FAIL] ${knownChk.error}`);
      process.exit(1);
    }
  }
  const cliBoolChk = validateBooleanFlags(flags);
  if (!cliBoolChk.ok) {
    console.error(`[FAIL] ${cliBoolChk.error}`);
    process.exit(1);
  }
}

async function smartTools() {
  return flags.smart ? { ...await import('./incremental-render.mjs'), ...await import('./bundle-cache.mjs'),
    visualInputs:(await import('./production.mjs')).visualInputs } : null;
}

async function runWithDiagnostics(run) {
  const smart = await smartTools();
  const invoke = (monitor) => run(pos[1], projectDir, flags, monitor, smart);
  if (flags.diagnostics === false || flags['dry-run']) return invoke(null);
  if (flags.diagnostics === undefined && (!fs.existsSync(path.join(projectDir, 'package.json')) ||
      !fs.existsSync(fileURLToPath(new URL('./render-diagnostics.mjs', import.meta.url))))) return invoke(null);
  const { diagnose } = await import('./render-diagnostics.mjs');
  return diagnose(projectDir, cmd, invoke, { onFailureOnly: flags.diagnostics === undefined });
}

async function focusCommand() {
  if (pos.length !== 1) throw new ProjectChoicesError('focus 只接受命名参数');
  for (const key of ['out-dir','import','clear','ffmpeg-bin','profile']) {
    const chk = validateNonEmptyStringFlag(flags,key);
    if (!chk.ok) throw new ProjectChoicesError(chk.error);
  }
  try {
    const { runFocus } = await import('./focus-studio.mjs');
    const saved = loadProjectChoices(projectDir);
    const inspect = () => {
      const inputHashes = [];
      const manifest = resolveRenderManifest(projectDir,'MainComposition',{},{
        savedChoices:saved, inspectFocus:true, requireContinuousShots:!flags.clear, inputHashes,
      });
      if (!manifest?.entryHash) throw new Error('缺少工程入口或时间线');
      return { manifest, inputHashes };
    };
    return await runFocus({projectDir,flags,saved,inspect,saveProjectChoices,sha256File,firstFrameAtOrAfter,
      ffmpeg:resolveFfmpegBin(projectDir,flags),isManagedProjectChoicesTs});
  } catch (err) { throw new ProjectChoicesError(err.message); }
}

async function productionCommand() {
  if (pos.length !== 1) throw new Error('预演与多平台命令只接受命名参数');
  for (const key of Object.keys(flags)) {
    if (BOOLEAN_FLAGS.has(key) || key.startsWith('__')) continue;
    const valid = validateNonEmptyStringFlag(flags, key);
    if (!valid.ok) throw new Error(valid.error);
  }
  if (flags['retry-from']) {
    if (flags.smart===false) throw new ProjectChoicesError('重试批次不能禁用智能分段');
    flags.smart=true;
  }
  const { runProduction } = await import('./production.mjs');
  return runProduction({ cmd, projectDir, flags, smart:await smartTools(), parsePropsInput, parseSrtFileStrict, sha256File, probeSegmentMedia,
    readMasterOutput, writeMasterRenderStateEntry, isAssetContainedInProjectDir, probeVideoVfrTimestamps, loadProjectChoices,
    manifest: (id, opts) => resolveRenderManifest(projectDir, id, opts, { requireContinuousShots: true }),
    firstFrameAtOrAfter, resolveProjectEntryInfo, resolveRelativeImportTarget, stripCommentsPreservingStrings,
    extractJsxCompositionTags, readJsxAttributeList, collectNamedSpecifiers,
    ffmpeg: resolveFfmpegBin(projectDir, flags), ffprobe: resolveFfprobeBin(projectDir, flags),
    render: runRenderMaster, renderSegments: runRenderSegments, preview: runPreview, gate4: runGate4 })
    .catch((err) => { throw new ProjectChoicesError(err.message); });
}

async function runReview(projectDir, flags, importing = false) {
  if (flags.help) {
    console.log('review --project . [--video out/output.mp4] [--before old.mp4] [--variants a.mp4,b.mp4] [--report gate4.json] [--layout layout.json] [--out-dir out/review]');
    console.log('review --batch out/platforms/platforms.json [--out-dir out/batch-review]');
    console.log('feedback --import-review notes.json [--video out/output.mp4 | --batch out/platforms/platforms.json] [--dry-run]');
    return 0;
  }
  if (pos.length !== 1) throw new Error('审片只接受命名参数');
  for (const key of Object.keys(flags)) {
    if (key.startsWith('__') || ['show-credit', 'dry-run'].includes(key)) continue;
    if (importing && !['project', 'comp', 'entry', 'props', 'fps', 'video', 'import-review', 'ffprobe-bin','batch'].includes(key)) {
      throw new Error('导入审片意见不能混用 --' + key);
    }
    const chk = validateNonEmptyStringFlag(flags, key);
    if (!chk.ok) throw new Error(chk.error);
  }
  const { publishReview, importReview } = await import('./review-studio.mjs');
  const saved = loadProjectChoices(projectDir);
  const resolve=(id,opts)=>resolveRenderManifest(projectDir,id,opts,{savedChoices:saved,requireContinuousShots:true});
  const manifest = flags.batch ? null : resolveRenderManifest(projectDir, flags.comp?.trim() || 'MainComposition', flags, { savedChoices: saved });
  if (!manifest && !flags.batch) throw new Error('缺少工程时间线');
  const ctx = { projectDir, manifest, flags, sha256File, readMasterOutput, isAssetContainedInProjectDir,
    ffprobe: resolveFfprobeBin(projectDir, flags), probeSegmentMedia, probeVideoVfrTimestamps };
  const batch = flags.batch && await import('./batch-review.mjs');
  if (batch) {
    if (['video','before','variants','layout','report','comp','fps'].some((k)=>flags[k]!==undefined)) throw new Error('--batch 不可混用单片参数');
    ctx.manifest=resolve;
    ctx.parsePropsInput=parsePropsInput;
  }
  if (importing) {
    const state = saved ?? { version: resolveRuntimePluginVersion(), revision: 0, current: {}, history: [], feedbackLog: [] };
    const result = (batch ? batch.importBatchReview : importReview)(ctx, state.feedbackLog || [], formatReviewTimecodeNode);
    if (result.changed && !flags['dry-run']) {
      state.feedbackLog = result.log;
      state.updatedAtIso = new Date().toISOString();
      saveProjectChoices(projectDir, state);
    }
    console.log(`REVIEW_IMPORT=${flags['dry-run'] ? 'dry-run' : 'ok'} changed=${result.changed} total=${result.log.length}`);
  } else {
    (batch ? batch.publishBatchReview : publishReview)(ctx, {
      ffmpeg: resolveFfmpegBin(projectDir, flags),
      existing: saved?.feedbackLog || [],
    });
  }
  return 0;
}

if (flags['self-test'] || cmd === 'self-test') {
  exitWithChoiceDiagnostics(() => runSelfTest());
} else if (cmd === 'gate1') {
  process.exitCode = runGate1(projectDir, flags);
} else if (cmd === 'manifest') {
  exitWithChoiceDiagnostics(() => runManifest(pos[1], projectDir, flags));
} else if (cmd === 'preview') {
  exitWithChoiceDiagnostics(() => runPreview(pos[1], pos[2], projectDir, flags));
} else if (cmd === 'render') {
  exitWithChoiceDiagnostics(() => runWithDiagnostics(runRenderMaster));
} else if (cmd === 'deliverables') {
  exitWithChoiceDiagnostics(() => runDeliverables(projectDir, flags));
} else if (cmd === 'render-segments') {
  exitWithChoiceDiagnostics(() => runWithDiagnostics(runRenderSegments));
} else if (cmd === 'choice') {
  exitWithChoiceDiagnostics(() => runChoiceCommand(pos[1], pos[2], projectDir, flags));
} else if (cmd === 'review') {
  exitWithChoiceDiagnostics(() => runReview(projectDir, flags));
} else if (cmd === 'focus') {
  exitWithChoiceDiagnostics(focusCommand);
} else if (cmd === 'animatic' || cmd === 'platforms') {
  exitWithChoiceDiagnostics(productionCommand);
} else if (cmd === 'feedback') {
  if (flags.batch && !flags['import-review']) { console.error('[FAIL] --batch 需要 --import-review');process.exit(1); }
  exitWithChoiceDiagnostics(() => runFeedbackCommand(projectDir, flags));
} else if (cmd === 'export-nle') {
  exitWithChoiceDiagnostics(() => runExportNle(pos[1], projectDir, flags));
} else if (cmd === 'gate4') {
  exitWithChoiceDiagnostics(() => runGate4(pos[1], projectDir, flags));
} else {
  console.log(`纯码影业自动化质检与统一调度脚本 (v${resolveRuntimePluginVersion()})`);
  console.log('  render / render-segments --diagnostics  输出脱敏资源、首错、每次尝试和并发建议到 out/diagnostics/');
  console.log('  render-segments MainComposition --smart [--precise] [--dry-run]  镜头依赖、转场影响帧、复用原因及预计耗时');
  console.log('  animatic | platforms --help  动态分镜预演、确认出片与多平台智能构图');
  console.log('  platforms --smart [--precise] [--review] [--dry-run]  按画幅复用成片并生成审片页');
  console.log('  platforms --retry-from out/failed/platforms.json [--dry-run]  补跑失败画幅');
  console.log('  focus [--apply | --import edits.json | --clear id] [--profile vertical] [--dry-run]  动态预览与分画幅取景');
  console.log('  review          [--video out/output.mp4] [--before old.mp4] [--variants a.mp4,b.mp4] [--report gate4.json] [--layout layout.json]');
  console.log('  review --batch out/platforms/platforms.json  生成多画幅同帧审片页');
  console.log('  feedback        --import-review <notes.json> [--video out/output.mp4 | --batch out/platforms/platforms.json] [--dry-run]');
  console.log('  gate1           [--project <dir>] [--src <relDir>] [--no-tsc] [--strict-angle] [--allow-system-font-fallback]');
  console.log('  gate4 <video.mp4> --from-manifest MainComposition [--content-audit | --content-strict]  检查持续黑场、异常定帧和静音。严格模式会阻止未声明的异常。');
  console.log('  manifest        [<CompId>] [--project <dir>] [--props <jsonOrFile>] [--show-credit <true|false>] [--out <file.json>]');
  console.log('  choice          <show|apply|rollback> [B+C|act-2=D|json] [--scene <id>] [--note <text>] [--project <dir>]');
  console.log('  feedback        --at <00:14|14.5> --note <text> [--comp <CompId>] [--preview-file <mp4>] [--props <jsonOrFile>] [--project <dir>]');
  console.log('  feedback        --replay <number> [--live] [--project <dir>] [--out <file.mp4>] [--dry-run]');
  console.log('  preview         <CompId> [<startSec-endSec>] [--scene <id|credit> | --cut <sec>] [--pad <sec>] [--fps <N>] [--scale 0.5] [--every-nth-frame 2] [--show-credit <true|false>] [--out <mp4>]');
  console.log('  render          [<CompId>] [--project <dir>] [--fps <N>] [--out <out/output.mp4>] [--gl angle] [--props <jsonOrFile>] [--show-credit <true|false>] [--dry-run]');
  console.log('  deliverables    [--project <dir>] [--comp <CompId>] [--out-dir <dir>] [--show-credit <true|false>]');
  console.log('  render-segments <CompId> [--project <dir>] [--seg-dir <dir>] [--fps <N>] [--workers auto|N] [--concurrency auto|N] [--base-port 3110] [--stagger-ms 2500] [--audio <master.wav>] [--only-scenes <id1,id2>] [--no-overlap-expand] [--patch-from <existing.mp4>] [--clean-cache] [--out <mp4>] [--dry-run]');
  console.log('  export-nle      [<CompId>] [--project <dir>] [--seg-dir <dir>] [--stems-dir <dir>] [--master <mp4>] [--require-media] [--keep-video-audio] [--out-dir <dir>]');
  console.log('  gate4           <video.mp4> [--project <dir>] [--from-manifest [CompId]] [--expected-frames N] [--min-bitrate-mbps M] [--max-true-peak-dbtp -1.0] [--allow-silent] [--allow-hot-audio] [--allow-short-audio] [--allow-audio-offset] [--allow-vfr] [--allow-flash-frames] [--skip-flash-scan] [--allow-dirty-scratch] [--report <json>]');
  console.log('  --self-test');
  if (cmd && !flags.help) {
    console.error(`[FAIL] Unknown command '${cmd}'. Run with --help to view usage.`);
    process.exit(1);
  }
  process.exit(0);
}
