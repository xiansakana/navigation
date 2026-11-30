import { createConnection } from 'node:net';

export async function readServiceResources(socketPath) {
  const unavailable = { processes: [], containers: [], sources: { pm2: false, docker: false, dockerStats: false },
    warnings: ['服务与容器监控暂不可用'] };
  try {
    const payload = await new Promise((resolve, reject) => {
      const socket = createConnection(socketPath);
      const chunks = [];
      let size = 0;
      socket.setTimeout(10000, () => socket.destroy(new Error('Resource collector timed out')));
      socket.on('data', (chunk) => {
        size += chunk.length;
        if (size > 512 * 1024) return socket.destroy(new Error('Resource collector response is too large'));
        chunks.push(chunk);
      });
      socket.once('error', reject);
      socket.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    const data = JSON.parse(payload);
    if (Array.isArray(data?.processes) && Array.isArray(data.containers) && Array.isArray(data.warnings) && data.sources) return data;
  } catch { /* Keep host and module statistics available if the collector is unavailable. */ }
  return unavailable;
}
