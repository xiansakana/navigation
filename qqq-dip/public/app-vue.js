const params = new URLSearchParams(location.search);

function loadLegacy() {
  return import('./app.js?v=option-expiry-window-1');
}

if (params.get('legacy') === '1') {
  loadLegacy().catch((error) => console.error(error));
} else {
  import('./generated/dip-page.js?v=skeleton-mount-20261213')
    .then((module) => module.mountDipPage())
    .catch((error) => {
      console.error('Vue 抄底页加载失败，回退旧脚本', error);
      loadLegacy().catch((legacyError) => console.error(legacyError));
    });
}
