import { createHash } from 'node:crypto';

import { normalizeLaosPhone, phoneKeyFor } from '../../functions/src/customerSyncDomain.js';

const INDEX_SCHEMA_VERSION = 1;
const NORMALIZATION_VERSION = 1;
const CUSTOMER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u;
const RECORD_STATES = new Set(['active', 'archived', 'trashed']);

function sha256(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]),
  );
}

function customerFingerprint(customer) {
  if (typeof customer?.id === 'string' && customer.id) return sha256(customer.id);
  return sha256(JSON.stringify(canonicalize({
    branchId: customer?.branchId ?? null,
    recordState: customer?.recordState ?? null,
    phoneDigest: sha256(customer?.phone ?? ''),
  })));
}

function recordStateOf(value) {
  return value === undefined || value === null ? 'active' : value;
}

function sortedActualRefs(refs) {
  return refs.map((ref) => ({
    customerId: typeof ref?.customerId === 'string' ? ref.customerId : '',
    branchId: typeof ref?.branchId === 'string' ? ref.branchId : '',
    recordState: typeof ref?.recordState === 'string' ? ref.recordState : '',
  })).sort((left, right) => (
    left.customerId.localeCompare(right.customerId)
      || left.branchId.localeCompare(right.branchId)
      || left.recordState.localeCompare(right.recordState)
  ));
}

function comparableIndex(value) {
  const data = value?.data && typeof value.data === 'object' ? value.data : value;
  return {
    schemaVersion: data?.schemaVersion,
    normalizationVersion: data?.normalizationVersion,
    customerRefs: sortedActualRefs(Array.isArray(data?.customerRefs) ? data.customerRefs : []),
  };
}

function expectedIndexValue(refs) {
  return {
    schemaVersion: INDEX_SCHEMA_VERSION,
    normalizationVersion: NORMALIZATION_VERSION,
    customerRefs: sortedActualRefs(refs),
  };
}

function sameIndex(left, right) {
  return JSON.stringify(canonicalize(comparableIndex(left)))
    === JSON.stringify(canonicalize(comparableIndex(right)));
}

function duplicateScope(refs) {
  if (refs.length === 1) return 'unique';
  return new Set(refs.map(({ branchId }) => branchId)).size === 1
    ? 'same_branch'
    : 'cross_branch';
}

function resultForScope(scope) {
  if (scope === 'unique') return 'unique';
  if (scope === 'same_branch') return 'same_branch_duplicate';
  return 'cross_branch_duplicate';
}

function existingIndexMap(indexes) {
  return new Map(indexes.map((index) => [index.id ?? index.phoneKey, index]));
}

export function analyzeCustomerPhoneIndex(customers = [], existingIndexes = []) {
  if (!Array.isArray(customers) || !Array.isArray(existingIndexes)) {
    throw new Error('Customer phone-index analysis requires Customer and index arrays');
  }
  const groups = new Map();
  const blockingRecords = [];
  const valid = [];
  const stableCustomers = customers.map((customer, index) => ({ customer, index }))
    .sort((left, right) => {
      const leftKey = left.customer?.id ?? customerFingerprint(left.customer);
      const rightKey = right.customer?.id ?? customerFingerprint(right.customer);
      return String(leftKey).localeCompare(String(rightKey));
    });

  for (const { customer } of stableCustomers) {
    const fingerprint = customerFingerprint(customer);
    const branchId = typeof customer?.branchId === 'string' ? customer.branchId : null;
    const base = { customerFingerprint: fingerprint, branchId };
    if (typeof customer?.id !== 'string' || !CUSTOMER_ID_PATTERN.test(customer.id)) {
      blockingRecords.push({ ...base, result: 'missing_customer_id' });
      continue;
    }
    if (!branchId) {
      blockingRecords.push({ ...base, result: 'missing_branch' });
      continue;
    }
    if (typeof customer.phone !== 'string' || !customer.phone.trim()) {
      blockingRecords.push({ ...base, result: 'missing_phone' });
      continue;
    }
    const recordState = recordStateOf(customer.recordState);
    if (!RECORD_STATES.has(recordState)) {
      blockingRecords.push({ ...base, result: 'invalid_record_state' });
      continue;
    }
    let canonicalPhone;
    try {
      canonicalPhone = normalizeLaosPhone(customer.phone).canonicalPhone;
    } catch {
      blockingRecords.push({ ...base, result: 'ambiguous_phone' });
      continue;
    }
    const phoneKey = phoneKeyFor(canonicalPhone);
    const ref = {
      customerId: customer.id,
      branchId,
      recordState,
    };
    if (!groups.has(phoneKey)) groups.set(phoneKey, []);
    groups.get(phoneKey).push({ ref, customerFingerprint: fingerprint });
  }

  const current = existingIndexMap(existingIndexes);
  const indexes = [];
  for (const [phoneKey, members] of [...groups.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const refs = sortedActualRefs(members.map(({ ref }) => ref));
    const scope = duplicateScope(refs);
    const expected = expectedIndexValue(refs);
    const existing = current.get(phoneKey);
    const action = !existing ? 'create' : sameIndex(existing, expected) ? 'noop' : 'update';
    const safeRefs = refs.map((ref) => ({
      customerFingerprint: sha256(ref.customerId),
      branchId: ref.branchId,
      recordState: ref.recordState,
    }));
    indexes.push({ phoneKey, action, duplicateScope: scope, customerRefs: safeRefs });
    for (const member of members) {
      valid.push({
        customerFingerprint: member.customerFingerprint,
        branchId: member.ref.branchId,
        recordState: member.ref.recordState,
        phoneKey,
        result: resultForScope(scope),
      });
    }
  }

  const records = valid.sort((left, right) => (
    left.customerFingerprint.localeCompare(right.customerFingerprint)
  ));
  blockingRecords.sort((left, right) => left.customerFingerprint.localeCompare(right.customerFingerprint));
  const summary = {
    customers: customers.length,
    indexes: indexes.length,
    creates: indexes.filter(({ action }) => action === 'create').length,
    updates: indexes.filter(({ action }) => action === 'update').length,
    noops: indexes.filter(({ action }) => action === 'noop').length,
    unique: indexes.filter(({ duplicateScope: scope }) => scope === 'unique').length,
    sameBranchDuplicates: indexes.filter(({ duplicateScope: scope }) => scope === 'same_branch').length,
    crossBranchDuplicates: indexes.filter(({ duplicateScope: scope }) => scope === 'cross_branch').length,
    blocking: blockingRecords.length,
  };
  return {
    schemaVersion: 1,
    kind: 'crm-customer-phone-index-plan',
    normalizationVersion: NORMALIZATION_VERSION,
    records,
    blockingRecords,
    indexes,
    summary,
  };
}

export function digestPhoneIndexPlan(plan) {
  const payload = {
    schemaVersion: plan?.schemaVersion,
    kind: plan?.kind,
    normalizationVersion: plan?.normalizationVersion,
    records: plan?.records,
    blockingRecords: plan?.blockingRecords,
    indexes: plan?.indexes,
    summary: plan?.summary,
  };
  return sha256(JSON.stringify(canonicalize(payload)));
}

export function phoneIndexWrites(customers, plan) {
  if (plan?.summary?.blocking !== 0) return [];
  const wanted = new Set((plan?.indexes ?? [])
    .filter(({ action }) => action !== 'noop')
    .map(({ phoneKey }) => phoneKey));
  const groups = new Map();
  for (const customer of customers) {
    if (typeof customer?.id !== 'string' || typeof customer?.branchId !== 'string') continue;
    let key;
    try {
      key = phoneKeyFor(normalizeLaosPhone(customer.phone).canonicalPhone);
    } catch {
      continue;
    }
    if (!wanted.has(key)) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({
      customerId: customer.id,
      branchId: customer.branchId,
      recordState: recordStateOf(customer.recordState),
    });
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([phoneKey, refs]) => ({ phoneKey, value: expectedIndexValue(refs) }));
}
