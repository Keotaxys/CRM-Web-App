import { describe, expect, it, vi } from 'vitest';
import { registerOfflineAppShell } from './registerServiceWorker.js';

describe('registerOfflineAppShell', () => {
  it('registers immediately and returns a cleanup function', () => {
    const register = vi.fn(() => vi.fn());

    const cleanup = registerOfflineAppShell({
      register,
      navigatorObject: { serviceWorker: {} },
      logger: { error: vi.fn() },
    });

    expect(register).toHaveBeenCalledOnce();
    expect(register.mock.calls[0][0]).toMatchObject({ immediate: true });
    expect(cleanup).toEqual(expect.any(Function));
  });

  it('reports only stage, code, and message when registration fails', () => {
    const error = Object.assign(new Error('registration unavailable'), {
      code: 'service-worker-register',
      token: 'must-not-be-logged',
    });
    const logger = { error: vi.fn() };
    const register = vi.fn((options) => {
      options.onRegisterError(error);
      return vi.fn();
    });

    expect(() => registerOfflineAppShell({
      register,
      navigatorObject: { serviceWorker: {} },
      logger,
    })).not.toThrow();

    expect(logger.error).toHaveBeenCalledWith('pwa-registration-failed', {
      stage: 'register',
      code: 'service-worker-register',
      message: 'registration unavailable',
    });
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('must-not-be-logged');
  });

  it('does not interrupt application startup when registration throws', () => {
    const logger = { error: vi.fn() };

    expect(() => registerOfflineAppShell({
      register: () => {
        throw Object.assign(new Error('registration blocked'), { code: 'blocked' });
      },
      navigatorObject: { serviceWorker: {} },
      logger,
    })).not.toThrow();

    expect(logger.error).toHaveBeenCalledWith('pwa-registration-failed', {
      stage: 'register',
      code: 'blocked',
      message: 'registration blocked',
    });
  });

  it('is a safe no-op when service workers are unavailable', () => {
    const register = vi.fn();

    const cleanup = registerOfflineAppShell({
      register,
      navigatorObject: {},
      logger: { error: vi.fn() },
    });

    expect(register).not.toHaveBeenCalled();
    expect(cleanup).toEqual(expect.any(Function));
  });
});
