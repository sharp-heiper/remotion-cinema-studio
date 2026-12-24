#!/usr/bin/env node
/**
 * Package common media files for manual import into Jianying on Windows.
 * Does not install anything, mutate render outputs, or create native draft data.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const options = new Set(['project', 'mode', 'video', 'srt', 'nle-manifest', 'stems-dir', 'out-dir', 'ffprobe-bin']);

function usage() {
  return [
    'Usage: node jianying-pack.mjs --mode <publish|edit> --video <project-relative.mp4> [--project <dir>]',
    '  edit: --srt <file.srt> [--nle-manifest <nle_relay_manifest.json>] [--stems-dir <dir>]',
    '  both: [--out-dir <new-project-relative-dir>] [--ffprobe-bin <path>]',
    'Paths are relative to --project (default current directory). No existing output is overwritten.',
  ].join('\n');
}

function fail(message) {
  throw new Error(message);
}

function parse(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const [, key, inline] = /^--([a-z-]+)(?:=(.*))?$/.exec(args[i]) ?? [];
    if (!options.has(key)) fail('Unknown argument: ' + args[i]);
    if (Object.hasOwn(flags, key)) fail('Duplicate argument: --' + key);
    const value = inline ?? args[++i];
    if (!value || !value.trim() || value.startsWith('--')) fail('Missing value: --' + key);
    flags[key] = value;
  }
  if (!['publish', 'edit'].includes(flags.mode)) fail('--mode must be publish or edit.');
  if (!flags.video) fail('--video is required.');
  if (flags.mode === 'edit' && !flags.srt) fail('Edit mode requires a separate --srt and a clean master selected by you.');
  if (flags.mode === 'publish' && (flags.srt || flags['nle-manifest'] || flags['stems-dir'])) {
    fail('Publish mode packages only the final MP4; choose edit mode for subtitles, stems or shots.');
  }
  return flags;
}

function contained(root, file, allowRoot = false) {
  const rel = path.relative(root, file);
  return (allowRoot || rel !== '') && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function inputPath(root, value, label, kind = 'file', base = root) {
  const resolved = path.resolve(base, value);
  if (!contained(root, resolved, kind === 'dir')) fail(label + ' must stay within the project.');
  let real;
  try { real = fs.realpathSync(resolved); } catch { fail(label + ' does not exist: ' + value); }
  if (!contained(root, real, kind === 'dir')) fail(label + ' resolves outside the project.');
  const stat = fs.statSync(real);
  if (kind === 'dir' ? !stat.isDirectory() : !stat.isFile()) fail(label + ' is not a ' + kind + ': ' + value);
  return real;
}

function requireExtension(filename, expected, label) {
  if (path.extname(filename).toLowerCase() !== expected) fail(label + ' must have extension ' + expected);
}

const PROTECTED_PROJECT_DIRS = ['.git', 'src', 'public', 'node_modules', 'scripts', 'scratch'];

function resolvePlannedPath(target) {
  let cursor = target;
  const suffix = [];
  for (;;) {
    const lst = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (lst) {
      return path.join(fs.realpathSync(cursor), ...suffix);
    }
    const parent = path.dirname(cursor);
    if (cursor === parent) fail('Output directory could not be resolved.');
    suffix.unshift(path.basename(cursor));
    cursor = parent;
  }
}

function outputPath(root, value) {
  const out = path.resolve(root, value);
  if (!contained(root, out)) fail('Output directory must be inside the project.');
  const resolvedOut = resolvePlannedPath(out);
  if (!contained(root, resolvedOut)) fail('Output directory resolves outside the project.');
  for (const protectedDir of PROTECTED_PROJECT_DIRS) {
    const protectedRoot = resolvePlannedPath(path.join(root, protectedDir));
    const rel = path.relative(protectedRoot, resolvedOut);
    const normRel = process.platform === 'win32' ? rel.toLowerCase() : rel;
    if (normRel === '' || (normRel !== '..' && !normRel.startsWith('..' + path.sep) && !path.isAbsolute(rel))) {
      fail('Output directory must not be inside project ' + protectedDir + '.');
    }
  }
  if (fs.lstatSync(out, { throwIfNoEntry: false })) fail('Output path already exists; choose a new --out-dir.');
  return out;
}

function positive(...values) {
  for (const v of values) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function rate(value) {
  if (typeof value !== 'string') return null;
  const [num, den] = value.split('/').map(Number);
  return positive(value.includes('/') ? (den > 0 ? num / den : NaN) : num);
}

function round(value) {
  return Math.round(value * 1e6) / 1e6;
}

function probe(bin, filename, options = {}) {
  const countFrames = Boolean(options.countFrames);
  const args = [
    '-v', 'error', '-show_entries',
    'format=format_name,duration:stream=index,codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,nb_frames,nb_read_frames,duration,start_time,start_pts,time_base,sample_rate,channels:stream_disposition=attached_pic:stream_tags=rotate:stream_side_data=side_data_type,rotation',
    '-of', 'json',
  ];
  if (countFrames) args.push('-count_frames');
  args.push(filename);
  const res = spawnSync(bin, args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
  if (res.error?.code === 'ENOENT') fail('ffprobe not found. Put FFmpeg on PATH or pass --ffprobe-bin <path>.');
  if (res.error || res.status !== 0 || res.stderr?.trim()) {
    fail('ffprobe could not read ' + path.basename(filename) + ': ' + (res.error?.message || res.stderr?.trim() || res.status));
  }
  try { return JSON.parse(res.stdout); } catch { fail('ffprobe returned invalid metadata for ' + path.basename(filename)); }
}

function streamStartSec(stream) {
  if (!stream || typeof stream !== 'object') return 0;
  if (stream.start_time !== undefined && stream.start_time !== null && String(stream.start_time).toUpperCase() !== 'N/A') {
    const t = Number(stream.start_time);
    if (Number.isFinite(t)) return t;
  }
  if (stream.start_pts !== undefined && stream.start_pts !== null && stream.time_base) {
    const pts = Number(stream.start_pts);
    const tb = rate(String(stream.time_base));
    if (Number.isFinite(pts) && Number.isFinite(tb) && tb > 0) return pts * tb;
  }
  return 0;
}

function probeVideoVfrTimestamps(bin, filename, videoStreamIndex = null) {
  const parseTsLines = (rawOut) => {
    const out = [];
    for (const line of String(rawOut || '').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      for (const col of trimmed.split(',').map((c) => c.trim())) {
        if (!col || col.toUpperCase() === 'N/A') continue;
        const n = Number(col);
        if (Number.isFinite(n)) {
          out.push(n);
          break;
        }
      }
    }
    return out;
  };
  const selectSpec = Number.isInteger(videoStreamIndex) && videoStreamIndex >= 0 ? String(videoStreamIndex) : 'v:0';
  for (const args of [
    ['-v', 'error', '-select_streams', selectSpec, '-show_entries', 'packet=pts_time,dts_time', '-of', 'csv=p=0', filename],
    ['-v', 'error', '-select_streams', selectSpec, '-show_entries', 'frame=best_effort_timestamp_time,pkt_dts_time', '-of', 'csv=p=0', filename],
  ]) {
    const res = spawnSync(bin, args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    if (!res.error && res.status === 0) {
      const ts = parseTsLines(res.stdout);
      if (ts.length >= 2) return ts;
    }
  }
  return null;
}

function probeAudioDecodedTiming(bin, filename, streamIndex) {
  const selectSpec = Number.isInteger(streamIndex) && streamIndex >= 0 ? String(streamIndex) : 'a:0';
  const parseTimingRows = (rawOut) => {
    const rows = [];
    for (const line of String(rawOut || '').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const cols = trimmed.split(',').map((c) => c.trim());
      if (cols.length < 2) continue;
      const startCandidates = cols.length >= 3 ? [cols[0], cols[1]] : [cols[0]];
      const durCol = cols.length >= 3 ? cols[2] : cols[1];
      let start = NaN;
      for (const cand of startCandidates) {
        if (!cand || cand.toUpperCase() === 'N/A') continue;
        const n = Number(cand);
        if (Number.isFinite(n)) { start = n; break; }
      }
      const dur = durCol && durCol.toUpperCase() !== 'N/A' ? Number(durCol) : NaN;
      if (Number.isFinite(start) && Number.isFinite(dur) && dur >= 0) {
        rows.push({ start, dur });
      }
    }
    return rows;
  };
  for (const args of [
    ['-v', 'error', '-select_streams', selectSpec, '-show_entries', 'frame=best_effort_timestamp_time,pkt_dts_time,duration_time', '-of', 'csv=p=0', filename],
    ['-v', 'error', '-select_streams', selectSpec, '-show_entries', 'packet=pts_time,dts_time,duration_time', '-of', 'csv=p=0', filename],
  ]) {
    const res = spawnSync(bin, args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
    if (res.error || res.status !== 0) continue;
    const rows = parseTimingRows(res.stdout);
    if (!rows.length) continue;
    rows.sort((a, b) => a.start - b.start);
    let totalDur = 0;
    let maxGap = 0;
    let maxGapAt = null;
    let prevEnd = rows[0].start;
    let maxEnd = rows[0].start;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      totalDur += r.dur;
      if (i > 0) {
        const gap = r.start - prevEnd;
        if (gap > maxGap) {
          maxGap = gap;
          maxGapAt = prevEnd;
        }
      }
      const end = r.start + r.dur;
      if (end > prevEnd) prevEnd = end;
      if (end > maxEnd) maxEnd = end;
    }
    return {
      count: rows.length,
      firstStart: rows[0].start,
      lastEnd: maxEnd,
      totalDur,
      spanDur: Math.max(0, maxEnd - rows[0].start),
      maxGap,
      maxGapAt,
    };
  }
  return null;
}

function inspectVideo(bin, filename, label) {
  requireExtension(filename, '.mp4', label);
  const data = probe(bin, filename, { countFrames: true });
  if (!String(data.format?.format_name).split(',').includes('mp4')) fail(label + ' is not an MP4 container.');
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const v = streams.find((x) => x.codec_type === 'video' && x.disposition?.attached_pic !== 1);
  const width = positive(v?.width);
  const height = positive(v?.height);
  const fps = positive(rate(v?.avg_frame_rate), rate(v?.r_frame_rate));
  const seconds = positive(v?.duration, data.format?.duration);
  if (!width || !height || !fps || !seconds) fail(label + ' is missing valid width, height, frame rate or duration.');
  const displayRotation = v.side_data_list?.find((x) => /display matrix/i.test(x.side_data_type ?? ''))?.rotation;
  const rotation = Number(displayRotation ?? v.tags?.rotate ?? 0) || 0;
  const swap = Math.abs((((rotation % 180) + 180) % 180) - 90) < 1;
  const headerFrames = positive(v.nb_frames);
  const decodedFrames = positive(v.nb_read_frames);
  if (!decodedFrames) {
    fail(label + ' decoded 0 video frames (corrupt or truncated stream).');
  }
  if (headerFrames !== null && decodedFrames !== headerFrames) {
    fail(label + ' decoded ' + decodedFrames + ' frames != container header ' + headerFrames + ' frames (truncated/corrupt video).');
  }
  const decodedSec = decodedFrames / fps;
  if (Math.abs(decodedSec - seconds) > Math.max(0.08, 2 / fps)) {
    fail(label + ' decoded video duration ' + round(decodedSec) + 's does not match stream duration ' + round(seconds) + 's.');
  }
  const fmtSeconds = positive(data.format?.duration);
  if (fmtSeconds && Math.abs(decodedSec - fmtSeconds) > Math.max(0.15, 3 / fps)) {
    fail(label + ' decoded video duration ' + round(decodedSec) + 's does not match container duration ' + round(fmtSeconds) + 's.');
  }
  if (decodedFrames >= 2) {
    const vStreamIdx = Number.isInteger(v.index) && v.index >= 0 ? v.index : null;
    const rawTs = probeVideoVfrTimestamps(bin, filename, vStreamIdx);
    if (rawTs && rawTs.length >= 2) {
      const sortedTs = [...rawTs].sort((a, b) => a - b);
      const t0 = sortedTs[0];
      const vfrTolSec = Math.max(0.45 / fps, 0.015);
      let maxDriftSec = 0;
      let maxDriftIdx = 0;
      for (let fi = 0; fi < sortedTs.length; fi++) {
        const drift = Math.abs(sortedTs[fi] - (t0 + fi / fps));
        if (drift > maxDriftSec) {
          maxDriftSec = drift;
          maxDriftIdx = fi;
        }
      }
      if (maxDriftSec > vfrTolSec) {
        fail(`${label} variable frame rate (VFR) detected at frame #${maxDriftIdx} (PTS drift ${round(maxDriftSec)}s > ${round(vfrTolSec)}s); transcode to CFR first.`);
      }
    }
  }
  const vStart = streamStartSec(v);
  const startTol = Math.max(0.08, 2 / fps);
  const audioStreams = streams.filter((x) => x.codec_type === 'audio');
  const audioTol = Math.max(0.15, 3 / fps);
  const audioGapTol = 0.08;
  for (let aIdx = 0; aIdx < audioStreams.length; aIdx++) {
    const st = audioStreams[aIdx];
    const trackTag = audioStreams.length > 1 ? ` #${st.index ?? aIdx}` : '';
    const aStart = streamStartSec(st);
    if (Math.abs(aStart - vStart) > startTol) {
      fail(`${label} audio stream${trackTag} start_time (${round(aStart)}s) does not match video (${round(vStart)}s).`);
    }
    const audioSeconds = positive(st?.duration);
    if (audioSeconds && Math.abs(audioSeconds - seconds) > audioTol) {
      fail(label + ' audio stream' + trackTag + ' duration ' + round(audioSeconds) + 's does not match video duration ' + round(seconds) + 's.');
    }
    const timing = probeAudioDecodedTiming(bin, filename, Number.isInteger(st?.index) ? st.index : aIdx);
    if (!timing || timing.count < 1) {
      fail(`${label} audio stream${trackTag} decoded 0 audio packets/frames (corrupt or empty audio stream).`);
    }
    if (Math.abs(timing.firstStart - vStart) > startTol) {
      fail(`${label} audio stream${trackTag} first decoded packet (${round(timing.firstStart)}s) does not match video start (${round(vStart)}s).`);
    }
    if (timing.maxGap > audioGapTol) {
      fail(`${label} audio stream${trackTag} has a middle gap of ${round(timing.maxGap)}s (> ${audioGapTol}s) at ${round(timing.maxGapAt ?? 0)}s.`);
    }
    if (Math.abs(timing.totalDur - decodedSec) > audioTol) {
      fail(`${label} audio stream${trackTag} decoded duration ${round(timing.totalDur)}s does not match video duration ${round(decodedSec)}s.`);
    }
    const expectedVideoEnd = vStart + decodedSec;
    if (Math.abs(timing.lastEnd - expectedVideoEnd) > audioTol) {
      fail(`${label} audio stream${trackTag} decoded end ${round(timing.lastEnd)}s does not match video end ${round(expectedVideoEnd)}s.`);
    }
  }
  return {
    width: swap ? height : width, height: swap ? width : height, codedWidth: width, codedHeight: height,
    rotation, fps: round(fps), durationSeconds: round(seconds), frames: decodedFrames,
    codec: v.codec_name ?? null, hasAudio: audioStreams.length > 0,
  };
}

function assertValidWavBytes(filename, label) {
  const fd = fs.openSync(filename, 'r');
  try {
    const fileSize = fs.fstatSync(fd).size;
    if (fileSize < 44) fail(label + ' is not a readable WAV.');
    const hdr = Buffer.allocUnsafe(12);
    if (fs.readSync(fd, hdr, 0, 12, 0) !== 12 ||
        hdr.toString('ascii', 0, 4) !== 'RIFF' ||
        hdr.toString('ascii', 8, 12) !== 'WAVE') {
      fail(label + ' is not a readable WAV.');
    }
    const riffDeclaredSize = hdr.readUInt32LE(4) + 8;
    if (riffDeclaredSize > fileSize) fail(label + ' has a truncated RIFF container.');
    const limit = Math.min(fileSize, riffDeclaredSize);
    let pos = 12;
    let fmt = null;
    let dataSize = null;
    const chunkHdr = Buffer.allocUnsafe(8);
    while (pos + 8 <= limit) {
      if (fs.readSync(fd, chunkHdr, 0, 8, pos) !== 8) break;
      const tag = chunkHdr.toString('ascii', 0, 4);
      const size = chunkHdr.readUInt32LE(4);
      const start = pos + 8;
      const end = start + size;
      if (end > limit) fail(label + " has truncated '" + tag + "' chunk.");
      if (tag === 'fmt ') {
        if (fmt) fail(label + ' contains duplicate fmt chunks.');
        if (size < 16 || size === 17) fail(label + ' has invalid fmt chunk.');
        const readLen = size >= 40 ? 40 : (size >= 18 ? 18 : 16);
        const fmtBuf = Buffer.allocUnsafe(readLen);
        if (fs.readSync(fd, fmtBuf, 0, readLen, start) !== readLen) fail(label + ' has unreadable fmt chunk.');
        const rawFmt = fmtBuf.readUInt16LE(0);
        const channels = fmtBuf.readUInt16LE(2);
        const sampleRate = fmtBuf.readUInt32LE(4);
        const byteRate = fmtBuf.readUInt32LE(8);
        const blockAlign = fmtBuf.readUInt16LE(12);
        const bitsPerSample = fmtBuf.readUInt16LE(14);
        let effFmt = rawFmt;
        if (rawFmt === 0xfffe) {
          if (size < 40) fail(label + ' has invalid extensible fmt chunk.');
          const cbSize = fmtBuf.readUInt16LE(16);
          if (cbSize < 22 || 18 + cbSize > size) {
            fail(label + ' has invalid WAVE_FORMAT_EXTENSIBLE cbSize.');
          }
          const validBits = fmtBuf.readUInt16LE(18);
          if (validBits === 0 || validBits > bitsPerSample) {
            fail(label + ' has invalid WAVE_FORMAT_EXTENSIBLE wValidBitsPerSample.');
          }
          effFmt = fmtBuf.readUInt16LE(24);
          if (fmtBuf.subarray(26, 40).toString('hex') !== '000000001000800000aa00389b71') {
            fail(label + ' has unsupported WAVE_FORMAT_EXTENSIBLE SubFormat GUID.');
          }
        } else if (size >= 18) {
          const extCbSize = fmtBuf.readUInt16LE(16);
          if (18 + extCbSize > size) {
            fail(label + ' has invalid fmt cbSize.');
          }
        }
        const validBits = effFmt === 1
          ? [8, 16, 24, 32].includes(bitsPerSample)
          : effFmt === 3
            ? [32, 64].includes(bitsPerSample)
            : false;
        if (!validBits || channels <= 0 || sampleRate <= 0 ||
            blockAlign !== channels * (bitsPerSample / 8) ||
            byteRate !== sampleRate * blockAlign) {
          fail(label + ' has invalid WAV blockAlign/byteRate or unsupported format.');
        }
        fmt = { blockAlign };
      } else if (tag === 'data') {
        if (dataSize !== null) fail(label + ' contains duplicate data chunks.');
        dataSize = size;
      }
      pos = end + (size % 2);
    }
    if (pos !== limit) {
      fail(label + ' has trailing truncated chunk header or unframed bytes.');
    }
    if (!fmt || dataSize === null || dataSize < fmt.blockAlign || (dataSize % fmt.blockAlign) !== 0) {
      fail(label + ' has corrupt or truncated WAV audio data.');
    }
  } finally {
    fs.closeSync(fd);
  }
}

function inspectWav(bin, filename, label, video) {
  requireExtension(filename, '.wav', label);
  assertValidWavBytes(filename, label);
  const data = probe(bin, filename);
  const stream = data.streams?.find((x) => x.codec_type === 'audio');
  const seconds = positive(stream?.duration, data.format?.duration);
  if (!String(data.format?.format_name).split(',').includes('wav') || !stream || !seconds) fail(label + ' is not a readable WAV.');
  if (Math.abs(seconds - video.durationSeconds) > Math.max(0.05, 2 / video.fps)) {
    fail(label + ' duration ' + round(seconds) + 's does not match master ' + video.durationSeconds + 's. Export aligned full-length stems.');
  }
  return { durationSeconds: round(seconds), sampleRate: positive(stream.sample_rate), channels: positive(stream.channels) };
}

function timestamp(value) {
  const m = /^(\d{2,}):([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(value);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000 : NaN;
}

function readSrt(filename, video) {
  requireExtension(filename, '.srt', 'Subtitle');
  const bytes = fs.readFileSync(filename);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { fail('SRT must be UTF-8.'); }
  const value = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!value) fail('SRT is empty; supply a non-empty subtitle track.');
  const blocks = value.split(/\n[ \t]*\n+/).filter((x) => x.trim());
  let last = 0;
  let priorStart = -1;
  for (const [i, block] of blocks.entries()) {
    const lines = block.trim().split('\n');
    const arrowIndices = [];
    for (let li = 0; li < lines.length; li++) {
      if (lines[li].includes('-->')) arrowIndices.push(li);
    }
    if (arrowIndices.length > 1) {
      fail('Subtitle block ' + (i + 1) + " contains multiple '-->' timing lines without a blank-line separator.");
    }
    const timingIndex = /^\d+$/.test(lines[0].trim()) ? 1 : 0;
    if (arrowIndices.length !== 1 || arrowIndices[0] !== timingIndex) {
      fail('Invalid or misplaced subtitle timing line in cue ' + (i + 1) + '.');
    }
    const times = /^(\S+)[ \t]+-->[ \t]+(\S+)(?:[ \t]+.*)?$/.exec(lines[timingIndex]?.trim() ?? '');
    const start = timestamp(times?.[1] ?? '');
    const end = timestamp(times?.[2] ?? '');
    if (!Number.isFinite(start) || !(end > start) || start < priorStart || !lines.slice(timingIndex + 1).join('').trim()) {
      fail('Invalid or out-of-order subtitle time/text in cue ' + (i + 1) + '.');
    }
    if (end > video.durationSeconds + Math.max(0.05, 1 / video.fps)) fail('Subtitle cue ' + (i + 1) + ' exceeds master duration.');
    priorStart = start;
    last = Math.max(last, end);
  }
  // BOM and CRLF simplify import of Chinese captions in Windows tools.
  return { content: '\uFEFF' + value.replace(/\n/g, '\r\n') + '\r\n', cueCount: blocks.length, lastEndSeconds: round(last) };
}

function safeName(value) {
  return String(value ?? '').normalize('NFKC').replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').trim().replace(/[. ]+$/u, '').slice(0, 64) || 'media';
}

function readNleManifest(root, filename, video) {
  let data;
  try { data = JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, '')); }
  catch { fail('Cannot read NLE manifest JSON.'); }
  if (!data || !Array.isArray(data.missingMedia) || data.missingMedia.length ||
      !Array.isArray(data.invalidMedia) || data.invalidMedia.length ||
      !Array.isArray(data.segments) || !data.segments.length) {
    fail('NLE manifest lacks verified media. Re-export with export-nle --require-media.');
  }
  if (!['segments', 'master-explicit', 'master-fallback'].includes(data.mediaMode)) {
    fail('Unsupported NLE mediaMode: ' + data.mediaMode);
  }
  if (data.width !== video.width || data.height !== video.height || !(Math.abs(data.fps - video.fps) <= 0.01) ||
      !Number.isSafeInteger(data.totalFrames) || data.totalFrames < 1 ||
      (video.frames != null && data.totalFrames !== video.frames) ||
      Math.abs(data.totalFrames / video.fps - video.durationSeconds) > Math.max(0.05, 2 / video.fps)) {
    fail('NLE manifest dimensions, frame rate or timeline length do not match selected master.');
  }
  let next = 0;
  const ids = new Set();
  for (const seg of data.segments) {
    if (!seg || typeof seg.id !== 'string' || !seg.id || ids.has(seg.id) ||
        typeof seg.filePath !== 'string' || !seg.filePath ||
        !Number.isSafeInteger(seg.startFrame) || !Number.isSafeInteger(seg.endFrame) || seg.startFrame !== next ||
        seg.endFrame < seg.startFrame || seg.endFrame >= data.totalFrames) {
      fail('NLE shots must form a contiguous timeline without duplicate shot IDs.');
    }
    ids.add(seg.id);
    next = seg.endFrame + 1;
  }
  if (next !== data.totalFrames) fail('NLE shot ranges do not cover the full timeline.');
  if (data.mediaMode !== 'segments') {
    const ranges = data.segments.map((seg) => {
      const source = inputPath(root, seg.filePath, 'NLE master', 'file', path.dirname(filename));
      return { source, seg };
    });
    return { data, ranges };
  }
  return { data, ranges: null };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeGainDb(value) {
  const rounded = Number(value.toFixed(3));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function parseFiniteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(label + ' must be a finite number.');
  }
  return value;
}

function loadStemsFromDir(stemRoot) {
  const stemsManifestPath = path.join(stemRoot, 'stems_manifest.json');
  const manifestStat = fs.lstatSync(stemsManifestPath, { throwIfNoEntry: false });
  if (manifestStat) {
    if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
      fail('stems_manifest.json must be a regular file inside the stems directory.');
    }
    if (!contained(stemRoot, fs.realpathSync(stemsManifestPath))) {
      fail('stems_manifest.json resolves outside the stems directory.');
    }
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(stemsManifestPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      fail('stems_manifest.json is corrupt or unparseable JSON.');
    }
    if (!isPlainObject(manifest) || !isPlainObject(manifest.stems)) {
      fail('Invalid stems_manifest.json (expected a JSON object with a stems map).');
    }
    let remixGainDb = 0;
    if (manifest.remixGainDb !== undefined && manifest.remixGainDb !== null) {
      remixGainDb = parseFiniteNumber(manifest.remixGainDb, 'stems_manifest.json remixGainDb');
      if (manifest.remixLinearGain !== undefined && manifest.remixLinearGain !== null) {
        const lin = parseFiniteNumber(manifest.remixLinearGain, 'stems_manifest.json remixLinearGain');
        if (lin <= 0) fail('stems_manifest.json remixLinearGain must be > 0.');
        const linAsDb = 20 * Math.log10(lin);
        if (Math.abs(linAsDb - remixGainDb) > 0.05) {
          fail('stems_manifest.json has conflicting remixGainDb (' + remixGainDb + ' dB) and remixLinearGain (' + lin + ').');
        }
      }
    } else if (manifest.remixLinearGain !== undefined && manifest.remixLinearGain !== null) {
      const lin = parseFiniteNumber(manifest.remixLinearGain, 'stems_manifest.json remixLinearGain');
      if (lin <= 0) fail('stems_manifest.json remixLinearGain must be > 0.');
      remixGainDb = 20 * Math.log10(lin);
    }
    const sources = [];
    for (const [role, info] of Object.entries(manifest.stems)) {
      if (typeof role !== 'string' || !role.trim()) {
        fail('stems_manifest.json contains an empty stem role.');
      }
      if (typeof info !== 'string' && !isPlainObject(info)) {
        fail('Invalid stem entry for ' + role + ' in stems_manifest.json.');
      }
      const relFile = typeof info === 'string' ? info : info.file;
      if (typeof relFile !== 'string' || !relFile.trim()) {
        fail('Missing stem file path for ' + role + ' in stems_manifest.json.');
      }
      const file = inputPath(stemRoot, relFile, 'WAV stem ' + role, 'file', stemRoot);
      let stemGainDb = 0;
      if (isPlainObject(info) && info.gainDb !== undefined && info.gainDb !== null) {
        stemGainDb = parseFiniteNumber(info.gainDb, 'stems_manifest.json[' + role + '].gainDb');
      }
      sources.push({ file, role, gainDb: normalizeGainDb(stemGainDb + remixGainDb) });
    }
    if (!sources.length) fail('stems_manifest.json has no individual WAV stems.');
    return sources;
  }
  const scanned = fs.readdirSync(stemRoot, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.wav$/i.test(e.name) && !/^master_mix\.wav$/i.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
    .map((e) => ({ file: inputPath(stemRoot, e.name, 'WAV stem', 'file', stemRoot), role: path.parse(e.name).name, gainDb: 0 }));
  if (!scanned.length) fail('Stems directory has no individual WAV stems (master_mix.wav is not a stem).');
  return scanned;
}

function prepare(root, flags) {
  const probeBin = flags['ffprobe-bin'] ?? 'ffprobe';
  const videoFile = inputPath(root, flags.video, 'MP4');
  const video = inspectVideo(probeBin, videoFile, 'MP4');
  const out = outputPath(root, flags['out-dir'] ?? path.join('out', 'jianying-' + flags.mode));
  const subtitle = flags.srt ? readSrt(inputPath(root, flags.srt, 'SRT'), video) : null;
  const nleFile = flags['nle-manifest'] ? inputPath(root, flags['nle-manifest'], 'NLE manifest') : null;
  const nle = nleFile ? readNleManifest(root, nleFile, video) : null;
  const shots = [];
  const stems = [];
  const pad = (n) => String(n).padStart(3, '0');
  if (nle) {
    let totalShotFrames = 0;
    let totalShotDurationSec = 0;
    for (const [i, seg] of nle.data.segments.entries()) {
      const frames = seg.endFrame - seg.startFrame + 1;
      const item = {
        id: seg.id, title: typeof seg.title === 'string' ? seg.title : seg.id,
        startFrame: seg.startFrame, endFrameInclusive: seg.endFrame,
        startSeconds: round(seg.startFrame / video.fps), durationSeconds: round(frames / video.fps),
      };
      if (nle.data.mediaMode === 'segments') {
        if (seg.sourceStartFrame !== 0 || seg.assetDurationFrames !== frames) {
          fail('Shot ' + seg.id + ' is not an independently cut clip. Re-export in segments mode with complete shot media.');
        }
        const source = inputPath(root, seg.filePath, 'NLE shot ' + seg.id, 'file', path.dirname(nleFile));
        const info = inspectVideo(probeBin, source, 'NLE shot ' + seg.id);
        if (info.width !== video.width || info.height !== video.height || Math.abs(info.fps - video.fps) > 0.01 ||
            info.frames !== frames ||
            Math.abs(info.durationSeconds - frames / video.fps) > Math.max(0.05, 2 / video.fps)) {
          fail('Shot ' + seg.id + ' has invalid dimensions, rate or length for its timeline range.');
        }
        totalShotFrames += info.frames;
        totalShotDurationSec += info.durationSeconds;
        shots.push({ source, item: { ...item, frames: info.frames, file: 'shots/' + pad(i + 1) + '-' + safeName(seg.id) + '.mp4' } });
      } else {
        const sourceInfo = nle.ranges[i];
        // A master-backed export must reference the exact master the user selected;
        // otherwise ranges could silently refer to an unrelated same-spec video.
        if (sourceInfo.source !== videoFile || seg.sourceStartFrame !== seg.startFrame) {
          fail('Master-backed timeline does not reference the selected MP4 at matching source offsets.');
        }
        shots.push({ source: null, item: { ...item, file: null } });
      }
    }
    if (nle.data.mediaMode === 'segments') {
      if (totalShotFrames !== video.frames || totalShotFrames !== nle.data.totalFrames ||
          Math.abs(totalShotDurationSec - video.durationSeconds) > Math.max(0.05, 2 / video.fps)) {
        fail('Total decoded shot frames (' + totalShotFrames + ') or duration (' + round(totalShotDurationSec) +
          's) does not match master (' + video.frames + ' frames, ' + video.durationSeconds + 's).');
      }
    }
  }
  let stemSources = [];
  if (flags['stems-dir']) {
    const stemRoot = inputPath(root, flags['stems-dir'], 'Stems directory', 'dir');
    stemSources = loadStemsFromDir(stemRoot);
  } else if (Array.isArray(nle?.data.audioStems)) {
    const defaultRemixGainDb = nle.data.stemsRemixGainDb !== undefined && nle.data.stemsRemixGainDb !== null
      ? parseFiniteNumber(nle.data.stemsRemixGainDb, 'NLE manifest stemsRemixGainDb')
      : 0;
    stemSources = nle.data.audioStems.map((e) => {
      if (!isPlainObject(e) || typeof e.filePath !== 'string' || !e.filePath.trim()) {
        fail('Invalid WAV stem entry in NLE manifest.');
      }
      const gainDb = e.gainDb !== undefined && e.gainDb !== null
        ? normalizeGainDb(parseFiniteNumber(e.gainDb, 'NLE manifest audioStems gainDb'))
        : normalizeGainDb(defaultRemixGainDb);
      return { file: inputPath(root, e.filePath, 'NLE WAV stem', 'file', path.dirname(nleFile)), role: e.role, gainDb };
    });
  }
  for (const [i, stem] of stemSources.entries()) {
    const role = typeof stem.role === 'string' && stem.role ? stem.role : path.parse(stem.file).name;
    const metadata = inspectWav(probeBin, stem.file, 'Stem ' + role, video);
    stems.push({
      source: stem.file,
      item: { role, file: 'stems/' + pad(i + 1) + '-' + safeName(role) + '.wav', gainDb: stem.gainDb, ...metadata },
    });
  }
  const effectiveVideoHasAudio = Boolean(video.hasAudio);
  const effectiveVideoAudioMuted = effectiveVideoHasAudio
    ? (typeof nle?.data?.videoAudioMuted === 'boolean' ? nle.data.videoAudioMuted : null)
    : null;
  return {
    out,
    videoFile,
    video,
    subtitle,
    shots,
    stems,
    videoHasAudio: effectiveVideoHasAudio,
    videoAudioMuted: effectiveVideoAudioMuted,
    videoName: flags.mode === 'publish' ? 'publish.mp4' : 'master.mp4',
  };
}

function instructions(mode, prepared) {
  const lines = [
    '剪映专业版（Windows）交付包',
    '',
    '这是普通媒体文件包，不是剪映原生草稿，不会自动创建时间线。',
    '封装过程未转码；只核对了可读取的媒体信息与时长，不代表已在剪映中导入或播放。',
    '',
  ];
  if (mode === 'publish') {
    lines.push('直接发布：先播放 publish.mp4 确认画面、音频及字幕状态，再上传。是否已有压字由提供成片的人确认。');
  } else {
    lines.push(
      '1. 新建项目，核对帧率、分辨率。将 master.mp4 从 00:00 放在视频轨；自行确认母片未烧录字幕。',
      '2. 在剪映字幕导入功能中选择 captions.srt；若当前版本没有该入口，保留 SRT 并手工处理字幕。',
    );
    if (prepared.stems.length) {
      if (!prepared.video.hasAudio || prepared.videoHasAudio === false) {
        lines.push('3. 将 stems/ 中的独立 WAV 从 00:00 对齐；所选 master.mp4 本身无音轨，无需静音母片，直接使用分轨音频即可。');
      } else if (prepared.videoAudioMuted === true) {
        lines.push('3. 将 stems/ 中的独立 WAV 从 00:00 对齐；原导出已将母片音轨静音，请在剪映中将 master.mp4 音轨静音，避免声音叠加。');
      } else if (prepared.videoAudioMuted === false) {
        lines.push('3. 将 stems/ 中的独立 WAV 从 00:00 对齐；原导出已指定保留母片音轨（--keep-video-audio），请保留 master.mp4 音轨与分轨混音（勿静音母片），导出前试听确认响度平衡。');
      } else {
        lines.push('3. 将 stems/ 中的独立 WAV 从 00:00 对齐；未提供 NLE 静音策略标记（或为旧版清单），请人工确认 master.mp4 音轨是否需要静音以避免声音叠加。');
      }
      lines.push('   分轨增益调整（按以下精确 dB 值设置各分轨音量，0 dB 表示保持原音量，确保重混后与母片响度一致）：');
      for (const s of prepared.stems) {
        const g = s.item.gainDb;
        const gText = Math.abs(g) < 0.001 ? '0 dB（原音量）' : (g > 0 ? '+' : '') + g + ' dB';
        lines.push('   - ' + s.item.file + '（' + s.item.role + '）：' + gText);
      }
    }
    if (prepared.shots.some((s) => s.source)) {
      lines.push('逐镜重剪：也可用 shots/ 中的片段按编号替代母片；manifest.json 记录每个镜头的起点和时长。');
    } else if (prepared.shots.length) {
      lines.push('原时间线使用同一母片，未另造镜头文件；如需拆镜，按 manifest.json 的镜头起点在剪映手动切分。');
    }
    lines.push('导出前抽查首尾、字幕同步及音量；分轨时长检查不能证明内容本身已对齐。');
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function writePackage(mode, prepared) {
  const { out, videoFile, videoName, video, subtitle, stems, shots, videoHasAudio, videoAudioMuted } = prepared;
  const parent = path.dirname(out);
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, '.jianying-pack-'));
  const manifest = {
    schemaVersion: 1, mode, nativeJianyingDraft: false, video: { file: videoName, ...video },
    subtitles: subtitle ? { file: 'captions.srt', cueCount: subtitle.cueCount, lastEndSeconds: subtitle.lastEndSeconds } : null,
    videoHasAudio,
    videoAudioMuted,
    stems: stems.map((entry) => entry.item), shots: shots.map((entry) => entry.item),
    burnedSubtitlesChecked: false,
  };
  try {
    fs.copyFileSync(videoFile, path.join(stage, videoName), fs.constants.COPYFILE_EXCL);
    if (subtitle) fs.writeFileSync(path.join(stage, 'captions.srt'), subtitle.content, 'utf8');
    for (const media of [...stems, ...shots].filter((entry) => entry.source)) {
      const destination = path.join(stage, ...media.item.file.split('/'));
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(media.source, destination, fs.constants.COPYFILE_EXCL);
    }
    fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(stage, '剪映导入说明.txt'), instructions(mode, prepared), 'utf8');
    if (fs.lstatSync(out, { throwIfNoEntry: false })) fail('Output path already exists; choose a new --out-dir.');
    fs.renameSync(stage, out);
  } finally {
    // Only the uniquely owned staging directory can be deleted, never project inputs.
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return manifest;
}

try {
  const args = process.argv.slice(2);
  if (args.some((arg) => ['--help', '-h'].includes(arg))) {
    console.log(usage());
  } else {
    const flags = parse(args);
    const root = fs.realpathSync(path.resolve(flags.project ?? '.'));
    if (!fs.statSync(root).isDirectory()) fail('--project must be a directory.');
    const prepared = prepare(root, flags);
    const m = writePackage(flags.mode, prepared);
    console.log('JIANYING_PACK_OK=1 mode=' + flags.mode + ' shots=' + m.shots.filter((x) => x.file).length + ' stems=' + m.stems.length);
    console.log(path.relative(root, prepared.out));
  }
} catch (error) {
  console.error('[FAIL] ' + (error instanceof Error ? error.message : error));
  console.error(usage());
  process.exitCode = 1;
}
