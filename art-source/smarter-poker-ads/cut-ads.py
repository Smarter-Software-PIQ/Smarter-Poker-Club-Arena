"""Cuts the owner's sheet of nine lobby ads into src/assets/smarter-poker-ads.

Usage, from the repository root: python3 art-source/smarter-poker-ads/cut-ads.py
"""
from PIL import Image, ImageOps

SHEET = 'art-source/smarter-poker-ads/owner-sheet-2027-01-01.jpg'
LEFT, RIGHT = 23, 1101
# name: (first row, last row) of its chrome frame
ADS = {
    'daily-trivia': (20, 289),
    'magazine': (303, 572),
    'poker-near-me': (586, 854),
    'training-games': (869, 1138),
    'bankroll-manager': (1152, 1420),
    'personal-assistant': (1435, 1704),
    'breaking-news': (1719, 1987),
    'social-media': (2001, 2270),
    'video-library': (2284, 2553),
}

sheet = ImageOps.exif_transpose(Image.open(SHEET)).convert('RGB')
for name, (top, bottom) in ADS.items():
    ad = sheet.crop((LEFT, top, RIGHT, bottom + 1)).resize((1080, 270), Image.LANCZOS)
    ad.save(f'src/assets/smarter-poker-ads/{name}.webp', quality=90, method=6)
