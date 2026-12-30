/**
 * Bundles the server and its dependencies into dist/, so the npm package
 * installs nothing else. Usage: node scripts/build.mjs [output directory]
 */
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';

const { version } = JSON.parse(await readFile('package.json', 'utf-8'));
const outdir = process.argv[2] ?? 'dist';
await rm(outdir, { recursive: true, force: true });

const { metafile } = await build({
  entryPoints: ['src/mcp.ts', 'src/server.ts', 'src/setup.ts'],
  outdir,
  bundle: true,
  define: { ATLAS_VERSION: JSON.stringify(version) },
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  platform: 'node',
  format: 'esm',
  target: 'node20',
  minify: true,
  keepNames: true,
  legalComments: 'none', // Collected below instead
  metafile: true,
  logLevel: 'warning',
  // CommonJS dependencies call require() for Node's built-in modules
  banner: { js: "import{createRequire as __createRequire}from'node:module';const require=__createRequire(import.meta.url);" },
});

// The licenses of the bundled packages require their notices to be included
const packages = new Set();
for (const input of Object.keys(metafile.inputs)) {
  const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (match) packages.add(match[1]);
}
const notices = [];
for (const directory of [...packages].sort()) {
  const { name, version, license } = JSON.parse(await readFile(join(directory, 'package.json'), 'utf-8'));
  const files = (await readdir(directory)).filter(file => /^(licen[sc]e|copying|notice)/i.test(file));
  // A few packages only state their license in package.json
  const texts = await Promise.all(files.map(file => readFile(join(directory, file), 'utf-8')));
  notices.push([`${name} ${version} (${license})`, ...texts.map(text => text.trim())].join('\n\n'));
}
await writeFile(
  join(outdir, 'THIRD_PARTY_LICENSES.txt'),
  `This package includes the following software.\n\n${notices.join(`\n\n${'-'.repeat(80)}\n\n`)}\n`,
);
console.log(`Bundled ${packages.size} packages into ${outdir}`);
