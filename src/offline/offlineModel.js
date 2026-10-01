export const OFFLINE_AUTH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const OFFLINE_AUTH_CLOCK_SKEW_MS = 5 * 60 * 1000;

export const OFFLINE_SYNC_STATUSES = Object.freeze([
  'pending',
  'syncing',
  'partial',
  'needs_review',
  'failed',
  'synced',
]);

export const OFFLINE_SYNC_CHECKPOINTS = Object.freeze([
  'local_saved',
  'preflight_complete',
  'server_prepared',
  'customer_photo_verified',
  'place_photo_verified',
  'finalized',
  'read_back_verified',
  'legacy_notified',
  'local_cleanup_complete',
]);

function requireNonEmptyString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}

function requireTimestamp(value, field) {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${field} must be a finite timestamp`);
  }
  return value;
}

function cloneAndSort(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Canonical payload numbers must be finite');
    return value;
  }
  if (Array.isArray(value)) return value.map(cloneAndSort);
  if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError('Canonical payload values must be plain JSON values');
  }

  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => [key, cloneAndSort(value[key])]),
  );
}

function cloneRecordValue(value) {
  return cloneAndSort(value);
}

function normalizeImageManifest(expectedImages = {}) {
  return {
    customerPhoto: expectedImages.customerPhoto ?? null,
    placePhoto: expectedImages.placePhoto ?? null,
  };
}

export function canonicalizeCustomerSyncPayload({ customerId, values, expectedImages } = {}) {
  requireNonEmptyString(customerId, 'customerId');
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new TypeError('values must be an object');
  }

  return cloneAndSort({
    schemaVersion: 1,
    customerId,
    values,
    expectedImages: normalizeImageManifest(expectedImages),
  });
}

export async function digestCanonicalPayload(payload, cryptoImpl = globalThis.crypto) {
  if (!cryptoImpl?.subtle?.digest) throw new TypeError('Web Crypto SHA-256 is required');
  const canonicalJson = JSON.stringify(cloneAndSort(payload));
  const bytes = new TextEncoder().encode(canonicalJson);
  const digest = await cryptoImpl.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function createOfflineIdentity({
  uid,
  role,
  branchId,
  accountStatus,
  verifiedAt,
  lastObservedAt = verifiedAt,
} = {}) {
  requireNonEmptyString(uid, 'uid');
  requireTimestamp(verifiedAt, 'verifiedAt');
  requireTimestamp(lastObservedAt, 'lastObservedAt');
  if (lastObservedAt < verifiedAt) throw new TypeError('lastObservedAt cannot precede verifiedAt');

  return Object.freeze({
    uid,
    role: role ?? null,
    branchId: branchId ?? null,
    accountStatus: accountStatus ?? null,
    verifiedAt,
    expiresAt: verifiedAt + OFFLINE_AUTH_MAX_AGE_MS,
    lastObservedAt,
  });
}

export function offlineIdentityDecision(identity, { uid, now } = {}) {
  if (!identity) return { allowed: false, reason: 'missing' };
  if (identity.uid !== uid) return { allowed: false, reason: 'uid_mismatch' };
  if (identity.accountStatus !== 'approved') return { allowed: false, reason: 'not_approved' };
  if (!Number.isFinite(now)) return { allowed: false, reason: 'invalid_time' };
  if (identity.verifiedAt > now + OFFLINE_AUTH_CLOCK_SKEW_MS) {
    return { allowed: false, reason: 'future_verification' };
  }
  if (now < (identity.lastObservedAt ?? identity.verifiedAt)) {
    return { allowed: false, reason: 'clock_rollback' };
  }
  if (now > identity.expiresAt) return { allowed: false, reason: 'expired' };
  return { allowed: true, reason: 'allowed', observedAt: now };
}

function validateDigest(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) {
    throw new TypeError('payloadDigest must be a lowercase SHA-256 digest');
  }
  return value;
}

export function createPendingCustomerRecord(input = {}) {
  const now = requireTimestamp(input.now, 'now');
  const status = input.status ?? 'pending';
  const checkpoint = input.checkpoint ?? 'local_saved';
  if (!OFFLINE_SYNC_STATUSES.includes(status)) throw new TypeError('Invalid offline sync status');
  if (!OFFLINE_SYNC_CHECKPOINTS.includes(checkpoint)) throw new TypeError('Invalid offline sync checkpoint');
  if (!input.values || typeof input.values !== 'object' || Array.isArray(input.values)) {
    throw new TypeError('values must be an object');
  }

  return {
    schemaVersion: 1,
    operationId: requireNonEmptyString(input.operationId, 'operationId'),
    customerId: requireNonEmptyString(input.customerId, 'customerId'),
    ownerUid: requireNonEmptyString(input.ownerUid, 'ownerUid'),
    ownerRoleAtCreate: input.ownerRoleAtCreate ?? null,
    ownerBranchIdAtCreate: input.ownerBranchIdAtCreate ?? null,
    values: cloneRecordValue(input.values),
    imageRefs: cloneRecordValue(normalizeImageManifest(input.imageRefs)),
    payloadDigest: validateDigest(input.payloadDigest),
    status,
    checkpoint,
    attemptCount: Number.isInteger(input.attemptCount) && input.attemptCount >= 0 ? input.attemptCount : 0,
    lastErrorCode: input.lastErrorCode ?? null,
    createdAtLocal: input.createdAtLocal ?? now,
    updatedAtLocal: now,
    lastAttemptAt: input.lastAttemptAt ?? null,
  };
}

export function canMutatePendingCustomer(record) {
  return record?.status === 'pending'
    && record?.checkpoint === 'local_saved'
    && (record?.attemptCount ?? 0) === 0;
}

export function withPendingCustomerEdit(record, {
  values,
  imageRefs,
  payloadDigest,
  now,
} = {}) {
  if (record?.checkpoint !== 'local_saved') {
    throw new Error('Pending customer edits require the local_saved checkpoint');
  }
  if (!canMutatePendingCustomer(record)) {
    throw new Error('Pending customer edits are blocked after a synchronization attempt');
  }
  requireTimestamp(now, 'now');
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new TypeError('values must be an object');
  }

  return {
    ...record,
    values: cloneRecordValue(values),
    imageRefs: cloneRecordValue(normalizeImageManifest(imageRefs)),
    payloadDigest: validateDigest(payloadDigest),
    status: 'pending',
    checkpoint: 'local_saved',
    attemptCount: 0,
    lastErrorCode: null,
    updatedAtLocal: now,
    lastAttemptAt: null,
  };
}
