"""Find a route to an exact label or resource ID offline or on reviewed staging.

check.py loads this file and calls explore(plan, globals()). The result is only
a suggestion for a fresh replay, so every offered control follows the replay's
own rules: exactly one match, enabled, and a center that a tap would reach.

Frames: choices=[...] asks for one index on stdin, acted=INDEX confirms it,
and exactly one of found=True or stopped=CODE ends the run.

A staging plan uses the separate Staged mode below. It offers only labels the
user has reviewed, each once, and never Back, typing or scrolling.
"""
import base64
import re
import sys
import unicodedata

MOST_CHOICES, MOST_ACTIONS = 18, 12
PATIENCE = 30  # Seconds for a staging screen, which can load over several pages.
LOOKUPS = 3  # Tries to read a web control just before its only touch.
WIDTH, HEIGHT = 540, 1140
LETTER = "A-Za-z0-9À-ÖØ-öø-ž"
LABEL = re.compile("[" + LETTER + "][" + LETTER + " '’&,.!?()/+:%…-]{0,63}")
ID = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
# One literal path, without empty or dot segments.
PATH = re.compile(r"/(?!/)(?!.*(?://|/\.\.?(?:/|$)))[A-Za-z0-9._~/-]{0,255}")
CLOCK = re.compile(r"\b\d{1,2}:\d\d(?::\d\d)?\b")

# Best effort, matched on lower-case words without accents. Too strict is fine.
RISKY = re.compile(r"\b(?:" + "|".join((
    # Destructive, or leaves the app
    r"delet|remove|eras(?:e|ing)|wipe|discard|destroy|trash|clear\b|reset|uninstall|factory|reboot|restart|quit\b|exit\b",
    r"losch|entfern|zuruckset|beenden|supprim|effacer|elimin|borrar|cancella|apagar|excluir|verwijder|wissen",
    # Accounts and secrets
    r"log ?(?:in|out|on|off)\b|sign\b|sign(?:in|up|out|on)\b|regist|(?:create|new|add) (?:an )?account|auth(?:\b|ent|ori)",
    r"passw|passcode|passkey|pin\b|credential|secret|biometric|fingerprint|unlock|with (?:google|facebook|apple)\b",
    r"anmeld|abmeld|einlogg|auslogg|connexion|deconnexion|connecter|mot de passe|contrasena|iniciar sesion|cerrar sesion",
    r"accedi|esci\b|senha|entrar|inlogg|uitlogg|wachtwoord",
    # Permissions and agreements
    r"allow|permi|grant|enable\b|accept|agree|consent|erlaub|zulass|akzept|zustimm|autori[sz]|aceptar|consenti|accett|aceitar|toestaan",
    # Payment
    r"pay|buy\b|purchas|check ?out|order\b|subscri|donat|billing|upgrade|transfer|withdraw|deposit|trial\b|book (?:now|a)\b",
    r"zahl|bezahl|kauf|bestell|uberweis|spenden|achet|acheter|commander|comprar|pagar|paga\b|acquist|kopen|betal",
    # Submissions and messages
    r"submit|send|post\b|publish|upload|share\b|save\b|apply\b|confirm|invite|call\b|dial\b|e ?-?mail|sms\b",
    r"install|download|update\b|browser|absend|teilen|speicher|bestatig|hochlad|anruf",
    r"envoy|partag|enregistr|confirmer|enviar|compartir|guardar|invia|condivid|salva|verzend|verstuur|opslaan|delen\b",
)) + ")")
UNDOABLE = re.compile(r"are you sure|(?:cannot|can't|can’t) be undone")
AFFIRM = re.compile(r"(?:ok|okay|yes|continue|proceed|next|done|ja|weiter|fertig|oui|continuer|suivant|si|continuar|siguiente"
                    r"|avanti|continua|sim|seguinte|doorgaan|volgende)")


class Stop(Exception):
    """Exploration ends with one public code and no other detail."""


def plain(text):
    text = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", text).replace("_", " ")
    text = "".join(c for c in unicodedata.normalize("NFKD", text) if unicodedata.category(c) not in ("Mn", "Cf"))
    return " ".join(text.casefold().split())


def words(node):
    return [plain(text) for text in (node["text"], node["desc"], node["id"].rsplit("/", 1)[-1]) if text]


def risky(text):
    # A word this list cannot read must not pass as harmless.
    foreign = any(c.isalpha() and "LATIN" not in unicodedata.name(c, "") for c in text)
    return foreign or bool(RISKY.search(text))


def secret(node):
    return node["editable"] or node.get("private", False)


def named(node):
    """Safe names for a node, best first. Never repeat a possible personal value."""
    for text in (node["text"], node["desc"]):
        for line in map(str.strip, text.splitlines()):
            if LABEL.fullmatch(line) and sum(c.isdigit() for c in line) < 6:
                yield "label", line
    owner, mark, name = node["id"].partition(":id/")
    if mark and owner == node["pkg"] and ID.fullmatch(name):
        yield "id", name


def contains(node, x, y):
    left, top, right, bottom = node["bounds"]
    return left <= x < right and top <= y < bottom


class Screen:
    """One reading of the tested app: is the goal here, and what is safe to tap?"""

    def __init__(self, d, package, goal, nodes, covers):
        self.nodes = nodes
        self.found = any(d["matches"](node, goal, package) for node in nodes)
        self.spots = self.found, [(node["n"], node["bounds"]) for node in nodes]
        # Identity ignores clocks and never looks at field contents.
        self.key = frozenset((n["id"], *(("", "") if secret(n) else
                              (CLOCK.sub("#", n["text"]), CLOCK.sub("#", n["desc"])))) for n in nodes
                             if n["text"] or n["desc"] or n["id"])
        self.controls = self.find(d, package, goal, covers)

    def group(self, d, package, goal, covers):
        """Each control with the nodes that name it, and a check that a tap reaches one."""
        view = d["View"](package, goal, self.nodes, covers)
        # Labels often sit inside a clickable row. Group them by that row.
        groups, paths, path, rows = {}, {}, [], set()
        for i, node in enumerate(self.nodes):
            while path and path[-1]["depth"] >= node["depth"]:
                path.pop()
            # Android ListView dispatches OnItemClick on the list. Its
            # rows may have no click action of their own. Only consider
            # a whole, named leaf directly under an enabled native list.
            if (path and path[-1].get("class") == "android.widget.ListView" and path[-1]["enabled"]
                    and node["depth"] == path[-1]["depth"] + 1 and not node.get("clickable")
                    and node["bounds"][1] >= path[-1]["bounds"][1] and node["bounds"][3] <= path[-1]["bounds"][3]
                    and (i + 1 == len(self.nodes) or self.nodes[i + 1]["depth"] <= node["depth"])):
                rows.add(node["n"])
            path.append(node)
            paths[node["n"]] = {n["n"] for n in path}
            at = len(path) - 1 if node["n"] in rows else next(
                (j for j in reversed(range(len(path))) if path[j].get("clickable")), None)
            if at is not None and not any(map(secret, path)) and all(n["enabled"] for n in path[at:]):
                groups.setdefault(path[at]["n"], (path[at], []))[1].append(node)
        solid = [n for n in self.nodes if n.get("clickable") or n["n"] in rows or secret(n)]

        def reachable(node, control):
            left, top, right, bottom = node["bounds"]
            x, y = (left + right) // 2, (top + bottom) // 2
            return (0 <= left < right <= WIDTH and 0 <= top < bottom <= HEIGHT and contains(control, x, y)
                    and view.placement(node)[0]
                    and not any(contains(n, x, y) for n in solid if n["n"] not in paths[control["n"]]))

        return groups.values(), reachable, rows

    def find(self, d, package, goal, covers):
        groups, reachable, rows = self.group(d, package, goal, covers)
        asking = any(n.get("private") for n in self.nodes) or any(
            UNDOABLE.search(text) or "?" in text and risky(text)
            for n in self.nodes if not secret(n) for text in words(n))
        found = {}
        for control, members in groups:
            left, top, right, bottom = control["bounds"]
            said = [text for node in members for text in words(node)]
            if ((right - left) * (bottom - top) > WIDTH * HEIGHT // 2  # A background, not a button.
                    or any(risky(text) or asking and AFFIRM.fullmatch(text) for text in said)):
                continue
            names = [(kind, name, node) for node in members for kind, name in named(node)]
            for kind, name, node in sorted(names, key=lambda item: item[0] == "id"):
                if (sum(d["matches"](n, {kind: name}, package) for n in self.nodes) == 1
                        and reachable(node, control)):
                    found[kind, name] = node, control, control["n"] in rows
                    break
        return found


class Explorer:
    def __init__(self, plan, d):
        self.d, self.package, self.goal = d, plan["package"], plan["steps"][0]
        self.pids = None

    def services(self):
        try:
            pids = self.d["services"]()
        except Exception:
            raise Stop("unstable") from None
        if self.pids not in (None, pids):
            raise Stop("unstable")
        self.pids = pids

    def read(self, before=None, patient=True):
        """Two equal reads in a row. A new screen gets time to load its content."""
        time = self.d["time"]
        started, last, problem = time.monotonic(), None, "blocked"
        while time.monotonic() - started < 12:
            self.services()
            owner, nodes, covers = self.d["survey"]()
            if owner in self.d["CONTROLLERS"]:
                raise Stop("blocked")
            if owner == self.package and nodes:
                screen = Screen(self.d, self.package, self.goal, nodes, covers)
                same = last is not None and last.spots == screen.spots
                last, problem = screen, "unstable"
                quiet = not patient or screen.found
                wait = 0 if quiet else 2 if screen.controls and screen.key != before else 5
                if same and time.monotonic() - started >= wait:
                    self.services()
                    return screen
            else:
                last, problem = None, "blocked"
            time.sleep(0.25)
        raise Stop(problem)

    def click(self, node, native_only=False):
        # The inspector checks the app, position and name again and clicks in
        # one go, so a window that opens now cannot receive a stray tap.
        name = "\n".join((node["id"], node["text"], node["desc"])).encode("utf-8", "replace")
        done = self.d["instrument"](
            ("acted",), "-e", "act", "click", "-e", "node", str(int(node["n"])), "-e", "pkg", self.package,
            "-e", "bounds", " ".join(str(int(edge)) for edge in node["bounds"]),
            "-e", "is", base64.b64encode(name).decode("ascii"),
            *(("-e", "native", "yes") if native_only else ()))
        if not done:
            raise Stop("blocked")
        if done[0] != "yes":
            raise Stop("stale")

    def act(self, choice, screen):
        """True after the action, or False if the goal arrived in the meantime."""
        now = self.read(patient=False)
        if now.found:
            return False
        if choice is None:
            if now.key != screen.key:
                raise Stop("stale")
            self.d["shell"]("input", "keyevent", "KEYCODE_BACK")
        elif now.controls.get(choice) != screen.controls[choice]:
            raise Stop("stale")
        else:
            node, _, row = now.controls[choice]
            if row:
                # The two settled observations agreed on the foreground,
                # name, bounds and reachability. Replay acts the same way.
                self.d["tap"](node)
            else:
                self.click(node)
        return True

    def run(self, activity, limit):
        report = self.d["report"]
        self.services()
        self.d["launch"](self.package, activity, False, True)
        screen = start = self.read()
        tried = set()
        for left in range(limit, -1, -1):
            if screen.found:
                return
            if not left:
                raise Stop("limit")
            # A changed start screen is still the start. Back would close the app.
            home = (2 * len(screen.key & start.key) >= len(screen.key | start.key)
                    or screen.controls.keys() == start.controls.keys())
            back = not home and (screen.key, None) not in tried
            choices = [name for name in screen.controls if (screen.key, name) not in tried]
            choices = choices[:MOST_CHOICES - back] + [None] * back
            if not choices:
                raise Stop("no-route")
            report(choices=[{"action": "back"} if c is None else {c[0]: c[1], "action": "tap"} for c in choices])
            answer = re.fullmatch(r"(0|[1-9][0-9]?)\n", sys.stdin.readline(10))
            if not answer or int(answer[1]) >= len(choices):
                raise Stop("declined")
            choice = choices[int(answer[1])]
            if not self.act(choice, screen):
                return
            report(acted=int(answer[1]))
            tried.add((screen.key, choice))
            self.d["time"].sleep(0.35)
            screen = self.read(before=screen.key)
            if choice is not None:
                # Arriving again by a new tap makes Back useful again. Each
                # tap is used once per screen, so this cannot go on forever.
                tried.discard((screen.key, None))


def meets(a, b):
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


class StagedScreen(Screen):
    """One reading of the staging app, with native and web controls kept apart."""

    def __init__(self, d, package, goal, nodes, covers, frames, labels, discover):
        self.nodes, self.labels, self.frames = nodes, labels, [tuple(frame) for frame in frames]
        # Everything at or below a node with a WebView's exact frame counts as
        # web content, so its accessibility nodes never look like native ones.
        self.web, self.around, path = set(), set(), []
        for node in nodes:
            while path and path[-1]["depth"] >= node["depth"]:
                path.pop()
            if tuple(node["bounds"]) in self.frames:
                self.around.update(n["n"] for n in path)
            if tuple(node["bounds"]) in self.frames or path and path[-1]["n"] in self.web:
                self.web.add(node["n"])
            path.append(node)
        native = [n for n in nodes if n["n"] not in self.web]
        self.found = any(d["matches"](n, goal, package) for n in native)
        page, offers = (None, {}) if self.found or not frames else discover(labels, (covers, frames)) or (None, {})
        self.busy = bool(frames) and page is None
        self.controls = {}
        taps = self.find(d, package, goal, covers)
        for label in labels:
            named = [n for n in nodes if d["matches"](n, {"label": label}, package)]
            if label in offers:
                # The same words on a native view, or a native view over this
                # point, leave it unclear what the user has allowed.
                if (offers[label] and not any(n["n"] not in self.web for n in named)
                        and not any(contains(n, *offers[label][1]) for n in native if n["n"] not in self.around)):
                    self.controls[label] = offers[label]
            elif len(named) == 1 and label in taps:
                self.controls[label] = {"action": "tap", "label": label}, taps[label]
        self.place = page, self.frames, [(n["id"], n["bounds"]) for n in native]
        self.state = self.found, self.place, self.controls

    def find(self, d, package, goal, covers):
        groups, reachable, rows = self.group(d, package, goal, covers)
        found = {}
        for control, members in groups:
            left, top, right, bottom = control["bounds"]
            # The reviewed label has to be everything this control says.
            said = {text.strip() for n in members for text in (n["text"], n["desc"]) if text.strip()}
            if (len(said) != 1 or not said <= set(self.labels) or control["n"] in rows
                    or any(n["n"] in self.web for n in members) or any(meets(control["bounds"], f) for f in self.frames)
                    or (right - left) * (bottom - top) > WIDTH * HEIGHT // 2):
                continue
            node = next(n for n in members if n["text"].strip() or n["desc"].strip())
            if reachable(node, control):
                found[said.pop()] = node
        return found


class Staged(Explorer):
    """Taps only reviewed labels, each once, on native views or reviewed web pages."""

    def __init__(self, plan, d):
        super().__init__(plan, d)
        stage, allowed = plan["staging"], plan["explore"]
        self.plan, self.labels = plan, list(allowed["mayTap"])
        self.origins = ["http://127.0.0.1:" + str(stage["first"] + i) for i in range(stage["count"])]
        self.pages = {(page["origin"], page["path"]) for page in allowed["pages"]}
        self.tools, self.phone = d["webview"]()

    def discover(self, labels, screen):
        return self.tools["discover"](self.phone, self.package, self.origins, self.pages, labels, screen)

    def once(self):
        owner, nodes, covers = self.d["survey"]()
        if owner in self.d["CONTROLLERS"]:
            raise Stop("blocked")
        if owner != self.package or not nodes:
            return None
        holder, above, frames = self.d["webs"]()
        # Both readings have to describe the same window and the same WebViews.
        if holder != owner or above != covers or any(f not in [n["bounds"] for n in nodes] for f in frames):
            return None
        return StagedScreen(self.d, self.package, self.goal, nodes, covers, frames, list(self.labels), self.discover)

    def read(self, before=None, again=None, last_one=False):
        """Two equal readings in a row, taken again just before an action.

        A screen without a usable control, or a WebView that cannot be read, may
        still be loading and gets the full time. So does the goal after the last
        allowed action.
        """
        time = self.d["time"]
        started = since = time.monotonic()
        last, same = None, False
        while time.monotonic() - started < PATIENCE:
            self.services()
            screen = self.once()
            same = screen is not None and last is not None and last.state == screen.state
            if not same:
                since = time.monotonic()
            last = screen
            if same:
                # The old page can stay for a while after the tap that leaves it.
                quiet = 5 if screen.place == before else 2
                if screen.found or (screen.busy <= again.busy if again else not screen.busy and screen.controls
                                    and not last_one and time.monotonic() - since >= quiet):
                    self.services()
                    return screen
            time.sleep(0.25)
        if not same:
            raise Stop("unstable" if last else "blocked")
        if last.busy and not last.controls:
            raise Stop("blocked")
        return last

    def act(self, label, screen):
        """Act once. Only a look-up that gave no reading and sent no touch is
        repeated, and then the screen has to settle on the same offer again."""
        for _ in range(LOOKUPS):
            now = self.read(again=screen)
            if now.found:
                return False
            if now.controls.get(label) != screen.controls[label]:
                raise Stop("stale")
            choice, target = now.controls[label]
            if choice["action"] == "tap":
                self.click(target, native_only=True)
                outcome = "tapped"
            else:
                try:
                    outcome = self.tools["press"](self.phone, self.package, self.origins, choice)
                except Exception:
                    outcome = "unproven"  # A touch may have been sent, so nothing may follow.
            if outcome == "tapped":
                self.labels.remove(label)
                return True
            if outcome != "unread":
                break
        raise Stop(outcome)

    def run(self, activity, limit):
        self.services()
        self.d["connect"](self.plan)
        self.d["launch"](self.package, activity, True, True)
        screen = self.read()
        for left in range(limit, -1, -1):
            if screen.found:
                return
            if not left:
                raise Stop("limit")
            offered = list(screen.controls)
            if not offered:
                raise Stop("no-route")
            self.d["report"](choices=[screen.controls[label][0] for label in offered])
            answer = re.fullmatch(r"(0|[1-9][0-9]?)\n", sys.stdin.readline(10))
            if not answer or int(answer[1]) >= len(offered):
                raise Stop("declined")
            if not self.act(offered[int(answer[1])], screen):
                return
            self.d["report"](acted=int(answer[1]))
            self.d["time"].sleep(0.35)
            screen = self.read(before=screen.place, last_one=left == 1)


def whole(value, low, high):
    return type(value) is int and low <= value <= high


def granted(plan):
    """A complete staging grant, with nothing missing, unknown or left over."""
    stage, allowed = plan["staging"], plan["explore"]
    if set(stage) != {"first", "count", "screenshots"} or set(allowed) != {"limit", "mayTap", "pages"}:
        return False
    labels, pages = allowed["mayTap"], allowed["pages"]
    return (whole(stage["count"], 1, 5) and whole(stage["first"], 1024, 65536 - stage["count"])
            and type(stage["screenshots"]) is bool
            and isinstance(labels, list) and 1 <= len(labels) <= MOST_ACTIONS
            and all(isinstance(x, str) and 1 <= len(x) <= 64 and x.isprintable() and " ".join(x.split()) == x
                    for x in labels) and len(set(labels)) == len(labels)
            and isinstance(pages, list) and 1 <= len(pages) <= 40
            and all(set(p) == {"origin", "path"} and whole(p["origin"], 0, stage["count"] - 1)
                    and PATH.fullmatch(p["path"]) for p in pages))


def valid(plan, staged=False):
    limit, steps = plan["explore"]["limit"], plan["steps"]
    goal = steps[0] if len(steps) == 1 else {}
    names = [goal[key] for key in ("label", "id") if key in goal]
    return (not plan.get("guest") and (granted(plan) if staged else not plan.get("staging"))
            and re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+", plan["package"])
            and re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+", plan["activity"])
            and type(limit) is int and 1 <= limit <= MOST_ACTIONS
            and goal.get("action") == "visible" and len(names) == 1 and isinstance(names[0], str) and names[0].strip())


def explore(plan, d):
    try:
        # Either part of a staging grant selects that mode, which needs both.
        staged = plan.get("staging") is not None or bool({"mayTap", "pages"} & set(plan["explore"]))
        if not valid(plan, staged):
            raise Stop("blocked")
        (Staged if staged else Explorer)(plan, d).run(plan["activity"], plan["explore"]["limit"])
    except Stop as stop:
        d["report"](stopped=str(stop))
    except d.get("LaunchProblem", ()) as problem:
        d["report"](stopped=problem.code)
    except Exception:
        # Device output is private. Say only that exploration could not go on.
        d["report"](stopped="blocked")
    else:
        d["report"](found=True)
