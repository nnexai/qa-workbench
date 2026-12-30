"""A pretend phone whose WebView is a page in a local test browser.

Usage: fake-webview.py SCENARIO.json. The real device scripts run unchanged
above adb. Frames go to stdout, forwards and taps go to stderr.
"""
import base64
import json
import runpy
import shlex
import subprocess
import sys
import urllib.request
from pathlib import Path

APP, OTHER = "org.example.web", "org.example.other"
CONTROLLER = "com.google.android.permissioncontroller"
scenario = json.loads(sys.argv[1])
port, plan = scenario["port"], scenario["plan"]
phone = dict(debuggable=True, owner=APP, pid="4321", uid="10190", covers=[], frames=None, native=False)
phone.update(scenario.get("phone", {}))
device = runpy.run_path(str(Path(__file__).parents[1] / "src/android/device/check.py"))
g = device["run"].__globals__
forward = runpy.run_path(str(Path(__file__).with_name("fake-forward.py")))["forward"]
opened = not phone["native"]


def note(**fields):
    print(json.dumps(fields), file=sys.stderr, flush=True)


def ask(path):
    with urllib.request.urlopen("http://127.0.0.1:%d/fake/%s" % (port, path), timeout=5) as reply:
        return json.loads(reply.read())


def refuse(command):
    raise subprocess.CalledProcessError(1, command)


def instrument(args):
    web = opened and ask("screen")["web"]
    fields = dict(owner=phone["owner"])
    if "covers" in args:
        fields["covers"] = json.dumps(phone["covers"])
    if "webs" in args:
        frames = phone["frames"] if phone["frames"] is not None else [[0, 60, 540, 1059]]
        fields["webs"] = json.dumps(frames if web else [])
    text = "" if web else "Order placed" if opened else "Open catalog"
    fields["nodes"] = json.dumps([] if "webs" in args else [
        dict(n=1, depth=0, pkg=phone["owner"], text=text, desc="", id="", bounds=[0, 200, 540, 300],
             enabled=True, focused=False, editable=False)])
    return "\n".join(["INSTRUMENTATION_STATUS: " + k + "=" + base64.b64encode(v.encode()).decode()
                      for k, v in fields.items()] + ["INSTRUMENTATION_CODE: -1"])


def adb(*args, **_):
    global opened
    if args[:2] == ("forward", "--remove"):
        note(removed=args[2])
        return forward(port, *args[1:])
    if args[0] == "forward":
        note(forward=args[3], local=args[2])
        if phone.get("forward") == "refused":
            refuse(args)
        forward(port, *args[1:])
        if phone.get("forward") == "silent":  # ADB made the forward but never answered.
            raise subprocess.TimeoutExpired(args, 16)
        return ""
    if args[0] == "reverse":
        return ""
    assert args[0] == "shell", args
    command = shlex.split(args[1])
    if command[0] == "run-as":
        assert command[1:] == [APP, "id", "-u"]
        return phone["uid"] if phone["debuggable"] else refuse(command)
    if command[0] == "pidof":
        if command[1] == APP:
            return phone["pid"] or refuse(command)
        return "100 101"
    if command[0] == "stat":
        assert command[1:] == ["-c", "%u", "/proc/" + phone["pid"]]
        return "10190"
    if command[:2] == ["am", "instrument"]:
        return instrument(command)
    if command[:2] == ["am", "start"]:
        return "Status: ok"
    if command[:2] == ["input", "tap"]:
        x, y = map(int, command[2:])
        note(tap=[x, y])
        if not opened:
            opened = True
        elif not phone.get("lost"):
            ask("tap?x=%d&y=%d" % (x, y))
        return ""
    raise AssertionError(command)


g.update(adb=adb, snapshot=lambda: "proof")
if phone["owner"] != APP:
    g["launch"] = lambda *_: None
device["run"](dict(package=APP, activity=APP + ".Main", **plan))
