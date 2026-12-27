#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$PWD" == "${BM_RUN:?Use scripts/build-run.mjs}/work/clients" && "$TMPDIR" == "$BM_RUN/tmp" ]]
case "${1:-}" in
  ""|--apk|--release|--test|--device) ;;
  *) echo "Expected --apk, --release, --test or --device" >&2; exit 2 ;;
esac
npm run build:ui
# Gradle writes into library projects. Never build through the shared node_modules link.
mkdir -p "$TMPDIR/node_modules/@capacitor"
cp -R node_modules/@capacitor/android "$TMPDIR/node_modules/@capacitor/"
cp -R android package.json capacitor.config.ts build "$TMPDIR/"
for module in cli core ios; do
  ln -s "$PWD/node_modules/@capacitor/$module" "$TMPDIR/node_modules/@capacitor/$module"
done
ln -s "$PWD/node_modules/typescript" "$TMPDIR/node_modules/typescript"
node scripts/android-icons.mjs
cli="$PWD/node_modules/.bin/cap"
cd "$TMPDIR"
"$cli" sync android
cd android
grep -Fq "new File('../node_modules/@capacitor/android/capacitor')" capacitor.settings.gradle
if [[ "${1:-}" == --test ]]; then
  ./gradlew --no-daemon --max-workers=2 :app:testDebugUnitTest --tests 'app.botmeld.mobile.*'
  grep -h '^<testsuite ' app/build/test-results/testDebugUnitTest/TEST-app.botmeld.mobile.*.xml | cut -d'>' -f1 | cut -d' ' -f2-6 | tee "$BM_CHECKS/native.txt"
  exit 0
fi
apk=app/build/outputs/apk/debug/app-debug.apk
tasks=(:app:assembleDebug)
if [[ "${1:-}" == --device ]]; then
  if [[ -z "${BM_PREVIOUS_APK:-}" ]]; then
    # First Android build only. Change metadata in the disposable Gradle input.
    node -e 'const p = require("../package.json"); if (p.version !== "0.6.36") throw Error("Provide BM_PREVIOUS_APK")
      p.version += "-beta.98"; require("node:fs").writeFileSync("../package.json", JSON.stringify(p))'
    ./gradlew --no-daemon --max-workers=2 :app:assembleDebug
    export BM_PREVIOUS_APK="$TMPDIR/fixture.apk"
    cp "$apk" "$BM_PREVIOUS_APK"
    cp "$BM_RUN/work/clients/package.json" ../package.json
  fi
fi
if [[ "${1:-}" == --release || "${1:-}" == --device ]]; then
  if [[ "$1" == --release ]]; then
    [[ -s "$HOME/.android/debug.keystore" && -n "${BM_PREVIOUS_APK:-}" ]]
    test -f "$BM_PREVIOUS_APK"
  fi
  tasks=(-PbotmeldSignedRelease :app:assembleRelease)
  if [[ "$1" == --device ]]; then tasks+=(:app:assembleReleaseAndroidTest); fi
  apk=app/build/outputs/apk/release/app-release.apk
fi
./gradlew --no-daemon --max-workers=2 "${tasks[@]}"
tools="${ANDROID_HOME:?}/build-tools/35.0.0"
"$tools/apksigner" verify --verbose "$apk"
"$tools/aapt" dump badging "$apk" | grep -E "^(package|sdkVersion|targetSdkVersion|launchable-activity):" | tee "$BM_CHECKS/manifest.txt"
version=$(node -p "require('../package.json').version")
grep -Fq "package: name='app.botmeld.mobile'" "$BM_CHECKS/manifest.txt"
grep -Fq "versionName='$version'" "$BM_CHECKS/manifest.txt"
grep -Fq "launchable-activity: name='app.botmeld.mobile.MainActivity'" "$BM_CHECKS/manifest.txt"
unzip -p "$apk" assets/public/index.html | cmp - ../build/ui/index.html
# Compare APK contents across machines without moving either debug signing key.
unzip -q "$apk" -d "$TMPDIR/payload"
(
  cd "$TMPDIR/payload"
  find . -type f ! -path './META-INF/*.RSA' ! -path './META-INF/*.SF' ! -path './META-INF/MANIFEST.MF' -print0 |
    LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum
) | tee "$BM_CHECKS/payload.sha256"
if [[ "${1:-}" == --release || "${1:-}" == --device ]]; then
  "$tools/aapt" dump badging "$apk" > "$TMPDIR/badging.txt"
  if grep -q '^application-debuggable' "$TMPDIR/badging.txt"; then
    echo "Refusing debuggable release" >&2
    exit 1
  fi
fi
if [[ "${1:-}" == --release ]]; then
  signer() {
    "$tools/apksigner" verify --print-certs "$1" | awk '/^Signer #1 certificate SHA-256 digest:/ {print $NF}'
  }
  identity=$(signer "$BM_PREVIOUS_APK")
  [[ -n "$identity" && "$identity" == "$(signer "$apk")" ]]
  printf '%s\n' "$identity" > "$BM_CHECKS/signer.sha256"
  name="BotMeld-$version-android.apk"
  cp "$apk" "$BM_ASSETS/$name"
  (cd "$BM_ASSETS" && sha256sum "$name" > "$name.sha256")
elif [[ "${1:-}" == --apk ]]; then
  cp "$apk" "$BM_ASSETS/BotMeld-$version-debug.apk"
elif [[ "${1:-}" == --device ]]; then
  bash "$BM_RUN/work/clients/scripts/android-device.sh" "$apk" app/build/outputs/apk/androidTest/release/app-release-androidTest.apk
fi
