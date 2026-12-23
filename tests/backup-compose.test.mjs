import assert from 'node:assert/strict';
import test from 'node:test';

const modulePath = '../scripts/backup-compose.mjs';

test('parses create, verify and drill backup commands', async () => {
  const { parseBackupArgs } = await import(modulePath);
  assert.deepEqual(parseBackupArgs(['create', '--dir', '/opt/nono']), {
    command: 'create',
    cwd: '/opt/nono',
    backupId: '',
  });
  assert.deepEqual(parseBackupArgs(['verify', '--id', '20260718T140000Z']), {
    command: 'verify',
    cwd: process.cwd(),
    backupId: '20260718T140000Z',
  });
  assert.deepEqual(parseBackupArgs(['drill', '--id', '20260718T140000Z']), {
    command: 'drill',
    cwd: process.cwd(),
    backupId: '20260718T140000Z',
  });
  assert.throws(() => parseBackupArgs(['verify']), /--id/);
  assert.throws(() => parseBackupArgs(['drill']), /--id/);
});

test('executes the backup CLI inside the running app container', async () => {
  const { runBackupCompose } = await import(modulePath);
  const calls = [];
  const run = async (command, args, options) => {
    calls.push({ command, args, options });
    return { stdout: args[0] === 'compose' ? 'app-id' : '', stderr: '' };
  };

  await runBackupCompose({ command: 'create', cwd: '/opt/nono', backupId: '', run });

  assert.deepEqual(calls.at(-1).args, [
    'exec', 'app-id', 'node',
    '/app/nono/packages/server/dist/cli/backup.js', 'create',
  ]);
  assert.equal(calls[0].options.cwd, '/opt/nono');
});

test('legacy app can list backups but cannot run retention or recovery actions', async () => {
  const { runBackupCompose } = await import(modulePath);
  const run = async (_, args) => {
    if (args.includes('exec')) assert.equal(args.at(-1), 'list');
    return { stdout: args[0] === 'inspect' ? '/app/nomoney-data\n' : 'old-app' };
  };
  await runBackupCompose({ command: 'list', run });
  for (const command of ['create', 'delete', 'verify', 'drill']) {
    await assert.rejects(runBackupCompose({ command, run }), /retired volumes/);
  }
});
