# Isolated procurement test environment — Stage 1 only

Provisioned 4 December 2026. Branch: `feature/sprint2-procurement-reconciliation`.
No migrations, seeds, synthetic application records, integration tests or deployment
were executed. This environment is deliberately empty.

## Environment

| Item | Value |
| --- | --- |
| Container | `qorvenz_procurement_test_pg16` |
| Server version verified | PostgreSQL `16.15` |
| Host endpoint | `127.0.0.1:55434` |
| Container port | `5432` |
| Database | `qorvenz_procurement_test` |
| Database owner / runner | `qorvenz_procurement_runner` |
| New independent volume | `qorvenz_procurement_test_pg16_data` |
| Separate Compose project | `qorvenz-procurement-test` |
| Separate Docker network | `qorvenz-procurement-test_default` |

The image is pinned to the locally available PostgreSQL 16 image digest:
`postgres@sha256:aa6cb33cf4c19c765cefcf48d96176258800870a9a1e930ad126200f9d825139`.
Docker publishes PostgreSQL to IPv4 localhost only; no wildcard host binding.
The container uses no existing PostgreSQL data volumes or application bind mounts.
Restart policy is `no` so startup remains an explicit test-environment action.

The runner is a non-superuser, with NOCREATEDB, NOCREATEROLE, NOREPLICATION and
NOBYPASSRLS. It owns only the approved test database and can create objects there
for later authorized migrations. It cannot connect to this instance's `postgres`
or `template1` maintenance databases. This separate instance contains neither
`qorvenz_db` nor `qorvenz_verification_test`.

## Private configuration and credentials

Private directory, outside Git and the working application environment:

`C:\Users\Sajath\Qorvenz_Private_Procurement_Test_55434`

Files:

- `compose.yaml`: separate test-only Docker configuration.
- `postgres-admin-password`: unique bootstrap/admin password, mounted read-only
  as a Docker Compose secret. No password is embedded in Compose or Docker's
  persisted environment configuration.
- `runner.credential.xml`: unique runner password stored as a Windows-protected
  PSCredential. Only the same Windows user on this machine can normally decrypt it.
- `stage1-verification.json`: non-secret provisioning verification summary.

Directory inheritance is disabled. Only the current Windows account and SYSTEM
have access. Do not print credential objects/passwords, copy this directory into
the repository, or replace working `.env` files with these credentials.
The Docker/host administrator remains trusted and can administer this isolated
instance. Localhost publication does not make it accessible from other machines.

## Health and lifecycle commands

Run these against the separate project only:

```powershell
$testPrivate = 'C:\Users\Sajath\Qorvenz_Private_Procurement_Test_55434'
docker compose -p qorvenz-procurement-test -f "$testPrivate\compose.yaml" ps
docker inspect qorvenz_procurement_test_pg16 --format '{{.State.Health.Status}}'
docker port qorvenz_procurement_test_pg16
```

When an explicit stop/start is wanted, without removing storage:

```powershell
docker compose -p qorvenz-procurement-test -f "$testPrivate\compose.yaml" stop
docker compose -p qorvenz-procurement-test -f "$testPrivate\compose.yaml" start
```

Do not use the working project's Compose configuration for this instance. Do not
run `down -v`, remove volumes, or reset databases without separate approval.
The test volume is declared external in this separate configuration to avoid
accidental volume deletion through normal Compose teardown.

## Read-only database access

Use a fresh PowerShell session. These commands do not change the application's
DB_* environment variables or display passwords. The installed PostgreSQL 18
client can connect to this PostgreSQL 16 server.

```powershell
$testPrivate = 'C:\Users\Sajath\Qorvenz_Private_Procurement_Test_55434'
$runnerCredential = Import-Clixml -LiteralPath "$testPrivate\runner.credential.xml"
$previousPassword = $env:PGPASSWORD
try {
    $env:PGPASSWORD = $runnerCredential.GetNetworkCredential().Password
    & 'C:\Program Files\PostgreSQL\18\bin\psql.exe' `
        -X -h 127.0.0.1 -p 55434 `
        -U qorvenz_procurement_runner -d qorvenz_procurement_test `
        -v ON_ERROR_STOP=1 `
        -c 'BEGIN READ ONLY; SELECT current_database(), current_user, version(); SELECT count(*) AS public_tables FROM pg_tables WHERE schemaname=''public''; ROLLBACK;'
    if ($LASTEXITCODE -ne 0) { throw 'Read-only test connection failed.' }
} finally {
    if ($null -eq $previousPassword) {
        Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
    } else {
        $env:PGPASSWORD = $previousPassword
    }
    $runnerCredential = $null
}
```

Do not remove `BEGIN READ ONLY` or introduce DDL/DML under the Stage 1 approval.

## Verification performed

- Container health: healthy.
- External TCP connection to `127.0.0.1:55434`: successful with the runner password.
- Actual database/user: `qorvenz_procurement_test` / `qorvenz_procurement_runner`.
- Server version: 16.15; internal server port: 5432.
- No non-system base tables or non-system relations were found. There is no
  `schema_migrations` table and no application/test data.
- Existing database read-only before/after fingerprints matched for row contents,
  columns, constraints, indexes, triggers, functions, sequences and migration ledger.
  `qorvenz_db`: 23 public tables, 8 migrations; `qorvenz_verification_test`: 25 public
  tables, 10 migrations. Existing storage was not mounted or changed by provisioning.
- `e ps` remained unchanged. Prepared source and migration changes were retained.

## Next approval gates

1. Backend owner/team lead reviews the prepared 008 SQL, strict site policy,
   supplier identity mapping and migration filename reservation. Legacy mode stays
   `legacy`; no historical pending approvals or grants are backfilled.
2. Separately approve applying the current ten-file 001–008 procurement chain to
   this exact empty database only. Missing password-reset/cost historical files
   are not prerequisites for the clean procurement-only chain; upgrades of the
   existing verification database remain blocked and outside this setup.
3. Inspect the resulting schema and ledger using read-only checks. Expect 007
   before 008, ten migration records and approximately 41 public tables without a
   persistent session table. Table count alone is not acceptance evidence.
4. Only after another explicit approval, run the guarded procurement integration
   suites with test-only credentials and explicit DB_HOST/DB_PORT/DB_NAME. They
   will create synthetic fixture records and must never target the working server.

No migration or integration command is authorized by this Stage 1 setup.
