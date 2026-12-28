#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

const MANIFEST = 'project-pack-manifest.json';
const DIRECTORIES = new Set(['src', 'public', 'scripts', 'assets', 'media', 'audio', 'fonts', 'styles']);
const ROOT_FILES = /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-(?:lock|workspace)\.ya?ml|yarn\.lock|bun\.lockb?|tsconfig(?:\.[\w.-]+)?\.json|jsconfig\.json|remotion\.config\.[cm]?[jt]s|(?:postcss|tailwind|vite)\.config\.[cm]?[jt]s|index\.[cm]?[jt]sx?|root\.[cm]?[jt]sx?|license(?:[.-][\w.-]+)?|project_choices\.json|variants\.json)$/i;
const TEXT = new Set('js jsx mjs cjs ts tsx mts cts css scss sass less html htm json jsonc geojson yaml yml toml txt md xml svg gltf srt vtt ass csv tsv py lock sh ps1 cmd mtl'.split(' '));
const BINARY = new Set('png jpg jpeg webp avif gif bmp tif tiff ico mp4 mov webm mkv m4v mpg mpeg avi wav mp3 m4a flac aac ogg opus aiff aif woff woff2 ttf otf ttc glb obj bin f32 ktx ktx2 hdr exr'.split(' '));
const VOICE_SAMPLES_PATH = /^public\/audio\/voice-samples(?:\/|$)/i;
const FALSE_PROJECT_DIR = /^(?:\.|node_modules$|scratch$|out$|dist$|build$|coverage$|cache$|caches$|__pycache__$|downloads?$|credentials?$|secrets?$|certificates?$|private$)/i;
const PRIVATE_NAME = /(?:^|[._ -])(?:env|credentials?|secrets?|tokens?|passwords?|passwd|id_(?:rsa|ed25519|ecdsa|dsa)|auth|private[_-]?key|service[_-]?account)(?:[._ -]|$)|\.(?:pem|key|pfx|p12|jks|kdbx|crt|cer)$/i;
const STYLE_TOKEN_NAME = /^(?:design|theme|style|color|font|spacing|typography|ui|css)[._ -]tokens?\.(?:[cm]?[jt]sx?|css|scss|sass|less|json)$/i;
const PRIVATE_PATH = /(?:[A-Z]:[\\/]+Users[\\/]+(?!<)[^\\/"'\x60\s<>]+|(?:^|[\s"'`(=,:]|file:\/\/)\/(?:Users|home)\/(?!<)[^\\/"'\x60\s<>]+|(?:^|[\s"'`(=,:]|file:\/\/)\/mnt\/[a-z]\/Users\/(?!<)[^\\/"'\x60\s<>]+)/i;
const SECRET = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{24,}|sk-(?:proj-|live-)?[A-Za-z0-9_-]{24,}|AKIA[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{15,})\b|(?:^|[\s,{;])["']?(?:api[_-]?key|client[_-]?secret|password|private[_-]?key|access[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["'][^'"\r\n]{10,}["']|:\/\/[^/:\s@]+:[^/\s@]+@/im;
const ROOT_LOCK = /^(?:bun\.lockb|yarn\.lock)$/i;

function printHelp() {
  console.log('Usage: node project-pack.mjs --project <folder> --out <new-folder-or-file.zip> [--allow-missing] [--include-voice-samples]');
  console.log('       node project-pack.mjs --verify <unpacked-folder> [--allow-installed] [--require-complete]');
  console.log('Copies approved local project sources and media, never downloads dependencies or follows links.');
}
function parse(args) {
  const result = {};
  for (let idx = 0; idx < args.length; ++idx) {
    const arg = args[idx];
    if (arg === '--allow-missing' || arg === '--include-voice-samples' || arg === '--allow-installed' || arg === '--require-complete' || arg === '--help' || arg === '-h') {
      result[arg === '-h' ? '--help' : arg] = true;
    } else if (['--project', '--out', '--verify'].includes(arg) && args[idx + 1] && !args[idx + 1].startsWith('--') && !(arg in result)) {
      result[arg] = args[++idx];
    } else throw new Error('Unknown or incomplete argument: ' + arg);
  }
  return result;
}
function stat(file) {
  try { return fs.lstatSync(file); } catch (err) { if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null; throw err; }
}
function slash(file) { return file.split(path.sep).join('/'); }
function within(root, dest) {
  const relative = path.relative(root, dest);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}
function lexicalSafe(part) {
  return !/[<>:"|?*\u0000-\u001F]/.test(part) && !/[ .]$/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part);
}
function ext(file) { return path.extname(file).toLowerCase().slice(1); }
function sha256(file) {
  const data = Buffer.allocUnsafe(1024 * 1024);
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    for (;;) {
      const bytes = fs.readSync(fd, data, 0, data.length, null);
      if (!bytes) return hash.digest('hex');
      hash.update(data.subarray(0, bytes));
    }
  } finally { fs.closeSync(fd); }
}
function reasonForName(name) {
  if (STYLE_TOKEN_NAME.test(name)) return null;
  if (PRIVATE_NAME.test(name)) return 'private-name';
  if (FALSE_PROJECT_DIR.test(name)) return 'hidden-generated-or-private';
  if (!lexicalSafe(name)) return 'not-portable-name';
  return null;
}
function resolveOutputParent(requestedParent) {
  let cursor = requestedParent;
  const suffix = [];
  for (;;) {
    try {
      const realAncestor = fs.realpathSync(cursor);
      if (!fs.statSync(realAncestor).isDirectory()) throw new Error('Output parent path is not a directory.');
      if (suffix.some((part) => !lexicalSafe(part))) throw new Error('Output parent directory has a nonportable name.');
      return suffix.length ? path.join(realAncestor, ...suffix) : realAncestor;
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
        throw err instanceof Error && err.message.startsWith('Output ')
          ? err
          : new Error('Output parent directory is inaccessible.');
      }
      const up = path.dirname(cursor);
      if (up === cursor) throw new Error('Output parent directory could not be resolved.');
      suffix.unshift(path.basename(cursor));
      cursor = up;
    }
  }
}
function classifyPackageSpec(rawValue, root, baseRelDir = '.') {
  const value = String(rawValue ?? '').trim();
  if (!value) return null;
  if (/^workspace:/i.test(value)) return { kind: 'workspace', raw: value };
  if (/^(?:file|link|portal):/i.test(value)) {
    return { kind: 'local', raw: value.replace(/^[^:]+:/i, '') };
  }
  if (/^(?:npm|git\+|github|gitlab|bitbucket|gist|https?):/i.test(value)) return null;
  if (/^(?:\.\.?[\\/]|~(?:[\\/]|$)|[\\/]|[a-z]:[\\/])/i.test(value) || value === '.' || value === '..') {
    return { kind: 'local', raw: value };
  }
  if (!value.startsWith('@') && !value.includes(':') && /[\\/]/.test(value)) {
    const norm = value.replace(/\\/g, '/').replace(/\/+$/, '');
    if (value.includes('\\') || norm.split('/').length > 2) {
      return { kind: 'local', raw: value };
    }
    const joined = baseRelDir && baseRelDir !== '.' ? path.posix.join(baseRelDir, norm) : norm;
    if (/^(?:vendor|packages?|libs?|local)\//i.test(norm) || stat(path.resolve(root, joined)) !== null) {
      return { kind: 'local', raw: value };
    }
  }
  return null;
}
function collectPackageDepEntries(pkg, pkgDirRel, root) {
  const entries = [];
  const addValue = (field, val) => {
    if (typeof val !== 'string') return;
    const spec = classifyPackageSpec(val, root, pkgDirRel);
    if (spec) entries.push({ field, rawValue: val, ...spec });
  };
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'resolutions']) {
    const map = pkg?.[field];
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      for (const val of Object.values(map)) addValue(field, val);
    }
  }
  const walkNestedMap = (field, node) => {
    if (typeof node === 'string') { addValue(field, node); return; }
    if (node && typeof node === 'object' && !Array.isArray(node)) {
      for (const child of Object.values(node)) walkNestedMap(field, child);
    }
  };
  if (pkg?.overrides) walkNestedMap('overrides', pkg.overrides);
  if (pkg?.pnpm?.overrides) walkNestedMap('pnpm.overrides', pkg.pnpm.overrides);
  return entries;
}
function resolveInProjectLocalDepTarget(root, pkgDirRel, rawTarget) {
  const trimmed = String(rawTarget ?? '').trim();
  if (!trimmed || /^(?:~(?:[\\/]|$)|\/|[a-z]:[\\/]|[\\/]{2}|file:)/i.test(trimmed)) return null;
  const posixTarget = trimmed.replace(/\\/g, '/');
  const joined = pkgDirRel && pkgDirRel !== '.'
    ? path.posix.normalize(path.posix.join(pkgDirRel, posixTarget))
    : path.posix.normalize(posixTarget);
  const cleaned = joined.replace(/\/+$/, '');
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.startsWith('../')) return null;
  if (!within(root, path.resolve(root, cleaned))) return null;
  return cleaned;
}
function discoverAllowedLocalDepRoots(root) {
  const allowedLocalDepRoots = new Set();
  const allowedAncestors = new Set();
  const register = (relTarget) => {
    if (!relTarget || allowedLocalDepRoots.has(relTarget)) return;
    allowedLocalDepRoots.add(relTarget);
    const parts = relTarget.split('/');
    for (let i = 1; i < parts.length; i++) {
      allowedAncestors.add(parts.slice(0, i).join('/'));
    }
  };
  const visitedPkg = new Set();
  const pkgQueue = ['package.json'];
  while (pkgQueue.length) {
    const pkgRel = pkgQueue.shift();
    if (visitedPkg.has(pkgRel)) continue;
    visitedPkg.add(pkgRel);
    const parts = pkgRel.split('/');
    if (parts.some((p) => reasonForName(p) !== null)) continue;
    let safePath = true;
    let cursor = root;
    for (const part of parts) {
      cursor = path.join(cursor, part);
      const st = stat(cursor);
      if (!st || st.isSymbolicLink() || !within(root, fs.realpathSync(cursor))) { safePath = false; break; }
    }
    if (!safePath) continue;
    const abs = path.join(root, ...parts);
    const st = stat(abs);
    if (!st?.isFile() || st.size > 12 * 1024 * 1024) continue;
    let pkg;
    try {
      const raw = fs.readFileSync(abs);
      if (raw.includes(0)) continue;
      pkg = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
    } catch { continue; }
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) continue;
    const pkgDirRel = path.posix.dirname(pkgRel);
    for (const dep of collectPackageDepEntries(pkg, pkgDirRel, root)) {
      if (dep.kind !== 'local') continue;
      const relTarget = resolveInProjectLocalDepTarget(root, pkgDirRel, dep.raw);
      if (!relTarget) continue;
      register(relTarget);
      const childPkg = relTarget + '/package.json';
      if (!visitedPkg.has(childPkg)) pkgQueue.push(childPkg);
    }
  }
  return { allowedLocalDepRoots, allowedAncestors };
}
function inspectGlbMetadata(abs, fileSize) {
  if (fileSize < 20) return { error: 'invalid-glb' };
  const fd = fs.openSync(abs, 'r');
  try {
    const hdr = Buffer.allocUnsafe(20);
    if (fs.readSync(fd, hdr, 0, 20, 0) !== 20) return { error: 'invalid-glb' };
    if (hdr.readUInt32LE(0) !== 0x46546c67) return { error: 'invalid-glb' };
    const version = hdr.readUInt32LE(4);
    const totalLen = hdr.readUInt32LE(8);
    if (version !== 2 || totalLen < 20 || totalLen > fileSize) return { error: 'invalid-glb' };
    const chunkLen = hdr.readUInt32LE(12);
    const chunkType = hdr.readUInt32LE(16);
    if (chunkType !== 0x4e4f534a || chunkLen === 0 || 20 + chunkLen > totalLen) return { error: 'invalid-glb' };
    if (chunkLen > 12 * 1024 * 1024) return { error: 'text-too-large-to-check' };
    const jsonBuf = Buffer.allocUnsafe(chunkLen);
    let readTotal = 0;
    while (readTotal < chunkLen) {
      const n = fs.readSync(fd, jsonBuf, readTotal, chunkLen - readTotal, 20 + readTotal);
      if (n <= 0) return { error: 'invalid-glb' };
      readTotal += n;
    }
    const rawJson = jsonBuf.toString('utf8').replace(/\0+$/, '');
    if (SECRET.test(rawJson)) return { error: 'possible-embedded-secret' };
    if (PRIVATE_PATH.test(rawJson)) return { error: 'embedded-private-absolute-path' };
    let parsed;
    try {
      parsed = JSON.parse(rawJson.replace(/^\uFEFF/, ''));
    } catch {
      return { error: 'invalid-glb' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'invalid-glb' };
    let blocked = null;
    const walkPrivacy = (node) => {
      if (blocked) return;
      if (typeof node === 'string') {
        if (SECRET.test(node)) { blocked = 'possible-embedded-secret'; return; }
        if (PRIVATE_PATH.test(node) || detectEmbeddedLocalPath(node)) { blocked = 'embedded-private-absolute-path'; return; }
        return;
      }
      if (Array.isArray(node)) {
        for (const item of node) walkPrivacy(item);
        return;
      }
      if (node && typeof node === 'object') {
        for (const [k, v] of Object.entries(node)) {
          if (detectEmbeddedLocalPath(k)) { blocked = 'embedded-private-absolute-path'; return; }
          if (typeof v === 'string') {
            const pairLine = `"${k}": "${v.replace(/[\r\n]/g, ' ')}"`;
            if (SECRET.test(pairLine) || SECRET.test(v)) { blocked = 'possible-embedded-secret'; return; }
            if (PRIVATE_PATH.test(v) || detectEmbeddedLocalPath(v)) { blocked = 'embedded-private-absolute-path'; return; }
          } else {
            walkPrivacy(v);
          }
          if (blocked) return;
        }
      }
    };
    walkPrivacy(parsed);
    if (blocked) return { error: blocked };
    const uris = [];
    for (const section of ['images', 'buffers']) {
      const list = parsed[section];
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        const uri = entry?.uri;
        if (typeof uri === 'string' && uri.trim() && !/^data:/i.test(uri.trim())) {
          uris.push(uri.trim());
        }
      }
    }
    return { error: null, uris };
  } finally {
    fs.closeSync(fd);
  }
}
function findSources(root, opts = {}) {
  const includeVoiceSamples = Boolean(opts['--include-voice-samples']);
  const files = new Map();
  const denied = new Map();
  const objHeaderCandidates = new Map();
  const glbUriCandidates = new Map();
  const counts = {};
  const caseNames = new Map();
  const textCandidates = new Map();
  const { allowedLocalDepRoots, allowedAncestors } = discoverAllowedLocalDepRoots(root);
  const isUnderLocalDep = (rel) => {
    if (allowedLocalDepRoots.has(rel)) return true;
    for (const depRoot of allowedLocalDepRoots) {
      if (rel.startsWith(depRoot + '/')) return true;
    }
    return false;
  };
  function exclude(rel, reason) {
    denied.set(rel, reason);
    counts[reason] = (counts[reason] || 0) + 1;
  }
  function go(dir, parent = '') {
    for (const name of fs.readdirSync(dir).sort()) {
      const rel = parent ? parent + '/' + name : name;
      const reason = reasonForName(name);
      if (reason) { exclude(rel, reason); continue; }
      if (/^(?:scripts\/(?:classroom|story-(?:cast|audio|editor|core|workshop|preview|server))\.mjs|src\/engine\/(?:CourseFilm\.tsx|StoryStage\.(?:cjs|d\.cts))|public\/assets\/classroom)$/i.test(rel)) {
        throw new Error('检测到其他发行版的专属工程文件，已停止打包。请在原发行版中核对。');
      }
      // 旧工程的可选配音客户端不属于当前分发范围。保留用户磁盘上的原文件。
      if (/^scripts\/cinema-voice\.mjs$/i.test(rel)) {
        exclude(rel, 'legacy-tool-excluded');
        continue;
      }
      if (!includeVoiceSamples && VOICE_SAMPLES_PATH.test(rel)) {
        exclude(rel, 'voice-samples-excluded');
        continue;
      }
      const abs = path.join(dir, name);
      const st = stat(abs);
      if (!st) { exclude(rel, 'disappeared'); continue; }
      if (st.isSymbolicLink()) { exclude(rel, 'link'); continue; }
      if (!within(root, fs.realpathSync(abs))) { exclude(rel, 'outside-project'); continue; }
      const topSegment = rel.split('/')[0].toLowerCase();
      const inStandardDir = DIRECTORIES.has(topSegment);
      const inLocalDep = isUnderLocalDep(rel);
      const isAncestorOnly = !inStandardDir && !inLocalDep && st.isDirectory() && allowedAncestors.has(rel);
      if (!parent) {
        const rootAllowed = st.isDirectory()
          ? (DIRECTORIES.has(name.toLowerCase()) || allowedLocalDepRoots.has(rel) || allowedAncestors.has(rel))
          : (ROOT_FILES.test(name) || allowedLocalDepRoots.has(rel));
        if (!rootAllowed) { exclude(rel, 'not-allowlisted'); continue; }
      } else if (!inStandardDir && !inLocalDep && !isAncestorOnly) {
        exclude(rel, 'not-allowlisted');
        continue;
      }
      const folded = rel.normalize('NFC').toLowerCase();
      if (caseNames.has(folded) && caseNames.get(folded) !== rel) throw new Error('Case- or Unicode-colliding portable paths: ' + caseNames.get(folded) + ', ' + rel);
      caseNames.set(folded, rel);
      if (st.isDirectory()) { go(abs, rel); continue; }
      const suffix = ext(rel);
      if (!st.isFile() || (parent && !TEXT.has(suffix) && !BINARY.has(suffix) && !/^licen[cs]e(?:[.-]|$)/i.test(name))) {
        exclude(rel, 'not-allowlisted');
        continue;
      }
      if (!BINARY.has(suffix) && !/^bun\.lockb$/i.test(rel)) {
        if (st.size > 12 * 1024 * 1024) { exclude(rel, 'text-too-large-to-check'); continue; }
        const raw = fs.readFileSync(abs);
        if (raw.includes(0)) { exclude(rel, 'non-text-content'); continue; }
        const content = raw.toString('utf8');
        if (SECRET.test(content)) { exclude(rel, 'possible-embedded-secret'); continue; }
        if (PRIVATE_PATH.test(content)) { exclude(rel, 'embedded-private-absolute-path'); continue; }
        // 代码和 JSON 由 scanRefs 解码后检查。字幕、表格、标记文本及锁文件也会随包交付。
        if (!/^(?:[cm]?[jt]sx?|json|geojson|gltf)$/.test(suffix) && detectEmbeddedLocalPath(content)) {
          exclude(rel, 'embedded-private-absolute-path');
          continue;
        }
        if (!ROOT_LOCK.test(rel) && !/^pnpm-lock\.ya?ml$/i.test(rel)) textCandidates.set(rel, content);
      } else if (suffix === 'obj') {
        if (st.size > 32 * 1024 * 1024) { exclude(rel, 'text-too-large-to-check'); continue; }
        const mtlLines = [];
        const fd = fs.openSync(abs, 'r');
        const chunk = Buffer.allocUnsafe(256 * 1024);
        const decoder = new StringDecoder('utf8');
        let tail = '';
        let lineNo = 1;
        let objBlocked = null;
        const scanObjLine = (rawLine) => {
          const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
          if (SECRET.test(line)) { objBlocked = 'possible-embedded-secret'; return false; }
          if (PRIVATE_PATH.test(line) || detectEmbeddedLocalPath(line)) { objBlocked = 'embedded-private-absolute-path'; return false; }
          if (/^\s*mtllib\s+/i.test(line)) mtlLines.push({ line: lineNo, raw: line });
          lineNo++;
          return true;
        };
        try {
          for (;;) {
            const bytes = fs.readSync(fd, chunk, 0, chunk.length, null);
            if (!bytes) break;
            if (chunk.subarray(0, bytes).includes(0)) { objBlocked = 'non-text-content'; break; }
            let text = tail + decoder.write(chunk.subarray(0, bytes));
            let pendingCr = '';
            if (text.endsWith('\r')) {
              pendingCr = '\r';
              text = text.slice(0, -1);
            }
            const lines = text.split(/\r?\n|\r/);
            tail = (lines.pop() ?? '') + pendingCr;
            for (const line of lines) {
              if (!scanObjLine(line)) break;
            }
            if (objBlocked) break;
          }
          if (!objBlocked) {
            tail += decoder.end();
            if (tail) {
              for (const line of tail.split(/\r?\n|\r/)) {
                if (!scanObjLine(line)) break;
              }
            }
          }
        } finally { fs.closeSync(fd); }
        if (objBlocked) { exclude(rel, objBlocked); continue; }
        if (mtlLines.length) objHeaderCandidates.set(rel, mtlLines);
      } else if (suffix === 'glb') {
        const glbInfo = inspectGlbMetadata(abs, st.size);
        if (glbInfo.error) { exclude(rel, glbInfo.error); continue; }
        if (glbInfo.uris && glbInfo.uris.length) glbUriCandidates.set(rel, glbInfo.uris);
      }
      files.set(rel, { abs, bytes: st.size, sha256: sha256(abs) });
    }
  }
  go(root);
  return { files, denied, counts, textCandidates, objHeaderCandidates, glbUriCandidates };
}
const IMPORT_EXTENSIONS = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts', '.json', '.css', '.scss', '.sass', '.less'];
const KNOWN_IMPORT_EXTENSIONS = new Set([
  'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'mts', 'cts', 'json', 'css', 'scss', 'sass', 'less',
  'svg', 'png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'ico', 'woff', 'woff2', 'ttf', 'otf',
  'mp3', 'mp4', 'wav', 'webm', 'ogg', 'm4a', 'flac', 'aac', 'opus', 'glb', 'gltf', 'obj', 'mtl', 'wasm',
]);
const MEDIA_JSON_KEYS = new Set(['uri', 'src', 'poster', 'file', 'asset', 'fontPath', 'audioPath', 'videoPath']);
const JSX_MEDIA_ATTRS = new Set(['src', 'poster', 'href', 'xlink:href']);
const STMT_STOP_WORDS = new Set(['const', 'let', 'var', 'function', 'class', 'export', 'import', 'return', 'if', 'for', 'while', 'do', 'switch', 'try']);
const REGEX_PREFIX_WORDS = new Set(['return', 'throw', 'case', 'in', 'of', 'typeof', 'void', 'delete', 'yield', 'await', 'new', 'else', 'do']);
function tryScanRegexLiteral(content, slashPos) {
  let i = slashPos + 1;
  let inClass = false;
  while (i < content.length) {
    const c = content[i];
    if (c === '\r' || c === '\n') return -1;
    if (c === '\\') {
      if (i + 1 >= content.length || content[i + 1] === '\r' || content[i + 1] === '\n') return -1;
      i += 2;
      continue;
    }
    if (c === '[') { inClass = true; i++; continue; }
    if (c === ']' && inClass) { inClass = false; i++; continue; }
    if (c === '/' && !inClass) {
      let end = i + 1;
      while (end < content.length && /[a-zA-Z]/.test(content[end])) end++;
      return end;
    }
    i++;
  }
  return -1;
}
function canPrecedeRegexLiteral(lastSigCh, prevSigCh, lastWord, wordPrecededByDot) {
  if (!lastSigCh) return true;
  if (lastWord && !wordPrecededByDot && REGEX_PREFIX_WORDS.has(lastWord)) return true;
  if ('([{:,;=!?&|~%^'.includes(lastSigCh)) return true;
  if (lastSigCh === '>' && prevSigCh === '=') return true;
  if ((lastSigCh === '+' || lastSigCh === '-' || lastSigCh === '*') && prevSigCh !== lastSigCh) return true;
  return false;
}
function stripCommentsPreserveLines(content, suffix) {
  const isCss = /^(?:css|scss|sass|less)$/.test(suffix);
  const allowBacktick = /^(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/.test(suffix);
  const allowLineComment = /^(?:js|jsx|mjs|cjs|ts|tsx|mts|cts|jsonc|scss|sass|less)$/.test(suffix);
  if (suffix === 'mtl') {
    return content.split('\n').map((line) => (/^\s*#/.test(line) ? ' '.repeat(line.length) : line)).join('\n');
  }
  if (suffix === 'html' || suffix === 'htm' || suffix === 'svg') {
    return content.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  }
  if (!isCss && !allowBacktick && suffix !== 'jsonc') return content;
  const out = [];
  let inSingle = false;
  let inDouble = false;
  const tplStack = [];
  let inBlock = false;
  let inLine = false;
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
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    const next = content[i + 1];
    if (inLine) {
      if (ch === '\n') { inLine = false; out.push('\n'); }
      else out.push(ch === '\r' ? '\r' : ' ');
      continue;
    }
    if (inBlock) {
      if (ch === '*' && next === '/') { inBlock = false; out.push('  '); i++; }
      else out.push(ch === '\n' || ch === '\r' ? ch : ' ');
      continue;
    }
    if (inSingle) {
      out.push(ch);
      if (ch === '\\' && next !== undefined) { out.push(next); i++; }
      else if (ch === "'") { inSingle = false; recordSig("'"); }
      continue;
    }
    if (inDouble) {
      out.push(ch);
      if (ch === '\\' && next !== undefined) { out.push(next); i++; }
      else if (ch === '"') { inDouble = false; recordSig('"'); }
      continue;
    }
    if (tplStack.length > 0 && tplStack[tplStack.length - 1] === 0) {
      out.push(ch);
      if (ch === '\\' && next !== undefined) { out.push(next); i++; }
      else if (ch === '`') { tplStack.pop(); recordSig('`'); }
      else if (ch === '$' && next === '{') { tplStack[tplStack.length - 1] = 1; out.push('{'); recordSig('{'); i++; }
      continue;
    }
    if (ch === "'") { inSingle = true; out.push(ch); continue; }
    if (ch === '"') { inDouble = true; out.push(ch); continue; }
    if (allowBacktick && ch === '`') { tplStack.push(0); out.push(ch); continue; }
    if (ch === '/' && next === '*') { inBlock = true; out.push('  '); i++; continue; }
    const prevCh = i > 0 ? content[i - 1] : '';
    if (allowLineComment && ch === '/' && next === '/' && !(isCss && (prevCh === ':' || prevCh === '('))) {
      inLine = true; out.push('  '); i++; continue;
    }
    if (allowBacktick && ch === '/' && next !== '>' && canPrecedeRegexLiteral(lastSigCh, prevSigCh, lastWord, wordPrecededByDot)) {
      const rxEnd = tryScanRegexLiteral(content, i);
      if (rxEnd > i) {
        out.push(content.slice(i, rxEnd));
        recordSig('/');
        i = rxEnd - 1;
        continue;
      }
    }
    out.push(ch);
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
  }
  return out.join('');
}
function readCodePointEscape(src, start) {
  const escape = /^\\(?:x([0-9a-f]{2})|u([0-9a-f]{4})|u\{([0-9a-f]{1,6})\})/i.exec(src.slice(start, start + 10));
  if (!escape) return null;
  const value = parseInt(escape[1] ?? escape[2] ?? escape[3], 16);
  return value <= 0x10ffff ? { value: String.fromCodePoint(value), end: start + escape[0].length } : null;
}
function readQuotedString(src, start) {
  const quote = src[start];
  let out = '';
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      if (i + 1 >= src.length) { i++; break; }
      const esc = src[i + 1];
      const decoded = (esc === 'u' || esc === 'x') && readCodePointEscape(src, i);
      if (decoded) { out += decoded.value; i = decoded.end; continue; }
      if (esc === '\r') { i += src[i + 2] === '\n' ? 3 : 2; continue; }
      if (esc === '\n') { i += 2; continue; }
      if (esc === 'n') out += '\n';
      else if (esc === 'r') out += '\r';
      else if (esc === 't') out += '\t';
      else if (esc === '\\' || esc === "'" || esc === '"') out += esc;
      else out += esc;
      i += 2;
      continue;
    }
    if (ch === quote) return { value: out, end: i + 1, quote };
    if (ch === '\r' || ch === '\n') return { value: out, end: i, quote };
    out += ch;
    i++;
  }
  return { value: out, end: i, quote };
}
function readTemplateSegment(src, start) {
  let out = '';
  let i = start;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      if (i + 1 >= src.length) { i++; break; }
      const esc = src[i + 1];
      const decoded = (esc === 'u' || esc === 'x') && readCodePointEscape(src, i);
      if (decoded) { out += decoded.value; i = decoded.end; continue; }
      if (esc === 'n') out += '\n';
      else if (esc === 'r') out += '\r';
      else if (esc === 't') out += '\t';
      else out += esc;
      i += 2;
      continue;
    }
    if (ch === '`') return { text: out, hasInterp: false, end: i + 1 };
    if (ch === '$' && src[i + 1] === '{') return { text: out, hasInterp: true, end: i + 2 };
    out += ch;
    i++;
  }
  return { text: out, hasInterp: false, end: i };
}
function tokenizeAndAnalyzeJs(content, suffix) {
  const len = content.length;
  const fullJsxMode = /^(?:jsx|tsx|js|mjs|cjs)$/.test(suffix);
  const tokens = [];
  const jsxAttrs = [];
  const extraStrings = [];
  let pos = 0;

  const skipWsAndComments = (p) => {
    while (p < len) {
      const ch = content[p];
      if (/\s/.test(ch)) { p++; continue; }
      if (ch === '/' && content[p + 1] === '/') {
        const start = p;
        p += 2;
        while (p < len && content[p] !== '\n') p++;
        extraStrings.push({ value: content.slice(start + 2, p), index: start });
        continue;
      }
      if (ch === '/' && content[p + 1] === '*') {
        const start = p;
        p += 2;
        while (p < len && !(content[p] === '*' && content[p + 1] === '/')) p++;
        extraStrings.push({ value: content.slice(start + 2, p), index: start });
        p = Math.min(len, p + 2);
        continue;
      }
      break;
    }
    return p;
  };

  const canPrecedeRegexOrJsx = (prevTok, prevPrevTok) => {
    if (!prevTok) return true;
    if (prevTok.type === 'word') {
      const dotBefore = prevPrevTok?.type === 'punct' && prevPrevTok.value === '.';
      return !dotBefore && REGEX_PREFIX_WORDS.has(prevTok.value);
    }
    if (prevTok.type === 'punct') {
      if ('([{:,;=!?&|~%^'.includes(prevTok.value)) return true;
      if (prevTok.value === '=>') return true;
      if (prevTok.value === '>' && prevPrevTok?.value === '=') return true;
      if ((prevTok.value === '+' || prevTok.value === '-' || prevTok.value === '*') && prevPrevTok?.value !== prevTok.value) return true;
      return prevTok.value === '&&' || prevTok.value === '||' || prevTok.value === '??' || prevTok.value === '...';
    }
    return false;
  };

  const scanBraceExpr = (openBracePos) => {
    const startTokIdx = tokens.length;
    tokens.push({ type: 'punct', value: '{', index: openBracePos });
    const endPos = scanJsRange(openBracePos + 1, { stopOnBraceDepthZero: true });
    return { nextPos: endPos, innerTokens: tokens.slice(startTokIdx + 1, tokens.length - 1) };
  };

  const tryScanJsxElement = (ltPos) => {
    let p = ltPos + 1;
    if (content[p] === '>') {
      // Fragment <>...</>
      if (!fullJsxMode) return -1;
      p += 1;
      return scanJsxChildren(p);
    }
    if (!/[A-Za-z_$]/.test(content[p] || '')) return -1;
    let tagEnd = p + 1;
    while (tagEnd < len && /[A-Za-z0-9_$.:]/.test(content[tagEnd])) tagEnd++;
    let q = skipWsAndComments(tagEnd);
    if (content[q] === ',' || /^extends\b/.test(content.slice(q))) return -1;
    if (content[q] === '<') {
      // Skip generic type args on JSX tag like <Select<Item> ...>
      let depth = 1;
      q++;
      while (q < len && depth > 0) {
        if (content[q] === '<') depth++;
        else if (content[q] === '>') depth--;
        else if (content[q] === ';') return -1;
        q++;
      }
      if (depth !== 0) return -1;
      q = skipWsAndComments(q);
    }
    // Check if non-JSX TS file has explicit `=` directly on tag name (`<T = ...>`)
    if (!fullJsxMode && content[q] === '=') return -1;

    const tokCheckpoint = tokens.length;
    const attrCheckpoint = jsxAttrs.length;
    const extraStrCheckpoint = extraStrings.length;
    let sawJsxAttr = false;
    let selfClosing = false;
    let closedTag = false;

    while (q < len) {
      q = skipWsAndComments(q);
      if (q >= len) break;
      if (content[q] === '/' && content[q + 1] === '>') {
        selfClosing = true;
        closedTag = true;
        q += 2;
        break;
      }
      if (content[q] === '>') {
        closedTag = true;
        q += 1;
        break;
      }
      if (content[q] === '{') {
        const res = scanBraceExpr(q);
        sawJsxAttr = true;
        q = res.nextPos;
        continue;
      }
      if (/[A-Za-z_$]/.test(content[q])) {
        const attrStart = q;
        while (q < len && /[A-Za-z0-9_$-]/.test(content[q])) q++;
        if (content[q] === ':' && /[A-Za-z_$]/.test(content[q + 1] || '')) {
          q++;
          while (q < len && /[A-Za-z0-9_$-]/.test(content[q])) q++;
        }
        const attrName = content.slice(attrStart, q).toLowerCase();
        q = skipWsAndComments(q);
        if (content[q] === '=') {
          q = skipWsAndComments(q + 1);
          if (content[q] === "'" || content[q] === '"') {
            const str = readQuotedString(content, q);
            // JSX 直接书写的属性值中的反斜杠是原文，不是 JS 字符串转义。
            const raw = content.slice(q + 1, str.end - 1);
            if (raw !== str.value) extraStrings.push({ value: raw, index: q });
            sawJsxAttr = true;
            if (JSX_MEDIA_ATTRS.has(attrName)) {
              jsxAttrs.push({ type: 'static', value: str.value, index: attrStart });
            } else {
              extraStrings.push({ value: str.value, index: attrStart });
            }
            q = str.end;
          } else if (content[q] === '{') {
            const res = scanBraceExpr(q);
            sawJsxAttr = true;
            if (JSX_MEDIA_ATTRS.has(attrName)) {
              const inner = res.innerTokens;
              if (inner.length === 1 && inner[0].type === 'string' && !inner[0].hasInterpolation) {
                jsxAttrs.push({ type: 'expr-string', value: inner[0].value, index: attrStart });
              } else if (inner.length >= 3 && inner[0].type === 'word' && inner[0].value === 'staticFile' &&
                         inner[1].type === 'punct' && inner[1].value === '(') {
                let parenDepth = 1;
                let k = 2;
                while (k < inner.length && parenDepth > 0) {
                  if (inner[k].type === 'punct' && inner[k].value === '(') parenDepth++;
                  else if (inner[k].type === 'punct' && inner[k].value === ')') parenDepth--;
                  k++;
                }
                if (parenDepth === 0 && k === inner.length) {
                  jsxAttrs.push({ type: 'expr-static-file', index: attrStart });
                } else {
                  jsxAttrs.push({ type: 'expr-computed', index: attrStart });
                }
              } else {
                jsxAttrs.push({ type: 'expr-computed', index: attrStart });
              }
            }
            q = res.nextPos;
          } else {
            tokens.length = tokCheckpoint;
            jsxAttrs.length = attrCheckpoint;
            extraStrings.length = extraStrCheckpoint;
            return -1;
          }
        }
        continue;
      }
      tokens.length = tokCheckpoint;
      jsxAttrs.length = attrCheckpoint;
      extraStrings.length = extraStrCheckpoint;
      return -1;
    }

    if (!closedTag || (!fullJsxMode && !selfClosing && !sawJsxAttr)) {
      tokens.length = tokCheckpoint;
      jsxAttrs.length = attrCheckpoint;
      extraStrings.length = extraStrCheckpoint;
      return -1;
    }
    if (selfClosing) return q;
    return scanJsxChildren(q);
  };

  const scanJsxChildren = (startPos) => {
    let p = startPos;
    while (p < len) {
      const ch = content[p];
      if (ch === '{') {
        const res = scanBraceExpr(p);
        p = res.nextPos;
        continue;
      }
      if (ch === '<') {
        if (content[p + 1] === '/') {
          let closeEnd = p + 2;
          while (closeEnd < len && content[closeEnd] !== '>') closeEnd++;
          return Math.min(len, closeEnd + 1);
        }
        const nestedEnd = tryScanJsxElement(p);
        if (nestedEnd > p) { p = nestedEnd; continue; }
      }
      const textStart = p++;
      while (p < len && content[p] !== '<' && content[p] !== '{') p++;
      extraStrings.push({ value: content.slice(textStart, p), index: textStart });
    }
    return p;
  };

  function scanJsRange(startPos, opts = {}) {
    let i = startPos;
    let braceDepth = opts.stopOnBraceDepthZero ? 1 : 0;
    const tplStack = [];
    while (i < len) {
      const ch = content[i];
      const next = content[i + 1];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '/' && (next === '/' || next === '*')) {
        i = skipWsAndComments(i);
        continue;
      }
      if (ch === "'" || ch === '"') {
        const str = readQuotedString(content, i);
        tokens.push({ type: 'string', value: str.value, quote: str.quote, hasInterpolation: false, index: i });
        i = str.end;
        continue;
      }
      if (ch === '`') {
        const seg = readTemplateSegment(content, i + 1);
        // 标签可能经别名或成员访问调用，除了转义后的值还要检查原始模板片段。
        const tag = tokens[tokens.length - 1];
        const tagged = tag?.type === 'word' || tag?.value === ']' || tag?.value === ')';
        if (tagged) extraStrings.push({ value: content.slice(i + 1, seg.end - (seg.hasInterp ? 2 : 1)), index: i });
        if (!seg.hasInterp) {
          tokens.push({ type: 'string', value: seg.text, quote: '`', hasInterpolation: false, index: i });
          i = seg.end;
        } else {
          if (seg.text) extraStrings.push({ value: seg.text, index: i });
          tokens.push({ type: 'template_open', index: i });
          tplStack.push({ braceDepth: 1, tagged });
          i = seg.end;
        }
        continue;
      }
      if (tplStack.length > 0) {
        const top = tplStack[tplStack.length - 1];
        if (ch === '{') {
          top.braceDepth++;
          tokens.push({ type: 'punct', value: '{', index: i });
          i++;
          continue;
        }
        if (ch === '}') {
          top.braceDepth--;
          if (top.braceDepth === 0) {
            const seg = readTemplateSegment(content, i + 1);
            if (top.tagged) extraStrings.push({ value: content.slice(i + 1, seg.end - (seg.hasInterp ? 2 : 1)), index: i + 1 });
            if (seg.text) extraStrings.push({ value: seg.text, index: i + 1 });
            if (seg.hasInterp) {
              top.braceDepth = 1;
              i = seg.end;
            } else {
              tplStack.pop();
              tokens.push({ type: 'template_close', index: Math.max(i, seg.end - 1) });
              i = seg.end;
            }
            continue;
          }
          tokens.push({ type: 'punct', value: '}', index: i });
          i++;
          continue;
        }
      }
      if (opts.stopOnBraceDepthZero && tplStack.length === 0) {
        if (ch === '{') braceDepth++;
        else if (ch === '}') {
          braceDepth--;
          tokens.push({ type: 'punct', value: '}', index: i });
          i++;
          if (braceDepth === 0) return i;
          continue;
        }
      }
      const prevTok = tokens[tokens.length - 1];
      const prevPrevTok = tokens[tokens.length - 2];
      if (ch === '/' && next !== '>' && canPrecedeRegexOrJsx(prevTok, prevPrevTok)) {
        const rxEnd = tryScanRegexLiteral(content, i);
        if (rxEnd > i) {
          tokens.push({ type: 'regex', value: content.slice(i, rxEnd), index: i });
          i = rxEnd;
          continue;
        }
      }
      if (ch === '<' && canPrecedeRegexOrJsx(prevTok, prevPrevTok)) {
        const jsxEnd = tryScanJsxElement(i);
        if (jsxEnd > i) {
          tokens.push({ type: 'jsx', index: i });
          i = jsxEnd;
          continue;
        }
      }
      if (/[A-Za-z_$]/.test(ch)) {
        const start = i;
        i++;
        while (i < len && /[A-Za-z0-9_$]/.test(content[i])) i++;
        tokens.push({ type: 'word', value: content.slice(start, i), index: start });
        continue;
      }
      if (/[0-9]/.test(ch)) {
        const start = i;
        while (i < len && /[0-9A-Za-z_.]/.test(content[i])) i++;
        tokens.push({ type: 'number', value: content.slice(start, i), index: start });
        continue;
      }
      if (ch === '=' && next === '>') { tokens.push({ type: 'punct', value: '=>', index: i }); i += 2; continue; }
      if (ch === '.' && next === '.' && content[i + 2] === '.') { tokens.push({ type: 'punct', value: '...', index: i }); i += 3; continue; }
      if ((ch === '&' && next === '&') || (ch === '|' && next === '|') || (ch === '?' && next === '?')) {
        tokens.push({ type: 'punct', value: ch + next, index: i }); i += 2; continue;
      }
      tokens.push({ type: 'punct', value: ch, index: i });
      i++;
    }
    return i;
  }

  pos = scanJsRange(0);
  void pos;
  return { tokens, jsxAttrs, extraStrings };
}
function scanCssForRefs(source) {
  const refs = [];
  const len = source.length;
  let i = 0;
  const matchBoundary = (pos) => pos === 0 || /[\s;{}]/.test(source[pos - 1]);
  const readCssUrlArg = (afterOpenParen) => {
    let p = afterOpenParen;
    while (p < len && /\s/.test(source[p])) p++;
    if (p >= len) return null;
    if (source[p] === "'" || source[p] === '"') {
      const str = readQuotedString(source, p);
      let q = str.end;
      while (q < len && /\s/.test(source[q])) q++;
      if (source[q] === ')') return { value: str.value, end: q + 1 };
      return null;
    }
    const start = p;
    while (p < len && !/['")\s]/.test(source[p])) p++;
    const raw = source.slice(start, p);
    while (p < len && /\s/.test(source[p])) p++;
    if (raw && source[p] === ')') return { value: raw, end: p + 1 };
    return null;
  };
  while (i < len) {
    const ch = source[i];
    if (ch === "'" || ch === '"') {
      const str = readQuotedString(source, i);
      i = str.end;
      continue;
    }
    if (ch === '@' && matchBoundary(i) && /^@import\b/i.test(source.slice(i))) {
      const impStart = i;
      let p = i + 7;
      while (p < len && /\s/.test(source[p])) p++;
      if (/^url\s*\(/i.test(source.slice(p))) {
        const parenOffset = source.indexOf('(', p);
        const arg = readCssUrlArg(parenOffset + 1);
        if (arg) { refs.push({ index: impStart, value: arg.value }); i = arg.end; continue; }
      } else if (source[p] === "'" || source[p] === '"') {
        const str = readQuotedString(source, p);
        refs.push({ index: impStart, value: str.value });
        i = str.end;
        continue;
      }
    }
    if ((ch === 'u' || ch === 'U') && (i === 0 || !/[A-Za-z0-9_-]/.test(source[i - 1])) && /^url\s*\(/i.test(source.slice(i))) {
      const urlStart = i;
      const parenOffset = source.indexOf('(', i);
      const arg = readCssUrlArg(parenOffset + 1);
      if (arg) { refs.push({ index: urlStart, value: arg.value }); i = arg.end; continue; }
    }
    i++;
  }
  return refs;
}
function extractMtlTexturePath(rawArgs) {
  let rest = String(rawArgs ?? '').replace(/\s+#.*$/, '').trim();
  if (!rest) return { kind: 'empty', value: '' };
  const nextTok = () => {
    const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(rest);
    if (!m) return null;
    rest = (m[2] ?? '').trimStart();
    return m[1];
  };
  const peekTok = () => (/^(\S+)/.exec(rest)?.[1] ?? '');
  const oneArgOpts = new Set(['-blendu', '-blendv', '-clamp', '-cc', '-bm', '-boost', '-texres', '-imfchan', '-type', '-resolution']);
  const threeNumOpts = new Set(['-o', '-s', '-t']);
  const numRe = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
  while (rest.startsWith('-')) {
    const flag = nextTok().toLowerCase();
    if (flag === '-mm') {
      if (!numRe.test(peekTok())) return { kind: 'optioned', value: rawArgs };
      nextTok();
      if (!numRe.test(peekTok())) return { kind: 'optioned', value: rawArgs };
      nextTok();
    } else if (oneArgOpts.has(flag)) {
      if (!nextTok()) return { kind: 'optioned', value: rawArgs };
    } else if (threeNumOpts.has(flag)) {
      let consumed = 0;
      while (consumed < 3 && numRe.test(peekTok())) {
        nextTok();
        consumed++;
      }
      if (consumed === 0) return { kind: 'optioned', value: rawArgs };
    } else {
      return { kind: 'optioned', value: rawArgs };
    }
  }
  rest = rest.trim();
  if (!rest || rest.startsWith('-')) return { kind: 'optioned', value: rawArgs };
  return { kind: 'path', value: rest };
}
function isPlaceholderPathHit(fullStr, matchStart, hit) {
  // 路径匹配止于 “<”。仅豁免独立的示例目录段，不能把文件名后的 HTML 标签当成占位符。
  return /[\\/]$/.test(hit) &&
    /^<(?:user(?:name)?|dir|project|root|folder|path|workspace)>(?=[\\/]|\s|$)/i.test(fullStr.slice(matchStart + hit.length));
}

function detectEmbeddedLocalPath(rawStr) {
  if (typeof rawStr !== 'string') return null;
  // 仅跳过链接本身，继续检查同一段说明文字中的其他路径。
  const s = rawStr.replace(/\b(?:https?:\/\/|blob:|mailto:|tel:|data:[^,\s"'`<>\\:]*,)[^\s"'`<>\\,;|，。；：、！？“”‘’（）【】]+/gi, ' ').trim();
  if (!s) return null;
  // 1) file:// 本地文件 URI（须后接真实路径，排除空协议前缀模板 "file:///" 与自身含占位符的示例）
  for (const m of s.matchAll(/\bfile:\/\/(?:\/[A-Za-z]:[\\/][^\s"'`<>|*?]+|[A-Za-z]:[\\/][^\s"'`<>|*?]+|\/[^/\s"'`<>|*?][^\s"'`<>|*?]*|[A-Za-z0-9._-]{2,}\/[^\s"'`<>|*?]+)/gi)) {
    const hit = m[0];
    if (!isPlaceholderPathHit(s, m.index ?? 0, hit)) return 'embedded-local-absolute-path';
  }
  // 2) 排除标识符、网址路径内部的盘符形状，保留中英文标点和标签后的路径。
  for (const m of s.matchAll(/(?<![\w./\\-])([A-Za-z]:[\\/][^\s"'`<>|*?]+)/g)) {
    const hit = m[1];
    if (!/^[A-Za-z]:\/\//i.test(hit) && !isPlaceholderPathHit(s, m.index, hit)) {
      return 'embedded-local-absolute-path';
    }
  }
  // 3) 单字符主机名要求共享名后还有路径，避免把连续正则转义误判为共享文件。
  for (const m of s.matchAll(/(?<![\w./\\-])\\\\[\p{L}\p{N}._-](?:[\p{L}\p{N}._-]+|(?=\\[^\s"'`<>|*?\\]+\\))\\[^\s"'`<>|*?\\]+/gu)) {
    if (!isPlaceholderPathHit(s, m.index, m[0])) return 'embedded-unc-share-path';
  }
  // 4) 不可移植的本机挂载绝对路径
  for (const m of s.matchAll(/(?<![\w./\\-])\/(?:(?:Volumes|Users|home)\/[^/\s"'`<>]+|mnt\/[a-zA-Z]\/[^\s"'`<>]+)/g)) {
    if (!isPlaceholderPathHit(s, m.index, m[0])) return 'embedded-local-absolute-path';
  }
  return null;
}

// 只识别时间线中直接声明的镜头和图片对象，不执行用户代码。记录键的位置，
// 避免带引号的 "src" 再被通用媒体扫描按 timeline.ts 所在目录解析一次。
function sceneVisualKeys(tokens) {
  const keys = new Set();
  const stack = [];
  let declaration = false;
  let arrayStart = -1;
  let visualStart = -1;
  let visualKey = -1;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const prev = tokens[i - 1];
    const parent = stack[stack.length - 1];
    if (!stack.length && tok.type === 'word' && tok.value === 'SCENES' &&
        prev?.type === 'word' && ['const', 'let', 'var'].includes(prev.value)) declaration = true;
    if (tok.type === 'punct') {
      if (declaration && (tok.value === '=' || tok.value === ';')) {
        declaration = false;
        if (tok.value === '=') {
          arrayStart = i + 1;
          while (tokens[arrayStart]?.type === 'punct' && tokens[arrayStart].value === '(') arrayStart++;
        }
      }
      if (tok.value === '[' && i === arrayStart) stack.push('scenes');
      else if (stack.length && tok.value === '{' && parent === 'scenes') stack.push('scene');
      else if (stack.length && tok.value === '{' && i === visualStart) stack.push('visual');
      else if (stack.length && ['(', '[', '{'].includes(tok.value)) stack.push('nested');
      else if (stack.length && [')', ']', '}'].includes(tok.value)) stack.pop();
      continue;
    }
    if (!((parent === 'scene' && tok.value === 'visual') || (parent === 'visual' && tok.value === 'src'))) continue;
    if (prev?.type !== 'punct' || !['{', ','].includes(prev.value) ||
        tokens[i + 1]?.type !== 'punct' || tokens[i + 1].value !== ':') continue;
    // 若对象只包含展开或简写，保留 visual 作为待人工核查的动态引用。
    keys.add(i);
    if (parent === 'visual') keys.delete(visualKey);
    else {
      visualKey = i;
      visualStart = i + 2;
      while (tokens[visualStart]?.type === 'punct' && tokens[visualStart].value === '(') visualStart++;
    }
  }
  return keys;
}

function scanRefs(root, packed) {
  const unresolved = new Map();
  const notes = new Map();
  const converted = (value) => value.replace(/\\/g, '/');
  const assetLiteral = /\.(?:png|jpe?g|webp|avif|gif|svg|mp[34]|mov|webm|wav|m4a|flac|ogg|opus|woff2?|ttf|otf|glb|gltf|obj|mtl|bin|geojson|json|css|[cm]?[jt]sx?)(?:[?#]|$)/i;
  const publicBased = /^(?:\/|(?:audio|assets|media|fonts|images|video|videos|sounds)\/)/i;
  function location(file, content, at) { return { file, line: content.slice(0, at).split('\n').length }; }
  function note(where, reason) { notes.set(where.file + ':' + where.line + ':' + reason, { ...where, reason }); }
  function problem(where, reference, reason) {
    unresolved.set(where.file + ':' + where.line + ':' + reason + ':' + reference, { ...where, reference, reason });
  }
  function denial(rel) {
    const parts = rel.split('/');
    for (let i = parts.length; i > 0; --i) {
      const key = parts.slice(0, i).join('/');
      if (packed.denied.has(key)) return packed.denied.get(key);
    }
    return null;
  }
  function check(where, raw, type, opts = {}) {
    const literal = raw.trim();
    if (!literal || /^(?:data:|blob:|#)/i.test(literal)) return;
    if (/^(?:https?:)?\/\//i.test(literal)) { note(where, 'remote-asset-not-downloaded'); return; }
    if (/\$\{/.test(literal)) { note(where, 'computed-reference'); return; }
    if (/^(?:[a-z]:[\\/]|[\\/]{2}|file:)/i.test(literal)) { problem(where, '[absolute path omitted]', 'non-portable-absolute-path'); return; }
    if (type === 'local-dependency' && /^(?:~(?:[\\/]|$)|\/)/.test(literal)) {
      problem(where, '[absolute or home path omitted]', 'non-portable-absolute-path');
      return;
    }
    let value;
    if (opts.rawFs) {
      value = converted(literal);
    } else {
      const stripped = literal.split(/[?#]/)[0];
      try { value = converted(decodeURIComponent(stripped)); } catch { value = converted(stripped); }
    }
    if (!value) return;
    if (type === 'import' && !/^\.{1,2}\//.test(value)) {
      if (/^(?:@\/|~\/|#)/.test(value)) note(where, 'alias-import-not-resolved');
      return;
    }
    if (/^\/(?:Users|home|mnt\/|Volumes|tmp|var|etc|private\/var)\//i.test(value)) {
      problem(where, '[absolute path omitted]', 'non-portable-absolute-path');
      return;
    }
    const isPublicTarget = type !== 'local-dependency' &&
      (type === 'public' || value.startsWith('/') || (type === 'media' && publicBased.test(value)));
    if (isPublicTarget) {
      const normPub = path.posix.normalize('public/' + value.replace(/^\/+/, ''));
      if (normPub === 'public' || !normPub.startsWith('public/')) {
        problem(where, value, 'outside-public');
        return;
      }
    }
    const baseRel = path.posix.dirname(where.file);
    const candidate = isPublicTarget ?
      path.posix.normalize('public/' + value.replace(/^\/+/, '')) :
      path.posix.normalize(path.posix.join(baseRel, value));
    if (!within(root, path.resolve(root, candidate))) { problem(where, '[outside-project path omitted]', 'outside-project'); return; }
    const candidates = [candidate];
    if (type === 'import') {
      if (/\.(?:mjs|cjs|js|jsx)$/i.test(candidate)) {
        const variants = { js: ['ts', 'tsx'], jsx: ['tsx'], mjs: ['mts'], cjs: ['cts'] };
        for (const suffix of variants[ext(candidate)] || []) candidates.push(candidate.slice(0, candidate.lastIndexOf('.') + 1) + suffix);
      }
      const candExt = ext(candidate);
      if (!candExt || !KNOWN_IMPORT_EXTENSIONS.has(candExt)) {
        for (const suffix of IMPORT_EXTENSIONS) candidates.push(candidate + suffix, candidate + '/index' + suffix);
      }
    }
    if (type === 'local-dependency') candidates.push(candidate + '/package.json');
    if (candidates.some((name) => packed.files.has(name))) return;
    const block = candidates.map(denial).find(Boolean);
    const present = !block && candidates.some((name) => stat(path.join(root, name))?.isFile());
    const sensitive = candidate.split('/').some((part) => PRIVATE_NAME.test(part)) || ['private-name', 'possible-embedded-secret', 'embedded-private-absolute-path'].includes(block);
    problem(where, sensitive ? '[private path omitted]' : candidate, block || (present ? 'not-in-package' : 'missing'));
  }
  const bundledTools = new Set([
    'scripts/qa-gate-runner.mjs', 'scripts/qa-stills-template.mjs',
    'scripts/project-pack.mjs', 'scripts/render-variants.mjs', 'scripts/jianying-pack.mjs',
    'scripts/content-audit.cjs',
    'scripts/review-studio.mjs', 'scripts/batch-review.mjs', 'scripts/layout-audit.mjs', 'scripts/render-diagnostics.mjs',
    'scripts/incremental-render.mjs', 'scripts/production.mjs',
    'scripts/focus-studio.mjs', 'scripts/focus-board.mjs', 'scripts/bundle-cache.mjs',
  ]);
  // v3.29.1 脚手架有两份工具内含固定的路径示例。只有原版完整文件可以豁免。
  const legacyExamples = new Map([
    ['scripts/project-pack.mjs', 'adc6984a66150ac2cfb76bbe440c90e8289496157f5efb970ed2db4dd9d8d0cd'],
    ['scripts/qa-gate-runner.mjs', 'd8362dd46fdf467afd4d4cf4e80cabda542c79217efd310052de061362bd89fb'],
  ]);
  for (const [file, content] of packed.textCandidates) {
    if (legacyExamples.has(file) && packed.files.get(file)?.sha256 === legacyExamples.get(file)) continue;
    // 交付的是原文件。解析对象会丢弃注释和重复键，先逐个检查原始字符串与注释。
    if (/\.(?:jsonc?|gltf|geojson)$/i.test(file)) {
      for (const match of content.matchAll(/"(?:\\.|[^"\\\r\n])*"|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g)) {
        let value = match[0];
        if (value.startsWith('"')) {
          try { value = JSON.parse(value); } catch { /* 非标准 JSON 按原文检查 */ }
        }
        const kind = detectEmbeddedLocalPath(value);
        if (kind) problem(location(file, content, match.index), '[absolute path omitted]', kind);
      }
    }
    const isRootLock = /^package-lock\.json$/i.test(file);
    if (isRootLock || file === 'package.json' || file.endsWith('/package.json')) {
      let pkg;
      try {
        pkg = JSON.parse(content.replace(/^\uFEFF/, ''));
      } catch {
        problem({ file, line: 1 }, file, 'invalid-json');
        continue;
      }
      if (isRootLock) continue; // 锁文件需检查本地路径，但依赖元数据不作为工程素材引用。
      const pkgDirRel = path.posix.dirname(file);
      const searchCursor = new Map();
      const locForValue = (val) => {
        const needle = JSON.stringify(val);
        const startAt = searchCursor.get(needle) ?? 0;
        const found = content.indexOf(needle, startAt);
        if (found >= 0) searchCursor.set(needle, found + needle.length);
        return location(file, content, Math.max(0, found));
      };
      for (const dep of collectPackageDepEntries(pkg, pkgDirRel, root)) {
        const where = locForValue(dep.rawValue);
        if (dep.kind === 'local') check(where, dep.raw, 'local-dependency');
        else if (dep.kind === 'workspace') note(where, 'workspace-dependency-not-verifiable-in-single-project-package');
      }
      if (file !== 'package.json' && pkg && typeof pkg === 'object' && !Array.isArray(pkg)) {
        const entryTargets = [];
        for (const field of ['main', 'module']) {
          if (typeof pkg[field] === 'string' && pkg[field].trim()) entryTargets.push(pkg[field].trim());
        }
        if (typeof pkg.browser === 'string' && pkg.browser.trim()) {
          entryTargets.push(pkg.browser.trim());
        } else if (pkg.browser && typeof pkg.browser === 'object' && !Array.isArray(pkg.browser)) {
          for (const v of Object.values(pkg.browser)) {
            if (typeof v === 'string' && v.trim()) entryTargets.push(v.trim());
          }
        }
        if (typeof pkg.bin === 'string' && pkg.bin.trim()) {
          entryTargets.push(pkg.bin.trim());
        } else if (pkg.bin && typeof pkg.bin === 'object' && !Array.isArray(pkg.bin)) {
          for (const v of Object.values(pkg.bin)) {
            if (typeof v === 'string' && v.trim()) entryTargets.push(v.trim());
          }
        }
        const collectExportLeaves = (node) => {
          if (typeof node === 'string') { if (node.trim()) entryTargets.push(node.trim()); return; }
          if (Array.isArray(node)) { for (const item of node) collectExportLeaves(item); return; }
          if (node && typeof node === 'object') { for (const item of Object.values(node)) collectExportLeaves(item); }
        };
        if (pkg.exports) collectExportLeaves(pkg.exports);
        for (const ep of entryTargets) {
          if (!ep || ep.includes('*') || ep.startsWith('#') || /^(?:https?:)?\/\//i.test(ep)) continue;
          const relSpec = /^(?:\.\.?[\\/]|\/|~(?:[\\/]|$)|[a-z]:[\\/])/i.test(ep) ? ep : './' + ep;
          check(locForValue(ep), relSpec, 'import');
        }
      }
      continue;
    }
    const suffix = ext(file);
    if (!/^(?:js|jsx|mjs|cjs|ts|tsx|mts|cts|css|scss|sass|less|html|htm|svg|gltf|geojson|json|jsonc|mtl)$/.test(suffix)) continue;
    const isJsLike = /^(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/.test(suffix);
    const isCssLike = /^(?:css|scss|sass|less)$/.test(suffix);
    const isMarkupLike = /^(?:html|htm|svg)$/.test(suffix);
    const isJsonLike = /^(?:gltf|geojson|json|jsonc)$/.test(suffix);
    if (isJsLike) {
      const isTool = bundledTools.has(file);
      const { tokens, jsxAttrs, extraStrings } = tokenizeAndAnalyzeJs(content, suffix);
      const visualKeys = file === 'src/data/timeline.ts' ? sceneVisualKeys(tokens) : null;
      const locAt = (idx) => location(file, content, idx);
      for (const extra of extraStrings) {
        const extraKind = detectEmbeddedLocalPath(extra.value);
        if (extraKind) problem(locAt(extra.index), '[absolute path omitted]', extraKind);
      }
      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (tok.type === 'string' && !tok.hasInterpolation) {
          const pathKind = detectEmbeddedLocalPath(tok.value);
          if (pathKind) {
            problem(locAt(tok.index), '[absolute path omitted]', pathKind);
          }
        }
        // 工具自测里的媒体引用无需打包，但工具文件本身仍须检查路径。
        if (isTool) continue;
        const prevIsDot = i > 0 && tokens[i - 1].type === 'punct' && tokens[i - 1].value === '.';
        const prevIsDecl = i > 0 && tokens[i - 1].type === 'word' && (tokens[i - 1].value === 'function' || tokens[i - 1].value === 'class');
        if (tok.type === 'word' && tok.value === 'import' && !prevIsDot) {
          const next = tokens[i + 1];
          if (next?.type === 'punct' && next.value === '(') {
            const arg = tokens[i + 2];
            const after = tokens[i + 3];
            const after2 = tokens[i + 4];
            if (arg?.type === 'string' && !arg.hasInterpolation &&
                (after?.value === ')' || (after?.value === ',' && (after2?.value === ')' || after2?.value === '{')))) {
              check(locAt(tok.index), arg.value, 'import');
            } else {
              note(locAt(tok.index), 'computed-reference-not-statically-verifiable');
            }
          } else if (next?.type === 'punct' && next.value === '.') {
            // import.meta
          } else if (next?.type === 'string' && !next.hasInterpolation) {
            check(locAt(tok.index), next.value, 'import');
          } else {
            let brace = 0;
            for (let j = i + 1; j < tokens.length; j++) {
              const t = tokens[j];
              if (brace === 0) {
                if (t.type === 'word' && t.value === 'from' && tokens[j + 1]?.type === 'string' && !tokens[j + 1].hasInterpolation) {
                  check(locAt(tok.index), tokens[j + 1].value, 'import');
                  break;
                }
                if ((t.type === 'punct' && (t.value === ';' || t.value === '=' || t.value === '(' || t.value === ')')) ||
                    (t.type === 'word' && STMT_STOP_WORDS.has(t.value))) {
                  break;
                }
              }
              if (t.type === 'punct') {
                if (t.value === '{') brace++;
                else if (t.value === '}') { if (brace === 0) break; brace--; }
              }
            }
          }
        } else if (tok.type === 'word' && tok.value === 'export' && !prevIsDot) {
          let j = i + 1;
          if (tokens[j]?.type === 'word' && tokens[j].value === 'type') j++;
          if (tokens[j]?.type === 'punct' && tokens[j].value === '*') {
            j++;
            if (tokens[j]?.type === 'word' && tokens[j].value === 'as' && tokens[j + 1]?.type === 'word') j += 2;
            if (tokens[j]?.type === 'word' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'string' && !tokens[j + 1].hasInterpolation) {
              check(locAt(tok.index), tokens[j + 1].value, 'import');
            }
          } else if (tokens[j]?.type === 'punct' && tokens[j].value === '{') {
            let depth = 1;
            j++;
            while (j < tokens.length && depth > 0) {
              if (tokens[j].type === 'punct' && tokens[j].value === '{') depth++;
              else if (tokens[j].type === 'punct' && tokens[j].value === '}') depth--;
              j++;
            }
            if (depth === 0 && tokens[j]?.type === 'word' && tokens[j].value === 'from' &&
                tokens[j + 1]?.type === 'string' && !tokens[j + 1].hasInterpolation) {
              check(locAt(tok.index), tokens[j + 1].value, 'import');
            }
          }
        } else if (tok.type === 'word' && (tok.value === 'staticFile' || tok.value === 'require') && !prevIsDot && !prevIsDecl) {
          if (tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === '(') {
            const kind = tok.value === 'staticFile' ? 'public' : 'import';
            const arg = tokens[i + 2];
            const after = tokens[i + 3];
            const after2 = tokens[i + 4];
            if (arg?.type === 'string' && !arg.hasInterpolation &&
                (after?.value === ')' || (after?.value === ',' && after2?.value === ')'))) {
              check(locAt(tok.index), arg.value, kind);
            } else {
              let pd = 1;
              let k = i + 2;
              while (k < tokens.length && pd > 0) {
                if (tokens[k].type === 'punct' && tokens[k].value === '(') pd++;
                else if (tokens[k].type === 'punct' && tokens[k].value === ')') pd--;
                k++;
              }
              const isMethodDecl = pd === 0 && tokens[k]?.type === 'punct' && tokens[k].value === '{';
              if (!isMethodDecl) note(locAt(tok.index), 'computed-reference-not-statically-verifiable');
            }
          }
        } else if (tok.type === 'word' && tok.value === 'new' && !prevIsDot) {
          if (tokens[i + 1]?.type === 'word' && tokens[i + 1].value === 'URL' && tokens[i + 2]?.type === 'punct' && tokens[i + 2].value === '(') {
            const arg1 = tokens[i + 3];
            if (arg1?.type === 'string' && !arg1.hasInterpolation &&
                tokens[i + 4]?.type === 'punct' && tokens[i + 4].value === ',' &&
                tokens[i + 5]?.type === 'word' && tokens[i + 5].value === 'import' &&
                tokens[i + 6]?.type === 'punct' && tokens[i + 6].value === '.' &&
                tokens[i + 7]?.type === 'word' && tokens[i + 7].value === 'meta' &&
                tokens[i + 8]?.type === 'punct' && tokens[i + 8].value === '.' &&
                tokens[i + 9]?.type === 'word' && tokens[i + 9].value === 'url' &&
                (tokens[i + 10]?.value === ')' || (tokens[i + 10]?.value === ',' && tokens[i + 11]?.value === ')'))) {
              check(locAt(tok.index), arg1.value, 'relative');
            } else if (arg1?.type === 'string' && !arg1.hasInterpolation && tokens[i + 4]?.value === ')') {
              if (/^(?:https?:)?\/\//i.test(arg1.value)) note(locAt(tok.index), 'remote-asset-not-downloaded');
            } else {
              note(locAt(tok.index), 'computed-reference-not-statically-verifiable');
            }
          }
        } else if (visualKeys?.has(i)) {
          let pos = i + 2;
          while (tokens[pos]?.type === 'punct' && tokens[pos].value === '(') pos++;
          let depth = pos - (i + 2);
          const value = tokens[pos++];
          while (pos < tokens.length) {
            if (depth && tokens[pos].type === 'punct' && tokens[pos].value === ')') {
              pos++;
              depth--;
            } else if (tokens[pos].type === 'word' && ['as','satisfies'].includes(tokens[pos].value) &&
                tokens[pos + 1]?.type === 'word') pos += 2;
            else break;
          }
          const after = tokens[pos];
          if (depth || value?.type !== 'string' || after?.type !== 'punct' || ![',', '}'].includes(after.value)) {
            note(locAt(tok.index), 'computed-reference-not-statically-verifiable');
          } else if (/^(?:[a-z]:[\\/]|[\\/]|file:)/i.test(value.value.trim())) {
            problem(locAt(tok.index), '[absolute path omitted]', 'non-portable-absolute-path');
          } else if (!value.value.trim() || value.value !== value.value.trim() || /[\\:#?]/.test(value.value) ||
              value.value.split('/').some((part) => ['', '.', '..'].includes(part))) {
            problem(locAt(tok.index), '[invalid visual path omitted]', 'invalid-visual-path');
          } else {
            check(locAt(tok.index), value.value, 'public', { rawFs: true });
          }
        } else if (tok.type === 'string' && (tok.quote === '"' || tok.quote === "'") && MEDIA_JSON_KEYS.has(tok.value)) {
          const prev = tokens[i - 1];
          if ((!prev || (prev.type === 'punct' && (prev.value === '{' || prev.value === ','))) &&
              tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === ':' &&
              tokens[i + 2]?.type === 'string' && !tokens[i + 2].hasInterpolation) {
            const val = tokens[i + 2].value;
            if (assetLiteral.test(val) || /^(?:https?:)?\/\//i.test(val)) {
              check(locAt(tok.index), val, 'media');
            } else if (val.trim().startsWith('/') || publicBased.test(val.trim())) {
              const normPub = path.posix.normalize('public/' + val.trim().split(/[?#]/)[0].replace(/^\/+/, ''));
              if (normPub === 'public' || !normPub.startsWith('public/')) check(locAt(tok.index), val, 'media');
            }
          }
        }
      }
      if (isTool) continue;
      for (const attr of jsxAttrs) {
        if (attr.type === 'static' || attr.type === 'expr-string') {
          const val = attr.value;
          if (assetLiteral.test(val) || /^(?:https?:)?\/\//i.test(val)) {
            check(locAt(attr.index), val, 'media');
          } else {
            const trimmedVal = val.trim();
            if (trimmedVal.startsWith('/') || publicBased.test(trimmedVal)) {
              const normPub = path.posix.normalize('public/' + trimmedVal.split(/[?#]/)[0].replace(/^\/+/, ''));
              if (normPub === 'public' || !normPub.startsWith('public/')) check(locAt(attr.index), val, 'media');
            }
          }
        } else if (attr.type === 'expr-computed') {
          note(locAt(attr.index), 'computed-reference-not-statically-verifiable');
        }
      }
      continue;
    }
    const source = stripCommentsPreserveLines(content, suffix);
    if (isCssLike) {
      for (const ref of scanCssForRefs(source)) {
        check(location(file, source, ref.index), ref.value, 'relative');
      }
    }
    if (isMarkupLike) {
      for (const match of source.matchAll(/\burl\s*\(\s*(?:['"]([^'"]+)['"]|([^'")\s]+))\s*\)/ig)) {
        const value = match[1] ?? match[2];
        if (value) check(location(file, source, match.index), value, 'relative');
      }
      for (const match of source.matchAll(/\b(?:src|poster|href|xlink:href)\s*=\s*\{?\s*(['"])(.*?)\1/ig)) {
        const value = match[2];
        if (!value) continue;
        if (assetLiteral.test(value) || /^(?:https?:)?\/\//i.test(value)) {
          check(location(file, source, match.index), value, 'media');
        } else {
          const trimmedVal = value.trim();
          if (trimmedVal.startsWith('/') || publicBased.test(trimmedVal)) {
            const normPub = path.posix.normalize('public/' + trimmedVal.split(/[?#]/)[0].replace(/^\/+/, ''));
            if (normPub === 'public' || !normPub.startsWith('public/')) check(location(file, source, match.index), value, 'media');
          }
        }
      }
    }
    if (isJsonLike) {
      let parsedJson;
      let parsedOk = false;
      try {
        parsedJson = JSON.parse(source.replace(/^\uFEFF/, ''));
        parsedOk = true;
      } catch {
        parsedOk = false;
      }
      if (parsedOk) {
        const jsonCursor = new Map();
        const walkJson = (node) => {
          if (typeof node === 'string') {
            const localPathKind = detectEmbeddedLocalPath(node);
            if (localPathKind) {
              const needle = JSON.stringify(node);
              const startAt = jsonCursor.get(needle) ?? 0;
              const found = source.indexOf(needle, startAt);
              if (found >= 0) jsonCursor.set(needle, found + needle.length);
              problem(location(file, source, Math.max(0, found)), '[absolute path omitted]', localPathKind);
            }
            return;
          }
          if (Array.isArray(node)) { for (const item of node) walkJson(item); return; }
          if (!node || typeof node !== 'object') return;
          for (const [k, v] of Object.entries(node)) {
            const keyKind = detectEmbeddedLocalPath(k);
            if (keyKind) {
              const at = Math.max(0, source.indexOf(JSON.stringify(k)));
              problem(location(file, source, at), '[absolute path omitted]', keyKind);
            }
            if (typeof v === 'string') {
              const localPathKind = detectEmbeddedLocalPath(v);
              if (localPathKind) {
                const needle = JSON.stringify(v);
                const startAt = jsonCursor.get(needle) ?? 0;
                const found = source.indexOf(needle, startAt);
                if (found >= 0) jsonCursor.set(needle, found + needle.length);
                problem(location(file, source, Math.max(0, found)), '[absolute path omitted]', localPathKind);
                continue;
              }
            }
            if (typeof v === 'string' && MEDIA_JSON_KEYS.has(k)) {
              const trimmedVal = v.trim();
              const isGltf = suffix === 'gltf';
              let shouldCheck = isGltf || assetLiteral.test(v) || /^(?:https?:)?\/\//i.test(v);
              if (!shouldCheck && (trimmedVal.startsWith('/') || publicBased.test(trimmedVal))) {
                const normPub = path.posix.normalize('public/' + trimmedVal.split(/[?#]/)[0].replace(/^\/+/, ''));
                if (normPub === 'public' || !normPub.startsWith('public/')) shouldCheck = true;
              }
              if (shouldCheck) {
                const needle = JSON.stringify(v);
                const startAt = jsonCursor.get(needle) ?? 0;
                const found = source.indexOf(needle, startAt);
                if (found >= 0) jsonCursor.set(needle, found + needle.length);
                check(location(file, source, Math.max(0, found)), v, isGltf ? 'relative' : 'media');
              }
            } else {
              walkJson(v);
            }
          }
        };
        walkJson(parsedJson);
      } else {
        for (const match of source.matchAll(/"(?:uri|src|poster|file|asset|fontPath|audioPath|videoPath)"\s*:\s*"([^"\r\n]+)"/g)) {
          const value = match[1];
          if (!value) continue;
          if (suffix === 'gltf' || assetLiteral.test(value) || /^(?:https?:)?\/\//i.test(value)) {
            check(location(file, source, match.index), value, suffix === 'gltf' ? 'relative' : 'media');
          }
        }
      }
    }
    if (suffix === 'mtl') {
      for (const match of source.matchAll(/^\s*(?:map_\w+|bump|disp|decal)\s+(.+)$/gim)) {
        const parsedMtl = extractMtlTexturePath(match[1]);
        if (parsedMtl.kind === 'optioned') note(location(file, source, match.index), 'computed-or-optioned-mtl-reference');
        else if (parsedMtl.kind === 'path') check(location(file, source, match.index), parsedMtl.value, 'relative', { rawFs: true });
      }
    }
  }
  if (packed.objHeaderCandidates) {
    for (const [file, mtlLines] of packed.objHeaderCandidates) {
      const objDir = path.posix.dirname(file);
      for (const item of mtlLines) {
        const rawList = item.raw.replace(/\s+#.*$/, '').replace(/^\s*mtllib\s+/i, '').trim();
        if (!rawList) continue;
        const where = { file, line: item.line };
        const directCand = path.posix.normalize(path.posix.join(objDir, converted(rawList)));
        const directExists = packed.files.has(directCand) || stat(path.join(root, directCand))?.isFile();
        const tokens = directExists ? [rawList] : rawList.split(/\s+/).filter(Boolean);
        for (const tok of tokens) check(where, tok, 'relative', { rawFs: true });
      }
    }
  }
  if (packed.glbUriCandidates) {
    for (const [file, uris] of packed.glbUriCandidates) {
      const where = { file, line: 1 };
      for (const uri of uris) {
        check(where, uri, 'relative');
      }
    }
  }
  return { unresolved: [...unresolved.values()], uncertain: [...notes.values()] };
}
function checkVerificationRoot(dir) {
  const abs = path.resolve(dir);
  const st = stat(abs);
  if (!st?.isDirectory() || st.isSymbolicLink()) throw new Error('Verification directory is missing or is a link.');
  return fs.realpathSync(abs);
}
function countPrivacyBlocks(counts) {
  return [
    'possible-embedded-secret',
    'embedded-private-absolute-path',
    'embedded-local-absolute-path',
    'embedded-unc-share-path',
    'non-portable-absolute-path',
    'text-too-large-to-check',
    'non-text-content',
    'invalid-glb',
  ].reduce((n, k) => n + (counts[k] || 0), 0);
}

function verify(dir, opts = {}) {
  const allowInstalled = Boolean(opts['--allow-installed']);
  const requireComplete = Boolean(opts['--require-complete']);
  const root = checkVerificationRoot(dir);
  const mf = path.join(root, MANIFEST);
  const mfStat = stat(mf);
  if (!mfStat?.isFile() || mfStat.isSymbolicLink() || !within(root, fs.realpathSync(mf))) {
    throw new Error('Missing project package manifest.');
  }
  const manifest = JSON.parse(fs.readFileSync(mf, 'utf8').replace(/^\uFEFF/, ''));
  if (manifest?.schemaVersion !== 1 || !['no-known-blockers', 'partial'].includes(manifest.status) ||
      !Array.isArray(manifest.files) || !Array.isArray(manifest.unresolved)) throw new Error('Invalid project package manifest.');
  if (manifest.files.length === 0) throw new Error('Project package manifest contains no files.');
  const { excludedCounts = {} } = manifest;
  if (!excludedCounts || typeof excludedCounts !== 'object' || Array.isArray(excludedCounts) ||
      Object.values(excludedCounts).some((n) => !Number.isSafeInteger(n) || n < 0)) {
    throw new Error('Invalid project package excludedCounts.');
  }
  if (manifest.status === 'no-known-blockers' && countPrivacyBlocks(excludedCounts)) {
    throw new Error('Project package status contradicts withheld files in excludedCounts.');
  }
  const errors = [];
  const visited = new Set();
  const expectedFiles = new Set();
  for (const entry of manifest.files) {
    const name = entry?.path;
    if (typeof name !== 'string' || !name || name.split('/').some((piece) => !piece || piece === '..' || piece === '.' || !lexicalSafe(piece) || piece.includes('\\'))) throw new Error('Invalid manifest file path.');
    if (visited.has(name.toLowerCase()) || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256) || !Number.isInteger(entry.bytes) || entry.bytes < 0) {
      throw new Error('Invalid or duplicate file record.');
    }
    visited.add(name.toLowerCase());
    expectedFiles.add(name);
    const dest = path.resolve(root, name);
    const ancestors = name.split('/').slice(0, -1);
    let ancestor = root;
    let invalidAncestor = false;
    for (const part of ancestors) {
      ancestor = path.join(ancestor, part);
      const st = stat(ancestor);
      if (!st?.isDirectory() || st.isSymbolicLink()) { invalidAncestor = true; break; }
    }
    const fileStat = invalidAncestor ? null : stat(dest);
    if (!fileStat?.isFile() || fileStat.isSymbolicLink() || !within(root, fs.realpathSync(dest)) ||
        fileStat.size !== entry.bytes || sha256(dest) !== entry.sha256) errors.push(name);
  }
  if (!expectedFiles.has('package.json') || ![...expectedFiles].some((f) => /^src\/.+\.[cm]?[jt]sx?$/i.test(f))) {
    throw new Error('Project package manifest is missing required project entries (package.json and src/* source file).');
  }
  const unexpected = [];
  const skippedInstalled = [];
  const postInstallRootLocks = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']);
  function walkActual(currentDir, parentRel = '') {
    let entries;
    try { entries = fs.readdirSync(currentDir).sort(); } catch { unexpected.push(parentRel || '.'); return false; }
    let matchedAny = false;
    for (const name of entries) {
      const rel = parentRel ? parentRel + '/' + name : name;
      const abs = path.join(currentDir, name);
      const st = stat(abs);
      if (!st) { unexpected.push(rel); continue; }
      if (allowInstalled && name === 'node_modules' && !st.isSymbolicLink() && st.isDirectory()) {
        // Installed dependency tree may contain links to local packages when --allow-installed is set.
        skippedInstalled.push(rel + '/');
        continue;
      }
      if (st.isSymbolicLink()) { unexpected.push(rel + ' (symlink)'); continue; }
      if (!within(root, fs.realpathSync(abs))) { unexpected.push(rel + ' (outside-project)'); continue; }
      if (allowInstalled && parentRel === '' && st.isFile() && postInstallRootLocks.has(name.toLowerCase()) && !visited.has(rel.toLowerCase())) {
        // Package managers may generate a root lockfile when the packed project did not ship one.
        skippedInstalled.push(rel);
        continue;
      }
      if (st.isDirectory()) {
        const childMatched = walkActual(abs, rel);
        if (childMatched) matchedAny = true;
        else unexpected.push(rel + '/');
        continue;
      }
      if (st.isFile()) {
        if (rel === MANIFEST || expectedFiles.has(rel)) matchedAny = true;
        else unexpected.push(rel);
        continue;
      }
      unexpected.push(rel);
    }
    return matchedAny;
  }
  walkActual(root);
  if (errors.length || unexpected.length) {
    for (const name of errors) console.error('[FAIL] missing or changed: ' + name);
    for (const name of unexpected) console.error('[FAIL] unexpected entry not in manifest: ' + name);
    return 1;
  }
  const isPartial = manifest.status === 'partial' || manifest.unresolved.length > 0;
  // 旧工程包的文件摘要可能一致，但旧清单并未检查时间线里的镜头图片。
  const timeline = 'src/data/timeline.ts';
  if (requireComplete && !isPartial && expectedFiles.has(timeline)) {
    const file = path.join(root, timeline);
    if (stat(file).size > 12 * 1024 * 1024) throw new Error('Timeline exceeds the project text scan limit.');
    const refs = scanRefs(root, {
      files: expectedFiles, denied: new Map(), textCandidates: new Map([[timeline, fs.readFileSync(file, 'utf8')]]),
    });
    if (refs.unresolved.length) {
      console.error('[FAIL] Timeline has unresolved references; rejected by --require-complete.');
      return 1;
    }
  }
  const packageStatus = isPartial ? 'partial' : 'complete';
  if (!isPartial || !requireComplete) {
    console.log('PROJECT_PACK_VERIFY_OK=1 files=' + visited.size + ' unresolved=' + manifest.unresolved.length + ' mode=' + (allowInstalled ? 'allow-installed' : 'strict') + ' packageStatus=' + packageStatus);
  }
  if (isPartial) {
    console.warn('[WARN] Package files match manifest hashes, but this is a PARTIAL package (status=' + packageStatus + ', unresolved=' + manifest.unresolved.length + '). Resolve missing/blocked items before installing dependencies:');
    for (const item of manifest.unresolved.slice(0, 12)) {
      console.warn('  - ' + (item?.file || '?') + ':' + (item?.line || '?') + ' (' + (item?.reason || 'unresolved') + ')');
    }
    if (manifest.unresolved.length > 12) {
      console.warn('  ... and ' + (manifest.unresolved.length - 12) + ' more unresolved item(s) in ' + MANIFEST);
    }
    if (requireComplete) {
      console.error('[FAIL] Package is partial (unresolved=' + manifest.unresolved.length + '); rejected by --require-complete.');
      return 1;
    }
  } else if (!allowInstalled) {
    console.log('Strict pre-install verification passed. Install dependencies now; to re-verify after install, pass --allow-installed.');
  } else if (skippedInstalled.length) {
    console.log('Post-install verification skipped generated dependency entries: ' + skippedInstalled.join(', '));
  }
  return 0;
}
function archive(folder, target) {
  const entries = fs.readdirSync(folder).sort();
  const topArgs = entries.length ? entries : ['.'];
  const commands = process.platform === 'win32' ? [['tar.exe', ['-a', '-cf', target, '-C', folder, ...topArgs]]] :
    [['zip', ['-q', '-r', target, ...topArgs], folder], ['bsdtar', ['-a', '-cf', target, '-C', folder, ...topArgs]]];
  let reason = 'ZIP tooling is not installed; use a folder destination instead.';
  for (const [bin, args, cwd] of commands) {
    const result = spawnSync(bin, args, { cwd, encoding:'utf8', windowsHide:true });
    if (result.status === 0 && stat(target)?.isFile()) return;
    if (result.error?.code !== 'ENOENT') reason = 'Could not create ZIP with ' + bin + '; try a folder destination.';
    fs.rmSync(target, { force:true });
  }
  throw new Error(reason);
}
function pack(opts) {
  if (!opts['--project'] || !opts['--out']) throw new Error('--project and --out are required.');
  const root = checkVerificationRoot(opts['--project']);
  const requested = path.resolve(opts['--out']);
  const parent = resolveOutputParent(path.dirname(requested));
  const final = path.join(parent, path.basename(requested));
  if (within(root, final)) throw new Error('Choose an output outside the source project.');
  if (stat(final)) throw new Error('Output already exists; pick a new folder or ZIP name.');
  if (!lexicalSafe(path.basename(final))) throw new Error('Output has a nonportable name.');
  const bundle = findSources(root, opts);
  if (!bundle.files.has('package.json') || ![...bundle.files.keys()].some((f) => /^src\//i.test(f) && /\.[cm]?[jt]sx?$/i.test(f))) {
    throw new Error('Source is not a supported project (requires shareable package.json and source under src/).');
  }
  const commands = JSON.parse(bundle.textCandidates.get('package.json').replace(/^\uFEFF/, '')).scripts ?? {};
  if (Object.entries(commands).some(([name,value]) => /^classroom(?::|$)/i.test(name) ||
      /\b(?:cinema-voice|classroom|story-cast)\.mjs\b/i.test(String(value)))) {
    throw new Error('工程仍含当前发行版未提供的命令，请先预演升级并核对本地扩展。');
  }
  const { unresolved, uncertain } = scanRefs(root, bundle);
  const EMBEDDED_PATH_REASONS = new Set(['embedded-local-absolute-path', 'embedded-unc-share-path', 'non-portable-absolute-path']);
  const withheldPathFiles = new Map();
  for (const item of unresolved) {
    if (EMBEDDED_PATH_REASONS.has(item.reason) && item.file && bundle.files.has(item.file)) {
      if (!withheldPathFiles.has(item.file)) withheldPathFiles.set(item.file, item.reason);
    }
  }
  for (const [relFile, reason] of withheldPathFiles) {
    bundle.files.delete(relFile);
    bundle.counts[reason] = (bundle.counts[reason] || 0) + 1;
    bundle.denied.set(relFile, reason);
  }
  const privacyBlocks = countPrivacyBlocks(bundle.counts);
  for (const item of unresolved) console.error('[UNRESOLVED] ' + item.file + ':' + item.line + ' ' + item.reference + ' (' + item.reason + ')');
  if (privacyBlocks) console.error('[UNRESOLVED] ' + privacyBlocks + ' source or config file(s) withheld by the portability/privacy checks; names and content omitted.');
  if ((unresolved.length || privacyBlocks) && !opts['--allow-missing']) {
    console.error('[FAIL] No package created. Resolve the issues first, or use --allow-missing for an explicitly partial package.');
    return 1;
  }
  if (!bundle.files.has('package.json') || ![...bundle.files.keys()].some((f) => /^src\//i.test(f) && /\.[cm]?[jt]sx?$/i.test(f))) {
    console.error('[FAIL] No package created. After withholding private/non-portable files, package lacks required package.json or src/* source file.');
    return 1;
  }
  const manifest = {
    schemaVersion: 1,
    scope: 'approved project input directories and config files; no dependency tree, generated files, private names, or links',
    status: unresolved.length || privacyBlocks ? 'partial' : 'no-known-blockers',
    scan: 'best-effort literal local references; bundled QA script fixtures are skipped; aliases, computed paths, remote media and hidden references require manual review',
    reuse: 'Reinstall dependencies using the included lockfile if present; Node.js, browser, FFmpeg and other system tools are not bundled.',
    unresolved,
    uncertain,
    excludedCounts: bundle.counts,
    files: [...bundle.files].map(([name, item]) => ({ path:name, bytes:item.bytes, sha256:item.sha256 })),
  };
  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parent, '.cinema-project-pack-'));
  try {
    const folder = path.join(staging, 'project');
    fs.mkdirSync(folder);
    for (const entry of manifest.files) {
      const original = bundle.files.get(entry.path).abs;
      const dest = path.join(folder, entry.path);
      if (!stat(original)?.isFile() || stat(original).isSymbolicLink() || !within(root, fs.realpathSync(original))) throw new Error('Source changed during packing: ' + entry.path);
      fs.mkdirSync(path.dirname(dest), { recursive:true });
      fs.copyFileSync(original, dest, fs.constants.COPYFILE_EXCL);
      if (sha256(dest) !== entry.sha256) throw new Error('Source changed during packing: ' + entry.path);
    }
    fs.writeFileSync(path.join(folder, MANIFEST), JSON.stringify(manifest, null, 2) + '\n', { flag:'wx' });
    if (stat(final)) throw new Error('Output appeared during packaging; nothing overwritten.');
    if (final.toLowerCase().endsWith('.zip')) {
      const zipped = path.join(staging, 'project.zip');
      archive(folder, zipped);
      fs.copyFileSync(zipped, final, fs.constants.COPYFILE_EXCL);
    } else {
      fs.renameSync(folder, final);
    }
    console.log('PROJECT_PACK_OK=1 status=' + manifest.status + ' files=' + manifest.files.length + ' unresolved=' + unresolved.length + ' uncertain=' + uncertain.length);
    console.log('Inspect ' + MANIFEST + ' before sharing. Dependency installation and a render were not verified by project-pack.');
    return 0;
  } finally { fs.rmSync(staging, { recursive:true, force:true }); }
}
try {
  const opts = parse(process.argv.slice(2));
  if (opts['--help'] || process.argv.length === 2) { printHelp(); }
  else if (opts['--verify']) {
    if (opts['--project'] || opts['--out'] || opts['--allow-missing'] || opts['--include-voice-samples']) {
      throw new Error('Use --verify only with optional --allow-installed.');
    }
    process.exitCode = verify(opts['--verify'], opts);
  } else {
    if (opts['--allow-installed']) throw new Error('--allow-installed can only be used with --verify.');
    process.exitCode = pack(opts);
  }
} catch (err) {
  console.error('[FAIL] ' + err.message);
  process.exitCode = 1;
}
