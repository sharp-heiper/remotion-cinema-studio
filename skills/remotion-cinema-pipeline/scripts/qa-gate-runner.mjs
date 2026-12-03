#!/usr/bin/env node
/**
 * 纯码影业 · 跨平台自动化质检门禁、统一渲染清单、并行预打包分段续渲、真局部重做热修补与多轨交付导出脚本（qa-gate-runner.mjs v3.18.0）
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
import { pathToFileURL } from 'node:url';

const BOOLEAN_FLAGS = new Set([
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
  'allow-flash-frames',
  'skip-flash-scan',
  'allow-dirty-scratch',
  'live',
  'require-media',
  'no-overlap-expand',
  'muted',
  'show-credit',
]);

function parseArgs(argv) {
  const cleanArgv = argv.filter((tok) => tok !== '--');
  const pos = [];
  const flags = {};
  for (let i = 0; i < cleanArgv.length; i++) {
    const tok = cleanArgv[i];
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq > 2) {
        const key = tok.slice(2, eq);
        const rawVal = tok.slice(eq + 1);
        if (BOOLEAN_FLAGS.has(key)) {
          const parsedBool = parseBoolFlag(rawVal);
          flags[key] = parsedBool !== undefined ? parsedBool : rawVal;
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
  return { pos, flags };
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

const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', 'build', '.remotion', 'scratch', '__pycache__']);

function walkFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walkFiles(path.join(dir, entry.name), exts, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!exts || exts.has(ext)) out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

function stripJsComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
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

function stripCommentsPreservingStrings(code) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < code.length) {
    const ch = code[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < code.length) {
        out += code[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      const slice = end >= 0 ? code.slice(i, end + 2) : code.slice(i);
      out += slice.replace(/[^\n]/g, ' ');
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
    out += ch;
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

  // Strip interface / type declarations
  while (true) {
    const m = code.match(/(?:^|\n)\s*(?:export\s+)?(interface|type)\s+\w+/);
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
      const parsed = JSON.parse(fs.readFileSync(normKey, 'utf8'));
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

function computeProjectAssetHash(projectDir) {
  const h = crypto.createHash('sha256');
  const files = [
    ...walkFiles(path.join(projectDir, 'src'), null),
    ...walkFiles(path.join(projectDir, 'public'), null),
    ...['remotion.config.ts', 'remotion.config.js', 'remotion.config.mjs', 'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']
      .map((name) => path.join(projectDir, name))
      .filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile()),
  ].sort();
  for (const fp of files) {
    const rel = path.relative(projectDir, fp).replace(/\\/g, '/');
    const st = fs.statSync(fp);
    h.update(`${rel}:${st.size}:`);
    h.update(sha256File(fp));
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
  if (!raw || typeof raw !== 'string') return {};
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed);
  }
  const abs = path.resolve(trimmed);
  if (fs.existsSync(abs)) {
    return JSON.parse(fs.readFileSync(abs, 'utf8'));
  }
  throw new Error(`--props '${raw}' is neither valid JSON nor an existing file path`);
}

function parseRootCompositionSpecs(projectDir, timeline, entryRel = null) {
  const defaultFps = timeline?.fps || 30;
  const specs = {
    MainComposition: { width: timeline?.width || 1920, height: timeline?.height || 1080, fps: defaultFps, durationInFrames: undefined, hasCalculateMetadata: false },
    'MainComposition-Landscape': { width: 1920, height: 1080, fps: defaultFps, durationInFrames: undefined, hasCalculateMetadata: false },
    'MainComposition-Vertical': { width: 1080, height: 1920, fps: defaultFps, durationInFrames: undefined, hasCalculateMetadata: false },
    'MainComposition-Square': { width: 1080, height: 1080, fps: defaultFps, durationInFrames: undefined, hasCalculateMetadata: false },
  };
  const candRelPaths = [
    'src/Root.tsx',
    'src/Root.ts',
    'src/index.tsx',
    'src/index.ts',
    ...(typeof entryRel === 'string' && entryRel.trim().length > 0 ? [entryRel.trim()] : []),
  ];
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
  for (const rel of candRelPaths) {
    const candPath = path.resolve(projectDir, rel);
    const normKey = normalizeFsPathCompare(candPath);
    if (seenFiles.has(normKey) || !fs.statSync(candPath, { throwIfNoEntry: false })?.isFile()) continue;
    seenFiles.add(normKey);
    const src = stripJsComments(fs.readFileSync(candPath, 'utf8'));
    const compRe = /<Composition\b([\s\S]*?)\/>/g;
    let m;
    while ((m = compRe.exec(src)) !== null) {
      const body = m[1];
      const idM = body.match(/\bid\s*=\s*["']([^"']+)["']/);
      if (!idM) continue;
      const wM = body.match(/\bwidth\s*=\s*(?:\{([^}]+)\}|["']([^"']+)["'])/);
      const hM = body.match(/\bheight\s*=\s*(?:\{([^}]+)\}|["']([^"']+)["'])/);
      const fpsM = body.match(/\bfps\s*=\s*(?:\{([^}]+)\}|["']([^"']+)["'])/);
      const durM = body.match(/\bdurationInFrames\s*=\s*(?:\{([^}]+)\}|["']([^"']+)["'])/);
      const hasCalculateMetadata = /\bcalculateMetadata\s*=/.test(body);
      const prev = specs[idM[1]] || {
        width: timeline?.width || 1920,
        height: timeline?.height || 1080,
        fps: defaultFps,
        durationInFrames: undefined,
        hasCalculateMetadata: false,
      };
      specs[idM[1]] = {
        width: evalNumExpr(wM?.[1] ?? wM?.[2], prev.width),
        height: evalNumExpr(hM?.[1] ?? hM?.[2], prev.height),
        fps: evalNumExpr(fpsM?.[1] ?? fpsM?.[2], prev.fps),
        durationInFrames: evalNumExpr(durM?.[1] ?? durM?.[2], prev.durationInFrames),
        hasCalculateMetadata,
      };
    }
  }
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
    const raw = eff?.durationScale;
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
    state = JSON.parse(file.bytes.toString('utf8'));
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
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (!Number.isFinite(m) || !Number.isFinite(s) || m < 0 || s < 0 || s >= 60) return null;
    return m * 60 + s;
  }
  if (parts.length === 3) {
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
  if (prop === 'variant') {
    const uv = String(rawVal ?? '').trim().toUpperCase();
    if (!VALID_CHOICE_VARIANTS_NODE.has(uv)) {
      errors.push(`Invalid variant '${String(rawVal)}' for '${sid}.variant'`);
      return;
    }
    target.variant = uv;
    return;
  }
  if (prop === 'fidelity') {
    const fid = typeof rawVal === 'string' ? unquoteChoiceValNode(rawVal) : String(rawVal ?? '').trim();
    if (!VALID_CHOICE_FIDELITY_NODE.has(fid)) {
      errors.push(`Invalid fidelity '${String(rawVal)}' for '${sid}.fidelity'`);
      return;
    }
    target.fidelity = fid;
    return;
  }
  if (prop === 'fontPreset') {
    const fp = String(rawVal ?? '').trim();
    if (!VALID_CHOICE_FONT_PRESETS_NODE.has(fp)) {
      errors.push(`Invalid fontPreset '${fp}' for '${sid}.fontPreset'`);
      return;
    }
    target.fontPreset = fp;
    return;
  }
  if (prop === 'accentColor' || prop === 'secondaryColor') {
    const col = typeof rawVal === 'string' ? unquoteChoiceValNode(rawVal) : String(rawVal ?? '').trim();
    if (!col) {
      errors.push(`Empty color for '${sid}.${prop}'`);
      return;
    }
    target[prop] = col;
    return;
  }
  const n = typeof rawVal === 'number' ? rawVal : Number(String(rawVal ?? '').trim());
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
      obj = JSON.parse(raw);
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
      const n = Number(val);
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
      out.sceneOverrides[sid] = out.sceneOverrides[sid] || {};
      validateSceneOverridePropNode(out.sceneOverrides[sid], sid, prop, rawVal, out.errors);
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

function resolveRenderManifest(projectDir, compId = 'MainComposition', flags = {}, choicesContext = {}) {
  const timeline = stripTsAndRunTimeline(projectDir);
  if (!timeline) return null;

  const { savedChoices = loadProjectChoices(projectDir), reviewedProps } = choicesContext;
  const savedProps = savedChoices?.current && typeof savedChoices.current === 'object' ? savedChoices.current : {};
  const passedProps = reviewedProps ? {} : parsePropsInput(flags);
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

  const rootSpecs = parseRootCompositionSpecs(projectDir, timeline, typeof flags.entry === 'string' ? flags.entry : null);
  const dimSpec = rootSpecs[compId] || rootSpecs.MainComposition || { width: timeline.width, height: timeline.height, fps: timeline.fps };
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

  const effCues = (timeline.cues || []).map((c) => {
    const startSec = remapSec(Number(c.startSec) || 0);
    const endSec = Math.max(startSec + 0.05, remapSec(Number(c.endSec) || startSec));
    return { ...c, startSec, endSec };
  });

  const lastFrame = Math.max(0, durationInFrames - 1);
  const propsHash = crypto.createHash('sha256').update(JSON.stringify(effectiveProps)).digest('hex').slice(0, 16);
  const assetHash = computeProjectAssetHash(projectDir);

  return {
    version: '3.16.1',
    projectDir,
    projectName: path.basename(projectDir),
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
    scenes: effScenes,
    cues: effCues,
  };
}

function sanitizeRenderManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') return manifest;
  const { projectDir: pDir, timelineFps: _tfps, ...rest } = manifest;
  return {
    ...rest,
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
  if (/^(?:file|https?):/i.test(raw)) return raw;
  if (path.isAbsolute(raw)) return pathToFileURL(raw).href;
  return encodeURI(raw.replace(/\\/g, '/'));
}

function checkRemotionCliMinVersionForFpsOverride(projectDir, cmdLabel) {
  const localRemotionCli = resolveRemotionCli(projectDir);
  const cliPackage = localRemotionCli ? path.join(path.dirname(localRemotionCli), 'package.json') : null;
  if (cliPackage && fs.existsSync(cliPackage)) {
    const { version } = JSON.parse(fs.readFileSync(cliPackage, 'utf8'));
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

function parseSrtFileStrict(raw, relPath, subErrors) {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const cues = [];
  const blocks = normalized.split(/\n[ \t]*\n+/);
  for (let b = 0; b < blocks.length; b++) {
    const blk = blocks[b].trim();
    if (!blk) continue;
    const lines = blk.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    if (/^(?:WEBVTT(?:\s|$)|NOTE(?:\s|$)|STYLE(?:\s|$)|REGION(?:\s|$))/i.test(lines[0])) continue;

    const arrowIndices = [];
    for (let li = 0; li < lines.length; li++) {
      if (lines[li].includes('-->')) arrowIndices.push(li);
    }
    if (arrowIndices.length === 0) continue;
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
      const text = lines.slice(idx + 1, nextArrow).join('\n').replace(/<[^>]+>/g, '');
      cues.push({ startSec: s, endSec: e, text });
    }
  }
  return cues;
}

function runGate1(projectDir, flags) {
  const srcRel = typeof flags.src === 'string' ? flags.src : 'src';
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
    const stripped = stripJsComments(fs.readFileSync(fp, 'utf8'));
    const lines = stripped.split(/\r?\n/);
    lines.forEach((line, idx) => {
      const noStrings = line.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
      if (randomCallRe.test(noStrings)) {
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

  const scanTargets = [
    ...codeFiles,
    ...walkFiles(path.join(projectDir, 'docs'), new Set(['.md', '.txt', '.json'])),
  ];
  const readmePath = path.join(projectDir, 'README.md');
  if (fs.existsSync(readmePath)) scanTargets.push(readmePath);

  const leakPattern = /(?:[A-Za-z]:\\Users\\(?!<)[^\s\\/"'<>]+|\/Users\/(?!<)[^\s/"'<>]+\/|\/home\/(?!<)[^\s/"'<>]+\/)/;
  const leakHits = [];
  for (const fp of scanTargets) {
    const lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (leakPattern.test(line)) {
        leakHits.push(`${path.relative(projectDir, fp)}:${idx + 1}`);
      }
    });
  }
  if (leakHits.length === 0) {
    console.log(`  [PASS] Privacy Paths: 0 local home-directory leaks across ${scanTargets.length} files`);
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
    const smoothConstRe = /\bsmoothstep\s*\(\s*([-+]?(?:\d+(?:\.\d+)?|\.\d+))\s*,\s*([-+]?(?:\d+(?:\.\d+)?|\.\d+))\s*,/g;

    for (const fp of glslFiles) {
      const raw = fs.readFileSync(fp, 'utf8');
      const stripped = stripJsComments(raw);
      const hasZeroGuard = /#define\s+ZERO\b|min\s*\(\s*int\s*\(/.test(raw);
      const hasHeavy3DNoise = /\bfbm3\s*\(/.test(raw);
      const loopMatches = [...raw.matchAll(/for\s*\(\s*int\s+\w+\s*=\s*([^;]+);\s*\w+\s*<\s*(\d+)\s*;/g)];
      for (const m of loopMatches) {
        const initExpr = m[1].trim();
        const bound = Number(m[2]);
        if (bound >= 20 && !hasZeroGuard && !/ZERO/.test(initExpr)) {
          const item = `${path.relative(projectDir, fp)} (bound=${bound})`;
          if (hasHeavy3DNoise || strictAngle) unguardedHighRisk.push(item);
          else unguardedWarn.push(item);
        }
      }
      let sm;
      while ((sm = smoothConstRe.exec(stripped)) !== null) {
        const edge0 = Number(sm[1]);
        const edge1 = Number(sm[2]);
        if (Number.isFinite(edge0) && Number.isFinite(edge1) && edge0 >= edge1) {
          reversedSmoothsteps.push(`${path.relative(projectDir, fp)} (${sm[1]} >= ${sm[2]})`);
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
  const checkFontFileExists = (relPath, srcFile) => {
    const cleanRel = relPath.replace(/^\/+/, '');
    const fullFontPath = path.join(projectDir, 'public', cleanRel);
    if (!fs.existsSync(fullFontPath) || fs.statSync(fullFontPath).size <= 0) {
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
      for (const m of line.matchAll(/staticFile\s*\(\s*['"`](fonts\/[^'"`$]+)['"`]\s*\)/g)) {
        checkFontFileExists(m[1], fp);
      }
      for (const m of line.matchAll(/publicPath\s*:\s*['"`](fonts\/[^'"`$]+)['"`]/g)) {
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
      gateManifest = resolveRenderManifest(projectDir, 'MainComposition', {});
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
      const jsonDoc = JSON.parse(fs.readFileSync(df, 'utf8'));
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
  for (const fp of codeFiles) {
    const stripped = stripJsComments(fs.readFileSync(fp, 'utf8'));
    const relToSrc = path.relative(srcDir, fp).replace(/\\/g, '/');
    if (relToSrc.startsWith('data/') || relToSrc === 'MainComposition.tsx' || relToSrc === 'Root.tsx') {
      collectStringsAndJsxCjk(stripped, relToSrc.endsWith('.tsx'));
    } else {
      const textArrRe = /\b(?:SCENES|SUBTITLE_CUES|CREDIT_LINES|CUES)\b(?::[^=\n]{0,80})?\s*=\s*\[([\s\S]*?)\](?:\s+as\s+const)?\s*;/g;
      let tm;
      while ((tm = textArrRe.exec(stripped)) !== null) {
        collectStringsAndJsxCjk(tm[1], false);
      }
    }
    if (!/\bstartSec\b/.test(stripped) || !/\bendSec\b/.test(stripped)) continue;
    const arrRe = /\b(?:SUBTITLE_CUES|CUES|cues)\b(?::[^=\n]{0,80})?\s*=\s*\[([\s\S]*?)\](?:\s+as\s+const)?\s*;/g;
    let am;
    while ((am = arrRe.exec(stripped)) !== null) {
      const cues = [];
      const objRe = /\{[^{}]*\}/g;
      let om;
      while ((om = objRe.exec(am[1])) !== null) {
        const block = om[0];
        const sm = block.match(/\bstartSec\s*:\s*(-?\d+(?:\.\d+)?)/);
        const em = block.match(/\bendSec\s*:\s*(-?\d+(?:\.\d+)?)/);
        if (!sm || !em) continue;
        const tm = block.match(/\btext\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/);
        const stm = block.match(/\bsecondaryText\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/);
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
        const pubM = blk.match(/\b(?:publicPath|src)\s*:\s*(['"])(fonts\/[^'"]+)\1/);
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
      'epic-serif': ['SourceHanHeavy', 'NotoSerifSC', 'ZCOOLXiaoWei', 'NotoSansSC'],
      'brush-monument': ['MaShanZheng', 'ZhiMangXing', 'ZCOOLXiaoWei', 'NotoSerifSC', 'NotoSansSC'],
      'calligraphy-kaiti': ['LXGWWenKai', 'ZCOOLXiaoWei', 'MaShanZheng', 'STKaitiLocal', 'NotoSerifSC', 'NotoSansSC'],
      'flowing-xingkai': ['ZhiMangXing', 'LongCang', 'MaShanZheng', 'LXGWWenKai', 'STXingkaiLocal', 'ZCOOLXiaoWei', 'NotoSerifSC', 'NotoSansSC'],
      'wild-cursive': ['LiuJianMaoCao', 'LongCang', 'ZhiMangXing', 'MaShanZheng', 'ZCOOLXiaoWei', 'NotoSerifSC', 'NotoSansSC'],
      'editorial-light-serif': ['ZCOOLXiaoWei', 'NotoSerifSC', 'NotoSansSC'],
      'creative-poster': ['ZCOOLQingKeHuangYou', 'NotoSansSC'],
      'modern-geometric-sans': ['NotoSansSC', 'ZCOOLQingKeHuangYou', 'Inter'],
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
    for (const preset of activePresets) {
      for (const fam of presetFamiliesMap[preset] || []) {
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
      for (const sm of stripped.matchAll(/staticFile\s*\(\s*['"`](fonts\/[^'"`$]+)['"`]\s*\)/g)) {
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

function evaluateBitrateCheck(rawBitrate, minBitrateMbps) {
  if (minBitrateMbps === undefined || minBitrateMbps === null || minBitrateMbps === false) {
    const val = rawBitrate !== undefined && rawBitrate !== null && String(rawBitrate).toUpperCase() !== 'N/A'
      ? Number(rawBitrate) / 1_000_000
      : NaN;
    return { ok: true, mbps: val };
  }
  const minReq = Number(minBitrateMbps);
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

function evaluateAudioMetricsDecision(lnMetrics, vdMetrics, flags = {}) {
  let maxTruePeakDbtp = -1.0;
  if (flags['max-true-peak-dbtp'] !== undefined) {
    const parsedTp = Number(flags['max-true-peak-dbtp']);
    if (flags['max-true-peak-dbtp'] === true || !Number.isFinite(parsedTp)) {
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
  const meanStr = Number.isFinite(lnMetrics.meanDb) ? lnMetrics.meanDb.toFixed(2) : '-inf';
  const tpStr = Number.isFinite(lnMetrics.peakDb) ? lnMetrics.peakDb.toFixed(2) : '-inf';
  const failures = [];
  if (!flags['allow-hot-audio'] && Number.isFinite(lnMetrics.peakDb) && lnMetrics.peakDb > maxTruePeakDbtp) {
    failures.push(`Audio True-Peak clipping risk (loudnorm input_tp=${tpStr} dBTP > ${maxTruePeakDbtp} dBTP; pass --allow-hot-audio or --max-true-peak-dbtp to override)`);
  }
  if (!flags['allow-silent'] && (!Number.isFinite(lnMetrics.meanDb) || lnMetrics.meanDb < silentThresh)) {
    failures.push(`Audio stream appears silent (loudnorm input_i=${meanStr} LUFS < ${silentThresh}; pass --allow-silent to override)`);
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

function detectFrameLumaAnomalies(yavgs, fps = 30) {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  if (!Array.isArray(yavgs) || yavgs.length < 9) {
    return {
      scannedFrames: Array.isArray(yavgs) ? yavgs.length : 0,
      whiteFlashes: [],
      blackDrops: [],
      pass: true,
    };
  }
  const whiteFlashes = [];
  const blackDrops = [];
  for (let i = 4; i <= yavgs.length - 5; i++) {
    const prevMed = medianOf3(yavgs[i - 4], yavgs[i - 3], yavgs[i - 2]);
    const nextMed = medianOf3(yavgs[i + 2], yavgs[i + 3], yavgs[i + 4]);
    const bothRef = (prevMed + nextMed) * 0.5;
    const y = yavgs[i];
    if (y >= 220 && bothRef <= 165) {
      whiteFlashes.push({
        frame: i,
        sec: Number((i / safeFps).toFixed(3)),
        yavg: Number(y.toFixed(2)),
        refYavg: Number(bothRef.toFixed(2)),
      });
    } else if (Math.abs(prevMed - nextMed) < 12 && bothRef >= 24 && y <= 12.5 && (bothRef - y) >= 16) {
      // 仅拦截孤立骤降（邻帧差 >= 14），放行平滑黑场过渡
      if ((yavgs[i - 1] - y >= 14) || (yavgs[i + 1] - y >= 14)) {
        blackDrops.push({
          frame: i,
          sec: Number((i / safeFps).toFixed(3)),
          yavg: Number(y.toFixed(2)),
          refYavg: Number(bothRef.toFixed(2)),
        });
      }
    }
  }
  return {
    scannedFrames: yavgs.length,
    whiteFlashes,
    blackDrops,
    pass: whiteFlashes.length === 0 && blackDrops.length === 0,
  };
}

function runGate4FrameGlitchAudit(absVideo, ffmpeg, fps) {
  const scan = spawnSync(
    ffmpeg,
    ['-hide_banner', '-v', 'error', '-i', absVideo, '-vf', 'scale=160:90,signalstats,metadata=print:file=-', '-an', '-f', 'null', '-'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  const raw = `${scan.stdout || ''}\n${scan.stderr || ''}`;
  const yavgs = [];
  const re = /lavfi\.signalstats\.YAVG=([0-9]+(?:\.[0-9]+)?)/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    yavgs.push(Number(m[1]));
  }
  if (scan.error || scan.status !== 0 || yavgs.length === 0) {
    const errMsg = scan.error ? scan.error.message : `exit=${scan.status}, frames=${yavgs.length}`;
    return {
      scannedFrames: yavgs.length,
      whiteFlashes: [],
      blackDrops: [],
      pass: false,
      unverified: true,
      reason: `Frame signalstats scan failed (${errMsg})`,
    };
  }
  return { ...detectFrameLumaAnomalies(yavgs, fps), unverified: false, reason: null };
}

function analyzeGate4Probe(absVideo, sizeMiB, probe, projectDir, flags) {
  const streams = probe.streams || [];
  const vStream = streams.find((stream) => stream.codec_type === 'video');
  const { audio: aStream, audioStreamIndex: streamIndex, audioMap } = selectDefaultAudioStream(streams);
  const videoSha256 = fs.existsSync(absVideo) && fs.statSync(absVideo).isFile() ? sha256File(absVideo) : null;

  let ok = true;
  console.log(`[Gate 4] Delivery Audit: ${path.basename(absVideo)} (${sizeMiB} MiB, sha256=${(videoSha256 || '').slice(0, 12)})`);

  if (!vStream) {
    console.error('  [FAIL] Missing video stream!');
    console.log('GATE4_DELIVERY_PASS=0');
    return 1;
  }

  const fps = parseFraction(vStream.r_frame_rate || vStream.avg_frame_rate);
  const dur = Number(probe.format?.duration ?? vStream.duration ?? NaN);
  const frames = vStream.nb_frames !== undefined && vStream.nb_frames !== null ? Number(vStream.nb_frames) : Math.round(dur * fps);
  const rawBitrate = vStream.bit_rate ?? probe.format?.bit_rate;
  const brCheck = evaluateBitrateCheck(rawBitrate, flags['min-bitrate-mbps']);
  const brText = Number.isFinite(brCheck.mbps) ? `${brCheck.mbps.toFixed(2)} Mbps` : 'N/A';

  console.log(
    `  Video: ${vStream.codec_name} | ${vStream.width}x${vStream.height} | ${Number.isFinite(fps) ? fps.toFixed(2) : 'NaN'} fps | ${Number.isFinite(frames) ? frames : 'NaN'} frames (${Number.isFinite(dur) ? dur.toFixed(2) : 'NaN'}s) | ${brText} | ${vStream.pix_fmt || 'unknown'}`
  );

  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(dur) || dur <= 0 || !Number.isFinite(frames) || frames <= 0) {
    ok = false;
    console.error(`  [FAIL] Invalid/non-finite video stream metadata (fps=${fps}, dur=${dur}, frames=${frames})`);
  } else {
    console.log(`  [PASS] Video Metadata: ${vStream.width}x${vStream.height} @ ${fps.toFixed(2)} fps, ${frames} frames`);
  }

  if (flags['expected-width'] && vStream.width !== Number(flags['expected-width'])) {
    ok = false;
    console.error(`  [FAIL] Width ${vStream.width} != expected ${flags['expected-width']}`);
  }
  if (flags['expected-height'] && vStream.height !== Number(flags['expected-height'])) {
    ok = false;
    console.error(`  [FAIL] Height ${vStream.height} != expected ${flags['expected-height']}`);
  }
  if (flags['expected-fps'] && (!Number.isFinite(fps) || Math.abs(fps - Number(flags['expected-fps'])) > 0.05)) {
    ok = false;
    console.error(`  [FAIL] FPS ${Number.isFinite(fps) ? fps.toFixed(2) : 'NaN'} != expected ${flags['expected-fps']}`);
  }
  if (flags['expected-frames'] && frames !== Number(flags['expected-frames'])) {
    ok = false;
    console.error(`  [FAIL] Frames ${frames} != expected ${flags['expected-frames']}`);
  }
  if (flags['min-bitrate-mbps']) {
    if (!brCheck.ok) {
      ok = false;
      console.error(`  [FAIL] Video bitrate check failed: ${brCheck.reason}`);
    } else {
      console.log(`  [PASS] Video Bitrate: ${brCheck.mbps.toFixed(2)} Mbps >= ${flags['min-bitrate-mbps']} Mbps`);
    }
  }

  const ffmpeg = flags['ffmpeg-bin'] === 'none'
    ? null
    : typeof flags['ffmpeg-bin'] === 'string'
      ? flags['ffmpeg-bin']
      : findBin(projectDir, 'ffmpeg');

  let audioAuditSummary = { present: Boolean(aStream), analyzer: null, truePeakDbtp: null, loudnessI_Lufs: null, samplePeakDb: null, durationSec: null };

  if (aStream) {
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
      const vd = spawnSync(
        ffmpeg,
        [...audioInputArgs, '-af', 'volumedetect', '-f', 'null', '-'],
        { encoding: 'utf8' }
      );
      vdMetrics = parseAudioAnalysisOutput('volumedetect', vd.status, `${vd.stderr || ''}\n${vd.stdout || ''}`);

      const decision = evaluateAudioMetricsDecision(lnMetrics, vdMetrics, flags);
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
        const meanStr = Number.isFinite(m.meanDb) ? m.meanDb.toFixed(2) : '-inf';
        const peakStr = Number.isFinite(m.peakDb) ? m.peakDb.toFixed(2) : '-inf';
        console.log(`  [PASS] Audio Levels (${decision.analyzer}): level=${meanStr} | truePeak=${peakStr} (${m.unit})`);
      }
    }

    const streamAudioDur = Number(aStream.duration);
    const vdAudioDur = vdMetrics && Number.isFinite(vdMetrics.nSamples) && vdMetrics.nSamples > 0 && Number.isFinite(sampleRate) && sampleRate > 0 && channels > 0
      ? vdMetrics.nSamples / (sampleRate * channels)
      : NaN;
    const audioDurCandidates = [streamAudioDur, vdAudioDur].filter((d) => Number.isFinite(d) && d > 0);
    const audioDur = audioDurCandidates.length > 0 ? Math.min(...audioDurCandidates) : null;
    audioAuditSummary.durationSec = audioDur !== null ? Number(audioDur.toFixed(4)) : null;
    if (audioDur !== null && Number.isFinite(dur) && Number.isFinite(fps) && fps > 0 && !flags['allow-short-audio']) {
      const shortTol = Math.max(0.08, 2 / fps);
      if (dur - audioDur > shortTol) {
        ok = false;
        console.error(
          `  [FAIL] Audio stream truncated/shorter than video (audio=${audioDur.toFixed(3)}s < video=${dur.toFixed(3)}s, diff=${(dur - audioDur).toFixed(3)}s > ${shortTol.toFixed(3)}s; pass --allow-short-audio to override)`
        );
      } else {
        console.log(`  [PASS] Audio Duration Sync: ${audioDur.toFixed(2)}s vs video ${dur.toFixed(2)}s`);
      }
    }
  } else if (!flags['allow-silent']) {
    ok = false;
    console.error('  [FAIL] Missing audio stream (pass --allow-silent if video is intentionally silent)');
  } else {
    console.log('  [PASS] Audio: none (--allow-silent enabled)');
  }

  let frameGlitchAudit = { skipped: true, scannedFrames: 0, whiteFlashes: 0, blackDrops: 0, samples: [] };
  if (!flags['skip-flash-scan'] && ffmpeg) {
    const glitchRes = runGate4FrameGlitchAudit(absVideo, ffmpeg, Number.isFinite(fps) && fps > 0 ? fps : 30);
    const sampleList = [
      ...glitchRes.whiteFlashes.slice(0, 3).map((x) => ({ type: 'white-flash', ...x })),
      ...glitchRes.blackDrops.slice(0, 2).map((x) => ({ type: 'webgl-drop', ...x })),
    ];
    frameGlitchAudit = {
      skipped: false,
      scannedFrames: glitchRes.scannedFrames,
      whiteFlashes: glitchRes.whiteFlashes.length,
      blackDrops: glitchRes.blackDrops.length,
      samples: sampleList,
    };
    if (glitchRes.unverified) {
      if (!flags['allow-flash-frames']) {
        ok = false;
        console.error(`  [UNVERIFIED] Frame Glitch Audit: ${glitchRes.reason}`);
      } else {
        console.warn(`  [WARN] Frame Glitch Audit (${glitchRes.reason}, bypassed via --allow-flash-frames)`);
      }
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
  }

  const scratchExists = fs.existsSync(path.join(projectDir, 'scratch'));
  console.log(`  Scratch Dir Clean: ${!scratchExists} (SCRATCH_EXISTS=${scratchExists})`);
  if (scratchExists && !flags['allow-dirty-scratch']) {
    ok = false;
    console.error(`  [FAIL] Dirty scratch/ directory detected (${toSafeReportPath(path.join(projectDir, 'scratch'), projectDir)}); clean up or pass --allow-dirty-scratch`);
  }
  if (typeof flags.report === 'string' && flags.report.trim().length > 0) {
    const repPath = path.resolve(flags.report);
    const safeVideoPath = toSafeReportPath(absVideo, projectDir);
    fs.mkdirSync(path.dirname(repPath), { recursive: true });
    fs.writeFileSync(
      repPath,
      JSON.stringify(
        {
          version: '3.25.1',
          pass: ok,
          videoPath: safeVideoPath,
          videoSha256,
          sizeMiB: Number(sizeMiB),
          video: { codec: vStream.codec_name, width: vStream.width, height: vStream.height, fps, frames, durationSec: dur, bitrateMbps: Number.isFinite(brCheck.mbps) ? Number(brCheck.mbps.toFixed(3)) : null, pixFmt: vStream.pix_fmt || null },
          audio: audioAuditSummary,
          frameGlitchAudit,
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
  console.log(`GATE4_DELIVERY_PASS=${ok ? 1 : 0}`);
  return ok ? 0 : 1;
}

function runGate4(videoPath, projectDir, flags) {
  if (!videoPath) {
    console.error('Usage: node qa-gate-runner.mjs gate4 <video.mp4> [--project <dir>] [--expected-frames N] ...');
    return 1;
  }
  const absVideo = path.resolve(videoPath);
  if (!fs.existsSync(absVideo)) {
    console.error(`[FAIL] Video file not found: ${absVideo}`);
    console.log('GATE4_DELIVERY_PASS=0');
    return 1;
  }

  const ffprobe = findBin(projectDir, 'ffprobe');
  if (!ffprobe) {
    console.error('[UNVERIFIED] ffprobe not found in node_modules/@remotion/compositor-* or system PATH.');
    console.log('GATE4_DELIVERY_PASS=0');
    return 1;
  }

  const stat = fs.statSync(absVideo);
  const sizeMiB = (stat.size / (1024 * 1024)).toFixed(2);
  let probe;
  try {
    const rawJson = execFileSync(
      ffprobe,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', absVideo],
      { encoding: 'utf8' }
    );
    probe = JSON.parse(rawJson);
  } catch (err) {
    console.error(`[FAIL] ffprobe failed on ${absVideo}: ${err.message || err}`);
    console.log('GATE4_DELIVERY_PASS=0');
    return 1;
  }
  const effectiveFlags = { ...flags };
  if (flags['from-manifest']) {
    const mfComp = typeof flags['from-manifest'] === 'string' && flags['from-manifest'].trim().length > 0
      ? flags['from-manifest'].trim()
      : 'MainComposition';
    const mf = resolveRenderManifest(projectDir, mfComp, flags);
    if (!mf) {
      console.error(`[FAIL] --from-manifest could not resolve render manifest (comp=${mfComp}) in ${projectDir}`);
      console.log('GATE4_DELIVERY_PASS=0');
      return 1;
    }
    if (effectiveFlags['expected-width'] === undefined) effectiveFlags['expected-width'] = String(mf.width);
    if (effectiveFlags['expected-height'] === undefined) effectiveFlags['expected-height'] = String(mf.height);
    if (effectiveFlags['expected-fps'] === undefined) effectiveFlags['expected-fps'] = String(mf.fps);
    if (effectiveFlags['expected-frames'] === undefined) effectiveFlags['expected-frames'] = String(mf.durationInFrames);
  }
  return analyzeGate4Probe(absVideo, sizeMiB, probe, projectDir, effectiveFlags);
}

function runManifest(compId, projectDir, flags) {
  const manifest = resolveRenderManifest(projectDir, compId || 'MainComposition', flags);
  if (!manifest) {
    console.error(`[FAIL] Cannot generate render manifest: missing src/data/timeline.ts in ${projectDir}`);
    return 1;
  }
  const outPath = typeof flags.out === 'string'
    ? path.resolve(flags.out)
    : path.join(projectDir, 'out', 'render_manifest.json');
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

function prepareSpawnArgsWithTempPropsFile(args) {
  let tmpPropsFile = null;
  const spawnArgs = args.map((arg) => {
    if (typeof arg === 'string' && arg.startsWith('--props=')) {
      const rawPayload = arg.slice('--props='.length);
      if (rawPayload.startsWith('{') || rawPayload.startsWith('[')) {
        tmpPropsFile = path.join(
          os.tmpdir(),
          `remotion_props_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.json`
        );
        fs.writeFileSync(tmpPropsFile, rawPayload, 'utf8');
        return `--props=${tmpPropsFile}`;
      }
    }
    return arg;
  });
  return {
    spawnArgs,
    cleanup() {
      if (tmpPropsFile) {
        try {
          fs.rmSync(tmpPropsFile, { force: true });
        } catch {
          // ignore cleanup errors
        }
      }
    },
  };
}

function runPreview(compId, rangeArg, projectDir, flags, reviewedManifest = null) {
  if (!compId || String(compId).startsWith('--')) {
    console.error('Usage: node qa-gate-runner.mjs preview <CompId> [<startSec-endSec>] [--scene <sceneId> | --cut <sec>] [--project <dir>]');
    return 1;
  }

  const manifest = reviewedManifest ?? resolveRenderManifest(projectDir, compId, flags);
  const fps = manifest ? manifest.fps : (flags.fps !== undefined ? Number(flags.fps) : 30);
  if (flags.fps === true || !Number.isFinite(fps) || fps <= 0) {
    console.error(`[FAIL] Invalid fps '${flags.fps}'`);
    return 1;
  }

  let startSec = NaN;
  let endSec = NaN;
  const pad = flags.pad !== undefined ? Number(flags.pad) : 0.9;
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
  } else if (flags.cut !== undefined && flags.cut !== true) {
    const cutSec = Number(flags.cut);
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

  const scale = flags.scale !== undefined ? Number(flags.scale) : 0.5;
  const nth = flags['every-nth-frame'] !== undefined ? Number(flags['every-nth-frame']) : 2;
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
  const entry = typeof flags.entry === 'string' ? flags.entry : 'src/index.ts';
  const displayStart = Number(startSec.toFixed(4));
  const displayEnd = Number(endSec.toFixed(4));
  const rangeTag = `${displayStart}s_${displayEnd}s`;
  const tag = typeof flags.scene === 'string' ? `${flags.scene}_${rangeTag}` : rangeTag;
  const previewHash = crypto.createHash('sha256').update(JSON.stringify({
    entry,
    compId,
    startFrame,
    endFrame,
    fps,
    scale,
    everyNthFrame: nthInt,
    propsHash: manifest?.propsHash,
    assetHash: manifest?.assetHash,
  })).digest('hex').slice(0, 12);
  const outPath = typeof flags.out === 'string'
    ? path.resolve(flags.out)
    : path.join(projectDir, 'out', '.previews', `preview_${compId}_${tag}_${previewHash}.mp4`);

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
  const autoPreviewConc = flags.concurrency === undefined || flags.concurrency === true || String(flags.concurrency).toLowerCase() === 'auto';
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
      const { version } = JSON.parse(fs.readFileSync(cliPackage, 'utf8'));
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
  if (process.platform === 'win32') args.push('--gl=angle');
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
  const { spawnArgs, cleanup } = prepareSpawnArgsWithTempPropsFile(args);
  try {
    if (localRemotionCli) {
      execFileSync(process.execPath, [localRemotionCli, ...spawnArgs], { cwd: projectDir, stdio: 'inherit' });
    } else {
      const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      execFileSync(npxBin, ['remotion', ...spawnArgs], { cwd: projectDir, stdio: 'inherit', shell: process.platform === 'win32' });
    }
  } finally {
    cleanup();
  }
  console.log('PREVIEW_RENDER_OK=1');
  return 0;
}

function formatSrtTrackNode(cues, track = 'bilingual') {
  const sorted = [...cues].sort((a, b) => a.startSec - b.startSec);
  const blocks = [];
  for (const c of sorted) {
    const bodyLines = [];
    const mainText = String(c.text || '').trim();
    const secText = String(c.secondaryText || '').trim();
    const speaker = String(c.speaker || '').trim();
    const soundCue = String(c.soundCue || '').trim();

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
  const compId = typeof flags.comp === 'string' ? flags.comp : 'MainComposition';
  const manifest = resolveRenderManifest(projectDir, compId, flags);
  if (!manifest) {
    console.error(`[FAIL] Cannot export deliverables: missing src/data/timeline.ts in ${projectDir}`);
    return 1;
  }
  const rawOutDir = typeof flags['out-dir'] === 'string'
    ? flags['out-dir']
    : typeof flags.out === 'string'
      ? flags.out
      : null;
  const outDir = rawOutDir ? path.resolve(rawOutDir) : path.join(projectDir, 'out', 'deliverables');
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
  fs.writeFileSync(manifestPath, JSON.stringify(sanitizeRenderManifest(manifest), null, 2) + '\n', 'utf8');

  const fps = manifest.fps;
  const totalFrames = manifest.durationInFrames;
  const hasCredit = Boolean(manifest.showCredit && manifest.effectiveCreditDurationSec > 0);
  let cursorFrame = manifest.scenes.length > 0 ? Math.max(0, firstFrameAtOrAfter(manifest.scenes[0].startSec, fps)) : 0;
  const sceneRows = manifest.scenes.map((s, idx) => {
    const startFrame = cursorFrame;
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
    const sf = manifest.scenes.length > 0 ? cursorFrame : Math.max(0, firstFrameAtOrAfter(cStart, fps));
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
    version: '3.16.0',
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

function buildSegmentPlan(manifest, flags, renderCacheKey) {
  const parsedOnly = parseOnlyScenesFlag(flags);
  if (!parsedOnly.ok) {
    throw new Error(parsedOnly.error);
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
  if (typeof flags['invalidate-transitions'] === 'string') {
    for (const rawT of flags['invalidate-transitions'].split(',')) {
      const cutSec = Number(rawT.trim());
      if (!Number.isFinite(cutSec)) continue;
      for (const s of segList) {
        if (Math.abs(s.startSec - cutSec) <= 1.0 || Math.abs(s.endSec - cutSec) <= 1.0) {
          forceSet.add(s.id);
        }
      }
    }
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
  return /got no response|ECONNRESET|ECONNREFUSED|Target closed|Session closed|out of memory|Out of Memory|Protocol error|Navigation timeout|socket hang up|WebGL2?|context lost|GL_|ANGLE|GPU process|Frame Glitch Audit|commitPassiveMountOnFiber|timed out after|cancelRender/i.test(msg);
}

function assertSegmentPreCacheClean(seg, stagedSegment, ffmpeg, fps, flags = {}) {
  if (!ffmpeg || flags['skip-flash-scan'] || flags['allow-flash-frames']) {
    return null;
  }
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const segGlitch = runGate4FrameGlitchAudit(stagedSegment, ffmpeg, safeFps);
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
  let cand = Math.max(1024, Math.min(65000, Math.round(startPort)));
  let guard = 0;
  while (ports.length < count && guard < 200 && cand <= 65400) {
    guard++;
    if (!exclude.has(cand) && await checkPortFree(cand)) {
      ports.push(cand);
      exclude.add(cand);
    }
    cand++;
  }
  while (ports.length < count) {
    ports.push(startPort + ports.length);
  }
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
  let workers = 1;
  let ramNote = null;
  const autoWorkers = rawWorkers === undefined || rawWorkers === true || String(rawWorkers).toLowerCase() === 'auto';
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
    const parsed = Number(rawWorkers);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 6) {
      throw new Error(`Invalid --workers '${rawWorkers}' (expected 'auto' or integer 1..6)`);
    }
    workers = Math.min(parsed, pendingCount);
  }

  const autoConc = flags.concurrency === undefined || flags.concurrency === true || String(flags.concurrency).toLowerCase() === 'auto';
  let concurrency = workers > 1
    ? Math.max(2, Math.min(4, Math.floor(maxSafePages / workers)))
    : Math.max(2, Math.min(8, maxSafePages));
  if (freeGB < 4.8 && autoConc && workers === 1) {
    concurrency = Math.min(concurrency, 2);
  }
  if (!autoConc) {
    const parsedC = Number(flags.concurrency);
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
  if (flags['base-port'] !== undefined && flags['base-port'] !== true) {
    const parsedP = Number(flags['base-port']);
    if (!Number.isInteger(parsedP) || parsedP < 1024 || parsedP > 65000) {
      throw new Error(`Invalid --base-port '${flags['base-port']}' (expected integer 1024..65000)`);
    }
    basePort = parsedP;
  }

  let staggerMs = 2500;
  if (flags['stagger-ms'] !== undefined && flags['stagger-ms'] !== true) {
    const parsedS = Number(flags['stagger-ms']);
    if (!Number.isFinite(parsedS) || parsedS < 0 || parsedS > 30000) {
      throw new Error(`Invalid --stagger-ms '${flags['stagger-ms']}' (expected 0..30000)`);
    }
    staggerMs = Math.round(parsedS);
  }

  let timeoutMs = 180000;
  if (flags.timeout !== undefined && flags.timeout !== true) {
    const parsedT = Number(flags.timeout);
    if (!Number.isFinite(parsedT) || parsedT < 10000) {
      throw new Error(`Invalid --timeout '${flags.timeout}' (expected >= 10000 ms)`);
    }
    timeoutMs = Math.round(parsedT);
  }

  let retries = 1;
  if (flags.retries !== undefined && flags.retries !== true) {
    const parsedR = Number(flags.retries);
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
  const args = [
    'render',
    opts.serveSource,
    opts.compId,
    seg.segFile,
    `--frames=${seg.startFrame}-${seg.endFrame}`,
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
  if (opts.mutedSegments) {
    args.push('--muted');
  } else {
    args.push('--audio-codec=aac', `--audio-bitrate=${opts.audioBitrate}`);
  }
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

function spawnRemotionAsync(localRemotionCli, args, projectDir, envOverrides = {}, onProgress = null) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...envOverrides };
    let child;
    if (localRemotionCli) {
      child = spawn(process.execPath, [localRemotionCli, ...args], {
        cwd: projectDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } else {
      const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      child = spawn(npxBin, ['remotion', ...args], {
        cwd: projectDir,
        env,
        shell: process.platform === 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }
    const logCollector = createRemotionLogCollector(onProgress);
    child.stdout.on('data', logCollector.feed);
    child.stderr.on('data', logCollector.feed);
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(logCollector.formatExitError(code)));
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
    '-show_entries', 'stream=index,codec_type,codec_name,profile,pix_fmt,width,height,r_frame_rate,time_base,nb_frames,nb_read_frames,duration:stream_disposition=default:stream_tags=encoder',
    '-of', 'json',
  ];
  if (countFrames) args.push('-count_frames');
  const streams = JSON.parse(execFileSync(ffprobe, [...args, file], { encoding: 'utf8' })).streams || [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const { audio, audioMap } = selectDefaultAudioStream(streams);
  const rawFrames = Number(video?.[countFrames ? 'nb_read_frames' : 'nb_frames']);
  const fallbackFrames = Number(video?.nb_frames);
  const frames = Number.isFinite(rawFrames) && rawFrames > 0 ? rawFrames : fallbackFrames;
  const videoMeta = video ? {
    codecName: video.codec_name || null,
    profile: video.profile || null,
    pixFmt: video.pix_fmt || null,
    width: Number(video.width) || 0,
    height: Number(video.height) || 0,
    fps: parseFrameRateRational(video.r_frame_rate),
    duration: Number(video.duration),
    timeBase: video.time_base || null,
    encoder: video.tags?.encoder || null,
  } : null;
  return { frames, audio, audioMap, video: videoMeta };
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
  if (prevW && prevW !== manifest.width) return false;
  if (prevH && prevH !== manifest.height) return false;
  if (prevFps && Math.abs(prevFps - manifest.fps) > 1e-4) return false;
  // 若目标成片需保留分片内嵌音轨（未传 --audio/--muted），则不能复用无音轨分片
  if (!mutedSegments && previous.mutedSegments === true) return false;
  return true;
}

function evaluateSegmentReuseDecision({
  seg,
  segFile,
  previous,
  prevManifest,
  manifest,
  mutedSegments,
  surgicalMode,
  hasPatchFrom,
}) {
  if (seg.forceRebuild) return 'RENDER';
  const hasFile = Boolean(fs.statSync(segFile, { throwIfNoEntry: false })?.isFile());
  const hasValidSha = Boolean(hasFile && previous?.sha256 && sha256File(segFile) === previous.sha256);
  // 来自 --patch-from 外部成片的切片仅允许在局部手术模式下复用，全量模式下必须从当前工程重新渲染
  if (previous?.source === 'patched-from-mp4') {
    if (!surgicalMode) return 'RENDER';
    if (hasValidSha && isStructurallyCompatibleSegment(seg, previous, prevManifest, manifest, mutedSegments)) {
      return 'REUSED_PATCH';
    }
    return hasPatchFrom ? 'EXTRACT_PATCH' : 'RENDER';
  }
  if (hasValidSha && previous?.signature === seg.signature) {
    return 'REUSED';
  }
  if (surgicalMode && hasValidSha && isStructurallyCompatibleSegment(seg, previous, prevManifest, manifest, mutedSegments)) {
    return 'REUSED_PATCH';
  }
  if (surgicalMode && hasPatchFrom) {
    return 'EXTRACT_PATCH';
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
  const hasTargetFps = Number.isFinite(targetFps) && targetFps > 0;
  if (hasTargetFps && (!Number.isFinite(first.fps) || Math.abs(first.fps - targetFps) > 0.05)) return false;
  for (let i = 1; i < segmentProbes.length; i++) {
    const cur = segmentProbes[i]?.video;
    if (!cur) return false;
    if (
      cur.codecName !== first.codecName ||
      cur.profile !== first.profile ||
      cur.pixFmt !== first.pixFmt ||
      cur.width !== first.width ||
      cur.height !== first.height ||
      cur.timeBase !== first.timeBase
    ) {
      return false;
    }
    if (hasTargetFps && (!Number.isFinite(cur.fps) || Math.abs(cur.fps - targetFps) > 0.05)) {
      return false;
    }
    if (Number.isFinite(first.fps) && Number.isFinite(cur.fps) && Math.abs(cur.fps - first.fps) > 0.05) {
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
  const maxRequiredFrame = extractSegs.reduce((acc, s) => Math.max(acc, s.endFrame + 1), 0);
  if (srcProbe.video.width !== manifest.width || srcProbe.video.height !== manifest.height) {
    throw new Error(
      `--patch-from resolution mismatch: source is ${srcProbe.video.width}x${srcProbe.video.height}, project requires ${manifest.width}x${manifest.height}`
    );
  }
  if (!Number.isFinite(srcProbe.video.fps) || Math.abs(srcProbe.video.fps - manifest.fps) > 0.05) {
    throw new Error(
      `--patch-from fps mismatch: source is ${srcProbe.video.fps}, project requires ${manifest.fps}`
    );
  }
  if (!Number.isFinite(srcProbe.frames) || srcProbe.frames < maxRequiredFrame) {
    throw new Error(
      `--patch-from frame count too short: source has ${srcProbe.frames} frames, need at least ${maxRequiredFrame}`
    );
  }

  const samplesAt = (frame) => Math.round(frame * 48000 / manifest.fps);
  const { frameNum, frameDen } = resolveRationalFrameRateNode(manifest.fps);
  const keepAudio = !mutedSegments && Boolean(srcProbe.audio);
  const patchAudioMap = srcProbe.audioMap || '0:a:0';
  const stagePairs = extractSegs.map((seg) => ({
    seg,
    stagedFile: path.join(path.dirname(seg.segFile), `.patch_${process.pid}_${seg.fileName}`),
  }));

  try {
    const ffArgs = ['-y', '-v', 'error', '-i', patchFromPath];
    for (const { seg, stagedFile } of stagePairs) {
      ffArgs.push(
        '-map', '0:v:0',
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

function fitSegmentAudio(samples) {
  return `aresample=48000,apad=whole_len=${samples},atrim=end_sample=${samples},asetpts=N/SR/TB`;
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
}) {
  const outputDir = path.dirname(finalOut);
  fs.mkdirSync(outputDir, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(outputDir, '.cinema-segments-'));
  try {
    const stagedOutput = path.join(stageDir, path.basename(finalOut));
    const videoList = path.join(stageDir, 'video.ffconcat');
    writeSegmentConcatList(videoList, plan.map((seg) => ({ file: seg.segFile, duration: seg.frameCount / manifest.fps })));

    // Assemble the timeline from video lengths, independently of any AAC stream or encoder padding.
    const args = ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', videoList];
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
        execFileSync(ffmpeg, [
          '-y', '-v', 'error', ...input, '-map', segAudioMap, '-af', fitSegmentAudio(samples),
          '-c:a', 'pcm_s24le', '-ar', '48000', '-ac', '2', file,
        ], { stdio: 'inherit' });
        return { file };
      });
      const audioList = path.join(stageDir, 'audio.ffconcat');
      writeSegmentConcatList(audioList, audioParts);
      args.push('-f', 'concat', '-safe', '0', '-i', audioList);
    } else if (audioMuxPath) {
      args.push('-i', audioMuxPath);
    }
    const streamCopyVideo = canStreamCopySegments(segmentProbes, segmentSources, manifest.fps);
    if (streamCopyVideo) {
      args.push('-map', '0:v:0', '-c:v', 'copy');
    } else {
      console.log('【编码归一化】检测到分片来自混合编码来源或参数差异，自动安全重编码视频轨防 SPS/PPS 花屏...');
      const { frameNum, frameDen } = resolveRationalFrameRateNode(manifest.fps);
      args.push(
        '-map', '0:v:0',
        '-vf', `settb=expr=${frameNum}/${frameDen},setpts=N,fps=${frameDen}/${frameNum}`,
        '-fps_mode', 'passthrough',
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-b:v', bitrate || '12M',
        '-pix_fmt', 'yuv420p'
      );
    }
    const withAudio = Boolean(audioMuxPath) || withSegmentAudio;
    const audioSamples = samplesAt(manifest.durationInFrames);
    if (withAudio) {
      args.push('-map', '1:a:0', '-af', fitSegmentAudio(audioSamples), '-c:a', 'aac',
        '-b:a', audioBitrate, '-ar', '48000', '-ac', '2');
    }
    execFileSync(ffmpeg, [...args, '-movflags', '+faststart', stagedOutput], { stdio: 'inherit' });

    const output = probeSegmentMedia(ffprobe, stagedOutput, true);
    if (output.frames !== manifest.durationInFrames) {
      throw new Error(`Expected ${manifest.durationInFrames} decoded video frames in the stitched file, found ${output.frames}`);
    }
    if (!Number.isFinite(output.video?.fps) || Math.abs(output.video.fps - manifest.fps) > 0.05) {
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
  const resSeg = path.resolve(segDir);
  const resProj = path.resolve(projectDir);
  const normSeg = normalizeFsPathCompare(resSeg);
  const relProjFromSeg = path.relative(resSeg, resProj);
  if (relProjFromSeg === '' || (!relProjFromSeg.startsWith('..') && !path.isAbsolute(relProjFromSeg))) {
    throw new Error(`--clean-cache refused: --seg-dir cannot be the project directory or an ancestor (${toSafeReportPath(resSeg, resProj)})`);
  }
  const protectedDirs = [
    path.join(resProj, 'src'),
    path.join(resProj, 'public'),
    path.join(resProj, 'out'),
    path.dirname(path.resolve(finalOut)),
  ];
  for (const dirPath of protectedDirs) {
    if (normSeg === normalizeFsPathCompare(dirPath)) {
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

function cleanManagedSegmentCache(segDir) {
  if (!fs.existsSync(segDir)) return;
  const st = fs.statSync(segDir);
  if (!st.isDirectory()) return;
  for (const ent of fs.readdirSync(segDir)) {
    const isManaged =
      ent === 'segments_state.json' ||
      /^segments_state\.json\..+\.tmp$/.test(ent) ||
      (ent.startsWith('seg_') && ent.endsWith('.mp4')) ||
      ent === '_bundle' ||
      ent.startsWith('_tmp_w') ||
      ent.startsWith('.patch_');
    if (isManaged) {
      fs.rmSync(path.join(segDir, ent), { recursive: true, force: true });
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
          if (outMatch) {
            const val = Number(outMatch[1] ?? outMatch[2]);
            if (Number.isFinite(val) && val > maxOutDur) maxOutDur = val;
          } else {
            maxOutDur = Math.max(maxOutDur, 0.90);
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

function runRenderSegments(compId, projectDir, flags) {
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
  const manifest = resolveRenderManifest(projectDir, compId, flags);
  if (!manifest) {
    console.error(`[FAIL] Cannot plan segments: missing src/data/timeline.ts in ${projectDir}`);
    return 1;
  }
  const hasFpsOverride = flags.fps !== undefined || Math.abs(manifest.fps - manifest.timelineFps) > 1e-6;
  if (hasFpsOverride && !checkRemotionCliMinVersionForFpsOverride(projectDir, 'render-segments')) {
    return 1;
  }
  const segDir = resolveDefaultSegDir(projectDir, compId, flags);
  const finalOut = typeof flags.out === 'string'
    ? path.resolve(flags.out)
    : path.join(projectDir, 'out', `${compId}_stitched.mp4`);
  const cleanCache = Boolean(flags['clean-cache']);
  const statePath = path.join(segDir, 'segments_state.json');

  const patchFromPath = typeof flags['patch-from'] === 'string' && flags['patch-from'].trim().length > 0
    ? path.resolve(flags['patch-from'].trim())
    : null;
  if (patchFromPath && !fs.statSync(patchFromPath, { throwIfNoEntry: false })?.isFile()) {
    console.error(`[FAIL] Specified --patch-from video not found: ${patchFromPath}`);
    return 1;
  }
  const requestedOnlyScenes = parsedOnlyScenes.scenes;
  const hasSurgicalFilter = requestedOnlyScenes.length > 0 || (typeof flags['invalidate-transitions'] === 'string' && flags['invalidate-transitions'].trim().length > 0);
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
  const mutedSegments = Boolean(audioMuxPath) || (parseBoolFlag(flags.muted) ?? Boolean(flags.muted));
  const preBundle = !Boolean(flags['no-prebundle']);
  const entry = typeof flags.entry === 'string' ? flags.entry : 'src/index.ts';
  const entryFile = path.resolve(projectDir, entry);
  const entryHash = fs.statSync(entryFile, { throwIfNoEntry: false })?.isFile() ? sha256File(entryFile) : null;
  const bitrate = typeof flags['video-bitrate'] === 'string' ? flags['video-bitrate'] : '12M';
  const audioBitrate = typeof flags['audio-bitrate'] === 'string' ? flags['audio-bitrate'] : '256k';
  const glBackend = typeof flags.gl === 'string' ? flags.gl : (process.platform === 'win32' ? 'angle' : null);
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
  if (mutedSegments) renderCacheKey.audioBitrate = null;
  const bundleDir = path.join(segDir, '_bundle');

  const rawPlan = buildSegmentPlan(manifest, flags, renderCacheKey);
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

  let prevState = {};
  if (!cleanCache && fs.existsSync(statePath)) {
    try {
      prevState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch {
      prevState = {};
    }
  }

  const plan = rawPlan.map((seg) => {
    const segFile = path.join(segDir, seg.fileName);
    const previous = prevState?.segments?.[seg.id];
    const action = evaluateSegmentReuseDecision({
      seg,
      segFile,
      previous,
      prevManifest: prevState?.manifest,
      manifest,
      mutedSegments,
      surgicalMode,
      hasPatchFrom: Boolean(patchFromPath),
    });
    return { ...seg, segFile, action };
  });

  const pending = plan.filter((p) => p.action === 'RENDER');
  const extractPatchSegs = plan.filter((p) => p.action === 'EXTRACT_PATCH');
  const reusedCount = plan.length - pending.length;
  const uncachedUntouchedCount = surgicalMode
    ? plan.filter((p) => !p.forceRebuild && p.action === 'RENDER').length
    : 0;
  let par;
  try {
    par = resolveParallelSegmentOptions(flags, pending.length);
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
    console.log(
      `【局部重做提示】检测到 ${uncachedUntouchedCount} 段未改动分片尚无本地缓存（${toSafeReportPath(segDir, projectDir)}），本次将补齐渲染并持久化缓存；若已有成片，可追加 --patch-from <已有成片.mp4> 直接切片复用。`
    );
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
          port: par.basePort,
        })
      : [];
    console.log(`SEGMENTS_DRY_RUN_WORKERS=${par.workers}`);
    console.log(`SEGMENTS_DRY_RUN_CONCURRENCY=${par.concurrency}`);
    console.log(`SEGMENTS_DRY_RUN_PREBUNDLE=${preBundle ? 1 : 0}`);
    console.log(`SEGMENTS_DRY_RUN_SURGICAL=${surgicalMode ? 1 : 0}`);
    console.log(`SEGMENTS_DRY_RUN_SEG_DIR=${toSafeReportPath(segDir, projectDir)}`);
    console.log(`SEGMENTS_DRY_RUN_SAMPLE_ARGS=${sampleArgs.join(' ')}`);
    console.log(
      `SEGMENTS_DRY_RUN_OK=1 (count=${plan.length}, durationInFrames=${manifest.durationInFrames}, renderCount=${pending.length}, reusedCount=${reusedCount}, patchExtractCount=${extractPatchSegs.length}, workers=${par.workers})`
    );
    return 0;
  }

  return (async () => {
    const t0 = Date.now();
    fs.mkdirSync(segDir, { recursive: true });
    const localRemotionCli = resolveRemotionCli(projectDir);
    const ffmpeg = findBin(projectDir, 'ffmpeg');
    const ffprobe = findBin(projectDir, 'ffprobe');
    if (!ffmpeg || !ffprobe) {
      console.error('[FAIL] ffmpeg and ffprobe are required to concatenate and verify rendered segments');
      return 1;
    }

    // 实时落盘分段缓存状态，任意单段完成即持久化断点（支持随时断点续渲与局部重做零返工！）
    const completedMap = { ...(prevState?.segments || {}) };
    const renderedProbes = new Map();
    const saveStateCheckpoint = () => {
      const stateRecord = {
        version: '3.18.0',
        manifest: {
          compId: manifest.compId,
          width: manifest.width,
          height: manifest.height,
          fps: manifest.fps,
          durationInFrames: manifest.durationInFrames,
          propsHash: manifest.propsHash,
          assetHash: manifest.assetHash,
        },
        segments: completedMap,
        updatedAtIso: new Date().toISOString(),
      };
      const stagePath = `${statePath}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(stagePath, JSON.stringify(stateRecord, null, 2) + '\n', 'utf8');
        fs.renameSync(stagePath, statePath);
      } finally {
        fs.rmSync(stagePath, { force: true });
      }
    };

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
      const patchFromSha256 = sha256File(patchFromPath);
      for (const seg of extractPatchSegs) {
        const info = extractedMap.get(seg.id);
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
          patchFromSha256,
          sha256: info.sha256,
          source: 'patched-from-mp4',
        };
        renderedProbes.set(seg.id, info.probe);
      }
      saveStateCheckpoint();
      console.log(`【切片完成】耗时 ${fmtEta((Date.now() - pT0) / 1000)}，已缓存 ${extractPatchSegs.length} 段未改动画面。`);
    }

    // 1. 一次性预打包（静默过滤百分比刷屏，只报开始与耗时）
    let serveSource = entry;
    if (pending.length > 0 && preBundle) {
      const bT0 = Date.now();
      console.log('【准备环境】正在一次性打包工程资源（仅需打包一次，所有分段共用）...');
      const bundleArgs = ['bundle', entry, `--out-dir=${bundleDir}`];
      await spawnRemotionAsync(localRemotionCli, bundleArgs, projectDir);
      console.log(`【准备完成】耗时 ${fmtEta((Date.now() - bT0) / 1000)}，开始并行渲染各段...`);
      serveSource = bundleDir;
    }

    // 2. 多进程错峰并行渲染池（每 worker 独立 --port 与独立 TEMP/TMP，每 15 秒实时中文播报总进度与剩余时间）
    if (pending.length > 0) {
      const totalRenderFrames = pending.reduce((acc, s) => acc + s.frameCount, 0);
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
      const workerPorts = await allocateFreePorts(par.basePort, par.workers, claimedPorts);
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
            const args = buildSegmentRenderArgs({ ...seg, segFile: stagedSegment }, {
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
                  const clamped = Math.min(seg.frameCount, Math.max(prev, rendered));
                  activeFrames.set(seg.id, clamped);
                }
              );
              const rendered = probeSegmentMedia(ffprobe, stagedSegment);
              if (rendered.frames !== seg.frameCount) {
                throw new Error(`Segment ${seg.id} expected ${seg.frameCount} frames, found ${rendered.frames}`);
              }
              assertSegmentPreCacheClean(seg, stagedSegment, ffmpeg, manifest.fps, flags);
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
                source: 'rendered',
              };
              saveStateCheckpoint();
              renderedProbes.set(seg.id, rendered);
              const dtSec = (Date.now() - segT0) / 1000;
              activeFrames.delete(seg.id);
              doneRenderFrames += seg.frameCount;
              doneSegCount += 1;
              const { pct, remSec } = getLiveProgress();
              const isAllDone = doneSegCount >= plan.length;
              console.log(
                `【已完成】第 ${planPos}/${plan.length} 段：${segLabel(seg)}（用时 ${fmtEta(dtSec)}）｜ 总进度 ${pct.toFixed(1)}%（${doneSegCount}/${plan.length} 段）${formatEtaSuffix(remSec, isAllDone)}`
              );
              lastProgressLogMs = Date.now();
              break;
            } catch (err) {
              activeFrames.delete(seg.id);
              fs.rmSync(stagedSegment, { force: true });
              if (attempt <= maxRetries && !workerError) {
                if (isOomOrConnResetError(err)) {
                  const prevConc = workerConcurrency;
                  if (workerConcurrency > 1) {
                    workerConcurrency = workerConcurrency > 3 ? Math.max(2, workerConcurrency - 2) : workerConcurrency - 1;
                  }
                  const [freshPort] = await allocateFreePorts(workerPort + par.workers + attempt * 4, 1, claimedPorts);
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

      const workerTasks = [];
      for (let w = 0; w < par.workers; w++) {
        workerTasks.push(runWorker(w).catch((err) => { workerError ??= err; }));
      }
      try {
        await Promise.all(workerTasks);
        if (workerError) throw workerError;
      } finally {
        clearInterval(progressTimer);
      }
    }

    console.log('【合成成片】全部分段就绪，正在拼接画面并合成音轨...');
    const segmentProbes = plan.map((seg) => {
      const probe = renderedProbes.get(seg.id) ?? probeSegmentMedia(ffprobe, seg.segFile);
      if (probe.frames !== seg.frameCount) {
        throw new Error(`Segment ${seg.id} expected ${seg.frameCount} frames, found ${probe.frames}`);
      }
      return probe;
    });
    const segmentSources = plan.map((seg) => completedMap[seg.id]?.source || 'rendered');
    assembleSegmentOutput({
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
    });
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

function runRenderMaster(compId, projectDir, flags) {
  if (flags.crf !== undefined) {
    console.error('[FAIL] Forbidden --crf flag: disables GPU hardware acceleration in Remotion H.264 render.');
    return 1;
  }
  const parsedOnlyScenes = parseOnlyScenesFlag(flags);
  if (!parsedOnlyScenes.ok) {
    console.error(`[FAIL] ${parsedOnlyScenes.error}`);
    return 1;
  }
  if (parsedOnlyScenes.scenes.length > 0) {
    console.error('[FAIL] --only-scenes is only supported by render-segments, not single-pass render.');
    return 1;
  }
  const resolvedComp = compId && !String(compId).startsWith('--')
    ? compId
    : (typeof flags.comp === 'string' ? flags.comp : 'MainComposition');
  const manifest = resolveRenderManifest(projectDir, resolvedComp, flags);
  if (!manifest && fs.existsSync(path.join(projectDir, 'src', 'data', 'timeline.ts'))) {
    console.error(`[FAIL] Unable to resolve manifest for '${resolvedComp}' in ${projectDir}`);
    return 1;
  }
  const rawFlagFps = flags.fps !== undefined ? Number(flags.fps) : NaN;
  if (flags.fps !== undefined && (!Number.isFinite(rawFlagFps) || rawFlagFps <= 0)) {
    console.error(`[FAIL] Invalid --fps '${flags.fps}': expected a positive finite number`);
    return 1;
  }
  const hasFpsOverride = flags.fps !== undefined || Boolean(manifest && Math.abs(manifest.fps - manifest.timelineFps) > 1e-6);
  if (hasFpsOverride && !checkRemotionCliMinVersionForFpsOverride(projectDir, 'render')) {
    return 1;
  }
  const entry = typeof flags.entry === 'string' ? flags.entry : 'src/index.ts';
  const outPath = typeof flags.out === 'string'
    ? path.resolve(flags.out)
    : path.join(projectDir, 'out', 'output.mp4');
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
  const glBackend = typeof flags.gl === 'string' ? flags.gl : (process.platform === 'win32' ? 'angle' : null);

  const args = [
    'render',
    entry,
    resolvedComp,
    outPath,
    '--codec=h264',
    `--video-bitrate=${bitrate}`,
    '--pixel-format=yuv420p',
    '--audio-codec=aac',
    `--audio-bitrate=${audioBitrate}`,
    '--hardware-acceleration=if-possible',
    `--concurrency=${concurrency}`,
    `--timeout=${masterPar.timeoutMs}`,
  ];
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

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  if (manifest) {
    fs.writeFileSync(path.join(path.dirname(outPath), 'render_manifest.json'), JSON.stringify(sanitizeRenderManifest(manifest), null, 2) + '\n', 'utf8');
  }
  const localRemotionCli = resolveRemotionCli(projectDir);
  const { spawnArgs, cleanup } = prepareSpawnArgsWithTempPropsFile(args);
  try {
    if (localRemotionCli) {
      execFileSync(process.execPath, [localRemotionCli, ...spawnArgs], { cwd: projectDir, stdio: 'inherit' });
    } else {
      const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      execFileSync(npxBin, ['remotion', ...spawnArgs], { cwd: projectDir, stdio: 'inherit', shell: process.platform === 'win32' });
    }
  } finally {
    cleanup();
  }
  if (manifest) {
    const ffprobe = findBin(projectDir, 'ffprobe');
    if (ffprobe && fs.existsSync(outPath)) {
      const outProbe = probeSegmentMedia(ffprobe, outPath, true);
      if (outProbe.frames !== manifest.durationInFrames) {
        console.error(`[FAIL] Master output frame count mismatch: expected ${manifest.durationInFrames}, found ${outProbe.frames}`);
        return 1;
      }
      if (!Number.isFinite(outProbe.video?.fps) || Math.abs(outProbe.video.fps - manifest.fps) > 0.05) {
        console.error(`[FAIL] Master output fps mismatch: expected ${manifest.fps}, found ${outProbe.video?.fps ?? 'unknown'}`);
        return 1;
      }
      const expectedVideoSec = manifest.durationInFrames / manifest.fps;
      const videoDurTol = Math.max(0.05, 1.5 / manifest.fps);
      if (!Number.isFinite(outProbe.video?.duration) || Math.abs(outProbe.video.duration - expectedVideoSec) > videoDurTol) {
        console.error(`[FAIL] Master output duration mismatch: expected ${expectedVideoSec.toFixed(3)}s, found ${outProbe.video?.duration ?? 'missing'}s`);
        return 1;
      }
    }
  }
  console.log('MASTER_RENDER_OK=1');
  return 0;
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
    version: '3.16.1',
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
    state.version = '3.16.1';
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
      let matchedEntry = null;
      for (let i = hist.length - 1; i >= 0; i--) {
        if (sceneChoiceSliceKey(hist[i]?.current, targetScene) !== curKey) {
          matchedEntry = hist[i];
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
    } else {
      const curStr = JSON.stringify(state.current || {});
      let matchedEntry = null;
      for (let i = hist.length - 1; i >= 0; i--) {
        if (JSON.stringify(hist[i]?.current || {}) !== curStr) {
          matchedEntry = hist[i];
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
    }
    state.version = '3.16.1';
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

function computePreviewMediaHash(entryName, compId, startFrame, endFrame, fps, scale, nthInt, manifest) {
  return crypto.createHash('sha256').update(JSON.stringify({
    entry: entryName,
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
  const entryName = typeof flags.entry === 'string' ? flags.entry : 'src/index.ts';
  const expectedHash = computePreviewMediaHash(entryName, compId, startFrame, endFrame, fps, scale, nthInt, manifest);
  const prefix = `preview_${compId}_`;
  const suffix = `_${expectedHash}.mp4`;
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
  const hit = dirEntries.find(({ name }) => name.startsWith(prefix) && name.endsWith(suffix));
  if (hit) {
    const abs = path.join(hit.dir, hit.name);
    if (fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) return abs;
  }
  if (!flags['preview-file'] && flags.fps === undefined) {
    const displayStart = Number(startSec.toFixed(4));
    const displayEnd = Number(endSec.toFixed(4));
    const escComp = compId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escRange = `${displayStart}s_${displayEnd}s`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rangeRe = new RegExp(`^preview_${escComp}_(?:.+_)?${escRange}_[0-9a-f]{8,16}\\.mp4$`);
    const candidates = dirEntries
      .filter(({ name }) => rangeRe.test(name))
      .map(({ dir, name }) => {
        const abs = path.join(dir, name);
        const st = fs.statSync(abs, { throwIfNoEntry: false });
        return st?.isFile() ? { abs, mtimeMs: st.mtimeMs } : null;
      })
      .filter(Boolean)
      .sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.abs.localeCompare(b.abs));
    if (candidates.length > 0) return candidates[0].abs;
  }
  return null;
}

function replayFeedback(projectDir, flags, savedChoices) {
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
  for (const key of ['out', 'dry-run', 'scale', 'every-nth-frame', 'fps', 'entry', 'concurrency', 'port', 'timeout']) {
    if (flags[key] !== undefined) previewFlags[key] = flags[key];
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
    const candidateAbs = path.resolve(projectDir, entry.previewFile);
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
  }
  if (validArchivedAbs) {
    const safeArchived = toSafeReportPath(validArchivedAbs, projectDir);
    console.log(`FEEDBACK_REPLAY_ARCHIVED_MEDIA=${safeArchived}`);
    const hasCustomRenderParams = flags.fps !== undefined || flags.scale !== undefined || flags['every-nth-frame'] !== undefined;
    if (!flags['dry-run'] && !hasCustomRenderParams) {
      let targetOut = validArchivedAbs;
      if (typeof flags.out === 'string' && flags.out.trim().length > 0) {
        targetOut = path.resolve(flags.out.trim());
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
  const savedChoices = loadProjectChoices(projectDir);
  if (flags.replay !== undefined) return replayFeedback(projectDir, flags, savedChoices);

  const compId = typeof flags.comp === 'string' ? flags.comp : 'MainComposition';
  const manifest = resolveRenderManifest(projectDir, compId, flags, { savedChoices });
  if (!manifest) {
    console.error(`[FAIL] Missing src/data/timeline.ts in ${projectDir}`);
    return 1;
  }
  const atRaw = flags.at;
  const note = typeof flags.note === 'string' ? flags.note : '';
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
  const clamped = Math.min(manifest.totalDurationSec, Math.max(0, sec));
  const hasCredit = manifest.showCredit && manifest.effectiveCreditDurationSec > 0;
  const inCredit = hasCredit && clamped >= manifest.contentDurationSec;
  const sceneIndex = inCredit ? manifest.scenes.length : manifest.scenes.findIndex((scene, index) => {
    const atLastSceneEnd = !hasCredit && index === manifest.scenes.length - 1 &&
      clamped === manifest.contentDurationSec && clamped === Number(scene.endSec.toFixed(4));
    return clamped >= scene.startSec && (clamped < scene.endSec || atLastSceneEnd);
  });
  const sceneId = inCredit ? 'credit' : (manifest.scenes[sceneIndex]?.id ?? null);
  const requestedPad = flags.pad === undefined ? 1.5 : typeof flags.pad === 'string' ? Number(flags.pad) : NaN;
  if (!Number.isFinite(requestedPad) || requestedPad < 0) {
    console.error('[FAIL] Feedback --pad must be a non-negative number.');
    return 1;
  }
  const pad = Math.max(0.3, requestedPad);
  const rangeStart = Number(Math.max(0, clamped - pad).toFixed(4));
  const rangeEnd = Number(Math.min(manifest.totalDurationSec, clamped + pad).toFixed(4));
  const tc = formatReviewTimecodeNode(clamped);

  const state = savedChoices || {
    version: '3.16.1',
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
  const rawScale = flags.scale !== undefined ? Number(flags.scale) : NaN;
  const rawEveryNth = flags['every-nth-frame'] !== undefined ? Number(flags['every-nth-frame']) : NaN;
  const recordedScale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : undefined;
  let recordedEveryNth = Number.isFinite(rawEveryNth) && rawEveryNth >= 1 ? Math.max(1, Math.round(rawEveryNth)) : undefined;
  if (archivedPreviewAbs) {
    const ffprobe = findBin(projectDir, 'ffprobe');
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

function probeNleMediaFile(ffprobe, absFile, expectedKind) {
  try {
    const out = execFileSync(
      ffprobe,
      [
        '-v', 'error',
        '-show_entries', 'stream=index,codec_type,width,height,r_frame_rate,avg_frame_rate,nb_frames,duration:format=duration',
        '-of', 'json',
        absFile,
      ],
      { encoding: 'utf8' }
    );
    const parsed = JSON.parse(out || '{}');
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const fmtDur = Number(parsed.format?.duration);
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
      const vs = streams.find((st) => st.codec_type === 'video');
      if (!vs || !(Number(vs.width) > 0) || !(Number(vs.height) > 0)) {
        return { ok: false, error: 'missing valid video stream' };
      }
      const fps = parseRate(vs.avg_frame_rate) || parseRate(vs.r_frame_rate);
      if (!(fps > 0)) {
        return { ok: false, error: 'indeterminate video frame rate' };
      }
      const sDur = Number(vs.duration);
      const durationSec = Number.isFinite(sDur) && sDur > 0 ? sDur : fmtDur;
      if (!(Number.isFinite(durationSec) && durationSec > 0)) {
        return { ok: false, error: 'missing video duration' };
      }
      const nbFrames = Number(vs.nb_frames);
      const actualFrames = Number.isFinite(nbFrames) && nbFrames > 0 ? Math.round(nbFrames) : Math.max(1, Math.round(durationSec * fps));
      return { ok: true, fps, durationSec, actualFrames };
    }
    const as = streams.find((st) => st.codec_type === 'audio');
    if (!as) {
      return { ok: false, error: 'missing valid audio stream' };
    }
    const sDur = Number(as.duration);
    const durationSec = Number.isFinite(sDur) && sDur > 0 ? sDur : fmtDur;
    if (!(Number.isFinite(durationSec) && durationSec > 0)) {
      return { ok: false, error: 'missing audio duration' };
    }
    return { ok: true, durationSec };
  } catch (err) {
    return { ok: false, error: `ffprobe unreadable media (${err?.message || 'decode failure'})` };
  }
}

function runExportNle(compId, projectDir, flags) {
  const resolvedComp = compId && !String(compId).startsWith('--') ? compId : (typeof flags.comp === 'string' ? flags.comp : 'MainComposition');
  const manifest = resolveRenderManifest(projectDir, resolvedComp, flags);
  if (!manifest) {
    console.error(`[FAIL] Cannot export NLE timeline: missing src/data/timeline.ts in ${projectDir}`);
    return 1;
  }
  const segDir = resolveDefaultSegDir(projectDir, resolvedComp, flags, { preferLegacyIfPresent: true });
  const outDir = typeof flags['out-dir'] === 'string'
    ? path.resolve(flags['out-dir'])
    : path.join(projectDir, 'out', 'nle_relay');
  fs.mkdirSync(outDir, { recursive: true });

  const plan = buildSegmentPlan(manifest, flags);
  const exactFps = manifest.fps;
  const ffprobe = typeof flags['ffprobe-bin'] === 'string' && flags['ffprobe-bin'].trim().length > 0
    ? flags['ffprobe-bin'].trim()
    : findBin(projectDir, 'ffprobe');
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
  const invalidMedia = [];
  const fpsTol = 0.05;
  const frameTolSec = 1.5 / Math.max(1, exactFps);
  const timelineDurSec = manifest.durationInFrames / exactFps;

  let masterRelPath = null;
  let masterAbsPath = null;
  let masterAssetDurationFrames = manifest.durationInFrames;
  if (existingSegCount === 0) {
    const masterCandidates = [];
    if (typeof flags.master === 'string' && flags.master.trim().length > 0) {
      masterCandidates.push(path.resolve(flags.master.trim()));
    }
    masterCandidates.push(
      path.join(projectDir, 'out', 'output.mp4'),
      path.join(projectDir, 'out', `${resolvedComp}.mp4`)
    );
    const hitMaster = masterCandidates.find((p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile()) || null;
    if (hitMaster) {
      const relHit = path.relative(outDir, hitMaster).replace(/\\/g, '/');
      if (ffprobe) {
        const mp = probeNleMediaFile(ffprobe, hitMaster, 'video');
        if (!mp.ok) {
          invalidMedia.push(`${relHit}: ${mp.error}`);
        } else if (Math.abs(mp.fps - exactFps) > fpsTol) {
          invalidMedia.push(`${relHit}: fps mismatch (actual ${mp.fps.toFixed(3)} vs timeline ${exactFps})`);
        } else if (mp.durationSec < timelineDurSec - frameTolSec) {
          invalidMedia.push(`${relHit}: duration ${mp.durationSec.toFixed(3)}s < required ${timelineDurSec.toFixed(3)}s`);
        } else {
          masterRelPath = relHit;
          masterAbsPath = hitMaster;
          masterAssetDurationFrames = Math.max(manifest.durationInFrames, mp.actualFrames);
        }
      } else {
        masterRelPath = relHit;
        masterAbsPath = hitMaster;
      }
    }
  }
  const segments = masterRelPath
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

  const stemsDir = typeof flags['stems-dir'] === 'string' ? path.resolve(flags['stems-dir']) : path.join(projectDir, 'out', 'stems');
  const stemsManifestPath = path.join(stemsDir, 'stems_manifest.json');
  const audioStems = [];
  let loadedFromStemsManifest = false;
  if (fs.existsSync(stemsDir) && fs.existsSync(stemsManifestPath)) {
    try {
      const stemsManifest = JSON.parse(fs.readFileSync(stemsManifestPath, 'utf8'));
      const stemsObj = stemsManifest?.stems;
      if (stemsObj && typeof stemsObj === 'object' && !Array.isArray(stemsObj)) {
        for (const [role, info] of Object.entries(stemsObj)) {
          const relFile = typeof info === 'string' ? info : info?.file;
          if (typeof relFile !== 'string' || relFile.trim().length === 0) continue;
          const absStem = path.resolve(stemsDir, relFile);
          audioStems.push({
            role,
            absPath: absStem,
            filePath: path.relative(outDir, absStem).replace(/\\/g, '/'),
            durationFrames: manifest.durationInFrames,
          });
        }
        loadedFromStemsManifest = true;
      }
    } catch {
      loadedFromStemsManifest = false;
    }
  }
  if (!loadedFromStemsManifest && fs.existsSync(stemsDir)) {
    for (const f of fs.readdirSync(stemsDir).sort()) {
      if (f.endsWith('.wav') && f !== 'master_mix.wav') {
        const absStem = path.join(stemsDir, f);
        audioStems.push({
          role: path.basename(f, '.wav'),
          absPath: absStem,
          filePath: path.relative(outDir, absStem).replace(/\\/g, '/'),
          durationFrames: manifest.durationInFrames,
        });
      }
    }
  } else if (!loadedFromStemsManifest) {
    const pubAudioDir = path.join(projectDir, 'public', 'audio');
    if (fs.existsSync(pubAudioDir)) {
      for (const f of fs.readdirSync(pubAudioDir).sort()) {
        if (f.endsWith('.wav')) {
          const absStem = path.join(pubAudioDir, f);
          audioStems.push({
            role: path.basename(f, '.wav'),
            absPath: absStem,
            filePath: path.relative(outDir, absStem).replace(/\\/g, '/'),
            durationFrames: manifest.durationInFrames,
          });
        }
      }
    }
  }

  const missingMediaSet = new Set();
  if (flags['require-media'] && !ffprobe) {
    console.error('[FAIL] --require-media aborted export: ffprobe binary is required to verify source media fps & duration.');
    return 1;
  }
  if (!masterRelPath) {
    for (const s of segments) {
      if (!fs.statSync(s.absPath, { throwIfNoEntry: false })?.isFile()) {
        missingMediaSet.add(s.filePath);
      } else if (ffprobe) {
        const vp = probeNleMediaFile(ffprobe, s.absPath, 'video');
        const durF = Math.max(1, s.endFrame - s.startFrame + 1);
        const reqEndSec = (s.sourceStartFrame + durF) / exactFps;
        if (!vp.ok) {
          invalidMedia.push(`${s.filePath}: ${vp.error}`);
        } else if (Math.abs(vp.fps - exactFps) > fpsTol) {
          invalidMedia.push(`${s.filePath}: fps mismatch (actual ${vp.fps.toFixed(3)} vs timeline ${exactFps})`);
        } else if (vp.durationSec < reqEndSec - frameTolSec) {
          invalidMedia.push(`${s.filePath}: duration ${vp.durationSec.toFixed(3)}s < required ${reqEndSec.toFixed(3)}s`);
        } else {
          s.assetDurationFrames = Math.max(durF, vp.actualFrames);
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
        `    <asset id="r_v1" name="${xmlEscNode(resolvedComp)}" start="0s" duration="${toTime(masterAssetDurationFrames)}" hasVideo="1" format="r1" hasAudio="1">`,
        `      <media-rep kind="original-media" src="${xmlEscNode(toFcpxmlMediaSrcNode(masterRelPath))}"/>`,
        '    </asset>',
      ].join('\n')
    : segments.map((s, i) => {
        const assetDurF = Math.max(1, s.assetDurationFrames || (s.endFrame - s.startFrame + 1));
        return [
          `    <asset id="r_v${i + 1}" name="${xmlEscNode(s.id)}" start="0s" duration="${toTime(assetDurF)}" hasVideo="1" format="r1" hasAudio="1">`,
          `      <media-rep kind="original-media" src="${xmlEscNode(toFcpxmlMediaSrcNode(s.filePath))}"/>`,
          '    </asset>',
        ].join('\n');
      }).join('\n');
  const stemAssets = audioStems.map((st, i) => [
    `    <asset id="r_a${i + 1}" name="${xmlEscNode(st.role)}" start="0s" duration="${toTime(st.assetDurationFrames ?? st.durationFrames)}" hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000">`,
    `      <media-rep kind="original-media" src="${xmlEscNode(toFcpxmlMediaSrcNode(st.filePath))}"/>`,
    '    </asset>',
  ].join('\n')).join('\n');
  const attachedStems = audioStems.map((st, i) =>
    `            <asset-clip ref="r_a${i + 1}" lane="-${i + 1}" offset="0s" name="${xmlEscNode(st.role)}" start="0s" duration="${toTime(st.clipDurationFrames ?? st.durationFrames)}" audioRole="${xmlEscNode(st.role)}"/>`
  ).join('\n');
  const markerNodes = manifest.cues.map((c) => {
    const sf = Math.max(0, Math.round(c.startSec * exactFps));
    const df = Math.max(1, Math.round(Math.max(0.05, c.endSec - c.startSec) * exactFps));
    return `            <marker start="${toTime(sf)}" duration="${toTime(df)}" value="${xmlEscNode(c.speaker ? `[${c.speaker}] ${c.text}` : c.text)}"/>`;
  }).join('\n');
  const spineClips = segments.map((s, i) => {
    const durF = Math.max(1, s.endFrame - s.startFrame + 1);
    const refId = masterRelPath ? 'r_v1' : `r_v${i + 1}`;
    const nested = i === 0 && (attachedStems || markerNodes) ? `\n${[attachedStems, markerNodes].filter(Boolean).join('\n')}\n          ` : '';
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

  const edlLines = [`TITLE: ${projectName}`, 'FCM: NON-DROP FRAME', ''];
  let evtIdx = 1;
  for (const s of segments) {
    const durF = Math.max(1, s.endFrame - s.startFrame + 1);
    const reel = s.id.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8).padEnd(8, ' ');
    const srcIn = s.sourceStartFrame;
    const srcOut = s.sourceStartFrame + durF;
    edlLines.push(`${String(evtIdx++).padStart(3, '0')}  ${reel} V     C        ${framesToSmpteNode(srcIn, nominalFps)} ${framesToSmpteNode(srcOut, nominalFps)} ${framesToSmpteNode(s.startFrame, nominalFps)} ${framesToSmpteNode(s.endFrame + 1, nominalFps)}`);
    edlLines.push(`* FROM CLIP NAME: ${s.filePath}`);
  }
  for (const st of audioStems) {
    const reel = st.role.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8).padEnd(8, ' ');
    edlLines.push(`${String(evtIdx++).padStart(3, '0')}  ${reel} A     C        ${framesToSmpteNode(0, nominalFps)} ${framesToSmpteNode(st.durationFrames, nominalFps)} ${framesToSmpteNode(0, nominalFps)} ${framesToSmpteNode(st.durationFrames, nominalFps)}`);
    edlLines.push(`* AUDIO STEM ROLE: ${st.role} | FILE: ${st.filePath}`);
  }
  for (const c of manifest.cues) {
    edlLines.push(`* LOC: ${framesToSmpteNode(Math.round(c.startSec * exactFps), nominalFps)} YELLOW  ${c.text}`);
  }
  const edl = edlLines.join('\n') + '\n';

  const cleanSegments = segments.map(({ absPath: _abs, ...rest }) => rest);
  const cleanAudioStems = audioStems.map(({ absPath: _abs, ...rest }) => rest);
  const fcpxmlPath = path.join(outDir, 'timeline.fcpxml');
  const edlPath = path.join(outDir, 'timeline.edl');
  const metaPath = path.join(outDir, 'nle_relay_manifest.json');
  fs.writeFileSync(fcpxmlPath, fcpxml, 'utf8');
  fs.writeFileSync(edlPath, edl, 'utf8');
  fs.writeFileSync(
    metaPath,
    JSON.stringify({
      version: '3.16.0',
      compId: manifest.compId,
      fps: exactFps,
      frameDuration,
      width: manifest.width,
      height: manifest.height,
      totalFrames: manifest.durationInFrames,
      mediaMode: masterRelPath ? 'master-fallback' : 'segments',
      missingMedia,
      invalidMedia,
      segments: cleanSegments,
      audioStems: cleanAudioStems,
      cueCount: manifest.cues.length,
    }, null, 2) + '\n',
    'utf8'
  );

  console.log(`[NLE Relay] Exported FCPXML v1.9 + CMX3600 EDL (${segments.length} segments, ${audioStems.length} audio stems, ${manifest.durationInFrames} frames @ ${exactFps}fps):`);
  console.log(`  - ${fcpxmlPath}`);
  console.log(`  - ${edlPath}`);
  console.log('NLE_RELAY_EXPORT_OK=1');
  return 0;
}

function runSelfTest() {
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
      version: '3.18.0',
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
      };
    }
    fs.writeFileSync(path.join(surgicalSegDir, 'segments_state.json'), JSON.stringify(fakeSegmentsState, null, 2), 'utf8');
    // Simulate code/asset mutation: full-auto mode MUST still invalidate all 4 segments, whereas --only-scenes act-2 MUST reuse 3 segments via REUSED_PATCH
    const newPlanNoFilter = buildSegmentPlan(mf60, {}, { ...verifiedSettings, entry: 'src/mutated_entry.ts' });
    const autoDecisions = newPlanNoFilter.map((seg) => evaluateSegmentReuseDecision({
      seg,
      segFile: path.join(surgicalSegDir, seg.fileName),
      previous: fakeSegmentsState.segments[seg.id],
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
        isOomOrConnResetError(new Error('TypeScript syntax error'))) {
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
    const dirtyUserDir = path.join(cleanProj, 'custom_user_dir');
    fs.mkdirSync(dirtyUserDir, { recursive: true });
    fs.writeFileSync(path.join(dirtyUserDir, 'important.dat'), 'do-not-delete', 'utf8');
    const sharedOutConflict = path.join(cleanProj, 'out', 'custom_shared');
    fs.mkdirSync(sharedOutConflict, { recursive: true });
    const badCleanInvocations = [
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
        'export const WIDTH = 1920;',
        'export const HEIGHT = 1080;',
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
      const ntscNleMasterDir = path.join(ntscProj, 'out', 'nle_master');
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
    if (!canStreamCopySegments([probe30, probe30], ['rendered', 'rendered'], 30) ||
        canStreamCopySegments([probe30, probe30], ['rendered', 'rendered'], 60)) {
      throw new Error('canStreamCopySegments must reject fps deviation > 0.05 against targetFps');
    }
    const patchIsoSeg = { id: 'act-1', startFrame: 0, endFrame: 29, frameCount: 30, signature: 'sig-current' };
    const patchIsoFile = path.join(td, 'patched_seg.mp4');
    fs.writeFileSync(patchIsoFile, 'patched-bytes', 'utf8');
    const patchPrevState = {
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
    };
    const isoAutoAction = evaluateSegmentReuseDecision({
      seg: patchIsoSeg,
      segFile: patchIsoFile,
      previous: patchPrevState,
      prevManifest: { compId: 'MainComposition', width: 1920, height: 1080, fps: 30 },
      manifest: { compId: 'MainComposition', width: 1920, height: 1080, fps: 30 },
      mutedSegments: true,
      surgicalMode: false,
      hasPatchFrom: false,
    });
    const isoSurgicalAction = evaluateSegmentReuseDecision({
      seg: patchIsoSeg,
      segFile: patchIsoFile,
      previous: patchPrevState,
      prevManifest: { compId: 'MainComposition', width: 1920, height: 1080, fps: 30 },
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
    if (analyzeGate4Probe(fakeVideo, '1.00', nanProbe, dirtyScratchProj, { 'allow-silent': true, 'skip-flash-scan': true, 'min-bitrate-mbps': '1' }) !== 1 ||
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
        "const fs = require('fs'); fs.copyFileSync(process.env.MOCK_SRC, process.argv[5]);\n",
        'utf8'
      );
      process.env.MOCK_SRC = badVideoSrc;
      const badOut = path.join(verifyProj, 'out', 'bad_out.mp4');
      if (runRenderMaster('MainComposition', verifyProj, { out: badOut }) === 0) {
        throw new Error('runRenderMaster must fail ffprobe verification when output frame count/fps mismatches manifest');
      }
      process.env.MOCK_SRC = goodVideoSrc;
      const goodOut = path.join(verifyProj, 'out', 'good_out.mp4');
      if (runRenderMaster('MainComposition', verifyProj, { out: goodOut }) !== 0) {
        throw new Error('runRenderMaster expected to pass when output matches manifest frames/fps/duration');
      }
      const rmJson = JSON.parse(fs.readFileSync(path.join(verifyProj, 'out', 'render_manifest.json'), 'utf8'));
      if ('projectDir' in rmJson || rmJson.projectName !== path.basename(verifyProj)) {
        throw new Error(`Expected sanitized render_manifest.json with projectName and no projectDir: ${JSON.stringify(rmJson)}`);
      }
      delete process.env.MOCK_SRC;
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
    const ovState = { version: '3.18.0', manifest: { compId: 'MainComposition', width: 1920, height: 1080, fps: 24 }, segments: {} };
    for (const seg of ovPlanBase) {
      const fp = path.join(ovSegDir, seg.fileName);
      fs.writeFileSync(fp, `cached-${seg.id}`, 'utf8');
      ovState.segments[seg.id] = { fileName: seg.fileName, compId: 'MainComposition', width: 1920, height: 1080, fps: 24, startFrame: seg.startFrame, endFrame: seg.endFrame, frameCount: seg.frameCount, mutedSegments: false, signature: seg.signature, sha256: sha256File(fp), source: 'rendered' };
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
      fs.writeFileSync(path.join(fbRangeProj, 'src', 'index.tsx'), 'import { Composition } from "remotion"; export const Reg = () => (<Composition id="AltComp" fps={60} durationInFrames={120} width={320} height={180} />);', 'utf8');
      const idxSpecs = parseRootCompositionSpecs(fbRangeProj, { width: 1920, height: 1080, fps: 24 }, 'src/index.tsx');
      if (idxSpecs.AltComp?.fps !== 60 || idxSpecs.AltComp?.durationInFrames !== 120 || idxSpecs.AltComp?.width !== 320) {
        throw new Error(`Expected parseRootCompositionSpecs to parse src/index.tsx: ${JSON.stringify(idxSpecs)}`);
      }
      const scratch24Path = path.join(fbRangeProj, 'scratch', 'preview_MainComposition_0.11s_0.71s_deadbeef1234.mp4');
      execFileSync(testFfmpeg, [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=24:d=0.625',
        '-frames:v', '15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', scratch24Path,
      ], { stdio: 'ignore' });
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
      if (fb24Probe.frames !== 15 || Math.abs((fb24Probe.video?.fps || 0) - 24) > 0.05) {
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
const projectDir = path.resolve(typeof flags.project === 'string' ? flags.project : process.cwd());

if (flags['self-test'] || cmd === 'self-test') {
  process.exitCode = runSelfTest();
} else if (cmd === 'gate1') {
  process.exitCode = runGate1(projectDir, flags);
} else if (cmd === 'manifest') {
  exitWithChoiceDiagnostics(() => runManifest(pos[1], projectDir, flags));
} else if (cmd === 'preview') {
  exitWithChoiceDiagnostics(() => runPreview(pos[1], pos[2], projectDir, flags));
} else if (cmd === 'render') {
  exitWithChoiceDiagnostics(() => runRenderMaster(pos[1], projectDir, flags));
} else if (cmd === 'deliverables') {
  exitWithChoiceDiagnostics(() => runDeliverables(projectDir, flags));
} else if (cmd === 'render-segments') {
  exitWithChoiceDiagnostics(() => runRenderSegments(pos[1], projectDir, flags));
} else if (cmd === 'choice') {
  exitWithChoiceDiagnostics(() => runChoiceCommand(pos[1], pos[2], projectDir, flags));
} else if (cmd === 'feedback') {
  exitWithChoiceDiagnostics(() => runFeedbackCommand(projectDir, flags));
} else if (cmd === 'export-nle') {
  exitWithChoiceDiagnostics(() => runExportNle(pos[1], projectDir, flags));
} else if (cmd === 'gate4') {
  exitWithChoiceDiagnostics(() => runGate4(pos[1], projectDir, flags));
} else {
  console.log('纯码影业自动化质检与统一调度脚本 (v3.25.1)');
  console.log('  gate1           [--project <dir>] [--src <relDir>] [--no-tsc] [--strict-angle] [--allow-system-font-fallback]');
  console.log('  manifest        [<CompId>] [--project <dir>] [--props <jsonOrFile>] [--show-credit <true|false>] [--out <file.json>]');
  console.log('  choice          <show|apply|rollback> [B+C|act-2=D|json] [--scene <id>] [--note <text>] [--project <dir>]');
  console.log('  feedback        --at <00:14|14.5> --note <text> [--comp <CompId>] [--preview-file <mp4>] [--props <jsonOrFile>] [--project <dir>]');
  console.log('  feedback        --replay <number> [--live] [--project <dir>] [--out <file.mp4>] [--dry-run]');
  console.log('  preview         <CompId> [<startSec-endSec>] [--scene <id|credit> | --cut <sec>] [--pad <sec>] [--fps <N>] [--scale 0.5] [--every-nth-frame 2] [--show-credit <true|false>] [--out <mp4>]');
  console.log('  render          [<CompId>] [--project <dir>] [--fps <N>] [--out <out/output.mp4>] [--gl angle] [--props <jsonOrFile>] [--show-credit <true|false>] [--dry-run]');
  console.log('  deliverables    [--project <dir>] [--comp <CompId>] [--out-dir <dir>] [--show-credit <true|false>]');
  console.log('  render-segments <CompId> [--project <dir>] [--seg-dir <dir>] [--fps <N>] [--workers auto|N] [--concurrency auto|N] [--base-port 3110] [--stagger-ms 2500] [--audio <master.wav>] [--only-scenes <id1,id2>] [--no-overlap-expand] [--patch-from <existing.mp4>] [--clean-cache] [--out <mp4>] [--dry-run]');
  console.log('  export-nle      [<CompId>] [--project <dir>] [--seg-dir <dir>] [--stems-dir <dir>] [--master <mp4>] [--require-media] [--out-dir <dir>]');
  console.log('  gate4           <video.mp4> [--project <dir>] [--from-manifest [CompId]] [--expected-frames N] [--min-bitrate-mbps M] [--max-true-peak-dbtp -1.0] [--allow-silent] [--allow-hot-audio] [--allow-short-audio] [--allow-flash-frames] [--skip-flash-scan] [--allow-dirty-scratch] [--report <json>]');
  console.log('  --self-test');
  process.exit(0);
}
