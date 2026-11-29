import { collectServiceResources } from '../portal/src/resources.js';

const snapshot = await collectServiceResources();
process.stdout.write(JSON.stringify(snapshot));
