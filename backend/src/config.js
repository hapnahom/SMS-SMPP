const path = require('path');

function loadConfig(overrides = {}) {
  const rootDir = overrides.rootDir || path.resolve(__dirname, '..', '..');
  const backendDir = overrides.backendDir || path.resolve(__dirname, '..');
  const frontendDir = overrides.frontendDir || process.env.FRONTEND_DIR || path.join(rootDir, 'frontend');
  const dataDir = overrides.dataDir || process.env.DATA_DIR || path.join(rootDir, 'data');
  const uploadDir = overrides.uploadDir || process.env.UPLOAD_DIR || path.join(rootDir, 'uploads');
  const dbPath = overrides.dbPath || process.env.DB_PATH || path.join(dataDir, 'platform.sqlite');

  return {
    rootDir,
    backendDir,
    frontendDir,
    dataDir,
    uploadDir,
    dbPath,
    port: Number(overrides.port ?? process.env.PORT ?? 3000),
    host: overrides.host || process.env.HOST || '0.0.0.0',
    sessionCookieName: 'smpp_admin_session',
    smppDefaults: {
      host: process.env.SMPP_HOST || '',
      port: Number(process.env.SMPP_PORT || 2775),
      systemId: process.env.SMPP_SYSTEM_ID || '',
      password: process.env.SMPP_PASSWORD || '',
      sourceAddr: process.env.SMPP_SOURCE_ADDR || ''
    }
  };
}

module.exports = { loadConfig };
