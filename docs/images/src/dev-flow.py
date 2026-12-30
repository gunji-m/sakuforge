"""Issue から main に入るまで（docs/layer-operations.md「開発体制」、.github/workflows/）。"""

from figlib import EDGE, Fig


def draw():
    f = Fig(
        572,
        "Issue から main に入るまでの、担当ごとの流れ",
        "本人が Issue を書く。そのあとの道は 2 つある。本人に頼まれた AI が本人の名義で PR を出す道"
        "と、本人が『実装』ラベルを付け、実装役のボットがボットの名義で PR を出す道。"
        "PR を開くと、必須のチェック approval-gate・validate・claude-review が自動で動く。"
        "承認が要る PR では、本人が『本人承認』ラベルを付けるまで approval-gate が通らない。"
        "チェックやレビューで直す所が見つかったら、同じ PR で直す。commit を足すと承認は外れる。ボットの PR のチェックの失敗は、2 回まで自動で直す。直らなければ、止めて本人に知らせる。"
        "3 つとも通ると GitHub が自動で merge し、すぐ後に、merge 済みの branch と閉じ残った Issue を片付ける。間に合わなかったときは定時に片付ける。",
    )
    f.heading(
        "本人の出番は、始めるときと承認のとき",
        "実装は AI が行い、3 つのチェックがすべて通ると GitHub が自動で main に入れる。青い箱＝本人の出番",
    )

    f.zone(28, 88, 904, 104, "本人", "決める・認める")
    f.zone(28, 204, 904, 112, "実装役（AI）", "作って直す")
    f.zone(28, 336, 904, 212, "GitHub", "自動で動く")
    f.box(164, 104, 140, 72, "Issue を書く", "目的と完了条件", tone="main")
    f.box(344, 104, 140, 72, "『実装』ラベル", "ボットへの合図", tone="main")
    f.box(572, 104, 200, 72, "『本人承認』ラベル", "一部の文書とテスト以外", tone="main")
    f.box(164, 220, 140, 80, "本人が頼んだ AI", "本人名義で PR")
    f.box(344, 220, 140, 80, "実装役のボット", "ボット名義で PR")
    f.box(516, 220, 136, 80, "同じ PR で直す", "直すとチェックは", "もう一度動く")
    f.back.append(f'<rect x="164" y="352" width="540" height="104" rx="8" fill="#ffffff" stroke="{EDGE}" stroke-width="1.5"/>')
    f.text(180, 376, "必須のチェック 3 つ", 14, True)
    f.box(176, 390, 168, 54, "validate", "テストとビルド", size=14)
    f.box(352, 390, 164, 54, "claude-review", "AI のレビュー", size=14)
    f.box(524, 390, 168, 54, "approval-gate", "本人の承認を確かめる", size=14)
    f.box(752, 352, 164, 80, "自動で merge", "3 つとも通ったら", "main に入る")
    f.box(752, 460, 164, 72, "merge 後の片付け", "branch を消し", "Issue を閉じる")
    f.arrow((304, 140), (344, 140))
    f.arrow((234, 176), (234, 220))
    f.arrow((414, 176), (414, 220))
    f.arrow((234, 300), (234, 352))
    f.arrow((414, 300), (414, 352))
    f.text(324, 331, "PR を開く", 14, color="#57606a", anchor="middle")
    f.arrow((672, 176), (672, 390), tone="main")
    f.arrow((548, 352), (548, 300), tone="fail")
    f.text(540, 331, "直す所がある", 14, color="#b3401e", anchor="end")
    f.arrow((620, 300), (620, 352))
    f.arrow((704, 402), (752, 402))
    f.arrow((834, 432), (834, 460), dash=True)
    f.note(164, 484, 
        "commit を足すと承認は外れ、付け直しになる。破線は、merge の後に動くもの。",
        "ボットの PR は、2 回まで自動で直す。直らなければ、止めて本人に知らせる。",
    )
    return f
