import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';

export function mediaSandboxInvocation(binary, args, inputs, output) {
  const bindings = new Map(inputs.map((file, index) => [file, '/work/input-' + index]));
  if (output) bindings.set(output, '/work/output' + path.extname(output));
  const mounts = [...bindings].flatMap(([source, target]) => [source === output ? '--bind' : '--ro-bind', source, target]);
  // Portal keeps CAP_NET_BIND_SERVICE as an ambient capability. bwrap refuses
  // to start as a non-root, non-setuid binary when it inherits any capability,
  // so clear ambient/inheritable capabilities before exec while keeping the
  // sandbox's user/network namespaces and capability drop intact.
  return {
    binary: '/usr/bin/setpriv',
    args: ['--inh-caps=-all', '--ambient-caps=-all', '--no-new-privs', '--', '/usr/bin/bwrap',
      '--unshare-all', '--unshare-user', '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
      '--ro-bind', '/usr', '/usr', '--ro-bind-try', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
      '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/work', ...mounts, '--chdir', '/work',
      '--', '/usr/bin/setpriv', '--no-new-privs', '--', binary, ...args.map(value => bindings.get(value) ?? value)],
    env: { PATH: '/usr/local/bin:/usr/bin:/bin' }
  };
}

export async function prepareMediaSandboxFiles(inputs, output, mode = 0o600) {
  for (const file of inputs) {
    if (!path.isAbsolute(file) || !(await lstat(file)).isFile()) throw new Error('媒体输入必须是普通本地文件');
  }
  if (output) {
    if (!path.isAbsolute(output) || inputs.includes(output)) throw new Error('媒体输出路径无效');
    const handle = await open(output, constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK, mode);
    try {
      if (!(await handle.stat()).isFile()) throw new Error('媒体输出必须是普通文件');
    } finally { await handle.close(); }
  }
}
