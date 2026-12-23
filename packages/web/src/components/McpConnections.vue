<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { Check, Copy, Link2, Unplug } from '@lucide/vue';
import { apiRequest } from '@/api/client';
import { useI18n } from '@/composables/useI18n';

type Connection = { id: string; client: string; spaceId: number; scopes: string[]; expiresAt: string };
const { locale } = useI18n();
const tr = (zh: string, en: string) => (locale.value === 'zh' ? zh : en);
const address = ref(location.origin + '/mcp');
const items = ref<Connection[]>([]);
const spaces = ref<Record<number, string>>({});
const message = ref('');
const copied = ref(false);
const confirm = ref('');

onMounted(async () => {
  try {
    const result = await apiRequest<{ resource?: string; items?: Connection[] }>('/api/mcp/connections');
    if (result?.resource) address.value = result.resource;
    items.value = Array.isArray(result?.items) ? result.items : [];
    if (items.value.length) {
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
    <p class="mcp-description">
      {{ tr('在支持远程 MCP 的应用中填写此地址，选择 OAuth 登录。每个连接只授权一个空间，切换网页空间不会改变授权。', 'Add this URL in a remote MCP client and choose OAuth. Each connection stays linked to one space.') }}
    </p>
    <div class="mcp-endpoint-row">
      <code>{{ address }}</code>
      <button class="button secondary compact" type="button" @click="copy">
        <Check v-if="copied" :size="14" /><Copy v-else :size="14" />
        {{ copied ? tr('已复制', 'Copied') : tr('复制地址', 'Copy URL') }}
      </button>
    </div>
    <div v-if="items.length" class="mcp-list">
      <article v-for="item in items" :key="item.id" class="mcp-item-row">
        <span class="mcp-item-icon"><Link2 :size="16" /></span>
        <div class="mcp-item-main">
          <strong>{{ item.client }} · {{ spaces[item.spaceId] || '#' + item.spaceId }}</strong>
          <small>{{ item.scopes.map(scopeLabel).join(' · ') }}</small>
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
</template>

<style scoped>
.mcp-description {
  color: var(--ui-text-muted);
  font-size: 12.5px;
  line-height: 1.55;
  margin: 0;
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
</style>
