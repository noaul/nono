(() => {
  const storageKey = 'nono:color-mode';
  const adminAppearanceKey = 'nono:admin-appearance';
  const root = document.documentElement;

  function normalize(value) {
    return value === 'light' || value === 'dark' ? value : 'system';
  }

  function resolve(preference) {
    if (preference !== 'system') return preference;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  let preference = 'system';
  try {
    preference = normalize(window.localStorage.getItem(storageKey));
  } catch {
    // Storage can be unavailable in hardened or private browsing contexts.
  }

  const mode = resolve(preference);
  root.dataset.colorMode = mode;
  root.dataset.colorModePreference = preference;
  root.style.colorScheme = mode;

  try {
    const raw = window.localStorage.getItem(adminAppearanceKey);
    if (raw) {
      const prefs = JSON.parse(raw);
      if (prefs && typeof prefs === 'object') {
        if (['teal', 'indigo', 'purple', 'orange', 'green', 'slate'].includes(prefs.accent)) {
          root.dataset.adminAccent = prefs.accent;
        }
        if (prefs.glass === 'off') root.dataset.adminGlass = 'off';
        if (prefs.border === 'soft' || prefs.border === 'strong') root.dataset.adminBorder = prefs.border;
        if (['none', 'small', 'large'].includes(prefs.radius)) root.dataset.adminRadius = prefs.radius;
        if (prefs.density === 'compact' || prefs.density === 'spacious') root.dataset.adminDensity = prefs.density;
        const w = Number(prefs.siderWidth);
        if (Number.isFinite(w) && w >= 200 && w <= 340) {
          root.style.setProperty('--ui-sidebar-w', `${Math.round(w)}px`);
        }
      }
    }
  } catch {
    // Ignore malformed or restricted storage.
  }
})();
