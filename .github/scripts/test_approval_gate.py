"""approval_gate.py のテスト。パスの判定（#348）は、実物の `.github/approval-paths` を読んで確かめる。

main() の流れ（#344 の 6）は、gh の応答を合成のデータに差し替えて確かめる。外への通信はしない。

CI の validate で `python3 -I -m unittest discover -s .github/scripts -p 'test_*.py'` として走る。
"""

import contextlib
import io
import json
import os
import re
import runpy
import subprocess
import unittest
from pathlib import Path
from unittest import mock

import approval_gate as g

ROOT = Path(__file__).resolve().parents[2]
APPROVAL_PATHS = ROOT / ".github" / "approval-paths"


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
            "apps/web/vitest.config.test.ts",
            "packages/core/vite.config.test.ts",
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

    def test_documents_outside_the_rules_stay_outside(self) -> None:
        for path in [
            "README.md",
            "LICENSE",
            "SECURITY.md",
            "docs/design.md",
            "docs/operations.md",
        ]:
            with self.subTest(path=path):
                self.assertFalse(self.needs(path))

    def test_the_lines_that_exclude_are_only_these(self) -> None:
        lines = [line.strip() for line in APPROVAL_PATHS.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([line for line in lines if line.startswith("!")], [
            "!/README.md",
            "!/LICENSE",
            "!/SECURITY.md",
            "!docs/design.md",
            "!docs/operations.md",
            "!apps/web/**/*.test.ts",
            "!packages/core/**/*.test.ts",
            "!apps/web/src/client/test-data.ts",
            "!apps/web/src/server/test-stock-master.ts",
        ])

    def test_the_files_to_protect_exist_and_need_approval(self) -> None:
        """実物のパスを並べる。名前の打ち間違いや移動に気付けるよう、ファイルがあることも見る。"""
        for path in [
            # 規則の正本
            "AGENTS.md",
            "docs/decisions/0001-declaration-and-origin.md",
            "docs/decisions/0007-client-boundary-map.md",
            "docs/domain-rules.md",
            "docs/input-trust-principles.md",
            "docs/external-data-policy.md",
            "docs/git-workflow.md",
            "docs/layer-operations.md",
            # 関門とワークフロー
            ".github/approval-paths",
            ".github/dependabot.yml",
            ".github/pull_request_template.md",
            ".github/scripts/approval_gate.py",
            ".github/scripts/cleanup_merged.py",
            ".github/scripts/implement_gate.py",
            ".github/scripts/test_approval_gate.py",
            ".github/workflows/approval-gate.yml",
            ".github/workflows/auto-merge.yml",
            ".github/workflows/ci.yml",
            ".github/workflows/claude-review.yml",
            ".github/workflows/cleanup.yml",
            ".github/workflows/implement.yml",
            # 境界のテスト
            "apps/web/src/client-boundary.test.ts",
            "apps/web/src/import-boundary.test.ts",
            # 依存、install、配備、開発環境の設定
            "package.json",
            "apps/web/package.json",
            "packages/core/package.json",
            "pnpm-lock.yaml",
            "pnpm-workspace.yaml",
            ".node-version",
            ".gitignore",
            "biome.json",
            "tsconfig.base.json",
            "apps/web/tsconfig.json",
            "packages/core/tsconfig.json",
            "apps/web/vercel.json",
            ".devcontainer/devcontainer.json",
            # 計算の中身
            "packages/core/src/aggregation/aggregate.ts",
            "packages/core/src/inspection/inspect.ts",
            "apps/web/src/client/format.ts",
            "apps/web/src/client/sectors.ts",
            # データの扱い
            "apps/web/app/api/inspect/route.ts",
            "apps/web/next.config.ts",
            "apps/web/proxy.ts",
            "apps/web/scripts/fetch-stock-master.mjs",
            "apps/web/src/client/storage.ts",
            "apps/web/src/client/submit.ts",
            "apps/web/src/server/read-body.ts",
            "apps/web/src/server/response.ts",
            "apps/web/src/server/security-headers.ts",
            "apps/web/src/server/stock-master.ts",
            # 画面、文言、見た目の指定
            "apps/web/app/globals.css",
            "apps/web/app/layout.tsx",
            "apps/web/app/page.tsx",
            "apps/web/src/client/dashboard.tsx",
            "apps/web/src/client/footer.tsx",
            "apps/web/src/client/messages.ts",
            "apps/web/src/__snapshots__/initial.html",
        ]:
            with self.subTest(path=path):
                self.assertTrue((ROOT / path).is_file())
                self.assertTrue(self.needs(path))

    def test_kinds_of_files_that_no_line_names_need_approval(self) -> None:
        for path in [
            # 新しい設定ファイル
            "turbo.json",
            ".editorconfig",
            ".tool-versions",
            "apps/web/postcss.config.mjs",
            "apps/web/instrumentation.ts",
            # 新しいディレクトリ
            "tools/check.py",
            "tools/check.test.ts",
            "packages/other/src/index.ts",
            "packages/other/src/index.test.ts",
            "apps/other/app/page.tsx",
            # 新しいワークフロー
            ".github/workflows/new.yml",
            ".github/workflows/check.test.ts",
            ".github/actions/setup/action.yml",
            # 新しい文書と見た目の指定
            "docs/new.md",
            "docs/decisions/9999-new.md",
            "apps/web/app/other.css",
            "apps/web/src/client/other.module.css",
            "apps/web/public/other.svg",
        ]:
            with self.subTest(path=path):
                self.assertTrue(self.needs(path))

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
            "apps/web/.claude/hooks/check.test.ts",
            "packages/core/src/.claude/check.test.ts",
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
            "apps/web/.husky/check.test.ts",
            "apps/web/.husky/_/check.test.ts",
            "packages/core/src/.husky/_/check.test.ts",
        ]:
            with self.subTest(path=path):
                self.assertTrue(self.needs(path))

    def test_names_that_only_look_similar_to_an_excluded_one_need_approval(self) -> None:
        for path in [
            "docs/README.md",
            "apps/web/README.md",
            "packages/core/LICENSE",
            "docs/SECURITY.md",
            "design.md",
            "docs/deep/design.md",
            "docs/design.md.bak",
            "docs/design.mdx",
            "x/docs/operations.md",
            "apps/web/src/client/x.test.tsx",
            "apps/web/src/client/x.test.ts.bak",
            "apps/web/src/client/xtest.ts",
            "apps/web/src/client/test-data.tsx",
            "apps/web/src/client/deep/test-data.ts",
            "apps/web/src/server/test-data.ts",
            "apps/web/src/client/test-stock-master.ts",
        ]:
            with self.subTest(path=path):
                self.assertTrue(self.needs(path))

    def test_names_that_only_look_similar_to_a_config_need_approval_too(self) -> None:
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
        ]:
            with self.subTest(path=path):
                self.assertTrue(self.needs(path))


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

    def test_a_star_stays_inside_one_path_segment(self) -> None:
        rules = g.load_rules("docs/*.md\n")
        self.assertTrue(g.needs_approval("docs/a.md", rules))
        self.assertFalse(g.needs_approval("docs/deep/a.md", rules))

    def test_a_question_mark_is_one_character_inside_a_path_segment(self) -> None:
        rules = g.load_rules("docs/a?c.md\n")
        self.assertTrue(g.needs_approval("docs/abc.md", rules))
        self.assertFalse(g.needs_approval("docs/ac.md", rules))
        self.assertFalse(g.needs_approval("docs/abbc.md", rules))
        self.assertFalse(g.needs_approval("docs/a/c.md", rules))
        self.assertFalse(g.needs_approval("docs/a?c.md.bak", rules))

    def test_other_characters_match_only_themselves(self) -> None:
        rules = g.load_rules("biome.json\ndocs/a+b(1).md\n")
        self.assertTrue(g.needs_approval("biome.json", rules))
        self.assertFalse(g.needs_approval("biomexjson", rules))
        self.assertTrue(g.needs_approval("docs/a+b(1).md", rules))
        self.assertFalse(g.needs_approval("docs/aab1.md", rules))

    def test_a_leading_slash_means_the_root(self) -> None:
        rules = g.load_rules("/docs/x.md\n/top.md\n")
        self.assertTrue(g.needs_approval("docs/x.md", rules))
        self.assertFalse(g.needs_approval("other/docs/x.md", rules))
        self.assertTrue(g.needs_approval("top.md", rules))

    def test_a_name_in_another_letter_case_is_another_path(self) -> None:
        rules = g.load_rules("apps/web/**\n!**/*.test.ts\nAGENTS.md\n")
        self.assertTrue(g.needs_approval("apps/web/src/x.TEST.ts", rules))
        self.assertTrue(g.needs_approval("apps/web/src/x.test.TS", rules))
        self.assertFalse(g.needs_approval("apps/web/src/x.test.ts", rules))
        self.assertFalse(g.needs_approval("agents.md", rules))

    def test_spaces_and_a_carriage_return_around_a_line_are_ignored(self) -> None:
        rules = g.load_rules("  docs/x.md  \r\n\tdocs/y.md\n!docs/z.md \r\n")
        self.assertEqual(len(rules), 3)
        self.assertTrue(g.needs_approval("docs/x.md", rules))
        self.assertTrue(g.needs_approval("docs/y.md", rules))
        self.assertFalse(g.needs_approval("docs/z.md", rules))


class TargetBranchTest(unittest.TestCase):
    def test_only_a_pr_into_the_default_branch_passes(self) -> None:
        def pr(ref: object, default: object) -> dict:
            return {"base": {"ref": ref, "repo": {"default_branch": default}}}

        self.assertTrue(g.targets_default_branch(pr("main", "main")))
        self.assertTrue(g.targets_default_branch(pr("trunk", "trunk")))
        self.assertFalse(g.targets_default_branch(pr("other", "main")))
        self.assertFalse(g.targets_default_branch(pr("main", "trunk")))

    def test_a_branch_with_a_similar_name_is_not_the_default_branch(self) -> None:
        for ref in ["main2", "main/x", "mai", "Main", "refs/heads/main", "x/main", " main"]:
            with self.subTest(ref=ref):
                pr = {"base": {"ref": ref, "repo": {"default_branch": "main"}}}
                self.assertFalse(g.targets_default_branch(pr))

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
    ENV = {"REPO": REPO, "PR_NUMBER": "7", "BASE_SHA": "base-sha"}
    SAME_REPO = {"full_name": REPO}

    def fake_gh(self, *, files: list[str], base_ref: str = "main", changed_files: int | None = None,
                labels: tuple[str, ...] = (), labeled_by: tuple[str, ...] = (),
                listed: int | None = None, renamed_from: dict[str, str] | None = None,
                head_repo: object = SAME_REPO, events: list[dict] | None = None,
                without_changed_files: bool = False, status: str = "modified"):
        """gh の代わりに、合成の応答を返す関数を作る。呼び出しの引数は self.gh_args に残す。

        listed は、ファイル一覧の API が返す件数の上限（読み切れない場合を作る）。
        renamed_from は、改名した項目の「今の名前: 前の名前」。
        events を渡すと、labeled_by の代わりに、その履歴をそのまま返す。
        status は、一覧の各項目の変更の種類。
        一覧と履歴は、実物の API と同じく、URL の per_page の件数ずつ（無ければ 30、上限は 100）返す。
        """
        previous = renamed_from or {}

        def entry(name: str) -> dict:
            item = {"filename": name, "status": status}
            if name in previous:
                item["previous_filename"] = previous[name]
            return item

        def page_of(items: list, path: str) -> list:
            per_page = re.search(r"[?&]per_page=(\d+)", path)
            size = min(int(per_page.group(1)), 100) if per_page else 30
            page = re.search(r"[?&]page=(\d+)", path)
            number = int(page.group(1)) if page else 1
            return items[(number - 1) * size:number * size]

        pr = {
            "head": {"repo": head_repo},
            "base": {"ref": base_ref, "repo": {"default_branch": "main"}},
            "labels": [{"name": name} for name in labels],
            "changed_files": len(files) if changed_files is None else changed_files,
        }
        if without_changed_files:
            del pr["changed_files"]
        served = files if listed is None else files[:listed]
        if events is None:
            events = [self.labeled(who) for who in labeled_by]
        self.gh_args: list[tuple[str, ...]] = []

        def respond(*args: str) -> str:
            if args in self.gh_args:
                raise AssertionError(f"同じ呼び出しを繰り返した：{args[1]}")
            self.gh_args.append(args)
            path = args[1]
            if path == f"repos/{self.REPO}/pulls/7":
                return json.dumps(pr)
            if path.startswith(f"repos/{self.REPO}/contents/.github/approval-paths?ref=base-sha"):
                return self.RULES
            if path.startswith(f"repos/{self.REPO}/pulls/7/files?"):
                return json.dumps([entry(name) for name in page_of(served, path)])
            if path.startswith(f"repos/{self.REPO}/issues/7/events"):
                return json.dumps(page_of(events, path))
            raise AssertionError(path)

        return respond

    @staticmethod
    def labeled(who: str, name: str = "本人承認", event: str = "labeled") -> dict:
        return {"event": event, "label": {"name": name}, "actor": {"login": who}}

    @property
    def calls(self) -> list[str]:
        return [args[1] for args in self.gh_args]

    def run_main(self, **scenario) -> tuple[int, str]:
        out = io.StringIO()
        with mock.patch.object(g, "gh", self.fake_gh(**scenario)), mock.patch.dict(os.environ, self.ENV), \
                contextlib.redirect_stdout(out):
            code = g.main()
        return code, out.getvalue()

    def run_as_script(self, respond, *, failing: str | None = None) -> tuple[object, str]:
        """approval_gate.py を、ワークフローと同じく直接走らせる。gh の実行（subprocess.run）だけを差し替える。

        failing は、失敗で終わらせる gh の呼び出し先（URL の前方一致）。
        """
        def fake_run(cmd, *, check=False, capture_output=False, text=False, **_):
            self.assertEqual(cmd[0], "gh")
            self.assertTrue(capture_output and text)
            if failing is not None and cmd[2].startswith(failing):
                if check:
                    raise subprocess.CalledProcessError(1, cmd, output="", stderr="synthetic failure")
                return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="synthetic failure")
            return subprocess.CompletedProcess(cmd, 0, stdout=respond(*cmd[1:]), stderr="not the answer")

        out = io.StringIO()
        with mock.patch.object(subprocess, "run", fake_run), mock.patch.dict(os.environ, self.ENV), \
                contextlib.redirect_stdout(out):
            with self.assertRaises(SystemExit) as raised:
                runpy.run_path(g.__file__, run_name="__main__")
        return raised.exception.code, out.getvalue()

    def test_a_pr_outside_the_approval_paths_passes(self) -> None:
        code, out = self.run_main(files=["docs/design.md"])
        self.assertEqual(code, 0)
        self.assertIn("承認が要るパスに触れていない", out)

    def test_with_the_real_rules_a_pr_of_excluded_files_only_passes(self) -> None:
        self.RULES = APPROVAL_PATHS.read_text(encoding="utf-8")
        for files in [
            ["docs/design.md"],
            ["docs/design.md", "README.md", "apps/web/src/client/footer.test.ts"],
        ]:
            with self.subTest(files=files):
                self.assertEqual(self.run_main(files=files), (0, "承認が要るパスに触れていない。\n"))

    def test_with_the_real_rules_one_other_file_makes_the_pr_wait(self) -> None:
        self.RULES = APPROVAL_PATHS.read_text(encoding="utf-8")
        for path in [
            "packages/core/src/aggregation/aggregate.ts",
            "apps/web/src/client/storage.ts",
            "pnpm-lock.yaml",
            "apps/web/src/client/messages.ts",
            "apps/web/app/globals.css",
            "tools/new.toml",
        ]:
            with self.subTest(path=path):
                self.assertEqual(self.run_main(files=["docs/design.md", path]), (
                    1, f"承認が要るパスに触れている：\n  {path}\n"
                       "本人が「本人承認」ラベルを付けるまで止める。\n"))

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

    # ここから下は #344 の 6（main() の流れ）。本人の名前とラベルの名前は、定数ではなく実物の値で書く。

    def test_the_owner_and_the_label_are_the_ones_the_documents_name(self) -> None:
        self.assertEqual(self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), labeled_by=("gunji-m",)),
                         (0, "承認が要るパスに触れている：\n  apps/web/x.ts\n本人の承認がある。\n"))

    def test_a_pr_from_another_repository_stops_before_the_judgement(self) -> None:
        for head_repo in [None, {"full_name": "someone/r"}, {"full_name": "o/r2"}, {"full_name": ""}]:
            with self.subTest(head_repo=head_repo):
                code, out = self.run_main(files=["docs/design.md"], head_repo=head_repo,
                                          labels=("本人承認",), labeled_by=("gunji-m",))
                self.assertEqual(code, 1)
                self.assertEqual(out, "fork からの PR は自動では通さない。本人がこのリポジトリの branch に移してから扱う。\n")
                self.assertEqual(self.calls, [f"repos/{self.REPO}/pulls/7"])

    def test_a_pr_into_another_branch_says_why_it_stops(self) -> None:
        code, out = self.run_main(files=["docs/design.md"], base_ref="other")
        self.assertEqual((code, out), (1, "向き先が既定の branch でない PR は通さない。\n"))

    def test_the_rules_are_read_from_the_base_commit_as_raw_text(self) -> None:
        self.run_main(files=["docs/design.md"])
        self.assertEqual(self.gh_args[1], (
            "api", f"repos/{self.REPO}/contents/.github/approval-paths?ref=base-sha",
            "-H", "Accept: application/vnd.github.raw",
        ))

    def test_the_gate_reads_only_the_pr_the_rules_and_the_file_list_when_no_approval_is_needed(self) -> None:
        self.run_main(files=["docs/design.md"])
        self.assertEqual(self.calls, [
            f"repos/{self.REPO}/pulls/7",
            f"repos/{self.REPO}/contents/.github/approval-paths?ref=base-sha",
            f"repos/{self.REPO}/pulls/7/files?per_page=100&page=1",
        ])

    def test_a_missing_input_fails_instead_of_judging(self) -> None:
        for name in self.ENV:
            with self.subTest(name=name):
                env = {key: value for key, value in self.ENV.items() if key != name}
                with mock.patch.object(g, "gh", self.fake_gh(files=["docs/design.md"])), \
                        mock.patch.dict(os.environ, env), contextlib.redirect_stdout(io.StringIO()):
                    os.environ.pop(name, None)
                    with self.assertRaises(KeyError):
                        g.main()

    def test_a_long_file_list_is_read_to_the_end(self) -> None:
        def pages(count: int) -> list[str]:
            return [f"repos/{self.REPO}/pulls/7/files?per_page=100&page={page}"
                    for page in range(1, count + 1)]

        for count, expected in [(99, 1), (100, 2), (101, 2), (150, 2), (200, 3), (250, 3)]:
            with self.subTest(count=count):
                code, out = self.run_main(files=[f"docs/{i:03}.md" for i in range(count)])
                self.assertEqual((code, out), (0, "承認が要るパスに触れていない。\n"))
                self.assertEqual(self.calls[2:], pages(expected))

    def test_an_approval_path_on_any_page_of_the_file_list_needs_approval(self) -> None:
        for position in [0, 99, 100, 149, 249]:
            with self.subTest(position=position):
                files = [f"docs/{i:03}.md" for i in range(250)]
                files[position] = "apps/web/x.ts"
                code, out = self.run_main(files=files)
                self.assertEqual(code, 1)
                self.assertEqual(out, "承認が要るパスに触れている：\n  apps/web/x.ts\n"
                                      "本人が「本人承認」ラベルを付けるまで止める。\n")

    def test_a_rename_on_a_later_page_out_of_the_approval_paths_needs_approval(self) -> None:
        files = [f"docs/{i:03}.md" for i in range(150)]
        code, out = self.run_main(files=files, renamed_from={"docs/120.md": "apps/web/x.ts"})
        self.assertEqual(code, 1)
        self.assertIn("  apps/web/x.ts\n", out)
        self.assertNotIn("読み切れなかった", out)

    def test_a_pr_without_a_file_count_needs_approval(self) -> None:
        code, out = self.run_main(files=["docs/design.md"], without_changed_files=True)
        self.assertEqual(code, 1)
        self.assertEqual(out, "PR のファイル一覧を読み切れなかったので、承認が要るものとして扱う。\n"
                              "本人が「本人承認」ラベルを付けるまで止める。\n")

    def test_the_output_lists_each_approval_path_once_in_order(self) -> None:
        code, out = self.run_main(
            files=["apps/web/c.ts", "docs/design.md", "apps/web/a.ts", "apps/web/b.ts"],
            renamed_from={"apps/web/b.ts": "apps/web/a.ts", "apps/web/c.ts": "apps/web/a.ts"},
        )
        self.assertEqual(code, 1)
        self.assertEqual(out, "承認が要るパスに触れている：\n  apps/web/a.ts\n  apps/web/b.ts\n  apps/web/c.ts\n"
                              "本人が「本人承認」ラベルを付けるまで止める。\n")

    def test_the_output_gives_both_reasons_for_an_incomplete_list_with_an_approval_path(self) -> None:
        code, out = self.run_main(files=["apps/web/x.ts"], changed_files=2)
        self.assertEqual(code, 1)
        self.assertEqual(out, "PR のファイル一覧を読み切れなかったので、承認が要るものとして扱う。\n"
                              "承認が要るパスに触れている：\n  apps/web/x.ts\n"
                              "本人が「本人承認」ラベルを付けるまで止める。\n")

    def test_without_the_label_now_the_gate_stops_whatever_the_history_says(self) -> None:
        for labels in [(), ("実装",), ("本人承認待ち", "x本人承認"), ("本人", "承認")]:
            with self.subTest(labels=labels):
                code, out = self.run_main(files=["apps/web/x.ts"], labels=labels, labeled_by=("gunji-m",))
                self.assertEqual(code, 1)
                self.assertEqual(out, "承認が要るパスに触れている：\n  apps/web/x.ts\n"
                                      "本人が「本人承認」ラベルを付けるまで止める。\n")
                self.assertEqual(self.calls, [
                    f"repos/{self.REPO}/pulls/7",
                    f"repos/{self.REPO}/contents/.github/approval-paths?ref=base-sha",
                    f"repos/{self.REPO}/pulls/7/files?per_page=100&page=1",
                ])

    def test_the_label_history_is_read_for_this_pr(self) -> None:
        self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), labeled_by=("gunji-m",))
        self.assertEqual(self.gh_args[-1], ("api", f"repos/{self.REPO}/issues/7/events?per_page=100&page=1"))

    def test_the_last_one_who_added_the_label_must_be_the_owner(self) -> None:
        stopped = "承認が要るパスに触れている：\n  apps/web/x.ts\n「本人承認」ラベルを最後に付けたのが本人ではないので止める。\n"
        for labeled_by, expected in [
            (("gunji-m", "someone"), 1),
            (("someone", "gunji-m"), 0),
            (("gunji-m", "gunji-m", "someone"), 1),
            (("gunji-m", "someone", "gunji-m"), 0),
            (("someone", "gunji-m", "someone", "someone"), 1),
        ]:
            with self.subTest(labeled_by=labeled_by):
                code, out = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), labeled_by=labeled_by)
                self.assertEqual(code, expected)
                if expected:
                    self.assertEqual(out, stopped)

    def test_a_similar_account_name_is_not_the_owner(self) -> None:
        for who in ["gunji-m2", "x-gunji-m", "gunji-m[bot]", "Gunji-M", "gunji", ""]:
            with self.subTest(who=who):
                code, _ = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), labeled_by=(who,))
                self.assertEqual(code, 1)

    def test_only_adding_the_approval_label_counts_as_approval(self) -> None:
        other_label = self.labeled("gunji-m", name="実装")
        removed = self.labeled("gunji-m", event="unlabeled")
        closed = {"event": "closed", "actor": {"login": "gunji-m"}}
        someones_other_label = self.labeled("someone", name="実装")
        for name, events, expected in [
            ("another label by the owner", [self.labeled("someone"), other_label], 1),
            ("removal by the owner", [self.labeled("someone"), removed], 1),
            ("another event by the owner", [self.labeled("someone"), closed], 1),
            ("other events around the owner's label",
             [closed, self.labeled("gunji-m"), other_label, closed], 0),
            ("someone's other label after the owner's", [self.labeled("gunji-m"), someones_other_label], 0),
        ]:
            with self.subTest(name=name):
                code, _ = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                self.assertEqual(code, expected)

    def test_a_label_without_a_record_of_who_added_it_stops(self) -> None:
        for events in [[], [{"event": "closed", "actor": {"login": "gunji-m"}}],
                       [self.labeled("gunji-m", name="実装")]]:
            with self.subTest(events=events):
                code, out = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                self.assertEqual(code, 1)
                self.assertTrue(out.endswith("「本人承認」ラベルを最後に付けたのが本人ではないので止める。\n"))

    def test_a_label_with_a_similar_name_in_the_history_is_not_the_approval(self) -> None:
        for name in ["本人承認待ち", "x本人承認", "本人", "承認", ""]:
            with self.subTest(name=name):
                events = [self.labeled("someone"), self.labeled("gunji-m", name=name)]
                code, _ = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                self.assertEqual(code, 1)
                events = [self.labeled("gunji-m"), self.labeled("someone", name=name)]
                code, _ = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                self.assertEqual(code, 0)

    def test_the_whole_first_page_of_the_label_history_is_read(self) -> None:
        closed = {"event": "closed", "actor": {"login": "gunji-m"}}
        for first, last, expected in [("gunji-m", "someone", 1), ("someone", "gunji-m", 0)]:
            with self.subTest(last=last):
                events = [self.labeled(first)] + [closed] * 98 + [self.labeled(last)]
                code, _ = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                self.assertEqual(code, expected)

    def test_the_approval_label_counts_among_other_labels(self) -> None:
        for labels in [("本人承認", "実装"), ("実装", "本人承認"), ("実装", "本人承認", "bug")]:
            with self.subTest(labels=labels):
                code, _ = self.run_main(files=["apps/web/x.ts"], labels=labels, labeled_by=("gunji-m",))
                self.assertEqual(code, 0)

    def test_a_file_list_just_under_the_api_limit_is_read_to_the_end(self) -> None:
        count = g.FILES_API_LIMIT - 1
        code, out = self.run_main(files=[f"docs/{i:05}.md" for i in range(count)])
        self.assertEqual((code, out), (0, "承認が要るパスに触れていない。\n"))
        self.assertEqual(len(self.calls), 2 + 30)

    def test_a_removed_file_in_the_approval_paths_needs_approval(self) -> None:
        code, out = self.run_main(files=["apps/web/x.ts"], status="removed")
        self.assertEqual(code, 1)
        self.assertIn("  apps/web/x.ts\n", out)

    def test_run_as_a_script_the_exit_code_is_the_judgement(self) -> None:
        self.assertEqual(self.run_as_script(self.fake_gh(files=["docs/design.md"])),
                         (0, "承認が要るパスに触れていない。\n"))
        self.assertEqual(self.run_as_script(self.fake_gh(files=["apps/web/x.ts"]))[0], 1)
        self.assertEqual(self.run_as_script(self.fake_gh(files=["docs/design.md"], base_ref="other"))[0], 1)
        self.assertEqual(self.run_as_script(self.fake_gh(files=["docs/design.md"], head_repo=None))[0], 1)
        self.assertEqual(self.run_as_script(self.fake_gh(files=["apps/web/x.ts"], labels=("本人承認",),
                                                         labeled_by=("gunji-m",)))[0], 0)

    def test_run_as_a_script_gh_gets_every_argument(self) -> None:
        self.run_as_script(self.fake_gh(files=["apps/web/x.ts"], labels=("本人承認",), labeled_by=("gunji-m",)))
        self.assertEqual(self.gh_args, [
            ("api", f"repos/{self.REPO}/pulls/7"),
            ("api", f"repos/{self.REPO}/contents/.github/approval-paths?ref=base-sha",
             "-H", "Accept: application/vnd.github.raw"),
            ("api", f"repos/{self.REPO}/pulls/7/files?per_page=100&page=1"),
            ("api", f"repos/{self.REPO}/issues/7/events?per_page=100&page=1"),
        ])

    def test_run_as_a_script_a_failed_read_fails_the_gate(self) -> None:
        for failing in [f"repos/{self.REPO}/pulls/7", f"repos/{self.REPO}/contents/",
                        f"repos/{self.REPO}/pulls/7/files", f"repos/{self.REPO}/issues/7/events"]:
            with self.subTest(failing=failing):
                respond = self.fake_gh(files=["apps/web/x.ts"], labels=("本人承認",), labeled_by=("gunji-m",))
                with self.assertRaises(subprocess.CalledProcessError):
                    self.run_as_script(respond, failing=failing)

    # ここから下は #344 の 6（100 件を超えるラベルの履歴）。履歴は古い順に、100 件ずつ返る。

    CLOSED = {"event": "closed", "actor": {"login": "gunji-m"}}

    def history_pages(self, count: int) -> list[str]:
        return [f"repos/{self.REPO}/issues/7/events?per_page=100&page={page}" for page in range(1, count + 1)]

    def test_a_long_label_history_is_read_to_the_end(self) -> None:
        for count, expected in [(1, 1), (99, 1), (100, 2), (101, 2), (199, 2), (200, 3), (201, 3), (250, 3)]:
            with self.subTest(count=count):
                events = [self.labeled("gunji-m")] + [self.CLOSED] * (count - 1)
                code, _ = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                self.assertEqual(code, 0)
                self.assertEqual(self.calls[3:], self.history_pages(expected))

    def test_the_owners_label_after_the_first_page_of_the_history_passes(self) -> None:
        for count in [101, 150, 200, 201, 250]:
            with self.subTest(count=count):
                events = [self.labeled("someone")] + [self.CLOSED] * (count - 2) + [self.labeled("gunji-m")]
                code, out = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                self.assertEqual((code, out), (0, "承認が要るパスに触れている：\n  apps/web/x.ts\n本人の承認がある。\n"))

    def test_someone_elses_label_after_the_first_page_of_the_history_stops(self) -> None:
        for count in [101, 150, 200, 201, 250]:
            with self.subTest(count=count):
                events = [self.labeled("gunji-m")] + [self.CLOSED] * (count - 2) + [self.labeled("someone")]
                code, out = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                self.assertEqual((code, out), (1, "承認が要るパスに触れている：\n  apps/web/x.ts\n"
                                                  "「本人承認」ラベルを最後に付けたのが本人ではないので止める。\n"))

    def test_the_last_label_in_the_whole_history_decides_at_the_page_borders(self) -> None:
        for count in [100, 101, 200]:
            for position in sorted({0, 98, 99, count - 2, count - 1}):
                for last, expected in [("gunji-m", 0), ("someone", 1)]:
                    with self.subTest(count=count, position=position, last=last):
                        first = "someone" if last == "gunji-m" else "gunji-m"
                        events = [self.CLOSED] * count
                        if position > 0:
                            events[0] = self.labeled(first)
                        events[position] = self.labeled(last)
                        code, _ = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                        self.assertEqual(code, expected)

    def test_other_events_after_the_first_page_do_not_change_the_judgement(self) -> None:
        later = [self.labeled("gunji-m", name="実装"), self.labeled("gunji-m", event="unlabeled"),
                 self.labeled("gunji-m", name="本人承認待ち"), self.CLOSED]
        for who, expected in [("gunji-m", 0), ("someone", 1)]:
            for other in later:
                with self.subTest(who=who, other=other):
                    events = [self.labeled(who)] + [self.CLOSED] * 99 + [other] * 50
                    code, _ = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                    self.assertEqual(code, expected)

    def test_a_label_history_without_the_approval_label_on_any_page_stops(self) -> None:
        events = [self.labeled("gunji-m", name="実装")] * 250
        code, out = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
        self.assertEqual(code, 1)
        self.assertTrue(out.endswith("「本人承認」ラベルを最後に付けたのが本人ではないので止める。\n"))
        self.assertEqual(self.calls[3:], self.history_pages(3))

    def test_a_label_history_longer_than_the_gate_reads_stops(self) -> None:
        limit = g.EVENTS_PAGE_LIMIT * 100
        stopped = "承認が要るパスに触れている：\n  apps/web/x.ts\nラベルの履歴を読み切れなかったので止める。\n"
        for count, expected in [(limit - 1, 0), (limit, 1), (limit + 1, 1)]:
            with self.subTest(count=count):
                events = [self.CLOSED] * (count - 1) + [self.labeled("gunji-m")]
                code, out = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                self.assertEqual(code, expected)
                self.assertEqual(self.calls[3:], self.history_pages(g.EVENTS_PAGE_LIMIT))
                if expected:
                    self.assertEqual(out, stopped)
        events = [self.labeled("gunji-m")] * (limit + 1)
        self.assertEqual(self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events), (1, stopped))

    def test_the_number_of_history_pages_the_gate_reads_is_fixed(self) -> None:
        self.assertEqual(g.EVENTS_PAGE_LIMIT, 100)

    def test_run_as_a_script_a_failed_read_of_a_later_history_page_fails_the_gate(self) -> None:
        for page in [2, 3]:
            with self.subTest(page=page):
                events = [self.labeled("gunji-m")] + [self.CLOSED] * 249
                respond = self.fake_gh(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                with self.assertRaises(subprocess.CalledProcessError):
                    self.run_as_script(respond, failing=f"repos/{self.REPO}/issues/7/events?per_page=100&page={page}")

    def test_run_as_a_script_a_long_label_history_decides_the_exit_code(self) -> None:
        for last, expected in [("gunji-m", 0), ("someone", 1)]:
            with self.subTest(last=last):
                first = "someone" if last == "gunji-m" else "gunji-m"
                events = [self.labeled(first)] + [self.CLOSED] * 148 + [self.labeled(last)]
                respond = self.fake_gh(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                self.assertEqual(self.run_as_script(respond)[0], expected)
                self.assertEqual(self.calls[3:], self.history_pages(2))


if __name__ == "__main__":
    unittest.main()
