import { defaultSite, type Repository, type SiteRecord } from './repository.js';
import { isReservedSlug } from '../utils/site-settings.js';
import type { SpaceRecord } from './space.service.js';

// Existing usernames, site aliases and system routes take precedence over owner shortcuts.
export async function ownerShortPaths(repo: Repository, isOwner: boolean, spaces: SpaceRecord[]) {
  const paths = new Map<number, string>();
  if (!isOwner || !spaces.length) return paths;
  const occupied = await repo.occupiedAddresses(spaces.map(space => space.slug));
  for (const space of spaces) {
    if (!isReservedSlug(space.slug) && !occupied.has(space.slug)) paths.set(space.id, '/' + space.slug);
  }
  return paths;
}

export async function spaceSite(repo: Repository, space: SpaceRecord, username: string): Promise<SiteRecord> {
  if (space.ordinal === 1) {
    const legacy = await repo.getSite(space.userId);
    if (legacy) return legacy;
  }
  return {
    ...defaultSite(space.userId, username),
    name: space.name,
    description: '',
    ...space.appearance,
    id: space.id,
    userId: space.userId,
    slug: username,
    createdAt: space.createdAt,
    updatedAt: space.updatedAt,
  };
}

// Sites with a password predate the optional welcome screen.
export function splashEnabled(site: SiteRecord) {
  return Boolean(site.guestAccessEnabled || site.settings?.guestSplashEnabled === true);
}
