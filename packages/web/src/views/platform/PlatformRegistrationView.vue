<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import {
  Check,
  Copy,
  ExternalLink,
  Mail,
  Plus,
  RefreshCw,
  Save,
  Shield,
  ShieldCheck,
  Ticket,
  Trash2,
  UserPlus,
} from '@lucide/vue';
import { apiRequest, jsonBody } from '@/api/client';
import type { AdminConfig, RegistrationInvite, RegistrationPolicySummary } from '@/api/types';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import EmptyState from '@/components/admin/EmptyState.vue';
import { useAuthStore } from '@/stores/auth';
import { useConfirm } from '@/composables/useConfirm';
import { useI18n } from '@/composables/useI18n';
import { formatShanghaiDateTime } from '@/utils/dateTime';

const { t, locale } = useI18n();
const auth = useAuthStore();
const confirmApi = useConfirm();

const allowRegistration = ref(false);
const policyLoaded = ref(false);
const policyDirty = ref(false);
const policy = reactive({
  inviteOnly: false,
  verifyEmail: false,
  turnstile: false,
  smtpConfigured: false,
  relayConfigured: false,
  relayFrom: '',
  widgetConfigured: false,
  widgetSiteKey: '',
});

const showSmtpForm = ref(false);
const clearSmtp = ref(false);
const smtpDraft = reactive({
  host: '',
  port: 587 as 465 | 587,
  user: '',
  from: '',
  password: '',
});

const showTurnstileForm = ref(false);
const clearTurnstile = ref(false);
const turnstileDraft = reactive({
  siteKey: '',
  secret: '',
});

const invites = ref<RegistrationInvite[]>([]);
const invitesLoading = ref(false);
const inviteForm = reactive({ email: '', days: 7 });
const creatingInvite = ref(false);
const createdInviteCode = ref('');
const copiedInvite = ref(false);

const loaded = ref(false);
const busy = ref(false);
const error = ref('');
const message = ref('');

const smtpDraftFilled = computed(() => Boolean(
  smtpDraft.host.trim() && smtpDraft.user.trim() && smtpDraft.from.trim() && smtpDraft.password,
));
const turnstileDraftFilled = computed(() => Boolean(
  turnstileDraft.siteKey.trim() && turnstileDraft.secret.trim(),
));
const hasMailChannel = computed(() => (
  policy.relayConfigured || (!clearSmtp.value && policy.smtpConfigured) || smtpDraftFilled.value
));
const hasTurnstileKeys = computed(() => (
  (!clearTurnstile.value && policy.widgetConfigured) || turnstileDraftFilled.value
));

function applyPolicySummary(summary: RegistrationPolicySummary | undefined) {
  if (!summary) return;
  policyLoaded.value = true;
  policy.inviteOnly = Boolean(summary.inviteOnly);
  policy.verifyEmail = Boolean(summary.verifyEmail);
  policy.turnstile = Boolean(summary.turnstile);
  policy.smtpConfigured = Boolean(summary.smtpConfigured);
  policy.relayConfigured = Boolean(summary.relayConfigured);
  policy.relayFrom = summary.relayFrom || '';
  policy.widgetConfigured = Boolean(summary.widgetConfigured);
  policy.widgetSiteKey = summary.widgetSiteKey || '';
  if (summary.widgetSiteKey && !turnstileDraft.siteKey) {
    turnstileDraft.siteKey = summary.widgetSiteKey;
  }
  auth.registration = {
    inviteOnly: policy.inviteOnly,
    verifyEmail: policy.verifyEmail,
    ...(policy.turnstile && policy.widgetSiteKey ? { turnstileSiteKey: policy.widgetSiteKey } : {}),
  };
}

function resetCredentialDrafts() {
  clearSmtp.value = false;
  clearTurnstile.value = false;
  smtpDraft.host = '';
  smtpDraft.port = 587;
  smtpDraft.user = '';
  smtpDraft.from = '';
  smtpDraft.password = '';
  turnstileDraft.siteKey = policy.widgetSiteKey || '';
  turnstileDraft.secret = '';
  showSmtpForm.value = false;
  showTurnstileForm.value = false;
}

function markPolicyDirty() {
  policyDirty.value = true;
}

function toggleClearSmtp() {
  clearSmtp.value = !clearSmtp.value;
  if (clearSmtp.value) showSmtpForm.value = false;
  policyDirty.value = true;
}

function toggleClearTurnstile() {
  clearTurnstile.value = !clearTurnstile.value;
  if (clearTurnstile.value) showTurnstileForm.value = false;
  policyDirty.value = true;
}

function onTurnstileSwitchChange() {
  markPolicyDirty();
  if (policy.turnstile && !hasTurnstileKeys.value) {
    showTurnstileForm.value = true;
  }
}

function onVerifyEmailSwitchChange() {
  markPolicyDirty();
  if (policy.verifyEmail && !hasMailChannel.value) {
    showSmtpForm.value = true;
  }
}

async function loadInvites() {
  invitesLoading.value = true;
  try {
    const list = await apiRequest<RegistrationInvite[]>('/api/admin/registration-invites');
    if (Array.isArray(list)) invites.value = list;
  } catch {
    // Non-fatal when loading config in minimal environments.
  } finally {
    invitesLoading.value = false;
  }
}

async function load() {
  busy.value = true;
  error.value = '';
  try {
    const config = await apiRequest<AdminConfig>('/api/admin/config');
    allowRegistration.value = Boolean(config.allowRegistration);
    auth.allowRegistration = allowRegistration.value;
    auth.registrationOpen = Boolean(!auth.setupRequired && allowRegistration.value);
    applyPolicySummary(config.registrationPolicy);
    policyDirty.value = false;
    loaded.value = true;
    void loadInvites();
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('users.loadFailed');
  } finally {
    busy.value = false;
  }
}

async function save() {
  if (!loaded.value || busy.value || !auth.isPlatformOwner) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    const payload: Record<string, unknown> = { allowRegistration: allowRegistration.value };
    const shouldIncludePolicy = policyDirty.value || clearSmtp.value || clearTurnstile.value || smtpDraftFilled.value || turnstileDraftFilled.value;
    if (shouldIncludePolicy) {
      const nextPolicy: Record<string, unknown> = {
        inviteOnly: policy.inviteOnly,
        verifyEmail: policy.verifyEmail,
        turnstile: policy.turnstile,
      };
      if (clearSmtp.value) {
        nextPolicy.smtp = null;
      } else if (smtpDraftFilled.value) {
        nextPolicy.smtp = {
          host: smtpDraft.host.trim(),
          port: smtpDraft.port,
          user: smtpDraft.user.trim(),
          from: smtpDraft.from.trim(),
          password: smtpDraft.password,
        };
      }
      if (clearTurnstile.value) {
        nextPolicy.widget = null;
      } else if (turnstileDraftFilled.value) {
        nextPolicy.widget = {
          siteKey: turnstileDraft.siteKey.trim(),
          secret: turnstileDraft.secret.trim(),
        };
      }
      payload.registrationPolicy = nextPolicy;
    }

    const updated = await apiRequest<AdminConfig>('/api/admin/config', {
      method: 'PUT',
      body: jsonBody(payload),
    });
    allowRegistration.value = Boolean(updated.allowRegistration);
    auth.allowRegistration = allowRegistration.value;
    auth.registrationOpen = Boolean(!auth.setupRequired && allowRegistration.value);
    applyPolicySummary(updated.registrationPolicy);
    policyDirty.value = false;
    resetCredentialDrafts();
    message.value = t('platform.policySaved');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

async function createInvite() {
  if (creatingInvite.value || !auth.isPlatformOwner) return;
  creatingInvite.value = true;
  error.value = '';
  message.value = '';
  copiedInvite.value = false;
  try {
    const body: { days: number; email?: string } = { days: inviteForm.days };
    if (inviteForm.email.trim()) body.email = inviteForm.email.trim();
    const created = await apiRequest<RegistrationInvite>('/api/admin/registration-invites', {
      method: 'POST',
      body: jsonBody(body),
    });
    createdInviteCode.value = created.code || '';
    const { code: _code, ...row } = created;
    invites.value = [row, ...invites.value];
    inviteForm.email = '';
    message.value = t('signup.inviteCreated');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    creatingInvite.value = false;
  }
}

async function copyInviteCode() {
  if (!createdInviteCode.value) return;
  try {
    await navigator.clipboard.writeText(createdInviteCode.value);
    copiedInvite.value = true;
    message.value = t('signup.inviteCopied');
  } catch {
    error.value = t('common.saveFailed');
  }
}

function inviteStatus(item: RegistrationInvite): 'used' | 'revoked' | 'expired' | 'available' {
  if (item.usedAt) return 'used';
  if (item.revokedAt) return 'revoked';
  if (Date.parse(item.expiresAt) <= Date.now()) return 'expired';
  return 'available';
}

function inviteStatusLabel(status: ReturnType<typeof inviteStatus>) {
  if (status === 'used') return t('signup.inviteStatusUsed');
  if (status === 'revoked') return t('signup.inviteStatusRevoked');
  if (status === 'expired') return t('signup.inviteStatusExpired');
  return t('signup.inviteStatusAvailable');
}

async function revokeInvite(item: RegistrationInvite) {
  if (busy.value || !auth.isPlatformOwner) return;
  const ok = await confirmApi.confirm({
    title: t('signup.inviteRevokeTitle'),
    message: t('signup.inviteRevokeConfirm'),
    confirmText: t('signup.inviteRevoke'),
    tone: 'danger',
  });
  if (!ok) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    await apiRequest(`/api/admin/registration-invites/${item.id}`, { method: 'DELETE' });
    invites.value = invites.value.map((entry) => (
      entry.id === item.id ? { ...entry, revokedAt: new Date().toISOString() } : entry
    ));
    message.value = t('signup.inviteRevoked');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

function formatDate(value: string) {
  return formatShanghaiDateTime(value, locale.value === 'en' ? 'en-US' : 'zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="admin-page-stack" data-testid="platform-registration-page">
    <AdminStateBanner v-if="error" :message="error" tone="error" />
    <AdminStateBanner v-if="message" :message="message" tone="success" />

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><UserPlus :size="18" /> {{ t('platform.titleRegistration') }}</h2>
        <a class="button secondary compact" href="/register" target="_blank" rel="noreferrer">
          <ExternalLink :size="14" /> {{ t('platform.openRegisterPage') }}
        </a>
      </header>

      <button v-if="!loaded" class="button secondary" type="button" :disabled="busy" @click="void load()">
        {{ busy ? t('common.loading') : t('common.retry') }}
      </button>

      <form v-else class="registration-policy-form" data-testid="registration-form" @submit.prevent="save">
        <div class="status-strip">
          <span>{{ t('platform.registrationStatusLabel') }}</span>
          <div class="status-pills">
            <strong class="status-pill" :class="allowRegistration ? 'is-on' : 'is-off'" data-testid="registration-status-badge">
              {{ allowRegistration ? t('platform.registrationOpen') : t('platform.registrationClosed') }}
            </strong>
            <span v-if="policy.inviteOnly" class="status-pill is-accent">{{ t('signup.badgeInviteOnly') }}</span>
            <span v-if="policy.verifyEmail" class="status-pill is-accent">{{ t('signup.badgeVerifyEmail') }}</span>
            <span v-if="policy.turnstile" class="status-pill is-accent">{{ t('signup.badgeTurnstile') }}</span>
          </div>
        </div>

        <div class="policy-switch-grid">
          <label class="switch-row">
            <input v-model="allowRegistration" data-testid="allow-registration" type="checkbox" :disabled="busy || !auth.isPlatformOwner" />
            <span>
              <strong>{{ t('users.allowRegistration') }}</strong>
              <small>{{ t('users.registrationHint') }}</small>
            </span>
          </label>

          <label class="switch-row">
            <input
              v-model="policy.inviteOnly"
              data-testid="policy-invite-only"
              type="checkbox"
              :disabled="busy || !auth.isPlatformOwner"
              @change="markPolicyDirty"
            />
            <span>
              <strong>{{ t('signup.inviteOnlyLabel') }}</strong>
              <small>{{ t('signup.inviteOnlyHint') }}</small>
            </span>
          </label>

          <label class="switch-row">
            <input
              v-model="policy.verifyEmail"
              data-testid="policy-verify-email"
              type="checkbox"
              :disabled="busy || !auth.isPlatformOwner"
              @change="onVerifyEmailSwitchChange"
            />
            <span>
              <strong>{{ t('signup.verifyEmailLabel') }}</strong>
              <small>{{ t('signup.verifyEmailHint') }}</small>
            </span>
          </label>

          <label class="switch-row">
            <input
              v-model="policy.turnstile"
              data-testid="policy-turnstile"
              type="checkbox"
              :disabled="busy || !auth.isPlatformOwner"
              @change="onTurnstileSwitchChange"
            />
            <span>
              <strong>{{ t('signup.turnstileLabel') }}</strong>
              <small>{{ t('signup.turnstileHint') }}</small>
            </span>
          </label>
        </div>

        <div class="policy-subpanel" data-testid="mail-delivery-panel">
          <header class="policy-subpanel-head">
            <div class="policy-subpanel-title">
              <strong><Mail :size="15" /> {{ t('signup.deliveryTitle') }}</strong>
              <span v-if="policy.smtpConfigured && !clearSmtp" class="status-pill is-on">{{ t('signup.smtpConfigured') }}</span>
              <span v-else-if="policy.relayConfigured" class="status-pill is-on">
                {{ policy.relayFrom ? t('signup.relayReadyFrom', { from: policy.relayFrom }) : t('signup.relayReady') }}
              </span>
              <span v-else class="status-pill is-off">{{ t('signup.smtpNotConfigured') }}</span>
              <span v-if="clearSmtp" class="status-pill is-warn">{{ t('signup.smtpClearPending') }}</span>
            </div>
            <div v-if="auth.isPlatformOwner" class="admin-section-actions">
              <button
                class="button secondary compact"
                data-testid="toggle-smtp-form"
                type="button"
                :disabled="busy"
                @click="showSmtpForm = !showSmtpForm; if (showSmtpForm) clearSmtp = false"
              >
                {{ showSmtpForm ? t('signup.smtpHideToggle') : t('signup.smtpEditToggle') }}
              </button>
              <button
                v-if="policy.smtpConfigured"
                class="button danger compact"
                data-testid="clear-smtp-btn"
                type="button"
                :disabled="busy"
                @click="toggleClearSmtp"
              >
                {{ clearSmtp ? t('common.cancel') : t('signup.smtpClear') }}
              </button>
            </div>
          </header>

          <div v-if="showSmtpForm" class="policy-subpanel-body">
            <div class="admin-settings-grid">
              <label class="field">
                <span>{{ t('signup.smtpHost') }}</span>
                <input v-model="smtpDraft.host" data-testid="smtp-host" placeholder="smtp.example.com" :disabled="busy" />
              </label>
              <label class="field">
                <span>{{ t('signup.smtpPort') }}</span>
                <select v-model.number="smtpDraft.port" data-testid="smtp-port" :disabled="busy">
                  <option :value="587">587 (STARTTLS)</option>
                  <option :value="465">465 (SMTPS)</option>
                </select>
              </label>
              <label class="field">
                <span>{{ t('signup.smtpUser') }}</span>
                <input v-model="smtpDraft.user" data-testid="smtp-user" autocomplete="off" :disabled="busy" />
              </label>
              <label class="field">
                <span>{{ t('signup.smtpFrom') }}</span>
                <input v-model="smtpDraft.from" data-testid="smtp-from" type="email" placeholder="noreply@example.com" :disabled="busy" />
              </label>
              <label class="field wide">
                <span>{{ t('signup.smtpPassword') }}</span>
                <input
                  v-model="smtpDraft.password"
                  data-testid="smtp-password"
                  type="password"
                  autocomplete="new-password"
                  :placeholder="t('signup.smtpPasswordPlaceholder')"
                  :disabled="busy"
                />
              </label>
            </div>
            <small class="policy-hint">{{ t('signup.smtpHint') }}</small>
          </div>
        </div>

        <div class="policy-subpanel" data-testid="turnstile-config-panel">
          <header class="policy-subpanel-head">
            <div class="policy-subpanel-title">
              <strong><Shield :size="15" /> {{ t('signup.turnstileTitle') }}</strong>
              <span v-if="policy.widgetConfigured && !clearTurnstile" class="status-pill is-on">
                {{ t('signup.turnstileConfigured') }}<template v-if="policy.widgetSiteKey"> · {{ policy.widgetSiteKey }}</template>
              </span>
              <span v-else class="status-pill is-off">{{ t('signup.turnstileNotConfigured') }}</span>
              <span v-if="clearTurnstile" class="status-pill is-warn">{{ t('signup.turnstileClearPending') }}</span>
            </div>
            <div v-if="auth.isPlatformOwner" class="admin-section-actions">
              <button
                class="button secondary compact"
                data-testid="toggle-turnstile-form"
                type="button"
                :disabled="busy"
                @click="showTurnstileForm = !showTurnstileForm; if (showTurnstileForm) clearTurnstile = false"
              >
                {{ showTurnstileForm ? t('common.cancel') : t('common.edit') }}
              </button>
              <button
                v-if="policy.widgetConfigured"
                class="button danger compact"
                data-testid="clear-turnstile-btn"
                type="button"
                :disabled="busy"
                @click="toggleClearTurnstile"
              >
                {{ clearTurnstile ? t('common.cancel') : t('signup.turnstileClear') }}
              </button>
            </div>
          </header>

          <div v-if="showTurnstileForm" class="policy-subpanel-body">
            <div class="admin-settings-grid">
              <label class="field">
                <span>{{ t('signup.turnstileSiteKey') }}</span>
                <input v-model="turnstileDraft.siteKey" data-testid="turnstile-site-key" autocomplete="off" spellcheck="false" :disabled="busy" />
              </label>
              <label class="field">
                <span>{{ t('signup.turnstileSecret') }}</span>
                <input
                  v-model="turnstileDraft.secret"
                  data-testid="turnstile-secret"
                  type="password"
                  autocomplete="new-password"
                  :placeholder="t('signup.turnstileSecretPlaceholder')"
                  :disabled="busy"
                />
              </label>
            </div>
            <small class="policy-hint">{{ t('signup.turnstileConfigHint') }}</small>
          </div>
        </div>

        <div class="admin-section-actions">
          <button class="button" data-testid="save-registration" type="submit" :disabled="busy || !auth.isPlatformOwner">
            <Save :size="16" /> {{ busy ? t('common.saving') : t('common.save') }}
          </button>
        </div>
      </form>
    </section>

    <section class="admin-card admin-section" data-testid="registration-invites-card">
      <header class="admin-section-head">
        <h2><Ticket :size="18" /> {{ t('signup.invitesTitle') }}</h2>
        <button
          class="icon-button compact"
          type="button"
          :title="t('dashboard.refresh')"
          :aria-label="t('dashboard.refresh')"
          :disabled="invitesLoading"
          @click="void loadInvites()"
        >
          <RefreshCw :size="14" />
        </button>
      </header>

      <form v-if="auth.isPlatformOwner" class="invite-create-form" data-testid="create-invite-form" @submit.prevent="createInvite">
        <label class="field">
          <span>{{ t('signup.inviteEmailLabel') }}</span>
          <input
            v-model="inviteForm.email"
            data-testid="invite-email-input"
            type="email"
            :placeholder="t('signup.inviteEmailPlaceholder')"
            :disabled="creatingInvite"
          />
        </label>
        <label class="field">
          <span>{{ t('signup.inviteDaysLabel') }}</span>
          <select v-model.number="inviteForm.days" data-testid="invite-days-select" :disabled="creatingInvite">
            <option :value="1">{{ t('signup.inviteDaysOption', { days: 1 }) }}</option>
            <option :value="3">{{ t('signup.inviteDaysOption', { days: 3 }) }}</option>
            <option :value="7">{{ t('signup.inviteDaysOption', { days: 7 }) }}</option>
            <option :value="14">{{ t('signup.inviteDaysOption', { days: 14 }) }}</option>
            <option :value="30">{{ t('signup.inviteDaysOption', { days: 30 }) }}</option>
          </select>
        </label>
        <button class="button invite-create-btn" data-testid="create-invite-btn" type="submit" :disabled="creatingInvite">
          <Plus :size="16" /> {{ creatingInvite ? t('common.saving') : t('signup.inviteCreate') }}
        </button>
      </form>

      <div v-if="createdInviteCode" class="created-invite-banner" data-testid="created-invite-banner" role="status">
        <div class="created-invite-copy">
          <strong>{{ t('signup.inviteCreated') }}</strong>
          <code data-testid="created-invite-code">{{ createdInviteCode }}</code>
        </div>
        <button class="button secondary compact" data-testid="copy-invite-code" type="button" @click="copyInviteCode">
          <Check v-if="copiedInvite" :size="14" /><Copy v-else :size="14" />
          {{ copiedInvite ? t('tokens.copied') : t('signup.inviteCopy') }}
        </button>
      </div>

      <EmptyState v-if="!invitesLoading && !invites.length" :title="t('signup.inviteEmpty')" description="" />

      <div v-else-if="invites.length" class="admin-table mobile-card-table invites-table">
        <div class="admin-table-head">
          <span>{{ t('signup.inviteColEmail') }}</span>
          <span>{{ t('signup.inviteColStatus') }}</span>
          <span>{{ t('signup.inviteColExpires') }}</span>
          <span class="col-right">{{ t('signup.inviteColActions') }}</span>
        </div>
        <div v-for="item in invites" :key="item.id" class="admin-table-row" :data-testid="`invite-row-${item.id}`">
          <div :data-label="t('signup.inviteColEmail')">
            <strong>{{ item.email || t('signup.inviteAnyEmail') }}</strong>
            <small class="invite-id-meta">#{{ item.id }}</small>
          </div>
          <span :data-label="t('signup.inviteColStatus')">
            <span class="status-pill" :class="`is-${inviteStatus(item)}`">{{ inviteStatusLabel(inviteStatus(item)) }}</span>
          </span>
          <time class="invite-time" :datetime="item.expiresAt" :data-label="t('signup.inviteColExpires')">
            {{ formatDate(item.expiresAt) }}
          </time>
          <div class="row-actions" :data-label="t('signup.inviteColActions')">
            <button
              v-if="auth.isPlatformOwner && inviteStatus(item) === 'available'"
              class="button danger compact"
              :data-testid="`revoke-invite-${item.id}`"
              type="button"
              :disabled="busy"
              @click="revokeInvite(item)"
            >
              <Trash2 :size="13" /> {{ t('signup.inviteRevoke') }}
            </button>
          </div>
        </div>
      </div>
    </section>

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><ShieldCheck :size="18" /> {{ t('platform.registrationRulesTitle') }}</h2>
      </header>
      <ul class="policy-rules-list">
        <li>{{ t('platform.registrationRuleAddress') }}</li>
        <li>{{ t('platform.registrationRuleRole') }}</li>
        <li>{{ t('signup.ruleVerification') }}</li>
        <li>{{ t('platform.registrationRuleRate') }}</li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.registration-policy-form {
  display: grid;
  gap: 14px;
}

.status-strip {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  display: flex;
  flex-wrap: wrap;
  font-size: 13px;
  gap: 10px;
  justify-content: space-between;
  padding: 10px 14px;
}

.status-pills {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.status-pill {
  align-items: center;
  border-radius: var(--ui-radius-sm);
  display: inline-flex;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.2;
  padding: 3px 9px;
}

.status-pill.is-on,
.status-pill.is-available {
  background: var(--ui-success-soft);
  color: var(--ui-success);
}

.status-pill.is-accent {
  background: var(--ui-accent-soft);
  color: var(--ui-accent);
}

.status-pill.is-warn,
.status-pill.is-expired {
  background: var(--ui-warning-soft);
  color: var(--ui-warning);
}

.status-pill.is-revoked {
  background: var(--ui-danger-soft);
  color: var(--ui-danger);
}

.status-pill.is-off,
.status-pill.is-used {
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  color: var(--ui-text-muted);
}

.policy-switch-grid {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.policy-subpanel {
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  display: grid;
  gap: 12px;
  padding: 12px 14px;
}

.policy-subpanel-head {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  justify-content: space-between;
}

.policy-subpanel-title {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.policy-subpanel-title strong {
  align-items: center;
  display: inline-flex;
  font-size: 13px;
  gap: 6px;
}

.policy-subpanel-body {
  border-top: 1px solid var(--ui-border);
  display: grid;
  gap: 10px;
  padding-top: 12px;
}

.policy-hint {
  color: var(--ui-text-subtle);
  font-size: 12px;
  line-height: 1.45;
}

.invite-create-form {
  align-items: end;
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(200px, 1.4fr) minmax(130px, 0.6fr) auto;
}

.invite-create-btn {
  min-width: 128px;
}

.created-invite-banner {
  align-items: center;
  background: var(--ui-accent-soft);
  border: 1px solid color-mix(in srgb, var(--ui-accent) 28%, transparent);
  border-radius: var(--ui-radius-sm);
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  justify-content: space-between;
  padding: 12px 14px;
}

.created-invite-copy {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.created-invite-copy strong {
  color: var(--ui-text);
  font-size: 12.5px;
}

.created-invite-copy code {
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: 6px;
  color: var(--ui-text);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 13px;
  overflow-wrap: anywhere;
  padding: 6px 10px;
  user-select: all;
}

.invites-table .admin-table-head,
.invites-table .admin-table-row {
  grid-template-columns: minmax(180px, 1.4fr) 104px minmax(160px, 1fr) 108px;
  min-width: 560px;
}

.col-right {
  text-align: right;
}

.invite-id-meta {
  color: var(--ui-text-subtle);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  margin-left: 6px;
}

.invite-time {
  color: var(--ui-text-muted);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.policy-rules-list {
  color: var(--ui-text-muted);
  display: grid;
  font-size: 13px;
  gap: 8px;
  margin: 0;
  padding-left: 18px;
}

@media (max-width: 767px) {
  .policy-switch-grid,
  .invite-create-form {
    grid-template-columns: 1fr;
  }

  .invite-create-btn {
    width: 100%;
  }

  .invites-table .admin-table-row {
    min-width: 0;
  }
}
</style>
