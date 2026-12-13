import { createServer } from 'node:http';
import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const app = createApp();
const server = createServer((req, res) => {
  app.handle(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { code: 'internal', message: 'Internal error.' } }));
    }
  });
});

server.listen(config.port, config.host, () => {
  console.log(`ZapToll ${config.version} listening on http://${config.host}:${config.port}`);
  console.log(`database ${config.dbPath}`);
  console.log(`sandbox top-up ${config.sandboxTopup ? 'on' : 'off'}`);
  console.log(`stripe ${config.stripeSecretKey ? 'checkout configured' : 'not configured'}`);
  console.log(`usdc webhook ${config.usdcWebhookSecret ? 'configured' : 'not configured'}`);
  console.log(`usdc solana ${config.usdcSolanaAddress ? 'deposit address set' : 'not configured'}`);
});

function shutdown() {
  server.close(() => {
    app.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
