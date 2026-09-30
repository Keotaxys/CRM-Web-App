# ແບບອອກແບບລະບົບສ້າງລູກຄ້າແບບ Offline ແລະ Sync

ວັນທີ: 2026-09-30

ສະຖານະ: ຜ່ານການຢືນຢັນດ້ານແນວຄິດ ແລະລໍຖ້າການກວດສະບັບຂຽນ

ລະບົບ: CRM Web App (`crm-web-app-97b91`)

## 1. ເປົ້າໝາຍ

ເຮັດໃຫ້ພະນັກງານສາມາດສ້າງລູກຄ້າໃໝ່ຢູ່ພື້ນທີ່ທີ່ບໍ່ມີສັນຍານອິນເຕີເນັດ ໂດຍບັນທຶກທັງຂໍ້ມູນ, ຮູບລູກຄ້າ ແລະຮູບຮ້ານໄວ້ໃນອຸປະກອນ. ລູກຄ້າຕ້ອງປາກົດໃນລາຍການທັນທີ, ແກ້ໄຂໄດ້ກ່ອນ Sync ແລະຖືກສົ່ງເຂົ້າ Firebase ອັດຕະໂນມັດເມື່ອອິນເຕີເນັດກັບຄືນມາ.

ລະບົບຕ້ອງບໍ່ສ້າງ Customer ID ຊ້ຳ, ບໍ່ upload ຮູບຊ້ຳ, ບໍ່ເຮັດໃຫ້ draft ສູນຫາຍເມື່ອ Sync ບໍ່ຄົບ ແລະຕ້ອງກວດສິດປັດຈຸບັນກັບ backend ກ່ອນຂຽນ production data.

## 2. ຂໍ້ຕົກລົງທີ່ຢືນຢັນ

- ຮອງຮັບທັງຂໍ້ມູນ, ຮູບລູກຄ້າ ແລະຮູບຮ້ານຕອນ offline.
- Offline Customer ປາກົດໃນໜ້າລາຍການທັນທີ ແລະແກ້ໄຂໄດ້ກ່ອນ Sync.
- Sync ອັດຕະໂນມັດເມື່ອ app ເປີດຢູ່ແລະ network ກັບຄືນ, ເມື່ອເປີດ/ກັບເຂົ້າ app ແລະມີປຸ່ມ `Sync ດຽວນີ້`.
- Retry ບໍ່ສ້າງ Customer document ຫຼື Storage object ຊ້ຳ.
- ເບີໂທຊ້ຳຖືກກວດທົ່ວ CRM ທຸກສາຂາ.
- ຖ້າຊ້ຳໃນສາຂາດຽວກັນ ຜູ້ໃຊ້ທີ່ມີສິດເຫັນສາມາດເປີດ Customer ເກົ່າ, ຍົກເລີກ draft ຫຼືຢືນຢັນສ້າງໃໝ່.
- ຖ້າຊ້ຳຕ່າງສາຂາ Staff/Manager ເຫັນພຽງວ່າພົບຂໍ້ມູນຊ້ຳ; ບໍ່ເຫັນຊື່, branch ຫຼືຂໍ້ມູນລູກຄ້າສາຂາອື່ນ. Admin ເປັນຜູ້ຕັດສິນໃຈ.
- Local queue ຜູກກັບ Firebase UID. ບັນຊີອື່ນເຫັນ ຫຼື Sync ແທນບໍ່ໄດ້.
- Logout ຕອນມີລາຍການຄ້າງຕ້ອງມີຄຳເຕືອນ. ຖ້າຢືນຢັນ Logout, queue ຍັງຢູ່ແລະຈະກັບມາສະເພາະເມື່ອ UID ເດີມ Login.
- Offline authorization ໃຊ້ໄດ້ສູງສຸດ 7 ມື້ຈາກການຢືນຢັນອອນລາຍຄັ້ງຫຼ້າສຸດ.
- ຫຼັງ 7 ມື້ queue ເກົ່າຍັງບໍ່ຖືກລຶບ, ແຕ່ຕ້ອງຕໍ່ເນັດແລະຢືນຢັນ identity ກ່ອນສ້າງລາຍການໃໝ່.
- ລຸ້ນທຳອິດໃຫ້ແກ້ໄຂ offline ສະເພາະ Customer ທີ່ຍັງບໍ່ Sync.

## 3. ຂອບເຂດທີ່ບໍ່ລວມ

- ບໍ່ແກ້ໄຂ Customer ທີ່ Sync ແລ້ວຕອນ offline.
- ບໍ່ Sync Activity, Daily Sales, Gift Inventory, Birthday acknowledgement ຫຼື Admin operations ຕອນ offline.
- ບໍ່ merge ຫຼືຂຽນທັບ Customer ເກົ່າອັດຕະໂນມັດ.
- ບໍ່ລຶບ production Customer ຫຼື Storage object ເພື່ອ rollback partial sync.
- ບໍ່ປ່ຽນ role/branch model ແລະບໍ່ຜ່ອນ Firestore/Storage authorization.
- ບໍ່ຮັບປະກັນ background sync ເມື່ອ iOS ປິດ app; queue ຈະສືບຕໍ່ເມື່ອ app ກັບມາ active.

## 4. ຫຼັກການສຳຄັນ

### 4.1 Local-first create flow

ການສ້າງ Customer ໃໝ່ທັງ online ແລະ offline ໃຊ້ pipeline ດຽວກັນ: validate form, prepare images, ສ້າງ stable customer/operation ID, ບັນທຶກ local outbox ແລ້ວຈຶ່ງ Sync. ຕອນ online, Sync ເລີ່ມທັນທີ; ຕອນ offline, queue ຢູ່ສະຖານະ pending.

ການໃຊ້ pipeline ດຽວຫຼຸດຄວາມສ່ຽງທີ່ online ແລະ offline create ມີ validation, duplicate policy ຫຼື recovery ຕ່າງກັນ.

### 4.2 Idempotency and resumability

- `customerId` ແລະ `operationId` ສ້າງຄັ້ງດຽວແລະບໍ່ປ່ຽນຕອນ retry.
- Server ເກັບ payload digest ສຳລັບ operation. ID ເກົ່າກັບ payload ທີ່ກົງກັນຄືນຜົນເດີມ; ID ເກົ່າກັບ payload ຕ່າງກັນ fail closed.
- Storage paths ຄົງທີ່: `customers/{customerId}/customer-photo` ແລະ `customers/{customerId}/place-photo`.
- ແຕ່ລະຂັ້ນມີ checkpoint ເພື່ອ resume ໂດຍບໍ່ເຮັດຂັ້ນທີ່ຢືນຢັນສຳເລັດແລ້ວຊ້ຳ.

### 4.3 Server-controlled identity and duplicate decisions

Client ບໍ່ໄດ້ເປັນຜູ້ຢືນຢັນ actor, role, branch, timestamps ຫຼື duplicate override. Callable Functions ກວດ Auth Custom Claims ກັບ canonical Firestore profile ແລະບັນທຶກ server timestamps. Admin override ຕ້ອງບັນທຶກ Admin UID, ເວລາ ແລະ decision reason.

### 4.4 No destructive automatic rollback

ຖ້າ Customer document ຖືກສ້າງແລ້ວແຕ່ຮູບຍັງບໍ່ຄົບ, ລະບົບຈະ retry/finalize ຕໍ່. ບໍ່ລຶບ Customer ຫຼືຮູບທີ່ສົ່ງສຳເລັດແລ້ວອັດຕະໂນມັດ.

## 5. Client architecture

### 5.1 App shell and Service Worker

- ສ້າງ production Service Worker ຈາກ build manifest ເພື່ອ precache HTML, JavaScript, CSS, fonts ແລະ static icons ທີ່ຈຳເປັນ.
- Navigation requests ທີ່ຢູ່ພາຍໃຕ້ app scope ສາມາດ fallback ໄປ cached app shell.
- Firebase API, callable, Firestore ແລະ Storage responses ບໍ່ຖືກ cache ດ້ວຍ generic Service Worker strategy.
- Service Worker update ບໍ່ຂັດຂວາງ queue schema migration. App ຈະ activate version ໃໝ່ຫຼັງ storage schema ພ້ອມ.

### 5.2 Offline identity cache

ເມື່ອ online identity ຜ່ານການກວດສອບ, client ເກັບສະເພາະ:

```js
{
  uid,
  role,
  branchId,
  accountStatus,
  verifiedAt,
  expiresAt
}
```

- ບໍ່ເກັບ ID token, refresh token ຫຼື credential ລົງ offline queue.
- Offline create ຕ້ອງມີ Firebase cached user UID ກົງກັບ identity cache, `accountStatus == approved` ແລະ `expiresAt` ຍັງບໍ່ຜ່ານ.
- Backend ບໍ່ເຊື່ອ cached role/branch; ມັນໃຊ້ສະເພາະເພື່ອຈຳກັດ local UI ແລະຜູກ queue ກັບ actor ເດີມ.

### 5.3 IndexedDB outbox

ຂໍ້ມູນ local ແຍກເປັນ metadata ແລະ image blobs ເພື່ອ update form fields ໂດຍບໍ່ຂຽນ blob ຊ້ຳເມື່ອບໍ່ຈຳເປັນ.

`pendingCustomers` record:

```js
{
  schemaVersion: 1,
  operationId,
  customerId,
  ownerUid,
  ownerRoleAtCreate,
  ownerBranchIdAtCreate,
  values,
  imageRefs: {
    customerPhoto: { blobId, type, size, checksum } | null,
    placePhoto: { blobId, type, size, checksum } | null
  },
  payloadDigest,
  status,
  checkpoint,
  attemptCount,
  lastErrorCode,
  createdAtLocal,
  updatedAtLocal,
  lastAttemptAt
}
```

ສະຖານະຢ່າງນ້ອຍ:

- `pending`: ລໍຖ້າ network ຫຼື manual sync.
- `syncing`: ຖືກ lock ໂດຍ sync coordinator.
- `partial`: ບາງ checkpoint ສຳເລັດ ແລະສາມາດ resume.
- `needs_review`: duplicate, changed identity/branch ຫຼື server precondition ທີ່ຕ້ອງໃຫ້ຄົນຕັດສິນ.
- `failed`: retryable failure ທີ່ມີຂໍ້ຄວາມໃຫ້ລອງໃໝ່.
- `synced`: terminal local state ກ່ອນ cleanup.

Image blobs ຖືກບີບອັດຜ່ານ image pipeline ເດີມກ່ອນຂຽນ. IndexedDB transaction ຕ້ອງຂຽນ record ແລະທຸກ blobs ຄົບຈຶ່ງລາຍງານວ່າບັນທຶກສຳເລັດ.

### 5.4 Storage capacity and retention

- ໃຊ້ `navigator.storage.estimate()` ເພື່ອກວດ quota ແລະ usage ກ່ອນຂຽນ images ເມື່ອ browser ຮອງຮັບ.
- ຂໍ persistent storage ຜ່ານ `navigator.storage.persist()` ເມື່ອຮອງຮັບ; failure ບໍ່ຖືກລາຍງານວ່າ persistent.
- ຖ້າ quota ບໍ່ພໍ ຫຼື transaction fail, form ຍັງຢູ່ແລະ UI ແຈ້ງວ່າອຸປະກອນບໍ່ມີພື້ນທີ່ພໍ.
- ຫຼັງ server verification ສຳເລັດ, image blobs ແລະ PII draft ຖືກລຶບ. ເກັບໄດ້ສະເພາະ receipt ທີ່ບໍ່ມີ PII ເຊັ່ນ customer ID, completion time ແລະ result code.
- UI ເຕືອນວ່າການ uninstall PWA ຫຼື clear Website Data ກ່ອນ Sync ອາດເຮັດໃຫ້ local drafts ສູນຫາຍ.

### 5.5 Sync coordinator

Sync ເລີ່ມຈາກ:

- browser `online` event;
- app startup ຫຼັງ identity ພ້ອມ;
- `visibilitychange` ເມື່ອ app ກັບມາ active;
- manual `Sync ດຽວນີ້`.

Coordinator ມີ single-flight lock ຕໍ່ UID/operation ເພື່ອປ້ອງກັນ event ຫຼາຍອັນສັ່ງ Sync ຊ້ຳ. ມັນປະມວນຜົນຕາມ `createdAtLocal`, ແຕ່ failure ຂອງ record ໜຶ່ງບໍ່ປິດກັ້ນ record ອື່ນທີ່ບໍ່ຂຶ້ນກັນ.

Checkpoints:

1. local payload validated;
2. server identity/duplicate preflight completed;
3. customer document prepared/confirmed;
4. customer photo verified;
5. place photo verified;
6. Firestore image references finalized;
7. server read-back verified;
8. local cleanup completed.

### 5.6 Customer list composition

Customer list ນຳ remote customers ຈາກ Firestore ມາລວມກັບ local pending customers ຂອງ UID ປັດຈຸບັນ. `customerId` ເປັນ key ຄົງທີ່. ຖ້າ Firestore ເລີ່ມສົ່ງ customer ID ດຽວກັນລະຫວ່າງ partial sync, UI ຍັງສະແດງພຽງ card ດຽວແລະເພີ່ມ local sync status.

Pending detail/edit routes ອ່ານຈາກ outbox. Existing synced Customer edit route ຍັງໃຊ້ Firestore ແລະຕ້ອງ online ໃນລຸ້ນນີ້.

## 6. Trusted backend

### 6.1 Phone normalization

Phone normalization ເປັນ shared, versioned contract ທີ່ backend ເປັນ authority. ມັນລຶບ spacing/separators ທີ່ອະນຸຍາດ, ປັບ country/local prefix ຕາມກົດທີ່ທົດສອບແລ້ວ ແລະປະຕິເສດຄ່າທີ່ normalize ຢ່າງໝັ້ນໃຈບໍ່ໄດ້. Raw phone ຍັງເກັບເພື່ອສະແດງ; normalized value ໃຊ້ສຳລັບ duplicate matching.

### 6.2 Server-only phone index

`customerPhoneKeys/{phoneKey}` ເປັນ server-controlled document. `phoneKey` ເປັນ deterministic digest ຂອງ normalized phone ແລະບໍ່ໃຊ້ raw phone ເປັນ document ID.

```js
{
  schemaVersion: 1,
  normalizationVersion: 1,
  customerRefs: [
    { customerId, branchId, recordState }
  ],
  updatedAt: Timestamp
}
```

- Client direct read/write ຖືກປະຕິເສດ.
- Array ຮອງຮັບ explicit duplicate override; index ບໍ່ໄດ້ອ້າງວ່າ phone ເປັນ unique ຕະຫຼອດໄປ.
- Transaction ອ່ານ phone key ແລະ operation state ກ່ອນສ້າງ Customer.
- Cross-branch result ສຳລັບ Staff/Manager ບໍ່ຄືນ customer ID, branch ID, name ຫຼື PII.

### 6.3 Callable operations

ຊື່ສຸດທ້າຍອາດຖືກປັບໃນ implementation plan ແຕ່ contract ຕ້ອງຮັກສາ:

- `prepareCustomerSync`: validate canonical identity/profile, operation ID, customer ID, payload digest, branch and customer fields; check phone index; create/resume customer operation and Customer document transactionally.
- `finalizeCustomerSync`: validate the same owner/operation, verify expected managed Storage objects and metadata, update Customer image paths, mark operation complete and return read-back evidence.
- `resolveCustomerSyncConflict`: Admin-only for cross-branch conflict; records approve/reject decision and reason without exposing the conflicting Customer to unauthorized requester.
- `getCustomerSyncReviewQueue`: Admin-only minimal review list.

Online create ແລະ offline retry ໃຊ້ callable contracts ດຽວກັນ. Callable request ບໍ່ຮັບ actor UID, role, account status ຫຼື server timestamp ເປັນ authority ຈາກ client.

### 6.4 Operation state

`customerSyncOperations/{operationId}` ເປັນ server-controlled audit/idempotency record:

```js
{
  schemaVersion: 1,
  customerId,
  ownerUid,
  branchId,
  payloadDigest,
  status,
  duplicateDecision,
  expectedImageSlots,
  createdAt,
  updatedAt,
  completedAt,
  reviewedBy,
  reviewedAt,
  reviewReason
}
```

Client ບໍ່ຂຽນ record ນີ້ໂດຍກົງ. UI ໄດ້ຮັບສະເພາະ result/error contract ທີ່ຈຳເປັນ.

### 6.5 Result and error contract

Business outcomes ທີ່ບໍ່ແມ່ນ transport failure ຄືນຜ່ານ result `status` ແລະບໍ່ປອມເປັນ Firebase error code:

- `duplicate-same-branch`: duplicate ທີ່ requester ມີສິດເຫັນ; ຄືນ existing customer ID ໄດ້.
- `duplicate-other-branch`: duplicate ຕ່າງສາຂາ; ບໍ່ຄືນ PII ຫຼື target identifiers ໃຫ້ Staff/Manager.
- `review-pending` / `review-rejected`: Admin decision state.

Failures ໃຊ້ສະເພາະ Firebase Callable error codes ມາດຕະຖານ:

- `unauthenticated`: ບໍ່ມີ valid current Firebase session.
- `permission-denied`: account ບໍ່ approved, profile/claims ບໍ່ກົງ ຫຼື role/branch ປ່ຽນ.
- `invalid-argument`: malformed fields, image metadata, operation/customer ID ຫຼື phone.
- `already-exists`: operation ID ເກົ່າກັບ payload digest ຕ່າງກັນ.
- `failed-precondition`: image/checksum/state ບໍ່ກົງ ຫຼື operation ບໍ່ສາມາດ resume ອັດຕະໂນມັດ.
- `unavailable` / `internal`: retryable infrastructure failure; local outbox ຍັງຢູ່.

Logs ບໍ່ເກັບ raw phone, customer name/address/note, image, download URL, token ຫຼື credential. Log ອະນຸຍາດ operation ID, redacted customer ID fingerprint, stage, error code, sizes, MIME types ແລະ checksums ທີ່ບໍ່ແມ່ນ PII.

## 7. Sync sequence

1. ກວດ current UID ກົງກັບ `ownerUid`.
2. ກວດ network ແລະຮັບ fresh token/profile.
3. ເອີ້ນ `prepareCustomerSync` ດ້ວຍ operation/customer ID, payload ແລະ digest.
4. ຖ້າ duplicate ໃຫ້ຍ້າຍ local record ໄປ `needs_review`; ບໍ່ upload images.
5. ຖ້າ prepared/resumed, upload ແຕ່ລະ image ໄປ deterministic managed path ຕາມລຳດັບ.
6. ຫຼັງ upload ແຕ່ລະ slot ຢືນຢັນ path, MIME, size ແລະ checksum ທີ່ platform ຮອງຮັບ; ອັບເດດ local checkpoint.
7. ເອີ້ນ `finalizeCustomerSync`.
8. Backend ກວດ expected objects ແລະອັບເດດ managed image references.
9. Client ອ່ານ read-back result ແລະລໍຖ້າ remote Customer ປາກົດ.
10. ປ່ຽນ local record ເປັນ `synced`, ລຶບ PII/images ແລະຄົງໄວ້ພຽງ non-PII receipt ຖ້າຈຳເປັນ.
11. ເອີ້ນ legacy webhook sync ສະເພາະຫຼັງ customer finalization. Webhook failure ບໍ່ປ່ຽນ customer sync ເປັນ failure ແລະໃຊ້ trusted adapter ເດີມ.

## 8. User interface

### 8.1 Header and connectivity

- Header ມີ sync indicator ພ້ອມຈຳນວນ `pending + partial + failed + needs_review` ຂອງ UID ປັດຈຸບັນ.
- Offline banner ໃຊ້ຂໍ້ຄວາມ `ກຳລັງໃຊ້ງານ Offline` ແລະບໍ່ອາໄສສີຢ່າງດຽວ.
- Indicator ເຊື່ອມໄປໜ້າ `/offline-sync`.
- ໜ້າ Sync ສະແດງຈຳນວນ, ເວລາ Sync ສຳເລັດຄັ້ງຫຼ້າສຸດ, storage warning ແລະປຸ່ມ `Sync ດຽວນີ້`.

### 8.2 Customer cards

ປ້າຍສະຖານະ:

- `ລໍຖ້າ Sync`
- `ກຳລັງ Sync`
- `Sync ບໍ່ຄົບ`
- `ຕ້ອງກວດສອບ`

ຮູບ local ສະແດງດ້ວຍ temporary object URL ທີ່ revoke ເມື່ອ component unmount ຫຼື blob ປ່ຽນ. Remote ແລະ local record ທີ່ມີ customer ID ດຽວກັນສະແດງເປັນ card ດຽວ.

### 8.3 Pending customer actions

- ແກ້ໄຂ fields ແລະປ່ຽນ images.
- Retry Sync.
- ເປີດ duplicate Customer ໃນ same branch ເມື່ອມີສິດ.
- ຢືນຢັນສ້າງ duplicate ສຳລັບ same-branch conflict.
- ລໍຖ້າ Admin decision ສຳລັບ cross-branch conflict.
- ຍົກເລີກ local draft ດ້ວຍ confirmation. ການຍົກເລີກອະນຸຍາດສະເພາະກ່ອນ server operation ສຳເລັດ; partial server state ຕ້ອງເຂົ້າ recovery ບໍ່ແມ່ນ local delete.

### 8.4 Logout warning

ກ່ອນ `signOut`, UI query queue ຂອງ UID. ຖ້າມີ active records, dialog ສະແດງຈຳນວນແລະອະທິບາຍວ່າຕ້ອງ Login ດ້ວຍບັນຊີເດີມເພື່ອ Sync. ບໍ່ມີປຸ່ມລຶບ queue ຢູ່ໃນ Logout dialog.

### 8.5 Admin review

Admin notification/page ສະແດງ cross-branch duplicate review ໂດຍຈຳກັດ PII ເທົ່າທີ່ຈຳເປັນ. Admin ເລືອກ:

- ປະຕິເສດ Customer ໃໝ່ ແລະໃສ່ເຫດຜົນ; ຫຼື
- ອະນຸຍາດສ້າງ Customer ໃໝ່ດ້ວຍເບີຊ້ຳ ແລະໃສ່ເຫດຜົນ.

ການຕັດສິນໃຈເກັບ actor/time/reason ແລະບໍ່ແກ້ Customer ເກົ່າ.

## 9. Security boundaries

- IndexedDB ຖືກ scope ຕາມ origin ແລະ application code ກັ່ນຕອງຕາມ UID. ນີ້ບໍ່ປ້ອງກັນຜູ້ທີ່ຄວບຄຸມອຸປະກອນ/browser profile ຢ່າງເຕັມຮູບແບບ; ອຸປະກອນພາກສະໜາມຕ້ອງມີ passcode ແລະບໍ່ແບ່ງປັນ browser profile.
- Queue ບໍ່ເກັບ auth tokens ຫຼື secrets.
- Service Worker ບໍ່ cache authenticated API responses ຫຼື customer documents.
- Server-only phone/operation collections ປະຕິເສດ direct client read/write ຜ່ານ Firestore Rules.
- ຫຼັງ unified callable create flow ຖືກ deploy ແລະກວດສອບແລ້ວ, Firestore Rules ປະຕິເສດ direct client Customer create ເພື່ອບໍ່ໃຫ້ຂ້າມ phone index/idempotency. Existing Customer update/lifecycle permissions ຍັງໃຊ້ contract ເດີມ.
- Storage Rules contract ເດີມຍັງບັງຄັບ managed paths, approved identity, branch access, MIME ແລະ 5 MB limit. ບໍ່ເພີ່ມ provisional public upload path.
- Pending/Disabled/Anonymous ບໍ່ສາມາດ Sync. Cached approved identity ເປີດໄດ້ພຽງ local create UI ແລະບໍ່ສາມາດບັງຄັບ server write.
- Cross-branch duplicate response ບໍ່ເປີດເຜີຍ side-channel ນອກຈາກ boolean conflict ທີ່ຈຳເປັນຕາມຂໍ້ຕົກລົງ.

## 10. Existing customer phone-index backfill

ສ້າງ guarded migration tool ທີ່:

- default ເປັນ dry-run;
- ຕ້ອງລະບຸ `--project`, explicit `--apply`, matching confirmation ແລະ production environment guard ຕາມ migration tooling pattern ເດີມ;
- ອ່ານ Customers ໂດຍບໍ່ປ່ຽນ Customer IDs ຫຼື fields ເດີມ;
- normalize phone ແລະລາຍງານ invalid/ambiguous values;
- ລາຍງານ duplicate groups ກ່ອນ apply;
- ສ້າງ/ອັບເດດ server-only phone index ແບບ idempotent;
- ບໍ່ merge, delete ຫຼື rewrite Customer documents;
- ຜະລິດ pre/post counts, digest ແລະ conflict artifact ທີ່ບໍ່ມີ PII ເກີນຈຳເປັນ.

ຖ້າ phone normalization ຂອງ record ໃດບໍ່ຊັດເຈນ, dry-run ຕ້ອງສ້າງ manual-review artifact ແລະຈົບດ້ວຍ blocker. Apply ຕ້ອງປະຕິເສດການດຳເນີນຈົນກວ່າທຸກ blocked record ຖືກມະນຸດກວດແກ້ ແລະ dry-run ຄັ້ງໃໝ່ສະອາດ. ບໍ່ຂ້າມ record ແບບເງີຍໆ ແລະບໍ່ຄາດເດົາ country prefix.

## 11. Error and recovery behavior

- Local save failure: form values ຍັງຢູ່; ບໍ່ navigate ແລະບໍ່ສະແດງ success.
- Network failure: record ກັບໄປ `pending` ຫຼື `partial` ຕາມ checkpoint.
- Authentication/profile mismatch: `needs_review`; ບໍ່ປ່ຽນ branch ຫຼື owner.
- Duplicate: `needs_review`; ບໍ່ upload images ຈົນມີ decision.
- Image validation/checksum mismatch: ຢຸດ record ນັ້ນ, ຮັກສາ local blob ແລະບໍ່ finalize references.
- Quota failure: local transaction rollback ແລະແຈ້ງ device storage error.
- App crash/reload: stale `syncing` lock ທີ່ເກີນ lease timeout ສາມາດກັບເປັນ retryable state.
- Service Worker/update failure: online app ຍັງໃຊ້ໄດ້; update ບໍ່ລຶບ IndexedDB.
- Legacy webhook failure: log/retry ຕາມ trusted webhook design ເດີມ; ບໍ່ rollback Customer sync.

## 12. Testing

### 12.1 Domain and IndexedDB tests

- Offline record serialization/deserialization ຮັກສາ fields, Blobs, MIME, size ແລະ checksums.
- Atomic write ຂອງ record + 0/1/2 images; simulated quota/transaction failure ບໍ່ທິ້ງ partial local record.
- Update pending record ຮັກສາ customer/operation ID ແລະປ່ຽນ digest/checkpoint ຢ່າງຖືກຕ້ອງ.
- UID scoping, logout visibility ແລະ same-UID restoration.
- 7-day boundary, expiry ແລະ clock inputs ທີ່ສາມາດທົດສອບໄດ້.
- Stale lock recovery, queue ordering ແລະ single-flight behavior.
- Cleanup ເກີດຫຼັງ verified terminal state ເທົ່ານັ້ນ.

### 12.2 Functions tests

- Anonymous, Pending ແລະ Disabled denied.
- Claims/profile mismatch, changed branch/role ແລະ spoofed actor fields denied.
- Approved Staff/Manager own branch ແລະ Admin selected branch behavior.
- First call creates once; same operation/digest retry returns same result.
- Same operation ID with different digest fails closed.
- Same-branch and cross-branch duplicate responses reveal only allowed fields.
- Same-branch explicit override and Admin cross-branch approve/reject are audited.
- Unauthorized user cannot resolve conflict.
- Finalize verifies expected image slots/path/MIME/size/checksum and refuses mismatches.
- Partial image state resumes without duplicate Customer or duplicate phone index entries.

### 12.3 Firestore and Storage Rules emulator

- Server-only phone/operation/review collections deny all direct client writes and non-approved reads.
- Existing Customer actor matrix remains unchanged.
- Pending/Disabled/Anonymous managed-image access denied.
- Same-branch managed-image read/write allowed; cross-branch denied.
- Managed paths, allowed slots, MIME and size limits remain enforced.
- No public/provisional upload path is introduced.

### 12.4 UI and integration tests

- App shell opens offline after one successful online load/install.
- Create customer offline with no image, customer image only, place image only and both images.
- Pending card appears immediately, local image previews work and object URLs are revoked.
- Pending edit survives reload and preserves stable IDs.
- Auto-sync triggers on online/startup/visibility; manual sync works.
- Partial failure at every checkpoint resumes correctly.
- Remote/local merge displays exactly one Customer card.
- Duplicate same-branch workflow and cross-branch privacy/Admin review workflow.
- Logout warning, other-UID isolation and same-UID restore.
- Storage quota error and 7-day expiry messages are in Lao.
- Mobile 360px, iPhone Safari/PWA, Android browser/PWA and desktop.

### 12.5 Regression verification

- Full root Vitest, lint and production build.
- Functions tests and lint.
- Firestore/Storage rules emulator suite.
- Existing online Customer create with 0/1/2 images.
- Customer edit, status lifecycle, birthday fields, image replacement and rollback-safe behavior.
- Activity, Sales, Gifts, Auth and PWA metadata regressions.

## 13. Deployment and rollout

1. Freeze the feature rollout and capture production Customer/Auth/Storage/Functions baseline.
2. Create Firestore backup, Auth claims snapshot and Storage recovery evidence according to the production runbook.
3. Deploy new callable Functions while the existing frontend still uses the old online flow.
4. Exercise callable health, unauthenticated denial, actor matrix and idempotency with controlled test data.
5. Run phone-index migration dry-run and review counts, invalid phones and duplicate groups.
6. After human approval, apply guarded phone-index backfill and run post-apply dry-run/verification.
7. Deploy any required indexes and wait for READY. Do not remove preexisting indexes.
8. Start a short Customer-create freeze, deploy frontend with Service Worker, outbox and unified create flow, and verify the new release is active.
9. Deploy the reviewed Firestore Rules hardening that denies legacy direct Customer create; keep the captured previous rules as the paired rollback for the previous frontend.
10. Verify online create first with 0/1/2 images.
11. Verify offline create, app reload, pending edit, reconnect, partial retry and no-duplicate behavior with controlled accounts.
12. Verify same-branch conflict, cross-branch privacy, Admin resolution and Pending/Disabled denial.
13. Compare production Customer IDs/counts, Storage objects and phone-index counts against expected changes, then end the create freeze only after acceptance passes.
14. Monitor callable errors, sync queue failure stages, Service Worker update behavior and storage-quota reports.

Firestore Rules ຈະປ່ຽນເພື່ອປະຕິເສດ legacy direct Customer create ຫຼັງ frontend ໃໝ່ພ້ອມ; server-only collections ຖືກ deny ໂດຍ default rules ແລ້ວ. Storage Rules ບໍ່ຕ້ອງຜ່ອນ ແລະບໍ່ເພີ່ມ client write permissions ເພື່ອໃຫ້ offline flow ຜ່ານ.

Rollback frontend ໃຊ້ production release ກ່ອນ deploy. Functions rollback ໃຊ້ source/inventory ທີ່ capture ໄວ້. Phone index ເປັນ additive server-only data; rollback frontend ບໍ່ຕ້ອງລຶບ index ອັດຕະໂນມັດ. Customer documents ແລະ managed images ທີ່ Sync ສຳເລັດບໍ່ຖືກ mass-delete ໃນ rollback.

## 14. Acceptance criteria

- ຫຼັງ app ເຄີຍໂຫຼດ online ຢ່າງສຳເລັດ, approved user ທີ່ identity verification ບໍ່ເກີນ 7 ມື້ສາມາດເປີດໜ້າສ້າງ Customer ແລະບັນທຶກຕອນ offline.
- Offline Customer ພ້ອມ 0/1/2 images ປາກົດທັນທີ, ສະແດງຮູບ local ແລະແກ້ໄຂໄດ້.
- Reload/reopen app ບໍ່ເຮັດໃຫ້ pending data/images ຫາຍໃນສະພາບທີ່ browser storage ຍັງຢູ່.
- Auto-sync ແລະ manual sync ສົ່ງ Customer ເຂົ້າ Firebase ດ້ວຍ ID/branch/creator ທີ່ຖືກຕ້ອງ.
- Retry ຫຼັງ network/app failure ບໍ່ສ້າງ Customer, phone-index entry ຫຼື image object ຊ້ຳ.
- Local PII/images ບໍ່ຖືກລຶບກ່ອນ server read-back verification.
- Same-branch duplicate ມີ explicit user decision; cross-branch duplicate ບໍ່ເປີດເຜີຍ PII ແລະລໍຖ້າ Admin.
- Admin duplicate decision ບັນທຶກ actor, time ແລະ reason.
- Pending, Disabled, Anonymous, wrong UID ຫຼື changed branch/role ບໍ່ສາມາດ Sync.
- Logout ມີຄຳເຕືອນ; other UID ບໍ່ເຫັນ queue; original UID ກັບມາສືບຕໍ່ໄດ້.
- ເກີນ 7 ມື້ offline ບໍ່ໃຫ້ສ້າງ record ໃໝ່ ແຕ່ບໍ່ລຶບ queue ເກົ່າ.
- Storage quota failure ບໍ່ສະແດງ false success.
- Existing Customer/Activity/Sales/Gifts/Auth flows, Rules matrix, lint, tests ແລະ build ຜ່ານ.

## 15. Operational monitoring

- ຕິດຕາມ counts ຕາມ sync stage/result code ໂດຍບໍ່ log PII.
- ຕິດຕາມ operation ທີ່ partial/needs-review ນານຜິດປົກກະຕິ.
- ກວດ phone-index reconciliation ກັບ Customer documents ເປັນ read-only report.
- ກວດ Customer documents ທີ່ expected image slots ຍັງບໍ່ finalize.
- ຕິດຕາມ Service Worker version adoption ແລະ IndexedDB schema migration failures.
- ມີຄູ່ມືສຳລັບ Admin ໃນການກວດ duplicate conflict ແລະສຳລັບ Staff ໃນການບໍ່ uninstall/clear data ກ່ອນ Sync.
