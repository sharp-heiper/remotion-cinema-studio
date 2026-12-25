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
const aliases = ['qa:layout', 'review', 'render:diagnose', 'render:fast:diagnose'];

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

// 只动脚本新增项和版本字段，保留用户字段、转义、空格和数字原文。拒绝重复键。
function editPackage(raw, pkg, additions, marker) {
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
      if (object) {
        key = JSON.parse(tokens[i++][0]);
        if (keys.has(key)) throw new Error('package.json 含重复键');
        keys.add(key);
        i++;
      }
      const from = tokens[i].index;
      parse(level + 1, key, field);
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
        const added = Object.entries(extra).map(([k, v]) => eol + indent.repeat(level + 1) + JSON.stringify(k) + ': ' + stringify(v, level + 1));
        changes.push([end, end, (keys.size ? ',' : '') + added.join(',')]);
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

function planUpgrade(root, base, target, tmp) {
  const raw = read(root, 'package.json');
  if (!raw || !read(root, 'scripts/qa-gate-runner.mjs') || !read(root, 'src/engine/TimelineSync.ts')) {
    throw new Error('未识别到完整的纯码影业工程');
  }
  const pkg = json(raw);
  if (!pkg?.scripts || Array.isArray(pkg.scripts) || typeof pkg.scripts !== 'object') throw new Error('package.json scripts 格式异常');
  const marker = pkg.cinemaScaffold;
  if (marker !== undefined && (marker?.schema !== 1 || ![target.version, previous.version, legacy.version].includes(marker.version) ||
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
    const old = !marker || marker.version === legacy.version ? legacy.managed[file] : previous.managed[file];
    const trusted = new Set([legacy.managed[file], previous.managed[file], patched.get(file)].filter(Boolean));
    const current = sha(before);
    const required = file.endsWith('.mjs') || file === 'LICENSE.remotion-cinema-studio' || coreEngines.has(file) || Object.hasOwn(marker?.managed ?? {}, file);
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
  const updated = editPackage(raw, pkg, additions, { schema: 1, version: target.version, managed });
  row('package.json', raw, updated, raw.equals(updated) ? 'unchanged' : 'migrate');
  return { changes, files, issues, additions: Object.keys(additions), from: marker?.version ?? 'legacy-or-custom', to: target.version };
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
        if (!file.endsWith('.mjs')) continue;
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
