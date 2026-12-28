// 离线取景页和 React 渲染器共享同一个纯函数，浏览器端无须加载 Node 或 React。
function createGeometry() {
  const clamp = (n) => Math.min(1, Math.max(0, n));
  const smooth = (n) => clamp(n) ** 2 * (3 - 2 * clamp(n));
  function inferFrameProfile(w, h) {
    const r = w / h;
    return r > 2 ? 'cinema' : r > 1.2 ? 'landscape' : r > .88 ? 'square' : r > .65 ? 'feed' : 'vertical';
  }

  function baseFrame(width, height, profile) {
    if (![width, height].every((v) => Number.isFinite(v) && v > 0)) throw new Error('画幅无效');
    const box = (x, y, w, h) => ({
      left: Math.round(width * x), top: Math.round(height * y), width: Math.round(width * w), height: Math.round(height * h),
    });
    const scale = Math.min(width, height) / 1080;
    switch (profile) {
      case 'vertical': return {
        profile, scale, safe: box(.06,.10,.77,.68), heading: box(.09,.115,.72,.17), subject: box(.105,.32,.70,.305),
        captions: box(.085,.645,.73,.12), align: 'center', camera: { travel: .025, push: .055, depth: .85 },
      };
      case 'feed': return {
        profile, scale, safe: box(.065,.075,.87,.83), heading: box(.095,.095,.81,.20), subject: box(.12,.33,.76,.39),
        captions: box(.09,.755,.82,.14), align: 'center', camera: { travel: .03, push: .06, depth: .93 },
      };
      case 'square': return {
        profile, scale, safe: box(.06,.06,.88,.88), heading: box(.085,.085,.83,.245), subject: box(.16,.36,.68,.35),
        captions: box(.095,.745,.81,.175), align: 'left', camera: { travel: .04, push: .08, depth: 1 },
      };
      case 'cinema': return {
        profile, scale, safe: box(.055,.075,.89,.85), heading: box(.08,.245,.34,.41), subject: box(.485,.115,.425,.60),
        captions: box(.17,.75,.66,.155), align: 'left', camera: { travel: .095, push: .135, depth: 1.35 },
      };
      case 'landscape': return {
        profile, scale, safe: box(.055,.065,.89,.87), heading: box(.075,.235,.40,.445), subject: box(.525,.14,.385,.55),
        captions: box(.115,.75,.77,.155), align: 'left', camera: { travel: .055, push: .09, depth: 1.1 },
      };
      default: throw new Error('未知的构图方案');
    }
  }

  // 采用最宽入场字距估算，避免字距动画改变换行或字号。
  function textEm(text, tracking) {
    return Array.from(text).reduce((n, c) => n + tracking +
      (/\s/.test(c) ? .36 : /[mwMW]/.test(c) ? 1.1 : /[a-z0-9]/.test(c) ? .68 : /[A-Z]/.test(c) ? .82 : 1.1), 0);
  }

  /** 同一镜头仅使用自身的焦点和文案。字幕轨固定，跨切口的双语字幕不会跳位。 */
  function composeFrame(width, height, profile = inferFrameProfile(width, height), scene) {
    const layout = baseFrame(width, height, profile);
    if (!scene) return layout;
    const { heading, subject, safe, scale } = layout;
    const focus = scene.visual ? visualSource(scene.visual,profile) : { focusX: .5, focusY: .5 };
    const wide = profile === 'landscape' || profile === 'cinema';
    const demand = textEm(scene.title ?? '', .26) + .4 * textEm(scene.subtitle ?? '', .16)
      + .3 * textEm(scene.eyebrow ?? '', .32);
    const pressure = clamp((demand * 60 * scale / Math.max(1, heading.width) - 1.5) / 2);
    if (wide) {
      const grow = Math.round(subject.width * .16 * pressure);
      heading.width += grow;
      subject.left += grow;
      subject.width -= grow;
      if (focus.focusX < .42) {
        for (const box of [heading, subject]) box.left = 2 * safe.left + safe.width - box.left - box.width;
      }
      subject.top += Math.round((.5 - focus.focusY) * .04 * height);
    } else {
      const grow = Math.round(subject.height * .2 * pressure);
      heading.height += grow;
      subject.top += grow;
      subject.height -= grow;
      if (focus.focusY < .42) {
        const bottom = subject.top + subject.height;
        subject.top = heading.top;
        heading.top = bottom - heading.height;
      }
      subject.left += Math.round((.5 - focus.focusX) * .04 * width);
    }
    return layout;
  }

  function fitText(text, width, height, limit, tracking, lineHeight, maxLines) {
    const em = textEm(text, tracking);
    let best = 1;
    for (let lines = 1; lines <= Math.min(maxLines, height / lineHeight); lines++) {
      const size = Math.min(limit, width / (em / lines + 1.1 + tracking), height / lineHeight / lines);
      best = Math.max(best, Math.floor(size));
    }
    return best;
  }

  function fitHeading(text, rect, scale, maxLines = 3) {
    return fitText(text, rect.width, rect.height * .52, 73 * scale, .26, 1.24, maxLines);
  }

  function fitTitleBlock(scene, rect, scale) {
    const eyebrow = scene.eyebrow ? fitText(scene.eyebrow.toUpperCase(), rect.width, rect.height * .14, 20 * scale, .32, 1.4, 2) : 0;
    const subtitle = scene.subtitle ? fitText(scene.subtitle, rect.width, rect.height * .24, 26 * scale, .16, 1.55, 2) : 0;
    const gap = Math.min(14 * scale, rect.height * .045);
    const available = rect.height - 32 * scale - (eyebrow ? .14 * rect.height + gap : 0) - (subtitle ? .24 * rect.height + gap : 0);
    const title = fitText(scene.title ?? '', rect.width, available, 73 * scale, .26, 1.24, 4);
    return { eyebrow, title, subtitle, gap };
  }

  function fitCaptions(text, secondary, rect, scale) {
    const gap = secondary ? Math.round(6 * scale) : 0;
    const height = rect.height - gap;
    const primary = fitText(text, rect.width, secondary ? height * .62 : height, 34 * scale, .06, 1.45, 4);
    const translation = secondary ? fitText(secondary, rect.width, height * .38, 21 * scale, .04, 1.4, 3) : 0;
    return { primary, translation, gap };
  }

  function shotMotion(index, fraction, layout, kind) {
    const motion = kind ?? (['push', 'pan-left', 'pull', 'pan-right'])[index % 4];
    const p = smooth(fraction);
    const scale = 1 + layout.camera.push * (motion === 'pull' ? 1 - p : motion === 'push' ? p : 1);
    const travel = Math.min(layout.camera.travel, (scale - 1) / 2);
    const dx = (motion === 'pan-left' ? -1 : motion === 'pan-right' ? 1 : 0) * travel * (p * 2 - 1);
    return { motion, scale, dx };
  }

  // 时间归一化到镜头首帧和最后一帧。构图分区固定在起点，运镜中途不翻转标题。
  const maxKeys = 64;
  function validPath(keys,x,y) {
    if (!Array.isArray(keys) || keys.length<2 || keys.length>maxKeys || keys[0]?.t!==0 ||
        keys[keys.length-1]?.t!==1 || keys[0].x!==x || keys[0].y!==y) return false;
    return keys.every((k,i)=>k && typeof k==='object' && !Array.isArray(k) && Object.keys(k).length===3 &&
      [k.t,k.x,k.y].every((n)=>Number.isFinite(n) && n>=0 && n<=1) && (!i || k.t>keys[i-1].t));
  }
  function focusAt(keys,t) {
    const p=clamp(t);
    const right=keys.findIndex((k)=>k.t>=p);
    if (right<=0) return {x:keys[0].x,y:keys[0].y};
    const a=keys[right-1], b=keys[right];
    if (p===b.t) return {x:b.x,y:b.y};
    const u=smooth((p-a.t)/(b.t-a.t));
    return {x:a.x+(b.x-a.x)*u,y:a.y+(b.y-a.y)*u};
  }
  function frameTime(frame,start,endExclusive) {
    return clamp((frame-start)/Math.max(1,endExclusive-start-1));
  }
  function visualSource(visual, profile) {
    const choices = typeof visual === 'string' ? { src: visual } : visual;
    if (!choices || typeof choices.src !== 'string' || !choices.src || choices.src !== choices.src.trim() || /[\\:#?]/.test(choices.src) ||
      choices.src.split('/').some((s) => ['', '.', '..'].includes(s))) throw new Error('镜头图片必须是 public 下的相对路径');
    const scoped = profile && choices.__cinemaProfiles?.[profile];
    const { src, focusX:baseX = .5, focusY:baseY = .5 } = choices;
    const focusX = scoped ? scoped.x : baseX;
    const focusY = scoped ? scoped.y : baseY;
    if (![focusX, focusY].every((p) => Number.isFinite(p) && p >= 0 && p <= 1)) throw new Error('焦点坐标应在 0 到 1 之间');
    const keyframes=scoped ? scoped.keyframes : choices.__cinemaPath;
    if (keyframes!==undefined && !validPath(keyframes,focusX,focusY)) throw new Error('镜头焦点关键帧无效');
    return { src, focusX, focusY, ...(keyframes && {keyframes}) };
  }

  /** object-position 与缩放原点同为素材焦点。极端边缘保留圆角内距，露出的窄边由虚化衬底填充。 */
  function focusMotion(focusX, focusY, pose) {
    const inset = (v) => Math.max(.06, Math.min(.94, v));
    const dx = inset(focusX + pose.dx) - focusX;
    const dy = inset(focusY) - focusY;
    const extra = pose.scale - 1;
    const backing = dx > extra * focusX || dx < -extra * (1 - focusX) ||
      dy > extra * focusY || dy < -extra * (1 - focusY);
    return { dx, dy, backing };
  }
  return { inferFrameProfile, composeFrame, fitTitleBlock, fitHeading, fitCaptions, shotMotion, visualSource, focusMotion,
    maxKeys, validPath, focusAt, frameTime };
}

exports.createGeometry = createGeometry;
