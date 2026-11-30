import { requestLocalJsonControl } from './local-json-control.js';

export const piclistConfigRequestLimit = 64 * 1024;
export const piclistConfigUnavailable = 'PicList 配置保存服务暂不可用';

export function requestPiclistConfig(path, operation, input = {}) {
  return requestLocalJsonControl(path, { operation, input }, {
    requestLimit: piclistConfigRequestLimit, responseLimit: 16 * 1024,
    timeout: 12000, unavailable: piclistConfigUnavailable
  });
}
