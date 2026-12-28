"""PR の更新が main の取り込みだけなら、前の自動レビューの合格を使い回してよいと判定する（#345）。

main が進むたびに、開いている PR は main を取り込み直す。PR の変更の中身が同じでも `claude-review` が走り直し、
本人の Claude の枠を使うので、中身が変わっていないときだけレビューを省く。

使い回すのは、次がすべてそろったときだけ。1 つでも違うか、確かめられなければ、レビューする。
- 更新の前の commit で `claude-review` が成功している
- 更新で増えたのが、main にある commit と、merge commit だけ
- 増えた merge commit の中身が、git が自動で merge した結果と同じ（競合を直したときや、変更を混ぜたときは違う）
- main との差分が、更新の前と後で同じ

入力は環境変数で受け取る。使い回してよいときだけ、GITHUB_OUTPUT に reuse=true を書く。
"""

import json
import os
import re
import subprocess
import sys

CHECK_NAME = "claude-review"


def run(*args: str) -> bytes:
    return subprocess.run(args, check=True, capture_output=True).stdout


def passed_before(repo: str, sha: str) -> bool:
    """sha の `claude-review` が、GitHub Actions の実行で、すべて成功で終わっているか。"""
    reply = json.loads(run("gh", "api", f"repos/{repo}/commits/{sha}/check-runs?check_name={CHECK_NAME}&per_page=100"))
    runs = reply["check_runs"]
    return (
        bool(runs)
        and reply["total_count"] == len(runs)
        and all(r["app"]["slug"] == "github-actions" and r["conclusion"] == "success" for r in runs)
    )


def only_merged_base(base: str, before: str, head: str) -> bool:
    """before から head までに増えたのが、base にある commit と merge commit だけか。"""
    if run("git", "rev-list", "--max-count=1", before, f"^{head}").strip():
        return False  # before が head に含まれない（force push など）
    return not run("git", "rev-list", "--no-merges", "--max-count=1", head, f"^{before}", f"^{base}").strip()


def merges_are_automatic(base: str, before: str, head: str) -> bool:
    """before から head までに増えた merge commit が、どれも手を加えない自動の merge の結果か。

    差分の比較では行番号を除くので、同じ形の別の場所へ変更を移しても気づけない。それをここで見つける。
    """
    commits = run("git", "rev-list", "--merges", "--parents", head, f"^{before}", f"^{base}").decode().splitlines()
    for line in commits:
        commit, *parents = line.split()
        if len(parents) != 2:
            return False
        try:
            merged = run("git", "merge-tree", "--write-tree", *parents)
        except subprocess.CalledProcessError:
            return False  # 競合している
        if merged.strip() != run("git", "rev-parse", f"{commit}^{{tree}}").strip():
            return False
    return True


def normalize(diff: bytes) -> bytes:
    """差分から、main が進むだけで変わるもの（行番号、ファイル全体のハッシュ）を除く。バイナリの差分はそのまま残す。"""
    sections = re.split(rb"(?m)^(?=diff --git )", diff)
    out = []
    for section in sections:
        if b"\nGIT binary patch\n" not in section:
            section = re.sub(rb"(?m)^index [0-9a-f]+\.\.[0-9a-f]+", b"index", section)
            section = re.sub(rb"(?m)^@@ -\d+(,\d+)? \+\d+(,\d+)? @@.*$", rb"@@ \1 \2 @@", section)
        out.append(section)
    return b"".join(out)


def change(base: str, head: str) -> bytes:
    """head が base から分かれた後の変更。"""
    return normalize(run(
        "git", "diff", "--binary", "--full-index", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv",
        f"{base}...{head}",
    ))


def can_reuse(repo: str, base: str, before: str, head: str) -> bool:
    if not passed_before(repo, before):
        print("更新の前の commit で、レビューが合格していない。")
        return False
    if not only_merged_base(base, before, head):
        print("main の取り込みのほかに、新しい commit がある。")
        return False
    if not merges_are_automatic(base, before, head):
        print("main の取り込みで、競合を直したか、ほかの変更が入っている。")
        return False
    old, new = change(base, before), change(base, head)
    if not new or old != new:
        print("main との差分が、更新の前と同じではない。")
        return False
    return True


def main() -> int:
    if not can_reuse(os.environ["REPO"], os.environ["BASE_SHA"], os.environ["BEFORE_SHA"], os.environ["HEAD_SHA"]):
        print("レビューする。")
        return 0
    print("main を取り込んだだけで、PR の変更は前に合格したものと同じ。前の合格を使い、レビューを省く。")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
        f.write("reuse=true\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
