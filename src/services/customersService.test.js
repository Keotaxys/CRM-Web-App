import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  callable: vi.fn(),
  collection: vi.fn(),
  doc: vi.fn(),
  httpsCallable: vi.fn(),
  serverTimestamp: vi.fn(),
  updateDoc: vi.fn(),
  writeBatch: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  collection: mocks.collection,
  doc: mocks.doc,
  getDoc: vi.fn(),
  onSnapshot: vi.fn(),
  query: vi.fn(),
  serverTimestamp: mocks.serverTimestamp,
  updateDoc: mocks.updateDoc,
  writeBatch: mocks.writeBatch,
  where: vi.fn(),
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: mocks.httpsCallable,
}));

vi.mock('../firebase/config', () => ({
  db: {},
  functions: { region: 'asia-southeast1' },
}));

import {
  acknowledgeBirthdayGreeting,
  changeCustomerStatus,
  offlineCustomerValues,
  reserveCustomerId,
  reserveCustomerSyncOperationId,
  rollbackCustomerCreate,
} from './customersService';
import * as customersService from './customersService';

const identity = {
  user: { uid: 'u1' },
  claims: {
    role: 'staff',
    branchId: '010',
    accountStatus: 'approved',
  },
};

describe('customersService create lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.collection.mockReturnValue({ path: 'customers' });
    mocks.doc.mockImplementation((...args) => (
      args.length === 1
        ? { id: 'reserved-customer', path: 'customers/reserved-customer' }
        : { id: args[2], path: `customers/${args[2]}` }
    ));
    mocks.serverTimestamp.mockReturnValue('NOW');
  });

  it('reserves a stable customer id without writing a Firestore document', () => {
    expect(reserveCustomerId()).toBe('reserved-customer');
    expect(mocks.collection).toHaveBeenCalledWith({}, 'customers');
  });

  it('keeps category in pending creates and saves a new name atomically with an edit', async () => {
    const input = { branchId: '019', category: '  Market/1  ' };
    expect(offlineCustomerValues(input, identity)).toMatchObject({ category: 'Market/1', branchId: '010' });
    const batch = { set: vi.fn(), update: vi.fn(), commit: vi.fn() };
    mocks.writeBatch.mockReturnValue(batch);
    await customersService.updateCustomer('c1', input, identity);
    expect(batch.update).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1' }),
      expect.objectContaining({ category: 'Market/1', updatedBy: 'u1' }));
    expect(mocks.doc).toHaveBeenCalledWith({}, 'customerCategories/010/names/c-market%2F1');
    expect(batch.set).toHaveBeenCalledWith(expect.anything(), { name: 'Market/1' });
    expect(batch.commit).toHaveBeenCalledOnce();
    await customersService.updateCustomer('c1', { category: null }, identity);
    expect(mocks.updateDoc).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ category: null }));
    expect(batch.set).toHaveBeenCalledTimes(1);
  });

  it('does not expose a direct Firestore Customer-create bypass', () => {
    expect(customersService).not.toHaveProperty('createCustomer');
  });

  it('creates a secure operation id without writing customer data', () => {
    const cryptoImpl = { randomUUID: vi.fn(() => '11111111-1111-4111-8111-111111111111') };

    expect(reserveCustomerSyncOperationId(cryptoImpl))
      .toBe('11111111-1111-4111-8111-111111111111');
    expect(cryptoImpl.randomUUID).toHaveBeenCalledOnce();
  });

  it('fails closed when secure operation id generation is unavailable', () => {
    expect(() => reserveCustomerSyncOperationId({})).toThrow(/Secure UUID/);
  });

  it('keeps only supported offline fields and enforces the staff claim branch', () => {
    expect(offlineCustomerValues({
      name: 'Customer', phone: '020', address: 'Address', status: 'ໃໝ່',
      priority: 'VIP', branchId: '999', note: 'Note', gps: 'https://maps.example',
      birthDate: '01-01-1990', injectedRole: 'admin',
    }, identity)).toEqual({
      name: 'Customer', phone: '020', address: 'Address', status: 'ໃໝ່',
      priority: 'VIP', branchId: '010', note: 'Note', gps: 'https://maps.example',
      location: null, birthDate: '01-01-1990',
    });
  });

  it('uses the explicitly selected branch for an Admin offline create', () => {
    const adminIdentity = {
      user: { uid: 'admin-1' },
      claims: { role: 'admin', branchId: null, accountStatus: 'approved' },
    };

    expect(offlineCustomerValues({
      name: 'Customer', phone: '020', status: 'ໃໝ່', priority: 'ທົ່ວໄປ', branchId: '020',
    }, adminIdentity).branchId).toBe('020');
  });

  it('calls the trusted rollback endpoint for a failed new-customer flow', async () => {
    mocks.httpsCallable.mockReturnValue(mocks.callable);
    mocks.callable.mockResolvedValue({ data: { id: 'c1', rolledBack: true } });

    const result = await rollbackCustomerCreate('c1');

    expect(mocks.httpsCallable).toHaveBeenCalledWith(
      { region: 'asia-southeast1' },
      'rollbackCustomerCreate',
    );
    expect(mocks.callable).toHaveBeenCalledWith({ id: 'c1' });
    expect(result).toEqual({ id: 'c1', rolledBack: true });
  });
});

describe('customersService.changeCustomerStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.httpsCallable.mockReturnValue(mocks.callable);
    mocks.callable.mockResolvedValue({
      data: {
        id: 'c1',
        status: 'ດຳເນີນການແລ້ວ',
        syncedActivityId: 'a1',
      },
    });
  });

  it('uses the trusted changeCustomerStatus callable instead of direct Firestore update', async () => {
    const result = await changeCustomerStatus(
      'c1',
      'ດຳເນີນການແລ້ວ',
      identity,
    );

    expect(mocks.httpsCallable).toHaveBeenCalledWith(
      { region: 'asia-southeast1' },
      'changeCustomerStatus',
    );

    expect(mocks.callable).toHaveBeenCalledWith({
      id: 'c1',
      status: 'ດຳເນີນການແລ້ວ',
    });

    expect(mocks.updateDoc).not.toHaveBeenCalled();

    expect(result).toEqual({
      id: 'c1',
      status: 'ດຳເນີນການແລ້ວ',
      syncedActivityId: 'a1',
    });
  });
});

describe('customersService.acknowledgeBirthdayGreeting', () => {
  it('uses the trusted callable and returns its result', async () => {
    mocks.httpsCallable.mockReturnValue(mocks.callable);
    mocks.callable.mockResolvedValue({
      data: {
        id: 'c1',
        occurrenceYear: 2026,
        acknowledged: true,
      },
    });

    const result = await acknowledgeBirthdayGreeting('c1');

    expect(mocks.httpsCallable).toHaveBeenCalledWith(
      { region: 'asia-southeast1' },
      'acknowledgeBirthdayGreeting',
    );
    expect(mocks.callable).toHaveBeenCalledWith({ id: 'c1' });
    expect(result).toEqual({
      id: 'c1',
      occurrenceYear: 2026,
      acknowledged: true,
    });
  });
});
