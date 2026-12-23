import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCli } from './run-cli.mjs';

const REQUIRED_ROUTES = ['/readyz', '/', '/login', '/nodesk'];
const REQUIRED_ASSETS = ['/nodesk/images/nodesk-ambient-wallpaper.png'];
const RETIRED_PAGES = [
  ['/nomoney/dashboard?probe=discard', 'https://money.noaul.com/'],
  ['/nostar/?probe=discard', 'https://stars.noaul.com/'],
  ['/yumi/domains?probe=discard', 'https://money.noaul.com/'],
];
const RETIRED_REQUESTS = [
  ['GET', '/nomoney/api/readyz'],
  ['GET', '/api/nostar/repositories'],
  ['GET', '/yumi/api/internal/status'],
  ['GET', '/nostar/assets/index.js'],
  ['POST', '/nomoney/'],
];
export async function acceptDeployment({
  baseUrl = 'http://127.0.0.1:8188',
  fetchImpl = fetch,
  headers = {},
  log = console.log,
} = {}) {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
  const routes = [];

  for (const routePath of REQUIRED_ROUTES) {
    const url = `${normalizedBaseUrl}${routePath}`;
    const response = await fetchImpl(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${routePath} returned HTTP ${response.status}`);
    routes.push({ path: routePath, status: response.status });
    log(`accepted ${routePath} (${response.status})`);
  }

  const assets = [];
  for (const assetPath of REQUIRED_ASSETS) {
    const url = `${normalizedBaseUrl}${assetPath}`;
    const response = await fetchImpl(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${assetPath} returned HTTP ${response.status}`);
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.toLowerCase().startsWith('image/')) {
      throw new Error(`${assetPath} returned unexpected content type ${contentType || '(missing)'}`);
    }
    const signature = new Uint8Array(await response.arrayBuffer()).subarray(0, 8);
    if (!hasPngSignature(signature)) {
      throw new Error(`${assetPath} did not contain a valid PNG signature`);
    }
    assets.push({ path: assetPath, status: response.status });
    log(`accepted ${assetPath} (${response.status})`);
  }

  const retiredRoutes = [];
  for (const [method, routePath, expectedHome] of [
    ...RETIRED_PAGES.map(([routePath, home]) => ['GET', routePath, home]),
    ...RETIRED_REQUESTS,
  ]) {
    const response = await fetchImpl(`${normalizedBaseUrl}${routePath}`, {
      method,
      headers: { ...headers, accept: 'text/html' },
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
    const location = response.headers.get('location');
    const blocked = response.status === 404 && !location;
    const redirected = expectedHome && response.status === 302 && location === expectedHome &&
      response.headers.get('referrer-policy') === 'no-referrer';
    if (!blocked && !redirected) {
      throw new Error(`${method} ${routePath} returned unexpected HTTP ${response.status}`);
    }
    retiredRoutes.push({ path: routePath, method, status: response.status, location });
    log(`accepted ${method} ${routePath} (${response.status})`);
  }

  return { routes, assets, retiredRoutes };
}

function hasPngSignature(bytes) {
  const expected = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return bytes.length >= expected.length && expected.every((byte, index) => bytes[index] === byte);
}

function parseCliArgs(argv) {
  let baseUrl = 'http://127.0.0.1:8188';
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--base-url') baseUrl = argv[++index];
    else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  return { baseUrl };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await runCli(
    () => acceptDeployment(parseCliArgs(process.argv.slice(2))),
    { onSuccess: (result) => console.log(`deployment accepted: ${result.routes.length} routes, ${result.assets.length} required assets, ${result.retiredRoutes.length} retired-route checks`) },
  );
}
