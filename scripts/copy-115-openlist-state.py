#!/usr/bin/env python3
"""Copy live OpenList configuration and a consistent SQLite snapshot."""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3


def copy_state(source, target):
    if source == target or any(target.iterdir()):
        raise RuntimeError('OpenList copy requires a separate empty target directory')
    config = json.loads((source / 'config.json').read_text(encoding='utf-8'))
    if config['scheme']['address'] != '127.0.0.1' or config['database']['type'] != 'sqlite3':
        raise RuntimeError('Expected a loopback OpenList instance with SQLite')

    for group, key in [
        ('database', 'db_file'), (None, 'temp_dir'), (None, 'bleve_dir'), ('log', 'name')
    ]:
        values = config if group is None else config[group]
        path = Path(values[key]).resolve()
        # The production state paths are absolute and contained in the instance.
        values[key] = str(target / path.relative_to(source))

    if Path(config['database']['db_file']) != target / 'data.db':
        raise RuntimeError('Unexpected OpenList SQLite filename')
    with closing(sqlite3.connect((source / 'data.db').as_uri() + '?mode=ro', uri=True)) as original:
        with closing(sqlite3.connect(target / 'data.db')) as snapshot:
            original.backup(snapshot)
            if snapshot.execute('PRAGMA journal_mode=DELETE').fetchone() != ('delete',):
                raise RuntimeError('OpenList backup could not be made self-contained')
            if snapshot.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
                raise RuntimeError('OpenList backup integrity check failed')
    with (target / 'config.json').open('x', encoding='utf-8') as output:
        json.dump(config, output, ensure_ascii=False, indent=2)
        output.write('\n')


if __name__ == '__main__':
    arguments = argparse.ArgumentParser(description=__doc__)
    arguments.add_argument('source', type=Path)
    arguments.add_argument('target', type=Path)
    args = arguments.parse_args()
    os.umask(0o077)
    copy_state(args.source.resolve(strict=True), args.target.resolve(strict=True))
