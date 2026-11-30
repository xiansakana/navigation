import { codexConfig } from '../shared/runtime-config.js';
import { shareCodexArtifacts } from '../shared/codex/codex-media.js';
import { portalPostgresDatabase } from '../portal/src/postgres.js';
import { postgresProductionTarget } from '../shared/db/postgres/config.js';

const config = codexConfig();
const target = postgresProductionTarget();
if (!config?.externalExecutor || !target) throw new Error('QQ archive sharing requires the production Codex worker and database');
const db = portalPostgresDatabase(target.connectionString);
try {
  const { rows } = await db.query(`SELECT id,user_id,group_id,origin,artifacts_json FROM navigation.qq_codex_jobs
    WHERE origin='qq' AND artifacts_json NOT IN ('','[]')`);
  let shared = 0;
  let missing = 0;
  for (const row of rows) {
    const artifacts = JSON.parse(row.artifacts_json);
    try {
      await shareCodexArtifacts(config, row, artifacts);
      shared += artifacts.length;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      for (const artifact of artifacts) {
        try { await shareCodexArtifacts(config, row, [artifact]); shared++; }
        catch (fileError) { if (fileError.code !== 'ENOENT') throw fileError; missing++; }
      }
    }
  }
  console.log(`QQ attachment access verified for ${shared} existing files, ${missing} unavailable`);
} finally { await db.close(); }
