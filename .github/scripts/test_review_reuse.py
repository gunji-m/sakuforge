"""review_reuse.py のテスト。一時の git リポジトリで確かめ、gh の応答は合成のデータに差し替える。外への通信はしない。"""

import contextlib
import io
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import review_reuse as r

OK = {"app": {"slug": "github-actions"}, "conclusion": "success"}
LINES = [f"line {i}\n" for i in range(40)]


class ReuseTest(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(self.dir)
        self.checks = [OK]
        self.git("init", "-q", "-b", "main")
        self.write("a.txt", LINES)
        (self.dir / "b.bin").write_bytes(bytes(range(256)) * 8)
        self.commit("base")
        self.git("checkout", "-q", "-b", "pr")
        self.write("a.txt", LINES[:30] + ["changed\n"] + LINES[31:])
        self.before = self.commit("change")

    def git(self, *args: str) -> str:
        env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}
        cmd = ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", *args]
        return subprocess.run(cmd, check=True, capture_output=True, text=True, env=env).stdout.strip()

    def write(self, name: str, lines: list[str]) -> None:
        (self.dir / name).write_text("".join(lines), encoding="utf-8")

    def commit(self, message: str) -> str:
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD")

    def advance_main(self, lines: list[str] | None = None) -> None:
        self.git("checkout", "-q", "main")
        self.write("a.txt", lines or ["new top\n", *LINES])
        self.write("other.txt", ["other\n"])
        self.commit("main moves")
        self.git("checkout", "-q", "pr")

    def judge(self) -> bool:
        real = r.run

        def fake(*args: str) -> bytes:
            if args[0] != "gh":
                return real(*args)
            self.assertIn(f"/commits/{self.before}/check-runs?", args[2])
            return json.dumps({"total_count": len(self.checks), "check_runs": self.checks}).encode()

        out = self.dir.parent / f"{self.dir.name}.out"
        out.write_text("", encoding="utf-8")
        self.addCleanup(out.unlink, missing_ok=True)
        env = {
            "REPO": "o/r", "BASE_SHA": self.git("rev-parse", "main"), "BEFORE_SHA": self.before,
            "HEAD_SHA": self.git("rev-parse", "pr"), "GITHUB_OUTPUT": str(out),
        }
        with mock.patch.object(r, "run", fake), mock.patch.dict(os.environ, env), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(r.main(), 0)
        written = out.read_text(encoding="utf-8")
        self.assertIn(written, ("", "reuse=true\n"))
        return bool(written)

    def test_main_merge_only_is_reused(self) -> None:
        # main が同じファイルの上のほうを変え、行番号がずれても、使い回す
        self.advance_main()
        self.git("merge", "-q", "--no-edit", "main")
        self.assertTrue(self.judge())

    def test_previous_result_must_be_success(self) -> None:
        self.advance_main()
        self.git("merge", "-q", "--no-edit", "main")
        for checks in (
            [],
            [{**OK, "conclusion": "failure"}],
            [{**OK, "conclusion": "cancelled"}],
            [{**OK, "conclusion": None}],
            [{**OK, "app": {"slug": "other"}}],
            [OK, {**OK, "conclusion": "failure"}],
        ):
            with self.subTest(checks=checks):
                self.checks = checks
                self.assertFalse(self.judge())

    def test_new_commit_is_reviewed(self) -> None:
        self.advance_main()
        self.git("merge", "-q", "--no-edit", "main")
        self.write("new.txt", ["new\n"])
        self.commit("more")
        self.assertFalse(self.judge())

    def test_empty_commit_is_reviewed(self) -> None:
        self.git("commit", "-q", "--allow-empty", "-m", "empty")
        self.assertFalse(self.judge())

    def test_change_hidden_in_merge_commit_is_reviewed(self) -> None:
        self.advance_main()
        self.git("merge", "-q", "--no-commit", "--no-ff", "main")
        self.write("hidden.txt", ["hidden\n"])
        self.commit("merge")
        self.assertFalse(self.judge())

    def test_whitespace_hidden_in_merge_commit_is_reviewed(self) -> None:
        self.advance_main()
        self.git("merge", "-q", "--no-commit", "--no-ff", "main")
        text = (self.dir / "a.txt").read_text(encoding="utf-8")
        (self.dir / "a.txt").write_text(text.replace("changed\n", "  changed\n"), encoding="utf-8")
        self.commit("merge")
        self.assertFalse(self.judge())

    def test_binary_and_mode_hidden_in_merge_commit_are_reviewed(self) -> None:
        def binary() -> None:
            (self.dir / "b.bin").write_bytes(bytes(reversed(range(256))) * 8)

        def mode() -> None:
            (self.dir / "a.txt").chmod(0o755)

        self.advance_main()
        for edit in (binary, mode):
            with self.subTest(edit=edit.__name__):
                self.git("reset", "-q", "--hard", self.before)
                self.git("merge", "-q", "--no-commit", "--no-ff", "main")
                edit()
                self.commit("merge")
                self.assertFalse(self.judge())

    def test_merge_of_another_branch_is_reviewed(self) -> None:
        self.git("checkout", "-q", "-b", "side", "main")
        self.write("side.txt", ["side\n"])
        self.commit("side")
        self.git("checkout", "-q", "pr")
        self.git("merge", "-q", "--no-edit", "side")
        self.assertFalse(self.judge())

    def test_conflict_resolution_is_reviewed(self) -> None:
        self.advance_main(LINES[:30] + ["main side\n"] + LINES[31:])
        with self.assertRaises(subprocess.CalledProcessError):
            self.git("merge", "-q", "--no-edit", "main")
        self.write("a.txt", LINES[:30] + ["both\n"] + LINES[31:])
        self.commit("merge")
        self.assertFalse(self.judge())

    def test_change_moved_to_a_lookalike_place_in_merge_commit_is_reviewed(self) -> None:
        # 前後が同じ形の 2 か所で変更を移すと、行番号を除いた差分は同じになる
        block = ["start\n", "same 1\n", "same 2\n", "same 3\n", "value\n", "same 4\n", "same 5\n", "same 6\n", "end\n"]
        edited = [line.replace("value", "changed") for line in block]
        self.git("checkout", "-q", "main")
        self.write("twin.txt", block + block)
        self.commit("twin")
        self.git("checkout", "-q", "-B", "pr", "main")
        self.write("twin.txt", edited + block)
        self.before = self.commit("change")
        self.advance_main()
        self.git("merge", "-q", "--no-commit", "--no-ff", "main")
        self.write("twin.txt", block + edited)
        self.commit("merge")
        self.assertEqual(r.change("main", self.before), r.change("main", "pr"))
        self.assertFalse(self.judge())

    def test_every_merge_commit_is_checked(self) -> None:
        # 1 回目の取り込みに混ぜた変更を、2 回目の取り込みで隠せない
        self.advance_main()
        self.git("merge", "-q", "--no-commit", "--no-ff", "main")
        self.write("hidden.txt", ["hidden\n"])
        self.commit("merge")
        self.advance_main(["newer top\n", *LINES])
        self.git("merge", "-q", "--no-edit", "main")
        self.assertFalse(r.merges_are_automatic("main", self.before, "pr"))
        self.assertFalse(self.judge())

    def test_force_push_is_reviewed(self) -> None:
        self.git("commit", "-q", "--amend", "-m", "rewritten")
        self.assertFalse(self.judge())

    def test_unknown_previous_commit_is_an_error(self) -> None:
        # ワークフローの側は、失敗したら（出力が無ければ）レビューする
        self.before = "0" * 40
        with self.assertRaises(subprocess.CalledProcessError):
            self.judge()


class WorkflowTest(unittest.TestCase):
    def test_review_runs_unless_reuse_is_true(self) -> None:
        text = (Path(__file__).resolve().parents[1] / "workflows" / "claude-review.yml").read_text(encoding="utf-8")
        steps = {s.split("\n", 1)[0].strip(): s for s in text.split("      - name: ")[1:]}
        for name in ("Check out PR", "Review", "Gate on verdict"):
            with self.subTest(step=name):
                self.assertIn("if: steps.reuse.outputs.reuse != 'true'\n", steps[name])
        self.assertIn("continue-on-error: true\n", steps["Reuse the last pass if only main was merged"])
        self.assertIn("ref: ${{ github.event.pull_request.base.sha }}\n", steps["Check out main with history"])


if __name__ == "__main__":
    unittest.main()
