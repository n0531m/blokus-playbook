// Cloud Run HTTP entrypoint for Blokus AR Coach.
import { createApp } from './app.mjs';
import { initCloudServices } from './firebase.mjs';
import { mountDataRoutes } from './routes_data.mjs';
import { initVertexVisionClient, mountVisionRoute } from './vision_scan.mjs';

const port = Number(process.env.PORT || 8080);
const host = '0.0.0.0';

const svc = initCloudServices();
const vision = initVertexVisionClient();
const hasAuth = Boolean(svc.auth && svc.webConfig);
const hasStorage = Boolean(svc.db && svc.bucket);
const hasVision = Boolean(vision);

const { app, pool, close } = createApp({
  features: {
    auth: hasAuth,
    storage: hasStorage,
    vision: hasVision,
  },
  extraRoutes: (expressApp, { pool: workerPool }) => {
    mountDataRoutes(expressApp, {
      webConfig: svc.webConfig,
      verifyTokenFn: svc.auth ? (tok) => svc.auth.verifyIdToken(tok) : null,
      db: svc.db,
      bucket: svc.bucket,
      bucketName: svc.bucketName,
      hasStorage,
    });
    if (vision) {
      mountVisionRoute(expressApp, {
        pool: workerPool,
        genaiClient: vision.client,
        model: vision.model,
      });
    }
  },
});

pool.waitReady()
  .then(() => {
    const server = app.listen(port, host, () => {
      console.log(`Blokus Playbook server listening on http://${host}:${port} (auth=${hasAuth}, storage=${hasStorage}, vision=${hasVision})`);
    });
    const shutdown = () => {
      server.close(() => {
        close();
        process.exit(0);
      });
      setTimeout(() => process.exit(0), 3000).unref();
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  })
  .catch((err) => {
    console.error('Failed to initialize coach worker pool:', err);
    close();
    process.exit(1);
  });
