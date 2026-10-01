import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAuth } from '../auth/useAuth';
import { resolveAuthIdentity } from '../auth/offlineAuth';
import { AuthContext } from '../context/AuthContextObject';
import { createOfflineIdentity } from './offlineModel';
import OfflineSyncProvider from './OfflineSyncProvider';
import { useOfflineSync } from './useOfflineSync';

const now = 1_800_000_000_000;

function record(customerId = 'customer-a', ownerUid = 'user-a', status = 'pending') {
  return {
    operationId: `operation-${customerId}`,
    customerId,
    ownerUid,
    status,
    checkpoint: 'local_saved',
    createdAtLocal: now,
  };
}

function dependencies(initialRecords = []) {
  let records = [...initialRecords];
  let subscriber = null;
  return {
    listPendingCustomers: vi.fn(async (uid) => records.filter(({ ownerUid }) => ownerUid === uid)),
    subscribePendingCustomers: vi.fn((_uid, listener) => {
      subscriber = listener;
      return vi.fn();
    }),
    getPendingCustomer: vi.fn(async (uid, customerId) => {
      const value = records.find((entry) => (
        entry.ownerUid === uid && entry.customerId === customerId
      ));
      return value ? { record: value, images: {} } : null;
    }),
    savePendingCustomer: vi.fn(async ({ record: value }) => {
      records = [...records.filter(({ customerId }) => customerId !== value.customerId), value];
      subscriber?.({ type: 'saved' });
    }),
    updatePendingCustomer: vi.fn(async (uid, customerId, updater) => {
      const current = records.find((value) => value.ownerUid === uid && value.customerId === customerId);
      const updated = updater(current);
      records = [...records.filter((value) => value.customerId !== customerId), updated];
      subscriber?.({ type: 'updated' });
      return updated;
    }),
    discardPendingCustomer: vi.fn(async (_uid, customerId) => {
      records = records.filter((value) => value.customerId !== customerId);
      subscriber?.({ type: 'discarded' });
    }),
    runPendingCustomerSync: vi.fn(async () => ({ completed: 0, failed: records.length })),
    uploadPreparedImage: vi.fn(),
    syncLegacyCustomer: vi.fn(),
    api: {},
    now: () => now,
    holderId: 'tab-test',
  };
}

function Probe() {
  const offline = useOfflineSync();
  const auth = useAuth();
  return <div>
    <span data-testid="records">{offline.records.map(({ customerId }) => customerId).join(',')}</span>
    <span data-testid="pending-count">{offline.counts.pending}</span>
    <span data-testid="online">{String(offline.online)}</span>
    <button type="button" onClick={offline.syncNow}>manual sync</button>
    <button type="button" onClick={() => offline.discardLocalCustomer('customer-a').catch(() => {})}>discard local</button>
    <button type="button" onClick={() => offline.overrideSameBranchDuplicate('customer-a', 'existing-own')}>override duplicate</button>
    <button type="button" onClick={auth.logout}>guarded logout</button>
  </div>;
}

function renderProvider({ deps, performLogout = vi.fn(), uid = 'user-a' }) {
  const auth = {
    user: { uid }, state: 'approved', claims: { role: 'staff', branchId: '020' },
    profile: { uid, role: 'staff', branchId: '020', accountStatus: 'approved' },
    loading: false, performLogout, logout: performLogout,
  };
  const view = render(
    <AuthContext.Provider value={auth}>
      <OfflineSyncProvider dependencies={deps}><Probe/></OfflineSyncProvider>
    </AuthContext.Provider>,
  );
  return { ...view, performLogout };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('offline Auth identity resolution', () => {
  const profile = {
    uid: 'user-a', role: 'staff', branchId: '020', accountStatus: 'approved', name: 'User A',
  };
  const claims = { role: 'staff', branchId: '020', accountStatus: 'approved', tokenSecret: 'never-store' };

  it('caches access fields only after online profile and claims agree', async () => {
    const cacheIdentity = vi.fn(async () => undefined);
    const result = await resolveAuthIdentity({ uid: 'user-a' }, false, {
      readServerProfile: vi.fn(async () => profile),
      readCachedProfile: vi.fn(),
      readTokenClaims: vi.fn(async () => claims),
      readIdentity: vi.fn(),
      cacheIdentity,
      now: () => now,
    });

    expect(result).toMatchObject({ state: 'approved', source: 'online', verifiedOnlineAt: now });
    expect(cacheIdentity).toHaveBeenCalledOnce();
    const serialized = JSON.stringify(cacheIdentity.mock.calls[0][0]);
    expect(serialized).not.toContain('tokenSecret');
    expect(serialized).not.toContain('credential');
  });

  it('allows only the same unexpired approved UID from cache when the network is unavailable', async () => {
    const unavailable = Object.assign(new Error('offline'), { code: 'unavailable' });
    const identity = createOfflineIdentity({
      uid: 'user-a', role: 'staff', branchId: '020', accountStatus: 'approved', verifiedAt: now - 100,
    });
    const cacheIdentity = vi.fn(async () => undefined);
    const result = await resolveAuthIdentity({ uid: 'user-a' }, false, {
      readServerProfile: vi.fn(async () => { throw unavailable; }),
      readCachedProfile: vi.fn(async () => profile),
      readTokenClaims: vi.fn(async () => claims),
      readIdentity: vi.fn(async () => identity),
      cacheIdentity,
      now: () => now,
    });

    expect(result).toMatchObject({ state: 'approved', source: 'offline_cache' });
    expect(result.claims).toEqual({ role: 'staff', branchId: '020', accountStatus: 'approved' });
    expect(cacheIdentity).toHaveBeenCalledWith({
      ...identity,
      lastObservedAt: now,
    });
  });

  it('fails closed when the monotonic offline observation cannot be persisted', async () => {
    const unavailable = Object.assign(new Error('offline'), { code: 'unavailable' });
    const identity = createOfflineIdentity({
      uid: 'user-a', role: 'staff', branchId: '020', accountStatus: 'approved', verifiedAt: now - 100,
    });
    await expect(resolveAuthIdentity({ uid: 'user-a' }, false, {
      readServerProfile: vi.fn(async () => { throw unavailable; }),
      readCachedProfile: vi.fn(async () => profile),
      readTokenClaims: vi.fn(async () => claims),
      readIdentity: vi.fn(async () => identity),
      cacheIdentity: vi.fn(async () => { throw new Error('IndexedDB unavailable'); }),
      now: () => now,
    })).rejects.toThrow('IndexedDB unavailable');
  });

  it.each([
    ['expired', createOfflineIdentity({ uid: 'user-a', role: 'staff', branchId: '020', accountStatus: 'approved', verifiedAt: now - (8 * 24 * 60 * 60 * 1000) })],
    ['future', createOfflineIdentity({ uid: 'user-a', role: 'staff', branchId: '020', accountStatus: 'approved', verifiedAt: now + (24 * 60 * 60 * 1000) })],
    ['wrong UID', createOfflineIdentity({ uid: 'user-b', role: 'staff', branchId: '020', accountStatus: 'approved', verifiedAt: now - 100 })],
  ])('fails closed for %s offline identity', async (_label, identity) => {
    const unavailable = Object.assign(new Error('offline'), { code: 'unavailable' });
    const result = await resolveAuthIdentity({ uid: 'user-a' }, false, {
      readServerProfile: vi.fn(async () => { throw unavailable; }),
      readCachedProfile: vi.fn(async () => profile),
      readTokenClaims: vi.fn(async () => claims),
      readIdentity: vi.fn(async () => identity),
      cacheIdentity: vi.fn(),
      now: () => now,
    });
    expect(result.state).not.toBe('approved');
  });
});

describe('OfflineSyncProvider lifecycle', () => {
  it('runs one follow-up pass when work is requested during an active sync', async () => {
    const deps = dependencies([record()]);
    let releaseFirst;
    deps.runPendingCustomerSync
      .mockImplementationOnce(() => new Promise((resolve) => {
        releaseFirst = () => resolve({ completed: 0, failed: 0 });
      }))
      .mockResolvedValue({ completed: 1, failed: 0 });
    renderProvider({ deps });
    await waitFor(() => expect(deps.runPendingCustomerSync).toHaveBeenCalledOnce());

    fireEvent.click(screen.getByRole('button', { name: 'manual sync' }));
    await act(async () => releaseFirst());

    await waitFor(() => expect(deps.runPendingCustomerSync).toHaveBeenCalledTimes(2));
  });

  it('shows only the current UID and triggers startup, online, visible and manual sync', async () => {
    const deps = dependencies([record('customer-a'), record('customer-b', 'user-b')]);
    const removeOnline = vi.spyOn(window, 'removeEventListener');
    const removeVisibility = vi.spyOn(document, 'removeEventListener');
    const view = renderProvider({ deps });

    await waitFor(() => expect(screen.getByTestId('records')).toHaveTextContent('customer-a'));
    expect(screen.getByTestId('records')).not.toHaveTextContent('customer-b');
    await waitFor(() => expect(deps.runPendingCustomerSync).toHaveBeenCalledTimes(1));
    expect(deps.runPendingCustomerSync.mock.calls[0][0].notifyLegacy)
      .toBe(deps.syncLegacyCustomer);

    act(() => window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(deps.runPendingCustomerSync).toHaveBeenCalledTimes(2));
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(deps.runPendingCustomerSync).toHaveBeenCalledTimes(3));
    fireEvent.click(screen.getByRole('button', { name: 'manual sync' }));
    await waitFor(() => expect(deps.runPendingCustomerSync).toHaveBeenCalledTimes(4));

    view.unmount();
    expect(removeOnline).toHaveBeenCalled();
    expect(removeVisibility).toHaveBeenCalled();
  });

  it('treats online as a hint and keeps failed work queued', async () => {
    const deps = dependencies([record()]);
    renderProvider({ deps });
    await waitFor(() => expect(deps.runPendingCustomerSync).toHaveBeenCalled());
    expect(screen.getByTestId('records')).toHaveTextContent('customer-a');
    expect(screen.getByTestId('pending-count')).toHaveTextContent('1');
  });

  it('refuses to discard recovery data after synchronization has been attempted', async () => {
    const deps = dependencies([{ ...record(), attemptCount: 1 }]);
    renderProvider({ deps });
    await waitFor(() => expect(screen.getByTestId('records')).toHaveTextContent('customer-a'));

    fireEvent.click(screen.getByRole('button', { name: 'discard local' }));

    await waitFor(() => expect(deps.getPendingCustomer).toHaveBeenCalledWith('user-a', 'customer-a'));
    expect(deps.discardPendingCustomer).not.toHaveBeenCalled();
  });

  it('allows only an exact same-branch duplicate override and immediately retries sync', async () => {
    const pending = {
      ...record(),
      status: 'needs_review',
      checkpoint: 'local_saved',
      lastErrorCode: 'duplicate-same-branch',
      reviewExistingCustomerId: 'existing-own',
    };
    const deps = dependencies([pending]);
    renderProvider({ deps });
    await waitFor(() => expect(deps.runPendingCustomerSync).toHaveBeenCalledOnce());

    fireEvent.click(screen.getByRole('button', { name: 'override duplicate' }));

    await waitFor(() => expect(deps.updatePendingCustomer).toHaveBeenCalledOnce());
    const updated = await deps.listPendingCustomers('user-a');
    expect(updated[0]).toMatchObject({
      status: 'pending', sameBranchDuplicateOverride: 'existing-own',
      lastErrorCode: null, reviewExistingCustomerId: null,
    });
    await waitFor(() => expect(deps.runPendingCustomerSync).toHaveBeenCalledTimes(2));
  });
});

describe('guarded logout', () => {
  it('logs out immediately with no active records', async () => {
    const deps = dependencies([]);
    const { performLogout } = renderProvider({ deps });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'guarded logout' })));
    await waitFor(() => expect(performLogout).toHaveBeenCalledOnce());
  });

  it('explains the Lao pending count, supports cancel, and confirms without deleting queue', async () => {
    const deps = dependencies([record()]);
    const { performLogout } = renderProvider({ deps });
    await waitFor(() => expect(screen.getByTestId('pending-count')).toHaveTextContent('1'));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'guarded logout' })));
    expect(await screen.findByText(/ລູກຄ້າ 1 ລາຍການ.*ລໍຖ້າ Sync/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'ຍົກເລີກ' }));
    expect(performLogout).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'guarded logout' })));
    fireEvent.click(await screen.findByRole('button', { name: 'ຢືນຢັນອອກລະບົບ' }));
    await waitFor(() => expect(performLogout).toHaveBeenCalledOnce());
    expect(deps.discardPendingCustomer).not.toHaveBeenCalled();
    await expect(deps.listPendingCustomers('user-a')).resolves.toHaveLength(1);
  });
});
