# Offline Customer Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable approved CRM users to create customers with two managed images while offline, see and edit pending records immediately, and resume an idempotent, permission-checked Firebase sync when connectivity returns.

**Architecture:** New customer creation becomes a local-first outbox pipeline backed by versioned IndexedDB. A single-flight client coordinator calls trusted Firebase Functions to validate current identity, detect cross-branch phone conflicts, create/resume a stable customer operation, upload deterministic image paths, and finalize only after object verification; a generated Service Worker keeps the app shell available offline.

**Tech Stack:** React 19, Vite 8, `vite-plugin-pwa` 1.3.0/Workbox, Firebase Web SDK 12, Firebase Functions v2 on Node 22, Firestore, Cloud Storage, `idb` 8.0.3, Vitest, Node test runner, Firebase Emulator Suite.

**Spec:** `docs/superpowers/specs/2026-09-30-offline-customer-sync-design.md`

## Global Constraints

- Offline customer creation stores form data, customer photo and place photo; both image slots retain the managed paths `customers/{customerId}/customer-photo` and `customers/{customerId}/place-photo`.
- A pending customer is visible and editable immediately; a synced customer is not editable offline in version 1.
- Offline authorization expires exactly 7 days after the last successful online identity verification; expired queues remain stored.
- Queue records are scoped to the creating Firebase UID; another UID cannot list, edit, discard or sync them.
- Every retry reuses the original `operationId`, `customerId` and image paths; no automatic destructive rollback is permitted.
- All server writes revalidate current Custom Claims against the canonical Firestore profile; cached role/branch values are never server authority.
- Cross-branch duplicate responses must not disclose customer ID, branch ID, name, phone or other PII to Staff/Branch Manager.
- Existing Firestore and Storage security controls must not be weakened. No provisional public upload path is allowed.
- Phone-index apply is dry-run-first, guarded and blocked by every ambiguous phone; it does not rewrite, merge or delete Customer documents.
- Do not log raw phone, customer name/address/note, images, download URLs, Firebase tokens or credentials.
- Do not implement offline edits for already-synced customers, Activity/Sales/Gifts offline queues, automatic customer merge or background-sync promises that iOS cannot reliably meet.

## Review Focus

- iPhone storage quota/eviction and Blob structured-clone failures must produce a visible local-save failure, never false success; pinned in Task 3.
- Device clock rollback/forward must not extend the 7-day offline authorization window; pinned by monotonic expiry comparison and future-verified-time rejection in Task 2.
- Ambiguous Laos phone formats and duplicate groups must block index apply without leaking cross-branch data; pinned in Tasks 4, 5 and 7.
- Simultaneous `online`, startup, visibility and manual triggers must run one operation at a time and recover stale leases after reload; pinned in Task 8.
- A crash after Firestore create or after one image upload must resume from verified checkpoints without a second customer, phone-index entry or object; pinned in Tasks 5, 6 and 8.

---

## File Structure

### New client files

- `src/offline/offlineModel.js`: queue schemas, statuses, payload canonicalization, digests and seven-day identity decisions.
- `src/offline/offlineModel.test.js`: pure domain/expiry/digest tests.
- `tests/fixtures/customer-sync-payloads.json`: shared client/backend canonical payload and digest vectors.
- `src/offline/offlineDb.js`: versioned IndexedDB stores and UID-scoped repository/lease API.
- `src/offline/offlineDb.test.js`: transaction, Blob, quota and schema-upgrade tests.
- `src/offline/customerSyncApi.js`: callable wrappers and normalized client error contract.
- `src/offline/customerSyncApi.test.js`: callable request/result mapping tests.
- `src/offline/syncCoordinator.js`: checkpoint state machine and single-flight queue runner.
- `src/offline/syncCoordinator.test.js`: reconnect, partial resume, conflict and concurrency tests.
- `src/offline/OfflineSyncContext.js`: React context object only.
- `src/offline/OfflineSyncProvider.jsx`: identity cache, connectivity listeners, queue subscriptions and sync actions.
- `src/offline/OfflineSyncProvider.test.jsx`: provider lifecycle and UID isolation tests.
- `src/offline/useOfflineSync.js`: context hook.
- `src/offline/OfflineSyncPage.jsx`: pending/failed/review list and manual actions.
- `src/offline/OfflineSyncPage.test.jsx`: Lao status/action UI tests.
- `src/offline/ConnectivityBanner.jsx`: accessible offline banner.
- `src/offline/ConnectivityBanner.test.jsx`: online/offline rendering tests.
- `src/pwa/registerServiceWorker.js`: Workbox registration/update boundary.

### Modified client/config files

- `package.json`, `package-lock.json`: add `idb@^8.0.3` and `vite-plugin-pwa@^1.3.0`.
- `vite.config.js`: generated Service Worker/app-shell precache; exclude Firebase API caching.
- `src/main.jsx`: register Service Worker.
- `src/firebase/config.js`: persistent Firestore cache initialization and safe multi-tab fallback.
- `src/context/AuthContext.jsx`: cached online verification and offline identity fallback.
- `src/context/AuthContextObject.js`: expose the verified-online timestamp and the raw logout action required by the offline provider/logout guard boundary.
- `src/App.jsx`: mount `OfflineSyncProvider` and `/offline-sync` route.
- `src/components/AppShell.jsx`: render connectivity banner.
- `src/components/Navbar.jsx`: sync count/link and guarded logout.
- `src/components/CustomerCard.jsx`: local image/status presentation and pending-safe actions.
- `src/customers/CustomerFormPage.jsx`: local-first create and pending-edit paths while preserving online edits for synced customers.
- `src/customers/CustomersPage.jsx`: merge remote and current-UID local records by stable customer ID.
- `src/customers/CustomerDetailPage.jsx`: read pending local customer when remote document is absent/partial.
- `src/services/customersService.js`: stop direct create use in the UI and expose remote read/subscribe primitives only.
- `src/services/imageService.js`: prepared-image checksum metadata helpers without changing current validation limits.
- `src/styles/components.css`, `src/styles/screens.css`: offline banner, sync badge/page and pending card styles.
- Corresponding existing tests beside every modified component/service.

### New backend files

- `functions/src/customerSyncDomain.js`: validation, conservative Laos phone normalization, stable digests, status/error types and customer payload construction.
- `functions/src/customerSync.js`: prepare, finalize, conflict resolution and admin review operations.
- `functions/test/customerSyncDomain.test.js`: normalization/digest/validation tests.
- `functions/test/customerSync.test.js`: callable operation/idempotency/privacy/partial-state tests.
- `functions/test/helpers/fakeCustomerSyncFirestore.js`: focused in-memory transaction/query/bucket fake.

### Modified backend/security files

- `functions/src/index.js`: export four reviewed callables and preserve typed customer-sync error codes.
- `functions/test/customerSyncCallableContract.test.js`: exported callable/error-mapping contract.
- `firestore.rules`: deny all direct client access to server-only sync/index/review collections and deny legacy direct Customer creation after the callable flow is verified; never add client writes to server-only collections.
- `tests/rules/firestore.rules.test.js`: direct access and actor-matrix assertions for sync collections.
- `tests/rules/storage.rules.test.js`: reaffirm deterministic managed-image rules for partial/resume uploads.

### New migration/operations files

- `scripts/customer-phone-index/core.mjs`: normalization analysis, digest, duplicate grouping and deterministic plan.
- `scripts/customer-phone-index/core.test.js`: clean/duplicate/ambiguous/idempotent cases.
- `scripts/customer-phone-index/applyGuard.mjs`: production apply guard.
- `scripts/customer-phone-index/applyGuard.test.js`: missing/mismatched confirmation tests.
- `scripts/backfill-customer-phone-index.mjs`: CLI dry-run/apply orchestration.
- `scripts/backfill-customer-phone-index.test.js`: default dry-run, blocked ambiguity and safe apply tests.
- `docs/deployment/offline-customer-sync-rollout.md`: exact backup, migration, deploy, acceptance and rollback runbook.

---

### Task 1: Offline app shell and pinned dependencies

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `vite.config.js`
- Create: `src/pwa/registerServiceWorker.js`
- Modify: `src/main.jsx`
- Modify: `src/pwa/pwaAssets.test.js`
- Modify: `src/styles/pwaShell.test.js`

**Interfaces:**
- Consumes: existing `public/manifest.webmanifest` and Vite build.
- Produces: `registerOfflineAppShell(): () => void`, called once by `src/main.jsx`; generated `dist/sw.js` and manifest assets after production build.

- [ ] **Step 1: Add failing PWA configuration/source tests**

Assert that Vite uses `VitePWA`, `registerType: 'autoUpdate'`, navigation fallback to `/index.html`, same-origin asset precaching, and no runtime-cache rule for Firestore, Functions, Storage or Identity Toolkit endpoints. Assert that `main.jsx` calls `registerOfflineAppShell()`.

- [ ] **Step 2: Run the focused tests and verify RED**

Run: `npm.cmd test -- --run src/pwa/pwaAssets.test.js src/styles/pwaShell.test.js`

Expected: FAIL because the plugin and registration module do not exist.

- [ ] **Step 3: Install exact compatible dependencies**

Run: `npm.cmd install idb@^8.0.3`

Then run: `npm.cmd install --save-dev vite-plugin-pwa@^1.3.0`

Expected: `package.json` and lockfile contain the two dependencies; no audit-fix operation is run.

- [ ] **Step 4: Implement the app-shell boundary**

Add `registerOfflineAppShell()` in `src/pwa/registerServiceWorker.js`, configure `VitePWA` generateSW precaching, retain the existing manifest values, and keep Firebase API calls network-owned. Registration errors log only stage/code/message and do not prevent normal online startup.

- [ ] **Step 5: Run focused tests and production build**

Run: `npm.cmd test -- --run src/pwa/pwaAssets.test.js src/styles/pwaShell.test.js`

Then run: `npm.cmd run build`

Expected: tests PASS; build emits `dist/sw.js` plus Workbox assets and completes successfully.

- [ ] **Step 6: Commit**

```powershell
git add package.json package-lock.json vite.config.js src/main.jsx src/pwa/registerServiceWorker.js src/pwa/pwaAssets.test.js src/styles/pwaShell.test.js
git commit -m "feat: add offline app shell"
```

### Task 2: Offline queue domain and identity expiry

**Files:**
- Create: `src/offline/offlineModel.js`
- Create: `src/offline/offlineModel.test.js`
- Create: `tests/fixtures/customer-sync-payloads.json`

**Interfaces:**
- Consumes: customer form values, prepared `File`/`Blob` metadata and verified auth identity.
- Produces:
  - `OFFLINE_AUTH_MAX_AGE_MS = 604800000`
  - `canonicalizeCustomerSyncPayload({ customerId, values, expectedImages }) -> object`
  - `digestCanonicalPayload(payload, cryptoImpl = globalThis.crypto) -> Promise<string>`
  - `createOfflineIdentity({ uid, role, branchId, accountStatus, verifiedAt }) -> object`
  - `offlineIdentityDecision(identity, { uid, now }) -> { allowed, reason }`
  - `createPendingCustomerRecord(input) -> PendingCustomerRecord`
  - `withPendingCustomerEdit(record, { values, imageRefs, payloadDigest, now }) -> PendingCustomerRecord`

- [ ] **Step 1: Write failing domain tests**

Cover stable canonical key ordering/digest, immutable IDs/owner, allowed statuses, exact 7-day boundary, expired identity, wrong UID, non-approved identity and a `verifiedAt` value unreasonably in the future. The future timestamp must be rejected rather than extend offline access. Add shared fixture vectors with hard-coded SHA-256 values that the backend test in Task 4 must also consume.

- [ ] **Step 2: Run the test and verify RED**

Run: `npm.cmd test -- --run src/offline/offlineModel.test.js`

Expected: FAIL because `offlineModel.js` does not exist.

- [ ] **Step 3: Implement minimal pure model functions**

Use Web Crypto SHA-256 over UTF-8 deterministic JSON. Editing is allowed only at checkpoint `local_saved`; preserve `operationId`, `customerId`, owner fields and `createdAtLocal`, reset retry fields, and recompute digest outside the mutator.

- [ ] **Step 4: Run focused tests and verify GREEN**

Run: `npm.cmd test -- --run src/offline/offlineModel.test.js`

Expected: all domain tests PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/offline/offlineModel.js src/offline/offlineModel.test.js tests/fixtures/customer-sync-payloads.json
git commit -m "feat: define offline customer queue model"
```

### Task 3: UID-scoped IndexedDB repository

**Files:**
- Create: `src/offline/offlineDb.js`
- Create: `src/offline/offlineDb.test.js`
- Modify: `src/test/setup.js`

**Interfaces:**
- Consumes: `PendingCustomerRecord` and prepared image Blobs from Task 2.
- Produces:
  - `openOfflineDb() -> Promise<IDBPDatabase>`
  - `savePendingCustomer({ record, images }, options?) -> Promise<void>`
  - `getPendingCustomer(ownerUid, customerId) -> Promise<{ record, images } | null>`
  - `listPendingCustomers(ownerUid) -> Promise<PendingCustomerRecord[]>`
  - `subscribePendingCustomers(ownerUid, listener) -> unsubscribe`
  - `updatePendingCustomer(ownerUid, customerId, updater) -> Promise<PendingCustomerRecord>`
  - `discardPendingCustomer(ownerUid, customerId) -> Promise<void>`
  - `acquireSyncLease(ownerUid, operationId, { holderId, now, leaseMs }) -> Promise<boolean>`
  - `releaseSyncLease(ownerUid, operationId, holderId) -> Promise<void>`
  - `cacheOfflineIdentity(identity)`, `readOfflineIdentity(uid)`, `clearOfflineIdentity(uid)`
  - `requestDurableStorage(storageManager = navigator.storage) -> Promise<{ persisted, quota, usage }>`

- [ ] **Step 1: Add the IndexedDB test environment and failing repository tests**

Install `fake-indexeddb@^6.2.5` as a dev dependency and wire it only into the Vitest environment. Test 0/1/2 Blob atomic writes, UID-scoped list/get/discard, subscription emission, schema upgrade retention, stale lease takeover, active lease rejection, quota preflight rejection and a simulated structured-clone/transaction abort that leaves no partial record or blob.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm.cmd test -- --run src/offline/offlineDb.test.js`

Expected: FAIL because repository functions do not exist.

- [ ] **Step 3: Install the IndexedDB test implementation**

Run: `npm.cmd install --save-dev fake-indexeddb@^6.2.5`

- [ ] **Step 4: Implement versioned stores and atomic transactions**

Use `idb` with stores `pendingCustomers`, `customerImages`, `offlineIdentities`, `syncLeases` and compound owner indexes. Never enumerate records for other UIDs into React state. Make subscription notifications in-process; startup always re-reads IndexedDB.

- [ ] **Step 5: Implement quota/persistence behavior**

Before image writes, compare `usage + preparedBytes` with `quota` when estimates exist, keep a safety margin of `max(5 MiB, quota * 0.05)`, and reject with code `local-storage-insufficient`. Treat missing APIs as unknown rather than success/failure. A failed `persist()` returns `persisted: false` without blocking a write that fits.

- [ ] **Step 6: Run focused tests and verify GREEN**

Run: `npm.cmd test -- --run src/offline/offlineDb.test.js src/offline/offlineModel.test.js`

Expected: all repository/model tests PASS.

- [ ] **Step 7: Commit**

```powershell
git add package.json package-lock.json src/test/setup.js src/offline/offlineDb.js src/offline/offlineDb.test.js
git commit -m "feat: persist offline customer outbox"
```

### Task 4: Customer sync backend domain

**Files:**
- Create: `functions/src/customerSyncDomain.js`
- Create: `functions/test/customerSyncDomain.test.js`
- Test: `tests/fixtures/customer-sync-payloads.json`

**Interfaces:**
- Consumes: raw callable payload and trusted actor.
- Produces:
  - `CustomerSyncError extends Error` with allowed callable `code`.
  - `normalizeLaosPhone(raw) -> { displayPhone, canonicalPhone }`
  - `phoneKeyFor(canonicalPhone) -> string`
  - `canonicalCustomerSyncPayload(input) -> object`
  - `customerSyncPayloadDigest(payload) -> string`
  - `validatePrepareCustomerSyncInput(data, actor) -> ValidatedPrepareInput`
  - `customerCreateFields(validated, actor, FieldValue) -> object`
  - `expectedManagedImages(customerId, imageManifest) -> object`

- [ ] **Step 1: Write failing phone and payload tests**

Pin these equivalences: `020 5555 1234`, `+856 20 5555 1234`, `00856-20-5555-1234` -> `8562055551234`. Allow separators only from whitespace, `-`, `.`, `(`, `)`. Reject letters, extensions, bare `2055551234`, too-short/too-long national numbers, multiple plus signs and country codes other than 856. Pin validation of IDs, statuses, priorities, birth date, branch selection and 0/1/2 image manifests. Read the shared fixture and assert every server canonical payload/digest equals the client fixture exactly.

- [ ] **Step 2: Run backend domain tests and verify RED**

Run: `node --test functions/test/customerSyncDomain.test.js`

Expected: FAIL because the domain module does not exist.

- [ ] **Step 3: Implement conservative normalization and typed errors**

Use Node `crypto.createHash('sha256')`. Canonical national length after `856` must be 8–10 digits; an input not beginning with `0`, `+856` or `00856` is ambiguous and rejected. Do not log the rejected raw value.

- [ ] **Step 4: Implement customer payload validation/building**

Preserve the existing Customer document contract and server timestamps/status timestamps. Staff/Manager branch comes only from actor; Admin must provide a known target branch. Image references remain null until finalization.

- [ ] **Step 5: Run backend domain tests and verify GREEN**

Run: `node --test functions/test/customerSyncDomain.test.js`

Expected: all domain tests PASS.

- [ ] **Step 6: Commit**

```powershell
git add functions/src/customerSyncDomain.js functions/test/customerSyncDomain.test.js
git commit -m "feat: validate offline customer sync payloads"
```

### Task 5: Transactional prepare and duplicate-review backend

**Files:**
- Create: `functions/src/customerSync.js`
- Create: `functions/test/customerSync.test.js`
- Create: `functions/test/helpers/fakeCustomerSyncFirestore.js`

**Interfaces:**
- Consumes: Task 4 domain helpers and `{ db, bucket }` services.
- Produces:
  - `prepareCustomerSyncOperation(services, actor, data) -> Promise<PrepareResult>`
  - `getCustomerSyncReviewQueueOperation(services, actor, data) -> Promise<{ reviews }>`
  - `resolveCustomerSyncConflictOperation(services, actor, data) -> Promise<ReviewResult>`
- `PrepareResult.status` is one of `prepared`, `complete`, `duplicate-same-branch`, `duplicate-other-branch`, `review-pending`, `review-rejected`.

- [ ] **Step 1: Write failing prepare/idempotency tests**

Test first create, exact retry, operation-ID/digest mismatch, existing same-ID ownership mismatch, Staff/Manager own branch, Admin target branch, claims/profile enforcement through the wrapper contract, and concurrent transaction retries producing one Customer/operation/phone-key entry.

- [ ] **Step 2: Write failing duplicate/privacy tests**

Test same-branch result status returns only the existing ID the actor may read; cross-branch Staff/Manager result status returns no target ID/branch/name/phone; Admin review has necessary details; explicit same-branch override appends another reference; Admin approve/reject requires non-empty reason and writes actor/time without changing the existing customer.

- [ ] **Step 3: Run focused backend tests and verify RED**

Run: `node --test functions/test/customerSync.test.js`

Expected: FAIL because operations/fake do not exist.

- [ ] **Step 4: Implement transactional prepare**

In one Firestore transaction read `customerSyncOperations/{operationId}`, `customerPhoneKeys/{phoneKey}` and `customers/{customerId}`; validate retry invariants; create the Customer with null managed paths, append the phone reference and write operation checkpoint. Never trust client actor/timestamps.

- [ ] **Step 5: Implement review operations**

Store cross-branch review state in the operation record. Only Admin may list/resolve. Rejected operations remain auditable and never create the new Customer. Approved operations become resumable by the original owner UID.

- [ ] **Step 6: Run focused tests and verify GREEN**

Run: `node --test functions/test/customerSync.test.js functions/test/customerSyncDomain.test.js`

Expected: all prepare/duplicate tests PASS.

- [ ] **Step 7: Commit**

```powershell
git add functions/src/customerSync.js functions/test/customerSync.test.js functions/test/helpers/fakeCustomerSyncFirestore.js
git commit -m "feat: prepare idempotent customer sync"
```

### Task 6: Image finalization and callable exports

**Files:**
- Modify: `functions/src/customerSync.js`
- Modify: `functions/test/customerSync.test.js`
- Modify: `functions/src/index.js`
- Create: `functions/test/customerSyncCallableContract.test.js`

**Interfaces:**
- Consumes: prepared operation from Task 5 and deterministic Storage paths.
- Produces:
  - `finalizeCustomerSyncOperation(services, actor, data) -> Promise<{ status: 'complete', customerId, imageStoragePath, placeImageStoragePath }>`
  - callable exports `prepareCustomerSync`, `finalizeCustomerSync`, `getCustomerSyncReviewQueue`, `resolveCustomerSyncConflict`.

- [ ] **Step 1: Add failing finalization tests**

Test 0/1/2 expected images, missing object, wrong path, MIME, size or SHA-256, wrong owner, duplicate finalize, crash after first upload, and retry after both uploads. The fake bucket must return object bytes/metadata so SHA-256 is computed server-side rather than trusted from custom metadata.

- [ ] **Step 2: Add failing callable contract tests**

Assert all four exports use the shared callable wrapper and `CustomerSyncError` preserves only Firebase-supported error codes: `already-exists`, `failed-precondition`, `invalid-argument`, `permission-denied`, `unauthenticated`, `unavailable`, `internal`. Assert duplicate/review outcomes stay successful result statuses and are never passed to `HttpsError` as custom codes.

- [ ] **Step 3: Run tests and verify RED**

Run: `node --test functions/test/customerSync.test.js functions/test/customerSyncCallableContract.test.js`

Expected: FAIL because finalization/exports are absent.

- [ ] **Step 4: Implement verified finalization**

For each expected slot, read the exact bucket object, enforce <= 5,000,000 bytes and MIME `image/jpeg|image/png|image/webp`, compute SHA-256 from bytes, compare with the operation manifest, then transactionally write managed paths and mark the operation complete. No expected image keeps its field null.

- [ ] **Step 5: Export callables and safe logging**

Extend the wrapper to map `CustomerSyncError` without exposing details. Log operation name, stage and error code/message after redaction; do not log request data.

- [ ] **Step 6: Run Functions suite**

Run: `npm.cmd run test:functions`

Then run: `npm.cmd --prefix functions run lint`

Expected: all Functions tests and lint PASS.

- [ ] **Step 7: Commit**

```powershell
git add functions/src/customerSync.js functions/test/customerSync.test.js functions/src/index.js functions/test/customerSyncCallableContract.test.js
git commit -m "feat: finalize offline customer sync"
```

### Task 7: Guarded phone-index backfill

**Files:**
- Create: `scripts/customer-phone-index/core.mjs`
- Create: `scripts/customer-phone-index/core.test.js`
- Create: `scripts/customer-phone-index/applyGuard.mjs`
- Create: `scripts/customer-phone-index/applyGuard.test.js`
- Create: `scripts/backfill-customer-phone-index.mjs`
- Create: `scripts/backfill-customer-phone-index.test.js`
- Modify: `.gitignore`
- Modify: `package.json`

**Interfaces:**
- Consumes: read-only Customer snapshots and the pure `normalizeLaosPhone`/`phoneKeyFor` exports from Task 4; no second normalization implementation is allowed.
- Produces:
  - `analyzeCustomerPhoneIndex(customers) -> PhoneIndexPlan`
  - `digestPhoneIndexPlan(plan) -> string`
  - `assertPhoneIndexApplyGuard(args, env, plan) -> { project, digest }`
  - CLI `node scripts/backfill-customer-phone-index.mjs --project <id> [--apply ...]`

- [ ] **Step 1: Write failing core analysis tests**

Cover unique phones, same/cross-branch duplicate arrays, stable plan/digest regardless of input order, existing matching index as no-op, stale index as update, missing phone and ambiguous phone as blocking records, and zero Customer mutation instructions.

- [ ] **Step 2: Write failing guard/CLI tests**

Default is dry-run. Apply requires `--apply`, `--project`, matching `--confirm-project`, `--confirm-plan-digest`, `ALLOW_CUSTOMER_PHONE_INDEX=<project>`, zero blocking records and the exact reviewed plan digest. A dry-run with blockers exits non-zero after writing a PII-minimized artifact under `artifacts/private/`.

- [ ] **Step 3: Run tests and verify RED**

Run: `npm.cmd test -- --run scripts/customer-phone-index/core.test.js scripts/customer-phone-index/applyGuard.test.js scripts/backfill-customer-phone-index.test.js`

Expected: FAIL because modules do not exist.

- [ ] **Step 4: Implement deterministic dry-run and guarded batch apply**

Use Admin SDK only in apply mode. Write phone-index documents in bounded batches, never update/delete Customer documents, and make reruns converge to no-op. Artifact rows use customer ID fingerprint/branch/result, not raw phone/name/address.

- [ ] **Step 5: Add package scripts and private-artifact ignore**

Add `phone-index:dry-run` command without a hard-coded project and ensure `artifacts/private/` remains ignored.

- [ ] **Step 6: Run focused tests and a fixture dry-run**

Run: `npm.cmd test -- --run scripts/customer-phone-index/core.test.js scripts/customer-phone-index/applyGuard.test.js scripts/backfill-customer-phone-index.test.js`

Expected: all tests PASS; no live production apply is run.

- [ ] **Step 7: Commit**

```powershell
git add .gitignore package.json scripts/customer-phone-index scripts/backfill-customer-phone-index.mjs scripts/backfill-customer-phone-index.test.js
git commit -m "feat: add guarded customer phone index backfill"
```

### Task 8: Client callable API and resumable sync coordinator

**Files:**
- Create: `src/offline/customerSyncApi.js`
- Create: `src/offline/customerSyncApi.test.js`
- Create: `src/offline/syncCoordinator.js`
- Create: `src/offline/syncCoordinator.test.js`
- Modify: `src/services/imageService.js`
- Modify: `src/services/imageService.test.js`

**Interfaces:**
- Consumes: Task 3 repository, Task 6 callables and existing `uploadPreparedImage`.
- Produces:
  - `prepareCustomerSync(request)`, `finalizeCustomerSync(request)`, `getCustomerSyncReviewQueue()`, `resolveCustomerSyncConflict(request)` callable wrappers.
  - `uploadPreparedImage(path, file, { customMetadata } = {})` preserving current callers.
  - `syncPendingCustomer({ ownerUid, customerId, repository, api, upload, now }) -> Promise<SyncResult>`
  - `runPendingCustomerSync({ ownerUid, repository, api, upload, holderId, now }) -> Promise<QueueRunResult>`

- [ ] **Step 1: Write failing API/error mapping tests**

Assert exact callable names/request shapes and map Firebase callable codes/details to non-PII client error objects. Unknown/network errors become retryable `unavailable`; duplicate/review result statuses become non-automatic `needs_review` without throwing custom Firebase errors.

- [ ] **Step 2: Write failing coordinator checkpoint tests**

Cover clean success with 0/1/2 images, offline/unavailable before prepare, conflict before upload, failure after Customer create, failure after first image, failure before finalize, complete-result retry, fixed IDs/paths, exact custom metadata, and local cleanup only after verified complete.

- [ ] **Step 3: Write failing concurrency/lease tests**

Trigger startup/online/visibility/manual runs concurrently and assert one API sequence per operation. Assert another active lease is skipped and an expired lease resumes after simulated reload.

- [ ] **Step 4: Run focused tests and verify RED**

Run: `npm.cmd test -- --run src/offline/customerSyncApi.test.js src/offline/syncCoordinator.test.js src/services/imageService.test.js`

Expected: FAIL because API/coordinator are absent and upload metadata is unsupported.

- [ ] **Step 5: Implement API wrappers and backward-compatible upload metadata**

Keep image limits/types unchanged. Upload metadata includes operation ID, slot and client SHA-256 only; it contains no customer PII. Server still verifies object bytes.

- [ ] **Step 6: Implement the checkpoint state machine**

Persist every transition before the next network step. Automatic retry only handles retryable failures; duplicate/review/permission mismatch stops the record. Continue independent queue records after one record fails.

- [ ] **Step 7: Run focused tests and verify GREEN**

Run: `npm.cmd test -- --run src/offline/customerSyncApi.test.js src/offline/syncCoordinator.test.js src/services/imageService.test.js`

Expected: all focused tests PASS.

- [ ] **Step 8: Commit**

```powershell
git add src/offline/customerSyncApi.js src/offline/customerSyncApi.test.js src/offline/syncCoordinator.js src/offline/syncCoordinator.test.js src/services/imageService.js src/services/imageService.test.js
git commit -m "feat: resume offline customer sync"
```

### Task 9: Offline identity, provider lifecycle and logout guard

**Files:**
- Create: `src/offline/OfflineSyncContext.js`
- Create: `src/offline/OfflineSyncProvider.jsx`
- Create: `src/offline/OfflineSyncProvider.test.jsx`
- Create: `src/offline/useOfflineSync.js`
- Modify: `src/firebase/config.js`
- Modify: `src/context/AuthContext.jsx`
- Modify: `src/context/AuthContextObject.js`
- Modify: `src/App.jsx`
- Modify: `src/App.test.jsx`

**Interfaces:**
- Consumes: Task 2 identity decisions, Task 3 repository and Task 8 coordinator.
- Produces `useOfflineSync()` value:
  - `{ online, records, counts, lastSuccessfulSyncAt, syncing, syncNow, getLocalCustomer, saveLocalCustomer, editLocalCustomer, discardLocalCustomer, requestLogout }`.
- Auth context exposes `verifiedOnlineAt` and raw `performLogout`; `requestLogout` owns the pending-queue confirmation flow.

- [ ] **Step 1: Write failing Auth/offline identity tests**

Test online verification writes cache only after profile/claims match, offline startup uses same-UID unexpired approved cache, expired/future/wrong-UID cache cannot enter protected CRM, and no token/credential is written to the repository.

- [ ] **Step 2: Write failing provider lifecycle tests**

Test startup, `online`, `visibilitychange` and manual triggers; current UID subscription; other-UID records hidden; `online` is treated as a hint and failed API calls remain queued; listeners clean up on unmount/UID change.

- [ ] **Step 3: Write failing logout tests**

With zero active records logout immediately. With active records, show Lao count/meaning, cancellation keeps session, confirmation signs out without deleting queue, and same UID later restores it.

- [ ] **Step 4: Run focused tests and verify RED**

Run: `npm.cmd test -- --run src/offline/OfflineSyncProvider.test.jsx src/App.test.jsx src/auth/authModel.test.js`

Expected: FAIL because provider/offline auth behavior is absent.

- [ ] **Step 5: Enable persistent Firestore cache safely**

Use Firebase 12 `initializeFirestore` with `persistentLocalCache`/multi-tab manager when supported; fall back to memory cache on known persistence-init failures. Auth profile loading tries normal online read first and the persistent cache only when offline/unavailable; it never converts missing/expired identity into approved access.

- [ ] **Step 6: Implement provider and logout boundary**

Mount inside `AuthProvider` and outside protected routes so it sees identity changes but only exposes current-UID records. Use an accessible confirmation dialog following existing modal/button patterns.

- [ ] **Step 7: Run focused tests and verify GREEN**

Run: `npm.cmd test -- --run src/offline/OfflineSyncProvider.test.jsx src/App.test.jsx src/auth/authModel.test.js`

Expected: all focused tests PASS.

- [ ] **Step 8: Commit**

```powershell
git add src/offline/OfflineSyncContext.js src/offline/OfflineSyncProvider.jsx src/offline/OfflineSyncProvider.test.jsx src/offline/useOfflineSync.js src/firebase/config.js src/context/AuthContext.jsx src/context/AuthContextObject.js src/App.jsx src/App.test.jsx
git commit -m "feat: coordinate offline customer sync"
```

### Task 10: Local-first customer create and pending edit

**Files:**
- Modify: `src/customers/CustomerFormPage.jsx`
- Modify: `src/customers/CustomerFormPage.test.jsx`
- Modify: `src/customers/CustomerForm.jsx`
- Modify: `src/customers/CustomerForm.test.jsx`
- Modify: `src/services/customersService.js`
- Modify: `src/services/customersService.test.js`

**Interfaces:**
- Consumes: `saveLocalCustomer`, `editLocalCustomer`, `getLocalCustomer`, `syncNow` from Task 9; `prepareImage` and Task 2 digest helpers.
- Produces: create route always persists a prepared local record before attempting sync; edit route selects local pending record when present and otherwise retains the existing online Firestore edit flow.

- [ ] **Step 1: Write failing local-first create tests**

Cover no image/one image/two images, stable customer ID, sequential image preparation, local save before sync, offline success navigation, immediate online sync attempt, local storage/quota failure retaining the form, and synchronous double-submit guard.

- [ ] **Step 2: Write failing pending-edit tests**

Assert local values/images populate the form, edit preserves IDs/owner/created time, changed image is re-prepared/re-checksummed, and edit is blocked after the server-prepared checkpoint. Existing synced edit remains online and does not enter the outbox.

- [ ] **Step 3: Run focused tests and verify RED**

Run: `npm.cmd test -- --run src/customers/CustomerFormPage.test.jsx src/customers/CustomerForm.test.jsx src/services/customersService.test.js`

Expected: FAIL because form page still writes Firestore before local persistence.

- [ ] **Step 4: Replace only new-customer creation with the local-first pipeline**

Keep current field validation, HEIC handling, compression limits, admin target branch selection and diagnostic redaction. After local commit, navigate to the stable customer detail or list and let provider sync; do not call rollbackCustomerCreate for outbox-managed creation.

- [ ] **Step 5: Implement pending edit selection**

Use route ID to check current-UID outbox first, then Firestore. Pending customer status changes edit local values only; synced customer lifecycle continues through the trusted existing callable.

- [ ] **Step 6: Run focused tests and verify GREEN**

Run: `npm.cmd test -- --run src/customers/CustomerFormPage.test.jsx src/customers/CustomerForm.test.jsx src/services/customersService.test.js src/services/imageService.test.js`

Expected: all focused tests PASS.

- [ ] **Step 7: Commit**

```powershell
git add src/customers/CustomerFormPage.jsx src/customers/CustomerFormPage.test.jsx src/customers/CustomerForm.jsx src/customers/CustomerForm.test.jsx src/services/customersService.js src/services/customersService.test.js
git commit -m "feat: save new customers offline"
```

### Task 11: Customer list/detail and sync status UI

**Files:**
- Create: `src/offline/OfflineSyncPage.jsx`
- Create: `src/offline/OfflineSyncPage.test.jsx`
- Create: `src/offline/ConnectivityBanner.jsx`
- Create: `src/offline/ConnectivityBanner.test.jsx`
- Modify: `src/App.jsx`
- Modify: `src/components/AppShell.jsx`
- Modify: `src/components/AppShell.test.jsx`
- Modify: `src/components/Navbar.jsx`
- Modify: `src/components/Navbar.test.jsx`
- Modify: `src/components/CustomerCard.jsx`
- Modify: `src/components/CustomerCard.test.jsx`
- Modify: `src/customers/CustomersPage.jsx`
- Modify: `src/customers/CustomersPage.test.jsx`
- Modify: `src/customers/CustomerDetailPage.jsx`
- Modify: `src/customers/CustomerDetailPage.test.jsx`
- Modify: `src/styles/components.css`
- Modify: `src/styles/screens.css`
- Modify: `src/styles/screens.test.js`

**Interfaces:**
- Consumes: Task 9 provider values and Task 10 pending records.
- Produces: `/offline-sync`, accessible connectivity/status UI, remote/local de-duplicated cards and local pending detail views.

- [ ] **Step 1: Write failing customer composition tests**

Assert pending records appear immediately, filter/search works, local+remote same ID renders once, local status overrides only presentation, local Blob preview is revoked, and pending cards do not expose remote-only lifecycle actions.

- [ ] **Step 2: Write failing sync page/header/banner tests**

Assert Lao labels for `ລໍຖ້າ Sync`, `ກຳລັງ Sync`, `Sync ບໍ່ຄົບ`, `ຕ້ອງກວດສອບ`, count/link, offline banner, last success, manual retry, pending edit, safe discard confirmation and storage/uninstall warning.

- [ ] **Step 3: Write failing conflict UI tests**

Same-branch conflict can open allowed existing ID, discard or explicitly override. Cross-branch Staff/Manager screen contains no target customer/branch/PII and only shows Admin-review state. Admin actions require a reason.

- [ ] **Step 4: Run focused UI tests and verify RED**

Run: `npm.cmd test -- --run src/offline/OfflineSyncPage.test.jsx src/offline/ConnectivityBanner.test.jsx src/components/Navbar.test.jsx src/components/CustomerCard.test.jsx src/customers/CustomersPage.test.jsx src/customers/CustomerDetailPage.test.jsx src/components/AppShell.test.jsx`

Expected: FAIL because routes/status UI/composition are absent.

- [ ] **Step 5: Implement route, composition and local image presentation**

Merge by `customerId`; keep remote document as authoritative business data after complete sync and local record as authoritative sync status until cleanup. Use temporary object URLs only in presentation components and revoke them deterministically.

- [ ] **Step 6: Implement status, conflict and responsive UI**

Reuse CRM teal tokens, existing cards/buttons/modal patterns and 360px layout. Do not use native blue controls. Ensure banner/status are announced without trapping focus.

- [ ] **Step 7: Run focused UI/style tests and verify GREEN**

Run: `npm.cmd test -- --run src/offline/OfflineSyncPage.test.jsx src/offline/ConnectivityBanner.test.jsx src/components/Navbar.test.jsx src/components/CustomerCard.test.jsx src/customers/CustomersPage.test.jsx src/customers/CustomerDetailPage.test.jsx src/components/AppShell.test.jsx src/styles/screens.test.js`

Expected: all focused tests PASS.

- [ ] **Step 8: Commit**

```powershell
git add src/offline/OfflineSyncPage.jsx src/offline/OfflineSyncPage.test.jsx src/offline/ConnectivityBanner.jsx src/offline/ConnectivityBanner.test.jsx src/App.jsx src/components/AppShell.jsx src/components/AppShell.test.jsx src/components/Navbar.jsx src/components/Navbar.test.jsx src/components/CustomerCard.jsx src/components/CustomerCard.test.jsx src/customers/CustomersPage.jsx src/customers/CustomersPage.test.jsx src/customers/CustomerDetailPage.jsx src/customers/CustomerDetailPage.test.jsx src/styles/components.css src/styles/screens.css src/styles/screens.test.js
git commit -m "feat: show offline customer sync status"
```

### Task 12: Security rules and end-to-end regression matrix

**Files:**
- Modify: `firestore.rules`
- Modify: `tests/rules/firestore.rules.test.js`
- Modify: `tests/rules/storage.rules.test.js`
- Create: `src/offline/offlineCustomerFlow.integration.test.jsx`

**Interfaces:**
- Consumes: complete client/backend interfaces from Tasks 1–11.
- Produces: emulator evidence that direct server-only collection access and cross-branch image/customer access remain denied.

- [ ] **Step 1: Add failing Firestore rules assertions**

Test Anonymous/Pending/Disabled/Staff A/Staff B/Manager A/Manager B/Admin direct reads/writes against `customerPhoneKeys` and `customerSyncOperations`; all direct access remains denied and the callable supplies the review list. Change Customer `allow create` to `false` and prove approved Staff/Manager/Admin can no longer bypass the callable with a direct document create while existing allowed Customer updates/lifecycle behavior remains unchanged.

- [ ] **Step 2: Add Storage resume assertions**

Reconfirm same-branch deterministic slot create/update, cross-branch denial, anonymous/pending/disabled denial, invalid slot, non-image and >5,000,000-byte denial. Confirm there is no provisional or public offline-upload path.

- [ ] **Step 3: Add the integrated client flow test**

Simulate offline save with two images, reload/repository rehydrate, pending edit, reconnect, first-image failure, retry/finalize, one remote card and local cleanup. Add an alternate duplicate-other-branch path proving no PII rendered.

- [ ] **Step 4: Run tests and verify RED where coverage is missing**

Run: `npm.cmd test -- --run src/offline/offlineCustomerFlow.integration.test.jsx`

Then with Java available: `npm.cmd run test:rules`

Expected before implementation completion: new assertions identify any missing explicit denial/integration behavior.

- [ ] **Step 5: Make only minimum rules/integration fixes**

Do not grant client writes to server-only collections and do not relax Customer/Storage branch rules. Deny legacy direct Customer create after the callable flow exists; preserve reviewed update permissions and use callable review access so raw server-only documents stay denied.

- [ ] **Step 6: Run integrated and rules suites**

Run: `npm.cmd test -- --run src/offline/offlineCustomerFlow.integration.test.jsx`

Then run: `npm.cmd run test:rules`

Expected: integrated flow PASS; all Firestore/Storage emulator tests PASS.

- [ ] **Step 7: Commit**

```powershell
git add firestore.rules tests/rules/firestore.rules.test.js tests/rules/storage.rules.test.js src/offline/offlineCustomerFlow.integration.test.jsx
git commit -m "test: secure offline customer synchronization"
```

### Task 13: Rollout runbook and complete verification

**Files:**
- Create: `docs/deployment/offline-customer-sync-rollout.md`
- Modify: `docs/deployment/production-runbook.md`

**Interfaces:**
- Consumes: reviewed implementation, migration CLI and existing production backup procedures.
- Produces: exact human-operated dry-run/deploy/acceptance/rollback sequence; no production mutation occurs as part of this task unless separately authorized.

- [ ] **Step 1: Write the rollout runbook**

Include baseline counts, Firestore/Auth/Storage backups, Functions inventory, phone-index dry-run command/artifact/digest, blocked-phone handling, guarded apply command, Functions-first deployment, index readiness, a short Customer-create freeze, frontend deployment, paired Firestore Rules hardening, online tests, iPhone offline matrix, cross-branch privacy, rollback sources and stop conditions. Rollback of the frontend and the direct-create rule must be treated as a pair.

- [ ] **Step 2: Run every focused new suite**

Run:

```powershell
npm.cmd test -- --run src/offline src/customers/CustomerFormPage.test.jsx src/customers/CustomersPage.test.jsx src/customers/CustomerDetailPage.test.jsx src/components/Navbar.test.jsx src/components/CustomerCard.test.jsx src/services/imageService.test.js scripts/customer-phone-index scripts/backfill-customer-phone-index.test.js
npm.cmd run test:functions
```

Expected: all new client/script/Functions tests PASS.

- [ ] **Step 3: Run full fresh verification**

Run:

```powershell
npm.cmd run lint
npm.cmd test
npm.cmd run test:functions
npm.cmd --prefix functions run lint
$env:PATH='C:\Program Files\Android\Android Studio\jbr\bin;' + $env:PATH
npm.cmd run test:rules
npm.cmd run build
git diff --check
```

Expected: every command exits 0; record exact file/test totals and only nonblocking build warnings.

- [ ] **Step 4: Inspect generated production artifacts**

Verify `dist/sw.js`, Workbox assets, manifest, hashed application assets and absence of secrets/source maps not intended for deployment. Confirm build output does not hard-code a Firebase credential beyond the normal public web config and contains no customer PII.

- [ ] **Step 5: Review the full diff**

Inspect for direct client writes that bypass callables, PII logs, token storage, cross-UID reads, destructive rollback, weakened rules, uncapped images, non-idempotent retries, unhandled Service Worker updates, English user-visible leakage and unrelated changes.

- [ ] **Step 6: Commit documentation/final corrections**

```powershell
git add docs/deployment/offline-customer-sync-rollout.md docs/deployment/production-runbook.md
git commit -m "docs: add offline customer sync rollout"
```

- [ ] **Step 7: Stop before production deployment**

Report final branch/HEAD, clean status, verification totals, migration dry-run command, required production approvals and exact deployment order. Do not deploy Functions, apply phone-index migration or push frontend without explicit production authorization for that completed implementation.
