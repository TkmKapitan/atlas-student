/**
 * Build the Android app: `atlas apk`.
 *
 * The phone client is packaged with Capacitor in a folder of its own (by default
 * `<home>/atlas-student-build/phone`; set ATLAS_APK_DIR to change it), outside this repository and
 * outside any synced folder. Kept apart on purpose: the Android project is
 * two hundred megabytes of generated Gradle output, and it installs its four Capacitor packages with npm
 * there, so the build works without pnpm.
 *
 * What it does, in order:
 *   1. builds apps/mobile with relative paths (the packaged app is served from its own root, not
 *      from /mobile/ as the desk serves it);
 *   2. bundles `native.js`, which registers the local-notifications plugin on the global Capacitor
 *      object — the phone code reaches it there, so the same bundle still runs in a browser;
 *   3. copies the bundle in, runs `cap sync`, and asks Gradle for an APK;
 *   4. copies the APK to the repository root as ATLAS-phone.apk.
 *
 * Needs JDK 21 (JAVA_HOME) and the Android SDK (ANDROID_HOME); see apps/mobile/README.md.
 *
 * `--release` builds the release APK, signed with the key named by four environment variables:
 * ATLAS_KEYSTORE (the .jks file), ATLAS_KEYSTORE_PASSWORD, ATLAS_KEY_ALIAS and ATLAS_KEY_PASSWORD.
 * Gradle reads them from the environment, so no password is written into the Android project or
 * shown on a command line. Without `--release` the build is a debug one, signed with the
 * development key Android makes on every machine, for trying the app on your own phone.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HERE = join(REPO, 'tools', 'phone-apk');
const BUILD = process.env.ATLAS_APK_DIR ?? join(homedir(), 'atlas-student-build', 'phone');
const SDK = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? '';
const JDK = process.env.JAVA_HOME ?? '';
const RELEASE = process.argv.includes('--release');
const SIGNING = ['ATLAS_KEYSTORE', 'ATLAS_KEYSTORE_PASSWORD', 'ATLAS_KEY_ALIAS', 'ATLAS_KEY_PASSWORD'];
// Beside node.exe on Windows; under lib/ next to bin/node elsewhere (Linux and macOS installs).
const NPM = [
  join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
].find((path) => existsSync(path)) ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');

if (!JDK || !existsSync(JDK) || !SDK || !existsSync(SDK)) {
  console.error('Set JAVA_HOME to a JDK 21 and ANDROID_HOME to the Android SDK — see apps/mobile/README.md.');
  process.exit(1);
}
if (RELEASE) {
  const missing = SIGNING.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    console.error(`A release build is signed: set ${missing.join(', ')} (see apps/mobile/README.md).`);
    process.exit(1);
  }
  if (!existsSync(process.env.ATLAS_KEYSTORE)) {
    console.error('ATLAS_KEYSTORE does not name a file.');
    process.exit(1);
  }
}

const JAVA = join(JDK, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
const env = { ...process.env, JAVA_HOME: JDK, ANDROID_HOME: SDK, ANDROID_SDK_ROOT: SDK, PATH: `${join(JDK, 'bin')}${delimiter}${process.env.PATH}` };
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, env, stdio: 'inherit' });

mkdirSync(BUILD, { recursive: true });
for (const file of ['package.json', 'package-lock.json', 'capacitor.config.json', 'native.js']) copyFileSync(join(HERE, file), join(BUILD, file));
if (!existsSync(join(BUILD, 'node_modules', '@capacitor', 'android'))) {
  // Exactly the versions in the lockfile, checked against its hashes, and no install scripts run.
  run(process.execPath, [NPM, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], BUILD);
}

console.log('1/4 building the phone client');
const www = join(BUILD, 'www');
rmSync(www, { recursive: true, force: true });
run(process.execPath, [join(REPO, 'apps', 'mobile', 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--base', './', '--outDir', www, '--emptyOutDir'], join(REPO, 'apps', 'mobile'));
for (const f of readdirSync(join(www, 'assets'))) if (f.endsWith('.map')) rmSync(join(www, 'assets', f));

console.log('2/4 registering the native plugin');
const esbuildDir = readdirSync(join(REPO, 'node_modules', '.pnpm')).find((d) => d.startsWith('esbuild@'));
const { buildSync } = await import(`file:///${join(REPO, 'node_modules', '.pnpm', esbuildDir, 'node_modules', 'esbuild', 'lib', 'main.js').replace(/\\/g, '/')}`);
buildSync({ entryPoints: [join(BUILD, 'native.js')], bundle: true, format: 'iife', outfile: join(www, 'native.js'), minify: true, target: 'es2020', absWorkingDir: BUILD });
const index = join(www, 'index.html');
writeFileSync(index, readFileSync(index, 'utf8').replace('<script type="module"', '<script src="./native.js"></script>\n    <script type="module"'));

console.log('3/4 Android project');
const cap = join(BUILD, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');
const android = join(BUILD, 'android');
if (!existsSync(android)) {
  run(process.execPath, [cap, 'add', 'android'], BUILD);
  // LAN HTTP to the desk, and exact alarms without a trip to the settings.
  const manifest = join(android, 'app', 'src', 'main', 'AndroidManifest.xml');
  writeFileSync(
    manifest,
    readFileSync(manifest, 'utf8')
      .replace('android:theme="@style/AppTheme">', 'android:theme="@style/AppTheme"\n        android:usesCleartextTraffic="true">')
      .replace(
        '<uses-permission android:name="android.permission.INTERNET" />',
        '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.USE_EXACT_ALARM" />',
      ),
  );
  writeFileSync(join(android, 'local.properties'), `sdk.dir=${SDK.replace(/\\/g, '/')}\n`);
}
run(process.execPath, [cap, 'sync', 'android'], BUILD);

// The phone's own native code: going home by itself (tools/phone-apk/android). Copied in on every
// build, and the manifest given what it needs once — the job service, the two receivers and their
// permissions — so an Android project made before this existed is brought up to date too.
const javaDir = join(android, 'app', 'src', 'main', 'java', 'dev', 'atlas', 'phone');
mkdirSync(javaDir, { recursive: true });
for (const file of readdirSync(join(HERE, 'android'))) if (file.endsWith('.java')) copyFileSync(join(HERE, 'android', file), join(javaDir, file));
const manifestPath = join(android, 'app', 'src', 'main', 'AndroidManifest.xml');
let manifest = readFileSync(manifestPath, 'utf8');
if (!manifest.includes('HomeSyncJob')) {
  manifest = manifest
    .replace(
      '</application>',
      [
        '    <!-- Going home by itself: a job on unmetered networks, woken when one is joined and after a reboot. -->',
        '        <service android:name=".HomeSyncJob" android:permission="android.permission.BIND_JOB_SERVICE" android:exported="false" />',
        '        <receiver android:name=".HomeSyncJob$NetworkArrived" android:exported="false" />',
        '        <receiver android:name=".HomeSyncJob$BootDone" android:exported="true">',
        '            <intent-filter>',
        '                <action android:name="android.intent.action.BOOT_COMPLETED" />',
        '            </intent-filter>',
        '        </receiver>',
        '    </application>',
      ].join('\n'),
    )
    .replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />\n    <uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />',
    );
  writeFileSync(manifestPath, manifest);
}

/*
 * A friend's share file opens in ATLAS: "Open with ATLAS" from WhatsApp, Files or a mail app, and
 * ATLAS in the share sheet for a file. A `.atlas` file has no type of its own on Android, so it comes
 * as a plain binary (or gzip) — those, and only through another app's content link, never a web
 * link (no BROWSABLE). SharePlugin.java takes it from there. Added once, like the rest.
 */
if (!manifest.includes('atlas-share-file')) {
  const launcher = /(<category android:name="android\.intent\.category\.LAUNCHER" \/>\s*<\/intent-filter>)/;
  if (!launcher.test(manifest)) throw new Error('the manifest has no launcher activity to open share files with');
  const types = ['application/octet-stream', 'application/gzip', 'application/x-gzip'];
  manifest = manifest.replace(
    launcher,
    [
      '$1',
      '',
      '            <!-- atlas-share-file: a friend\'s .atlas file, opened with ATLAS or shared to it. -->',
      '            <intent-filter>',
      '                <action android:name="android.intent.action.VIEW" />',
      '                <category android:name="android.intent.category.DEFAULT" />',
      '                <data android:scheme="content" />',
      ...types.map((t) => `                <data android:mimeType="${t}" />`),
      '            </intent-filter>',
      '            <intent-filter>',
      '                <action android:name="android.intent.action.SEND" />',
      '                <category android:name="android.intent.category.DEFAULT" />',
      ...types.map((t) => `                <data android:mimeType="${t}" />`),
      '            </intent-filter>',
    ].join('\n'),
  );
  writeFileSync(manifestPath, manifest);
}

/*
 * A tablet's notes and photos for the desk's pile: "Share → ATLAS" from Samsung Notes, GoodNotes,
 * the gallery or Files — a PDF, a JPEG or a PNG, one or several. Shared to ATLAS only (SEND), so
 * ATLAS is never offered as the phone's PDF or photo viewer. Added once, by its own marker.
 */
if (!manifest.includes('atlas-notes-in')) {
  const shareFile = /(<!-- atlas-share-file:)/;
  if (!shareFile.test(manifest)) throw new Error('the manifest has no share-file filters to add the notes filters beside');
  const types = ['application/pdf', 'image/jpeg', 'image/png'];
  manifest = manifest.replace(
    shareFile,
    [
      '<!-- atlas-notes-in: a tablet\'s notes (PDF) and photos, shared to ATLAS for the desk. -->',
      '            <intent-filter>',
      '                <action android:name="android.intent.action.SEND" />',
      '                <action android:name="android.intent.action.SEND_MULTIPLE" />',
      '                <category android:name="android.intent.category.DEFAULT" />',
      ...types.map((t) => `                <data android:mimeType="${t}" />`),
      '            </intent-filter>',
      '',
      '            $1',
    ].join('\n'),
  );
  writeFileSync(manifestPath, manifest);
}

/*
 * No backup, no device-to-device transfer. The app holds the link to the desk and copies of the
 * student's notes; Android would otherwise copy them into a cloud backup or onto the next phone,
 * and `adb backup` would hand them to anyone with a cable. allowBackup alone no longer covers
 * transfers on Android 12+, so the extraction rules exclude every domain as well. Checked on every
 * build, so a project made before this existed is brought up to date too.
 */
const rulesDir = join(android, 'app', 'src', 'main', 'res', 'xml');
mkdirSync(rulesDir, { recursive: true });
const domains = ['root', 'file', 'database', 'sharedpref', 'external'];
const excludeAll = domains.map((d) => `        <exclude domain="${d}" path="." />`).join('\n');
writeFileSync(
  join(rulesDir, 'data_extraction_rules.xml'),
  `<?xml version="1.0" encoding="utf-8"?>\n<data-extraction-rules>\n    <cloud-backup>\n${excludeAll}\n    </cloud-backup>\n    <device-transfer>\n${excludeAll}\n    </device-transfer>\n</data-extraction-rules>\n`,
);
let app = readFileSync(manifestPath, 'utf8');
if (!app.includes('android:dataExtractionRules')) {
  app = app.replace('android:allowBackup="true"', 'android:allowBackup="false"\n        android:fullBackupContent="false"\n        android:dataExtractionRules="@xml/data_extraction_rules"');
  if (!app.includes('android:allowBackup="false"')) throw new Error('the manifest has no allowBackup to turn off');
  writeFileSync(manifestPath, app);
}

/*
 * Updating from inside the app (android/UpdatePlugin.java): Android's installer may be opened by
 * ATLAS only with this permission, and even then asks the student — once, "Install unknown apps" —
 * and then for each update. Added once, by its own marker.
 */
manifest = readFileSync(manifestPath, 'utf8');
if (!manifest.includes('REQUEST_INSTALL_PACKAGES')) {
  const before = manifest;
  manifest = manifest.replace(
    '<uses-permission android:name="android.permission.INTERNET" />',
    '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />',
  );
  if (manifest === before) throw new Error('the manifest has no INTERNET permission to add the install permission beside');
  writeFileSync(manifestPath, manifest);
}

/*
 * The app's version, from the project's own (package.json at the root): Android shows it, and the
 * update check compares it with the latest release. The version code grows with every release
 * (0.1.6 is 106), so Android takes each one as an update. Written on every build.
 */
const version = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;
const parts = /^(\d{1,3})\.(\d{1,2})\.(\d{1,2})$/.exec(version ?? '');
if (!parts) throw new Error(`package.json's version (${version}) is not x.y.z with small numbers`);
const versionCode = Number(parts[1]) * 10000 + Number(parts[2]) * 100 + Number(parts[3]);
{
  const gradleFile = join(android, 'app', 'build.gradle');
  const before = readFileSync(gradleFile, 'utf8');
  const after = before.replace(/versionCode \d+/, `versionCode ${versionCode}`).replace(/versionName "[^"]*"/, `versionName "${version}"`);
  if (!/versionCode \d+/.test(before) || !/versionName "[^"]*"/.test(before)) throw new Error('app/build.gradle has no versionCode / versionName to set');
  if (after !== before) writeFileSync(gradleFile, after);
}

/*
 * Release signing, read by Gradle from the environment at build time. The block is added once; it
 * names only variables, never their values, and does nothing for a debug build.
 */
const gradlePath = join(android, 'app', 'build.gradle');
let gradle = readFileSync(gradlePath, 'utf8');
if (!gradle.includes('ATLAS_KEYSTORE')) {
  const signing = [
    '    signingConfigs {',
    '        release {',
    "            if (System.getenv('ATLAS_KEYSTORE')) {",
    "                storeFile file(System.getenv('ATLAS_KEYSTORE'))",
    "                storePassword System.getenv('ATLAS_KEYSTORE_PASSWORD')",
    "                keyAlias System.getenv('ATLAS_KEY_ALIAS')",
    "                keyPassword System.getenv('ATLAS_KEY_PASSWORD')",
    '            }',
    '        }',
    '    }',
    '    buildTypes {',
    '        release {',
    '            signingConfig signingConfigs.release',
  ].join('\n');
  const before = gradle;
  gradle = gradle.replace(/ {4}buildTypes \{\r?\n {8}release \{/, signing);
  if (gradle === before) throw new Error('app/build.gradle has no release build type to sign');
  writeFileSync(gradlePath, gradle);
}

/*
 * Gradle, pinned. The wrapper jar Capacitor generates is checked against the hash Gradle publishes
 * for it before it is run, and the wrapper is told the distribution's hash, so a tampered download
 * of either stops the build instead of running. A Capacitor update that moves to another Gradle
 * stops here too, with a message saying which pins to update (from services.gradle.org).
 */
const GRADLE_DIST = 'gradle-8.14.3-all.zip';
const GRADLE_DIST_SHA256 = 'ed1a8d686605fd7c23bdf62c7fc7add1c5b23b2bbc3721e661934ef4a4911d7c';
const GRADLE_WRAPPER_JAR_SHA256 = '7d3a4ac4de1c32b59bc6a4eb8ecb8e612ccd0cf1ae1e99f66902da64df296172';
const wrapperProps = join(android, 'gradle', 'wrapper', 'gradle-wrapper.properties');
let props = readFileSync(wrapperProps, 'utf8');
if (!props.includes(`/distributions/${GRADLE_DIST}`)) {
  console.error(`The Android project asks for a Gradle other than ${GRADLE_DIST}; update the pins in tools/phone-apk/build.mjs.`);
  process.exit(1);
}
if (!props.includes('distributionSha256Sum=')) {
  props = `${props.trimEnd()}\ndistributionSha256Sum=${GRADLE_DIST_SHA256}\n`;
  writeFileSync(wrapperProps, props);
} else if (!props.includes(`distributionSha256Sum=${GRADLE_DIST_SHA256}`)) {
  console.error('gradle-wrapper.properties names another distribution hash; refusing to build.');
  process.exit(1);
}
const wrapperJar = join(android, 'gradle', 'wrapper', 'gradle-wrapper.jar');
if (createHash('sha256').update(readFileSync(wrapperJar)).digest('hex') !== GRADLE_WRAPPER_JAR_SHA256) {
  console.error('gradle-wrapper.jar is not the one Gradle published; refusing to run it.');
  process.exit(1);
}

console.log(`4/4 Gradle (${RELEASE ? 'release, signed' : 'debug'})`);
run(JAVA, ['-Xmx64m', '-classpath', join('gradle', 'wrapper', 'gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain', RELEASE ? 'assembleRelease' : 'assembleDebug', '--no-daemon'], android);

const apk = RELEASE
  ? join(android, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
  : join(android, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
if (!existsSync(apk)) {
  console.error(`Gradle finished but left no APK at ${apk}.`);
  process.exit(1);
}
copyFileSync(apk, join(REPO, 'ATLAS-phone.apk'));
cpSync(apk, join(BUILD, 'ATLAS-phone.apk'));
console.log(`\nDone: ${join(REPO, 'ATLAS-phone.apk')}`);
