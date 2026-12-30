#!/usr/bin/env bash
# Build one sample app using only installed tools and an ephemeral debug key.
# Usage: build-sample.sh SOURCE_DIR NEW_FILE.apk [--two-sites] [--native]
#
# Linux builds in a bubblewrap sandbox. macOS has none, so --native is required
# there and accepts only the bundled samples. Both run the same steps below,
# which must stay compatible with the bash 3.2 that macOS ships.
set -euo pipefail
umask 077
fail() { echo "$1" >&2; exit "${2:-1}"; }
here=$(cd "$(dirname "$0")" && pwd -P)
src=$(cd "${1:?Choose a sample source folder}" && pwd -P)
output=${2:?Choose a new output file}
usage() { fail "Usage: build-sample.sh SOURCE_DIR NEW_FILE.apk [--two-sites] [--native]" 2; }
shift 2
mode='' two_sites=''
for option in "$@"; do
  case "$option" in
    --two-sites) [[ -z "$two_sites" && "$src" == "$here/hybrid" ]] || usage; two_sites=1 ;;
    --native) [[ -z "$mode" ]] || usage; mode=$option ;;
    *) usage ;;
  esac
done

system=$(uname -s)
sdk_default="$HOME/Android/Sdk"
if [[ "$system" == Darwin ]]; then
  sdk_default="$HOME/Library/Android/sdk"
  [[ "$mode" == --native ]] || fail "macOS builds are not sandboxed. Add --native to build a bundled sample directly on this Mac." 2
  case "$src" in
    "$here/list" | "$here/guest" | "$here/hybrid") ;;
    *) fail "--native builds only the bundled samples." 2 ;;
  esac
elif [[ "$mode" == --native ]]; then
  fail "--native is only for macOS. Leave it out to use the Linux sandbox." 2
fi
if [[ -e "$output" || -L "$output" ]]; then fail "Choose a new output file."; fi

sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-"$sdk_default"}}
: "${JAVA_HOME:?Set JAVA_HOME to JDK 21}"
[[ -x "$JAVA_HOME/bin/javac" ]] || fail "No javac in $JAVA_HOME. Set JAVA_HOME to JDK 21."
jdk=$(cd "$JAVA_HOME" && pwd -P)
for part in build-tools/35.0.0/aapt2 build-tools/35.0.0/lib/d8.jar build-tools/35.0.0/lib/apksigner.jar platforms/android-36/android.jar; do
  [[ -f "$sdk/$part" ]] || fail "Missing $sdk/$part. Set ANDROID_HOME to an SDK with build-tools 35.0.0 and platform 36."
done
sdk=$(cd "$sdk" && pwd -P)
work=$(mktemp -d "${TMPDIR:-/tmp}/qa-sample.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT

# Create the two-site variant here so the native builder never accepts a
# caller-supplied copy. The app signs in at the second origin on port 18767.
if [[ -n "$two_sites" ]]; then
  mkdir "$work/hybrid"
  cp -R "$src"/AndroidManifest.xml "$src"/*.java "$src/res" "$work/hybrid/"
  sed 's/boolean TWO_SITES = false;/boolean TWO_SITES = true;/' "$src/Sandbox.java" >"$work/hybrid/Sandbox.java"
  grep -q 'boolean TWO_SITES = true;' "$work/hybrid/Sandbox.java"
  src="$work/hybrid"
fi

# Arguments after "-s --": source, build tools, android.jar, scratch folder, finished APK.
if [[ "$mode" == --native ]]; then
  mkdir "$work/tmp"
  run=(/usr/bin/env -i "HOME=$work/tmp/home" "TMPDIR=$work/tmp" "JAVA_HOME=$jdk" "PATH=$jdk/bin:/usr/bin:/bin"
    /bin/bash -s -- "$src" "$sdk/build-tools/35.0.0" "$sdk/platforms/android-36/android.jar" "$work/tmp" "$work/app.apk")
else
  run=(bwrap --unshare-all --die-with-parent --new-session --clearenv
    --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 --ro-bind /bin /bin
    --proc /proc --dev /dev --size 268435456 --tmpfs /tmp
    --ro-bind "$sdk/build-tools/35.0.0" /tools --ro-bind "$sdk/platforms/android-36" /android
    --ro-bind "$jdk" /jdk --setenv JAVA_HOME /jdk --setenv HOME /tmp/home
    --setenv PATH /jdk/bin:/usr/bin:/bin --ro-bind "$src" /src --bind "$work" /out
    -- /usr/bin/bash -s -- /src /tools /android/android.jar /tmp /out/app.apk)
fi

"${run[@]}" <<'BUILD'
set -euo pipefail
umask 077
src=$1 tools=$2 api=$3 scratch=$4 apk=$5
cd "$scratch"
mkdir home build gen
export CFFIXED_USER_HOME="$HOME" JAVA_TOOL_OPTIONS="-Duser.home=./home -Djava.io.tmpdir=. -XX:-UsePerfData"
"$tools/aapt2" compile --dir "$src/res" -o res.zip
"$tools/aapt2" link -I "$api" -R res.zip --manifest "$src/AndroidManifest.xml" --java gen -o base.apk --auto-add-overlay
sources=()
while IFS= read -r -d '' file; do sources+=("$file"); done < <(find "$src" gen -name '*.java' -print0)
javac --release 11 -cp "$api" -d build "${sources[@]}"
classes=()
while IFS= read -r -d '' file; do classes+=("$file"); done < <(find build -name '*.class' -print0)
# Run the SDK jars directly, so paths with spaces do not depend on its wrapper scripts.
java -cp "$tools/lib/d8.jar" com.android.tools.r8.D8 --min-api 33 --lib "$api" --output . "${classes[@]}"
jar uf base.apk classes.dex
TEMP_PASS=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
export TEMP_PASS
keytool -genkeypair -keystore debug.p12 -storepass:env TEMP_PASS -alias androiddebugkey \
  -keyalg RSA -keysize 2048 -validity 2 -dname "CN=Android Debug,O=Android,C=US" -noprompt
java -jar "$tools/lib/apksigner.jar" sign --ks debug.p12 --ks-pass env:TEMP_PASS --v4-signing-enabled false --out "$apk" base.apk
BUILD
set -o noclobber
cat "$work/app.apk" >"$output"
printf 'Built %s\n' "$output"
