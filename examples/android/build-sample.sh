#!/usr/bin/env bash
# Build one sample app using only installed tools and an ephemeral debug key.
# Usage: build-sample.sh SOURCE_DIR NEW_FILE.apk
set -euo pipefail
umask 077
src=$(cd "${1:?Choose a sample source folder}" && pwd)
output=${2:?Choose a new output file}
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-"$HOME/Android/Sdk"}}
: "${JAVA_HOME:?Set JAVA_HOME to JDK 21}"
jdk=$(realpath "$JAVA_HOME")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
if [[ -e "$output" || -L "$output" ]]; then echo "Choose a new output file." >&2; exit 1; fi

bwrap --unshare-all --die-with-parent --new-session --clearenv \
  --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 --ro-bind /bin /bin \
  --proc /proc --dev /dev --size 268435456 --tmpfs /tmp \
  --ro-bind "$sdk/build-tools/35.0.0" /tools --ro-bind "$sdk/platforms/android-36" /android \
  --ro-bind "$jdk" /jdk --setenv JAVA_HOME /jdk --setenv HOME /tmp/home \
  --setenv PATH /jdk/bin:/tools:/usr/bin:/bin --ro-bind "$src" /src --bind "$work" /out \
  -- /usr/bin/bash -s <<'BUILD'
set -euo pipefail
umask 077
cd /tmp
mkdir home build gen
api=/android/android.jar
aapt2 compile --dir /src/res -o res.zip
aapt2 link -I "$api" -R res.zip --manifest /src/AndroidManifest.xml --java gen -o base.apk --auto-add-overlay
mapfile -d '' sources < <(find /src gen -name '*.java' -print0)
javac --release 11 -cp "$api" -d build "${sources[@]}"
mapfile -d '' classes < <(find build -name '*.class' -print0)
d8 --min-api 33 --lib "$api" --output . "${classes[@]}"
jar uf base.apk classes.dex
export TEMP_PASS="$(cat /proc/sys/kernel/random/uuid)"
keytool -genkeypair -keystore debug.p12 -storepass:env TEMP_PASS -alias androiddebugkey \
  -keyalg RSA -keysize 2048 -validity 2 -dname "CN=Android Debug,O=Android,C=US" -noprompt
apksigner sign --ks debug.p12 --ks-pass env:TEMP_PASS --v4-signing-enabled false --out /out/app.apk base.apk
BUILD
set -o noclobber
cat "$work/app.apk" >"$output"
printf 'Built %s\n' "$output"
