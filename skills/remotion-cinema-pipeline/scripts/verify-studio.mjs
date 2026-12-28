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
import { batchNotes } from './batch-review.mjs';
import { createGeometry } from '../resources/CinemaGeometry.cjs';
import { diagnose, classifyFailure } from './render-diagnostics.mjs';
import { estimateFocus } from './focus-studio.mjs';
import { frameSelection } from './production.mjs';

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
  const message = Buffer.isBuffer(result.stdout) ? result.stderr.toString() : result.stdout + '\n' + result.stderr;
  assert.equal(result.status, expected, message.slice(-3000));
  return expected === 1 ? message : result.stdout;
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
  for (const key of ['review', 'qa:layout', 'render:diagnose', 'render:fast:diagnose',
    'animatic', 'platforms', 'render:smart', 'render:plan','focus']) delete value.scripts[key];
  value.scripts.custom = 'node mine.mjs';
  value.custom = '本地保留';
  const originalPkg = JSON.stringify(value, null, 4).replace(/\n/g, '\r\n') + '\r\n';
  write(pkg, originalPkg);
  fs.cpSync(base, work, { recursive: true });
  const workingPkg = path.join(work, 'package.json');
  const custom = path.join(work, 'src/MainComposition.tsx');
  fs.appendFileSync(custom, '\n// 自定义镜头\n');
  const customized = path.join(work, 'scripts/jianying-pack.mjs');
  fs.appendFileSync(customized, '\n// 自定义工具\n');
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
  assert.equal(first.files.find((r) => r.file === 'scripts/jianying-pack.mjs').action, 'preserve-custom');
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
  const valid = read(customized);
  write(customized, 'export const = 1;');
  const broken = snap(work);
  run([...useBase, '--apply'], 1);
  assert.deepEqual(snap(work), broken, '自检未通过必须自动还原');
  write(customized, valid);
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
  assert.ok(updated.scripts.animatic.includes('production.mjs') && updated.scripts.platforms.includes('production.mjs'));
  assert.ok(updated.scripts['render:plan'].includes('--smart --dry-run'));
  assert.ok(updated.scripts.focus.includes('qa-gate-runner.mjs focus'));
  for (const file of ['scripts/production.mjs','scripts/incremental-render.mjs','src/engine/CinemaComposition.tsx',
    'scripts/focus-studio.mjs','scripts/focus-board.mjs','scripts/bundle-cache.mjs','scripts/batch-review.mjs','src/engine/CinemaGeometry.cjs','src/engine/CinemaGeometry.d.cts']) {
    assert.equal(hash(path.join(work,file)), updated.cinemaScaffold.managed[file]);
  }
  assert.ok(!/(?<!\r)\n/.test(read(workingPkg)));
  assert.deepEqual(updated.dependencies, value.dependencies);
  assert.equal(hash(custom), before[path.join('src', 'MainComposition.tsx')]);
  assert.equal(read(customized), valid);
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
  // 还原旧版取景时长读取逻辑，仍以已发布文件的完整 SHA-256 作准。
  write(stills, read(stills).replaceAll(version, previous.version)
    .replace("const raw = typeof eff?.durationScale === 'string' ? Number(eff.durationScale) : eff?.durationScale;", "const raw = eff?.durationScale;"));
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
  const subject = (x) => analyzeLayout([{ role:'subject', lines:[{ x, y:32, w:55, h:14 }] }], img, bg, safe).issues;
  assert.deepEqual(subject(20), []);
  assert.equal(subject(40)[0].kind, 'unsafe');
  assert.equal(subject(60)[0].kind, 'offscreen');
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

async function testProduction() {
  const dir = path.join(root, 'production');
  cmd([script('init-project'), dir, '--engines', 'minimal', '--aspect', '3:4', '--duration', '8', '--fps', '12', '--fonts', 'none']);
  const local = path.join(dir, 'scripts/production.mjs');
  const fixture = path.join(dir, 'draft.srt');
  const plan = (args, marker) => {
    const output = cmd([local, ...args, '--project', dir, '--dry-run']);
    const line = output.split(/\r?\n/).find((s) => s.startsWith(marker + '='));
    assert.ok(line, marker);
    return JSON.parse(line.slice(marker.length + 1));
  };
  const reject = (args, reason) => {
    const error = cmd([local, ...args, '--project', dir, '--dry-run'], 1);
    if (reason) assert.match(error, reason);
  };
  write(fixture, '1\n00:00:00,000 --> 00:00:02,000\n节奏测试\n');
  const board = plan(['animatic', '--entry', 'src/index.ts', '--captions', 'draft.srt', '--fps', '8',
    '--show-credit'], 'ANIMATIC_PLAN_JSON');
  assert.deepEqual([board.mode,board.captions,board.width,board.height,board.frames], ['board','temporary',540,720,92]);
  assert.equal(board.shots.at(-1).id, 'credit');
  assert.equal(board.shots.at(-1).startFrame, 64);
  assert.equal(board.shots.at(-1).endExclusive, board.frames);
  assert.ok(board.shots.every((s,i) => s.startFrame === (i ? board.shots[i-1].endExclusive : 0)));
  const live = plan(['animatic','--mode','live','--profile','vertical'], 'ANIMATIC_PLAN_JSON');
  assert.deepEqual([live.width,live.height,live.quality], [540,960,'preview']);
  const proof = plan(['animatic','--mode','proof','--show-credit'], 'ANIMATIC_PLAN_JSON');
  assert.deepEqual([proof.quality,proof.fps,proof.frames,proof.cuts.length],['final',12,138,4]);
  assert.deepEqual(proof.cuts.map((c) => [c.before.frame,c.after.frame]),
    proof.shots.slice(1).map((s) => [s.startFrame - 1,s.startFrame]));
  assert.equal(proof.cuts.at(-1).to,'credit');
  reject(['animatic','--mode','proof','--fps','5'],/保留原帧率/);
  reject(['animatic','--mode','proof','--captions','draft.srt'],/board/);
  reject(['render-segments','MainComposition','--precise'],/--smart/);
  const targets = plan(['platforms'], 'PLATFORM_PLAN_JSON').targets;
  assert.deepEqual(targets.map((t) => [t.width,t.height]),
    [[1920,1080],[1080,1920],[1080,1440],[1080,1080],[2520,1080]]);
  assert.equal(new Set(targets.map((t) => t.input.assetHash)).size, 1);
  assert.equal(new Set(targets.map((t) => t.input.propsHash)).size, 5);
  assert.deepEqual(plan(['platforms','--platforms','douyin,vertical,xhs'], 'PLATFORM_PLAN_JSON')
    .targets.map((t) => t.name), ['vertical','feed']);
  const batch = plan(['platforms','--smart','--precise','--platforms','douyin,vertical,feed'],'PLATFORM_PLAN_JSON');
  assert.equal(batch.precise,true);
  assert.deepEqual(batch.targets.map((t)=>[t.name,t.plan.renderFrames]),[['vertical',96],['feed',96]]);
  assert.deepEqual(batch.totals,{targets:2,planned:2,frames:192,renderFrames:192,reusedFrames:0});
  for (const args of [
    ['animatic','--approve','missing.json'], ['animatic','--mode','final'],
    ['animatic','--mode','live','--captions','draft.srt'], ['animatic','--scale','.333'],
    ['animatic','--profile','vertical','--comp','MainComposition-Feed'],
    ['animatic','--out-dir','src/render'], ['animatic','--props','{"cinemaBoard":false}'],
    ['platforms','--platforms','unknown'], ['platforms','--stills-only','--allow-silent'],
    ['platforms','--precise'],['platforms','--smart','--stills-only'],['platforms','--workers','2'],
    ['platforms','--smart','--workers','9'],
    ['platforms','--base-port','3900'],['platforms','--smart','--base-port','65536'],
    ['platforms','--stills-only','--review'],['platforms','--retry-from','missing.json'],
    ['render-segments','MainComposition','--smart','--only-scenes','act-1'],
  ]) reject(args);
  write(fixture, '1\n00:00:01,000 --> 00:00:04,000\n甲\n\n2\n00:00:03,000 --> 00:00:06,000\n乙\n');
  reject(['animatic','--captions','draft.srt']);
  const tl = path.join(dir,'src/data/timeline.ts');
  const film = path.join(dir,'src/Root.tsx');
  const source = read(tl);
  const registered = read(film);
  const edit = (file, before, from, to) => {
    const changed = before.replace(from,to);
    assert.notEqual(changed,before);
    write(file,changed);
  };
  const smart = ['render-segments','MainComposition','--smart'];
  const seam={transition:'river-pan',light:'ink-scroll',strength:0.45,transitionFrames:6};
  const opts=patch=>['--props',JSON.stringify({sceneOverrides:{'act-2':{...seam,...patch}}})];
  for(const patch of [{transition:'wrong'},{light:'unknown'},{transitionFrames:-1},{transitionFrames:1.5},{strength:1.01},{strength:true}]){
    reject(['render-segments','MainComposition','--smart',...opts(patch)],/Invalid|无效|不支持/);
  }
  const selected = Array.from({length:126},(_,i)=>i*2);
  const expression = frameSelection(selected);
  assert.equal((expression.match(/eq\(/g)??[]).length,126);
  assert.throws(()=>frameSelection([]));
  assert.throws(()=>frameSelection(new Array(513).fill(0)));
  if (typeRoot) {
    const sums=cmd(['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=96x64:rate=24','-vf',
      'select='+expression,'-frames:v','126','-fps_mode','vfr','-f','framehash','-'],0,'ffmpeg');
    assert.deepEqual(sums.split(/\r?\n/).filter(l=>l.startsWith('0,')).map(l=>Number(l.split(',')[2])),selected);
  }
  // 原生时间和可交付分镜都以原始切点为准，诊断必须保留真实断档。
  for (const fps of [24,25,30,50,60]) {
    const at=100/fps;
    const two=(next)=>source.slice(0,source.indexOf('export const SCENES:')).replace('FPS = 12;', 'FPS = '+fps+';')+
      'export const SCENES = '+JSON.stringify([{id:'a',startSec:0,endSec:at},{id:'b',startSec:next,endSec:8}])+';\nexport const SUBTITLE_CUES = [];\n';
    write(tl,two(at));
    const proof=plan(['animatic','--mode','proof'],'ANIMATIC_PLAN_JSON');
    assert.deepEqual([proof.shots[0].endExclusive,proof.shots[1].startFrame],[100,100]);
    for(const delta of [-1,1]) {
      write(tl,two((100+delta)/fps));
      reject(['animatic','--mode','proof'],/连续/);
    }
  }
  write(tl,source);
  edit(tl,source,'endSec: CONTENT_DURATION_SEC','endSec: 7');
  for (const args of [['animatic'],['animatic','--show-credit'],['animatic','--mode','live','--show-credit'],
    ['platforms','--platforms','feed','--show-credit'],[...smart,'--show-credit']]) reject(args,/分镜无法覆盖正片/);
  edit(tl,source,"id: 'act-4'","id: 'credit'");
  for (const args of [['animatic'],['animatic','--show-credit'],['platforms'],smart,
    ['render-segments','MainComposition','--show-credit'],['render','MainComposition']]) reject(args,/保留镜头 ID 'credit'/);
  edit(tl,source,"id: 'act-4'","id: 'act-1'");
  reject(['animatic'],/唯一、非空/);
  write(tl,source);
  const direct = 'component={MainComposition}';
  edit(film,registered,'component={StudioFilm}',direct);
  reject(['animatic'],/未接入/);
  reject(['animatic','--mode','live'],/未接入/);
  assert.equal(plan(['platforms','--platforms','feed'],'PLATFORM_PLAN_JSON').targets.length,1);
  edit(film,registered,'id="MainComposition-Feed" component={StudioFilm}','id="MainComposition-Feed" ' + direct);
  reject(['platforms','--platforms','feed'],/未接入/);
  reject(['animatic','--profile','feed'],/未接入/);
  edit(film,registered,'if (!props.cinemaBoard)', '/* if (!props.cinemaBoard) */ if (true)');
  reject(['animatic'],/未接入/);
  edit(film,registered,'<CinemaStoryboard scenes=', '<MainComposition scenes=');
  reject(['animatic'],/未接入/);
  edit(film,registered,'profile={profile}><MainComposition','profile={undefined}><MainComposition');
  reject(['platforms'],/未接入/);
  for (const [from,to] of [
    ['const timing = resolveEffectiveScenes','return null;\n  const timing = resolveEffectiveScenes'],
    ['scenes={timing.scenes}','scenes={[]}'],
    ['if (!props.cinemaBoard) {','if (!props.cinemaBoard) { return null;'],
    ['const baseFrames =','return null;\n  const baseFrames ='],
  ]) {
    edit(film,registered,from,to);
    reject(['animatic'],/未接入/);
  }
  edit(film,registered,'const profile = props.cinemaFrame ??','const ignored = props.cinemaFrame; const profile =');
  reject(['platforms'],/未接入/);
  write(film,registered);
  testVisualPackaging(dir, tl, source, reject);
  const compatibility = JSON.parse(cmd([script('upgrade-project'),'--project',dir,'--dry-run','--json']));
  assert.deepEqual(compatibility.compatibility.map((r) => [r.feature,r.status]),
    ['storyboard','autoFrame','smartRender'].map((k) => [k,'detected']));
  const publicBase = json(path.join(here, 'scaffold-v3.30.1.json'));
  assert.equal(publicBase.version, '3.30.1');
  assert.equal(Object.keys(publicBase.managed).length, 33);
  assert.ok(!fs.existsSync(path.join(dir,'out')), '仅预演计划不得写出媒体或缓存');
  console.log('STUDIO_PRODUCTION_PLAN_OK=1');
  if (typeRoot) await testProductionMedia(dir);
}

function testVisualPackaging(dir, tl, source, reject) {
  const tool = path.join(dir,'scripts/project-pack.mjs');
  const pack = (name, args = [], code = 0) =>
    cmd([tool,'--project',dir,'--out',path.join(root,name),...args],code);
  const verify = (name, code = 0) => cmd([tool,'--verify',path.join(root,name),'--require-complete'],code);
  const setImage = (key) => {
    const changed = source.replace("id: 'act-1',", "id: 'act-1', " + key + ',');
    assert.notEqual(changed,source);
    write(tl,changed);
  };
  setImage("visual: 'missing.png'");
  reject(['animatic'],/镜头图片缺失/);
  assert.match(pack('missing',[],1),/public\/missing\.png/);
  assert.ok(!fs.existsSync(path.join(root,'missing')));
  for (const value of ["('missing.png')", "({src:'missing.png'})", "{ src: ('missing.png' as const) }"]) {
    setImage('visual: ' + value);
    assert.match(pack('missing',[],1),/public\/missing\.png/);
  }
  setImage('"visual": {"focusX": 0.25, "src":"images/主体.png"}');
  reject(['platforms'],/镜头图片缺失/);
  assert.match(pack('partial',['--allow-missing']),/status=partial/);
  const file = path.join(root,'partial/project-pack-manifest.json');
  const doc = json(file);
  assert.deepEqual(doc.unresolved.map((item) => item.reference),['public/images/主体.png']);
  assert.match(verify('partial',1),/partial/i);
  // 模拟旧打包器未登记图片，文件和摘要均保持原样。
  write(file,JSON.stringify({ ...doc, status:'no-known-blockers', unresolved:[] }));
  assert.match(verify('partial',1),/Timeline has unresolved references/);
  const folder = path.join(dir,'public/images');
  fs.mkdirSync(folder,{ recursive:true });
  const image = path.join(folder,'主体.png');
  fs.writeFileSync(image,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
  fs.appendFileSync(tl,"\n// visual: 'ignored.png'\nconst caption = \"visual: 'hidden.png'\";\n");
  assert.match(pack('picture'),/unresolved=0/);
  assert.match(verify('picture'),/packageStatus=complete/);
  assert.equal(hash(image),hash(path.join(root,'picture/public/images/主体.png')));
  setImage("visual: {src:'../other.png'}");
  assert.match(pack('parent',[],1),/invalid-visual-path/);
  setImage("visual: {src:'images/主体.png',focusY:2}");
  reject(['animatic'],/焦点坐标/);
  const dynamic = source.replace("id: 'act-1',","id: 'act-1', visual: 'images/' + '主体.png',");
  write(tl,dynamic);
  write(image,'not a readable image');
  for (const args of [['animatic','--mode','proof'],['platforms'],['render-segments','MainComposition','--smart']]) {
    reject(args,/镜头图片解码|可解码画面|需要 ffmpeg/);
  }
  write(tl,source);
  fs.unlinkSync(image);
  console.log('STUDIO_VISUAL_PACKAGE_OK=1');
}

function compareProductionRenders(dir, invoke, receipt) {
  invoke(['render','MainComposition','--out','out/ordinary.mp4','--concurrency','1']);
  invoke(['animatic','--approve',receipt,'--allow-silent','--concurrency','1']);
  const ops = ['render-segments','MainComposition','--smart','--precise','--workers','1','--concurrency','1',
    '--seg-dir','out/equality-segments','--out','out/incremental.mp4'];
  const timing = (text) => JSON.parse(text.split('SMART_RUN_JSON=')[1].split(/\r?\n/)[0]);
  const cold=timing(invoke(ops));
  assert.equal(cold.bundle.status,'miss');
  assert.ok(cold.bundleMs>0 && cold.renderMs>0 && cold.stitchMs>0);
  const samples = [12,40,66,87];
  const width = 360, height = 480;
  const select = samples.map((n) => 'eq(n\\,' + n + ')').join('+');
  const readFrames = (file) => {
    const decoded = cmd(['-v','error','-nostdin','-i',path.join(dir,'out',file),'-vf','select=' + select,
      '-fps_mode','vfr','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],0,'ffmpeg',{ encoding:null });
    assert.equal(decoded.length,width * height * 3 * samples.length);
    return decoded;
  };
  const ordinary = readFrames('ordinary.mp4');
  const scores = [];
  for (const file of ['confirmed/output.mp4','incremental.mp4']) {
    const candidate = readFrames(file);
    for (const [index,frame] of samples.entries()) {
      let subjectPixels = 0, total = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const pos = ((index * height + y) * width + x) * 3;
          // 3:4 主体中心区必须有可见内容，防止三个入口同时漏画也通过相似性比较。
          if (y >= height * .38 && y < height * .67 && x >= width * .25 && x < width * .75 &&
              Math.max(ordinary[pos],ordinary[pos+1],ordinary[pos+2]) > 95) subjectPixels++;
          for (let c = 0; c < 3; c++) total += Math.abs(ordinary[pos+c] - candidate[pos+c]);
        }
      }
      const mae = total / (width * height * 3);
      assert.ok(subjectPixels > 150, '第 ' + frame + ' 帧未绘制主体');
      assert.ok(mae < 2, file + ' 第 ' + frame + ' 帧与普通渲染偏差过大 ' + mae);
      scores.push(mae);
    }
  }
  console.log('STUDIO_RENDER_PARITY_OK=1 samples=' + scores.length + ' maxRgbMae=' + Math.max(...scores).toFixed(4));
  const tl = path.join(dir,'src/data/timeline.ts');
  const original = read(tl);
  const patch = original.replace('高程沙盘','山川沙盘');
  assert.notEqual(patch,original);
  const segmentDir = path.join(dir,'out/equality-segments');
  const state = () => json(path.join(segmentDir,'segments_state.json'));
  const prior = state().segments;
  const plan = () => JSON.parse(invoke([...ops,'--dry-run']).split('SMART_PLAN_JSON=')[1].split(/\r?\n/)[0]);
  assert.equal(plan().reusedCount,4);
  write(tl,patch);
  const textPlan = plan();
  assert.equal(textPlan.bundle.status,'hit');
  assert.deepEqual(textPlan.tasks.map((t) => t.reason),['unchanged','text-window','unchanged','unchanged']);
  const range = textPlan.tasks[1].range;
  assert.deepEqual(range,{startFrame:28,endFrame:51});
  assert.equal(textPlan.renderFrames,24);
  const warm=timing(invoke(ops));
  assert.equal(warm.bundle.status,'hit');
  assert.equal(warm.bundleMs,0);
  assert.equal(warm.renderFrames,24);
  assert.ok(warm.renderMs>0 && warm.stitchMs>0);
  invoke(['render','MainComposition','--out','out/edited-full.mp4','--concurrency','1']);
  const fresh=readFrames('edited-full.mp4'), cached=readFrames('incremental.mp4');
  const bytes=width*height*3;
  let expectedChange=0,actualChange=0,residual=0;
  for(let i=bytes;i<2*bytes;i++){
    expectedChange+=Math.abs(fresh[i]-ordinary[i]);
    actualChange+=Math.abs(cached[i]-ordinary[i]);
    residual+=Math.abs(fresh[i]-cached[i]);
  }
  assert.ok(expectedChange>bytes*.1 && actualChange>bytes*.1,'改字后画面必须实际变化');
  assert.ok(residual<expectedChange && residual/bytes<2,'缓存打包必须实际读取最新标题');
  const next = state().segments;
  assert.deepEqual(next['act-2'].renderedRange,range);
  assert.equal(next['act-2'].reusedFromSha256,prior['act-2'].sha256);
  assert.notEqual(next['act-2'].sha256,prior['act-2'].sha256);
  // 帧数正确不能证明混合 H.264 分片正确解码，逐帧对比独立分片与最终成片。
  const edited = next['act-2'];
  const stats = path.join(dir,'out','patch-ssim.txt');
  cmd(['-v','error','-nostdin','-i','incremental.mp4','-i',path.join(segmentDir,edited.fileName),
    '-filter_complex','[0:v]trim=start_frame=' + edited.startFrame + ':end_frame=' + (edited.endFrame+1) +
      ',setpts=PTS-STARTPTS[actual];[actual][1:v]ssim=stats_file=patch-ssim.txt:shortest=1',
    '-f','null','-'],0,'ffmpeg',{cwd:path.dirname(stats)});
  const measured = [...read(stats).matchAll(/All:([0-9.]+)/g)].map((m) => Number(m[1]));
  assert.equal(measured.length,edited.frameCount);
  assert.ok(Math.min(...measured)>.98,'局部更新后成片与独立分片画面不符');
  console.log('STUDIO_SPLICE_VISUAL_OK=1 worstSsim=' + Math.min(...measured));
  for (const id of ['act-1','act-3','act-4']) assert.equal(next[id].sha256,prior[id].sha256);
  assert.equal(plan().reusedCount,4);
  write(tl,original.replace('高程沙盘','山川河流地形全景'));
  const reflow = plan();
  assert.deepEqual(reflow.tasks.map((t) => t.reason),['unchanged','scene-content','overlap-window','unchanged']);
  assert.ok(reflow.tasks[2].renderFrames > 0 && reflow.tasks[2].renderFrames < reflow.tasks[2].frames);
  const index=path.join(segmentDir,'_bundle/index.html');
  const originalIndex=fs.readFileSync(index);
  fs.appendFileSync(index,'<!-- tampered -->');
  assert.equal(plan().bundle.reason,'output');
  fs.writeFileSync(index,originalIndex);
  assert.equal(plan().bundle.reason,'verified');
  console.log('STUDIO_BUNDLE_REUSE_OK=1 coldMs='+cold.bundleMs+' warmMs='+warm.bundleMs);
  fs.appendFileSync(path.join(segmentDir,next['act-3'].fileName),'changed');
  const broken = plan().tasks[2];
  assert.equal(broken.range,undefined);
  assert.equal(broken.renderFrames,broken.frames);
  write(tl,original);
  console.log('STUDIO_PRECISE_RENDER_OK=1');
}

async function testProductionMedia(dir) {
  const modules = path.join(dir, 'node_modules');
  fs.symlinkSync(path.resolve(typeRoot, 'node_modules'), modules, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    const qa = path.join(dir, 'scripts/qa-gate-runner.mjs');
    const invoke = (args, expected = 0) => cmd([qa, ...args, '--project', dir, '--browser-executable', binary],
      expected, process.execPath, { cwd: dir });
    const tl = path.join(dir,'src/data/timeline.ts');
    const original = read(tl).replace('WIDTH = 1080;', 'WIDTH = 360;').replace('HEIGHT = 1440;', 'HEIGHT = 480;');
    write(tl, original);
    invoke(['animatic','--fps','8','--scale','0.5','--concurrency','1']);
    const receipt = 'out/animatic/animatic.json';
    const board = json(path.join(dir, receipt));
    const video = path.join(dir, 'out/animatic/animatic.mp4');
    assert.equal(board.media.sha256, hash(video));
    assert.deepEqual([board.status,board.media.width,board.media.height,board.media.frames], ['ready',180,240,64]);
    invoke(['animatic','--mode','proof','--concurrency','1','--out-dir','out/proof']);
    const proofFile = 'out/proof/animatic.json';
    const proof = json(path.join(dir,proofFile));
    assert.deepEqual([proof.status,proof.quality,proof.media.frames,proof.media.fps],['ready','final',96,12]);
    assert.equal(proof.cuts.length,3);
    for (const cut of proof.cuts) for (const item of [cut.before,cut.after]) {
      assert.equal(hash(path.join(dir,'out/proof',item.file)),item.sha256);
    }
    invoke(['animatic','--approve',proofFile,'--dry-run']);
    const image = path.join(dir,'out/proof',proof.cuts[0].after.file);
    fs.appendFileSync(image,'changed');
    assert.match(invoke(['animatic','--approve',proofFile,'--dry-run'],1),/切点对照帧/);
    console.log('STUDIO_PROOF_CUTS_OK=1');
    invoke(['animatic','--approve',receipt,'--dry-run']);
    invoke(['animatic','--approve',receipt,'--props','{"variant":"D"}','--dry-run'], 1);
    compareProductionRenders(dir,invoke,receipt);
    const edit = original.replace('第二幕 · 3D 高程沙盘与路径推演','第二幕 · 校订标题');
    assert.notEqual(edit,original);
    write(tl, edit);
    invoke(['animatic','--approve',receipt,'--dry-run'], 1);
    write(tl,original);
    const ops = ['render-segments','MainComposition','--smart','--show-credit','--workers','1','--concurrency','1'];
    const plan = (...extra) => {
      const line = invoke([...ops,'--dry-run',...extra]).split(/\r?\n/).find((x) => x.startsWith('SMART_PLAN_JSON='));
      const report = JSON.parse(line.slice('SMART_PLAN_JSON='.length));
      assert.equal(report.mode, 'scaffold');
      return report;
    };
    assert.equal(plan().renderCount, 5);
    invoke(ops);
    assert.equal(plan().reusedCount, 5);
    const state = json(path.join(dir,'out/.segments_MainComposition/segments_state.json'));
    assert.equal(state.status, 'completed');
    for (const row of Object.values(state.segments)) {
      assert.equal(row.provenance.kind, 'rendered');
      assert.ok(row.renderMs > 0);
    }
    write(tl, edit);
    const changed = plan();
    assert.deepEqual(changed.tasks.map((s) => s.reason), ['transition','scene-content','transition','unchanged','unchanged']);
    assert.equal(changed.reusedCount, 2);
    write(tl, original);
    assert.equal(plan('--props','{"sceneVariants":{"act-1":"D"}}').tasks.at(-1).reason,'credit');
    assert.equal(plan('--props','{"variant":"D"}').renderCount,5);
    fs.appendFileSync(path.join(dir,'out/.segments_MainComposition', state.segments['act-4'].fileName),'changed');
    assert.deepEqual(plan().tasks.filter((t) => t.action === 'RENDER').map((t) => t.reason), ['media-changed']);
    // 四个镜头各占一帧，切点不能残留上一镜的标题。直接在浏览器中核对布局树。
    const oneFrameShots = Array.from({ length: 4 }, (_, i) => ({
      id: 'act-' + (i+1), startSec: i/4, endSec: (i+1)/4, title: '镜头' + (i+1), subtitle: '', eyebrow: '',
    }));
    const declarations = original.slice(0, original.indexOf('export const SCENES:'))
      .replace('FPS = 12;', 'FPS = 4;').replace('CONTENT_DURATION_SEC = 8;', 'CONTENT_DURATION_SEC = 1;');
    write(tl, declarations + 'export const SCENES: readonly StoryScene[] = ' + JSON.stringify(oneFrameShots) +
      ';\nexport const SUBTITLE_CUES: readonly TimelineSubtitleCue[] = [];\n');
    const audit = path.join(dir, 'out/short/qa');
    cmd([path.join(dir,'scripts/qa-stills-template.mjs'), '--project', dir, '--comp', 'MainComposition',
      '--props', '{"cinemaBoard":true}', '--browser-executable', binary, '--layout-audit', '--platform', 'generic',
      '--frames', 'f0,f1,f2,f3', '--out-dir', audit], 0, process.execPath, { cwd: dir });
    const frames = json(path.join(audit, 'layout_report.json')).frames;
    assert.deepEqual(frames.map((frame) => frame.boxes.filter((box) => box.role === 'title').length), [1,1,1,1]);
    console.log('STUDIO_PRODUCTION_MEDIA_OK=1');
    await testPlatformMedia(dir);
  } finally {
    fs.unlinkSync(modules);
  }
}

async function testPlatformMedia(dir) {
  const local=path.join(dir,'scripts/qa-gate-runner.mjs');
  const invoke=(args,code=0)=>cmd([local,...args,'--project',dir],code,process.execPath,{cwd:dir,timeout:600000});
  const tl=path.join(dir,'src/data/timeline.ts');
  const prefix=read(tl).split('export const SCENES:')[0].replace(/export const FPS = [\d.]+;/,'export const FPS = 10;')
    .replace(/export const CONTENT_DURATION_SEC = [\d.]+;/,'export const CONTENT_DURATION_SEC = 4;');
  const scenes=['起','承','转','合'].map((title,i)=>({
    id:'act-'+(i+1),startSec:i,endSec:i+1,title,eyebrow:'',subtitle:'',
    ...(i===1 && {visual:'frame.png'}),
  }));
  write(tl,prefix+'export const SCENES: readonly StoryScene[] = '+JSON.stringify(scenes)+
    ';\nexport const SUBTITLE_CUES: readonly TimelineSubtitleCue[] = [];\n');
  cmd(['-v','error','-nostdin','-f','lavfi','-i','color=c=0x182331:s=480x270:d=1',
    '-vf','drawbox=x=315:y=38:w=74:h=67:color=gold:t=fill','-frames:v','1',path.join(dir,'public/frame.png')],0,'ffmpeg');
  const flags=['platforms','--platforms','landscape,vertical','--smart','--precise','--concurrency','1',
    '--browser-executable',binary,'--workers','1','--allow-silent','--frames','f15'];
  const plan=()=>JSON.parse(invoke([...flags,'--dry-run']).split('PLATFORM_PLAN_JSON=')[1].split(/\r?\n/)[0]);
  function execute(name,review=false){
    const out=path.join(dir,'out',name);
    const msg=invoke([...flags,'--out-dir',out,...(review?['--review']:[])]);
    const report=json(path.join(out,'platforms.json'));
    assert.deepEqual(JSON.parse(msg.split('PLATFORM_RUN_JSON=')[1].split(/\r?\n/)[0]),report.totals);
    assert.equal(report.totals.completed,2);
    assert.equal(report.totals.unverifiedFrames,0);
    assert.equal(report.totals.failed,0);
    for(const target of report.targets) {
      const gate=json(path.join(out,target.gate4));
      assert.ok(gate.pass && !gate.frameGlitchAudit.skipped);
      assert.equal(gate.videoSha256,hash(path.join(out,target.file)));
      assert.equal(gate.video.decodedFrames,40);
      assert.equal(target.plan.renderFrames,target.timing.renderFrames);
      assert.equal(target.layout.frames,1);
    }
    const frame=json(path.join(out,report.targets[1].layout.report)).frames[0];
    const y=(role)=>frame.boxes.find((b)=>b.role===role).y;
    return {report,above:y('subject')<y('title')};
  }
  const cache=path.join(dir,'out/.cinema-platforms');
  assert.equal(plan().totals.renderFrames,80);
  assert.ok(!fs.existsSync(cache));
  const before=execute('profiles-before');
  assert.equal(before.above,false);
  assert.equal(before.report.totals.reusedLayouts,0);
  assert.equal(plan().totals.renderFrames,0);
  assert.match(invoke(['focus','--apply','--profile','vertical']),/changed=1/);
  const adjusted=plan();
  assert.deepEqual(adjusted.targets.map((t)=>t.plan.renderFrames),[0,14]);
  assert.equal(adjusted.targets[1].plan.bundle.reason,'verified');
  const after=execute('profiles-after',true);
  assert.equal(after.above,true);
  assert.deepEqual(after.report.targets.map((t)=>t.layout.reused),[true,false]);
  assert.equal(after.report.totals.reusedLayouts,1);
  assert.deepEqual(after.report.targets.map((t)=>t.timing.renderFrames),[0,14]);
  assert.equal(after.report.totals.reusedFrames,66);
  assert.equal(after.report.totals.bundleMs,0);
  assert.equal(after.report.totals.reusedMasters,1);
  assert.equal(after.report.targets[0].timing.stitchMs,0);
  assert.equal(after.report.targets[0].masterReuse,'verified');
  assert.equal(after.report.targets[1].timing.reusedMaster,false);
  assert.equal(before.report.targets[0].media.sha256,after.report.targets[0].media.sha256);
  assert.notEqual(before.report.targets[1].media.sha256,after.report.targets[1].media.sha256);
  await testBatchPage(dir,invoke);
  assert.equal(plan().totals.renderFrames,0);
  const held=path.join(cache,'held');
  const vertical=path.join(cache,'vertical');
  fs.renameSync(vertical,held);
  write(vertical,'fixture');
  try {
    invoke([...flags,'--out-dir','out/partial-batch'],1);
  } finally {
    fs.unlinkSync(vertical);
    fs.renameSync(held,vertical);
  }
  const failed=path.join(dir,'out/partial-batch/platforms.json');
  assert.deepEqual(json(failed).targets.map((t)=>t.status),['ready','failed']);
  assert.match(invoke(['review','--batch',failed],1),/失败画幅/);
  const retry=['platforms','--retry-from',failed,'--allow-silent','--browser-executable',binary,
    '--concurrency','1','--out-dir','out/retried'];
  const landscape=path.join(cache,'landscape');
  fs.renameSync(landscape,held);
  try {
    const dry=JSON.parse(invoke([...retry,'--dry-run']).split('PLATFORM_PLAN_JSON=')[1].split(/\r?\n/)[0]);
    assert.deepEqual(dry.retryTargets,['vertical']);
    assert.equal(dry.targets[0].masterReuse,'previous-batch');
    assert.ok(!fs.existsSync(path.join(dir,'out/retried')));
    invoke(retry);
    assert.ok(!fs.existsSync(landscape));
    const recovered=json(path.join(dir,'out/retried/platforms.json'));
    assert.equal(recovered.totals.completed,2);
    assert.equal(recovered.totals.failed,0);
    assert.equal(recovered.targets[0].media.sha256,after.report.targets[0].media.sha256);
    assert.equal(recovered.targets[0].timing.stitchMs,0);
    assert.equal(recovered.targets[0].masterReuse,'previous-batch');
    const old=path.join(dir,'out/partial-batch/landscape/output.mp4');
    fs.appendFileSync(old,'changed');
    assert.match(invoke([...retry.slice(0,-2),'--dry-run','--out-dir','out/refuse'],1),/已失效/);
    console.log('STUDIO_BATCH_RECOVERY_OK=1');
  } finally { fs.renameSync(held,landscape); }
  const state=json(path.join(cache,'vertical/segments_state.json'));
  fs.appendFileSync(path.join(cache,'vertical',state.segments['act-4'].fileName),'changed');
  const damaged=plan();
  assert.equal(damaged.targets[0].plan.renderFrames,0);
  assert.deepEqual(damaged.targets[1].plan.tasks.filter((t)=>t.renderFrames).map((t)=>t.reason),['media-changed']);
  console.log('STUDIO_SMART_PLATFORMS_OK=1');
}

async function testBatchPage(dir,invoke){
  const folder=path.join(dir,'out/profiles-after');
  const page=path.join(folder,'review/index.html');
  const batch=path.join(folder,'platforms.json');
  const html=read(page);
  assert.ok(!html.includes(dir) && !html.includes('frame.png') && !html.includes('project_choices.json'));
  const downloads=path.join(root,'batch-export');
  fs.mkdirSync(downloads);
  let doc;
  await browserSession(binary,page,downloads,async ({call,evaluate,until,wait,reload})=>{
    const click=(id)=>evaluate('document.getElementById('+JSON.stringify(id)+').click()');
    const ready=(f)=>until("document.getElementById('load').hidden && !document.querySelector('video').seeking && Math.abs(document.querySelector('video').currentTime*10-"+f+")<.2");
    await ready(0);
    await evaluate("document.querySelector('#seek').value=15;document.querySelector('#seek').dispatchEvent(new Event('input'))");
    await ready(15);
    await evaluate("document.querySelector('[data-profile=vertical]').click()");
    await ready(15);
    const rect=await evaluate("document.querySelector('#screen').getBoundingClientRect().toJSON()");
    assert.ok(rect.height>rect.width);
    for (const type of ['mousePressed','mouseReleased']) await call('Input.dispatchMouseEvent',
      {type,x:rect.x+rect.width*.37,y:rect.y+rect.height*.4,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1});
    await evaluate("document.querySelector('#note').value='竖屏标记';document.querySelector('[data-profile=landscape]').click()");
    assert.equal(await evaluate("document.querySelector('#tabs .active').dataset.profile"),'vertical');
    await click('add');
    await evaluate("document.querySelector('[data-profile=landscape]').click()");
    await ready(15);
    await click('next');
    await ready(16);
    await evaluate("document.querySelector('#note').value='横屏整帧'");
    await click('add');
    await click('export');
    for (let i=0;i<100 && !doc;i++){
      const name=fs.readdirSync(downloads).find((n)=>/^batch-review-[a-f0-9]+\.json$/.test(n));
      if (name) doc=json(path.join(downloads,name));
      else await wait(75);
    }
    assert.deepEqual(doc?.notes.map((n)=>[n.profile,n.frame,n.sceneId]),[['vertical',15,'act-2'],['landscape',16,'act-2']]);
    assert.ok(Math.abs(doc.notes[0].x-.37)<.01 && Math.abs(doc.notes[0].y-.4)<.01);
    assert.equal(doc.notes[1].x,null);
    await reload();
    await until("document.querySelectorAll('article').length===2");
    await evaluate("document.querySelector('article button').click()");
    await ready(15);
    assert.equal(await evaluate("document.querySelectorAll('#marks .pin').length"),1);
    await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,mobile:true,deviceScaleFactor:1});
    await until("document.documentElement.clientWidth===390");
    assert.ok(await evaluate("document.documentElement.scrollWidth<=390"));
  },"document.querySelector('#movie')?.readyState>=2");
  const file=path.join(downloads,'review-test.json');
  const args=['feedback','--batch',batch,'--import-review',file];
  const store=path.join(dir,'project_choices.json');
  const before=hash(store);
  write(file,JSON.stringify(doc));
  assert.match(invoke([...args,'--dry-run']),/changed=2/);
  assert.equal(hash(store),before);
  assert.match(invoke(args),/changed=2/);
  const imported=hash(store);
  assert.match(invoke(args),/changed=0/);
  assert.equal(hash(store),imported);
  const receipt=path.join(folder,'landscape/gate4.json');
  const original=fs.readFileSync(receipt);
  const altered=json(receipt);
  altered.frameGlitchAudit.skipped=true;
  altered.frameGlitchAudit.scannedFrames=0;
  write(receipt,JSON.stringify(altered));
  try {
    assert.match(invoke(['review','--batch',batch],1),/质检凭据/);
    assert.match(invoke(args,1),/质检凭据/);
    assert.equal(hash(store),imported);
  } finally { fs.writeFileSync(receipt,original); }
  for(const bad of [{...doc,batch:'0'.repeat(64)},{...doc,notes:[{...doc.notes[0],profile:'landscape'}]},
    {...doc,notes:[{...doc.notes[1],revision:2,note:'新修改'},{...doc.notes[0],x:0,revision:2}]}]){
    write(file,JSON.stringify(bad));
    invoke(args,1);
    assert.equal(hash(store),imported);
  }
  const rows=json(store).feedbackLog;
  assert.equal(rows.find((r)=>r.note==='竖屏标记').compId,'MainComposition-Vertical');
  assert.equal(rows.find((r)=>r.note==='横屏整帧').compId,'MainComposition-Landscape');
  console.log('STUDIO_BATCH_REVIEW_OK=1');
}

async function testDiagnostics() {
  assert.equal(classifyFailure('Error: You specified port 3110 to be used for the HTTP server, but it is not available.').category,'port');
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

function testAttention() {
  const g=createGeometry();
  const keys=[{t:0,x:.2,y:.8},{t:.5,x:.5,y:.2},{t:1,x:.8,y:.8}];
  assert.ok(g.validPath(keys,.2,.8));
  for (const invalid of [[],[keys[0]],keys.slice().reverse(),[keys[0],keys[0],keys[2]],
    [keys[0],{...keys[1],x:1.1},keys[2]],[keys[0],{...keys[1],extra:1},keys[2]]]) {
    assert.equal(g.validPath(invalid,.2,.8),false);
  }
  assert.deepEqual(g.focusAt(keys,g.frameTime(13,3,24)),{x:.5,y:.2});
  assert.equal(g.focusAt(keys,g.frameTime(23,3,24)).x,.8);
  assert.equal(g.focusAt(keys,g.frameTime(2,3,24)).x,.2);
  assert.equal(g.frameTime(17,17,18),0);
  assert.ok(Math.abs(g.focusAt(keys,.125).x-.246875)<1e-9);
  const data={schema:'cinema-batch-review/1',batch:'batch',frames:30,views:[{profile:'feed',id:'feed-id'}],
    scenes:[{id:'shot',start:0,end:30}]};
  const note={profile:'feed',sourceId:'feed-id',frame:12,id:'a'.repeat(32),status:'pending',revision:1,note:'意见',x:null,y:null};
  const notes=(rows)=>batchNotes({schema:data.schema,batch:data.batch,notes:rows},data);
  assert.equal(notes([note])[0].sceneId,'shot');
  for (const rows of [[note,note],[{...note,profile:'vertical'}],[{...note,frame:30}],[{...note,sceneId:'fake'}]]) {
    assert.throws(()=>notes(rows));
  }
  console.log('STUDIO_KEYFRAME_GEOMETRY_OK=1');
  const rgba=Buffer.alloc(96*96*4);
  for (let i=3;i<rgba.length;i+=4) rgba[i]=255;
  assert.equal(estimateFocus(rgba).usable,false);
  const paint=(x0,y0)=>{
    for (let y=y0-8;y<y0+8;y++) for (let x=x0-8;x<x0+8;x++) {
      rgba.set([235,154,33,255],(y*96+x)*4);
    }
  };
  paint(22,30);
  const one=estimateFocus(rgba);
  assert.ok(one.usable && Math.abs(one.x-22/96)<.035 && Math.abs(one.y-30/96)<.035);
  assert.deepEqual(one,estimateFocus(rgba));
  paint(74,66);
  assert.equal(estimateFocus(rgba).reason,'competing');
  assert.throws(()=>estimateFocus(rgba.subarray(0,200)),/RGBA/);
  console.log('STUDIO_FOCUS_ANALYSIS_OK=1');
}

async function testFocusBoard() {
  const dir=path.join(root,'focal');
  cmd([script('init-project'),dir,'--engines','minimal','--fonts','none','--duration','8','--fps','12']);
  const run=(args=[],code=0)=>cmd([runner,'focus','--project',dir,...args],code);
  const plan=(args=[])=>JSON.parse(run([...args,'--dry-run']).split('FOCUS_PLAN_JSON=')[1].split(/\r?\n/)[0]);
  assert.equal(plan().images,0);
  const img=path.join(dir,'public','image-private-name.png');
  cmd(['-v','error','-nostdin','-f','lavfi','-i','color=c=black:s=480x270:d=1',
    '-vf','drawbox=x=330:y=48:w=72:h=62:color=gold:t=fill','-frames:v','1',img],0,'ffmpeg');
  const tl=path.join(dir,'src/data/timeline.ts');
  const original=read(tl);
  const edited=original.replace("id: 'act-1',","id: 'act-1', visual:'image-private-name.png',")
    .replace("id: 'act-2',","id: 'act-2', visual:{src:'image-private-name.png',focusX:.22,focusY:.44},")
    .replace('第一幕 · 光点凝魂与开篇定调','</script><script>window.injected=1</script>');
  write(tl,edited);
  const before=snap(dir);
  const expected=plan(['--apply']);
  assert.equal(expected.frames,96);
  assert.equal(expected.fps,12);
  assert.equal(expected.scenes[0].startFrame,0);
  assert.equal(expected.scenes.at(-1).endExclusive,96);
  assert.equal(expected.images,2);
  assert.equal(expected.uniqueImages,1);
  assert.equal(expected.changed,1);
  assert.ok(expected.scenes[0].auto.x>.70 && expected.scenes[0].auto.y<.4);
  assert.ok(expected.scenes[1].current.locked);
  assert.deepEqual(snap(dir),before);
  assert.match(run(['--apply','--import','x'],1),/不可混用/);
  assert.match(run(['--apply','--profile','landscape,vertical'],1),/单一画幅/);
  assert.match(run(['--profile','vertical'],1),/单一画幅/);
  assert.match(run(['--apply','--profile','unknown'],1),/未知目标平台/);
  run();
  const page=path.join(dir,'out/focus/index.html');
  assert.ok(!read(page).includes('image-private-name.png') && !read(page).includes(root));
  assert.ok(!read(page).includes('</script><script>window.injected'));
  let doc;
  await browserSession(binary,page,root,async ({call,evaluate,until,wait})=>{
    await until("document.getElementById('source').naturalWidth>0 && document.querySelectorAll('.preview').length===5");
    const click=(id)=>evaluate('document.getElementById('+JSON.stringify(id)+').click()');
    assert.equal(await evaluate('typeof window.injected'),'undefined');
    assert.equal(await evaluate("document.querySelectorAll('#rail button').length"),4);
    const set=(id,v,event='change')=>evaluate(`(()=>{const el=document.getElementById('${id}');el.value=${JSON.stringify(v)};el.dispatchEvent(new Event('${event}'));})()`);
    const seek=(n)=>set('seek',n,'input');
    const positions=()=>evaluate("Array.from(document.querySelectorAll('#profiles .hero img:last-child')).map((img)=>img.style.objectPosition)");
    const transforms=()=>evaluate("Array.from(document.querySelectorAll('#profiles .hero img:last-child')).map((img)=>img.style.transform)");
    assert.equal(await evaluate("document.getElementById('seek').max"),'95');
    await seek(0);
    const first=await transforms();
    const captions=()=>evaluate("Array.from(document.querySelectorAll('#profiles .sub')).map((el)=>el.textContent)");
    await seek(9);
    assert.deepEqual(await captions(),Array(5).fill(''));
    await seek(10);
    assert.ok((await captions()).every((s)=>s.includes('请替换') && s.includes('Replace with real narration')));
    assert.equal(first.length,5);
    assert.ok((await transforms()).every((t,i)=>t!==first[i]));
    const initial=await positions();
    await set('scope','vertical');
    await set('x',23);
    const scoped=await positions();
    assert.ok(scoped.every((v,i)=>i===1?v!==initial[i]:v===initial[i]));
    await click('reset');
    assert.deepEqual(await positions(),initial);
    await click('undo');
    assert.deepEqual(await positions(),scoped);
    await click('undo');
    assert.deepEqual(await positions(),initial);
    await set('scope','shared');
    await seek(expected.scenes[1].startFrame-1);
    assert.deepEqual(await captions(),Array(5).fill(''));
    assert.equal(await evaluate("document.querySelector('#rail button').getAttribute('aria-current')"),'true');
    await click('play');
    await until("document.querySelectorAll('#rail button')[1].getAttribute('aria-current')==='true'");
    await click('play');
    await seek(10);
    await until("document.getElementById('source').naturalWidth>0");
    assert.equal(await evaluate("document.getElementById('play').getAttribute('aria-pressed')"),'false');
    await click('all');
    assert.ok(await evaluate("document.getElementById('x').valueAsNumber>70"));
    await click('undo');
    assert.equal(await evaluate("document.getElementById('x').valueAsNumber"),50);
    const box=await evaluate("document.getElementById('canvas').getBoundingClientRect().toJSON()");
    for (const [type,x,y] of [['mousePressed',.6,.4],['mouseMoved',.2,.7],['mouseReleased',.2,.7]]) {
      await call('Input.dispatchMouseEvent',{type,x:box.x+x*box.width,y:box.y+y*box.height,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
    }
    await click('lock');
    assert.equal(await evaluate("document.getElementById('rx').disabled"),true);
    await evaluate("document.querySelector('#profiles button').click()");
    assert.equal(await evaluate("document.querySelector('dialog').open"),true);
    await click('close');
    await click('export');
    for(let i=0;i<100;i++) {
      const name=fs.readdirSync(root).find((s)=>/^focus-[a-f0-9]+\.json$/.test(s));
      if (name) { doc=json(path.join(root,name)); break; }
      await wait(75);
    }
    assert.equal(doc?.edits?.length,1);
    assert.ok(Math.abs(doc.edits[0].x-.2)<.01 && Math.abs(doc.edits[0].y-.7)<.01);
    assert.equal(doc.edits[0].locked,true);
    assert.ok(!JSON.stringify(doc).includes('image-private-name'));
    await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,mobile:true,deviceScaleFactor:1});
    await until("document.documentElement.clientWidth===390");
    assert.ok(await evaluate('document.documentElement.scrollWidth<=390'));
  }, "document.body.dataset.ready==='true'");
  const input=path.join(dir,'edits.json');
  const args=['--import','edits.json'];
  for (const bad of [{...doc,edits:[...doc.edits,...doc.edits]}, {...doc,source:'0'.repeat(64)},
    {...doc,edits:[{...doc.edits[0],x:2}]}, {...doc,edits:[{...doc.edits[0],extra:'unknown'}]},
    {...doc,edits:[{...doc.edits[0],profile:'__proto__'}]},
    {...doc,edits:[{...doc.edits[0],profile:'vertical'},{...doc.edits[0],profile:'vertical'}]},
    {...doc,edits:[{key:doc.edits[0].key,origin:'inherit',unlock:false}]}]) {
    write(input,JSON.stringify(bad));
    run(args,1);
    assert.ok(!fs.existsSync(path.join(dir,'project_choices.json')));
  }
  write(input,JSON.stringify(doc));
  assert.equal(plan(args).changed,1);
  const migrated = path.join(root,'focal-pack');
  cmd([script('project-pack'),'--project',dir,'--out',migrated]);
  cmd([script('project-pack'),'--verify',migrated,'--require-complete']);
  write(path.join(migrated,'pnpm-lock.yaml'),'lockfileVersion: "9.0"\n');
  const moved = cmd([runner,'focus','--project',migrated,'--import',input,'--dry-run']);
  assert.match(moved,/changed=1/);
  await testProfileChoices(migrated,doc);
  const moduleFile = path.join(dir,'src/data/projectChoices.ts');
  const initial = read(moduleFile);
  const local = initial.replace(' = {};',' = {"variant":"B"} as Partial<MainCompositionProps>;');
  assert.notEqual(initial,local);
  write(moduleFile,local);
  assert.match(run(args,1),/选片与工程记录不一致/);
  assert.equal(read(moduleFile),local);
  assert.ok(!fs.existsSync(path.join(dir,'project_choices.json')));
  write(moduleFile,initial);
  await testKeyframeEditor(dir,page,run);
  run(args);
  const stored=path.join(dir,'project_choices.json');
  const chosen=json(stored);
  assert.equal(chosen.current.sceneOverrides['act-1'].frameFocus.locked,true);
  assert.equal(chosen.current.sceneOverrides['act-2'],undefined);
  assert.equal(plan(['--apply']).changed,0);
  const old=hash(stored);
  assert.match(run(args),/changed=0/);
  assert.equal(hash(stored),old);
  write(input,JSON.stringify({...doc,edits:[{...doc.edits[0],x:.65,unlock:true}]}));
  assert.match(run(args,1),/已更新/);
  assert.equal(hash(stored),old);
  const mf=path.join(dir,'out/check-focus.json');
  cmd([runner,'manifest','--project',dir,'--out',mf]);
  assert.equal(json(mf).scenes[0].visual.focusX,doc.edits[0].x);
  cmd([runner,'choice','rollback','--project',dir,'--scene','act-1']);
  assert.ok(!json(stored).current.sceneOverrides?.['act-1']?.frameFocus);
  assert.match(run(['--apply']),/changed=1/);
  assert.equal(json(stored).current.sceneOverrides['act-1'].frameFocus.origin,'auto');
  assert.equal(plan(['--clear','act-1']).changed,1);
  assert.match(run(['--clear','act-1']),/changed=1/);
  assert.equal(plan(['--clear','act-1']).changed,0);
  assert.match(run(['--clear','missing'],1),/有效的镜头/);
  assert.equal(read(tl),edited);
  console.log('STUDIO_FOCUS_BOARD_OK=1');
}

async function testKeyframeEditor(dir,page,run) {
  const folder=path.join(root,'keyframes');
  fs.mkdirSync(folder);
  let doc;
  await browserSession(binary,page,folder,async ({evaluate,until,wait})=>{
    const click=(id)=>evaluate('document.getElementById('+JSON.stringify(id)+').click()');
    const set=(id,value,evt='change')=>evaluate(`(()=>{const el=document.getElementById('${id}');el.value=${JSON.stringify(value)};el.dispatchEvent(new Event('${evt}'));})()`);
    await until("document.getElementById('source').naturalWidth>0");
    await set('scope','vertical');
    await click('animate');
    await set('x',20);
    await set('seek',26,'input');
    await set('x',80);
    await set('seek',13,'input');
    assert.equal(await evaluate("document.querySelector('#x').valueAsNumber"),50);
    await click('insert');
    await set('y',37);
    const positions=await evaluate("Array.from(document.querySelectorAll('#profiles .hero img:last-child')).map((img)=>img.style.objectPosition)");
    assert.deepEqual(positions,['50% 50%','50% 37%','50% 50%','50% 50%','50% 50%']);
    await click('remove');
    assert.equal(await evaluate("document.querySelectorAll('#keyList button').length"),2);
    await click('undo');
    assert.equal(await evaluate("document.querySelectorAll('#keyList button').length"),3);
    await click('lock');
    assert.ok(await evaluate("document.querySelector('#animate').disabled && document.querySelector('#remove').disabled"));
    await click('export');
    for (let i=0;i<100 && !doc;i++){
      const f=fs.readdirSync(folder).find((n)=>/^focus-[a-f0-9]+\.json$/.test(n));
      if(f)doc=json(path.join(folder,f));
      else await wait(75);
    }
  },"document.body.dataset.ready==='true'");
  assert.equal(doc.edits.length,1);
  const e=doc.edits[0];
  assert.equal(e.profile,'vertical');
  assert.deepEqual(e.keyframes,[{t:0,x:.2,y:.5},{t:.5,x:.5,y:.37},{t:1,x:.8,y:.5}]);
  const file=path.join(folder,'apply.json');
  const args=['--import',file];
  write(file,JSON.stringify(doc));
  assert.match(run([...args,'--dry-run']),/changed=1/);
  for(const changed of [{...e,x:.3},{...e,origin:'auto'},{...e,keyframes:e.keyframes.slice().reverse()},
    {...e,keyframes:[e.keyframes[0],{t:.001,x:.3,y:.2},e.keyframes[2]]}]) {
    write(file,JSON.stringify({...doc,edits:[changed]}));
    assert.match(run(args,1),/关键帧/);
  }
  assert.ok(!fs.existsSync(path.join(dir,'project_choices.json')));
  console.log('STUDIO_KEYFRAME_EDITOR_OK=1');
}

async function testProfileChoices(dir,doc) {
  const tool=path.join(dir,'scripts/qa-gate-runner.mjs');
  const run=(args,code=0)=>cmd([tool,'focus','--project',dir,...args],code);
  const input=path.join(dir,'variants-focus.json');
  const choices=path.join(dir,'project_choices.json');
  const moduleFile=path.join(dir,'src/data/projectChoices.ts');
  const first=doc.edits[0];
  const local={...first,profile:'vertical',x:.79,y:.22};
  write(input,JSON.stringify({...doc,edits:[first,local]}));
  const apply=['--import',input];
  assert.match(run(apply),/changed=2/);
  const raw=json(choices);
  assert.equal(raw.revision,1);
  assert.equal(raw.history.length,1);
  const stable=[hash(choices),hash(moduleFile)];
  assert.match(run(apply),/changed=0/);
  assert.deepEqual([hash(choices),hash(moduleFile)],stable);
  const getFocus=(profile)=>{
    const out=path.join(dir,'out','manifest-'+profile+'.json');
    cmd([tool,'manifest','MainComposition-'+profile,'--project',dir,'--out',out]);
    return json(out).scenes[0].visual.focusX;
  };
  assert.equal(getFocus('Vertical'),local.x);
  for (const name of ['Feed','Square','Landscape','Cinema']) assert.equal(getFocus(name),first.x);
  assert.match(run(['--apply','--profile','douyin','--dry-run']),/changed=0/);
  run(['--out-dir','out/again']);
  const folder=path.join(root,'scoped-export');
  fs.mkdirSync(folder);
  await browserSession(binary,path.join(dir,'out/again/index.html'),folder,async ({evaluate,until,wait})=>{
    await until("document.querySelector('#source').naturalWidth>0");
    await evaluate("document.querySelector('#scope').value='vertical'; document.querySelector('#scope').dispatchEvent(new Event('change'))");
    assert.equal(await evaluate("document.querySelector('#x').valueAsNumber"),79);
    assert.ok(await evaluate("document.querySelector('#reset').disabled"));
    await evaluate("for (const id of ['lock','reset','export']) document.getElementById(id).click()");
    assert.ok(Math.abs(await evaluate("document.querySelector('#x').valueAsNumber")-first.x*100)<.01);
    let saved;
    for(let i=0;i<100 && !saved;i++) {
      const name=fs.readdirSync(folder).find((s)=>/^focus-[a-f0-9]+\.json$/.test(s));
      if (name) saved=json(path.join(folder,name));
      else await wait(75);
    }
    const reset={key:first.key,profile:'vertical',origin:'inherit',unlock:true};
    assert.deepEqual(saved?.edits,[reset]);
    write(input,JSON.stringify({...saved,edits:[{...first,x:.33,unlock:true},{...reset,unlock:false}]}));
    assert.match(run(apply,1),/已锁定/);
    assert.deepEqual([hash(choices),hash(moduleFile)],stable);
    write(input,JSON.stringify(saved));
  },"document.body.dataset.ready==='true'");
  assert.match(run(apply),/changed=1/);
  assert.equal(getFocus('Vertical'),first.x);
  assert.equal(json(choices).current.sceneOverrides['act-1'].frameFocusByProfile,undefined);
  cmd([tool,'choice','rollback','--scene','act-1','--project',dir]);
  assert.equal(getFocus('Vertical'),local.x);
  assert.match(run(['--clear','act-1','--profile','vertical']),/changed=1/);
  assert.match(run(['--clear','act-1','--profile','vertical']),/changed=0/);
  assert.equal(getFocus('Vertical'),first.x);
  console.log('STUDIO_PROFILE_CHOICES_OK=1');
}

try {
  testAttention();
  if (typeRoot) await testFocusBoard();
  testLayout();
  testReviewSchema();
  await testProduction();
  await testDiagnostics();
  testUpgrade();
  testPublishedUpgrade();
  if (typeRoot) await testIntegration();
  console.log('STUDIO_REGRESSION_OK=1');
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

async function browserSession(binary, pageFile, temp, callback, ready = "document.readyState==='complete' && document.getElementById('video')?.readyState>=2") {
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
      await until(ready);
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
  // 端口在分配与真正监听之间被抢占，不能在原端口重试或降低页面并发。
  const priorReports=new Set(fs.readdirSync(folder));
  write(path.join(cliDir, 'remotion-cli.js'), [
    "const fs=require('fs');",
    "const port=process.argv.find(v=>v.startsWith('--port='))?.slice(7);",
    "const pages=process.argv.find(v=>v.startsWith('--concurrency='));",
    "fs.appendFileSync('ports.jsonl',JSON.stringify({port,pages})+'\\n');",
    "if (!fs.existsSync('occupied')) { fs.writeFileSync('occupied',port); console.error('Error: You specified port '+port+' to be used for the HTTP server, but it is not available.'); process.exit(1); }",
    "if (port===fs.readFileSync('occupied','utf8')) process.exit(2);",
    "fs.copyFileSync('one.mp4',process.argv.find((arg)=>arg.endsWith('.mp4')));",
  ].join('\n'));
  const forced=[...args,'--base-port','3820','--force-rebuild'];
  forced[forced.indexOf('--concurrency')+1]='2';
  cmd(forced);
  const ports=read(path.join(dir,'ports.jsonl')).trim().split(/\r?\n/).map((line)=>JSON.parse(line));
  assert.equal(ports.length,3);
  assert.notEqual(ports[0].port,ports[1].port);
  assert.ok(ports.every((row)=>Number(row.port)>=3820 && row.pages==='--concurrency=2'));
  const recovered=json(path.join(folder,fs.readdirSync(folder).find((name)=>!priorReports.has(name))));
  assert.equal(recovered.status,'completed');
  assert.equal(recovered.firstFailure.category,'port');
  assert.equal(recovered.finalFailure,null);
  assert.equal(recovered.retries,1);
  console.log('STUDIO_PORT_REASSIGNED_OK=1');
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
