import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  CustomerSyncError,
  canonicalCustomerSyncPayload,
  customerCreateFields,
  customerSyncPayloadDigest,
  expectedManagedImages,
  normalizeLaosPhone,
  phoneKeyFor,
  validatePrepareCustomerSyncInput,
} from '../src/customerSyncDomain.js';

const fixtures = JSON.parse(readFileSync(
  new URL('../../tests/fixtures/customer-sync-payloads.json', import.meta.url),
  'utf8',
));

const operationId = '11111111-1111-4111-8111-111111111111';
const customerId = 'customer-a';
const checksum = 'a'.repeat(64);
const staffActor = Object.freeze({
  uid: 'staff-020',
  role: 'staff',
  branchId: '020',
  accountStatus: 'approved',
});

function prepareData(overrides = {}) {
  const values = {
    name: ' ຮ້ານ A ',
    phone: '020 5555 1234',
    address: ' Vientiane ',
    status: 'ໃໝ່',
    priority: 'VIP',
    branchId: '020',
    note: '',
    gps: '',
    location: null,
    birthDate: '15-09-1990',
    ...(overrides.values ?? {}),
  };
  const expectedImages = overrides.expectedImages ?? {
    customerPhoto: null,
    placePhoto: null,
  };
  const data = {
    operationId,
    customerId,
    values,
    expectedImages,
    ...overrides,
  };
  data.values = values;
  data.expectedImages = expectedImages;
  data.payloadDigest = overrides.payloadDigest ?? customerSyncPayloadDigest(
    canonicalCustomerSyncPayload({ customerId: data.customerId, values, expectedImages }),
  );
  return data;
}

test('normalizes supported Laos phone representations conservatively', () => {
  for (const raw of [
    '020 5555 1234',
    '+856 20 5555 1234',
    '00856-20-5555-1234',
    '020.5555.1234',
    '020 (5555) 1234',
  ]) {
    assert.equal(normalizeLaosPhone(raw).canonicalPhone, '8562055551234');
  }
  assert.equal(normalizeLaosPhone(' 020   5555 1234 ').displayPhone, '020 5555 1234');
});

test('rejects ambiguous, unsupported or malformed phone representations', () => {
  for (const raw of [
    '020 CALL NOW',
    '020 5555 1234 ext 2',
    '2055551234',
    '+66 20 5555 1234',
    '+856 020 123 456',
    '00855 20 1234',
    '++856 20 5555 1234',
    '020+55551234',
    '0201234',
    '02012345678901',
  ]) {
    assert.throws(() => normalizeLaosPhone(raw), (error) => (
      error instanceof CustomerSyncError && error.code === 'invalid-argument'
    ));
  }
});

test('phone keys are deterministic SHA-256 values without raw phone data', () => {
  assert.equal(
    phoneKeyFor('8562055551234'),
    '9bacd66541cc59ff00a17261203fbc30749407b919a7e0ca226783aa5e53d31d',
  );
  assert.equal(phoneKeyFor('8562055551234').includes('8562055551234'), false);
});

test('server canonical payloads and digests exactly match shared client vectors', () => {
  for (const fixture of fixtures) {
    const canonical = canonicalCustomerSyncPayload(fixture.input);
    assert.deepEqual(canonical, fixture.canonical, fixture.name);
    assert.equal(customerSyncPayloadDigest(canonical), fixture.digest, fixture.name);
  }
});

test('CustomerSyncError exposes only Firebase callable error codes', () => {
  assert.equal(new CustomerSyncError('unavailable', 'Retry later').code, 'unavailable');
  assert.equal(new CustomerSyncError('made-up-code', 'No').code, 'internal');
  assert.equal(new CustomerSyncError('invalid-argument', 'Bad input').message, 'Bad input');
});

test('validates zero, one and two deterministic managed-image slots', () => {
  assert.deepEqual(expectedManagedImages(customerId, {}), {
    customerPhoto: null,
    placePhoto: null,
  });

  const customerPhoto = {
    path: `customers/${customerId}/customer-photo`,
    type: 'image/jpeg',
    size: 123456,
    checksum,
  };
  const placePhoto = {
    path: `customers/${customerId}/place-photo`,
    type: 'image/webp',
    size: 234567,
    checksum: 'b'.repeat(64),
  };
  assert.deepEqual(expectedManagedImages(customerId, { customerPhoto }), {
    customerPhoto,
    placePhoto: null,
  });
  assert.deepEqual(expectedManagedImages(customerId, { customerPhoto, placePhoto }), {
    customerPhoto,
    placePhoto,
  });
});

test('rejects unsafe image manifests without weakening Storage constraints', () => {
  const base = {
    path: `customers/${customerId}/customer-photo`,
    type: 'image/jpeg',
    size: 100,
    checksum,
  };
  for (const image of [
    { ...base, path: 'customers/other/customer-photo' },
    { ...base, type: 'application/pdf' },
    { ...base, size: 0 },
    { ...base, size: 5_000_001 },
    { ...base, checksum: 'not-a-digest' },
    { ...base, downloadUrl: 'https://example.test/private' },
  ]) {
    assert.throws(
      () => expectedManagedImages(customerId, { customerPhoto: image }),
      (error) => error instanceof CustomerSyncError && error.code === 'invalid-argument',
    );
  }
});

test('validates Staff input and derives the authoritative branch from the actor', () => {
  const validated = validatePrepareCustomerSyncInput(prepareData(), staffActor);
  assert.equal(validated.operationId, operationId);
  assert.equal(validated.customerId, customerId);
  assert.equal(validated.branchId, '020');
  assert.equal(validated.values.name, 'ຮ້ານ A');
  assert.equal(validated.values.address, 'Vientiane');
  assert.equal(validated.canonicalPhone, '8562055551234');
  assert.equal(validated.phoneKey, phoneKeyFor('8562055551234'));
});

test('validates Branch Manager and Admin branch selection without branch spoofing', () => {
  const manager = { ...staffActor, uid: 'manager-050', role: 'branch_manager', branchId: '050' };
  const managerResult = validatePrepareCustomerSyncInput(
    prepareData({ values: { branchId: '050' } }),
    manager,
  );
  assert.equal(managerResult.branchId, '050');

  const admin = { uid: 'admin-1', role: 'admin', branchId: null, accountStatus: 'approved' };
  const adminResult = validatePrepareCustomerSyncInput(
    prepareData({ values: { branchId: '140' } }),
    admin,
  );
  assert.equal(adminResult.branchId, '140');

  assert.throws(
    () => validatePrepareCustomerSyncInput(prepareData({ values: { branchId: '050' } }), staffActor),
    (error) => error instanceof CustomerSyncError && error.code === 'permission-denied',
  );
  assert.throws(
    () => validatePrepareCustomerSyncInput(prepareData({ values: { branchId: '999' } }), admin),
    (error) => error instanceof CustomerSyncError && error.code === 'invalid-argument',
  );
});

test('rejects unapproved actors and unsupported trusted roles', () => {
  assert.throws(
    () => validatePrepareCustomerSyncInput(prepareData(), { ...staffActor, accountStatus: 'disabled' }),
    (error) => error instanceof CustomerSyncError && error.code === 'permission-denied',
  );
  assert.throws(
    () => validatePrepareCustomerSyncInput(prepareData(), { ...staffActor, role: 'auditor' }),
    (error) => error instanceof CustomerSyncError && error.code === 'permission-denied',
  );
});

test('rejects invalid IDs, digest mismatches and protected customer fields', () => {
  for (const data of [
    prepareData({ operationId: '../operation' }),
    prepareData({ customerId: '../customer' }),
    prepareData({ payloadDigest: '0'.repeat(64) }),
    prepareData({ values: { createdBy: 'attacker' } }),
  ]) {
    assert.throws(
      () => validatePrepareCustomerSyncInput(data, staffActor),
      (error) => error instanceof CustomerSyncError && error.code === 'invalid-argument',
    );
  }
});

test('rejects invalid customer status, priority and birth date', () => {
  for (const values of [
    { status: 'pending' },
    { priority: 'critical' },
    { birthDate: '1990-09-15' },
    { birthDate: '31-02-1990' },
  ]) {
    assert.throws(
      () => validatePrepareCustomerSyncInput(prepareData({ values }), staffActor),
      (error) => error instanceof CustomerSyncError && error.code === 'invalid-argument',
    );
  }
  assert.equal(
    validatePrepareCustomerSyncInput(prepareData({ values: { birthDate: null } }), staffActor)
      .values.birthDate,
    null,
  );
});

test('validated image metadata is bound into the payload digest', () => {
  const image = {
    path: `customers/${customerId}/customer-photo`,
    type: 'image/jpeg',
    size: 123,
    checksum,
  };
  const data = prepareData({ expectedImages: { customerPhoto: image, placePhoto: null } });
  assert.equal(
    validatePrepareCustomerSyncInput(data, staffActor).expectedImages.customerPhoto.checksum,
    checksum,
  );
  assert.throws(
    () => validatePrepareCustomerSyncInput({
      ...data,
      expectedImages: {
        ...data.expectedImages,
        customerPhoto: { ...image, size: 124 },
      },
    }, staffActor),
    (error) => error instanceof CustomerSyncError && error.code === 'invalid-argument',
  );
});

test('builds the existing Customer document contract from trusted server state', () => {
  const validated = validatePrepareCustomerSyncInput(prepareData(), staffActor);
  const serverTimestamp = Object.freeze({ serverTimestamp: true });
  const fields = customerCreateFields(validated, staffActor, {
    serverTimestamp: () => serverTimestamp,
  });

  assert.deepEqual(fields, {
    name: 'ຮ້ານ A',
    phone: '020 5555 1234',
    address: 'Vientiane',
    status: 'ໃໝ່',
    priority: 'VIP',
    branchId: '020',
    branch: '020 - ສາຂາ ຄຳມ່ວນ',
    note: '',
    gps: '',
    location: null,
    birthDate: '15-09-1990',
    imageUrl: '',
    placeImageUrl: '',
    imageStoragePath: null,
    placeImageStoragePath: null,
    statusTimestamps: { 'ໃໝ່': serverTimestamp },
    recordState: 'active',
    createdBy: 'staff-020',
    createdAt: serverTimestamp,
    updatedBy: 'staff-020',
    updatedAt: serverTimestamp,
    archivedBy: null,
    archivedAt: null,
    deletedBy: null,
    deletedAt: null,
  });
});
