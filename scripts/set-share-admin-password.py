#!/usr/bin/env python3
"""Reset Share admin password in app.db (uses PHP password_hash via docker)."""
from contextlib import closing
from getpass import getpass
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB = Path(os.environ.get('SHARE_DB', str(ROOT / 'siyuan-share' / 'data/storage/app.db')))
CONTAINER = os.environ.get('SHARE_CONTAINER', 'siyuan-share-web')
USERNAME = os.environ.get('SHARE_ADMIN_USER', 'admin')


def prepare_new_hash(raw: str, current_hash: str) -> str:
    cmd = [
        'docker', 'exec', '-i', CONTAINER, 'php', '-r',
        '''[$password, $current] = json_decode(stream_get_contents(STDIN), true, flags: JSON_THROW_ON_ERROR);
        if (password_get_info($current)['algoName'] === 'unknown') { exit(4); }
        if (password_verify($password, $current)) { exit(3); }
        $new = password_hash($password, PASSWORD_DEFAULT);
        if (!password_verify($password, $new)) { exit(5); }
        echo $new;''',
    ]
    try:
        result = subprocess.run(cmd, input=json.dumps([raw, current_hash]), universal_newlines=True,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    except FileNotFoundError:
        result = None
    if result is not None:
        if result.returncode == 0 and result.stdout.startswith('$'):
            return result.stdout.strip()
        if result.returncode == 3:
            raise ValueError('Choose a password different from the current password')
        if result.returncode in (4, 5):
            raise ValueError('PHP could not verify a Share password hash')
    try:
        import bcrypt
    except ImportError:
        raise ValueError('Need Docker PHP or bcrypt to hash a Share password') from None
    if bcrypt.checkpw(raw.encode(), current_hash.encode()):
        raise ValueError('Choose a password different from the current password')
    return bcrypt.hashpw(raw.encode(), bcrypt.gensalt()).decode()


def main():
    if not DB.exists():
        print(f'db not found: {DB}', file=sys.stderr)
        return 1
    password = getpass('New Share admin password: ') if sys.stdin.isatty() else sys.stdin.read().rstrip('\r\n')
    if not password or len(password.encode()) > 72 or '\x00' in password:
        print('Enter a Share admin password of 1–72 UTF-8 bytes with no NUL characters', file=sys.stderr)
        return 1
    try:
        conn = sqlite3.connect(DB.resolve().as_uri() + '?mode=rw', uri=True)
        with closing(conn), conn:
            admin = conn.execute(
                "SELECT id, password_hash FROM users WHERE username = ? AND role = 'admin' AND disabled = 0",
                (USERNAME,),
            ).fetchone()
            if admin is None:
                raise ValueError('No enabled Share administrator with the specified username')
            user_id, current_hash = admin
            new_hash = prepare_new_hash(password, current_hash)
            updated = conn.execute(
                "UPDATE users SET password_hash = ?, updated_at = datetime('now'), must_change_password = 0 "
                "WHERE id = ? AND username = ? AND password_hash = ? AND role = 'admin' AND disabled = 0",
                (new_hash, user_id, USERNAME, current_hash),
            )
            if updated.rowcount != 1:
                raise ValueError('The Share administrator changed while preparing the password')
    except (ValueError, sqlite3.Error) as error:
        print(error, file=sys.stderr)
        return 1
    print(f'share admin ({USERNAME}) password updated')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
