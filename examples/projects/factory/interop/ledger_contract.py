"""Test fixture for work-interop-reply.test.ts, run inside its private namespace."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import unittest

from factory import artifacts, decisions, specifications, submit
from factory.test_store import LedgerCase


class ReplyContract(LedgerCase):
    def test_external_note_is_evidence_for_a_separate_review(self):
        # LedgerCase creates disposable repositories and detaches the forge and tracker.
        root = self.root / "todo"
        shutil.copytree(root, Path("/exchange/project"))
        spec = dict(
            objective="Check the release marker in file.txt.",
            decisions="Use the committed file. Leave the browser check open if there is no capture.",
            criteria=[
                dict(text="The release marker occupies one line.", proof="Test"),
                dict(text="The release marker reads ready.", proof="Test"),
                dict(text="Show the marker in the browser.", proof="Screenshot", observer="browser"),
            ],
        )
        item = self.store.create("todo", "Check release", spec["objective"], kind="test", specification=spec)
        writer = self.claim("writer")
        self.assertEqual(writer["id"], item["id"])
        print(json.dumps(self.store.item(item["id"])), flush=True)

        # Only the single text attachment crosses the boundary. Exercise
        # the checkout importer's real filename, caption and content checks.
        reply = json.loads(input())
        name, data = "qa-workbench.txt", reply["text"].encode("utf-8")
        self.assertEqual(hashlib.sha256(data).hexdigest(), reply["sha256"])
        (root / name).write_bytes(data)
        (label, body, caption), = submit._evidence(root, [(name, reply["caption"])])
        entry = artifacts.put(self.state, label, body, caption=caption, source="file")
        self.assertTrue(self.store.finish(writer["token"], dict(
            status="passed", detail="Local measurements attached for independent review.", attachments=[entry])))
        packet = decisions.read(self.store, item["id"])
        self.assertEqual(packet["handoffAttempt"], writer["attempt"])
        self.assertEqual(packet["item"]["assessments"], [])
        self.assertNotIn("accept", packet["item"]["actions"])

        reviewer = self.claim("reviewer")
        self.assertNotEqual(writer["attempt"], reviewer["attempt"])
        self.assertEqual(reviewer["specification"]["captures"], [])
        self.assertTrue(specifications.proof_issue(
            dict(status="met", file=name), spec["criteria"][2], [], observers={}))
        file, = packet["files"][0]["attachments"]
        record = self.store.artifact(item["id"], file["sha256"], name, attempt=reviewer["attempt"])
        self.assertEqual(artifacts.read(self.state, record), data)

        # Derive the fixture review from Git, independently of the note.
        marker = subprocess.check_output(
            ["git", "-C", root, "show", reviewer["base"] + ":file.txt"], text=True)
        self.assertEqual(marker.splitlines(), ["base"])
        self.assertNotEqual(marker.strip(), "ready")
        self.assertTrue(self.store.finish(reviewer["token"], dict(
            status="passed", verdict=dict(status="passed", summary="Report checked independently."),
            assessments=[
                dict(number=1, status="met", observation="git show HEAD:file.txt passed the one-line test.", file=""),
                dict(number=2, status="failed", observation="Expected ready. git show HEAD:file.txt reads base.", file=""),
                dict(number=3, status="missing", observation="No browser capture supplied.", file=""),
            ])))
        card = decisions.read(self.store, item["id"])["item"]
        self.assertEqual(card["outcome"]["counts"], dict(met=1, failed=1, missing=1))
        self.assertEqual((card["state"], card["gate"]["mode"], card["delivered"]), ("review", "person", None))

        # A new human message alone invalidates prior proof, even with the
        # same criteria and commit. Retain the old assessment in history.
        version = self.store.item(item["id"])["version"]
        updated = self.store.action(item["id"], "reply", version, "Check once more.", specification=spec)
        self.assertEqual(decisions.read(self.store, item["id"])["item"]["assessments"], [])
        self.assertEqual(updated["specification"]["proof"][0]["attempt"], reviewer["attempt"])
        print(json.dumps(self.store.item(item["id"])), flush=True)


if __name__ == "__main__":
    unittest.main()
