"""Pipes, pump, valve wheel, burst and repair plate.

Every pipe is one sprite of what sits in FRONT of the water: copper, bolts and the shine on the glass.
The glass itself is left empty, because the game draws moving water (or a dry bore) underneath it.
A second, blurred sprite holds the shadow the pipe throws on the soil.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *  # noqa: E402,F403

N, E, S, W = 1, 2, 4, 8
SHAPES = {'straight': [N | S], 'bend': [N | E], 'tee': [N | E | S], 'cross': [15], 'crossover': [N | S, E | W], 'doubleBend': [N | E, S | W]}
TURNS = {'straight': 2, 'bend': 4, 'tee': 4, 'cross': 1, 'crossover': 1, 'doubleBend': 2}
WAY = [Vector((0, 1, 0)), Vector((1, 0, 0)), Vector((0, -1, 0)), Vector((-1, 0, 0))]
MARGIN, SHADOW = 1.25, 1.75  # squares covered by each sprite
GLASS, SLEEVE, FLANGE = 0.135, 0.172, 0.218


def rotate(ends, turn):
    return ((ends << turn) | (ends >> (4 - turn))) & 15


def sides(ends):
    return [side for side in range(4) if ends & (1 << side)]


class Parts:
    """Collects what belongs to the shiny front, and the cores that keep the glass empty."""
    def __init__(self):
        self.copper, self.brass, self.iron = stuff('copper'), stuff('brass'), stuff('iron')
        self.glass = glass_front()
        self.cores = []

    def collar(self, side, z=0.0):
        way, across = WAY[side], WAY[(side + 1) % 4]
        up = Vector((0, 0, z))
        cylinder(FLANGE, 0.046, way * 0.476 + up, way, self.copper, bevel=0.010)
        cylinder(FLANGE - 0.02, 0.006, way * 0.4985 + up, way, self.iron, bevel=0.0)
        cylinder(SLEEVE, 0.088, way * 0.410 + up, way, self.copper, bevel=0.006)
        ring(SLEEVE - 0.004, 0.0135, way * 0.366 + up, way, self.brass)
        ring(SLEEVE - 0.002, 0.007, way * 0.410 + up, way, self.copper)
        for angle in (28, 62, 90, 118, 152):
            spot = across * (0.193 * math.cos(math.radians(angle))) + Vector((0, 0, 0.193 * math.sin(math.radians(angle))))
            cylinder(0.0175, 0.030, way * 0.444 + spot + up, way, self.brass, bevel=0.003, vertices=6)

    def tube(self, points):
        tube(points, GLASS, self.glass, resolution=16)
        self.cores.append(tube(points, GLASS - 0.012, None, resolution=12))

    def rods(self, paths):
        for path in paths:
            tube(path, 0.0105, self.brass, resolution=6)

    def junction(self, z=0.0):
        cylinder(0.205, 0.20, (0, 0, z + 0.02), (0, 0, 1), self.copper, bevel=0.03)
        cylinder(0.172, 0.05, (0, 0, z + 0.135), (0, 0, 1), self.copper, bevel=0.012)
        ring(0.122, 0.021, (0, 0, z + 0.165), (0, 0, 1), self.brass)
        for i in range(8):
            angle = math.radians(22.5 + 45 * i)
            cylinder(0.0135, 0.02, (0.183 * math.cos(angle), 0.183 * math.sin(angle), z + 0.128), (0, 0, 1), self.brass, bevel=0.003, vertices=6)
        self.cores.append(cylinder(0.112, 0.06, (0, 0, z + 0.155), (0, 0, 1), None, bevel=0))
        ball(0.118, (0, 0, z + 0.145), self.glass, (1, 1, 0.55))


def channel(parts, ends, z=0.0):
    here = sides(ends)
    for side in here:
        parts.collar(side, z)
    up = Vector((0, 0, z))
    if len(here) > 2:
        for side in here:
            parts.tube(line(WAY[side] * 0.36 + up, WAY[side] * 0.19 + up))
        parts.junction(z)
    elif (here[1] - here[0]) % 2 == 0:
        way, across = WAY[here[0]], WAY[(here[0] + 1) % 4]
        parts.tube(line(way * 0.37 + up, way * -0.37 + up))
        parts.rods([line(way * 0.37 + across * offset + up, way * -0.37 + across * offset + up) for offset in (0.158, -0.158)])
    else:
        corner = (WAY[here[0]] + WAY[here[1]]) * 0.5
        first = {(0, 1): 180, (1, 2): 90, (2, 3): 0, (0, 3): 270}[tuple(sorted(here))]
        parts.tube(arc(corner, 0.5, first + 14, first + 76, z=z))
        parts.rods([arc(corner, 0.5 + offset, first + 14, first + 76, z=z) for offset in (0.158, -0.158)])


def finish(name, parts, size=MARGIN):
    """Front sprite first; then the same parts as nothing but a shadow."""
    for core in parts.cores:
        core.is_holdout = True
        core.visible_shadow = core.visible_glossy = core.visible_diffuse = False
    camera_top(size)
    render(name)
    camera_top(SHADOW, px=PX / 2)  # soft, so half the detail; wider, so it can fall past the square
    bpy.context.scene.cycles.samples = 96
    for obj in everything():
        obj.visible_camera = False
    solid = material('solid', (0.2, 0.1, 0.05))
    for core in parts.cores:
        core.visible_shadow = True
        core.data.materials.clear()
        core.data.materials.append(solid)
    shadow_catcher(-0.20)
    render(f'{name}-shadow')


def pipe(kind, turn):
    reset()
    studio()
    parts = Parts()
    for i, ends in enumerate(SHAPES[kind]):
        lift = 0.0
        if kind == 'crossover':
            lift = 0.0 if i else 0.34  # the first channel is a bridge over the second
        channel(parts, rotate(ends, turn), lift)
    finish(f'pipe-{kind}-{turn}', parts)


def pump():
    reset()
    studio()
    parts = Parts()
    channel(parts, 15)
    finish('pump', parts)


def wheel(frame, frames=6, spokes=5):
    """One step of the turning valve wheel, lit for real instead of spinning a flat picture."""
    reset()
    studio()
    red, brass = stuff('enamel'), stuff('brass')
    twist = 2 * math.pi / spokes * frame / frames
    ring(0.215, 0.030, (0, 0, 0.30), (0, 0, 1), red)
    for i in range(spokes):
        angle = twist + 2 * math.pi * i / spokes
        tube(line((0, 0, 0.29), (0.21 * math.cos(angle), 0.21 * math.sin(angle), 0.30)), 0.019, red)
        ball(0.031, (0.215 * math.cos(angle), 0.215 * math.sin(angle), 0.312), red)
    cylinder(0.062, 0.06, (0, 0, 0.31), (0, 0, 1), red, bevel=0.015)
    cylinder(0.034, 0.05, (0, 0, 0.345), (0, 0, 1), brass, bevel=0.006, vertices=6)
    camera_top(0.6)
    render(f'wheel-{frame}')


def burst():
    """Torn copper, broken glass and a dark hole, laid over the middle of whichever pipe failed."""
    reset()
    studio()
    rng = shuffled(4)
    copper, dark, iron = stuff('copper'), stuff('dark'), stuff('iron')
    glass = material('shard', (0.70, 0.95, 1.0), rough=0.05, coat=1, glow=0.35)
    ember = material('ember', (1.0, 0.30, 0.05), glow=6, glow_color=(1.0, 0.24, 0.03))
    ball(0.17, (0, 0, -0.03), dark, (1, 1, 0.5))
    ring(0.135, 0.022, (0, 0, 0.045), (0, 0, 1), ember)
    for i in range(9):
        angle = 2 * math.pi * i / 9 + rng.uniform(-0.10, 0.10)
        length, width = rng.uniform(0.19, 0.29), rng.uniform(0.066, 0.094)
        out, side = Vector((math.cos(angle), math.sin(angle), 0)), Vector((-math.sin(angle), math.cos(angle), 0))
        curl = rng.uniform(0.05, 0.14)
        rows = []
        for step in range(7):
            t = step / 6
            middle = out * (0.115 + length * t) + Vector((0, 0, 0.05 + curl * math.sin(t * 2.4)))
            half = width * (1 - t) ** 0.8 + 0.002
            rows += [middle - side * half, middle + side * half]
        mesh = bpy.data.meshes.new('petal')
        mesh.from_pydata([tuple(v) for v in rows], [], [(k, k + 1, k + 3, k + 2) for k in range(0, 12, 2)])
        petal = bpy.data.objects.new('petal', mesh)
        bpy.context.collection.objects.link(petal)
        petal.modifiers.new('thick', 'SOLIDIFY').thickness = 0.014
        dress(petal, copper if i % 5 else iron, bevel=0.003)
    for i in range(13):
        angle, distance = 2 * math.pi * i / 13 + rng.uniform(-0.2, 0.2), rng.uniform(0.20, 0.40)
        size = rng.uniform(0.032, 0.066)
        bpy.ops.mesh.primitive_cone_add(vertices=3, radius1=size, radius2=size * 0.25, depth=0.012,
                                        location=(distance * math.cos(angle), distance * math.sin(angle), rng.uniform(0.08, 0.17)),
                                        rotation=(rng.uniform(-0.9, 0.9), rng.uniform(-0.9, 0.9), rng.uniform(0, 6)))
        dress(bpy.context.object, glass, smooth=False)
    camera_top(1.05)
    render('burst')


def mark(kind):
    """The two role emblems: a clean drop of water, and one that has cracked."""
    reset()
    studio()
    height, width, steps, around = 0.44, 0.35, 48, 64

    def radius(t):
        return width * math.sin(t) * math.sin(t / 2) ** 1.35 * 1.28

    def surface(x, y):
        t = math.acos(max(-1, min(1, (y + 0.02) / height)))
        return math.sqrt(max(0.0004, radius(t) ** 2 - x * x))

    points, faces = [], []
    for i in range(steps + 1):
        t = math.pi * i / steps
        for k in range(around):
            angle = 2 * math.pi * k / around
            points.append((radius(t) * math.cos(angle), height * math.cos(t) - 0.02, radius(t) * math.sin(angle)))
    for i in range(steps):
        for k in range(around):
            a, b = i * around + k, i * around + (k + 1) % around
            faces.append((a, b, b + around, a + around))
    mesh = bpy.data.meshes.new('drop')
    mesh.from_pydata(points, [], faces)
    drop = bpy.data.objects.new('drop', mesh)
    bpy.context.collection.objects.link(drop)
    if kind == 'crew':
        dress(drop, material('drop', (0.02, 0.50, 0.74), rough=0.10, coat=1, glow=0.35, glow_color=(0.05, 0.70, 0.95)))
    else:
        dress(drop, material('drop', (0.90, 0.13, 0.03), rough=0.22, coat=0.8, glow=0.22, glow_color=(1.0, 0.20, 0.04), vary=0.1))
        zigzag = [(-0.02, 0.27), (0.075, 0.10), (-0.075, -0.01), (0.085, -0.15), (-0.03, -0.31)]
        path = [tuple(Vector(a).lerp(Vector(b), i / 8)) for a, b in zip(zigzag, zigzag[1:]) for i in range(8)] + [zigzag[-1]]
        tube([(x, y, surface(x, y) - 0.004) for x, y in path], 0.036, material('char', (0.05, 0.008, 0.004), rough=0.6), resolution=5, caps=True)
        tube([(x, y, surface(x, y) + 0.022) for x, y in path], 0.018, material('ember', (1.0, 0.62, 0.20), glow=5, glow_color=(1.0, 0.55, 0.14)), resolution=5, caps=True)
    camera_top(1.0, px=128)
    render(f'mark-{kind}')


def plate():
    """Bolted over a repaired pipe."""
    reset()
    studio()
    steel, brass, paint = stuff('steel'), stuff('brass'), stuff('enamel', color=(0.95, 0.52, 0.04))
    box((0.40, 0.40, 0.045), (0, 0, 0.16), mat=steel, bevel=0.018)
    box((0.27, 0.27, 0.035), (0, 0, 0.19), mat=paint, bevel=0.014)
    for x in (-1, 1):
        for y in (-1, 1):
            cylinder(0.028, 0.04, (x * 0.16, y * 0.16, 0.195), (0, 0, 1), brass, bevel=0.005, vertices=6)
    box((0.055, 0.165, 0.02), (0, 0, 0.212), (0, 0, 0), steel, 0.007)
    box((0.165, 0.055, 0.02), (0, 0, 0.212), (0, 0, 0), steel, 0.007)
    camera_top(0.6)
    render('plate')


if __name__ == '__main__':
    for kind, turns in TURNS.items():
        for turn in range(turns):
            if wanted(f'pipe-{kind}-{turn}'):
                pipe(kind, turn)
    for name, make in (('pump', pump), ('burst', burst), ('plate', plate)):
        if wanted(name):
            make()
    for kind in ('crew', 'saboteur'):
        if wanted(f'mark-{kind}'):
            mark(kind)
    for frame in range(6):
        if wanted(f'wheel-{frame}'):
            wheel(frame)
