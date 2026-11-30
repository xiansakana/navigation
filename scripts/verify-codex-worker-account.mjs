import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codexConfig } from '../shared/runtime-config.js';
import { readCodexStatus } from '../shared/codex/codex-control.js';
import { readCodexUsage } from '../shared/codex/codex-usage.js';
import { nativeSessionReader } from '../portal/src/codex-server-sessions.js';

const [binary, version] = process.argv.slice(2);
assert.ok(process.getuid() > 0);
assert.match(readFileSync('/proc/self/status', 'utf8'), /^CapEff:\s+0+$/m);
const config = codexConfig();
assert.ok(config?.enabled && config.externalExecutor);
if (binary) config.binary = binary;
const status = await readCodexStatus(config);
assert.ok(status.models.length && status.account.loggedIn);
if (version) assert.equal(status.cliVersion, 'codex-cli ' + version);
const usage = await readCodexUsage(config);
assert.ok(usage.rateLimits || Object.keys(usage.rateLimitsByLimitId ?? {}).length);
const sessions = nativeSessionReader();
const history = await sessions.list(config, { archived:false, cursor:'' });
if (history.conversations.length) {
  const index = history.conversations[0];
  const detail = await sessions.detail(config, { id:index.id.slice(4), archived:false, cursor:'' });
  assert.equal(detail.conversation.id, index.id);
}
console.log(JSON.stringify({ codexWorkerUid:process.getuid(), models:status.models.length, history:history.conversations.length, quota:true }));
