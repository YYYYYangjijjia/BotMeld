#!/usr/bin/env bash
# Run from clients/ after npm ci. Only build a device IPA, never sign or publish it.
set -euo pipefail
: "${GITHUB_REPOSITORY:?missing repository}" "${GITHUB_RUN_NUMBER:?missing build number}"
test "$(uname -s)" = Darwin
xcodebuild -version
xcrun --sdk iphoneos --show-sdk-version
version=${IOS_VERSION:-$(node -p "require('./package.json').version")}
build=$GITHUB_RUN_NUMBER
[[ "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ && "$build" =~ ^[1-9][0-9]*$ ]] ||
  { echo "Expected a stable x.y.z version and positive build number"; exit 1; }

stage=$(mktemp -d "${RUNNER_TEMP:-/tmp}/bm-ipa.XXXXXXXX")
out="$PWD/out-ios"
mkdir "$out"
set --
if [[ "${IOS_HISTORY:-true}" == true ]]; then
  # The catalog lives independently of Windows releases. Never silently discard a previous feed.
  remote="https://github.com/$GITHUB_REPOSITORY"
  if head=$(git ls-remote --exit-code "$remote.git" refs/heads/ios-catalog); then
    revision=${head%%[[:space:]]*}
    curl --fail --location --silent --show-error --retry 3 --max-time 30 --max-filesize 4194304 \
      "https://raw.githubusercontent.com/$GITHUB_REPOSITORY/$revision/source.json" -o "$stage/prior.json"
    set -- --previous "$stage/prior.json"
  elif [[ $? -ne 2 ]]; then
    echo "Cannot check source history"; exit 1
  fi
fi

npm run build:ui
npx --no-install cap sync ios
test -s ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release \
  -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath "$stage/DerivedData" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
  MARKETING_VERSION="$version" CURRENT_PROJECT_VERSION="$build" ONLY_ACTIVE_ARCH=NO build

app="$stage/Payload/App.app"
mkdir "$stage/Payload"
ditto --norsrc --noextattr "$stage/DerivedData/Build/Products/Release-iphoneos/App.app" "$app"
executable="$app/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Info.plist")"
xcrun lipo "$executable" -verify_arch arm64
xcrun vtool -show-build "$executable"
# A linker can emit an ad-hoc signature even if no identity was provided.
if codesign --display "$executable" 2>/dev/null; then
  codesign --remove-signature "$executable"
fi

ipa="$out/BotMeld-$version-$build-iphoneos-unsigned.ipa"
(cd "$stage" && /usr/bin/zip -q -r -y "$ipa" Payload)
python3 scripts/ios-source.py "$ipa" --version "$version" --build "$build" \
  --repository "$GITHUB_REPOSITORY" "$@"
(cd "$out" && shasum -a 256 -c ./*.sha256)
echo "Verified unsigned iPhoneOS IPA $version ($build). Candidate source only. No publication."
