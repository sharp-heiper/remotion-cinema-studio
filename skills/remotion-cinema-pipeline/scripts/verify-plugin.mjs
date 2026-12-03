#!/usr/bin/env node
/**
 * 纯码影业 · 插件一体化自检与硬核验收脚本（verify-plugin.mjs）
 *
 * 用法：
 *   node verify-plugin.mjs [--type-root <remotion-project-dir>] [--require-full]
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
import { execFileSync, spawnSync } from 'node:child_process';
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
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--type-root' && argv[i + 1]) {
    typeRoot = path.resolve(argv[++i]);
  } else if (argv[i].startsWith('--type-root=')) {
    typeRoot = path.resolve(argv[i].slice('--type-root='.length));
  } else if (argv[i] === '--require-full') {
    requireFull = true;
  }
}

if (requireFull && !typeRoot) {
  console.error('[FAIL] --require-full requires --type-root <remotion-project-dir>');
  process.exit(1);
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

const SKIP_DIRS = new Set(['.git', 'node_modules', 'scratch', 'dist', 'out']);
const TEXT_EXTS = new Set(['.ts', '.tsx', '.mjs', '.js', '.py', '.md', '.json', '.svg', '.gitattributes', '.txt']);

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
  { kind: 'local filesystem path', pattern: /[A-Za-z]:\\Users\\(?!<)/i },
  { kind: 'local filesystem path', pattern: /\/Users\/(?!<)[A-Za-z0-9._-]+/ },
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
const pluginManifestRaw = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
const pluginVersion = String(pluginManifestRaw.version || '').trim();
assert.ok(/^\d+\.\d+\.\d+$/.test(pluginVersion), `Invalid plugin.json version: ${pluginVersion}`);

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
      if (!ent.isFile() || !/\.(ts|tsx|py|mjs)$/.test(ent.name)) continue;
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
execFileSync(process.execPath, initArgs, { stdio: 'inherit' });

execFileSync(process.execPath, [path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), '--self-test'], { stdio: 'inherit' });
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

  const meshOut = execFileSync(
    pyBin,
    [path.join(PLUGIN_ROOT, 'skills/webgl2-sdf-particle-sculpture/scripts/bake-mesh-to-stardust.py'), '--self-test'],
    { encoding: 'utf8' }
  );
  process.stdout.write(meshOut);
  assert.ok(meshOut.includes('BAKE_MESH_SELF_TEST_OK=1'), 'bake-mesh-to-stardust.py must print BAKE_MESH_SELF_TEST_OK=1');

  const hasPil = spawnSync(pyBin, ['-c', 'import PIL'], { stdio: 'ignore' }).status === 0;
  const hasScipy = spawnSync(pyBin, ['-c', 'import scipy'], { stdio: 'ignore' }).status === 0;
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

  // Near-pole continuity across z=0 overhead arc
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
  const pluginManifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
  assert.ok(Array.isArray(pluginManifest.suggestedPrompts) && pluginManifest.suggestedPrompts.length <= 3, 'plugin.json suggestedPrompts must not exceed 3 items');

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
        '  return <ShaderCanvas fragmentShader={ORDER_FRAG} uniforms={frame === 0 ? { u_flash: 1.0 } : {}} usePost={false} useBloom={false} toneMap="none" />;',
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
        '  return <ShaderCanvas fragmentShader={CLEAN_ORDER_FRAG} uniforms={frame === 0 ? { u_flash: 1.0 } : {}} usePost={false} useBloom={false} toneMap="none" />;',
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
          [path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), 'gate4', silentMp4, '--project', typeRoot],
          { encoding: 'utf8' }
        );
        assert.notEqual(g4Deny.status, 0, 'Gate 4 must reject digital-silent MP4');
        assert.ok((g4Deny.stdout || '').includes('GATE4_DELIVERY_PASS=0'));

        const g4Allow = spawnSync(
          process.execPath,
          [path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), 'gate4', silentMp4, '--project', typeRoot, '--allow-silent'],
          { encoding: 'utf8' }
        );
        assert.equal(g4Allow.status, 0, `Gate 4 --allow-silent failed: ${g4Allow.stderr || ''}`);
        assert.ok((g4Allow.stdout || '').includes('GATE4_DELIVERY_PASS=1'));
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
        [path.join(SCRIPT_DIR, 'qa-gate-runner.mjs'), 'gate4', tpMp4, '--project', typeRoot, '--report', tpRep],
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

        const shortMaster = exportSegments('external-short-master.mp4', '--audio', path.join(segmentProject, 'public', 'tone.wav'));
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
  console.log('[INFO] --type-root not supplied: skipped isolated TS compilation & Chromium WebGL2 verification (static & script self-tests passed).');
}

console.log('PLUGIN_VERIFICATION_OK=1');
