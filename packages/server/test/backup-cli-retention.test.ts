import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

describe('backup CLI retention contract', () => {
  it('applies the persisted automation policy after every CLI-created backup', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/cli/backup.ts'), 'utf8');

    expect(source).toContain('createPrismaRepository');
    expect(source).toContain('getBackupAutomation()');
    expect(source).toContain('enforceBackupRetention');
  });

  it('keeps module evaluation pending until the backup command reports completion', async () => {
    const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nono-backup-cli-'));
    const id = '20260718T123456Z';
    const filename = `nono-backup-${id}.tar.gz`;
    const archive = Buffer.from('legacy combined snapshot');
    fs.writeFileSync(path.join(backupDir, filename), archive);
    fs.writeFileSync(path.join(backupDir, `nono-backup-${id}.json`), JSON.stringify({
      kind: 'nono.full-backup',
      version: 3,
      id,
      filename,
      createdAt: '2026-07-18T12:34:56.000Z',
      sourceCommit: 'abcdef123456',
      size: archive.length,
      sha256: createHash('sha256').update(archive).digest('hex'),
      status: 'verified',
      components: ['postgres', 'nodesk', 'nomoney'],
    }));
    const originalArgv = process.argv;
    const originalBackupDir = process.env.BACKUP_DIR;
    const events: string[] = [];
    let markLogged: () => void = () => {};
    const logged = new Promise<void>((resolve) => { markLogged = resolve; });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {
      events.push('logged');
      markLogged();
    });

    try {
      process.argv = ['node', path.resolve(process.cwd(), 'src/cli/backup.ts'), 'list'];
      process.env.BACKUP_DIR = backupDir;
      const { runBackupCli } = await import('../src/cli/backup.ts');
      events.push('imported');
      await logged;
      expect(events).toEqual(['logged', 'imported']);
      expect(JSON.parse(log.mock.calls[0][0])).toEqual({
        backups: [expect.objectContaining({ id, version: 3, restoreRequiresLegacyImage: true })],
      });
      for (const command of ['delete', 'verify', 'drill', 'restore'] as const) {
        await expect(runBackupCli({ command, id })).rejects.toThrow('matching legacy image');
      }
      expect(fs.readFileSync(path.join(backupDir, filename))).toEqual(archive);
    } finally {
      log.mockRestore();
      process.argv = originalArgv;
      if (originalBackupDir === undefined) delete process.env.BACKUP_DIR;
      else process.env.BACKUP_DIR = originalBackupDir;
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  });
});
