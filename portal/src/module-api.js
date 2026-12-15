import { findModuleApi } from './modules.js';
import { forwardTornWorker } from './torn-worker-transport.js';
import { tornModuleApiHandler } from './torn-module-api.js';
import { handleBlogApi } from './blog.js';
import { handleResourceApi } from './resources.js';
import { handleBookkeepingApi } from './bookkeeping.js';
import { handleMingliApi } from './mingli.js';
import { handleKnowledgeApi } from './knowledge.js';
import { handleCloudUploadApi } from './cloud-upload.js';
import { handleQqCodexApi } from './qq-codex.js';
import { handleCodexCliApi } from './codex-cli.js';

const handlers = {
  blog: (req, res, url, session, deps) => handleBlogApi(req, res, url, session, deps.json, deps.config),
  resources: (req, res, url, session, deps) => handleResourceApi(req, res, session, deps.resourceMonitor, deps.json),
  bookkeeping: (req, res, url, session, deps) => handleBookkeepingApi(req, res, url, session, deps.json),
  mingli: (req, res, url, session, deps) => handleMingliApi(req, res, url, session, deps.json),
  knowledge: (req, res, url, session, deps) => handleKnowledgeApi(req, res, url, session, deps.json),
  'cloud-upload': (req, res, url, session, deps) => handleCloudUploadApi(req, res, url, session, deps.json, deps.config, deps.identity),
  'qq-codex': (req, res, url, session, deps) => handleQqCodexApi(req, res, url, session, deps.json),
  'codex-cli': (req, res, url, session, deps) => handleCodexCliApi(req, res, url, session, deps.json)
};

export function moduleApiHandler(pathname) {
  const module = findModuleApi(pathname);
  const tornHandler = tornModuleApiHandler(module?.id);
  if (tornHandler) return (req, res, url, session, deps) => {
    if (deps.config.runtime?.tornMonitorWorker && process.env.NAVIGATION_PROCESS_ROLE !== 'torn-monitor-worker') return forwardTornWorker(req, res, url, session, deps);
    return tornHandler(req, res, url, session, deps);
  };
  return module && handlers[module.id];
}
