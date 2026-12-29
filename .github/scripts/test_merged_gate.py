"""merged_gate.pyの判定のテスト（#419）。GitHubのAPIは偽の応答に替える。"""

import json
import os
import unittest
from unittest import mock

import merged_gate as g

REPO = "o/r"
BRANCH = "test/7-x"
SHA = "a" * 40


class FakeGitHub:
    def __init__(self) -> None:
        self.pr = {
            "number": 9,
            "state": "open",
            "merged_at": None,
            "user": {"login": "sakuforge-impl[bot]"},
            "head": {"ref": BRANCH, "sha": SHA, "repo": {"full_name": REPO}},
            "base": {"ref": "main"},
        }
        self.checks: dict[str, list[tuple[int, str | None]]] = {name: [(1, "success")] for name in g.REQUIRED}
        self.slug = "github-actions"
        self.writes: list[tuple[str, ...]] = []

    def merge(self) -> None:
        self.pr.update(state="closed", merged_at="2026-12-29T00:00:00Z")

    def __call__(self, *args: str) -> str:
        if "-X" in args:
            self.writes.append(args)
            return ""
        path = args[1]
        if path == f"repos/{REPO}/pulls/9":
            return json.dumps(self.pr)
        if path.startswith(f"repos/{REPO}/pulls?state=all&head=o:test%2F7-x&"):
            return json.dumps([self.pr])
        for name, runs in self.checks.items():
            if path.startswith(f"repos/{REPO}/commits/{SHA}/check-runs?check_name={name}&filter=all"):
                found = [{"id": i, "conclusion": c, "app": {"slug": self.slug}} for i, c in runs]
                return json.dumps({"check_runs": found})
        raise AssertionError(f"予想していない呼び出し：{path}")


class MergedGateTest(unittest.TestCase):
    def setUp(self) -> None:
        self.fake = FakeGitHub()
        self.sleeps = 0
        patcher = mock.patch.object(g.ig, "gh", self.fake)
        patcher.start()
        self.addCleanup(patcher.stop)

    def wait(self, merge_after: int | None = None) -> str:
        def sleep(_: float) -> None:
            self.sleeps += 1
            if self.sleeps == merge_after:
                self.fake.merge()

        return g.wait_for_merge(REPO, BRANCH, SHA, sleep)

    def test_already_merged(self) -> None:
        self.fake.merge()
        self.assertEqual(self.wait(), "merged")
        self.assertEqual(self.sleeps, 0)

    def test_waits_until_merged(self) -> None:
        self.assertEqual(self.wait(merge_after=3), "merged")
        self.assertEqual(self.sleeps, 3)

    def test_gives_up_when_not_merged(self) -> None:
        self.assertNotEqual(self.wait(), "merged")
        self.assertEqual(self.sleeps, g.TRIES)

    def test_does_not_wait_for_unfinished_or_failed_checks(self) -> None:
        for runs in ([], [(1, None)], [(1, "failure")], [(1, "success"), (2, "failure")]):
            for name in g.REQUIRED:
                with self.subTest(name=name, runs=runs):
                    self.fake.checks = {n: [(1, "success")] for n in g.REQUIRED} | {name: runs}
                    self.assertNotEqual(self.wait(merge_after=1), "merged")
                    self.assertEqual(self.sleeps, 0)

    def test_uses_the_latest_check(self) -> None:
        self.fake.checks["approval-gate"] = [(2, "success"), (1, "failure")]
        self.assertEqual(self.wait(merge_after=1), "merged")

    def test_ignores_checks_from_other_apps(self) -> None:
        self.fake.slug = "other"
        self.assertNotEqual(self.wait(merge_after=1), "merged")

    def test_ignores_other_prs(self) -> None:
        self.fake.merge()
        original = json.dumps(self.fake.pr)
        for change in (
            {"user": {"login": "dependabot[bot]"}},
            {"base": {"ref": "other"}},
            {"head": {"ref": BRANCH, "sha": "b" * 40, "repo": {"full_name": REPO}}},
            {"head": {"ref": BRANCH, "sha": SHA, "repo": {"full_name": "x/r"}}},
            {"head": {"ref": BRANCH, "sha": SHA, "repo": None}},
            {"merged_at": None},
        ):
            with self.subTest(change=change):
                self.fake.pr = json.loads(original) | change
                self.assertNotEqual(self.wait(), "merged")

    def test_stops_when_updated_while_waiting(self) -> None:
        listed = json.loads(json.dumps(self.fake.pr))
        self.fake.pr["head"]["sha"] = "b" * 40
        with mock.patch.object(g, "find_pr", return_value=listed):
            self.assertNotEqual(self.wait(merge_after=1), "merged")
        self.assertEqual(self.sleeps, 0)

    def test_starts_cleanup_only_when_merged(self) -> None:
        env = {"REPO": REPO, "HEAD_BRANCH": BRANCH, "HEAD_SHA": SHA}
        with mock.patch.dict(os.environ, env), mock.patch.object(g, "TRIES", 0), mock.patch("builtins.print"):
            g.main()
            self.assertEqual(self.fake.writes, [])
            self.fake.merge()
            g.main()
        self.assertEqual(len(self.fake.writes), 1)
        self.assertIn(f"repos/{REPO}/actions/workflows/cleanup.yml/dispatches", self.fake.writes[0])


if __name__ == "__main__":
    unittest.main()
