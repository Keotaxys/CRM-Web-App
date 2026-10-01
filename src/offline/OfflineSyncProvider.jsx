import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useAuth } from '../auth/useAuth';
import Button from '../components/ui/Button';
import ModalSheet from '../components/ui/ModalSheet';
import { AuthContext } from '../context/AuthContextObject';
import { uploadPreparedImage } from '../services/imageService';
import { syncLegacyCustomer } from '../services/webhookService';
import * as api from './customerSyncApi';
import * as repository from './offlineDb';
import { OfflineSyncContext } from './OfflineSyncContext';
import { canMutatePendingCustomer } from './offlineModel';
import { runPendingCustomerSync } from './syncCoordinator';

const defaultDependencies = {
  ...repository,
  api,
  uploadPreparedImage,
  syncLegacyCustomer,
  runPendingCustomerSync,
  now: () => Date.now(),
};

function initialOnlineState() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

function statusCounts(records) {
  const counts = {
    pending: 0, syncing: 0, partial: 0, needs_review: 0, failed: 0, synced: 0, total: 0,
  };
  for (const record of records) {
    if (Object.prototype.hasOwnProperty.call(counts, record.status)) counts[record.status] += 1;
    counts.total += 1;
  }
  return counts;
}

export default function OfflineSyncProvider({ children, dependencies = defaultDependencies }) {
  const auth = useAuth();
  const uid = auth.user?.uid ?? null;
  const [online, setOnline] = useState(initialOnlineState);
  const [records, setRecords] = useState([]);
  const [syncing, setSyncing] = useState(false);
  const syncingRef = useRef(false);
  const rerunRequestedRef = useRef(false);
  const [lastSuccessfulSyncAt, setLastSuccessfulSyncAt] = useState(null);
  const [logoutConfirmation, setLogoutConfirmation] = useState(false);
  const holderIdRef = useRef(dependencies.holderId
    ?? globalThis.crypto?.randomUUID?.()
    ?? `tab-${Math.random().toString(36).slice(2)}`);

  const refreshRecords = useCallback(async () => {
    if (!uid) {
      setRecords([]);
      return [];
    }
    const next = await dependencies.listPendingCustomers(uid);
    setRecords(next);
    return next;
  }, [dependencies, uid]);

  const syncNow = useCallback(async () => {
    if (!uid || auth.state !== 'approved') return { skipped: true };
    if (syncingRef.current) {
      rerunRequestedRef.current = true;
      return { skipped: true };
    }
    syncingRef.current = true;
    setSyncing(true);
    try {
      let result;
      do {
        rerunRequestedRef.current = false;
        result = await dependencies.runPendingCustomerSync({
          ownerUid: uid,
          repository: dependencies,
          api: dependencies.api,
          upload: dependencies.uploadPreparedImage,
          notifyLegacy: dependencies.syncLegacyCustomer,
          holderId: holderIdRef.current,
          now: dependencies.now ?? Date.now,
        });
        await refreshRecords();
        if (result.completed > 0) {
          const value = typeof dependencies.now === 'function'
            ? dependencies.now()
            : Date.now();
          setLastSuccessfulSyncAt(value);
        }
      } while (rerunRequestedRef.current);
      return result;
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [auth.state, dependencies, refreshRecords, uid]);

  useEffect(() => {
    if (!uid) {
      setRecords([]);
      return undefined;
    }
    let active = true;
    refreshRecords().catch(() => {
      if (active) setRecords([]);
    });
    const unsubscribe = dependencies.subscribePendingCustomers(uid, () => {
      refreshRecords().catch(() => {});
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [dependencies, refreshRecords, uid]);

  useEffect(() => {
    if (uid && auth.state === 'approved') syncNow().catch(() => {});
  }, [auth.state, syncNow, uid]);

  useEffect(() => {
    const handleOnline = () => {
      setOnline(true);
      syncNow().catch(() => {});
    };
    const handleOffline = () => setOnline(false);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') syncNow().catch(() => {});
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [syncNow]);

  const getLocalCustomer = useCallback(
    (customerId) => (uid ? dependencies.getPendingCustomer(uid, customerId) : null),
    [dependencies, uid],
  );
  const saveLocalCustomer = useCallback(
    (...args) => dependencies.savePendingCustomer(...args),
    [dependencies],
  );
  const editLocalCustomer = useCallback(
    (...args) => dependencies.savePendingCustomer(...args),
    [dependencies],
  );
  const discardLocalCustomer = useCallback(async (customerId) => {
    if (!uid) return;
    const pending = await dependencies.getPendingCustomer(uid, customerId);
    if (!canMutatePendingCustomer(pending?.record)) {
      throw new Error('Local Customer recovery data cannot be discarded after synchronization starts');
    }
    await dependencies.discardPendingCustomer(uid, customerId);
    await refreshRecords();
  }, [dependencies, refreshRecords, uid]);

  const overrideSameBranchDuplicate = useCallback(async (customerId, existingCustomerId) => {
    if (!uid) throw new Error('Authentication is required');
    await dependencies.updatePendingCustomer(uid, customerId, (record) => {
      if (record.status !== 'needs_review'
        || record.lastErrorCode !== 'duplicate-same-branch'
        || record.reviewExistingCustomerId !== existingCustomerId
        || record.checkpoint !== 'local_saved') {
        throw new Error('Same-branch duplicate override is not available');
      }
      return {
        ...record,
        sameBranchDuplicateOverride: existingCustomerId,
        status: 'pending',
        lastErrorCode: null,
        reviewExistingCustomerId: null,
      };
    });
    await refreshRecords();
    return syncNow();
  }, [dependencies, refreshRecords, syncNow, uid]);

  const requestLogout = useCallback(async () => {
    if (!uid) return auth.performLogout();
    const current = await refreshRecords();
    if (current.length === 0) return auth.performLogout();
    setLogoutConfirmation(true);
    return undefined;
  }, [auth, refreshRecords, uid]);

  const confirmLogout = useCallback(async () => {
    setLogoutConfirmation(false);
    await auth.performLogout();
  }, [auth]);

  const counts = useMemo(() => statusCounts(records), [records]);
  const value = useMemo(() => ({
    online,
    records,
    counts,
    lastSuccessfulSyncAt,
    syncing,
    syncNow,
    getLocalCustomer,
    saveLocalCustomer,
    editLocalCustomer,
    discardLocalCustomer,
    overrideSameBranchDuplicate,
    requestLogout,
  }), [
    counts, discardLocalCustomer, editLocalCustomer, getLocalCustomer,
    lastSuccessfulSyncAt, online, records, requestLogout, saveLocalCustomer, syncNow, syncing,
    overrideSameBranchDuplicate,
  ]);
  const guardedAuth = useMemo(
    () => ({ ...auth, logout: requestLogout }),
    [auth, requestLogout],
  );

  return <OfflineSyncContext.Provider value={value}>
    <AuthContext.Provider value={guardedAuth}>{children}</AuthContext.Provider>
    <ModalSheet
      open={logoutConfirmation}
      onClose={() => setLogoutConfirmation(false)}
      title="ຢືນຢັນການອອກລະບົບ"
      description={`ຍັງມີລູກຄ້າ ${counts.total} ລາຍການທີ່ລໍຖ້າ Sync`}
      mobileSheet
      footer={<>
        <Button variant="neutral" onClick={() => setLogoutConfirmation(false)}>ຍົກເລີກ</Button>
        <Button onClick={confirmLogout}>ຢືນຢັນອອກລະບົບ</Button>
      </>}
    >
      <p>ຂໍ້ມູນທີ່ລໍຖ້າຈະຍັງຢູ່ໃນອຸປະກອນນີ້ ແລະຈະກັບມາ Sync ເມື່ອເຂົ້າດ້ວຍບັນຊີເດີມ.</p>
    </ModalSheet>
  </OfflineSyncContext.Provider>;
}
