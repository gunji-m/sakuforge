"""層ごとの守りの分担（docs/design.md 7 節の表）。"""

from figlib import BLUE, EDGE, GRAY, INK, LINE, ZONE, Fig

COLUMNS = [
    ("Vercel", "基盤"),
    ("サーバー関数", "検査 API"),
    ("core", "検査と集計の部品"),
    ("画面", "ブラウザ"),
    ("開発者", "生成・配備・運用"),
]
# セルは (主か, 字の行...) の並び。空は「受け持たない」。
MAIN, NET = True, False
ROWS = [
    (
        ("要求が続いて、", "無料枠を使い切る"),
        [(MAIN, "大量アクセスの", "対策と回数制限")],
        [],
        [],
        [],
        [(NET, "使用量を見て、", "手で止める・戻す")],
    ),
    (
        ("1 回の要求で、時間や", "メモリを使いすぎる"),
        [(NET, "大きさ・時間・", "メモリの上限")],
        [(MAIN, "上限を超える分は", "読まない")],
        [(MAIN, "行・列の上限で", "止める")],
        [],
        [(NET, "時間の上限などを", "コードに書く")],
    ),
    (
        ("利用者データ・秘密・", "銘柄の一覧が漏れる"),
        [],
        [(MAIN, "CSV と結果を", "残さない")],
        [(MAIN, "明細と原文を", "返さない")],
        [(MAIN, "結果を外部へ", "送らない")],
        [(NET, "秘密と一覧を", "公開しない")],
    ),
    (
        ("銘柄マスターの誤りで、", "業種を間違える"),
        [],
        [(MAIN, "検証してから", "core へ渡す")],
        [(NET, "不正なら", "集計しない")],
        [(NET, "出典と基準日を", "表示する")],
        [(MAIN, "build で", "全項目を検証")],
    ),
    (
        ("不正・途中の結果を、", "正しい集計に見せる"),
        [],
        [(MAIN, "成功したときだけ", "集計を返す")],
        [(MAIN, "error があれば", "集計しない")],
        [(MAIN, "成功した応答", "だけを映す")],
        [],
    ),
    (
        ("外部の文字列が、画面で", "コードとして動く"),
        [],
        [(NET, "JSON で返し、", "原文を入れない")],
        [],
        [(MAIN, "文字として描く"), (NET, "CSP で絞る")],
        [(NET, "業種の名前の", "文字を検証する")],
    ),
]


def rect(f, x, y, w, h, main):
    fill, edge = (BLUE, BLUE) if main else ("#ffffff", EDGE)
    f.front.append(
        f'<rect x="{x:g}" y="{y:g}" width="{w:g}" height="{h:g}" rx="7" fill="{fill}" stroke="{edge}" stroke-width="1.5"/>'
    )


def cell(f, x, y, w, h, items):
    if not items:
        f.text(x + w / 2, y + h / 2 + 5, "—", 14, color=EDGE, anchor="middle")
        return
    gap = 6
    each = (h - gap * (len(items) - 1)) / len(items)
    for i, (main, *lines) in enumerate(items):
        top = y + i * (each + gap)
        rect(f, x, top, w, each, main)
        first = top + each / 2 - 9 * (len(lines) - 1) + 4.7
        for j, s in enumerate(lines):
            f.text(x + w / 2, first + 18 * j, s, 14, main, "#ffffff" if main else INK, "middle", w - 6)


def draw():
    head, top, rh = 124, 170, 68
    left, first, cw = 28, 232, 140
    f = Fig(
        top + rh * len(ROWS) + 68,
        "層ごとの守りの分担",
        "守る対象 6 つと層 5 つの表。"
        "1 要求が続くことによる枯渇：主は Vercel、安全網は開発者。"
        "2 1 回の要求での使いすぎ：主はサーバー関数と core、安全網は Vercel と開発者。"
        "3 利用者データ・秘密・銘柄マスターの保存・流出：主はサーバー関数と core と画面、安全網は開発者。"
        "4 銘柄マスターの誤りによる誤分類：主はサーバー関数と開発者、安全網は core と画面。"
        "5 不正・途中の結果の表示：主はサーバー関数と core と画面、安全網は無い。"
        "6 外部の文字列がコードとして動くこと：主は画面、安全網は画面の CSP とサーバー関数と開発者。",
    )
    f.heading("6 つの守る対象は、どれも 2 つ以上の層で受け持つ", "主に受け持つ対象がいちばん多いのは、サーバー関数（6 つのうち 4 つ）")

    # 凡例
    rect(f, 594, 86, 26, 18, True)
    f.text(628, 100, "主に受け持つ", 13)
    rect(f, 726, 86, 26, 18, False)
    f.text(760, 100, "安全網", 13)
    f.text(832, 100, "—", 13, color=EDGE)
    f.text(932, 100, "受け持たない", 13, anchor="end")

    f.text(left + 12, head + 26, "守る対象", 14, True)
    for i, (name, sub) in enumerate(COLUMNS):
        cx = first + cw * i + cw / 2
        f.text(cx, head + 16, name, 15, True, anchor="middle", max_w=cw - 8)
        f.text(cx, head + 35, sub, 13, color=GRAY, anchor="middle", max_w=cw - 8)
    for r, (label, *cells) in enumerate(ROWS):
        y = top + rh * r
        if r % 2 == 0:
            f.back.append(f'<rect x="{left}" y="{y}" width="904" height="{rh}" fill="{ZONE}"/>')
        f.back.append(f'<path d="M{left} {y} H932" stroke="{LINE}"/>')
        f.text(left + 12, y + rh / 2 + 5, str(r + 1), 14, True, GRAY)
        for j, s in enumerate(label):
            f.text(left + 32, y + rh / 2 - 5 + 20 * j, s, 14, True, max_w=first - left - 34)
        for c, items in enumerate(cells):
            cell(f, first + cw * c + 6, y + 6, cw - 12, rh - 12, items)
    end = top + rh * len(ROWS)
    f.back.append(f'<path d="M{left} {end} H932" stroke="{LINE}"/>')
    f.note(28, end + 27, "CSP：画面で動いてよいコードを限る応答ヘッダー。　銘柄マスター（銘柄の一覧）：証券コードと業種。", "受け持ちの決まりを示す図。今の設定の値は、運用手順の 1 節にある。")
    return f
