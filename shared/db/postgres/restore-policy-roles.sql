-- Bootstrap the cluster roles referenced by archived row-level policies.
-- Run on the recovery cluster before pg_restore. Existing roles retain their attributes.
DO $$
DECLARE
    policy_role text;
BEGIN
    FOREACH policy_role IN ARRAY ARRAY[
        'navigation_codex_worker',
        'navigation_portal',
        'navigation_qqq_dip',
        'navigation_stock_manage'
    ] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = policy_role) THEN
            EXECUTE format(
                'CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
                policy_role
            );
        END IF;
    END LOOP;
END
$$;
