// Cloud Run HTTP entrypoint for Blokus AR Coach.
import { createApp } from './app.mjs';

const port = Number(process.env.PORT || 8080);
const host = '0.0.0.0';

const { app, pool, close } = createApp();

pool.waitReady()
  .then(() => {
    const server = app.listen(port, host, () => {
      console.log(`Blokus Playbook server listening on http://${host}:${port}`);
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
