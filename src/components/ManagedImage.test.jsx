import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '../context/AuthContextObject';
import CustomerCard from './CustomerCard';

const storageMocks = vi.hoisted(() => ({ getBlob: vi.fn(), ref: vi.fn((_storage, path) => ({ path })) }));
vi.mock('firebase/storage', () => storageMocks);
vi.mock('../firebase/config', () => ({ storage: {} }));

import ManagedImage from './ManagedImage';

const session = () => ({
  state: 'approved', user: { uid: 'test' }, claims: { role: 'staff', branchId: '020' },
});
const photo = (access, revision = 1, path = 'customers/c1/customer-photo') => (
  <AuthContext.Provider value={access}>
    <ManagedImage storagePath={path} updatedAt={{ seconds: revision, nanoseconds: 0 }} alt="Photo"/>
  </AuthContext.Provider>
);

describe('ManagedImage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    storageMocks.getBlob.mockReset();
    URL.createObjectURL = vi.fn(() => 'blob:authenticated-image');
    URL.revokeObjectURL = vi.fn();
  });

  it('keeps legacy URLs as compatibility fallback', () => {
    render(<ManagedImage legacyUrl="https://legacy.example/photo.jpg" alt="Legacy"/>);
    expect(screen.getByAltText('Legacy')).toHaveAttribute('src', 'https://legacy.example/photo.jpg');
    expect(storageMocks.getBlob).not.toHaveBeenCalled();
  });

  it('requests a private thumbnail for a nearby card but reads the original on detail', async () => {
    const access = session();
    access.user.getIdToken = vi.fn().mockResolvedValue('test-user');
    const small = new Blob(['tiny'], { type: 'image/webp' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => small }));
    const customer = { id: 'c1', name: 'Test', imageStoragePath: 'customers/c1/customer-photo', updatedAt: 1 };
    const card = <AuthContext.Provider value={access}><MemoryRouter>
      <CustomerCard customer={customer}/>
    </MemoryRouter></AuthContext.Provider>;
    storageMocks.getBlob.mockResolvedValue(new Blob(['original']));
    const { rerender } = render(card);
    await screen.findByAltText('Test');
    expect(fetch).toHaveBeenCalledWith('/api/customer-thumbnail', expect.objectContaining({
      method: 'POST', redirect: 'error', cache: 'no-store',
      headers: { Authorization: 'Bearer test-user', 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'c1', legacy: false }),
    }));
    expect(URL.createObjectURL).toHaveBeenCalledWith(small);
    expect(storageMocks.getBlob).not.toHaveBeenCalled();
    rerender(photo(access));
    await screen.findByAltText('Photo');
    expect(storageMocks.getBlob).toHaveBeenCalledTimes(1);
    rerender(card);
    await screen.findByAltText('Test');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not send legacy URLs or display them when thumbnail access is denied', async () => {
    const access = session();
    access.user.getIdToken = async () => 'test-user';
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403 }));
    render(<AuthContext.Provider value={access}>
      <ManagedImage thumbnailId="c1" legacyUrl="https://legacy.example/photo?token=private" alt="Legacy"/>
    </AuthContext.Provider>);
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(fetch.mock.calls[0][1].body).toBe(JSON.stringify({ id: 'c1', legacy: true }));
    expect(screen.queryByAltText('Legacy')).toBeNull();
    expect(storageMocks.getBlob).not.toHaveBeenCalled();
  });

  it('falls back to authenticated storage if the thumbnail service is unavailable', async () => {
    const access = session();
    access.user.getIdToken = async () => 'test-user';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    storageMocks.getBlob.mockResolvedValue(new Blob(['original']));
    render(<AuthContext.Provider value={access}>
      <ManagedImage thumbnailId="c1" storagePath="customers/c1/customer-photo" alt="Offline"/>
    </AuthContext.Provider>);
    await screen.findByAltText('Offline');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(storageMocks.getBlob).toHaveBeenCalledTimes(1);
  });

  it('loads only nearby cards and reuses the original when the thumbnail service is disabled', async () => {
    const access = session();
    const watched = new Map();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback) { this.callback = callback; }
      observe(target) { watched.set(target, this.callback); }
      unobserve(target) { watched.delete(target); }
      disconnect() { for (const [el, fn] of watched) if (fn === this.callback) watched.delete(el); }
    });
    const cards = Array.from({ length: 69 }, (_, i) => ({
      id: 'c' + i, name: 'Test ' + i, priority: 'ທົ່ວໄປ', status: 'ໃໝ່',
      imageStoragePath: 'customers/c' + i + '/customer-photo',
      updatedAt: { seconds: 1, nanoseconds: 0 },
    }));
    storageMocks.getBlob.mockResolvedValue(new Blob(['content']));
    const { rerender } = render(<AuthContext.Provider value={access}><MemoryRouter>
      {cards.map((customer) => <CustomerCard key={customer.id} customer={customer}/>)}
    </MemoryRouter></AuthContext.Provider>);
    const before = storageMocks.getBlob.mock.calls.length;
    act(() => {
      for (const [target, show] of [...watched].slice(0, 6)) show([{ target, isIntersecting: true }]);
    });
    await waitFor(() => expect(storageMocks.getBlob.mock.calls.length).toBeGreaterThanOrEqual(6));
    expect({ before, nearby: storageMocks.getBlob.mock.calls.length }).toEqual({ before: 0, nearby: 6 });
    await screen.findByAltText('Test 1');
    rerender(photo(access));
    await screen.findByAltText('Photo');
    expect(storageMocks.getBlob).toHaveBeenCalledTimes(6);
    expect(watched.size).toBe(0);
  });

  it('shares pending reads and keeps each mounted blob URL independent', async () => {
    const access = session();
    storageMocks.getBlob.mockResolvedValue(new Blob(['photo']));
    URL.createObjectURL.mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:second');
    const { unmount } = render(<>{photo(access)}{photo(access)}</>);
    await waitFor(() => expect(screen.getAllByAltText('Photo')).toHaveLength(2));
    expect(storageMocks.getBlob).toHaveBeenCalledTimes(1);
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:first');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:second');
  });

  it('does not reuse a photo after edits, login changes or expiry', async () => {
    const first = session();
    const second = session();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    storageMocks.getBlob.mockResolvedValue(new Blob(['photo']));
    const { rerender } = render(photo(first));
    await screen.findByAltText('Photo');
    for (const [access, revision, now] of [[first, 2, 1100], [second, 2, 1200], [second, 2, 125000]]) {
      rerender(null);
      clock.mockReturnValue(now);
      rerender(photo(access, revision));
      await screen.findByAltText('Photo');
    }
    expect(storageMocks.getBlob).toHaveBeenCalledTimes(4);
  });

  it('evicts the oldest photos when the memory or count limit is reached', async () => {
    const { rerender } = render(null);
    for (const [count, size] of [[5, 5_000_000], [25, 1024]]) {
      const access = session();
      storageMocks.getBlob.mockReset().mockResolvedValue({ size });
      const show = async (id) => {
        rerender(photo(access, 1, 'customers/' + id + '/customer-photo'));
        await screen.findByAltText('Photo');
      };
      for (let i = 0; i < count; i++) await show(i);
      await show(count - 2);
      expect(storageMocks.getBlob).toHaveBeenCalledTimes(count);
      await show(0);
      expect(storageMocks.getBlob).toHaveBeenCalledTimes(count + 1);
      rerender(null);
    }
  });

  it('never displays a late response in the next account or reuses it after a change', async () => {
    const access = session();
    let finish;
    storageMocks.getBlob.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue(new Blob(['current']));
    const { rerender } = render(photo(access));
    rerender(photo({ ...session(), user: { uid: 'another' } }));
    await screen.findByAltText('Photo');
    await act(async () => finish(new Blob(['old'])));
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(storageMocks.getBlob).toHaveBeenCalledTimes(2);
  });

  it('retries a failed read instead of caching the error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const access = session();
    storageMocks.getBlob.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(new Blob(['ok']));
    const { rerender } = render(photo(access));
    await waitFor(() => expect(console.error).toHaveBeenCalled());
    rerender(null);
    rerender(photo(access));
    await screen.findByAltText('Photo');
    expect(storageMocks.getBlob).toHaveBeenCalledTimes(2);
  });

  it('fetches managed paths through the authenticated Storage SDK', async () => {
    storageMocks.getBlob.mockResolvedValue(new Blob(['image']));
    render(<ManagedImage storagePath="customers/c1/customer-photo" legacyUrl="https://legacy.example/photo.jpg" alt="Managed"/>);
    await waitFor(() => expect(screen.getByAltText('Managed')).toHaveAttribute('src', 'blob:authenticated-image'));
    expect(storageMocks.ref).toHaveBeenCalledWith({}, 'customers/c1/customer-photo');
    expect(storageMocks.getBlob).toHaveBeenCalledTimes(1);
  });

  it('reports a redacted managed-read failure before using the legacy fallback', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    storageMocks.getBlob.mockRejectedValue(Object.assign(
      new Error('request customers/c1/customer-photo?token=secret failed'),
      { code: 'storage/unauthorized' },
    ));

    render(<ManagedImage storagePath="customers/c1/customer-photo" legacyUrl="https://legacy.example/photo.jpg" alt="Fallback"/>);

    await waitFor(() => expect(screen.getByAltText('Fallback')).toHaveAttribute('src', 'https://legacy.example/photo.jpg'));
    expect(consoleError).toHaveBeenCalledWith('Managed image read failed', JSON.stringify({
      errorCode: 'storage/unauthorized',
      errorMessage: 'request customers/[redacted-customer]/customer-photo?token=[redacted] failed',
      hasLegacyFallback: true,
      slot: 'customer-photo',
    }));
    expect(JSON.stringify(consoleError.mock.calls)).not.toMatch(/c1|secret/);
    consoleError.mockRestore();
  });
});
