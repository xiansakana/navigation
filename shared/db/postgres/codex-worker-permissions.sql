DO $role$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'navigation_codex_worker') THEN
    CREATE ROLE navigation_codex_worker NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO navigation_codex_worker', current_database());
END
$role$;

ALTER TABLE navigation.meta ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS runtime_meta_access ON navigation.meta;
CREATE POLICY runtime_meta_access ON navigation.meta TO PUBLIC
  USING (current_user <> 'navigation_codex_worker');
DROP POLICY IF EXISTS codex_worker_meta_access ON navigation.meta;
CREATE POLICY codex_worker_meta_access ON navigation.meta TO navigation_codex_worker
  USING (key IN ('codex_worker_heartbeat', 'codex_auth_email_monitor'));

GRANT USAGE ON SCHEMA navigation TO navigation_codex_worker;
GRANT SELECT ON navigation.navigation_schema_migrations, navigation.torn_worker_rbac,
  navigation.qq_codex_settings, navigation.qq_codex_jobs, navigation.codex_conversations,
  navigation.codex_todos, navigation.codex_job_progress TO navigation_codex_worker;
GRANT SELECT (key, value), INSERT (key, value), UPDATE (value) ON navigation.meta TO navigation_codex_worker;
GRANT SELECT, INSERT, UPDATE (session_id) ON navigation.qq_codex_sessions, navigation.qq_codex_group_sessions TO navigation_codex_worker;
GRANT INSERT (id,user_id,qq_id,event_key,project,prompt,created_at,runtime_json,origin,conversation_id),
  UPDATE (state,heartbeat,runtime_json,session_id,conversation_id,todo_id,result,commit_sha,finished_at,artifacts_json,failure_kind)
  ON navigation.qq_codex_jobs TO navigation_codex_worker;
GRANT INSERT (id,user_id,project,title,source,created_at,updated_at), UPDATE (title,session_id,updated_at), DELETE
  ON navigation.codex_conversations TO navigation_codex_worker;
GRANT UPDATE (state,note,next_check_at,reset_at,updated_at,conversation_id,job_id,attempts)
  ON navigation.codex_todos TO navigation_codex_worker;
GRANT INSERT (job_id,kind,text,created_at) ON navigation.codex_job_progress TO navigation_codex_worker;
GRANT INSERT (user_id,qq_id,message,created_at,group_id,full_result,artifact_json,source_group_id)
  ON navigation.qq_codex_outbox TO navigation_codex_worker;
