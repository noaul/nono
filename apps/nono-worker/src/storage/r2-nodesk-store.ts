import type { NodeskBatchFile } from '../../../../packages/server/src/services/nodesk-content.service.js';
import type { NodeskContentStoreLike } from '../../../../packages/server/src/types.js';
import defaultSiteContent from '../../../nodesk/src/config/site-content.json';
import defaultCardStyles from '../../../nodesk/src/config/card-styles.json';
import defaultAboutList from '../../../nodesk/src/app/about/list.json';
import defaultFriendsList from '../../../nodesk/src/app/friends/list.json';
import defaultPicturesList from '../../../nodesk/src/app/pictures/list.json';
import defaultProjectsList from '../../../nodesk/src/app/projects/list.json';
import defaultShareList from '../../../nodesk/src/app/share/list.json';
import defaultSnippetsList from '../../../nodesk/src/app/snippets/list.json';

const PUBLIC_RESOURCES = {
  about: 'src/app/about/list.json',
  friends: 'src/app/friends/list.json',
  pictures: 'src/app/pictures/list.json',
  projects: 'src/app/projects/list.json',
  share: 'src/app/share/list.json',
  shares: 'src/app/share/list.json',
  snippets: 'src/app/snippets/list.json',
  site: 'src/config/site-content.json',
  'site-content': 'src/config/site-content.json',
  'card-styles': 'src/config/card-styles.json',
} as const;

const BUNDLED_DEFAULTS: Record<string, unknown> = {
  'src/config/site-content.json': defaultSiteContent,
  'src/config/card-styles.json': defaultCardStyles,
  'src/app/about/list.json': defaultAboutList,
  'src/app/friends/list.json': defaultFriendsList,
  'src/app/pictures/list.json': defaultPicturesList,
  'src/app/projects/list.json': defaultProjectsList,
  'src/app/share/list.json': defaultShareList,
  'src/app/snippets/list.json': defaultSnippetsList,
};

const APP_LIST_PATH = /^src\/app\/(about|friends|pictures|projects|share|snippets)\/list\.json$/;
const CONFIG_PATH = /^src\/config\/(site-content|card-styles)\.json$/;
const IMAGE_PATH = /^public\/images\/(art|background|friends|pictures|project|share|social-buttons)\/[^/]+\.(avif|gif|jpe?g|png|svg|webp)$/i;
const ROOT_IMAGE_PATH = /^public\/(favicon\.png|images\/avatar(?:-[a-f0-9]{64})?\.(avif|gif|jpe?g|png|webp))$/i;

const LIST_DIRECTORIES = [
  /^src\/app\/(about|friends|pictures|projects|share|snippets)$/,
  /^src\/config$/,
  /^public\/images\/(art|background|friends|pictures|project|share|social-buttons)$/,
];

const R2_PREFIX = 'nodesk/';

function httpError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

export function isAllowedNodeskFile(logicalPath: string) {
  return APP_LIST_PATH.test(logicalPath) || CONFIG_PATH.test(logicalPath) || IMAGE_PATH.test(logicalPath) || ROOT_IMAGE_PATH.test(logicalPath);
}

export function normalizeNodeskLogicalPath(input: string) {
  const value = input.trim();
  if (!value || value.includes('\\') || value.includes('\0') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    throw httpError(400, 'Invalid NoDesk content path');
  }
  const segments = value.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw httpError(400, 'Invalid NoDesk content path');
  }
  return segments.join('/');
}

function decodeBase64(input: string) {
  if (input.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input)) {
    throw httpError(400, 'Invalid base64 content');
  }
  return Buffer.from(input, 'base64');
}

export function nodeskContentTypeFor(logicalPath: string): string {
  const lower = logicalPath.toLowerCase();
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.avif')) return 'image/avif';
  return 'application/octet-stream';
}

/**
 * Cloudflare R2-backed implementation of `NodeskContentStore` with bundled repository JSON defaults
 * so NoDesk works out-of-the-box on zero-VPS deployments and persists all edits/images to R2.
 */
export class R2NodeskContentStore implements NodeskContentStoreLike {
  constructor(private readonly getBucket: () => R2Bucket) {}

  publicPath(resource: string) {
    return PUBLIC_RESOURCES[resource as keyof typeof PUBLIC_RESOURCES] || null;
  }

  async readPublicJson(resource: string) {
    const logicalPath = this.publicPath(resource);
    if (!logicalPath) throw httpError(404, 'NoDesk content resource not found');
    const content = await this.read(logicalPath);
    try {
      return JSON.parse(content.toString('utf8'));
    } catch {
      throw httpError(500, 'NoDesk content is not valid JSON');
    }
  }

  async read(logicalPath: string): Promise<Buffer<ArrayBuffer>> {
    const normalized = normalizeNodeskLogicalPath(logicalPath);
    if (!isAllowedNodeskFile(normalized)) throw httpError(400, 'NoDesk content path is not allowed');

    const obj = await this.getBucket().get(R2_PREFIX + normalized);
    if (obj) {
      return Buffer.from(await obj.arrayBuffer()) as Buffer<ArrayBuffer>;
    }
    if (Object.hasOwn(BUNDLED_DEFAULTS, normalized)) {
      return Buffer.from(JSON.stringify(BUNDLED_DEFAULTS[normalized], null, 2), 'utf8') as Buffer<ArrayBuffer>;
    }
    throw httpError(404, 'NoDesk content file not found');
  }

  async list(logicalPath: string): Promise<string[]> {
    const normalized = normalizeNodeskLogicalPath(logicalPath);
    if (!LIST_DIRECTORIES.some((pattern) => pattern.test(normalized))) {
      throw httpError(400, 'NoDesk content directory is not allowed');
    }

    const files = new Set<string>();
    const prefix = `${R2_PREFIX}${normalized}/`;
    let cursor: string | undefined;
    do {
      const page = await this.getBucket().list({ prefix, cursor });
      for (const obj of page.objects) {
        const logical = obj.key.slice(R2_PREFIX.length);
        if (isAllowedNodeskFile(logical)) files.add(logical);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);

    for (const bundledPath of Object.keys(BUNDLED_DEFAULTS)) {
      if (bundledPath.startsWith(`${normalized}/`) && isAllowedNodeskFile(bundledPath)) {
        files.add(bundledPath);
      }
    }

    return [...files].sort();
  }

  async listAllStored(): Promise<Array<{ path: string; body: Buffer }>> {
    const found = new Map<string, Buffer>();
    for (const [bundledPath, data] of Object.entries(BUNDLED_DEFAULTS)) {
      found.set(bundledPath, Buffer.from(JSON.stringify(data, null, 2), 'utf8'));
    }
    let cursor: string | undefined;
    do {
      const page = await this.getBucket().list({ prefix: R2_PREFIX, cursor });
      for (const obj of page.objects) {
        const logical = obj.key.slice(R2_PREFIX.length);
        if (!isAllowedNodeskFile(logical)) continue;
        const item = await this.getBucket().get(obj.key);
        if (item) found.set(logical, Buffer.from(await item.arrayBuffer()));
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);

    return [...found.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, body]) => ({ path, body }));
  }

  async batch(files: unknown): Promise<string[]> {
    if (!Array.isArray(files) || files.length === 0) {
      throw httpError(400, 'At least one NoDesk content file is required');
    }
    const entries = files.map((input: unknown) => {
      const file = input as Partial<NodeskBatchFile> | null;
      if (!file || typeof file.path !== 'string' || (typeof file.contentBase64 !== 'string' && file.contentBase64 !== null)) {
        throw httpError(400, 'Invalid NoDesk content file');
      }
      const normalized = normalizeNodeskLogicalPath(file.path);
      if (!isAllowedNodeskFile(normalized)) throw httpError(400, 'NoDesk content path is not allowed');
      return {
        logicalPath: normalized,
        content: file.contentBase64 === null ? null : decodeBase64(file.contentBase64),
      };
    });

    if (new Set(entries.map((entry) => entry.logicalPath)).size !== entries.length) {
      throw httpError(400, 'Duplicate NoDesk content path');
    }

    const bucket = this.getBucket();
    for (const entry of entries) {
      const key = R2_PREFIX + entry.logicalPath;
      if (entry.content === null) {
        await bucket.delete(key);
      } else {
        await bucket.put(key, entry.content, {
          httpMetadata: { contentType: nodeskContentTypeFor(entry.logicalPath) },
        });
      }
    }

    return entries.map((entry) => entry.logicalPath);
  }
}
