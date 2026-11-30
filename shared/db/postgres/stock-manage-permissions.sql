DO $role$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'navigation_stock_manage') THEN
    CREATE ROLE navigation_stock_manage NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO navigation_stock_manage', current_database());
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='navigation' AND tablename='meta' AND policyname='runtime_meta_access') THEN
    CREATE POLICY runtime_meta_access ON navigation.meta TO PUBLIC USING (current_user <> 'navigation_codex_worker');
  END IF;
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='navigation' AND tablename='bookkeeping_entries' AND policyname='market_runtime_access') THEN
    CREATE POLICY market_runtime_access ON navigation.bookkeeping_entries TO PUBLIC USING (true);
  END IF;
END
$role$;

ALTER TABLE navigation.meta ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_account_metadata ON navigation.meta;
CREATE POLICY stock_account_metadata ON navigation.meta AS RESTRICTIVE FOR SELECT TO navigation_stock_manage
  USING (key = 'portfolio_legacy_owner');

ALTER TABLE navigation.bookkeeping_entries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_unlink_ledger_entry ON navigation.bookkeeping_entries;
CREATE POLICY stock_unlink_ledger_entry ON navigation.bookkeeping_entries AS RESTRICTIVE FOR INSERT TO navigation_stock_manage
  WITH CHECK (type='余额调整' AND category='证券解绑估值' AND affects_balance=1 AND raw::jsonb->>'kind'='investment-unlink');

GRANT USAGE ON SCHEMA navigation TO navigation_stock_manage;
GRANT SELECT (key,value) ON navigation.meta TO navigation_stock_manage;
GRANT SELECT ON navigation.navigation_schema_migrations, navigation.portfolio_users, navigation.investment_accounts,
  navigation.fund_holdings, navigation.dip_cash_funds, navigation.portfolio_user_meta,
  navigation.bookkeeping_accounts, navigation.bookkeeping_entries, navigation.bookkeeping_groups,
  navigation.bookkeeping_categories, navigation.bookkeeping_catalog_init, navigation.bookkeeping_security_prices,
  navigation.bookkeeping_security_history_meta, navigation.quant_user_state, navigation.quant_backtest_results
  TO navigation_stock_manage;
GRANT SELECT (user_id,date) ON navigation.bookkeeping_asset_snapshots TO navigation_stock_manage;
GRANT INSERT (user_id,data,updated_at), UPDATE (data,updated_at) ON navigation.portfolio_users TO navigation_stock_manage;
GRANT INSERT (id,user_id,name,currency,bookkeeping_id,baseline_cash,baseline_at,old_ledger_balance,created_at),
  UPDATE (name,bookkeeping_id,baseline_cash,baseline_at,old_ledger_balance,baseline_entry_ids,baseline_trade_ids)
  ON navigation.investment_accounts TO navigation_stock_manage;
GRANT INSERT (user_id,account_id,action,data,at) ON navigation.investment_account_audit TO navigation_stock_manage;
GRANT INSERT (user_id,account_id,delta,reason,at) ON navigation.dip_cash_fund_audit TO navigation_stock_manage;
GRANT INSERT (user_id,account_id,reserved), UPDATE (reserved) ON navigation.dip_cash_funds TO navigation_stock_manage;
GRANT INSERT (user_id,account_id,code,name,shares,cost,nav,nav_date), UPDATE (name,shares,cost), DELETE
  ON navigation.fund_holdings TO navigation_stock_manage;
GRANT INSERT (user_id,key,value), UPDATE (value) ON navigation.portfolio_user_meta TO navigation_stock_manage;
GRANT INSERT (id,user_id,date,type,amount,currency,category,account_id,note,affects_balance,raw,created_at)
  ON navigation.bookkeeping_entries TO navigation_stock_manage;
GRANT INSERT (id,user_id,name,sort_order) ON navigation.bookkeeping_groups TO navigation_stock_manage;
GRANT INSERT (id,user_id,kind,parent_id,name,sort_order) ON navigation.bookkeeping_categories TO navigation_stock_manage;
GRANT INSERT (user_id) ON navigation.bookkeeping_catalog_init TO navigation_stock_manage;
GRANT INSERT (user_id,symbol,date,close,source), UPDATE (close,source)
  ON navigation.bookkeeping_security_prices TO navigation_stock_manage;
GRANT INSERT (user_id,symbol,start,"end",attempted_at,status,splits), UPDATE (start,"end",attempted_at,status,splits)
  ON navigation.bookkeeping_security_history_meta TO navigation_stock_manage;
GRANT INSERT (user_id,data,updated_at), UPDATE (data,updated_at) ON navigation.quant_user_state TO navigation_stock_manage;
GRANT INSERT (id,user_id,payload,created_at), DELETE ON navigation.quant_backtest_results TO navigation_stock_manage;
