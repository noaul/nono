import { defineStore } from 'pinia';
import { apiRequest, jsonBody } from '@/api/client';
import { setActiveSpaceId, SPACE_INVALID_EVENT } from '@/api/spaceContext';
import type { Space, SpaceListPayload } from '@/api/types';

const TAB_SPACE_PREFIX = 'nono:tab-space:';

function readTabSpace(userId: number | null): number | null {
  if (!userId || typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(`${TAB_SPACE_PREFIX}${userId}`);
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeTabSpace(userId: number | null, spaceId: number | null) {
  if (!userId || typeof window === 'undefined') return;
  try {
    const key = `${TAB_SPACE_PREFIX}${userId}`;
    if (spaceId) window.sessionStorage.setItem(key, String(spaceId));
    else window.sessionStorage.removeItem(key);
  } catch {
    // Session storage can be unavailable in private browsing modes.
  }
}

let loadSeq = 0;

export const useSpacesStore = defineStore('spaces', {
  state: () => ({
    items: [] as Space[],
    defaultSpaceId: null as number | null,
    activeSpaceId: null as number | null,
    ownerUserId: null as number | null,
    loaded: false,
    loading: false,
    error: '',
    staleNotice: false,
    switchEpoch: 0,
  }),
  getters: {
    activeSpaces: (state) => state.items.filter((space) => !space.archived),
    archivedSpaces: (state) => state.items.filter((space) => space.archived),
    activeSpace(state): Space | null {
      return state.items.find((space) => space.id === state.activeSpaceId && !space.archived) || null;
    },
  },
  actions: {
    reset() {
      loadSeq += 1;
      this.items = [];
      this.defaultSpaceId = null;
      this.activeSpaceId = null;
      this.ownerUserId = null;
      this.loaded = false;
      this.loading = false;
      this.error = '';
      this.staleNotice = false;
      this.switchEpoch += 1;
      setActiveSpaceId(null);
    },
    markStale(spaceId?: number) {
      if (spaceId !== undefined && this.activeSpaceId !== spaceId) return;
      this.staleNotice = true;
      this.activeSpaceId = null;
      this.switchEpoch += 1;
      setActiveSpaceId(null);
      writeTabSpace(this.ownerUserId, null);
    },
    selectSpace(spaceId: number) {
      const target = this.items.find((space) => space.id === spaceId && !space.archived);
      if (!target) {
        this.markStale(spaceId);
        return false;
      }
      const changed = this.activeSpaceId !== target.id;
      this.activeSpaceId = target.id;
      this.staleNotice = false;
      if (changed) this.switchEpoch += 1;
      setActiveSpaceId(target.id);
      writeTabSpace(this.ownerUserId, target.id);
      return true;
    },
    async load(userId: number | null = null, force = false, requestedId?: number) {
      if (this.ownerUserId !== null && this.ownerUserId !== userId) {
        this.reset();
        this.ownerUserId = userId;
      } else if (this.loaded && !force) {
        return this.items;
      }
      const seq = ++loadSeq;
      this.loading = true;
      this.error = '';
      try {
        const result = await apiRequest<SpaceListPayload>('/api/admin/spaces');
        if (seq !== loadSeq) return this.items;
        this.items = Array.isArray(result?.items) ? result.items : [];
        this.defaultSpaceId = result?.defaultSpaceId ?? this.items.find((item) => item.isDefault)?.id ?? null;
        this.loaded = true;
        this.ownerUserId = userId;

        // Validate deep links against this account before any space-scoped view mounts.
        const stored = requestedId ?? this.activeSpaceId ?? (this.staleNotice ? -1 : readTabSpace(userId));
        if (stored !== null) {
          const match = this.items.find((space) => space.id === stored && !space.archived);
          if (match) {
            const changed = this.activeSpaceId !== match.id;
            this.activeSpaceId = match.id;
            this.staleNotice = false;
            if (changed) this.switchEpoch += 1;
            setActiveSpaceId(match.id);
            writeTabSpace(userId, match.id);
          } else {
            // Do not silently redirect writes to default when the chosen space became unavailable.
            this.activeSpaceId = null;
            this.staleNotice = true;
            setActiveSpaceId(null);
            writeTabSpace(userId, null);
          }
        } else {
          const fallback = this.items.find((space) => space.id === this.defaultSpaceId && !space.archived)
            || this.items.find((space) => !space.archived)
            || null;
          this.activeSpaceId = fallback?.id ?? null;
          this.staleNotice = false;
          setActiveSpaceId(this.activeSpaceId);
          writeTabSpace(userId, this.activeSpaceId);
        }
        return this.items;
      } catch (event) {
        if (seq === loadSeq) {
          this.error = event instanceof Error ? event.message : 'Failed to load spaces';
        }
        throw event;
      } finally {
        if (seq === loadSeq) this.loading = false;
      }
    },
    async createSpace(input: { name: string; slug?: string }) {
      const payload = input.slug?.trim() ? { name: input.name.trim(), slug: input.slug.trim().toLowerCase() } : { name: input.name.trim() };
      const created = await apiRequest<Space>('/api/admin/spaces', {
        method: 'POST',
        body: jsonBody(payload),
      });
      this.items = [...this.items, created];
      return created;
    },
    async updateSpace(
      id: number,
      patch: {
        name?: string;
        visibility?: 'private' | 'public';
        listed?: boolean;
        archived?: boolean;
        makeDefault?: boolean;
        makeHome?: boolean;
      },
    ) {
      const updated = await apiRequest<Space>(`/api/admin/spaces/${id}`, {
        method: 'PATCH',
        body: jsonBody(patch),
      });
      this.items = this.items.map((item) => {
        if (item.id === updated.id) return updated;
        return {
          ...item,
          ...(patch.makeDefault ? { isDefault: false } : {}),
          ...(patch.makeHome ? { isHome: false } : {}),
        };
      });
      if (updated.isDefault) this.defaultSpaceId = updated.id;
      if (updated.archived && this.activeSpaceId === updated.id) {
        this.markStale(updated.id);
      }
      return updated;
    },
  },
});

if (typeof window !== 'undefined') {
  window.addEventListener(SPACE_INVALID_EVENT, (event) => {
    const detail = (event as CustomEvent<{ spaceId?: number }>).detail;
    try {
      useSpacesStore().markStale(detail?.spaceId);
    } catch {
      // Pinia may not be active in isolated utility tests.
    }
  });
}
