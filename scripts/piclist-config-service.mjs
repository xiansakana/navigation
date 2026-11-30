import { stdin, stdout } from 'node:process';
import { writePiclistConfig } from '../portal/src/piclist-admin.js';
import { readLocalJsonRequest } from '../portal/src/local-json-control.js';
import { piclistConfigRequestLimit, piclistConfigUnavailable } from '../portal/src/piclist-config-client.js';

const invalid = 'PicList 配置请求无效';
const fields = new Set(['bucketName', 'region', 'endpoint', 'urlPrefix', 'uploadPath', 'acl', 'accessKeyID',
  'secretAccessKey', 'pathStyleAccess', 'disableBucketPrefixToURL', 'renamePluginEnabled']);
const validationError = /^(?:桶名称|区域|S3 端点|外链前缀|上传路径|ACL|Access Key ID|Secret Access Key)(?:不能为空|格式不正确|过长|不是合法 URL|仅支持 HTTP\/HTTPS|不能包含账号密码)$/;

try {
  const timer = setTimeout(() => stdin.destroy(), 4000);
  const request = await readLocalJsonRequest(stdin, piclistConfigRequestLimit, invalid).finally(() => clearTimeout(timer));
  const input = request?.input;
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(request).length !== 2
    || !Object.hasOwn(request, 'operation') || Object.keys(input).some(name => !fields.has(name))) throw new Error(invalid);
  let value;
  if (request.operation === 'health' && Object.keys(input).length === 0) value = { ready: true };
  else if (request.operation === 'save') value = writePiclistConfig(input, { grantPortalRead: process.env.NAVIGATION_PICLIST_CONFIG_PORTAL_READ === '1' });
  else throw new Error(invalid);
  stdout.write(JSON.stringify({ ok: true, value }));
} catch (error) {
  const message = error?.message;
  const safe = [invalid, 'PicList 未配置当前上传器', '未找到 PicList 配置文件'].includes(message) || validationError.test(message);
  stdout.write(JSON.stringify({ ok: false, error: safe ? message : piclistConfigUnavailable }));
}
