import fs from 'node:fs';
import path from 'node:path';
import { mount, RouterLinkStub } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it } from 'vitest';
import FolderCard from '../src/components/FolderCard.vue';
import AdminLayout from '../src/components/AdminLayout.vue';
import { translate } from '../src/locales';
import { readNavigationPageSource } from './support/navigation-source';

const readSource = (relativePath: string) => fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf8');
const readStyle = (name: string) => readSource(`src/styles/${name}.css`);

describe('visual contracts', () => {
  it('loads shared foundations globally and route-specific styles at their boundaries', () => {
    const mainSource = readSource('src/main.ts');
    const navigationSource = readNavigationPageSource();
    const adminLayoutSource = readSource('src/components/AdminLayout.vue');
    const tokens = readStyle('tokens');
    const base = readStyle('base');
    const publicStyles = readStyle('public');
    const adminStyles = readStyle('admin');

    expect(mainSource).toContain("import './styles/tokens.css'");
    expect(mainSource).toContain("import './styles/base.css'");
    expect(mainSource).not.toContain("import './styles.css'");
    expect(navigationSource).toContain("import '@/styles/public.css'");
    expect(adminLayoutSource).toContain("import '@/styles/admin.css'");

    for (const token of [
      '--nono-accent',
      '--nono-radius-sm',
      '--nono-radius-md',
      '--nono-radius-lg',
      '--nono-surface-opacity',
      '--nono-surface-blur',
      '--nono-ease-standard',
      '--nono-focus-ring',
      // The --admin-* names are aliases now, not a second set of values: the shared UI
      // contract in design-tokens.css holds the only definition.
      '--admin-sidebar-width: var(--ui-sidebar-w)',
      '--admin-topbar-height: var(--ui-topbar-h)',
      '--admin-content-max: var(--ui-content-max)',
      '--admin-control-height: var(--ui-control-h)',
      '--admin-control-height-sm: var(--ui-control-h-sm)',
      '--admin-icon-button-size: var(--ui-icon-btn)',
      '--admin-radius-card: var(--ui-radius-md)',
      '--admin-radius-control: var(--ui-radius-sm)',
      '--admin-motion-fast: var(--ui-dur-fast)',
      '--admin-motion-standard: var(--ui-dur-base)',
      '--admin-canvas',
      '--admin-surface',
      '--admin-surface-elevated',
      '--admin-border',
      '--admin-border-strong',
      '--admin-text',
      '--admin-text-muted',
      '--admin-accent: var(--ui-accent)',
      '--admin-danger',
      '--admin-success',
      '--admin-warning',
    ]) {
      expect(tokens).toContain(token);
    }

    expect(publicStyles).toContain('.public-empty-state');
    expect(publicStyles).toContain('@media (prefers-reduced-motion: reduce)');
    expect(adminStyles).toContain('.admin-shell');
    expect(adminStyles).toContain('.admin-card');
    expect(adminStyles).toContain('.sortable-row-dragging');
    expect(adminStyles).toContain('.admin-empty-state');

    for (const routeSpecificPrefix of ['.admin-shell', '.workbench-', '.admin-', '.sortable-']) {
      expect(base).not.toContain(routeSpecificPrefix);
      expect(publicStyles).not.toContain(routeSpecificPrefix);
    }
  });

  it('renders public folders in the large folder layout', () => {
    const wrapper = mount(FolderCard, {
      props: {
        folder: {
          id: 1,
          userId: 1,
          name: '常用工具',
          sortOrder: 100,
          locked: false,
          links: [
            { id: 1, folderId: 1, name: 'GitHub', url: 'https://github.com/', sortOrder: 100 },
            { id: 2, folderId: 1, name: 'MDN', url: 'https://developer.mozilla.org/', sortOrder: 90 },
          ],
        },
      },
    });

    expect(wrapper.classes()).toContain('large-folder');
    expect(wrapper.find('.large-links').exists()).toBe(true);
    expect(wrapper.findAll('.large-link')).toHaveLength(2);
  });

  it('renders every bookmark and only enables inner scrolling after fifteen items', () => {
    const links = Array.from({ length: 16 }, (_, index) => ({
      id: index + 1,
      folderId: 1,
      name: `书签 ${index + 1}`,
      url: `https://example.com/${index + 1}`,
      sortOrder: 100 - index,
    }));
    const wrapper = mount(FolderCard, {
      props: {
        folder: {
          id: 1,
          userId: 1,
          name: '常用工具',
          sortOrder: 100,
          locked: false,
          links,
        },
      },
    });

    expect(wrapper.findAll('.large-link')).toHaveLength(16);
    expect(wrapper.get('.large-links').classes()).toContain('is-scrollable');
    expect(wrapper.find('[data-testid="folder-overflow-more"]').exists()).toBe(false);
  });

  it('lets the page own the mouse wheel when a folder has at most fifteen bookmarks', () => {
    const links = Array.from({ length: 15 }, (_, index) => ({ id: index + 1, folderId: 1, name: `书签 ${index + 1}`, url: `https://example.com/${index + 1}`, sortOrder: 100 - index }));
    const wrapper = mount(FolderCard, { props: { folder: { id: 1, userId: 1, name: '常用工具', sortOrder: 100, locked: false, links } } });

    expect(wrapper.get('.large-links').classes()).not.toContain('is-scrollable');
  });

  it('keeps the public background image on its own layer with color as fallback only', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const source = readNavigationPageSource();

    expect(source).toContain('backgroundStyle');
    expect(source).toContain("'--nav-bg-image'");
    expect(source).toContain("'--nav-bg-color'");
    expect(source).toContain('visibleBackgroundImage');
    // Gated on the background-image switch, and still passed through JSON.stringify for the url().
    expect(source).toContain('activeBackgroundImage');
    expect(source).toContain('JSON.stringify(activeBackgroundImage.value)');
    expect(source).toContain('backgroundImageEnabled');
    expect(source).toContain('preloadPublicBackground');
    expect(source).toContain('data-nono-background-preload');
    expect(source).toContain("addBackgroundHint('dns-prefetch', origin)");
    expect(source).toContain('new Image()');
    expect(source).toContain("image.fetchPriority = 'high'");
    expect(source).toContain('nav-bg-visible');
    expect(source).toContain('nav-bg-loaded');
    expect(source).toContain('getAppearanceSettings');
    expect(source).toContain('toAppearanceCssVars');
    expect(source).toContain('--public-card-color-rgb');
    expect(source).toContain('--public-card-opacity');
    expect(source).toContain('--public-search-color-rgb');
    expect(source).toContain('--public-search-blur');
    expect(source).toContain('.nav-page::before');
    expect(source).toMatch(/background:\s*var\(--nav-bg-color,\s*#090a0f\)/);
    expect(source).toMatch(/background-image:\s*var\(--nav-bg-image,\s*none\)/);
    expect(source).not.toContain('backgroundImage: payload?.site.backgroundImage');
    expect(source).not.toContain("url('${payload.site.backgroundImage}')");
  });

  it('keeps folder columns stable across viewport and zoom changes', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = readNavigationPageSource();

    expect(css).toContain('adaptive-folder-grid');
    // Content width, side padding, column count and both gaps are settings now; the old
    // literals survive as the var() fallbacks, so an unconfigured site looks unchanged.
    expect(css).toContain('var(--public-content-max, 2600px)');
    expect(css).toMatch(/\.nav-content \{[\s\S]*?padding:\s*0 var\(--public-page-padding-x, 32px\);/);
    expect(css).toContain('var(--public-folder-gap-y, 24px) var(--public-folder-gap-x, 20px)');
    expect(css).toMatch(/\.adaptive-folder-grid \{[\s\S]*?grid-template-columns:\s*repeat\(var\(--public-folder-columns, 4\),\s*minmax\(0,\s*1fr\)\)/);
    // Narrow viewports still step down, but clamp against the configured count rather than
    // overriding it, so a site set to 2 columns never widens to 3.
    expect(css).toMatch(/@media \(max-width: 1800px\)[\s\S]*?\.adaptive-folder-grid \{[\s\S]*?repeat\(min\(3, var\(--public-folder-columns, 4\)\),/);
    expect(css).toMatch(/@media \(max-width: 1100px\)[\s\S]*?\.adaptive-folder-grid \{[\s\S]*?repeat\(min\(2, var\(--public-folder-columns, 4\)\),/);
    expect(css).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.nav-content \{[\s\S]*?padding:\s*0 calc\(var\(--public-page-padding-x, 32px\) \* 0\.5\);/);
    expect(css).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.adaptive-folder-grid \{[\s\S]*?gap:\s*var\(--public-folder-gap-y, 24px\) var\(--public-folder-gap-x, 20px\);/);
    expect(css).not.toContain('@media (max-width: 820px)');
    expect(css).not.toContain('repeat(auto-fit');
    expect(css).not.toContain('25vw');
    expect(css).not.toContain('--folder-panel-width');
    const folderCardSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/FolderCard.vue'), 'utf8');
    expect(folderCardSource).toContain('content-visibility: auto');
  });

  it('keeps the standard backdrop-filter after its -webkit- twin so the CSS minifier keeps it', () => {
    // lightningcss (Vite's CSS minifier) treats a later -webkit-backdrop-filter as overriding an
    // earlier backdrop-filter and drops the standard one, which leaves Chromium with no blur at all.
    const sourceFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(full);
      return /\.(vue|css)$/.test(entry.name) ? [full] : [];
    });
    const misordered = sourceFiles(path.resolve(process.cwd(), 'src')).flatMap((file) => {
      const blocks = fs.readFileSync(file, 'utf8').match(/\{[^{}]*\}/g) || [];
      return blocks
        .filter((block) => {
          const standard = block.search(/(^|[\s;{])backdrop-filter\s*:/);
          const prefixed = block.indexOf('-webkit-backdrop-filter');
          return standard !== -1 && prefixed !== -1 && standard < prefixed;
        })
        .map(() => path.relative(process.cwd(), file));
    });
    expect(misordered).toEqual([]);
  });

  it('keeps each public folder as a compact glass bookmark card', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/components/FolderCard.vue'), 'utf8');

    expect(source).toContain('folder-glass-panel');
    // A `both` fill keeps the finished opacity animation on the card, which makes it a backdrop
    // root in Chromium: the glass then blurs nothing behind it and the folder blur setting is lost.
    expect(source).toMatch(/animation: folder-card-enter [^;]* backwards;/);
    // Desktop card: three bookmarks per row, five visible rows, then an inner vertical scrollbar.
    // Narrow viewports derive their own column count; see the mobile assertions below.
    expect(source).toContain('grid-template-rows: 38px auto');
    expect(source).toContain('contain-intrinsic-size: 398px 283px');
    expect(source).toContain('grid-template-columns: repeat(3, minmax(0, 1fr))');
    expect(source).toContain('grid-auto-rows: var(--public-bookmark-row-height, 38px)');
    expect(source).toMatch(/\.large-folder \{[\s\S]*?gap:\s*12px;/);
    expect(source).toMatch(/\.large-links \{[\s\S]*?gap:\s*var\(--public-bookmark-gap-y, 4px\) var\(--public-bookmark-gap-x, 8px\);[\s\S]*?padding:\s*10px 4px 15px 16px;/);
    expect(source).toMatch(/\.large-link \{[\s\S]*?gap:\s*2px;[\s\S]*?min-height:\s*var\(--public-bookmark-row-height, 38px\);[\s\S]*?padding:\s*2px 0 2px 5px;/);
    expect(source).toMatch(/\.large-link span \{[\s\S]*?font-size:\s*var\(--public-bookmark-text-size, 14px\);/);
    // Ellipsis replaced `clip`, which cut labels mid-glyph with no cue that text was missing.
    expect(source).toMatch(/\.large-link span \{[\s\S]*?text-overflow:\s*ellipsis/);
    expect(source).toContain(':size="16"');
    // Bookmark icons are sized by the setting on the shared `.large-link-icon`, so the favicon
    // rule only has to keep them square and unstretched.
    expect(source).toMatch(/\.large-link-icon \{[\s\S]*?height:\s*var\(--public-bookmark-icon-size, 20px\);[\s\S]*?width:\s*var\(--public-bookmark-icon-size, 20px\);/);
    expect(source).toMatch(/\.link-favicon \{[\s\S]*?object-fit:\s*contain;/);
    // Height is derived so exactly 5 bookmark rows fit before the inner list needs to scroll
    // (row height * 5 + gap * 4 + padding + this box's own border, since box-sizing is border-box).
    expect(source).toMatch(
      /\.large-links \{[\s\S]*?height: calc\(var\(--public-bookmark-row-height, 38px\) \* 5 \+ var\(--public-bookmark-gap-y, 4px\) \* 4 \+ 25px \+ var\(--public-glass-border-width, 1px\) \* 2\);[\s\S]*?max-height: calc\(var\(--public-bookmark-row-height, 38px\) \* 5 \+ var\(--public-bookmark-gap-y, 4px\) \* 4 \+ 25px \+ var\(--public-glass-border-width, 1px\) \* 2\);/,
    );
    expect(source).toContain("'is-scrollable': (folder.links || []).length > 15");
    // The inner list always scrolls when it overflows. It used to be `hidden` unless the link count
    // cleared a threshold tuned for three columns, which silently dropped links in any narrower
    // layout; `is-scrollable` now only decides whether scroll chaining is contained.
    expect(source).toMatch(/\.large-links \{[\s\S]*?overflow-y:\s*auto/);
    expect(source).not.toMatch(/\.large-links \{[\s\S]*?overflow-y:\s*hidden/);
    expect(source).toMatch(/\.large-links\.is-scrollable \{[\s\S]*?overscroll-behavior:\s*contain/);
    expect(source).not.toContain('link-overflow-more');
    expect(source).not.toContain('MAX_VISIBLE_LINKS');
    expect(source).not.toContain('visibleLinks');
    expect(source).toContain('border-radius: 8px');
    expect(source).toContain('backdrop-filter: blur(var(--public-card-blur');
    expect(source).toContain('var(--public-card-radius');
    expect(source).toContain('var(--public-card-opacity');
    expect(source).toContain('var(--public-card-blur');
    expect(source).toContain('.large-folder:hover .large-links');
    expect(source).not.toContain('will-change: transform');
    expect(source).toContain('link-favicon');
    expect(source).toContain('loading="lazy"');
    expect(source).not.toContain('Monitor');
    expect(source).not.toContain('height: clamp(320px, 36vw, 440px)');
    expect(source).not.toContain('grid-auto-rows: 58px');
    expect(source).not.toContain('border-radius: 32px');
    expect(source).toMatch(/@media \(max-width: 640px\)[\s\S]*?grid-template-rows: 38px auto/);
    // Narrow phones use two columns without overriding custom typography.
    expect(source).toMatch(/@media \(max-width: 480px\)[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
    expect(source).not.toMatch(/--public-bookmark-text-size:\s*\d+px/);

    const navigationSource = readNavigationPageSource();
    const searchBarSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/SearchBar.vue'), 'utf8');
    expect(navigationSource).toMatch(
      /@media \(max-width: 640px\)[\s\S]*?\.nav-header,[\s\S]*?\.adaptive-folder-grid \{[\s\S]*?min-width: 0;[\s\S]*?width: 100%;/,
    );
    expect(searchBarSource).toMatch(/\.search-bar \{[\s\S]*?min-width: 0;/);
  });

  it('makes the folder expand control interactive', async () => {
    const wrapper = mount(FolderCard, {
      props: {
        folder: {
          id: 1,
          userId: 1,
          name: '综合资源',
          sortOrder: 100,
          locked: false,
          links: [{ id: 1, folderId: 1, name: 'GitHub', url: 'https://github.com/', sortOrder: 100 }],
        },
      },
    });

    await wrapper.get('[data-testid="folder-expand"]').trigger('click');
    expect(wrapper.emitted('expand')?.[0]).toEqual([expect.objectContaining({ id: 1 })]);
  });

  it('renders semantic folder icon names as icons instead of visible source text', () => {
    const wrapper = mount(FolderCard, {
      props: {
        folder: {
          id: 1,
          userId: 1,
          name: '开发',
          icon: 'code',
          sortOrder: 100,
          locked: false,
          links: [],
        },
      },
    });

    expect(wrapper.find('.title-icon').element.tagName.toLowerCase()).toBe('svg');
    expect(wrapper.find('.title-main').text()).not.toContain('code');
  });

  it('renders an expanded folder link panel from the navigation page', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const source = readNavigationPageSource();
    const expandModalSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/FolderExpandModal.vue'), 'utf8');
    const folderCardSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/FolderCard.vue'), 'utf8');

    expect(source).toContain('expandedFolder');
    expect(source).toContain('<FolderExpandModal');
    expect(expandModalSource).toContain('folder-expand-modal');
    expect(expandModalSource).toContain('expanded-link-grid');
    expect(expandModalSource).toContain('<FolderGlyph class="expand-folder-icon"');
    expect(expandModalSource).toContain('getFaviconUrl(link.url, link.icon)');
    expect(expandModalSource).toContain('background: rgba(var(--public-card-color-rgb, 247, 248, 251), var(--public-card-opacity, 0.26))');
    // One frosting, on the backdrop: a blur on the panel inside it could only ever see the backdrop.
    expect(expandModalSource).toContain('backdrop-filter: blur(16px)');
    expect(expandModalSource).not.toContain('backdrop-filter: blur(var(--public-card-blur');
    expect(expandModalSource).toContain('var(--public-folder-text');
    expect(expandModalSource).toContain('var(--public-bookmark-text-size');
    expect(folderCardSource).toContain('large-link:hover');
    expect(folderCardSource).toContain('large-link:focus-visible');
    expect(folderCardSource).toContain('large-link:active');
  });

  it('uses the folder surface settings for the unlock modal without rendering a preview', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const unlockModalSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/FolderUnlockModal.vue'), 'utf8');
    const appearanceEditorSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/admin/AppearanceEditor.vue'), 'utf8');

    expect(unlockModalSource).toContain('background: rgba(var(--public-card-color-rgb, 247, 248, 251), var(--public-card-opacity, 0.26))');
    expect(unlockModalSource).toContain('border-radius: var(--public-card-radius, 8px)');
    expect(unlockModalSource).toContain('var(--public-folder-text');
    expect(unlockModalSource).toContain('var(--public-bookmark-text');
    expect(appearanceEditorSource).not.toContain('appearance-preview');
  });

  it('exposes a persisted manual sorting endpoint from bookmark management', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/views/admin/LinksView.vue'), 'utf8');

    expect(source).toContain('/api/admin/links/reorder');
    expect(source).toContain('sortMode');
    expect(source).not.toContain('to="/admin/bookmarks"');
    expect(source).toContain('data-testid="add-link-row"');
    expect(source.indexOf('data-testid="start-link-sort"')).toBeLessThan(source.indexOf('class="admin-table bookmark-table'));
    expect(source).not.toContain('data-testid="bulk-folder"');
    expect(source).not.toContain('data-testid="bulk-move"');
  });

  it('keeps bookmark creation in the dashboard shell without embedding NoDesk', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const routerSource = fs.readFileSync(path.resolve(process.cwd(), 'src/router/index.ts'), 'utf8');
    const layoutSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/DashboardLayout.vue'), 'utf8');

    expect(routerSource).toContain("path: '/dashboard/add-bookmark', redirect: '/dashboard/links'");
    expect(routerSource).not.toContain("path: '/dashboard/nodesk'");
    expect(layoutSource).not.toContain("to: '/dashboard/add-bookmark'");
    expect(layoutSource).not.toContain("to: '/dashboard/nodesk'");
    expect(layoutSource).toContain('<RouterLink class="sidebar-brand" to="/">');
    expect(routerSource).toContain("path: '/dashboard/bookmarks', redirect: '/dashboard/links'");
    expect(layoutSource).not.toContain("to: '/dashboard/automation'");
    expect(routerSource).toContain("path: '/dashboard/import', component: ImportView");
    expect(routerSource).toContain("{ path: '/dashboard/automation', redirect: '/dashboard/import' }");
    expect(fs.existsSync(path.resolve(process.cwd(), 'src/views/admin/NodeskView.vue'))).toBe(false);
  });

  it('keeps browser import and export in the content import tab', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const linksSource = fs.readFileSync(path.resolve(process.cwd(), 'src/views/admin/LinksView.vue'), 'utf8');
    const importSource = fs.readFileSync(path.resolve(process.cwd(), 'src/views/admin/ImportView.vue'), 'utf8');
    const transferSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/admin/BookmarkTransferPanel.vue'), 'utf8');

    expect(linksSource).not.toContain('BookmarkTransferPanel');
    expect(linksSource).not.toContain('to="/admin/bookmarks"');
    expect(importSource).toContain('<ContentManagementTabs active="import" />');
    expect(importSource).toContain('<BookmarkTransferPanel id="bookmark-import" />');
    expect(transferSource).toContain('/api/admin/bookmarks/preview');
    expect(transferSource).toContain('/api/admin/bookmarks/import');
    expect(transferSource).toContain('/api/admin/bookmarks/export');
  });

  it('uses a visible native file input for bookmark imports', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/components/admin/BookmarkTransferPanel.vue'), 'utf8');

    expect(source).toContain('class="native-file-input"');
    expect(source).toContain('id="bookmark-html-file"');
    expect(source).toContain(`:aria-label="t('transfer.pickHtml')"`);
    expect(translate('zh', 'transfer.pickHtml')).toBe('选择 HTML');
    expect(source).not.toContain('openFilePicker');
    expect(source).not.toContain('opacity: 0');
    expect(source).not.toContain('position: absolute');
    expect(source).not.toContain('hidden @change="pickFile"');
    expect(source).toContain('fileName');
  });

  it('renders admin pages with the redesigned operations shell', async () => {
    const { useAuthStore } = await import('../src/stores/auth');
    const pinia = createPinia();
    setActivePinia(pinia);
    useAuthStore().user = { id: 1, username: 'nono', email: 'nono@example.test', displayName: 'NoNo', role: 'admin', isOwner: true };
    const wrapper = mount(AdminLayout, {
      props: { title: '总览' },
      global: {
        stubs: { RouterLink: RouterLinkStub },
        plugins: [pinia],
        mocks: {
          $route: { path: '/admin' },
        },
      },
    });

    expect(wrapper.find('.admin-shell').exists()).toBe(true);
    expect(wrapper.find('.workbench-sidebar').exists()).toBe(true);
    expect(wrapper.find('.workbench-topbar').exists()).toBe(true);
    expect(wrapper.find('.workbench-stage').exists()).toBe(true);
    expect(wrapper.findAll('.nav-section').length).toBeLessThanOrEqual(1);
    expect(wrapper.find('.operator-card').exists()).toBe(true);
    // Reduced-noise shell: no redundant section chip strip, no command card, avatar menu instead of button row.
    expect(wrapper.find('.figma-control-strip').exists()).toBe(false);
    expect(wrapper.find('.page-command-card').exists()).toBe(false);
    expect(wrapper.find('.topbar-avatar').exists()).toBe(true);
  });

  it('defines the redesigned admin operations dashboard shell styles', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = readStyle('admin');
    const dashboardSource = fs.readFileSync(path.resolve(process.cwd(), 'src/views/admin/AdminDashboard.vue'), 'utf8');

    expect(css).toContain('.workbench-sidebar');
    expect(css).toContain('.workbench-topbar');
    expect(css).toContain('.user-menu');
    expect(css).toContain('.dashboard-action-layout');
    expect(css).toContain('.ops-metric-card');
    expect(css).toContain('.dashboard-primary-action');
    expect(css).toContain('.dashboard-tool-link');
    expect(dashboardSource).not.toContain('dashboard-hero');
    expect(dashboardSource).toContain('ops-metric-card');
    expect(dashboardSource).toContain('dashboard-action-layout');
    expect(dashboardSource).not.toContain('dashboard-shortcuts-panel');
  });

  it('defines shared admin feedback, empty, loading, and responsive table classes', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = readStyle('admin');

    expect(css).toContain('.toast-stack');
    expect(css).toContain('.confirm-backdrop');
    expect(css).toContain('.admin-empty-state');
    expect(css).toContain('.loading-overlay');
    // Responsive behaviour now hangs off the contract's md boundary, not a bespoke 720px.
    expect(css).toContain('@media (max-width: 767px)');
    expect(css).toContain('.admin-table.mobile-card-table');
    expect(css).toContain('[data-label]::before');
    expect(css).toContain('.admin-search-input');
    expect(css).toContain('.row-actions .icon-button');
  });

  it('defines phase 2 admin operation styles', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = readStyle('admin');

    expect(css).toContain('.bulk-action-bar');
    expect(css).toContain('.duplicate-panel');
    expect(css).toContain('.import-preview-panel');
  });

  it('sets distinct public and admin browser favicons', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
    const favicon = fs.readFileSync(path.resolve(process.cwd(), 'public/favicon-32.png'));
    const adminFavicon = fs.readFileSync(path.resolve(process.cwd(), 'public/favicon-admin-32.png'));
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const app = fs.readFileSync(path.resolve(process.cwd(), 'src/App.vue'), 'utf8');

    expect(html).toContain('rel="icon"');
    expect(html).toContain('/favicon-32.png');
    expect(html).toContain('/favicon-192.png');
    expect(html).toContain('/apple-touch-icon.png');
    expect(html).toContain('name="theme-color" content="#0d9488"');
    expect(favicon.subarray(0, pngSignature.length)).toEqual(pngSignature);
    expect(adminFavicon.subarray(0, pngSignature.length)).toEqual(pngSignature);
    expect(app).toContain("const variant = isAdmin ? '-admin' : ''");
    expect(app).toContain("`/favicon${variant}-${size}.png${isAdmin ? '' : '?v=20260717b'}`");
    expect(app).toContain("`/apple-touch-icon${variant}.png${isAdmin ? '' : '?v=20260717b'}`");
  });

  it('defines public navigation tree and search polish contracts', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const navigationSource = readNavigationPageSource();
    const folderCardSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/FolderCard.vue'), 'utf8');
    const searchBarSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/SearchBar.vue'), 'utf8');
    const appearanceDrawerSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AppearanceSettingsDrawer.vue'), 'utf8');
    const publicStyles = fs.readFileSync(path.resolve(process.cwd(), 'src/styles/public.css'), 'utf8');

    expect(navigationSource).toContain('search-result-summary');
    expect(navigationSource).toContain('public-empty-state');
    expect(navigationSource).toContain('public-glass-page');
    expect(navigationSource).toContain('--public-overlay-rgb');
    expect(navigationSource).toContain('rgba(var(--public-overlay-rgb, 8, 12, 18)');
    expect(navigationSource).toContain('backgroundOverlayTotal');
    // The background overlay includes the chosen colour-mode strength.
    expect(navigationSource).toContain('modeOverlay');
    expect(navigationSource).toMatch(/\.folder-tabs \{[\s\S]*?rgba\(var\(--public-search-color-rgb/);
    expect(navigationSource).toMatch(/\.notab-select \{[\s\S]*?font-size:\s*var\(--public-notab-text-size, 15px\)/);
    expect(folderCardSource).toContain('--public-folder-depth');
    expect(folderCardSource).not.toContain('folder-parent-label');
    expect(folderCardSource).toContain('rgba(var(--public-card-color-rgb');
    expect(folderCardSource).toContain('var(--public-bookmark-text');
    expect(folderCardSource).toContain('var(--public-folder-text');
    expect(folderCardSource).toContain('backdrop-filter: blur(var(--public-card-blur');
    expect(folderCardSource).toContain('.large-folder:hover .large-links');
    expect(folderCardSource).toContain('getFaviconUrl');
    expect(navigationSource).not.toContain('我的足迹');
    expect(navigationSource).not.toContain('Footprints');
    expect(searchBarSource).toContain('engine-picker');
    expect(searchBarSource).toContain('engine-trigger');
    expect(searchBarSource).not.toContain('search-provider-badge');
    expect(searchBarSource).toContain('rgba(var(--public-search-color-rgb');
    expect(searchBarSource).toContain('var(--public-bookmark-text');
    expect(searchBarSource).toContain('var(--public-search-radius');
    expect(searchBarSource).toContain('var(--public-search-opacity');
    expect(searchBarSource).toContain('var(--public-search-blur');
    expect(searchBarSource).toMatch(/\.search-bar \{[\s\S]*?z-index:\s*40/);
    // The menu lives inside the bar's backdrop root, so a blur would never reach the page behind
    // it: it has to be an opaque overlay popover rather than translucent glass.
    const engineMenuRule = searchBarSource.match(/\.engine-menu \{[^}]*\}/)?.[0] || '';
    expect(engineMenuRule).toContain('background: rgb(var(--public-overlay-rgb');
    expect(engineMenuRule).not.toContain('backdrop-filter');
    expect(engineMenuRule).toContain('var(--public-card-radius');
    expect(appearanceDrawerSource).toMatch(/\.theme-swatch-tab \{[\s\S]*?var\(--theme-tab/);
    expect(searchBarSource).toContain('translateY(1px) scale(0.94)');
    expect(publicStyles).not.toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*?\.search-bar,/);
  });

  it('keeps expensive visual effects off repeated admin and public surfaces', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = readStyle('admin');
    const folderCardSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/FolderCard.vue'), 'utf8');

    // The glass skin is gone entirely; no admin surface blurs its backdrop any more.
    expect(css).not.toContain('backdrop-filter: blur(');
    expect(css).not.toContain('will-change: transform');
    expect(folderCardSource).not.toContain('filter: drop-shadow(0 18px 30px');
  });

  it('loads non-public routes on demand', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/router/index.ts'), 'utf8');

    expect(source).toContain("const LoginView = () => import('@/views/LoginView.vue')");
    expect(source).toContain("const AdminDashboard = () => import('@/views/admin/AdminDashboard.vue')");
    expect(source).not.toContain("import AdminDashboard from '@/views/admin/AdminDashboard.vue'");
  });

  it('provides a compact searchable folder icon modal in admin folder management', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const linksSource = fs.readFileSync(path.resolve(process.cwd(), 'src/views/admin/LinksView.vue'), 'utf8');
    const pickerSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/admin/FolderIconPicker.vue'), 'utf8');

    expect(linksSource).toContain('<FolderIconPicker v-model="folderEditor.icon"');
    expect(pickerSource).toContain('folder-icon-dialog');
    expect(pickerSource).toContain('folder-icon-search');
    expect(pickerSource).toContain("['recommended', 'recent', 'all']");
    expect(pickerSource).toContain('folder-icon-option');
  });

  it('reuses semantic folder glyphs across admin folder surfaces', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const dashboard = fs.readFileSync(path.resolve(process.cwd(), 'src/views/admin/AdminDashboard.vue'), 'utf8');
    const links = fs.readFileSync(path.resolve(process.cwd(), 'src/views/admin/LinksView.vue'), 'utf8');

    expect(dashboard).toContain('<FolderIcon :size="20"');
    expect(links).toContain('<FolderGlyph :icon="folder.icon"');
  });

  it('defines repeatable desktop and mobile browser performance baselines', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const root = path.resolve(process.cwd(), '../..');
    const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const playwrightConfig = fs.readFileSync(path.join(root, 'playwright.config.ts'), 'utf8');
    const smokeTest = fs.readFileSync(path.join(root, 'tests/e2e/public-navigation.smoke.spec.ts'), 'utf8');
    const baselineDoc = fs.readFileSync(path.join(root, 'docs/quality/ui-performance-baseline.md'), 'utf8');

    expect(packageJson.scripts['test:e2e']).toBe('playwright test');
    expect(packageJson.devDependencies['@playwright/test']).toBeTruthy();
    expect(playwrightConfig).toContain("name: 'desktop-chromium'");
    expect(playwrightConfig).toContain("name: 'mobile-chromium'");
    expect(playwrightConfig).toContain('webServer');
    expect(smokeTest).toContain("page.route('**/api/navigation/admin'");
    expect(smokeTest).toContain("page.goto('/admin')");
    expect(smokeTest).toContain('performance.getEntriesByType');
    expect(baselineDoc).toContain('npm run test:e2e');
    expect(baselineDoc).toContain('desktop-chromium');
    expect(baselineDoc).toContain('mobile-chromium');
  });

  it('keeps bookmark tables within the admin stage at scaled desktop widths', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/styles/admin.css'), 'utf8');

    expect(source).toContain('@media (max-width: 767px)');
    expect(source).toContain('.bookmark-table .admin-table-row');
    expect(source).toContain('.admin-table-row:hover');
    expect(source).toContain('min-width: 760px');
  });

  it('defines the theme scene intensity, parallax, and public micro-effect contracts', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const read = (relative: string) => fs.readFileSync(path.resolve(process.cwd(), relative), 'utf8');
    const sceneSource = read('src/components/ThemeScene.vue');
    const navigationSource = readNavigationPageSource();
    const folderCardSource = read('src/components/FolderCard.vue');
    const searchBarSource = read('src/components/SearchBar.vue');
    const drawerSource = read('src/components/AppearanceSettingsDrawer.vue');
    const themesSource = read('src/utils/themes.ts');

    // The scene dial: persisted in settings.theme.sceneIntensity, applied by the page, edited in the drawer.
    expect(themesSource).toContain('getSceneIntensity');
    expect(navigationSource).toContain('getSceneIntensity');
    expect(navigationSource).toContain(':intensity="sceneIntensity"');
    // The dial still gates the scene, now alongside the explicit on/off switch.
    expect(navigationSource).toContain('sceneIntensity > 0 && appearance.sceneEnabled');
    expect(navigationSource).toContain(':tuning="sceneTuning"');
    expect(sceneSource).toContain('intensityRatio');
    expect(sceneSource).toContain('visibleParticles');
    expect(drawerSource).toContain('data-testid="scene-intensity"');
    expect(drawerSource).toContain('sceneIntensity');

    // Scene depth and battery behavior: pointer parallax on fine pointers, paused when hidden.
    expect(sceneSource).toContain('scene-parallax');
    expect(sceneSource).toContain('visibilitychange');
    expect(sceneSource).toContain('animation-play-state: paused');

    // Card micro-effects: staggered entrance plus a pointer spotlight that skips reduced motion.
    expect(navigationSource).toContain('--enter-delay');
    expect(folderCardSource).toContain('folder-card-enter');
    expect(folderCardSource).toContain('animation-delay: var(--enter-delay, 0ms)');
    // No cursor spotlight: it re-rendered the whole card on every pointer frame.
    expect(folderCardSource).not.toContain('--spot-x');
    // Focus is a steady ring, not a pulse, and dialogs ease in on the shared curve without overshoot.
    expect(searchBarSource).not.toContain('search-breathe');
    for (const dialog of ['FolderExpandModal', 'FolderUnlockModal', 'BookmarkDeleteDialog']) {
      const source = read(`src/components/${dialog}.vue`);
      expect(source).toContain('var(--ui-ease)');
      expect(source).not.toContain('cubic-bezier(0.34, 1.36');
    }

    // The four per-scene preview animations in the drawer theme wall.
    for (const kind of ['bubbles', 'snow', 'leaves', 'rain']) {
      expect(drawerSource).toContain(`.theme-${kind} .theme-motion`);
    }
  });

  it('shares an adaptive color mode across public, admin, and NoDesk surfaces', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const root = path.resolve(process.cwd(), '../..');
    const navigation = readNavigationPageSource();
    const adminLayout = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminLayout.vue'), 'utf8');
    const tokens = fs.readFileSync(path.resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
    const blogLayout = fs.readFileSync(path.join(root, 'apps/nodesk/src/app/layout.tsx'), 'utf8');
    const blogTheme = fs.readFileSync(path.join(root, 'apps/nodesk/src/styles/theme.css'), 'utf8');

    expect(navigation).not.toContain('<ColorModeControl');
    expect(navigation).not.toContain('<LanguageControl');
    expect(navigation).toContain('data-color-mode');
    expect(navigation).toContain(':mode="resolvedMode"');
    expect(navigation).toContain('--public-mode-scrim');
    expect(fs.readFileSync(path.resolve(process.cwd(), 'src/components/ThemeScene.vue'), 'utf8')).toContain('modeMultiplier');
    expect(adminLayout).toContain('<ColorModeControl');
    expect(tokens).toContain(":root[data-color-mode='dark']");
    expect(blogLayout).toContain('/color-mode-bootstrap.js');
    expect(blogTheme).toContain("[data-color-mode='dark']");
  });
});
