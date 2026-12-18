/**
 * SpendWISE – Auth layer (Firebase Authentication only)
 *
 * Supported:
 *   - Phone Number + OTP  (Capacitor plugin + JS credential)
 *   - Email + Password    (Firebase JS SDK only)
 *
 * NOT used: Google, Apple, Firestore, Realtime Database, Storage
 * All financial data stays in localStorage (key: paisapal1)
 */

import { initializeApp } from 'firebase/app';
import {
  getAuth,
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

const isPlaceholder =
  !cfg ||
  !cfg.apiKey ||
  String(cfg.apiKey).includes('PASTE') ||
  cfg.apiKey === 'PASTE_YOUR_API_KEY';

if (isPlaceholder) {
  console.error(
    '[SpendWISE] Firebase config is incomplete. Edit src/firebase-config.js with your Web app credentials from Firebase Console.'
  );
}

let app = null;
let auth = null;

try {
  if (!isPlaceholder) {
    app = initializeApp(cfg);
    auth = getAuth(app);
  }
} catch (e) {
  console.error('[SpendWISE] Firebase initializeApp failed:', e && e.message ? e.message : e);
  auth = null;
}

let vid = '';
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
  if (/too-many-requests/i.test(s)) return 'Too many attempts. Please wait a moment';
  if (/network|unavailable|offline/i.test(s)) return 'Network error. Check your connection';
  if (/invalid-phone|missing-phone/i.test(s)) return 'Enter a valid phone number with country code';
  if (/invalid-verification-code|invalid-code/i.test(s)) return 'Wrong code, try again';
  if (/session-expired|code-expired/i.test(s)) return 'Code expired. Request a new one';
  if (/missing-verification|no verification/i.test(s)) return 'Request a new code first';
  if (/operation-not-allowed/i.test(s))
    return 'This sign-in method is disabled in Firebase Console';
  if (/app-not-authorized|invalid-app-credential|missing-client/i.test(s))
    return 'Android app not authorised. Add SHA-1 and google-services.json in Firebase Console';
  return 'Sign-in failed. Check internet and try again';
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

        await FA.signInWithPhoneNumber(options);
      } catch (e) {
        done(reject, e);
      }
    });
  },

  async verify(code, ph) {
    requireAuth();
    if (!vid) throw new Error('No verification ID – request a new code');
    const c = String(code || '').replace(/\D/g, '');
    if (c.length < 6) throw new Error('Enter the 6-digit code');
    await signInWithCredential(auth, PhoneAuthProvider.credential(vid, c));
    vid = '';
    return { m: 'Phone', ph: ph || '' };
  },

  async emailSignIn(email, password) {
    requireAuth();
    const cred = await signInWithEmailAndPassword(auth, String(email).trim(), password);
    return { m: 'Email', email: cred.user.email };
  },

  async emailRegister(email, password) {
    requireAuth();
    const cred = await createUserWithEmailAndPassword(auth, String(email).trim(), password);
    return { m: 'Email', email: cred.user.email };
  },

  async apple() {
    throw new Error('Apple Sign-In is not configured. Please use Phone or Email.');
  },

  start() {
    return Promise.resolve();
  },

  push() {},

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
        path: 'spendwise.csv',
        data: csv,
        directory: Directory.Cache,
        encoding: Encoding.UTF8
      });
      await Share.share({ title: 'SpendWISE export', url: r.uri });
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = 'spendwise.csv';
      a.click();
    }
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
  onAuthStateChanged(auth, (u) => {
    if (!u && window.S && window.S.user && !outing) {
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
      if (OB && (OB.s === 2 || OB.s === 3 || OB.s === 4)) {
        OB.s = OB.s === 4 ? 1 : OB.s - 1;
        window.ob();
      } else if (OB && OB.s === 1 && !(window.S && window.S.pf)) {
        OB.s = 0;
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
  addEventListener('online', sy);
  addEventListener('offline', sy);
  sy();
}
