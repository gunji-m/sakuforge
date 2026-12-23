"""文書の図（SVG）を描く共通の部品。

見た目をそろえるため、色・字の大きさ・線はここだけで決める。
字が枠からはみ出すときは、build が止まる（字の幅は多めに見積もる）。
"""

import unicodedata
from html import escape

INK, GRAY, LINE, EDGE = "#1f2429", "#57606a", "#d9dee3", "#8c959f"
BLUE, BLUE_BG = "#2a5db0", "#e6eef9"  # 主役
RED, RED_BG = "#b3401e", "#fdf0eb"  # 失敗・止まる
ZONE = "#f6f8fa"  # まとまりの地
FONT = "'Noto Sans JP','Hiragino Sans','Yu Gothic',Meiryo,'IPAPGothic',sans-serif"
TONES = {
    "plain": ("#ffffff", EDGE),
    "main": (BLUE_BG, BLUE),
    "fail": (RED_BG, RED),
    "mute": (ZONE, LINE),
}


def text_width(s, size):
    """字の幅の見積もり。全角は 1 字分、半角は 0.62 字分。"""
    return sum(1.0 if unicodedata.east_asian_width(c) in "WFA" else 0.62 for c in s) * size


class Fig:
    """1 枚の図。座標は px。幅は 960 を基本にする（GitHub の本文の幅で字が小さくなりすぎない）。"""

    def __init__(self, height, title, desc, width=960):
        self.w, self.h, self.title, self.desc = width, height, title, desc
        self.back, self.lines, self.front = [], [], []

    # --- 字 ---
    def text(self, x, y, s, size=14, bold=False, color=INK, anchor="start", max_w=None):
        """y は字の下端（baseline）。anchor は start・middle・end。"""
        wd = text_width(s, size)
        if max_w is not None and wd > max_w:
            raise ValueError(f"はみ出し：「{s}」 {wd:.0f}px > {max_w:.0f}px")
        left = x - {"start": 0, "middle": wd / 2, "end": wd}[anchor]
        if left < 8 or left + wd > self.w - 8:
            raise ValueError(f"図の外に出る：「{s}」")
        weight = ' font-weight="700"' if bold else ""
        self.front.append(
            f'<text x="{x:g}" y="{y:g}" font-size="{size}"{weight} fill="{color}" text-anchor="{anchor}">{escape(s)}</text>'
        )

    def heading(self, title, sub):
        """図の左上の見出し。題名と、図から読み取ってほしいことの一文。"""
        self.text(28, 40, title, 20, True)
        self.text(28, 64, sub, 14, color=GRAY)

    # --- 形 ---
    def zone(self, x, y, w, h, label="", sub=""):
        """まとまり（場所・担当）を示す薄い地。見出しは左上。"""
        self.back.append(f'<rect x="{x:g}" y="{y:g}" width="{w:g}" height="{h:g}" rx="10" fill="{ZONE}" stroke="{LINE}"/>')
        if label:
            self.text(x + 16, y + 26, label, 15, True, max_w=w - 32)
        if sub:
            self.text(x + 16, y + 46, sub, 13, color=GRAY, max_w=w - 32)

    def box(self, x, y, w, h, title, *lines, tone="plain", dash=False, size=15):
        """箱。x・y は左上。title の下に説明の行（13px）を何行でも置ける。上下の中央にそろう。"""
        fill, edge = TONES[tone]
        d = ' stroke-dasharray="6 4"' if dash else ""
        self.front.append(
            f'<rect x="{x:g}" y="{y:g}" width="{w:g}" height="{h:g}" rx="8" fill="{fill}" stroke="{edge}" stroke-width="1.5"{d}/>'
        )
        total = size + 20 * len(lines)
        if total + 16 > h:
            raise ValueError(f"箱の高さが足りない：「{title}」 {total + 16}px > {h}px")
        top = y + (h - total) / 2 + size * 0.86
        self.text(x + w / 2, top, title, size, True, RED if tone == "fail" else INK, "middle", w - 20)
        for i, s in enumerate(lines):
            self.text(x + w / 2, top + 20 * (i + 1), s, 13, False, GRAY, "middle", w - 20)

    def arrow(self, *pts, tone="plain", dash=False, both=False):
        """折れ線の矢印。点を順に渡す。線は縦と横だけにする。"""
        for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
            if x1 != x2 and y1 != y2:
                raise ValueError(f"斜めの線：{(x1, y1)} → {(x2, y2)}")
        kind = {"plain": GRAY, "main": BLUE, "fail": RED}[tone]
        d = "M" + " L".join(f"{x:g} {y:g}" for x, y in pts)
        st = ' stroke-dasharray="6 4"' if dash else ""
        start = f' marker-start="url(#{tone})"' if both else ""
        self.lines.append(
            f'<path d="{d}" fill="none" stroke="{kind}" stroke-width="1.8" stroke-linejoin="round"{st}{start} marker-end="url(#{tone})"/>'
        )

    def label(self, x, y, s, tone="plain", size=13, bg="#ffffff"):
        """線の上に載せる短い字。x・y は中心。後ろの線が透けないように地を敷く。"""
        color = {"plain": GRAY, "main": BLUE, "fail": RED}[tone]
        w = text_width(s, size) + 12
        self.front.append(f'<rect x="{x - w / 2:g}" y="{y - 11:g}" width="{w:g}" height="22" rx="4" fill="{bg}"/>')
        self.text(x, y + 4.5, s, size, False, color, "middle")

    def badge(self, x, y, n, tone="main"):
        """順番の丸い番号。x・y は中心。"""
        self.front.append(f'<circle cx="{x:g}" cy="{y:g}" r="11" fill="{BLUE if tone == "main" else RED}"/>')
        self.text(x, y + 4.5, str(n), 13, True, "#ffffff", "middle")

    def note(self, x, y, *lines, size=13, color=GRAY):
        """図の下などに置く注記。"""
        for i, s in enumerate(lines):
            self.text(x, y + i * 21, s, size, color=color)

    def render(self):
        def marker(name, color):
            return (
                f'<marker id="{name}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" '
                f'orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="{color}"/></marker>'
            )

        out = [
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" '
            f'role="img" aria-labelledby="t d" font-family="{FONT}">',
            f'<title id="t">{escape(self.title)}</title>',
            f'<desc id="d">{escape(self.desc)}</desc>',
            "<defs>" + marker("plain", GRAY) + marker("main", BLUE) + marker("fail", RED) + "</defs>",
            f'<rect x="0.5" y="0.5" width="{self.w - 1}" height="{self.h - 1}" rx="12" fill="#ffffff" stroke="{LINE}"/>',
            *self.back,
            *self.lines,
            *self.front,
            "</svg>",
        ]
        return "\n".join(out) + "\n"
