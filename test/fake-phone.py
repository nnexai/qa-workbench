"""A list on a pretend phone, behind the real device script's adb calls.

Usage: fake-phone.py SCENARIO.json. The script's frames go to stdout and
every request that could change the phone goes to stderr. Time is simulated.
"""
import base64
import json
import runpy
import shlex
import sys
import types
from pathlib import Path

APP, OTHER = "org.example.list", "org.example.other"
CONTROLLER = "com.google.android.permissioncontroller"
scenario = json.loads(sys.argv[1])
device = runpy.run_path(str(Path(__file__).parents[1] / "src/android/device/check.py"))
g = device["run"].__globals__


class Phone:
    def __init__(self, rows=(), top=100, bottom=1100, height=90, id="items", kind="android.widget.ListView",
                 ways=("vertical", "down", "up"), size=(-1, -1), header=(), bars=(), lag=0, stuck=False, more=(),
                 more_after=0, popup=None, leaves=None, moves=0, vanish=None, offset=0, second=False, animate=False,
                 kill=None, pad=0, partial=0, side=False, load=0, show=True):
        self.__dict__.update(locals())
        self.rows, self.more = list(rows), list(more)
        self.clock = self.scrolls = self.reads = 0
        self.goal, self.opened, self.bottom_at = offset, "", None

    def sleep(self, seconds):
        self.clock += seconds

    # The furthest offset. More rows can arrive a moment after reaching it.
    def end(self):
        return max(0, len(self.rows) * self.height + self.pad - (self.bottom - self.top))

    def nodes(self):
        found, order = [], [0]

        def add(depth, bounds, text="", id="", **extra):
            order[0] += 1
            found.append(dict(n=order[0], depth=depth, pkg=APP, text=text, desc="", id=id and APP + ":id/" + id,
                              bounds=bounds, enabled=True, focused=False, editable=False, **extra))

        add(0, [0, 0, 540, 1140])
        if self.animate:
            add(1, [0, 40 + self.reads % 9, 540, 60 + self.reads % 9], "Spinner")
        for i, text in enumerate([*self.header, *([self.opened] if self.opened else [])]):
            add(1, [0, 40 + i * 20, 540, 60 + i * 20], text)
        if self.clock < self.load or self.vanish is not None and self.scrolls >= self.vanish:
            return found

        def area(name, kind, able, size):
            add(1, [0, self.top, 540, self.bottom], id=name, ways=able, rows=size[0], columns=size[1],
                **{"class": kind})

        if self.side:
            add(1, [0, 62, 540, 98], ways=["sideways", "down"], rows=-1, columns=-1,
                **{"class": "android.widget.HorizontalScrollView"})
            add(2, [0, 62, 200, 98], "Chip")
        able = [w for w in self.ways if w not in ("down", "up")
                or (w == "down" and self.goal < self.end()) or (w == "up" and self.goal > 0)]
        if self.end():
            area(self.id, self.kind, able, self.size)
        for i, row in enumerate(self.rows):
            y = self.top + i * self.height - self.offset
            if y + self.height > self.top and y < self.bottom:
                label, name = row if isinstance(row, list) else (row, "")
                add(2 if self.end() else 1, [20, max(y, self.top), 520, min(y + self.height, self.bottom)], label, name)
        if self.second:
            area("second", "android.widget.ScrollView", ["vertical", "down"], (-1, -1))
        return found

    def instrument(self, args):
        extra = {args[i + 1]: args[i + 2] for i, arg in enumerate(args) if arg == "-e"}
        fields = {}
        if "act" in extra:
            print(json.dumps(extra), file=sys.stderr, flush=True)
            fields["acted"] = self.act(extra)
        else:
            self.reads += 1
            # A smooth scroll is still moving during the first reads.
            step = self.goal - self.offset
            self.offset = self.goal if not self.lag or abs(step) < 40 else self.offset + int(step / (self.lag + 1))
            if self.more and self.goal >= self.end():
                self.bottom_at = self.clock if self.bottom_at is None else self.bottom_at
                if self.clock - self.bottom_at >= self.more_after:
                    self.rows, self.more = self.rows + self.more, []
            owner = APP
            if self.popup is not None and self.scrolls >= self.popup:
                owner = CONTROLLER
            if self.leaves is not None and self.scrolls >= self.leaves:
                owner = OTHER
            nodes = self.nodes()
            if owner != APP:
                nodes = [dict(node, pkg=owner) for node in nodes]
            fields = dict(owner=owner, nodes=json.dumps(nodes))
            if "covers" in extra:
                fields["covers"] = json.dumps(self.bars)
        lines = ["INSTRUMENTATION_STATUS: " + k + "=" + base64.b64encode(v.encode()).decode()
                 for k, v in fields.items()]
        if self.partial and "covers" in extra and self.reads % self.partial == 0:
            lines.append("INSTRUMENTATION_STATUS: partial=yes")
        return "\n".join([*lines, "INSTRUMENTATION_STATUS_CODE: 0", "INSTRUMENTATION_CODE: -1"])

    def act(self, extra):
        if self.moves:
            self.moves -= 1
            return "stale"
        node = next((n for n in self.nodes() if n["n"] == int(extra["node"])), None)
        if not node or extra["pkg"] != APP or " ".join(map(str, node["bounds"])) != extra["bounds"]:
            return "stale"
        if extra["act"] == "show":
            if not self.show or node["depth"] != 2:
                return "no"
            row = next(i for i, r in enumerate(self.rows) if node["text"] == (r[0] if isinstance(r, list) else r))
            above, below = row * self.height, (row + 1) * self.height - (self.bottom - self.top)
            self.offset = self.goal = min(max(self.goal, below), above)
            return "yes"
        if extra["act"] not in node["ways"]:
            return "stale"
        self.scrolls += 1
        if self.kill == self.scrolls:
            raise SystemExit(9)
        if not self.stuck:
            way = 1 if extra["act"] == "down" else -1
            self.goal = min(max(self.goal + way * (self.bottom - self.top - self.pad), 0), self.end())
        return "yes"

    def adb(self, *args, **_):
        if args[0] != "shell":
            raise AssertionError(args)
        command = shlex.split(args[1])
        if command[:2] == ["am", "instrument"]:
            return self.instrument(command)
        if command[0] == "pidof":
            return "100 101"
        if command[0] == "dumpsys":
            return "\n".join("* Hist  #%d: ActivityRecord{1 u0 %s/.Main t5}" % row for row in [(1, CONTROLLER), (0, APP)])
        if command[:2] == ["am", "start"]:
            return "Status: ok"
        if command[:2] == ["input", "tap"]:
            print(json.dumps(dict(tap=command[2:])), file=sys.stderr, flush=True)
            x, y = map(int, command[2:])
            if any(c[0] <= x < c[2] and c[1] <= y < c[3] for c in self.bars):
                raise AssertionError("Tapped a system bar")
            hit = [n for n in self.nodes() if n["depth"] == 2 and n["bounds"][1] <= y < n["bounds"][3]]
            self.opened = "Opened " + hit[0]["text"]
            return ""
        raise AssertionError(command)


phone = Phone(**scenario["phone"])
g.update(adb=phone.adb, snapshot=lambda: scenario.get("png", "proof"),
         time=types.SimpleNamespace(monotonic=lambda: phone.clock, sleep=phone.sleep))
device["run"](dict(package=APP, activity=APP + ".Main", steps=scenario["steps"]))
