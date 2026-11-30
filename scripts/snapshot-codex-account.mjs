import assert from 'node:assert/strict';
import { cp, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

const [source, target, finalPath] = process.argv.slice(2);
assert.ok([source, target, finalPath].every(value => value && path.isAbsolute(value)));
for (const entry of await readdir(source, { withFileTypes: true })) {
  if (entry.isSymbolicLink()) continue;
  const input = path.join(source, entry.name);
  const output = path.join(target, entry.name);
  if (entry.isFile() && entry.name.endsWith('.sqlite') && !/^logs_/.test(entry.name)) {
    const database = new DatabaseSync(input, { readOnly: true });
    try { await backup(database, output); }
    finally { database.close(); }
  } else if (['auth.json', 'config.toml', 'installation_id', 'sessions', 'archived_sessions', 'skills', 'plugins'].includes(entry.name)) {
    await cp(input, output, { recursive:true, errorOnExist:true, force:false, preserveTimestamps:true });
  }
}

const oldPrefix = source + path.sep;
const newPrefix = finalPath + path.sep;
const index = new DatabaseSync(path.join(target, 'state_5.sqlite'));
try {
  const paths = index.prepare('SELECT rollout_path FROM threads WHERE rollout_path LIKE ?').all(oldPrefix + '%');
  if (paths.length && !paths.some(row => existsSync(path.join(target, row.rollout_path.slice(oldPrefix.length))))) {
    throw new Error('Codex snapshot is missing its rollout files');
  }
  index.exec('BEGIN IMMEDIATE');
  try {
    for (const [table, column] of [['threads', 'rollout_path'], ['threads', 'agent_path'], ['rollout_migration_skipped_rollouts', 'rollout_path']]) {
      if (index.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(table, column)) {
        index.prepare(`UPDATE ${table} SET ${column}=? || substr(${column}, ?) WHERE ${column} LIKE ?`)
          .run(newPrefix, oldPrefix.length + 1, oldPrefix + '%');
      }
    }
    index.exec('COMMIT');
  } catch (error) { index.exec('ROLLBACK'); throw error; }
  console.log(JSON.stringify({ codexRolloutsRebased: paths.length }));
} finally { index.close(); }
