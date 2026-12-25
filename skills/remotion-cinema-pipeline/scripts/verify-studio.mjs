#!/usr/bin/env node
// 离线回归。所有可写工程、下载与浏览器配置都位于本轮独立目录，禁止访问真实用户工程。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { analyzeLayout, safeArea } from './layout-audit.mjs';
import { validateNotes } from './review-studio.mjs';
import { diagnose, classifyFailure } from './render-diagnostics.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-studio-check-'));
const read = (file) => fs.readFileSync(file, 'utf8');
const json = (file) => JSON.parse(read(file).replace(/^\uFEFF/, ''));
const write = (file, data) => fs.writeFileSync(file, data, 'utf8');
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const runner = path.join(here, 'qa-gate-runner.mjs');
const project = path.join(root, 'fixture');
const typeRoot = process.argv[2];
const binary = process.argv[3];
const version = json(path.join(here, '../../../plugin.json')).version;
const script = (name) => path.join(here, name + '.mjs');
function cmd(args, expected = 0, exe = process.execPath, options = {}) {
  const result = spawnSync(exe, args, {
    windowsHide: true, cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 240000, ...options,
  });
  if (result.error) throw result.error;
  const message = result.stdout + '\n' + result.stderr;
  assert.equal(result.status, expected, message.slice(-3000));
  return result.stdout;
}

function snap(dir) {
  const result = {};
  function visit(rel) {
    for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (!rel && ['node_modules', 'out'].includes(ent.name)) continue;
      const name = path.join(rel, ent.name);
      if (ent.isDirectory()) visit(name);
      else result[name] = hash(path.join(dir, name));
    }
  }
  visit('');
  return result;
}

function testUpgrade() {
  const base = path.join(root, 'prior');
  const work = path.join(root, 'upgrade');
  cmd([script('init-project'), base, '--engines', 'all', '--fonts', 'none']);
  const pkg = path.join(base, 'package.json');
  const value = json(pkg);
  assert.equal(value.cinemaScaffold.version, version);
  assert.ok(!value.dependencies.three);
  const old = json(path.join(here, 'scaffold-v3.29.2.json'));
  for (const name of Object.keys(value.cinemaScaffold.managed)) {
    if (!old.managed[name]) fs.unlinkSync(path.join(base, name));
  }
  const py = 'scripts/bake-stardust-cloud.py';
  const preimage = path.join(base, py);
  const current = read(preimage);
  write(preimage, current.replace('v' + version, 'v' + old.version));
  assert.equal(hash(preimage), old.managed[py], '旧版祖先必须逐字节匹配');
  delete value.cinemaScaffold;
  for (const key of ['review', 'qa:layout', 'render:diagnose', 'render:fast:diagnose']) delete value.scripts[key];
  value.scripts.custom = 'node mine.mjs';
  value.custom = '本地保留';
  const originalPkg = JSON.stringify(value, null, 4).replace(/\n/g, '\r\n') + '\r\n';
  write(pkg, originalPkg);
  fs.cpSync(base, work, { recursive: true });
  const workingPkg = path.join(work, 'package.json');
  const custom = path.join(work, 'src/MainComposition.tsx');
  fs.appendFileSync(custom, '\n// 自定义镜头\n');
  const voice = path.join(work, 'scripts/cinema-voice.mjs');
  fs.appendFileSync(voice, '\n// 自定义工具\n');
  const before = snap(work);
  const run = (args = [], code = 0) => cmd([script('upgrade-project'), '--project', work, ...args], code);
  const plan = (args = [], code = 0) => JSON.parse(run(['--json', ...args], code));
  const first = plan();
  assert.equal(first.status, 'dry-run');
  const preview = plan(['--diff']);
  const pkgPreview = preview.files.find((r) => r.file === 'package.json');
  assert.match(pkgPreview.diff, /^\+\s+"review":/m);
  assert.ok(!pkgPreview.diff.includes(root));
  assert.equal(pkgPreview.beforeSha256, hash(workingPkg));
  run(['--diff', '--apply'], 1);
  assert.equal(first.files.find((r) => r.file === 'scripts/cinema-voice.mjs').action, 'preserve-custom');
  assert.deepEqual(snap(work), before);
  assert.ok(!fs.existsSync(path.join(work, 'out')));
  const conflicts = [
    originalPkg.replace(value.dependencies.react, '^17.0.0'),
    originalPkg.replace('"scripts": {', '"scripts": {"review":"custom",'),
    originalPkg.replace('"remotion": "^4.0.551"', '"remotion": "4.0.552"')
      .replace('"@remotion/cli": "^4.0.551"', '"@remotion/cli": "4.0.551"'),
    originalPkg.replace('"react": "^19.3.1"', '"react": "~19.4.0"')
      .replace('"react-dom": "^19.3.1"', '"react-dom": "19.3.1"'),
  ];
  for (const raw of conflicts) {
    write(workingPkg, raw);
    assert.equal(plan(['--apply'], 2).status, 'blocked');
    assert.equal(read(workingPkg), raw);
  }
  write(workingPkg, originalPkg.replace('"scripts": {', '"scripts": {}, "scripts": {'));
  run(['--apply'], 1);
  write(workingPkg, originalPkg);
  const typography = path.join(work, 'src/engine/CinemaTypography.tsx');
  const typographyBefore = fs.readFileSync(typography);
  fs.unlinkSync(typography);
  assert.ok(plan(['--apply'], 2).issues.some((line) => line.includes('CinemaTypography.tsx')));
  assert.ok(!fs.existsSync(path.join(work, 'out')));
  fs.writeFileSync(typography, typographyBefore);
  run(['--rollback', '../outside'], 1);
  run(['--apply', '--dry-run'], 1);
  const nextScript = path.join(work, 'scripts/layout-audit.mjs');
  fs.linkSync(custom, nextScript);
  run(['--apply'], 1);
  fs.unlinkSync(nextScript);
  write(nextScript, '// 同名用户文件\n');
  assert.equal(plan(['--apply'], 2).status, 'blocked');
  assert.equal(read(nextScript), '// 同名用户文件\n');
  fs.unlinkSync(nextScript);
  const customPy = path.join(work, py);
  const local = '\uFEFF' + read(preimage).replace(/\n/g, '\r\n') + '# 保留此行\r\n';
  write(customPy, local);
  const withLocal = snap(work);
  assert.equal(plan(['--apply'], 2).status, 'blocked');
  const useBase = ['--base-dir', base];
  write(preimage, read(preimage) + '# 未知来源\n');
  assert.equal(plan([...useBase, '--apply'], 2).status, 'blocked');
  write(preimage, current.replace('v' + version, 'v' + old.version));
  assert.deepEqual(snap(work), withLocal);
  write(customPy, read(preimage).replace('v' + old.version, 'v0.0.0-test'));
  assert.equal(plan([...useBase, '--apply'], 2).status, 'blocked');
  write(customPy, local);
  const valid = read(voice);
  write(voice, 'export const = 1;');
  const broken = snap(work);
  run([...useBase, '--apply'], 1);
  assert.deepEqual(snap(work), broken, '自检未通过必须自动还原');
  write(voice, valid);
  const lock = path.join(work, 'out/.cinema-upgrades/operation.lock');
  write(lock, 'other-process');
  run([...useBase, '--apply'], 1);
  assert.deepEqual(snap(work), withLocal);
  fs.unlinkSync(lock);
  const applied = plan([...useBase, '--apply']);
  assert.equal(applied.status, 'applied');
  assert.ok(applied.files.some((f) => f.action === 'merge'));
  assert.equal(read(customPy), '\uFEFF' + current.replace(/\n/g, '\r\n') + '# 保留此行\r\n');
  const updated = json(workingPkg);
  assert.equal(updated.cinemaScaffold.version, version);
  assert.equal(updated.scripts.custom, value.scripts.custom);
  assert.equal(updated.custom, value.custom);
  assert.ok(updated.scripts.review.includes('review-studio.mjs'));
  assert.ok(!/(?<!\r)\n/.test(read(workingPkg)));
  assert.deepEqual(updated.dependencies, value.dependencies);
  assert.equal(hash(custom), before[path.join('src', 'MainComposition.tsx')]);
  assert.equal(read(voice), valid);
  assert.equal(plan(['--apply']).status, 'unchanged');
  const installedPkg = read(workingPkg);
  const extra = '"extension" : {"uid":9007199254740993,"label":"\\u0061"}';
  const extraFile = '"custom/my-script.mjs" : "local"';
  const knownHash = updated.cinemaScaffold.managed['scripts/review-studio.mjs'];
  const extended = '\uFEFF' + installedPkg.replace('"cinemaScaffold": {', '"cinemaScaffold": {' + extra + ',')
    .replace('"managed": {', '"managed": {' + extraFile + ',').replace(knownHash, 'a'.repeat(64));
  write(workingPkg, extended);
  const metaPlan = plan(['--apply']);
  assert.equal(metaPlan.status, 'applied');
  assert.equal(metaPlan.count, 1);
  assert.equal(read(workingPkg), extended.replace('a'.repeat(64), knownHash));
  assert.equal(plan(['--apply']).status, 'unchanged');
  assert.equal(plan(['--rollback', metaPlan.backupId]).status, 'rolled-back');
  assert.equal(read(workingPkg), extended);
  write(workingPkg, installedPkg);
  const rollback = ['--rollback', applied.backupId];
  const installed = snap(work);
  assert.equal(plan([...rollback, '--dry-run']).status, 'dry-run');
  assert.deepEqual(snap(work), installed);
  const backupFile = path.join(work, 'out/.cinema-upgrades', applied.backupId, 'backup.json');
  const saved = read(backupFile);
  write(backupFile, saved + ' ');
  run(rollback, 1);
  write(backupFile, saved);
  const savedScript = read(nextScript);
  fs.appendFileSync(nextScript, '\n// 事后编辑');
  run(rollback, 1);
  write(nextScript, savedScript);
  assert.deepEqual(snap(work), installed);
  assert.equal(plan(rollback).status, 'rolled-back');
  assert.deepEqual(snap(work), withLocal);
  run(rollback, 1);
  console.log('STUDIO_UPGRADE_OK=1');
}

function testPublishedUpgrade() {
  const original = path.join(root, 'published');
  const work = path.join(root, 'published-local');
  const previous = json(path.join(here, 'scaffold-v3.30.0.json'));
  cmd([script('init-project'), original, '--engines', 'minimal', '--fonts', 'none']);
  const manifest = path.join(original, 'package.json');
  const pkg = json(manifest);
  const selected = 'scripts/qa-stills-template.mjs';
  const stills = path.join(original, selected);
  // 用真实的旧版字节校验版本迁移。其余受管脚本保持新版，覆盖部分同步的工程。
  write(stills, read(stills).replaceAll(version, previous.version));
  assert.equal(hash(stills), previous.managed[selected]);
  pkg.cinemaScaffold.version = previous.version;
  pkg.cinemaScaffold.managed[selected] = previous.managed[selected];
  pkg.cinemaScaffold.extension = { keep: true };
  write(manifest, JSON.stringify(pkg, null, 2) + '\n');
  fs.cpSync(original, work, { recursive: true });
  const run = (args, code = 0) => JSON.parse(cmd([script('upgrade-project'), '--project', work, '--json', ...args], code));
  const initial = snap(work);
  const preview = run(['--dry-run']);
  assert.equal(preview.from, previous.version);
  assert.equal(preview.to, version);
  assert.equal(preview.count, 2);
  assert.equal(preview.files.find((f) => f.file === selected).action, 'update');
  assert.deepEqual(snap(work), initial);
  const local = path.join(work, selected);
  const custom = '\n// 本地审片配置\n';
  fs.appendFileSync(local, custom);
  const currentPkg = path.join(work, 'package.json');
  pkg.cinemaScaffold.managed[selected] = hash(local);
  write(currentPkg, JSON.stringify(pkg, null, 2) + '\n');
  const modified = snap(work);
  assert.equal(run(['--apply'], 2).status, 'blocked');
  assert.deepEqual(snap(work), modified, '自报摘要不能授权覆盖本地改动');
  const applied = run(['--apply', '--base-dir', original]);
  assert.equal(applied.files.find((f) => f.file === selected).action, 'merge');
  assert.equal(read(local), read(path.join(here, path.basename(selected))) + custom);
  assert.equal(json(currentPkg).cinemaScaffold.version, version);
  assert.equal(json(currentPkg).cinemaScaffold.extension.keep, true);
  assert.equal(run(['--apply']).status, 'unchanged');
  assert.equal(run(['--rollback', applied.backupId]).status, 'rolled-back');
  assert.deepEqual(snap(work), modified);
  pkg.cinemaScaffold.version = '999.0.0';
  write(currentPkg, JSON.stringify(pkg));
  const future = snap(work);
  cmd([script('upgrade-project'), '--project', work, '--apply'], 1);
  assert.deepEqual(snap(work), future, '未知版本不能被降级');
  console.log('STUDIO_PUBLISHED_UPGRADE_OK=1');
}

function testLayout() {
  const safe = safeArea('auto', 100, 200);
  assert.equal(safe.name, 'short-video');
  assert.equal(safeArea('auto', 200, 100).name, 'generic');
  for (const name of ['douyin', 'shorts', 'reels']) assert.ok(safeArea(name, 100, 200).bottom < 200);
  assert.throws(() => safeArea('unknown', 1, 1));
  const img = { w: 100, h: 200, rgb: Buffer.alloc(60000, 255) };
  const bg = { ...img, rgb: Buffer.alloc(60000) };
  const line = { x: 20, y: 32, w: 55, h: 14, px: 12, color: [255, 255, 255], alpha: 1 };
  const row = { role: 'title', chars: 10, lines: [line] };
  assert.deepEqual(analyzeLayout([row], img, bg, safe).issues, []);
  const groups = [row, { role: 'subtitle', duration: .2, chars: 22, lines: [
    { ...line, x: -3, clipped: true, color: [30, 30, 30] }, { ...line, y: 60 }, { ...line, y: 90 },
  ] }, { ...row, lines: [{ ...line, y: 175 }] }];
  const { issues } = analyzeLayout(groups, img, bg, safe);
  for (const name of ['offscreen', 'clipped', 'overlap', 'wrap', 'contrast', 'speed', 'unsafe']) {
    assert.ok(issues.some((i) => i.kind === name && i.advice.length > 0), name);
  }
  assert.ok(analyzeLayout([row], bg, bg, safe).issues.some((i) => i.kind === 'obscured'));
  assert.throws(() => analyzeLayout([row], img, { ...bg, w: 99 }, safe));
  console.log('STUDIO_LAYOUT_RULES_OK=1');
}

async function testDiagnostics() {
  for (const [kind, message] of Object.entries({
    port: 'EADDRINUSE', gpu: 'WebGL context lost', browser: 'Target closed', memory: 'ENOMEM', disk: 'ENOSPC',
    asset: '404 missing asset', timeout: 'timed out', media: 'ffmpeg failed', permission: 'EPERM', unknown: 'unspecified',
  })) assert.equal(classifyFailure(message).category, kind);
  for (const file of [
    'C:\\temp\\rc_order_webgl_demo\\tone.wav', '/tmp/audio using webgl render/tone.wav',
    './timeout/ENOENT/tone.wav', 'renders/EADDRINUSE/tone.wav', 'file:///tmp/ENOMEM/tone.wav',
  ]) {
    const details = classifyFailure(`Invalid external --audio '${file}': audio is shorter than timeline`);
    assert.equal(details.category, 'audio');
    assert.deepEqual(details.codes, []);
    assert.deepEqual(details.evidence, ['audio']);
  }
  assert.equal(classifyFailure('Error: ENOENT /tmp/webgl/project.mp4').category, 'asset');
  assert.equal(classifyFailure('Timed out loading https://example.invalid/webgl/file.mp4').category, 'timeout');
  assert.equal(classifyFailure('WebGL context lost at /tmp/timeout/a.js:1').category, 'gpu');
  assert.equal(classifyFailure('Error: failed\n at /tmp/ENOMEM/bundle.js:3').category, 'unknown');
  console.log('STUDIO_DIAGNOSTIC_PATHS_OK=1');
  const dir = path.join(root, 'diagnose');
  fs.mkdirSync(dir);
  const secret = 'PRIVATE_TEST_STRING';
  const err = new Error('Error: out of memory ' + secret + ' ' + root);
  const previous = console.error;
  assert.equal(await diagnose(dir, 'render-segments', async (m) => {
    m.plan(2, 2, 2, 1);
    m.record(2, 1, Date.now() - 10, 5, 2, err);
    m.record(2, 2, Date.now(), 5, 1);
    return 0;
  }), 0);
  const reports = path.join(dir, 'out/diagnostics');
  const file = path.join(reports, fs.readdirSync(reports)[0]);
  const data = json(file);
  assert.equal(data.status, 'completed');
  assert.equal(data.firstFailure.category, 'memory');
  assert.equal(data.firstFailure.segment, 2);
  assert.equal(data.retries, 1);
  assert.equal(data.finalFailure, null);
  assert.equal(data.performance.failedAttemptMs, data.attempts[0].durationMs);
  assert.equal(data.performance.slowestByFrame.segment, 2);
  assert.ok(data.samples.length >= 2);
  assert.ok(!read(file).includes(secret) && !read(file).includes(path.basename(root)));
  assert.equal(data.recommendation.workers, 1);
  await assert.rejects(diagnose(dir, 'render', async () => { throw err; }), /out of memory/);
  assert.equal(fs.readdirSync(reports).length, 2);
  await diagnose(dir, 'render', async () => 0, { onFailureOnly: true });
  assert.equal(fs.readdirSync(reports).length, 2);
  const prior = new Set(fs.readdirSync(reports));
  const final = new Error('EADDRINUSE');
  await assert.rejects(diagnose(dir, 'render-segments', async (m) => {
    m.phase('render');
    m.record(1, 1, Date.now(), 6, 1, new Error(final.message));
    m.record(1, 2, Date.now(), 6, 1, final);
    m.record(2, 1, Date.now(), 8, 1, new Error(final.message));
    throw final;
  }), (failure) => failure === final);
  const parallel = json(path.join(reports, fs.readdirSync(reports).find((name) => !prior.has(name))));
  assert.equal(parallel.firstFailure.signature, parallel.finalFailure.signature);
  assert.equal(parallel.firstFailure.attempt, 1);
  assert.equal(parallel.finalFailure.segment, 1);
  assert.equal(parallel.finalFailure.attempt, 2);
  assert.deepEqual(parallel.finalFailure, parallel.attempts[1].failure);
  assert.equal(classifyFailure('Error: WebGL context lost\nError: ENOSPC').category, 'gpu');
  assert.deepEqual(classifyFailure('Error: WebGL context lost\nError: ENOSPC').evidence, ['gpu', 'disk']);
  assert.equal(console.error, previous);
  console.log('STUDIO_DIAGNOSTICS_OK=1');
}

function testReviewSchema() {
  const source = { videoSha256: 'ab', durationInFrames: 20 };
  const row = { note: '位置', frame: 19, x: 0, y: 1, revision: 1, id: 'a'.repeat(32), status: 'pending' };
  const doc = { source, schema: 'cinema-review/1', notes: [row] };
  assert.deepEqual(validateNotes(doc, source), [row]);
  for (const replaced of [{ frame: -1 }, { frame: 20 }, { frame: .5 }, { x: null }, { x: 2 }, { note: ' ' }, { status: 'unknown' }, { revision: 0 }]) {
    assert.throws(() => validateNotes({ ...doc, notes: [{ ...row, ...replaced }] }, source));
  }
  assert.throws(() => validateNotes({ ...doc, notes: [row, row] }, source));
  assert.throws(() => validateNotes(doc, { ...source, videoSha256: 'bc' }));
  console.log('STUDIO_REVIEW_SCHEMA_OK=1');
}

try {
  testLayout();
  testReviewSchema();
  await testDiagnostics();
  testUpgrade();
  testPublishedUpgrade();
  if (typeRoot) await testIntegration();
  console.log('STUDIO_REGRESSION_OK=1');
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

async function browserSession(binary, pageFile, temp, callback) {
  const profile = fs.mkdtempSync(path.join(temp, 'browser-'));
  const child = spawn(binary, ['--headless=new', '--remote-debugging-port=0', '--no-default-browser-check',
    '--no-first-run', '--disable-background-networking', '--disable-component-update', '--disable-extensions',
    '--disable-sync', '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const exited = new Promise((resolve) => { child.once('exit', resolve); child.once('error', resolve); });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let ws;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    // Windows 版 Edge 的启动器可能先成功退出，再由独立进程写入端口。
    for (let i = 0; i < 300 && !fs.existsSync(portFile) && (child.exitCode === null || child.exitCode === 0); i++) await wait(100);
    const port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(5000) })).json();
    let Transport = globalThis.WebSocket;
    if (!Transport || process.env.CINEMA_TEST_RENDERER_WS === '1') {
      const fromProject = createRequire(path.resolve(typeRoot, 'package.json'));
      const fromCli = createRequire(fromProject.resolve('@remotion/cli/package.json'));
      Transport = createRequire(fromCli.resolve('@remotion/renderer/package.json'))('ws');
      console.log('STUDIO_BROWSER_TRANSPORT=renderer');
    }
    ws = new Transport(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; setTimeout(() => reject(new Error('CDP 连接超时')), 5000).unref(); });
    const pending = new Map();
    const errors = [];
    const network = [];
    let seq = 0;
    let loads = 0;
    ws.onmessage = ({ data }) => {
      const packet = JSON.parse(data);
      if (packet.method === 'Page.loadEventFired') loads++;
      if (packet.method === 'Runtime.exceptionThrown') errors.push(packet.params.exceptionDetails.exception?.description || '页面运行异常');
      if (packet.method === 'Network.requestWillBeSent' && /^https?:/.test(packet.params.request.url)) network.push(packet.params.request.type);
      pending.get(packet.id)?.(packet);
    };
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => reject(new Error(method + ' 响应超时')), 15000);
      pending.set(id, (packet) => {
        clearTimeout(timer);
        pending.delete(id);
        if (packet.error) reject(new Error(packet.error.message));
        else resolve(packet.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || expression);
      return result.result.value;
    };
    const until = async (expr) => {
      for (let i = 0; i < 120; i++) {
        if (errors.length) throw new Error(errors.join('\n'));
        if (await evaluate(expr)) return;
        await wait(75);
      }
      throw new Error('浏览器等待超时 ' + expr);
    };
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Network.enable');
    await call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: path.resolve(temp), eventsEnabled: true });
    await call('Emulation.setDeviceMetricsOverride', { width: 1360, height: 900, mobile: false, deviceScaleFactor: 1 });
    const navigate = async (reload = false) => {
      const before = loads;
      if (reload) await call('Page.reload');
      else await call('Page.navigate', { url: pathToFileURL(pageFile).href });
      for (let i = 0; i < 200 && loads <= before; i++) await wait(75);
      assert.ok(loads > before, '本次导航没有完成');
      await until("document.readyState==='complete' && document.getElementById('video')?.readyState>=2");
    };
    await navigate();
    await callback({ call, evaluate, until, wait, reload: () => navigate(true) });
    assert.deepEqual(errors, []);
    assert.deepEqual(network, []);
  } finally {
    if (ws?.readyState === 1) {
      const closed = new Promise((resolve) => { ws.onclose = resolve; ws.onerror = resolve; });
      ws.send(JSON.stringify({ id: 1000000, method: 'Browser.close' }));
      await Promise.race([closed, wait(3000)]);
    }
    if (ws) ws.close();
    await Promise.race([exited, wait(1200)]);
    if (child.exitCode === null) child.kill();
    await Promise.race([exited, wait(1000)]);
  }
}


async function testPage(page) {
  let downloaded;
  await browserSession(binary, page, root, async ({ call, evaluate, until, wait, reload }) => {
    const click = (id) => evaluate('document.getElementById(' + JSON.stringify(id) + ').click()');
    const set = (id, value) => evaluate('(() => { const node = document.getElementById(' + JSON.stringify(id) +
      '); node.value = ' + JSON.stringify(value) + '; node.dispatchEvent(new Event("change")); })()');
    const get = (selector, field = 'textContent') => evaluate('document.querySelector(' + JSON.stringify(selector) + ').' + field);
    assert.equal(await get('#scenes', 'children.length'), 2);
    assert.equal(await get('#scenes img', 'naturalWidth') > 0, true);
    assert.equal(await get('#video', 'videoWidth'), 360);
    assert.match(await get('#checks'), /通过/);
    assert.match(await get('#checks'), /阅读过快/);
    await evaluate("document.querySelector('#checks .jump').click()");
    await until("document.getElementById('detail').open && document.getElementById('marked').naturalWidth===360");
    await click('closeDetail');
    await evaluate("document.querySelector('.shot').click()");
    assert.equal(await evaluate("typeof window.injected"), 'undefined');
    await click('next');
    assert.equal(await get('#scrub', 'value'), '1');
    await click('prev');
    assert.equal(await get('#scrub', 'value'), '0');
    await set('mode', 'side');
    await until("document.getElementById('other').readyState>=2");
    assert.equal(await get('#reference', 'hidden'), false);
    await set('version', '2');
    await until("document.getElementById('other').readyState>=2 && document.getElementById('other').currentSrc.endsWith('/v2.mp4')");
    await evaluate("document.querySelectorAll('.shot')[1].click()");
    await until("Math.abs(document.getElementById('other').currentTime - 1) < 0.042");
    assert.equal(await get('#scrub', 'value'), '24');
    await set('mode', 'wipe');
    await evaluate("document.getElementById('split').value = 35; document.getElementById('split').oninput()");
    assert.equal(await get('#stage', "style.getPropertyValue('--split')"), '35%');
    await click('play');
    await until("Number(document.getElementById('scrub').value) >= 26");
    await click('play');
    await evaluate("const seekBar = document.getElementById('scrub'); seekBar.value='29'; seekBar.oninput()");
    await until("document.getElementById('video').paused && !document.getElementById('video').seeking");
    await click('next');
    const rect = await evaluate("document.getElementById('current').getBoundingClientRect().toJSON()");
    const pointer = { x: rect.x + rect.width * .75, y: rect.y + rect.height * .45, button: 'left', clickCount: 1 };
    for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, ...pointer });
    await set('note', '上移标题 <em>12</em>');
    await click('add');
    assert.equal(await get('#pins', 'children.length'), 1);
    assert.equal(await evaluate("document.querySelectorAll('#notes em').length"), 0);
    await evaluate('document.querySelector("#notes select").value="modified"; document.querySelector("#notes select").onchange()');
    await evaluate('document.querySelector("#notes select").value="confirmed"; document.querySelector("#notes select").onchange()');
    await click('export');
    for (let i = 0; i < 100; i++) {
      const file = fs.readdirSync(root).find((p) => /^review-.*\.json$/.test(p));
      if (file) { downloaded = path.join(root, file); break; }
      await wait(100);
    }
    assert.ok(downloaded, '浏览器应实际下载批注文件');
    const data = json(downloaded);
    assert.equal(data.notes[0].status, 'confirmed');
    assert.equal(data.notes[0].frame, 30);
    assert.equal(data.notes[0].revision, 3);
    assert.ok(Math.abs(data.notes[0].x - .75) < .015);
    assert.ok(Math.abs(data.notes[0].y - .45) < .015);
    await reload();
    await until("document.querySelector('#notes select')?.value === 'confirmed'");
    // 只清除此测试专用的临时浏览器配置，证明第二次展示确实来自导入。
    await evaluate('localStorage.clear()');
    await reload();
    assert.equal(await evaluate("document.querySelectorAll('#notes .item select').length"), 0);
    const { root: dom } = await call('DOM.getDocument');
    const { nodeId } = await call('DOM.querySelector', { nodeId: dom.nodeId, selector: '#file' });
    await call('DOM.setFileInputFiles', { nodeId, files: [downloaded] });
    await until("document.getElementById('message').textContent.length>0");
    assert.match(await get('#message'), /已合并批注/);
    assert.equal(await get('#notes select', 'value'), 'confirmed');
    assert.equal(await get('#notes p'), data.notes[0].note);
    assert.equal(await get('#notes', 'children.length'), 1);
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, mobile: true, deviceScaleFactor: 1 });
    await until('document.documentElement.scrollWidth <= 390');
  });
  return downloaded;
}

function testRetry() {
  const dir = path.join(root, 'retry');
  const cliDir = path.join(dir, 'node_modules/@remotion/cli');
  const manifest = path.join(dir, 'src/data');
  const out = path.join(dir, 'out');
  fs.mkdirSync(cliDir, { recursive: true });
  fs.mkdirSync(manifest, { recursive: true });
  write(path.join(cliDir, 'package.json'), JSON.stringify({ name: '@remotion/cli', version: '4.0.551' }));
  write(path.join(dir, 'package.json'), '{"name":"retry-fixture","private":true}');
  write(path.join(manifest, 'timeline.ts'), "export const FPS = 30;\nexport const WIDTH = 160;\nexport const HEIGHT = 90;\nexport const CONTENT_DURATION_SEC = 2;\nexport const SCENES = [{id:'act-1',startSec:0,endSec:1},{id:'act-2',startSec:1,endSec:2}];\n");
  write(path.join(dir, 'src/index.tsx'), 'import { FPS, WIDTH, HEIGHT } from "./data/timeline";\nexport const Root = () => <Composition id="MainComposition" fps={FPS} width={WIDTH} height={HEIGHT} durationInFrames={60} />;\n');
  const sample = path.join(dir, 'one.mp4');
  cmd(['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=1', '-an', '-c:v', 'libx264', sample], 0, 'ffmpeg');
  write(path.join(cliDir, 'remotion-cli.js'), [
    "const fs = require('fs');",
    "if (!fs.existsSync('once')) { fs.writeFileSync('once', '1'); console.error('Error: EADDRINUSE PRIVATE_TEST_STRING'); process.exit(1); }",
    "fs.copyFileSync('one.mp4', process.argv.find((arg) => arg.endsWith('.mp4')));",
  ].join('\n'));
  const args = [runner, 'render-segments', 'MainComposition', '--project', dir, '--out', path.join(out, 'two.mp4'),
    '--diagnostics', '--retries', '1', '--workers', '1', '--concurrency', '1', '--muted', '--no-prebundle'];
  cmd([...args, '--dry-run']);
  const folder = path.join(out, 'diagnostics');
  assert.ok(!fs.existsSync(folder));
  cmd(args.filter((s) => s !== '--diagnostics'));
  const report = path.join(folder, fs.readdirSync(folder)[0]);
  const data = json(report);
  assert.equal(data.status, 'completed');
  assert.equal(data.retries, 1);
  assert.equal(data.firstFailure.category, 'port');
  assert.equal(data.firstFailure.attempt, 1);
  assert.equal(data.firstFailure.segment, 1);
  assert.equal(data.firstFailure.phase, 'render');
  assert.equal(data.firstFailure.exitCode, 1);
  assert.equal(data.finalFailure, null);
  assert.ok(data.phases.some((row) => row.name === 'stitch'));
  assert.equal(data.attempts.length, 3);
  assert.equal(data.attempts[1].failure, null);
  assert.ok(!read(report).includes('PRIVATE_TEST_STRING'));
  fs.unlinkSync(path.join(dir, 'once'));
  cmd([runner, 'render', 'MainComposition', '--project', dir, '--diagnostics', '--out', path.join(out, 'master.mp4')], 1);
  const failed = json(path.join(folder, fs.readdirSync(folder).find((f) => f !== path.basename(report))));
  assert.equal(failed.status, 'failed');
  assert.equal(failed.firstFailure.category, 'port');
  assert.equal(failed.finalFailure.category, 'port');
  fs.unlinkSync(path.join(dir, 'once'));
  cmd([runner, 'render', 'MainComposition', '--project', dir, '--diagnostics', 'false', '--out', path.join(out, 'off.mp4')], 1);
  assert.equal(fs.readdirSync(folder).length, 2, '显式关闭后不应生成诊断报告');
  const prior = new Set(fs.readdirSync(folder));
  write(path.join(cliDir, 'remotion-cli.js'), "console.error('Error: EADDRINUSE'); process.exit(13);");
  cmd([...args, '--force-rebuild'], 1);
  const stopped = json(path.join(folder, fs.readdirSync(folder).find((name) => !prior.has(name))));
  assert.equal(stopped.retries, 1);
  assert.equal(stopped.firstFailure.attempt, 1);
  assert.equal(stopped.finalFailure.attempt, 2);
  assert.equal(stopped.finalFailure.exitCode, 13);
  console.log('STUDIO_RENDER_RETRY_OK=1');
}

function testMasterIdentity({ qa, out, review, load, notes, master, choices }) {
  const state = path.join(out, '.master_render_state.json');
  const original = read(state);
  const record = json(state).outputs['output.mp4'];
  const otherName = 'OUTPUT.MP4';
  const alias = path.join(out, otherName);
  const reject = (name) => {
    const video = 'out/' + name;
    const target = 'out/rejected';
    cmd([...review, '--video', video, '--out-dir', target], 1);
    cmd([...load, '--video', video], 1);
    assert.ok(!fs.existsSync(path.join(project, target)) && !fs.existsSync(choices));
  };
  const nle = (label, code) => cmd([qa, 'export-nle', 'MainComposition', '--project', project,
    '--out-dir', path.join(out, label), '--require-media'], code);
  const writeOutputs = (outputs) => write(state, JSON.stringify({ ...JSON.parse(original), outputs }));
  const altRecord = { ...record, fileName: otherName };
  writeOutputs({ 'output.mp4': { ...record, fileName: 'wrong.mp4' } });
  reject('output.mp4');
  nle('inconsistent', 1);
  if (fs.existsSync(alias)) {
    writeOutputs({ 'output.mp4': { ...record, status: 'failed' } });
    reject(otherName);
    writeOutputs({ [otherName]: { ...altRecord, status: 'in_progress' } });
    reject('output.mp4');
    writeOutputs({ 'output.mp4': record, [otherName]: altRecord });
    reject('output.mp4');
    nle('ambiguous', 1);
    writeOutputs({ [otherName]: altRecord });
    nle('alias-ok', 0);
    cmd([...review, '--out-dir', 'out/alias-ok-review']);
    assert.match(read(path.join(out, 'alias-ok-review/index.html')), /"tracked":true/);
    cmd([...load, '--dry-run']);
  } else {
    // 大小写敏感的目录中，两份独立文件不能因为名字相似被合并。
    fs.copyFileSync(master, alias);
    writeOutputs({ 'output.mp4': record, [otherName]: { ...altRecord, status: 'failed' } });
    cmd([...load, '--dry-run']);
    reject(otherName);
    fs.unlinkSync(alias);
  }
  const hard = path.join(out, 'same-file.mp4');
  fs.linkSync(master, hard);
  writeOutputs({ 'output.mp4': { ...record, status: 'failed' } });
  reject('same-file.mp4');
  fs.unlinkSync(hard);
  write(state, original);
  const copy = path.join(out, 'copy.mp4');
  fs.copyFileSync(master, copy);
  cmd([...load, '--video', 'out/copy.mp4', '--dry-run']);
  cmd([...load, '--video', 'out/copy.mp4', '--ffprobe-bin', 'none'], 1);
  const goodNotes = read(notes);
  const altered = json(notes);
  write(copy, 'invalid');
  for (const file of [copy, path.join(out, 'wrong.mp4')]) {
    altered.source.videoSha256 = hash(file);
    write(notes, JSON.stringify(altered));
    cmd([...load, '--video', 'out/' + path.basename(file)], 1);
    assert.ok(!fs.existsSync(choices));
  }
  write(notes, goodNotes);
  console.log('STUDIO_MASTER_IDENTITY_OK=1');
}

async function testIntegration() {
  assert.ok(binary && fs.existsSync(binary), '发布检查需要本机 Chromium 浏览器');
  testRetry();
  cmd([script('init-project'), project, '--engines', 'minimal', '--fonts', 'none']);
  const modules = path.join(project, 'node_modules');
  const out = path.join(project, 'out');
  const stills = path.join(project, 'qa_stills');
  const qa = path.join(project, 'scripts/qa-gate-runner.mjs');
  const page = path.join(out, 'review/index.html');
  const master = path.join(out, 'output.mp4');
  const gate = path.join(out, 'gate4.json');
  const choices = path.join(project, 'project_choices.json');
  const layout = path.join(stills, 'layout_report.json');
  const base = ['--project', project];
  const longSceneId = 'act-2-' + 'x'.repeat(94);
  fs.mkdirSync(out);
  write(path.join(project, 'src/data/timeline.ts'), [
    'export const FPS = 24;', 'export const WIDTH = 360;', 'export const HEIGHT = 640;',
    'export const CONTENT_DURATION_SEC = 2;',
    `export const SCENES = [{id:'act-1',title:'</script><script>window.injected=1</script>',startSec:0,endSec:1},{id:'${longSceneId}',title:'尾段 Authorization: Bearer PRIVATE_LABEL',startSec:1,endSec:2}];`,
    "export const SUBTITLE_CUES = [{text:'离线字幕',secondaryText:'asset=../scratch/PRIVATE_REFERENCE',startSec:0,endSec:2}];",
  ].join('\n'));
  write(path.join(project, 'src/Root.tsx'), `import React from 'react';
import {AbsoluteFill, Composition, useCurrentFrame} from 'remotion';
import {FPS, WIDTH, HEIGHT} from './data/timeline';
const Film: React.FC = () => {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{backgroundColor:'#152139',color:'white',fontSize:22}}>
    {frame < 40 && <div data-cinema-role="title" style={{position:'absolute',left:54,top:120}}>Review {frame}</div>}
    {frame >= 20 && frame < 40 && <>
      <div data-cinema-role="subtitle" data-cinema-start={0} data-cinema-end={0.2}
        style={{position:'absolute',left:55,top:124}}>Subtitle collision</div>
      <div data-cinema-role="secondary" style={{position:'absolute',top:275,left:75,color:'#17233b'}}>Contrast</div>
      <div style={{position:'absolute',overflow:'hidden',width:25,whiteSpace:'nowrap',top:330,left:60}}>Clipped word</div>
      <div style={{position:'absolute',top:400,left:-13}}>Outside</div>
      <div style={{position:'absolute',bottom:28,left:75}}>Covered by UI</div>
    </>}
  </AbsoluteFill>;
};
export const RemotionRoot = () => <Composition id="MainComposition" component={Film} durationInFrames={48} fps={FPS} width={WIDTH} height={HEIGHT} />;
`);
  fs.symlinkSync(path.resolve(typeRoot, 'node_modules'), modules, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    const layoutArgs = [path.join(project, 'scripts/qa-stills-template.mjs'), ...base, '--platform', 'short-video', '--browser-executable', binary];
    cmd([...layoutArgs, '--layout-strict', '--frames', 'f43'], 1);
    assert.equal(json(layout).status, 'unverified');
    assert.equal(json(layout).pass, false);
    assert.equal(json(layout).measuredText, 0);
    cmd([...layoutArgs, '--layout-strict', '--frames', 'f8']);
    assert.equal(json(layout).status, 'clear');
    assert.equal(json(layout).measuredText, 1);
    cmd([...layoutArgs, '--layout-strict', '--frames', 'f30'], 1);
    const report = json(layout);
    assert.equal(report.status, 'attention');
    assert.equal(report.pass, false);
    assert.equal(json(path.join(stills, 'qa_stills_report.json')).pass, false);
    for (const kind of ['offscreen', 'clipped', 'overlap', 'speed', 'contrast', 'unsafe']) {
      assert.ok(report.issues.some((row) => row.kind === kind && row.frame === 30), '排版检查应检出 ' + kind);
    }
    const image = path.join(stills, report.frames[0].image);
    assert.equal(hash(image), report.frames[0].sha256);
    assert.notEqual(hash(image), hash(path.join(stills, 'quick_01_f30_f30.png')));
    console.log('STUDIO_LAYOUT_BROWSER_OK=1');
    const render = [qa, 'render', 'MainComposition', ...base, '--muted', '--out', master,
      '--diagnostics', '--concurrency', '1', '--browser-executable', binary];
    const alias = path.join(out, 'OUTPUT.MP4');
    write(alias, 'existing output');
    const insensitive = fs.existsSync(master);
    const masterState = path.join(out, '.master_render_state.json');
    write(masterState, JSON.stringify({ outputs: { 'OUTPUT.MP4': { fileName: 'OUTPUT.MP4', status: 'failed' } } }));
    cmd(render);
    const written = json(masterState).outputs;
    assert.equal(written['output.mp4'].status, 'completed');
    assert.equal(Object.hasOwn(written, 'OUTPUT.MP4'), !insensitive);
    if (!insensitive) fs.unlinkSync(alias);
    const diags = path.join(out, 'diagnostics');
    const data = json(path.join(diags, fs.readdirSync(diags)[0]));
    assert.equal(data.status, 'completed');
    assert.equal(data.firstFailure, null);
    cmd([qa, 'gate4', master, ...base, '--from-manifest', 'MainComposition', '--allow-silent', '--report', gate]);
    assert.equal(json(gate).pass, true);
    for (const [name, color, fps] of [['before', 'teal', 24], ['alt', 'blue', 24], ['wrong', 'blue', 30]]) {
      cmd(['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=360x640:r=' + fps + ':d=2',
        '-an', '-c:v', 'libx264', path.join(out, name + '.mp4')], 0, 'ffmpeg');
    }
    const review = [path.join(project, 'scripts/review-studio.mjs'), ...base, '--before', 'out/before.mp4'];
    cmd([...review, '--out-dir', 'src/foreign'], 1);
    assert.ok(!fs.existsSync(path.join(project, 'src/foreign')));
    const otherLayout = path.join(out, 'other.json');
    write(otherLayout, JSON.stringify({ ...report, source: { ...report.source, propsHash: 'stale' } }));
    cmd([...review, '--layout', 'out/other.json'], 1);
    assert.ok(!fs.existsSync(page));
    const originalPng = fs.readFileSync(image);
    fs.appendFileSync(image, 'altered');
    cmd(review, 1);
    fs.writeFileSync(image, originalPng);
    assert.ok(!fs.existsSync(page));
    cmd([...review, '--variants', 'out/wrong.mp4'], 1);
    assert.ok(!fs.existsSync(page));
    write(path.join(out, 'wrong.json'), JSON.stringify({ ...json(gate), videoSha256: 'different' }));
    cmd([...review, '--report', 'out/wrong.json'], 1);
    cmd([...review, '--variants', 'out/alt.mp4']);
    assert.equal(hash(path.join(out, 'review/qa-30.png')), hash(image));
    const firstPage = hash(page);
    cmd([...review, '--out-dir', 'out/review'], 1);
    assert.equal(hash(page), firstPage);
    assert.ok(!read(page).includes(root) && !read(page).includes('</script><script>window.injected=1'));
    assert.ok(read(page).includes('window.injected=1'));
    assert.ok(!read(page).includes('PRIVATE_LABEL') && !read(page).includes('PRIVATE_REFERENCE'));
    const notes = await testPage(page);
    console.log('STUDIO_OFFLINE_BROWSER_OK=1');
    const load = [qa, 'feedback', ...base, '--import-review', notes];
    testMasterIdentity({ qa, out, review, load, notes, master, choices });
    cmd([...load, '--dry-run']);
    assert.ok(!fs.existsSync(choices));
    const doc = json(notes);
    const item = doc.notes[0];
    write(notes, JSON.stringify({ ...doc, notes: [item, { ...item, id: 'f'.repeat(32), frame: 48 }] }));
    cmd(load, 1);
    assert.ok(!fs.existsSync(choices));
    write(notes, JSON.stringify(doc));
    cmd([...load, '--video', 'out/alt.mp4'], 1);
    assert.ok(!fs.existsSync(choices));
    cmd(load);
    const digest = hash(choices);
    cmd(load);
    assert.equal(hash(choices), digest);
    const entry = json(choices).feedbackLog[0];
    assert.equal(entry.sceneId, longSceneId);
    assert.equal(item.sceneId, longSceneId);
    assert.equal(entry.sec, 1.25);
    assert.equal(entry.review.status, 'confirmed');
    write(notes, JSON.stringify({ ...doc, notes: [{ ...item, status: 'modified', revision: 4 }] }));
    cmd(load);
    assert.equal(json(choices).feedbackLog.length, 1);
    assert.equal(json(choices).feedbackLog[0].review.status, 'modified');
    write(notes, JSON.stringify(doc));
    cmd(load, 1);
    cmd([qa, 'feedback', ...base, '--replay', '1', '--dry-run']);
    const privateNote = { ...item, id: 'c'.repeat(32), note: ['Authorization', ['Bearer', 'PRIVATE_REVIEW_NOTE'].join(' ')].join(': ') };
    write(notes, JSON.stringify({ ...doc, notes: [privateNote] }));
    cmd(load);
    const held = hash(choices);
    const share = 'out/share-review';
    cmd([...review, '--out-dir', share]);
    const shared = read(path.join(project, share, 'index.html'));
    assert.ok(!shared.includes('PRIVATE_REVIEW_NOTE') && !shared.includes(privateNote.id) && shared.includes(item.id));
    assert.equal(hash(choices), held);
    assert.equal(json(choices).feedbackLog.at(-1).note, privateNote.note);
    write(notes, JSON.stringify(doc));
    console.log('STUDIO_REVIEW_METADATA_OK=1');
    fs.appendFileSync(path.join(project, 'src/Root.tsx'), '\n// 改片后必须阻止旧版导入\n');
    cmd(load, 1);
    cmd(review, 1);
    console.log('STUDIO_FEEDBACK_ROUNDTRIP_OK=1');
  } finally {
    fs.unlinkSync(modules);
  }
}
