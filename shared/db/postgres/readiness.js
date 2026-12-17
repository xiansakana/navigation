import { postgresProductionTarget, usesScopedTornPostgres, usesScopedKnowledgeStoragePostgres,
  usesScopedPortalBackgroundPostgres, usesScopedQqBotPostgres, usesScopedCodexWorkerPostgres,
  usesScopedQqqDipPostgres, usesScopedStockPostgres, usesScopedPortalPostgres } from './config.js';

const SCHEMA_VERSIONS = ['001-initial', '002-qqq-dip-state', '003-runtime-state'];
const APPLICATION_SCHEMA_VERSION = SCHEMA_VERSIONS.at(-1);

export async function verifyPostgresSchema(db, { expectedDatabase, expectedVersion } = {}) {
  try {
    const { rows } = await db.query(`SELECT current_database() AS database, version
      FROM navigation.navigation_schema_migrations ORDER BY version DESC LIMIT 1`);
    const current = rows[0];
    if (SCHEMA_VERSIONS.includes(current?.version) && (!expectedVersion || current.version === expectedVersion) &&
        (!expectedDatabase || current.database === expectedDatabase)) return current;
  } catch {
    // An unavailable or uninitialized target must keep the selected backend offline.
  }
  throw Object.assign(new Error('PostgreSQL 不可用或数据库版本不匹配'), { status: 503, code: 'POSTGRES_NOT_READY' });
}

export async function verifyPostgresApplicationTarget(db, database) {
  const schema = await verifyPostgresSchema(db, { expectedDatabase: database, expectedVersion: APPLICATION_SCHEMA_VERSION });
  const expectedRole = process.env.NAVIGATION_POSTGRES_APP_ROLE || null;
  try {
    const { rows: [role] } = await db.query(`SELECT current_setting('transaction_read_only') = 'off'
      AND NOT pg_is_in_recovery()
      AND to_regclass('navigation.qqq_dip_state') IS NOT NULL
      AND to_regclass('navigation.torn_company_monitor_state') IS NOT NULL
      AND to_regclass('navigation.qq_bot_state') IS NOT NULL
      AND has_schema_privilege('navigation', 'USAGE')
      AND ($1::text IS NULL OR (
        current_user = $1 AND NOT has_schema_privilege('navigation', 'CREATE')
        AND EXISTS (SELECT FROM pg_roles WHERE rolname = current_user
          AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = current_user::regrole)
      ))
      AND NOT EXISTS (
        SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='navigation' AND (
          (c.relkind IN ('r','p') AND (NOT has_table_privilege(c.oid,'SELECT') OR
            (c.relname<>'navigation_schema_migrations' AND
              (NOT has_table_privilege(c.oid,'INSERT') OR NOT has_table_privilege(c.oid,'UPDATE')
                OR NOT has_table_privilege(c.oid,'DELETE')))))
          OR (c.relkind='S' AND NOT has_sequence_privilege(c.oid,'USAGE'))
        )
      ) AS writable`, [expectedRole]);
    if (role?.writable) return schema;
  } catch {
    // Keep services out of readiness when the target cannot accept business writes.
  }
  throw Object.assign(new Error('PostgreSQL 生产数据库权限不足或处于只读状态'), { status: 503, code: 'POSTGRES_NOT_WRITABLE' });
}

const TORN_WRITES = ['torn_chain_notifications', 'torn_company_alerts', 'torn_company_monitor_state',
  'torn_destruction_monitors', 'torn_destruction_observations', 'torn_faction_networth', 'torn_faction_rows',
  'torn_faction_scans', 'torn_monitor_runs', 'torn_shopping', 'torn_undercut_runtime', 'torn_user_monitors'];
const TORN_READS = ['navigation_schema_migrations', 'torn_worker_rbac', ...TORN_WRITES];
const TORN_DELETES = ['torn_faction_networth', 'torn_faction_rows'];

async function verifyTornPostgresTarget(db, database) {
  const version = await verifyPostgresSchema(db, { expectedDatabase: database, expectedVersion: APPLICATION_SCHEMA_VERSION });
  const { rows: [role] } = await db.query(`SELECT
    current_setting('transaction_read_only') = 'off' AND NOT pg_is_in_recovery()
    AND EXISTS (SELECT FROM pg_roles WHERE rolname = current_user AND rolname = 'navigation_torn_worker'
      AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = current_user::regrole)
    AND has_schema_privilege('navigation', 'USAGE') AND NOT has_schema_privilege('navigation', 'CREATE')
    AND has_function_privilege('navigation.touch_torn_worker_heartbeat()', 'EXECUTE')
    AND (
      SELECT count(*) = cardinality($1::text[]) AND bool_and(has_table_privilege(c.oid, 'SELECT'))
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'navigation' AND c.relname = ANY($1)
    )
    AND NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'navigation' AND c.relkind IN ('r','p','v','m','f')
      AND (has_any_column_privilege(c.oid, 'SELECT') <> (c.relname = ANY($1))
        OR has_table_privilege(c.oid, 'INSERT') <> (c.relname = ANY($2))
        OR has_table_privilege(c.oid, 'UPDATE') <> (c.relname = ANY($2))
        OR (c.relname <> ALL($2) AND has_any_column_privilege(c.oid, 'INSERT, UPDATE'))
        OR has_table_privilege(c.oid, 'DELETE') <> (c.relname = ANY($3))
        OR has_table_privilege(c.oid, 'TRUNCATE, TRIGGER') OR has_any_column_privilege(c.oid, 'REFERENCES'))
    ) AS allowed`, [TORN_READS, TORN_WRITES, TORN_DELETES]);
  if (role?.allowed) return version;
  throw Object.assign(new Error('Torn 工作器数据库权限不匹配'), { status: 503, code: 'POSTGRES_TORN_PERMISSIONS' });
}

async function verifyKnowledgeStoragePostgresTarget(db, database) {
  const version = await verifyPostgresSchema(db, { expectedDatabase: database, expectedVersion: APPLICATION_SCHEMA_VERSION });
  const { rows: [role] } = await db.query(`SELECT
    current_setting('transaction_read_only') = 'off' AND NOT pg_is_in_recovery()
    AND EXISTS (SELECT FROM pg_roles WHERE rolname = current_user AND rolname = 'navigation_knowledge_storage'
      AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = current_user::regrole)
    AND has_schema_privilege('navigation', 'USAGE') AND NOT has_schema_privilege('navigation', 'CREATE')
    AND has_function_privilege('navigation.finish_knowledge_storage_delete(text,text,text)', 'EXECUTE')
    AND has_table_privilege('navigation.knowledge_sources', 'SELECT')
    AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid='navigation.knowledge_sources'::regclass
      AND tgname='knowledge_storage_state_guard' AND tgenabled IN ('O','A'))
    AND NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'navigation' AND c.relkind IN ('r','p','v','m','f')
      AND (has_any_column_privilege(c.oid, 'INSERT, REFERENCES') OR has_table_privilege(c.oid, 'DELETE, TRUNCATE, TRIGGER')
        OR (c.relname <> 'knowledge_sources' AND has_any_column_privilege(c.oid, 'UPDATE')))
    )
    AND NOT EXISTS (
      SELECT FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='navigation' AND c.relkind IN ('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped
      AND (has_column_privilege(c.oid,a.attnum,'SELECT') <>
        (c.relname IN ('navigation_schema_migrations','knowledge_sources')
         OR (c.relname='knowledge_documents' AND a.attname=ANY($1)))
        OR has_column_privilege(c.oid,a.attnum,'UPDATE') <> (c.relname='knowledge_sources' AND a.attname=ANY($2)))
    ) AS allowed`, [['id', 'user_id', 'byte_size', 'original_name'],
    ['lease', 'heartbeat', 'attempts', 'state', 'sha1', 'sha256', 'verified_at', 'error', 'next_retry',
      'upload_started_at', 'upload_ms', 'verification_started_at', 'verification_ms']]);
  if (role?.allowed) return version;
  throw Object.assign(new Error('知识库归档工作器数据库权限不匹配'), { status: 503, code: 'POSTGRES_KNOWLEDGE_STORAGE_PERMISSIONS' });
}

async function verifyPortalBackgroundPostgresTarget(db, database) {
  const version = await verifyPostgresSchema(db, { expectedDatabase: database, expectedVersion: APPLICATION_SCHEMA_VERSION });
  const { rows: [role] } = await db.query(`SELECT
    current_setting('transaction_read_only') = 'off' AND NOT pg_is_in_recovery()
    AND EXISTS (SELECT FROM pg_roles WHERE rolname = current_user AND rolname = 'navigation_portal_background'
      AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = current_user::regrole)
    AND has_schema_privilege('navigation', 'USAGE') AND NOT has_schema_privilege('navigation', 'CREATE')
    AND has_function_privilege('navigation.touch_portal_background_heartbeat()', 'EXECUTE')
    AND has_function_privilege('navigation.lock_background_video_post(text)', 'EXECUTE')
    AND has_table_privilege('navigation.torn_worker_rbac', 'SELECT')
    AND has_column_privilege('navigation.blog_video_uploads', 'state', 'UPDATE')
    AND has_column_privilege('navigation.blog_media', 'thumbnail_data', 'UPDATE')
    AND has_table_privilege('navigation.bookkeeping_asset_snapshots', 'INSERT')
    AND NOT has_any_column_privilege('navigation.rbac_snapshot', 'SELECT, INSERT, UPDATE')
    AND NOT has_any_column_privilege('navigation.blog_posts', 'SELECT, INSERT, UPDATE')
    AND NOT has_any_column_privilege('navigation.portfolio_users', 'INSERT, UPDATE')
    AND NOT has_any_column_privilege('navigation.bookkeeping_entries', 'INSERT, UPDATE')
    AND NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname='navigation' AND c.relkind IN ('r','p','v','m','f')
      AND (has_table_privilege(c.oid, 'TRUNCATE, TRIGGER')
        OR has_any_column_privilege(c.oid, 'REFERENCES')
        OR (c.relname <> 'blog_media_cleanup' AND has_table_privilege(c.oid, 'DELETE')))
    ) AS allowed`);
  if (role?.allowed) return version;
  throw Object.assign(new Error('Portal 后台数据库权限不匹配'), { status: 503, code: 'POSTGRES_PORTAL_BACKGROUND_PERMISSIONS' });
}

async function verifyQqBotPostgresTarget(db, database) {
  const version = await verifyPostgresSchema(db, { expectedDatabase: database, expectedVersion: APPLICATION_SCHEMA_VERSION });
  const { rows: [role] } = await db.query(`SELECT
    current_setting('transaction_read_only') = 'off' AND NOT pg_is_in_recovery()
    AND EXISTS (SELECT FROM pg_roles WHERE rolname = current_user AND rolname = 'navigation_qq_bot'
      AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = current_user::regrole)
    AND has_schema_privilege('navigation', 'USAGE') AND NOT has_schema_privilege('navigation', 'CREATE')
    AND has_table_privilege('navigation.torn_worker_rbac', 'SELECT')
    AND has_table_privilege('navigation.qq_bot_state', 'UPDATE')
    AND has_column_privilege('navigation.qq_codex_jobs', 'prompt', 'INSERT')
    AND NOT has_column_privilege('navigation.qq_codex_jobs', 'origin', 'INSERT, UPDATE')
    AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid='navigation.qq_codex_jobs'::regclass
      AND tgname='qq_bot_codex_origin_guard' AND tgenabled IN ('O','A'))
    AND NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname='navigation' AND c.relkind IN ('r','p','v','m','f')
      AND (has_table_privilege(c.oid, 'TRUNCATE, TRIGGER') OR has_any_column_privilege(c.oid, 'REFERENCES')
        OR (c.relname <> ALL($1) AND (has_any_column_privilege(c.oid, 'SELECT, INSERT, UPDATE') OR has_table_privilege(c.oid, 'DELETE'))))
    ) AS allowed`, [['navigation_schema_migrations', 'torn_worker_rbac', 'qq_bot_state', 'notification_service_health',
    'qq_codex_settings', 'qq_codex_runtime_preferences', 'qq_codex_attachment_receptions', 'qq_codex_pending_files',
    'qq_codex_sessions', 'qq_codex_group_sessions', 'qq_codex_events', 'qq_codex_outbox', 'qq_codex_jobs', 'codex_conversations']]);
  if (role?.allowed) return version;
  throw Object.assign(new Error('QQ Bot 数据库权限不匹配'), { status: 503, code: 'POSTGRES_QQ_BOT_PERMISSIONS' });
}

async function verifyCodexWorkerPostgresTarget(db, database) {
  const version = await verifyPostgresSchema(db, { expectedDatabase: database, expectedVersion: APPLICATION_SCHEMA_VERSION });
  const { rows: [role] } = await db.query(`SELECT
    current_setting('transaction_read_only') = 'off' AND NOT pg_is_in_recovery()
    AND EXISTS (SELECT FROM pg_roles WHERE rolname = current_user AND rolname = 'navigation_codex_worker'
      AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = current_user::regrole)
    AND has_schema_privilege('navigation', 'USAGE') AND NOT has_schema_privilege('navigation', 'CREATE')
    AND row_security_active('navigation.meta')
    AND has_table_privilege('navigation.torn_worker_rbac', 'SELECT')
    AND has_column_privilege('navigation.qq_codex_jobs', 'heartbeat', 'UPDATE')
    AND has_column_privilege('navigation.codex_todos', 'job_id', 'UPDATE')
    AND has_column_privilege('navigation.qq_codex_outbox', 'message', 'INSERT')
    AND NOT has_any_column_privilege('navigation.qq_codex_outbox', 'SELECT,UPDATE')
    AND NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname='navigation' AND c.relkind IN ('r','p','v','m','f')
      AND (has_table_privilege(c.oid, 'TRUNCATE, TRIGGER') OR has_any_column_privilege(c.oid, 'REFERENCES')
        OR (c.relname <> ALL($1) AND (has_any_column_privilege(c.oid, 'SELECT, INSERT, UPDATE') OR has_table_privilege(c.oid, 'DELETE'))))
    ) AS allowed`, [['navigation_schema_migrations', 'torn_worker_rbac', 'meta', 'qq_codex_jobs', 'qq_codex_settings',
    'qq_codex_outbox', 'qq_codex_sessions', 'qq_codex_group_sessions', 'codex_conversations', 'codex_job_progress', 'codex_todos']]);
  if (role?.allowed) return version;
  throw Object.assign(new Error('Codex 工作器数据库权限不匹配'), { status: 503, code: 'POSTGRES_CODEX_WORKER_PERMISSIONS' });
}

async function verifyQqqDipPostgresTarget(db, database) {
  const version = await verifyPostgresSchema(db, { expectedDatabase: database, expectedVersion: APPLICATION_SCHEMA_VERSION });
  const tables = ['qqq_dip_state', 'portfolio_users', 'investment_accounts', 'fund_holdings', 'dip_cash_funds',
    'bookkeeping_accounts', 'bookkeeping_entries', 'investment_account_audit', 'dip_cash_fund_audit', 'portfolio_user_meta'];
  const { rows: [role] } = await db.query(`SELECT
    current_setting('transaction_read_only')='off' AND NOT pg_is_in_recovery()
    AND EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND rolname='navigation_qqq_dip'
      AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=current_user::regrole)
    AND NOT has_schema_privilege('navigation','CREATE') AND navigation.qqq_dip_owner() IS NOT NULL
    -- Multi-owner: no single-owner restrictive policy; isolation is enforced in-app.
    AND has_column_privilege('navigation.qqq_dip_state','id','UPDATE')
    AND (SELECT count(*) FROM pg_policies WHERE schemaname='navigation' AND tablename::text=ANY($1::text[])
      AND policyname='qqq_dip_owner_scope' AND roles=ARRAY[current_user]::name[]) = 0
    AND NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='navigation' AND c.relkind IN ('r','p','v','m','f')
        AND (has_table_privilege(c.oid,'DELETE, TRUNCATE, TRIGGER') OR has_any_column_privilege(c.oid,'REFERENCES')
          OR (c.relname::text=ANY($1::text[]) AND NOT row_security_active(c.oid))
          OR (c.relname::text<>ALL($1::text[]) AND c.relname<>'navigation_schema_migrations' AND has_any_column_privilege(c.oid,'SELECT, INSERT, UPDATE')))
    ) AS allowed`, [tables]);
  if (role?.allowed) return version;
  throw Object.assign(new Error('抄底监控数据库权限不匹配'), { status: 503, code:'POSTGRES_QQQ_DIP_PERMISSIONS' });
}

async function verifyStockPostgresTarget(db, database) {
  const version = await verifyPostgresSchema(db, { expectedDatabase:database, expectedVersion:APPLICATION_SCHEMA_VERSION });
  const tables = ['meta','navigation_schema_migrations','portfolio_users','investment_accounts','investment_account_audit',
    'fund_holdings','dip_cash_funds','dip_cash_fund_audit','portfolio_user_meta','bookkeeping_accounts','bookkeeping_entries',
    'bookkeeping_groups','bookkeeping_categories','bookkeeping_catalog_init','bookkeeping_security_prices',
    'bookkeeping_security_history_meta','bookkeeping_asset_snapshots','quant_user_state','quant_backtest_results'];
  const { rows:[role] } = await db.query(`SELECT
    current_setting('transaction_read_only')='off' AND NOT pg_is_in_recovery()
    AND EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND rolname='navigation_stock_manage'
      AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=current_user::regrole)
    AND has_schema_privilege('navigation','USAGE') AND NOT has_schema_privilege('navigation','CREATE')
    AND row_security_active('navigation.meta') AND row_security_active('navigation.bookkeeping_entries')
    AND (SELECT count(*) FROM pg_policies WHERE schemaname='navigation' AND permissive='RESTRICTIVE' AND roles=ARRAY[current_user]::name[]
      AND ((tablename='meta' AND policyname='stock_account_metadata') OR (tablename='bookkeeping_entries' AND policyname='stock_unlink_ledger_entry'))) = 2
    AND has_column_privilege('navigation.portfolio_users','data','UPDATE')
    AND has_column_privilege('navigation.quant_user_state','data','UPDATE')
    AND NOT has_any_column_privilege('navigation.bookkeeping_entries','UPDATE')
    AND NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='navigation' AND c.relkind IN ('r','p','v','m','f')
      AND (has_table_privilege(c.oid,'TRUNCATE, TRIGGER') OR has_any_column_privilege(c.oid,'REFERENCES')
        OR (c.relname NOT IN ('fund_holdings','quant_backtest_results') AND has_table_privilege(c.oid,'DELETE'))
        OR (c.relname::text<>ALL($1::text[]) AND has_any_column_privilege(c.oid,'SELECT, INSERT, UPDATE')))
    ) AS allowed`, [tables]);
  if (role?.allowed) return version;
  throw Object.assign(new Error('股票管理数据库权限不匹配'), {status:503,code:'POSTGRES_STOCK_PERMISSIONS'});
}

async function verifyPortalPostgresTarget(db, database) {
  const version = await verifyPostgresSchema(db, {expectedDatabase:database,expectedVersion:APPLICATION_SCHEMA_VERSION});
  const {rows:[role]} = await db.query(`SELECT
    current_setting('transaction_read_only')='off' AND NOT pg_is_in_recovery()
    AND EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND rolname='navigation_portal'
      AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=current_user::regrole)
    AND has_schema_privilege('navigation','USAGE') AND NOT has_schema_privilege('navigation','CREATE')
    AND row_security_active('navigation.meta')
    AND EXISTS (SELECT FROM pg_policies WHERE schemaname='navigation' AND tablename='meta'
      AND policyname='portal_runtime_metadata' AND permissive='RESTRICTIVE' AND roles=ARRAY[current_user]::name[])
    AND has_column_privilege('navigation.data_access_audit','actor_id','INSERT')
    AND NOT has_any_column_privilege('navigation.data_access_audit','SELECT,UPDATE')
    AND NOT has_any_column_privilege('navigation.portfolio_users','INSERT,UPDATE')
    AND has_column_privilege('navigation.qq_codex_jobs','cancel','UPDATE')
    AND NOT has_column_privilege('navigation.qq_codex_jobs','heartbeat','UPDATE')
    AND NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='navigation' AND c.relkind IN ('r','p','v','m','f')
      AND (has_table_privilege(c.oid,'TRUNCATE, TRIGGER') OR has_any_column_privilege(c.oid,'REFERENCES')
        OR (c.relname::text=ANY($1::text[]) AND (has_any_column_privilege(c.oid,'SELECT,INSERT,UPDATE') OR has_table_privilege(c.oid,'DELETE'))))
    ) AS allowed`, [['qq_bot_state','notification_service_health','qqq_dip_state','quant_user_state','quant_backtest_results',
    'qq_codex_outbox','qq_codex_pending_files','qq_codex_attachment_receptions','qq_codex_sessions','qq_codex_group_sessions',
    'torn_undercut_runtime','torn_company_monitor_state']]);
  if (role?.allowed) return version;
  throw Object.assign(new Error('Portal 数据库权限不匹配'), {status:503,code:'POSTGRES_PORTAL_PERMISSIONS'});
}

export function verifyConfiguredPostgres(db) {
  const target = postgresProductionTarget();
  if (target && usesScopedTornPostgres()) return verifyTornPostgresTarget(db, target.database);
  if (target && usesScopedKnowledgeStoragePostgres()) return verifyKnowledgeStoragePostgresTarget(db, target.database);
  if (target && usesScopedPortalBackgroundPostgres()) return verifyPortalBackgroundPostgresTarget(db, target.database);
  if (target && usesScopedQqBotPostgres()) return verifyQqBotPostgresTarget(db, target.database);
  if (target && usesScopedCodexWorkerPostgres()) return verifyCodexWorkerPostgresTarget(db, target.database);
  if (target && usesScopedQqqDipPostgres()) return verifyQqqDipPostgresTarget(db, target.database);
  if (target && usesScopedStockPostgres()) return verifyStockPostgresTarget(db, target.database);
  if (target && usesScopedPortalPostgres()) return verifyPortalPostgresTarget(db, target.database);
  return target ? verifyPostgresApplicationTarget(db, target.database) : verifyPostgresSchema(db);
}
