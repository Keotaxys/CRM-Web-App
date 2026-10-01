import { render, screen } from '@testing-library/react'; import userEvent from '@testing-library/user-event'; import { MemoryRouter } from 'react-router-dom'; import { describe, expect, it, vi } from 'vitest'; import CustomerCard from './CustomerCard';

const customer={id:'c1',name:'Test Customer',phone:'020 5555 1234',status:'ໃໝ່',priority:'VIP',imageUrl:'https://example.test/photo.jpg',gps:'https://maps.example/test'};
describe('CustomerCard regression',()=>{
  it('preserves card photo, status, and compact accessible contact actions', async ()=>{const user=userEvent.setup();const onStatusChange=vi.fn();render(<MemoryRouter><CustomerCard customer={customer} onStatusChange={onStatusChange}/></MemoryRouter>);expect(screen.getByAltText('Test Customer')).toHaveAttribute('src',customer.imageUrl);expect(screen.getByRole('link',{name:'ໂທຫາລູກຄ້າ'})).toHaveAttribute('href','tel:02055551234');expect(screen.getByRole('link',{name:'ຕິດຕໍ່ຜ່ານ WhatsApp'})).toHaveAttribute('href','https://wa.me/8562055551234');expect(screen.getByRole('link',{name:'ເປີດແຜນທີ່ລູກຄ້າ'})).toHaveAttribute('href',customer.gps);expect(screen.queryByText(`Status for ${customer.name}`)).not.toBeInTheDocument();await user.click(screen.getByRole('combobox',{name:`ປ່ຽນສະຖານະຂອງ ${customer.name}`}));await user.click(screen.getByRole('option',{name:'ຕິດຕາມຕໍ່'}));expect(onStatusChange).toHaveBeenCalledWith('c1','ຕິດຕາມຕໍ່');});

  it('uses and revokes a local Blob preview while disabling remote-only status changes', () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pending-photo');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const localImage = new Blob(['photo'], { type: 'image/jpeg' });
    const { unmount } = render(<MemoryRouter><CustomerCard
      customer={{ ...customer, localPending: true, syncStatus: 'pending', localImages: { customerPhoto: localImage } }}
      onStatusChange={vi.fn()}
    /></MemoryRouter>);

    expect(screen.getByAltText('Test Customer')).toHaveAttribute('src', 'blob:pending-photo');
    expect(screen.getByText('ລໍຖ້າ Sync')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: `ປ່ຽນສະຖານະຂອງ ${customer.name}` })).not.toBeInTheDocument();
    unmount();
    expect(createObjectURL).toHaveBeenCalledWith(localImage);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:pending-photo');
  });
});
