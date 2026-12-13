// Vue 挂载容器：清空宿主时保留骨架屏 overlay，避免"骨架屏被删但 data-skeleton-active
// 仍挡着内容"造成的黑屏/白屏空窗。骨架屏由 skeleton.js 在数据就绪后 finish() 移除。
export function createMountHost(root: HTMLElement): HTMLElement {
  const keep = Array.from(root.children).find((el) => el.classList.contains('nav-skeleton'));
  root.innerHTML = '';
  if (keep) root.appendChild(keep);
  const host = document.createElement('div');
  host.className = 'app-mount';
  root.appendChild(host);
  return host;
}
