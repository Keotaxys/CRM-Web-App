import { collection, doc, getDoc, onSnapshot, query, serverTimestamp, updateDoc, where, writeBatch } from 'firebase/firestore';
import { categoryPath, normalizeCategory } from '../../functions/src/customerCategory';
import { httpsCallable } from 'firebase/functions';
import { db } from '../firebase/config';
import { functions } from '../firebase/config';
import { customerUpdatePayload, normalizeCustomer } from '../customers/customerModel';
import { customerQueryScope } from './queryScope';

function actorFromIdentity(identity) {
  return {
    uid: identity.user.uid,
    role: identity.claims.role,
    branchId: identity.claims.branchId,
    accountStatus: identity.claims.accountStatus,
  };
}

export function offlineCustomerValues(values, identity) {
  const actor = actorFromIdentity(identity);
  const branchId = actor.role === 'admin' ? values.branchId : actor.branchId;
  const category = normalizeCategory(values.category);
  return {
    ...(category && { category }),
    name: values.name ?? '',
    phone: values.phone ?? '',
    address: values.address ?? '',
    status: values.status,
    priority: values.priority,
    branchId,
    note: values.note ?? '',
    gps: values.gps ?? '',
    location: values.location ?? null,
    birthDate: values.birthDate ?? null,
  };
}

export function reserveCustomerSyncOperationId(cryptoImpl = globalThis.crypto) {
  if (typeof cryptoImpl?.randomUUID !== 'function') {
    throw new Error('Secure UUID generation is unavailable');
  }
  return cryptoImpl.randomUUID();
}

export function subscribeCustomers(identity, onData, onError, options = {}) {
  const actor = actorFromIdentity(identity);
  const scope = customerQueryScope(actor);
  const constraints = [];
  if (!scope.allBranches) constraints.push(where('branchId', '==', scope.branchId));
  return onSnapshot(query(collection(db, 'customers'), ...constraints), (snapshot) => {
    const customers = snapshot.docs
      .map((item) => normalizeCustomer({ id: item.id, ...item.data() }))
      .filter((item) => options.includeArchived ? item.recordState !== 'trashed' : item.recordState === 'active')
      .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
    onData(customers);
  }, onError);
}

export async function getCustomer(id) {
  const snapshot = await getDoc(doc(db, 'customers', id));
  return snapshot.exists() ? normalizeCustomer({ id: snapshot.id, ...snapshot.data() }) : null;
}

export function reserveCustomerId() {
  return doc(collection(db, 'customers')).id;
}

export function subscribeCustomerCategories(branchId, onData, onError) {
  return onSnapshot(collection(db, 'customerCategories', branchId, 'names'), (snapshot) => {
    onData(snapshot.docs.map((item) => item.data().name));
  }, onError);
}

export function updateCustomer(id, values, identity) {
  const actor = actorFromIdentity(identity);
  const payload = customerUpdatePayload(values, actor, serverTimestamp());
  const customer = doc(db, 'customers', id);
  if (!payload.category) return updateDoc(customer, payload);
  const branchId = actor.role === 'admin' ? values.branchId : actor.branchId;
  const batch = writeBatch(db);
  batch.update(customer, payload);
  batch.set(doc(db, categoryPath(branchId, payload.category)), { name: payload.category });
  return batch.commit();
}

export function archiveCustomer(id) {
  return httpsCallable(functions, 'archiveCustomer')({ id });
}

export function abortCustomerUploads(id) {
  return httpsCallable(functions, 'abortCustomerUploads')({ id });
}

export async function rollbackCustomerCreate(id) {
  const result = await httpsCallable(functions, 'rollbackCustomerCreate')({ id });
  return result.data;
}

export async function changeCustomerStatus(id, status) {
  const result = await httpsCallable(functions, 'changeCustomerStatus')({ id, status });
  return result.data;
}

export async function acknowledgeBirthdayGreeting(id) {
  const result = await httpsCallable(
    functions,
    'acknowledgeBirthdayGreeting',
  )({ id });

  return result.data;
}
