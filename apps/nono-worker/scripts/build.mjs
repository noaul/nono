import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(WORKER_ROOT, '../..');
const OUTFILE = path.join(WORKER_ROOT, 'dist/index.js');

const require = createRequire(import.meta.url);
const esbuild = require(path.join(WORKER_ROOT, 'node_modules/esbuild'));

if (process.argv.includes('--web')) {
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build', '-w', 'packages/web'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: { ...process.env, VITE_DEPLOYMENT_TARGET: 'cloudflare' },
  });
}

fs.mkdirSync(path.dirname(OUTFILE), { recursive: true });

// Exclude PostgreSQL/Prisma runtime and Node SMTP transport from the Cloudflare Worker bundle
// (Docker server keeps using them untouched; Worker uses D1Repository, R2, and fetch).
const stripDockerOnlyPlugin = {
  name: 'strip-docker-only',
  setup(build) {
    build.onResolve({ filter: /(?:^|\/)prisma\.repository(?:\.js|\.ts)?$|^(?:nodemailer|pg|@prisma\/adapter-pg|@prisma\/client)$/ }, (args) => ({
      path: args.path,
      namespace: 'docker-only-stub',
    }));
    build.onLoad({ filter: /.*/, namespace: 'docker-only-stub' }, (args) => ({
      contents: `
        export function createPrismaRepository() {
          throw new Error('PostgreSQL Prisma repository is not used in Cloudflare Worker runtime (${args.path})');
        }
        export default {
          createTransport() {
            throw new Error('Email delivery is disabled on Cloudflare Workers');
          }
        };
      `,
      loader: 'js',
    }));
  },
};

await esbuild.build({
  entryPoints: [path.join(WORKER_ROOT, 'src/index.ts')],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  platform: 'node',
  conditions: ['workerd'],
  external: ['node:*'],
  minify: true,
  nodePaths: [
    path.join(WORKER_ROOT, 'node_modules'),
    path.join(REPO_ROOT, 'node_modules'),
  ],
  banner: {
    js: 'import { createRequire as __cfCreateRequire } from "node:module"; const require = __cfCreateRequire(import.meta.url);',
  },
  plugins: [stripDockerOnlyPlugin],
  outfile: OUTFILE,
});

const raw = fs.readFileSync(OUTFILE);
const gzipped = zlib.gzipSync(raw);
console.log(
  `Built ${path.relative(REPO_ROOT, OUTFILE)}: ${(raw.length / 1024).toFixed(1)} KiB raw, ${(gzipped.length / 1024).toFixed(1)} KiB gzip`,
);
