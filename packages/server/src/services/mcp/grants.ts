import type { McpGrant } from '../../generated/prisma/client.js';
import type { AppServices } from '../../types.js';
import { computeAccess } from '../access-policy.service.js';
import { MemoryRepository } from '../repository.js';

type Credential = 'codeHash' | 'accessHash' | 'refreshHash';
export type Grant = McpGrant;

export function grantStore({ prisma, repo }: AppServices) {
  const memory = repo instanceof MemoryRepository ? new Map<string, Grant>() : null;
  return {
    async save(data: Grant) {
      if (memory) return memory.set(data.id, data);
      await prisma.mcpGrant.deleteMany({ where: { userId: data.userId, expiresAt: { lte: new Date() } } });
      return prisma.mcpGrant.create({ data });
    },
    async lookup(key: Credential, hash: string): Promise<Grant | null> {
      if (memory) return [...memory.values()].find(row => row[key] === hash) ?? null;
      return prisma.mcpGrant.findFirst({ where: { [key]: hash } });
    },
    async exchange(row: Grant, key: Credential, patch: Partial<Grant>) {
      // Consume the code or refresh token once, including across processes.
      if (memory) {
        if (!row[key] || memory.get(row.id)?.[key] !== row[key]) return false;
        memory.set(row.id, { ...row, ...patch });
        return true;
      }
      const result = await prisma.mcpGrant.updateMany({
        where: { id: row.id, [key]: row[key], expiresAt: { gt: new Date() } }, data: patch,
      });
      return result.count === 1;
    },
    async list(userId: number) {
      if (memory) return [...memory.values()].filter(row => row.userId === userId && row.expiresAt > new Date());
      return prisma.mcpGrant.findMany({ where: { userId, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } });
    },
    async remove(userId: number, id: string) {
      if (memory) {
        if (memory.get(id)?.userId === userId) memory.delete(id);
      } else await prisma.mcpGrant.deleteMany({ where: { userId, id } });
    },
  };
}

export const bookmarkScopes = ['bookmarks:read', 'bookmarks:write', 'bookmarks:organize'] as const;

type Access = Pick<Grant, 'userId' | 'scopes'> & ({ allSpaces: true } | Pick<Grant, 'allSpaces' | 'spaceId'>);

export async function entitled({ repo }: AppServices, grant: Access) {
  const user = await repo.findUserById(grant.userId);
  if (!user || user.status === 'disabled') return null;
  const space = grant.allSpaces ? await repo.getSpace(user.id)
    : 'spaceId' in grant ? await repo.getSpace({ userId: user.id, spaceId: grant.spaceId }) : null;
  if (!space || space.archivedAt || space.userId !== user.id) return null;
  const { permissions } = computeAccess(user, await repo.getAccessPolicy());
  if (!permissions['mcp:access'].allowed || !permissions['bookmarks:read'].allowed ||
    (grant.scopes.some(scope => scope !== 'bookmarks:read') && !permissions['bookmarks:write'].allowed)) return null;
  return { user, spaceId: space.id };
}
