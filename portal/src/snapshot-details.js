import { gzipSync, gunzipSync } from 'node:zlib';

// Snapshot details embed per-account baselines whose trade-id lists repeat
// across daily rows; at rest they dominated the table (37MB for 72 rows).
// Compress transparently: plain JSON stays readable, gz rows carry a marker.
const GZIP_MARKER = 'gz:v1:';

export function encodeSnapshotDetails(value) {
  const json = JSON.stringify(value);
  const raw = Buffer.byteLength(json, 'utf8');
  if (raw < 512) return json;
  const packed = gzipSync(Buffer.from(json, 'utf8'), { level: 6 });
  if (packed.length >= raw) return json;
  return GZIP_MARKER + packed.toString('base64');
}

export function decodeSnapshotDetails(text) {
  if (typeof text === 'string' && text.startsWith(GZIP_MARKER)) {
    return JSON.parse(gunzipSync(Buffer.from(text.slice(GZIP_MARKER.length), 'base64')).toString('utf8'));
  }
  return JSON.parse(text);
}
