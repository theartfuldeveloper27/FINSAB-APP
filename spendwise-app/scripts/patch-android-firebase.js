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

console.log('Android Firebase patch complete (Groovy only, Phone + Email Auth).');
