import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
type RouteHandler = (request: FastifyRequest, reply: FastifyReply) => unknown | Promise<unknown>;
type OnRequestHook = (request: FastifyRequest, reply: FastifyReply) => unknown | Promise<unknown>;
type OnSendHook = (request: FastifyRequest, reply: FastifyReply, payload: unknown) => unknown | Promise<unknown>;
type OnResponseHook = (request: FastifyRequest, reply: FastifyReply) => unknown | Promise<unknown>;
type ErrorHandler = (error: unknown, request: FastifyRequest, reply: FastifyReply) => unknown | Promise<unknown>;
type ContentTypeParser = (request: FastifyRequest, body: string, done: (err: Error | null, body?: unknown) => void) => void;

interface CookieOptions {
  path?: string;
  httpOnly?: boolean;
  sameSite?: 'lax' | 'strict' | 'none' | boolean;
  secure?: boolean;
  maxAge?: number;
  expires?: Date;
}

interface RouteOptions {
  bodyLimit?: number;
  config?: { rateLimit?: { max: number; timeWindow: string } };
}

interface CompiledRoute {
  method: HttpMethod;
  pattern: string;
  segments: string[];
  staticCount: number;
  handler: RouteHandler;
  scope: ScopeHooks;
  maxPerMinute?: number;
  bodyLimit?: number;
}

interface ScopeHooks {
  onRequest: OnRequestHook[];
  onSend: OnSendHook[];
  onResponse: OnResponseHook[];
  parsers: Map<string, ContentTypeParser>;
}

function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function serializeCookie(name: string, value: string, opts: CookieOptions = {}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${opts.path || '/'}`);
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(opts.maxAge)}`);
  if (opts.expires) parts.push(`Expires=${opts.expires.toUTCString()}`);
  if (opts.httpOnly) parts.push('HttpOnly');
  if (opts.secure) parts.push('Secure');
  if (opts.sameSite) {
    const mode = opts.sameSite === true ? 'Strict' : opts.sameSite[0].toUpperCase() + opts.sameSite.slice(1);
    parts.push(`SameSite=${mode}`);
  }
  return parts.join('; ');
}

function splitPath(pathname: string): string[] {
  const trimmed = pathname === '/' ? '' : pathname.replace(/^\/+|\/+$/g, '');
  return trimmed ? trimmed.split('/') : [];
}

function matchSegments(routeSegments: string[], reqSegments: string[]): Record<string, string> | null {
  if (routeSegments.length !== reqSegments.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < routeSegments.length; i += 1) {
    const expected = routeSegments[i];
    const actual = reqSegments[i];
    if (expected.startsWith(':')) {
      try {
        params[expected.slice(1)] = decodeURIComponent(actual);
      } catch {
        params[expected.slice(1)] = actual;
      }
    } else if (expected !== actual) {
      return null;
    }
  }
  return params;
}

class ReplyContext {
  statusCode = 200;
  sent = false;
  payload: unknown = undefined;
  readonly headers = new Map<string, string | string[]>();

  status(code: number) {
    this.statusCode = code;
    return this;
  }

  code(code: number) {
    this.statusCode = code;
    return this;
  }

  header(name: string, value: string | number | string[]) {
    const key = name.toLowerCase();
    if (key === 'set-cookie') {
      const prev = this.headers.get(key);
      const next = Array.isArray(value) ? value.map(String) : [String(value)];
      const merged = Array.isArray(prev) ? [...prev, ...next] : prev ? [prev, ...next] : next;
      this.headers.set(key, merged);
    } else {
      this.headers.set(key, Array.isArray(value) ? value.map(String) : String(value));
    }
    return this;
  }

  getHeader(name: string) {
    return this.headers.get(name.toLowerCase());
  }

  hasHeader(name: string) {
    return this.headers.has(name.toLowerCase());
  }

  type(contentType: string) {
    this.headers.set('content-type', contentType);
    return this;
  }

  setCookie(name: string, value: string, opts: CookieOptions = {}) {
    return this.header('set-cookie', serializeCookie(name, value, opts));
  }

  clearCookie(name: string, opts: CookieOptions = {}) {
    return this.header('set-cookie', serializeCookie(name, '', { ...opts, maxAge: 0, expires: new Date(0) }));
  }

  redirect(url: string, code = 302) {
    this.statusCode = code;
    this.header('location', url);
    return this.send('');
  }

  send(payload?: unknown) {
    this.payload = payload;
    this.sent = true;
    return this;
  }

  toResponse(method: string): Response {
    const outHeaders = new Headers();
    for (const [k, v] of this.headers.entries()) {
      if (Array.isArray(v)) {
        for (const item of v) outHeaders.append(k, item);
      } else {
        outHeaders.set(k, v);
      }
    }

    if (this.statusCode === 204 || this.statusCode === 304 || method === 'HEAD') {
      return new Response(null, { status: this.statusCode, headers: outHeaders });
    }

    const p = this.payload;
    if (p === undefined || p === null) {
      return new Response(null, { status: this.statusCode, headers: outHeaders });
    }
    if (p instanceof Uint8Array || Buffer.isBuffer(p)) {
      if (!outHeaders.has('content-type')) outHeaders.set('content-type', 'application/octet-stream');
      return new Response(new Uint8Array(p as Uint8Array), { status: this.statusCode, headers: outHeaders });
    }
    if (typeof p === 'string') {
      if (!outHeaders.has('content-type')) outHeaders.set('content-type', 'text/plain; charset=utf-8');
      return new Response(p, { status: this.statusCode, headers: outHeaders });
    }
    if (!outHeaders.has('content-type')) {
      outHeaders.set('content-type', 'application/json; charset=utf-8');
    }
    return new Response(JSON.stringify(p), { status: this.statusCode, headers: outHeaders });
  }
}

/**
 * Lightweight, zero-overhead Fastify-API-compatible Web Standard router for Cloudflare Workers.
 * Allows reusing all `packages/server/src/routes/*` modules directly on `workerd` without Fastify/avvio.
 */
export class WebRouter {
  constructor(private readonly checkRate?: (ip: string, route: string, max: number) => Promise<number>) {}

  private readonly routes: CompiledRoute[] = [];
  private readonly rootScope: ScopeHooks = { onRequest: [], onSend: [], onResponse: [], parsers: new Map() };
  private errorHandler: ErrorHandler = (error, _req, reply) => {
    const err = error as { statusCode?: number; message?: string };
    const status = Number(err?.statusCode || 500);
    reply.status(status).send({ code: status, data: null, message: status === 500 ? 'Internal server error' : err?.message || 'Internal server error' });
  };
  private notFoundHandler: RouteHandler = (_req, reply) => {
    reply.status(404).send({ code: 404, data: null, message: 'Not found' });
  };

  asFastify(scope: ScopeHooks = this.rootScope): FastifyInstance {
    const add = (method: HttpMethod, url: string, optsOrHandler: unknown, maybeHandler?: unknown) => {
      const handler = (typeof optsOrHandler === 'function' ? optsOrHandler : maybeHandler) as RouteHandler;
      const opts = (typeof optsOrHandler === 'object' && optsOrHandler ? optsOrHandler : {}) as RouteOptions;
      const segments = splitPath(url);
      const staticCount = segments.filter((s) => !s.startsWith(':')).length;
      this.routes.push({ method, pattern: url, segments, staticCount, handler, scope, maxPerMinute: opts.config?.rateLimit?.max, bodyLimit: opts.bodyLimit });
      // Keep static routes ahead of parameterized routes (e.g. /links/search before /links/:id).
      this.routes.sort((a, b) => b.staticCount - a.staticCount || a.segments.length - b.segments.length);
      return api;
    };

    const api = {
      get: (url: string, a: unknown, b?: unknown) => add('GET', url, a, b),
      post: (url: string, a: unknown, b?: unknown) => add('POST', url, a, b),
      put: (url: string, a: unknown, b?: unknown) => add('PUT', url, a, b),
      patch: (url: string, a: unknown, b?: unknown) => add('PATCH', url, a, b),
      delete: (url: string, a: unknown, b?: unknown) => add('DELETE', url, a, b),
      head: (url: string, a: unknown, b?: unknown) => add('HEAD', url, a, b),
      route: (opts: RouteOptions & { method: HttpMethod | HttpMethod[]; url: string; bodyLimit?: number; handler: RouteHandler }) => {
        const methods = Array.isArray(opts.method) ? opts.method : [opts.method];
        for (const m of methods) add(m.toUpperCase() as HttpMethod, opts.url, opts, opts.handler);
        return api;
      },
      register: async (plugin: (child: FastifyInstance) => Promise<void> | void) => {
        const childScope: ScopeHooks = {
          onRequest: [...scope.onRequest],
          onSend: [...scope.onSend],
          onResponse: [...scope.onResponse],
          parsers: new Map(scope.parsers),
        };
        await plugin(this.asFastify(childScope));
      },
      addHook: (name: string, fn: unknown) => {
        if (name === 'onRequest') scope.onRequest.push(fn as OnRequestHook);
        else if (name === 'onSend') scope.onSend.push(fn as OnSendHook);
        else if (name === 'onResponse') scope.onResponse.push(fn as OnResponseHook);
        return api;
      },
      addContentTypeParser: (contentType: string, optsOrFn: unknown, maybeFn?: unknown) => {
        const fn = (typeof optsOrFn === 'function' ? optsOrFn : maybeFn) as ContentTypeParser;
        scope.parsers.set(contentType.toLowerCase(), fn);
        return api;
      },
      setErrorHandler: (fn: ErrorHandler) => {
        this.errorHandler = fn;
        return api;
      },
      setNotFoundHandler: (fn: RouteHandler) => {
        this.notFoundHandler = fn;
        return api;
      },
    };

    return api as unknown as FastifyInstance;
  }

  hasRoute(method: string, pathname: string): boolean {
    const m = method.toUpperCase() as HttpMethod;
    const reqSegments = splitPath(pathname);
    return this.routes.some((r) => (r.method === m || (m === 'HEAD' && r.method === 'GET')) && matchSegments(r.segments, reqSegments) !== null);
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase() as HttpMethod;
    const reqSegments = splitPath(url.pathname);

    let matched: CompiledRoute | null = null;
    let params: Record<string, string> = {};
    for (const route of this.routes) {
      if (route.method !== method && !(method === 'HEAD' && route.method === 'GET')) continue;
      const m = matchSegments(route.segments, reqSegments);
      if (m) {
        matched = route;
        params = m;
        break;
      }
    }

    const headers: Record<string, string> = {};
    request.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });

    const query: Record<string, string | string[]> = {};
    for (const [k, v] of url.searchParams.entries()) {
      if (k in query) {
        const existing = query[k];
        query[k] = Array.isArray(existing) ? [...existing, v] : [existing, v];
      } else {
        query[k] = v;
      }
    }

    const cfIp = headers['cf-connecting-ip'] || headers['x-forwarded-for']?.split(',')[0]?.trim() || '127.0.0.1';
    const proto = headers['x-forwarded-proto']?.split(',')[0]?.trim() || url.protocol.replace(/:$/, '');
    const fastifyReq = {
      method,
      url: url.pathname + url.search,
      ip: cfIp,
      protocol: proto,
      hostname: url.hostname,
      headers,
      cookies: parseCookies(headers.cookie),
      query,
      params,
      body: undefined as unknown,
      routeOptions: { url: matched?.pattern },
      log: {
        error: (...args: unknown[]) => console.error('[nono-worker]', ...args),
        warn: (...args: unknown[]) => console.warn('[nono-worker]', ...args),
        info: (...args: unknown[]) => console.info('[nono-worker]', ...args),
        debug: () => {},
      },
    } as unknown as FastifyRequest;

    const reply = new ReplyContext();
    const fastifyReply = reply as unknown as FastifyReply;
    const scope = matched?.scope ?? this.rootScope;

    try {
      if (this.checkRate && matched && method !== 'OPTIONS') {
        const retry = await this.checkRate(cfIp, matched.maxPerMinute ? matched.pattern : '*', matched.maxPerMinute ?? 300);
        if (retry > 0) {
          reply.header('Retry-After', String(retry)).status(429).send({ code: 429, data: null, message: 'Too many requests' });
        }
      }
      for (const hook of scope.onRequest) {
        if (reply.sent) break;
        await hook(fastifyReq, fastifyReply);
        if (reply.sent) break;
      }

      if (!reply.sent) {
        if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
          const contentType = (headers['content-type'] || '').split(';')[0].trim().toLowerCase();
          const rawText = await request.text();
          if (rawText.length > 0) {
            const limit = matched?.bodyLimit ?? 2 * 1024 * 1024;
            if (Buffer.byteLength(rawText, 'utf8') > limit) {
              throw Object.assign(new Error('Request body is too large'), { statusCode: 413 });
            }
            const customParser = scope.parsers.get(contentType);
            if (customParser) {
              fastifyReq.body = await new Promise((resolve, reject) => {
                customParser(fastifyReq, rawText, (err, parsed) => (err ? reject(err) : resolve(parsed)));
              });
            } else if (contentType === 'application/json' || contentType.endsWith('+json')) {
              try {
                fastifyReq.body = JSON.parse(rawText);
              } catch {
                throw Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 });
              }
            } else if (contentType === 'application/x-www-form-urlencoded') {
              const p = new URLSearchParams(rawText);
              fastifyReq.body = Object.fromEntries(p.entries());
            } else {
              fastifyReq.body = rawText;
            }
          }
        }

        const handler = matched ? matched.handler : this.notFoundHandler;
        const returned = await handler(fastifyReq, fastifyReply);
        if (!reply.sent && returned !== undefined && returned !== fastifyReply) {
          reply.send(returned);
        }
      }
    } catch (error) {
      await this.errorHandler(error, fastifyReq, fastifyReply);
    }

    for (const hook of scope.onSend) {
      const next = await hook(fastifyReq, fastifyReply, reply.payload);
      if (next !== undefined) reply.payload = next;
    }

    const response = reply.toResponse(method);

    // Run onResponse hooks (e.g. audit logging) before returning so D1 writes finish inside the request lifecycle.
    for (const hook of scope.onResponse) {
      await hook(fastifyReq, fastifyReply);
    }

    return response;
  }
}
