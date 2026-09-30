const noop = () => {};

function registrationErrorDetails(error) {
  return {
    stage: 'register',
    code: String(error?.code || error?.name || 'unknown'),
    message: String(error?.message || 'Service worker registration failed'),
  };
}

export function registerOfflineAppShell({
  register,
  navigatorObject = globalThis.navigator,
  logger = console,
} = {}) {
  if (!navigatorObject?.serviceWorker) return noop;

  const reportError = (error) => {
    logger.error('pwa-registration-failed', registrationErrorDetails(error));
  };

  const beginRegistration = (registerImplementation) => {
    try {
      registerImplementation({
        immediate: true,
        onRegisterError: reportError,
      });
    } catch (error) {
      reportError(error);
    }
  };

  if (register) {
    beginRegistration(register);
  } else {
    import('virtual:pwa-register')
      .then(({ registerSW }) => beginRegistration(registerSW))
      .catch(reportError);
  }

  return noop;
}
