const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveDevCommand } = require('./dev-runtime.cjs');

test('ordinary development keeps the default Docker Compose command', () => {
  assert.deepEqual(resolveDevCommand('services', {}), { command: 'docker', args: ['compose', 'up', '-d', '--wait'] });
});
test('an existing local compose file is passed as one argument without a shell', () => {
  assert.deepEqual(resolveDevCommand('services', { DEV_COMPOSE_FILE: __filename }), { command: 'docker', args: ['compose', '-f', __filename, 'up', '-d', '--wait'] });
});
test('ordinary API startup delegates to the existing backend workspace', () => {
  assert.deepEqual(resolveDevCommand('api', { npm_execpath: 'npm-cli.js' }), { command: process.execPath, args: ['npm-cli.js', 'run', 'dev', '--workspace=backend'] });
});
test('a local guarded API launcher replaces the default API instead of starting both', () => {
  assert.deepEqual(resolveDevCommand('api', { DEV_API_LAUNCHER: __filename, npm_execpath: 'npm-cli.js' }), { command: process.execPath, args: [__filename] });
});
test('missing local runtime files fail instead of falling back to another database', () => {
  assert.throws(() => resolveDevCommand('api', { DEV_API_LAUNCHER: 'does-not-exist.cjs', npm_execpath: 'npm-cli.js' }));
  assert.throws(() => resolveDevCommand('services', { DEV_COMPOSE_FILE: 'does-not-exist.yaml' }));
});
test('invalid runtime modes are rejected', () => {
  assert.throws(() => resolveDevCommand('unknown', {}));
});
