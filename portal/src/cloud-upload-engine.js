import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { CHUNK_BYTES, normalizeTargets, sanitizeCloudName, sanitizeUploadError } from './cloud-upload-store.js';

const HEAD_BYTES = 128 * 1024;
const BLOCK_BYTES = 4 * 1024 * 1024;

function hashInto(state, chunk) {
  state.sha1.update(chunk);
  if (state.head < HEAD_BYTES) {
    const take = chunk.subarray(0, Math.min(chunk.length, HEAD_BYTES - state.head));
    state.head128.update(take);
    state.head += take.length;
  }
  let offset = 0;
  while (offset < chunk.length) {
    const take = Math.min(BLOCK_BYTES - state.blockBytes, chunk.length - offset);
    state.block.update(chunk.subarray(offset, offset + take));
    state.blockBytes += take; offset += take;
    if (state.blockBytes === BLOCK_BYTES) {
      state.blocks.push(state.block.digest('hex'));
      state.block = crypto.createHash('md5'); state.blockBytes = 0;
    }
  }
  state.bytes += chunk.length;
}

function digest(state) {
  if (state.blockBytes || !state.blocks.length) state.blocks.push(state.block.digest('hex'));
  return { sha1: state.sha1.digest('hex'), sha1128k: state.head128.digest('hex'),
    blockMd5s: state.blockMd5s || state.blocks, bytes: state.bytes };
}

function newState() {
  const state = { sha1: crypto.createHash('sha1'), head128: crypto.createHash('sha1'), head: 0,
    block: crypto.createHash('md5'), blockBytes: 0, blocks: [], bytes: 0 };
  Object.defineProperty(state, 'blockMd5s', { enumerable: true, get() { return this.blocks; } });
  return state;
}

export async function hashUploadFile(file) {
  const state = newState();
  for await (const chunk of fs.createReadStream(file)) hashInto(state, chunk);
  return digest(state);
}

/**
 * Joins received parts in order, hashing in the same pass so an upload never needs
 * a second full read of a multi-gigabyte file. Part files stay on disk until the
 * assembled source is complete.
 */
export async function assembleParts(directory, count, bytes) {
  const partFiles = [];
  for (let index = 1; index <= count; index++) {
    const file = path.join(directory, 'part-' + index);
    const stat = await fsp.stat(file).catch(() => null);
    if (!stat) throw new Error('第 ' + index + ' 个分片尚未上传');
    partFiles.push({ file, size: stat.size });
  }
  const total = partFiles.reduce((sum, item) => sum + item.size, 0);
  if (total !== bytes) throw new Error('分片总大小与文件大小不符，请重新上传');
  const state = newState();
  const target = path.join(directory, 'source');
  const temporary = target + '.tmp';
  const output = fs.createWriteStream(temporary, { mode: 0o600 });
  let streamError = null;
  output.on('error', error => { streamError = error; });
  try {
    for (const item of partFiles) {
      for await (const chunk of fs.createReadStream(item.file)) {
        hashInto(state, chunk);
        if (streamError) throw streamError;
        if (!output.write(chunk)) await once(output, 'drain');
      }
    }
    await new Promise((resolve, reject) => output.end(error => error ? reject(error) : resolve()));
    if (streamError) throw streamError;
    await fsp.rename(temporary, target);
  } catch (error) {
    output.destroy();
    await fsp.rm(temporary, { force: true });
    throw error;
  }
  const result = digest(state);
  if (result.bytes !== bytes) { await fsp.rm(target, { force: true }); throw new Error('分片总大小与文件大小不符，请重新上传'); }
  return result;
}

export function partCount(bytes) {
  return Math.ceil(bytes / CHUNK_BYTES);
}

export function remoteFilePath(targetPath, name) {
  return targetPath === '/' ? '/' + name : targetPath + '/' + name;
}

export function uploadTitle(value) {
  const text = String(value || '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-').trim().slice(0, 160);
  return text || 'B站视频';
}

// Jobs persisted before the reserved-character normalization can still hold a
// name or target path that Baidu rejects with errno -7. Clean them before upload
// so retrying an existing failed task succeeds without manual renaming.
function cleanStoredName(value) {
  const text = sanitizeCloudName(String(value || '')).replace(/[\\/\u0000-\u001f\u007f]/g, '-').trim().slice(0, 180);
  return text || 'B站视频.mp4';
}

function averageProgress(job) {
  if (!job.targets?.length) return 0;
  return Math.round(job.targets.reduce((sum, target) => sum + (Number(target.progress) || 0), 0) / job.targets.length);
}

function reporter(store, job, target) {
  let last = 0;
  const label = target.provider === '115' ? '115 网盘' : '百度网盘';
  return (fraction, sent) => {
    const progress = Math.max(0, Math.min(99, Math.round((fraction || 0) * 1000) / 10));
    const time = Date.now();
    if (progress < 99 && time - last < 2000) return;
    last = time;
    target.progress = progress;
    target.bytesSent = Math.max(Number(target.bytesSent) || 0, Number(sent) || 0);
    job.progress = averageProgress(job);
    job.stage = target.bytesSent >= job.bytes ? '已传输到网关，等待写入' + label : '正在上传到' + label;
    store.save(job).catch(() => {});
  };
}

async function bilibiliSource(job, directory, { cookie = '', signal } = {}) {
  const { inspectBilibili, downloadBilibili } = await import('./knowledge-bilibili.js');
  job.stage = '正在读取B站视频信息';
  const info = await inspectBilibili(job.sourceUrl, { cookie });
  const downloaded = await downloadBilibili(info.sourceUrl, directory, { cookie, quality: 80, strict: false, signal });
  try {
    const destination = path.join(directory, 'source');
    await fsp.rm(destination, { force: true });
    await fsp.rename(downloaded.file, destination);
    return { file: destination, bytes: downloaded.bytes, title: info.title };
  } finally { await downloaded.cleanup().catch(() => {}); }
}

/**
 * Runs one queued job: download B站 media once, then upload it to every target
 * provider. A failure in one target keeps the others going and only that target
 * is retried later. The local source is deleted only after all targets succeed.
 */
export async function runCloudUploadJob({ store, accounts, job, authorize, signal, cookieFor, now = Date.now }) {
  if (!await authorize(job.userId)) throw new Error('账号或云盘上传权限已撤销');
  normalizeTargets(job);
  const cleanName = cleanStoredName(job.name);
  if (cleanName !== job.name) {
    job.name = cleanName;
    if (job.source === 'bilibili') job.customName = cleanName;
    await store.save(job);
  }
  const directory = path.join(store.root, job.id);
  const sourceFile = path.join(directory, 'source');
  try {
    if (job.source === 'bilibili' && !job.downloaded) {
      const cookie = cookieFor ? await cookieFor(job.userId).catch(() => '') : '';
      Object.assign(job, { state: 'uploading', stage: '正在下载B站视频', progress: 0 });
      await store.save(job);
      const media = await bilibiliSource(job, directory, { cookie, signal });
      const name = job.customName || uploadTitle(media.title) + '.mp4';
      Object.assign(job, { name, bytes: media.bytes, downloaded: true, hashes: undefined });
      await store.save(job);
    }
    const stat = await fsp.stat(sourceFile);
    if (Number(job.bytes) !== stat.size) throw new Error('本地文件大小与任务记录不符，请重新上传');
    Object.assign(job, { state: 'uploading', stage: '正在上传到网盘' });
    await store.save(job);
    const hashes = job.hashes || await hashUploadFile(sourceFile);
    if (!job.hashes) { job.hashes = hashes; await store.save(job); }

    const failures = [];
    for (const target of job.targets) {
      if (target.state === 'done') continue;
      Object.assign(target, { state: 'uploading', progress: 0, error: '' });
      await store.save(job);
      try {
        const client = await accounts.client(job.userId, target.provider);
        client.checkTarget?.(target.targetPath);
        await client.mkdir(target.targetPath);
        const remote = remoteFilePath(target.targetPath, job.name);
        await client.upload(sourceFile, remote, {
          bytes: stat.size, sha1: hashes.sha1, sha1128k: hashes.sha1128k, blockMd5s: hashes.blockMd5s,
          signal, onProgress: reporter(store, job, target)
        });
        Object.assign(target, { state: 'done', progress: 100, bytesSent: stat.size, remotePath: remote, error: '' });
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        Object.assign(target, { state: 'failed', progress: Math.min(99, Number(target.progress) || 0),
          error: sanitizeUploadError(error.message || '上传失败') });
        failures.push(target.provider);
      }
      job.progress = averageProgress(job);
      await store.save(job);
    }

    const allDone = job.targets.every(target => target.state === 'done');
    Object.assign(job, {
      state: allDone ? 'done' : 'failed',
      stage: allDone ? '已上传' : '部分网盘上传失败',
      progress: allDone ? 100 : averageProgress(job),
      error: allDone ? '' : failures.map(provider => (provider === '115' ? '115 网盘' : '百度网盘')).join('、') + '上传失败',
      finishedAt: allDone ? now() : 0,
      hashes: allDone ? undefined : job.hashes,
      downloaded: allDone ? false : job.downloaded
    });
    await store.save(job);
    if (allDone) await fsp.rm(sourceFile, { force: true });
    return job;
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    for (const target of job.targets) {
      if (target.state === 'uploading') Object.assign(target, { state: 'failed',
        error: sanitizeUploadError(error.message || '上传失败') });
    }
    Object.assign(job, { state: 'failed', stage: '上传失败', error: sanitizeUploadError(error.message || '上传失败') });
    await store.save(job).catch(() => {});
    throw error;
  }
}
