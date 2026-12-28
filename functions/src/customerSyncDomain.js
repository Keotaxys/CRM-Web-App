import { createHash } from 'node:crypto';

import { branchLabel } from './validators.js';
import { normalizeCategory } from './customerCategory.js';

const CALLABLE_ERROR_CODES = new Set([
  'already-exists',
  'failed-precondition',
  'internal',
  'invalid-argument',
  'permission-denied',
  'unauthenticated',
  'unavailable',
]);
const CUSTOMER_STATUSES = new Set([
  'ໃໝ່',
  'ຕິດຕາມຕໍ່',
  'ດຳເນີນການແລ້ວ',
  'ຈັດສົ່ງແລ້ວ',
]);
const PRIORITIES = new Set(['ທົ່ວໄປ', 'ດ່ວນ', 'VIP']);
const ACTOR_ROLES = new Set(['admin', 'branch_manager', 'staff']);
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const IMAGE_SLOTS = Object.freeze({
  customerPhoto: 'customer-photo',
  placePhoto: 'place-photo',
});
const ALLOWED_VALUE_FIELDS = new Set([
  'name',
  'phone',
  'address',
  'status',
  'priority',
  'branchId',
  'note',
  'gps',
  'location',
  'birthDate',
  'category',
]);
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u;
const OPERATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SHA_256_PATTERN = /^[a-f0-9]{64}$/u;
const MAX_IMAGE_BYTES = 5_000_000;

export class CustomerSyncError extends Error {
  constructor(code, message = 'Customer sync failed') {
    super(message);
    this.name = 'CustomerSyncError';
    this.code = CALLABLE_ERROR_CODES.has(code) ? code : 'internal';
  }
}

function invalid(message) {
  throw new CustomerSyncError('invalid-argument', message);
}

function permissionDenied(message = 'Customer sync is not permitted') {
  throw new CustomerSyncError('permission-denied', message);
}

function isPlainObject(value) {
  return Boolean(value)
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;
}

function cloneAndSort(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalid('Canonical payload numbers must be finite');
    return value;
  }
  if (Array.isArray(value)) return value.map(cloneAndSort);
  if (!isPlainObject(value)) invalid('Canonical payload values must be plain JSON values');

  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => [key, cloneAndSort(value[key])]),
  );
}

function assertOnlyKeys(value, allowed, label) {
  if (!isPlainObject(value)) invalid(`${label} must be an object`);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    invalid(`${label} contains unsupported fields`);
  }
}

function requiredTrimmedString(value, label, maxLength = 500) {
  if (typeof value !== 'string') invalid(`${label} must be a string`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) invalid(`${label} is invalid`);
  return trimmed;
}

function optionalTrimmedString(value, label, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') invalid(`${label} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) invalid(`${label} is too long`);
  return trimmed;
}

function assertSafeId(value, label) {
  if (typeof value !== 'string' || !SAFE_ID_PATTERN.test(value)) invalid(`${label} is invalid`);
  return value;
}

function assertKnownBranch(branchId) {
  if (typeof branchId !== 'string') invalid('A known target branch is required');
  try {
    branchLabel(branchId);
  } catch {
    invalid('A known target branch is required');
  }
  return branchId;
}

function normalizeBirthDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{2}-\d{2}-\d{4}$/u.test(value)) {
    invalid('Birth date must use DD-MM-YYYY');
  }
  const [day, month, year] = value.split('-').map(Number);
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (
    year < 1900
    || candidate.getUTCFullYear() !== year
    || candidate.getUTCMonth() !== month - 1
    || candidate.getUTCDate() !== day
  ) {
    invalid('Birth date is invalid');
  }
  const today = new Date();
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  if (candidate.getTime() > todayUtc) invalid('Birth date cannot be in the future');
  return value;
}

function normalizeLocation(value) {
  if (value === undefined || value === null) return null;
  if (!isPlainObject(value)) invalid('Location must be a plain object');
  const allowedKeys = new Set(['latitude', 'longitude']);
  assertOnlyKeys(value, allowedKeys, 'Location');
  if (
    !Number.isFinite(value.latitude)
    || !Number.isFinite(value.longitude)
    || value.latitude < -90
    || value.latitude > 90
    || value.longitude < -180
    || value.longitude > 180
  ) {
    invalid('Location coordinates are invalid');
  }
  return { latitude: value.latitude, longitude: value.longitude };
}

export function normalizeLaosPhone(raw) {
  if (typeof raw !== 'string') invalid('Phone number is invalid');
  const displayPhone = raw.trim().replace(/\s+/gu, ' ');
  if (!displayPhone || !/^(?:\+?[0-9\s().-]+)$/u.test(displayPhone)) {
    invalid('Phone number is invalid');
  }

  const compact = displayPhone.replace(/[\s().-]/gu, '');
  if ((compact.match(/\+/gu) ?? []).length > 1 || (compact.includes('+') && !compact.startsWith('+'))) {
    invalid('Phone number is invalid');
  }

  let canonicalPhone;
  if (compact.startsWith('+856')) {
    const national = compact.slice(4);
    if (national.startsWith('0')) invalid('Phone number has a duplicated trunk prefix');
    canonicalPhone = `856${national}`;
  } else if (compact.startsWith('00856')) {
    const national = compact.slice(5);
    if (national.startsWith('0')) invalid('Phone number has a duplicated trunk prefix');
    canonicalPhone = `856${national}`;
  } else if (compact.startsWith('00')) {
    invalid('Phone country code is unsupported');
  } else if (compact.startsWith('0')) {
    canonicalPhone = `856${compact.slice(1)}`;
  } else {
    invalid('Phone number prefix is ambiguous');
  }

  if (!/^856\d+$/u.test(canonicalPhone)) invalid('Phone number is invalid');
  const nationalLength = canonicalPhone.length - 3;
  if (nationalLength < 8 || nationalLength > 10) invalid('Phone number length is invalid');

  return { displayPhone, canonicalPhone };
}

export function phoneKeyFor(canonicalPhone) {
  if (typeof canonicalPhone !== 'string' || !/^856\d{8,10}$/u.test(canonicalPhone)) {
    invalid('Canonical phone number is invalid');
  }
  return createHash('sha256').update(canonicalPhone, 'utf8').digest('hex');
}

export function canonicalCustomerSyncPayload({ customerId, values, expectedImages } = {}) {
  if (typeof customerId !== 'string' || !customerId.trim()) invalid('Customer ID is required');
  if (!isPlainObject(values)) invalid('Customer values must be an object');

  return cloneAndSort({
    schemaVersion: 1,
    customerId,
    values,
    expectedImages: {
      customerPhoto: expectedImages?.customerPhoto ?? null,
      placePhoto: expectedImages?.placePhoto ?? null,
    },
  });
}

export function customerSyncPayloadDigest(payload) {
  return createHash('sha256')
    .update(JSON.stringify(cloneAndSort(payload)), 'utf8')
    .digest('hex');
}

function validateImage(customerId, slot, image) {
  if (image === undefined || image === null) return null;
  assertOnlyKeys(image, new Set(['path', 'type', 'size', 'checksum']), `${slot} image`);

  const expectedPath = `customers/${customerId}/${IMAGE_SLOTS[slot]}`;
  if (image.path !== expectedPath) invalid(`${slot} path is invalid`);
  if (!IMAGE_TYPES.has(image.type)) invalid(`${slot} content type is invalid`);
  if (!Number.isInteger(image.size) || image.size < 1 || image.size > MAX_IMAGE_BYTES) {
    invalid(`${slot} size is invalid`);
  }
  if (typeof image.checksum !== 'string' || !SHA_256_PATTERN.test(image.checksum)) {
    invalid(`${slot} checksum is invalid`);
  }

  return {
    path: image.path,
    type: image.type,
    size: image.size,
    checksum: image.checksum,
  };
}

export function expectedManagedImages(customerId, imageManifest = {}) {
  assertSafeId(customerId, 'Customer ID');
  assertOnlyKeys(imageManifest, new Set(Object.keys(IMAGE_SLOTS)), 'Image manifest');
  return {
    customerPhoto: validateImage(customerId, 'customerPhoto', imageManifest.customerPhoto),
    placePhoto: validateImage(customerId, 'placePhoto', imageManifest.placePhoto),
  };
}

function validateActor(actor) {
  if (!isPlainObject(actor) || actor.accountStatus !== 'approved' || !ACTOR_ROLES.has(actor.role)) {
    permissionDenied();
  }
  if (typeof actor.uid !== 'string' || !SAFE_ID_PATTERN.test(actor.uid)) permissionDenied();
  if (actor.role !== 'admin') {
    try {
      assertKnownBranch(actor.branchId);
    } catch {
      permissionDenied();
    }
  }
}

function normalizedCustomerValues(values, branchId, phone) {
  let category;
  try {
    category = normalizeCategory(values.category);
  } catch {
    invalid('Customer category is invalid');
  }
  return {
    ...(category && { category }),
    name: requiredTrimmedString(values.name, 'Customer name', 200),
    phone: phone.displayPhone,
    address: optionalTrimmedString(values.address, 'Customer address', 1000),
    status: values.status,
    priority: values.priority,
    branchId,
    note: optionalTrimmedString(values.note, 'Customer note', 5000),
    gps: optionalTrimmedString(values.gps, 'Customer map link', 2000),
    location: normalizeLocation(values.location),
    birthDate: normalizeBirthDate(values.birthDate),
  };
}

export function validatePrepareCustomerSyncInput(data, actor) {
  validateActor(actor);
  if (!isPlainObject(data)) invalid('Customer sync payload is required');
  if (!OPERATION_ID_PATTERN.test(data.operationId ?? '')) invalid('Operation ID is invalid');
  const validatedCustomerId = assertSafeId(data.customerId, 'Customer ID');
  assertOnlyKeys(data.values, ALLOWED_VALUE_FIELDS, 'Customer values');

  if (!CUSTOMER_STATUSES.has(data.values.status)) invalid('Customer status is invalid');
  if (!PRIORITIES.has(data.values.priority)) invalid('Customer priority is invalid');

  const requestedBranchId = assertKnownBranch(data.values.branchId);
  let branchId = requestedBranchId;
  if (actor.role !== 'admin') {
    if (requestedBranchId !== actor.branchId) permissionDenied('Customer branch does not match the actor branch');
    branchId = actor.branchId;
  }

  const phone = normalizeLaosPhone(data.values.phone);
  const images = expectedManagedImages(validatedCustomerId, data.expectedImages ?? {});
  const canonicalPayload = canonicalCustomerSyncPayload({
    customerId: validatedCustomerId,
    values: data.values,
    expectedImages: images,
  });
  if (typeof data.payloadDigest !== 'string' || !SHA_256_PATTERN.test(data.payloadDigest)) {
    invalid('Payload digest is invalid');
  }
  const computedDigest = customerSyncPayloadDigest(canonicalPayload);
  if (computedDigest !== data.payloadDigest) invalid('Payload digest does not match the request');

  return {
    operationId: data.operationId,
    customerId: validatedCustomerId,
    ownerUid: actor.uid,
    branchId,
    values: normalizedCustomerValues(data.values, branchId, phone),
    canonicalPhone: phone.canonicalPhone,
    phoneKey: phoneKeyFor(phone.canonicalPhone),
    expectedImages: images,
    canonicalPayload,
    payloadDigest: data.payloadDigest,
  };
}

export function customerCreateFields(validated, actor, FieldValue) {
  if (!validated || !actor || typeof FieldValue?.serverTimestamp !== 'function') {
    throw new CustomerSyncError('internal', 'Customer sync server dependencies are invalid');
  }
  const timestamp = FieldValue.serverTimestamp();
  const { values } = validated;
  return {
    name: values.name,
    phone: values.phone,
    address: values.address,
    status: values.status,
    priority: values.priority,
    branchId: validated.branchId,
    ...(values.category && { category: values.category }),
    branch: branchLabel(validated.branchId),
    note: values.note,
    gps: values.gps,
    location: values.location,
    birthDate: values.birthDate,
    imageUrl: '',
    placeImageUrl: '',
    imageStoragePath: null,
    placeImageStoragePath: null,
    statusTimestamps: { [values.status]: timestamp },
    recordState: 'active',
    createdBy: actor.uid,
    createdAt: timestamp,
    updatedBy: actor.uid,
    updatedAt: timestamp,
    archivedBy: null,
    archivedAt: null,
    deletedBy: null,
    deletedAt: null,
  };
}
