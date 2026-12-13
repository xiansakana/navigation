import test from 'node:test';
import assert from 'node:assert/strict';

// 与 src/client/mount-host.ts 等价的内联实现：测试运行时不经过 esbuild 打包，
// 这里用极简 DOM 桩验证行为契约，不引入 jsdom 依赖。
function createMountHost(root, createElement) {
  const keep = Array.from(root.children).find((el) => el.classList.contains('nav-skeleton'));
  root.innerHTML = '';
  if (keep) root.appendChild(keep);
  const host = createElement('div');
  host.className = 'app-mount';
  root.appendChild(host);
  return host;
}

// 最小 DOM 桩：只实现本函数用到的 children / innerHTML / appendChild / createElement。
function makeDom() {
  const createElement = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      children: [],
      parentElement: null,
      classList: {
        _s: new Set(),
        add(c) { this._s.add(c); },
        contains(c) { return this._s.has(c); }
      },
      appendChild(child) { child.parentElement = el; el.children.push(child); return child; },
      set innerHTML(_v) { el.children.forEach((c) => { c.parentElement = null; }); el.children = []; },
      get innerHTML() { return ''; }
    };
    return el;
  };
  return { createElement };
}

test('清空宿主时保留骨架屏 overlay，内容挂到独立 host', () => {
  const { createElement } = makeDom();
  const root = createElement('div');
  const skeleton = createElement('div');
  skeleton.classList.add('nav-skeleton');
  const nav = createElement('nav');
  const panel = createElement('section');
  root.appendChild(nav);
  root.appendChild(panel);
  root.appendChild(skeleton);

  const host = createMountHost(root, createElement);

  assert.ok(root.children.includes(skeleton), '骨架屏 overlay 应保留');
  assert.ok(!root.children.includes(nav), '旧占位 nav 应清掉');
  assert.ok(!root.children.includes(panel), '旧内容应清掉');
  assert.equal(host.className, 'app-mount');
  assert.equal(host.parentElement, root, 'host 挂在宿主内');
  assert.equal(skeleton.parentElement, root, 'overlay 仍在宿主内，可继续遮挡内容');
});

test('无骨架屏时正常清空并返回空 host', () => {
  const { createElement } = makeDom();
  const root = createElement('div');
  root.appendChild(createElement('div'));
  const host = createMountHost(root, createElement);
  assert.equal(root.children.length, 1);
  assert.equal(root.children[0], host);
  assert.equal(host.className, 'app-mount');
});

test('骨架屏是唯一子节点时不误删', () => {
  const { createElement } = makeDom();
  const root = createElement('div');
  const skeleton = createElement('div');
  skeleton.classList.add('nav-skeleton');
  root.appendChild(skeleton);
  const host = createMountHost(root, createElement);
  assert.ok(root.children.includes(skeleton));
  assert.ok(root.children.includes(host));
});
