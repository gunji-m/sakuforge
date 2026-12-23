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
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from urllib.parse import parse_qs, unquote, urlsplit

import approval_gate as g

ROOT = Path(__file__).resolve().parents[2]
GITHUB_DIR = ROOT / ".github"
APPROVAL_PATHS = GITHUB_DIR / "approval-paths"
WORKFLOW = GITHUB_DIR / "workflows" / "approval-gate.yml"


def why_ineffective(line: str) -> str | None:
    """承認のパスの 1 行が、書いたとおりに効かない書き方なら、その理由を返す。注記と空の行は None。"""
    line = line.strip()
    if not line or line.startswith("#"):
        return None
    pattern = line.removeprefix("!")
    if not pattern or pattern != pattern.strip() or pattern.startswith("!"):
        return "`!` の後にパスが無い"
    if " #" in pattern or "\t#" in pattern:
        return "行の途中の注記"
    if re.search(r"[\[\]{}\\]", pattern):
        return "使えない記号"
    if pattern.endswith("/"):
        return "末尾の `/`"
    segments = pattern.removeprefix("/").split("/")
    if any(segment in ("", ".", "..") for segment in segments):
        return "空か `.` の階層"
    if any("**" in segment and segment != "**" for segment in segments):
        return "`/` で区切っていない `**`"
    return None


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


    def test_every_line_is_written_in_a_form_that_takes_effect(self) -> None:
        for number, line in enumerate(APPROVAL_PATHS.read_text(encoding="utf-8").splitlines(), start=1):
            with self.subTest(number=number, line=line):
                self.assertIsNone(why_ineffective(line))

    def test_a_line_that_names_a_folder_covers_the_files_in_it(self) -> None:
        for line in APPROVAL_PATHS.read_text(encoding="utf-8").splitlines():
            path = line.strip().removeprefix("!").strip("/")
            if path and not path.startswith("#") and (GITHUB_DIR.parent / path).is_dir():
                with self.subTest(line=line):
                    self.assertEqual(self.needs(f"{path}/x"), not line.startswith("!"))


class RuleFormTest(unittest.TestCase):
    def test_forms_that_do_not_take_effect_are_found(self) -> None:
        for line in ["docs/", "!docs/", "/", "!", "! docs/x.md", "!!docs/x.md", "docs/x.md # why", "docs/x.md\t# why",
                     "docs/[ab].md", "docs/{a,b}.md", "docs/a\\*.md", "\\#x", "./docs/x.md", "docs/../x.md", "docs//x.md",
                     "//docs/x.md", "docs/**.md", "docs**", "docs/***"]:
            with self.subTest(line=line):
                self.assertIsNotNone(why_ineffective(line))

    def test_forms_the_judgement_supports_are_accepted(self) -> None:
        for line in ["", "   ", "# x/", "#x", "docs/**", "!**/*.test.ts", "**/.claude/**", ".claude", "/top.md",
                     "docs/*.md", "docs/a?c.md", "vite.config.*", "docs/a b.md", "docs/a#b.md", "  docs/x.md  \r"]:
            with self.subTest(line=line):
                self.assertIsNone(why_ineffective(line))


class RulesTest(unittest.TestCase):
    def test_the_whole_name_is_compared_whatever_characters_it_has(self) -> None:
        rules = g.load_rules("*\n!docs/**/*.test.ts\n")
        for path in ["a\nb/x.ts", "docs/x\n/y.ts", "docs/x.test.ts\n", "x\n"]:
            with self.subTest(path=path):
                self.assertTrue(g.needs_approval(path, rules))
        self.assertFalse(g.needs_approval("docs/x.test.ts", rules))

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
    ENV = {"REPO": REPO, "PR_NUMBER": "7", "BASE_SHA": "base-sha", "HEAD_SHA": "head-sha"}
    SAME_REPO = {"full_name": REPO}
    BRANCH = "fix/7-a&b#c"
    PUSHED_AT = "2026-01-02T03:04:05Z"
    AFTER_PUSH = "2026-01-02T03:04:06Z"
    ACTIVITY = f"repos/{REPO}/activity?ref=refs%2Fheads%2Ffix%2F7-a%26b%23c&direction=desc&per_page=1"

    def fake_gh(self, *, files: list[str], base_ref: str = "main", changed_files: int | None = None,
                labels: tuple[str, ...] = (), labeled_by: tuple[str, ...] = (),
                listed: int | None = None, renamed_from: dict[str, str] | None = None,
                head_repo: object = SAME_REPO, events: list[dict] | None = None,
                without_changed_files: bool = False, status: str = "modified",
                head_sha: str = "head-sha", pushes: list[dict] | None = None,
                later_head_sha: str | None = None, later_base_ref: str | None = None):
        """gh の代わりに、合成の応答を返す関数を作る。呼び出しの引数は self.gh_args に残す。

        listed は、ファイル一覧の API が返す件数の上限（読み切れない場合を作る）。
        renamed_from は、改名した項目の「今の名前: 前の名前」。
        events を渡すと、labeled_by の代わりに、その履歴をそのまま返す。
        status は、一覧の各項目の変更の種類。
        head_sha は、PR の今の先頭の commit。pushes は、branch への push の記録（新しい順）。
        later_head_sha と later_base_ref は、PR を 2 回目に読んだときの先頭の commit と向き先（無ければ 1 回目と同じ）。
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
            "head": {"repo": head_repo, "ref": self.BRANCH, "sha": head_sha},
            "base": {"ref": base_ref, "repo": {"default_branch": "main"}},
            "labels": [{"name": name} for name in labels],
            "changed_files": len(files) if changed_files is None else changed_files,
        }
        if without_changed_files:
            del pr["changed_files"]
        served = files if listed is None else files[:listed]
        if events is None:
            events = [self.labeled(who) for who in labeled_by]
        if pushes is None:
            pushes = [self.pushed()]
        self.gh_args: list[tuple[str, ...]] = []

        def respond(*args: str) -> str:
            path = args[1]
            is_pr = path == f"repos/{self.REPO}/pulls/7"
            # PR だけは、判定の前と、一覧を読み終えた後の 2 回読む
            if self.gh_args.count(args) >= (2 if is_pr else 1):
                raise AssertionError(f"同じ呼び出しを繰り返した：{path}")
            self.gh_args.append(args)
            if is_pr:
                if self.gh_args.count(args) == 1:
                    return json.dumps(pr)
                return json.dumps(pr | {
                    "head": pr["head"] | {"sha": later_head_sha or head_sha},
                    "base": pr["base"] | {"ref": later_base_ref or base_ref},
                })
            if path.startswith(f"repos/{self.REPO}/contents/.github/approval-paths?ref=base-sha"):
                return self.RULES
            if path.startswith(f"repos/{self.REPO}/pulls/7/files?"):
                return json.dumps([entry(name) for name in page_of(served, path)])
            if path.startswith(f"repos/{self.REPO}/issues/7/events"):
                return json.dumps(page_of(events, path))
            if path.startswith(f"repos/{self.REPO}/activity?"):
                query = parse_qs(urlsplit(path).query)
                self.assertEqual(query["ref"], [f"refs/heads/{self.BRANCH}"])
                self.assertEqual(query["direction"], ["desc"])
                return json.dumps(page_of(pushes, path))
            raise AssertionError(path)

        return respond

    @staticmethod
    def labeled(who: str, name: str = "本人承認", event: str = "labeled", at: str = AFTER_PUSH,
                app: dict | None = None) -> dict:
        return {"event": event, "label": {"name": name}, "actor": {"login": who}, "created_at": at,
                "performed_via_github_app": app}

    @staticmethod
    def pushed(after: str = "head-sha", at: str = PUSHED_AT) -> dict:
        return {"activity_type": "push", "after": after, "timestamp": at}

    @property
    def calls(self) -> list[str]:
        return [args[1] for args in self.gh_args]

    @property
    def history_calls(self) -> list[str]:
        return [path for path in self.calls if path.startswith(f"repos/{self.REPO}/issues/7/events")]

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
            f"repos/{self.REPO}/pulls/7",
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
                self.assertEqual(self.calls[2:], [*pages(expected), f"repos/{self.REPO}/pulls/7"])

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
                    f"repos/{self.REPO}/pulls/7",
                ])

    def test_the_label_history_is_read_for_this_pr(self) -> None:
        self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), labeled_by=("gunji-m",))
        self.assertEqual(self.gh_args[4:], [
            ("api", f"repos/{self.REPO}/issues/7/events?per_page=100&page=1"),
            ("api", self.ACTIVITY),
        ])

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

    def test_only_a_label_added_by_hand_counts_as_approval(self) -> None:
        by_hand = self.labeled("gunji-m")
        via_app = self.labeled("gunji-m", app={"slug": "some-app"})
        unknown = {key: value for key, value in by_hand.items() if key != "performed_via_github_app"}
        other_via_app = self.labeled("gunji-m", name="開発", app={"slug": "some-app"})
        for name, events, expected in [
            ("by hand", [by_hand], 0),
            ("via an app", [via_app], 1),
            ("via an app without details", [self.labeled("gunji-m", app={})], 1),
            ("not recorded", [unknown], 1),
            ("via an app, then by hand", [via_app, by_hand], 0),
            ("by hand, then via an app", [by_hand, via_app], 1),
            ("another label via an app after the approval", [by_hand, other_via_app], 0),
        ]:
            with self.subTest(name=name):
                code, out = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                self.assertEqual(code, expected)
                if expected:
                    self.assertEqual(out, "承認が要るパスに触れている：\n  apps/web/x.ts\n"
                                          "「本人承認」ラベルを本人が自分の手で付けたと確かめられないので止める。"
                                          "本人が GitHub の画面でラベルを外して付け直す。\n")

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
        self.assertEqual(len(self.calls), 2 + 30 + 1)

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
            ("api", f"repos/{self.REPO}/pulls/7"),
            ("api", f"repos/{self.REPO}/issues/7/events?per_page=100&page=1"),
            ("api", self.ACTIVITY),
        ])

    def test_run_as_a_script_a_failed_read_fails_the_gate(self) -> None:
        for failing in [f"repos/{self.REPO}/pulls/7", f"repos/{self.REPO}/contents/",
                        f"repos/{self.REPO}/pulls/7/files", f"repos/{self.REPO}/issues/7/events",
                        f"repos/{self.REPO}/activity"]:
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
                self.assertEqual(self.history_calls, self.history_pages(expected))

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
        self.assertEqual(self.history_calls, self.history_pages(3))

    def test_a_label_history_longer_than_the_gate_reads_stops(self) -> None:
        limit = g.EVENTS_PAGE_LIMIT * 100
        stopped = "承認が要るパスに触れている：\n  apps/web/x.ts\nラベルの履歴を読み切れなかったので止める。\n"
        for count, expected in [(limit - 1, 0), (limit, 1), (limit + 1, 1)]:
            with self.subTest(count=count):
                events = [self.CLOSED] * (count - 1) + [self.labeled("gunji-m")]
                code, out = self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), events=events)
                self.assertEqual(code, expected)
                self.assertEqual(self.history_calls, self.history_pages(g.EVENTS_PAGE_LIMIT))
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
                self.assertEqual(self.history_calls, self.history_pages(2))

    # ここから下は #344 の 3（PR が更新された後の承認）。

    STOPPED_AS_STALE = ("承認が要るパスに触れている：\n  apps/web/x.ts\n"
                        "承認の後に PR が更新されたので止める。本人が「本人承認」ラベルを付け直す。\n")

    def judge(self, **scenario) -> tuple[int, str]:
        return self.run_main(files=["apps/web/x.ts"], labels=("本人承認",), **scenario)

    def test_only_an_approval_after_the_last_push_counts(self) -> None:
        for at, expected in [("2026-01-02T03:04:06Z", 0), ("2026-01-03T00:00:00Z", 0), ("2027-01-01T00:00:00Z", 0),
                             ("2026-01-02T03:04:05Z", 1), ("2026-01-02T03:04:04Z", 1), ("2025-12-31T23:59:59Z", 1)]:
            with self.subTest(at=at):
                code, out = self.judge(events=[self.labeled("gunji-m", at=at)])
                self.assertEqual(code, expected)
                if expected:
                    self.assertEqual(out, self.STOPPED_AS_STALE)

    def test_the_times_are_compared_as_times(self) -> None:
        for at, expected in [("2026-01-02T12:04:06+09:00", 0), ("2026-01-02T12:04:05+09:00", 1),
                             ("2026-01-02T03:04:05.500Z", 0)]:
            with self.subTest(at=at):
                self.assertEqual(self.judge(events=[self.labeled("gunji-m", at=at)])[0], expected)

    def test_the_last_approval_is_the_one_compared_with_the_push(self) -> None:
        old, new = "2026-01-02T03:04:04Z", "2026-01-02T03:04:06Z"
        removed = self.labeled("gunji-m", event="unlabeled")
        self.assertEqual(self.judge(events=[self.labeled("gunji-m", at=old), removed,
                                            self.labeled("gunji-m", at=new)])[0], 0)
        self.assertEqual(self.judge(events=[self.labeled("gunji-m", at=old),
                                            self.labeled("gunji-m", name="実装", at=new)]), (1, self.STOPPED_AS_STALE))

    def test_the_newest_push_is_the_one_compared_with_the_approval(self) -> None:
        older = self.pushed(after="older-sha", at="2026-01-01T00:00:00Z")
        again = self.pushed(at="2026-01-01T00:00:00Z")
        self.assertEqual(self.judge(labeled_by=("gunji-m",), pushes=[self.pushed(), older])[0], 0)
        self.assertEqual(self.judge(events=[self.labeled("gunji-m", at="2026-01-02T00:00:00Z")],
                                    pushes=[self.pushed(), again]), (1, self.STOPPED_AS_STALE))

    def test_a_push_record_that_does_not_show_the_head_stops(self) -> None:
        for pushes in [[], [self.pushed(after="other-sha")], [self.pushed(after="other-sha"), self.pushed()],
                       [self.pushed(after="0" * 40)]]:
            with self.subTest(pushes=pushes):
                code, out = self.judge(labeled_by=("gunji-m",), pushes=pushes)
                self.assertEqual((code, out), (1, "承認が要るパスに触れている：\n  apps/web/x.ts\n"
                                                  "最後の push の時刻を確かめられなかったので止める。"
                                                  "本人が「本人承認」ラベルを付け直すと、判定し直す。\n"))

    def test_an_unreadable_time_fails_the_gate(self) -> None:
        for scenario in [{"events": [self.labeled("gunji-m", at="")]},
                         {"events": [self.labeled("gunji-m")], "pushes": [self.pushed(at="yesterday")]}]:
            with self.subTest(scenario=scenario), self.assertRaises(ValueError):
                self.judge(**scenario)

    def test_an_approval_before_the_pr_was_reopened_or_retargeted_does_not_count(self) -> None:
        for event in ["reopened", "base_ref_changed", "automatic_base_change_succeeded",
                      "head_ref_force_pushed", "head_ref_restored"]:
            update = {"event": event, "actor": {"login": "gunji-m"}}
            for name, events, expected in [
                ("after the approval", [self.labeled("gunji-m"), update], 1),
                ("after the approval, then another event", [self.labeled("gunji-m"), update, self.CLOSED], 1),
                ("between two approvals", [self.labeled("gunji-m"), update, self.labeled("gunji-m")], 0),
                ("before the approval", [update, self.labeled("gunji-m")], 0),
                ("on a later page", [self.labeled("gunji-m")] + [self.CLOSED] * 120 + [update], 1),
            ]:
                with self.subTest(event=event, name=name):
                    code, out = self.judge(events=events)
                    self.assertEqual(code, expected)
                    if expected:
                        self.assertEqual(out, self.STOPPED_AS_STALE)

    def test_a_pr_updated_after_the_check_started_stops_before_the_judgement(self) -> None:
        for files in [["docs/design.md"], ["apps/web/x.ts"]]:
            with self.subTest(files=files):
                code, out = self.run_main(files=files, head_sha="newer-sha",
                                          labels=("本人承認",), labeled_by=("gunji-m",))
                self.assertEqual((code, out), (1, "このチェックが動き始めた後に PR が更新されたので止める。"
                                                  "新しい commit のチェックで判定する。\n"))
                self.assertEqual(self.calls, [f"repos/{self.REPO}/pulls/7"])

    def test_a_pr_updated_while_the_gate_reads_it_stops(self) -> None:
        for files in [["docs/design.md"], ["apps/web/x.ts"], [f"docs/{i:03}.md" for i in range(150)]]:
            for later in [{"later_head_sha": "newer-sha"}, {"later_base_ref": "other"}]:
                with self.subTest(files=len(files), first=files[0], later=later):
                    code, out = self.run_main(files=files, labels=("本人承認",), labeled_by=("gunji-m",), **later)
                    self.assertEqual((code, out), (1, "判定の途中で PR が更新されたので止める。"
                                                      "新しい commit か、閉じて開き直したときのチェックで判定する。\n"))
                    self.assertEqual(self.calls[-1], f"repos/{self.REPO}/pulls/7")


class WorkflowTest(unittest.TestCase):
    """approval-gate.yml の決まり。YAML を読む道具は標準に無いので、文字のまま確かめる。"""

    def setUp(self) -> None:
        self.text = WORKFLOW.read_text(encoding="utf-8")
        self.code = "\n".join(line for line in self.text.splitlines() if not line.lstrip().startswith("#"))

    def block(self, header: str) -> str:
        """header の行より深く字下げした、続きの行。"""
        lines = self.code.splitlines()
        start = lines.index(header)
        depth = len(header) - len(header.lstrip())
        body = []
        for line in lines[start + 1:]:
            if line.strip() and len(line) - len(line.lstrip()) <= depth:
                break
            body.append(line)
        return "\n".join(body)

    def scripts(self) -> list[str]:
        """run: の中身（1 行のものと、`|` で続くもの）。"""
        found = re.findall(r"^( *)run: (?:\|\n((?:\1 +.*\n|\n)+)|([^|>\n].*)\n)", self.code + "\n", re.M)
        self.assertEqual(len(found), len(re.findall(r"\brun:", self.code)))
        return [re.sub(rf"^{indent}  ", "", body, flags=re.M) or line for indent, body, line in found]

    def test_the_gate_runs_on_every_update_of_a_pr_into_main(self) -> None:
        self.assertEqual(self.block("on:").rstrip().splitlines(), [
            "  pull_request:",
            "    types: [opened, synchronize, reopened, labeled, unlabeled, ready_for_review]",
            "    branches: [main]",
        ])

    def test_the_required_check_is_one_job_that_is_never_skipped(self) -> None:
        jobs = self.block("jobs:")
        self.assertEqual(re.findall(r"^  (\S+):$", jobs, re.M), ["approval-gate"])
        self.assertIn("\n    name: approval-gate\n", jobs)
        self.assertIsNone(re.search(r"^    if:", jobs, re.M))
        self.assertNotIn("continue-on-error", self.code)
        self.assertNotIn("paths", self.block("on:"))

    def test_the_token_has_only_what_the_gate_uses_and_no_secret_is_passed(self) -> None:
        self.assertEqual(self.block("permissions:").split("\n"), ["  contents: read", "  pull-requests: write", "  issues: write", ""])
        self.assertEqual(self.code.count("permissions:"), 1)
        self.assertNotIn("secrets", self.code)

    def test_only_the_scripts_of_the_base_are_checked_out(self) -> None:
        self.assertEqual(self.code.count("uses:"), 1)
        self.assertEqual(self.block("        with:").split("\n"), [
            "          ref: ${{ github.event.pull_request.base.sha }}", "          persist-credentials: false",
            "          sparse-checkout: .github/scripts", ""])

    def test_values_from_the_pr_reach_the_shell_only_as_environment_variables(self) -> None:
        for script in self.scripts():
            self.assertNotIn("${{", script)

    def test_a_running_check_is_not_cancelled_and_each_pr_waits_only_for_itself(self) -> None:
        self.assertEqual(self.block("concurrency:").split("\n"), [
            "  group: approval-gate-${{ github.event.pull_request.number }}",
            "  cancel-in-progress: false", ""])

    def test_the_job_is_three_steps_in_this_order(self) -> None:
        self.assertEqual([line for line in self.block("    steps:").splitlines() if line.startswith("      - ")], [
            "      - name: Drop stale approval when the PR is updated",
            "      - name: Check out base branch scripts",
            "      - name: Judge",
        ])

    def test_the_approval_is_dropped_on_new_commits_and_on_reopening(self) -> None:
        step = self.block("      - name: Drop stale approval when the PR is updated")
        self.assertEqual(step.partition("        run: |\n")[0].splitlines(), [
            "        if: >-",
            "          (github.event.action == 'synchronize' || github.event.action == 'reopened') &&",
            "          github.event.pull_request.head.repo.full_name == github.repository",
            "        env:",
            "          GH_TOKEN: ${{ github.token }}",
            "          REPO: ${{ github.repository }}",
            "          PR_NUMBER: ${{ github.event.pull_request.number }}",
        ])

    def run_drop(self, status: int, reply: str) -> tuple[int, str, str]:
        """承認を外す step を、合成の応答を返す gh で走らせる。（終了コード、出力、gh に渡った引数）を返す。"""
        with tempfile.TemporaryDirectory() as folder:
            gh = Path(folder, "gh")
            gh.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > "$GH_ARGS"\necho "$GH_REPLY" >&2\nexit "$GH_STATUS"\n')
            gh.chmod(0o755)
            args = Path(folder, "args")
            env = {"PATH": f"{folder}:{os.environ['PATH']}", "REPO": "o/r", "PR_NUMBER": "7",
                   "GH_ARGS": str(args), "GH_REPLY": reply, "GH_STATUS": str(status)}
            done = subprocess.run(["bash", "-e", "-c", self.scripts()[0]], env=env, capture_output=True, text=True)
            return done.returncode, done.stdout, args.read_text(encoding="utf-8")

    def test_dropping_the_approval_removes_the_label_the_gate_reads(self) -> None:
        code, _, args = self.run_drop(0, "")
        self.assertEqual(code, 0)
        self.assertEqual(unquote(args), f"api\n-X\nDELETE\nrepos/o/r/issues/7/labels/{g.APPROVAL_LABEL}\n")

    def test_only_a_missing_label_lets_a_failed_drop_continue(self) -> None:
        for reply, expected in [("gh: Label does not exist (HTTP 404)", 0),
                                ("gh: Resource not accessible by integration (HTTP 403)", 1),
                                ("gh: Server Error (HTTP 500)", 1), ("gh: Bad gateway (HTTP 502)", 1),
                                ("error connecting to api.github.com", 1), ("404", 1), ("", 1)]:
            with self.subTest(reply=reply):
                self.assertEqual(self.run_drop(1, reply)[0], expected)

    def test_the_judge_step_always_runs_the_script_on_the_pr_of_the_event(self) -> None:
        self.assertEqual(self.block("      - name: Judge").rstrip().splitlines(), [
            "        env:",
            "          GH_TOKEN: ${{ github.token }}",
            "          REPO: ${{ github.repository }}",
            "          PR_NUMBER: ${{ github.event.pull_request.number }}",
            "          BASE_SHA: ${{ github.event.pull_request.base.sha }}",
            "          HEAD_SHA: ${{ github.event.pull_request.head.sha }}",
            "        run: python3 -I .github/scripts/approval_gate.py",
        ])


if __name__ == "__main__":
    unittest.main()
