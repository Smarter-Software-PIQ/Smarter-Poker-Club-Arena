"""Builds the nine slim lobby ads (1080x135) from the owner's sheet.

Usage, from the repository root: python3 art-source/smarter-poker-ads/cut-ads.py
The lobby strip is half the height of the sheet's ads (Dan, 2027-01-01), so each
ad is relaid from its own pixels: title and line, then picture, then button.
Four pictures on the sheet hold small garbled words, so those four come from
clean/, the same scenes built from World Hub's own art.
Features the sheet does not have are drawn the same way from extra/. The line
under each title is left out of every picture: the lobby prints it, so it can
say something current.
"""
import base64
import pathlib
import subprocess
import tempfile

import numpy as np
from PIL import Image, ImageOps

HERE = 'art-source/smarter-poker-ads'
SHEET = HERE + '/owner-sheet-2027-01-01.jpg'
LEFT, RIGHT = 23, 1101
W, H = 1080, 135
CLEAN = {'magazine', 'breaking-news', 'social-media', 'video-library'}
CLEAN_SCALE = 1600 / (RIGHT - LEFT)
COPY, KEY = 0.85, 0.8  # how far the words and the button are scaled down
# name: (first row, last row, end of the title, start of the picture, end of the button), in sheet pixels
ADS = {
    'daily-trivia': (20, 289, 480, 640, 240),
    'magazine': (303, 572, 647, 700, 249),
    'poker-near-me': (586, 854, 590, 602, 285),
    'training-games': (869, 1138, 629, 672, 300),
    'bankroll-manager': (1152, 1420, 755, 760, 300),
    'personal-assistant': (1435, 1704, 786, 790, 267),
    'breaking-news': (1719, 1987, 599, 650, 263),
    'social-media': (2001, 2270, 529, 640, 207),
    'video-library': (2284, 2553, 556, 625, 263),
}


def feathered(im, left, right, top=0, bottom=0):
    """A mask that fades the given number of pixels at each side."""
    w, h = im.size
    x, y = np.arange(w), np.arange(h)[:, None]
    m = np.ones((h, w))
    for size, distance in ((left, x + 1), (right, w - x), (top, y + 1), (bottom, h - y)):
        if size:
            m = m * np.clip(distance / size, 0, 1)
    return Image.fromarray((m * 255).astype('uint8'))


def scaled(im, by):
    return im.resize((round(im.width * by), round(im.height * by)), Image.LANCZOS)


sheet = ImageOps.exif_transpose(Image.open(SHEET)).convert('RGB')
# The glass behind everything: a clean column of the sheet's own background, darker to the right.
glass = np.asarray(sheet.crop((490, 37, 520, 192)).resize((1, H), Image.LANCZOS)).astype(float)
shade = np.interp(np.arange(W), [0, 480, 760, W], [1, 1, 0.6, 0.6])[None, :, None]
glass = Image.fromarray((glass * shade).astype('uint8'))


def finish(strip, ad, key, key_at, name):
    """Adds the button and the ad's own chrome frame, the same thickness all round."""
    if key:
        strip.paste(key, (key_at, (H - key.height) // 2), feathered(key, 3, 3, 3, 3))
    w, f = ad.width, 5
    strip.paste(ad.crop((0, 0, w, f)).resize((W, f)), (0, 0))
    strip.paste(ad.crop((0, 270 - f, w, 270)).resize((W, f)), (0, H - f))
    strip.paste(ad.crop((0, f, f, 270 - f)).resize((f, H - 2 * f)), (0, f))
    strip.paste(ad.crop((w - f, f, w, 270 - f)).resize((f, H - 2 * f)), (W - f, f))
    strip.save(f'src/assets/smarter-poker-ads/{name}.webp', quality=92, method=6)


for name, (top, last, title_end, art_start, key_end) in ADS.items():
    ad = sheet.crop((LEFT, top, RIGHT, last + 1)).resize((RIGHT - LEFT, 270), Image.LANCZOS)
    strip = glass.copy()
    copy = scaled(ad.crop((14, 17, title_end - LEFT + 36, 172)), COPY)
    strip.paste(copy, (12, 2), feathered(copy, 10, 40))
    key = scaled(ad.crop((36, 174, key_end - LEFT + 2, 242)), KEY)
    key_at = W - 26 - key.width
    box = (art_start - LEFT, 12, 1070, 258)
    if name in CLEAN:
        clean = Image.open(f'{HERE}/clean/{name}.webp').convert('RGB')
        art = clean.crop(tuple(round(edge * CLEAN_SCALE) for edge in box))
    else:
        art = ad.crop(box)
    art = scaled(art, H / art.height)
    art_at = key_at - 18 - art.width
    words = glass.crop((8, 86, 600, 134))
    strip.paste(words, (8, 86), feathered(words, 0, 60, 5))
    if name == 'magazine':
        # Without its cover too: the lobby draws the newest issue's own.
        finish(strip, ad, key, key_at, name)
        continue
    strip.paste(art, (max(art_at, copy.width - 34), 0), feathered(art, 26, 26))
    finish(strip, ad, key, key_at, name)

# Features the sheet does not have: title, button.
EXTRA = {
    'poker-academy': ('Poker Academy', 'Start Learning'),
    'preflop-charts': ('Preflop Charts', 'Open Charts'),
    'home-games': ('Home Games', 'Find A Game'),
    'club-commander': ('Club Commander', 'See How'),
    'diamond-store': ('Diamond Store', 'Shop Now'),
}
PAGE = """<meta charset=utf-8><style>*{margin:0;box-sizing:border-box}
body{width:1080px;height:135px;overflow:hidden;background:url(%s)}
h1{position:absolute;left:33px;top:9px;font:800 76px/1 Roboto;font-stretch:75%%;letter-spacing:.2px;text-transform:uppercase;
 white-space:nowrap;padding:2px 4px;background:linear-gradient(#f4f4f4 20%%,#a9abad 52%%,#dcdcdc 84%%);-webkit-background-clip:text;
 color:transparent;filter:drop-shadow(0 2px 1px #0009) drop-shadow(0 0 1px #0008)}
img{position:absolute;top:0;height:135px;-webkit-mask:linear-gradient(90deg,transparent,#000 14%%,#000 86%%,transparent)}
b{position:absolute;right:28px;top:43px;height:49px;padding:0 17px;display:flex;align-items:center;font:700 25px/1 Roboto;
 font-stretch:78%%;color:#fff;text-shadow:0 1px 2px #002;border-radius:8px;border:4px solid #93a0ad;
 outline:1px solid #2b333b;background:linear-gradient(#3b82d8,#12488f 48%%,#0a3577 52%%,#1f66b8);box-shadow:inset 0 0 0 1px #0d2c57,0 2px 5px #000a}
</style><h1>%s</h1><img src=%s><b>%s</b><script>
const b=document.querySelector('b').getBoundingClientRect(),i=document.querySelector('img');
i.decode().then(()=>{i.style.right=(1080-b.left+16)+'px'})</script>"""


def uri(path):
    return f'data:image/{path.suffix[1:]};base64,' + base64.b64encode(path.read_bytes()).decode()


frame = sheet.crop((LEFT, 20, RIGHT, 290))
with tempfile.TemporaryDirectory() as tmp:
    back = pathlib.Path(tmp, 'glass.png')
    glass.save(back)
    for name, (title, button) in EXTRA.items():
        page, shot = pathlib.Path(tmp, 'ad.html'), pathlib.Path(tmp, 'ad.png')
        page.write_text(PAGE % (uri(back), title, uri(pathlib.Path(HERE, 'extra', f'{name}.webp')), button))
        subprocess.run(
            ['google-chrome', '--headless=new', '--no-sandbox', '--hide-scrollbars', '--window-size=1080,135',
             '--virtual-time-budget=2000', f'--screenshot={shot}', page.as_uri()], check=True, capture_output=True)
        finish(Image.open(shot).convert('RGB').crop((0, 0, W, H)), frame, None, 0, name)
