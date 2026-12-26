import type { PublicFetchResult, SafeRequestOptions } from '../../../../packages/server/src/utils/safe-fetch.js';
import type { LlmClient } from '../../../../packages/server/src/types.js';

function isPrivateHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const [a, b] = host.split('.').map(Number);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
  }
  if (host.includes(':')) {
    if (host === '::1' || host === '::' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

function isAllowedPrivate(hostname: string, allowPrivateHosts: string[] = []): boolean {
  const host = hostname.trim().toLowerCase();
  return allowPrivateHosts.some((entry) => entry.trim().toLowerCase() === host);
}

function assertSafeUrl(rawUrl: string, allowPrivateHosts: string[] = []): URL {
  const url = new URL(rawUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only HTTP(S) URLs are allowed');
  }
  if (isPrivateHost(url.hostname) && !isAllowedPrivate(url.hostname, allowPrivateHosts)) {
    throw new Error('Target address is not public');
  }
  return url;
}

export async function workerResolvePublicAddress(hostname: string): Promise<{ address: string; family: 4 | 6 }> {
  if (isPrivateHost(hostname)) {
    throw new Error('Target address is not public');
  }
  return { address: hostname, family: hostname.includes(':') ? 6 : 4 };
}

/**
 * Web-Standard `fetch`-based safe outbound HTTP requester for Cloudflare Workers.
 * Enforces SSRF private-host blocking, redirect limits, cross-origin credential stripping, timeout, and maxBytes.
 */
export async function workerRequestSafeResource(
  rawUrl: string,
  options: SafeRequestOptions = {},
): Promise<PublicFetchResult> {
  const allowPrivateHosts = options.allowPrivateHosts ?? [];
  const maxRedirects = options.maxRedirects ?? 5;
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 15_000;

  let currentUrl = assertSafeUrl(rawUrl, allowPrivateHosts);
  let method = (options.method || 'GET').toUpperCase();
  let headers: Record<string, string> = { ...(options.headers || {}) };
  let body: BodyInit | undefined = options.body !== undefined
    ? (typeof options.body === 'string' || options.body instanceof Uint8Array ? options.body : Buffer.from(options.body))
    : undefined;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const res = await fetch(currentUrl.toString(), {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (location && hop < maxRedirects) {
        const nextUrl = assertSafeUrl(new URL(location, currentUrl).toString(), allowPrivateHosts);
        if (nextUrl.origin !== currentUrl.origin) {
          // Strip sensitive headers and request body on cross-origin redirect.
          const cleaned: Record<string, string> = {};
          for (const [k, v] of Object.entries(headers)) {
            const lower = k.toLowerCase();
            if (lower === 'authorization' || lower === 'cookie' || lower === 'x-api-key') continue;
            cleaned[k] = v;
          }
          headers = cleaned;
          if (res.status !== 307 && res.status !== 308) {
            method = 'GET';
            body = undefined;
          }
        }
        currentUrl = nextUrl;
        continue;
      }
    }

    const resHeaders: Record<string, string | string[] | undefined> = {};
    res.headers.forEach((v, k) => {
      resHeaders[k.toLowerCase()] = v;
    });

    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      throw new Error('Response exceeds maximum allowed size');
    }

    const buf = method === 'HEAD' || options.discardBody ? Buffer.alloc(0) : Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error('Response exceeds maximum allowed size');
    }

    return {
      statusCode: res.status,
      headers: resHeaders,
      body: buf,
      finalUrl: currentUrl.toString(),
    };
  }

  throw new Error('Too many redirects');
}

export async function workerFetchPublicResource(
  rawUrl: string,
  options: Omit<SafeRequestOptions, 'allowPrivateHosts'> = {},
): Promise<PublicFetchResult> {
  return workerRequestSafeResource(rawUrl, { ...options, allowPrivateHosts: [] });
}

export class WorkerLlmClient implements LlmClient {
  constructor(private readonly requester = workerRequestSafeResource) {}

  async complete(input: Parameters<LlmClient['complete']>[0]): Promise<string> {
    if (input.provider === 'claude') {
      const base = (input.baseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
      const url = base.endsWith('/messages') ? base : `${base}/messages`;
      const thinkingBudget = input.reasoningEffort === 'low' ? 1024 : input.reasoningEffort === 'medium' ? 2048 : input.reasoningEffort === 'high' ? 4096 : 0;
      const res = await this.requester(url, {
        method: 'POST',
        headers: {
          'x-api-key': input.apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: input.model,
          max_tokens: thinkingBudget ? thinkingBudget + 1024 : 500,
          ...(thinkingBudget ? { thinking: { type: 'enabled', budget_tokens: thinkingBudget } } : {}),
          system: 'Return valid compact JSON only.',
          messages: [{ role: 'user', content: input.prompt }],
        }),
        allowPrivateHosts: input.allowPrivateHosts,
        timeoutMs: 120_000,
        maxBytes: 8 * 1024 * 1024,
      });
      if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`Claude request failed: ${res.statusCode}`);
      const payload = JSON.parse(res.body.toString('utf8')) as { content?: Array<{ type: string; text?: string }> };
      return payload.content?.find((item) => item.type === 'text')?.text || '{}';
    }

    const base = (input.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    const supportsReasoning = Boolean(input.reasoningEffort && input.reasoningEffort !== 'none' && /^(o[1-9]|gpt-5)/i.test(input.model));
    const res = await this.requester(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${input.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: input.model,
        response_format: { type: 'json_object' },
        ...(supportsReasoning ? { reasoning_effort: input.reasoningEffort } : {}),
        messages: [
          { role: 'system', content: 'Return valid compact JSON only.' },
          { role: 'user', content: input.prompt },
        ],
      }),
      allowPrivateHosts: input.allowPrivateHosts,
      timeoutMs: 120_000,
      maxBytes: 8 * 1024 * 1024,
    });
    if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`OpenAI request failed: ${res.statusCode}`);
    const payload = JSON.parse(res.body.toString('utf8')) as { choices?: Array<{ message?: { content?: string } }> };
    return payload.choices?.[0]?.message?.content || '{}';
  }
}
