import { createConnection } from 'node:net';

export function requestPiclistControl(path, operation) {
  if (!['inspect', 'restart'].includes(operation)) throw new Error('Invalid PicList control operation');
  return new Promise((resolve, reject) => {
    const client = createConnection({ path });
    const timeout = operation === 'inspect' ? 5000 : 30000;
    const failure = () => new Error('PicList 容器操作失败');
    let response = '';
    client.setEncoding('utf8');
    client.setTimeout(timeout, () => client.destroy(failure()));
    client.once('connect', () => client.write(operation + '\n'));
    client.once('error', () => reject(failure()));
    client.on('data', chunk => {
      response += chunk;
      if (response.length > 4096) client.destroy(failure());
    });
    client.once('close', hadError => {
      if (hadError) return;
      try {
        const data = JSON.parse(response);
        if (operation === 'inspect' ? typeof data?.Running !== 'boolean' : data?.ok !== true) throw failure();
        resolve(data);
      } catch { reject(failure()); }
    });
  });
}
