"""このフォルダーの図をすべて描き、`docs/images/` に SVG を書く。

使い方：python3 docs/images/src/build.py [図の名前 ...]
図を変えるときは、SVG を手で直さず、同じ名前の .py を直してから実行する。
"""

import importlib
import sys
from pathlib import Path

SRC = Path(__file__).resolve().parent
SKIP = {"build", "figlib"}

names = sys.argv[1:] or sorted(p.stem for p in SRC.glob("*.py") if p.stem not in SKIP)
for name in names:
    fig = importlib.import_module(name).draw()
    (SRC.parent / f"{name}.svg").write_text(fig.render(), encoding="utf-8")
    print(f"docs/images/{name}.svg")
