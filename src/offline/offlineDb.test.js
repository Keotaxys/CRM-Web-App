import { Blob as NodeBlob } from 'node:buffer';
import { deleteDB, openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPendingCustomerRecord } from './offlineModel.js';
import {
  OFFLINE_DB_NAME,
  OFFLINE_DB_VERSION,
  acquireSyncLease,
  cacheOfflineIdentity,
  clearOfflineIdentity,
  discardPendingCustomer,
  getPendingCustomer,
  listPendingCustomers,
  openOfflineDb,
  readOfflineIdentity,
  releaseSyncLease,
  requestDurableStorage,
  savePendingCustomer,
  subscribePendingCustomers,
  updatePendingCustomer,
} from './offlineDb.js';

const now = 1_800_000_000_000;
const roomyStorage = {
  estimate: vi.fn(async () => ({ usage: 1_000, quota: 100 * 1024 * 1024 })),
  persist: vi.fn(async () => true),
};

function pending(ownerUid = 'user-a', customerId = 'customer-a', overrides = {}) {
  return createPendingCustomerRecord({
    operationId: `operation-${customerId}`,
    customerId,
    ownerUid,
    ownerRoleAtCreate: 'staff',
    ownerBranchIdAtCreate: '020',
    values: { name: customerId, phone: '02055551234' },
    imageRefs: { customerPhoto: null, placePhoto: null },
    payloadDigest: 'a'.repeat(64),
    now,
    ...overrides,
  });
}

async function closeAndDeleteDatabase() {
  const db = await openOfflineDb();
  db.close();
  await deleteDB(OFFLINE_DB_NAME);
}

beforeEach(async () => {
  await closeAndDeleteDatabase();
  vi.clearAllMocks();
});

afterEach(async () => {
  await closeAndDeleteDatabase();
});

describe('offline customer repository', () => {
  it.each([
    { images: {}, expectedCount: 0 },
    { images: { customerPhoto: new NodeBlob(['customer'], { type: 'image/jpeg' }) }, expectedCount: 1 },
    {
      images: {
        customerPhoto: new NodeBlob(['customer'], { type: 'image/jpeg' }),
        placePhoto: new NodeBlob(['place'], { type: 'image/webp' }),
      },
      expectedCount: 2,
    },
  ])('atomically stores a record with $expectedCount managed image blobs', async ({ images, expectedCount }) => {
    const record = pending();

    await savePendingCustomer({ record, images }, { storageManager: roomyStorage });
    const stored = await getPendingCustomer('user-a', 'customer-a');

    expect(stored.record).toEqual(record);
    expect(Object.values(stored.images).filter(Boolean)).toHaveLength(expectedCount);
    if (images.customerPhoto) {
      expect(await stored.images.customerPhoto.text()).toBe('customer');
      expect(stored.images.customerPhoto.type).toBe('image/jpeg');
    }
    if (images.placePhoto) expect(await stored.images.placePhoto.text()).toBe('place');
  });

  it('lists, reads, and discards only records owned by the requested UID', async () => {
    await savePendingCustomer({ record: pending('user-a', 'customer-a'), images: {} }, { storageManager: roomyStorage });
    await savePendingCustomer({ record: pending('user-b', 'customer-b'), images: {} }, { storageManager: roomyStorage });

    expect((await listPendingCustomers('user-a')).map((record) => record.customerId)).toEqual(['customer-a']);
    await expect(getPendingCustomer('user-a', 'customer-b')).resolves.toBeNull();

    await discardPendingCustomer('user-a', 'customer-a');

    await expect(getPendingCustomer('user-a', 'customer-a')).resolves.toBeNull();
    await expect(getPendingCustomer('user-b', 'customer-b')).resolves.toMatchObject({
      record: { ownerUid: 'user-b', customerId: 'customer-b' },
    });
  });

  it('notifies only subscribers for the changed owner after a committed mutation', async () => {
    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const unsubscribeA = subscribePendingCustomers('user-a', listenerA);
    const unsubscribeB = subscribePendingCustomers('user-b', listenerB);

    await savePendingCustomer({ record: pending('user-a'), images: {} }, { storageManager: roomyStorage });
    await updatePendingCustomer('user-a', 'customer-a', (record) => ({ ...record, status: 'failed' }));
    await discardPendingCustomer('user-a', 'customer-a');

    expect(listenerA).toHaveBeenCalledTimes(3);
    expect(listenerA.mock.calls.map(([event]) => event.type)).toEqual(['saved', 'updated', 'discarded']);
    expect(listenerB).not.toHaveBeenCalled();

    unsubscribeA();
    unsubscribeB();
  });

  it('retains a version-one pending record while adding current stores and indexes', async () => {
    const legacy = await openDB(OFFLINE_DB_NAME, 1, {
      upgrade(db) {
        db.createObjectStore('pendingCustomers', { keyPath: 'key' });
      },
    });
    legacy.close();
    const seed = await openDB(OFFLINE_DB_NAME, 1);
    await seed.put('pendingCustomers', {
      ...pending(),
      key: 'user-a::customer-a',
    });
    seed.close();

    const upgraded = await openOfflineDb();

    expect(upgraded.version).toBe(OFFLINE_DB_VERSION);
    expect([...upgraded.objectStoreNames]).toEqual(expect.arrayContaining([
      'pendingCustomers', 'customerImages', 'offlineIdentities', 'syncLeases',
    ]));
    upgraded.close();
    expect((await listPendingCustomers('user-a')).map((record) => record.customerId)).toEqual(['customer-a']);
  });

  it('aborts record and image writes together after a structured-clone failure', async () => {
    const record = pending();
    record.values.uncloneable = () => 'not cloneable';

    await expect(savePendingCustomer({
      record,
      images: { customerPhoto: new NodeBlob(['written first'], { type: 'image/jpeg' }) },
    }, { storageManager: roomyStorage })).rejects.toBeTruthy();

    await expect(getPendingCustomer('user-a', 'customer-a')).resolves.toBeNull();
  });
});

describe('offline sync leases and identities', () => {
  it('rejects an active foreign lease, renews its holder, and takes over an expired lease', async () => {
    await expect(acquireSyncLease('user-a', 'operation-a', {
      holderId: 'tab-a', now, leaseMs: 1_000,
    })).resolves.toBe(true);
    await expect(acquireSyncLease('user-a', 'operation-a', {
      holderId: 'tab-b', now: now + 500, leaseMs: 1_000,
    })).resolves.toBe(false);
    await expect(acquireSyncLease('user-a', 'operation-a', {
      holderId: 'tab-a', now: now + 600, leaseMs: 1_000,
    })).resolves.toBe(true);
    await expect(acquireSyncLease('user-a', 'operation-a', {
      holderId: 'tab-b', now: now + 1_601, leaseMs: 1_000,
    })).resolves.toBe(true);

    await releaseSyncLease('user-a', 'operation-a', 'tab-a');
    await expect(acquireSyncLease('user-a', 'operation-a', {
      holderId: 'tab-c', now: now + 1_700, leaseMs: 1_000,
    })).resolves.toBe(false);
    await releaseSyncLease('user-a', 'operation-a', 'tab-b');
    await expect(acquireSyncLease('user-a', 'operation-a', {
      holderId: 'tab-c', now: now + 1_700, leaseMs: 1_000,
    })).resolves.toBe(true);
  });

  it('stores, reads, and clears one offline identity by UID', async () => {
    const identity = {
      uid: 'user-a', role: 'staff', branchId: '020', accountStatus: 'approved',
      verifiedAt: now, expiresAt: now + 1_000, lastObservedAt: now,
    };

    await cacheOfflineIdentity(identity);
    await expect(readOfflineIdentity('user-a')).resolves.toEqual(identity);
    await expect(readOfflineIdentity('user-b')).resolves.toBeNull();
    await clearOfflineIdentity('user-a');
    await expect(readOfflineIdentity('user-a')).resolves.toBeNull();
  });
});

describe('offline storage capacity', () => {
  it('rejects image persistence before opening a transaction when the safety margin would be crossed', async () => {
    const storageManager = {
      estimate: vi.fn(async () => ({ usage: 4 * 1024 * 1024, quota: 10 * 1024 * 1024 })),
      persist: vi.fn(async () => false),
    };

    await expect(savePendingCustomer({
      record: pending(),
      images: { customerPhoto: new NodeBlob([new Uint8Array(2 * 1024 * 1024)], { type: 'image/jpeg' }) },
    }, { storageManager })).rejects.toMatchObject({ code: 'local-storage-insufficient' });

    await expect(getPendingCustomer('user-a', 'customer-a')).resolves.toBeNull();
  });

  it('reports unknown unsupported APIs and does not turn a failed persistence request into an exception', async () => {
    await expect(requestDurableStorage(undefined)).resolves.toEqual({
      persisted: null, quota: null, usage: null,
    });
    await expect(requestDurableStorage({
      estimate: async () => ({ usage: 12, quota: 1_000 }),
      persist: async () => false,
    })).resolves.toEqual({ persisted: false, quota: 1_000, usage: 12 });
  });
});
