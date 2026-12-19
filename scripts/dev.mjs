// `npm run dev`: the local API (port 4000) and the web app (port 3000) together.
// No AWS account needed: the API runs the same domain code on an in-memory store.
import { spawn } from 'node:child_process';

const procs = [
  ['api', ['run', 'dev', '-w', '@kk/backend'], '\x1b[33m'],
  ['web', ['run', 'dev', '-w', '@kk/web'], '\x1b[36m'],
].map(([name, args, colour]) => {
  const p = spawn('npm', args, { shell: process.platform === 'win32', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', FORCE_COLOR: '1' } });
  const prefix = `${colour}[${name}]\x1b[0m `;
  const pipe = (stream, out) => {
    let buf = '';
    stream.on('data', (d) => {
      buf += d;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const l of lines) out.write(prefix + l + '\n');
    });
  };
  pipe(p.stdout, process.stdout);
  pipe(p.stderr, process.stderr);
  p.on('exit', (code) => {
    console.log(`${prefix}exited with ${code}`);
    shutdown(code ?? 0);
  });
  return p;
});

console.log(`\nKambal Khata: open http://localhost:${process.env.PORT ?? 3000} (API on http://localhost:${process.env.KK_API_PORT ?? 4000}/api)\n`);

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const p of procs) {
    if (p.exitCode === null) {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.pid), '/t', '/f']);
      else p.kill('SIGTERM');
    }
  }
  setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
