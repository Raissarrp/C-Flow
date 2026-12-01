import { cp, rm } from 'node:fs/promises';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
await rm(new URL('dist/', root), { recursive: true, force: true });
await cp(new URL('web/', root), new URL('dist/', root), { recursive: true });
await build({
  entryPoints: ['build/native-export.js'],
  outfile: 'dist/js/export.js',
  format: 'esm',
  bundle: true,
  target: 'chrome105',
  legalComments: 'linked'
});

// Keep the Android shell closed to external requests unless a catalog origin is configured.
if (process.env.CFLOW_WEB_URL) {
  const url = new URL(process.env.CFLOW_WEB_URL);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('CFLOW_WEB_URL deve conter apenas a origem HTTPS do C-Flow.');
  }
  const { readFile, writeFile } = await import('node:fs/promises');
  const script = new URL('dist/js/catalog.js', root);
  const html = new URL('dist/index.html', root);
  await writeFile(script, (await readFile(script, 'utf8'))
    .replace("'./api/catalog'", JSON.stringify(url.origin + '/api/catalog')));
  await writeFile(html, (await readFile(html, 'utf8'))
    .replace("connect-src 'self';", "connect-src 'self' " + url.origin + ";"));
}
