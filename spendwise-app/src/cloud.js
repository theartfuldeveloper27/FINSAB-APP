/**
 * FinSab – Auth layer (Firebase Authentication only)
 *
 * Supported:
 *   - Phone Number + OTP  (Capacitor plugin + JS credential)
 *   - Email + Password    (Firebase JS SDK only)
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
  onAuthStateChanged
} from 'firebase/auth';
import { FirebaseAuthentication as FA } from '@capacitor-firebase/authentication';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { App } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import cfg from './firebase-config.js';
import { getFirestore, doc, getDoc, setDoc, deleteDoc, collection, getDocs } from 'firebase/firestore';
import { updateProfile, updatePassword } from 'firebase/auth';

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
  const code = (e && (e.code || e.message)) || '';
  const s = String(code);
  if (/cancel|closed|popup-closed|user-cancelled/i.test(s)) return 'Sign-in cancelled';
  if (/invalid-email/i.test(s)) return 'Enter a valid email address';
  if (/wrong-password|invalid-credential|user-not-found|INVALID_LOGIN_CREDENTIALS/i.test(s))
    return 'Wrong email or password';
  if (/email-already-in-use/i.test(s)) return 'This email is already registered – try Sign in';
  if (/weak-password/i.test(s)) return 'Password must be at least 6 characters';
  if (/requires-recent-login/i.test(s)) return 'Sign in again to change your password';
  if (/too-many-requests/i.test(s)) return 'Too many attempts. Please wait a moment';
  if (/network|unavailable|offline/i.test(s)) return 'Network error. Check your connection';
  if (/invalid-phone|missing-phone/i.test(s)) return 'Enter a valid phone number with country code';
  if (/invalid-verification-code|invalid-code/i.test(s)) return 'Wrong code, try again';
  if (/session-expired|code-expired/i.test(s)) return 'Code expired. Request a new one';
  if (/missing-verification|no verification/i.test(s)) return 'Request a new code first';
  if (/quota-exceeded|billing/i.test(s))
    return 'SMS quota finished for now. Try email login, or try again later';
  if (/captcha|recaptcha/i.test(s))
    return 'Verification check failed. Check internet and try again';
  if (/timeout/i.test(s))
    return 'Sending the code is taking too long. Check your network and try again';
  if (/operation-not-allowed/i.test(s))
    return 'This sign-in method is disabled in Firebase Console';
  if (/app-not-authorized|invalid-app-credential|missing-client/i.test(s))
    return 'Android app not authorised. Add SHA-1 and google-services.json in Firebase Console';
  return 'Sign-in failed. Check internet and try again';
}


/* ---------------- Firestore cloud sync (offline-first) ---------------- */
let syncState = 'local'; // local | syncing | synced | pending | error
let pushTimer = null;
let syncing = false;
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
  const [profSnap, entSnap, walSnap] = await Promise.all([
    getDoc(doc(db, 'users', uid)),
    getDocs(collection(db, 'users', uid, 'entries')),
    getDocs(collection(db, 'users', uid, 'wallets'))
  ]);
  const h = hashes();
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
    if ((p.updatedAt || 0) > (S.pfUpdatedAt || 0)) {
      if (p.profile) S.pf = { ...(S.pf || {}), ...p.profile };
      if (p.bud) S.bud = p.bud;
      if (typeof p.tb === 'number') S.tb = p.tb;
      if (p.cats) S.cats = p.cats;
      S.pfUpdatedAt = p.updatedAt || 0;
    }
  }
  saveHashes(h);
  try { localStorage.setItem('paisapal1', JSON.stringify(S)); } catch (_) {}
  if (typeof window.render === 'function') window.render();
}

async function pushCloud() {
  const uid = uidNow();
  if (!uid || !db || !window.S || syncing) { if (!uid) setSync('local'); return; }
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
    for (const k of Object.keys(h)) {
      if (!seen.has(k)) {
        const [kind, id] = [k.slice(0, 1), k.slice(2)];
        jobs.push(deleteDoc(doc(db, 'users', uid, kind === 'e' ? 'entries' : 'wallets', id)).then(() => { delete h[k]; }));
      }
    }
    S.pfUpdatedAt = Math.max(now, (S.pfUpdatedAt || 0) + 1);
    jobs.push(setDoc(doc(db, 'users', uid), {
      profile: S.pf || null, bud: S.bud || {}, tb: S.tb || 0, cats: S.cats || null,
      email: (auth.currentUser && auth.currentUser.email) || null,
      phone: (auth.currentUser && auth.currentUser.phoneNumber) || null,
      updatedAt: S.pfUpdatedAt
    }, { merge: true }));
    await Promise.all(jobs);
    saveHashes(h);
    try { localStorage.setItem('paisapal1', JSON.stringify(S)); } catch (_) {}
    setSync('synced');
  } catch (e) {
    console.warn('[FinSab] Cloud sync pending:', e && (e.code || e.message));
    setSync(navigator.onLine ? 'pending' : 'error');
  } finally { syncing = false; }
}

async function startSync() {
  if (!uidNow()) { setSync('local'); return; }
  if (!db) { setSync('pending'); return; }
  setSync('syncing');
  try { await pullCloud(); } catch (e) { console.warn('[FinSab] Cloud pull failed:', e && (e.code || e.message)); setSync('pending'); return; }
  await pushCloud();
}

const Cloud = {
  async sendCode(num) {
    requireAuth();
    const phoneNumber = String(num || '').trim();
    if (!phoneNumber || phoneNumber.length < 8) {
      throw new Error('Enter a valid phone number with country code');
    }

    // Prevent stale listeners from previous OTP attempts
    await clearPhoneListeners();
    vid = '';

    return new Promise(async (resolve, reject) => {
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
                await signInWithCredential(auth, PhoneAuthProvider.credential(cred.verificationId, cred.verificationCode));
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
            done(reject, new Error(msg));
          });
          phoneHandles.push(failHandle);
        } catch (_) {}

        const options = { phoneNumber };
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
        await FA.signInWithPhoneNumber(options);
      } catch (e) {
        done(reject, e);
      }
    });
  },

  async verify(code, ph) {
    requireAuth();
    if (phoneAutoVerified) { phoneAutoVerified = false; return { m: 'Phone', ph: ph || '' }; }
    if (!vid) throw new Error('No verification ID – request a new code');
    const c = String(code || '').replace(/\D/g, '');
    if (c.length < 6) throw new Error('Enter the 6-digit code');
    await signInWithCredential(auth, PhoneAuthProvider.credential(vid, c));
    vid = '';
    return { m: 'Phone', ph: ph || '' };
  },

  async emailSignIn(email, password) {
    requireAuth();
    const cred = await signInWithEmailAndPassword(auth, String(email).trim().toLowerCase(), password);
    return { m: 'Email', email: cred.user.email };
  },

  async emailRegister(email, password) {
    requireAuth();
    const cred = await createUserWithEmailAndPassword(auth, String(email).trim().toLowerCase(), password);
    return { m: 'Email', email: cred.user.email };
  },

  async changePassword(password) {
    requireAuth();
    if (!auth.currentUser) throw new Error('Sign in again to change your password');
    await updatePassword(auth.currentUser, password);
  },

  async emailReset(email) {
    requireAuth();
    await sendPasswordResetEmail(auth, String(email).trim().toLowerCase());
  },

  async apple() {
    throw new Error('Apple Sign-In is not configured. Please use Phone or Email.');
  },

  async start() { await startSync(); },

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
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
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

  err(e) {
    return mapAuthError(e);
  }
};

window.Cloud = Cloud;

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
    const o = document.getElementById('ob');
    if (o && o.style.display === 'block') {
      const OB = window.OB;
      if (OB && (OB.s === 1 || OB.s === 2)) {
        OB.s = 0;
        window.ob();
      } else if (OB && OB.s === 3) {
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
  navigator.serviceWorker.register('/sw.js').catch(() => {});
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
