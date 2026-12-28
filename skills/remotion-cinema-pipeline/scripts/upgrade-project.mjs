#!/usr/bin/env node
// 只升级脚手架管理的引擎、工具及其命令。未知版本或用户改动没有可信祖先时拒绝覆盖。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const legacy = JSON.parse(fs.readFileSync(path.join(here, 'scaffold-v3.29.2.json'), 'utf8'));
const previous = JSON.parse(fs.readFileSync(path.join(here, 'scaffold-v3.30.0.json'), 'utf8'));
const published = JSON.parse(fs.readFileSync(path.join(here, 'scaffold-v3.30.1.json'), 'utf8'));
const ancestors = [legacy, previous, published];
// 兼容已经应用候选补丁的工程。只认可逐字节核对过的原件。
const patched = new Map([
  ['scripts/qa-gate-runner.mjs', 'cc75ba3f497a1d0eb9abe392098d5556bfcb67114c574dd5a0e325b1699edc82'],
  ['scripts/render-diagnostics.mjs', '60650e123e99e2db0cf41b696b8d79818b44a9003fc51b7477fb29b5aa1fc289'],
]);
const coreEngines = new Set(['TimelineSync.ts', 'CinemaTypography.tsx', 'CinemaTransitions.tsx', 'LightDotCreditCard.tsx']
  .map((file) => 'src/engine/' + file));
const sha = (b) => b === null ? null : crypto.createHash('sha256').update(b).digest('hex');
const decode = (b) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
const json = (b) => JSON.parse(decode(b).replace(/^\uFEFF/, ''));
const stat = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
const uidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const aliases = ['qa:layout', 'review', 'render:diagnose', 'render:fast:diagnose',
  'render:smart', 'render:plan', 'animatic', 'platforms', 'focus'];

function options(argv) {
  const opts = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (Object.hasOwn(opts, key)) throw new Error('参数重复 ' + key);
    if (['--project', '--base-dir', '--rollback'].includes(key)) {
      if (!argv[++i] || argv[i].startsWith('--')) throw new Error('参数缺值 ' + key);
      opts[key] = argv[i];
    } else if (['--apply', '--dry-run', '--json', '--help', '--diff'].includes(key)) opts[key] = true;
    else throw new Error('未知参数 ' + key);
  }
  if (opts['--apply'] && opts['--dry-run']) throw new Error('预演与写入不能同时启用');
  if (opts['--diff'] && (opts['--apply'] || (opts['--rollback'] && !opts['--dry-run']))) throw new Error('--diff 仅限预演');
  if (opts['--rollback'] && (opts['--apply'] || opts['--base-dir'] || !uidPattern.test(opts['--rollback']))) {
    throw new Error('回滚需要有效的备份 ID 且不能与升级混用');
  }
  return opts;
}

function checkedDir(dir) {
  if (!stat(dir)?.isDirectory()) throw new Error('指定目录必须存在且不能为链接');
  return fs.realpathSync(dir);
}

function folder(root, rel, create = false) {
  let target = root;
  for (const part of rel.split('/')) {
    if (!/^[\w.-]+$/.test(part) || /^\.+$/.test(part)) throw new Error('目录段非法');
    target = path.join(target, part);
    if (create && !stat(target)) fs.mkdirSync(target, { mode: 0o700 });
    if (!stat(target)?.isDirectory()) throw new Error('目录缺失或存在链接 ' + rel);
  }
  return target;
}

function read(root, rel) {
  const parent = path.posix.dirname(rel);
  if (parent !== '.') folder(root, parent);
  const file = path.join(root, rel);
  const info = stat(file);
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1 || info.size > 16 * 1024 * 1024) throw new Error('文件不是独立常规文件或过大 ' + rel);
  return fs.readFileSync(file);
}

function template(tmp) {
  const root = path.join(tmp, 'target');
  const child = spawnSync(process.execPath, [path.join(here, 'init-project.mjs'), root, '--engines', 'all', '--with-three', '--fonts', 'none'],
    { cwd: here, windowsHide: true, timeout: 60000 });
  if (child.status !== 0) throw new Error('当前插件无法创建干净样板，请检查插件文件');
  const pkg = json(read(root, 'package.json'));
  const { version, managed } = pkg.cinemaScaffold;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('无法识别目标版本');
  return { root, pkg, version, managed };
}

function merge(local, ancestor, target, tmp) {
  if ([local, ancestor, target].some((b) => b.includes(0))) return null;
  const original = decode(local);
  const endings = new Set(original.match(/\r\n|\r|\n/g));
  if (endings.size > 1 || endings.has('\r')) return null;
  const inputs = [local, ancestor, target].map((b, i) => {
    const name = path.join(tmp, 'merge-' + i);
    fs.writeFileSync(name, decode(b).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'));
    return name;
  });
  const result = spawnSync('git', ['merge-file', '--stdout', '--diff3', ...inputs], {
    cwd: tmp, windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 20000,
  });
  if (result.status !== 0) return null;
  const text = decode(result.stdout).replace(/\r\n/g, '\n');
  return Buffer.from((original.startsWith('\uFEFF') ? '\uFEFF' : '') + (endings.has('\r\n') ? text.replace(/\n/g, '\r\n') : text));
}

// 移除已退役的原厂命令和受管记录，保留本地文件及用户字段的原始字节。
const oldCommand = 'voice:bailian';
const oldTool = 'scripts/cinema-voice.mjs';
function editPackage(raw, pkg, additions, marker, retire) {
  const text = decode(raw);
  const tokens = Array.from(text.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:"]+/g));
  const changes = [];
  let i = 0;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const indent = text.match(/\n([ \t]+)"/)?.[1] || '  ';
  function parse(level, field, parent) {
    const start = tokens[i++];
    if (start[0] !== '{' && start[0] !== '[') return;
    const object = start[0] === '{';
    const keys = new Set();
    const closing = object ? '}' : ']';
    const scaffold = level === 1 && field === 'cinemaScaffold';
    const hashes = level === 2 && parent === 'cinemaScaffold' && field === 'managed';
    while (tokens[i][0] !== closing) {
      let key;
      const keyIndex = i;
      if (object) {
        key = JSON.parse(tokens[i++][0]);
        if (keys.has(key)) throw new Error('package.json 含重复键');
        keys.add(key);
        i++;
      }
      const from = tokens[i].index;
      parse(level + 1, key, field);
      if (retire && ((level === 1 && field === 'scripts' && key === oldCommand) || (hashes && key === oldTool))) {
        const commaAfter = tokens[i][0] === ',';
        const commaBefore = tokens[keyIndex - 1][0] === ',';
        const begin = keyIndex - (!commaAfter && commaBefore ? 1 : 0);
        const end = commaAfter ? tokens[i] : tokens[i-1];
        changes.push([tokens[begin].index, end.index + end[0].length, '']);
      }
      if ((scaffold && key === 'version' && pkg.cinemaScaffold.version !== marker.version) ||
          (hashes && Object.hasOwn(marker.managed, key) && pkg.cinemaScaffold.managed[key] !== marker.managed[key])) {
        const next = hashes ? marker.managed[key] : marker.version;
        changes.push([from, tokens[i - 1].index + tokens[i - 1][0].length, stringify(next, level + 1)]);
      }
      if (tokens[i][0] === ',') i++;
    }
    if (object) {
      let extra = {};
      if (!level && !keys.has('cinemaScaffold')) extra = { cinemaScaffold: marker };
      if (level === 1 && field === 'scripts') extra = additions;
      if (hashes) extra = Object.fromEntries(Object.entries(marker.managed).filter(([k]) => !keys.has(k)));
      if (Object.keys(extra).length) {
        const end = tokens[i - 1].index + tokens[i - 1][0].length;
        const onlyRetired = retire && keys.size === 1 &&
          ((level === 1 && field === 'scripts' && keys.has(oldCommand)) || (hashes && keys.has(oldTool)));
        const added = Object.entries(extra).map(([k, v]) => eol + indent.repeat(level + 1) + JSON.stringify(k) + ': ' + stringify(v, level + 1));
        changes.push([end, end, (keys.size && !onlyRetired ? ',' : '') + added.join(',')]);
      }
    }
    i++;
  }
  function stringify(value, level) {
    return JSON.stringify(value, null, indent).replace(/\n/g, eol + indent.repeat(level));
  }
  parse(0);
  let edited = text;
  for (const [a, b, replacement] of changes.sort((x, y) => y[0] - x[0])) edited = edited.slice(0, a) + replacement + edited.slice(b);
  const result = Buffer.from(edited);
  const expected = { ...pkg, scripts: { ...pkg.scripts, ...additions }, cinemaScaffold: {
    ...pkg.cinemaScaffold, ...marker, managed: { ...pkg.cinemaScaffold?.managed, ...marker.managed },
  } };
  if (retire) {
    delete expected.scripts[oldCommand];
    delete expected.cinemaScaffold.managed[oldTool];
  }
  if (JSON.stringify(json(result)) !== JSON.stringify(expected)) throw new Error('无法无损更新 package.json');
  return result;
}

function dependencies(pkg, target, three) {
  const issues = [];
  const ranges = new Map();
  const parse = (s) => typeof s === 'string' && /^[~^]?\d+\.\d+\.\d+$/.test(s) && s.replace(/^[~^]/, '').split('.').map(Number);
  for (const [name, required] of Object.entries({ ...target.dependencies, ...target.devDependencies })) {
    if (!three && (name === 'three' || name === '@types/three')) continue;
    const values = [pkg.dependencies?.[name], pkg.devDependencies?.[name]].filter((v) => v !== undefined);
    const got = parse(values[0]);
    const [major, minor, patch] = parse(required);
    if (values.length !== 1 || !got || !got.every(Number.isSafeInteger) || got[0] !== major || (!major && got[1] !== minor) ||
      got[1] < minor || (got[1] === minor && got[2] < patch)) {
      issues.push(`请人工核对依赖 ${name}（期望 ${required}）`);
    } else ranges.set(name, { min: got, raw: values[0] });
  }
  // 两个声明各自合格仍可能互斥。允许相交的固定版本、插入符和波浪号范围。
  const permits = ({ raw, min }, version) => {
    if (version[0] !== min[0]) return false;
    if (version[1] !== min[1]) return raw.startsWith('^') && version[1] > min[1];
    return version[2] === min[2] || (/^[~^]/.test(raw) && version[2] > min[2]);
  };
  for (const [left, right] of [['remotion', '@remotion/cli'], ['react', 'react-dom']]) {
    const a = ranges.get(left), b = ranges.get(right);
    if (a && b && !permits(a, b.min) && !permits(b, a.min)) {
      issues.push(`请人工核对依赖 ${left} 与 ${right}，两者没有可共用的版本`);
    }
  }
  return issues;
}

// 只检查升级后的静态接线，不执行工程代码，也不为用户改动过的模板重签依赖。
function inspectCompatibility(root, target, changes) {
  const planned = new Map(changes.map(({ file, after }) => [file, after]));
  function source(file) {
    try { return planned.get(file) ?? read(root, file); }
    catch { return null; } // 可选创作文件缺失、链接或过大时交由人工核对。
  }
  const normalize = (bytes) => bytes?.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
    .replace(/const defaultFraming = (true|false);/, 'const defaultFraming = true;')
    .replace(/立项首选画幅 \(\d+x\d+\)/, '立项首选画幅');
  const entry = ['src/index.ts', 'src/Root.tsx'].every((file) =>
    normalize(source(file)) === normalize(read(target.root, file)));
  const main = (normalize(source('src/MainComposition.tsx')) ?? '').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  const globalFrame = entry && /\bconst\s+autoLayout\s*=\s*useCinemaFrame\(\)/.test(main);
  const shot = main.match(/<CinemaShot\b[\s\S]*?<\/CinemaShot>/)?.[0] ?? '';
  const perShot = globalFrame && /<CinemaFrameProvider\b[^>]*\bscene=\{\w+\}[^>]*>[\s\S]*?<\/CinemaFrameProvider>/.test(shot);
  const report = (feature, detected, message) => ({ feature, status: detected ? 'detected' : 'manual', message });
  const smart = () => {
    const file = 'src/data/cinema-deps.json';
    const manual = (reason) => report('smartRender', false, reason +
      '。请按镜头核对 ' + file + ' 的依赖和转场范围，再用 pnpm render:plan 检查是否退回整片校验。');
    const bytes = source(file);
    if (!bytes) return manual('缺少或无法安全读取智能增量清单');
    let config;
    try { config = json(bytes); }
    catch { return manual('智能增量清单不是有效 JSON'); }
    if (config?.schema !== 1) return manual('无法识别智能增量清单版本');
    if (config.mode === 'declared') return manual('检测到自定义镜头依赖，静态升级检查无法确认覆盖范围');
    const scenes = config.scenes ?? {};
    if (config.mode !== 'scaffold' || Object.keys(config).some((key) => !['schema', 'mode', 'template', 'scenes', 'overlap','framePolicy'].includes(key)) ||
        typeof scenes !== 'object' || Array.isArray(scenes) || Object.keys(scenes).length) return manual('智能增量模板清单结构异常');
    const required = ['src/index.ts', 'src/Root.tsx', 'src/MainComposition.tsx', 'src/components/FontLoader.tsx',
      'src/engine/TimelineSync.ts', 'src/engine/CinemaTransitions.tsx', 'src/engine/CinemaComposition.tsx',
      'src/engine/CinemaTypography.tsx'];
    const hashes = config.template;
    if (!hashes || !required.every((name) => Object.hasOwn(hashes, name)) ||
        !source('src/data/projectChoices.ts') || !source('src/data/timeline.ts')) return manual('缺少模板接线文件或依赖摘要');
    // 仅允许样板的固定文件名，绝不按外部清单提供的任意路径读盘。
    for (const [name, hash] of Object.entries(hashes)) {
      if (name!=='remotion.config.ts' && !required.includes(name) && !(name.startsWith('src/engine/') && Object.hasOwn(target.managed, name))) {
        return manual('依赖清单包含非标准模板路径');
      }
      if (typeof hash !== 'string' || sha(source(name)) !== hash) return manual('升级后模板摘要不匹配 ' + name);
    }
    if (!['light-1','cinema-1'].includes(config.framePolicy)) return manual('未检测到精细重渲策略，仍可使用镜头级复用');
    return report('smartRender', true, '智能增量模板摘要匹配，实际复用范围请用 pnpm render:plan --precise 核对。');
  };
  return [
    report('storyboard', entry, entry ? '检测到分镜模板入口，请用 pnpm animatic --mode board --dry-run 验证。'
      : '请对照新样板的 src/index.ts 和 src/Root.tsx，核对 registerRoot、StudioFilm 注册及 CinemaStoryboard 分支。'),
    report('autoFrame', perShot, perShot ? '检测到逐镜头自动构图接线，请用 pnpm platforms --dry-run 核对画幅。'
      : (globalFrame ? '仅检测到全局构图。' : '请核对 Root.tsx 的 CinemaFrameProvider 和主合成的 useCinemaFrame。') +
        '请对照新样板，在 src/MainComposition.tsx 的 CinemaShot 内接入逐镜头 CinemaFrameProvider。'),
    smart(),
  ];
}

function planUpgrade(root, base, target, tmp) {
  const raw = read(root, 'package.json');
  if (!raw || !read(root, 'scripts/qa-gate-runner.mjs') || !read(root, 'src/engine/TimelineSync.ts')) {
    throw new Error('未识别到完整的纯码影业工程');
  }
  const pkg = json(raw);
  if (!pkg?.scripts || Array.isArray(pkg.scripts) || typeof pkg.scripts !== 'object') throw new Error('package.json scripts 格式异常');
  const marker = pkg.cinemaScaffold;
  if (Object.keys(pkg.scripts).some((key) => /^classroom(?::|$)/i.test(key)) ||
      stat(path.join(root,'scripts','classroom.mjs')) || stat(path.join(root,'src','engine','CourseFilm.tsx')) ||
      stat(path.join(root,'scripts','story-cast.mjs'))) {
    throw new Error('工程使用其他发行版的专属模块，未修改。请用原发行版升级。');
  }
  if (marker !== undefined && (marker?.schema !== 1 || ![target.version, ...ancestors.map((a) => a.version)].includes(marker.version) ||
    !marker.managed || typeof marker.managed !== 'object' || Array.isArray(marker.managed))) throw new Error('未知脚手架版本，拒绝覆盖或降级');
  const issues = dependencies(pkg, target.pkg, !!read(root, 'src/engine/ThreeCinemaStage.tsx'));
  const managed = {};
  const files = [];
  const changes = [];
  function row(file, before, after, action) {
    files.push({ file, action });
    if (action === 'conflict') issues.push('无法安全合并 ' + file);
    else if (sha(before) !== sha(after)) changes.push({ file, before, after });
  }
  for (const [file, next] of Object.entries(target.managed)) {
    const before = read(root, file);
    // 初代工程没有标记。标记只用于选择基线，工程自报的摘要不能授权覆盖。
    const old = (!marker ? legacy : ancestors.find((a) => a.version === marker.version) ?? published).managed[file];
    const trusted = new Set([...ancestors.map((a) => a.managed[file]), patched.get(file)].filter(Boolean));
    const current = sha(before);
    const required = file.endsWith('.mjs') || file === 'scripts/content-audit.cjs' || file === 'LICENSE.remotion-cinema-studio' || coreEngines.has(file) || Object.hasOwn(marker?.managed ?? {}, file);
    if (!before && old && !required) continue;
    managed[file] = next;
    if (current === next) {
      row(file, before, before, 'unchanged');
      continue;
    }
    const after = read(target.root, file);
    if (sha(after) !== next) throw new Error('插件资源校验失败 ' + file);
    if (before === null) {
      row(file, before, after, !old && !Object.hasOwn(marker?.managed ?? {}, file) ? 'add' : 'conflict');
    } else if (trusted.has(current)) {
      row(file, before, after, 'update');
    } else if (old === next || marker?.managed[file] === next) {
      row(file, before, before, 'preserve-custom');
    } else if (base && trusted.size && /\.(?:mjs|tsx?|py)$/.test(file)) {
      const ancestor = read(base, file);
      const digest = sha(ancestor);
      const matches = trusted.has(digest) && (!marker || digest === old || digest === marker.managed[file]);
      const merged = matches ? merge(before, ancestor, after, tmp) : null;
      row(file, before, merged, merged ? 'merge' : 'conflict');
    } else row(file, before, before, 'conflict');
  }
  const additions = {};
  for (const key of aliases) {
    const command = target.pkg.scripts[key];
    if (!Object.hasOwn(pkg.scripts, key)) additions[key] = command;
    else if (pkg.scripts[key] !== command) issues.push('脚本名已被自定义命令占用 ' + key);
  }
  const oldAlias = pkg.scripts[oldCommand];
  const legacyDigest = marker?.managed?.[oldTool];
  const retire = oldAlias === 'node ' + oldTool || legacyDigest !== undefined;
  if (retire && ((oldAlias !== undefined && oldAlias !== 'node ' + oldTool) ||
      (legacyDigest !== undefined && legacyDigest !== published.managed[oldTool]) ||
      (stat(path.join(root, oldTool)) && sha(read(root, oldTool)) !== published.managed[oldTool]))) {
    issues.push('旧配音工具或命令已自定义，未覆盖。请先单独保存并核对相关扩展。');
  }
  const updated = editPackage(raw, pkg, additions, { schema: 1, version: target.version, managed }, retire);
  row('package.json', raw, updated, raw.equals(updated) ? 'unchanged' : 'migrate');
  const compatibility = inspectCompatibility(root, target, changes);
  if (retire) compatibility.push({feature:'legacyAudioTool',status:'manual',
    message:'停止登记旧配音命令。原脚本与声音文件保留在本机，不再随插件提供。'});
  return { changes, files, issues, compatibility, additions: Object.keys(additions), from: marker?.version ?? 'legacy-or-custom', to: target.version };
}

function backupId(data) {
  const hash = sha(data);
  return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
}

function saveBackup(root, changes, version) {
  const manifest = Buffer.from(JSON.stringify({
    version, nonce: crypto.randomUUID(), time: new Date().toISOString(),
    files: changes.map(({ file, before, after }) => ({ file, before: sha(before), after: sha(after) })),
  }, null, 2) + '\n');
  const id = backupId(manifest);
  const dir = path.join(folder(root, 'out/.cinema-upgrades', true), id);
  fs.mkdirSync(dir, { mode: 0o700 });
  changes.forEach(({ before }, i) => {
    if (before) fs.writeFileSync(path.join(dir, String(i)), before, { flag: 'wx', mode: 0o600 });
  });
  fs.writeFileSync(path.join(dir, 'backup.json'), manifest, { flag: 'wx', mode: 0o600 });
  return id;
}

function planRollback(root, id, target) {
  const dir = folder(root, 'out/.cinema-upgrades/' + id);
  const b = read(dir, 'backup.json');
  if (!b || backupId(b) !== id) throw new Error('备份清单校验失败');
  const manifest = json(b);
  const seen = new Set();
  const changes = manifest.files.map(({ file, before, after }, i) => {
    if (typeof file !== 'string' || seen.has(file) || (file !== 'package.json' && !Object.hasOwn(target.managed, file))) throw new Error('无效备份路径');
    seen.add(file);
    const original = before === null ? null : read(dir, String(i));
    const installed = read(root, file);
    if (!installed || sha(installed) !== after) throw new Error('升级后有本地改动，拒绝回滚 ' + file);
    if (sha(original) !== before) throw new Error('备份文件校验失败 ' + file);
    return { file, before: installed, after: original };
  });
  return { changes, files: changes.map(({ file }) => ({ file, action: 'rollback' })), issues: [], backupId: id };
}

function replace(root, { file, before, after }) {
  const dest = path.join(root, file);
  const assertOriginal = () => {
    if (sha(read(root, file)) !== sha(before)) throw new Error('文件已变更，拒绝写入 ' + file);
  };
  assertOriginal();
  if (after === null) return fs.unlinkSync(dest);
  const tmp = dest + '.cinema-' + crypto.randomUUID();
  const fd = fs.openSync(tmp, 'wx', stat(dest)?.mode ?? 0o644);
  try {
    try {
      fs.writeFileSync(fd, after);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    assertOriginal();
    fs.renameSync(tmp, dest);
  } finally {
    if (stat(tmp)) fs.unlinkSync(tmp);
  }
}

function apply(root, plan, rollback) {
  const done = [];
  const check = (change, side) => {
    if (sha(read(root, change.file)) !== sha(change[side])) throw new Error('文件校验失败 ' + change.file);
  };
  for (const change of plan.changes) check(change, 'before');
  if (!rollback) plan.backupId = saveBackup(root, plan.changes, plan.to);
  try {
    for (const change of plan.changes) {
      replace(root, change);
      done.push(change);
    }
    for (const change of plan.changes) check(change, 'after');
    if (!rollback) {
      for (const { file } of plan.files) {
        if (!file.endsWith('.mjs') && !file.endsWith('.cjs')) continue;
        // 检查语法，不执行项目脚本或安装钩子。
        const syntax = spawnSync(process.execPath, ['--check', '--input-type=module'], {
          input: read(root, file), cwd: here, windowsHide: true, timeout: 20000,
        });
        if (syntax.status !== 0) throw new Error('脚本自检失败 ' + file);
      }
      if (json(read(root, 'package.json')).cinemaScaffold?.version !== plan.to) throw new Error('版本自检失败');
    }
  } catch (err) {
    const failures = [];
    for (const { file, before, after } of done.reverse()) {
      try {
        replace(root, { file, before: after, after: before });
        check({ file, before }, 'before');
      } catch { failures.push(file); }
    }
    throw new Error(`${err.message}。${failures.length ? '请从备份人工恢复 ' + failures.join(', ') : '已还原本次写入'}，备份 ID ${plan.backupId}`);
  }
}

function previewDiff(change, tmp) {
  const { file, before, after } = change;
  if (before?.includes(0) || after?.includes(0)) return '二进制文件，仅显示摘要';
  fs.writeFileSync(path.join(tmp, 'before'), before ?? Buffer.alloc(0));
  fs.writeFileSync(path.join(tmp, 'after'), after ?? Buffer.alloc(0));
  const diff = spawnSync('git', ['-c', 'core.autocrlf=false', 'diff', '--no-index', '--no-ext-diff', '--no-textconv',
    '--no-color', '--unified=3', '--', 'before', 'after'], { cwd: tmp, windowsHide: true, timeout: 30000, maxBuffer: 48 * 1024 * 1024 });
  if (diff.status !== 1 && diff.status !== 0) throw new Error('无法预览文本差异，请检查 Git');
  const patch = decode(diff.stdout).replace(/\r\n/g, '\n');
  const index = patch.search(/^@@ /m);
  const safe = index < 0 ? '' : patch.slice(index).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '�');
  return ['--- ' + (before ? 'a/' + file : '/dev/null'), '+++ ' + (after ? 'b/' + file : '/dev/null'), safe].join('\n');
}

function main() {
  const opts = options(process.argv.slice(2));
  if (opts['--help']) {
    console.log('node upgrade-project.mjs --project ./my-video [--dry-run [--diff] | --apply] [--base-dir 旧版干净工程] [--json]');
    console.log('node upgrade-project.mjs --project ./my-video --rollback <备份ID> [--dry-run]');
    return;
  }
  if (!opts['--project']) throw new Error('请指定 --project');
  const root = checkedDir(opts['--project']);
  const base = opts['--base-dir'] && checkedDir(opts['--base-dir']);
  const rollback = opts['--rollback'];
  const dry = Boolean(opts['--dry-run'] || (!rollback && !opts['--apply']));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-upgrade-'));
  try {
    const target = template(tmp);
    const plan = rollback ? planRollback(root, rollback, target) : planUpgrade(root, base, target, tmp);
    const count = plan.changes.length;
    const blocked = plan.issues.length > 0;
    for (const change of plan.changes) {
      const row = plan.files.find((item) => item.file === change.file);
      row.beforeSha256 = sha(change.before);
      row.afterSha256 = sha(change.after);
      if (opts['--diff']) row.diff = previewDiff(change, tmp);
    }
    if (!blocked && !dry && count) {
      const lock = path.join(folder(root, 'out/.cinema-upgrades', true), 'operation.lock');
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
      try { apply(root, plan, rollback); }
      finally { fs.unlinkSync(lock); }
    }
    const { changes, ...report } = plan;
    const status = blocked ? 'blocked' : dry ? 'dry-run' : !count ? 'unchanged' : rollback ? 'rolled-back' : 'applied';
    if (opts['--json']) console.log(JSON.stringify({ status, count, ...report }, null, 2));
    else {
      for (const { file, action, diff } of plan.files) {
        console.log(`${action.padEnd(16)} ${file}`);
        if (diff) console.log(diff);
      }
      for (const reason of plan.issues) console.error('[冲突] ' + reason);
      if (plan.additions?.length) console.log('补充命令 ' + plan.additions.join(', '));
      for (const item of plan.compatibility ?? []) console.log('[兼容性] ' + item.feature + ' ' + item.status + ' ' + item.message);
      console.log(`UPGRADE=${status} files=${count} target=${target.version}`);
      if (plan.backupId) console.log('BACKUP_ID=' + plan.backupId);
    }
    if (blocked) process.exitCode = 2;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

try { main(); } catch (err) {
  console.error('[FAIL] ' + err.message);
  process.exitCode = 1;
}
