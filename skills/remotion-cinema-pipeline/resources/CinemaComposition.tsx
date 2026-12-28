import React, { createContext, useContext } from 'react';
import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { createGeometry } from './CinemaGeometry.cjs';

export type FrameProfile = 'landscape' | 'vertical' | 'feed' | 'square' | 'cinema';
export type ShotVisual = string | { src: string; focusX?: number; focusY?: number };
export type DraftShot = {
  id: string; startSec: number; endSec: number;
  title?: string; eyebrow?: string; subtitle?: string; visual?: ShotVisual;
  motion?: 'push' | 'pull' | 'pan-left' | 'pan-right';
};
export type DraftCue = { startSec: number; endSec: number; text: string; secondaryText?: string };
export type StudioOptions = {
  cinemaFrame?: FrameProfile;
  cinemaBoard?: boolean;
  cinemaDraftCues?: readonly DraftCue[];
};
export type CinemaRect = { left: number; top: number; width: number; height: number };
export type FrameLayout = {
  profile: FrameProfile; safe: CinemaRect; subject: CinemaRect; heading: CinemaRect;
  captions: CinemaRect; align: 'center' | 'left'; scale: number;
  camera: { travel: number; push: number; depth: number };
};

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const smooth = (n: number) => clamp(n) ** 2 * (3 - 2 * clamp(n));
const palettes = [
  ['#071c30', '#147c8c', '#8cf0da'], ['#221127', '#984239', '#ffcc8e'],
  ['#09132b', '#404d9e', '#c0d5ff'], ['#0b211c', '#23755c', '#e3e8ac'],
];

type FrameScene = Pick<DraftShot, 'title' | 'eyebrow' | 'subtitle' | 'visual'>;

export const { inferFrameProfile, composeFrame, fitTitleBlock, fitHeading, fitCaptions, shotMotion, visualSource, focusMotion,
  focusAt, frameTime } = createGeometry();

const FrameContext = createContext<FrameLayout | null>(null);
export const useCinemaFrame = (): FrameLayout | null => useContext(FrameContext);
export const CinemaFrameProvider: React.FC<{ profile?: FrameProfile; scene?: FrameScene; children: React.ReactNode }> = ({ profile, scene, children }) => {
  const { width, height } = useVideoConfig();
  return <FrameContext.Provider value={profile ? composeFrame(width, height, profile, scene) : null}>{children}</FrameContext.Provider>;
};

export const CinemaSubject: React.FC<{ scene: DraftShot; index: number; progress: number; accent?: string }> = ({
  scene, index, progress, accent = '#7ae6d1',
}) => {
  const { width, height, fps, durationInFrames } = useVideoConfig();
  const frame = useCurrentFrame();
  const framing = useCinemaFrame();
  const layout = framing ?? composeFrame(width, height);
  const visual = scene.visual && visualSource(scene.visual,layout.profile);
  if (!visual) return null;
  const pose = shotMotion(index, progress, layout, scene.motion);
  const atFrame = (sec:number) => {
    const f=sec*fps;
    return Math.min(durationInFrames,Math.abs(f-Math.round(f))<=Number.EPSILON*Math.max(1,Math.abs(f))*2?Math.round(f):Math.ceil(f));
  };
  const {x,y} = visual.keyframes ? focusAt(visual.keyframes,frameTime(frame,atFrame(scene.startSec),atFrame(scene.endSec))) :
    { x:visual.focusX, y:visual.focusY };
  const { dx, dy, backing } = framing ? focusMotion(x, y, pose) : { dx:pose.dx, dy:0, backing:false };
  const src = staticFile(visual.src);
  const position = `${x * 100}% ${y * 100}%`;
  return (
    <AbsoluteFill style={{ overflow: 'hidden', backgroundColor: '#071422', zIndex: 15 }}>
      <Img src={src} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: position, filter: 'blur(30px)', opacity: .24 }} />
      <div data-cinema-role="subject" style={{ position: 'absolute', ...layout.subject, overflow: 'hidden',
        borderRadius: layout.scale * 18, boxShadow: '0 12px 52px #0006', border: `1px solid ${accent}88`, boxSizing:framing ? 'border-box' : undefined }}>
        {backing && <Img src={src} style={{ position:'absolute', inset:0, width:'100%', height:'100%', objectFit:'cover',
          objectPosition:position, filter:'blur(12px)', transform:'scale(1.15)' }} />}
        <Img src={src} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: position,
          transform: `translate(${dx * 100}%, ${dy * 100}%) scale(${pose.scale})`, transformOrigin: framing ? position : 'center' }} />
      </div>
    </AbsoluteFill>
  );
};

const boardFont = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif';

/** 分镜代理采用逐帧计算的视差、轨道和景深层，避免为试节奏启动 3D 引擎。 */
export const MotionStudy: React.FC<{ layout: FrameLayout; index: number; scene: DraftShot; progress: number }> = ({ layout: fallback, index, scene, progress }) => {
  const layout = useCinemaFrame() ?? fallback;
  const [ink, mid, light] = palettes[index % palettes.length];
  const pose = shotMotion(index, progress, layout, scene.motion);
  const id = 'light' + index;
  const p = smooth(progress);
  const sweep = -30 + 52 * p * layout.camera.depth;
  const size = Math.min(layout.subject.width, layout.subject.height);
  return (
    <div data-cinema-role="subject" style={{ position: 'absolute', ...layout.subject, display:'grid', placeItems:'center', overflow:'hidden' }}>
      <svg width={size} height={size} viewBox="0 0 500 500" style={{ overflow:'visible' }} aria-hidden="true">
        <defs>
          <radialGradient id={id} cx="68%" cy="24%" r="76%">
            <stop stopColor={light}/><stop offset=".42" stopColor={mid}/><stop offset="1" stopColor={ink}/>
          </radialGradient>
        </defs>
        <g transform={`translate(${pose.dx * 700},0) translate(250,250) scale(${pose.scale}) rotate(${sweep}) translate(-250,-250)`}>
          {[0,1,2,3].map((i) => <ellipse key={i} cx="250" cy="250" rx={236 + i * 19} ry={184 + i * 30}
            fill="none" stroke={light} strokeWidth="1.1" opacity={.25 - i * .055}/>)}
          {index % 3 === 0 ? <circle cx="250" cy="250" r="161" fill={`url(#${id})`} stroke={light} /> :
            index % 3 === 1 ? <g>{Array.from({length:8}, (_,i) => <rect key={i} x={97+i*36} y={174 - Math.sin(i*.54+p*2)*60}
              width="28" height={132 + Math.sin(i*.54+p*2)*60} rx="6" fill={light} opacity={.32 + i * .09}/>)}</g> :
              <path d="M250 45 L438 309 L250 430 L62 309 Z M250 45 L250 430 M62 309 L250 242 L438 309" stroke={light} strokeWidth="3" fill={`url(#${id})`}/>}
          <ellipse cx="250" cy="250" rx="252" ry="71" stroke={light} strokeWidth="1.6" fill="none" opacity=".8"/>
          {Array.from({length: 64}, (_,i) => {
            const a = i * 2.39996 + p * (i % 3 + 1) * .65;
            return <circle key={i} cx={250 + Math.sin(a) * 251} cy={250 + Math.cos(a) * 71} r={1 + i % 4 * .5} fill={light} opacity={.4 + .4*Math.sin(a)}/>;
          })}
          <circle cx={250 + Math.sin(5.4 * p) * 250} cy={250 + Math.cos(5.4 * p) * 70} r="9" fill="white"/>
        </g>
      </svg>
    </div>
  );
};

export const CinemaStoryboard: React.FC<{
  scenes: readonly DraftShot[]; cues: readonly DraftCue[]; contentDurationSec: number;
  creditText?: string; showCredit?: boolean; draft?: boolean;
}> = ({ scenes, cues, contentDurationSec, creditText, showCredit, draft = true }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const layout = useCinemaFrame() ?? composeFrame(width, height);
  const sec = frame / fps;
  const scale = layout.scale;
  const active = scenes.findIndex((s) => sec >= s.startSec && sec < s.endSec);
  const credit = showCredit && sec >= contentDurationSec;
  if (credit) return <AbsoluteFill style={{ background:'#091426', justifyContent:'center', alignItems:'center', fontFamily:boardFont,
    fontSize:54*scale, letterSpacing:4*scale, color:'#e5f5ff' }}><div data-cinema-role="title">{creditText || '片尾'}</div></AbsoluteFill>;
  const cue = cues.find((c) => c.startSec <= sec && c.endSec > sec);
  const section = scenes[active];
  // 同一帧只按入场进度决定是否保留上一镜，避免两层标题在接缝结束后同时可见。
  const first = section ? Math.ceil(section.startSec * fps - 1e-6) : 0;
  const previous = scenes[active - 1];
  const reveal = previous && section ? Math.max(1, Math.round(fps * Math.min(.42,
    (section.endSec - section.startSec) * .27, (previous.endSec - previous.startSec) * .27))) : 1;
  const revealAtCut = smooth((frame - first + 1) / reveal);
  const caption = cue?.text || (draft && !cues.length ? section?.subtitle : '');
  const sizes = fitCaptions(caption || '', cue?.secondaryText, layout.captions, scale);
  const profile = layout.profile;
  return (
    <AbsoluteFill style={{ fontFamily:boardFont, background:'#06101d', overflow:'hidden', color:'white' }}>
      {scenes.map((scene, i) => {
        const length = Math.max(1 / fps, scene.endSec - scene.startSec);
        if (i !== active && !(i === active - 1 && revealAtCut < 1)) return null;
        const p = clamp((sec - scene.startSec)/length);
        const [ink, mid, light] = palettes[i % palettes.length];
        const incoming = i === active ? revealAtCut : 1;
        const title = scene.title || scene.id;
        const layout = composeFrame(width, height, profile, scene);
        const pose = shotMotion(i, p, layout, scene.motion);
        const eyebrow = draft ? `SHOT ${String(i+1).padStart(2,'0')}    /    ${length.toFixed(2)} s` : scene.eyebrow;
        const subtitle = draft ? ({push:'推进',pull:'拉远','pan-left':'左移','pan-right':'右移'} as const)[pose.motion] : scene.subtitle;
        const fonts = fitTitleBlock({title, eyebrow, subtitle},layout.heading,scale);
        return <FrameContext.Provider key={scene.id} value={layout}><AbsoluteFill style={{ isolation:'isolate', backgroundColor:ink,
          backgroundImage:`radial-gradient(ellipse at ${(layout.subject.left+layout.subject.width/2)/width*100}% 46%, ${mid}96, ${ink} 63%)`,
          clipPath: incoming >= 1 ? undefined : `inset(0 ${(1-incoming)*100}% 0 0)` }}>
          {scene.visual ? <CinemaSubject scene={scene} index={i} progress={p} accent={light}/> :
            <MotionStudy scene={scene} index={i} progress={p} layout={layout}/>}
          <div data-cinema-role="title" style={{position:'absolute', ...layout.heading, textAlign:layout.align, display:'flex',
            flexDirection:'column', justifyContent:'center', gap:fonts.gap, overflowWrap:'anywhere', zIndex:21, transform:`translateY(${(1-smooth(p*4))*14*scale}px)`}}>
            {eyebrow && <div style={{fontSize:fonts.eyebrow,lineHeight:1.4,color:light,letterSpacing:'.14em',fontWeight:600}}>{eyebrow}</div>}
            <div style={{fontSize:fonts.title,lineHeight:1.22,letterSpacing:'.04em',
              fontWeight:700,textWrap:'balance'}}>{title}</div>
            {subtitle && <div style={{fontSize:fonts.subtitle,lineHeight:1.42,color:'#d3e2ed'}}>{subtitle}</div>}
          </div>
        </AbsoluteFill></FrameContext.Provider>;
      })}
      {caption && <div data-cinema-role="subtitle" data-cinema-start={cue?.startSec ?? section?.startSec}
        data-cinema-end={cue?.endSec ?? section?.endSec} style={{ position:'absolute', ...layout.captions, zIndex:40, fontWeight:500, textWrap:'balance',
          textAlign:'center', fontSize:sizes.primary, lineHeight:1.38, gap:sizes.gap, display:'flex', flexDirection:'column', justifyContent:'center',
          textShadow:'0 2px 12px #000', overflowWrap:'anywhere' }}>
        <div>{caption}</div>
        {cue?.secondaryText && <div style={{fontSize:sizes.translation,opacity:.88}}>{cue.secondaryText}</div>}
      </div>}
      {draft && <div style={{ position:'absolute', left:layout.safe.left, width:layout.safe.width, bottom:height-layout.safe.top-layout.safe.height,
        height:Math.max(2,scale*4), background:'#ffffff30', zIndex:41 }}>
        <div style={{width:`${clamp(sec/contentDurationSec)*100}%`,height:'100%',background:'#fff'}}/>
        {scenes.slice(1).map((s) => <div key={s.id} style={{position:'absolute',left:`${s.startSec/contentDurationSec*100}%`,
          top: -4*scale, height:13*scale, width:Math.max(2,2*scale), background:'#ffce7d'}}/>)}
      </div>}
    </AbsoluteFill>
  );
};
