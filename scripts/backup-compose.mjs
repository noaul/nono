import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCli, runCommand } from './deploy-compose.mjs';
import { BACKUP_CLI, BACKUP_ID_PATTERN, inspectCurrentApp } from './compose-safety.mjs';

export function parseBackupArgs(argv) {
  const command = argv[0];
  if (!['create', 'list', 'verify', 'drill', 'delete'].includes(command)) {
    throw new Error('Usage: backup-compose <create|list|verify|drill|delete> [--id BACKUP_ID] [--dir PATH]');
  }
  const options = { command, cwd: process.cwd(), backupId: '' };
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--dir') options.cwd = argv[++index];
    else if (argument === '--id') options.backupId = argv[++index];
    else throw new Error(`Unknown argument: ${argument}`);
  }
  if (['verify', 'drill', 'delete'].includes(command) && !BACKUP_ID_PATTERN.test(options.backupId || '')) {
    throw new Error('--id must be a valid backup identifier');
  }
  return options;
}

export async function runBackupCompose({ command, cwd, backupId, run = runCommand }) {
  const backupArgs = [command, ...(['verify', 'drill', 'delete'].includes(command) ? ['--id', backupId] : [])];
  if (command !== 'list') {
    const id = await inspectCurrentApp(run, { cwd });
    if (!id) throw new Error('App container not found');
    return run('docker', ['exec', id, 'node', BACKUP_CLI, ...backupArgs], { cwd });
  }
  return run('docker', [
    'compose', 'exec', '-T', 'app', 'node', BACKUP_CLI, ...backupArgs,
  ], { cwd });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await runCli(() => runBackupCompose(parseBackupArgs(process.argv.slice(2))));
}
