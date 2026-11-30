DO $role$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'navigation_qq_bot') THEN
    CREATE ROLE navigation_qq_bot NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO navigation_qq_bot', current_database());
END
$role$;

CREATE OR REPLACE FUNCTION navigation.guard_qq_bot_codex_origin()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $body$
BEGIN
  IF current_user = 'navigation_qq_bot' AND OLD.origin IS DISTINCT FROM 'qq' THEN
    RAISE insufficient_privilege USING MESSAGE = 'QQ Bot can modify only QQ jobs';
  END IF;
  RETURN NEW;
END
$body$;

CREATE OR REPLACE TRIGGER qq_bot_codex_origin_guard
BEFORE UPDATE ON navigation.qq_codex_jobs FOR EACH ROW EXECUTE FUNCTION navigation.guard_qq_bot_codex_origin();

CREATE OR REPLACE FUNCTION navigation.guard_qq_bot_conversation_source()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $body$
BEGIN
  IF current_user = 'navigation_qq_bot' AND OLD.source IS DISTINCT FROM 'qq' THEN
    RAISE insufficient_privilege USING MESSAGE = 'QQ Bot can modify only QQ conversations';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$body$;

CREATE OR REPLACE TRIGGER qq_bot_conversation_source_guard
BEFORE UPDATE OR DELETE ON navigation.codex_conversations FOR EACH ROW EXECUTE FUNCTION navigation.guard_qq_bot_conversation_source();

GRANT USAGE ON SCHEMA navigation TO navigation_qq_bot;
GRANT SELECT ON navigation.navigation_schema_migrations, navigation.torn_worker_rbac TO navigation_qq_bot;
GRANT SELECT, INSERT, UPDATE ON navigation.qq_bot_state, navigation.notification_service_health,
  navigation.qq_codex_settings, navigation.qq_codex_runtime_preferences TO navigation_qq_bot;
GRANT SELECT, INSERT, UPDATE, DELETE ON navigation.qq_codex_attachment_receptions, navigation.qq_codex_pending_files,
  navigation.qq_codex_sessions, navigation.qq_codex_group_sessions TO navigation_qq_bot;
GRANT SELECT, INSERT, DELETE ON navigation.qq_codex_events TO navigation_qq_bot;
GRANT SELECT, INSERT, DELETE ON navigation.qq_codex_outbox TO navigation_qq_bot;
GRANT UPDATE (next_attempt) ON navigation.qq_codex_outbox TO navigation_qq_bot;
GRANT SELECT ON navigation.qq_codex_jobs TO navigation_qq_bot;
GRANT INSERT (id,user_id,qq_id,event_key,project,prompt,created_at,group_id,reply_mode,attachments_json,runtime_json),
  UPDATE (cancel,state,result,session_id,commit_sha,finished_at,artifacts_json,failure_kind,conversation_id)
  ON navigation.qq_codex_jobs TO navigation_qq_bot;
GRANT SELECT (id,user_id,project,group_id,session_id,source,created_at,_sqlite_rowid),
  UPDATE (session_id,updated_at), DELETE ON navigation.codex_conversations TO navigation_qq_bot;
