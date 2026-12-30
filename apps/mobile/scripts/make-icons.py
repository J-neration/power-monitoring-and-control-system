"""
앱 아이콘 만들기 (Python + Pillow).

    python scripts/make-icons.py                  # 지금 아이콘에 DEV 띠만 붙여 assets/dev/ 를 다시 만든다
    python scripts/make-icons.py --logo assets/brand-logo.png  # 회사 로고로 운영 아이콘 전부 + dev 아이콘을 만든다

assets/brand-logo.png 는 웹 logo.png(63×32)를 보고 같은 비율로 다시 그린 것이다. 원본 로고 파일을 받으면 바꾼다.

로고는 배경이 투명한 PNG, 긴 변 1024px 이상을 쓴다.
운영 아이콘: 앱 배경색(#07090e) 위에 로고. dev 아이콘: 같은 그림 아래에 청록 DEV 띠 (app.config.js 가 쓴다).
"""

import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
DEV = ASSETS / "dev"
BG = (7, 9, 14, 255)  # app.json backgroundColor
DEV_BAND = (45, 212, 191, 255)  # 청록(앱 강조색) — 주황 로고와 겹쳐 보이지 않게
DEV_TEXT = (4, 32, 24, 255)
FONT_CANDIDATES = ["C:/Windows/Fonts/arialbd.ttf", "/Library/Fonts/Arial Bold.ttf", "DejaVuSans-Bold.ttf"]


def font(size: int) -> ImageFont.ImageFont:
    for path in FONT_CANDIDATES:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()


def fit_logo(logo: Image.Image, canvas: int, ratio: float, bg=None) -> Image.Image:
    """정사각 canvas 가운데에 로고를 긴 변 = canvas*ratio 로 놓는다."""
    out = Image.new("RGBA", (canvas, canvas), bg or (0, 0, 0, 0))
    scale = canvas * ratio / max(logo.size)
    w, h = round(logo.width * scale), round(logo.height * scale)
    out.alpha_composite(logo.resize((w, h), Image.LANCZOS), ((canvas - w) // 2, (canvas - h) // 2))
    return out


def add_dev_band(img: Image.Image, safe: float) -> Image.Image:
    """아래쪽(안드로이드가 잘라내지 않는 안쪽)에 DEV 띠를 붙인다. safe = 안전 영역 비율."""
    img = img.copy()
    size = img.width
    inner = size * safe
    top = round(size / 2 + inner * 0.27)
    bottom = round(size / 2 + inner * 0.47)
    left = round((size - inner) / 2)
    right = size - left
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle([left, top, right, bottom], radius=round((bottom - top) * 0.3), fill=DEV_BAND)
    f = font(round((bottom - top) * 0.72))
    draw.text(((left + right) / 2, (top + bottom) / 2), "DEV", font=f, fill=DEV_TEXT, anchor="mm")
    return img


def silhouette(img: Image.Image) -> Image.Image:
    """알림 아이콘용: 그림이 있는 곳은 흰색, 나머지는 투명."""
    alpha = img.getchannel("A")
    out = Image.new("RGBA", img.size, (255, 255, 255, 0))
    out.putalpha(alpha)
    return out


def make_prod(logo_path: Path) -> None:
    logo = Image.open(logo_path).convert("RGBA")
    logo = logo.crop(logo.getbbox())
    fit_logo(logo, 1024, 0.62, BG).convert("RGB").save(ASSETS / "icon.png")
    # 적응형 아이콘: 바깥 1/6 씩은 폰이 잘라낼 수 있어 가운데 66% 안에만 그린다
    # 로고가 가로로 길어(2:1) 0.58 이어도 네 귀가 안전 원(지름 66%) 안에 든다
    fit_logo(logo, 512, 0.58).save(ASSETS / "android-icon-foreground.png")
    Image.new("RGBA", (512, 512), BG).save(ASSETS / "android-icon-background.png")
    silhouette(fit_logo(logo, 432, 0.58)).save(ASSETS / "android-icon-monochrome.png")
    fit_logo(logo, 1024, 0.5).save(ASSETS / "splash-icon.png")
    fit_logo(logo, 48, 0.9).save(ASSETS / "favicon.png")


def make_dev() -> None:
    DEV.mkdir(exist_ok=True)
    icon = Image.open(ASSETS / "icon.png").convert("RGBA")
    add_dev_band(icon, 0.84).convert("RGB").save(DEV / "icon.png")
    fg = Image.open(ASSETS / "android-icon-foreground.png").convert("RGBA")
    add_dev_band(fg, 0.62).save(DEV / "android-icon-foreground.png")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--logo", type=Path, help="회사 로고 PNG (투명 배경)")
    args = parser.parse_args()
    if args.logo:
        make_prod(args.logo)
    make_dev()
    print("아이콘을 만들었습니다:", ", ".join(str(p.relative_to(ROOT)) for p in sorted(DEV.glob("*.png"))))
