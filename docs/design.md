# 設計

この文書は、sakuforge の純粋関数の境界、パッケージ構成、銘柄マスター JSON の流れ、層ごとの守りの分担の設計の正本です。判断は
ADR 0003（言語は TypeScript）と ADR 0004（Vercel と Next.js、検査と集計はサーバー関数）にあり、ここでは
それを形にします。規則（上限値、所見 code、構成計算）は[ドメイン規則](domain-rules.md)を正本とし、
ここに再掲しません。上限値だけは、5 節で Vercel の上限と比べるために写します。

## 1. 全体の流れ

```mermaid
flowchart LR
  subgraph browser["利用者のブラウザ"]
    direction TB
    pick["保有 CSV を選ぶ"]
    view["ダッシュボードを描く"]
    keep["結果 JSON を保持<br/>次回以降の比較（#4）"]
  end
  subgraph vercel["Vercel のサーバー関数（検査 API）"]
    direction TB
    core["検査と集計<br/>packages/core"]
  end
  local["非公開のリポジトリ<br/>月1回 銘柄マスター JSON を生成"]
  pick -- CSV --> core
  core -- 結果 JSON --> view
  view --> keep
  local -- build のときに取得 --> core
```

ブラウザは CSV をサーバー関数へ送り、関数は core で検査と集計をして結果を JSON で返します。サーバーは CSV も
結果も保存しません。銘柄マスターは関数の中だけで使い、ブラウザへ配りません（ADR 0004）。招待の確認は
ありません（[ADR 0006](decisions/0006-unlisted-public-release.md)）。

## 2. 純粋関数の境界

core（`packages/core`）は、入力だけから結果が決まり、保存・通信・時計・乱数・ログを持たない関数だけを置きます。

| | 内容 |
| --- | --- |
| 入力 | CSV のバイト列（`Uint8Array`）または decode 済みの文字列と、銘柄マスター（検証済みの値）。大きさの上限は、バイト列は byte 数、文字列は長さ（UTF-16 の符号単位の数）で数える |
| 出力 | 検査結果（`valid`、件数、所見、照合結果）と集計結果。検査結果の形と構成計算の規則は[ドメイン規則](domain-rules.md)の6・7節。集計結果の項目は ADR 0005 の「流れ」の3、JSON の形は[8](#8-要求応答保存する-json-の形) |
| 10進 | 金額・株数・構成比は文字列で受け渡し、core の中でも2進浮動小数点（`number`）で計算しない |
| 例外 | 利用者向けの結果は固定 code と固定 message だけにする。例外の文字列を結果に入れない（[入力を信用しない原則](input-trust-principles.md)） |

decode（UTF-8 と CP932）は core の中に置きます。`TextDecoder` は Node.js にもブラウザにもある標準の機能で、
副作用を持たないので、core のテストで文字コードの規則まで確かめられます。core をブラウザ側へ移す保険の案
（ADR 0004 の「検討した他の案」）でも、そのまま動きます。

core の外（`apps/web` のサーバー関数）に残るもの:

- リクエストの受け取りと、サイズ上限+1 byte までの読み込み
- 実行時間の上限。独自の時計は持たず、関数全体の `maxDuration` に任せる（[5](#5-vercel-の関数で処理するときの上限)）
- 銘柄マスター JSON の読み込みと検証（[外部データとの約束](external-data-policy.md)）
- 結果 JSON への変換と、出典・基準日の付加
- ログに内容を出さないこと。残すのは、`internal_error` を返すときの固定の理由 1 語だけ（[8.3](#83-応答検査へ進めなかったときhttp-4xx5xx)。#97）
  - `console` の呼び出しは `biome.json` の `noConsole` で lint の error にしている。例外は呼び出しの直前の `// biome-ignore lint/suspicious/noConsole: <理由>` で 1 か所ずつ付け、ファイルやディレクトリごと外さない（今は 4 か所：`errors.ts` の `internal_error`、build のときの `next.config.ts` の銘柄マスターの件数と基準日、`scripts/fetch-stock-master.mjs` の取得の失敗の理由と結果の 2 か所）。テスト（`*.test.ts(x)`）は `console` を見張るために参照するので、規則から外している（#194）

画面側のコード（`apps/web/src/client/` と、`app/` の `"use client"` のファイル）はブラウザへ配るので、
サーバー側（`src/server/`、`app/api/`）と core を読み込みません。銘柄マスターと検査の処理をサーバー関数の
外へ出さないためです。画面が使う型と上限値は画面側に写して持ち、両側の一致はテストで確かめます。
読み込みの向きは `apps/web/src/import-boundary.test.ts` が、間接の読み込みまで辿って確かめます（#127）。
入口は、上の画面側のコードと、画面を組み立てる `app/` のサーバー側の部品（`app/page.tsx`、`app/layout.tsx`、
`app/not-found.tsx`）です。この 3 つはブラウザへ配りませんが、サーバー側と core を読み込まないことは同じように
確かめます（#348）。
このテストは見逃さないことを優先し、画面側のファイルが禁止先を指す文字（`@sakuforge/core`、`src/server` など）を
含むだけで、コメントの中でも失敗します。

画面側のファイルが、種類ごとに決めたブラウザの API・import・要素だけを使っていることは、
`apps/web/src/client-boundary.test.ts` が確かめます（[2.1](#21-画面側のファイルの地図)、#348）。

画面側のコードを移しても画面の出力が変わらないことは、`apps/web/src/dashboard-render.test.ts` が確かめます（#359）。
Dashboard 全体を状態ごとに描き、HTML を期待値のファイル（`apps/web/src/__snapshots__/`。承認の対象）と比べます。
守るのは出力する HTML（文言、数字、属性、弧の値、色）と、免責などの 4 行がどの状態でも noscript の外にあることです。
クリックの後、effect の中の動き（保存の読み書き、読めない保存分の案内）、CSS の見た目、Dashboard の外の画面
（`render-failed.tsx` と `app/not-found.tsx` の出力）は守りません。
`app/page.tsx` と `app/not-found.tsx` が `await connection()` で要求を待つことは、
`apps/web/src/server/page-config.test.ts` が確かめます（[7.1](#71-応答ヘッダー)）。

### 2.1 画面側のファイルの地図

画面側のファイルは、6 種類（保存、通信、移動・リンク、数字、免責・文言、見た目だけ）と、それらをつなぐ役に
分けます。分け方と守り方の判断と理由は [ADR 0007](decisions/0007-client-boundary-map.md) にあり、ここには
ファイルごとの表と、表を守るテストの説明を置きます。表は目指す形です。今はまだ移している途中で、移す作業は #328 の子の Issue で
行います。

「ファイル」の列は、`app/` と書いたもの以外は `apps/web/src/client/` のファイルです。「import してよいもの」の
列でコードの書体にした名前は、`next/server` と `next` と `react` を除いて、`src/client/` のファイルの名前から
拡張子を除いたものです。react、`next/server`、`next` はパッケージで、CSS は CSS のファイルです。表に書いていない
API と読み込み先は、使えないものとして扱います。

| 種類 | ファイル | 使ってよいブラウザの API | import してよいもの |
| --- | --- | --- | --- |
| 保存 | `storage.ts` | `window.localStorage`、`window.confirm`、`Date` | `api-response`、`messages` |
| 通信 | `submit.ts` | `fetch`、`AbortController`、タイマー | `api-response` |
| 通信 | `api-response.ts`、`precheck.ts` | なし | なし |
| 移動・リンク | `navigation.tsx` | `window.location.reload`、`<a>` 要素 | `messages`、react |
| 数字 | `format.ts`、`sectors.ts`、`result-view.ts`（これから作る） | `Intl`、`Date`（整形だけ） | `api-response` の型、数字の側どうし |
| 免責・文言 | `messages.ts`、`screen-state.ts`、`footer.tsx` | なし | 型、`messages`、`navigation`（`footer.tsx` だけ）、数字の側 |
| つなぎ役 | `dashboard.tsx` | DOM のイベントと、選ばれた `File` の名前と大きさ（中身は読まない） | 上の全部と、見た目の部品 |
| つなぎ役（ブラウザ側） | `render-failed.tsx`、`app/error.tsx`、`app/global-error.tsx` | なし | `navigation`、`messages`、`render-failed`、CSS |
| つなぎ役（サーバー側の部品） | `app/page.tsx`、`app/layout.tsx`、`app/not-found.tsx` | なし。サーバー側の出口（`process.env`、`next/headers`、Node の `fetch`、`fs`）も使わない | `navigation`、`messages`、`dashboard`、`next/server`、`next` と `react` の型、CSS |
| 見た目だけ | `sector-charts.tsx`、`figures.tsx`（これから作る）、`notice-band.tsx`（これから作る） | なし。`<a>` も書かない | react と型だけ |
| テスト専用 | `test-data.ts` | なし | なし。テスト以外から import しない |

`navigation.tsx` は作りました（#352）。中身は、行き先の一覧（トップ、ライセンスの表示、ソースの場所の 3 つ）、
行き先を一覧のキーで選ぶリンクの部品、再読み込みの関数です。

`footer.tsx` も作りました（#353）。中身は `dashboard.tsx` にあったフッターで、受け取るのは、保存の説明を出すか
どうかだけです。免責、基盤の記録、連絡の方法、ソースの場所へのリンクの 4 つは、条件を付けずに書いています。
出典の行と基準日の文の形（「出典：…（…）」「…年…月末時点」）は、`messages.ts` の関数に置きました。
出典の行の関数は、文を 1 つの文字列にせず、文字の並び（「出典：」、出典、「（」、基準日、「）」）で返します。
1 つにつなぐと、文字は同じでも、ブラウザが描く行の幅が 1 画素に満たない分だけ変わるためです。
画面の期待値のファイルにはこの違いが出ないので、`footer.test.ts` が文字のつなぎ目の数と位置を見ます。

これから作るファイルの中身は次のとおりです。名前は案で、作るときに変わることがあります。

- `result-view.ts`：結果を、整形の済んだ文字の束に直す。配当を 1 値か範囲かで選ぶ判定と、所見のまとめもここに置く
- `figures.tsx`、`notice-band.tsx`：`dashboard.tsx` から切り出す部品

**地図を守るテスト。** 地図は `apps/web/src/client-boundary.test.ts` が守ります（#348）。上の表は、テストの中にもデータとして持っています。
表の行とテストのデータが違うと、テストが落ちます。表を直すときは、同じ PR でテストのデータも直します
（このテストは承認の対象です）。

テストは Biome に頼らず、`src/client/` と `app/` を自分で歩いて全ファイルを読みます。歩く外のファイルも、
画面側から import で辿れるなら読みます。コードは、文字で探さずに構文木で読みます（Vitest が持つ `parseAst` を使い、
依存は足していません）。文字で探すと、変数名の `open`、コメントの中の `document`、import のパスの `src` を、
グローバルの名前や属性と取り違えるためです。`parseAst` は Vite の側で非推奨の印が付いています。Vitest を上げて
無くなったときは、このテストの読み方を直します。見るのは次の点です。

- **地図に無いファイル**：`src/client/` と `app/` にあるファイルと、import で辿れるファイルは、表にあるか、
  テスト（`*.test.*`）か、地図の外に置くと決めたファイル（`app/globals.css`、`app/icon.svg`、サーバー関数の
  `app/api/inspect/route.ts`）でなければ落とす
- **歩く外の置き場**：Next.js は `pages/`、`src/pages/`、`instrumentation.ts`、`middleware.ts` などからもコードを拾う。
  テストが歩くのは `src/client/` と `app/` だけなので、`apps/web/` の直下と `apps/web/src/` の直下にあってよい名前を
  一覧に持ち、一覧に無い名前があれば落とす（`.` で始まる名前は見ない。`src/` の直下の `*.test.ts` は通す）
- **import**：表の「import してよいもの」を、許す一覧として見る。「型」は `import type` など型だけの import。
  `import()`、`export ... from` も同じに見て、辿れない相対パスは落とす
- **`react` と `next/server` から読み込む値**：パッケージを import できる行でも、値は名前の許す一覧で見る。
  `react` は、「見た目だけ」と `navigation.tsx` が `Fragment` だけ、`dashboard.tsx` が `Fragment` と今使っている hook
  （`useEffect`、`useId`、`useReducer`、`useRef`、`useState`）。`next/server` は `connection` だけ。JSX を使わずに
  要素を作る `createElement` や `cloneElement`、応答の後で動く `after` は、どの行でも落ちる。既定の import と
  `import * as` も落とす。型の import は数えない
- **グローバルの名前**：禁止の一覧で見る。ブラウザの出口（`window`、`document`、`fetch`、`localStorage`、
  `location`、タイマー、`Date`、`Intl` など）と、Node の出口（`process`、`require`、`Buffer`、`import.meta` など）の
  両方を入れている。表の「使ってよいブラウザの API」に書いた名前だけを、その行のファイルで通す。
  同じ名前のローカルの変数や引数、型の名前は数えない。型だけの import で付けた名前は、実行時には消えるので、
  ローカルの名前に数えない
- **プロパティの名前**：手元の値から外へ出る道の名前（`view`、`ownerDocument`、`defaultView`、`getRootNode`、
  `constructor`、`fetch`、`sendBeacon`、`localStorage`、`sessionStorage`、`indexedDB`、`cookie`、`innerHTML`、
  `outerHTML`、`insertAdjacentHTML`、`srcdoc`、`contentWindow`、`contentDocument`）を、禁止の一覧で見る。
  `e.view`、`e["view"]`、`const { view } = e` のどれでも落とす。グローバルの名前から始まる道（`window.localStorage`）は、
  上のグローバルの名前の決まりで見る。`dashboard.tsx` では、ファイルの中身を読む呼び出し（`.text()`、
  `.arrayBuffer()`、`.stream()`、`.bytes()`）も落とす
- **要素**：許す一覧で見る。どのファイルでも書けるのは、`html`、`body`、`title`、`div`、`header`、`main`、`footer`、
  `section`、`h1`、`h2`、`p`、`span`、`ul`、`li`、`details`、`summary`、`button`、`input`、`label`、`svg`、`rect`、
  `circle`、`line`、`text`（今のコードにある要素）。`<a>` を書けるのは `navigation.tsx` だけ。一覧はテストの
  `ELEMENTS` にあり、足すには承認が要る。大文字で始まる名前は部品として扱うが、その名前が import、関数、クラス、
  関数で初期化した `const`、引数のどれでもなければ落とす（`const Tag = "img"` と書いて `<Tag />` とする道を
  塞ぐため）。`<tags.T />` のようにメンバーで書いた名前も落とす
- **属性**：`dangerouslySetInnerHTML`、`style`、`ref`、`href`、`src` と、同じように読み込み・送信・移動ができる
  `srcSet`、`srcDoc`、`action`、`formAction`、`data`、`poster`、`ping`、`background`、`manifest`、`xlinkHref`、
  `httpEquiv` を名前で見る。部品に渡す props も同じ名前なら落ちる。今、書けるのは `navigation.tsx` の
  `href` だけ。属性の展開（`{...props}`）は、どの属性でも運べるので落とす
- **`biome-ignore`**：この文字は、コメントの外でも全部拾う。許しているのは `dashboard.tsx` の
  `lint/suspicious/noArrayIndexKey` の 1 か所だけ
- **テスト専用のファイル**：テスト以外のファイルが、`*.test.*` と `test-data.ts` を import していないこと
- **テスト用の差し替えの口**：テスト以外のファイルが、`storage.ts` と `submit.ts` の関数を、保存先や通信の関数の
  引数を付けて呼んでいないこと。関数を値として渡すことも落とす。どの引数が差し替えの口かは、テストの中の表に
  持ち、関数の形が表と違うと落ちる
- **React の hook**：「見た目だけ」のファイルは、上の `react` の値の一覧で hook を読み込めない
  （表示の切り替えの状態を許すかは #349 で決める。それまでは下の表の例外 `react:useState`）
- **そのほか**：構文として読めないファイル、`"use client"` 以外の指示（`"use server"` など）、型だけでは済まない
  TypeScript の書き方（`enum`、`namespace`）は落とす

**止められない書き方**（[ADR 0007](decisions/0007-client-boundary-map.md) の「検査が止める範囲」）。
テストが止めるのは、うっかりと素直な書き換えまでです。次の道は残ります。わざと隠した追加は、PR の差分を人が見て
止めます。

- 渡された関数を部品が呼ぶこと。引数や props で受け取った保存先や通信の関数を呼んでも、テストには見えない。
  引数や props で受け取った部品や要素名を JSX の名前に使うことも同じ
- 名前を書かずに探す書き方。文字を組み立てるアクセス（`e["vi" + "ew"]`）、`Reflect.get` など
- 禁止の一覧に無いプロパティとメソッドの名前で、手元の値から辿る道。プロパティの名前は禁止の一覧で見ているので、
  一覧に無い名前（例：`e.currentTarget.form`、`setAttribute`）は通る。`dashboard.tsx` で、選ばれた `File` の中身を
  読むメソッドを呼ばずに取り出して使う書き方（`const read = file.text`）や、`file.slice()` も通る
- 禁止の一覧に無いグローバルの出口。乱数の `Math.random` のほか、一覧に入れていないブラウザの API は通る
  （一覧はテストの `GLOBAL_EXITS`）
- 一覧に無い属性で読み込みや移動をすること（例：`<meta>` の `content`。`<meta>` は要素の一覧で落ちる）
- 表の「（整形だけ）」「（中身は読まない）」のような、使い方の限定。テストが見るのは名前だけ
  （`dashboard.tsx` の、ファイルの中身を読む 4 つの呼び出しを除く）
- `app/layout.tsx` の `metadata` に書く外の URL（`icons` など）。要素を書かないので、テストには見えない
- 地図の外のファイル（CSS、フォントの CSS、アイコン、リンク先の固定のファイル）

**既知の例外。** 今のコードは、移している途中なので、表と違う点があります（main
`77c6f6ea5d56708f79a05fbddb5177357f026350` 時点の違反から、#350、#351、#352 で消えた分を除いたもの）。テストは、今の違反を「ファイルと違反の種類の組」と、その組が
ファイルの中に出る数で、既知の例外の一覧に持ちます。一覧に無い違反があっても、一覧にあるのに違反が無くても、
数が増えても減っても落ちます。一覧に載っているファイルに、同じ違反をもう 1 つ足すことはできません。コードを移す
PR は、同じ PR で一覧と下の表から行を消すか、数を直します。

テストが見つける違いは、次の表のとおりです。「一覧での名前」はテストの中の書き方、「数」はその違反がファイルの
中に出る数で、この表とテストの一覧が違うと、テストが落ちます。

| ファイル | 一覧での名前 | 数 | 中身 | 消す Issue |
| --- | --- | --- | --- | --- |
| `dashboard.tsx` | `global:Date` | 1 | 日付の整形で使っている | #354 |
| `dashboard.tsx` | `global:Intl.DateTimeFormat` | 1 | 日付の整形を自分でしている | #354 |
| `sector-charts.tsx` | `import:./messages` | 1 | 文言を自分で読み込んでいる（誰が渡すかは #349 で決める） | #349、#355 |
| `sector-charts.tsx` | `import:./sectors` | 1 | 数字の側の関数と色を自分で読み込んでいる | #354、#355 |
| `sector-charts.tsx` | `react:useState` | 1 | 折りたたみと軸の切り替えの状態（許すかは #349 で決める） | #349 |
| `dashboard.tsx` | `element:noscript` | 1 | `<noscript>`（置き場所は #349 で決める） | #349 |

「消す Issue」は Issue の題名から当てたもので、どの PR で消えるかは移す作業で決まります。

**テストが落ちたとき。** 実ファイルのテストは、違う点を「ファイル: 種類:名前」の行で出します。
「(×2)」は、そのファイルに 2 回出るという意味です。種類ごとの直し方は次のとおりです。テストは承認の対象なので、
テストの一覧を直す PR には本人の承認が要ります。

- `global`、`property`、`import`、`react`、`next/server`、`element`、`attribute`、`port`、`directive`、`syntax`、
  `test-only`、`biome-ignore`：一覧に無い違反。コードを地図に合わせて直す
- `(listed as a known exception, but not found)`：既知の例外の一覧にあるのに、違反が無い。コードを移した結果なら、
  テストの `KNOWN_EXCEPTIONS` と上の表から、同じ行を消す
- `(found N times, listed with M)`：数が一覧と違う。減ったのなら、テストの一覧と上の表の数を直す。増えたのなら、
  コードを直す
- `unmapped`：地図に無いファイル。テストの `MAP` と 2.1 節の表に行を足す。git が追っていないファイル
  （`.DS_Store`、エディタの一時ファイル）が `src/client/` か `app/` にあるだけでも出るので、先に消す
- `port-table`：`storage.ts` か `submit.ts` の関数の形が、テストの `PORTS` と違う。`PORTS` を関数に合わせる
- `parse`：構文として読めない。コードを直す

次の違いは、名前では分からないので、テストでは見えません。移す作業の中で、人が確かめます。

- 省いた所見の件数の引き算（`reduce` の中の `totalCount - returnedCount`）が `screen-state.ts` にある
- `dashboard.tsx` の部品（`Yen`、`Figures` など）が、数字の整形と判定の関数を自分で呼んでいる
- `app/layout.tsx` の `metadata` と `viewport` の中身（外の URL を書いていないこと）

表のうち、`app/page.tsx`・`app/layout.tsx`・`app/not-found.tsx` は `"use client"` の無い、サーバー側で動く部品です。
ブラウザへは配りませんが、画面を組み立てるファイルとして地図に入れ、`client-boundary.test.ts` と
`import-boundary.test.ts` の両方の入口に入れています（#348）。2 節の終わりのほうの「画面側のコード」
（ブラウザへ配るもの）には入りません。

地図の外に置いているファイルは、`app/globals.css`、フォントの CSS（`src/fonts/noto-sans-jp/`）、`app/icon.svg`、
リンク先の `public/third-party-notices.txt` です。TypeScript ではないので、表に入れていません。

次の行は、置き場所を決めました（#349、2026-12-22）。上の表のセルは変えていません。セルと、境界のテストの許す一覧を
合わせるのは、「直す Issue」の PR です。境界のテストは名前を見るだけなので、「決まり」のうち使い方の限定は、
描画のテストの期待値と PR の差分で見ます。

| 行 | 置き場所 | 決まり | 直す Issue |
| --- | --- | --- | --- |
| ファイルの入口（`onFileChange`、`<input type="file">`） | `dashboard.tsx`（つなぎ役）。動かさない | 選ばれた `File` は、名前と大きさを読み、`submitCsv` へ渡すだけ。中身を読む呼び出し（`text`、`arrayBuffer`、`stream`、`bytes`）は境界のテストが止める | #355（テストの一覧だけ） |
| 業種の軸（17／33）の切り替えの状態 | `dashboard.tsx`（つなぎ役）へ移す | 結果があるときだけ描かれる部品が状態を持ち、選んだ軸の構成だけを `sector-charts.tsx` へ渡す。結果を消すと 17 業種に戻る動きは変えない | #354、#355 |
| 保有の無い業種の折りたたみの状態 | `sector-charts.tsx`（見た目だけ）に残す | 数字も文言も変えない表示の切り替えだけ。「見た目だけ」が読み込める hook は、`sector-charts.tsx` の `useState` だけ | #355 |
| `sector-charts.tsx` が使う文言（`MESSAGES.notComputable`、`unknownIncluded`） | 免責・文言の側が文字にし、`dashboard.tsx` が渡す | 出すかどうかも免責・文言の側で決める（出さないときは `null`）。「見た目だけ」は `messages` を読み込まない | #355 |
| 値に付く「—」「その他」「%」 | 数字の側が作る束に入れる | 出すかどうかの判定と文字を同じ側に置く。見出しとボタンの名前は、今のまま JSX に直に書く | #354、#355 |
| `NoticeBand` が使う文言（`MESSAGES.inspectionFailed`、`omittedFindings`） | 免責・文言の側（`screen-state.ts`）が帯の文言の束にし、`dashboard.tsx` が渡す | `reduce` と `Notice` の形は変えない。「該当する証券コード」と「閉じる」は、見出しとして `notice-band.tsx` に直に書く | #355 |
| ドーナツの弧の長さの計算（`CIRCUMFERENCE`、`arcs`） | `sector-charts.tsx`（見た目だけ）に残す | 受け取った整数から SVG の属性の値を出すだけで、結果を文字として出さない。数字の側の束には整数の `hundredths` を残す | #354 |
| `metadata` と `viewport` | `app/layout.tsx` に残す | `robots` は外さない（`page-config.test.ts` が見る） | なし |
| `connection()` | `app/page.tsx` と `app/not-found.tsx` に残す | CSP の nonce のための行で、外さない。`next/server` から読み込むのは `connection` だけ。2 つのファイルに行があることは `page-config.test.ts` で見る | なし（テストは描画のテストの Issue で足す） |
| `<noscript>` | `dashboard.tsx`（つなぎ役）に残す | `noscript` 要素を書けるのは `dashboard.tsx` だけ。中は固定の文言 1 つ | #355（テストの一覧だけ） |
| ドーナツの色の定数（`SECTOR_COLORS`、`OTHER_COLOR`） | `sectors.ts`（数字）に残す | 「見た目だけ」は色を値で受け取り、`sectors` を読み込まない | #355 |

このうちテストが名前で見つけられるのは、`sector-charts.tsx` の状態（`react:useState`）と文言（`import:./messages`）、
`<noscript>`（`element:noscript`）の 3 つで、上の既知の例外の表に入れています。「直す Issue」の PR で消します。

## 3. パッケージ構成

pnpm workspace は次の2つのパッケージで構成します。

| パッケージ | 中身 | 依存してよいもの |
| --- | --- | --- |
| `@sakuforge/core`（`packages/core`） | CSV の検査、集計、型 | 10進演算と入力検証の最小限の依存だけ。React、Next.js、実行環境固有の API に依存しない |
| `@sakuforge/web`（`apps/web`） | Next.js（App Router）の画面と、サーバー関数（検査と集計） | `@sakuforge/core` |

`@sakuforge/core` の入口は、検査を通ったものだけを集計する `inspectAndAggregateHoldingsCsv` の 1 つです。
ほかに公開するのは、その入力と出力を表す型、上限の既定値、所見の固定 message、銘柄マスターの検証で使う
`checkStockCode` だけで、検査だけ・集計だけを core の外から呼ぶ道はありません（#126）。

銘柄マスター JSON を生成する道具（取得と変換のスクリプト、定期実行の設定）は、非公開のリポジトリに置き、
このリポジトリには置きません（[4](#4-銘柄マスター-json-の流れ)）。東証の Excel を読む依存を、公開するアプリの
lockfile に入れないためです。`.gitignore` の `data/stock-master/` は、build のときに取得した JSON の置き場
（`apps/web/data/stock-master/stock-master.json`）で、リポジトリに入れません。
追跡されているファイルに `data/stock-master/` の下のファイル、`.csv`、`.xls`、`.xlsx` があると、
`pnpm test` の `apps/web/src/repository-files.test.ts` が失敗します（#193。ファイルの path だけを見て、中身と履歴は見ない）。
合成データはテストのコードの中に書くのを基本とし、合成の CSV をファイルで置くときは、そのテストの許可の一覧に
path を 1 つずつ理由つきで足します。`data/stock-master/` の下と Excel は許可できません。

## 4. 銘柄マスター JSON の流れ

本物の銘柄マスターを用意して配備物に含めるまでの計画です（#66、2026-11-11）。JSON は配備物に含め、
実行時に DB や外部の保存先を読みません。例の値はすべて合成データです。

### 4.1 流れ

```mermaid
flowchart LR
  subgraph priv["非公開のリポジトリ（月1回の定期実行）"]
    direction TB
    fetch["東証の月次 Excel を取得"]
    gen["検証して JSON に変換"]
    put["JSON を commit"]
    fetch --> gen --> put
  end
  subgraph build["Vercel の build（本番）"]
    direction TB
    get["読み取り専用のトークンで JSON を取得"]
    check["検証して配備物に含める"]
    get --> check
  end
  fn["サーバー関数<br/>読み込み → 検証 → core へ渡す"]
  put -- Deploy Hook --> get
  check --> fn
```

1. 月1回、非公開のリポジトリの定期実行が、東証の月次 Excel を取得・検証し、必要な列だけの JSON を生成して
   commit する（[外部データとの約束](external-data-policy.md)の2節）。続けて Vercel の Deploy Hook を呼ぶ
2. Vercel の build は、始める前に読み取り専用のトークンで非公開のリポジトリから JSON を取り、検証してから
   配備物に含める
3. サーバー関数は、配備物の JSON を読み、信用せずに検証してから core へ渡す。ブラウザへは配らない
   （[ADR 0004](decisions/0004-vercel-nextjs-server-side.md)）

build が通った配備が本番に出るのは、本番のドメインへの自動の割り当てがオンのときです。今の設定と、毎月の確かめ方は
[運用手順](operations.md)の 1 節と 7 節にあります（#201）。

JSON と生成の道具は非公開のリポジトリに置き、このリポジトリには置きません（[ADR 0002](decisions/0002-public-repository.md)）。
非公開のリポジトリの名前と URL は、文書・Issue・PR に書きません。元の Excel は保存せず、変換したら捨てます。

### 4.2 JSON の項目

```json
{
  "schemaVersion": 1,
  "asOf": "2026-10-31",
  "fetchedAt": "2026-11-05T00:00:00Z",
  "sourceSha256": "0000000000000000000000000000000000000000000000000000000000000000",
  "stocks": [
    {
      "code": "9A9A",
      "sector17": { "code": "1", "name": "合成業種1" },
      "sector33": { "code": "50", "name": "合成業種50" }
    },
    { "code": "9C9C", "sector17": null, "sector33": null }
  ]
}
```

| 項目 | 内容 |
| --- | --- |
| `schemaVersion` | JSON の版。整数。今は 1 |
| `asOf` | 基準日。月末の日付（`YYYY-MM-DD`）。取得日時と分けて持つ |
| `fetchedAt` | 取得日時 |
| `sourceSha256` | 元の Excel の SHA-256。Excel を保存しない代わりに、どのファイルから作ったかを残す |
| `stocks` | 銘柄ごとの 証券コード、17 業種の code と name、33 業種の code と name。業種が無い銘柄は `null` |

- 会社名は入れない。照合と構成計算に要る項目だけにする（[外部データとの約束](external-data-policy.md)の2節）
- 業種の一覧（保有の無い業種を出すためのもの。[ドメイン規則](domain-rules.md)の7節）は、`stocks` に出てくる業種から
  作る。JSON に業種の一覧を別には持たない
- 33 業種の code は、東証の一覧の値を、先頭にゼロを足さず数字の文字列で持つ（`"50"`、`"1050"`）。core は数値として
  並べるので、表記で結果は変わらない
- `stocks` は配列にする。証券コードを key にした object は、同じ key が重なっても読み込みで気づけないため
- 応答に付ける出典と基準日（[8](#8-要求応答保存する-json-の形)の `stockMaster`）は、この `asOf` から作る

### 4.3 検証

全項目の検証は、読み込むとき（build とサーバー関数）に行います。build を関門にし、検証に失敗した JSON では
配備しません（#113）。サーバー関数は、build で確かめた JSON でも、読み込むたびに同じ項目を確かめ直します
（[入力を信用しない原則](input-trust-principles.md)の1節）。生成する側（非公開のリポジトリ）は、JSON として読めて
版が知っている値であることなど、形の最小限の確認だけを行い、全項目の規則を写して持ちません。規則を 2 か所で
保つと食い違うためです（#131）。

確かめる項目:

- 版が知っている値である
- 件数が下限と上限の中にある
- 証券コードが[ドメイン規則](domain-rules.md)の3節の形式で、重複が無い
- 17 業種の code が 1〜17、33 業種の code が 1〜4 桁の数字で 33 種類以内
- 同じ code には同じ name が付いている
- name が文字数の上限以内で、制御文字を含まない
- 基準日が実在する過去の日付で、その月の末日である（#128）
- 取得日時（`fetchedAt`）が `YYYY-MM-DDTHH:MM:SSZ` の形の実在する日時で、基準日より前でなく、現在より後でない（#128、#176）
- 元ファイルのハッシュ（`sourceSha256`）が 64 桁の小文字の 16 進数である

基準日が月末でないときと、取得日時が基準日より前か現在より後のときは、基準日の誤り（`invalid_as_of`）として拒否します。
取得日時が実在しない日時（`2026-02-30T00:00:00Z`、`2026-10-31T24:00:00Z` など）のときは、形の誤り（`invalid_shape`）として拒否します。

件数は 1,000 件以上 20,000 件以下、name は 100 文字以下とします（#85、2026-11-12）。合成の銘柄マスターは 2 銘柄なので、
件数の下限だけを 1 に下げて読みます。

### 4.4 失敗したときの動き

| 場所 | 失敗したとき | 残るもの |
| --- | --- | --- |
| 生成（非公開のリポジトリ） | 形の確認に失敗したら、JSON を置かず、Deploy Hook も呼ばない。定期実行の失敗の通知で気づく | 前の JSON と前の配備 |
| build（Vercel） | 取得か検証に失敗したら、build を失敗させる | 前の配備 |
| サーバー関数 | 固定の code（`internal_error`）で拒否する。集計を返さない | — |

基準日が古くても止めません。画面に出典と基準日を表示します。古さを理由に止めると、東証の公開が遅れた月に
使えなくなるためです。

### 4.5 環境ごとの銘柄マスター

| 環境 | 銘柄マスター |
| --- | --- |
| 本番（Vercel の Production） | 本物 |
| Preview、手元、CI | 合成（`apps/web/src/server/synthetic-stock-master.ts`）。本物を渡さない |

見分けは、Vercel が付ける環境変数 `VERCEL_ENV` が `production` かどうかだけで行います（#113）。

| 段階 | 本番（`VERCEL_ENV=production`） | 本番以外 |
| --- | --- | --- |
| build の前（`apps/web/scripts/fetch-stock-master.mjs`） | 依存を足さず Node の標準の `fetch` で JSON を取得し、JSON として読めることだけを確かめて `apps/web/data/stock-master/stock-master.json` に書く。設定が無い・取得できない・JSON でないときは build を失敗させる | 何もしない |
| build（`apps/web/next.config.ts`） | 書いた JSON を、サーバー関数と同じ `parseStockMaster`（既定の上限）で検証する。無い・検証に失敗したときは build を失敗させる。合成へ落とさない。JSON はサーバー関数にだけ含める（`outputFileTracingIncludes`） | 何もしない |
| サーバー関数 | 要求のたびに配備物の JSON を読み、検証し直す。読めない・検証に失敗したときは `internal_error`（理由は `stock_master_unreadable` など）。出典は東証、基準日は JSON の `asOf` | 合成（件数の下限だけ 1） |

build と関数が出すのは固定の理由の語だけで、トークン、URL、JSON の中身、例外の文字列を出しません。
要求ごとの読み込みと検証は、合成データで 4,500 件で約 8 ms、20,000 件で約 50 ms でした（2026-11-16、手元）。
CSV の検査に比べて小さいので、読み込みの回数は減らしていません。

### 4.6 秘密

- 非公開のリポジトリを読むトークンは、Vercel の環境変数に置く。1 つのリポジトリの内容を読むだけに絞る
- Vercel の環境変数は 2 つで、どちらも Production だけに、Type は Secret で登録する（#113）
  - `STOCK_MASTER_TOKEN`：読み取り専用のトークン（対象は非公開のリポジトリ 1 つ、Contents: Read-only）
  - `STOCK_MASTER_URL`：JSON の GitHub の contents API の URL（`https://api.github.com/repos/` で始まるものだけを受け付ける。
    非公開のリポジトリの名前を含むので、これも書かない）
- Deploy Hook の URL は、非公開のリポジトリの secret に置く
- どちらも、リポジトリ・ログ・Issue・PR に書かない。期限と入れ替えの手順は、[運用手順](operations.md)の 5 節にある

## 5. Vercel の関数で処理するときの上限

値は[ドメイン規則](domain-rules.md)の1節が正本で、ここでは決めません。Vercel の関数で
処理すると、ドメイン規則の上限の前に、Vercel 側の上限がかかります。下の値は、2026-11-17 に閉じた #20 の Vercel 上の実測で確かめたものです。

| 上限 | 気にすること |
| --- | --- |
| サイズ 4 MiB、上限+1 byte まで読む | Vercel の関数の本文上限は公式資料で 4.5 MB（2026-11-01 確認、#20）。本文は CSV だけなので（[8.1](#81-要求)）、4 MiB+1 byte まで読んでも収まる。これより大きい本文は関数に届く前に 413 になるので、画面で処理する。実測（#20）では、4 MiB ちょうどの CSV は集計まで進み、+1 byte は関数が `csv_too_large` で拒否した。Vercel が受け付けた本文の上限は実際には 4,493,895 byte だった。本文をゆっくり送る要求は、Vercel の入口が本文を受け取りきってから関数を呼ぶので、送信の時間は関数の実行時間に入らない |
| データ行 10,000、列 100 | 実測（#20）で、上限いっぱいの最悪の合成入力でも、関数の memory と実行時間の中に収まった（応答まで 3.1 秒以下）。上限は据え置いた |
| 検査時間：関数全体の `maxDuration` 10 秒 | 独自の時計を持たない（同期の core は途中で止められないため）。値は `apps/web/app/api/inspect/route.ts` に書き、関数のリージョン `hnd1` は `apps/web/vercel.json` の `regions` に書く（どちらも Vercel の画面では持たない、#114。Next.js の `preferredRegion` は非推奨で、Vercel では Node の関数に効かないため、#215）。10 秒は、Vercel 上の実測で最悪の入力でも応答まで約 3 秒だったことによる（#20）。超えたら Vercel のエラー（504）になり、画面は失敗として扱う |
| 所見 200 件、未知コードは全件（PR #22） | 応答 JSON の大きさを抑える。レスポンス本文にも 4.5 MB の上限がある（#20） |
| ファイル名、MIME タイプ | ファイル名はサーバーへ送らない。`Content-Type` は画面が固定で付ける値で、信用せず、内容検証の代わりにしない（[8.1](#81-要求)）。どちらもログに出さない |
| ログと監視 | CSV の内容、資産値、ファイル名を、関数のログ、エラー、Vercel の監視に出さない（[入力を信用しない原則](input-trust-principles.md)の3節）。関数のログに残すのは、`internal_error` を返すときの固定の理由 1 語だけ（[8.3](#83-応答検査へ進めなかったときhttp-4xx5xx)） |

## 6. ブラウザ側の結果と履歴

ブラウザは返ってきた結果 JSON からダッシュボードを描き、次回以降の比較のために保持します。JSON の形は
[8](#8-要求応答保存する-json-の形)です。段階 2 の画面の範囲は、次のとおりです（#67、2026-11-11）。
見た目の正本は実装（`apps/web`）です。以前に置いていたダッシュボードの参考例（モックと画像）は外しました（#77）。

### 6.1 段階 2 の画面に入れる部品

| 部品 | 段階 2 | 内容 |
| --- | --- | --- |
| CSV を選ぶ案内 | 入れる | 保存した結果が無いときに出す（[6.5](#65-状態と移り方)の「空」） |
| 評価額の合計、年間配当見込み（下限〜上限） | 入れる | 数字だけを出す |
| 取り込み日時 | 入れる | 表示している結果を取り込んだ日時（[8.5](#85-ブラウザに保存する-json)の `savedAt`） |
| 業種構成のドーナツ、業種別の横棒、17／33 業種の切替 | 入れる | 規則は[ドメイン規則](domain-rules.md)の7節 |
| 保有していない業種を横棒に点線で出す | 入れる | 応答の `sectors` の、`held` が `false` の行を点線で出す。幅 640px 以下では縦に長くなりすぎるため、棒の行ではなく「保有の無い業種（N 件）」に折りたたみ、開くと名前だけの詰めた一覧（点線の下線）を出す（#109）（[8.2](#82-応答検査まで進んだときhttp-200)、[ドメイン規則](domain-rules.md)の7節。#81） |
| 通知の帯 | 入れる | 未知の証券コードは、コードの一覧（開閉式）だけを出す。行番号を持つ所見（検査 NG のとき）は、code ごとの固定 message と行番号の一覧を出す。検査 NG の帯では、未知の証券コードは warning の固定 message だけを出し、コードの一覧は出さない（まず error を直してもらう場面のため。#176）。問題が無ければ帯を出さない |
| 出典と基準日 | 入れる | [外部データとの約束](external-data-policy.md)の3節 |
| 「保存した結果を消す」 | 入れる | [6.2](#62-保存) |
| 「該当行を見る」 | 入れない | 未知の証券コードを行番号と結び付けない（[ドメイン規則](domain-rules.md)の5節） |
| ファイル名 | 入れない | 画面に出さず、保存する JSON にも入れない（[8.5](#85-ブラウザに保存する-json)） |
| 利回り | 入れない | 計算の規則が無い。出すなら、先に[ドメイン規則](domain-rules.md)に足す |
| 「結果 JSON を保存」（ファイルへの書き出し） | 入れない | 最初の範囲は「ブラウザ側に保持する」まで（ADR 0005） |
| 推移グラフ、期間タブ、期間の増減、最高値、取り込み回数 | 入れない | 時系列の比較は最初の範囲に含めない（ADR 0005）。段階 4 以降の候補で、やるかどうかは段階 3 で決める（#4、#288） |

業種構成の図の表示の規則（#122）:

- ドーナツは、保有のある業種の上位 7 件に色を付け、8 件目以降は「その他」にまとめる。中央には保有業種数／総業種数を出す。
  [ドメイン規則](domain-rules.md)の7節の「小さい業種を『その他』にまとめない」は応答の一覧の規則で、全業種は横棒に出す
- 構成比は、応答の小数 2 桁の値をそのまま出し、画面で丸め直さない（#134）
- 横棒の長さは、構成比がいちばん大きい業種を 100 とした相対の長さにする
- 横棒の業種名は省略せずに出し、欄に収まらない名前は折り返す（#220）。銘柄マスターの上限（[4.3](#43-検証)の 100 文字）までの長さで読めるようにする
- 表示している結果に未知の証券コードがあった（[8.5](#85-ブラウザに保存する-json)の `summary.unknownCount` が 1 以上）ときは、
  業種別の横棒の見出しの下に、件数だけの固定の 1 文（[6.5](#65-状態と移り方)の表）を出す。取り込んだ直後も、開き直したときも出す。
  コードの一覧は保存していないので出さず、未知になった理由にも触れない（#160）

### 6.2 保存

- 成功した結果（`aggregated`）を、自動でブラウザに保存する。推移を足すとき（#4。やるかどうかは段階 3 で決め、作るのは段階 4 以降）は、保存してある過去の分から描く
- 取り込みに成功するたびに 1 件足す。同じ日に取り込んでも上書きしない（同じ日の点の見せ方は、推移を足すときに決める）
- ページを開いたときは、保存した結果のうち最新の 1 件を表示する。過去の分の表示は、推移を足すとき（#4）
- 保存に失敗しても（容量、ブラウザの設定）、今回の結果は表示し、保存できなかったことを通知する
- 場所は `localStorage` の 1 つのキー。新しい順に最大 200 件を持ち、超えたら古いものから消す
- 形と版は [8.5](#85-ブラウザに保存する-json)・[8.6](#86-版)
- 画面に「保存した結果を消す」を置く
- 保存した結果は、別の端末・別のブラウザでは見えない。そのことを画面に書く
- Safari（macOS・iOS）は、利用者がしばらく（Safari を使った日で 7 日）そのサイトを開かないと、`localStorage` を含む保存分を消す（Intelligent Tracking Prevention）。月に 1 回ほど開く使い方では、保存した結果が残らないことがある。保存の場所と形は変えず、時間がたつと消えることがある旨を保存の説明（[6.5](#65-状態と移り方)の表）に書く。推移（#4）を足すときは、これを前提にする（#207、2026-11-19）

### 6.3 対応ブラウザ

- PC の Chrome・Edge・Safari・Firefox の最新版と 1 つ前の版
- スマートフォン（iOS の Safari、Android の Chrome の最新版）は、縦に積んで崩れずに読めるところまで
- 1440×900 で縦スクロールを出さないことは、PC の基準にする
- 古いブラウザのための分岐は持たない

### 6.4 作り方

- 書体は Noto Sans JP をアプリに同梱し、実行時に外部へ読みに行かない（#115）。太さ 400 と 700 の woff2 を
  `unicode-range` ごとのかたまりに分けて `apps/web/src/fonts/noto-sans-jp/` に置き、`@font-face` で読む。
  ブラウザは画面に出る文字を含むかたまりだけを、同じ出所から読む。書体のライセンスの表示は [6.7](#67-第三者のライセンスの表示) にある
- 図（ドーナツ、横棒）は、まず SVG と CSS で描く。足りない場合は図表のライブラリを使ってよいが、信頼度の高い
  ものに限る（[入力を信用しない原則](input-trust-principles.md)の6節の採用基準を満たすこと）。依存を足すので、
  採用のときに本人の承認を得る。どのライブラリにするかは、要ると分かった時点で候補を比べて決める

### 6.5 状態と移り方

ページは 1 つで、ダッシュボードを家にします（#101、2026-11-12）。CSV の取り込みはダッシュボードの中の操作で、
取り込むとその場で表示が更新されます。推移（#4）を足すときに、骨組みを変えないためです。

```mermaid
stateDiagram-v2
  state "空" as Empty
  state "表示" as Shown
  state "送信中" as Sending
  [*] --> Empty: 保存した結果が無い
  [*] --> Shown: 保存した結果がある
  Empty --> Sending: ファイルを選ぶ
  Shown --> Sending: ファイルを選ぶ
  Sending --> Shown: 集計できた（保存して表示）
  Sending --> Shown: 取り込めなかった（前回の結果を残す）
  Sending --> Empty: 取り込めなかった（前回の結果が無い）
  Shown --> Empty: 保存した結果を消す
```

| 状態 | 画面 |
| --- | --- |
| 空 | 表示できる保存した結果が無い。「CSV を選ぶ」の案内（何をするサービスか、受け付ける CSV の条件、サーバーに保存しないこと、ファイルを選ぶ操作）を出す。表示できない保存分（読めない形、知らない版）が残っているときは、そのことと「保存した結果を消す」も出す |
| 表示 | 保存した結果のうち最新の 1 件のダッシュボード（[6.1](#61-段階-2-の画面に入れる部品)の部品）と、「CSV を取り込む」「保存した結果を消す」を出す |
| 送信中 | 直前の画面（空か表示）を残したまま、取り込みの操作を止めて、進行中であることを示す。同時にもう 1 件は送らせない。画面の側の時間切れ（60 秒）を持つ（下の表） |

通知の帯は状態ではなく、空・表示の上に重ねて出します。次の取り込みを始めたときか、閉じる操作で消えます。

| きっかけ | 移り先 | 行うこと |
| --- | --- | --- |
| ページを開く | 保存した結果があれば表示、無ければ空 | 知らない版と形の合わない保存分は表示に使わず、消さない（[8.6](#86-版)） |
| ファイルを選ぶ | 送る前の確認で止まれば元の状態と通知、通れば送信中 | 送る前の確認は、ファイル名の規則（[ドメイン規則](domain-rules.md)の1節）と大きさ 4 MiB。使い勝手のための確認で、守りにはしない |
| 応答が `aggregated` | 表示（今回の結果） | 保存に 1 件足す。未知の証券コードがあれば、注意の帯にコードの一覧を出す |
| 応答が `inspection_failed` | 元の状態（前回の結果か空）と、検査 NG の帯 | 保存しない。所見の固定 message と、行番号の一覧を出す。未知の証券コードの一覧は出さない（[6.1](#61-段階-2-の画面に入れる部品)の通知の帯） |
| 応答が `error`（[8.3](#83-応答検査へ進めなかったときhttp-4xx5xx)） | 元の状態と、失敗の帯 | 保存しない。応答の固定 message を出す |
| 基盤が返す 413・429・504・それ以外の固定の code を持たない応答（503 など）、通信の切断、HTTP 200 で形の合わない応答、知らない `schemaVersion` | 元の状態と、失敗の帯 | 保存しない。画面が持つ固定の文言を出す。応答の中身は表示しない（[7](#7-層ごとの守りの分担)の 5 行目）。「ページを再読み込みして」と勧めるのは、HTTP 200 で形の合わない応答と知らない版のときだけ（配備が入れ替わって画面が古いときに、再読み込みで直るため。#210） |
| 送り始めてから応答を読み終えるまでに 60 秒を超える | 元の状態と、失敗の帯 | 送信を中止し、504 と同じ「時間内に処理できませんでした。…」を出す。時間切れの後に届いた応答は、完全なものでも表示も保存もしない（[7](#7-層ごとの守りの分担)の 5 行目） |
| 「保存した結果を消す」 | 確認の後、空。消せなかったら元の状態と通知 | 保存したものをすべて消す |
| 保存に失敗する | 表示（今回の結果） | 結果は表示し、注意の帯で保存できなかったことを伝える |

- 検査 NG や失敗のときは、前回の結果を残します。取り込めなかった CSV で、正しい結果を消さないためです
- 複数のタブで同時に開いて取り込んだときは、ふつうはどのタブの結果も保存に残り、開き直したときは最後に保存した結果を表示します。
  タブどうしの排他はしないので、ほぼ同時に保存すると、先に保存した結果が残らないことがあります。
  開いたままのタブの表示は、そのタブで取り込む・消す・再読み込みするまで変わりません（別のタブで消しても、表示は残ります）。
  特別な扱いはしません（#275）
- 画面の側の時間切れは 60 秒です（`apps/web/src/client/submit.ts` の `SUBMIT_TIMEOUT_MS`、#142）。関数の `maxDuration` は 10 秒で、
  #20 の実測では最悪の入力でも応答まで 3.1 秒以下でした。ただし Vercel の入口は本文を受け取りきってから関数を呼ぶので、
  CSV を送る時間は `maxDuration` に入りません。60 秒は、4 MiB の CSV を上りおよそ 0.7 Mbps で送り、関数の 10 秒を待てる長さです。
  時間切れが無いと、応答が届かず通信も切れないとき（入口が切るのは約 340 秒後）、送信中のまま操作できなくなります

名前の表記：利用者に見せる文（画面の見出し、ページの題名、免責の文言）は `SakuForge`、リポジトリ・パッケージ・コード・ブラウザの保存のキーは `sakuforge` と書きます。

画面が持つ固定の文言（応答の message とは別に、画面が用意するもの）:

| 場面 | 文言 |
| --- | --- |
| JavaScript が動かないとき（`<noscript>`） | この画面を使うには、ブラウザで JavaScript を有効にしてください。 |
| 空の見出し | 保有資産のCSVを選んでください |
| 空の案内 | 証券会社から書き出した国内株式（現物）の保有資産CSVを選ぶと、評価額の合計、年間配当見込み、業種の構成を表示します。CSVと結果はサーバーに保存しません。 |
| 受け付ける CSV の条件（空の案内の下。証券会社の名前は出さない） | 使えるのは、国内株式（現物）の保有資産を、証券会社の画面から既定の設定のまま書き出したCSVです（先頭に「銘柄」の見出しが7つ並ぶ形）。書き出す項目を変えたCSVや、形の違うCSVは取り込めないことがあります。 |
| 保存の説明 | 結果はこのブラウザにだけ保存します。別の端末や別のブラウザでは表示されません。しばらくこのページを開かないと、ブラウザが保存した結果を消すことがあります。 |
| 免責（ダッシュボードの下に常に出す） | SakuForge は投資助言を提供しません。計算結果の正確性・完全性は保証しません。 |
| 免責の横の、第三者のライセンスの表示への導線（[6.7](#67-第三者のライセンスの表示)） | ライセンス |
| 免責の下：基盤の記録（#123。#114 で 2026-12-01 に確かめた事実：関数のログに CSV の中身・資産値・ファイル名は無く、基盤の Request Logs には要求ごとの path・status・実行時間が残る） | CSVの中身と結果は、サーバーに保存も記録もしません。配信の基盤（Vercel）は、通信の記録（日時、アクセス先、応答の状態など）を残すことがあります。 |
| 免責の下：連絡の方法（#123。窓口は [`SECURITY.md`](../SECURITY.md) の非公開の報告だけ。外部の人の Issue は止めている、#200） | 不具合や脆弱性は、GitHubの非公開の報告（Report a vulnerability）から連絡してください。 |
| 免責の下：ソースの場所へのリンク（#123。リンク先は `https://github.com/gunji-m/sakuforge`） | ソースコード（GitHub） |
| 送信中 | CSVを検査しています… |
| 送る前の確認：ファイル名 | CSVファイル（.csv）を選んでください。 |
| 送る前の確認：大きさ | CSVが大きすぎます。4 MiB以下のファイルを選んでください。 |
| 検査 NG の帯の見出し | 今回のCSVは取り込めませんでした。次の点を直して、もう一度選んでください。 |
| 所見の一覧を一部だけ返されたとき（N は省いた件数） | ほかに N 件あります。 |
| 表示している結果に未知の証券コードがあったとき（N は `summary.unknownCount`） | 未分類には、銘柄マスターに無い証券コードの銘柄（N 件）を含みます。 |
| 基盤の 413 | CSVが大きすぎます。4 MiB以下のファイルを選んでください。 |
| 基盤の 504 | 時間内に処理できませんでした。時間をおいて再度お試しください。 |
| 基盤の 429（WAF のレート制限。#210） | アクセスが集中しています。しばらく時間をおいて、もう一度お試しください。 |
| 基盤のそれ以外の、固定の code を持たない応答（止めているときの 503、JSON でない 5xx・4xx） | 処理できませんでした。時間をおいて再度お試しください。 |
| 通信の切断 | 通信できませんでした。接続を確かめて、もう一度お試しください。 |
| HTTP 200 で形の合わない応答、知らない版 | 処理できませんでした。ページを再読み込みして、もう一度お試しください。 |
| 保存の失敗 | 結果をこのブラウザに保存できませんでした。表示している結果は、ページを閉じると消えます。 |
| 消す前の確認 | このブラウザに保存した結果をすべて消します。元に戻せません。 |
| 表示できない保存分が残っているとき（空の状態） | このブラウザに、この版では表示できない保存分が残っています。 |
| 消せなかったとき | 保存した結果を消せませんでした。ブラウザの設定を確かめてください。 |
| 評価額の合計が 0 で構成を計算できないとき | 評価額の合計が 0 のため、構成を計算できません。 |
| 存在しないページ | ページが見つかりません |
| 画面を描けなかったとき（想定外の例外） | 表示できませんでした。ページを再読み込みしてください。 |

画面を描けなかったときは、この文言と「再読み込み」の操作だけを出します。例外の文字列、スタックトレース、保存していた値は表示せず、外部へも送りません。保存した結果は消しません。

### 6.6 読みやすさの基準

画面は次の基準を満たします（#98、2026-11-16）。

- 構成を色だけで区別しない。ドーナツの区分には凡例の業種名と構成比を、横棒には業種名と構成比を、必ず文字で出す
- 図には、同じ内容の文字の一覧がある（凡例と横棒の一覧）。図の色は文字の補助で、図だけに頼る情報を置かない
- 操作は、キーボードだけでできる。操作できる部品は `button`・`input`・`summary` と、同じ出所へのリンク（`a`）、免責の下のソースの場所への GitHub のリンク（`a`、[6.5](#65-状態と移り方)。#123）だけで、Tab で届き、フォーカスが見える
- 文字と地のコントラストは、WCAG 2.2 の AA（本文 4.5:1 以上）を目安にする

2026-11-16 に、本番の build を Chromium で開いて確かめた結果:

| 項目 | 結果 |
| --- | --- |
| 文字のコントラスト | 本文 15.6:1、補助の文字 5.4:1 以上、強調（青）5.5:1 以上、注意の帯の見出し 4.85:1、主ボタンの白文字 6.4:1。すべて 4.5:1 以上 |
| 図の色 | 地に対して 3:1 に届かない区分の色がある（最小 2.3:1）。区分の情報は凡例と横棒の文字で読めるので、基準のとおり色だけに頼っていない |
| キーボード | 空の状態は「CSV を選ぶ」に、表示の状態は「保存した結果を消す」「CSV を取り込む」、未知の証券コードの一覧の開閉、通知を閉じる、17／33 業種の切替に Tab で届く。切替は Enter、閉じるは Space で動き、どの部品もフォーカスの枠が見える |

### 6.7 第三者のライセンスの表示

ブラウザへ配るものに入る第三者の成果物の著作権表示と license の文面を、1 ファイル
（`apps/web/public/third-party-notices.txt`。配備物の `/third-party-notices.txt`）にまとめ、免責の横の
「ライセンス」から導く（#73、2026-11-17）。配る JS は圧縮で license の表示が落ちるため、この 1 ファイルで満たす。

| 成果物 | 入り方 | license |
| --- | --- | --- |
| Next.js（client と Turbopack の runtime、`polyfill-module`） | 全ページの JS | MIT |
| React・React DOM・`scheduler`・`react-server-dom-turbopack` | `next` の同梱版（`next/dist/compiled/`）。直接の依存の `react`・`react-dom` ではない | MIT |
| `process` | `next` の同梱版 | MIT |
| `@swc/helpers` | 全ページの JS（NOTICE ファイルは無い） | Apache-2.0 |
| `polyfill-nomodule` の中の `core-js`・`whatwg-fetch`・`object-assign` | 全ページの HTML に `<script noModule>` で入る（古いブラウザだけが読む） | MIT |
| Noto Sans JP（[6.4](#64-作り方)） | 同梱の woff2 | SIL Open Font License 1.1 |

- 一覧は手で持つ。集める仕組みは、決め直す時期を決めていない（段階 3 以降）。版と文面の置き場所はファイルの先頭にある
- Next.js・書体を更新するとき、またはブラウザへ配る JS に入る依存を足すときは、この表とファイルを見直す。
  `next` の版がファイルの一覧と食い違うと `apps/web/src/third-party-notices.test.ts` が失敗する
- CSS と画像（`icon.svg`）は自分のものだけ。`decimal.js` と `packages/core` はサーバー関数の側だけで、ブラウザへ配らない
- 東証データの出典と基準日は、画面のヘッダーに出す（[外部データとの約束](external-data-policy.md)の3節）

## 7. 層ごとの守りの分担

守る対象ごとに、どの層が主に受け持ち、どの層が安全網になるかを決めます（#48、2026-11-07）。ここには
受け持ちだけを書き、規則の中身は右端の正本に書きます。「—」の層は、その対象を受け持ちません。

| 守る対象 | Vercel（基盤） | サーバー関数 | core（`packages/core`） | 画面 | 開発者（生成・配備・運用） | 規則の正本 |
| --- | --- | --- | --- | --- | --- | --- |
| 1. 要求が続くことによる資源・無料枠の枯渇 | 主：基盤の DDoS 対策と、検査 API とページへの WAF のレート制限 | — | — | — | 安全網：使用量を確かめる手順と、手で止める・戻す手順 | — |
| 2. 1 回の要求による時間・メモリの使いすぎ | 安全網：本文 4.5 MB 超の 413、`maxDuration`、メモリの上限 | 主：上限+1 byte までしか読まず、core へバイト列で渡す | 主：処理量を入力の長さより膨らませず、行・列・所見の上限で止める。時計は持たない | — | 安全網：`maxDuration` 10 秒とリージョン `hnd1` をリポジトリ（`route.ts`・`vercel.json`）に書いて設定する（値の根拠は #20 の実測、[5](#5-vercel-の関数で処理するときの上限)） | [ドメイン規則](domain-rules.md)の1節、[入力を信用しない原則](input-trust-principles.md)の2節 |
| 3. 利用者データ・秘密・銘柄マスターの意図しない保存・流出 | — | 主：CSV と結果を残さず、ログは安全な項目だけにし、応答に `Cache-Control: no-store` を付け、銘柄マスターを応答に含めない | 主：戻り値に保有明細・セルの値・CSV の原文・例外の文言を含めない | 主：結果を外部へ送らず、ファイル名をサーバーへ送らない | 安全網：秘密と銘柄マスターをリポジトリと配布物に入れず、配備のときに残るものを確かめる | [入力を信用しない原則](input-trust-principles.md)の3節、[外部データとの約束](external-data-policy.md)の4節 |
| 4. 壊れた銘柄マスターや基準日の取り違えによる誤分類 | — | 主：読み込んだ JSON を検証してから core へ渡し、壊れていれば固定の code で拒否する | 安全網：不正な銘柄マスターでは集計を拒否する | 安全網：出典と基準日を表示する | 主：build のときに全項目を検証し、失敗したら配備しない。生成のときは形の最小限の確認だけ | [外部データとの約束](external-data-policy.md)の2節・3節、[4](#4-銘柄マスター-json-の流れ) |
| 5. 不正・途中の結果を、正しい集計として表示すること | — | 主：集計は成功したときだけ返し、拒否は固定の code で返す | 主：error が 1 つでもあれば集計しない | 主：完全に成功した応答だけを反映し、413・504・形の合わない応答・通信の切断では表示しない | — | [入力を信用しない原則](input-trust-principles.md)の2節、[ドメイン規則](domain-rules.md)の6節 |
| 6. 外部由来の文字列が画面でコードとして動くこと | — | 安全網：JSON で返し、CSV のセルの値を含めない | — | 主：文字として描画する。安全網：Content-Security-Policy | 安全網：銘柄マスターの名前の文字数と制御文字を検証する | [入力を信用しない原則](input-trust-principles.md)の1節・3節 |

- 1 は、枯渇を軽減し、それでも残る停止は無料のあいだ受け入れる（有料化するとき、または実行環境に課金し始めるときに見直す）。
  独自のレート制限と、そのための保存先は作らない
- 1 の WAF のレート制限は、検査 API とページ（`/`、存在しない path の 404、使っていない画像の最適化の入口 `/_next/image`）の両方を、1 つの規則で対象にする（2026-11-22、#230 の案 B）。
  ページも要求のたびにサーバーで描き、`proxy.ts` も動く（ADR 0004 の 2026-11-18 の追記）ので、ページへの要求を続けるだけでも関数の枠が減るため。
  Hobby のレート制限の規則は 1 つで、しきい値も 1 つになる（検査 API だけを厳しくはできない）。条件と値は[運用手順](operations.md)の 1 節にある
- 3 で、利用者の環境（ブラウザの拡張機能、端末の共用、ブラウザの同期）は利用者の責務で、どの層も受け持たない
- Vercel の WAF・Pause Project の使える範囲と、ログ・環境変数に残るものは、配備（#114）で確かめる。確かめる手順は
  [運用手順](operations.md)の 2 節、止める手順は 4 節にある
- CSV Formula Injection は 6 に含めない。セルの値を出力する機能を足すときに扱う（[入力を信用しない原則](input-trust-principles.md)の5節）

### 7.1 応答ヘッダー

6 の安全網と、検索エンジンに載せない公開（[ADR 0006](decisions/0006-unlisted-public-release.md)）のために、次のヘッダーを付ける。

| 対象 | ヘッダー | 値 |
| --- | --- | --- |
| すべての応答 | `X-Content-Type-Options` | `nosniff` |
| すべての応答 | `Referrer-Policy` | `no-referrer` |
| すべての応答 | `X-Frame-Options` | `DENY` |
| すべての応答 | `X-Robots-Tag` | `noindex, nofollow` |
| すべての応答 | `Permissions-Policy` | `accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), serial=(), usb=()` |
| すべての応答 | `Cross-Origin-Opener-Policy` | `same-origin` |
| すべての応答 | `Cross-Origin-Resource-Policy` | `same-origin` |
| ページ（存在しない path の 404 と、手元の `next start` の `/_next/image` の 404 を含む） | `Content-Security-Policy` | 応答ごとの nonce を付けた script と style、同じ出所の読み込みと通信だけを許す。inline のコードと `eval` は許さない |
| 検査 API と、`/api/` の下の存在しない path の 404 | `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'` |
| 静的なアイコン（`/icon.svg`） | `Content-Security-Policy` | 検査 API と同じ値。ページ用の nonce 付きの値は付けない（#139） |
| 第三者のライセンスの表示（`/third-party-notices.txt`） | `Content-Security-Policy` | 検査 API と同じ値。ページ用の nonce 付きの値は付けない（#73） |
| ページへの `GET`・`HEAD` 以外の要求（存在しない path と、検査 API 以外の `/api/` の下の path を含む） | `Content-Security-Policy`、`Allow` | 405 を返し、検査 API と同じ CSP と `Allow: GET, HEAD` を付ける。Next.js まで通さないので、Server Action の形の `POST` で要求のヘッダーの文字とスタックトレースが関数のログに書かれることはない（`apps/web/proxy.ts`、#257） |

- `Permissions-Policy`・`Cross-Origin-Opener-Policy`・`Cross-Origin-Resource-Policy` は採る（#218 の案 B、2026-11-27）。画面はカメラ・マイク・位置情報などを使わず、
  別の出所と何もやり取りしないので、足しても動きは変わらない。画面に別のコードが入り込んだときに使える機能を減らし（6 の安全網の上乗せ）、
  別のサイトが開いた窓からの参照と、別のサイトへの応答の埋め込みを止める。
  `Permissions-Policy` で止める機能の一覧は Issue に記録が無く、実装のときに選んだ（#340）。画面が使わないものだけを並べている。
  `bluetooth` は、Chrome が知らない名前としてコンソールに警告を出すので入れていない
- `Strict-Transport-Security` は、配備先で基盤が付けていればコードには足さない（#218、2026-11-27）。
  配備先での確かめはまだで、採否は確かめてから決める（#340）
- ページには `robots` の meta（`noindex, nofollow`）も入れる
- `robots.txt` は置かない。`Disallow` にするとクローラーがページを読まず、`noindex` を読めないため（#237）
- nonce を応答ごとに変えるため、ページは要求のたびに描画する（静的に生成しない）
- 開発のときだけ、React が使う `eval` と、編集中に差し込まれる style を許す
- 画像の最適化（`next/image`）は使わないので、`next.config.ts` の `images.unoptimized` で入口 `/_next/image` を閉じる。
  開いたままだと、`url` にページの path を入れて内部でページを描かせられるため（#248）。手元の `next start` では、`/_next/image` は
  ほかの存在しない path と同じ 404 のページになる
- Vercel の上では、Next.js 16 を build するアダプターが `images.unoptimized` を見ないため、基盤の画像の最適化が `/_next/image` と
  `/_vercel/image` を `proxy.ts` や routes より先に受ける（#289）。そこで `images.localPatterns` を空にし、ページの path を元の画像として
  取りに行けなくする（残るのは Next.js が自分で足す `/_next/static/media` の静的ファイルだけで、関数は動かない）。両方とも基盤の 400（`text/plain` の `INVALID_IMAGE_OPTIMIZE_REQUEST`、共通のヘッダーと上の CSP は付かない）を返し、
  ページの関数を中から動かさない。上流（nextjs/adapter-vercel#133）が直れば、ほかの存在しない path と同じ 404 のページにできる
- `/api/` の下の存在しない path（`/api/nope` など）の 404 は、ページ用の 404 の HTML を返すが、ヘッダーは検査 API と同じ値になる。`apps/web/proxy.ts` は検査 API 以外の `/api/` の下の path でも動くが、`GET`・`HEAD` 以外を 405 にするだけで nonce を付けず、`next.config.ts` が `/api/:path*` に検査 API 用の値を付けるため（#260）。スタイルとスクリプトが読めず文字だけの画面になるが、安全な側の動きなので、このままにする（#176）
- ページと `/api/` の下の path への `TRACE` は、上の表の 405 の行に当たらない。Vercel の上では基盤の入口が 405（`text/plain` の `NOT_ALLOWED`）で答え、関数まで届かない。基盤の応答なので、共通のヘッダー・CSP・`Allow` は付かない（コードでは付けられない）。手元の `next start` では Next.js が `proxy.ts` を呼ぶ前に例外にして 500 になるが、手元だけの動き（#276、#223）
- 配備した先でヘッダーが付いていることは、[運用手順](operations.md)の 2 節の手順で確かめる（#114）

## 8. 要求・応答・保存する JSON の形

検査 API の要求と応答、ブラウザに保存する JSON の形を決めます（#21、2026-11-11）。core の戻り値はそのまま
流さず、サーバー関数で組み直します（[2](#2-純粋関数の境界)の「結果 JSON への変換」）。例の値はすべて合成データです。

### 8.1 要求

- `POST /api/inspect`。本文は CSV のバイト列だけにする。multipart にしない
- `Content-Type` は `text/csv`（`application/vnd.ms-excel` も受ける）。画面が固定で付ける。ブラウザが
  ファイルに付ける種類は端末に依るので、使わない
- ファイル名は送らない（[7](#7-層ごとの守りの分担)の 3 行目）。ファイル名の規則（[ドメイン規則](domain-rules.md)の1節）は、
  画面がファイルを選ばせるときに確かめる

### 8.2 応答（検査まで進んだとき、HTTP 200）

```json
{
  "schemaVersion": 1,
  "result": "aggregated",
  "inspection": {
    "valid": true,
    "profile": "domestic_cash_holdings_v1",
    "encoding": "utf-8",
    "rowsScanned": 3,
    "findings": [
      {
        "code": "stock_code_unknown",
        "severity": "warning",
        "message": "銘柄マスターに無い証券コードがあります。該当銘柄の業種は「未分類」として扱います。"
      }
    ],
    "errorCount": 0,
    "warningCount": 1,
    "totalCount": 1,
    "returnedCount": 1,
    "truncated": false,
    "stockCodeMatch": { "status": "checked", "unknownCodes": ["9D9D"], "unknownCount": 1 }
  },
  "aggregation": {
    "totalAssetValue": "128100",
    "annualDividend": { "lower": "4011", "upper": "5011" },
    "sector17": {
      "status": "computed",
      "sectors": [
        { "code": "1", "name": "合成業種1", "ratio": "93.68", "held": true },
        { "code": "2", "name": "合成業種2", "ratio": "6.25", "held": true },
        { "code": null, "name": null, "ratio": "0.08", "held": true },
        { "code": "3", "name": "合成業種3", "ratio": "0.00", "held": false }
      ]
    },
    "sector33": {
      "status": "computed",
      "sectors": [
        { "code": "1", "name": "合成業種1", "ratio": "93.68", "held": true },
        { "code": "2", "name": "合成業種2", "ratio": "6.25", "held": true },
        { "code": null, "name": null, "ratio": "0.08", "held": true },
        { "code": "3", "name": "合成業種3", "ratio": "0.00", "held": false }
      ]
    }
  },
  "stockMaster": { "source": "株式会社東京証券取引所「東証上場銘柄一覧」", "asOf": "2026-10-31" }
}
```

| 項目 | 内容 |
| --- | --- |
| `schemaVersion` | 応答の版（[8.6](#86-版)） |
| `result` | `aggregated`（検査 OK。`aggregation` がある）または `inspection_failed`（検査 NG。`aggregation` が無い） |
| `inspection` | 検査結果。項目は[ドメイン規則](domain-rules.md)の6節。位置を持つ所見には `row`、`column`、`field` が付く。`stockCodeMatch.status` は `checked` または `not_checked`（`not_checked` のときは一覧と総数が無い） |
| `aggregation` | 集計結果。規則は[ドメイン規則](domain-rules.md)の7・8節 |
| `stockMaster` | 銘柄マスターの出典（`source`）と基準日（`asOf`）。HTTP 200 の応答に常に付ける。未知の証券コードの一覧も銘柄マスター由来の情報なので、検査 NG のときも要る（[外部データとの約束](external-data-policy.md)の3節） |

- 合計が 0 のときは `aggregated` のまま、`sector17`・`sector33` が `{ "status": "not_computable", "sectors": [] }` に
  なる。検査 NG と区別できる
- 未分類は `code` と `name` が `null`。表示名は画面で付ける
- `sectors` の各行の `held` は、その業種を保有しているかどうか。保有の無い業種は、構成比 `"0.00"`・`held` が
  `false` で、保有のある行の後ろに並ぶ（[ドメイン規則](domain-rules.md)の7節）。丸めて `"0.00"` になった保有のある
  業種とは、`held` で区別する
- 画面は、`held` が `false` の行を横棒に点線で出し、ドーナツには出さない。ドーナツの中央の「保有業種数／
  総業種数」は、分類済み（`code` が `null` でない）の行のうち `held` が `true` の数と、分類済みの行の総数から作る
- core の内部の印（`kind`）は応答に入れない
- 合成の銘柄マスターで動く環境（[4.5](#45-環境ごとの銘柄マスター)）では、`stockMaster.source` は合成データであることを示す固定文に
  なる。東証の名前を、東証のデータでないものに付けないためです

### 8.3 応答（検査へ進めなかったとき、HTTP 4xx・5xx）

```json
{ "schemaVersion": 1, "error": { "code": "csv_too_large", "message": "CSVが大きすぎます。4 MiB以下のファイルを選んでください。" } }
```

| code | HTTP | 意味 | message |
| --- | --- | --- | --- |
| `request_body_unreadable` | 400 | 本文を読み取れなかった | CSVを受け取れませんでした。もう一度送ってください。 |
| `csv_too_large` | 413 | 4 MiB を超えた | CSVが大きすぎます。4 MiB以下のファイルを選んでください。 |
| `unsupported_media_type` | 415 | `Content-Type` が受け付ける値でない | CSVファイルとして送ってください。 |
| `csv_too_many_rows` | 422 | データ行が上限を超えた | 保有銘柄の行が多すぎます。10,000行以下にしてください。 |
| `csv_too_many_columns` | 422 | 列が上限を超えた | CSVの列が多すぎます。 |
| `internal_error` | 500 | それ以外。壊れた銘柄マスター（core の `invalid_stock_master`）もここにまとめる（利用者に直せないため） | 処理できませんでした。時間をおいて再度お試しください。 |

- message は固定の文言で、例外の文字列、セルの値、ファイル名を含めない
- Vercel が返す 413・504 などは JSON とは限らない。画面は、HTTP 200 で形の合う応答だけを結果として扱う
  （[7](#7-層ごとの守りの分担)の 5 行目）
- この関数が返す応答に `Cache-Control: no-store` を付ける。`POST` 以外の要求には、Next.js の既定の 405 が返る
  （本文なし。この表の code は付かない）
- `TRACE` は、Vercel の上では基盤の入口が 405（`NOT_ALLOWED`）で答え、関数まで届かない。共通のヘッダーと CSP は付かない
  （基盤の応答なのでコードでは付けられない）。手元の `next start` では 500 になるが、手元だけの動き（[7.1](#71-応答ヘッダー)、#276）
- `internal_error` を返すときだけ、関数のログに `internal_error <理由>` の 1 行を残す。理由は固定の語
  （`stock_master_<銘柄マスターの拒否の理由>`、`core_<core の拒否の理由>`、`unexpected_result`、`exception`）だけで、
  例外の文字列、スタックトレース、要求の中身は残さない。利用者への応答は変わらない（#97）

### 8.4 値の型と桁

| 値 | 形 |
| --- | --- |
| 金額（`totalAssetValue`、`annualDividend.lower`・`upper`） | 丸めない 10 進の文字列。指数表記にしない。末尾のゼロは付けない。最大で整数部 24 桁・小数 8 桁 |
| 構成比（`ratio`） | 小数 2 桁の文字列（`"0.00"`、`"100.00"`） |
| 件数、行番号、列番号 | JSON の数値（整数） |
| 基準日（`asOf`） | `YYYY-MM-DD` の文字列 |

画面の表示では、金額を円未満で四捨五入（half up）し、3 桁区切りにします。文字列のまま処理し、`number` に
変換しません。JSON の値は丸めません。年間配当見込みの下限と上限が、円に丸めた後に同じ数字になるときは、
1 つだけ出します。

### 8.5 ブラウザに保存する JSON

```json
{
  "schemaVersion": 1,
  "savedAt": "2026-11-11T09:00:00.000Z",
  "aggregation": {
    "totalAssetValue": "128100",
    "annualDividend": { "lower": "4011", "upper": "5011" },
    "sector17": { "status": "computed", "sectors": [{ "code": "1", "name": "合成業種1", "ratio": "100.00", "held": true }] },
    "sector33": { "status": "computed", "sectors": [{ "code": "1", "name": "合成業種1", "ratio": "100.00", "held": true }] }
  },
  "stockMaster": { "source": "株式会社東京証券取引所「東証上場銘柄一覧」", "asOf": "2026-10-31" },
  "summary": { "rowsScanned": 3, "unknownCount": 1 }
}
```

- 保存するのは、グラフと数字を描くのに要る集計結果だけにする。`aggregated` の結果だけを保存し、検査 NG は
  保存しない
- `aggregation` と `stockMaster` は応答と同じ形
- `summary` は件数だけを持つ（走査した行数と、未知の証券コードの数）
- `savedAt` はブラウザの時計で付ける取り込み日時。CSV の価格がいつの値かは CSV から分からないので、
  「取り込み日時」としてだけ表示する
- 入れないもの：保有明細（API が返さないので、ブラウザは持てない）、所見、未知の証券コードの一覧、ファイル名
- 保存の場所・件数・消し方は [6.2](#62-保存)、保存した結果どうしの比較は #4 で決める

### 8.6 版

- `schemaVersion` は整数で、応答と保存する JSON の両方に付ける。今は 1
- 保存した JSON を読むとき、知らない版と形の合わないものは表示に使わず、消さない
- 版を上げるときは、古い版を読み替える処理を足す
