#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('./qa-gate-runner.mjs', import.meta.url));
const reportName = 'render-variants-report.json';
const maxPlanBytes = 512 * 1024;
const workPrefix = 'render-variants-';

const usage = `Usage:
  node render-variants.mjs --project <dir> --plan <plan.json> [--out-dir <new-dir>] [--dry-run]
  node render-variants.mjs --help

Plan v1:
  {"version":1,"composition":"MainComposition","entry":"src/index.tsx","muted":true,"baseProps":{},"variants":[
    {"id":"base","props":{}},
    {"id":"short-copy","props":{"headline":"Short copy"},"reuseFrom":"base","affectedScenes":["a"]}
  ]}

Variants without a reuse mapping render in full. A reuse mapping is an explicit promise that all
other scenes (including their audio, credits, and shared inputs) are unchanged. Reuse requires an
earlier successful variant and identical scene timing/specs. Use --dry-run before rendering.
The output directory must not already exist (relative --out-dir resolves against --project). Reports never include raw props or absolute paths.`;

function fail(message) {
  throw new Error(message);
}
function parseArgs(args) {
  const values = {};
  for (let i = 0; i < args.length; i += 1) {
    const key = args[i];
    if (!['--project', '--plan', '--out-dir', '--dry-run', '--help'].includes(key)) fail(`Unknown option: ${key}`);
    if (Object.hasOwn(values, key)) fail(`Repeated option: ${key}`);
    if (key === '--dry-run' || key === '--help') values[key] = true;
    else {
      const value = args[++i];
      if (typeof value !== 'string' || !value.trim() || value.startsWith('--')) fail(`Missing value for ${key}`);
      values[key] = value;
    }
  }
  if (!values['--help'] && !values['--plan']) fail('--plan <plan.json> is required');
  return values;
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function keys(value, allowed, name) {
  if (!object(value)) fail(`${name} must be an object`);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`Unknown key ${name}.${key}`);
}
function safeProps(value, name, depth = 0) {
  if (depth > 24) fail(`${name} is nested too deeply`);
  if (Array.isArray(value)) {
    for (const item of value) safeProps(item, name, depth + 1);
  } else if (object(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) fail(`Unsupported key in ${name}`);
      safeProps(item, name, depth + 1);
    }
  } else if (typeof value === 'number' && !Number.isFinite(value)) fail(`Non-finite number in ${name}`);
}
function portSafeId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id) &&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(id) &&
    id.toLowerCase() !== 'render-variants-report';
}
function propsObject(value, label) {
  if (value === undefined) return {};
  if (!object(value)) fail(`${label} must be an object`);
  safeProps(value, label);
  return value;
}
function parsePlan(planPath) {
  const stat = fs.statSync(planPath);
  if (!stat.isFile() || stat.size > maxPlanBytes) fail('Plan must be a JSON file smaller than 512 KiB');
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8').replace(/^\uFEFF/, ''));
  keys(plan, ['version', 'composition', 'entry', 'muted', 'baseProps', 'variants'], 'plan');
  if (plan.version !== 1) fail('plan.version must be 1');
  const composition = plan.composition ?? 'MainComposition';
  if (typeof composition !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(composition)) fail('Invalid plan.composition');
  if (plan.entry !== undefined && (typeof plan.entry !== 'string' || !plan.entry.trim() ||
    !/\.(?:[mc]?jsx?|tsx?)$/i.test(plan.entry))) fail('plan.entry must be a project-relative JS/TS file');
  if (plan.muted !== undefined && typeof plan.muted !== 'boolean') fail('plan.muted must be a boolean');
  if (!Array.isArray(plan.variants) || plan.variants.length < 1 || plan.variants.length > 24) fail('Plan must have 1–24 variants');
  const baseProps = propsObject(plan.baseProps, 'baseProps');
  const seen = new Set();
  const prior = new Set();
  const variants = plan.variants.map((v, index) => {
    const label = `variants[${index}]`;
    keys(v, ['id', 'props', 'reuseFrom', 'affectedScenes'], label);
    if (!portSafeId(v.id) || seen.has(v.id.toLowerCase())) fail(`Invalid or duplicate portable ID in ${label}`);
    seen.add(v.id.toLowerCase());
    if ((v.reuseFrom === undefined) !== (v.affectedScenes === undefined)) fail(`${label} must provide both reuseFrom and affectedScenes, or neither`);
    if (v.reuseFrom !== undefined) {
      if (!prior.has(v.reuseFrom)) fail(`${label}.reuseFrom must name an earlier variant exactly`);
      if (!Array.isArray(v.affectedScenes) || v.affectedScenes.length < 1 || v.affectedScenes.length > 64 ||
        v.affectedScenes.some((s) => typeof s !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,95}$/u.test(s)) ||
        new Set(v.affectedScenes).size !== v.affectedScenes.length) fail(`Invalid or duplicate affectedScenes in ${label}`);
    }
    prior.add(v.id);
    const props = { ...baseProps, ...propsObject(v.props, `${label}.props`) };
    // Shared scene maps are merged by key, with sceneOverrides merged two levels deep per scene ID.
    const localProps = v.props ?? {};
    if (object(baseProps.sceneVariants) && object(localProps.sceneVariants)) {
      props.sceneVariants = { ...baseProps.sceneVariants, ...localProps.sceneVariants };
    }
    if (object(baseProps.sceneOverrides) && object(localProps.sceneOverrides)) {
      const mergedOverrides = { ...baseProps.sceneOverrides };
      for (const [sid, patch] of Object.entries(localProps.sceneOverrides)) {
        if (object(mergedOverrides[sid]) && object(patch)) {
          mergedOverrides[sid] = { ...mergedOverrides[sid], ...patch };
        } else {
          mergedOverrides[sid] = patch;
        }
      }
      props.sceneOverrides = mergedOverrides;
    }
    return { id: v.id, props, reuseFrom: v.reuseFrom ?? null, affectedScenes: v.affectedScenes ?? [] };
  });
  return { composition, entry: plan.entry, muted: plan.muted ?? false, variants };
}
function childPath(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}
function entryFor(project, requested) {
  const entry = requested ?? ['src/index.ts', 'src/index.tsx', 'src/index.js', 'src/index.jsx']
    .find((item) => fs.statSync(path.join(project, item), { throwIfNoEntry: false })?.isFile());
  if (!entry || path.isAbsolute(entry)) fail('Missing project-relative Remotion entry file');
  const resolved = path.resolve(project, entry);
  if (!childPath(project, resolved) || !fs.statSync(resolved, { throwIfNoEntry: false })?.isFile() ||
    !childPath(project, fs.realpathSync(resolved))) fail('Entry must be a real file within the project');
  return path.relative(project, resolved).split(path.sep).join('/');
}
function resolvedOutputPath(request) {
  let cursor = request;
  const suffix = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cursor), ...suffix);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      const parent = path.dirname(cursor);
      if (cursor === parent) throw error;
      suffix.unshift(path.basename(cursor));
      cursor = parent;
    }
  }
}
function runRunner(args, verbose) {
  const result = spawnSync(process.execPath, [runner, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (verbose || result.status !== 0) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }
  if (result.error) throw result.error;
  if (result.status !== 0) fail(`Runner ${args[0]} failed (exit ${result.status ?? result.signal})`);
  return result.stdout || '';
}
function sameOrChildPath(root, candidate) {
  const rel = path.relative(root, candidate);
  const normRel = process.platform === 'win32' ? rel.toLowerCase() : rel;
  return normRel === '' || (normRel !== '..' && !normRel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
function getManifest(plan, variant, project, directory) {
  const output = path.join(directory, `${variant.id}-manifest.json`);
  const propFile = path.join(directory, `${variant.id}-props.json`);
  fs.rmSync(output, { force: true });
  fs.writeFileSync(propFile, JSON.stringify(variant.props), { encoding: 'utf8', mode: 0o600 });
  runRunner(['manifest', plan.composition, '--project', project, '--entry', plan.entry, '--props', propFile, '--out', output], false);
  const m = JSON.parse(fs.readFileSync(output, 'utf8'));
  if (!m.assetHash || !m.propsHash || !Array.isArray(m.scenes) || m.scenes.length === 0) fail(`Variant ${variant.id} requires a valid timeline with scenes`);
  const rawEntryHash = createHash('sha256').update(fs.readFileSync(path.resolve(project, plan.entry))).digest('hex');
  if (typeof m.entryHash !== 'string' || !m.entryHash) m.entryHash = rawEntryHash;
  m._entryFileHash = rawEntryHash;
  return { manifest: m, propFile };
}
function specFrom(m) {
  return JSON.stringify([
    m.compId, m.width, m.height, m.fps, m.durationInFrames, m.showCredit,
    m.contentDurationSec, m.totalDurationSec, m.effectiveCreditDurationSec,
    m.scenes.map(({ id, startSec, endSec }) => [id, startSec, endSec]),
  ]);
}
function verifySnapshot(expected, current) {
  if (expected.assetHash !== current.assetHash || expected.entryHash !== current.entryHash ||
    expected._entryFileHash !== current._entryFileHash ||
    expected.propsHash !== current.propsHash || expected.choiceRevision !== current.choiceRevision ||
    specFrom(expected) !== specFrom(current)) {
    const err = new Error('Project source, choices, or timeline changed during the batch');
    err.code = 'SNAPSHOT_CHANGED';
    throw err;
  }
}
function assignMode(variant, manifest, byId) {
  if (!variant.reuseFrom) return { mode: 'full', reason: 'no_scene_mapping' };
  const ids = new Set(manifest.scenes.map((scene) => scene.id));
  if (manifest.showCredit && manifest.effectiveCreditDurationSec > 0) ids.add('credit');
  if (variant.affectedScenes.some((id) => !ids.has(id))) fail(`Variant ${variant.id}: unknown affected scene ID`);
  const base = byId.get(variant.reuseFrom)?.manifest;
  if (!base || base.assetHash !== manifest.assetHash || base.entryHash !== manifest.entryHash || specFrom(base) !== specFrom(manifest)) {
    return { mode: 'full', reason: 'incompatible_reference_timing_or_assets' };
  }
  if ([...ids].every((id) => variant.affectedScenes.includes(id))) return { mode: 'full', reason: 'all_scenes_affected' };
  return { mode: 'reuse', reason: 'explicit_scene_mapping' };
}
async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
function writeReport(outDir, report) {
  const target = path.join(outDir, reportName);
  const stage = path.join(outDir, `.render-variants-report-${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(stage, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(stage, target);
  } finally {
    fs.rmSync(stage, { force: true });
  }
}
function relativeRecord(entry) {
  return {
    id: entry.variant.id,
    requestedReference: entry.variant.reuseFrom,
    affectedScenes: entry.variant.affectedScenes,
    status: 'pending',
    plannedMode: entry.mode,
    plannedReason: entry.reason,
    file: `${entry.variant.id}.mp4`,
    width: entry.manifest.width,
    height: entry.manifest.height,
    fps: entry.manifest.fps,
    frames: entry.manifest.durationInFrames,
  };
}
function getCounts(segDir) {
  const state = JSON.parse(fs.readFileSync(path.join(segDir, 'segments_state.json'), 'utf8'));
  if (state.status !== 'completed' || typeof state.renderRunId !== 'string' || !state.renderRunId ||
    !object(state.segments) || !Object.keys(state.segments).length ||
    (Array.isArray(state.pendingSegments) && state.pendingSegments.length > 0) ||
    Object.values(state.segments).some((r) => r.status !== 'ready' || r.renderRunId !== state.renderRunId)) fail('Segment run has no complete verified state');
  const stats = { rendered: 0, referenceSlices: 0, verifiedCache: 0 };
  for (const record of Object.values(state.segments)) {
    const kind = record.provenance?.kind;
    if (kind === 'rendered' || (!kind && record.source === 'rendered')) stats.rendered += 1;
    else if (kind === 'patch_master_slice' || (!kind && record.source === 'patched-from-mp4')) stats.referenceSlices += 1;
    else if (kind === 'verified_cache') stats.verifiedCache += 1;
    else fail('Runner did not report a segment source');
  }
  return stats;
}
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args['--help']) {
    console.log(usage);
    return;
  }
  const project = fs.realpathSync(path.resolve(args['--project'] ?? '.'));
  if (!fs.statSync(project).isDirectory()) fail('--project must be a directory');
  const plan = parsePlan(path.resolve(args['--plan']));
  plan.entry = entryFor(project, plan.entry);
  const outputDir = args['--out-dir'] ? path.resolve(project, args['--out-dir']) : path.join(project, 'variants-output');
  const resolved = resolvedOutputPath(outputDir);
  for (const protectedDir of ['.git', 'src', 'public', 'node_modules', 'scripts', 'scratch']) {
    const protectedRoot = resolvedOutputPath(path.join(project, protectedDir));
    if (sameOrChildPath(protectedRoot, resolved)) fail(`Output must not be inside project ${protectedDir}`);
  }
  if (fs.lstatSync(outputDir, { throwIfNoEntry: false })) fail('Output directory already exists; choose a new directory, no files were overwritten');

  const tempRoot = fs.realpathSync(os.tmpdir());
  const working = fs.mkdtempSync(path.join(tempRoot, workPrefix));
  try {
    const entries = new Map();
    let initialSnapshot;
    for (const variant of plan.variants) {
      const { manifest } = getManifest(plan, variant, project, working);
      const snapshot = [manifest.assetHash, manifest.entryHash, manifest._entryFileHash, manifest.choiceRevision].join(':');
      if (initialSnapshot !== undefined && initialSnapshot !== snapshot) fail('Project sources or choices changed during variant preflight');
      initialSnapshot = snapshot;
      const assignment = assignMode(variant, manifest, entries);
      entries.set(variant.id, { variant, manifest, ...assignment });
    }
    const report = {
      schemaVersion: 1,
      composition: plan.composition,
      muted: plan.muted,
      status: args['--dry-run'] ? 'planned' : 'in_progress',
      variants: [...entries.values()].map(relativeRecord),
    };
    if (args['--dry-run']) {
      console.log(JSON.stringify(report, null, 2));
      console.log('RENDER_VARIANTS_DRY_RUN_OK=1');
      return;
    }
    fs.mkdirSync(path.dirname(outputDir), { recursive: true });
    fs.mkdirSync(outputDir);
    writeReport(outputDir, report);
    const completed = new Map();
    let index = 0;
    for (const { variant, manifest, mode, reason } of entries.values()) {
      const record = report.variants[index++];
      const final = path.join(outputDir, record.file);
      const segDir = path.join(working, `segments-${variant.id}`);
      const base = mode === 'reuse' ? completed.get(variant.reuseFrom) : null;
      record.status = 'in_progress';
      record.mode = base ? 'reuse' : 'full';
      record.reason = mode === 'reuse' && !base ? 'reference_did_not_complete' : reason;
      writeReport(outputDir, report);
      try {
        if (base && await digest(base.file) !== base.sha256) fail('Reference video changed after verification');
        const current = getManifest(plan, variant, project, working);
        verifySnapshot(manifest, current.manifest);
        if (base && (base.manifest.assetHash !== current.manifest.assetHash ||
          base.manifest.entryHash !== current.manifest.entryHash ||
          base.manifest._entryFileHash !== current.manifest._entryFileHash ||
          base.manifest.choiceRevision !== current.manifest.choiceRevision)) {
          const err = new Error('Project source or choices changed since reference variant completed');
          err.code = 'SNAPSHOT_CHANGED';
          throw err;
        }
        const runnerArgs = [
          'render-segments', plan.composition, '--project', project, '--entry', plan.entry,
          '--props', current.propFile, '--seg-dir', segDir, '--out', final,
        ];
        if (plan.muted) runnerArgs.push('--muted');
        if (base) runnerArgs.push('--only-scenes', variant.affectedScenes.join(','), '--patch-from', base.file);
        console.log(`[Variants] ${variant.id}: ${record.mode}${base ? ` from ${variant.reuseFrom}` : ''}`);
        const stdout = runRunner(runnerArgs, true);
        if (!stdout.includes('SEGMENTS_RENDER_OK=1') || !fs.statSync(final, { throwIfNoEntry: false })?.isFile()) fail('Runner did not produce a verified video');
        verifySnapshot(manifest, getManifest(plan, variant, project, working).manifest);
        if (base && await digest(base.file) !== base.sha256) fail('Reference video changed while rendering');
        record.segments = getCounts(segDir);
        record.sha256 = await digest(final);
        record.status = 'complete';
        if (base && record.segments.referenceSlices === 0) {
          record.mode = 'full';
          record.reason = 'runner_rebuilt_all_scenes';
        }
        completed.set(variant.id, { file: final, sha256: record.sha256, manifest });
      } catch (error) {
        record.status = 'failed';
        record.failure = error?.code === 'SNAPSHOT_CHANGED' ? 'snapshot_changed_during_batch' : 'render_or_verification_failed';
        if (fs.statSync(final, { throwIfNoEntry: false })?.isFile()) {
          const unverified = `${variant.id}.unverified.mp4`;
          fs.renameSync(final, path.join(outputDir, unverified));
          record.unverifiedFile = unverified;
        }
        delete record.file;
        console.error(`[Variants] ${variant.id}: ${error.message}`);
      }
      writeReport(outputDir, report);
    }
    report.status = completed.size === entries.size ? 'complete' : 'failed';
    writeReport(outputDir, report);
    console.log(`[Variants] ${completed.size}/${entries.size} completed, report: ${reportName}`);
    if (report.status === 'complete') console.log('RENDER_VARIANTS_OK=1');
    else process.exitCode = 1;
  } finally {
    const cleanup = fs.realpathSync(working);
    if (cleanup !== working || path.dirname(cleanup) !== tempRoot || !path.basename(cleanup).startsWith(workPrefix)) {
      console.warn('[Variants] Temporary cleanup refused: work directory no longer resolves to the created location');
    } else {
      fs.rmSync(cleanup, { recursive: true, force: true });
    }
  }
}
main().catch((error) => {
  console.error(`[FAIL] ${error.message}`);
  process.exitCode = 1;
});
