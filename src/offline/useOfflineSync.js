import { useContext } from 'react';

import { OfflineSyncContext } from './OfflineSyncContext';

export function useOfflineSync() {
  const value = useContext(OfflineSyncContext);
  if (!value) throw new Error('useOfflineSync must be used inside OfflineSyncProvider');
  return value;
}
