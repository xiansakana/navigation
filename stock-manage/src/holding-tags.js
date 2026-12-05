export const holdingTagPrefix = 'holding-tag:';
export const holdingTagKey = (symbol, accountId) => holdingTagPrefix + JSON.stringify([symbol, accountId || '']);

export function normalizeHoldingTag(tag) {
  if (typeof tag !== 'string') throw new Error('请填写标签名称');
  const name = tag.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if ([...name].length > 24 || /\p{Cc}/u.test(name)) throw new Error('标签名称最多 24 个字，且不能含控制字符');
  return name;
}
