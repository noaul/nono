/**
 * CJK-aware tokenization & FTS5 query builder for Cloudflare D1 (SQLite).
 *
 * SQLite's built-in `unicode61` tokenizer treats contiguous Chinese characters as
 * single words without segmentation. To support Chinese substring & phrase search
 * on D1 without PostgreSQL `pg_trgm`, we index:
 *   1. Lowercased Latin/alphanumeric words (`[a-z0-9]+`)
 *   2. Overlapping CJK character bigrams (`深度 思考` -> `深度 度思 思考`) + unigrams
 *
 * Queries with >= 2 contiguous CJK characters match overlapping bigrams in FTS5
 * (indexed, fast), combined with exact `LIKE` verification on `search_text` so
 * phrase order is exact and 1-char CJK / symbol queries work seamlessly.
 */

const CJK_RUN_PATTERN = /[\u3400-\u9fff\uf900-\ufaff]+/g;
const LATIN_WORD_PATTERN = /[a-z0-9]+/gi;

export function buildSearchText(input: {
  name: string;
  url: string;
  description?: string | null;
  tags?: string[];
}): string {
  return [input.name, input.url, input.description ?? '', ...(input.tags ?? [])]
    .join(' ')
    .toLowerCase()
    .trim();
}

export function tokenizeForCjkFts(text: string): string {
  const lower = text.toLowerCase();
  const tokens: string[] = [];

  for (const match of lower.matchAll(LATIN_WORD_PATTERN)) {
    tokens.push(match[0]);
  }

  for (const match of lower.matchAll(CJK_RUN_PATTERN)) {
    const run = match[0];
    // Include unigrams for single-character queries and bigrams for multi-character queries.
    for (let i = 0; i < run.length; i += 1) {
      tokens.push(run[i]);
      if (i + 1 < run.length) {
        tokens.push(run.slice(i, i + 2));
      }
    }
  }

  return tokens.join(' ');
}

export function buildFtsMatchQuery(rawQuery: string): { ftsQuery: string | null; terms: string[] } {
  const trimmed = rawQuery.trim().toLowerCase();
  if (!trimmed) return { ftsQuery: null, terms: [] };

  const terms = trimmed.split(/\s+/).filter(Boolean).slice(0, 8);
  const ftsClauses: string[] = [];

  for (const term of terms) {
    for (const match of term.matchAll(LATIN_WORD_PATTERN)) {
      ftsClauses.push(`"${match[0].replace(/"/g, '""')}"*`);
    }
    for (const match of term.matchAll(CJK_RUN_PATTERN)) {
      const run = match[0];
      if (run.length === 1) {
        ftsClauses.push(`"${run}"`);
      } else {
        for (let i = 0; i < run.length - 1; i += 1) {
          ftsClauses.push(`"${run.slice(i, i + 2)}"`);
        }
      }
    }
  }

  return {
    ftsQuery: ftsClauses.length ? ftsClauses.join(' AND ') : null,
    terms,
  };
}

export function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, '\\$&');
}
