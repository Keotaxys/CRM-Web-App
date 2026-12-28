import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CUSTOMER_STATUSES } from '../shared/constants';
import ManagedImage from './ManagedImage';
import ContactActions from './ContactActions';
import CustomSelect from './ui/CustomSelect';
import GlassCard from './ui/GlassCard';
import LocalBlobImage from '../offline/LocalBlobImage';
import { offlineStatusLabel } from '../offline/offlinePresentation';

const statusOptions = CUSTOMER_STATUSES.map((value) => ({ value, label: value }));

export default function CustomerCard({ customer, onStatusChange }) {
  const photoLink = useRef(null);
  const [nearby, setNearby] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      setNearby(entries[entries.length - 1].isIntersecting);
    }, { rootMargin: '240px 0px' });
    observer.observe(photoLink.current);
    return () => observer.disconnect();
  }, []);

  const imageFallback = <div className="image-placeholder"><span className="material-symbols-outlined">person</span></div>;
  return <GlassCard as="article" className="customer-card">
    <Link ref={photoLink} to={`/customers/${customer.id}`} className="customer-image-wrap" aria-label={customer.name}>
      {!nearby ? imageFallback : customer.localImages?.customerPhoto
        ? <LocalBlobImage blob={customer.localImages.customerPhoto} alt={customer.name} fallback={imageFallback}/>
        : <ManagedImage thumbnailId={customer.id} storagePath={customer.imageStoragePath} updatedAt={customer.updatedAt} legacyUrl={customer.imageUrl} alt={customer.name} fallback={imageFallback}/>}
      {customer.priority !== 'ທົ່ວໄປ' && <span className={`priority priority-${customer.priority === 'VIP' ? 'vip' : 'urgent'}`}>{customer.priority}</span>}
    </Link>
    <div className="p-4"><Link to={`/customers/${customer.id}`}><h2 className="font-extrabold truncate">{customer.name}</h2><p className="muted text-xs mt-1 truncate">{customer.phone}</p></Link>
      {customer.category && <p className="customer-category-tag truncate" title={customer.category}>{customer.category}</p>}
      {customer.localPending
        ? <span className="offline-status-badge">{offlineStatusLabel(customer.syncStatus)}</span>
        : <CustomSelect id={`customer-${customer.id}-status`} ariaLabel={`ປ່ຽນສະຖານະຂອງ ${customer.name}`} value={customer.status} onChange={(nextValue) => onStatusChange(customer.id, nextValue)} options={statusOptions} compact />}
      <ContactActions customer={customer} size="compact" />
    </div>
  </GlassCard>;
}
