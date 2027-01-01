"""自動の merge の後の片付けを行う（#334）。

自動の merge は GITHUB_TOKEN の名義で行われるので、merge のときに branch が消えず、
Closes #番号 でも Issue が閉じないことがある。merge の直後と定時に動く
cleanup.yml からこれを呼び、直近に merge された PR について次を行う。

- branch：PR の head の branch が残っていて、先頭が PR の head と同じで、main ではなく、
  同じ branch を使う Open の PR が無いときだけ消す
- Issue：PR の本文の Closes・Fixes・Resolves #番号 の Issue が Open で、本人が書いたものなら、
  理由をコメントして閉じ、状態・作業の場所・「実装」のラベルを外す

- 閉じた Issue に残った状態・作業の場所・「実装」のラベルを外す（#336。正本の規則 6・19）

扱う PR は、main（default branch）へ merge 済み、同じリポジトリの branch から、作者が本人か
実装役のボットのものだけ。merge の後に本人が開き直した Issue は、閉じ直さない。
merge していない（閉じただけの）PR の branch は消さない（本人に確かめてから消す決まり）。
"""

import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

OWNER = "gunji-m"
PR_AUTHORS = {OWNER, "sakuforge-impl[bot]"}
LOOKBACK_DAYS = 30
CLOSING = re.compile(r"\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)\b", re.I)
# 閉じる指示として読まない範囲（コードブロック・HTMLコメント・インラインコード）。
# 先に始まるものを優先して左から順に見る（コードの中の <!-- や、コメントの中の ` に引きずられないため）
NOT_INSTRUCTION = re.compile(
    r"^ {0,3}(?P<fence>`{3,}|~{3,}).*?(?:^ {0,3}(?P=fence)[`~]*[ \t]*$|\Z)"
    r"|<!--.*?(?:-->|\Z)"
    # インラインコードは段落をまたがない（対になっていない ` が、後の段落の指示まで隠さないため）
    r"|(?<!`)(?P<tick>`+)(?!`)(?:(?!\n[ \t]*\n).)+?(?<!`)(?P=tick)(?!`)",
    re.S | re.M,
)
LABELS_TO_DROP = [
    "次の作業", "作業中", "保留",
    "作業：本人", "作業：クラウド", "実装",
]


class NotFound(Exception):
    pass


def gh(*args: str) -> str:
    result = subprocess.run(["gh", *args], capture_output=True, text=True)
    if result.returncode != 0:
        if "HTTP 404" in result.stderr:
            raise NotFound(args[-1])
        raise subprocess.CalledProcessError(result.returncode, ["gh", *args], result.stdout, result.stderr)
    return result.stdout


def gh_json(path: str):
    return json.loads(gh("api", path))


def recent_merged_prs(repo: str, now: datetime) -> list[dict]:
    since = now - timedelta(days=LOOKBACK_DAYS)
    prs: list[dict] = []
    page = 1
    while True:
        batch = gh_json(f"repos/{repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page={page}")
        for pr in batch:
            if pr.get("merged_at") and datetime.fromisoformat(pr["merged_at"].replace("Z", "+00:00")) >= since:
                prs.append(pr)
        if len(batch) < 100 or (batch and batch[-1]["updated_at"] < since.isoformat()):
            return prs
        page += 1


def open_pr_heads(repo: str) -> set[str]:
    """Open の PR が使っている branch の名前。最後の頁まで読む。"""
    heads: set[str] = set()
    page = 1
    while True:
        batch = gh_json(f"repos/{repo}/pulls?state=open&per_page=100&page={page}")
        heads.update(pr["head"]["ref"] for pr in batch)
        if len(batch) < 100:
            return heads
        page += 1


def eligible(pr: dict, repo: str, default_branch: str) -> bool:
    head_repo = pr["head"].get("repo")
    return (
        bool(pr.get("merged_at"))
        and pr["base"]["ref"] == default_branch
        and head_repo is not None
        and head_repo["full_name"] == repo
        and pr["user"]["login"] in PR_AUTHORS
    )


def branch_to_delete(pr: dict, repo: str, default_branch: str, open_heads: set[str]) -> str | None:
    """消してよい branch の名前。消さないときは None。"""
    ref = pr["head"]["ref"]
    if ref == default_branch or ref in open_heads:
        return None
    try:
        current = gh_json(f"repos/{repo}/git/ref/heads/{quote(ref)}")
    except NotFound:
        return None
    if current["object"]["sha"] != pr["head"]["sha"]:
        return None
    return ref


def closing_numbers(body: str) -> list[int]:
    """本文に、閉じる指示として書かれた Issue の番号。"""
    text = body.replace("\r\n", "\n")  # GitHub の画面で書いた本文は、改行が CRLF のことがある
    # 空白に替えると、「fix `x` #9」の前後がつながって指示に見えるので、空白でない文字に替える
    return sorted({int(n) for n in CLOSING.findall(NOT_INSTRUCTION.sub("\0", text))})


def issues_to_close(pr: dict, repo: str) -> list[int]:
    numbers = closing_numbers(pr.get("body") or "")
    result = []
    for number in numbers:
        try:
            issue = gh_json(f"repos/{repo}/issues/{number}")
        except NotFound:
            continue
        if "pull_request" in issue or issue["state"] != "open" or issue["user"]["login"] != OWNER:
            continue
        if reopened_since(repo, number, pr["merged_at"]):
            continue  # merge の後に開き直された。意図して開けているので閉じ直さない
        result.append(number)
    return result


def reopened_since(repo: str, number: int, since: str) -> bool:
    """Issue が since 以後に開き直されたか。履歴は最後の頁まで読む（100 件を超える Issue がある）。"""
    page = 1
    while True:
        batch = gh_json(f"repos/{repo}/issues/{number}/events?per_page=100&page={page}")
        if any(e["event"] == "reopened" and e["created_at"] >= since for e in batch):
            return True
        if len(batch) < 100:
            return False
        page += 1


def strip_closed_issue_labels(repo: str) -> list[str]:
    """閉じた Issue に残った状態・作業の場所・「実装」のラベルを外す。進行管理・分野は残す。"""
    done: list[str] = []
    stripped: dict[int, list[str]] = {}
    for label in LABELS_TO_DROP:
        page = 1
        while True:
            batch = gh_json(
                f"repos/{repo}/issues?state=closed&labels={quote(label)}&per_page=100&page={page}"
            )
            for issue in batch:
                if "pull_request" in issue:
                    continue
                stripped.setdefault(issue["number"], []).append(label)
            if len(batch) < 100:
                break
            page += 1
    for number, labels in sorted(stripped.items()):
        for label in labels:
            try:
                gh("api", "-X", "DELETE", f"repos/{repo}/issues/{number}/labels/{quote(label)}")
            except NotFound:
                pass
        done.append(f"stripped {'・'.join(labels)} from closed issue #{number}")
    return done


def run(repo: str, now: datetime) -> list[str]:
    """片付けを行い、行ったことの一覧を返す。"""
    done: list[str] = []
    default_branch = gh_json(f"repos/{repo}")["default_branch"]
    open_heads = open_pr_heads(repo)
    for pr in recent_merged_prs(repo, now):
        if not eligible(pr, repo, default_branch):
            continue
        number = pr["number"]
        for issue in issues_to_close(pr, repo):
            body = (
                f"PR #{number} が merge された（`{(pr.get('merge_commit_sha') or '')[:7]}`）。"
                f"PR の本文の `Closes #{issue}` で閉じるはずだったが、自動の merge では閉じなかったので、"
                "片付けのワークフロー（`.github/workflows/cleanup.yml`、#334）が閉じる。"
            )
            gh("api", f"repos/{repo}/issues/{issue}/comments", "-f", f"body={body}")
            for label in LABELS_TO_DROP:
                try:
                    gh("api", "-X", "DELETE", f"repos/{repo}/issues/{issue}/labels/{quote(label)}")
                except NotFound:
                    pass
            gh("api", "-X", "PATCH", f"repos/{repo}/issues/{issue}",
               "-f", "state=closed", "-f", "state_reason=completed")
            done.append(f"closed issue #{issue} (PR #{number})")
        ref = branch_to_delete(pr, repo, default_branch, open_heads)
        if ref:
            gh("api", "-X", "DELETE", f"repos/{repo}/git/refs/heads/{quote(ref)}")
            done.append(f"deleted branch {ref} (PR #{number})")
    done.extend(strip_closed_issue_labels(repo))
    return done


def main() -> int:
    done = run(os.environ["REPO"], datetime.now(timezone.utc))
    print("\n".join(done) if done else "片付けるものは無かった。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
