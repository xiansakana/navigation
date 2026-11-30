DO $role$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'navigation_qqq_dip') THEN
    CREATE ROLE navigation_qqq_dip NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO navigation_qqq_dip', current_database());
END
$role$;

CREATE OR REPLACE FUNCTION navigation.qqq_dip_owner()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $body$
  SELECT value FROM navigation.meta WHERE key = 'portfolio_legacy_owner'
$body$;
REVOKE ALL ON FUNCTION navigation.qqq_dip_owner() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION navigation.qqq_dip_owner() TO navigation_qqq_dip;

DO $scope$
DECLARE
  relation text;
  predicate text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['qqq_dip_state', 'portfolio_users', 'investment_accounts', 'fund_holdings',
    'dip_cash_funds', 'bookkeeping_accounts', 'bookkeeping_entries', 'investment_account_audit', 'dip_cash_fund_audit',
    'portfolio_user_meta'] LOOP
    predicate := CASE relation
      WHEN 'qqq_dip_state' THEN 'id = ''default'''
      WHEN 'portfolio_user_meta' THEN 'user_id = (SELECT navigation.qqq_dip_owner()) AND key IN (''fxSource'', ''fxUpdatedAt'', ''dip_cash_migrated'')'
      ELSE 'user_id = (SELECT navigation.qqq_dip_owner())'
    END;
    EXECUTE format('ALTER TABLE navigation.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('DROP POLICY IF EXISTS market_runtime_access ON navigation.%I', relation);
    EXECUTE format('CREATE POLICY market_runtime_access ON navigation.%I TO PUBLIC USING (true)', relation);
    EXECUTE format('DROP POLICY IF EXISTS qqq_dip_owner_scope ON navigation.%I', relation);
    EXECUTE format('CREATE POLICY qqq_dip_owner_scope ON navigation.%I AS RESTRICTIVE TO navigation_qqq_dip USING (%s)', relation, predicate);
  END LOOP;
END
$scope$;

GRANT USAGE ON SCHEMA navigation TO navigation_qqq_dip;
GRANT SELECT ON navigation.navigation_schema_migrations, navigation.qqq_dip_state, navigation.portfolio_users,
  navigation.investment_accounts, navigation.fund_holdings, navigation.dip_cash_funds,
  navigation.bookkeeping_accounts, navigation.bookkeeping_entries, navigation.portfolio_user_meta TO navigation_qqq_dip;
GRANT INSERT (id,data,updated_at), UPDATE (data,updated_at) ON navigation.qqq_dip_state TO navigation_qqq_dip;
GRANT INSERT (user_id,data,updated_at), UPDATE (data,updated_at) ON navigation.portfolio_users TO navigation_qqq_dip;
GRANT UPDATE (baseline_cash) ON navigation.investment_accounts TO navigation_qqq_dip;
GRANT UPDATE (reserved) ON navigation.dip_cash_funds TO navigation_qqq_dip;
GRANT INSERT (user_id,account_id,action,data,at) ON navigation.investment_account_audit TO navigation_qqq_dip;
GRANT INSERT (user_id,account_id,delta,reason,at) ON navigation.dip_cash_fund_audit TO navigation_qqq_dip;
GRANT INSERT (user_id,key,value), UPDATE (value) ON navigation.portfolio_user_meta TO navigation_qqq_dip;
