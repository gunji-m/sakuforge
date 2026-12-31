"""開発者が承認した方針（docs/plans/）をもとに、次に着手するIssueを決める（#419）。

方針は`本人承認`の付いたPRでmainに入るので、mainにあるファイルを承認済みとして扱う。
- next：plan.ymlから呼ぶ。次のIssueがあればimplement.ymlを起動し、止まる理由があれば方針のIssueに知らせる
- confirm：implement.ymlから呼ぶ。渡された番号が、方針の次のIssueと一致するかを確かめる
- digest <番号>...：方針に書く行を出力する。方針を書くときに手元で使う

Issueの本文の「範囲」と「完了条件」は、方針に書いた値と比べる。承認の後に変わっていたら着手しない。
"""

import hashlib
import json
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import implement_gate as ig  # noqa: E402

BOT = "sakuforge-impl[bot]"
RECORDER = "github-actions[bot]"
PLANS = Path("docs/plans")
HEADINGS = ["目的", "対象のIssue", "触らない範囲", "止まる条件"]
ITEM = re.compile(r"^\d+\. #(\d+)（内容：([0-9a-f]{12})）$")
# 着手してからこの時間がたってもPRがなければ、止まったとみなす（implement.ymlの上限は55分）
NO_PR_AFTER = timedelta(hours=2)
NOTICE = re.compile(r"<!-- plan-notice ([0-9a-f]{12}) -->")
FOOTER = "\n\n---\n_plan.ymlによる自動コメント_"


class PlanError(Exception):
    pass


def section(body: str, name: str) -> str | None:
    text = body.replace("\r\n", "\n")
    match = re.search(rf"^##[ \t]*{re.escape(name)}[ \t]*$(.*?)(?=^##[ \t]|\Z)", text, re.M | re.S)
    return match.group(1) if match else None


def digest(body: str) -> str | None:
    """「範囲」と「完了条件」の内容を表す値。チェックの有無と行末の空白では変わらない。"""
    parts = []
    for name in ("範囲", "完了条件"):
        text = section(body, name)
        if text is None or not text.strip():
            return None
        lines = [re.sub(r"^(\s*- )\[[xX]\]", r"\1[ ]", line).rstrip() for line in text.strip().split("\n")]
        parts.append("\n".join(lines))
    return hashlib.sha256("\n\0\n".join(parts).encode()).hexdigest()[:12]


def parse_plan(path: Path) -> dict:
    name = re.match(r"^(\d+)-[a-z0-9-]+\.md$", path.name)
    if not name:
        raise PlanError(f"{path.name}：ファイル名は「<Issue番号>-<短い名前>.md」にする")
    text = path.read_text(encoding="utf-8")
    if re.findall(r"^##[ \t]*(.+?)[ \t]*$", text, re.M) != HEADINGS:
        raise PlanError(f"{path.name}：見出しは「{'」「'.join(HEADINGS)}」をこの順に書く")
    items = []
    for line in (section(text, "対象のIssue") or "").split("\n"):
        if not line.strip():
            continue
        match = ITEM.match(line.rstrip())
        if not match:
            raise PlanError(f"{path.name}：対象のIssueの書き方が違う：{line}")
        items.append((int(match.group(1)), match.group(2)))
    numbers = [number for number, _ in items]
    if not items or len(set(numbers)) != len(numbers):
        raise PlanError(f"{path.name}：対象のIssueがないか、同じ番号が2回ある")
    return {"number": int(name.group(1)), "file": f"docs/plans/{path.name}", "items": items}


def load_plans(folder: Path = PLANS) -> list[dict]:
    if not folder.is_dir():
        return []
    return sorted((parse_plan(p) for p in folder.iterdir()), key=lambda plan: (plan["number"], plan["file"]))


def labeled_at(repo: str, number: int, label: str) -> str:
    """そのラベルが最後に付いた時刻。"""
    times = [
        event["created_at"]
        for event in ig.gh_pages(f"repos/{repo}/issues/{number}/events")
        if event["event"] == "labeled" and event["label"]["name"] == label
    ]
    return max(times, default="")


def approval_pending(repo: str, pulls: list[dict]) -> bool:
    """開発者の承認を待っているPRがあるか。判定が終わっていないPRも、待っているものとして扱う。"""
    for pr in pulls:
        if pr["base"]["ref"] != "main":
            continue
        path = f"repos/{repo}/commits/{pr['head']['sha']}/check-runs?check_name=approval-gate&filter=all&per_page=100"
        runs = json.loads(ig.gh("api", path))["check_runs"]
        if not runs or max(runs, key=lambda r: r["id"])["conclusion"] != "success":
            return True
    return False


def stop(reason: str, *key: object) -> dict:
    return {"action": "stop", "reason": reason, "key": [str(k) for k in key]}


def next_step(repo: str, plan: dict, now: datetime) -> dict:
    wait = {"action": "wait"}
    pulls = [
        pr for pr in ig.gh_pages(f"repos/{repo}/pulls?state=open") if pr["user"]["login"] in (ig.OWNER, BOT)
    ]
    for number, approved in plan["items"]:
        mine = [pr for pr in pulls if ig.handles_issue(pr, number)]
        issue = json.loads(ig.gh("api", f"repos/{repo}/issues/{number}"))
        if issue["state"] == "closed":
            if issue.get("state_reason") not in (None, "completed"):
                return stop(f"#{number} が、完了ではない理由で閉じられています。", "closed", number)
            if mine:
                pr = mine[0]["number"]
                return stop(f"#{number} は閉じられていますが、#{pr} がまだマージされていません。", "unmerged", number, pr)
            continue

        labels = {label["name"] for label in issue["labels"]}
        if "作業：本人" in labels:
            at = labeled_at(repo, number, "作業：本人")
            return stop(f"#{number} は、開発者の対応が必要です。理由は、そのIssueのコメントにあります。", "owner", number, at)

        if mine:
            pr = json.loads(ig.gh("api", f"repos/{repo}/pulls/{mine[0]['number']}"))
            if pr["user"]["login"] == BOT and pr.get("mergeable_state") in ("behind", "dirty"):
                return stop(f"#{pr['number']} に、最新の`main`を取り込む必要があります。", "main", pr["number"], pr["head"]["sha"])
            return wait

        if ig.LABEL in labels:
            at = labeled_at(repo, number, ig.LABEL)
            if at and now - datetime.fromisoformat(at) < NO_PR_AFTER:
                return wait
            return stop(
                f"#{number} に着手しましたが、PRがありません。Issueのコメントに質問がないかを確認してください。", "no-pr", number, at
            )

        current = digest(issue.get("body") or "")
        if current != approved:
            return stop(
                f"#{number} の「範囲」か「完了条件」が、承認したときの内容と違います。方針のPRで承認し直してください。",
                "changed", number, current,
            )
        result, reason = ig.check_issue(repo, number)
        if result != "run":
            return stop(f"#{number} が着手の条件を満たしていません：{reason}", "refused", number, reason)
        if approval_pending(repo, pulls):
            return wait
        return {"action": "start", "issue": number, "plan": plan["file"]}
    return {"action": "done", "reason": "対象のIssueがすべて終わりました。", "key": ["done", str(plan["items"])]}


def is_active(repo: str, plan: dict) -> bool:
    """方針が有効か。方針を管理するIssueを閉じると、その方針は止まる。"""
    issue = json.loads(ig.gh("api", f"repos/{repo}/issues/{plan['number']}"))
    return issue["state"] == "open" and issue["user"]["login"] == ig.OWNER


def plan_for(repo: str, plans: list[dict], number: int) -> str | None:
    """そのIssueを対象にしている、有効な方針のファイル。repair_gate.pyから使う。"""
    for plan in plans:
        if any(number == item for item, _ in plan["items"]) and is_active(repo, plan):
            return plan["file"]
    return None


def decide(repo: str, plans: list[dict], now: datetime) -> tuple[dict, list[dict]]:
    """次にすることと、知らせることを返す。同時に進める方針は1つだけ。"""
    notices = []
    for plan in plans:
        if not is_active(repo, plan):
            continue
        step = next_step(repo, plan, now)
        if step["action"] in ("stop", "done"):
            notices.append({"number": plan["number"], **step})
        if step["action"] != "done":
            return step, notices
    return {"action": "wait"}, notices


def notify(repo: str, notice: dict) -> bool:
    """方針のIssueに知らせる。同じ理由では1回だけ書く。"""
    key = hashlib.sha256("\n".join(notice["key"]).encode()).hexdigest()[:12]
    path = f"repos/{repo}/issues/{notice['number']}/comments"
    for comment in ig.gh_pages(path):
        if comment["user"]["login"] == RECORDER and key in NOTICE.findall(comment["body"] or ""):
            return False
    head = "自動着手を終えました。" if notice["action"] == "done" else "自動着手を止めています。"
    body = f"<!-- plan-notice {key} -->\n**{head}**{notice['reason']}{FOOTER}"
    ig.gh("api", "-X", "POST", path, "-f", f"body={body}")
    return True


def confirm(repo: str, plans: list[dict], number: int, now: datetime) -> dict:
    step, _ = decide(repo, plans, now)
    if step["action"] != "start" or step["issue"] != number:
        return {"result": "none"}
    # この名義で付けたラベルは、implement.ymlを起動しない
    ig.gh("api", "-X", "POST", f"repos/{repo}/issues/{number}/labels", "-f", f"labels[]={ig.LABEL}", "-f", "labels[]=作業中")
    labels = {label["name"] for label in json.loads(ig.gh("api", f"repos/{repo}/issues/{number}"))["labels"]}
    if "次の作業" in labels:
        ig.gh("api", "-X", "DELETE", f"repos/{repo}/issues/{number}/labels/{ig.quote('次の作業')}")
    return {"result": "run", "issue": number, "plan": step["plan"]}


def main() -> int:
    repo, now = os.environ["REPO"], datetime.now(timezone.utc)
    if sys.argv[1] == "digest":
        for index, number in enumerate(sys.argv[2:], 1):
            value = digest(json.loads(ig.gh("api", f"repos/{repo}/issues/{number}"))["body"] or "")
            if value is None:
                raise PlanError(f"#{number}：「範囲」か「完了条件」がない")
            print(f"{index}. #{number}（内容：{value}）")
        return 0
    plans = load_plans()
    if sys.argv[1] == "confirm":
        found = confirm(repo, plans, int(os.environ["ISSUE_NUMBER"]), now)
        print(found)
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
            for key, value in found.items():
                out.write(f"{key}={value}\n")
        return 0
    step, notices = decide(repo, plans, now)
    print(step)
    for notice in notices:
        notify(repo, notice)
    if step["action"] == "start":
        path = f"repos/{repo}/actions/workflows/implement.yml/dispatches"
        ig.gh("api", "-X", "POST", path, "-f", "ref=main", "-f", f"inputs[issue]={step['issue']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
