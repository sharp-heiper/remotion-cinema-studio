import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const geometry = new URL('../resources/CinemaGeometry.cjs',import.meta.url);
const { createGeometry } = require(fs.existsSync(geometry) ? '../resources/CinemaGeometry.cjs' : '../src/engine/CinemaGeometry.cjs');
export const {validPath} = createGeometry();

// 只带本地代理图，不嵌入素材路径和工程原始配置。
export function focusBoard(data) {
  const json=JSON.stringify(data).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>取景台 · 纯码影业</title>
<style>
:root{color-scheme:dark;--page:#0c1015;--panel:#14181e;--soft:#202530;--line:#2c323e;--ink:#f1f4f6;--muted:#9ca9b9;--accent:#8be9c9;--gold:#f9c587;--mono:ui-monospace,Consolas,monospace}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:14px/1.5 "Microsoft YaHei","PingFang SC",system-ui,sans-serif}button,input{font:inherit}
button{cursor:pointer;white-space:nowrap;border:1px solid var(--line);border-radius:8px;background:var(--soft);color:var(--ink);padding:9px 15px}button:hover:not(:disabled){background:#303945}button:disabled{cursor:default;opacity:.42}button:focus-visible,input:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
button.primary,button.primary:hover:not(:disabled){background:var(--accent);color:#06231d;font-weight:700;border-color:transparent}button.primary:hover:not(:disabled){filter:brightness(1.1)}
button.quiet{background:transparent}.small{padding:5px 10px;font-size:12px}.row{display:flex;align-items:center;gap:10px}.between{justify-content:space-between}.muted{color:var(--muted)}.mono{font:12px var(--mono);letter-spacing:.04em;color:var(--muted)}.mint{color:var(--accent)}.gold{color:var(--gold)}[hidden]{display:none!important}
header{height:66px;display:flex;align-items:center;justify-content:space-between;padding:0 24px;border-bottom:1px solid var(--line);background:var(--panel)}.brand b{font-size:17px;letter-spacing:.1em}.brand em{width:1px;height:19px;background:#37414b;margin:0 3px}.brand svg{color:var(--accent)}.brand small{font-size:12px;color:var(--muted)}.sync{display:inline-flex;align-items:center;gap:7px;font-size:12px;color:var(--muted)}.sync:before{content:'';width:7px;height:7px;border-radius:50%;background:var(--accent)}
main{max-width:1860px;margin:auto}.desk{display:grid;grid-template-columns:clamp(218px,18.7vw,308px) minmax(0,1fr) clamp(254px,21vw,335px);border-bottom:1px solid var(--line)}
aside,.control{padding:22px 16px;min-width:0;background:var(--panel)}aside{border-right:1px solid var(--line)}.control{border-left:1px solid var(--line);padding-inline:21px}h1,h2,h3,p{margin:0}h1{font-size:19px;letter-spacing:.025em}h2{font-size:15px;letter-spacing:.04em}h3{font-size:13px}
#rail{max-height:clamp(375px,47vh,655px);overflow:auto;margin:17px -6px 12px;padding:2px 6px;display:grid;gap:8px;scrollbar-width:thin}
.shot{white-space:normal;display:grid;text-align:left;grid-template-columns:76px minmax(0,1fr);gap:11px;align-items:center;padding:8px;border:1px solid transparent;background:transparent;width:100%;border-radius:9px}
.shot[aria-current=true]{background:#1b302f;border-color:#539d8b}.shot img,.thumb{border-radius:5px;width:76px;aspect-ratio:4/3;object-fit:cover;background:#242c37;display:grid;place-items:center}.shot strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;margin:3px 0}.shot small{display:block;font-size:11px}.rail-foot{font-size:12px;padding:9px 6px}
.center{min-width:0;padding:20px clamp(16px,2vw,32px) 17px;display:flex;flex-direction:column}.title{min-width:0}.title h1{white-space:nowrap;text-overflow:ellipsis;overflow:hidden;margin-top:4px}.tools{flex-shrink:0}.tools button{padding:6px 11px}
#viewer{margin-top:18px;position:relative;flex:1;min-height:clamp(305px,37vh,570px);display:grid;place-items:center;background:#080a0d;border:1px solid var(--line);border-radius:11px;overflow:hidden}
#canvas{position:absolute;inset:0;margin:auto;touch-action:none;cursor:crosshair;outline-offset:-3px;user-select:none}#canvas[aria-disabled=true]{cursor:default}#source{width:100%;height:100%;display:block;pointer-events:none;user-select:none}
#grid{position:absolute;inset:0;pointer-events:none;background-image:linear-gradient(transparent calc(33.33% - .5px),#fff4 33.33%,transparent calc(33.33% + 1px),transparent calc(66.67% - .5px),#fff4 66.67%,transparent calc(66.67% + 1px)),linear-gradient(90deg,transparent calc(33.33% - .5px),#fff4 33.33%,transparent calc(33.33% + 1px),transparent calc(66.67% - .5px),#fff4 66.67%,transparent calc(66.67% + 1px))}
#target,#suggestion{position:absolute;pointer-events:none;transform:translate(-50%,-50%);width:38px;height:38px;border-radius:50%;border:2px solid var(--accent);box-shadow:0 0 0 1px #0006,0 0 0 6px #0c211966;display:grid;place-items:center}
#target:before{content:'';width:7px;height:7px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 1px #10251b}#target:after{content:'';position:absolute;inset:-6px;border-radius:50%;border:1px solid #b9ffec77}
#suggestion{width:18px;height:18px;background:#f4b46340;border:2px dashed var(--gold);box-shadow:0 0 0 2px #25170077}
#empty{padding:30px;text-align:center;max-width:460px;color:var(--muted)}#empty b{display:block;font-size:17px;color:var(--ink);margin-bottom:8px}
.guide{margin-top:15px;font-size:12px;display:flex;align-items:center;justify-content:space-between;gap:9px;color:var(--muted)}.guide span+span{flex-shrink:0}
.card{margin-top:19px;padding:14px;border:1px solid #344552;border-radius:10px;background:#182129}.card p{margin:9px 0 12px;color:#bcc8d0;font-size:12px;min-height:36px}.card button,.control>button{width:100%}
hr{border:none;border-top:1px solid var(--line);margin:20px 0}
.slider{display:grid;grid-template-columns:23px minmax(40px,1fr) 72px;gap:8px;align-items:center;margin:13px 0;font:13px var(--mono)}
.slider input[type=range]{width:100%;min-width:0;accent-color:var(--accent);margin:0}.slider input[type=number]{width:100%;background:#0f141a;color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:7px 4px 7px 7px}
.control small{font-size:12px;line-height:1.7;display:block;margin-top:12px}#lock[aria-pressed=true],#guides[aria-pressed=true]{border-color:#428a79;color:var(--accent);background:#162f2b}
footer{padding:18px 24px 22px}footer h2{font-size:16px}footer p{font-size:12px}#profiles{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:13px;margin-top:14px}
.format{display:block;width:100%;min-width:0;border:1px solid var(--line);padding:11px;background:var(--panel);text-align:left;border-radius:10px}.format:hover:not(:disabled){border-color:var(--accent)}.format .top{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:12px;margin-bottom:8px}.format .top span{color:var(--muted);font:12px var(--mono)}
.mat{height:clamp(130px,16vh,216px);overflow:hidden;background:#080a0e;border-radius:5px;position:relative}
.preview{position:absolute;left:50%;top:50%;overflow:hidden;isolation:isolate;color:white;background:radial-gradient(ellipse at 65% 35%,#194453,#071422);letter-spacing:normal;text-align:left;transform-origin:center center}
.preview>*{position:absolute}.preview .safe{outline:3px dashed #a2efdb66;pointer-events:none}.hero{overflow:hidden;background:#1b3440;box-shadow:0 4px 20px #0005}.hero img{display:block;object-fit:cover;width:100%;height:100%}
.preview .copy{display:flex;justify-content:center;flex-direction:column;overflow-wrap:anywhere;white-space:normal;line-height:1.24;text-wrap:balance}.copy b{font-weight:600;letter-spacing:.1em}.copy small{color:#f3cd87;letter-spacing:.18em;line-height:1.4}.copy span{color:#ccd3da;line-height:1.55;letter-spacing:.09em}
.preview .sub{display:flex;text-align:center;justify-content:center;flex-direction:column;white-space:normal;line-height:1.45;overflow-wrap:anywhere;text-shadow:0 2px 6px #000}.preview .sub span{color:#ccc}.no-image{position:absolute;inset:18% 28%;border:1px solid #79cbb87d;border-radius:50%;background:radial-gradient(circle at 65% 30%,#93e5c6,#1c7a77 40%,#102529 82%)}
.badge{font-size:11px;padding:4px 7px;border-radius:4px;background:#223335;color:var(--accent)}
dialog{width:min(90vw,950px);padding:20px;border-radius:14px;border:1px solid #3a4550;background:#12171e;color:var(--ink)}dialog::backdrop{background:#000c}dialog .mat{height:70vh;margin-top:15px}
#toast{position:fixed;z-index:60;bottom:24px;left:50%;transform:translateX(-50%);max-width:90%;background:#e6fff5;color:#10261f;border-radius:9px;padding:11px 20px;box-shadow:0 4px 22px #0008}
.bottom{margin-top:14px;color:var(--muted);font-size:12px}
@media(max-width:1030px){.desk{grid-template-columns:185px minmax(0,1fr) 235px}.shot{grid-template-columns:55px minmax(0,1fr);gap:7px}.shot img,.thumb{width:55px}aside,.control{padding:16px 11px}#profiles{gap:7px}.format{padding:8px}.brand small,.sync{display:none}.guide{flex-wrap:wrap}.mat{height:128px}footer{padding:16px}}
@media(max-width:800px){.desk{display:flex;flex-direction:column}header{padding:0 12px;height:56px}.brand em,.brand b:first-of-type,#historyText{display:none}header button{padding:7px 10px}aside{padding:12px;border-bottom:1px solid var(--line)}#rail{display:flex;overflow-x:auto;margin:8px 0 0;padding:2px}.shot{flex:0 0 174px}.rail-foot{display:none}.center{padding:14px}.title h1{font-size:17px}#viewer{min-height:clamp(240px,39vh,400px);margin-top:12px}.control{display:grid;grid-template-columns:1fr 1fr;gap:14px;padding:16px;border-top:1px solid var(--line);align-items:start}.control hr{display:none}.card{margin:0;grid-row:span 2}.control>button{grid-column:1/-1}.sliders{min-width:0}.slider{grid-template-columns:18px 1fr 58px;gap:4px}.control small{grid-column:1/-1;margin:0}#profiles{grid-template-columns:repeat(2,minmax(0,1fr))}.mat{height:145px}footer .between{flex-wrap:wrap}.bottom{display:block}}
@media(max-width:520px){.control{display:flex;flex-direction:column;align-items:stretch;gap:12px}.card p{min-height:0}.card{padding:12px}.guide span+span{display:none}.tools button{padding:6px}.brand b{font-size:14px}.row{gap:7px}header button{padding:6px 8px;font-size:12px}}
.scope{display:flex;align-items:center;gap:9px;margin-top:14px}
#scope{font:inherit;flex:1;min-width:0;color:var(--ink);background:#0e131a;border:1px solid #394353;border-radius:7px;padding:7px}
#scopeInfo{font-size:12px;color:var(--accent);white-space:nowrap}
.control .card{margin-top:14px}.control hr{margin:15px 0}
.transport{display:flex;gap:12px;align-items:center;border:1px solid var(--line);background:#141b23;border-radius:10px;padding:12px 16px;margin:16px 24px 0}
.transport button{padding:6px 11px;font-size:13px;min-width:62px}
.track{flex:1;position:relative;min-width:90px;display:flex;align-items:center}
.track input{margin:0;width:100%;accent-color:var(--accent);cursor:pointer}
.track i{position:absolute;top:calc(100% + 1px);height:5px;width:1px;background:#99acbf;pointer-events:none}
.clock{font:13px var(--mono);font-variant-numeric:tabular-nums;white-space:nowrap}
#time{color:var(--accent)}#total{color:var(--muted)}#cursor{min-width:66px;text-align:right}
.format[data-editing=true]{border-color:#76c8ab;background:#162521}
.format[data-local=true] b:after{content:' · 独立';color:var(--accent);font-size:11px;font-weight:400}
.format[data-local=true] .top{flex-wrap:wrap}
#large .toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
#large .transport{margin:12px 0 0}dialog .mat{height:60vh}
@media(max-width:1030px){.transport{margin:12px 16px 0}.format[data-local=true] b:after{content:' ◆'}.control .card{margin-top:11px}}
@media(max-width:800px){.transport{flex-wrap:wrap;gap:8px;margin:10px 12px 0;padding:9px 12px 15px}.track{order:4;flex-basis:100%}#cursor{margin-left:auto}.control .scope{margin:0}.control .card{margin-top:0}.control>div:first-child{grid-column:1/-1}.control .scope{grid-column:1/-1}.bottom code{display:block;margin-top:4px;overflow-wrap:anywhere}}
#pathTrace{position:absolute;inset:0;pointer-events:none;width:100%;height:100%;overflow:visible;filter:drop-shadow(0 1px 3px #0008)}
.keys{display:flex;align-items:center;flex-wrap:wrap;gap:7px;margin-top:14px;min-width:0}
.keys button{font-size:12px;padding:5px 9px}.keys button[aria-pressed=true],.keys button[aria-current=true]{background:#1a3932;border-color:#4f9d87;color:var(--accent)}
#keyList{display:flex;gap:6px;overflow-x:auto;scrollbar-width:thin;min-width:0;max-width:100%;padding:2px 0}
#keyList button{font:12px var(--mono);padding:6px 9px;color:#efc790;white-space:nowrap}
#keyList button[aria-current=true]{color:var(--accent)}
#keyStatus{font-size:12px;color:var(--muted)}.keys .divider{width:1px;height:18px;background:var(--line)}
@media(max-width:520px){.keys button{padding:6px 8px}.keys .divider{display:none}#keyStatus{width:100%}.center{overflow:hidden}}
</style></head>
<body>
<header><div class="brand row">
<svg width="31" height="31" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 11V5Q3 3 5 3H11M21 3H27Q29 3 29 5V11M29 21V27Q29 29 27 29H21M11 29H5Q3 29 3 27V21"/><circle cx="16" cy="16" r="7"/><circle cx="16" cy="16" r="2" fill="currentColor"/></svg>
<b>纯码影业</b><em></em><b>取景台</b><small>离线分镜</small></div>
<div class="row"><span class="sync" id="historyText">未调整</span><button id="undo" title="撤销最后一次操作" class="quiet">撤销</button><button id="export" class="primary">导出调整</button></div></header>
<main>
<section class="desk">
<aside><div class="row between"><h2>镜头列表</h2><span id="count" class="mono"></span></div>
<div id="rail" aria-label="镜头列表"></div>
<div class="rail-foot muted">使用 ↑ ↓ 切换镜头</div></aside>
<div class="center">
<div class="row between"><div class="title"><div id="position" class="mono mint"></div><h1 id="name"></h1></div>
<div class="tools row"><button class="quiet small" id="guides" aria-pressed="true">参考线</button><button class="quiet small" id="reset">还原原稿</button></div></div>
<div id="viewer"><div id="canvas" role="group" tabindex="0" aria-label="点击或拖动焦点，也可用方向键移动">
<img id="source" alt="镜头原图预览" draggable="false"><div id="grid"></div><svg id="pathTrace" aria-hidden="true"></svg><div id="suggestion"></div><div id="target"></div></div>
<div id="empty" hidden><b>这个镜头没有可调整的图片</b><p>程序化镜头保留原有运镜。请在时间线中为镜头指定可解码的图片。</p></div></div>
<div class="guide"><span id="hint">点击或拖动焦点，五种画幅同步更新</span><span><b class="mint">●</b> 当前焦点　<b class="gold">◌</b> 离线建议</span></div>
<div class="keys"><button id="animate" aria-pressed="false">◇ 启用关键帧</button>
<button id="insert" title="在当前帧添加焦点">＋ 加点</button><button id="remove" title="移除当前中间点">移除</button>
<span class="divider"></span><span id="keyStatus"></span></div>
<div id="keyList" aria-label="跳转到焦点关键帧"></div>
</div>
<section class="control"><div class="row between"><h2>焦点设置</h2><button id="lock" class="small" aria-pressed="false">锁定焦点</button></div>
<div class="scope"><select id="scope" aria-label="调整范围"><option value="shared">共用焦点</option></select><span id="scopeInfo"></span></div>
<div class="card"><div class="row between"><h3>自动取景</h3><span id="quality" class="mono gold"></span></div><p id="advice"></p>
<button id="suggest" class="small">采用本镜建议</button></div>
<hr><div class="sliders"><div class="row between"><h3>位置</h3><span class="mono">%</span></div>
<label class="slider">X<input aria-label="水平位置" id="rx" type="range" min="0" max="100" step=".01"><input aria-label="水平坐标百分比" id="x" type="number" min="0" max="100" step=".01"></label>
<label class="slider">Y<input aria-label="垂直位置" id="ry" type="range" min="0" max="100" step=".01"><input aria-label="垂直坐标百分比" id="y" type="number" min="0" max="100" step=".01"></label></div>
<button id="all" class="quiet">采用全部未锁定建议</button><small class="muted" id="note">单独调整的画幅不跟随共用焦点。请在关闭前导出调整，再导入工程。</small></section>
</section>
<div id="dock"><div class="transport" id="transport">
<button class="primary" id="play" aria-pressed="false">▶ 播放</button>
<span class="clock"><span id="time"></span><span id="total"></span></span>
<div class="track" id="track"><input type="range" id="seek" aria-label="预览时间线" min="0" step="1"></div>
<span class="mono" id="cursor"></span>
</div></div>
<footer><div class="row between"><div class="row"><h2>画幅预览</h2><span class="badge">5 种构图</span></div><p class="muted">点击放大 · 运镜与字幕示意，转场和字形以实渲为准</p></div>
<div id="profiles"></div><div class="row between bottom"><span>关闭页面前请导出调整。工程中运行</span><code>pnpm focus --import 调整文件.json --dry-run</code></div></footer>
</main>
<dialog id="large"><div class="toolbar"><h2 id="largeTitle"></h2><div class="row"><button id="editFormat" class="primary small">调整此画幅</button><button id="close" class="small">关闭</button></div></div><div class="mat" id="zoom"></div></dialog>
<div id="toast" role="status" hidden></div>
<script>(${boardApp.toString()})(${json},(${createGeometry.toString()})());</script>
</body></html>`;
}

function boardApp(data, geometry) {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const node = (tag, cls, text) => {
    const el=document.createElement(tag);
    if (cls) el.className=cls;
    if (text!==undefined) el.textContent=text;
    return el;
  };
  const {shots,media,profiles,fps,frames,cues} = data;
  const scopes=['shared',...profiles.map((f)=>f.name)];
  const initial=shots.map((sc)=>({shared:sc.current??{},...Object.fromEntries(
    Object.entries(sc.scoped??{}).map(([k,v])=>[k,v.current]))}));
  const state=initial.map((v)=>({...v}));
  let scope='shared';
  const at=(i,key=scope)=>state[i][key]??state[i].shared;
  const stale=(i,key=scope)=>key==='shared' ? shots[i].stale : shots[i].scoped?.[key]?.stale??shots[i].stale;
  const selected = (i)=>shots[i]?.asset && media[shots[i].asset];
  const percent=(v)=>Math.round(v*10000)/100;
  const clamp=(v)=>Math.round(Math.max(0, Math.min(1,v))*10000)/10000;
  const eq=(a,b)=>a.x===b.x && a.y===b.y && a.locked===b.locked && a.origin===b.origin &&
    JSON.stringify(a.keyframes)===JSON.stringify(b.keyframes);
  const edits=()=>shots.flatMap((shot,i)=>!shot.asset ? [] : scopes.flatMap((key)=>{
    const before=initial[i][key], value=state[i][key];
    if (before===value || (before && value && eq(before,value) && !stale(i,key))) return [];
    const base={key:shot.key,...(key!=='shared' && {profile:key}),unlock:(before??initial[i].shared).locked};
    if (!value) return [{...base,origin:'inherit'}];
    const {x,y,locked,origin,keyframes}=value;
    return [{...base,x,y,locked,origin,...(keyframes&&{keyframes})}];
  }));
  const labels={landscape:'横屏',vertical:'竖屏',feed:'信息流',square:'方形',cinema:'宽银幕'};
  for(const p of profiles) $('scope').add(new Option(labels[p.name]+'  '+p.ratio,p.name));
  const details={flat:'画面对比度低，建议保留原焦点。',competing:'有多个相近的视觉中心，请手动选择。',diffuse:'高对比区域较分散，请手动选择。',vector:'矢量图需在实际预演中核对。'};
  const past=[];
  let active=Math.max(0,shots.findIndex((_,i)=>selected(i)));
  let drag=null, guide=true, zoomed, notice;
  let frame=0, playing=false, request=0;
  const keyTime=()=>geometry.frameTime(frame,shots[active].startFrame,shots[active].endExclusive);
  const keyFrame=(k)=>shots[active].startFrame+Math.round(k.t*(shots[active].endExclusive-shots[active].startFrame-1));
  const sample=(value)=>value.keyframes?geometry.focusAt(value.keyframes,keyTime()):value;
  function drawKeys() {
    const v=at(active), sc=shots[active], keys=v.keyframes??[];
    const enabled=!!keys.length;
    $('animate').disabled=!selected(active) || !!v.locked || (!enabled && sc.endExclusive-sc.startFrame<2);
    $('animate').setAttribute('aria-pressed',String(enabled));
    $('animate').textContent=enabled?'◆ 固定在当前点':'◇ 启用关键帧';
    $('pathTrace').replaceChildren();
    $('keyList').replaceChildren();
    if (!enabled) return;
    const svg=(tag,attrs)=>{
      const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
      for (const [k,n] of Object.entries(attrs)) el.setAttribute(k,n);
      $('pathTrace').append(el);
    };
    keys.forEach((k,i)=>{
      const x=percent(k.x)+'%',y=percent(k.y)+'%';
      if (i) svg('line',{x1:percent(keys[i-1].x)+'%',y1:percent(keys[i-1].y)+'%',x2:x,y2:y,stroke:'#a6fce2','stroke-dasharray':'5 4','stroke-width':2});
      svg('circle',{cx:x,cy:y,r:5,fill:'#f7c681',stroke:'#1b282b','stroke-width':2});
      const f=keyFrame(k);
      const button=node('button','',(!i?'起点 ':i===keys.length-1?'终点 ':'◆ ')+'F'+f);
      button.dataset.frame=String(f);
      button.onclick=()=>{pause();seek(f);};
      $('keyList').append(button);
    });
  }
  function paintKeys(){
    const v=at(active), keys=v.keyframes;
    const i=keys?.findIndex((k)=>keyFrame(k)===frame)??-1;
    $('insert').disabled=!keys || !!v.locked || i>=0 || keys.length>=geometry.maxKeys;
    $('remove').disabled=!keys || !!v.locked || i<=0 || i===keys.length-1;
    $('keyStatus').textContent=!keys?'固定焦点':(i<0?'平滑过渡':'关键帧 '+(i+1)+' / '+keys.length);
    if (!keys) return;
    for(const button of $('keyList').children) button.setAttribute('aria-current',String(Number(button.dataset.frame)===frame));
    const p=sample(v);
    for(const key of ['x','y']) for(const id of [key,'r'+key]) $(id).value=percent(p[key]);
    Object.assign($('target').style,{left:percent(p.x)+'%',top:percent(p.y)+'%'});
  }
  function setKeys(keyframes) {
    const {x,y}=keyframes[0];
    state[active][scope]={x,y,locked:false,origin:'manual',keyframes};
    draw();
  }
  const toast=(text)=>{
    $('toast').textContent=text;
    $('toast').hidden=false;
    clearTimeout(notice);
    notice=setTimeout(()=>{$('toast').hidden=true;},3500);
  };
  function record() {
    pause();
    past.push({active,scope,frame,values:state.map((v)=>({...v}))});
    if (past.length>60) past.shift();
  }
  function place(el,r) {
    for (const k of ['left','top','width','height']) el.style[k]=r[k]+'px';
    return el;
  }
  function preview(container,format) {
    const {width:w,height:h,name}=format;
    const sc=shots[active], value=at(active,name), img=selected(active);
    const src={...sc,visual:img ? {src:'preview.png',focusX:value.x,focusY:value.y}:undefined};
    const layout=geometry.composeFrame(w,h,name,src);
    const fonts=geometry.fitTitleBlock(sc,layout.heading,layout.scale);
    const scale=Math.min(container.clientWidth/w,container.clientHeight/h);
    const page=node('div','preview');
    Object.assign(page.style,{width:w+'px',height:h+'px',transform:'translate(-50%,-50%) scale('+scale+')'});
    const picture=place(node('div','hero'),layout.subject);
    picture.style.borderRadius=(layout.scale*18)+'px';
    let motion;
    if(img) {
      const still=node('img');
      still.alt='';
      still.src=img;
      const pos=percent(value.x)+'% '+percent(value.y)+'%';
      const under=still.cloneNode();
      Object.assign(under.style,{position:'absolute',inset:0,filter:'blur(12px)',objectPosition:pos,transform:'scale(1.15)'});
      Object.assign(still.style,{position:'relative',objectPosition:pos,transformOrigin:pos});
      picture.append(under,still);
      motion=(progress)=>{
        const pose=geometry.shotMotion(active,progress,layout,sc.motion);
        const p=sample(value);
        const {dx,dy,backing}=geometry.focusMotion(p.x,p.y,pose);
        if(value.keyframes){
          const pos=percent(p.x)+'% '+percent(p.y)+'%';
          under.style.objectPosition=still.style.objectPosition=still.style.transformOrigin=pos;
        }
        under.hidden=!backing;
        still.style.transform='translate('+percent(dx)+'%,'+percent(dy)+'%) scale('+pose.scale+')';
      };
    } else picture.append(node('span','no-image'));
    page.append(picture);
    const title=place(node('div','copy'),layout.heading);
    title.style.textAlign=layout.align;
    title.style.gap=fonts.gap+'px';
    for (const [tag,part] of [['small','eyebrow'],['b','title'],['span','subtitle']]) {
      if (!sc[part]) continue;
      const el=node(tag,'',sc[part]);
      el.style.fontSize=fonts[part]+'px';
      title.append(el);
    }
    page.append(title);
    const sub=place(node('div','sub'),layout.captions);
    page.append(sub);
    let previousCue;
    // 播放期间仅更新图层变换和切换的字幕，避免每一帧重新解码代理图。
    container.seek=(progress,cue)=>{
      motion?.(progress);
      if (cue===previousCue) return;
      previousCue=cue;
      sub.replaceChildren();
      if (!cue) return;
      const cf=geometry.fitCaptions(cue.text,cue.secondaryText,layout.captions,layout.scale);
      for (const [tag,part,px] of [['div','text',cf.primary],['span','secondaryText',cf.translation]]) {
        if (!cue[part]) continue;
        const el=node(tag,'',cue[part]);
        el.style.fontSize=px+'px';
        sub.append(el);
      }
      sub.style.gap=cf.gap+'px';
    };
    if (guide) page.append(place(node('div','safe'),layout.safe));
    container.replaceChildren(page);
  }
  const cards=profiles.map((format)=>{
    const button=node('button','format');
    const title=node('div','top');
    title.append(node('b','',labels[format.name]),node('span','',format.ratio));
    const mat=node('div','mat');
    button.append(title,mat);
    button.onclick=()=>{
      zoomed=format;
      $('largeTitle').textContent=labels[format.name]+' · '+format.width+' × '+format.height;
      $('large').showModal();
      $('large').append($('transport'));
      preview($('zoom'),format);
      paintFrame();
    };
    $('profiles').append(button);
    return mat;
  });
  $('close').onclick=()=>$('large').close();
  $('large').onclose=()=>{ $('dock').append($('transport')); $('zoom').replaceChildren(); delete $('zoom').seek; };
  function setScope(key){
    pause();
    scope=key;
    $('scope').value=scope;
    draw();
  }
  $('scope').onchange=()=>setScope($('scope').value);
  $('editFormat').onclick=()=>{
    $('large').close();
    setScope(zoomed.name);
    $('viewer').scrollIntoView({block:'nearest'});
  };
  const rail=shots.map((sc,i)=>{
    const item=node('button','shot');
    if (selected(i)) {
      const img=node('img'); img.alt=''; img.src=selected(i);
      item.append(img);
    } else item.append(node('div','thumb mono','—'));
    const detail=node('div');
    detail.style.minWidth='0';
    const status=node('small','muted');
    detail.append(node('span','mono',String(i+1).padStart(2,'0')+' · '+(sc.end-sc.start).toFixed(2)+'s'),node('strong','',sc.title),status);
    item.append(detail);
    item.onclick=()=>select(i);
    $('rail').append(item);
    return {item,status};
  });
  function resize(){
    const img=$('source');
    if (img.naturalWidth && $('viewer').clientWidth) {
      const k=Math.min($('viewer').clientWidth/img.naturalWidth,$('viewer').clientHeight/img.naturalHeight);
      $('canvas').style.width=img.naturalWidth*k+'px';
      $('canvas').style.height=img.naturalHeight*k+'px';
    }
    cards.forEach((card,i)=>preview(card,profiles[i]));
    if ($('large').open) preview($('zoom'),zoomed);
    paintFrame();
  }
  const stamp=(s)=>String(Math.floor(s/60)).padStart(2,'0')+':'+String(Math.floor(s%60)).padStart(2,'0')+
    '.'+String(Math.floor((s*1000+.00001)%1000)).padStart(3,'0');
  $('seek').max=String(frames-1);
  $('total').textContent=' / '+stamp(frames/fps);
  for (const shot of shots.slice(1)) {
    const tick=node('i');
    tick.style.left=shot.startFrame*100/Math.max(frames-1,1)+'%';
    $('track').append(tick);
  }
  function paintFrame(){
    const sc=shots[active];
    paintKeys();
    const progress=(frame/fps-sc.start)/(sc.end-sc.start);
    const cue=cues.find((c)=>frame>=c.startFrame && frame<c.endExclusive);
    $('seek').value=String(frame);
    $('time').textContent=stamp(frame/fps);
    $('cursor').textContent='F'+frame+' · '+fps+' fps';
    $('seek').setAttribute('aria-valuetext','第 '+frame+' 帧，'+stamp(frame/fps));
    cards.forEach((c)=>c.seek?.(progress,cue));
    if ($('large').open) $('zoom').seek?.(progress,cue);
  }
  function seek(to) {
    const next=Math.max(0,Math.min(frames-1,Math.round(to)));
    const i=shots.findIndex((sc)=>next>=sc.startFrame && next<sc.endExclusive);
    if (i<0) return;
    if (active!==i) select(i,next);
    else if (frame!==next) { frame=next;paintFrame(); }
  }
  function pause(){
    playing=false;
    cancelAnimationFrame(request);
    $('play').textContent='▶ 播放';
    $('play').setAttribute('aria-pressed','false');
  }
  function play(){
    if (playing) return pause();
    if (frame>=frames-1) seek(0);
    const started=performance.now(), first=frame;
    playing=true;
    $('play').textContent='Ⅱ 暂停';
    $('play').setAttribute('aria-pressed','true');
    const tick=(now)=>{
      if (!playing) return;
      seek(first+Math.floor(Math.max(0,now-started)*fps/1000));
      if (frame===frames-1) pause();
      else request=requestAnimationFrame(tick);
    };
    request=requestAnimationFrame(tick);
  }
  $('play').onclick=play;
  $('seek').onpointerdown=pause;
  $('seek').oninput=()=>{pause();seek($('seek').valueAsNumber);};
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
  $('source').onload=resize;
  new ResizeObserver(resize).observe($('viewer'));
  window.addEventListener('resize',resize);
  function select(index,atFrame){
    if (atFrame===undefined) pause();
    active=Math.max(0,Math.min(shots.length-1,index));
    const sc=shots[active];
    frame=atFrame??Math.floor((sc.startFrame+sc.endExclusive)/2);
    const img=selected(active);
    $('source').removeAttribute('src');
    if(img) $('source').src=img;
    $('canvas').hidden=!img;
    $('empty').hidden=!!img;
    $('name').textContent=sc.title;
    $('name').title=sc.title;
    $('position').textContent='SHOT '+String(active+1).padStart(2,'0')+'    /    '+sc.start.toFixed(2)+' – '+sc.end.toFixed(2)+' s';
    if (atFrame===undefined) rail[active].item.scrollIntoView({block:'nearest',inline:'nearest'});
    draw();
  }
  const autoValue=(sc)=>({x:sc.auto.x,y:sc.auto.y,origin:'auto',locked:false});
  function draw(){
    const v=at(active), sc=shots[active], img=selected(active);
    const diff=edits();
    const changedKeys=new Set(diff.map((edit)=>edit.key));
    const shared=scope==='shared';
    const local=!!state[active][scope];
    const count=profiles.filter((p)=>state[active][p.name]).length;
    $('scopeInfo').textContent=shared ? (count?count+' 个独立':'全部跟随') : local?'独立':'跟随共用';
    $('all').textContent=shared ? '采用全部未锁定建议' : '仅为'+labels[scope]+'采用未锁定建议';
    $('reset').textContent=shared?'还原原稿':'恢复跟随';
    cards.forEach((card,i)=>{
      const name=profiles[i].name;
      card.parentNode.dataset.local=String(!!state[active][name]);
      card.parentNode.dataset.editing=String(scope===name);
    });
    $('count').textContent=shots.length+' SHOTS';
    $('historyText').textContent=diff.length?'已调整 '+changedKeys.size+' 镜 · '+diff.length+' 项':'未调整';
    $('export').disabled=!diff.length;
    $('undo').disabled=!past.length;
    $('lock').disabled=!img;
    $('lock').textContent=v.locked?'已锁定 · 解锁':'锁定焦点';
    $('lock').setAttribute('aria-pressed',String(!!v.locked));
    $('hint').textContent=!img?'可调整已指定图片的镜头':v.locked?'已锁定，解锁后可拖动焦点':'点击或拖动焦点，方向键可微调';
    $('reset').disabled=!sc.asset || !!v.locked || (shared ? eq(v,sc.original)&&!sc.stale : !local);
    $('suggest').disabled=!img || !sc.auto.usable || !!v.locked || !!v.keyframes;
    $('all').disabled=!shots.some((shot,i)=>selected(i) && shot.auto.usable && !at(i).locked && !at(i).keyframes && !stale(i));
    if (v.keyframes && !v.locked) $('hint').textContent='拖动或输入坐标，在当前帧设点。起点决定图文分区。';
    drawKeys();
    $('guides').setAttribute('aria-pressed',String(guide));
    $('grid').hidden=!guide;
    $('quality').textContent=sc.auto?.usable?'显著度 '+Math.round(sc.auto.confidence*100)+'%':'待判断';
    $('advice').textContent=stale(active)?'素材已变更，请还原或确认新焦点。':sc.auto?.usable?
      '建议位置 X '+percent(sc.auto.x)+'% · Y '+percent(sc.auto.y)+'%。'+(v.locked?'此镜头已锁定。':'请核对主要内容。'):
      (details[sc.auto?.reason]||'当前镜头由程序绘制，保留已有构图。');
    for(const key of ['x','y']) {
      for(const id of [key,'r'+key]) {
        $(id).disabled=!img || !!v.locked;
        $(id).value=percent(v[key]??.5);
      }
    }
    $('canvas').setAttribute('aria-disabled',String(!img || !!v.locked));
    if(img) {
      Object.assign($('target').style,{left:percent(v.x)+'%',top:percent(v.y)+'%'});
      Object.assign($('suggestion').style,{left:percent(sc.auto.x)+'%',top:percent(sc.auto.y)+'%'});
      $('suggestion').hidden=!sc.auto.usable || !guide;
    }
    rail.forEach(({item,status},i)=>{
      item.setAttribute('aria-current',String(i===active));
      const shot=shots[i],entry=at(i);
      const changed=changedKeys.has(shot.key);
      status.className=changed?'mint':stale(i)?'gold':'muted';
      status.textContent=changed?'已调整':!shot.asset?'程序镜头':stale(i)?'需复核':entry.locked?'焦点已锁定':shot.auto.usable?'有取景建议':'待手动取景';
    });
    resize();
  }
  function change(x,y){
    if (at(active).locked || !selected(active) || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const keys=at(active).keyframes;
    if(keys) {
      const next=keys.filter((k)=>keyFrame(k)!==frame);
      if(next.length>=geometry.maxKeys) return toast('单镜最多设置 '+geometry.maxKeys+' 个关键帧');
      next.push({t:keyTime(),x:clamp(x),y:clamp(y)});
      return setKeys(next.sort((a,b)=>a.t-b.t));
    }
    state[active][scope]={x:clamp(x),y:clamp(y),origin:'manual',locked:false};
    draw();
  }
  function move(e) {
    const r=$('canvas').getBoundingClientRect();
    change((e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height);
  }
  $('canvas').onpointerdown=(e)=>{
    if (at(active).locked || !selected(active) || e.button!==0 || drag!==null) return;
    $('canvas').focus({preventScroll:true});
    $('canvas').setPointerCapture(e.pointerId);
    drag=e.pointerId;
    record();
    move(e);
  };
  $('canvas').onpointermove=(e)=>{if(drag===e.pointerId)move(e);};
  $('canvas').onlostpointercapture=()=>{drag=null;};
  for (const k of ['x','y']) {
    const slider=$('r'+k);
    slider.onpointerdown=record;
    slider.onkeydown=(e)=>{if(!e.repeat && e.key.startsWith('Arrow'))record();};
    const edit=(v)=>change(k==='x'?v:sample(at(active)).x,k==='y'?v:sample(at(active)).y);
    $(k).onfocus=pause;
    slider.oninput=()=>edit(Number(slider.value)/100);
    $(k).onchange=()=>{
      if (!Number.isFinite($(k).valueAsNumber)) return draw();
      record();edit($(k).valueAsNumber/100);
    };
  }
  $('guides').onclick=()=>{guide=!guide;draw();};
  $('animate').onclick=()=>{
    record();
    const v=at(active);
    const {x,y}=sample(v);
    if(v.keyframes) {
      state[active][scope]={x:clamp(x),y:clamp(y),locked:false,origin:'manual'};
      return draw();
    }
    frame=shots[active].startFrame;
    setKeys([{t:0,x,y},{t:1,x,y}]);
  };
  $('insert').onclick=()=>{record();const p=sample(at(active));change(p.x,p.y);};
  $('remove').onclick=()=>{record();setKeys(at(active).keyframes.filter((k)=>keyFrame(k)!==frame));};
  $('suggest').onclick=()=>{record();state[active][scope]=autoValue(shots[active]);draw();};
  $('all').onclick=()=>{
    record();
    let n=0;
    shots.forEach((sc,i)=>{
      if (!selected(i)||at(i).locked||at(i).keyframes||!sc.auto.usable||stale(i))return;
      if(!state[i][scope] || !eq(at(i),autoValue(sc)))n++;
      state[i][scope]=autoValue(sc);
    });
    draw();toast('已采用 '+n+' 个建议，跳过锁定、关键帧及待复核镜头');
  };
  $('lock').onclick=()=>{
    record();
    const v=at(active);
    state[active][scope]={...v,origin:v.origin==='original'?'manual':v.origin,locked:!v.locked};
    draw();
  };
  $('reset').onclick=()=>{
    record();
    if(scope==='shared') state[active].shared={...shots[active].original};
    else delete state[active][scope];
    draw();
  };
  $('undo').onclick=()=>{
    const item=past.pop();
    if (!item) return;
    pause();
    state.splice(0,state.length,...item.values);
    scope=item.scope;
    $('scope').value=scope;
    select(item.active,item.frame);
  };
  $('export').onclick=()=>{
    const changes=edits();
    if (!changes.length)return;
    const file=new Blob([JSON.stringify({schema:data.schema,source:data.source,revision:data.revision,edits:changes},null,2)+'\n'],{type:'application/json'});
    const link=node('a');
    const url=URL.createObjectURL(file);
    link.href=url;
    link.download='focus-'+data.source.slice(0,10)+'.json';
    document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),2000);
    toast('已导出 '+changes.length+' 项调整，导入工程后生效');
  };
  document.onkeydown=(e)=>{
    if(e.ctrlKey||e.altKey||e.metaKey||['INPUT','SELECT'].includes(e.target.tagName)) return;
    if (e.code==='Space' && e.target.tagName!=='BUTTON') {
      e.preventDefault();if(!e.repeat)play();return;
    }
    if (e.target!==$('canvas') && ['ArrowLeft','ArrowRight'].includes(e.key)) {
      e.preventDefault();pause();seek(frame+(e.key==='ArrowLeft'?-1:1));return;
    }
    if ($('large').open) return;
    if(e.target===$('canvas') && e.key.startsWith('Arrow')) {
      e.preventDefault();
      if(at(active).locked)return;
      if(!e.repeat)record();
      const v=sample(at(active)), step=e.shiftKey ? .05 : .005;
      change(v.x+step*((e.key==='ArrowRight')-(e.key==='ArrowLeft')),v.y+step*((e.key==='ArrowDown')-(e.key==='ArrowUp')));
    } else if(e.key==='ArrowDown'||e.key==='ArrowUp') {
      e.preventDefault();select(active+(e.key==='ArrowDown'?1:-1));
    }
  };
  select(active);
  document.body.dataset.ready='true';
}
