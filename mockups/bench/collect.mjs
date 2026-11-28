// Receives one final report POSTed by a mockup page (?collect=http://localhost:5180), prints it
// and exits. Used for real-time measurements: --virtual-time-budget makes rAF/FPS meaningless.
// Usage: node mockups/bench/collect.mjs [port] [timeoutMs]
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 5180);
const timeoutMs = Number(process.argv[3] ?? 120000);
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    res.writeHead(204, { 'access-control-allow-origin': '*' }).end();
    if (req.method !== 'POST' || body.includes('PROGRESS')) return;
    console.log(body);
    server.close();
    process.exit(0);
  });
});
server.listen(port);
setTimeout(() => {
  console.log('TIMEOUT no report');
  process.exit(1);
}, timeoutMs);
