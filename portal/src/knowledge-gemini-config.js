import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export function geminiServerConfig() {
  const file = process.env.KNOWLEDGE_GEMINI_CONFIG || fileURLToPath(new URL('../data/knowledge-gemini.json', import.meta.url));
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('知识库 Gemini 服务端配置无法读取');
  }
}
