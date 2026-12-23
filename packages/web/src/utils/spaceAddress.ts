import type { Space } from '@/api/types';

type Address = Pick<Space, 'slug' | 'isDefault'> & Partial<Pick<Space, 'shortPath' | 'isHome'>>;

export function spacePath(username: string, space?: Address | null) {
  if (space?.isHome) return '/';
  if (space?.shortPath) return space.shortPath;
  const base = '/' + encodeURIComponent(username);
  return !space || space.isDefault ? base : base + '/' + encodeURIComponent(space.slug);
}

export function spaceLabel(space: Address & { name: string }) {
  return space.isDefault ? space.name : `${space.name} (/${space.slug})`;
}

/** Carry the owner's selection across a document navigation, including noopener tabs. */
export function dashboardPath(path: string, spaceId?: number) {
  return spaceId ? `${path}?spaceId=${spaceId}` : path;
}
