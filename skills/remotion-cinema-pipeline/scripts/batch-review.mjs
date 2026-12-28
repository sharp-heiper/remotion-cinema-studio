// 离线批次只分发匿名媒体与可见文案。导入时重新核对工程、成片、质检及镜头区间。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readPlatformBatch, confirmedFolder } from './production.mjs';
import { master, readChecks, validateClip, publishDir, timeScenes, fromEntry, readJson, redactInternalText,
  validateNotes, applyNotes, cleanText } from './review-studio.mjs';

const schema='cinema-batch-review/1';
const hash=(value)=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const names={landscape:'横屏',vertical:'竖屏',feed:'信息流',square:'方屏',cinema:'宽银幕'};

function inspect(ctx) {
  const {flags,projectDir}=ctx;
  const {doc,folder}=readPlatformBatch(projectDir,flags.batch);
  if (doc.status==='failed') throw new Error('请先补齐失败画幅，再生成或导入批次审片');
  const supplied=ctx.parsePropsInput(flags);
  const clips=doc.targets.map((target,i)=>{
    const profile=target.name;
    const dir=confirmedFolder(projectDir,path.join(folder,profile));
    const qa=confirmedFolder(projectDir,path.join(dir,'qa'));
    const opts={...flags,props:JSON.stringify({...supplied,previewQuality:'final',cinemaBoard:false,cinemaFrame:profile}),
      'show-credit':flags['show-credit']??doc.settings?.['show-credit'],video:path.join(dir,'output.mp4'),
      report:path.join(dir,'gate4.json'),layout:path.join(qa,'layout_report.json')};
    const manifest=ctx.manifest(target.comp,opts);
    if (!manifest) throw new Error('审片缺少时间线');
    const local={...ctx,manifest,flags:opts};
    const clip=master(local);
    if (!clip.tracked || clip.hash!==target.media.sha256 ||
        Object.keys(clip.source).some((k)=>k!=='entryId' && k!=='videoSha256' && clip.source[k]!==target.input[k])) {
      throw new Error('批次与母版记录不一致，请重新出片');
    }
    const proof=target.proof;
    if (!proof || proof.runId!==clip.renderRunId || proof.gate!==hash(readJson(opts.report)) ||
        proof.layout!==hash(readJson(opts.layout)) || proof.stills!==hash(readJson(path.join(qa,'qa_stills_report.json')))) {
      throw new Error('批次与实际质检凭据不一致，请重新检查成片');
    }
    const checks=readChecks(local,clip.source,new Map());
    if (!checks.gate?.pass || checks.gate.scanned!==doc.frames || checks.gate.white!==0 || checks.gate.black!==0 ||
        !checks.layout || checks.layout.count!==target.layout.frames ||
        checks.layout.issues.length!==target.layout.issues || checks.layout.status!==target.layout.status) {
      throw new Error('批次审片的质检结果不一致');
    }
    const scenes=timeScenes(manifest);
    return {...clip,local,scenes,profile,label:names[profile],id:hash(clip.source),url:'screen-'+i+'.mp4',
      issues:checks.layout.issues.map(({frame,label,advice})=>({frame,label,advice}))};
  });
  const {scenes,local:{manifest}}=clips[0];
  if (clips.some((c)=>hash(c.scenes)!==hash(scenes) || hash(c.local.manifest.cues)!==hash(manifest.cues))) {
    throw new Error('批次时间线不一致，无法逐帧对齐');
  }
  const views=clips.map(({profile,label,url,source,id,issues})=>({profile,label,url,id,issues,
    width:source.width,height:source.height}));
  const data={schema,batch:hash([schema,doc,views]),views,scenes,frames:doc.frames,fps:doc.fps,
    cues:manifest.cues.map((c)=>({start:c.startSec,end:c.endSec,text:cleanText(c.text),secondary:cleanText(c.secondaryText)}))};
  return {data,clips};
}

// 页面读取备份和命令行导入使用同一份检查。不同画幅之间不能挪用原始批注或修订号。
export function batchNotes(doc,data) {
  if (!doc || doc.schema!==data.schema || doc.batch!==data.batch || Object.keys(doc).some((k)=>!['schema','batch','notes'].includes(k)) ||
      !Array.isArray(doc.notes) || doc.notes.length>2000) throw new Error('批注不属于此批次或条数超限');
  const ids=new Set();
  return doc.notes.map((row)=>{
    const view=data.views.find((v)=>v.profile===row?.profile);
    if (!view || view.id!==row.sourceId || ids.has(row.id) || Object.keys(row).some((k)=>
        !['id','frame','note','x','y','revision','status','profile','sourceId','sceneId'].includes(k))) {
      throw new Error('批注画幅、成片标识或编号无效');
    }
    const source={durationInFrames:data.frames};
    const [note]=validateNotes({schema:'cinema-review/1',source,notes:[row]},source);
    const scene=data.scenes.find((s)=>note.frame>=s.start && note.frame<s.end);
    if (!scene || (row.sceneId!==undefined && row.sceneId!==scene.id)) throw new Error('批注镜头与帧号不一致');
    ids.add(note.id);
    return {...note,profile:view.profile,sourceId:view.id,sceneId:scene.id};
  });
}

export function importBatchReview(ctx,existing,format) {
  const {data,clips}=inspect(ctx);
  const notes=batchNotes(readJson(path.resolve(ctx.flags['import-review'])),data);
  let log=existing,changed=0;
  for (const c of clips) {
    const items=notes.filter((n)=>n.profile===c.profile).map(({profile,sourceId,sceneId,...item})=>item);
    const result=applyNotes(c.local.manifest,c.source,items,log,format,c.profile);
    log=result.log;
    changed+=result.changed;
  }
  // 只返回一份待提交的日志，任意画幅校验失败时都不落盘。
  return {log,changed};
}

export function publishBatchReview(ctx,{existing}) {
  const {data,clips}=inspect(ctx);
  const notes=[];
  for (const c of clips) {
    for (const row of existing) {
      if (!row.review?.source || !Object.keys(c.source).every((k)=>c.source[k]===row.review.source[k])) continue;
      if (typeof row.note!=='string' || cleanText(row.note,2000)!==row.note || redactInternalText(row.note)!==row.note) continue;
      notes.push({...fromEntry(row),profile:c.profile,sourceId:c.id});
    }
  }
  data.notes=batchNotes({schema,batch:data.batch,notes},data);
  const output=publishDir(ctx.projectDir,ctx.flags['out-dir']);
  const stage=fs.mkdtempSync(path.join(path.dirname(output),'.batch-review-'));
  try {
    for (const c of clips) {
      const dest=path.join(stage,c.url);
      fs.copyFileSync(c.file,dest,fs.constants.COPYFILE_EXCL);
      if (ctx.sha256File(dest)!==c.hash) throw new Error('生成审片包期间成片发生变化');
      validateClip(c.local,dest,c.label);
    }
    if (inspect(ctx).data.batch!==data.batch) throw new Error('审片生成期间批次发生变化');
    fs.writeFileSync(path.join(stage,'index.html'),batchHtml(data),{flag:'wx',mode:0o600});
    if (fs.lstatSync(output,{throwIfNoEntry:false})) throw new Error('审片输出目录已被占用');
    fs.renameSync(stage,output);
    console.log('BATCH_REVIEW='+path.relative(ctx.projectDir,path.join(output,'index.html')).split(path.sep).join('/'));
  } finally {
    fs.rmSync(stage,{recursive:true,force:true});
  }
}

function batchHtml(data) {
  const json=JSON.stringify(data).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src 'self' file:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>多画幅审片 · 纯码影业</title>
<style>
:root{color-scheme:dark;--bg:#0a1017;--card:#131c26;--line:#2b3846;--muted:#a3b1c0;--ink:#ecf1f6;--mint:#90e4c7;--gold:#f4bc76;--mono:Consolas,ui-monospace,monospace}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 70% -60%,#203849,transparent 65%),var(--bg);color:var(--ink);font:14px/1.55 "Microsoft YaHei","PingFang SC",system-ui,sans-serif}
button,select,textarea{font:inherit;color:inherit;border:1px solid var(--line);border-radius:8px;background:#1b2632;padding:7px 12px}
button,select{cursor:pointer;white-space:nowrap}button:hover:not(:disabled){border-color:var(--mint)}button:disabled{opacity:.4;cursor:default}
button:focus-visible,textarea:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--mint);outline-offset:2px}
strong{font-weight:600}h1,h2,p{margin:0}h1{font-size:17px;letter-spacing:.08em}h2{font-size:15px}small,.muted{color:var(--muted);font-size:12px}
button.primary{background:var(--mint);border-color:transparent;color:#09221e;font-weight:700}
.row,header,.bar{display:flex;align-items:center;gap:10px}.between,header{justify-content:space-between}.mint{color:var(--mint)}.gold{color:var(--gold)}
header{padding:14px 3%;border-bottom:1px solid var(--line)}header svg{color:var(--mint)}header .brand{padding-right:14px;border-right:1px solid var(--line);font-size:16px;letter-spacing:.12em}
main{display:grid;grid-template-columns:minmax(0,1fr) clamp(315px,27%,430px);gap:20px;width:min(94%,1670px);margin:22px auto}
.panel{min-width:0;background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden;align-self:start}
aside{padding:17px 19px}aside small{display:block;line-height:1.6}.mono{color:var(--muted);font:13px var(--mono)}
#tabs{display:flex;flex-wrap:wrap;padding:10px;gap:6px;border-bottom:1px solid var(--line)}
#tabs button{background:transparent;border-color:transparent;color:var(--muted);display:flex;align-items:center;gap:9px;padding:8px 11px}
#tabs button.active,#shots button.active{border-color:#508875;background:#193832;color:var(--mint)}
#tabs em{font:12px var(--mono);background:#0003;min-width:16px;border-radius:5px;padding:2px 5px}
#stage{position:relative;height:clamp(320px,54vh,740px);background:#030609;isolation:isolate;overflow:hidden}
#screen{position:absolute;inset:0;margin:auto;cursor:crosshair;overflow:hidden}
video{display:block;width:100%;height:100%;object-fit:contain}
#marks{position:absolute;inset:0;pointer-events:none}.pin{position:absolute;display:grid;place-items:center;background:var(--gold);font:700 12px var(--mono);border-radius:50%;height:24px;min-width:24px;padding:0 5px;box-shadow:0 0 0 4px #0c151e88;color:#241a0b;transform:translate(-50%,-50%);border:1px solid #fff8}.pin.current{background:var(--mint);color:#041512}
#load{position:absolute;inset:0;display:grid;place-items:center;background:#070c13;color:var(--muted);pointer-events:none}
[hidden]{display:none!important}.strip{padding:15px 17px}.line{margin:14px 0;height:1px;background:var(--line)}.bar{gap:7px;margin-top:8px;flex-wrap:wrap}
#scale{height:20px;position:relative;margin:1px 7px 8px}#seek{position:absolute;margin:0 -7px;width:calc(100% + 14px);height:20px;accent-color:var(--mint);cursor:pointer}
#ticks i{position:absolute;bottom:-4px;width:1px;height:5px;background:#96a7ba;pointer-events:none}#ticks i.note{width:5px;height:5px;background:var(--gold);border-radius:50%}
#time{color:var(--mint);white-space:nowrap;margin-left:4px}#frame{margin-right:auto}#caption{overflow-wrap:anywhere;margin-top:12px;min-height:24px;font-size:13px}
#shots{display:flex;gap:6px;overflow-x:auto;margin-top:11px;padding-bottom:3px}
#shots button{flex:none;font-size:12px;max-width:230px;overflow:hidden;text-overflow:ellipsis}
#note{resize:vertical;display:block;min-height:93px;width:100%;background:var(--bg);margin:9px 0 11px}
#point{margin-top:9px}select{font-size:12px;padding:5px 7px;max-width:130px}
#list{max-height:clamp(190px,34vh,500px);overflow:auto;margin:10px 0;display:grid;gap:9px;scrollbar-width:thin}
article{padding:11px 13px;border:1px solid var(--line);border-radius:9px;background:#0e1620}article p{margin:9px 0;font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}
article button,#issues button{color:var(--mint);border:none;padding:0;background:transparent;font-size:12px}article .scene{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#issues{display:grid;gap:6px}#issues button{white-space:normal;text-align:left;color:var(--gold)}
#message{font-size:12px;min-height:20px;margin-top:7px;overflow-wrap:anywhere}
#empty{border:1px dashed #3a4958;padding:21px 12px;color:var(--muted);font-size:13px;text-align:center;border-radius:9px}
@media(max-width:1070px){main{width:96%;gap:12px}#tabs button{padding:7px 8px;gap:5px}aside{padding:14px}#spec,#local{display:none}.bar button{padding:6px 9px}}
@media(max-width:820px){main{width:94%;grid-template-columns:1fr;margin-top:14px}#stage{height:min(59vw,420px)}#stage.tall{height:min(95vw,540px)}header .brand{display:none}#list{max-height:470px}}
@media(max-width:520px){header{padding:12px 3%}header .row{gap:6px}h1{font-size:14px}header button{padding:7px 9px;font-size:12px}.strip{padding:11px}.bar{gap:6px}.bar button{font-size:12px;padding:6px 8px}
#tabs{padding:6px;gap:3px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}#tabs button{font-size:12px;justify-content:center;padding:6px}.mono{font-size:12px}#time{margin-left:0}#sound{font-size:11px}.stats small{font-size:11px}}
</style></head><body>
<header><div class="row"><svg width="29" height="29" viewBox="0 0 30 30" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="24" height="20" rx="5"/><path d="M12 10l8 5-8 5Z" fill="currentColor"/></svg><strong class="brand">纯码影业</strong><h1>多画幅审片</h1></div>
<div class="row"><small id="local">本地保存</small><button id="import">导入批注</button><input id="file" hidden type="file" accept=".json"><button class="primary" id="export">导出批注</button></div></header>
<main><section class="panel"><nav id="tabs" aria-label="查看画幅"></nav>
<div id="stage"><div id="screen"><video id="movie" preload="auto" playsinline></video><div id="marks"></div></div><div id="load">正在核对视频…</div></div>
<div class="strip">
<div id="scale"><input type="range" min="0" step="1" id="seek" aria-label="逐帧查看"/><div id="ticks"></div></div>
<div class="bar"><button id="play" class="primary">播放</button><button id="prev" title="上一帧">−1</button><button id="next" title="下一帧">+1</button><span id="time" class="mono"></span><span id="frame" class="mono"></span><span class="mono" id="spec"></span><button id="sound">静音</button></div>
<div id="caption"></div>
<div class="line"></div>
<div class="row between"><h2>镜头定位</h2><small>切换画幅保留帧号</small></div><nav id="shots" aria-label="镜头"></nav>
</div></section>
<aside class="panel"><div class="row between"><h2 id="heading">新建批注</h2><span class="mint" id="location"></span></div>
<small id="point">点击画面标记位置，或填写整帧意见</small><textarea id="note" maxlength="2000" placeholder="写下对这个画幅、这个镜头的修改意见…" aria-label="批注内容"></textarea>
<div class="row between"><button id="reset">重置</button><button class="primary" id="add">添加批注</button></div>
<div id="message" role="status"></div><div class="line"></div>
<div class="row between"><h2 id="count">批注</h2><select id="filter" aria-label="显示范围"><option value="all">全部画幅</option><option value="here">当前画幅</option><option value="pending">待修改</option><option value="modified">已修改</option><option value="confirmed">已确认</option></select></div>
<div id="list"></div><div class="line"></div>
<div class="row between stats"><strong id="quality"></strong><small>本机交付检查</small></div><div id="issues"></div>
<small style="margin-top:12px">左右键逐帧，空格播放。交接时请导出 JSON，保留整个审片目录。</small>
</aside></main>
<script type="application/json" id="data">${json}</script>
<script>'use strict';
${validateNotes.toString()}
${batchNotes.toString()}
(${mountBatch.toString()})();
</script></body></html>`;
}

function mountBatch(){
  const $=(id)=>document.getElementById(id);
  const data=JSON.parse($('data').textContent);
  const {schema,batch,views,scenes,fps,frames}=data;
  const v=$('movie'),field=$('note');
  const titles={pending:'待修改',modified:'已修改',confirmed:'已确认'};
  const create=(tag,parent,text,cls)=>{
    const n=document.createElement(tag);
    if (text!==undefined) n.textContent=text;
    if (cls) n.className=cls;
    parent.append(n);
    return n;
  };
  const button=(parent,text,fn)=>{
    const n=create('button',parent,text);
    n.onclick=fn;
    return n;
  };
  const viewOf=(id)=>views.find((p)=>p.profile===id);
  const sceneAt=(f)=>scenes.find((s)=>s.start<=f && f<s.end);
  const pos=(f)=>100*f/Math.max(1,frames-1)+'%';
  const pad=(n)=>String(n).padStart(2,'0');
  const stamp=(f)=>{
    const ms=Math.round(1000*f/fps);
    return pad(Math.floor(ms/60000))+':'+pad(Math.floor(ms/1000)%60)+'.'+String(ms%1000).padStart(3,'0');
  };
  let notes=data.notes,view=views[0],frame=0,ready=false,animation,serial=0;
  let draft=null;
  const storageKey=schema+':'+batch;
  const documentFor=(items)=>({schema,batch,notes:items});
  function merge(doc){
    const rows=[...notes];
    for(const n of batchNotes(doc,data)){
      const index=rows.findIndex((r)=>r.id===n.id);
      if(index<0) rows.push(n);
      else{
        const old=rows[index];
        if (old.profile!==n.profile || old.frame!==n.frame || old.x!==n.x || old.y!==n.y ||
            (n.revision===old.revision && JSON.stringify(old)!==JSON.stringify(n))) throw new Error('批注位置或修订冲突');
        if(n.revision>old.revision) rows[index]=n;
      }
    }
    return batchNotes(documentFor(rows),data);
  }
  function tell(msg,warn=false){
    $('message').textContent=msg;
    $('message').className=warn?'gold':'mint';
  }
  try{
    const raw=localStorage.getItem(storageKey);
    if(raw) notes=merge(JSON.parse(raw));
  }catch(err){$('local').textContent='请手动导出';tell('本机批注不可读取，请导入备份。',true);}
  function commit(rows){
    let checked;
    try{checked=batchNotes(documentFor(rows),data);}
    catch(err){tell(err.message,true);return false;}
    notes=checked;
    tell('已更新 '+notes.length+' 条批注');
    try{ localStorage.setItem(storageKey,JSON.stringify(documentFor(notes)));$('local').textContent='已保存到本机'; }
    catch(err){$('local').textContent='请手动导出';tell('浏览器不允许本地保存，请及时导出。',true);}
    list();
    return true;
  }
  function resize(){
    const box=$('stage');
    const w=Math.min(box.clientWidth,box.clientHeight*view.width/view.height);
    Object.assign($('screen').style,{width:w+'px',height:w*view.height/view.width+'px'});
  }
  const shots=scenes.map((sc,i)=>button($('shots'),pad(i+1)+'  '+sc.label,()=>seek(sc.start)));
  const tabs=views.map((row)=>{
    const tab=button($('tabs'),row.label,()=>choose(row,frame));
    tab.dataset.profile=row.profile;
    const count=create('em',tab,'0');
    return {tab,count,row};
  });
  function pin(item,number,active){
    if(!item || item.x===null || item.profile!==view.profile || item.frame!==frame)return;
    const n=create('span',$('marks'),number,active?'pin current':'pin');
    n.style.left='clamp(13px,'+100*item.x+'%,calc(100% - 13px))';
    n.style.top='clamp(13px,'+100*item.y+'%,calc(100% - 13px))';
  }
  function draw(n){
    frame=Math.min(frames-1,Math.max(0,Math.floor(n)));
    $('seek').value=String(frame);
    $('frame').textContent='F'+frame;
    $('time').textContent=stamp(frame);
    const current=sceneAt(frame);
    shots.forEach((b,i)=>b.classList.toggle('active',scenes[i]===current));
    const c=data.cues.find((s)=>s.start<=frame/fps && frame/fps<s.end);
    $('caption').textContent=c?[c.text,c.secondary].filter(Boolean).join('  ·  '):'';
    $('marks').replaceChildren();
    notes.forEach((item,i)=>pin(item,i+1,false));
    pin(draft,'+',true);
    $('location').textContent=(draft?viewOf(draft.profile):view).label+' · F'+(draft?.frame??frame);
    $('point').textContent=draft?.x!=null?'横向 '+Math.round(100*draft.x)+'% · 纵向 '+Math.round(100*draft.y)+'%':
      draft?'整帧意见':'点击画面标记位置，或填写整帧意见';
  }
  function seek(n){
    v.pause();cancelAnimationFrame(animation);
    draw(n);
    if(ready) v.currentTime=(frame+.05)/fps;
  }
  function tick(){
    if(v.paused)return;
    const value=Math.floor(v.currentTime*fps+1e-6);
    if(value!==frame)draw(value);
    animation=requestAnimationFrame(tick);
  }
  v.onplay=()=>{$('play').textContent='暂停';cancelAnimationFrame(animation);tick();};
  v.onpause=()=>{$('play').textContent='播放';cancelAnimationFrame(animation);};
  v.onended=()=>draw(frames-1);
  v.onerror=()=>{ready=false;$('load').hidden=false;$('load').textContent='视频无法加载，请确认审片包已完整解压。';};
  function play(){
    if(!ready)return;
    if(!v.paused){seek(frame);return;}
    if(frame===frames-1)seek(0);
    v.play().catch((err)=>{if(err.name!=='AbortError')tell('浏览器无法播放此视频',true);});
  }
  function reset(){
    draft=null;field.value='';
    $('heading').textContent='新建批注';
    $('add').textContent='添加批注';
    draw(frame);
  }
  function choose(next,n){
    if(next!==view && (field.value.trim()||draft)) {tell('请先保存或重置当前批注，再切换画幅。',true);return false;}
    if(next===view && serial){seek(n);return true;}
    const request=++serial;
    ready=false;
    v.pause();
    view=next;
    $('stage').classList.toggle('tall',view.height>view.width);
    $('spec').textContent=view.width+' × '+view.height+' · '+fps+' fps';
    $('load').hidden=false;
    $('load').textContent='正在切换画幅…';
    $('quality').textContent=view.label+' · '+(view.issues.length?view.issues.length+' 项需复核':'检查通过');
    $('quality').className=view.issues.length?'gold':'mint';
    $('issues').replaceChildren();
    for(const u of view.issues)button($('issues'),'F'+u.frame+' '+u.label+' · '+u.advice,()=>seek(u.frame));
    for(const {tab,row} of tabs){tab.classList.toggle('active',row===view);tab.setAttribute('aria-pressed',String(row===view));}
    v.onloadedmetadata=()=>{
      if(request!==serial)return;
      if(v.videoWidth!==view.width || v.videoHeight!==view.height || !Number.isFinite(v.duration) ||
          Math.abs(v.duration*fps-frames)>.55){$('load').textContent='视频与批次规格不符';return;}
      ready=true;
      v.currentTime=(frame+.05)/fps;
    };
    v.onseeked=()=>{if(ready && request===serial)$('load').hidden=true;};
    v.onloadeddata=()=>{if(ready && !v.seeking && request===serial)$('load').hidden=true;};
    v.src=next.url;
    draw(n);
    resize();
    list();
    return true;
  }
  function list(){
    const list=$('list');
    list.replaceChildren();
    $('ticks').replaceChildren();
    for(const sc of scenes) create('i',$('ticks')).style.left=pos(sc.start);
    for(const {count,row} of tabs) count.textContent=String(notes.filter((n)=>n.profile===row.profile).length);
    const filter=$('filter').value;
    $('count').textContent='批注 · '+notes.length;
    notes.forEach((n,i)=>{
      if(n.profile===view.profile) create('i',$('ticks'),undefined,'note').style.left=pos(n.frame);
      if(filter!=='all' && (filter==='here'?n.profile!==view.profile:n.status!==filter))return;
      const card=create('article',list);
      const title=create('div',card,undefined,'row between');
      const target=viewOf(n.profile);
      button(title,'#'+(i+1)+' '+target.label+' · F'+n.frame,()=>choose(target,n.frame));
      const select=create('select',title);
      select.setAttribute('aria-label','批注 '+(i+1)+' 状态');
      for(const [key,label] of Object.entries(titles))select.add(new Option(label,key));
      select.value=n.status;
      select.onchange=()=>{
        const next=[...notes];
        next[i]={...n,revision:n.revision+1,status:select.value};
        if(!commit(next))select.value=n.status;
      };
      create('p',card,n.note);
      const foot=create('div',card,undefined,'row between');
      create('small',foot,sceneAt(n.frame).label+' · '+stamp(n.frame),'scene');
      button(foot,'编辑',()=>{
        if(draft || field.value.trim())return tell('请先保存或重置正在编辑的意见。',true);
        choose(target,n.frame);
        draft=n;field.value=n.note;
        $('heading').textContent='编辑 #'+(i+1);
        $('add').textContent='保存修改';
        draw(frame);field.focus();
      });
    });
    if(!list.children.length)create('div',list,notes.length?'当前筛选下没有批注':'还没有批注，点击画面开始标记').id='empty';
    draw(frame);
  }
  function bound(x=null,y=null){return {profile:view.profile,sourceId:view.id,frame,x,y};}
  $('screen').onclick=(event)=>{
    if(!ready || v.seeking)return;
    if(draft?.id)return tell('编辑时保留原位置，请新建另一条批注。',true);
    const box=$('screen').getBoundingClientRect();
    seek(frame);
    draft=bound((event.clientX-box.left)/box.width,(event.clientY-box.top)/box.height);
    draw(frame);field.focus({preventScroll:true});
  };
  field.oninput=()=>{
    if(!draft && field.value.trim()){seek(frame);draft=bound();draw(frame);}
    else if(draft && !draft.id && draft.x===null && !field.value.trim()){draft=null;draw(frame);}
  };
  $('add').onclick=()=>{
    const note=field.value.trim();
    if(!note || !ready)return tell(!note?'请填写批注意见':'视频尚未就绪',true);
    const rows=[...notes];
    if(draft?.id){
      const index=notes.findIndex((r)=>r.id===draft.id);
      rows[index]={...notes[index],revision:notes[index].revision+1,note};
    }else{
      const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),(b)=>b.toString(16).padStart(2,'0')).join('');
      rows.push({...(draft||bound()),id,revision:1,status:'pending',note});
    }
    $('filter').value='all';
    if(commit(rows))reset();
  };
  $('reset').onclick=()=>{reset();tell('');};
  $('filter').onchange=list;
  $('export').onclick=()=>{
    if(draft||field.value.trim())return tell('请先保存或重置正在编辑的批注。',true);
    const url=URL.createObjectURL(new Blob([JSON.stringify(documentFor(notes),null,2)],{type:'application/json'}));
    const link=create('a',document.body);
    link.href=url;link.download='batch-review-'+batch.slice(0,10)+'.json';link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),4000);
  };
  $('import').onclick=()=>$('file').click();
  $('file').onchange=async()=>{
    try{
      const file=$('file').files[0];
      if(!file)return;
      if(file.size>16*1024*1024 || draft || field.value.trim())throw new Error('请保存草稿并选择 16 MiB 以内的文件');
      commit(merge(JSON.parse((await file.text()).replace(/^\uFEFF/,''))));
    }catch(err){tell('导入失败 · '+err.message,true);}
    finally{$('file').value='';}
  };
  $('play').onclick=play;
  $('prev').onclick=()=>seek(frame-1);
  $('next').onclick=()=>seek(frame+1);
  $('sound').onclick=()=>{v.muted=!v.muted;$('sound').textContent=v.muted?'取消静音':'静音';};
  $('seek').max=String(frames-1);
  $('seek').oninput=()=>seek($('seek').valueAsNumber);
  window.addEventListener('resize',resize);
  document.addEventListener('keydown',(e)=>{
    if(e.altKey||e.ctrlKey||e.metaKey||['INPUT','SELECT','TEXTAREA'].includes(e.target.tagName))return;
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();seek(frame+(e.key==='ArrowLeft'?-1:1));}
    if(e.code==='Space' && e.target.tagName!=='BUTTON'){e.preventDefault();play();}
  });
  choose(view,0);
}
