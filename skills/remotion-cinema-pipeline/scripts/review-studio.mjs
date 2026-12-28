#!/usr/bin/env node
// 审片包不含原始路径、props、项目配置或诊断原文。数据和播放器都内嵌，媒体使用相对路径。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';

const manifestKeys = ['compId', 'entryHash', 'assetHash', 'propsHash', 'width', 'height', 'fps', 'durationInFrames'];
function identity(manifest, videoSha256) {
  const entryId = crypto.createHash('sha256').update(manifest.entry).digest('hex');
  return { ...Object.fromEntries(manifestKeys.map((k) => [k, manifest[k]])), entryId, videoSha256 };
}
function readJson(file) {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('审片数据必须是 16 MiB 以内的普通 JSON 文件');
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}
function media(ctx, rel) {
  const file = path.resolve(ctx.projectDir, rel);
  if (!/\.(?:mp4|webm)$/i.test(file) || !ctx.isAssetContainedInProjectDir(ctx.projectDir, file) ||
      !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error('请选择工程内的 MP4 或 WebM 文件');
  return { file, hash: ctx.sha256File(file) };
}
function master(ctx) {
  if (!ctx.manifest.entryHash || !/^[a-z0-9_-]+$/i.test(ctx.manifest.compId)) throw new Error('请检查合成标识与实际入口文件');
  const current = media(ctx, ctx.flags.video || 'out/output.mp4');
  const { record: rec, error } = ctx.readMasterOutput(current.file);
  if (error || (rec !== undefined && (rec.status !== 'completed' || typeof rec.renderRunId !== 'string' || !rec.renderRunId.trim() || rec.sha256 !== current.hash ||
      rec.entry !== ctx.manifest.entry || manifestKeys.some((k) => rec[k] !== ctx.manifest[k])))) {
    throw new Error('母版记录与当前工程或视频不一致，请重新渲染后审片');
  }
  return { ...current, tracked: !!rec, renderRunId:rec?.renderRunId, source: identity(ctx.manifest, current.hash) };
}
function redactInternalText(str) {
  // 凭据可能含空格，尤其是 Authorization 方案名后面的值。不能只遮住第一个单词。
  return str.replace(/\b(?:(?:(?:access|refresh|auth|id)[-_]?)?token|secret|password|passwd|api[-_]?key|authorization|cookie)["']?\s*[:=：][^\r\n]*/gi, '…')
    .replace(/\bBearer\s+[a-z0-9._~+/-]+=*/gi, '…')
    .replace(/(?:file:\/\/|\\\\|\b[a-z]:[\\/]|(?:^|[\s"'(=,|：])(?:\.\.?[\\/]|~[\\/]|\/(?=\S)))[^\r\n]*/gim, '…');
}
export function cleanText(str, max = 500) {
  if (typeof str !== 'string') return '';
  return redactInternalText(str.replace(/[\x00-\x08\x0b-\x1f]/g, ''))
    .replace(/https?:\/\/[^\s]+/gi, '…').slice(0, max);
}
function timeScenes(m) {
  const rows = m.scenes.map((s, index) => ({
    id: cleanText(s.id, Infinity) || 'S' + (index + 1), label: cleanText(s.title || s.name || s.id, 80) || '场景 ' + (index + 1),
    start: Math.max(0, Math.ceil(s.startSec * m.fps - 1e-6)),
    end: Math.min(m.durationInFrames, Math.ceil(s.endSec * m.fps - 1e-6)), index,
  }));
  if (m.showCredit && m.effectiveCreditDurationSec > 0) rows.push({
    id: 'credit', label: '片尾', start: Math.ceil(m.contentDurationSec * m.fps - 1e-6), end: m.durationInFrames, index: rows.length,
  });
  return rows.filter((s) => s.start < s.end);
}

// 同一份校验同时运行在离线网页和反馈导入端。导入只取显式字段，位置、场景、回放区间由工程重算。
export function validateNotes(doc, source) {
  if (doc?.schema !== 'cinema-review/1' || !doc.source ||
      !Object.keys(source).every((k) => doc.source[k] === source[k])) throw new Error('批注来自另一版视频或工程');
  if (!Array.isArray(doc.notes) || doc.notes.length > 2000) throw new Error('批注应为不超过 2000 条的数组');
  const ids = new Set();
  const coord = (v) => Number.isFinite(v) && v >= 0 && v <= 1;
  return doc.notes.map((item, i) => {
    if (!item || typeof item.id !== 'string' || !/^[a-f0-9]{32}$/.test(item.id) || ids.has(item.id) ||
      !Number.isSafeInteger(item.frame) || item.frame < 0 || item.frame >= source.durationInFrames ||
      !Number.isSafeInteger(item.revision) || item.revision < 1 || item.revision > 1000000 ||
      !['pending', 'modified', 'confirmed'].includes(item.status) ||
      !(item.x === null && item.y === null) && !(coord(item.x) && coord(item.y)) ||
      typeof item.note !== 'string' || !item.note.trim() || item.note.length > 2000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(item.note)) {
      throw new Error('第 ' + (i + 1) + ' 条批注无效或 ID 重复');
    }
    ids.add(item.id);
    const { id, frame, x, y, revision, status } = item;
    return { id, frame, x, y, revision, status, note: item.note.trim() };
  });
}
function fromEntry(row) {
  const { id, frame, x, y, revision, status } = row.review;
  return { id, frame, x, y, revision, status, note: row.note };
}
export function importReview(ctx, existing, format) {
  const { manifest: m, flags } = ctx;
  const { source, file, tracked } = master(ctx);
  const doc = readJson(path.resolve(flags['import-review']));
  const items = validateNotes(doc, source);
  // 无渲染记录的外部成片不能仅凭批注文件自报的摘要认定为有效视频。
  if (!tracked) validateClip(ctx, file, '当前版');
  return applyNotes(m,source,items,existing,format);
}

export function applyNotes(m, source, items, existing, format, profile) {
  const scenes = timeScenes(m);
  const log = [...existing];
  let changed = 0;
  for (const item of items) {
    const index = log.findIndex((row) => row.review?.id === item.id);
    const old = log[index];
    if (old) {
      if (Object.keys(source).some((k) => old.review.source?.[k] !== source[k])) throw new Error('批注 ID 属于其他版本');
      if (JSON.stringify(fromEntry(old)) === JSON.stringify(item)) continue;
      if (item.revision <= old.review.revision || item.frame !== old.review.frame || item.x !== old.review.x || item.y !== old.review.y) {
        throw new Error('批注版本冲突或原始位置已变动，请重新导出');
      }
    }
    const sec = item.frame / m.fps;
    const start = Number(Math.max(0, sec - 1.5).toFixed(4));
    const end = Number(Math.min(m.totalDurationSec, sec + 1.5).toFixed(4));
    const scene = scenes.find((s) => item.frame >= s.start && item.frame < s.end);
    const { note, ...review } = item;
    const time = new Date().toISOString();
    const entry = {
      revision: 'R' + (m.choiceRevision || 0), timecode: format(sec), compId: m.compId, entry: m.entry, entryHash: m.entryHash,
      previewFps: m.fps, propsHash: m.propsHash, assetHash: m.assetHash, previewProps: m.effectiveProps,
      sec: Number(sec.toFixed(6)), sceneId: m.scenes[scene?.index]?.id ?? scene?.id ?? null,
      sceneIndex: scene?.index ?? -1, previewRange: start + '-' + end,
      note, review: { ...review, source, ...(profile && {profile}) }, createdAtIso: old?.createdAtIso ?? time, updatedAtIso: time,
    };
    if (old) log[index] = entry;
    else log.push(entry);
    changed++;
  }
  return { log, changed };
}

function readChecks(ctx, source, captures) {
  const { projectDir, flags } = ctx;
  const result = {};
  const finite = (value) => Number.isFinite(value) ? value : null;
  for (const [key, fallback] of [['report', 'out/gate4.json'], ['layout', 'qa_stills/layout_report.json']]) {
    const file = path.resolve(projectDir, flags[key] || fallback);
    if (!flags[key] && !fs.existsSync(file)) continue;
    const doc = readJson(file);
    if (key === 'report') {
      if (doc?.videoSha256 !== source.videoSha256 || typeof doc.pass !== 'boolean' || (doc.pass && (
          doc.video?.width !== source.width || doc.video?.height !== source.height ||
          doc.video?.decodedFrames !== source.durationInFrames || !Number.isFinite(doc.video?.fps) ||
          Math.abs(doc.video.fps - source.fps) > .01))) throw new Error('Gate 4 报告缺少结论或与当前视频不匹配');
      const scan = doc.frameGlitchAudit;
      result.gate = {
        pass: doc.pass, audio: typeof doc.audio?.present === 'boolean' ? doc.audio.present : null,
        lufs: finite(doc.audio?.loudnessI_Lufs), peak: finite(doc.audio?.truePeakDbtp),
        scanned: scan?.skipped === false && !scan.decodeError ? finite(scan.scannedFrames) : null,
        white: finite(scan?.whiteFlashes), black: finite(scan?.blackDrops),
      };
    } else {
      if (doc?.schema !== 'cinema-layout/1' || !Array.isArray(doc.issues) || !Array.isArray(doc.frames) || !doc.frames.length ||
          !Number.isSafeInteger(doc.measuredText) || doc.measuredText < 0 ||
          doc.status !== (!doc.measuredText ? 'unverified' : doc.issues.length ? 'attention' : 'clear') ||
          manifestKeys.some((k) => doc.source?.[k] !== source[k])) throw new Error('排版报告与当前工程不匹配');
      const measured = new Map();
      for (const row of doc.frames) {
        if (!Number.isInteger(row.frame) || row.frame < 0 || row.frame >= source.durationInFrames || measured.has(row.frame)) {
          throw new Error('排版报告含重复或越界帧');
        }
        measured.set(row.frame, row);
      }
      result.layout = {
        status: doc.status, count: doc.frames.length, checked: doc.measuredText, issues: doc.issues.map((row) => {
          const sample = measured.get(row.frame);
          if (!sample || !Array.isArray(sample.boxes) || !Number.isInteger(row.box) || !sample.boxes[row.box - 1] ||
              !/^layout-[a-zA-Z0-9_-]{6}\/f\d+\.png$/.test(sample.image) || path.basename(sample.image) !== 'f' + row.frame + '.png') {
            throw new Error('排版问题与标注记录不匹配');
          }
          const src = path.join(path.dirname(file), sample.image);
          if (!fs.lstatSync(path.dirname(src))?.isDirectory() || !fs.lstatSync(src).isFile()) throw new Error('标注图必须是原始文件');
          const image = 'qa-' + row.frame + '.png';
          captures.set(image, { src, sha256: sample.sha256 });
          return { frame: row.frame, image, box: row.box, label: cleanText(row.label, 72), advice: cleanText(row.advice, 180) };
        }),
      };
    }
  }
  return result;
}
function publishDir(projectDir, dir) {
  const root = fs.realpathSync(projectDir);
  const dest = path.resolve(root, dir || 'out/review');
  const out = path.join(root, 'out');
  const rel = path.relative(out, dest);
  const parts = rel.split(path.sep);
  if (!rel || path.isAbsolute(rel) || parts.some((part) => !/^[\p{L}\p{N}_-][\p{L}\p{N} _.-]*$/u.test(part) || /[. ]$/.test(part))) {
    throw new Error('审片目录必须位于工程 out 内，并使用独立子目录');
  }
  let cursor = root;
  for (const part of ['out', ...parts.slice(0, -1)]) {
    cursor = path.join(cursor, part);
    if (!fs.lstatSync(cursor, { throwIfNoEntry: false })) fs.mkdirSync(cursor);
    if (!fs.lstatSync(cursor).isDirectory()) throw new Error('审片目录不能经过链接');
  }
  if (fs.lstatSync(dest, { throwIfNoEntry: false })) {
    if (dir) throw new Error('审片输出目录已存在，请另选新目录');
    return dest + '-' + crypto.randomUUID().slice(0, 8);
  }
  return dest;
}

function validateClip({ manifest: m, ffprobe, probeSegmentMedia, probeVideoVfrTimestamps }, file, label) {
  if (!ffprobe) throw new Error('校验审片视频需要 ffprobe');
  const { video, frames, decodeError } = probeSegmentMedia(ffprobe, file, true);
  if (!video || decodeError || frames !== m.durationInFrames || !Number.isFinite(video.fps) ||
      Math.abs(video.fps - m.fps) > 0.001 || video.width !== m.width || video.height !== m.height ||
      Math.abs(video.startTime) > 0.5 / m.fps || (Number.isFinite(video.duration) && Math.abs(video.duration * m.fps - frames) > 0.55)) {
    throw new Error(label + ' 解码、起点、帧数、尺寸或帧率与工程不符');
  }
  if (frames > 1) {
    const times = probeVideoVfrTimestamps(ffprobe, file, video.index)?.sort((a, b) => a - b);
    if (times?.length !== frames || times.some((t, j) => Math.abs(t * m.fps - j) >= .5)) {
      throw new Error(label + ' 时间戳缺失或漂移，无法逐帧对齐');
    }
  }
}

export { master, readChecks, validateClip, publishDir, timeScenes, fromEntry, readJson, redactInternalText };

export function publishReview(ctx, { ffmpeg, existing }) {
  if (!ffmpeg || !ctx.ffprobe) throw new Error('审片包需要 ffmpeg 和 ffprobe');
  const { manifest: m, flags, projectDir } = ctx;
  const primary = master(ctx);
  const source = primary.source;
  const clips = [primary];
  if (flags.before) clips.push({ ...media(ctx, flags.before), label: '修改前' });
  const variants = flags.variants?.split(',') || [];
  if (variants.length > 12) throw new Error('单次最多对比 12 个候选版本');
  variants.forEach((file, i) => clips.push({ ...media(ctx, file.trim()), label: '候选 ' + (i + 1) }));
  const scenes = timeScenes(m);
  const captures = new Map();
  const data = {
    source, tracked: primary.tracked, checks: readChecks(ctx, source, captures), scenes,
    cues: m.cues.map((c) => ({ start: c.startSec, end: c.endSec, text: cleanText(c.text), secondary: cleanText(c.secondaryText) })),
    clips: clips.map(({ file, label }, i) => ({ url: 'v' + i + path.extname(file).toLowerCase(), label: label || '当前版' })),
    notes: existing.filter((row) => row.review?.source && Object.keys(source).every((k) => row.review.source[k] === source[k])).map(fromEntry),
  };
  const notes = validateNotes({ schema: 'cinema-review/1', source, notes: data.notes }, source);
  // 改写批注正文会造成同一版本内容冲突。敏感历史意见仅留在原工程，避免随审片包分发。
  data.notes = notes.filter((row) => redactInternalText(row.note) === row.note);
  if (data.notes.length < notes.length) console.warn(`[WARN] ${notes.length - data.notes.length} 条历史批注疑含凭据或本机路径，仅保留在工程中。`);
  const output = publishDir(projectDir, flags['out-dir']);
  const stage = fs.mkdtempSync(path.join(path.dirname(output), '.review-stage-'));
  try {
    for (const [image, { src, sha256 }] of captures) {
      const dest = path.join(stage, image);
      fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
      const head = Buffer.alloc(24);
      const fd = fs.openSync(dest, 'r');
      try { fs.readSync(fd, head, 0, head.length, 0); }
      finally { fs.closeSync(fd); }
      if (head.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || head.readUInt32BE(16) !== m.width ||
          head.readUInt32BE(20) !== m.height || ctx.sha256File(dest) !== sha256) throw new Error('标注图与报告不一致，请重新抽检');
    }
    for (let i = 0; i < clips.length; i++) {
      const dest = path.join(stage, data.clips[i].url);
      fs.copyFileSync(clips[i].file, dest, fs.constants.COPYFILE_EXCL);
      if (ctx.sha256File(dest) !== clips[i].hash) throw new Error('审片视频复制期间发生变化');
      validateClip(ctx, dest, data.clips[i].label);
    }
    for (const [i, scene] of scenes.entries()) {
      scene.thumb = 's' + i + '.jpg';
      const at = Math.floor((scene.start + scene.end - 1) / 2) / m.fps;
      const result = spawnSync(ffmpeg, ['-nostdin', '-loglevel', 'error', '-ss', String(at), '-i', data.clips[0].url, '-frames:v', '1',
        '-an', '-vf', 'scale=240:150:force_original_aspect_ratio=decrease', '-q:v', '3', scene.thumb],
        { cwd: stage, windowsHide: true, timeout: 60000 });
      if (result.status !== 0 || !fs.statSync(path.join(stage, scene.thumb), { throwIfNoEntry: false })?.size) throw new Error('场景缩略图生成失败 ' + (i + 1));
    }
    fs.writeFileSync(path.join(stage, 'index.html'), html(data), { flag: 'wx' });
    if (fs.lstatSync(output, { throwIfNoEntry: false })) throw new Error('审片目标已被占用');
    fs.renameSync(stage, output);
    console.log('REVIEW_STUDIO=' + path.relative(projectDir, path.join(output, 'index.html')).replace(/\\/g, '/'));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'qa-gate-runner.mjs'), 'review', ...process.argv.slice(2)],
    { windowsHide: true, stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
}

function html(data) {
  const serialized = JSON.stringify(data).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, (c) => c === '\u2028' ? '\\u2028' : '\\u2029');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' file:; media-src 'self' file:; base-uri 'none'; form-action 'none'">
<title>审片工作台 · 纯码影业</title>
<style>
:root{color-scheme:dark;--bg:#0c1014;--panel:#151a20;--line:#2b343d;--ink:#f2f6fa;--mute:#a7b3c0;--mint:#83eed2;--amber:#ffbe72}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif}
button,select,textarea{font:inherit;color:inherit;border:1px solid #35414d;background:#1d252d;border-radius:7px;padding:.48rem .8rem}
button,select,input[type=range]{cursor:pointer}button:hover,select:hover{border-color:var(--mint)}button[disabled]{opacity:.42;cursor:default}
button:focus-visible,select:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--mint);outline-offset:2px}
button.primary{background:var(--mint);color:#0d2620;border-color:transparent;font-weight:700}button.primary:hover{background:#b7fff0}
h1,h2,p{margin:0}h1{font-size:18px;letter-spacing:.05em}h2{font-size:15px}small,.muted{color:var(--mute);font-size:12px}
header,.row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.spread{justify-content:space-between}.grow{flex:1}.mono{font-family:ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums}
header{padding:16px 3vw;background:#11161b;border-bottom:1px solid var(--line)}.logo{display:grid;place-items:center;width:34px;height:34px;background:var(--mint);border-radius:9px;color:#0e2421}
.pill{border:1px solid #33514b;color:var(--mint);border-radius:20px;font-size:12px;padding:3px 10px}
main{max-width:1800px;margin:auto;display:grid;grid-template-columns:minmax(0,1fr) minmax(305px,26%);gap:25px;padding:22px 3vw}
section,aside{min-width:0}.card{background:var(--panel);border:1px solid var(--line);border-radius:13px;padding:17px;margin-bottom:16px}
#stage{position:relative;display:flex;justify-content:center;align-items:center;background:#030507;border-radius:12px;overflow:hidden;margin:12px 0;height:clamp(270px,48vh,780px);gap:1px;user-select:none}
.screen{position:relative;flex:none;overflow:hidden}video{display:block;width:100%;height:100%;object-fit:fill}#current{cursor:crosshair}
#stage.wipe #reference{position:absolute;pointer-events:none;clip-path:inset(0 calc(100% - var(--split)) 0 0)}
#divider{position:absolute;inset:0 auto 0 var(--split);width:2px;background:#fff;box-shadow:0 0 6px #000;pointer-events:none}
#pins{position:absolute;inset:0;pointer-events:none}.pin{position:absolute;transform:translate(-50%,-50%);background:var(--amber);color:#141821;border-radius:100%;font:700 12px/22px system-ui;height:26px;width:26px;text-align:center;border:2px solid white;box-shadow:0 2px 9px #0008}
.tag{position:absolute;top:9px;left:9px;background:#000b;border:1px solid #ffffff30;border-radius:4px;padding:3px 7px;font-size:12px;pointer-events:none}
input[type=range]{accent-color:var(--mint);min-width:55px}#scrub{width:100%;margin:0;height:20px}
#ticks{position:relative;height:7px;margin:0 8px}#ticks i{position:absolute;width:2px;height:7px;background:#65717d}#ticks i.note{background:var(--amber);border-radius:50%;width:6px;height:6px}
#play{min-width:66px}.accent{color:var(--mint)}.warn{color:var(--amber)}.spacer{height:12px}
#captions{min-height:48px;border-left:2px solid #426057;margin:15px 0 18px;padding:3px 13px;overflow-wrap:anywhere;white-space:pre-line}
#scenes{display:flex;gap:10px;overflow-x:auto;padding:10px 2px;scrollbar-width:thin}.shot{background:#141a20;flex:0 0 148px;padding:5px;text-align:left;overflow:hidden}.shot img{width:100%;height:72px;object-fit:contain;background:black;border-radius:4px;display:block}
.shot span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:5px 4px;font-size:12px}.shot.active{border-color:var(--mint);color:var(--mint)}
#message{margin:7px 0;min-height:19px;font-size:12px;overflow-wrap:anywhere}textarea{width:100%;resize:vertical;min-height:82px;margin:9px 0 4px;background:#0d1217}
#notes{max-height:34vh;overflow:auto;scrollbar-width:thin}.item{border-top:1px solid var(--line);margin-top:12px;padding-top:12px;overflow-wrap:anywhere}.item p{white-space:pre-line;margin:7px 0}.item select,.item button,#checks button{font-size:12px;padding:5px 8px}.item .jump{padding:4px 6px;color:var(--mint)}
#checks{display:grid;gap:8px;margin-top:10px;font-size:13px;max-height:32vh;overflow:auto;scrollbar-width:thin}#checks button{text-align:left}
[hidden]{display:none!important}
dialog{background:var(--panel);color:var(--ink);border:1px solid var(--line);border-radius:12px;padding:12px;max-width:94vw}dialog::backdrop{background:#05070bdd}dialog img{max-height:75vh;max-width:85vw;display:block;margin:12px auto 0}#checks .jump{color:var(--mint)}#label{left:auto;right:9px}
@media(max-width:940px){main{grid-template-columns:1fr;gap:12px;padding:16px}header{padding:12px 16px}#stage{height:46vw;min-height:225px}#notes,#checks{max-height:none}}
@media(max-width:530px){.wide{display:none}button,select{padding:7px 9px;font-size:13px}main{padding:10px}.row{gap:7px}#stage.portrait{height:54vh}.card{padding:14px}header .grow{display:none}h1{font-size:16px}.shot{flex-basis:119px}}
</style></head>
<body><header><div class="logo"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="16" rx="3"/><path d="M7 4v16M17 4v16M2 9h5m10 0h5M2 15h5m10 0h5"/><path d="m10 9 4 3-4 3z" fill="currentColor" stroke="none"/></svg></div>
<h1>审片工作台</h1><span class="pill wide">本地离线</span><div class="grow"></div><span id="saveState" class="muted wide"></span>
<button id="import">导入批注</button><input hidden type="file" accept=".json,application/json" id="file"><button id="export" class="primary">导出批注 ↓</button></header>
<main><section><div class="row spread"><div><h2 id="sceneLabel">当前版</h2><small id="spec" class="mono"></small></div>
<div class="row" id="compare"><select aria-label="对比片" id="version"></select><select aria-label="比较方式" id="mode">
<option value="single">仅当前版</option><option value="side">左右对照</option><option value="wipe">滑动对比</option></select></div></div>
<div id="stage"><div id="reference" class="screen" hidden><video muted playsinline preload="metadata" id="other"></video><span id="referenceLabel" class="tag"></span></div>
<div id="current" class="screen"><video playsinline preload="auto" id="video"></video><span class="tag" id="label" hidden>当前版</span><div id="pins"></div><div id="divider" hidden></div></div></div>
<div id="wipe" class="row" hidden><small>对比片</small><input type="range" min="0" max="100" value="50" aria-label="对比分界" class="grow" id="split"><small>当前版</small></div>
<div id="ticks"></div><input type="range" id="scrub" value="0" min="0" step="1" aria-label="逐帧定位">
<div class="row"><button id="prev" aria-label="前一帧" title="前一帧 ←">−1</button><button id="play" class="primary">播放</button><button id="next" aria-label="后一帧" title="后一帧 →">+1</button>
<span id="clock" class="mono"></span><span class="grow"></span><small id="frame" class="mono"></small><button id="sound">静音</button></div>
<div id="captions"></div><div class="row spread"><h2>场景索引</h2><small>空格 播放 / 暂停　← → 逐帧</small></div><div id="scenes"></div></section>
<aside><div class="card"><div class="row spread"><h2 id="heading">新建批注</h2><span class="mono accent" id="at"></span></div>
<div class="spacer"></div><small id="place">点击当前画面标记位置，或直接填写意见</small>
<textarea maxlength="2000" id="note" aria-label="批注内容" placeholder="这个镜头需要怎样调整？"></textarea>
<div class="row spread"><button id="clear">重置</button><button id="add" class="primary">添加批注</button></div>
<div id="message" role="status" aria-live="polite"></div><div class="row spread"><h2 id="count">批注</h2><select id="filter" aria-label="筛选批注"><option value="">全部状态</option></select></div><div id="notes"></div></div>
<div class="card"><div class="row spread"><h2>质检摘要</h2><span class="muted" id="proof"></span></div><div id="checks"></div></div>
<small>批注只保存在本机。交接或更换目录前请导出 JSON，视频和网页一起保留。</small></aside></main>
<dialog id="detail"><div class="row spread"><strong id="detailTitle"></strong><button id="closeDetail">关闭</button></div><img id="marked" alt="排版问题标注截图"></dialog>
<script id="data" type="application/json">${serialized}</script>
<script>'use strict';
${validateNotes.toString()}
(${mountReview.toString()})();
</script></body></html>`;
}

function mountReview() {
  const $ = (id) => document.getElementById(id);
  const data = JSON.parse($('data').textContent);
  const { source, clips, scenes, cues, checks } = data;
  const { width, height, durationInFrames: frames, fps } = source;
  const video = $('video');
  const other = $('other');
  const mode = $('mode');
  const scrub = $('scrub');
  const field = $('note');
  const storeKey = 'cinema-review/1:' + JSON.stringify(source);
  const labels = { pending: '待修改', modified: '已修改', confirmed: '已确认' };
  const create = (tag, parent, text, cls = '') => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (cls) el.className = cls;
    parent.append(el);
    return el;
  };
  const tell = (text, error = false) => {
    $('message').className = error ? 'warn' : 'accent';
    $('message').textContent = text;
  };
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (f) => {
    const ms = Math.round(f * 1000 / fps);
    return pad(Math.floor(ms / 60000)) + ':' + pad(Math.floor(ms / 1000) % 60) + '.' + String(ms % 1000).padStart(3, '0');
  };
  const sceneAt = (f) => scenes.find((s) => s.start <= f && f < s.end);
  let notes = data.notes;
  let frame = 0;
  let point = null;
  let editing;
  let animation;
  let shot = null;
  const documentFor = (items) => ({ schema: 'cinema-review/1', source, notes: items });
  function mergeNotes(input) {
    const next = [...notes];
    for (const item of validateNotes(input, source)) {
      const i = next.findIndex((n) => n.id === item.id);
      if (i === -1) next.push(item);
      else {
        const old = next[i];
        if (old.frame !== item.frame || old.x !== item.x || old.y !== item.y ||
          (old.revision === item.revision && JSON.stringify(old) !== JSON.stringify(item))) throw new Error('批注发生编辑冲突，请检查两份导出文件');
        if (old.revision < item.revision) next[i] = item;
      }
    }
    return validateNotes(documentFor(next), source);
  }
  try {
    const stored = localStorage.getItem(storeKey);
    if (stored) notes = mergeNotes(JSON.parse(stored));
    $('saveState').textContent = stored ? '已恢复本地批注' : '本地自动保存';
  } catch (err) {
    $('saveState').textContent = '请手动导出';
    tell('无法恢复本地批注，请导入备份。', true);
  }
  function save(next) {
    notes = validateNotes(documentFor(next), source);
    try {
      localStorage.setItem(storeKey, JSON.stringify(documentFor(notes)));
      $('saveState').textContent = '已保存到本机';
    } catch {
      $('saveState').textContent = '请手动导出';
      tell('浏览器无法自动保存，请及时导出 JSON。', true);
    }
    list();
  }
  function resize() {
    const stage = $('stage');
    const w = Math.min((stage.clientWidth - 1) / (mode.value === 'side' ? 2 : 1), stage.clientHeight * width / height);
    for (const container of [$('reference'), $('current')]) {
      container.style.width = w + 'px';
      container.style.height = (w * height / width) + 'px';
    }
    stage.style.setProperty('--split', $('split').value + '%');
  }
  function sync(force) {
    if (mode.value === 'single' || !other.readyState) return;
    if (force || Math.abs(other.currentTime - video.currentTime) > 0.8 / fps) other.currentTime = video.currentTime;
    if (!video.paused && other.paused && !other.ended) other.play().catch(() => tell('对比片播放受限，请暂停后重试。', true));
  }
  function compare() {
    const clip = clips[Number($('version').value)];
    $('stage').classList.toggle('wipe', mode.value === 'wipe');
    $('divider').hidden = $('wipe').hidden = mode.value !== 'wipe';
    $('reference').hidden = $('label').hidden = mode.value === 'single';
    if (mode.value === 'single') other.pause();
    else {
      if (other.getAttribute('src') !== clip.url) other.src = clip.url;
      $('referenceLabel').textContent = clip.label;
      // 滑动对比的左侧播放参考片。
      $('stage').append($('reference'));
      if (mode.value === 'side') $('stage').prepend($('reference'));
      sync(true);
    }
    resize();
  }
  function pins() {
    $('pins').replaceChildren();
    const mark = ({ x, y }, label) => {
      const pin = create('span', $('pins'), label, 'pin');
      pin.style.left = 'clamp(13px,' + x * 100 + '%,100% - 13px)';
      pin.style.top = 'clamp(13px,' + y * 100 + '%,100% - 13px)';
    };
    notes.forEach((n, i) => { if (n.frame === frame && n.x !== null) mark(n, i + 1); });
    if (point && point.frame === frame && !editing) mark(point, '+');
  }
  function draw(at) {
    frame = Math.min(frames - 1, Math.max(0, at));
    scrub.value = String(frame);
    $('clock').textContent = stamp(frame);
    $('frame').textContent = 'F' + frame + ' / ' + (frames - 1);
    $('at').textContent = 'F' + (editing?.frame ?? point?.frame ?? frame);
    const active = sceneAt(frame);
    if (active !== shot) {
      shot = active;
      $('sceneLabel').textContent = shot?.label || '当前版';
      Array.from($('scenes').children).forEach((node, i) => node.classList.toggle('active', scenes[i] === shot));
    }
    const cue = cues.find((c) => c.start <= frame / fps && c.end > frame / fps);
    $('captions').textContent = cue ? [cue.text, cue.secondary].filter(Boolean).join('\n') : '当前帧无时间线字幕';
    $('captions').classList.toggle('muted', !cue);
    pins();
  }
  function seek(at) {
    video.pause();
    other.pause();
    draw(at);
    // 采样帧内部，避免浮点时间恰好落在两帧的边界。
    video.currentTime = (frame + 0.5) / fps;
    sync(true);
  }
  function play() {
    if (video.paused) {
      if (frame === frames - 1) seek(0);
      video.play().catch(() => tell('当前浏览器无法播放该文件，请检查本地媒体与编码。', true));
    } else video.pause();
  }
  function tick() {
    if (video.paused) return;
    const at = Math.floor(video.currentTime * fps + 1e-6);
    if (at !== frame) draw(at);
    sync(false);
    animation = requestAnimationFrame(tick);
  }
  video.onplay = () => { $('play').textContent = '暂停'; cancelAnimationFrame(animation); tick(); };
  video.onpause = () => {
    $('play').textContent = '播放';
    other.pause();
    cancelAnimationFrame(animation);
    if (!video.seeking) draw(Math.floor(video.currentTime * fps + 1e-6));
    sync(true);
  };
  video.onended = () => draw(frames - 1);
  video.onerror = other.onerror = () => tell('视频加载失败，请检查审片包是否完整、浏览器是否支持该格式。', true);
  other.onloadedmetadata = () => sync(true);
  function reset() {
    point = editing = null;
    field.value = '';
    $('heading').textContent = '新建批注';
    $('add').textContent = '添加批注';
    $('place').textContent = '点击当前画面标记位置，或直接填写意见';
    draw(frame);
  }
  function locationText() {
    $('place').textContent = point?.x == null ? '整帧意见' : '位置 ' + Math.round(point.x * 100) + '% 横向 · ' + Math.round(point.y * 100) + '% 纵向';
    draw(frame);
  }
  function list() {
    $('ticks').replaceChildren();
    const tickMark = (f, type) => {
      const spot = create('i', $('ticks'), undefined, type);
      spot.style.left = (100 * f / Math.max(1, frames - 1)) + '%';
    };
    scenes.forEach((s) => tickMark(s.start));
    $('notes').replaceChildren();
    $('count').textContent = '批注 · ' + notes.length;
    notes.forEach((row, i) => {
      tickMark(row.frame, 'note');
      if ($('filter').value && $('filter').value !== row.status) return;
      const card = create('div', $('notes'), undefined, 'item');
      const rowEl = create('div', card, undefined, 'row spread');
      create('button', rowEl, '#' + (i + 1) + '  ' + stamp(row.frame), 'jump mono').onclick = () => seek(row.frame);
      const status = create('select', rowEl);
      status.setAttribute('aria-label', '批注 ' + (i + 1) + ' 状态');
      for (const [key, label] of Object.entries(labels)) status.add(new Option(label, key));
      status.value = row.status;
      status.onchange = () => {
        const next = [...notes];
        next[i] = { ...row, revision: row.revision + 1, status: status.value };
        save(next);
      };
      create('p', card, row.note);
      const foot = create('div', card, undefined, 'row spread');
      create('small', foot, (sceneAt(row.frame)?.label || '未分场') + ' · F' + row.frame);
      create('button', foot, '编辑').onclick = () => {
        if (field.value.trim() && !confirm('放弃当前未保存的输入？')) return;
        seek(row.frame);
        point = editing = row;
        field.value = row.note;
        $('heading').textContent = '编辑批注 #' + (i + 1);
        $('add').textContent = '保存更改';
        locationText();
        field.focus();
      };
    });
    if (!$('notes').children.length) create('div', $('notes'), notes.length ? '此状态暂无批注' : '还没有批注', 'muted item');
    pins();
  }
  $('current').onclick = (event) => {
    if (editing) return tell('编辑时保留原位置。重置后可新建批注。', true);
    const rect = $('current').getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    if (mode.value === 'wipe' && x < Number($('split').value) / 100) return tell('请在右侧当前版上标记。', true);
    seek(frame);
    point = { x, y: (event.clientY - rect.top) / rect.height, frame };
    locationText();
    field.focus({ preventScroll: true });
  };
  $('add').onclick = () => {
    const note = field.value.trim();
    if (!note) return tell('请先填写批注。', true);
    const next = [...notes];
    if (editing) {
      const i = notes.findIndex((n) => n.id === editing.id);
      next[i] = { ...next[i], note, revision: next[i].revision + 1 };
    } else {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      next.push({ id, frame: point?.frame ?? frame, x: point?.x ?? null, y: point?.y ?? null, status: 'pending', note, revision: 1 });
    }
    try {
      $('filter').value = '';
      tell(editing ? '批注已更新' : '批注已添加');
      save(next);
      reset();
    } catch (err) { tell(err.message, true); }
  };
  $('export').onclick = () => {
    const doc = documentFor(notes.map((n) => ({ ...n, timecode: stamp(n.frame), sceneId: sceneAt(n.frame)?.id ?? null })));
    const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
    const link = create('a', document.body);
    link.href = url;
    link.download = 'review-' + source.videoSha256.slice(0, 10) + '.json';
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  $('import').onclick = () => $('file').click();
  $('file').onchange = async () => {
    const file = $('file').files[0];
    if (!file) return;
    try {
      if (file.size > 16 * 1024 * 1024) throw new Error('文件过大');
      if (field.value.trim()) throw new Error('请先保存或重置正在编辑的内容');
      const next = mergeNotes(JSON.parse((await file.text()).replace(/^\uFEFF/, '')));
      reset();
      tell('已合并批注，本地较新的版本已保留。');
      save(next);
    } catch (err) { tell('导入失败 · ' + err.message, true); }
    finally { $('file').value = ''; }
  };
  $('filter').onchange = list;
  $('clear').onclick = () => { reset(); tell(''); };
  $('play').onclick = play;
  $('prev').onclick = () => seek(frame - 1);
  $('next').onclick = () => seek(frame + 1);
  $('sound').onclick = () => { video.muted = !video.muted; $('sound').textContent = video.muted ? '取消静音' : '静音'; };
  scrub.max = String(frames - 1);
  scrub.oninput = () => seek(Number(scrub.value));
  $('split').oninput = resize;
  $('stage').classList.toggle('portrait', height > width);
  $('spec').textContent = width + ' × ' + height + ' · ' + fps + ' fps · ' + stamp(frames);
  $('proof').textContent = data.tracked ? '渲染记录已核对' : '无母版记录';
  const line = (text, cls) => create('p', $('checks'), text, cls);
  const { gate, layout } = checks;
  line(gate ? '交付检查 · ' + (gate.pass ? '通过' : '未通过') : '尚未附带 Gate 4 报告', gate?.pass ? 'accent' : gate ? 'warn' : 'muted');
  if (gate) {
    line(gate.audio === null ? '音频未检测' : !gate.audio ? '无音轨' : '音频 · ' + (gate.lufs ?? '—') + ' LUFS · ' + (gate.peak ?? '—') + ' dBTP');
    line(gate.scanned ? '已扫 ' + gate.scanned + ' 帧 · 白闪 ' + (gate.white ?? '—') + ' · 黑帧 ' + (gate.black ?? '—') : '逐帧检查缺失或未完成');
  }
  line(layout ? '排版抽检 · ' + layout.count + ' 帧 · ' + layout.issues.length + ' 项提示' : '尚未附带排版报告', !layout ? 'muted' : layout.issues.length ? 'warn' : 'accent');
  if (layout && !layout.checked) line('未测得可见文字', 'warn');
  $('closeDetail').onclick = () => $('detail').close();
  for (const issue of layout?.issues || []) {
    const row = create('div', $('checks'), undefined, 'row');
    const title = 'F' + issue.frame + ' #' + issue.box + ' ' + issue.label;
    create('button', row, title + ' · ' + issue.advice, 'grow').onclick = () => seek(issue.frame);
    create('button', row, '标注图', 'jump').onclick = () => {
      seek(issue.frame);
      $('detailTitle').textContent = title;
      $('marked').src = issue.image;
      $('detail').showModal();
    };
  }
  for (const [i, scene] of scenes.entries()) {
    const node = create('button', $('scenes'), undefined, 'shot');
    const img = create('img', node);
    img.src = scene.thumb;
    img.alt = '';
    node.title = scene.label + ' · ' + stamp(scene.start);
    create('span', node, pad(i + 1) + '  ' + scene.label);
    node.onclick = () => seek(scene.start);
  }
  for (const [key, title] of Object.entries(labels)) $('filter').add(new Option(title, key));
  $('compare').hidden = clips.length < 2;
  clips.slice(1).forEach((clip, i) => $('version').add(new Option(clip.label, String(i + 1))));
  $('version').onchange = () => { if (mode.value === 'single') mode.value = 'side'; compare(); };
  mode.onchange = compare;
  window.addEventListener('resize', resize);
  window.addEventListener('keydown', (event) => {
    if ($('detail').open || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.code === 'Space') play();
    else if (event.code === 'ArrowLeft') seek(frame - 1);
    else if (event.code === 'ArrowRight') seek(frame + 1);
    else return;
    event.preventDefault();
  });
  video.src = clips[0].url;
  compare();
  draw(0);
  list();
}
