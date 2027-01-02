"""repair_gate.pyの判定のテスト（#419）。GitHubのAPIは偽の応答に替える。"""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from urllib.parse import unquote

import repair_gate as g

REPO = "o/r"
BRANCH = "docs/7-x"
SHA = "a" * 40
BOT_USER = {"login": g.BOT, "type": "Bot"}


def run(name: str, conclusion: str | None, id_: int = 1, slug: str = "github-actions") -> dict:
    status = "completed" if conclusion else "in_progress"
    return {"id": id_, "name": name, "status": status, "conclusion": conclusion, "app": {"slug": slug}}


def attempt(sha: str, login: str = g.RECORDER) -> dict:
    return {"user": {"login": login}, "body": f"<!-- repair-attempt {sha} -->\n修正します"}


class FakeGitHub:
    def __init__(self) -> None:
        self.pr = {
            "number": 9,
            "state": "open",
            "user": dict(BOT_USER),
            "head": {"ref": BRANCH, "sha": SHA, "repo": {"full_name": REPO}},
            "base": {"ref": "main"},
        }
        self.runs = [run("validate", "failure"), run("claude-review", "success")]
        self.comments: dict[int, list[dict]] = {9: [], 7: []}
        self.labels = ["作業中", "作業：クラウド", "実装", "分野：配備・CI"]
        self.writes: list[tuple[str, ...]] = []
        self.head = "docs%2F7-x"

    def __call__(self, *args: str) -> str:
        if "-X" in args:
            self.writes.append(args)
            return "{}"
        path = args[1]
        if path.startswith(f"repos/{REPO}/pulls?state=open&head=o:main&"):
            return "[]"
        first = path.endswith("&page=1")
        if path == f"repos/{REPO}/pulls/9":
            return json.dumps(self.pr)
        if path == f"repos/{REPO}/issues/7":
            return json.dumps({"labels": [{"name": n} for n in self.labels]})
        if path.startswith(f"repos/{REPO}/pulls?state=open&head=o:{self.head}&"):
            return json.dumps([self.pr] if first else [])
        if path.startswith(f"repos/{REPO}/commits/{SHA}/check-runs?"):
            return json.dumps({"check_runs": self.runs if first else []})
        for number, items in self.comments.items():
            if path.startswith(f"repos/{REPO}/issues/{number}/comments?"):
                page = int(path.rsplit("=", 1)[1])
                return json.dumps(items[(page - 1) * 100 : page * 100])
        raise AssertionError(f"予想していない呼び出し：{path}")


class RepairTest(unittest.TestCase):
    def setUp(self) -> None:
        self.fake = FakeGitHub()
        self.original = g.gh
        g.gh = self.fake

    def tearDown(self) -> None:
        g.gh = self.original

    def judge(self, branch: str = BRANCH) -> str:
        return g.judge(REPO, branch, SHA)["result"]

    def test_repairs_a_failed_pr_from_the_implementer(self) -> None:
        self.assertEqual(
            g.judge(REPO, BRANCH, SHA),
            {"result": "run", "attempt": 1, "pr": 9, "issue": 7, "failed": "validate"},
        )

    def test_repairs_when_only_the_review_failed(self) -> None:
        self.fake.runs = [run("validate", "success"), run("claude-review", "failure")]
        self.assertEqual(g.judge(REPO, BRANCH, SHA)["failed"], "claude-review")

    def test_ignores_prs_that_are_not_from_the_implementer(self) -> None:
        for change in (
            {"user": {"login": "gunji-m", "type": "User"}},
            {"user": {"login": g.BOT, "type": "User"}},
            {"user": {"login": "other[bot]", "type": "Bot"}},
            {"base": {"ref": "other"}},
            {"head": {"ref": BRANCH, "sha": SHA, "repo": {"full_name": "x/r"}}},
            {"head": {"ref": BRANCH, "sha": SHA, "repo": None}},
        ):
            with self.subTest(change=change):
                self.fake = g.gh = FakeGitHub()
                self.fake.pr.update(change)
                self.assertEqual(self.judge(), "none")

    def test_ignores_a_branch_without_an_issue_number(self) -> None:
        self.assertEqual(self.judge("main"), "none")

    def numberless(self, body: str | None) -> None:
        self.fake.head = "feat%2F11"
        self.fake.pr["head"]["ref"] = "feat/11"
        self.fake.pr["body"] = body
        self.fake.comments[9] = []

    def test_reads_the_issue_from_the_body_when_the_branch_has_no_number(self) -> None:
        bodies = [
            "概要\n\nCloses #11\n",
            "例：`Closes #12`\n<!-- Closes #13 -->\n\nCloses #11\n",
        ]
        for body in bodies:
            with self.subTest(body=body):
                self.numberless(body)
                self.assertEqual(
                    g.judge(REPO, "feat/11", SHA),
                    {"result": "run", "attempt": 1, "pr": 9, "issue": 11, "failed": "validate"},
                )

    def test_tells_the_pr_once_when_the_issue_is_not_decided(self) -> None:
        for body in (None, "Closes #<番号>", "Closes #1\nCloses #2", "例：`Closes #12`"):
            with self.subTest(body=body):
                self.numberless(body)
                self.fake.writes.clear()
                self.assertEqual(self.judge("feat/11"), "none")
                self.assertEqual(len(self.fake.writes), 1)
                self.assertIn(f"repos/{REPO}/issues/9/comments", " ".join(self.fake.writes[0]))
                sent = self.fake.writes[0][-1].removeprefix("body=")
                self.fake.comments[9] = [{"user": {"login": g.RECORDER}, "body": sent}]
                self.assertEqual(self.judge("feat/11"), "none")
                self.assertEqual(len(self.fake.writes), 1)

    def test_ignores_an_old_commit(self) -> None:
        self.fake.pr["head"]["sha"] = "b" * 40
        self.assertEqual(self.judge(), "none")

    def test_waits_until_every_required_check_finishes(self) -> None:
        self.fake.runs = [run("validate", "failure"), run("claude-review", None)]
        self.assertEqual(self.judge(), "none")
        self.fake.runs = [run("validate", "failure")]
        self.assertEqual(self.judge(), "none")

    def test_does_nothing_when_the_required_checks_passed(self) -> None:
        self.fake.runs = [
            run("validate", "success"),
            run("claude-review", "success"),
            run("approval-gate", "failure"),
        ]
        self.assertEqual(self.judge(), "none")

    def test_uses_the_newest_run_and_ignores_other_apps(self) -> None:
        self.fake.runs = [
            run("validate", "success", 2),
            run("validate", "failure", 1),
            run("claude-review", "success"),
            run("claude-review", "failure", 9, "other"),
        ]
        self.assertEqual(self.judge(), "none")

    def test_does_not_repair_the_same_commit_twice(self) -> None:
        self.fake.comments[9] = [attempt(SHA)]
        self.assertEqual(self.judge(), "none")

    def test_stops_after_two_repairs(self) -> None:
        self.fake.comments[9] = [attempt("b" * 40)]
        self.assertEqual(g.judge(REPO, BRANCH, SHA)["attempt"], 2)
        self.fake.comments[9].append(attempt("c" * 40))
        self.assertEqual(self.judge(), "stop")

    def test_counts_only_its_own_records_and_reads_every_page(self) -> None:
        self.fake.comments[9] = [attempt("b" * 40, g.BOT), attempt("c" * 40, "someone")]
        self.assertEqual(g.judge(REPO, BRANCH, SHA)["attempt"], 1)
        other = {"user": {"login": "someone"}, "body": None}
        self.fake.comments[9] = [other] * 100 + [attempt("b" * 40), attempt("c" * 40)]
        self.assertEqual(self.judge(), "stop")

    def test_the_record_is_counted_next_time(self) -> None:
        g.record_attempt(REPO, g.judge(REPO, BRANCH, SHA), SHA)
        body = self.fake.writes[0][-1].removeprefix("body=")
        self.assertEqual(g.ATTEMPT.findall(body), [SHA])

    def run_judge(self, plan: str | None) -> str:
        """judgeを最後まで動かし、GITHUB_OUTPUTに書かれた内容を返す。"""
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "output"
            env = {"REPO": REPO, "HEAD_BRANCH": BRANCH, "HEAD_SHA": SHA, "GITHUB_OUTPUT": str(output)}
            with (
                mock.patch.dict(os.environ, env),
                mock.patch.object(g.sys, "argv", ["repair_gate.py", "judge"]),
                mock.patch.object(g.plan_gate, "load_plans", return_value=[]),
                mock.patch.object(g.plan_gate, "plan_for", return_value=plan) as plan_for,
            ):
                g.main()
            self.assertEqual([call.args[2] for call in plan_for.call_args_list], [7])
            return output.read_text(encoding="utf-8")

    def test_passes_the_plan_of_the_issue(self) -> None:
        self.assertIn("\nplan=docs/plans/4-x.md\n", self.run_judge("docs/plans/4-x.md"))

    def test_repairs_without_a_plan_as_before(self) -> None:
        output = self.run_judge(None)
        self.assertIn("result=run\n", output)
        self.assertIn("\nplan=\n", output)

    def report(self, result: str = "stop") -> bool:
        return g.report(REPO, result, 9, 7, SHA)

    def test_stopping_hands_the_issue_to_the_owner(self) -> None:
        self.assertTrue(self.report())
        calls = [" ".join(w) for w in self.fake.writes]
        self.assertIn("labels[]=作業：本人", calls[0])
        removed = {unquote(c.rsplit("/", 1)[1]) for c in calls if "DELETE" in c}
        self.assertEqual(removed, {"作業中", "作業：クラウド", "実装"})
        self.assertIn(f"repos/{REPO}/issues/7/comments", calls[-1])
        self.assertIn("2回行いました", calls[-1])

    def test_stops_when_the_repair_made_no_commit(self) -> None:
        self.assertTrue(self.report("run"))
        self.assertIn("新しいcommitを作れませんでした", self.fake.writes[-1][-1])

    def test_does_not_stop_after_a_new_commit_or_a_closed_pr(self) -> None:
        self.fake.pr["head"]["sha"] = "b" * 40
        self.assertFalse(self.report("run"))
        self.fake.pr["head"]["sha"] = SHA
        self.fake.pr["state"] = "closed"
        self.assertFalse(self.report("run"))
        self.assertEqual(self.fake.writes, [])

    def test_tells_the_owner_only_once(self) -> None:
        self.report()
        body = self.fake.writes[-1][-1].removeprefix("body=")
        self.fake.comments[7] = [{"user": {"login": g.RECORDER}, "body": body}]
        self.fake.writes.clear()
        self.assertFalse(self.report())
        self.assertEqual(self.fake.writes, [])

    def test_skips_labels_that_are_already_gone(self) -> None:
        self.fake.labels = []
        self.report()
        self.assertFalse(any("DELETE" in w for w in self.fake.writes))


if __name__ == "__main__":
    unittest.main()
