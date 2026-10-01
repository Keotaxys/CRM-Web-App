export const OFFLINE_STATUS_LABELS = Object.freeze({
  pending: 'ລໍຖ້າ Sync',
  syncing: 'ກຳລັງ Sync',
  partial: 'Sync ບໍ່ຄົບ',
  needs_review: 'ຕ້ອງກວດສອບ',
  failed: 'Sync ບໍ່ສຳເລັດ',
  synced: 'Sync ສຳເລັດ',
});

export function offlineStatusLabel(status) {
  return OFFLINE_STATUS_LABELS[status] ?? 'ລໍຖ້າ Sync';
}

const CHECKPOINT_LABELS = Object.freeze({
  local_saved: 'ບັນທຶກໃນອຸປະກອນແລ້ວ',
  preflight_complete: 'ກວດຂໍ້ມູນແລ້ວ',
  server_prepared: 'ກຽມຂໍ້ມູນໃນເຊີເວີແລ້ວ',
  customer_photo_verified: 'ກວດຮູບລູກຄ້າແລ້ວ',
  place_photo_verified: 'ກວດຮູບສະຖານທີ່ແລ້ວ',
  finalized: 'ບັນທຶກຂໍ້ມູນຫຼັກແລ້ວ',
  read_back_verified: 'ກວດຂໍ້ມູນປາຍທາງແລ້ວ',
  legacy_notified: 'ປະສານລະບົບເກົ່າແລ້ວ',
  local_cleanup_complete: 'ສຳເລັດ',
});

export function offlineCheckpointLabel(checkpoint) {
  return CHECKPOINT_LABELS[checkpoint] ?? 'ກຳລັງກວດສອບ';
}

export function composeCustomers(remoteCustomers = [], localCustomers = []) {
  const composed = new Map(remoteCustomers.map((customer) => [customer.id, customer]));
  for (const local of localCustomers) {
    const record = local?.record;
    if (!record?.customerId || !record.values) continue;
    const remote = composed.get(record.customerId) ?? {};
    composed.set(record.customerId, {
      ...remote,
      ...record.values,
      id: record.customerId,
      localPending: true,
      syncStatus: record.status,
      syncCheckpoint: record.checkpoint,
      localImages: local.images ?? {},
    });
  }
  return [...composed.values()];
}
