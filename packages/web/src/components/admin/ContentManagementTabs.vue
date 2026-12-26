<script setup lang="ts">
import { ArrowUpDown, Layers, Link2, Trash2 } from '@lucide/vue';
import { computed } from 'vue';
import AdminTabs from '@/components/admin/AdminTabs.vue';
import { useI18n } from '@/composables/useI18n';

defineProps<{ active: 'notabs' | 'links' | 'import' | 'trash' }>();

const { t } = useI18n();

const items = computed(() => [
  { id: 'notabs', to: '/dashboard/notabs', label: t('admin.navNotabs'), icon: Layers },
  { id: 'links', to: '/dashboard/links', label: t('admin.navLinks'), icon: Link2 },
  { id: 'import', to: '/dashboard/import', label: t('admin.navImport'), icon: ArrowUpDown },
  { id: 'trash', to: '/dashboard/trash', label: t('admin.navTrash'), icon: Trash2 },
]);
</script>

<template>
  <AdminTabs class="content-management-tabs subnav-fallback-tabs" :items="items" :active="active" :label="t('admin.navContentManagement')" />
</template>
