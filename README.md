# Qorvenz Supply Chain System

React, TypeScript, and Vite frontend with an Express API and PostgreSQL database.

## Requirements

- Node.js 18 or newer and npm 9 or newer
- Docker with Docker Compose

## Run locally

1. Keep your existing `.env`. For a new installation, copy `.env.example` to `.env` and configure it.
2. Install dependencies: `npm install`
3. Start PostgreSQL: `npm run docker:up`
4. Apply database migrations: `npm run db:migrate`
5. Optionally load development sample data: `npm run db:seed`
6. Start the frontend and API: `npm run dev`

Frontend: http://localhost:5173

API health check: http://localhost:4000/health

## Project files

- `frontend/`: web application and its tests
- `backend/`: API application and its tests
- `database/migrations/`: schema migrations and rollback SQL
- `database/seeds/`: development sample data
- `scripts/`: database and project validation commands
- `docs/`: setup instructions, database documentation, and API specification
- `docker-compose.yml`: local PostgreSQL service
- `.env` and `.env.example`: local configuration and configuration template
- `package.json` and `package-lock.json`: workspace commands and dependencies

## Verification

- Build: `npm run build`
- Tests: `npm test`
- Type checking: `npm run typecheck`
- Lint: `npm run lint`
- API specification: `npm run openapi:check`

See [development setup](docs/DEVELOPMENT_SETUP.md) and [database documentation](docs/database.md).
