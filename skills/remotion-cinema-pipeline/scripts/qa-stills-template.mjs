/**
 * 纯码影业 · 多节点关键帧 + Gate 0 多套(4-6+)流派样片多行宫格比选 + 运动轨迹拼图 + 局部 2× 放大 + 镜头交接审片 + 可追溯增量缓存与同页帧序质检脚本（v4.0.0）
 * 零外部 npm 依赖，跨 Windows / macOS / Linux 通用：
 * - A/B/C 并排对比图、运动序列拼图、镜头交接叠加对照图、安全区参考线、死帧与暗底局部死白筛查均由 Node.js 原生 node:zlib 纯内存完成；
 * - 支持 `--frames <12.5,01:20,f360>` 免改代码快捷抓帧与 `--grid-out <sheet.png>` 一键拼宫格，支持 `--transition-mids` 抽检转场中点防意外死黑/过曝；
 * - `--only-range` 仅复用尺寸、素材、源代码、审片角标和 PNG 内容均匹配的缓存，决策写入 `qa_stills_report.json`；
 * - `--check-order` 使用单页持久 Chromium DOM/WebGL 上下文顺序跳转渲染，精确暴露并阻断跨帧同页 `useRef`/全局变量/Shader 污染。
 *
 * 用法：
 *   node qa-stills-template.mjs [--project <dir>] [--entry <relPath>] [--out-dir <dir>] [--comp MainComposition] [--props <jsonOrFile>]
 *                               [--frames <sec|MM:SS|fFrame,...>] [--grid-out <sheet.png>]
 *                               [--only-range <startSec-endSec>] [--cut-pairs [sec1,sec2,...]] [--transition-mids]
 *                               [--check-order <warm,target>] [--gl <angle|egl|swiftshader|swangle|vulkan|auto>] [--stamp-hud]
 *   node qa-stills-template.mjs --self-test [可选真实PNG路径]
 */
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const STILLS_PLUGIN_FALLBACK_VERSION = '4.0.0';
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
  return STILLS_PLUGIN_FALLBACK_VERSION;
}

const QA_BOOLEAN_FLAGS = new Set(['self-test', 'check-env', 'help', 'stamp-hud', 'safe-zone', 'transition-mids', 'show-credit', 'layout-audit', 'layout-strict']);
const QA_KNOWN_FLAGS = new Set([
  ...QA_BOOLEAN_FLAGS,
  'platform', 'max-cps',
  'project', 'entry', 'out-dir', 'comp', 'props', 'frames', 'grid-out',
  'only-range', 'cut-pairs', 'check-order', 'gl', 'browser-executable', 'chrome-mode',
]);
const QA_BOOL_LITERAL_RE = /^(true|false|1|0|yes|no|on|off)$/i;

function parseQaBoolLiteral(val) {
  return /^(true|1|yes|on)$/i.test(String(val).trim());
}

function parseCliArgs(argv) {
  const pos = [];
  const flags = {};
  const invalidBoolFlags = [];
  const unknownFlags = [];
  const bareBoolNextTokens = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq > 2) {
        const key = tok.slice(2, eq);
        const rawVal = tok.slice(eq + 1);
        if (!QA_KNOWN_FLAGS.has(key)) {
          unknownFlags.push(`--${key}`);
        } else if (QA_BOOLEAN_FLAGS.has(key)) {
          if (QA_BOOL_LITERAL_RE.test(rawVal)) {
            flags[key] = parseQaBoolLiteral(rawVal);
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
        if (!QA_KNOWN_FLAGS.has(key)) {
          unknownFlags.push(`--${key}`);
          if (next !== undefined && !next.startsWith('--')) i++;
        } else if (QA_BOOLEAN_FLAGS.has(key)) {
          if (next !== undefined && QA_BOOL_LITERAL_RE.test(next)) {
            flags[key] = parseQaBoolLiteral(next);
            i++;
          } else {
            flags[key] = true;
            if (next !== undefined && !next.startsWith('--')) {
              bareBoolNextTokens.push({ flag: `--${key}`, rawValue: next });
            }
          }
        } else if (key === 'cut-pairs') {
          if (next !== undefined && !next.startsWith('--')) {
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
  if (bareBoolNextTokens.length > 0 && pos.length > (flags['self-test'] || flags['check-env'] ? 1 : 0)) {
    invalidBoolFlags.push({ flag: bareBoolNextTokens[0].flag, rawValue: bareBoolNextTokens[0].rawValue });
  }
  return { pos, flags, invalidBoolFlags, unknownFlags };
}

const { pos: CLI_POS, flags: CLI_FLAGS, invalidBoolFlags: CLI_INVALID_BOOL_FLAGS, unknownFlags: CLI_UNKNOWN_FLAGS } = parseCliArgs(process.argv.slice(2));

const STILLS_PROTECTED_ROOT_DIRS = new Set(['src', '.git', 'public', 'scripts', 'node_modules']);
const STILLS_PROTECTED_ROOT_FILES = /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-(?:lock|workspace)\.ya?ml|yarn\.lock|bun\.lockb?|tsconfig(?:\.[\w.-]+)?\.json|jsconfig\.json|(?:remotion|postcss|tailwind|vite)\.config\.[cm]?[jt]s|(?:index|root)\.[cm]?[jt]sx?|project_choices\.json|variants\.json)$/i;

function canonicalStillPath(target) {
  let cursor = path.resolve(target);
  const tail = [];
  while (!fs.lstatSync(cursor, { throwIfNoEntry: false })) {
    const parent = path.dirname(cursor);
    if (cursor === parent) throw new Error('Cannot resolve still output directory');
    tail.push(path.basename(cursor));
    cursor = parent;
  }
  return path.join(fs.realpathSync(cursor), ...tail.reverse());
}

function checkStillDestination(projAbs, tgtAbs, label, targetPath) {
  const rel = path.relative(projAbs, tgtAbs);
  if (rel === '') {
    throw new Error(`Refusing to use project root as ${label}: ${targetPath}`);
  }
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    const segs = rel.split(/[\\/]/).filter(Boolean);
    const top = (segs[0] || '').toLowerCase();
    if (STILLS_PROTECTED_ROOT_DIRS.has(top)) {
      throw new Error(`Refusing to write ${label} into protected project directory '${segs[0]}/': ${targetPath}`);
    }
    if (segs.length === 1 && STILLS_PROTECTED_ROOT_FILES.test(top)) {
      throw new Error(`Refusing to overwrite protected project file '${segs[0]}' via ${label}: ${targetPath}`);
    }
  }
}

function assertSafeStillsOutputPath(projectDir, targetPath, label) {
  checkStillDestination(path.resolve(projectDir), path.resolve(targetPath), label, targetPath);
  const realTarget = canonicalStillPath(targetPath);
  checkStillDestination(canonicalStillPath(projectDir), realTarget, label, targetPath);
  if (label === '--out-dir') return;
  const st = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (st && (!st.isFile() || st.nlink > 1)) {
    throw new Error(`Refusing to overwrite linked or non-regular output via ${label}`);
  }
  const props = typeof CLI_FLAGS.props === 'string' ? CLI_FLAGS.props.trim() : '';
  const inputs = [path.resolve(projectDir, ENTRY_REL)];
  if (props && !props.startsWith('{')) inputs.push(path.resolve(props));
  for (const input of inputs) {
    if (normFsKeyStills(canonicalStillPath(input)) === normFsKeyStills(realTarget)) {
      throw new Error(`Refusing to overwrite input via ${label}`);
    }
  }
}

const PROJECT_DIR = path.resolve(
  typeof CLI_FLAGS.project === 'string' ? CLI_FLAGS.project : (process.env.REMOTION_PROJECT_DIR || process.cwd())
);
const OUT_DIR = path.resolve(
  typeof CLI_FLAGS['out-dir'] === 'string'
    ? CLI_FLAGS['out-dir']
    : (process.env.QA_OUT_DIR || path.join(PROJECT_DIR, 'qa_stills'))
);
const COMP_ID = String(
  typeof CLI_FLAGS.comp === 'string' ? CLI_FLAGS.comp : (process.env.REMOTION_COMP_ID || 'MainComposition')
);
function resolveEntryRelForStills(projectDir, flags = {}, envEntry = process.env.REMOTION_ENTRY) {
  const raw = (typeof flags?.entry === 'string' && flags.entry.trim())
    ? flags.entry.trim()
    : (typeof envEntry === 'string' && envEntry.trim() ? envEntry.trim() : '');
  if (raw) {
    const asAbs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(projectDir, raw);
    const rel = path.relative(projectDir, asAbs).replace(/\\/g, '/');
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
    return raw.replace(/\\/g, '/').replace(/^\.\//, '');
  }
  const detected = ['src/index.ts', 'src/index.tsx', 'src/index.js', 'src/index.jsx']
    .find((cand) => fs.statSync(path.join(projectDir, cand), { throwIfNoEntry: false })?.isFile());
  return detected || 'src/index.ts';
}

const ENTRY_REL = resolveEntryRelForStills(PROJECT_DIR, CLI_FLAGS, process.env.REMOTION_ENTRY);
const GLOBAL_SAFE_ZONE = process.env.QA_SAFE_ZONE === '1' || CLI_FLAGS['safe-zone'] === true;

function findBundledFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return 'ffmpeg';
  } catch {
    // fallback to Remotion bundled compositor ffmpeg
  }
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const remotionDirs = [path.join(PROJECT_DIR, 'node_modules', '@remotion')];
  try {
    const req = createRequire(path.join(PROJECT_DIR, 'package.json'));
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
        // ignore missing package
      }
    }
  } catch {
    // ignore createRequire fallback
  }
  for (const base of remotionDirs) {
    if (!fs.existsSync(base)) continue;
    for (const dir of fs.readdirSync(base)) {
      if (!dir.startsWith('compositor-')) continue;
      const bin = path.join(base, dir, exe);
      if (fs.existsSync(bin)) return bin;
    }
  }
  return null;
}

function resolveSystemBrowser() {
  const rawOverride = typeof CLI_FLAGS['browser-executable'] === 'string'
    ? CLI_FLAGS['browser-executable'].trim()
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
  const chromeMode = typeof CLI_FLAGS['chrome-mode'] === 'string'
    ? CLI_FLAGS['chrome-mode']
    : (isHeadlessShell ? 'headless-shell' : 'chrome-for-testing');
  return { executable, chromeMode };
}

const FFMPEG = findBundledFfmpeg();

// --- 零依赖纯 Node.js PNG 编解码器（支持 Remotion 输出的 8-bit RGB / RGBA PNG 全部 5 种行滤波）---
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tb = Buffer.from(type, 'ascii');
  const body = Buffer.concat([tb, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function checkPngDiskFileAndDims(pngPath) {
  if (!fs.existsSync(pngPath)) return null;
  const st = fs.statSync(pngPath);
  if (!st.isFile() || st.size < 67) return null;
  const dims = peekPngDimensions(pngPath);
  if (!dims || !(dims.w > 0) || !(dims.h > 0)) return null;
  return { size: st.size, dims };
}

function peekPngDimensions(pngPath) {
  const fd = fs.openSync(pngPath, 'r');
  try {
    const buf = Buffer.alloc(24);
    const bytesRead = fs.readSync(fd, buf, 0, 24, 0);
    if (bytesRead < 24 || !buf.subarray(0, 8).equals(PNG_SIG) || buf.toString('ascii', 12, 16) !== 'IHDR') {
      return null;
    }
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  } finally {
    fs.closeSync(fd);
  }
}

function decodePngRgb(pngPath) {
  const file = fs.readFileSync(pngPath);
  if (file.length < 24 || !file.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error(`Invalid PNG file: ${pngPath}`);
  }
  let pos = 8;
  let w = 0;
  let h = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlaceMethod = 0;
  let seenIhdr = false;
  let seenIend = false;
  const idatChunks = [];
  while (pos + 8 <= file.length) {
    const len = file.readUInt32BE(pos);
    const type = file.toString('ascii', pos + 4, pos + 8);
    if (pos + 12 + len > file.length) {
      throw new Error(`Truncated PNG '${type}' chunk in ${pngPath}`);
    }
    const typeAndData = file.subarray(pos + 4, pos + 8 + len);
    const data = file.subarray(pos + 8, pos + 8 + len);
    const storedCrc = file.readUInt32BE(pos + 8 + len);
    const calcCrc = crc32(typeAndData);
    if (storedCrc !== calcCrc) {
      throw new Error(`Corrupt PNG '${type}' chunk CRC (expected 0x${calcCrc.toString(16)}, got 0x${storedCrc.toString(16)}) in ${pngPath}`);
    }
    pos += 12 + len;
    if (!seenIhdr && type !== 'IHDR') {
      throw new Error(`PNG missing leading IHDR chunk (got '${type}') in ${pngPath}`);
    }
    if (type === 'IHDR') {
      if (seenIhdr || data.length !== 13) {
        throw new Error(`Invalid IHDR chunk length (${data.length}) in ${pngPath}`);
      }
      seenIhdr = true;
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlaceMethod = data[12];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      if (data.length !== 0) {
        throw new Error(`Invalid non-empty IEND chunk (${data.length} bytes) in ${pngPath}`);
      }
      seenIend = true;
      break;
    }
  }
  if (!seenIhdr || !seenIend || idatChunks.length === 0) {
    throw new Error(`Incomplete PNG stream (ihdr=${seenIhdr}, iend=${seenIend}, idat=${idatChunks.length}) in ${pngPath}`);
  }
  const bppMap = { 0: 1, 2: 3, 4: 2, 6: 4 };
  if (w <= 0 || h <= 0 || bitDepth !== 8 || !(colorType in bppMap)) {
    throw new Error(`Unsupported PNG format (dims=${w}x${h}, bitDepth=${bitDepth}, colorType=${colorType}) in ${pngPath}`);
  }
  if (interlaceMethod !== 0) {
    throw new Error(`Unsupported interlaced PNG (interlaceMethod=${interlaceMethod}, expected 0 non-interlaced) in ${pngPath}`);
  }
  const bpp = bppMap[colorType];
  const stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  if (raw.length < h * (stride + 1)) {
    throw new Error(`Truncated PNG image data (${raw.length} < ${h * (stride + 1)}) in ${pngPath}`);
  }
  const recon = Buffer.alloc(h * stride);

  for (let y = 0; y < h; y++) {
    const ftype = raw[y * (stride + 1)];
    if (ftype > 4) {
      throw new Error(`Invalid PNG scanline filter type ${ftype} at row ${y} in ${pngPath}`);
    }
    const srcOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[srcOff + x];
      const a = x >= bpp ? recon[dstOff + x - bpp] : 0;
      const b = y > 0 ? recon[dstOff - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[dstOff - stride + x - bpp] : 0;
      let out = val;
      if (ftype === 1) out = (val + a) & 0xff;
      else if (ftype === 2) out = (val + b) & 0xff;
      else if (ftype === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (ftype === 4) out = (val + paeth(a, b, c)) & 0xff;
      recon[dstOff + x] = out;
    }
  }

  if (colorType === 2) return { w, h, rgb: recon };
  const rgb = Buffer.alloc(w * h * 3);
  if (colorType === 0) {
    for (let i = 0; i < w * h; i++) {
      const g = recon[i];
      rgb[i * 3] = g;
      rgb[i * 3 + 1] = g;
      rgb[i * 3 + 2] = g;
    }
    return { w, h, rgb };
  }
  if (colorType === 4) {
    for (let i = 0; i < w * h; i++) {
      const g = recon[i * 2];
      const a = recon[i * 2 + 1] / 255;
      const inv = 1 - a;
      rgb[i * 3] = a >= 0.999 ? g : Math.round(g * a + 8 * inv);
      rgb[i * 3 + 1] = a >= 0.999 ? g : Math.round(g * a + 10 * inv);
      rgb[i * 3 + 2] = a >= 0.999 ? g : Math.round(g * a + 14 * inv);
    }
    return { w, h, rgb };
  }
  for (let i = 0; i < w * h; i++) {
    const a = recon[i * 4 + 3] / 255;
    if (a >= 0.999) {
      rgb[i * 3] = recon[i * 4];
      rgb[i * 3 + 1] = recon[i * 4 + 1];
      rgb[i * 3 + 2] = recon[i * 4 + 2];
    } else {
      const inv = 1 - a;
      rgb[i * 3] = Math.round(recon[i * 4] * a + 8 * inv);
      rgb[i * 3 + 1] = Math.round(recon[i * 4 + 1] * a + 10 * inv);
      rgb[i * 3 + 2] = Math.round(recon[i * 4 + 2] * a + 14 * inv);
    }
  }
  return { w, h, rgb };
}

function encodePngRgb(rgb, w, h, outPath) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = w * 3;
  const scan = Buffer.alloc(h * (stride + 1));
  for (let y = 0; y < h; y++) {
    scan[y * (stride + 1)] = 0;
    rgb.copy(scan, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(scan, { level: 6 });
  const png = Buffer.concat([PNG_SIG, makeChunk('IHDR', ihdr), makeChunk('IDAT', idat), makeChunk('IEND', Buffer.alloc(0))]);
  fs.writeFileSync(outPath, png);
}

function resizeRgbBilinear(src, sw, sh, dw, dh) {
  const dst = Buffer.alloc(dw * dh * 3);
  const rx = sw / dw;
  const ry = sh / dh;
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, Math.max(0, (y + 0.5) * ry - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, Math.max(0, (x + 0.5) * rx - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const fx = sx - x0;
      const o00 = (y0 * sw + x0) * 3;
      const o10 = (y0 * sw + x1) * 3;
      const o01 = (y1 * sw + x0) * 3;
      const o11 = (y1 * sw + x1) * 3;
      const d = (y * dw + x) * 3;
      for (let c = 0; c < 3; c++) {
        const top = src[o00 + c] * (1 - fx) + src[o10 + c] * fx;
        const bot = src[o01 + c] * (1 - fx) + src[o11 + c] * fx;
        dst[d + c] = Math.round(top * (1 - fy) + bot * fy);
      }
    }
  }
  return dst;
}

function cropAndScale2xFallback(img, cx, cy, cw, ch, outPath) {
  const cropped = Buffer.alloc(cw * ch * 3);
  for (let y = 0; y < ch; y++) {
    const srcOff = ((cy + y) * img.w + cx) * 3;
    img.rgb.copy(cropped, y * cw * 3, srcOff, srcOff + cw * 3);
  }
  const scaled = resizeRgbBilinear(cropped, cw, ch, cw * 2, ch * 2);
  encodePngRgb(scaled, cw * 2, ch * 2, outPath);
}

const GLYPHS_5X7 = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '00110', '00110'],
  ':': ['00000', '00110', '00110', '00000', '00110', '00110', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
};

function blendRect(buf, imgW, imgH, x0, y0, rw, rh, rgb, alpha) {
  const sx = Math.max(0, Math.round(x0));
  const sy = Math.max(0, Math.round(y0));
  const ex = Math.min(imgW, Math.round(x0 + rw));
  const ey = Math.min(imgH, Math.round(y0 + rh));
  const inv = 1 - alpha;
  for (let y = sy; y < ey; y++) {
    let off = (y * imgW + sx) * 3;
    for (let x = sx; x < ex; x++) {
      buf[off] = Math.round(buf[off] * inv + rgb[0] * alpha);
      buf[off + 1] = Math.round(buf[off + 1] * inv + rgb[1] * alpha);
      buf[off + 2] = Math.round(buf[off + 2] * inv + rgb[2] * alpha);
      off += 3;
    }
  }
}

function drawRectStrokeRgb(buf, imgW, imgH, x0, y0, rw, rh, rgb, thickness = 2, alpha = 0.92) {
  blendRect(buf, imgW, imgH, x0, y0, rw, thickness, rgb, alpha);
  blendRect(buf, imgW, imgH, x0, y0 + rh - thickness, rw, thickness, rgb, alpha);
  blendRect(buf, imgW, imgH, x0, y0, thickness, rh, rgb, alpha);
  blendRect(buf, imgW, imgH, x0 + rw - thickness, y0, thickness, rh, rgb, alpha);
}

function drawLineRgb(buf, imgW, imgH, x0, y0, x1, y1, rgb, thickness = 2, alpha = 0.95) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  const r = Math.max(1, Math.round(thickness / 2));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const cx = x0 + (x1 - x0) * t;
    const cy = y0 + (y1 - y0) * t;
    blendRect(buf, imgW, imgH, cx - r, cy - r, r * 2, r * 2, rgb, alpha);
  }
}

function drawArrowRgb(buf, imgW, imgH, x0, y0, x1, y1, rgb, thickness = 3) {
  drawLineRgb(buf, imgW, imgH, x0, y0, x1, y1, rgb, thickness, 0.96);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 6) return;
  const ux = dx / len;
  const uy = dy / len;
  const headLen = Math.min(18, Math.max(8, len * 0.28));
  const wing = headLen * 0.52;
  drawLineRgb(buf, imgW, imgH, x1, y1, x1 - ux * headLen + uy * wing, y1 - uy * headLen - ux * wing, rgb, thickness, 0.96);
  drawLineRgb(buf, imgW, imgH, x1, y1, x1 - ux * headLen - uy * wing, y1 - uy * headLen + ux * wing, rgb, thickness, 0.96);
}

function drawCrosshairRgb(buf, imgW, imgH, cx, cy, arm, rgb, thickness = 2) {
  blendRect(buf, imgW, imgH, cx - arm, cy - thickness * 0.5, arm * 2, thickness, rgb, 0.96);
  blendRect(buf, imgW, imgH, cx - thickness * 0.5, cy - arm, thickness, arm * 2, rgb, 0.96);
}

function drawBadge(buf, imgW, imgH, x0, y0, label, scale = 3) {
  const chars = String(label).toUpperCase().split('').filter((c) => GLYPHS_5X7[c]);
  if (chars.length === 0) return;
  const pad = Math.max(4, scale * 2);
  const bw = chars.length * (6 * scale) - scale + pad * 2;
  const bh = 7 * scale + pad * 2;
  blendRect(buf, imgW, imgH, x0, y0, bw, bh, [12, 16, 24], 0.84);
  let cx = x0 + pad;
  for (const ch of chars) {
    const rows = GLYPHS_5X7[ch];
    for (let ry = 0; ry < 7; ry++) {
      for (let rx = 0; rx < 5; rx++) {
        if (rows[ry][rx] === '1') {
          blendRect(buf, imgW, imgH, cx + rx * scale, y0 + pad + ry * scale, scale, scale, [252, 246, 224], 1);
        }
      }
    }
    cx += 6 * scale;
  }
}

function analyzeFrameLuma(rgb) {
  const pxCount = Math.max(1, Math.floor(rgb.length / 3));
  let sum = 0;
  let sumSq = 0;
  let clipWhite = 0;
  let nearBlack = 0;
  for (let i = 0; i < pxCount; i++) {
    const r = rgb[i * 3];
    const g = rgb[i * 3 + 1];
    const b = rgb[i * 3 + 2];
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sum += y;
    sumSq += y * y;
    if (r >= 250 && g >= 250 && b >= 250) clipWhite++;
    if (r <= 4 && g <= 4 && b <= 4) nearBlack++;
  }
  const mean = sum / pxCount;
  const std = Math.sqrt(Math.max(0, sumSq / pxCount - mean * mean));
  return {
    mean,
    std,
    clipWhitePct: (clipWhite / pxCount) * 100,
    nearBlackPct: (nearBlack / pxCount) * 100,
  };
}

function evaluateLumaExposureRisk(lumaFull, lumaThumb, item = {}) {
  const warnings = [];
  const isBlankDeadFrame = !item.allowBlank && lumaThumb.std < 1.2 && (lumaThumb.mean < 3 || lumaThumb.mean > 252);
  if (isBlankDeadFrame) {
    warnings.push(`疑似纯黑/纯白死帧 (mean=${lumaThumb.mean.toFixed(1)}, std=${lumaThumb.std.toFixed(2)})，请目视复核！`);
  }
  const isDarkScene = lumaFull.mean < 90;
  const maxClip = item.maxClipPct ?? (isDarkScene ? 1.8 : 8.5);
  const isOverexposed = !item.allowHighKey && lumaFull.clipWhitePct > maxClip;
  if (isOverexposed) {
    warnings.push(
      `${isDarkScene ? '暗底局部' : '局部'}高光死白过曝占比 ${lumaFull.clipWhitePct.toFixed(2)}% > ${maxClip}%（请 2× 放大检查人物/高光是否漂白吞字）！`
    );
  }
  return { isBlankDeadFrame, isOverexposed, maxClip, isDarkScene, warnings };
}

function parseQuickFramesFlag(spec, fps, durationInFrames) {
  if (typeof spec !== 'string') {
    throw new Error(`Invalid --frames '${String(spec)}' (expected comma-separated seconds, MM:SS, or f<frame>)`);
  }
  const trimmedSpec = spec.trim();
  if (!trimmedSpec) {
    throw new Error(`Invalid --frames '${spec}' (empty value; expected seconds, MM:SS, or f<frame>)`);
  }
  const safeFps = fps > 0 ? fps : 30;
  const maxIdx = Math.max(0, durationInFrames - 1);
  const items = [];
  const rawParts = trimmedSpec.split(',').map((s) => s.trim());
  if (rawParts.length === 0 || rawParts.some((s) => s.length === 0)) {
    throw new Error(`Invalid --frames '${spec}' (contains empty frame token; expected comma-separated seconds, MM:SS, or f<frame>)`);
  }
  for (let i = 0; i < rawParts.length; i++) {
    const tok = rawParts[i];
    let rawFrame = NaN;
    let labelTag = tok;
    if (/^[fF]\d+$/.test(tok)) {
      rawFrame = Number(tok.slice(1));
      labelTag = `f${rawFrame}`;
    } else if (/^\d{1,2}:\d{2}(?:\.\d+)?$/.test(tok)) {
      const [mm, ss] = tok.split(':');
      const minPart = Number(mm);
      const secPart = Number(ss);
      if (Number.isFinite(minPart) && Number.isFinite(secPart) && minPart >= 0 && secPart >= 0 && secPart < 60) {
        const sec = minPart * 60 + secPart;
        rawFrame = Math.round(sec * safeFps);
        labelTag = `${sec.toFixed(1)}s`;
      }
    } else if (/^(?:\d+(?:\.\d+)?|\.\d+)s?$/i.test(tok)) {
      const cleaned = tok.replace(/s$/i, '');
      const sec = Number(cleaned);
      if (Number.isFinite(sec) && sec >= 0) {
        rawFrame = Math.round(sec * safeFps);
        labelTag = `${sec.toFixed(1)}s`;
      }
    }
    if (!Number.isFinite(rawFrame) || rawFrame < 0) {
      throw new Error(`Invalid --frames token '${tok}' (expected seconds, MM:SS, or f<frame>)`);
    }
    const requestedFrame = Math.round(rawFrame);
    const frame = Math.max(0, Math.min(maxIdx, requestedFrame));
    const clamped = frame !== requestedFrame;
    const safeTag = labelTag.replace(/[^A-Za-z0-9._-]+/g, '_');
    items.push({
      frame,
      requestedFrame,
      clamped,
      name: `quick_${String(i + 1).padStart(2, '0')}_f${frame}_${safeTag}.png`,
      label: labelTag,
      inputProps: undefined,
      safeZone: false,
      allowBlank: false,
      crops: [],
    });
  }
  return items;
}

function meanRgbDiff(bufA, bufB) {
  if (!bufA || !bufB || bufA.length !== bufB.length) return -1;
  let total = 0;
  for (let i = 0; i < bufA.length; i++) total += Math.abs(bufA[i] - bufB[i]);
  return total / bufA.length;
}

function maxRgbChannelDiff(bufA, bufB) {
  if (!bufA || !bufB || bufA.length !== bufB.length) return -1;
  let maxD = 0;
  for (let i = 0; i < bufA.length; i++) {
    const d = Math.abs(bufA[i] - bufB[i]);
    if (d > maxD) maxD = d;
  }
  return maxD;
}

function analyzeForegroundVisual(rgb, w, h) {
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let bgN = 0;
  const stepX = Math.max(1, Math.floor(w / 32));
  const stepY = Math.max(1, Math.floor(h / 32));
  for (let x = 0; x < w; x += stepX) {
    for (const y of [0, h - 1]) {
      const o = (y * w + x) * 3;
      bgR += rgb[o];
      bgG += rgb[o + 1];
      bgB += rgb[o + 2];
      bgN++;
    }
  }
  for (let y = 0; y < h; y += stepY) {
    for (const x of [0, w - 1]) {
      const o = (y * w + x) * 3;
      bgR += rgb[o];
      bgG += rgb[o + 1];
      bgB += rgb[o + 2];
      bgN++;
    }
  }
  bgR /= Math.max(1, bgN);
  bgG /= Math.max(1, bgN);
  bgB /= Math.max(1, bgN);

  const sampleStep = Math.max(1, Math.floor(Math.min(w, h) / 160));
  let maxSal = 0;
  for (let y = 0; y < h; y += sampleStep) {
    for (let x = 0; x < w; x += sampleStep) {
      const o = (y * w + x) * 3;
      const sal = Math.abs(rgb[o] - bgR) + Math.abs(rgb[o + 1] - bgG) + Math.abs(rgb[o + 2] - bgB);
      if (sal > maxSal) maxSal = sal;
    }
  }
  const thresh = Math.max(26, maxSal * 0.24);

  let wSum = 0;
  let sumX = 0;
  let sumY = 0;
  let fgSamples = 0;
  let totalSamples = 0;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  let leftWeight = 0;
  let rightWeight = 0;

  for (let y = 0; y < h; y += sampleStep) {
    for (let x = 0; x < w; x += sampleStep) {
      totalSamples++;
      const o = (y * w + x) * 3;
      const sal = Math.abs(rgb[o] - bgR) + Math.abs(rgb[o + 1] - bgG) + Math.abs(rgb[o + 2] - bgB);
      if (sal < thresh) continue;
      const nx = x / Math.max(1, w - 1);
      const ny = y / Math.max(1, h - 1);
      wSum += sal;
      sumX += nx * sal;
      sumY += ny * sal;
      fgSamples++;
      if (nx < minX) minX = nx;
      if (nx > maxX) maxX = nx;
      if (ny < minY) minY = ny;
      if (ny > maxY) maxY = ny;
      if (nx < 0.5) leftWeight += sal * (0.5 - nx);
      else rightWeight += sal * (nx - 0.5);
    }
  }

  if (wSum <= 1e-6 || fgSamples === 0) {
    return {
      hasForeground: false,
      cx: 0.5,
      cy: 0.5,
      minX: 0.35,
      minY: 0.35,
      maxX: 0.65,
      maxY: 0.65,
      areaRatio: 0,
      diag: 0.3,
      gazeBias: 'center',
    };
  }
  const cx = sumX / wSum;
  const cy = sumY / wSum;
  const bw = Math.max(0.02, maxX - minX);
  const bh = Math.max(0.02, maxY - minY);
  const gazeDelta = (rightWeight - leftWeight) / wSum;
  const gazeBias = Math.abs(gazeDelta) < 0.03 ? 'center' : gazeDelta > 0 ? 'right' : 'left';
  return {
    hasForeground: true,
    cx,
    cy,
    minX,
    minY,
    maxX,
    maxY,
    areaRatio: fgSamples / Math.max(1, totalSamples),
    diag: Math.hypot(bw, bh),
    gazeBias,
  };
}

function analyzeCutPairMetrics(outPrevImg, outEndImg, inStartImg, inNextImg) {
  const fOutPrev = analyzeForegroundVisual(outPrevImg.rgb, outPrevImg.w, outPrevImg.h);
  const fOutEnd = analyzeForegroundVisual(outEndImg.rgb, outEndImg.w, outEndImg.h);
  const fInStart = analyzeForegroundVisual(inStartImg.rgb, inStartImg.w, inStartImg.h);
  const fInNext = analyzeForegroundVisual(inNextImg.rgb, inNextImg.w, inNextImg.h);

  const outVel = [fOutEnd.cx - fOutPrev.cx, fOutEnd.cy - fOutPrev.cy];
  const inVel = [fInNext.cx - fInStart.cx, fInNext.cy - fInStart.cy];
  const outSpd = Math.hypot(outVel[0], outVel[1]);
  const inSpd = Math.hypot(inVel[0], inVel[1]);
  const scaleRatio = fOutEnd.diag > 0.02 ? fInStart.diag / fOutEnd.diag : 1;
  const centerDelta = Math.hypot(fInStart.cx - fOutEnd.cx, fInStart.cy - fOutEnd.cy);
  const rgbDiff = meanRgbDiff(
    resizeRgbBilinear(outEndImg.rgb, outEndImg.w, outEndImg.h, 64, 36),
    resizeRgbBilinear(inStartImg.rgb, inStartImg.w, inStartImg.h, 64, 36)
  );

  const advisories = [];
  if (outSpd > 0.008 && inSpd > 0.008) {
    const dot = (outVel[0] * inVel[0] + outVel[1] * inVel[1]) / (outSpd * inSpd);
    if (dot < -0.25) {
      advisories.push(`运动方向反向 (dot=${dot.toFixed(2)}，若非刻意反打建议确认视向衔接)`);
    }
  }
  if (Math.abs(fInStart.cx - fOutEnd.cx) > 0.34) {
    advisories.push(`切点水平跨度较大 (OUT=${fOutEnd.cx.toFixed(2)} -> IN=${fInStart.cx.toFixed(2)})`);
  }
  if (scaleRatio < 0.55 || scaleRatio > 1.85) {
    advisories.push(`景别比例跨度较大 (scaleRatio=${scaleRatio.toFixed(2)})`);
  } else if (scaleRatio > 0.88 && scaleRatio < 1.12 && centerDelta < 0.04 && rgbDiff < 8.0) {
    advisories.push(`前后构图高度接近 (scaleRatio=${scaleRatio.toFixed(2)}, diff=${rgbDiff.toFixed(1)}，注意防同景别跳切)`);
  }

  return { fOutEnd, fInStart, outVel, inVel, scaleRatio, centerDelta, advisories };
}

function drawVisualGuidesOnCopy(img, fg, vel, colorRgb, labelText) {
  const buf = Buffer.from(img.rgb);
  const { w, h } = img;
  const bx = Math.round(fg.minX * w);
  const by = Math.round(fg.minY * h);
  const bw = Math.max(12, Math.round((fg.maxX - fg.minX) * w));
  const bh = Math.max(12, Math.round((fg.maxY - fg.minY) * h));
  drawRectStrokeRgb(buf, w, h, bx, by, bw, bh, colorRgb, Math.max(2, Math.round(h * 0.003)), 0.9);
  const cxPx = Math.round(fg.cx * w);
  const cyPx = Math.round(fg.cy * h);
  drawCrosshairRgb(buf, w, h, cxPx, cyPx, Math.max(10, Math.round(h * 0.02)), [255, 255, 255], 2);
  const vx = Math.round(vel[0] * w * 6);
  const vy = Math.round(vel[1] * h * 6);
  if (Math.hypot(vx, vy) >= 6) {
    drawArrowRgb(buf, w, h, cxPx, cyPx, cxPx + vx, cyPx + vy, [255, 210, 72], Math.max(2, Math.round(h * 0.004)));
  }
  drawBadge(buf, w, h, 14, 14, `${labelText} ${fg.gazeBias}`, h >= 720 ? 3 : 2);
  return { w, h, rgb: buf };
}

function composeCutPairCard(outPrevImg, outEndImg, inStartImg, inNextImg, metrics, outPath, tileW = 640) {
  const outAnnotated = drawVisualGuidesOnCopy(outEndImg, metrics.fOutEnd, metrics.outVel, [72, 226, 255], 'OUT');
  const inAnnotated = drawVisualGuidesOnCopy(inStartImg, metrics.fInStart, metrics.inVel, [255, 136, 92], 'IN');
  const tileH = Math.max(2, Math.round((outEndImg.h * tileW) / outEndImg.w));
  const gap = 12;
  const outW = tileW * 2 + gap * 3;
  const outH = tileH + gap * 2;
  const canvas = Buffer.alloc(outW * outH * 3);
  for (let i = 0; i < outW * outH; i++) {
    canvas[i * 3] = 16;
    canvas[i * 3 + 1] = 20;
    canvas[i * 3 + 2] = 28;
  }
  const panels = [outAnnotated, inAnnotated];
  for (let idx = 0; idx < panels.length; idx++) {
    const d = panels[idx];
    const tile = resizeRgbBilinear(d.rgb, d.w, d.h, tileW, tileH);
    const dx = gap + idx * (tileW + gap);
    const rowBytes = tileW * 3;
    for (let y = 0; y < tileH; y++) {
      tile.copy(canvas, ((gap + y) * outW + dx) * 3, y * rowBytes, (y + 1) * rowBytes);
    }
  }
  encodePngRgb(canvas, outW, outH, outPath);
}

function adaptAndClampTargetFrame(item, durationInFrames) {
  const maxIdx = Math.max(0, durationInFrames - 1);
  if (typeof item.fraction === 'number' && Number.isFinite(item.fraction)) {
    const f = Math.round(maxIdx * Math.max(0, Math.min(1, item.fraction)));
    return { frame: Math.max(0, Math.min(maxIdx, f)), clamped: false, originalFrame: f };
  }
  const raw = Math.round(Number(item.frame ?? 0));
  const clampedFrame = Math.max(0, Math.min(maxIdx, raw));
  return { frame: clampedFrame, clamped: clampedFrame !== raw, originalFrame: raw };
}

// A renderer samples frame n at n / fps. Preserve integer boundaries despite floating-point noise.
function firstFrameAtOrAfter(sec, fps) {
  const frame = sec * fps;
  const nearest = Math.round(frame);
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(frame)) * 2;
  return Math.abs(frame - nearest) <= tolerance ? nearest : Math.ceil(frame);
}

function framesAroundCut(cutSec, fps, lastFrame) {
  const firstIncoming = firstFrameAtOrAfter(cutSec, fps);
  if (firstIncoming <= 0 || firstIncoming > lastFrame) return null;
  return [
    Math.max(0, firstIncoming - 2),
    firstIncoming - 1,
    firstIncoming,
    Math.min(lastFrame, firstIncoming + 1),
  ];
}

function parseOnlyRangeFrames(rangeStr, fps) {
  if (rangeStr === undefined || rangeStr === null) return null;
  if (typeof rangeStr !== 'string') {
    throw new Error(`Invalid --only-range '${String(rangeStr)}' (expected <startSec-endSec>)`);
  }
  const trimmed = rangeStr.trim();
  if (!trimmed) {
    throw new Error(`Invalid --only-range '${rangeStr}' (empty value; expected <startSec-endSec>)`);
  }
  const parts = trimmed.split('-');
  if (parts.length !== 2 || parts[0].trim() === '' || parts[1].trim() === '') {
    throw new Error(`Invalid --only-range '${rangeStr}' (expected <startSec-endSec>)`);
  }
  const s = Number(parts[0]);
  const e = Number(parts[1]);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s || s < 0) {
    throw new Error(`Invalid --only-range '${rangeStr}'`);
  }
  return {
    startFrame: Math.max(0, Math.round(s * fps)),
    endFrame: Math.max(0, Math.round(e * fps)),
    startSec: s,
    endSec: e,
  };
}

function parseCutPairsFlag(rawVal) {
  if (rawVal === undefined || rawVal === null || rawVal === true || rawVal === false) return null;
  if (typeof rawVal !== 'string') {
    throw new Error(`Invalid --cut-pairs '${String(rawVal)}' (expected auto or comma-separated positive seconds)`);
  }
  const trimmed = rawVal.trim();
  if (!trimmed) {
    throw new Error(`Invalid --cut-pairs '${rawVal}' (empty value; expected auto or comma-separated positive seconds)`);
  }
  if (trimmed === 'auto') return 'auto';
  const parsed = [];
  for (const tok of trimmed.split(',')) {
    const part = tok.trim();
    const n = /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(part) ? Number(part) : NaN;
    if (!Number.isFinite(n) || n <= 0) {
      throw new Error(`Invalid --cut-pairs token '${part || rawVal}' (expected finite positive seconds)`);
    }
    parsed.push(n);
  }
  return parsed;
}

function parseCheckOrderFlag(rawVal) {
  if (rawVal === undefined || rawVal === null) return null;
  if (typeof rawVal !== 'string' || !rawVal.includes(',')) {
    throw new Error(`Invalid --check-order '${String(rawVal)}' (expected <warmFrame,targetFrame>)`);
  }
  const parts = rawVal.split(',').map((x) => x.trim());
  if (parts.length !== 2 || parts[0] === '' || parts[1] === '') {
    throw new Error(`Invalid --check-order '${rawVal}' (expected <warmFrame,targetFrame>)`);
  }
  const wf = Number(parts[0]);
  const tf = Number(parts[1]);
  if (!Number.isInteger(wf) || !Number.isInteger(tf) || wf < 0 || tf < 0) {
    throw new Error(`Invalid --check-order '${rawVal}' (frames must be finite integers >= 0)`);
  }
  if (wf === tf) {
    throw new Error(`Invalid --check-order '${rawVal}' (warmFrame and targetFrame must differ)`);
  }
  return { warmFrame: wf, targetFrame: tf, label: `CLI(${wf}->${tf})`, maxChannelDiff: 2 };
}

const VALID_REMOTION_GL_BACKENDS = new Set(['angle', 'egl', 'swiftshader', 'swangle', 'vulkan', 'angle-egl', 'auto']);

function resolveGlBackendForStills(cliFlags, envObj = process.env, platform = process.platform) {
  let raw = cliFlags?.gl;
  if (raw === true || (typeof raw === 'string' && raw.trim() === '')) {
    throw new Error(`Invalid --gl '${String(raw)}' (expected angle|egl|swiftshader|swangle|vulkan|angle-egl|auto)`);
  }
  if (typeof raw !== 'string') {
    const envGl = envObj?.REMOTION_GL;
    if (typeof envGl === 'string' && envGl.trim()) raw = envGl;
  }
  if (typeof raw === 'string') {
    const gl = raw.trim().toLowerCase();
    if (!VALID_REMOTION_GL_BACKENDS.has(gl)) {
      throw new Error(`Unsupported --gl '${raw}' (expected angle|egl|swiftshader|swangle|vulkan|angle-egl|auto)`);
    }
    return gl === 'auto' ? null : gl;
  }
  return platform === 'win32' ? 'angle' : null;
}

function computeFileSha256(filePath) {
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

const STILLS_INTERNAL_SKIP_DIRS = new Set(['node_modules', '.git', '.remotion', '__pycache__', '.cache']);
const STILLS_ROOT_SKIP_DIRS = new Set(['out', 'dist', 'build', 'scratch', 'qa_stills', 'coverage', '.next']);
const STILLS_DEP_CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.css', '.scss', '.sass', '.less']);
const STILLS_DEP_TRY_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.json', '.css', '.scss', '.sass', '.less'];

function normFsKeyStills(p) {
  const abs = path.resolve(p);
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

function isWithinProjStills(projDir, candAbs) {
  const resProj = path.resolve(projDir);
  const resCand = path.resolve(candAbs);
  const rel = path.relative(resProj, resCand);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
  const parts = rel.split(/[\\/]/).filter(Boolean);
  if (parts.some((seg) => STILLS_INTERNAL_SKIP_DIRS.has(seg.toLowerCase()))) return false;
  if (parts.length > 0 && STILLS_ROOT_SKIP_DIRS.has(parts[0].toLowerCase())) return false;
  try {
    const realProj = fs.realpathSync(resProj);
    const realCand = fs.realpathSync(resCand);
    const r = path.relative(realProj, realCand);
    return r !== '' && r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r);
  } catch {
    return false;
  }
}

function collectLocalImportedFilesForStills(projectDir, seedFiles = [], maxFiles = 2000) {
  const resProj = path.resolve(projectDir);
  const allowedRoots = [resProj];
  for (const s of seedFiles) {
    if (!s) continue;
    const resAbs = path.resolve(s);
    if (!isWithinProjStills(resProj, resAbs) && fs.statSync(resAbs, { throwIfNoEntry: false })?.isFile()) {
      const extRoot = path.dirname(resAbs);
      if (path.dirname(extRoot) !== extRoot && !allowedRoots.includes(extRoot)) {
        allowedRoots.push(extRoot);
      }
    }
  }
  const isWithinAnyRoot = (candAbs) => allowedRoots.some((rootDir) => isWithinProjStills(rootDir, candAbs));
  const visited = new Map();
  const queue = [];
  const enqueue = (absFile) => {
    if (!absFile || visited.size >= maxFiles) return;
    const resAbs = path.resolve(absFile);
    if (!isWithinAnyRoot(resAbs) || !fs.statSync(resAbs, { throwIfNoEntry: false })?.isFile()) return;
    const key = normFsKeyStills(resAbs);
    if (visited.has(key)) return;
    visited.set(key, resAbs);
    queue.push(resAbs);
  };
  // 遍历上限用于额外发现的依赖，不能截掉已经找到的源码或联接文件。
  const srcFiles = collectRenderInputs(resProj, path.join(resProj, 'src'), STILLS_INTERNAL_SKIP_DIRS);
  maxFiles += srcFiles.length + seedFiles.length;
  for (const file of srcFiles) enqueue(file);
  for (const s of seedFiles) enqueue(s);

  const cssExts = new Set(['.css', '.scss', '.sass', '.less']);
  const jsExts = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts']);
  const isCssRelSpec = (s) => {
    if (!s || s.startsWith('#') || s.startsWith('/') || s.startsWith('\\')) return false;
    return !/^(?:[a-z][a-z0-9+.-]*:|\/\/|var\(|env\()/i.test(s);
  };
  const resolveRel = (fromFileAbs, rawSpec, allowBare = false) => {
    const clean = String(rawSpec || '').split(/[?#]/)[0].trim();
    if (!clean) return null;
    const isExplicitRel = clean.startsWith('./') || clean.startsWith('../') || clean === '.' || clean === '..';
    if (!isExplicitRel && !(allowBare && isCssRelSpec(clean))) return null;
    const base = path.resolve(path.dirname(fromFileAbs), clean);
    const cands = [base];
    const baseExt = path.extname(base).toLowerCase();
    if (/\.(?:mjs|cjs|js|jsx)$/i.test(base)) {
      const stem = base.slice(0, -baseExt.length);
      const alts = baseExt === '.js' ? ['.ts', '.tsx'] : baseExt === '.jsx' ? ['.tsx'] : baseExt === '.mjs' ? ['.mts'] : ['.cts'];
      for (const alt of alts) cands.push(`${stem}${alt}`);
    }
    if (!baseExt || !STILLS_DEP_TRY_EXTS.includes(baseExt)) {
      for (const e of STILLS_DEP_TRY_EXTS) cands.push(`${base}${e}`);
      for (const e of STILLS_DEP_TRY_EXTS) cands.push(path.join(base, `index${e}`));
    }
    return cands.find((c) => fs.statSync(c, { throwIfNoEntry: false })?.isFile() && isWithinAnyRoot(c)) || null;
  };
  const stripCssComments = (src, allowLineComments) => {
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
  };
  const extractCssRelativeSpecs = (rawCss, allowLineComments) => {
    const clean = stripCssComments(rawCss, allowLineComments);
    const specs = new Set();
    const addCssSpec = (val) => {
      const trimmed = String(val || '').trim();
      if (isCssRelSpec(trimmed)) specs.add(trimmed.startsWith('.') ? trimmed : `./${trimmed}`);
    };
    let idx = 0;
    while (idx < clean.length) {
      const ch = clean[idx];
      if (ch === '\'' || ch === '"') {
        idx += 1;
        while (idx < clean.length) {
          if (clean[idx] === '\\') { idx += 2; continue; }
          if (clean[idx] === ch) { idx += 1; break; }
          idx += 1;
        }
        continue;
      }
      if (ch === '@' && clean.slice(idx, idx + 7).toLowerCase() === '@import' && !/[A-Za-z0-9_-]/.test(clean[idx + 7] || '')) {
        let j = idx + 7;
        while (j < clean.length && /\s/.test(clean[j])) j += 1;
        if (clean.slice(j, j + 3).toLowerCase() === 'url' && /^\s*\(/.test(clean.slice(j + 3))) {
          const parenOpen = clean.indexOf('(', j + 3);
          const closeM = clean.slice(parenOpen + 1).match(/^\s*(?:(['"])([^'"\r\n]+)\1|([^'")\s\r\n]+))\s*\)/);
          if (closeM) {
            addCssSpec(closeM[2] ?? closeM[3] ?? '');
            idx = parenOpen + 1 + closeM[0].length;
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
            idx = k + 1;
            continue;
          }
        }
      }
      if ((ch === 'u' || ch === 'U') && clean.slice(idx, idx + 3).toLowerCase() === 'url') {
        const prev = idx > 0 ? clean[idx - 1] : '';
        if (!/[A-Za-z0-9_-]/.test(prev)) {
          const rest = clean.slice(idx + 3);
          const um = rest.match(/^\s*\(\s*(?:(['"])([^'"\r\n]+)\1|([^'")\s\r\n]+))\s*\)/);
          if (um) {
            addCssSpec(um[2] ?? um[3] ?? '');
            idx += 3 + um[0].length;
            continue;
          }
        }
      }
      idx += 1;
    }
    return [...specs];
  };
  const canPrecedeRegex = (lastSig, prevSig, word, wordAfterDot) => {
    if (!lastSig) return true;
    if ('([{:;,?=!&|^~+-*%'.includes(lastSig)) {
      if ((lastSig === '+' && prevSig === '+') || (lastSig === '-' && prevSig === '-')) return false;
      return true;
    }
    if (lastSig === '>' && prevSig === '=') return true;
    if (lastSig === '/') return prevSig !== '/';
    if (
      !wordAfterDot &&
      /^(?:return|throw|case|default|in|instanceof|typeof|void|delete|new|else|do|await|yield)$/.test(word)
    ) {
      return true;
    }
    return false;
  };
  const tryScanRegex = (text, start) => {
    let k = start + 1;
    let inClass = false;
    while (k < text.length) {
      const c = text[k];
      if (c === '\r' || c === '\n') return -1;
      if (c === '\\') {
        if (k + 1 >= text.length || text[k + 1] === '\r' || text[k + 1] === '\n') return -1;
        k += 2;
        continue;
      }
      if (c === '[') inClass = true;
      else if (c === ']' && inClass) inClass = false;
      else if (c === '/' && !inClass) {
        if (k === start + 1) return -1;
        let end = k + 1;
        while (end < text.length && /[A-Za-z]/.test(text[end])) end += 1;
        return end;
      }
      k += 1;
    }
    return -1;
  };
  const tokenizeJs = (rawSrc) => {
    const tokens = [];
    let i = 0;
    const tplStack = [];
    let lastSig = '';
    let prevSig = '';
    let lastWord = '';
    let wordAfterDot = false;
    const pushSig = (ch) => {
      prevSig = lastSig;
      lastSig = ch;
    };
    const scanQuoted = (q, startIdx) => {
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
        if (c === q) return { val, nextIdx: k + 1 };
        if (c === '\n' || c === '\r') return { val, nextIdx: k };
        val += c;
        k += 1;
      }
      return { val, nextIdx: k };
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
          tokens.push(finished.hasExpr ? { kind: 'tpl_end', value: '' } : { kind: 'tpl', value: finished.rawText });
          pushSig('0');
          lastWord = '';
          wordAfterDot = false;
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
          i += 2;
          continue;
        }
        if (!topTpl.hasExpr) topTpl.rawText += ch;
        i += 1;
        continue;
      }
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < rawSrc.length && !(rawSrc[i] === '*' && rawSrc[i + 1] === '/')) i += 1;
        i = Math.min(rawSrc.length, i + 2);
        continue;
      }
      if (ch === '/' && next === '/') {
        i += 2;
        while (i < rawSrc.length && rawSrc[i] !== '\n' && rawSrc[i] !== '\r') i += 1;
        continue;
      }
      if (ch === '/' && canPrecedeRegex(lastSig, prevSig, lastWord, wordAfterDot)) {
        const endRe = tryScanRegex(rawSrc, i);
        if (endRe > i) {
          tokens.push({ kind: 'regex', value: rawSrc.slice(i, endRe) });
          prevSig = '';
          lastSig = '0';
          lastWord = '';
          wordAfterDot = false;
          i = endRe;
          continue;
        }
      }
      if (ch === '\'' || ch === '"') {
        const res = scanQuoted(ch, i);
        tokens.push({ kind: 'str', value: res.val });
        pushSig('0');
        lastWord = '';
        wordAfterDot = false;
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
        i = end;
        continue;
      }
      tokens.push({ kind: 'punct', value: ch });
      if (ch !== '.') lastWord = '';
      wordAfterDot = false;
      pushSig(ch);
      i += 1;
    }
    return tokens;
  };
  const extractJsRelativeSpecs = (rawSource) => {
    const specs = new Set();
    const addRelSpec = (val) => {
      const trimmed = String(val || '').trim();
      if (trimmed.startsWith('./') || trimmed.startsWith('../') || trimmed === '.' || trimmed === '..') {
        specs.add(trimmed);
      }
    };
    const tokens = tokenizeJs(rawSource);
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
  };
  for (let i = 0; i < queue.length && visited.size < maxFiles; i++) {
    const cur = queue[i];
    const ext = path.extname(cur).toLowerCase();
    const isCss = cssExts.has(ext);
    const isJs = jsExts.has(ext);
    if (!STILLS_DEP_CODE_EXTS.has(ext) && !isCss && !isJs) continue;
    let src = '';
    try {
      src = fs.readFileSync(cur, 'utf8');
    } catch {
      continue;
    }
    const rawSpecs = isCss
      ? extractCssRelativeSpecs(src, ext !== '.css')
      : isJs
      ? extractJsRelativeSpecs(src)
      : [];
    for (const val of rawSpecs) {
      const resolved = resolveRel(cur, val, isCss);
      if (resolved) enqueue(resolved);
    }
  }
  return [...visited.values()];
}

function parsePropsInputForStills(rawProps) {
  if (rawProps === true) throw new Error('--props 缺少文件路径或 JSON 内容');
  if (typeof rawProps !== 'string') return {};
  const raw = rawProps.replace(/^\uFEFF/, '').trim();
  if (!raw) throw new Error('--props 参数不能为空');
  let parsed;
  if (raw.startsWith('{')) {
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`--props 内联 JSON 解析失败: ${err?.message || String(err)}`);
    }
  } else {
    const abs = path.resolve(raw);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new Error(`--props 文件不存在: ${abs}`);
    }
    const text = fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!text) throw new Error(`--props 文件为空: ${abs}`);
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`--props 文件 JSON 解析失败 (${abs}): ${err?.message || String(err)}`);
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('--props 必须解析为 JSON 对象');
  }
  return parsed;
}

function computeSourceCodeHashForStills(projectDir, entryRel, entryAbs) {
  const resProj = path.resolve(projectDir);
  const hashFiles = new Set(
    collectLocalImportedFilesForStills(resProj, entryAbs ? [entryAbs] : []).map((fp) => path.resolve(fp))
  );
  for (const cfgRel of [
    'remotion.config.ts',
    'remotion.config.js',
    'remotion.config.mjs',
    'remotion.config.cjs',
    'tsconfig.json',
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
  ]) {
    const cfgAbs = path.join(resProj, cfgRel);
    try {
      if (fs.existsSync(cfgAbs) && fs.statSync(cfgAbs).isFile()) {
        hashFiles.add(path.resolve(cfgAbs));
      }
    } catch {
      // skip unreadable config file
    }
  }
  const allFiles = [...hashFiles];
  allFiles.sort((a, b) =>
    path.relative(resProj, a).replace(/\\/g, '/').localeCompare(path.relative(resProj, b).replace(/\\/g, '/'), 'en')
  );
  const h = crypto.createHash('sha256');
  h.update(entryRel).update('\0');
  for (const fp of allFiles) {
    const rel = path.relative(resProj, fp).replace(/\\/g, '/');
    h.update(`${rel}:${fs.statSync(fp).size}:${computeFileSha256(fp)}\n`);
  }
  return h.digest('hex').slice(0, 16);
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

function computeDirHash(dirPath, exts) {
  const h = crypto.createHash('sha256');
  const collected = collectRenderInputs(path.dirname(dirPath), dirPath, STILLS_INTERNAL_SKIP_DIRS)
    .filter((file) => !exts || exts.has(path.extname(file).toLowerCase()));
  collected.sort();
  for (const fp of collected) {
    const rel = path.relative(dirPath, fp).replace(/\\/g, '/');
    h.update(`${rel}:${fs.statSync(fp).size}:${computeFileSha256(fp)}\n`);
  }
  return h.digest('hex').slice(0, 16);
}

function computeObjectHash(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj ?? {})).digest('hex').slice(0, 16);
}

function stableSortForHash(val) {
  if (Array.isArray(val)) return val.map(stableSortForHash);
  if (val && typeof val === 'object') {
    const out = {};
    for (const k of Object.keys(val).sort()) {
      if (val[k] !== undefined) out[k] = stableSortForHash(val[k]);
    }
    return out;
  }
  return val;
}

function computePropsPairHash(resolvedProps, rawInputProps) {
  return computeObjectHash(
    stableSortForHash({
      resolvedProps: resolvedProps ?? {},
      inputProps: rawInputProps ?? {},
    })
  );
}

function evaluateCommonCacheGuards({ existsOnDisk, diskDims, expected, cacheEntry, onlyRange, verifyDiskMatchesExpectedDims }) {
  if (!onlyRange) {
    return { ok: false, reason: 'full-render' };
  }
  if (!existsOnDisk) {
    return { ok: false, reason: 'missing-or-empty-file' };
  }
  if (!diskDims) {
    return { ok: false, reason: 'invalid-png-header' };
  }
  if (verifyDiskMatchesExpectedDims && (diskDims.w !== expected.width || diskDims.h !== expected.height)) {
    return {
      ok: false,
      reason: `dimension-changed(${diskDims.w}x${diskDims.h}->${expected.width}x${expected.height})`,
    };
  }
  if (!cacheEntry) {
    return { ok: false, reason: 'cache-metadata-missing' };
  }
  if (cacheEntry.compId !== expected.compId) {
    return { ok: false, reason: `comp-changed(${cacheEntry.compId}->${expected.compId})` };
  }
  if (cacheEntry.width !== expected.width || cacheEntry.height !== expected.height) {
    return {
      ok: false,
      reason: `dimension-changed(${cacheEntry.width}x${cacheEntry.height}->${expected.width}x${expected.height})`,
    };
  }
  if (
    !verifyDiskMatchesExpectedDims &&
    Number.isFinite(cacheEntry.outWidth) &&
    Number.isFinite(cacheEntry.outHeight) &&
    (diskDims.w !== cacheEntry.outWidth || diskDims.h !== cacheEntry.outHeight)
  ) {
    return {
      ok: false,
      reason: `output-dimension-changed(${diskDims.w}x${diskDims.h}->${cacheEntry.outWidth}x${cacheEntry.outHeight})`,
    };
  }
  if (cacheEntry.fps !== expected.fps || cacheEntry.durationInFrames !== expected.durationInFrames) {
    return { ok: false, reason: 'timeline-or-frame-changed' };
  }
  if (cacheEntry.propsHash !== expected.propsHash) {
    return { ok: false, reason: 'props-changed' };
  }
  const prevAssetHash = cacheEntry.publicAssetHash ?? cacheEntry.mediaAssetHash;
  const expAssetHash = expected.publicAssetHash ?? expected.mediaAssetHash;
  if (prevAssetHash !== expAssetHash) {
    return { ok: false, reason: 'media-asset-changed' };
  }
  if (expected.glBackend !== undefined && cacheEntry.glBackend !== expected.glBackend) {
    return { ok: false, reason: 'gl-backend-changed' };
  }
  if (cacheEntry.sourceCodeHash !== expected.sourceCodeHash) {
    return { ok: false, reason: 'source-code-changed' };
  }
  if (expected.allowBrowserErrors === false) {
    if (
      cacheEntry.allowBrowserErrors !== false ||
      typeof cacheEntry.browserErrorCount !== 'number' ||
      cacheEntry.browserErrorCount > 0
    ) {
      return { ok: false, reason: 'browser-error-policy-mismatch' };
    }
  }
  return { ok: true, reason: null };
}

function collectReservedStillOutputPaths({
  outDir,
  activeTargets = [],
  strips = [],
  uniqueCuts = [],
  compareGroups = [],
  globalSafeZone = false,
  qaReportPath = null,
  cacheManifestPath = null,
}) {
  const reserved = [];
  if (qaReportPath) {
    reserved.push({ path: path.resolve(qaReportPath), kind: 'qa-report', label: path.basename(qaReportPath) });
  }
  if (cacheManifestPath) {
    reserved.push({ path: path.resolve(cacheManifestPath), kind: 'qa-cache', label: path.basename(cacheManifestPath) });
  }
  for (const item of activeTargets) {
    if (!item || !item.name) continue;
    const outPath = path.join(outDir, item.name);
    reserved.push({ path: path.resolve(outPath), kind: 'still-target', label: item.name });
    const stem = item.name.replace(/\.png$/i, '');
    if (item.safeZone || globalSafeZone) {
      reserved.push({ path: path.resolve(outDir, `${stem}__safezone.png`), kind: 'safe-zone', label: `${stem}__safezone.png` });
    }
    if (Array.isArray(item.crops)) {
      for (const c of item.crops) {
        if (!c || !c.suffix) continue;
        reserved.push({ path: path.resolve(outDir, `${stem}__${c.suffix}.png`), kind: 'crop', label: `${stem}__${c.suffix}.png` });
      }
    }
  }
  for (const strip of strips) {
    if (!strip || !strip.name) continue;
    reserved.push({ path: path.resolve(outDir, strip.name), kind: 'strip', label: strip.name });
  }
  for (let cIdx = 0; cIdx < uniqueCuts.length; cIdx++) {
    const cutSec = uniqueCuts[cIdx];
    const cardName = `cut_pair_${cIdx + 1}_${cutSec}s.png`;
    reserved.push({ path: path.resolve(outDir, cardName), kind: 'cut-pair', label: cardName });
  }
  for (const grp of compareGroups) {
    if (!grp || !grp.name) continue;
    reserved.push({ path: path.resolve(outDir, grp.name), kind: 'compare-group', label: grp.name });
  }
  return reserved;
}

function detectGridOutputCollision({ gridOutputPath, qaReportPath = null, cacheManifestPath = null, reservedOutputs = [] }) {
  if (!gridOutputPath) return { collided: false, conflictWith: null, kind: null, label: null };
  const gridKey = normFsKeyStills(canonicalStillPath(gridOutputPath));
  const all = [...reservedOutputs];
  if (qaReportPath) {
    all.unshift({ path: path.resolve(qaReportPath), kind: 'qa-report', label: path.basename(qaReportPath) });
  }
  if (cacheManifestPath) {
    all.unshift({ path: path.resolve(cacheManifestPath), kind: 'qa-cache', label: path.basename(cacheManifestPath) });
  }
  for (const entry of all) {
    if (!entry || !entry.path) continue;
    if (normFsKeyStills(canonicalStillPath(entry.path)) === gridKey) {
      return { collided: true, conflictWith: entry.path, kind: entry.kind || 'reserved', label: entry.label || path.basename(entry.path) };
    }
  }
  return { collided: false, conflictWith: null, kind: null, label: null };
}

function evaluateMotionCheckItem({ mc, outDir, verifiedOutputs, thumbCache }) {
  const getVerifiedThumb = (name) => {
    if (typeof name !== 'string' || !name.trim()) {
      throw new Error(`Gate 2 阻断：MOTION_CHECKS '${mc.label}' 包含非法截图文件名 '${String(name)}'`);
    }
    const absPng = path.resolve(outDir, name);
    const prov = verifiedOutputs instanceof Map ? verifiedOutputs.get(normFsKeyStills(absPng)) : null;
    if (!prov) {
      throw new Error(
        `Gate 2 阻断：MOTION_CHECKS '${mc.label}' 引用的 '${name}' 未在本轮审片中渲染或通过缓存核验，拒绝使用陈旧磁盘残留文件`
      );
    }
    if (!fs.existsSync(absPng) || computeFileSha256(absPng) !== prov.sha256) {
      throw new Error(
        `Gate 2 阻断：MOTION_CHECKS '${mc.label}' 引用的 '${name}' 在本轮核验后缺失或内容已变化`
      );
    }
    if (thumbCache && thumbCache.has(name)) return thumbCache.get(name);
    const img = decodePngRgb(absPng);
    const th = resizeRgbBilinear(img.rgb, img.w, img.h, STILLS_THUMB_W, STILLS_THUMB_H);
    if (thumbCache) thumbCache.set(name, th);
    return th;
  };
  const diff = meanRgbDiff(getVerifiedThumb(mc.a), getVerifiedThumb(mc.b));
  if (!Number.isFinite(diff) || diff < 0) {
    throw new Error(
      `Gate 2 阻断：MOTION_CHECKS '${mc.label}' (${mc.a} -> ${mc.b}) 像素差计算异常 (diff=${String(diff)}，可能存在尺寸或通道不匹配)`
    );
  }
  const minDiff = mc.minDiff ?? 1.0;
  return {
    label: mc.label,
    a: mc.a,
    b: mc.b,
    diff: Number(diff.toFixed(3)),
    minDiff,
    pass: diff >= minDiff,
    rawDiff: diff,
  };
}

function resolveCutPairFramesOrThrow({ cutSec, fps, durationInFrames, isExplicit }) {
  const pairFrames = framesAroundCut(cutSec, fps, durationInFrames - 1);
  if (!pairFrames && isExplicit) {
    throw new Error(
      `Gate 2 阻断：显式 --cut-pairs 切点 ${cutSec}s 超出合成有效帧区间 (durationInFrames=${durationInFrames}, fps=${fps})，无法采样成对前后帧`
    );
  }
  return pairFrames;
}

function validateCompareGroupInputs({ grp, outDir, verifiedOutputs }) {
  const imgPaths = (grp?.items || []).map((n) => path.join(outDir, n));
  for (let idx = 0; idx < imgPaths.length; idx++) {
    const itemName = grp.items[idx];
    const p = imgPaths[idx];
    const key = normFsKeyStills(p);
    const rec = verifiedOutputs instanceof Map ? verifiedOutputs.get(key) : null;
    if (!rec) {
      throw new Error(
        `Gate 2 阻断：COMPARE_GROUPS '${grp.name}' 输入 '${itemName}' (${p}) 未在本轮渲染或缓存校验中生成/确认（可能被 --frames 跳过或缺少对应产物），禁止复用磁盘残留过期文件`
      );
    }
    if (!checkPngDiskFileAndDims(p)) {
      throw new Error(`Gate 2 阻断：COMPARE_GROUPS '${grp.name}' 缺少或损坏输入文件 ${p}`);
    }
    const curSha = computeFileSha256(p);
    if (rec.sha256 && curSha !== rec.sha256) {
      throw new Error(
        `Gate 2 阻断：COMPARE_GROUPS '${grp.name}' 输入 '${itemName}' SHA-256 与本轮记录不一致 (${curSha} !== ${rec.sha256})`
      );
    }
  }
  return imgPaths;
}

function verifyDeliveredPngOutputsIntact({ outDir, gridOutputMeta = null, reportCompareGroups = [], verifiedOutputs = null }) {
  if (gridOutputMeta?.generated) {
    if (!checkPngDiskFileAndDims(gridOutputMeta.outputPath)) {
      throw new Error(`Gate 2 阻断：交付拼图 ${gridOutputMeta.outputPath} 在临时文件清理后缺失或损坏`);
    }
    const gridSha = computeFileSha256(gridOutputMeta.outputPath);
    if (gridOutputMeta.sha256 && gridSha !== gridOutputMeta.sha256) {
      throw new Error(`Gate 2 阻断：交付拼图 ${gridOutputMeta.outputPath} 校验和漂移 (${gridSha} !== ${gridOutputMeta.sha256})`);
    }
  }
  for (const grp of reportCompareGroups || []) {
    const grpPath = path.join(outDir, grp.name);
    if (!checkPngDiskFileAndDims(grpPath)) {
      throw new Error(`Gate 2 阻断：比选拼图 ${grpPath} 在临时文件清理后缺失或损坏`);
    }
    const grpSha = computeFileSha256(grpPath);
    if (grp.sha256 && grpSha !== grp.sha256) {
      throw new Error(`Gate 2 阻断：比选拼图 ${grpPath} 校验和漂移 (${grpSha} !== ${grp.sha256})`);
    }
  }
  if (verifiedOutputs instanceof Map) {
    for (const rec of verifiedOutputs.values()) {
      if (!rec?.path || !rec?.sha256) continue;
      if (!checkPngDiskFileAndDims(rec.path)) {
        throw new Error(`Gate 2 阻断：交付静帧/派生图 ${rec.path} 在清理后缺失或损坏`);
      }
      const curSha = computeFileSha256(rec.path);
      if (curSha !== rec.sha256) {
        throw new Error(`Gate 2 阻断：交付静帧/派生图 ${rec.path} 校验和漂移 (${curSha} !== ${rec.sha256})`);
      }
    }
  }
}

function computeCheckedItemsCount({
  targets = [],
  strips = [],
  cutPairs = [],
  orderChecks = [],
  compareGroups = [],
  motionChecks = [],
}) {
  return targets.length + strips.length + cutPairs.length + orderChecks.length + compareGroups.length + motionChecks.length;
}

function evaluateOrderCheckOutcome({ usedFallback, fallbackReason = null, maxChannelDiff, tol }) {
  if (usedFallback) {
    const detail = fallbackReason ? String(fallbackReason) : 'single-persistent-page-unavailable';
    return {
      pass: false,
      verified: false,
      status: 'unverified',
      reason: `single-persistent-page-fallback-unverified (${detail})`,
    };
  }
  if (!Number.isFinite(maxChannelDiff) || maxChannelDiff < 0 || maxChannelDiff > tol) {
    return {
      pass: false,
      verified: true,
      status: 'failed',
      reason: `maxChannelDiff=${maxChannelDiff} > tol=${tol}`,
    };
  }
  return {
    pass: true,
    verified: true,
    status: 'pass',
    reason: null,
  };
}

function resolveOrderCheckFrames(oc, durationInFrames) {
  const rawWarm = oc?.warmFrame;
  const rawTarget = oc?.targetFrame;
  const totalFrames = Number(durationInFrames);
  if (!Number.isFinite(totalFrames) || totalFrames <= 0) {
    return {
      ok: false,
      status: 'failed',
      verified: false,
      requestedWarmFrame: rawWarm ?? null,
      requestedTargetFrame: rawTarget ?? null,
      warmFrame: null,
      targetFrame: null,
      maxFrame: -1,
      reason: `composition durationInFrames (${durationInFrames}) invalid for order check '${oc?.label || 'order'}'`,
    };
  }
  const maxFrame = Math.max(0, Math.round(totalFrames) - 1);
  const warmValid = Number.isInteger(rawWarm) && rawWarm >= 0 && rawWarm <= maxFrame;
  const targetValid = Number.isInteger(rawTarget) && rawTarget >= 0 && rawTarget <= maxFrame;
  if (!warmValid || !targetValid) {
    return {
      ok: false,
      status: 'failed',
      verified: false,
      requestedWarmFrame: rawWarm ?? null,
      requestedTargetFrame: rawTarget ?? null,
      warmFrame: warmValid ? rawWarm : null,
      targetFrame: targetValid ? rawTarget : null,
      maxFrame,
      reason: `requested order frames (${rawWarm}->${rawTarget}) exceed valid range [0, ${maxFrame}] (no silent clamping allowed)`,
    };
  }
  if (rawWarm === rawTarget) {
    return {
      ok: false,
      status: 'failed',
      verified: false,
      requestedWarmFrame: rawWarm,
      requestedTargetFrame: rawTarget,
      warmFrame: rawWarm,
      targetFrame: rawTarget,
      maxFrame,
      reason: `requested order frames collapse to the same frame (${rawWarm}===${rawTarget})`,
    };
  }
  return {
    ok: true,
    status: 'pass',
    verified: true,
    requestedWarmFrame: rawWarm,
    requestedTargetFrame: rawTarget,
    warmFrame: rawWarm,
    targetFrame: rawTarget,
    maxFrame,
    reason: null,
  };
}

function persistQaStillsReport(reportPath, payload) {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return reportPath;
}

const STILLS_THUMB_W = 64;
const STILLS_THUMB_H = 36;
const STILLS_THUMB_BYTES = STILLS_THUMB_W * STILLS_THUMB_H * 3;

function encodeUnstampedThumbB64(thumbBuf) {
  return zlib.deflateSync(thumbBuf).toString('base64');
}

function decodeUnstampedThumbB64(b64) {
  if (typeof b64 !== 'string' || !b64) return null;
  try {
    const raw = zlib.inflateSync(Buffer.from(b64, 'base64'));
    return raw.length === STILLS_THUMB_BYTES ? raw : null;
  } catch {
    return null;
  }
}

function hasValidCachedLumaDiagnostics(cacheEntry) {
  return (
    Boolean(cacheEntry) &&
    Number.isFinite(cacheEntry.meanLuma) &&
    Number.isFinite(cacheEntry.clipWhitePct) &&
    typeof cacheEntry.blankDeadFrame === 'boolean' &&
    typeof cacheEntry.overexposed === 'boolean' &&
    decodeUnstampedThumbB64(cacheEntry.unstampedThumbB64) !== null
  );
}

function evaluateStillCacheDecision({ existsOnDisk, diskDims, expected, cacheEntry, onlyRange, requireUnstampedDiagnostics = false }) {
  const base = evaluateCommonCacheGuards({
    existsOnDisk,
    diskDims,
    expected,
    cacheEntry,
    onlyRange,
    verifyDiskMatchesExpectedDims: true,
  });
  if (!base.ok) return { hit: false, reason: base.reason };
  if (cacheEntry.frame !== expected.frame) {
    return { hit: false, reason: 'timeline-or-frame-changed' };
  }
  if (cacheEntry.hudBadge !== expected.hudBadge) {
    return { hit: false, reason: 'hud-changed' };
  }
  if (requireUnstampedDiagnostics && !hasValidCachedLumaDiagnostics(cacheEntry)) {
    return { hit: false, reason: 'missing-unstamped-cache-diagnostics' };
  }
  if (expected.frame >= onlyRange.startFrame && expected.frame <= onlyRange.endFrame) {
    return { hit: false, reason: `in-only-range(${onlyRange.startSec}-${onlyRange.endSec}s)` };
  }
  return { hit: true, reason: `outside-only-range-verified(${onlyRange.startSec}-${onlyRange.endSec}s)` };
}

function evaluateDerivedCacheDecision({ existsOnDisk, diskDims, expected, cacheEntry, onlyRange, relevantFrames = [] }) {
  const base = evaluateCommonCacheGuards({
    existsOnDisk,
    diskDims,
    expected,
    cacheEntry,
    onlyRange,
    verifyDiskMatchesExpectedDims: false,
  });
  if (!base.ok) return { hit: false, reason: base.reason };
  if (Array.isArray(expected.frames) && JSON.stringify(cacheEntry.frames || []) !== JSON.stringify(expected.frames)) {
    return { hit: false, reason: 'frames-changed' };
  }
  if (expected.cutSec !== undefined && cacheEntry.cutSec !== expected.cutSec) {
    return { hit: false, reason: 'cut-timestamp-changed' };
  }
  if (expected.tileWidth !== undefined && (cacheEntry.tileWidth ?? expected.tileWidth) !== expected.tileWidth) {
    return { hit: false, reason: 'tile-width-changed' };
  }
  if (expected.includeTransMids !== undefined && Boolean(cacheEntry.includeTransMids) !== Boolean(expected.includeTransMids)) {
    return { hit: false, reason: 'transition-mids-changed' };
  }
  if (expected.choiceRev !== undefined && (cacheEntry.choiceRev ?? expected.choiceRev) !== expected.choiceRev) {
    return { hit: false, reason: 'choice-rev-changed' };
  }
  if (relevantFrames.some((f) => f >= onlyRange.startFrame && f <= onlyRange.endFrame)) {
    return { hit: false, reason: `in-only-range(${onlyRange.startSec}-${onlyRange.endSec}s)` };
  }
  return { hit: true, reason: `outside-only-range-verified(${onlyRange.startSec}-${onlyRange.endSec}s)` };
}

function resolveVerifiedCacheHit({ decision, outPath, cacheEntry }) {
  if (!decision.hit) return decision;
  if (!cacheEntry?.sha256 || computeFileSha256(outPath) !== cacheEntry.sha256) {
    return { hit: false, reason: 'cached-png-changed' };
  }
  return decision;
}

function shouldRenderFrameInOnlyRange(frame, onlyRange, outFileExists) {
  if (!onlyRange) return true;
  if (frame >= onlyRange.startFrame && frame <= onlyRange.endFrame) return true;
  return !outFileExists;
}

function inspectUnstampedLumaAndStampHud({ img, item = {}, hudBadge = null, stampHud = false, outPath = null }) {
  // Strictly evaluate luma/dead-frame heuristics on the raw un-stamped framebuffer BEFORE overlaying HUD badge.
  const thumb = resizeRgbBilinear(img.rgb, img.w, img.h, 64, 36);
  const lumaThumb = analyzeFrameLuma(thumb);
  const lumaFull = analyzeFrameLuma(img.rgb);
  const exposureRisk = evaluateLumaExposureRisk(lumaFull, lumaThumb, item);
  const stamped = Boolean(stampHud && hudBadge);
  if (stamped) {
    drawBadge(img.rgb, img.w, img.h, 14, 14, hudBadge, img.h >= 720 ? 3 : 2);
    if (outPath) encodePngRgb(img.rgb, img.w, img.h, outPath);
  }
  return { thumb, lumaThumb, lumaFull, exposureRisk, stamped };
}

function ensureStillDerivedOutputs({
  img,
  item,
  outPath,
  outDir,
  globalSafeZone = false,
  ffmpegBin = null,
  forceRebuild = false,
  cacheEntry = null,
  currentSha = null,
}) {
  const stem = item.name.replace(/\.png$/i, '');
  let safeZoneSourceSha256 = cacheEntry?.safeZoneSourceSha256 ?? null;
  let safeZoneSha256 = cacheEntry?.safeZoneSha256 ?? null;
  let cropsSourceSha256 = cacheEntry?.cropsSourceSha256 ?? null;
  let nextCropsMeta = null;

  if (item.safeZone || globalSafeZone) {
    const szOut = path.join(outDir, `${stem}__safezone.png`);
    const szDiskOk = fs.existsSync(szOut) && fs.statSync(szOut).size > 64;
    const szDims = szDiskOk ? peekPngDimensions(szOut) : null;
    const szDimsMatch = Boolean(szDims && szDims.w === img.w && szDims.h === img.h);
    const szHashMatch = Boolean(
      typeof cacheEntry?.safeZoneSha256 === 'string' &&
      cacheEntry.safeZoneSha256.length > 0 &&
      szDiskOk &&
      computeFileSha256(szOut) === cacheEntry.safeZoneSha256
    );
    if (forceRebuild || !szDimsMatch || !szHashMatch || !currentSha || cacheEntry?.safeZoneSourceSha256 !== currentSha) {
      renderSafeZoneCopy(img, szOut);
      console.log(`  -> Safe-zone guide ${path.basename(szOut)}`);
    }
    safeZoneSourceSha256 = currentSha;
    safeZoneSha256 = fs.existsSync(szOut) ? computeFileSha256(szOut) : null;
  }

  if (Array.isArray(item.crops) && item.crops.length > 0) {
    const sourceChanged = forceRebuild || !currentSha || cacheEntry?.cropsSourceSha256 !== currentSha;
    const prevCropsMeta = cacheEntry?.cropsMeta && typeof cacheEntry.cropsMeta === 'object' ? cacheEntry.cropsMeta : null;
    nextCropsMeta = {};
    for (const c of item.crops) {
      const cx = Math.max(0, Math.min(img.w - 2, Math.round(c.x)));
      const cy = Math.max(0, Math.min(img.h - 2, Math.round(c.y)));
      const cw = Math.max(2, Math.min(img.w - cx, Math.round(c.w)));
      const ch = Math.max(2, Math.min(img.h - cy, Math.round(c.h)));
      const cropOut = path.join(outDir, `${stem}__${c.suffix}.png`);
      const cropDiskOk = fs.existsSync(cropOut) && fs.statSync(cropOut).size > 64;
      const cropDims = cropDiskOk ? peekPngDimensions(cropOut) : null;
      const cropDimsMatch = Boolean(cropDims && cropDims.w === cw * 2 && cropDims.h === ch * 2);
      const prevMeta = prevCropsMeta?.[c.suffix];
      const cropMetaMatch = Boolean(
        prevMeta &&
        prevMeta.sourceSha256 === currentSha &&
        prevMeta.x === cx &&
        prevMeta.y === cy &&
        prevMeta.w === cw &&
        prevMeta.h === ch &&
        typeof prevMeta.sha256 === 'string' &&
        prevMeta.sha256.length > 0 &&
        cropDiskOk &&
        computeFileSha256(cropOut) === prevMeta.sha256
      );
      if (sourceChanged || !cropDimsMatch || !cropMetaMatch) {
        if (ffmpegBin) {
          execFileSync(
            ffmpegBin,
            ['-y', '-v', 'error', '-i', outPath, '-vf', `crop=${cw}:${ch}:${cx}:${cy},scale=${cw * 2}:${ch * 2}:flags=lanczos`, cropOut],
            { stdio: 'inherit' }
          );
        } else {
          cropAndScale2xFallback(img, cx, cy, cw, ch, cropOut);
        }
        console.log(`  -> Cropped 2x close-up ${path.basename(cropOut)}`);
      }
      nextCropsMeta[c.suffix] = {
        sourceSha256: currentSha,
        x: cx,
        y: cy,
        w: cw,
        h: ch,
        outWidth: cw * 2,
        outHeight: ch * 2,
        sha256: fs.existsSync(cropOut) ? computeFileSha256(cropOut) : null,
      };
    }
    cropsSourceSha256 = currentSha;
  }

  return {
    ...(safeZoneSourceSha256 ? { safeZoneSourceSha256 } : {}),
    ...(safeZoneSha256 ? { safeZoneSha256 } : {}),
    ...(cropsSourceSha256 ? { cropsSourceSha256 } : {}),
    ...(nextCropsMeta ? { cropsMeta: nextCropsMeta } : {}),
  };
}

function mergeSceneOverridesForStills(...maps) {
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

function resolveEffectiveScenesForStills(baseScenes, baseContentDur, sceneOverrides) {
  const hasExplicitBaseDur =
    typeof baseContentDur === 'number' && Number.isFinite(baseContentDur) && baseContentDur >= 0;
  if (!Array.isArray(baseScenes) || baseScenes.length === 0) {
    return { scenes: [], contentDurationSec: hasExplicitBaseDur ? baseContentDur : 0 };
  }
  const globalPatch =
    sceneOverrides?.__global && typeof sceneOverrides.__global === 'object' ? sceneOverrides.__global : null;
  const scales = baseScenes.map((s) => {
    const scenePatch = sceneOverrides?.[s.id] && typeof sceneOverrides[s.id] === 'object' ? sceneOverrides[s.id] : null;
    const eff = globalPatch || scenePatch ? { ...(globalPatch || {}), ...(scenePatch || {}) } : null;
    const raw = typeof eff?.durationScale === 'string' ? Number(eff.durationScale) : eff?.durationScale;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.max(0.25, Math.min(4.0, raw)) : 1;
  });
  const lastSceneEnd = baseScenes.reduce((acc, s) => Math.max(acc, Number(s?.endSec) || 0), 0);
  const resolvedBaseDur = hasExplicitBaseDur ? Math.max(lastSceneEnd, baseContentDur) : lastSceneEnd;
  if (!scales.some((sc) => Math.abs(sc - 1) > 1e-6)) {
    return { scenes: baseScenes.map((s) => ({ ...s })), contentDurationSec: resolvedBaseDur };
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
  const lastBaseEnd = Number(baseScenes[baseScenes.length - 1].endSec) || 0;
  const tailHold = Math.max(0, resolvedBaseDur - lastBaseEnd);
  return {
    scenes: mapped,
    contentDurationSec: Number((mapped[mapped.length - 1].endSec + tailHold).toFixed(4)),
  };
}

function loadSavedChoicesForStills(projectDir) {
  const cp = path.join(projectDir, 'project_choices.json');
  if (!fs.existsSync(cp)) return null;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(cp, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`Invalid project_choices.json in ${projectDir}: ${err?.message || String(err)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid project_choices.json in ${projectDir}: expected JSON object`);
  }
  return parsed;
}

function stripCommentsAndCollectStrings(src) {
  const strings = [];
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      let lit = ch;
      let j = i + 1;
      let hasInterp = false;
      while (j < src.length) {
        const c = src[j];
        lit += c;
        if (c === '\\' && j + 1 < src.length) {
          lit += src[j + 1];
          j += 2;
          continue;
        }
        if (quote === '`' && c === '$' && src[j + 1] === '{') {
          hasInterp = true;
        }
        if (c === quote) {
          j++;
          break;
        }
        j++;
      }
      if (!hasInterp) {
        const idx = strings.length;
        strings.push(lit);
        out += `__QA_STR_${idx}__`;
      } else {
        out += lit;
      }
      i = j;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i = Math.min(src.length, i + 2);
      continue;
    }
    out += ch;
    i++;
  }
  return { code: out, strings };
}

function resolveStrToken(tok, strings) {
  const m = String(tok || '').trim().match(/^__QA_STR_(\d+)__$/);
  return m ? strings[Number(m[1])] : tok;
}

function stripTsVarTypeAnnotation(code) {
  const re = /\b((?:export\s+)?(?:const|let|var))\s+(\w+)\s*:/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(code)) !== null) {
    out += code.slice(last, m.index);
    const declKw = m[1];
    const name = m[2];
    const colonIdx = re.lastIndex - 1;
    let i = colonIdx + 1;
    let dParen = 0;
    let dBracket = 0;
    let dBrace = 0;
    let eqIdx = -1;
    let aborted = false;
    while (i < code.length) {
      const c = code[i];
      if (c === '(') dParen++;
      else if (c === ')') dParen = Math.max(0, dParen - 1);
      else if (c === '[') dBracket++;
      else if (c === ']') dBracket = Math.max(0, dBracket - 1);
      else if (c === '{') dBrace++;
      else if (c === '}') dBrace = Math.max(0, dBrace - 1);
      else if (dParen === 0 && dBracket === 0 && dBrace === 0) {
        if (c === ';') {
          aborted = true;
          break;
        }
        if (c === '=' && code[i - 1] !== '<' && code[i - 1] !== '>' && code[i - 1] !== '!' && code[i - 1] !== '=' && code[i + 1] !== '=' && code[i + 1] !== '>') {
          eqIdx = i;
          break;
        }
      }
      i++;
    }
    if (!aborted && eqIdx > colonIdx) {
      out += `${declKw} ${name} =`;
      last = eqIdx + 1;
      re.lastIndex = last;
    } else {
      out += m[0];
      last = re.lastIndex;
    }
  }
  return out + code.slice(last);
}

function transpileTsLiteToCommonJs(src) {
  const { code: rawCode, strings } = stripCommentsAndCollectStrings(src);
  let code = rawCode;

  // Strip interface / type declarations (supporting semicolonless multi-line or single-line TS type aliases)
  while (true) {
    const m = code.match(/(?:^|\n)[ \t]*(?:export\s+)?(interface|type)\s+\w+/);
    if (!m || m.index === undefined) break;
    const isIface = m[1] === 'interface';
    let i = m.index + m[0].length;
    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    let angleDepth = 0;
    let sawBrace = false;
    while (i < code.length) {
      const ch = code[i];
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

  // Strip local/export var type annotations before converting exports
  code = stripTsVarTypeAnnotation(code);

  let impSeq = 0;
  const parseNamedBindings = (inner) =>
    inner
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !/^type\s+/.test(s))
      .map((s) => s.replace(/^default\s+as\s+/i, 'default as '));

  // ESM imports -> CommonJS require
  code = code.replace(/^[ \t]*import\s+type\s+[\s\S]*?from\s+__QA_STR_\d+__\s*;?[ \t]*$/gm, '');
  code = code.replace(/^[ \t]*import\s+(__QA_STR_\d+__)\s*;?[ \t]*$/gm, (_, sTok) => `require(${resolveStrToken(sTok, strings)});`);
  code = code.replace(/^[ \t]*import\s+\*\s+as\s+(\w+)\s+from\s+(__QA_STR_\d+__)\s*;?[ \t]*$/gm, (_, ns, sTok) => `const ${ns} = require(${resolveStrToken(sTok, strings)});`);
  code = code.replace(/^[ \t]*import\s+(\w+)\s*,\s*\{([\s\S]*?)\}\s+from\s+(__QA_STR_\d+__)\s*;?[ \t]*$/gm, (_, defId, inner, sTok) => {
    const tmp = `_qaImp${impSeq++}`;
    const pairs = parseNamedBindings(inner).map((p) => {
      const asM = p.match(/^(\w+)\s+as\s+(\w+)$/);
      return asM ? `${asM[1]}: ${asM[2]}` : p;
    });
    const destr = pairs.length > 0 ? ` const { ${pairs.join(', ')} } = ${tmp};` : '';
    return `const ${tmp} = require(${resolveStrToken(sTok, strings)}); const ${defId} = (${tmp} && ${tmp}.__esModule ? ${tmp}.default : ${tmp});${destr}`;
  });
  code = code.replace(/^[ \t]*import\s+\{([\s\S]*?)\}\s+from\s+(__QA_STR_\d+__)\s*;?[ \t]*$/gm, (_, inner, sTok) => {
    const pairs = parseNamedBindings(inner).map((p) => {
      const asM = p.match(/^(\w+)\s+as\s+(\w+)$/);
      return asM ? `${asM[1]}: ${asM[2]}` : p;
    });
    return pairs.length > 0 ? `const { ${pairs.join(', ')} } = require(${resolveStrToken(sTok, strings)});` : '';
  });
  code = code.replace(/^[ \t]*import\s+(\w+)\s+from\s+(__QA_STR_\d+__)\s*;?[ \t]*$/gm, (_, defId, sTok) => {
    const tmp = `_qaImp${impSeq++}`;
    return `const ${tmp} = require(${resolveStrToken(sTok, strings)}); const ${defId} = (${tmp} && ${tmp}.__esModule ? ${tmp}.default : ${tmp});`;
  });

  // ESM exports -> CommonJS exports
  code = code.replace(/^[ \t]*export\s+type\s+\{[\s\S]*?\}(?:\s*from\s+__QA_STR_\d+__)?\s*;?[ \t]*$/gm, '');
  code = code.replace(/^[ \t]*export\s+\*\s+as\s+(\w+)\s+from\s+(__QA_STR_\d+__)\s*;?[ \t]*$/gm, (_, ns, sTok) => `exports.${ns} = require(${resolveStrToken(sTok, strings)});`);
  code = code.replace(/^[ \t]*export\s+\*\s+from\s+(__QA_STR_\d+__)\s*;?[ \t]*$/gm, (_, sTok) => `Object.assign(exports, require(${resolveStrToken(sTok, strings)}));`);
  code = code.replace(/^[ \t]*export\s+\{([\s\S]*?)\}\s+from\s+(__QA_STR_\d+__)\s*;?[ \t]*$/gm, (_, inner, sTok) => {
    const tmp = `_qaRe${impSeq++}`;
    const assigns = parseNamedBindings(inner).map((p) => {
      const asM = p.match(/^(\w+)\s+as\s+(\w+)$/);
      return asM ? `exports.${asM[2]} = ${tmp}.${asM[1]};` : `exports.${p} = ${tmp}.${p};`;
    });
    return `const ${tmp} = require(${resolveStrToken(sTok, strings)}); ${assigns.join(' ')}`;
  });
  code = code.replace(/^[ \t]*export\s+\{([\s\S]*?)\}\s*;?[ \t]*$/gm, (_, inner) =>
    parseNamedBindings(inner)
      .map((p) => {
        const asM = p.match(/^(\w+)\s+as\s+(\w+)$/);
        return asM ? `exports.${asM[2]} = ${asM[1]};` : `exports.${p} = ${p};`;
      })
      .join(' ')
  );
  code = code.replace(/^[ \t]*export\s+default\s+/gm, 'exports.default = ');
  code = code.replace(/^[ \t]*export\s+(const|let|var)\s+(\w+)\s*=/gm, '$1 $2 = exports.$2 =');
  const fnExports = [];
  code = code.replace(/^[ \t]*export\s+(async\s+)?function\s+(\w+)/gm, (_, asyncKw, fnName) => {
    fnExports.push(fnName);
    return `${asyncKw || ''}function ${fnName}`;
  });
  if (fnExports.length > 0) {
    code += '\n' + fnExports.map((n) => `if (typeof ${n} !== 'undefined') exports.${n} = ${n};`).join('\n');
  }

  code = code
    .replace(/\bas\s+const\b/g, '')
    .replace(/\bsatisfies\s+[A-Z]\w*(?:<[^>\n]*>)?(?:\[\])*/g, '')
    .replace(/\bas\s+[A-Z]\w*(?:<[^>\n]*>)?(?:\[\])*/g, '');

  return code.replace(/__QA_STR_(\d+)__/g, (_, idx) => strings[Number(idx)]);
}

function resolveTimelineLocalModule(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const exts = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json'];
  const candidates = [];
  if (fs.existsSync(base) && fs.statSync(base).isFile()) candidates.push(base);
  for (const ext of exts) candidates.push(base + ext);
  for (const ext of exts) candidates.push(path.join(base, `index${ext}`));
  return candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) || null;
}

function runTimelineModuleInVm(entryPath, projectDir) {
  let tsMod = null;
  let projReq = null;
  try {
    projReq = createRequire(path.join(projectDir, 'package.json'));
    tsMod = projReq('typescript');
  } catch {
    tsMod = null;
  }

  const moduleCache = new Map();
  const loadModule = (filePath) => {
    const absPath = path.resolve(filePath);
    if (moduleCache.has(absPath)) {
      return moduleCache.get(absPath).exports;
    }
    if (path.extname(absPath).toLowerCase() === '.json') {
      const parsed = JSON.parse(fs.readFileSync(absPath, 'utf8').replace(/^\uFEFF/, ''));
      moduleCache.set(absPath, { exports: parsed });
      return parsed;
    }
    const mod = { exports: {} };
    moduleCache.set(absPath, mod);

    const src = fs.readFileSync(absPath, 'utf8');
    let jsText = null;
    if (tsMod) {
      jsText = tsMod.transpileModule(src, {
        compilerOptions: {
          target: tsMod.ScriptTarget.ES2020,
          module: tsMod.ModuleKind.CommonJS,
          esModuleInterop: true,
        },
        fileName: absPath,
      }).outputText;
    } else {
      jsText = transpileTsLiteToCommonJs(src);
    }

    const localRequire = (spec) => {
      if (spec.startsWith('./') || spec.startsWith('../') || path.isAbsolute(spec)) {
        const resolved = resolveTimelineLocalModule(absPath, spec);
        if (!resolved) {
          throw new Error(`Cannot resolve timeline submodule '${spec}' from ${absPath}`);
        }
        return loadModule(resolved);
      }
      if (projReq) {
        return projReq(spec);
      }
      return createRequire(absPath)(spec);
    };

    const ctx = vm.createContext({
      module: mod,
      exports: mod.exports,
      require: localRequire,
      __filename: absPath,
      __dirname: path.dirname(absPath),
      console,
      Buffer,
      URL,
      Math,
      JSON,
      Number,
      String,
      Array,
      Object,
      Map,
      Set,
    });
    vm.runInContext(jsText, ctx, { filename: absPath, timeout: 1200 });
    return mod.exports;
  };

  return loadModule(entryPath);
}

function loadTimelineMetadataForStills(projectDir, runtimeProps = {}) {
  const tlPath = path.join(projectDir, 'src', 'data', 'timeline.ts');
  if (!fs.existsSync(tlPath)) return { cuts: [], scenes: [], contentDurationSec: 60, showCredit: false, creditDurationSec: 0 };
  try {
    const modExports = runTimelineModuleInVm(tlPath, projectDir);
    const fallbackDef = modExports?.default && typeof modExports.default === 'object' ? modExports.default : {};
    const exp = { ...fallbackDef, ...(modExports && typeof modExports === 'object' ? modExports : {}) };
    const baseScenes = Array.isArray(exp.SCENES) ? exp.SCENES : [];
    const lastSceneEnd = baseScenes.reduce((acc, s) => Math.max(acc, Number(s?.endSec) || 0), 0);
    const rawContentDur = Number(exp.CONTENT_DURATION_SEC);
    const baseContentDur = Number.isFinite(rawContentDur) && rawContentDur > 0 ? rawContentDur : (lastSceneEnd > 0 ? lastSceneEnd : 60);
    const creditDurationSec = Number.isFinite(Number(exp.CREDIT_DURATION_SEC)) ? Number(exp.CREDIT_DURATION_SEC) : 0;
    const defaultProps = exp.DEFAULT_COMPOSITION_PROPS && typeof exp.DEFAULT_COMPOSITION_PROPS === 'object' ? exp.DEFAULT_COMPOSITION_PROPS : {};
    const saved = loadSavedChoicesForStills(projectDir)?.current || {};
    const overrides = mergeSceneOverridesForStills(defaultProps.sceneOverrides, saved.sceneOverrides, runtimeProps?.sceneOverrides);
    const showCredit = typeof runtimeProps?.showCredit === 'boolean'
      ? runtimeProps.showCredit
      : typeof saved.showCredit === 'boolean'
        ? saved.showCredit
        : Boolean(defaultProps.showCredit);

    const { scenes, contentDurationSec } = resolveEffectiveScenesForStills(baseScenes, baseContentDur, overrides);
    const cuts = [];
    for (let i = 0; i < scenes.length - 1; i++) {
      const t = Number(scenes[i]?.endSec);
      if (Number.isFinite(t) && t > 0.2 && t < contentDurationSec - 0.05) cuts.push(t);
    }
    return { cuts, scenes, contentDurationSec, showCredit, creditDurationSec };
  } catch (err) {
    console.warn(`  [WARN] Failed parsing timeline metadata from ${tlPath}: ${err?.message || err}`);
    return { cuts: [], scenes: [], contentDurationSec: 60, showCredit: false, creditDurationSec: 0 };
  }
}

function loadCutTimestampsFromTimeline(projectDir, runtimeProps = {}) {
  return loadTimelineMetadataForStills(projectDir, runtimeProps).cuts;
}

function formatFrameHudBadge(frame, fps, scenes, choiceRevTag = 'R0', options = {}) {
  const safeFps = fps > 0 ? fps : 30;
  const sec = Math.max(0, frame / safeFps);
  const tenths = Math.round(sec * 10);
  const totalSec = Math.floor(tenths / 10);
  const tc = `${String(Math.floor(totalSec / 60)).padStart(2, '0')}:${String(totalSec % 60).padStart(2, '0')}.${tenths % 10}`;
  const lastSceneEnd = scenes.length > 0 ? Number(scenes[scenes.length - 1].endSec) : 0;
  const effContentEnd = Number.isFinite(Number(options?.contentDurationSec))
    ? Number(options.contentDurationSec)
    : lastSceneEnd;
  const hasExplicitCredit = Boolean(options?.showCredit && Number(options?.creditDurationSec) > 0);
  if (
    (hasExplicitCredit && scenes.length > 0 && sec >= effContentEnd - 1e-4) ||
    (options?.showCredit !== false && scenes.length > 0 && sec > lastSceneEnd + 1e-4)
  ) {
    return {
      sceneIdx: scenes.length,
      sceneId: 'credit',
      timecode: tc,
      badge: `CREDIT ${tc} ${choiceRevTag}`,
    };
  }
  let sceneIdx = -1;
  let sceneId = null;
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    const start = Number(s.startSec);
    const end = Number(s.endSec);
    const atTail = !hasExplicitCredit && i === scenes.length - 1 && sec <= end + 1e-4;
    if (sec >= start - 1e-4 && (sec < end - 1e-4 || atTail)) {
      sceneIdx = i;
      sceneId = s.id;
      break;
    }
  }
  const sTag = sceneIdx >= 0 ? `S${sceneIdx + 1}` : 'SF';
  return {
    sceneIdx,
    sceneId,
    timecode: tc,
    badge: `${sTag} ${tc} ${choiceRevTag}`,
  };
}

function renderSafeZoneCopy(srcImg, outPath) {
  const { w, h } = srcImg;
  const buf = Buffer.from(srcImg.rgb);
  const lineW = Math.max(2, Math.round(Math.min(w, h) * 0.0025));

  if (w > h) {
    const topH = Math.round(h * 0.046);
    const botH = Math.round(h * 0.174);
    const sideW = Math.round(w * 0.05);
    blendRect(buf, w, h, 0, topH, w, lineW, [0, 235, 255], 0.8);
    blendRect(buf, w, h, 0, h - botH, w, lineW, [255, 224, 64], 0.88);
    blendRect(buf, w, h, sideW, topH, lineW, h - topH - botH, [100, 255, 140], 0.65);
    blendRect(buf, w, h, w - sideW - lineW, topH, lineW, h - topH - botH, [100, 255, 140], 0.65);
  } else if (h > w) {
    const topH = Math.round(h * 0.12);
    const botH = Math.round(h * 0.22);
    const rightW = Math.round(w * 0.14);
    blendRect(buf, w, h, 0, topH, w, lineW, [0, 235, 255], 0.8);
    blendRect(buf, w, h, 0, h - botH, w, lineW, [255, 224, 64], 0.88);
    blendRect(buf, w, h, w - rightW, topH, lineW, h - topH - botH, [255, 96, 220], 0.78);
  } else {
    const m = Math.round(w * 0.06);
    const botH = Math.round(h * 0.15);
    blendRect(buf, w, h, m, m, w - m * 2, lineW, [100, 255, 140], 0.72);
    blendRect(buf, w, h, m, m, lineW, h - m - botH, [100, 255, 140], 0.72);
    blendRect(buf, w, h, w - m - lineW, m, lineW, h - m - botH, [100, 255, 140], 0.72);
    blendRect(buf, w, h, 0, h - botH, w, lineW, [255, 224, 64], 0.88);
  }
  encodePngRgb(buf, w, h, outPath);
}

function composeHorizontalGrid(imgPaths, outPath, tileW, labels = [], gap = 8) {
  composeContactGrid(imgPaths, outPath, tileW, labels, gap, imgPaths.length);
}

function composeContactGrid(imgPaths, outPath, tileW, labels = [], gap = 10, columns = 0) {
  if (imgPaths.length === 0) return;
  const decoded = imgPaths.map((p) => decodePngRgb(p));
  const cols = columns > 0
    ? Math.min(decoded.length, columns)
    : decoded.length >= 5
      ? 3
      : decoded.length === 4
        ? 2
        : decoded.length;
  const rows = Math.ceil(decoded.length / cols);
  const tileH = Math.max(2, Math.round((decoded[0].h * tileW) / decoded[0].w));
  const outW = tileW * cols + gap * (cols + 1);
  const outH = tileH * rows + gap * (rows + 1);
  const canvas = Buffer.alloc(outW * outH * 3);
  for (let i = 0; i < outW * outH; i++) {
    canvas[i * 3] = 16;
    canvas[i * 3 + 1] = 20;
    canvas[i * 3 + 2] = 28;
  }

  for (let idx = 0; idx < decoded.length; idx++) {
    const d = decoded[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const tile = resizeRgbBilinear(d.rgb, d.w, d.h, tileW, tileH);
    const dx = gap + col * (tileW + gap);
    const dy = gap + row * (tileH + gap);
    const rowBytes = tileW * 3;
    for (let y = 0; y < tileH; y++) {
      const srcOff = y * rowBytes;
      const dstOff = ((dy + y) * outW + dx) * 3;
      tile.copy(canvas, dstOff, srcOff, srcOff + rowBytes);
    }
    if (labels[idx]) {
      drawBadge(canvas, outW, outH, dx + 10, dy + 10, labels[idx], tileW >= 500 ? 3 : 2);
    }
  }
  encodePngRgb(canvas, outW, outH, outPath);
}

function runSelfTest() {
  console.log(`FFMPEG_FOUND=${Boolean(FFMPEG)} (${FFMPEG || 'none'})`);
  if (!process.argv.includes('--self-test')) return 0;

  const td = fs.mkdtempSync(path.join(os.tmpdir(), 'qa_stills_selftest_'));
  let exitCode = 1;
  try {
    const w = 320;
    const h = 180;
    const mkBuf = (r, g, b) => {
      const buf = Buffer.alloc(w * h * 3);
      for (let i = 0; i < w * h; i++) {
        buf[i * 3] = r;
        buf[i * 3 + 1] = g;
        buf[i * 3 + 2] = b;
      }
      return buf;
    };
    const mkBoxFrame = (boxX, boxY, boxSize, bg = [8, 12, 18], fg = [235, 190, 96]) => {
      const buf = mkBuf(bg[0], bg[1], bg[2]);
      blendRect(buf, w, h, boxX, boxY, boxSize, boxSize, fg, 1.0);
      return { w, h, rgb: buf };
    };

    const pA = path.join(td, 'a.png');
    const pB = path.join(td, 'b.png');
    const pC = path.join(td, 'c.png');
    const pD = path.join(td, 'd.png');
    const pE = path.join(td, 'e.png');
    const pSz = path.join(td, 'sz.png');
    const pGrid = path.join(td, 'abc.png');
    const pMultiGrid = path.join(td, 'abcde_3x2.png');
    const pCrop = path.join(td, 'crop2x.png');
    const pCutCard = path.join(td, 'cut_pair_1.png');

    encodePngRgb(mkBuf(24, 34, 52), w, h, pA);
    encodePngRgb(mkBuf(48, 86, 112), w, h, pB);
    encodePngRgb(mkBuf(196, 178, 146), w, h, pC);
    encodePngRgb(mkBuf(28, 62, 74), w, h, pD);
    encodePngRgb(mkBuf(132, 48, 42), w, h, pE);

    const decA = decodePngRgb(pA);
    const decB = decodePngRgb(pB);
    renderSafeZoneCopy(decA, pSz);
    composeHorizontalGrid([pA, pB, pC], pGrid, 160, ['A', 'B', 'C']);
    composeContactGrid([pA, pB, pC, pD, pE], pMultiGrid, 160, ['A', 'B', 'C', 'D', 'E']);

    const stIdx = process.argv.indexOf('--self-test');
    const realSample = stIdx >= 0 ? process.argv[stIdx + 1] : undefined;
    let realDecInfo = 'none';
    if (realSample && !realSample.startsWith('--')) {
      if (!fs.existsSync(realSample) || !fs.statSync(realSample).isFile()) {
        throw new Error(`Invalid --self-test sample argument '${realSample}': expected boolean literal or existing PNG file path`);
      }
      const realImg = decodePngRgb(realSample);
      realDecInfo = `${realImg.w}x${realImg.h}`;
    }

    if (FFMPEG) {
      execFileSync(FFMPEG, ['-y', '-v', 'error', '-i', pB, '-vf', 'crop=80:60:40:30,scale=160:120:flags=lanczos', pCrop]);
    } else {
      cropAndScale2xFallback(decB, 40, 30, 80, 60, pCrop);
    }

    // Cut-pair continuity & overlay regression
    const outPrev = mkBoxFrame(70, 50, 48);
    const outEnd = mkBoxFrame(95, 50, 48);
    const inStart = mkBoxFrame(190, 50, 48);
    const inNext = mkBoxFrame(160, 50, 48);
    const cutMetrics = analyzeCutPairMetrics(outPrev, outEnd, inStart, inNext);
    composeCutPairCard(outPrev, outEnd, inStart, inNext, cutMetrics, pCutCard, 240);
    const cutImg = decodePngRgb(pCutCard);
    if (JSON.stringify(framesAroundCut(4.48, 30, 239)) !== '[133,134,135,136]' ||
        JSON.stringify(framesAroundCut(4.5, 30, 239)) !== '[133,134,135,136]' ||
        framesAroundCut(8, 30, 239) !== null) {
      throw new Error('Expected cut pairs to tile the last outgoing and first incoming sampled frames');
    }

    // Proportional adaptation, frame clamping (8s@30fps = 240 frames) & dimension/media cache invalidation
    const clampedHigh = adaptAndClampTargetFrame({ frame: 360 }, 240);
    const adaptedFrac = adaptAndClampTargetFrame({ fraction: 0.5 }, 240);
    const rangeInfo = parseOnlyRangeFrames('2-5', 30);

    const baseExpected = {
      compId: 'MainComposition', width: 144, height: 256, fps: 30, durationInFrames: 240,
      frame: 10, propsHash: 'p1', mediaAssetHash: 'm1', sourceCodeHash: 's1', hudBadge: null,
    };
    const dimSwitchDec = evaluateStillCacheDecision({
      existsOnDisk: true,
      diskDims: { w: 256, h: 144 },
      expected: baseExpected,
      cacheEntry: { ...baseExpected, width: 256, height: 144 },
      onlyRange: rangeInfo,
    });
    const mediaSwitchDec = evaluateStillCacheDecision({
      existsOnDisk: true,
      diskDims: { w: 144, h: 256 },
      expected: baseExpected,
      cacheEntry: { ...baseExpected, mediaAssetHash: 'm0' },
      onlyRange: rangeInfo,
    });
    const sourceSwitchDec = evaluateStillCacheDecision({
      existsOnDisk: true,
      diskDims: { w: 144, h: 256 },
      expected: baseExpected,
      cacheEntry: { ...baseExpected, sourceCodeHash: 's0' },
      onlyRange: rangeInfo,
    });
    const validReuseDec = evaluateStillCacheDecision({
      existsOnDisk: true,
      diskDims: { w: 144, h: 256 },
      expected: baseExpected,
      cacheEntry: { ...baseExpected },
      onlyRange: rangeInfo,
    });

    const diff = meanRgbDiff(
      resizeRgbBilinear(decA.rgb, decA.w, decA.h, 64, 36),
      resizeRgbBilinear(decB.rgb, decB.w, decB.h, 64, 36)
    );
    const maxSelfDiff = maxRgbChannelDiff(decA.rgb, decA.rgb);
    const maxCrossDiff = maxRgbChannelDiff(decA.rgb, decB.rgb);
    const gridImg = decodePngRgb(pGrid);
    const multiGridImg = decodePngRgb(pMultiGrid);
    const cropImg = decodePngRgb(pCrop);

    const mkRawPng = (colorType, chPerPx, fillFn) => {
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(8, 0);
      ihdr.writeUInt32BE(8, 4);
      ihdr[8] = 8;
      ihdr[9] = colorType;
      const scan = Buffer.alloc(8 * (8 * chPerPx + 1));
      for (let yy = 0; yy < 8; yy++) {
        const rowStart = yy * (8 * chPerPx + 1);
        scan[rowStart] = 0;
        for (let xx = 0; xx < 8; xx++) fillFn(scan, rowStart + 1 + xx * chPerPx);
      }
      return Buffer.concat([
        PNG_SIG,
        makeChunk('IHDR', ihdr),
        makeChunk('IDAT', zlib.deflateSync(scan)),
        makeChunk('IEND', Buffer.alloc(0)),
      ]);
    };
    const pGray = path.join(td, 'gray.png');
    const pRgba = path.join(td, 'rgba.png');
    fs.writeFileSync(pGray, mkRawPng(0, 1, (b, o) => { b[o] = 180; }));
    fs.writeFileSync(pRgba, mkRawPng(6, 4, (b, o) => { b[o] = 200; b[o + 1] = 100; b[o + 2] = 50; b[o + 3] = 255; }));
    const decGray = decodePngRgb(pGray);
    const decRgba = decodePngRgb(pRgba);

    const creditHud = formatFrameHudBadge(270, 30, [{ id: 'act-1', startSec: 0, endSec: 8 }], 'R1');
    // 3b. External-to-src imported project dependency hash invalidation test
    const depHashProj = path.join(td, 'dep_hash_stills_proj');
    fs.mkdirSync(path.join(depHashProj, 'src'), { recursive: true });
    fs.mkdirSync(path.join(depHashProj, 'dataset'), { recursive: true });
    const depEntry = path.join(depHashProj, 'src', 'index.tsx');
    fs.mkdirSync(path.join(depHashProj, 'shared'), { recursive: true });
    fs.writeFileSync(depEntry, "import cfg from '../dataset/color.json';\nimport './app.css';\nexport const C = cfg.color;\n", 'utf8');
    fs.writeFileSync(path.join(depHashProj, 'src', 'app.css'), "@import '../shared/theme.css';\nbody { color: red; }\n", 'utf8');
    fs.writeFileSync(path.join(depHashProj, 'shared', 'theme.css'), ':root { --t: 1; }\n', 'utf8');
    fs.writeFileSync(path.join(depHashProj, 'dataset', 'color.json'), '{"color":"red"}\n', 'utf8');
    const srcHashRed = computeSourceCodeHashForStills(depHashProj, 'src/index.tsx', depEntry);
    fs.writeFileSync(path.join(depHashProj, 'dataset', 'color.json'), '{"color":"blue"}\n', 'utf8');
    const srcHashBlue = computeSourceCodeHashForStills(depHashProj, 'src/index.tsx', depEntry);
    fs.writeFileSync(path.join(depHashProj, 'shared', 'theme.css'), ':root { --t: 2; }\n', 'utf8');
    const srcHashCss = computeSourceCodeHashForStills(depHashProj, 'src/index.tsx', depEntry);
    const resolvedAutoEntry = resolveEntryRelForStills(depHashProj, {}, '');
    const resolvedCliEntry = resolveEntryRelForStills(depHashProj, { entry: './src\\custom.tsx' }, '');
    const externalDepHashOk = (
      srcHashRed !== srcHashBlue &&
      srcHashBlue !== srcHashCss &&
      resolvedAutoEntry === 'src/index.tsx' &&
      resolvedCliEntry === 'src/custom.tsx'
    );

    const scaledProj = path.join(td, 'scaled_tl_proj');
    fs.mkdirSync(path.join(scaledProj, 'src', 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(scaledProj, 'src', 'data', 'timeline.ts'),
      'export const CONTENT_DURATION_SEC = 8;\nexport const CREDIT_DURATION_SEC = 3.5;\nexport const DEFAULT_COMPOSITION_PROPS = { variant: "A", showCredit: false };\nexport const SCENES = [{ id: "act-1", startSec: 0, endSec: 2.24 }, { id: "act-2", startSec: 2.24, endSec: 4.4 }, { id: "act-3", startSec: 4.4, endSec: 6.56 }, { id: "act-4", startSec: 6.56, endSec: 8 }];\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(scaledProj, 'project_choices.json'),
      JSON.stringify({ revision: 1, current: { sceneOverrides: { 'act-1': { durationScale: 2 } } } }),
      'utf8'
    );
    const scaledMeta = loadTimelineMetadataForStills(scaledProj);
    const scaledCuts = loadCutTimestampsFromTimeline(scaledProj);
    const hudAt28s = formatFrameHudBadge(84, 30, scaledMeta.scenes, 'R1');

    const lumaDark = analyzeFrameLuma(decA.rgb);
    const lumaWhite = analyzeFrameLuma(mkBuf(255, 255, 255));
    const darkClipRisk = evaluateLumaExposureRisk({ mean: 28, std: 30, clipWhitePct: 2.4, nearBlackPct: 40 }, { mean: 28, std: 30, clipWhitePct: 2.4, nearBlackPct: 40 });
    const brightClipOk = evaluateLumaExposureRisk({ mean: 180, std: 35, clipWhitePct: 2.4, nearBlackPct: 0 }, { mean: 180, std: 35, clipWhitePct: 2.4, nearBlackPct: 0 });
    const quickFramesParsed = parseQuickFramesFlag('1.5,00:04.0,f200', 30, 240);

    // 1. CLI non-greedy boolean & --cut-pairs parsing tests
    const cliBoolTest = parseCliArgs(['--stamp-hud', 'pos.png', '--cut-pairs', '--transition-mids', 'false']);
    const cliCutAutoTest = parseCliArgs(['--cut-pairs', 'auto', '--safe-zone', '--help']);
    const cliCutListTest = parseCliArgs(['--cut-pairs', '2.5,5.0']);
    const cliCutDotSpace = parseCliArgs(['--cut-pairs', '.5']);
    const cliCutDotEq = parseCliArgs(['--cut-pairs=.5']);
    const cliCutGarbageSpace = parseCliArgs(['--cut-pairs', 'garbage']);
    let garbageCutSpaceThrew = false;
    try {
      parseCutPairsFlag(cliCutGarbageSpace.flags['cut-pairs']);
    } catch {
      garbageCutSpaceThrew = true;
    }
    const cliParsingOk =
      cliBoolTest.flags['stamp-hud'] === true &&
      cliBoolTest.flags['cut-pairs'] === true &&
      cliBoolTest.flags['transition-mids'] === false &&
      cliBoolTest.pos.length === 1 &&
      cliBoolTest.pos[0] === 'pos.png' &&
      cliCutAutoTest.flags['cut-pairs'] === 'auto' &&
      cliCutAutoTest.flags['safe-zone'] === true &&
      cliCutAutoTest.flags.help === true &&
      cliCutAutoTest.pos.length === 0 &&
      cliCutListTest.flags['cut-pairs'] === '2.5,5.0' &&
      JSON.stringify(parseCutPairsFlag(cliCutDotSpace.flags['cut-pairs'])) === '[0.5]' &&
      JSON.stringify(parseCutPairsFlag(cliCutDotEq.flags['cut-pairs'])) === '[0.5]' &&
      JSON.stringify(parseCutPairsFlag('0.5')) === '[0.5]' &&
      garbageCutSpaceThrew;

    // 2. Pre-HUD luma check catches pure-black dead frame even with stampHud=true
    const blackRgb = Buffer.alloc(320 * 180 * 3, 0);
    const blackOutPath = path.join(td, 'hud_black_test.png');
    const blackAudit = inspectUnstampedLumaAndStampHud({
      img: { w: 320, h: 180, rgb: blackRgb },
      item: { name: 'black_test.png', allowBlank: false },
      hudBadge: 'S1 00:00.0 R0',
      stampHud: true,
      outPath: blackOutPath,
    });
    const postStampLuma = analyzeFrameLuma(blackRgb);
    const preHudLumaOk =
      blackAudit.lumaFull.mean === 0 &&
      blackAudit.lumaThumb.mean === 0 &&
      blackAudit.exposureRisk.isBlankDeadFrame === true &&
      blackAudit.exposureRisk.warnings.length >= 1 &&
      blackAudit.stamped === true &&
      fs.existsSync(blackOutPath) &&
      postStampLuma.mean > 0;

    // 3. __global.durationScale + tailHold + multi-module timeline.ts import tests
    const globalTailRes = resolveEffectiveScenesForStills(
      [{ id: 'a1', startSec: 0, endSec: 2 }, { id: 'a2', startSec: 2, endSec: 6 }],
      8,
      { __global: { durationScale: 0.5 }, a2: { durationScale: 1.5 } }
    );
    const submodProj = path.join(td, 'submod_tl_proj');
    fs.mkdirSync(path.join(submodProj, 'src', 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(submodProj, 'src', 'data', 'scenes.ts'),
      [
        "export interface SubScene { id: string; startSec: number; endSec: number; note?: string }",
        "export const SCENE_NOTE = 'https://example.com//not-a-comment /* kept */';",
        "export const SUB_SCENES: SubScene[] = [",
        "  { id: 'act-1', startSec: 0, endSec: 3, note: SCENE_NOTE },",
        "  { id: 'act-2', startSec: 3, endSec: 8 },",
        "];",
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(submodProj, 'src', 'data', 'timeline.ts'),
      [
        "import type { SubScene } from './scenes';",
        "import { SUB_SCENES } from './scenes';",
        "export const CONTENT_DURATION_SEC = 10;",
        "export const CREDIT_DURATION_SEC = 4;",
        "export const DEFAULT_COMPOSITION_PROPS = { variant: 'A', showCredit: true } as const;",
        "export const SCENES: SubScene[] = [...SUB_SCENES];",
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(submodProj, 'project_choices.json'),
      JSON.stringify({ revision: 2, current: { sceneOverrides: { __global: { durationScale: 0.5 } } } }),
      'utf8'
    );
    const submodMeta = loadTimelineMetadataForStills(submodProj);
    const submodTimelineOk =
      globalTailRes.scenes[1].startSec === 1 &&
      globalTailRes.scenes[1].endSec === 7 &&
      globalTailRes.contentDurationSec === 9 &&
      submodMeta.scenes.length === 2 &&
      submodMeta.scenes[0].endSec === 1.5 &&
      submodMeta.scenes[1].endSec === 4 &&
      submodMeta.contentDurationSec === 6 &&
      submodMeta.cuts.length === 1 &&
      submodMeta.cuts[0] === 1.5 &&
      submodMeta.showCredit === true;

    // 4. Derived cache (STRIPS / cutPairs) hit + invalidation tests
    const pDerived = path.join(td, 'derived_strip.png');
    encodePngRgb(mkBuf(90, 120, 150), 128, 72, pDerived);
    const derivedSha = computeFileSha256(pDerived);
    const baseDerived = {
      compId: 'MainComposition',
      width: 1280,
      height: 720,
      fps: 30,
      durationInFrames: 240,
      frames: [10, 40],
      cutSec: 1.5,
      tileWidth: 420,
      includeTransMids: false,
      choiceRev: 'R0',
      propsHash: 'p1',
      publicAssetHash: 'm1',
      mediaAssetHash: 'm1',
      sourceCodeHash: 's1',
    };
    const cachedDerived = { ...baseDerived, outWidth: 128, outHeight: 72, sha256: derivedSha };
    const dDiskDims = peekPngDimensions(pDerived);
    const dHit = resolveVerifiedCacheHit({
      decision: evaluateDerivedCacheDecision({
        existsOnDisk: true,
        diskDims: dDiskDims,
        expected: baseDerived,
        cacheEntry: cachedDerived,
        onlyRange: rangeInfo,
        relevantFrames: baseDerived.frames,
      }),
      outPath: pDerived,
      cacheEntry: cachedDerived,
    });
    const dSrcInvalid = evaluateDerivedCacheDecision({
      existsOnDisk: true,
      diskDims: dDiskDims,
      expected: { ...baseDerived, sourceCodeHash: 's2' },
      cacheEntry: cachedDerived,
      onlyRange: rangeInfo,
      relevantFrames: baseDerived.frames,
    });
    const dAssetInvalid = evaluateDerivedCacheDecision({
      existsOnDisk: true,
      diskDims: dDiskDims,
      expected: { ...baseDerived, publicAssetHash: 'm2', mediaAssetHash: 'm2' },
      cacheEntry: cachedDerived,
      onlyRange: rangeInfo,
      relevantFrames: baseDerived.frames,
    });
    const dPropsInvalid = evaluateDerivedCacheDecision({
      existsOnDisk: true,
      diskDims: dDiskDims,
      expected: { ...baseDerived, propsHash: 'p2' },
      cacheEntry: cachedDerived,
      onlyRange: rangeInfo,
      relevantFrames: baseDerived.frames,
    });
    const dCutInvalid = evaluateDerivedCacheDecision({
      existsOnDisk: true,
      diskDims: dDiskDims,
      expected: { ...baseDerived, cutSec: 2.25 },
      cacheEntry: cachedDerived,
      onlyRange: rangeInfo,
      relevantFrames: baseDerived.frames,
    });
    const dInRangeInvalid = evaluateDerivedCacheDecision({
      existsOnDisk: true,
      diskDims: dDiskDims,
      expected: { ...baseDerived, frames: [10, 120] },
      cacheEntry: { ...cachedDerived, frames: [10, 120] },
      onlyRange: rangeInfo,
      relevantFrames: [10, 120],
    });
    const derivedCacheOk =
      dHit.hit === true &&
      dSrcInvalid.hit === false &&
      dSrcInvalid.reason === 'source-code-changed' &&
      dAssetInvalid.hit === false &&
      dAssetInvalid.reason === 'media-asset-changed' &&
      dPropsInvalid.hit === false &&
      dPropsInvalid.reason === 'props-changed' &&
      dCutInvalid.hit === false &&
      dCutInvalid.reason === 'cut-timestamp-changed' &&
      dInRangeInvalid.hit === false &&
      dInRangeInvalid.reason === 'in-only-range(2-5s)';

    // 5. Cache hit derived output backfill (safe-zone & 2x crops) + source sha invalidation (#16)
    const derivedDir = path.join(td, 'cache_derived_backfill');
    fs.mkdirSync(derivedDir, { recursive: true });
    const pCachedBase = path.join(derivedDir, 'f30.png');
    encodePngRgb(mkBuf(40, 80, 140), w, h, pCachedBase);
    const shaBase1 = computeFileSha256(pCachedBase);
    const itemBackfill = { name: 'f30.png', crops: [{ x: 20, y: 20, w: 60, h: 40, suffix: 'zoom' }] };
    const backfillMeta1 = ensureStillDerivedOutputs({
      img: decodePngRgb(pCachedBase),
      item: itemBackfill,
      outPath: pCachedBase,
      outDir: derivedDir,
      globalSafeZone: true,
      ffmpegBin: FFMPEG,
      forceRebuild: false,
      cacheEntry: { sha256: shaBase1 },
      currentSha: shaBase1,
    });
    const szBackfillPath = path.join(derivedDir, 'f30__safezone.png');
    const cropBackfillPath = path.join(derivedDir, 'f30__zoom.png');
    const szBeforeTime = fs.existsSync(szBackfillPath) ? fs.readFileSync(szBackfillPath) : Buffer.alloc(0);
    // Simulate same-dimension safe-zone file tampering on disk: cache hit must detect hash mismatch and regenerate
    encodePngRgb(mkBuf(0, 255, 0), w, h, szBackfillPath);
    const szTamperedSha = computeFileSha256(szBackfillPath);
    const backfillTamperFix = ensureStillDerivedOutputs({
      img: decodePngRgb(pCachedBase),
      item: itemBackfill,
      outPath: pCachedBase,
      outDir: derivedDir,
      globalSafeZone: true,
      ffmpegBin: FFMPEG,
      forceRebuild: false,
      cacheEntry: { sha256: shaBase1, ...backfillMeta1 },
      currentSha: shaBase1,
    });
    const szHashVerifiedOk =
      typeof backfillMeta1.safeZoneSha256 === 'string' &&
      backfillMeta1.safeZoneSha256.length === 64 &&
      szTamperedSha !== backfillMeta1.safeZoneSha256 &&
      backfillTamperFix.safeZoneSha256 === backfillMeta1.safeZoneSha256 &&
      fs.readFileSync(szBackfillPath).equals(szBeforeTime);
    // Simulate base frame change: safe-zone must be regenerated for new shaBase2
    encodePngRgb(mkBuf(210, 60, 40), w, h, pCachedBase);
    const shaBase2 = computeFileSha256(pCachedBase);
    const backfillMeta2 = ensureStillDerivedOutputs({
      img: decodePngRgb(pCachedBase),
      item: itemBackfill,
      outPath: pCachedBase,
      outDir: derivedDir,
      globalSafeZone: true,
      ffmpegBin: FFMPEG,
      forceRebuild: false,
      cacheEntry: { sha256: shaBase2, ...backfillMeta1 },
      currentSha: shaBase2,
    });
    const derivedBackfillOk =
      szHashVerifiedOk &&
      fs.existsSync(szBackfillPath) &&
      fs.existsSync(cropBackfillPath) &&
      backfillMeta1.safeZoneSourceSha256 === shaBase1 &&
      backfillMeta1.cropsSourceSha256 === shaBase1 &&
      backfillMeta2.safeZoneSourceSha256 === shaBase2 &&
      !fs.readFileSync(szBackfillPath).equals(szBeforeTime);

    // 6. Crop geometry/dimension change invalidates cached crop PNG even when frame sha256 & suffix stay identical (#6)
    const cropGeomDir = path.join(td, 'cache_crop_geom');
    fs.mkdirSync(cropGeomDir, { recursive: true });
    const pCropBase = path.join(cropGeomDir, 'shot.png');
    encodePngRgb(mkBuf(90, 130, 170), 240, 120, pCropBase);
    const shaCropBase = computeFileSha256(pCropBase);
    const imgCropBase = decodePngRgb(pCropBase);
    const cropMeta1 = ensureStillDerivedOutputs({
      img: imgCropBase,
      item: { name: 'shot.png', crops: [{ x: 10, y: 10, w: 20, h: 40, suffix: 'zoom' }] },
      outPath: pCropBase,
      outDir: cropGeomDir,
      globalSafeZone: false,
      ffmpegBin: FFMPEG,
      forceRebuild: false,
      cacheEntry: { sha256: shaCropBase },
      currentSha: shaCropBase,
    });
    const cropOutPng = path.join(cropGeomDir, 'shot__zoom.png');
    const cropDims1 = peekPngDimensions(cropOutPng);
    const cropSha1 = computeFileSha256(cropOutPng);
    const cropMeta2 = ensureStillDerivedOutputs({
      img: imgCropBase,
      item: { name: 'shot.png', crops: [{ x: 40, y: 10, w: 50, h: 40, suffix: 'zoom' }] },
      outPath: pCropBase,
      outDir: cropGeomDir,
      globalSafeZone: false,
      ffmpegBin: FFMPEG,
      forceRebuild: false,
      cacheEntry: { sha256: shaCropBase, ...cropMeta1 },
      currentSha: shaCropBase,
    });
    const cropDims2 = peekPngDimensions(cropOutPng);
    const cropSha2 = computeFileSha256(cropOutPng);
    const stripedRgb = Buffer.alloc(240 * 120 * 3);
    for (let yy = 0; yy < 120; yy++) {
      for (let xx = 0; xx < 240; xx++) {
        const idx = (yy * 240 + xx) * 3;
        stripedRgb[idx] = xx < 60 ? 30 : 220;
        stripedRgb[idx + 1] = 100;
        stripedRgb[idx + 2] = yy < 60 ? 50 : 200;
      }
    }
    encodePngRgb(stripedRgb, 240, 120, pCropBase);
    const shaStriped = computeFileSha256(pCropBase);
    const imgStriped = decodePngRgb(pCropBase);
    const sMeta1 = ensureStillDerivedOutputs({
      img: imgStriped,
      item: { name: 'shot.png', crops: [{ x: 10, y: 10, w: 50, h: 40, suffix: 'zoom' }] },
      outPath: pCropBase,
      outDir: cropGeomDir,
      globalSafeZone: false,
      ffmpegBin: FFMPEG,
      forceRebuild: false,
      cacheEntry: { sha256: shaStriped },
      currentSha: shaStriped,
    });
    const sSha1 = computeFileSha256(cropOutPng);
    const sMeta2 = ensureStillDerivedOutputs({
      img: imgStriped,
      item: { name: 'shot.png', crops: [{ x: 120, y: 10, w: 50, h: 40, suffix: 'zoom' }] },
      outPath: pCropBase,
      outDir: cropGeomDir,
      globalSafeZone: false,
      ffmpegBin: FFMPEG,
      forceRebuild: false,
      cacheEntry: { sha256: shaStriped, ...sMeta1 },
      currentSha: shaStriped,
    });
    const sSha2 = computeFileSha256(cropOutPng);
    const stillsAuditFixesOk = (() => {
      const tmpRoot = fs.mkdtempSync(path.join(path.resolve(process.env.TEMP || process.env.TMPDIR || '/tmp'), 'stills-audit-'));
      try {
        const proj = path.join(tmpRoot, 'proj');
        const extDir = path.join(tmpRoot, 'ext');
        fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
        fs.mkdirSync(path.join(proj, 'assets'), { recursive: true });
        fs.mkdirSync(path.join(proj, 'shared'), { recursive: true });
        fs.mkdirSync(extDir, { recursive: true });
        const entryFp = path.join(proj, 'src', 'index.tsx');
        const cssFp = path.join(proj, 'assets', 'styles.scss');
        const themeFp = path.join(proj, 'assets', 'theme.css');
        const ignoredCssFp = path.join(proj, 'assets', 'ignored.css');
        const afterTsFp = path.join(proj, 'shared', 'after.ts');
        const cfgFp = path.join(proj, 'remotion.config.ts');
        fs.writeFileSync(
          entryFp,
          "const rx = /[/*]/;\nimport '../assets/styles.scss';\nimport '../shared/after';\nexport const Main = () => <div>{rx ? 'ok' : ''}</div>;\n"
        );
        fs.writeFileSync(cssFp, '/* @import "ignored.css"; */\n.a{background:url(//cdn.example.com/bg.png)}@import "theme.css";\nbody { color: red; }\n');
        fs.writeFileSync(themeFp, ':root { --c: #111111; }\n');
        fs.writeFileSync(ignoredCssFp, ':root { --x: 1; }\n');
        fs.writeFileSync(afterTsFp, 'export const AFTER = 1;\n');
        fs.writeFileSync(cfgFp, 'export const cfg = 1;\n');
        const h0 = computeSourceCodeHashForStills(proj, 'src/index.tsx', entryFp);
        fs.writeFileSync(ignoredCssFp, ':root { --x: 2; }\n');
        const hIgnored = computeSourceCodeHashForStills(proj, 'src/index.tsx', entryFp);
        fs.writeFileSync(themeFp, ':root { --c: #222222; }\n');
        const hTheme = computeSourceCodeHashForStills(proj, 'src/index.tsx', entryFp);
        fs.writeFileSync(afterTsFp, 'export const AFTER = 2;\n');
        const hAfter = computeSourceCodeHashForStills(proj, 'src/index.tsx', entryFp);
        fs.writeFileSync(cfgFp, 'export const cfg = 2;\n');
        const hCfg = computeSourceCodeHashForStills(proj, 'src/index.tsx', entryFp);
        let missingThrew = false;
        try {
          parsePropsInputForStills(path.join(tmpRoot, 'missing-props.json'));
        } catch {
          missingThrew = true;
        }
        const propsOk = parsePropsInputForStills('{"a":1}').a === 1 && missingThrew;
        const extDataFp = path.join(extDir, 'extData.json');
        const extAbs = path.join(extDir, 'OutsideEntry.tsx');
        fs.writeFileSync(extDataFp, '{"c":"red"}\n');
        fs.writeFileSync(extAbs, "import data from './extData.json';\nexport const Ext = () => data.c;\n");
        const extRel = '../ext/OutsideEntry.tsx';
        const extH1 = computeSourceCodeHashForStills(proj, extRel, extAbs);
        fs.writeFileSync(extDataFp, '{"c":"blue"}\n');
        const extH2 = computeSourceCodeHashForStills(proj, extRel, extAbs);
        fs.writeFileSync(extAbs, "import data from './extData.json';\nexport const Ext = () => data.c + '!';\n");
        const extH3 = computeSourceCodeHashForStills(proj, extRel, extAbs);
        const extResolvedOk = path.resolve(proj, extAbs) === path.resolve(extAbs) && extH1 !== extH2 && extH2 !== extH3;
        // Audit regressions: Adam7 interlaced PNG rejection, UTF-8 BOM project_choices.json loading, and credit start boundary HUD parity
        const bomChoiceProj = path.join(tmpRoot, 'bom_choice_proj');
        fs.mkdirSync(bomChoiceProj, { recursive: true });
        fs.writeFileSync(
          path.join(bomChoiceProj, 'project_choices.json'),
          Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"revision":3,"current":{"variant":"E","showCredit":true}}\n', 'utf8')])
        );
        const bomLoadedChoices = loadSavedChoicesForStills(bomChoiceProj);
        const bomChoicesOk = bomLoadedChoices?.revision === 3 && bomLoadedChoices?.current?.variant === 'E';

        const pAdam7 = path.join(tmpRoot, 'adam7.png');
        const adamIhdr = Buffer.alloc(13);
        adamIhdr.writeUInt32BE(8, 0);
        adamIhdr.writeUInt32BE(8, 4);
        adamIhdr[8] = 8;
        adamIhdr[9] = 2;
        adamIhdr[12] = 1;
        const passDims = [[1, 1], [1, 1], [2, 1], [2, 2], [4, 2], [4, 4], [8, 4]];
        const adamRows = passDims.map(([pw, ph]) => Buffer.alloc(ph * (1 + pw * 3)));
        fs.writeFileSync(
          pAdam7,
          Buffer.concat([PNG_SIG, makeChunk('IHDR', adamIhdr), makeChunk('IDAT', zlib.deflateSync(Buffer.concat(adamRows))), makeChunk('IEND', Buffer.alloc(0))])
        );
        let adam7Rejected = false;
        try {
          decodePngRgb(pAdam7);
        } catch {
          adam7Rejected = true;
        }

        const hudScenes = [{ id: 'act-1', startSec: 0, endSec: 4 }, { id: 'act-2', startSec: 4, endSec: 8 }];
        const hudCreditStart = formatFrameHudBadge(240, 30, hudScenes, 'R0', { showCredit: true, creditDurationSec: 3.5, contentDurationSec: 8 });
        const hudNoCreditEnd = formatFrameHudBadge(240, 30, hudScenes, 'R0', { showCredit: false, creditDurationSec: 3.5, contentDurationSec: 8 });
        const hudBoundaryOk =
          hudCreditStart.sceneId === 'credit' &&
          hudCreditStart.badge === 'CREDIT 00:08.0 R0' &&
          hudNoCreditEnd.sceneId === 'act-2' &&
          hudNoCreditEnd.badge === 'S2 00:08.0 R0';

        const slTs = "export type VariantId = 'A' | 'B'\nexport const FPS = 60\nexport const WIDTH = 1080\nexport const HEIGHT = 1920\nexport const SCENES = [{ id: 's1', startSec: 0, endSec: 4 }]\n";
        fs.mkdirSync(path.join(proj, 'src', 'data'), { recursive: true });
        const slTlPath = path.join(proj, 'src', 'data', 'sl_timeline.ts');
        fs.writeFileSync(slTlPath, slTs, 'utf8');
        const slMod = runTimelineModuleInVm(slTlPath, proj);
        const slOk = slMod.FPS === 60 && slMod.WIDTH === 1080 && Array.isArray(slMod.SCENES) && slMod.SCENES.length === 1;
        const pSmallPng = path.join(tmpRoot, 'tiny_solid.png');
        encodePngRgb(Buffer.alloc(32 * 32 * 3, 0), 32, 32, pSmallPng);
        const smallPngInfo = checkPngDiskFileAndDims(pSmallPng);
        const smallPngOk = fs.statSync(pSmallPng).size < 1024 && Boolean(smallPngInfo && smallPngInfo.dims.w === 32 && smallPngInfo.dims.h === 32);
        let rangeErrsOk = parseOnlyRangeFrames(null, 30) === null && parseOnlyRangeFrames(undefined, 30) === null;
        const parsedEmptyRangeCli = parseCliArgs(['--only-range=']);
        for (const badR of ['', '   ', '5', '1-2-3', true, parsedEmptyRangeCli.flags['only-range']]) {
          let threw = false;
          try { parseOnlyRangeFrames(badR, 30); } catch { threw = true; }
          if (!threw) rangeErrsOk = false;
        }
        let orderErrsOk = true;
        for (const badO of ['10', '10,abc', '-1,5', true]) {
          let threw = false;
          try { parseCheckOrderFlag(badO); } catch { threw = true; }
          if (!threw) orderErrsOk = false;
        }
        const goodOrder = parseCheckOrderFlag('10, 42');
        const glOk =
          resolveGlBackendForStills({ gl: 'swangle' }, {}, 'win32') === 'swangle' &&
          resolveGlBackendForStills({ gl: 'auto' }, {}, 'win32') === null &&
          resolveGlBackendForStills({}, { REMOTION_GL: 'swiftshader' }, 'win32') === 'swiftshader' &&
          resolveGlBackendForStills({}, {}, 'win32') === 'angle' &&
          resolveGlBackendForStills({}, {}, 'linux') === null;

        const glExpectedBase = {
          compId: 'MainComposition', width: 144, height: 256, fps: 30, durationInFrames: 240,
          frame: 10, propsHash: 'p1', mediaAssetHash: 'm1', sourceCodeHash: 's1', hudBadge: null,
          glBackend: 'swangle',
        };
        const glRangeOutside = parseOnlyRangeFrames('2-5', 30);
        const glChangedStill = evaluateStillCacheDecision({
          existsOnDisk: true,
          diskDims: { w: 144, h: 256 },
          expected: glExpectedBase,
          cacheEntry: { ...glExpectedBase, glBackend: 'angle' },
          onlyRange: glRangeOutside,
        });
        const glMissingLegacy = evaluateStillCacheDecision({
          existsOnDisk: true,
          diskDims: { w: 144, h: 256 },
          expected: glExpectedBase,
          cacheEntry: { ...glExpectedBase, glBackend: undefined },
          onlyRange: glRangeOutside,
        });
        const glSameMatch = evaluateStillCacheDecision({
          existsOnDisk: true,
          diskDims: { w: 144, h: 256 },
          expected: glExpectedBase,
          cacheEntry: { ...glExpectedBase, glBackend: 'swangle' },
          onlyRange: glRangeOutside,
        });
        const glDerivedExpected = {
          compId: 'MainComposition', width: 128, height: 72, fps: 30, durationInFrames: 240,
          frames: [10], choiceRev: 'R0', propsHash: 'p1', publicAssetHash: 'm1', mediaAssetHash: 'm1',
          sourceCodeHash: 's1', glBackend: 'swangle',
        };
        const glChangedDerived = evaluateDerivedCacheDecision({
          existsOnDisk: true,
          diskDims: { w: 128, h: 72 },
          expected: glDerivedExpected,
          cacheEntry: { ...glDerivedExpected, glBackend: 'angle' },
          onlyRange: glRangeOutside,
          relevantFrames: glDerivedExpected.frames,
        });
        const glCacheInvalidationOk =
          glChangedStill.hit === false && glChangedStill.reason === 'gl-backend-changed' &&
          glMissingLegacy.hit === false && glMissingLegacy.reason === 'gl-backend-changed' &&
          glSameMatch.hit === true &&
          glChangedDerived.hit === false && glChangedDerived.reason === 'gl-backend-changed';

        const ocFallback = evaluateOrderCheckOutcome({ usedFallback: true, fallbackReason: 'internals missing', maxChannelDiff: 0, tol: 2 });
        const ocFail = evaluateOrderCheckOutcome({ usedFallback: false, maxChannelDiff: 5, tol: 2 });
        const ocPass = evaluateOrderCheckOutcome({ usedFallback: false, maxChannelDiff: 0, tol: 2 });
        const orderOutcomeOk =
          ocFallback.pass === false && ocFallback.verified === false && ocFallback.status === 'unverified' &&
          ocFail.pass === false && ocFail.verified === true && ocFail.status === 'failed' &&
          ocPass.pass === true && ocPass.verified === true && ocPass.status === 'pass';

        let sameOrderThrew = false;
        try { parseCheckOrderFlag('10,10'); } catch { sameOrderThrew = true; }
        if (!sameOrderThrew) orderErrsOk = false;
        const oobOrderCheck = resolveOrderCheckFrames({ warmFrame: 90, targetFrame: 100, label: 'CLI(90->100)' }, 90);
        const validOrderCheck = resolveOrderCheckFrames({ warmFrame: 7, targetFrame: 30, label: 'CLI(7->30)' }, 90);
        const orderRangeGuardOk =
          oobOrderCheck.ok === false &&
          oobOrderCheck.verified === false &&
          oobOrderCheck.status === 'failed' &&
          oobOrderCheck.requestedWarmFrame === 90 &&
          oobOrderCheck.requestedTargetFrame === 100 &&
          oobOrderCheck.maxFrame === 89 &&
          validOrderCheck.ok === true &&
          validOrderCheck.warmFrame === 7 &&
          validOrderCheck.targetFrame === 30;

        const staleReportPath = path.join(tmpRoot, 'stale_report_out', 'qa_stills_report.json');
        persistQaStillsReport(staleReportPath, { version: resolveRuntimePluginVersion(), pass: true, status: 'pass', compId: 'MainComposition', targets: [] });
        const staleShaBefore = computeFileSha256(staleReportPath);
        persistQaStillsReport(staleReportPath, { version: resolveRuntimePluginVersion(), pass: false, status: 'failed', error: 'simulated failure', compId: 'MainComposition', targets: [] });
        const staleShaAfter = computeFileSha256(staleReportPath);
        const staleParsed = JSON.parse(fs.readFileSync(staleReportPath, 'utf8'));
        const staleReportOverwrittenOk =
          staleParsed.pass === false &&
          staleParsed.status === 'failed' &&
          staleParsed.error === 'simulated failure' &&
          staleShaAfter !== staleShaBefore;

        const badFramesOk = [',,', ',', 'f6,', ',f6', '', '   ', true, 's', '.s', '-1', '00:60', '01:60.5', '00:99'].every((badF) => {
          try { parseQuickFramesFlag(badF, 30, 90); return false; } catch { return true; }
        });
        const valid59MmSs = parseQuickFramesFlag('00:59.5,01:00', 30, 3600);
        const oobQuickFrames = parseQuickFramesFlag('f90,f100', 30, 90);
        const quickFramesTraceOk =
          badFramesOk &&
          valid59MmSs.length === 2 &&
          valid59MmSs[0].requestedFrame === Math.round(59.5 * 30) &&
          valid59MmSs[1].requestedFrame === 1800 &&
          oobQuickFrames.length === 2 &&
          oobQuickFrames[0].requestedFrame === 90 &&
          oobQuickFrames[0].frame === 89 &&
          oobQuickFrames[0].clamped === true &&
          oobQuickFrames[1].requestedFrame === 100 &&
          oobQuickFrames[1].frame === 89 &&
          oobQuickFrames[1].clamped === true;

        // #01 nested dist/build/out in public/ and src/
        const nestedPubDir = path.join(proj, 'public', 'art', 'dist');
        const nestedSrcBuildDir = path.join(proj, 'src', 'build');
        fs.mkdirSync(nestedPubDir, { recursive: true });
        fs.mkdirSync(nestedSrcBuildDir, { recursive: true });
        fs.writeFileSync(path.join(nestedPubDir, 'cover.bin'), 'v1-red', 'utf8');
        fs.writeFileSync(path.join(nestedSrcBuildDir, 'palette.ts'), 'export const PAL = "red";\n', 'utf8');
        fs.writeFileSync(path.join(proj, 'src', 'use_build.ts'), 'export { PAL } from "./build/palette";\n', 'utf8');
        const pubHashV1 = computeDirHash(path.join(proj, 'public'));
        const srcHashV1 = computeSourceCodeHashForStills(proj, 'src/use_build.ts', path.join(proj, 'src', 'use_build.ts'));
        fs.writeFileSync(path.join(nestedPubDir, 'cover.bin'), 'v2-blue', 'utf8');
        fs.writeFileSync(path.join(nestedSrcBuildDir, 'palette.ts'), 'export const PAL = "blue";\n', 'utf8');
        const pubHashV2 = computeDirHash(path.join(proj, 'public'));
        const srcHashV2 = computeSourceCodeHashForStills(proj, 'src/use_build.ts', path.join(proj, 'src', 'use_build.ts'));
        const nestedDirsHashOk = pubHashV1 !== pubHashV2 && srcHashV1 !== srcHashV2;

        const library = path.join(proj, 'linked-library');
        const linkedTile = path.join(library, 'tile.svg');
        fs.mkdirSync(library);
        for (const base of ['public', 'src']) {
          const alias = path.join(proj, base, 'shared');
          fs.symlinkSync(library, alias, process.platform === 'win32' ? 'junction' : 'dir');
          const digest = () => base === 'public' ? computeDirHash(path.join(proj, base))
            : computeSourceCodeHashForStills(proj, 'src/use_build.ts', path.join(proj, 'src', 'use_build.ts'));
          try {
            fs.writeFileSync(linkedTile, 'red');
            const before = digest();
            fs.writeFileSync(linkedTile, 'tan');
            if (digest() === before) throw new Error(`Linked ${base} content missing from still fingerprint`);
          } finally {
            fs.unlinkSync(alias);
          }
        }
        console.log('LINKED_STILL_INPUTS_OK=1');

        // #03 strict mode rejects legacy/permissive/errored cache entries
        const strictExpected = { ...glExpectedBase, glBackend: 'angle', allowBrowserErrors: false };
        const permissiveHit = evaluateStillCacheDecision({
          existsOnDisk: true,
          diskDims: { w: 144, h: 256 },
          expected: strictExpected,
          cacheEntry: { ...strictExpected, allowBrowserErrors: true, browserErrorCount: 0 },
          onlyRange: glRangeOutside,
        });
        const erroredHit = evaluateStillCacheDecision({
          existsOnDisk: true,
          diskDims: { w: 144, h: 256 },
          expected: strictExpected,
          cacheEntry: { ...strictExpected, allowBrowserErrors: false, browserErrorCount: 2 },
          onlyRange: glRangeOutside,
        });
        const legacyNoPolicyHit = evaluateStillCacheDecision({
          existsOnDisk: true,
          diskDims: { w: 144, h: 256 },
          expected: strictExpected,
          cacheEntry: { ...glExpectedBase, glBackend: 'angle' },
          onlyRange: glRangeOutside,
        });
        const strictCleanHit = evaluateStillCacheDecision({
          existsOnDisk: true,
          diskDims: { w: 144, h: 256 },
          expected: strictExpected,
          cacheEntry: { ...strictExpected, browserErrorCount: 0 },
          onlyRange: glRangeOutside,
        });
        const permissiveReuseOk = evaluateStillCacheDecision({
          existsOnDisk: true,
          diskDims: { w: 144, h: 256 },
          expected: { ...strictExpected, allowBrowserErrors: true },
          cacheEntry: { ...strictExpected, allowBrowserErrors: true, browserErrorCount: 1 },
          onlyRange: glRangeOutside,
        });
        const strictPolicyCacheOk =
          permissiveHit.hit === false && permissiveHit.reason === 'browser-error-policy-mismatch' &&
          erroredHit.hit === false && erroredHit.reason === 'browser-error-policy-mismatch' &&
          legacyNoPolicyHit.hit === false && legacyNoPolicyHit.reason === 'browser-error-policy-mismatch' &&
          strictCleanHit.hit === true &&
          permissiveReuseOk.hit === true;

        // #09 grid output path collision detection
        const colOutDir = path.join(tmpRoot, 'grid_col_out');
        const colReserved = collectReservedStillOutputPaths({
          outDir: colOutDir,
          activeTargets: [
            { name: '01_open.png', safeZone: true, crops: [{ suffix: 'head', x: 0, y: 0, w: 10, h: 10 }] },
          ],
          strips: [{ name: 'motion_strip.png' }],
          uniqueCuts: [1.5],
          compareGroups: [{ name: 'compare_grid.png', items: ['01_open.png'] }],
          qaReportPath: path.join(colOutDir, 'qa_stills_report.json'),
          cacheManifestPath: path.join(colOutDir, 'qa_stills_cache.json'),
        });
        const colCompareGroups = [
          { name: 'compare_grid.png', items: ['01_open.png'] },
          { name: '01_open.png', items: ['motion_strip.png'] },
        ];
        const colGrpReserved = collectReservedStillOutputPaths({
          outDir: colOutDir,
          activeTargets: [
            { name: '01_open.png', safeZone: true, crops: [{ suffix: 'head', x: 0, y: 0, w: 10, h: 10 }] },
          ],
          strips: [{ name: 'motion_strip.png' }],
          uniqueCuts: [1.5],
          compareGroups: colCompareGroups.filter((_, idx) => idx !== 0),
          qaReportPath: path.join(colOutDir, 'qa_stills_report.json'),
          cacheManifestPath: path.join(colOutDir, 'qa_stills_cache.json'),
        });
        colGrpReserved.push({ path: path.join(colOutDir, 'main_grid.png'), kind: 'grid-out', label: 'main_grid.png' });
        const collisionOk =
          detectGridOutputCollision({ gridOutputPath: path.join(colOutDir, '01_open.png'), reservedOutputs: colReserved }).collided === true &&
          detectGridOutputCollision({ gridOutputPath: path.join(colOutDir, '01_open__safezone.png'), reservedOutputs: colReserved }).collided === true &&
          detectGridOutputCollision({ gridOutputPath: path.join(colOutDir, '01_open__head.png'), reservedOutputs: colReserved }).collided === true &&
          detectGridOutputCollision({ gridOutputPath: path.join(colOutDir, 'motion_strip.png'), reservedOutputs: colReserved }).collided === true &&
          detectGridOutputCollision({ gridOutputPath: path.join(colOutDir, 'cut_pair_1_1.5s.png'), reservedOutputs: colReserved }).collided === true &&
          detectGridOutputCollision({ gridOutputPath: path.join(colOutDir, 'compare_grid.png'), reservedOutputs: colReserved }).collided === true &&
          detectGridOutputCollision({ gridOutputPath: path.join(colOutDir, 'qa_stills_report.json'), reservedOutputs: colReserved }).collided === true &&
          detectGridOutputCollision({ gridOutputPath: path.join(colOutDir, 'qa_stills_cache.json'), reservedOutputs: colReserved }).collided === true &&
          detectGridOutputCollision({ gridOutputPath: path.join(colOutDir, 'unique_sheet.png'), reservedOutputs: colReserved }).collided === false &&
          detectGridOutputCollision({ gridOutputPath: path.join(colOutDir, colCompareGroups[0].name), reservedOutputs: colGrpReserved }).collided === false &&
          detectGridOutputCollision({ gridOutputPath: path.join(colOutDir, colCompareGroups[1].name), reservedOutputs: colGrpReserved }).collided === true &&
          detectGridOutputCollision({ gridOutputPath: path.join(colOutDir, 'main_grid.png'), reservedOutputs: colGrpReserved }).collided === true;

        // Compatibility boundary: COMPARE_GROUPS / MOTION_CHECKS count toward checked items even with empty TARGETS
        const checkedItemsOk =
          computeCheckedItemsCount({}) === 0 &&
          computeCheckedItemsCount({ compareGroups: [{ name: 'g.png' }] }) === 1 &&
          computeCheckedItemsCount({ motionChecks: [{ label: 'm' }] }) === 1;

        const badBoolParsed = parseCliArgs(['--show-credit=flase', '--stamp-hud=garbage', '--safe-zone=true']);
        const badSpaceBoolParsed = parseCliArgs(['--stamp-hud', 'flase']);
        const selfTestPngParsed = parseCliArgs(['--self-test', 'sample.png']);
        let badCutEmptyThrew = false;
        try {
          parseCutPairsFlag('');
        } catch {
          badCutEmptyThrew = true;
        }
        let badCutGarbageThrew = false;
        try {
          parseCutPairsFlag('1.5,garbage');
        } catch {
          badCutGarbageThrew = true;
        }
        const goodCutAuto = parseCutPairsFlag('auto');
        const goodCutList = parseCutPairsFlag('1.5, 3.2');
        const strayCwd = path.join(tmpRoot, 'stills_cli_cwd');
        fs.mkdirSync(strayCwd, { recursive: true });
        const selfTestBadSub = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--self-test=flase'], { cwd: strayCwd, encoding: 'utf8' });
        const helpBadBoolSub = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--help', '--stamp-hud=flase'], { cwd: strayCwd, encoding: 'utf8' });
        const emptyOutDirSub = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--out-dir=', '--gl', 'bogus'], { cwd: strayCwd, encoding: 'utf8' });
        const emptyCompOut = path.join(tmpRoot, 'empty_comp_out');
        const emptyCompSub = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--out-dir', emptyCompOut, '--comp='], { cwd: strayCwd, encoding: 'utf8' });
        let corruptChoiceRejected = false;
        const badChoiceProj = path.join(tmpRoot, 'bad_choice_proj');
        fs.mkdirSync(badChoiceProj, { recursive: true });
        fs.writeFileSync(path.join(badChoiceProj, 'project_choices.json'), '{bad json', 'utf8');
        try {
          loadSavedChoicesForStills(badChoiceProj);
        } catch {
          corruptChoiceRejected = true;
        }
        let nullChoiceRejected = false;
        fs.writeFileSync(path.join(badChoiceProj, 'project_choices.json'), 'null', 'utf8');
        try {
          loadSavedChoicesForStills(badChoiceProj);
        } catch {
          nullChoiceRejected = true;
        }
        const badBoolStillsOk =
          badBoolParsed.invalidBoolFlags.length === 2 &&
          badBoolParsed.flags['show-credit'] === false &&
          badBoolParsed.flags['stamp-hud'] === false &&
          badBoolParsed.flags['safe-zone'] === true &&
          badSpaceBoolParsed.invalidBoolFlags.length > 0 &&
          selfTestPngParsed.invalidBoolFlags.length === 0 &&
          badCutEmptyThrew &&
          badCutGarbageThrew &&
          goodCutAuto === 'auto' &&
          JSON.stringify(goodCutList) === JSON.stringify([1.5, 3.2]) &&
          selfTestBadSub.status !== 0 &&
          !fs.existsSync(path.join(strayCwd, 'qa_stills', 'qa_stills_report.json')) &&
          emptyOutDirSub.status !== 0 &&
          !fs.existsSync(path.join(strayCwd, 'qa_stills_report.json')) &&
          emptyCompSub.status !== 0 &&
          fs.existsSync(path.join(emptyCompOut, 'qa_stills_report.json')) &&
          JSON.parse(fs.readFileSync(path.join(emptyCompOut, 'qa_stills_report.json'), 'utf8')).pass === false &&
          corruptChoiceRejected &&
          nullChoiceRejected &&
          helpBadBoolSub.status !== 0;

        // #02 compact imports & dotted extensionless module resolution
        const compactImpProj = path.join(tmpRoot, 'compact_imp_proj');
        fs.mkdirSync(path.join(compactImpProj, 'src', 'styles'), { recursive: true });
        fs.writeFileSync(path.join(compactImpProj, 'src', 'tools.core.ts'), 'export const CORE = 1;\n', 'utf8');
        fs.writeFileSync(path.join(compactImpProj, 'src', 'ns.mod.ts'), 'export const N = 2;\n', 'utf8');
        fs.writeFileSync(path.join(compactImpProj, 'src', 'side.js'), 'globalThis.__side = 1;\n', 'utf8');
        fs.writeFileSync(path.join(compactImpProj, 'src', 'reexp.ts'), 'export const R = 3;\n', 'utf8');
        fs.writeFileSync(path.join(compactImpProj, 'src', 'star.ts'), 'export const S = 4;\n', 'utf8');
        fs.writeFileSync(path.join(compactImpProj, 'src', 'meta.json'), '{"v":1}\n', 'utf8');
        fs.writeFileSync(path.join(compactImpProj, 'src', 'styles', 'tokens.css'), ':root{--a:1;}\n', 'utf8');
        fs.writeFileSync(path.join(compactImpProj, 'src', 'styles', 'main.css'), '@import"tokens.css";\n', 'utf8');
        const compactEntryAbs = path.join(compactImpProj, 'src', 'index.ts');
        fs.writeFileSync(
          compactEntryAbs,
          [
            "import{CORE}from'./tools.core';",
            "import*as NS from'./ns.mod';",
            "import'./side.js';",
            "export{R}from'./reexp';",
            "export*from'./star';",
            "import'./styles/main.css';",
            "const m=import('./meta.json');",
            "// import './should_ignore.ts';",
            "const s=\"import'./should_ignore2.ts'\";",
            "export const OUT=[CORE,NS.N,m,s];",
          ].join('\n') + '\n',
          'utf8'
        );
        const hCompactBefore = computeSourceCodeHashForStills(compactImpProj, 'src/index.ts', compactEntryAbs);
        fs.writeFileSync(path.join(compactImpProj, 'src', 'tools.core.ts'), 'export const CORE = 99;\n', 'utf8');
        const hCompactCoreEdit = computeSourceCodeHashForStills(compactImpProj, 'src/index.ts', compactEntryAbs);
        fs.writeFileSync(path.join(compactImpProj, 'src', 'side.js'), 'globalThis.__side = 2;\n', 'utf8');
        const hCompactSideEdit = computeSourceCodeHashForStills(compactImpProj, 'src/index.ts', compactEntryAbs);
        fs.writeFileSync(path.join(compactImpProj, 'src', 'styles', 'tokens.css'), ':root{--a:2;}\n', 'utf8');
        const hCompactCssEdit = computeSourceCodeHashForStills(compactImpProj, 'src/index.ts', compactEntryAbs);
        const compactImportsOk =
          hCompactBefore !== hCompactCoreEdit &&
          hCompactCoreEdit !== hCompactSideEdit &&
          hCompactSideEdit !== hCompactCssEdit;

        // #09 propsHash accounts for both resolved composition.props and raw inputProps
        const pairEmpty = computePropsPairHash({ width: 1280 }, undefined);
        const pairColor = computePropsPairHash({ width: 1280 }, { color: 'blue' });
        const pairOrderA = computePropsPairHash({ a: 1, b: 2 }, { x: 1, y: 2 });
        const pairOrderB = computePropsPairHash({ b: 2, a: 1 }, { y: 2, x: 1 });
        const rawInputPropsHashOk = pairEmpty !== pairColor && pairOrderA === pairOrderB;

        // #10 COMPARE_GROUPS provenance checks reject stale disk files skipped by --frames
        const cmpProvDir = path.join(tmpRoot, 'cmp_prov_dir');
        fs.mkdirSync(cmpProvDir, { recursive: true });
        const pCmpA = path.join(cmpProvDir, '01_a.png');
        const pCmpB = path.join(cmpProvDir, '01_b.png');
        encodePngRgb(mkBuf(20, 40, 60), 64, 36, pCmpA);
        encodePngRgb(mkBuf(30, 50, 70), 64, 36, pCmpB);
        let staleCompareRejected = false;
        try {
          validateCompareGroupInputs({ grp: { name: 'cmp.png', items: ['01_a.png', '01_b.png'] }, outDir: cmpProvDir, verifiedOutputs: new Map() });
        } catch {
          staleCompareRejected = true;
        }
        const validVerifiedMap = new Map([
          [normFsKeyStills(pCmpA), { path: pCmpA, sha256: computeFileSha256(pCmpA), sourceKind: 'target:updated' }],
          [normFsKeyStills(pCmpB), { path: pCmpB, sha256: computeFileSha256(pCmpB), sourceKind: 'target:updated' }],
        ]);
        const validCompareAccepted = validateCompareGroupInputs({
          grp: { name: 'cmp.png', items: ['01_a.png', '01_b.png'] },
          outDir: cmpProvDir,
          verifiedOutputs: validVerifiedMap,
        }).length === 2;
        encodePngRgb(mkBuf(90, 90, 90), 64, 36, pCmpB);
        let tamperedCompareRejected = false;
        try {
          validateCompareGroupInputs({ grp: { name: 'cmp.png', items: ['01_a.png', '01_b.png'] }, outDir: cmpProvDir, verifiedOutputs: validVerifiedMap });
        } catch {
          tamperedCompareRejected = true;
        }
        const compareProvenanceOk = staleCompareRejected && validCompareAccepted && tamperedCompareRejected;

        // #11 --grid-out sharing __tmp_* filename survives isolated temp cleanup & passes integrity check
        const gridShieldOut = path.join(tmpRoot, 'grid_shield_out');
        fs.mkdirSync(gridShieldOut, { recursive: true });
        const isoTmpSub = fs.mkdtempSync(path.join(gridShieldOut, '.qa_stills_tmp_'));
        const tmpShadowFile = path.join(isoTmpSub, 'cut_0_0.png');
        const realGridOutPath = path.join(gridShieldOut, '__tmp_cut_0_0.png');
        encodePngRgb(mkBuf(10, 20, 30), 64, 36, tmpShadowFile);
        encodePngRgb(mkBuf(50, 80, 110), 128, 72, realGridOutPath);
        const gridMetaMock = { outputPath: realGridOutPath, generated: true, sha256: computeFileSha256(realGridOutPath) };
        fs.rmSync(isoTmpSub, { recursive: true, force: true });
        verifyDeliveredPngOutputsIntact({ outDir: gridShieldOut, gridOutputMeta: gridMetaMock, reportCompareGroups: [] });
        let missingGridCaught = false;
        fs.unlinkSync(realGridOutPath);
        try {
          verifyDeliveredPngOutputsIntact({ outDir: gridShieldOut, gridOutputMeta: gridMetaMock, reportCompareGroups: [] });
        } catch {
          missingGridCaught = true;
        }
        const gridTempIsolationOk = !fs.existsSync(isoTmpSub) && missingGridCaught;

        // #12 CLI rejects --cut-pairs garbage & --props= before bundling
        const emptyPropsOut = path.join(tmpRoot, 'empty_props_out');
        const emptyPropsSub = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--out-dir', emptyPropsOut, '--props='], { cwd: strayCwd, encoding: 'utf8' });
        const badCutOut = path.join(tmpRoot, 'bad_cut_out');
        const badCutSpaceSub = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--out-dir', badCutOut, '--cut-pairs', 'garbage'], { cwd: strayCwd, encoding: 'utf8' });
        const extraCliHardeningOk = emptyPropsSub.status !== 0 && badCutSpaceSub.status !== 0;

        // #29 Unstamped thumbnail & diagnostic fields survive HUD cache hits without false motion
        const hudBlackPng = path.join(tmpRoot, 'hud_motion_cache.png');
        const hudBlackBuf = Buffer.alloc(128 * 72 * 3, 0);
        const hudAuditRes = inspectUnstampedLumaAndStampHud({
          img: { w: 128, h: 72, rgb: hudBlackBuf },
          item: { name: 'hud_motion_cache.png', allowBlank: false },
          hudBadge: 'S1 00:00.0 R0',
          stampHud: true,
          outPath: hudBlackPng,
        });
        const stampedDisk = decodePngRgb(hudBlackPng);
        const stampedResizedThumb = resizeRgbBilinear(stampedDisk.rgb, stampedDisk.w, stampedDisk.h, STILLS_THUMB_W, STILLS_THUMB_H);
        const encodedThumbB64 = encodeUnstampedThumbB64(hudAuditRes.thumb);
        const decodedThumb = decodeUnstampedThumbB64(encodedThumbB64);
        const hudBaseExpected = {
          compId: 'MainComposition',
          width: 128,
          height: 72,
          fps: 30,
          durationInFrames: 240,
          frame: 10,
          propsHash: 'p1',
          mediaAssetHash: 'm1',
          sourceCodeHash: 's1',
          glBackend: 'angle',
          allowBrowserErrors: false,
          hudBadge: 'S1 00:00.0 R0',
        };
        const hudLegacyMiss = evaluateStillCacheDecision({
          existsOnDisk: true,
          diskDims: { w: 128, h: 72 },
          expected: hudBaseExpected,
          cacheEntry: { ...hudBaseExpected, browserErrorCount: 0 },
          onlyRange: glRangeOutside,
          requireUnstampedDiagnostics: true,
        });
        const hudValidHit = evaluateStillCacheDecision({
          existsOnDisk: true,
          diskDims: { w: 128, h: 72 },
          expected: hudBaseExpected,
          cacheEntry: {
            ...hudBaseExpected,
            browserErrorCount: 0,
            unstampedThumbB64: encodedThumbB64,
            meanLuma: 0,
            clipWhitePct: 0,
            blankDeadFrame: true,
            overexposed: false,
          },
          onlyRange: glRangeOutside,
          requireUnstampedDiagnostics: true,
        });
        const hudUnstampedCacheOk =
          Boolean(decodedThumb) &&
          meanRgbDiff(decodedThumb, hudAuditRes.thumb) === 0 &&
          meanRgbDiff(stampedResizedThumb, hudAuditRes.thumb) > 0 &&
          hudLegacyMiss.hit === false &&
          hudLegacyMiss.reason === 'missing-unstamped-cache-diagnostics' &&
          hudValidHit.hit === true;

        // #8, #9, #21, N8, N9, N15 regressions
        const pngHardBase = path.join(tmpRoot, 'png_hard_base.png');
        encodePngRgb(mkBuf(40, 80, 120), 8, 8, pngHardBase);
        const pngBaseBytes = fs.readFileSync(pngHardBase);
        // #21: missing IEND, zeroed CRC, and invalid filter type 99
        const pngNoIend = path.join(tmpRoot, 'png_no_iend.png');
        fs.writeFileSync(pngNoIend, pngBaseBytes.subarray(0, pngBaseBytes.length - 12));
        const pngBadCrc = path.join(tmpRoot, 'png_bad_crc.png');
        const badCrcBuf = Buffer.from(pngBaseBytes);
        badCrcBuf.writeUInt32BE(0, 8 + 4 + 4 + 13); // zero out IHDR CRC32
        fs.writeFileSync(pngBadCrc, badCrcBuf);
        const pngBadFilter = path.join(tmpRoot, 'png_bad_filter.png');
        const mkRawChunk = (type, payload) => {
          const tBuf = Buffer.from(type, 'ascii');
          const lenBuf = Buffer.alloc(4);
          lenBuf.writeUInt32BE(payload.length, 0);
          const crcBuf = Buffer.alloc(4);
          crcBuf.writeUInt32BE(crc32(Buffer.concat([tBuf, payload])), 0);
          return Buffer.concat([lenBuf, tBuf, payload, crcBuf]);
        };
        const ihdr2 = Buffer.alloc(13);
        ihdr2.writeUInt32BE(2, 0);
        ihdr2.writeUInt32BE(2, 4);
        ihdr2[8] = 8;
        ihdr2[9] = 2;
        const badScanlines = Buffer.from([99, 10, 20, 30, 40, 50, 60, 0, 10, 20, 30, 40, 50, 60]);
        fs.writeFileSync(
          pngBadFilter,
          Buffer.concat([PNG_SIG, mkRawChunk('IHDR', ihdr2), mkRawChunk('IDAT', zlib.deflateSync(badScanlines)), mkRawChunk('IEND', Buffer.alloc(0))])
        );
        const pngHardeningOk = [pngNoIend, pngBadCrc, pngBadFilter].every((badP) => {
          try { decodePngRgb(badP); return false; } catch { return true; }
        });

        // #8: MOTION_CHECKS rejects unverified stale disk file, tampered file, and negative/mismatched diff
        const mcDir = path.join(tmpRoot, 'mc_prov');
        fs.mkdirSync(mcDir, { recursive: true });
        const mcA = path.join(mcDir, 'a.png');
        const mcB = path.join(mcDir, 'b.png');
        encodePngRgb(mkBuf(10, 20, 30), 64, 36, mcA);
        encodePngRgb(mkBuf(120, 140, 160), 64, 36, mcB);
        let mcStaleBlocked = false;
        try {
          evaluateMotionCheckItem({ mc: { label: 'stale', a: 'a.png', b: 'b.png' }, outDir: mcDir, verifiedOutputs: new Map(), thumbCache: new Map() });
        } catch { mcStaleBlocked = true; }
        const mcVerMap = new Map([
          [normFsKeyStills(mcA), { path: mcA, sha256: computeFileSha256(mcA), sourceKind: 'target:updated' }],
          [normFsKeyStills(mcB), { path: mcB, sha256: computeFileSha256(mcB), sourceKind: 'target:updated' }],
        ]);
        const mcValidRes = evaluateMotionCheckItem({
          mc: { label: 'ok', a: 'a.png', b: 'b.png', minDiff: 5 },
          outDir: mcDir,
          verifiedOutputs: mcVerMap,
          thumbCache: new Map(),
        });
        let mcNegDiffBlocked = false;
        try {
          evaluateMotionCheckItem({
            mc: { label: 'mismatch', a: 'a.png', b: 'b.png' },
            outDir: mcDir,
            verifiedOutputs: mcVerMap,
            thumbCache: new Map([['a.png', Buffer.alloc(12)], ['b.png', Buffer.alloc(24)]]),
          });
        } catch { mcNegDiffBlocked = true; }
        encodePngRgb(mkBuf(200, 200, 200), 64, 36, mcB);
        let mcTamperBlocked = false;
        try {
          evaluateMotionCheckItem({ mc: { label: 'tamper', a: 'a.png', b: 'b.png' }, outDir: mcDir, verifiedOutputs: mcVerMap, thumbCache: new Map() });
        } catch { mcTamperBlocked = true; }
        const motionProvHardeningOk = mcStaleBlocked && mcValidRes.pass === true && mcNegDiffBlocked && mcTamperBlocked;

        // #9: explicit --cut-pairs OOB throws while auto-mode OOB returns null
        let explicitCutOobThrew = false;
        try {
          resolveCutPairFramesOrThrow({ cutSec: 99, fps: 30, durationInFrames: 60, isExplicit: true });
        } catch { explicitCutOobThrew = true; }
        const autoCutOobNull = resolveCutPairFramesOrThrow({ cutSec: 99, fps: 30, durationInFrames: 60, isExplicit: false }) === null;
        const cutOobHardeningOk = explicitCutOobThrew && autoCutOobNull;

        // N8, N9, N15: protected project dir block, unknown flag typo block, and --self-test flase block
        const protStillsProj = path.join(tmpRoot, 'prot_stills_proj');
        fs.mkdirSync(path.join(protStillsProj, 'src'), { recursive: true });
        const collisionDir = path.join(protStillsProj, 'out-collision');
        fs.mkdirSync(collisionDir);
        for (const file of ['qa_stills_report.json', 'qa_stills_cache.json']) {
          const input = path.join(collisionDir, file);
          fs.writeFileSync(input, '{"variant":"A"}');
          const blocked = spawnSync(process.execPath, [
            fileURLToPath(import.meta.url), '--out-dir', collisionDir, '--props', input, '--gl', 'bogus',
          ], { cwd: protStillsProj, encoding: 'utf8' });
          if (blocked.status !== 1 || !blocked.stderr.includes('Refusing to overwrite input') ||
              fs.readFileSync(input, 'utf8') !== '{"variant":"A"}') {
            throw new Error('Still failure handling must preserve the input props file');
          }
        }
        fs.writeFileSync(path.join(protStillsProj, 'package.json'), '{"name":"prot-stills","private":true}\n', 'utf8');
        fs.writeFileSync(path.join(protStillsProj, 'src', 'index.ts'), 'export const KEEP = 1;\n', 'utf8');
        const protOutDirSub = spawnSync(
          process.execPath,
          [fileURLToPath(import.meta.url), '--out-dir', path.join(protStillsProj, 'src')],
          { cwd: protStillsProj, encoding: 'utf8' }
        );
        const protGridOutSub = spawnSync(
          process.execPath,
          [fileURLToPath(import.meta.url), '--out-dir', path.join(protStillsProj, 'qa_stills'), '--grid-out', path.join(protStillsProj, 'src', 'index.ts')],
          { cwd: protStillsProj, encoding: 'utf8' }
        );
        const unknownFlagOut = path.join(tmpRoot, 'unknown_flag_out');
        const unknownFlagSub = spawnSync(
          process.execPath,
          [fileURLToPath(import.meta.url), '--out-dir', unknownFlagOut, '--only-rang', '1-2'],
          { cwd: strayCwd, encoding: 'utf8' }
        );
        const selfTestFlaseSub = spawnSync(
          process.execPath,
          [fileURLToPath(import.meta.url), '--self-test', 'flase'],
          { cwd: strayCwd, encoding: 'utf8' }
        );
        const cliGuardsV3281Ok =
          protOutDirSub.status !== 0 &&
          !fs.existsSync(path.join(protStillsProj, 'src', 'qa_stills_report.json')) &&
          fs.readFileSync(path.join(protStillsProj, 'src', 'index.ts'), 'utf8') === 'export const KEEP = 1;\n' &&
          protGridOutSub.status !== 0 &&
          fs.readFileSync(path.join(protStillsProj, 'src', 'index.ts'), 'utf8') === 'export const KEEP = 1;\n' &&
          unknownFlagSub.status !== 0 &&
          (unknownFlagSub.stderr || '').includes('--only-rang') &&
          fs.existsSync(path.join(unknownFlagOut, 'qa_stills_report.json')) &&
          JSON.parse(fs.readFileSync(path.join(unknownFlagOut, 'qa_stills_report.json'), 'utf8')).pass === false &&
          selfTestFlaseSub.status !== 0 &&
          !(selfTestFlaseSub.stdout || '').includes('QA_STILLS_SELF_TEST_OK=1');

        return h0 === hIgnored && h0 !== hTheme && hTheme !== hAfter && hAfter !== hCfg && propsOk && extResolvedOk && bomChoicesOk && adam7Rejected && hudBoundaryOk && slOk && smallPngOk && rangeErrsOk && orderErrsOk && orderRangeGuardOk && quickFramesTraceOk && Boolean(goodOrder && goodOrder.warmFrame === 10 && goodOrder.targetFrame === 42) && glOk && glCacheInvalidationOk && orderOutcomeOk && staleReportOverwrittenOk && nestedDirsHashOk && strictPolicyCacheOk && collisionOk && checkedItemsOk && badBoolStillsOk && compactImportsOk && rawInputPropsHashOk && compareProvenanceOk && gridTempIsolationOk && extraCliHardeningOk && hudUnstampedCacheOk && pngHardeningOk && motionProvHardeningOk && cutOobHardeningOk && cliGuardsV3281Ok;
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    })();

    const cropGeomCacheOk =
      Boolean(cropDims1 && cropDims1.w === 40 && cropDims1.h === 80) &&
      Boolean(cropDims2 && cropDims2.w === 100 && cropDims2.h === 80) &&
      cropSha1 !== cropSha2 &&
      sSha1 !== sSha2 &&
      Boolean(cropMeta2.cropsMeta?.zoom?.w === 50 && sMeta2.cropsMeta?.zoom?.x === 120) &&
      STILLS_PLUGIN_FALLBACK_VERSION === resolveRuntimePluginVersion() &&
      stillsAuditFixesOk;

    const ok =
      creditHud.sceneId === 'credit' &&
      creditHud.badge === 'CREDIT 00:09.0 R1' &&
      scaledCuts[0] === 4.48 &&
      darkClipRisk.isOverexposed === true &&
      darkClipRisk.maxClip === 1.8 &&
      brightClipOk.isOverexposed === false &&
      quickFramesParsed.length === 3 &&
      quickFramesParsed[0].frame === 45 &&
      quickFramesParsed[1].frame === 120 &&
      quickFramesParsed[2].frame === 200 &&
      cliParsingOk &&
      preHudLumaOk &&
      externalDepHashOk &&
      submodTimelineOk &&
      derivedCacheOk &&
      derivedBackfillOk &&
      cropGeomCacheOk &&
      hudAt28s.sceneId === 'act-1' &&
      hudAt28s.badge.startsWith('S1 00:02.8') &&
      fs.existsSync(pSz) &&
      fs.existsSync(pCutCard) &&
      cutImg.w === 240 * 2 + 36 &&
      cutMetrics.advisories.length >= 1 &&
      clampedHigh.frame === 239 &&
      clampedHigh.clamped === true &&
      adaptedFrac.frame === 120 &&
      dimSwitchDec.hit === false &&
      dimSwitchDec.reason === 'dimension-changed(256x144->144x256)' &&
      mediaSwitchDec.hit === false &&
      mediaSwitchDec.reason === 'media-asset-changed' &&
      sourceSwitchDec.hit === false &&
      sourceSwitchDec.reason === 'source-code-changed' &&
      validReuseDec.hit === true &&
      shouldRenderFrameInOnlyRange(75, rangeInfo, true) === true &&
      shouldRenderFrameInOnlyRange(20, rangeInfo, true) === false &&
      shouldRenderFrameInOnlyRange(20, rangeInfo, false) === true &&
      maxSelfDiff === 0 &&
      maxCrossDiff > 20 &&
      gridImg.w === 512 &&
      multiGridImg.w === 520 &&
      multiGridImg.h === 210 &&
      cropImg.w === 160 &&
      diff > 20 &&
      decGray.rgb[0] === 180 &&
      decRgba.rgb[0] === 200 &&
      lumaDark.clipWhitePct === 0 &&
      lumaWhite.clipWhitePct === 100;
    console.log(
      `QA_STILLS_SELFTEST_OK=${ok ? 1 : 0} (diff=${diff.toFixed(1)}, cutAdvisories=${cutMetrics.advisories.length}, clamp360to240=${clampedHigh.frame}, grid5=${multiGridImg.w}x${multiGridImg.h}, crop=${cropImg.w}x${cropImg.h}, gray=${decGray.rgb[0]}, rgba=${decRgba.rgb[0]}, cli=${cliParsingOk ? 1 : 0}, preHudLuma=${preHudLumaOk ? 1 : 0}, submodTl=${submodTimelineOk ? 1 : 0}, derivedCache=${derivedCacheOk ? 1 : 0}, realPng=${realDecInfo})`
    );
    exitCode = ok ? 0 : 1;
  } finally {
    fs.rmSync(td, { recursive: true, force: true });
  }
  if (fs.existsSync(td)) {
    throw new Error(`Self-test temp dir failed to clean up: ${td}`);
  }
  return exitCode;
}

if (CLI_UNKNOWN_FLAGS.length > 0 && (CLI_FLAGS.help === true || CLI_FLAGS['self-test'] || CLI_FLAGS['check-env'])) {
  console.error(`[FAIL] Unknown option(s): ${CLI_UNKNOWN_FLAGS.join(', ')}. Run with --help to view supported flags.`);
  process.exit(1);
}

if (
  (CLI_FLAGS.help === true && CLI_INVALID_BOOL_FLAGS.length > 0) ||
  CLI_INVALID_BOOL_FLAGS.some((x) => x.flag === '--self-test' || x.flag === '--check-env' || x.flag === '--help')
) {
  const firstBad = CLI_INVALID_BOOL_FLAGS[0];
  console.error(`[FAIL] Invalid boolean value '${firstBad.rawValue}' for ${firstBad.flag} (expected true|false|1|0|yes|no|on|off)`);
  process.exit(1);
}

if (CLI_FLAGS.help === true) {
  console.log('排版检查可加 --layout-audit [--layout-strict] [--platform auto|generic|short-video|douyin|reels|shorts|none] [--max-cps N]');
  console.log(
    '用法: node qa-stills-template.mjs [--project <dir>] [--entry <file>] [--out-dir <dir>] [--comp MainComposition] [--props <jsonOrFile>] [--frames <sec|MM:SS|fFrame,...>] [--grid-out <sheet.png>] [--only-range <startSec-endSec>] [--cut-pairs [auto|sec1,sec2,...]] [--transition-mids] [--check-order <warm,target>] [--gl <angle|egl|swiftshader|swangle|vulkan|auto>] [--stamp-hud] [--safe-zone] [--show-credit [bool]] [--self-test]'
  );
  process.exit(0);
}

if (CLI_FLAGS['check-env'] || CLI_FLAGS['self-test']) {
  if (CLI_INVALID_BOOL_FLAGS.length > 0) {
    const firstBad = CLI_INVALID_BOOL_FLAGS[0];
    console.error(`[FAIL] Invalid boolean value '${firstBad.rawValue}' for ${firstBad.flag} (expected true|false|1|0|yes|no|on|off)`);
    process.exit(1);
  }
  if (CLI_POS.length > (CLI_FLAGS['self-test'] ? 1 : 0)) {
    console.error(`[FAIL] Unexpected positional argument(s) for ${CLI_FLAGS['self-test'] ? '--self-test' : '--check-env'}: ${CLI_POS.join(' ')}`);
    process.exit(1);
  }
  if (CLI_FLAGS['self-test'] && CLI_POS.length === 1) {
    const candSample = CLI_POS[0];
    if (!fs.existsSync(candSample) || !fs.statSync(candSample).isFile()) {
      console.error(`[FAIL] Invalid argument '${candSample}' after --self-test (expected boolean literal or existing PNG path)`);
      process.exit(1);
    }
  }
  const code = runSelfTest();
  process.exit(code);
}

if (
  Object.prototype.hasOwnProperty.call(CLI_FLAGS, 'out-dir') &&
  (CLI_FLAGS['out-dir'] === true || typeof CLI_FLAGS['out-dir'] !== 'string' || !CLI_FLAGS['out-dir'].trim())
) {
  console.error(`[FAIL] Invalid --out-dir '${String(CLI_FLAGS['out-dir'])}' (expected non-empty output directory path)`);
  process.exit(1);
}
try {
  assertSafeStillsOutputPath(PROJECT_DIR, OUT_DIR, '--out-dir');
  // 失败处理也会写报告或缓存，因此必须在进入可写的错误处理分支之前排除冲突。
  for (const name of ['qa_stills_report.json', 'qa_stills_cache.json']) {
    assertSafeStillsOutputPath(PROJECT_DIR, path.join(OUT_DIR, name), name);
  }
} catch (safeOutErr) {
  console.error(`[FAIL] ${safeOutErr?.message || safeOutErr}`);
  process.exit(1);
}

/**
 * 1. 关键静帧与局部 2× 放大清单（默认使用 fraction 按实际总帧数等比例自适应，彻底杜绝 8s 工程第 360 帧越界）：
 */
const TARGETS = [
  { fraction: 0.08, name: '01_opening_shot.png', inputProps: undefined, safeZone: false, allowBlank: false, crops: [] },
  { fraction: 0.35, name: '02_motion_progression.png', inputProps: undefined, safeZone: false, allowBlank: false, crops: [] },
  { fraction: 0.72, name: '03_transition_midpoint.png', inputProps: undefined, safeZone: false, allowBlank: false, crops: [] },
];

/**
 * 2. 运动序列轨迹拼图（STRIPS）：
 */
const STRIPS = [];

/**
 * 3. Gate 0 跨流派多套(4-6+)候选样片多行宫格比选总览图（COMPARE_GROUPS）：
 */
const COMPARE_GROUPS = [];

/**
 * 4. 自动运镜跨度初筛（MOTION_CHECKS）：
 */
const MOTION_CHECKS = [];

/**
 * 5. 镜头交接审片（CUT_PAIRS）与同帧顺序一致性对比（ORDER_CHECKS）：
 */
const CUT_PAIRS = [];
const ORDER_CHECKS = [];

const rootRequire = createRequire(path.join(PROJECT_DIR, 'package.json'));
function resolveRemotionPkgPath(pkgName) {
  try {
    return rootRequire.resolve(pkgName);
  } catch {
    const cliPkg = rootRequire.resolve('@remotion/cli/package.json');
    return createRequire(cliPkg).resolve(pkgName);
  }
}
function requireRemotionPkg(pkgName) {
  return rootRequire(resolveRemotionPkgPath(pkgName));
}
let bundle = null;
let openBrowser = null;
let selectComposition = null;
let renderStill = null;

async function renderFramesInSinglePersistentPage({
  serveUrl,
  composition,
  inputProps,
  frames,
  outPaths,
  chromiumOptions,
  puppeteerInstance,
  onBrowserLog,
  inspectFrame,
}) {
  try {
    const rendererPkgJson = resolveRemotionPkgPath('@remotion/renderer/package.json');
    const rendererReq = createRequire(rendererPkgJson);
    const rendererDist = path.join(path.dirname(rendererPkgJson), 'dist');
    const { makeOrReuseServer } = rendererReq(path.join(rendererDist, 'prepare-server.js'));
    const { setPropsAndEnv } = rendererReq(path.join(rendererDist, 'set-props-and-env.js'));
    const { puppeteerEvaluateWithCatch } = rendererReq(path.join(rendererDist, 'puppeteer-evaluate.js'));
    const { seekToFrame } = rendererReq(path.join(rendererDist, 'seek-to-frame.js'));
    const { takeFrame } = rendererReq(path.join(rendererDist, 'take-frame.js'));
    const { getAvailableMemory } = rendererReq(path.join(rendererDist, 'memory', 'get-available-memory.js'));
    const { NoReactInternals } = rendererReq('remotion/no-react');

    const timeoutMs = 30000;
    const { server, cleanupServer } = await makeOrReuseServer(
      undefined,
      {
        webpackConfigOrServeUrl: serveUrl,
        port: null,
        remotionRoot: PROJECT_DIR,
        offthreadVideoThreads: 2,
        logLevel: 'info',
        indent: false,
        offthreadVideoCacheSizeInBytes: null,
        binariesDirectory: null,
        forceIPv4: false,
        sampleRate: 48000,
      },
      { onDownload: () => undefined }
    );

    let page = null;
    try {
      page = await puppeteerInstance.newPage({
        context: server.sourceMap,
        logLevel: 'info',
        indent: false,
        pageIndex: 0,
        onBrowserLog: onBrowserLog || null,
        onLog: () => undefined,
      });
      await page.setViewport({
        width: composition.width,
        height: composition.height,
        deviceScaleFactor: 1,
      });
      const serializedInputProps = NoReactInternals.serializeJSONWithSpecialTypes({
        staticBase: null,
        indent: undefined,
        data: inputProps ?? {},
      }).serializedString;
      const serializedResolvedProps = NoReactInternals.serializeJSONWithSpecialTypes({
        indent: undefined,
        staticBase: null,
        data: composition.props ?? {},
      }).serializedString;

      await setPropsAndEnv({
        serializedInputPropsWithCustomSchema: serializedInputProps,
        envVariables: {},
        page,
        serveUrl: server.serveUrl,
        initialFrame: frames[0],
        attempt: 1,
        timeoutInMilliseconds: timeoutMs,
        proxyPort: server.offthreadPort,
        retriesRemaining: 2,
        audioEnabled: false,
        videoEnabled: true,
        indent: false,
        logLevel: 'info',
        onServeUrlVisited: () => undefined,
        isMainTab: true,
        mediaCacheSizeInBytes: null,
        preferredEffectBackend: 'auto',
        initialMemoryAvailable: getAvailableMemory('info'),
        darkMode: Boolean(chromiumOptions?.darkMode),
        sampleRate: 48000,
      });

      await puppeteerEvaluateWithCatch({
        pageFunction: (id, props, durationInFrames, fps, height, width, defaultCodec, defaultOutName, defaultVideoImageFormat, defaultPixelFormat, defaultProResProfile, defaultSampleRate) => {
          window.remotion_setBundleMode({
            type: 'composition',
            compositionName: id,
            serializedResolvedPropsWithSchema: props,
            compositionDurationInFrames: durationInFrames,
            compositionFps: fps,
            compositionHeight: height,
            compositionWidth: width,
            compositionDefaultCodec: defaultCodec,
            compositionDefaultOutName: defaultOutName,
            compositionDefaultVideoImageFormat: defaultVideoImageFormat,
            compositionDefaultPixelFormat: defaultPixelFormat,
            compositionDefaultProResProfile: defaultProResProfile,
            compositionDefaultSampleRate: defaultSampleRate,
          });
        },
        args: [
          composition.id,
          serializedResolvedProps,
          composition.durationInFrames,
          composition.fps,
          composition.height,
          composition.width,
          composition.defaultCodec,
          composition.defaultOutName,
          composition.defaultVideoImageFormat,
          composition.defaultPixelFormat,
          composition.defaultProResProfile,
          composition.defaultSampleRate,
        ],
        frame: null,
        page,
        timeoutInMilliseconds: timeoutMs,
      });

      // 在同一个不刷新的 DOM / WebGL2 上下文中依次跳帧并截图，真实复现跨帧残留污染
      for (let i = 0; i < frames.length; i++) {
        await seekToFrame({
          frame: frames[i],
          videoEnabled: true,
          audioEnabled: false,
          page,
          composition: composition.id,
          timeoutInMilliseconds: timeoutMs,
          indent: false,
          logLevel: 'info',
          attempt: i,
        });
        const capture = (output) => takeFrame({
          freePage: page,
          height: composition.height,
          width: composition.width,
          imageFormat: 'png',
          scale: 1,
          output,
          jpegQuality: 80,
          wantsBuffer: false,
          timeoutInMilliseconds: timeoutMs,
          remotionSharedMemory: null,
        });
        await capture(outPaths[i]);
        if (inspectFrame) {
          const evaluate = async (pageFunction, ...args) => {
            const result = await puppeteerEvaluateWithCatch({ pageFunction, args, frame: null, page, timeoutInMilliseconds: timeoutMs });
            return result.value;
          };
          await inspectFrame({ frame: frames[i], file: outPaths[i], capture, evaluate });
        }
      }
    } finally {
      if (page) await page.close();
      await cleanupServer(false);
    }
    return { usedFallback: false };
  } catch (err) {
    if (inspectFrame) throw new Error('排版检查未完成，无法从独立截图恢复 DOM 测量。' + (err?.message || err));
    console.warn(
      `[WARN] Single-persistent-page Remotion internals unavailable (${err?.message || err}); falling back to public renderStill() API.`
    );
    for (let i = 0; i < frames.length; i++) {
      await renderStill({
        composition,
        serveUrl,
        frame: frames[i],
        inputProps,
        output: outPaths[i],
        chromiumOptions,
        puppeteerInstance,
        onBrowserLog: onBrowserLog || undefined,
      });
    }
    return { usedFallback: true, fallbackReason: err?.message || String(err) };
  }
}

const STAMP_HUD = CLI_FLAGS['stamp-hud'] === true;
const qaReportPath = path.join(OUT_DIR, 'qa_stills_report.json');

let SAVED_PROJECT_CHOICES = null;
let CHOICE_REV_TAG = 'R0';
let CLI_INPUT_PROPS = undefined;
let TIMELINE_META = null;
let serveUrl = null;
let sharedBrowser = null;
let baseComp = null;
let onlyRange = null;
let effectiveGlBackend = null;
let mediaAssetHash = null;
let sourceCodeHash = null;
const reportTargets = [];
const reportStrips = [];
const reportCuts = [];
const reportOrderChecks = [];
const reportCompareGroups = [];
const reportMotionChecks = [];
let gridOutputMeta = null;
let cacheManifestPath = null;
let tmpWorkDir = null;
let nextCache = null;
let reportWrittenForFailure = false;
let layoutAudit = null;
let layoutResult = null;

function toSafeStillsReportPath(targetPath, projectDir) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return targetPath;
  const absTarget = path.resolve(targetPath.trim());
  const rel = path.relative(path.resolve(projectDir), absTarget);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.replace(/\\/g, '/');
  }
  return path.basename(absTarget);
}

function sanitizeStillsReportText(text, projectDir, extraAbsPaths = []) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  // 1) 优先替换已知完整路径（按长度降序，避免先被目录前缀或主目录截断残留子目录层级）
  const known = [...new Set(extraAbsPaths.filter((p) => typeof p === 'string' && p.trim()).map((p) => path.resolve(p.trim())))]
    .sort((a, b) => b.length - a.length);
  for (const absP of known) {
    const safeP = toSafeStillsReportPath(absP, projectDir);
    out = out.split(absP).join(safeP);
    const posixAbs = absP.replace(/\\/g, '/');
    if (posixAbs !== absP) out = out.split(posixAbs).join(safeP);
  }
  // 目录段允许空格，文件名后的空格仍保留错误码等上下文。
  out = out.replace(/[A-Za-z]:[\\/](?:[^\r\n"'<>|:*?\\/]+[\\/])*[^\s"'<>|:*?\\/]+/g, (hit) => {
    const trimmed = hit.replace(/[),.;:\]]+$/, '');
    const suffix = hit.slice(trimmed.length);
    if (process.platform !== 'win32') return path.win32.basename(trimmed) + suffix;
    return toSafeStillsReportPath(trimmed, projectDir) + suffix;
  });
  out = out.replace(/\\\\[^\s"'<>|:*?\\]+\\(?:[^\r\n"'<>|:*?\\]+\\)*[^\s"'<>|:*?\\]+/g, '[unc-path]');
  out = out.replace(/(?:^|(?<=[\s"'`(=,:：]))\/(?:Users|home|mnt\/[a-z]|Volumes|private\/var|tmp)\/(?:[^\r\n"'<>|:*?\/]+\/)*[^\s"'<>|:*?\/]+/g, (hit) => {
    const trimmed = hit.replace(/[),.;:\]]+$/, '');
    const suffix = hit.slice(trimmed.length);
    return toSafeStillsReportPath(trimmed, projectDir) + suffix;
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
        return toSafeStillsReportPath(trimmed, projectDir) + suffix;
      });
    }
  }
  return out;
}

function writeQaStillsReportFile(overallStatus, overallPass, errorMessage = null) {
  const safeGridMeta = gridOutputMeta
    ? {
        ...gridOutputMeta,
        requestedPath: path.isAbsolute(gridOutputMeta.requestedPath) || gridOutputMeta.requestedPath.split(/[\\/]/).includes('..')
          ? toSafeStillsReportPath(gridOutputMeta.outputPath, PROJECT_DIR)
          : gridOutputMeta.requestedPath.replace(/\\/g, '/'),
        outputPath: toSafeStillsReportPath(gridOutputMeta.outputPath, PROJECT_DIR),
      }
    : null;
  const props = typeof CLI_FLAGS.props === 'string' ? CLI_FLAGS.props.trim() : '';
  const safeError = errorMessage
    ? sanitizeStillsReportText(errorMessage, PROJECT_DIR, [
        PROJECT_DIR, OUT_DIR, qaReportPath, gridOutputMeta?.outputPath, path.resolve(PROJECT_DIR, ENTRY_REL),
        props && !props.startsWith('{') ? path.resolve(props) : null,
      ])
    : null;
  const payload = {
    version: resolveRuntimePluginVersion(),
    pass: overallPass,
    status: overallStatus,
    ...(safeError ? { error: safeError } : {}),
    compId: COMP_ID,
    width: baseComp?.width ?? null,
    height: baseComp?.height ?? null,
    fps: baseComp?.fps ?? null,
    durationInFrames: baseComp?.durationInFrames ?? null,
    onlyRange: onlyRange ? `${onlyRange.startSec}-${onlyRange.endSec}` : null,
    glBackend: effectiveGlBackend,
    stampHud: STAMP_HUD,
    choiceRevision: Number(SAVED_PROJECT_CHOICES?.revision || 0),
    mediaAssetHash,
    publicAssetHash: mediaAssetHash,
    sourceCodeHash,
    timeline: TIMELINE_META
      ? {
          sceneCount: TIMELINE_META.scenes.length,
          contentDurationSec: TIMELINE_META.contentDurationSec,
          showCredit: TIMELINE_META.showCredit,
          creditDurationSec: TIMELINE_META.creditDurationSec,
          cuts: TIMELINE_META.cuts,
          scenes: TIMELINE_META.scenes.map((s) => ({ id: s.id, startSec: s.startSec, endSec: s.endSec })),
        }
      : null,
    targets: reportTargets,
    strips: reportStrips,
    cutPairs: reportCuts,
    orderChecks: reportOrderChecks,
    compareGroups: reportCompareGroups,
    motionChecks: reportMotionChecks,
    ...(layoutResult && { layout: layoutResult }),
    ...(safeGridMeta ? { gridOutput: safeGridMeta } : {}),
    auditedAtIso: new Date().toISOString(),
  };
  return persistQaStillsReport(qaReportPath, payload);
}

try {
  if (CLI_UNKNOWN_FLAGS.length > 0) {
    throw new Error(`Unknown option(s): ${CLI_UNKNOWN_FLAGS.join(', ')}`);
  }
  if (CLI_POS.length > 0) {
    throw new Error(`Unexpected positional argument(s): ${CLI_POS.join(' ')}`);
  }
  if (CLI_INVALID_BOOL_FLAGS.length > 0) {
    const firstBad = CLI_INVALID_BOOL_FLAGS[0];
    throw new Error(`Invalid boolean value '${firstBad.rawValue}' for ${firstBad.flag} (expected true|false|1|0|yes|no|on|off)`);
  }
  if (CLI_FLAGS['layout-audit'] || CLI_FLAGS['layout-strict']) {
    const { prepareLayout } = await import('./layout-audit.mjs');
    const layoutFile = path.join(OUT_DIR, 'layout_report.json');
    const guard = (target) => assertSafeStillsOutputPath(PROJECT_DIR, target, 'layout');
    guard(layoutFile);
    layoutAudit = prepareLayout({ flags: CLI_FLAGS, layoutFile, guard });
  } else if (CLI_FLAGS.platform !== undefined || CLI_FLAGS['max-cps'] !== undefined) {
    throw new Error('--platform 和 --max-cps 需要 --layout-audit 或 --layout-strict');
  }
  for (const reqStrFlag of ['project', 'comp', 'entry', 'props']) {
    if (Object.prototype.hasOwnProperty.call(CLI_FLAGS, reqStrFlag)) {
      const v = CLI_FLAGS[reqStrFlag];
      if (v === true || typeof v !== 'string' || !v.trim()) {
        throw new Error(`Invalid --${reqStrFlag} '${String(v)}' (expected non-empty value)`);
      }
    }
  }
  const allowBrowserErrors = process.env.QA_ALLOW_BROWSER_ERRORS === '1';
  cacheManifestPath = path.join(OUT_DIR, 'qa_stills_cache.json');
  if (CLI_FLAGS['grid-out'] !== undefined) {
    if (typeof CLI_FLAGS['grid-out'] !== 'string' || !CLI_FLAGS['grid-out'].trim()) {
      throw new Error(`Invalid --grid-out '${String(CLI_FLAGS['grid-out'])}' (expected non-empty output PNG path)`);
    }
    const rawGrid = CLI_FLAGS['grid-out'].trim();
    const resolvedGridPath = path.isAbsolute(rawGrid) ? rawGrid : path.join(OUT_DIR, rawGrid);
    assertSafeStillsOutputPath(PROJECT_DIR, resolvedGridPath, '--grid-out');
    const metaCollision = detectGridOutputCollision({ gridOutputPath: resolvedGridPath, qaReportPath, cacheManifestPath });
    if (metaCollision.collided) {
      throw new Error(`Gate 2 阻断：--grid-out 路径与 ${metaCollision.kind} (${metaCollision.label}) 冲突: ${metaCollision.conflictWith}`);
    }
    gridOutputMeta = { requestedPath: rawGrid, outputPath: resolvedGridPath, generated: false, frameCount: 0, sha256: null };
  }
  if (CLI_FLAGS['only-range'] !== undefined) {
    onlyRange = parseOnlyRangeFrames(CLI_FLAGS['only-range'], 30);
  }
  if (CLI_FLAGS.frames !== undefined) {
    parseQuickFramesFlag(CLI_FLAGS.frames, 30, 1000000);
  }
  const parsedCutPairsOpt = parseCutPairsFlag(CLI_FLAGS['cut-pairs']);
  parseCheckOrderFlag(CLI_FLAGS['check-order']);
  const resolvedGl = resolveGlBackendForStills(CLI_FLAGS);
  effectiveGlBackend = resolvedGl ?? 'auto';

  ({ bundle } = requireRemotionPkg('@remotion/bundler'));
  ({ openBrowser, selectComposition, renderStill } = requireRemotionPkg('@remotion/renderer'));

  SAVED_PROJECT_CHOICES = loadSavedChoicesForStills(PROJECT_DIR);
  CHOICE_REV_TAG = `R${Number(SAVED_PROJECT_CHOICES?.revision || 0)}`;
  CLI_INPUT_PROPS = (() => {
    const saved = SAVED_PROJECT_CHOICES?.current && typeof SAVED_PROJECT_CHOICES.current === 'object' ? SAVED_PROJECT_CHOICES.current : {};
    let passed = {};
    if (typeof CLI_FLAGS.props === 'string' || CLI_FLAGS.props === true) {
      passed = parsePropsInputForStills(CLI_FLAGS.props);
    }
    if (CLI_FLAGS['show-credit'] !== undefined) {
      const rawSc = String(CLI_FLAGS['show-credit']).trim().toLowerCase();
      if (rawSc === 'true' || rawSc === '1' || rawSc === 'yes' || rawSc === 'on') passed.showCredit = true;
      else if (rawSc === 'false' || rawSc === '0' || rawSc === 'no' || rawSc === 'off') passed.showCredit = false;
    }
    const merged = {
      ...saved,
      ...passed,
      ...(saved.sceneVariants || passed.sceneVariants ? { sceneVariants: { ...(saved.sceneVariants || {}), ...(passed.sceneVariants || {}) } } : {}),
      ...(saved.sceneOverrides || passed.sceneOverrides ? { sceneOverrides: mergeSceneOverridesForStills(saved.sceneOverrides, passed.sceneOverrides) } : {}),
    };
    return Object.keys(merged).length > 0 ? merged : undefined;
  })();

  TIMELINE_META = loadTimelineMetadataForStills(PROJECT_DIR, CLI_INPUT_PROPS || {});
  fs.mkdirSync(OUT_DIR, { recursive: true });
  tmpWorkDir = fs.mkdtempSync(path.join(OUT_DIR, '.qa_stills_tmp_'));

  const entryPoint = path.resolve(PROJECT_DIR, ENTRY_REL);
  layoutAudit?.load(PROJECT_DIR, COMP_ID, ENTRY_REL, tmpWorkDir);
  // 先检查循环或越界联接，避免打包器提前跟随。
  mediaAssetHash = computeDirHash(path.join(PROJECT_DIR, 'public'));
  sourceCodeHash = computeSourceCodeHashForStills(PROJECT_DIR, ENTRY_REL, entryPoint);
  console.log(`Bundling ${COMP_ID} from ${entryPoint}...`);

  serveUrl = await bundle({
    entryPoint,
    webpackOverride: (cfg) => ({
      ...cfg,
      resolve: {
        ...cfg.resolve,
        modules: [path.join(PROJECT_DIR, 'node_modules'), ...(cfg.resolve?.modules || ['node_modules'])],
      },
    }),
  });
  const chromiumOptions = resolvedGl ? { gl: resolvedGl, headless: true } : { headless: true };
  const sysBrowser = resolveSystemBrowser();
  const browserLaunchOpts = {
    chromiumOptions,
    ...(sysBrowser ? { browserExecutable: sysBrowser.executable, chromeMode: sysBrowser.chromeMode } : {}),
  };
  sharedBrowser = await openBrowser('chrome', browserLaunchOpts);

  const compCache = new Map();
  const getComp = async (inputProps) => {
    const effProps = inputProps ?? CLI_INPUT_PROPS;
    const key = JSON.stringify(effProps ?? null);
    if (compCache.has(key)) return compCache.get(key);
    const comp = await selectComposition({
      serveUrl,
      id: COMP_ID,
      inputProps: effProps,
      puppeteerInstance: sharedBrowser,
    });
    compCache.set(key, comp);
    return comp;
  };

  baseComp = await getComp(undefined);
  onlyRange = parseOnlyRangeFrames(
    CLI_FLAGS['only-range'] !== undefined ? CLI_FLAGS['only-range'] : null,
    baseComp.fps
  );
  let prevCache = {};
  if (fs.existsSync(cacheManifestPath)) {
    try {
      const parsedCache = JSON.parse(fs.readFileSync(cacheManifestPath, 'utf8').replace(/^\uFEFF/, ''));
      prevCache = parsedCache && typeof parsedCache === 'object' && !Array.isArray(parsedCache) ? parsedCache : {};
    } catch {
      prevCache = {};
    }
  }
  const sanitizeStrictMap = (rawMap) => {
    const out = { ...(rawMap && typeof rawMap === 'object' ? rawMap : {}) };
    if (!allowBrowserErrors) {
      for (const [k, ent] of Object.entries(out)) {
        if (
          !ent ||
          ent.allowBrowserErrors !== false ||
          typeof ent.browserErrorCount !== 'number' ||
          ent.browserErrorCount > 0
        ) {
          delete out[k];
        }
      }
    }
    return out;
  };
  nextCache = {
    version: resolveRuntimePluginVersion(),
    glBackend: effectiveGlBackend,
    allowBrowserErrors,
    entries: sanitizeStrictMap(prevCache.entries),
    strips: sanitizeStrictMap(prevCache.strips),
    cutPairs: sanitizeStrictMap(prevCache.cutPairs),
  };

  const thumbCache = new Map();
  const CRITICAL_BROWSER_LOG_RE = /CONTEXT_LOST_WEBGL|Too many active WebGL contexts|Shader Error|Link Error|Failed to load resource|Uncaught/i;

  function makeBrowserLogCollector(label, errors) {
    return (log) => {
      const text = String(log?.text || '');
      if (log?.type === 'error' || CRITICAL_BROWSER_LOG_RE.test(text)) {
        errors.push(`[${label}] (${log?.type || 'log'}) ${text}`);
      }
    };
  }

  const resolvedCutSecs = [...CUT_PAIRS];
  const explicitCutSecs = new Set();
  if (Array.isArray(parsedCutPairsOpt)) {
    for (const cs of parsedCutPairsOpt) {
      resolvedCutSecs.push(cs);
      explicitCutSecs.add(cs);
    }
  }
  if (CLI_FLAGS['cut-pairs'] === true || parsedCutPairsOpt === 'auto' || (CLI_FLAGS['transition-mids'] === true && !Array.isArray(parsedCutPairsOpt))) {
    resolvedCutSecs.push(...loadCutTimestampsFromTimeline(PROJECT_DIR, CLI_INPUT_PROPS || {}));
  }
  const uniqueCuts = Array.from(new Set(resolvedCutSecs));

  const activeTargets = CLI_FLAGS.frames !== undefined
    ? parseQuickFramesFlag(CLI_FLAGS.frames, baseComp.fps, baseComp.durationInFrames)
    : TARGETS;
  const reservedOutputs = collectReservedStillOutputPaths({
    outDir: OUT_DIR, activeTargets, strips: STRIPS, uniqueCuts, compareGroups: COMPARE_GROUPS,
    globalSafeZone: GLOBAL_SAFE_ZONE, qaReportPath, cacheManifestPath,
  });
  if (layoutAudit) reservedOutputs.push({ path: layoutAudit.file, kind: 'layout', label: 'layout_report.json' });
  for (const output of reservedOutputs) assertSafeStillsOutputPath(PROJECT_DIR, output.path, output.kind);
  if (gridOutputMeta) {
    const gridCollision = detectGridOutputCollision({
      gridOutputPath: gridOutputMeta.outputPath,
      qaReportPath,
      cacheManifestPath,
      reservedOutputs,
    });
    if (gridCollision.collided) {
      throw new Error(`Gate 2 阻断：--grid-out 输出路径与 ${gridCollision.kind} (${gridCollision.label}) 冲突: ${gridCollision.conflictWith}`);
    }
  }
  const capturedTargetPaths = [];
  const capturedTargetLabels = [];
  const seenTargetFrameNames = new Map();
  const verifiedThisRunOutputs = new Map();
  const recordVerifiedOutput = (filePath, sha256, sourceKind) => {
    if (!filePath || !sha256) return;
    verifiedThisRunOutputs.set(normFsKeyStills(filePath), { path: path.resolve(filePath), sha256, sourceKind });
  };
  const registerTargetDerivedVerified = (item, derivedMeta) => {
    if (!item?.name || !derivedMeta) return;
    const stem = item.name.replace(/\.png$/i, '');
    if (derivedMeta.safeZoneSha256) {
      recordVerifiedOutput(path.join(OUT_DIR, `${stem}__safezone.png`), derivedMeta.safeZoneSha256, 'safe-zone');
    }
    if (Array.isArray(item.crops) && derivedMeta.cropsMeta && typeof derivedMeta.cropsMeta === 'object') {
      for (const c of item.crops) {
        const sha = derivedMeta.cropsMeta?.[c?.suffix]?.sha256;
        if (sha) {
          recordVerifiedOutput(path.join(OUT_DIR, `${stem}__${c.suffix}.png`), sha, 'crop');
        }
      }
    }
  };

  for (let tIdx = 0; tIdx < activeTargets.length; tIdx++) {
    const item = activeTargets[tIdx];
    const itemProps = item.inputProps ?? CLI_INPUT_PROPS;
    const composition = await getComp(itemProps);
    const adapted = adaptAndClampTargetFrame(item, composition.durationInFrames);
    const reqFrame = Number.isInteger(item.requestedFrame) ? item.requestedFrame : adapted.originalFrame;
    const wasClamped = Boolean(item.clamped) || adapted.clamped;
    if (wasClamped) {
      console.warn(`  [WARN] ${item.name} requestedFrame=${reqFrame} out of range (durationInFrames=${composition.durationInFrames}); clamped to ${adapted.frame}`);
    }
    const frame = adapted.frame;
    const duplicateOf = seenTargetFrameNames.has(frame) ? seenTargetFrameNames.get(frame) : null;
    if (duplicateOf) {
      console.warn(`  [WARN] ${item.name} collapses to duplicate sampled frame=${frame} (already covered by ${duplicateOf})`);
    } else {
      seenTargetFrameNames.set(frame, item.name);
    }
    const itemMeta = item.inputProps
      ? loadTimelineMetadataForStills(PROJECT_DIR, { ...(CLI_INPUT_PROPS || {}), ...item.inputProps })
      : TIMELINE_META;
    const hudInfo = formatFrameHudBadge(frame, composition.fps, itemMeta.scenes, CHOICE_REV_TAG, {
      showCredit: itemMeta.showCredit,
      creditDurationSec: itemMeta.creditDurationSec,
      contentDurationSec: itemMeta.contentDurationSec,
    });
    const outPath = path.join(OUT_DIR, item.name);
    const diskPngInfo = checkPngDiskFileAndDims(outPath);
    const existsOnDisk = Boolean(diskPngInfo);
    const diskDims = diskPngInfo?.dims ?? null;
    const propsHash = computePropsPairHash(composition.props, itemProps);
    const expectedEntry = {
      compId: COMP_ID,
      width: composition.width,
      height: composition.height,
      fps: composition.fps,
      durationInFrames: composition.durationInFrames,
      frame,
      sceneId: hudInfo.sceneId,
      timecode: hudInfo.timecode,
      choiceRev: CHOICE_REV_TAG,
      propsHash,
      publicAssetHash: mediaAssetHash,
      mediaAssetHash,
      sourceCodeHash,
      glBackend: effectiveGlBackend,
      allowBrowserErrors,
      hudBadge: STAMP_HUD ? hudInfo.badge : null,
    };
    const cacheEntry = prevCache.entries?.[item.name];
    const cacheDecision = resolveVerifiedCacheHit({
      decision: evaluateStillCacheDecision({
        existsOnDisk,
        diskDims,
        expected: expectedEntry,
        cacheEntry,
        onlyRange,
        requireUnstampedDiagnostics: STAMP_HUD,
      }),
      outPath,
      cacheEntry,
    });
    if (cacheDecision.hit) {
      console.log(`  [CACHED reason=${cacheDecision.reason}] ${item.name} (comp=${COMP_ID}, ${composition.width}x${composition.height}, frame=${frame})`);
      const cachedImg = decodePngRgb(outPath);
      const derivedMeta = ensureStillDerivedOutputs({
        img: cachedImg,
        item,
        outPath,
        outDir: OUT_DIR,
        globalSafeZone: GLOBAL_SAFE_ZONE,
        ffmpegBin: FFMPEG,
        forceRebuild: false,
        cacheEntry,
        currentSha: cacheEntry.sha256,
      });
      const cachedThumb = decodeUnstampedThumbB64(cacheEntry.unstampedThumbB64);
      let cachedLumaMeta = null;
      if (cachedThumb && hasValidCachedLumaDiagnostics(cacheEntry)) {
        thumbCache.set(item.name, cachedThumb);
        cachedLumaMeta = {
          unstampedThumbB64: cacheEntry.unstampedThumbB64,
          meanLuma: cacheEntry.meanLuma,
          clipWhitePct: cacheEntry.clipWhitePct,
          blankDeadFrame: cacheEntry.blankDeadFrame,
          overexposed: cacheEntry.overexposed,
        };
      } else {
        const rawAudit = inspectUnstampedLumaAndStampHud({ img: cachedImg, item, stampHud: false });
        thumbCache.set(item.name, rawAudit.thumb);
        cachedLumaMeta = {
          unstampedThumbB64: encodeUnstampedThumbB64(rawAudit.thumb),
          meanLuma: Number(rawAudit.lumaFull.mean.toFixed(2)),
          clipWhitePct: Number(rawAudit.lumaFull.clipWhitePct.toFixed(3)),
          blankDeadFrame: rawAudit.exposureRisk.isBlankDeadFrame,
          overexposed: rawAudit.exposureRisk.isOverexposed,
        };
      }
      nextCache.entries[item.name] = {
        ...cacheEntry,
        ...cachedLumaMeta,
        ...derivedMeta,
      };
      recordVerifiedOutput(outPath, cacheEntry.sha256, 'target:cached');
      registerTargetDerivedVerified(item, derivedMeta);
      capturedTargetPaths.push(outPath);
      capturedTargetLabels.push(item.label || hudInfo.timecode);
      reportTargets.push({
        name: item.name,
        action: 'CACHED',
        reason: cacheDecision.reason,
        ...expectedEntry,
        browserErrorCount: cacheEntry.browserErrorCount ?? 0,
        requestedFrame: reqFrame,
        clamped: wasClamped,
        duplicateOf,
        meanLuma: cachedLumaMeta.meanLuma,
        clipWhitePct: cachedLumaMeta.clipWhitePct,
        blankDeadFrame: cachedLumaMeta.blankDeadFrame,
        overexposed: cachedLumaMeta.overexposed,
        sha256: cacheEntry.sha256,
      });
      continue;
    }

    const browserErrors = [];
    const tmpTargetPath = path.join(tmpWorkDir, `target_${process.pid}_${tIdx}_${path.basename(outPath)}`);
    try {
      await renderStill({
        composition,
        serveUrl,
        frame,
        inputProps: itemProps,
        output: tmpTargetPath,
        chromiumOptions,
        puppeteerInstance: sharedBrowser,
        onBrowserLog: makeBrowserLogCollector(item.name, browserErrors),
      });
      if (browserErrors.length > 0) {
        for (const msg of browserErrors) console.error(`  [BROWSER_ERR] ${msg}`);
        if (!allowBrowserErrors) {
          throw new Error(`Gate 2 阻断：${item.name} 渲染期间捕获 ${browserErrors.length} 条浏览器错误/WebGL异常！`);
        }
      }

      const stat = fs.statSync(tmpTargetPath);
      if (!checkPngDiskFileAndDims(tmpTargetPath)) throw new Error(`Gate 2 阻断：${item.name} 文件异常过小或非有效 PNG (${stat.size} bytes)`);

      const img = decodePngRgb(tmpTargetPath);
      // 先检测纯净原帧亮度与死帧风险，再叠加 HUD 角标以免角标干扰死帧/高光判定
      const lumaAudit = inspectUnstampedLumaAndStampHud({
        img,
        item,
        hudBadge: hudInfo.badge,
        stampHud: STAMP_HUD,
        outPath: tmpTargetPath,
      });
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.renameSync(tmpTargetPath, outPath);
      const thumb = lumaAudit.thumb;
      thumbCache.set(item.name, thumb);
      const lumaFull = lumaAudit.lumaFull;
      const exposureRisk = lumaAudit.exposureRisk;
      for (const wMsg of exposureRisk.warnings) {
        console.warn(`  [WARN] ${item.name} ${wMsg}`);
      }
      capturedTargetPaths.push(outPath);
      capturedTargetLabels.push(item.label || hudInfo.timecode);
      const sha256 = computeFileSha256(outPath);
      const meanLumaVal = Number(lumaFull.mean.toFixed(2));
      const clipWhitePctVal = Number(lumaFull.clipWhitePct.toFixed(3));
      nextCache.entries[item.name] = {
        ...expectedEntry,
        browserErrorCount: browserErrors.length,
        unstampedThumbB64: encodeUnstampedThumbB64(thumb),
        meanLuma: meanLumaVal,
        clipWhitePct: clipWhitePctVal,
        blankDeadFrame: exposureRisk.isBlankDeadFrame,
        overexposed: exposureRisk.isOverexposed,
        sha256,
        updatedAtIso: new Date().toISOString(),
      };
      reportTargets.push({
        name: item.name,
        action: 'UPDATED',
        reason: cacheDecision.reason,
        ...expectedEntry,
        browserErrorCount: browserErrors.length,
        requestedFrame: reqFrame,
        clamped: wasClamped,
        duplicateOf,
        meanLuma: meanLumaVal,
        clipWhitePct: clipWhitePctVal,
        blankDeadFrame: exposureRisk.isBlankDeadFrame,
        overexposed: exposureRisk.isOverexposed,
        sha256,
      });
      console.log(`[UPDATED reason=${cacheDecision.reason}] Rendered ${item.name} [${hudInfo.badge}] (${composition.width}x${composition.height}, frame=${frame}, mean=${lumaFull.mean.toFixed(1)}, clipWhite=${lumaFull.clipWhitePct.toFixed(2)}%)`);

      const derivedMeta = ensureStillDerivedOutputs({
        img,
        item,
        outPath,
        outDir: OUT_DIR,
        globalSafeZone: GLOBAL_SAFE_ZONE,
        ffmpegBin: FFMPEG,
        forceRebuild: true,
        cacheEntry: null,
        currentSha: sha256,
      });
      Object.assign(nextCache.entries[item.name], derivedMeta);
      recordVerifiedOutput(outPath, sha256, 'target:updated');
      registerTargetDerivedVerified(item, derivedMeta);
    } catch (targetErr) {
      delete nextCache.entries[item.name];
      throw targetErr;
    } finally {
      if (fs.existsSync(tmpTargetPath)) fs.unlinkSync(tmpTargetPath);
    }
  }

  if (gridOutputMeta) {
    if (capturedTargetPaths.length === 0) {
      throw new Error('Gate 2 阻断：已指定 --grid-out，但本轮未产生任何有效静帧，拒绝跳过拼图输出');
    }
    composeContactGrid(capturedTargetPaths, gridOutputMeta.outputPath, 640, capturedTargetLabels, 10, 0);
    if (!checkPngDiskFileAndDims(gridOutputMeta.outputPath)) {
      throw new Error(`Gate 2 阻断：拼图输出 ${gridOutputMeta.outputPath} 无效或未生成`);
    }
    gridOutputMeta = {
      ...gridOutputMeta,
      generated: true,
      frameCount: capturedTargetPaths.length,
      sha256: computeFileSha256(gridOutputMeta.outputPath),
    };
    console.log(`Generated quick contact grid ${path.basename(gridOutputMeta.outputPath)} (${capturedTargetPaths.length} frames)`);
  }

  for (let sIdx = 0; sIdx < STRIPS.length; sIdx++) {
    const strip = STRIPS[sIdx];
    const stripProps = strip.inputProps ?? CLI_INPUT_PROPS;
    const composition = await getComp(stripProps);
    const clampedFrames = strip.frames.map((f) => adaptAndClampTargetFrame({ frame: f }, composition.durationInFrames).frame);
    const stripMeta = strip.inputProps
      ? loadTimelineMetadataForStills(PROJECT_DIR, { ...(CLI_INPUT_PROPS || {}), ...strip.inputProps })
      : TIMELINE_META;
    const outPath = path.join(OUT_DIR, strip.name);
    const diskPngInfo = checkPngDiskFileAndDims(outPath);
    const existsOnDisk = Boolean(diskPngInfo);
    const diskDims = diskPngInfo?.dims ?? null;
    const tileWidth = strip.tileWidth || 420;
    const expectedStripEntry = {
      compId: COMP_ID,
      width: composition.width,
      height: composition.height,
      fps: composition.fps,
      durationInFrames: composition.durationInFrames,
      frames: clampedFrames,
      tileWidth,
      choiceRev: CHOICE_REV_TAG,
      propsHash: computePropsPairHash(composition.props, stripProps),
      publicAssetHash: mediaAssetHash,
      mediaAssetHash,
      sourceCodeHash,
      glBackend: effectiveGlBackend,
      allowBrowserErrors,
    };
    const stripCacheEntry = prevCache.strips?.[strip.name];
    const stripDecision = resolveVerifiedCacheHit({
      decision: evaluateDerivedCacheDecision({
        existsOnDisk,
        diskDims,
        expected: expectedStripEntry,
        cacheEntry: stripCacheEntry,
        onlyRange,
        relevantFrames: clampedFrames,
      }),
      outPath,
      cacheEntry: stripCacheEntry,
    });
    if (stripDecision.hit) {
      console.log(`  [CACHED reason=${stripDecision.reason}] strip ${strip.name} (${clampedFrames.join(', ')})`);
      recordVerifiedOutput(outPath, stripCacheEntry.sha256, 'strip:cached');
      reportStrips.push({
        name: strip.name,
        action: 'CACHED',
        reason: stripDecision.reason,
        ...expectedStripEntry,
        browserErrorCount: stripCacheEntry.browserErrorCount ?? 0,
        sha256: stripCacheEntry.sha256,
      });
      continue;
    }
    const tmpPaths = [];
    try {
      let stripErrorCount = 0;
      for (let i = 0; i < clampedFrames.length; i++) {
        const tp = path.join(tmpWorkDir, `strip_${sIdx}_${i}_${path.basename(strip.name)}`);
        tmpPaths.push(tp);
        const stripErrors = [];
        await renderStill({
          composition,
          serveUrl,
          frame: clampedFrames[i],
          inputProps: stripProps,
          output: tp,
          chromiumOptions,
          puppeteerInstance: sharedBrowser,
          onBrowserLog: makeBrowserLogCollector(`${strip.name}#${clampedFrames[i]}`, stripErrors),
        });
        stripErrorCount += stripErrors.length;
        if (stripErrors.length > 0 && !allowBrowserErrors) {
          throw new Error(`Gate 2 阻断：序列拼图 ${strip.name} 第 ${clampedFrames[i]} 帧捕获浏览器错误: ${stripErrors[0]}`);
        }
      }
      const labels = clampedFrames.map((cf, i) => `${i + 1} ${formatFrameHudBadge(cf, composition.fps, stripMeta.scenes, CHOICE_REV_TAG, {
        showCredit: stripMeta.showCredit,
        creditDurationSec: stripMeta.creditDurationSec,
        contentDurationSec: stripMeta.contentDurationSec,
      }).timecode}`);
      composeHorizontalGrid(tmpPaths, outPath, tileWidth, labels, 6);
      const outDims = peekPngDimensions(outPath);
      const sha256 = computeFileSha256(outPath);
      recordVerifiedOutput(outPath, sha256, 'strip:updated');
      nextCache.strips[strip.name] = {
        ...expectedStripEntry,
        browserErrorCount: stripErrorCount,
        outWidth: outDims?.w ?? null,
        outHeight: outDims?.h ?? null,
        sha256,
        updatedAtIso: new Date().toISOString(),
      };
      reportStrips.push({
        name: strip.name,
        action: 'UPDATED',
        reason: stripDecision.reason,
        ...expectedStripEntry,
        browserErrorCount: stripErrorCount,
        sha256,
      });
      console.log(`[UPDATED reason=${stripDecision.reason}] Generated motion strip ${strip.name} (${clampedFrames.join(', ')})`);
    } catch (stripErr) {
      delete nextCache.strips[strip.name];
      throw stripErr;
    } finally {
      for (const tp of tmpPaths) {
        if (fs.existsSync(tp)) fs.unlinkSync(tp);
      }
    }
  }

  // 镜头交接连续性审片 (--cut-pairs / CUT_PAIRS)
  const includeTransMids = CLI_FLAGS['transition-mids'] === true;
  const basePropsHash = computePropsPairHash(baseComp.props, CLI_INPUT_PROPS);
  for (let cIdx = 0; cIdx < uniqueCuts.length; cIdx++) {
    const cutSec = uniqueCuts[cIdx];
    const pairFrames = resolveCutPairFramesOrThrow({
      cutSec,
      fps: baseComp.fps,
      durationInFrames: baseComp.durationInFrames,
      isExplicit: explicitCutSecs.has(cutSec),
    });
    if (!pairFrames) {
      console.warn(`  [WARN] Ignoring cut at ${cutSec}s without an outgoing and incoming sample`);
      continue;
    }
    const cardName = `cut_pair_${cIdx + 1}_${cutSec}s.png`;
    const outPath = path.join(OUT_DIR, cardName);
    const diskPngInfo = checkPngDiskFileAndDims(outPath);
    const existsOnDisk = Boolean(diskPngInfo);
    const diskDims = diskPngInfo?.dims ?? null;
    const expectedCutEntry = {
      compId: COMP_ID,
      width: baseComp.width,
      height: baseComp.height,
      fps: baseComp.fps,
      durationInFrames: baseComp.durationInFrames,
      cutSec,
      frames: pairFrames,
      tileWidth: 640,
      includeTransMids,
      choiceRev: CHOICE_REV_TAG,
      propsHash: basePropsHash,
      publicAssetHash: mediaAssetHash,
      mediaAssetHash,
      sourceCodeHash,
      glBackend: effectiveGlBackend,
      allowBrowserErrors,
    };
    const cutCacheEntry = prevCache.cutPairs?.[cardName];
    const cutDecision = resolveVerifiedCacheHit({
      decision: evaluateDerivedCacheDecision({
        existsOnDisk,
        diskDims,
        expected: expectedCutEntry,
        cacheEntry: cutCacheEntry,
        onlyRange,
        relevantFrames: pairFrames,
      }),
      outPath,
      cacheEntry: cutCacheEntry,
    });
    if (cutDecision.hit) {
      console.log(`  [CACHED reason=${cutDecision.reason}] cut pair ${cardName} (frames=${pairFrames.join(',')})`);
      recordVerifiedOutput(outPath, cutCacheEntry.sha256, 'cut-pair:cached');
      reportCuts.push({
        cardName,
        action: 'CACHED',
        reason: cutDecision.reason,
        cutSec,
        frames: pairFrames,
        browserErrorCount: cutCacheEntry.browserErrorCount ?? 0,
        scaleRatio: cutCacheEntry.scaleRatio ?? null,
        centerDelta: cutCacheEntry.centerDelta ?? null,
        advisories: Array.isArray(cutCacheEntry.advisories) ? cutCacheEntry.advisories : [],
        sha256: cutCacheEntry.sha256,
      });
      continue;
    }
    const tmpCutPaths = [];
    try {
      let cutErrorCount = 0;
      for (let i = 0; i < pairFrames.length; i++) {
        const tp = path.join(tmpWorkDir, `cut_${cIdx}_${i}.png`);
        tmpCutPaths.push(tp);
        const cutErrs = [];
        await renderStill({
          composition: baseComp,
          serveUrl,
          frame: pairFrames[i],
          inputProps: CLI_INPUT_PROPS,
          output: tp,
          chromiumOptions,
          puppeteerInstance: sharedBrowser,
          onBrowserLog: makeBrowserLogCollector(`cut#${cIdx}@${pairFrames[i]}`, cutErrs),
        });
        cutErrorCount += cutErrs.length;
        if (cutErrs.length > 0 && !allowBrowserErrors) {
          throw new Error(`Gate 2 阻断：切点审片 #${cIdx + 1} 捕获浏览器错误: ${cutErrs[0]}`);
        }
      }
      const imgs = tmpCutPaths.map((p) => decodePngRgb(p));
      const metrics = analyzeCutPairMetrics(imgs[0], imgs[1], imgs[2], imgs[3]);
      if (includeTransMids) {
        const midLuma = analyzeFrameLuma(imgs[2].rgb);
        if (midLuma.mean < 4.0 && midLuma.std < 2.2) {
          metrics.advisories.push(`转场中点疑似死黑空帧 (mean=${midLuma.mean.toFixed(1)}, std=${midLuma.std.toFixed(2)}，非刻意黑场转折请复核)`);
        } else if (midLuma.clipWhitePct > 25.0) {
          metrics.advisories.push(`转场中点过曝死白 (clipWhite=${midLuma.clipWhitePct.toFixed(1)}%)`);
        }
      }
      composeCutPairCard(imgs[0], imgs[1], imgs[2], imgs[3], metrics, outPath, 640);
      const outDims = peekPngDimensions(outPath);
      const sha256 = computeFileSha256(outPath);
      recordVerifiedOutput(outPath, sha256, 'cut-pair:updated');
      const scaleRatio = Number(metrics.scaleRatio.toFixed(3));
      const centerDelta = Number(metrics.centerDelta.toFixed(3));
      nextCache.cutPairs[cardName] = {
        ...expectedCutEntry,
        browserErrorCount: cutErrorCount,
        outWidth: outDims?.w ?? null,
        outHeight: outDims?.h ?? null,
        scaleRatio,
        centerDelta,
        advisories: metrics.advisories,
        sha256,
        updatedAtIso: new Date().toISOString(),
      };
      reportCuts.push({
        cardName,
        action: 'UPDATED',
        reason: cutDecision.reason,
        cutSec,
        frames: pairFrames,
        browserErrorCount: cutErrorCount,
        scaleRatio,
        centerDelta,
        advisories: metrics.advisories,
        sha256,
      });
      console.log(
        `[UPDATED reason=${cutDecision.reason}] Generated cut pair ${cardName} (frames=${pairFrames.join(',')}, scaleRatio=${metrics.scaleRatio.toFixed(2)}, gaze=${metrics.fOutEnd.gazeBias}->${metrics.fInStart.gazeBias})`
      );
      for (const adv of metrics.advisories) {
        console.log(`  [REVIEW] Cut #${cIdx + 1} (${cutSec}s): ${adv}`);
      }
    } catch (cutErr) {
      delete nextCache.cutPairs[cardName];
      throw cutErr;
    } finally {
      for (const tp of tmpCutPaths) {
        if (fs.existsSync(tp)) fs.unlinkSync(tp);
      }
    }
  }

  for (let gi = 0; gi < COMPARE_GROUPS.length; gi++) {
    const grp = COMPARE_GROUPS[gi];
    const imgPaths = validateCompareGroupInputs({ grp, outDir: OUT_DIR, verifiedOutputs: verifiedThisRunOutputs });
    const outGrpPath = path.join(OUT_DIR, grp.name);
    const grpReserved = collectReservedStillOutputPaths({
      outDir: OUT_DIR,
      activeTargets,
      strips: STRIPS,
      uniqueCuts,
      compareGroups: COMPARE_GROUPS.filter((_, idx) => idx !== gi),
      globalSafeZone: GLOBAL_SAFE_ZONE,
      qaReportPath,
      cacheManifestPath,
    });
    if (gridOutputMeta?.outputPath) {
      grpReserved.push({
        path: path.resolve(gridOutputMeta.outputPath),
        kind: 'grid-out',
        label: path.basename(gridOutputMeta.outputPath),
      });
    }
    const grpCollision = detectGridOutputCollision({ gridOutputPath: outGrpPath, qaReportPath, cacheManifestPath, reservedOutputs: grpReserved });
    if (grpCollision.collided) {
      throw new Error(`Gate 2 阻断：COMPARE_GROUPS '${grp.name}' 与 ${grpCollision.kind} (${grpCollision.label}) 路径冲突`);
    }
    const labels = (grp.labels || grp.items.map((_, i) => String.fromCharCode(65 + i))).map((lb) => `${lb} ${CHOICE_REV_TAG}`);
    composeContactGrid(imgPaths, outGrpPath, grp.tileWidth || 560, labels, 10, grp.columns || 0);
    const grpSha = computeFileSha256(outGrpPath);
    recordVerifiedOutput(outGrpPath, grpSha, 'compare-group');
    reportCompareGroups.push({
      name: grp.name,
      items: [...grp.items],
      tileWidth: grp.tileWidth || 560,
      columns: grp.columns || 0,
      sha256: grpSha,
    });
    console.log(`Generated multi-variant comparison grid ${grp.name} (${imgPaths.length} variants)`);
  }

  for (const mc of MOTION_CHECKS) {
    const mcRes = evaluateMotionCheckItem({
      mc,
      outDir: OUT_DIR,
      verifiedOutputs: verifiedThisRunOutputs,
      thumbCache,
    });
    reportMotionChecks.push({
      label: mcRes.label,
      a: mcRes.a,
      b: mcRes.b,
      diff: mcRes.diff,
      minDiff: mcRes.minDiff,
      pass: mcRes.pass,
    });
    if (!mcRes.pass) {
      console.warn(`  [WARN] Motion check '${mc.label}' (${mc.a} -> ${mc.b}) pixel diff=${mcRes.rawDiff.toFixed(2)} < ${mcRes.minDiff}，疑似静止或假运镜！`);
    } else {
      console.log(`  [PASS] Motion check '${mc.label}': pixel diff=${mcRes.rawDiff.toFixed(2)}`);
    }
  }

  // 同帧顺序一致性检查（单页持久 Chromium 上下文顺序跳帧 vs 独立冷启动单帧，--check-order / ORDER_CHECKS）
  const resolvedOrderChecks = [...ORDER_CHECKS];
  const cliOrderCheck = parseCheckOrderFlag(CLI_FLAGS['check-order']);
  if (cliOrderCheck) {
    resolvedOrderChecks.push(cliOrderCheck);
  }

  let firstOrderCheckError = null;
  let orderFailStatus = 'pass';
  for (let oi = 0; oi < resolvedOrderChecks.length; oi++) {
    const oc = resolvedOrderChecks[oi];
    const orderProps = oc.inputProps ?? CLI_INPUT_PROPS;
    const comp = await getComp(orderProps);
    const frameCheck = resolveOrderCheckFrames(oc, comp.durationInFrames);
    if (!frameCheck.ok) {
      const errMsg = `Gate 2 阻断：Order check '${oc.label}' 参数无效（${frameCheck.reason}）`;
      reportOrderChecks.push({
        label: oc.label,
        compId: COMP_ID,
        mode: 'invalid-order-frames',
        verified: false,
        status: 'failed',
        pass: false,
        reason: frameCheck.reason,
        requestedWarmFrame: frameCheck.requestedWarmFrame,
        requestedTargetFrame: frameCheck.requestedTargetFrame,
        warmFrame: frameCheck.warmFrame,
        targetFrame: frameCheck.targetFrame,
        maxFrame: frameCheck.maxFrame,
        maxChannelDiff: null,
        meanDiff: null,
        tol: oc.maxChannelDiff ?? 2,
      });
      if (!firstOrderCheckError) {
        firstOrderCheckError = new Error(errMsg);
        orderFailStatus = 'failed';
      }
      continue;
    }
    const warmF = frameCheck.warmFrame;
    const targF = frameCheck.targetFrame;
    const seqWarm = path.join(tmpWorkDir, `order_warm_${oi}.png`);
    const seqOut = path.join(tmpWorkDir, `order_seq_${oi}.png`);
    const isoOut = path.join(tmpWorkDir, `order_iso_${oi}.png`);
    let isoBrowser = null;
    try {
      const seqErrors = [];
      const orderRenderRes = await renderFramesInSinglePersistentPage({
        serveUrl,
        composition: comp,
        inputProps: orderProps,
        frames: [warmF, targF],
        outPaths: [seqWarm, seqOut],
        chromiumOptions,
        puppeteerInstance: sharedBrowser,
        onBrowserLog: makeBrowserLogCollector(`orderSeq:${oc.label}`, seqErrors),
      });
      if (seqErrors.length > 0 && process.env.QA_ALLOW_BROWSER_ERRORS !== '1') {
        const errMsg = `Gate 2 阻断：Order check '${oc.label}' 同页序列渲染捕获浏览器错误: ${seqErrors[0]}`;
        reportOrderChecks.push({
          label: oc.label,
          compId: COMP_ID,
          mode: orderRenderRes?.usedFallback ? 'public-renderStill-fallback' : 'single-persistent-page-vs-cold-boot',
          verified: false,
          status: 'failed',
          pass: false,
          reason: errMsg,
          requestedWarmFrame: frameCheck.requestedWarmFrame,
          requestedTargetFrame: frameCheck.requestedTargetFrame,
          warmFrame: warmF,
          targetFrame: targF,
          maxChannelDiff: null,
          meanDiff: null,
          tol: oc.maxChannelDiff ?? 2,
        });
        if (!firstOrderCheckError) {
          firstOrderCheckError = new Error(errMsg);
          orderFailStatus = 'failed';
        }
        continue;
      }

      const tol = oc.maxChannelDiff ?? 2;
      let maxD = null;
      let meanD = null;
      if (!orderRenderRes?.usedFallback) {
        const isoErrors = [];
        isoBrowser = await openBrowser('chrome', browserLaunchOpts);
        await renderStill({
          composition: comp,
          serveUrl,
          frame: targF,
          inputProps: orderProps,
          output: isoOut,
          chromiumOptions,
          puppeteerInstance: isoBrowser,
          onBrowserLog: makeBrowserLogCollector(`orderIso:${oc.label}`, isoErrors),
        });
        if (isoErrors.length > 0 && process.env.QA_ALLOW_BROWSER_ERRORS !== '1') {
          const errMsg = `Gate 2 阻断：Order check '${oc.label}' 冷启动渲染捕获浏览器错误: ${isoErrors[0]}`;
          reportOrderChecks.push({
            label: oc.label,
            compId: COMP_ID,
            mode: 'single-persistent-page-vs-cold-boot',
            verified: false,
            status: 'failed',
            pass: false,
            reason: errMsg,
            requestedWarmFrame: frameCheck.requestedWarmFrame,
            requestedTargetFrame: frameCheck.requestedTargetFrame,
            warmFrame: warmF,
            targetFrame: targF,
            maxChannelDiff: null,
            meanDiff: null,
            tol,
          });
          if (!firstOrderCheckError) {
            firstOrderCheckError = new Error(errMsg);
            orderFailStatus = 'failed';
          }
          continue;
        }
        const seqImg = decodePngRgb(seqOut);
        const isoImg = decodePngRgb(isoOut);
        maxD = maxRgbChannelDiff(seqImg.rgb, isoImg.rgb);
        meanD = meanRgbDiff(seqImg.rgb, isoImg.rgb);
      }

      const orderOutcome = evaluateOrderCheckOutcome({
        usedFallback: Boolean(orderRenderRes?.usedFallback),
        fallbackReason: orderRenderRes?.fallbackReason || null,
        maxChannelDiff: maxD,
        tol,
      });

      reportOrderChecks.push({
        label: oc.label,
        compId: COMP_ID,
        mode: orderRenderRes?.usedFallback ? 'public-renderStill-fallback' : 'single-persistent-page-vs-cold-boot',
        verified: orderOutcome.verified,
        status: orderOutcome.status,
        pass: orderOutcome.pass,
        reason: orderOutcome.reason,
        requestedWarmFrame: frameCheck.requestedWarmFrame,
        requestedTargetFrame: frameCheck.requestedTargetFrame,
        warmFrame: warmF,
        targetFrame: targF,
        maxChannelDiff: maxD,
        meanDiff: meanD === null ? null : Number(meanD.toFixed(3)),
        tol,
      });

      if (!orderOutcome.pass) {
        const errMsg = orderOutcome.status === 'unverified'
          ? `Gate 2 阻断：Order check '${oc.label}' 无法在同持久页执行（后备独立 renderStill 无法验证同页跳帧状态隔离），已标记为 unverified (${orderOutcome.reason})`
          : `Gate 2 阻断：Order check '${oc.label}' 同页持久上下文 (${warmF}->${targF}) 与冷启动单帧 (${targF}) 不一致 (maxChannelDiff=${maxD} > ${tol}, meanDiff=${meanD === null ? 'n/a' : meanD.toFixed(2)})`;
        if (!firstOrderCheckError) {
          firstOrderCheckError = new Error(errMsg);
          orderFailStatus = orderOutcome.status;
        }
        continue;
      }

      console.log(`  [PASS] Order check '${oc.label}' (single-page ${warmF}->${targF} vs cold ${targF}): maxChannelDiff=${maxD} (<= ${tol})`);
    } finally {
      if (isoBrowser) await isoBrowser.close({ silent: true });
      for (const p of [seqWarm, seqOut, isoOut]) {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    }
  }

  if (layoutAudit) {
    const errors = [];
    const frames = activeTargets.filter((item) => item.inputProps == null)
      .map((item) => adaptAndClampTargetFrame(item, baseComp.durationInFrames).frame);
    layoutResult = await layoutAudit.inspect({
      composition: baseComp, inputProps: CLI_INPUT_PROPS, serveUrl, chromiumOptions, puppeteerInstance: sharedBrowser,
      onBrowserLog: makeBrowserLogCollector('layout', errors),
    }, frames, {
      renderFramesInSinglePersistentPage, decodePngRgb, encodePngRgb, drawRectStrokeRgb, blendRect, drawBadge,
      computeFileSha256, recordVerifiedOutput, errors,
    });
    if (!layoutResult.pass) throw new Error('Gate 2 排版检查未通过，请检查 layout_report.json 及标注图');
  }
  const totalCheckedItems = computeCheckedItemsCount({
    targets: reportTargets,
    strips: reportStrips,
    cutPairs: reportCuts,
    orderChecks: reportOrderChecks,
    compareGroups: reportCompareGroups,
    motionChecks: reportMotionChecks,
  });
  if (totalCheckedItems === 0 && !layoutResult?.frames) {
    throw new Error('Gate 2 阻断：本轮未检查任何审片项（targets/strips/cutPairs/orderChecks/compareGroups/motionChecks 均为空），拒绝输出 pass:true');
  }

  if (tmpWorkDir && fs.existsSync(tmpWorkDir)) {
    fs.rmSync(tmpWorkDir, { recursive: true, force: true });
    tmpWorkDir = null;
  }
  verifyDeliveredPngOutputsIntact({
    outDir: OUT_DIR,
    gridOutputMeta,
    reportCompareGroups,
    verifiedOutputs: verifiedThisRunOutputs,
  });

  fs.writeFileSync(cacheManifestPath, JSON.stringify(nextCache, null, 2) + '\n', 'utf8');
  writeQaStillsReportFile(firstOrderCheckError ? orderFailStatus : 'pass', !firstOrderCheckError, firstOrderCheckError ? firstOrderCheckError.message : null);
  if (firstOrderCheckError) {
    reportWrittenForFailure = true;
    throw firstOrderCheckError;
  }
  console.log(`QA_STILLS_AND_CROPS_OK=1 (report=${qaReportPath})`);
} catch (err) {
  if (cacheManifestPath && nextCache) {
    try {
      fs.mkdirSync(path.dirname(cacheManifestPath), { recursive: true });
      fs.writeFileSync(cacheManifestPath, JSON.stringify(nextCache, null, 2) + '\n', 'utf8');
    } catch {
      // ignore secondary cache persistence error
    }
  }
  if (!reportWrittenForFailure) {
    try {
      writeQaStillsReportFile('failed', false, err?.message || String(err));
    } catch {
      // ignore secondary report write error
    }
  }
  throw err;
} finally {
  if (sharedBrowser) {
    await sharedBrowser.close({ silent: true });
  }
  if (tmpWorkDir && fs.existsSync(tmpWorkDir)) {
    try {
      fs.rmSync(tmpWorkDir, { recursive: true, force: true });
    } catch {
      // ignore temp dir cleanup errors in finally
    }
  }
  if (serveUrl && !/^https?:\/\//i.test(serveUrl)) {
    const resolvedBundle = path.resolve(serveUrl);
    const tmpBase = path.resolve(os.tmpdir());
    if (resolvedBundle.startsWith(tmpBase) && fs.existsSync(resolvedBundle)) {
      fs.rmSync(resolvedBundle, { recursive: true, force: true });
    }
  }
}
