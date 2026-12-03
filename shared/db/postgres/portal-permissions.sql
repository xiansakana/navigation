DO $role$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='navigation_portal') THEN
    CREATE ROLE navigation_portal NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO navigation_portal', current_database());
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='navigation' AND tablename='meta' AND policyname='runtime_meta_access') THEN
    CREATE POLICY runtime_meta_access ON navigation.meta TO PUBLIC USING (current_user <> 'navigation_codex_worker');
  END IF;
END
$role$;

ALTER TABLE navigation.meta ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS portal_runtime_metadata ON navigation.meta;
CREATE POLICY portal_runtime_metadata ON navigation.meta AS RESTRICTIVE FOR SELECT TO navigation_portal
  USING (key IN ('portfolio_legacy_owner','portal_background_heartbeat','torn_monitor_worker_heartbeat','codex_worker_heartbeat'));

GRANT USAGE ON SCHEMA navigation TO navigation_portal;
GRANT SELECT ON navigation.navigation_schema_migrations, navigation.portfolio_users, navigation.investment_accounts,
  navigation.investment_account_audit, navigation.fund_holdings, navigation.codex_job_progress TO navigation_portal;
GRANT SELECT (key,value) ON navigation.meta TO navigation_portal;
GRANT SELECT, INSERT, UPDATE ON navigation.rbac_snapshot TO navigation_portal;
GRANT INSERT (actor_id,owner_id,module_id,scope,method,path,status,created_at) ON navigation.data_access_audit TO navigation_portal;
CREATE OR REPLACE VIEW navigation.portal_security_audit WITH (security_barrier = true) AS
  SELECT id, actor_id, owner_id, scope AS action, status, created_at
  FROM navigation.data_access_audit WHERE module_id = 'portal-security';
GRANT SELECT ON navigation.portal_security_audit TO navigation_portal;

GRANT SELECT, INSERT, UPDATE, DELETE ON navigation.blog_comments, navigation.blog_images, navigation.blog_media,
  navigation.blog_media_cleanup, navigation.blog_post_tags, navigation.blog_posts, navigation.blog_video_parts,
  navigation.blog_video_uploads TO navigation_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON navigation.bookkeeping_accounts, navigation.bookkeeping_asset_baselines,
  navigation.bookkeeping_asset_snapshots, navigation.bookkeeping_catalog_init, navigation.bookkeeping_categories,
  navigation.bookkeeping_entries, navigation.bookkeeping_fx_history, navigation.bookkeeping_fx_history_meta,
  navigation.bookkeeping_groups, navigation.bookkeeping_qq_bindings, navigation.bookkeeping_qq_codes,
  navigation.bookkeeping_qq_events, navigation.bookkeeping_qq_locations, navigation.bookkeeping_security_history_meta,
  navigation.bookkeeping_security_prices, navigation.bookkeeping_settings TO navigation_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON navigation.knowledge_bilibili_accounts, navigation.knowledge_codex_calls,
  navigation.knowledge_documents, navigation.knowledge_gemini_cooldowns, navigation.knowledge_imports,
  navigation.knowledge_local_inputs, navigation.knowledge_note_versions, navigation.knowledge_parts,
  navigation.knowledge_reanalyses, navigation.knowledge_settings, navigation.knowledge_sources,
  navigation.knowledge_upload_queue, navigation.knowledge_worker_devices, navigation.knowledge_worker_instances,
  navigation.knowledge_worker_pairings, navigation.knowledge_workers TO navigation_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON navigation.mingli_cases, navigation.mingli_categories,
  navigation.mingli_knowledge_cases, navigation.mingli_knowledge_index TO navigation_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON navigation.torn_chain_monitors, navigation.torn_chain_notifications,
  navigation.torn_company_alerts, navigation.torn_destruction_monitors, navigation.torn_destruction_observations,
  navigation.torn_faction_networth, navigation.torn_faction_rows, navigation.torn_faction_scans,
  navigation.torn_monitor_runs, navigation.torn_shopping, navigation.torn_user_monitors TO navigation_portal;

GRANT SELECT, INSERT, UPDATE ON navigation.qq_codex_settings, navigation.qq_codex_runtime_preferences TO navigation_portal;
GRANT SELECT, INSERT, UPDATE ON navigation.codex_conversations TO navigation_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON navigation.codex_todos TO navigation_portal;
GRANT SELECT ON navigation.qq_codex_jobs TO navigation_portal;
GRANT INSERT (id,user_id,qq_id,event_key,project,prompt,created_at,runtime_json,origin,conversation_id),
  UPDATE (cancel,state,result,finished_at,conversation_id) ON navigation.qq_codex_jobs TO navigation_portal;
