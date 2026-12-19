const STOCK_MANAGE_SERVICE = 'stock-manage';
const QQQ_DIP_SERVICE = 'qqq-dip';

let ctx = {
  portal: /^\/stock-manage(?:\/|$)/.test(location.pathname),
  userId: '',
  scope: '',
  permissions: [],
  prefs: { stockManage: {} }
};

function featurePermId(service, feature, action) {
  return `service:${service}:${feature}:${action}`;
}

function checkPerm(service, feature, action) {
  const perms = ctx.permissions;
  if (perms.includes('*')) return true;
  if (perms.includes(`service:${service}:edit`)) return true;
  const fid = featurePermId(service, feature, action);
  if (perms.includes(fid)) return true;
  if (action === 'view' && perms.includes(featurePermId(service, feature, 'edit'))) return true;
  return false;
}

export function isPortalMode() {
  return ctx.portal;
}

export function getPortalUserId() {
  return ctx.userId || '';
}

// 数据范围（self / user:xxx / team:xxx）与登录账号一起决定缓存身份。
export function getDataScope() {
  return ctx.scope || '';
}

export function getPermissions() {
  return ctx.permissions;
}

export function getStockManagePrefs() {
  return ctx.prefs.stockManage || {};
}

export function can(feature, action = 'view') {
  if (!ctx.portal) return true;
  return checkPerm(STOCK_MANAGE_SERVICE, feature, action);
}

export function canDip(feature, action = 'view') {
  if (!ctx.portal) return true;
  return checkPerm(QQQ_DIP_SERVICE, feature, action);
}

export async function loadPortalContext() {
  try {
    const [data, scopes] = await Promise.all([
      window.portalPage?.user() ?? fetch('/api/me').then((response) =>
        response.ok ? response.json() : null),
      fetch('/api/me/data-scopes?module=' + encodeURIComponent(STOCK_MANAGE_SERVICE))
        .then((response) => response.ok ? response.json() : null).catch(() => null)
    ]);
    if (!data) return null;
    ctx = {
      portal: true,
      userId: data.userId || '',
      scope: String(scopes?.selected || 'self'),
      permissions: data.permissions || [],
      prefs: { ...data.prefs, stockManage: data.prefs?.stockManage || {} }
    };
    return ctx;
  } catch {
    return null;
  }
}

export async function saveStockManagePrefs(partial) {
  if (!ctx.portal) return null;
  const res = await fetch('/api/me/prefs', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stockManage: partial })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || res.statusText);
  if (data.prefs?.stockManage) ctx.prefs.stockManage = data.prefs.stockManage;
  return data.prefs?.stockManage;
}
