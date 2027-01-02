import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants, gunzipSync } from 'node:zlib';

// Snapshot details embed per-account baselines whose trade-id lists repeat
// across daily rows; at rest they dominated the table (37MB for 72 rows).
// Compress transparently: plain JSON stays readable, packed rows carry a
// short marker so old plain rows keep working and the algorithm can evolve.
const MARKER = 'cmp:v1:';

export function encodeSnapshotDetails(value) {
  const json = JSON.stringify(value);
  const raw = Buffer.byteLength(json, 'utf8');
  if (raw < 512) return json;
  try {
    const packed = brotliCompressSync(Buffer.from(json, 'utf8'), {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 }
    });
    if (packed.length >= raw) return json;
    return MARKER + 'b' + packed.toString('base64');
  } catch { return json; }
}

export function decodeSnapshotDetails(text) {
  if (typeof text === 'string' && text.startsWith(MARKER)) {
    const body = text.slice(MARKER.length), algorithm = body[0], payload = Buffer.from(body.slice(1), 'base64');
    const json = algorithm === 'b' ? brotliDecompressSync(payload) : gunzipSync(payload);
    return JSON.parse(json.toString('utf8'));
  }
  if (typeof text === 'string' && text.startsWith('gz:v1:')) {
    return JSON.parse(gunzipSync(Buffer.from(text.slice(6), 'base64')).toString('utf8'));
  }
  return JSON.parse(text);
}
