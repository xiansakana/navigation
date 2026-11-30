import { createConnection } from 'node:net';

export function readCodexCatalogSocket(path) {
  return new Promise((resolve, reject) => {
    const client = createConnection({ path });
    let response = '';
    const failure = () => new Error('无法读取服务器 Codex 模型列表，请稍后重试');
    client.setEncoding('utf8');
    client.setTimeout(40000, () => client.destroy(failure()));
    client.once('error', () => reject(failure()));
    client.on('data', chunk => {
      response += chunk;
      if (response.length > 256 * 1024) client.destroy(failure());
    });
    client.once('close', hadError => {
      if (hadError) return;
      try {
        const { models, defaults } = JSON.parse(response);
        if (!Array.isArray(models) || !models.length || typeof defaults?.model !== 'string') throw failure();
        resolve({ models, defaults });
      } catch { reject(failure()); }
    });
  });
}
