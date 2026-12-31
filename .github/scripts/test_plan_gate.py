"""plan_gate.pyの判定のテスト（#419）。GitHubのAPIは偽の応答に替える。"""

import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import plan_gate as g

REPO = "o/r"
NOW = datetime(2027, 1, 10, 12, tzinfo=timezone.utc)
BODY = "## 概要\nx\n\n## 範囲\n\n- やる：A\n\n## 完了条件\n\n- [ ] A が通る\n\n## 関連\n"
PLAN = """# 名前

## 目的

x

## 対象のIssue

1. #11（内容：{0}）
2. #12（内容：{0}）

## 触らない範囲

- なし

## 止まる条件

- なし
"""


def ago(**kwargs: int) -> str:
    return (NOW - timedelta(**kwargs)).isoformat().replace("+00:00", "Z")


def issue(*labels: str, **changes: object) -> dict:
    return {
        "state": "open",
        "state_reason": None,
        "user": {"login": "gunji-m"},
        "labels": [{"name": n} for n in labels],
        "body": BODY,
        **changes,
    }


def pull(number: int, branch: str, login: str = g.BOT, base: str = "main") -> dict:
    return {
        "number": number,
        "user": {"login": login},
        "body": "",
        "head": {"ref": branch, "sha": f"{number:040d}"},
        "base": {"ref": base},
        "mergeable_state": "blocked",
    }


class FakeGitHub:
    def __init__(self) -> None:
        self.issues = {7: issue(), 11: issue("次の作業"), 12: issue()}
        self.events: dict[int, list[dict]] = {}
        self.pulls: list[dict] = []
        self.gate: dict[int, list[dict]] = {}
        self.comments: dict[int, list[dict]] = {}
        self.writes: list[str] = []

    def __call__(self, *args: str) -> str:
        if "-X" in args:
            self.writes.append(" ".join(args[2:]))
            return "{}"
        path = args[1].removeprefix(f"repos/{REPO}/")
        first = path.endswith("&page=1") or "page=" not in path.replace("per_page=", "")
        parts = path.split("?")[0].split("/")
        if parts[0] == "issues" and len(parts) == 1:
            return json.dumps([])
        if parts[0] == "issues" and len(parts) == 2:
            return json.dumps(self.issues[int(parts[1])])
        if parts[0] == "issues":
            source = self.events if parts[2] == "events" else self.comments
            return json.dumps(source.get(int(parts[1]), []) if first else [])
        if parts[0] == "pulls" and len(parts) == 2:
            return json.dumps(next(p for p in self.pulls if p["number"] == int(parts[1])))
        if parts[0] == "pulls":
            return json.dumps(self.pulls if first else [])
        if parts[0] == "commits":
            return json.dumps({"check_runs": self.gate.get(int(parts[1]), [])})
        raise AssertionError(f"予想していない呼び出し：{path}")


class PlanTest(unittest.TestCase):
    def setUp(self) -> None:
        self.fake = FakeGitHub()
        patcher = mock.patch.object(g.ig, "gh", self.fake)
        patcher.start()
        self.addCleanup(patcher.stop)
        value = g.digest(BODY)
        self.plan = {"number": 7, "file": "docs/plans/7-x.md", "items": [(11, value), (12, value)]}

    def decide(self, *plans: dict) -> tuple[dict, list[dict]]:
        return g.decide(REPO, list(plans) or [self.plan], NOW)

    def action(self) -> str:
        return self.decide()[0]["action"]

    def label(self, number: int, name: str, at: str) -> None:
        self.fake.events[number] = [{"event": "labeled", "label": {"name": name}, "created_at": at}]

    def test_starts_the_first_open_issue(self) -> None:
        start = {"action": "start", "issue": 11, "plan": "docs/plans/7-x.md"}
        self.assertEqual(self.decide(), (start, []))

    def test_goes_to_the_next_issue_after_the_first_is_completed(self) -> None:
        self.fake.issues[11] = issue(state="closed", state_reason="completed")
        self.assertEqual(self.decide()[0]["issue"], 12)

    def test_stops_when_a_closed_issue_still_has_an_open_pr(self) -> None:
        self.fake.issues[11] = issue(state="closed", state_reason="completed")
        self.fake.pulls = [pull(20, "docs/11-x")]
        self.fake.gate[20] = [{"id": 1, "conclusion": "success"}]
        step, notices = self.decide()
        self.assertEqual((step["action"], len(notices)), ("stop", 1))
        self.assertIn("#20", step["reason"])

    def test_does_nothing_without_a_plan(self) -> None:
        self.assertEqual(g.decide(REPO, [], NOW), ({"action": "wait"}, []))

    def test_ignores_a_plan_whose_issue_is_closed_or_not_by_the_owner(self) -> None:
        for change in ({"state": "closed"}, {"user": {"login": "someone"}}):
            with self.subTest(change=change):
                self.fake.issues[7] = issue(**change)
                self.assertEqual(self.decide(), ({"action": "wait"}, []))

    def test_finds_the_active_plan_of_an_issue(self) -> None:
        self.assertEqual(g.plan_for(REPO, [self.plan], 12), "docs/plans/7-x.md")
        self.assertIsNone(g.plan_for(REPO, [self.plan], 13))
        self.assertIsNone(g.plan_for(REPO, [], 12))
        for change in ({"state": "closed"}, {"user": {"login": "someone"}}):
            with self.subTest(change=change):
                self.fake.issues[7] = issue(**change)
                self.assertIsNone(g.plan_for(REPO, [self.plan], 12))

    def test_uses_the_active_plan_when_an_older_one_is_closed(self) -> None:
        newer = {**self.plan, "number": 8, "file": "docs/plans/8-y.md"}
        self.fake.issues[8] = issue()
        self.fake.issues[7] = issue(state="closed")
        self.assertEqual(g.plan_for(REPO, [self.plan, newer], 12), "docs/plans/8-y.md")

    def test_stops_without_skipping(self) -> None:
        cases = {
            "完了ではない": issue(state="closed", state_reason="not_planned"),
            "開発者の対応": issue("作業：本人"),
            "承認したときの内容と違います": issue(body=BODY.replace("やる：A", "やる：B")),
            "保留": issue("保留"),
            "本人が書いた Issue ではない": issue(user={"login": "someone"}),
        }
        for reason, value in cases.items():
            with self.subTest(reason=reason):
                self.fake.issues[11] = value
                step, notices = self.decide()
                self.assertEqual(step["action"], "stop")
                self.assertIn(reason, step["reason"])
                self.assertEqual([n["number"] for n in notices], [7])

    def test_stops_when_the_completion_conditions_changed(self) -> None:
        self.fake.issues[11] = issue(body=BODY.replace("A が通る", "B が通る"))
        self.assertEqual(self.action(), "stop")

    def test_waits_while_the_issue_has_an_open_pr(self) -> None:
        self.fake.pulls = [pull(20, "docs/11-x")]
        self.assertEqual(self.decide(), ({"action": "wait"}, []))

    def test_stops_when_the_bot_pr_needs_main(self) -> None:
        self.fake.pulls = [pull(20, "docs/11-x")]
        for state in ("behind", "dirty"):
            self.fake.pulls[0]["mergeable_state"] = state
            self.assertEqual(self.action(), "stop")
        self.fake.pulls[0]["user"]["login"] = "gunji-m"
        self.assertEqual(self.action(), "wait")

    def test_waits_then_stops_when_no_pr_appears(self) -> None:
        self.fake.issues[11] = issue("実装")
        self.label(11, "実装", ago(minutes=119))
        self.assertEqual(self.action(), "wait")
        self.label(11, "実装", ago(minutes=121))
        self.assertIn("PRがありません", self.decide()[0]["reason"])

    def test_waits_while_another_pr_needs_approval(self) -> None:
        self.fake.pulls = [pull(20, "docs/99-x", "gunji-m")]
        self.assertEqual(self.decide(), ({"action": "wait"}, []))
        self.fake.gate[20] = [{"id": 1, "conclusion": "success"}, {"id": 2, "conclusion": "failure"}]
        self.assertEqual(self.action(), "wait")
        self.fake.gate[20] = [{"id": 1, "conclusion": "failure"}, {"id": 2, "conclusion": "success"}]
        self.assertEqual(self.action(), "start")

    def test_prs_from_others_do_not_hold_the_plan(self) -> None:
        self.fake.pulls = [pull(20, "docs/99-x", "someone"), pull(21, "docs/98-x", base="other")]
        self.assertEqual(self.action(), "start")
        # 対象のIssueを扱うと書かれたPRが、ほかの人から出たときは、黙って待たずに知らせる
        self.fake.pulls = [pull(20, "docs/11-x", "someone")]
        self.assertEqual(self.action(), "stop")

    def test_finishes_and_moves_to_the_next_plan(self) -> None:
        for number in (11, 12):
            self.fake.issues[number] = issue(state="closed", state_reason="completed")
        step, notices = self.decide()
        self.assertEqual((step["action"], notices[0]["action"]), ("wait", "done"))
        self.fake.issues.update({8: issue(), 13: issue()})
        second = {"number": 8, "file": "docs/plans/8-y.md", "items": [(13, g.digest(BODY))]}
        self.assertEqual(self.decide(self.plan, second)[0]["issue"], 13)

    def test_a_stopped_plan_holds_the_later_plans(self) -> None:
        self.fake.issues.update({8: issue(), 13: issue(), 11: issue("保留")})
        second = {"number": 8, "file": "docs/plans/8-y.md", "items": [(13, g.digest(BODY))]}
        self.assertEqual(self.decide(self.plan, second)[0]["action"], "stop")

    def test_notifies_once_for_the_same_reason(self) -> None:
        self.fake.issues[11] = issue("作業：本人")
        self.label(11, "作業：本人", ago(hours=3))
        notice = self.decide()[1][0]
        self.assertTrue(g.notify(REPO, notice))
        body = self.fake.writes[-1].split("body=", 1)[1]
        self.fake.comments[7] = [{"user": {"login": "someone"}, "body": body}]
        self.assertTrue(g.notify(REPO, notice))
        self.fake.comments[7] = [{"user": {"login": g.RECORDER}, "body": body}]
        self.assertFalse(g.notify(REPO, notice))
        # 対応した後に、もう一度止まったときは知らせる
        self.label(11, "作業：本人", ago(hours=1))
        self.assertTrue(g.notify(REPO, self.decide()[1][0]))

    def test_confirm_accepts_only_the_next_issue(self) -> None:
        self.assertEqual(g.confirm(REPO, [self.plan], 12, NOW), {"result": "none"})
        self.assertEqual(self.fake.writes, [])
        found = g.confirm(REPO, [self.plan], 11, NOW)
        self.assertEqual(found, {"result": "run", "issue": 11, "plan": "docs/plans/7-x.md"})
        self.assertIn("labels[]=実装", self.fake.writes[0])
        self.assertIn("DELETE", self.fake.writes[1])

    def test_confirm_does_not_start_twice(self) -> None:
        self.fake.issues[11] = issue("実装")
        self.label(11, "実装", ago(minutes=1))
        self.assertEqual(g.confirm(REPO, [self.plan], 11, NOW), {"result": "none"})


class DigestTest(unittest.TestCase):
    def test_ignores_checks_line_endings_and_other_sections(self) -> None:
        same = BODY.replace("- [ ]", "- [x]").replace("\n", " \r\n").replace("概要 \r\nx", "概要 \r\ny")
        self.assertEqual(g.digest(same), g.digest(BODY))

    def test_needs_both_sections(self) -> None:
        self.assertIsNone(g.digest(BODY.replace("## 範囲", "## ほか")))
        self.assertIsNone(g.digest("## 範囲\n\n## 完了条件\n- [ ] A"))


class PlanFileTest(unittest.TestCase):
    def parse(self, text: str, name: str = "7-x.md") -> dict:
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / name).write_text(text, encoding="utf-8")
            return g.load_plans(Path(folder))[0]

    def test_reads_the_issues_in_order(self) -> None:
        text = PLAN.format("a" * 12)
        self.assertEqual(self.parse(text)["items"], [(11, "a" * 12), (12, "a" * 12)])

    def test_rejects_a_broken_plan(self) -> None:
        good = PLAN.format("a" * 12)
        broken = {
            "見出し": good.replace("## 触らない範囲", "## ほか"),
            "値がない": good.replace(f"（内容：{'a' * 12}）", "", 1),
            "同じ番号": good.replace("#12", "#11"),
            "対象がない": "\n".join(line for line in good.split("\n") if "#1" not in line),
        }
        for name, text in broken.items():
            with self.subTest(name=name), self.assertRaises(g.PlanError):
                self.parse(text)
        with self.assertRaises(g.PlanError):
            self.parse(good, "plan.md")

    def test_plans_in_this_repository_are_valid(self) -> None:
        g.load_plans(Path(__file__).resolve().parents[2] / "docs" / "plans")


if __name__ == "__main__":
    unittest.main()
