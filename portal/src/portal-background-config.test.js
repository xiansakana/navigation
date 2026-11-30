import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectPortalBackgroundConfig } from './portal-background-config.js';

test('Portal background receives authorization metadata and only the active storage profile', () => {
  const config = { auth: { guestUsername: 'guest', sessionSecret: 'private' },
    runtime: { externalWorkers: true, tornWorkerSigningKey: 'private' },
    services: [{ id: 'blog', title: 'Blog', type: 'module', path: '/blog/', internalUrl: 'private', credentials: 'private' }] };
  const active = { bucketName: 'media', endpoint: 'https://s3.example.test', region: 'test',
    urlPrefix: 'https://media.example.test', pathStyleAccess: false, accessKeyID: 'fixture', secretAccessKey: 'fixture' };
  const piclist = { picBed: { current: 'active', active: { ...active, extraSecret: 'private' }, retired: { secretAccessKey: 'private' } },
    uploader: { archivedCredential: 'private' } };
  assert.deepEqual(projectPortalBackgroundConfig(config, piclist), {
    portal: { auth: { guestUsername: 'guest' }, runtime: { externalWorkers: true }, services: [{ id: 'blog',
      title: 'Blog', description: undefined, icon: undefined, hidden: undefined, type: 'module', path: '/blog/' }] },
    piclist: { picBed: { current: 'active', active } }
  });
  assert.throws(() => projectPortalBackgroundConfig(config, { picBed: { current: 'missing' } }), /incomplete/);
});
