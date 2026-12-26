<script setup lang="ts">
import { spaceLabel } from '@/utils/spaceAddress';
import { computed, onMounted, reactive, ref } from 'vue';
import { startRegistration } from '@simplewebauthn/browser';
import { Check, Copy, Crown, Fingerprint, KeyRound, LogOut, MonitorSmartphone, Plug, Puzzle, Plus, Save, ShieldCheck, Trash2, X } from '@lucide/vue';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import AdminTabs from '@/components/admin/AdminTabs.vue';
import { useAuthStore } from '@/stores/auth';
import { useSpacesStore } from '@/stores/spaces';
import SpaceAccessSettings from '@/components/admin/SpaceAccessSettings.vue';
import McpConnections from '@/components/McpConnections.vue';
import LlmSettings from '@/components/admin/LlmSettings.vue';
import EmptyState from '@/components/admin/EmptyState.vue';
import { apiRequest, jsonBody } from '@/api/client';
import type { ApiToken } from '@/api/types';
import { useConfirm } from '@/composables/useConfirm';
import { useHashTabs } from '@/composables/useHashTabs';
import { useI18n } from '@/composables/useI18n';
import { useModalBehavior } from '@/composables/useModalBehavior';
import { formatShanghaiDateTime } from '@/utils/dateTime';
import { scopesForProfile } from '@/utils/tokenScopes';

const { t, locale } = useI18n();
const auth = useAuthStore();
const spacesStore = useSpacesStore();

const tabs = computed(() => [
  { id: 'security', label: t('account.groupSecurity'), icon: ShieldCheck },
  { id: 'splash', label: t('account.splash'), icon: KeyRound },
  { id: 'mcp', label: 'MCP', icon: Plug },
  { id: 'extension', label: t('account.extension'), icon: Puzzle },
]);
const { active: activeTab, select: selectTab } = useHashTabs(
  computed(() => tabs.value.map(tab => tab.id)),
  { 'api-tokens': 'extension', llm: 'extension', access: 'mcp' },
);

const membershipLabel = computed(() => {
  if (auth.user?.membership === 'vip') {
    return auth.user.vipExpiresAt
      ? t('account.vipUntil', { date: formatDate(auth.user.vipExpiresAt) })
      : t('account.vipPermanent');
  }
  return t('account.standardTier');
});

const personalPath = computed(() => (auth.user?.username ? `/${auth.user.username}` : '/'));

interface PasskeyItem {
  id: string;
  name: string;
  deviceType: string;
  backedUp: boolean;
  lastUsedAt: string | null;
  createdAt: string;
}

interface SessionItem {
  id: string;
  current: boolean;
  userAgent: string;
  ipAddress: string;
  lastSeenAt: string;
  expiresAt: string;
  createdAt: string;
}

const form = reactive({ currentPassword: '', newPassword: '' });
const message = ref('');
const error = ref('');
const passkeyName = ref('');
const passkeys = ref<PasskeyItem[]>([]);
const sessions = ref<SessionItem[]>([]);
const isLoadingSecurity = ref(true);
const isAddingPasskey = ref(false);
const tokens = ref<ApiToken[]>([]);
const linkedTokenId = Number(new URLSearchParams(location.search).get('extensionToken'));
const tokenForm = reactive({ name: 'Chrome extension', scopeProfile: 'extension' as 'extension' | 'full', expiryDays: '' });
const isCreatingToken = ref(false);
const createdToken = ref('');
const tokenDialogOpen = ref(false);
const tokenDialog = ref<HTMLElement | null>(null);
const tokenDialogClose = ref<HTMLButtonElement | null>(null);
const tokenKind = ref<'api' | 'mcp'>('api');
const tokenCopied = ref<'' | 'token' | 'header' | 'error'>('');
const confirmApi = useConfirm();

useModalBehavior({
  open: tokenDialogOpen,
  container: tokenDialog,
  close: closeTokenDialog,
  initialFocus: () => tokenDialogClose.value,
});

function spaceNameById(spaceId: number) {
  const match = spacesStore.items.find(space => space.id === spaceId);
  return match ? spaceLabel(match) : '#' + spaceId;
}

async function loadTokens() {
  try {
    const items = await apiRequest<ApiToken[]>('/api/admin/tokens');
    const linked = items.find(item => item.id === linkedTokenId);
    tokens.value = linked ? [linked, ...items.filter(item => item !== linked)] : items;
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('tokens.loadFailed');
  }
}

async function createToken() {
  if (!tokenForm.name.trim() || isCreatingToken.value) return;
  error.value = '';
  message.value = '';
  isCreatingToken.value = true;
  try {
    const scopes = scopesForProfile(tokenForm.scopeProfile);
    const expiresAt = tokenForm.expiryDays
      ? new Date(Date.now() + Number(tokenForm.expiryDays) * 86_400_000).toISOString()
      : null;
    const token = await apiRequest<ApiToken>('/api/admin/tokens', {
      method: 'POST',
      body: jsonBody({ name: tokenForm.name.trim(), scopes, expiresAt, allSpaces: true }),
    });
    showCreatedToken(token.token, 'api');
    tokens.value = [{ ...token, token: `${token.token.slice(0, 8)}...` }, ...tokens.value];
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('tokens.createFailed');
  } finally {
    isCreatingToken.value = false;
  }
}

function showCreatedToken(token: string, kind: 'api' | 'mcp') {
  tokenKind.value = kind;
  createdToken.value = token;
  tokenCopied.value = '';
  tokenDialogOpen.value = true;
}

async function copyCreatedToken(mode: 'token' | 'header') {
  try {
    const value = createdToken.value;
    await navigator.clipboard.writeText(mode === 'header' ? 'Authorization: Bearer ' + value : value);
    tokenCopied.value = mode;
  } catch {
    tokenCopied.value = 'error';
  }
}

function closeTokenDialog() {
  tokenDialogOpen.value = false;
  createdToken.value = '';
  tokenCopied.value = '';
}

async function enableAllSpaces(token: ApiToken) {
  if (!await confirmApi.confirm({
    title: t('tokens.enableSpaces'), message: t('tokens.confirmSpaces', { name: token.name }),
    confirmText: t('tokens.enableSpaces'),
  })) return;
  try {
    const updated = await apiRequest<ApiToken>(`/api/admin/tokens/${token.id}`, {
      method: 'PATCH', body: jsonBody({ allSpaces: true }),
    });
    tokens.value = tokens.value.map(item => item.id === token.id ? updated : item);
    message.value = t('tokens.spacesEnabled');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('tokens.loadFailed');
  }
}

async function removeToken(token: ApiToken) {
  if (!await confirmApi.confirm({ title: t('tokens.revoke'), message: token.name, confirmText: t('tokens.revoke'), tone: 'danger' })) return;
  try {
    await apiRequest(`/api/admin/tokens/${token.id}`, { method: 'DELETE' });
    tokens.value = tokens.value.filter((item) => item.id !== token.id);
    message.value = t('tokens.revoked');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('tokens.revokeFailed');
  }
}

async function loadSecurity() {
  isLoadingSecurity.value = true;
  try {
    const data = await apiRequest<{ passkeys: PasskeyItem[]; sessions: SessionItem[] }>('/api/admin/account/security');
    passkeys.value = data.passkeys;
    sessions.value = data.sessions;
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('account.securityLoadFailed');
  } finally {
    isLoadingSecurity.value = false;
  }
}

async function addPasskey() {
  const name = passkeyName.value.trim();
  if (!name || isAddingPasskey.value) return;
  error.value = '';
  message.value = '';
  isAddingPasskey.value = true;
  try {
    const registration = await apiRequest<{ options: Parameters<typeof startRegistration>[0]['optionsJSON']; challengeId: string }>('/api/admin/account/passkeys/options', { method: 'POST' });
    const response = await startRegistration({ optionsJSON: registration.options });
    const passkey = await apiRequest<PasskeyItem>('/api/admin/account/passkeys', {
      method: 'POST',
      body: jsonBody({ challengeId: registration.challengeId, name, response }),
    });
    passkeys.value = [passkey, ...passkeys.value.filter((item) => item.id !== passkey.id)];
    passkeyName.value = '';
    message.value = t('account.passkeyAdded');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('account.passkeyAddFailed');
  } finally {
    isAddingPasskey.value = false;
  }
}

async function removePasskey(passkey: PasskeyItem) {
  if (!await confirmApi.confirm({ title: t('account.passkeyDelete'), message: passkey.name, confirmText: t('common.delete'), tone: 'danger' })) return;
  try {
    await apiRequest(`/api/admin/account/passkeys/${encodeURIComponent(passkey.id)}`, { method: 'DELETE' });
    passkeys.value = passkeys.value.filter((item) => item.id !== passkey.id);
    message.value = t('account.passkeyDeleted');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('account.passkeyDeleteFailed');
  }
}

async function revokeSession(session: SessionItem) {
  if (!await confirmApi.confirm({ title: t('account.signOutDevice'), message: session.userAgent || session.ipAddress || t('account.unknownDevice'), confirmText: t('account.signOut'), tone: 'danger' })) return;
  try {
    await apiRequest(`/api/admin/account/sessions/${session.id}`, { method: 'DELETE' });
    sessions.value = sessions.value.filter((item) => item.id !== session.id);
    message.value = t('account.deviceSignedOut');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('account.deviceSignOutFailed');
  }
}

async function revokeOtherSessions() {
  if (!await confirmApi.confirm({ title: t('account.signOutOthers'), message: t('account.keepCurrent'), confirmText: t('account.signOutAll'), tone: 'danger' })) return;
  try {
    await apiRequest('/api/admin/account/sessions/revoke-others', { method: 'POST' });
    sessions.value = sessions.value.filter((item) => item.current);
    message.value = t('account.othersSignedOut');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('account.signOutOthersFailed');
  }
}

function formatDate(value: string | null) {
  if (!value) return t('account.neverUsed');
  return formatShanghaiDateTime(value, locale.value === 'en' ? 'en-US' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
}

async function save() {
  error.value = '';
  message.value = '';
  try {
    await apiRequest('/api/admin/account/password', { method: 'PUT', body: jsonBody(form) });
    form.currentPassword = '';
    form.newPassword = '';
    message.value = t('account.passwordUpdated');
    // The server signs out every other session on a password change; show the device list it left.
    void loadSecurity();
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('account.updateFailed');
  }
}

onMounted(() => {
  void loadSecurity();
  void loadTokens();
});
</script>

<template>
  <div class="admin-page-stack">
    <AdminTabs class="subnav-fallback-tabs" :items="tabs" :active="activeTab" :label="t('admin.navAccount')" @select="selectTab" />

    <AdminStateBanner v-if="message" :message="message" tone="success" />
    <AdminStateBanner v-if="error" :message="error" tone="error" />

    <section v-show="activeTab === 'security'" id="security" class="admin-card admin-card-group" data-testid="account-security-card" role="tabpanel" aria-labelledby="security-tab">
      <header class="admin-card-head">
        <h2><ShieldCheck :size="18" /> {{ t('account.groupSecurity') }}</h2>
      </header>

      <section v-if="auth.user" class="admin-section account-profile-summary" data-testid="account-profile-summary">
        <header class="admin-section-head">
          <h3><Crown :size="16" /> {{ t('account.profileTitle') }}</h3>
        </header>
        <dl class="account-meta-grid">
          <div>
            <dt>{{ t('auth.username') }}</dt>
            <dd>{{ auth.user.username }}</dd>
          </div>
          <div>
            <dt>{{ t('account.personalAddress') }}</dt>
            <dd><a :href="personalPath" target="_blank" rel="noreferrer">{{ personalPath }}</a></dd>
          </div>
          <div>
            <dt>{{ t('account.membershipLabel') }}</dt>
            <dd>{{ membershipLabel }}</dd>
          </div>
        </dl>
      </section>

      <section class="admin-section security-section">
        <header class="admin-section-head">
          <h3><Fingerprint :size="16" /> {{ t('account.passkeys') }}</h3>
        </header>
        <div class="security-add-row">
          <div class="field">
            <label for="passkey-name">{{ t('account.deviceName') }}</label>
            <input id="passkey-name" v-model="passkeyName" data-testid="passkey-name" maxlength="80" :placeholder="t('account.deviceNamePlaceholder')" @keydown.enter.prevent="addPasskey" />
          </div>
          <button class="button" data-testid="add-passkey" type="button" :disabled="!passkeyName.trim() || isAddingPasskey" @click="addPasskey">
            <Plus :size="17" /> {{ isAddingPasskey ? t('account.adding') : t('account.add') }}
          </button>
        </div>
        <div v-if="passkeys.length" class="security-list">
          <article v-for="passkey in passkeys" :key="passkey.id" class="security-row">
            <span class="security-row-icon"><Fingerprint :size="18" /></span>
            <div class="security-row-main">
              <strong>{{ passkey.name }}</strong>
              <small>{{ passkey.backedUp ? t('account.synced') : t('account.thisDeviceOnly') }} · {{ formatDate(passkey.lastUsedAt || passkey.createdAt) }}</small>
            </div>
            <button class="icon-button secondary" type="button" :title="t('account.passkeyDelete')" :aria-label="t('account.passkeyDelete')" @click="removePasskey(passkey)">
              <Trash2 :size="16" />
            </button>
          </article>
        </div>
        <p v-else-if="!isLoadingSecurity" class="security-empty">{{ t('account.noPasskeys') }}</p>
      </section>

      <form id="account-password-form" class="admin-section" @submit.prevent="save">
        <header class="admin-section-head">
          <h3><KeyRound :size="16" /> {{ t('account.loginPassword') }}</h3>
          <button class="button" type="submit"><Save :size="17" /> {{ t('account.changePassword') }}</button>
        </header>
        <div class="admin-settings-grid">
          <div class="field"><label>{{ t('account.currentPassword') }}</label><input v-model="form.currentPassword" type="password" autocomplete="current-password" /></div>
          <div class="field"><label>{{ t('account.newPassword') }}</label><input v-model="form.newPassword" type="password" autocomplete="new-password" /></div>
        </div>
      </form>

      <section class="admin-section security-section" data-testid="login-devices-section">
        <header class="admin-section-head">
          <h3><MonitorSmartphone :size="16" /> {{ t('account.devices') }}</h3>
          <button v-if="sessions.some((session) => !session.current)" class="button secondary compact" type="button" @click="revokeOtherSessions">
            <LogOut :size="16" /> {{ t('account.signOutOthers') }}
          </button>
        </header>
        <div class="security-list">
          <article v-for="session in sessions" :key="session.id" class="security-row">
            <span class="security-row-icon"><MonitorSmartphone :size="18" /></span>
            <div class="security-row-main">
              <strong>{{ session.userAgent || t('account.unknownDevice') }} <span v-if="session.current" class="current-device">{{ t('account.currentDevice') }}</span></strong>
              <small>{{ session.ipAddress || t('account.unknownIp') }} · {{ formatDate(session.lastSeenAt) }}</small>
            </div>
            <button v-if="!session.current" class="icon-button secondary" type="button" :title="t('account.signOutDevice')" :aria-label="t('account.signOutDevice')" @click="revokeSession(session)">
              <LogOut :size="16" />
            </button>
          </article>
        </div>
      </section>
    </section>

    <section v-if="activeTab === 'splash'" id="splash" class="admin-card admin-card-group" role="tabpanel" aria-labelledby="splash-tab">
      <SpaceAccessSettings />
    </section>

    <section v-show="activeTab === 'mcp'" id="mcp" class="admin-card admin-card-group" role="tabpanel" aria-labelledby="mcp-tab">
      <KeepAlive><McpConnections v-if="activeTab === 'mcp'" @issued="showCreatedToken($event, 'mcp')" /></KeepAlive>
    </section>

    <section v-show="activeTab === 'extension'" id="extension" class="admin-card admin-card-group" data-testid="account-access-card" role="tabpanel" aria-labelledby="extension-tab">
      <section id="api-tokens" class="admin-section token-section" data-testid="api-token-section">
        <header class="admin-section-head">
          <h3><KeyRound :size="16" /> API Token · {{ t('account.allSpaces') }}</h3>
        </header>
        <form class="token-create-row" @submit.prevent="createToken">
          <div class="field">
            <label for="token-name">{{ t('tokens.name') }}</label>
            <input id="token-name" v-model="tokenForm.name" data-testid="token-name" maxlength="80" />
          </div>
          <div class="field">
            <label for="token-scope">{{ t('tokens.scope') }}</label>
            <select id="token-scope" v-model="tokenForm.scopeProfile" data-testid="token-scope-profile">
              <option value="extension">{{ t('tokens.scopeExtension') }}</option>
              <option value="full">{{ t('tokens.scopeFull') }}</option>
            </select>
          </div>
          <div class="field">
            <label for="token-expiry">{{ t('tokens.expiryPreset') }}</label>
            <select id="token-expiry" v-model="tokenForm.expiryDays" data-testid="token-expiry-preset">
              <option value="">{{ t('tokens.never') }}</option>
              <option value="7">{{ t('tokens.days', { count: 7 }) }}</option>
              <option value="30">{{ t('tokens.days', { count: 30 }) }}</option>
              <option value="90">{{ t('tokens.days', { count: 90 }) }}</option>
            </select>
          </div>
          <button class="button token-create-button" data-testid="create-api-token" type="button" :disabled="isCreatingToken || !tokenForm.name.trim()" @click="createToken">
            <Plus :size="17" /> {{ isCreatingToken ? t('common.saving') : t('tokens.create') }}
          </button>
        </form>
        <EmptyState v-if="!tokens.length" :title="t('tokens.emptyTitle')" description="" />
        <div v-else class="token-list">
          <article v-for="token in tokens" :key="token.id" class="token-row" :class="{ highlighted: token.id === linkedTokenId }">
            <span class="security-row-icon"><KeyRound :size="17" /></span>
            <div class="security-row-main">
              <strong>{{ token.name }}</strong>
              <small>{{ token.token }}<template v-if="token.allSpaces"> · {{ t('account.allSpaces') }}</template><template v-else-if="token.spaceId"> · {{ spaceNameById(token.spaceId) }}</template> · {{ token.scopes.includes('*') ? t('tokens.scopeFull') : t('tokens.scopeExtension') }} · {{ token.expiresAt ? formatDate(token.expiresAt) : t('tokens.never') }} · <span data-testid="token-last-used">{{ token.lastUsedAt ? t('tokens.lastUsed', { date: formatDate(token.lastUsedAt) }) : t('tokens.neverUsed') }}</span></small>
            </div>
            <button v-if="!token.allSpaces && token.spaceId" class="button secondary compact enable-spaces"
              type="button" @click="enableAllSpaces(token)">{{ t('tokens.enableSpaces') }}</button>
            <button class="icon-button danger revoke-token" type="button" :title="t('tokens.revoke')" :aria-label="t('tokens.revoke')" @click="removeToken(token)"><Trash2 :size="16" /></button>
          </article>
        </div>
      </section>
      <KeepAlive><LlmSettings v-if="activeTab === 'extension'" /></KeepAlive>
    </section>

    <div v-if="tokenDialogOpen" class="token-dialog-backdrop" role="presentation" @mousedown.self="closeTokenDialog">
      <section ref="tokenDialog" class="token-dialog" :data-testid="`created-${tokenKind}-token-modal`" role="dialog" aria-modal="true" :aria-label="t('tokens.oneTimeTitle')" tabindex="-1">
        <header>
          <div><h2>{{ t('tokens.oneTimeTitle') }}</h2><p>{{ t('tokens.oneTimeHint') }}</p></div>
          <button ref="tokenDialogClose" class="icon-button secondary" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="closeTokenDialog"><X :size="17" /></button>
        </header>
        <code>{{ createdToken }}</code>
        <p v-if="tokenKind === 'mcp'">Authorization: Bearer &lt;MCP Token&gt;</p>
        <div class="token-actions">
          <button class="button" :data-testid="`copy-created-${tokenKind}-token`" type="button" @click="copyCreatedToken('token')">
            <Check v-if="tokenCopied === 'token'" :size="17" /><Copy v-else :size="17" />
            {{ tokenCopied === 'token' ? t('tokens.copied') : t('tokens.copy') }}
          </button>
          <button v-if="tokenKind === 'mcp'" class="button secondary" data-testid="copy-mcp-header" type="button" @click="copyCreatedToken('header')">
            <Check v-if="tokenCopied === 'header'" :size="17" /><Copy v-else :size="17" />
            {{ tokenCopied === 'header' ? t('tokens.copied') : t('tokens.copyHeader') }}
          </button>
        </div>
        <p v-if="tokenCopied === 'error'" role="alert">{{ t('tokens.copyFailed') }}</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.account-meta-grid {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  margin: 0;
}

.account-meta-grid > div {
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  display: grid;
  gap: 3px;
  padding: 10px 12px;
  transition: border-color var(--ui-dur-fast) var(--ui-ease);
}

.account-meta-grid > div:hover {
  border-color: var(--ui-border-strong);
}

.account-meta-grid dt {
  color: var(--ui-text-muted);
  font-size: 11px;
}

.account-meta-grid dd {
  color: var(--ui-text);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  margin: 0;
  overflow-wrap: anywhere;
}

.account-meta-grid a {
  color: var(--ui-accent);
  text-decoration: none;
}

.account-meta-grid a:hover {
  text-decoration: underline;
}

.security-add-row {
  align-items: end;
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(220px, 420px) auto;
  margin-bottom: 14px;
}

.security-list {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  overflow: hidden;
}

.security-row {
  align-items: center;
  background: var(--ui-surface);
  display: grid;
  gap: 12px;
  grid-template-columns: 36px minmax(0, 1fr) auto;
  min-height: 58px;
  padding: 9px 12px;
  transition: background-color var(--ui-dur-fast) var(--ui-ease);
}

.security-row:hover {
  background: var(--ui-surface-sunken);
}

.security-row + .security-row {
  border-top: 1px solid var(--ui-border);
}

.security-row-icon {
  align-items: center;
  background: var(--ui-accent-soft);
  border: 1px solid color-mix(in srgb, var(--ui-accent) 22%, transparent);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-accent);
  display: inline-flex;
  height: 34px;
  justify-content: center;
  width: 34px;
}

.security-row-main {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.security-row-main strong,
.security-row-main small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.security-row-main strong {
  color: var(--ui-text);
  font-size: 13.5px;
}

.security-row-main small,
.security-empty {
  color: var(--ui-text-muted);
  font-size: 12px;
}

.security-row-main small {
  font-variant-numeric: tabular-nums;
}

.current-device {
  background: var(--ui-accent-soft);
  border: 1px solid color-mix(in srgb, var(--ui-accent) 28%, transparent);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-accent);
  display: inline-block;
  font-size: 11px;
  font-weight: 600;
  margin-left: 6px;
  padding: 1px 6px;
}

.security-empty {
  margin: 0;
  padding: 8px 0 2px;
}

.token-create-row {
  align-items: end;
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(160px, 1.35fr) repeat(2, minmax(120px, 1fr)) auto;
}

.token-create-button {
  min-height: var(--ui-control-h);
}

.token-list {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  display: grid;
  overflow: hidden;
}

.token-row {
  align-items: center;
  background: var(--ui-surface);
  display: grid;
  gap: 12px;
  grid-template-columns: 36px minmax(0, 1fr) auto;
  min-height: 58px;
  padding: 9px 12px;
  transition: background-color var(--ui-dur-fast) var(--ui-ease);
}

.token-row:hover {
  background: var(--ui-surface-sunken);
}

.token-row.highlighted {
  background: color-mix(in srgb, var(--ui-accent-soft) 65%, var(--ui-surface));
}
.token-row .enable-spaces { grid-column: 2; justify-self: start; }
.token-row .revoke-token { grid-column: 3; grid-row: 1; }

.token-row + .token-row {
  border-top: 1px solid var(--ui-border);
}

.token-dialog-backdrop {
  align-items: center;
  background: rgba(15, 23, 42, 0.5);
  display: flex;
  inset: 0;
  justify-content: center;
  padding: 20px;
  position: fixed;
  z-index: 100;
}

.token-dialog {
  background: var(--ui-surface-raised);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-lg);
  box-shadow: var(--ui-shadow-md);
  display: grid;
  gap: 16px;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  max-width: 560px;
  padding: 20px;
  width: 100%;
}

.token-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.token-actions button {
  flex: 1 0 auto;
}

.token-dialog header {
  align-items: start;
  display: flex;
  gap: 16px;
  justify-content: space-between;
}

.token-dialog h2,
.token-dialog p {
  margin: 0;
}

.token-dialog h2 {
  color: var(--ui-text);
  font-size: 16px;
}

.token-dialog p {
  color: var(--ui-text-muted);
  font-size: 12px;
  margin-top: 5px;
}

.token-dialog code {
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12.5px;
  overflow-wrap: anywhere;
  padding: 12px 13px;
  user-select: all;
}

@media (max-width: 960px) {
  .token-create-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .token-create-button {
    grid-column: 1 / -1;
    justify-self: start;
  }
}

@media (max-width: 640px) {
  .security-add-row {
    grid-template-columns: 1fr;
  }

  .security-add-row .button {
    width: 100%;
  }

  :deep(.admin-tabs) { gap: 0; justify-content: space-between; }
  :deep(.admin-tab) { font-size: 12px; padding-inline: 2px; }
  :deep(.admin-tab svg) { display: none; }

  .token-create-row {
    grid-template-columns: 1fr;
  }

  .token-create-button {
    width: 100%;
  }
}
</style>
