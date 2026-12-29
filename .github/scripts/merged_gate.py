"""必須チェックが終わったPRがマージされるのを待ち、片付け（cleanup.yml）をすぐに起動する（#419）。

after-merge.ymlから呼ぶ。自動マージ（GITHUB_TOKENの名義）はワークフローを起動しないので、
必須チェックのワークフローが終わったときに動き、マージされたかを確かめる。
- 必須チェックがすべて成功していなければ、待たずに終わる。残りのチェックが終わったときに、もう一度動く
- 時間内にマージされなければ、何もしない。定時のcleanup.ymlが後で片付ける

判定はmainにあるこのファイルで行う。PRの文章では変えない。
"""

import json
import os
import sys
import time
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))

import implement_gate as ig  # noqa: E402

AUTHORS = {ig.OWNER, "sakuforge-impl[bot]"}
REQUIRED = ("validate", "claude-review", "approval-gate")
TRIES = 12
INTERVAL_SECONDS = 10


def find_pr(repo: str, branch: str, sha: str) -> dict | None:
    """開発者か実装担当のボットが、このリポジトリのbranchからmainに出したPRを返す。"""
    owner = repo.split("/")[0]
    for pr in ig.gh_pages(f"repos/{repo}/pulls?state=all&head={owner}:{quote(branch, safe='')}"):
        head_repo = (pr["head"].get("repo") or {}).get("full_name")
        if (
            pr["user"]["login"] in AUTHORS
            and pr["head"]["sha"] == sha
            and head_repo == repo
            and pr["base"]["ref"] == "main"
            and (pr["state"] == "open" or pr["merged_at"])
        ):
            return pr
    return None


def checks_passed(repo: str, sha: str) -> bool:
    for name in REQUIRED:
        path = f"repos/{repo}/commits/{sha}/check-runs?check_name={name}&filter=all&per_page=100"
        runs = [r for r in json.loads(ig.gh("api", path))["check_runs"] if r["app"]["slug"] == "github-actions"]
        if not runs or max(runs, key=lambda r: r["id"])["conclusion"] != "success":
            return False
    return True


def wait_for_merge(repo: str, branch: str, sha: str, sleep=time.sleep) -> str:
    pr = find_pr(repo, branch, sha)
    if pr is None:
        return "対象のPRではない"
    if pr["merged_at"]:
        return "merged"
    if not checks_passed(repo, sha):
        return "必須チェックがまだそろっていない"
    for _ in range(TRIES):
        pr = json.loads(ig.gh("api", f"repos/{repo}/pulls/{pr['number']}"))
        if pr["merged_at"]:
            return "merged"
        if pr["state"] != "open" or pr["head"]["sha"] != sha:
            return "PRが閉じられたか、更新された"
        sleep(INTERVAL_SECONDS)
    return "時間内にマージされなかった"


def main() -> int:
    repo = os.environ["REPO"]
    result = wait_for_merge(repo, os.environ["HEAD_BRANCH"], os.environ["HEAD_SHA"])
    print(result)
    if result == "merged":
        ig.gh("api", "-X", "POST", f"repos/{repo}/actions/workflows/cleanup.yml/dispatches", "-f", "ref=main")
    return 0


if __name__ == "__main__":
    sys.exit(main())
