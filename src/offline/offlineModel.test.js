import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OFFLINE_AUTH_MAX_AGE_MS,
  OFFLINE_SYNC_STATUSES,
  canMutatePendingCustomer,
  canonicalizeCustomerSyncPayload,
  createOfflineIdentity,
  createPendingCustomerRecord,
  digestCanonicalPayload,
  offlineIdentityDecision,
  withPendingCustomerEdit,
} from './offlineModel.js';

const fixtures = JSON.parse(readFileSync(resolve('tests/fixtures/customer-sync-payloads.json'), 'utf8'));
const DAY_MS = 24 * 60 * 60 * 1000;

function recordInput(overrides = {}) {
  return {
    operationId: 'operation-a',
    customerId: 'customer-a',
    ownerUid: 'user-a',
    ownerRoleAtCreate: 'staff',
    ownerBranchIdAtCreate: '020',
    values: { name: 'Customer A', phone: '02055551234' },
    imageRefs: { customerPhoto: null, placePhoto: null },
    payloadDigest: 'a'.repeat(64),
    now: 1_800_000_000_000,
    ...overrides,
  };
}

describe('offline customer payloads', () => {
  it.each(fixtures)('matches the shared $name canonical payload and SHA-256', async (fixture) => {
    const canonical = canonicalizeCustomerSyncPayload(fixture.input);

    expect(canonical).toEqual(fixture.canonical);
    await expect(digestCanonicalPayload(canonical, webcrypto)).resolves.toBe(fixture.digest);
  });

  it('produces the same digest when object keys arrive in another order', async () => {
    const input = fixtures[0].input;
    const reordered = {
      expectedImages: {
        customerPhoto: {
          checksum: input.expectedImages.customerPhoto.checksum,
          path: input.expectedImages.customerPhoto.path,
          type: input.expectedImages.customerPhoto.type,
          size: input.expectedImages.customerPhoto.size,
        },
        placePhoto: null,
      },
      values: Object.fromEntries(Object.entries(input.values).reverse()),
      customerId: input.customerId,
    };

    const first = await digestCanonicalPayload(canonicalizeCustomerSyncPayload(input), webcrypto);
    const second = await digestCanonicalPayload(canonicalizeCustomerSyncPayload(reordered), webcrypto);

    expect(second).toBe(first);
  });
});

describe('offline identity decisions', () => {
  const verifiedAt = 1_800_000_000_000;

  it('allows the same approved UID through the exact seven-day boundary', () => {
    const identity = createOfflineIdentity({
      uid: 'user-a',
      role: 'staff',
      branchId: '020',
      accountStatus: 'approved',
      verifiedAt,
    });

    expect(identity.expiresAt).toBe(verifiedAt + OFFLINE_AUTH_MAX_AGE_MS);
    expect(offlineIdentityDecision(identity, {
      uid: 'user-a',
      now: verifiedAt + (7 * DAY_MS),
    })).toMatchObject({ allowed: true, reason: 'allowed' });
  });

  it('rejects an expired identity without deleting it', () => {
    const identity = createOfflineIdentity({
      uid: 'user-a', role: 'staff', branchId: '020', accountStatus: 'approved', verifiedAt,
    });

    expect(offlineIdentityDecision(identity, {
      uid: 'user-a', now: verifiedAt + OFFLINE_AUTH_MAX_AGE_MS + 1,
    })).toEqual({ allowed: false, reason: 'expired' });
  });

  it('rejects wrong-UID and non-approved cached identities', () => {
    const identity = createOfflineIdentity({
      uid: 'user-a', role: null, branchId: null, accountStatus: 'pending', verifiedAt,
    });

    expect(offlineIdentityDecision(identity, { uid: 'user-b', now: verifiedAt })).toEqual({
      allowed: false,
      reason: 'uid_mismatch',
    });
    expect(offlineIdentityDecision(identity, { uid: 'user-a', now: verifiedAt })).toEqual({
      allowed: false,
      reason: 'not_approved',
    });
  });

  it('fails closed for a future verification time and for clock rollback', () => {
    const future = createOfflineIdentity({
      uid: 'user-a', role: 'staff', branchId: '020', accountStatus: 'approved', verifiedAt: verifiedAt + DAY_MS,
    });
    const observed = createOfflineIdentity({
      uid: 'user-a', role: 'staff', branchId: '020', accountStatus: 'approved', verifiedAt,
      lastObservedAt: verifiedAt + (2 * DAY_MS),
    });

    expect(offlineIdentityDecision(future, { uid: 'user-a', now: verifiedAt })).toEqual({
      allowed: false,
      reason: 'future_verification',
    });
    expect(offlineIdentityDecision(observed, { uid: 'user-a', now: verifiedAt + DAY_MS })).toEqual({
      allowed: false,
      reason: 'clock_rollback',
    });
  });
});

describe('pending customer records', () => {
  it('permits local edit/discard only before the first synchronization attempt', () => {
    const draft = createPendingCustomerRecord(recordInput());

    expect(canMutatePendingCustomer(draft)).toBe(true);
    expect(canMutatePendingCustomer({ ...draft, attemptCount: 1 })).toBe(false);
    expect(canMutatePendingCustomer({ ...draft, status: 'needs_review' })).toBe(false);
    expect(canMutatePendingCustomer({ ...draft, checkpoint: 'server_prepared' })).toBe(false);
  });

  it.each(['pending', 'syncing', 'partial', 'needs_review', 'failed', 'synced'])(
    'accepts the supported %s status',
    (status) => {
      expect(createPendingCustomerRecord(recordInput({ status })).status).toBe(status);
      expect(OFFLINE_SYNC_STATUSES).toContain(status);
    },
  );

  it('rejects a status outside the reviewed state machine', () => {
    expect(() => createPendingCustomerRecord(recordInput({ status: 'deleted' }))).toThrow(/status/i);
  });

  it('edits only a local-saved record while preserving identity and resetting retry state', () => {
    const original = createPendingCustomerRecord(recordInput());

    const edited = withPendingCustomerEdit(original, {
      values: { name: 'Edited', phone: '02055551234' },
      imageRefs: {
        customerPhoto: { blobId: 'blob-a', type: 'image/jpeg', size: 100, checksum: 'b'.repeat(64) },
        placePhoto: null,
      },
      payloadDigest: 'c'.repeat(64),
      now: 1_800_000_002_000,
    });

    expect(edited).toMatchObject({
      operationId: original.operationId,
      customerId: original.customerId,
      ownerUid: original.ownerUid,
      ownerRoleAtCreate: original.ownerRoleAtCreate,
      ownerBranchIdAtCreate: original.ownerBranchIdAtCreate,
      createdAtLocal: original.createdAtLocal,
      values: { name: 'Edited', phone: '02055551234' },
      payloadDigest: 'c'.repeat(64),
      status: 'pending',
      checkpoint: 'local_saved',
      attemptCount: 0,
      lastErrorCode: null,
      lastAttemptAt: null,
      updatedAtLocal: 1_800_000_002_000,
    });
    expect(original.values.name).toBe('Customer A');
  });

  it('rejects edits after the server prepare checkpoint', () => {
    const record = createPendingCustomerRecord(recordInput({ checkpoint: 'server_prepared' }));

    expect(() => withPendingCustomerEdit(record, {
      values: record.values,
      imageRefs: record.imageRefs,
      payloadDigest: record.payloadDigest,
      now: record.updatedAtLocal + 1,
    })).toThrow(/local_saved/i);
  });

  it('rejects edits after any synchronization attempt because prepare may have committed', () => {
    const attempted = createPendingCustomerRecord(recordInput({ attemptCount: 1 }));

    expect(() => withPendingCustomerEdit(attempted, {
      values: attempted.values,
      imageRefs: attempted.imageRefs,
      payloadDigest: attempted.payloadDigest,
      now: attempted.updatedAtLocal + 1,
    })).toThrow(/synchronization attempt/i);
  });
});
