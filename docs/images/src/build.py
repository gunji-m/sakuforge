"""このフォルダーの図をすべて描き、`docs/images/` に SVG を書く。

使い方：
- python3 docs/images/src/build.py [図の名前 ...]  図を作り直す
- python3 docs/images/src/build.py --check          SVG が今の .py と同じかだけを見る（CI で動く）

図を変えるときは、SVG を手で直さず、同じ名前の .py を直してから実行する。
"""

import importlib
import sys
from pathlib import Path

SRC = Path(__file__).resolve().parent
OUT = SRC.parent
SKIP = {"build", "figlib"}

every = sorted(p.stem for p in SRC.glob("*.py") if p.stem not in SKIP)
args = sys.argv[1:]
check = args == ["--check"]

bad = []
for name in every if check else args or every:
    svg = importlib.import_module(name).draw().render()
    path = OUT / f"{name}.svg"
    if not check:
        path.write_text(svg, encoding="utf-8")
        print(f"docs/images/{name}.svg")
    elif not path.exists() or path.read_text(encoding="utf-8") != svg:
        bad.append(f"docs/images/{name}.svg が docs/images/src/{name}.py と違う")
if check:
    bad += [f"docs/images/{p.name} の元の .py が無い" for p in sorted(OUT.glob("*.svg")) if p.stem not in every]
    if bad:
        sys.exit("\n".join([*bad, "python3 docs/images/src/build.py で作り直す"]))
    print(f"図 {len(every)} 枚は、元の .py と同じ")
