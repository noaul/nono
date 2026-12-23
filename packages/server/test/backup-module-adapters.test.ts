import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBackupModuleAdapters } from '../src/services/backup-module-adapters.js';

describe('backup module adapters', () => {
  it('exports user-scoped multi-space NoNo data (v2) and only registers the two retained adapters', async () => {
    const prisma = {
      user: { findUnique: vi.fn(async () => ({ displayName: 'Owner' })) },
      site: { findMany: vi.fn(async () => [{ id: 1, userId: 1, name: 'Owner', description: '', slug: 'owner', backgroundImage: null, backgroundColor: '#000000', fontColor: '#ffffff', searchUrlTemplate: 'https://www.google.com/search?q={query}', localSearchFirst: true, guestAccessEnabled: false, guestAccessPasswordHash: null, settings: {} }]) },
      space: {
        findMany: vi.fn(async () => [
          { id: 10, userId: 1, ordinal: 1, slug: '1', legacySlug: 'Owner', name: 'Default', visibility: 'legacy', listed: false, isDefault: true, isHome: true, appearance: {}, archivedAt: null },
          { id: 11, userId: 1, ordinal: 2, slug: 'work', legacySlug: null, name: 'Work', visibility: 'private', listed: false, isDefault: false, isHome: false, appearance: { backgroundColor: '#111111' }, archivedAt: null },
        ]),
      },
      folder: {
        findMany: vi.fn(async () => [
          { id: 100, userId: 1, spaceId: 10, parentId: null, name: 'Personal', icon: null, description: null, sortOrder: 0, passwordHash: null, passwordHint: null, visibility: 'public', isInbox: false },
          { id: 101, userId: 1, spaceId: 11, parentId: null, name: 'Work Inbox', icon: null, description: null, sortOrder: 0, passwordHash: null, passwordHint: null, visibility: 'private', isInbox: true },
        ]),
      },
      link: { findMany: vi.fn(async () => [{ id: 200, folderId: 101, name: 'Docs', url: 'https://work.example', icon: null, description: null, sortOrder: 0, healthCheckEnabled: true, healthStatus: null, healthStatusCode: null, healthReason: null, healthFinalUrl: null, healthCheckedAt: null, clickCount: 0, lastClickedAt: null, readLaterAt: null, readAt: null, tags: ['work'] }]) },
      folderShare: { findMany: vi.fn(async () => [{ id: 300, userId: 1, spaceId: 10, folderId: 100, tokenHash: 'hash-1', tokenEncrypted: 'enc-1', expiresAt: null, viewCount: 2, lastViewedAt: null }]) },
      trashItem: { findMany: vi.fn(async () => [{ id: 'trash-1', userId: 1, spaceId: 11, kind: 'bookmark', entityId: 99, label: 'Old', payload: { link: { id: 99, folderId: 101 } }, deletedAt: new Date('2026-12-20T00:00:00.000Z') }]) },
    };
    const adapters = createBackupModuleAdapters({
      prisma: prisma as never,
      nodeskContentDir: 'unused',
    });

    const body = await adapters.nono.export(1);
    await expect(adapters.nono.validate(body)).resolves.toBeUndefined();
    expect(Object.keys(adapters)).toEqual(['nono', 'nodesk']);
    const parsed = JSON.parse(body.toString());
    expect(parsed).toMatchObject({
      kind: 'nono.core-backup',
      version: 2,
      module: 'nono',
      user: { displayName: 'Owner' },
    });
    expect(parsed.spaces).toHaveLength(2);
    expect(parsed.spaces[1]).toMatchObject({ id: 11, ordinal: 2, slug: 'work', appearance: { backgroundColor: '#111111' } });
    expect(parsed.folders[1]).toMatchObject({ id: 101, spaceId: 11, visibility: 'private', isInbox: true });
    expect(parsed.folderShares).toEqual([expect.objectContaining({ spaceId: 10, folderId: 100, tokenHash: 'hash-1' })]);
    expect(parsed.trashItems).toEqual([expect.objectContaining({ spaceId: 11, kind: 'bookmark', label: 'Old' })]);
    expect(prisma.link.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { folder: { userId: 1 } } }));
  });

  it('rejects retired artifacts before opening a NoNo restore transaction', async () => {
    const transaction = vi.fn();
    const adapters = createBackupModuleAdapters({
      prisma: { $transaction: transaction } as never,
      nodeskContentDir: 'unused',
    });
    const wrong = Buffer.from(JSON.stringify({
      kind: 'nono.product-backup',
      version: 1,
      module: 'yumi',
      payload: { version: 2, product: 'yumi' },
    }));

    await expect(adapters.nono.restore(1, wrong)).rejects.toThrow('NoNo backup');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects cross-space folder parents, cross-space shares, and malformed space invariants before opening a transaction', async () => {
    const transaction = vi.fn();
    const adapters = createBackupModuleAdapters({
      prisma: { $transaction: transaction } as never,
      nodeskContentDir: 'unused',
    });

    const baseV2 = {
      kind: 'nono.core-backup',
      version: 2,
      module: 'nono',
      sites: [],
      spaces: [
        { id: 1, ordinal: 1, slug: '1', legacySlug: null, name: 'One', visibility: 'private', listed: false, isDefault: true, isHome: false, appearance: {}, archivedAt: null },
        { id: 2, ordinal: 2, slug: 'work', legacySlug: null, name: 'Work', visibility: 'private', listed: false, isDefault: false, isHome: false, appearance: {}, archivedAt: null },
      ],
      folders: [
        { id: 10, spaceId: 1, parentId: null, name: 'Root', visibility: 'inherited', isInbox: false },
      ],
      links: [],
      folderShares: [],
      trashItems: [],
    };

    // Cross-space parent folder
    const crossSpaceFolder = Buffer.from(JSON.stringify({
      ...baseV2,
      folders: [
        ...baseV2.folders,
        { id: 11, spaceId: 2, parentId: 10, name: 'CrossSpaceChild', visibility: 'inherited', isInbox: false },
      ],
    }));
    await expect(adapters.nono.validate(crossSpaceFolder)).rejects.toThrow('same space');
    await expect(adapters.nono.restore(1, crossSpaceFolder)).rejects.toThrow('same space');

    // Cross-space folder share
    const crossSpaceShare = Buffer.from(JSON.stringify({
      ...baseV2,
      folderShares: [
        { spaceId: 2, folderId: 10, tokenHash: 'h1', tokenEncrypted: 'e1', expiresAt: null, viewCount: 0, lastViewedAt: null },
      ],
    }));
    await expect(adapters.nono.validate(crossSpaceShare)).rejects.toThrow('same space');

    // Archived default space
    const archivedDefault = Buffer.from(JSON.stringify({
      ...baseV2,
      spaces: [
        { ...baseV2.spaces[0], archivedAt: '2026-12-22T00:00:00.000Z' },
        baseV2.spaces[1],
      ],
    }));
    await expect(adapters.nono.validate(archivedDefault)).rejects.toThrow('Archived space');

    // Multiple inbox folders in the same space
    const duplicateInbox = Buffer.from(JSON.stringify({
      ...baseV2,
      folders: [
        { id: 10, spaceId: 1, parentId: null, name: 'Inbox 1', visibility: 'private', isInbox: true },
        { id: 11, spaceId: 1, parentId: null, name: 'Inbox 2', visibility: 'private', isInbox: true },
      ],
    }));
    await expect(adapters.nono.validate(duplicateInbox)).rejects.toThrow('multiple inbox');

    expect(transaction).not.toHaveBeenCalled();
  });

  it('fails closed on legacy v1 backups when target has multiple spaces before ANY destructive operation', async () => {
    const destructive = {
      folderShareDeleteMany: vi.fn(),
      trashItemDeleteMany: vi.fn(),
      linkDeleteMany: vi.fn(),
      folderDeleteMany: vi.fn(),
      siteDeleteMany: vi.fn(),
      spaceDeleteMany: vi.fn(),
      userUpdate: vi.fn(),
    };
    const tx = {
      user: {
        findUnique: vi.fn(async () => ({ id: 1, isOwner: true, username: 'owner' })),
        update: destructive.userUpdate,
      },
      space: {
        findMany: vi.fn(async () => [
          { id: 10, userId: 1, ordinal: 1, slug: '1', isDefault: true, isHome: true, archivedAt: null },
          { id: 11, userId: 1, ordinal: 2, slug: 'work', isDefault: false, isHome: false, archivedAt: null },
        ]),
        deleteMany: destructive.spaceDeleteMany,
      },
      folderShare: { deleteMany: destructive.folderShareDeleteMany },
      trashItem: { deleteMany: destructive.trashItemDeleteMany },
      link: { deleteMany: destructive.linkDeleteMany },
      folder: { deleteMany: destructive.folderDeleteMany },
      site: { deleteMany: destructive.siteDeleteMany },
    };
    const prisma = {
      $transaction: vi.fn(async (cb: (client: typeof tx) => Promise<void>) => cb(tx)),
    };
    const adapters = createBackupModuleAdapters({
      prisma: prisma as never,
      nodeskContentDir: 'unused',
    });

    const legacyV1 = Buffer.from(JSON.stringify({
      kind: 'nono.core-backup',
      version: 1,
      module: 'nono',
      user: { displayName: 'Owner' },
      sites: [],
      folders: [{ id: 1, parentId: null, name: 'Legacy' }],
      links: [{ id: 1, folderId: 1, name: 'Example', url: 'https://example.test' }],
    }));

    // Structural validation of a v1 file succeeds, but restoring onto a multi-space account fails closed (409).
    await expect(adapters.nono.validate(legacyV1)).resolves.toBeUndefined();
    await expect(adapters.nono.restore(1, legacyV1)).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('multi-space'),
    });

    for (const spy of Object.values(destructive)) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('rejects NoDesk archives containing links or an excessive expanded size', async () => {
    const linkRunner = vi.fn(async (_command: string, args: string[]) => ({
      stdout: args.includes('-tvzf')
        ? 'lrwxrwxrwx owner/group 0 2026-08-23 00:00 public/latest -> /etc/passwd\n'
        : 'public/latest\n',
      stderr: '',
    }));
    const linkAdapters = createBackupModuleAdapters({
      prisma: {} as never,
      nodeskContentDir: 'unused',
      run: linkRunner,
    });

    await expect(linkAdapters.nodesk.validate(Buffer.from('archive'))).rejects.toThrow('unsupported entry type');

    const oversizedRunner = vi.fn(async (_command: string, args: string[]) => ({
      stdout: args.includes('-tvzf')
        ? `-rw-r--r-- owner/group ${512 * 1024 * 1024 + 1} 2026-08-23 00:00 public/huge.bin\n`
        : 'public/huge.bin\n',
      stderr: '',
    }));
    const oversizedAdapters = createBackupModuleAdapters({
      prisma: {} as never,
      nodeskContentDir: 'unused',
      run: oversizedRunner,
    });

    await expect(oversizedAdapters.nodesk.validate(Buffer.from('archive'))).rejects.toThrow('expanded size');
  });

  it('accepts the harmless archive root entry emitted by tar', async () => {
    const run = vi.fn(async (_command: string, args: string[]) => ({
      stdout: args.includes('-tvzf')
        ? [
            'drwxr-xr-x owner/group 0 2026-08-24 00:00 ./',
            'drwxr-xr-x owner/group 0 2026-08-24 00:00 ./public/',
            '-rw-r--r-- owner/group 12 2026-08-24 00:00 ./public/index.html',
          ].join('\n')
        : ['./', './public/', './public/index.html'].join('\n'),
      stderr: '',
    }));
    const adapters = createBackupModuleAdapters({
      prisma: {} as never,
      nodeskContentDir: 'unused',
      run,
    });

    await expect(adapters.nodesk.validate(Buffer.from('archive'))).resolves.toBeUndefined();
  });
});

describe('NoDesk archive restoration', () => {
  let root: string;
  let content: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'nodesk-restore-test-'));
    content = path.join(root, 'content');
    fs.mkdirSync(content);
    fs.writeFileSync(path.join(content, 'old.md'), 'old content');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function adapter() {
    return createBackupModuleAdapters({ prisma: {} as never, nodeskContentDir: content }).nodesk;
  }
  async function archive() {
    const source = path.join(root, 'source');
    fs.mkdirSync(source);
    fs.mkdirSync(path.join(source, 'posts'));
    fs.writeFileSync(path.join(source, 'posts', 'new.md'), 'new content');
    fs.utimesSync(path.join(source, 'posts', 'new.md'), new Date('2026-01-02T03:04:05Z'), new Date('2026-01-02T03:04:05Z'));
    fs.writeFileSync(path.join(source, '.settings'), 'hidden content');
    return createBackupModuleAdapters({ prisma: {} as never, nodeskContentDir: source }).nodesk.export(1);
  }

  it('restores a mounted directory when temporary archives are on another filesystem', async () => {
    const body = await archive();
    const rename = fs.promises.rename.bind(fs.promises);
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(from) === content || String(to) === content) throw Object.assign(new Error('mount point busy'), { code: 'EBUSY' });
      if (String(from).startsWith(content + path.sep) !== String(to).startsWith(content + path.sep)) {
        throw Object.assign(new Error('cross-device rename'), { code: 'EXDEV' });
      }
      return rename(from, to);
    });
    await expect(adapter().restore(1, body)).resolves.toBeUndefined();
    expect(fs.readdirSync(content).sort()).toEqual(['.settings', 'posts']);
    expect(fs.readFileSync(path.join(content, 'posts', 'new.md'), 'utf8')).toBe('new content');
    expect(fs.statSync(path.join(content, 'posts', 'new.md')).mtime.toISOString()).toBe('2026-01-02T03:04:05.000Z');
    expect(fs.readFileSync(path.join(content, '.settings'), 'utf8')).toBe('hidden content');
  });

  it('rolls back original content if installing the restored entries fails', async () => {
    const body = await archive();
    const rename = fs.promises.rename.bind(fs.promises);
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === path.join(content, 'posts')) throw new Error('simulated install failure');
      return rename(from, to);
    });
    await expect(adapter().restore(1, body)).rejects.toThrow('simulated install failure');
    expect(fs.readdirSync(content)).toEqual(['old.md']);
    expect(fs.readFileSync(path.join(content, 'old.md'), 'utf8')).toBe('old content');
  });

  it('keeps current content intact when staging runs out of disk space', async () => {
    const body = await archive();
    vi.spyOn(fs.promises, 'cp').mockRejectedValue(Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
    await expect(adapter().restore(1, body)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(fs.readdirSync(content)).toEqual(['old.md']);
    expect(fs.readFileSync(path.join(content, 'old.md'), 'utf8')).toBe('old content');
  });

  it('retains recovery files if rollback also fails', async () => {
    const body = await archive();
    const rename = fs.promises.rename.bind(fs.promises);
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if ([path.join(content, 'posts'), path.join(content, 'old.md')].includes(String(to))) {
        throw new Error('simulated write failure');
      }
      return rename(from, to);
    });
    await expect(adapter().restore(1, body)).rejects.toThrow('recovery files retained');
    const retained = fs.readdirSync(content);
    expect(retained).toHaveLength(1);
    expect(fs.readFileSync(path.join(content, retained[0], 'previous', 'old.md'), 'utf8')).toBe('old content');
  });
});
