<script setup lang="ts">
import { useI18n } from '@/composables/useI18n';

const { t } = useI18n();
const updatedAt = '2026-08-14';
</script>

<template>
  <main class="privacy-page">
    <article class="privacy-content">
      <header class="privacy-header">
        <a class="privacy-brand" href="/" :aria-label="t('privacy.backHome')">NoNo</a>
        <p class="privacy-kicker">NoNo Smart Bookmark</p>
        <h1>{{ t('privacy.title') }}</h1>
        <p class="privacy-updated">{{ t('privacy.updated', { date: updatedAt }) }}</p>
      </header>

      <section>
        <h2>{{ t('privacy.scopeTitle') }}</h2>
        <p>{{ t('privacy.scopeBody') }}</p>
      </section>

      <section>
        <h2>{{ t('privacy.dataTitle') }}</h2>
        <p>{{ t('privacy.dataBody1') }}</p>
        <p>{{ t('privacy.dataBody2') }}</p>
      </section>

      <section>
        <h2>{{ t('privacy.useTitle') }}</h2>
        <p>{{ t('privacy.useBody1') }}</p>
        <p>{{ t('privacy.useBody2') }}</p>
      </section>

      <section>
        <h2>{{ t('privacy.retentionTitle') }}</h2>
        <p>{{ t('privacy.retentionBody') }}</p>
      </section>

      <section>
        <h2>{{ t('privacy.neverTitle') }}</h2>
        <ul>
          <li>{{ t('privacy.never1') }}</li>
          <li>{{ t('privacy.never2') }}</li>
          <li>{{ t('privacy.never3') }}</li>
        </ul>
      </section>

      <section>
        <h2>{{ t('privacy.updatesTitle') }}</h2>
        <p>{{ t('privacy.updatesBody') }}</p>
      </section>
    </article>
  </main>
</template>

<style scoped>
.privacy-page {
  background-color: var(--ui-canvas);
  background-image:
    radial-gradient(640px circle at 50% -10%, color-mix(in srgb, var(--ui-accent) 10%, transparent), transparent 72%),
    radial-gradient(color-mix(in srgb, var(--ui-border-strong) 48%, transparent) 1px, transparent 1px);
  background-size: 100% 100%, 24px 24px;
  color: var(--ui-text);
  min-height: 100vh;
  padding: 76px 24px 80px;
  transition: background-color 0.24s ease, color 0.24s ease;
}

.privacy-content {
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-lg);
  box-shadow: var(--ui-shadow-md);
  margin: 0 auto;
  max-width: 820px;
  overflow: hidden;
}

.privacy-header,
.privacy-content section {
  padding: 28px 34px;
}

.privacy-header {
  background: var(--ui-surface-sunken);
  border-bottom: 1px solid var(--ui-border);
}

.privacy-brand {
  align-items: center;
  background: var(--ui-accent-soft);
  border: 1px solid color-mix(in srgb, var(--ui-accent) 24%, transparent);
  border-radius: 999px;
  color: var(--ui-accent);
  display: inline-flex;
  font-size: 13px;
  font-weight: 600;
  padding: 4px 12px;
  transition: background-color var(--ui-dur-fast) var(--ui-ease);
}

.privacy-brand:hover,
.privacy-brand:focus-visible {
  background: color-mix(in srgb, var(--ui-accent) 18%, transparent);
}

.privacy-kicker,
.privacy-updated {
  color: var(--ui-text-subtle);
  font-size: 13px;
  margin: 14px 0 0;
}

h1,
h2,
p,
ul {
  margin: 0;
}

h1 {
  font-size: 32px;
  font-weight: 600;
  letter-spacing: 0;
  line-height: 1.2;
  margin-top: 8px;
}

.privacy-content section + section {
  border-top: 1px solid var(--ui-border);
}

h2 {
  font-size: 18px;
  font-weight: 600;
  letter-spacing: 0;
  line-height: 1.35;
}

p,
li {
  color: var(--ui-text-muted);
  font-size: 15px;
  line-height: 1.8;
}

h2 + p,
p + p,
ul {
  margin-top: 12px;
}

ul {
  padding-left: 22px;
}

li + li {
  margin-top: 6px;
}

@media (max-width: 640px) {
  .privacy-page {
    padding: 72px 14px 48px;
  }

  .privacy-header,
  .privacy-content section {
    padding: 24px 20px;
  }

  h1 {
    font-size: 27px;
  }
}
</style>
