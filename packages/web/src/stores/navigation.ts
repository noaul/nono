import { defineStore } from 'pinia';
import { apiRequest } from '@/api/client';
import type { NavigationPayload } from '@/api/types';
import { tNow } from '@/composables/useI18n';

const CACHE_PREFIX = 'nono:navigation:';

function clearLegacyCache(username: string) {
  try {
    localStorage.removeItem(CACHE_PREFIX + username);
  } catch {
    // Storage can be unavailable in privacy modes; the network remains authoritative.
  }
}

function buildNavigationQuery(query: string, spaceSlug: string) {
  const params = new URLSearchParams();
  if (spaceSlug) params.set('space', spaceSlug);
  if (query) params.set('q', query);
  const serialized = params.toString();
  return serialized ? `?${serialized}` : '';
}

let loadSeq = 0;

export const useNavigationStore = defineStore('navigation', {
  state: () => ({
    payload: null as NavigationPayload | null,
    activeKey: '',
    loading: false,
    error: '',
  }),
  actions: {
    clear() {
      loadSeq += 1;
      this.payload = null;
      this.activeKey = '';
      this.loading = false;
      this.error = '';
    },
    updateSite(username: string, site: NavigationPayload['site']) {
      if (!this.payload) return;
      this.payload = {
        ...this.payload,
        site: { ...this.payload.site, ...site },
      };
      clearLegacyCache(username);
    },
    async load(username = 'admin', query = '', preservePayload = false, spaceSlug = '') {
      clearLegacyCache(username);
      const key = `${username}::${spaceSlug}`;
      const switchingTarget = this.activeKey !== '' && this.activeKey !== key;
      const seq = ++loadSeq;
      if (!preservePayload || switchingTarget) {
        this.payload = null;
      }
      this.activeKey = key;
      this.loading = !preservePayload || switchingTarget;
      this.error = '';
      try {
        const suffix = buildNavigationQuery(query, spaceSlug);
        const result = await apiRequest<NavigationPayload>(`/api/navigation/${encodeURIComponent(username)}${suffix}`);
        if (seq !== loadSeq) return this.payload;
        this.payload = result;
        return result;
      } catch (error) {
        if (seq !== loadSeq) return this.payload;
        this.payload = null;
        this.error = error instanceof Error ? error.message : tNow('errors.navigationLoad');
        throw error;
      } finally {
        if (seq === loadSeq) this.loading = false;
      }
    },
    async unlock(username: string, password: string, spaceSlug = '') {
      const suffix = buildNavigationQuery('', spaceSlug);
      const seq = loadSeq;
      const result = await apiRequest<{ unlocked: boolean }>(`/api/navigation/${encodeURIComponent(username)}/unlock${suffix}`, {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      if (!result.unlocked || seq !== loadSeq) return false;
      const next = await this.load(username, '', true, spaceSlug);
      return this.activeKey === username + '::' + spaceSlug && next?.access.unlocked === true;
    },
    async lock(username: string, spaceSlug = '') {
      const seq = loadSeq;
      const suffix = buildNavigationQuery('', spaceSlug);
      await apiRequest('/api/navigation/' + encodeURIComponent(username) + '/lock' + suffix, { method: 'POST' });
      if (seq !== loadSeq || !this.payload) return;
      this.payload = { ...this.payload, spaces: [], folders: [], access: { required: true, unlocked: false } };
    },
  },
});
