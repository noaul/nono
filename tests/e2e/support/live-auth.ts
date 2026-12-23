import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';

const username = process.env.E2E_USERNAME || '';
const password = process.env.E2E_PASSWORD || '';
const sessionCookie = process.env.E2E_SESSION_COOKIE || '';

export function hasLiveBrowserAuth() {
  return Boolean((username && password) || sessionCookie);
}

export async function authenticateLiveSession(page: Page) {
  const baseUrl = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5173';
  const origin = new URL(baseUrl).origin;

  if (sessionCookie) {
    const value = normalizeSessionCookie(sessionCookie);
    await applySessionCookie(page, origin, value);
    return;
  }

  const key = crypto.createHash('sha256').update(`${origin}|${username}`).digest('hex').slice(0, 16);
  const cachePath = path.join(os.tmpdir(), `nono-e2e-session-${key}.cookie`);
  const lockPath = `${cachePath}.lock`;

  if (await tryApplyCachedCookie(page, origin, cachePath)) {
    return;
  }

  await withFileLock(lockPath, async () => {
    if (await tryApplyCachedCookie(page, origin, cachePath)) {
      return;
    }

    await page.context().clearCookies({ name: 'nono_session' });
    const response = await page.request.post('/api/auth/login', {
      headers: { origin },
      data: { username, password },
    });
    expect(response.status(), 'Expected /api/auth/login to establish a browser session').toBe(200);

    const cookie = (await page.context().cookies(origin)).find((item) => item.name === 'nono_session');
    expect(cookie?.value, 'Expected nono_session cookie after /api/auth/login').toBeTruthy();
    fs.writeFileSync(cachePath, cookie!.value, { encoding: 'utf8', mode: 0o600 });
  });
}

function normalizeSessionCookie(raw: string) {
  return raw.replace(/^nono_session=/, '').split(';', 1)[0].trim();
}

async function applySessionCookie(page: Page, origin: string, value: string) {
  await page.context().clearCookies({ name: 'nono_session' });
  await page.context().addCookies([{ name: 'nono_session', value, url: origin }]);
}

async function tryApplyCachedCookie(page: Page, origin: string, cachePath: string) {
  if (!fs.existsSync(cachePath)) return false;
  const cached = fs.readFileSync(cachePath, 'utf8').trim();
  if (!cached) return false;

  await applySessionCookie(page, origin, cached);
  const sessionCheck = await page.request.get('/api/auth/session');
  if (sessionCheck.status() !== 200) return false;
  const body = (await sessionCheck.json().catch(() => null)) as { data?: { authenticated?: boolean } } | null;
  return body?.data?.authenticated === true;
}

async function withFileLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 20_000;
  let fd: number | null = null;
  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > 30_000) fs.unlinkSync(lockPath);
      } catch {
        // Another worker released it just now.
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for live auth lock: ${lockPath}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  try {
    return await fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
}
