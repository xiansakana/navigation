DO $backup$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'navigation_backup') THEN
    CREATE ROLE navigation_backup NOLOGIN;
  END IF;
  IF EXISTS (SELECT FROM pg_auth_members WHERE roleid = 'navigation_backup'::regrole OR member = 'navigation_backup'::regrole) THEN
    RAISE EXCEPTION 'The backup role must have no role memberships';
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO navigation_backup', current_database());
END
$backup$;

ALTER ROLE navigation_backup NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOREPLICATION BYPASSRLS;
ALTER ROLE navigation_backup SET default_transaction_read_only = on;
GRANT USAGE ON SCHEMA navigation TO navigation_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA navigation TO navigation_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA navigation TO navigation_backup;
ALTER DEFAULT PRIVILEGES IN SCHEMA navigation GRANT SELECT ON TABLES TO navigation_backup;
ALTER DEFAULT PRIVILEGES IN SCHEMA navigation GRANT SELECT ON SEQUENCES TO navigation_backup;

DO $backup$
BEGIN
  IF has_schema_privilege('navigation_backup', 'navigation', 'CREATE')
    OR has_schema_privilege('navigation_backup', 'public', 'CREATE')
    OR EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'navigation' AND (
        c.relkind IN ('r', 'p', 'v', 'm', 'f') AND (
          has_any_column_privilege('navigation_backup', c.oid, 'INSERT,UPDATE,REFERENCES')
          OR has_table_privilege('navigation_backup', c.oid, 'DELETE,TRUNCATE,TRIGGER')
        ) OR c.relkind = 'S' AND has_sequence_privilege('navigation_backup', c.oid, 'USAGE,UPDATE')
      )
    ) OR EXISTS (
      SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'navigation' AND p.prosecdef AND has_function_privilege('navigation_backup', p.oid, 'EXECUTE')
    ) THEN
    RAISE EXCEPTION 'The backup role must only read application data';
  END IF;
END
$backup$;
