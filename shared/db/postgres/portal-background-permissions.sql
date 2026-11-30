DO $role$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'navigation_portal_background') THEN
    CREATE ROLE navigation_portal_background NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO navigation_portal_background', current_database());
END
$role$;

CREATE OR REPLACE FUNCTION navigation.touch_portal_background_heartbeat()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $body$
  INSERT INTO navigation.meta(key, value)
  VALUES ('portal_background_heartbeat', floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text)
  ON CONFLICT (key) DO UPDATE SET value = excluded.value
$body$;

CREATE OR REPLACE FUNCTION navigation.lock_background_video_post(post_id text)
RETURNS TABLE(author_id text) LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $body$
  SELECT p.author_id FROM navigation.blog_posts p WHERE p.id = $1 FOR UPDATE
$body$;

REVOKE ALL ON FUNCTION navigation.touch_portal_background_heartbeat(), navigation.lock_background_video_post(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION navigation.touch_portal_background_heartbeat(), navigation.lock_background_video_post(text) TO navigation_portal_background;
GRANT USAGE ON SCHEMA navigation TO navigation_portal_background;
GRANT SELECT ON navigation.navigation_schema_migrations, navigation.torn_worker_rbac,
  navigation.blog_video_uploads, navigation.blog_video_parts, navigation.blog_media_cleanup,
  navigation.bookkeeping_accounts, navigation.bookkeeping_entries, navigation.bookkeeping_groups,
  navigation.bookkeeping_categories, navigation.bookkeeping_catalog_init, navigation.bookkeeping_settings,
  navigation.bookkeeping_fx_history, navigation.bookkeeping_fx_history_meta, navigation.bookkeeping_asset_baselines,
  navigation.bookkeeping_asset_snapshots, navigation.investment_accounts, navigation.fund_holdings,
  navigation.portfolio_users TO navigation_portal_background;
GRANT SELECT (id, url, post_id, kind, storage_key, position, thumbnail_data, thumbnail_attempts)
  ON navigation.blog_media TO navigation_portal_background;
GRANT UPDATE (state, progress, error, media_id) ON navigation.blog_video_uploads TO navigation_portal_background;
GRANT INSERT (id, post_id, author_id, kind, mime_type, url, storage_key, position, created_at, thumbnail_data),
  UPDATE (thumbnail_data, thumbnail_attempts) ON navigation.blog_media TO navigation_portal_background;
GRANT INSERT (id, user_id, kind, storage_key, multipart_id, next_at, created_at),
  UPDATE (attempts, last_error, next_at), DELETE ON navigation.blog_media_cleanup TO navigation_portal_background;
GRANT INSERT ON navigation.bookkeeping_groups, navigation.bookkeeping_categories,
  navigation.bookkeeping_catalog_init, navigation.bookkeeping_fx_history, navigation.bookkeeping_fx_history_meta,
  navigation.bookkeeping_asset_baselines, navigation.bookkeeping_asset_snapshots TO navigation_portal_background;
GRANT UPDATE (rate, source) ON navigation.bookkeeping_fx_history TO navigation_portal_background;
GRANT UPDATE (updated_at) ON navigation.bookkeeping_fx_history_meta TO navigation_portal_background;
GRANT UPDATE (captured_at, balance, details) ON navigation.bookkeeping_asset_snapshots TO navigation_portal_background;
