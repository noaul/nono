import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { tokensMatch } from '../../plugins/auth.js';
import type { AppServices } from '../../types.js';

export const STABLE_CHATGPT_REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CHATGPT_DYNAMIC_REDIRECT = /^https:\/\/chatgpt\.com\/connector\/oauth\/[a-zA-Z0-9_-]{1,128}$/;
const OPENAI_HOSTS = new Set(['chatgpt.com', 'platform.openai.com']);
const GOOGLE_HOST_RE = /(?:^|\.)(?:google\.com|googleusercontent\.com|googleapis\.com)$/i;
const META_MUSE_HOST_RE = /(?:^|\.)meta\.ai$/i;
const CLAUDE_HOSTS = new Set(['claude.ai', 'claude.com']);
const CURSOR_HOSTS = new Set(['cursor.com', 'www.cursor.com']);
const VSCODE_HOSTS = new Set(['vscode.dev', 'insiders.vscode.dev']);
const RAYCAST_HOSTS = new Set(['raycast.com', 'www.raycast.com']);
const WINDSURF_HOSTS = new Set(['windsurf.com', 'codeium.com']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const CUSTOM_SCHEME_RE = /^[a-z][a-z0-9+.-]{1,63}:$/;
const BLOCKED_SCHEMES = new Set([
  'http:', 'javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:', 'ftp:', 'ftps:',
  'ws:', 'wss:', 'mailto:', 'tel:', 'sms:', 'chrome:', 'chrome-extension:', 'moz-extension:',
  'edge:', 'safari-extension:', 'safari-web-extension:', 'view-source:', 'filesystem:', 'intent:',
]);

export type TokenAuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic';

export interface ResolvedOAuthClient {
  clientId: string;
  name: string;
  redirectTarget: string;
  verifiedBrand: boolean;
  authMethod: TokenAuthMethod;
  isGoogle: boolean;
  redirectUris: string[];
  verifySecret?: (secret: string | undefined) => boolean;
}

interface DcrPayload {
  v: 2;
  n?: string;
  r: string[];
  m: TokenAuthMethod;
}

const dcrPayloadSchema = z.object({
  v: z.literal(2),
  n: z.string().max(60).optional(),
  r: z.array(z.string().min(1).max(1024)).min(1).max(10),
  m: z.enum(['none', 'client_secret_post', 'client_secret_basic']),
});

const cimdDocumentSchema = z.object({
  client_id: z.string().min(1).max(512),
  client_name: z.string().optional(),
  redirect_uris: z.array(z.string().min(1).max(1024)).min(1).max(20),
  token_endpoint_auth_method: z.string().optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
});

const CIMD_TTL_MS = 5 * 60_000;
const CIMD_MAX_ENTRIES = 200;

interface CimdCacheEntry {
  expiresAt: number;
  client: { name?: string; redirectUris: string[] };
}

export function isChatGptOfficialRedirect(uri: string): boolean {
  return uri === STABLE_CHATGPT_REDIRECT || CHATGPT_DYNAMIC_REDIRECT.test(uri);
}

export function isLoopbackHttpUrl(url: URL): boolean {
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
}

export function isAllowedRedirectUri(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1024) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  const protocol = url.protocol.toLowerCase();
  if (protocol === 'https:') {
    return url.hostname.length > 0;
  }
  if (protocol === 'http:') {
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  }
  if (!CUSTOM_SCHEME_RE.test(protocol) || BLOCKED_SCHEMES.has(protocol)) return false;
  return true;
}

export function redirectMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  try {
    const reg = new URL(registered);
    const req = new URL(requested);
    // RFC 8252 §7.3 & OAuth 2.1: allow dynamic ephemeral port for loopback HTTP callbacks.
    if (isLoopbackHttpUrl(reg) && isLoopbackHttpUrl(req)) {
      return reg.hostname.toLowerCase() === req.hostname.toLowerCase()
        && reg.pathname === req.pathname
        && reg.search === req.search;
    }
  } catch {
    return false;
  }
  return false;
}

export function sanitizeClientName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, 60);
}

export function formatRedirectTarget(raw: string): string {
  try {
    const url = new URL(raw);
    const protocol = url.protocol.toLowerCase();
    if (protocol === 'https:' || protocol === 'http:') {
      return url.host;
    }
    return url.host ? `${protocol}//${url.host}` : protocol;
  } catch {
    return raw.slice(0, 80);
  }
}

export function knownBrandForRedirect(raw: string): string | null {
  try {
    const url = new URL(raw);
    const protocol = url.protocol.toLowerCase();
    const host = url.hostname.toLowerCase();
    if (protocol === 'https:') {
      if (isChatGptOfficialRedirect(raw) || OPENAI_HOSTS.has(host)) return 'ChatGPT';
      if (GOOGLE_HOST_RE.test(host)) return 'Gemini';
      if (META_MUSE_HOST_RE.test(host)) return 'Meta Muse';
      if (CLAUDE_HOSTS.has(host)) return 'Claude';
      if (CURSOR_HOSTS.has(host)) return 'Cursor';
      if (VSCODE_HOSTS.has(host)) return 'VS Code';
      if (RAYCAST_HOSTS.has(host)) return 'Raycast';
      if (WINDSURF_HOSTS.has(host)) return 'Windsurf';
      return null;
    }
    if (protocol === 'cursor:') return 'Cursor';
    if (protocol === 'vscode:' || protocol === 'vscode-insiders:') return 'VS Code';
    if (protocol === 'claude:') return 'Claude';
    if (protocol === 'windsurf:') return 'Windsurf';
    if (protocol === 'cherrystudio:') return 'Cherry Studio';
    if (protocol === 'rikkahub:') return 'RikkaHub';
    if (protocol === 'raycast:') return 'Raycast';
    if (protocol === 'zed:') return 'Zed';
    if (protocol === 'muse:') return 'Meta Muse';
    return null;
  } catch {
    return null;
  }
}

const PROTECTED_BRANDS = new Set(['chatgpt', 'openai', 'gemini', 'google', 'meta muse', 'muse', 'claude']);

export function resolveDisplayName(redirectUri: string, suppliedName?: string): { name: string; verifiedBrand: boolean } {
  const brand = knownBrandForRedirect(redirectUri);
  const clean = sanitizeClientName(suppliedName);
  if (brand) {
    return { name: brand, verifiedBrand: true };
  }
  const target = formatRedirectTarget(redirectUri);
  if (!clean) {
    return { name: target, verifiedBrand: false };
  }
  // Prevent a third-party callback from impersonating a well-known brand on the consent screen.
  if (PROTECTED_BRANDS.has(clean.toLowerCase())) {
    return { name: `${clean} (${target})`, verifiedBrand: false };
  }
  return { name: clean, verifiedBrand: false };
}

export function isGoogleRedirectUri(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && GOOGLE_HOST_RE.test(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isValidCimdClientId(clientId: string): boolean {
  if (!clientId.startsWith('https://') || clientId.length > 512) return false;
  try {
    const url = new URL(clientId);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash) return false;
    if (!url.pathname || url.pathname === '/') return false;
    if (url.pathname.split('/').some(segment => segment === '..' || segment === '.')) return false;
    return true;
  } catch {
    return false;
  }
}

export function parseBasicClientAuth(header: string | undefined): { clientId: string; clientSecret: string } | 'invalid' | null {
  if (!header) return null;
  const match = header.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!match) return 'invalid';
  let decoded: string;
  try {
    decoded = Buffer.from(match[1], 'base64').toString('utf8');
  } catch {
    return 'invalid';
  }
  const colon = decoded.indexOf(':');
  if (colon <= 0) return 'invalid';
  const rawId = decoded.slice(0, colon);
  const rawSecret = decoded.slice(colon + 1);
  const decodeForm = (value: string) => {
    try {
      return decodeURIComponent(value.replace(/\+/g, '%20'));
    } catch {
      return null;
    }
  };
  const clientId = decodeForm(rawId);
  const clientSecret = decodeForm(rawSecret);
  if (!clientId || clientSecret === null) return 'invalid';
  return { clientId, clientSecret };
}

export function createOAuthClientRegistry(services: AppServices) {
  const cimdCache = new Map<string, CimdCacheEntry>();

  const legacyClientId = (redirect: string) =>
    'nono-' + createHmac('sha256', services.sessionSecret).update('oauth-client:' + redirect).digest('base64url');

  const signDcrPayload = (encoded: string) =>
    createHmac('sha256', services.sessionSecret).update('oauth-dcr-v2:' + encoded).digest('base64url');

  const deriveDcrSecret = (clientId: string) =>
    'nono_cs_' + createHmac('sha256', services.sessionSecret).update('oauth-dcr-secret:' + clientId).digest('base64url');

  function getGoogleConfig() {
    const id = process.env.MCP_GOOGLE_CLIENT_ID?.trim() || '';
    const secret = process.env.MCP_GOOGLE_CLIENT_SECRET?.trim() || '';
    const redirects = (process.env.MCP_GOOGLE_REDIRECT_URI || '')
      .split(',')
      .map(value => value.trim())
      .filter(value => value.length > 0 && isGoogleRedirectUri(value));
    const configured = Boolean(id && secret && redirects.length > 0);
    return { configured, id, secret, redirects };
  }

  function issueDcrClient(input: { redirectUris: string[]; clientName?: string; authMethod: TokenAuthMethod }) {
    const cleanName = sanitizeClientName(input.clientName);
    const payload: DcrPayload = {
      v: 2,
      ...(cleanName ? { n: cleanName } : {}),
      r: input.redirectUris,
      m: input.authMethod,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const clientId = `nono2.${encoded}.${signDcrPayload(encoded)}`;
    if (clientId.length > 2048) return null;
    const clientSecret = input.authMethod === 'none' ? undefined : deriveDcrSecret(clientId);
    const displayName = cleanName || knownBrandForRedirect(input.redirectUris[0]) || formatRedirectTarget(input.redirectUris[0]);
    return { clientId, clientSecret, clientName: displayName };
  }

  function decodeDcrClient(clientId: string): DcrPayload | null {
    if (!clientId.startsWith('nono2.')) return null;
    const parts = clientId.split('.');
    if (parts.length !== 3) return null;
    const [, encoded, sig] = parts;
    if (!encoded || !sig || !tokensMatch(signDcrPayload(encoded), sig)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      const result = dcrPayloadSchema.safeParse(parsed);
      if (!result.success) return null;
      if (!result.data.r.every(isAllowedRedirectUri)) return null;
      return result.data;
    } catch {
      return null;
    }
  }

  async function fetchCimdClient(clientId: string): Promise<{ name?: string; redirectUris: string[] } | null> {
    if (!isValidCimdClientId(clientId)) return null;
    const now = Date.now();
    const cached = cimdCache.get(clientId);
    if (cached && cached.expiresAt > now) {
      return cached.client;
    }
    try {
      const response = await services.safeRequester(clientId, {
        method: 'GET',
        headers: { accept: 'application/json' },
        allowPrivateHosts: [],
        timeoutMs: 5000,
        maxBytes: 64 * 1024,
        maxRedirects: 2,
      });
      if (response.statusCode !== 200) return null;
      const json = JSON.parse(response.body.toString('utf8'));
      const parsed = cimdDocumentSchema.safeParse(json);
      if (!parsed.success) return null;
      const doc = parsed.data;
      if (doc.client_id !== clientId) return null;
      if ((doc.token_endpoint_auth_method ?? 'none') !== 'none') return null;
      if (doc.grant_types && !doc.grant_types.includes('authorization_code')) return null;
      if (doc.response_types && !doc.response_types.includes('code')) return null;
      if (!doc.redirect_uris.every(isAllowedRedirectUri)) return null;
      const client = {
        name: sanitizeClientName(doc.client_name),
        redirectUris: [...new Set(doc.redirect_uris)],
      };
      if (cimdCache.size >= CIMD_MAX_ENTRIES) {
        const oldest = cimdCache.keys().next().value;
        if (oldest) cimdCache.delete(oldest);
      }
      cimdCache.set(clientId, { expiresAt: now + CIMD_TTL_MS, client });
      return client;
    } catch {
      return null;
    }
  }

  async function resolveForAuthorization(clientId: string, redirectUri: string): Promise<ResolvedOAuthClient | null> {
    if (!isAllowedRedirectUri(redirectUri)) return null;

    // 1. Configured Google / Gemini Account Linking client.
    const google = getGoogleConfig();
    if (google.configured && clientId === google.id && google.redirects.includes(redirectUri)) {
      return {
        clientId,
        name: 'Gemini',
        redirectTarget: formatRedirectTarget(redirectUri),
        verifiedBrand: true,
        authMethod: 'client_secret_post',
        isGoogle: true,
        redirectUris: google.redirects,
        verifySecret: (secret) => tokensMatch(google.secret, secret),
      };
    }

    // 2. Pre-registered ChatGPT public client & legacy ChatGPT DCR client_id.
    if (clientId === 'chatgpt' && redirectUri === STABLE_CHATGPT_REDIRECT) {
      return {
        clientId,
        name: 'ChatGPT',
        redirectTarget: formatRedirectTarget(redirectUri),
        verifiedBrand: true,
        authMethod: 'none',
        isGoogle: false,
        redirectUris: [STABLE_CHATGPT_REDIRECT],
      };
    }
    if (isChatGptOfficialRedirect(redirectUri) && tokensMatch(legacyClientId(redirectUri), clientId)) {
      return {
        clientId,
        name: 'ChatGPT',
        redirectTarget: formatRedirectTarget(redirectUri),
        verifiedBrand: true,
        authMethod: 'none',
        isGoogle: false,
        redirectUris: [redirectUri],
      };
    }

    // 3. Stateless signed Dynamic Client Registration (RFC 7591).
    const dcr = decodeDcrClient(clientId);
    if (dcr && dcr.r.some(uri => redirectMatches(uri, redirectUri))) {
      const display = resolveDisplayName(redirectUri, dcr.n);
      const isGoogle = isGoogleRedirectUri(redirectUri);
      return {
        clientId,
        name: display.name,
        redirectTarget: formatRedirectTarget(redirectUri),
        verifiedBrand: display.verifiedBrand,
        authMethod: dcr.m,
        isGoogle,
        redirectUris: dcr.r,
        verifySecret: dcr.m === 'none' ? undefined : (secret) => tokensMatch(deriveDcrSecret(clientId), secret),
      };
    }

    // 4. Client ID Metadata Documents (CIMD, MCP 2025-11-25).
    if (clientId.startsWith('https://')) {
      const cimd = await fetchCimdClient(clientId);
      if (cimd && cimd.redirectUris.some(uri => redirectMatches(uri, redirectUri))) {
        const display = resolveDisplayName(redirectUri, cimd.name);
        return {
          clientId,
          name: display.name,
          redirectTarget: formatRedirectTarget(redirectUri),
          verifiedBrand: display.verifiedBrand,
          authMethod: 'none',
          isGoogle: isGoogleRedirectUri(redirectUri),
          redirectUris: cimd.redirectUris,
        };
      }
    }

    return null;
  }

  function authenticateGrantClient(grant: { clientId: string; redirectUri: string }, clientId: string, clientSecret: string | undefined) {
    if (grant.clientId !== clientId) return null;

    // Configured Google / Gemini client.
    const google = getGoogleConfig();
    if (google.configured && clientId === google.id) {
      if (!google.redirects.includes(grant.redirectUri) || !tokensMatch(google.secret, clientSecret)) {
        return null;
      }
      return { isGoogle: true };
    }

    // DCR v2 client: enforce derived secret for confidential auth methods.
    const dcr = decodeDcrClient(clientId);
    if (dcr) {
      if (dcr.m !== 'none' && !tokensMatch(deriveDcrSecret(clientId), clientSecret)) {
        return null;
      }
      return { isGoogle: isGoogleRedirectUri(grant.redirectUri) };
    }

    // Pre-registered ChatGPT, legacy DCR, or CIMD public client.
    if (clientId === 'chatgpt' || clientId.startsWith('https://') || tokensMatch(legacyClientId(grant.redirectUri), clientId)) {
      return { isGoogle: isGoogleRedirectUri(grant.redirectUri) };
    }

    // Reject Grants whose configured Google credentials were removed or rotated.
    return null;
  }

  function describeGrantClient(grant: { clientId: string; redirectUri: string }) {
    const google = getGoogleConfig();
    if (google.configured && grant.clientId === google.id) {
      return { client: 'Gemini', redirectTarget: formatRedirectTarget(grant.redirectUri) };
    }
    const dcr = decodeDcrClient(grant.clientId);
    if (dcr) {
      const display = resolveDisplayName(grant.redirectUri, dcr.n);
      return { client: display.name, redirectTarget: formatRedirectTarget(grant.redirectUri) };
    }
    if (grant.clientId === 'chatgpt') {
      return { client: 'ChatGPT', redirectTarget: formatRedirectTarget(grant.redirectUri) };
    }
    if (grant.clientId.startsWith('https://')) {
      const display = resolveDisplayName(grant.redirectUri);
      return { client: display.name, redirectTarget: formatRedirectTarget(grant.redirectUri) };
    }
    const display = resolveDisplayName(grant.redirectUri);
    return { client: display.name, redirectTarget: formatRedirectTarget(grant.redirectUri) };
  }

  return {
    issueDcrClient,
    resolveForAuthorization,
    authenticateGrantClient,
    describeGrantClient,
  };
}
