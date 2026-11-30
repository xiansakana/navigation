/**
 * Pointer-based merge drag for holdings rows.
 *
 * Native HTML5 drag operations swallow wheel events, so a user cannot scroll a
 * long holdings table while holding a row to merge it. This helper keeps the
 * same drag-to-merge interaction on pointer events, which leaves wheel scrolling
 * to the browser, and adds a ghost and drop target highlight.
 */
export function installMergeDrag({
  root = document,
  canEdit = () => true,
  onMerge,
  sourceSelector = '[data-drag]',
  targetSelector = '[data-group-drop]',
  threshold = 4,
} = {}) {
  const doc = root.ownerDocument || root;
  const win = doc.defaultView;
  if (!win) return { destroy() {} };

  let source = '';
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let active = false;
  let target = null;
  let ghost = null;

  function clearTarget() {
    if (target) target.classList.remove('sm-group-drop-active');
    target = null;
  }

  function targetAt(x, y) {
    const element = doc.elementFromPoint ? doc.elementFromPoint(x, y) : null;
    return element?.closest?.(targetSelector) || null;
  }

  function updateTarget(x, y) {
    const next = targetAt(x, y);
    if (next === target) return;
    clearTarget();
    target = next;
    target?.classList.add('sm-group-drop-active');
  }

  function moveGhost(x, y) {
    if (!ghost) return;
    ghost.style.transform = `translate(${x + 12}px, ${y + 12}px)`;
  }

  function cleanup() {
    win.removeEventListener('pointermove', onPointerMove, true);
    win.removeEventListener('pointerup', onPointerUp, true);
    win.removeEventListener('pointercancel', onPointerCancel, true);
    win.removeEventListener('wheel', onWheel, true);
    win.removeEventListener('keydown', onKeydown);
    win.removeEventListener('blur', onPointerCancel);
    doc.body?.classList.remove('sm-merge-dragging');
    clearTarget();
    ghost?.remove();
    ghost = null;
    source = '';
    pointerId = null;
    active = false;
  }

  function onPointerDown(event) {
    if (event.button !== 0 || !canEdit()) return;
    const handle = event.target?.closest?.(sourceSelector);
    if (!handle?.dataset.drag) return;
    source = handle.dataset.drag;
    pointerId = event.pointerId ?? null;
    startX = lastX = event.clientX;
    startY = lastY = event.clientY;
    active = false;
    event.preventDefault();
    win.addEventListener('pointermove', onPointerMove, { capture: true, passive: false });
    win.addEventListener('pointerup', onPointerUp, true);
    win.addEventListener('pointercancel', onPointerCancel, true);
    win.addEventListener('wheel', onWheel, { capture: true, passive: true });
    win.addEventListener('keydown', onKeydown);
    win.addEventListener('blur', onPointerCancel);
  }

  function onPointerMove(event) {
    if (pointerId !== null && event.pointerId !== undefined && event.pointerId !== pointerId) return;
    lastX = event.clientX;
    lastY = event.clientY;
    if (!active && Math.hypot(lastX - startX, lastY - startY) < threshold) return;
    if (!active) {
      active = true;
      doc.body?.classList.add('sm-merge-dragging');
      ghost = doc.createElement('div');
      ghost.className = 'sm-merge-ghost';
      ghost.textContent = '合并 ' + source;
      doc.body?.appendChild(ghost);
    }
    event.preventDefault();
    moveGhost(lastX, lastY);
    updateTarget(lastX, lastY);
  }

  function onWheel(event) {
    if (!active) return;
    const x = event.clientX ?? lastX;
    const y = event.clientY ?? lastY;
    const schedule = win.requestAnimationFrame || (callback => win.setTimeout(callback, 0));
    schedule(() => updateTarget(x, y));
  }

  function onPointerUp(event) {
    if (pointerId !== null && event.pointerId !== undefined && event.pointerId !== pointerId) return;
    const wasActive = active;
    const src = source;
    const dropTarget = wasActive ? targetAt(event.clientX, event.clientY) : null;
    const dst = dropTarget?.dataset.groupDrop || '';
    cleanup();
    if (wasActive && src && dst && src !== dst) {
      try { void Promise.resolve(onMerge?.(src, dst)).catch(() => {}); } catch { /* caller handles errors */ }
    }
  }

  function onPointerCancel() { cleanup(); }
  function onKeydown(event) { if (event.key === 'Escape') cleanup(); }

  root.addEventListener('pointerdown', onPointerDown, true);
  return {
    destroy() {
      root.removeEventListener('pointerdown', onPointerDown, true);
      cleanup();
    },
  };
}
