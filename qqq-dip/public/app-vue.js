import('./generated/dip-page.js?v=vue-only-20261216')
  .then((module) => module.mountDipPage())
  .catch((error) => {
    console.error('Vue 抄底页加载失败', error);
    const app = document.getElementById('app');
    if (app) {
      const message = document.createElement('p');
      message.className = 'hint sm-error';
      message.textContent = '抄底监控页面加载失败，请刷新页面后重试。';
      app.replaceChildren(message);
    }
    window.navigationSkeleton?.finish?.();
  });
