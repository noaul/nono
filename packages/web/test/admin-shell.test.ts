import fs from 'node:fs';
import path from 'node:path';
import { mount, RouterLinkStub } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { reactive } from 'vue';
import { routeLocationKey } from 'vue-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { useAuthStore } from '../src/stores/auth';
import AdminLayout from '../src/components/AdminLayout.vue';
import DashboardLayout from '../src/components/DashboardLayout.vue';
import {
  ADMIN_APPEARANCE_STORAGE_KEY,
  ADMIN_SIDER_DEFAULT_WIDTH,
  useAdminAppearance,
} from '../src/utils/adminAppearance';

/**
 * Contract tests for the DaMail-inspired floating Liquid Glass admin shell:
 * one shell class, three-layer floating desktop layout (icon rail + resizable/collapsible glass
 * sidebar + solid high-readability reading canvas), elevated white/glass active states, and
 * responsive mobile drawer accessibility.
 */

const read = (relative: string) => fs.readFileSync(path.resolve(process.cwd(), relative), 'utf8');
const readAdminCss = () => read('src/styles/admin.css');
const readLayout = () => read('src/components/AdminLayout.vue');

function mountShell(routePath = '/admin') {
  setActivePinia(createPinia());
  useAuthStore().user = { id: 1, username: 'nono', email: 'nono@example.test', displayName: 'NoNo', role: 'admin', isOwner: true };
  return mount(AdminLayout, {
    global: {
      stubs: { RouterLink: RouterLinkStub, RouterView: true, ToastHost: true, ConfirmDialog: true, NotificationBell: true },
      provide: { [routeLocationKey as symbol]: reactive({ path: routePath, meta: {}, query: {}, hash: '' }) },
    },
  });
}

function mountPersonalShell(routePath = '/dashboard') {
  setActivePinia(createPinia());
  useAuthStore().user = { id: 2, username: 'alice', email: 'alice@example.test', displayName: 'Alice', role: 'user' };
  return mount(DashboardLayout, {
    global: {
      stubs: { RouterLink: RouterLinkStub, RouterView: true, ToastHost: true, ConfirmDialog: true, NotificationBell: true },
      provide: { [routeLocationKey as symbol]: reactive({ path: routePath, meta: {}, query: {}, hash: '' }) },
    },
  });
}

describe('admin shell', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    window.localStorage.removeItem(ADMIN_APPEARANCE_STORAGE_KEY);
    useAdminAppearance().reset();
  });

  it('renders exactly one shell class instead of a stack of skins', () => {
    const wrapper = mountShell();
    const shell = wrapper.get('.admin-shell');

    expect(shell.classes()).toEqual(['admin-shell']);
    for (const retired of ['app-workbench', 'glass-workbench', 'admin-glass-enabled', 'figma-admin-shell', 'chatgpt-admin-shell']) {
      expect(wrapper.find(`.${retired}`).exists(), retired).toBe(false);
    }
  });

  it('keeps the rail, sidebar, topbar, stage and nav structure across both shells', () => {
    for (const wrapper of [mountShell(), mountPersonalShell()]) {
      expect(wrapper.find('.workbench-rail').exists()).toBe(true);
      expect(wrapper.find('.workbench-sidebar').exists()).toBe(true);
      expect(wrapper.find('.workbench-topbar').exists()).toBe(true);
      expect(wrapper.find('.workbench-stage').exists()).toBe(true);
      expect(wrapper.find('.rail-scroll').findAll('.rail-item').length).toBeGreaterThan(0);
      expect(wrapper.findAll('.nav-section').length).toBeLessThanOrEqual(1);
      expect(wrapper.find('.operator-card').exists()).toBe(true);
    }
  });

  it('renders a single h1, in the topbar', () => {
    const wrapper = mountShell();
    const headings = wrapper.findAll('h1');

    expect(headings).toHaveLength(1);
    expect(wrapper.find('.page-title h1').exists()).toBe(true);
    expect(wrapper.get('.sidebar-brand').find('h1').exists()).toBe(false);
  });

  it('sets every letter-spacing in the unified admin surface to exactly 0', () => {
    const sources: Array<[string, string]> = [
      ['admin.css', readAdminCss()],
      ['LanguageControl.vue', read('src/components/LanguageControl.vue')],
      ['ColorModeControl.vue', read('src/components/ColorModeControl.vue')],
      ['AdminLayout.vue', readLayout()],
    ];

    const offenders: string[] = [];
    for (const [name, text] of sources) {
      for (const match of text.matchAll(/letter-spacing:\s*([^;]+);/g)) {
        const value = match[1].trim();
        if (value !== '0') offenders.push(`${name}: ${value}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('drives every floating shell dimension from the DaMail v2 contract', () => {
    const css = readAdminCss();

    expect(css).toMatch(/\.workbench-rail \{[\s\S]*?width:\s*var\(--ui-rail-w\)/);
    expect(css).toMatch(/\.workbench-sidebar \{[\s\S]*?width:\s*var\(--ui-sidebar-w\)/);
    expect(css).toMatch(/\.workbench-main \{[\s\S]*?border-radius:\s*var\(--ui-radius-shell\)/);
    expect(css).toMatch(/\.workbench-topbar \{[\s\S]*?min-height:\s*var\(--ui-topbar-h\)/);
    expect(css).toMatch(/\.workbench-topbar \{[\s\S]*?position:\s*sticky/);
    expect(css).toMatch(/\.workbench-stage[\s\S]*?max-width:\s*var\(--ui-content-max\)/);
    expect(css).toMatch(/\.nav-button \{[\s\S]*?height:\s*var\(--ui-control-h\)/);
    expect(css).toContain("@import './design-tokens.css';");
  });

  it('has no leftover skin layers or hard-coded palettes', () => {
    const css = readAdminCss();

    for (const marker of [
      'ChatGPT-inspired', 'Figma-inspired', 'Glassmorphism', 'glass-workbench',
      'chatgpt-admin-shell', 'figma-admin-shell', 'app-workbench', 'glass-surface',
    ]) {
      expect(css, marker).not.toContain(marker);
    }
    const hexes = css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    expect(hexes).toEqual([]);
    expect(css).not.toContain('backdrop-filter: blur(');
    expect(css).not.toContain('linear-gradient(');
  });

  it('turns the sidebar into a drawer below the md breakpoint only', () => {
    const css = readAdminCss();
    const layout = readLayout();

    expect(css).toMatch(/@media \(max-width: 767px\)[\s\S]*?\.workbench-rail \{[\s\S]*?display:\s*none/);
    expect(css).toMatch(/@media \(max-width: 767px\)[\s\S]*?\.workbench-sidebar \{[\s\S]*?transform:\s*translateX\(-100%\)/);
    expect(css).toMatch(/@media \(max-width: 767px\)[\s\S]*?\.mobile-nav-backdrop \{[\s\S]*?display:\s*block/);
    expect(layout).toContain('window.innerWidth >= 768');
  });

  it('gives the mobile drawer dialog semantics, full navigation, and closes on navigation', async () => {
    const wrapper = mountShell('/admin');
    const sidebar = () => wrapper.get('.workbench-sidebar');

    expect(wrapper.get('.admin-shell').attributes('data-has-subnav')).toBe('false');
    expect(sidebar().attributes('role')).toBeUndefined();
    await wrapper.get('.mobile-nav-toggle').trigger('click');

    expect(sidebar().attributes('role')).toBe('dialog');
    expect(sidebar().attributes('aria-modal')).toBe('true');
    expect(sidebar().classes()).toContain('is-mobile-open');
    expect(sidebar().text()).toContain('平台概览');
    expect(sidebar().text()).toContain('用户管理');
    expect(sidebar().text()).toContain('权限与开关');
    expect(sidebar().text()).toContain('审计日志');
    expect(wrapper.find('.mobile-nav-backdrop').exists()).toBe(true);

    await wrapper.get('.mobile-nav-backdrop').trigger('click');
    expect(sidebar().classes()).not.toContain('is-mobile-open');
  });

  it('auto-hides empty secondary sidebar on leaf routes and supports collapsing/resizing on subnav routes', async () => {
    const overview = mountPersonalShell('/dashboard');
    expect(overview.get('.admin-shell').attributes('data-has-subnav')).toBe('false');
    expect(overview.find('[data-testid="toggle-sidebar"]').exists()).toBe(false);
    expect(overview.find('[data-testid="sider-resize-handle"]').exists()).toBe(false);

    const wrapper = mountShell('/admin/users');
    const shell = () => wrapper.get('.admin-shell');

    expect(shell().attributes('data-has-subnav')).toBe('true');
    expect(shell().attributes('data-sider-collapsed')).toBe('false');
    await wrapper.get('[data-testid="toggle-sidebar"]').trigger('click');
    expect(shell().attributes('data-sider-collapsed')).toBe('true');

    await wrapper.get('[data-testid="toggle-sidebar"]').trigger('click');
    expect(shell().attributes('data-sider-collapsed')).toBe('false');

    const handle = wrapper.get('[data-testid="sider-resize-handle"]');
    await handle.trigger('keydown', { key: 'ArrowRight' });
    expect(useAdminAppearance().prefs.siderWidth).toBe(ADMIN_SIDER_DEFAULT_WIDTH + 16);

    await handle.trigger('dblclick');
    expect(useAdminAppearance().prefs.siderWidth).toBe(ADMIN_SIDER_DEFAULT_WIDTH);
  });

  it('exposes the DaMail appearance popover for accent, glass, density, radius and borders', async () => {
    const wrapper = mountShell();
    await wrapper.get('[data-testid="admin-appearance-trigger"]').trigger('click');
    expect(wrapper.find('[data-testid="admin-appearance-popover"]').exists()).toBe(true);

    await wrapper.get('[data-testid="admin-accent-teal"]').trigger('click');
    expect(document.documentElement.dataset.adminAccent).toBe('teal');

    await wrapper.get('[data-testid="admin-glass-off"]').trigger('click');
    expect(document.documentElement.dataset.adminGlass).toBe('off');

    await wrapper.get('[data-testid="admin-density-compact"]').trigger('click');
    expect(document.documentElement.dataset.adminDensity).toBe('compact');

    await wrapper.get('[data-testid="admin-radius-large"]').trigger('click');
    expect(document.documentElement.dataset.adminRadius).toBe('large');

    await wrapper.get('[data-testid="admin-border-strong"]').trigger('click');
    expect(document.documentElement.dataset.adminBorder).toBe('strong');

    await wrapper.get('[data-testid="admin-appearance-reset"]').trigger('click');
    expect(document.documentElement.dataset.adminAccent).toBeUndefined();
    expect(document.documentElement.dataset.adminGlass).toBeUndefined();
    expect(document.documentElement.dataset.adminDensity).toBeUndefined();
    expect(document.documentElement.dataset.adminRadius).toBeUndefined();
    expect(document.documentElement.dataset.adminBorder).toBeUndefined();
  });

  it('never lets the shell scroll sideways', () => {
    const css = readAdminCss();

    expect(css).toMatch(/\.admin-shell \{[\s\S]*?overflow-x:\s*hidden/);
    expect(css).toMatch(/@media \(max-width: 767px\)[\s\S]*?\.mobile-card-table \.admin-table-row \{[\s\S]*?display:\s*grid/);
    expect(css).toContain('content: attr(data-label)');
  });

  it('uses DaMail elevated active nav cards with accent icons', () => {
    const css = readAdminCss();

    expect(css).toMatch(/\.nav-button\.router-link-active[\s\S]*?background:\s*var\(--ui-nav-active\)/);
    expect(css).toMatch(/\.nav-button\.router-link-active[\s\S]*?color:\s*var\(--ui-nav-text-strong\)/);
    expect(css).toMatch(/\.nav-button\.router-link-active[\s\S]*?box-shadow:\s*var\(--ui-nav-active-shadow\)/);
  });

  it('keeps drag performance behaviour', () => {
    const css = readAdminCss();

    expect(css).toContain(".sortable-list[data-dragging='true'] .sortable-admin-row");
    expect(css).toMatch(/sortable-row-dragging[\s\S]*?backdrop-filter:\s*none/);
    expect(css).toMatch(/\.workbench-stage > \* \{[\s\S]*?width:\s*100%/);
  });

  it('respects reduced motion', () => {
    const css = readAdminCss();
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?transition-duration:\s*0\.01ms/);
  });
});
