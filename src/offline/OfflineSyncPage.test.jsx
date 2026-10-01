import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  claims: { role: 'staff', branchId: '020' },
  discard: vi.fn(),
  getQueue: vi.fn(),
  override: vi.fn(),
  records: [],
  resolve: vi.fn(),
  sync: vi.fn(),
}));

vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../auth/useAuth', () => ({ useAuth: () => ({ claims: mocks.claims }) }));
vi.mock('./useOfflineSync', () => ({
  useOfflineSync: () => ({
    online: false,
    records: mocks.records,
    counts: { total: mocks.records.length },
    lastSuccessfulSyncAt: null,
    syncing: false,
    syncNow: mocks.sync,
    discardLocalCustomer: mocks.discard,
    overrideSameBranchDuplicate: mocks.override,
  }),
}));
vi.mock('./customerSyncApi', () => ({
  getCustomerSyncReviewQueue: mocks.getQueue,
  resolveCustomerSyncConflict: mocks.resolve,
}));

import OfflineSyncPage from './OfflineSyncPage';

const record = (overrides = {}) => ({
  operationId: '11111111-1111-4111-8111-111111111111',
  customerId: 'local-customer',
  values: { name: 'Local Customer' },
  status: 'pending',
  checkpoint: 'local_saved',
  attemptCount: 0,
  lastErrorCode: null,
  ...overrides,
});

describe('OfflineSyncPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.claims = { role: 'staff', branchId: '020' };
    mocks.records = [record()];
    mocks.getQueue.mockResolvedValue({ reviews: [] });
    mocks.sync.mockResolvedValue({ completed: 0 });
  });

  it('shows Lao status, retries manually and confirms destructive local discard', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><OfflineSyncPage /></MemoryRouter>);

    expect(screen.getByText('ລໍຖ້າ Sync')).toBeInTheDocument();
    expect(screen.getByText('Local Customer')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'ລອງ Sync ໃໝ່' }));
    expect(mocks.sync).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'ລຶບຂໍ້ມູນໃນອຸປະກອນ' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('ບໍ່ສາມາດກູ້ຄືນ');
    await user.click(screen.getByRole('button', { name: 'ຢືນຢັນລຶບ' }));
    expect(mocks.discard).toHaveBeenCalledWith('local-customer');
  });

  it('offers a same-branch customer link/override but hides cross-branch identifiers', async () => {
    const user = userEvent.setup();
    mocks.records = [
      record({
        customerId: 'same-local', status: 'needs_review',
        lastErrorCode: 'duplicate-same-branch', reviewExistingCustomerId: 'existing-own',
      }),
      record({
        customerId: 'foreign-local', status: 'needs_review',
        lastErrorCode: 'duplicate-other-branch', reviewExistingCustomerId: null,
        values: { name: 'Do not render me' },
      }),
    ];
    render(<MemoryRouter><OfflineSyncPage /></MemoryRouter>);

    expect(screen.getByRole('link', { name: 'ເປີດລູກຄ້າທີ່ມີແລ້ວ' })).toHaveAttribute('href', '/customers/existing-own');
    await user.click(screen.getByRole('button', { name: 'ສ້າງເປັນລູກຄ້າໃໝ່' }));
    expect(mocks.override).toHaveBeenCalledWith('same-local', 'existing-own');
    expect(screen.getByText('ລໍການກວດສອບຈາກ Admin')).toBeInTheDocument();
    expect(screen.queryByText('Do not render me')).not.toBeInTheDocument();
    expect(screen.queryByText('foreign-local')).not.toBeInTheDocument();
  });

  it('does not offer local discard after synchronization has been attempted', () => {
    mocks.records = [record({ attemptCount: 1, lastErrorCode: 'unavailable' })];
    render(<MemoryRouter><OfflineSyncPage /></MemoryRouter>);

    expect(screen.queryByRole('button', { name: 'ລຶບຂໍ້ມູນໃນອຸປະກອນ' }))
      .not.toBeInTheDocument();
  });

  it('requires an Admin reason before approving a cross-branch review', async () => {
    const user = userEvent.setup();
    mocks.claims = { role: 'admin', branchId: null };
    mocks.records = [];
    mocks.getQueue.mockResolvedValue({ reviews: [{
      operationId: '11111111-1111-4111-8111-111111111111',
      proposedCustomerId: 'customer-a', proposedBranchId: '020',
      proposedName: 'Reviewed Customer', proposedPhone: '02055551234', conflicts: [],
    }] });
    mocks.resolve.mockResolvedValue({ status: 'approved' });
    render(<MemoryRouter><OfflineSyncPage /></MemoryRouter>);

    expect(await screen.findByText('Reviewed Customer')).toBeInTheDocument();
    const approve = screen.getByRole('button', { name: 'ອະນຸມັດ' });
    expect(approve).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: 'ເຫດຜົນການຕັດສິນໃຈ' }), 'ກວດສອບແລ້ວເປັນຄົນລະລາຍ');
    await user.click(approve);
    expect(mocks.resolve).toHaveBeenCalledWith(expect.objectContaining({
      decision: 'approve', reason: 'ກວດສອບແລ້ວເປັນຄົນລະລາຍ',
    }));
  });
});
