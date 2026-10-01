const CHECKPOINTS = [
  'local_saved',
  'preflight_complete',
  'server_prepared',
  'customer_photo_verified',
  'place_photo_verified',
  'finalized',
  'read_back_verified',
  'legacy_notified',
  'local_cleanup_complete',
];
const CHECKPOINT_INDEX = new Map(CHECKPOINTS.map((checkpoint, index) => [checkpoint, index]));
const LEASE_MS = 60_000;
const inFlight = new Map();

function timestamp(now) {
  const value = typeof now === 'function' ? now() : now;
  return Number.isFinite(value) ? value : Date.now();
}

function atLeast(record, checkpoint) {
  return (CHECKPOINT_INDEX.get(record.checkpoint) ?? -1) >= CHECKPOINT_INDEX.get(checkpoint);
}

function syncError(error) {
  if (typeof error?.code === 'string' && typeof error?.retryable === 'boolean') {
    return { code: error.code, retryable: error.retryable };
  }
  return { code: 'unavailable', retryable: true };
}

async function transition(repository, ownerUid, customerId, patch, now) {
  return repository.updatePendingCustomer(ownerUid, customerId, (record) => ({
    ...record,
    ...patch,
    updatedAtLocal: timestamp(now),
  }));
}

function prepareRequest(record) {
  return {
    operationId: record.operationId,
    customerId: record.customerId,
    values: record.values,
    expectedImages: record.imageRefs,
    payloadDigest: record.payloadDigest,
    ...(record.sameBranchDuplicateOverride
      ? { sameBranchDuplicateOverride: record.sameBranchDuplicateOverride }
      : {}),
  };
}

function finalizeRequest(record) {
  return {
    operationId: record.operationId,
    customerId: record.customerId,
    payloadDigest: record.payloadDigest,
  };
}

async function uploadSlot({ record, images, slot, checkpoint, repository, upload, now }) {
  if (atLeast(record, checkpoint)) return record;
  const manifest = record.imageRefs?.[slot] ?? null;
  if (manifest) {
    const blob = images?.[slot];
    if (!blob) {
      throw Object.assign(new Error('Prepared local image is missing'), {
        code: 'failed-precondition', retryable: false,
      });
    }
    const result = await upload(manifest.path, blob, {
      customMetadata: {
        operationId: record.operationId,
        slot,
        clientSha256: manifest.checksum,
      },
    });
    if (result?.path !== manifest.path) {
      throw Object.assign(new Error('Managed upload path did not match'), {
        code: 'failed-precondition', retryable: false,
      });
    }
  }
  return transition(repository, record.ownerUid, record.customerId, {
    status: 'syncing', checkpoint, lastErrorCode: null,
  }, now);
}

export async function syncPendingCustomer({
  ownerUid,
  customerId,
  repository,
  api,
  upload,
  notifyLegacy = async () => undefined,
  now = Date.now,
}) {
  const stored = await repository.getPendingCustomer(ownerUid, customerId);
  if (!stored) return { status: 'skipped', customerId };
  let { record, images } = stored;
  if (record.ownerUid !== ownerUid) return { status: 'skipped', customerId };

  try {
    record = await transition(repository, ownerUid, customerId, {
      status: 'syncing',
      attemptCount: (record.attemptCount ?? 0) + 1,
      lastAttemptAt: timestamp(now),
      lastErrorCode: null,
    }, now);

    if (!atLeast(record, 'preflight_complete')) {
      const result = await api.prepareCustomerSync(prepareRequest(record));
      if (result?.status === 'needs_review') {
        await transition(repository, ownerUid, customerId, {
          status: 'needs_review',
          lastErrorCode: result.reason,
          reviewExistingCustomerId: result.reason === 'duplicate-same-branch'
            ? result.existingCustomerId
            : null,
        }, now);
        return { status: 'needs_review', customerId, reason: result.reason };
      }
      if (result?.status === 'complete') {
        record = await transition(repository, ownerUid, customerId, {
          status: 'syncing', checkpoint: 'read_back_verified', lastErrorCode: null,
        }, now);
      } else if (result?.status !== 'prepared' || result.customerId !== customerId) {
        throw Object.assign(new Error('Prepare response was not verified'), {
          code: 'failed-precondition', retryable: false,
        });
      } else {
        record = await transition(repository, ownerUid, customerId, {
          status: 'syncing', checkpoint: 'preflight_complete', lastErrorCode: null,
          reviewExistingCustomerId: null,
        }, now);
      }
    }

    if (!atLeast(record, 'server_prepared')) {
      record = await transition(repository, ownerUid, customerId, {
        status: 'syncing', checkpoint: 'server_prepared', lastErrorCode: null,
      }, now);
    }
    record = await uploadSlot({
      record, images, slot: 'customerPhoto', checkpoint: 'customer_photo_verified',
      repository, upload, now,
    });
    record = await uploadSlot({
      record, images, slot: 'placePhoto', checkpoint: 'place_photo_verified',
      repository, upload, now,
    });

    if (!atLeast(record, 'read_back_verified')) {
      const result = await api.finalizeCustomerSync(finalizeRequest(record));
      if (result?.status !== 'complete' || result.customerId !== customerId) {
        throw Object.assign(new Error('Finalize response was not verified'), {
          code: 'failed-precondition', retryable: false,
        });
      }
      record = await transition(repository, ownerUid, customerId, {
        status: 'syncing', checkpoint: 'finalized', lastErrorCode: null,
      }, now);
      record = await transition(repository, ownerUid, customerId, {
        status: 'synced', checkpoint: 'read_back_verified', lastErrorCode: null,
      }, now);
    }
    if (!atLeast(record, 'legacy_notified')) {
      try {
        await notifyLegacy(customerId, 'created');
      } catch {
        // Legacy notification is best-effort and cannot invalidate verified Customer data.
      }
      record = await transition(repository, ownerUid, customerId, {
        status: 'synced', checkpoint: 'legacy_notified', lastErrorCode: null,
      }, now);
    }
    if (!atLeast(record, 'local_cleanup_complete')) {
      record = await transition(repository, ownerUid, customerId, {
        status: 'synced', checkpoint: 'local_cleanup_complete', lastErrorCode: null,
      }, now);
    }
    await repository.discardPendingCustomer(ownerUid, customerId);
    return { status: 'complete', customerId };
  } catch (error) {
    const normalized = syncError(error);
    const current = await repository.getPendingCustomer(ownerUid, customerId);
    if (!current) return { status: 'failed', customerId, code: normalized.code };
    const partial = atLeast(current.record, 'server_prepared');
    const status = normalized.retryable ? (partial ? 'partial' : 'pending') : 'failed';
    await transition(repository, ownerUid, customerId, {
      status,
      lastErrorCode: normalized.code,
    }, now);
    return { status, customerId, code: normalized.code };
  }
}

async function runWithLease(options, record) {
  const key = `${options.ownerUid}::${record.operationId}`;
  if (inFlight.has(key)) return { status: 'skipped', customerId: record.customerId };
  const work = (async () => {
    const now = timestamp(options.now);
    const acquired = await options.repository.acquireSyncLease(
      options.ownerUid,
      record.operationId,
      { holderId: options.holderId, now, leaseMs: LEASE_MS },
    );
    if (!acquired) return { status: 'skipped', customerId: record.customerId };
    try {
      return await syncPendingCustomer({
        ...options, customerId: record.customerId, now,
      });
    } finally {
      await options.repository.releaseSyncLease(
        options.ownerUid, record.operationId, options.holderId,
      );
    }
  })();
  inFlight.set(key, work);
  try {
    return await work;
  } finally {
    inFlight.delete(key);
  }
}

export async function runPendingCustomerSync(options) {
  const records = await options.repository.listPendingCustomers(options.ownerUid);
  const summary = {
    attempted: records.length,
    completed: 0,
    needsReview: 0,
    failed: 0,
    skipped: 0,
    results: [],
  };
  for (const record of records) {
    const result = await runWithLease(options, record);
    summary.results.push(result);
    if (result.status === 'complete') summary.completed += 1;
    else if (result.status === 'needs_review') summary.needsReview += 1;
    else if (result.status === 'skipped') summary.skipped += 1;
    else summary.failed += 1;
  }
  return summary;
}
