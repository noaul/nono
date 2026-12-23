import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { inspectImage } from '../scripts/compose-safety.mjs';
import { rollbackCompose } from '../scripts/rollback-compose.mjs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('the new image and Compose project have no retired product build stages or mounts', () => {
  const compose = read('docker-compose.yml');
  assert.doesNotMatch(compose, /^\s*(nomoney_data|yumi_data):|\/app\/(nomoney|yumi)-data|\$\{(?:NOMONEY|YUMI)_/m);
  assert.doesNotMatch(read('Dockerfile'), /nomoney|nostar|yumi/i);
  assert.doesNotMatch(read('docker/gateway.mjs'), /startService\('(nomoney|nostar|yumi)'/);
  assert.doesNotMatch(read('playwright.config.ts'), /apps\/(nomoney|nostar)/);
  assert.doesNotMatch(read('.env.example'), /^(?:NOMONEY|NOSTAR|YUMI)_/m);
  assert.match(compose, /RETIRED_NOMONEY_REDIRECT_URL: \$\{RETIRED_NOMONEY_REDIRECT_URL:-\}/);
  assert.match(compose, /RETIRED_NOSTAR_REDIRECT_URL: \$\{RETIRED_NOSTAR_REDIRECT_URL:-\}/);
});

test('legacy volumes block automatic snapshot and rollback using the new Compose file', async () => {
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, ...args]);
    if (args.includes('ps')) return { stdout: 'existing-app' };
    if (args[0] === 'inspect') return { stdout: '/app/backups\n/app/nomoney-data\n/app/yumi-data\n' };
    if (args[0] === 'image' && args[1] === 'inspect') return { stdout: 'NOMONEY_INTERNAL_PORT=2030\n' };
    assert.fail('unexpected mutation');
  };
  await assert.rejects(inspectImage(run, { cwd: '/opt/nono' }), /matching Compose release/);
  await assert.rejects(rollbackCompose({ cwd: '/opt/nono', image: 'legacy', run }), /matching Compose release/);
  assert.equal(calls.length, 3);
});
