import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBackupService, DISABLE_RESTORED_MOBILE_DEVICES_SQL } from '../src/services/backup.service.js';

const backupId = '20260718T140000Z';

function fingerprint(value: string) {
  return { size: Buffer.byteLength(value), sha256: createHash('sha256').update(value).digest('hex') };
}

describe('backup restoration', () => {
  let root: string;
  let backupDir: string;
  let nodeskContentDir: string;
  let extractedValues: Record<string, string>;
  let tarListing: string;
  let nodeskListing: string;
  let calls: Array<{ command: string; args: string[]; env?: NodeJS.ProcessEnv }>;
  let run: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'nono-backup-restore-'));
    backupDir = path.join(root, 'backups');
    nodeskContentDir = path.join(root, 'nodesk');
    for (const directory of [backupDir, nodeskContentDir]) fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(nodeskContentDir, 'old.md'), 'old nodesk');

    writeFixture(4);
    nodeskListing = './\n./restored.md\n';

    calls = [];
    run = vi.fn(async (command: string, args: string[], options: { env?: NodeJS.ProcessEnv } = {}) => {
      calls.push({ command, args: [...args], env: options.env });
      if (command === 'tar' && args[0] === '-tzf') {
        return { stdout: args[1].endsWith('nodesk.tar.gz') ? nodeskListing : tarListing, stderr: '' };
      }
      if (command === 'tar' && args[0] === '-xzf' && args[1].includes(`nono-backup-${backupId}`)) {
        const destination = args[args.indexOf('-C') + 1];
        for (const [filename, value] of Object.entries(extractedValues)) fs.writeFileSync(path.join(destination, filename), value);
        return { stdout: '', stderr: '' };
      }
      if (command === 'tar' && args[0] === '-xzf' && args[1].endsWith('nodesk.tar.gz')) {
        const destination = args[args.indexOf('-C') + 1];
        fs.writeFileSync(path.join(destination, 'restored.md'), 'restored nodesk');
        return { stdout: '', stderr: '' };
      }
      if (command === 'pg_restore' && args.includes('--list')) return { stdout: 'toc\n', stderr: '' };
      return { stdout: '', stderr: '' };
    });
  });

  function writeFixture(version: 1 | 2 | 3 | 4) {
    extractedValues = {
      'postgres.dump': 'postgres-dump',
      'nodesk.tar.gz': 'nodesk-archive',
      ...(version < 4 ? { 'nomoney.db': 'legacy NoMoney' } : {}),
      ...(version === 2 ? { 'yumi.db': 'legacy Yumi' } : {}),
    };
    const components: Record<string, { filename: string; size: number; sha256: string }> = {
      postgres: { filename: 'postgres.dump', ...fingerprint(extractedValues['postgres.dump']) },
      nodesk: { filename: 'nodesk.tar.gz', ...fingerprint(extractedValues['nodesk.tar.gz']) },

    };
    if (version < 4) components.nomoney = { filename: 'nomoney.db', ...fingerprint(extractedValues['nomoney.db']) };
    if (version === 2) components.yumi = { filename: 'yumi.db', ...fingerprint(extractedValues['yumi.db']) };
    const innerManifest = {
      kind: 'nono.full-backup',
      version,
      id: backupId,
      createdAt: '2026-07-18T14:00:00.000Z',
      sourceCommit: 'abcdef123456',
      components,
    };
    extractedValues['manifest.json'] = `${JSON.stringify(innerManifest, null, 2)}\n`;
    tarListing = `${Object.keys(extractedValues).map((name) => `./${name}`).join('\n')}\n`;

    const archiveValue = 'full-archive';
    const filename = `nono-backup-${backupId}.tar.gz`;
    fs.writeFileSync(path.join(backupDir, filename), archiveValue);
    fs.writeFileSync(path.join(backupDir, `nono-backup-${backupId}.json`), JSON.stringify({
      ...innerManifest,
      filename,
      ...fingerprint(archiveValue),
      status: 'verified',
      components: Object.keys(components),
      componentRecords: components,
    }));
  }

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function makeService() {
    return createBackupService({
      backupDir,
      nodeskContentDir,
      databaseUrl: 'postgresql://nono:secret-password@postgres:5432/nono?schema=public',
      run,
    });
  }

  it('verifies archive paths and every component before restoration', async () => {
    const service = makeService();

    await expect(service.verify(backupId)).resolves.toMatchObject({ id: backupId });
    expect(calls.some((call) => call.command === 'pg_restore' && call.args.includes('--list'))).toBe(true);

    extractedValues['nodesk.tar.gz'] = 'tampered NoDesk';
    await expect(service.verify(backupId)).rejects.toThrow('nodesk component checksum mismatch');
  });

  it.each([1, 2, 3] as const)('preserves v%i combined snapshots and requires the matching legacy image', async (version) => {
    writeFixture(version);
    const service = makeService();
    await expect(service.list()).resolves.toEqual([
      expect.objectContaining({ id: backupId, version, restoreRequiresLegacyImage: true }),
    ]);
    for (const action of [service.resolveDownload, service.verify, service.drill, service.restore, service.remove]) {
      await expect(action.call(service, backupId)).rejects.toMatchObject({
        statusCode: 409,
        message: expect.stringContaining('matching legacy image'),
      });
    }
    expect(calls).toEqual([]);
    expect(fs.readdirSync(backupDir)).toHaveLength(2);
    expect(fs.readFileSync(path.join(nodeskContentDir, 'old.md'), 'utf8')).toBe('old nodesk');
  });

  it('rejects a v4 archive that contains unexpected entries', async () => {
    tarListing += './yumi.db\n';
    await expect(makeService().verify(backupId)).rejects.toThrow('unexpected file');
  });

  it('handles an empty NoDesk directory and checks its archive before changing PostgreSQL', async () => {
    nodeskListing = './\n';
    await expect(makeService().verify(backupId)).resolves.toMatchObject({ id: backupId });
    nodeskListing = '';
    await expect(makeService().restore(backupId)).rejects.toThrow('archive is empty');
    expect(calls.every((call) => call.command !== 'pg_restore' || call.args.includes('--list'))).toBe(true);
  });

  it('restores PostgreSQL and NoDesk only after verification', async () => {
    const service = makeService();

    await expect(service.restore(backupId)).resolves.toMatchObject({ id: backupId });

    const restore = calls.find((call) => call.command === 'pg_restore' && !call.args.includes('--list'));
    expect(restore?.args).toEqual(expect.arrayContaining(['--clean', '--if-exists', '--exit-on-error', '--no-owner', '--no-acl', '--dbname=nono']));
    expect(restore?.args.join(' ')).not.toContain('secret-password');
    expect(restore?.env?.PGPASSWORD).toBe('secret-password');
    expect(fs.existsSync(path.join(nodeskContentDir, 'old.md'))).toBe(false);
    expect(fs.readFileSync(path.join(nodeskContentDir, 'restored.md'), 'utf8')).toBe('restored nodesk');
  });

  it('disables restored phone bindings right after the database restore', async () => {
    await expect(makeService().restore(backupId)).resolves.toMatchObject({ id: backupId });

    const restoreIndex = calls.findIndex((call) => call.command === 'pg_restore' && !call.args.includes('--list'));
    const disableIndex = calls.findIndex((call) => call.command === 'psql');
    expect(disableIndex).toBeGreaterThan(restoreIndex);
    const disable = calls[disableIndex];
    expect(disable.args).toEqual(expect.arrayContaining(['--set=ON_ERROR_STOP=1', '--dbname=nono', DISABLE_RESTORED_MOBILE_DEVICES_SQL]));
    expect(disable.args.join(' ')).not.toContain('secret-password');
    expect(disable.env?.PGPASSWORD).toBe('secret-password');
    expect(DISABLE_RESTORED_MOBILE_DEVICES_SQL).toContain('UPDATE "MobileDevice" SET "enabled" = false');
  });

  it('does not touch phone bindings in a drill', async () => {
    await expect(makeService().drill(backupId)).resolves.toMatchObject({ id: backupId });
    expect(calls.some((call) => call.command === 'psql')).toBe(false);
  });

  it('drills a restore into isolated temporary targets without touching production data', async () => {
    const service = makeService();

    await expect(service.drill(backupId)).resolves.toMatchObject({ id: backupId });

    const createdb = calls.find((call) => call.command === 'createdb');
    const restore = calls.find((call) => call.command === 'pg_restore' && !call.args.includes('--list'));
    const dropdb = calls.find((call) => call.command === 'dropdb');
    expect(createdb?.args.at(-1)).toMatch(/^nono_drill_/);
    expect(restore?.args).toContain(`--dbname=${createdb?.args.at(-1)}`);
    expect(dropdb?.args).toEqual(['--if-exists', createdb?.args.at(-1)]);
    expect(fs.readFileSync(path.join(nodeskContentDir, 'old.md'), 'utf8')).toBe('old nodesk');
  });

  it('restores content without removing the mounted NoDesk directory', async () => {
    const remove = fs.promises.rm.bind(fs.promises);
    vi.spyOn(fs.promises, 'rm').mockImplementation(async (target, options) => {
      if (String(target) === nodeskContentDir) throw Object.assign(new Error('mount point busy'), { code: 'EBUSY' });
      return remove(target, options);
    });
    await expect(makeService().restore(backupId)).resolves.toMatchObject({ id: backupId });
    expect(fs.readdirSync(nodeskContentDir)).toEqual(['restored.md']);
    expect(fs.readFileSync(path.join(nodeskContentDir, 'restored.md'), 'utf8')).toBe('restored nodesk');
  });
});
