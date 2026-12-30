#!/usr/bin/env bash
# This script only runs inside the private phone namespace. No host ADB
# socket, emulator state, microphone, camera, USB or external network.
set -euo pipefail
umask 077
exec 3>&1
exec 1>&2
ulimit -c 0
test ! -e /dev/bus/usb
test -c /dev/kvm
test "$(ls -A /tmp/home)" = ""
mkdir -p "$ANDROID_AVD_HOME"
chmod 700 "$XDG_RUNTIME_DIR"
emulator -accel-check
sh /bench/inspect/compile.sh
echo no | avdmanager create avd --name bench --package 'system-images;android-36.1;google_apis_playstore;x86_64' >/tmp/avd.log 2>&1 || { tail -12 /tmp/avd.log; exit 1; }
# Older avdmanager releases write android-0 for dotted API levels. That
# selects incompatible graphics features and can crash system_server as it
# snapshots a second activity. Only correct our own disposable 36.1 profile.
sed -i 's/^target=android-0$/target=android-36.1/' "$ANDROID_AVD_HOME/bench.ini"
conf="$ANDROID_AVD_HOME/bench.avd/config.ini"
sed -i -E '/^(hw.lcd|hw.camera|hw.ramSize|hw.cpu.ncore|hw.keyboard|hw.gpu|disk.dataPartition.size|hw.audio)/d' "$conf"
cat >> "$conf" <<'CFG'
hw.lcd.width=540
hw.lcd.height=1140
hw.lcd.density=240
hw.camera.back=none
hw.camera.front=none
hw.cpu.ncore=4
hw.ramSize=3072
hw.keyboard=yes
hw.audioInput=no
hw.audioOutput=no
hw.gpu.enabled=yes
hw.gpu.mode=swangle_indirect
disk.dataPartition.size=6G
CFG
adb start-server
device() { timeout 12 adb -s emulator-5554 "$@"; }
emulator -avd bench -port 5554 -accel on -gpu swangle_indirect -no-window -no-snapshot \
  -no-boot-anim -no-audio -no-metrics -dns-server 127.0.0.1 -feature -ModemSimulator,-Uwb,-VirtioWifi \
  -camera-front none -camera-back none > /tmp/phone.log 2>&1 &
emu=$!
stop_emulator() {
  # This is our disposable child in its own PID namespace. QEMU can hang
  # during shutdown after the inspector has already delivered its evidence.
  timeout -k 1 4 adb -s emulator-5554 emu kill >/dev/null 2>&1 || true
  kill "$emu" 2>/dev/null || true
  for _ in {1..20}; do
    kill -0 "$emu" 2>/dev/null || break
    sleep 0.1
  done
  kill -KILL "$emu" 2>/dev/null || true
  wait "$emu" || true
}
trap stop_emulator EXIT
# On this API image, gesture-bar region sampling can repeatedly crash
# SurfaceFlinger during boot. Switch just this fresh phone to three buttons.
stable=0
last=""
while ((SECONDS < 180)); do
  if ! kill -0 "$emu" 2>/dev/null; then
    echo "The isolated Android emulator stopped during startup." >&2
    exit 2
  fi
  state=$(timeout 5 adb -s emulator-5554 shell 'getprop sys.boot_completed; pidof system_server surfaceflinger; cmd overlay list --user 0' 2>/dev/null | tr -d '\r' || true)
  if ! grep -Fq '[x] com.android.internal.systemui.navbar.threebutton' <<< "$state"; then
    if timeout 4 adb -s emulator-5554 shell cmd overlay enable-exclusive --category --user 0 com.android.internal.systemui.navbar.threebutton >/dev/null 2>&1; then
       echo "Enabled three-button navigation after ${SECONDS}s"
    fi
    stable=0
  else
    running=$(head -n1 <<< "$state")
    pid=$(sed -n '2p' <<< "$state" | tr -s " ")
    if test "$running" = 1 && [[ "$pid" =~ ^[0-9]+[[:space:]][0-9]+$ ]]; then
      if test "$last" = "$pid"; then stable=$((stable+1)); else stable=0; last="$pid"; fi
      if ((stable >= 2)); then break; fi
    else
      stable=0
    fi
  fi
  sleep 0.6
done
if ((SECONDS >= 180)); then echo 'The virtual phone did not finish starting.' >&2; exit 2; fi
device shell getprop ro.build.fingerprint
device shell wm size
device shell input keyevent 82
for setting in window_animation_scale transition_animation_scale animator_duration_scale; do
  device shell settings put global "$setting" 0
done
device install -t /tmp/inspect.apk | grep -F Success
timeout 60 adb -s emulator-5554 install /bench/app.apk | grep -F Success
echo "Fresh virtual phone ready after ${SECONDS}s"
printf '\0qa:started\0' >&2
python3 -ISB /bench/inspect/check.py >&3
