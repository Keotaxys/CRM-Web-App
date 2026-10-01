import { Link } from 'react-router-dom';
import { useOfflineSync } from './useOfflineSync';

export default function ConnectivityBanner() {
  const { online, counts } = useOfflineSync();
  if (online && counts.total === 0) return null;

  return <div className={`connectivity-banner ${online ? 'is-pending' : 'is-offline'}`} role="status">
    <span className="material-symbols-outlined" aria-hidden="true">{online ? 'sync' : 'cloud_off'}</span>
    <span>{online ? 'ມີຂໍ້ມູນລໍຖ້າ Sync' : 'ອອຟໄລນ໌: ຂໍ້ມູນຈະຖືກບັນທຶກໄວ້ໃນອຸປະກອນ'}</span>
    {counts.total > 0 && <Link to="/offline-sync">{counts.total} ລາຍການ</Link>}
  </div>;
}
