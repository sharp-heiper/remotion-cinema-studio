// 图片留在本机。导出的调整只携带匿名镜头键、版本指纹和归一化坐标。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cleanText } from './review-studio.mjs';
import { destination, platformList } from './production.mjs';
import { focusBoard, validPath } from './focus-board.mjs';

const hash = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const valid = (x) => Number.isFinite(x) && x >= 0 && x <= 1;
const round = (x) => Math.round(x * 10000) / 10000;
const point = (x, y) => ({x:round(x),y:round(y)});
const schema = 'cinema-focus/3';
const profileNames = platformList().map((p)=>p.name);
const size = 96;
const stat = (p) => fs.lstatSync(p,{throwIfNoEntry:false});

// 归一化坐标下按全局色差、局部亮度变化及透明轮廓投票。分散或相近的峰值交给人工。
export function estimateFocus(pixels) {
  const count = size * size;
  if (!(pixels instanceof Uint8Array) || pixels.length !== count*4) throw new Error('取景分析需要 96×96 RGBA 像素');
  const rgba = new Float64Array(count*4);
  const mean = [0,0,0,0];
  for (let p=0;p<count;p++) {
    const alpha = pixels[p*4+3]/255;
    for (let k=0;k<4;k++) {
      const value = k===3 ? alpha : pixels[p*4+k]*alpha/255;
      rgba[p*4+k] = value;
      mean[k] += value/count;
    }
  }
  const delta = (a,b) => {
    let d=0;
    for (let k=0;k<4;k++) d += (rgba[4*a+k] - (b<0 ? mean[k] : rgba[4*b+k]))**2;
    return Math.sqrt(d);
  };
  const energy = new Float64Array(count);
  let sum=0;
  for (let y=0;y<size;y++) for (let x=0;x<size;x++) {
    const p=y*size+x;
    const diff = (r) => delta(y*size+Math.max(0,x-r),y*size+Math.min(size-1,x+r)) +
      delta(Math.max(0,y-r)*size+x,Math.min(size-1,y+r)*size+x);
    const score = delta(p,-1)+.65*diff(1)+.35*diff(5);
    // 细碎噪声和压缩色差不应在纯底上生成随机焦点。
    energy[p]=Math.max(0,score-.055)**1.5;
    sum+=energy[p];
  }
  const abstain = (reason) => ({x:.5,y:.5,confidence:0,reason,usable:false});
  if (sum/count<.002) return abstain('flat');
  const integral = new Float64Array((size+1)**2);
  const stride=size+1;
  for (let y=0;y<size;y++) for (let x=0;x<size;x++) {
    const i=(y+1)*stride+x+1;
    integral[i]=energy[y*size+x]+integral[i-1]+integral[i-stride]-integral[i-stride-1];
  }
  function area(x,y,r) {
    const x0=Math.max(0,x-r), x1=Math.min(size,x+r+1);
    const y0=Math.max(0,y-r)*stride, y1=Math.min(size,y+r+1)*stride;
    return integral[y1+x1]+integral[y0+x0]-integral[y0+x1]-integral[y1+x0];
  }
  const scores = new Float64Array(count);
  let best=0;
  for (let i=0;i<count;i++) {
    const x=i%size,y=Math.floor(i/size);
    scores[i]=area(x,y,12)+.55*area(x,y,22);
    if (scores[i]>scores[best]) best=i;
  }
  const x0=best%size, y0=Math.floor(best/size);
  let rival=0,sx=0,sy=0,weight=0;
  for (let i=0;i<count;i++) {
    const x=i%size,y=Math.floor(i/size);
    const d=Math.hypot(x-x0,y-y0);
    if (d>32) rival=Math.max(rival,scores[i]);
    if (d>30) continue;
    const w=energy[i]*Math.min(1,(30-d)/9);
    sx+=(x+.5)*w;
    sy+=(y+.5)*w;
    weight+=w;
  }
  if (!weight || !scores[best]) return abstain('flat');
  const margin=1-rival/scores[best];
  const concentration=area(x0,y0,22)/sum;
  if (margin<.14) return abstain('competing');
  if (concentration<.34) return abstain('diffuse');
  return {...point(sx/weight/size,sy/weight/size),confidence:round(Math.min(1,.45*margin+.55*concentration)),reason:'contrast',usable:true};
}

function decode(file,ffmpeg,thumbnail) {
  if (!ffmpeg) throw new Error('图片取景需要本机 FFmpeg');
  const fd=fs.openSync(file,'r');
  const args=['-nostdin','-v','error','-xerror','-protocol_whitelist','pipe','-i','pipe:0','-map','0:v:0','-an','-frames:v','1','-map_metadata','-1'];
  if (thumbnail) args.push('-vf','scale=1024:768:force_original_aspect_ratio=decrease:flags=lanczos','-f','image2pipe','-c:v','png');
  else args.push('-vf','scale=96:96:flags=area','-pix_fmt','rgba','-f','rawvideo');
  try {
    const result=spawnSync(ffmpeg,[...args,'pipe:1'],{stdio:[fd,'pipe','pipe'],windowsHide:true,timeout:45_000,maxBuffer:6*1024*1024});
    if (result.status!==0 || result.error || !result.stdout?.length) throw new Error('无法解码镜头图片，请检查文件或转换为 PNG、JPEG 或 WebP');
    return result.stdout;
  } finally { fs.closeSync(fd); }
}

function origin(ctx) {
  const {manifest:m,inputHashes} = ctx.inspect();
  // 搬家时 .gitkeep 会被排除，安装时可能生成锁文件。它们都不改变画面或选片。
  const files = inputHashes.filter(([file]) => file!=='src/data/projectChoices.ts' &&
    !file.endsWith('/.gitkeep') && !['pnpm-lock.yaml','package-lock.json','yarn.lock'].includes(file))
    .sort(([left],[right])=>left<right?-1:left===right?0:1);
  const source=hash([schema,m.version,m.entry,m.compId,m.width,m.height,m.fps,m.scenes,m.cues,files]);
  return {m,source,revision:hash([m.propsHash,m.choiceRevision])};
}
function baseline(visual) {
  const v=typeof visual==='string'?{src:visual}:visual;
  return {imageKey:v.src,baseX:v.focusX??null,baseY:v.focusY??null};
}
function inputFile(root,src) {
  let file=fs.realpathSync(root);
  for (const part of ['public',...src.split('/')]) {
    file=path.join(file,part);
    const info=stat(file);
    if (!info || info.isSymbolicLink()) throw new Error('取景图片不能经过链接或缺失');
  }
  if (!stat(file).isFile()) throw new Error('取景只接受普通图片文件');
  return file;
}
function build(ctx,initial,includePixels) {
  const {m,source,revision}=initial;
  const images=new Map(),shots=[],privateShots=new Map();
  const toFrame = (sec) => Math.min(m.durationInFrames,ctx.firstFrameAtOrAfter(sec,m.fps));
  let pixels=0;
  for (const [i,sc] of m.scenes.entries()) {
    const key=hash([source,i,sc.id]);
    const shot={key,number:i+1,title:cleanText(sc.title,180)||'镜头 '+(i+1),eyebrow:cleanText(sc.eyebrow,80),
      subtitle:cleanText(sc.subtitle,180),start:sc.startSec,end:sc.endSec,
      motion:['push','pull','pan-left','pan-right'].includes(sc.motion)?sc.motion:null};
    shot.startFrame=toFrame(sc.startSec);
    shot.endExclusive=toFrame(sc.endSec);
    shots.push(shot);
    if (!sc.visual || ctx.flags.clear) continue;
    const base=baseline(sc.visual);
    const file=inputFile(ctx.projectDir,base.imageKey);
    const digest=ctx.sha256File(file);
    const svg=/\.svg$/i.test(file);
    const asset=hash([digest,svg]);
    if (!images.has(asset)) {
      const auto=svg ? {x:.5,y:.5,confidence:0,reason:'vector',usable:false} : estimateFocus(decode(file,ctx.ffmpeg,false));
      let image=null;
      if (includePixels && !svg) {
        const preview=decode(file,ctx.ffmpeg,true);
        pixels+=preview.length;
        if (pixels>64*1024*1024) throw new Error('取景缩略图超过 64 MiB，请按镜头拆分工程');
        image='data:image/png;base64,'+preview.toString('base64');
      }
      images.set(asset,{auto,image});
    }
    const original={...point(base.baseX??.5,base.baseY??.5),locked:base.baseX!==null || base.baseY!==null,origin:'original'};
    const row=m.effectiveProps.sceneOverrides?.[sc.id]??{};
    const byProfile=row.frameFocusByProfile??{};
    if (Array.isArray(byProfile) || typeof byProfile!=='object' || Object.keys(byProfile).some((name)=>!profileNames.includes(name))) {
      throw new Error('取景记录存在无效画幅');
    }
    const readPoint=(v,fallback)=>{
      const stale=v!==undefined && (!v || v.imageKey!==base.imageKey || v.digest!==digest || v.baseX!==base.baseX ||
        v.baseY!==base.baseY || !valid(v.x) || !valid(v.y) || typeof v.locked!=='boolean' || !['manual','auto'].includes(v.origin) ||
        (v.keyframes!==undefined && (v.origin!=='manual' || !validPath(v.keyframes,v.x,v.y))));
      const current=v && !stale ? {x:v.x,y:v.y,locked:v.locked,origin:v.origin,...(v.keyframes&&{keyframes:v.keyframes})} : fallback;
      return {current,stale};
    };
    const shared=readPoint(row.frameFocus,original);
    const scoped=Object.fromEntries(Object.entries(byProfile).map(([name,p])=>[name,readPoint(p,shared.current)]));
    const {auto}=images.get(asset);
    Object.assign(shot,{asset,auto,original,...shared,scoped});
    privateShots.set(key,{id:sc.id,shot,base,digest,row});
  }
  const cues=m.cues.map((cue)=>({startFrame:toFrame(cue.startSec),endExclusive:toFrame(cue.endSec),
    text:cleanText(cue.text),secondaryText:cleanText(cue.secondaryText)}));
  const data={schema,source,revision,shots,fps:m.fps,frames:shots.at(-1)?.endExclusive??0,cues,
    profiles:platformList(),media:Object.fromEntries([...images].map(([id,v])=>[id,v.image]))};
  return {privateShots,data};
}

const exact = (v,keys) => v && typeof v==='object' && !Array.isArray(v) &&
  Object.keys(v).length===keys.length && keys.every((k)=>Object.hasOwn(v,k));
function importFile(flags,projectDir) {
  const file=path.resolve(projectDir,flags.import);
  const entry=stat(file);
  if (!entry?.isFile() || entry.size>4*1024*1024) throw new Error('调整文件需要是 4 MiB 以内的 JSON 普通文件');
  return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
}

export function runFocus(ctx) {
  const {flags,projectDir,saved}=ctx;
  if (flags.help) {
    console.log('focus [--out-dir out/focus | --apply | --import edits.json | --clear act-1] [--profile vertical] [--dry-run]');
    console.log('--profile 仅用于 --apply 或 --clear，单一画幅可独立设置或恢复跟随共用焦点。');
    return 0;
  }
  if ([flags.import,flags.apply,flags.clear,flags['out-dir']].filter(Boolean).length>1) throw new Error('取景页、自动应用、导入调整、清除单镜不可混用');
  const editing=!!(flags.apply || flags.import || flags.clear);
  const profiles=flags.profile ? platformList(flags.profile) : [];
  if (flags.profile && (profiles.length!==1 || !(flags.apply || flags.clear))) throw new Error('--profile 仅用于自动应用或清除单一画幅');
  const profile=profiles[0]?.name;
  const initial=origin(ctx);
  const {privateShots,data}=build(ctx,initial,!editing && !flags['dry-run']);
  const {m,source,revision}=initial;
  const state=saved??{version:m.version,revision:0,current:{},history:[],feedbackLog:[]};
  const summary={schema,profile:profile??'shared',fps:data.fps,frames:data.frames,images:privateShots.size,
    uniqueImages:Object.keys(data.media).length,scenes:data.shots.map((shot)=>({
    number:shot.number,hasImage:!!shot.asset,startFrame:shot.startFrame,endExclusive:shot.endExclusive,
    ...(shot.asset&&{auto:shot.auto,current:shot.current,stale:shot.stale,scoped:shot.scoped}),
  }))};
  const changes=[];
  if (editing) {
    for (const dir of ['src','src/data','src/engine']) {
      if (!stat(path.join(projectDir,dir))?.isDirectory()) throw new Error('取景记录目录不可经过链接');
    }
    const dataFile=path.join(projectDir,'src/data/projectChoices.ts');
    const sync=path.join(projectDir,'src/engine/TimelineSync.ts');
    const module=stat(dataFile)?.isFile() ? fs.readFileSync(dataFile) : null;
    if (!module || !ctx.isManagedProjectChoicesTs(module) ||
        !stat(sync)?.isFile() || !fs.readFileSync(sync,'utf8').includes('frameFocus')) {
      throw new Error('工程还未接入取景记录，请先升级引擎并核对 Studio 选片模块');
    }
    const payload=module.toString('utf8').match(/SAVED_CHOICE_PROPS[^=]*=\s*([\s\S]*?)(?: as Partial<MainCompositionProps>)?;\s*$/);
    if (!payload || hash(JSON.parse(payload[1]))!==hash(state.current)) {
      throw new Error('Studio 选片与工程记录不一致，已停止写入，请先核对两份选片记录');
    }
    if (flags.clear) {
      const id=flags.clear.trim();
      if (Object.hasOwn(Object.prototype,id) || id==='__global' || id==='credit' ||
          (!m.scenes.some((sc)=>sc.id===id) && !Object.hasOwn(state.current.sceneOverrides??{},id))) throw new Error('清除焦点时请指定有效的镜头 ID');
      const row=state.current.sceneOverrides?.[id];
      if ((profile ? row?.frameFocusByProfile?.[profile] : row?.frameFocus)!==undefined) changes.push({id,profile});
    }
    const doc=flags.import ? importFile(flags,projectDir) : {
      schema,source,revision,
      edits:[...privateShots.values()].filter(({shot})=>{
        const selected=shot.scoped[profile]??shot;
        return shot.auto.usable && !selected.stale && !selected.current.locked && !selected.current.keyframes;
      }).map(({shot})=>({key:shot.key,...(profile&&{profile}),...point(shot.auto.x,shot.auto.y),locked:false,origin:'auto',unlock:false})),
    };
    if (!exact(doc,['schema','source','revision','edits']) || doc.schema!==schema || doc.source!==source ||
        typeof doc.revision!=='string' || !/^[a-f0-9]{64}$/.test(doc.revision) ||
        !Array.isArray(doc.edits) || doc.edits.length>privateShots.size*(profileNames.length+1)) throw new Error('取景调整来自另一工程或素材已变化，请重新生成取景页');
    const seen=new Set();
    for (const edit of doc.edits) {
      const name=edit?.profile;
      if (name!==undefined && !profileNames.includes(name)) throw new Error('取景调整的画幅无效');
      const inherit=edit?.origin==='inherit';
      const fields=['key','origin','unlock',...(name?['profile']:[]),...(inherit?[]:['x','y','locked'])];
      if (edit?.keyframes!==undefined) {
        if (edit.origin!=='manual' || !validPath(edit.keyframes,edit.x,edit.y) ||
            edit.keyframes.some((k)=>k.x!==round(k.x)||k.y!==round(k.y))) {
          throw new Error('焦点关键帧无效，请检查起止点、坐标和时间顺序');
        }
        fields.push('keyframes');
      }
      const pair=edit?.key+':'+(name??'shared');
      if (!exact(edit,fields) || !privateShots.has(edit.key) || seen.has(pair) || typeof edit.unlock!=='boolean' ||
          (inherit ? !name : (!valid(edit.x) || !valid(edit.y) || typeof edit.locked!=='boolean' ||
          !['manual','auto','original'].includes(edit.origin) || (name && edit.origin==='original')))) {
        throw new Error('取景调整存在重复镜头或非法坐标');
      }
      seen.add(pair);
      const {id,shot,base,digest,row}=privateShots.get(edit.key);
      const prior=name ? row.frameFocusByProfile?.[name] : row.frameFocus;
      if (edit.keyframes) {
        const span=shot.endExclusive-shot.startFrame-1;
        const positions=new Set(edit.keyframes.map((k)=>Math.round(k.t*span)));
        if (positions.size!==edit.keyframes.length) throw new Error('镜头内的关键帧位置重复，请按实际帧数重新设置');
      }
      if (edit.origin==='auto' && (!shot.auto.usable || edit.x!==shot.auto.x || edit.y!==shot.auto.y)) throw new Error('自动焦点与图片分析结果不匹配');
      if (edit.origin==='original' && (edit.x!==shot.original.x || edit.y!==shot.original.y || edit.locked!==shot.original.locked)) throw new Error('原始焦点与时间线不匹配');
      const value=inherit || edit.origin==='original' ? undefined :
        {...base,digest,...point(edit.x,edit.y),locked:edit.locked,origin:edit.origin,...(edit.keyframes&&{keyframes:edit.keyframes})};
      if (JSON.stringify(value)===JSON.stringify(prior)) continue;
      if ((shot.scoped[name]??shot).current.locked && !edit.unlock) throw new Error('镜头焦点已锁定，请先在取景页解锁');
      changes.push({id,value,profile:name});
    }
    if (changes.length && doc.revision!==revision) throw new Error('选片或焦点已更新，请重新生成取景页');
    if (changes.some((item)=>item.profile) && !fs.readFileSync(sync,'utf8').includes('frameFocusByProfile')) {
      throw new Error('请先升级引擎以支持分画幅取景');
    }
    if (changes.some((item)=>item.value?.keyframes) && !fs.readFileSync(sync,'utf8').includes('__cinemaPath')) {
      throw new Error('请先升级时间线引擎以支持焦点关键帧');
    }
  }
  const fresh=origin(ctx);
  if (fresh.source!==source || fresh.revision!==revision) throw new Error('工程在分析期间发生变化，请重新运行');
  if (editing && changes.length && !flags['dry-run']) {
    const current=JSON.parse(JSON.stringify(state.current));
    const overrides=current.sceneOverrides??={};
    for (const {id,value,profile:name} of changes) {
      const row=overrides[id]??={};
      if (name) {
        const table=row.frameFocusByProfile??={};
        if (value) table[name]=value;
        else delete table[name];
        if (!Object.keys(table).length) delete row.frameFocusByProfile;
      } else if (value) row.frameFocus=value;
      else delete row.frameFocus;
      if (!Object.keys(row).length) delete overrides[id];
    }
    if (!Object.keys(overrides).length) delete current.sceneOverrides;
    state.history=[...(state.history??[]),{revision:state.revision??0,savedAtIso:new Date().toISOString(),note:'focus',current:state.current}];
    state.current=current;
    state.revision=(state.revision??0)+1;
    state.version=m.version;
    state.updatedAtIso=new Date().toISOString();
    delete state.rollbackCursor;
    delete state.sceneRollbackCursors;
    ctx.saveProjectChoices(projectDir,state,{syncStudio:true});
  }
  if (!editing && !flags['dry-run']) {
    const folder=destination(projectDir,'focus',flags['out-dir'],true);
    const file=path.join(folder,'index.html');
    fs.writeFileSync(file,focusBoard(data),{flag:'wx',mode:0o600});
    console.log('FOCUS_BOARD='+path.relative(projectDir,file).split(path.sep).join('/'));
  }
  console.log('FOCUS_PLAN_JSON='+JSON.stringify({...summary,changed:changes.length,revision:state.revision??0}));
  console.log('FOCUS_OK=1 images='+privateShots.size+' changed='+changes.length+' dryRun='+!!flags['dry-run']);
  return 0;
}
