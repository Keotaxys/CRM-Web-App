# Offline Customer Sync production rollout

This runbook deploys the offline Customer outbox, four trusted Customer-sync
callables, the guarded phone index, and the paired Firestore Rules hardening to
Firebase project `crm-web-app-97b91` and the Vercel production site
`https://crm.keotasystem.com`. It is an operator checklist, not authorization.

Every production mutation below requires a named human approval and a recorded
release ticket. Keep all generated evidence under `artifacts/private/`; never
commit those artifacts. Do not print Customer names, phones, addresses, image
URLs, tokens, or credentials into a shared release log.

## 1. Release identity and stop conditions

Record the reviewed branch, exact commit, named operator, reviewer, UTC start,
Firebase project, Vercel project, and test accounts. The branch must be clean
and the reviewed commit must be an ancestor of the commit being released.

```powershell
$Project='crm-web-app-97b91'
$Domain='https://crm.keotasystem.com'
$ReviewedCommit='<APPROVED_OFFLINE_CUSTOMER_SYNC_COMMIT>'
git status --short
git branch --show-current
$ReleaseCommit=git rev-parse HEAD
git merge-base --is-ancestor $ReviewedCommit $ReleaseCommit
if ($LASTEXITCODE -ne 0) { throw 'Reviewed commit is not an ancestor of release HEAD.' }
firebase.cmd login:list
firebase.cmd use
npx.cmd vercel inspect $Domain
```

Stop on a dirty tree, wrong project/account, unreviewed commit, failed local
verification, unavailable rollback source, any phone ambiguity, or any
authorization/privacy failure. Never weaken Rules or discard a local outbox to
continue a rollout.

## 2. Fresh verification

```powershell
npm.cmd ci
npm.cmd run lint
npm.cmd test
npm.cmd run test:functions
npm.cmd --prefix functions run lint
$env:PATH='C:\Program Files\Android\Android Studio\jbr\bin;' + $env:PATH
npm.cmd run test:rules
npm.cmd run build
git diff --check
```

Expected: every command exits 0. Record exact test totals and build warnings.
Confirm that `dist/sw.js`, the Workbox asset, the web manifest, and hashed app
assets exist, and that the build contains neither source maps intended to stay
private nor Customer PII.

## 3. Capture baseline and all rollback sources

The last historical baseline was Customers 34, Firestore user documents 12,
Auth users 15, Auth-only users 3, Storage objects 73, potential orphans 15,
migration conflicts 0, and branch codes `020,050,060,110,130,140`. These are
reference values only. Capture a fresh baseline and explain every delta before
continuing.

```powershell
node scripts/capture-production-baseline.mjs $Project
node scripts/migrate.mjs --project $Project
firebase.cmd functions:list --project $Project --json
npx.cmd vercel inspect $Domain
```

Record the new baseline directory as `BASELINE_DIR`. It must contain the prior
Firestore Rules source/ruleset evidence and a release-specific rollback config.
Also capture:

- completed Firestore export URI and operation result;
- Auth Custom Claims snapshot plus verified SHA-256 sidecar;
- independent Storage copy plus source/destination inventory and checksums;
- current Functions names, region, runtime, revision, service account, and
  secret bindings (never secret values);
- current Firestore composite-index inventory and state;
- current Storage Rules and CORS;
- current Vercel production deployment URL/ID and Git `main` commit.

Use the approved backup procedures in `production-runbook.md` sections 3–9.
The Firestore export, claims snapshot, and Storage copy must all be complete and
restorable before any deployment. Firestore import does not remove extra
post-export documents, and Auth Claims must be restored separately.

## 4. Phone-index dry-run before the freeze

Run with ADC for the approved production operator. Firebase CLI login alone is
not ADC.

```powershell
$Stamp=(Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss')
$PhonePlan="artifacts/private/customer-phone-index/predeploy-$Stamp.json"
npm.cmd run phone-index:dry-run -- --project $Project --out $PhonePlan
Get-Content "$PhonePlan.sha256"
```

Expected: `mode=DRY_RUN`, the source project matches, `blocking=0`, and the
sidecar plan digest matches `digest.value` in the reviewed artifact. A duplicate phone group,
ambiguous Laos phone, malformed phone, or index/customer mismatch blocks the
release. Review and correct the source Customer data through a separate,
approved business process; do not merge, rewrite, or delete Customers in this
rollout.

## 5. Start the short Customer-create freeze

Record the UTC freeze start and receive acknowledgement from all CRM/Firebase
operators. During this short freeze:

- no Customer create, edit, status, archive, trash, transfer, or image change;
- no phone correction or direct Console write;
- no role, branch, account-status, or Custom Claims change;
- no Functions, Rules, index, CORS, Storage, Vercel, or `main` change except the
  steps in this runbook.

Re-run the production baseline and phone-index dry-run after the freeze starts,
and make this frozen plan the artifact used by the apply guard:

```powershell
$FrozenStamp=(Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss')
$PhonePlan="artifacts/private/customer-phone-index/frozen-$FrozenStamp.json"
node scripts/capture-production-baseline.mjs $Project
npm.cmd run phone-index:dry-run -- --project $Project --out $PhonePlan
Get-Content "$PhonePlan.sha256"
```

Its Customer count, Customer ID digest, phone-plan digest, Auth UID digest,
branch codes, and zero-blocker result must match the reviewed pre-freeze plan.

## 6. Deploy Functions first

Deploy only the four new callables. Existing Functions are out of scope.

```powershell
firebase.cmd deploy --only functions:prepareCustomerSync,functions:finalizeCustomerSync,functions:getCustomerSyncReviewQueue,functions:resolveCustomerSyncConflict --project $Project
firebase.cmd functions:list --project $Project
```

Expected: all four run on Node.js 22 in `asia-southeast1`. Unauthenticated calls
are denied; approved profile/claim mismatch is denied; Staff cannot read the
Admin review queue; Admin can read only the callable-projected review payload.
Do not exercise a real Customer create until the phone index is applied.

Rollback point: use the captured Functions inventory and retained prior source.
Delete a callable only when the inventory proves it was introduced by this
release and a named human explicitly approves the deletion.

## 7. Apply the reviewed phone-index plan

Recompute and apply under the freeze. The apply command fails unless the live
plan still has zero blockers and exactly matches the reviewed digest.

```powershell
$PhoneDigest=(Get-Content $PhonePlan -Raw | ConvertFrom-Json).digest.value
$env:ALLOW_CUSTOMER_PHONE_INDEX=$Project
node scripts/backfill-customer-phone-index.mjs --apply --project $Project --confirm-project $Project --confirm-plan-digest $PhoneDigest
Remove-Item Env:ALLOW_CUSTOMER_PHONE_INDEX
npm.cmd run phone-index:dry-run -- --project $Project --out "artifacts/private/customer-phone-index/postapply-$Stamp.json"
```

Expected: only `customerPhoneKeys` are created/updated, Customer documents
mutated = 0, no Customer ID changes, and the post-apply dry-run has zero
blockers and zero missing writes. Preserve the pre/post artifacts and digests.
Do not delete phone-index documents as reflexive rollback; the index is additive
and old frontend code ignores it.

## 8. Index and Storage prerequisites

The offline Customer sync adds no new composite Firestore index. Confirm every
preexisting required index remains `READY`; do not delete unreviewed indexes.
The Admin review queue uses the automatic single-field `status` index.

```powershell
gcloud firestore indexes composite list --project=$Project --database='(default)' --format='table(name.basename(),collectionGroup,state)'
```

Confirm live CORS includes exactly the approved production domain, the two
Firebase origins, and intentional localhost origins from `storage.cors.json`.
No new/provisional Storage path is introduced. Managed uploads remain only:

- `customers/{customerId}/customer-photo`
- `customers/{customerId}/place-photo`

The current Storage Rules permit image JPEG/PNG/WebP up to 5,000,000 bytes,
require current profile/claim agreement and Customer branch access, and deny
client delete. Do not deploy Storage Rules when their reviewed source is
unchanged; record the source/live comparison as evidence.

## 9. Pair Firestore Rules hardening with frontend rollout

The new frontend does not directly create Customer documents. Deploy the
reviewed Firestore Rules during the freeze immediately before the frontend.
This changes `/customers/{id}` direct create to `false` and explicitly denies
all client access to `customerPhoneKeys` and `customerSyncOperations`. Existing
allowed Customer updates remain unchanged.

```powershell
firebase.cmd deploy --only firestore:rules --project $Project
```

Immediately verify the production actor matrix: anonymous, Pending, Disabled,
Staff, Manager, and Admin direct Customer creates all fail; an approved
same-branch edit to an existing test Customer still succeeds through the
reviewed UI; server callables can still prepare/finalize.

Then integrate the reviewed branch into `main` through the approved Git path
and push the exact reviewed release. Vercel auto-deploys `main`.

```powershell
git push origin main
npx.cmd vercel inspect $Domain
```

Expected: Vercel reports `READY`, the production deployment resolves to the
approved Git commit, `https://crm.keotasystem.com` returns HTTP 200, and the
browser loads the new hashed assets and Service Worker.

**Paired rollback:** if either the frontend or direct-create Rules gate fails,
keep the freeze active, roll Vercel back to the captured deployment, and deploy
the captured prior Firestore Rules source using `BASELINE_DIR`. Never restore
only the old frontend while leaving direct create denied, because old create
flow would be broken. Never restore only permissive create Rules while keeping
the rollout unresolved, because that reopens the bypass window.

```powershell
npx.cmd vercel rollback <CAPTURED_PRIOR_PRODUCTION_DEPLOYMENT_URL>
npx.cmd vercel rollback status crm-web-app
firebase.cmd deploy --config "$BASELINE_DIR/firebase.rollback.json" --only firestore:rules --project $Project
```

## 10. Online acceptance

Use recoverable designated records and record actor, branch, browser, commit,
result, and evidence.

| Scenario | Required result |
|---|---|
| Anonymous/Pending/Disabled | CRM data, Customer create, managed images, and sync callables denied. |
| Staff/Manager Branch A | Existing own-branch list/detail/edit works; new Customer syncs once; Branch B direct URL/query/image denied. |
| Staff/Manager Branch B | Same result with branches reversed. |
| Admin | All-branch read works; review queue is callable-only; reason required for cross-branch conflict decision. |
| 0/1/2 images | One Customer ID, deterministic managed paths, correct images, no duplicate object/document. |
| Retry | Interrupt first image/finalize response, retry, and confirm one Customer and no repeated verified upload. |
| Duplicate same branch | Existing allowed Customer may be opened; explicit override reuses the reviewed ID. |
| Duplicate other branch | Staff/Manager sees only Admin-review state and no target ID, branch, name, phone, or other PII. |

## 11. iPhone/PWA offline acceptance

Test Safari and the installed Home Screen app at 360 px where applicable:

1. Sign in online as an approved test Staff account and load the Customer list,
   create form, and sync-status page once.
2. Enable Airplane Mode, reload/open the app shell, and create Customers with
   no image, one camera image, and both Customer/place images.
3. Confirm each Customer appears immediately with `ລໍຖ້າ Sync`, is searchable,
   opens locally, and can be edited only before server preparation.
4. Force-close and reopen the app; confirm records and both prepared images
   rehydrate from IndexedDB.
5. Confirm a quota/Blob save failure leaves the form visible and never shows a
   false local success.
6. Confirm logout warns about queued records; another UID cannot see/edit/sync
   them; the original UID sees them again.
7. Restore connectivity and foreground the app. Confirm automatic/manual sync,
   one remote card per stable Customer ID, managed image rendering, and local
   cleanup only after verified finalization.
8. Interrupt connectivity during the first upload and again before finalize;
   confirm the checkpoint is visible and retry resumes without duplicate data.
9. Confirm an offline identity older than seven days cannot enter protected CRM;
   the queue remains stored for later verified sign-in.
10. Confirm the Lao offline banner/status/action text, no raw internal enum,
    responsive navigation, and no horizontal overflow.

## 12. End freeze and retain evidence

Capture a post-deployment baseline, phone-index dry-run, Functions inventory,
Rules release, Vercel deployment, index state, Customer ID/Auth UID/branch
digests, and Storage object/reference counts. Monitor callable errors, Rules
denials, Storage failures, Service Worker update failures, and duplicate-review
volume.

End the freeze only after every critical online and iPhone row passes and the
named release owner records the UTC end. A failed critical row keeps the freeze
active and triggers the smallest documented rollback. Do not delete Customers,
phone indexes, outbox records, or Storage objects as improvised rollback.
