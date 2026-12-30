#!/usr/bin/env bash
# Build this sample. Set JAVA_HOME to JDK 21 and ANDROID_HOME if needed.
# Usage: build.sh [NEW_FILE.apk [--two-sites] [--native]]
# --native is required on macOS and refused on Linux. See ../README.md.
set -euo pipefail
usage() { echo "Usage: build.sh [NEW_FILE.apk [--two-sites] [--native]]" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
output=${1:-"$PWD/hybrid.apk"}
[[ "$output" != -* ]] || usage
if [[ $# -gt 0 ]]; then shift; fi
exec bash "$here/../build-sample.sh" "$here" "$output" "$@"
