# Sprint 2 procurement reconciliation — preparation only

Baseline: `developer2`, `a21baaf`. Targets: AESCS-52 and AESCS-56.

No database execution, creation/reset, fixtures, seeds, deployment, commit, push,
or Jira update is authorized by this preparation. The untracked `e ps` is preserved.

## Prepared schema and dependency order

1. Existing foundation migrations 001–006 retain their exact filenames and contents.
2. Saiyaf's `007_procurement.sql` stays unchanged: catalog, legacy requisitions,
   composite requisition-item primary key, immutable policy versions/decisions,
   and supplier-user receipt commitments.
3. New `008_procurement.sql` extends that schema. Its starting point is
   `a66bad8:database/proposals/008_procurement.sql`, not the incompatible older
   proposal from `d56fe50`/main.

008 creates exactly eleven tables: suppliers, supplier_users, approval_policies,
procurement_rfqs, procurement_rfq_suppliers, procurement_quotations,
procurement_quotation_items, procurement_purchase_orders,
procurement_purchase_order_items, approval_requests, approval_actions.
It adds requisitions.code/required_by_date/notes and requisition_items.id, keeping
the existing primary key and statuses. Nullable legacy dates preserve old drafts.
Generated references/line IDs do not manufacture approvers or decisions.
Redundant historical foreign keys are not recreated. Tenant-qualified references,
positive quantities/limits, uniqueness and append-only action history are retained.

Before any execution, reserve filename 008 with the team. Separately reconcile
the verification database's recorded 007_password_reset.sql and
010_cost_reporting.sql with approved historical SQL. Those files have not been
silently recreated or their ledger entries rewritten. The new runner refuses
an applied filename missing from the checkout. Thus the current verification
database intentionally cannot be upgraded until that provenance is reconciled.

Delivery is not a dependency of this procurement extension. No unrelated
historical migration has been changed or renumbered.

## Migration transactions

`scripts/migration-runner.ts` is importable without PostgreSQL or dotenv.
The command-line entry point is still `scripts/migrate.ts`; do not run it yet.
The runner rejects outer transaction commands before executing migration SQL,
understands comments, string literals and dollar-quoted function bodies, checks
declared dependencies and missing historical files, and serializes migration
runners with an advisory lock. Each file's schema and ledger insert share one
transaction; either failure rolls both back. Applied identities remain full
filenames. This is not a checksum system or proof of live schema equivalence.

## Compatibility and access

Express registration order is unchanged. Dated POST /requisitions and workspace
GET use the newer router with data.row/data.rows. Undated creation, plain GET,
/submit, /decisions and /history preserve the teammate's existing response shapes.
Database requisition statuses remain DRAFT/SUBMITTED/APPROVED/REJECTED;
PENDING_APPROVAL is a workspace presentation alias. Legacy bigint policy versions
remain separate from UUID project reviewer assignments.

Buyer requisitions, RFQs, pricing history, quotations and orders now retain
explicit project AND site grants. Order site access is derived through its
quotation/RFQ/requisition. Actions check the source site as well. Requester and
assigned reviewer must have site access when an assigned request is created.
Supplier portals continue to use explicit supplier-account ownership/invitations,
not buyer project grants or email matching.

`PROCUREMENT_LEGACY_APPROVAL_MODE` is an explicit transition setting:

- `legacy` (default): undated drafts keep the original global-policy flow.
- `assigned`: new legacy submissions require an explicit independent project
  reviewer and create an approval request. Existing unassigned pending requests
  cannot be decided until a separately reviewed transition is provided.

Workspace creation always uses assigned approval. An existing assigned request
always enforces the same independent/pending reviewer rule through either decision
API, regardless of the transition setting. A dated request missing its assignment
fails closed. Table existence no longer silently switches legacy submission mode.
No historical pending rows are assigned or backfilled by this change.

Supplier company IDs (`suppliers.id`) and supplier login IDs (`users.id`) stay
distinct. `supplier_users` maps them explicitly. Scorecard routes and the original
supplier_receipt_commitments foreign key are unchanged: supplier_id there is a
SUPPLIER_USER account ID. No historical UUID is reinterpreted.

## Decisions requiring approval before rollout

- Confirm explicit site grants for purchasing staff/reviewers; no project-wide
  exception is introduced. Any future exception needs team approval.
- Approve the named-reviewer/project/max-amount physical mapping versus the logical
  ERD's role/tier policy; preserve immutable policy snapshots.
- Decide when to switch undated drafts to assigned mode and how to review older
  pending requests. No invented reviewers or retroactive approvals.
- Approve supplier-account ownership mapping. Company-level scorecard aggregation
  remains separate work; existing user-level scorecards are preserved.
- Agree migration filename/history provenance and operational rollback approval.
- Confirm Sprint 2 ends at approved purchase orders. Currency/tax comparison,
  supplier-material contract prices and goods-receipt/return completion are not
  claimed by this preparation.

## Inspected checks and test execution boundary

Root typecheck is `tsc --noEmit` in both workspaces. Root lint runs ESLint on
backend/frontend source only. Neither starts the app, database, or migrations.
The Swagger checker parses/validates the document only. No npm dev/build/migrate,
seed, broad test suite or database-writing integration command was run.

Only these explicitly selected unit files were executed:

- migrationRunner.test.ts: injected fake client, no pg/application import; covers
  transaction commands, comments/function bodies, dependency order, missing ledger
  files, exact filename skips, schema failure and ledger failure rollback.
- procurementPreparation.test.ts: PostgreSQL module access is mocked; target guard,
  actual identity SELECT contract, project/site scopes, explicit legacy mode and
  independent pending reviewer checks.
- procurementDispatch.test.ts: actual dual-router mounting with mocked SQL; legacy
  draft/plain array versus workspace rows, unchanged default submit mode, explicit
  assigned cutover requiring a configured reviewer.
- procurement.test.ts: pool and transaction callbacks mocked; original regression
  tests retain their assertions, with fixtures updated for additional site checks.

Final results: 54 unit tests passed; both-workspace TypeScript and source lint
passed; explicit TypeScript compilation of the new test files and migration CLI
passed; OpenAPI validation passed. These do not prove that SQL has executed or
that integration acceptance has passed.

## Prepared real integration tests — NOT executed

Both procurement integration suites now require, before fixture writes:

- NODE_ENV=test;
- PROCUREMENT_INTEGRATION=1;
- PROCUREMENT_INTEGRATION_APPROVED=YES_DISPOSABLE_DATABASE;
- explicit configured DB_NAME=qorvenz_procurement_test;
- SELECT current_database() returning exactly qorvenz_procurement_test.

Neither qorvenz_db nor qorvenz_verification_test is an allowed target. The suites
do not create/reset databases, migrate, or seed. Each run inserts unique fixture
IDs into the separately approved disposable database. Fixtures are not cleaned
by destructive deletes or reseeding; immutable histories remain there.

`procurementWorkflow.integration.test.ts` prepares these ordered real-HTTP/SQL cases:

1. Create supplier company, reject unlinked login, explicitly map a different user ID.
2. Configure both policy kinds, create dated requisition, check SUBMITTED storage
   versus PENDING_APPROVAL response and assigned queue entry.
3. Deny same-project/no-site requester in both list contracts and hidden-site creation.
4. Deny unauthorized reviewer/blank rejection, approve once, reject repeat decision,
   inspect legacy history and verify immutable decision protection.
5. RFQ invitation, reject wrong quotation quantity, accept exact requested lines,
   verify quotation-derived pricing history.
6. Concurrent purchase-order requests: exactly one accepted allocation; supplier
   sees no pending order, then sees the approved OPEN order.
7. Preserve undated draft response, legacy submit, reason-based decision and history.

The existing procurement.integration.test.ts remains the teammate catalog/draft/
decision/scorecard suite, with stronger pre-write target and identity guards.
Run it in explicit legacy mode. Assigned-mode cutover, cross-company attacks,
reviewer demotion/revocation, stale/expired quotes and failure-injection acceptance
should be added to the release gate before claiming production readiness.

## Risks and rollback

Do not run down/007_procurement.sql as an extension rollback: it destroys the
preserved base model and extension dependencies prevent safe reversal.
Prefer application rollback retaining additive schema/data. After operational
writes, database recovery needs an approved restore plan and a decision about
post-backup transactions. Do not use DROP CASCADE or erase migration history.
008 has no automatic destructive down migration; this is intentional.

Next approval is limited to defining/provisioning the disposable procurement test
environment and agreeing migration-history/policy decisions. Database execution
must be separately authorized; preparation approval alone is insufficient.
