import { createApp } from 'vue';
import HoldingsPage from './HoldingsPage.vue';
import { createMountHost } from './mount-host';

export function mountHoldingsPage() {
  const root = document.getElementById('app');
  if (!root) return null;
  const host = createMountHost(root);
  const app = createApp(HoldingsPage);
  app.mount(host);
  return app;
}
