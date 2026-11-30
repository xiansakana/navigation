import { codexConfig } from '../shared/runtime-config.js';
import { readCodexCatalog } from '../shared/codex/codex-control.js';

try {
  const config = codexConfig();
  if (!config?.enabled || !config.externalExecutor) throw new Error('External Codex catalog is disabled');
  const { models, defaults } = await readCodexCatalog(config);
  process.stdout.write(JSON.stringify({ models, defaults }) + '\n');
} catch (error) {
  console.error('QQ Codex catalog is unavailable:', error.code || error.name);
  process.exitCode = 1;
}
