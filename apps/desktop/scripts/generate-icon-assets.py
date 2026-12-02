"""从品牌源图生成 Tauri 图标清单所需的位图资源。"""

from __future__ import annotations

import json
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent / "src-tauri" / "icons"
SOURCE = ROOT / "brand-source.jpg"
BASE_SIZE = 1024
CORNER_RATIO = 0.2
SAFE_ZONE_RATIO = 0.62
BACKGROUND_COLOR = "#A78BFA"


def rounded_mask(size: int, radius: float) -> Image.Image:
    """生成带抗锯齿的圆角矩形透明蒙版。"""
    scale = 4
    mask = Image.new("L", (size * scale, size * scale), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle(
        (0, 0, size * scale - 1, size * scale - 1),
        radius=radius * scale,
        fill=255,
    )
    return mask.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    source = Image.open(SOURCE).convert("RGB")
    side = min(source.size)
    left = (source.width - side) // 2
    top = (source.height - side) // 2
    source = source.crop((left, top, left + side, top + side))
    source = source.resize((BASE_SIZE, BASE_SIZE), Image.Resampling.LANCZOS)

    base = source.convert("RGBA")
    base.putalpha(rounded_mask(BASE_SIZE, BASE_SIZE * CORNER_RATIO))
    base.save(ROOT / "app-icon.png", optimize=True)

    foreground = Image.new("RGBA", (BASE_SIZE, BASE_SIZE), (0, 0, 0, 0))
    icon_size = round(BASE_SIZE * SAFE_ZONE_RATIO)
    icon = base.resize((icon_size, icon_size), Image.Resampling.LANCZOS)
    offset = (BASE_SIZE - icon_size) // 2
    foreground.alpha_composite(icon, (offset, offset))
    foreground.save(ROOT / "app-icon-android-fg.png", optimize=True)

    manifest = {
        "default": "app-icon.png",
        "bg_color": BACKGROUND_COLOR,
        "android_fg": "app-icon-android-fg.png",
    }
    (ROOT / "icon-manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
