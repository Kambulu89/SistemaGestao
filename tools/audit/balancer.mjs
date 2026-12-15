// Balanceador round-robin mínimo (só auditoria local): reparte pedidos por várias instâncias do backend e acrescenta
// X-Forwarded-For como um proxy real. Uso: node balancer.mjs <porta> <alvo1> <alvo2> ...
import http from 'node:http';
const [port, ...targets] = process.argv.slice(2);
let n = 0;
const counts = Object.fromEntries(targets.map((t) => [new URL(t).href, 0]));
http
  .createServer((req, res) => {
    if (req.url === '/__balancer') return res.end(JSON.stringify(counts));
    const target = new URL(targets[n++ % targets.length]);
    counts[target.href]++;
    const xff = [req.headers['x-forwarded-for'], req.socket.remoteAddress].filter(Boolean).join(', ');
    const p = http.request(
      { host: target.hostname, port: target.port, method: req.method, path: req.url, headers: { ...req.headers, 'x-forwarded-for': xff } },
      (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      },
    );
    p.on('error', () => {
      res.writeHead(502);
      res.end('balancer: instance unavailable');
    });
    req.pipe(p);
  })
  .listen(Number(port), '127.0.0.1');
