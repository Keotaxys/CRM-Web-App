import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  onIdTokenChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromCache,
  getDocFromServer,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { auth, db } from '../firebase/config';
import { pendingProfilePayload } from '../auth/authModel';
import { resolveAuthIdentity } from '../auth/offlineAuth';
import { cacheOfflineIdentity, readOfflineIdentity } from '../offline/offlineDb';
import { AuthContext } from './AuthContextObject';

export default function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [claims, setClaims] = useState({});
  const [state, setState] = useState('anonymous');
  const [loading, setLoading] = useState(true);
  const [verifiedOnlineAt, setVerifiedOnlineAt] = useState(null);

  const loadIdentity = useCallback(async (currentUser, forceRefresh = false) => {
    if (!currentUser) {
      setUser(null);
      setProfile(null);
      setClaims({});
      setState('anonymous');
      setVerifiedOnlineAt(null);
      setLoading(false);
      return;
    }
    const identity = await resolveAuthIdentity(currentUser, forceRefresh, {
      readServerProfile: async (uid) => {
        const snapshot = await getDocFromServer(doc(db, 'users', uid));
        return snapshot.exists() ? { uid, ...snapshot.data() } : null;
      },
      readCachedProfile: async (uid) => {
        const snapshot = await getDocFromCache(doc(db, 'users', uid));
        return snapshot.exists() ? { uid, ...snapshot.data() } : null;
      },
      readTokenClaims: async (target, refresh) => (
        (await target.getIdTokenResult(refresh)).claims ?? {}
      ),
      readIdentity: readOfflineIdentity,
      cacheIdentity: cacheOfflineIdentity,
      now: () => Date.now(),
    });
    setUser(currentUser);
    setProfile(identity.profile);
    setClaims(identity.claims);
    setState(identity.state);
    setVerifiedOnlineAt(identity.verifiedOnlineAt);
    setLoading(false);
  }, []);

  useEffect(() => onIdTokenChanged(auth, (currentUser) => {
    setLoading(true);
    loadIdentity(currentUser).catch((error) => {
      console.error('Unable to load account access state', error);
      setUser(currentUser);
      setProfile(null);
      setClaims({});
      setState(currentUser ? 'pending' : 'anonymous');
      setVerifiedOnlineAt(null);
      setLoading(false);
    });
  }), [loadIdentity]);

  const ensurePendingProfile = useCallback(async (currentUser, values = {}) => {
    const userRef = doc(db, 'users', currentUser.uid);
    const existing = await getDoc(userRef);
    if (!existing.exists()) {
      await setDoc(userRef, pendingProfilePayload(currentUser, values, serverTimestamp()));
    }
    await loadIdentity(currentUser, true);
  }, [loadIdentity]);

  const register = useCallback(async (email, password, values = {}) => {
    const credential = await createUserWithEmailAndPassword(auth, email, password);
    await ensurePendingProfile(credential.user, values);
    return credential.user;
  }, [ensurePendingProfile]);

  const login = useCallback(async (email, password) => {
    const credential = await signInWithEmailAndPassword(auth, email, password);
    await ensurePendingProfile(credential.user);
    return credential.user;
  }, [ensurePendingProfile]);
  const loginWithGoogle = useCallback(async () => {
    const credential = await signInWithPopup(auth, new GoogleAuthProvider());
    await ensurePendingProfile(credential.user, { name: credential.user.displayName, photoURL: credential.user.photoURL });
    return credential.user;
  }, [ensurePendingProfile]);
  const performLogout = useCallback(() => signOut(auth), []);
  const refreshProfile = useCallback(() => loadIdentity(auth.currentUser, true), [loadIdentity]);

  const value = useMemo(() => ({
    user, profile, claims, state, loading, verifiedOnlineAt,
    login, register, loginWithGoogle,
    logout: performLogout,
    performLogout,
    refreshProfile,
  }), [
    user, profile, claims, state, loading, verifiedOnlineAt,
    login, register, loginWithGoogle, performLogout, refreshProfile,
  ]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
