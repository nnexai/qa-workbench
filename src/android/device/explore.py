"""Look for a route to one exact label or resource ID in an offline test app.

check.py loads this file and calls explore(plan, globals()). The result is only
a suggestion for a fresh replay, so every offered control follows the replay's
own rules: exactly one match, enabled, and a center that a tap would reach.

Frames: choices=[...] asks for one index on stdin, acted=INDEX confirms it,
and exactly one of found=True or stopped=CODE ends the run.
"""
import base64
import re
import sys
import unicodedata

MOST_CHOICES, MOST_ACTIONS = 18, 12
WIDTH, HEIGHT = 540, 1140
LETTER = "A-Za-z0-9À-ÖØ-öø-ž"
LABEL = re.compile("[" + LETTER + "][" + LETTER + " '’&,.!?()/+:%…-]{0,63}")
ID = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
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

    def find(self, d, package, goal, covers):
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
        asking = any(n.get("private") for n in self.nodes) or any(
            UNDOABLE.search(text) or "?" in text and risky(text)
            for n in self.nodes if not secret(n) for text in words(n))

        def reachable(node, control):
            left, top, right, bottom = node["bounds"]
            x, y = (left + right) // 2, (top + bottom) // 2
            return (0 <= left < right <= WIDTH and 0 <= top < bottom <= HEIGHT and contains(control, x, y)
                    and view.placement(node)[0]
                    and not any(contains(n, x, y) for n in solid if n["n"] not in paths[control["n"]]))

        found = {}
        for control, members in groups.values():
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

    def click(self, node):
        # The inspector checks the app, position and name again and clicks in
        # one go, so a window that opens now cannot receive a stray tap.
        name = "\n".join((node["id"], node["text"], node["desc"])).encode("utf-8", "replace")
        done = self.d["instrument"](
            ("acted",), "-e", "act", "click", "-e", "node", str(int(node["n"])), "-e", "pkg", self.package,
            "-e", "bounds", " ".join(str(int(edge)) for edge in node["bounds"]),
            "-e", "is", base64.b64encode(name).decode("ascii"))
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
        self.d["launch"](self.package, activity)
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


def valid(plan):
    limit, steps = plan["explore"]["limit"], plan["steps"]
    goal = steps[0] if len(steps) == 1 else {}
    names = [goal[key] for key in ("label", "id") if key in goal]
    return (not plan.get("guest") and not plan.get("staging")
            and re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+", plan["package"])
            and re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+", plan["activity"])
            and type(limit) is int and 1 <= limit <= MOST_ACTIONS
            and goal.get("action") == "visible" and len(names) == 1 and isinstance(names[0], str) and names[0].strip())


def explore(plan, d):
    try:
        if not valid(plan):
            raise Stop("blocked")
        Explorer(plan, d).run(plan["activity"], plan["explore"]["limit"])
    except Stop as stop:
        d["report"](stopped=str(stop))
    except Exception:
        # Device output is private. Say only that exploration could not go on.
        d["report"](stopped="blocked")
    else:
        d["report"](found=True)
