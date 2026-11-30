import { readCodexCatalog, readCodexStatus, writeCodexDefaults } from '../../shared/codex/codex-control.js';
import { readCodexUsage } from '../../shared/codex/codex-usage.js';
import { requestCodexControl } from './codex-control-socket.js';

function control(operation, local) {
  return (config, input) => {
    const socket = process.env.NAVIGATION_PORTAL_CODEX_CONTROL_SOCKET;
    return socket ? requestCodexControl(socket, operation, input) : local(config, input);
  };
}

export const portalCodexCatalog = control('catalog', readCodexCatalog);
export const portalCodexStatus = control('status', readCodexStatus);
export const portalCodexUsage = control('usage', readCodexUsage);
export const portalWriteCodexDefaults = control('writeDefaults', writeCodexDefaults);
