/**
 * Patches android/ Gradle files for Google Services + Firebase BoM
 * after `npx cap add android` / `npx cap sync android`.
 * Run: node scripts/patch-android-firebase.js
 *
 * Compatible with Capacitor-generated Groovy (.gradle) files only.
 * Does not mix Groovy and Kotlin DSL syntax.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const android = path.join(root, 'android');

function exists(p) {
  return fs.existsSync(p);
}

function read(p) {
  return fs.readFileSync(p, 'utf8');
}

function write(p, s) {
  fs.writeFileSync(p, s, 'utf8');
  console.log('Updated', path.relative(root, p));
}

if (!exists(android)) {
  console.error('android/ not found. Run: npx cap add android');
  process.exit(1);
}

// Prefer Groovy files (Capacitor default). Skip .kts to avoid mixed DSL.
const rootGradleGroovy = path.join(android, 'build.gradle');
const rootGradleKts = path.join(android, 'build.gradle.kts');
const appGradleGroovy = path.join(android, 'app', 'build.gradle');
const appGradleKts = path.join(android, 'app', 'build.gradle.kts');
const settingsGroovy = path.join(android, 'settings.gradle');
const settingsKts = path.join(android, 'settings.gradle.kts');

if (exists(rootGradleKts) && !exists(rootGradleGroovy)) {
  console.warn(
    'WARNING: android/build.gradle.kts found without build.gradle. ' +
      'This patch script only edits Groovy DSL. Apply Google Services plugin manually in Kotlin DSL.'
  );
}
if (exists(appGradleKts) && !exists(appGradleGroovy)) {
  console.warn(
    'WARNING: android/app/build.gradle.kts found without app/build.gradle. ' +
      'This patch script only edits Groovy DSL.'
  );
}

// 1) Copy google-services.json
const gsSrc = path.join(root, 'google-services.json');
const gsDst = path.join(android, 'app', 'google-services.json');
if (exists(gsSrc)) {
  fs.mkdirSync(path.dirname(gsDst), { recursive: true });
  fs.copyFileSync(gsSrc, gsDst);
  console.log('Copied google-services.json → android/app/');
} else {
  console.warn('WARNING: google-services.json missing at project root');
}

// 2) Root build.gradle (Groovy) – Google Services classpath
if (exists(rootGradleGroovy)) {
  let s = read(rootGradleGroovy);
  if (!s.includes('com.google.gms:google-services') && !s.includes('com.google.gms.google-services')) {
    if (s.includes('dependencies {')) {
      s = s.replace(
        /dependencies\s*\{/,
        'dependencies {\n        classpath "com.google.gms:google-services:4.4.2"'
      );
    } else {
      s +=
        '\nbuildscript {\n  repositories {\n    google()\n    mavenCentral()\n  }\n  dependencies {\n    classpath "com.google.gms:google-services:4.4.2"\n  }\n}\n';
    }
    write(rootGradleGroovy, s);
  } else {
    console.log('Root build.gradle already has google-services');
  }
}

// settings.gradle (Groovy) – pluginManagement version for newer AGP style
if (exists(settingsGroovy)) {
  let s = read(settingsGroovy);
  if (!s.includes('com.google.gms.google-services')) {
    if (s.includes('plugins {')) {
      s = s.replace(
        /plugins\s*\{/,
        'plugins {\n    id \'com.google.gms.google-services\' version \'4.4.2\' apply false'
      );
      write(settingsGroovy, s);
    }
  } else {
    console.log('settings.gradle already has google-services plugin id');
  }
}

// 3) app/build.gradle (Groovy) – apply plugin + Firebase BoM
if (exists(appGradleGroovy)) {
  let s = read(appGradleGroovy);
  if (!s.includes('com.google.gms.google-services')) {
    if (/apply\s+plugin\s*:/.test(s)) {
      s = s.replace(
        /(apply\s+plugin\s*:\s*[^\n]+\n)+/,
        (m) => m + 'apply plugin: \'com.google.gms.google-services\'\n'
      );
    } else if (s.includes('plugins {')) {
      s = s.replace(
        /plugins\s*\{/,
        'plugins {\n    id \'com.google.gms.google-services\''
      );
    } else {
      s = 'apply plugin: \'com.google.gms.google-services\'\n' + s;
    }
  }
  if (!s.includes('firebase-bom')) {
    if (s.includes('dependencies {')) {
      s = s.replace(
        /dependencies\s*\{/,
        `dependencies {
    implementation platform('com.google.firebase:firebase-bom:33.7.0')
    implementation 'com.google.firebase:firebase-auth'`
      );
    }
  }
  // Ensure applicationId matches google-services package
  if (s.includes('applicationId') && !s.includes('finsab.app')) {
    s = s.replace(/applicationId\s+["'][^"']+["']/, 'applicationId "finsab.app"');
  }
  write(appGradleGroovy, s);
}

// 4) variables.gradle – Google provider OFF (Phone + Email only; no Google Sign-In)
const vars = path.join(android, 'variables.gradle');
if (exists(vars)) {
  let s = read(vars);
  if (!s.includes('rgcfaIncludeGoogle')) {
    if (s.includes('ext {')) {
      s = s.replace(/ext\s*\{/, 'ext {\n    rgcfaIncludeGoogle = false');
    } else {
      s += '\next {\n    rgcfaIncludeGoogle = false\n}\n';
    }
    write(vars, s);
  } else {
    s = s.replace(/rgcfaIncludeGoogle\s*=\s*true/, 'rgcfaIncludeGoogle = false');
    write(vars, s);
    console.log('variables.gradle: rgcfaIncludeGoogle set to false (Phone/Email only)');
  }
}

// 5) Fixed debug signing key — CRITICAL for Phone Auth.
// CI runners generate a fresh debug keystore each run, so the SHA-1 keeps
// changing and Firebase rejects OTP (app-not-authorized). Signing every
// debug build with the committed finsab-debug.keystore keeps one stable
// SHA-1 that can be registered once in Firebase Console.
const ksSrc = path.join(root, 'finsab-debug.keystore');
const ksDst = path.join(android, 'app', 'finsab-debug.keystore');
if (exists(ksSrc) && exists(appGradleGroovy)) {
  fs.copyFileSync(ksSrc, ksDst);
  let g = read(appGradleGroovy);
  if (!g.includes('finsab-debug.keystore')) {
    const signing = `
    signingConfigs {
        debug {
            storeFile file('finsab-debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
`;
    if (g.includes('buildTypes {')) {
      g = g.replace(/buildTypes\s*\{/, signing + '    buildTypes {');
      g = g.replace(/(buildTypes\s*\{\s*debug\s*\{)/, '$1\n            signingConfig signingConfigs.debug');
      if (!g.includes('signingConfig signingConfigs.debug')) {
        g = g.replace(/buildTypes\s*\{/, 'buildTypes {\n        debug {\n            signingConfig signingConfigs.debug\n        }');
      }
    } else {
      g = g.replace(/android\s*\{/, 'android {' + signing);
    }
    write(appGradleGroovy, g);
    console.log('Fixed debug signing key configured (stable SHA-1 for Phone Auth)');
  }
} else {
  console.warn('WARNING: finsab-debug.keystore missing — Phone Auth SHA-1 will change every CI build');
}

console.log('Android Firebase patch complete (Groovy only, Phone + Email Auth).');

// 6) FinSab branding: launcher icons from committed logo assets + app label.
// android/ is regenerated in CI, so icons are injected here every build.
(function finsabBranding() {
  const res = path.join(android, 'app', 'src', 'main', 'res');
  const fgSrc = path.join(root, 'assets', 'icon-foreground.png');
  const iconSrc = path.join(root, 'assets', 'icon-only.png');
  if (exists(res) && exists(fgSrc)) {
    // Adaptive icon: charcoal background + logo foreground
    const anydpi = path.join(res, 'mipmap-anydpi-v26');
    fs.mkdirSync(anydpi, { recursive: true });
    const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;
    fs.writeFileSync(path.join(anydpi, 'ic_launcher.xml'), adaptive);
    fs.writeFileSync(path.join(anydpi, 'ic_launcher_round.xml'), adaptive);
    const values = path.join(res, 'values');
    fs.mkdirSync(values, { recursive: true });
    fs.writeFileSync(path.join(values, 'ic_launcher_background.xml'),
      '<?xml version="1.0" encoding="utf-8"?>\n<resources><color name="ic_launcher_background">#20202E</color></resources>\n');
    // Density buckets: foreground (432 base) + legacy icon (192 base)
    const dens = [['mdpi', 108, 48], ['hdpi', 162, 72], ['xhdpi', 216, 96], ['xxhdpi', 324, 144], ['xxxhdpi', 432, 192]];
    for (const [d] of dens) {
      const dir = path.join(res, 'mipmap-' + d);
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(fgSrc, path.join(dir, 'ic_launcher_foreground.png'));
      if (exists(iconSrc)) {
        fs.copyFileSync(iconSrc, path.join(dir, 'ic_launcher.png'));
        fs.copyFileSync(iconSrc, path.join(dir, 'ic_launcher_round.png'));
      }
    }
    console.log('FinSab launcher icons injected (adaptive + legacy)');
  }
  // App label -> FinSab in strings.xml / manifest
  const strings = path.join(res, 'values', 'strings.xml');
  if (exists(strings)) {
    let s = read(strings);
    s = s.replace(/(<string name="app_name">)[^<]*(<\/string>)/, '$1FinSab$2')
         .replace(/(<string name="title_activity_main">)[^<]*(<\/string>)/, '$1FinSab$2');
    write(strings, s);
  }
})();

// 7) FinSab native features: notification auto-add, biometric, OCR, home widget.
// Templates live in scripts/native/ and are injected into the generated
// android/ project on every CI build.
(function finsabNative() {
  const srcDir = path.join(root, 'scripts', 'native');
  const javaDir = path.join(android, 'app', 'src', 'main', 'java', 'finsab', 'app');
  const res = path.join(android, 'app', 'src', 'main', 'res');
  if (!exists(srcDir) || !exists(javaDir)) {
    console.warn('WARNING: native templates or java dir missing — skipping FinSab native features');
    return;
  }
  for (const f of ['FinNotifPlugin.java', 'FinNotifListener.java', 'FinNativePlugin.java', 'FinWidgetProvider.java']) {
    fs.copyFileSync(path.join(srcDir, f), path.join(javaDir, f));
  }
  fs.mkdirSync(path.join(res, 'layout'), { recursive: true });
  fs.mkdirSync(path.join(res, 'xml'), { recursive: true });
  fs.copyFileSync(path.join(srcDir, 'finsab_widget.xml'), path.join(res, 'layout', 'finsab_widget.xml'));
  fs.copyFileSync(path.join(srcDir, 'finsab_widget_info.xml'), path.join(res, 'xml', 'finsab_widget_info.xml'));

  // MainActivity: register custom plugins
  const main = path.join(javaDir, 'MainActivity.java');
  if (exists(main)) {
    let s = read(main);
    if (s.includes('FinSmsPlugin')) {
      write(main, s.replace('registerPlugin(FinSmsPlugin.class);', 'registerPlugin(FinNotifPlugin.class);'));
    } else if (!s.includes('FinNotifPlugin')) {
      s = s.replace(/public class MainActivity extends BridgeActivity \{\}/,
`public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(FinNotifPlugin.class);
        registerPlugin(FinNativePlugin.class);
        super.onCreate(savedInstanceState);
    }
}`);
      write(main, s);
    }
  }
  // Remove stale SMS native files from previously generated projects
  for (const f of ['FinSmsPlugin.java', 'FinSmsReceiver.java']) {
    const stale = path.join(javaDir, f);
    if (exists(stale)) fs.unlinkSync(stale);
  }

  // AndroidManifest: biometric/notification permissions, notification listener, widget
  const manifest = path.join(android, 'app', 'src', 'main', 'AndroidManifest.xml');
  if (exists(manifest)) {
    let s = read(manifest);
    const perms = [
      'android.permission.USE_BIOMETRIC',
      'android.permission.POST_NOTIFICATIONS',
    ];
    // Migration: Play Protect blocks sideloaded SMS apps — strip SMS access.
    s = s.replace(/\s*<uses-permission android:name="android\.permission\.(READ_SMS|RECEIVE_SMS)" \/>/g, '');
    s = s.replace(/\s*<receiver\s+android:name="\.FinSmsReceiver"[\s\S]*?<\/receiver>/, '');
    for (const p of perms) {
      if (!s.includes(p)) {
        s = s.replace('</manifest>', `    <uses-permission android:name="${p}" />\n</manifest>`);
      }
    }
    if (!s.includes('FinNotifListener')) {
      s = s.replace('</application>', `        <service
            android:name=".FinNotifListener"
            android:label="FinSab transaction alerts"
            android:exported="false"
            android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE">
            <intent-filter>
                <action android:name="android.service.notification.NotificationListenerService" />
            </intent-filter>
        </service>
    </application>`);
    }
    if (!s.includes('FinWidgetProvider')) {
      s = s.replace('</application>', `        <receiver
            android:name=".FinWidgetProvider"
            android:exported="false"
            android:label="FinSab">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data
                android:name="android.appwidget.provider"
                android:resource="@xml/finsab_widget_info" />
        </receiver>
    </application>`);
    }
    write(manifest, s);
  }

  // Gradle deps: biometric + ML Kit text recognition
  if (exists(appGradleGroovy)) {
    let g = read(appGradleGroovy);
    const deps = [
      "implementation 'androidx.biometric:biometric:1.1.0'",
      "implementation 'com.google.android.gms:play-services-mlkit-text-recognition:19.0.1'",
    ];
    for (const d of deps) {
      if (!g.includes(d.split("'")[1])) {
        g = g.replace(/dependencies\s*\{/, 'dependencies {\n    ' + d);
      }
    }
    write(appGradleGroovy, g);
  }
  console.log('FinSab native features injected (notifications, biometric, OCR, widget)');
})();
