import { createApp } from 'vue';
import DipPage from './DipPage.vue';
import { createMountHost } from './mount-host';

export function mountDipPage() {
  const root = document.getElementById('app');
  if (!root) return null;
  const host = createMountHost(root);
  const app = createApp(DipPage);
  app.mount(host);
  return app;
}
