import fs from 'fs';
import path from 'path';
import { Client } from 'pg';
import dotenv from 'dotenv';
import { executeMigrations, validateMigrationPlan } from './migration-runner';

dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config();

async function runMigrations() {
  const directory = path.resolve(__dirname, '../database/migrations');
  const migrations = fs.readdirSync(directory)
    .filter(version => version.endsWith('.sql'))
    .map(version => ({ version, sql: fs.readFileSync(path.join(directory, version), 'utf8') }));
  validateMigrationPlan(migrations, new Set());

  const client = new Client({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    user: process.env.DB_USER || 'qorvenz_user',
    password: process.env.DB_PASSWORD || 'qorvenz_dev_secret_2026',
    database: process.env.DB_NAME || 'qorvenz_db',
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 5000,
  });
  try {
    await client.connect();
    const count = await executeMigrations(client, migrations, console.log);
    console.log(`Migration complete. Newly applied: ${count}; checked: ${migrations.length}.`);
  } finally {
    await client.end();
  }
}

runMigrations().catch(error => {
  console.error('Migration failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
