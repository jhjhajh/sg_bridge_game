"""The dig site: night desert over a cutaway of the earth, the three wells and the water tank.

    blender -b -P art/slowleak/ground.py -- [ground] [well-closed] [well-dry] [well-spring] [tank] [--draft]
The soil is a real relief computed with numpy. The 7 x 7 plots sit at x -3.5..3.5 right under the surface line.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
from common import *  # noqa: E402,F403

SURFACE = 3.5
WIDTH, HEIGHT, MIDDLE = 16.0, 8.7, 0.4


# ---------- Numbers ----------
def srgb(code, gain=1.0):
    channels = [int(code[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(gain * (c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4) for c in channels)


def smooth(low, high, value):
    t = np.clip((value - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def perlin(x, y, seed):
    rng = np.random.default_rng(seed)
    table, angles = rng.permutation(256), rng.uniform(0, 2 * np.pi, 256)
    cx, cy = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    fx, fy = x - cx, y - cy
    u, v = fx ** 3 * (fx * (fx * 6 - 15) + 10), fy ** 3 * (fy * (fy * 6 - 15) + 10)

    def corner(ix, iy):
        angle = angles[table[(table[(cx + ix) & 255] + cy + iy) & 255]]
        return np.cos(angle) * (fx - ix) + np.sin(angle) * (fy - iy)
    low = corner(0, 0) * (1 - u) + corner(1, 0) * u
    high = corner(0, 1) * (1 - u) + corner(1, 1) * u
    return (low * (1 - v) + high * v) * 1.5


def fbm(x, y, seed, octaves=4, gain=0.5):
    total, weight, size = 0.0, 1.0, 0.0
    for i in range(octaves):
        total = total + weight * perlin(x * 2.03 ** i, y * 2.03 ** i, seed + i)
        size += weight
        weight *= gain
    return total / size


def cells(x, y, seed):
    """Nearest and second nearest feature point, with two random numbers and the offset of the nearest."""
    rng = np.random.default_rng(seed)
    table = rng.permutation(256)
    jitter = rng.uniform(0.08, 0.92, (256, 4))
    cx, cy = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    first, second = np.full(x.shape, 9.0), np.full(x.shape, 9.0)
    r1, r2, dx, dy = (np.zeros(x.shape) for _ in range(4))
    for ix in (-1, 0, 1):
        for iy in (-1, 0, 1):
            pick = jitter[table[(table[(cx + ix) & 255] + cy + iy) & 255]]
            ox, oy = x - (cx + ix + pick[..., 0]), y - (cy + iy + pick[..., 1])
            distance = np.hypot(ox, oy)
            nearer = distance < first
            second = np.where(nearer, first, np.minimum(second, distance))
            r1, r2 = np.where(nearer, pick[..., 2], r1), np.where(nearer, pick[..., 3], r2)
            dx, dy = np.where(nearer, ox, dx), np.where(nearer, oy, dy)
            first = np.where(nearer, distance, first)
    return first, second, r1, r2, dx, dy


def mix(a, b, t):
    return a + (b - a) * (t[..., None] if isinstance(t, np.ndarray) and np.ndim(a) != np.ndim(t) else t)


def polyline_distance(x, y, points):
    best = np.full(x.shape, 9.0)
    for (ax, ay), (bx, by) in zip(points, points[1:]):
        lx, ly = bx - ax, by - ay
        t = np.clip(((x - ax) * lx + (y - ay) * ly) / (lx * lx + ly * ly + 1e-9), 0, 1)
        best = np.minimum(best, np.hypot(x - ax - lx * t, y - ay - ly * t))
    return best


# ---------- Meshes with painted vertices ----------
def painted(name, rough=0.9, bump=0.0, bump_scale=30.0, glow=False, coat=0.0, metallic=0.0):
    """Takes its colour from the mesh's own `paint` layer."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    paint = nodes.new('ShaderNodeAttribute')
    paint.attribute_name = 'paint'
    shader = nodes['Principled BSDF']
    if glow:
        nodes.remove(shader)
        shader = nodes.new('ShaderNodeEmission')
        links.new(paint.outputs['Color'], shader.inputs['Color'])
        links.new(shader.outputs['Emission'], nodes['Material Output'].inputs['Surface'])
        return mat
    links.new(paint.outputs['Color'], shader.inputs['Base Color'])
    shader.inputs['Roughness'].default_value = rough
    shader.inputs['Coat Weight'].default_value = coat
    shader.inputs['Metallic'].default_value = metallic
    if bump:
        coords, noise, bumps = nodes.new('ShaderNodeTexCoord'), nodes.new('ShaderNodeTexNoise'), nodes.new('ShaderNodeBump')
        noise.inputs['Scale'].default_value, noise.inputs['Detail'].default_value = bump_scale, 4
        bumps.inputs['Strength'].default_value, bumps.inputs['Distance'].default_value = bump, 0.02
        links.new(coords.outputs['Object'], noise.inputs['Vector'])
        links.new(noise.outputs['Fac'], bumps.inputs['Height'])
        links.new(bumps.outputs['Normal'], shader.inputs['Normal'])
    return mat


def sheet(name, px, py, pz, colour, mat, keep=None):
    """A grid of points (2-D arrays) as one smooth mesh; `keep` drops squares that are not wanted."""
    ny, nx = px.shape
    mesh = bpy.data.meshes.new(name)
    mesh.vertices.add(nx * ny)
    mesh.vertices.foreach_set('co', np.stack([px, py, pz], -1).astype(np.float32).ravel())
    index = np.arange(nx * ny).reshape(ny, nx)
    quads = np.stack([index[:-1, :-1], index[:-1, 1:], index[1:, 1:], index[1:, :-1]], -1).reshape(-1, 4)
    if keep is not None:
        inside = keep.ravel()
        quads = quads[inside[quads].all(1)]
    mesh.loops.add(quads.size)
    mesh.polygons.add(len(quads))
    mesh.polygons.foreach_set('loop_start', np.arange(0, quads.size, 4, dtype=np.int32))
    mesh.loops.foreach_set('vertex_index', quads.astype(np.int32).ravel())
    layer = mesh.color_attributes.new('paint', 'FLOAT_COLOR', 'POINT')
    layer.data.foreach_set('color', np.concatenate([colour, np.ones((ny, nx, 1))], -1).astype(np.float32).ravel())
    mesh.update(calc_edges=True)
    mesh.shade_smooth()
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def surface(name, u, v, make, mat):
    """A parametric surface: make(u, v) returns x, y, z arrays."""
    uu, vv = np.meshgrid(u, v)
    x, y, z = make(uu, vv)
    return sheet(name, x, y, z, np.ones((*uu.shape, 3)) * 0.5, mat)


def taper(points, radii, mat, resolution=5):
    """A tube whose thickness changes along the way: roots, horns, ribs."""
    curve = bpy.data.curves.new('taper', 'CURVE')
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution, curve.use_fill_caps = '3D', 1.0, resolution, True
    spline = curve.splines.new('POLY')
    spline.points.add(len(points) - 1)
    for target, point, radius in zip(spline.points, points, radii):
        target.co, target.radius = (*point, 1), radius
    spline.use_smooth = True
    curve.materials.append(mat)
    obj = bpy.data.objects.new('taper', curve)
    bpy.context.collection.objects.link(obj)
    return obj


def bow(a, b, c, steps=14):
    """Quadratic curve from a to c, pulled towards b."""
    a, b, c = Vector(a), Vector(b), Vector(c)
    return [tuple(a * (1 - t) ** 2 + b * 2 * t * (1 - t) + c * t * t) for t in (i / steps for i in range(steps + 1))]


def halo(location, radius, colour, strength):
    """A soft glow around a lamp, always facing the camera."""
    bpy.ops.mesh.primitive_plane_add(size=radius * 2, location=location)
    obj = bpy.context.object
    mat = bpy.data.materials.new('halo')
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.remove(nodes['Principled BSDF'])
    coords, length, fall, power, amount = (nodes.new(kind) for kind in ('ShaderNodeTexCoord', 'ShaderNodeVectorMath', 'ShaderNodeMapRange', 'ShaderNodeMath', 'ShaderNodeMath'))
    glow, clear, join = nodes.new('ShaderNodeEmission'), nodes.new('ShaderNodeBsdfTransparent'), nodes.new('ShaderNodeAddShader')
    length.operation = 'LENGTH'
    links.new(coords.outputs['Object'], length.inputs[0])
    fall.inputs['From Max'].default_value = radius
    fall.inputs['To Min'].default_value, fall.inputs['To Max'].default_value = 1, 0
    links.new(length.outputs['Value'], fall.inputs['Value'])
    power.operation, power.inputs[1].default_value = 'POWER', 2.6
    links.new(fall.outputs['Result'], power.inputs[0])
    amount.operation, amount.inputs[1].default_value = 'MULTIPLY', strength
    links.new(power.outputs['Value'], amount.inputs[0])
    glow.inputs['Color'].default_value = (*colour, 1)
    links.new(amount.outputs['Value'], glow.inputs['Strength'])
    links.new(glow.outputs['Emission'], join.inputs[0])
    links.new(clear.outputs['BSDF'], join.inputs[1])
    links.new(join.outputs['Shader'], nodes['Material Output'].inputs['Surface'])
    obj.data.materials.append(mat)
    obj.visible_shadow = obj.visible_diffuse = obj.visible_glossy = False
    return obj


def lamp(location, energy, colour, size=0.05):
    data = bpy.data.lights.new('lamp', 'POINT')
    data.energy, data.color, data.shadow_soft_size = energy, colour, size
    obj = bpy.data.objects.new('lamp', data)
    obj.location = location
    bpy.context.collection.objects.link(obj)
    return obj


# ---------- Earth ----------
def strata(x):
    """Heights of the four layer boundaries across the site, tilted and a little wavy."""
    zero = np.zeros_like(x)
    return (2.70 - 0.050 * x + 0.17 * fbm(x * 0.42, zero, 11, 3) + 0.035 * fbm(x * 2.4, zero + 3, 12, 2),
            0.72 - 0.090 * x + 0.24 * fbm(x * 0.36, zero + 7, 13, 3) + 0.035 * fbm(x * 2.1, zero + 5, 14, 2),
            -1.52 - 0.060 * x + 0.24 * fbm(x * 0.40, zero + 1, 15, 3) + 0.045 * fbm(x * 2.6, zero + 9, 16, 2),
            -3.46 + 0.07 * fbm(x * 0.9, zero + 4, 17, 3))


def plots(x, y):
    """1 in the middle of a plot, fading to 0 on the ridges between plots and everywhere off the grid."""
    ax, ay = np.abs((x + 3.5) % 1 - 0.5), np.abs((y + 3.5) % 1 - 0.5)
    half, corner = 0.452, 0.15
    qx, qy = ax - half + corner, ay - half + corner
    edge = np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - corner
    on = (np.abs(x) < 3.5) & (np.abs(y) < 3.5)
    return np.where(on, 1 - smooth(-0.075, 0.018, edge), 0.0)


# Where something is dug out: x, y, half width, half height. The soil is smoothed there and kept free of stones.
CLEARED = [(-5.35, 0.36, 0.82, 0.78), (5.72, -0.62, 1.82, 1.10), (6.25, 1.50, 0.62, 0.56), (-4.70, 1.02, 0.62, 0.56), (-6.02, -1.52, 0.66, 0.72)]
# x, y, radius, shape, colour. The last ones sit half hidden between plots.
BOULDERS = [
    (-6.72, 1.62, 0.62, 3, '#8a6a58'), (-7.55, 1.05, 0.34, 9, '#7a5c4c'), (-4.62, 1.86, 0.26, 14, '#8a6a58'),
    (-7.30, -0.35, 0.50, 5, '#7d6a5e'), (-7.02, -1.00, 0.30, 6, '#6d5c54'), (-4.45, -0.92, 0.33, 7, '#85705f'),
    (-7.72, -2.95, 0.48, 11, '#4a3d58'), (-5.35, -3.25, 0.44, 12, '#453850'), (4.72, 1.72, 0.40, 21, '#8a6a58'),
    (7.55, 1.15, 0.46, 22, '#7a5c4c'), (4.28, 0.86, 0.27, 24, '#7d6a5e'), (7.66, -1.86, 0.42, 25, '#6d5c54'),
    (4.55, -2.05, 0.38, 26, '#5a4a58'), (6.42, -3.30, 0.46, 27, '#453850'), (-3.52, -0.5, 0.13, 51, '#85705f'),
    (3.5, 0.5, 0.12, 52, '#7d6a5e'), (0.5, -0.5, 0.075, 53, '#85705f'), (-2.5, 2.5, 0.07, 54, '#9a7a60'),
]
_terrain = {}


def cleared(x, y, soft=0.35):
    """1 inside a cleared pocket, fading to 0 around it."""
    best = 0.0
    for cx, cy, half_w, half_h in CLEARED:
        best = np.maximum(best, smooth(1 + soft, 1 - soft * 0.3, np.hypot((x - cx) / half_w, (y - cy) / half_h)))
    return best


def soil(x, y):
    """Height of the finished ground at a point."""
    xs, ys, height = _terrain['soil']
    return float(height[min(len(ys) - 1, max(0, np.searchsorted(ys, y))), min(len(xs) - 1, max(0, np.searchsorted(xs, x)))])


def pebbles(rng):
    """Stones pressed into the relief: x, y, radius, squash, angle, height, colour."""
    tones = [srgb(c) for c in ('#8d7a69', '#75655a', '#9c8468', '#6a5850', '#a08c78', '#5d4d49')]
    found = []
    boundary = strata(np.linspace(-8, 8, 65))

    def layer(x, y):
        i = int(round((x + 8) / 16 * 64))
        return sum(y < b[max(0, min(64, i))] for b in boundary)

    def add(x, y, radius, flat=1.0):
        depth = layer(x, y)
        tone = np.array(tones[rng.randrange(len(tones))]) * rng.uniform(0.7, 1.1)
        if depth >= 3:
            tone = tone * np.array((0.52, 0.52, 0.64))
        if abs(x) < 3.6:
            tone = tone * 0.74
        found.append((x, y, radius, rng.uniform(0.62, 0.95), rng.uniform(0, 3.1), radius * rng.uniform(0.45, 0.75) * flat, tone))
    # Loose stones out at the sides, thickest in the stony layer.
    for _ in range(1500):
        x, y = rng.uniform(-8, 8), rng.uniform(-3.9, 3.3)
        depth = layer(x, y)
        if abs(x) < 3.62 or cleared(np.float64(x), np.float64(y)) > 0.25 or rng.random() > (0.16, 0.10, 0.85, 0.12, 0.05)[min(depth, 4)]:
            continue
        add(x, y, rng.uniform(0.03, 0.15 if depth == 2 else 0.075))
    # Half-hidden ones where plots meet, so the squares themselves stay calm.
    for i in range(-3, 5):
        for j in range(-3, 5):
            x, y = i - 0.5, j - 0.5
            depth = layer(x, y)
            for _ in range(rng.choice((0, 0, 0, 1, 1) if depth != 2 else (0, 1, 2, 2))):
                add(x + rng.uniform(-0.09, 0.09), y + rng.uniform(-0.09, 0.09), rng.uniform(0.03, 0.085), 0.8)
    for _ in range(90):
        x, y = rng.uniform(-3.4, 3.4), rng.uniform(-3.4, 3.4)
        add(x, y, rng.uniform(0.012, 0.03), 0.7)
    return found


def earth():
    nx, ny = (1000, 480) if DRAFT else (2100, 1000)
    xs, ys = np.linspace(-8.12, 8.12, nx), np.linspace(-4.08, SURFACE + 0.16, ny)
    x, y = np.meshgrid(xs, ys)
    b1, b2, b3, b4 = strata(x)
    lean = y + 0.07 * x
    soft, fine, tiny = fbm(x * 1.1, y * 1.1, 21, 4), fbm(x * 4.5, y * 4.5, 22, 4), fbm(x * 17, y * 17, 23, 3)
    seams = fbm(x * 0.55 + soft * 0.5, lean * 7.5, 24, 4)

    def rock_face(scale, seed):
        f1, f2, r1, r2, dx, dy = cells(x * scale + soft * 0.5, y * scale * 1.25 + fine * 0.2, seed)
        slab = (dx * (r1 - 0.5) + dy * (r2 - 0.5)) * 0.9 + (r1 - 0.5) * 0.35
        return slab, smooth(0.0, 0.16, f2 - f1), r2
    chips, chip_gap, chip_tone = rock_face(2.3, 31)
    blocks, block_gap, block_tone = rock_face(1.35, 32)

    def tint(dark, light, amount):
        return mix(np.array(srgb(dark)), np.array(srgb(light)), np.clip(amount, 0, 1))
    layers = [
        (tint('#5d4032', '#9c7257', 0.50 + 0.55 * fine + 0.35 * seams), 0.050 * fine + 0.022 * tiny + 0.02 * seams),
        (tint('#46241c', '#744334', 0.46 + 0.75 * seams + 0.25 * fine), 0.050 * seams + 0.030 * fine + 0.008 * tiny),
        (tint('#36251f', '#5d4437', 0.45 + 0.60 * fine + 0.30 * seams), 0.075 * fine + 0.018 * tiny),
        (tint('#262833', '#575b70', 0.14 + 0.62 * chip_tone + 0.30 * fine), (0.150 * chips - 0.055 * (1 - chip_gap)) + 0.012 * tiny),
        (tint('#16161e', '#353746', 0.15 + 0.60 * block_tone + 0.25 * fine), (0.200 * blocks - 0.080 * (1 - block_gap)) + 0.012 * tiny),
    ]
    colour, height = layers[-1]
    ledge = np.zeros_like(x)
    for boundary, (shade, relief), rise in ((b4, layers[3], 0.05), (b3, layers[2], 0.05), (b2, layers[1], 0.04), (b1, layers[0], 0.045)):
        over = smooth(boundary - 0.035, boundary + 0.035, y + 0.045 * fine)
        colour, height = mix(colour, shade, over), mix(height, relief, over)
        ledge += rise * over
        crease = np.exp(-((y - boundary + 0.045 * fine) / 0.040) ** 2)
        colour = colour * (1 - 0.42 * crease[..., None])
        ledge -= 0.035 * crease

    plot = plots(x, y)
    side = smooth(3.55, 4.6, np.abs(x))
    height = height * (1 - 0.66 * plot) + ledge * (1 - 0.35 * plot) + side * (0.30 * fbm(x * 0.7, y * 0.7, 41, 3) + 0.03)
    pocket = cleared(x, y + 0.10 * soft)
    for cx, cy, half_w, half_h in CLEARED:
        reach = np.hypot((x - cx) / half_w, (y + 0.10 * soft - cy) / half_h)
        level = height[reach < 1].mean() - 0.08
        height = mix(height, level + 0.25 * (height - level), smooth(1.35, 0.80, reach))
    colour = colour * (1 + 0.10 * pocket)[..., None]
    for px, py, radius, squash, angle, rise, tone in pebbles(shuffled(8)):
        reach = radius * 1.35
        x0, x1 = np.searchsorted(xs, (px - reach, px + reach))
        y0, y1 = np.searchsorted(ys, (py - reach, py + reach))
        if x1 - x0 < 2 or y1 - y0 < 2:
            continue
        window = (slice(y0, y1), slice(x0, x1))
        ox, oy = x[window] - px, y[window] - py
        u, v = ox * math.cos(angle) + oy * math.sin(angle), -ox * math.sin(angle) + oy * math.cos(angle)
        distance = np.sqrt((u / radius) ** 2 + (v / (radius * squash)) ** 2) * (1 + 0.16 * fine[window])
        dome = np.sqrt(np.clip(1 - distance ** 2, 0, 1))
        here = smooth(1.02, 0.94, distance)
        base = height[window].mean()
        height[window] = np.where(distance < 1, np.maximum(height[window], base + rise * dome), height[window] - 0.02 * smooth(1.3, 1.0, distance))
        colour[window] = mix(colour[window], tone * (0.80 + 0.30 * fine[window][..., None]), here)
        colour[window] *= (1 - 0.35 * smooth(1.30, 1.02, distance) * (1 - here))[..., None]

    for bx, by, radius, *_ in BOULDERS:
        far = np.hypot(x - bx, (y - by) * 1.12)
        bank = np.exp(-((far - radius * 0.86) / (0.10 + 0.22 * radius)) ** 2) * (0.75 + 0.5 * fine)
        height += 0.34 * radius * bank
        colour *= (1 - 0.30 * np.exp(-((far - radius * 0.95) / 0.07) ** 2))[..., None]

    # Plots: scooped out, a touch darker and flatter in colour; the ridges catch the light.
    calm = colour * 0.0
    for channel in range(3):
        calm[..., channel] = (colour[..., channel] + np.roll(colour[..., channel], 9, 1) + np.roll(colour[..., channel], -9, 1)) / 3
    colour = mix(colour, calm, 0.55 * plot) * (1 - 0.30 * plot)[..., None]
    height -= 0.135 * plot
    ridge = (np.abs(x) < 3.5) * (np.abs(y) < 3.5) * (1 - plot)
    colour *= (1 + 0.16 * ridge)[..., None]
    colour *= (1 - 0.34 * smooth(4.0, 8.0, np.abs(x)) - 0.10 * smooth(0, -3.6, y))[..., None]
    # The surface rolls back into the desert, with a pale wind-blown lip.
    roll = 0.075 * fbm(x * 0.9, x * 0, 45, 4) + 0.018 * fbm(x * 9, x * 0, 46, 2) - 0.03
    lip = smooth(SURFACE - 0.13, SURFACE + 0.03, y + roll)
    colour = mix(colour, np.array(srgb('#b48c62')) * (0.85 + 0.35 * fine[..., None]), 0.80 * lip)
    height -= 0.62 * smooth(SURFACE - 0.04, SURFACE + 0.12, y + roll) ** 1.6
    height += 0.05 * smooth(SURFACE - 0.16, SURFACE - 0.05, y)
    _terrain['soil'] = (xs, ys, height)
    sheet('earth', x, y, height, np.clip(colour, 0, 1), painted('earth', 0.93, 0.55, 34))


# ---------- Above ground ----------
MOON = (-1.86, 4.38)


def sky():
    nx, ny = 2048, 190
    x, y = np.meshgrid(np.linspace(-8.2, 8.2, nx), np.linspace(3.3, 4.85, ny))
    t = np.clip((y - 3.5) / 1.25, 0, 1)
    stops = [(0.0, '#9a5a55'), (0.14, '#70456a'), (0.42, '#3a2c66'), (1.0, '#141338')]
    colour = np.zeros((ny, nx, 3))
    for channel in range(3):
        colour[..., channel] = np.interp(t, [s[0] for s in stops], [srgb(s[1])[channel] for s in stops])
    band = np.exp(-((y - 4.40 - 0.045 * x + 0.10 * fbm(x * 0.7, y, 51, 3)) / 0.24) ** 2) * (0.5 + 0.9 * fbm(x * 1.6, y * 3, 52, 4))
    colour += np.clip(band, 0, 1)[..., None] * np.array(srgb('#6a5fae')) * 0.35
    colour += np.array(srgb('#ffe2b0')) * (0.55 * np.exp(-np.hypot(x - MOON[0], y - MOON[1]) / 0.20))[..., None]
    rng = shuffled(5)
    for _ in range(330):
        sx, sy = rng.uniform(-8, 8), 3.72 + 1.06 * rng.random() ** 0.7
        size, power = rng.uniform(0.0045, 0.0085), rng.choice((0.35, 0.5, 0.8, 1.3, 2.2))
        if math.hypot(sx - MOON[0], sy - MOON[1]) < 0.30:
            continue
        column, row = int((sx + 8.2) / 16.4 * nx), int((sy - 3.3) / 1.55 * ny)
        window = (slice(max(0, row - 6), row + 7), slice(max(0, column - 6), column + 7))
        spot = np.exp(-((x[window] - sx) ** 2 + (y[window] - sy) ** 2) / size ** 2)
        colour[window] += spot[..., None] * power * np.array(srgb(rng.choice(('#ffffff', '#cfe0ff', '#ffe7c4'))))
    sheet('sky', x, y, np.full_like(x, -3.0), colour, painted('sky', glow=True))
    r, a = np.meshgrid(np.linspace(0, 1, 60), np.linspace(0, 2 * np.pi, 120))
    mx, my = r * np.cos(a), r * np.sin(a)
    seas = smooth(-0.05, 0.40, fbm(mx * 1.7 + 4, my * 1.7, 58, 4))
    face = np.array(srgb('#fff0cf')) * (1.02 * (1 - 0.34 * seas) * (0.72 + 0.28 * np.sqrt(np.clip(1 - r ** 2, 0, 1))) * (1 - 0.10 * (mx - my)))[..., None]
    sheet('moon', MOON[0] + 0.155 * mx, MOON[1] + 0.155 * my, np.full_like(r, -2.9), face, painted('moon', glow=True))


def mesas(seed, low, high, count, colour, haze, z, strength):
    """A row of flat-topped hills with banded cliffs."""
    rng = shuffled(seed)
    nx, ny = 1500, 130
    x, y = np.meshgrid(np.linspace(-8.2, 8.2, nx), np.linspace(3.35, 3.55 + high * 1.15, ny))
    crest = np.full(nx, 0.03) + 0.03 * fbm(x[0] * 0.8, x[0] * 0, seed, 3)
    for i in range(count):
        middle = -8 + 16 * (i + rng.uniform(0.15, 0.85)) / count
        half, top = rng.uniform(0.30, 0.95), rng.uniform(low, high)
        top *= 0.55 if abs(middle) < 1.5 else 1.18 if abs(middle) > 3.6 else 1
        distance = np.abs(x[0] - middle) - half + 0.05 * fbm(x[0] * 6, x[0] * 0 + i, seed + i, 2)
        crest = np.maximum(crest, top * (0.42 * smooth(0.40, 0.0, distance) + 0.58 * smooth(0.055, -0.02, distance)))
    under = 3.5 + crest[None, :] - y
    grooves = fbm(x * 3.1 + 0.8 * fbm(x * 1.3, y * 2.0, seed + 41, 2), y * 1.7, seed + 40, 4)
    bands = fbm(x * 0.25 + 0.3 * grooves, y * 11, seed + 50, 2)
    height = 0.34 * (1 - np.exp(-np.clip(under, 0, 1) * 9)) + 0.11 * grooves + 0.03 * bands
    shade = np.array(srgb(colour)) * (0.90 + 0.34 * bands)[..., None]
    shade = mix(shade, np.array(srgb(haze)), np.clip(0.30 + 0.55 * smooth(0.30, 0.0, y - 3.5), 0, 1) * strength)
    sheet('mesas', x, y, z + height, np.clip(shade, 0, 1), painted('mesas', 0.95), keep=under > 0)


def dunes():
    nx, ny = 1500, 60
    x, y = np.meshgrid(np.linspace(-8.2, 8.2, nx), np.linspace(3.36, 3.78, ny))
    crest = 3.575 + 0.055 * fbm(x[0] * 0.5, x[0] * 0 + 2, 71, 3) + 0.012 * fbm(x[0] * 5, x[0] * 0, 72, 2)
    under = crest[None, :] - y
    ripple = fbm(x * 2, y * 26, 73, 3)
    shade = np.array(srgb('#8f6a5c')) * (0.92 + 0.35 * ripple + 0.9 * smooth(0.05, 0.0, under))[..., None]
    sheet('dunes', x, y, -0.75 - under * 0 + 0.55 * (1 - np.exp(-np.clip(under, 0, 1) * 10)) + 0.02 * ripple, np.clip(shade, 0, 1), painted('dunes', 0.95, 0.3, 60), keep=under > 0)


def cactus(x, tall, z=-0.05, arms=((1, 0.42, 0.30), (-1, 0.55, 0.22))):
    green = stuff('wood', color=srgb('#4c7156'), vary=0.25, bump=0.2, bump_scale=60, dirt=srgb('#1c2b26'))
    thick = tall * 0.095
    foot = SURFACE - 0.02
    taper([(x, foot + tall * t, z) for t in (0, 0.2, 0.5, 0.8, 0.93, 0.985, 1)], [thick * k for k in (0.86, 1, 1.05, 1, 0.86, 0.55, 0.12)], green)
    for way, at, reach in arms:
        turn = bow((x, foot + tall * at, z), (x + way * tall * reach * 0.95, foot + tall * (at - 0.03), z), (x + way * tall * reach, foot + tall * (at + 0.16), z), 9)
        turn += [(x + way * tall * reach, foot + tall * (at + k), z) for k in (0.26, 0.35, 0.385, 0.40)]
        taper(turn, [thick * k for k in (0.62,) * 11 + (0.60, 0.45, 0.10)], green)


def scrub(x, size, rng, z=0.0, colour='#93a06a'):
    size *= 1.45
    leaf = stuff('wood', color=srgb(colour), vary=0.3, bump=0, dirt=srgb('#2a261c'))
    for i in range(13):
        angle = math.radians(90 + (i - 6) * 12.5 + rng.uniform(-6, 6))
        length = size * rng.uniform(0.62, 1.0)
        tip = (x + math.cos(angle) * length, SURFACE - 0.02 + math.sin(angle) * length * 0.95, z + rng.uniform(-0.08, 0.14))
        taper(bow((x + (i - 6) * size * 0.02, SURFACE - 0.03, z), (x + math.cos(angle) * length * 0.35, SURFACE + math.sin(angle) * length * 0.62, z + 0.03), tip, 5),
              [size * k for k in (0.050, 0.055, 0.048, 0.036, 0.020, 0.003)], leaf, 2)


def lantern(x, y, z, power=5.0, reach=0.62):
    brass = stuff('brass')
    ball(0.030, (x, y, z), material('flame', srgb('#ffcf7a'), glow=16, glow_color=srgb('#ffb84d')), (0.85, 1.15, 0.85), 24)
    cylinder(0.036, 0.016, (x, y + 0.045, z), (0, 1, 0), brass, 0.004, 24)
    cylinder(0.036, 0.016, (x, y - 0.045, z), (0, 1, 0), brass, 0.004, 24)
    ring(0.026, 0.004, (x, y + 0.075, z), (0, 0, 1), brass)
    lamp((x, y, z + 0.10), power, (1.0, 0.66, 0.30), 0.04)
    halo((x, y, z + 0.06), reach, srgb('#ff9d3c'), 0.60)


def tent(x, wide=0.98, tall=0.60, z=-0.12, turn=30):
    canvas = material('canvas', srgb('#c49a63'), rough=0.9, vary=0.16, grain=5, bump=0.3, bump_scale=8, dirt=srgb('#4c3020'), dirt_amount=0.6)
    trim, pole, rope = stuff('wood', color=srgb('#7d3b26'), bump=0.1), stuff('wood'), stuff('wood', color=srgb('#d8c296'), bump=0)
    long, half = 0.86, wide / 2
    parts = []

    def cloth(a, b, c, d, mat, sag=0.0):
        """A sheet between four corners that hangs a little."""
        u, v = np.meshgrid(np.linspace(0, 1, 26), np.linspace(0, 1, 22))
        corners = [np.array(p, float) for p in (a, b, c, d)]
        place = sum(np.multiply.outer(w, p) for w, p in zip(((1 - u) * (1 - v), u * (1 - v), u * v, (1 - u) * v), corners))
        normal = np.cross(corners[1] - corners[0], corners[3] - corners[0])
        normal = normal / (np.linalg.norm(normal) + 1e-9)
        place = place - np.multiply.outer(sag * np.sin(np.pi * u) * np.sin(np.pi * v), normal) + np.multiply.outer(0.010 * np.sin(u * 17), normal)
        obj = sheet('cloth', place[..., 0], place[..., 1], place[..., 2], np.ones((*u.shape, 3)) * 0.5, mat)
        obj.modifiers.new('thick', 'SOLIDIFY').thickness = 0.012
        parts.append(obj)
    front, back = long / 2, -long / 2
    for way in (-1, 1):
        cloth((way * half, 0, front), (way * half, 0, back), (0, tall, back), (0, tall, front), canvas, 0.03 * way)
        cloth((way * half, 0, front + 0.012), (way * half * 0.52, 0, front + 0.10), (way * half * 0.05, tall * 0.94, front + 0.02), (0, tall, front + 0.012), canvas)
        parts.append(taper([(way * half, 0, front + 0.02), (0, tall, front + 0.02)], [0.013, 0.013], trim, 3))
        parts.append(taper([(way * half * 0.99, 0.01, front), (way * half * 0.99, 0.01, back)], [0.012, 0.012], trim, 3))
    # Glow inside, strongest near the lamp on the floor.
    u, v = np.meshgrid(np.linspace(-1, 1, 40), np.linspace(0, 1, 40))
    heat = np.exp(-np.hypot(u * 0.9, (v - 0.12) * 1.5) / 0.42)
    glow = np.array(srgb('#ff8a2e')) * (0.10 + 1.9 * heat)[..., None] + np.array(srgb('#ffe3a0')) * (2.2 * np.exp(-np.hypot(u, (v - 0.12) * 1.6) / 0.13))[..., None]
    parts.append(sheet('inside', u * half * 0.96 * (1 - v), v * tall * 0.95, np.full_like(u, front - 0.10), glow, painted('inside', glow=True)))
    parts.append(taper([(0, tall + 0.012, front + 0.07), (0, tall + 0.012, back - 0.03)], [0.015, 0.015], pole))
    for end in (front + 0.05, back):
        parts.append(taper([(-0.07, tall + 0.09, end), (0.03, tall - 0.06, end)], [0.013, 0.013], pole))
        parts.append(taper([(0.07, tall + 0.09, end), (-0.03, tall - 0.06, end)], [0.013, 0.013], pole))
    parts.append(taper([(0, tall, front + 0.06), (-half * 1.42, 0, front + 0.10)], [0.0055, 0.0055], rope, 2))
    spin = Matrix.Translation((x, SURFACE - 0.03, z)) @ Matrix.Rotation(math.radians(turn), 4, 'Y')
    for obj in parts:
        obj.matrix_world = spin @ obj.matrix_world
    lamp((x - 0.05, SURFACE + 0.13, z + 0.74), 2.2, (1.0, 0.60, 0.26), 0.06)
    halo((x + 0.02, SURFACE + 0.14, z + 0.70), 0.42, srgb('#ff9d3c'), 0.28)


def lattice(x, z, base, top, tall, steps, mat, radius=0.012, depth=0.8):
    """A four-legged braced tower."""
    foot = SURFACE - 0.03

    def leg(i, t):
        half = (base + (top - base) * t) / 2
        return Vector((x + half * (1 if i in (1, 2) else -1), foot + tall * t, z + depth * half * (1 if i < 2 else -1)))
    for i in range(4):
        taper([tuple(leg(i, 0)), tuple(leg(i, 1))], [radius * 1.5, radius * 1.15], mat, 3)
    for step in range(steps):
        a, b = step / steps, (step + 1) / steps
        for i in range(4):
            j = (i + 1) % 4
            taper([tuple(leg(i, a)), tuple(leg(j, b))], [radius * 0.75] * 2, mat, 2)
            taper([tuple(leg(j, a)), tuple(leg(i, b))], [radius * 0.75] * 2, mat, 2)
            taper([tuple(leg(i, b)), tuple(leg(j, b))], [radius] * 2, mat, 2)
    return foot + tall


def rig(x, z=-0.35):
    timber, iron = stuff('wood', color=srgb('#8a5a35')), stuff('iron')
    top = lattice(x, z, 0.62, 0.17, 1.02, 4, timber, 0.0135)
    box((0.26, 0.05, 0.22), (x, top + 0.01, z), mat=timber, bevel=0.01)
    ring(0.062, 0.013, (x, top + 0.075, z), (0, 0, 1), iron)
    taper([(x, top + 0.05, z), (x, SURFACE - 0.02, z)], [0.010, 0.010], iron, 3)
    cylinder(0.045, 0.16, (x, SURFACE + 0.24, z), (0, 1, 0), stuff('enamel'), 0.01, 24)
    box((0.86, 0.045, 0.40), (x, SURFACE + 0.06, z), mat=timber, bevel=0.008)
    lantern(x - 0.40, SURFACE + 0.30, z + 0.30, 3.4, 0.46)
    taper([(x - 0.40, SURFACE - 0.02, z + 0.28), (x - 0.40, SURFACE + 0.43, z + 0.28), (x - 0.36, SURFACE + 0.45, z + 0.28)], [0.010] * 3, timber, 3)


def windpump(x, z=-0.45):
    steel, red = stuff('steel'), stuff('enamel', color=srgb('#b4472f'))
    top = lattice(x, z, 0.44, 0.10, 0.80, 4, steel, 0.010)
    hub = Vector((x, top + 0.03, z + 0.16))
    for i in range(14):
        angle = 2 * math.pi * i / 14
        way = Vector((math.cos(angle), math.sin(angle), 0))
        blade = box((0.155, 0.052, 0.006), hub + way * 0.155, mat=steel if i % 2 else red, bevel=0.002)
        blade.rotation_euler = (0.45, 0, angle)
        blade.rotation_mode = 'XYZ'
        blade.matrix_world = Matrix.Translation(hub + way * 0.155) @ Matrix.Rotation(angle, 4, 'Z') @ Matrix.Rotation(0.55, 4, 'X')
    ring(0.232, 0.006, hub, (0, 0, 1), steel)
    ring(0.105, 0.005, hub, (0, 0, 1), steel)
    ball(0.034, hub + Vector((0, 0, 0.02)), stuff('brass'))
    box((0.20, 0.10, 0.008), (x + 0.24, top + 0.03, z - 0.05), mat=red, bevel=0.003)


def crate(x, size, z=0.0, turn=0.2, y=None):
    timber = stuff('wood', color=srgb('#9a6a3e'))
    y = SURFACE - 0.03 + size / 2 if y is None else y
    for obj in [box((size, size, size), (0, 0, 0), mat=timber, bevel=0.008)] + [
            box((size * 1.05, size * 0.16, size * 1.05), (0, k * size * 0.43, 0), mat=timber, bevel=0.005) for k in (-1, 1)]:
        obj.matrix_world = Matrix.Translation((x, y, z)) @ Matrix.Rotation(turn, 4, 'Y') @ obj.matrix_world


def barrel(x, tall, z=0.0):
    timber, iron = stuff('wood', color=srgb('#7c4d2c')), stuff('iron')
    profile = [(0.36 + 0.09 * math.sin(math.pi * i / 10), i / 10) for i in range(11)]
    surface('barrel', np.linspace(0, 2 * np.pi, 40), np.linspace(0, 1, 11),
            lambda u, v: (x + np.interp(v, [p[1] for p in profile], [p[0] for p in profile]) * tall * np.cos(u), SURFACE - 0.03 + v * tall,
                          z + np.interp(v, [p[1] for p in profile], [p[0] for p in profile]) * tall * np.sin(u)), timber)
    for at in (0.2, 0.8):
        ring(tall * 0.425, tall * 0.022, (x, SURFACE - 0.03 + at * tall, z), (0, 1, 0), iron)


def spare_pipes(x, z=0.05):
    copper = stuff('copper')
    for dx, dy in ((-0.13, 0.05), (0, 0.05), (0.13, 0.05), (-0.065, 0.155), (0.065, 0.155)):
        cylinder(0.060, 0.55, (x + dx, SURFACE - 0.02 + dy, z), (0, 0, 1), copper, 0.008, 32)
        cylinder(0.041, 0.56, (x + dx, SURFACE - 0.02 + dy, z + 0.004), (0, 0, 1), stuff('dark'), 0.0, 32)


def above_ground():
    rng = shuffled(12)
    sky()
    mesas(81, 0.34, 0.68, 8, '#5b4274', '#704a72', -2.7, 0.85)
    mesas(91, 0.20, 0.44, 9, '#49315c', '#5a3c62', -2.0, 0.55)
    dunes()
    # Left of the tank: the camp, still visible on a phone. Right of it stays open for the game's caption.
    tent(-3.02)
    lantern(-2.30, SURFACE + 0.34, 0.16, 3.6, 0.50)
    taper([(-2.24, SURFACE - 0.03, 0.12), (-2.24, SURFACE + 0.47, 0.12), (-2.30, SURFACE + 0.475, 0.14)], [0.011] * 3, stuff('wood'), 3)
    crate(-2.02, 0.17, 0.10, 0.5)
    scrub(-1.58, 0.17, rng, 0.05)
    scrub(-3.86, 0.20, rng, 0.05)
    windpump(-5.35)
    tent(-6.45, 0.80, 0.46, -0.35, -28)
    barrel(-4.72, 0.22, 0.05)
    barrel(-4.50, 0.19, 0.16)
    crate(-7.35, 0.26, -0.1, 0.35)
    crate(-7.30, 0.17, -0.1, 0.9, SURFACE + 0.31)
    cactus(-7.75, 0.66)
    cactus(-4.22, 0.42, -0.1, ((-1, 0.40, 0.27),))
    scrub(-5.9, 0.16, rng)
    scrub(1.62, 0.13, rng, 0.05)
    scrub(2.72, 0.15, rng, 0.05, '#8a7350')
    cactus(3.42, 0.50, -0.10, ((1, 0.46, 0.26), (-1, 0.36, 0.22)))
    rig(5.30)
    spare_pipes(4.42)
    crate(6.05, 0.22, 0.0, -0.4)
    barrel(6.32, 0.20, 0.10)
    scrub(6.75, 0.21, rng, 0.05)
    cactus(7.35, 0.74, -0.1)
    for x, size, tone in ((-7.05, 0.13, '#b09a62'), (-5.62, 0.12, '#93a06a'), (-4.98, 0.15, '#b09a62'), (-1.42, 0.12, '#b09a62'), (1.36, 0.10, '#93a06a'), (2.30, 0.12, '#b09a62'), (3.72, 0.14, '#93a06a'), (4.02, 0.12, '#b09a62'), (5.86, 0.13, '#93a06a')):
        scrub(x, size, rng, 0.06, tone)
    scrub(7.9, 0.15, rng)
    for x, radius in ((-3.62, 0.07), (-1.72, 0.05), (2.02, 0.055), (3.06, 0.075), (3.18, 0.045), (4.92, 0.06), (-5.0, 0.055), (7.05, 0.08), (-6.98, 0.07)):
        rock(radius, (x, SURFACE + radius * 0.25, 0.10), stuff('stone', color=srgb('#8c7264')), seed=int(x * 10), squash=(1.2, 0.8, 0.9))


# ---------- Buried things ----------
def boulder(x, y, radius, seed, tone, sunk=0.45, squash=(1.0, 0.82, 0.72)):
    """Split by flat faces and worn at the edges, resting part-way into the ground."""
    from mathutils import noise
    rng = shuffled(seed * 101)
    stone = stuff('stone', color=srgb(tone, 0.72), vary=0.24, grain=5 / max(radius, 0.12) * 0.3, bump=0.8, bump_scale=5 / max(radius, 0.12), dirt=srgb('#231814'), dirt_amount=0.85)
    faces = []
    for _ in range(17):
        normal = Vector((rng.gauss(0, 1), rng.gauss(0, 1), rng.gauss(0.25, 1))).normalized()
        faces.append((normal, rng.uniform(0.70, 1.0)))
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=5 if radius > 0.2 else 4, radius=1, location=(0, 0, 0))
    obj = bpy.context.object
    offset = Vector((seed * 7.3, seed * 3.1, seed * 5.7))
    sharp = 20.0
    for vertex in obj.data.vertices:
        way = vertex.co.normalized()
        total = math.exp(-sharp * 1.18)
        for normal, far in faces:
            towards = way.dot(normal)
            if towards > 0.08:
                total += math.exp(-sharp * far / towards)
        reach = -math.log(total) / sharp
        vertex.co = way * reach * (1 + 0.055 * noise.fractal(way * 2.6 + offset, 1.0, 2.0, 5))
    obj.scale = tuple(radius * k for k in squash)
    obj.rotation_euler = (0, 0, seed * 1.7)
    obj.location = (x, y, soil(x, y) + radius * squash[2] * (0.62 - sunk))
    return dress(obj, stone)


def ammonite(x, y, radius, lift=0.0, turn=0.4):
    z = soil(x, y) + lift * radius / 0.62
    shell = stuff('stone', color=srgb('#ae9270'), rough=0.65, vary=0.2, grain=7, bump=0.35, bump_scale=30, dirt=srgb('#4a2c1c'), dirt_amount=0.9)
    turns = 3.1
    growth = math.log(8.5) / (2 * math.pi * turns)

    def make(u, v):
        far = radius * np.exp(growth * (u - 2 * np.pi * turns))
        thick = far * 0.30 * (1 + 0.055 * np.cos(u * 23) + 0.02 * np.sin(u * 5))
        reach = far * 0.72 + thick * np.cos(v)
        return x + reach * np.cos(-u + turn), y + reach * np.sin(-u + turn), z + thick * 0.85 * np.sin(v)
    surface('ammonite', np.linspace(0, 2 * np.pi * turns, 900), np.linspace(0, 2 * np.pi, 26), make, shell)


def bone(a, b, radius, mat):
    a, b = Vector(a), Vector(b)
    way = (b - a).normalized()
    across = Vector((-way.y, way.x, 0))
    middle = [a.lerp(b, t) + across * radius * 0.35 * math.sin(math.pi * t) for t in (0, 0.12, 0.3, 0.5, 0.7, 0.88, 1)]
    taper([tuple(p) for p in middle], [radius * k for k in (1.15, 0.92, 0.72, 0.66, 0.72, 0.92, 1.15)], mat)
    for end in (a, b):
        for k in (-1, 1):
            ball(radius * 1.05, end + across * radius * 0.75 * k, mat, (1, 1, 0.9), 24)


def skeleton(x, y, scale):
    """A small long-tailed dinosaur curled up in the stony layer."""
    mat = stuff('stone', color=srgb('#e0cba4'), rough=0.7, vary=0.12, grain=8, bump=0.25, bump_scale=40, dirt=srgb('#4d3322'), dirt_amount=0.85)
    level = max(soil(x + dx * scale, y + dy * scale) for dx, dy in ((0, 0), (-0.8, 0.4), (0.8, 0), (0.4, -0.4), (1.0, -0.6))) - 0.035

    def at(px, py, pz=0.06):
        return Vector((x + px * scale, y + py * scale, level + pz * scale))
    keys = [(-1.02, 0.52), (-0.88, 0.62), (-0.66, 0.60), (-0.42, 0.44), (-0.12, 0.34), (0.22, 0.34), (0.55, 0.26), (0.86, 0.06), (1.10, -0.20), (1.20, -0.50), (1.08, -0.76), (0.84, -0.88), (0.60, -0.86)]
    spine = []
    for i in range(len(keys) - 1):
        p0, p1, p2, p3 = (Vector((*keys[max(0, min(len(keys) - 1, i + k))], 0)) for k in (-1, 0, 1, 2))
        for step in range(8):
            t = step / 8
            spine.append(0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3))
    along = 0.0
    last = None
    for i, point in enumerate(spine):
        t = i / (len(spine) - 1)
        size = 0.052 * (0.62 + 0.75 * math.exp(-((t - 0.40) / 0.20) ** 2)) * (1 if t < 0.55 else max(0.24, 1 - (t - 0.55) * 1.75))
        if last is not None:
            along += (point - last).length
        if last is None or along > size * 1.75:
            along = 0.0
            ball(size * scale, at(point.x, point.y, 0.07), mat, (1, 1.12, 0.9), 16)
            step = (spine[min(i + 1, len(spine) - 1)] - spine[max(i - 1, 0)]).normalized()
            up = Vector((-step.y, step.x, 0))
            if up.y < 0 and t < 0.7:
                up = -up
            tip = point + up * size * 1.9
            taper([tuple(at(point.x, point.y)), tuple(at(tip.x, tip.y))], [size * 0.5 * scale, size * 0.2 * scale], mat, 2)
        last = point
    for i in range(8):
        t = 0.23 + i * 0.030
        point = spine[int(t * (len(spine) - 1))]
        long = 0.36 * math.sin(math.pi * (i + 1.6) / 10.2)
        taper([tuple(at(*p)) for p in bow((point.x, point.y - 0.02, 0.06), (point.x - 0.16, point.y - long * 0.55, 0.20), (point.x + 0.03, point.y - long * 1.12, 0.10), 10)],
              [0.021 * scale * k for k in (1.1,) + (1,) * 8 + (0.8, 0.4)], mat, 3)
    # Skull, pointing left.
    head = spine[0]
    ball(0.115 * scale, at(head.x - 0.02, head.y - 0.02, 0.09), mat, (1.15, 0.92, 0.7), 32)
    ball(0.085 * scale, at(head.x - 0.17, head.y - 0.07, 0.08), mat, (1.45, 0.62, 0.6), 32)
    ball(0.060 * scale, at(head.x - 0.14, head.y - 0.128, 0.05), mat, (1.80, 0.36, 0.6), 24)
    ball(0.036 * scale, at(head.x - 0.060, head.y + 0.010, 0.158), material('hollow', (0.012, 0.006, 0.005), rough=0.9), (1.15, 0.85, 0.7), 24)
    ball(0.013 * scale, at(head.x - 0.25, head.y - 0.045, 0.135), stuff('dark'), segments=12)
    # Hips, shoulder and legs.
    for joint, knee, foot, thick in (((0.36, 0.28), (0.22, -0.16), (0.48, -0.48), 0.036), ((0.42, 0.22), (0.44, -0.24), (0.72, -0.44), 0.032), ((-0.26, 0.22), (-0.44, -0.04), (-0.62, -0.18), 0.022)):
        bone(at(*joint), at(*knee), thick * scale, mat)
        bone(at(*knee), at(*foot), thick * 0.78 * scale, mat)
        for k in (-1, 0, 1):
            taper([tuple(at(*foot)), tuple(at(foot[0] + 0.11 * (1 if joint[0] > 0 else -1), foot[1] - 0.03 + k * 0.05))], [thick * 0.5 * scale, thick * 0.12 * scale], mat, 2)
    ball(0.095 * scale, at(0.38, 0.27, 0.05), mat, (1.3, 0.9, 0.6), 24)


def boot(x, y, size, turn):
    leather = stuff('wood', color=srgb('#6f4630'), rough=0.6, vary=0.2, grain=5, bump=0.3, bump_scale=14, dirt=srgb('#20120c'), dirt_amount=0.8)
    sole, brass = stuff('dark'), stuff('brass')
    parts = []

    def shell(u, v):
        # v runs up the boot: round the foot first, then the shaft.
        rise = np.interp(v, [0, 0.10, 0.28, 0.42, 0.55, 0.80, 1.0], [0.0, 0.10, 0.24, 0.36, 0.50, 0.80, 1.02])
        front = np.interp(v, [0, 0.10, 0.28, 0.42, 0.55, 0.80, 1.0], [0.62, 0.66, 0.60, 0.34, 0.20, 0.21, 0.25])
        back = np.interp(v, [0, 0.10, 0.28, 0.42, 0.55, 0.80, 1.0], [0.22, 0.25, 0.23, 0.21, 0.20, 0.22, 0.26])
        depth = np.interp(v, [0, 0.10, 0.28, 0.42, 0.55, 0.80, 1.0], [0.20, 0.22, 0.21, 0.19, 0.17, 0.19, 0.22])
        c, s = np.cos(u), np.sin(u)
        fold = 0.02 * np.sin(v * 34 + 2 * c) * smooth(0.45, 0.6, v)
        return np.where(c > 0, front, back) * c * (1 + fold), rise, depth * s * (1 + fold)
    parts.append(surface('boot', np.linspace(0, 2 * np.pi, 60), np.linspace(0, 1, 60), shell, leather))
    parts.append(surface('sole', np.linspace(0, 2 * np.pi, 60), np.linspace(-1, 1, 8), lambda u, v: (
        np.where(np.cos(u) > 0, 0.68, 0.27) * np.cos(u) * np.sqrt(np.clip(1.02 - v ** 4, 0, 1)), v * 0.045 - 0.02, 0.24 * np.sin(u) * np.sqrt(np.clip(1.02 - v ** 4, 0, 1))), sole))
    parts.append(box((0.24, 0.10, 0.34), (-0.13, -0.09, 0), mat=sole, bevel=0.02))
    parts.append(ring(0.235, 0.03, (0, 1.0, 0), (0, 1, 0), leather))
    for i in range(4):
        parts.append(taper([(0.20 + (0.15 - i * 0.035 if i < 3 else 0), 0.40 + i * 0.13, 0.13), (0.23 + (0.15 - i * 0.035 if i < 3 else 0), 0.43 + i * 0.13, -0.02)], [0.014, 0.014], brass, 2))
    place = Matrix.Translation((x, y, soil(x, y) + 0.07)) @ Matrix.Rotation(turn, 4, 'Z') @ Matrix.Rotation(-0.35, 4, 'Y') @ Matrix.Scale(size, 4)
    for obj in parts:
        obj.matrix_world = place @ obj.matrix_world


def jar(x, y, size, turn):
    clay = stuff('soil', color=srgb('#b5653c'), rough=0.6, vary=0.12, grain=5, bump=0.2, bump_scale=20, dirt=srgb('#2d160e'), dirt_amount=0.8)
    cream, gold = stuff('stone', color=srgb('#e4cfa2'), bump=0.1, vary=0.1), stuff('brass', color=(1.0, 0.70, 0.22))
    profile_v = [0, 0.05, 0.2, 0.42, 0.62, 0.76, 0.84, 0.90, 0.95, 1.0, 0.985, 0.90]
    profile_r = [0.10, 0.16, 0.29, 0.36, 0.31, 0.20, 0.135, 0.125, 0.15, 0.185, 0.150, 0.09]
    parts = [surface('jar', np.linspace(0, 2 * np.pi, 72), np.linspace(0, 11, 90), lambda u, v: (
        np.interp(v, range(12), profile_r) * np.cos(u), np.interp(v, range(12), profile_v), np.interp(v, range(12), profile_r) * np.sin(u)), clay)]
    for at, r in ((0.36, 0.352), (0.50, 0.350)):
        parts.append(ring(r, 0.012, (0, at, 0), (0, 1, 0), cream))
    for i in range(16):
        a = 2 * math.pi * i / 16
        parts.append(ball(0.028, (0.355 * math.cos(a), 0.43, 0.355 * math.sin(a)), cream, segments=12))
    for way in (-1, 1):
        parts.append(taper(bow((way * 0.13, 0.86, 0), (way * 0.42, 0.92, 0), (way * 0.30, 0.60, 0), 12), [0.030] * 13, clay))
    place = Matrix.Translation((x, y, soil(x, y) + 0.02)) @ Matrix.Rotation(turn, 4, 'Z') @ Matrix.Rotation(0.35, 4, 'X') @ Matrix.Scale(size, 4)
    for obj in parts:
        obj.matrix_world = place @ obj.matrix_world
    mouth = place @ Vector((0, 1.06, 0))
    rng = shuffled(3)
    for i in range(13):
        angle, far = turn + math.pi / 2 + rng.uniform(-1.1, 1.1), size * rng.uniform(0.0, 0.46)
        px, py = mouth.x + math.cos(angle) * far, mouth.y + math.sin(angle) * far - 0.02
        coin = cylinder(0.050 * size / 0.6, 0.014, (px, py, soil(px, py) + 0.03 + 0.018 * (i % 3)),
                        (rng.uniform(-0.6, 0.6), rng.uniform(-0.6, 0.6), 1), gold, 0.003, 32)
        coin.name = 'coin'


def pickaxe(x, y, size, turn):
    handle, iron = stuff('wood', color=srgb('#8c5e37')), stuff('steel', color=(0.42, 0.44, 0.48))
    parts = [taper([(0, -0.62, 0), (0.01, -0.2, 0), (0, 0.42, 0)], [0.036, 0.030, 0.036], handle)]
    parts.append(taper(bow((-0.50, 0.22, 0), (0, 0.56, 0), (0.50, 0.22, 0), 20), [0.012 + 0.040 * math.sin(math.pi * i / 20) ** 0.8 for i in range(21)], iron))
    parts.append(box((0.12, 0.13, 0.12), (0, 0.385, 0), mat=iron, bevel=0.02))
    place = Matrix.Translation((x, y, soil(x, y) + 0.05)) @ Matrix.Rotation(turn, 4, 'Z') @ Matrix.Scale(size, 4)
    for obj in parts:
        obj.matrix_world = place @ obj.matrix_world


def gem_material(colour, glow=0.55):
    mat = material('gem', srgb(colour), rough=0.10, coat=1.0, glow=glow, vary=0.25, grain=5)
    mat.node_tree.nodes['Principled BSDF'].inputs['Transmission Weight'].default_value = 0.25
    return mat


def crystals(x, y, size, facing, colour, seed, count=6, glow=0.16, power=0.0, z=None, spread=0.95):
    """Six-sided points growing out of the rock."""
    rng = shuffled(seed)
    mats = [gem_material(colour, glow * k) for k in (0.7, 1.0, 1.5)]
    base = soil(x, y) - 0.02 if z is None else z
    for i in range(count):
        lean = (i / max(1, count - 1) - 0.5) * 2 * spread + rng.uniform(-0.12, 0.12)
        long = size * (1.12 - 0.52 * abs(lean) / spread) * rng.uniform(0.66, 1.08)
        thick = size * rng.uniform(0.075, 0.140)
        way = Vector((math.cos(facing + lean), math.sin(facing + lean), rng.uniform(0.18, 0.62))).normalized()
        rows = [[(thick * wide * math.cos(math.pi * k / 3), thick * wide * math.sin(math.pi * k / 3), long * along) for k in range(6)]
                for along, wide in ((0, 0.72), (0.70, 1.0), (1.0, 0.02))]
        mesh = bpy.data.meshes.new('crystal')
        mesh.from_pydata([p for row in rows for p in row], [], [(r * 6 + k, r * 6 + (k + 1) % 6, r * 6 + 6 + (k + 1) % 6, r * 6 + 6 + k) for r in range(2) for k in range(6)] + [tuple(range(12, 18))])
        obj = bpy.data.objects.new('crystal', mesh)
        bpy.context.collection.objects.link(obj)
        across = Vector((-math.sin(facing), math.cos(facing), 0))
        obj.location = Vector((x, y, base)) + across * lean * size * 0.20
        aim(dress(obj, mats[rng.randrange(3)], smooth=False, bevel=thick * 0.08, segments=2), way)
    if power:
        lamp((x + math.cos(facing) * size * 0.5, y + math.sin(facing) * size * 0.5, base + 0.40), power, srgb(colour), 0.12)


def roots(x, spread, depth, rng, thick=0.034):
    bark = stuff('wood', color=srgb('#a5825c'), rough=0.85, vary=0.25, bump=0.3, dirt=srgb('#3a2417'))

    def grow(start, angle, length, radius, generation):
        points, position = [start], Vector(start)
        for _ in range(9):
            angle += rng.uniform(-0.34, 0.34)
            angle += (-math.pi / 2 - angle) * 0.10
            position = position + Vector((math.cos(angle), math.sin(angle), 0)) * (length / 9)
            position.z = soil(position.x, position.y) + radius * 0.35
            points.append(tuple(position))
            if generation < 2 and rng.random() < 0.34:
                grow(tuple(position), angle + rng.choice((-1, 1)) * rng.uniform(0.5, 0.9), length * rng.uniform(0.35, 0.55), radius * 0.55, generation + 1)
        taper(points, [radius * (1 - 0.86 * i / 9) for i in range(10)], bark, 3)
    for k in range(3):
        grow((x + rng.uniform(-0.04, 0.04), SURFACE - 0.06, soil(x, SURFACE - 0.06)), -math.pi / 2 + (k - 1) * spread, depth * rng.uniform(0.7, 1.0), thick, 0)


def buried():
    rng = shuffled(33)
    for spec in BOULDERS:
        boulder(*spec)
    for x, spread, depth in ((-7.7, 0.55, 1.35), (-6.6, 0.4, 0.8), (-4.22, 0.5, 1.15), (4.05, 0.5, 0.9), (7.35, 0.55, 1.45), (6.75, 0.4, 0.8)):
        roots(x, spread, depth, rng)
    for x, spread, depth in ((-3.5, 0.10, 0.75), (-1.5, 0.10, 0.50), (2.5, 0.08, 0.55), (3.5, 0.12, 0.80)):
        roots(x, spread, depth, rng, 0.017)
    # Left side.
    ammonite(-5.35, 0.34, 0.60)
    pickaxe(-4.70, 1.02, 0.74, 0.80)
    jar(-5.92, -1.78, 0.84, 0.62)
    crystals(-7.02, -2.95, 0.88, 1.35, '#7a45f0', 4, 9, power=16.0)
    crystals(-4.60, -3.15, 0.66, 1.75, '#12a5bd', 7, 7, power=11.0)
    # Right side.
    boot(6.12, 1.22, 0.70, -0.35)
    skeleton(5.72, -0.55, 1.22)
    crystals(5.55, -3.02, 0.90, 1.80, '#d92f86', 9, 9, power=13.0)
    crystals(7.25, -3.05, 0.72, 1.4, '#7a45f0', 10, 7, power=12.0)
    # Half hidden between plots.
    crystals(-2.5, -2.53, 0.20, 1.2, '#12a5bd', 41, 5, 0.4, 0.12)
    crystals(1.5, -2.53, 0.18, 1.9, '#7a45f0', 42, 5, 0.4, 0.10)
    crystals(3.50, -1.54, 0.21, 1.8, '#d92f86', 43, 5, 0.35, 0.12)
    crystals(-0.5, -3.53, 0.18, 1.5, '#12a5bd', 44, 5, 0.4, 0.10)
    ammonite(-1.5, 0.5, 0.150, 0.08, 1.2)
    pale = stuff('stone', color=srgb('#d9c39c'), bump=0.2, vary=0.1, dirt=srgb('#4d3322'))
    bone((2.36, 1.55, soil(2.36, 1.52) + 0.02), (2.66, 1.44, soil(2.66, 1.5) + 0.02), 0.026, pale)


def ground():
    reset()
    scene = bpy.context.scene
    scene.render.film_transparent = False
    world = bpy.data.worlds.new('night')
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.36, 0.37, 0.58, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.52
    light('SUN', (-3.2, 3.4, 4.2), 3.6, (1.0, 0.87, 0.70), 0.16)
    light('SUN', (4.2, -3.6, 3.0), 0.55, (0.50, 0.68, 1.0), 0.6)
    light('AREA', (-1.6, 3.2, 5.2), 230, (1.0, 0.90, 0.76), 2.6, target=(0, 0.2, 0))
    earth()
    above_ground()
    buried()
    camera_top(WIDTH, HEIGHT, (0, MIDDLE), 128)
    scene.render.resolution_x, scene.render.resolution_y = 2048, 1114
    render('ground')


# ---------- Wells ----------
RIM = 0.345


def stones():
    """The same ring for all three wells, so the game can swap them."""
    rng = shuffled(21)
    tones = [stuff('stone', color=srgb(c), vary=0.18, grain=6, bump=0.55, bump_scale=16, dirt=srgb('#1d1518'), dirt_amount=0.85) for c in ('#9b8b80', '#85766d', '#ab9a89', '#776a66')]
    clouds = bpy.data.textures.new('clouds', 'CLOUDS')
    clouds.noise_scale = 0.11
    count = 13
    angle = 0.2
    widths = [rng.uniform(0.8, 1.2) for _ in range(count)]
    for i, width in enumerate(widths):
        span = 2 * math.pi * width / sum(widths)
        a0, a1 = angle + 0.030, angle + span - 0.030
        angle += span
        inner, outer = RIM + rng.uniform(-0.008, 0.012), 0.505 + rng.uniform(-0.03, 0.028)
        front = 0.085 + rng.uniform(-0.025, 0.025)
        points = [(r * math.cos(a), r * math.sin(a), z) for z in (-0.22, front) for r in (inner, outer) for a in (a0, (a0 + a1) / 2, a1)]
        faces = [(0, 1, 4, 3), (1, 2, 5, 4), (6, 9, 10, 7), (7, 10, 11, 8), (0, 6, 7, 1), (1, 7, 8, 2), (3, 4, 10, 9), (4, 5, 11, 10), (0, 3, 9, 6), (2, 8, 11, 5)]
        mesh = bpy.data.meshes.new('stone')
        mesh.from_pydata(points, [], faces)
        mesh.validate()
        obj = bpy.data.objects.new('stone', mesh)
        bpy.context.collection.objects.link(obj)
        bevel = obj.modifiers.new('bevel', 'BEVEL')
        bevel.width, bevel.segments, bevel.limit_method = 0.030, 4, 'ANGLE'
        finer = obj.modifiers.new('finer', 'SUBSURF')
        finer.subdivision_type, finer.levels, finer.render_levels = 'SIMPLE', 3, 3
        lumps = obj.modifiers.new('lumps', 'DISPLACE')
        lumps.texture, lumps.strength, lumps.texture_coords = clouds, 0.045, 'GLOBAL'
        dress(obj, tones[rng.randrange(4)])
        for polygon in mesh.polygons:
            polygon.use_smooth = True
    # Mortar and packed earth between and around the stones.
    earth_mat = stuff('soil', color=srgb('#3a2a2c'), vary=0.3, bump=1.0, bump_scale=22, dirt=srgb('#150d10'))
    surface('packing', np.linspace(0, 2 * np.pi, 160), np.linspace(0, np.pi, 24), lambda u, v: (
        (0.432 + 0.105 * (1 + 0.10 * np.sin(u * 7) + 0.07 * np.sin(u * 13 + 1)) * np.cos(v)) * np.cos(u),
        (0.432 + 0.105 * (1 + 0.10 * np.sin(u * 7) + 0.07 * np.sin(u * 13 + 1)) * np.cos(v)) * np.sin(u),
        -0.10 + 0.135 * np.sin(v)), earth_mat)
    for i in range(17):
        a = rng.choice((0.6, 2.4, 3.9, 5.2)) + rng.uniform(-0.42, 0.42)
        far = 0.540 + rng.uniform(-0.015, 0.045)
        rock(rng.choice((0.012, 0.018, 0.022, 0.040)), (far * math.cos(a), far * math.sin(a), -0.045), stuff('stone', color=srgb('#463a3d')), seed=i, squash=(1, 0.85, 0.8))
    # Shaft wall going back into the dark.
    surface('shaft', np.linspace(0, 2 * np.pi, 96), np.linspace(0.02, -0.75, 20), lambda u, v: (
        (RIM + 0.012 * np.sin(u * 9 + v * 30)) * np.cos(u), (RIM + 0.012 * np.sin(u * 9 + v * 30)) * np.sin(u), v), stuff('stone', color=srgb('#54484a'), dirt=srgb('#100b0d')))
    cylinder(RIM + 0.03, 0.02, (0, 0, -0.74), mat=stuff('dark'), bevel=0)


def seat_shadow():
    """Shadow on the soil around the ring only; the shaft itself must stay open."""
    angles = np.linspace(0, 2 * np.pi, 97)
    obj = surface('seat', angles, np.linspace(0.47, 2.0, 3), lambda u, v: (v * np.cos(u), v * np.sin(u), np.full_like(u, -0.055)), material('seat', (0.5, 0.5, 0.5)))
    obj.is_shadow_catcher = True


def plank(y, long, wide, turn, seed, mark):
    """One weathered board, with whatever part of the painted sign crosses it."""
    nx, ny = 260, 60
    u, v = np.meshgrid(np.linspace(-0.5, 0.5, nx), np.linspace(-0.5, 0.5, ny))
    ragged = 0.012 * fbm(v * 9, v * 0 + seed, seed, 2)
    lx, ly = u * long + np.sign(u) * ragged * smooth(0.40, 0.5, np.abs(u)), v * wide * (1 + 0.05 * fbm(u * 4, u * 0, seed + 3, 2))
    x, wy = lx * math.cos(turn) - ly * math.sin(turn), y + lx * math.sin(turn) + ly * math.cos(turn)
    grain = fbm(lx * 3, ly * 42 + 0.6 * fbm(lx * 4, ly * 6, seed + 1, 2), seed + 2, 4)
    split = np.exp(-((ly - wide * 0.16 * math.sin(seed) - 0.010 * fbm(lx * 7, lx * 0, seed + 5, 2)) / 0.0045) ** 2) * smooth(0.02, 0.22, np.abs(lx) - 0.10)
    edge = np.minimum(smooth(0.5, 0.40, np.abs(v)), smooth(0.5, 0.465, np.abs(u)))
    z = 0.158 + 0.016 * grain + 0.055 * (edge ** 0.5 - 1) - 0.030 * split
    colour = mix(np.array(srgb('#4a2e1d')), np.array(srgb('#93683f')), np.clip(0.52 + 1.0 * grain + 0.10 * math.sin(seed * 2.7), 0, 1))
    colour = colour * (0.45 + 0.55 * edge)[..., None] * (1 - 0.65 * split)[..., None]
    worn = smooth(-0.62, -0.30, fbm(x * 13, wy * 13, 77, 3) + 0.35 * grain)
    paint = smooth(0.057, 0.046, mark(x, wy)) * worn * (1 - 0.9 * split) * smooth(0.0, 0.35, edge)
    colour = mix(colour, np.array(srgb('#fff0c9')), paint)
    sheet('plank', x, wy, z + 0.004 * paint, colour, painted('plank', 0.68))
    return x, wy


def question_mark(x, y):
    hook = [(0.135 * math.cos(math.radians(a)), 0.105 + 0.125 * math.sin(math.radians(a))) for a in range(172, -46, -8)]
    hook += [(0.045, -0.015), (0.012, -0.050), (0.0, -0.095)]
    return np.minimum(polyline_distance(x, y, hook), np.hypot(x, y + 0.205) - 0.010)


def skull(x, y, size, turn):
    """A cow skull resting on the mud."""
    pale = material('bone', srgb('#efe2c4'), rough=0.55, vary=0.10, grain=6, bump=0.2, bump_scale=30, dirt=srgb('#6b4a2e'), dirt_amount=0.75)
    horn, dark = material('horn', srgb('#a88a63'), rough=0.4, vary=0.25, grain=5, dirt=srgb('#3a2417')), stuff('dark')
    parts = [ball(0.30, (0, 0.10, 0.06), pale, (1.0, 0.80, 0.62)), ball(0.205, (0, -0.20, 0.09), pale, (0.92, 1.45, 0.66)), ball(0.150, (0, -0.46, 0.08), pale, (1.10, 0.72, 0.62))]
    hollow = material('hollow', (0.012, 0.006, 0.005), rough=0.9)
    for way in (-1, 1):
        socket = ball(0.088, (way * 0.190, 0.030, 0.178), hollow, (0.80, 1.22, 0.55), 32)
        socket.rotation_euler = (0, way * 0.55, way * 0.50)
        brow = ball(0.080, (way * 0.170, 0.135, 0.175), pale, (1.35, 0.50, 0.70), 32)
        brow.rotation_euler = (0, way * 0.4, -way * 0.42)
        parts += [socket, brow]
        nostril = ball(0.040, (way * 0.060, -0.47, 0.158), hollow, (0.62, 1.45, 0.55), 20)
        nostril.rotation_euler = (0, 0, way * 0.45)
        parts.append(nostril)
        parts.append(taper(bow((way * 0.22, 0.21, 0.05), (way * 0.66, 0.14, 0.05), (way * 0.72, 0.58, 0.14), 14), [0.094 * (1 - 0.92 * (i / 14) ** 1.3) for i in range(15)], horn))
    place = Matrix.Translation((x, y, 0.0)) @ Matrix.Rotation(turn, 4, 'Z') @ Matrix.Scale(size, 4)
    for obj in parts:
        obj.matrix_world = place @ obj.matrix_world


def well(state):
    reset()
    studio()
    stones()
    seat_shadow()
    if state == 'closed':
        for y, long, wide, turn, seed in ((0.262, 0.70, 0.158, 0.035, 3), (0.092, 0.92, 0.166, -0.030, 5), (-0.082, 0.95, 0.160, 0.028, 8), (-0.252, 0.72, 0.160, -0.045, 12)):
            plank(y, long, wide, turn, seed, question_mark)
            for way in (-1, 1):
                for k in (-0.035, 0.035):
                    ball(0.0145, (way * (long / 2 - 0.055), y + k + way * turn * long / 2, 0.170), stuff('iron'), (1, 1, 0.6), 16)
    elif state == 'dry':
        r, a = np.meshgrid(np.linspace(0, RIM + 0.02, 130), np.linspace(0, 2 * np.pi, 420))
        x, y = r * np.cos(a), r * np.sin(a)
        f1, f2, tone, tilt, dx, dy = cells(x * 8.2 + 0.25 * fbm(x * 6, y * 6, 5, 2), y * 8.2, 6)
        gap = smooth(0.02, 0.15, f2 - f1)
        z = -0.125 + 0.050 * gap + 0.030 * smooth(0.55, 0.0, f2 - f1) * gap + 0.012 * tilt + 0.05 * (r / RIM) ** 2
        colour = mix(np.array(srgb('#24140e')), mix(np.array(srgb('#a56f45')), np.array(srgb('#d6a574')), tone), gap)
        sheet('mud', x, y, z, colour * (0.90 + 0.25 * fbm(x * 20, y * 20, 9, 3))[..., None], painted('mud', 0.95, 0.4, 60))
        lamp((-0.12, 0.16, 0.85), 5.0, (1.0, 0.84, 0.62), 0.25)
        skull(0.012, 0.030, 0.415, -0.16)
    else:
        water = painted('pool', 0.07, coat=1.0)
        shader = water.node_tree.nodes['Principled BSDF']
        paint = next(node for node in water.node_tree.nodes if node.type == 'ATTRIBUTE')
        water.node_tree.links.new(paint.outputs['Color'], shader.inputs['Emission Color'])
        shader.inputs['Emission Strength'].default_value = 0.50
        deep, bright, white = (np.array(srgb(code)) for code in ('#05506e', '#17b7d4', '#d9fdff'))

        def net(x, y, scale, seed):
            """The wandering bright lines that light makes through moving water."""
            f1, f2, *_ = cells(x * scale + 0.45 * fbm(x * 5, y * 5, seed, 2), y * scale + 0.45 * fbm(x * 5 + 9, y * 5, seed + 1, 2), seed + 2)
            return np.exp(-(f2 - f1) * 7.5)
        r, a = np.meshgrid(np.linspace(0, RIM + 0.02, 170), np.linspace(0, 2 * np.pi, 420))
        x, y = r * np.cos(a), r * np.sin(a)
        lines, swell = net(x, y, 6.4, 31), fbm(x * 6, y * 6, 41, 3)
        colour = mix(bright, deep, np.clip(smooth(0.10, RIM, np.hypot(x, y + 0.06)) * 0.95 + 0.22 * swell, 0, 1))
        colour = mix(colour, white, np.clip(0.62 * lines + 0.55 * smooth(0.15, 0.0, np.hypot(x, y + 0.10)), 0, 0.92))
        sheet('pool', x, y, -0.075 + 0.030 * swell + 0.014 * lines, np.clip(colour, 0, 1), water)
        # A sheet of water over the lower stones, streaked along the fall and frayed at its foot.
        u, v = np.meshgrid(np.linspace(-1, 1, 110), np.linspace(0, 1, 150))
        def along(values):
            """Smooth path through seven heights, from under the pool to the foot of the fall."""
            line = np.interp(np.linspace(0, 1, 150), [0, 0.22, 0.38, 0.52, 0.68, 0.84, 1.0], values)
            for _ in range(3):
                line = np.convolve(np.pad(line, 9, mode='edge'), np.ones(19) / 19, mode='valid')
            return np.repeat(line[:, None], 110, 1)
        fall = along([-0.10, -0.245, -0.340, -0.430, -0.510, -0.568, -0.622])
        rise = along([-0.190, -0.075, 0.110, 0.180, 0.165, 0.090, 0.010])
        half = along([0.255, 0.220, 0.168, 0.150, 0.158, 0.172, 0.192]) * (1 + 0.07 * fbm(v * 4, u * 0 + np.sign(u), 51, 2))
        streaks = fbm(u * 7, v * 1.4, 52, 3)
        fx, fz = 0.012 + u * half, rise + 0.040 * (1 - u ** 2) + 0.016 * streaks
        fy = fall - 0.030 * np.maximum(0, v - 0.55) * (1 + 3 * fbm(u * 5, u * 0, 53, 2))
        froth = smooth(0.70, 1.0, v + 0.18 * streaks) + 0.55 * smooth(0.10, 0.45, streaks) + 0.40 * np.exp(-((v - 0.44 + 0.10 * streaks) / 0.16) ** 2)
        shade = mix(mix(bright, deep, np.clip(0.55 * np.abs(u) ** 2 + 0.16 * smooth(0.45, 0.95, v), 0, 1)), white, np.clip(0.80 * froth, 0, 0.95))
        sheet('fall', fx, fy, fz, np.clip(shade, 0, 1), water)
        foam = material('foam', srgb('#e6fdff'), rough=0.22, coat=1.0, glow=0.26, glow_color=srgb('#a8f4ff'))
        rng = shuffled(17)
        for i in range(34):
            along = rng.gauss(0, 0.105)
            ball(rng.uniform(0.012, 0.030), (0.012 + along, -0.612 + rng.uniform(-0.022, 0.030) + 0.5 * along ** 2, rng.uniform(0.0, 0.06)), foam, (1, 0.85, 0.8), 18)
        for i in range(22):
            angle, far = rng.uniform(-2.75, -0.40), rng.uniform(0.40, 0.62)
            ball(rng.uniform(0.006, 0.0145), (far * math.cos(angle) * 0.72, far * math.sin(angle), rng.uniform(0.14, 0.30)), foam, segments=14)
        for i in range(9):
            angle, far = rng.uniform(0, 6.28), rng.uniform(0.05, 0.26)
            ball(rng.uniform(0.008, 0.017), (far * math.cos(angle), far * math.sin(angle) - 0.03, rng.uniform(0.0, 0.14)), foam, segments=14)
        for angle, size, colour_code, seed in ((196, 0.27, '#12a5bd', 2), (338, 0.30, '#7a45f0', 5), (58, 0.23, '#12a5bd', 8), (128, 0.20, '#7a45f0', 11)):
            a = math.radians(angle)
            crystals(0.468 * math.cos(a), 0.468 * math.sin(a), size, a + math.pi + 0.25, colour_code, seed, 6, 0.16, z=0.09, spread=0.75)
        lamp((0, 0.02, 0.44), 4.6, (0.25, 0.85, 1.0), 0.12)
        halo((0, 0, 0.52), 0.62, srgb('#38dcf2'), 0.12)
    camera_top(1.35)
    render(f'well-{state}')


# ---------- Tank ----------
WINDOW = (0.0, 0.055, 1.16, 0.50)  # centre x, centre y, width, height, in squares


def rounded(wide, tall, corner, steps=10):
    points = []
    for cx, cy, first in ((wide / 2 - corner, tall / 2 - corner, 0), (-wide / 2 + corner, tall / 2 - corner, 90), (-wide / 2 + corner, -tall / 2 + corner, 180), (wide / 2 - corner, -tall / 2 + corner, 270)):
        points += [(cx + corner * math.cos(math.radians(first + 90 * i / steps)), cy + corner * math.sin(math.radians(first + 90 * i / steps))) for i in range(steps + 1)]
    return points


def pane(points, z, bulge, mat, center):
    """A filled rounded shape that swells towards the viewer."""
    rings = 14
    verts, faces, count = [], [], len(points)
    for i in range(rings + 1):
        t = i / rings
        for px, py in points:
            verts.append((center[0] + px * t, center[1] + py * t, z + bulge * (1 - t ** 2.4)))
    for i in range(rings):
        for k in range(count):
            faces.append((i * count + k, i * count + (k + 1) % count, (i + 1) * count + (k + 1) % count, (i + 1) * count + k))
    mesh = bpy.data.meshes.new('pane')
    mesh.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new('pane', mesh)
    bpy.context.collection.objects.link(obj)
    return dress(obj, mat)


def tank():
    reset()
    studio()
    copper, brass, steel, iron = stuff('copper'), stuff('brass'), stuff('steel'), stuff('iron')
    low, high, wide, deep = -0.315, 0.405, 0.82, 0.42
    frame = stuff('steel', color=(0.20, 0.23, 0.28), rough=0.42)

    def wall(u, v):
        return wide * np.cos(u), low + v * (high - low), deep * np.sin(u)
    surface('body', np.linspace(0, 2 * np.pi, 160), np.linspace(0, 1, 30), wall, copper)
    surface('roof', np.linspace(0, 2 * np.pi, 160), np.linspace(0, np.pi / 2, 24), lambda u, v: ((wide + 0.015) * np.cos(v) * np.cos(u), high + 0.120 * np.sin(v) ** 0.9, (deep + 0.015) * np.cos(v) * np.sin(u)), steel)
    surface('belly', np.linspace(0, 2 * np.pi, 160), np.linspace(0, np.pi / 2, 16), lambda u, v: (wide * np.cos(v) * np.cos(u), low - 0.075 * np.sin(v), deep * np.cos(v) * np.sin(u)), steel)
    for y, thick in ((low + 0.012, 0.050), (high - 0.004, 0.044)):
        surface('hoop', np.linspace(0, 2 * np.pi, 160), np.linspace(0, 2 * np.pi, 20), lambda u, v, y=y, thick=thick: (
            (wide + 0.012 + 0.020 * np.cos(v)) * np.cos(u), y + thick * np.sin(v), (deep + 0.012 + 0.020 * np.cos(v)) * np.sin(u)), steel)
        for i in range(-9, 10):
            a = math.radians(90 + i * 9.2)
            ball(0.0165, ((wide + 0.036) * math.cos(a), y, (deep + 0.036) * math.sin(a)), brass, segments=16)
    for a in (38, 142):
        a = math.radians(a)
        strap = [(wide * 1.005 * math.cos(a), low + 0.02 + (high - low - 0.04) * i / 8, deep * 1.02 * math.sin(a)) for i in range(9)]
        tube(strap, 0.020, steel, resolution=6)
    # Hatch and vent.
    cylinder(0.150, 0.055, (0.0, high + 0.118, 0.02), (0, 1, 0), steel, 0.012)
    cylinder(0.105, 0.030, (0.0, high + 0.155, 0.02), (0, 1, 0), copper, 0.010)
    ball(0.028, (0.0, high + 0.182, 0.02), brass)
    tube([(-0.44, high + 0.08, 0.05), (-0.44, high + 0.155, 0.05)] + [(-0.49 + 0.05 * math.cos(math.radians(a)), high + 0.155 + 0.05 * math.sin(math.radians(a)), 0.05) for a in range(0, 181, 20)] + [(-0.54, high + 0.13, 0.05)], 0.019, brass, resolution=6)
    # Window: brass frame on a dark housing. Everything inside it is cut away except the shine.
    cx, cy, ww, wh = WINDOW
    front = deep + 0.055
    box((ww + 0.20, wh + 0.17, 0.32), (cx, cy, front - 0.17), mat=iron, bevel=0.07)
    outline = rounded(ww + 0.050, wh + 0.050, 0.115)
    tube([(cx + px, cy + py, front + 0.004) for px, py in outline], 0.034, brass, cyclic=True, resolution=10)
    tube([(cx + px, cy + py, front + 0.020) for px, py in rounded(ww + 0.004, wh + 0.004, 0.095)], 0.0115, copper, cyclic=True, resolution=6)
    for i in range(6):
        for way in (-1, 1):
            ball(0.0150, (cx + (i - 2.5) * 0.205, cy + way * (wh / 2 + 0.062), front + 0.002), steel, segments=16)
    inner = rounded(ww, wh, 0.095)
    hole = pane(inner, front + 0.012, 0.0, None, (cx, cy))
    hole.is_holdout = True
    streak = bpy.data.materials.new('streak')
    streak.use_nodes = True
    nodes, links = streak.node_tree.nodes, streak.node_tree.links
    nodes.remove(nodes['Principled BSDF'])
    clear, shine, blend = nodes.new('ShaderNodeBsdfTransparent'), nodes.new('ShaderNodeEmission'), nodes.new('ShaderNodeMixShader')
    blend.inputs['Fac'].default_value = 0.13
    links.new(clear.outputs['BSDF'], blend.inputs[1])
    links.new(shine.outputs['Emission'], blend.inputs[2])
    links.new(blend.outputs['Shader'], nodes['Material Output'].inputs['Surface'])
    for left, thick in ((-0.40, 0.085), (-0.265, 0.030)):
        lean, top, foot = 0.13, cy + wh / 2 - 0.045, cy - wh / 2 + 0.045
        mesh = bpy.data.meshes.new('streak')
        mesh.from_pydata([(cx + left, foot, front + 0.09), (cx + left + thick, foot, front + 0.09), (cx + left + thick + lean, top, front + 0.09), (cx + left + lean, top, front + 0.09)], [], [(0, 1, 2, 3)])
        obj = bpy.data.objects.new('streak', mesh)
        obj.visible_shadow = False
        bpy.context.collection.objects.link(obj)
        mesh.materials.append(streak)
    # Outlet, lined up with the pump below.
    cylinder(0.150, 0.25, (0, low - 0.17, 0), (0, 1, 0), copper, 0.006)
    ring(0.152, 0.018, (0, low - 0.105, 0), (0, 1, 0), brass)
    cylinder(0.218, 0.050, (0, -0.65 + 0.026, 0), (0, 1, 0), copper, 0.010)
    ring(0.170, 0.014, (0, -0.65 + 0.062, 0), (0, 1, 0), brass)
    for a in (28, 62, 90, 118, 152):
        cylinder(0.0175, 0.030, (0.193 * math.cos(math.radians(a)), -0.65 + 0.064, 0.193 * math.sin(math.radians(a))), (0, 1, 0), brass, 0.003, 6)
    # Legs and their cross brace.
    for x, z in ((-0.62, 0.24), (0.62, 0.24), (-0.40, -0.20), (0.40, -0.20)):
        box((0.095, 0.31, 0.095), (x, low - 0.155, z), mat=frame, bevel=0.014)
        box((0.055, 0.29, 0.012), (x, low - 0.150, z + 0.050), mat=iron, bevel=0.004)
        box((0.150, 0.034, 0.150), (x, -0.65 + 0.020, z), mat=iron, bevel=0.008)
    for way in (-1, 1):
        tube([(way * 0.60, -0.40, 0.26), (way * 0.26, -0.585, 0.20)], 0.015, iron, resolution=5)
        tube([(way * 0.60, -0.585, 0.26), (way * 0.26, -0.40, 0.20)], 0.015, iron, resolution=5)
    # Ladder on the right, gauge and lamp on the left.
    for x in (0.912, 1.052):
        tube([(x, -0.645, 0.16), (x, 0.36, 0.10), (x - 0.020, 0.435, 0.06), (x - 0.075, 0.460, 0.02)], 0.0165, frame, resolution=6)
    for i in range(9):
        tube([(0.912, -0.56 + i * 0.112, 0.155 - i * 0.006), (1.052, -0.56 + i * 0.112, 0.155 - i * 0.006)], 0.0125, brass, resolution=5)
    for y in (low + 0.06, high - 0.09):
        tube([(0.79, y, 0.08), (0.912, y, 0.14)], 0.0135, iron, resolution=5)
    gauge = Vector((-0.965, 0.135, 0.10))
    tube([(-0.78, 0.02, 0.10), (-0.90, 0.02, 0.10), (-0.965, 0.05, 0.10), gauge], 0.018, copper, resolution=6)
    cylinder(0.105, 0.05, gauge, (0, 0, 1), brass, 0.012)
    cylinder(0.083, 0.012, gauge + Vector((0, 0, 0.026)), (0, 0, 1), material('dial', srgb('#fff4dc'), rough=0.4, glow=0.12), 0.002)
    for k in range(7):
        a = math.radians(210 - k * 40)
        ball(0.0062, gauge + Vector((0.066 * math.cos(a), 0.066 * math.sin(a), 0.034)), iron, segments=10)
    tube([gauge + Vector((0, 0, 0.040)), gauge + Vector((0.046, 0.040, 0.040))], 0.0075, stuff('enamel'), resolution=4)
    ball(0.014, gauge + Vector((0, 0, 0.040)), iron, segments=14)
    camera_top(2.3, 1.3)
    render('tank')
    print('window fractions: left %.4f top %.4f width %.4f height %.4f' % ((1.15 + cx - ww / 2) / 2.3, (0.65 - cy - wh / 2) / 1.3, ww / 2.3, wh / 1.3))


if __name__ == '__main__':
    if wanted('ground'):
        ground()
    for state in ('closed', 'dry', 'spring'):
        if wanted(f'well-{state}'):
            well(state)
    if wanted('tank'):
        tank()
