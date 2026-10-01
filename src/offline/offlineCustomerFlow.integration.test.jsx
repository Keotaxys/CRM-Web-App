import 'fake-indexeddb/auto';

import { Blob as NodeBlob } from 'node:buffer';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  OFFLINE_DB_NAME,
  discardPendingCustomer,
  getPendingCustomer,
  listPendingCustomers,
  savePendingCustomer,
  updatePendingCustomer,
} from './offlineDb.js';
import { createPendingCustomerRecord, withPendingCustomerEdit } from './offlineModel.js';
import { composeCustomers } from './offlinePresentation.js';
import { syncPendingCustomer } from './syncCoordinator.js';

const pageMocks = vi.hoisted(() => ({
  records: [],
  getQueue: vi.fn(async () => ({ reviews: [] })),
}));

vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ claims: { role: 'staff', branchId: '020' } }),
}));
vi.mock('./useOfflineSync', () => ({
  useOfflineSync: () => ({
    online: true,
    records: pageMocks.records,
    counts: { total: pageMocks.records.length },
    lastSuccessfulSyncAt: null,
    syncing: false,
    syncNow: vi.fn(),
    discardLocalCustomer: vi.fn(),
    overrideSameBranchDuplicate: vi.fn(),
  }),
}));
vi.mock('./customerSyncApi', () => ({
  getCustomerSyncReviewQueue: pageMocks.getQueue,
  resolveCustomerSyncConflict: vi.fn(),
}));

import OfflineSyncPage from './OfflineSyncPage.jsx';

const now = 1_800_000_000_000;
const ownerUid = 'staff-a';
const customerId = 'offline-customer-a';
const operationId = '11111111-1111-4111-8111-111111111111';

function deleteOfflineDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(OFFLINE_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Offline test database deletion was blocked'));
  });
}

function image(slot, bytes) {
  const blob = new NodeBlob([bytes], { type: 'image/jpeg' });
  return {
    blob,
    manifest: {
      path: `customers/${customerId}/${slot === 'customerPhoto' ? 'customer-photo' : 'place-photo'}`,
      type: 'image/jpeg',
      size: blob.size,
      checksum: slot === 'customerPhoto' ? 'a'.repeat(64) : 'b'.repeat(64),
    },
  };
}

function pendingRecord(imageRefs) {
  return createPendingCustomerRecord({
    operationId,
    customerId,
    ownerUid,
    ownerRoleAtCreate: 'staff',
    ownerBranchIdAtCreate: '020',
    values: {
      name: 'ລູກຄ້າ Offline',
      phone: '02055551234',
      address: 'ວຽງຈັນ',
      status: 'ໃໝ່',
      priority: 'VIP',
      branchId: '020',
    },
    imageRefs,
    payloadDigest: 'c'.repeat(64),
    now,
  });
}

const repository = {
  discardPendingCustomer,
  getPendingCustomer,
  listPendingCustomers,
  updatePendingCustomer,
};

describe('offline Customer flow integration', () => {
  beforeEach(async () => {
    pageMocks.records = [];
    pageMocks.getQueue.mockClear();
    await deleteOfflineDb();
  });

  afterEach(async () => {
    await deleteOfflineDb();
  });

  it('rehydrates, edits, retries the first image, finalizes once, and leaves one remote card', async () => {
    const customerPhoto = image('customerPhoto', 'customer-photo-bytes');
    const placePhoto = image('placePhoto', 'place-photo-bytes');
    const record = pendingRecord({
      customerPhoto: customerPhoto.manifest,
      placePhoto: placePhoto.manifest,
    });
    await savePendingCustomer({
      record,
      images: { customerPhoto: customerPhoto.blob, placePhoto: placePhoto.blob },
    }, { storageManager: null });

    const rehydrated = await getPendingCustomer(ownerUid, customerId);
    expect(rehydrated.record.customerId).toBe(customerId);
    expect(rehydrated.images.customerPhoto.size).toBe(customerPhoto.blob.size);
    expect(rehydrated.images.placePhoto.size).toBe(placePhoto.blob.size);

    await updatePendingCustomer(ownerUid, customerId, (current) => withPendingCustomerEdit(current, {
      values: { ...current.values, note: 'ແກ້ໄຂຕອນ Offline' },
      imageRefs: current.imageRefs,
      payloadDigest: 'd'.repeat(64),
      now: now + 1,
    }));
    expect(composeCustomers([], [await getPendingCustomer(ownerUid, customerId)])).toMatchObject([{
      id: customerId,
      name: 'ລູກຄ້າ Offline',
      note: 'ແກ້ໄຂຕອນ Offline',
      localPending: true,
    }]);

    const remoteCustomers = [];
    const api = {
      prepareCustomerSync: vi.fn(async () => ({ status: 'prepared', customerId })),
      finalizeCustomerSync: vi.fn(async () => {
        remoteCustomers.push({ id: customerId, name: 'ລູກຄ້າ Offline', branchId: '020' });
        return { status: 'complete', customerId };
      }),
    };
    const unavailable = Object.assign(new Error('offline during upload'), {
      code: 'unavailable',
      retryable: true,
    });
    const upload = vi.fn()
      .mockRejectedValueOnce(unavailable)
      .mockImplementation(async (path) => ({ path }));

    await expect(syncPendingCustomer({
      ownerUid, customerId, repository, api, upload, now: now + 2,
    })).resolves.toEqual({ status: 'partial', customerId, code: 'unavailable' });
    expect((await getPendingCustomer(ownerUid, customerId)).record).toMatchObject({
      status: 'partial',
      checkpoint: 'server_prepared',
    });

    await expect(syncPendingCustomer({
      ownerUid, customerId, repository, api, upload, now: now + 3,
    })).resolves.toEqual({ status: 'complete', customerId });

    expect(api.prepareCustomerSync).toHaveBeenCalledTimes(1);
    expect(api.finalizeCustomerSync).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls.map(([path]) => path)).toEqual([
      customerPhoto.manifest.path,
      customerPhoto.manifest.path,
      placePhoto.manifest.path,
    ]);
    expect(await listPendingCustomers(ownerUid)).toEqual([]);
    expect(composeCustomers(remoteCustomers, [])).toEqual([
      { id: customerId, name: 'ລູກຄ້າ Offline', branchId: '020' },
    ]);
  });

  it('does not persist or render cross-branch duplicate PII for Staff', async () => {
    await savePendingCustomer({
      record: pendingRecord({ customerPhoto: null, placePhoto: null }),
      images: {},
    }, { storageManager: null });
    const api = {
      prepareCustomerSync: vi.fn(async () => ({
        status: 'needs_review',
        reason: 'duplicate-other-branch',
      })),
      finalizeCustomerSync: vi.fn(),
    };

    await expect(syncPendingCustomer({
      ownerUid,
      customerId,
      repository,
      api,
      upload: vi.fn(),
      now: now + 4,
    })).resolves.toEqual({
      status: 'needs_review',
      customerId,
      reason: 'duplicate-other-branch',
    });

    const reviewRecord = (await getPendingCustomer(ownerUid, customerId)).record;
    expect(reviewRecord.reviewExistingCustomerId).toBeNull();
    expect(reviewRecord).not.toHaveProperty('conflictCustomerId');
    expect(reviewRecord).not.toHaveProperty('conflictBranchId');
    expect(reviewRecord).not.toHaveProperty('conflictName');

    pageMocks.records = [reviewRecord];
    render(<MemoryRouter><OfflineSyncPage /></MemoryRouter>);
    expect(screen.getByText('ລໍການກວດສອບຈາກ Admin')).toBeInTheDocument();
    expect(screen.queryByText('ລູກຄ້າ Offline')).not.toBeInTheDocument();
    expect(screen.queryByText(customerId)).not.toBeInTheDocument();
  });
});
