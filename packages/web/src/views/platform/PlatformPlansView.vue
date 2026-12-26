<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { Crown, Save, Users } from '@lucide/vue';
import { apiRequest, jsonBody } from '@/api/client';
import type { AccessPlan, AccessPolicyPayload, ManagedUser, Membership, QuotaKey } from '@/api/types';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import EmptyState from '@/components/admin/EmptyState.vue';
import { useAuthStore } from '@/stores/auth';
import { useI18n } from '@/composables/useI18n';
import { formatShanghaiDateTime } from '@/utils/dateTime';
import {
  BUSINESS_PERMISSION_ITEMS,
  QUOTA_ITEMS,
  fromQuotaDrafts,
  fromRuleDrafts,
  toQuotaDrafts,
  toRuleDrafts,
} from '@/utils/platformPolicy';

const { t, locale } = useI18n();
const auth = useAuthStore();

const hardLimits = ref<Record<QuotaKey, number>>({ spaces: 100, bookmarks: 100_000, folders: 10_000, batch: 10 });
const users = ref<ManagedUser[]>([]);
const loading = ref(true);
const savingTier = ref<Membership | null>(null);
const error = ref('');
const message = ref('');

const plans = reactive({
  standard: { rules: toRuleDrafts({}), quotas: toQuotaDrafts({}) },
  vip: { rules: toRuleDrafts({}), quotas: toQuotaDrafts({}) },
});

const vipMembers = computed(() => users.value.filter((user) => user.membership === 'vip' || user.assignedMembership === 'vip'));

function applyPlan(tier: Membership, plan: AccessPlan) {
  plans[tier].rules = toRuleDrafts(plan.businessRules);
  plans[tier].quotas = toQuotaDrafts(plan.quotaOverrides);
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const [policy, memberList] = await Promise.all([
      apiRequest<AccessPolicyPayload>('/api/admin/permissions'),
      apiRequest<ManagedUser[]>('/api/admin/users'),
    ]);
    hardLimits.value = policy.hardLimits;
    applyPlan('standard', policy.plans.standard);
    applyPlan('vip', policy.plans.vip);
    users.value = memberList;
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.loadFailed');
  } finally {
    loading.value = false;
  }
}

async function savePlan(tier: Membership) {
  if (!auth.isPlatformOwner || savingTier.value) return;
  savingTier.value = tier;
  error.value = '';
  message.value = '';
  try {
    const saved = await apiRequest<AccessPlan>(`/api/admin/permissions/plans/${tier}`, {
      method: 'PUT',
      body: jsonBody({
        businessRules: fromRuleDrafts(plans[tier].rules),
        quotaOverrides: fromQuotaDrafts(plans[tier].quotas),
      }),
    });
    applyPlan(tier, saved);
    message.value = t('platform.planSaved');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    savingTier.value = null;
  }
}

function formatExpiry(value: string | null | undefined) {
  if (!value) return t('account.vipPermanent');
  return formatShanghaiDateTime(value, locale.value === 'en' ? 'en-US' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="admin-page-stack" data-testid="platform-plans-page">
    <AdminStateBanner v-if="error" :message="error" tone="error" />
    <AdminStateBanner v-if="message" :message="message" tone="success" />
    <AdminStateBanner v-if="!auth.isPlatformOwner" :message="t('platform.ownerOnlyHint')" tone="info" />

    <div class="plans-grid">
      <form
        v-for="tier in (['standard', 'vip'] as Membership[])"
        :key="tier"
        class="admin-card admin-section"
        :data-testid="`plan-form-${tier}`"
        @submit.prevent="savePlan(tier)"
      >
        <header class="admin-section-head">
          <h2><Crown :size="17" /> {{ tier === 'vip' ? t('platform.planVipTitle') : t('platform.planStandardTitle') }}</h2>
          <button
            v-if="auth.isPlatformOwner"
            class="button compact"
            :data-testid="`save-plan-${tier}`"
            type="submit"
            :disabled="loading || savingTier !== null"
          >
            <Save :size="15" /> {{ savingTier === tier ? t('common.saving') : t('common.save') }}
          </button>
        </header>

        <div class="plan-fields">
          <label v-for="perm in BUSINESS_PERMISSION_ITEMS" :key="perm.key" class="field">
            <span>{{ t(perm.labelKey) }}</span>
            <select v-model="plans[tier].rules[perm.key]" :data-testid="`plan-${tier}-rule-${perm.key}`" :disabled="!auth.isPlatformOwner || savingTier !== null">
              <option value="">{{ t('platform.ruleInherit') }}</option>
              <option value="allow">{{ t('platform.ruleAllow') }}</option>
              <option value="deny">{{ t('platform.ruleDeny') }}</option>
            </select>
          </label>
        </div>

        <div class="plan-fields">
          <div v-for="quota in QUOTA_ITEMS" :key="quota.key" class="quota-field">
            <label class="field">
              <span>{{ t(quota.labelKey) }}</span>
              <select v-model="plans[tier].quotas[quota.key].mode" :data-testid="`plan-${tier}-quota-mode-${quota.key}`" :disabled="!auth.isPlatformOwner || savingTier !== null">
                <option value="inherit">{{ t('platform.quotaInherit') }}</option>
                <option value="custom">{{ t('platform.quotaCustom') }}</option>
                <option value="unlimited">{{ t('platform.quotaUnlimited') }}</option>
              </select>
            </label>
            <input
              v-if="plans[tier].quotas[quota.key].mode === 'custom'"
              v-model.number="plans[tier].quotas[quota.key].value"
              :data-testid="`plan-${tier}-quota-value-${quota.key}`"
              type="number"
              min="0"
              :max="hardLimits[quota.key]"
              :disabled="!auth.isPlatformOwner || savingTier !== null"
            />
          </div>
        </div>
      </form>
    </div>

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><Users :size="17" /> {{ t('platform.vipMembersTitle') }}</h2>
        <RouterLink class="text-button" to="/admin/users">{{ t('platform.navUsers') }}</RouterLink>
      </header>
      <EmptyState v-if="!loading && !vipMembers.length" :title="t('platform.noVipMembers')" description="" />
      <div v-else class="admin-table mobile-card-table vip-table">
        <div class="admin-table-head">
          <span>{{ t('platform.colUser') }}</span>
          <span>{{ t('platform.colMembership') }}</span>
          <span>{{ t('platform.vipExpiresAt') }}</span>
        </div>
        <div v-for="member in vipMembers" :key="member.id" class="admin-table-row">
          <div :data-label="t('platform.colUser')">
            <strong>{{ member.displayName }}</strong>
            <small class="muted-inline"> @{{ member.username }}</small>
          </div>
          <span :data-label="t('platform.colMembership')">
            {{ member.membership === 'vip' ? t('platform.membershipVip') : t('platform.membershipStandard') }}
          </span>
          <span :data-label="t('platform.vipExpiresAt')">{{ formatExpiry(member.vipExpiresAt) }}</span>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.plans-grid {
  display: grid;
  gap: var(--ui-space-4);
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
}

.plan-fields {
  align-items: start;
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
}

.plan-fields + .plan-fields {
  border-top: 1px solid var(--ui-border);
  padding-top: 12px;
}

.quota-field {
  align-content: start;
  display: grid;
  gap: 6px;
}

.quota-field input {
  font-variant-numeric: tabular-nums;
}

.quota-field small,
.muted-inline {
  color: var(--ui-text-subtle);
  font-size: 11px;
}

.vip-table .admin-table-head,
.vip-table .admin-table-row {
  grid-template-columns: minmax(180px, 1.3fr) 110px minmax(160px, 1fr);
  min-width: 480px;
}

.vip-table .admin-table-row > :last-child {
  color: var(--ui-text-muted);
  font-variant-numeric: tabular-nums;
}

@media (max-width: 767px) {
  .vip-table .admin-table-row {
    min-width: 0;
  }
}
</style>
