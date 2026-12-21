"""approval_gate.py のパスの判定のテスト（#348）。実物の `.github/approval-paths` を読んで確かめる。

CI の validate で `python3 -I -m unittest discover -s .github/scripts -p 'test_*.py'` として走る。
"""

import unittest
from pathlib import Path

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


if __name__ == "__main__":
    unittest.main()
