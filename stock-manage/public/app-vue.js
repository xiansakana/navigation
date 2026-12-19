import('./generated/holdings-page.js?v=vue-scope-cache-20261219')
  .then((module) => module.mountHoldingsPage())
  .catch((error) => {
    console.error('Vue 持仓页加载失败', error);
    const app = document.getElementById('app');
    if (app) {
      const message = document.createElement('p');
      message.className = 'hint sm-error';
      message.textContent = '持仓页面加载失败，请刷新页面后重试。';
      app.replaceChildren(message);
    }
    window.navigationSkeleton?.finish?.();
  });
