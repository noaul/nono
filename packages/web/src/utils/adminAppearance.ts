import { reactive } from 'vue';

export type AdminAccent = 'blue' | 'teal' | 'indigo' | 'purple' | 'orange' | 'green' | 'slate';
export type AdminGlassMode = 'on' | 'off';
export type AdminBorderStrength = 'soft' | 'normal' | 'strong';
export type AdminRadiusScale = 'none' | 'small' | 'medium' | 'large';
export type AdminDensity = 'compact' | 'comfortable' | 'spacious';

export interface AdminAppearancePrefs {
  accent: AdminAccent;
  glass: AdminGlassMode;
  border: AdminBorderStrength;
  radius: AdminRadiusScale;
  density: AdminDensity;
  siderCollapsed: boolean;
  siderWidth: number;
}

export const ADMIN_APPEARANCE_STORAGE_KEY = 'nono:admin-appearance';
export const ADMIN_SIDER_MIN_WIDTH = 200;
export const ADMIN_SIDER_MAX_WIDTH = 340;
export const ADMIN_SIDER_DEFAULT_WIDTH = 228;

export const ADMIN_ACCENT_PRESETS: ReadonlyArray<{ id: AdminAccent; swatch: string }> = [
  { id: 'blue', swatch: '#1677ff' },
  { id: 'teal', swatch: '#0d9488' },
  { id: 'indigo', swatch: '#4f46e5' },
  { id: 'purple', swatch: '#7c3aed' },
  { id: 'orange', swatch: '#ea580c' },
  { id: 'green', swatch: '#16a34a' },
  { id: 'slate', swatch: '#475569' },
];

const VALID_ACCENTS = new Set<string>(ADMIN_ACCENT_PRESETS.map((p) => p.id));
const VALID_BORDERS = new Set<string>(['soft', 'normal', 'strong']);
const VALID_RADII = new Set<string>(['none', 'small', 'medium', 'large']);
const VALID_DENSITIES = new Set<string>(['compact', 'comfortable', 'spacious']);

export function defaultAdminAppearance(): AdminAppearancePrefs {
  return {
    accent: 'blue',
    glass: 'on',
    border: 'normal',
    radius: 'medium',
    density: 'comfortable',
    siderCollapsed: false,
    siderWidth: ADMIN_SIDER_DEFAULT_WIDTH,
  };
}

export function clampSiderWidth(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return ADMIN_SIDER_DEFAULT_WIDTH;
  return Math.min(ADMIN_SIDER_MAX_WIDTH, Math.max(ADMIN_SIDER_MIN_WIDTH, Math.round(num)));
}

export function normalizeAdminAppearance(raw: unknown): AdminAppearancePrefs {
  const defaults = defaultAdminAppearance();
  if (!raw || typeof raw !== 'object') return defaults;
  const input = raw as Partial<Record<keyof AdminAppearancePrefs, unknown>>;
  return {
    accent: typeof input.accent === 'string' && VALID_ACCENTS.has(input.accent) ? (input.accent as AdminAccent) : defaults.accent,
    glass: input.glass === 'off' ? 'off' : 'on',
    border: typeof input.border === 'string' && VALID_BORDERS.has(input.border) ? (input.border as AdminBorderStrength) : defaults.border,
    radius: typeof input.radius === 'string' && VALID_RADII.has(input.radius) ? (input.radius as AdminRadiusScale) : defaults.radius,
    density: typeof input.density === 'string' && VALID_DENSITIES.has(input.density) ? (input.density as AdminDensity) : defaults.density,
    siderCollapsed: typeof input.siderCollapsed === 'boolean' ? input.siderCollapsed : defaults.siderCollapsed,
    siderWidth: clampSiderWidth(input.siderWidth),
  };
}

function readStoredAppearance(): AdminAppearancePrefs {
  if (typeof window === 'undefined') return defaultAdminAppearance();
  try {
    const raw = window.localStorage.getItem(ADMIN_APPEARANCE_STORAGE_KEY);
    if (!raw) return defaultAdminAppearance();
    return normalizeAdminAppearance(JSON.parse(raw));
  } catch {
    return defaultAdminAppearance();
  }
}

export function applyAdminAppearanceToDocument(prefs: AdminAppearancePrefs) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (prefs.accent === 'blue') delete root.dataset.adminAccent;
  else root.dataset.adminAccent = prefs.accent;

  if (prefs.glass === 'on') delete root.dataset.adminGlass;
  else root.dataset.adminGlass = 'off';

  if (prefs.border === 'normal') delete root.dataset.adminBorder;
  else root.dataset.adminBorder = prefs.border;

  if (prefs.radius === 'medium') delete root.dataset.adminRadius;
  else root.dataset.adminRadius = prefs.radius;

  if (prefs.density === 'comfortable') delete root.dataset.adminDensity;
  else root.dataset.adminDensity = prefs.density;

  root.style.setProperty('--ui-sidebar-w', `${clampSiderWidth(prefs.siderWidth)}px`);
}

function persistAppearance(prefs: AdminAppearancePrefs) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ADMIN_APPEARANCE_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be blocked in private or hardened browsing contexts.
  }
}

const state = reactive<AdminAppearancePrefs>(readStoredAppearance());
let initialized = false;

export function initAdminAppearance() {
  if (initialized) {
    applyAdminAppearanceToDocument(state);
    return;
  }
  initialized = true;
  Object.assign(state, readStoredAppearance());
  applyAdminAppearanceToDocument(state);
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
      if (event.key !== ADMIN_APPEARANCE_STORAGE_KEY) return;
      Object.assign(state, readStoredAppearance());
      applyAdminAppearanceToDocument(state);
    });
  }
}

export function useAdminAppearance() {
  initAdminAppearance();

  function update(patch: Partial<AdminAppearancePrefs>) {
    const next = normalizeAdminAppearance({ ...state, ...patch });
    Object.assign(state, next);
    applyAdminAppearanceToDocument(state);
    persistAppearance(next);
  }

  function reset() {
    const defaults = defaultAdminAppearance();
    Object.assign(state, defaults);
    applyAdminAppearanceToDocument(state);
    persistAppearance(defaults);
  }

  return {
    prefs: state,
    update,
    reset,
    presets: ADMIN_ACCENT_PRESETS,
  };
}
