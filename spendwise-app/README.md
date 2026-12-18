# SpendWISE – Stable Android APK (Auth-only Firebase)

Existing UI, colours, layouts, animations and **localStorage** financial data are preserved.  
Firestore / cloud database sync has been removed. Firebase is used **only** for authentication.

## Authentication (implemented)

| Method | Implementation |
|--------|----------------|
| **Phone Number + OTP** | `@capacitor-firebase/authentication` → `phoneCodeSent` → `signInWithCredential` (JS) |
| **Email + Password** | Firebase JS SDK (`signSignIn` / `createUserWithEmailAndPassword`) |
| Google (optional) | Plugin + JS credential (requires SHA-1 + `google-services.json`) |

No Email OTP / passwordless email. No Firestore. No Realtime Database. No Storage.

---

## 1. Firebase setup (required)

### Web appId still required

`google-services.json` is for **Android**. The JS SDK also needs a **Web app** in the same Firebase project:

1. Firebase Console → Project settings → Your apps → **Add app → Web**
2. Copy the `appId` (looks like `1:849092495464:web:xxxxxxxx`) into `src/firebase-config.js`

Other fields (`apiKey`, `projectId`, `authDomain`, etc.) are already filled from your project `finsab-a81a9`.



1. [Firebase Console](https://console.firebase.google.com) → project → **Authentication → Sign-in method**
   - Enable **Email/Password**
   - Enable **Phone**
   - Enable **Google** (optional)
2. **Project settings → Your apps → Web app** → copy config into:

   ```
   src/firebase-config.js
   ```

   Replace every `PASTE_YOUR_…` value.

3. **Add Android app** with package name: `finsab.app`  
   Download `google-services.json`.

4. For Phone / Google on Android, add your **SHA-1** fingerprint on the Android app in Firebase, then re-download `google-services.json` if needed.

### google-services.json for GitHub Actions

Either:

- Commit `google-services.json` at the **repo root** (private repos only), **or**
- Repository **Settings → Secrets → Actions** → create secret `GOOGLE_SERVICES_JSON` with the **full file contents**.

---

## 2. Generate APK (no Android Studio on your laptop)

### Recommended: GitHub Actions

1. Push this project to GitHub.
2. Add `google-services.json` (file or secret) as above.
3. **Actions → Build Android APK → Run workflow**.
4. Download artifact `spendwise-debug-apk` and install on a device.

The workflow:

- Builds web assets with Vite  
- Runs `npx cap add android` + `cap sync`  
- Injects `rgcfaIncludeGoogle` for the Capacitor Firebase plugin  
- Applies the Google Services Gradle plugin  
- Runs `./gradlew assembleDebug`  
- Uploads the APK  

### Manual (any machine with Node + JDK 21)

```bash
npm install
# edit src/firebase-config.js
npm run build
npx cap add android
# copy google-services.json → android/app/
npx cap sync android
# optional: set rgcfaIncludeGoogle = true in android/variables.gradle
cd android && ./gradlew assembleDebug
# APK → android/app/build/outputs/apk/debug/app-debug.apk
```

---

## 3. Why previous Android builds crashed (and what was fixed)

| Cause | Fix |
|-------|-----|
| Firestore init + listeners on every launch | Removed entirely; localStorage only |
| Placeholder Firebase config | Clear error; auth methods refuse with a readable message |
| Missing Vite / `webDir` setup | `vite.config.js` + `webDir: "dist"` |
| Plugin not linked / no `google-services.json` | CI places the file and applies Google Services plugin |
| Google provider native deps missing | CI sets `rgcfaIncludeGoogle = true` |
| Email via native plugin with `skipNativeAuth: true` | Email uses **JS SDK only** (plugin rejects email when skipNativeAuth is true) |
| Race: UI calling `Cloud` before module load | `window.Cloud` assigned at end of module; UI already guards with `window.Cloud &&` |
| Unmapped auth errors | Shared `Cloud.err()` / `erm()` mapper for Phone, Email, Google |

---

## 4. Files

| File | Role |
|------|------|
| `src/cloud.js` | Auth only; Phone OTP + Email/Password + Google; native back button |
| `src/firebase-config.js` | **You** paste Web config here |
| `index.html` | Existing UI + Email screens; local data |
| `capacitor.config.json` | `skipNativeAuth: true`, providers `phone` + `google.com` |
| `vite.config.js` | Production build → `dist/` |
| `.github/workflows/build-apk.yml` | Cloud APK pipeline |

---

## 5. Device test checklist

After installing the debug APK:

- [ ] App opens without crash / permanent white screen  
- [ ] Onboarding → Login  
- [ ] **Phone OTP**: number → SMS → code → signed in  
- [ ] **Email + Password**: create account and sign in  
- [ ] Profile (name / region / language) saves  
- [ ] Add expense/income; totals update; data survives app kill  
- [ ] Export CSV  
- [ ] Android back button closes sheets / changes tabs correctly  
- [ ] Offline: app opens and shows previously saved local data  
- [ ] Log out returns to login  

**Note:** A full Android device runtime test was not performed in the environment that produced this package. After you supply real Firebase credentials and build the APK, use the checklist above. If a crash occurs, capture logcat around the failure step and report it.

---

## 6. Local web preview

```bash
npm install
npm run dev
```

Phone OTP on web uses invisible reCAPTCHA (`#rc`). Email + Password works on web with the same Firebase config.
