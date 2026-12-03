/**
 * 纯码影业 · 多节点关键帧 + Gate 0 多套(4-6+)流派样片多行宫格比选 + 运动轨迹拼图 + 局部 2× 放大 + 镜头交接审片 + 可追溯增量缓存与同页帧序质检脚本（v3.17.0）
 * 零外部 npm 依赖，跨 Windows / macOS / Linux 通用：
 * - A/B/C 并排对比图、运动序列拼图、镜头交接叠加对照图、安全区参考线、死帧与暗底局部死白筛查均由 Node.js 原生 node:zlib 纯内存完成；
 * - 支持 `--frames <12.5,01:20,f360>` 免改代码快捷抓帧与 `--grid-out <sheet.png>` 一键拼宫格，支持 `--transition-mids` 抽检转场中点防意外死黑/过曝；
 * - `--only-range` 仅复用尺寸、素材、源代码、审片角标和 PNG 内容均匹配的缓存，决策写入 `qa_stills_report.json`；
 * - `--check-order` 使用单页持久 Chromium DOM/WebGL 上下文顺序跳转渲染，精确暴露并阻断跨帧同页 `useRef`/全局变量/Shader 污染。
 *
 * 用法：
 *   node qa-stills-template.mjs [--project <dir>] [--out-dir <dir>] [--comp MainComposition] [--props <jsonOrFile>]
 *                               [--frames <sec|MM:SS|fFrame,...>] [--grid-out <sheet.png>]
 *                               [--only-range <startSec-endSec>] [--cut-pairs [sec1,sec2,...]] [--transition-mids]
 *                               [--check-order <warm,target>] [--stamp-hud]
 *   node qa-stills-template.mjs --self-test [可选真实PNG路径]
 */
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const QA_BOOLEAN_FLAGS = new Set(['self-test', 'check-env', 'help', 'stamp-hud', 'safe-zone', 'transition-mids', 'show-credit']);
const QA_BOOL_LITERAL_RE = /^(true|false|1|0|yes|no|on|off)$/i;

function parseQaBoolLiteral(val) {
  return /^(true|1|yes|on)$/i.test(String(val).trim());
}

function parseCliArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq > 2) {
        const key = tok.slice(2, eq);
        const rawVal = tok.slice(eq + 1);
        flags[key] = QA_BOOLEAN_FLAGS.has(key) && QA_BOOL_LITERAL_RE.test(rawVal) ? parseQaBoolLiteral(rawVal) : rawVal;
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (QA_BOOLEAN_FLAGS.has(key)) {
          if (next !== undefined && QA_BOOL_LITERAL_RE.test(next)) {
            flags[key] = parseQaBoolLiteral(next);
            i++;
          } else {
            flags[key] = true;
          }
        } else if (key === 'cut-pairs') {
          if (next !== undefined && (next === 'auto' || /^\d/.test(next))) {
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
  return { pos, flags };
}

const { pos: CLI_POS, flags: CLI_FLAGS } = parseCliArgs(process.argv.slice(2));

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
const ENTRY_REL = process.env.REMOTION_ENTRY || path.join('src', 'index.ts');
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
  const idatChunks = [];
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
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  const bppMap = { 0: 1, 2: 3, 4: 2, 6: 4 };
  if (bitDepth !== 8 || !(colorType in bppMap)) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}) in ${pngPath}`);
  }
  const bpp = bppMap[colorType];
  const stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const recon = Buffer.alloc(h * stride);

  for (let y = 0; y < h; y++) {
    const ftype = raw[y * (stride + 1)];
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
  if (!spec || typeof spec !== 'string') return [];
  const safeFps = fps > 0 ? fps : 30;
  const maxIdx = Math.max(0, durationInFrames - 1);
  const items = [];
  const tokens = spec.split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    let rawFrame = NaN;
    let labelTag = tok;
    if (/^[fF]\d+$/.test(tok)) {
      rawFrame = Number(tok.slice(1));
      labelTag = `f${rawFrame}`;
    } else if (/^\d{1,2}:\d{2}(?:\.\d+)?$/.test(tok)) {
      const [mm, ss] = tok.split(':');
      const sec = Number(mm) * 60 + Number(ss);
      rawFrame = Math.round(sec * safeFps);
      labelTag = `${sec.toFixed(1)}s`;
    } else {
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
    const frame = Math.max(0, Math.min(maxIdx, Math.round(rawFrame)));
    const safeTag = labelTag.replace(/[^A-Za-z0-9._-]+/g, '_');
    items.push({
      frame,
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
  if (!rangeStr || typeof rangeStr !== 'string' || !rangeStr.includes('-')) return null;
  const parts = rangeStr.split('-');
  if (parts.length !== 2) return null;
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

function computeDirHash(dirPath, exts) {
  const h = crypto.createHash('sha256');
  const skip = new Set(['node_modules', '.git', 'out', 'dist', 'build', '.remotion', 'scratch', 'qa_stills']);
  const collected = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        if (!skip.has(ent.name)) walk(path.join(d, ent.name));
      } else if (ent.isFile() && (!exts || exts.has(path.extname(ent.name).toLowerCase()))) {
        collected.push(path.join(d, ent.name));
      }
    }
  };
  walk(dirPath);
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
  if (cacheEntry.sourceCodeHash !== expected.sourceCodeHash) {
    return { ok: false, reason: 'source-code-changed' };
  }
  return { ok: true, reason: null };
}

function evaluateStillCacheDecision({ existsOnDisk, diskDims, expected, cacheEntry, onlyRange }) {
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
    const raw = eff?.durationScale;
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
  try {
    return JSON.parse(fs.readFileSync(cp, 'utf8'));
  } catch {
    return null;
  }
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

  // Strip interface / type declarations
  while (true) {
    const m = code.match(/(?:^|\n)[ \t]*(?:export\s+)?(interface|type)\s+\w+/);
    if (!m || m.index === undefined) break;
    const isIface = m[1] === 'interface';
    let i = m.index + m[0].length;
    let depth = 0;
    let sawBrace = false;
    while (i < code.length) {
      const ch = code[i];
      if (ch === '{') {
        depth++;
        sawBrace = true;
      } else if (ch === '}') {
        depth = Math.max(0, depth - 1);
        if (isIface && sawBrace && depth === 0) {
          i++;
          break;
        }
      } else if (!isIface && ch === ';' && depth === 0) {
        i++;
        break;
      }
      i++;
    }
    code = code.slice(0, m.index) + code.slice(i);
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
      const parsed = JSON.parse(fs.readFileSync(absPath, 'utf8'));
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

function formatFrameHudBadge(frame, fps, scenes, choiceRevTag = 'R0') {
  const safeFps = fps > 0 ? fps : 30;
  const sec = Math.max(0, frame / safeFps);
  const tenths = Math.round(sec * 10);
  const totalSec = Math.floor(tenths / 10);
  const tc = `${String(Math.floor(totalSec / 60)).padStart(2, '0')}:${String(totalSec % 60).padStart(2, '0')}.${tenths % 10}`;
  let sceneIdx = -1;
  let sceneId = null;
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    const start = Number(s.startSec);
    const end = Number(s.endSec);
    const atTail = i === scenes.length - 1 && sec <= end + 1e-4;
    if (sec >= start - 1e-4 && (sec < end - 1e-4 || atTail)) {
      sceneIdx = i;
      sceneId = s.id;
      break;
    }
  }
  let sTag = sceneIdx >= 0 ? `S${sceneIdx + 1}` : 'SF';
  if (sceneIdx < 0 && scenes.length > 0 && sec > Number(scenes[scenes.length - 1].endSec) + 1e-4) {
    sceneId = 'credit';
    sTag = 'CREDIT';
  }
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
    const realSample = process.argv[stIdx + 1];
    let realDecInfo = 'none';
    if (realSample && !realSample.startsWith('--') && fs.existsSync(realSample)) {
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
    const cliBoolTest = parseCliArgs(['--stamp-hud', 'pos.png', '--cut-pairs', 'next-arg', '--transition-mids', 'false']);
    const cliCutAutoTest = parseCliArgs(['--cut-pairs', 'auto', '--safe-zone', '--help']);
    const cliCutListTest = parseCliArgs(['--cut-pairs', '2.5,5.0']);
    const cliParsingOk =
      cliBoolTest.flags['stamp-hud'] === true &&
      cliBoolTest.flags['cut-pairs'] === true &&
      cliBoolTest.flags['transition-mids'] === false &&
      cliBoolTest.pos.length === 2 &&
      cliBoolTest.pos[0] === 'pos.png' &&
      cliBoolTest.pos[1] === 'next-arg' &&
      cliCutAutoTest.flags['cut-pairs'] === 'auto' &&
      cliCutAutoTest.flags['safe-zone'] === true &&
      cliCutAutoTest.flags.help === true &&
      cliCutAutoTest.pos.length === 0 &&
      cliCutListTest.flags['cut-pairs'] === '2.5,5.0';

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
      submodTimelineOk &&
      derivedCacheOk &&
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

if (CLI_FLAGS.help === true) {
  console.log(
    '用法: node qa-stills-template.mjs [--project <dir>] [--out-dir <dir>] [--comp MainComposition] [--props <jsonOrFile>] [--frames <sec|MM:SS|fFrame,...>] [--grid-out <sheet.png>] [--only-range <startSec-endSec>] [--cut-pairs [auto|sec1,sec2,...]] [--transition-mids] [--check-order <warm,target>] [--stamp-hud] [--safe-zone] [--show-credit [bool]] [--self-test]'
  );
  process.exit(0);
}

if (CLI_FLAGS['check-env'] || CLI_FLAGS['self-test']) {
  const code = runSelfTest();
  process.exit(code);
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

fs.mkdirSync(OUT_DIR, { recursive: true });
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
const { bundle } = requireRemotionPkg('@remotion/bundler');
const { openBrowser, selectComposition, renderStill } = requireRemotionPkg('@remotion/renderer');

async function renderFramesInSinglePersistentPage({
  serveUrl,
  composition,
  inputProps,
  frames,
  outPaths,
  chromiumOptions,
  puppeteerInstance,
  onBrowserLog,
}) {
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
      await takeFrame({
        freePage: page,
        height: composition.height,
        width: composition.width,
        imageFormat: 'png',
        scale: 1,
        output: outPaths[i],
        jpegQuality: 80,
        wantsBuffer: false,
        timeoutInMilliseconds: timeoutMs,
        remotionSharedMemory: null,
      });
    }
  } finally {
    if (page) await page.close();
    await cleanupServer(false);
  }
}

const SAVED_PROJECT_CHOICES = loadSavedChoicesForStills(PROJECT_DIR);
const CHOICE_REV_TAG = `R${Number(SAVED_PROJECT_CHOICES?.revision || 0)}`;
const STAMP_HUD = CLI_FLAGS['stamp-hud'] === true;

const CLI_INPUT_PROPS = (() => {
  const saved = SAVED_PROJECT_CHOICES?.current && typeof SAVED_PROJECT_CHOICES.current === 'object' ? SAVED_PROJECT_CHOICES.current : {};
  let passed = {};
  if (typeof CLI_FLAGS.props === 'string') {
    const raw = CLI_FLAGS.props.trim();
    if (raw.startsWith('{')) passed = JSON.parse(raw);
    else {
      const abs = path.resolve(raw);
      if (fs.existsSync(abs)) passed = JSON.parse(fs.readFileSync(abs, 'utf8'));
    }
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

const TIMELINE_META = loadTimelineMetadataForStills(PROJECT_DIR, CLI_INPUT_PROPS || {});

const entryPoint = path.join(PROJECT_DIR, ENTRY_REL);
console.log(`Bundling ${COMP_ID} from ${entryPoint}...`);
let serveUrl = null;
let sharedBrowser = null;

try {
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
  const chromiumOptions = process.platform === 'win32' ? { gl: 'angle', headless: true } : { headless: true };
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

  const baseComp = await getComp(undefined);
  const onlyRange = parseOnlyRangeFrames(
    typeof CLI_FLAGS['only-range'] === 'string' ? CLI_FLAGS['only-range'] : null,
    baseComp.fps
  );
  const mediaAssetHash = computeDirHash(path.join(PROJECT_DIR, 'public'));
  const sourceCodeHash = crypto.createHash('sha256')
    .update(computeDirHash(path.join(PROJECT_DIR, 'src')))
    .update('\0').update(ENTRY_REL)
    .update('\0').update(computeFileSha256(entryPoint))
    .digest('hex').slice(0, 16);
  const cacheManifestPath = path.join(OUT_DIR, 'qa_stills_cache.json');
  let prevCache = {};
  if (fs.existsSync(cacheManifestPath)) {
    try {
      prevCache = JSON.parse(fs.readFileSync(cacheManifestPath, 'utf8'));
    } catch {
      prevCache = {};
    }
  }
  const nextCache = {
    version: '3.18.0',
    entries: { ...(prevCache.entries || {}) },
    strips: { ...(prevCache.strips || {}) },
    cutPairs: { ...(prevCache.cutPairs || {}) },
  };
  const reportTargets = [];
  const reportStrips = [];
  const reportCuts = [];
  const reportOrderChecks = [];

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

  const activeTargets = typeof CLI_FLAGS.frames === 'string' && CLI_FLAGS.frames.trim().length > 0
    ? parseQuickFramesFlag(CLI_FLAGS.frames, baseComp.fps, baseComp.durationInFrames)
    : TARGETS;
  const capturedTargetPaths = [];
  const capturedTargetLabels = [];

  for (const item of activeTargets) {
    const itemProps = item.inputProps ?? CLI_INPUT_PROPS;
    const composition = await getComp(itemProps);
    const adapted = adaptAndClampTargetFrame(item, composition.durationInFrames);
    if (adapted.clamped) {
      console.warn(`  [WARN] ${item.name} frame=${adapted.originalFrame} out of range (durationInFrames=${composition.durationInFrames}); clamped to ${adapted.frame}`);
    }
    const frame = adapted.frame;
    const itemMeta = item.inputProps
      ? loadTimelineMetadataForStills(PROJECT_DIR, { ...(CLI_INPUT_PROPS || {}), ...item.inputProps })
      : TIMELINE_META;
    const hudInfo = formatFrameHudBadge(frame, composition.fps, itemMeta.scenes, CHOICE_REV_TAG);
    const outPath = path.join(OUT_DIR, item.name);
    const existsOnDisk = fs.existsSync(outPath) && fs.statSync(outPath).size >= 1024;
    const diskDims = existsOnDisk ? peekPngDimensions(outPath) : null;
    const propsHash = computeObjectHash(composition.props ?? itemProps ?? {});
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
      }),
      outPath,
      cacheEntry,
    });
    if (cacheDecision.hit) {
      console.log(`  [CACHED reason=${cacheDecision.reason}] ${item.name} (comp=${COMP_ID}, ${composition.width}x${composition.height}, frame=${frame})`);
      const cachedImg = decodePngRgb(outPath);
      thumbCache.set(item.name, resizeRgbBilinear(cachedImg.rgb, cachedImg.w, cachedImg.h, 64, 36));
      capturedTargetPaths.push(outPath);
      capturedTargetLabels.push(item.label || hudInfo.timecode);
      reportTargets.push({ name: item.name, action: 'CACHED', reason: cacheDecision.reason, ...expectedEntry, sha256: cacheEntry.sha256 });
      continue;
    }

    const browserErrors = [];
    await renderStill({
      composition,
      serveUrl,
      frame,
      inputProps: itemProps,
      output: outPath,
      chromiumOptions,
      puppeteerInstance: sharedBrowser,
      onBrowserLog: makeBrowserLogCollector(item.name, browserErrors),
    });
    if (browserErrors.length > 0) {
      for (const msg of browserErrors) console.error(`  [BROWSER_ERR] ${msg}`);
      if (process.env.QA_ALLOW_BROWSER_ERRORS !== '1') {
        throw new Error(`Gate 2 阻断：${item.name} 渲染期间捕获 ${browserErrors.length} 条浏览器错误/WebGL异常！`);
      }
    }

    const stat = fs.statSync(outPath);
    if (stat.size < 1024) throw new Error(`Gate 2 阻断：${item.name} 文件异常过小 (${stat.size} bytes)`);

    const img = decodePngRgb(outPath);
    // 先检测纯净原帧亮度与死帧风险，再叠加 HUD 角标以免角标干扰死帧/高光判定
    const lumaAudit = inspectUnstampedLumaAndStampHud({
      img,
      item,
      hudBadge: hudInfo.badge,
      stampHud: STAMP_HUD,
      outPath,
    });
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
    nextCache.entries[item.name] = { ...expectedEntry, sha256, updatedAtIso: new Date().toISOString() };
    reportTargets.push({
      name: item.name,
      action: 'UPDATED',
      reason: cacheDecision.reason,
      ...expectedEntry,
      meanLuma: Number(lumaFull.mean.toFixed(2)),
      clipWhitePct: Number(lumaFull.clipWhitePct.toFixed(3)),
      blankDeadFrame: exposureRisk.isBlankDeadFrame,
      overexposed: exposureRisk.isOverexposed,
      sha256,
    });
    console.log(`[UPDATED reason=${cacheDecision.reason}] Rendered ${item.name} [${hudInfo.badge}] (${composition.width}x${composition.height}, frame=${frame}, mean=${lumaFull.mean.toFixed(1)}, clipWhite=${lumaFull.clipWhitePct.toFixed(2)}%)`);

    const stem = item.name.replace(/\.png$/i, '');
    if (item.safeZone || GLOBAL_SAFE_ZONE) {
      const szOut = path.join(OUT_DIR, `${stem}__safezone.png`);
      renderSafeZoneCopy(img, szOut);
      console.log(`  -> Safe-zone guide ${path.basename(szOut)}`);
    }

    if (Array.isArray(item.crops) && item.crops.length > 0) {
      for (const c of item.crops) {
        const cx = Math.max(0, Math.min(img.w - 2, Math.round(c.x)));
        const cy = Math.max(0, Math.min(img.h - 2, Math.round(c.y)));
        const cw = Math.max(2, Math.min(img.w - cx, Math.round(c.w)));
        const ch = Math.max(2, Math.min(img.h - cy, Math.round(c.h)));
        const cropOut = path.join(OUT_DIR, `${stem}__${c.suffix}.png`);
        if (FFMPEG) {
          execFileSync(
            FFMPEG,
            ['-y', '-v', 'error', '-i', outPath, '-vf', `crop=${cw}:${ch}:${cx}:${cy},scale=${cw * 2}:${ch * 2}:flags=lanczos`, cropOut],
            { stdio: 'inherit' }
          );
        } else {
          cropAndScale2xFallback(img, cx, cy, cw, ch, cropOut);
        }
        console.log(`  -> Cropped 2x close-up ${path.basename(cropOut)}`);
      }
    }
  }

  if (typeof CLI_FLAGS['grid-out'] === 'string' && CLI_FLAGS['grid-out'].trim().length > 0 && capturedTargetPaths.length > 0) {
    const rawGrid = CLI_FLAGS['grid-out'].trim();
    const gridOutPath = path.isAbsolute(rawGrid) ? rawGrid : path.join(OUT_DIR, rawGrid);
    composeContactGrid(capturedTargetPaths, gridOutPath, 640, capturedTargetLabels, 10, 0);
    console.log(`Generated quick contact grid ${path.basename(gridOutPath)} (${capturedTargetPaths.length} frames)`);
  }

  for (const strip of STRIPS) {
    const stripProps = strip.inputProps ?? CLI_INPUT_PROPS;
    const composition = await getComp(stripProps);
    const clampedFrames = strip.frames.map((f) => adaptAndClampTargetFrame({ frame: f }, composition.durationInFrames).frame);
    const stripMeta = strip.inputProps
      ? loadTimelineMetadataForStills(PROJECT_DIR, { ...(CLI_INPUT_PROPS || {}), ...strip.inputProps })
      : TIMELINE_META;
    const outPath = path.join(OUT_DIR, strip.name);
    const existsOnDisk = fs.existsSync(outPath) && fs.statSync(outPath).size >= 1024;
    const diskDims = existsOnDisk ? peekPngDimensions(outPath) : null;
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
      propsHash: computeObjectHash(composition.props ?? stripProps ?? {}),
      publicAssetHash: mediaAssetHash,
      mediaAssetHash,
      sourceCodeHash,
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
      reportStrips.push({
        name: strip.name,
        action: 'CACHED',
        reason: stripDecision.reason,
        ...expectedStripEntry,
        sha256: stripCacheEntry.sha256,
      });
      continue;
    }
    const tmpPaths = [];
    try {
      for (let i = 0; i < clampedFrames.length; i++) {
        const tp = path.join(OUT_DIR, `__tmp_${strip.name}_${i}.png`);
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
        if (stripErrors.length > 0 && process.env.QA_ALLOW_BROWSER_ERRORS !== '1') {
          throw new Error(`Gate 2 阻断：序列拼图 ${strip.name} 第 ${clampedFrames[i]} 帧捕获浏览器错误: ${stripErrors[0]}`);
        }
        tmpPaths.push(tp);
      }
      const labels = clampedFrames.map((cf, i) => `${i + 1} ${formatFrameHudBadge(cf, composition.fps, stripMeta.scenes, CHOICE_REV_TAG).timecode}`);
      composeHorizontalGrid(tmpPaths, outPath, tileWidth, labels, 6);
      const outDims = peekPngDimensions(outPath);
      const sha256 = computeFileSha256(outPath);
      nextCache.strips[strip.name] = {
        ...expectedStripEntry,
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
        sha256,
      });
      console.log(`[UPDATED reason=${stripDecision.reason}] Generated motion strip ${strip.name} (${clampedFrames.join(', ')})`);
    } finally {
      for (const tp of tmpPaths) {
        if (fs.existsSync(tp)) fs.unlinkSync(tp);
      }
    }
  }

  // 镜头交接连续性审片 (--cut-pairs / CUT_PAIRS)
  const resolvedCutSecs = [...CUT_PAIRS];
  if (CLI_FLAGS['cut-pairs'] === true || CLI_FLAGS['cut-pairs'] === 'auto' || CLI_FLAGS['transition-mids'] === true) {
    resolvedCutSecs.push(...loadCutTimestampsFromTimeline(PROJECT_DIR, CLI_INPUT_PROPS || {}));
  } else if (typeof CLI_FLAGS['cut-pairs'] === 'string') {
    for (const tok of CLI_FLAGS['cut-pairs'].split(',')) {
      const n = Number(tok.trim());
      if (Number.isFinite(n) && n > 0) resolvedCutSecs.push(n);
    }
  }
  const uniqueCuts = Array.from(new Set(resolvedCutSecs));
  const includeTransMids = CLI_FLAGS['transition-mids'] === true;
  const basePropsHash = computeObjectHash(baseComp.props ?? CLI_INPUT_PROPS ?? {});
  for (let cIdx = 0; cIdx < uniqueCuts.length; cIdx++) {
    const cutSec = uniqueCuts[cIdx];
    const pairFrames = framesAroundCut(cutSec, baseComp.fps, baseComp.durationInFrames - 1);
    if (!pairFrames) {
      console.warn(`  [WARN] Ignoring cut at ${cutSec}s without an outgoing and incoming sample`);
      continue;
    }
    const cardName = `cut_pair_${cIdx + 1}_${cutSec}s.png`;
    const outPath = path.join(OUT_DIR, cardName);
    const existsOnDisk = fs.existsSync(outPath) && fs.statSync(outPath).size >= 1024;
    const diskDims = existsOnDisk ? peekPngDimensions(outPath) : null;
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
      reportCuts.push({
        cardName,
        action: 'CACHED',
        reason: cutDecision.reason,
        cutSec,
        frames: pairFrames,
        scaleRatio: cutCacheEntry.scaleRatio ?? null,
        centerDelta: cutCacheEntry.centerDelta ?? null,
        advisories: Array.isArray(cutCacheEntry.advisories) ? cutCacheEntry.advisories : [],
        sha256: cutCacheEntry.sha256,
      });
      continue;
    }
    const tmpCutPaths = [];
    try {
      for (let i = 0; i < pairFrames.length; i++) {
        const tp = path.join(OUT_DIR, `__tmp_cut_${cIdx}_${i}.png`);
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
        if (cutErrs.length > 0 && process.env.QA_ALLOW_BROWSER_ERRORS !== '1') {
          throw new Error(`Gate 2 阻断：切点审片 #${cIdx + 1} 捕获浏览器错误: ${cutErrs[0]}`);
        }
        tmpCutPaths.push(tp);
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
      const scaleRatio = Number(metrics.scaleRatio.toFixed(3));
      const centerDelta = Number(metrics.centerDelta.toFixed(3));
      nextCache.cutPairs[cardName] = {
        ...expectedCutEntry,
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
    } finally {
      for (const tp of tmpCutPaths) {
        if (fs.existsSync(tp)) fs.unlinkSync(tp);
      }
    }
  }

  for (const grp of COMPARE_GROUPS) {
    const imgPaths = grp.items.map((n) => path.join(OUT_DIR, n));
    for (const p of imgPaths) {
      if (!fs.existsSync(p)) throw new Error(`Gate 2 阻断：COMPARE_GROUPS 缺少文件 ${p}`);
    }
    const labels = (grp.labels || grp.items.map((_, i) => String.fromCharCode(65 + i))).map((lb) => `${lb} ${CHOICE_REV_TAG}`);
    composeContactGrid(imgPaths, path.join(OUT_DIR, grp.name), grp.tileWidth || 560, labels, 10, grp.columns || 0);
    console.log(`Generated multi-variant comparison grid ${grp.name} (${imgPaths.length} variants)`);
  }

  for (const mc of MOTION_CHECKS) {
    const getThumb = (name) => {
      if (thumbCache.has(name)) return thumbCache.get(name);
      const img = decodePngRgb(path.join(OUT_DIR, name));
      const th = resizeRgbBilinear(img.rgb, img.w, img.h, 64, 36);
      thumbCache.set(name, th);
      return th;
    };
    const diff = meanRgbDiff(getThumb(mc.a), getThumb(mc.b));
    const minDiff = mc.minDiff ?? 1.0;
    if (diff >= 0 && diff < minDiff) {
      console.warn(`  [WARN] Motion check '${mc.label}' (${mc.a} -> ${mc.b}) pixel diff=${diff.toFixed(2)} < ${minDiff}，疑似静止或假运镜！`);
    } else if (diff >= 0) {
      console.log(`  [PASS] Motion check '${mc.label}': pixel diff=${diff.toFixed(2)}`);
    }
  }

  // 同帧顺序一致性检查（单页持久 Chromium 上下文顺序跳帧 vs 独立冷启动单帧，--check-order / ORDER_CHECKS）
  const resolvedOrderChecks = [...ORDER_CHECKS];
  if (typeof CLI_FLAGS['check-order'] === 'string' && CLI_FLAGS['check-order'].includes(',')) {
    const [wf, tf] = CLI_FLAGS['check-order'].split(',').map((x) => Number(x.trim()));
    if (Number.isFinite(wf) && Number.isFinite(tf)) {
      resolvedOrderChecks.push({ warmFrame: wf, targetFrame: tf, label: `CLI(${wf}->${tf})`, maxChannelDiff: 2 });
    }
  }
  for (let oi = 0; oi < resolvedOrderChecks.length; oi++) {
    const oc = resolvedOrderChecks[oi];
    const orderProps = oc.inputProps ?? CLI_INPUT_PROPS;
    const comp = await getComp(orderProps);
    const warmF = adaptAndClampTargetFrame({ frame: oc.warmFrame }, comp.durationInFrames).frame;
    const targF = adaptAndClampTargetFrame({ frame: oc.targetFrame }, comp.durationInFrames).frame;
    const seqWarm = path.join(OUT_DIR, `__tmp_order_warm_${oi}.png`);
    const seqOut = path.join(OUT_DIR, `__tmp_order_seq_${oi}.png`);
    const isoOut = path.join(OUT_DIR, `__tmp_order_iso_${oi}.png`);
    let isoBrowser = null;
    try {
      const seqErrors = [];
      await renderFramesInSinglePersistentPage({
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
        throw new Error(`Gate 2 阻断：Order check '${oc.label}' 同页序列渲染捕获浏览器错误: ${seqErrors[0]}`);
      }
      isoBrowser = await openBrowser('chrome', browserLaunchOpts);
      await renderStill({ composition: comp, serveUrl, frame: targF, inputProps: orderProps, output: isoOut, chromiumOptions, puppeteerInstance: isoBrowser });
      const seqImg = decodePngRgb(seqOut);
      const isoImg = decodePngRgb(isoOut);
      const maxD = maxRgbChannelDiff(seqImg.rgb, isoImg.rgb);
      const meanD = meanRgbDiff(seqImg.rgb, isoImg.rgb);
      const tol = oc.maxChannelDiff ?? 2;
      reportOrderChecks.push({
        label: oc.label,
        compId: COMP_ID,
        mode: 'single-persistent-page-vs-cold-boot',
        warmFrame: warmF,
        targetFrame: targF,
        maxChannelDiff: maxD,
        meanDiff: Number(meanD.toFixed(3)),
        tol,
        pass: maxD >= 0 && maxD <= tol,
      });
      if (maxD < 0 || maxD > tol) {
        throw new Error(`Gate 2 阻断：Order check '${oc.label}' 同页持久上下文 (${warmF}->${targF}) 与冷启动单帧 (${targF}) 不一致 (maxChannelDiff=${maxD} > ${tol}, meanDiff=${meanD.toFixed(2)})`);
      }
      console.log(`  [PASS] Order check '${oc.label}' (single-page ${warmF}->${targF} vs cold ${targF}): maxChannelDiff=${maxD} (<= ${tol})`);
    } finally {
      if (isoBrowser) await isoBrowser.close({ silent: true });
      for (const p of [seqWarm, seqOut, isoOut]) {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    }
  }

  fs.writeFileSync(cacheManifestPath, JSON.stringify(nextCache, null, 2) + '\n', 'utf8');
  const qaReportPath = path.join(OUT_DIR, 'qa_stills_report.json');
  fs.writeFileSync(
    qaReportPath,
    JSON.stringify(
      {
        version: '3.18.0',
        compId: COMP_ID,
        width: baseComp.width,
        height: baseComp.height,
        fps: baseComp.fps,
        durationInFrames: baseComp.durationInFrames,
        onlyRange: onlyRange ? `${onlyRange.startSec}-${onlyRange.endSec}` : null,
        stampHud: STAMP_HUD,
        choiceRevision: Number(SAVED_PROJECT_CHOICES?.revision || 0),
        mediaAssetHash,
        publicAssetHash: mediaAssetHash,
        sourceCodeHash,
        timeline: {
          sceneCount: TIMELINE_META.scenes.length,
          contentDurationSec: TIMELINE_META.contentDurationSec,
          showCredit: TIMELINE_META.showCredit,
          creditDurationSec: TIMELINE_META.creditDurationSec,
          cuts: TIMELINE_META.cuts,
          scenes: TIMELINE_META.scenes.map((s) => ({ id: s.id, startSec: s.startSec, endSec: s.endSec })),
        },
        targets: reportTargets,
        strips: reportStrips,
        cutPairs: reportCuts,
        orderChecks: reportOrderChecks,
        auditedAtIso: new Date().toISOString(),
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
  console.log(`QA_STILLS_AND_CROPS_OK=1 (report=${qaReportPath})`);
} finally {
  if (sharedBrowser) {
    await sharedBrowser.close({ silent: true });
  }
  if (serveUrl && !/^https?:\/\//i.test(serveUrl)) {
    const resolvedBundle = path.resolve(serveUrl);
    const tmpBase = path.resolve(os.tmpdir());
    if (resolvedBundle.startsWith(tmpBase) && fs.existsSync(resolvedBundle)) {
      fs.rmSync(resolvedBundle, { recursive: true, force: true });
    }
  }
}
