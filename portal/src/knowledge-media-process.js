import { runProcess } from './knowledge-model.js';
import { mediaSandboxInvocation, prepareMediaSandboxFiles } from './media-sandbox.js';

export async function runKnowledgeMedia(binary, args, { inputs, output, ...options }) {
  if (process.env.NAVIGATION_KNOWLEDGE_MEDIA_SANDBOX !== '1') return runProcess(binary, args, options);
  await prepareMediaSandboxFiles(inputs, output);
  const launch = mediaSandboxInvocation(binary, args, inputs, output);
  return runProcess(launch.binary, launch.args, { ...options, env: launch.env });
}
