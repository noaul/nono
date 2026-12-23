<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { Copy, Unplug } from '@lucide/vue';
import { apiRequest } from '@/api/client';
import { useI18n } from '@/composables/useI18n';

type Connection = { id: string; client: string; spaceId: number; scopes: string[]; expiresAt: string };
const { locale } = useI18n();
const tr = (zh: string, en: string) => locale.value === 'zh' ? zh : en;
const address = ref(location.origin + '/mcp');
const items = ref<Connection[]>([]);
const spaces = ref<Record<number, string>>({});
const message = ref('');
const confirm = ref('');
onMounted(async () => {
  try {
    const result = await apiRequest<{ resource: string; items: Connection[] }>('/api/mcp/connections');
    address.value = result.resource;
    items.value = result.items;
    if (items.value.length) {
      const list = await apiRequest<{ items: { id: number; name: string }[] }>('/api/admin/spaces');
      spaces.value = Object.fromEntries(list.items.map(s => [s.id, s.name]));
    }
  } catch { message.value = tr('无法载入连接', 'Could not load connections'); }
});
async function copy() {
  try {
    await navigator.clipboard.writeText(address.value);
    message.value = tr('已复制地址', 'Address copied');
  } catch { message.value = tr('请手动复制地址', 'Copy the address manually'); }
}
async function revoke(id: string) {
  if (confirm.value !== id) { confirm.value = id; return; }
  try {
    await apiRequest('/api/mcp/connections/' + id, { method: 'DELETE' });
    items.value = items.value.filter(item => item.id !== id);
    message.value = tr('已断开连接', 'Disconnected');
  } catch { message.value = tr('撤销失败，请重试', 'Could not revoke. Try again.'); }
}
</script>

<template>
  <section class="admin-section mcp-connections">
    <header class="admin-section-head">
      <h3><Unplug :size="16" /> {{ tr('书签 MCP 连接', 'Bookmark MCP connections') }}</h3>
    </header>
    <p>{{ tr('在支持远程 MCP 的应用中填写此地址，选择 OAuth 登录。每个连接只授权一个空间，切换网页空间不会改变授权。', 'Add this URL in a remote MCP client and choose OAuth. Each connection stays linked to one space.') }}</p>
    <div class="connection-row">
      <code>{{ address }}</code>
      <button type="button" @click="copy"><Copy :size="15" /> {{ tr('复制地址', 'Copy URL') }}</button>
    </div>
    <div v-for="item in items" :key="item.id" class="connection-row">
      <div><strong>{{ item.client }} · {{ spaces[item.spaceId] || '#' + item.spaceId }}</strong>
        <p>{{ item.scopes.map(s => s.endsWith('organize') ? tr('整理', 'Organize') : s.endsWith('write') ? tr('收藏', 'Save') : tr('读取', 'Read')).join(' · ') }}</p>
      </div>
      <button type="button" @click="revoke(item.id)" @blur="confirm = ''">{{ confirm === item.id ? tr('确认撤销', 'Confirm') : tr('撤销', 'Revoke') }}</button>
    </div>
    <small role="status">{{ message }}</small>
  </section>
</template>
<style scoped>
.mcp-connections p { margin: 4px 0; font-size: .88rem; opacity: .8; line-height: 1.65 }
.connection-row { display:flex; align-items:center; gap:12px; justify-content:space-between; flex-wrap:wrap; padding:12px 0 }
.connection-row code { user-select:all; overflow-wrap:anywhere }
.connection-row button { display:inline-flex; align-items:center; gap:6px; padding:8px 12px; background:transparent; border:1px solid #94a3b866; border-radius:8px; color:inherit; cursor:pointer }
</style>
