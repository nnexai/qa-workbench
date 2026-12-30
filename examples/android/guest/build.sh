#!/usr/bin/env bash
# Build this sample. Set JAVA_HOME to JDK 21 and ANDROID_HOME if needed.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
exec bash "$here/../build-sample.sh" "$here" "${1:-"$PWD/bridge.apk"}"
