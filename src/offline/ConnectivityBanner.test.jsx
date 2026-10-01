import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ online: false, total: 2 }));

vi.mock('./useOfflineSync', () => ({
  useOfflineSync: () => ({ online: state.online, counts: { total: state.total } }),
}));

import ConnectivityBanner from './ConnectivityBanner';

describe('ConnectivityBanner', () => {
  it('announces offline storage and links to queued work', () => {
    state.online = false;
    state.total = 2;
    render(<MemoryRouter><ConnectivityBanner /></MemoryRouter>);

    expect(screen.getByRole('status')).toHaveTextContent('ອອຟໄລນ໌');
    expect(screen.getByRole('link', { name: /2 ລາຍການ/u })).toHaveAttribute('href', '/offline-sync');
  });

  it('stays hidden when online with no queued work', () => {
    state.online = true;
    state.total = 0;
    const { container } = render(<MemoryRouter><ConnectivityBanner /></MemoryRouter>);
    expect(container).toBeEmptyDOMElement();
  });
});
