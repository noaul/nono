#!/usr/bin/env node
/**
 * CLI for converting, importing, and reconciling NoNo Stars data into upstream
 * AmintaCCCP/GithubStarsManager v0.9.4.
 *
 * Subcommands:
 *   1. convert  - Convert sanitized NoNo export JSON -> upstream v0.9.4 import JSON + sample JSON + diff report
 *   2. import   - POST converted JSON (sample or full) to upstream `POST /api/sync/import` (Bearer API_SECRET)
 *   3. verify   - Read back all repositories via `GET /api/repositories` and reconcile by GitHub ID BEFORE first online sync
 *
 * Never triggers GitHub API sync and never writes back to GitHub Stars or Lists.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertNoCredentialsLeaked,
  buildSamplePayload,
  convertNoStarToUpstream,
  DEFAULT_EXPECTED_AI_SUMMARIES,
  DEFAULT_EXPECTED_REPOSITORIES,
  reconcileRepositories,
  validateUpstreamPayload,
} from './lib/migration.mjs';

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return flags;
}

function writeFileWithChecksum(filePath, content) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, content, { mode: 0o600 });
  const digest = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
  fs.writeFileSync(`${filePath}.sha256`, `${digest}  ${path.basename(filePath)}\n`, { mode: 0o600 });
  return digest;
}

export async function runConvert(flags) {
  const inputPath = flags.input;
  const outPath = flags.out;
  if (!inputPath || !outPath) {
    throw new Error('convert requires --input <source.json> and --out <upstream-import.json>');
  }

  const expectedRepos = flags['expected-repos'] !== undefined ? Number(flags['expected-repos']) : DEFAULT_EXPECTED_REPOSITORIES;
  const expectedAiSummaries = flags['expected-ai-summaries'] !== undefined ? Number(flags['expected-ai-summaries']) : DEFAULT_EXPECTED_AI_SUMMARIES;
  const checkCounts = !flags['allow-count-mismatch'];
  const sampleSize = flags['sample-size'] !== undefined ? Number(flags['sample-size']) : 5;
  const preserveEmptyCustomTags = Boolean(flags['preserve-empty-custom-tags']);

  const rawSource = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const { payload, diffReport } = convertNoStarToUpstream(rawSource, { preserveEmptyCustomTags });
  const validation = validateUpstreamPayload(payload, {
    expectedRepos,
    expectedAiSummaries,
    checkCounts,
  });

  const fullReport = {
    ...diffReport,
    validation,
  };

  if (flags.report) {
    fs.mkdirSync(path.dirname(path.resolve(flags.report)), { recursive: true });
    fs.writeFileSync(flags.report, `${JSON.stringify(fullReport, null, 2)}\n`, { mode: 0o600 });
  }

  if (!validation.ok) {
    const err = new Error(`Validation failed:\n- ${validation.errors.join('\n- ')}`);
    err.report = fullReport;
    throw err;
  }

  const outDigest = writeFileWithChecksum(outPath, `${JSON.stringify(payload, null, 2)}\n`);

  let sampleOutDigest = null;
  if (flags['sample-out']) {
    const samplePayload = buildSamplePayload(payload, sampleSize);
    assertNoCredentialsLeaked(samplePayload);
    sampleOutDigest = writeFileWithChecksum(flags['sample-out'], `${JSON.stringify(samplePayload, null, 2)}\n`);
  }

  return {
    status: 'converted',
    out: outPath,
    sha256: outDigest,
    sampleOut: flags['sample-out'] ?? null,
    sampleSha256: sampleOutDigest,
    reportOut: flags.report ?? null,
    counts: diffReport.counts,
    warnings: validation.warnings,
  };
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { status: response.status, ok: response.ok, body };
}

export async function runImport(flags) {
  const inputPath = flags.input;
  const baseUrl = String(flags['base-url'] ?? 'http://127.0.0.1:18097').replace(/\/+$/, '');
  const apiSecret = flags['api-secret'] ?? process.env.API_SECRET ?? '';
  const dryRun = Boolean(flags['dry-run']);

  if (!inputPath) {
    throw new Error('import requires --input <upstream-import.json>');
  }

  const payload = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const validation = validateUpstreamPayload(payload, {
    checkCounts: !flags['allow-count-mismatch'] && !flags.sample,
    expectedRepos: flags['expected-repos'] !== undefined ? Number(flags['expected-repos']) : DEFAULT_EXPECTED_REPOSITORIES,
    expectedAiSummaries: flags['expected-ai-summaries'] !== undefined ? Number(flags['expected-ai-summaries']) : DEFAULT_EXPECTED_AI_SUMMARIES,
  });

  if (!validation.ok) {
    throw new Error(`Refusing to import invalid payload:\n- ${validation.errors.join('\n- ')}`);
  }

  if (dryRun) {
    return {
      status: 'dry-run-ok',
      baseUrl,
      stats: validation.stats,
      warnings: validation.warnings,
    };
  }

  if (!apiSecret) {
    throw new Error('API_SECRET env var (or --api-secret) is required to call upstream POST /api/sync/import.');
  }

  // 1. Verify upstream health and ensure authRequired is true
  const health = await fetchJson(`${baseUrl}/api/health`);
  if (!health.ok || health.body?.status !== 'ok') {
    throw new Error(`Upstream health check failed (${health.status}): ${JSON.stringify(health.body)}`);
  }
  if (health.body?.authRequired === false && !flags['allow-insecure-target']) {
    throw new Error('Refusing to import into a target with authRequired=false (ALLOW_INSECURE_NO_AUTH).');
  }

  // 2. POST /api/sync/import
  const res = await fetchJson(`${baseUrl}/api/sync/import`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiSecret}`,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    throw new Error(`Upstream POST /api/sync/import failed (${res.status}): ${JSON.stringify(res.body)}`);
  }

  return {
    status: 'imported',
    baseUrl,
    imported: res.body?.imported ?? {},
    payloadStats: validation.stats,
  };
}

async function fetchAllUpstreamRepositories(baseUrl, apiSecret) {
  const limit = 1000;
  let page = 1;
  const all = [];

  while (true) {
    const res = await fetchJson(`${baseUrl}/api/repositories?page=${page}&limit=${limit}`, {
      headers: { Authorization: `Bearer ${apiSecret}` },
    });
    if (!res.ok) {
      throw new Error(`GET /api/repositories?page=${page} failed (${res.status}): ${JSON.stringify(res.body)}`);
    }
    const items = Array.isArray(res.body?.repositories) ? res.body.repositories : [];
    const total = typeof res.body?.total === 'number' ? res.body.total : items.length;
    all.push(...items);
    if (all.length >= total || items.length === 0) break;
    page += 1;
  }
  return all;
}

export async function runVerify(flags) {
  const expectedPath = flags.expected;
  if (!expectedPath) {
    throw new Error('verify requires --expected <upstream-import.json>');
  }

  const expectedPayload = JSON.parse(fs.readFileSync(expectedPath, 'utf8'));
  const expectedRepos = Array.isArray(expectedPayload.repositories) ? expectedPayload.repositories : [];

  let actualRepos;
  if (flags['actual-json']) {
    const actualPayload = JSON.parse(fs.readFileSync(flags['actual-json'], 'utf8'));
    actualRepos = Array.isArray(actualPayload.repositories) ? actualPayload.repositories : [];
  } else {
    const baseUrl = String(flags['base-url'] ?? 'http://127.0.0.1:18097').replace(/\/+$/, '');
    const apiSecret = flags['api-secret'] ?? process.env.API_SECRET ?? '';
    if (!apiSecret) {
      throw new Error('API_SECRET env var (or --api-secret) is required to query upstream GET /api/repositories.');
    }
    actualRepos = await fetchAllUpstreamRepositories(baseUrl, apiSecret);
  }

  const result = reconcileRepositories(expectedRepos, actualRepos, {
    expectedRepos: flags['expected-repos'] !== undefined ? Number(flags['expected-repos']) : DEFAULT_EXPECTED_REPOSITORIES,
    expectedAiSummaries: flags['expected-ai-summaries'] !== undefined ? Number(flags['expected-ai-summaries']) : DEFAULT_EXPECTED_AI_SUMMARIES,
    checkBaselineCounts: !flags['allow-count-mismatch'],
  });

  if (flags.report) {
    fs.mkdirSync(path.dirname(path.resolve(flags.report)), { recursive: true });
    fs.writeFileSync(flags.report, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
  }

  if (!result.ok) {
    const err = new Error(
      `Verification failed: missing=${result.missingIds.length}, extra=${result.extraIds.length}, fieldMismatches=${result.fieldMismatches.length}, countErrors=${result.countErrors.length}`
    );
    err.result = result;
    throw err;
  }

  return result;
}

function printHelp() {
  console.log(`Usage:
  node scripts/migrate-stars.mjs convert --input <sanitized-nono.json> --out <upstream-import.json> \\
      [--sample-out <sample.json>] [--sample-size 5] [--report <diff-report.json>] \\
      [--expected-repos 633] [--expected-ai-summaries 613] [--allow-count-mismatch]

  node scripts/migrate-stars.mjs import --input <upstream-import.json> \\
      [--base-url http://127.0.0.1:18097] [--dry-run] [--sample] [--allow-count-mismatch]
      (Reads Bearer token from API_SECRET env var)

  node scripts/migrate-stars.mjs verify --expected <upstream-import.json> \\
      [--base-url http://127.0.0.1:18097 | --actual-json <exported.json>] \\
      [--report <verify-report.json>] [--expected-repos 633] [--expected-ai-summaries 613] [--allow-count-mismatch]`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '-h' || command === '--help') {
    printHelp();
    process.exit(0);
  }
  const flags = parseFlags(rest);

  let output;
  if (command === 'convert') output = await runConvert(flags);
  else if (command === 'import') output = await runImport(flags);
  else if (command === 'verify') output = await runVerify(flags);
  else throw new Error(`Unknown subcommand: ${command}`);

  console.log(JSON.stringify(output, null, 2));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  main().catch((err) => {
    console.error(`[migrate-stars] ERROR: ${err.message}`);
    process.exit(1);
  });
}
