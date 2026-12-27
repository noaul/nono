<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { Check, Copy, KeyRound, Link2, Plus, Unplug } from '@lucide/vue';
import { formatShanghaiDateTime } from '@/utils/dateTime';
import { apiRequest, jsonBody } from '@/api/client';
import { useI18n } from '@/composables/useI18n';

type Connection = {
  allSpaces?: boolean;
  id: string;
  client: string;
  redirectTarget?: string;
  spaceId: number;
  scopes: string[];
  expiresAt: string;
};
type DeviceToken = {
  id: string; name: string; suffix: string; scopes: string[]; expiresAt: string | null; lastUsedAt: string | null;
};
const emit = defineEmits<{ issued: [token: string] }>();
const { t, locale } = useI18n();
const tr = (zh: string, en: string) => (locale.value === 'zh' ? zh : en);
const address = ref(location.origin + '/mcp');
const items = ref<Connection[]>([]);
const spaces = ref<Record<number, string>>({});
const message = ref('');
const copied = ref(false);
const confirm = ref('');

const scopes = ['bookmarks:read', 'bookmarks:write', 'bookmarks:organize'];
const selected = ref([...scopes]);
const deviceName = ref('');
const days = ref<number | null>(90);
const tokens = ref<DeviceToken[]>([]);
const loading = ref(true);
const busy = ref(false);
const tokenError = ref('');
const revokeId = ref('');

function date(value: string) {
  return formatShanghaiDateTime(value, locale.value === 'en' ? 'en-US' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
}

async function loadTokens() {
  loading.value = true;
  tokenError.value = '';
  try {
    const result = await apiRequest<{ items: DeviceToken[] }>('/api/mcp/tokens');
    tokens.value = result.items;
  } catch {
    tokenError.value = t('tokens.loadFailed');
  } finally {
    loading.value = false;
  }
}

async function createToken() {
  const name = deviceName.value.trim();
  if (!name || busy.value || loading.value) return;
  busy.value = true;
  tokenError.value = '';
  try {
    const result = await apiRequest<{ item: DeviceToken; token: string }>('/api/mcp/tokens', {
      method: 'POST', body: jsonBody({ name, days: days.value, scopes: selected.value }),
    });
    tokens.value.unshift(result.item);
    deviceName.value = '';
    selected.value = [...scopes];
    days.value = 90;
    emit('issued', result.token);
  } catch {
    tokenError.value = t('tokens.createFailed');
  } finally {
    busy.value = false;
  }
}

async function revokeToken(id: string) {
  if (revokeId.value !== id) {
    revokeId.value = id;
    return;
  }
  busy.value = true;
  tokenError.value = '';
  try {
    await apiRequest('/api/mcp/tokens/' + id, { method: 'DELETE' });
    tokens.value = tokens.value.filter(item => item.id !== id);
  } catch {
    tokenError.value = t('tokens.revokeFailed');
  } finally {
    busy.value = false;
    revokeId.value = '';
  }
}

onMounted(loadTokens);
onMounted(async () => {
  try {
    const result = await apiRequest<{ resource?: string; items?: Connection[] }>('/api/mcp/connections');
    if (result?.resource) address.value = result.resource;
    items.value = Array.isArray(result?.items) ? result.items : [];
    if (items.value.some(item => !item.allSpaces)) {
      const list = await apiRequest<{ items?: { id: number; name: string }[] }>('/api/admin/spaces');
      spaces.value = Object.fromEntries((list?.items || []).map((s) => [s.id, s.name]));
    }
  } catch {
    message.value = tr('无法载入连接', 'Could not load connections');
  }
});

async function copy() {
  try {
    await navigator.clipboard.writeText(address.value);
    copied.value = true;
    message.value = tr('已复制地址', 'Address copied');
    window.setTimeout(() => { copied.value = false; }, 2000);
  } catch {
    message.value = tr('请手动复制地址', 'Copy the address manually');
  }
}

async function revoke(id: string) {
  if (confirm.value !== id) {
    confirm.value = id;
    return;
  }
  try {
    await apiRequest('/api/mcp/connections/' + id, { method: 'DELETE' });
    items.value = items.value.filter((item) => item.id !== id);
    confirm.value = '';
    message.value = tr('已断开连接', 'Disconnected');
  } catch {
    message.value = tr('撤销失败，请重试', 'Could not revoke. Try again.');
  }
}

function scopeLabel(scope: string) {
  if (scope.endsWith('organize')) return tr('整理', 'Organize');
  if (scope.endsWith('write')) return tr('收藏', 'Save');
  return tr('读取', 'Read');
}
</script>

<template>
  <section class="admin-section mcp-connections" data-testid="mcp-connections-section">
    <header class="admin-section-head">
      <h3><Unplug :size="16" /> {{ tr('书签 MCP 连接', 'Bookmark MCP connections') }}</h3>
    </header>
    <div class="mcp-endpoint-row">
      <code>{{ address }}</code>
      <button class="button secondary compact" type="button" @click="copy">
        <Check v-if="copied" :size="14" /><Copy v-else :size="14" />
        {{ copied ? tr('已复制', 'Copied') : tr('复制地址', 'Copy URL') }}
      </button>
    </div>
    <p class="mcp-hint">
      {{ tr('支持 OAuth 2.1（PKCE / 动态注册 / CIMD），可直接接入 ChatGPT、Gemini、Meta Muse、Claude、Cursor、VS Code 等常见 MCP 客户端。', 'Supports OAuth 2.1 (PKCE, DCR, and CIMD) for ChatGPT, Gemini, Meta Muse, Claude, Cursor, VS Code, and other MCP clients.') }}
    </p>
    <h4 v-if="items.length">OAuth</h4>
    <div v-if="items.length" class="mcp-list">
      <article v-for="item in items" :key="item.id" class="mcp-item-row">
        <span class="mcp-item-icon"><Link2 :size="16" /></span>
        <div class="mcp-item-main">
          <strong>{{ item.client }} · {{ item.allSpaces ? tr('所有空间', 'All spaces') : spaces[item.spaceId] || '#' + item.spaceId }}</strong>
          <small>
            {{ item.scopes.map(scopeLabel).join(' · ') }}
            <template v-if="item.redirectTarget"> · {{ item.redirectTarget }}</template>
          </small>
        </div>
        <button
          class="button compact"
          :class="confirm === item.id ? 'danger' : 'secondary'"
          type="button"
          @click="revoke(item.id)"
          @blur="confirm = ''"
        >
          {{ confirm === item.id ? tr('确认撤销', 'Confirm') : tr('撤销', 'Revoke') }}
        </button>
      </article>
    </div>
    <p v-if="message" class="mcp-status" role="status">{{ message }}</p>
  </section>
  <section class="admin-section mcp-tokens">
    <header class="admin-section-head">
      <h3><KeyRound :size="16" /> MCP Token · {{ t('account.allSpaces') }}</h3>
    </header>
    <form class="device-form" @submit.prevent="createToken">
      <div class="field">
        <label for="mcp-device">{{ tr('设备或应用', 'Device or app') }}</label>
        <input id="mcp-device" v-model="deviceName" maxlength="80" placeholder="RikkaHub" required />
      </div>
      <div class="field">
        <label for="mcp-expiry">{{ tr('有效期', 'Expires in') }}</label>
        <select id="mcp-expiry" v-model="days">
          <option v-for="n in [7, 30, 90, 365]" :key="n" :value="n">{{ t('tokens.days', { count: n }) }}</option>
          <option :value="null">{{ t('tokens.never') }}</option>
        </select>
      </div>
      <div class="scope-options" role="group" :aria-label="t('tokens.scope')">
        <label v-for="scope in scopes" :key="scope">
          <input v-model="selected" type="checkbox" :value="scope" :disabled="scope === 'bookmarks:read'" />
          {{ scopeLabel(scope) }}
        </label>
      </div>
      <button class="button" data-testid="create-mcp-token" type="submit" :disabled="busy || loading || !deviceName.trim()">
        <Plus :size="16" /> {{ t('tokens.create') }}
      </button>
    </form>
    <p v-if="loading" class="mcp-status" role="status">{{ t('common.loading') }}</p>
    <div v-if="tokenError" class="error" role="alert">
      {{ tokenError }}
      <button type="button" class="button secondary compact" @click="loadTokens">{{ t('common.retry') }}</button>
    </div>
    <div v-if="tokens.length" class="mcp-list">
      <article v-for="item in tokens" :key="item.id" class="mcp-item-row">
        <span class="mcp-item-icon"><KeyRound :size="16" /></span>
        <div class="mcp-item-main">
          <strong>{{ item.name }} · ••••{{ item.suffix }}</strong>
          <small>{{ item.scopes.map(scopeLabel).join(' · ') }}</small>
          <small>
            {{ item.expiresAt ? tr('到期 ', 'Expires ') + date(item.expiresAt) : t('tokens.never') }} ·
            {{ item.lastUsedAt ? t('tokens.lastUsed', { date: date(item.lastUsedAt) }) : t('tokens.neverUsed') }}
          </small>
        </div>
        <button type="button" class="button compact" :class="revokeId === item.id ? 'danger' : 'secondary'"
          :disabled="busy || loading" @click="revokeToken(item.id)" @blur="revokeId = ''">
          {{ revokeId === item.id ? tr('确认撤销', 'Confirm') : t('tokens.revoke') }}
        </button>
      </article>
    </div>
  </section>
</template>

<style scoped>

.device-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(108px, 0.5fr) auto auto;
  align-items: end;
  gap: 14px;
}

.device-form .field { min-width: 0; }
.mcp-connections h4 { font-size: 13px; margin: 0; }
.scope-options, .scope-options label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}

.scope-options { flex-wrap: wrap; gap: 12px; min-height: 38px; }
.scope-options input { width: 15px; height: 15px; margin: 0; accent-color: var(--ui-accent); }

@media (max-width: 1060px) {
  .device-form { grid-template-columns: minmax(0, 1fr) minmax(124px, auto); }
}

@media (max-width: 600px) {
  .device-form { grid-template-columns: minmax(0, 1fr) 108px; gap: 10px; }
  .scope-options, .device-form button { grid-column: 1 / -1; }
}

.mcp-endpoint-row {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  justify-content: space-between;
  padding: 8px 10px 8px 12px;
}

.mcp-endpoint-row code {
  color: var(--ui-text);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12.5px;
  overflow-wrap: anywhere;
  user-select: all;
}

.mcp-list {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  overflow: hidden;
}

.mcp-item-row {
  align-items: center;
  background: var(--ui-surface);
  display: grid;
  gap: 12px;
  grid-template-columns: 34px minmax(0, 1fr) auto;
  min-height: 56px;
  padding: 9px 11px;
}

.mcp-item-row + .mcp-item-row {
  border-top: 1px solid var(--ui-border);
}

.mcp-item-icon {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-accent);
  display: inline-flex;
  height: 34px;
  justify-content: center;
  width: 34px;
}

.mcp-item-main {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.mcp-item-main strong {
  color: var(--ui-text);
  font-size: 13.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mcp-item-main small {
  color: var(--ui-text-muted);
  font-size: 12px;
}

.mcp-status {
  color: var(--ui-accent);
  font-size: 12px;
  margin: 0;
}

.mcp-hint {
  color: var(--ui-text-muted);
  font-size: 12.5px;
  line-height: 1.5;
  margin: 0;
}
</style>
