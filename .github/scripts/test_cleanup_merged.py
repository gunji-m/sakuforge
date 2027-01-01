"""cleanup_merged.py のテスト（#334）。GitHub の API は偽の応答に替える。"""

import json
import unittest
from datetime import datetime, timezone

from urllib.parse import parse_qs, unquote

import cleanup_merged as c

REPO = "o/r"
NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)


def pr(number: int, ref: str, sha: str, *, author: str = "gunji-m", merged: bool = True,
       body: str = "", head_repo: str | None = REPO, merged_at: str = "2026-12-19T00:00:00Z",
       base: str = "main") -> dict:
    return {
        "number": number,
        "user": {"login": author},
        "merged_at": merged_at if merged else None,
        "updated_at": merged_at,
        "merge_commit_sha": "abcdef1234",
        "body": body,
        "head": {"ref": ref, "sha": sha, "repo": {"full_name": head_repo} if head_repo else None},
        "base": {"ref": base},
    }


class FakeGitHub:
    def __init__(self) -> None:
        self.closed_prs: list[dict] = []
        self.open_prs: list[dict] = []
        self.refs: dict[str, str] = {}
        self.issues: dict[int, dict] = {}
        self.issue_events: dict[int, list[dict]] = {}
        self.closed_by_label: dict[str, list[dict]] = {}
        self.calls: list[tuple[str, ...]] = []

    def __call__(self, *args: str) -> str:
        self.calls.append(args)
        if args[1] == "-X":
            return "{}"
        path = args[1]
        if len(args) > 2:  # comment POST
            return "{}"
        if path == f"repos/{REPO}":
            return json.dumps({"default_branch": "main"})
        if path.startswith(f"repos/{REPO}/pulls?state=closed"):
            return json.dumps(self.closed_prs if path.endswith("page=1") else [])
        if path.startswith(f"repos/{REPO}/pulls?state=open"):
            query = parse_qs(path.split("?", 1)[1])
            per_page = int(query.get("per_page", ["30"])[0])
            start = (int(query.get("page", ["1"])[0]) - 1) * per_page
            return json.dumps(self.open_prs[start:start + per_page])
        if path.startswith(f"repos/{REPO}/git/ref/heads/"):
            ref = path.removeprefix(f"repos/{REPO}/git/ref/heads/")
            if ref not in self.refs:
                raise c.NotFound(path)
            return json.dumps({"object": {"sha": self.refs[ref]}})
        if path.startswith(f"repos/{REPO}/issues?state=closed&labels="):
            label = unquote(path.split("labels=")[1].split("&")[0])
            return json.dumps(self.closed_by_label.get(label, []) if path.endswith("&page=1") else [])
        if path.startswith(f"repos/{REPO}/issues/") and "/events?" in path:
            number = int(path.split("/")[4])
            query = parse_qs(path.split("?", 1)[1])
            per_page = int(query.get("per_page", ["30"])[0])
            start = (int(query.get("page", ["1"])[0]) - 1) * per_page
            return json.dumps(self.issue_events.get(number, [])[start:start + per_page])
        if path.startswith(f"repos/{REPO}/issues/"):
            number = int(path.rsplit("/", 1)[1])
            if number not in self.issues:
                raise c.NotFound(path)
            return json.dumps(self.issues[number])
        raise AssertionError(f"予想していない呼び出し：{args}")

    def deleted_refs(self) -> list[str]:
        return [a[3].removeprefix(f"repos/{REPO}/git/refs/heads/") for a in self.calls
                if a[1:3] == ("-X", "DELETE") and "/git/refs/heads/" in a[3]]

    def closed_issues(self) -> list[int]:
        return [int(a[3].rsplit("/", 1)[1]) for a in self.calls
                if a[1:3] == ("-X", "PATCH") and "state=closed" in a]


def issue(author: str = "gunji-m", state: str = "open", **extra) -> dict:
    return {"user": {"login": author}, "state": state, **extra}


def long_history(count: int) -> list[dict]:
    """merge より前の、古い順の履歴（合成）。"""
    return [{"event": "labeled", "created_at": "2026-12-01T00:00:00Z"} for _ in range(count)]


class CleanupTest(unittest.TestCase):
    def setUp(self) -> None:
        self.fake = FakeGitHub()
        self.original = c.gh
        c.gh = self.fake

    def tearDown(self) -> None:
        c.gh = self.original

    def test_deletes_the_branch_of_a_merged_pr_and_closes_its_issue(self) -> None:
        self.fake.closed_prs = [pr(1, "docs/9-x", "s1", body="Closes #9")]
        self.fake.refs = {"docs/9-x": "s1"}
        self.fake.issues = {9: issue()}
        done = c.run(REPO, NOW)
        self.assertEqual(self.fake.deleted_refs(), ["docs/9-x"])
        self.assertEqual(self.fake.closed_issues(), [9])
        self.assertEqual(len(done), 2)

    def test_handles_the_implementer_bot(self) -> None:
        self.fake.closed_prs = [pr(1, "docs/9-x", "s1", author="sakuforge-impl[bot]", body="Fixes #9")]
        self.fake.refs = {"docs/9-x": "s1"}
        self.fake.issues = {9: issue()}
        c.run(REPO, NOW)
        self.assertEqual(self.fake.deleted_refs(), ["docs/9-x"])
        self.assertEqual(self.fake.closed_issues(), [9])

    def test_keeps_a_branch_with_commits_added_after_the_pr(self) -> None:
        self.fake.closed_prs = [pr(1, "docs/9-x", "s1")]
        self.fake.refs = {"docs/9-x": "s2"}
        c.run(REPO, NOW)
        self.assertEqual(self.fake.deleted_refs(), [])

    def test_keeps_the_branch_of_a_pr_closed_without_merge(self) -> None:
        self.fake.closed_prs = [pr(1, "claude/x", "s1", merged=False, body="Closes #9")]
        self.fake.refs = {"claude/x": "s1"}
        self.fake.issues = {9: issue()}
        c.run(REPO, NOW)
        self.assertEqual(self.fake.deleted_refs(), [])
        self.assertEqual(self.fake.closed_issues(), [])

    def test_keeps_main_and_branches_used_by_open_prs(self) -> None:
        self.fake.closed_prs = [pr(1, "main", "s1"), pr(2, "docs/9-x", "s2")]
        self.fake.refs = {"main": "s1", "docs/9-x": "s2"}
        self.fake.open_prs = [{"head": {"ref": "docs/9-x"}}]
        c.run(REPO, NOW)
        self.assertEqual(self.fake.deleted_refs(), [])

    def test_keeps_a_branch_used_by_an_open_pr_beyond_the_first_page(self) -> None:
        self.fake.closed_prs = [pr(1, "docs/9-x", "s1")]
        self.fake.refs = {"docs/9-x": "s1"}
        self.fake.open_prs = [{"head": {"ref": f"other/{i}"}} for i in range(100)]
        self.fake.open_prs.append({"head": {"ref": "docs/9-x"}})
        c.run(REPO, NOW)
        self.assertEqual(self.fake.deleted_refs(), [])

    def test_closes_an_issue_named_after_a_keyword_with_a_colon(self) -> None:
        for keyword in ["Closes: #9", "fixes: #9", "RESOLVES: #9"]:
            with self.subTest(keyword=keyword):
                self.fake.calls = []
                self.fake.closed_prs = [pr(1, "docs/9-x", "s1", body=keyword)]
                self.fake.issues = {9: issue()}
                c.run(REPO, NOW)
                self.assertEqual(self.fake.closed_issues(), [9])

    def test_does_not_close_an_issue_only_mentioned(self) -> None:
        for body in ["Refs #9", "Refs: #9", "Closes#9", "Closes the gap in #9"]:
            with self.subTest(body=body):
                self.fake.calls = []
                self.fake.closed_prs = [pr(1, "docs/9-x", "s1", body=body)]
                self.fake.issues = {9: issue()}
                c.run(REPO, NOW)
                self.assertEqual(self.fake.closed_issues(), [])

    def test_does_not_close_an_issue_named_only_in_code_or_comments(self) -> None:
        bodies = [
            "例: `Closes #9`",
            "例:\n```\nCloses #9\n```\n",
            "例:\n~~~md\nCloses #9\n~~~\n",
            "<!-- Closes #9 -->",
            "<!--\nCloses #9\n-->",
            "```\nCloses #9\n",
            "fix `handles_issue` #9 の件",
            "Closes <!-- x --> #9",
        ]
        for body in bodies:
            with self.subTest(body=body):
                self.fake.calls = []
                self.fake.closed_prs = [pr(1, "docs/9-x", "s1", body=body)]
                self.fake.issues = {9: issue()}
                c.run(REPO, NOW)
                self.assertEqual(self.fake.closed_issues(), [])
                changed = [a for a in self.fake.calls if a[1] == "-X" and "/issues/9" in a[3]]
                self.assertEqual(changed, [])  # ラベルも外れない

    def test_closes_only_the_real_issue_when_examples_are_in_the_body(self) -> None:
        body = "Closes #8\n\n例: `Closes #9`\n```\nCloses #10\n```\n<!-- Closes #11 -->\n"
        self.fake.closed_prs = [pr(1, "docs/8-x", "s1", body=body)]
        self.fake.issues = {n: issue() for n in (8, 9, 10, 11)}
        c.run(REPO, NOW)
        self.assertEqual(self.fake.closed_issues(), [8])

    def test_closes_the_real_issue_after_an_example(self) -> None:
        bodies = [
            "```\r\nCloses #8\r\n```\r\n\r\nCloses #9\r\n",  # 改行が CRLF
            "` が 1 つだけ\n\nCloses #9\n\n別の段落の `",
        ]
        for body in bodies:
            with self.subTest(body=body):
                self.fake.calls = []
                self.fake.closed_prs = [pr(1, "docs/9-x", "s1", body=body)]
                self.fake.issues = {n: issue() for n in (8, 9)}
                c.run(REPO, NOW)
                self.assertEqual(self.fake.closed_issues(), [9])

    def test_ignores_prs_from_others_and_forks(self) -> None:
        self.fake.closed_prs = [
            pr(1, "a", "s1", author="someone", body="Closes #9"),
            pr(2, "b", "s2", head_repo="fork/r", body="Closes #9"),
            pr(3, "c", "s3", head_repo=None, body="Closes #9"),
        ]
        self.fake.refs = {"a": "s1", "b": "s2", "c": "s3"}
        self.fake.issues = {9: issue()}
        c.run(REPO, NOW)
        self.assertEqual(self.fake.deleted_refs(), [])
        self.assertEqual(self.fake.closed_issues(), [])

    def test_does_not_close_issues_written_by_others_closed_or_pull_requests(self) -> None:
        self.fake.closed_prs = [pr(1, "x", "s1", body="Closes #7, closes #8, resolves #9, Refs #10")]
        self.fake.issues = {
            7: issue(author="someone"),
            8: issue(state="closed"),
            9: issue(pull_request={}),
            10: issue(),
        }
        c.run(REPO, NOW)
        self.assertEqual(self.fake.closed_issues(), [])

    def test_skips_a_branch_that_is_already_gone(self) -> None:
        self.fake.closed_prs = [pr(1, "docs/9-x", "s1")]
        c.run(REPO, NOW)
        self.assertEqual(self.fake.deleted_refs(), [])

    def test_ignores_prs_merged_before_the_lookback_window(self) -> None:
        self.fake.closed_prs = [pr(1, "old", "s1", merged_at="2026-10-01T00:00:00Z", body="Closes #9")]
        self.fake.refs = {"old": "s1"}
        self.fake.issues = {9: issue()}
        c.run(REPO, NOW)
        self.assertEqual(self.fake.deleted_refs(), [])
        self.assertEqual(self.fake.closed_issues(), [])

    def test_ignores_prs_merged_into_another_branch(self) -> None:
        self.fake.closed_prs = [pr(1, "docs/9-x", "s1", base="release", body="Closes #9")]
        self.fake.refs = {"docs/9-x": "s1"}
        self.fake.issues = {9: issue()}
        c.run(REPO, NOW)
        self.assertEqual(self.fake.deleted_refs(), [])
        self.assertEqual(self.fake.closed_issues(), [])

    def test_does_not_close_again_an_issue_reopened_after_the_merge(self) -> None:
        self.fake.closed_prs = [pr(1, "x", "s1", body="Closes #9", merged_at="2026-12-19T00:00:00Z")]
        self.fake.issues = {9: issue()}
        self.fake.issue_events = {9: [{"event": "reopened", "created_at": "2026-12-19T05:00:00Z"}]}
        c.run(REPO, NOW)
        self.assertEqual(self.fake.closed_issues(), [])

    def test_closes_an_issue_reopened_only_before_the_merge(self) -> None:
        self.fake.closed_prs = [pr(1, "x", "s1", body="Closes #9", merged_at="2026-12-19T00:00:00Z")]
        self.fake.issues = {9: issue()}
        self.fake.issue_events = {9: [{"event": "reopened", "created_at": "2026-12-18T05:00:00Z"}]}
        c.run(REPO, NOW)
        self.assertEqual(self.fake.closed_issues(), [9])

    def test_does_not_close_again_an_issue_reopened_after_the_merge_late_in_a_long_history(self) -> None:
        self.fake.closed_prs = [pr(1, "x", "s1", body="Closes #9", merged_at="2026-12-19T00:00:00Z")]
        self.fake.issues = {9: issue()}
        for earlier in (100, 101, 250):
            with self.subTest(earlier=earlier):
                self.fake.calls.clear()
                self.fake.issue_events = {
                    9: long_history(earlier) + [{"event": "reopened", "created_at": "2026-12-19T05:00:00Z"}]
                }
                c.run(REPO, NOW)
                self.assertEqual(self.fake.closed_issues(), [])

    def test_does_not_close_again_an_issue_reopened_after_the_merge_before_a_long_tail_of_history(self) -> None:
        self.fake.closed_prs = [pr(1, "x", "s1", body="Closes #9", merged_at="2026-12-19T00:00:00Z")]
        self.fake.issues = {9: issue()}
        later = [{"event": "labeled", "created_at": "2026-12-19T06:00:00Z"} for _ in range(150)]
        self.fake.issue_events = {
            9: long_history(50) + [{"event": "reopened", "created_at": "2026-12-19T05:00:00Z"}] + later
        }
        c.run(REPO, NOW)
        self.assertEqual(self.fake.closed_issues(), [])

    def test_closes_an_issue_with_a_long_history_without_a_reopen_after_the_merge(self) -> None:
        self.fake.closed_prs = [pr(1, "x", "s1", body="Closes #9", merged_at="2026-12-19T00:00:00Z")]
        self.fake.issues = {9: issue()}
        for earlier in (99, 100, 250):
            with self.subTest(earlier=earlier):
                self.fake.calls.clear()
                self.fake.issue_events = {
                    9: long_history(earlier) + [{"event": "reopened", "created_at": "2026-12-18T05:00:00Z"}]
                }
                c.run(REPO, NOW)
                self.assertEqual(self.fake.closed_issues(), [9])

    def test_reads_the_issue_history_to_the_last_page(self) -> None:
        self.fake.closed_prs = [pr(1, "x", "s1", body="Closes #9")]
        self.fake.issues = {9: issue()}
        self.fake.issue_events = {9: long_history(200)}
        c.run(REPO, NOW)
        asked = [a[1] for a in self.fake.calls if "/issues/9/events?" in a[1]]
        self.assertEqual(asked, [f"repos/{REPO}/issues/9/events?per_page=100&page={n}" for n in (1, 2, 3)])

    def test_strips_state_place_and_implement_labels_from_closed_issues(self) -> None:
        self.fake.closed_by_label = {
            "作業：クラウド": [{"number": 5}, {"number": 6}],
            "保留": [{"number": 5}],
            "実装": [{"number": 7}],
            "作業：本人": [{"number": 8, "pull_request": {}}],
        }
        done = c.run(REPO, NOW)
        removed = sorted(
            (unquote(a[3].split("/issues/")[1]))
            for a in self.fake.calls
            if a[1:3] == ("-X", "DELETE") and "/labels/" in a[3]
        )
        self.assertEqual(removed, ["5/labels/作業：クラウド", "5/labels/保留", "6/labels/作業：クラウド", "7/labels/実装"])
        self.assertEqual(len([d for d in done if d.startswith("stripped")]), 3)

    def test_asks_only_for_closed_issues_and_never_for_kind_or_field_labels(self) -> None:
        c.run(REPO, NOW)
        asked = [unquote(a[1]) for a in self.fake.calls if a[1].startswith(f"repos/{REPO}/issues?")]
        self.assertTrue(asked)
        self.assertTrue(all("state=closed" in p for p in asked))
        for label in ["進行管理", "分野：文書・運用"]:
            self.assertFalse(any(f"labels={label}&" in p for p in asked))

    def test_drops_state_and_place_labels_when_closing(self) -> None:
        self.fake.closed_prs = [pr(1, "x", "s1", body="Closes #9")]
        self.fake.issues = {9: issue()}
        c.run(REPO, NOW)
        dropped = [a[3] for a in self.fake.calls if a[1:3] == ("-X", "DELETE") and "/labels/" in a[3]]
        self.assertIn(f"repos/{REPO}/issues/9/labels/%E5%AE%9F%E8%A3%85", dropped)
        self.assertEqual(len(dropped), len(c.LABELS_TO_DROP))


if __name__ == "__main__":
    unittest.main()
