import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { installMergeDrag } from '../public/merge-drag.js';

const require = createRequire(new URL('../../portal/package.json', import.meta.url));
const { JSDOM } = require('jsdom');

test('merge drag uses pointer events and leaves wheel scrolling to the browser', async () => {
  const dom = new JSDOM('<table><tbody id="body"><tr><td><span data-drag="AAPL">handle</span></td></tr><tr><td data-group-drop="MSFT">target</td></tr></tbody></table>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  const { document, Event, MouseEvent } = dom.window;
  const root = document.getElementById('body');
  const handle = root.querySelector('[data-drag]');
  const target = root.querySelector('[data-group-drop]');
  document.elementFromPoint = () => target;
  const merged = [];
  const drag = installMergeDrag({ root, canEdit: () => true, onMerge: (src, dst) => { merged.push([src, dst]); } });
  const pointer = (node, type, props = {}) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 40, clientY: 60, ...props });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    node.dispatchEvent(event);
    return event;
  };
  try {
    pointer(handle, 'pointerdown', { clientX: 10, clientY: 10 });
    pointer(document, 'pointermove', { clientX: 40, clientY: 60 });
    assert.equal(document.body.classList.contains('sm-merge-dragging'), true);
    assert.equal(target.classList.contains('sm-group-drop-active'), true);
    const wheel = new Event('wheel', { bubbles: true, cancelable: true });
    Object.defineProperties(wheel, { clientX: { value: 40 }, clientY: { value: 60 }, deltaY: { value: 120 } });
    dom.window.dispatchEvent(wheel);
    assert.equal(wheel.defaultPrevented, false);
    pointer(document, 'pointerup', { clientX: 40, clientY: 60 });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(merged, [['AAPL', 'MSFT']]);
    assert.equal(document.body.classList.contains('sm-merge-dragging'), false);
    assert.equal(target.classList.contains('sm-group-drop-active'), false);
  } finally {
    drag.destroy();
    dom.window.close();
  }
});
