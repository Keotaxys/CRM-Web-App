import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function createDatabase(documents, writes, retry) {
  let commitVersion = 0;

  const documentRef = (path) => ({
    id: path.split('/').at(-1),
    path,
    kind: 'document',
    async get() {
      return snapshot(this, documents.get(path));
    },
  });

  const queryRef = (path, filters = [], maximum = null) => ({
    path,
    kind: 'query',
    filters,
    maximum,
    where(field, operator, value) {
      assert.equal(operator, '==');
      return queryRef(path, [...filters, { field, value }], maximum);
    },
    limit(value) {
      return queryRef(path, filters, value);
    },
    async get() {
      return querySnapshot(this);
    },
  });

  const collectionRef = (path) => ({
    id: path.split('/').at(-1),
    path,
    kind: 'collection',
    doc(id) {
      return documentRef(`${path}/${id}`);
    },
    where(field, operator, value) {
      return queryRef(path).where(field, operator, value);
    },
    limit(value) {
      return queryRef(path).limit(value);
    },
    async get() {
      return querySnapshot(queryRef(path));
    },
  });

  const snapshot = (ref, value) => ({
    id: ref.id,
    ref,
    exists: value !== undefined,
    data: () => clone(value),
  });

  const querySnapshot = (target) => {
    const prefix = `${target.path}/`;
    let docs = [...documents.entries()]
      .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
      .filter(([, value]) => target.filters.every(
        ({ field, value: expected }) => value?.[field] === expected,
      ))
      .map(([path, value]) => snapshot(documentRef(path), value));
    if (target.maximum !== null) docs = docs.slice(0, target.maximum);
    return { empty: docs.length === 0, size: docs.length, docs };
  };

  return {
    doc: documentRef,
    collection: collectionRef,
    async runTransaction(callback, attempt = 0) {
      if (attempt >= 5) throw new Error('Firestore transaction contention retry limit exceeded');
      const readVersion = commitVersion;
      const staged = [];
      let hasWrites = false;
      const transaction = {
        async get(target) {
          if (hasWrites) throw new Error('Firestore transaction reads must happen before writes');
          if (target.kind === 'query' || target.kind === 'collection') {
            return querySnapshot(target.kind === 'collection' ? queryRef(target.path) : target);
          }
          return snapshot(target, documents.get(target.path));
        },
        create(ref, value) {
          if (documents.has(ref.path)
            || staged.some((write) => write.path === ref.path && write.type !== 'delete')) {
            throw new Error(`Document already exists: ${ref.path}`);
          }
          hasWrites = true;
          staged.push({ type: 'create', path: ref.path, value: clone(value) });
        },
        set(ref, value, options) {
          hasWrites = true;
          staged.push({ type: 'set', path: ref.path, value: clone(value), options: clone(options) });
        },
        update(ref, value) {
          hasWrites = true;
          staged.push({ type: 'update', path: ref.path, value: clone(value) });
        },
      };

      let result;
      try {
        result = await callback(transaction);
      } catch (error) {
        if (readVersion !== commitVersion) return this.runTransaction(callback, attempt + 1);
        throw error;
      }
      if (retry.beforeRetry) {
        const beforeRetry = retry.beforeRetry;
        retry.beforeRetry = null;
        await beforeRetry();
        return this.runTransaction(callback, attempt + 1);
      }
      if (readVersion !== commitVersion) return this.runTransaction(callback, attempt + 1);

      const committed = new Map([...documents.entries()]
        .map(([path, value]) => [path, clone(value)]));
      for (const write of staged) {
        if (write.type === 'create') {
          if (committed.has(write.path)) throw new Error(`Document already exists: ${write.path}`);
          committed.set(write.path, clone(write.value));
        } else if (write.type === 'update') {
          if (!committed.has(write.path)) throw new Error(`Document does not exist: ${write.path}`);
          committed.set(write.path, { ...committed.get(write.path), ...clone(write.value) });
        } else {
          committed.set(write.path, write.options?.merge
            ? { ...(committed.get(write.path) ?? {}), ...clone(write.value) }
            : clone(write.value));
        }
      }
      documents.clear();
      for (const [path, value] of committed) documents.set(path, clone(value));
      writes.push(...staged.map((write) => clone(write)));
      if (staged.length > 0) commitVersion += 1;
      return result;
    },
  };
}

function createBucket(objects, objectReads) {
  return {
    file(path) {
      return {
        async getMetadata() {
          objectReads.push({ path, operation: 'metadata' });
          const object = objects.get(path);
          if (!object) {
            const error = new Error('Object not found');
            error.code = 404;
            throw error;
          }
          return [clone(object.metadata)];
        },
        async download() {
          objectReads.push({ path, operation: 'download' });
          const object = objects.get(path);
          if (!object) {
            const error = new Error('Object not found');
            error.code = 404;
            throw error;
          }
          return [Buffer.from(object.bytes)];
        },
      };
    },
  };
}

export function fakeCustomerSyncFirestore(initialDocuments = {}, initialObjects = {}) {
  const documents = new Map(Object.entries(initialDocuments)
    .map(([path, value]) => [path, clone(value)]));
  const objects = new Map(Object.entries(initialObjects).map(([path, value]) => [path, {
    bytes: Buffer.from(value.bytes),
    metadata: clone(value.metadata),
  }]));
  const objectReads = [];
  const writes = [];
  const retry = { beforeRetry: null };
  return {
    services: {
      db: createDatabase(documents, writes, retry),
      bucket: createBucket(objects, objectReads),
    },
    documents,
    objects,
    objectReads,
    writes,
    putObject(path, bytes, metadata) {
      objects.set(path, { bytes: Buffer.from(bytes), metadata: clone(metadata) });
    },
    deleteObject(path) {
      objects.delete(path);
    },
    retryNextTransaction(beforeRetry) {
      retry.beforeRetry = beforeRetry;
    },
  };
}
