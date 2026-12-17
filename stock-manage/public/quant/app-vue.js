import('../generated/quant-page.js?v=vue-only-20261216')
  .then((module) => module.mountQuantPage())
  .catch((error) => {
    console.error('Vue 量化页加载失败', error);
    const app = document.querySelector('.quant-app') || document.getElementById('app');
    if (app) {
      const message = document.createElement('p');
      message.className = 'hint sm-error';
      message.textContent = '量化分析页面加载失败，请刷新页面后重试。';
      app.replaceChildren(message);
    }
    window.navigationSkeleton?.finish?.();
  });
