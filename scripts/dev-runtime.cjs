const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const dotenv = require('dotenv');

// Keep a single development URL while allowing a local, existing database runtime.
// Overrides live in the ignored .env; no machine paths or credentials are committed.
function resolveDevCommand(mode, config, repo = path.resolve(__dirname, '..')) {
  if (mode === 'services') {
    const args = ['compose'];
    if (config.DEV_COMPOSE_FILE) {
      const file = path.resolve(repo, config.DEV_COMPOSE_FILE);
      if (!fs.statSync(file).isFile()) throw new Error('DEV_COMPOSE_FILE must name a file.');
      args.push('-f', file);
    }
    return { command: 'docker', args: [...args, 'up', '-d', '--wait'] };
  }
  if (mode === 'api') {
    if (config.DEV_API_LAUNCHER) {
      const file = path.resolve(repo, config.DEV_API_LAUNCHER);
      if (!fs.statSync(file).isFile()) throw new Error('DEV_API_LAUNCHER must name a file.');
      return { command: process.execPath, args: [file] };
    }
    if (!config.npm_execpath) throw new Error('Start development with npm run dev.');
    return { command: process.execPath, args: [config.npm_execpath, 'run', 'dev', '--workspace=backend'] };
  }
  throw new Error('Expected development mode: services or api.');
}

module.exports = { resolveDevCommand };

if (require.main === module) {
  try {
    const repo = path.resolve(__dirname, '..');
    const file = path.join(repo, '.env');
    const config = { ...(fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {}), ...process.env };
    const { command, args } = resolveDevCommand(process.argv[2], config, repo);
    const child = spawn(command, args, { cwd: repo, env: config, stdio: 'inherit', shell: false });
    child.on('error', () => { console.error('Development service could not start. Check its executable and local configuration.'); process.exitCode = 1; });
    child.on('exit', (code) => { process.exitCode = code ?? 1; });
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  } catch {
    console.error('Invalid development configuration. Check DEV_COMPOSE_FILE and DEV_API_LAUNCHER in .env.');
    process.exitCode = 1;
  }
}
