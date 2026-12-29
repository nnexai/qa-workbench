#!/bin/sh
# Run inside the isolated build. No project, Gradle cache or host key is needed.
set -eu
umask 077
src=/bench/inspect
api=/android/platforms/android-36/android.jar
tools=/android/build-tools/35.0.0
work=$(mktemp -d /tmp/inspect.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
cd "$work"

javac --release 11 -cp "$api" -d . "$src/Inspect.java"
"$tools/d8" --min-api 33 --lib "$api" --output . qa/workbench/inspect/Inspect.class
"$tools/aapt2" link -I "$api" --manifest "$src/AndroidManifest.xml" -o base.apk
jar uf base.apk classes.dex

export TEMP_PASS="$(cat /proc/sys/kernel/random/uuid)"
keytool -genkeypair -keystore debug.p12 -storepass:env TEMP_PASS -alias androiddebugkey \
  -keyalg RSA -keysize 2048 -validity 2 -dname "CN=Android Debug,O=Android,C=US" -noprompt
"$tools/apksigner" sign --ks debug.p12 --ks-pass env:TEMP_PASS --v4-signing-enabled false \
  --out signed.apk base.apk
mv signed.apk /tmp/inspect.apk
