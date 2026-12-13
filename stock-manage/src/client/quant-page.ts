import { createApp } from 'vue';
import QuantPage from './QuantPage.vue';
import { createMountHost } from './mount-host';

export function mountQuantPage() {
  const root = (document.querySelector('.quant-app') as HTMLElement | null) || document.getElementById('app');
  if (!root) return null;
  const host = createMountHost(root);
  const app = createApp(QuantPage);
  app.mount(host);
  return app;
}
