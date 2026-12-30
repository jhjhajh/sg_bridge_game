"""Slow Leak key art: the pipework logo, the home page diorama and its crop for the hub tile.

    blender -b -P art/slowleak/hero.py -- [logo hero tile] [--draft]
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from contextlib import contextmanager  # noqa: E402
from common import *  # noqa: E402,F403
import numpy as np  # noqa: E402
import crew  # noqa: E402  the game's own workers
import ground  # noqa: E402  the game's own shafts, tank and camp
import pipes  # noqa: E402
from ground import SURFACE, bow, cells, fbm, mix, painted, sheet, smooth, srgb, taper  # noqa: E402


# ---------- Small tools ----------
def new_material(name):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    return mat, mat.node_tree.nodes, mat.node_tree.links


def living_water(strength=1.6, scale=3.2):
    """Bright moving-looking water: folded light bands over a deep body, lit from inside."""
    mat, nodes, links = new_material('living-water')
    shader = nodes['Principled BSDF']
    place, wave, ramp = (nodes.new(k) for k in ('ShaderNodeNewGeometry', 'ShaderNodeTexNoise', 'ShaderNodeValToRGB'))
    wave.inputs['Scale'].default_value = scale * 1.7
    wave.inputs['Detail'].default_value = 3
    wave.inputs['Distortion'].default_value = 2.0
    links.new(place.outputs['Position'], wave.inputs['Vector'])
    elements = ramp.color_ramp.elements
    elements[0].position, elements[0].color = 0.34, (0.004, 0.20, 0.34, 1)
    elements[1].position, elements[1].color = 0.70, (0.42, 0.98, 1.0, 1)
    middle = elements.new(0.52)
    middle.color = (0.012, 0.60, 0.78, 1)
    links.new(wave.outputs['Fac'], ramp.inputs['Fac'])
    facing, depth, tint = nodes.new('ShaderNodeLayerWeight'), nodes.new('ShaderNodeValToRGB'), nodes.new('ShaderNodeMix')
    facing.inputs['Blend'].default_value = 0.5
    depth.color_ramp.elements[0].position, depth.color_ramp.elements[0].color = 0.10, (1, 1, 1, 1)
    depth.color_ramp.elements[1].position, depth.color_ramp.elements[1].color = 0.86, (0.05, 0.22, 0.34, 1)
    tint.data_type, tint.blend_type = 'RGBA', 'MULTIPLY'
    tint.inputs['Factor'].default_value = 1
    links.new(facing.outputs['Facing'], depth.inputs['Fac'])
    links.new(ramp.outputs['Color'], tint.inputs['A'])
    links.new(depth.outputs['Color'], tint.inputs['B'])
    links.new(tint.outputs['Result'], shader.inputs['Base Color'])
    links.new(tint.outputs['Result'], shader.inputs['Emission Color'])
    shader.inputs['Emission Strength'].default_value = strength
    shader.inputs['Roughness'].default_value = 0.12
    return mat


def ember(color, strength):
    """A plain light-giving surface."""
    mat, nodes, links = new_material('ember')
    nodes.remove(nodes['Principled BSDF'])
    emit = nodes.new('ShaderNodeEmission')
    emit.inputs['Color'].default_value = (*color, 1)
    emit.inputs['Strength'].default_value = strength
    links.new(emit.outputs['Emission'], nodes['Material Output'].inputs['Surface'])
    return mat


def pixels(path):
    image = bpy.data.images.load(path, check_existing=False)
    image.colorspace_settings.name = 'Non-Color'
    width, height = image.size
    data = np.empty(width * height * 4, dtype=np.float32)
    image.pixels.foreach_get(data)
    bpy.data.images.remove(image)
    return data.reshape(height, width, 4)


def store(path, data):
    height, width = data.shape[:2]
    image = bpy.data.images.new('out', width, height, alpha=True, float_buffer=False)
    image.colorspace_settings.name = 'Non-Color'
    image.pixels.foreach_set(np.clip(data, 0, 1).astype(np.float32).ravel())
    image.filepath_raw, image.file_format = path, 'PNG'
    image.save()
    bpy.data.images.remove(image)


def blur(channel, sigma):
    """Gaussian blur by FFT, with the edges padded so nothing wraps round."""
    pad = int(sigma * 3) + 1
    wide = np.pad(channel, pad)
    fy, fx = np.fft.fftfreq(wide.shape[0])[:, None], np.fft.rfftfreq(wide.shape[1])[None]
    kernel = np.exp(-2 * (np.pi * sigma) ** 2 * (fy ** 2 + fx ** 2))
    return np.fft.irfft2(np.fft.rfft2(wide) * kernel, wide.shape)[pad:-pad, pad:-pad]


def halo_round_water(path):
    """A soft turquoise glow behind the picture wherever water shows, kept in the transparency."""
    data = pixels(path)
    colour, alpha = data[..., :3], data[..., 3]
    wet = np.clip((np.minimum(colour[..., 1], colour[..., 2]) - colour[..., 0]) * 1.6 - 0.10, 0, 1) * alpha
    width = data.shape[1]
    glow = np.clip(0.55 * blur(wet, width * 0.006) + 0.75 * blur(wet, width * 0.018), 0, 0.62) * (1 - alpha)
    out = alpha + glow
    data[..., :3] = (colour * alpha[..., None] + np.array((0.16, 0.80, 0.92)) * glow[..., None]) / np.maximum(out, 1e-4)[..., None]
    data[..., 3] = out
    store(path, data)


# ---------- Pipework along any path ----------
class Run:
    """A smooth centre line through corner points, measured along its length."""
    def __init__(self, points, fillet=0.5, cyclic=False, z=0.0):
        corners = [Vector((*p, z)) if len(p) == 2 else Vector(p) for p in points]
        out, count = [], len(corners)
        for i, here in enumerate(corners):
            if not cyclic and i in (0, count - 1):
                out.append(here)
                continue
            before, after = corners[i - 1], corners[(i + 1) % count]
            a, b = (before - here), (after - here)
            half = a.angle(b) / 2
            size = fillet[i] if isinstance(fillet, (list, tuple)) else fillet
            reach = min(size / math.tan(half), a.length * 0.5 if cyclic or 0 < i - 1 else a.length, b.length * 0.5 if cyclic or i + 1 < count - 1 else b.length)
            radius = reach * math.tan(half)
            start, end = here + a.normalized() * reach, here + b.normalized() * reach
            center = here + (a.normalized() + b.normalized()).normalized() * (radius / math.sin(half))
            u, v = start - center, end - center
            sweep = u.angle(v)
            for step in range(25):
                t = step / 24
                out.append(center + (u * math.sin((1 - t) * sweep) + v * math.sin(t * sweep)) / math.sin(sweep))
        if cyclic:
            out.append(out[0].copy())
        self.points = [out[0]]
        for point in out[1:]:
            # Evenly spaced samples, so any stretch can be cut out later.
            last = self.points[-1]
            gap = (point - last).length
            for k in range(1, max(1, int(gap / 0.03)) + 1):
                self.points.append(last.lerp(point, k / max(1, int(gap / 0.03))))
        self.marks = [0.0]
        for a, b in zip(self.points, self.points[1:]):
            self.marks.append(self.marks[-1] + (b - a).length)
        self.length = self.marks[-1]

    def at(self, s):
        s = min(max(s, 0), self.length)
        i = int(np.searchsorted(self.marks, s, side='right')) - 1
        i = min(max(i, 0), len(self.points) - 2)
        a, b = self.points[i], self.points[i + 1]
        t = (s - self.marks[i]) / max(1e-9, self.marks[i + 1] - self.marks[i])
        ahead = self.points[min(i + 2, len(self.points) - 1)] - self.points[max(i - 1, 0)]
        return a.lerp(b, t), ahead.normalized()

    def cut(self, start, end):
        inside = [p for p, m in zip(self.points, self.marks) if start < m < end]
        return [tuple(p) for p in [self.at(start)[0], *inside, self.at(end)[0]]]


class Plumber:
    """Builds chunky pipe: copper with glass windows, and bolted collars wherever they meet."""
    def __init__(self, radius=0.26, water=None):
        self.r = radius
        self.copper = stuff('copper', rough=0.21, vary=0.08, bump=0.02, dirt_amount=0.35)
        self.brass, self.iron = stuff('brass'), stuff('iron')
        self.glass, self.water = glass_front(1.15), water or living_water()
        self.air = material('air', (0.80, 0.98, 1.0), rough=0.1, coat=1, glow=1.1, glow_color=(0.75, 0.98, 1.0))
        self.rng = shuffled(3)

    def flange(self, run, s, width=0.075, extra=0.075, bolts=9, turn=0.0):
        spot, way = run.at(s)
        r = self.r + extra
        cylinder(r, width, spot, way, self.copper, bevel=0.016)
        side = way.cross(Vector((0, 0, 1))).normalized()
        up = side.cross(way).normalized()
        for i in range(bolts):
            angle = turn + 2 * math.pi * i / bolts
            out = side * math.cos(angle) + up * math.sin(angle)
            if out.z > -0.35:
                cylinder(0.030, width + 0.055, spot + out * (r - 0.028), way, self.brass, bevel=0.005, vertices=6)

    def collar(self, run, s, toward):
        """Where a copper length grips a glass one: `toward` is +1 when the glass is further along."""
        self.flange(run, s - 0.035 * toward)
        spot, way = run.at(s + 0.05 * toward)
        cylinder(self.r + 0.018, 0.11, spot, way, self.brass, bevel=0.016)
        spot, way = run.at(s + 0.115 * toward)
        ring(self.r - 0.012, 0.022, spot, way, self.brass)

    def cap(self, run, s):
        """A closed-off end."""
        outward = -1 if s < run.length / 2 else 1
        self.flange(run, s + 0.0 * outward, width=0.10, extra=0.085)
        spot, way = run.at(s)
        cylinder(self.r + 0.02, 0.05, spot + way * 0.07 * outward, way, self.brass, bevel=0.016)
        cylinder(self.r - 0.07, 0.05, spot + way * 0.10 * outward, way, self.copper, bevel=0.018)

    def lay(self, run, windows=(), ends=(True, True), cyclic=False):
        """Copper along the whole run except for the glass `windows`, given as (start, end) lengths."""
        edges = [0.0]
        for start, end in windows:
            edges += [start, end]
        edges.append(run.length)
        for i in range(0, len(edges), 2):
            if edges[i + 1] - edges[i] > 0.02:
                tube(run.cut(edges[i], edges[i + 1]), self.r, self.copper, resolution=20)
        for start, end in windows:
            tube(run.cut(start, end), self.r - 0.022, self.glass, resolution=20)
            tube(run.cut(start - 0.05, end + 0.05), self.r - 0.062, self.water, resolution=16)
            self.collar(run, start, 1)
            self.collar(run, end, -1)
            for _ in range(int((end - start) * 9)):
                spot, way = run.at(self.rng.uniform(start + 0.16, end - 0.16))
                side = way.cross(Vector((0, 0, 1))).normalized()
                off = self.rng.uniform(-0.6, 0.6) * (self.r - 0.06)
                ball(self.rng.choice((0.016, 0.02, 0.026, 0.036)), spot + side * off + Vector((0, 0, math.sqrt((self.r - 0.055) ** 2 - off * off))), self.air, segments=16)
        if not cyclic:
            if ends[0]:
                self.cap(run, 0.0)
            if ends[1]:
                self.cap(run, run.length)

    def band(self, run, s, width=0.09):
        """A plain strap round the pipe."""
        spot, way = run.at(s)
        cylinder(self.r + 0.02, width, spot, way, self.brass, bevel=0.014)

    def hub(self, spot, radius=None):
        """A bolted porthole where pipes join."""
        r = radius or self.r + 0.075
        spot = Vector(spot)
        cylinder(r, self.r * 1.5, spot + Vector((0, 0, 0.04)), (0, 0, 1), self.copper, bevel=0.05)
        cylinder(r - 0.055, 0.08, spot + Vector((0, 0, self.r * 0.75 + 0.06)), (0, 0, 1), self.copper, bevel=0.02)
        top = spot + Vector((0, 0, self.r * 0.75 + 0.10))
        ring(r * 0.56, 0.036, top, (0, 0, 1), self.brass)
        ball(r * 0.55, top - Vector((0, 0, 0.02)), self.water, (1, 1, 0.30))
        ball(r * 0.57, top, self.glass, (1, 1, 0.42))
        for i in range(8):
            angle = math.radians(22.5 + 45 * i)
            cylinder(0.024, 0.04, top + Vector((r * 0.80 * math.cos(angle), r * 0.80 * math.sin(angle), -0.035)), (0, 0, 1), self.brass, bevel=0.004, vertices=6)


# ---------- Logo ----------
TALL = 2.6


def drop(spot, size, mat, stretch=1.35):
    """A falling drop: round below, drawn to a point above."""
    bpy.ops.mesh.primitive_uv_sphere_add(radius=size, location=spot, segments=40, ring_count=24)
    obj = bpy.context.object
    for vertex in obj.data.vertices:
        t = max(0.0, vertex.co.y / size)
        vertex.co.x *= 1 - 0.80 * t ** 1.25
        vertex.co.z *= 1 - 0.80 * t ** 1.25
        vertex.co.y *= 1 + (stretch - 1) * 2.2 * t
    return dress(obj, mat)


def fracture(run, s, radius, hot, core, seed=5, reach=0.62, fat=0.040):
    """Glass starred by a blow: jagged splits running out from one point, thinning to nothing."""
    rng = shuffled(seed)

    def surface(along, around, lift=0.0):
        spot, way = run.at(along)
        side = way.cross(Vector((0, 0, 1))).normalized()
        return tuple(spot + side * ((radius + lift) * math.sin(around)) + Vector((0, 0, (radius + lift) * math.cos(around))))

    def split(along, around, angle, length, fat, branch=True):
        points, position = [(along, around)], [along, around]
        for i in range(5):
            bend = angle + rng.uniform(-0.75, 0.75)
            position = [position[0] + math.cos(bend) * length / 5, position[1] + math.sin(bend) * length / 5 / radius]
            position[1] = max(-1.25, min(1.25, position[1]))
            points.append(tuple(position))
            if branch and i in (1, 3):
                split(*position, angle + rng.choice((-1, 1)) * rng.uniform(0.6, 1.0), length * 0.42, fat * 0.6, False)
        smooth_points = [tuple(a + (b - a) * k / 4 for a, b in zip(p, q)) for p, q in zip(points, points[1:]) for k in range(4)] + [points[-1]]
        last = len(smooth_points) - 1
        taper([surface(*p) for p in smooth_points], [fat * (1 - 0.92 * i / last) for i in range(last + 1)], hot, 3)
        taper([surface(*p, fat * 0.3) for p in smooth_points[:last * 2 // 3]], [fat * 0.42 * (1 - 0.9 * i / last) for i in range(last * 2 // 3)], core, 3)
    for i in range(7):
        angle = 2 * math.pi * i / 7 + rng.uniform(-0.25, 0.25)
        split(s, 0.0, angle, reach * (1.0 if abs(math.cos(angle)) > 0.6 else 0.36) * rng.uniform(0.8, 1.1), fat)
    ball(fat * 1.3, surface(s, 0.0), core, (1, 1, 0.6), 20)


def suns():
    """Even light for a wide subject: every letter gets the same streaks."""
    world = bpy.data.worlds.new('world')
    bpy.context.scene.world = world
    world.use_nodes = True
    nodes, links = world.node_tree.nodes, world.node_tree.links
    coords, split, ramp = nodes.new('ShaderNodeTexCoord'), nodes.new('ShaderNodeSeparateXYZ'), nodes.new('ShaderNodeValToRGB')
    links.new(coords.outputs['Generated'], split.inputs['Vector'])
    links.new(split.outputs['Y'], ramp.inputs['Fac'])
    elements = ramp.color_ramp.elements
    elements[0].position, elements[0].color = 0.0, (0.05, 0.07, 0.16, 1)
    elements[1].position, elements[1].color = 0.75, (1.0, 0.86, 0.72, 1)
    middle = elements.new(0.32)
    middle.color = (0.30, 0.22, 0.24, 1)
    links.new(ramp.outputs['Color'], nodes['Background'].inputs['Color'])
    nodes['Background'].inputs['Strength'].default_value = 0.55
    for place, power, color, size in (((-7, 1.5, 10), 2.6, (1.0, 0.93, 0.84), 14), ((-1.5, 8, 9), 2.4, (1.0, 0.95, 0.88), 14), ((9, -7, 7), 0.9, (0.45, 0.70, 1.0), 26)):
        light('SUN', place, power, color, math.radians(size))
    light('AREA', (0, 1.5, 11), 900, (1.0, 0.96, 0.92), 20, 2.2)


def logo():
    reset()
    suns()
    water = living_water(1.45, 1.9)
    p = Plumber(0.26, water)
    gap, x = 2 * p.r + 0.22, 0.0
    for letter in 'SLOW LEAK':
        if letter == ' ':
            x += 0.62
            continue
        at = lambda *points: [(x + a, b) for a, b in points]  # noqa: E731
        if letter == 'S':
            width = 1.26
            run = Run(at((width, TALL), (0, TALL), (0, TALL / 2), (width, TALL / 2), (width, 0), (0, 0)), 0.62)
            p.lay(run, [(0.72, 2.02), (run.length - 2.02, run.length - 0.72)])
        elif letter == 'L':
            width = 1.02
            run = Run(at((0, TALL), (0, 0), (width, 0)), 0.56)
            p.lay(run, [(0.50, 1.86)])
        elif letter == 'O':
            width = 1.40
            run = Run(at((0, TALL / 2), (0, TALL), (width, TALL), (width, 0), (0, 0), (0, TALL / 2)), 0.70)
            half = run.length / 2
            p.lay(run, [(0.62, half - 0.42), (half + 0.62, run.length - 0.42)], cyclic=True)
        elif letter == 'W':
            width = 2.24
            run = Run(at((0, TALL), (0.57, -0.14), (width / 2, TALL * 0.72), (width - 0.57, -0.14), (width, TALL)), 0.09)
            p.lay(run, [(0.50, 1.80), (run.length - 1.80, run.length - 0.50)])
            for a, b in ((0.57, 0.02), (width / 2, TALL * 0.72 - 0.17), (width - 0.57, 0.02)):
                ball(p.r - 0.004, (x + a, b, 0), p.copper)  # fills the crease inside each sharp elbow
        elif letter == 'E':
            width = 1.10
            run = Run(at((width, TALL), (0, TALL), (0, 0), (width, 0)), 0.56)
            p.lay(run, [(0.52, 1.52), (run.length - 1.52, run.length - 0.52)])
            arm = Run(at((0, TALL / 2), (width - 0.10, TALL / 2)))
            p.lay(arm, ends=(False, True))
            p.hub((x, TALL / 2, 0))
        elif letter == 'A':
            width = 1.44
            run = Run(at((0, 0), (0, TALL), (width, TALL), (width, 0)), 0.72)
            middle = run.length / 2
            p.lay(run, [(middle - 1.02, middle + 1.02)])
            bar = Run(at((0, 0.92), (width, 0.92)))
            p.lay(bar, ends=(False, False))
            p.band(bar, 0.42)
            p.band(bar, width - 0.42)
        elif letter == 'K':
            width = 1.34
            stem = Run(at((0, TALL), (0, 0)))
            p.lay(stem)
            up = Run(at((0.06, 1.16), (width - 0.06, TALL)))
            p.lay(up, ends=(False, True))
            down = Run(at((0.36, 1.52), (width, 0)))
            p.lay(down, [(0.40, down.length - 0.22)], ends=(False, True))
            p.hub((x + 0.04, 1.22, 0), 0.36)
            middle = (0.40 + down.length - 0.22) / 2
            fracture(down, middle, p.r - 0.014, ember((1.0, 0.055, 0.012), 1.5), ember((1.0, 0.50, 0.16), 2.4))
            wet = material('drop', (0.10, 0.72, 0.88), rough=0.05, coat=1, glow=0.9, glow_color=(0.06, 0.70, 0.92))
            leak = down.at(middle)[0] + Vector((0, 0, p.r))
            for bend, end, fat in (((-0.30, 0.16), (-0.52, -0.42), 0.045), ((-0.18, 0.05), (-0.30, -0.62), 0.036)):
                taper(bow(leak, leak + Vector((*bend, 0.18)), leak + Vector((*end, 0.12)), 12), [fat * (1.0 - 0.055 * k) for k in range(13)], wet, 6)
            for dx, dy, size in ((-0.55, -0.66, 0.080), (-0.30, -0.90, 0.115), (-0.60, -1.24, 0.140), (-0.20, -1.56, 0.090)):
                drop(leak + Vector((dx, dy, 0.1)), size, wet)
        x += width + gap
    total = x - gap
    scene = bpy.context.scene
    camera_top(17.6, 17.6 * 330 / 1200, center=(total / 2, TALL / 2 - 0.34), px=1200 / 17.6)
    print('logo width', round(total + 2 * p.r, 2))
    if DRAFT:
        scene.render.resolution_percentage = 75
    halo_round_water(render('logo'))


# ---------- Diorama ----------
@contextmanager
def staged(*moves):
    """Everything built inside is then moved into place, so the game's own parts can be reused as they are."""
    before = {obj.name for obj in bpy.data.objects}
    yield
    bpy.context.view_layer.update()
    place = Matrix.Identity(4)
    for move in moves:
        place = place @ move
    for obj in list(bpy.data.objects):
        if obj.name not in before and obj.parent is None:
            obj.matrix_world = place @ obj.matrix_world


def shift(x, y, z=0.0):
    return Matrix.Translation((x, y, z))


def grow(size):
    return Matrix.Scale(size, 4)


# The sprite scripts make a few dozen objects each; this scene needs over a thousand. These build the same
# shapes without Blender's operators, which slow down with every object already in the scene.
def _solid(name, points, faces, place, mat, bevel=0.0, smooth=True, scale=(1, 1, 1)):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], faces)
    if smooth:
        mesh.shade_smooth()
    if mat:
        mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.rotation_mode = 'QUATERNION'
    obj.matrix_world = place @ Matrix.Diagonal((*scale, 1))
    if bevel:
        modifier = obj.modifiers.new('bevel', 'BEVEL')
        modifier.width, modifier.segments, modifier.limit_method = bevel, 3, 'ANGLE'
        if smooth:
            obj.modifiers.new('normals', 'WEIGHTED_NORMAL')
    return obj


def _pointing(location, direction):
    return Matrix.Translation(location) @ Vector(direction).to_track_quat('Z', 'Y').to_matrix().to_4x4()


def quick_cylinder(radius, depth, location=(0, 0, 0), direction=(0, 0, 1), mat=None, bevel=0.008, vertices=64):
    n = min(vertices, 40)
    turn = [(radius * math.cos(2 * math.pi * i / n), radius * math.sin(2 * math.pi * i / n)) for i in range(n)]
    points = [(x, y, z) for z in (-depth / 2, depth / 2) for x, y in turn]
    faces = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)] + [tuple(range(n - 1, -1, -1)), tuple(range(n, 2 * n))]
    obj = _solid('cylinder', points, faces, _pointing(location, direction), mat, bevel)
    if not bevel:
        obj.data.shade_flat()
    return obj


def quick_box(size, location=(0, 0, 0), rotation=(0, 0, 0), mat=None, bevel=0.02):
    x, y, z = (k / 2 for k in size)
    points = [(a * x, b * y, c * z) for a in (-1, 1) for b in (-1, 1) for c in (-1, 1)]
    faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    from mathutils import Euler
    obj = _solid('box', points, faces, Matrix.Translation(location) @ Euler(rotation).to_matrix().to_4x4(), mat, bevel)
    obj.rotation_mode = 'XYZ'
    if not bevel:
        obj.data.shade_flat()
    return obj


def quick_ball(radius, location=(0, 0, 0), mat=None, scale=(1, 1, 1), segments=48):
    n = min(segments, 32)
    rows = n // 2
    points = [(0, 0, radius)] + [(radius * math.sin(math.pi * r / rows) * math.cos(2 * math.pi * i / n), radius * math.sin(math.pi * r / rows) * math.sin(2 * math.pi * i / n),
                                  radius * math.cos(math.pi * r / rows)) for r in range(1, rows) for i in range(n)] + [(0, 0, -radius)]
    faces = [(0, 1 + i, 1 + (i + 1) % n) for i in range(n)]
    faces += [(1 + r * n + i, 1 + (r + 1) * n + i, 1 + (r + 1) * n + (i + 1) % n, 1 + r * n + (i + 1) % n) for r in range(rows - 2) for i in range(n)]
    last, foot = 1 + (rows - 2) * n, len(points) - 1
    faces += [(last + i, foot, last + (i + 1) % n) for i in range(n)]
    return _solid('ball', points, faces, Matrix.Translation(location), mat, scale=scale)


def quick_ring(major, minor, location=(0, 0, 0), direction=(0, 0, 1), mat=None):
    n, m = 56, 12
    points = [((major + minor * math.cos(2 * math.pi * j / m)) * math.cos(2 * math.pi * i / n), (major + minor * math.cos(2 * math.pi * j / m)) * math.sin(2 * math.pi * i / n),
               minor * math.sin(2 * math.pi * j / m)) for i in range(n) for j in range(m)]
    faces = [(i * m + j, (i + 1) % n * m + j, (i + 1) % n * m + (j + 1) % m, i * m + (j + 1) % m) for i in range(n) for j in range(m)]
    return _solid('ring', points, faces, _pointing(location, direction), mat)


def quick_tube(points, radius, mat=None, cyclic=False, resolution=10, caps=False):
    curve = bpy.data.curves.new('tube', 'CURVE')
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution, curve.use_fill_caps = '3D', radius, min(resolution, 10), caps
    spline = curve.splines.new('POLY')
    spline.points.add(len(points) - 1)
    for target, point in zip(spline.points, points):
        target.co = (*point, 1)
    spline.use_cyclic_u = cyclic
    shell = bpy.data.objects.new('tube', curve)
    mesh = bpy.data.meshes.new_from_object(shell)
    bpy.data.objects.remove(shell)
    mesh.shade_smooth()
    mesh.materials.clear()
    if mat:
        mesh.materials.append(mat)
    obj = bpy.data.objects.new('tube', mesh)
    bpy.context.collection.objects.link(obj)
    return obj


QUICK = {'cylinder': quick_cylinder, 'box': quick_box, 'ball': quick_ball, 'ring': quick_ring, 'tube': quick_tube}
globals().update(QUICK)


def borrow():
    """Let the sprite scripts build into this scene instead of starting, lighting and shooting their own."""
    for module in (ground, pipes):
        for name in ('reset', 'fresh', 'studio', 'camera_top', 'render', 'halo', 'seat_shadow'):
            if hasattr(module, name):
                setattr(module, name, lambda *a, **k: None)
        for name, make in QUICK.items():
            setattr(module, name, make)
    plain = ground.lamp
    ground.lamp = lambda location, energy, colour, size=0.05: plain(location, energy * 1.6, colour, size)


def look(location, target, lens, width, height):
    """Perspective camera with Y up, like everything else on the site."""
    view = camera_look(location, target, lens, width, height)
    ahead = (Vector(target) - Vector(location)).normalized()
    right = ahead.cross(Vector((0, 1, 0))).normalized()
    above = right.cross(ahead)
    view.rotation_mode = 'QUATERNION'
    view.rotation_quaternion = Matrix((right, above, -ahead)).transposed().to_quaternion()
    return view


class Block:
    """A cut block of desert: front face at z = 0, going back into the picture, surface at y = SURFACE."""
    def __init__(self, left, right, base, deep):
        self.left, self.right, self.base, self.deep = left, right, base, deep

    def layers(self, u, y):
        """Colour and relief of the earth at `u` along the cut and height `y`."""
        k = (SURFACE - self.base) / 5.25
        zero = np.zeros_like(u)
        edges = [SURFACE - k * d + 0.16 * fbm(u * 0.42, zero, seed, 3) + 0.03 * fbm(u * 2.4, zero, seed + 1, 2) - 0.035 * u
                 for d, seed in ((0.74, 11), (2.05, 13), (3.62, 15))]
        soft, fine, tiny = fbm(u * 1.1, y * 1.1, 21, 4), fbm(u * 4.5, y * 4.5, 22, 4), fbm(u * 17, y * 17, 23, 3)
        seams = fbm(u * 1.3 + soft * 0.9, (y + 0.07 * u) * 4.2 + soft * 0.5, 24, 5)
        p1, _, p3, p4, _, _ = cells(u * 5.0 + 0.3 * fine, y * 5.6 + 0.3 * fine, 41)
        q1, _, q3, q4, _, _ = cells(u * 11.0, y * 12.0 + 0.4 * fine, 43)
        f1, f2, r1, r2, dx, dy = cells(u * 1.7 + soft * 0.5, y * 2.1 + fine * 0.2, 31)
        chips, gap = (dx * (r1 - 0.5) + dy * (r2 - 0.5)) * 0.9 + (r1 - 0.5) * 0.35, smooth(0.0, 0.16, f2 - f1)

        def tint(dark, light, amount):
            return mix(np.array(srgb(dark)), np.array(srgb(light)), np.clip(amount, 0, 1))
        bands = [
            (tint('#7a5031', '#c89a62', 0.50 + 0.55 * fine + 0.35 * seams), 0.050 * fine + 0.022 * tiny + 0.02 * seams),
            (tint('#6e3122', '#b56342', 0.50 + 0.50 * seams + 0.40 * fine + 0.20 * tiny), 0.050 * seams + 0.055 * fine + 0.016 * tiny),
            (tint('#4d2e25', '#8a5b48', 0.45 + 0.60 * fine + 0.30 * seams), 0.090 * fine + 0.022 * tiny),
            (tint('#241a33', '#574469', 0.12 + 0.62 * r2 + 0.30 * fine), 0.17 * chips - 0.06 * (1 - gap) + 0.012 * tiny),
        ]
        colour, relief = bands[3]
        ledge, stony = np.zeros_like(u), np.full_like(u, 0.10)
        for edge, (shade, bumps), rise, share in ((edges[2], bands[2], 0.05, 0.30), (edges[1], bands[1], 0.045, 0.10), (edges[0], bands[0], 0.05, 0.10)):
            over = smooth(edge - 0.035, edge + 0.035, y + 0.045 * fine)
            colour, relief = mix(colour, shade, over), mix(relief, bumps, over)
            crease = np.exp(-((y - edge + 0.045 * fine) / 0.040) ** 2)
            colour = colour * (1 - 0.45 * crease[..., None])
            ledge += rise * over - 0.035 * crease
            stony = mix(stony, share, over)
        # Stones of two sizes pressed into it, thickest in the stony layer.
        for near, pick, size, dense, scale in ((p1, p3, p4, 1.0, 5.3), (q1, q3, q4, 0.8, 11.5)):
            wide = 0.20 + 0.26 * size
            dome = np.sqrt(np.clip(1 - (near / wide) ** 2, 0, 1)) * (pick < stony * dense)
            relief = np.maximum(relief, relief * 0.5 + dome * wide / scale * 0.85) if scale < 6 else relief + dome * wide / scale * 0.55
            tone = mix(np.array(srgb('#5f4b42')), np.array(srgb('#a0836f')), size) * np.where(y < edges[2], 0.62, 1.0)[..., None]
            colour = mix(colour, tone, 0.62 * smooth(0.0, 0.35, dome))
        return colour, relief + ledge

    def rim(self, *distances):
        """1 inside a face, 0 at its edges, so neighbouring faces meet in a clean cut."""
        out = 1.0
        for distance in distances:
            out = out * smooth(0.0, 0.10, distance)
        return out

    def build(self, hollow):
        fine = 260 if DRAFT else 620
        step = (self.right - self.left) / fine
        rows, columns = int((SURFACE - self.base) / step), int(self.deep / step)
        earth = painted('block', 0.92, 0.5, 34)
        x, y = np.meshgrid(np.linspace(self.left, self.right, fine), np.linspace(self.base, SURFACE, rows))
        colour, relief = self.layers(x, y)
        cut = hollow(x, y)
        relief = relief * (1 - 0.55 * cut) - 0.27 * cut
        colour = colour * (1 - 0.10 * cut)[..., None]
        front = relief * self.rim(x - self.left, self.right - x, y - self.base, SURFACE - y)
        sheet('front', x, y, front, np.clip(colour, 0, 1), earth)
        # Anything buried is seated on this relief rather than on the game board's.
        ground.soil = lambda px, py: float(front[min(rows - 1, max(0, int((py - self.base) / (SURFACE - self.base) * rows))), min(fine - 1, max(0, int((px - self.left) / (self.right - self.left) * fine)))])
        z, y = np.meshgrid(np.linspace(0, -self.deep, columns), np.linspace(self.base, SURFACE, rows))
        colour, relief = self.layers(self.right - z, y)
        sheet('side', self.right + relief * self.rim(-z, self.deep + z, y - self.base, SURFACE - y), y, z, np.clip(colour, 0, 1), earth)
        x, z = np.meshgrid(np.linspace(self.left, self.right, fine), np.linspace(0, -self.deep, columns))
        dunes = 0.10 * fbm(x * 0.5, z * 0.7, 61, 4) + 0.018 * np.sin((z + 0.35 * fbm(x * 0.6, z * 0.6, 62, 2)) * 26) * smooth(-0.1, 0.4, fbm(x * 0.7, z * 0.7, 63, 2))
        grit = fbm(x * 9, z * 9, 64, 4)
        shade = mix(np.array(srgb('#8f6847')), np.array(srgb('#d9ad76')), np.clip(0.55 + 0.5 * grit + 1.6 * dunes, 0, 1))
        sheet('top', x, SURFACE + dunes * self.rim(x - self.left, self.right - x, -z, self.deep + z), z, shade, painted('sand', 0.95, 0.4, 60))
        inner = box((self.right - self.left - 0.06, SURFACE - self.base - 0.06, self.deep - 0.06),
                    ((self.left + self.right) / 2, (SURFACE + self.base) / 2 - 0.04, -self.deep / 2 - 0.36), mat=stuff('dark'), bevel=0)
        inner.name = 'filling'


def network(cells_wet, cells_dry):
    """The pipework: {(column, row): (kind, turn)}, with real water or a dusty bore inside the glass."""
    water, dust = living_water(1.15, 2.1), material('bore', (0.055, 0.032, 0.028), rough=0.7)
    for spots, inside in ((cells_wet, water), (cells_dry, dust)):
        for (column, row), (kind, turn) in spots.items():
            with staged(shift(column, SURFACE + 0.5 - row)):
                parts = pipes.Parts()
                for ends in pipes.SHAPES[kind]:
                    pipes.channel(parts, pipes.rotate(ends, turn))
                for core in parts.cores:
                    core.data.materials.clear()
                    core.data.materials.append(inside)
    return water


def spray(center, seed, count, reach, lean, fat, drops):
    """Water thrown out in arcs: a froth at the break, jets that thin out, then beads and drops."""
    rng = shuffled(seed)
    jet = material('jet', srgb('#7fe9fb'), rough=0.05, coat=1.0, glow=0.95, glow_color=srgb('#43d3ee'))
    foam = material('foam', srgb('#effeff'), rough=0.2, coat=1.0, glow=1.05, glow_color=srgb('#bdf6ff'))
    center, lean = Vector(center), Vector(lean).normalized()
    for i in range(count):
        way = Vector((rng.gauss(0, 1), rng.gauss(0.25, 1), rng.gauss(0, 0.8))).normalized()
        way = (way + lean * 0.75).normalized()
        if way.z < 0.05:
            way.z = 0.05 + abs(way.z) * 0.4
        far, thick, solid = reach * rng.uniform(0.45, 1.0), fat * rng.uniform(0.55, 1.15), rng.uniform(0.34, 0.66)
        fall = Vector((0, -0.55 * far * far / reach, 0))
        along = lambda t: center + way * far * t + fall * t * t  # noqa: B023, E731
        taper([tuple(along(solid * k / 12)) for k in range(13)], [thick * (1.1 - 0.62 * k / 12) * (1 + 0.22 * math.sin(k * 1.9 + i)) for k in range(12)] + [thick * 0.10], jet, 4)
        t = solid + 0.03
        while t < 1.18:
            size = thick * rng.uniform(0.28, 0.72) * (1.15 - 0.55 * t)
            jitter = Vector((rng.gauss(0, 1), rng.gauss(0, 1), rng.gauss(0, 1))) * 0.018 * t
            ball(size, along(t) + jitter, jet if rng.random() < 0.55 else foam, (1, rng.uniform(1.0, 1.5), 1), 14)
            t += (size * 2.0 + rng.uniform(0.005, 0.075)) / far
    for _ in range(drops):
        way = Vector((rng.gauss(0, 1), rng.gauss(0.2, 1), abs(rng.gauss(0.5, 0.7)))).normalized()
        far = reach * rng.uniform(0.20, 1.35)
        ball(fat * rng.uniform(0.10, 0.34), center + (way + lean * 0.35) * far + Vector((0, -0.35 * far * far / reach, 0)), foam if rng.random() < 0.6 else jet, segments=10)
    for _ in range(22):
        off = Vector((rng.gauss(0, 1), rng.gauss(0, 1), rng.gauss(0.2, 0.7))) * fat * 1.9
        ball(fat * rng.uniform(0.7, 1.7), center + off + lean * fat * 2.2, foam if rng.random() < 0.5 else jet, segments=18)


def backdrop(view, horizon, moon, size):
    """Night sky far behind the block, painted to fit the frame: `horizon` and `moon` are fractions of the picture."""
    scene = bpy.context.scene
    aspect = scene.render.resolution_y / scene.render.resolution_x
    far = 36.0
    half = far * 18 / view.data.lens * 1.12
    nx, ny = 1400, int(1400 * aspect)
    fx, fy = np.meshgrid(np.linspace(-0.06, 1.06, nx), np.linspace(-0.06, 1.06, ny))
    across, down = fx, fy * aspect  # one unit is the picture's width both ways
    line, h = horizon * aspect, horizon
    colour = np.zeros((ny, nx, 3))
    stops = [(-0.1, '#0b0c26'), (h * 0.35, '#1c1a4a'), (h * 0.72, '#45306f'), (h * 0.95, '#8d4a68'), (h + 0.03, '#5b3154'), (h + 0.16, '#28183a'), (1.1, '#150d22')]
    for channel in range(3):
        colour[..., channel] = np.interp(fy, [k[0] for k in stops], [srgb(k[1])[channel] for k in stops])
    band = np.exp(-((down - line * 0.42 + 0.10 * (across - 0.5) + 0.03 * fbm(across * 5, down * 4, 51, 3)) / 0.055) ** 2) * (0.35 + 0.9 * fbm(across * 11, down * 16, 52, 4))
    colour += np.clip(band, 0, 1)[..., None] * np.array(srgb('#7a6cc4')) * 0.40
    mx, my = moon[0], moon[1] * aspect
    colour += np.array(srgb('#ffdfae')) * (0.60 * np.exp(-np.hypot(across - mx, down - my) / (size * 1.5)))[..., None]
    rng = shuffled(9)
    for _ in range(210):
        sx, sy = rng.uniform(-0.05, 1.05), rng.uniform(-0.03, line * 0.92)
        wide, power = rng.uniform(0.0007, 0.0013), rng.choice((0.3, 0.5, 0.8, 1.4, 1.4, 4.0)) * min(1.0, 1.6 - 1.4 * sy / line)
        if math.hypot(sx - mx, sy - my) < size * 1.6:
            continue
        column, row = int((sx + 0.06) / 1.12 * nx), int((sy / aspect + 0.06) / 1.12 * ny)
        window = (slice(max(0, row - 7), row + 8), slice(max(0, column - 7), column + 8))
        colour[window] += np.exp(-((across[window] - sx) ** 2 + (down[window] - sy) ** 2) / wide ** 2)[..., None] * power * np.array(srgb(rng.choice(('#ffffff', '#cfe0ff', '#ffe7c4'))))
    plain = np.full(nx, line) - 0.003 * fbm(across[0] * 5, across[0] * 0, 77, 3)
    ranges = [('#6a4068', '#a55f6c', 0.0, ((0.02, 0.055, 0.040), (0.205, 0.030, 0.026), (0.70, 0.022, 0.022), (0.865, 0.050, 0.043), (1.02, 0.040, 0.030))),
              ('#3a244e', '#74456a', 0.006, ((-0.02, 0.050, 0.022), (0.115, 0.026, 0.030), (0.30, 0.020, 0.013), (0.785, 0.034, 0.030), (0.965, 0.045, 0.026)))]
    for k, (tone, lit, offset, hills) in enumerate(ranges):
        crest = plain + offset
        for i, (middle, wide, top) in enumerate(hills):
            distance = np.abs(across[0] - middle) - wide + 0.004 * fbm(across[0] * 60, across[0] * 0 + i, 80 + i + 9 * k, 2)
            rise = np.maximum(0.62 * smooth(0.004, -0.002, distance), 0.62 * smooth(0.030, 0.004, distance) ** 1.5) + 0.38 * smooth(-0.004, -0.010, distance)
            crest = np.minimum(crest, plain + offset - top * rise)
        under = smooth(0.0, 0.0020, down - crest[None, :])
        cliffs = fbm(across * 60, down * 9, 90 + k, 3)
        shade = mix(np.array(srgb(tone)), np.array(srgb(lit)), np.clip(0.75 - (down - line + 0.035) * 14 + 0.35 * cliffs, 0, 1))
        colour = mix(colour, shade, under * smooth(h + 0.10, h - 0.01, fy))
    x, y = (fx - 0.5) * 2 * half / 1.12 * 1.0, (0.5 - fy) * 2 * half / 1.12 * aspect
    plane = sheet('sky', x, y, np.zeros_like(x), colour, painted('sky', glow=True))
    disc = ball(size * 2 * half / 1.12, ((mx - 0.5) * 2 * half / 1.12, (0.5 - moon[1]) * 2 * half / 1.12 * aspect, 0.3), moonstone(), (1, 1, 0.4))
    turn = view.rotation_quaternion.to_matrix().to_4x4()
    place = Matrix.Translation(view.location) @ turn @ Matrix.Translation((0, 0, -far))
    for obj in (plane, disc):
        obj.matrix_world = place @ obj.matrix_world
        obj.visible_diffuse = obj.visible_glossy = False


def moonstone():
    """Pale rock with darker seas, bright enough to be the light of the scene."""
    mat, nodes, links = new_material('moon')
    nodes.remove(nodes['Principled BSDF'])
    coords, noise, ramp, emit = (nodes.new(k) for k in ('ShaderNodeTexCoord', 'ShaderNodeTexNoise', 'ShaderNodeValToRGB', 'ShaderNodeEmission'))
    noise.inputs['Scale'].default_value, noise.inputs['Detail'].default_value = 1.5, 6
    ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[0].color = 0.40, (*srgb('#d9b184'), 1)
    ramp.color_ramp.elements[1].position, ramp.color_ramp.elements[1].color = 0.58, (*srgb('#ffeccb'), 1)
    links.new(coords.outputs['Object'], noise.inputs['Vector'])
    links.new(noise.outputs['Fac'], ramp.inputs['Fac'])
    links.new(ramp.outputs['Color'], emit.inputs['Color'])
    emit.inputs['Strength'].default_value = 0.98
    links.new(emit.outputs['Emission'], nodes['Material Output'].inputs['Surface'])
    return mat


def stage_floor(base):
    """A dark polished floor that melts into the night a few steps from the block."""
    bpy.ops.mesh.primitive_plane_add(size=60, location=(0, base - 0.02, -2.2), rotation=(math.radians(-90), 0, 0))
    mat = material('floor', srgb('#22152f'), rough=0.26, coat=0.35)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    place, far, fade, clear, join = (nodes.new(k) for k in ('ShaderNodeNewGeometry', 'ShaderNodeVectorMath', 'ShaderNodeMapRange', 'ShaderNodeBsdfTransparent', 'ShaderNodeMixShader'))
    far.operation = 'DISTANCE'
    far.inputs[1].default_value = (0, base, -2.2)
    fade.interpolation_type = 'SMOOTHSTEP'
    fade.inputs['From Min'].default_value, fade.inputs['From Max'].default_value = 5.0, 9.5
    links.new(place.outputs['Position'], far.inputs[0])
    links.new(far.outputs['Value'], fade.inputs['Value'])
    links.new(fade.outputs['Result'], join.inputs['Fac'])
    links.new(nodes['Principled BSDF'].outputs['BSDF'], join.inputs[1])
    links.new(clear.outputs['BSDF'], join.inputs[2])
    links.new(join.outputs['Shader'], nodes['Material Output'].inputs['Surface'])
    dress(bpy.context.object, mat, smooth=False)


# ---------- People ----------
UPRIGHT = Matrix.Rotation(math.radians(-90), 4, 'X')  # workers are modelled with Z up, the site with Y up
SLY = dict(skin='#d6a07c', hair='#1d1416', style='crop', beard='goatee', mouth='smirk', mouth_z=-0.275, mouth_width=1.08, brows=((-0.030, -24, 1.35), (0.030, 2, 1.35)),
           lids=((15, -44, 15), (34, -44, -3)), gaze=(12, 2), nose=(1.02, 1.25, 0.020), jaw=0.15, iris='#b8571c', shirt='#3a3440', vest='#a8472a', scarf='#2b1f2b')


def hold_pipe(shirt, bare, gloves):
    """One arm out to the side, showing off a pipe that is already splitting."""
    side = 1
    hold, up = Vector((side * 0.70, -0.52, -1.02)), Vector((side * 0.32, 0.46, 0.83)).normalized()
    wrist = Vector((side * 0.84, -0.34, -1.20))
    crew.arm((side * 0.60, 0.02, -0.88), (side * 0.99, -0.06, -1.40), wrist, shirt, bare)
    crew.grip(hold, up, wrist, 0.150, gloves)
    with crew.Gather() as tool:
        crew.cracked_pipe()
    tool.place(hold + up * 0.40, (0, 0, 0), 1.0)
    tool.pivot.rotation_mode = 'QUATERNION'
    tool.pivot.rotation_quaternion = up.to_track_quat('Z', 'Y') @ crew.Euler((0, 0, math.radians(180))).to_quaternion()


def people(cast):
    """[(who, x, z, size, turn)]: honest workers, and the one who is not."""
    folk = {
        'shout': dict(who=dict(crew.PEOPLE[2], mouth='laugh', gaze=(-14, -8)), hat=crew.HATS[2], head=(8, 4, -10), arms=('high', 'high'), trousers='#4c4a3a'),
        'cheer': dict(who=dict(crew.PEOPLE[6]), hat=crew.HATS[6], head=(2, -4, 6), arms=('hip', 'thumb')),
        'watch': dict(who=dict(crew.PEOPLE[3]), hat=crew.HATS[1], head=(4, 4, 10), arms=('hip', 'up'), trousers='#3a3f52'),
        'saboteur': dict(who=SLY, hat='#ffc24a', head=(4, 4, -8), arms=('hip', None), glove=crew.TAR, hat_turn=(-4, -11, 0), prop=hold_pipe, trousers='#2c2833'),
    }
    for name, x, z, size, turn in cast:
        with staged(shift(x, SURFACE + 0.02, z), UPRIGHT):
            crew.figure(at=(0, 0, 0), scale=size, turn=turn, **folk[name])
        if name == 'saboteur':
            for dx, dy, dz, power in ((0.95, 1.75, 1.6, 9), (1.3, 2.3, -0.9, 8)):
                light('POINT', (x + dx * size, SURFACE + dy * size, z + dz * size), power, (1.0, 0.13, 0.03), 1).data.shadow_soft_size = 0.08


def diorama(name, width, height, *, wells, wet, dry, burst, hidden, hung, base, camera, target, lens, cast, horizon, moon, sides=5.0):
    reset()
    borrow()
    scene = bpy.context.scene
    scene.render.film_transparent = False
    scene.cycles.samples = 40 if DRAFT else 300
    scene.cycles.max_bounces = 6
    scene.cycles.sample_clamp_indirect = 4
    crew.LIFT['hat'] = 0.10
    people(cast)
    block = Block(-sides, sides, base, 4.3)

    spots = [(c, SURFACE + 0.5 - r) for c, r in (*wet, *dry)]

    def hollow(x, y):
        near = np.full(x.shape, 9.0)
        for (c, r), (kind, turn) in (*wet.items(), *dry.items()):
            cx, cy = c, SURFACE + 0.5 - r
            for ends in pipes.SHAPES[kind]:
                for side in pipes.sides(pipes.rotate(ends, turn)):
                    way = pipes.WAY[side]
                    near = np.minimum(near, ground.polyline_distance(x, y, [(cx, cy), (cx + way.x * 0.5, cy + way.y * 0.5)]))
        cut = 1 - smooth(0.30, 0.44, near + 0.05 * fbm(x * 3, y * 3, 44, 2))
        for wx, wy, size, _ in wells:
            cut = np.maximum(cut, 0.55 * (1 - smooth(0.50 * size, 0.66 * size, np.hypot(x - wx, y - wy))))
        return cut
    block.build(hollow)
    water = network(wet, dry)
    for wx, wy, size, state in wells:
        with staged(shift(wx, wy, 0.0), grow(size)):
            ground.well(state)
        if state == 'spring':
            light('POINT', (wx, wy, 1.25), 120, (0.12, 0.80, 0.95), 1).data.shadow_soft_size = 0.35
            taper([(wx, wy + 0.62, 0.0), (wx, wy + 0.34, 0.02), (wx + 0.01, wy + 0.10, 0.06)], [0.10, 0.066, 0.050], water, 8)

    # Pump wheel, and the feed coming down from the tank.
    with staged(shift(0, SURFACE - 0.5)):
        pipes.wheel(0)
    back, big = -0.72, 1.22
    plumber = Plumber(0.150, water)
    feed = Run([(0, SURFACE + 0.42, back), (0, SURFACE + 0.42, 0.0), (0, SURFACE - 0.02, 0.0)], 0.26)
    tube(feed.points, 0.150, stuff('copper'), resolution=16)
    for s in (0.25, feed.length - 0.10):
        spot, way = feed.at(s)
        cylinder(0.205, 0.05, spot, way, stuff('copper'), 0.010)
        ring(0.158, 0.016, spot + way * 0.05, way, stuff('brass'))
    with staged(shift(0, SURFACE + 0.65 * big - 0.02, back), grow(big)):
        ground.tank()
        glass = [obj for obj in bpy.data.objects if obj.is_holdout]
        cx, cy, ww, wh = ground.WINDOW
        front = 0.42 + 0.055
        for obj in glass:
            obj.is_holdout = False
            obj.data.materials.clear()
            obj.data.materials.append(ember(srgb('#2a1622'), 0.6))
        nx, ny = 120, 60
        u, v = np.meshgrid(np.linspace(-ww / 2, ww / 2, nx), np.linspace(-wh / 2, wh / 2, ny))
        level = 0.13 + 0.012 * np.sin(u * 14) + 0.006 * np.sin(u * 31 + 1)
        t = np.clip((v + wh / 2) / (level + wh / 2), 0, 1)
        glow = mix(np.array(srgb('#0b7d9c')), np.array(srgb('#5fe9ff')), t ** 1.4) * (1.0 + 0.35 * fbm(u * 7, v * 9, 5, 3))[..., None]
        glow += np.exp(-((v - level + 0.012) / 0.012) ** 2)[..., None] * np.array(srgb('#e8ffff')) * 0.9
        body = painted('tank-water', glow=True)
        body.node_tree.nodes['Emission'].inputs['Strength'].default_value = 1.7
        inset = 0.95 - 0.055 * smooth(0.80, 1.0, np.abs(v) / (wh / 2))
        sheet('tank-water', cx + u * inset, cy + v * 0.985, np.full_like(u, front + 0.0135), glow, body, keep=v < level)
    light('POINT', (0, SURFACE + 0.95, 0.35), 26, (0.25, 0.82, 1.0), 1).data.shadow_soft_size = 0.3

    # The burst.
    bx, by = burst
    with staged(shift(bx, by, 0.10), grow(1.55)):
        pipes.burst()
    spray((bx, by, 0.24), 7, 40, 1.30, (-0.50, 0.34, 0.50), 0.040, 90)
    light('POINT', (bx - 0.3, by + 0.2, 1.0), 26, (0.25, 0.86, 1.0), 1).data.shadow_soft_size = 0.25
    light('POINT', (bx + 0.42, by - 0.42, 0.75), 44, (1.0, 0.12, 0.035), 1).data.shadow_soft_size = 0.1
    # The next one to go: a red split hiding on the middle branch.
    if hidden:
        hx, hy = hidden
        fracture(Run([(hx, hy + 0.37, 0), (hx, hy - 0.37, 0)]), 0.37, pipes.GLASS + 0.004, ember((1.0, 0.07, 0.015), 2.0), ember((1.0, 0.55, 0.22), 3.0), reach=0.26, fat=0.020)
        light('POINT', (hx, hy, 0.5), 3.5, (1.0, 0.12, 0.03), 1).data.shadow_soft_size = 0.1

    # Things in the soil.
    rng = shuffled(6)
    for x, y, radius, seed in ((-4.35, 1.25, 0.26, 3), (4.30, 1.75, 0.30, 5), (1.15, 0.55, 0.22, 7), (-0.95, -0.35, 0.18, 9), (4.55, -0.55, 0.24, 11), (-4.55, -0.25, 0.20, 13), (1.45, -1.25, 0.20, 15)):
        if y > base + 0.3 and min(math.hypot(x - a, y - b) for a, b in spots) > 0.62:
            stone = rock(radius, (x, y, ground.soil(x, y) - 0.02), stuff('stone', color=srgb('#8d7768'), vary=0.22, grain=4, bump=0.7, bump_scale=9, dirt=srgb('#2a1a16')), seed=seed, squash=(1.0, 0.82, 0.72), rough=0.34)
            stone.rotation_euler = (0, 0, seed * 1.7)
    ground.ammonite(-3.70, 1.95, 0.30, 0.10)
    for x, spread, depth in ((-3.7, 0.55, 1.0), (4.15, 0.5, 1.2), (-0.62, 0.35, 0.55)):
        ground.roots(x, spread, depth, rng)
    for x, y, size, facing, code, seed in ((4.45, base + 0.42, 0.52, 115, '#9a6bff', 5), (1.72, base + 0.30, 0.40, 80, '#2fd7e6', 8), (-1.75, base + 0.28, 0.46, 95, '#9a6bff', 12), (-4.6, base + 0.36, 0.44, 60, '#2fd7e6', 15)):
        ground.crystals(x, y, size, math.radians(facing), code, seed, 7, 0.9, 2.2)

    # Camp on the surface; z is how far back it stands.
    ground.tent(3.75, 1.35, 0.90, -2.75, 24)
    ground.windpump(-3.75, -2.7)
    with staged(shift(-2.35, SURFACE, -1.95), grow(1.45), shift(0, -SURFACE, 0)):
        ground.rig(0, 0)
    ground.spare_pipes(4.10, -0.95)
    ground.crate(2.02, 0.36, -1.45, 0.35)
    ground.crate(2.45, 0.28, -1.55, -0.3)
    ground.crate(2.05, 0.25, -1.42, 0.8, SURFACE + 0.45)
    ground.barrel(1.66, 0.34, -1.75)
    ground.barrel(-4.35, 0.32, -0.85)
    ground.cactus(4.55, 0.95, -3.35)
    ground.cactus(-4.55, 0.70, -2.0, ((1, 0.42, 0.28),))
    for x, z, size in ((-3.2, -0.55, 0.20), (1.05, -0.40, 0.15), (3.35, -0.50, 0.17), (-1.35, -0.45, 0.14), (4.75, -1.9, 0.22), (0.9, -3.6, 0.24), (-1.2, -3.2, 0.22)):
        ground.scrub(x, size, rng, z)
    # Lanterns: some on posts, two hung over the cut so that warm light runs down the layers.
    for x, z, y, power in ((1.95, -0.62, 0.72, 10), (-1.95, -0.85, 0.72, 10), (4.45, -0.80, 0.72, 9), (-4.35, -1.55, 0.66, 8)):
        with staged(shift(x, SURFACE + y, z), grow(1.9)):
            ground.lantern(0, 0, 0, power / 1.9)
        taper([(x + 0.13, SURFACE - 0.02, z), (x + 0.13, SURFACE + y + 0.24, z), (x, SURFACE + y + 0.25, z)], [0.028, 0.024, 0.018], stuff('wood'), 4)
    for x, y in hung:
        with staged(shift(x, y, 0.30), grow(1.9)):
            ground.lantern(0, 0, 0, 26)
        taper([(x, SURFACE + 0.05, -0.18), (x, SURFACE + 0.09, 0.10), (x, SURFACE + 0.06, 0.30), (x, y + 0.16, 0.30)], [0.026, 0.026, 0.022, 0.010], stuff('iron'), 4)
    for x, z, radius in ((-2.9, -0.35, 0.09), (0.62, -0.30, 0.07), (2.95, -0.32, 0.10), (4.7, -0.55, 0.12), (-4.75, -0.45, 0.11), (-0.8, -1.9, 0.12), (1.2, -2.8, 0.14)):
        rock(radius, (x, SURFACE + radius * 0.25, z), stuff('stone', color=srgb('#a08270')), seed=int(x * 10), squash=(1.2, 0.8, 0.9))

    # Night: cool moon from the top left, a warm glow behind, and just enough front fill to read the strata.
    view = look(camera, target, lens, width, height)
    backdrop(view, horizon, *moon)
    stage_floor(base)
    world = bpy.data.worlds.new('night')
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.13, 0.12, 0.26, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.62
    light('SUN', (-6, 9, 9), 2.1, (0.70, 0.80, 1.0), math.radians(4))
    light('AREA', (-7, 7, 10), 800, (1.0, 0.86, 0.72), 5, target=(0, 1.5, 0))
    light('AREA', (2, 2.5, 14), 260, (0.80, 0.78, 1.0), 7, target=(0, 0.5, 0))
    light('AREA', (9, 6, -7), 900, (1.0, 0.46, 0.36), 5, target=(1, 3.5, -1))
    light('AREA', (11, 0.5, 4), 180, (0.42, 0.55, 1.0), 4, target=(4, 1, -2))
    view.data.dof.use_dof = True
    view.data.dof.focus_distance = (Vector((0.5, 1.5, 0.1)) - Vector(camera)).length
    view.data.dof.aperture_fstop = 0.75
    if DRAFT:
        scene.render.resolution_percentage = 60
    finish_night(render(name))


def finish_night(path):
    """Bloom around the lights and water, and a gentle vignette."""
    data = pixels(path)
    height, width = data.shape[:2]
    colour = np.clip(data[..., :3], 0, 1) ** 2.2
    bright = np.clip(colour.max(-1) - 0.42, 0, 1)[..., None] * colour / (colour.max(-1)[..., None] + 1e-4)
    for share, amount in ((0.004, 0.38), (0.014, 0.34), (0.045, 0.42)):
        colour += amount * np.stack([blur(bright[..., k], width * share) for k in range(3)], -1)
    v, u = np.mgrid[-1:1:height * 1j, -1:1:width * 1j]
    colour *= (1 - 0.30 * np.clip(np.hypot(u * 0.92, v * 0.92) - 0.55, 0, 1))[..., None]
    shown = np.clip(colour / (1 + 0.10 * colour), 0, 1) ** (1 / 2.2)
    data[..., :3] = shown + 0.20 * (shown * shown * (3 - 2 * shown) - shown)
    data[..., 3] = 1
    store(path, data)


def hero():
    low = -0.95
    diorama('hero', 1200, 760, base=-1.75,
            wells=[(-3.20, low, 1.16, 'closed'), (0.0, low, 1.16, 'closed'), (3.0, low, 1.36, 'spring')],
            wet={(0, 1): ('cross', 0), (1, 1): ('straight', 1), (2, 1): ('bend', 2), (2, 2): ('straight', 0), (2, 3): ('bend', 0), (3, 3): ('bend', 2), (3, 4): ('straight', 0),
                 (-1, 1): ('straight', 1), (-2, 1): ('bend', 1), (-2, 2): ('straight', 0), (-2, 3): ('straight', 0), (0, 2): ('straight', 0), (0, 3): ('straight', 0)},
            dry={(-2, 4): ('bend', 3), (-3, 4): ('straight', 1)},
            burst=(-2.0, SURFACE + 0.5 - 3), hidden=(0, SURFACE + 0.5 - 3), hung=[(-3.45, 2.72), (3.75, 2.55)],
            cast=[('shout', -1.30, -0.42, 0.33, -18), ('cheer', 1.42, -0.50, 0.33, 8), ('saboteur', 2.72, -0.46, 0.38, -8), ('watch', -3.10, -0.75, 0.32, 14)],
            horizon=0.31, moon=((0.105, 0.135), 0.042), camera=(7.4, 7.4, 23.5), target=(0.35, 2.05, -0.6), lens=61)


def tile():
    low = SURFACE + 0.5 - 2.95
    diorama('tile', 760, 300, base=0.30,
            wells=[(-3.70, low + 0.15, 1.0, 'closed'), (0.0, low + 0.10, 1.05, 'closed'), (3.0, low + 0.04, 1.30, 'spring')],
            wet={(0, 1): ('cross', 0), (1, 1): ('straight', 1), (2, 1): ('straight', 1), (3, 1): ('bend', 2), (3, 2): ('straight', 0),
                 (-1, 1): ('straight', 1), (-2, 1): ('bend', 1), (-2, 2): ('straight', 0)},
            dry={(-2, 3): ('bend', 3)},
            burst=(-2.0, SURFACE + 0.5 - 2), hidden=None, hung=[(4.3, 2.75)],
            cast=[('shout', -1.42, -0.40, 0.41, -18), ('saboteur', 2.42, -0.46, 0.45, -8)],
            horizon=0.30, moon=((0.075, 0.24), 0.034), camera=(5.6, 7.2, 23.5), target=(0.1, 2.66, -0.6), lens=69)


if __name__ == '__main__':
    for name, make in (('logo', logo), ('hero', hero), ('tile', tile)):
        if wanted(name):
            make()
