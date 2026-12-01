import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { knowledgeDocumentDirectoryMode, publishKnowledgeSource } from './knowledge-http.js';

test('publishes private originals with a read ACL mask only when storage sharing is configured', {
  skip: process.platform === 'win32'
}, async () => {
  const setting = 'NAVIGATION_KNOWLEDGE_STORAGE_SHARED_FILES';
  const previous = process.env[setting];
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'knowledge-file-modes-'));
  const temporary = path.join(directory, 'temporary');
  const source = path.join(directory, 'source');
  try {
    for (const enabled of [false, true]) {
      process.env[setting] = enabled ? '1' : '0';
      assert.equal(knowledgeDocumentDirectoryMode(), enabled ? 0o770 : 0o700);
      await fs.writeFile(temporary, 'video', { flag: 'wx', mode: 0o600 });
      await publishKnowledgeSource(temporary, source);
      assert.equal((await fs.stat(source)).mode & 0o777, enabled ? 0o640 : 0o600);
      assert.equal(await fs.readFile(source, 'utf8'), 'video');
      await assert.rejects(fs.stat(temporary), { code: 'ENOENT' });
    }
  } finally {
    if (previous === undefined) delete process.env[setting];
    else process.env[setting] = previous;
    await fs.rm(directory, { recursive: true, force: true });
  }
});
