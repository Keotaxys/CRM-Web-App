import { useContext, useEffect, useState } from 'react';
import { getBlob, ref } from 'firebase/storage';
import { storage } from '../firebase/config';
import { AuthContext } from '../context/AuthContextObject';

// AuthProvider supplies a new value on logout, login, or a change in access.
// Keep blobs in memory for this login only. Each view owns its own object URL.
const photosBySession = new WeakMap();
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_ENTRIES = 24;
const MAX_AGE = 60_000;

async function downloadPhoto(session, storagePath, thumbnailId) {
  if (thumbnailId) {
    const token = await session.user.getIdToken();
    const response = await fetch('/api/customer-thumbnail', {
      method: 'POST', cache: 'no-store', redirect: 'error', mode: 'same-origin',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: thumbnailId, legacy: !storagePath }),
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (response?.status === 401 || response?.status === 403) {
      throw Object.assign(new Error('Thumbnail access denied'), { code: 'storage/unauthorized' });
    }
    if (response?.ok) {
      const blob = await response.blob();
      if (blob.type === 'image/webp' && blob.size) return blob;
    }
    // Keep older and offline deployments usable when the resize service is unavailable.
    if (!storagePath) throw new Error('Legacy thumbnail unavailable');
  }
  return getBlob(ref(storage, storagePath));
}

function readPhoto(session, storagePath, version, thumbnailId) {
  const path = thumbnailId ? 'thumbnail:' + thumbnailId + ':' + (storagePath || 'legacy') : storagePath;
  const download = () => downloadPhoto(session, storagePath, thumbnailId);
  if (session?.state !== 'approved' || !session.user?.uid || !version) return download();

  if (!photosBySession.has(session)) photosBySession.set(session, new Map());
  const cache = photosBySession.get(session);
  const entry = cache.get(path);
  if (entry?.version === version && (entry.pending || entry.expires > Date.now())) {
    cache.delete(path);
    cache.set(path, entry);
    return entry.result;
  }

  const next = { version, pending: true, size: 0 };
  next.result = download().then((blob) => {
    if (cache.get(path) !== next) return blob;
    next.pending = false;
    next.expires = Date.now() + MAX_AGE;
    next.size = blob.size;
    let bytes = 0;
    for (const item of cache.values()) bytes += item.size;
    for (const [key, item] of cache) {
      if (bytes <= MAX_BYTES && cache.size <= MAX_ENTRIES) break;
      if (!item.pending) {
        bytes -= item.size;
        cache.delete(key);
      }
    }
    return blob;
  }, (error) => {
    if (cache.get(path) === next) cache.delete(path);
    throw error;
  });
  cache.delete(path);
  cache.set(path, next);
  return next.result;
}

function safeDiagnosticText(value, fallback) {
  const text = typeof value === 'string' && value ? value : fallback;
  return text
    .replace(/customers\/[^/'"\s]+/gi, 'customers/[redacted-customer]')
    .replace(/([?&]token=)[^&\s]+/gi, '$1[redacted]')
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .slice(0, 300);
}

function managedSlot(storagePath) {
  if (storagePath?.endsWith('/customer-photo')) return 'customer-photo';
  if (storagePath?.endsWith('/place-photo')) return 'place-photo';
  if (storagePath?.endsWith('/avatar')) return 'avatar';
  return 'unknown';
}

function AuthenticatedStorageImage({ storagePath, version, session, legacyUrl, alt, className, fallback, thumbnailId }) {
  const [source, setSource] = useState('');
  useEffect(() => {
    let objectUrl = '';
    let active = true;
    readPhoto(session, storagePath, version, thumbnailId).then((blob) => {
      if (!active) return;
      objectUrl = URL.createObjectURL(blob);
      setSource(objectUrl);
    }).catch((reason) => {
      console.error('Managed image read failed', JSON.stringify({
        errorCode: safeDiagnosticText(reason?.code, 'unknown'),
        errorMessage: safeDiagnosticText(reason?.message, 'unknown error'),
        hasLegacyFallback: Boolean(legacyUrl),
        slot: managedSlot(storagePath),
      }));
      const denied = thumbnailId && /^(storage\/unauth|auth\/)/.test(reason?.code);
      if (active) setSource(denied ? '' : legacyUrl || '');
    });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [legacyUrl, storagePath, version, session, thumbnailId]);

  return source ? <img src={source} alt={alt} className={className} decoding="async"/> : fallback;
}

export default function ManagedImage({ storagePath, updatedAt, legacyUrl, alt, className, fallback = null, thumbnailId }) {
  const session = useContext(AuthContext);
  const preview = session?.state === 'approved' && typeof session.user?.getIdToken === 'function'
    && typeof AbortSignal.timeout === 'function' && thumbnailId
    && (storagePath ? storagePath === 'customers/' + thumbnailId + '/customer-photo' : legacyUrl)
    ? thumbnailId : undefined;
  if (!storagePath && !preview) return legacyUrl ? <img src={legacyUrl} alt={alt} className={className} decoding="async"/> : fallback;
  const version = updatedAt?.seconds != null
    ? `${updatedAt.seconds}:${updatedAt.nanoseconds}`
    : String(updatedAt ?? '');
  const key = JSON.stringify([session?.user?.uid, session?.claims?.role, session?.claims?.branchId, storagePath, version, preview]);
  return <AuthenticatedStorageImage key={key} thumbnailId={preview} storagePath={storagePath} version={version} session={session} legacyUrl={legacyUrl} alt={alt} className={className} fallback={fallback}/>;
}
