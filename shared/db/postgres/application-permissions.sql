DO $permissions$
DECLARE
  relation record;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'navigation_app') THEN
    CREATE ROLE navigation_app NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO navigation_app', current_database());
  GRANT USAGE ON SCHEMA navigation TO navigation_app;
  FOR relation IN
    SELECT c.relname, c.relkind FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'navigation' AND c.relkind IN ('r','p','S')
  LOOP
    IF relation.relkind = 'S' THEN
      EXECUTE format('GRANT USAGE ON SEQUENCE navigation.%I TO navigation_app', relation.relname);
    ELSIF relation.relname = 'navigation_schema_migrations' THEN
      EXECUTE format('GRANT SELECT ON TABLE navigation.%I TO navigation_app', relation.relname);
    ELSE
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE navigation.%I TO navigation_app', relation.relname);
    END IF;
  END LOOP;
END
$permissions$;
