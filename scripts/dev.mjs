import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url),
  args = process.argv.slice(2);
// O serviço de prévia fornece flags de Vite; traduzimos somente os equivalentes Next.
let host = '0.0.0.0',
  port = process.env.PORT ?? '3000';
for (let i = 0; i < args.length; i++) {
  if (['--host', '--hostname', '-H'].includes(args[i])) host = args[++i];
  else if (['--port', '-p'].includes(args[i])) port = args[++i];
  else if (args[i] !== '--strictPort')
    throw new Error('Argumento não suportado: ' + args[i]);
}
const child = spawn(
  process.execPath,
  [
    require.resolve('next/dist/bin/next'),
    'dev',
    '--hostname',
    host,
    '--port',
    port,
  ],
  { stdio: 'inherit', env: process.env },
);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => child.kill(signal));
child.on('exit', (code) => process.exit(code ?? 0));
