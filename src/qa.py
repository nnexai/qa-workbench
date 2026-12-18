"""Synchronous QA actions for an isolated Python browser script."""
import json
import os

_reader = os.fdopen(int(os.environ.pop("QA_READ")), "r", encoding="utf-8")
_writer = os.fdopen(int(os.environ.pop("QA_WRITE")), "w", encoding="utf-8")


def action(op, **kwargs):
    # "from" is a Python keyword. Also accept it in dictionaries from JSON.
    if "from_" in kwargs and "from" not in kwargs:
        kwargs["from"] = kwargs.pop("from_")
    _writer.write(json.dumps(dict(op=op, **kwargs)) + "\n")
    _writer.flush()
    reply = json.loads(_reader.readline())
    if "error" in reply:
        raise RuntimeError(reply["error"])
    return reply["value"]


def __getattr__(name):
    if name.startswith("_"):
        raise AttributeError(name)
    return lambda **kwargs: action(name, **kwargs)
