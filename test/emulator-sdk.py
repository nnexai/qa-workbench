#!/usr/bin/env python3
"""Tiny SDK stand-ins used only by android-emulator-lifecycle.test.ts."""
import base64
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import sys
import time

tool, *args = sys.argv
tool = Path(tool).name
env = os.environ
root = Path(env["HOME"]).parent
avds = Path(env["ANDROID_AVD_HOME"])
scenario = (root / "case").read_text()


def note(event):
    with (root / "events").open("a") as out:
        print(event, file=out)


def arg(key):
    return args[args.index(key) + 1]


def wait():
    note(tool + " " + str(os.getpid()))
    time.sleep(35)
    sys.exit(1)


if tool == "avdmanager":
    assert arg("--package") == "system-images;android-36.1;google_apis_playstore;arm64-v8a"
    name = arg("--name")
    assert name.startswith("qa_") and len(name) > 20
    (root / "name").write_text(name)
    (avds / (name + ".ini")).write_text("target=android-0\n")
    config = avds / (name + ".avd/config.ini")
    config.parent.mkdir()
    config.write_text("hw.camera.front=webcam0\nhw.lcd.height=800\n")
    sys.exit(0)

name = (root / "name").read_text()
port = env["ANDROID_ADB_SERVER_PORT"]
assert port != "5037" and env["ADB_SERVER_SOCKET"] == "tcp:127.0.0.1:" + port

if tool == "emulator":
    assert arg("-avd") == name
    assert (avds / (name + ".ini")).read_text().strip() == "target=android-36.1"
    config = (avds / (name + ".avd/config.ini")).read_text()
    assert "hw.lcd.height=1140" in config and "webcam" not in config
    assert "-no-window" in args and "-no-snapshot" in args and arg("-accel") == "on"
    assert "-VirtioWifi" in arg("-feature") and arg("-net-socket").startswith("fd=")
    wire = socket.socket(fileno=int(arg("-net-socket")[3:]))
    assert wire.family == socket.AF_UNIX
    console = int(arg("-port"))
    assert console % 2 == 0 and 5586 <= console <= 5682
    assert env["ANDROID_SERIAL"] == "emulator-" + str(console)
    (root / "serial").write_text(env["ANDROID_SERIAL"])
    if scenario == "stuck":
        signal.signal(signal.SIGTERM, lambda *_: note("ignored TERM"))
    wait()

assert tool == "adb"
if args[0] == "-L":
    assert args == ["-L", "tcp:localhost:" + port, "--one-device", name, "server", "nodaemon"]
    assert int(env["ADB_LOCAL_TRANSPORT_MAX_PORT"]) < 5555 and env["ADB_MDNS_AUTO_CONNECT"] == "0"
    server = socket.socket()
    server.bind(("127.0.0.1", int(port)))
    server.listen(1)
    wait()

assert args[:6] == ["-H", "127.0.0.1", "-P", port, "-s", (root / "serial").read_text()]
action, *values = args[6:]
if action == "emu" and values == ["avd", "name"]:
    print("unrelated" if scenario == "wrong-avd" else name)
    print("OK")
elif action == "install":
    note("install " + Path(values[-1]).name)
    if scenario == "abi" and "-t" not in values:
        print("private diagnostic INSTALL_FAILED_NO_MATCHING_ABIS")
        sys.exit(1)
    print("Success")
elif action == "reverse":
    assert values[0] == "--no-rebind"
    note("reverse " + " ".join(values[1:]))
    if scenario == "guest":
        assert values[1] == "tcp:18765" and values[2].startswith("localfilesystem:")
        (root / "socket").write_text(values[2].split(":", 1)[1])
elif action == "emu" and values[:2] == ["screenrecord", "screenshot"]:
    shutil.copyfile(root / "frame.png", Path(values[2]) / "shot.png")
elif action == "shell":
    cmd = " ".join(values)
    if cmd == "getprop ro.boot.qemu.avd_name":
        print(name)
    elif cmd.startswith("getprop ro.boot.qemu.avd_name;"):
        print(name, "1", "arm64-v8a", "36", sep="\n")
    elif cmd.startswith("getprop sys.boot_completed;"):
        print("1\n101 102\n[x] com.android.internal.systemui.navbar.threebutton")
    elif cmd.startswith("settings get global airplane_mode_on;"):
        note("network")
        print("1\n  Active default network: none\nlocal 127.0.0.1 dev lo table local\ndefault dev dummy0 table 1002")
        if scenario == "network":
            print("default via 10.0.2.2 dev wlan0")
    elif cmd == "cmd activity wait-for-broadcast-barrier":
        note("barrier")
        if scenario == "settling":
            time.sleep(30)
        if scenario != "unsettled":
            print("Test barrier passed")
    elif cmd.startswith("pidof "):
        print("101 102")
    elif cmd.startswith("am start "):
        if scenario == "guest":
            with socket.socket(socket.AF_UNIX) as link:
                link.settimeout(4)
                link.connect((root / "socket").read_text())
                link.sendall(b"GET /qa-data HTTP/1.1\r\nHost: 127.0.0.1:18765\r\n\r\n")
                data = link.makefile("rb").read()
                assert data.endswith(b'\r\n\r\n{"message":"synthetic"}')
        print("Status: ok")
    elif cmd.startswith("am instrument "):
        owner = "example.app"
        nodes = [dict(pkg=owner, text="Ready", desc="", id="example.app:id/main", enabled=True)]
        if scenario == "unresponsive":
            owner = "android"
            nodes = [dict(pkg=owner, text="private diagnostic", desc="", id="android:id/aerr_" + action, enabled=True)
                     for action in ("close", "wait")]
        for field, value in (("owner", owner), ("nodes", json.dumps(nodes))):
            print("INSTRUMENTATION_STATUS: " + field + "=" + base64.b64encode(value.encode()).decode())
        print("INSTRUMENTATION_CODE: -1")
    else:
        note(cmd)
else:
    raise AssertionError(action)
