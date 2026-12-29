#!/usr/bin/env bash
# The workbench supplies an isolated build namespace and a disposable /work.
set -euo pipefail
umask 077
if [[ $PWD != /work || -e .git || $(realpath -e android) != /work/android ||
      $HOME != /tmp/home || $ANDROID_HOME != /android || $ANDROID_USER_HOME != /tmp/home/.android ||
      $GRADLE_USER_HOME != /tmp/gradle-home || $FLUTTER_ROOT != /sdk || $PUB_CACHE != /pub ||
      -e /dev/kvm || -e /dev/bus/usb || -e /android/platform-tools/adb ||
      -e android/key.properties || -L android/key.properties || -L android/local.properties ||
      ! -f pubspec.lock || -L pubspec.lock ||
      -e /out/app.apk || -L /out/app.apk ]]; then
  echo "Android builds require a clean workbench build sandbox without signing files or devices." >&2
  exit 1
fi
mkdir "$ANDROID_USER_HOME"
proof=/proofs/build.txt
tools=/android/build-tools/35.0.0
{
  grep -E '"(frameworkVersion|engineRevision|dartSdkVersion)"' /sdk/bin/cache/flutter.version.json
  grep '^JAVA_VERSION=' /jdk/release
  /gradle/bin/gradle --version --offline --no-daemon | grep '^Gradle [0-9]'
  for part in platform-tools platforms/android-{35,36} build-tools/35.0.0 ndk/28.2.13676358 cmake/3.22.1; do
    printf '%s ' "$part"
    grep '^Pkg.Revision' "/android/$part/source.properties"
  done
  sha256sum pubspec.lock
} | tee "$proof"

# Replace the snapshot's machine-specific properties without following links.
version=$(awk '$1 == "version:" { print $2 }' pubspec.yaml)
if [[ ! $version =~ ^([0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?)\+([0-9]+)$ ]]; then
  echo "Expected a Timekeeper version with an Android build number." >&2
  exit 1
fi
config=$(mktemp android/local.properties.XXXXXX)
cat > "$config" <<EOF
sdk.dir=/android
flutter.sdk=/sdk
flutter.buildMode=debug
flutter.versionName=${BASH_REMATCH[1]}
flutter.versionCode=${BASH_REMATCH[3]}
EOF
mv -fT "$config" android/local.properties
locked=$(sha256sum pubspec.lock)
/sdk/bin/cache/dart-sdk/bin/dart pub --suppress-analytics --directory /sdk/packages/flutter_tools get --offline --enforce-lockfile
flutter pub get --offline --enforce-lockfile
/gradle/bin/gradle --offline --no-daemon --no-watch-fs --console=plain --max-workers=3 \
  '-Dorg.gradle.jvmargs=-Xmx3500m -XX:MaxMetaspaceSize=1400m -Duser.home=/tmp/home -Dfile.encoding=UTF-8 -XX:ActiveProcessorCount=4' \
  -Pkotlin.compiler.execution.strategy=in-process -Pandroid.builder.sdkDownload=false \
  -Ptarget-platform=android-x64 -Ptarget=lib/main.dart -p android :app:assembleDebug
sha256sum -c <<< "$locked"

apk=/work/build/app/outputs/apk/debug/app-debug.apk
[[ -f $apk && -s $apk && $(realpath -e "$apk") == "$apk" && -s $ANDROID_USER_HOME/debug.keystore ]]
"$tools/apksigner" verify --verbose --print-certs "$apk" > /tmp/signing.txt
"$tools/aapt2" dump badging "$apk" > /tmp/badging.txt
grep -Fx 'Number of signers: 1' /tmp/signing.txt
grep -E '^Signer #1 certificate DN: .*CN=Android Debug' /tmp/signing.txt
grep -E "^package: name='com\.example\.timekeeper'" /tmp/badging.txt
grep -E "^launchable-activity: name='com\.example\.timekeeper\.MainActivity'" /tmp/badging.txt
grep -Fx 'application-debuggable' /tmp/badging.txt
unzip -Z1 "$apk" > /tmp/contents.txt
grep -Fx 'lib/x86_64/libflutter.so' /tmp/contents.txt
grep -Fx 'lib/x86_64/libdartjni.so' /tmp/contents.txt
grep -Fx 'assets/flutter_assets/kernel_blob.bin' /tmp/contents.txt
install -m 600 -T "$apk" /out/app.apk
{
  grep -E '^(package:|targetSdkVersion:|launchable-activity:|application-debuggable)' /tmp/badging.txt
  grep -E '^lib/x86_64/lib(dartjni|flutter)\.so$' /tmp/contents.txt
  grep -E '^(Verified using .*: true|Signer #1 certificate SHA-256 digest:)' /tmp/signing.txt
  sha256sum /out/app.apk
} | tee -a "$proof"
