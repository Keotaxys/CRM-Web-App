import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';

import { profileMatchesActor } from './authz.js';
import { categoryPath } from './customerCategory.js';
import {
  CustomerSyncError,
  customerCreateFields,
  expectedManagedImages,
  validatePrepareCustomerSyncInput,
} from './customerSyncDomain.js';

const PREPARE_KEYS = new Set([
  'operationId',
  'customerId',
  'values',
  'expectedImages',
  'payloadDigest',
  'sameBranchDuplicateOverride',
]);
const REVIEW_DECISIONS = new Set(['approve', 'reject']);
const OPERATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SHA_256_PATTERN = /^[a-f0-9]{64}$/u;
const CUSTOMER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u;
const FINALIZE_KEYS = new Set(['operationId', 'customerId', 'payloadDigest']);
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 5_000_000;

function fail(code, message) {
  throw new CustomerSyncError(code, message);
}

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) {
    fail('invalid-argument', `${label} must be an object`);
  }
}

function assertOnlyKeys(value, allowed, label) {
  assertPlainObject(value, label);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    fail('invalid-argument', `${label} contains unsupported fields`);
  }
}

function assertMatchingProfile(actor, snapshot) {
  const profile = snapshot.exists ? snapshot.data() : null;
  if (!profileMatchesActor(actor, profile)) {
    fail('permission-denied', 'Approved account profile does not match access claims');
  }
}

function assertAdmin(actor) {
  if (actor?.role !== 'admin' || actor?.accountStatus !== 'approved') {
    fail('permission-denied', 'Admin permission required');
  }
}

function validCustomerRef(value) {
  return value
    && typeof value.customerId === 'string'
    && /^[A-Za-z0-9_-]{1,128}$/u.test(value.customerId)
    && typeof value.branchId === 'string'
    && ['active', 'archived', 'trashed'].includes(value.recordState);
}

function customerRefsFrom(snapshot) {
  if (!snapshot.exists) return [];
  const value = snapshot.data();
  if (value.schemaVersion !== 1
    || value.normalizationVersion !== 1
    || !Array.isArray(value.customerRefs)
    || value.customerRefs.some((reference) => !validCustomerRef(reference))) {
    fail('failed-precondition', 'Customer phone index is invalid');
  }
  const ids = value.customerRefs.map(({ customerId }) => customerId);
  if (new Set(ids).size !== ids.length) {
    fail('failed-precondition', 'Customer phone index contains duplicate references');
  }
  return value.customerRefs.map((reference) => ({ ...reference }));
}

function activeDuplicateRefs(references, customerId) {
  return references.filter(
    (reference) => reference.customerId !== customerId && reference.recordState !== 'trashed',
  );
}

function sameConflictIdentity(left, right) {
  return left.customerId === right.customerId && left.branchId === right.branchId;
}

function hasUnreviewedConflict(current, reviewed = []) {
  return current.some((reference) => !reviewed.some(
    (candidate) => sameConflictIdentity(reference, candidate),
  ));
}

function expectedImageSlots(expectedImages) {
  return Object.entries(expectedImages)
    .filter(([, value]) => value !== null)
    .map(([slot]) => slot);
}

function preparedResult(operation) {
  if (operation.status === 'complete') {
    return operation.finalResult ?? { status: 'complete', customerId: operation.customerId };
  }
  return {
    status: 'prepared',
    customerId: operation.customerId,
    expectedImages: operation.expectedImages,
  };
}

function assertOperationInvariants(operation, validated) {
  if (operation.ownerUid !== validated.ownerUid) {
    fail('permission-denied', 'Customer sync operation belongs to another user');
  }
  if (
    operation.customerId !== validated.customerId
    || operation.payloadDigest !== validated.payloadDigest
    || operation.branchId !== validated.branchId
  ) {
    fail('already-exists', 'Operation ID was already used with another payload');
  }
}

function assertPreparedCustomer(operation, customerSnapshot) {
  const customer = customerSnapshot.exists ? customerSnapshot.data() : null;
  if (!customer
    || customer.createdBy !== operation.ownerUid
    || customer.branchId !== operation.branchId) {
    fail('failed-precondition', 'Prepared Customer state is inconsistent');
  }
}

function createOperationBase(validated, timestamp) {
  return {
    schemaVersion: 1,
    operationId: validated.operationId,
    customerId: validated.customerId,
    ownerUid: validated.ownerUid,
    branchId: validated.branchId,
    phoneKey: validated.phoneKey,
    payloadDigest: validated.payloadDigest,
    status: 'prepared',
    duplicateDecision: null,
    expectedImageSlots: expectedImageSlots(validated.expectedImages),
    expectedImages: validated.expectedImages,
    createdAt: timestamp,
    updatedAt: timestamp,
    completedAt: null,
    reviewedBy: null,
    reviewedAt: null,
    reviewReason: null,
  };
}

function appendCustomerReference(references, validated) {
  if (references.some(({ customerId }) => customerId === validated.customerId)) {
    fail('failed-precondition', 'Customer phone index already contains the pending Customer');
  }
  return [
    ...references,
    { customerId: validated.customerId, branchId: validated.branchId, recordState: 'active' },
  ];
}

function writePrepared({
  transaction,
  refs,
  validated,
  actor,
  operation,
  phoneReferences,
  duplicateDecision,
}) {
  if (refs.customerSnapshot.exists) {
    fail('failed-precondition', 'Customer ID already exists without a resumable operation');
  }
  const timestamp = FieldValue.serverTimestamp();
  const operationWrite = {
    ...(operation ?? createOperationBase(validated, timestamp)),
    status: 'prepared',
    expectedImageSlots: expectedImageSlots(validated.expectedImages),
    expectedImages: validated.expectedImages,
    updatedAt: timestamp,
    ...(duplicateDecision ? {
      duplicateDecision,
      duplicateDecidedAt: timestamp,
    } : {}),
  };
  transaction.create(
    refs.customerRef,
    customerCreateFields(validated, actor, FieldValue),
  );
  if (refs.categoryRef) {
    transaction.set(refs.categoryRef, { name: validated.values.category });
  }
  transaction.set(refs.operationRef, operationWrite);
  transaction.set(refs.phoneRef, {
    schemaVersion: 1,
    normalizationVersion: 1,
    customerRefs: appendCustomerReference(phoneReferences, validated),
    updatedAt: timestamp,
  });
  return preparedResult(operationWrite);
}

function duplicateOperation(validated, {
  status,
  conflicts,
  duplicateCustomerId = null,
}) {
  const timestamp = FieldValue.serverTimestamp();
  return {
    ...createOperationBase(validated, timestamp),
    status,
    duplicateDecision: status === 'duplicate_same_branch' ? 'pending_user_override' : 'pending_admin_review',
    duplicateCustomerId,
    conflictRefs: conflicts.map((reference) => ({ ...reference })),
    reviewCandidate: {
      name: validated.values.name,
      phone: validated.values.phone,
      branchId: validated.branchId,
    },
  };
}

function returnToAdminReview(transaction, operationRef, operation, validated, conflicts) {
  const timestamp = FieldValue.serverTimestamp();
  const reviewHistory = [...(operation.reviewHistory ?? [])];
  if (operation.reviewedAt) {
    reviewHistory.push({
      decision: operation.duplicateDecision,
      reviewedBy: operation.reviewedBy,
      reviewedAt: operation.reviewedAt,
      reviewReason: operation.reviewReason,
    });
  }
  transaction.update(operationRef, {
    status: 'review_pending',
    duplicateDecision: 'pending_admin_review',
    conflictRefs: conflicts.map((reference) => ({ ...reference })),
    reviewCandidate: {
      name: validated.values.name,
      phone: validated.values.phone,
      branchId: validated.branchId,
    },
    reviewedBy: null,
    reviewedAt: null,
    reviewReason: null,
    reviewHistory,
    updatedAt: timestamp,
  });
  return { status: 'duplicate-other-branch' };
}

function refsFor(db, validated) {
  const operationRef = db.doc(`customerSyncOperations/${validated.operationId}`);
  const phoneRef = db.doc(`customerPhoneKeys/${validated.phoneKey}`);
  const customerRef = db.doc(`customers/${validated.customerId}`);
  return {
    operationRef,
    phoneRef,
    customerRef,
    categoryRef: validated.values.category
      ? db.doc(categoryPath(validated.branchId, validated.values.category))
      : null,
    profileRef: db.doc(`users/${validated.ownerUid}`),
  };
}

export async function prepareCustomerSyncOperation({ db }, actor, data) {
  assertOnlyKeys(data, PREPARE_KEYS, 'Customer sync request');
  const override = data.sameBranchDuplicateOverride;
  if (override !== undefined
    && (typeof override !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(override))) {
    fail('invalid-argument', 'Same-branch duplicate override is invalid');
  }
  const validated = validatePrepareCustomerSyncInput(data, actor);
  const refs = refsFor(db, validated);

  return db.runTransaction(async (transaction) => {
    const [profileSnapshot, operationSnapshot, phoneSnapshot, customerSnapshot] = await Promise.all([
      transaction.get(refs.profileRef),
      transaction.get(refs.operationRef),
      transaction.get(refs.phoneRef),
      transaction.get(refs.customerRef),
    ]);
    refs.customerSnapshot = customerSnapshot;
    assertMatchingProfile(actor, profileSnapshot);
    const phoneReferences = customerRefsFrom(phoneSnapshot);
    const operation = operationSnapshot.exists ? operationSnapshot.data() : null;
    const duplicates = activeDuplicateRefs(phoneReferences, validated.customerId);
    const crossBranch = duplicates.filter(({ branchId }) => branchId !== validated.branchId);

    if (operation) {
      assertOperationInvariants(operation, validated);
      if (operation.status === 'prepared' || operation.status === 'complete') {
        assertPreparedCustomer(operation, customerSnapshot);
        return preparedResult(operation);
      }
      if (operation.status === 'review_pending') return { status: 'review-pending' };
      if (operation.status === 'review_rejected') return { status: 'review-rejected' };
      if (operation.status === 'review_approved') {
        if (hasUnreviewedConflict(duplicates, operation.conflictRefs)) {
          return returnToAdminReview(
            transaction, refs.operationRef, operation, validated, duplicates,
          );
        }
        return writePrepared({
          transaction,
          refs,
          validated,
          actor,
          operation,
          phoneReferences,
          duplicateDecision: operation.duplicateDecision,
        });
      }
      if (operation.status === 'duplicate_same_branch') {
        if (crossBranch.length > 0) {
          return returnToAdminReview(
            transaction, refs.operationRef, operation, validated, duplicates,
          );
        }
        if (override === undefined) {
          return {
            status: 'duplicate-same-branch',
            existingCustomerId: operation.duplicateCustomerId,
          };
        }
        if (override !== operation.duplicateCustomerId) {
          fail('invalid-argument', 'Same-branch duplicate override target does not match');
        }
        return writePrepared({
          transaction,
          refs,
          validated,
          actor,
          operation,
          phoneReferences,
          duplicateDecision: {
            decision: 'same_branch_override',
            actorUid: actor.uid,
            targetCustomerId: override,
          },
        });
      }
      fail('failed-precondition', 'Customer sync operation state is invalid');
    }

    if (customerSnapshot.exists) {
      fail('failed-precondition', 'Customer ID already exists without a resumable operation');
    }

    const sameBranch = duplicates.filter(({ branchId }) => branchId === validated.branchId);
    if (crossBranch.length > 0) {
      transaction.create(refs.operationRef, duplicateOperation(validated, {
        status: 'review_pending',
        conflicts: duplicates,
      }));
      return { status: 'duplicate-other-branch' };
    }
    if (sameBranch.length > 0) {
      const target = sameBranch[0].customerId;
      transaction.create(refs.operationRef, duplicateOperation(validated, {
        status: 'duplicate_same_branch',
        conflicts: sameBranch,
        duplicateCustomerId: target,
      }));
      return { status: 'duplicate-same-branch', existingCustomerId: target };
    }

    return writePrepared({
      transaction,
      refs,
      validated,
      actor,
      operation: null,
      phoneReferences,
      duplicateDecision: null,
    });
  });
}

export async function getCustomerSyncReviewQueueOperation({ db }, actor, data = {}) {
  assertAdmin(actor);
  assertOnlyKeys(data, new Set(), 'Review queue request');
  const profileSnapshot = await db.doc(`users/${actor.uid}`).get();
  assertMatchingProfile(actor, profileSnapshot);
  const snapshot = await db.collection('customerSyncOperations')
    .where('status', '==', 'review_pending')
    .get();
  const reviews = snapshot.docs.map((document) => {
    const operation = document.data();
    if (!operation.reviewCandidate || !Array.isArray(operation.conflictRefs)) {
      fail('failed-precondition', 'Customer sync review state is invalid');
    }
    return {
      operationId: operation.operationId,
      proposedCustomerId: operation.customerId,
      proposedBranchId: operation.branchId,
      proposedName: operation.reviewCandidate.name,
      proposedPhone: operation.reviewCandidate.phone,
      conflicts: operation.conflictRefs.map((reference) => ({ ...reference })),
    };
  });
  reviews.sort((left, right) => left.operationId.localeCompare(right.operationId));
  return { reviews };
}

function reviewRequest(data) {
  assertOnlyKeys(data, new Set(['operationId', 'decision', 'reason']), 'Review decision');
  if (!OPERATION_ID_PATTERN.test(data.operationId ?? '')) {
    fail('invalid-argument', 'Operation ID is invalid');
  }
  if (!REVIEW_DECISIONS.has(data.decision)) fail('invalid-argument', 'Review decision is invalid');
  if (typeof data.reason !== 'string' || !data.reason.trim() || data.reason.trim().length > 1000) {
    fail('invalid-argument', 'Review reason is required');
  }
  return {
    operationId: data.operationId,
    decision: data.decision,
    reason: data.reason.trim(),
  };
}

export async function resolveCustomerSyncConflictOperation({ db }, actor, data) {
  assertAdmin(actor);
  const request = reviewRequest(data);
  const operationRef = db.doc(`customerSyncOperations/${request.operationId}`);
  const profileRef = db.doc(`users/${actor.uid}`);

  return db.runTransaction(async (transaction) => {
    const [profileSnapshot, operationSnapshot] = await Promise.all([
      transaction.get(profileRef),
      transaction.get(operationRef),
    ]);
    assertMatchingProfile(actor, profileSnapshot);
    if (!operationSnapshot.exists) fail('failed-precondition', 'Review operation does not exist');
    const operation = operationSnapshot.data();
    const nextStatus = request.decision === 'approve' ? 'review_approved' : 'review_rejected';
    if (operation.status === nextStatus
      && operation.reviewReason === request.reason
      && operation.reviewedBy === actor.uid) {
      return { operationId: request.operationId, status: request.decision === 'approve' ? 'approved' : 'rejected' };
    }
    if (operation.status !== 'review_pending') {
      fail('failed-precondition', 'Customer sync review is not pending');
    }
    const timestamp = FieldValue.serverTimestamp();
    transaction.update(operationRef, {
      status: nextStatus,
      duplicateDecision: {
        decision: request.decision === 'approve' ? 'admin_approved' : 'admin_rejected',
        actorUid: actor.uid,
      },
      reviewedBy: actor.uid,
      reviewedAt: timestamp,
      reviewReason: request.reason,
      updatedAt: timestamp,
    });
    return {
      operationId: request.operationId,
      status: request.decision === 'approve' ? 'approved' : 'rejected',
    };
  });
}

function finalizationRequest(data) {
  assertOnlyKeys(data, FINALIZE_KEYS, 'Customer finalization request');
  if (!OPERATION_ID_PATTERN.test(data.operationId ?? '')) {
    fail('invalid-argument', 'Operation ID is invalid');
  }
  if (typeof data.customerId !== 'string' || !CUSTOMER_ID_PATTERN.test(data.customerId)) {
    fail('invalid-argument', 'Customer ID is invalid');
  }
  if (typeof data.payloadDigest !== 'string' || !SHA_256_PATTERN.test(data.payloadDigest)) {
    fail('invalid-argument', 'Payload digest is invalid');
  }
  return {
    operationId: data.operationId,
    customerId: data.customerId,
    payloadDigest: data.payloadDigest,
  };
}

function assertFinalizationOperation(operation, actor, request) {
  if (!operation) fail('failed-precondition', 'Customer sync operation does not exist');
  if (operation.ownerUid !== actor.uid) {
    fail('permission-denied', 'Customer sync operation belongs to another user');
  }
  if (operation.customerId !== request.customerId
    || operation.payloadDigest !== request.payloadDigest) {
    fail('already-exists', 'Operation ID was already used with another payload');
  }
}

function assertFinalizationCustomer(customer, operation) {
  if (!customer
    || customer.createdBy !== operation.ownerUid
    || customer.branchId !== operation.branchId) {
    fail('failed-precondition', 'Prepared Customer state is inconsistent');
  }
}

function storedExpectedImages(operation) {
  try {
    return expectedManagedImages(operation.customerId, operation.expectedImages ?? {});
  } catch (error) {
    if (error instanceof CustomerSyncError) {
      fail('failed-precondition', 'Stored image manifest is invalid');
    }
    throw error;
  }
}

async function verifiedObject(bucket, expected) {
  if (expected === null) return null;
  const file = bucket.file(expected.path);
  let metadata;
  let bytes;
  try {
    [metadata] = await file.getMetadata();
    [bytes] = await file.download();
  } catch (error) {
    if (error?.code === 404 || error?.code === '404') {
      fail('failed-precondition', 'Expected managed image is missing');
    }
    throw new CustomerSyncError('unavailable', 'Managed image verification is unavailable');
  }

  const actualBytes = Buffer.from(bytes);
  const metadataSize = Number(metadata?.size);
  const contentType = metadata?.contentType;
  if (!Number.isSafeInteger(metadataSize)
    || metadataSize < 1
    || metadataSize > MAX_IMAGE_BYTES
    || actualBytes.length < 1
    || actualBytes.length > MAX_IMAGE_BYTES
    || metadataSize !== actualBytes.length
    || actualBytes.length !== expected.size) {
    fail('failed-precondition', 'Managed image size does not match the prepared operation');
  }
  if (!IMAGE_TYPES.has(contentType) || contentType !== expected.type) {
    fail('failed-precondition', 'Managed image content type does not match the prepared operation');
  }
  const checksum = createHash('sha256').update(actualBytes).digest('hex');
  if (checksum !== expected.checksum) {
    fail('failed-precondition', 'Managed image checksum does not match the prepared operation');
  }
  return expected.path;
}

function completeResult(operation, images) {
  return {
    status: 'complete',
    customerId: operation.customerId,
    imageStoragePath: images.customerPhoto,
    placeImageStoragePath: images.placePhoto,
  };
}

async function readFinalizationState(db, actor, request) {
  const operationRef = db.doc(`customerSyncOperations/${request.operationId}`);
  const customerRef = db.doc(`customers/${request.customerId}`);
  const [profileSnapshot, operationSnapshot, customerSnapshot] = await Promise.all([
    db.doc(`users/${actor.uid}`).get(),
    operationRef.get(),
    customerRef.get(),
  ]);
  assertMatchingProfile(actor, profileSnapshot);
  const operation = operationSnapshot.exists ? operationSnapshot.data() : null;
  assertFinalizationOperation(operation, actor, request);
  assertFinalizationCustomer(customerSnapshot.exists ? customerSnapshot.data() : null, operation);
  return { operationRef, customerRef, operation };
}

export async function finalizeCustomerSyncOperation({ db, bucket }, actor, data) {
  const request = finalizationRequest(data);
  const initial = await readFinalizationState(db, actor, request);
  if (initial.operation.status === 'complete') return initial.operation.finalResult;
  if (initial.operation.status !== 'prepared') {
    fail('failed-precondition', 'Customer sync operation is not prepared');
  }

  const expectedImages = storedExpectedImages(initial.operation);
  const verifiedImages = {
    customerPhoto: await verifiedObject(bucket, expectedImages.customerPhoto),
    placePhoto: await verifiedObject(bucket, expectedImages.placePhoto),
  };
  const initialManifest = JSON.stringify(expectedImages);

  return db.runTransaction(async (transaction) => {
    const [profileSnapshot, operationSnapshot, customerSnapshot] = await Promise.all([
      transaction.get(db.doc(`users/${actor.uid}`)),
      transaction.get(initial.operationRef),
      transaction.get(initial.customerRef),
    ]);
    assertMatchingProfile(actor, profileSnapshot);
    const operation = operationSnapshot.exists ? operationSnapshot.data() : null;
    assertFinalizationOperation(operation, actor, request);
    assertFinalizationCustomer(customerSnapshot.exists ? customerSnapshot.data() : null, operation);
    if (operation.status === 'complete') return operation.finalResult;
    if (operation.status !== 'prepared') {
      fail('failed-precondition', 'Customer sync operation is not prepared');
    }
    if (JSON.stringify(storedExpectedImages(operation)) !== initialManifest) {
      fail('failed-precondition', 'Stored image manifest changed during finalization');
    }

    const timestamp = FieldValue.serverTimestamp();
    const result = completeResult(operation, verifiedImages);
    transaction.update(initial.customerRef, {
      imageStoragePath: verifiedImages.customerPhoto,
      placeImageStoragePath: verifiedImages.placePhoto,
      updatedBy: actor.uid,
      updatedAt: timestamp,
    });
    transaction.update(initial.operationRef, {
      status: 'complete',
      finalResult: result,
      completedAt: timestamp,
      updatedAt: timestamp,
    });
    return result;
  });
}
