import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getCustomerSyncReviewQueueOperation,
  prepareCustomerSyncOperation,
  resolveCustomerSyncConflictOperation,
} from '../src/customerSync.js';
import {
  canonicalCustomerSyncPayload,
  customerSyncPayloadDigest,
  normalizeLaosPhone,
  phoneKeyFor,
} from '../src/customerSyncDomain.js';
import { fakeCustomerSyncFirestore } from './helpers/fakeCustomerSyncFirestore.js';

const staffA = Object.freeze({
  uid: 'staff-a', role: 'staff', branchId: '020', accountStatus: 'approved',
});
const managerB = Object.freeze({
  uid: 'manager-b', role: 'branch_manager', branchId: '050', accountStatus: 'approved',
});
const admin = Object.freeze({
  uid: 'admin-a', role: 'admin', branchId: null, accountStatus: 'approved',
});

function profile(actor) {
  return {
    role: actor.role,
    branchId: actor.role === 'admin' ? null : actor.branchId,
    accountStatus: actor.accountStatus,
  };
}

function makeData({
  operationId = '11111111-1111-4111-8111-111111111111',
  customerId = 'customer-a',
  branchId = '020',
  values: valueOverrides = {},
  expectedImages = { customerPhoto: null, placePhoto: null },
  ...control
} = {}) {
  const values = {
    name: 'ຮ້ານ A',
    phone: '020 5555 1234',
    address: 'Vientiane',
    status: 'ໃໝ່',
    priority: 'VIP',
    branchId,
    note: '',
    gps: '',
    location: null,
    birthDate: null,
    ...valueOverrides,
  };
  const payloadDigest = customerSyncPayloadDigest(canonicalCustomerSyncPayload({
    customerId,
    values,
    expectedImages,
  }));
  return { operationId, customerId, values, expectedImages, payloadDigest, ...control };
}

function phoneIndexPath(phone = '020 5555 1234') {
  return `customerPhoneKeys/${phoneKeyFor(normalizeLaosPhone(phone).canonicalPhone)}`;
}

function indexedCustomer(customerId, branchId, recordState = 'active') {
  return { customerId, branchId, recordState };
}

test('first prepare creates one Customer operation and phone-key entry; exact retry is stable', async () => {
  const state = fakeCustomerSyncFirestore({ 'users/staff-a': profile(staffA) });
  const data = makeData();

  const first = await prepareCustomerSyncOperation(state.services, staffA, data);
  const writeCount = state.writes.length;
  const retry = await prepareCustomerSyncOperation(state.services, staffA, data);

  assert.deepEqual(first, retry);
  assert.equal(first.status, 'prepared');
  assert.equal(first.customerId, 'customer-a');
  assert.equal(state.writes.length, writeCount);
  const customer = state.documents.get('customers/customer-a');
  assert.equal(customer.branchId, '020');
  assert.equal(customer.createdBy, 'staff-a');
  assert.equal(customer.imageStoragePath, null);
  assert.equal(customer.placeImageStoragePath, null);
  assert.equal(state.documents.get(`customerSyncOperations/${data.operationId}`).status, 'prepared');
  assert.deepEqual(state.documents.get(phoneIndexPath()).customerRefs, [
    indexedCustomer('customer-a', '020'),
  ]);
});

test('operation IDs cannot be replayed with a changed payload or customer ID', async () => {
  const state = fakeCustomerSyncFirestore({ 'users/staff-a': profile(staffA) });
  const data = makeData();
  await prepareCustomerSyncOperation(state.services, staffA, data);
  const before = [...state.documents.entries()];

  for (const changed of [
    makeData({ values: { note: 'changed' } }),
    makeData({ customerId: 'customer-b' }),
  ]) {
    await assert.rejects(
      () => prepareCustomerSyncOperation(state.services, staffA, changed),
      (error) => error.code === 'already-exists',
    );
  }
  assert.deepEqual([...state.documents.entries()], before);
});

test('existing Customer ID without its matching operation fails closed', async () => {
  const state = fakeCustomerSyncFirestore({
    'users/staff-a': profile(staffA),
    'customers/customer-a': { branchId: '020', createdBy: 'someone-else', recordState: 'active' },
  });
  await assert.rejects(
    () => prepareCustomerSyncOperation(state.services, staffA, makeData()),
    (error) => error.code === 'failed-precondition',
  );
  assert.equal(state.documents.has(`customerSyncOperations/${makeData().operationId}`), false);
});

test('Staff Manager and Admin create only in their authoritative allowed branch', async () => {
  const cases = [
    [staffA, makeData(), '020'],
    [managerB, makeData({
      operationId: '22222222-2222-4222-8222-222222222222',
      customerId: 'customer-b',
      branchId: '050',
      values: { phone: '020 5555 2234' },
    }), '050'],
    [admin, makeData({
      operationId: '33333333-3333-4333-8333-333333333333',
      customerId: 'customer-c',
      branchId: '140',
      values: { phone: '020 5555 3234' },
    }), '140'],
  ];
  for (const [actor, data, branchId] of cases) {
    const state = fakeCustomerSyncFirestore({ [`users/${actor.uid}`]: profile(actor) });
    await prepareCustomerSyncOperation(state.services, actor, data);
    assert.equal(state.documents.get(`customers/${data.customerId}`).branchId, branchId);
  }
});

test('current Firestore profile must match trusted claims and spoofed actor fields are rejected', async () => {
  const mismatched = fakeCustomerSyncFirestore({
    'users/staff-a': { ...profile(staffA), branchId: '050' },
  });
  await assert.rejects(
    () => prepareCustomerSyncOperation(mismatched.services, staffA, makeData()),
    (error) => error.code === 'permission-denied',
  );
  assert.equal(mismatched.writes.length, 0);

  const matching = fakeCustomerSyncFirestore({ 'users/staff-a': profile(staffA) });
  await assert.rejects(
    () => prepareCustomerSyncOperation(matching.services, staffA, {
      ...makeData(), actorUid: 'admin-a', role: 'admin', accountStatus: 'approved',
    }),
    (error) => error.code === 'invalid-argument',
  );
  assert.equal(matching.writes.length, 0);
});

test('concurrent exact prepares commit one Customer operation and phone reference', async () => {
  const state = fakeCustomerSyncFirestore({ 'users/staff-a': profile(staffA) });
  const data = makeData();
  const results = await Promise.all([
    prepareCustomerSyncOperation(state.services, staffA, data),
    prepareCustomerSyncOperation(state.services, staffA, data),
  ]);

  assert.deepEqual(results.map(({ status }) => status), ['prepared', 'prepared']);
  assert.equal([...state.documents.keys()].filter((path) => path === 'customers/customer-a').length, 1);
  assert.equal([...state.documents.keys()].filter(
    (path) => path === `customerSyncOperations/${data.operationId}`,
  ).length, 1);
  assert.equal(state.documents.get(phoneIndexPath()).customerRefs.length, 1);
});

test('same-branch duplicate exposes only the allowed existing Customer ID', async () => {
  const existing = indexedCustomer('existing-own', '020');
  const state = fakeCustomerSyncFirestore({
    'users/staff-a': profile(staffA),
    'customers/existing-own': {
      name: 'Existing', phone: '020 5555 1234', branchId: '020', recordState: 'active',
    },
    [phoneIndexPath()]: {
      schemaVersion: 1, normalizationVersion: 1, customerRefs: [existing],
    },
  });
  const result = await prepareCustomerSyncOperation(state.services, staffA, makeData());
  assert.deepEqual(result, {
    status: 'duplicate-same-branch', existingCustomerId: 'existing-own',
  });
  assert.equal(state.documents.has('customers/customer-a'), false);
  assert.equal(
    state.documents.get(`customerSyncOperations/${makeData().operationId}`).status,
    'duplicate_same_branch',
  );
});

test('explicit same-branch override creates once and appends an audited phone reference', async () => {
  const existing = indexedCustomer('existing-own', '020');
  const state = fakeCustomerSyncFirestore({
    'users/staff-a': profile(staffA),
    'customers/existing-own': {
      name: 'Existing', phone: '020 5555 1234', branchId: '020', recordState: 'active',
    },
    [phoneIndexPath()]: {
      schemaVersion: 1, normalizationVersion: 1, customerRefs: [existing],
    },
  });
  const data = makeData();
  await prepareCustomerSyncOperation(state.services, staffA, data);
  const prepared = await prepareCustomerSyncOperation(state.services, staffA, {
    ...data,
    sameBranchDuplicateOverride: 'existing-own',
  });

  assert.equal(prepared.status, 'prepared');
  assert.equal(state.documents.has('customers/customer-a'), true);
  assert.deepEqual(state.documents.get(phoneIndexPath()).customerRefs, [
    existing,
    indexedCustomer('customer-a', '020'),
  ]);
  const operation = state.documents.get(`customerSyncOperations/${data.operationId}`);
  assert.deepEqual(operation.duplicateDecision, {
    decision: 'same_branch_override', actorUid: 'staff-a', targetCustomerId: 'existing-own',
  });
  assert.ok(operation.duplicateDecidedAt);
});

test('same-branch override cannot bypass a cross-branch conflict added before retry', async () => {
  const own = indexedCustomer('existing-own', '020');
  const state = fakeCustomerSyncFirestore({
    'users/staff-a': profile(staffA),
    [phoneIndexPath()]: {
      schemaVersion: 1, normalizationVersion: 1, customerRefs: [own],
    },
  });
  const data = makeData();
  await prepareCustomerSyncOperation(state.services, staffA, data);
  state.documents.set(phoneIndexPath(), {
    schemaVersion: 1,
    normalizationVersion: 1,
    customerRefs: [own, indexedCustomer('new-foreign', '050')],
  });

  const result = await prepareCustomerSyncOperation(state.services, staffA, {
    ...data, sameBranchDuplicateOverride: 'existing-own',
  });
  assert.deepEqual(result, { status: 'duplicate-other-branch' });
  assert.equal(state.documents.has('customers/customer-a'), false);
  assert.equal(
    state.documents.get(`customerSyncOperations/${data.operationId}`).status,
    'review_pending',
  );
});

test('cross-branch duplicate response leaks no target identifiers or PII', async () => {
  const state = fakeCustomerSyncFirestore({
    'users/staff-a': profile(staffA),
    'customers/foreign-secret': {
      name: 'Secret Customer', phone: '020 5555 1234', branchId: '050', recordState: 'active',
    },
    [phoneIndexPath()]: {
      schemaVersion: 1,
      normalizationVersion: 1,
      customerRefs: [indexedCustomer('foreign-secret', '050')],
    },
  });
  const first = await prepareCustomerSyncOperation(state.services, staffA, makeData());
  const retry = await prepareCustomerSyncOperation(state.services, staffA, makeData());

  assert.deepEqual(first, { status: 'duplicate-other-branch' });
  assert.deepEqual(retry, { status: 'review-pending' });
  const serialized = JSON.stringify([first, retry]);
  for (const secret of ['foreign-secret', '050', 'Secret Customer', '020 5555 1234']) {
    assert.equal(serialized.includes(secret), false);
  }
  assert.equal(state.documents.has('customers/customer-a'), false);
});

test('Admin-only review queue returns the minimum decision context', async () => {
  const state = fakeCustomerSyncFirestore({
    'users/staff-a': profile(staffA),
    'users/admin-a': profile(admin),
    [phoneIndexPath()]: {
      schemaVersion: 1,
      normalizationVersion: 1,
      customerRefs: [indexedCustomer('foreign-secret', '050')],
    },
  });
  const data = makeData();
  await prepareCustomerSyncOperation(state.services, staffA, data);

  await assert.rejects(
    () => getCustomerSyncReviewQueueOperation(state.services, staffA, {}),
    (error) => error.code === 'permission-denied',
  );
  const { reviews } = await getCustomerSyncReviewQueueOperation(state.services, admin, {});
  assert.equal(reviews.length, 1);
  assert.deepEqual(reviews[0], {
    operationId: data.operationId,
    proposedCustomerId: 'customer-a',
    proposedBranchId: '020',
    proposedName: 'ຮ້ານ A',
    proposedPhone: '020 5555 1234',
    conflicts: [indexedCustomer('foreign-secret', '050')],
  });
});

test('Admin rejection requires a reason and leaves all Customers unchanged', async () => {
  const initialForeign = {
    name: 'Secret Customer', phone: '020 5555 1234', branchId: '050', recordState: 'active',
  };
  const state = fakeCustomerSyncFirestore({
    'users/staff-a': profile(staffA),
    'users/admin-a': profile(admin),
    'customers/foreign-secret': initialForeign,
    [phoneIndexPath()]: {
      schemaVersion: 1,
      normalizationVersion: 1,
      customerRefs: [indexedCustomer('foreign-secret', '050')],
    },
  });
  const data = makeData();
  await prepareCustomerSyncOperation(state.services, staffA, data);
  await assert.rejects(
    () => resolveCustomerSyncConflictOperation(state.services, admin, {
      operationId: data.operationId, decision: 'reject', reason: ' ',
    }),
    (error) => error.code === 'invalid-argument',
  );
  const result = await resolveCustomerSyncConflictOperation(state.services, admin, {
    operationId: data.operationId, decision: 'reject', reason: 'Duplicate account confirmed',
  });
  assert.deepEqual(result, { operationId: data.operationId, status: 'rejected' });
  assert.deepEqual(state.documents.get('customers/foreign-secret'), initialForeign);
  assert.equal(state.documents.has('customers/customer-a'), false);
  const operation = state.documents.get(`customerSyncOperations/${data.operationId}`);
  assert.equal(operation.status, 'review_rejected');
  assert.equal(operation.reviewedBy, 'admin-a');
  assert.equal(operation.reviewReason, 'Duplicate account confirmed');
  assert.ok(operation.reviewedAt);
  assert.deepEqual(
    await prepareCustomerSyncOperation(state.services, staffA, data),
    { status: 'review-rejected' },
  );
});

test('Admin approval is audited and lets only the original owner resume creation', async () => {
  const initialForeign = {
    name: 'Secret Customer', phone: '020 5555 1234', branchId: '050', recordState: 'active',
  };
  const state = fakeCustomerSyncFirestore({
    'users/staff-a': profile(staffA),
    'users/admin-a': profile(admin),
    'customers/foreign-secret': initialForeign,
    [phoneIndexPath()]: {
      schemaVersion: 1,
      normalizationVersion: 1,
      customerRefs: [indexedCustomer('foreign-secret', '050')],
    },
  });
  const data = makeData();
  await prepareCustomerSyncOperation(state.services, staffA, data);
  const decision = await resolveCustomerSyncConflictOperation(state.services, admin, {
    operationId: data.operationId, decision: 'approve', reason: 'Verified separate customer',
  });
  assert.deepEqual(decision, { operationId: data.operationId, status: 'approved' });

  const prepared = await prepareCustomerSyncOperation(state.services, staffA, data);
  assert.equal(prepared.status, 'prepared');
  assert.equal(state.documents.get('customers/customer-a').createdBy, 'staff-a');
  assert.deepEqual(state.documents.get('customers/foreign-secret'), initialForeign);
  assert.deepEqual(state.documents.get(phoneIndexPath()).customerRefs, [
    indexedCustomer('foreign-secret', '050'),
    indexedCustomer('customer-a', '020'),
  ]);
  const operation = state.documents.get(`customerSyncOperations/${data.operationId}`);
  assert.equal(operation.reviewedBy, 'admin-a');
  assert.equal(operation.reviewReason, 'Verified separate customer');
  assert.equal(operation.duplicateDecision.decision, 'admin_approved');
});

test('Admin approval is re-reviewed if the conflict set changes before owner retry', async () => {
  const reviewed = indexedCustomer('foreign-one', '050');
  const state = fakeCustomerSyncFirestore({
    'users/staff-a': profile(staffA),
    'users/admin-a': profile(admin),
    [phoneIndexPath()]: {
      schemaVersion: 1, normalizationVersion: 1, customerRefs: [reviewed],
    },
  });
  const data = makeData();
  await prepareCustomerSyncOperation(state.services, staffA, data);
  await resolveCustomerSyncConflictOperation(state.services, admin, {
    operationId: data.operationId, decision: 'approve', reason: 'First conflict reviewed',
  });
  state.documents.set(phoneIndexPath(), {
    schemaVersion: 1,
    normalizationVersion: 1,
    customerRefs: [reviewed, indexedCustomer('foreign-two', '140')],
  });

  assert.deepEqual(
    await prepareCustomerSyncOperation(state.services, staffA, data),
    { status: 'duplicate-other-branch' },
  );
  assert.equal(state.documents.has('customers/customer-a'), false);
  const operation = state.documents.get(`customerSyncOperations/${data.operationId}`);
  assert.equal(operation.status, 'review_pending');
  assert.equal(operation.reviewHistory.length, 1);
  assert.equal(operation.reviewHistory[0].reviewedBy, 'admin-a');
  assert.equal(operation.conflictRefs.length, 2);
});
