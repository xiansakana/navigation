import assert from 'node:assert/strict';
import { mkdtemp, readFile, readlink, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { runProcess } from '../portal/src/knowledge-model.js';
import { runKnowledgeMedia } from '../portal/src/knowledge-media-process.js';

const stage = await mkdtemp('/opt/navigation-runtime/knowledge-media.');
const file = name => path.join(stage, name);
const timeout = 20000;
try {
  assert.equal(process.env.NAVIGATION_KNOWLEDGE_MEDIA_SANDBOX, '1');
  const video = file('video.mp4');
  const audio = file('audio.m4a');
  const merged = file('merged.mp4');
  const frame = file('frame.jpg');
  await runProcess('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=size=64x64:rate=10',
    '-t', '1', '-c:v', 'libx264', '-threads', '1', video], { timeout });
  await runProcess('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-t', '1', '-c:a', 'aac', audio], { timeout });
  await runKnowledgeMedia('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-i', video,
    '-protocol_whitelist', 'file,pipe', '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy',
    '-movflags', '+faststart', merged], { inputs: [video, audio], output: merged, timeout });
  const raw = await runKnowledgeMedia('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'stream=codec_type',
    '-of', 'json', merged], { inputs: [merged], timeout });
  assert.deepEqual(JSON.parse(raw).streams.map(stream => stream.codec_type), ['video', 'audio']);
  const duration = await runKnowledgeMedia('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov',
    '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', merged], { inputs: [merged], timeout });
  assert.ok(Math.abs(Number(duration) - 1) < 0.1);
  await runKnowledgeMedia('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file',
    '-ss', '0.3', '-f', 'mov', '-i', merged, '-map', '0:V:0', '-frames:v', '1', '-vf', "scale='min(1280,iw)':-2",
    '-q:v', '4', frame], { inputs: [merged], output: frame, timeout });
  assert.deepEqual((await readFile(frame)).subarray(0, 3), Buffer.from([255, 216, 255]));
  for (const namespace of ['net', 'user']) {
    const child = await runKnowledgeMedia('readlink', ['/proc/self/ns/' + namespace], { inputs: [], timeout });
    assert.notEqual(child.trim(), await readlink('/proc/self/ns/' + namespace));
  }
  const status = await runKnowledgeMedia('cat', ['/proc/self/status'], { inputs: [], timeout });
  assert.match(status, /^CapEff:\s+0+$/m);
  assert.match(status, /^NoNewPrivs:\s+1$/m);
  await runKnowledgeMedia('test', ['!', '-e', '/opt/navigation/portal/config.json'], { inputs: [], timeout });
  console.log('Knowledge sandbox passed DASH merge, probe, frame capture and namespace checks.');
} finally {
  for (const name of ['video.mp4', 'audio.m4a', 'merged.mp4', 'frame.jpg']) await rm(file(name), { force: true });
  await rmdir(stage);
}
