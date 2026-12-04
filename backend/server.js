require('dotenv').config();
const { createApp } = require('./src/app');

const app = createApp();

app.start().then((addr) => {
  const port = typeof addr === 'object' && addr ? addr.port : app.config.port;
  console.log(`Enterprise Bulk SMS Platform listening on http://localhost:${port}`);
  console.log(`Company Portal available at http://localhost:${port}/portal`);
  console.log(`Legacy SMS Playground available at http://localhost:${port}/playground`);
});

process.on('SIGINT', async () => {
  await app.close();
  process.exit(0);
});
