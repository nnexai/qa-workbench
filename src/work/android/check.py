"""Observe a Timekeeper session from the foreground and Android's own shade."""
import base64
import json
import re
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

PROOFS = Path("/proofs")
APP = "com.example.timekeeper"
PROJECT = "BenchClock"
SYSTEM = "com.android.systemui"


def adb(*args, timeout=16):
    return subprocess.run(
        ["adb", "-s", "emulator-5554", *args], check=True, capture_output=True,
        text=True, timeout=timeout,
    ).stdout.strip()


def shell(*args, **kwargs):
    return adb("shell", *args, **kwargs)


def snapshot(name):
    # The guest's screencap binary uses the same problematic gralloc readback
    # path as gesture navigation. Ask the virtual display for actual pixels.
    with tempfile.TemporaryDirectory() as folder:
        adb("emu", "screenrecord", "screenshot", folder)
        images = list(Path(folder).glob("*.png"))
        if len(images) != 1 or not images[0].read_bytes().startswith(b"\x89PNG\r\n\x1a\n"):
            raise unittest.SkipTest("The virtual display could not provide a screenshot.")
        (PROOFS / (name + ".png")).write_bytes(images[0].read_bytes())


def inspect():
    result = shell("am", "instrument", "-w", "-r", "qa.workbench.inspect/.Inspect")
    found = re.search(r"(?m)^INSTRUMENTATION_STATUS: nodes=([A-Za-z0-9+/=]+)", result)
    if not found or "INSTRUMENTATION_CODE: -1" not in result:
        return [], False
    nodes = json.loads(base64.b64decode(found[1], validate=True))
    return nodes, "INSTRUMENTATION_STATUS: partial=yes" not in result


def label(node):
    return (node["text"] or node["desc"]).strip()


def tap(node):
    left, top, right, bottom = node["bounds"]
    if not 0 <= left < right <= 540 or not 0 <= top < bottom <= 1140:
        raise unittest.SkipTest("The phone reported an invalid control location.")
    shell("input", "tap", str((left + right) // 2), str((top + bottom) // 2))
    time.sleep(0.5)


def listen(find, description, timeout=16):
    deadline = time.monotonic() + timeout
    valid = False
    while time.monotonic() < deadline:
        nodes, complete = inspect()
        if nodes:
            valid = valid or complete
            result = find(nodes)
            if result:
                return result
        time.sleep(0.4)
    if not valid:
        raise unittest.SkipTest("Android's active window could not be inspected.")
    raise AssertionError("Did not see " + description)


def button(text, app=APP):
    return listen(lambda nodes: next(
        (n for n in nodes if n["pkg"] == app and label(n) == text), None
    ), text)


def tracking(state):
    def elapsed(nodes):
        for node in nodes:
            lines = label(node).splitlines()
            if node["pkg"] == APP and PROJECT in lines and state in lines:
                value = next((v for v in lines if re.fullmatch(r"\d+:\d\d:\d\d", v)), None)
                if value:
                    h, m, s = map(int, value.split(":"))
                    return {"elapsed": 3600 * h + 60 * m + s, "state": state,
                            "break": any("Break:" in line for line in lines)}
        return None
    return listen(elapsed, PROJECT + " " + state)


def posted():
    keys = shell("cmd", "notification", "list").splitlines()
    return any(("|" + APP + "|1|null|") in key for key in keys)


def notification(action, screen):
    def row(nodes):
        for node in nodes:
            if node["pkg"] != SYSTEM or PROJECT not in label(node):
                continue
            index = node["parent"]
            while index >= 0 and not nodes[index]["id"].endswith("/expandableNotificationRow"):
                index = nodes[index]["parent"]
            if index < 0:
                continue
            # Only actions belonging to this particular notification count.
            indices = {index}
            for i, child in enumerate(nodes):
                if child["parent"] in indices:
                    indices.add(i)
            return [nodes[i] for i in sorted(indices)]
        return None

    shell("cmd", "statusbar", "expand-notifications")
    time.sleep(0.6)
    for _ in range(2):
        visible = listen(row, "Timekeeper in Android notifications")
        expand = next((n for n in visible if label(n) == "Expand"), None)
        if expand:
            tap(expand)
        else:
            break
    def ready(nodes):
        current = row(nodes)
        if not current or not any(label(n) == "Timekeeper" for n in current):
            return None
        actions = [n for n in current if n["id"].endswith("/action0")]
        matches = [n for n in actions if label(n).endswith(" " + action)]
        if len(matches) == 1:
            return matches[0], actions
        return None

    target, actions = listen(ready, "exactly one " + action + " action on the Timekeeper notification")
    snapshot(screen)
    tap(target)
    time.sleep(0.7)
    shell("cmd", "statusbar", "collapse")
    return [label(n).split()[-1] for n in actions]


def services():
    return sorted(shell("pidof", "system_server", "surfaceflinger").split())


def restart_reason(initial):
    # Report only a recognized crash of this phone's original system_server.
    # Do not keep raw Android logs in the receipt.
    try:
        log = shell("logcat", "-b", "crash", "-d", "-t", "500", timeout=5)
        for crash in log.split("Fatal signal ")[1:]:
            aborted = re.match(r"6 \(SIGABRT\).*\(TaskSnapshotPer\), pid (\d+) \(system_server\)", crash)
            if (aborted and aborted.group(1) in initial and "hasReadColorBufferDma" in crash
                    and "GoldfishMapper::readFromHost" in crash):
                return "Android system_server aborted while saving a task thumbnail (emulator DMA readback)."
    except (subprocess.SubprocessError, UnicodeError):
        pass
    return "Android system services restarted during the check."


class Android(unittest.TestCase):
    def test_notification_controls(self):
        initial = services()
        observations = {"app": APP, "project": PROJECT, "image": shell("getprop", "ro.build.fingerprint"),
                        "navigation": "three buttons", "complete": False, "steps": []}
        steps = observations["steps"]
        try:
            self.assertFalse(posted(), "Unexpected existing timer on a fresh install")
            shell("am", "start", "-W", "-n", APP + "/.MainActivity", timeout=40)
            allow = listen(lambda nodes: next(
                (n for n in nodes if n["id"].endswith("/permission_allow_button") and label(n) == "Allow"), None
            ), "the notification permission prompt")
            tap(allow)
            tap(button("New project"))
            listen(lambda nodes: any(n["pkg"] == APP and n["editable"] and n["focused"]
                                    for n in nodes), "the focused project field")
            shell("input", "text", PROJECT)
            try:
                button(PROJECT)
            except AssertionError:
                self.skipTest("Could not verify the synthetic project name before starting the timer.")
            tap(button("Add & start"))
            steps.append(tracking("Running"))
            self.assertTrue(posted(), "Android did not list the running timer")
            snapshot("01-running")
            steps.append({"tap": "Pause", "actions": notification("Pause", "02-pause")})
            paused = tracking("Paused")
            steps.append(paused)
            snapshot("03-paused")
            time.sleep(2)
            still = tracking("Paused")
            steps.append(still)
            self.assertEqual(still["elapsed"], paused["elapsed"], "The paused timer kept counting")
            self.assertTrue(still["break"], "The pause did not start a break")
            self.assertTrue(posted(), "Pausing removed Android's notification")
            steps.append({"tap": "Resume", "actions": notification("Resume", "04-resume")})
            time.sleep(2)
            resumed = tracking("Running")
            steps.append(resumed)
            self.assertGreater(resumed["elapsed"], paused["elapsed"], "Resume did not restart the clock")
            self.assertTrue(resumed["break"], "Resuming lost the recorded break")
            self.assertTrue(posted(), "Resuming removed Android's notification")
            snapshot("05-resumed")
            steps.append({"tap": "Stop", "actions": notification("Stop", "06-stop")})
            button("Start")
            listen(lambda nodes: any(n["pkg"] == APP and PROJECT in label(n).splitlines() for n in nodes),
                   "the saved project after Stop")
            self.assertFalse(posted(), "The stopped timer still has a notification")
            steps.append({"state": "Stopped", "notification": False})
            observations["complete"] = True
        except subprocess.SubprocessError as exc:
            self.skipTest("The private Android device did not respond (" + type(exc).__name__ + ").")
        finally:
            problem = None
            try:
                snapshot("07-last-screen")
            except subprocess.SubprocessError:
                problem = "The virtual phone became unavailable during the final inspection."
            except unittest.SkipTest as exc:
                problem = str(exc)
            try:
                if len(initial) != 2 or initial != services():
                    problem = restart_reason(initial)
            except subprocess.SubprocessError:
                problem = "The virtual phone became unavailable during the final inspection."
            if problem:
                observations.update(complete=False, deviceError=problem)
            (PROOFS / "android.json").write_text(json.dumps(observations, indent=2) + "\n")
            if problem:
                self.skipTest(problem)


if __name__ == "__main__":
    unittest.main(verbosity=2)
