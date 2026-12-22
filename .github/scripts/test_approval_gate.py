"""approval_gate.py のテスト。パスの判定（#348）は、実物の `.github/approval-paths` を読んで確かめる。

CI の validate で `python3 -I -m unittest discover -s .github/scripts -p 'test_*.py'` として走る。
"""

import contextlib
import io
import json
import os
import unittest
from pathlib import Path
from unittest import mock

import approval_gate as g

APPROVAL_PATHS = Path(__file__).resolve().parent.parent / "approval-paths"


class ApprovalPathsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.rules = g.load_rules(APPROVAL_PATHS.read_text(encoding="utf-8"))

    def needs(self, path: str) -> bool:
        return g.needs_approval(path, self.rules)

    def test_boundary_tests_and_skip_configs_need_approval(self) -> None:
        for path in [
            "apps/web/src/client-boundary.test.ts",
            "apps/web/src/import-boundary.test.ts",
            "vitest.config.ts",
            "vitest.config.mts",
            "apps/web/vitest.config.ts",
            "vite.config.ts",
            "biome.json",
            "biome.jsonc",
            ".gitignore",
            ".ignore",
            "docs/.gitignore",
            "apps/web/.ignore",
        ]:
            with self.subTest(path=path):
                self.assertTrue(self.needs(path))

    def test_other_tests_and_test_helpers_stay_outside(self) -> None:
        for path in [
            "apps/web/src/client/storage.test.ts",
            "apps/web/src/client/test-data.ts",
            "apps/web/src/server/test-stock-master.ts",
            "apps/web/src/node-version.test.ts",
            "packages/core/src/x.test.ts",
            "docs/design.md",
        ]:
            with self.subTest(path=path):
                self.assertFalse(self.needs(path))

    def test_shipped_code_needs_approval(self) -> None:
        for path in ["apps/web/src/client/dashboard.tsx", "apps/web/app/page.tsx", "AGENTS.md"]:
            with self.subTest(path=path):
                self.assertTrue(self.needs(path))


    def test_install_and_deploy_configs_need_approval(self) -> None:
        for path in [
            ".npmrc",
            "apps/web/.npmrc",
            ".pnpmfile.cjs",
            ".pnpmfile.mjs",
            "docs/.pnpmfile.cjs",
            "vercel.json",
            "apps/web/vercel.json",
            ".vercelignore",
            "docs/.npmrc",
            "docs/vercel.json",
            "docs/.vercelignore",
        ]:
            with self.subTest(path=path):
                self.assertTrue(self.needs(path))

    def test_agent_configs_need_approval(self) -> None:
        for path in [
            ".claude/settings.json",
            ".claude/skills/x/SKILL.md",
            ".claude/hooks/check.test.ts",
            "docs/.claude/settings.json",
            "CLAUDE.md",
            "docs/CLAUDE.md",
            "docs/deep/CLAUDE.md",
            "CLAUDE.local.md",
            "docs/CLAUDE.local.md",
            ".mcp.json",
            "docs/.mcp.json",
            ".claude",
            "docs/.claude",
            ".claude.json",
            "docs/.claude.json",
        ]:
            with self.subTest(path=path):
                self.assertTrue(self.needs(path))

    def test_tool_configs_read_from_the_working_directory_need_approval(self) -> None:
        for path in [
            ".ripgreprc",
            "docs/.ripgreprc",
            ".gitmodules",
            "docs/.gitmodules",
            ".husky",
            ".husky/pre-commit",
            "docs/.husky",
            "docs/.husky/pre-commit",
        ]:
            with self.subTest(path=path):
                self.assertTrue(self.needs(path))

    def test_names_that_only_look_similar_stay_outside(self) -> None:
        for path in [
            "docs/claude-notes.md",
            "docs/CLAUDE.md.bak",
            "docs/NOT-CLAUDE.md",
            "docs/claude/notes.md",
            "docs/x.claude/notes.md",
            "docs/npmrc.md",
            "docs/.npmrc.example",
            "docs/pnpmfile.cjs",
            "docs/.pnpmfile.cjs.md",
            "docs/vercel.json.md",
            "docs/my-vercel.json",
            "docs/mcp.json",
            "docs/x.mcp.json",
            "docs/vercelignore",
            "docs/claude.json",
            "docs/x.claude",
            "docs/.claude.json.md",
            "docs/ripgreprc",
            "docs/gitmodules.md",
            "docs/husky/notes.md",
            "apps/web/src/client/storage.test.ts",
        ]:
            with self.subTest(path=path):
                self.assertFalse(self.needs(path))


class RulesTest(unittest.TestCase):
    def test_a_name_without_a_slash_matches_at_any_depth(self) -> None:
        rules = g.load_rules(".gitignore\n")
        self.assertTrue(g.needs_approval(".gitignore", rules))
        self.assertTrue(g.needs_approval("docs/deep/.gitignore", rules))
        self.assertFalse(g.needs_approval("docs/.gitignore.md", rules))

    def test_a_name_with_a_slash_matches_from_the_root_only(self) -> None:
        rules = g.load_rules("apps/web/**\n")
        self.assertTrue(g.needs_approval("apps/web/app/page.tsx", rules))
        self.assertFalse(g.needs_approval("other/apps/web/app/page.tsx", rules))

    def test_the_later_line_wins(self) -> None:
        after = g.load_rules("apps/web/**\n!**/*.test.ts\napps/web/src/import-boundary.test.ts\n")
        before = g.load_rules("apps/web/**\napps/web/src/import-boundary.test.ts\n!**/*.test.ts\n")
        self.assertTrue(g.needs_approval("apps/web/src/import-boundary.test.ts", after))
        self.assertFalse(g.needs_approval("apps/web/src/import-boundary.test.ts", before))
        self.assertFalse(g.needs_approval("apps/web/src/client/storage.test.ts", after))

    def test_comments_and_blank_lines_are_not_rules(self) -> None:
        self.assertEqual(g.load_rules("# x\n\n   \n"), [])


class TargetBranchTest(unittest.TestCase):
    def test_only_a_pr_into_the_default_branch_passes(self) -> None:
        def pr(ref: object, default: object) -> dict:
            return {"base": {"ref": ref, "repo": {"default_branch": default}}}

        self.assertTrue(g.targets_default_branch(pr("main", "main")))
        self.assertTrue(g.targets_default_branch(pr("trunk", "trunk")))
        self.assertFalse(g.targets_default_branch(pr("other", "main")))
        self.assertFalse(g.targets_default_branch(pr("main", "trunk")))

    def test_missing_information_does_not_pass(self) -> None:
        self.assertFalse(g.targets_default_branch({}))
        self.assertFalse(g.targets_default_branch({"base": {"ref": "main"}}))
        self.assertFalse(g.targets_default_branch({"base": {"ref": "main", "repo": None}}))
        self.assertFalse(g.targets_default_branch({"base": {"ref": None, "repo": {"default_branch": None}}}))
        self.assertFalse(g.targets_default_branch({"base": {"ref": "", "repo": {"default_branch": ""}}}))


class FileListTest(unittest.TestCase):
    def test_complete_when_the_counts_agree_below_the_limit(self) -> None:
        self.assertTrue(g.file_list_is_complete(0, 0))
        self.assertTrue(g.file_list_is_complete(5, 5))
        self.assertTrue(g.file_list_is_complete(g.FILES_API_LIMIT - 1, g.FILES_API_LIMIT - 1))

    def test_incomplete_when_the_counts_differ_or_the_limit_is_reached(self) -> None:
        self.assertFalse(g.file_list_is_complete(5, 6))
        self.assertFalse(g.file_list_is_complete(6, 5))
        self.assertFalse(g.file_list_is_complete(g.FILES_API_LIMIT, g.FILES_API_LIMIT))
        self.assertFalse(g.file_list_is_complete(g.FILES_API_LIMIT, g.FILES_API_LIMIT + 1))
        self.assertFalse(g.file_list_is_complete(5, None))
        self.assertFalse(g.file_list_is_complete(5, "5"))
        self.assertFalse(g.file_list_is_complete(1, True))
        self.assertFalse(g.file_list_is_complete(5, 5.0))

    def test_the_limit_is_the_one_the_api_documents(self) -> None:
        self.assertEqual(g.FILES_API_LIMIT, 3000)


class MainTest(unittest.TestCase):
    """main() を、gh の応答を差し替えて通す。"""

    REPO = "o/r"
    RULES = "apps/web/**\n"

    def run_main(self, *, files: list[str], base_ref: str = "main", changed_files: int | None = None,
                 labels: tuple[str, ...] = (), labeled_by: tuple[str, ...] = (),
                 listed: int | None = None, renamed_from: dict[str, str] | None = None) -> tuple[int, str]:
        """listed は、ファイル一覧の API が返す件数の上限（読み切れない場合を作る）。

        renamed_from は、改名した項目の「今の名前: 前の名前」。
        """
        previous = renamed_from or {}

        def entry(name: str) -> dict:
            item = {"filename": name}
            if name in previous:
                item["previous_filename"] = previous[name]
            return item

        pr = {
            "head": {"repo": {"full_name": self.REPO}},
            "base": {"ref": base_ref, "repo": {"default_branch": "main"}},
            "labels": [{"name": name} for name in labels],
            "changed_files": len(files) if changed_files is None else changed_files,
        }
        served = files if listed is None else files[:listed]
        events = [{"event": "labeled", "label": {"name": g.APPROVAL_LABEL}, "actor": {"login": who}}
                  for who in labeled_by]
        calls: list[str] = []

        def fake_gh(*args: str) -> str:
            path = args[1]
            calls.append(path)
            if path == f"repos/{self.REPO}/pulls/7":
                return json.dumps(pr)
            if path.startswith(f"repos/{self.REPO}/contents/.github/approval-paths?ref=base-sha"):
                return self.RULES
            if path.startswith(f"repos/{self.REPO}/pulls/7/files?"):
                page = int(path.rsplit("page=", 1)[1])
                return json.dumps([entry(name) for name in served[(page - 1) * 100:page * 100]])
            if path.startswith(f"repos/{self.REPO}/issues/7/events"):
                return json.dumps(events)
            raise AssertionError(path)

        env = {"REPO": self.REPO, "PR_NUMBER": "7", "BASE_SHA": "base-sha"}
        out = io.StringIO()
        with mock.patch.object(g, "gh", fake_gh), mock.patch.dict(os.environ, env), \
                contextlib.redirect_stdout(out):
            code = g.main()
        self.calls = calls
        return code, out.getvalue()

    def test_a_pr_outside_the_approval_paths_passes(self) -> None:
        code, out = self.run_main(files=["docs/design.md"])
        self.assertEqual(code, 0)
        self.assertIn("承認が要るパスに触れていない", out)

    def test_a_pr_into_another_branch_fails_before_the_judgement(self) -> None:
        code, _ = self.run_main(files=["docs/design.md"], base_ref="other")
        self.assertEqual(code, 1)
        self.assertEqual(self.calls, [f"repos/{self.REPO}/pulls/7"])

    def test_a_pr_into_another_branch_fails_even_with_the_owners_label(self) -> None:
        code, _ = self.run_main(files=["apps/web/x.ts"], base_ref="other",
                                labels=(g.APPROVAL_LABEL,), labeled_by=(g.OWNER,))
        self.assertEqual(code, 1)

    def test_an_approval_path_waits_for_the_owners_label(self) -> None:
        self.assertEqual(self.run_main(files=["apps/web/x.ts"])[0], 1)
        self.assertEqual(self.run_main(files=["apps/web/x.ts"], labels=(g.APPROVAL_LABEL,),
                                       labeled_by=("someone-else",))[0], 1)
        self.assertEqual(self.run_main(files=["apps/web/x.ts"], labels=(g.APPROVAL_LABEL,),
                                       labeled_by=(g.OWNER,))[0], 0)

    def test_a_file_list_that_disagrees_with_the_pr_needs_approval(self) -> None:
        code, out = self.run_main(files=["docs/design.md"], changed_files=2)
        self.assertEqual(code, 1)
        self.assertIn("読み切れなかった", out)
        self.assertNotIn("承認が要るパスに触れていない", out)

    def test_a_file_list_cut_at_the_api_limit_needs_approval(self) -> None:
        files = [f"docs/{i:05}.md" for i in range(g.FILES_API_LIMIT)] + ["docs/extra.md"]
        code, out = self.run_main(files=files, listed=g.FILES_API_LIMIT)
        self.assertEqual(code, 1)
        self.assertIn("読み切れなかった", out)

    def test_a_file_list_at_the_api_limit_needs_approval_even_when_the_counts_agree(self) -> None:
        files = [f"docs/{i:05}.md" for i in range(g.FILES_API_LIMIT)]
        self.assertEqual(self.run_main(files=files)[0], 1)

    def test_a_rename_outside_the_approval_paths_passes(self) -> None:
        code, out = self.run_main(files=["docs/new.md"], renamed_from={"docs/new.md": "docs/old.md"})
        self.assertEqual(code, 0)
        self.assertIn("承認が要るパスに触れていない", out)

    def test_a_rename_out_of_the_approval_paths_needs_approval(self) -> None:
        code, out = self.run_main(files=["docs/new.md"], renamed_from={"docs/new.md": "apps/web/x.ts"})
        self.assertEqual(code, 1)
        self.assertIn("apps/web/x.ts", out)
        self.assertNotIn("読み切れなかった", out)

    def test_an_unreadable_file_list_passes_with_the_owners_label(self) -> None:
        code, out = self.run_main(files=["docs/design.md"], changed_files=2,
                                  labels=(g.APPROVAL_LABEL,), labeled_by=(g.OWNER,))
        self.assertEqual(code, 0)
        self.assertIn("本人の承認がある", out)


if __name__ == "__main__":
    unittest.main()
