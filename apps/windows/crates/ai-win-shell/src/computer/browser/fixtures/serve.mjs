import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const fixture = await readFile(new URL('./managed-page.html', import.meta.url));

let requests = 0;
const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/fixture') {
    requests += 1;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(fixture);
  } else if (request.method === 'GET' && request.url === '/fixture-status') {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ requests }));
  } else if (request.method === 'GET' && request.url === '/different-scope') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Outside the browser binding</title>');
  } else {
    response.writeHead(404);
    response.end();
  }
});

server.listen(0, '127.0.0.1', () => {
  process.stdout.write(`http://127.0.0.1:${server.address().port}/fixture\n`);
});
