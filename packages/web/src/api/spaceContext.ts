/** Fired on window when a space-scoped request fails because the selected space is archived or missing. */
export const SPACE_INVALID_EVENT = 'nono:space-invalid';

let activeSpaceId: number | null = null;

export function getActiveSpaceId(): number | null {
  return activeSpaceId;
}

export function setActiveSpaceId(spaceId: number | null) {
  activeSpaceId = typeof spaceId === 'number' && Number.isInteger(spaceId) && spaceId > 0 ? spaceId : null;
}
