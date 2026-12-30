import { spawn } from 'node:child_process';

const isWin = process.platform === 'win32';
const server = spawn(process.execPath, ['server/index.js'], {
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'development' }
});

const client = spawn(isWin ? 'npm.cmd' : 'npm', ['--prefix', 'client', 'run', 'dev'], {
  stdio: 'inherit',
  shell: isWin
});

function shutdown() {
  if (!server.killed) server.kill('SIGTERM');
  if (!client.killed) client.kill('SIGTERM');
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
server.on('exit', (code) => {
  if (code && code !== 0) process.exit(code);
});
client.on('exit', (code) => {
  if (code && code !== 0) process.exit(code);
});
