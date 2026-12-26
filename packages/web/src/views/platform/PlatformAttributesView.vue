<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { Pencil, Plus, Save, SlidersHorizontal, Trash2, X } from '@lucide/vue';
import { apiRequest, jsonBody } from '@/api/client';
import type { AccessPolicyPayload, AttributeDefinition, AttributeType } from '@/api/types';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import EmptyState from '@/components/admin/EmptyState.vue';
import { useAuthStore } from '@/stores/auth';
import { useConfirm } from '@/composables/useConfirm';
import { useI18n } from '@/composables/useI18n';
import { isValidPolicyKey } from '@/utils/platformPolicy';

const { t } = useI18n();
const auth = useAuthStore();
const confirmApi = useConfirm();

const attributes = ref<AttributeDefinition[]>([]);
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const message = ref('');

const editor = reactive({
  editingKey: null as string | null,
  key: '',
  label: '',
  type: 'text' as AttributeType,
  optionsText: '',
});

const typeOptions = computed(() => [
  { value: 'text' as AttributeType, label: t('platform.typeText') },
  { value: 'number' as AttributeType, label: t('platform.typeNumber') },
  { value: 'date' as AttributeType, label: t('platform.typeDate') },
  { value: 'boolean' as AttributeType, label: t('platform.typeBoolean') },
  { value: 'enum' as AttributeType, label: t('platform.typeEnum') },
]);

function typeLabel(type: AttributeType) {
  return typeOptions.value.find((item) => item.value === type)?.label || type;
}

function parseEnumOptions(raw: string) {
  return [...new Set(raw.split(/[\n,]/).map((item) => item.trim()).filter(Boolean))];
}

function resetEditor() {
  editor.editingKey = null;
  editor.key = '';
  editor.label = '';
  editor.type = 'text';
  editor.optionsText = '';
}

function editAttribute(attr: AttributeDefinition) {
  editor.editingKey = attr.key;
  editor.key = attr.key;
  editor.label = attr.label;
  editor.type = attr.type;
  editor.optionsText = (attr.options || []).join(', ');
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const policy = await apiRequest<AccessPolicyPayload>('/api/admin/permissions');
    attributes.value = policy.attributes;
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.loadFailed');
  } finally {
    loading.value = false;
  }
}

async function saveAttribute() {
  if (!auth.isPlatformOwner || busy.value) return;
  const key = editor.key.trim();
  const label = editor.label.trim();
  if (!isValidPolicyKey(key) || !label) return;
  const options = editor.type === 'enum' ? parseEnumOptions(editor.optionsText) : undefined;
  if (editor.type === 'enum' && (!options || !options.length)) return;

  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    const payload = editor.type === 'enum' ? { label, type: editor.type, options } : { label, type: editor.type };
    const saved = await apiRequest<AttributeDefinition>(`/api/admin/permissions/attributes/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: jsonBody(payload),
    });
    attributes.value = [...attributes.value.filter((item) => item.key !== saved.key), saved];
    message.value = t('platform.attributeSaved');
    resetEditor();
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

async function removeAttribute(attr: AttributeDefinition) {
  if (!auth.isPlatformOwner || busy.value) return;
  const ok = await confirmApi.confirm({
    title: t('common.delete'),
    message: t('platform.deleteAttributeConfirm', { label: attr.label, key: attr.key }),
    confirmText: t('common.delete'),
    tone: 'danger',
  });
  if (!ok) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    await apiRequest(`/api/admin/permissions/attributes/${encodeURIComponent(attr.key)}`, { method: 'DELETE' });
    attributes.value = attributes.value.filter((item) => item.key !== attr.key);
    if (editor.editingKey === attr.key) resetEditor();
    message.value = t('platform.attributeDeleted');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="admin-page-stack" data-testid="platform-attributes-page">
    <AdminStateBanner v-if="error" :message="error" tone="error" />
    <AdminStateBanner v-if="message" :message="message" tone="success" />
    <AdminStateBanner v-if="!auth.isPlatformOwner" :message="t('platform.ownerOnlyHint')" tone="info" />

    <section v-if="auth.isPlatformOwner" class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><Plus :size="17" /> {{ editor.editingKey ? editor.editingKey : t('platform.createAttribute') }}</h2>
        <button v-if="editor.editingKey" class="button secondary compact" type="button" @click="resetEditor">
          <X :size="15" /> {{ t('common.cancel') }}
        </button>
      </header>
      <form class="attribute-editor-form" data-testid="attribute-form" @submit.prevent="saveAttribute">
        <div class="admin-settings-grid">
          <label class="field">
            <span>{{ t('platform.attributeKey') }}</span>
            <input
              v-model="editor.key"
              data-testid="attribute-key"
              :disabled="busy || Boolean(editor.editingKey)"
              placeholder="department"
              maxlength="64"
              required
            />
          </label>
          <label class="field">
            <span>{{ t('platform.attributeLabel') }}</span>
            <input v-model="editor.label" data-testid="attribute-label" :disabled="busy" maxlength="80" required />
          </label>
          <label class="field">
            <span>{{ t('platform.attributeType') }}</span>
            <select v-model="editor.type" data-testid="attribute-type" :disabled="busy">
              <option v-for="option in typeOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
            </select>
          </label>
          <label v-if="editor.type === 'enum'" class="field wide">
            <span>{{ t('platform.attributeOptions') }}</span>
            <input v-model="editor.optionsText" data-testid="attribute-options" :disabled="busy" placeholder="alpha, beta, ga" required />
          </label>
        </div>
        <div class="admin-section-actions">
          <button
            class="button"
            data-testid="save-attribute"
            type="submit"
            :disabled="busy || !isValidPolicyKey(editor.key) || !editor.label.trim() || (editor.type === 'enum' && !parseEnumOptions(editor.optionsText).length)"
          >
            <Save :size="16" /> {{ t('common.save') }}
          </button>
        </div>
      </form>
    </section>

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><SlidersHorizontal :size="17" /> {{ t('platform.titleAttributes') }}</h2>
      </header>

      <EmptyState v-if="!loading && !attributes.length" :title="t('platform.noAttributesDefined')" description="" />

      <div v-else class="admin-table mobile-card-table attr-table">
        <div class="admin-table-head">
          <span>{{ t('platform.attributeKey') }}</span>
          <span>{{ t('platform.attributeLabel') }}</span>
          <span>{{ t('platform.attributeType') }}</span>
          <span class="col-right">{{ t('platform.colActions') }}</span>
        </div>
        <div v-for="attr in attributes" :key="attr.key" class="admin-table-row" :data-testid="`attribute-row-${attr.key}`">
          <code :data-label="t('platform.attributeKey')">{{ attr.key }}</code>
          <strong :data-label="t('platform.attributeLabel')">{{ attr.label }}</strong>
          <span :data-label="t('platform.attributeType')">
            {{ typeLabel(attr.type) }}
            <small v-if="attr.type === 'enum' && attr.options?.length" class="attr-options">({{ attr.options.join(', ') }})</small>
          </span>
          <div class="row-actions" :data-label="t('platform.colActions')">
            <button v-if="auth.isPlatformOwner" class="icon-button" type="button" :title="t('common.edit')" :aria-label="t('common.edit')" @click="editAttribute(attr)">
              <Pencil :size="15" />
            </button>
            <button v-if="auth.isPlatformOwner" class="icon-button danger" type="button" :data-testid="`delete-attribute-${attr.key}`" :title="t('common.delete')" :aria-label="t('common.delete')" @click="removeAttribute(attr)">
              <Trash2 :size="15" />
            </button>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.attribute-editor-form {
  display: grid;
  gap: 14px;
}

.attr-table .admin-table-head,
.attr-table .admin-table-row {
  grid-template-columns: minmax(130px, 0.9fr) minmax(150px, 1fr) minmax(150px, 1.2fr) 96px;
  min-width: 560px;
}

.attr-table code {
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  justify-self: start;
  padding: 2px 7px;
}

.col-right {
  text-align: right;
}

.attr-options {
  color: var(--ui-text-muted);
  margin-left: 4px;
}

@media (max-width: 767px) {
  .attr-table .admin-table-row {
    min-width: 0;
  }
}
</style>
