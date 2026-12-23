<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Bookmark, LockKeyhole } from '@lucide/vue';
import { apiRequest, jsonBody } from '@/api/client';
import { useAuthStore } from '@/stores/auth';
import { useI18n } from '@/composables/useI18n';

const auth = useAuthStore();
const router = useRouter();
const { locale } = useI18n();
const tr = (zh: string, en: string) => (locale.value === 'zh' ? zh : en);
const params = Object.fromEntries(new URLSearchParams(location.search));
const options = ref<{ id: number; name: string; archived: boolean; isDefault: boolean }[]>([]);
const info = ref<{ client: string; scopes: string[]; username: string }>();
const selected = ref(0);
const allowed = ref(['bookmarks:read']);
const busy = ref(false);
const error = ref('');

function label(scope: string) {
  if (scope === 'bookmarks:read') return tr('查看和搜索书签、文件夹与标签', 'Read and search bookmarks, folders and tags');
  if (scope === 'bookmarks:write') return tr('收藏新网址，每次最多 10 条', 'Save up to 10 URLs at a time');
  return tr('新建文件夹，编辑、标记和移动书签', 'Create folders, edit, tag and move bookmarks');
}

onMounted(async () => {
  try {
    if (!auth.loaded) await auth.loadSession();
    if (!auth.authenticated) {
      await router.replace({ path: '/login', query: { next: location.pathname + location.search } });
      return;
    }
    info.value = await apiRequest('/api/mcp/consent' + location.search);
    const list = await apiRequest<{ items: typeof options.value }>('/api/admin/spaces');
    options.value = list.items.filter((s) => !s.archived);
    selected.value = options.value.find((s) => s.isDefault)?.id || options.value[0]?.id || 0;
  } catch {
    error.value = tr('无法确认请求，请从应用重新发起授权。', 'Invalid request. Restart authorization in the client.');
  }
});

async function respond(approve: boolean) {
  if (busy.value || !selected.value) return;
  busy.value = true;
  try {
    const { redirect } = await apiRequest<{ redirect: string }>('/api/mcp/consent', {
      method: 'POST',
      body: jsonBody({ params, spaceId: selected.value, allowed: approve ? allowed.value : [] }),
    });
    location.replace(redirect);
  } catch {
    busy.value = false;
    error.value = tr('授权失败，请检查账户权限与空间状态。', 'Authorization failed. Check your permissions and space.');
  }
}
</script>

<template>
  <main class="auth-page">
    <article class="auth-card consent-card">
      <header class="auth-header">
        <div class="auth-brand-mark" aria-hidden="true">
          <Bookmark :size="22" />
        </div>
        <h1>{{ info ? `${tr('连接到', 'Connect to')} ${info.client}` : 'NoNo MCP' }}</h1>
        <p v-if="info" class="auth-subtitle">{{ tr('当前账户', 'Account') }} · {{ info.username }}</p>
      </header>

      <p v-if="error" class="error" role="alert">{{ error }}</p>

      <template v-if="info && options.length">
        <div class="field">
          <label for="space">{{ tr('允许访问的空间', 'Space to share') }}</label>
          <select id="space" v-model="selected">
            <option v-for="space in options" :key="space.id" :value="space.id">{{ space.name }}</option>
          </select>
        </div>

        <div class="consent-permissions">
          <label v-for="scope in info.scopes" :key="scope" class="consent-permission">
            <input v-model="allowed" type="checkbox" :value="scope" :disabled="scope === 'bookmarks:read'" />
            <span>{{ label(scope) }}</span>
          </label>
        </div>

        <p class="consent-note">
          <LockKeyhole :size="16" aria-hidden="true" />
          <span>{{ tr('包含私密书签，不含加密文件夹。可随时在账户设置中撤销。', 'Includes private bookmarks. Password-protected folders are excluded. Revoke access in account settings.') }}</span>
        </p>

        <footer class="consent-actions">
          <button class="button secondary" type="button" :disabled="busy" @click="respond(false)">
            {{ tr('取消', 'Cancel') }}
          </button>
          <button class="button" type="button" :disabled="busy" @click="respond(true)">
            {{ tr('允许访问', 'Allow access') }}
          </button>
        </footer>
      </template>

      <p v-else-if="!error" class="consent-loading">{{ tr('正在确认连接…', 'Checking connection…') }}</p>
    </article>
  </main>
</template>

<style scoped>
.consent-card {
  max-width: 448px;
}

.consent-permissions {
  display: grid;
  gap: 8px;
}

.consent-permission {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text);
  cursor: pointer;
  display: flex;
  font-size: 13px;
  gap: 10px;
  line-height: 1.45;
  min-height: 44px;
  padding: 9px 12px;
  transition: border-color var(--ui-dur-fast) var(--ui-ease);
}

.consent-permission:hover {
  border-color: var(--ui-border-strong);
}

.consent-permission input {
  accent-color: var(--ui-accent);
  flex: 0 0 auto;
  height: 17px;
  width: 17px;
}

.consent-note {
  align-items: flex-start;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text-muted);
  display: flex;
  font-size: 12.5px;
  gap: 9px;
  line-height: 1.5;
  margin: 0;
  padding: 10px 12px;
}

.consent-note svg {
  color: var(--ui-accent);
  flex: 0 0 auto;
  margin-top: 1px;
}

.consent-actions {
  border-top: 1px solid var(--ui-border);
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  margin-top: 2px;
  padding-top: 16px;
}

.consent-loading {
  color: var(--ui-text-muted);
  font-size: 13px;
  margin: 0;
  text-align: center;
}
</style>
