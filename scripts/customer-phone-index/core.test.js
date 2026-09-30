import { describe, expect, it } from 'vitest';

import { normalizeLaosPhone, phoneKeyFor } from '../../functions/src/customerSyncDomain.js';
import {
  analyzeCustomerPhoneIndex,
  digestPhoneIndexPlan,
  phoneIndexWrites,
} from './core.mjs';

function customer(id, phone, branchId = '020', recordState = 'active') {
  return { id, phone, branchId, recordState, name: `secret-${id}`, address: `address-${id}` };
}

function expectedIndex(customers) {
  const canonical = normalizeLaosPhone(customers[0].phone).canonicalPhone;
  return {
    id: phoneKeyFor(canonical),
    schemaVersion: 1,
    normalizationVersion: 1,
    customerRefs: customers.map(({ id, branchId, recordState }) => ({
      customerId: id, branchId, recordState,
    })),
    updatedAt: 'ignored-server-timestamp',
  };
}

describe('customer phone-index plan', () => {
  it('classifies unique, same-branch and cross-branch phone arrays deterministically', () => {
    const customers = [
      customer('unique-secret', '020 5555 1111'),
      customer('same-one-secret', '020 5555 2222'),
      customer('same-two-secret', '+856 20 5555 2222'),
      customer('cross-one-secret', '020 5555 3333', '020'),
      customer('cross-two-secret', '00856 20 5555 3333', '050'),
    ];
    const plan = analyzeCustomerPhoneIndex(customers);

    expect(plan.summary).toEqual({
      customers: 5, indexes: 3, creates: 3, updates: 0, noops: 0,
      unique: 1, sameBranchDuplicates: 1, crossBranchDuplicates: 1, blocking: 0,
    });
    expect(plan.indexes.map(({ duplicateScope }) => duplicateScope).sort()).toEqual([
      'cross_branch', 'same_branch', 'unique',
    ]);
    const serialized = JSON.stringify(plan);
    for (const value of customers.flatMap(({ id, phone, name, address }) => [id, phone, name, address])) {
      expect(serialized).not.toContain(value);
    }
    expect(serialized).not.toContain('customerWrites');
  });

  it('keeps plan and digest stable regardless of Customer or index input order', () => {
    const customers = [
      customer('customer-b-secret', '020 5555 4444', '050'),
      customer('customer-a-secret', '020 5555 4444', '020'),
      customer('customer-c-secret', '020 5555 5555', '020'),
    ];
    const indexes = [expectedIndex([customers[2]]), expectedIndex(customers.slice(0, 2))];
    const first = analyzeCustomerPhoneIndex(customers, indexes);
    const second = analyzeCustomerPhoneIndex([...customers].reverse(), [...indexes].reverse());

    expect(second).toEqual(first);
    expect(digestPhoneIndexPlan(second)).toBe(digestPhoneIndexPlan(first));
  });

  it('treats matching indexes as no-op and stale indexes as updates', () => {
    const matchingCustomers = [customer('match-secret', '020 5555 6666')];
    const staleCustomers = [customer('stale-secret', '020 5555 7777', '050')];
    const matching = expectedIndex(matchingCustomers);
    const stale = { ...expectedIndex(staleCustomers), customerRefs: [] };
    const plan = analyzeCustomerPhoneIndex(
      [...matchingCustomers, ...staleCustomers],
      [stale, matching],
    );

    expect(plan.indexes.map(({ action }) => action).sort()).toEqual(['noop', 'update']);
    expect(plan.summary).toMatchObject({ creates: 0, updates: 1, noops: 1 });
    expect(phoneIndexWrites([...matchingCustomers, ...staleCustomers], plan)).toEqual([
      {
        phoneKey: stale.id,
        value: {
          schemaVersion: 1,
          normalizationVersion: 1,
          customerRefs: [{ customerId: 'stale-secret', branchId: '050', recordState: 'active' }],
        },
      },
    ]);
  });

  it('reports missing and ambiguous phones as blockers without Customer mutations', () => {
    const plan = analyzeCustomerPhoneIndex([
      customer('missing-phone-secret', ''),
      customer('ambiguous-phone-secret', '5555 8888'),
    ]);

    expect(plan.summary.blocking).toBe(2);
    expect(plan.blockingRecords.map(({ result }) => result).sort()).toEqual([
      'ambiguous_phone', 'missing_phone',
    ]);
    expect(JSON.stringify(plan)).not.toContain('missing-phone-secret');
    expect(JSON.stringify(plan)).not.toContain('5555 8888');
    expect(phoneIndexWrites([], plan)).toEqual([]);
  });
});
