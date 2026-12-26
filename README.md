# sakuforge

開発者以外の人にも、URL を知っていれば使える形で公開する。品質と安全を優先し、公開しても問題を起こさない
サービスにする。宣伝はしない。開発者自身が内部を理解できる大きさに保つ。利用者データを預からない
（CSV を受け取って検査・集計の結果を返すだけで、保存しない）。

- 状態: 準備中。言語は TypeScript（[ADR 0003](docs/decisions/0003-language-typescript.md)）。配置は Vercel と Next.js で、CSV の検査と集計はサーバー関数で行い結果を JSON で返す（[ADR 0004](docs/decisions/0004-vercel-nextjs-server-side.md)）。最初に提供する範囲は [ADR 0005](docs/decisions/0005-first-invitation-scope.md)。招待制はやめ、宣伝しない公開にする（[ADR 0006](docs/decisions/0006-unlisted-public-release.md)）。画面側のコードは種類で分け、境界をテストで守る（[ADR 0007](docs/decisions/0007-client-boundary-map.md)）
- 出自: 出自は tfdata-api の main `4a25bc93e8dba5b8bce866d6707bce6415ec61da`。判断の履歴はそちら。
- 全体の入口: #45 sakuforge の段階と進め方

![全体の流れ。ブラウザが CSV を送り、サーバー関数が検査と集計をして、結果の JSON だけを返す。サーバーは何も保存しない。銘柄マスターは月 1 回作り、build のときに関数へ入れる](docs/images/overview.svg)

## 開発環境（Dev Container）

[.devcontainer/devcontainer.json](.devcontainer/devcontainer.json) で、手元に Node や pnpm を入れずに、`.node-version` と同じ Node と lockfile どおりの依存で動かせる。Vercel の実行環境を再現するものではない。

1. VS Code の Dev Containers 拡張などで、リポジトリをコンテナで開く。作成時に Corepack を入れて（`npm install -g corepack@0.36.0`）、`corepack pnpm install --frozen-lockfile` が走る
2. コンテナの中で `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` を実行する
3. `pnpm build` の後に `node apps/web/scripts/check-built-page.mjs` を実行すると、build した物を手元の空いている port で起動し、ページの応答ヘッダーと `script` の nonce を確かめて止める（CI と同じ検査。[docs/design.md](docs/design.md) の 7.1）。`built page check passed` が出れば通っている。続けて `node apps/web/scripts/check-browser.mjs` を実行すると、実際の Chrome で画面を操作して確かめる（同 7.2）。Dev Container には Chrome が入っていないので、CI に任せるか、Chrome のある環境で実行する（場所は `CHROME_PATH` で指定できる）

コンテナ専用の volume に置くのはルートの `node_modules` だけで、手元のルートの `node_modules` とは混ざらない。`apps/web` と `packages/core` の `node_modules` は手元のフォルダに作られ、中身は主にルートの `node_modules` を指す symlink になる。Next.js の開発サーバーの port 3000 は手元へ転送し、Next.js の匿名テレメトリーは止めてある（`NEXT_TELEMETRY_DISABLED=1`）。Node の版を上げるときは、`.node-version` とイメージのタグ・digest を一緒に直す。Node 25 からは Corepack が Node に同梱されないので、Dev Container の `postCreateCommand` と CI（`.github/workflows/ci.yml`）で版を固定して入れている。Corepack は Dependabot が上げないので、Node の版を上げるときに一緒に見直す。`.node-version`、イメージのタグ、ルートと `apps/web` の `package.json` の `engines.node`（メジャー版）が一致することは、`apps/web/src/node-version.test.ts` が確かめる。

Dependabot（月 1 回）が見るのは npm の依存と GitHub Actions だけ。Node（`.node-version` と Dev Container のイメージ）と pnpm（ルートの `package.json` の `packageManager`）は Dependabot が上げないので、Dependabot の PR を見るときに新しい版が出ていないかを確かめ、上げるときは Issue を立てて手で直す。Next.js のメジャー更新も Dependabot からは出ない（[ADR 0004](docs/decisions/0004-vercel-nextjs-server-side.md)）。`@types/node` のメジャー更新も出ないので、Node のメジャーを上げるときに一緒に上げる。Next.js・書体を上げるとき（Dependabot の PR を含む）と、ブラウザへ配る JS に入る依存を足すときは、第三者のライセンスの表示（`apps/web/public/third-party-notices.txt`、[docs/design.md](docs/design.md) の 6.7）の版と文面を見直す。同梱の書体（`apps/web/src/fonts/noto-sans-jp/`）も Dependabot が上げない。上げるときは、配布元の npm の tarball が `noto-sans-jp.css` の先頭に書く integrity と一致することと、同梱する woff2 が tarball の同名のファイルと同じであることを確かめ、SHA-256 の一覧（同じディレクトリの `SHA256SUMS`）を作り直して同じ PR で出す。一覧と実物が合うことは `apps/web/src/bundled-fonts.test.ts` が確かめる（#209）。

依存の更新は、公開から 7 日たった版だけを入れる。Dependabot は 7 日たっていない版を PR にせず（`.github/dependabot.yml` の `cooldown`。脆弱性の修正の PR には掛からない）、pnpm は 7 日たっていない版を lockfile に入れずに失敗する（`pnpm-workspace.yaml` の `minimumReleaseAge`）。脆弱性の修正を急いで入れるときは、その更新で入る版だけ（一緒に上がる間接の依存も含む）を `minimumReleaseAgeExclude` に書いて外し、入れたら消す。

### ローカルで API を動かして確かめる

開発サーバーを起動すると、ブラウザで `http://localhost:3000` を開いて CSV を選べる（評価額の合計、年間配当見込み、業種構成のドーナツと横棒が出て、結果はそのブラウザに保存される）。検査 API（`POST /api/inspect`）を直接確かめる手順は次のとおり。銘柄マスターは合成の 2 銘柄（`9A9A`、`9C9C`）で動く。

1. コンテナの中で開発サーバーを起動する

   ```bash
   pnpm --filter @sakuforge/web dev
   ```

2. 別のターミナルから、合成の CSV を送る。`"result":"aggregated"` を含む JSON が返れば動いている

   ```bash
   printf '銘柄,銘柄,銘柄,銘柄,銘柄,銘柄,銘柄,保有株数,取得単価,現在値,予想1株配当\n--,--,--,--,9A9A,--,--,100,1000,1200,40 ~ 50\n--,--,--,--,9C9C,--,--,10,700,800,1\n' | curl -s -X POST -H 'Content-Type: text/csv' --data-binary @- http://localhost:3000/api/inspect
   ```

要求と応答の形は [docs/design.md](docs/design.md) の 8 節にある。

実際の CSV で試すときは、ファイルを `local-data/`（`.gitignore` 済み）に置き、`--data-binary @local-data/<ファイル名>` で送る。応答とスクリーンショットを Issue や PR に貼らない。銘柄マスターは合成のままなので、実在の証券コードはすべて「銘柄マスターに無い」になり、業種構成は「未分類」だけになる（評価額の合計と年間配当見込みは計算される）。

## 文書

| 文書 | 中身 |
| --- | --- |
| [docs/decisions/](docs/decisions/) | 判断の記録（ADR） |
| [docs/domain-rules.md](docs/domain-rules.md) | 保有 CSV、検査所見、構成計算の規則 |
| [docs/design.md](docs/design.md) | 全体の流れ、純粋関数の境界、パッケージ構成、銘柄マスターの流れ、Vercel の関数の上限、ブラウザ側の結果と履歴、層ごとの守りの分担と応答ヘッダー、要求・応答・保存する JSON の形 |
| [docs/input-trust-principles.md](docs/input-trust-principles.md) | 入力を信用しない原則 |
| [docs/external-data-policy.md](docs/external-data-policy.md) | 外部データ（東証の銘柄一覧）との約束 |
| [docs/git-workflow.md](docs/git-workflow.md) | branch、PR、merge の規則 |
| [docs/operations.md](docs/operations.md) | Vercel の配備を確かめる・公開する・止める・戻す・使用量を見る・やめる・秘密を入れ替える手順、公開した後に気づく経路、月次の銘柄マスターの更新を確かめる手順、本人が定期的に行う作業の一覧、アカウントを守る設定の確かめ |
| [docs/layer-operations.md](docs/layer-operations.md) | Issue運用と開発体制（計画・実装・レビュー・自動 merge）の手続き |
| [AGENTS.md](AGENTS.md) | agent 向けの作業規則 |
| [SECURITY.md](SECURITY.md) | 脆弱性の連絡方法 |

文書の図は `docs/images/` にある。SVG を手で直さず、`docs/images/src/` の同じ名前のファイルを直して `python3 docs/images/src/build.py` で作り直す。SVG と元のファイルが食い違うと、`validate` が落ちる。

## ライセンスと免責

コードは [MIT License](LICENSE) で公開しています。ライセンスはコードに適用されるもので、SakuForge の名称・ロゴの使用を許諾するものではありません。

SakuForge は投資助言を提供しません。構成比や配当見込みなどの計算結果の正確性・完全性は保証せず、投資判断は利用者自身の責任で行ってください。
