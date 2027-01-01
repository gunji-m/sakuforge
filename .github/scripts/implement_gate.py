"""`実装` ラベルが付いた Issue を、実装役に渡してよいかを判定する（#327）。

入力は環境変数で受け取り、GitHub の API は gh で読む。結果は GITHUB_OUTPUT に書く。
- result=run：実装役を動かす
- result=skip：実装役を動かさずに終わる（ラベルを付けたのが本人でない。ボット自身が付けた場合を含む）。
  コメントはせず、`実装` ラベルだけを外す（外すのはワークフロー）
- result=refuse：PR を出さずに、reason を Issue にコメントし、`実装` ラベルを外して終わる（外すのはワークフロー）

判定は main にあるこのファイルとワークフローの定義で行う。Issue の本文やコメントに書かれた文では変えない。
"""

import json
import os
import re
import subprocess
import sys
from urllib.parse import quote

OWNER = "gunji-m"
LABEL = "実装"
BLOCKING_LABELS = ["作業：本人", "保留"]
MAX_IN_PROGRESS = 5


def gh(*args: str) -> str:
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def gh_pages(path: str) -> list[dict]:
    items: list[dict] = []
    page = 1
    while True:
        sep = "&" if "?" in path else "?"
        batch = json.loads(gh("api", f"{path}{sep}per_page=100&page={page}"))
        items.extend(batch)
        if len(batch) < 100:
            return items
        page += 1


def has_checkable_conditions(body: str) -> bool:
    """「## 完了条件」の節に、文のあるチェックの付いていない項目が 1 つ以上あるか。

    `- [ ]` と同じ行に文が要る。HTMLコメントは文として数えない。
    """
    match = re.search(r"^##\s*完了条件\s*$(.*?)(?=^##\s|\Z)", body, re.M | re.S)
    if not match:
        return False
    # コメントは節の中だけで除く（概要に文字として書いた `<!--` が、完了条件まで隠さないため）
    section = re.sub(r"<!--.*?(?:-->|\Z)", "", match.group(1), flags=re.S)
    return bool(re.search(r"^[ \t]*- \[ \][ \t]+\S", section, re.M))


def handles_issue(pr: dict, number: int) -> bool:
    """Open の PR が、この Issue を扱っているか（本文の Closes 等、または branch 名の番号）。"""
    body = pr.get("body") or ""
    if re.search(rf"\b(close[sd]?|fix(e[sd])?|resolve[sd]?):?\s+#{number}\b", body, re.I):
        return True
    return re.match(rf"^[a-z]+/{number}-", pr["head"]["ref"]) is not None


def judge(repo: str, number: int, sender: str, sender_type: str) -> tuple[str, str]:
    if sender != OWNER or sender_type != "User":
        return "skip", f"ラベルを付けたのが本人ではない（{sender}）"
    return check_issue(repo, number)


def check_issue(repo: str, number: int) -> tuple[str, str]:
    """Issueが着手の条件を満たすか。方針による自動着手（plan_gate.py）も同じ条件を使う。"""
    issue = json.loads(gh("api", f"repos/{repo}/issues/{number}"))
    if "pull_request" in issue:
        return "skip", "PR に付いたラベルは扱わない"
    if issue["state"] != "open":
        return "refuse", "Issue が Open ではない"
    if issue["user"]["login"] != OWNER:
        return "refuse", "本人が書いた Issue ではない（本人以外が書いた文は指示として扱わない）"

    labels = {label["name"] for label in issue["labels"]}
    blocking = [name for name in BLOCKING_LABELS if name in labels]
    if blocking:
        return "refuse", f"着手しないラベルが付いている（{'、'.join(blocking)}）"

    if not has_checkable_conditions(issue.get("body") or ""):
        return "refuse", "本文の「## 完了条件」に、確かめられる項目（`- [ ]`）が無い"

    open_prs = [pr for pr in gh_pages(f"repos/{repo}/pulls?state=open") if handles_issue(pr, number)]
    if open_prs:
        listed = "、".join(f"#{pr['number']}" for pr in open_prs)
        return "refuse", f"この Issue を扱う Open の PR がすでにある（{listed}）"

    # 自動着手では、判定の時点でまだラベルが付いていないので、対象のIssueを必ず数に入れる
    in_progress = {number} | {
        i["number"]
        for i in gh_pages(f"repos/{repo}/issues?state=open&labels={quote(LABEL)}")
        if "pull_request" not in i
    }
    if len(in_progress) > MAX_IN_PROGRESS:
        return "refuse", f"`{LABEL}` が付いた Open の Issue が {MAX_IN_PROGRESS} 件を超えている（{len(in_progress)} 件）"

    return "run", "拾う条件に合う"


def main() -> int:
    repo = os.environ["REPO"]
    number = int(os.environ["ISSUE_NUMBER"])
    result, reason = judge(repo, number, os.environ["SENDER"], os.environ["SENDER_TYPE"])
    print(f"{result}: {reason}")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        out.write(f"result={result}\n")
        out.write(f"reason={reason}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
