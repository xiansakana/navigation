import { requestLocalJsonControl } from './local-json-control.js';

export const codexControlRequestLimit = 64 * 1024;
export const codexControlResponseLimit = 16 * 1024 * 1024;

export function requestCodexControl(path, operation, input = {}) {
  return requestLocalJsonControl(path, { operation, input }, {
    requestLimit: codexControlRequestLimit, responseLimit: codexControlResponseLimit,
    timeout: 70000, unavailable: '服务器 Codex 控制服务暂不可用'
  });
}
