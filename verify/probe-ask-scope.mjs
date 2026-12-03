/**
 * 官方提问授权的离线进程夹具入口。用 DSAT_HOST_MODULES 指定一个精确 RC 的
 * node_modules，重复运行可验证其余兼容版本。不连接 Web 实例，不使用模型或凭据。
 */
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { fileURLToPath } from 'node:url';
import '../tools/_host-hooks.mjs';

if (!process.env.DSAT_HOST_MODULES) {
  console.error('请以 DSAT_HOST_MODULES 指定精确的官方宿主 node_modules 目录。');
  process.exitCode = 2;
} else {
  const suite = run({
    files: [fileURLToPath(new URL('../test/ask-official-auth.test.mjs', import.meta.url))],
    isolation: 'none'
  });
  suite.on('test:fail', () => { process.exitCode = 1; });
  suite.compose(spec).pipe(process.stdout);
}
