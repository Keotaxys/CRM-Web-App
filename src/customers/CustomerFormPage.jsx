import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import Navbar from '../components/Navbar';
import { useOfflineSync } from '../offline/useOfflineSync';
import {
  canonicalizeCustomerSyncPayload,
  canMutatePendingCustomer,
  createPendingCustomerRecord,
  digestCanonicalPayload,
  withPendingCustomerEdit,
} from '../offline/offlineModel';
import { customerImagePath } from '../shared/imagePaths';
import {
  abortCustomerUploads,
  changeCustomerStatus,
  getCustomer,
  offlineCustomerValues,
  reserveCustomerId,
  reserveCustomerSyncOperationId,
  subscribeCustomerCategories,
  updateCustomer,
} from '../services/customersService';
import { prepareImage, uploadPreparedImage } from '../services/imageService';
import { syncLegacyCustomer } from '../services/webhookService';
import CustomerForm from './CustomerForm';

const ERROR_MESSAGES = Object.freeze({
  'image-processing': 'ຈັດການຮູບບໍ່ສຳເລັດ. ກະລຸນາເລືອກຮູບ JPEG, PNG, WebP, HEIC ຫຼື HEIF ແລ້ວລອງໃໝ່.',
  'image-upload': 'ອັບໂຫຼດຮູບບໍ່ສຳເລັດ. ກະລຸນາກວດອິນເຕີເນັດແລ້ວລອງໃໝ່.',
  'local-save': 'ບັນທຶກຂໍ້ມູນໄວ້ໃນອຸປະກອນບໍ່ສຳເລັດ. ກະລຸນາກວດພື້ນທີ່ຈັດເກັບແລ້ວລອງໃໝ່.',
  'local-edit-blocked': 'ຂໍ້ມູນນີ້ເລີ່ມ Sync ແລ້ວ ຈຶ່ງຍັງບໍ່ສາມາດແກ້ໄຂໃນອຸປະກອນໄດ້. ກະລຸນາລໍຖ້າໃຫ້ Sync ສຳເລັດ ຫຼື ລອງໃໝ່.',
  'customer-save': 'ບັນທຶກຂໍ້ມູນລູກຄ້າບໍ່ສຳເລັດ. ກະລຸນາລອງໃໝ່.',
});

const CLEANUP_WARNING = ' ການລ້າງຂໍ້ມູນຄ້າງບໍ່ສຳເລັດ; ກະລຸນາແຈ້ງຜູ້ດູແລລະບົບ.';

const IMAGE_SLOTS = Object.freeze([
  ['customerPhoto', 'customer-photo'],
  ['placePhoto', 'place-photo'],
]);

function safeDiagnosticText(value, fallback) {
  const text = typeof value === 'string' && value ? value : fallback;
  return text
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .replace(/customers\/[^/'"\s]+/gi, 'customers/[redacted-customer]')
    .replace(/([?&]token=)[^&\s]+/gi, '$1[redacted]')
    .slice(0, 300);
}

function imageDiagnostics(files = {}, preparedFiles = {}) {
  return IMAGE_SLOTS.flatMap(([key, slot]) => {
    const original = files[key];
    if (!original) return [];
    const processed = preparedFiles[key];
    return [{
      originalSize: Number.isFinite(original.size) ? original.size : null,
      originalType: original.type || '(blank)',
      processedSize: Number.isFinite(processed?.size) ? processed.size : null,
      processedType: processed?.type || null,
      slot,
    }];
  });
}

function errorDiagnostics(reason) {
  return {
    errorCode: safeDiagnosticText(reason?.code, 'unknown'),
    errorMessage: safeDiagnosticText(reason?.message, 'unknown error'),
  };
}

async function prepareSelectedImages(files = {}) {
  const prepared = {};

  // Process sequentially to avoid decoding two large mobile photos in memory at once.
  if (files.customerPhoto) {
    prepared.customerPhoto = await prepareImage(files.customerPhoto);
  }

  if (files.placePhoto) {
    prepared.placePhoto = await prepareImage(files.placePhoto);
  }

  return prepared;
}

function blobArrayBuffer(blob) {
  if (typeof blob?.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result), { once: true });
    reader.addEventListener('error', () => reject(reader.error), { once: true });
    reader.readAsArrayBuffer(blob);
  });
}

async function imageChecksum(blob, cryptoImpl = globalThis.crypto) {
  if (!cryptoImpl?.subtle?.digest) throw new Error('Web Crypto SHA-256 is unavailable');
  const digest = await cryptoImpl.subtle.digest('SHA-256', await blobArrayBuffer(blob));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function prepareLocalImages(customerId, files = {}, existing = null) {
  const images = { customerPhoto: null, placePhoto: null };
  const expectedImages = { customerPhoto: null, placePhoto: null };
  for (const [slot, pathSlot] of [['customerPhoto', 'customer'], ['placePhoto', 'place']]) {
    const selected = files[slot] ?? null;
    if (!selected) continue;
    if (selected === existing?.images?.[slot] && existing.record.imageRefs?.[slot]) {
      images[slot] = selected;
      expectedImages[slot] = existing.record.imageRefs[slot];
      continue;
    }
    const prepared = await prepareImage(selected);
    images[slot] = prepared;
    expectedImages[slot] = {
      path: customerImagePath(customerId, pathSlot),
      type: prepared.type,
      size: prepared.size,
      checksum: await imageChecksum(prepared),
    };
  }
  return { images, expectedImages };
}

async function uploadCustomerImages(customerId, preparedFiles, onUploaded = () => {}) {
  const images = {};

  if (preparedFiles.customerPhoto) {
    const uploaded = await uploadPreparedImage(
      customerImagePath(customerId, 'customer'),
      preparedFiles.customerPhoto,
    );
    onUploaded();
    images.imageUrl = '';
    images.imageStoragePath = uploaded.path;
  }

  if (preparedFiles.placePhoto) {
    const uploaded = await uploadPreparedImage(
      customerImagePath(customerId, 'place'),
      preparedFiles.placePhoto,
    );
    onUploaded();
    images.placeImageUrl = '';
    images.placeImageStoragePath = uploaded.path;
  }

  return images;
}

export default function CustomerFormPage() {
  const { id } = useParams();
  const edit = Boolean(id);
  const identity = useAuth();
  const {
    editLocalCustomer,
    getLocalCustomer,
    records,
    saveLocalCustomer,
    syncNow,
  } = useOfflineSync();
  const navigate = useNavigate();
  const [initial, setInitial] = useState(null);
  const [initialFiles, setInitialFiles] = useState({});
  const [localPending, setLocalPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const reservedCustomerId = useRef(null);
  const reservedOperationId = useRef(null);

  useEffect(() => {
    if (!edit) {
      setLocalPending(null);
      setInitialFiles({});
      setInitial({});
      return;
    }

    let active = true;
    (async () => {
      const local = await getLocalCustomer(id);
      if (!active) return;
      if (local) {
        setLocalPending(local);
        setInitial({ id, ...local.record.values });
        setInitialFiles(local.images);
        return;
      }
      setLocalPending(null);
      setInitialFiles({});
      const remote = await getCustomer(id);
      if (!active) return;
      if (!remote) throw new Error('Customer not found');
      setInitial(remote);
    })().catch(() => {
      if (active) setError('ບໍ່ພົບລູກຄ້າ');
    });
    return () => { active = false; };
  }, [edit, getLocalCustomer, id]);

  const submit = async (values, files) => {
    if (submitting.current) return;

    submitting.current = true;
    setBusy(true);
    setError('');

    let stage = 'image-processing';
    let customerId = edit ? id : null;
    let uploadedEditImage = false;
    let preparedFiles = {};

    try {
      if (!edit || localPending) {
        if (localPending && !canMutatePendingCustomer(localPending.record)) {
          stage = 'local-edit-blocked';
          throw new Error('Pending customer edit is locked after synchronization starts');
        }
        customerId = edit ? id : (reservedCustomerId.current || reserveCustomerId());
        reservedCustomerId.current = customerId;
        const operationId = edit
          ? localPending.record.operationId
          : (reservedOperationId.current || reserveCustomerSyncOperationId());
        reservedOperationId.current = operationId;
        const prepared = await prepareLocalImages(customerId, files, localPending);
        preparedFiles = prepared.images;
        const localValues = offlineCustomerValues(values, identity);
        const canonical = canonicalizeCustomerSyncPayload({
          customerId,
          values: localValues,
          expectedImages: prepared.expectedImages,
        });
        const payloadDigest = await digestCanonicalPayload(canonical);
        const now = Date.now();
        const record = localPending
          ? withPendingCustomerEdit(localPending.record, {
            values: localValues,
            imageRefs: prepared.expectedImages,
            payloadDigest,
            now,
          })
          : createPendingCustomerRecord({
            operationId,
            customerId,
            ownerUid: identity.user.uid,
            ownerRoleAtCreate: identity.claims.role,
            ownerBranchIdAtCreate: localValues.branchId,
            values: localValues,
            imageRefs: prepared.expectedImages,
            payloadDigest,
            now,
          });
        stage = 'local-save';
        const save = localPending ? editLocalCustomer : saveLocalCustomer;
        await save({ record, images: prepared.images });
        navigate(`/customers/${customerId}`);
        syncNow().catch(() => {});
        return;
      }

      preparedFiles = await prepareSelectedImages(files);

      stage = 'image-upload';
      const images = await uploadCustomerImages(
        customerId,
        preparedFiles,
        () => {
          if (edit) uploadedEditImage = true;
        },
      );

      stage = 'customer-save';
      const statusChanged = initial.status !== values.status;
      const editableValues = { ...values };
      if ((initial.category ?? null) === (values.category ?? null)) delete editableValues.category;

      if (statusChanged) delete editableValues.status;

      await updateCustomer(customerId, { ...editableValues, ...images }, identity);

      if (statusChanged) {
        await changeCustomerStatus(customerId, values.status, identity);
      }

      syncLegacyCustomer(customerId, 'updated')
        .catch((reason) => console.error('Legacy sync failed', reason));
      navigate(`/customers/${customerId}`);
    } catch (reason) {
      console.error('Customer save flow failed', {
        ...errorDiagnostics(reason),
        flow: edit ? (localPending ? 'pending-edit' : 'edit') : 'create',
        images: imageDiagnostics(files, preparedFiles),
        stage,
      });
      let cleanupFailed = false;

      try {
        if (edit && !localPending && uploadedEditImage) {
          await abortCustomerUploads(customerId);
        }
      } catch (cleanupError) {
        cleanupFailed = true;
        console.error('Customer save cleanup failed', errorDiagnostics(cleanupError));
      }

      setError(`${ERROR_MESSAGES[stage] ?? ERROR_MESSAGES['customer-save']}${cleanupFailed ? CLEANUP_WARNING : ''}`);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <Navbar title={edit ? 'ແກ້ໄຂລູກຄ້າ' : 'ເພີ່ມລູກຄ້າ'} showBack />
      <main className="page-content narrow">
        {error && <div className="error-banner" role="alert">{error}</div>}
        {initial ? (
          <CustomerForm
            key={id || 'new'}
            initial={initial}
            initialFiles={initialFiles}
            branchId={identity.claims.branchId}
            records={records}
            subscribeCategories={subscribeCustomerCategories}
            onSubmit={submit}
            busy={busy}
            admin={identity.claims.role === 'admin'}
          />
        ) : (
          <div className="page-state">ກຳລັງໂຫຼດ...</div>
        )}
      </main>
    </>
  );
}
