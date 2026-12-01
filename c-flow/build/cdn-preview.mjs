import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Serve this variant on its own localhost port so its cache cannot affect the PWA.
const origin = 'http://localhost:8081';
const directory = fileURLToPath(new URL('../web/', import.meta.url));
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png'
};
const browserTailwind = 'https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.1.18';
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    const path = resolve(directory, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
    const extension = extname(path);
    if (!path.startsWith(directory.endsWith(sep) ? directory : directory + sep) || !mime[extension]) {
      response.writeHead(404).end();
      return;
    }
    let content = await readFile(path);
    if (extension === '.html') {
      content = content.toString('utf8')
        .replace('<html lang="pt-BR">', '<html lang="pt-BR" data-preview="cdn">')
        .replace("script-src 'self'", "script-src 'self' https://cdn.jsdelivr.net")
        .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
        .replace('<link rel="stylesheet" href="./assets/tailwind.css" data-tailwind>',
          '<script src="' + browserTailwind + '"></script>');
    }
    response.writeHead(200, { 'Content-Type': mime[extension], 'X-Content-Type-Options': 'nosniff' }).end(content);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(8081, '127.0.0.1', () => console.log(origin));
