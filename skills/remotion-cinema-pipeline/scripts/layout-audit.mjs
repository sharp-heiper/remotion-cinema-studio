// 按真实文字行和对应背景像素抽检。平台预留尺寸是可调整的参考线。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const profiles = {
  none: [0, 0, 0, 0], generic: [.05, .05, .05, .05],
  'short-video': [.06, .09, .16, .21], douyin: [.06, .10, .17, .22],
  reels: [.06, .12, .15, .25], shorts: [.06, .09, .18, .20],
};

export function safeArea(platform, width, height) {
  const name = platform === 'auto' ? height > width ? 'short-video' : 'generic' : platform;
  if (!Object.hasOwn(profiles, name)) throw new Error('未知 --platform');
  const [left, top, right, bottom] = profiles[name];
  return {
    name, left: Math.round(width * left), top: Math.round(height * top),
    right: width - Math.round(width * right), bottom: height - Math.round(height * bottom),
  };
}

// 由 Remotion 在浏览器内执行，仅取几何和计数。隐藏字形时保留字体排版、底板和阴影外的背景。
function readPage(marker) {
  const groups = new Map();
  const rect = (r) => ({ x: r.left, y: r.top, w: r.width, h: r.height });
  function visible(node) {
    let opacity = 1;
    const clip = { l: -Infinity, r: Infinity, t: -Infinity, b: Infinity };
    for (let el = node; el; el = el.parentElement) {
      const s = getComputedStyle(el);
      if (s.visibility !== 'visible' || s.display === 'none' || (opacity *= Number(s.opacity)) < .2 ||
          el.hasAttribute('data-cinema-ignore')) return null;
      if (el === document.documentElement || el === document.body || (s.overflowX === 'visible' && s.overflowY === 'visible')) continue;
      const bounds = el.getBoundingClientRect();
      if (s.overflowX !== 'visible') {
        clip.l = Math.max(clip.l, bounds.left);
        clip.r = Math.min(clip.r, bounds.right);
      }
      if (s.overflowY !== 'visible') {
        clip.t = Math.max(clip.t, bounds.top);
        clip.b = Math.min(clip.b, bounds.bottom);
      }
    }
    return { opacity, clip };
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const el = node.parentElement;
    const text = (node.nodeValue || '').trim();
    if (!text || !el || el.closest('script, style, template, noscript, [hidden]')) continue;
    const state = visible(el);
    if (!state) continue;
    const anchor = el.closest('[data-cinema-role], h1, h2, h3, h4, h5, h6') || el;
    const raw = anchor.dataset.cinemaRole;
    const role = ['title', 'subtitle', 'secondary', 'text'].includes(raw) ? raw : /^H[1-6]$/.test(anchor.tagName) ? 'title' : 'text';
    const style = getComputedStyle(el);
    const fill = el instanceof SVGElement ? style.fill : style.webkitTextFillColor || style.color;
    const rgba = /^rgba?\(/.test(fill) ? fill.match(/[\d.]+/g)?.map(Number) : null;
    const alpha = state.opacity * (rgba?.[3] ?? 1);
    if (alpha < .2 && !/text/.test(style.backgroundClip)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const lines = Array.from(range.getClientRects()).filter((r) => r.width > .5 && r.height > .5);
    if (!lines.length) continue;
    const row = groups.get(anchor) || {
      role, chars: 0, latin: true, lines: [],
      duration: Number(anchor.dataset.cinemaEnd) - Number(anchor.dataset.cinemaStart) || null,
    };
    row.chars += Array.from(text.replace(/\s/g, '')).length;
    if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(text)) row.latin = false;
    const { l, t, r, b } = state.clip;
    row.lines.push(...lines.map((box) => ({
      ...rect(box), color: rgba?.slice(0, 3) || null, alpha, px: parseFloat(style.fontSize),
      clipped: box.left < l - 1 || box.top < t - 1 || box.right > r + 1 || box.bottom > b + 1,
    })));
    groups.set(anchor, row);
  }
  for (const el of document.querySelectorAll('[data-cinema-role="subject"]')) {
    const bounds = el.getBoundingClientRect();
    if (visible(el) && bounds.width && bounds.height) groups.set(el, { role: 'subject', lines: [rect(bounds)] });
  }
  // 纯装饰画布可声明 data-cinema-canvas="art"。字形画布使用自身像素坐标明确登记矩形。
  let unknown=0;
  for (const canvas of document.querySelectorAll('canvas')) {
    if (!visible(canvas)||canvas.dataset.cinemaCanvas==='art') continue;
    const r=canvas.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const raw=canvas.dataset.cinemaBoxes;
    if (!raw) { unknown++; continue; }
    const items=JSON.parse(raw);
    if (!Array.isArray(items)||!items.length||items.length>500||!canvas.width||!canvas.height) throw new Error('画布矩形列表不合法');
    for (const item of items) {
      const {x,y,w,h,fontPx,role='text'}=item;
      if (!['title','subtitle','secondary','text'].includes(role)||![x,y,w,h,fontPx].every(Number.isFinite)||w<=0||h<=0||fontPx<=0) throw new Error('画布文字矩形异常');
      const sx=r.width/canvas.width,sy=r.height/canvas.height;
      groups.set(item,{role,chars:0,latin:false,duration:null,canvas:true,lines:[{x:r.left+x*sx,y:r.top+y*sy,w:w*sx,h:h*sy,px:fontPx*sy,alpha:1,color:null,clipped:x<0||y<0||x+w>canvas.width||y+h>canvas.height}]});
    }
  }
  if(unknown)groups.set(marker,{role:'unmeasured-canvas',count:unknown});
  const hide = document.createElement('style');
  hide.id = marker;
  hide.textContent = 'body,body *{-webkit-text-fill-color:transparent!important;-webkit-text-stroke-color:transparent!important;text-shadow:none!important}svg text,svg tspan{fill:transparent!important;stroke:transparent!important}';
  document.head.append(hide);
  return Array.from(groups.values());
}

const round = (value) => Math.round(value * 100) / 100;
const bounds = (lines) => {
  const x = Math.min(...lines.map((l) => l.x)), y = Math.min(...lines.map((l) => l.y));
  return { x, y, w: Math.max(...lines.map((l) => l.x + l.w)) - x, h: Math.max(...lines.map((l) => l.y + l.h)) - y };
};
const area = (r) => r.w * r.h;
function intersection(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 1 && h > 1 ? w * h : 0;
}
function linear(channel) {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
const luma = (r, g, b) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
function inspectColor(line, image, bg) {
  const { x, y, w, h, alpha, color } = line;
  if (!color || color.length !== 3 || !color.every(Number.isFinite)) return null;
  const step = Math.max(1, Math.floor(Math.sqrt(w * h / 15000)));
  const ratios = [];
  let ink = 0;
  for (let j = Math.max(0, Math.floor(y)); j < Math.min(bg.h, y + h); j += step) {
    for (let i = Math.max(0, Math.floor(x)); i < Math.min(bg.w, x + w); i += step) {
      const k = (j * bg.w + i) * 3;
      const back = [bg.rgb[k], bg.rgb[k + 1], bg.rgb[k + 2]];
      const foreground = back.map((v, c) => v + (color[c] - v) * alpha);
      const a = luma(...back), b = luma(...foreground);
      ratios.push((Math.max(a, b) + .05) / (Math.min(a, b) + .05));
      if (back.some((v, c) => Math.abs(image.rgb[k + c] - v) >= 6)) ink++;
    }
  }
  if (!ratios.length) return null;
  ratios.sort((a, b) => a - b);
  return { ratio: round(ratios[Math.floor(ratios.length * .25)]), ink };
}

export function analyzeLayout(groups, image, bg, safe, maxCps) {
  if (image.w !== bg.w || image.h !== bg.h) throw new Error('背景帧尺寸不匹配');
  const issues = [];
  const boxes = [];
  const add = (i, kind, label, advice, extra = {}) => issues.push({ box: i, kind, label, advice, ...extra });
  const names = { title: '标题', subtitle: '主字幕', secondary: '副字幕', text: '文字', subject: '主体' };
  for (const [i, group] of groups.entries()) {
    const { role, lines } = group;
    const box = bounds(lines);
    const { x: l, y: t } = box;
    const r = l + box.w, b = t + box.h;
    const target = names[role];
    const row = { role, x: round(l), y: round(t), w: round(box.w), h: round(box.h) };
    boxes.push(row);
    if (role === 'subject') {
      if (l < -1 || t < -1 || r > image.w + 1 || b > image.h + 1) {
        add(i, 'offscreen', '主体越出画面', '缩小主体或调整镜头焦点，将主体移回画面内');
      } else if (l < safe.left - 1 || t < safe.top - 1 || r > safe.right + 1 || b > safe.bottom + 1) {
        add(i, 'unsafe', '主体进入预留区', '按平台安全区调整主体位置与尺寸');
      }
      continue;
    }
    const margin = Math.max(4, Math.round(image.h / 180));
    const px = Math.max(...lines.map((line) => line.px));
    const count = lines.map((line) => line.y).sort((a, b) => a - b).reduce((ys, y) => {
      if (!ys.length || y - ys.at(-1) > px * .5) ys.push(y);
      return ys;
    }, []).length;
    const cap = Math.min(1, (safe.right - safe.left - margin) / Math.max(box.w, 1), (safe.bottom - safe.top - margin) / Math.max(box.h, 1));
    const dx = l < safe.left ? safe.left - l + margin : r > safe.right ? safe.right - r - margin : 0;
    const dy = t < safe.top ? safe.top - t + margin : b > safe.bottom ? safe.bottom - b - margin : 0;
    const position = [dx && (dx < 0 ? '左移' : '右移') + Math.ceil(Math.abs(dx)) + ' px', dy && (dy < 0 ? '上移' : '下移') + Math.ceil(Math.abs(dy)) + ' px'].filter(Boolean).join('，');
    const wrap = Math.max(1, Math.floor((group.chars / count) * Math.min(.85, cap)));
    const resize = `试用 ${Math.max(1, Math.floor(px * Math.min(.9, cap)))} px 字号，在约第 ${wrap} 字的语义停顿处换行`;
    row.lines = count;
    row.fontPx = round(px);
    if (l < -1 || t < -1 || r > image.w + 1 || b > image.h + 1) {
      add(i, 'offscreen', target + '越出画面', cap < 1 ? resize : position || '移回画面内');
    } else if (l < safe.left - 1 || t < safe.top - 1 || r > safe.right + 1 || b > safe.bottom + 1) {
      add(i, 'unsafe', target + '进入预留区', cap < 1 ? resize : position);
    }
    if (lines.some((line) => line.clipped)) add(i, 'clipped', target + '被容器裁切', '检查容器高度和 overflow，' + resize);
    if (['subtitle', 'secondary'].includes(role) && count > 2) add(i, 'wrap', target + '超过两行', '优先拆分字幕，' + resize);
    const colors = lines.map((line) => inspectColor(line, image, bg)).filter(Boolean);
    if (colors.length) {
      row.contrast = Math.min(...colors.map((c) => c.ratio));
      if (row.contrast < 3) add(i, 'contrast', target + '对比度偏低', '调整文字亮度，增加底色或描边，复查实际画面', { contrast: row.contrast });
      else if (colors.every((sample) => sample.ink === 0)) add(i, 'obscured', target + '可能被覆盖', '检查上层不透明图层、蒙版和叠放顺序');
    } else if (intersection(box, { x: 0, y: 0, w: image.w, h: image.h })) {
      add(i, 'color-unknown', target + '颜色无法测量', '渐变或特殊填充需要人工复核');
    }
    if (group.duration > 0 && ['subtitle', 'secondary'].includes(role)) {
      const limit = maxCps ?? (group.latin ? 20 : 12);
      row.cps = round(group.chars / group.duration);
      if (row.cps > limit) add(i, 'speed', target + '阅读过快', `精简文字或将本句延长到至少 ${Math.ceil(group.chars / limit * 10) / 10} 秒`, { cps: row.cps, limit });
    }
  }
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      const a = groups[i], b = groups[j];
      if (a.role === 'subject' && b.role === 'subject') continue;
      if (!intersection(boxes[i], boxes[j])) continue;
      if (!a.lines.some((x) => b.lines.some((y) => intersection(x, y) > .12 * Math.min(area(x), area(y))))) continue;
      const above = Math.ceil(boxes[j].y + boxes[j].h - boxes[i].y + 6);
      const below = Math.ceil(boxes[i].y + boxes[i].h - boxes[j].y + 6);
      const advice = boxes[j].y - above >= safe.top ? `将${names[b.role]}上移 ${above} px` :
        boxes[j].y + boxes[j].h + below <= safe.bottom ? `将${names[b.role]}下移 ${below} px` : '分开排布或错开出现时间';
      add(i, 'overlap', names[a.role] + '与' + names[b.role] + '重叠', advice, { other: j });
    }
  }
  return { boxes, issues };
}

function annotate(image, safe, frame, result, out, tools) {
  const { w, h, rgb } = image;
  const shade = (x, y, width, height) => {
    if (width > 0 && height > 0) tools.blendRect(rgb, w, h, x, y, width, height, [214, 126, 36], .28);
  };
  shade(0, 0, w, safe.top);
  shade(0, safe.bottom, w, h - safe.bottom);
  shade(0, safe.top, safe.left, safe.bottom - safe.top);
  shade(safe.right, safe.top, w - safe.right, safe.bottom - safe.top);
  tools.drawRectStrokeRgb(rgb, w, h, safe.left, safe.top, safe.right - safe.left, safe.bottom - safe.top, [255, 195, 83]);
  const scale = Math.max(1, Math.round(Math.min(w, h) / 525));
  const occupied = [{ x: 0, y: 0, w: 66 * scale, h: 18 * scale }];
  const problems = new Set(result.issues.flatMap((issue) => [issue.box, issue.other]));
  result.boxes.forEach(({ x, y, w: bw, h: bh }, index) => {
    const left = Math.max(0, Math.round(x));
    const top = Math.max(0, Math.round(y));
    const right = Math.min(w, Math.ceil(x + bw));
    const bottom = Math.min(h, Math.ceil(y + bh));
    if (right <= left || bottom <= top) return;
    const color = problems.has(index) ? [255, 80, 79] : [69, 232, 185];
    tools.drawRectStrokeRgb(rgb, w, h, left, top, right - left, bottom - top, color, scale + 1);
    if (problems.has(index)) {
      const label = String(index + 1);
      const width = (6 * label.length + 10) * scale;
      const height = 16 * scale;
      const spots = [[left, top - height], [right - width, top - height], [left, bottom + 2], [right - width, bottom + 2]];
      for (const [x, y] of spots) {
        const slot = { x: Math.max(0, Math.min(w - width, x)), y: Math.max(0, Math.min(h - height, y)), w: width, h: height };
        if (occupied.some((item) => intersection(item, slot))) continue;
        occupied.push(slot);
        tools.drawBadge(rgb, w, h, slot.x, slot.y, label, scale);
        break;
      }
    }
  });
  tools.drawBadge(rgb, w, h, 3, 3, 'F' + frame, scale);
  tools.encodePngRgb(rgb, w, h, out);
}

function checkedManifest(project, comp, entry, tmp, flags) {
  const manifest = path.join(tmp, 'layout-source.json');
  const runner = path.join(path.dirname(fileURLToPath(import.meta.url)), 'qa-gate-runner.mjs');
  const args = [runner, 'manifest', comp, '--project', project, '--entry', entry, '--out', manifest];
  for (const key of ['props', 'show-credit']) if (flags[key] !== undefined) args.push('--' + key, String(flags[key]));
  const proc = spawnSync(process.execPath, args, { windowsHide: true, timeout: 120000 });
  if (proc.status !== 0) throw new Error('未能读取排版检查对应的工程清单，请核对合成、入口和 props');
  return JSON.parse(fs.readFileSync(manifest, 'utf8'));
}
const keys = ['compId', 'entryHash', 'assetHash', 'propsHash', 'width', 'height', 'fps', 'durationInFrames'];
const schema = 'cinema-layout/1';

export function prepareLayout({ flags, layoutFile, guard }) {
  const strict = flags['layout-strict'] === true;
  const platform = flags.platform ?? 'auto';
  safeArea(platform, 100, 100);
  const raw = flags['max-cps'];
  if (raw !== undefined && (typeof raw !== 'string' || !/^\d+(?:\.\d+)?$/.test(raw) || !(Number(raw) > 0 && Number(raw) <= 1000))) {
    throw new Error('--max-cps 必须为 (0, 1000] 的数字');
  }
  const limit = raw === undefined ? null : Number(raw);
  const dir = path.dirname(layoutFile);
  let tmp, read, manifest;
  function write(report) {
    guard(layoutFile);
    if (fs.existsSync(layoutFile)) {
      let previous;
      try { previous = JSON.parse(fs.readFileSync(layoutFile, 'utf8')); }
      catch { throw new Error('原有 layout_report.json 格式不明，拒绝覆盖'); }
      if (previous?.schema !== schema) throw new Error('原有 layout_report.json 不属于排版检查，拒绝覆盖');
    }
    const pending = path.join(tmp, 'layout-pending.json');
    fs.writeFileSync(pending, JSON.stringify({ schema, ...report }, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(pending, layoutFile);
  }
  return {
    file: layoutFile,
    load(project, comp, entry, tmpDir) {
      tmp = tmpDir;
      write({ status: 'incomplete', pass: false });
      read = () => checkedManifest(project, comp, entry, tmp, flags);
      manifest = read();
    },
    async inspect(renderer, targets, tools) {
      const comp = renderer.composition;
      if (comp.id !== manifest.compId || ['width', 'height', 'durationInFrames', 'fps'].some((k) => comp[k] !== manifest[k])) {
        throw new Error('合成实际尺寸、帧率或帧数与时间线不匹配，无法可靠定位排版问题');
      }
      const source = Object.fromEntries(keys.map((k) => [k, manifest[k]]));
      // 3:4 信息流和 9:16 短视频分别使用多平台导出器的默认预留区。显式指定的平台始终优先。
      const standard=comp.id==='MainComposition-Feed'&&comp.width===1080&&comp.height===1440?'generic':
        comp.id==='MainComposition-Vertical'&&comp.width===1080&&comp.height===1920?'douyin':platform;
      const safe = safeArea(platform==='auto'?standard:platform, comp.width, comp.height);
      const frames = new Set(targets);
      if (!flags.frames) {
        for (const row of [...manifest.scenes, ...manifest.cues]) {
          const f = Math.floor((row.startSec + row.endSec) * .5 * comp.fps);
          frames.add(Math.min(comp.durationInFrames - 1, Math.max(0, f)));
        }
      }
      const samples = Array.from(frames).sort((a, b) => a - b);
      if (!samples.length) throw new Error('未选中排版抽检帧');
      const marker = 'cinema-' + crypto.randomUUID();
      const report = { source, safe, strict, maxCps: limit, frames: [], measuredText: 0, issues: [] };
      const folder = fs.mkdtempSync(path.join(dir, 'layout-'));
      const file = path.join(tmp, 'layout-original.png');
      const background = path.join(tmp, 'layout-background.png');
      await tools.renderFramesInSinglePersistentPage({
        ...renderer, frames: samples, outPaths: samples.map(() => file),
        async inspectFrame({ frame, capture, evaluate }) {
          let groups;
          try {
            groups = await evaluate(readPage, marker);
            if (!Array.isArray(groups)) throw new Error('浏览器未返回排版测量结果');
            await capture(background);
          } finally {
            await evaluate((key) => { document.getElementById(key)?.remove(); }, marker);
          }
          const image = tools.decodePngRgb(file);
          if (image.w !== comp.width || image.h !== comp.height) throw new Error('抽检画面尺寸异常');
          const unknown=groups.find(g=>g.role==='unmeasured-canvas')?.count??0;
          const measured=groups.filter(g=>g.role!=='unmeasured-canvas');
          const result = analyzeLayout(measured, image, tools.decodePngRgb(background), safe, limit);
          const textCount=measured.filter(g=>g.role!=='subject').length;
          if (unknown && !textCount) report.issues.push({frame,kind:'canvas-unverified',label:'画布文字未测量',advice:'请登记 data-cinema-boxes 或核实无文字后标记为 art'});
          report.measuredText += result.boxes.filter((row) => row.role !== 'subject').length;
          const png = path.join(folder, 'f' + frame + '.png');
          guard(png);
          annotate(image, safe, frame, result, png, tools);
          const sha256 = tools.computeFileSha256(png);
          tools.recordVerifiedOutput(png, sha256, 'layout');
          report.frames.push({ frame, textCount, unknownCanvases:unknown, registeredText:measured.filter(g=>g.canvas).length,
            boxes: result.boxes.map((box, i) => ({ number: i + 1, ...box })),
            image: path.basename(folder) + '/' + path.basename(png), sha256 });
          report.issues.push(...result.issues.map(({ box, other, ...issue }) => ({
            frame, box: box + 1, ...(other !== undefined && { other: other + 1 }), ...issue,
          })));
          fs.unlinkSync(file);
          fs.unlinkSync(background);
        },
      });
      if (tools.errors.length || report.frames.length !== samples.length) throw new Error('浏览器报告异常或排版抽检帧不全');
      const final = read();
      if (keys.some((k) => source[k] !== final[k])) throw new Error('排版抽检期间工程已变更，请重试');
      report.status = !report.measuredText ? 'unverified' : report.issues.length ? 'attention' : 'clear';
      report.pass = !strict || report.status === 'clear';
      write(report);
      const summary = { status: report.status, pass: report.pass, strict, frames: report.frames.length,
        measuredText: report.measuredText, issues: report.issues.length, report: path.basename(layoutFile) };
      console.log(`LAYOUT_AUDIT=${summary.status} frames=${summary.frames} text=${summary.measuredText} issues=${summary.issues} report=${summary.report}`);
      return summary;
    },
  };
}
