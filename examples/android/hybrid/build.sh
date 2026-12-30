#!/usr/bin/env bash
# Build this sample. Set JAVA_HOME to JDK 21 and ANDROID_HOME if needed.
# Usage: build.sh [NEW_FILE.apk [--two-sites]]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
output=${1:-"$PWD/hybrid.apk"}
if [[ $# -lt 2 && "$output" != --* ]]; then exec bash "$here/../build-sample.sh" "$here" "$output"; fi
if [[ $# -ne 2 || "$2" != --two-sites ]]; then echo "Usage: build.sh [NEW_FILE.apk [--two-sites]]" >&2; exit 2; fi

# Change one constant in a private copy. The app then signs in at port 18767.
copy=$(mktemp -d)
trap 'rm -rf -- "$copy"' EXIT
cp -R "$here"/AndroidManifest.xml "$here"/*.java "$here/res" "$copy/"
sed -i 's/boolean TWO_SITES = false;/boolean TWO_SITES = true;/' "$copy/Sandbox.java"
grep -q 'boolean TWO_SITES = true;' "$copy/Sandbox.java"
bash "$here/../build-sample.sh" "$copy" "$output"
