import http from 'node:http';
import { fixtureHandler } from './site.js';

/** Serves the fixture site so analyses can be exercised without external egress. */
export function startFixtureSite({ port = 0 } = {}) {
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const result = fixtureHandler(pathname);
    res.writeHead(result.status, { 'content-type': result.contentType });
    res.end(result.body);
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        origin: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { origin } = await startFixtureSite({ port: Number(process.env.FIXTURE_PORT ?? 4310) });
  console.log(`[convert] fixture site running at ${origin}`);
}
