DO $role$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'navigation_torn_worker') THEN
    CREATE ROLE navigation_torn_worker NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO navigation_torn_worker', current_database());
END
$role$;

CREATE OR REPLACE VIEW navigation.torn_worker_rbac AS
SELECT snapshot.id, snapshot.revision,
  COALESCE((SELECT jsonb_object_agg(entry.key, entry.value)
     FROM jsonb_each(snapshot.payload::jsonb) AS entry
    WHERE entry.key IN ('roles', 'permissions', 'menus', 'accessPolicy', 'guestUserId', 'guestModuleBrowsingVersion',
                        'guestUsersBrowsingVersion', 'guestChainBrowsingVersion', 'guestFactionBrowsingVersion',
                        'guestCashPermissionsMigrated')), '{}'::jsonb) ||
  jsonb_build_object('users', COALESCE((
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', person->'id', 'username', person->'username', 'roleIds', person->'roleIds', 'enabled', person->'enabled'
    )) ORDER BY position)
    FROM jsonb_array_elements(snapshot.payload::jsonb->'users') WITH ORDINALITY AS entry(person, position)
  ), '[]'::jsonb)) AS payload
FROM navigation.rbac_snapshot AS snapshot
WHERE snapshot.id = 1;

CREATE OR REPLACE FUNCTION navigation.touch_torn_worker_heartbeat()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $body$
  INSERT INTO navigation.meta(key, value)
  VALUES ('torn_monitor_worker_heartbeat', floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text)
  ON CONFLICT (key) DO UPDATE SET value = excluded.value
$body$;

REVOKE ALL ON TABLE navigation.torn_worker_rbac FROM PUBLIC;
REVOKE ALL ON FUNCTION navigation.touch_torn_worker_heartbeat() FROM PUBLIC;
GRANT USAGE ON SCHEMA navigation TO navigation_torn_worker;
GRANT SELECT ON navigation.navigation_schema_migrations, navigation.torn_worker_rbac,
  navigation.torn_chain_monitors TO navigation_torn_worker;
GRANT SELECT, INSERT, UPDATE ON navigation.torn_chain_notifications, navigation.torn_company_alerts,
  navigation.torn_company_monitor_state, navigation.torn_destruction_monitors, navigation.torn_destruction_observations,
  navigation.torn_faction_networth, navigation.torn_faction_rows, navigation.torn_faction_scans, navigation.torn_monitor_runs,
  navigation.torn_shopping, navigation.torn_undercut_runtime, navigation.torn_user_monitors TO navigation_torn_worker;
GRANT DELETE ON navigation.torn_faction_networth, navigation.torn_faction_rows TO navigation_torn_worker;
GRANT EXECUTE ON FUNCTION navigation.touch_torn_worker_heartbeat() TO navigation_torn_worker;
