"""PR が本人の承認を要るかを判定し、要るなら承認のラベルがあるかを確かめる。

入力は環境変数で受け取り、GitHub の API は gh で読む。結果は終了コードで返す（0：merge してよい、1：止める）。
承認は、本人が自分の手で付け、最後の push と、下の RENEWING_EVENTS のどれよりも後に付いたものだけを数える（#344）。
"""

import json
import os
import re
import subprocess
import sys
from datetime import datetime
from urllib.parse import quote

OWNER = "gunji-m"
APPROVAL_LABEL = "本人承認"
# PR のファイル一覧の API が返す件数の上限。ここに届いたら、一覧を読み切れていないものとして扱う。
FILES_API_LIMIT = 3000
# ラベルの履歴を読むページ数の上限（1 ページは 100 件）。ここまで読んでも終わらなければ、履歴を読み切れていないものとして扱う。
EVENTS_PAGE_LIMIT = 100
# PR の中身か向き先が変わりうる出来事（PR の履歴の event の名前）。これより前の承認は数えない。
RENEWING_EVENTS = frozenset({
    "reopened",
    "base_ref_changed",
    "automatic_base_change_succeeded",
    "head_ref_force_pushed",
    "head_ref_restored",
})


def gh(*args: str) -> str:
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def glob_to_regex(pattern: str) -> re.Pattern[str]:
    anchored = "/" in pattern.rstrip("/")
    i, out = 0, ""
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out += "(?:.*/)?"
            i += 3
        elif pattern.startswith("**", i):
            out += ".*"
            i += 2
        elif pattern[i] == "*":
            out += "[^/]*"
            i += 1
        elif pattern[i] == "?":
            out += "[^/]"
            i += 1
        else:
            out += re.escape(pattern[i])
            i += 1
    prefix = "" if anchored else "(?:.*/)?"
    return re.compile(prefix + out.lstrip("/") + r"\Z", re.DOTALL)


def load_rules(text: str) -> list[tuple[bool, re.Pattern[str]]]:
    rules = []
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        negate = line.startswith("!")
        rules.append((negate, glob_to_regex(line[1:] if negate else line)))
    return rules


def needs_approval(path: str, rules: list[tuple[bool, re.Pattern[str]]]) -> bool:
    hit = False
    for negate, rx in rules:
        if rx.match(path):
            hit = not negate
    return hit


def targets_default_branch(pr: dict) -> bool:
    """PR の向き先が、リポジトリの既定の branch か。分からないときは False。"""
    base = pr.get("base") or {}
    default_branch = (base.get("repo") or {}).get("default_branch")
    return bool(default_branch) and base.get("ref") == default_branch


def file_list_is_complete(read_count: int, changed_files: object) -> bool:
    """PR のファイル一覧を読み切れたか。件数が PR の changed_files と合い、API の上限に届いていないこと。"""
    return type(changed_files) is int and read_count == changed_files and read_count < FILES_API_LIMIT


def read_events(repo: str, number: str) -> list[dict] | None:
    """PR の履歴を、古い順に最後のページまで読む。読み切れないときは None。"""
    events: list[dict] = []
    for page in range(1, EVENTS_PAGE_LIMIT + 1):
        batch = json.loads(gh("api", f"repos/{repo}/issues/{number}/events?per_page=100&page={page}"))
        events.extend(batch)
        if len(batch) < 100:
            return events
    return None


def last_push_time(repo: str, branch: str, head_sha: str) -> datetime | None:
    """branch への最後の push の時刻。その push の先頭が head_sha でないとき（記録が無いときも）は None。"""
    ref = quote(f"refs/heads/{branch}", safe="")
    pushes = json.loads(gh("api", f"repos/{repo}/activity?ref={ref}&direction=desc&per_page=1"))
    if not pushes or pushes[0]["after"] != head_sha:
        return None
    return datetime.fromisoformat(pushes[0]["timestamp"])


def added_by_hand(event: dict) -> bool:
    """ラベルが、GitHub App を通さずに付いたか。どちらとも分からないときは False。"""
    return "performed_via_github_app" in event and event["performed_via_github_app"] is None


def main() -> int:
    repo = os.environ["REPO"]
    number = os.environ["PR_NUMBER"]
    base_sha = os.environ["BASE_SHA"]
    head_sha = os.environ["HEAD_SHA"]
    pr = json.loads(gh("api", f"repos/{repo}/pulls/{number}"))

    if pr["head"]["repo"] is None or pr["head"]["repo"]["full_name"] != repo:
        print("fork からの PR は自動では通さない。本人がこのリポジトリの branch に移してから扱う。")
        return 1

    if not targets_default_branch(pr):
        print("向き先が既定の branch でない PR は通さない。")
        return 1

    if pr["head"]["sha"] != head_sha:
        print("このチェックが動き始めた後に PR が更新されたので止める。新しい commit のチェックで判定する。")
        return 1

    rules_text = gh("api", f"repos/{repo}/contents/.github/approval-paths?ref={base_sha}",
                    "-H", "Accept: application/vnd.github.raw")
    rules = load_rules(rules_text)

    files: list[str] = []
    read_count = 0
    page = 1
    while True:
        batch = json.loads(gh("api", f"repos/{repo}/pulls/{number}/files?per_page=100&page={page}"))
        read_count += len(batch)
        for f in batch:
            files.append(f["filename"])
            if f.get("previous_filename"):
                files.append(f["previous_filename"])
        if len(batch) < 100:
            break
        page += 1

    # 規則と一覧を読む間に PR が変わっていないことを確かめてから、判定に使う
    latest = json.loads(gh("api", f"repos/{repo}/pulls/{number}"))
    if latest["head"]["sha"] != head_sha or latest["base"]["ref"] != pr["base"]["ref"]:
        print("判定の途中で PR が更新されたので止める。新しい commit か、閉じて開き直したときのチェックで判定する。")
        return 1

    hits = sorted({p for p in files if needs_approval(p, rules)})
    complete = file_list_is_complete(read_count, pr.get("changed_files"))
    if not hits and complete:
        print("承認が要るパスに触れていない。")
        return 0

    if not complete:
        print("PR のファイル一覧を読み切れなかったので、承認が要るものとして扱う。")
    if hits:
        print("承認が要るパスに触れている：")
        for p in hits:
            print(f"  {p}")

    labels = [label["name"] for label in pr["labels"]]
    if APPROVAL_LABEL not in labels:
        print(f"本人が「{APPROVAL_LABEL}」ラベルを付けるまで止める。")
        return 1

    events = read_events(repo, number)
    if events is None:
        print("ラベルの履歴を読み切れなかったので止める。")
        return 1

    labeled = [i for i, e in enumerate(events) if e["event"] == "labeled" and e["label"]["name"] == APPROVAL_LABEL]
    if not labeled or events[labeled[-1]]["actor"]["login"] != OWNER:
        print(f"「{APPROVAL_LABEL}」ラベルを最後に付けたのが本人ではないので止める。")
        return 1

    if not added_by_hand(events[labeled[-1]]):
        print(f"「{APPROVAL_LABEL}」ラベルを本人が自分の手で付けたと確かめられないので止める。本人が GitHub の画面でラベルを外して付け直す。")
        return 1

    if any(e["event"] in RENEWING_EVENTS for e in events[labeled[-1] + 1:]):
        print(f"承認の後に PR が更新されたので止める。本人が「{APPROVAL_LABEL}」ラベルを付け直す。")
        return 1

    pushed_at = last_push_time(repo, pr["head"]["ref"], head_sha)
    if pushed_at is None:
        print(f"最後の push の時刻を確かめられなかったので止める。本人が「{APPROVAL_LABEL}」ラベルを付け直すと、判定し直す。")
        return 1

    if datetime.fromisoformat(events[labeled[-1]]["created_at"]) <= pushed_at:
        print(f"承認の後に PR が更新されたので止める。本人が「{APPROVAL_LABEL}」ラベルを付け直す。")
        return 1

    print("本人の承認がある。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
