"""本番への出し方と戻し方（docs/operations.md 1・3・4・7.1 節、docs/decisions/0007-client-boundary-map.md）。"""

from figlib import Fig


def draw():
    f = Fig(
        640,
        "本番への出し方と、戻し方・止め方",
        "main への merge と、月次の銘柄マスターの更新（Deploy Hook）は、どちらも Vercel の build を起こす。"
        "build が通ると、本番のドメインにはまだ出ない配備ができる。build が失敗すると、前の配備が本番に残る。"
        "そこから先は本人の操作。配備を確かめ、合えば公開の操作（Promote）で本番のドメインに出し、出した直後に本番で見る。"
        "おかしいときは 1 つ前の配備へ戻すか、プロジェクトを止める。月次の更新でも毎回 Promote が要る。",
    )
    f.heading(
        "main に入っても、本人が公開の操作をするまで本番には出ない",
        "公開の操作は、Vercel の「Promote」。月次の銘柄マスター（証券コードと業種の一覧）の更新でも、毎回要る",
    )

    # 上段：きっかけ → build → まだ出ない配備
    f.zone(28, 88, 904, 196, "配備ができるまで", "本番のドメインは変わらない")
    f.box(48, 148, 216, 54, "main に merge する", "コードの変更")
    f.box(48, 214, 216, 54, "月次の銘柄マスター", "Deploy Hook（呼び出し口）")
    f.box(356, 148, 200, 64, "Vercel が build", "銘柄マスターも検証する")
    f.box(652, 148, 240, 64, "まだ本番に出ない配備", "Staged（出す前の状態）")
    f.arrow((264, 170), (356, 170))
    f.arrow((264, 241), (310, 241), (310, 192), (356, 192))
    f.arrow((556, 180), (652, 180))
    f.label(600, 180, "成功", bg="#f6f8fa")
    f.arrow((456, 212), (456, 249), (652, 249), tone="fail")
    f.label(600, 249, "失敗", "fail", bg="#f6f8fa")
    f.box(652, 230, 240, 38, "前の配備が本番に残る", tone="fail", size=14)

    # 中段：本人の操作
    f.zone(28, 324, 904, 164, "本人の操作")
    y, h, w = 372, 100, 152
    xs = [48, 226, 404, 582, 760]
    f.arrow((892, 180), (912, 180), (912, 304), (164, 304), (164, y), tone="main")
    f.box(xs[0], y, w, h, "確かめる", "画面が開くか", "合成の CSV の結果", "違えば出さない", tone="main")
    f.box(xs[1], y, w, h, "公開する", "Promote を押す", "利用者に見える", tone="main")
    f.box(xs[2], y, w, h, "本番で見る", "取り込みの画面", "結果の保存と消去", tone="main")
    f.box(xs[3], y, w, h, "戻す", "1 つ前の配備へ", "Rollback を押す", tone="fail")
    f.box(xs[4], y, w, h, "止める", "Pause Project", "戻す先が無いとき", "攻撃・想定外の使用", tone="fail")
    f.arrow((xs[0] + w, y + h / 2), (xs[1], y + h / 2), tone="main")
    for i in range(3):
        f.badge(xs[i] + 19, y + 19, i + 1)

    # おかしいときの分かれ道
    bus = 348
    f.arrow((xs[2] + w / 2, y), (xs[2] + w / 2, bus), (xs[3] + w / 2, bus), (xs[3] + w / 2, y), tone="fail")
    f.arrow((xs[3] + w / 2, bus), (xs[4] + w / 2, bus), (xs[4] + w / 2, y), tone="fail")
    f.label((xs[2] + xs[3] + w) / 2, bus, "おかしいとき", "fail", bg="#f6f8fa")

    # 下段：本番のドメイン
    f.box(28, 552, 904, 40, "本番のドメイン（利用者が開く画面）")
    c = [x + w / 2 for x in xs]
    f.arrow((c[1], y + h), (c[1], 552), tone="main")
    f.label(c[1], 520, "確かめた配備が出る", "main")
    f.arrow((c[2], 552), (c[2], y + h), tone="main")
    f.label(c[2], 520, "開いて見る", "main")
    f.arrow((c[3], y + h), (c[3], 552), tone="fail")
    f.label(c[3], 520, "前の配備に替わる", "fail")
    f.arrow((c[4], y + h), (c[4], 552), tone="fail")
    f.label(c[4], 520, "503（停止中）を返す", "fail")

    f.note(28, 618, "月次の更新で Promote すると、前回から main に入ったコードも全部出る。Promote しない間、本番の銘柄マスターは古いまま")
    return f
