import { stdin, stdout } from 'node:process';
import { codexConfig } from '../shared/runtime-config.js';
import { readCodexCatalog, readCodexStatus, writeCodexDefaults } from '../shared/codex/codex-control.js';
import { readCodexUsage } from '../shared/codex/codex-usage.js';
import { nativeSessionReader } from '../portal/src/codex-server-sessions.js';
import { codexControlRequestLimit, codexControlResponseLimit } from '../portal/src/codex-control-socket.js';

const invalid = 'Codex 控制请求无效';
const unavailable = '服务器 Codex 控制服务暂不可用';
const safeErrors = new Set([
  invalid, '设置版本无效，请刷新页面后保存', '服务器设置已变化，请刷新后重新保存',
  '只允许设置模型和推理强度', '请选择服务器返回的可用模型', '请选择模型和对应的推理强度',
  '当前默认模型不在可用列表，请先选择可用模型', 'Codex CLI 请求失败，请检查服务器登录、版本及连接后重试。',
  '额度查询失败：服务器 ChatGPT 登录已失效，请在服务器重新登录 Codex 后重试。',
  '服务器未返回可用模型，请检查CLI登录状态。'
]);

function exactKeys(input, keys) {
  return input && typeof input === 'object' && !Array.isArray(input)
    && Object.keys(input).length === keys.length && keys.every(key => Object.hasOwn(input, key));
}

async function readRequest(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > codexControlRequestLimit) break;
    const end = chunk.indexOf(10);
    if (end === -1) chunks.push(chunk);
    else {
      if (end !== chunk.length - 1) break;
      chunks.push(chunk.subarray(0, end));
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { break; }
    }
  }
  throw new Error(invalid);
}

export async function runCodexControl(request, { load = codexConfig, catalog = readCodexCatalog,
  status = readCodexStatus, usage = readCodexUsage, writeDefaults = writeCodexDefaults, sessions = nativeSessionReader() } = {}) {
  if (!exactKeys(request, ['operation', 'input'])) throw new Error(invalid);
  const { operation, input } = request;
  switch (operation) {
    case 'health':
      if (!exactKeys(input, [])) throw new Error(invalid);
      return { ready: true };
    case 'catalog':
    case 'status':
    case 'usage':
      if (!exactKeys(input, [])) throw new Error(invalid);
      return { catalog, status, usage }[operation](load() || {});
    case 'writeDefaults':
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['model', 'effort', 'version'].includes(key))) throw new Error(invalid);
      return writeDefaults(load() || {}, input);
    case 'listSessions':
    case 'readSession':
      if (!exactKeys(input, operation === 'readSession' ? ['id', 'archived', 'cursor'] : ['archived', 'cursor'])
        || typeof input.archived !== 'boolean' || typeof input.cursor !== 'string' || input.cursor.length > 8192
        || operation === 'readSession' && (typeof input.id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(input.id))) throw new Error(invalid);
      return sessions[operation === 'readSession' ? 'detail' : 'list'](load() || {}, input);
    default: throw new Error(invalid);
  }
}

if (import.meta.main) {
  try {
    const timer = setTimeout(() => stdin.destroy(), 4000);
    const request = await readRequest(stdin).finally(() => clearTimeout(timer));
    const value = await runCodexControl(request);
    const response = JSON.stringify({ ok: true, value });
    if (Buffer.byteLength(response) > codexControlResponseLimit) throw new Error(unavailable);
    stdout.write(response);
  } catch (error) {
    const message = error?.message;
    stdout.write(JSON.stringify({ ok: false, error: safeErrors.has(message) || /^该模型不支持此推理强度，可选：[a-z0-9_、-]{0,300}$/.test(message) ? message : unavailable }));
  }
}
