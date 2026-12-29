# Git workflow

この文書は、sakuforge の branch、Pull Request（PR）、merge の正本です。内容が異なる場合はこの文書を
優先します。出自は tfdata-api の同名文書（main `4a25bc93e8dba5b8bce866d6707bce6415ec61da`）で、
配備と VPS の部分を除いて書き直しています。

## 基本方針

- `main`を唯一のmainlineとする
- 通常の変更は、最新の`main`から作成したIssue単位のshort-lived branchで行う
- PR、CI、self-reviewを通過した変更だけを`main`へMerge commitで統合する
- `main`へ通常の直接commit／pushを行わず、force pushやbranch削除も行わない
- `develop`、常設`release/*`、GitFlowは導入しない

リポジトリを作った直後の最初のcommitだけは、PRのbaseが無いため`main`へ直接pushしました（README と
.gitignore）。以後は例外を作りません。

## Branch protection／ruleset

このリポジトリは Public なので（[ADR 0002](decisions/0002-public-repository.md)）、運用の注意ではなく
GitHub の branch protection／ruleset で`main`を守ります。

- `main`への直接push禁止
- force push禁止
- PR必須
- 必須checkはCIの`validate`、`approval-gate`、`claude-review`（[`docs/layer-operations.md`](layer-operations.md) の開発体制）。merge前にbranchが最新の`main`を含むことも求める（[4](#4-merge-commitとmain確認)の手順で追いつかせる）
- rulesetを回避できる相手（bypass list）を置かない
- 許すmergeの方法はMerge commitだけ

## GitHub の側で有効にしておく設定

CIの`validate`が行うのは lint・typecheck・test・build、`.github/scripts` の Python のテスト、build した物を起動しての確かめ（[設計](design.md)の7.1）です。秘密情報の混入と、依存の既知の脆弱性は、
GitHub の次の設定で守ります。無効にするときは、代わりの守りを先に決めます（#188）。

- secret scanning と push protection（秘密情報を含む push を、push の時点で止める）
- Dependency graph、Dependabot alerts、Dependabot security updates（脆弱性の修正のPRを自動で出す）
- Private vulnerability reporting（[`SECURITY.md`](../SECURITY.md) が案内している窓口）

上の設定と ruleset が有効であることは、2026-11-17 に GitHub の画面で確かめました（#188）。

間接の依存では、Dependabot security updates が失敗して修正の PR が出ないことがあります（2026-12-17 と 12-20 の `vite`、#341）。
週 1 回の監査（[`docs/layer-operations.md`](layer-operations.md) の「開発体制」）で Open の Dependabot alerts を見て、alert が Open のまま
PR が無ければ、`pnpm audit` でも確かめ、手で lockfile を上げる PR を出します
（`pnpm update <名前> --recursive --depth Infinity`）。入れるのは公開から 7 日たった版で、待てないときの外し方は
[README](../README.md#開発環境dev-container) にあります。

本人以外の書き込みを止めるため、次も有効にします（#200、[`docs/layer-operations.md`](layer-operations.md) の「本人以外が書いた Issue・PR・コメント」）。

- fork からの PR の workflow は、承認してから動かす（Settings → Actions → General の「Fork pull request workflows」で、外部の人のすべての PR に承認を求める）
- Interaction limits（Settings → Moderation options）で、外部の人の Issue・コメント・PR を止める。制限は最長 6 か月なので、期限の前に本人が更新する
- 起票の画面では、テンプレートを使わない空の Issue を止め、脆弱性の連絡を [`SECURITY.md`](../SECURITY.md) の窓口へ導く（`.github/ISSUE_TEMPLATE/config.yml`）

上の 2 つの GitHub の画面の設定の今の値は、2026-11-28 に本人の指示で GitHub の API から読んで確かめました（#200）。

- fork からの PR の workflow の承認：`approval_policy` は `all_external_contributors`（外部の人のすべての PR に承認を求める）
- Interaction limits：`limit` は `collaborators_only`、`expiry` は `six_months` で、期限は 2027-05-28。期限の前に本人が更新し、ここの期限を書き直す

Interaction limits を掛けたまま、外部のアカウントから非公開の報告（Private vulnerability reporting）を出せるかは、2026-12-07 に GitHub の公式資料で確かめました（#297）。Interaction limits が止める操作（コメント、Issue を開く、PR を作る、リアクション、コメントの編集、Issue・PR のタイトルの編集）に、非公開の報告は入っていません。ただし資料に明記は無く一覧からの推測で、外部のアカウントから実際に出しては試していません。

実装役の名義には GitHub App `sakuforge-impl` を使います（#325）。入れた先はこのリポジトリだけで、権限は Contents・Issues・Pull requests の Read and write と Metadata の Read-only です（Workflows は付けない）。鍵は Actions の Environment `implement`（Deployment branches は `main` だけ）のシークレット `SAKUFORGE_IMPL_APP_PRIVATE_KEY` に、App ID は同じ Environment の変数 `SAKUFORGE_IMPL_APP_ID` に置きます。

自動の merge と開発体制（[`docs/layer-operations.md`](layer-operations.md)）は、次の設定とラベルにも頼ります。設定が有効で、ラベルが 2 つともあることを、2026-12-23 に GitHub の API から読んで確かめました（#345）。

- Settings → General の「Allow auto-merge」（`allow_auto_merge`）。オフだと、自動の merge を予約できない
- ラベル `本人承認` と `実装`。無いと、本人の承認と、実装役への着手の合図を出せない

## Branch命名

branch名は`<type>/<issue-number>-<short-description>`とします。
`short-description`は短いlowercaseのkebab-caseを使用します。

| type | 用途 | 例 |
| --- | --- | --- |
| `feat` | 機能追加 | `feat/12-inspect-csv` |
| `fix` | 不具合修正 | `fix/13-reject-invalid-row` |
| `docs` | 文書だけの変更 | `docs/14-domain-rules` |
| `test` | テストだけの変更 | `test/15-upload-boundary` |
| `chore` | 依存、CI、保守作業 | `chore/16-ci` |

クラウドの実行環境で作業するagentも、この名前でbranchを作成します。実行環境が付ける名前（`claude/...`など）は
使いません。

例外は定期実行（scheduleで動くagent）だけです。定期実行の環境はpush先を実行環境が付けた`claude/...`の
branchに限るため、定期実行はその名前をそのまま使います。そのかわり、次を守ります（#199）。

- PRの題名の末尾に、扱うIssueの番号を`(#番号)`の形で付ける
- 1 branchで出すPRは1本だけにする。merge後はbranchを消す（`MERGED`以外の扱いは[Branchのlifecycleとcleanup](#branchのlifecycleとcleanup)に従う）

`implement.yml` の実装役（`sakuforge-impl[bot]`、[`docs/layer-operations.md`](layer-operations.md) の開発体制）も、上の規則の名前で branch を作り、PR の本文に`Closes #番号`を書きます。

Issue から作業するほかの実装役のサービス（ボット）は、branch 名をサービスが付けるため、その名前をそのまま使います。PR の本文に`Closes #番号`を書きます。

定期実行と、branch 名をサービスが付ける実装役のサービス以外の作業（開発者の直接の依頼で動くagentを含む）は、上の規則の名前を使います。

原則として1 branch／1 PRは1 Issueだけを扱います。進行Issueを直接実装単位にせず、実際の変更を追跡する
Issue番号を使用します。無関係な修正を同じbranchへ混ぜません。

## 通常workflow

### 1. 開始

作業ツリーがcleanであることを確認し、`main`をfast-forwardだけで最新化してからbranchを作成します。

```bash
git status --short --branch
git switch main
git fetch --prune origin
git merge --ff-only origin/main
git switch -c <type>/<issue-number>-<short-description>
```

未commit変更、想定外のbranch、`main`と`origin/main`の分岐がある場合は開始せず、既存作業の所有者と
扱いを確認します。確認せずにstash、破棄、force updateを行いません。

### 2. 変更とローカル検証

Issueの完了条件を満たす最小変更に限定します。変更箇所に近い確認から始め、pass、fail、skip、未実行と
理由を区別して記録します。

### 3. Commit、push、PR

```bash
git status --short
git diff --check
git add <confirmed-paths>
git commit -m "<type>: <summary>"
git push -u origin <branch-name>
```

自分だけのbranchは、PR作成前であればfixup／squashでcommitを整えて構いません。PR作成後は
rebase、amend、force pushでbranchを書き換えず、修正は追加のcommitで行います。

PRのbaseは`main`とし、[PR template](../.github/pull_request_template.md)に沿って、いちばん上の表（ひとことで、影響、あなたがすること、急ぎか）、
決めてほしいこと、確認したこと（pass／fail／skip／未実行）、作業中に決めて進めたこと、詳細（レビューのポイントを含む）、関連Issueを書きます。

self-reviewではIssue scope、意図しない差分、秘密情報、実データ、東証の個別回答の内容、個人を特定できる
情報が無いことを確認します。agentは手でmergeしません。必須のチェック（`validate`、`approval-gate`、`claude-review`）が
すべて通ったときに、GitHubの自動のmergeで入ります（[開発体制](layer-operations.md)）。

### 4. Merge commitとmain確認

PRはGitHubのMerge commitで統合します。branchのcommitはそのまま`main`の祖先として残り、PR単位
（通常は1 Issue）の区切りはmerge commitが表します。GitHubのrepository settingsではMerge commitだけを
許可し、Squash mergeとRebase mergeを無効にします。Rebase mergeはcommitを書き換えるため、CIを通した
SHAが残らず、branchも`main`の祖先にならないので採りません。

merge前に最新の`main`をbranchへmergeして追いつかせ、そのheadでPRの確認を通します。branchが最新の
`main`を含めば、merge commitのtreeはPR headのtreeと一致し、PRで確認した内容と`main`に入る内容が
同じになります。

```bash
git fetch origin
git merge origin/main
git push
```

merge commitも`main`上の新しいcommitなので、merge後の`main`を確認します。確認に使うものは、mergeがだれの
名義で入ったかで変わります（#315）。

- `github-actions[bot]`の名義で入ったmerge（`auto-merge.yml`が予約した自動のmerge）：merge後の`main`では、
  `ci.yml`の`push`のrunが動きません。rulesetがbranchに最新の`main`を含むことを求めるので、merge commitの
  treeはPR headのtreeと一致します。PR headで通った`validate`を、merge後の`main`の確認とします
- 本人の名義で入ったmerge（本人が自動のmergeを予約した場合と、本人がmergeした場合）：`main`で`ci.yml`の
  `push`のrunが動くので、その結果を見ます

失敗した場合は完了扱いにせず、新しい`fix/<issue>-...`等でrepositoryから修正します。

`main`の履歴は`git log --first-parent main`で読みます。1 PRが1行に見えます。PRを戻すときは
`git revert -m 1 <merge commit SHA>`でPR単位に戻します。

### 5. Cleanup

remote branchは、GitHubがmerge時に削除します（repository settingsの`delete_branch_on_merge`）。ただし自動の
merge（`github-actions[bot]`の名義）ではこの設定が効かず、`Closes #番号`でもIssueが閉じないことがあるので、
ワークフロー`.github/workflows/cleanup.yml`が、直近にmergeされたPRのbranchを消し、
閉じるはずだったIssueを閉じます（#334）。mergeの直後に`after-merge.yml`が起動し、間に合わなかったときは定時に動きます
（#419）。定時の予定は1時間に1回ですが、GitHubの都合で遅れ、実際は数時間おきです（2026年12月の記録で3.5〜11時間）。mergeのすぐ後にbranchやIssueが残っていても、失敗とは扱いません。
消すのは、本人か実装役のボットのPRで、mergeされ、branchの先頭がPRのheadと同じで、同じbranchを使うOpenのPRが無いものだけです。閉じるのは本人が書いたIssueだけです。local
branchは、PRが`MERGED`であり、merge後の`main`を確認してから`git branch -d`で削除します。手順と、worktreeや
`MERGED`以外のbranchの扱いは[Branchのlifecycleとcleanup](#branchのlifecycleとcleanup)に従います。

Merge commitではbranchのcommitが`main`の祖先になるため、`git branch -d`で削除できます。拒否された
場合は未統合のcommitが残っているので、削除せずに理由を確認します。

## Branchのlifecycleとcleanup

branchは作業分離のための一時的なものです。進捗の識別子として残しません。

- 開始：最新でcleanな`main`から[Branch命名](#branch命名)の名前で作成する
- 寿命：1 Issueの1 PRが閉じるまで
- 終了：PRが`MERGED`になり`main`統合を確認した時点、または作業をやめると決めた時点

| 状態 | 扱い |
| --- | --- |
| `MERGED` | `main`統合を確認してから削除する |
| `CLOSED`・未merge | abandoned、superseded、別Issueへ移管済みなら原則削除する。削除前に本人へ確認する |
| `OPEN` | 維持する。所有者と状態はPRと関連Issueで追う |
| PRなし | 作業中なら維持する。作業が止まっていれば`CLOSED`・未mergeと同じ基準で扱う |

削除せずに維持する場合は、関連Issueに所有者、関連Open Issue、再開条件、次の確認時期を記録します。

Cleanupは次の順で行います。`main`を最新にしてmerge後の内容を確かめ、worktreeが使用中のbranchは削除
できないため、worktreeを先に外します。

```bash
git switch main
git fetch --prune origin                # remote-tracking refも整理する
git merge --ff-only origin/main
git worktree list
git worktree remove <path>              # cleanで自分の作業のworktreeだけ
git push origin --delete <branch-name>  # GitHubと定時の片付け（cleanup.yml）が削除していない場合だけ
git branch -d <branch-name>
```

dirty worktree、他の作業（別のチャット・agent・人）が所有するworktreeやbranch、detached HEADは、
確認せずにstash、破棄、force updateを行いません。所有者と扱いを確認し、残す場合は上記を記録します。

Agentが自分で判断して削除してよいのは、`MERGED`済みで`main`統合を確認したbranch
（`git branch -d`と、対応するremote branch・remote-tracking refの整理）だけです。`CLOSED`・未merge、
作業が止まったPRなしのbranch、dirty worktree、他の作業が所有するもの、どのbranchにも含まれない
detached HEADのcommit、`git branch -d`が拒否したbranchは、削除前に本人へ確認します。
branch削除自体も、ユーザーが指定した作業境界に従います。

## agentによる作業

agentもこのworkflowに従います。

- 作業前にIssue、`main`、working tree、関連文書を確認する
- 最新`main`からIssue番号付きshort-lived branchを作成する
- 通常変更を`main`へ直接commit／pushしない
- 要件を満たす最小変更とし、無関係なrefactor、rename、依存更新を混ぜない
- 必要なローカル検証、PR、self-reviewを経てMerge commitで統合する
- commit、push、PR、branch削除はユーザーが指定した作業境界に従う。agentは手でmergeしない。mergeは、必須checkがすべて通ったときにGitHubの自動mergeで行う（`docs/layer-operations.md`の開発体制）
- 完了時に変更、検証結果、skip／未実行、互換性、残存リスクを報告する

詳細な開発規則は[`AGENTS.md`](../AGENTS.md)を併せて適用します。

## 禁止／非推奨

- 通常変更の`main`への直接commit／push
- `main`のforce push、削除、履歴書換え
- PR作成後のbranchの書換え（rebase、amend、force push）
- Squash merge、Rebase merge
- Issueなしの実装branch、複数Issueの無関係な変更を含むPR
- `develop`、常設`release/*`、GitFlowの導入
- 秘密情報、実データ、東証の個別回答の内容、個人を特定できる情報を含むbranch名、commit、PR、Issue、tag
