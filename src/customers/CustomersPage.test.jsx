import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

const serviceMocks = vi.hoisted(() => ({
  changeCustomerStatus: vi.fn(),
  subscribeCustomers: vi.fn(),
  syncLegacyCustomer: vi.fn(),
}));
const offlineMocks = vi.hoisted(() => ({
  getLocalCustomer: vi.fn(),
  records: [],
}));

vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../components/CustomerCard', () => ({
  default: ({ customer }) => <article data-testid={`customer-${customer.id}`}>{customer.name}|{customer.status}|{String(customer.localPending)}</article>,
}));
vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ user: { uid: 'u1' }, claims: { role: 'staff', branchId: '010' } }),
}));
vi.mock('../services/customersService', () => ({
  changeCustomerStatus: serviceMocks.changeCustomerStatus,
  subscribeCustomers: serviceMocks.subscribeCustomers,
}));
vi.mock('../services/webhookService', () => ({
  syncLegacyCustomer: serviceMocks.syncLegacyCustomer,
}));
vi.mock('../offline/useOfflineSync', () => ({ useOfflineSync: () => offlineMocks }));

import CustomersPage from './CustomersPage';

describe('CustomersPage feedback', () => {
  it('combines category, unassigned, search and priority for local and synced records', async () => {
    const user = userEvent.setup();
    const records = [
      { id: 'one', name: 'First', priority: 'VIP', category: 'Market' },
      { id: 'two', name: 'Second' },
    ];
    serviceMocks.subscribeCustomers.mockImplementationOnce((_, next) => { next(records); return vi.fn(); });
    const pending = { customerId: 'pending', values: { name: 'Third', category: 'market' } };
    offlineMocks.records = [pending];
    offlineMocks.getLocalCustomer.mockResolvedValue({ record: pending });
    render(<MemoryRouter><CustomersPage/></MemoryRouter>);
    await screen.findByTestId('customer-pending');
    const choose = async (name) => {
      await user.click(screen.getByRole('combobox', { name: 'ກັ່ນຕອງຕາມໝວດໝູ່' }));
      await user.click(screen.getByRole('option', { name }));
    };
    await choose('ຍັງບໍ່ຈັດໝວດໝູ່');
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByTestId('customer-two')).toBeVisible();
    await choose('Market');
    expect(screen.getAllByRole('article')).toHaveLength(2);
    await user.type(screen.getByRole('textbox', { name: 'ຄົ້ນຫາລູກຄ້າ' }), 'market');
    await user.click(screen.getByRole('button', { name: 'VIP' }));
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByTestId('customer-one')).toBeVisible();
    offlineMocks.records = [];
  });
  it('announces a customer subscription failure with the Orange error presentation', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    serviceMocks.subscribeCustomers.mockImplementationOnce((_, __, onError) => {
      onError(new Error('load failed'));
      return vi.fn();
    });

    render(<MemoryRouter><CustomersPage /></MemoryRouter>);

    const feedback = await screen.findByRole('alert');
    expect(feedback).toHaveTextContent('ບໍ່ສາມາດໂຫຼດລູກຄ້າໄດ້');
    expect(feedback).toHaveClass('error-banner');
    consoleError.mockRestore();
  });

  it('shows local customers immediately, de-duplicates remote ids, and filters local values', async () => {
    serviceMocks.subscribeCustomers.mockImplementationOnce((_, onData) => {
      onData([
        { id: 'same', name: 'Remote Old', phone: '0201', status: 'ໃໝ່', priority: 'ທົ່ວໄປ' },
        { id: 'remote', name: 'Remote Only', phone: '0202', status: 'ໃໝ່', priority: 'ທົ່ວໄປ' },
      ]);
      return vi.fn();
    });
    offlineMocks.records = [
      { customerId: 'same', status: 'pending', values: { name: 'Local Edited', phone: '0201', status: 'ຕິດຕາມຕໍ່', priority: 'VIP' } },
      { customerId: 'local', status: 'pending', values: { name: 'Offline New', phone: '0203', status: 'ໃໝ່', priority: 'ທົ່ວໄປ' } },
    ];
    offlineMocks.getLocalCustomer.mockImplementation(async (id) => ({ record: offlineMocks.records.find((item) => item.customerId === id), images: {} }));

    render(<MemoryRouter><CustomersPage /></MemoryRouter>);

    expect(await screen.findByTestId('customer-same')).toHaveTextContent('Local Edited|ຕິດຕາມຕໍ່|true');
    expect(screen.getAllByTestId('customer-same')).toHaveLength(1);
    expect(screen.getByTestId('customer-local')).toHaveTextContent('Offline New');
    expect(screen.getByTestId('customer-remote')).toHaveTextContent('Remote Only');
  });
});
