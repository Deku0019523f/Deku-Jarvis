"""Génère les icônes DEKU JARVIS (PWA, Electron, barre des tâches) : réacteur stylisé."""
import math, os, sys
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BLUE = (29, 107, 255)
CYAN = (0, 229, 255)
BG = (2, 4, 10)

def reactor(size, maskable=False, bg=True):
    S = size * 4
    img = Image.new('RGBA', (S, S), BG + (255,) if bg else (0, 0, 0, 0))
    c = S / 2
    scale = 0.72 if maskable else 0.92
    R = S / 2 * scale
    glow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    g = ImageDraw.Draw(glow)
    g.ellipse([c - R * 0.62, c - R * 0.62, c + R * 0.62, c + R * 0.62], fill=CYAN + (110,))
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.06))
    img.alpha_composite(glow)
    d = ImageDraw.Draw(img)
    # anneau extérieur segmenté
    w = max(2, int(R * 0.09))
    for i in range(10):
        a0 = i * 36 + 4
        d.arc([c - R, c - R, c + R, c + R], a0, a0 + 28, fill=BLUE + (255,), width=w)
    # anneau intermédiaire
    r2 = R * 0.72
    d.ellipse([c - r2, c - r2, c + r2, c + r2], outline=CYAN + (230,), width=max(2, int(R * 0.05)))
    # triangle central (rappel du réacteur)
    r3 = R * 0.5
    pts = [(c + r3 * math.cos(math.radians(a)), c + r3 * math.sin(math.radians(a))) for a in (-90, 30, 150)]
    d.polygon(pts, outline=BLUE + (255,), width=max(2, int(R * 0.05)))
    r4 = R * 0.2
    d.ellipse([c - r4, c - r4, c + r4, c + r4], fill=(220, 250, 255, 255))
    return img.resize((size, size), Image.LANCZOS)

pub = os.path.join(ROOT, 'frontend', 'public', 'icons')
os.makedirs(pub, exist_ok=True)
reactor(192).save(os.path.join(pub, 'icon-192.png'))
reactor(512).save(os.path.join(pub, 'icon-512.png'))
reactor(512, maskable=True).save(os.path.join(pub, 'maskable-512.png'))

assets = os.path.join(ROOT, 'desktop', 'electron', 'assets')
os.makedirs(assets, exist_ok=True)
big = reactor(512)
big.save(os.path.join(assets, 'icon.png'))
big.save(os.path.join(assets, 'icon.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
reactor(32, bg=False).save(os.path.join(assets, 'tray.png'))
reactor(64, bg=False).save(os.path.join(assets, 'tray@2x.png'))
print('icônes générées')
