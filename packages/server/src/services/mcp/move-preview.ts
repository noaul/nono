import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { FolderRecord, LinkRecord } from '../repository.js';
import type { SpaceContext } from '../space.service.js';
import { BookmarkToolError } from './bookmark-access.js';

const previewLifetime = 5 * 60_000;
const id = z.number().int().positive().max(2_147_483_647);
const fingerprint = z.string().regex(/^[\w-]{43}$/);
const previewSchema = z.strictObject({
  targetFolderId: id,
  target: fingerprint,
  expiresAt: z.number().int(),
  items: z.array(z.strictObject({
    id, fromFolderId: id, version: fingerprint, content: fingerprint, sortOrder: z.number().int(),
  })).min(1).max(10),
});
type Preview = z.infer<typeof previewSchema>;
type Binding = SpaceContext & { id: string };

function signature(secret: string, binding: Binding, body: string) {
  return createHmac('sha256', secret)
    .update(JSON.stringify(['nono.mcp.move.v1', binding.userId, binding.spaceId, binding.id, body]))
    .digest();
}

export function signMove(secret: string, binding: Binding, preview: Omit<Preview, 'expiresAt'>) {
  const expiresAt = Date.now() + previewLifetime;
  const body = Buffer.from(JSON.stringify({ ...preview, expiresAt })).toString('base64url');
  return { previewToken: `${body}.${signature(secret, binding, body).toString('base64url')}`, expiresAt: new Date(expiresAt).toISOString() };
}

export function verifyMove(secret: string, binding: Binding, token: string): Preview {
  const invalid = () => new BookmarkToolError('INVALID_PREVIEW', 'Request a fresh move preview in this space.');
  const [body, mac, ...extra] = token.split('.');
  if (!body || !mac || extra.length || !/^[\w-]+$/.test(body) || !/^[\w-]{43}$/.test(mac)) throw invalid();
  const expected = signature(secret, binding, body);
  if (!timingSafeEqual(Buffer.from(expected.toString('base64url')), Buffer.from(mac))) throw invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  const preview = previewSchema.safeParse(parsed);
  if (!preview.success || preview.data.expiresAt <= Date.now()) throw invalid();
  return preview.data;
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url');
}

export function folderVersion(trail: FolderRecord[]) {
  return digest(trail.map((folder) => [folder.id, folder.name, folder.visibility ?? null]));
}

export function moveItem(link: LinkRecord, trail: FolderRecord[]) {
  const content = digest([link.name, link.url, link.description ?? null, link.tags ?? [], link.icon ?? null]);
  return {
    id: link.id,
    fromFolderId: link.folderId,
    content,
    version: digest([content, folderVersion(trail), link.sortOrder, new Date(link.updatedAt).getTime()]),
  };
}
