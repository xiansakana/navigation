import assert from 'node:assert/strict';
import test from 'node:test';
import { knowledgeMediaInvocation } from './knowledge-media-process.js';

test('knowledge media children receive only the requested file mounts and a clean environment', () => {
  const input = '/srv/knowledge/private/video.mp4';
  const output = '/srv/knowledge/private/frame.jpg';
  const launch = knowledgeMediaInvocation('ffmpeg', ['-i', input, output], [input], output);
  assert.equal(launch.binary, '/usr/bin/bwrap');
  assert.deepEqual(Object.keys(launch.env), ['PATH']);
  assert.ok(launch.args.includes('--unshare-all'));
  assert.ok(launch.args.includes('--unshare-user'));
  assert.deepEqual(launch.args.slice(launch.args.indexOf(input) - 1, launch.args.indexOf(output) + 2),
    ['--ro-bind', input, '/work/input-0', '--bind', output, '/work/output.jpg']);
  assert.deepEqual(launch.args.slice(-8),
    ['--', '/usr/bin/setpriv', '--no-new-privs', '--', 'ffmpeg', '-i', '/work/input-0', '/work/output.jpg']);
  assert.ok(!launch.args.includes('/srv/knowledge/private'));
});
