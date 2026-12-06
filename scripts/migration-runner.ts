/** Pure migration execution logic. Importing this module never opens a connection. */
export interface Migration { version: string; sql: string }
export interface MigrationClient {
  query(sql: string, values?: unknown[]): Promise<{ rows: { version?: string }[] }>;
}

const LOCK_KEY = [72681, 2];
const VERSION = /^\d{3}_[a-z0-9_]+\.sql$/;

/** Ignore comments and quoted values/bodies before examining statement commands. */
export function statementCommands(sql: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let index = 0;
  while (index < sql.length) {
    if (/\s/.test(sql[index])) { index++; continue; }
    if (sql.startsWith('--', index)) {
      const end = sql.indexOf('\n', index + 2);
      index = end < 0 ? sql.length : end + 1;
      continue;
    }
    if (sql.startsWith('/*', index)) {
      let depth = 1;
      index += 2;
      while (index < sql.length && depth) {
        if (sql.startsWith('/*', index)) { depth++; index += 2; }
        else if (sql.startsWith('*/', index)) { depth--; index += 2; }
        else index++;
      }
      if (depth) throw new Error('Unterminated SQL block comment.');
      continue;
    }
    if (sql[index] === "'" || sql[index] === '"') {
      const quote = sql[index];
      const escapeString = quote === "'" && /[eE]/.test(sql[index - 1] ?? '') &&
        (index < 2 || !/[a-zA-Z0-9_$]/.test(sql[index - 2]));
      let closed = false;
      index++;
      while (index < sql.length) {
        if (escapeString && sql[index] === '\\') { index += 2; continue; }
        if (sql[index] === quote) {
          if (sql[index + 1] === quote) { index += 2; continue; }
          index++;
          closed = true;
          break;
        }
        index++;
      }
      if (!closed) throw new Error('Unterminated SQL quoted value.');
      continue;
    }
    if (sql[index] === '$') {
      const delimiter = /^(\$[a-zA-Z_][a-zA-Z0-9_]*\$|\$\$)/.exec(sql.slice(index))?.[0];
      if (delimiter) {
        const end = sql.indexOf(delimiter, index + delimiter.length);
        if (end < 0) throw new Error('Unterminated SQL dollar-quoted body.');
        index = end + delimiter.length;
        continue;
      }
    }
    if (sql[index] === ';') {
      if (words.length) commands.push(words);
      words = [];
      index++;
      continue;
    }
    const word = /^[a-zA-Z_][a-zA-Z0-9_$]*/.exec(sql.slice(index))?.[0];
    if (word) { words.push(word.toUpperCase()); index += word.length; }
    else index++;
  }
  if (words.length) commands.push(words);
  return commands;
}

export function assertRunnerOwnedTransactions(migration: Migration): void {
  const commands = statementCommands(migration.sql);
  if (!commands.length) throw new Error(`Migration ${migration.version} has no SQL statements.`);
  for (const words of commands) {
    const first = words[0];
    const transactionCommand = ['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'ABORT', 'SAVEPOINT', 'RELEASE'].includes(first) ||
      (first === 'START' && words[1] === 'TRANSACTION') ||
      (first === 'PREPARE' && words[1] === 'TRANSACTION') ||
      (first === 'SET' && words[1] === 'TRANSACTION') ||
      (first === 'SET' && words.slice(1, 5).join(' ') === 'SESSION CHARACTERISTICS AS TRANSACTION');
    if (transactionCommand) {
      throw new Error(`Migration ${migration.version} contains ${words.slice(0, 2).join(' ')}. The migration runner must own transaction boundaries.`);
    }
  }
}

export function dependencies(sql: string): string[] {
  return [...sql.matchAll(/^\s*--\s*depends-on:\s*([^\r\n]+)$/gmi)]
    .flatMap(match => match[1].split(',').map(value => value.trim()));
}

export function validateMigrationPlan(migrations: Migration[], appliedVersions: Set<string>): Migration[] {
  const names = new Set<string>();
  const ordered = [...migrations].sort((a, b) => a.version.localeCompare(b.version, 'en'));
  for (const migration of ordered) {
    if (!VERSION.test(migration.version) || names.has(migration.version)) {
      throw new Error(`Invalid or duplicate migration filename: ${migration.version}`);
    }
    names.add(migration.version);
    assertRunnerOwnedTransactions(migration);
  }
  const missing = [...appliedVersions].filter(version => !names.has(version));
  if (missing.length) {
    throw new Error(`Applied migration files are missing from this checkout: ${missing.join(', ')}. Reconcile historical SQL before running migrations.`);
  }
  const available = new Set(appliedVersions);
  for (const migration of ordered) {
    for (const required of dependencies(migration.sql)) {
      if (!VERSION.test(required) || !available.has(required)) {
        throw new Error(`Migration ${migration.version} requires earlier migration ${required}.`);
      }
    }
    available.add(migration.version);
  }
  return ordered;
}

/** Call only after a separately approved database connection has been established. */
export async function executeMigrations(
  client: MigrationClient,
  migrations: Migration[],
  log: (message: string) => void = () => {},
): Promise<number> {
  // Reject invalid local SQL before even creating the ledger or taking a lock.
  validateMigrationPlan(migrations, new Set());
  await client.query('SELECT pg_advisory_lock($1, $2)', LOCK_KEY);
  try {
    let appliedVersions: Set<string>;
    await client.query('BEGIN');
    try {
      await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        id SERIAL PRIMARY KEY,
        version VARCHAR(255) UNIQUE NOT NULL,
        applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      )`);
      const applied = await client.query('SELECT version FROM schema_migrations');
      appliedVersions = new Set(applied.rows.map(row => row.version!));
      validateMigrationPlan(migrations, appliedVersions);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    let appliedCount = 0;
    for (const migration of [...migrations].sort((a, b) => a.version.localeCompare(b.version, 'en'))) {
      if (appliedVersions.has(migration.version)) {
        log(`Skipping already applied migration: ${migration.version}`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [migration.version]);
        await client.query('COMMIT');
        appliedCount++;
        log(`Applied migration: ${migration.version}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    return appliedCount;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1, $2)', LOCK_KEY);
  }
}
