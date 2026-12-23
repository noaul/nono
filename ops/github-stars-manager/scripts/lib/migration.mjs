/**
 * Pure migration, sanitization, conversion, validation, and reconciliation logic
 * for migrating GitHub Stars data from NoNo (PostgreSQL / NoStar export v2)
 * to upstream AmintaCCCP/GithubStarsManager v0.9.4 (SQLite / POST /api/sync/import).
 *
 * Zero external runtime dependencies (Node.js >= 20 ESM).
 */

export const DEFAULT_EXPECTED_REPOSITORIES = 633;
export const DEFAULT_EXPECTED_AI_SUMMARIES = 613;
export const SYNTHETIC_ID_FLOOR = 100_000_000_000;

/** Matches upstream v0.9.4 `server/src/routes/sync.ts` NO_LICENSE_KEYS */
export const NO_LICENSE_KEYS = new Set(['', 'noassertion', 'other', 'none', 'no-license']);

/** Top-level sections that carry secrets or are unsupported by upstream POST /api/sync/import */
export const EXCLUDED_TOP_LEVEL_SECTIONS = [
  'ai_configs',
  'aiConfigs',
  'webdav_configs',
  'webdavConfigs',
  'embedding_configs',
  'embeddingConfigs',
  'vector_search_config',
  'vectorSearchConfig',
  'account',
];

/** Settings keys that must NEVER be migrated from NoNo to upstream */
export const EXCLUDED_SETTING_KEYS = new Set([
  'github_token',
  'github_token_status',
  'proxy_config',
  'rpc_download_config',
  'mcp_enabled',
  'mcp_token',
  'repositoryIdentityAliases',
  'diagnostic_debug',
  'api_secret',
  'encryption_key',
]);

const SENSITIVE_KEY_PATTERN = /(token|secret|password|passwd|apikey|api_key|credential|cookie|session|auth|private_key)/i;
const SECRET_VALUE_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
];

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function toOptionalString(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  return String(value);
}

function toTrimmedNullableString(value) {
  if (value === null || value === undefined) return null;
  const str = String(value).trim();
  return str.length > 0 ? str : null;
}

function toIsoOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const str = String(value).trim();
  if (!str) return null;
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? str : parsed.toISOString();
}

function toPositiveSafeInt(value) {
  if (typeof value === 'bigint') {
    const num = Number(value);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const num = Number(value.trim());
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }
  return null;
}

function toBoundedInt(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.trunc(num);
}

export function parseStringArray(value) {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== null && item !== undefined)
      .map((item) => String(item));
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item) => item !== null && item !== undefined)
          .map((item) => String(item));
      }
    } catch {
      return [trimmed];
    }
  }
  return [];
}

/**
 * Canonicalize license into upstream v0.9.4 SPDX-or-null format.
 * Supports:
 * - SPDX string ("MIT")
 * - GitHub / NoNo legacy object ({ key, name, spdx_id })
 * - NoNo PG row columns ({ licenseSpdxId, licenseKey, licenseName })
 */
export function canonicalizeLicense(rawLicense, fallbackFields = null) {
  let candidate = '';
  if (typeof rawLicense === 'string') {
    candidate = rawLicense.trim();
  } else if (rawLicense && typeof rawLicense === 'object') {
    const obj = asRecord(rawLicense);
    const spdx = typeof obj.spdx_id === 'string' ? obj.spdx_id.trim() : '';
    const key = typeof obj.key === 'string' ? obj.key.trim() : '';
    candidate = spdx || key;
  } else if (fallbackFields && typeof fallbackFields === 'object') {
    const spdx = typeof fallbackFields.licenseSpdxId === 'string' ? fallbackFields.licenseSpdxId.trim() : '';
    const key = typeof fallbackFields.licenseKey === 'string' ? fallbackFields.licenseKey.trim() : '';
    candidate = spdx || key;
  }
  if (!candidate || NO_LICENSE_KEYS.has(candidate.toLowerCase())) {
    return null;
  }
  return candidate;
}

export function hasNonEmptyAiSummary(repo) {
  const summary = repo?.ai_summary ?? repo?.aiSummary;
  return typeof summary === 'string' && summary.trim().length > 0;
}

/**
 * Convert a single NoNo repository record (either from PG Prisma/SQL columns or
 * from `exportNoStarData` / `POST /api/nostar/sync/export`) into the exact shape
 * accepted by upstream v0.9.4 `POST /api/sync/import`.
 */
export function convertRepositoryRecord(raw, options = {}) {
  const preserveEmptyCustomTags = Boolean(options.preserveEmptyCustomTags);
  const r = asRecord(raw);
  const owner = asRecord(r.owner);

  const githubId = toPositiveSafeInt(r.githubId ?? r.github_id ?? r.id);
  const name = toOptionalString(r.name) ?? '';
  const fullName = toOptionalString(r.full_name ?? r.fullName) ?? '';
  const htmlUrl = toOptionalString(r.html_url ?? r.htmlUrl) ?? '';
  const ownerLogin = toOptionalString(r.owner_login ?? r.ownerLogin ?? owner.login) ?? '';
  const ownerAvatarUrl = toTrimmedNullableString(r.owner_avatar_url ?? r.ownerAvatarUrl ?? owner.avatar_url);

  const rawCustomTags = 'custom_tags' in r ? r.custom_tags : ('customTags' in r ? r.customTags : undefined);
  let customTags = null;
  let customTagsNormalizedFromEmptyArray = false;
  if (rawCustomTags !== null && rawCustomTags !== undefined) {
    const parsed = parseStringArray(rawCustomTags);
    if (parsed.length > 0) {
      customTags = parsed;
    } else if (preserveEmptyCustomTags) {
      customTags = [];
    } else {
      // Upstream v0.9.4 treats NULL as "not customized" and '[]' as "explicitly cleared / hide tags".
      // NoNo PG stores `@default("[]")`, so untouched rows must become NULL to preserve tag display.
      customTags = null;
      customTagsNormalizedFromEmptyArray = true;
    }
  }

  const rawLicense = 'license' in r ? r.license : null;
  const license = canonicalizeLicense(rawLicense, {
    licenseSpdxId: r.licenseSpdxId ?? r.license_spdx_id,
    licenseKey: r.licenseKey ?? r.license_key,
    licenseName: r.licenseName ?? r.license_name,
  });

  const hadLicenseObject = Boolean(
    (rawLicense && typeof rawLicense === 'object') ||
    r.licenseKey || r.licenseName || r.licenseSpdxId ||
    r.license_key || r.license_name || r.license_spdx_id
  );

  const converted = {
    id: githubId,
    name,
    full_name: fullName,
    description: r.description === undefined ? null : (r.description === null ? null : String(r.description)),
    html_url: htmlUrl,
    stargazers_count: Math.max(0, toBoundedInt(r.stargazers_count ?? r.stargazersCount, 0)),
    language: toTrimmedNullableString(r.language),
    created_at: toIsoOrNull(r.created_at ?? r.githubCreatedAt ?? r.github_created_at),
    updated_at: toIsoOrNull(r.updated_at ?? r.githubUpdatedAt ?? r.github_updated_at),
    pushed_at: toIsoOrNull(r.pushed_at ?? r.githubPushedAt ?? r.github_pushed_at),
    starred_at: toIsoOrNull(r.starred_at ?? r.starredAt),
    owner_login: ownerLogin,
    owner_avatar_url: ownerAvatarUrl,
    topics: parseStringArray(r.topics),
    ai_summary: r.ai_summary !== undefined ? (r.ai_summary === null ? null : String(r.ai_summary)) : (r.aiSummary !== undefined ? (r.aiSummary === null ? null : String(r.aiSummary)) : null),
    ai_tags: parseStringArray(r.ai_tags ?? r.aiTags),
    ai_platforms: parseStringArray(r.ai_platforms ?? r.aiPlatforms),
    analyzed_at: toIsoOrNull(r.analyzed_at ?? r.analyzedAt),
    analysis_failed: Boolean(r.analysis_failed ?? r.analysisFailed),
    custom_description: r.custom_description !== undefined
      ? (r.custom_description === null ? null : String(r.custom_description))
      : (r.customDescription !== undefined ? (r.customDescription === null ? null : String(r.customDescription)) : null),
    custom_tags: customTags,
    custom_category: toTrimmedNullableString(r.custom_category ?? r.customCategory),
    category_locked: Boolean(r.category_locked ?? r.categoryLocked),
    last_edited: toIsoOrNull(r.last_edited ?? r.lastEditedAt ?? r.last_edited_at),
    subscribed_to_releases: Boolean(r.subscribed_to_releases ?? r.subscribedToReleases),
    vector_indexed_at: toIsoOrNull(r.vector_indexed_at ?? r.vectorIndexedAt),
    license,
    vector_indexed_license: null,
    description_display: null,
    tags_display: null,
  };

  return {
    record: converted,
    meta: {
      customTagsNormalizedFromEmptyArray,
      licenseCanonicalizedFromObject: hadLicenseObject,
      licenseDroppedNoAssertion: hadLicenseObject && license === null,
    },
  };
}

export function convertReleaseRecord(raw) {
  const r = asRecord(raw);
  const nested = asRecord(r.repository);
  const id = toPositiveSafeInt(r.githubId ?? r.github_id ?? r.id);
  const repoId = toPositiveSafeInt(r.repo_id ?? r.repoId ?? nested.id ?? r.repositoryGithubId ?? r.repository_github_id);
  const repoFullName = toOptionalString(r.repo_full_name ?? r.repoFullName ?? nested.full_name ?? nested.fullName) ?? '';
  const repoName = toOptionalString(r.repo_name ?? r.repoName ?? nested.name) ?? '';

  return {
    id,
    tag_name: toOptionalString(r.tag_name ?? r.tagName) ?? '',
    name: r.name === undefined || r.name === null ? null : String(r.name),
    body: r.body === undefined || r.body === null ? null : String(r.body),
    published_at: toIsoOrNull(r.published_at ?? r.publishedAt),
    html_url: toTrimmedNullableString(r.html_url ?? r.htmlUrl),
    assets: Array.isArray(r.assets) ? r.assets : (typeof r.assets === 'string' ? JSON.parse(r.assets || '[]') : []),
    zipball_url: toTrimmedNullableString(r.zipball_url ?? r.zipballUrl),
    tarball_url: toTrimmedNullableString(r.tarball_url ?? r.tarballUrl),
    repo_id: repoId,
    repo_full_name: repoFullName,
    repo_name: repoName,
    prerelease: Boolean(r.prerelease),
    draft: Boolean(r.draft),
    is_read: Boolean(r.is_read ?? r.isRead),
  };
}

export function convertCategoryRecord(raw) {
  const c = asRecord(raw);
  return {
    id: toOptionalString(c.legacyId ?? c.legacy_id ?? c.id) ?? '',
    name: toOptionalString(c.name) ?? '',
    description: c.description === undefined || c.description === null ? null : String(c.description),
    icon: toTrimmedNullableString(c.icon) ?? '📁',
    keywords: parseStringArray(c.keywords),
    color: toTrimmedNullableString(c.color),
    sort_order: toBoundedInt(c.sort_order ?? c.sortOrder, 0),
    is_custom: Boolean(c.is_custom ?? c.isCustom ?? true),
  };
}

export function convertAssetFilterRecord(raw) {
  const f = asRecord(raw);
  return {
    id: toOptionalString(f.legacyId ?? f.legacy_id ?? f.id) ?? '',
    name: toOptionalString(f.name) ?? '',
    description: f.description === undefined || f.description === null ? null : String(f.description),
    keywords: parseStringArray(f.keywords),
    platform: toTrimmedNullableString(f.platform),
    sort_order: toBoundedInt(f.sort_order ?? f.sortOrder, 0),
  };
}

function containsSecretPattern(value) {
  if (typeof value !== 'string') return false;
  return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

function isMaskedPlaceholder(value) {
  return typeof value === 'string' && (/^\*{3,}/.test(value.trim()));
}

/**
 * Filter and stringify safe settings for upstream v0.9.4 SQLite `settings` table.
 * Upstream `POST /api/sync/import` binds values directly to `better-sqlite3`, which
 * rejects JS booleans/objects/arrays, so non-string non-null values MUST be serialized.
 */
export function convertSafeSettings(rawSettings) {
  const input = asRecord(rawSettings);
  const settings = {};
  const strippedKeys = [];
  const stringifiedKeys = [];

  for (const [key, value] of Object.entries(input)) {
    if (EXCLUDED_SETTING_KEYS.has(key) || SENSITIVE_KEY_PATTERN.test(key)) {
      strippedKeys.push({ key, reason: 'excluded_or_sensitive_key' });
      continue;
    }

    if (isMaskedPlaceholder(value)) {
      strippedKeys.push({ key, reason: 'masked_secret_placeholder' });
      continue;
    }

    const serialized =
      value === null || value === undefined
        ? null
        : typeof value === 'string'
          ? value
          : typeof value === 'object'
            ? JSON.stringify(value)
            : String(value);

    if (serialized !== null && containsSecretPattern(serialized)) {
      strippedKeys.push({ key, reason: 'secret_value_pattern_detected' });
      continue;
    }

    if (value !== null && value !== undefined && typeof value !== 'string') {
      stringifiedKeys.push(key);
    }
    settings[key] = serialized;
  }

  return { settings, strippedKeys, stringifiedKeys };
}

/**
 * Convert a full NoNo Stars export (from `export-from-nono-pg.mjs` or `POST /api/nostar/sync/export`)
 * into an upstream v0.9.4 `POST /api/sync/import` payload plus a detailed migration diff report.
 */
export function convertNoStarToUpstream(rawSource, options = {}) {
  const source = asRecord(rawSource);
  const rawRepos = asArray(source.repositories);
  const rawReleases = asArray(source.releases);
  const rawCategories = asArray(source.categories);
  const rawAssetFilters = asArray(source.asset_filters ?? source.assetFilters);

  let customTagsNormalizedCount = 0;
  let licenseCanonicalizedCount = 0;
  let licenseDroppedNoAssertionCount = 0;

  const repositories = rawRepos.map((raw) => {
    const { record, meta } = convertRepositoryRecord(raw, options);
    if (meta.customTagsNormalizedFromEmptyArray) customTagsNormalizedCount += 1;
    if (meta.licenseCanonicalizedFromObject) licenseCanonicalizedCount += 1;
    if (meta.licenseDroppedNoAssertion) licenseDroppedNoAssertionCount += 1;
    return record;
  });

  const releases = rawReleases.map(convertReleaseRecord);
  const categories = rawCategories.map(convertCategoryRecord);
  const assetFilters = rawAssetFilters.map(convertAssetFilterRecord);
  const { settings, strippedKeys, stringifiedKeys } = convertSafeSettings(source.settings);

  const omittedSections = [];
  for (const section of EXCLUDED_TOP_LEVEL_SECTIONS) {
    if (section in source && source[section] !== undefined && source[section] !== null) {
      const count = Array.isArray(source[section]) ? source[section].length : 1;
      omittedSections.push({
        section,
        sourceCount: count,
        reason:
          section === 'ai_configs' || section === 'aiConfigs' || section === 'webdav_configs' || section === 'webdavConfigs'
            ? 'Excluded per plan 0.3 (reconfigure credentials in upstream; upstream SQLite also enforces NOT NULL on encrypted key columns)'
            : section === 'embedding_configs' || section === 'embeddingConfigs' || section === 'vector_search_config' || section === 'vectorSearchConfig'
              ? 'Excluded per plan 0.3 (contains API credentials and upstream POST /api/sync/import does not import vector/embedding configs)'
              : 'Excluded per plan 0.3 (GitHub account authentication must be reconfigured in upstream)',
      });
    }
  }

  const payload = {
    version: 1,
    exported_at: options.exportedAt ?? new Date().toISOString(),
    repositories,
    releases,
    categories,
    asset_filters: assetFilters,
    settings,
  };

  const diffReport = {
    sourceFormatVersion: source.version ?? 'pg-direct',
    targetUpstreamVersion: 'v0.9.4',
    targetImportEndpoint: 'POST /api/sync/import',
    generatedAt: payload.exported_at,
    counts: {
      repositories: repositories.length,
      repositoriesWithAiSummary: repositories.filter(hasNonEmptyAiSummary).length,
      repositoriesWithAiTags: repositories.filter((r) => r.ai_tags.length > 0).length,
      repositoriesWithCustomTags: repositories.filter((r) => Array.isArray(r.custom_tags) && r.custom_tags.length > 0).length,
      repositoriesWithCustomCategory: repositories.filter((r) => Boolean(r.custom_category)).length,
      repositoriesWithCustomDescription: repositories.filter((r) => Boolean(r.custom_description)).length,
      repositoriesWithStarredAt: repositories.filter((r) => Boolean(r.starred_at)).length,
      releases: releases.length,
      categories: categories.length,
      assetFilters: assetFilters.length,
      migratedSettings: Object.keys(settings).length,
      strippedSettings: strippedKeys.length,
    },
    transformations: {
      customTagsEmptyArrayToNull: customTagsNormalizedCount,
      licenseObjectToSpdxString: licenseCanonicalizedCount,
      licenseNoAssertionDroppedToNull: licenseDroppedNoAssertionCount,
      settingsSerializedToString: stringifiedKeys,
      upstreamDefaultedFields: ['description_display', 'tags_display', 'vector_indexed_license'],
    },
    omittedSections,
    strippedSettings: strippedKeys,
  };

  return { payload, diffReport };
}

/**
 * Deep audit to guarantee that NO credentials, encrypted ciphertexts, masked placeholders,
 * or forbidden config sections exist in an upstream import payload.
 */
export function assertNoCredentialsLeaked(payload) {
  const violations = [];
  const root = asRecord(payload);

  for (const section of EXCLUDED_TOP_LEVEL_SECTIONS) {
    if (section in root && root[section] !== undefined) {
      violations.push(`Forbidden top-level credential/config section present: ${section}`);
    }
  }

  // Check settings keys and values strictly
  const settings = asRecord(root.settings);
  for (const [key, value] of Object.entries(settings)) {
    if (EXCLUDED_SETTING_KEYS.has(key) || SENSITIVE_KEY_PATTERN.test(key)) {
      violations.push(`Forbidden settings key present: settings.${key}`);
    }
    if (typeof value === 'string') {
      if (isMaskedPlaceholder(value)) {
        violations.push(`Masked secret placeholder found at settings.${key}`);
      }
      if (containsSecretPattern(value)) {
        violations.push(`Credential-like token pattern found at settings.${key}`);
      }
    }
  }

  // Recursive walk for structural forbidden keys and raw token patterns anywhere in payload
  const walk = (node, path) => {
    if (typeof node === 'string') {
      if (containsSecretPattern(node)) {
        violations.push(`Credential-like token pattern found at ${path}`);
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}[${index}]`));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        const nextPath = path ? `${path}.${k}` : k;
        if (
          k.endsWith('_encrypted') ||
          k.endsWith('Encrypted') ||
          k.endsWith('_masked') ||
          k === 'api_key' ||
          k === 'apiKey' ||
          k === 'github_token' ||
          k === 'githubToken' ||
          k === 'mcp_token' ||
          k === 'api_secret' ||
          k === 'encryption_key' ||
          k === 'password' ||
          k === 'passwordHash'
        ) {
          violations.push(`Forbidden credential field present at ${nextPath}`);
        }
        walk(v, nextPath);
      }
    }
  };
  walk(root, '');

  if (violations.length > 0) {
    const error = new Error(`Credential leak check failed (${violations.length} violation(s)):\n- ${violations.join('\n- ')}`);
    error.violations = violations;
    throw error;
  }

  return { ok: true, violations: [] };
}

/**
 * Validate converted upstream payload integrity and baseline counts
 * (defaults to plan 0.1 / 0.3 baseline: 633 repositories, 613 AI summaries).
 */
export function validateUpstreamPayload(payload, options = {}) {
  const expectedRepos = options.expectedRepos ?? DEFAULT_EXPECTED_REPOSITORIES;
  const expectedAiSummaries = options.expectedAiSummaries ?? DEFAULT_EXPECTED_AI_SUMMARIES;
  const checkCounts = options.checkCounts !== false;

  const errors = [];
  const warnings = [];
  const root = asRecord(payload);
  const repos = asArray(root.repositories);
  const releases = asArray(root.releases);
  const settings = asRecord(root.settings);

  try {
    assertNoCredentialsLeaked(root);
  } catch (err) {
    errors.push(...(err.violations ?? [err.message]));
  }

  const seenIds = new Set();
  const seenFullNames = new Map();
  let aiSummaryCount = 0;

  for (let i = 0; i < repos.length; i += 1) {
    const r = asRecord(repos[i]);
    const label = `repositories[${i}]`;

    if (typeof r.id !== 'number' || !Number.isSafeInteger(r.id) || r.id <= 0) {
      errors.push(`${label}: invalid positive integer id (${String(r.id)})`);
    } else {
      if (seenIds.has(r.id)) {
        errors.push(`${label}: duplicate GitHub repository id ${r.id}`);
      }
      seenIds.add(r.id);
      if (r.id >= SYNTHETIC_ID_FLOOR) {
        warnings.push(`${label}: synthetic legacy id detected (${r.id} >= ${SYNTHETIC_ID_FLOOR}) for ${r.full_name}`);
      }
    }

    if (typeof r.name !== 'string' || !r.name.trim()) {
      errors.push(`${label} (id=${r.id}): missing non-empty name`);
    }
    if (typeof r.full_name !== 'string' || !r.full_name.trim()) {
      errors.push(`${label} (id=${r.id}): missing non-empty full_name`);
    } else {
      const normalizedFullName = r.full_name.toLowerCase();
      if (seenFullNames.has(normalizedFullName)) {
        errors.push(
          `${label} (id=${r.id}): duplicate full_name '${r.full_name}' conflicts with id=${seenFullNames.get(normalizedFullName)} (upstream SQLite UNIQUE constraint would overwrite)`
        );
      } else {
        seenFullNames.set(normalizedFullName, r.id);
      }
    }
    if (typeof r.html_url !== 'string' || !r.html_url.trim()) {
      errors.push(`${label} (id=${r.id}): missing non-empty html_url`);
    }
    if (typeof r.owner_login !== 'string' || !r.owner_login.trim()) {
      errors.push(`${label} (id=${r.id}): missing non-empty owner_login (upstream POST /api/sync/import reads flat owner_login)`);
    }

    if (hasNonEmptyAiSummary(r)) {
      aiSummaryCount += 1;
    } else if (r.analyzed_at && !r.analysis_failed) {
      warnings.push(`${label} (id=${r.id}, ${r.full_name}): analyzed_at is set but ai_summary is empty`);
    }

    if (r.custom_tags !== null && !Array.isArray(r.custom_tags)) {
      errors.push(`${label} (id=${r.id}): custom_tags must be null or string[]`);
    }
  }

  for (let i = 0; i < releases.length; i += 1) {
    const rel = asRecord(releases[i]);
    if (typeof rel.id !== 'number' || !Number.isInteger(rel.id) || rel.id <= 0) {
      errors.push(`releases[${i}]: invalid positive integer id`);
    }
    if (typeof rel.repo_id !== 'number' || !Number.isInteger(rel.repo_id) || rel.repo_id <= 0) {
      errors.push(`releases[${i}]: invalid positive integer repo_id`);
    }
    if (typeof rel.repo_full_name !== 'string' || !rel.repo_full_name.trim()) {
      errors.push(`releases[${i}]: missing non-empty repo_full_name`);
    }
    if (typeof rel.repo_name !== 'string' || !rel.repo_name.trim()) {
      errors.push(`releases[${i}]: missing non-empty repo_name`);
    }
  }

  for (const [k, v] of Object.entries(settings)) {
    if (v !== null && typeof v !== 'string') {
      errors.push(`settings.${k}: must be string or null for upstream better-sqlite3 POST /api/sync/import (got ${typeof v})`);
    }
  }

  if (checkCounts) {
    if (expectedRepos !== null && repos.length !== expectedRepos) {
      errors.push(`Repository count mismatch: expected ${expectedRepos}, got ${repos.length}`);
    }
    if (expectedAiSummaries !== null && aiSummaryCount !== expectedAiSummaries) {
      errors.push(`AI summary count mismatch: expected ${expectedAiSummaries}, got ${aiSummaryCount}`);
    }
  }

  return {
    ok: errors.length === 0,
    stats: {
      repositories: repos.length,
      aiSummaries: aiSummaryCount,
      releases: releases.length,
      categories: asArray(root.categories).length,
      assetFilters: asArray(root.asset_filters).length,
      settings: Object.keys(settings).length,
    },
    errors,
    warnings,
  };
}

/**
 * Pick a representative subset for pre-migration sample import rehearsal (plan 0.3).
 */
export function buildSamplePayload(upstreamPayload, sampleSize = 5) {
  const root = asRecord(upstreamPayload);
  const repos = asArray(root.repositories);
  const targetSize = Math.max(1, Math.min(sampleSize, repos.length));

  const picked = [];
  const pickedIds = new Set();
  const tryPick = (predicate) => {
    if (picked.length >= targetSize) return;
    const found = repos.find((r) => !pickedIds.has(r.id) && predicate(r));
    if (found) {
      picked.push(found);
      pickedIds.add(found.id);
    }
  };

  // Ensure sample exercises diverse shapes
  tryPick((r) => hasNonEmptyAiSummary(r) && Array.isArray(r.custom_tags) && r.custom_tags.length > 0);
  tryPick((r) => hasNonEmptyAiSummary(r) && Boolean(r.custom_category));
  tryPick((r) => hasNonEmptyAiSummary(r) && r.custom_tags === null && Boolean(r.license));
  tryPick((r) => !hasNonEmptyAiSummary(r));
  for (const repo of repos) {
    if (picked.length >= targetSize) break;
    if (!pickedIds.has(repo.id)) {
      picked.push(repo);
      pickedIds.add(repo.id);
    }
  }

  return {
    version: 1,
    exported_at: root.exported_at ?? new Date().toISOString(),
    repositories: picked,
    releases: [],
    categories: asArray(root.categories),
    asset_filters: asArray(root.asset_filters),
    settings: {},
  };
}

function normalizeComparableStringArray(value) {
  return parseStringArray(value);
}

function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function normalizeTimestampForCompare(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function normalizeUpstreamRepoForCompare(raw) {
  const r = asRecord(raw);
  const owner = asRecord(r.owner);
  const rawCustomTags = r.custom_tags;
  const customTags =
    rawCustomTags === undefined || rawCustomTags === null
      ? null
      : normalizeComparableStringArray(rawCustomTags);

  return {
    id: toPositiveSafeInt(r.id),
    name: toOptionalString(r.name) ?? '',
    full_name: toOptionalString(r.full_name) ?? '',
    html_url: toOptionalString(r.html_url) ?? '',
    owner_login: toOptionalString(r.owner_login ?? owner.login) ?? '',
    starred_at: normalizeTimestampForCompare(r.starred_at),
    topics: normalizeComparableStringArray(r.topics),
    ai_summary: r.ai_summary ?? null,
    ai_tags: normalizeComparableStringArray(r.ai_tags),
    ai_platforms: normalizeComparableStringArray(r.ai_platforms),
    custom_description: r.custom_description ?? null,
    custom_tags: customTags,
    custom_category: toTrimmedNullableString(r.custom_category),
    category_locked: Boolean(r.category_locked),
    subscribed_to_releases: Boolean(r.subscribed_to_releases),
    license: canonicalizeLicense(r.license),
  };
}

/**
 * Reconcile expected converted repositories against actual repositories read back
 * from upstream v0.9.4 (GET /api/repositories or POST /api/sync/export) BEFORE
 * the first online GitHub sync.
 */
export function reconcileRepositories(expectedRepos, actualRepos, options = {}) {
  const expectedCount = options.expectedRepos ?? DEFAULT_EXPECTED_REPOSITORIES;
  const expectedAiSummaries = options.expectedAiSummaries ?? DEFAULT_EXPECTED_AI_SUMMARIES;
  const checkBaselineCounts = options.checkBaselineCounts !== false;

  const expectedMap = new Map();
  for (const repo of asArray(expectedRepos)) {
    const norm = normalizeUpstreamRepoForCompare(repo);
    if (norm.id !== null) expectedMap.set(norm.id, norm);
  }

  const actualMap = new Map();
  for (const repo of asArray(actualRepos)) {
    const norm = normalizeUpstreamRepoForCompare(repo);
    if (norm.id !== null) actualMap.set(norm.id, norm);
  }

  const missingIds = [];
  const extraIds = [];
  const fieldMismatches = [];

  for (const id of expectedMap.keys()) {
    if (!actualMap.has(id)) missingIds.push(id);
  }
  for (const id of actualMap.keys()) {
    if (!expectedMap.has(id)) extraIds.push(id);
  }

  const scalarFields = [
    'name',
    'full_name',
    'html_url',
    'owner_login',
    'starred_at',
    'ai_summary',
    'custom_description',
    'custom_category',
    'category_locked',
    'subscribed_to_releases',
    'license',
  ];
  const arrayFields = ['topics', 'ai_tags', 'ai_platforms'];

  let matchedCount = 0;
  for (const [id, exp] of expectedMap.entries()) {
    const act = actualMap.get(id);
    if (!act) continue;

    const diffs = [];
    for (const field of scalarFields) {
      if (exp[field] !== act[field]) {
        diffs.push({ field, expected: exp[field], actual: act[field] });
      }
    }
    for (const field of arrayFields) {
      if (!arraysEqual(exp[field], act[field])) {
        diffs.push({ field, expected: exp[field], actual: act[field] });
      }
    }
    // custom_tags: null (unset) vs array (explicit)
    if (exp.custom_tags === null && act.custom_tags !== null) {
      diffs.push({ field: 'custom_tags', expected: null, actual: act.custom_tags });
    } else if (exp.custom_tags !== null && (act.custom_tags === null || !arraysEqual(exp.custom_tags, act.custom_tags))) {
      diffs.push({ field: 'custom_tags', expected: exp.custom_tags, actual: act.custom_tags });
    }

    if (diffs.length > 0) {
      fieldMismatches.push({ id, full_name: exp.full_name, diffs });
    } else {
      matchedCount += 1;
    }
  }

  const expectedSummaryCount = [...expectedMap.values()].filter(hasNonEmptyAiSummary).length;
  const actualSummaryCount = [...actualMap.values()].filter(hasNonEmptyAiSummary).length;
  const countErrors = [];

  if (checkBaselineCounts) {
    if (expectedCount !== null && actualMap.size !== expectedCount) {
      countErrors.push(`Actual repository count ${actualMap.size} does not match expected baseline ${expectedCount}`);
    }
    if (expectedAiSummaries !== null && actualSummaryCount !== expectedAiSummaries) {
      countErrors.push(`Actual AI summary count ${actualSummaryCount} does not match expected baseline ${expectedAiSummaries}`);
    }
  }

  const ok =
    missingIds.length === 0 &&
    extraIds.length === 0 &&
    fieldMismatches.length === 0 &&
    countErrors.length === 0;

  return {
    ok,
    summary: {
      expectedRepositories: expectedMap.size,
      actualRepositories: actualMap.size,
      exactMatches: matchedCount,
      expectedAiSummaries: expectedSummaryCount,
      actualAiSummaries: actualSummaryCount,
      missingCount: missingIds.length,
      extraCount: extraIds.length,
      fieldMismatchCount: fieldMismatches.length,
    },
    countErrors,
    missingIds,
    extraIds,
    fieldMismatches,
  };
}
