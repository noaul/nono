import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const CANONICAL = 'packages/web/src/styles/design-tokens.css';

const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n');

test('the tokens match the documented contract', () => {
  const tokens = read(CANONICAL);
  const doc = read('docs/design/ui-contract.md');
  assert.ok(tokens.includes('SHARED-UI-CONTRACT v1'));

  // Geometry the shell depends on. These are also asserted against the doc so the two cannot
  // disagree silently.
  const geometry = {
    '--ui-sidebar-w': '256px',
    '--ui-topbar-h': '64px',
    '--ui-content-max': '1280px',
    '--ui-control-h': '40px',
    '--ui-control-h-sm': '32px',
    '--ui-icon-btn': '36px',
    '--ui-radius-sm': '8px',
    '--ui-radius-md': '10px',
    '--ui-radius-lg': '12px',
  };
  for (const [name, value] of Object.entries(geometry)) {
    assert.ok(tokens.includes(`${name}: ${value};`), `${name} must be ${value}`);
    assert.ok(doc.includes(`\`${name}\``), `${name} must be documented`);
    assert.ok(doc.includes(`\`${value}\``), `${value} must appear in the contract doc`);
  }

  // Radii stay inside the agreed 8-12px band.
  for (const radius of ['--ui-radius-sm', '--ui-radius-md', '--ui-radius-lg']) {
    const match = new RegExp(`${radius}: (\\d+)px;`).exec(tokens);
    assert.ok(match, `${radius} must be declared in px`);
    const px = Number(match[1]);
    assert.ok(px >= 8 && px <= 12, `${radius} is ${px}px, outside the 8-12px band`);
  }
});

test('the accent is a single restrained teal, not blue or purple', () => {
  const tokens = read(CANONICAL);

  assert.ok(tokens.includes('--ui-accent: #0d9488;'), 'light accent must be teal-600');
  assert.ok(tokens.includes('--ui-accent: #2dd4bf;'), 'dark accent must be teal-400');

  // Palettes the apps used to carry, which must not come back through the shared contract.
  for (const banned of ['#5e6ad2', '#7170ff', '#2563eb', '#3b82f6', '#7c3aed', '#8b5cf6']) {
    assert.ok(!tokens.toLowerCase().includes(banned), `${banned} must not appear in the shared tokens`);
  }
});

test('both colour modes define the full token set', () => {
  const tokens = read(CANONICAL);
  const [, light = '', dark = ''] = tokens.split(/:root\[data-color-mode='dark'\],|^:root \{/m);

  const required = [
    '--ui-canvas', '--ui-surface', '--ui-surface-raised', '--ui-surface-sunken',
    '--ui-border', '--ui-border-strong',
    '--ui-text', '--ui-text-muted', '--ui-text-subtle',
    '--ui-accent', '--ui-accent-hover', '--ui-accent-ink', '--ui-accent-soft', '--ui-accent-ring',
    '--ui-success', '--ui-warning', '--ui-danger', '--ui-info',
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

  // Nono admin: the five stacked skins are gone, not merely overridden.
  for (const marker of ['app-workbench', 'glass-workbench', 'figma-admin-shell', 'chatgpt-admin-shell', 'admin-glass-enabled']) {
    assert.ok(!adminCss.includes(marker), `admin.css still references ${marker}`);
    assert.ok(!adminLayout.includes(marker), `AdminLayout.vue still references ${marker}`);
  }
  assert.ok(adminLayout.includes('class="admin-shell"'), 'the admin shell must be a single class');

});

test('decorative treatments are absent from the admin shell stylesheet', () => {
  const css = read('packages/web/src/styles/admin.css');
  assert.ok(!css.includes('linear-gradient'));
  assert.ok(!css.includes('backdrop-filter: blur('));
  assert.deepEqual(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], []);
});

test('the admin sidebar keeps the shared contract geometry', () => {
  const adminCss = read('packages/web/src/styles/admin.css');

  for (const css of [adminCss]) {
    assert.match(css, /width:\s*var\(--ui-sidebar-w\)/);
    assert.match(css, /min-height:\s*var\(--ui-topbar-h\)/);
    assert.match(css, /max-width:\s*var\(--ui-content-max\)/);
    assert.match(css, /@media \(max-width: 767px\)/);
  }
});
