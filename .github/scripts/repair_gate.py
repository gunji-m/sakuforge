"""実装担当のボットのPRが必須チェックに失敗したとき、自動で修正するかを判定する（#419）。

repair.yml から2通りで呼ぶ。GitHubのAPIはghで読む。
- judge：修正するかを決め、GITHUB_OUTPUTのresultに書く
  - none：何もしない（対象のPRではない、チェックが実行中、失敗していない、対応済み）
  - run：修正する。回数を数えるための記録をPRにコメントしてから進む
  - stop：上限に達したので止まる
  runのとき、Issueが有効な方針（docs/plans/）の対象なら、そのファイルをplanに書く
- report：修正の後に、新しいcommitがなければ止める。stopのときも止める
  止めるときは、Issueのラベルを「作業：本人」に替え、理由をIssueに1回だけコメントする

判定はmainにあるこのファイルで行う。PRやコメントの文章では変えない。
"""

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cleanup_merged  # noqa: E402
import plan_gate  # noqa: E402

BOT = "sakuforge-impl[bot]"
# 記録のコメントを書く名義。この名義のコメントだけを数える
RECORDER = "github-actions[bot]"
REQUIRED = ("validate", "claude-review")
FAILED = {"failure", "timed_out"}
MAX_REPAIRS = 2
# 「作業：本人」に替えるときに外すラベル。開発者を待つ間は、状態のラベルを付けない
LABELS_TO_DROP = ("実装", "作業：クラウド", "次の作業", "作業中", "保留")
ATTEMPT = re.compile(r"<!-- repair-attempt ([0-9a-f]{40}) -->")
STOPPED = "<!-- repair-stopped {} -->"
UNRESOLVED = "<!-- repair-unresolved {} -->"
FOOTER = "\n\n---\n_repair.ymlによる自動コメント_"


def gh(*args: str) -> str:
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def gh_json(path: str):
    return json.loads(gh("api", path))


def gh_pages(path: str, key: str | None = None) -> list[dict]:
    items: list[dict] = []
    page = 1
    while True:
        sep = "&" if "?" in path else "?"
        reply = gh_json(f"{path}{sep}per_page=100&page={page}")
        batch = reply[key] if key else reply
        items.extend(batch)
        if len(batch) < 100:
            return items
        page += 1


def issue_number(branch: str) -> int | None:
    match = re.match(r"^[a-z]+/(\d+)-", branch)
    return int(match.group(1)) if match else None


def issue_from_body(body: str | None) -> int | None:
    """PR本文の`Closes #番号`から番号を読む。1つに決められなければNone。

    マージ後の片付けが閉じるIssueと同じ読み方をする（コードやHTMLコメントの中は読まない）。
    """
    numbers = cleanup_merged.closing_numbers(body or "")
    return numbers[0] if len(numbers) == 1 else None


def find_pr(repo: str, branch: str) -> dict | None:
    """ボットが、このリポジトリのbranchからmainに出したOpenのPRを返す。"""
    owner = repo.split("/")[0]
    for pr in gh_pages(f"repos/{repo}/pulls?state=open&head={owner}:{quote(branch, safe='')}"):
        head_repo = (pr["head"].get("repo") or {}).get("full_name")
        if (
            pr["user"]["login"] == BOT
            and pr["user"]["type"] == "Bot"
            and pr["head"]["ref"] == branch
            and head_repo == repo
            and pr["base"]["ref"] == "main"
        ):
            return pr
    return None


def failed_checks(repo: str, sha: str) -> list[str] | None:
    """失敗した必須チェックの名前。まだ終わっていないものがあればNone。"""
    runs = gh_pages(f"repos/{repo}/commits/{sha}/check-runs?filter=latest", "check_runs")
    failed = []
    for name in REQUIRED:
        mine = [r for r in runs if r["name"] == name and r["app"]["slug"] == "github-actions"]
        if not mine or any(r["status"] != "completed" for r in mine):
            return None
        if max(mine, key=lambda r: r["id"])["conclusion"] in FAILED:
            failed.append(name)
    return failed


def attempts(repo: str, number: int) -> list[str]:
    """これまでに自動で修正したときの、修正前のcommit。"""
    shas = []
    for comment in gh_pages(f"repos/{repo}/issues/{number}/comments"):
        if comment["user"]["login"] == RECORDER:
            shas.extend(ATTEMPT.findall(comment["body"] or ""))
    return shas


def judge(repo: str, branch: str, sha: str) -> dict:
    none = {"result": "none"}
    issue = issue_number(branch)
    pr = find_pr(repo, branch)
    # 新しいcommitが来ていれば、そのチェックの結果で判定し直す
    if pr is None or pr["head"]["sha"] != sha:
        return none
    failed = failed_checks(repo, sha)
    if not failed:
        return none
    if issue is None:
        issue = issue_from_body(pr.get("body"))
        if issue is None:
            tell_unresolved(repo, pr["number"], sha)
            return none
    done = attempts(repo, pr["number"])
    if sha in done:
        return none
    found = {"pr": pr["number"], "issue": issue, "failed": ",".join(failed)}
    if len(done) >= MAX_REPAIRS:
        return {"result": "stop", **found}
    return {"result": "run", "attempt": len(done) + 1, **found}


def comment(repo: str, number: int, body: str) -> None:
    gh("api", "-X", "POST", f"repos/{repo}/issues/{number}/comments", "-f", f"body={body}{FOOTER}")


def tell_unresolved(repo: str, number: int, sha: str) -> None:
    """Issueの番号を決められないことを、PRに1回だけ知らせる。"""
    marker = UNRESOLVED.format(sha)
    written = gh_pages(f"repos/{repo}/issues/{number}/comments")
    if any(c["user"]["login"] == RECORDER and marker in (c["body"] or "") for c in written):
        return
    comment(
        repo,
        number,
        f"{marker}\n必須チェックが失敗しましたが、Issueの番号を1つに決められないので、自動では修正しません。"
        "ブランチ名は`<type>/<Issue番号>-<短い説明>`にするか、PR本文に`Closes #番号`を1つだけ書いてください。",
    )


def record_attempt(repo: str, found: dict, sha: str) -> None:
    comment(
        repo,
        found["pr"],
        f"<!-- repair-attempt {sha} -->\n必須チェック（{found['failed']}）が失敗したので、"
        f"自動で修正します（{found['attempt']}/{MAX_REPAIRS}回目）。",
    )


def report(repo: str, result: str, number: int, issue: int, sha: str) -> bool:
    """止めたらTrue。"""
    pr = gh_json(f"repos/{repo}/pulls/{number}")
    if pr["state"] != "open" or pr["head"]["sha"] != sha:
        return False
    marker = STOPPED.format(sha)
    written = gh_pages(f"repos/{repo}/issues/{issue}/comments")
    if any(c["user"]["login"] == RECORDER and marker in (c["body"] or "") for c in written):
        return False
    if result == "stop":
        reason = f"自動での修正を{MAX_REPAIRS}回行いましたが、必須チェックが通りません。"
    else:
        reason = "自動で修正しようとしましたが、新しいcommitを作れませんでした。"
    # 先にラベルを替える。コメントの前に失敗しても、やり直せば最後まで進む
    labels = {label["name"] for label in gh_json(f"repos/{repo}/issues/{issue}")["labels"]}
    gh("api", "-X", "POST", f"repos/{repo}/issues/{issue}/labels", "-f", "labels[]=作業：本人")
    for name in LABELS_TO_DROP:
        if name in labels:
            gh("api", "-X", "DELETE", f"repos/{repo}/issues/{issue}/labels/{quote(name)}")
    comment(
        repo,
        issue,
        f"{marker}\n{reason}開発者の確認が必要です。\n\n"
        f"- 対象のPR：#{number}\n- 詳しい理由：PRのコメントと、失敗したチェックの記録",
    )
    return True


def main() -> int:
    repo, sha = os.environ["REPO"], os.environ["HEAD_SHA"]
    if sys.argv[1] == "report":
        stopped = report(
            repo, os.environ["RESULT"], int(os.environ["PR_NUMBER"]), int(os.environ["ISSUE_NUMBER"]), sha
        )
        print("止めた" if stopped else "止める必要はない")
        return 0
    found = judge(repo, os.environ["HEAD_BRANCH"], sha)
    if found["result"] == "run":
        # 方針はmainにあるものを読む。読めなければ、回数を記録する前に失敗させる
        found["plan"] = plan_gate.plan_for(repo, plan_gate.load_plans(), found["issue"]) or ""
        record_attempt(repo, found, sha)
    print(found)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        for key, value in found.items():
            out.write(f"{key}={value}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
