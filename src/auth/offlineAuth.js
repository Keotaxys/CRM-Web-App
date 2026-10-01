import { deriveAuthState } from './authModel';
import { createOfflineIdentity, offlineIdentityDecision } from '../offline/offlineModel';

function unavailable(error) {
  const code = typeof error?.code === 'string' ? error.code.replace(/^firestore\//u, '') : '';
  return ['unavailable', 'network-request-failed', 'offline'].includes(code);
}

export async function resolveAuthIdentity(currentUser, forceRefresh = false, dependencies) {
  const verifiedAt = dependencies.now();
  try {
    const [profile, claims] = await Promise.all([
      dependencies.readServerProfile(currentUser.uid),
      dependencies.readTokenClaims(currentUser, forceRefresh),
    ]);
    const state = deriveAuthState(currentUser, profile, claims);
    if (state === 'approved') {
      const identity = createOfflineIdentity({
        uid: currentUser.uid,
        role: claims.role,
        branchId: claims.branchId ?? null,
        accountStatus: claims.accountStatus,
        verifiedAt,
      });
      await dependencies.cacheIdentity(identity).catch(() => {});
    }
    return {
      profile,
      claims,
      state,
      source: 'online',
      verifiedOnlineAt: state === 'approved' ? verifiedAt : null,
    };
  } catch (error) {
    if (!unavailable(error)) throw error;
    const identity = await dependencies.readIdentity(currentUser.uid);
    const decision = offlineIdentityDecision(identity, { uid: currentUser.uid, now: verifiedAt });
    if (!decision.allowed) {
      return {
        profile: null, claims: {}, state: 'pending', source: 'offline_denied',
        verifiedOnlineAt: null,
      };
    }
    await dependencies.cacheIdentity({
      ...identity,
      lastObservedAt: decision.observedAt,
    });
    const cachedProfile = await dependencies.readCachedProfile(currentUser.uid).catch(() => null);
    const access = {
      role: identity.role,
      branchId: identity.branchId,
      accountStatus: identity.accountStatus,
    };
    return {
      profile: { ...(cachedProfile ?? {}), uid: currentUser.uid, ...access },
      claims: access,
      state: 'approved',
      source: 'offline_cache',
      verifiedOnlineAt: identity.verifiedAt,
    };
  }
}
