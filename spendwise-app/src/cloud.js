/**
 * FinSab – Auth layer (Firebase Authentication only)
 *
 * Supported:
 *   - Continue with Google (native picker + JS credential)
 *   - Email + Password    (Firebase JS SDK only)
 *   - Phone Number + OTP  (code ready; UI shows Coming Soon until the
 *     Firebase project has Blaze billing for SMS)
 *
 * Data: offline-first localStorage (key: paisapal1) + Firestore cloud sync
 * under users/{uid} (profile doc, entries/ and wallets/ subcollections),
 * last-write-wins per entry id via updatedAt. Guest = local only.
 */

import { initializeApp } from 'firebase/app';
import {
  initializeAuth,
  browserLocalPersistence,
  sendPasswordResetEmail,
  signInWithCredential,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  PhoneAuthProvider,
  RecaptchaVerifier,
  signOut,
  onAuthStateChanged,
  linkWithCredential,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  updatePhoneNumber,
  sendEmailVerification
} from 'firebase/auth';
import { FirebaseAuthentication as FA } from '@capacitor-firebase/authentication';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { App } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import cfg from './firebase-config.js';
import { getFirestore, doc, getDoc, setDoc, deleteDoc, collection, getDocs } from 'firebase/firestore';
import { updateProfile, updatePassword, EmailAuthProvider, reauthenticateWithCredential } from 'firebase/auth';
import { registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import * as FinLogic from './logic.js';

window.FinLogic = FinLogic;
const FinAuto = registerPlugin('FinAuto');
const FinNative = registerPlugin('FinNative');

const isPlaceholder =
  !cfg ||
  !cfg.apiKey ||
  String(cfg.apiKey).includes('PASTE') ||
  cfg.apiKey === 'PASTE_YOUR_API_KEY';

if (isPlaceholder) {
  console.error(
    '[FinSab] Firebase config is incomplete. Edit src/firebase-config.js with your Web app credentials from Firebase Console.'
  );
}

let app = null;
let auth = null;
let db = null;

try {
  if (!isPlaceholder) {
    app = initializeApp(cfg);
    // Capacitor WebView: default IndexedDB persistence is unreliable and
    // silently drops the session, so use localStorage persistence.
    auth = initializeAuth(app, { persistence: browserLocalPersistence });
    try { db = getFirestore(app); } catch (_) { db = null; }
  }
} catch (e) {
  console.error('[FinSab] Firebase initializeApp failed:', e && e.message ? e.message : e);
  auth = null;
}

let vid = '';
let linkMode = false;
let linkCred = null;
let phoneAutoVerified = false;
let rv = null;
let outing = false;
const nat = Capacitor.isNativePlatform();

/** Active phone-auth listener handles – cleared on every new OTP request */
let phoneHandles = [];

async function clearPhoneListeners() {
  for (const h of phoneHandles) {
    try {
      if (h && typeof h.remove === 'function') await h.remove();
    } catch (_) {}
  }
  phoneHandles = [];
  try {
    if (typeof FA.removeAllListeners === 'function') await FA.removeAllListeners();
  } catch (_) {}
}

function requireAuth() {
  if (!auth) {
    throw new Error(
      'Firebase is not configured. Open src/firebase-config.js and paste your Web app config from the Firebase Console.'
    );
  }
}

function mapAuthError(e) {
  const code = String((e && e.code) || '');
  const msg = String((e && e.message) || e || '');
  // Native phone-auth failures arrive as message-only, e.g.
  // "An internal error has occurred. [ INVALID_APP_CREDENTIAL ]" — normalise
  // underscores so patterns match, and keep the raw code for display.
  const bracket = (msg.match(/\[\s*([A-Z][A-Z0-9_ ]{2,})\s*\]/) || [])[1];
  const status = (msg.match(/status code:?\s*(\d{4,6})/i) || [])[1];
  const rawCode = (bracket ? bracket.trim().replace(/\s+/g, '_') : '') ||
    (status ? 'STATUS_' + status : '') || code.replace(/^auth\//, '').toUpperCase().replace(/-/g, '_');
  const suffix = rawCode ? ' (' + rawCode + ')' : '';
  const s = (code + ' ' + msg).replace(/_/g, '-');
  try { console.warn('[FinSab] auth error:', code || msg); } catch (_) {}
  if (/cancel|closed|popup-closed|user-cancelled/i.test(s)) return 'Sign-in cancelled';
  if (/invalid-email/i.test(s)) return 'Enter a valid email address';
  if (/wrong-password|invalid-credential|user-not-found|INVALID_LOGIN_CREDENTIALS/i.test(s))
    return 'Wrong email or password';
  if (/email-already-in-use/i.test(s)) return 'This email is already registered – try Sign in';
  if (/weak-password/i.test(s)) return 'Password must be at least 6 characters';
  if (/requires-recent-login/i.test(s)) return 'Sign in again to continue';
  if (/user-disabled/i.test(s)) return 'This account has been disabled. Contact support';
  if (/too-many-requests|too-many-attempts|too many attempts|blocked all requests/i.test(s))
    return 'Too many attempts from this device. Please wait a while and try again';
  if (/invalid-phone|missing-phone|invalid-phone-number/i.test(s)) return 'Enter a valid phone number with country code';
  if (/invalid-verification-code|invalid-code/i.test(s)) return 'Wrong code, try again';
  if (/session-expired|code-expired|expired.*code/i.test(s)) return 'Code expired. Request a new one';
  if (/missing-verification|no verification/i.test(s)) return 'Request a new code first';
  if (/quota-exceeded|quota exceeded|billing-not-enabled|billing/i.test(s))
    return 'Daily SMS limit reached. Try email sign-in, or try again tomorrow' + suffix;
  if (/app-not-authorized|invalid-app-credential|missing-client|not authorized|sha|fingerprint|17028/i.test(s))
    return 'This app build is not authorised for phone sign-in yet. Please use email sign-in' + suffix;
  if (/play.?integrity|integrity.*(fail|token)|safetynet|17028/i.test(s))
    return 'Google could not verify this device. Update Google Play services, or use email sign-in' + suffix;
  if (/captcha|recaptcha/i.test(s))
    return 'The verification check could not finish. Try again, or use email sign-in' + suffix;
  if (/sms unable|region enabled/i.test(s))
    return 'SMS is not enabled for this country yet. Please use email sign-in' + suffix;
  if (/operation is not allowed|operation-not-allowed/i.test(s))
    return 'This sign-in method is not enabled yet. Please use email sign-in' + suffix;
  if (/account-exists-with-different/i.test(s))
    return 'This email is already registered with a different sign-in method. Sign in the way you first created the account';
  if (/credential-already-in-use|phone-number-already-exists/i.test(s))
    return 'This mobile number is already linked to another FinSab account';
  if (/popup-blocked/i.test(s)) return 'The sign-in window was blocked. Please try again';
  if (/unauthorized-domain/i.test(s)) return 'Sign-in is not authorised for this app build yet. Please use email sign-in' + suffix;
  if (/provider-already-linked/i.test(s)) return 'A mobile number is already connected to this account';
  if (/network|unavailable|offline|failed to fetch/i.test(s)) return 'Network error. Check your connection and try again';
  if (/timeout/i.test(s)) return 'Sending the code took too long. Please try again';
  if (/internal-error/i.test(s)) return 'Sign-in could not start. Please try again' + suffix;
  return 'Something went wrong. Please try again' + suffix;
}


/* ---------------- Firestore cloud sync (offline-first) ---------------- */
let syncState = 'local'; // local | syncing | synced | pending | error
let pushTimer = null;
let syncing = false;
let pushDirty = false;      // a change arrived while a push was running
let pulledForUid = null;    // uid whose cloud data has been pulled this run
let startInFlight = null;   // de-dupe overlapping startSync() calls
let retryTimer = null;
let retryDelay = 0;
const HASH_KEY = 'finsabSyncHashes';
function setSync(state) {
  syncState = state;
  const e = document.getElementById('sy');
  if (e) e.className = 'sy ' + (state === 'syncing' ? 'sync' : state === 'synced' ? '' : 'off');
  if (typeof window._syncUi === 'function') { try { window._syncUi(state); } catch (_) {} }
}
function hashes() { try { return JSON.parse(localStorage.getItem(HASH_KEY)) || {}; } catch (_) { return {}; } }
function saveHashes(h) { try { localStorage.setItem(HASH_KEY, JSON.stringify(h)); } catch (_) {} }
const hashOf = (o) => { const c = { ...o }; delete c.updatedAt; return JSON.stringify(c); };
function uidNow() { return auth && auth.currentUser ? auth.currentUser.uid : null; }

async function pullCloud() {
  const uid = uidNow(); if (!uid || !db || !window.S) return;
  const S = window.S;
  const [profSnap, entSnap, walSnap, recSnap, goalSnap] = await Promise.all([
    getDoc(doc(db, 'users', uid)),
    getDocs(collection(db, 'users', uid, 'entries')),
    getDocs(collection(db, 'users', uid, 'wallets')),
    getDocs(collection(db, 'users', uid, 'recurring')).catch(() => ({ forEach: () => {} })),
    getDocs(collection(db, 'users', uid, 'goals')).catch(() => ({ forEach: () => {} }))
  ]);
  S.rec = S.rec || []; S.goals = S.goals || [];
  const mergeInto = (arr, snap, prefix) => snap.forEach((d) => {
    const remote = d.data(); const local = arr.find((t) => t.id === d.id);
    if (!local) arr.push({ ...remote, id: d.id });
    else if ((remote.updatedAt || 0) > (local.updatedAt || 0)) Object.assign(local, remote, { id: d.id });
    const cur = arr.find((t) => t.id === d.id); if (cur) h[prefix + d.id] = hashOf(cur);
  });
  const h = hashes();
  /* Remote deletions: if another device deleted an entry/wallet, remove the
     local copy too — but only when the local copy is unchanged since the
     last sync (hash match), so unsynced local edits are never lost. */
  const remoteIds = (snap) => { const s = new Set(); snap.forEach((d) => s.add(d.id)); return s; };
  const entIds = remoteIds(entSnap), walIds = remoteIds(walSnap);
  S.tx = S.tx.filter((x) => entIds.has(x.id) || h['e:' + x.id] !== hashOf(x));
  S.acc = S.acc.filter((x) => walIds.has(x.id) || h['w:' + x.id] !== hashOf(x));
  if (!S.acc.length) S.acc = [{ id: 'a1', n: 'Cash', b: 0 }];
  mergeInto(S.rec, recSnap, 'r:');
  mergeInto(S.goals, goalSnap, 'g:');
  entSnap.forEach((d) => {
    const remote = d.data(); const local = S.tx.find((t) => t.id === d.id);
    if (!local) { S.tx.push({ ...remote, id: d.id }); }
    else if ((remote.updatedAt || 0) > (local.updatedAt || 0)) { Object.assign(local, remote, { id: d.id }); }
    const cur = S.tx.find((t) => t.id === d.id); if (cur) h['e:' + d.id] = hashOf(cur);
  });
  walSnap.forEach((d) => {
    const remote = d.data(); const local = S.acc.find((a) => a.id === d.id);
    if (!local) S.acc.push({ ...remote, id: d.id });
    else if ((remote.updatedAt || 0) > (local.updatedAt || 0)) Object.assign(local, remote, { id: d.id });
    const cur = S.acc.find((a) => a.id === d.id); if (cur) h['w:' + d.id] = hashOf(cur);
  });
  if (profSnap.exists()) {
    const p = profSnap.data();
    try {
      const epoch = p.sessionEpoch || 0;
      const myAt = +localStorage.getItem('finsabSessionAt') || 0;
      let dev = localStorage.getItem('finsabDeviceId');
      if (!dev) { dev = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('finsabDeviceId', dev); }
      if (epoch && !myAt) localStorage.setItem('finsabSessionAt', String(Date.now()));
      else if (epoch && myAt && epoch > myAt && p.sessionDevice !== dev) {
        if (typeof window.__revokedLogout === 'function') { window.__revokedLogout(); return; }
      }
    } catch (_) {}
    // Returning user: restore app-lock PIN + guide flag from the cloud even
    // if local timestamps tie, so they are never asked to set a new PIN.
    if (p.settings) {
      S.set = S.set || {};
      if (p.settings.pinHash && !S.set.pinHash) {
        S.set.pinHash = p.settings.pinHash;
        S.set.pinSalt = p.settings.pinSalt || '';
        S.set.bio = !!p.settings.bio;
      }
      if (p.settings.guideSeen) S.set.guideSeen = true;
    }
    if ((p.updatedAt || 0) > (S.pfUpdatedAt || 0) || (!S.pf && p.profile)) {
      if (p.profile) S.pf = { ...(S.pf || {}), ...p.profile };
      if (p.bud) S.bud = p.bud;
      if (typeof p.tb === 'number') S.tb = p.tb;
      if (p.cats) S.cats = p.cats;
      if (p.settings) S.set = { ...(S.set || {}), ...p.settings };
      S.pfUpdatedAt = p.updatedAt || 0;
    }
  }
  saveHashes(h);
  pulledForUid = uid;
  try { localStorage.setItem('paisapal1', JSON.stringify(S)); } catch (_) {}
  if (typeof window.render === 'function') window.render();
}

async function pushCloud() {
  const uid = uidNow();
  if (!uid || !db || !window.S) { if (!uid) setSync('local'); return; }
  if (syncing) { pushDirty = true; return; }
  if (pulledForUid !== uid) {
    /* First pull for this account has not finished: pushing now could
       overwrite the cloud profile/settings with this device's empty
       defaults. Pull first, then push. */
    try { await pullCloud(); } catch (e) { setSync('pending'); scheduleRetry(); return; }
  }
  syncing = true; setSync('syncing');
  try {
    const S = window.S; const h = hashes(); const now = Date.now(); const jobs = [];
    const seen = new Set();
    for (const t of S.tx) {
      seen.add('e:' + t.id);
      if (h['e:' + t.id] !== hashOf(t)) {
        t.updatedAt = Math.max(now, (t.updatedAt || 0) + 1);
        jobs.push(setDoc(doc(db, 'users', uid, 'entries', t.id), { ...t }).then(() => { h['e:' + t.id] = hashOf(t); }));
      }
    }
    for (const a of S.acc) {
      seen.add('w:' + a.id);
      if (h['w:' + a.id] !== hashOf(a)) {
        a.updatedAt = Math.max(now, (a.updatedAt || 0) + 1);
        jobs.push(setDoc(doc(db, 'users', uid, 'wallets', a.id), { ...a }).then(() => { h['w:' + a.id] = hashOf(a); }));
      }
    }
    const extraCols = [['rec', 'r:', 'recurring'], ['goals', 'g:', 'goals']];
    for (const [key, prefix, col] of extraCols) {
      for (const item of (S[key] || [])) {
        seen.add(prefix + item.id);
        if (h[prefix + item.id] !== hashOf(item)) {
          item.updatedAt = Math.max(now, (item.updatedAt || 0) + 1);
          jobs.push(setDoc(doc(db, 'users', uid, col, item.id), { ...item }).then(() => { h[prefix + item.id] = hashOf(item); }));
        }
      }
    }
    const colOf = { e: 'entries', w: 'wallets', r: 'recurring', g: 'goals' };
    for (const k of Object.keys(h)) {
      if (!seen.has(k)) {
        const [kind, id] = [k.slice(0, 1), k.slice(2)];
        if (!colOf[kind]) continue;
        jobs.push(deleteDoc(doc(db, 'users', uid, colOf[kind], id)).then(() => { delete h[k]; }));
      }
    }
    S.pfUpdatedAt = Math.max(now, (S.pfUpdatedAt || 0) + 1);
    const profDoc = { bud: S.bud || {}, tb: S.tb || 0, updatedAt: S.pfUpdatedAt };
    if (S.pf) profDoc.profile = S.pf;
    if (S.cats) profDoc.cats = S.cats;
    if (S.set) profDoc.settings = { ...S.set }; // salted PIN hash + guideSeen: returning users keep their PIN
    if (auth.currentUser && auth.currentUser.email) profDoc.email = auth.currentUser.email;
    if (auth.currentUser && auth.currentUser.phoneNumber) profDoc.phone = auth.currentUser.phoneNumber;
    jobs.push(setDoc(doc(db, 'users', uid), profDoc, { merge: true }));
    await Promise.all(jobs);
    saveHashes(h);
    try { localStorage.setItem('paisapal1', JSON.stringify(S)); } catch (_) {}
    retryDelay = 0;
    setSync('synced');
  } catch (e) {
    console.warn('[FinSab] Cloud sync pending:', e && (e.code || e.message));
    setSync(navigator.onLine ? 'pending' : 'error');
    scheduleRetry();
  } finally {
    syncing = false;
    if (pushDirty) { pushDirty = false; pushCloud(); }
  }
}

/* Retry a failed push with backoff (5s -> 15s -> 45s -> 2min cap). */
function scheduleRetry() {
  if (retryTimer) return;
  retryDelay = retryDelay ? Math.min(retryDelay * 3, 120000) : 5000;
  retryTimer = setTimeout(() => { retryTimer = null; if (uidNow()) pushCloud(); }, retryDelay);
}

async function startSync() {
  if (startInFlight) return startInFlight;
  startInFlight = (async () => {
    try { Cloud.flushErrors(); } catch (_) {}
    if (!uidNow()) { setSync('local'); return; }
    if (!db) { setSync('pending'); return; }
    setSync('syncing');
    try { await pullCloud(); } catch (e) {
      console.warn('[FinSab] Cloud pull failed:', e && (e.code || e.message));
      setSync('pending'); scheduleRetry(); return;
    }
    await pushCloud();
  })();
  try { await startInFlight; } finally { startInFlight = null; }
}

const Cloud = {
  async sendCode(num, opts) {
    linkMode = !!(opts && opts.link); linkCred = null; phoneAutoVerified = false;
    requireAuth();
    let phoneNumber = String(num || '').replace(/[\s()-]/g, '');
    if (phoneNumber && !phoneNumber.startsWith('+')) phoneNumber = '+' + phoneNumber.replace(/^00/, '');
    if (!/^\+\d{8,15}$/.test(phoneNumber)) {
      throw new Error('Enter a valid phone number with country code');
    }

    // Prevent stale listeners from previous OTP attempts
    await clearPhoneListeners();
    vid = '';

    const attempt = () => new Promise(async (resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearPhoneListeners().catch(() => {});
        fn(arg);
      };

      try {
        const sentHandle = await FA.addListener('phoneCodeSent', (e) => {
          vid = e && e.verificationId ? e.verificationId : '';
          if (!vid) {
            done(reject, new Error('No verification ID received'));
            return;
          }
          done(resolve);
        });
        phoneHandles.push(sentHandle);

        try {
          const doneHandle = await FA.addListener('phoneVerificationCompleted', async (e) => {
            // Instant verification / SMS auto-retrieval: no code entry needed.
            try {
              const cred = e && e.credential;
              if (cred && cred.verificationId && cred.verificationCode) {
                if (linkMode) { linkCred = cred; }
                else await signInWithCredential(auth, PhoneAuthProvider.credential(cred.verificationId, cred.verificationCode));
                phoneAutoVerified = true;
                done(resolve, { auto: true });
              }
            } catch (_) {}
          });
          phoneHandles.push(doneHandle);
        } catch (_) {}

        try {
          const failHandle = await FA.addListener('phoneVerificationFailed', (e) => {
            const msg = (e && (e.message || e.code)) || 'Phone verification failed';
            try { Cloud.logError('phoneVerificationFailed: ' + msg, ''); } catch (_) {}
            const err = new Error(msg); if (e && e.code) err.code = e.code;
            done(reject, err);
          });
          phoneHandles.push(failHandle);
        } catch (_) {}

        const options = { phoneNumber, timeout: 60 };
        if (!nat) {
          if (!document.getElementById('rc')) {
            const d = document.createElement('div');
            d.id = 'rc';
            d.style.display = 'none';
            document.body.appendChild(d);
          }
          if (!rv) {
            rv = new RecaptchaVerifier(auth, 'rc', { size: 'invisible' });
          }
          options.recaptchaVerifier = rv;
        }

        setTimeout(() => done(reject, new Error('timeout')), 90000);
        const res = await FA.signInWithPhoneNumber(options);
        if (!settled && res && res.verificationId) { vid = res.verificationId; done(resolve); }
      } catch (e) {
        done(reject, e);
      }
    });
    try {
      return await attempt();
    } catch (e) {
      const m = String((e && (e.code || '') + ' ' + (e && e.message || e)) || '');
      const appCheckFail = /INVALID_APP_CREDENTIAL|APP_NOT_AUTHORIZED|MISSING_CLIENT|CAPTCHA|play_integrity|17028|internal error/i.test(m);
      if (!nat || !appCheckFail) throw e;
      // Play Integrity could not verify this (sideloaded) build. Retry once
      // through Firebase's reCAPTCHA fallback, which only needs the SHA-1.
      try { Cloud.logError('phone retry via reCAPTCHA fallback after: ' + m.slice(0, 200), ''); } catch (_) {}
      await clearPhoneListeners(); vid = '';
      try { await FinNative.forceRecaptchaFlow({ on: true }); } catch (_) {}
      try {
        return await attempt();
      } finally {
        try { await FinNative.forceRecaptchaFlow({ on: false }); } catch (_) {}
      }
    }
  },

  async verify(code, ph) {
    requireAuth();
    if (linkMode) {
      const u = auth.currentUser;
      if (!u) throw new Error('Sign in again to connect your mobile number');
      let credential;
      if (phoneAutoVerified && linkCred) credential = PhoneAuthProvider.credential(linkCred.verificationId, linkCred.verificationCode);
      else {
        if (!vid) throw new Error('No verification ID – request a new code');
        const c = String(code || '').replace(/\D/g, '');
        if (c.length < 6) throw new Error('Enter the 6-digit code');
        credential = PhoneAuthProvider.credential(vid, c);
      }
      phoneAutoVerified = false; linkCred = null; vid = ''; linkMode = false;
      try {
        const res = await linkWithCredential(u, credential);
        return { m: 'Phone', ph: res.user.phoneNumber || ph || '', uid: res.user.uid, linked: true };
      } catch (e) {
        if (/provider-already-linked/i.test(String((e && (e.code || e.message)) || ''))) {
          await updatePhoneNumber(u, credential);
          return { m: 'Phone', ph: u.phoneNumber || ph || '', uid: u.uid, linked: true };
        }
        throw e;
      }
    }
    if (phoneAutoVerified) { phoneAutoVerified = false; const u = auth.currentUser; return { m: 'Phone', ph: ph || '', uid: u ? u.uid : '', name: (u && u.displayName) || '', isNew: false }; }
    if (!vid) throw new Error('No verification ID – request a new code');
    const c = String(code || '').replace(/\D/g, '');
    if (c.length < 6) throw new Error('Enter the 6-digit code');
    const cred = await signInWithCredential(auth, PhoneAuthProvider.credential(vid, c));
    vid = '';
    const isNew = !!(cred.user.metadata && cred.user.metadata.creationTime &&
      Math.abs(Date.now() - Date.parse(cred.user.metadata.creationTime)) < 120000);
    return { m: 'Phone', ph: ph || '', uid: cred.user.uid, name: cred.user.displayName || '', isNew };
  },

  async emailSignIn(email, password) {
    requireAuth();
    const cred = await signInWithEmailAndPassword(auth, String(email).trim().toLowerCase(), password);
    return { m: 'Email', email: cred.user.email, uid: cred.user.uid, name: cred.user.displayName || '' };
  },

  async emailRegister(email, password) {
    requireAuth();
    const cred = await createUserWithEmailAndPassword(auth, String(email).trim().toLowerCase(), password);
    try { await sendEmailVerification(cred.user); } catch (_) {}
    return { m: 'Email', email: cred.user.email, uid: cred.user.uid, name: cred.user.displayName || '', isNew: true, emailVerified: !!cred.user.emailVerified };
  },

  async changePassword(oldPassword, newPassword) {
    requireAuth();
    const u = auth.currentUser;
    if (!u) throw new Error('Sign in again to change your password');
    if (!u.email) throw new Error('Password change needs an email account. You signed in with your phone number.');
    // Reauthenticate with the old password first (Firebase requirement and
    // proof it is really the account owner), then set the new password.
    const cred = EmailAuthProvider.credential(u.email, oldPassword);
    try {
      await reauthenticateWithCredential(u, cred);
    } catch (e) {
      const c = String((e && (e.code || e.message)) || '');
      if (/wrong-password|invalid-credential|INVALID_LOGIN_CREDENTIALS/i.test(c)) {
        throw new Error('Old password is incorrect');
      }
      throw e;
    }
    await updatePassword(u, newPassword);
  },

  async emailReset(email) {
    requireAuth();
    await sendPasswordResetEmail(auth, String(email).trim().toLowerCase());
  },

  async google() {
    requireAuth();
    let cred;
    if (nat) {
      // Native Google account picker via the Capacitor Firebase plugin,
      // then exchange the ID token with the JS SDK so Firestore sync and
      // session persistence work exactly like email sign-in.
      const res = await FA.signInWithGoogle();
      const idToken = res && res.credential && res.credential.idToken;
      if (!idToken) throw new Error('Google sign-in did not return a token. Please try again');
      cred = await signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
    } else if (/iPhone|iPad|iPod/.test(navigator.userAgent || '') ||
               (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
      // iOS Safari / home-screen PWA: popups are unreliable, use redirect.
      // getRedirectResult() below completes sign-in when Google returns.
      await signInWithRedirect(auth, new GoogleAuthProvider());
      return { m: 'Google', pendingRedirect: true };
    } else {
      cred = await signInWithPopup(auth, new GoogleAuthProvider());
    }
    const u = cred.user;
    const isNew = !!(u.metadata && u.metadata.creationTime &&
      Math.abs(Date.now() - Date.parse(u.metadata.creationTime)) < 120000);
    return { m: 'Google', email: u.email || '', uid: u.uid, name: u.displayName || '',
      photo: u.photoURL || '', isNew, emailVerified: !!u.emailVerified };
  },

  async apple() {
    throw new Error('Apple Sign-In is not configured. Please use Google or Email.');
  },

  async start() { await startSync(); },

  currentUser() {
    const u = auth && auth.currentUser;
    return u ? { uid: u.uid, email: u.email || '', phone: u.phoneNumber || '', name: u.displayName || '', emailVerified: !!u.emailVerified, providers: (u.providerData || []).map((p) => p.providerId) } : null;
  },

  push() {
    if (!uidNow()) { setSync('local'); return; }
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => { pushCloud(); }, 1200);
  },

  syncNow() { return startSync(); },
  syncState() { return syncState; },

  async saveProfile(profile) {
    if (auth && auth.currentUser && profile && profile.name) {
      try { await updateProfile(auth.currentUser, { displayName: profile.name }); } catch (_) {}
    }
    await pushCloud();
  },

  async out() {
    outing = true;
    pulledForUid = null; pushDirty = false;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    retryDelay = 0;
    await clearPhoneListeners().catch(() => {});
    try { await FA.signOut(); } catch (_) {}
    if (auth) {
      try { await signOut(auth); } catch (_) {}
    }
  },

  async exp(csv) {
    if (nat) {
      const r = await Filesystem.writeFile({
        path: 'finsab.csv',
        data: csv,
        directory: Directory.Cache,
        encoding: Encoding.UTF8
      });
      await Share.share({ title: 'FinSab export', url: r.uri });
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = 'finsab.csv';
      a.click();
    }
  },

  async shareFile(name, data, isBase64) {
    if (nat) {
      const r = await Filesystem.writeFile({
        path: name,
        data,
        directory: Directory.Cache,
        ...(isBase64 ? {} : { encoding: Encoding.UTF8 })
      });
      await Share.share({ title: 'FinSab export', url: r.uri });
    } else {
      const bytes = isBase64
        ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
        : data;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes], {
        type: name.endsWith('.pdf') ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
  },

  async exportExcel(rows) {
    const XLSX = await import('xlsx');
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 12 }, { wch: 14 }, { wch: 28 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'FinSab');
    const b64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
    await Cloud.shareFile('FinSab-data.xlsx', b64, true);
  },

  async parseSheet(arrayBuffer) {
    const XLSX = await import('xlsx');
    const wb = XLSX.read(arrayBuffer, { type: 'array', cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    return XLSX.utils.sheet_to_json(ws, { defval: '', raw: true });
  },

  hap() {
    if (nat) {
      Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
    }
  },

  /* ---- FinSab native features ---- */
  isNative() { return nat; },

  /* Permission-free auto-add: SMS User Consent (Google prompt per
     message) + share intent. No SMS/notification-access permission. */
  async autoStart() {
    if (!nat) return { native: false };
    try { await FinAuto.startSmsConsent(); return { native: true }; }
    catch (_) { return { native: true }; }
  },
  async autoSetEnabled(enabled) {
    if (!nat) return;
    try { await FinAuto.setEnabled({ enabled: !!enabled }); } catch (_) {}
  },
  async autoDrain() {
    if (!nat) return [];
    try { const r = await FinAuto.drainQueue(); return r.messages || []; }
    catch (_) { return []; }
  },
  async autoListen(cb) {
    if (!nat) return;
    try { await FinAuto.addListener('autoMessage', cb); } catch (_) {}
  },

  async notifyPermission() {
    if (!nat) return false;
    try {
      let p = await LocalNotifications.checkPermissions();
      if (p.display !== 'granted') p = await LocalNotifications.requestPermissions();
      return p.display === 'granted';
    } catch (_) { return false; }
  },
  async notifyNow(id, title, body) {
    if (!nat) return;
    try {
      await LocalNotifications.schedule({ notifications: [{ id, title, body, schedule: { at: new Date(Date.now() + 1000) } }] });
    } catch (_) {}
  },
  /** Daily reminder + upcoming recurring reminders. Replaces prior schedule. */
  async scheduleReminders(reminderTime, upcoming) {
    if (!nat) return;
    try {
      const pending = await LocalNotifications.getPending();
      const ours = pending.notifications.filter((n) => n.id >= 1000 && n.id < 2000);
      if (ours.length) await LocalNotifications.cancel({ notifications: ours });
      const list = [];
      if (reminderTime) {
        const [hh, mm] = reminderTime.split(':').map(Number);
        list.push({ id: 1000, title: 'FinSab', body: 'Add today\'s expenses — it takes 10 seconds.',
          schedule: { on: { hour: hh, minute: mm }, allowWhileIdle: true } });
      }
      (upcoming || []).slice(0, 20).forEach((u, i) => {
        const at = new Date(u.date + 'T09:00:00');
        if (at > new Date()) list.push({ id: 1010 + i, title: 'Recurring due tomorrow',
          body: u.label, schedule: { at: new Date(at.getTime() - 86400000), allowWhileIdle: true } });
      });
      if (list.length) await LocalNotifications.schedule({ notifications: list });
    } catch (_) {}
  },

  async biometricAvailable() {
    if (!nat) return false;
    try { const r = await FinNative.biometricAvailable(); return !!r.available; } catch (_) { return false; }
  },
  async biometricAuth() {
    if (!nat) throw new Error('UNAVAILABLE');
    return FinNative.biometricAuth();
  },
  async ocrReceipt(base64) {
    if (!nat) throw new Error('Receipt scan needs the Android app');
    const r = await FinNative.ocrReceipt({ base64 });
    return r.text || '';
  },
  widget(today, month) {
    if (!nat) return;
    FinNative.setWidgetData({ today, month, label: 'FinSab' }).catch(() => {});
  },

  /** Polished monthly PDF report, shared/downloaded. */
  async reportPdf(data, meta) {
    const { jsPDF } = await import('jspdf');
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const W = doc.internal.pageSize.getWidth();
    const cur = (meta && meta.cur) || '₹';
    const fmt = (n) => cur + Math.abs(Math.round(n)).toLocaleString('en-IN');
    doc.setFillColor(32, 32, 46); doc.rect(0, 0, W, 110, 'F');
    doc.setTextColor(155, 232, 195); doc.setFontSize(24); doc.setFont('helvetica', 'bold');
    doc.text('FinSab', 40, 48);
    doc.setTextColor(255, 255, 255); doc.setFontSize(13); doc.setFont('helvetica', 'normal');
    doc.text('Monthly money report · ' + data.ym, 40, 72);
    if (meta && meta.name) doc.text(meta.name, 40, 92);
    let y = 145;
    const line = (label, value, bold) => {
      doc.setFontSize(12); doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setTextColor(30, 30, 40); doc.text(label, 40, y);
      doc.text(value, W - 40, y, { align: 'right' }); y += 22;
    };
    line('Income', fmt(data.income));
    line('Expenses', fmt(data.expense));
    line(data.net >= 0 ? 'Saved' : 'Overspent', fmt(data.net), true);
    if (data.tb) line('Monthly budget', fmt(data.tb) + (data.expense > data.tb ? ' (over by ' + fmt(data.expense - data.tb) + ')' : ' (' + fmt(data.tb - data.expense) + ' left)'));
    line('Entries', String(data.entries));
    y += 12;
    doc.setFontSize(15); doc.setFont('helvetica', 'bold'); doc.text('Where the money went', 40, y); y += 24;
    for (const c of data.cats.slice(0, 12)) {
      doc.setFontSize(11); doc.setFont('helvetica', 'normal');
      doc.text(c.c, 40, y); doc.text(fmt(c.v) + '  (' + c.pct + '%)', W - 40, y, { align: 'right' });
      doc.setFillColor(230, 230, 238); doc.roundedRect(40, y + 5, W - 80, 6, 3, 3, 'F');
      doc.setFillColor(88, 86, 214); doc.roundedRect(40, y + 5, (W - 80) * Math.min(1, c.pct / 100), 6, 3, 3, 'F');
      y += 28; if (y > 760) { doc.addPage(); y = 60; }
    }
    y += 10;
    doc.setFontSize(15); doc.setFont('helvetica', 'bold'); doc.text('Biggest expenses', 40, y); y += 24;
    for (const t of data.top) {
      doc.setFontSize(11); doc.setFont('helvetica', 'normal');
      doc.text(t.d + '  ' + (t.c || '') + (t.n ? ' — ' + t.n : ''), 40, y);
      doc.text(fmt(t.a), W - 40, y, { align: 'right' });
      y += 20; if (y > 780) { doc.addPage(); y = 60; }
    }
    if (data.wallets && data.wallets.length) {
      y += 12; doc.setFontSize(15); doc.setFont('helvetica', 'bold'); doc.text('Wallets', 40, y); y += 24;
      for (const w of data.wallets) { line(w.n, fmt(w.bal)); }
    }
    doc.setFontSize(9); doc.setTextColor(140, 140, 150);
    doc.text('Generated by FinSab · by The Artful Developers', 40, 815);
    const b64 = doc.output('datauristring').split(',')[1];
    return Cloud.saveDownload('FinSab-report-' + data.ym + '.pdf', b64);
  },


  /** Save a file straight to the device (Downloads if possible, else Documents). No share sheet. */
  async saveDownload(name, b64) {
    if (!nat) {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      return 'Downloads/' + name;
    }
    try {
      await Filesystem.writeFile({ path: 'Download/' + name, data: b64, directory: Directory.ExternalStorage, recursive: true });
      return 'Downloads/' + name;
    } catch (_) {
      await Filesystem.writeFile({ path: name, data: b64, directory: Directory.Documents, recursive: true });
      return 'Documents/' + name;
    }
  },

  /** Crash/error reporting: no personal or financial data, queued offline. */
  logError(message, stack) {
    try {
      const scrub = (s) => String(s || '')
        .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
        .replace(/\+?\d[\d\s-]{8,}\d/g, '[number]')
        .replace(/[A-Za-z0-9_-]{32,}/g, '[token]');
      const q = JSON.parse(localStorage.getItem('finsabErrors') || '[]');
      q.push({ message: scrub(message).slice(0, 300),
               stack: scrub(stack).slice(0, 1200),
               version: '1.6.1', at: Date.now(),
               ua: (navigator.userAgent || '').slice(0, 120) });
      localStorage.setItem('finsabErrors', JSON.stringify(q.slice(-30)));
    } catch (_) {}
    Cloud.flushErrors();
  },
  async flushErrors() {
    const uid = uidNow(); if (!uid || !db) return;
    let q = [];
    try { q = JSON.parse(localStorage.getItem('finsabErrors') || '[]'); } catch (_) {}
    if (!q.length) return;
    try {
      for (const e of q) {
        await setDoc(doc(db, 'users', uid, 'errors', String(e.at) + '-' + Math.random().toString(36).slice(2, 7)), e);
      }
      localStorage.removeItem('finsabErrors');
    } catch (_) { /* stay queued */ }
  },


  /** HTTP that bypasses WebView CORS on native (CapacitorHttp). */
  async aiHttp(url, opts) {
    const o = opts || {};
    if (nat) {
      const r = await CapacitorHttp.request({
        url, method: o.method || 'GET', headers: o.headers || {},
        data: o.body, connectTimeout: 15000, readTimeout: 30000
      });
      return { status: r.status, text: typeof r.data === 'string' ? r.data : JSON.stringify(r.data || '') };
    }
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 30000);
    try {
      const r = await fetch(url, { method: o.method || 'GET', headers: o.headers || {}, body: o.body, signal: ctl.signal });
      return { status: r.status, text: await r.text() };
    } finally { clearTimeout(to); }
  },

  async secureScreen(on) {
    if (!nat) return;
    try { await FinNative.setSecure({ on: !!on }); } catch (_) {}
  },

  async resendVerification() {
    requireAuth();
    const u = auth.currentUser;
    if (!u) throw new Error('Sign in again to verify your email');
    if (!u.email) throw new Error('This account has no email address');
    await u.reload();
    if (u.emailVerified) return { already: true };
    await sendEmailVerification(u);
    return { sent: true };
  },

  async refreshUser() {
    if (!auth || !auth.currentUser) return null;
    try { await auth.currentUser.reload(); } catch (_) {}
    return Cloud.currentUser();
  },

  async revokeAllSessions() {
    const uid = uidNow(); if (!uid || !db) return;
    let dev = localStorage.getItem('finsabDeviceId');
    if (!dev) { dev = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('finsabDeviceId', dev); }
    await setDoc(doc(db, 'users', uid),
      { sessionEpoch: Date.now(), sessionDevice: dev }, { merge: true });
  },

  err(e) {
    return mapAuthError(e);
  }
};

window.Cloud = Cloud;

// Complete a Google redirect sign-in (iOS web/PWA) when returning from Google.
if (auth && !nat) {
  getRedirectResult(auth).then((res) => {
    if (res && res.user) {
      const u = res.user;
      const info = { m: 'Google', email: u.email || '', uid: u.uid, name: u.displayName || '',
        photo: u.photoURL || '', emailVerified: !!u.emailVerified,
        isNew: !!(u.metadata && u.metadata.creationTime &&
          Math.abs(Date.now() - Date.parse(u.metadata.creationTime)) < 300000) };
      if (typeof window.__finGoogleRedirect === 'function') window.__finGoogleRedirect(info);
    }
  }).catch((e) => { try { console.warn('[FinSab] Google redirect result:', e && e.code); } catch (_) {} });
}


window.addEventListener('error', (e) => {
  try { Cloud.logError(e.message, e.error && e.error.stack); } catch (_) {}
});
window.addEventListener('unhandledrejection', (e) => {
  try { Cloud.logError(e.reason && (e.reason.message || e.reason), e.reason && e.reason.stack); } catch (_) {}
});

if (auth) {
  let sawUser = false;
  onAuthStateChanged(auth, (u) => {
    if (u) { sawUser = true; startSync(); return; }
    // Only force re-login if we had a live Firebase session this run and it
    // ended. An initial null (restore race / persistence delay) must not
    // wipe the locally saved user and bounce back to the login screen.
    if (!u && sawUser && window.S && window.S.user && !outing) {
      window.S.user = null;
      try {
        localStorage.setItem('paisapal1', JSON.stringify(window.S));
      } catch (_) {}
      if (typeof window.ob === 'function') {
        if (Object.prototype.hasOwnProperty.call(window, 'OB')) {
          window.OB = null;
        }
        window.ob();
      }
    }
  });
}

if (nat) {
  StatusBar.setStyle({ style: Style.Dark }).catch(() => {});

  App.addListener('backButton', () => {
    const gd = document.getElementById('guide');
    if (gd && gd.style.display === 'block' && typeof window.gdDone === 'function') {
      window.gdDone();
      return;
    }
    const o = document.getElementById('ob');
    if (o && o.style.display === 'block') {
      const OB = window.OB;
      if (OB && (OB.s === 1 || OB.s === 2)) {
        OB.s = 0;
        window.ob();
      } else if (OB && (OB.s === 3 || OB.s === 6)) {
        OB.s = 2;
        window.ob();
      } else if (OB && OB.s === 4) {
        OB.s = 3;
        window.ob();
      } else if (OB && OB.s === 5 && window.S && window.S.pf && window.S.user) {
        if (typeof window.obx === 'function') window.obx();
      } else {
        App.exitApp();
      }
      return;
    }
    if (window.F && typeof window.cl === 'function') {
      window.cl();
      return;
    }
    if (window.tab !== 'tx' && typeof window.go === 'function') {
      window.go('tx');
      return;
    }
    App.exitApp();
  });
} else if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => {});
}

const sy = () => {
  const e = document.getElementById('sy');
  if (e) e.className = 'sy ' + (navigator.onLine ? '' : 'off');
};
if (typeof addEventListener === 'function') {
  addEventListener('online', () => { sy(); if (uidNow()) startSync(); });
  addEventListener('offline', sy);
  sy();
}
