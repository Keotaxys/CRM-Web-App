import { httpsCallable } from 'firebase/functions';

import { functions } from '../firebase/config';

const RETRYABLE_CODES = new Set(['internal', 'unavailable']);
const NON_RETRYABLE_CODES = new Set([
  'already-exists',
  'failed-precondition',
  'invalid-argument',
  'permission-denied',
  'unauthenticated',
]);
const REVIEW_STATUSES = new Set([
  'duplicate-same-branch',
  'duplicate-other-branch',
  'review-pending',
  'review-rejected',
]);

export class CustomerSyncClientError extends Error {
  constructor(code, retryable) {
    super(`Customer sync request failed (${code})`);
    this.name = 'CustomerSyncClientError';
    this.code = code;
    this.retryable = retryable;
  }
}

function safeError(error) {
  const rawCode = typeof error?.code === 'string'
    ? error.code.replace(/^functions\//u, '')
    : '';
  if (RETRYABLE_CODES.has(rawCode)) return new CustomerSyncClientError(rawCode, true);
  if (NON_RETRYABLE_CODES.has(rawCode)) return new CustomerSyncClientError(rawCode, false);
  return new CustomerSyncClientError('unavailable', true);
}

function safeResult(data) {
  if (!REVIEW_STATUSES.has(data?.status)) return data;
  return {
    status: 'needs_review',
    reason: data.status,
    ...(data.status === 'duplicate-same-branch' && data.existingCustomerId
      ? { existingCustomerId: data.existingCustomerId }
      : {}),
  };
}

async function call(name, request) {
  try {
    const response = await httpsCallable(functions, name)(request);
    return safeResult(response.data);
  } catch (error) {
    throw safeError(error);
  }
}

export function prepareCustomerSync(request) {
  return call('prepareCustomerSync', request);
}

export function finalizeCustomerSync(request) {
  return call('finalizeCustomerSync', request);
}

export function getCustomerSyncReviewQueue() {
  return call('getCustomerSyncReviewQueue', {});
}

export function resolveCustomerSyncConflict(request) {
  return call('resolveCustomerSyncConflict', request);
}
