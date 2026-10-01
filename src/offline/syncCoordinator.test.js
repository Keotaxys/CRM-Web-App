import { describe, expect, it, vi } from 'vitest';

import { runPendingCustomerSync, syncPendingCustomer } from './syncCoordinator.js';

const baseTime = 1_800_000_000_000;

function image(slot, type = 'image/jpeg') {
  const blob = new Blob([`${slot}-bytes`], { type });
  return {
    blob,
    manifest: {
      path: `customers/customer-a/${slot === 'customerPhoto' ? 'customer-photo' : 'place-photo'}`,
      type,
      size: blob.size,
      checksum: slot === 'customerPhoto' ? 'a'.repeat(64) : 'b'.repeat(64),
    },
  };
}

function record(images = {}, overrides = {}) {
  return {
    schemaVersion: 1,
    operationId: '11111111-1111-4111-8111-111111111111',
    customerId: 'customer-a',
    ownerUid: 'user-a',
    values: { name: 'Customer A', phone: '02055551234', branchId: '020' },
    imageRefs: {
      customerPhoto: images.customerPhoto?.manifest ?? null,
      placePhoto: images.placePhoto?.manifest ?? null,
    },
    payloadDigest: 'c'.repeat(64),
    status: 'pending',
    checkpoint: 'local_saved',
    attemptCount: 0,
    lastErrorCode: null,
    createdAtLocal: baseTime,
    updatedAtLocal: baseTime,
    lastAttemptAt: null,
    ...overrides,
  };
}

function fakeRepository(initialEntries) {
  const entries = new Map(initialEntries.map(({ record: value, images }) => [value.customerId, {
    record: structuredClone(value), images,
  }]));
  const transitions = [];
  const leases = new Map();
  return {
    transitions,
    entries,
    getPendingCustomer: vi.fn(async (ownerUid, customerId) => {
      const entry = entries.get(customerId);
      return entry?.record.ownerUid === ownerUid ? entry : null;
    }),
    listPendingCustomers: vi.fn(async (ownerUid) => [...entries.values()]
      .map(({ record: value }) => value)
      .filter(({ ownerUid: owner }) => owner === ownerUid)),
    updatePendingCustomer: vi.fn(async (ownerUid, customerId, updater) => {
      const entry = entries.get(customerId);
      if (!entry || entry.record.ownerUid !== ownerUid) throw new Error('missing');
      entry.record = updater(entry.record);
      transitions.push({ status: entry.record.status, checkpoint: entry.record.checkpoint });
      return entry.record;
    }),
    discardPendingCustomer: vi.fn(async (_ownerUid, customerId) => { entries.delete(customerId); }),
    acquireSyncLease: vi.fn(async (ownerUid, operationId, { holderId, now, leaseMs }) => {
      const key = `${ownerUid}:${operationId}`;
      const existing = leases.get(key);
      if (existing && existing.expiresAt > now && existing.holderId !== holderId) return false;
      leases.set(key, { holderId, expiresAt: now + leaseMs });
      return true;
    }),
    releaseSyncLease: vi.fn(async (ownerUid, operationId, holderId) => {
      const key = `${ownerUid}:${operationId}`;
      if (leases.get(key)?.holderId === holderId) leases.delete(key);
    }),
  };
}

function api(overrides = {}) {
  return {
    prepareCustomerSync: vi.fn(async () => ({ status: 'prepared', customerId: 'customer-a' })),
    finalizeCustomerSync: vi.fn(async () => ({ status: 'complete', customerId: 'customer-a' })),
    ...overrides,
  };
}

describe('single pending Customer sync', () => {
  it.each([0, 1, 2])('completes and cleans up only after verified finalization with %i images', async (count) => {
    const customerPhoto = count > 0 ? image('customerPhoto') : null;
    const placePhoto = count > 1 ? image('placePhoto', 'image/webp') : null;
    const images = { customerPhoto, placePhoto };
    const value = record(images);
    const repository = fakeRepository([{
      record: value,
      images: { customerPhoto: customerPhoto?.blob ?? null, placePhoto: placePhoto?.blob ?? null },
    }]);
    const remote = api();
    const upload = vi.fn(async (path) => ({ path }));
    const notifyLegacy = vi.fn(async () => ({ ok: true }));

    const result = await syncPendingCustomer({
      ownerUid: 'user-a', customerId: 'customer-a', repository, api: remote, upload,
      notifyLegacy, now: baseTime + 1,
    });

    expect(result).toEqual({ status: 'complete', customerId: 'customer-a' });
    expect(remote.prepareCustomerSync).toHaveBeenCalledWith({
      operationId: value.operationId,
      customerId: value.customerId,
      values: value.values,
      expectedImages: value.imageRefs,
      payloadDigest: value.payloadDigest,
    });
    expect(remote.finalizeCustomerSync).toHaveBeenCalledWith({
      operationId: value.operationId, customerId: value.customerId, payloadDigest: value.payloadDigest,
    });
    expect(upload).toHaveBeenCalledTimes(count);
    expect(repository.transitions.map(({ checkpoint }) => checkpoint)).toEqual(expect.arrayContaining([
      'preflight_complete', 'server_prepared', 'customer_photo_verified',
      'place_photo_verified', 'finalized', 'read_back_verified', 'legacy_notified',
      'local_cleanup_complete',
    ]));
    expect(notifyLegacy).toHaveBeenCalledOnce();
    expect(notifyLegacy).toHaveBeenCalledWith('customer-a', 'created');
    expect(repository.discardPendingCustomer).toHaveBeenCalledWith('user-a', 'customer-a');
  });

  it('keeps a verified Customer complete when the non-critical legacy webhook fails', async () => {
    const repository = fakeRepository([{ record: record(), images: {} }]);
    const notifyLegacy = vi.fn(async () => { throw new Error('stub unavailable'); });

    await expect(syncPendingCustomer({
      ownerUid: 'user-a', customerId: 'customer-a', repository, api: api(),
      upload: vi.fn(), notifyLegacy, now: baseTime + 1,
    })).resolves.toEqual({ status: 'complete', customerId: 'customer-a' });

    expect(notifyLegacy).toHaveBeenCalledWith('customer-a', 'created');
    expect(repository.discardPendingCustomer).toHaveBeenCalledWith('user-a', 'customer-a');
  });

  it('stops before upload for unavailable prepare and for duplicate review', async () => {
    const unavailable = Object.assign(new Error('safe'), { code: 'unavailable', retryable: true });
    for (const remote of [
      api({ prepareCustomerSync: vi.fn(async () => { throw unavailable; }) }),
      api({ prepareCustomerSync: vi.fn(async () => ({ status: 'needs_review', reason: 'duplicate-other-branch' })) }),
    ]) {
      const repository = fakeRepository([{ record: record(), images: {} }]);
      const upload = vi.fn();
      const result = await syncPendingCustomer({
        ownerUid: 'user-a', customerId: 'customer-a', repository, api: remote, upload, now: baseTime + 1,
      });
      expect(['pending', 'needs_review']).toContain(result.status);
      expect(upload).not.toHaveBeenCalled();
      expect(repository.discardPendingCustomer).not.toHaveBeenCalled();
    }
  });

  it('retains only the same-branch existing customer id needed for an explicit override', async () => {
    const repository = fakeRepository([{ record: record(), images: {} }]);
    const remote = api({ prepareCustomerSync: vi.fn(async () => ({
      status: 'needs_review',
      reason: 'duplicate-same-branch',
      existingCustomerId: 'existing-own',
    })) });

    await expect(syncPendingCustomer({
      ownerUid: 'user-a', customerId: 'customer-a', repository, api: remote,
      upload: vi.fn(), now: baseTime + 1,
    })).resolves.toMatchObject({ status: 'needs_review', reason: 'duplicate-same-branch' });

    expect(repository.entries.get('customer-a').record).toMatchObject({
      status: 'needs_review',
      lastErrorCode: 'duplicate-same-branch',
      reviewExistingCustomerId: 'existing-own',
    });
  });

  it('resumes after the first uploaded image without uploading it twice', async () => {
    const customerPhoto = image('customerPhoto');
    const placePhoto = image('placePhoto');
    const value = record({ customerPhoto, placePhoto });
    const repository = fakeRepository([{
      record: value,
      images: { customerPhoto: customerPhoto.blob, placePhoto: placePhoto.blob },
    }]);
    const remote = api();
    const upload = vi.fn()
      .mockResolvedValueOnce({ path: customerPhoto.manifest.path })
      .mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'unavailable', retryable: true }))
      .mockResolvedValue({ path: placePhoto.manifest.path });

    await expect(syncPendingCustomer({
      ownerUid: 'user-a', customerId: 'customer-a', repository, api: remote, upload, now: baseTime + 1,
    })).resolves.toMatchObject({ status: 'partial' });
    expect(repository.entries.get('customer-a').record.checkpoint).toBe('customer_photo_verified');

    await expect(syncPendingCustomer({
      ownerUid: 'user-a', customerId: 'customer-a', repository, api: remote, upload, now: baseTime + 2,
    })).resolves.toMatchObject({ status: 'complete' });
    expect(upload.mock.calls.map(([path]) => path)).toEqual([
      customerPhoto.manifest.path, placePhoto.manifest.path, placePhoto.manifest.path,
    ]);
    expect(remote.prepareCustomerSync).toHaveBeenCalledTimes(1);
  });

  it('retries idempotent finalize after a lost complete response and preserves exact upload metadata', async () => {
    const customerPhoto = image('customerPhoto');
    const value = record({ customerPhoto });
    const repository = fakeRepository([{
      record: value, images: { customerPhoto: customerPhoto.blob, placePhoto: null },
    }]);
    const unavailable = Object.assign(new Error('offline'), { code: 'unavailable', retryable: true });
    const remote = api({
      finalizeCustomerSync: vi.fn()
        .mockRejectedValueOnce(unavailable)
        .mockResolvedValueOnce({ status: 'complete', customerId: 'customer-a' }),
    });
    const upload = vi.fn(async (path) => ({ path }));

    await syncPendingCustomer({
      ownerUid: 'user-a', customerId: 'customer-a', repository, api: remote, upload, now: baseTime + 1,
    });
    expect(repository.entries.get('customer-a').record.checkpoint).toBe('place_photo_verified');
    await syncPendingCustomer({
      ownerUid: 'user-a', customerId: 'customer-a', repository, api: remote, upload, now: baseTime + 2,
    });

    expect(remote.finalizeCustomerSync).toHaveBeenCalledTimes(2);
    expect(upload).toHaveBeenCalledWith(
      customerPhoto.manifest.path,
      customerPhoto.blob,
      { customMetadata: {
        operationId: value.operationId,
        slot: 'customerPhoto',
        clientSha256: customerPhoto.manifest.checksum,
      } },
    );
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('retries prepare with the same immutable IDs after an unavailable response', async () => {
    const value = record();
    const repository = fakeRepository([{ record: value, images: {} }]);
    const unavailable = Object.assign(new Error('response lost'), {
      code: 'unavailable', retryable: true,
    });
    const remote = api({
      prepareCustomerSync: vi.fn()
        .mockRejectedValueOnce(unavailable)
        .mockResolvedValueOnce({ status: 'prepared', customerId: 'customer-a' }),
    });

    await expect(syncPendingCustomer({
      ownerUid: 'user-a', customerId: 'customer-a', repository,
      api: remote, upload: vi.fn(), now: baseTime + 1,
    })).resolves.toMatchObject({ status: 'pending' });
    await expect(syncPendingCustomer({
      ownerUid: 'user-a', customerId: 'customer-a', repository,
      api: remote, upload: vi.fn(), now: baseTime + 2,
    })).resolves.toMatchObject({ status: 'complete' });

    expect(remote.prepareCustomerSync).toHaveBeenCalledTimes(2);
    expect(remote.prepareCustomerSync.mock.calls[1][0]).toEqual(
      remote.prepareCustomerSync.mock.calls[0][0],
    );
  });
});

describe('queue coordination and leases', () => {
  it('coalesces concurrent triggers and continues independent records', async () => {
    const first = record({}, { customerId: 'customer-a', operationId: 'op-a' });
    const second = record({}, { customerId: 'customer-b', operationId: 'op-b' });
    const repository = fakeRepository([
      { record: first, images: {} }, { record: second, images: {} },
    ]);
    let releaseFirst;
    const gate = new Promise((resolve) => { releaseFirst = resolve; });
    const remote = api({
      prepareCustomerSync: vi.fn(async ({ customerId }) => {
        if (customerId === 'customer-a') await gate;
        return { status: 'prepared', customerId };
      }),
      finalizeCustomerSync: vi.fn(async ({ customerId }) => ({ status: 'complete', customerId })),
    });
    const options = {
      ownerUid: 'user-a', repository, api: remote, upload: vi.fn(), holderId: 'tab-a', now: baseTime,
    };
    const firstRun = runPendingCustomerSync(options);
    const secondRun = runPendingCustomerSync(options);
    releaseFirst();
    const [one, two] = await Promise.all([firstRun, secondRun]);

    expect(remote.prepareCustomerSync).toHaveBeenCalledTimes(2);
    expect(one.completed + two.completed).toBe(2);
  });

  it('skips an active foreign lease and resumes once the repository reports it expired', async () => {
    const value = record();
    const repository = fakeRepository([{ record: value, images: {} }]);
    repository.acquireSyncLease
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const remote = api();

    const skipped = await runPendingCustomerSync({
      ownerUid: 'user-a', repository, api: remote, upload: vi.fn(), holderId: 'tab-b', now: baseTime,
    });
    expect(skipped.skipped).toBe(1);
    expect(remote.prepareCustomerSync).not.toHaveBeenCalled();

    const resumed = await runPendingCustomerSync({
      ownerUid: 'user-a', repository, api: remote, upload: vi.fn(), holderId: 'tab-b', now: baseTime + 61_000,
    });
    expect(resumed.completed).toBe(1);
  });

  it('continues later queue records after one non-retryable failure', async () => {
    const first = record({}, { customerId: 'customer-a', operationId: 'op-a' });
    const second = record({}, { customerId: 'customer-b', operationId: 'op-b' });
    const repository = fakeRepository([
      { record: first, images: {} }, { record: second, images: {} },
    ]);
    const denied = Object.assign(new Error('denied'), {
      code: 'permission-denied', retryable: false,
    });
    const remote = api({
      prepareCustomerSync: vi.fn(async ({ customerId }) => {
        if (customerId === 'customer-a') throw denied;
        return { status: 'prepared', customerId };
      }),
      finalizeCustomerSync: vi.fn(async ({ customerId }) => ({ status: 'complete', customerId })),
    });

    const result = await runPendingCustomerSync({
      ownerUid: 'user-a', repository, api: remote, upload: vi.fn(),
      holderId: 'tab-a', now: baseTime,
    });

    expect(result).toMatchObject({ attempted: 2, completed: 1, failed: 1 });
    expect(repository.entries.has('customer-a')).toBe(true);
    expect(repository.entries.has('customer-b')).toBe(false);
  });
});
