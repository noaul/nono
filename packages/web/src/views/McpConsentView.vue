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
const tr = (zh: string, en: string) => locale.value === 'zh' ? zh : en;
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
    options.value = list.items.filter(s => !s.archived);
    selected.value = options.value.find(s => s.isDefault)?.id || options.value[0]?.id || 0;
  } catch { error.value = tr('无法确认请求，请从应用重新发起授权。', 'Invalid request. Restart authorization in the client.'); }
});
async function respond(approve: boolean) {
  if (busy.value || !selected.value) return;
  busy.value = true;
  try {
    const { redirect } = await apiRequest<{ redirect: string }>('/api/mcp/consent', {
      method: 'POST', body: jsonBody({ params, spaceId: selected.value, allowed: approve ? allowed.value : [] }),
    });
    location.replace(redirect);
  } catch {
    busy.value = false;
    error.value = tr('授权失败，请检查账户权限与空间状态。', 'Authorization failed. Check your permissions and space.');
  }
}
</script>
<template>
  <main class="consent">
    <article>
      <strong class="brand"><Bookmark :size="19" /> NoNo</strong>
      <p v-if="error" role="alert">{{ error }}</p>
      <template v-if="info && options.length">
        <h1>{{ tr('连接到', 'Connect to') }} {{ info.client }}</h1>
        <p>{{ tr('当前账户', 'Account') }} · {{ info.username }}</p>
        <label for="space">{{ tr('允许访问的空间', 'Space to share') }}</label>
        <select id="space" v-model="selected">
          <option v-for="space in options" :key="space.id" :value="space.id">{{ space.name }}</option>
        </select>
        <label v-for="scope in info.scopes" :key="scope" class="permission">
          <input v-model="allowed" type="checkbox" :value="scope" :disabled="scope === 'bookmarks:read'" />
          {{ label(scope) }}
        </label>
        <p class="note"><LockKeyhole :size="16" /> {{ tr('包含私密书签，不含加密文件夹。可随时在账户设置中撤销。', 'Includes private bookmarks. Password-protected folders are excluded. Revoke access in account settings.') }}</p>
        <footer>
          <button :disabled="busy" @click="respond(false)">{{ tr('取消', 'Cancel') }}</button>
          <button :disabled="busy" class="approve" @click="respond(true)">{{ tr('允许访问', 'Allow access') }}</button>
        </footer>
      </template>
      <p v-else-if="!error">{{ tr('正在确认连接…', 'Checking connection…') }}</p>
    </article>
  </main>
</template>
<style scoped>
.consent { min-height:100dvh; display:grid; place-items:center; padding:20px; background:#f2f5f7; color:#172b3e; color-scheme:light }
article { width:min(100%,450px); padding:clamp(20px,5vw,36px); background:white; border-radius:20px; box-shadow:0 16px 60px #1d3c5412 }
.brand,.permission,footer,.note { display:flex; align-items:center; gap:10px }
.brand { color:#16645a }
h1 { font-size:1.55rem; margin:24px 0 4px }
p { margin:6px 0 24px; color:#546677; font-size:.9rem; line-height:1.65 }
label { font-size:.94rem }
select,button { border:1px solid #d2dce4; border-radius:10px; background:white; color:inherit; padding:12px; font:inherit }
select { display:block; width:100%; margin:8px 0 22px }
.permission { margin:16px 0 }
input { width:17px; height:17px; accent-color:#16645a }
.note { font-size:.82rem; margin-top:24px }
.note svg { flex-shrink:0 }
footer { justify-content:flex-end }
button { cursor:pointer; min-width:85px }
.approve { background:#16645a; color:white; border-color:transparent }
</style>
