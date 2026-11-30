import { createConnection } from 'node:net';

export function requestNapcatRestartSocket(socket, action) {
  if (!['status', 'restart'].includes(action)) throw new Error('Invalid NapCat restart request');
  return new Promise((resolve, reject) => {
    const client = createConnection({ path: socket });
    let response = '';
    client.setEncoding('utf8');
    client.setTimeout(65000, () => client.destroy(new Error('NapCat restart request timed out')));
    client.once('connect', () => client.write(action + '\n'));
    client.on('data', chunk => {
      response += chunk;
      if (response.length > 16) client.destroy(new Error('Invalid NapCat restart response'));
    });
    client.once('error', reject);
    client.once('close', hadError => {
      if (hadError) return;
      if (response === 'OK\n') resolve();
      else reject(new Error('NapCat restart request failed'));
    });
  });
}
