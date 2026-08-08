import config from './config.js';
import { createApp } from './app.js';

const app = await createApp();

const server = app.listen(config.port, () => {
  const dialect = app.locals.db.dialect;
  console.log(`[convert] API listening on http://localhost:${config.port} (storage: ${dialect})`);
  console.log(`[convert] Frontend served from ${config.webDir}`);
});

async function shutdown(signal) {
  console.log(`[convert] ${signal} received, shutting down`);
  server.close(async () => {
    try {
      await app.locals.db.close();
    } finally {
      process.exit(0);
    }
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
