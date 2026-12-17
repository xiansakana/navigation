-- qqq-dip multi-owner support.
-- Aligns qqq-dip's DB access model with stock-manage: the role can read/write all
-- rows in the shared portfolio tables; per-user isolation is enforced by the
-- application, which always filters by the authenticated x-portal-user-id.
-- Run as navigation_db_admin (via provision-postgres-runtime-role.sh / ecs-update).

-- 1. Remove the single-owner restrictive policy on qqq-dip tables. The permissive
--    market_runtime_access policy (USING true) remains, giving broad row access.
DO $scope$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['qqq_dip_state', 'portfolio_users', 'investment_accounts', 'fund_holdings',
    'dip_cash_funds', 'bookkeeping_accounts', 'bookkeeping_entries', 'investment_account_audit', 'dip_cash_fund_audit',
    'portfolio_user_meta'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS qqq_dip_owner_scope ON navigation.%I', relation);
  END LOOP;
END
$scope$;

-- 2. Allow qqq-dip to change the state row key (needed for the default → usr_admin migration).
GRANT UPDATE (id, data, updated_at) ON navigation.qqq_dip_state TO navigation_qqq_dip;
GRANT UPDATE (user_id, data, updated_at) ON navigation.portfolio_users TO navigation_qqq_dip;

-- 3. Migrate the legacy single state document to the original owner (admin).
--    The row key changes from 'default' to 'usr_admin'; data is preserved verbatim.
DO $migrate$
BEGIN
  IF EXISTS (SELECT 1 FROM navigation.qqq_dip_state WHERE id = 'default')
     AND NOT EXISTS (SELECT 1 FROM navigation.qqq_dip_state WHERE id = 'usr_admin') THEN
    UPDATE navigation.qqq_dip_state SET id = 'usr_admin', updated_at = now() WHERE id = 'default';
  END IF;
END
$migrate$;

-- Intentionally no navigation_schema_migrations row: schema version tracks the
-- baseline layout, while this is an in-place policy/grant/data migration.
