// 仅复用已完整交付批次的本地资源包。缓存目录不是新工程的依赖来源。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const schema = 'cinema-bundle/1';
const sha = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const explanations = {
  verified:'输入、工具版本和资源包逐文件摘要一致',
  cold:'尚无可验证的打包产物',
  incomplete:'上一批次未完整交付',
  source:'源码、依赖、配置或公共素材变化',
  output:'资源包缺失、增加文件或内容变化',
  policy:'模板或动态数据无法静态核对',
  forced:'要求重新生成缓存',
  disabled:'已关闭预打包',
  idle:'全部分片已复用，无需打包',
};

function installation(projectDir, digest) {
  // 版本约束不能说明本机实际解析到了哪个依赖。额外检查运行时入口和安装元数据。
  const req = createRequire(path.join(projectDir,'package.json'));
  const cli = createRequire(req.resolve('@remotion/cli/package.json'));
  const details=[];
  for (const name of ['remotion','react','react-dom','@remotion/cli','@remotion/renderer','@remotion/bundler']) {
    const resolve = name==='@remotion/renderer'||name==='@remotion/bundler' ? cli.resolve : req.resolve;
    const entry=resolve(name), pkg=resolve(name+'/package.json');
    details.push([name,digest(pkg),digest(entry)]);
  }
  const three=path.join(projectDir,'node_modules','three','package.json');
  if (fs.existsSync(three)) details.push(['three',digest(three),digest(req.resolve('three'))]);
  // 只记摘要，不落盘本机目录和进程变量原文。
  const env=Object.keys(process.env).filter((k)=>k==='NODE_ENV' || k.startsWith('REMOTION_')).sort()
    .map((k)=>[k,process.env[k]]);
  const configs = fs.readdirSync(projectDir).filter((name)=>/^\.env(?:\.|$)|^(?:bun\.lockb?|npm-shrinkwrap\.json)$/.test(name))
    .sort().map((name)=>{
      const file=path.join(projectDir,name);
      if (!fs.lstatSync(file).isFile()) throw new Error('工程环境配置不是普通文件，无法可靠核对打包输入');
      return [name,digest(file)];
    });
  return sha([schema,process.platform,process.arch,process.version,env,configs,details]);
}

export function bundleEnvironment(projectDir,digest) {
  try { return installation(projectDir,digest); }
  catch (error) {
    if (['ENOENT','MODULE_NOT_FOUND','ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) return null;
    throw error;
  }
}

function inventory(root, digest) {
  if (!fs.existsSync(root)) return null;
  const rows=[];
  function walk(dir, rel) {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('资源包内含联接，拒绝覆盖，请选择新的分段目录');
    for (const name of fs.readdirSync(dir).sort()) {
      const item=path.join(dir,name), key=rel+name;
      const info=fs.lstatSync(item);
      if (info.isDirectory()) walk(item,key+'/');
      else if (info.isFile() && info.nlink===1) rows.push([key,info.size,digest(item)]);
      else throw new Error('资源包内含链接或非常规文件，拒绝覆盖，请选择新的分段目录');
    }
  }
  walk(root,'');
  if (!rows.some(([p,n])=>p==='index.html'&&n>0) || !rows.some(([p,n])=>/^[^/]+\.js$/.test(p)&&n>0)) return null;
  return {hash:sha(rows),files:rows.length};
}

export function inspectBundle({projectDir, bundleDir, digest, previous, input, flags, needed, environment}) {
  const start=Date.now();
  const key=input && environment && !flags['no-prebundle'] ? sha([input,environment]) : null;
  const prior=previous.bundle;
  const done=previous.status==='completed' && previous.renderRunId && !previous.pendingSegments?.length;
  const make=(status,reason,record=null)=>({
    plan:{status,reason,message:explanations[reason]},record,
    verifiedMs:Date.now()-start,
    seal() {
      if (!key) return null;
      const value=inventory(bundleDir,digest);
      if (!value) throw new Error('打包完成后缺少入口或脚本');
      return {schema,key,...value};
    },
    validate(value) {
      if (!value) return;
      const actual=inventory(bundleDir,digest);
      if (!actual || actual.hash!==value.hash || actual.files!==value.files ||
          sha([input,installation(projectDir,digest)])!==value.key) {
        throw new Error('渲染期间资源包或依赖发生变化，已停止合成');
      }
    },
  });
  if (!needed) return make('skip','idle',done && key && prior?.key===key && prior.schema===schema
    ? {schema,key,hash:prior.hash,files:prior.files} : null);
  if (flags['no-prebundle']) return make('skip','disabled');
  const disk=inventory(bundleDir,digest);
  if (flags['clean-cache']||flags['force-rebuild']) return make('miss','forced');
  if (!key) return make('miss','policy');
  if (previous.status && !done) return make('miss','incomplete');
  if (!done || !prior || prior.schema!==schema) return make('miss','cold');
  if (key!==prior.key) return make('miss','source');
  if (!disk || disk.hash!==prior.hash || disk.files!==prior.files) return make('miss','output');
  return make('hit','verified',{schema,key,...disk});
}

export function reportBundle(plan,metrics) {
  const times=(ms)=> (ms/1000).toFixed(2)+' 秒';
  console.log('[打包] '+plan.message+' · 校验 '+times(metrics.verifyMs)+' · 打包 '+times(metrics.bundleMs)+
    ' · 重绘 '+times(metrics.renderMs)+' · 拼接 '+times(metrics.stitchMs));
  console.log('SMART_RUN_JSON='+JSON.stringify(metrics));
}
