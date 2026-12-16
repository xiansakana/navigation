import { knowledgeProviderCredentials } from './knowledge-provider-credentials.js';
import crypto from 'node:crypto';
import {createKnowledgeCodexCalls} from './knowledge-codex-calls.js';
import { createSourceStore } from './knowledge-source-store.js';
import { createKnowledgeCaseStore } from './mingli-knowledge-store.js';
import { createKnowledgeDeviceStore } from './knowledge-devices.js';
import { createLocalInputStore } from './knowledge-local-store.js';
import { createImportStore } from './knowledge-import-store.js';
import { pipelineSettings } from './knowledge-pipeline.js';
import { sourcePath, storageConfig } from './knowledge-storage.js';
import { sourceKey, findSourceDuplicate, duplicateSourceError } from './knowledge-source-dedupe.js';
import { createReanalysisStore } from './knowledge-reanalysis-store.js';
import { asrSettings, readableTranscript } from './knowledge-asr.js';
import { connectionStore } from './connection-store.js';

export const CHUNK_BYTES = 4 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
export const KNOWLEDGE_MIN_FREE_SPACE = 2 * 1024 ** 3;
export const ACTIVE_STATES = ['processing'];
export const MODEL_FIELDS = ['codexModel', 'codexEffort', 'apiModel', 'apiEffort', 'geminiModel', 'geminiTranscript'];
const efforts = ['', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export function modelSettings(raw, previous = {}) {
  const result = {};
  for (const key of MODEL_FIELDS) {
    if (key === 'geminiTranscript') {
      if (raw[key] !== undefined && typeof raw[key] !== 'boolean') throw new Error('Gemini 转写设置无效');
      result[key] = raw[key] ?? (previous[key] === true);
      continue;
    }
    const value = raw[key] === undefined ? previous[key] || '' : String(raw[key]).trim();
    if (key.endsWith('Model') ? value && !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(value) : !efforts.includes(value)) throw new Error('模型名称或推理强度无效');
    if (key === 'geminiModel' && value && !/^gemini-[a-z0-9][a-z0-9.-]{0,110}$/.test(value)) throw new Error('Gemini 模型名称无效');
    result[key] = value;
  }
  for (const prefix of ['codex', 'api']) if (/^gpt-(6|5\.6)-luna$/.test(result[prefix + 'Model']) && result[prefix + 'Effort'] === 'ultra') throw new Error('Luna最高支持max，请降低推理强度');
  return { ...result, ...asrSettings(raw, previous) };
}
export const backendName = value => {
  if (!['codex', 'openai', 'gemini'].includes(value)) throw new Error('请选择 Codex CLI、兼容 API 或 Gemini');
  return value;
};
const id = () => crypto.randomBytes(16).toString('hex');
const now = () => new Date().toISOString();
export const hashToken = token => crypto.createHash('sha256').update(token).digest('hex');
export function knowledgeWorkerHeartbeat(raw, time = new Date().toISOString()) {
  const capabilities = {};
  for (const key of ['codex', 'openai', 'media']) {
    const value = raw.capabilities?.[key] || {};
    capabilities[key] = { ready: value.ready === true, model: String(value.model || '').slice(0, 120), detail: String(value.detail || '').slice(0, 160) };
  }
  for (const key of ['codex', 'openai']) {
    const models = raw.capabilities?.[key]?.models;
    if (Array.isArray(models)) capabilities[key].models = [...new Set(models.slice(0, 25)
      .filter(id => typeof id === 'string' && /^[a-zA-Z0-9][\w./:-]{0,119}$/.test(id)))];
  }
  for (const feature of ['pipeline', 'reanalysis']) {
    if (raw.capabilities?.[feature]?.version === 1) capabilities[feature] = { version: 1 };
  }
  const label = String(raw.label || '').slice(0, 80);
  const workerId = /^[\w-]{1,80}$/.test(raw.workerId || '') ? raw.workerId : 'legacy-' + hashToken(String(raw.label || '')).slice(0, 24);
  return { capabilities: JSON.stringify(capabilities), workerId, label, time };
}
export function metadata(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('笔记格式无效');
  const title = String(raw.title || '').trim(), topic = String(raw.topic || '').trim();
  if (!title || title.length > 160 || topic.length > 60) throw new Error('标题需为1—160字，分类不超过60字');
  const tags = raw.tags || [];
  if (!Array.isArray(tags) || tags.length > 20 || tags.some(t => typeof t !== 'string' || t.length > 30)) throw new Error('最多20个标签，每个不超过30字');
  const sourceUrl = String(raw.sourceUrl || '').trim();
  if (sourceUrl && (sourceUrl.length > 1000 || !/^https?:\/\//i.test(sourceUrl))) throw new Error('来源链接需为 HTTP(S) 地址');
  return { title, topic, tags: [...new Set(tags.map(t => t.trim()).filter(Boolean))], sourceUrl };
}

export function uploadInput(raw, defaults) {
  const document = metadata(raw), bytes = raw.bytes, mimeType = raw.mimeType;
  if (!Number.isSafeInteger(bytes) || bytes < 12 || bytes > MAX_VIDEO_BYTES) throw new Error('视频需在1GB以内');
  if (!['video/mp4', 'video/webm', 'video/quicktime'].includes(mimeType)) throw new Error('支持 MP4、WebM、MOV 视频');
  const originalName = String(raw.originalName || '').slice(0, 240);
  if (!originalName) throw new Error('缺少文件名');
  const backend = backendName(raw.backend || defaults.backend);
  const fingerprint = String(raw.fingerprint || '');
  if (fingerprint && !/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('文件指纹无效');
  return { ...document, bytes, mimeType, originalName, fingerprint, backend,
    modelSettings: modelSettings({}, defaults) };
}

export function knowledgeDiskRequired(bytes, reserved = 0) {
  return Math.max(KNOWLEDGE_MIN_FREE_SPACE, Number(bytes) + Number(reserved) * 2);
}
export function assertUploadDiskSpace(bytes, reserved, availableBytes) {
  if (knowledgeDiskRequired(bytes, reserved) > availableBytes) throw new Error('服务器可用空间不足');
}

export function projectKnowledgeDocument(row, { reanalysis, storage, sourceImport }) {
  return { id: row.id, title: row.title, topic: row.topic, tags: JSON.parse(row.tags_json), sourceUrl: row.source_url,
    visibility: row.visibility || 'private', originalName: row.original_name, bytes: Number(row.byte_size), mimeType: row.mime_type, fingerprint: row.fingerprint, backend: row.backend, modelSettings: JSON.parse(row.model_settings_json || '{}'), status: row.status,
    stage: row.stage, reanalysis, processingPhase: row.processing_phase || '', progress: Number(row.progress), error: row.error, duration: row.duration, language: row.language, notes: row.notes,
    transcript: readableTranscript(JSON.parse(row.transcript_json)), frames: JSON.parse(row.frames_json), provenance: JSON.parse(row.provenance_json),
    storage, importState: sourceImport?.state || '', sourceMedia: JSON.parse(sourceImport?.media_json || '{}'), revision: Number(row.revision),
    attempt: Number(row.attempt), createdAt: row.created_at, updatedAt: row.updated_at };
}

export const createKnowledgeStore = connectionStore(initializeKnowledgeStore);

function initializeKnowledgeStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_documents (
    id TEXT PRIMARY KEY,user_id TEXT NOT NULL,title TEXT NOT NULL,topic TEXT NOT NULL DEFAULT '',tags_json TEXT NOT NULL DEFAULT '[]',
    source_url TEXT NOT NULL DEFAULT '',original_name TEXT NOT NULL,byte_size INTEGER NOT NULL,mime_type TEXT NOT NULL,fingerprint TEXT NOT NULL DEFAULT '',
    backend TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'uploading',stage TEXT NOT NULL DEFAULT '等待上传',progress INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',duration REAL NOT NULL DEFAULT 0,language TEXT NOT NULL DEFAULT '',notes TEXT NOT NULL DEFAULT '',
    transcript_json TEXT NOT NULL DEFAULT '[]',frames_json TEXT NOT NULL DEFAULT '[]',provenance_json TEXT NOT NULL DEFAULT '{}',
    revision INTEGER NOT NULL DEFAULT 0,attempt INTEGER NOT NULL DEFAULT 0,lease TEXT,heartbeat TEXT,
    created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS knowledge_owner ON knowledge_documents(user_id,updated_at DESC);
    CREATE INDEX IF NOT EXISTS knowledge_queue ON knowledge_documents(user_id,status,created_at);
    CREATE TABLE IF NOT EXISTS knowledge_parts(document_id TEXT NOT NULL,part INTEGER NOT NULL,bytes INTEGER NOT NULL,
      PRIMARY KEY(document_id,part));
    CREATE TABLE IF NOT EXISTS knowledge_settings(user_id TEXT PRIMARY KEY,backend TEXT NOT NULL DEFAULT 'codex');
    CREATE TABLE IF NOT EXISTS knowledge_workers(user_id TEXT PRIMARY KEY,token_hash TEXT NOT NULL,last_seen TEXT,
      label TEXT NOT NULL DEFAULT '',capabilities_json TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE IF NOT EXISTS knowledge_worker_instances(user_id TEXT NOT NULL,worker_id TEXT NOT NULL,
      last_seen TEXT NOT NULL,label TEXT NOT NULL,capabilities_json TEXT NOT NULL,PRIMARY KEY(user_id,worker_id));`);
  if (!db.prepare('PRAGMA table_info(knowledge_documents)').all().some(c => c.name === 'fingerprint')) db.exec("ALTER TABLE knowledge_documents ADD COLUMN fingerprint TEXT NOT NULL DEFAULT ''");
  if (!db.prepare('PRAGMA table_info(knowledge_documents)').all().some(c => c.name === 'worker_id')) db.exec("ALTER TABLE knowledge_documents ADD COLUMN worker_id TEXT NOT NULL DEFAULT ''");
  if (!db.prepare('PRAGMA table_info(knowledge_documents)').all().some(c => c.name === 'source_sha256')) db.exec("ALTER TABLE knowledge_documents ADD COLUMN source_sha256 TEXT NOT NULL DEFAULT ''");
  if (!db.prepare('PRAGMA table_info(knowledge_documents)').all().some(c => c.name === 'visibility')) db.exec("ALTER TABLE knowledge_documents ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','public'))");
  db.exec('CREATE INDEX IF NOT EXISTS knowledge_public ON knowledge_documents(visibility,status,updated_at DESC)');
  if (!db.prepare('PRAGMA table_info(knowledge_documents)').all().some(c => c.name === 'processing_phase')) db.exec("ALTER TABLE knowledge_documents ADD COLUMN processing_phase TEXT NOT NULL DEFAULT ''");
  if (!db.prepare('PRAGMA table_info(knowledge_settings)').all().some(c => c.name === 'pipeline_json')) db.exec("ALTER TABLE knowledge_settings ADD COLUMN pipeline_json TEXT NOT NULL DEFAULT '{}'");
  const localInputs = createLocalInputStore(db);
  const imports = createImportStore(db);
  for (const table of ['knowledge_settings', 'knowledge_documents']) {
    if (!db.prepare('PRAGMA table_info(' + table + ')').all().some(c => c.name === 'model_settings_json')) db.exec('ALTER TABLE ' + table + " ADD COLUMN model_settings_json TEXT NOT NULL DEFAULT '{}'");
  }
  const devices = createKnowledgeDeviceStore(db);
  const sources = createSourceStore(db);
  const reanalysis = createReanalysisStore(db);
  const selectDocument = db.prepare('SELECT * FROM knowledge_documents WHERE user_id=? AND id=?');
  const selectFailed = db.prepare("SELECT id FROM knowledge_documents WHERE user_id=? AND status='failed' ORDER BY created_at,id");
  const selectReserved = db.prepare("SELECT coalesce(sum(byte_size),0) AS bytes FROM knowledge_documents WHERE status IN ('uploading','importing')");
  const getRow = (uid, key) => selectDocument.get(uid, key);
  const read = row => {
    if (!row) return row;
    return projectKnowledgeDocument(row, {
      sourceImport: imports.get(row.user_id, row.id),
      reanalysis: reanalysis.get(row.user_id, row.id),
      storage: sources.public(row.user_id, row.id),
    });
  };
  const get = (uid, key) => { const row = getRow(uid, key); return row && row.status !== 'deleting' ? read(row) : null; };
  const expire = uid => db.prepare("UPDATE knowledge_documents SET status='queued',stage=CASE WHEN backend='gemini' THEN '等待 Gemini 恢复' ELSE '等待GPU工作器恢复' END,error='',lease=NULL,worker_id='',processing_phase='',progress=0,updated_at=? WHERE user_id=? AND status='processing' AND heartbeat<?")
    .run(now(), uid, new Date(Date.now() - 15 * 60000).toISOString());
  const onlineWorkers = uid => db.prepare('SELECT worker_id,label,last_seen,capabilities_json FROM knowledge_worker_instances WHERE user_id=? AND last_seen>?')
    .all(uid, new Date(Date.now() - 90000).toISOString())
    .map(r => ({ id: r.worker_id, label: r.label, lastSeen: r.last_seen, capabilities: JSON.parse(r.capabilities_json) }));
  const checkDiskSpace = (bytes, availableBytes) => {
    assertUploadDiskSpace(bytes, selectReserved.get().bytes, availableBytes);
  };
  return {
    failedDocuments(uid) {
      return selectFailed.all(uid);
    },
    createUpload(uid, input, config, availableBytes) {
      return db.transaction(() => {
        checkDiskSpace(input.bytes, availableBytes);
        const created = this.create(uid, input);
        if (config) {
          sources.add(uid, created.id, sourcePath(config, uid, created));
          created.storage = sources.public(uid, created.id);
        }
        return created;
      }).immediate();
    },
    createLinkImport(uid, input, url, selection, config, availableBytes) {
      return db.transaction(() => {
        checkDiskSpace(input.bytes, availableBytes);
        const duplicate = this.duplicateSource(uid, url);
        if (duplicate) throw duplicateSourceError(duplicate);
        const created = this.create(uid, input);
        imports.add(uid, created.id, url, selection);
        if (config) sources.add(uid, created.id, sourcePath(config, uid, created));
        db.prepare("UPDATE knowledge_documents SET status='importing',stage='等待下载B站视频' WHERE user_id=? AND id=?").run(uid, created.id);
        return get(uid, created.id);
      }).immediate();
    },
    providerCredentials: knowledgeProviderCredentials(db),
    get, getRow, expire, sources, devices, localInputs, imports, reanalysis, codexCalls:createKnowledgeCodexCalls(db),
    settings(uid) { const row = db.prepare('SELECT * FROM knowledge_settings WHERE user_id=?').get(uid); return { backend: row?.backend || 'codex', ...modelSettings({}, JSON.parse(row?.model_settings_json || '{}')), ...pipelineSettings({}, JSON.parse(row?.pipeline_json || '{}')) }; },
    saveSettings(uid, raw) {
      if (typeof raw === 'string') raw = { backend: raw };
      return db.transaction(() => {
        const saved = JSON.parse(db.prepare('SELECT model_settings_json FROM knowledge_settings WHERE user_id=?').get(uid)?.model_settings_json || '{}');
        const previous = this.settings(uid), backend = backendName(raw.backend || previous.backend), selection = modelSettings(raw, previous), pipeline = pipelineSettings(raw, previous);
        db.prepare('INSERT INTO knowledge_settings(user_id,backend,model_settings_json,pipeline_json) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET backend=excluded.backend,model_settings_json=excluded.model_settings_json,pipeline_json=excluded.pipeline_json').run(uid, backend, JSON.stringify({ ...saved, ...selection }), JSON.stringify(pipeline));
        return { backend, ...selection, ...pipeline };
      }).immediate();
    },
    worker(uid) {
      const row = db.prepare('SELECT last_seen,label,capabilities_json FROM knowledge_workers WHERE user_id=?').get(uid);
      const workers = onlineWorkers(uid);
      const preferred = workers.find(w => w.capabilities.media?.ready && w.capabilities.media.detail === 'cuda' && w.capabilities[this.settings(uid).backend]?.ready);
      return row ? { configured: true, online: !!preferred,
        lastSeen: preferred?.lastSeen || row.last_seen, label: preferred?.label || row.label,
        capabilities: preferred?.capabilities || JSON.parse(row.capabilities_json), workers, scheduling: 'gpu-only' } : { configured: false, online: false, capabilities: {}, scheduling: 'gpu-only' };
    },
    rotateToken(uid) {
      const token = 'nkw_' + crypto.randomBytes(32).toString('hex');
      db.prepare("INSERT INTO knowledge_workers(user_id,token_hash) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash,last_seen=NULL,capabilities_json='{}'").run(uid, hashToken(token));
      db.prepare('DELETE FROM knowledge_worker_instances WHERE user_id=? AND worker_id NOT IN (SELECT id FROM knowledge_worker_devices WHERE user_id=?)').run(uid, uid);
      db.prepare("UPDATE knowledge_documents SET status='failed',stage='工作器凭据已更换',error='请使用新凭据连接工作器后重试',lease=NULL,updated_at=? WHERE user_id=? AND status='processing' AND worker_id NOT IN (SELECT id FROM knowledge_worker_devices WHERE user_id=?)").run(now(), uid, uid);
      return token;
    },
    workerUser(token) { return devices.authenticate(token)?.user_id || db.prepare('SELECT user_id FROM knowledge_workers WHERE token_hash=?').get(hashToken(token))?.user_id || null; },
    heartbeatWorker(uid, raw = {}) {
      const { capabilities, workerId, label, time } = knowledgeWorkerHeartbeat(raw);
      db.prepare('UPDATE knowledge_workers SET last_seen=?,label=?,capabilities_json=? WHERE user_id=?').run(time, label, capabilities, uid);
      db.prepare('INSERT INTO knowledge_worker_instances(user_id,worker_id,last_seen,label,capabilities_json) VALUES (?,?,?,?,?) ON CONFLICT(user_id,worker_id) DO UPDATE SET last_seen=excluded.last_seen,label=excluded.label,capabilities_json=excluded.capabilities_json')
        .run(uid, workerId, time, label, capabilities);
      db.prepare('DELETE FROM knowledge_worker_instances WHERE user_id=? AND last_seen<?').run(uid, new Date(Date.now() - 7 * 86400000).toISOString());
    },
    list(uid, { search = '', topic = '', status = '', backend = '', offset = 0, limit = 30, includeTranscript = true } = {}) {
      expire(uid);
      const pattern = '%' + String(search).slice(0, 120).replace(/[!%_]/g, '!$&') + '%';
      let where = "user_id=? AND status<>'deleting' AND (title LIKE ? ESCAPE '!' OR notes LIKE ? ESCAPE '!' OR tags_json LIKE ? ESCAPE '!'" + (includeTranscript ? " OR transcript_json LIKE ? ESCAPE '!'" : '') + ')';
      const args = [uid, pattern, pattern, pattern, ...(includeTranscript ? [pattern] : [])];
      if (topic) { where += ' AND topic=?'; args.push(String(topic).slice(0, 60)); }
      const backendCounts = Object.fromEntries(db.prepare('SELECT backend,count(*) AS count FROM knowledge_documents WHERE ' + where + ' GROUP BY backend').all(...args).map(row => [row.backend, row.count]));
      if (backend) { where += ' AND backend=?'; args.push(backendName(backend)); }
      const statusCounts = Object.fromEntries(db.prepare('SELECT status,count(*) AS count FROM knowledge_documents WHERE ' + where + ' GROUP BY status').all(...args).map(row => [row.status, row.count]));
      if (status) { where += ' AND status=?'; args.push(status); }
      const total = db.prepare('SELECT count(*) AS n FROM knowledge_documents WHERE ' + where).get(...args).n;
      const documents = db.prepare(`SELECT id,user_id,title,topic,tags_json,source_url,original_name,byte_size,mime_type,fingerprint,backend,model_settings_json,status,stage,progress,error,duration,language,
        substr(notes,1,240) AS notes,'[]' AS transcript_json,'[]' AS frames_json,provenance_json,visibility,processing_phase,revision,attempt,created_at,updated_at,
        json_array_length(frames_json) AS frame_count,json_array_length(transcript_json) AS segment_count
        FROM knowledge_documents WHERE ` + where + ' ORDER BY updated_at DESC,id LIMIT ? OFFSET ?').all(...args, limit, offset)
        .map(row => { const { notes, transcript, frames, ...d } = read(row); return { ...d, preview: notes.replace(/[#*`>]/g, '').slice(0, 180), frameCount: row.frame_count, segmentCount: row.segment_count }; });
      const topics = db.prepare("SELECT topic,count(*) AS count FROM knowledge_documents WHERE user_id=? AND topic<>'' GROUP BY topic ORDER BY topic").all(uid);
      return { documents, total, offset, limit, topics, statusCounts, backendCounts };
    },
    duplicateSource(uid, url, options) { return findSourceDuplicate(db, uid, url, options); },
    create(uid, raw, { queueId = '' } = {}) {
      return db.transaction(() => {
        const m = uploadInput(raw, this.settings(uid));
        const duplicate = findSourceDuplicate(db, uid, m.sourceUrl, { exceptQueue: queueId });
        if (duplicate) throw duplicateSourceError(duplicate);
        const quota = db.prepare("SELECT count(*) AS n,coalesce(sum(byte_size),0) AS bytes FROM knowledge_documents WHERE user_id=?").get(uid);
        const pending = db.prepare("SELECT count(*) AS n FROM knowledge_documents WHERE user_id=? AND status IN ('uploading','importing','queued','processing')").get(uid).n;
        if (pending >= 5) throw Object.assign(new Error('已有5个待处理任务，请等待空闲位置'), { code: 'KNOWLEDGE_CAPACITY', status: 409 });
        if (quota.n >= 2000) throw new Error('最多2000篇笔记，请先清理已有内容');
        // Cloud archives do not consume a lifetime ECS video quota. Upload routes
        // still check free disk space before accepting temporary video files.
        if (!storageConfig(uid) && quota.bytes + m.bytes > 20 * MAX_VIDEO_BYTES) throw new Error('服务器存储最多20GB视频，请先清理已有内容');
        const key = id(), time = now();
        db.prepare('INSERT INTO knowledge_documents(id,user_id,title,topic,tags_json,source_url,original_name,byte_size,mime_type,fingerprint,backend,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(key, uid, m.title, m.topic, JSON.stringify(m.tags), m.sourceUrl, m.originalName, m.bytes, m.mimeType, m.fingerprint, m.backend, time, time);
        db.prepare('UPDATE knowledge_documents SET model_settings_json=? WHERE id=?').run(JSON.stringify(m.modelSettings), key);
        return get(uid, key);
      }).immediate();
    },
    parts(uid, key) {
      if (!getRow(uid, key)) return null;
      return db.prepare('SELECT part,bytes FROM knowledge_parts WHERE document_id=? ORDER BY part').all(key);
    },
    part(uid, key, number, bytes) {
      if (getRow(uid, key)?.status !== 'uploading') throw new Error('上传任务已结束');
      db.prepare('INSERT INTO knowledge_parts(document_id,part,bytes) VALUES (?,?,?) ON CONFLICT(document_id,part) DO UPDATE SET bytes=excluded.bytes').run(key, number, bytes);
      const uploaded = db.prepare('SELECT sum(bytes) AS n FROM knowledge_parts WHERE document_id=?').get(key).n;
      db.prepare('UPDATE knowledge_documents SET progress=?,updated_at=? WHERE id=? AND user_id=?').run(Math.floor(uploaded / getRow(uid, key).byte_size * 100), now(), key, uid);
    },
    enqueue(uid, key, sha256 = '') {
      return db.transaction(() => {
        const changed = db.prepare("UPDATE knowledge_documents SET status='queued',stage=CASE WHEN backend='gemini' THEN '等待 Gemini' ELSE '等待GPU工作器' END,progress=0,error='',updated_at=? WHERE user_id=? AND id=? AND status='uploading'").run(now(), uid, key).changes > 0;
        if (changed) sources.enqueue(uid, key);
        if (changed && /^[a-f0-9]{64}$/.test(sha256)) db.prepare('UPDATE knowledge_documents SET source_sha256=? WHERE user_id=? AND id=?').run(sha256, uid, key);
        return changed;
      })();
    },
    claim(uid, backends, workerId = '', localDocuments = []) {
      expire(uid);
      return db.transaction(() => {
        const limits = pipelineSettings({}, this.settings(uid));
        const workers = onlineWorkers(uid);
        const active = db.prepare("SELECT worker_id,processing_phase FROM knowledge_documents WHERE user_id=? AND status='processing'").all(uid);
        const available = worker => {
          const own = active.filter(d => d.worker_id === worker.id);
          if (worker.capabilities.pipeline?.version !== 1) return own.length === 0;
          return own.length < limits.mediaConcurrency + limits.summaryConcurrency
            && own.filter(d => !['summary_wait', 'summary'].includes(d.processing_phase)).length < limits.mediaConcurrency;
        };
        const worker = workers.find(w => w.id === workerId) || { id: workerId, capabilities: {} };
        if (!worker.capabilities.media?.ready || worker.capabilities.media.detail !== 'cuda') return null;
        if (!available(worker)) return null;
        const candidates = db.prepare("SELECT * FROM knowledge_documents WHERE user_id=? AND status='queued' ORDER BY created_at,id").all(uid);
        const hasLocal = r => { const local = localInputs.get(uid, r.id); return local && local.worker_id === workerId && localDocuments.includes(r.id) && r.source_sha256 && local.sha256 === r.source_sha256; };
        const receivingLocal = r => { const local = localInputs.get(uid, r.id); return local && local.worker_id === workerId && !local.sha256 && local.expires > Date.now(); };
        const row = candidates.find(r => {
          const rerun = reanalysis.get(uid, r.id);
          if (rerun?.state === 'pending' && worker.capabilities.reanalysis?.version !== 1) return false;
          return backends.includes(r.backend) && !receivingLocal(r) && (rerun?.state === 'pending' && rerun.mode === 'reuse' || !sources.get(uid, r.id) || sources.get(uid, r.id).state === 'ready' || hasLocal(r) || imports.get(uid, r.id)?.state === 'done') &&
          worker.capabilities[r.backend]?.ready;
        });
        if (!row) return null;
        const lease = crypto.randomBytes(24).toString('hex'), time = now();
        db.prepare("UPDATE knowledge_documents SET status='processing',processing_phase=?,stage='正在转写 · 准备视频素材',progress=1,lease=?,heartbeat=?,updated_at=?,worker_id=?,attempt=attempt+1 WHERE id=? AND status='queued'")
          .run(worker.capabilities.pipeline?.version === 1 ? 'media' : '', lease, time, time, workerId, row.id);
        return { ...get(uid, row.id), localInput: !!hasLocal(row), sourceSha256: row.source_sha256 || sources.get(uid, row.id)?.sha256 || '', lease };
      }).immediate();
    },
    leased(uid, key, lease) {
      expire(uid);
      const row = getRow(uid, key);
      return !!row && row.status === 'processing' && !!lease && row.lease === lease;
    },
    progress(uid, key, lease, stage, progress) {
      if (!this.leased(uid, key, lease)) return false;
      db.prepare('UPDATE knowledge_documents SET stage=?,progress=?,heartbeat=?,updated_at=? WHERE user_id=? AND id=? AND lease=?')
        .run(String(stage || '处理中').slice(0, 100), Math.max(1, Math.min(99, Math.floor(Number(progress) || 1))), now(), now(), uid, key, lease);
      return true;
    },
    phase(uid, key, lease, phase) {
      if (!['summary_wait', 'summary'].includes(phase)) throw new Error('处理阶段无效');
      return db.transaction(() => {
        if (!this.leased(uid, key, lease)) throw Object.assign(new Error('任务已过期'), { status: 409 });
        const row = getRow(uid, key);
        if (row.processing_phase === phase) return true;
        if (phase === 'summary_wait' && row.processing_phase !== 'media' || phase === 'summary' && row.processing_phase !== 'summary_wait')
          throw Object.assign(new Error('处理阶段顺序无效'), { status: 409 });
        if (phase === 'summary' && db.prepare("SELECT count(*) n FROM knowledge_documents WHERE user_id=? AND worker_id=? AND status='processing' AND processing_phase='summary'").get(uid, row.worker_id).n >= this.settings(uid).summaryConcurrency) return false;
        db.prepare('UPDATE knowledge_documents SET processing_phase=?,stage=?,heartbeat=?,updated_at=? WHERE user_id=? AND id=? AND lease=?')
          .run(phase, phase === 'summary_wait' ? '等待总结' : '正在总结', now(), now(), uid, key, lease);
        return true;
      }).immediate();
    },
    finish(uid, key, lease, result) {
      if (!this.leased(uid, key, lease)) return false;
      return db.transaction(() => {
        const imported = imports.get(uid, key);
        const provenance = { ...result.provenance, ...(imported ? { sourceMedia: JSON.parse(imported.media_json) } : {}) };
        db.prepare("UPDATE knowledge_documents SET status='ready',stage='笔记已生成',progress=100,error='',duration=?,language=?,notes=?,transcript_json=?,frames_json=?,provenance_json=?,revision=revision+1,lease=NULL,updated_at=? WHERE user_id=? AND id=? AND lease=?")
          .run(result.duration, result.language, result.notes, JSON.stringify(result.transcript), JSON.stringify(result.frames), JSON.stringify(provenance), now(), uid, key, lease);
        createKnowledgeCaseStore(db).syncDocument(getRow(uid, key));
        reanalysis.complete(uid, key);
        return true;
      })();
    },
    fail(uid, key, lease, error) {
      if (!this.leased(uid, key, lease)) return false;
      return db.prepare("UPDATE knowledge_documents SET status='failed',stage='处理失败',error=?,lease=NULL,updated_at=? WHERE user_id=? AND id=?").run(String(error).slice(0, 500), now(), uid, key).changes > 0;
    },
    retry(uid, key, backend) {
      backendName(backend);
      if (getRow(uid, key)?.status === 'failed' && imports.get(uid, key)?.state === 'failed') {
        if (db.prepare("SELECT count(*) AS n FROM knowledge_documents WHERE user_id=? AND status IN ('importing','uploading','queued','processing')").get(uid).n >= 5) throw new Error('最多5个待处理任务，请等待已有任务完成');
        return db.transaction(() => {
          imports.retry(uid, key);
          return db.prepare("UPDATE knowledge_documents SET status='importing',stage='等待下载B站视频',backend=?,model_settings_json=?,progress=0,error='',updated_at=? WHERE user_id=? AND id=? AND status='failed'")
            .run(backend, JSON.stringify(modelSettings({}, this.settings(uid))), now(), uid, key).changes > 0;
        })();
      }
      return db.prepare("UPDATE knowledge_documents SET status='queued',stage=?,backend=?,model_settings_json=?,progress=0,error='',lease=NULL,updated_at=? WHERE user_id=? AND id=? AND status='failed'").run(backend === 'gemini' ? '等待 Gemini' : '等待GPU工作器', backend, JSON.stringify(modelSettings({}, this.settings(uid))), now(), uid, key).changes > 0;
    },
    edit(uid, key, raw) {
      const previous = get(uid, key);
      if (!previous) return null;
      const m = metadata(raw), notes = String(raw.notes ?? previous.notes);
      if (notes.length > 500000) throw new Error('笔记不超过50万字');
      return db.transaction(() => {
        if (sourceKey(m.sourceUrl) !== sourceKey(previous.sourceUrl)) {
          const duplicate = findSourceDuplicate(db, uid, m.sourceUrl, { exceptDocument: key });
          if (duplicate) throw duplicateSourceError(duplicate);
        }
        const result = db.prepare('UPDATE knowledge_documents SET title=?,topic=?,tags_json=?,source_url=?,notes=?,revision=revision+1,updated_at=? WHERE user_id=? AND id=? AND revision=?')
          .run(m.title, m.topic, JSON.stringify(m.tags), m.sourceUrl, notes, now(), uid, key, Number(raw.revision));
        if (!result.changes) { const e = new Error('笔记已更新，请重新打开后再保存'); e.status = 409; throw e; }
        createKnowledgeCaseStore(db).syncDocument(getRow(uid, key));
        return get(uid, key);
      })();
    },
    remove(uid, key) {
      return db.transaction(() => {
        if (!getRow(uid, key)) return false;
        createKnowledgeCaseStore(db).removeDocument(uid, key);
        sources.remove(uid, key);
        reanalysis.remove(uid, key);
        localInputs.remove(uid, key);
        imports.remove(uid, key);
        db.prepare('DELETE FROM knowledge_codex_calls WHERE user_id=? AND document_id=?').run(uid,key);
        db.prepare('DELETE FROM knowledge_parts WHERE document_id=?').run(key);
        return db.prepare('DELETE FROM knowledge_documents WHERE user_id=? AND id=?').run(uid, key).changes > 0;
      })();
    }
  };
}
