import type { FolderRecord, LinkHealthStatus, LinkRecord, Repository } from './repository.js';
import { isIP } from 'node:net';
import { isPublicAddress, requestSafeResource } from '../utils/safe-fetch.js';
import { isLinkHealthCheckEnabled } from '../utils/site-settings.js';
import { spaceSite } from './space-site.service.js';

export interface LinkHealthResult {
  id: number;
  name: string;
  url: string;
  status: LinkHealthStatus;
  statusCode?: number;
  finalUrl?: string;
  reason?: string;
  checkedAt: string;
}

export interface LinkHealthSummary {
  total: number;
  ok: number;
  redirected: number;
  restricted: number;
  broken: number;
  timeout: number;
  invalid: number;
}

type SafeRequester = typeof requestSafeResource;
const RESTRICTED_STATUSES = new Set([401, 403, 429]);

export interface LinkHealthCheckOptions {
  allowPrivateHosts?: string[];
  concurrency?: number;
}

export async function checkLinksHealth(
  links: LinkRecord[],
  requester: SafeRequester = requestSafeResource,
  options: LinkHealthCheckOptions = {},
) {
  const eligibleLinks = links.filter((link) => link.healthCheckEnabled !== false && !shouldSkipLinkHealthCheck(link.url));
  const results = await mapWithConcurrency(
    eligibleLinks,
    normalizeConcurrency(options.concurrency),
    (link) => checkOneLink(link, requester, options),
  );
  const summary = results.reduce<LinkHealthSummary>(
    (counts, result) => {
      counts[result.status] += 1;
      return counts;
    },
    { total: results.length, ok: 0, redirected: 0, restricted: 0, broken: 0, timeout: 0, invalid: 0 },
  );
  return { summary, results };
}

export function shouldSkipLinkHealthCheck(value: string) {
  const url = parseHttpUrl(value);
  if (!url) return false;
  const hostname = stripIpv6Brackets(url.hostname).toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) return true;
  return Boolean(isIP(hostname)) && !isPublicAddress(hostname);
}

export async function checkOneLink(
  link: LinkRecord,
  requester: SafeRequester = requestSafeResource,
  options: LinkHealthCheckOptions = {},
): Promise<LinkHealthResult> {
  const checkedAt = new Date().toISOString();
  const url = parseHttpUrl(link.url);
  if (!url) return baseResult(link, checkedAt, 'invalid', undefined, undefined, 'URL must start with http:// or https://');

  try {
    const response = await requestLink(requester, url, 'HEAD', options);
    const finalResponse = response.statusCode >= 400
      ? await requestLink(requester, url, 'GET', options)
      : response;
    const finalUrl = finalResponse.finalUrl || url.href;
    const status = finalResponse.statusCode < 400
      ? 'ok'
      : RESTRICTED_STATUSES.has(finalResponse.statusCode) ? 'restricted' : 'broken';
    return baseResult(
      link,
      checkedAt,
      status,
      finalResponse.statusCode,
      undefined,
      status === 'restricted' ? 'Automated access is restricted by the target site' : undefined,
    );
  } catch (event) {
    const message = event instanceof Error ? event.message : 'Request failed';
    return baseResult(link, checkedAt, /timed out|aborted/i.test(message) ? 'timeout' : 'broken', undefined, undefined, message);
  }
}

function parseHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function stripIpv6Brackets(value: string) {
  return value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
}

function baseResult(
  link: LinkRecord,
  checkedAt: string,
  status: LinkHealthStatus,
  statusCode?: number,
  finalUrl?: string,
  reason?: string,
): LinkHealthResult {
  return {
    id: link.id,
    name: link.name,
    url: link.url,
    status,
    ...(statusCode !== undefined ? { statusCode } : {}),
    ...(finalUrl ? { finalUrl } : {}),
    ...(reason ? { reason } : {}),
    checkedAt,
  };
}

function requestLink(requester: SafeRequester, url: URL, method: 'HEAD' | 'GET', options: LinkHealthCheckOptions) {
  return requester(url.href, {
    method,
    headers: {
      accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      'user-agent': 'NoNo-Link-Health/0.2 (+https://github.com/noaul/nono)',
    },
    timeoutMs: 5000,
    maxRedirects: 5,
    discardBody: true,
    allowPrivateHosts: options.allowPrivateHosts,
  });
}

function normalizeConcurrency(value: number | undefined) {
  return Math.min(8, Math.max(1, Math.floor(value || 4)));
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, action: (item: T) => Promise<R>) {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await action(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

const BROKEN_STATUS_LABELS: Record<string, string> = { broken: '访问异常', timeout: '检测超时', invalid: '链接无效' };

/** Links across all active spaces whose last health check failed, for the weekly digest; same filter as the in-app feed. */
export async function listBrokenLinks(repo: Repository, userId: number) {
  const user = await repo.findUserById(userId);
  if (!user || user.status === 'disabled') return [];
  const spaces = (await repo.listSpaces(userId)).filter((space) => !space.archivedAt);
  const collected: Array<{
    id: number;
    checkedAtMs: number;
    name: string;
    url: string;
    status: string;
    statusCode: number | null;
    folderName: string | null;
    spaceName: string;
  }> = [];
  for (const space of spaces) {
    const scope = { userId, spaceId: space.id };
    let folders: FolderRecord[];
    let links: LinkRecord[];
    try {
      const site = await spaceSite(repo, space, user.username);
      if (!isLinkHealthCheckEnabled(site.settings)) continue;
      [folders, links] = await Promise.all([repo.listFolders(scope), repo.listLinks(scope)]);
    } catch (error) {
      if ((error as { statusCode?: number })?.statusCode === 404) continue;
      throw error;
    }
    const folderNames = new Map(folders.map((folder) => [folder.id, folder.name]));
    for (const link of links) {
      if (
        link.healthCheckEnabled === false
        || !link.healthStatus
        || !(link.healthStatus in BROKEN_STATUS_LABELS)
        || shouldSkipLinkHealthCheck(link.url)
      ) {
        continue;
      }
      collected.push({
        id: link.id,
        checkedAtMs: link.healthCheckedAt?.getTime() || 0,
        name: link.name,
        url: link.url,
        status: BROKEN_STATUS_LABELS[link.healthStatus],
        statusCode: link.healthStatusCode ?? null,
        folderName: folderNames.get(link.folderId) || null,
        spaceName: space.name,
      });
    }
  }
  return collected
    .sort((a, b) => b.checkedAtMs - a.checkedAtMs || a.id - b.id)
    .map(({ id: _id, checkedAtMs: _checkedAtMs, ...item }) => item);
}
