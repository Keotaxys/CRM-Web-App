import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const serviceMocks = vi.hoisted(() => ({
  abortCustomerUploads: vi.fn(),
  changeCustomerStatus: vi.fn(),
  createCustomer: vi.fn(),
  files: {},
  getCustomer: vi.fn(),
  prepareImage: vi.fn(),
  reserveCustomerId: vi.fn(),
  reserveCustomerSyncOperationId: vi.fn(),
  rollbackCustomerCreate: vi.fn(),
  syncLegacyCustomer: vi.fn(),
  updateCustomer: vi.fn(),
  uploadManagedImage: vi.fn(),
  uploadPreparedImage: vi.fn(),
  values: { name: 'Test Customer', phone: '02055551234', status: 'ໃໝ່' },
}));

const offlineMocks = vi.hoisted(() => ({
  editLocalCustomer: vi.fn(),
  getLocalCustomer: vi.fn(),
  saveLocalCustomer: vi.fn(),
  syncNow: vi.fn(),
}));

vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('./CustomerForm', () => ({
  default: ({ onSubmit, initial, initialFiles }) => <>
    <span data-testid="initial-name">{initial?.name ?? ''}</span>
    <span data-testid="initial-images">{Object.values(initialFiles ?? {}).filter(Boolean).length}</span>
    <button type="button" onClick={() => onSubmit(serviceMocks.values, serviceMocks.files)}>
      ບັນທຶກລູກຄ້າ
    </button>
  </>,
}));
vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({
    user: { uid: 'u1' },
    claims: { role: 'staff', branchId: '010', accountStatus: 'approved' },
  }),
}));
vi.mock('../offline/useOfflineSync', () => ({
  useOfflineSync: () => offlineMocks,
}));
vi.mock('../services/customersService', () => ({
  abortCustomerUploads: serviceMocks.abortCustomerUploads,
  changeCustomerStatus: serviceMocks.changeCustomerStatus,
  createCustomer: serviceMocks.createCustomer,
  getCustomer: serviceMocks.getCustomer,
  reserveCustomerId: serviceMocks.reserveCustomerId,
  reserveCustomerSyncOperationId: serviceMocks.reserveCustomerSyncOperationId,
  subscribeCustomerCategories: vi.fn(),
  offlineCustomerValues: (values, identity) => ({
    ...values,
    branchId: identity.claims.role === 'admin' ? values.branchId : identity.claims.branchId,
  }),
  rollbackCustomerCreate: serviceMocks.rollbackCustomerCreate,
  updateCustomer: serviceMocks.updateCustomer,
}));
vi.mock('../services/imageService', () => ({
  prepareImage: serviceMocks.prepareImage,
  uploadManagedImage: serviceMocks.uploadManagedImage,
  uploadPreparedImage: serviceMocks.uploadPreparedImage,
}));
vi.mock('../services/webhookService', () => ({ syncLegacyCustomer: serviceMocks.syncLegacyCustomer }));

import CustomerFormPage from './CustomerFormPage';

function renderPage(path = '/customers/new') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/customers/new" element={<CustomerFormPage />} />
        <Route path="/customers/:id/edit" element={<CustomerFormPage />} />
        <Route path="/customers/:id" element={<div>customer detail</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

describe('CustomerFormPage create flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serviceMocks.files = {};
    serviceMocks.values = { name: 'Test Customer', phone: '02055551234', status: 'ໃໝ່' };
    serviceMocks.reserveCustomerId.mockReturnValue('c1');
    serviceMocks.reserveCustomerSyncOperationId.mockReturnValue('11111111-1111-4111-8111-111111111111');
    serviceMocks.createCustomer.mockResolvedValue('c1');
    serviceMocks.prepareImage.mockImplementation(async (selectedFile) => selectedFile);
    serviceMocks.uploadManagedImage.mockResolvedValue({ path: 'customers/c1/customer-photo' });
    serviceMocks.uploadPreparedImage.mockResolvedValue({ path: 'customers/c1/customer-photo' });
    serviceMocks.updateCustomer.mockResolvedValue(undefined);
    serviceMocks.rollbackCustomerCreate.mockResolvedValue({ rolledBack: true });
    serviceMocks.abortCustomerUploads.mockResolvedValue(undefined);
    serviceMocks.syncLegacyCustomer.mockResolvedValue(undefined);
    offlineMocks.getLocalCustomer.mockResolvedValue(null);
    offlineMocks.saveLocalCustomer.mockResolvedValue(undefined);
    offlineMocks.editLocalCustomer.mockResolvedValue(undefined);
    offlineMocks.syncNow.mockResolvedValue({ completed: 0 });
  });

  it('persists a stable local record before attempting sync and never creates Firestore directly', async () => {
    const user = userEvent.setup();
    serviceMocks.values = {
      name: 'Offline Customer', phone: '02055551234', status: 'ໃໝ່', priority: 'ທົ່ວໄປ', category: 'Market',
    };
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'ບັນທຶກລູກຄ້າ' }));

    await waitFor(() => expect(offlineMocks.saveLocalCustomer).toHaveBeenCalledOnce());
    expect(offlineMocks.saveLocalCustomer.mock.calls[0][0]).toMatchObject({
      record: {
        operationId: '11111111-1111-4111-8111-111111111111',
        customerId: 'c1',
        ownerUid: 'u1',
        checkpoint: 'local_saved',
        values: { branchId: '010', category: 'Market' },
      },
    });
    expect(offlineMocks.saveLocalCustomer.mock.invocationCallOrder[0])
      .toBeLessThan(offlineMocks.syncNow.mock.invocationCallOrder[0]);
    expect(serviceMocks.createCustomer).not.toHaveBeenCalled();
    expect(serviceMocks.uploadPreparedImage).not.toHaveBeenCalled();
    expect(serviceMocks.rollbackCustomerCreate).not.toHaveBeenCalled();
    expect(await screen.findByText('customer detail')).toBeInTheDocument();
  });

  it('retains the form on local quota failure and reuses stable ids on retry', async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    offlineMocks.saveLocalCustomer
      .mockRejectedValueOnce(new DOMException('quota full', 'QuotaExceededError'))
      .mockResolvedValueOnce(undefined);
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'ບັນທຶກລູກຄ້າ' }));

    const feedback = await screen.findByRole('alert');
    expect(feedback).toHaveTextContent('ພື້ນທີ່ຈັດເກັບ');
    expect(feedback).toHaveClass('error-banner');
    expect(screen.getByRole('button', { name: 'ບັນທຶກລູກຄ້າ' })).toBeInTheDocument();
    expect(offlineMocks.syncNow).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'ບັນທຶກລູກຄ້າ' }));
    await waitFor(() => expect(offlineMocks.saveLocalCustomer).toHaveBeenCalledTimes(2));
    expect(offlineMocks.saveLocalCustomer.mock.calls[0][0].record.customerId)
      .toBe(offlineMocks.saveLocalCustomer.mock.calls[1][0].record.customerId);
    expect(offlineMocks.saveLocalCustomer.mock.calls[0][0].record.operationId)
      .toBe(offlineMocks.saveLocalCustomer.mock.calls[1][0].record.operationId);
    expect(serviceMocks.reserveCustomerId).toHaveBeenCalledOnce();
    expect(serviceMocks.reserveCustomerSyncOperationId).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it('processes every selected image before creating the customer document', async () => {
    const user = userEvent.setup();
    const customerPhoto = new File(['customer'], 'customer.jpg', { type: 'image/jpeg' });
    const placePhoto = new File(['place'], 'place.heic', { type: 'image/heic' });
    serviceMocks.files = { customerPhoto, placePhoto };
    serviceMocks.prepareImage
      .mockResolvedValueOnce(customerPhoto)
      .mockRejectedValueOnce(new Error('cannot decode'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'ບັນທຶກລູກຄ້າ' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('ຈັດການຮູບ');
    expect(serviceMocks.prepareImage).toHaveBeenNthCalledWith(1, customerPhoto);
    expect(serviceMocks.prepareImage).toHaveBeenNthCalledWith(2, placePhoto);
    expect(serviceMocks.createCustomer).not.toHaveBeenCalled();
    expect(serviceMocks.rollbackCustomerCreate).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('stores one prepared image locally with a deterministic managed path and checksum', async () => {
    const user = userEvent.setup();
    const selected = new File(['photo'], 'customer.jpg', { type: 'image/jpeg' });
    const prepared = new File(['prepared'], 'customer.jpg', { type: 'image/jpeg' });
    serviceMocks.files = { customerPhoto: selected };
    serviceMocks.prepareImage.mockResolvedValueOnce(prepared);
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'ບັນທຶກລູກຄ້າ' }));

    await waitFor(() => expect(offlineMocks.saveLocalCustomer).toHaveBeenCalledOnce());
    expect(offlineMocks.saveLocalCustomer.mock.calls[0][0]).toMatchObject({
      images: { customerPhoto: prepared, placePhoto: null },
      record: {
        imageRefs: {
          customerPhoto: {
            path: 'customers/c1/customer-photo',
            type: 'image/jpeg',
            size: prepared.size,
            checksum: expect.stringMatching(/^[a-f0-9]{64}$/u),
          },
          placePhoto: null,
        },
      },
    });
    expect(serviceMocks.uploadPreparedImage).not.toHaveBeenCalled();
  });

  it('prepares and stores two images sequentially before requesting sync', async () => {
    const user = userEvent.setup();
    const customerPhoto = new File(['customer'], 'customer.jpg', { type: 'image/jpeg' });
    const placePhoto = new File(['place'], 'place.jpg', { type: 'image/jpeg' });
    serviceMocks.files = {
      customerPhoto,
      placePhoto,
    };
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'ບັນທຶກລູກຄ້າ' }));

    await waitFor(() => expect(offlineMocks.saveLocalCustomer).toHaveBeenCalledOnce());
    expect(serviceMocks.prepareImage).toHaveBeenNthCalledWith(1, customerPhoto);
    expect(serviceMocks.prepareImage).toHaveBeenNthCalledWith(2, placePhoto);
    expect(offlineMocks.saveLocalCustomer.mock.calls[0][0].record.imageRefs).toMatchObject({
      customerPhoto: { path: 'customers/c1/customer-photo' },
      placePhoto: { path: 'customers/c1/place-photo' },
    });
    expect(serviceMocks.prepareImage.mock.invocationCallOrder[1])
      .toBeLessThan(offlineMocks.saveLocalCustomer.mock.invocationCallOrder[0]);
    expect(offlineMocks.saveLocalCustomer.mock.invocationCallOrder[0])
      .toBeLessThan(offlineMocks.syncNow.mock.invocationCallOrder[0]);
  });

  it('ignores a duplicate submit while the first save is still in flight', async () => {
    const user = userEvent.setup();
    const pendingSave = deferred();
    offlineMocks.saveLocalCustomer.mockReturnValueOnce(pendingSave.promise);
    renderPage();
    const save = await screen.findByRole('button', { name: 'ບັນທຶກລູກຄ້າ' });

    await user.click(save);
    await user.click(save);

    expect(offlineMocks.saveLocalCustomer).toHaveBeenCalledOnce();
    pendingSave.resolve(undefined);
    await waitFor(() => expect(offlineMocks.syncNow).toHaveBeenCalledOnce());
  });
});

describe('CustomerFormPage edit status synchronization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serviceMocks.files = {};
    serviceMocks.values = {
      name: 'Existing Customer',
      phone: '02055551234',
      status: 'ດຳເນີນການແລ້ວ',
    };
    serviceMocks.getCustomer.mockResolvedValue({ id: 'c1', status: 'ໃໝ່' });
    serviceMocks.prepareImage.mockImplementation(async (selectedFile) => selectedFile);
    serviceMocks.uploadPreparedImage.mockResolvedValue({ path: 'customers/c1/customer-photo' });
    serviceMocks.abortCustomerUploads.mockResolvedValue(undefined);
    serviceMocks.updateCustomer.mockResolvedValue(undefined);
    serviceMocks.changeCustomerStatus.mockResolvedValue({ id: 'c1' });
    serviceMocks.syncLegacyCustomer.mockResolvedValue(undefined);
    offlineMocks.getLocalCustomer.mockResolvedValue(null);
    offlineMocks.editLocalCustomer.mockResolvedValue(undefined);
    offlineMocks.syncNow.mockResolvedValue({ completed: 0 });
  });

  it('loads a pending local Customer before Firestore and preserves its identity on edit', async () => {
    const user = userEvent.setup();
    const existingPhoto = new File(['existing'], 'existing.jpg', { type: 'image/jpeg' });
    offlineMocks.getLocalCustomer.mockResolvedValue({
      record: {
        operationId: '11111111-1111-4111-8111-111111111111',
        customerId: 'c1', ownerUid: 'u1', ownerRoleAtCreate: 'staff',
        ownerBranchIdAtCreate: '010', values: { name: 'Pending Local', phone: '02055551234', status: 'ໃໝ່', priority: 'ທົ່ວໄປ', branchId: '010' },
        imageRefs: { customerPhoto: null, placePhoto: null }, payloadDigest: 'a'.repeat(64),
        status: 'pending', checkpoint: 'local_saved', attemptCount: 0,
        createdAtLocal: 100, updatedAtLocal: 100,
      },
      images: { customerPhoto: existingPhoto, placePhoto: null },
    });
    serviceMocks.values = { name: 'Edited Pending', phone: '02055551234', status: 'ໃໝ່', priority: 'ທົ່ວໄປ' };
    serviceMocks.files = { customerPhoto: existingPhoto, placePhoto: null };
    renderPage('/customers/c1/edit');

    expect(await screen.findByTestId('initial-name')).toHaveTextContent('Pending Local');
    expect(screen.getByTestId('initial-images')).toHaveTextContent('1');
    expect(serviceMocks.getCustomer).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'ບັນທຶກລູກຄ້າ' }));

    await waitFor(() => expect(offlineMocks.editLocalCustomer).toHaveBeenCalledOnce());
    expect(offlineMocks.editLocalCustomer.mock.calls[0][0].record).toMatchObject({
      operationId: '11111111-1111-4111-8111-111111111111',
      customerId: 'c1', ownerUid: 'u1', createdAtLocal: 100,
      values: { name: 'Edited Pending' },
    });
    expect(serviceMocks.updateCustomer).not.toHaveBeenCalled();
  });

  it('re-prepares and re-checksums a changed image without changing pending ownership', async () => {
    const user = userEvent.setup();
    const originalPhoto = new File(['original'], 'original.jpg', { type: 'image/jpeg' });
    const replacementPhoto = new File(['replacement'], 'replacement.jpg', { type: 'image/jpeg' });
    const processedPhoto = new File(['processed replacement'], 'replacement.jpg', { type: 'image/jpeg' });
    offlineMocks.getLocalCustomer.mockResolvedValue({
      record: {
        operationId: '11111111-1111-4111-8111-111111111111',
        customerId: 'c1', ownerUid: 'u1', ownerRoleAtCreate: 'staff',
        ownerBranchIdAtCreate: '010', values: { name: 'Pending Local', phone: '02055551234', status: 'ໃໝ່', priority: 'ທົ່ວໄປ', branchId: '010' },
        imageRefs: {
          customerPhoto: { path: 'customers/c1/customer-photo', type: 'image/jpeg', size: 8, checksum: 'b'.repeat(64) },
          placePhoto: null,
        },
        payloadDigest: 'a'.repeat(64), status: 'pending', checkpoint: 'local_saved',
        attemptCount: 0, createdAtLocal: 100, updatedAtLocal: 100,
      },
      images: { customerPhoto: originalPhoto, placePhoto: null },
    });
    serviceMocks.files = { customerPhoto: replacementPhoto, placePhoto: null };
    serviceMocks.prepareImage.mockResolvedValueOnce(processedPhoto);
    renderPage('/customers/c1/edit');

    await user.click(await screen.findByRole('button', { name: 'ບັນທຶກລູກຄ້າ' }));

    await waitFor(() => expect(offlineMocks.editLocalCustomer).toHaveBeenCalledOnce());
    expect(serviceMocks.prepareImage).toHaveBeenCalledWith(replacementPhoto);
    expect(offlineMocks.editLocalCustomer.mock.calls[0][0]).toMatchObject({
      images: { customerPhoto: processedPhoto, placePhoto: null },
      record: {
        customerId: 'c1', ownerUid: 'u1', ownerRoleAtCreate: 'staff', createdAtLocal: 100,
        imageRefs: {
          customerPhoto: {
            path: 'customers/c1/customer-photo',
            checksum: expect.stringMatching(/^[a-f0-9]{64}$/u),
          },
        },
      },
    });
    expect(offlineMocks.editLocalCustomer.mock.calls[0][0].record.imageRefs.customerPhoto.checksum)
      .not.toBe('b'.repeat(64));
  });

  it('blocks local edits after the server-prepared checkpoint', async () => {
    const user = userEvent.setup();
    offlineMocks.getLocalCustomer.mockResolvedValue({
      record: {
        operationId: '11111111-1111-4111-8111-111111111111',
        customerId: 'c1', ownerUid: 'u1', ownerRoleAtCreate: 'staff', ownerBranchIdAtCreate: '010',
        values: { name: 'Syncing Customer', phone: '02055551234', status: 'ໃໝ່', priority: 'ທົ່ວໄປ', branchId: '010' },
        imageRefs: { customerPhoto: null, placePhoto: null }, payloadDigest: 'a'.repeat(64),
        status: 'syncing', checkpoint: 'server_prepared', attemptCount: 1,
        createdAtLocal: 100, updatedAtLocal: 200,
      },
      images: { customerPhoto: null, placePhoto: null },
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderPage('/customers/c1/edit');

    await user.click(await screen.findByRole('button', { name: 'ບັນທຶກລູກຄ້າ' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('ເລີ່ມ Sync ແລ້ວ');
    expect(offlineMocks.editLocalCustomer).not.toHaveBeenCalled();
    expect(serviceMocks.prepareImage).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('keeps status changes on the trusted activity-sync callable', async () => {
    const user = userEvent.setup();
    renderPage('/customers/c1/edit');

    await user.click(await screen.findByRole('button', { name: 'ບັນທຶກລູກຄ້າ' }));

    await waitFor(() => {
      expect(serviceMocks.changeCustomerStatus)
        .toHaveBeenCalledWith('c1', 'ດຳເນີນການແລ້ວ', expect.any(Object));
    });
    expect(serviceMocks.updateCustomer.mock.calls[0][1]).not.toHaveProperty('status');
  });

  it('cleans up the first replacement image when the second edit upload fails', async () => {
    const user = userEvent.setup();
    serviceMocks.values = {
      name: 'Existing Customer',
      phone: '02055551234',
      status: 'ໃໝ່',
    };
    serviceMocks.files = {
      customerPhoto: new File(['customer'], 'customer.jpg', { type: 'image/jpeg' }),
      placePhoto: new File(['place'], 'place.jpg', { type: 'image/jpeg' }),
    };
    serviceMocks.uploadPreparedImage
      .mockResolvedValueOnce({ path: 'customers/c1/customer-photo' })
      .mockRejectedValueOnce(new Error('second upload failed'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderPage('/customers/c1/edit');

    await user.click(await screen.findByRole('button', { name: 'ບັນທຶກລູກຄ້າ' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('ອັບໂຫຼດຮູບ');
    expect(serviceMocks.abortCustomerUploads).toHaveBeenCalledWith('c1');
    consoleError.mockRestore();
  });
});
