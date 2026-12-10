-- One-way cleanup of retired compatibility tables. No schema version bump:
-- rolling deployments must keep 003-runtime-state as the readiness version.
DROP TABLE IF EXISTS navigation.blog_images;
DROP TABLE IF EXISTS navigation.torn_chain_monitors;
DROP TABLE IF EXISTS navigation.torn_chain_observations;
