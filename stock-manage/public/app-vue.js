const params = new URLSearchParams(location.search);

function loadLegacy() {
  return import('./app.js?v=skeleton-mount-20261213');
}

if (params.get('legacy') === '1') {
  loadLegacy().catch((error) => console.error(error));
} else {
  import('./generated/holdings-page.js?v=skeleton-mount-20261213')
    .then((module) => module.mountHoldingsPage())
    .catch((error) => {
      console.error('Vue 持仓页加载失败，回退旧脚本', error);
      loadLegacy().catch((legacyError) => console.error(legacyError));
    });
}
