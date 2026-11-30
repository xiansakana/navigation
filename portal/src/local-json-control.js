import { createConnection } from 'node:net';

export function requestLocalJsonControl(path, payload, { requestLimit, responseLimit, timeout, unavailable }) {
  const request = JSON.stringify(payload) + '\n';
  if (Buffer.byteLength(request) > requestLimit) throw new Error('本机服务请求过长');
  return new Promise((resolve, reject) => {
    const failure = () => new Error(unavailable);
    const socket = createConnection({ path });
    const response = [];
    let size = 0;
    const timer = setTimeout(() => socket.destroy(failure()), timeout);
    socket.once('connect', () => socket.write(request));
    socket.once('error', () => reject(failure()));
    socket.on('data', chunk => {
      size += chunk.length;
      if (size > responseLimit) socket.destroy(failure());
      else response.push(chunk);
    });
    socket.once('close', hadError => {
      clearTimeout(timer);
      if (hadError) return;
      try {
        const reply = JSON.parse(Buffer.concat(response, size).toString('utf8'));
        if (reply.ok === true && Object.hasOwn(reply, 'value')) resolve(reply.value);
        else reject(typeof reply.error === 'string' && reply.error.length <= 500 ? new Error(reply.error) : failure());
      } catch { reject(failure()); }
    });
  });
}

export async function readLocalJsonRequest(stream, limit, invalid) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) break;
    const end = chunk.indexOf(10);
    if (end === -1) chunks.push(chunk);
    else {
      if (end !== chunk.length - 1) break;
      chunks.push(chunk.subarray(0, end));
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { break; }
    }
  }
  throw new Error(invalid);
}
