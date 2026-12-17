import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeWatcherConfig, maskWatcherForClient, watchersForOwner, mergeOwnedWatchers } from './watchers.js';

test('legacy watcher saves preserve centralized Slack choice', function() {
    var previous = {
        id: 'w1', label: '账号', apiKey: 'secret',
        notify: { desktop: true, slack: { enabled: true }, qq: { enabled: true, targets: [] } }
    };
    var updated = mergeWatcherConfig({ id: 'w1', notify: { qq: { enabled: false } } }, previous);
    assert.equal(updated.notify.slack.enabled, true);
    assert.equal(updated.notify.qq.enabled, false);
    assert.equal(maskWatcherForClient(updated).notify.slack.enabled, true);
});

test('ownerId survives merge and mask, and is never taken from the incoming payload', () => {
  const merged = mergeWatcherConfig({ id: 'w1', label: 'mine', apiKey: 'k', ownerId: 'forged' }, {}, 'fallback', 'usr_admin');
  assert.equal(merged.ownerId, 'usr_admin');
  const masked = maskWatcherForClient(merged);
  assert.equal(masked.ownerId, 'usr_admin');
  const preserved = mergeWatcherConfig({ id: 'w1', label: 'renamed' }, merged, 'fallback', '');
  assert.equal(preserved.ownerId, 'usr_admin');
});

test('watchersForOwner and mergeOwnedWatchers isolate per owner', () => {
  const watchers = [
    { id: 'a', ownerId: 'u1', apiKey: 'k1' },
    { id: 'b', ownerId: 'u2', apiKey: 'k2' },
    { id: 'legacy', apiKey: 'kl' }
  ];
  assert.deepEqual(watchersForOwner(watchers, 'u1').map(w => w.id), ['a']);
  assert.equal(watchersForOwner(watchers, '').length, 3);
  const merged = mergeOwnedWatchers(watchers, [{ id: 'a2', ownerId: 'u1', apiKey: 'k3' }], 'u1');
  assert.deepEqual(merged.map(w => w.id), ['b', 'legacy', 'a2']);
  assert.equal(merged.find(w => w.id === 'b').apiKey, 'k2');
});
