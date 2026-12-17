"""Genera los videos de prueba: una cara real (foto de dominio público de la NASA,
Eileen Collins, incluida en scikit-image) a la que se le anima la boca.

    python3 tests/e2e/make_videos.py

Necesita numpy, Pillow y ffmpeg (con libvpx y libx264). Deja todo en tests/e2e/media/.
"""
import json
import math
import random
import subprocess
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
MEDIA = HERE / 'media'
PHOTO_URL = 'https://raw.githubusercontent.com/scikit-image/scikit-image/v0.24.0/skimage/data/astronaut.png'
W, H, FPS = 640, 480, 30

# Boca de la foto ya recortada (medida con MediaPipe): labio inferior interior.
LOWER_INNER = np.array([(281.6, 286), (288.4, 293), (293.7, 297.8), (301.2, 302.3), (310.2, 305.3), (321.2, 306.9),
                        (332.6, 306.4), (342.5, 303.7), (350.5, 300), (356.7, 295.6), (364.3, 289.1)])
CX, MY, HALF, CHIN = 323.0, 297.0, 44.0, 368.0

# Tres "frases": cómo cambian la apertura y el ancho de la boca (x va de 0 a 1).
PHRASES = {
    'uno': lambda x: (0.9 * math.sin(math.pi * x) ** 1.5, 1 - 0.18 * math.sin(math.pi * x)),
    'dos': lambda x: (0.75 * abs(math.sin(2 * math.pi * x)), 1.0),
    'tres': lambda x: (0.45 * math.sin(math.pi * x), 1 + 0.22 * math.sin(math.pi * x)),
    # No se enseña al principio: sirve para probar que no la confunde con otra.
    'cuatro': lambda x: (0.6 * math.sin(math.pi * x) ** 0.5 * (0.6 + 0.4 * math.cos(4 * math.pi * x)), 1 - 0.2 * math.sin(math.pi * x)),
}

JOBS = {
    'train_uno.webm': (['uno'] * 6, 1),
    'train_dos.webm': (['dos'] * 6, 2),
    'train_tres.webm': (['tres'] * 6, 3),
    'live_test.webm': (['uno', 'dos', 'tres', 'tres', 'uno', 'dos', 'uno', 'tres', 'dos'], 4),
    'video_test.mp4': (['dos', 'uno', 'tres', 'uno', 'dos', 'tres', 'tres', 'uno'], 5),
    'mix_test.webm': (['uno', 'cuatro', 'dos', 'cuatro', 'tres', 'cuatro'], 11),
    'mix_test.mp4': (['uno', 'cuatro', 'dos', 'cuatro', 'tres', 'cuatro'], 11),
}


def base_frame():
    photo = MEDIA / 'astronaut.png'
    if not photo.exists():
        urllib.request.urlretrieve(PHOTO_URL, photo)
    crop = Image.open(photo).convert('RGB').crop((127, 8, 317, 228))
    crop = crop.resize((round(crop.width * 2.1), round(crop.height * 2.1)), Image.LANCZOS)
    frame = Image.new('RGB', (W, H), (200, 196, 190))
    frame.paste(crop, ((W - crop.width) // 2, (H - crop.height) // 2))
    return np.asarray(frame).astype(np.float32)


BASE = None
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
line_y = np.interp(xx, LOWER_INNER[:, 0], LOWER_INNER[:, 1], left=288, right=290)


def sample(img, sx, sy):
    x0 = np.clip(np.floor(sx).astype(int), 0, W - 2)
    y0 = np.clip(np.floor(sy).astype(int), 0, H - 2)
    fx = np.clip(sx - x0, 0, 1)[..., None]
    fy = np.clip(sy - y0, 0, 1)[..., None]
    a, b, c, d = img[y0, x0], img[y0, x0 + 1], img[y0 + 1, x0], img[y0 + 1, x0 + 1]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def render(open_, width, max_drop=30.0):
    """Ensancha o estrecha la boca y baja la mandíbula `open_` (0 a 1)."""
    win = np.exp(-((yy - MY) / 34.0) ** 2) * np.exp(-((xx - CX) / 110.0) ** 2)
    img = sample(BASE, CX + (xx - CX) / (1 + (width - 1) * win), yy)
    if open_ <= 0.001:
        return img
    d = open_ * max_drop
    lens = np.clip(1 - ((xx - CX) / (HALF * width)) ** 2, 0, 1)
    jaw = np.exp(-((xx - CX) / 95.0) ** 2)
    below = yy - line_y
    near = np.exp(-np.clip(below, 0, None) / 22.0)
    fall = np.clip(1 - (yy - CHIN) / 45.0, 0, 1)
    drop = np.where(below > -2, d * (lens * near + jaw * (1 - near)) * fall, 0)
    src_y = yy - drop
    out = sample(img, xx, src_y)
    gap = (below > 0) & (src_y < line_y) & (lens > 0.02)
    depth = np.clip((line_y - src_y) / max(d, 1), 0, 1)[..., None]
    cavity = np.array([52, 18, 24], np.float32) * (1 - 0.5 * depth) + 6
    return np.where(gap[..., None], cavity, out)


cache = {}


def mouth(o, w):
    key = (round(o * 50) / 50, round(w * 100) / 100)
    if key not in cache:
        cache[key] = render(*key)
    return cache[key]


def build(sequence, seed, lead=1.5):
    rng = random.Random(seed)
    params = [(0.0, 1.0)] * int(lead * FPS)
    truth = []
    for name in sequence:
        n = int(rng.uniform(0.75, 1.1) * FPS)
        amp = rng.uniform(0.9, 1.1)
        start = len(params) / FPS
        for i in range(n):
            o, w = PHRASES[name](i / (n - 1))
            params.append((o * amp, 1 + (w - 1) * amp))
        truth.append({'text': name, 'start': start, 'end': len(params) / FPS})
        params += [(0.0, 1.0)] * int(rng.uniform(1.1, 1.6) * FPS)
    return params, truth


def write(params, out, seed):
    rng = np.random.default_rng(seed)
    if out.suffix == '.webm':
        codec = ['-c:v', 'libvpx', '-b:v', '1500k', '-deadline', 'realtime', '-cpu-used', '8']
    else:
        codec = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart']
    proc = subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
                             '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-', *codec, str(out)], stdin=subprocess.PIPE)
    sway = 0.0
    for k, (o, w) in enumerate(params):
        # Movimiento leve de la cabeza y ruido de cámara.
        sway = 0.98 * sway + rng.normal(0, 0.25)
        dx, dy = int(round(3 * math.sin(k / 47) + sway)), int(round(2 * math.sin(k / 61)))
        frame = np.roll(mouth(o, w), (dy, dx), axis=(0, 1)) + rng.normal(0, 2.0, (H, W, 3))
        proc.stdin.write(np.clip(frame, 0, 255).astype(np.uint8).tobytes())
    proc.stdin.close()
    if proc.wait() != 0:
        raise SystemExit(f'ffmpeg falló con {out}')


def main():
    global BASE
    MEDIA.mkdir(exist_ok=True)
    BASE = base_frame()
    truths = {}
    for name, (sequence, seed) in JOBS.items():
        params, truth = build(sequence, seed)
        write(params, MEDIA / name, seed)
        truths[name] = {'duration': len(params) / FPS, 'utterances': truth}
        print(f'{name}: {len(params) / FPS:.1f} s', flush=True)
    (MEDIA / 'truth.json').write_text(json.dumps(truths, indent=1))


if __name__ == '__main__':
    main()
