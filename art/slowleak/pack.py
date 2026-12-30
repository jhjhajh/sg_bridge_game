"""Turns the rendered PNGs into what the game loads: one sprite sheet with its map, and the large pictures.

    python art/slowleak/pack.py <folder with the renders> [--partial]
Needs Pillow. Writes static/slowleak/art/*.webp and static/slowleak/sheet.js.
"""
import json
import os
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SOURCE = next((arg for arg in sys.argv[1:] if not arg.startswith('--')), os.path.join(HERE, 'out'))
PARTIAL = '--partial' in sys.argv  # stand-ins for renders that are not there yet
GAME = os.path.join(HERE, '..', '..', 'static', 'slowleak')
TURNS = {'straight': 2, 'bend': 4, 'tee': 4, 'cross': 1, 'crossover': 1, 'doubleBend': 2}
PIPES = [f'pipe-{kind}-{turn}' for kind, turns in TURNS.items() for turn in range(turns)]

# name -> (pixels wide in the sheet, squares it covers on the site; 0 when it is only used in the page)
SPRITES = {name: (200, 1.25) for name in [*PIPES, 'pump']}
SPRITES |= {f'{name}-shadow': (112, 1.75) for name in [*PIPES, 'pump']}
SPRITES |= {f'well-{state}': (200, 1.35) for state in ('closed', 'dry', 'spring')}
SPRITES |= {f'wheel-{frame}': (96, 0.6) for frame in range(6)}
SPRITES |= {'burst': (168, 1.05), 'plate': (96, 0.6), 'pointer': (88, 0), 'chains': (128, 0)}
SPRITES |= {f'mark-{kind}': (96, 0) for kind in ('crew', 'saboteur')}
SPRITES |= {f'tool-{tool}': (168, 0) for tool in ('padlock', 'key', 'rod', 'wrench', 'badge')}
SPRITES |= {f'face-{seat}': (128, 0) for seat in range(10)}
# name -> (width in pixels, quality)
PICTURES = {
    'ground': (2048, 74), 'tank': (368, 86), 'hero': (1040, 78), 'tile': (720, 76), 'logo': (880, 88), 'card-pipe': (260, 80), 'card-tool': (260, 80),
    'role-crew': (520, 84), 'role-saboteur': (520, 84), 'win-crew': (960, 76), 'win-saboteurs': (960, 76),
}


def load(name, width):
    path = os.path.join(SOURCE, f'{name}.png')
    if PARTIAL and not os.path.exists(path):
        print('missing', name)
        return Image.new('RGBA', (width, width), (255, 0, 255, 90))
    image = Image.open(path)
    # Resize with colour premultiplied, or see-through edges pick up a dark fringe.
    height = round(image.height * width / image.width)
    if image.mode == 'RGBA' and image.getextrema()[3][0] < 255:
        return image.convert('RGBa').resize((width, height), Image.LANCZOS).convert('RGBA')
    return image.convert('RGB').resize((width, height), Image.LANCZOS)


def sheet(width=1640, gap=2):
    sprites = {name: load(name, size) for name, (size, _) in SPRITES.items()}
    x = y = row = 0
    at = {}
    for name in sorted(sprites, key=lambda n: (-sprites[n].height, n)):
        image = sprites[name]
        if x + image.width > width:
            x, y, row = 0, y + row + gap, 0
        at[name] = [x, y, image.width, image.height, SPRITES[name][1]]
        x, row = x + image.width + gap, max(row, image.height)
    canvas = Image.new('RGBA', (width, y + row), (0, 0, 0, 0))
    for name, (x, y, *_) in at.items():
        canvas.paste(sprites[name], (x, y))
    return canvas, at


def save(image, name, quality):
    path = os.path.join(GAME, 'art', f'{name}.webp')
    image.save(path, 'WEBP', quality=quality, method=6)
    print(f'{name:14} {image.width}x{image.height} {os.path.getsize(path) / 1024:6.0f} KB')


if __name__ == '__main__':
    os.makedirs(os.path.join(GAME, 'art'), exist_ok=True)
    canvas, at = sheet()
    save(canvas, 'sheet', 84)
    with open(os.path.join(GAME, 'sheet.js'), 'w', encoding='utf-8', newline='\n') as out:
        out.write("'use strict';\n// Made by art/slowleak/pack.py. Sprite name: [x, y, width, height in the sheet, squares covered on the site].\n")
        out.write(f'window.SlowLeakSheet = {{ width: {canvas.width}, height: {canvas.height}, at: {{\n')
        out.writelines(f"  '{name}': {json.dumps(spot)},\n" for name, spot in sorted(at.items()))
        out.write('} };\n')
    for name, (width, quality) in PICTURES.items():
        save(load(name, width), name, quality)
