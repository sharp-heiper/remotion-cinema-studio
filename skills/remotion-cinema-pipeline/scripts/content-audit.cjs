'use strict';
// 单帧闪烁留给原有 Gate 4。这里检测持续异常，结果始终与创作者声明的留白分开。
const {spawnSync}=require('node:child_process');

function scan({ffmpeg,file,duration,videoMap,audioMap,manifest,allowSilent=false}){
  if(!ffmpeg||!Number.isFinite(duration)||duration<=0)throw new Error('无法确认内容检查所需的解码工具或时长');
  const opts=['-nostdin','-nostats','-hide_banner','-v','info','-xerror','-i',file,
    '-map',videoMap,'-vf','scale=192:108,blackdetect=d=0.36:pix_th=0.06:pic_th=0.985,freezedetect=n=-54dB:d=1.8'];
  if(audioMap)opts.push('-map',audioMap,'-af','silencedetect=noise=-65dB:d=0.32');
  else opts.push('-an');
  const proc=spawnSync(ffmpeg,[...opts,'-f','null','-'],{windowsHide:true,encoding:'utf8',timeout:900000,maxBuffer:16*1024*1024});
  if(proc.error||proc.status!==0||!/\bframe=\s*[1-9]/.test(proc.stderr||''))throw new Error('持续黑场、定帧与静音检测未完成，请检查 FFmpeg 的滤镜支持');
  const events=[],pending={},observed=[];
  const shots=manifest?.scenes??[];
  function emit(kind,a,b){
    const from=Math.max(0,a),to=Math.min(duration,b);
    if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from)return;
    const rows=shots.filter(t=>t.startSec<to && t.endSec>from);
    const intentional=rows.length&&rows.every(sc=>kind==='dark'?sc.allowDark===true:
      kind==='still'?sc.allowStill===true:false);
    const event={kind,from,to,shots:rows.map(t=>t.id)};
    if(kind==='silence'){
      observed.push(event);
      if(allowSilent)return;
      const expected=manifest?.cues??[];
      const relevant=expected.filter(c=>Math.min(c.endSec,to)-Math.max(c.startSec,from)>=Math.min(.55,(c.endSec-c.startSec)*.75));
      if(expected.length&&!relevant.length)return;
      if(!expected.length&&to-from<1.8)return;
      event.cues=relevant.map(c=>c.startSec);
    }
    events.push({...event,intentional:Boolean(intentional)});
  }
  for(const line of proc.stderr.split(/\r?\n/)){
    const black=/black_start:([\d.e+-]+)\s+black_end:([\d.e+-]+)/.exec(line);
    if(black&&Number(black[2])-Number(black[1])>=.35)emit('dark',+black[1],+black[2]);
    const pair=/(freeze|silence)_(start|end):\s*([\d.e+-]+)/.exec(line);
    if(!pair)continue;
    const type=pair[1]==='freeze'?'still':'silence';
    if(pair[2]==='start')pending[type]=Number(pair[3]);
    else if(pending[type]!==undefined){emit(type,pending[type],Number(pair[3]));delete pending[type]}
  }
  for(const [key,value] of Object.entries(pending))emit(key,value,duration);
  if(!audioMap&&!allowSilent)emit('silence',0,duration);
  const issues=events.filter(e=>!e.intentional);
  return {schema:'cinema-content/1',status:issues.length?'attention':'clear',issues,
    allowances:events.filter(e=>e.intentional),silenceWindows:observed,
    note:'静音按音轨能量判断。环境声可能遮掩缺失旁白，不能替代逐句核听。'};
}
module.exports={scan};
