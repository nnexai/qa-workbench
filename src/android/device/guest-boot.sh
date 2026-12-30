#!/usr/bin/env bash
# The emulator's host is still the loopback-only bubblewrap namespace.
# Enable the virtual Wi-Fi device only for an explicitly selected source.
emulator() {
  if [[ "$1" != -avd ]]; then
    command emulator "$@"
    return
  fi
  local value args=()
  for value in "$@"; do
    args+=("${value/-VirtioWifi/VirtioWifi}")
  done
  exec /android/emulator/emulator "${args[@]}"
}
source /bench/inspect/boot.sh
