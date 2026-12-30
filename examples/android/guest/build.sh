#!/usr/bin/env bash
# Build this sample. Set JAVA_HOME to JDK 21 and ANDROID_HOME if needed.
# Usage: build.sh [NEW_FILE.apk [--native]]
# --native is required on macOS and refused on Linux. See ../README.md.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
output=${1:-"$PWD/bridge.apk"}
if [[ $# -gt 2 || "$output" == -* || ( $# -eq 2 && "$2" != --native ) ]]; then
  echo "Usage: build.sh [NEW_FILE.apk [--native]]" >&2
  exit 2
fi
exec bash "$here/../build-sample.sh" "$here" "$output" ${2:+"$2"}
