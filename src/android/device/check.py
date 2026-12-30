"""One private virtual phone, a validated plan, and a bounded evidence stream."""
import base64
import json
import re
import resource
import shlex
import subprocess
import tempfile
import threading
import time
from pathlib import Path

CONTROLLERS = {"com.google.android.permissioncontroller", "com.android.permissioncontroller"}
PLAN = Path("/bench/plan.json")
SERIAL = "emulator-5554"


class Unavailable(Exception):
    """The device or journey could not supply a reliable measurement."""


class Mismatch(Exception):
    """A complete app window did not meet an expectation."""


def adb(*args, timeout=16):
    # All device output is private. Never send raw errors or window contents
    # to the parent process, even if an app supplied them.
    with tempfile.TemporaryFile() as output:
        subprocess.run(["adb", "-s", SERIAL, *args], stdin=subprocess.DEVNULL, stdout=output,
                       stderr=subprocess.DEVNULL, check=True, timeout=timeout)
        output.seek(0)
        data = output.read((1 << 20) + 1)
    if len(data) > 1 << 20:
        raise Unavailable("The virtual phone returned too much data.")
    return data.decode("utf-8").strip()


def shell(*args, **kwargs):
    # adb shell joins argv into one command string on Android. Quote even
    # validated tokens (an activity class can contain a literal dollar sign).
    return adb("shell", shlex.join(args), **kwargs)


def services():
    pids = sorted(shell("pidof", "system_server", "surfaceflinger").split())
    if len(pids) != 2 or not all(pid.isdigit() for pid in pids):
        raise Unavailable("The Android display or system service is unavailable.")
    return pids


def snapshot():
    # The guest screencap command can restart this image's display service.
    with tempfile.TemporaryDirectory() as folder:
        adb("emu", "screenrecord", "screenshot", folder)
        images = list(Path(folder).glob("*.png"))
        if len(images) != 1 or not 0 < images[0].stat().st_size <= 3 * 1024 ** 2:
            raise Unavailable("The virtual display did not provide a screenshot.")
        return base64.b64encode(images[0].read_bytes()).decode("ascii")


def inspect():
    result = shell("am", "instrument", "-w", "-r", "qa.workbench.inspect/.Inspect")
    def field(name):
        data = re.search(r"(?m)^INSTRUMENTATION_STATUS: " + name + r"=([A-Za-z0-9+/=]+)", result)
        return base64.b64decode(data[1], validate=True).decode("utf-8") if data else None
    owner, data = field("owner"), field("nodes")
    if (not owner or not data or "INSTRUMENTATION_CODE: -1" not in result
            or "INSTRUMENTATION_STATUS: partial=yes" in result):
        return None, []
    return owner, [node for node in json.loads(data) if node["pkg"] == owner]


def matches(node, step, package):
    if "id" in step:
        return node["id"] == package + ":id/" + step["id"]
    return any(step["label"] == line.strip() for key in ("text", "desc")
               for line in node[key].splitlines())


def tap(node):
    x, y, right, bottom = node["bounds"]
    if not node["enabled"]:
        raise Mismatch("The requested control is disabled.")
    if not 0 <= x < right <= 540 or not 0 <= y < bottom <= 1140:
        raise Unavailable("The control is outside the virtual display. No tap was sent.")
    shell("input", "tap", str((x + right) // 2), str((y + bottom) // 2))
    time.sleep(0.35)


def wait_for_wifi():
    # The isolated emulator cannot validate internet access. Check Android's
    # local transport state without sending a probe to any network service.
    shell("settings", "put", "global", "captive_portal_mode", "0")
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        status = shell("dumpsys", "connectivity", timeout=5)
        if re.search(r"(?m)^\s*Active default network: [0-9]+\s*$", status):
            return
        time.sleep(0.5)
    raise Unavailable("The private Android Wi-Fi connection did not become ready.")


def launch(package, activity):
    result = shell("am", "start", "-W", "-a", "android.intent.action.MAIN",
                   "-c", "android.intent.category.LAUNCHER", "-n", package + "/" + activity, timeout=45)
    if not re.search(r"(?m)^Status: (?:ok|timeout)$", result):
        raise Unavailable("Android could not start the APK's launcher activity.")
    # Activity Manager can report success (or reach its internal timeout)
    # on the splash screen. Wait for actual app content before capturing.
    deadline = time.monotonic() + 16
    while time.monotonic() < deadline:
        owner, nodes = inspect()
        if owner == package and any(n["text"] or n["desc"] or n["id"].startswith(package + ":id/")
                                    for n in nodes):
            return
        if owner in CONTROLLERS:
            permission_request(package, owner)
            return
        time.sleep(0.35)
    raise Unavailable("Android did not confirm that the tested app reached the foreground.")


def restart():
    # On this image a foreground force-stop can crash system_server while
    # it saves a task thumbnail. Reboot this same AVD, without reinstalling.
    before = shell("cat", "/proc/sys/kernel/random/boot_id")
    if not re.fullmatch(r"[a-f0-9-]{36}", before):
        raise Unavailable("Could not identify the original Android boot.")
    adb("reboot")
    deadline = time.monotonic() + 120
    new_services = None
    while time.monotonic() < deadline:
        time.sleep(1)
        try:
            if shell("getprop", "sys.boot_completed", timeout=5) != "1":
                continue
            now = shell("cat", "/proc/sys/kernel/random/boot_id", timeout=5)
        except subprocess.SubprocessError:
            continue
        if now == before or not re.fullmatch(r"[a-f0-9-]{36}", now):
            continue
        # boot_completed can precede a usable launcher. As on first boot,
        # require a stable display, then dismiss the lock screen.
        current = services()
        if new_services is None:
            new_services = current
            continue
        if current != new_services:
            raise Unavailable("Android services restarted while unlocking the phone.")
        shell("input", "keyevent", "82")
        time.sleep(2)
        return current
    raise Unavailable("The private phone did not complete a new boot.")


def permission_request(package, owner):
    # The controller package and its resource namespace can differ. The
    # requesting activity must be directly below the controller in this task.
    stack = shell("dumpsys", "activity", "activities")
    activities = re.findall(r"\* Hist\s+#\d+: ActivityRecord\{\S+ u0 ([\w.]+)/\S+ t(\d+)", stack)
    if (len(activities) < 2 or activities[0][0] != owner or activities[1][0] != package
            or activities[0][1] != activities[1][1]):
        raise Unavailable("Could not verify which app requested this permission. No tap was sent.")


def target(package, step, typed_in=None):
    action = step["action"]
    optional = action == "permission" and step.get("optional")
    deadline = time.monotonic() + step.get("timeoutMs", 12000) / 1000
    unobstructed = None
    no_window = Unavailable("Android could not inspect the foreground window.")
    problem = no_window
    while time.monotonic() < deadline:
        problem = no_window
        owner, nodes = inspect()
        if owner != package or not nodes:
            unobstructed = None
        if owner == package and nodes:
            if action == "permission":
                # The controller window can precede its buttons. Give it
                # the full wait, and only skip a prompt on a stable app.
                if optional:
                    if unobstructed is None:
                        unobstructed = time.monotonic()
                    elif time.monotonic() - unobstructed >= 2:
                        return None
                    problem = Unavailable("Could not confirm an unobstructed app screen.")
                else:
                    problem = Mismatch("Android did not show the expected permission prompt.")
            elif action in ("tap", "visible"):
                found = [n for n in nodes if matches(n, step, package)]
                if action == "tap" and len(found) > 1:
                    raise Unavailable("More than one control matched. Use a unique label or resource ID.")
                if found and (action == "visible" or found[0]["enabled"]):
                    return found[0]
                if found:
                    problem = Mismatch("The requested control stayed disabled.")
                elif any(n["text"] or n["desc"] or n["id"] for n in nodes):
                    problem = Mismatch("The expected " + ("resource ID" if "id" in step else "label")
                                       + " did not appear in the foreground app.")
                else:
                    problem = Unavailable("The app exposes no accessible labels or resource IDs.")
            elif action == "type":
                focused = [n for n in nodes if n["editable"] and n["focused"] and n["enabled"]]
                if len(focused) == 1:
                    if typed_in is None or (typed_in["id"] == focused[0]["id"]
                                            and focused[0]["text"] == step["text"]):
                        return focused[0]
                    problem = Mismatch("The focused field did not show the requested test text.")
                else:
                    problem = Unavailable("Focus one editable, non-password field before typing.")
            else:
                return nodes[0]
        elif owner in CONTROLLERS:
            if action != "permission":
                raise Unavailable("An Android permission prompt is blocking the app. Add a permission step.")
            buttons = {p + ":id/permission_" + step["choice"] + "_button" for p in CONTROLLERS}
            found = [node for node in nodes if node["id"] in buttons]
            if len(found) == 1:
                permission_request(package, owner)
                return found[0]
            problem = Unavailable("This Android permission prompt has no matching standard button.")
        elif owner:
            problem = Mismatch("The tested app did not stay in the foreground.")
        time.sleep(0.25)
    raise problem


def perform(package, step):
    action = step["action"]
    node = target(package, step)
    if action == "visible":
        return "Found the expected " + ("resource ID" if "id" in step else "label") + " in the foreground app."
    if action == "permission":
        if node is None:
            return "The app was in front with no permission prompt."
        tap(node)
        return "Tapped the Android permission button."
    if action == "tap":
        tap(node)
        return "Tapped the unique visible control in the foreground app."
    if action == "type":
        text = step["text"]
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 .@_-]{0,63}", text):
            raise Unavailable("Use safe synthetic text.")
        if node["text"] == text:
            raise Unavailable("The field already contains the test text.")
        shell("input", "text", text.replace(" ", "%s"))
        target(package, step, typed_in=node)
        return "The focused field showed the entered test text."
    if action == "back":
        shell("input", "keyevent", "KEYCODE_BACK")
        time.sleep(0.35)
        return "Sent Back to the foreground app."
    raise Unavailable("Unsupported Android action.")


output_lock = threading.Lock()


def report(**record):
    # Keep a bridge event from splitting a large screenshot frame.
    with output_lock:
        print(json.dumps(record, separators=(",", ":")), flush=True)


def steps(plan):
    package, activity = plan["package"], plan["activity"]
    if (not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+", package)
            or not re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+", activity)):
        raise Unavailable("Invalid APK launcher.")
    initial = services()
    for index, step in enumerate(plan["steps"]):
        report(index=index, started=True)
        status, png = "pass", None
        try:
            if not index:
                if plan.get("guest"):
                    wait_for_wifi()
                launch(package, activity)
            if services() != initial:
                raise Unavailable("Android system services restarted during the journey.")
            if step["action"] == "relaunch":
                target(package, step)
                initial = restart()
                if plan.get("guest"):
                    wait_for_wifi()
                launch(package, activity)
                reason = "Confirmed a new phone boot and reopened the app without clearing data."
            else:
                reason = perform(package, step)
        except (Mismatch, Unavailable) as exc:
            status = "fail" if isinstance(exc, Mismatch) else "inconclusive"
            reason = str(exc)
        except (OSError, ValueError, subprocess.SubprocessError):
            status, reason = "inconclusive", "The private Android device did not respond."
        try:
            png = snapshot()
            if services() != initial:
                raise Unavailable("Android system services restarted during the journey.")
        except Unavailable as exc:
            status, reason = "inconclusive", str(exc)
        except (OSError, ValueError, subprocess.SubprocessError):
            status, reason = "inconclusive", "The virtual display became unavailable."
        report(index=index, status=status, reason=reason, png=png)
        if status != "pass":
            break


def run(plan):
    if plan.get("guest"):
        # Python runs with -I. Load only the read-only, workbench-owned file.
        import runpy
        serve = runpy.run_path(str(Path(__file__).with_name("guest.py")))["serve"]
        with serve(report):
            steps(plan)
    else:
        steps(plan)
    report(done=True)


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_FSIZE, (4 << 20, 4 << 20))
    run(json.loads(PLAN.read_text()))
