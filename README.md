# Enterprise Bulk SMS Management Platform (`smpp-middleware`)

Pure JavaScript Node.js + built-in SQLite + SMPP middleware extended into an internal Bulk SMS Management Platform with a separate Company Portal.

## Project Structure

- `backend/` — Node.js HTTP server, `node:sqlite` database, migrations, RBAC, billing engine, SMPP session pool, and REST APIs (`backend/server.js`, `backend/src/`).
- `frontend/` — Admin Platform SPA (`frontend/index.html`, `frontend/js/main.js`) and separate Company Portal SPA (`frontend/portal.html`, `frontend/js/portal.js`).
- `scripts/build.js` — Validates backend & frontend JS syntax and builds `frontend/dist/`.
- `test/` — Unit, workflow, and API-to-UI alignment E2E tests (`node --test`).
- `server.js` — Root entrypoint launching `backend/server.js`.
- `index.html` — Legacy SMS API Playground (`/playground`).

## Commands

```bash
npm install
npm run build
npm test
npm start
```

## Access

- **Admin Platform:** `http://localhost:3000/` (`admin` / `Admin123!`)
- **Company Portal:** `http://localhost:3000/portal` (`horizon_portal` / `Portal123!`)
- **Legacy Playground:** `http://localhost:3000/playground`
- **Health:** `http://localhost:3000/health`
