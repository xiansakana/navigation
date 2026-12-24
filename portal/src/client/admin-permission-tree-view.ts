import { createApp, h, shallowRef, type VNode } from 'vue';

interface Permission {
  id: string;
  name: string;
  action?: string;
  resource?: string;
  serviceId?: string;
  feature?: string;
  featureGroup?: string;
  columnKey?: string;
  permissionPath?: string[];
}

interface Menu {
  id: string;
  title?: string;
  icon?: string;
  path?: string;
  url?: string;
  sort?: number;
  enabled?: boolean;
  serviceId?: string;
}

export interface AdminRole {
  id: string;
  name: string;
  description?: string;
  permissions?: string[];
}

export interface Rbac {
  menus?: Menu[];
  permissions?: Permission[];
  roles?: AdminRole[];
  users?: any[];
}

interface ResourceNode {
  kind: 'resource';
  title: string;
  view: Permission | null;
  edit: Permission | null;
}

interface ServiceNode {
  kind: 'service';
  serviceId: string;
  menu: Menu | null;
  title: string;
  icon: string;
  path: string;
  enabled: boolean;
  view: Permission | null;
  edit: Permission | null;
  features: Permission[];
}

interface FeatureBranch {
  title: string;
  permissions: Permission[];
  children: FeatureBranch[];
}

const title = (permission: Permission | null) => {
  if (!permission) return '';
  return String(permission.name || '')
    .replace(/^查看[「"]?/, '')
    .replace(/^编辑[「"]?/, '')
    .replace(/[」"]?$/, '')
    .trim() || permission.name;
};

function buildPermissionTree(rbac: Rbac): { title: string; children: (ResourceNode | ServiceNode)[] }[] {
  const menus = (rbac.menus || []).filter(menu => menu.id !== 'menu_admin');
  const system = new Map<string, ResourceNode>();
  const services = new Map<string, { serviceId: string; view: Permission | null; edit: Permission | null; features: Permission[] }>();

  (rbac.permissions || []).forEach(permission => {
    if (permission.feature && permission.serviceId) {
      if (!services.has(permission.serviceId)) services.set(permission.serviceId, { serviceId: permission.serviceId, view: null, edit: null, features: [] });
      services.get(permission.serviceId)!.features.push(permission);
      return;
    }
    if (permission.serviceId) {
      if (!services.has(permission.serviceId)) services.set(permission.serviceId, { serviceId: permission.serviceId, view: null, edit: null, features: [] });
      if (permission.action === 'view') services.get(permission.serviceId)!.view = permission;
      if (permission.action === 'edit') services.get(permission.serviceId)!.edit = permission;
      return;
    }
    const key = permission.resource || permission.id.replace(/:(view|edit)$/, '');
    if (!system.has(key)) system.set(key, { kind: 'resource', title: title(permission), view: null, edit: null });
    const node = system.get(key)!;
    if (permission.action === 'view') { node.view = permission; node.title = title(permission); }
    if (permission.action === 'edit') { node.edit = permission; if (!node.title) node.title = title(permission); }
  });

  const serviceNodes: ServiceNode[] = [];
  const seen = new Set<string>();
  menus.slice().sort((a, b) => (a.sort || 0) - (b.sort || 0)).forEach(menu => {
    if (!menu.serviceId || !services.has(menu.serviceId)) return;
    seen.add(menu.serviceId);
    const service = services.get(menu.serviceId)!;
    serviceNodes.push({
      kind: 'service', serviceId: menu.serviceId, menu,
      title: menu.title || title(service.view || { name: menu.serviceId } as Permission),
      icon: menu.icon || '📦', path: menu.path || menu.url || '', enabled: menu.enabled !== false,
      view: service.view, edit: service.edit, features: service.features || []
    });
  });
  services.forEach((service, serviceId) => {
    if (seen.has(serviceId)) return;
    serviceNodes.push({
      kind: 'service', serviceId, menu: null,
      title: serviceId === 'blog' ? '首页博客' : title(service.view || { name: serviceId } as Permission),
      icon: serviceId === 'blog' ? '📝' : '📦', path: serviceId === 'blog' ? '/' : '', enabled: true,
      view: service.view, edit: service.edit, features: service.features || []
    });
  });

  return [
    { title: '系统', children: [...system.values()] },
    { title: '服务菜单与功能', children: serviceNodes }
  ];
}

const holdingsFieldOrder = ['type', 'symbol', 'shares', 'cost', 'price', 'pnl', 'pnlPct', 'dailyPnl', 'dailyPnlPct', 'position', 'weight', 'target', 'optinfo', 'signal', 'actions'];

function splitServiceFeatures(features: Permission[]) {
  const buttons: Permission[] = [], fields: Permission[] = [];
  (features || []).forEach(permission => {
    if (permission.featureGroup === 'holdings-field' || (permission.feature && permission.feature.indexOf('col-') === 0)) fields.push(permission);
    else buttons.push(permission);
  });
  fields.sort((a, b) => {
    const ak = a.columnKey || String(a.feature || '').replace(/^col-/, '');
    const bk = b.columnKey || String(b.feature || '').replace(/^col-/, '');
    return holdingsFieldOrder.indexOf(ak) - holdingsFieldOrder.indexOf(bk);
  });
  return { buttons, fields };
}

function buildFeatureHierarchy(features: Permission[]): FeatureBranch[] {
  const root: FeatureBranch[] = [];
  (features || []).forEach(permission => {
    const path = Array.isArray(permission.permissionPath) && permission.permissionPath.length ? permission.permissionPath : ['其他页面功能'];
    let level = root;
    let node: FeatureBranch | null = null;
    path.forEach(item => {
      node = level.find(child => child.title === item) || null;
      if (!node) { node = { title: item, permissions: [], children: [] }; level.push(node); }
      level = node.children;
    });
    node!.permissions.push(permission);
  });
  return root;
}

function collectTreeKeys(rbac: Rbac): Set<string> {
  const keys = new Set<string>();
  buildPermissionTree(rbac).forEach(group => {
    if (group.title === '系统') return;
    (group.children as ServiceNode[]).forEach(node => {
      const hasChildren = !!(node.view || node.edit || (node.features && node.features.length));
      if (!hasChildren) return;
      const key = 'service:' + node.serviceId;
      keys.add(key);
      const split = splitServiceFeatures(node.features || []);
      if (!split.buttons.length) return;
      const walk = (branches: FeatureBranch[], prefix: string) => branches.forEach(branch => {
        const branchKey = prefix + ':' + branch.title;
        keys.add(branchKey);
        walk(branch.children, branchKey);
      });
      walk(buildFeatureHierarchy(split.buttons), key);
    });
  });
  return keys;
}

export function mountPermissionTree(host: HTMLElement, options: { legend?: string } = {}) {
  const model = shallowRef<{ mode: 'readonly' | 'edit'; role: AdminRole | null; rbac: Rbac }>({ mode: 'readonly', role: null, rbac: {} });
  const collapsed = shallowRef<Set<string>>(new Set());
  const query = shallowRef('');
  const selectedCount = shallowRef(0);

  const needle = () => query.value.trim().toLowerCase();
  const norm = (value: unknown) => String(value ?? '').toLowerCase();

  // 折叠状态完全由用户控制：输入搜索词时清空 collapsed 让命中项默认展开，
  // 之后用户仍可手动收起任意分支；清空搜索框时再次重置。
  const isCollapsed = (key: string) => collapsed.value.has(key);

  const permMatches = (permission: Permission | null, q: string): boolean => {
    if (!q) return true;
    if (!permission) return false;
    return norm(permission.name).includes(q)
      || norm(permission.id).includes(q)
      || norm(permission.feature).includes(q)
      || norm(permission.serviceId).includes(q)
      || (permission.permissionPath || []).some(item => norm(item).includes(q));
  };

  const branchMatches = (branch: FeatureBranch, q: string): boolean => {
    if (!q) return true;
    if (norm(branch.title).includes(q)) return true;
    if (branch.permissions.some(permission => permMatches(permission, q))) return true;
    return branch.children.some(child => branchMatches(child, q));
  };

  const resourceMatches = (node: ResourceNode, q: string): boolean =>
    !q || norm(node.title).includes(q) || permMatches(node.view, q) || permMatches(node.edit, q);

  const serviceMatches = (node: ServiceNode, q: string): boolean => {
    if (!q) return true;
    if (norm(node.title).includes(q) || norm(node.serviceId).includes(q) || norm(node.path).includes(q)) return true;
    if (permMatches(node.view, q) || permMatches(node.edit, q)) return true;
    return (node.features || []).some(permission => permMatches(permission, q));
  };

  const hiddenClass = (visible: boolean) => visible ? null : 'admin-perm-hidden';

  // 把命中的子串包进 <mark>，只高亮显示文本，不改权限数据
  const highlight = (text: unknown, q: string): string | (string | VNode)[] => {
    const raw = String(text ?? '');
    if (!q) return raw;
    const lower = raw.toLowerCase();
    const first = lower.indexOf(q);
    if (first < 0) return raw;
    const parts: (string | VNode)[] = [];
    let cursor = 0;
    let pos = first;
    while (pos >= 0) {
      if (pos > cursor) parts.push(raw.slice(cursor, pos));
      parts.push(h('mark', { class: 'admin-perm-hit' }, raw.slice(pos, pos + q.length)));
      cursor = pos + q.length;
      pos = lower.indexOf(q, cursor);
    }
    if (cursor < raw.length) parts.push(raw.slice(cursor));
    return parts;
  };
  const toggle = (key: string) => {
    const next = new Set(collapsed.value);
    if (next.has(key)) next.delete(key); else next.add(key);
    collapsed.value = next;
  };

  const toggleButton = (key: string) => h('button', {
    type: 'button', class: 'admin-perm-tree-toggle',
    'aria-expanded': String(!isCollapsed(key)), 'aria-label': '展开/收起',
    onClick: () => toggle(key)
  }, isCollapsed(key) ? '▸' : '▾');

  const check = (permission: Permission | null, label: string, mode: string, rolePerms: string[], isAdminRole: boolean) => {
    if (!permission) return h('span', { class: 'sm-muted' }, '—');
    if (mode === 'readonly') return h('code', { class: 'admin-perm-code' }, permission.id);
    const checked = isAdminRole || rolePerms.includes('*') || rolePerms.includes(permission.id);
    return h('label', { class: 'admin-check admin-check--inline' }, [
      h('input', {
        type: 'checkbox', name: 'perm', value: permission.id, checked, disabled: isAdminRole,
        onChange: (event: Event) => {
          const box = event.target as HTMLInputElement;
          selectedCount.value = Math.max(0, selectedCount.value + (box.checked ? 1 : -1));
        }
      }),
      h('span', label)
    ]);
  };

  const resourceRow = (node: ResourceNode, mode: string, rolePerms: string[], isAdminRole: boolean) => {
    const q = needle();
    return h('div', { class: ['admin-perm-tree-row', 'admin-perm-tree-row--resource', hiddenClass(resourceMatches(node, q))] }, [
      h('span', { class: 'admin-perm-tree-label' }, highlight(node.title, q)),
      h('span', { class: 'admin-perm-tree-cols' }, [
        h('span', { class: 'admin-perm-tree-col' }, [check(node.view, '查看', mode, rolePerms, isAdminRole)]),
        h('span', { class: 'admin-perm-tree-col' }, [check(node.edit, '编辑', mode, rolePerms, isAdminRole)])
      ])
    ]);
  };

  const featureRow = (permission: Permission, mode: string, rolePerms: string[], isAdminRole: boolean, forceShow = false) => {
    const q = needle();
    const badge = permission.featureGroup === 'holdings-field' ? '字段' : (permission.action === 'edit' ? '编辑' : '查看');
    return h('div', { class: ['admin-perm-tree-row', 'admin-perm-tree-row--feature', hiddenClass(forceShow || permMatches(permission, q))] }, [
      h('span', { class: 'admin-perm-tree-label' }, [highlight(permission.name, q), h('span', { class: 'admin-perm-badge' }, badge)]),
      h('span', { class: 'admin-perm-tree-cols' }, [check(permission, '允许', mode, rolePerms, isAdminRole)])
    ]);
  };

  // ancestorHit：祖先分支标题已命中搜索，此时整棵子树都算命中，避免只显示标题却看不到权限
  const featureBranch = (branch: FeatureBranch, key: string, mode: string, rolePerms: string[], isAdminRole: boolean, ancestorHit = false): VNode => {
    const q = needle();
    const titleHit = !!q && norm(branch.title).includes(q);
    const selfHit = ancestorHit || !q || titleHit || branchMatches(branch, q);
    const childAncestorHit = ancestorHit || titleHit;
    return h('div', { class: ['admin-perm-branch', hiddenClass(selfHit)] }, [
      h('div', { class: 'admin-perm-branch-node' }, [
        toggleButton(key),
        h('span', { class: 'admin-perm-tree-label admin-perm-tree-label--strong' }, highlight(branch.title, q))
      ]),
      h('div', { class: ['admin-perm-branch-children', isCollapsed(key) ? 'collapsed' : null] }, [
        ...branch.permissions.map(permission => featureRow(permission, mode, rolePerms, isAdminRole, childAncestorHit)),
        ...branch.children.map(child => featureBranch(child, key + '/' + child.title, mode, rolePerms, isAdminRole, childAncestorHit))
      ])
    ]);
  };

  const serviceNode = (node: ServiceNode, mode: string, rolePerms: string[], isAdminRole: boolean) => {
    const q = needle();
    // 服务名/路径命中时，整棵子树强制显示；否则按后代权限是否命中决定
    const nameHit = !!q && (norm(node.title).includes(q) || norm(node.serviceId).includes(q) || norm(node.path).includes(q));
    const selfHit = nameHit || serviceMatches(node, q);
    const hasChildren = !!(node.view || node.edit || (node.features && node.features.length));
    const key = 'service:' + node.serviceId;
    const meta: string[] = [];
    if (node.path) meta.push(node.path);
    if (node.menu && node.enabled === false) meta.push('已禁用');
    const header = h('div', { class: 'admin-perm-tree-node' }, [
      hasChildren ? toggleButton(key) : h('span', { class: 'admin-perm-tree-toggle admin-perm-tree-toggle--spacer' }),
      h('span', { class: 'admin-perm-tree-icon' }, node.icon),
      h('span', { class: 'admin-perm-tree-label admin-perm-tree-label--strong' }, highlight(node.title, q)),
      meta.length ? h('span', { class: 'admin-perm-tree-meta' }, highlight(meta.join(' · '), q)) : null
    ]);
    const children: ReturnType<typeof h>[] = [];
    if (hasChildren) {
      const menuResource: ResourceNode = { kind: 'resource', title: '进入服务 / 首页卡片', view: node.view, edit: node.edit };
      if (node.view || node.edit) {
        children.push(h('div', { class: ['admin-perm-tree-section-label', hiddenClass(nameHit || resourceMatches(menuResource, q))] }, '菜单访问'));
        children.push(resourceRow(menuResource, mode, rolePerms, isAdminRole));
      }
      const split = splitServiceFeatures(node.features || []);
      if (split.buttons.length) {
        const hierarchical = buildFeatureHierarchy(split.buttons);
        const buttonsVisible = nameHit || hierarchical.some(branch => branchMatches(branch, q));
        children.push(h('div', { class: ['admin-perm-tree-section-label', hiddenClass(buttonsVisible)] }, '页面菜单、按钮与功能'));
        hierarchical.forEach(branch => {
          children.push(featureBranch(branch, key + ':' + branch.title, mode, rolePerms, isAdminRole, nameHit));
        });
      }
      if (split.fields.length) {
        const fieldsVisible = nameHit || split.fields.some(permission => permMatches(permission, q));
        children.push(h('div', { class: ['admin-perm-tree-section-label', hiddenClass(fieldsVisible)] }, '持仓明细字段'));
        split.fields.forEach(permission => children.push(featureRow(permission, mode, rolePerms, isAdminRole, nameHit)));
      }
    }
    return h('li', { class: ['admin-perm-tree-item', 'admin-perm-tree-item--service', hiddenClass(selfHit)] }, [
      header,
      hasChildren ? h('div', { class: ['admin-perm-tree-children', isCollapsed(key) ? 'collapsed' : null] }, children) : null
    ]);
  };

  const searchBox = () => {
    const isAdminRole = !!(model.value.role && model.value.role.id === 'role_admin');
    const countLabel = isAdminRole ? '管理员 · 全部权限' : ('已选 ' + selectedCount.value + ' 项');
    return h('div', { class: 'admin-perm-search' }, [
      h('input', {
        type: 'search',
        class: 'admin-perm-search-input',
        placeholder: '搜索权限名称、ID、路径或菜单…',
        'aria-label': '搜索权限',
        value: query.value,
        onInput: (event: Event) => { query.value = (event.target as HTMLInputElement).value; collapsed.value = new Set(); }
      }),
      query.value ? h('button', {
        type: 'button', class: 'admin-perm-search-clear', 'aria-label': '清除搜索', title: '清除搜索',
        onClick: () => { query.value = ''; collapsed.value = new Set(); }
      }, '✕') : null,
      h('div', { class: 'admin-perm-tools' }, [
        h('span', { class: 'admin-perm-count', role: 'status' }, countLabel),
        h('button', {
          type: 'button', class: 'btn ghost small admin-perm-expand-all',
          onClick: () => { collapsed.value = new Set(); }
        }, '全部展开'),
        h('button', {
          type: 'button', class: 'btn ghost small admin-perm-collapse-all',
          onClick: () => { collapsed.value = collectTreeKeys(model.value.rbac); }
        }, '全部收起')
      ])
    ]);
  };

  const app = createApp(() => {
    const { mode, role, rbac } = model.value;
    const rolePerms = role ? (role.permissions || []) : [];
    const isAdminRole = !!(role && role.id === 'role_admin');
    const q = needle();
    const groups = buildPermissionTree(rbac);
    const anyMatch = !q || (rbac.permissions || []).some(permission => permMatches(permission, q))
      || groups.some(group => norm(group.title).includes(q));

    const sections = groups.map(group => {
      const system = group.title === '系统';
      const groupTitleHit = !!q && norm(group.title).includes(q);
      // 搜索时整组无可见内容则连表头一起隐藏（CSS 隐藏，保留 checkbox 不丢勾选）
      const groupVisible = !q || groupTitleHit || (system
        ? (group.children as ResourceNode[]).some(node => resourceMatches(node, q))
        : (group.children as ServiceNode[]).some(node => serviceMatches(node, q)));
      return h('section', { class: ['admin-perm-tree-group', hiddenClass(groupVisible)] }, [
        h('h3', { class: 'admin-perm-tree-group-title' }, highlight(group.title, q)),
        h('div', { class: ['admin-perm-tree-head', system ? null : 'admin-perm-tree-head--service'] }, [
          h('span', { class: 'admin-perm-tree-label' }, system ? '权限项' : '服务 / 功能'),
          h('span', { class: 'admin-perm-tree-cols' }, system
            ? [h('span', { class: 'admin-perm-tree-col' }, '查看'), h('span', { class: 'admin-perm-tree-col' }, '编辑')]
            : [h('span', { class: 'admin-perm-tree-col' }, mode === 'readonly' ? '权限 ID' : '授权')])
        ]),
        h('ul', { class: 'admin-perm-tree' }, system
          ? (group.children as ResourceNode[]).map(node => h('li', {
              class: ['admin-perm-tree-item', hiddenClass(groupTitleHit || resourceMatches(node, q))]
            }, [resourceRow(node, mode, rolePerms, isAdminRole)]))
          : (group.children as ServiceNode[]).map(node => serviceNode(node, mode, rolePerms, isAdminRole)))
      ]);
    });

    const empty = q && !anyMatch ? h('div', { class: 'admin-perm-search-empty' }, '没有匹配的权限，换个关键词试试') : null;
    // 搜索框与树内容放进同一个面板，避免“搜索框悬浮在树卡片上方”的缝隙感
    const panel = h('div', { class: 'admin-perm-panel' }, [
      searchBox(),
      empty || h('div', {
        class: ['admin-perm-tree-sections', mode === 'readonly' ? 'admin-perm-tree-sections--readonly' : 'admin-perm-tree-sections--edit']
      }, sections)
    ]);
    return options.legend ? [h('legend', options.legend), panel] : [panel];
  });
  app.mount(host);

  return {
    render(mode: 'readonly' | 'edit', role: AdminRole | null, rbac: Rbac) {
      collapsed.value = new Set();
      const isAdminRole = !!(role && role.id === 'role_admin');
      const perms = role ? (role.permissions || []) : [];
      selectedCount.value = isAdminRole || perms.includes('*') ? (rbac.permissions || []).length : perms.length;
      model.value = { mode, role, rbac };
    },
    dispose() { app.unmount(); }
  };
}
