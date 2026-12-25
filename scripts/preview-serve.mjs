// 本地预览服务器：.tmp/preview 的构建产物 + public/ 静态资源 + /api 与 /ws 代理到 8787。
// 仅用于本机截图验证，不进仓库产物。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const root = path.resolve(process.cwd());
const preview = path.join(root, '.tmp', 'preview');
const pub = path.join(root, 'public');
const PORT = Number(process.env.PREVIEW_PORT || 5205);
const API = 'http://127.0.0.1:8787';

const MIME = {
  '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.glb': 'model/gltf-binary', '.hdr': 'application/octet-stream',
};

function tryFile(base, rel) {
  const f = path.join(base, rel);
  if (!f.startsWith(base)) return null;
  try {
    if (fs.statSync(f).isFile()) return f;
  } catch {
    return null;
  }
  return null;
}

const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);

  // --- API 代理 ---
  if (url.startsWith('/api')) {
    const p = http.request(
      { host: '127.0.0.1', port: 8787, path: req.url, method: req.method, headers: { ...req.headers, host: '127.0.0.1:8787' } },
      (up) => {
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
      },
    );
    p.on('error', () => { res.writeHead(502); res.end('api proxy error'); });
    req.pipe(p);
    return;
  }

  const rel = url === '/' ? '/index.html' : url;
  // 优先 preview，其次 public
  let file = tryFile(preview, rel) || tryFile(pub, rel);
  if (!file) {
    // SPA fallback
    file = tryFile(preview, '/index.html');
  }
  if (!file) { res.writeHead(404); res.end('404'); return; }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
});

// --- WS 代理（极简：TCP 透传，足够单页预览） ---
server.on('upgrade', (req, socket, head) => {
  const target = net.connect(8787, '127.0.0.1', () => {
    target.write(
      `${req.method} ${req.url} HTTP/1.1\r\n` +
        Object.entries(req.headers).map(([k, v]) => `${k}: ${v}\r\n`).join('') +
        '\r\n',
    );
    if (head?.length) target.write(head);
    socket.pipe(target).pipe(socket);
  });
  target.on('error', () => socket.destroy());
  socket.on('error', () => target.destroy());
});

server.listen(PORT, '127.0.0.1', () => console.log(`preview server: http://127.0.0.1:${PORT}`));
