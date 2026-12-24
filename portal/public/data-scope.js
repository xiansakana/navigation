(async function () {
  if (/^\/(?:admin|login|api)(?:\/|\.)/.test(location.pathname)) return;
  try {
    var response = await fetch('/api/me/data-scopes?path=' + encodeURIComponent(location.pathname));
    if (!response.ok) return;
    var data = await response.json(), module = { id: data.module };
    var container = document.querySelector('.navbar-actions') || document.querySelector('.navbar-inner, .error-actions, .error-card');
    if (!container) return;
    var label = document.createElement('label'), select = document.createElement('select');
    label.className = 'portal-data-scope';
    label.append(document.createTextNode('数据范围'));
    select.className = 'portal-data-scope-select';
    select.setAttribute('aria-label', '当前模块的数据范围');
    if (!data.selected) { var placeholder = document.createElement('option'); placeholder.textContent = '请选择有权访问的数据范围'; placeholder.value = ''; placeholder.disabled = true; placeholder.selected = true; select.append(placeholder); }
    data.scopes.forEach(function (scope) { var option = document.createElement('option'); option.value = scope.scope; option.textContent = scope.label + (scope.writable ? '' : '（只读）'); option.selected = scope.scope === data.selected; select.append(option); });
    if (!data.scopes.length) {
      label.textContent = '当前账号没有数据范围授权';
      container.prepend(label);
      return;
    }
    select.addEventListener('change', async function () {
      select.disabled = true;
      try {
        var saved = await fetch('/api/me/data-scopes?module=' + encodeURIComponent(module.id), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: select.value }) });
        var result = await saved.json(); if (!saved.ok) throw new Error(result.error || '切换失败');
        location.reload();
      } catch (error) { select.disabled = false; select.value = data.selected || ''; window.portalToast?.error(error.message); }
    });
    label.append(select);
    container.prepend(label);
    var anchor = document.createComment('portal-data-scope-anchor');
    label.before(anchor);
    function restore() {
      if (anchor.parentNode) anchor.parentNode.insertBefore(label, anchor.nextSibling);
    }
    // On narrow screens the App Shell collects every utility into one "More" menu.
    document.addEventListener('portal-navbar-more-open', function (event) {
      var slot = event.detail && event.detail.slot;
      if (slot) slot.appendChild(label);
    });
    document.addEventListener('portal-navbar-more-close', restore);
  } catch { /* The module's API remains authoritative when the selector cannot load. */ }
})();
