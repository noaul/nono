import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createBackupServiceFromEnv } from '../services/backup.service.js';
import { enforceBackupRetention } from '../services/backup-automation.service.js';
import { createPrismaRepository } from '../services/prisma.repository.js';

interface BackupCliOptions {
  command: 'create' | 'list' | 'verify' | 'drill' | 'restore' | 'delete';
  id: string;
}

export function parseBackupCliArgs(argv: string[]): BackupCliOptions {
  const command = argv[0] as BackupCliOptions['command'];
  if (!['create', 'list', 'verify', 'drill', 'restore', 'delete'].includes(command)) {
    throw new Error('Usage: backup <create|list|verify|drill|restore|delete> [--id BACKUP_ID]');
  }
  let id = '';
  for (let index = 1; index < argv.length; index += 1) {
    if (argv[index] === '--id') id = argv[++index] || '';
    else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  if (['verify', 'drill', 'restore', 'delete'].includes(command) && !id) throw new Error('--id is required');
  return { command, id };
}

export async function runBackupCli(options: BackupCliOptions) {
  const nodeskContentDir = process.env.NODESK_CONTENT_DIR || fileURLToPath(new URL('../../../../apps/nodesk', import.meta.url));
  const service = createBackupServiceFromEnv(nodeskContentDir);
  if (options.command === 'create') {
    const backup = await service.create();
    const settings = await createPrismaRepository().getBackupAutomation();
    await enforceBackupRetention(service, settings, new Date(backup.createdAt), backup.id);
    return backup;
  }
  if (options.command === 'list') return { backups: await service.list() };
  if (options.command === 'verify') return service.verify(options.id);
  if (options.command === 'drill') return service.drill(options.id);
  if (options.command === 'restore') return service.restore(options.id);
  await service.remove(options.id);
  return { ok: true, id: options.id };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result = await runBackupCli(parseBackupCliArgs(process.argv.slice(2)));
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
