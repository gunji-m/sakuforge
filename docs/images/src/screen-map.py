"""画面側のファイルの地図（docs/design.md 2.1 節）。"""

from figlib import Fig


def draw():
    f = Fig(
        552,
        "画面側のファイルの地図",
        "画面のコードのうち、保存は storage.ts、通信は submit.ts、移動とリンクは navigation.tsx だけができる。"
        "つなぎ役の dashboard.tsx は画面の操作を受けて、保存と通信の担当に頼み、選んだ CSV の中身は読まない。"
        "数字、見た目だけ、免責・文言のファイルは外へ出られず、リンクは footer.tsx が navigation.tsx の部品を使って出す。",
    )
    f.heading(
        "保存・通信・移動ができるのは、3 つのファイルだけ",
        "画面の外へ出る操作は、担当を 1 つずつに決めている。ほかのファイルにうっかり書き足すと、テストが落ちて気付ける",
    )

    rows = (152, 252, 352)
    mid = [y + 42 for y in rows]

    f.zone(28, 88, 244, 364, "外へ出られない", "受け取った値を扱うだけ")
    f.box(40, rows[0], 220, 84, "数字", "result-view.ts ほか 2 つ", "金額や日付の書き方を整える")
    f.box(40, rows[1], 220, 84, "見た目だけ", "history-chart.tsx ほか 1 つ", "受け取った値を並べる")
    f.box(40, rows[2], 220, 84, "免責・文言", "footer.tsx ほか 2 つ", "画面に出す文を持つ")

    f.box(320, rows[0], 172, 232, "つなぎ役", "dashboard.tsx", "画面の操作を受ける", "保存と通信は頼む", "CSV の中身は読まない")

    f.zone(540, 88, 228, 364, "外へ出られる", "ここだけができること")
    f.box(554, rows[0], 200, 84, "保存：storage.ts", "結果の保存と読み出し", "消す前の確認", tone="main")
    f.box(554, rows[1], 200, 84, "通信：submit.ts", "CSV を送り、結果を受ける", "60 秒で打ち切る", tone="main")
    f.box(554, rows[2], 200, 84, "移動：navigation.tsx", "リンク", "ページの再読み込み", tone="main")

    f.text(878, 114, "行き先", 15, True, anchor="middle")
    f.box(824, rows[0] + 10, 108, 64, "保存領域", "ブラウザの中")
    f.box(824, rows[1] + 10, 108, 64, "サーバー", "検査 API")
    f.box(824, rows[2] + 10, 108, 64, "ページ", "移動・再読込")

    for y in (mid[0], mid[1], 368):
        f.arrow((320, y), (260, y))
    for y in mid[:2]:
        f.arrow((492, y), (554, y))
    for y in mid:
        f.arrow((754, y), (824, y), tone="main")
    f.arrow((260, 416), (554, 416))
    f.text(406, 407, "footer.tsx から使う", 14, color="#57606a", anchor="middle")

    f.note(
        28,
        482,
        "青い箱と矢印は、外へ出る道。灰色の矢印は、呼び出して使う向き（主なもの）。",
        "通信の種類には precheck.ts（送る前の確認）と api-response.ts（応答の形の確認）もある。この 2 つは外へ出られない。",
        "ページの外枠（app/ のファイル）、描けなかったときの画面、テスト用のデータは省いた。",
    )
    return f
