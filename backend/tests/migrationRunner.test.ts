import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  assertRunnerOwnedTransactions,
  executeMigrations,
  statementCommands,
  validateMigrationPlan,
  type Migration,
} from '../../scripts/migration-runner';

// No pg, application, pool, dotenv, network, or migration CLI imports: all SQL
// execution is an injected in-memory fake. These tests cannot write a database.
const base = { version: '007_procurement.sql', sql: 'CREATE TABLE example(id integer);' };
const extension = { version: '008_procurement.sql', sql: '-- depends-on: 007_procurement.sql\nALTER TABLE example ADD COLUMN note text;' };

function client(applied: string[] = [], reject?: (sql: string) => boolean) {
  return { query: vi.fn(async (sql: string, _values?: unknown[]) => {
    if (reject?.(sql)) throw new Error('Injected query failure');
    return { rows: sql === 'SELECT version FROM schema_migrations' ? applied.map(version => ({ version })) : [] };
  }) };
}

describe('migration SQL transaction ownership', () => {
  it.each(['BEGIN;', 'COMMIT;', 'END WORK;', 'ROLLBACK;', 'ABORT;', 'START TRANSACTION;',
    'SAVEPOINT s;', 'RELEASE SAVEPOINT s;', 'PREPARE TRANSACTION \'x\';', 'SET TRANSACTION READ ONLY;',
    'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;'])('rejects outer %s', sql => {
    expect(() => assertRunnerOwnedTransactions({ version: base.version, sql })).toThrow('runner must own');
  });

  it('handles comments, doubled quotes, escaped strings and dollar-quoted PL/pgSQL', () => {
    const sql = `/* BEGIN; /* nested COMMIT; */ */
      CREATE FUNCTION example() RETURNS trigger LANGUAGE plpgsql AS $body$
        BEGIN RAISE EXCEPTION 'COMMIT;'; END;
      $body$;
      -- ROLLBACK;
      INSERT INTO example VALUES ('can''t; COMMIT;', E'can\\\'t; END;');
      CREATE TABLE "BEGIN;" ("END" text);`;
    expect(() => assertRunnerOwnedTransactions({ version: base.version, sql })).not.toThrow();
    expect(statementCommands(sql)).toHaveLength(3);
  });

  it('still detects a real transaction command after quoted bodies and comments', () => {
    const sql = "DO $$ BEGIN RAISE NOTICE 'not a transaction'; END $$; /* comment */ COMMIT;";
    expect(() => assertRunnerOwnedTransactions({ version: base.version, sql })).toThrow('COMMIT');
  });

  it.each(['/* unfinished', "SELECT 'unfinished", 'DO $body$ unfinished'])('rejects malformed SQL %s', sql => {
    expect(() => assertRunnerOwnedTransactions({ version: base.version, sql })).toThrow('Unterminated');
  });

  it('rejects comment-only migrations', () => {
    expect(() => assertRunnerOwnedTransactions({ version: base.version, sql: '-- nothing\n' })).toThrow('no SQL');
  });
});

describe('migration dependency plan', () => {
  it('orders extension after base, preserving the existing full filename identities', () => {
    expect(validateMigrationPlan([extension, base], new Set()).map(m => m.version)).toEqual([base.version, extension.version]);
  });
  it('refuses a missing dependency', () => {
    expect(() => validateMigrationPlan([extension], new Set())).toThrow('requires earlier migration');
  });
  it('refuses applied migrations missing from the checkout', () => {
    expect(() => validateMigrationPlan([base, extension], new Set(['007_password_reset.sql']))).toThrow('Applied migration files are missing');
  });
  it('does not treat a matching numeric prefix as the same migration', () => {
    const passwordReset = { version: '007_password_reset.sql', sql: 'CREATE TABLE reset_token(id integer);' };
    expect(validateMigrationPlan([base, passwordReset], new Set([passwordReset.version]))).toHaveLength(2);
  });
  it('refuses invalid and duplicate filenames', () => {
    expect(() => validateMigrationPlan([base, base], new Set())).toThrow('duplicate');
    expect(() => validateMigrationPlan([{ ...base, version: '../unsafe.sql' }], new Set())).toThrow('Invalid');
  });
  it('validates the checked-in migration chain without executing any SQL', () => {
    const directory = resolve(__dirname, '../../database/migrations');
    const migrations: Migration[] = readdirSync(directory).filter(name => name.endsWith('.sql'))
      .map(version => ({ version, sql: readFileSync(resolve(directory, version), 'utf8') }));
    expect(() => validateMigrationPlan(migrations, new Set())).not.toThrow();
    const sql = migrations.find(m => m.version === extension.version)!.sql;
    expect(sql.match(/CREATE TABLE\s+/g)).toHaveLength(11);
    expect(sql).not.toMatch(/DROP\s+(?:TABLE|COLUMN|CONSTRAINT)/i);
    expect(sql).not.toMatch(/INSERT\s+INTO/i);
    expect(sql).toContain('ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid()');
  });
});

describe('atomic schema and ledger execution using a fake client only', () => {
  it('keeps schema and ledger insert inside the same runner-owned transaction', async () => {
    const fake = client([base.version]);
    expect(await executeMigrations(fake, [base, extension])).toBe(1);
    const commands = fake.query.mock.calls.map(([sql]) => sql);
    const schema = commands.indexOf(extension.sql);
    expect(commands[schema - 1]).toBe('BEGIN');
    expect(commands[schema + 1]).toBe('INSERT INTO schema_migrations (version) VALUES ($1)');
    expect(commands[schema + 2]).toBe('COMMIT');
    expect(commands[0]).toBe('SELECT pg_advisory_lock($1, $2)');
    expect(commands.at(-1)).toBe('SELECT pg_advisory_unlock($1, $2)');
    expect(fake.query).toHaveBeenCalledWith('INSERT INTO schema_migrations (version) VALUES ($1)', [extension.version]);
  });

  it('rolls back schema failure without recording a ledger entry', async () => {
    const fake = client([base.version], sql => sql === extension.sql);
    await expect(executeMigrations(fake, [base, extension])).rejects.toThrow('Injected');
    const commands = fake.query.mock.calls.map(([sql]) => sql);
    expect(commands).not.toContain('INSERT INTO schema_migrations (version) VALUES ($1)');
    expect(commands.slice(-2)).toEqual(['ROLLBACK', 'SELECT pg_advisory_unlock($1, $2)']);
  });

  it('rolls back the schema if ledger recording fails', async () => {
    const fake = client([base.version], sql => sql.startsWith('INSERT INTO schema_migrations'));
    await expect(executeMigrations(fake, [base, extension])).rejects.toThrow('Injected');
    const commands = fake.query.mock.calls.map(([sql]) => sql);
    expect(commands.slice(commands.indexOf(extension.sql) + 1)).toEqual([
      'INSERT INTO schema_migrations (version) VALUES ($1)', 'ROLLBACK', 'SELECT pg_advisory_unlock($1, $2)',
    ]);
  });

  it('rejects transaction-breaking SQL before contacting the fake database', async () => {
    const fake = client();
    await expect(executeMigrations(fake, [{ ...base, sql: 'COMMIT;' }])).rejects.toThrow('runner must own');
    expect(fake.query).not.toHaveBeenCalled();
  });

  it('rolls back ledger bootstrap and applies no schema when history is missing', async () => {
    const fake = client(['010_cost_reporting.sql']);
    await expect(executeMigrations(fake, [base, extension])).rejects.toThrow('missing from this checkout');
    expect(fake.query.mock.calls.map(([sql]) => sql)).not.toContain(base.sql);
    expect(fake.query.mock.calls.map(([sql]) => sql).slice(-2)).toEqual(['ROLLBACK', 'SELECT pg_advisory_unlock($1, $2)']);
  });

  it('skips only exact applied filenames', async () => {
    const fake = client([base.version, extension.version]);
    expect(await executeMigrations(fake, [base, extension])).toBe(0);
    expect(fake.query.mock.calls.map(([sql]) => sql)).not.toContain(extension.sql);
  });
});
