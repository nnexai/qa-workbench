"""One private virtual phone, a validated plan, and a bounded evidence stream."""
import base64
import json
import re
import shlex
import subprocess
import tempfile
import threading
import time
import types
from pathlib import Path

CONTROLLERS = {"com.google.android.permissioncontroller", "com.android.permissioncontroller"}
PHONE = None
STAGE = Path("/bench/stage")

PROMPT = "An Android permission prompt is blocking the app. Add a permission step."
NO_WINDOW = "Android could not inspect the foreground window."
LEFT = "The tested app did not stay in the foreground."
AMBIGUOUS = "More than one control matched. Use a unique label or resource ID."
UNLABELED = "The app exposes no accessible labels or resource IDs."
NOT_FRONT = "Android did not confirm that the tested app reached the foreground."
LAUNCH_ISSUES = {
    "unreadable": ("The app is in the foreground but showed no readable controls. "
                   "It may still be loading or have no accessibility labels."),
    "crash": "Android reported that the app crashed during launch. Check the build and its native libraries.",
    "memory": "Android reported that it closed the app during launch because memory was low.",
    "unresponsive": "Android reported that the app stopped responding during launch.",
}
for _abi in ("arm64-v8a", "x86_64"):
    LAUNCH_ISSUES["flutter-" + _abi] = (
        "Android reported a launch crash. This APK includes " + _abi +
        " libraries but no Flutter engine for that architecture. "
        "Use a universal Flutter APK or a build with " + _abi + " libflutter.so.")
# ApplicationExitInfo reason codes that can explain a failed launch.
EXITS = {"3": "memory", "4": "crash", "5": "crash", "6": "unresponsive"}
EXIT = re.compile(r"\s+timestamp=[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9:.]+ pid=[0-9]+ realUid=[0-9]+ packageUid=[0-9]+"
                  r" definingUid=[0-9]+ user=0\s+process=(\S+) reason=([0-9]+) \(")


class Unavailable(Exception):
    """The device or journey could not supply a reliable measurement."""


class LaunchProblem(Unavailable):
    """Only these fixed categories can cross the discovery protocol."""
    def __init__(self, code):
        super().__init__(LAUNCH_ISSUES[code])
        self.code = code


class Mismatch(Exception):
    """A complete app window did not meet an expectation."""


def adb(*args, timeout=16):
    # All device output is private. Never send raw errors or window contents
    # to the parent process, even if an app supplied them.
    with tempfile.TemporaryFile() as output:
        subprocess.run(PHONE.command(*args), stdin=subprocess.DEVNULL, stdout=output,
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


def instrument(names, *args):
    result = shell("am", "instrument", "-w", "-r", *args, "qa.workbench.inspect/.Inspect")
    def field(name):
        data = re.search(r"(?m)^INSTRUMENTATION_STATUS: " + name + r"=([A-Za-z0-9+/=]+)", result)
        return base64.b64decode(data[1], validate=True).decode("utf-8") if data else None
    fields = [field(name) for name in names]
    if (not all(fields) or "INSTRUMENTATION_CODE: -1" not in result
            or "INSTRUMENTATION_STATUS: partial=yes" in result):
        return None
    return fields


def owned(owner, data):
    nodes = [node for node in json.loads(data) if node["pkg"] == owner]
    # A busy emulator can show this system dialog over a completely healthy
    # app. Identify the Android controls, never labels supplied by the APK.
    if owner == "android" and {"android:id/aerr_wait", "android:id/aerr_close"}.issubset(
            node.get("id") for node in nodes):
        raise Unavailable("Android reported an unresponsive app or system process. "
                          "The test stopped without dismissing the dialog. Try again on a less busy host.")
    return nodes


def inspect():
    fields = instrument(("owner", "nodes"))
    return (fields[0], owned(*fields)) if fields else (None, [])


def survey():
    # Also read what covers the app, such as system bars and the keyboard.
    fields = instrument(("owner", "nodes", "covers"), "-e", "covers", "yes")
    return (fields[0], owned(*fields[:2]), json.loads(fields[2])) if fields else (None, [], [])


def webs():
    # Reads only the active window's WebView frames, never a web page's nodes.
    # A long page therefore cannot exceed the inspector's node limit.
    fields = instrument(("owner", "covers", "webs"), "-e", "covers", "yes", "-e", "webs", "yes")
    return (fields[0], json.loads(fields[1]), json.loads(fields[2])) if fields else (None, [], [])


def webview():
    # Python runs with -I. Load only the read-only, workbench-owned file.
    import runpy
    tools = runpy.run_path(str(Path(__file__).with_name("webview.py")))
    phone = types.SimpleNamespace(
        adb=adb, shell=shell, webs=webs, Unavailable=Unavailable, Mismatch=Mismatch, CONTROLLERS=CONTROLLERS,
        PROMPT=PROMPT, LEFT=LEFT, NO_WINDOW=NO_WINDOW, CommandFailed=subprocess.CalledProcessError)
    return tools, phone


def web(package, step, stage):
    tools, phone = webview()
    return tools["drive"](phone, package, step, stage)


def ask(package, node, action):
    # Uses the app's own accessibility action. The inspector refuses if this
    # node moved or another app came forward after Workbench read the screen.
    fields = instrument(("acted",), "-e", "act", action, "-e", "node", str(int(node["n"])), "-e", "pkg", package,
                        "-e", "bounds", " ".join(str(int(edge)) for edge in node["bounds"]))
    if not fields or fields[0] not in ("yes", "no", "stale"):
        raise Unavailable("Android did not confirm the scroll request.")
    return fields[0]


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


def crash_reason():
    # A Flutter debug APK may include an ARM helper but only an x86 engine.
    # Android can install it, so do not reject mixed builds on that alone.
    # Only inspect names in the private, signed copy after a reported crash.
    import zipfile
    abi = getattr(PHONE, "abi", None)
    if abi not in ("arm64-v8a", "x86_64") or not getattr(PHONE, "apk", None):
        return "crash"
    try:
        with zipfile.ZipFile(PHONE.apk) as apk:
            names = apk.namelist()
            prefix = "lib/" + abi + "/"
            if (prefix + "libflutter.so" not in names
                    and any(re.fullmatch(r"lib/(?:arm64-v8a|armeabi-v7a|x86_64|x86)/libflutter\.so", name)
                            for name in names)
                    and any(name.startswith(prefix) and name.endswith(".so") for name in names)):
                return "flutter-" + abi
    except (OSError, ValueError, RuntimeError, zipfile.BadZipFile):
        pass
    return "crash"


def exit_reason(package):
    """A fixed explanation from the app's newest exit record, or None."""
    try:
        data = shell("dumpsys", "activity", "exit-info", package, timeout=5)
    except (Unavailable, OSError, ValueError, subprocess.SubprocessError):
        return None
    # Android lists the newest exit first. Anything after its reason can hold
    # text from the app, so never search further for a record that fits.
    newest = EXIT.match(data.partition("ApplicationExitInfo #0:")[2])
    reason = EXITS.get(newest[2]) if newest and newest[1] == package else None
    return crash_reason() if reason == "crash" else reason


def launch(package, activity, web_steps=False, first=False):
    result = shell("am", "start", "-W", "-a", "android.intent.action.MAIN",
                   "-c", "android.intent.category.LAUNCHER", "-n", package + "/" + activity, timeout=45)
    if not re.search(r"(?m)^Status: (?:ok|timeout)$", result):
        raise Unavailable("Android could not start the APK's launcher activity.")
    # Activity Manager can report success (or reach its internal timeout)
    # on the splash screen. Wait for actual app content before capturing.
    deadline = time.monotonic() + 16
    front = False
    while time.monotonic() < deadline:
        owner, nodes = inspect()
        front = owner == package
        if front and any(n["text"] or n["desc"] or n["id"].startswith(package + ":id/")
                         for n in nodes):
            return
        if owner in CONTROLLERS:
            permission_request(package, owner)
            return
        if web_steps:
            # A WebView can fill the opening screen without any native label.
            owner, _, frames = webs()
            if owner == package and frames:
                return
        time.sleep(0.35)
    # Only the first launch on this fresh phone has no earlier exits or user
    # steps that could be mistaken for the cause.
    if first:
        cause = "unreadable" if front else exit_reason(package)
        if cause:
            raise LaunchProblem(cause)
    raise Unavailable(NOT_FRONT)


def restart():
    # On this image a foreground force-stop can crash system_server while
    # it saves a task thumbnail. Reboot this same AVD, without reinstalling.
    before = shell("cat", "/proc/sys/kernel/random/boot_id")
    if not re.fullmatch(r"[a-f0-9-]{36}", before):
        raise Unavailable("Could not identify the original Android boot.")
    adb("reboot")
    deadline = time.monotonic() + 120
    ready = None
    while time.monotonic() < deadline:
        time.sleep(1)
        try:
            if shell("getprop", "sys.boot_completed", timeout=5) != "1":
                ready = None
                continue
            now = shell("cat", "/proc/sys/kernel/random/boot_id", timeout=5)
            if now == before or not re.fullmatch(r"[a-f0-9-]{36}", now):
                ready = None
                continue
            # ADB can reconnect while user storage and the launcher are
            # still coming up. Never launch into a half-started boot.
            if shell("am", "get-started-user-state", "0", timeout=5) != "RUNNING_UNLOCKED":
                ready = None
                continue
            current = services()
        except (subprocess.SubprocessError, Unavailable):
            ready = None
            continue
        if ready is None:
            ready = (now, current)
            continue
        if ready != (now, current):
            raise Unavailable("Android services restarted while unlocking the phone.")
        if PHONE and not PHONE.recheck():
            raise Unavailable("Android could not confirm the same test phone and network after reboot.")
        shell("input", "keyevent", "82")
        time.sleep(2)
        if services() != current or shell("cat", "/proc/sys/kernel/random/boot_id", timeout=5) != now:
            raise Unavailable("Android services restarted while unlocking the phone.")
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
    no_window = Unavailable(NO_WINDOW)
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
                    raise Unavailable(AMBIGUOUS)
                if found and (action == "visible" or found[0]["enabled"]):
                    return found[0]
                if found:
                    problem = Mismatch("The requested control stayed disabled.")
                elif any(n["text"] or n["desc"] or n["id"] for n in nodes):
                    problem = Mismatch("The expected " + ("resource ID" if "id" in step else "label")
                                       + " did not appear in the foreground app.")
                else:
                    problem = Unavailable(UNLABELED)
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
                raise Unavailable(PROMPT)
            buttons = {p + ":id/permission_" + step["choice"] + "_button" for p in CONTROLLERS}
            found = [node for node in nodes if node["id"] in buttons]
            if len(found) == 1:
                permission_request(package, owner)
                return found[0]
            problem = Unavailable("This Android permission prompt has no matching standard button.")
        elif owner:
            problem = Mismatch(LEFT)
        time.sleep(0.25)
    raise problem


def inside(area, nodes):
    # Nodes arrive in document order, so descendants directly follow the area.
    after = nodes[nodes.index(area) + 1:]
    for count, node in enumerate(after):
        if node["depth"] <= area["depth"]:
            return after[:count]
    return after


def vertical(area, nodes):
    """True, False, or None when the app gives no evidence of the direction."""
    kind, ways = area["class"].rsplit(".", 1)[-1], area["ways"]
    if "vertical" in ways:
        return True
    if "sideways" in ways or kind in ("HorizontalScrollView", "ViewPager"):
        return False
    if kind.endswith(("ScrollView", "ListView", "GridView")):
        return True
    rows, columns = area["rows"], area["columns"]
    if min(rows, columns) <= 1 < max(rows, columns):
        return rows > columns
    boxes = [n["bounds"] for n in inside(area, nodes) if n["depth"] == area["depth"] + 1]
    if min(rows, columns) > 1:
        # A grid hides rows or columns past its edge, depending on its direction.
        more_rows = rows > len({box[1] for box in boxes})
        more_columns = columns > len({box[0] for box in boxes})
        return more_rows if more_rows != more_columns else None
    pairs = [(a, b) for i, a in enumerate(boxes) for b in boxes[i + 1:]]
    if any(a[3] <= b[1] or b[3] <= a[1] for a, b in pairs):
        return True
    return False if pairs else None


class View:
    """One settled reading of the screen, seen from a scroll step."""

    def __init__(self, package, step, nodes, covers):
        self.nodes, self.covers = nodes, covers
        self.named, scope = None, nodes
        areas = [n for n in nodes if "ways" in n and not n["editable"]]
        if "within" in step:
            named = [n for n in nodes if matches(n, {"id": step["within"]}, package)]
            if len(named) > 1:
                raise Unavailable("More than one control has the resource ID of the scrolling area.")
            self.named = named[0] if named else None
            scope = inside(self.named, nodes) if named else []
            areas = [n for n in areas if n is self.named]
        self.found = [n for n in scope if matches(n, step, package)]
        # Ignore carousels. Keep an area of unknown direction only if there
        # is nothing better, so that its hidden content is never judged.
        ways = [(n, vertical(n, nodes)) for n in areas]
        self.areas = [n for n, way in ways if way] or [n for n, way in ways if way is None]
        self.known = any(way for _, way in ways)

    def positions(self):
        nodes = inside(self.areas[0], self.nodes) if len(self.areas) == 1 else self.nodes
        return [(n["n"], n["bounds"][1], n["bounds"][3]) for n in nodes]

    def content(self):
        return [(n["id"], n["text"], n["desc"], n["bounds"][1], n["bounds"][3])
                for n in inside(self.areas[0], self.nodes)]

    def placement(self, node):
        """Whether a tap would reach this node, and whether an edge may cut it off."""
        left, top, right, bottom = node["bounds"]
        x, y = (left + right) // 2, (top + bottom) // 2
        frames = [a["bounds"] for a in self.areas if any(n is node for n in inside(a, self.nodes))]
        reachable = (0 <= x < 540 and 0 <= y < 1140 and all(f[1] <= y < f[3] for f in frames)
                     and not any(c[0] <= x < c[2] and c[1] <= y < c[3] for c in self.covers))
        return reachable, any(top <= f[1] or bottom >= f[3] for f in frames)


def settled(package, step):
    """Read until two reads in a row agree, so a moving list is never judged."""
    deadline = time.monotonic() + 12
    before = None
    while True:
        owner, nodes, covers = survey()
        if owner in CONTROLLERS:
            raise Unavailable(PROMPT)
        if owner == package and nodes:
            # Text can keep ticking. Only vertical positions must hold still.
            view = View(package, step, nodes, covers)
            now = view.positions()
            if now == before:
                return view
            before, problem = now, Unavailable("The screen kept moving, so its content could not be checked.")
        else:
            before, problem = None, Mismatch(LEFT) if owner and owner != package else Unavailable(NO_WINDOW)
        if time.monotonic() >= deadline:
            raise problem
        time.sleep(0.25)


def times(count):
    return str(count) + (" scroll" if count == 1 else " scrolls")


def scroll(package, step):
    """Page one scrolling area until exactly one match can be seen and reached."""
    way, limit = step["direction"], step.get("maxScrolls", 10)
    if way not in ("down", "up") or not 1 <= limit <= 20:
        raise Unavailable("Unsupported Android action.")
    what = "expected " + ("resource ID" if "id" in step else "label")
    started = time.monotonic()
    grace = started + 12  # The first content may still be loading.
    sent = stale = 0
    before = kind = partly = None
    blocked = False
    while True:
        view = settled(package, step)
        if time.monotonic() - started > 180:
            raise Unavailable("Scrolling took longer than three minutes.")
        if len(view.found) > 1:
            raise Unavailable(AMBIGUOUS)
        if view.found:
            node = view.found[0]
            reachable, cut = view.placement(node)
            if reachable and (partly or not cut):
                if sent:
                    return "Found the " + what + " after " + times(sent) + " " + way + "."
                if partly and partly != node["bounds"]:
                    return "The " + what + " was partly on screen. The app moved it fully into view."
                return "The " + what + " was already on screen. No scroll was needed."
            blocked = blocked or not reachable
            if not partly:
                partly = node["bounds"]
                ask(package, node, "show")
                time.sleep(0.35)
                continue

        if len(view.areas) > 1:
            raise Unavailable("More than one area can scroll. Name one by its resource ID.")
        area = view.areas[0] if view.areas else None
        if area and view.known:
            if kind not in (None, (area["id"], area["class"])):
                raise Unavailable("A different scrolling area appeared during this step.")
            if before is not None and before != view.content():
                before, grace = None, time.monotonic() + 3
            if before is None and way in area["ways"]:
                if sent == limit:
                    raise Unavailable("The " + what + " was not reached within " + times(sent) + " " + way
                                      + ". There is more to scroll. Raise the limit or check the step.")
                kind, seen = (area["id"], area["class"]), view.content()
                if ask(package, area, way) == "stale":
                    stale += 1
                    if stale > 3:
                        raise Unavailable("The screen kept changing before it could scroll.")
                    continue
                before, grace = seen, time.monotonic() + 3
                sent, stale, partly = sent + 1, 0, None
                time.sleep(0.35)
                continue
        # Nothing moved, or there is nothing further to scroll. Late content
        # can change that, so decide only after a short wait.
        if time.monotonic() < grace:
            time.sleep(0.25)
            continue
        if area and not view.known:
            raise Unavailable("Could not confirm that this area scrolls up and down. No scroll was sent.")
        if kind and not area:
            raise Unavailable("The scrolling area disappeared during this step.")
        if area and way in area["ways"]:
            raise Unavailable("The app was asked to scroll " + way + " but its content did not move.")
        if blocked:
            raise Unavailable("Found the " + what + " but it stayed under a system bar, the keyboard or an edge.")
        if not any(n["text"] or n["desc"] or n["id"] for n in view.nodes):
            raise Unavailable(UNLABELED)
        if "within" in step and not view.named:
            raise Mismatch("The named scrolling area did not appear in the foreground app.")
        if sent:
            raise Mismatch("The " + what + " did not appear before the " + ("bottom" if way == "down" else "top")
                           + " of the scrolling area. Used " + times(sent) + ".")
        raise Mismatch("The " + what + " did not appear, and there was nothing to scroll " + way + ".")


def perform(package, step, stage=None):
    action = step["action"]
    if action in ("webVisible", "webTap"):
        return web(package, step, stage)
    if action == "scroll":
        return scroll(package, step)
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


def connect(plan):
    if plan.get("guest"):
        if PHONE.wifi:
            wait_for_wifi()
        # The portable loopback endpoint never needs a host TCP listener.
        address = "localfilesystem:" + PHONE.guest_socket if PHONE.guest_socket else "tcp:18765"
        adb("reverse", "--no-rebind", "tcp:18765", address)
    if plan.get("staging"):
        # The adapter supplies a private directory. No host paths or
        # addresses come from the APK or its journey.
        stage = plan["staging"]
        for i in range(stage["count"]):
            adb("reverse", "--no-rebind", "tcp:" + str(stage["first"] + i),
                "localfilesystem:" + str(STAGE / str(i)))


def steps(plan):
    package, activity = plan["package"], plan["activity"]
    if (not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+", package)
            or not re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+", activity)):
        raise Unavailable("Invalid APK launcher.")
    web_steps = any(step["action"] in ("webVisible", "webTap") for step in plan["steps"])
    initial = services()
    for index, step in enumerate(plan["steps"]):
        report(index=index, started=True)
        status, png = "pass", None
        try:
            if not index:
                connect(plan)
                launch(package, activity, web_steps, True)
            if services() != initial:
                raise Unavailable("Android system services restarted during the journey.")
            if step["action"] == "relaunch":
                target(package, step)
                # If restart itself fails, don't compare the new boot's
                # PIDs with the old ones and lose the original diagnosis.
                initial = None
                initial = restart()
                connect(plan)
                launch(package, activity, web_steps)
                reason = "Confirmed a new phone boot and reopened the app without clearing data."
            else:
                reason = perform(package, step, plan.get("staging"))
        except (Mismatch, Unavailable) as exc:
            status = "fail" if isinstance(exc, Mismatch) else "inconclusive"
            reason = str(exc)
        except (OSError, ValueError, subprocess.SubprocessError):
            status, reason = "inconclusive", "The private Android device did not respond."
        try:
            if not plan.get("staging") or plan["staging"]["screenshots"]:
                png = snapshot()
            if initial is not None and services() != initial:
                raise Unavailable("Android system services restarted during the journey.")
        except Unavailable as exc:
            if status != "inconclusive":
                status, reason = "inconclusive", str(exc)
        except (OSError, ValueError, subprocess.SubprocessError):
            if status != "inconclusive":
                status, reason = "inconclusive", "The virtual display became unavailable."
        report(index=index, status=status, reason=reason, png=png)
        if status != "pass":
            break


def run(plan, phone=None):
    global PHONE, STAGE
    PHONE = phone
    if phone and phone.stage:
        STAGE = Path(phone.stage)
    if plan.get("explore"):
        import runpy
        explore = runpy.run_path(str(Path(__file__).with_name("explore.py")))["explore"]
        explore(plan, globals())
    elif plan.get("guest"):
        # Python runs with -I. Load only the read-only, workbench-owned file.
        import runpy
        serve = runpy.run_path(str(Path(__file__).with_name("guest.py")))["serve"]
        with serve(report, PHONE.guest_socket):
            steps(plan)
    else:
        steps(plan)
    report(done=True)
