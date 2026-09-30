import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { CustomerSyncError } from '../src/customerSyncDomain.js';

test('index exports every customer sync operation through the shared callable wrapper', async () => {
  const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  const pairs = [
    ['prepareCustomerSync', 'prepareCustomerSyncOperation'],
    ['finalizeCustomerSync', 'finalizeCustomerSyncOperation'],
    ['getCustomerSyncReviewQueue', 'getCustomerSyncReviewQueueOperation'],
    ['resolveCustomerSyncConflict', 'resolveCustomerSyncConflictOperation'],
  ];
  for (const [exportName, operationName] of pairs) {
    assert.match(source, new RegExp(`export const ${exportName}\\s*=\\s*callable\\(${operationName}\\)`));
  }
  assert.match(source, /error instanceof CustomerSyncError/);
});

test('customer sync callable codes stay within the Firebase supported set', async () => {
  const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  const allowed = [
    'already-exists',
    'failed-precondition',
    'invalid-argument',
    'permission-denied',
    'unauthenticated',
    'unavailable',
    'internal',
  ];
  for (const code of allowed) {
    assert.equal(new CustomerSyncError(code, 'safe').code, code);
    assert.ok(source.includes(`'${code}'`) || source.includes(`"${code}"`));
  }
  assert.equal(new CustomerSyncError('duplicate-same-branch', 'bad').code, 'internal');
  assert.equal(new CustomerSyncError('review-pending', 'bad').code, 'internal');
});

test('duplicate and review outcomes remain successful statuses and logs omit request data', async () => {
  const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  for (const customStatus of [
    'duplicate-same-branch', 'duplicate-other-branch', 'review-pending', 'review-rejected',
  ]) {
    assert.ok(!source.includes(`new HttpsError('${customStatus}'`));
    assert.ok(!source.includes(`new HttpsError("${customStatus}"`));
  }
  assert.doesNotMatch(source, /console\.error\([^;]*request\.(?:data|auth)/s);
  assert.match(source, /stage/);
  assert.match(source, /code/);
});
