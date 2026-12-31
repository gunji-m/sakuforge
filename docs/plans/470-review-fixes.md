# AIレビューで見つかった残りの4件の修正

## 目的

2026-12-30のAIレビューで見つかった問題のうち、残りの4件を直す。使う人の画面に出る不具合を先に直し、続けて開発の仕組みの3件を直す。

## 対象のIssue

1. #462（内容：d8379ea544a2）
2. #463（内容：ee6b958913dd）
3. #466（内容：0f9d4b37d101）
4. #467（内容：ff36d22d1061）

## 触らない範囲

- サーバーの集計（`packages/core`、`apps/web/src/server`、`apps/web/app/api`）
- ブラウザに保存するJSONの形と件数
- 依存パッケージ、`.github/workflows/`、`.github/approval-paths`、公開と配備の設定
- 必須チェックと`本人承認`の判定（`.github/scripts/approval_gate.py`、`.github/scripts/review_reuse.py`）

## 止まる条件

- Issueに書かれていない動作を変えないと、完了条件を満たせない
- 上の「触らない範囲」のファイルを変えないと、完了条件を満たせない
