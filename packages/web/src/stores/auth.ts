import { defineStore } from 'pinia';
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { apiRequest, jsonBody } from '@/api/client';
import { setActiveSpaceId } from '@/api/spaceContext';
import type { PlatformPermission, RegistrationOptions, SessionPayload, User } from '@/api/types';
import { canClearNativeSession, clearNativeSession } from '@/mobile/shell';

const ALL_PLATFORM_PERMISSIONS: PlatformPermission[] = ['users:read', 'users:manage', 'audit:read'];

function isLegacyUnscopedAdmin(user: User | null) {
  return Boolean(user && user.role === 'admin' && user.status !== 'disabled' && user.isOwner === undefined && user.platformPermissions === undefined);
}

function userHasPlatformPermission(user: User | null, permission?: PlatformPermission): boolean {
  if (!user || user.role !== 'admin' || user.status === 'disabled') return false;
  if (user.isOwner || isLegacyUnscopedAdmin(user)) return true;
  const granted = user.platformPermissions ?? [];
  if (!permission) return granted.length > 0;
  return granted.includes(permission) || (permission === 'users:read' && granted.includes('users:manage'));
}

export const useAuthStore = defineStore('auth', {
  state: () => ({
    user: null as User | null,
    setupRequired: false,
    allowRegistration: false,
    registrationOpen: false,
    registration: { inviteOnly: false, verifyEmail: false } as RegistrationOptions,
    loginMethods: ['password', 'passkey'] as string[],
    loaded: false,
  }),
  getters: {
    authenticated: (state) => Boolean(state.user),
    isAdmin: (state) => state.user?.role === 'admin' && state.user?.status !== 'disabled',
    isOwner: (state) => Boolean(state.user?.isOwner),
    isPlatformOwner: (state) => Boolean(
      state.user && state.user.role === 'admin' && state.user.status !== 'disabled'
      && (state.user.isOwner || isLegacyUnscopedAdmin(state.user)),
    ),
    platformPermissions: (state): PlatformPermission[] => {
      if (!state.user || state.user.role !== 'admin' || state.user.status === 'disabled') return [];
      if (state.user.isOwner || isLegacyUnscopedAdmin(state.user)) return [...ALL_PLATFORM_PERMISSIONS];
      return [...(state.user.platformPermissions ?? [])];
    },
    canAccessPlatform: (state) => userHasPlatformPermission(state.user),
  },
  actions: {
    hasPlatformPermission(permission?: PlatformPermission) {
      return userHasPlatformPermission(this.user, permission);
    },
    async loadSession() {
      const session = await apiRequest<SessionPayload>('/api/auth/session');
      this.user = session.user;
      this.setupRequired = session.setupRequired;
      this.allowRegistration = Boolean(session.allowRegistration);
      this.registration = session.registration ?? { inviteOnly: false, verifyEmail: false };
      this.registrationOpen = Boolean(session.registrationOpen ?? (!session.setupRequired && session.allowRegistration));
      this.loginMethods = Array.isArray(session.loginMethods) && session.loginMethods.length
        ? session.loginMethods
        : ['password', 'passkey'];
      this.loaded = true;
      return session;
    },
    async setup(input: { username: string; email: string; displayName?: string; password: string; bootstrapToken?: string }) {
      const result = await apiRequest<{ user: User }>('/api/auth/setup', { method: 'POST', body: jsonBody(input) });
      this.user = result.user;
      this.setupRequired = false;
      this.registrationOpen = Boolean(this.allowRegistration);
      return result.user;
    },
    async login(input: { username: string; password: string }) {
      const result = await apiRequest<{ user: User }>('/api/auth/login', { method: 'POST', body: jsonBody(input) });
      this.user = result.user;
      return result.user;
    },
    async loginWithPasskey() {
      const authentication = await apiRequest<{ options: PublicKeyCredentialRequestOptionsJSON; challengeId: string }>('/api/auth/passkey/options', { method: 'POST' });
      const { startAuthentication } = await import('@simplewebauthn/browser');
      const response = await startAuthentication({ optionsJSON: authentication.options });
      const result = await apiRequest<{ user: User }>('/api/auth/passkey/login', {
        method: 'POST',
        body: jsonBody({ challengeId: authentication.challengeId, response }),
      });
      this.user = result.user;
      return result.user;
    },
    async register(input: { username: string; email: string; displayName?: string; password: string; emailCode?: string; inviteCode?: string; turnstileToken?: string }) {
      const result = await apiRequest<{ user: User }>('/api/auth/register', { method: 'POST', body: jsonBody(input) });
      return result.user;
    },
    async logout(confirmLocal?: () => Promise<boolean>) {
      try {
        await apiRequest('/api/auth/logout', { method: 'POST' });
      } catch (error) {
        if (!canClearNativeSession()) throw error;
        if (!confirmLocal || !(await confirmLocal())) return false;
      }
      this.user = null;
      setActiveSpaceId(null);
      clearNativeSession();
      return true;
    },
  },
});
