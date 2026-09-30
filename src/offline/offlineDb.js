import { openDB } from 'idb';

export const OFFLINE_DB_NAME = 'crm-offline-customer-sync';
export const OFFLINE_DB_VERSION = 2;

const IMAGE_SLOTS = Object.freeze(['customerPhoto', 'placePhoto']);
const MINIMUM_STORAGE_MARGIN_BYTES = 5 * 1024 * 1024;
const subscribers = new Map();

const customerKey = (ownerUid, customerId) => `${ownerUid}::${customerId}`;
const imageKey = (ownerUid, customerId, slot) => `${ownerUid}::${customerId}::${slot}`;
const leaseKey = (ownerUid, operationId) => `${ownerUid}::${operationId}`;

function requiredString(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} is required`);
  return value;
}

function withoutStorageKey(value) {
  if (!value) return null;
  const { key: _key, ...rest } = value;
  return rest;
}

function ensureIndex(store, name, keyPath, options) {
  if (!store.indexNames.contains(name)) store.createIndex(name, keyPath, options);
}

export function openOfflineDb() {
  return openDB(OFFLINE_DB_NAME, OFFLINE_DB_VERSION, {
    upgrade(db, _oldVersion, _newVersion, transaction) {
      const pendingStore = db.objectStoreNames.contains('pendingCustomers')
        ? transaction.objectStore('pendingCustomers')
        : db.createObjectStore('pendingCustomers', { keyPath: 'key' });
      ensureIndex(pendingStore, 'byOwner', 'ownerUid');
      ensureIndex(pendingStore, 'byOwnerCreated', ['ownerUid', 'createdAtLocal']);

      const imageStore = db.objectStoreNames.contains('customerImages')
        ? transaction.objectStore('customerImages')
        : db.createObjectStore('customerImages', { keyPath: 'key' });
      ensureIndex(imageStore, 'byOwnerCustomer', ['ownerUid', 'customerId']);

      if (!db.objectStoreNames.contains('offlineIdentities')) {
        db.createObjectStore('offlineIdentities', { keyPath: 'uid' });
      }
      if (!db.objectStoreNames.contains('syncLeases')) {
        db.createObjectStore('syncLeases', { keyPath: 'key' });
      }
    },
  });
}

async function withDatabase(work) {
  const db = await openOfflineDb();
  try {
    return await work(db);
  } finally {
    db.close();
  }
}

function emit(ownerUid, event) {
  for (const listener of subscribers.get(ownerUid) ?? []) {
    try {
      listener(event);
    } catch {
      // A presentation subscriber cannot invalidate a committed local write.
    }
  }
}

export function subscribePendingCustomers(ownerUid, listener) {
  requiredString(ownerUid, 'ownerUid');
  if (typeof listener !== 'function') throw new TypeError('listener must be a function');
  const listeners = subscribers.get(ownerUid) ?? new Set();
  listeners.add(listener);
  subscribers.set(ownerUid, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) subscribers.delete(ownerUid);
  };
}

export async function requestDurableStorage(storageManager = globalThis.navigator?.storage) {
  let usage = null;
  let quota = null;
  let persisted = null;

  if (typeof storageManager?.estimate === 'function') {
    try {
      const estimate = await storageManager.estimate();
      usage = Number.isFinite(estimate?.usage) ? estimate.usage : null;
      quota = Number.isFinite(estimate?.quota) ? estimate.quota : null;
    } catch {
      usage = null;
      quota = null;
    }
  }

  if (typeof storageManager?.persist === 'function') {
    try {
      persisted = Boolean(await storageManager.persist());
    } catch {
      persisted = false;
    }
  }

  return { persisted, quota, usage };
}

function preparedImageBytes(images) {
  return IMAGE_SLOTS.reduce((total, slot) => {
    const image = images?.[slot];
    if (image == null) return total;
    if (!Number.isFinite(image.size) || image.size < 0) throw new TypeError(`Invalid ${slot} Blob`);
    return total + image.size;
  }, 0);
}

async function assertStorageCapacity(images, storageManager) {
  const preparedBytes = preparedImageBytes(images);
  if (preparedBytes === 0) return;
  const { usage, quota } = await requestDurableStorage(storageManager);
  if (!Number.isFinite(usage) || !Number.isFinite(quota)) return;
  const safetyMargin = Math.max(MINIMUM_STORAGE_MARGIN_BYTES, quota * 0.05);
  if (usage + preparedBytes > quota - safetyMargin) {
    const error = new Error('Not enough durable local storage for prepared customer images');
    error.code = 'local-storage-insufficient';
    throw error;
  }
}

export async function savePendingCustomer({ record, images = {} } = {}, {
  storageManager = globalThis.navigator?.storage,
} = {}) {
  const ownerUid = requiredString(record?.ownerUid, 'record.ownerUid');
  const customerId = requiredString(record?.customerId, 'record.customerId');
  await assertStorageCapacity(images, storageManager);

  await withDatabase(async (db) => {
    const transaction = db.transaction(['pendingCustomers', 'customerImages'], 'readwrite');
    const pendingStore = transaction.objectStore('pendingCustomers');
    const imageStore = transaction.objectStore('customerImages');

    try {
      for (const slot of IMAGE_SLOTS) {
        if (!Object.prototype.hasOwnProperty.call(images, slot)) continue;
        const key = imageKey(ownerUid, customerId, slot);
        const image = images[slot];
        if (image == null) {
          await imageStore.delete(key);
        } else {
          await imageStore.put({ key, ownerUid, customerId, slot, blob: image });
        }
      }
      await pendingStore.put({ ...record, key: customerKey(ownerUid, customerId) });
      await transaction.done;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // IndexedDB may already have aborted after a cloning/request error.
      }
      await transaction.done.catch(() => {});
      throw error;
    }
  });

  emit(ownerUid, { type: 'saved', ownerUid, customerId });
}

export async function getPendingCustomer(ownerUid, customerId) {
  requiredString(ownerUid, 'ownerUid');
  requiredString(customerId, 'customerId');
  return withDatabase(async (db) => {
    const transaction = db.transaction(['pendingCustomers', 'customerImages'], 'readonly');
    const record = await transaction.objectStore('pendingCustomers').get(customerKey(ownerUid, customerId));
    if (!record || record.ownerUid !== ownerUid) {
      await transaction.done;
      return null;
    }

    const images = {};
    for (const slot of IMAGE_SLOTS) {
      const stored = await transaction.objectStore('customerImages').get(imageKey(ownerUid, customerId, slot));
      images[slot] = stored?.blob ?? null;
    }
    await transaction.done;
    return { record: withoutStorageKey(record), images };
  });
}

export async function listPendingCustomers(ownerUid) {
  requiredString(ownerUid, 'ownerUid');
  return withDatabase(async (db) => {
    const records = await db.getAllFromIndex('pendingCustomers', 'byOwner', ownerUid);
    return records
      .map(withoutStorageKey)
      .sort((left, right) => left.createdAtLocal - right.createdAtLocal
        || left.customerId.localeCompare(right.customerId));
  });
}

export async function updatePendingCustomer(ownerUid, customerId, updater) {
  requiredString(ownerUid, 'ownerUid');
  requiredString(customerId, 'customerId');
  if (typeof updater !== 'function') throw new TypeError('updater must be a function');

  const updated = await withDatabase(async (db) => {
    const transaction = db.transaction('pendingCustomers', 'readwrite');
    const key = customerKey(ownerUid, customerId);
    const stored = await transaction.store.get(key);
    if (!stored || stored.ownerUid !== ownerUid) {
      transaction.abort();
      throw new Error('Pending customer was not found');
    }
    const next = updater(withoutStorageKey(stored));
    if (!next || next.ownerUid !== ownerUid || next.customerId !== customerId
      || next.operationId !== stored.operationId) {
      transaction.abort();
      throw new Error('Pending customer identity fields are immutable');
    }
    await transaction.store.put({ ...next, key });
    await transaction.done;
    return next;
  });

  emit(ownerUid, { type: 'updated', ownerUid, customerId });
  return updated;
}

export async function discardPendingCustomer(ownerUid, customerId) {
  requiredString(ownerUid, 'ownerUid');
  requiredString(customerId, 'customerId');
  await withDatabase(async (db) => {
    const transaction = db.transaction(['pendingCustomers', 'customerImages'], 'readwrite');
    await transaction.objectStore('pendingCustomers').delete(customerKey(ownerUid, customerId));
    for (const slot of IMAGE_SLOTS) {
      await transaction.objectStore('customerImages').delete(imageKey(ownerUid, customerId, slot));
    }
    await transaction.done;
  });
  emit(ownerUid, { type: 'discarded', ownerUid, customerId });
}

export async function acquireSyncLease(ownerUid, operationId, { holderId, now, leaseMs }) {
  requiredString(ownerUid, 'ownerUid');
  requiredString(operationId, 'operationId');
  requiredString(holderId, 'holderId');
  if (!Number.isFinite(now) || !Number.isFinite(leaseMs) || leaseMs <= 0) {
    throw new TypeError('now and leaseMs must be valid positive timing values');
  }

  return withDatabase(async (db) => {
    const transaction = db.transaction('syncLeases', 'readwrite');
    const key = leaseKey(ownerUid, operationId);
    const existing = await transaction.store.get(key);
    if (existing && existing.expiresAt > now && existing.holderId !== holderId) {
      await transaction.done;
      return false;
    }
    await transaction.store.put({
      key, ownerUid, operationId, holderId, acquiredAt: now, expiresAt: now + leaseMs,
    });
    await transaction.done;
    return true;
  });
}

export async function releaseSyncLease(ownerUid, operationId, holderId) {
  requiredString(ownerUid, 'ownerUid');
  requiredString(operationId, 'operationId');
  requiredString(holderId, 'holderId');
  await withDatabase(async (db) => {
    const transaction = db.transaction('syncLeases', 'readwrite');
    const key = leaseKey(ownerUid, operationId);
    const existing = await transaction.store.get(key);
    if (existing?.holderId === holderId) await transaction.store.delete(key);
    await transaction.done;
  });
}

export async function cacheOfflineIdentity(identity) {
  requiredString(identity?.uid, 'identity.uid');
  await withDatabase((db) => db.put('offlineIdentities', identity));
}

export async function readOfflineIdentity(uid) {
  requiredString(uid, 'uid');
  return withDatabase(async (db) => (await db.get('offlineIdentities', uid)) ?? null);
}

export async function clearOfflineIdentity(uid) {
  requiredString(uid, 'uid');
  await withDatabase((db) => db.delete('offlineIdentities', uid));
}
