import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import psycopg


spec = importlib.util.spec_from_file_location('backup', Path(__file__).with_name('backup-navigation.py'))
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)

POLICY_ROLES = (
    'navigation_codex_worker', 'navigation_portal',
    'navigation_qqq_dip', 'navigation_stock_manage',
)
POLICY_ROLE_LIST = ', '.join(POLICY_ROLES)
PERMISSIONS = Path(__file__).resolve().parents[1] / 'shared/db/postgres'


class PostgreSQLBackupTest(unittest.TestCase):
    def test_archive_and_restore_postgres_with_runtime_files(self):
        self.assertRegex(os.environ.get('PGDATABASE', ''), r'^navigation_rehearsal_')
        prepare_roles = (PERMISSIONS / 'restore-policy-roles.sql').read_text(encoding='utf-8')
        with psycopg.connect(autocommit=True) as db:
            self.assertRegex(db.execute('SELECT current_database()').fetchone()[0], r'^navigation_rehearsal_')
            self.assertEqual(db.execute(
                'SELECT rolname FROM pg_roles WHERE rolname::text = ANY(%s)',
                (list(POLICY_ROLES),),
            ).fetchall(), [])
            db.execute('CREATE DATABASE navigation_restore_backup_ci')
            try:
                with db.transaction():
                    db.execute(prepare_roles)
                    db.execute('CREATE SCHEMA navigation')
                    db.execute('CREATE TABLE navigation.sample (amount BIGINT, media BYTEA)')
                    db.execute('INSERT INTO navigation.sample VALUES (%s, %s)', (2**60, b'\x00\xff'))
                    db.execute('ALTER TABLE navigation.sample ENABLE ROW LEVEL SECURITY')
                    db.execute('CREATE POLICY empty_sample ON navigation.sample FOR SELECT USING (false)')
                    db.execute(f'CREATE POLICY scoped_sample ON navigation.sample AS RESTRICTIVE '
                               f'TO {POLICY_ROLE_LIST} USING (false)')
                    db.execute('CREATE ROLE navigation_backup LOGIN NOINHERIT')
                    db.execute('GRANT USAGE ON SCHEMA navigation TO navigation_backup')
                    db.execute('GRANT SELECT ON navigation.sample TO navigation_backup')
                try:
                    with tempfile.TemporaryDirectory() as directory:
                        root = Path(directory) / 'repo'
                        (root / 'data').mkdir(parents=True)
                        (root / 'data' / 'navigation.db').write_bytes(b'obsolete SQLite')
                        (root / 'data' / 'settings.json').write_text('{}', encoding='utf-8')
                        with self.assertRaisesRegex(RuntimeError, 'PostgreSQL snapshot failed'):
                            backup.backup(root, Path(directory) / 'archives', postgres_service='backup-source')
                        with db.transaction():
                            permissions = PERMISSIONS / 'backup-permissions.sql'
                            db.execute(permissions.read_text(encoding='utf-8'))
                        with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                            with db.transaction():
                                db.execute('SET LOCAL ROLE navigation_backup')
                                db.execute('DELETE FROM navigation.sample')
                        archive = backup.backup(root, Path(directory) / 'archives', postgres_service='backup-source')
                        db.execute('DROP POLICY scoped_sample ON navigation.sample')
                        db.execute(f'DROP ROLE {POLICY_ROLE_LIST}')
                        with self.assertRaises(subprocess.CalledProcessError):
                            backup.verify(archive, postgres_service='backup-restore')
                        db.execute(prepare_roles)
                        db.execute(prepare_roles)
                        manifest = backup.verify(archive, postgres_service='backup-restore')
                        self.assertEqual(manifest['databaseFormat'], 'postgres-custom')
                        self.assertEqual(set(manifest['files']), {'data/navigation.pgdump', 'data/settings.json'})
                        with psycopg.connect(dbname='navigation_restore_backup_ci') as restored:
                            self.assertEqual(restored.execute('SELECT amount,media FROM navigation.sample').fetchall(), [(2**60, b'\x00\xff')])
                            roles = restored.execute(
                                """SELECT roles::text[] FROM pg_policies
                                   WHERE schemaname = 'navigation' AND tablename = 'sample'
                                     AND policyname = 'scoped_sample' AND permissive = 'RESTRICTIVE'"""
                            ).fetchone()[0]
                            self.assertCountEqual(roles, POLICY_ROLES)
                            privileged_roles = restored.execute(
                                """SELECT rolname FROM pg_roles WHERE rolname::text = ANY(%s)
                                   AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole
                                        OR rolcreatedb OR rolreplication OR rolinherit
                                        OR has_table_privilege(oid, 'navigation.sample', 'SELECT,INSERT,UPDATE,DELETE'))""",
                                (list(POLICY_ROLES),),
                            ).fetchall()
                            self.assertEqual(privileged_roles, [])
                        with self.assertRaisesRegex(RuntimeError, 'restore requires an empty'):
                            backup.verify(archive, postgres_service='backup-restore')
                finally:
                    db.execute('DROP SCHEMA navigation CASCADE')
                    db.execute('DROP OWNED BY navigation_backup')
                    db.execute('DROP ROLE navigation_backup')
            finally:
                db.execute('DROP DATABASE navigation_restore_backup_ci')
                db.execute(f'DROP ROLE IF EXISTS {POLICY_ROLE_LIST}')


if __name__ == '__main__':
    unittest.main()
