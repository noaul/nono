import type { Space } from '@/api/types';

type Address = Pick<Space, 'slug' | 'isDefault'>;

export function spacePath(username: string, space?: Address | null) {
  const base = '/' + encodeURIComponent(username);
  return !space || space.isDefault ? base : base + '/' + encodeURIComponent(space.slug);
}

export function spaceLabel(space: Address & { name: string }) {
  return space.isDefault ? space.name : `${space.name} (/${space.slug})`;
}
