import { defaultSite, type Repository, type SiteRecord } from './repository.js';
import type { SpaceRecord } from './space.service.js';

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
