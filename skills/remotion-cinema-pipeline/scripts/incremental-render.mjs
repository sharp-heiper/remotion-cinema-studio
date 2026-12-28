// 智能分段复用。对无法界定影响范围的工程退回整份输入签名，绝不借用手动修补的缓存。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const indexPath = 'src/data/cinema-deps.json';
const timelinePath = 'src/data/timeline.ts';
const choicePath = 'src/data/projectChoices.ts';
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const number = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const read = (file) => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
const keysOnly = (value, allowed) => object(value) && Object.keys(value).every((key) => allowed.includes(key));
const norm = (name) => process.platform === 'win32' ? name.toLowerCase() : name;
const sort = (list) => [...list].sort((a, b) => a[0] < b[0] ? -1 : a[0] === b[0] ? 0 : 1);

function requireScope(condition, code = 'invalid-contract') {
  if (!condition) throw new Error(code);
}
const explanations = {
  'no-contract': '未声明镜头依赖，按整片输入校验',
  'unknown-input': '动态依赖或外部输入无法可靠划分',
  'template-changed': '模板结构已改动，需确认镜头边界',
  'invalid-contract': '镜头依赖声明或时间区间无效',
  'invalid-choices': 'Studio 选择记录与工程不一致',
  'no-compiler': '缺少项目 TypeScript，无法静态确认依赖',
  'no-cache': '没有可核验的智能缓存',
  'cache-reset': '按要求清除或重建缓存',
  'manual-or-incomplete': '旧缓存来自其他模式或未完整通过验证',
  'media-changed': '分片缺失或文件摘要不匹配',
  'shared-source': '公共组件、配置或未分配素材变化',
  'shared-props': '全局参数变化',
  'render-settings': '画幅、时间轴、渲染器或编码参数变化',
  'scene-content': '镜头标题、内容或画面参数变化',
  'scene-props': '镜头样式、变体或节奏变化',
  'scene-source': '镜头源码或局部引用变化',
  'scene-asset': '镜头素材变化',
  'transition': '相邻镜头变化影响转场或叠画',
  'text-window': '仅文字变化，构图不变，更新标题可见帧',
  'overlap-window': '前镜变化，仅更新进入本段的叠画帧',
  'credit': '尾屏使用的末幕主题或署名变化',
  'unchanged': '输入与分片校验均一致',
};

function literal(ts, node) {
  if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) ||
      [ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)) return true;
  if (ts.isArrayLiteralExpression(node)) return node.elements.every((el) => literal(ts, el));
  if (ts.isObjectLiteralExpression(node)) return node.properties.every((el) => ts.isPropertyAssignment(el) &&
    !ts.isComputedPropertyName(el.name) && (literal(ts, el.initializer) ||
      (el.name.text === 'endSec' && ts.isIdentifier(el.initializer) && el.initializer.text === 'CONTENT_DURATION_SEC')));
  if (ts.isPrefixUnaryExpression(node)) return [ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken].includes(node.operator) && ts.isNumericLiteral(node.operand);
  return false;
}

// 仅消去可证明为静态数据的 SCENES；其他定义（包括字幕）仍作为公共源文件参与指纹。
function timelineRemainder(ts, file, bundleInput) {
  const text = read(file);
  const source = ts.createSourceFile('timeline.ts', text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) return null;
  // 脚手架最后一幕引用这个常量。只允许顶层静态数值，声明本身仍参与公共摘要。
  if (!source.statements.some((st) => ts.isVariableStatement(st) && (st.declarationList.flags & ts.NodeFlags.Const) &&
    st.declarationList.declarations.some((d) => d.name.getText(source) === 'CONTENT_DURATION_SEC' &&
      d.initializer && ts.isNumericLiteral(d.initializer)))) return null;
  const declarations = source.statements.filter((st) => ts.isVariableStatement(st))
    .flatMap((st) => [...st.declarationList.declarations]).filter((d) => d.name.getText(source) === 'SCENES');
  const n = declarations[0]?.initializer;
  if (declarations.length !== 1 || !n || !ts.isArrayLiteralExpression(n) || !literal(ts, n)) return null;
  // 含派生表达式的时间线不能绕过打包器。只让字面量场景通过运行时参数注入。
  if (bundleInput) bundleInput.staticData=source.statements.every((st) =>
    ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st) || (ts.isExportDeclaration(st) && st.isTypeOnly) ||
    (ts.isImportDeclaration(st) && st.importClause?.isTypeOnly) ||
    (ts.isVariableStatement(st) && (st.declarationList.flags & ts.NodeFlags.Const) &&
      st.declarationList.declarations.every((d) => d.initializer && literal(ts,d.initializer))));
  return sha([text.slice(0, n.getStart(source)), text.slice(n.end)]);
}

function scopedGraph(opts, config, ts, files, groups) {
  const { projectDir: root, extractRelativeImportSpecs, resolveRelativeImportTarget } = opts;
  const full = (file) => path.resolve(root, file);
  const lookup = new Map([...files.keys()].map((name) => [norm(name), name]));
  const find = (file, prefix) => {
    requireScope(typeof file === 'string' && file.startsWith(prefix) && !/[\\:#?\x00-\x1f]/.test(file) &&
      !file.split('/').some((p) => ['', '..', '.'].includes(p)), 'unknown-input');
    const key = lookup.get(norm(file));
    requireScope(key && fs.lstatSync(full(key)).isFile(), 'unknown-input');
    return key;
  };
  const owners = new Map();
  const explicit = new Set();
  const visit = (id, key, type) => {
    const set = owners.get(key) || new Set();
    if (set.has(id)) return;
    set.add(id);
    owners.set(key, set);
    requireScope(![indexPath, choicePath, timelinePath, opts.manifest.entry].includes(key) &&
      !/^src\/(?:Root\.|MainComposition\.|engine\/|components\/FontLoader\.)/i.test(key), 'unknown-input');
    if (type === 'asset') return;
    requireScope(/\.(?:[cm]?[jt]sx?|json)$/i.test(key), 'unknown-input');
    if (key.endsWith('.json')) return;
    const text = read(full(key));
    const source = ts.createSourceFile(key, text, ts.ScriptTarget.Latest, true);
    requireScope(!source.parseDiagnostics.length, 'unknown-input');
    const references = new Set(extractRelativeImportSpecs(full(key), text));
    const scan = (node) => {
      if (ts.isCallExpression(node)) {
        const expr = node.expression.getText(source);
        if (/(?:^|\.)(?:staticFile|require|import)$/.test(expr)) {
          const arg = node.arguments[0];
          requireScope(arg && ts.isStringLiteralLike(arg), 'unknown-input');
          if (/(?:^|\.)staticFile$/.test(expr)) visit(id, find('public/' + arg.text.replace(/^\/+/, ''), 'public/'), 'asset');
          else if (arg.text.startsWith('.')) references.add(arg.text);
        }
        if (/(?:^|\.)(?:fetch|getStaticFiles|readFileSync|glob|context)$/.test(expr)) requireScope(false, 'unknown-input');
      }
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const spec = node.moduleSpecifier;
        if (spec && ts.isStringLiteralLike(spec) && spec.text.startsWith('.')) references.add(spec.text);
      }
      ts.forEachChild(node, scan);
    };
    scan(source);
    for (const spec of references) {
      const target = resolveRelativeImportTarget(full(key), spec, [root]);
      requireScope(typeof target === 'string', 'unknown-input');
      const rel = path.relative(root, target).split(path.sep).join('/');
      if (rel.startsWith('src/engine/')) continue; // 引擎始终进入公共摘要。
      visit(id, find(rel, 'src/'), 'source');
    }
  };
  for (const [id, spec] of Object.entries(config.scenes ?? {})) {
    requireScope(groups.has(id) && keysOnly(spec, ['sources', 'assets']));
    for (const kind of ['sources', 'assets']) {
      const refs = spec[kind] ?? [];
      requireScope(Array.isArray(refs));
      for (const name of refs) {
        const isAsset = kind === 'assets';
        const file = find(name, isAsset ? 'public/' : 'src/');
        explicit.add(file);
        visit(id, file, isAsset ? 'asset' : 'source');
      }
    }
  }
  // 内置镜头图片由模板按 scene.visual 读取。图片被多幕使用时同时标记所有使用者。
  for (const scene of opts.manifest.scenes) {
    if (!scene.visual) continue;
    const src = typeof scene.visual === 'string' ? scene.visual : scene.visual.src;
    requireScope(typeof src === 'string' && !/^fonts\//i.test(src), 'unknown-input');
    const key = find('public/' + src, 'public/');
    explicit.add(key);
    visit(scene.id, key, 'asset');
  }
  for (const [file, ids] of owners) {
    const field = file.startsWith('public/') ? 'assets' : 'sources';
    // 传递依赖还可能被公共代码使用。仅显式声明为镜头专属的文件可脱离公共摘要。
    if (ids.size > 1 || !explicit.has(file)) continue;
    const id = [...ids][0];
    groups.get(id)[field].push([file, files.get(file)]);
    files.delete(file);
  }
}

function scope(opts, groups) {
  const { manifest: m, projectDir, inputHashes, overlap, savedChoices, isManagedProjectChoicesTs } = opts;
  const files = new Map(inputHashes);
  requireScope(files.has(indexPath), 'no-contract');
  const config = JSON.parse(read(path.join(projectDir, indexPath)));
  requireScope(keysOnly(config, ['schema', 'mode', 'template', 'scenes', 'overlap','framePolicy']) && config.schema === 1 &&
    ['scaffold', 'declared'].includes(config.mode) && object(config.scenes ?? {}));
  requireScope(inputHashes.length === files.size && [...files.keys()].every((name) =>
    !path.isAbsolute(name) && !name.startsWith('../')), 'unknown-input');
  const scenes = m.scenes;
  requireScope(scenes.length > 0 && scenes.every((s, i) => typeof s.id === 'string' && s.id && s.id !== 'credit' &&
    number(s.startSec) && number(s.endSec) && s.endSec > s.startSec && Math.abs(s.startSec - (i ? scenes[i - 1].endSec : 0)) < .0001));
  requireScope(Math.abs(scenes.at(-1).endSec - m.contentDurationSec) < .0001);
  const isStock = config.mode === 'scaffold';
  if (isStock) {
    const template = config.template;
    requireScope(m.entry === 'src/index.ts' && object(template) && Object.keys(config.scenes ?? {}).length === 0 &&
      ['src/index.ts','src/Root.tsx','src/MainComposition.tsx','src/components/FontLoader.tsx','src/engine/TimelineSync.ts',
        'src/engine/CinemaTransitions.tsx','src/engine/CinemaComposition.tsx','src/engine/CinemaTypography.tsx']
        .every((file) => Object.hasOwn(template, file)) &&
      Object.entries(template).every(([file, hash]) => typeof hash === 'string' && files.get(file) === hash), 'template-changed');
  } else {
    requireScope(keysOnly(config.overlap, ['beforeSec', 'afterSec']) &&
      number(config.overlap.beforeSec) && number(config.overlap.afterSec));
  }
  let ts;
  try { ts = createRequire(path.resolve(projectDir, 'package.json'))('typescript'); }
  catch { throw new Error('no-compiler'); }
  requireScope(!isStock || files.has(choicePath), 'invalid-choices');
  if (files.has(choicePath)) {
    const bytes = fs.readFileSync(path.join(projectDir, choicePath));
    const match = bytes.toString('utf8').match(/SAVED_CHOICE_PROPS[^=]*=\s*([\s\S]*?)(?: as Partial<MainCompositionProps>)?;\s*$/);
    requireScope(isManagedProjectChoicesTs(bytes) && match && sha(JSON.parse(match[1])) === sha(savedChoices?.current ?? {}), 'invalid-choices');
    files.delete(choicePath);
  }
  const rest = timelineRemainder(ts, path.join(projectDir, timelinePath),opts.bundleInput);
  requireScope(rest, 'unknown-input');
  files.set(timelinePath, rest);
  // 局部素材也必须进入打包指纹，算完指纹再拆分镜头依赖。
  const bundleFiles = opts.bundleInput && isStock && opts.bundleInput.staticData ? sha(sort(files)) : null;
  scopedGraph(opts, config, ts, files, groups);
  const before = isStock ? .50 : Math.max(overlap.seamHalfSec, config.overlap.beforeSec);
  const after = isStock ? 1 : Math.max(overlap.seamHalfSec, overlap.outOverlapSec, config.overlap.afterSec);
  requireScope(number(before) && number(after), 'invalid-contract');
  const props = m.effectiveProps;
  const { sceneVariants = {}, sceneOverrides = {}, creditText, ...globalProps } = props;
  requireScope(object(sceneVariants) && object(sceneOverrides));
  requireScope([...Object.keys(sceneVariants), ...Object.keys(sceneOverrides)]
    .every((key) => key === '__global' || groups.has(key)));
  // 标准模板已将坐标解析到 scene.visual，锁定状态与建议来源不参与像素计算。
  const style = (id) => {
    const value=sceneOverrides[id];
    if (!isStock || !value?.frameFocus) return value;
    const {frameFocus,...rest}=value;
    return Object.keys(rest).length ? rest : undefined;
  };
  for (const scene of scenes) {
    const row = groups.get(scene.id);
    // 首次锁定默认中心时，字符串路径与显式 (.5,.5) 表示相同的画面。
    let visible=scene;
    if (isStock && scene.visual) {
      const image=typeof scene.visual==='string'?{src:scene.visual}:scene.visual;
      visible={...scene,visual:{...image,src:image.src,focusX:image.focusX??.5,focusY:image.focusY??.5}};
    }
    row.content = sha(visible);
    row.props = sha([style(scene.id), sceneVariants[scene.id]]);
    const { title, subtitle, eyebrow, ...geometry } = visible;
    // 同位置替换汉字不会改变构图器的字宽分类。其他文字变更按可能引起重排处理。
    const mask = (s) => typeof s === 'string' ? s.replace(/[\u3400-\u9fff]/g,'字') : s;
    row.shape = scene.endSec - scene.startSec < .05 ? row.content : sha([geometry,mask(title),mask(subtitle),mask(eyebrow)]);
    row.timing = sha([scene.startSec,scene.endSec]);
  }
  if (groups.has('credit')) {
    const last = scenes.at(-1).id;
    const row = groups.get('credit');
    // 尾屏淡入时底色跟随首幕，主题和字体来自末幕。
    row.content = sha([creditText, m.contentDurationSec, groups.get(scenes[0].id).props,
      groups.get(last).props, sceneOverrides.credit, sceneVariants.credit]);
    row.props = sha(null);
  }
  let policy = null;
  if (opts.flags.precise && isStock && !props.cinemaBoard) {
    const main = read(path.join(projectDir,'src/MainComposition.tsx'));
    const expected = main.includes('<MotionStudy ') ? 'light-1' : 'cinema-1';
    if (config.framePolicy === expected && main.includes('<CinemaFrameProvider scene=')) policy = expected;
  }
  if (bundleFiles && Object.hasOwn(config.template,'remotion.config.ts') &&
      ![...files.keys()].some((name)=>/^remotion\.config\.(cjs|js|mjs)$/.test(name)) &&
      read(path.join(projectDir,'src/Root.tsx')).includes('input.__cinemaInput ?? input') &&
      read(path.join(projectDir,'src/MainComposition.tsx')).includes('cinemaScenes: SCENES = DEFAULT_SCENES')) {
    opts.bundleInput.key=sha([m.version,m.entryHash,bundleFiles]);
  }
  return { policy, shared: sha(sort(files)), globals: sha([globalProps, sceneOverrides.__global, sceneVariants.__global, m.cues,
    scenes.some((s) => !!s.visual)]),
    before, after, mode: config.mode };
}

const matches = (a, b) => a !== null && a !== undefined && a === b;
const method = 'cinema-smart/2';

// 只对原版轻量模板的等宽汉字替换收窄到 CinemaTitle 的时间窗。
// 区间为闭区间。首末边界向外取整，避免小数帧率或淡入淡出丢帧。
function textRange(m, i, seg) {
  const scene = m.scenes[i];
  const styles = m.effectiveProps.sceneOverrides ?? {};
  const style = { ...styles.__global,...styles[scene.id] };
  const pace = (v,base) => number(v) && v > 0 ? Math.min(4,Math.max(.25,v)) : base;
  const element = pace(style.elementPace,pace(style.paceMultiplier,1));
  const duration = Math.max(.05, scene.endSec - scene.startSec);
  const pad = Math.min(.12,duration * .22);
  const start = scene.startSec + Math.min(duration * .25,pad / element);
  const end = Math.max(start + .03,scene.endSec - pad);
  const startFrame = Math.max(seg.startFrame,Math.floor(start * m.fps));
  const endFrame = Math.min(seg.endFrame,Math.ceil(end * m.fps) - 1);
  return {startFrame,endFrame};
}

function windowFor(m, j, plan, layout) {
  const seg = plan[j];
  if (layout.mode !== 'scaffold' || seg.id === 'credit') {
    return [seg.startFrame / m.fps - layout.before, (seg.endFrame + 1) / m.fps + layout.after];
  }
  const sc = m.scenes[j], next = m.scenes[j+1];
  // CinemaShot 在前一个画面下方延留 max(outDur,nextInDur)，可能跨过极短镜头。
  const linger = next ? Math.max(Math.min(.85,.35 * Math.max(.05,sc.endSec - sc.startSec)),
    Math.min(3.4,.35 * Math.max(.05,next.endSec - next.startSec))) : 0;
  return [sc.startSec - layout.before,sc.endSec + linger];
}

export function prepareIncremental(opts) {
  const { manifest: m, renderCacheKey, rawPlan, prevState, flags, inputHashes } = opts;
  const groups = new Map(rawPlan.map(({ id }) => [id, { sources: [], assets: [] }]));
  if (groups.size !== rawPlan.length || rawPlan.some(({ id }) => !id || id === '__global' || typeof id !== 'string' ||
      Object.hasOwn(Object.prototype, id))) throw new Error('智能分段需要唯一、非空的镜头 ID');
  const { propsJson, ...settings } = renderCacheKey;
  const spec = sha([method, m.version, settings, m.width, m.height, m.fps, m.durationInFrames, m.showCredit,
    rawPlan.map((seg) => [seg.id, seg.startFrame, seg.endFrame])]);
  const prior = prevState.incremental?.method === method ? prevState.incremental : null;
  let layout, fallback = null;
  try {
    layout = scope(opts, groups);
  } catch (err) {
    fallback = Object.hasOwn(explanations, err.message) ? err.message : 'unknown-input';
    layout = { shared: sha(inputHashes), globals: sha([m.effectiveProps, propsJson, m.scenes, m.cues]), mode: 'full', before: 0, after: 0 };
  }
  const snapshot = { method, spec, ...layout, fallback, rows: [] };
  if (flags.precise && !layout.policy && !fallback) console.warn('[智能计划] 当前模板无法确认帧区间，按完整镜头校验');
  const fullReason = flags['clean-cache'] || flags['force-rebuild'] ? 'cache-reset' :
    !prior ? (Object.keys(prevState).length ? 'manual-or-incomplete' : 'no-cache') :
    !matches(prior.spec, spec) ? 'render-settings' :
    fallback && (!['no-contract','template-changed','no-compiler'].includes(fallback) ||
      !matches(layout.shared, prior.shared) || !matches(layout.globals, prior.globals)) ? fallback :
    prior.mode !== layout.mode || prior.policy !== layout.policy || !matches(prior.shared, layout.shared) ? 'shared-source' :
    !matches(prior.globals, layout.globals) ? 'shared-props' : null;
  rawPlan.forEach((seg) => {
    const g = groups.get(seg.id);
    snapshot.rows.push({ id: seg.id, content: g.content ?? null, props: g.props ?? null,
      ...(layout.policy && seg.id !== 'credit' && { shape:g.shape, timing:g.timing }),
      sources: sha(sort(g.sources)), assets: sha(sort(g.assets)),
      sourceCount: g.sources.length, assetCount: g.assets.length });
  });
  const previous = new Map((Array.isArray(prior?.rows) ? prior.rows : []).filter(object).map((row) => [row.id, row]));
  for (let i = 0; i < rawPlan.length; i++) {
    const seg = rawPlan[i];
    const row = snapshot.rows[i];
    const start = seg.startFrame / m.fps, end = (seg.endFrame + 1) / m.fps;
    const contributors = [], priorContributors = [];
    let affectedEnd = seg.startFrame - 1, incomingChanged = false;
    for (let j = 0; j < rawPlan.length; j++) {
      if (j === i) continue;
      const neighbor = rawPlan[j];
      const [lo,hi] = windowFor(m,j,rawPlan,layout);
      if (layout.mode === 'scaffold' && neighbor.id === 'credit') continue;
      if (lo >= end || hi <= start) continue;
      const dependency = (r) => {
        if (!layout.policy || !r) return r;
        // 光学接缝在切点之前只读下幕的时间与样式，不读取文案和图片。
        if (j > i) return {id:r.id, timing:r.timing, props:r.props};
        if (layout.policy === 'light-1') return { ...r, content:r.shape };
        return r;
      };
      const current = dependency(snapshot.rows[j]), old = dependency(previous.get(neighbor.id));
      contributors.push(current);
      priorContributors.push(old);
      if (sha(old ?? null) !== sha(current)) {
        if (j > i) incomingChanged = true;
        else affectedEnd = Math.max(affectedEnd,Math.ceil(hi * m.fps) - 1);
      }
    }
    const old = previous.get(seg.id);
    const diff = (key) => old?.[key] !== row[key];
    seg.smartReason = fullReason || (!old ? 'no-cache' : diff('content') ? seg.id === 'credit' ? 'credit' : 'scene-content'
      : diff('props') ? 'scene-props' : diff('sources') ? 'scene-source' : diff('assets') ? 'scene-asset'
        : incomingChanged || affectedEnd >= seg.startFrame ? 'transition' : null);
    seg.signature = sha([method, spec, layout, row, contributors]);
    if (layout.policy && !fullReason && old && !incomingChanged && seg.id !== 'credit' &&
        sha([method,spec,layout,old,priorContributors]) === prevState.segments?.[seg.id]?.signature) {
      let range;
      if (seg.smartReason === 'scene-content' && layout.policy === 'light-1' && !diff('shape') &&
          !diff('props') && !diff('assets') && !diff('sources') && affectedEnd < seg.startFrame) {
        range = textRange(m,i,seg);
      } else if (seg.smartReason === 'transition' && affectedEnd >= seg.startFrame) {
        range = { startFrame:seg.startFrame,endFrame:affectedEnd };
      }
      if (range && range.startFrame <= range.endFrame && range.endFrame <= seg.endFrame &&
          range.endFrame - range.startFrame + 1 < seg.frameCount) seg.preciseRange = range;
    }
    seg.smartInputs = { sources: row.sourceCount, assets: row.assetCount, overlap: contributors.map((r) => r.id) };
    if (fullReason) seg.forceRebuild = true;
  }
  return snapshot;
}

export function describeIncremental(plan, state, snapshot, workers, fps, bundle) {
  const previous = (seg) => state.segments?.[seg.id];
  const data = plan.filter((s) => number(previous(s)?.renderMs) && previous(s).renderMs > 0 && previous(s).frameCount > 0);
  const unit = data.length ? data.reduce((t, s) => t + previous(s).renderMs, 0) / data.reduce((t, s) => t + previous(s).frameCount, 0) : 1000 / fps;
  const tasks = plan.map((seg) => {
    const reuse = seg.action === 'REUSED';
    const reason = reuse ? 'unchanged' : seg.smartReason || (previous(seg)?.signature === seg.signature ? 'media-changed' : 'no-cache');
    const last = previous(seg);
    const renderFrames = reuse ? 0 : seg.preciseRange ? seg.preciseRange.endFrame - seg.preciseRange.startFrame + 1 : seg.frameCount;
    const cost = number(last?.renderMs) && last.renderMs > 0 && last.frameCount === seg.frameCount ? last.renderMs : seg.frameCount * unit;
    return { id: seg.id, action: seg.action, reason, message: explanations[reason], frames: seg.frameCount,
      startFrame: seg.startFrame, endFrame: seg.endFrame, renderFrames,
      ...(seg.preciseRange && {range:seg.preciseRange}), estimatedMs: Math.max(1, Math.round(cost)), inputs: seg.smartInputs };
  });
  const span = (list, partial = false) => {
    const lanes = Array(Math.max(1, workers)).fill(0);
    for (const task of list) lanes[lanes.indexOf(Math.min(...lanes))] +=
      Math.ceil(task.estimatedMs * (partial ? task.renderFrames / task.frames : 1));
    return Math.max(...lanes);
  };
  const pending = tasks.filter((x) => x.action !== 'REUSED');
  const frames = tasks.reduce((n, t) => n + t.frames, 0);
  const rendered = pending.reduce((n, t) => n + t.renderFrames, 0);
  const fullMs = span(tasks), pendingMs = span(pending,true);
  const report = {
    method, mode: snapshot.mode, framePolicy: snapshot.policy ?? null, fallback: snapshot.fallback, bundle, tasks, renderCount: pending.length,
    reusedCount: tasks.length - pending.length, frames, renderFrames: rendered, reusedFrames: frames - rendered,
    workSavedPct: Math.round((1 - rendered / frames) * 1000) / 10, fullMs, pendingMs,
    estimatedSavedPct: Math.round((1 - pendingMs / fullMs) * 1000) / 10,
    estimateBasis: data.length ? 'previous-render' : 'real-time-reference', workers,
  };
  if (snapshot.fallback) console.warn('[智能计划] ' + explanations[snapshot.fallback]);
  if (bundle) console.log('[打包计划] ' + bundle.message);
  for (const t of tasks) {
    const text = t.range ? `第 ${t.range.startFrame}–${t.range.endFrame} 帧（${t.renderFrames}/${t.frames}）` : `${t.frames} 帧`;
    console.log(`[${t.action === 'REUSED' ? '复用' : '重渲'}] ${t.id} · ${t.message} · ${text}`);
  }
  const basis = data.length ? '历史渲染耗时' : '无历史数据，按 1 倍片长作参考';
  console.log(`[预计] ${(pendingMs / 1000).toFixed(1)} 秒，复用 ${report.workSavedPct}% 的帧，预计节省 ${report.estimatedSavedPct}% 渲染时间（${basis}，不含打包与拼接）`);
  console.log('SMART_PLAN_JSON=' + JSON.stringify(report));
  return report;
}
