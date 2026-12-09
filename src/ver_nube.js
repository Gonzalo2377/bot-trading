// Enseña en http://localhost:8789 la página de la carpeta docs/ tal y como se verá en GitHub Pages.
//   node src/simulador.js --nube   (hace una pasada y actualiza docs/)
//   node src/ver_nube.js
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './candles.js';

const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json' };
const server = http
  .createServer(async (req, res) => {
    const file = path.join(ROOT, 'docs', path.normalize(new URL(req.url, 'http://x').pathname).replace(/^[/\\]+/, '') || 'index.html');
    if (!file.startsWith(path.join(ROOT, 'docs'))) return res.writeHead(403).end();
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  })
const PORT = Number(process.env.PORT) || 8789;
server.listen(PORT, '127.0.0.1', () => console.log(`Página de la nube: http://localhost:${PORT}`));
