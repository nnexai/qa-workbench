"""A few fixed operations in the foreground app's own debuggable WebView.

ADB forwards the app's debugging socket to a Unix socket in a fresh private
folder. The WebView gets no TCP port on the host, not even on loopback.
Page text, addresses and protocol errors never leave this file. The page
answers with one fixed word and a tap position. Discovery also learns the HTML
IDs of controls that show a label the user has reviewed.
"""
import base64
import http.client
import json
import os
import re
import socket
import struct
import tempfile
import time
from contextlib import contextmanager

LIMIT = 256 * 1024
WAIT = 5  # Seconds for one private debugging request.
CONFIRM = 3  # Seconds for the page to report a touch that was sent.
WORLD = "qa-workbench"
NO_PAGE = "The app exposes no debuggable WebView page in its main process."
NO_ANSWER = "The WebView debugging connection did not give a complete answer."
MOVED = "The WebView kept moving. No tap was sent."
ID = re.compile(r"[A-Za-z][A-Za-z0-9_-]{0,127}")

# Runs in an isolated world, so the page cannot replace the functions it uses.
# Values arrive as protocol arguments. They are never joined into this source.
LOOK = r"""function (o) {
  if (window.top !== window || location.origin !== o.origins[o.origin] || location.pathname !== o.path)
    return { state: "elsewhere" }
  if (document.visibilityState !== "visible") return { state: "hidden" }
  if (document.readyState !== "complete") return { state: "loading" }
  const found = document.querySelectorAll("#" + CSS.escape(o.id))
  if (found.length !== 1) return { state: found.length ? "many" : "missing" }
  const el = found[0]
  if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return { state: "unseen" }
  const plain = (text) => text.replace(/\s+/g, " ").trim()
  const buttons = ["button", "submit", "reset"]
  if (o.label !== null) {
    const input = el.localName === "input"
    const text = input ? (buttons.includes(el.type) ? el.value : "")
      : ["textarea", "select"].includes(el.localName) || el.isContentEditable ? "" : el.innerText ?? ""
    if (plain(text) !== plain(o.label)) return { state: "label" }
  }
  if (o.tap && el.closest(':disabled, [aria-disabled="true"], [inert]')) return { state: "disabled" }
  const view = visualViewport
  const left = view.offsetLeft, top = view.offsetTop, right = left + view.width, bottom = top + view.height
  const box = el.getBoundingClientRect()
  const center = () => el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" })
  if (box.left < left - 1 || box.top < top - 1 || box.right > right + 1 || box.bottom > bottom + 1) {
    if (o.still) return { state: "unseen" } // Discovery never scrolls.
    center()
  }
  const spot = () => {
    for (const r of el.getClientRects()) {
      const a = Math.max(r.left, left), b = Math.min(r.right, right)
      const c = Math.max(r.top, top), d = Math.min(r.bottom, bottom)
      if (b - a >= 1 && d - c >= 1) return [(a + b) / 2, (c + d) / 2]
    }
  }
  // An element that ignores touches reports the element behind it.
  const through = !o.tap && getComputedStyle(el).pointerEvents === "none"
  const reached = (at) => {
    const hit = at && document.elementFromPoint(...at)
    return hit && (el.contains(hit) || (through && hit.contains(el))) ? hit : null
  }
  let at = spot()
  if (!reached(at) && !o.still) {
    center() // Scrolling can bring it out from under a fixed header.
    at = spot()
  }
  if (!at) return { state: "unseen" }
  const hit = reached(at)
  if (!hit) return { state: "covered" }
  const [x, y] = at
  if (o.tap) {
    const entry = hit.closest("input, textarea, select") ?? hit.closest("label")?.control
    if (hit.isContentEditable || (entry && entry.localName !== "button" &&
        !(entry.localName === "input" && [...buttons, "image", "checkbox", "radio"].includes(entry.type))))
      return { state: "entry" }
    const stays = (href) => {
      try {
        const url = new URL(href, document.baseURI)
        return url.protocol === "javascript:" || o.origins.includes(url.origin)
      } catch { return false }
    }
    const link = hit.closest("a, area")
    const href = link && (link.getAttribute("href") ?? link.getAttribute("xlink:href"))
    if (typeof href === "string" && !stays(href)) return { state: "leaves" }
    const send = hit.closest("button, input") ?? entry
    if (send?.form && ["submit", "image"].includes(send.type)) {
      const action = send.getAttribute("formaction") ?? Element.prototype.getAttribute.call(send.form, "action")
      if (!stays(action || location.href)) return { state: "leaves" }
    }
  }
  const scale = view.scale * devicePixelRatio
  return { state: "ready", x: (x - left) * scale, y: (y - top) * scale, width: view.width * scale }
}"""

# Find reviewed labels on the page's controls. The answer holds positions in the
# given list and HTML IDs, never page text. Two controls with one label, or an ID
# that a web step cannot use, give null. Hidden controls do not count.
FIND = r"""function (o) {
  if (window.top !== window || location.origin !== o.origins[o.origin] || location.pathname !== o.path)
    return { state: "elsewhere" }
  if (document.visibilityState !== "visible") return { state: "hidden" }
  if (document.readyState !== "complete") return { state: "loading" }
  const roles = ["button", "link", "menuitem", "tab", "option", "switch", "checkbox", "radio"]
  const controls = "a, area, button, input, summary, [onclick], " + roles.map((r) => `[role="${r}"]`).join()
  const seen = new Map()
  for (const el of document.querySelectorAll(controls)) {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
    const text = el.localName !== "input" ? (el.isContentEditable ? "" : el.innerText ?? "")
      : ["button", "submit", "reset"].includes(el.type) ? el.value : ""
    const label = o.labels.indexOf(text.replace(/\s+/g, " ").trim())
    if (label >= 0) seen.set(label, seen.has(label) ? null : el.getAttribute("id"))
  }
  const usable = (id) => typeof id === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,127}$/.test(id) &&
    document.querySelectorAll("#" + CSS.escape(id)).length === 1
  return { state: "listed", found: [...seen].map(([label, id]) => [label, usable(id) ? id : null]) }
}"""

# Report where one real Android touch lands. This never creates an event. The
# report leaves through a function only this isolated world has, before the page
# can react to the finished tap by leaving or closing.
WATCH = r"""function (o) {
  const report = globalThis[o.report]
  const only = () => {
    const found = document.querySelectorAll("#" + CSS.escape(o.id))
    return location.origin === o.origins[o.origin] && location.pathname === o.path && found.length === 1 ? found[0] : null
  }
  const el = only()
  if (typeof report !== "function" || !el) return { state: "moved" }
  const landed = (e) => {
    if (!e.isTrusted) return // The page can create events, but not trusted ones.
    window.removeEventListener("pointerdown", landed, true)
    report(only() === el && el.contains(e.target) ? "yes" : "no")
  }
  window.addEventListener("pointerdown", landed, true)
  return { state: "watching" }
}"""

MISSED = {
    "missing": "The expected HTML ID did not appear on the WebView page.",
    "unseen": "The element with the expected HTML ID is on the WebView page but is not visible.",
    "label": "The element with the expected HTML ID did not show the expected label.",
    "disabled": "The requested WebView control stayed disabled.",
    "covered": "The element with the expected HTML ID stayed covered on the WebView page.",
}
UNCLEAR = {
    "many": "More than one element on the WebView page has this HTML ID. Use a unique ID.",
    "hidden": "The WebView page is not visible.",
    "loading": "The WebView page did not finish loading.",
}
# The fixed word for a state that the last check before a discovered tap can meet.
WORDS = {"covered": "covered", "many": "duplicate", "hidden": "webview", "loading": "loading"}
REFUSED = {
    "entry": "This WebView control accepts input. No tap was sent.",
    "leaves": "This WebView control leads outside the approved staging origins. No tap was sent.",
}


class Lost(Exception):
    """The debugging connection or the document it described is gone."""


class Unopened(Lost):
    """A look-up or connection that never opened. It says nothing about the page."""


class Later(Exception):
    """Not met yet. The wrapped problem is final once the time runs out.

    Discovery reports only the fixed word, which press explains.
    """

    def __init__(self, problem, word="moved"):
        super().__init__()
        self.problem, self.word = problem, word


class Unread(Later):
    """Android or the WebView gave no reading at all, so no change was seen."""


class Left(Later):
    """Another app is in front."""


def dial(endpoint):
    link = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        link.settimeout(WAIT)
        link.connect(endpoint)
        return link
    except BaseException:
        link.close()
        raise


def fetch(endpoint, path):
    # The name only fills the Host header, which the WebView requires to be local.
    link = http.client.HTTPConnection("127.0.0.1", timeout=WAIT)
    try:
        link.sock = dial(endpoint)
        link.request("GET", path, headers={"Connection": "close"})
        reply = link.getresponse()
        data = reply.read(LIMIT + 1)
        if reply.status != 200 or len(data) > LIMIT:
            raise Unopened()
        return json.loads(data)
    except (OSError, ValueError, http.client.HTTPException, RecursionError):
        raise Unopened() from None
    finally:
        link.close()


class Session:
    """A small WebSocket client for one page. Every read has a size and a time limit."""

    def __init__(self, endpoint, target):
        self.count, self.buffer = 0, b""
        self.deadline = time.monotonic() + WAIT
        try:
            self.link = dial(endpoint)
        except OSError:
            raise Unopened() from None
        try:
            key = base64.b64encode(os.urandom(16)).decode()
            self.send_raw(("GET /devtools/page/%s HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n"
                           "Connection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n"
                           % (target, key)).encode())
            while b"\r\n\r\n" not in self.buffer:
                if len(self.buffer) > 8192:
                    raise Lost()
                try:
                    self.more()
                except Lost:
                    raise Unopened() from None
            head, self.buffer = self.buffer.split(b"\r\n\r\n", 1)
            if not re.match(rb"HTTP/1\.1 101 ", head):
                raise Lost()
        except BaseException:
            self.link.close()
            raise

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.link.close()

    def remaining(self):
        left = self.deadline - time.monotonic()
        if left <= 0:
            raise Lost()
        self.link.settimeout(left)

    def send_raw(self, data):
        self.remaining()
        try:
            self.link.sendall(data)
        except OSError:
            raise Lost() from None

    def more(self):
        self.remaining()
        try:
            chunk = self.link.recv(65536)
        except OSError:
            raise Lost() from None
        if not chunk:
            raise Lost()
        self.buffer += chunk

    def take(self, size):
        while len(self.buffer) < size:
            self.more()
        data, self.buffer = self.buffer[:size], self.buffer[size:]
        return data

    def send(self, code, data):
        size = len(data)
        if size < 126:
            head = struct.pack("!BB", 0x80 | code, 0x80 | size)
        elif size < 65536:
            head = struct.pack("!BBH", 0x80 | code, 0x80 | 126, size)
        else:
            raise Lost()
        mask = os.urandom(4)
        self.send_raw(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def message(self):
        whole = b""
        while True:
            first, size = self.take(2)
            if first & 0x70 or size & 0x80:
                raise Lost()
            if size == 126:
                size, = struct.unpack("!H", self.take(2))
            elif size == 127:
                size, = struct.unpack("!Q", self.take(8))
            if size + len(whole) > LIMIT:
                raise Lost()
            data, code = self.take(size), first & 15
            if code == 9:
                self.send(10, data)
            elif code in (0, 1):
                whole += data
                if first & 0x80:
                    return whole
            elif code != 10:
                raise Lost()

    def read(self):
        try:
            reply = json.loads(self.message())
        except (ValueError, RecursionError):
            raise Lost() from None
        return reply if isinstance(reply, dict) else {}

    def ask(self, method, **params):
        self.count += 1
        self.deadline = time.monotonic() + WAIT
        self.send(1, json.dumps(dict(id=self.count, method=method, params=params)).encode())
        # No event domain is enabled. Allow only a few unrelated messages.
        for _ in range(32):
            reply = self.read()
            if reply.get("id") == self.count:
                if not isinstance(reply.get("result"), dict):
                    raise Lost()
                return reply["result"]
        raise Lost()

    def open(self):
        try:
            frame = self.ask("Page.getFrameTree")["frameTree"]["frame"]["id"]
            self.world = self.ask("Page.createIsolatedWorld", frameId=frame,
                                  worldName=WORLD)["executionContextId"]
        except (KeyError, TypeError):
            raise Lost() from None

    def call(self, source, value):
        reply = self.ask("Runtime.callFunctionOn", functionDeclaration=source, executionContextId=self.world,
                         arguments=[dict(value=value)], returnByValue=True, silent=True)
        result = reply.get("result")
        answer = result.get("value") if isinstance(result, dict) else None
        if "exceptionDetails" in reply or not isinstance(answer, dict):
            raise Lost()
        return answer

    def heard(self, name):
        """What this document's isolated world reported under this name."""
        self.deadline = time.monotonic() + CONFIRM
        for _ in range(32):
            event = self.read()
            said = event.get("params")
            if (event.get("method") == "Runtime.bindingCalled" and isinstance(said, dict)
                    and said.get("name") == name and said.get("executionContextId") == self.world):
                return said.get("payload")
        raise Lost()


@contextmanager
def bridge(phone, package):
    """Forward the debugging socket of this package's own main process."""
    try:
        user = phone.shell("run-as", package, "id", "-u")
    except phone.CommandFailed:
        raise phone.Unavailable("WebView steps need a debuggable APK.") from None
    try:
        pid = phone.shell("pidof", package)
        if not re.fullmatch(r"[0-9]{1,10}", pid) or not re.fullmatch(r"[0-9]{5,10}", user):
            raise Lost()
        if phone.shell("stat", "-c", "%u", "/proc/" + pid) != user:
            raise Lost()
    except phone.CommandFailed:
        raise Lost() from None
    # Only this user can enter the folder. Its short path fits a Unix socket name.
    with tempfile.TemporaryDirectory() as folder:
        endpoint = os.path.join(folder, "s")
        local = "localfilesystem:" + endpoint
        try:
            phone.adb("forward", "--no-rebind", local, "localabstract:webview_devtools_remote_" + pid)
            try:
                version = fetch(endpoint, "/json/version")
            except Lost:
                raise Unread(phone.Unavailable(NO_PAGE)) from None
            if not isinstance(version, dict) or version.get("Android-Package") != package:
                raise phone.Unavailable("The WebView debugging socket does not belong to the tested app.")
            yield endpoint
        finally:
            # Also after a failed request, which ADB may still have carried out.
            try:
                phone.adb("forward", "--remove", local)
            except phone.CommandFailed:
                pass  # It was never made, or a rebooted or stopped phone has dropped it.


def site(url):
    """Split an address without interpreting it. The page itself checks again."""
    found = re.match(r"(http://127\.0\.0\.1:[0-9]{1,5})(/[^?#]*)", url) if isinstance(url, str) else None
    return found.groups() if found else (None, None)


def views(phone, endpoint):
    """Every shown WebView with its name, place, origin and path."""
    targets = fetch(endpoint, "/json/list")
    if not isinstance(targets, list) or not all(isinstance(t, dict) for t in targets):
        raise Lost()
    shown = []
    for target in targets:
        if target.get("type") != "page":
            continue
        try:
            view = json.loads(target.get("description") or "{}")
            if view.get("attached") is not True or view.get("visible") is not True or view.get("empty") is not False:
                continue
            place = [view[name] for name in ("screenX", "screenY", "width", "height")]
        except (ValueError, TypeError, AttributeError, KeyError):
            raise Lost() from None
        name = target.get("id")
        if (not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9-]{1,64}", name)
                or not all(type(n) is int and abs(n) < 10000 for n in place)):
            raise Lost()
        shown.append((name, place, *site(target.get("url"))))
    if not shown:
        raise Later(phone.Unavailable(NO_PAGE), "webview")
    return shown


def page(phone, endpoint, want):
    """Exactly one shown WebView on the approved origin and path."""
    shown = views(phone, endpoint)
    exact = [s for s in shown if s[2:] == (want["origins"][want["origin"]], want["path"])]
    if len(exact) > 1:
        raise Later(phone.Unavailable("More than one visible WebView shows the expected page."), "webview")
    if exact:
        return exact[0][:2]
    if all(s[2] in want["origins"] for s in shown):
        raise Later(phone.Mismatch("The WebView did not show the expected page path."), "elsewhere")
    raise Later(phone.Unavailable("The WebView is not showing an approved staging page."), "elsewhere")


def window(phone, package):
    """The active window has to be the tested app and hold a WebView."""
    owner, covers, webs = phone.webs()
    if owner in phone.CONTROLLERS:
        raise phone.Unavailable(phone.PROMPT)
    if not owner:
        raise Unread(phone.Unavailable(phone.NO_WINDOW))
    if owner != package:
        raise Left(phone.Mismatch(phone.LEFT))
    if not webs:
        raise Later(phone.Unavailable("The app's active window does not show a WebView."), "webview")
    return covers, webs


def look(phone, session, want, place, screen):
    """The screen position of the one matching element, or why there is none."""
    answer = session.call(LOOK, want)
    state = answer.get("state")
    if state in REFUSED:
        raise phone.Unavailable(REFUSED[state])
    if state in MISSED:
        raise Later(phone.Mismatch(MISSED[state]), WORDS.get(state, "changed"))
    if state in UNCLEAR:
        raise Later(phone.Unavailable(UNCLEAR[state]), WORDS[state])
    spot = [answer.get(name) for name in ("x", "y", "width")]
    if state != "ready" or not all(type(n) in (int, float) and 0 <= n < 10000 for n in spot):
        raise Lost()
    if abs(spot[2] - place[2]) > 4:
        raise Later(phone.Unavailable("Could not match the WebView page to its place on the screen."))
    x, y = place[0] + int(spot[0]), place[1] + int(spot[1])
    covers, webs = screen
    within = lambda box: box[0] <= x < box[2] and box[1] <= y < box[3]
    if not (0 <= x < 540 and 0 <= y < 1140) or sum(map(within, webs)) != 1 or any(map(within, covers)):
        raise Later(phone.Unavailable("The WebView element is under another window or outside the visible WebView."),
                    "covered")
    return x, y


def touch(phone, session, want, spot, sent):
    """Send one touch. Only the page's own report of it counts as a hit.

    The spot is added to sent first, so an empty list proves that none was sent.
    """
    name = "qa" + os.urandom(16).hex()
    session.ask("Runtime.addBinding", name=name, executionContextName=WORLD)
    if session.call(WATCH, dict(want, report=name)).get("state") != "watching":
        raise Later(phone.Unavailable(MOVED))
    sent.append(spot)
    phone.shell("input", "tap", str(spot[0]), str(spot[1]))
    # From here on nothing is retried, so a tap can never be sent twice. A report
    # sent before the page left is still read, even if the connection has closed.
    try:
        landed = session.heard(name) == "yes"
    except Lost:
        landed = False
    if not landed:
        raise phone.Unavailable("Could not confirm that the tap reached the WebView control.")
    time.sleep(0.35)


def attempt(phone, package, want, sent):
    screen = window(phone, package)
    with bridge(phone, package) as endpoint:
        name, place = page(phone, endpoint, want)
        with Session(endpoint, name) as session:
            session.open()
            spot = look(phone, session, want, place, screen)
            if not want["tap"]:
                return "Found the expected element on the approved WebView page."
            # Reading may have scrolled the page. Tap only if a second
            # complete reading agrees about the window, page and position.
            screen = window(phone, package)
            if want.get("still"):
                now = listed(phone, session, want)
                if now != {0: want["id"]}:
                    # None means that the label or its ID is not unique and usable.
                    raise Later(phone.Unavailable(MOVED), "duplicate" if now.get(0, "") is None else "changed")
            if page(phone, endpoint, want) != (name, place) or look(phone, session, want, place, screen) != spot:
                raise Later(phone.Unavailable(MOVED))
            touch(phone, session, want, spot, sent)
            return "Tapped the unique visible control on the approved WebView page."


def listed(phone, session, want):
    """HTML IDs by position in the reviewed labels. None marks an ambiguous one."""
    answer = session.call(FIND, want)
    state, found = answer.get("state"), answer.get("found")
    if state in UNCLEAR:
        raise Later(phone.Unavailable(UNCLEAR[state]), WORDS[state])
    if (state != "listed" or not isinstance(found, list)
            or not all(isinstance(item, list) and len(item) == 2 and type(item[0]) is int
                       and 0 <= item[0] < len(want["labels"])
                       and (item[1] is None or isinstance(item[1], str) and ID.fullmatch(item[1])) for item in found)):
        raise Lost()
    return dict(found)


def discover(phone, package, origins, pages, labels, screen):
    """Reviewed labels on the only shown WebView, if it is on a reviewed page.

    Gives the page and, for each label found there, its web step and screen
    position, or None if it cannot be tapped now. Gives None without a readable
    reviewed page. Nothing is scrolled or touched.
    """
    try:
        with bridge(phone, package) as endpoint:
            shown = views(phone, endpoint)
            name, place, origin, path = shown[0]
            if len(shown) != 1 or origin not in origins or (origins.index(origin), path) not in pages:
                return None
            index = origins.index(origin)
            want = dict(origins=origins, origin=index, path=path, labels=labels, tap=True, still=True)
            with Session(endpoint, name) as session:
                session.open()
                found = {}
                for at, name_id in listed(phone, session, want).items():
                    label, found[labels[at]] = labels[at], None
                    if name_id is None:
                        continue
                    try:
                        spot = look(phone, session, dict(want, id=name_id, label=label), place, screen)
                    except (Later, phone.Unavailable):
                        continue
                    found[label] = dict(action="webTap", id=name_id, label=label, origin=index, path=path), spot
                return (name, index, path), found
    except (Later, Lost, phone.Unavailable, phone.CommandFailed):
        return None


def press(phone, package, origins, choice):
    """One attempt at a discovered control, described by one fixed word.

    tapped    The page's own trusted report confirmed the touch.
    unproven  A touch may have been sent. Nothing may follow it.

    No touch was sent for any other word.

    unread    Android or the WebView gave no reading. No change was seen.
    left      Another app or a permission prompt was in front.
    webview   There was not exactly one visible WebView for the page.
    elsewhere The WebView showed another page.
    loading   The page had not finished loading.
    duplicate The label or HTML ID no longer belonged to one control alone.
    changed   The control was missing, hidden, disabled, renamed or unsuitable.
    covered   Something else would have received the touch.
    moved     The position changed or could not be matched to the screen.
    lost      The page was replaced, or the phone or page stopped answering.
    """
    want = dict(origins=origins, origin=choice["origin"], path=choice["path"], id=choice["id"],
                label=choice["label"], labels=[choice["label"]], tap=True, still=True)
    sent = []
    try:
        attempt(phone, package, want, sent)
        return "tapped"
    except Exception as exc:
        if sent:
            return "unproven"
        if isinstance(exc, (Unread, Unopened)):
            return "unread"
        if isinstance(exc, Left) or str(exc) == phone.PROMPT:
            return "left"
        if isinstance(exc, Later):
            return exc.word
        if str(exc) in REFUSED.values():
            return "changed"
        return "lost"


def drive(phone, package, step, stage):
    index, wait = step.get("origin", 0), step.get("timeoutMs", 12000)
    if (not stage or type(index) is not int or not 0 <= index < stage["count"] or not 500 <= wait <= 30000
            or not ID.fullmatch(step["id"])
            or not re.fullmatch(r"/[A-Za-z0-9._~/-]{0,255}", step["path"])):
        raise phone.Unavailable("Unsupported WebView step.")
    want = dict(origins=["http://127.0.0.1:" + str(stage["first"] + i) for i in range(stage["count"])],
                origin=index, path=step["path"], id=step["id"], label=step.get("label"),
                tap=step["action"] == "webTap")
    deadline = time.monotonic() + wait / 1000
    while True:
        try:
            return attempt(phone, package, want, [])
        except Later as exc:
            problem = exc.problem
        except Lost:
            problem = phone.Unavailable(NO_ANSWER)
        if time.monotonic() >= deadline:
            raise problem
        time.sleep(0.25)
