"""implement_gate.py の判定のテスト（#327）。GitHub の API は偽の応答に替える。

CI の validate で `python3 -I -m unittest discover -s .github/scripts -p 'test_*.py'` として走る。
"""

import json
import unittest

import implement_gate as g

REPO = "o/r"
NUMBER = 5
BODY_OK = "## 概要\nx\n\n## 完了条件\n\n- [ ] A が通る\n- [x] B\n\n## 関連\n- 親"


class FakeGitHub:
    def __init__(self) -> None:
        self.issue = {
            "state": "open",
            "user": {"login": "gunji-m"},
            "labels": [{"name": "実装"}],
            "body": BODY_OK,
        }
        self.pulls: list[dict] = []
        self.in_progress = [{"number": NUMBER}]

    def __call__(self, *args: str) -> str:
        path = args[1]
        if path == f"repos/{REPO}/issues/{NUMBER}":
            return json.dumps(self.issue)
        if path.startswith(f"repos/{REPO}/pulls?"):
            return json.dumps(self.pulls if path.endswith("&page=1") else [])
        if path.startswith(f"repos/{REPO}/issues?"):
            # GitHub は符号化していない日本語のラベル名を URL に入れると拒むので、符号化を確かめる
            if "labels=%E5%AE%9F%E8%A3%85&" not in path:
                raise AssertionError(f"ラベル名が URL で符号化されていない：{path}")
            return json.dumps(self.in_progress if path.endswith("&page=1") else [])
        raise AssertionError(f"予想していない呼び出し：{path}")


class JudgeTest(unittest.TestCase):
    def setUp(self) -> None:
        self.fake = FakeGitHub()
        self.original = g.gh
        g.gh = self.fake

    def tearDown(self) -> None:
        g.gh = self.original

    def judge(self, sender: str = "gunji-m", sender_type: str = "User") -> str:
        return g.judge(REPO, NUMBER, sender, sender_type)[0]

    def test_runs_when_the_owner_adds_the_label_to_a_ready_issue(self) -> None:
        self.assertEqual(self.judge(), "run")

    def test_skips_when_someone_else_or_a_bot_adds_the_label(self) -> None:
        self.assertEqual(self.judge("someone", "User"), "skip")
        self.assertEqual(self.judge("sakuforge-impl[bot]", "Bot"), "skip")
        self.assertEqual(self.judge("gunji-m", "Bot"), "skip")

    def test_skips_a_pull_request(self) -> None:
        self.fake.issue["pull_request"] = {"url": "x"}
        self.assertEqual(self.judge(), "skip")

    def test_refuses_a_closed_issue(self) -> None:
        self.fake.issue["state"] = "closed"
        self.assertEqual(self.judge(), "refuse")

    def test_refuses_an_issue_written_by_someone_else(self) -> None:
        self.fake.issue["user"]["login"] = "someone"
        self.assertEqual(self.judge(), "refuse")

    def test_refuses_each_blocking_label(self) -> None:
        for name in g.BLOCKING_LABELS:
            with self.subTest(label=name):
                self.fake.issue["labels"] = [{"name": "実装"}, {"name": name}]
                self.assertEqual(self.judge(), "refuse")

    def test_refuses_an_issue_without_open_completion_conditions(self) -> None:
        for body in ["## 完了条件\n\n- [x] 済み\n\n## 関連", "## 概要\n- [ ] これは完了条件ではない\n", ""]:
            with self.subTest(body=body):
                self.fake.issue["body"] = body
                self.assertEqual(self.judge(), "refuse")

    def test_refuses_the_development_template_as_it_is(self) -> None:
        with open(".github/ISSUE_TEMPLATE/development.md", encoding="utf-8") as f:
            self.fake.issue["body"] = f.read()
        self.assertEqual(self.judge(), "refuse")

    def test_refuses_items_with_only_blanks_or_html_comments(self) -> None:
        bodies = [
            "## 完了条件\n\n- [ ]   \n\n## 関連",
            "## 完了条件\n\n- [ ]\n<!-- 次の行の文 -->\n",
            "## 完了条件\n\n- [ ] <!-- 同じ行のコメント -->\n- [ ]\n  <!-- 複数行の\nコメント -->\n",
        ]
        for body in bodies:
            with self.subTest(body=body):
                self.fake.issue["body"] = body
                self.assertEqual(self.judge(), "refuse")

    def test_runs_when_any_item_has_text(self) -> None:
        bodies = [
            "## 完了条件\n\n- [ ]\n<!-- c -->\n- [ ] 文がある\n",
            "## 概要\n`<!--`の中を読まない\n\n## 完了条件\n\n- [ ] 文がある\n",
        ]
        for body in bodies:
            with self.subTest(body=body):
                self.fake.issue["body"] = body
                self.assertEqual(self.judge(), "run")

    def test_refuses_when_an_open_pull_request_handles_the_issue(self) -> None:
        cases = [
            {"body": f"Closes #{NUMBER}", "head": {"ref": "x"}},
            {"body": f"fixes #{NUMBER}.", "head": {"ref": "x"}},
            {"body": f"Closes: #{NUMBER}", "head": {"ref": "x"}},
            {"body": "", "head": {"ref": f"chore/{NUMBER}-impl"}},
        ]
        for pr in cases:
            with self.subTest(pr=pr):
                self.fake.pulls = [{"number": 9, **pr}]
                self.assertEqual(self.judge(), "refuse")

    def test_ignores_pull_requests_for_other_issues(self) -> None:
        self.fake.pulls = [
            {"number": 9, "body": f"Closes #{NUMBER}0", "head": {"ref": f"chore/{NUMBER}0-x"}},
            {"number": 10, "body": f"Refs #{NUMBER}", "head": {"ref": "claude/x"}},
        ]
        self.assertEqual(self.judge(), "run")

    def test_allows_up_to_the_limit_and_refuses_beyond_it(self) -> None:
        others = [{"number": NUMBER + n} for n in range(1, g.MAX_IN_PROGRESS + 1)]
        # 対象のIssueは、ラベルが付いていてもいなくても1件と数える
        for own in ([{"number": NUMBER}], []):
            with self.subTest(own=own):
                self.fake.in_progress = own + others[:-1]
                self.assertEqual(self.judge(), "run")
                self.fake.in_progress = own + others
                self.assertEqual(self.judge(), "refuse")

    def test_does_not_count_pull_requests_toward_the_limit(self) -> None:
        self.fake.in_progress = [{"number": n, "pull_request": {}} for n in range(10)] + [{"number": NUMBER}]
        self.assertEqual(self.judge(), "run")


if __name__ == "__main__":
    unittest.main()
