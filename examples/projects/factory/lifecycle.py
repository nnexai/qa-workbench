"""Offline cross-checks of the Test workflow, from saved bytes to the Decision Desk."""
import csv
import hashlib
import io
import json
import os
from pathlib import Path

from factory import artifacts, decisions
from factory.test_investigation import RED
from factory.test_store import LedgerCase


OUT = Path(os.environ["QA_ARTIFACTS"])
ORIGINAL = b"date,hours\n2026-12-02,8\n2026-12-01,6\n"
CORRECTED = b"date,hours\n2026-12-01,7\n2026-12-02,8\n"


def agreement(hours):
    return dict(objective="Review the December export", decisions="Use the attached CSV.", criteria=[
        dict(text=f"The total is {hours} hours.", proof="Test"),
        dict(text="The earliest date comes first.", proof="Observation"),
    ])


def assessment(number, status, observation, file=""):
    return dict(number=number, status=status, observation=observation, file=file)


class ReportLifecycle(LedgerCase):
    # LedgerCase sets up throwaway Git repositories with no forge or tracker.
    # Work and review claims use separate test slots. No model or service runs.
    def start(self, name, spec):
        self.trace = []
        self.addCleanup(lambda: (OUT / f"lifecycle-{name}.json").write_text(
            json.dumps(dict(simulation=True, stages=self.trace), indent=2) + "\n", encoding="utf-8"))
        self.item = self.store.create("todo", "Review export", spec["objective"],
                                      kind="test", specification=spec)["id"]

    def desk(self, phase):
        packet = decisions.read(self.store, self.item)
        card = packet["item"]
        record = self.store.item(self.item)["specification"]
        agreement_id = record["current"]["message"]
        proof = record["proof"][-1] if card["assessments"] else None
        self.trace.append(dict(
            phase=phase, item=self.item, state=card["state"], workAttempt=packet["handoffAttempt"],
            agreement=agreement_id, reviewAttempt=proof["attempt"] if proof else None,
            criteria=card["criteria"], assessments=card["assessments"],
            openFindings=[f["title"] for f in card["openFindings"]],
            proposedTriage=[p["seq"] for p in card["proposals"] if p["kind"] == "triage"],
            files=[dict(name=f["name"], sha256=f["sha256"], source=f["source"],
                        role=g["role"], earlier=g["earlier"]) for g in packet["files"] for f in g["attachments"]],
        ))
        self.assertEqual(card["criteria"], record["current"]["criteria"])
        if proof:
            self.assertEqual(proof["message"], agreement_id)
            self.assertEqual(card["assessments"], proof["assessments"])
        self.assertIsNone(card["delivered"])
        self.assertFalse(card["followUps"])
        return card

    def handoff(self, name, data):
        claim = self.claim("writer")
        self.assertEqual(claim["id"], self.item)
        file = artifacts.put(self.state, name, data, source="file")
        self.assertTrue(self.store.finish(claim["token"], dict(
            status="passed", detail="The export is ready to check.", attachments=[file])))
        review = self.claim("reviewer")
        self.assertEqual((review["id"], review["step"]["id"]), (self.item, "review"))
        self.assertNotEqual(review["attempt"], claim["attempt"])
        return review

    def finish_review(self, review, checks, **extra):
        self.assertTrue(self.store.finish(review["token"], dict(
            status="passed", verdict=dict(status="passed", summary="Report reviewed."),
            assessments=checks, **extra)))
        return self.store.item(self.item)

    def inspect_csv(self, review, hours, save=None):
        # Obtain the actual, current handoff through the Desk and artifact store.
        # Neither the worker's claim nor an earlier same-named file is an answer.
        packet = decisions.read(self.store, self.item)
        current, = [g for g in packet["files"] if g["attempt"] == packet["handoffAttempt"]]
        file, = current["attachments"]
        entry = self.store.artifact(self.item, file["sha256"], "december.csv", attempt=review["attempt"])
        data = artifacts.read(self.state, entry)
        self.assertEqual(hashlib.sha256(data).hexdigest(), file["sha256"])
        if save:
            (OUT / save).write_bytes(data)
        rows = list(csv.DictReader(io.StringIO(data.decode("utf-8"))))
        self.assertEqual(len(rows), 2)
        total = sum(int(row["hours"]) for row in rows)
        dates = [row["date"] for row in rows]
        return [
            assessment(1, "met" if total == hours else "failed",
                       f"CSV sum test {'passed' if total == hours else 'failed'} with {total} hours."),
            assessment(2, "met" if dates == sorted(dates) else "failed", " then ".join(dates)),
        ]

    def test_only_the_omitted_criterion_returns_for_recheck(self):
        spec = agreement(14)
        spec["criteria"] += [
            dict(text="Compare the hosted export.", proof="Observation"),
            dict(text="Check the CSV header.", proof="Test"),
        ]
        self.start("gap", spec)
        review = self.handoff("december.csv", ORIGINAL)
        missing = assessment(3, "missing", "Offline. No hosted export was supplied.")
        initial = self.inspect_csv(review, 14, "reviewed.csv") + [missing]
        first = self.finish_review(review, initial)
        card = self.desk("One omission and one explicit gap")
        self.assertEqual((first["state"], first["attempts"][-1]["status"]), ("queued", "unproven"))
        self.assertEqual([a["status"] for a in card["assessments"]], ["met", "failed", "missing", "missing"])
        finding, = card["openFindings"]
        self.assertEqual(finding["title"], "Criterion 4 needs evidence")
        self.assertNotIn("accept", card["actions"])

        retry = self.handoff("december.csv", ORIGINAL)
        self.assertEqual([f["number"] for f in retry["findings"]], [finding["number"]])
        self.assertEqual(self.desk("Revised report awaiting fresh review")["assessments"], [])
        revised = self.inspect_csv(retry, 14, "reviewed.csv") + [missing]
        header = (OUT / "reviewed.csv").read_bytes().splitlines()[0]
        self.assertEqual(header, b"date,hours")
        revised.append(assessment(4, "met", "Header test passed with date,hours."))
        final = self.finish_review(retry, revised, rechecks=[
            dict(finding=finding["number"], fixed=True, note="Checked the header in the saved file.")])
        card = self.desk("Report complete, mismatch remains")
        self.assertEqual((card["state"], card["gate"]["mode"]), ("review", "person"))
        self.assertEqual(card["outcome"]["counts"], dict(met=2, failed=1, missing=1))
        self.assertEqual([(p["kind"], p["seq"]) for p in card["proposals"]], [("triage", 2)])
        self.assertEqual(card["openFindings"], [])
        self.assertEqual(final["findings"][0]["settledAttempt"], retry["attempt"])
        self.assertEqual(final["specification"]["proof"][0], first["specification"]["proof"][0])

    def test_new_agreement_replaces_the_desk_result_but_keeps_history(self):
        self.start("revision", agreement(14))
        review = self.handoff("december.csv", ORIGINAL)
        first = self.finish_review(review, self.inspect_csv(review, 14, "before.csv"))
        old, = first["specification"]["proof"]
        self.assertEqual(self.desk("Original export")["outcome"]["counts"], dict(met=1, failed=1))

        updated = self.store.action(self.item, "reply", first["version"], "Include the extra hour.",
                                    specification=agreement(15))
        with self.assertRaisesRegex(ValueError, "Item changed"):
            self.store.action(self.item, "reply", first["version"], "Stale edit", specification=agreement(14))
        card = self.desk("New agreement, no current assessment")
        self.assertEqual(card["criteria"], agreement(15)["criteria"])
        self.assertEqual((card["assessments"], card["proposals"]), ([], []))
        retry = self.handoff("december.csv", CORRECTED)
        final = self.finish_review(retry, self.inspect_csv(retry, 15, "after.csv"))
        prior, current = final["specification"]["proof"]
        self.assertEqual(prior, old)
        self.assertNotEqual(current["message"], old["message"])
        self.assertEqual(current["message"], updated["specification"]["current"]["message"])
        card = self.desk("Corrected export with the same filename")
        self.assertEqual(card["outcome"]["counts"], dict(met=2))
        self.assertEqual(card["assessments"], current["assessments"])
        self.assertFalse(card["proposals"])
        files = self.trace[-1]["files"]
        self.assertEqual({f["earlier"]: f["sha256"] for f in files}, {
            True: hashlib.sha256(ORIGINAL).hexdigest(), False: hashlib.sha256(CORRECTED).hexdigest()})

    def test_replay_cannot_reuse_a_reviewers_capture(self):
        self.start("replay", dict(objective="Check the red swatch", decisions="", criteria=[
            dict(text="The swatch is red.", proof="Screenshot")]))
        # Factory's 1-pixel fixture exercises capture provenance, not a real browser.
        review = self.handoff("red.png", RED)
        self.assertEqual(review["specification"]["captures"], [])
        shot = artifacts.put(self.state, "red.png", RED, source="capture")
        claim = assessment(1, "met", "The sample swatch is red.", "red.png")
        first = self.finish_review(review, [claim], attachments=[shot])
        original = self.desk("Reviewer supplied a capture")
        self.assertEqual(original["assessments"][0]["capture"]["attempt"], review["attempt"])
        self.assertEqual(original["assessments"][0]["status"], "met")

        checkpoint = self.store.replay(self.item, first["version"], boundary=review["attempt"])
        self.item = checkpoint["links"]["replays"][-1]["id"]
        retry = self.claim("reviewer")
        self.assertEqual(retry["id"], self.item)
        self.assertEqual(retry["specification"]["captures"], [])
        replay = self.finish_review(retry, [claim])
        card = self.desk("Repeat review has only a same-name, byte-identical worker file")
        file, = self.trace[-1]["files"]
        self.assertEqual((file["source"], file["sha256"]), ("file", shot["sha256"]))
        result, = card["assessments"]
        self.assertEqual(result["status"], "missing")
        self.assertNotIn("capture", result)
        self.assertEqual(replay["attempts"][-1]["status"], "unproven")
        self.assertEqual(self.store.item(first["id"])["specification"], first["specification"])
