DO $role$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'navigation_knowledge_storage') THEN
    CREATE ROLE navigation_knowledge_storage NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO navigation_knowledge_storage', current_database());
END
$role$;

CREATE OR REPLACE FUNCTION navigation.guard_knowledge_storage_state()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $body$
BEGIN
  IF current_user = 'navigation_knowledge_storage' AND NEW.state IS DISTINCT FROM OLD.state AND (
    OLD.state IN ('waiting','deleting') OR NEW.state NOT IN ('uploading','verifying','verified','ready','failed')
  ) THEN
    RAISE insufficient_privilege USING MESSAGE = 'The storage worker cannot change the document deletion intent';
  END IF;
  RETURN NEW;
END
$body$;

CREATE OR REPLACE TRIGGER knowledge_storage_state_guard
BEFORE UPDATE OF state ON navigation.knowledge_sources
FOR EACH ROW EXECUTE FUNCTION navigation.guard_knowledge_storage_state();

CREATE OR REPLACE FUNCTION navigation.finish_knowledge_storage_delete(owner_id text, doc_id text, archive_lease text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $body$
BEGIN
  PERFORM 1 FROM navigation.knowledge_documents d
    WHERE d.user_id = owner_id AND d.id = doc_id AND d.status = 'deleting' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM navigation.knowledge_sources s
    WHERE s.user_id = owner_id AND s.document_id = doc_id AND s.state = 'deleting' AND s.lease = archive_lease FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM navigation.knowledge_imports i
    WHERE i.user_id = owner_id AND i.document_id = doc_id
      AND i.state = 'downloading' AND i.heartbeat > floor(extract(epoch FROM clock_timestamp()) * 1000) - 120000
    FOR UPDATE;
  IF FOUND THEN RETURN false; END IF;
  DELETE FROM navigation.mingli_knowledge_cases WHERE user_id = owner_id AND document_id = doc_id;
  DELETE FROM navigation.mingli_knowledge_index WHERE user_id = owner_id AND document_id = doc_id;
  DELETE FROM navigation.knowledge_sources WHERE user_id = owner_id AND document_id = doc_id;
  DELETE FROM navigation.knowledge_reanalyses WHERE user_id = owner_id AND document_id = doc_id;
  DELETE FROM navigation.knowledge_note_versions WHERE user_id = owner_id AND document_id = doc_id;
  DELETE FROM navigation.knowledge_local_inputs WHERE user_id = owner_id AND document_id = doc_id;
  DELETE FROM navigation.knowledge_imports WHERE user_id = owner_id AND document_id = doc_id;
  DELETE FROM navigation.knowledge_codex_calls WHERE user_id = owner_id AND document_id = doc_id;
  DELETE FROM navigation.knowledge_parts WHERE document_id = doc_id;
  DELETE FROM navigation.knowledge_documents WHERE user_id = owner_id AND id = doc_id;
  RETURN true;
END
$body$;

REVOKE ALL ON FUNCTION navigation.finish_knowledge_storage_delete(text, text, text) FROM PUBLIC;
GRANT USAGE ON SCHEMA navigation TO navigation_knowledge_storage;
GRANT SELECT ON navigation.navigation_schema_migrations, navigation.knowledge_sources TO navigation_knowledge_storage;
GRANT SELECT (id, user_id, byte_size, original_name) ON navigation.knowledge_documents TO navigation_knowledge_storage;
GRANT UPDATE (lease, heartbeat, attempts, state, sha1, sha256, verified_at, error, next_retry,
  upload_started_at, upload_ms, verification_started_at, verification_ms)
  ON navigation.knowledge_sources TO navigation_knowledge_storage;
GRANT EXECUTE ON FUNCTION navigation.finish_knowledge_storage_delete(text, text, text) TO navigation_knowledge_storage;
