import { createConnection } from 'node:net';

export const codexControlRequestLimit = 64 * 1024;
export const codexControlResponseLimit = 16 * 1024 * 1024;

export function requestCodexControl(path, operation, input = {}) {
  const request = JSON.stringify({ operation, input }) + '\n';
  if (Buffer.byteLength(request) > codexControlRequestLimit) throw new Error('Codex 控制请求过长');
  return new Promise((resolve, reject) => {
    const failure = () => new Error('服务器 Codex 控制服务暂不可用');
    const socket = createConnection({ path });
    const response = [];
    let size = 0;
    const timer = setTimeout(() => socket.destroy(failure()), 70000);
    socket.once('connect', () => socket.write(request));
    socket.once('error', () => reject(failure()));
    socket.on('data', chunk => {
      size += chunk.length;
      if (size > codexControlResponseLimit) socket.destroy(failure());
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
