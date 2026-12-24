import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { promises as dns } from 'node:dns';
import fs from 'node:fs';
import https from 'node:https';
import { isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VOICE_MODELS = Object.freeze(['qwen-audio-3.1-tts-plus', 'qwen-audio-3.1-tts-flash']);
export const VOICE_REGIONS = Object.freeze(['cn-beijing', 'ap-southeast-1']);
export const VOICE_LIMITS = Object.freeze({ inputWavBytes: 10_000_000, audioBytes: 16 * 1024 * 1024, planBytes: 320 * 1024,
  chapters: 80, roles: 24, chapterChars: 3000, batchChars: 30_000, previewChars: 200, outputRate: 24000,
  pronunciationEntries: 64, pronunciationTermChars: 40, pronunciationReadingChars: 80, pronunciationBytes: 48 * 1024 });
const SERVICE = '/api/v1/services/audio/tts/';
const VOICE_STATUS = new Set(['DEPLOYING', 'OK', 'UNDEPLOYED']);
const LANGUAGES = new Set('zh en fr de ja ko ru pt th id vi it es ms fil ar'.split(' '));
const workspacePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const namePattern = /^[a-z\d][a-z\d_-]{0,63}$/iu;
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/iu;
const manifestName = 'cinema-voice-manifest.json';
const recordsName = 'cinema-voice-lines.json';
const batchStatuses = new Set(['running', 'complete', 'partial', 'failed']);
const chapterStatuses = new Set(['pending', 'running', 'complete', 'failed']);
const shaPattern = /^[a-f\d]{64}$/u;
const credentialPattern = /(?:\bsk-[a-z\d_-]{16,}\b|\bDASHSCOPE_API_KEY\s*=\s*\S{8,})/iu;

function fail(text) { throw new Error(text); }
function plain(value) { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function ownFields(value, allowed, context) {
  if (!plain(value) || Object.keys(value).some((key) => !allowed.includes(key))) fail(context + '格式无效。');
}
function portableName(value) {
  return typeof value === 'string' && namePattern.test(value) && !reserved.test(value);
}
function validModel(model) {
  if (!VOICE_MODELS.includes(model)) fail('只支持列表中的 Qwen-Audio 3.1 TTS 模型。');
  return model;
}
function validVoice(voiceId, model) {
  if (typeof voiceId !== 'string' || voiceId.length > 180 || !voiceId.startsWith(model + '-') ||
      !/^[a-zA-Z0-9._-]+$/u.test(voiceId) || voiceId.length <= model.length + 2) fail('请填写与所选模型匹配的复刻音色 ID。');
  return voiceId;
}
function validLanguage(language) {
  if (language !== undefined && !LANGUAGES.has(language)) fail('不支持此语种提示代码。');
  return language;
}
function validText(text, max) {
  if (typeof text !== 'string' || !text.trim() || Array.from(text).length > max ||
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(text)) fail('文本为空、含控制字符或超过 ' + max + ' 字的本地上限。');
  return text;
}
function pronunciationEntries(input, key) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > VOICE_LIMITS.pronunciationEntries) fail('发音词典必须为最多 64 条的数组。');
  const seen = new Set();
  const rules = input.map((item) => {
    ownFields(item, ['term', 'reading'], '发音词条');
    const [term, reading] = [item.term, item.reading];
    for (const [value, maximum] of [[term, VOICE_LIMITS.pronunciationTermChars], [reading, VOICE_LIMITS.pronunciationReadingChars]]) {
      if (typeof value !== 'string' || !value || value.trim() !== value || Array.from(value).length > maximum ||
          /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) fail('发音词条及读法必须是非空单行文字，并符合长度限制。');
      if (key && value.includes(key)) fail('发音词典包含本机 API Key，已拒绝发送。');
      if (credentialPattern.test(value)) fail('发音词典包含疑似 API 密钥，已拒绝处理。');
    }
    const identity = term.normalize('NFC');
    if (seen.has(identity)) fail('发音词典包含重复或冲突的词条。');
    seen.add(identity);
    return { term: identity, reading };
  });
  return rules.sort((a, b) => b.term.length - a.term.length);
}

function applyPronunciation(text, rules, key, maximum) {
  if (key && text.includes(key)) fail('原始文本包含本机 API Key，已拒绝发送。');
  if (credentialPattern.test(text)) fail('原始文本包含疑似 API 密钥，已拒绝发送。');
  if (!rules.length) return text;
  const normalizedText = text.normalize('NFC');
  const parts = [];
  let cursor = 0;
  while (cursor < normalizedText.length) {
    const chosen = rules.find(({ term }) => normalizedText.startsWith(term, cursor));
    if (chosen) {
      parts.push(chosen.reading);
      cursor += chosen.term.length;
    } else {
      parts.push(normalizedText[cursor]);
      cursor++;
    }
  }
  const spoken = parts.join('');
  if (key && spoken.includes(key)) fail('发音替换后的文本包含本机 API Key，已拒绝发送。');
  if (credentialPattern.test(spoken)) fail('发音替换后的文本包含疑似 API 密钥，已拒绝发送。');
  return validText(spoken, maximum);
}

function safePath(filepath) {
  if (typeof filepath !== 'string' || !filepath.trim() || /[\x00-\x1f]/u.test(filepath) ||
      /^(?:[a-z][\w+.-]*:\/\/|\\\\|\/\/)/iu.test(filepath)) fail('只允许本地文件路径。');
  return path.resolve(filepath);
}
function boundedLocalRead(filepath, max) {
  const file = safePath(filepath);
  const before = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!before || before.isSymbolicLink() || !before.isFile() || before.size < 1 || before.size > max ||
      /^(?:\\\\|\/\/)/u.test(fs.realpathSync(file))) fail('本地文件不可读取、不是普通文件或超出大小限制。');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const now = fs.fstatSync(fd);
    if (!now.isFile() || now.dev !== before.dev || now.ino !== before.ino || now.size !== before.size) fail('本地文件在读取前发生变化。');
    const all = Buffer.alloc(now.size + 1);
    let used = 0;
    while (used < all.length) {
      const n = fs.readSync(fd, all, used, all.length - used, null);
      if (!n) break;
      used += n;
    }
    if (used !== now.size) fail('本地文件在读取期间发生变化。');
    return all.subarray(0, used);
  } finally {
    fs.closeSync(fd);
  }
}
function wavInfo(bytes, streaming = false) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44 ||
      bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') fail('不是可识别的 PCM WAV。');
  const riffSize = bytes.readUInt32LE(4);
  const indeterminateRiff = streaming && (riffSize === 0xffffffff || riffSize === 0);
  if (!indeterminateRiff && riffSize + 8 !== bytes.length) fail('WAV 长度与声明不一致。');
  let pos = 12;
  let format;
  let audio;
  while (pos + 8 <= bytes.length) {
    const tag = bytes.toString('ascii', pos, pos + 4);
    const sizeAt = pos + 4;
    const declared = bytes.readUInt32LE(sizeAt);
    const start = pos + 8;
    const placeholder = tag === 'data' && indeterminateRiff && (declared === 0xffffffff || declared === 0);
    const size = placeholder ? bytes.length - start : declared;
    if (start + size > bytes.length) fail('WAV 中存在截断的音频块。');
    if (tag === 'fmt ') {
      if (format || size < 16 || size === 17) fail('WAV 格式块无效。');
      format = {
        codec: bytes.readUInt16LE(start),
        channels: bytes.readUInt16LE(start + 2),
        rate: bytes.readUInt32LE(start + 4),
        byteRate: bytes.readUInt32LE(start + 8),
        align: bytes.readUInt16LE(start + 12),
        bits: bytes.readUInt16LE(start + 14),
      };
      if (format.codec === 0xfffe) {
        if (size < 40) fail('WAV 扩展格式块无效。');
        const cbSize = bytes.readUInt16LE(start + 16);
        if (cbSize < 22 || 18 + cbSize > size) fail('WAV 扩展格式块长度无效。');
        const validBits = bytes.readUInt16LE(start + 18);
        if (validBits !== format.bits) fail('WAV 扩展格式块有效位深无效。');
        if (bytes.subarray(start + 24, start + 40).toString('hex') === '0100000000001000800000aa00389b71') {
          format.codec = 1;
        }
      } else if (size >= 18) {
        const extCbSize = bytes.readUInt16LE(start + 16);
        if (18 + extCbSize > size) fail('WAV 格式扩展长度无效。');
      }
    }
    if (tag === 'data') {
      if (audio) fail('WAV 包含多个数据块，无法安全验证。');
      audio = { size, sizeAt, placeholder };
    }
    pos = start + size + (size % 2);
  }
  if (pos !== bytes.length || !format || !audio ||
      format.codec !== 1 || format.bits !== 16 ||
      ![1, 2].includes(format.channels) || format.rate < 8000 || format.rate > 192000 ||
      format.align !== format.channels * 2 || format.byteRate !== format.rate * format.align ||
      audio.size < format.align || audio.size % format.align !== 0) fail('只接受完整的 PCM 16-bit 单声道或双声道 WAV。');
  return { sampleRate: format.rate, channels: format.channels, seconds: audio.size / format.byteRate,
    indeterminateRiff, audio };
}
function normalizedCloudWav(bytes) {
  const info = wavInfo(bytes, true);
  if (info.sampleRate !== VOICE_LIMITS.outputRate) fail('返回的 WAV 采样率与请求不一致。');
  if (info.indeterminateRiff || info.audio.placeholder) {
    bytes = Buffer.from(bytes);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    if (info.audio.placeholder) bytes.writeUInt32LE(info.audio.size, info.audio.sizeAt);
    wavInfo(bytes);
  }
  return { bytes, sampleRate: info.sampleRate, channels: info.channels, seconds: info.seconds };
}
function globalIPv4(value) {
  if (!isIPv4(value)) return false;
  const [a, b, c] = value.split('.').map(Number);
  return a > 0 && a < 224 && ![10, 127].includes(a) &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113);
}
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { family: 4, all: true }).then((records) => {
    const chosen = records.filter(({ address }) => globalIPv4(address))[0];
    if (!chosen || records.some(({ address }) => !globalIPv4(address))) {
      callback(new Error('Official endpoint did not resolve exclusively to public IPv4 addresses.'));
    } else if (options?.all) callback(null, [chosen]);
    else callback(null, chosen.address, chosen.family);
  }, () => callback(new Error('Official endpoint DNS lookup failed.')));
}
function nativeTransport(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: 'POST', headers, family: 4, lookup: publicLookup, agent: false, signal: AbortSignal.timeout(180_000),
    }, (response) => {
      resolve({ statusCode: response.statusCode, headers: response.headers, body: response });
    });
    request.on('error', () => reject(new Error('无法连接百炼官方接口。')));
    request.end(body);
  });
}
async function bytesFrom(body, cap) {
  const chunks = [];
  let total = 0;
  for await (const chunk of body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > cap) fail('百炼返回的数据超过本地限制。');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, total);
}
function providerFailure(code) {
  if (code === 401 || code === 403) return '百炼鉴权失败，请检查地域、业务空间及 API Key 权限。';
  if (code === 429) return '百炼限制了请求速率，请稍后再试。';
  if (typeof code === 'number' && code >= 300 && code < 400) return '已拒绝百炼请求重定向。';
  if (typeof code === 'number' && code >= 400) return '百炼请求失败（HTTP ' + code + '）。';
  return '百炼返回业务错误。';
}
function safeDecode(text) {
  try { return JSON.parse(text); } catch { fail('百炼返回无法解析的数据。'); }
}
function officialError(data) {
  if (!plain(data) || (data.code && !['200', 'Success', 'OK', '0'].includes(String(data.code)))) fail(providerFailure());
}
function responseType(result, type) {
  if (!String(result.headers?.['content-type'] ?? '').toLowerCase().includes(type)) {
    result.body?.destroy?.();
    fail('百炼返回了不符合预期的数据类型。');
  }
}
async function streamWav(body) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let received = 0;
  let dataSize = 0;
  let eventLines = [];
  let event = '';
  let observedStop = false;
  const audioChunks = [];
  const processEvent = () => {
    if (!eventLines.length) { event = ''; return; }
    const joined = eventLines.join('\n');
    eventLines = [];
    if (event === 'error') fail(providerFailure());
    event = '';
    if (joined === '[DONE]') return;
    const parsed = safeDecode(joined);
    officialError(parsed);
    const output = parsed.output;
    if (!plain(output)) fail('百炼流式事件缺少输出字段。');
    if (output.type === 'sentence-synthesis') {
      const data = output.audio?.data;
      if (typeof data !== 'string' || !data || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data)) fail('百炼返回了损坏的音频块。');
      const chunk = Buffer.from(data, 'base64');
      if (chunk.toString('base64') !== data) fail('百炼返回了不规范的 Base64 音频块。');
      dataSize += chunk.length;
      if (dataSize > VOICE_LIMITS.audioBytes) fail('合成音频超过本地大小限制。');
      audioChunks.push(chunk);
    }
    if (output.finish_reason === 'stop') observedStop = true;
  };
  const consumeLine = (line) => {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line) processEvent();
    else if (line.startsWith('data:')) eventLines.push(line.slice(5).replace(/^ /u, ''));
    else if (line.startsWith('event:')) event = line.slice(6).trim();
  };
  for await (const item of body) {
    received += item.length;
    if (received > 2 * VOICE_LIMITS.audioBytes) fail('百炼流式响应超过本地限制。');
    pending += decoder.decode(item, { stream: true });
    let nl;
    while ((nl = pending.indexOf('\n')) >= 0 && !observedStop) {
      const line = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      consumeLine(line);
    }
    if (observedStop) {
      body?.destroy?.();
      break;
    }
  }
  if (!observedStop) {
    pending += decoder.decode();
    if (pending) consumeLine(pending);
    processEvent();
  }
  if (!observedStop || !dataSize) fail('百炼未返回完整音频流。');
  return normalizedCloudWav(Buffer.concat(audioChunks, dataSize));
}
function exclusiveWav(file, audio) {
  const fd = fs.openSync(file, 'wx', 0o600);
  const created = fs.fstatSync(fd);
  let written = false;
  try {
    fs.writeFileSync(fd, audio.bytes);
    fs.fsyncSync(fd);
    written = true;
  } finally {
    fs.closeSync(fd);
    if (!written) {
      const current = fs.lstatSync(file, { throwIfNoEntry: false });
      if (current && !current.isSymbolicLink() && current.dev === created.dev && current.ino === created.ino) fs.unlinkSync(file);
    }
  }
  return { bytes: audio.bytes.length, sha256: createHash('sha256').update(audio.bytes).digest('hex'),
    sampleRate: audio.sampleRate, channels: audio.channels, seconds: Number(audio.seconds.toFixed(3)) };
}
function targetWav(filepath) {
  const target = safePath(filepath);
  if (!target.toLowerCase().endsWith('.wav') || fs.lstatSync(target, { throwIfNoEntry: false })) {
    fail('试听输出必须是尚不存在的本地 .wav 文件。');
  }
  const parent = fs.realpathSync(path.dirname(target));
  if (/^(?:\\\\|\/\/)/u.test(parent)) fail('试听输出必须位于本地磁盘。');
  return path.join(parent, path.basename(target));
}
function freshOutputDirectory(request) {
  const dir = safePath(request);
  if (fs.lstatSync(dir, { throwIfNoEntry: false })) fail('批量输出目录已经存在；不会覆盖。');
  const parent = fs.realpathSync(path.dirname(dir));
  if (/^(?:\\\\|\/\/)/u.test(parent)) fail('批量输出必须位于本地磁盘。');
  const resolved = path.join(parent, path.basename(dir));
  fs.mkdirSync(resolved);
  return resolved;
}
function protectVoiceRecord(data, key) {
  const json = JSON.stringify(data, null, 2) + '\n';
  if ((key && json.includes(key)) || credentialPattern.test(json)) fail('本地配音记录可能包含 API 密钥，已拒绝保存。');
  return json;
}
function draftLineRecords(entries) {
  return {
    schemaVersion: 1,
    chapters: entries.map(({ id, role, text, instruction, language }) => ({
      id, role: role ?? null, text, instruction: instruction ?? null, language: language ?? null,
    })),
  };
}
function readVoiceDirectory(request) {
  const dir = safePath(request);
  const before = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!before || before.isSymbolicLink() || !before.isDirectory()) fail('本地配音批次不存在或不是普通目录。');
  const resolved = fs.realpathSync(dir);
  if (/^(?:\\\\|\/\/)/u.test(resolved)) fail('配音结果只允许读取本地磁盘。');
  return resolved;
}
function localAudioAvailable(dir, file, expected) {
  try {
    const stat = fs.lstatSync(path.join(dir, file), { throwIfNoEntry: false });
    return Boolean(stat?.isFile() && !stat.isSymbolicLink() && stat.size === expected && stat.size >= 44 &&
      stat.size <= VOICE_LIMITS.audioBytes);
  } catch { return false; }
}
function readBatchFile(dir, name) {
  let parsed;
  try { parsed = JSON.parse(boundedLocalRead(path.join(dir, name), VOICE_LIMITS.planBytes).toString('utf8')); }
  catch { fail('本地配音结果文件不存在或格式无效。'); }
  protectVoiceRecord(parsed, process.env.DASHSCOPE_API_KEY);
  return parsed;
}
function fullRows(dir, manifest) {
  const hasRecords = manifest.recordsFile === recordsName;
  const batchFile = hasRecords ? readBatchFile(dir, recordsName) : null;
  if (hasRecords && (!plain(batchFile) || batchFile.schemaVersion !== 1 || !Array.isArray(batchFile.chapters) ||
      batchFile.chapters.length !== manifest.chapters.length)) fail('本地配音行记录无法与批次对应。');
  const seen = new Set();
  return manifest.chapters.map((result, index) => {
    if (!plain(result) || !portableName(result.id) || seen.has(result.id.toLowerCase()) ||
        !chapterStatuses.has(result.status)) fail('本地配音结果中存在无效的章节记录。');
    seen.add(result.id.toLowerCase());
    const role = result.role ?? null;
    if (role !== null && !portableName(role)) fail('本地配音结果中存在无效的角色记录。');
    const model = validModel(result.model);
    const voiceId = validVoice(result.voiceId, model);
    let record = null;
    if (hasRecords) {
      record = batchFile.chapters[index];
      ownFields(record, ['id', 'role', 'text', 'instruction', 'language'], '本地配音行记录');
      if (record.id !== result.id || record.role !== role) fail('本地配音行记录无法与批次对应。');
      validText(record.text, VOICE_LIMITS.chapterChars);
      validInstruction(record.instruction ?? undefined);
      validLanguage(record.language ?? undefined);
    }
    const row = {
      id: result.id, role, text: record?.text ?? null, instruction: record?.instruction ?? null,
      language: record?.language ?? null, voiceId, model, status: result.status, audioAvailable: false,
    };
    if (result.status === 'failed') row.error = typeof result.error === 'string' && result.error.length <= 160 &&
      /^(?:百炼|已拒绝|无法|返回的 WAV|WAV|只接受|不是可识别|合成音频超过本地大小限制|章节合成)/u.test(result.error)
      ? result.error : '章节合成或本地保存失败。';
    if (result.status === 'complete' && result.file === result.id + '.wav' &&
        Number.isSafeInteger(result.bytes) && result.bytes >= 44 && result.bytes <= VOICE_LIMITS.audioBytes &&
        result.sampleRate === VOICE_LIMITS.outputRate && [1, 2].includes(result.channels) &&
        typeof result.seconds === 'number' && Number.isFinite(result.seconds) && result.seconds >= 0 &&
        (result.sha256 === undefined || shaPattern.test(result.sha256))) {
      Object.assign(row, { file: result.file, bytes: result.bytes, sampleRate: result.sampleRate,
        channels: result.channels, seconds: result.seconds, ...(result.sha256 === undefined ? {} : { sha256: result.sha256 }),
        audioAvailable: localAudioAvailable(dir, result.file, result.bytes) });
    }
    return row;
  });
}
function redactSecretText(text, key = '') {
  let out = String(text ?? '');
  if (key) out = out.split(key).join('[REDACTED_KEY]');
  return out.replace(credentialPattern, '[REDACTED_SECRET]');
}
function assertNoCredential(value, label, key = '') {
  if (typeof value !== 'string') return;
  if ((key && value.includes(key)) || credentialPattern.test(value)) {
    fail(label + '包含疑似 API 密钥，已拒绝处理。');
  }
}
function validCastLabel(value, label, key = '') {
  if (typeof value !== 'string') fail(label + '必须是非空单行文字。');
  const trimmed = value.trim();
  if (!trimmed || Array.from(trimmed).length > 40 || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(trimmed)) {
    fail(label + '必须是 1–40 字的非空单行文字。');
  }
  assertNoCredential(trimmed, label, key);
  return trimmed;
}
function validCastSummary(cast) {
  if (cast === undefined) return null;
  if (!Array.isArray(cast) || cast.length < 1 || cast.length > VOICE_LIMITS.roles) fail('本地配音选角表格式无效。');
  const seenRoles = new Set();
  return cast.map((item) => {
    ownFields(item, ['role', 'roleName', 'memberId', 'memberName', 'model', 'voiceId', 'sampleSha256', 'lineCount'], '选角记录');
    if (!portableName(item.role) || seenRoles.has(item.role.toLowerCase())) fail('本地配音选角表角色 ID 无效或重复。');
    seenRoles.add(item.role.toLowerCase());
    const model = validModel(item.model);
    const voiceId = validVoice(item.voiceId, model);
    if (!Number.isSafeInteger(item.lineCount) || item.lineCount < 0 || item.lineCount > VOICE_LIMITS.chapters) {
      fail('本地配音选角表句数无效。');
    }
    const roleName = item.roleName === undefined || item.roleName === null ? null : validCastLabel(item.roleName, '角色名');
    const memberId = item.memberId === undefined || item.memberId === null ? null
      : (portableName(item.memberId) ? item.memberId : fail('小组成员编号格式无效。'));
    const memberName = item.memberName === undefined || item.memberName === null ? null : validCastLabel(item.memberName, '小组成员姓名');
    const sampleSha256 = item.sampleSha256 === undefined || item.sampleSha256 === null ? undefined
      : (typeof item.sampleSha256 === 'string' && shaPattern.test(item.sampleSha256) ? item.sampleSha256 : fail('干声指纹格式无效。'));
    return {
      role: item.role, roleName, memberId, memberName, model, voiceId,
      ...(sampleSha256 === undefined ? {} : { sampleSha256 }),
      lineCount: item.lineCount,
    };
  });
}
export function readVoiceBatchResult(outDir) {
  const dir = readVoiceDirectory(outDir);
  const manifest = readBatchFile(dir, manifestName);
  if (!plain(manifest) || manifest.schemaVersion !== 1 || manifest.provider !== 'alibaba-bailian' ||
      !VOICE_REGIONS.includes(manifest.region) || !batchStatuses.has(manifest.status) ||
      manifest.syntheticAudio !== true || !Array.isArray(manifest.chapters) || manifest.chapters.length < 1 ||
      manifest.chapters.length > VOICE_LIMITS.chapters || manifest.total !== manifest.chapters.length ||
      (manifest.recordsFile !== undefined && manifest.recordsFile !== recordsName) ||
      (manifest.oneToOneStrict !== undefined && typeof manifest.oneToOneStrict !== 'boolean') ||
      (manifest.castMode !== undefined && manifest.castMode !== 'single-voice' && manifest.castMode !== 'multi-role') ||
      (manifest.noSharedVoice !== undefined && manifest.noSharedVoice !== null && typeof manifest.noSharedVoice !== 'boolean') ||
      (manifest.castMetadataComplete !== undefined && typeof manifest.castMetadataComplete !== 'boolean')) fail('本地配音批次清单字段无效。');
  const chapters = fullRows(dir, manifest);
  const cast = validCastSummary(manifest.cast);
  const completed = chapters.filter(({ status }) => status === 'complete').length;
  const failed = chapters.filter(({ status }) => status === 'failed').length;
  const remaining = chapters.length - completed - failed;
  const expectedStatus = remaining ? 'running' : failed ? (completed ? 'partial' : 'failed') : 'complete';
  if (manifest.completed !== completed || manifest.failed !== failed || (manifest.status !== 'running' && manifest.status !== expectedStatus)) {
    fail('本地配音批次清单状态不一致。');
  }
  return { schemaVersion: 1, provider: manifest.provider, region: manifest.region, status: manifest.status,
    total: chapters.length, completed, failed, syntheticAudio: true, manifestFile: manifestName,
    recordsFile: manifest.recordsFile ?? null,
    oneToOneStrict: manifest.oneToOneStrict ?? null,
    ...(manifest.castMode === undefined ? {} : { castMode: manifest.castMode }),
    ...(manifest.noSharedVoice === undefined ? {} : { noSharedVoice: manifest.noSharedVoice }),
    ...(manifest.castMetadataComplete === undefined ? {} : { castMetadataComplete: manifest.castMetadataComplete }),
    ...(manifest.verifiedBindingFields === undefined ? {} : { verifiedBindingFields: manifest.verifiedBindingFields }),
    ...(manifest.missingBindingFields === undefined ? {} : { missingBindingFields: manifest.missingBindingFields }),
    cast,
    chapters };
}
export function readVoiceBatchAudio(outDir, id) {
  if (!portableName(id)) fail('配音行 ID 无效。');
  const dir = readVoiceDirectory(outDir);
  const row = readVoiceBatchResult(dir).chapters.find((entry) => entry.id === id);
  if (!row?.audioAvailable) fail('该行没有可用的本地配音文件。');
  const audio = boundedLocalRead(path.join(dir, row.file), VOICE_LIMITS.audioBytes);
  const info = wavInfo(audio);
  if (audio.length !== row.bytes || info.sampleRate !== row.sampleRate || info.channels !== row.channels ||
      Math.abs(info.seconds - row.seconds) > 0.001 ||
      (row.sha256 && createHash('sha256').update(audio).digest('hex') !== row.sha256)) {
    fail('该行的 WAV 与已生成音频记录不一致。');
  }
  return { audio, file: row.file, bytes: row.bytes, sampleRate: row.sampleRate, channels: row.channels, seconds: row.seconds };
}

function writeManifest(dir, manifest) {
  const dest = path.join(dir, manifestName);
  const tmp = path.join(dir, `.cinema-voice-manifest-${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, dest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
function validInstruction(value) {
  if(value===undefined)return;
  if(typeof value!=='string'||!value.trim()||Array.from(value).length>200||/[\x00-\x1f\x7f]/u.test(value)) {
    fail('每句表演提示须为 1–200 字的单行纯文本。');
  }
}
function analyzeBatch({ voiceId, model, roles, chapters, allowSharedVoice = false, allowUnusedRoles = false, key = '' }) {
  if (typeof allowSharedVoice !== 'boolean' || typeof allowUnusedRoles !== 'boolean') fail('选角校验开关参数无效。');
  if (!Array.isArray(chapters) || !chapters.length || chapters.length > VOICE_LIMITS.chapters) fail('批处理需要 1–80 个章节条目。');
  const roleMap = new Map();
  if (roles !== undefined) {
    if (voiceId !== undefined) fail('使用角色映射时不能另设默认音色。');
    if (!plain(roles) || !Object.keys(roles).length || Object.keys(roles).length > VOICE_LIMITS.roles) fail('请配置 1–24 个角色音色。');
    const aliases = new Set();
    const usedRoleNames = new Map();
    const usedVoiceIds = new Map();
    const usedMemberIds = new Map();
    const usedMemberNames = new Map();
    const usedSampleHashes = new Map();
    for (const [id, record] of Object.entries(roles)) {
      if (!portableName(id) || aliases.has(id.toLowerCase())) fail('角色 ID 无效或重复。');
      assertNoCredential(id, '角色 ID', key);
      aliases.add(id.toLowerCase());
      ownFields(record, ['voiceId', 'model', 'authorized', 'roleName', 'memberId', 'memberName', 'sampleSha256'], '角色音色');
      if (record.authorized !== true) fail('所有角色都必须明确确认已获授权。');
      const roleModel = validModel(record.model);
      const roleVoiceId = validVoice(record.voiceId, roleModel);
      assertNoCredential(roleVoiceId, '音色 ID', key);
      const roleName = record.roleName === undefined ? null : validCastLabel(record.roleName, '角色名', key);
      if (roleName !== null) {
        const nameKey = roleName.normalize('NFC').toLowerCase();
        if (usedRoleNames.has(nameKey)) {
          fail(`角色 '${id}' 与 '${usedRoleNames.get(nameKey)}' 使用了相同的角色显示名 '${roleName}'，必须区分角色名称。`);
        }
        usedRoleNames.set(nameKey, id);
      }
      let memberId = null;
      if (record.memberId !== undefined) {
        assertNoCredential(String(record.memberId), `角色 '${id}' 的小组成员编号`, key);
        if (!portableName(record.memberId)) fail(`角色 '${id}' 的小组成员编号无效。`);
        memberId = record.memberId;
      }
      const memberName = record.memberName === undefined ? null : validCastLabel(record.memberName, '小组成员姓名', key);
      let sampleSha256;
      if (record.sampleSha256 !== undefined) {
        if (typeof record.sampleSha256 !== 'string') {
          fail(`角色 '${id}' 的干声指纹无效（需要 64 位 SHA-256）。`);
        }
        const normSha = record.sampleSha256.trim().toLowerCase();
        if (!shaPattern.test(normSha)) {
          fail(`角色 '${id}' 的干声指纹无效（需要 64 位 SHA-256）。`);
        }
        sampleSha256 = normSha;
      }
      if (!allowSharedVoice) {
        const voiceKey = roleVoiceId.toLowerCase();
        if (usedVoiceIds.has(voiceKey)) {
          fail(`一对一选角冲突：角色 '${id}' 与 '${usedVoiceIds.get(voiceKey)}' 共用了同一音色 '${roleVoiceId}'；如确需一人分饰多角，请显式传入 --allow-shared-voice。`);
        }
        usedVoiceIds.set(voiceKey, id);
        if (memberId !== null) {
          const mKey = memberId.toLowerCase();
          if (usedMemberIds.has(mKey)) {
            fail(`一对一选角冲突：角色 '${id}' 与 '${usedMemberIds.get(mKey)}' 绑定了同一成员编号 '${memberId}'；如确需一人分饰多角，请显式传入 --allow-shared-voice。`);
          }
          usedMemberIds.set(mKey, id);
        }
        if (memberName !== null) {
          const mnKey = memberName.normalize('NFC').toLowerCase();
          if (usedMemberNames.has(mnKey)) {
            fail(`一对一选角冲突：角色 '${id}' 与 '${usedMemberNames.get(mnKey)}' 绑定了同一成员 '${memberName}'；如确需一人分饰多角，请显式传入 --allow-shared-voice。`);
          }
          usedMemberNames.set(mnKey, id);
        }
        if (sampleSha256 !== undefined) {
          if (usedSampleHashes.has(sampleSha256)) {
            fail(`一对一选角冲突：角色 '${id}' 与 '${usedSampleHashes.get(sampleSha256)}' 绑定了同一份干声样本；如确需一人分饰多角，请显式传入 --allow-shared-voice。`);
          }
          usedSampleHashes.set(sampleSha256, id);
        }
      }
      roleMap.set(id, {
        role: id, roleName, memberId, memberName, model: roleModel, voiceId: roleVoiceId,
        ...(sampleSha256 === undefined ? {} : { sampleSha256 }),
      });
    }
  } else {
    validVoice(voiceId, model);
  }
  const ids = new Set();
  const chapterIdMap = new Map([...roleMap.keys()].map((id) => [id, []]));
  let chars = 0;
  const entries = chapters.map((item) => {
    ownFields(item, ['id', 'text', 'role', 'language', 'instruction'], '章节条目');
    if (!portableName(item.id) || ids.has(item.id.toLowerCase())) fail('章节 ID 无效或重复。');
    assertNoCredential(item.id, '章节 ID', key);
    ids.add(item.id.toLowerCase());
    validText(item.text, VOICE_LIMITS.chapterChars);
    validLanguage(item.language);
    validInstruction(item.instruction);
    chars += Array.from(item.text).length;
    let voice;
    if (roles !== undefined) {
      if (!roleMap.has(item.role)) fail('角色批处理的每个章节都必须指定已授权的角色。');
      voice = roleMap.get(item.role);
      chapterIdMap.get(item.role).push(item.id);
    } else {
      if (item.role !== undefined) fail('章节指定了角色，但未提供角色音色映射。');
      voice = { model, voiceId };
    }
    return { ...item, model: voice.model, voiceId: voice.voiceId };
  });
  if (chars > VOICE_LIMITS.batchChars) fail('章节总文本超过本地批次上限。');
  if (roles !== undefined && !allowUnusedRoles) {
    const unused = [...chapterIdMap.entries()].filter(([, list]) => list.length === 0).map(([id]) => id);
    if (unused.length) {
      fail(`存在已声明但未分配台词的角色：${unused.join('、')}；请补全对应台词或移除未用角色（仅合成部分场次请显式传入 --allow-unused-roles）。`);
    }
  }
  const cast = [...roleMap.values()].map((meta) => ({
    ...meta,
    lineCount: chapterIdMap.get(meta.role).length,
    chapterIds: chapterIdMap.get(meta.role),
  }));
  const castMode = roles !== undefined ? 'multi-role' : 'single-voice';
  const noSharedVoice = roles !== undefined ? !allowSharedVoice : null;
  const missingBindingFields = [];
  if (roles !== undefined) {
    for (const meta of cast) {
      const missing = [];
      if (meta.memberId === null || meta.memberId === undefined) missing.push('memberId');
      if (meta.sampleSha256 === undefined || meta.sampleSha256 === null) missing.push('sampleSha256');
      if (missing.length > 0) missingBindingFields.push({ role: meta.role, fields: missing });
    }
  } else {
    missingBindingFields.push({ role: 'default', fields: ['roles', 'memberId', 'sampleSha256'] });
  }
  const castMetadataComplete = roles !== undefined ? missingBindingFields.length === 0 : false;
  const verifiedBindingFields = roles === undefined
    ? ['voiceId']
    : ['voiceId', ...(cast.every((m) => m.memberId !== null) ? ['memberId'] : []),
      ...(cast.every((m) => m.memberName !== null) ? ['memberName'] : []),
      ...(cast.every((m) => m.sampleSha256 !== undefined) ? ['sampleSha256'] : [])];
  const oneToOneStrict = roles !== undefined ? (noSharedVoice === true && castMetadataComplete) : false;
  return {
    entries,
    cast,
    castMode,
    noSharedVoice,
    castMetadataComplete,
    verifiedBindingFields,
    missingBindingFields,
    oneToOneStrict,
  };
}
function validateBatch(opts) {
  return analyzeBatch(opts).entries;
}
export function inspectVoiceCast({ voiceId, model = VOICE_MODELS[0], roles, chapters, pronunciation,
  allowSharedVoice = false, allowUnusedRoles = false } = {}) {
  if (roles === undefined || model !== undefined) validModel(model);
  const rawKey = process.env.DASHSCOPE_API_KEY;
  const safeKey = typeof rawKey === 'string' && rawKey.length >= 8 ? rawKey : '';
  const rules = pronunciationEntries(pronunciation, safeKey);
  const {
    entries,
    cast,
    castMode,
    noSharedVoice,
    castMetadataComplete,
    verifiedBindingFields,
    missingBindingFields,
    oneToOneStrict,
  } = analyzeBatch({ voiceId, model, roles, chapters, allowSharedVoice, allowUnusedRoles, key: safeKey });
  protectVoiceRecord(draftLineRecords(entries), safeKey);
  const spokenChars = entries.reduce((total, entry) =>
    total + Array.from(applyPronunciation(entry.text, rules, safeKey, VOICE_LIMITS.chapterChars)).length, 0);
  if (spokenChars > VOICE_LIMITS.batchChars) fail('应用发音词典后的总文本超过本地批次上限。');
  const report = {
    ok: true,
    castMode,
    oneToOneStrict,
    noSharedVoice,
    castMetadataComplete,
    verifiedBindingFields,
    missingBindingFields,
    allowUnusedRoles: Boolean(allowUnusedRoles),
    totalRoles: roles !== undefined ? cast.length : 1,
    totalChapters: entries.length,
    cast,
  };
  protectVoiceRecord(report, safeKey);
  return report;
}

export function createVoiceClient({ region, workspace, model = VOICE_MODELS[0], confirmCloud = false, authorizedVoice = false,
  transport = nativeTransport } = {}) {
  if (!VOICE_REGIONS.includes(region)) fail('请选择受支持的百炼地域。');
  if (typeof workspace !== 'string' || !workspacePattern.test(workspace)) fail('百炼业务空间 ID 格式无效。');
  validModel(model);
  const host = workspace + '.' + region + '.maas.aliyuncs.com';
  function ensureCloud(needsVoiceAuthorization = false) {
    if (confirmCloud !== true) fail('此操作会调用百炼；必须明确确认云端调用。');
    if (needsVoiceAuthorization && authorizedVoice !== true) fail('必须确认音色本人已授权复刻及本项目合成。');
    const apiKey = process.env.DASHSCOPE_API_KEY;
    if (!apiKey || !/^[A-Za-z0-9_.-]{8,512}$/u.test(apiKey)) fail('请在本机设置有效的 DASHSCOPE_API_KEY 环境变量。');
    return apiKey;
  }
  async function request(endpoint, payload, stream, needsVoiceAuthorization) {
    const key = ensureCloud(needsVoiceAuthorization);
    const body = JSON.stringify(payload);
    if (body.includes(key)) fail('请求正文包含本机 API Key，已拒绝发送。');
    const url = new URL('https://' + host + SERVICE + endpoint);
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, 'Content-Length': Buffer.byteLength(body) };
    if (stream) headers['X-DashScope-SSE'] = 'enable';
    let reply;
    try { reply = await transport(url, { headers, body }); } catch { fail('无法连接百炼官方接口。'); }
    if (!(Number.isInteger(reply.statusCode) && reply.statusCode >= 200 && reply.statusCode < 300)) {
      reply.body?.destroy?.();
      fail(providerFailure(reply.statusCode));
    }
    responseType(reply, stream ? 'text/event-stream' : 'application/json');
    try {
      if (stream) return await streamWav(reply.body);
      const json = safeDecode((await bytesFrom(reply.body, 1024 * 1024)).toString('utf8'));
      officialError(json);
      if (!plain(json.output)) fail('百炼响应缺少输出字段。');
      return json.output;
    } catch (error) {
      reply.body?.destroy?.();
      // Only expose messages generated locally by this module, never provider payloads or socket errors.
      if (error instanceof Error && /^(?:百炼|返回的 WAV|不是可识别的 PCM WAV|WAV|只接受完整的 PCM|合成音频超过本地大小限制)/u.test(error.message)) throw error;
      fail('无法验证百炼返回的音频或状态。');
    }
  }
  async function synth(voiceId, text, chosenModel, language, instruction) {
    validVoice(voiceId, chosenModel);
    validLanguage(language);
    return request('SpeechSynthesizer', { model: chosenModel, input: {
      text, voice: voiceId, format: 'wav', sample_rate: VOICE_LIMITS.outputRate, enable_aigc_tag: true,
      ...(language === undefined ? {} : { language_hints: [language] }),
      ...(instruction === undefined ? {} : { instruction }),
    } }, true, true);
  }
  return Object.freeze({
    async enroll({ wav, prefix, language = 'zh' }) {
      ensureCloud(true);
      if (typeof prefix !== 'string' || !/^[A-Za-z0-9]{1,10}$/u.test(prefix)) fail('音色前缀必须为 1–10 位字母或数字。');
      validLanguage(language);
      if (!safePath(wav).toLowerCase().endsWith('.wav')) fail('请提供本地 PCM WAV 录音。');
      const bytes = boundedLocalRead(wav, VOICE_LIMITS.inputWavBytes);
      const metadata = wavInfo(bytes);
      if (metadata.sampleRate < 16000 || metadata.seconds < 5 || metadata.seconds > 60) {
        fail('样本须为 16 kHz 以上、约 5–60 秒的 PCM WAV，并包含授权者连续、清晰的朗读。');
      }
      const sampleSha256 = createHash('sha256').update(bytes).digest('hex');
      const out = await request('customization', { model: 'voice-enrollment', input: {
        action: 'create_voice', target_model: model, prefix, audio: 'data:audio/wav;base64,' + bytes.toString('base64'), language_hints: [language],
      } }, false, true);
      return { voiceId: validVoice(out.voice_id, model), model, region, prefix, sampleSha256, status: 'enrollment_requested' };
    },
    async status({ voiceId }) {
      validVoice(voiceId, model);
      const out = await request('customization', { model: 'voice-enrollment', input: { action: 'query_voice', voice_id: voiceId } }, false, false);
      if (out.target_model !== model) fail('云端音色与所选模型不匹配。');
      return { voiceId, model, region, status: VOICE_STATUS.has(out.status) ? out.status : 'UNKNOWN' };
    },
    async preview({ voiceId, text, out, language, pronunciation, instruction }) {
      const key = ensureCloud(true);
      validText(text, VOICE_LIMITS.previewChars);
      validVoice(voiceId, model);
      const rules = pronunciationEntries(pronunciation, key);
      const spoken = applyPronunciation(text, rules, key, VOICE_LIMITS.previewChars);
      validInstruction(instruction);
      if (credentialPattern.test(text) || credentialPattern.test(spoken) || (instruction !== undefined && credentialPattern.test(instruction))) {
        fail('预览文本或表演提示包含疑似 API 密钥，已拒绝发送。');
      }
      const target = targetWav(out);
      const audio = await synth(voiceId, spoken, model, language, instruction);
      return { voiceId, model, region, status: 'complete', file: path.basename(target), ...exclusiveWav(target, audio) };
    },
    async batch({ voiceId, roles, chapters, outDir, pronunciation, allowSharedVoice = false, allowUnusedRoles = false, onProgress = () => {} }) {
      const key = ensureCloud(true);
      const rules = pronunciationEntries(pronunciation, key);
      const {
        entries: validated,
        cast,
        castMode,
        noSharedVoice,
        castMetadataComplete,
        verifiedBindingFields,
        missingBindingFields,
        oneToOneStrict,
      } = analyzeBatch({ voiceId, model, roles, chapters, allowSharedVoice, allowUnusedRoles, key });
      const entries = validated.map((entry) => ({
        ...entry, spoken: applyPronunciation(entry.text, rules, key, VOICE_LIMITS.chapterChars),
      }));
      const spokenChars = entries.reduce((total, entry) => total + Array.from(entry.spoken).length, 0);
      if (spokenChars > VOICE_LIMITS.batchChars) fail('应用发音词典后的总文本超过本地批次上限。');
      if (typeof onProgress !== 'function') fail('进度回调无效。');
      const recordPayload = protectVoiceRecord(draftLineRecords(entries), key);
      const manifest = {
        schemaVersion: 1, provider: 'alibaba-bailian', region, status: 'running', total: entries.length,
        recordsFile: recordsName, completed: 0, failed: 0, syntheticAudio: true,
        ...(roles === undefined ? {} : {
          castMode,
          oneToOneStrict,
          noSharedVoice,
          castMetadataComplete,
          verifiedBindingFields,
          missingBindingFields,
          cast: cast.map(({ chapterIds, ...meta }) => meta),
        }),
        chapters: entries.map((v) => ({
          id: v.id, role: v.role ?? null, model: v.model, voiceId: v.voiceId, status: 'pending',
        })),
      };
      protectVoiceRecord(manifest, key);
      const dir = freshOutputDirectory(outDir);
      fs.writeFileSync(path.join(dir, recordsName), recordPayload, { flag: 'wx', mode: 0o600 });
      writeManifest(dir, manifest);
      for (let i = 0; i < entries.length; i++) {
        const v = entries[i];
        const entry = manifest.chapters[i];
        entry.status = 'running';
        writeManifest(dir, manifest);
        onProgress({ id: v.id, role: v.role ?? null, status: entry.status, completed: manifest.completed, failed: manifest.failed, total: entries.length });
        try {
          const audio = await synth(v.voiceId, v.spoken, v.model, v.language, v.instruction);
          const filename = v.id + '.wav';
          Object.assign(entry, exclusiveWav(path.join(dir, filename), audio), { file: filename, status: 'complete' });
          manifest.completed++;
        } catch (error) {
          entry.status = 'failed';
          entry.error = error instanceof Error && /^(?:百炼|已拒绝|无法|返回的 WAV|WAV|只接受|不是可识别|合成音频超过本地大小限制)/u.test(error.message)
            ? error.message : '章节合成或本地保存失败。';
          manifest.failed++;
        }
        writeManifest(dir, manifest);
        onProgress({ id: v.id, role: v.role ?? null, status: entry.status, completed: manifest.completed, failed: manifest.failed, total: entries.length });
      }
      manifest.status = manifest.failed ? (manifest.completed ? 'partial' : 'failed') : 'complete';
      writeManifest(dir, manifest);
      return { manifestFile: manifestName, ...manifest };
    },
  });
}

const help = String.raw`
cinema-voice.mjs enroll --wav <file.wav> --prefix <alnum> [--language zh]
cinema-voice.mjs status --voice-id <id>
cinema-voice.mjs preview --voice-id <id> --text-file <text.txt> --out <new.wav> [--language zh] [--pronunciation <array.json>] [--instruction-file <notes.txt>]
cinema-voice.mjs check-cast --plan <plan.json> [--voice-id <id>] [--model <model>] [--allow-shared-voice] [--allow-unused-roles]
cinema-voice.mjs batch --plan <plan.json> --out-dir <new-dir> [--voice-id <id>] [--allow-shared-voice] [--allow-unused-roles]
cinema-voice.mjs --self-test
All online commands (enroll, status, preview, batch) require --region <cn-beijing|ap-southeast-1> --workspace <id> --confirm-cloud.
check-cast runs strictly offline (no API key or cloud access) to verify 1-to-1 role <-> team member <-> voiceId casting before synthesis.
enroll, preview and batch also require --authorized-voice; configure DASHSCOPE_API_KEY in the process environment.
The default --model is qwen-audio-3.1-tts-plus. --model also accepts qwen-audio-3.1-tts-flash.
Batch JSON v1 uses chapters with id/text and optional language/instruction (acting direction; separate from spoken text). In a multi-role batch, roles map IDs to
{voiceId, model, authorized:true} and optional casting metadata {roleName, memberId, memberName, sampleSha256}; each chapter must specify its role and --voice-id must be omitted.
By default batch/check-cast enforce strict 1-to-1 uniqueness across voiceId, memberId, memberName, and sampleSha256, and require every declared role to appear in chapters (override explicitly via --allow-shared-voice / --allow-unused-roles).
A batch plan can include pronunciation: [{term:"AI",reading:"人工智能"}]; preview accepts the same bare array.
Pronunciation is applied only to text sent for synthesis; chapter/caption text and the source file are unchanged.
Output parent must exist. Existing output files or directories are never overwritten.
`;
function cliArgs(args) {
  const command = args.shift();
  if (['--help', '-h', '--self-test'].includes(command) && !args.length) return { command };
  const online = ['--region', '--workspace', '--model', '--confirm-cloud', '--authorized-voice'];
  const map = new Map([
    ['enroll', { opts: ['--wav', '--prefix', '--language', ...online], switches: ['--confirm-cloud', '--authorized-voice'] }],
    ['status', { opts: ['--voice-id', ...online], switches: ['--confirm-cloud', '--authorized-voice'] }],
    ['preview', { opts: ['--voice-id', '--text-file', '--out', '--language', '--pronunciation', '--instruction-file', ...online], switches: ['--confirm-cloud', '--authorized-voice'] }],
    ['check-cast', { opts: ['--voice-id', '--plan', '--model', '--allow-shared-voice', '--allow-unused-roles'], switches: ['--allow-shared-voice', '--allow-unused-roles'] }],
    ['batch', { opts: ['--voice-id', '--plan', '--out-dir', '--allow-shared-voice', '--allow-unused-roles', ...online], switches: ['--confirm-cloud', '--authorized-voice', '--allow-shared-voice', '--allow-unused-roles'] }],
  ]);
  const spec = map.get(command);
  if (!spec) fail('未知语音命令，使用 --help 查看。');
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (Object.hasOwn(options, arg) || !spec.opts.includes(arg)) fail('命令参数无效或重复。');
    if (spec.switches.includes(arg)) options[arg] = true;
    else {
      const value = args[++i];
      if (typeof value !== 'string' || !value.trim() || value.startsWith('--')) fail('命令参数缺少值。');
      options[arg] = value;
    }
  }
  return { command, options };
}
async function main() {
  const { command, options } = cliArgs(process.argv.slice(2));
  if (command === '--help' || command === '-h') { console.log(help.trim()); return; }
  if (command === '--self-test') { await selfTest(); return; }
  const readBatchPlan = (planPath) => {
    const plan = safeDecode(boundedLocalRead(planPath, VOICE_LIMITS.planBytes).toString('utf8').replace(/^\uFEFF/u, ''));
    ownFields(plan, ['version', 'chapters', 'roles', 'pronunciation'], '章节计划');
    if (plan.version !== 1) fail('章节计划 version 必须为 1。');
    return plan;
  };
  if (command === 'check-cast') {
    if (!options['--plan']) fail('check-cast 需要指定 --plan <plan.json>。');
    const plan = readBatchPlan(options['--plan']);
    const report = inspectVoiceCast({
      voiceId: options['--voice-id'],
      model: options['--model'],
      roles: plan.roles,
      chapters: plan.chapters,
      pronunciation: plan.pronunciation,
      allowSharedVoice: options['--allow-shared-voice'] === true,
      allowUnusedRoles: options['--allow-unused-roles'] === true,
    });
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  const client = createVoiceClient({
    region: options['--region'], workspace: options['--workspace'], model: options['--model'],
    confirmCloud: options['--confirm-cloud'], authorizedVoice: options['--authorized-voice'],
  });
  let result;
  const voiceId = options['--voice-id'];
  if (command === 'enroll') result = await client.enroll({ wav: options['--wav'], prefix: options['--prefix'], language: options['--language'] });
  if (command === 'status') result = await client.status({ voiceId });
  if (command === 'preview' || command === 'batch') {
    if (options['--authorized-voice'] !== true || options['--confirm-cloud'] !== true) {
      fail('必须本地明确确认云端调用和音色已获授权。');
    }
    if (command === 'preview') {
      const text = boundedLocalRead(options['--text-file'], 4096).toString('utf8').replace(/^\uFEFF/u, '');
      const pronunciation = options['--pronunciation'] === undefined ? undefined
        : safeDecode(boundedLocalRead(options['--pronunciation'], VOICE_LIMITS.pronunciationBytes).toString('utf8').replace(/^\uFEFF/u, ''));
      const instruction=options['--instruction-file']===undefined?undefined:boundedLocalRead(options['--instruction-file'],1024).toString('utf8').trim();
      result = await client.preview({ voiceId, text, out: options['--out'], language: options['--language'], pronunciation, instruction });
    } else {
      const plan = readBatchPlan(options['--plan']);
      result = await client.batch({ voiceId, roles: plan.roles, chapters: plan.chapters, outDir: options['--out-dir'], pronunciation: plan.pronunciation,
        allowSharedVoice: options['--allow-shared-voice'] === true, allowUnusedRoles: options['--allow-unused-roles'] === true,
        onProgress: (current) => process.stderr.write('VOICE_PROGRESS ' + JSON.stringify(current) + '\n') });
      if (result.status !== 'complete') process.exitCode = 1;
    }
  }
  console.log(JSON.stringify(result, null, 2));
}

function syntheticWav(seconds) {
  const size = VOICE_LIMITS.outputRate * seconds * 2;
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(VOICE_LIMITS.outputRate, 24); wav.writeUInt32LE(VOICE_LIMITS.outputRate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(size, 40);
  return wav;
}
async function selfTest() {
  const model = VOICE_MODELS[0];
  const alternate = VOICE_MODELS[1];
  const voiceId = model + '-narrator-mock';
  const altVoiceId = alternate + '-student-mock';
  const sample = syntheticWav(5);
  const result = syntheticWav(1);
  const fakeKey = 'mock-only-replace-with-no-real-key';
  const originalEnv = process.env.DASHSCOPE_API_KEY;
  process.env.DASHSCOPE_API_KEY = fakeKey;
  const root = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(root, 'cinema-voice-test-'));
  const input = path.join(temp, 'sample.wav');
  fs.writeFileSync(input, sample, { flag: 'wx' });
  const received = [];
  const syntheticBody = (payload, mime = 'application/json', code = 200) => ({
    statusCode: code, headers: { 'content-type': mime }, body: [Buffer.from(payload)],
  });
  const mock = async (url, { headers, body }) => {
    const payload = JSON.parse(body);
    assert.equal(url.hostname, 'demo-workspace.cn-beijing.maas.aliyuncs.com');
    assert.equal(headers.Authorization, 'Bearer ' + fakeKey);
    assert.ok(!body.includes(fakeKey));
    received.push({ endpoint: url.pathname, payload });
    if (url.pathname.endsWith('/customization')) {
      if (payload.input.action === 'create_voice') {
        assert.equal(payload.input.target_model, model);
        assert.equal(payload.input.audio, 'data:audio/wav;base64,' + sample.toString('base64'));
        return syntheticBody(JSON.stringify({ output: { voice_id: voiceId } }));
      }
      assert.equal(payload.input.action, 'query_voice');
      assert.equal(payload.input.voice_id, voiceId);
      return syntheticBody(JSON.stringify({ output: { target_model: model, status: 'OK', resource_link: 'https://ignored.invalid/never' } }));
    }
    assert.ok(url.pathname.endsWith('/SpeechSynthesizer'));
    assert.equal(headers['X-DashScope-SSE'], 'enable');
    assert.equal(payload.input.enable_aigc_tag, true);
    assert.equal(payload.input.voice, payload.model === model ? voiceId : altVoiceId);
    if(payload.input.text==='这一次，我准备好了。')assert.equal(payload.input.instruction,'先压住情绪，语速慢，结尾坚定。');
    if (payload.input.text === '模拟失败') return syntheticBody('untrusted provider text', 'text/html', 429);
    const frame = (output) => 'event:result\r\ndata:' + JSON.stringify({ output }) + '\r\n\r\n';
    const sse = frame({ type: 'sentence-begin', original_text: '不写入报告' }) +
      frame({ type: 'sentence-synthesis', audio: { data: result.subarray(0, 210).toString('base64') } }) +
      frame({ type: 'sentence-synthesis', audio: { data: result.subarray(210).toString('base64') } }) +
      frame({ finish_reason: 'stop', audio: { url: 'https://ignored.invalid/never' } });
    const bytes = Buffer.from(sse);
    return { statusCode: 200, headers: { 'content-type': 'text/event-stream' }, body: [bytes.subarray(0, 17), bytes.subarray(17, 95), bytes.subarray(95)] };
  };
  const settings = { region: 'cn-beijing', workspace: 'demo-workspace', model, confirmCloud: true, authorizedVoice: true, transport: mock };
  try {
    assert.throws(() => createVoiceClient({ ...settings, workspace: '127.0.0.1' }));
    assert.throws(() => createVoiceClient({ ...settings, region: 'localhost' }));
    assert.equal(globalIPv4('127.0.0.1'), false);
    assert.equal(globalIPv4('169.254.169.254'), false);
    await assert.rejects(createVoiceClient({ ...settings, confirmCloud: false }).status({ voiceId }));
    await assert.rejects(createVoiceClient({ ...settings, authorizedVoice: false }).enroll({ wav: input, prefix: 'voice' }));
    assert.equal(received.length, 0);
    const client = createVoiceClient(settings);
    const enrolled = await client.enroll({ wav: input, prefix: 'voice' });
    assert.equal(enrolled.voiceId, voiceId);
    assert.equal(enrolled.prefix, 'voice');
    assert.equal(enrolled.sampleSha256, createHash('sha256').update(sample).digest('hex'));
    assert.equal((await client.status({ voiceId })).status, 'OK');
    const beforeKeyCheck = received.length;
    await assert.rejects(client.preview({ voiceId, text: '测试 ' + fakeKey, out: path.join(temp, 'blocked.wav') }), /已拒绝发送/u);
    assert.equal(received.length, beforeKeyCheck);
    const preview = path.join(temp, 'preview.wav');
    await client.preview({ voiceId, text: '测试', out: preview, instruction:'从好奇过渡到轻松。' });
    assert.equal(received.at(-1).payload.input.instruction,'从好奇过渡到轻松。');
    assert.equal(received.at(-1).payload.input.text,'测试');
    assert.deepEqual(fs.readFileSync(preview), result);
    await assert.rejects(client.preview({ voiceId, text: '测试', out: preview }));
    const rules = [{ term: 'AI', reading: '人工智能' }, { term: 'AI课程', reading: '智能课程' },
      { term: '智能', reading: '不要二次改读' }, { term: 'C++', reading: '西加加' }, { term: '🎬', reading: '开拍' }];
    const caption = 'AI课程使用AI和C++🎬';
    const expectedSpeech = '智能课程使用人工智能和西加加开拍';
    await client.preview({ voiceId, text: caption, pronunciation: rules, out: path.join(temp, 'dictionary-preview.wav') });
    assert.equal(received.at(-1).payload.input.text, expectedSpeech);
    assert.equal(caption, 'AI课程使用AI和C++🎬');
    await client.batch({voiceId,chapters:[{id:'acting',text:'这一次，我准备好了。',instruction:'先压住情绪，语速慢，结尾坚定。'}],outDir:path.join(temp,'acting')});
    assert.equal(received.at(-1).payload.input.text,'这一次，我准备好了。');
    const beforeActingReject=received.length;
    await assert.rejects(client.batch({voiceId,chapters:[{id:'badacting',text:'测试',instruction:'低声'.repeat(110)}],outDir:path.join(temp,'bad-acting')}),/表演提示/u);
    assert.equal(received.length,beforeActingReject);
    const beforePronunciationRejects = received.length;
    await assert.rejects(client.preview({ voiceId, text: '测试', out: path.join(temp, 'never-key.wav'),
      pronunciation: [{ term: '测试', reading: fakeKey }] }), /API Key/u);
    await assert.rejects(client.preview({ voiceId, text: '测试 ' + fakeKey, out: path.join(temp, 'never-hide-key.wav'),
      pronunciation: [{ term: fakeKey, reading: '不要提交' }] }), /API Key/u);
    await assert.rejects(client.preview({ voiceId, text: 'café', out: path.join(temp, 'never-duplicate.wav'),
      pronunciation: [{ term: 'é', reading: '甲' }, { term: 'e\u0301', reading: '乙' }] }), /重复/u);
    await assert.rejects(client.preview({ voiceId, text: '甲'.repeat(5), out: path.join(temp, 'never-expanded.wav'),
      pronunciation: [{ term: '甲', reading: '乙'.repeat(60) }] }), /200/u);
    assert.equal(received.length, beforePronunciationRejects);
    const sampleHashA = createHash('sha256').update(sample).digest('hex');
    const sampleHashB = createHash('sha256').update(Buffer.concat([sample, Buffer.from([1, 2])])).digest('hex');
    const roles = {
      narrator: { voiceId, model, authorized: true, roleName: '主讲人', memberId: 'zhangsan', memberName: '张三', sampleSha256: sampleHashA },
      student: { voiceId: altVoiceId, model: alternate, authorized: true, roleName: '提问学员', memberId: 'lisi', memberName: '李四', sampleSha256: sampleHashB },
    };
    await assert.rejects(client.batch({ roles, chapters: [{ id: 'bad', text: '测试' }], outDir: path.join(temp, 'never') }));
    // Default strict 1-to-1 guards reject shared voiceId / memberId / memberName / sampleSha256 and unused roles.
    assert.throws(() => validateBatch({
      model, roles: { narrator: roles.narrator, guest: { ...roles.narrator, roleName: '嘉宾' } },
      chapters: [{ id: 'first', role: 'narrator', text: '样本' }, { id: 'second', role: 'guest', text: '样本' }],
    }), /同一音色/u);
    assert.throws(() => validateBatch({
      model, roles: {
        narrator: roles.narrator,
        guest: { voiceId: altVoiceId, model: alternate, authorized: true, roleName: '嘉宾', memberId: 'zhangsan' },
      },
      chapters: [{ id: 'first', role: 'narrator', text: '样本' }, { id: 'second', role: 'guest', text: '样本' }],
    }), /同一成员编号/u);
    assert.throws(() => validateBatch({
      model, roles: {
        narrator: roles.narrator,
        guest: { voiceId: altVoiceId, model: alternate, authorized: true, roleName: '嘉宾', memberId: 'wangwu', memberName: '张三' },
      },
      chapters: [{ id: 'first', role: 'narrator', text: '样本' }, { id: 'second', role: 'guest', text: '样本' }],
    }), /同一成员/u);
    assert.throws(() => validateBatch({
      model, roles: {
        narrator: roles.narrator,
        guest: { voiceId: altVoiceId, model: alternate, authorized: true, roleName: '嘉宾', memberId: 'wangwu', memberName: '王五', sampleSha256: sampleHashA },
      },
      chapters: [{ id: 'first', role: 'narrator', text: '样本' }, { id: 'second', role: 'guest', text: '样本' }],
    }), /同一份干声样本/u);
    assert.throws(() => validateBatch({
      model,
      allowSharedVoice: true,
      roles: {
        narrator: roles.narrator,
        guest: { ...roles.student, roleName: '主讲人' },
      },
      chapters: [{ id: 'first', role: 'narrator', text: '样本' }, { id: 'second', role: 'guest', text: '样本' }],
    }), /角色显示名/u);
    assert.throws(() => validateBatch({
      model, roles, chapters: [{ id: 'only-one', role: 'narrator', text: '样本' }],
    }), /未分配台词/u);
    const sameVoice = validateBatch({
      model,
      allowSharedVoice: true,
      roles: { narrator: roles.narrator, guest: { ...roles.narrator, roleName: '特邀嘉宾', memberId: 'zhangsan', memberName: '张三' } },
      chapters: [{ id: 'first', role: 'narrator', text: '样本' }, { id: 'second', role: 'guest', text: '样本' }],
    });
    assert.equal(sameVoice[0].voiceId, sameVoice[1].voiceId);
    const castCheck = inspectVoiceCast({
      roles,
      chapters: [{ id: 'first', role: 'narrator', text: '开场AI' }, { id: 'second', role: 'student', text: '提问' }],
      pronunciation: rules,
    });
    assert.equal(castCheck.ok, true);
    assert.equal(castCheck.oneToOneStrict, true);
    assert.equal(castCheck.noSharedVoice, true);
    assert.equal(castCheck.castMetadataComplete, true);
    // M14: omitting memberId/sampleSha256 keeps simplified mode allowed, but marks castMetadataComplete/oneToOneStrict false
    const minimalCastCheck = inspectVoiceCast({
      roles: {
        narrator: { voiceId, model, authorized: true },
        student: { voiceId: altVoiceId, model: alternate, authorized: true },
      },
      chapters: [{ id: 'first', role: 'narrator', text: '开场' }, { id: 'second', role: 'student', text: '提问' }],
    });
    assert.equal(minimalCastCheck.ok, true);
    assert.equal(minimalCastCheck.noSharedVoice, true);
    assert.equal(minimalCastCheck.castMetadataComplete, false);
    assert.equal(minimalCastCheck.oneToOneStrict, false);
    assert.equal(minimalCastCheck.missingBindingFields.length, 2);
    // M14 single-voice default check: omitting roles must report single-voice & not claim strict 1-to-1
    const singleVoiceCheck = inspectVoiceCast({
      voiceId,
      model,
      chapters: [{ id: 'solo', text: '单音色旁白。' }],
    });
    assert.equal(singleVoiceCheck.ok, true);
    assert.equal(singleVoiceCheck.castMode, 'single-voice');
    assert.equal(singleVoiceCheck.noSharedVoice, null);
    assert.equal(singleVoiceCheck.castMetadataComplete, false);
    assert.equal(singleVoiceCheck.oneToOneStrict, false);
    // R3: credential-like memberId must be rejected without echoing the secret
    const fakeSecretMemberId = 'sk' + '-1234567890abcdef1234567890';
    let r3Err = '';
    try {
      inspectVoiceCast({
        roles: { narrator: { voiceId, model, authorized: true, memberId: fakeSecretMemberId } },
        chapters: [{ id: 'first', role: 'narrator', text: '测试' }],
      });
    } catch (e) {
      r3Err = String(e?.message || e);
    }
    assert.ok(r3Err.includes('API 密钥') && !r3Err.includes(fakeSecretMemberId), 'R3: memberId secret must be blocked without echo');
    assert.deepEqual(castCheck.cast.map((c) => [c.role, c.memberName, c.lineCount]), [['narrator', '张三', 1], ['student', '李四', 1]]);
    assert.equal(inspectVoiceCast({ roles, chapters: [{ id: 'only-one', role: 'narrator', text: '样本' }], allowUnusedRoles: true }).cast[1].lineCount, 0);
    // check-cast accepts uppercase SHA-256 (PowerShell Get-FileHash) normalized to lowercase and catches case-variant duplicate + hardcoded secrets
    const upperCastCheck = inspectVoiceCast({
      roles: {
        narrator: { ...roles.narrator, sampleSha256: sampleHashA.toUpperCase() },
        student: { ...roles.student, sampleSha256: sampleHashB.toUpperCase() },
      },
      chapters: [{ id: 'first', role: 'narrator', text: '开场' }, { id: 'second', role: 'student', text: '提问' }],
    });
    assert.equal(upperCastCheck.cast[0].sampleSha256, sampleHashA);
    assert.throws(() => validateBatch({
      model,
      roles: {
        narrator: roles.narrator,
        guest: { ...roles.student, sampleSha256: sampleHashA.toUpperCase() },
      },
      chapters: [{ id: 'first', role: 'narrator', text: '样本' }, { id: 'second', role: 'guest', text: '样本' }],
    }), /同一份干声样本/u);
    assert.throws(() => inspectVoiceCast({
      roles,
      chapters: [
        { id: 'first', role: 'narrator', text: '测试', instruction: 'sk' + '-1234567890abcdef1234567890' },
        { id: 'second', role: 'student', text: '正常台词' },
      ],
    }), /API 密钥/u);
    const progress = [];
    const outDir = path.join(temp, 'batch');
    const chapters = Object.freeze([Object.freeze({ id: 'one', text: '第一位的私有文案AI课程', role: 'narrator', instruction: '从犹豫渐入坚定。' }),
      Object.freeze({ id: 'two', text: '第二位的私有文案', role: 'student' }), Object.freeze({ id: 'three', text: '模拟失败', role: 'narrator' })]);
    const written = await client.batch({ roles, chapters, pronunciation: rules, outDir, onProgress: (item) => {
      progress.push(item);
      const snapshot = readVoiceBatchResult(outDir);
      assert.equal(snapshot.chapters.find(({ id }) => id === item.id).status, item.status);
    } });
    assert.equal(chapters[0].text, '第一位的私有文案AI课程');
    assert.equal(received.at(-3).payload.input.text, '第一位的私有文案智能课程');
    assert.equal(received.at(-3).payload.input.instruction, '从犹豫渐入坚定。');
    assert.equal(written.status, 'partial');
    assert.deepEqual([written.completed, written.failed], [2, 1]);
    assert.deepEqual(fs.readdirSync(outDir).filter((name) => name.includes('.tmp')), []);
    assert.equal(written.chapters[1].voiceId, altVoiceId);
    assert.deepEqual(fs.readFileSync(path.join(outDir, 'two.wav')), result);
    assert.equal(progress.length, 6);
    const persisted = readVoiceBatchResult(outDir);
    assert.equal(persisted.status, 'partial');
    assert.equal(persisted.oneToOneStrict, true);
    assert.deepEqual(persisted.cast.map((c) => [c.role, c.roleName, c.memberName, c.lineCount]), [
      ['narrator', '主讲人', '张三', 2],
      ['student', '提问学员', '李四', 1],
    ]);
    assert.deepEqual(persisted.chapters.map(({ status, audioAvailable }) => [status, audioAvailable]),
      [['complete', true], ['complete', true], ['failed', false]]);
    assert.equal(persisted.chapters[0].text, chapters[0].text);
    assert.equal(persisted.chapters[0].instruction, chapters[0].instruction ?? null);
    assert.equal(persisted.chapters[1].role, 'student');
    const savedRecords = fs.readFileSync(path.join(outDir, recordsName), 'utf8');
    assert.ok(savedRecords.includes('私有文案AI课程'));
    for (const value of [fakeKey, 'authorized', 'confirmCloud', '智能课程']) assert.ok(!savedRecords.includes(value));
    const verifiedAudio = readVoiceBatchAudio(outDir, 'two');
    assert.deepEqual(verifiedAudio.audio, result);
    assert.throws(() => readVoiceBatchAudio(outDir, '../one'));
    const tampered = Buffer.from(result); tampered[tampered.length - 1] = 12;
    fs.writeFileSync(path.join(outDir, 'two.wav'), tampered);
    assert.throws(() => readVoiceBatchAudio(outDir, 'two'), /不一致/u);
    fs.writeFileSync(path.join(outDir, 'two.wav'), result);
    const oldOut = path.join(temp, 'old-result'); fs.mkdirSync(oldOut);
    const oldManifest = { ...written };
    delete oldManifest.recordsFile; delete oldManifest.manifestFile; delete oldManifest.cast; delete oldManifest.oneToOneStrict;
    fs.writeFileSync(path.join(oldOut, manifestName), JSON.stringify(oldManifest));
    fs.writeFileSync(path.join(oldOut, 'one.wav'), result);
    const older = readVoiceBatchResult(oldOut);
    assert.equal(older.recordsFile, null);
    assert.equal(older.cast, null);
    assert.equal(older.oneToOneStrict, null);
    assert.equal(older.chapters[0].text, null);
    assert.equal(older.chapters[0].audioAvailable, true);
    assert.equal(older.chapters[1].audioAvailable, false);
    const blockedDir = path.join(temp, 'blocked-credential');
    const blockedPronDir = path.join(temp, 'blocked-pronunciation');
    const secretVal = 'sk' + '-1234567890abcdef1234567890';
    const beforeBlocked = received.length;
    await assert.rejects(client.batch({ voiceId, chapters: [{ id: 'bad', text: '原始稿', instruction: fakeKey }], outDir: blockedDir }), /API/u);
    await assert.rejects(client.preview({ voiceId, text: '测试', instruction: secretVal, out: path.join(temp, 'blocked-prev.wav') }), /API 密钥/u);
    assert.throws(() => inspectVoiceCast({ voiceId, chapters: [{ id: 'c1', text: '念出密语' }], pronunciation: [{ term: '密语', reading: secretVal }] }), /API 密钥/u);
    await assert.rejects(client.batch({ voiceId, chapters: [{ id: 'c1', text: '念出密语' }], pronunciation: [{ term: '密语', reading: secretVal }], outDir: blockedPronDir }), /API 密钥/u);
    assert.equal(received.length, beforeBlocked);
    assert.equal(fs.existsSync(blockedDir), false);
    assert.equal(fs.existsSync(blockedPronDir), false);
    const bigChunkB64 = Buffer.alloc(1024 * 1024).toString('base64');
    const bigSseFrame = 'event:result\r\ndata:' + JSON.stringify({ output: { type: 'sentence-synthesis', audio: { data: bigChunkB64 } } }) + '\r\n\r\n';
    const bigBody = Array.from({ length: 17 }, () => Buffer.from(bigSseFrame));
    const bigClient = createVoiceClient({
      ...settings,
      transport: async () => ({ statusCode: 200, headers: { 'content-type': 'text/event-stream' }, body: bigBody }),
    });
    const oversizeOut = path.join(temp, 'oversize-batch');
    const oversizeRes = await bigClient.batch({ voiceId, chapters: [{ id: 'big', text: '测试超限' }], outDir: oversizeOut });
    assert.equal(oversizeRes.status, 'failed');
    assert.equal(oversizeRes.chapters[0].error, '合成音频超过本地大小限制。');
    assert.equal(readVoiceBatchResult(oversizeOut).chapters[0].error, '合成音频超过本地大小限制。');
    const report = fs.readFileSync(path.join(outDir, manifestName), 'utf8');
    for (const value of ['私有文案', '智能课程', 'AI课程', '从犹豫渐入坚定。', fakeKey, 'untrusted provider text', 'https://']) assert.ok(!report.includes(value));
    const beforeMalformedWav = received.length;
    const badExtWav = Buffer.alloc(12 + 8 + 40 + 8 + sample.length - 44);
    badExtWav.write('RIFF', 0, 'ascii');
    badExtWav.writeUInt32LE(badExtWav.length - 8, 4);
    badExtWav.write('WAVEfmt ', 8, 'ascii');
    badExtWav.writeUInt32LE(40, 16);
    badExtWav.writeUInt16LE(0xfffe, 20);
    badExtWav.writeUInt16LE(1, 22);
    badExtWav.writeUInt32LE(VOICE_LIMITS.outputRate, 24);
    badExtWav.writeUInt32LE(VOICE_LIMITS.outputRate * 2, 28);
    badExtWav.writeUInt16LE(2, 32);
    badExtWav.writeUInt16LE(16, 34);
    badExtWav.writeUInt16LE(40, 36);
    badExtWav.writeUInt16LE(33, 38);
    badExtWav.writeUInt32LE(4, 40);
    Buffer.from('0100000000001000800000aa00389b71', 'hex').copy(badExtWav, 44);
    badExtWav.write('data', 60, 'ascii');
    badExtWav.writeUInt32LE(sample.length - 44, 64);
    const badExtPath = path.join(temp, 'bad_ext_cb40.wav');
    fs.writeFileSync(badExtPath, badExtWav);
    assert.throws(() => wavInfo(badExtWav), /WAV/u);
    await assert.rejects(client.enroll({ wav: badExtPath, prefix: 'voice' }), /WAV/u);
    const badFmt17Wav = Buffer.alloc(12 + 8 + 18 + 8 + sample.length - 44);
    badFmt17Wav.write('RIFF', 0, 'ascii');
    badFmt17Wav.writeUInt32LE(badFmt17Wav.length - 8, 4);
    badFmt17Wav.write('WAVEfmt ', 8, 'ascii');
    badFmt17Wav.writeUInt32LE(17, 16);
    badFmt17Wav.writeUInt16LE(1, 20);
    badFmt17Wav.writeUInt16LE(1, 22);
    badFmt17Wav.writeUInt32LE(VOICE_LIMITS.outputRate, 24);
    badFmt17Wav.writeUInt32LE(VOICE_LIMITS.outputRate * 2, 28);
    badFmt17Wav.writeUInt16LE(2, 32);
    badFmt17Wav.writeUInt16LE(16, 34);
    badFmt17Wav.write('data', 38, 'ascii');
    badFmt17Wav.writeUInt32LE(sample.length - 44, 42);
    const badFmt17Path = path.join(temp, 'bad_fmt17.wav');
    fs.writeFileSync(badFmt17Path, badFmt17Wav);
    assert.throws(() => wavInfo(badFmt17Wav), /WAV/u);
    await assert.rejects(client.enroll({ wav: badFmt17Path, prefix: 'voice' }), /WAV/u);
    // #19: WAVE_FORMAT_EXTENSIBLE with wValidBitsPerSample=0 or 8 must be rejected; 16 accepted
    const buildExt16Wav = (validBits) => {
      const buf = Buffer.alloc(12 + 8 + 40 + 8 + sample.length - 44);
      buf.write('RIFF', 0, 'ascii');
      buf.writeUInt32LE(buf.length - 8, 4);
      buf.write('WAVEfmt ', 8, 'ascii');
      buf.writeUInt32LE(40, 16);
      buf.writeUInt16LE(0xfffe, 20);
      buf.writeUInt16LE(1, 22);
      buf.writeUInt32LE(VOICE_LIMITS.outputRate, 24);
      buf.writeUInt32LE(VOICE_LIMITS.outputRate * 2, 28);
      buf.writeUInt16LE(2, 32);
      buf.writeUInt16LE(16, 34);
      buf.writeUInt16LE(22, 36);
      buf.writeUInt16LE(validBits, 38);
      buf.writeUInt32LE(4, 40);
      Buffer.from('0100000000001000800000aa00389b71', 'hex').copy(buf, 44);
      buf.write('data', 60, 'ascii');
      buf.writeUInt32LE(sample.length - 44, 64);
      return buf;
    };
    assert.throws(() => wavInfo(buildExt16Wav(0)), /有效位深|WAV/u);
    assert.throws(() => wavInfo(buildExt16Wav(8)), /有效位深|WAV/u);
    assert.equal(wavInfo(buildExt16Wav(16)).sampleRate, VOICE_LIMITS.outputRate);
    // #20: NFC pronunciation rules must match NFD decomposed input text
    const nfcPronRules = pronunciationEntries([{ term: 'caf\u00e9', reading: '咖啡馆' }], fakeKey);
    assert.equal(applyPronunciation('去 cafe\u0301 喝茶', nfcPronRules, fakeKey, VOICE_LIMITS.previewChars), '去 咖啡馆 喝茶');
    assert.equal(received.length, beforeMalformedWav);
    let redirectCalls = 0;
    await assert.rejects(createVoiceClient({ ...settings, transport: async () => {
      redirectCalls++;
      return { statusCode: 302, headers: { location: 'http://127.0.0.1/' }, body: [] };
    } }).status({ voiceId }), /重定向/u);
    assert.equal(redirectCalls, 1);
    console.log('CINEMA_VOICE_SELFTEST_OK=1 (synthetic assets and mocked transport only)');
  } finally {
    if (originalEnv === undefined) delete process.env.DASHSCOPE_API_KEY;
    else process.env.DASHSCOPE_API_KEY = originalEnv;
    if (path.dirname(temp) === root && path.basename(temp).startsWith('cinema-voice-test-') &&
      path.relative(temp, fs.realpathSync(temp)) === '') fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.relative(path.resolve(process.argv[1]), fileURLToPath(import.meta.url)) === '') {
  main().catch((error) => {
    const rawKey = process.env.DASHSCOPE_API_KEY;
    const safeKey = typeof rawKey === 'string' && rawKey.length >= 8 ? rawKey : '';
    const msg = error instanceof Error && !/^(?:ENOENT|EEXIST|EACCES|EPERM|EINVAL|EBUSY):/u.test(error.message)
      ? redactSecretText(error.message, safeKey)
      : '无法读取或保存本地语音文件。';
    console.error('[FAIL] ' + msg);
    process.exitCode = 1;
  });
}
