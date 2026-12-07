// Backwards compatible alias. The implementation lives in the shared pager so
// knowledge notes and mingli cases cannot drift apart again.
export { createOffsetPager as createNotePager, DEFAULT_PAGE_SIZE } from '../ui/pager.js';

/** True when an element that actually scrolls has reached its bottom. */
export function listAtBottom(element, threshold = 24) {
  if (!element) return false;
  const scrollHeight = Number(element.scrollHeight);
  const scrollTop = Number(element.scrollTop);
  const clientHeight = Number(element.clientHeight);
  if (![scrollHeight, scrollTop, clientHeight].every(Number.isFinite) || scrollHeight <= clientHeight) return false;
  return scrollHeight - scrollTop - clientHeight <= threshold;
}
