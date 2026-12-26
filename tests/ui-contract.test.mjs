import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const CANONICAL = 'packages/web/src/styles/design-tokens.css';

const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n');

test('the tokens match the documented DaMail v2 UI contract', () => {
  const tokens = read(CANONICAL);
  const doc = read('docs/design/ui-contract.md');
  assert.ok(tokens.includes('SHARED-UI-CONTRACT v2'));

  // Geometry the floating shell depends on. Asserted against docs/design/ui-contract.md so they stay in sync.
  const geometry = {
    '--ui-rail-w': '68px',
    '--ui-sidebar-w': '228px',
    '--ui-topbar-h': '60px',
    '--ui-content-max': '1280px',
    '--ui-control-h': '36px',
    '--ui-control-h-sm': '30px',
    '--ui-icon-btn': '34px',
    '--ui-radius-sm': '8px',
    '--ui-radius-md': '10px',
    '--ui-radius-lg': '12px',
    '--ui-radius-shell': '20px',
    '--ui-shell-gap': '8px',
  };
  for (const [name, value] of Object.entries(geometry)) {
    assert.ok(tokens.includes(`${name}: ${value};`), `${name} must be ${value}`);
    assert.ok(doc.includes(`\`${name}\``), `${name} must be documented`);
    assert.ok(doc.includes(`\`${value}\``), `${value} must appear in the contract doc`);
  }
});

test('the default accent is DaMail blue with switchable presets', () => {
  const tokens = read(CANONICAL);

  assert.ok(tokens.includes('--ui-accent: #1677ff;'), 'light default accent must be DaMail blue (#1677ff)');
  assert.ok(tokens.includes('--ui-accent: #4096ff;'), 'dark default accent must be DaMail blue (#4096ff)');

  for (const preset of ['teal', 'indigo', 'purple', 'orange', 'green', 'slate']) {
    assert.ok(tokens.includes(`[data-admin-accent='${preset}']`), `missing accent preset ${preset}`);
  }
});

test('both colour modes define the full surface, glass and nav token set', () => {
  const tokens = read(CANONICAL);
  const [, light = '', dark = ''] = tokens.split(/:root\[data-color-mode='dark'\],|^:root \{/m);

  const required = [
    '--ui-canvas', '--ui-surface', '--ui-surface-raised', '--ui-surface-sunken',
    '--ui-border', '--ui-border-strong',
    '--ui-text', '--ui-text-muted', '--ui-text-subtle',
    '--ui-accent', '--ui-accent-hover', '--ui-accent-ink', '--ui-accent-soft', '--ui-accent-ring',
    '--ui-success', '--ui-warning', '--ui-danger', '--ui-info',
    '--ui-shell-bg', '--ui-glass-bg', '--ui-glass-border', '--ui-glass-shadow',
    '--ui-nav-text', '--ui-nav-text-strong', '--ui-nav-hover', '--ui-nav-active', '--ui-nav-active-shadow',
  ];
  for (const token of required) {
    assert.ok(light.includes(`${token}:`), `${token} missing from the light block`);
    assert.ok(dark.includes(`${token}:`), `${token} missing from the dark block`);
  }
});

test('motion collapses under a reduced-motion preference', () => {
  const tokens = read(CANONICAL);
  assert.match(tokens, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(tokens, /--ui-dur-base: 0ms;/);
});

test('the web app imports the design tokens where it boots', () => {
  assert.ok(read('packages/web/src/main.ts').includes("import './styles/design-tokens.css';"));

  const tokens = read(CANONICAL);
  assert.ok(!/^\s*[.#a-z\[][^{]*\{/mi.test(tokens.replace(/:root[^{]*\{[\s\S]*?\n\}/g, '').replace(/@media[\s\S]*?\n\}\n\}/g, '')),
    'the token file must not contain element or class rules');
});

test('the admin does not ship retired shell layers', () => {
  const adminCss = read('packages/web/src/styles/admin.css');
  const adminLayout = read('packages/web/src/components/AdminLayout.vue');

  for (const marker of ['app-workbench', 'glass-workbench', 'figma-admin-shell', 'chatgpt-admin-shell', 'admin-glass-enabled']) {
    assert.ok(!adminCss.includes(marker), `admin.css still references ${marker}`);
    assert.ok(!adminLayout.includes(marker), `AdminLayout.vue still references ${marker}`);
  }
  assert.ok(adminLayout.includes('class="admin-shell"'), 'the admin shell must be a single class');
});

test('admin shell stylesheet uses tokens only without hard-coded hex values', () => {
  const css = read('packages/web/src/styles/admin.css');
  assert.ok(!css.includes('linear-gradient'));
  assert.ok(!css.includes('backdrop-filter: blur('));
  assert.deepEqual(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], []);
});

test('the admin floating shell keeps the shared DaMail v2 geometry', () => {
  const adminCss = read('packages/web/src/styles/admin.css');

  assert.match(adminCss, /width:\s*var\(--ui-rail-w\)/);
  assert.match(adminCss, /width:\s*var\(--ui-sidebar-w\)/);
  assert.match(adminCss, /min-height:\s*var\(--ui-topbar-h\)/);
  assert.match(adminCss, /max-width:\s*var\(--ui-content-max\)/);
  assert.match(adminCss, /@media \(max-width: 767px\)/);
});
