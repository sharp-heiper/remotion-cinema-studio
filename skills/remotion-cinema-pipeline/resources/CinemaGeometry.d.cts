import type { CinemaRect, DraftShot, FrameLayout, FrameProfile, ShotVisual } from './CinemaComposition';

type Key = { t:number; x:number; y:number };
type Shot = Pick<DraftShot,'title'|'subtitle'|'eyebrow'|'visual'>;
export function createGeometry(): {
  inferFrameProfile(width:number, height:number): FrameProfile;
  composeFrame(width:number, height:number, profile?:FrameProfile, scene?:Shot): FrameLayout;
  fitHeading(text:string, rect:CinemaRect, scale:number, maxLines?:number): number;
  fitTitleBlock(scene:Shot, rect:CinemaRect, scale:number): {title:number; subtitle:number; eyebrow:number; gap:number};
  fitCaptions(text:string, secondary:string|undefined, rect:CinemaRect, scale:number): {primary:number; translation:number; gap:number};
  shotMotion(index:number, fraction:number, layout:FrameLayout, kind?:DraftShot['motion']): {
    motion: NonNullable<DraftShot['motion']>; scale:number; dx:number;
  };
  visualSource(visual:ShotVisual, profile?:FrameProfile): {src:string; focusX:number; focusY:number; keyframes?:readonly Key[]};
  maxKeys: number;
  validPath(keys:unknown,x:number,y:number): boolean;
  focusAt(keys:readonly Key[],t:number): {x:number; y:number};
  frameTime(frame:number,start:number,endExclusive:number): number;
  focusMotion(focusX:number, focusY:number, pose:{scale:number; dx:number}): {dx:number; dy:number; backing:boolean};
};
