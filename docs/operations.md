# 運用手順

Vercel に載せたアプリを、確かめる・公開する・止める・戻す・使用量を見る・やめる・秘密を入れ替える・月次の銘柄マスターの更新を確かめるための手順です（#114、#201）。
本人が定期的に行う作業の一覧（8）と、アカウントを守る設定の確かめ（9）も、ここに置きます（#232、#252）。
自動レビューと実装役が使うトークンの入れ替え（5.4）も、ここに置きます（#345）。
[設計](design.md)の 7 節で「開発者：安全網」とした操作を、ここに書きます。Vercel の設定と秘密の操作は、
すべて本人が行います（`AGENTS.md` の Human approval）。

秘密の値、配備の URL、非公開のリポジトリの名前、トークンの期限の日付は、この文書にも Issue・PR にも書きません。
画面の名前は 2026-11-17 時点の Vercel のものです。

| したいこと・困ったこと | 節 |
| --- | --- |
| 本番に出す | [2](#2-配備を確かめる) で確かめてから [3](#3-公開する本番のドメインへ出す) |
| 本番がおかしい | [4.2](#42-前の配備へ戻す) で前の配備に戻す。戻せなければ [4.1](#41-手で止める) で止める |
| 攻撃や、想定外の使用量 | [4.1](#41-手で止める) で止める。使用量は [4.3](#43-使用量を見る) |
| 失敗の連絡を受けた | [6.2](#62-本番が動いていることを確かめる) |
| 月次の銘柄マスターが出たかを見る | [7.2](#72-本番の基準日を確かめる)。出ていなければ [7.3](#73-更新が出ていないときに見る場所) |
| トークンの期限が近い・切れた | [5](#5-秘密の入れ替え) |
| 定期的にする作業の一覧 | [8](#8-本人が定期的に行う作業) |
| 今の設定の値 | [1](#1-今の配備の形) |

![本番への出し方。main への merge か月次の更新で build が動き、まだ本番に出ない配備ができる。本人が確かめて Promote すると本番に出る。おかしければ前の配備へ戻すか、止める](images/release.svg)

図は [ADR 0007](decisions/0007-client-boundary-map.md) の決定（2026-12-21、毎回 Promote で出す）によります。1・3・4.2・7 節には、前の決定
（自動の割り当てをオンに戻す）の記述が残っていて、#357 で直します。自動の割り当てが今オフかと、今のプランで Promote を
行えるかは、本人がまだ確かめていません（#357）。

細かい説明は折りたたんであります。▶ の行を押すと開きます。

## 1. 今の配備の形

| 項目 | 値 | 正本 |
| --- | --- | --- |
| プラン | Hobby（非商用・無課金・宣伝なしの間だけ） | [ADR 0006](decisions/0006-unlisted-public-release.md) |
| Root Directory | `apps/web` | Vercel の画面 |
| Build Command | `pnpm run build`（銘柄マスターの取得を含む。`next build` で上書きしない） | `apps/web/package.json` |
| Node・pnpm | Node は `engines` の `26.x`、pnpm は `packageManager` の版（Vercel は両方を読む） | `package.json` |
| 関数のリージョン・最大実行時間 | `hnd1`（東京）・10 秒 | リージョンは `apps/web/vercel.json` の `regions`、最大実行時間は `apps/web/app/api/inspect/route.ts` の `maxDuration`。[設計](design.md)の 5 節 |
| 本番のブランチ | `main`。本番のドメインへの自動の割り当て（Auto-assign Custom Production Domains）は今はオフ。オンに戻すと決めた（案 A、#201） | Vercel の画面 |
| 配備の保護 | Vercel Authentication（Standard Protection） | Vercel の画面 |
| GitHub 連携のコメントと Events | Settings → Git → Connected Git Repository で、Pull Request Comments・Commit Comments・`deployment_status` Events・`repository_dispatch` Events を切っている（配備の URL を PR に書かせないため、#236） | Vercel の画面 |
| 環境変数 | `STOCK_MASTER_TOKEN`・`STOCK_MASTER_URL`（Production だけ、Type は Secret） | [設計](design.md)の 4.6 |
| WAF のレート制限 | 検査 API とページを 1 つの規則で。IP ごとに 60 秒で 30 回を超えたら 429（下の箇条書き） | Vercel の画面。対象と理由は[設計](design.md)の 7 節 |

<details>
<summary>設定ごとの理由と、変えるときの決まり</summary>

- リージョンと最大実行時間はコードが正本です。Vercel の画面（Settings → Functions）にも同じ値を入れてあります。
  変えるときは、リージョンは `vercel.json`、最大実行時間は `route.ts` を PR で変え、画面も同じ値に合わせます。画面だけで変えません
- 自動の割り当てがオフの間は、`main` に merge すると Production として build されますが、本番のドメインには
  出ません（Staged）。本番に出すのは 3 の手順だけです
- 自動の割り当ては、オンに戻すと決めました（2026-11-21、#201 の案 A）。build が通った Production の配備は、そのまま
  本番に出ます。月次の銘柄マスターの更新（7）も Promote なしで本番に出ます。壊れた銘柄マスターは build が失敗し、
  前の配備が残ります（[設計](design.md)の 4.4）。オンに戻すのは本人の操作です
- Build Command を `next build` にすると銘柄マスターの取得が飛ばされ、build が `stock master rejected: unreadable` で
  止まります。`STOCK_MASTER_URL` は GitHub の contents API の形（`https://api.github.com/repos/<owner>/<repo>/contents/<path>`、
  既定以外のブランチなら `?ref=<branch>`）にします。ブラウザの `github.com/.../blob/...` の形だと、取得せずに
  `url_missing_or_not_allowed` で止まります。contents API の形でも、path やブランチが違うと `http_404` になります（#113、#293）
- WAF のレート制限は、Firewall → Configure の Rate Limit の規則 1 つで掛けます（Hobby は 1 つまで）。条件は **Request Path** の
  `Matches expression` で `^/(?!_next/static/|icon\.svg$|third-party-notices\.txt$)` にします（`proxy.ts` の
  matcher から `api/inspect` の除外を外した形。静的ファイルは数えません）。使っていない画像の最適化の入口 `/_next/image` は、
  数えます（`proxy.ts` の matcher からも外す、#248）。数える対象に入れたときの理由は、ページの描画を起こせることでした。
  PR #294 の後は、Vercel の上では基盤が 400 で答え、ページの描画は起こせません（[設計](design.md)の 7.1）。それでも、数える
  対象から外さないことは変えていません。Route（`x-matched-path`）を条件にすると `proxy.ts` の後で
  評価され、止めた要求でも関数の枠が減るので使いません。数える鍵は IP、窓は固定の 60 秒、しきい値は 30 回、動作は 429 です。
  ふつうの使い方（ページを開く・取り込む・再読み込みを数回）は 1 分に 10 回ほどで、掛かりません
- 最初は動作を Log にして Firewall の画面で数え方を確かめてから 429 に切り替え、ブラウザで一度掛けて、ページが 429 のときに
  見える基盤の本文を確かめます（本人の操作。まだ設定していない、#114）。数え方は region ごとです
- プロジェクト名（本番の URL の `*.vercel.app` の名前）は変えません（2026-11-22 に本人が決めた、#231）。名前を変えた後や
  プロジェクトを消した後の古い名前は、第三者が取れうるためです。取られると、同じ URL に偽の画面を出して CSV を集めることも、
  前の利用者のブラウザに残る保存分（[設計](design.md)の 6.2）を読むこともできます。やめるときの扱いは 4.4 にあります

</details>

## 2. 配備を確かめる

配備ごとの URL は保護されています。画面の送信は `credentials: "omit"`（`apps/web/src/client/submit.ts`）なので、ブラウザから
CSV を送っても保護に止められます。関数を確かめるときは、合鍵（5.3）をヘッダーに付けて `curl` で送ります。

```bash
curl -s -i -X POST \
  -H "Content-Type: text/csv" \
  -H "x-vercel-protection-bypass: $(cat local-data/vercel-bypass.txt)" \
  --data-binary @<合成の CSV> \
  "<配備ごとの URL>/api/inspect"
```

- `-i` で応答ヘッダーも出します。ページや静的ファイルは、`-X POST` と本文を外した `GET` で同じように確かめます
- 送る CSV は合成データにします。実際の CSV を送るときは、応答を手元で絞り、表示も記録もしません（#113）
- 確かめること：応答の `x-vercel-id` が `hnd1::hnd1::…`（受け付けも処理も東京）、`docs/design.md` 7.1 のヘッダーと
  `X-Robots-Tag: noindex, nofollow`、検査の結果
- `/_next/image` が閉じていること：`/_next/image?url=%2F&w=64&q=75` と `/_vercel/image?url=%2F&w=64&q=75` を `GET` で送り、
  どちらも基盤の 400（`x-vercel-error: INVALID_IMAGE_OPTIMIZE_REQUEST`）で、`x-matched-path` が付かないことを確かめます。
  Logs → Request Logs に、その要求でページの関数（`/`）が動いた行が出ないことも見ます。手元の `next start` では存在しない path と
  同じ 404 のページになりますが、Vercel は画像の最適化を基盤の側で受けるので 400 になります（[設計](design.md)の 7.1、#289）。
  上流（nextjs/adapter-vercel#133）が直れば 404 のページにできます
- ページが `GET`・`HEAD` だけを受けること：`/` に合成の値の `Next-Action` ヘッダーを付けた `POST` を送り、405（`Allow: GET, HEAD`）が返り、
  Logs にその要求の `Error:` とスタックトレースが出ないことを確かめます（#257）。検査 API 以外の `/api/` の下も同じで、`/api/nope` に
  同じ `POST` を送って 405 が返り Logs に何も出ないこと、`GET /api/nope` は 404 で `Content-Security-Policy` が検査 API と同じ値のままで
  あることを確かめます（#260、#273）
- 関数の実行時間と最大実行時間は、Logs → Request Logs で要求の行を開き、「Execution Duration / Maximum」で見ます
- 配備ごとの URL は、Deployments で配備を開いた画面の Domains にあります。`main` の最新の配備は、ブランチの別名の URL でも開けます

## 3. 公開する（本番のドメインへ出す）

1. 2 の手順で、出したい配備を確かめる。合わせて 3.1 の項目を見る。1 つでも合わなければ出さない
2. Deployments で、その配備の「…」→ Promote → Promote。build し直さずに、そのまま本番のドメインに出ます
3. 本番のドメインで、2 と同じ確かめをする（合鍵は要りません。保護は配備ごとの URL に掛かっています）。続けて 3.2 の項目を見る

- 自動の割り当ては、Settings → Environments → Production → Branch Tracking の Auto-assign Custom Production Domains で
  オンに戻します（1 の案 A）。オフの間は、毎回この手順で出します
- オンに戻した時点から、配備物に入るコードに触れる PR は本人の承認が要ります（`AGENTS.md` の Human approval、#250）。オンに戻したら、
  進行の Issue（#44）にその日付を書き、agent が承認なしで merge しないようにします
- 公開したら、合鍵を消します（5.3）
- 未確認（本人の作業、#357）：自動の割り当てがオフか、配備の「…」に Promote の項目が出るかは、Vercel の画面でまだ確かめていません。
  ほかの未確認は [ADR 0007](decisions/0007-client-boundary-map.md) にあります

### 3.1 出す前に見る項目

画面と検査の動きを確かめる範囲は、画面が開くことと、合成の CSV をコマンドで送った結果までです
（2026-12-23 に本人が決めた、#357）。保護の内側では画面からの取り込みを試せない（2）ので、取り込みの画面は 3.2 で見ます。

- 画面：Vercel にログインしたブラウザで配備ごとの URL を開くと、「CSV を選ぶ」のある最初の画面が出る
- 免責・連絡先・ライセンス：画面の下に免責と連絡先の文が見え、「ライセンス」のリンクが開く
- 検査の結果：[README](../README.md#ローカルで-api-を動かして確かめる) の合成の CSV（`printf` の出力）を `local-data/` に `.csv` のファイルで置き、
  2 の `curl` で送る。合鍵を消した後なら、先に 5.3 で作り直し、確かめる配備を再配備する。
  HTTP 200 で `"result":"aggregated"`、`totalAssetValue` が `128000`、`annualDividend` が `4010` と `5010` になる。
  合成の証券コードは本物の銘柄マスターに無い見込みなので、保有のある業種が未分類だけでも誤りではない
- 応答ヘッダー：ページと検査 API の応答に、2 の「確かめること」のヘッダーが付いている
- 銘柄マスターの基準日：検査の応答の `stockMaster.asOf` が、出したい基準日である（月次の更新なら 7.2）

### 3.2 出した直後に本番で見る項目

シークレットウィンドウで本番のドメインを開いて見ます（ふだんのブラウザの保存分を消さないため）。

- 取り込みの画面：3.1 の合成の CSV を取り込むと、評価額の合計、年間配当見込み、出典の行の基準日が、3.1 の応答と同じになる
- 保存と消去：再読み込みしても同じ結果が出る。「保存した結果を消す」で最初の画面に戻り、再読み込みしても結果は出ない

おかしいときは、4.2 で前の配備に戻します。最初の公開で戻す先が無いときは、4.1 で止めます。

## 4. 止める・戻す・使用量を見る・やめる

### 4.1 手で止める

攻撃や想定外の使用量のとき、プロジェクトを止めます（[設計](design.md)の 7 節の 1 行目の安全網）。

- 止める：Settings → General → Pause Project → プロジェクト名を入力 → Pause Project。本番の配備は
  `503 DEPLOYMENT_PAUSED` を返します
- 再開する：Settings → General → Resume Project。数分で戻り、再配備は要りません

### 4.2 前の配備へ戻す

壊れた配備を本番に出してしまったときに使います。

- Deployments で `main` に絞り、戻したい配備の「…」→ Instant Rollback → 確かめて Confirm Rollback
- Hobby では、1 つ前に本番に出ていた配備にだけ戻せます
- 戻すと、本番のドメインへの自動の割り当てはオフになります。オフの間は、`main` の merge も月次の銘柄マスターの更新も
  本番に出ません
- 直した配備を 3 の Promote で出したら、Settings → Environments → Production → Branch Tracking で自動の割り当てが
  オンになっていることを確かめ、オフならオンに戻します。戻し忘れると、翌月の銘柄マスターの更新が本番に出ません

### 4.3 使用量を見る

- Vercel の左の一覧の Usage で見ます。関数の Active CPU、Provisioned Memory、呼び出しの回数、転送量が、Hobby の無料枠に対してどれだけかが出ます
- Hobby は請求がありません。無料枠を超えると、その機能は 30 日たつまで使えなくなり、止まった本番の配備は
  `503 DEPLOYMENT_PAUSED` を返します。自動では戻らないので、サポートに連絡するか Pro に移します
- 有料にしない（ADR 0006）ので、Pro に移すときは ADR を見直してから決めます
- リージョンを `hnd1` にしてから、無料枠の減り方が変わらないかを見ます（#114）

### 4.4 やめる

- サービスをやめるときも、プロジェクトは消しません。4.1 の Pause Project で止めた状態のまま持ち続けます
  （2026-11-22 に本人が決めた、#231）。消すと、同じ `*.vercel.app` の名前を第三者が取れうるためです（1）
- 終了を知らせる版を配るか、どうしても消すときの順番は、やめると決めたときに決めます。ブラウザの保存分を消す版は
  `apps/web/src/client/storage.ts` に触れるので、そのときに本人の承認を取って作ります（`AGENTS.md` の Human approval）

## 5. 秘密の入れ替え

### 5.1 銘柄マスターを読むトークン

`STOCK_MASTER_TOKEN` は、非公開のリポジトリ 1 つの内容を読むだけの fine-grained token です（[設計](design.md)の 4.6）。
期限があり、期限が切れると Production の build が `stock master fetch failed: http_<status>` で止まり、`next build` は動きません（前の配備は残ります）。

1. 期限の前に、GitHub で同じ範囲（対象は非公開のリポジトリ 1 つ、Contents: Read-only）の新しいトークンを作る
2. Vercel の Settings → Environment Variables で `STOCK_MASTER_TOKEN` を新しい値にする（Production だけ、Type は Secret）
3. `main` の最新の配備を Redeploy し、Build Logs に `stock master fetched` と `stock master validated` が出ることを確かめる
4. GitHub で古いトークンを消す

- 期限の日付は、この文書に書かず、本人の手元（パスワードの管理など）で持ちます
- 漏れた心配があれば、期限を待たずに同じ手順で入れ替えます

### 5.2 Deploy Hook

銘柄マスターを更新したときに Production を build し直すための URL です。Vercel の Settings → Git → Deploy Hooks で作り、
非公開のリポジトリの secret に置きます（[設計](design.md)の 4.6）。

- URL を知っていれば誰でも build を起こせるので、トークンと同じに扱います
- 漏れた心配があれば、Deploy Hooks で消して作り直し、非公開のリポジトリの secret を新しい URL にします

### 5.3 配備の保護の合鍵

配備ごとの URL の保護の内側へ `curl` で送るための、Protection Bypass for Automation の合鍵です（2026-11-17 に本人が決めた）。

- 公開まで 1 本を使い回します。置き場所は、本人の手元の git の対象外のファイル（`local-data/vercel-bypass.txt`）と、パスワードの管理です
- 値を表示しません。URL のクエリに付けず、ヘッダー `x-vercel-protection-bypass` で渡します
- 公開したら消します。漏れた心配があれば、すぐ作り直します
- 作る・消す・作り直すのは、Settings → Deployment Protection → Protection Bypass for Automation です。作り直すと
  古い合鍵では前の配備に入れなくなるので、確かめたい配備は再配備します

### 5.4 自動レビューと実装役のトークン

`CLAUDE_CODE_OAUTH_TOKEN` は、このリポジトリの Actions のシークレットです。Vercel には置きません。自動レビュー（`.github/workflows/claude-review.yml`、
必須のチェック）と実装役（`.github/workflows/implement.yml` と `repair.yml`）の両方が、本人の Claude のアカウントで動くために使います（#345）。
切れる・取り消すと `claude-review` が通らなくなり、すべての PR が merge できなくなります（閉じる側に倒れます）。実装役も止まります。

1. 本人が、手元の PC で `claude setup-token` を実行し、本人の Claude のアカウントで新しいトークンを作る。トークンは画面に出るだけで、
   どこにも保存されない
2. このリポジトリの Actions のシークレット `CLAUDE_CODE_OAUTH_TOKEN` を新しい値にする
3. 開いている PR の `claude-review` を走り直し、通ることを確かめる。記録で「Review」の段が動いたことも見る（`main` を取り込んだだけの
   更新では、レビューを省いて通るので、トークンの確かめにならない）

- 期限の日付と値は、この文書に書かず、本人の手元（パスワードの管理など）で持ちます（5.1 と同じ）
- 漏れた心配があれば、期限を待たずに、発行元で取り消してから上の手順で入れ替えます。漏れると、本人の Claude のアカウントの枠を
  第三者に使われます
- 実装役の側は、次に `実装` ラベルを付けた Issue で動くことで確かめます。入れ替えを確かめるためだけにラベルを付けません
- トークンが原因の失敗は、レビューの指摘による失敗と見分けにくいです。draft でない、本人か実装役の PR で、指摘のコメントが
  無いまま `claude-review` の失敗が続いたら、トークンを疑います。draft の PR はレビューせずに失敗にし、実装役以外のボットの PR では
  動かないので（[`docs/layer-operations.md`](layer-operations.md) の開発体制）、どちらもトークンが有効かどうかの手がかりになりません
- `claude setup-token` で作ったトークンは 1 年で切れます（2026-12-24 に
  [公式資料](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token)で確かめた）。作った日を、本人の手元に控えます
- まだ確かめていないこと（#345）：新しいトークンを作ると古いものが無効になるか、古いものを取り消す画面の場所、無効のときに出る
  失敗の文言。確かめるまでは、上の手順で入れ替えた後も、古いトークンが有効なまま残ることがあるものとして扱います。確かめたら、
  ここに書きます

## 6. 公開した後に気づく

公開した後に壊れていることに気づく経路です（#216）。外部の監視サービスと依存は足しません。build の失敗に気づく経路と、
月次の銘柄マスターの更新の流れは 7 にあります（#201）。

### 6.1 関数のログの残り方

- Hobby では、関数のログ（Runtime Logs）は 1 時間で消えます。ログを外へ送る Drains は Pro 以上で、Hobby では使えません
  （Vercel の公式資料「Runtime Logs」「Working with Drains」で 2026-11-20 に確かめた。2026-11-22 に本人が画面で確かめ、プロジェクトの Logs の Timeline で選べる範囲は 1 時間まで）
- `internal_error` のときに残るのは固定の理由 1 語だけです（[設計](design.md)の 8.3、#97）。1 時間を過ぎると、これも残りません
- 失敗の連絡を受けたら、ログで原因を追うより先に、6.2 と同じ合成の CSV で再現するかを確かめます

### 6.2 本番が動いていることを確かめる

月次の銘柄マスターの更新を本番に出したとき（#201）と、失敗の連絡を受けたときに行います。

1. 本番のドメインへ、合成の CSV を 1 回送る（2 の `curl` から合鍵のヘッダーを外したもの。本番のドメインは保護の外です）
2. 応答が HTTP 200 で `"result":"aggregated"`、`stockMaster.asOf` が出したい基準日であることを確かめる
3. 違えば、4.2 で前の配備に戻すか、4.1 で止めてから原因を調べる

- 実際の CSV は送りません。結果も記録しません

### 6.3 本番のドメイン

- 独自ドメインは割り当てず、Vercel の既定の URL（`*.vercel.app`）だけを使います（2026-11-21 に本人が決めた）。
  登録の更新を忘れて、第三者に同じ名前を取られることがないためです
- 独自ドメインを使うと決め直すときは、登録の自動更新を有効にし、期限と登録先は本人の手元で持ちます（5.1 のトークンと同じ扱い）。
  手放すときは、先に配備から外してから登録をやめます

## 7. 月次の銘柄マスターの更新

本番の銘柄マスターは、月 1 回の更新で先月末の基準日に替わります（[設計](design.md)の 4.1）。基準日が古くても関数は
止まらない（[設計](design.md)の 4.4）ので、更新が本番に出たかは、毎月この節の手順で確かめます（#201）。

### 7.1 毎月起きること

1. 非公開のリポジトリの定期実行が、東証の月次 Excel から JSON を作って commit し、Deploy Hook（5.2）を呼ぶ
2. Vercel が `main` の Production を build し直す。build の前に JSON を取得し、build で検証する（[設計](design.md)の 4.5）
3. build が通れば、自動の割り当て（1）で本番のドメインに出る。失敗すれば前の配備が本番に残る

### 7.2 本番の基準日を確かめる

更新の定期実行が終わったころに、次のどちらかで、本番の基準日が先月末になっていることを確かめます。

- 本番のドメインの画面で合成の CSV を新しく取り込み、集計の後の出典の行の「（YYYY年M月末時点）」を見る。画面は前に
  取り込んだ結果をブラウザから戻して、その時点の基準日を出すので、開いただけでは確かめられない
- 6.2 の手順で本番のドメインに合成の CSV を送り、応答の `stockMaster.asOf` を見る

送る CSV は合成データにします。東証の公開が遅れた月は、基準日が先々月末のままでも誤りではありません
（[外部データとの約束](external-data-policy.md)の 3 節。月末時点の一覧を最新のように扱わない）。

### 7.3 更新が出ていないときに見る場所

上から順に見ます。

| 順 | 見る場所 | 分かること |
| --- | --- | --- |
| 1 | 非公開のリポジトリの定期実行の結果 | 生成か形の確認で止まり、Deploy Hook を呼んでいない（[設計](design.md)の 4.4 の 1 行目） |
| 2 | Vercel の Deployments（`main` の Production） | Hook の後に配備が作られたか。作られていなければ、Hook の URL（5.2）と呼び出しの回数の上限を疑う |
| 3 | その配備の Build Logs | `stock master fetched` と `stock master validated`（基準日が出る）が出たか。`stock master fetch failed` なら取得の失敗（トークンの期限切れは 5.1）、`stock master rejected` なら検証の失敗で、どちらも後ろの理由の語を見る |
| 4 | 配備の状態 | build は通ったが Staged のままなら、自動の割り当てがオフになっている。3 の Promote で出し、4.2 のとおりオンに戻す |

### 7.4 build の失敗に気づく経路

build の失敗では本番は止まらないので、Vercel の通知で気づきます（Vercel の資料「Notifications」）。

- Deployment Failures の通知は、配備の作成者（deployment owner）に Web と email で届きます。既定でオンなので、
  Team の Settings → My Notifications でオフにしません
- Deploy Hook から始まった配備の作成者が誰になるかは、資料に書かれていません。最初の月次の更新（または試しに Hook を
  呼んだとき）に、Deployments の作成者の欄と、失敗の通知が本人に届くかを確かめます（本人の操作。まだ確かめていない）
- 通知が届かない形だと分かったら、7.2 の毎月の確かめで気づきます。そのときは通知の代わりを Issue を立てて決めます

## 8. 本人が定期的に行う作業

公開した後に本人が手で続ける作業の一覧です（2026-11-27 に本人が決めた、#232）。どれも、忘れてもすぐには壊れません。
手順と期限は右の正本にあり、ここには写しません。作業を足す・やめるときは、先に正本を直してから、この表を合わせます。
期限が近づいたことを知らせる仕組みは置いていません。

| 頻度 | 作業 | 正本 | 忘れたとき |
| --- | --- | --- | --- |
| 毎月 | 月次の銘柄マスターの更新で build された配備を、本番のドメインに出す（Promote） | [3](#3-公開する本番のドメインへ出す)、[ADR 0007](decisions/0007-client-boundary-map.md) の「本番前の Promote を追加の関門にする」 | 本番の銘柄マスターが古いままになる |
| 毎月 | 本番の銘柄マスターの基準日を確かめる | [7.2](#72-本番の基準日を確かめる) | 古い基準日のまま動き続ける。関数は止まらないので、ほかでは気づかない |
| 毎月 | Dependabot の PR を見るときに、Node・pnpm の新しい版が出ていないかを確かめる | [README](../README.md#開発環境dev-container) の「開発環境」 | Dependabot は Node・pnpm を上げないので、版が古いままになる |
| 期限の前 | `STOCK_MASTER_TOKEN` を入れ替える | [5.1](#51-銘柄マスターを読むトークン) | Production の build が止まる（前の配備は残る）。月次の更新が本番に出なくなる |
| 期限の前／切れたとき | `CLAUDE_CODE_OAUTH_TOKEN` を入れ替える | [5.4](#54-自動レビューと実装役のトークン) | `claude-review` が通らず、PR が merge できない。実装役も止まる |
| 最長 6 か月ごと（期限の前） | Interaction limits を更新し、正本の期限を書き直す | [`docs/git-workflow.md`](git-workflow.md#github-の側で有効にしておく設定) の「GitHub の側で有効にしておく設定」 | 外部の人の Issue・コメント・PR を止める設定が、期限で外れる |
| 配備の後など | Usage で無料枠の減り方を見る | [4.3](#43-使用量を見る) | 無料枠を使い切って本番が止まるまで気づかない |
| 更新のとき | Next.js・書体を上げるときと、ブラウザへ配る JS に入る依存を足すときに、第三者のライセンスの表示を見直す | [設計](design.md#67-第三者のライセンスの表示)の 6.7、[README](../README.md#開発環境dev-container) の「開発環境」 | `next` の版と、同梱の書体の CSS に書いた版・OFL の文面の食い違いは、`apps/web/src/third-party-notices.test.ts` が失敗して気づく。依存を足したときの漏れは、テストでは気づかない |

- 毎月の Promote は、本番のドメインへの自動の割り当てをオフのままにする決定（ADR 0007、2026-12-21）によります。1・3・4.2・7 節と
  [設計](design.md)の 4.1 には、オンに戻す前提の記述が残っていて、#357 で直します。直るまで、自動の割り当ては ADR 0007 に従います
- 今のプランで Promote を行えるかは、本人がまだ確かめていません（#357）。行えないと分かれば、この行は ADR 0007 の見直しに
  合わせて直します
- トークンの期限と Interaction limits の期限の日付は、この表に書きません。トークンの期限は、`STOCK_MASTER_TOKEN`（5.1）も
  `CLAUDE_CODE_OAUTH_TOKEN`（5.4）も本人の手元、Interaction limits の期限は `docs/git-workflow.md` が正本です
- `CLAUDE_CODE_OAUTH_TOKEN` は、公開の前から使っています。切れても本番は壊れませんが、入れ替えるまで PR が merge できません（5.4）

## 9. アカウントを守る設定

本番を書き換えられるのは、`main` への merge（その後の Promote か、自動の割り当てがオンのとき）、Vercel の画面（配備・Promote・
環境変数）、このリポジトリに入れた GitHub App の書き込みです。`main` の ruleset と必須のチェック（[`docs/git-workflow.md`](git-workflow.md#branch-protectionruleset)）が守るのは
PR を通る変更で、GitHub と Vercel のアカウントそのものは、次の設定で守ります（2026-11-27 に本人が決めた、#252）。
アカウントを取られると、プロジェクト名を取られたとき（1）と同じことが利用者に起きえます。

確かめるのも直すのも本人です（`AGENTS.md` の Human approval）。agent からは、どの項目も見えません。
復旧コードと設定の値は、この文書にも Issue・PR にも書きません。確かめた結果として書くのは、日付だけです。
入れている App を外すかどうかの判断は、ここでは扱いません（#345）。

### 9.1 GitHub

- 二要素認証が有効である
- 復旧の手段（復旧コードなど）を、本人の手元（パスワードの管理など）で持っている
- このリポジトリに入れている GitHub App が、本人が入れたものだけである
- 書き込みができる App の権限が、要る範囲だけである。実装役の App `sakuforge-impl` は、入れた先と権限が
  [`docs/git-workflow.md`](git-workflow.md#github-の側で有効にしておく設定) の「GitHub の側で有効にしておく設定」の記述と同じである

### 9.2 Vercel

- 二要素認証が有効である
- 復旧の手段を、本人の手元で持っている
- ログインの方法を分かっている。GitHub 連携でログインする形なら、GitHub のアカウントが両方の入口になる（9.1 の項目が Vercel にも効く）
- Team のメンバーが本人だけである

### 9.3 確かめた日付

- まだ確かめていません（本人の操作、#252）
- 確かめたら、上の行を「9.1 と 9.2 の項目は、YYYY-MM-DD に本人が GitHub と Vercel の画面で確かめました（#252）」の形に書き直します
  （`docs/git-workflow.md` の「GitHub の側で有効にしておく設定」と同じ書き方）。合わない項目は、本人が画面で直してから日付を書きます
