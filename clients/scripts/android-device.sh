#!/usr/bin/env bash
# Only the disposable GitHub-hosted emulator created by android-check.yml.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
[[ "${ANDROID_SERIAL:-}" == emulator-5554 && "$(adb shell getprop ro.kernel.qemu)" == 1 ]]
app=app.botmeld.mobile
packages=$(adb shell pm list packages "$app")
[[ -z "$packages" ]] || { echo "Expected an empty emulator"; exit 1; }
tools="${ANDROID_HOME:?}/build-tools/35.0.0"
candidate=$1
tests=$2
previous=${BM_PREVIOUS_APK:?}
exec > >(tee "$BM_CHECKS/device.txt") 2>&1

signer() {
  "$tools/apksigner" verify --print-certs "$1" | awk '/^Signer #1 certificate SHA-256 digest:/ {print $NF}'
}
code() {
  "$tools/aapt" dump badging "$1" | sed -n "s/^package: name='app\.botmeld\.mobile' versionCode='\([0-9]*\)'.*/\1/p"
}
cert=$(signer "$candidate")
[[ -n "$cert" && "$cert" == "$(signer "$previous")" && "$cert" == "$(signer "$tests")" ]]
old=$(code "$previous")
new=$(code "$candidate")
[[ -n "$old" && -n "$new" && "$old" -lt "$new" ]]
echo "Android API $(adb shell getprop ro.build.version.sdk), same signer, versionCode $old -> $new"
sha256sum "$previous" "$candidate"

check_version() {
  adb shell dumpsys package "$app" | grep -F "versionCode=$1 "
}
instrument() {
  local result
  result=$(adb shell am instrument -w -e class "$app.${3:-UpgradeTest}#$1" -e phase "$2" \
    "$app.test/androidx.test.runner.AndroidJUnitRunner")
  echo "$result"
  grep -Fq 'OK (1 test)' <<< "$result"
}

echo 'Install baseline and seed Android Keystore identity and draft'
adb install "$previous"
check_version "$old"
adb install "$tests"
instrument encryptedIdentityAndDraft seed
echo 'Upgrade in place and decrypt retained data'
adb install -r "$candidate"
check_version "$new"
instrument encryptedIdentityAndDraft verify
echo 'Reinstall the same version and check data again'
adb install -r "$candidate"
check_version "$new"
instrument encryptedIdentityAndDraft verify
echo 'Uninstall and cold start a fresh candidate in Android WebView'
adb uninstall "$app"
adb install "$candidate"
check_version "$new"
adb shell pm grant "$app" android.permission.CAMERA
instrument pairingPage clean
echo 'Verify short screen sleep and resume in the same WebView'
instrument screenOffAndResume clean
instrument verifyUpdateIdentity clean UpdateIdentityTest
instrument encryptedIdentityAndDraft seed
adb uninstall "$app.test"
adb uninstall "$app"
echo 'Android install, upgrade, reinstall, clean start and removal passed'
