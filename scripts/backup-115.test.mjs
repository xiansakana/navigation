import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { archiveBackup, validateBackupPath, decryptBackup } from './backup-115.mjs';

function mockStorage(rootPath, profile) {
  const objects = new Map();
  return {
    config: { rootPath },
    objects,
    validatePath(objectPath) { return validateBackupPath(profile, rootPath, objectPath); },
    async mkdir() {},
    async exists(objectPath) {
      this.validatePath(objectPath);
      const body = objects.get(objectPath);
      return body ? { size: body.length } : null;
    },
    async api(_route, _data, options) {
      const objectPath = decodeURIComponent(options.headers['File-Path']);
      this.validatePath(objectPath);
      objects.set(objectPath, options.body);
      return { code: 200, data: null };
    },
    async verify(objectPath, bytes, sha256) {
      this.validatePath(objectPath);
      const body = objects.get(objectPath);
      assert.equal(body.length, bytes);
      assert.equal(crypto.createHash('sha256').update(body).digest('hex'), sha256);
    }
  };
}

test('Siyuan profile uploads to dedicated root, keeps local archive and records profile', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'siyuan-backup-115-'));
  const archive = path.join(dir, 'siyuan-workspace-20261222-120001.tar.gz');
  const payload = Buffer.alloc(2560, 0x61);
  try {
    await fs.writeFile(archive, payload);
    const storage = mockStorage('/115/Siyuan-Backups', 'siyuan');
    await archiveBackup(archive, { storage, profile: 'siyuan', chunkBytes: 1024 });
    const receipt = JSON.parse(await fs.readFile(archive + '.115.json', 'utf8'));
    assert.equal(receipt.profile, 'siyuan');
    assert.equal(receipt.state, 'verified');
    assert.equal(receipt.objectPath, '/115/Siyuan-Backups/siyuan-workspace-20261222-120001/backup.tar.gz.enc');
    assert.ok(receipt.parts.length > 1);
    assert.ok(receipt.parts.every(part => part.verified));
    assert.ok((await fs.readFile(archive)).equals(payload));
    assert.equal((await fs.readFile(path.join(dir, '.encryption-key'))).length, 32);
    const encryptedFile = path.join(dir, 'backup.enc');
    await fs.writeFile(encryptedFile, Buffer.concat(receipt.parts.map(part => storage.objects.get(part.objectPath))));
    const decrypted = path.join(dir, 'decrypted.tar.gz');
    await decryptBackup(encryptedFile, decrypted, await fs.readFile(path.join(dir, '.encryption-key')));
    assert.ok((await fs.readFile(decrypted)).equals(payload));
    assert.throws(() => validateBackupPath('siyuan', '/115/Siyuan-Backups', '/115/Navigation-Backups/navigation-20261222-120001/backup.tar.gz.enc'), /Invalid/);
    assert.throws(() => validateBackupPath('siyuan', '/115/Siyuan-Backups', '/115/Siyuan-Backups/other/file.enc'), /Invalid/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('Navigation profile preserves local archive removal by default', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nav-backup-115-'));
  const archive = path.join(dir, 'navigation-20261222-041703.tar.gz');
  try {
    await fs.writeFile(archive, Buffer.alloc(2048, 0x62));
    const storage = mockStorage('/115/Navigation-Backups', 'navigation');
    await archiveBackup(archive, { storage, profile: 'navigation', chunkBytes: 1024 });
    const receipt = JSON.parse(await fs.readFile(archive + '.115.json', 'utf8'));
    assert.equal(receipt.profile, 'navigation');
    assert.equal(receipt.state, 'verified');
    assert.equal(receipt.objectPath, '/115/Navigation-Backups/navigation-20261222-041703/backup.tar.gz.enc');
    await assert.rejects(fs.stat(archive), /ENOENT/);
    assert.throws(() => validateBackupPath('navigation', '/115/Navigation-Backups', '/115/Siyuan-Backups/siyuan-workspace-20261222-120001/backup.tar.gz.enc'), /Invalid/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('Archive names and profiles are strictly validated', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bad-backup-115-'));
  try {
    const archive = path.join(dir, 'unexpected.tar.gz');
    await fs.writeFile(archive, Buffer.from('x'));
    await assert.rejects(archiveBackup(archive, { storage: mockStorage('/115/Siyuan-Backups', 'siyuan'), profile: 'siyuan' }), /Invalid backup archive name/);
    await assert.rejects(archiveBackup(archive, { storage: mockStorage('/115/Siyuan-Backups', 'siyuan'), profile: 'unknown' }), /Unknown backup profile/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
