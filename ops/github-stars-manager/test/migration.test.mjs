import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import {
  assertNoCredentialsLeaked,
  buildSamplePayload,
  canonicalizeLicense,
  convertNoStarToUpstream,
  DEFAULT_EXPECTED_AI_SUMMARIES,
  DEFAULT_EXPECTED_REPOSITORIES,
  reconcileRepositories,
  SYNTHETIC_ID_FLOOR,
  validateUpstreamPayload,
} from '../scripts/lib/migration.mjs';
import { sanitizeExistingNoStarExport } from '../scripts/export-from-nono-pg.mjs';
import { runConvert, runImport, runVerify } from '../scripts/migrate-stars.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Create an in-memory SQLite + HTTP mock server faithful to upstream
 * AmintaCCCP/GithubStarsManager v0.9.4 (`server/src/db/schema.ts`,
 * `server/src/routes/sync.ts`, `server/src/routes/repositories.ts`,
 * `server/src/middleware/auth.ts`).
 */
function createUpstreamV094MockServer({ apiSecret = 'test-api-secret-64hex', authRequired = true } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE repositories (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      full_name TEXT NOT NULL UNIQUE,
      description TEXT,
      html_url TEXT NOT NULL,
      stargazers_count INTEGER DEFAULT 0,
      language TEXT,
      created_at TEXT,
      updated_at TEXT,
      pushed_at TEXT,
      starred_at TEXT,
      owner_login TEXT NOT NULL,
      owner_avatar_url TEXT,
      topics TEXT,
      ai_summary TEXT,
      ai_tags TEXT,
      ai_platforms TEXT,
      analyzed_at TEXT,
      analysis_failed INTEGER DEFAULT 0,
      custom_description TEXT,
      custom_tags TEXT,
      custom_category TEXT,
      category_locked INTEGER DEFAULT 0,
      last_edited TEXT,
      subscribed_to_releases INTEGER DEFAULT 0,
      vector_indexed_at TEXT,
      license TEXT,
      vector_indexed_license TEXT,
      description_display TEXT,
      tags_display TEXT
    );
    CREATE TABLE releases (
      id INTEGER PRIMARY KEY,
      tag_name TEXT NOT NULL,
      name TEXT,
      body TEXT,
      published_at TEXT,
      html_url TEXT,
      assets TEXT,
      repo_id INTEGER NOT NULL,
      repo_full_name TEXT NOT NULL,
      repo_name TEXT NOT NULL,
      prerelease INTEGER DEFAULT 0,
      draft INTEGER DEFAULT 0,
      is_read INTEGER DEFAULT 0,
      zipball_url TEXT,
      tarball_url TEXT
    );
    CREATE TABLE categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      icon TEXT NOT NULL DEFAULT '📁',
      keywords TEXT,
      color TEXT,
      sort_order INTEGER DEFAULT 0,
      is_custom INTEGER DEFAULT 1
    );
    CREATE TABLE asset_filters (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      keywords TEXT,
      platform TEXT,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', version: '0.1.0', authRequired, profilesSupported: true }));
      return;
    }

    if (authRequired) {
      const auth = req.headers.authorization ?? '';
      if (auth !== `Bearer ${apiSecret}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized', code: 'UNAUTHORIZED' }));
        return;
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/sync/import') {
      let rawBody = '';
      req.on('data', (chunk) => { rawBody += chunk; });
      req.on('end', () => {
        try {
          const data = JSON.parse(rawBody);
          const counts = {};
          db.exec('BEGIN');
          try {
            if (Array.isArray(data.repositories) && data.repositories.length > 0) {
              const stmt = db.prepare(`
                INSERT OR REPLACE INTO repositories (
                  id, name, full_name, description, html_url, stargazers_count, language,
                  created_at, updated_at, pushed_at, starred_at,
                  owner_login, owner_avatar_url, topics,
                  ai_summary, ai_tags, ai_platforms, analyzed_at, analysis_failed,
                  custom_description, custom_tags, custom_category, category_locked, last_edited,
                  subscribed_to_releases, vector_indexed_at, license, vector_indexed_license,
                  description_display, tags_display
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              `);
              for (const r of data.repositories) {
                if (!r.id || typeof r.id !== 'number') {
                  throw new Error('Invalid repository id');
                }
                const licenseVal = canonicalizeLicense(r.license);
                stmt.run(
                  r.id, r.name, r.full_name, r.description ?? null,
                  r.html_url, r.stargazers_count ?? 0, r.language ?? null,
                  r.created_at ?? null, r.updated_at ?? null, r.pushed_at ?? null,
                  r.starred_at ?? null,
                  r.owner_login ?? '', r.owner_avatar_url ?? null,
                  typeof r.topics === 'string' ? r.topics : JSON.stringify(r.topics ?? []),
                  r.ai_summary ?? null,
                  typeof r.ai_tags === 'string' ? r.ai_tags : JSON.stringify(r.ai_tags ?? []),
                  typeof r.ai_platforms === 'string' ? r.ai_platforms : JSON.stringify(r.ai_platforms ?? []),
                  r.analyzed_at ?? null, r.analysis_failed ? 1 : 0,
                  r.custom_description ?? null,
                  typeof r.custom_tags === 'string' ? r.custom_tags : (r.custom_tags == null ? null : JSON.stringify(r.custom_tags)),
                  r.custom_category ?? null,
                  (r.category_locked === true || r.category_locked === 1) ? 1 : 0,
                  r.last_edited ?? null,
                  r.subscribed_to_releases ? 1 : 0,
                  r.vector_indexed_at ?? null,
                  licenseVal,
                  r.vector_indexed_license ?? null,
                  r.description_display ?? null,
                  r.tags_display ?? null,
                );
              }
              counts.repositories = data.repositories.length;
            }
            if (data.settings && typeof data.settings === 'object') {
              const sStmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
              let sCount = 0;
              for (const [k, v] of Object.entries(data.settings)) {
                // Mirror upstream better-sqlite3 strictness: reject booleans/objects/arrays!
                if (v !== null && v !== undefined && typeof v !== 'string' && typeof v !== 'number') {
                  throw new TypeError(`SQLite3 can only bind strings/numbers/null; got ${typeof v} for settings.${k}`);
                }
                sStmt.run(k, v ?? null);
                sCount += 1;
              }
              counts.settings = sCount;
            }
            db.exec('COMMIT');
          } catch (innerErr) {
            db.exec('ROLLBACK');
            throw innerErr;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ imported: counts }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message, code: 'IMPORT_DATA_FAILED' }));
        }
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/repositories') {
      const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10));
      const limit = Math.min(10000, Math.max(1, parseInt(url.searchParams.get('limit') || '100', 10)));
      const offset = (page - 1) * limit;
      const rows = db.prepare('SELECT * FROM repositories ORDER BY stargazers_count DESC LIMIT ? OFFSET ?').all(limit, offset);
      const total = db.prepare('SELECT COUNT(*) as total FROM repositories').get().total;
      // Mirror upstream transformRepo (`server/src/routes/repositories.ts`)
      const repositories = rows.map((row) => ({
        id: row.id,
        name: row.name,
        full_name: row.full_name,
        description: row.description,
        html_url: row.html_url,
        stargazers_count: row.stargazers_count,
        language: row.language,
        created_at: row.created_at,
        updated_at: row.updated_at,
        pushed_at: row.pushed_at,
        starred_at: row.starred_at,
        owner: { login: row.owner_login, avatar_url: row.owner_avatar_url },
        topics: JSON.parse(row.topics || '[]'),
        ai_summary: row.ai_summary,
        ai_tags: JSON.parse(row.ai_tags || '[]'),
        ai_platforms: JSON.parse(row.ai_platforms || '[]'),
        analyzed_at: row.analyzed_at,
        analysis_failed: Boolean(row.analysis_failed),
        custom_description: row.custom_description,
        custom_tags: row.custom_tags ? JSON.parse(row.custom_tags) : undefined,
        custom_category: row.custom_category ?? undefined,
        category_locked: Boolean(row.category_locked),
        description_display: row.description_display ?? null,
        tags_display: row.tags_display ?? null,
        last_edited: row.last_edited,
        subscribed_to_releases: Boolean(row.subscribed_to_releases),
        vector_indexed_at: row.vector_indexed_at ?? undefined,
        license: row.license ?? null,
        vector_indexed_license: row.vector_indexed_license ?? null,
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ repositories, total, page, limit }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  });

  return {
    db,
    server,
    async start() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      return `http://127.0.0.1:${port}`;
    },
    async stop() {
      await new Promise((resolve) => server.close(resolve));
      db.close();
    },
  };
}

/**
 * Generate a realistic synthetic NoNo `exportNoStarData` (v2) fixture matching the
 * plan 0.1 baseline: 633 repositories, 613 AI summaries, 0 categories, 0 releases,
 * plus credential-bearing sections that must be stripped cleanly.
 */
function buildSyntheticNoStarExport({ totalRepos = 633, aiSummaries = 613 } = {}) {
  const repositories = [];
  for (let i = 1; i <= totalRepos; i += 1) {
    const hasSummary = i <= aiSummaries;
    const license =
      i % 5 === 0
        ? { key: 'other', name: 'Other', spdx_id: 'NOASSERTION' }
        : i % 4 === 0
          ? null
          : i % 2 === 0
            ? { key: 'mit', name: 'MIT License', spdx_id: 'MIT' }
            : { key: 'apache-2.0', name: 'Apache License 2.0', spdx_id: 'Apache-2.0' };

    repositories.push({
      id: 10_000_000 + i,
      name: `repo-${i}`,
      full_name: `owner-${i % 25}/repo-${i}`,
      description: `Sample description for repo ${i}`,
      html_url: `https://github.com/owner-${i % 25}/repo-${i}`,
      stargazers_count: (totalRepos - i) * 10,
      language: i % 3 === 0 ? 'TypeScript' : i % 3 === 1 ? 'Rust' : 'Go',
      license,
      created_at: '2024-01-01T00:00:00.000Z',
      updated_at: '2026-10-01T00:00:00.000Z',
      pushed_at: '2026-11-15T12:00:00.000Z',
      starred_at: `2026-06-${String((i % 28) + 1).padStart(2, '0')}T08:30:00.000Z`,
      owner_login: `owner-${i % 25}`,
      owner_avatar_url: `https://avatars.githubusercontent.com/u/${1000 + (i % 25)}?v=4`,
      owner: {
        login: `owner-${i % 25}`,
        avatar_url: `https://avatars.githubusercontent.com/u/${1000 + (i % 25)}?v=4`,
      },
      topics: ['self-hosted', i % 2 === 0 ? 'cli' : 'web'],
      ai_summary: hasSummary ? `AI 摘要 #${i}：用于管理与检索开源项目的工具。` : null,
      ai_tags: hasSummary ? ['效率工具', `tag-${i % 7}`] : [],
      ai_platforms: hasSummary ? ['linux', 'web'] : [],
      analyzed_at: hasSummary ? '2026-11-20T09:00:00.000Z' : null,
      analysis_failed: false,
      custom_description: i === 1 ? '自定义备注：核心工具' : null,
      // NoNo PG returns `[]` for untouched repos; only a few have explicit custom tags
      custom_tags: i <= 3 ? ['favorite', 'pinned'] : [],
      custom_category: i <= 5 ? 'dev-tools' : null,
      category_locked: i <= 2,
      last_edited: i <= 5 ? '2026-12-01T10:00:00.000Z' : null,
      subscribed_to_releases: i === 10,
      vector_indexed_at: null,
    });
  }

  return {
    version: 2,
    exported_at: '2026-12-23T02:00:00.000Z',
    repositories,
    releases: [],
    categories: [],
    asset_filters: [],
    // Credential-bearing sections present in NoNo export that MUST be stripped:
    ai_configs: [
      {
        id: 'ai-1',
        name: 'OpenAI',
        api_type: 'openai',
        base_url: 'https://api.openai.com/v1',
        api_key_masked: '***9876',
        model: 'gpt-4o-mini',
        is_active: true,
      },
    ],
    webdav_configs: [
      {
        id: 'wd-1',
        name: 'Nextcloud',
        url: 'https://dav.example.com',
        username: 'alice',
        password_masked: '***4321',
        path: '/stars',
        is_active: true,
      },
    ],
    embedding_configs: [
      {
        id: 'emb-1',
        name: 'Embedding',
        api_type: 'openai',
        base_url: 'https://api.openai.com/v1',
        api_key_masked: '***1111',
        model: 'text-embedding-3-small',
        dimensions: 1536,
        is_active: true,
      },
    ],
    vector_search_config: {
      enabled: true,
      worker_url: 'https://vec.example.workers.dev',
      auth_token_masked: '***2222',
      embedding_config_id: 'emb-1',
      index_mode: 'readme',
      readme_max_chars: 6000,
    },
    settings: {
      github_token: '***abcd',
      github_token_status: 'ok',
      proxy_config: { enabled: true, host: '127.0.0.1', port: 7890, password_masked: '***9999' },
      rpc_download_config: { enabled: true, host: '127.0.0.1', port: 6800, secret_masked: '***8888' },
      mcp_enabled: '1',
      mcp_token: 'gsm_mcp_should_never_migrate',
      repositoryIdentityAliases: { '100000000001': 10000001 },
      releaseSubscriptions: [10000010],
      theme: 'dark',
      autoSync: false,
    },
  };
}

test('full 633-repo / 613-AI-summary end-to-end migration rehearsal against mock upstream v0.9.4', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-migration-test-'));
  const rawPath = path.join(tmpDir, 'nono-raw.json');
  const sanitizedPath = path.join(tmpDir, 'nono-sanitized.json');
  const upstreamPath = path.join(tmpDir, 'upstream-import.json');
  const samplePath = path.join(tmpDir, 'upstream-import.sample.json');
  const diffReportPath = path.join(tmpDir, 'diff-report.json');
  const verifyReportPath = path.join(tmpDir, 'verify-report.json');

  const rawExport = buildSyntheticNoStarExport({
    totalRepos: DEFAULT_EXPECTED_REPOSITORIES,
    aiSummaries: DEFAULT_EXPECTED_AI_SUMMARIES,
  });
  fs.writeFileSync(rawPath, JSON.stringify(rawExport, null, 2));

  // Step 1: Sanitize existing NoNo export (no credentials)
  const sanitized = sanitizeExistingNoStarExport(rawExport);
  assertNoCredentialsLeaked(sanitized);
  fs.writeFileSync(sanitizedPath, JSON.stringify(sanitized, null, 2));

  // Step 2: Convert -> upstream v0.9.4 payload + 5-repo sample + diff report
  const convertResult = await runConvert({
    input: sanitizedPath,
    out: upstreamPath,
    'sample-out': samplePath,
    'sample-size': '5',
    report: diffReportPath,
  });
  assert.equal(convertResult.status, 'converted');
  assert.equal(convertResult.counts.repositories, 633);
  assert.equal(convertResult.counts.repositoriesWithAiSummary, 613);
  assert.equal(convertResult.counts.releases, 0);
  assert.equal(convertResult.counts.categories, 0);
  assert.ok(fs.existsSync(`${upstreamPath}.sha256`));
  assert.ok(fs.existsSync(`${samplePath}.sha256`));

  const diffReport = JSON.parse(fs.readFileSync(diffReportPath, 'utf8'));
  assert.equal(diffReport.transformations.customTagsEmptyArrayToNull, 630);
  assert.equal(diffReport.validation.ok, true);

  // Step 3: Start mock upstream v0.9.4 server (with Bearer auth)
  const apiSecret = 'e2e-test-secret-0123456789abcdef';
  const mock = createUpstreamV094MockServer({ apiSecret });
  const baseUrl = await mock.start();

  try {
    // 3a. Import 5-repo sample first
    const sampleImport = await runImport({
      input: samplePath,
      'base-url': baseUrl,
      'api-secret': apiSecret,
      sample: true,
    });
    assert.equal(sampleImport.status, 'imported');
    assert.equal(sampleImport.imported.repositories, 5);

    // 3b. Import full 633-repo dataset
    const fullImport = await runImport({
      input: upstreamPath,
      'base-url': baseUrl,
      'api-secret': apiSecret,
    });
    assert.equal(fullImport.status, 'imported');
    assert.equal(fullImport.imported.repositories, 633);

    // 3c. Verify SQLite custom_tags NULL vs '["favorite","pinned"]' semantics directly
    const untouchedRow = mock.db.prepare('SELECT custom_tags, license FROM repositories WHERE id = ?').get(10_000_004);
    assert.equal(untouchedRow.custom_tags, null, 'Empty NoNo customTags [] must be stored as NULL so upstream does not hide tags');
    assert.equal(untouchedRow.license, null);

    const noAssertionRow = mock.db.prepare('SELECT license FROM repositories WHERE id = ?').get(10_000_005);
    assert.equal(noAssertionRow.license, null, 'NOASSERTION / Other license must canonicalize to null');

    const customTaggedRow = mock.db.prepare('SELECT custom_tags FROM repositories WHERE id = ?').get(10_000_001);
    assert.deepEqual(JSON.parse(customTaggedRow.custom_tags), ['favorite', 'pinned']);

    // 3d. Verify non-string settings serialized cleanly into SQLite
    const relSubsRow = mock.db.prepare('SELECT value FROM settings WHERE key = ?').get('releaseSubscriptions');
    assert.equal(relSubsRow.value, '[10000010]');
    const autoSyncRow = mock.db.prepare('SELECT value FROM settings WHERE key = ?').get('autoSync');
    assert.equal(autoSyncRow.value, 'false');

    // 3e. Verify ZERO credential keys in SQLite settings
    const allSettings = mock.db.prepare('SELECT key FROM settings').all().map((r) => r.key);
    assert.deepEqual(allSettings.sort(), ['autoSync', 'releaseSubscriptions', 'theme']);

    // Step 4: Reconcile all 633 repos & 613 AI summaries over HTTP API before any online GitHub sync
    const verifyResult = await runVerify({
      expected: upstreamPath,
      'base-url': baseUrl,
      'api-secret': apiSecret,
      report: verifyReportPath,
    });
    assert.equal(verifyResult.ok, true);
    assert.equal(verifyResult.summary.expectedRepositories, 633);
    assert.equal(verifyResult.summary.actualRepositories, 633);
    assert.equal(verifyResult.summary.exactMatches, 633);
    assert.equal(verifyResult.summary.expectedAiSummaries, 613);
    assert.equal(verifyResult.summary.actualAiSummaries, 613);
    assert.equal(verifyResult.missingIds.length, 0);
    assert.equal(verifyResult.extraIds.length, 0);
    assert.equal(verifyResult.fieldMismatches.length, 0);
  } finally {
    await mock.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('credential stripping and leak detection catch forbidden sections, masked secrets, and raw tokens', () => {
  const raw = buildSyntheticNoStarExport({ totalRepos: 3, aiSummaries: 2 });
  raw.settings.custom_token = 'ghp_1234567890abcdefghij1234567890abcd';
  raw.settings.leaked_note = 'github_pat_11AAAAAA0123456789abcdef_0123456789abcdef';
  raw.settings.masked_field = '***9876';

  const { payload, diffReport } = convertNoStarToUpstream(raw);
  assert.doesNotThrow(() => assertNoCredentialsLeaked(payload));
  assert.equal('ai_configs' in payload, false);
  assert.equal('webdav_configs' in payload, false);
  assert.equal('embedding_configs' in payload, false);
  assert.equal('vector_search_config' in payload, false);
  assert.equal('github_token' in payload.settings, false);
  assert.equal('proxy_config' in payload.settings, false);
  assert.equal('rpc_download_config' in payload.settings, false);
  assert.equal('mcp_token' in payload.settings, false);
  assert.equal('custom_token' in payload.settings, false);
  assert.equal('leaked_note' in payload.settings, false);
  assert.equal('masked_field' in payload.settings, false);
  assert.equal(diffReport.omittedSections.length, 4);

  // Injecting a raw GitHub PAT or forbidden field MUST be rejected by assertNoCredentialsLeaked
  const poisoned = structuredClone(payload);
  poisoned.repositories[0].custom_description = 'oops ghp_1234567890abcdefghij1234567890abcd';
  assert.throws(() => assertNoCredentialsLeaked(poisoned), /Credential leak check failed/);

  const poisonedSection = structuredClone(payload);
  poisonedSection.ai_configs = [{ id: 'x', api_key_masked: '***1234' }];
  assert.throws(() => assertNoCredentialsLeaked(poisonedSection), /Forbidden top-level credential/);
});

test('validation detects count mismatch, duplicate id, case-insensitive duplicate full_name, and synthetic IDs', () => {
  const raw = buildSyntheticNoStarExport({ totalRepos: 632, aiSummaries: 612 });
  const { payload } = convertNoStarToUpstream(raw);
  const countCheck = validateUpstreamPayload(payload);
  assert.equal(countCheck.ok, false);
  assert.ok(countCheck.errors.some((e) => e.includes('expected 633, got 632')));
  assert.ok(countCheck.errors.some((e) => e.includes('expected 613, got 612')));

  // Duplicate case-insensitive full_name & synthetic ID warning
  const dupPayload = buildSamplePayload(payload, 3);
  dupPayload.repositories[1].full_name = dupPayload.repositories[0].full_name.toUpperCase();
  dupPayload.repositories[2].id = SYNTHETIC_ID_FLOOR + 42;
  const dupCheck = validateUpstreamPayload(dupPayload, { checkCounts: false });
  assert.equal(dupCheck.ok, false);
  assert.ok(dupCheck.errors.some((e) => e.includes('duplicate full_name')));
  assert.ok(dupCheck.warnings.some((w) => w.includes('synthetic legacy id')));
});

test('reconcileRepositories detects missing repo, mutated AI summary, and mutated tags', () => {
  const raw = buildSyntheticNoStarExport({ totalRepos: 5, aiSummaries: 4 });
  const { payload } = convertNoStarToUpstream(raw);
  const actual = structuredClone(payload.repositories);

  // Drop repo #5, mutate AI summary on #1, mutate ai_tags on #2
  actual.pop();
  actual[0].ai_summary = '被篡改的摘要';
  actual[1].ai_tags = ['wrong-tag'];

  const report = reconcileRepositories(payload.repositories, actual, {
    expectedRepos: 5,
    expectedAiSummaries: 4,
  });
  assert.equal(report.ok, false);
  assert.deepEqual(report.missingIds, [payload.repositories[4].id]);
  assert.equal(report.fieldMismatches.length, 2);
  assert.equal(report.fieldMismatches[0].diffs[0].field, 'ai_summary');
  assert.equal(report.fieldMismatches[1].diffs[0].field, 'ai_tags');
});

test('import and verify enforce Bearer API_SECRET and reject insecure no-auth targets', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-auth-test-'));
  const sampleFile = path.join(tmpDir, 'sample.json');
  const raw = buildSyntheticNoStarExport({ totalRepos: 2, aiSummaries: 2 });
  const { payload } = convertNoStarToUpstream(raw);
  fs.writeFileSync(sampleFile, JSON.stringify(payload));

  const authedMock = createUpstreamV094MockServer({ apiSecret: 'correct-secret', authRequired: true });
  const authedUrl = await authedMock.start();
  const insecureMock = createUpstreamV094MockServer({ authRequired: false });
  const insecureUrl = await insecureMock.start();

  try {
    await assert.rejects(
      () => runImport({ input: sampleFile, 'base-url': authedUrl, 'api-secret': 'wrong-secret', sample: true }),
      /401/
    );
    await assert.rejects(
      () => runImport({ input: sampleFile, 'base-url': insecureUrl, 'api-secret': 'any', sample: true }),
      /authRequired=false/
    );
    await assert.rejects(
      () => runVerify({ expected: sampleFile, 'base-url': authedUrl, 'api-secret': 'wrong-secret', 'allow-count-mismatch': true }),
      /401/
    );
  } finally {
    await authedMock.stop();
    await insecureMock.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PostgreSQL exporter script enforces READ ONLY and never queries encrypted credential columns', () => {
  const source = fs.readFileSync(path.join(ROOT_DIR, 'scripts/export-from-nono-pg.mjs'), 'utf8');
  assert.match(source, /BEGIN TRANSACTION READ ONLY/);
  // Extract all SQL query template literals / strings
  const sqlBlocks = source.match(/`SELECT[\s\S]*?`/g) ?? [];
  assert.ok(sqlBlocks.length >= 4, 'Expected explicit SELECT queries for NoStar tables');
  const combinedSql = sqlBlocks.join('\n');
  const forbidden = [
    'githubTokenEncrypted',
    'apiKeyEncrypted',
    'passwordEncrypted',
    'authTokenEncrypted',
    'NoStarAiProfile',
    'NoStarWebDavConfig',
    'NoStarEmbeddingConfig',
    'NoStarVectorSearchConfig',
    'passwordHash',
    'llmApiKey',
  ];
  for (const col of forbidden) {
    assert.equal(combinedSql.includes(col), false, `SQL must never reference sensitive column/table: ${col}`);
  }
});

test('deployment config, .env.example, reverse proxy snippet, and backup/restore scripts satisfy plan 0.1 & 0.3', () => {
  const compose = fs.readFileSync(path.join(ROOT_DIR, 'docker-compose.yml'), 'utf8');
  const envExample = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8');
  const nginxConf = fs.readFileSync(path.join(ROOT_DIR, 'reverse-proxy.nginx.conf.example'), 'utf8');

  // Official upstream v0.9.4 fullstack image + verified OCI digest
  assert.match(
    compose,
    /ghcr\.io\/amintacccp\/github-stars-manager-fullstack:v0\.9\.4@sha256:24086b00d974dfaed4c9e8f27bffdb1f8cc9f4085673e99b6464e92725b5bab6/
  );
  // Loopback binding on 18097
  assert.match(compose, /127\.0\.0\.1.*18097.*:3000/);
  // Required API_SECRET and ENCRYPTION_KEY
  assert.match(compose, /API_SECRET:\s*\$\{API_SECRET:\?/);
  assert.match(compose, /ENCRYPTION_KEY:\s*\$\{ENCRYPTION_KEY:\?/);
  // Persistent /app/data volume and memory limit for 1o
  assert.match(compose, /backend-data:\/app\/data/);
  assert.match(compose, /mem_limit:/);
  assert.match(compose, /TRUST_PROXY:/);

  // .env.example must not contain real hex secrets
  assert.match(envExample, /API_SECRET=REPLACE_WITH_/);
  assert.match(envExample, /ENCRYPTION_KEY=REPLACE_WITH_/);
  assert.match(envExample, /HOST_PORT=18097/);

  // Reverse proxy must block public MCP, SSE, RPC, and proxy endpoints & disable API caching
  for (const blocked of ['/mcp', '/sse', '/messages', '/api/mcp', '/api/settings/proxy', '/api/settings/rpc-download', '/api/download/rpc']) {
    assert.ok(nginxConf.includes(blocked), `Reverse proxy config must explicitly handle/block ${blocked}`);
  }
  assert.match(nginxConf, /proxy_pass http:\/\/127\.0\.0\.1:18097/);
  assert.match(nginxConf, /proxy_no_cache 1/);
  assert.match(nginxConf, /Cache-Control "no-store/);

  // Validate bash syntax on backup.sh and restore.sh
  execFileSync('bash', ['-n', path.join(ROOT_DIR, 'scripts/backup.sh')]);
  execFileSync('bash', ['-n', path.join(ROOT_DIR, 'scripts/restore.sh')]);
});

test('CLI entrypoints (export-from-nono-pg.mjs and migrate-stars.mjs) execute cleanly end-to-end', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-cli-test-'));
  const rawPath = path.join(tmpDir, 'raw.json');
  const sanitizedPath = path.join(tmpDir, 'sanitized.json');
  const convertedPath = path.join(tmpDir, 'converted.json');
  const samplePath = path.join(tmpDir, 'sample.json');
  const reportPath = path.join(tmpDir, 'report.json');

  try {
    fs.writeFileSync(rawPath, JSON.stringify(buildSyntheticNoStarExport({ totalRepos: 633, aiSummaries: 613 })));

    const expOut = JSON.parse(
      execFileSync(
        process.execPath,
        [path.join(ROOT_DIR, 'scripts/export-from-nono-pg.mjs'), '--input-json', rawPath, '--out', sanitizedPath],
        { encoding: 'utf8' }
      )
    );
    assert.equal(expOut.status, 'exported');
    assert.equal(expOut.repositories, 633);
    assert.equal(expOut.aiSummaries, 613);

    const convOut = JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.join(ROOT_DIR, 'scripts/migrate-stars.mjs'),
          'convert',
          '--input', sanitizedPath,
          '--out', convertedPath,
          '--sample-out', samplePath,
          '--report', reportPath,
        ],
        { encoding: 'utf8' }
      )
    );
    assert.equal(convOut.status, 'converted');
    assert.equal(convOut.counts.repositories, 633);
    assert.equal(convOut.counts.repositoriesWithAiSummary, 613);

    const dryRunOut = JSON.parse(
      execFileSync(
        process.execPath,
        [path.join(ROOT_DIR, 'scripts/migrate-stars.mjs'), 'import', '--input', convertedPath, '--dry-run'],
        { encoding: 'utf8' }
      )
    );
    assert.equal(dryRunOut.status, 'dry-run-ok');
    assert.equal(dryRunOut.stats.repositories, 633);
    assert.equal(dryRunOut.stats.aiSummaries, 613);

    const verifyOut = JSON.parse(
      execFileSync(
        process.execPath,
        [path.join(ROOT_DIR, 'scripts/migrate-stars.mjs'), 'verify', '--expected', convertedPath, '--actual-json', convertedPath],
        { encoding: 'utf8' }
      )
    );
    assert.equal(verifyOut.ok, true);
    assert.equal(verifyOut.summary.exactMatches, 633);
    assert.equal(verifyOut.summary.actualAiSummaries, 613);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
