#!/usr/bin/env node
// 生产调度只组合已有的清单、预览、渲染和质检命令。临时输入不随成片交付。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sha = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const regular = (file) => fs.lstatSync(file, { throwIfNoEntry: false })?.isFile();
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
function inputJson(file) {
  if (!regular(file) || fs.statSync(file).size > 16 * 1024 * 1024) throw new Error('输入必须是 16 MiB 以内的普通 JSON 文件');
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}
const formats = {
  landscape: ['Landscape', 1920, 1080, 'generic', '16:9', '横向叙事，左侧文字与右侧主体分区'],
  vertical: ['Vertical', 1080, 1920, 'douyin', '9:16', '主体靠近安全区中心，字幕避开操作栏'],
  feed: ['Feed', 1080, 1440, 'generic', '3:4', '标题置顶，主体与字幕纵向排列'],
  square: ['Square', 1080, 1080, 'generic', '1:1', '左对齐信息带，主体和说明上下分区'],
  cinema: ['Cinema', 2520, 1080, 'generic', '21:9', '宽幅留白，增加横向运镜和视差深度'],
};
const aliases = { bilibili: 'landscape', youtube: 'landscape', douyin: 'vertical', kuaishou: 'vertical',
  xhs: 'feed', xiaohongshu: 'feed', social: 'square', wide: 'cinema' };
export function platformList(value) {
  const names = value === undefined || value === 'all' ? Object.keys(formats) : String(value).split(',').map((k) => k.trim().toLowerCase());
  const list = new Set();
  for (const raw of names) {
    const name = Object.hasOwn(aliases, raw) ? aliases[raw] : raw;
    if (!Object.hasOwn(formats, name)) throw new Error('未知目标平台，请用 landscape,vertical,feed,square,cinema');
    list.add(name);
  }
  return [...list].map((name) => {
    const [suffix, width, height, platform, ratio, strategy] = formats[name];
    return { name, comp: 'MainComposition-' + suffix, width, height, platform, ratio, strategy };
  });
}

export function destination(projectDir, key, name, create) {
  const root = fs.realpathSync(projectDir);
  const outDir = path.join(root, 'out');
  let output = path.resolve(root, name || ('out/' + key));
  const rel = path.relative(outDir, output);
  const parts = rel.split(path.sep);
  if (!rel || path.isAbsolute(rel) || parts.some((s) => !/^[\p{L}\p{N}_-][\p{L}\p{N} _.-]*$/u.test(s) || /[. ]$/.test(s))) {
    throw new Error('--out-dir 仅可选择工程 out 下独立的新目录');
  }
  let dir = root;
  for (const part of ['out', ...parts.slice(0, -1)]) {
    dir = path.join(dir, part);
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (st && !st.isDirectory()) throw new Error('交付路径不可经过链接或文件');
    if (create && !st) fs.mkdirSync(dir);
  }
  if (fs.lstatSync(output, { throwIfNoEntry: false })) {
    if (name) throw new Error('交付目录已存在，请选新目录');
    output += '-' + crypto.randomUUID().slice(0, 8);
  }
  if (create) fs.mkdirSync(output);
  return output;
}

function processFile(bin, args, cwd, title, stdin = 'ignore') {
  const result = spawnSync(bin, args, { cwd, windowsHide: true, encoding: 'utf8', timeout: 900000,
    stdio: [stdin, 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0 || result.error) {
    const reason = String(result.stderr || '').trim().split(/\r?\n/)[0];
    if (reason) console.error('[本机] ' + reason.slice(0, 420));
    throw new Error(title + '失败');
  }
  return result.stdout;
}

function optionalAudio(ctx, durationSec) {
  const { flags, projectDir, ffprobe, ffmpeg, sha256File } = ctx;
  if (!flags.narration) return null;
  if (!ffmpeg || !ffprobe) throw new Error('已有旁白需要 ffmpeg 和 ffprobe');
  const file = path.resolve(projectDir, flags.narration);
  if (!regular(file)) throw new Error('未找到旁白文件');
  const probe = JSON.parse(processFile(ffprobe, ['-v','error','-show_entries','stream=codec_type,duration:format=duration','-of','json',file], projectDir, '旁白测量'));
  const track = probe.streams?.find((s) => s.codec_type === 'audio');
  const seconds = Number(track?.duration ?? probe.format?.duration);
  if (!track || !(seconds > 0) || !Number.isFinite(seconds) || seconds > durationSec + .05) {
    throw new Error('旁白必须是有效音轨且不超过正片时长，禁止静默截断');
  }
  return { file, seconds, digest: sha256File(file) };
}
function subtitles(ctx, m) {
  if (!ctx.flags.captions) return null;
  const file = path.resolve(ctx.projectDir, ctx.flags.captions);
  if (!regular(file) || fs.statSync(file).size > 2 * 1024 * 1024) throw new Error('请提供不超过 2 MiB 的本地 SRT 字幕');
  const errors = [];
  const rows = ctx.parseSrtFileStrict(fs.readFileSync(file, 'utf8'), 'captions', errors);
  if (errors.length || !rows.length || rows.some((c, i) => !c.text.trim() || !Number.isFinite(c.startSec) ||
    !Number.isFinite(c.endSec) || c.startSec < 0 || c.endSec <= c.startSec || c.endSec > m.contentDurationSec + .001 ||
    (i && rows[i-1].endSec > c.startSec))) throw new Error('临时字幕为空、时间重叠、格式不符或超出正片');
  return rows;
}

const sourceKeys = ['compId','entryHash','assetHash','propsHash','width','height','fps','durationInFrames'];
const sourceOf = (m) => Object.fromEntries(sourceKeys.map((key) => [key, m[key]]));
// 仅处理有效镜头。每次复检都重新检查路径与内容，同一批次相同字节只需解码一次。
export function visualInputs(ctx, manifest) {
  const images = new Map();
  const root = fs.realpathSync(ctx.projectDir);
  for (const scene of manifest.scenes) {
    if (scene.visual === undefined) continue;
    const src = typeof scene.visual === 'string' ? scene.visual : scene.visual.src;
    if (images.has(src)) continue;
    let file = root;
    for (const part of ['public', ...src.split('/')]) {
      file = path.join(file, part);
      if (fs.lstatSync(file).isSymbolicLink()) throw new Error('镜头图片路径不可经过链接');
    }
    const rel = path.relative(path.join(root,'public'),fs.realpathSync(file));
    if (!regular(file) || path.isAbsolute(rel) || rel.split(path.sep).includes('..')) throw new Error('镜头图片越出工程 public 目录');
    const digest = ctx.sha256File(file);
    images.set(src,digest);
    const svg = /\.svg$/i.test(src);
    const key = (svg ? 'svg:' : 'image:') + digest;
    if (ctx.decodedImages.has(key)) continue;
    if (svg) {
      // 部分 ffmpeg 构建没有 SVG 解码器，真实绘制仍由浏览器负责。
      if (!/<svg(?:\s|\/?>)/i.test(fs.readFileSync(file,'utf8'))) throw new Error('镜头图片缺少 SVG 根元素');
      console.warn('[镜头图片] SVG 需在 Remotion 实渲中核验');
    } else {
      if (!ctx.ffmpeg) throw new Error('镜头图片解码需要 ffmpeg');
      const fd = fs.openSync(file,'r');
      try {
        // 文件描述符限制输入来源，禁止素材作为播放列表继续加载其他文件或网络地址。
        const decoded = processFile(ctx.ffmpeg,['-nostdin','-v','error','-xerror','-protocol_whitelist','pipe',
          '-i','pipe:0','-map','0:v:0','-frames:v','1','-f','framehash','-'],root,'镜头图片解码',fd);
        if (!/^0,\s*[-\d]+,/m.test(decoded)) throw new Error('镜头图片没有可解码画面');
      } finally { fs.closeSync(fd); }
    }
    ctx.decodedImages.add(key);
  }
  return images.size ? sha([...images]) : null;
}
function planShots(ctx, m) {
  const rows = m.scenes.map((s, i) => ({
    index: i + 1, id: s.id, startFrame: ctx.firstFrameAtOrAfter(s.startSec, m.fps),
    endExclusive: Math.min(m.durationInFrames, ctx.firstFrameAtOrAfter(s.endSec, m.fps)),
    motion: s.motion ?? ['push','pan-left','pull','pan-right'][i % 4],
  }));
  if (!rows.length || rows.some((s, i) => !s.id || s.endExclusive <= s.startFrame || !Number.isInteger(s.endExclusive) ||
      s.startFrame !== (i ? rows[i-1].endExclusive : 0) || !['push','pull','pan-left','pan-right'].includes(s.motion)) ||
      new Set(rows.map((s) => s.id)).size !== rows.length) throw new Error('分镜需要连续、唯一、至少一帧的镜头与有效运镜');
  if (m.showCredit && m.effectiveCreditDurationSec > 0) {
    const startFrame = ctx.firstFrameAtOrAfter(m.contentDurationSec, m.fps);
    if (rows.at(-1).endExclusive !== startFrame || startFrame >= m.durationInFrames) {
      throw new Error('正片与署名尾屏未在同一帧交接');
    }
    rows.push({ index: rows.length + 1, id: 'credit', startFrame, endExclusive: m.durationInFrames, motion: 'cut' });
  }
  if (rows.at(-1).endExclusive !== m.durationInFrames) throw new Error('分镜无法覆盖整条时间线');
  return rows;
}
function verifyVideo(ctx, file, m, scale, audio) {
  const { frames, video, audioStreams, decodeError } = ctx.probeSegmentMedia(ctx.ffprobe, file, true);
  if (decodeError || !video || frames !== m.durationInFrames || !Number.isFinite(video.fps) ||
      Math.abs(video.fps - m.fps) > .01 || video.width !== Math.round(m.width * scale) || video.height !== Math.round(m.height * scale) ||
      !Number.isFinite(video.duration) || Math.abs(video.duration * m.fps - frames) > .55) {
    throw new Error('输出视频解码失败或画幅、帧率、帧数、时长不一致');
  }
  const expected = m.durationInFrames / m.fps;
  if (audio && (!audioStreams.length || !Number.isFinite(Number(audioStreams[0].duration)) ||
    Math.abs(Number(audioStreams[0].duration) - expected) > .08)) throw new Error('旁白未正确覆盖预演时间线');
  return { frames, fps: video.fps, width: video.width, height: video.height, durationSec: video.duration,
    audioTracks: audioStreams.length, sha256: ctx.sha256File(file) };
}
function checkInputs(ctx, job, audio) {
  const fresh = ctx.manifest(job.comp, job.args);
  if (!fresh || sha(sourceOf(fresh)) !== sha(sourceOf(job.manifest)) || visualInputs(ctx,fresh) !== job.visualHash ||
      (audio && ctx.sha256File(audio.file) !== audio.digest)) {
    throw new Error('运行期间素材、参数或时间线变化，结果不可复用');
  }
}
function incoming(ctx) {
  const passed = ctx.parsePropsInput(ctx.flags);
  if (['cinemaFrame','cinemaBoard','cinemaDraftCues'].some((key) => Object.hasOwn(passed,key))) throw new Error('请用生产命令选择构图、预演及字幕');
  return passed;
}
function buildJob(ctx, comp, patch, extra = {}) {
  const args = { ...ctx.base, ...extra, props: JSON.stringify({ ...incoming(ctx), ...patch }) };
  const manifest = ctx.manifest(comp, args);
  if (!manifest?.entryHash || !manifest.scenes?.length) throw new Error('未读取到有效工程入口或分镜');
  return { comp, args, manifest, visualHash:visualInputs(ctx,manifest) };
}
async function platformSegments(ctx, job, target, out, audio, temp) {
  const { flags,projectDir }=ctx;
  const cache=path.join(projectDir,'out','.cinema-platforms',target.name);
  for (const dir of [path.join(projectDir,'out'),path.dirname(cache),cache]) {
    const info=fs.lstatSync(dir,{throwIfNoEntry:false});
    if (info && !info.isDirectory()) throw new Error('多平台缓存不可经过文件或链接');
  }
  const options={...job.args, out, 'seg-dir':cache, smart:true, precise:!!flags.precise,
    workers:flags.workers??'1', 'dry-run':!!flags['dry-run'],
    ...(flags['base-port']!==undefined && {'base-port':flags['base-port']}),
    ...(audio && {audio:audio.file,'allow-short-audio':true})};
  let candidate;
  const tools={...ctx.smart,
    onPlan:(plan,snapshot,previous)=>{
      target.plan=plan;
      candidate=verifiedMaster(ctx,target,snapshot,previous,audio);
      target.masterReuse=candidate.reason;
      return candidate.source;
    },
    onTiming:(timing)=>{target.timing=timing;},
    checkLayout:(snapshot,previous)=>{
      const audit=checkPlatformLayout(ctx,target,job,path.dirname(out),temp,snapshot,previous,candidate.dir);
      if (audit) audit.audio=audio?.digest??null;
      return audit;
    }};
  const code=await ctx.renderSegments(job.comp,projectDir,options,null,tools);
  if (code!==0 || !target.plan || (!flags['dry-run'] && !target.timing)) {
    throw new Error(target.name+' 智能分段未完成');
  }
}

async function master(ctx, job, output, audio, target, temp, carry) {
  const { args, comp, manifest } = job;
  const out = path.join(output, 'output.mp4');
  const options = { ...args, out };
  if (carry) {
    const start=Date.now();
    restoreSuccessful(ctx,target,job,output,temp,carry);
    const copy=Date.now();
    fs.copyFileSync(carry.file,out,fs.constants.COPYFILE_EXCL);
    if (ctx.sha256File(out)!==carry.digest) throw new Error('重试期间原成片发生变化');
    target.timing={...target.plan,copyMs:Date.now()-copy,stitchMs:0,renderMs:0,bundleMs:0,
      verifyMs:carry.verifyMs,totalMs:Date.now()-start+carry.verifyMs,reusedMaster:true};
  } else if (target && ctx.flags.smart) {
    await platformSegments(ctx,job,target,out,audio,temp);
  } else if (audio) {
    const code = await ctx.renderSegments(comp, ctx.projectDir, { ...options, audio: audio.file, 'allow-short-audio':true,
      'seg-dir':path.join(output, 'segments'), workers:'1' });
    if (code !== 0) throw new Error('带旁白成片渲染失败');
  } else if (await ctx.render(comp, ctx.projectDir, options) !== 0) throw new Error('成片渲染失败');
  const media = verifyVideo(ctx, out, manifest, 1, audio);
  const gate = path.join(output, 'gate4.json');
  const gateFlags = { 'from-manifest':comp, props:args.props, entry:args.entry, 'show-credit':args['show-credit'],
    'ffmpeg-bin':args['ffmpeg-bin'], 'ffprobe-bin':args['ffprobe-bin'], report:gate, 'allow-silent':Boolean(ctx.flags['allow-silent'] && !audio) };
  for (const key of Object.keys(gateFlags)) if (gateFlags[key] === undefined) delete gateFlags[key];
  if (ctx.gate4(out, ctx.projectDir, gateFlags) !== 0) throw new Error('成片交付检查失败，请查看 gate4.json');
  const audit = inputJson(gate);
  if (!audit.pass || audit.videoSha256 !== media.sha256) throw new Error('成片与质检报告不匹配');
  if (carry) ctx.writeMasterRenderStateEntry(out,{...sourceOf(manifest),entry:manifest.entry,renderRunId:crypto.randomUUID(),
    status:'completed',sha256:media.sha256});
  if (target) {
    const {record,error}=ctx.readMasterOutput(out);
    if (error || record?.status!=='completed' || !record.renderRunId || record.sha256!==media.sha256 ||
        !sourceKeys.every((k)=>record[k]===manifest[k])) throw new Error('母版登记与平台成片不一致');
    target.proof={runId:record.renderRunId,gate:sha(audit),layout:sha(inputJson(path.join(output,'qa/layout_report.json'))),
      stills:sha(inputJson(path.join(output,'qa/qa_stills_report.json')))};
  }
  return media;
}

// 计划阶段也要能运行在尚未安装 TypeScript 的工程中。只沿 registerRoot 的静态绑定
// 追踪所选合成，其他合成、注释、文案或未挂载的包装组件不能替它证明接线。
function assertWired(ctx, comp, mode) {
  const fail = () => { throw new Error(comp + ' 未接入可核验的 ' + mode + ' 组件，请核对入口、合成注册和 StudioFilm'); };
  const load = (file) => {
    if (!file || !regular(file)) fail();
    const src = ctx.stripCommentsPreservingStrings(fs.readFileSync(file,'utf8'));
    return { file, src, code: ctx.stripCommentsPreservingStrings(src, { blankStringLiterals:true }) };
  };
  const binding = (mod, name) => {
    for (const match of mod.code.matchAll(/\bimport\s+(?:\w+\s*,\s*)?\{([^{}]+)\}\s*from\s*(['"])\s*\2/g)) {
      const ref = ctx.collectNamedSpecifiers(match[1]).find((s) => s.local === name);
      if (!ref) continue;
      const spec = mod.src.slice(match.index, match.index + match[0].length).match(/from\s*['"]([^'"]+)['"]$/)?.[1];
      const file = ctx.resolveRelativeImportTarget(mod.file, spec, [ctx.projectDir, path.dirname(mod.file)]);
      return { mod:load(file), name:ref.imported };
    }
    return { mod, name };
  };
  const body = (mod, name) => {
    if (!/^[A-Za-z_]\w*$/.test(name)) fail();
    const prefix = new RegExp('\\b(?:const\\s+' + name + '\\b[^;=]*=\\s*(?:\\([^)]*\\)|\\w+)\\s*=>|function\\s+' +
      name + '\\s*\\([^)]*\\))\\s*([({])').exec(mod.code);
    if (!prefix) fail();
    const start = prefix.index + prefix[0].length;
    const close = prefix[1] === '{' ? '}' : ')';
    let depth = 1;
    for (let i = start; i < mod.code.length; i++) {
      if (mod.code[i] === prefix[1]) depth++;
      if (mod.code[i] === close && --depth === 0) {
        return { src:mod.src.slice(start,i), code:mod.code.slice(start,i), implicit:close === ')' };
      }
    }
    fail();
  };
  const entry = load(ctx.resolveProjectEntryInfo(ctx.projectDir,ctx.flags).entryAbs);
  const calls = [...entry.code.matchAll(/\bregisterRoot\s*\(\s*(\w+)\s*\)/g)];
  if (calls.length !== 1) fail();
  const root = binding(entry,calls[0][1]);
  const rootBody = body(root.mod,root.name);
  const returns = [...rootBody.code.matchAll(/\breturn\b/g)];
  if (rootBody.implicit ? returns.length : returns.length !== 1) fail();
  const resultStart = rootBody.implicit ? 0 : returns[0].index + 'return'.length;
  if (!/^\s*\(?\s*</.test(rootBody.code.slice(resultStart))) fail();
  const registrations = ctx.extractJsxCompositionTags(rootBody.src.slice(resultStart))
    .map((tag) => ctx.readJsxAttributeList(tag))
    .filter((attrs) => attrs.some((a) => a.name === 'id' && (a.quoted ? a.raw :
      /^['"]([^'"]+)['"]$/.exec(a.raw)?.[1]) === comp));
  if (registrations.length !== 1) fail();
  const components = registrations[0].filter((a) => a.name === 'component' && !a.quoted);
  if (components.length !== 1) fail();
  const selected = binding(root.mod,components[0].raw);
  // 旧完整模板可以直接渲染真实场景，不能据此接受分镜或平台重排。
  if (['live','proof'].includes(mode) && selected.name === 'MainComposition' &&
      /\bquality\s*=\s*\{\s*previewQuality\s*\}/.test(selected.mod.code)) return;
  const film = body(selected.mod,selected.name).code;
  // 只接受真实返回的两个分支。提前退出、空镜头数组、未使用的参数和游离的 JSX 均不能算接入。
  const branch = /\bif\s*\(\s*!\s*props\.cinemaBoard\s*\)\s*\{\s*return\s*\(?\s*<CinemaFrameProvider\s+profile\s*=\s*\{\s*(profile|props\.cinemaFrame)\s*\}\s*>\s*<MainComposition\s+\{\s*\.\.\.\s*props\s*\}\s*\/>\s*<\/CinemaFrameProvider>\s*\)?\s*;?\s*\}/.exec(film);
  if (!branch || /\breturn\b/.test(film.slice(0,branch.index))) fail();
  if (branch[1] === 'profile' && !/\bconst\s+profile\s*=\s*props\.cinemaFrame\b/.test(film.slice(0,branch.index))) fail();
  if (mode === 'board') {
    const board = film.slice(branch.index + branch[0].length);
    const split = board.search(/\breturn\b/);
    if (split < 0 || !/\bconst\s+timing\s*=\s*resolveEffectiveScenes\s*\(\s*SCENES\s*,\s*props\.sceneOverrides\s*,\s*CONTENT_DURATION_SEC\s*\)/.test(board.slice(0,split)) ||
        !/^return\s*\(?\s*<CinemaFrameProvider\b[^>]*>\s*(?:<FontLoader\s*\/>\s*)?<CinemaStoryboard\b[^>]*\bscenes\s*=\s*\{\s*timing\.scenes\s*\}/.test(board.slice(split))) fail();
  }
}
function finalSettings() {
  return { previewQuality:'final', cinemaBoard:false };
}
function replayKey(job, audio) {
  return { source:sourceOf(job.manifest), narration:audio?.digest ?? null,
    ...(job.visualHash && { visualHash:job.visualHash }) };
}
export function frameSelection(frames) {
  if (!frames.length || frames.length>512 || frames.some((n)=>!Number.isSafeInteger(n)||n<0)) throw new Error('切点分组非法');
  const terms=frames.map((n)=>'eq(n\\,'+n+')');
  const groups=[];
  for (let j=0;j<terms.length;j+=16) groups.push('('+terms.slice(j,j+16).join('+')+')');
  return groups.join('+');
}

// 按解码序号抽取切点两侧，单帧镜头同时属于相邻两组对照。
function proofCuts(ctx, shots, folder, extract = false) {
  const frames = [...new Set(shots.slice(1).flatMap((s) => [s.startFrame-1,s.startFrame]))];
  const files = new Map();
  if (extract) {
    const ffmpeg = /[\\/]/.test(ctx.ffmpeg) ? path.resolve(ctx.projectDir,ctx.ffmpeg) : ctx.ffmpeg;
    // 分批控制 Windows 命令行长度，输出文件名不依赖用户的镜头 ID。
    for (let i = 0; i < frames.length; i += 512) {
      // 限制表达式嵌套深度，避免较多镜头在生成完预演视频后才提取失败。
      const select = frameSelection(frames.slice(i,i+512));
      processFile(ffmpeg,['-nostdin','-v','error','-xerror','-i','animatic.mp4','-map','0:v:0',
        '-vf','select=' + select,'-fps_mode','vfr','-start_number',String(i),'-n','cut-%05d.png'],folder,'切点对照帧提取');
    }
  }
  for (const [i,frame] of frames.entries()) {
    const file = 'cut-' + String(i).padStart(5,'0') + '.png';
    const absolute = folder && path.join(folder,file);
    if (absolute && (!regular(absolute) || !fs.statSync(absolute).size)) throw new Error('切点对照帧缺失，请重新预演');
    files.set(frame,{frame,file,...(absolute && {sha256:ctx.sha256File(absolute)})});
  }
  return shots.slice(1).map(({id,startFrame:frame},i) => ({
    from:shots[i].id, to:id, frame, before:files.get(frame-1), after:files.get(frame),
  }));
}
const previewModes = ['board','live','proof'];
const validScale = (m,scale) => scale > 0 && scale <= 1 &&
  [m.width,m.height].every((d) => Number.isInteger(d*scale) && d*scale >= 2 && (d*scale)%2 === 0);
function checkApproval(ctx, job, audio, doc) {
  const file = path.resolve(ctx.projectDir, ctx.flags.approve);
  const clip = path.join(path.dirname(file),'animatic.mp4');
  if (sha(inputJson(file)) !== sha(doc) || doc.schema !== 'cinema-animatic/1' || doc.status !== 'ready' ||
      sha(doc.finalInputs) !== sha(replayKey(job,audio)) || !regular(clip) || doc.media?.sha256 !== ctx.sha256File(clip)) {
    throw new Error('预演记录、视频、工程参数或旁白已变化，请重新预演并确认');
  }
  if (doc.mode === 'proof') {
    if (!ctx.ffprobe) throw new Error('高保真预演确认需要 ffprobe');
    const m = job.manifest;
    const shots = planShots(ctx,m);
    if (doc.quality !== 'final' || doc.fps !== m.fps || doc.frames !== m.durationInFrames ||
        doc.captions !== (m.cues.length ? 'timeline' : 'none') || doc.narrationSeconds !== audio?.seconds ||
        !Number.isFinite(doc.scale) || !validScale(m,doc.scale) || doc.width !== m.width*doc.scale || doc.height !== m.height*doc.scale ||
        doc.seconds !== m.totalDurationSec || doc.contentSeconds !== m.contentDurationSec ||
        sha(shots) !== sha(doc.shots) || sha(proofCuts(ctx,shots,path.dirname(file))) !== sha(doc.cuts) ||
        sha(verifyVideo(ctx,clip,m,doc.scale,audio)) !== sha(doc.media)) {
      throw new Error('高保真预演参数、视频或切点对照帧已变化，请重新预演并确认');
    }
  } else if (doc.cuts !== undefined || doc.quality !== (doc.mode === 'board' ? 'vector-proxy' : 'preview')) {
    throw new Error('预演模式与记录不一致');
  }
}

async function animatic(ctx) {
  const { projectDir, flags } = ctx;
  const mode = flags.mode ?? (flags.approve ? 'final' : 'board');
  if (![...previewModes,'final'].includes(mode)) throw new Error('--mode 应为 board、live、proof 或 final');
  const proof = mode === 'proof';
  const promote = mode === 'final';
  if (promote !== !!flags.approve) throw new Error('确认正式出片需提供 --approve <animatic.json>');
  if (promote && (flags.scale || flags.fps || flags.captions)) throw new Error('正式渲染不接受预演比例、帧率或临时字幕');
  if (!promote && flags['allow-silent']) throw new Error('--allow-silent 只用于正式交付检查');
  if (mode !== 'board' && flags.captions) throw new Error('临时 --captions 只用于 board 模式');
  const approval = promote && inputJson(path.resolve(projectDir,flags.approve));
  if (promote && !previewModes.includes(approval?.mode)) throw new Error('预演记录无效，请重新预演并确认');
  const selected = flags.profile ?? (promote ? approval.profile : undefined);
  const frame = selected && platformList(selected);
  if (frame && frame.length !== 1) throw new Error('--profile 仅可选择单一构图');
  const comp = flags.comp ?? frame?.[0].comp ?? 'MainComposition';
  assertWired(ctx,comp,promote ? approval.mode : mode);
  if (frame) assertWired(ctx,comp,'platforms');
  const profile = frame ? { cinemaFrame:frame[0].name } : {};
  const final = buildJob(ctx,comp,{...finalSettings(), ...profile});
  const m = final.manifest;
  if (frame && (m.width * frame[0].height !== m.height * frame[0].width)) throw new Error('--profile 与合成画幅不匹配');
  const audio = optionalAudio(ctx,m.contentDurationSec);
  const tempCues = subtitles(ctx,m);
  if (promote) checkApproval(ctx,final,audio,approval);
  const scale = promote ? 1 : Number(flags.scale ?? (proof && !validScale(m,.5) ? 1 : .5));
  const fps = promote || proof ? m.fps : Number(flags.fps ?? Math.min(12,m.fps));
  if (proof && flags.fps !== undefined && Number(flags.fps) !== fps) throw new Error('proof 必须保留原帧率，请用 --scale 调整尺寸');
  if (!(fps >= 1 && fps <= m.fps) || !validScale(m,scale)) {
    throw new Error('预演的帧率需在 1 至原帧率之间，比例须使宽高为正偶数且不超过原尺寸');
  }
  const job = promote || proof ? final : buildJob(ctx,comp,{
    ...profile, previewQuality:'preview', cinemaBoard:mode === 'board',
    ...(tempCues && {cinemaDraftCues:tempCues}),
  }, {fps:String(fps)});
  const preview = job.manifest;
  const shots = planShots(ctx,preview);
  const record = {
    schema:'cinema-animatic/1', mode, status:'planned', finalInputs:replayKey(final,audio),
    ...(frame && { profile:frame[0].name }),
    fps, scale, frames:preview.durationInFrames, width:preview.width*scale, height:preview.height*scale,
    seconds:preview.totalDurationSec, contentSeconds:preview.contentDurationSec, shots,
    captions:tempCues?'temporary':preview.cues.length?'timeline':mode==='board'?'scene':'none',
    quality:promote || proof?'final':mode==='board'?'vector-proxy':'preview',
    ...(proof && {cuts:proofCuts(ctx,shots)}),
    ...(audio && { narrationSeconds:audio.seconds }),
  };
  const folder = destination(projectDir,promote?'confirmed':'animatic',flags['out-dir'],!flags['dry-run']);
  if (flags['dry-run']) {
    console.log('ANIMATIC_PLAN_JSON=' + JSON.stringify(record));
    return 0;
  }
  if (!ctx.ffprobe || !ctx.ffmpeg) throw new Error('预演及成片核验需要 ffmpeg 和 ffprobe');
  console.log(`[分镜] ${mode} · ${record.width}×${record.height} · ${fps} fps · ${shots.length} 个片段`);
  const video = path.join(folder,promote?'output.mp4':'animatic.mp4');
  if (promote) {
    record.media = await master(ctx,final,folder,audio);
  } else {
    const visual = audio ? path.join(folder,'visual.mp4') : video;
    const result = await ctx.preview(comp, '0-' + preview.totalDurationSec, projectDir, {
      ...job.args, out:visual, scale:String(scale), 'every-nth-frame':'1',
    },preview);
    if (result !== 0) throw new Error('分镜预演渲染失败');
    if (audio) {
      const duration = preview.durationInFrames / preview.fps;
      processFile(ctx.ffmpeg, ['-nostdin','-loglevel','error','-i',visual,'-i',audio.file,'-map','0:v:0','-map','1:a:0',
        '-c:v','copy','-c:a','aac','-ar','48000','-b:a','192k','-af',`apad,atrim=duration=${duration},asetpts=PTS-STARTPTS`,
        '-movflags','+faststart','-n',video],projectDir,'旁白合成');
      fs.unlinkSync(visual);
    }
    record.media = verifyVideo(ctx,video,preview,scale,audio);
    if (proof) {
      record.cuts = proofCuts(ctx,shots,folder,true);
      if (ctx.sha256File(video) !== record.media.sha256) throw new Error('提取切点期间视频已变化');
    }
    if (tempCues && sha(subtitles(ctx,m)) !== sha(tempCues)) throw new Error('预演期间临时字幕发生变化');
  }
  if (job !== final) checkInputs(ctx,job,audio);
  checkInputs(ctx,final,audio);
  if (promote) checkApproval(ctx,final,audio,approval);
  record.status = promote ? 'delivered' : 'ready';
  write(path.join(folder,promote?'confirmed.json':'animatic.json'),record);
  console.log('ANIMATIC_OK=' + path.relative(projectDir,video).split(path.sep).join('/'));
  return 0;
}

function stillCheck(ctx, target, job, dir, temp) {
  const props = path.join(temp,target.name + '.json');
  fs.writeFileSync(props,job.args.props,{ flag:'wx',mode:0o600 });
  const stills = path.join(dir,'qa');
  const args = [path.join(here,'qa-stills-template.mjs'),'--project',ctx.projectDir,'--comp',target.comp,
    '--props',props,'--out-dir',stills,'--layout-audit','--platform',target.platform];
  if (ctx.flags['layout-strict']) args.push('--layout-strict');
  for (const name of ['entry','gl','browser-executable','chrome-mode','frames','max-cps','show-credit']) {
    if (ctx.flags[name] !== undefined) args.push('--'+name,String(ctx.flags[name]));
  }
  processFile(process.execPath,args,process.cwd(),'平台排版质检');
  const report = inputJson(path.join(stills,'layout_report.json'));
  const gate = inputJson(path.join(stills,'qa_stills_report.json'));
  if (!gate.pass || !report.pass || report.schema !== 'cinema-layout/1' || !report.frames?.length ||
      !Array.isArray(report.issues) || !sourceKeys.every((k) => report.source?.[k] === job.manifest[k])) {
    throw new Error('排版检查未通过或输入不一致');
  }
  for (const frame of report.frames) {
    if (!/^layout-[a-zA-Z0-9_-]+\/f\d+\.png$/.test(frame.image) ||
        ctx.sha256File(path.join(stills,frame.image)) !== frame.sha256) throw new Error('排版图校验失败');
  }
  return { status:report.status, frames:report.frames.length, issues:report.issues.length,
    report:target.name+'/qa/layout_report.json', example:target.name+'/qa/'+report.frames[0].image };
}

// 交付目录和上次成功的分片记录独立核验，批次清单中的输出路径不直接用作文件操作参数。
export function confirmedFolder(project,folder) {
  const root=fs.realpathSync(project);
  const resolved=path.resolve(root,folder);
  const rel=path.relative(root,resolved);
  const parts=rel.split(path.sep);
  if (path.isAbsolute(rel) || parts.length<2 || parts[0]!=='out' ||
      parts.some((p)=>!/^[_\p{N}\p{L}-][\p{N}\p{L}_ .-]*$/u.test(p) || /[. ]$/.test(p))) {
    throw new Error('请选择工程 out 下的独立多平台交付目录');
  }
  let dir=root;
  for (const part of parts) {
    dir=path.join(dir,part);
    if (!fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()) throw new Error('交付目录缺失或经过链接');
  }
  return dir;
}

export function readPlatformBatch(project,filename) {
  const file=path.resolve(project,filename);
  if (path.basename(file)!=='platforms.json') throw new Error('请选择多平台批次的 platforms.json');
  const folder=confirmedFolder(project,path.dirname(file));
  const doc=inputJson(path.join(folder,'platforms.json'));
  if (doc?.schema!=='cinema-platforms/1' || doc.stillsOnly!==false || !Array.isArray(doc.targets) ||
      !doc.targets.length || doc.targets.length>Object.keys(formats).length ||
      !Number.isSafeInteger(doc.frames) || doc.frames<1 || !Number.isFinite(doc.fps) || doc.fps<=0) {
    throw new Error('无效的多平台成片清单');
  }
  const seen=new Set();
  for (const t of doc.targets) {
    if (!t || typeof t.name!=='string' || !Object.hasOwn(formats,t.name) || seen.has(t.name) ||
        !['failed','ready','needs-review'].includes(t.status)) throw new Error('批次存在重复画幅或状态无效');
    seen.add(t.name);
    const [spec]=platformList(t.name);
    if (t.comp!==spec.comp || t.width!==spec.width || t.height!==spec.height || t.input?.compId!==spec.comp ||
        t.input?.fps!==doc.fps || t.input?.durationInFrames!==doc.frames ||
        (t.status!=='failed' && (t.file!==t.name+'/output.mp4' || t.gate4!==t.name+'/gate4.json' ||
          t.layout?.report!==t.name+'/qa/layout_report.json' || t.media?.frames!==doc.frames ||
          t.media?.fps!==doc.fps || t.media?.width!==t.width || t.media?.height!==t.height ||
          !/^[a-f0-9]{64}$/.test(t.media?.sha256)))) throw new Error('多平台成片记录与画幅不一致');
  }
  const expected=doc.targets.some((t)=>t.status==='failed')?'failed':
    doc.targets.some((t)=>t.status==='needs-review')?'needs-review':'ready';
  if (doc.status!==expected) throw new Error('多平台批次状态与画幅结果不一致');
  return {doc,folder};
}

function verifiedMaster(ctx,target,snapshot,previous,audio) {
  const record=previous.platformAudit;
  if (target.plan.renderFrames) return {reason:'render'};
  if (snapshot.mode!=='scaffold' || snapshot.fallback || !record || typeof record.folder!=='string' ||
      previous.status!=='completed' || previous.pendingSegments?.length || previous.manifest?.compId!==target.comp ||
      sha(snapshot)!==sha(previous.incremental)) return {reason:'unverified'};
  try {
    const dir=confirmedFolder(ctx.projectDir,record.folder);
    if (path.basename(dir)!==target.name) return {reason:'unverified'};
    const {doc}=readPlatformBatch(ctx.projectDir,path.join(path.dirname(dir),'platforms.json'));
    const prior=doc.targets.find((t)=>t.name===target.name);
    const gate=inputJson(path.join(dir,'gate4.json'));
    const video=path.join(dir,'output.mp4');
    const {record:master,error}=ctx.readMasterOutput(video);
    if (!prior || prior.status==='failed' || !doc.smart || !gate.pass || gate.videoSha256!==record.videoSha256 ||
        prior.proof?.runId!==previous.renderRunId || prior.proof.gate!==sha(gate) ||
        prior.media.sha256!==record.videoSha256 || error || master?.status!=='completed' ||
        !previous.renderRunId || master.renderRunId!==previous.renderRunId || master.sha256!==record.videoSha256 ||
        master.entry!==previous.manifest.entry || !sourceKeys.every((k)=>master[k]===previous.manifest[k] && prior.input[k]===master[k]) ||
        !regular(video) || fs.lstatSync(video).nlink!==1 || ctx.sha256File(video)!==record.videoSha256) return {reason:'unverified'};
    if (record.audio!==(audio?.digest??null) || doc.narration!==record.audio) return {dir,reason:'audio'};
    return {dir,reason:'verified',source:{file:video,digest:record.videoSha256}};
  } catch (err) {
    if (err.code!=='ENOENT') console.warn('[成片] 旧交付记录不可核验，改用分片合成');
    return {reason:'unverified'};
  }
}

function previousLayout(ctx,previous,key,dir) {
  const record=previous.platformAudit;
  if (!key || !dir || record?.key!==key) return null;
  try {
    const qa=path.join(dir,'qa');
    if (!fs.lstatSync(qa).isDirectory()) return null;
    const load=(name,digest)=>{
      const file=path.join(qa,name);
      const result=inputJson(file);
      if (sha(result)!==digest) throw new Error('上次排版报告已变化');
      return result;
    };
    const layout=load('layout_report.json',record.layout);
    const stills=load('qa_stills_report.json',record.stills);
    if (!layout.pass || !stills.pass || !layout.frames.length || !stills.targets.length ||
        !sourceKeys.every((k)=>layout.source[k]===previous.manifest[k]) ||
        [stills.strips,stills.cutPairs,stills.orderChecks,stills.compareGroups,stills.motionChecks].some((items)=>items?.length)) return null;
    const images=new Map();
    for (const {image,sha256} of layout.frames) {
      if (!/^layout-[a-zA-Z0-9_-]+\/f\d+\.png$/.test(image) ||
          !fs.lstatSync(path.dirname(path.join(qa,image))).isDirectory()) return null;
      images.set(image,sha256);
    }
    for (const {name,sha256} of stills.targets) {
      if (typeof name!=='string' || !/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.png$/u.test(name)) return null;
      images.set(name,sha256);
    }
    for (const [name,digest] of images) {
      const file=path.join(qa,name);
      if (!regular(file) || ctx.sha256File(file)!==digest) return null;
    }
    return {qa,layout,stills,images};
  } catch (err) {
    if (err.code!=='ENOENT') console.warn('[构图] 旧抽检记录不可验证，重新检查');
    return null;
  }
}

function measureOrCopyLayout(ctx,target,job,dir,temp,prior) {
  const start=Date.now();
  const qa=path.join(dir,'qa');
  try {
    if (prior) {
      const { layout,stills,images }=prior;
      fs.mkdirSync(qa);
      for (const [name,digest] of images) {
        const file=path.join(qa,name);
        fs.mkdirSync(path.dirname(file),{recursive:true});
        fs.copyFileSync(path.join(prior.qa,name),file,fs.constants.COPYFILE_EXCL);
        if (ctx.sha256File(file)!==digest) throw new Error('复用期间抽检图变化，已中止交付');
      }
      // 原测量时间、源摘要和版本保留在报告中，可追溯到第一次实际测量。
      const measuredSource=layout.measuredSource??layout.source;
      write(path.join(qa,'layout_report.json'),{...layout,source:sourceOf(job.manifest),measuredSource,reused:true});
      write(path.join(qa,'qa_stills_report.json'),{...stills,measuredSource,reused:true});
      target.layout={status:layout.status,frames:layout.frames.length,issues:layout.issues.length,reused:true,
        report:target.name+'/qa/layout_report.json',example:target.name+'/qa/'+layout.frames[0].image};
      console.log('[构图] 已复核并复用 '+target.name+' 的排版报告和静帧');
    } else {
      target.layout={...stillCheck(ctx,target,job,dir,temp),reused:false};
    }
  } finally { target.layoutMs=Date.now()-start; }
}

function layoutOptions(ctx,target) {
  const {flags}=ctx;
  return sha([target.name,target.platform,flags.frames,!!flags['layout-strict'],flags['max-cps'],flags['chrome-mode'],
    ...['qa-stills-template.mjs','layout-audit.mjs'].map((file)=>ctx.sha256File(path.join(here,file)))]);
}

function checkPlatformLayout(ctx,target,job,dir,temp,snapshot,previous,priorDir) {
  const key=snapshot.mode==='scaffold' && !snapshot.fallback ? sha(['cinema-platform-layout/2',snapshot,layoutOptions(ctx,target)]) : null;
  measureOrCopyLayout(ctx,target,job,dir,temp,previousLayout(ctx,previous,key,priorDir));
  if (!key) return null;
  const qa=path.join(dir,'qa');
  return {key,folder:path.relative(ctx.projectDir,dir).split(path.sep).join('/'),
    layout:sha(inputJson(path.join(qa,'layout_report.json'))),stills:sha(inputJson(path.join(qa,'qa_stills_report.json')))};
}

// 显式补跑时从指定批次继承成功版本。即使其他分段任务已覆盖缓存，也不会取错成片。
function retrySource(ctx,job,target,source,prior) {
  if (!source || prior.status==='failed') return null;
  const start=Date.now();
  const dir=confirmedFolder(ctx.projectDir,path.join(source.folder,target.name));
  const file=path.join(dir,'output.mp4');
  const {record,error}=ctx.readMasterOutput(file);
  const gate=inputJson(path.join(dir,'gate4.json'));
  if (!prior.proof?.runId || record?.renderRunId!==prior.proof.runId || error || record.status!=='completed' ||
      !sourceKeys.every((k)=>record[k]===job.manifest[k]) || record.entry!==job.manifest.entry ||
      !gate.pass || sha(gate)!==prior.proof.gate || record.sha256!==prior.media.sha256 ||
      gate.videoSha256!==record.sha256 || !regular(file) || fs.lstatSync(file).nlink!==1 || ctx.sha256File(file)!==record.sha256) {
    throw new Error('原成功画幅的成片或交付记录已失效，请重新执行 --smart');
  }
  target.masterReuse='previous-batch';
  target.plan={mode:'previous-batch',frames:job.manifest.durationInFrames,renderFrames:0,reusedFrames:job.manifest.durationInFrames,
    bundle:{status:'skip',reason:'idle',message:'沿用指定批次中已验证的成片'}};
  return {dir,file,digest:record.sha256,prior,verifyMs:Date.now()-start};
}

function restoreSuccessful(ctx,target,job,dir,temp,carry) {
  const {prior}=carry;
  const previous={manifest:prior.input,platformAudit:{...prior.proof,key:prior.layoutOptions}};
  const layout=previousLayout(ctx,previous,layoutOptions(ctx,target),carry.dir);
  measureOrCopyLayout(ctx,target,job,dir,temp,layout);
}

function summarizePlatforms(summary,started){
  if (!summary.smart) return;
  // 失败的计划不能算作实测。已渲染但未通过交付检查的目标仍保留实际开销。
  const planned=summary.status==='planned';
  const rows=summary.targets.map((t)=>planned?t.plan:t.timing).filter(Boolean);
  const sum=(key)=>rows.reduce((n,t)=>n+t[key],0);
  const totals={targets:summary.targets.length,planned:summary.targets.filter((t)=>t.plan).length,frames:summary.frames*summary.targets.length,
    renderFrames:sum('renderFrames'),reusedFrames:sum('reusedFrames')};
  if (!planned){
    totals.unverifiedFrames=totals.frames-totals.renderFrames-totals.reusedFrames;
    totals.completed=summary.targets.filter((t)=>t.status==='ready'||t.status==='needs-review').length;
    totals.failed=summary.targets.filter((t)=>t.status==='failed').length;
    totals.totalMs=Date.now()-started;
    totals.layoutMs=summary.targets.reduce((ms,t)=>ms+(t.layoutMs??0),0);
    totals.reusedLayouts=summary.targets.filter((t)=>t.layout?.reused).length;
    totals.reusedMasters=rows.filter((r)=>r.reusedMaster).length;
    for (const key of ['verifyMs','bundleMs','renderMs','stitchMs','copyMs']) {
      totals[key]=sum(key);
    }
  }
  summary.totals=totals;
}

async function platforms(ctx) {
  const { projectDir, flags } = ctx;
  const started=Date.now();
  const source=flags['retry-from'] && readPlatformBatch(projectDir,flags['retry-from']);
  const retry=source?.doc;
  if (retry) {
    if (retry.status!=='failed' || !retry.smart || flags.platforms || flags['stills-only'] ||
        !retry.settings || typeof retry.precise!=='boolean') throw new Error('请提供失败的智能出片批次，不可同时指定画幅或静帧');
    if (flags.precise!==undefined && flags.precise!==retry.precise) throw new Error('重试时不能改变增量模式');
    flags.precise=retry.precise;
    for (const k of ['layout-strict','frames','max-cps','show-credit']) {
      const value=retry.settings[k];
      if (value===undefined) continue;
      if (['frames','max-cps'].includes(k)?typeof value!=='string'||!value.trim()||value.startsWith('-'):typeof value!=='boolean') {
        throw new Error('原批次抽检设置无效');
      }
      if (flags[k]===undefined) flags[k]=value;
    }
    if (flags['show-credit']!==undefined) ctx.base['show-credit']=flags['show-credit'];
  }
  const targets = platformList(retry?retry.targets.map((t)=>t.name).join(','):flags.platforms);
  const stillsOnly = !!flags['stills-only'];
  if (stillsOnly && flags.review) throw new Error('静帧模式不能生成视频审片包');
  if (!flags.smart && (flags.precise || flags.workers!==undefined || flags['base-port']!==undefined)) throw new Error('--precise、--workers 和 --base-port 需配合 --smart');
  if (flags.smart && stillsOnly) throw new Error('静帧模式不使用 --smart');
  if (flags.workers!==undefined && !/^(?:auto|[1-6])$/i.test(flags.workers)) throw new Error('--workers 需要 auto 或 1 到 6 的整数');
  if (stillsOnly && (flags.narration || flags['allow-silent'])) throw new Error('静帧模式不使用音频选项');
  const jobs = targets.map((t) => {
    assertWired(ctx,t.comp,'platforms');
    const job = buildJob(ctx,t.comp,{...finalSettings(),cinemaFrame:t.name});
    const m = job.manifest;
    if (m.width !== t.width || m.height !== t.height) throw new Error(t.name + ' 合成尺寸与目标规格不匹配');
    planShots(ctx,m);
    return job;
  });
  const first = jobs[0].manifest;
  // 不同画幅只允许改变焦点，镜头顺序、素材、时间、字幕和内容都应相同。
  const timing = (m) => sha([m.assetHash,m.entryHash,m.durationInFrames,m.fps,m.scenes.map(({visual,...scene})=>{
    if (visual===undefined) return scene;
    const { focusX,focusY,__cinemaPath,...asset }=typeof visual==='string'?{src:visual}:visual;
    return {...scene,visual:asset};
  }),m.cues,m.showCredit]);
  if (jobs.some((job) => timing(job.manifest) !== timing(first))) throw new Error('多平台版本未共用同一个时间线');
  const audio = optionalAudio(ctx,first.contentDurationSec);
  const environment=flags.smart ? sha([first.version,ctx.smart.bundleEnvironment(projectDir,ctx.sha256File),
    flags.gl,flags['browser-executable'],flags['chrome-mode']]) : null;
  if (retry && (retry.environment!==environment || retry.narration!==(audio?.digest??null) ||
      jobs.some((job,i)=>!sourceKeys.every((k)=>retry.targets[i].input[k]===job.manifest[k])))) {
    throw new Error('重试批次的工程、参数或旁白已变化，请核对原参数或重新运行 --smart');
  }
  const output = destination(projectDir,'platforms',flags['out-dir'],!flags['dry-run']);
  const summary = { schema:'cinema-platforms/1', status:'planned', stillsOnly, fps:first.fps, frames:first.durationInFrames,
    narration:audio?.digest??null,
    settings:Object.fromEntries(['layout-strict','frames','max-cps','show-credit'].filter((k)=>flags[k]!==undefined).map((k)=>[k,flags[k]])),
    ...(retry && {retryTargets:retry.targets.filter((t)=>t.status==='failed').map((t)=>t.name)}),
    ...(flags.smart && {smart:true,precise:!!flags.precise,environment}),
    targets:targets.map((target,i) => ({ ...target, input:sourceOf(jobs[i].manifest), status:'planned' })) };
  if (flags['dry-run']) {
    if (flags.smart) {
      for (const [i,target] of summary.targets.entries()) {
        if (!retrySource(ctx,jobs[i],target,source,retry?.targets[i])) {
          await platformSegments(ctx,jobs[i],target,path.join(output,target.name,'output.mp4'),audio);
        }
      }
      summarizePlatforms(summary,started);
    }
    console.log('PLATFORM_PLAN_JSON='+JSON.stringify(summary));
    return 0;
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'cinema-platform-'));
  try {
    for (const [i,target] of summary.targets.entries()) {
      const dir = path.join(output,target.name);
      const job = jobs[i];
      const targetStart=Date.now();
      fs.mkdirSync(dir);
      try {
        checkInputs(ctx,job,audio);
        console.log(`[构图] ${target.name} · ${target.ratio} · ${target.strategy}`);
        if (!flags.smart) target.layout = stillCheck(ctx,target,job,dir,temp);
        if (!stillsOnly) {
          const carry=retrySource(ctx,job,target,source,retry?.targets[i]);
          target.media = await master(ctx,job,dir,audio,target,temp,carry);
          target.layoutOptions=layoutOptions(ctx,target);
          target.file = target.name + '/output.mp4';
          target.gate4 = target.name + '/gate4.json';
        }
        checkInputs(ctx,job,audio);
        target.status = target.layout.status === 'clear' ? 'ready' : 'needs-review';
      } catch (err) {
        target.status = 'failed';
        console.error(`[FAIL] ${target.name} · ${err.message}`);
      } finally {
        if (flags.smart) target.totalMs=Date.now()-targetStart;
      }
    }
    for (const [i,target] of summary.targets.entries()) {
      if (target.status === 'failed') continue;
      try {
        checkInputs(ctx,jobs[i],audio);
        if (!stillsOnly && ctx.sha256File(path.join(output,target.file)) !== target.media.sha256) throw new Error('成片校验失败');
      } catch (err) {
        target.status = 'failed';
        console.error(`[FAIL] ${target.name} · ${err.message}`);
      }
    }
    summary.status = summary.targets.some((t) => t.status === 'failed') ? 'failed' :
      summary.targets.some((t) => t.status === 'needs-review') ? 'needs-review' : 'ready';
    summarizePlatforms(summary,started);
    const batchFile=path.join(output,'platforms.json');
    write(batchFile,summary);
    if (summary.smart) console.log('PLATFORM_RUN_JSON='+JSON.stringify(summary.totals));
    console.log(`PLATFORMS_RESULT=${summary.status} count=${targets.length} report=${path.relative(projectDir,output).split(path.sep).join('/')}/platforms.json`);
    if (flags.review && summary.status!=='failed') {
      const {publishBatchReview}=await import('./batch-review.mjs');
      publishBatchReview({...ctx,flags:{...flags,batch:batchFile,'out-dir':path.join(output,'review')}},
        {existing:ctx.loadProjectChoices(projectDir)?.feedbackLog??[]});
    }
    return summary.status === 'failed' ? 1 : 0;
  } finally { fs.rmSync(temp,{ recursive:true, force:true }); }
}

export async function runProduction(ctx) {
  const { cmd, flags } = ctx;
  if (flags.help) {
    console.log('animatic [--mode board|live|proof] [--profile vertical] [--comp MainComposition] [--fps 12] [--scale 0.5] [--captions draft.srt] [--narration audio.wav] [--out-dir out/test] [--dry-run]');
    console.log('proof 使用正式质量和原帧率，默认半尺寸，附切点前后对照帧。临时字幕仅支持 board。');
    console.log('animatic --approve out/test/animatic.json [--narration audio.wav] [--allow-silent]');
    console.log('platforms [--platforms landscape,vertical,feed,square,cinema | --retry-from out/failed/platforms.json] [--frames f30,f90] [--layout-strict] [--stills-only | --smart [--precise] [--workers 1] [--base-port 3800]] [--review] [--allow-silent] [--dry-run]');
    return 0;
  }
  ctx.base = {};
  ctx.decodedImages = new Set();
  for (const k of ['entry','gl','browser-executable','chrome-mode','show-credit','concurrency','timeout','process-timeout','ffmpeg-bin','ffprobe-bin']) {
    if (flags[k] !== undefined) ctx.base[k] = flags[k];
  }
  return cmd === 'animatic' ? animatic(ctx) : platforms(ctx);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = spawnSync(process.execPath,[path.join(here,'qa-gate-runner.mjs'),...process.argv.slice(2)],
    { windowsHide:true, stdio:'inherit' });
  process.exitCode = command.status ?? 1;
}
