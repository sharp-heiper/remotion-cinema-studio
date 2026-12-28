// 渲染诊断只记录白名单字段。原始错误可能包含 props、工作目录、环境变量或带签名的 URL。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const faults = [
  ['disk', /ENOSPC|no space left|disk full/i, '清理输出磁盘并检查临时目录剩余空间。'],
  ['port', /EADDRINUSE|address already in use|no available (?:render )?ports|specified port \d+ to be used for the HTTP server, but it is not available|port .{0,32}(?:busy|taken|in use|unavailable)/i, '换用空闲端口或调整 --base-port。'],
  ['memory', /out of memory|heap limit|ENOMEM|oom[ -]kill|内存不足/i, '降低并发或画面分辨率，再检查内存峰值。'],
  ['gpu', /webgl|gl_context_lost|gpu process|context lost|ANGLE backend/i, '检查 WebGL 上下文和显存，尝试 --gl angle 与单路渲染。'],
  ['browser', /target closed|browser.*(?:closed|crash|launch|disconnect)|failed to (?:launch|open).*chrome|page crashed|ECONNRESET/i, '检查浏览器路径及崩溃日志，降低并发后复验。'],
  ['asset', /(?:404\b|ENOENT|not found|missing.*(?:asset|file)|failed to load|cannot find module)/i, '检查素材路径、大小写和工程依赖是否完整。'],
  ['timeout', /timeout|timed out|ETIMEDOUT|超时/i, '检查资源加载和 delayRender，再评估超时设置。'],
  ['permission', /EPERM|EACCES|permission denied/i, '检查输出目录权限和文件占用。'],
  ['audio', /audio|sample rate|音轨/i, '核对音轨采样率、起止时间和持续时间。'],
  ['media', /ffprobe|ffmpeg|fps mismatch|dimensions mismatch|duration mismatch|frame count mismatch|no valid video|flash|decode|truncated|without producing/i, '检查媒体工具、帧数、画幅和源素材。'],
  ['configuration', /invalid|refusing|requires|unknown option/i, '核对参数和输入输出位置。'],
];
const limits = { memory: 1, gpu: 1, browser: 1, timeout: 1 };

function diagnosticLine(line) {
  // 目录名也可能含 webgl、timeout 或错误码。识别故障前去掉引号内的路径、URL 和堆栈文件名。
  return line
    .replace(/"[^"\r\n]*"|'[^'\r\n]*'|`[^`\r\n]*`/g, (part) => {
      const value = part.slice(1, -1);
      return /^(?:[a-z]:[\\/]|[\\/]|\.{1,2}[\\/]|(?:file|https?):\/\/)|^[^\s:/\\]+[\\/].*\.\w+$/i.test(value) ? ' ' : part;
    })
    .replace(/(?:^|[\s(=])(?:(?:file|https?):\/\/|[a-z]:[\\/]|\\\\|\.{0,2}\/)[^\s)"'`]+/gi, ' ');
}

export function classifyFailure(error) {
  const text = String(error?.message ?? error);
  // 先按原始日志顺序定位首个可识别错误。后续堆栈、清理和退出日志仅作旁证。
  const evidence = new Map();
  const codes = new Set();
  const lines = text.split(/\r?\n/).map(diagnosticLine);
  for (const line of lines) {
    const match = faults.find(([, rx]) => rx.test(line));
    if (match) evidence.set(match[0], match[2]);
    for (const found of line.matchAll(/\b(?:ENOSPC|EADDRINUSE|ECONNRESET|ENOENT|ENOMEM|EACCES|EPERM|ETIMEDOUT|HTTP 404)\b/g)) codes.add(found[0]);
  }
  const [category, advice] = evidence.entries().next().value ??
    ['unknown', '查看本地终端的首次错误，以单路并发单独复现。'];
  const code = codes.values().next().value;
  const diagnostic = lines.join('\n');
  const exit = diagnostic.match(/(?:exit(?:ed with)?(?: code)?[=: ]+)(-?\d{1,3})\b/i)?.[1];
  const signal = diagnostic.match(/\b(?:SIGABRT|SIGKILL|SIGTERM|SIGSEGV|SIGINT|SIGBUS)\b/)?.[0];
  const signature = crypto.createHash('sha256').update(text).digest('hex');
  return { category, ...(code && { code }), ...(exit && { exitCode: Number(exit) }), ...(signal && { signal }),
    evidence: Array.from(evidence.keys()), codes: Array.from(codes), lines: lines.length, signature, advice };
}

function cpuTimes() {
  return os.cpus().reduce((acc, { times }) => ({
    total: acc.total + Object.values(times).reduce((n, v) => n + v, 0),
    idle: acc.idle + times.idle,
  }), { total: 0, idle: 0 });
}

async function gpuMemory() {
  try {
    // 不在工程目录中搜索同名可执行文件。
    const candidates = process.platform === 'win32' ? [
      process.env.SystemRoot && path.join(process.env.SystemRoot, 'System32', 'nvidia-smi.exe'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'),
    ] : ['/usr/bin/nvidia-smi', '/usr/local/bin/nvidia-smi'];
    const binary = candidates.find((file) => file && path.isAbsolute(file) && fs.existsSync(file));
    if (!binary) return null;
    const { stdout } = await promisify(execFile)(binary,
      ['--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 1500, windowsHide: true, maxBuffer: 16384 });
    const rows = stdout.trim().split(/\r?\n/).map((line) => line.split(',').map(Number));
    if (!rows.every(([used, total]) => Number.isFinite(used) && used >= 0 && used <= total && total > 0)) return null;
    return rows.map(([usedMiB, totalMiB]) => ({ usedMiB, totalMiB }));
  } catch { return null; } // 无兼容驱动时不伪造显存读数。
}

function directory(projectDir) {
  let dir = fs.realpathSync(projectDir);
  for (const name of ['out', 'diagnostics']) {
    dir = path.join(dir, name);
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir);
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('诊断目录不能为链接或文件');
  }
  return dir;
}

export async function diagnose(projectDir, command, run, { onFailureOnly = false } = {}) {
  const root = fs.realpathSync(projectDir);
  const dir = onFailureOnly ? null : directory(root);
  const started = Date.now();
  const mib = (value) => Math.round(value / 1048576);
  const samples = [];
  const attempts = [];
  let previous = cpuTimes();
  let graphics = null;
  let gpuQuery;
  let lastProbe = 0;
  const sample = () => {
    const now = cpuTimes();
    const total = now.total - previous.total;
    const cpuPct = total > 0 ? Math.max(0, Math.min(100, Math.round(100 * (1 - (now.idle - previous.idle) / total)))) : null;
    previous = now;
    let diskFreeMiB = null, diskTotalMiB = null;
    if (fs.statfsSync) {
      try {
        const disk = fs.statfsSync(dir || root);
        diskFreeMiB = mib(disk.bavail * disk.bsize);
        diskTotalMiB = mib(disk.blocks * disk.bsize);
      } catch { diskFreeMiB = null; }
    }
    if (!gpuQuery && (!onFailureOnly || report.firstFailure) && Date.now() - lastProbe >= 5000) {
      lastProbe = Date.now();
      gpuQuery = gpuMemory().then((v) => { graphics = v; }).finally(() => { gpuQuery = null; });
    }
    const row = { elapsedMs: Date.now() - started, cpuPct, freeMiB: mib(os.freemem()), diskFreeMiB, diskTotalMiB, gpu: graphics };
    samples.push(row);
    return row;
  };
  const report = {
    schemaVersion: 1, command, startedAt: new Date(started).toISOString(), status: 'failed',
    host: { cores: os.cpus().length, totalMiB: mib(os.totalmem()) },
    samples, attempts, firstFailure: null, finalFailure: null, phases: [],
  };
  let phase = 'preflight', since = started;
  let latest = null;
  // 多段同时报出相同错误时，文案摘要无法区分最终抛出的是哪一次尝试。
  const attemptFailures = new WeakMap();
  const fail = (error, segment = null, attempt = null) => {
    const detail = { ...classifyFailure(error), phase, elapsedMs: Date.now() - started, segment, attempt };
    if (attempt !== null && error && typeof error === 'object') attemptFailures.set(error, detail);
    report.firstFailure ??= detail;
    latest = detail;
    return detail;
  };
  const monitor = {
    phase(next) {
      const end = Date.now();
      report.phases.push({ name: phase, durationMs: end - since });
      phase = next;
      since = end;
    },
    plan: (workers, concurrency, count, pending) => {
      report.plan = { workers, concurrency, count, pending };
    },
    record(segment, attempt, startMs, frames, concurrency, error) {
      const durationMs = Date.now() - startMs;
      attempts.push({ segment, attempt, startMs: startMs - started, durationMs, frames, concurrency,
        msPerFrame: frames > 0 ? Math.round(100 * durationMs / frames) / 100 : null,
        failure: error ? fail(error, segment, attempt) : null });
    },
  };
  sample();
  const timer = setInterval(sample, 2000);
  timer.unref();
  // 仅包裹本次 CLI 调用，保留直接返回非零状态的预检和媒体校验错误。
  const originalError = console.error;
  console.error = (...args) => {
    if (String(args[0]).startsWith('[FAIL]')) fail(args.join(' '));
    originalError(...args);
  };
  let result;
  try {
    result = await run(monitor);
    if (result === 0) report.status = 'completed';
    else report.finalFailure = latest ?? fail('unspecified');
    return result;
  } catch (err) {
    report.finalFailure = attemptFailures.get(err) ?? fail(err);
    throw err;
  } finally {
    console.error = originalError;
    clearInterval(timer);
    report.durationMs = Date.now() - started;
    monitor.phase('end');
    if (!onFailureOnly || report.firstFailure) {
      try { await finish(); }
      catch (err) {
        // 默认补记失败不能改变渲染的既有退出状态或盖掉原始故障。
        if (!onFailureOnly && report.status === 'completed') throw err;
        console.warn('[WARN] 无法保存渲染诊断，请检查磁盘空间、目录和写入权限。');
      }
    }
  }

  async function finish() {
    await gpuQuery;
    sample();
    await gpuQuery;
    samples.at(-1).gpu = graphics;
    if (command === 'render') attempts.push({ segment: 1, attempt: 1, durationMs: report.durationMs, failure: report.firstFailure });
    const slowest = attempts.reduce((a, b) => !a || b.durationMs > a.durationMs ? b : a, null);
    report.slowest = slowest && { segment: slowest.segment, durationMs: slowest.durationMs };
    report.retries = attempts.filter((row) => row.attempt > 1).length;
    const slowestFrame = attempts.filter((a) => !a.failure && a.msPerFrame !== null && a.msPerFrame !== undefined)
      .sort((a, b) => b.msPerFrame - a.msPerFrame)[0];
    const minFree = samples.reduce((low, row) => Math.min(low, row.freeMiB), Infinity);
    const disk = samples.map((s) => s.diskFreeMiB).filter(Number.isFinite);
    const cpu = samples.map((s) => s.cpuPct).filter(Number.isFinite);
    report.performance = {
      peakCpuPct: cpu.length ? Math.max(...cpu) : null, minFreeMiB: minFree, minDiskFreeMiB: disk.length ? Math.min(...disk) : null,
      failedAttemptMs: attempts.filter((a) => a.failure).reduce((sum, a) => sum + a.durationMs, 0),
      longestPhase: report.phases.reduce((a, b) => a.durationMs >= b.durationMs ? a : b).name,
      slowestByFrame: slowestFrame ? { segment: slowestFrame.segment, msPerFrame: slowestFrame.msPerFrame } : null,
    };
    const pressure = minFree < 4.8 * 1024 || samples.some((row) => row.gpu?.some((g) => g.usedMiB > g.totalMiB * 0.9));
    const cap = pressure ? 1 : limits[report.firstFailure?.category] ?? 2;
    report.recommendation = {
      workers: Math.min(cap, Math.max(1, report.plan?.workers || 1)),
      concurrency: cap === 1 ? 1 : Math.min(2, Math.max(1, report.plan?.concurrency || 1)),
      reason: pressure ? 'resource-pressure' : report.firstFailure?.category ?? 'observed',
    };
    const target = directory(root);
    if (fs.realpathSync(projectDir) !== root || (dir && dir !== target) || fs.realpathSync(target) !== target) throw new Error('诊断目录已变动');
    const output = path.join(target, `render-${started}-${crypto.randomUUID()}.json`);
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(`RENDER_DIAGNOSTICS=out/diagnostics/${path.basename(output)} status=${report.status} retries=${report.retries}`);
    if (report.firstFailure) console.log(`[诊断] ${report.firstFailure.category} · ${report.firstFailure.advice}`);
    console.log(`[诊断] 建议 ${report.recommendation.workers} 路 × ${report.recommendation.concurrency} 页，显存${graphics ? '已采样' : '不可用'}。`);
  }
}
