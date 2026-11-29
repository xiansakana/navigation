import { tornWorkerPort, tornWorkerSigningKey } from './torn-worker-transport.js';

export function projectTornWorkerConfig(config, integrations) {
  if (!config.runtime?.tornMonitorWorker || typeof integrations.notifyToken !== 'string' || !integrations.notifyToken) {
    throw new Error('Torn worker or its notification integration is not configured');
  }
  return {
    config: {
      auth: { guestUsername: config.auth?.guestUsername },
      runtime: {
        tornMonitorWorker: true,
        tornMonitorWorkerPort: tornWorkerPort(config),
        tornWorkerSigningKey: tornWorkerSigningKey(config)
      },
      services: config.services.map(({ id, title, description, icon, hidden, type, path, url, internalUrl }) => ({
        id, title, description, icon, hidden, type, path,
        ...(type === 'external' ? { url } : {}),
        ...(id === 'notifications' ? { internalUrl } : {})
      }))
    },
    integrations: { notifyToken: integrations.notifyToken }
  };
}
