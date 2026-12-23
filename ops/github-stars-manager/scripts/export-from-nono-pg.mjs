#!/usr/bin/env node
/**
 * Read-only, credential-free Stars exporter for NoNo PostgreSQL (or existing NoStar export JSON).
 *
 * Security invariants:
 * - Opens PostgreSQL inside `BEGIN TRANSACTION READ ONLY` and NEVER writes.
 * - Explicitly selects ONLY non-credential columns from NoStar tables.
 * - NEVER queries `githubTokenEncrypted`, `NoStarAiProfile`, `NoStarWebDavConfig`,
 *   `NoStarEmbeddingConfig`, `NoStarVectorSearchConfig`, or `User` credential columns.
 * - Filters out sensitive settings keys (`github_token`, `proxy_config`, `rpc_download_config`,
 *   `repositoryIdentityAliases`, etc.) before writing the export file.
 *
 * Usage:
 *   # Mode A: Read directly from NoNo PostgreSQL (read-only)
 *   DATABASE_URL="postgresql://..." node scripts/export-from-nono-pg.mjs \
 *     --out ./exports/nono-stars-sanitized.json [--username nono | --user-id 1]
 *
 *   # Mode B: Sanitize an existing JSON obtained from POST /api/nostar/sync/export
 *   node scripts/export-from-nono-pg.mjs \
 *     --input-json ./raw-nostar-export.json --out ./exports/nono-stars-sanitized.json
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertNoCredentialsLeaked,
  convertSafeSettings,
  DEFAULT_EXPECTED_AI_SUMMARIES,
  DEFAULT_EXPECTED_REPOSITORIES,
  hasNonEmptyAiSummary,
} from './lib/migration.mjs';

function parseArgs(argv) {
  const args = {
    databaseUrl: process.env.DATABASE_URL ?? '',
    inputJson: '',
    out: '',
    userId: null,
    username: '',
    expectedRepos: DEFAULT_EXPECTED_REPOSITORIES,
    expectedAiSummaries: DEFAULT_EXPECTED_AI_SUMMARIES,
    allowCountMismatch: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--database-url') args.databaseUrl = argv[++i] ?? '';
    else if (flag === '--input-json') args.inputJson = argv[++i] ?? '';
    else if (flag === '--out') args.out = argv[++i] ?? '';
    else if (flag === '--user-id') args.userId = Number(argv[++i]);
    else if (flag === '--username') args.username = argv[++i] ?? '';
    else if (flag === '--expected-repos') args.expectedRepos = Number(argv[++i]);
    else if (flag === '--expected-ai-summaries') args.expectedAiSummaries = Number(argv[++i]);
    else if (flag === '--allow-count-mismatch') args.allowCountMismatch = true;
    else if (flag === '-h' || flag === '--help') {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return args;
}

function printUsage() {
  console.log(`Usage:
  node scripts/export-from-nono-pg.mjs --out <output.json> [--database-url <url> | --input-json <file>]
                                       [--user-id <id> | --username <name>]
                                       [--expected-repos 633] [--expected-ai-summaries 613]
                                       [--allow-count-mismatch]`);
}

async function loadPgClient() {
  try {
    const mod = await import('pg');
    return mod.Client ?? mod.default?.Client;
  } catch {
    const repoRootPg = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../node_modules/pg/lib/index.js');
    if (fs.existsSync(repoRootPg)) {
      const mod = await import(pathToFileURL(repoRootPg).href);
      return mod.Client ?? mod.default?.Client;
    }
    throw new Error('Could not load `pg` module. Run from the NoNo repository with dependencies installed or use --input-json.');
  }
}

export async function exportSanitizedFromPostgres({ databaseUrl, userId = null, username = '' }) {
  if (!databaseUrl) {
    throw new Error('DATABASE_URL or --database-url is required when exporting from PostgreSQL.');
  }
  const Client = await loadPgClient();
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query('BEGIN TRANSACTION READ ONLY');

    let resolvedUserId = userId;
    if (resolvedUserId === null && username) {
      const userRes = await client.query(
        'SELECT "id", "username" FROM "User" WHERE "username" = $1 LIMIT 1',
        [username]
      );
      if (userRes.rows.length === 0) {
        throw new Error(`User not found: ${username}`);
      }
      resolvedUserId = Number(userRes.rows[0].id);
    }

    if (resolvedUserId === null) {
      const accountsRes = await client.query(
        'SELECT DISTINCT "userId" FROM "NoStarRepository" ORDER BY "userId" ASC'
      );
      if (accountsRes.rows.length === 0) {
        throw new Error('No rows found in "NoStarRepository". Specify --user-id or --username if expecting an empty export.');
      }
      if (accountsRes.rows.length > 1) {
        throw new Error(
          `Multiple users found in "NoStarRepository" (${accountsRes.rows.map((r) => r.userId).join(', ')}). Specify --user-id or --username explicitly.`
        );
      }
      resolvedUserId = Number(accountsRes.rows[0].userId);
    }

    // Explicitly select ONLY non-credential columns.
    const [reposRes, releasesRes, categoriesRes, assetFiltersRes, settingsRes] = await Promise.all([
      client.query(
        `SELECT
           "githubId", "name", "fullName", "description", "htmlUrl",
           "licenseKey", "licenseName", "licenseSpdxId",
           "stargazersCount", "language",
           "githubCreatedAt", "githubUpdatedAt", "githubPushedAt", "starredAt",
           "ownerLogin", "ownerAvatarUrl", "topics",
           "aiSummary", "aiTags", "aiPlatforms", "analyzedAt", "analysisFailed",
           "customDescription", "customTags", "customCategory", "categoryLocked",
           "lastEditedAt", "subscribedToReleases", "vectorIndexedAt"
         FROM "NoStarRepository"
         WHERE "userId" = $1
         ORDER BY "id" ASC`,
        [resolvedUserId]
      ),
      client.query(
        `SELECT
           rel."githubId", rel."tagName", rel."name", rel."body", rel."publishedAt",
           rel."htmlUrl", rel."assets", rel."zipballUrl", rel."tarballUrl",
           rel."repoFullName", rel."repoName", rel."prerelease", rel."draft", rel."isRead",
           repo."githubId" AS "repositoryGithubId"
         FROM "NoStarRelease" rel
         JOIN "NoStarRepository" repo ON repo."id" = rel."repositoryId"
         WHERE rel."userId" = $1
         ORDER BY rel."id" ASC`,
        [resolvedUserId]
      ),
      client.query(
        `SELECT "id", "legacyId", "name", "description", "icon", "keywords", "color", "sortOrder", "isCustom"
         FROM "NoStarCategory"
         WHERE "userId" = $1
         ORDER BY "sortOrder" ASC, "id" ASC`,
        [resolvedUserId]
      ),
      client.query(
        `SELECT "id", "legacyId", "name", "description", "keywords", "platform", "sortOrder"
         FROM "NoStarAssetFilter"
         WHERE "userId" = $1
         ORDER BY "sortOrder" ASC, "id" ASC`,
        [resolvedUserId]
      ),
      client.query(
        `SELECT "key", "value"
         FROM "NoStarSetting"
         WHERE "userId" = $1
         ORDER BY "key" ASC`,
        [resolvedUserId]
      ),
    ]);

    await client.query('COMMIT');

    const rawSettings = Object.fromEntries(settingsRes.rows.map((row) => [row.key, row.value]));
    const { settings, strippedKeys } = convertSafeSettings(rawSettings);

    return {
      version: 'nono-pg-sanitized-1',
      exported_at: new Date().toISOString(),
      source_user_id: resolvedUserId,
      repositories: reposRes.rows.map((row) => ({
        id: Number(row.githubId),
        name: row.name,
        full_name: row.fullName,
        description: row.description,
        html_url: row.htmlUrl,
        license: row.licenseKey || row.licenseName || row.licenseSpdxId
          ? { key: row.licenseKey, name: row.licenseName, spdx_id: row.licenseSpdxId }
          : null,
        stargazers_count: row.stargazersCount,
        language: row.language,
        created_at: row.githubCreatedAt instanceof Date ? row.githubCreatedAt.toISOString() : row.githubCreatedAt,
        updated_at: row.githubUpdatedAt instanceof Date ? row.githubUpdatedAt.toISOString() : row.githubUpdatedAt,
        pushed_at: row.githubPushedAt instanceof Date ? row.githubPushedAt.toISOString() : row.githubPushedAt,
        starred_at: row.starredAt instanceof Date ? row.starredAt.toISOString() : row.starredAt,
        owner_login: row.ownerLogin,
        owner_avatar_url: row.ownerAvatarUrl,
        topics: row.topics ?? [],
        ai_summary: row.aiSummary,
        ai_tags: row.aiTags ?? [],
        ai_platforms: row.aiPlatforms ?? [],
        analyzed_at: row.analyzedAt instanceof Date ? row.analyzedAt.toISOString() : row.analyzedAt,
        analysis_failed: Boolean(row.analysisFailed),
        custom_description: row.customDescription,
        custom_tags: row.customTags ?? [],
        custom_category: row.customCategory,
        category_locked: Boolean(row.categoryLocked),
        last_edited: row.lastEditedAt instanceof Date ? row.lastEditedAt.toISOString() : row.lastEditedAt,
        subscribed_to_releases: Boolean(row.subscribedToReleases),
        vector_indexed_at: row.vectorIndexedAt instanceof Date ? row.vectorIndexedAt.toISOString() : row.vectorIndexedAt,
      })),
      releases: releasesRes.rows.map((row) => ({
        id: Number(row.githubId),
        tag_name: row.tagName,
        name: row.name,
        body: row.body,
        published_at: row.publishedAt instanceof Date ? row.publishedAt.toISOString() : row.publishedAt,
        html_url: row.htmlUrl,
        assets: row.assets ?? [],
        zipball_url: row.zipballUrl,
        tarball_url: row.tarballUrl,
        repo_id: Number(row.repositoryGithubId),
        repo_full_name: row.repoFullName,
        repo_name: row.repoName,
        prerelease: Boolean(row.prerelease),
        draft: Boolean(row.draft),
        is_read: Boolean(row.isRead),
      })),
      categories: categoriesRes.rows.map((row) => ({
        id: row.legacyId || row.id,
        name: row.name,
        description: row.description,
        icon: row.icon,
        keywords: row.keywords ?? [],
        color: row.color,
        sort_order: row.sortOrder,
        is_custom: Boolean(row.isCustom),
      })),
      asset_filters: assetFiltersRes.rows.map((row) => ({
        id: row.legacyId || row.id,
        name: row.name,
        description: row.description,
        keywords: row.keywords ?? [],
        platform: row.platform,
        sort_order: row.sortOrder,
      })),
      settings,
      stripped_settings_keys: strippedKeys.map((item) => item.key),
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    await client.end();
  }
}

export function sanitizeExistingNoStarExport(rawInput) {
  const { settings, strippedKeys } = convertSafeSettings(rawInput.settings ?? {});
  return {
    version: 'nono-export-sanitized-1',
    exported_at: rawInput.exported_at ?? new Date().toISOString(),
    repositories: Array.isArray(rawInput.repositories) ? rawInput.repositories : [],
    releases: Array.isArray(rawInput.releases) ? rawInput.releases : [],
    categories: Array.isArray(rawInput.categories) ? rawInput.categories : [],
    asset_filters: Array.isArray(rawInput.asset_filters ?? rawInput.assetFilters)
      ? (rawInput.asset_filters ?? rawInput.assetFilters)
      : [],
    settings,
    stripped_settings_keys: strippedKeys.map((item) => item.key),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out) {
    throw new Error('--out <output.json> is required.');
  }

  let sanitized;
  if (args.inputJson) {
    const raw = JSON.parse(fs.readFileSync(args.inputJson, 'utf8'));
    sanitized = sanitizeExistingNoStarExport(raw);
  } else {
    sanitized = await exportSanitizedFromPostgres({
      databaseUrl: args.databaseUrl,
      userId: args.userId,
      username: args.username,
    });
  }

  assertNoCredentialsLeaked(sanitized);

  const repoCount = sanitized.repositories.length;
  const aiSummaryCount = sanitized.repositories.filter(hasNonEmptyAiSummary).length;

  if (!args.allowCountMismatch) {
    if (repoCount !== args.expectedRepos || aiSummaryCount !== args.expectedAiSummaries) {
      throw new Error(
        `Count mismatch against baseline: got ${repoCount} repositories (expected ${args.expectedRepos}) and ${aiSummaryCount} AI summaries (expected ${args.expectedAiSummaries}). Re-run with --allow-count-mismatch or updated --expected-* flags after confirming the frozen pre-cutover manifest.`
      );
    }
  }

  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  const serialized = `${JSON.stringify(sanitized, null, 2)}\n`;
  fs.writeFileSync(args.out, serialized, { mode: 0o600 });
  const sha256 = crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');
  fs.writeFileSync(`${args.out}.sha256`, `${sha256}  ${path.basename(args.out)}\n`, { mode: 0o600 });

  console.log(
    JSON.stringify(
      {
        status: 'exported',
        out: args.out,
        sha256,
        repositories: repoCount,
        aiSummaries: aiSummaryCount,
        releases: sanitized.releases.length,
        categories: sanitized.categories.length,
        assetFilters: sanitized.asset_filters.length,
        settings: Object.keys(sanitized.settings).length,
        strippedSettingsKeys: sanitized.stripped_settings_keys,
      },
      null,
      2
    )
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  main().catch((err) => {
    console.error(`[export-from-nono-pg] ERROR: ${err.message}`);
    process.exit(1);
  });
}
