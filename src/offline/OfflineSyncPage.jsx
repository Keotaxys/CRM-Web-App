import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { useAuth } from '../auth/useAuth';
import Navbar from '../components/Navbar';
import Button from '../components/ui/Button';
import GlassCard from '../components/ui/GlassCard';
import ModalSheet from '../components/ui/ModalSheet';
import Textarea from '../components/ui/Textarea';
import { getCustomerSyncReviewQueue, resolveCustomerSyncConflict } from './customerSyncApi';
import { canMutatePendingCustomer } from './offlineModel';
import { offlineCheckpointLabel, offlineStatusLabel } from './offlinePresentation';
import { useOfflineSync } from './useOfflineSync';

function safeVisibleName(record) {
  if (record.lastErrorCode === 'duplicate-other-branch') return null;
  return record.values?.name || 'ລູກຄ້າທີ່ລໍຖ້າ Sync';
}

export default function OfflineSyncPage() {
  const { claims } = useAuth();
  const {
    records, counts, lastSuccessfulSyncAt, syncing, syncNow,
    discardLocalCustomer, overrideSameBranchDuplicate,
  } = useOfflineSync();
  const [discardId, setDiscardId] = useState(null);
  const [reviews, setReviews] = useState([]);
  const [reasons, setReasons] = useState({});
  const [reviewError, setReviewError] = useState('');

  const loadReviews = async () => {
    if (claims.role !== 'admin') return;
    try {
      const result = await getCustomerSyncReviewQueue();
      setReviews(result?.reviews ?? []);
    } catch {
      setReviewError('ບໍ່ສາມາດໂຫຼດລາຍການທີ່ລໍການກວດສອບໄດ້');
    }
  };

  useEffect(() => {
    if (claims.role !== 'admin') return undefined;
    let active = true;
    getCustomerSyncReviewQueue()
      .then((result) => { if (active) setReviews(result?.reviews ?? []); })
      .catch(() => {
        if (active) setReviewError('ບໍ່ສາມາດໂຫຼດລາຍການທີ່ລໍການກວດສອບໄດ້');
      });
    return () => { active = false; };
  }, [claims.role]);

  const decide = async (operationId, decision) => {
    const reason = reasons[operationId]?.trim();
    if (!reason) return;
    setReviewError('');
    try {
      await resolveCustomerSyncConflict({ operationId, decision, reason });
      await loadReviews();
    } catch {
      setReviewError('ບັນທຶກຜົນການກວດສອບບໍ່ສຳເລັດ');
    }
  };

  return <>
    <Navbar title="ສະຖານະ Offline Sync" showBack/>
    <main className="page-content narrow offline-sync-page">
      <GlassCard padded>
        <div className="section-heading"><h2>{counts.total} ລາຍການໃນອຸປະກອນ</h2><Button busy={syncing} onClick={() => syncNow()}>{syncing ? 'ກຳລັງ Sync...' : 'ລອງ Sync ໃໝ່'}</Button></div>
        <p className="helper-text">ຂໍ້ມູນ ແລະ ຮູບຈະຍັງຢູ່ໃນອຸປະກອນຈົນກວ່າການ Sync ສຳເລັດ. ຫ້າມລົບ app ຫຼື ລ້າງຂໍ້ມູນ browser ໃນຊ່ວງນີ້.</p>
        <p className="helper-text">Sync ສຳເລັດຄັ້ງລ່າສຸດ: {lastSuccessfulSyncAt ? new Date(lastSuccessfulSyncAt).toLocaleString('lo-LA') : 'ຍັງບໍ່ມີ'}</p>
      </GlassCard>

      <section className="offline-sync-list" aria-label="ລາຍການທີ່ລໍຖ້າ Sync">
        {records.map((record) => {
          const crossBranch = record.lastErrorCode === 'duplicate-other-branch';
          const sameBranch = record.lastErrorCode === 'duplicate-same-branch'
            && record.reviewExistingCustomerId;
          return <GlassCard padded key={record.operationId} className="offline-sync-record">
            <div>
              <strong>{crossBranch ? 'ລໍການກວດສອບຈາກ Admin' : safeVisibleName(record)}</strong>
              <span className="offline-status-badge">{offlineStatusLabel(record.status)}</span>
              {!crossBranch && <small>ຂັ້ນຕອນ: {offlineCheckpointLabel(record.checkpoint)}</small>}
            </div>
            {sameBranch && <div className="offline-sync-actions">
              <Link className="ui-button ui-button--neutral ui-button--sm" to={`/customers/${record.reviewExistingCustomerId}`}>ເປີດລູກຄ້າທີ່ມີແລ້ວ</Link>
              <Button size="sm" onClick={() => overrideSameBranchDuplicate(record.customerId, record.reviewExistingCustomerId)}>ສ້າງເປັນລູກຄ້າໃໝ່</Button>
            </div>}
            {canMutatePendingCustomer(record) && <Button variant="danger" size="sm" onClick={() => setDiscardId(record.customerId)}>ລຶບຂໍ້ມູນໃນອຸປະກອນ</Button>}
          </GlassCard>;
        })}
        {records.length === 0 && <div className="page-state">ບໍ່ມີລາຍການລໍຖ້າ Sync</div>}
      </section>

      {claims.role === 'admin' && <section className="offline-review-section">
        <div className="section-heading"><h2>ລາຍການທີ່ Admin ຕ້ອງກວດສອບ</h2><span>{reviews.length}</span></div>
        {reviewError && <div className="error-banner" role="alert">{reviewError}</div>}
        {reviews.map((review) => <GlassCard padded key={review.operationId} className="offline-review-card">
          <strong>{review.proposedName}</strong>
          <p>{review.proposedPhone} · ສາຂາ {review.proposedBranchId}</p>
          <Textarea
            id={`review-reason-${review.operationId}`}
            label="ເຫດຜົນການຕັດສິນໃຈ"
            value={reasons[review.operationId] ?? ''}
            onChange={(event) => setReasons({ ...reasons, [review.operationId]: event.target.value })}
          />
          <div className="offline-sync-actions">
            <Button disabled={!reasons[review.operationId]?.trim()} onClick={() => decide(review.operationId, 'approve')}>ອະນຸມັດ</Button>
            <Button variant="danger" disabled={!reasons[review.operationId]?.trim()} onClick={() => decide(review.operationId, 'reject')}>ປະຕິເສດ</Button>
          </div>
        </GlassCard>)}
      </section>}
    </main>

    <ModalSheet
      open={Boolean(discardId)}
      onClose={() => setDiscardId(null)}
      title="ຢືນຢັນລຶບຂໍ້ມູນໃນອຸປະກອນ"
      description="ຂໍ້ມູນ ແລະ ຮູບທີ່ຍັງບໍ່ໄດ້ Sync ຈະຖືກລຶບແລະບໍ່ສາມາດກູ້ຄືນໄດ້"
      mobileSheet
      footer={<><Button variant="neutral" onClick={() => setDiscardId(null)}>ຢົກເລີກ</Button><Button variant="danger" onClick={async () => { const id = discardId; setDiscardId(null); await discardLocalCustomer(id); }}>ຢືນຢັນລຶບ</Button></>}
    ><p>ກະລຸນາລຶບສະເພາະເມື່ອທ່ານຕ້ອງການຖິ້ມລາຍການນີ້ຈິງໆ.</p></ModalSheet>
  </>;
}
