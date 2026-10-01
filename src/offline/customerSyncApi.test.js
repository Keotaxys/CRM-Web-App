import { beforeEach, describe, expect, it, vi } from 'vitest';

const firebaseMocks = vi.hoisted(() => ({
  httpsCallable: vi.fn(),
  functions: { region: 'asia-southeast1' },
}));

vi.mock('firebase/functions', () => ({ httpsCallable: firebaseMocks.httpsCallable }));
vi.mock('../firebase/config', () => ({ functions: firebaseMocks.functions }));

import {
  finalizeCustomerSync,
  getCustomerSyncReviewQueue,
  prepareCustomerSync,
  resolveCustomerSyncConflict,
} from './customerSyncApi.js';

describe('customer sync callable API', () => {
  beforeEach(() => vi.clearAllMocks());

  it('uses the exact callable names and request shapes', async () => {
    const calls = [];
    firebaseMocks.httpsCallable.mockImplementation((_functions, name) => async (request) => {
      calls.push({ name, request });
      return { data: { status: name === 'finalizeCustomerSync' ? 'complete' : 'prepared' } };
    });
    const prepareRequest = { operationId: 'op', customerId: 'c', values: {}, expectedImages: {}, payloadDigest: 'a'.repeat(64) };
    const finalizeRequest = { operationId: 'op', customerId: 'c', payloadDigest: 'a'.repeat(64) };
    const resolveRequest = { operationId: 'op', decision: 'approve', reason: 'reviewed' };

    await prepareCustomerSync(prepareRequest);
    await finalizeCustomerSync(finalizeRequest);
    await getCustomerSyncReviewQueue();
    await resolveCustomerSyncConflict(resolveRequest);

    expect(calls).toEqual([
      { name: 'prepareCustomerSync', request: prepareRequest },
      { name: 'finalizeCustomerSync', request: finalizeRequest },
      { name: 'getCustomerSyncReviewQueue', request: {} },
      { name: 'resolveCustomerSyncConflict', request: resolveRequest },
    ]);
  });

  it('maps Firebase and unknown failures to non-PII retry decisions', async () => {
    firebaseMocks.httpsCallable.mockImplementation(() => async () => {
      const error = new Error('contains Private Person and 02055551234');
      error.code = 'functions/permission-denied';
      error.details = { phone: '02055551234' };
      throw error;
    });
    await expect(prepareCustomerSync({ secret: 'do-not-log' })).rejects.toMatchObject({
      code: 'permission-denied', retryable: false,
    });
    await expect(prepareCustomerSync({ secret: 'do-not-log' })).rejects.not.toThrow(/Private Person|02055551234/u);

    firebaseMocks.httpsCallable.mockImplementation(() => async () => { throw new Error('network body'); });
    await expect(prepareCustomerSync({})).rejects.toMatchObject({
      code: 'unavailable', retryable: true,
    });
  });

  it.each([
    'duplicate-same-branch', 'duplicate-other-branch', 'review-pending', 'review-rejected',
  ])('maps %s business status to needs_review without throwing', async (status) => {
    firebaseMocks.httpsCallable.mockImplementation(() => async () => ({
      data: { status, existingCustomerId: status === 'duplicate-same-branch' ? 'customer-a' : undefined },
    }));

    await expect(prepareCustomerSync({})).resolves.toEqual({
      status: 'needs_review',
      reason: status,
      ...(status === 'duplicate-same-branch' ? { existingCustomerId: 'customer-a' } : {}),
    });
  });
});
