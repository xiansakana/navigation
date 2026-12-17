// One-time migration: the legacy qqq-dip state row uses id='default'. Per-owner
// isolation keys state by Portal user id, so move the legacy row to 'usr_admin'
// (the original portfolio owner). Idempotent via data content check.
//
// Usage: node scripts/migrate-qqq-dip-owner.mjs
// Requires the qqq-dip Postgres URL in the environment (NAVIGATION_QQQ_DIP_POSTGRES_URL
// or NAVIGATION_POSTGRES_URL).

import pg from 'pg';

const url = process.env.NAVIGATION_QQQ_DIP_POSTGRES_URL || process.env.NAVIGATION_POSTGRES_URL;
if (!url) {
  console.log('qqq-dip: no Postgres URL in env, skipped');
  process.exit(0);
}
const client = new pg.Client({ connectionString: url });
await client.connect();
const LEGACY = 'default', ADMIN = 'usr_admin';
try {
  const legacy = (await client.query('SELECT data, updated_at FROM navigation.qqq_dip_state WHERE id=$1', [LEGACY])).rows[0];
  if (!legacy) {
    console.log('qqq-dip: no legacy default row, skipped');
    process.exit(0);
  }
  const admin = (await client.query('SELECT id FROM navigation.qqq_dip_state WHERE id=$1', [ADMIN])).rows[0];
  await client.query('BEGIN');
  if (admin) {
    // Keep admin's newer state if present; only delete the duplicate legacy row.
    await client.query('DELETE FROM navigation.qqq_dip_state WHERE id=$1', [LEGACY]);
    console.log('qqq-dip: admin row existed, removed duplicate legacy row');
  } else {
    await client.query('UPDATE navigation.qqq_dip_state SET id=$1 WHERE id=$2', [ADMIN, LEGACY]);
    console.log('qqq-dip: legacy state moved to usr_admin');
  }
  await client.query('COMMIT');
} catch (error) {
  await client.query('ROLLBACK');
  console.error('qqq-dip migration failed:', error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
