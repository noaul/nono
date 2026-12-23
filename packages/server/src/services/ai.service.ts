import type { AppServices, AuthUser } from '../types.js';
import { decryptSecret } from '../utils/crypto.js';
import { createSortOrder } from '../utils/sort-order.js';
import { normalizeUrl } from './bookmark.service.js';
import type { SpaceScope } from './space.service.js';
import { shortenBookmarkName } from './bookmark-name.service.js';

export interface AnalyzeInput {
  url: string;
  title?: string;
  content?: string;
  meta?: Record<string, unknown>;
  purpose?: 'bookmark';
}

export async function analyzeBookmark(services: AppServices, user: AuthUser, input: AnalyzeInput, scope: SpaceScope = user.id) {
  const account = await services.repo.findUserById(user.id);
  const folders = await services.repo.listFolders(scope);
  const fallback = {
    suggestedFolderId: folders[0]?.id || null,
    suggestedFolderName: folders[0]?.name || '未分类',
    suggestedName: suggestedName(input.title, input.url),
    suggestedDescription: String(input.content || '').slice(0, 120),
    suggestedKeywords: [] as string[],
    createFolder: false,
  };
  if (!account?.llmProvider || !account.llmApiKey || !services.llmClient) return fallback;
  const apiKey = decryptSecret(account.llmApiKey, services.encryptionKey);
  if (!apiKey) throw Object.assign(new Error('LLM API key is not configured'), { statusCode: 400 });
  const prompt = [
    'You classify browser bookmarks for NoNo. Return JSON only.',
    'Choose suggestedFolderId only from the listed folder IDs. A folder prompt is a routing rule; a child folder inherits its category prompt and its own prompt has priority.',
    `Folders:\n${formatFoldersForPrompt(folders)}`,
    `URL: ${input.url}`,
    `Title: ${input.title || ''}`,
    `Content: ${String(input.content || '').slice(0, 1000)}`,
    'SuggestedName must be a memorable bookmark label, preferably 2-20 characters. Keep the product, site, or page topic; remove articles, SEO suffixes, dates, and long taglines.',
    'SuggestedKeywords must contain 2-6 concise topic tags with no duplicates.',
    'JSON shape: {"suggestedFolderId":number|null,"suggestedFolderName":string,"suggestedName":string,"suggestedDescription":string,"suggestedKeywords":string[],"createFolder":boolean}',
  ].join('\n');
  try {
    const raw = await services.llmClient.complete({
      provider: account.llmProvider as any,
      apiKey,
      model: account.llmModel || defaultModel(account.llmProvider),
      baseUrl: account.llmBaseUrl,
      reasoningEffort: account.llmReasoningEffort as any,
      allowPrivateHosts: user.isOwner === true ? services.privateOutboundHosts : [],
      prompt,
    });
    const result = JSON.parse(raw);
    return {
      ...fallback,
      suggestedFolderId: folders.find((folder) => folder.id === result.suggestedFolderId)?.id ?? fallback.suggestedFolderId,
      suggestedFolderName: folders.find((folder) => folder.id === result.suggestedFolderId)?.name ??
        (result.createFolder && typeof result.suggestedFolderName === 'string' ? result.suggestedFolderName.slice(0, 120) : fallback.suggestedFolderName),
      createFolder: result.createFolder === true,
      suggestedDescription: typeof result.suggestedDescription === 'string' ? result.suggestedDescription.slice(0, 1000) : fallback.suggestedDescription,
      suggestedName: suggestedName(result.suggestedName || fallback.suggestedName, input.url),
      suggestedKeywords: normalizeSuggestedKeywords(result.suggestedKeywords),
    };
  } catch {
    return fallback;
  }
}

function suggestedName(value: unknown, url: string) {
  return shortenBookmarkName(String(value || ''), url);
}

function normalizeSuggestedKeywords(value: unknown) {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const item of value) {
    const name = String(item || '').replace(/^[#\s]+/, '').trim().slice(0, 60);
    const key = name.normalize('NFKC').toLocaleLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    keywords.push(name);
    if (keywords.length === 6) break;
  }
  return keywords;
}

export async function saveAnalyzedBookmark(services: AppServices, user: AuthUser, input: AnalyzeInput & { folderId?: number; folderName?: string; name?: string; description?: string }, scope: SpaceScope = user.id) {
  const url = normalizeUrl(input.url);
  const result = await services.repo.saveBookmark(scope, {
    folderId: input.folderId,
    folderName: input.folderName,
    link: {
      name: input.name || input.title || new URL(url).hostname,
      url,
      icon: '',
      description: input.description || String(input.content || '').slice(0, 120),
      sortOrder: createSortOrder(),
    },
  });
  return result.existing ? { ...result.link, existing: true } : result.link;
}

function defaultModel(provider: string) {
  return provider === 'claude' ? 'claude-sonnet-4-5' : 'gpt-4o-mini';
}

function formatFoldersForPrompt(folders: Array<{ id: number; parentId?: number | null; name: string; description?: string | null }>) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  return folders
    .map((folder) => {
      const lineage = [folder];
      let parentId = folder.parentId || null;
      const visited = new Set<number>([folder.id]);
      while (parentId && !visited.has(parentId)) {
        visited.add(parentId);
        const parent = byId.get(parentId);
        if (!parent) break;
        lineage.unshift(parent);
        parentId = parent.parentId || null;
      }
      const path = lineage.map((item) => item.name).join(' > ');
      const prompts = lineage.map((item) => item.description?.trim()).filter(Boolean);
      return `- ${folder.id}: ${path}${prompts.length ? ` | Routing rules: ${prompts.join(' / ')}` : ''}`;
    })
    .join('\n');
}
