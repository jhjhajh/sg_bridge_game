"""Tool items, the two card faces, the padlock chains and the pointing glove.

Every item is modelled lying flat and facing the camera, then posed so that its thickness catches the light.
    blender -b -P art/slowleak/tools.py -- [name ...] [--draft]
"""
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *  # noqa: E402,F403
import numpy as np  # noqa: E402
from mathutils import noise as perlin  # noqa: E402

FRAME = 1.6  # squares across a tool sprite: 256 px


# ---------- Shapes ----------
def rounded(corners, radius, steps=7):
    """An outline through `corners` with each one rounded off; `radius` is one number or one per corner."""
    out, count = [], len(corners)
    for i, corner in enumerate(corners):
        r = radius[i] if isinstance(radius, (list, tuple)) else radius
        here = Vector(corner)
        back, ahead = Vector(corners[i - 1]) - here, Vector(corners[(i + 1) % count]) - here
        angle = back.angle(ahead)
        if r <= 0 or angle > math.pi - 0.02:
            out.append(tuple(here))
            continue
        cut = min(r / math.tan(angle / 2), back.length * 0.49, ahead.length * 0.49)
        r = cut * math.tan(angle / 2)
        center = here + (back.normalized() + ahead.normalized()).normalized() * (r / math.sin(angle / 2))
        first, last = here + back.normalized() * cut - center, here + ahead.normalized() * cut - center
        start = math.atan2(first.y, first.x)
        sweep = (math.atan2(last.y, last.x) - start + math.pi) % (2 * math.pi) - math.pi
        out += [(center.x + r * math.cos(start + sweep * k / steps), center.y + r * math.sin(start + sweep * k / steps)) for k in range(steps + 1)]
    return out


def disc(radius, center=(0, 0), steps=48):
    return [(center[0] + radius * math.cos(2 * math.pi * i / steps), center[1] + radius * math.sin(2 * math.pi * i / steps)) for i in range(steps)]


def rectangle(width, height, center=(0, 0), radius=0.05):
    x, y = width / 2, height / 2
    return rounded([(center[0] - x, center[1] - y), (center[0] + x, center[1] - y), (center[0] + x, center[1] + y), (center[0] - x, center[1] + y)], radius)


def as_mesh(obj):
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target='MESH')
    return bpy.context.object


def slab(outlines, depth, mat, bevel=0.015, z=0.0, smooth=True):
    """A flat shape with thickness and rolled edges. The first outline is its edge, any others are holes."""
    curve = bpy.data.curves.new('slab', 'CURVE')
    curve.dimensions, curve.fill_mode = '2D', 'BOTH'
    curve.extrude = max(0.0005, depth / 2 - bevel)
    curve.bevel_depth, curve.bevel_resolution = bevel, 4
    for outline in outlines:
        spline = curve.splines.new('POLY')
        spline.points.add(len(outline) - 1)
        for point, (x, y) in zip(spline.points, outline):
            point.co = (x, y, 0, 1)
        spline.use_cyclic_u = True
    obj = bpy.data.objects.new('slab', curve)
    obj.location.z = z
    bpy.context.collection.objects.link(obj)
    return dress(as_mesh(obj), mat, smooth=smooth)


def flowing(points, steps=10):
    """A smooth line through a few points (Catmull-Rom)."""
    p = [Vector(point) for point in points]
    p = [p[0] * 2 - p[1], *p, p[-1] * 2 - p[-2]]
    out = []
    for i in range(1, len(p) - 2):
        for k in range(steps):
            t = k / steps
            out.append(tuple(0.5 * (2 * p[i] + (p[i + 1] - p[i - 1]) * t + (2 * p[i - 1] - 5 * p[i] + 4 * p[i + 1] - p[i + 2]) * t ** 2
                                    + (3 * p[i] - p[i - 1] - 3 * p[i + 1] + p[i + 2]) * t ** 3)))
    return [*out, tuple(p[-2])]


def limb(points, radii, mat, knobbly=0.0, seed=0, resolution=10):
    """A tube whose thickness changes along its length, optionally gnarled like a branch."""
    curve = bpy.data.curves.new('limb', 'CURVE')
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution, curve.use_fill_caps = '3D', 1.0, resolution, True
    spline = curve.splines.new('POLY')
    spline.points.add(len(points) - 1)
    for i, (target, point) in enumerate(zip(spline.points, points)):
        target.co = (*point, 1)
        place = i / (len(points) - 1) * (len(radii) - 1)
        low = min(int(place), len(radii) - 2)
        target.radius = radii[low] + (radii[low + 1] - radii[low]) * (place - low)
    obj = bpy.data.objects.new('limb', curve)
    bpy.context.collection.objects.link(obj)
    obj = as_mesh(obj)
    if knobbly:
        shift = Vector((seed * 3.7, seed * 1.9, 0))
        normals = [vertex.normal.copy() for vertex in obj.data.vertices]
        for vertex, normal in zip(obj.data.vertices, normals):
            vertex.co += normal * knobbly * (perlin.fractal(vertex.co * 7 + shift, 1.0, 2.0, 3) + 0.4 * perlin.noise(vertex.co * 26 + shift))
    return dress(obj, mat)


def melt(objects, mat, voxel=0.011, rounds=6):
    """Fuse overlapping lumps into one skin."""
    bpy.ops.object.select_all(action='DESELECT')
    for obj in objects:
        obj.select_set(True)
        obj.modifiers.clear()
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.join()
    obj = bpy.context.object
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    remesh = obj.modifiers.new('remesh', 'REMESH')
    remesh.mode, remesh.voxel_size = 'VOXEL', voxel
    relax = obj.modifiers.new('relax', 'SMOOTH')
    relax.factor, relax.iterations = 0.5, rounds
    return dress(as_mesh(obj), mat)


# ---------- Surfaces ----------
def tap(mat, socket):
    """Whatever currently feeds one input of the main shader: a link, or its plain value."""
    target = mat.node_tree.nodes['Principled BSDF'].inputs[socket]
    return target, (target.links[0].from_socket if target.is_linked else None)


def blend(mat, factor, socket, value):
    """Fade one input of the main shader towards `value` where `factor` is high."""
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    target, source = tap(mat, socket)
    mix = nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA' if isinstance(value, tuple) else 'FLOAT'
    first, second = [s for s in mix.inputs if s.enabled and s.name == 'A'][0], [s for s in mix.inputs if s.enabled and s.name == 'B'][0]
    first.default_value = target.default_value
    second.default_value = (*value, 1) if isinstance(value, tuple) else value
    if source:
        links.new(source, first)
    links.new(factor, [s for s in mix.inputs if s.enabled and s.name == 'Factor'][0])
    links.new([s for s in mix.outputs if s.enabled][0], target)


def math_node(mat, operation, *values, clamp=False):
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    node = nodes.new('ShaderNodeMath')
    node.operation, node.use_clamp = operation, clamp
    for slot, value in zip(node.inputs, values):
        if isinstance(value, (int, float)):
            slot.default_value = value
        else:
            links.new(value, slot)
    return node.outputs['Value']


def worn(mat, color, metallic=1.0, rough=0.25, radius=0.035, amount=1.0, grain=16.0, reach=7.0, patchiness=2.6):
    """Rub the surface back to something brighter along its edges, unevenly, as handling does."""
    if mat.get('worn'):
        return mat
    mat['worn'] = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    edge, facts, compare, spots, coords = (nodes.new(kind) for kind in (
        'ShaderNodeBevel', 'ShaderNodeNewGeometry', 'ShaderNodeVectorMath', 'ShaderNodeTexNoise', 'ShaderNodeTexCoord'))
    edge.samples = 8
    edge.inputs['Radius'].default_value = radius
    compare.operation = 'DOT_PRODUCT'
    links.new(edge.outputs['Normal'], compare.inputs[0])
    links.new(facts.outputs['Normal'], compare.inputs[1])
    spots.inputs['Scale'].default_value, spots.inputs['Detail'].default_value = grain, 7
    links.new(coords.outputs['Object'], spots.inputs['Vector'])
    bend = math_node(mat, 'MULTIPLY', math_node(mat, 'SUBTRACT', 1.0, compare.outputs['Value']), reach)
    patchy = math_node(mat, 'MULTIPLY', math_node(mat, 'SUBTRACT', spots.outputs['Fac'], 0.60), patchiness)
    mask = math_node(mat, 'MULTIPLY', math_node(mat, 'ADD', bend, patchy, clamp=True), amount, clamp=True)
    for socket, value in (('Base Color', color), ('Metallic', metallic), ('Roughness', rough)):
        blend(mat, mask, socket, value)
    return mat


def scratched(mat, strength=0.25, scale=34.0):
    """Fine directional scuffs in the shine."""
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    coords, stretch, lines = nodes.new('ShaderNodeTexCoord'), nodes.new('ShaderNodeMapping'), nodes.new('ShaderNodeTexNoise')
    stretch.inputs['Rotation'].default_value = (0, 0, 0.6)
    stretch.inputs['Scale'].default_value = (1, 14, 1)
    lines.inputs['Scale'].default_value, lines.inputs['Detail'].default_value = scale / 6, 5
    links.new(coords.outputs['Object'], stretch.inputs['Vector'])
    links.new(stretch.outputs['Vector'], lines.inputs['Vector'])
    blend(mat, math_node(mat, 'MULTIPLY', math_node(mat, 'SUBTRACT', lines.outputs['Fac'], 0.56), strength * 12, clamp=True), 'Roughness', 0.62)
    return mat


def leather(name, color, grain=46.0, wrinkle=0.45, rough=0.5, dirt=(0.05, 0.02, 0.01)):
    mat = material(name, color, rough=rough, vary=0.3, grain=5, dirt=dirt, dirt_amount=0.8, sheen=0.15)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    coords, cells, folds, total, bumps = (nodes.new(kind) for kind in (
        'ShaderNodeTexCoord', 'ShaderNodeTexVoronoi', 'ShaderNodeTexNoise', 'ShaderNodeMath', 'ShaderNodeBump'))
    cells.inputs['Scale'].default_value = grain
    folds.inputs['Scale'].default_value, folds.inputs['Detail'].default_value = grain / 7, 6
    links.new(coords.outputs['Object'], cells.inputs['Vector'])
    links.new(coords.outputs['Object'], folds.inputs['Vector'])
    total.operation = 'MULTIPLY_ADD'
    links.new(folds.outputs['Fac'], total.inputs[0])
    total.inputs[1].default_value = 1.6
    links.new(cells.outputs['Distance'], total.inputs[2])
    bumps.inputs['Strength'].default_value, bumps.inputs['Distance'].default_value = wrinkle, 0.012
    links.new(total.outputs['Value'], bumps.inputs['Height'])
    links.new(bumps.outputs['Normal'], nodes['Principled BSDF'].inputs['Normal'])
    return mat


def brass(**changes):
    return worn(stuff('brass', **changes), (1.0, 0.80, 0.42), 1.0, 0.16)


def bronze():
    return stuff('brass', color=(0.42, 0.22, 0.07), rough=0.42, bump=0.35, bump_scale=30)


def steel(**changes):
    return scratched(worn(stuff('steel', **{'vary': 0.05, **changes}), (0.92, 0.95, 1.0), 1.0, 0.18, patchiness=0.6), 0.12)


def painted(color):
    """Enamel over steel, chipped along the edges."""
    return worn(stuff('enamel', color=color), (0.70, 0.72, 0.75), 1.0, 0.35, radius=0.03, reach=6.0, grain=20)


def timber(name, dark, pale, rough=0.5):
    """Wood whose streaks run along Y, the way every branch and handle here is built."""
    mat = material(name, dark, rough=rough, dirt=(0.018, 0.008, 0.004), dirt_amount=0.9)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    coords, stretch, streaks, colors, bumps = (nodes.new(kind) for kind in (
        'ShaderNodeTexCoord', 'ShaderNodeMapping', 'ShaderNodeTexNoise', 'ShaderNodeValToRGB', 'ShaderNodeBump'))
    stretch.inputs['Scale'].default_value = (1, 0.13, 1)
    streaks.inputs['Scale'].default_value, streaks.inputs['Detail'].default_value, streaks.inputs['Distortion'].default_value = 26, 6, 1.2
    links.new(coords.outputs['Object'], stretch.inputs['Vector'])
    links.new(stretch.outputs['Vector'], streaks.inputs['Vector'])
    links.new(streaks.outputs['Fac'], colors.inputs['Fac'])
    colors.color_ramp.elements[0].position, colors.color_ramp.elements[0].color = 0.36, (*dark, 1)
    colors.color_ramp.elements[1].position, colors.color_ramp.elements[1].color = 0.66, (*pale, 1)
    target, source = tap(mat, 'Base Color')
    source.node.inputs[[i for i, slot in enumerate(source.node.inputs) if slot.enabled and slot.name == 'A'][0]].default_value = (*dark, 1)
    links.new(colors.outputs['Color'], [slot for slot in source.node.inputs if slot.enabled and slot.name == 'A'][0])
    bumps.inputs['Strength'].default_value, bumps.inputs['Distance'].default_value = 0.65, 0.02
    links.new(streaks.outputs['Fac'], bumps.inputs['Height'])
    links.new(bumps.outputs['Normal'], nodes['Principled BSDF'].inputs['Normal'])
    return mat


# ---------- Staging ----------
def parts_of(build, *args, **options):
    before = set(bpy.data.objects)
    build(*args, **options)
    return [obj for obj in bpy.data.objects if obj not in before]


def reach_of(parts):
    """World-space limits of finished parts, modifiers included."""
    bpy.context.view_layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    low, high = np.full(3, 9.0), np.full(3, -9.0)
    for part in parts:
        if part.type != 'MESH':
            continue
        ready = part.evaluated_get(graph)
        mesh = ready.to_mesh()
        spots = np.empty(len(mesh.vertices) * 3, np.float32)
        mesh.vertices.foreach_get('co', spots)
        world = np.array(ready.matrix_world)
        spots = spots.reshape(-1, 3) @ world[:3, :3].T + world[:3, 3]
        low, high = np.minimum(low, spots.min(0)), np.maximum(high, spots.max(0))
        ready.to_mesh_clear()
    return low, high


def pose(parts, spin=0.0, lean=0.0, turn=0.0, fill=1.36, center=(0, 0)):
    """Spin an item, tip it so its sides show, size it to the frame and rest it on the table at z = 0."""
    stand = bpy.data.objects.new('pose', None)
    bpy.context.collection.objects.link(stand)
    for part in parts:
        if part.parent is None:
            part.parent = stand
    stand.rotation_mode = 'ZYX'
    stand.rotation_euler = tuple(math.radians(angle) for angle in (lean, turn, spin))
    low, high = reach_of(parts)
    stand.scale = (fill / max(high[0] - low[0], high[1] - low[1]),) * 3
    low, high = reach_of(parts)
    stand.location = (center[0] - (low[0] + high[0]) / 2, center[1] - (low[1] + high[1]) / 2, -low[2])
    return stand


def shoot(name, width=FRAME, height=None, table=True, soften=1.0, opaque=False, glow=None):
    """The item and the shadow it throws are rendered apart, then joined, so the shadow can fade out inside the frame.

    Finals are rendered at twice the size and averaged down, which keeps small highlights crisp.
    `glow` is an optional bloom: (world position, radius, colour, strength).
    """
    camera_top(width, height)
    bpy.context.scene.render.resolution_percentage = 100 if DRAFT else 200
    if table:  # an unseen warm table top, so metal has something bright to mirror
        bpy.ops.mesh.primitive_plane_add(size=6, location=(0, 0, -0.012))
        top = dress(bpy.context.object, material('table', (0.62, 0.53, 0.44), rough=0.9))
        top.visible_camera = False
    path = render(name)
    color, alpha = opened(path)
    rows, cols = alpha.shape[:2]
    y, x = np.mgrid[0:rows, 0:cols]
    border = np.clip(np.minimum(np.minimum(x, cols - 1 - x), np.minimum(y, rows - 1 - y))[..., None] / (0.10 * cols), 0, 1)
    if table:
        for obj in everything():
            obj.visible_camera = False
        top.hide_render = True
        shadow_catcher(-0.012)
        cast = render(f'{name}-cast')
        shade = np.clip((opened(cast)[1] - 0.14) / 0.86, 0, 1) * soften * border ** 1.5
        os.remove(cast)
        alpha = alpha + shade * (1 - alpha)
    if glow:
        at, radius, tint, strength = glow
        away = np.hypot((x + 0.5) / cols * width - width / 2 - at.x, (y + 0.5) / rows * width - width / 2 - at.y)[..., None] / radius
        bloom = strength * np.clip(1 - away, 0, 1) ** 2.2 * border
        color, alpha = color + np.array(tint, np.float32) * bloom, 1 - (1 - alpha) * (1 - bloom)
    save(path, color, np.ones_like(alpha) if opaque else alpha, 1 if DRAFT else 2)


def opened(path):
    """A rendered file as linear colour, already multiplied by its opacity, and that opacity. Bottom row first."""
    image = bpy.data.images.load(path, check_existing=False)
    cols, rows = image.size
    data = np.empty(cols * rows * 4, np.float32)
    image.pixels.foreach_get(data)
    data = data.reshape(rows, cols, 4)
    color, alpha = data[..., :3], data[..., 3:]
    return np.where(color <= 0.04045, color / 12.92, ((color + 0.055) / 1.055) ** 2.4) * alpha, alpha


def save(path, color, alpha, shrink):
    rows, cols = alpha.shape[0] // shrink, alpha.shape[1] // shrink
    color, alpha = (part.reshape(rows, shrink, cols, shrink, -1).mean((1, 3)) for part in (color, alpha))
    color = np.clip(color / np.maximum(alpha, 1e-5), 0, 1)
    color = np.where(color <= 0.0031308, color * 12.92, 1.055 * color ** (1 / 2.4) - 0.055)
    out = bpy.data.images.new('finished', cols, rows, alpha=True)
    out.pixels.foreach_set(np.concatenate([color, alpha], -1).astype(np.float32).ravel())
    out.filepath_raw, out.file_format = path, 'PNG'
    out.save()


# ---------- Tools ----------
def padlock(simple=False):
    gold, dull, bare, dark = brass(), bronze(), steel(), material('keyhole', (0.004, 0.003, 0.004), rough=0.8)
    outline = [(-0.50, -0.44), (0.50, -0.44), (0.50, 0.32), (-0.50, 0.32)]
    slab([rounded(outline, [0.17, 0.17, 0.10, 0.10])], 0.40, gold, 0.05)
    slab([rounded([(x * 1.02, y * 1.02 - 0.001) for x, y in outline], [0.18, 0.18, 0.11, 0.11])], 0.05, stuff('iron'), 0.012)
    inner = [(x * 0.80, -0.06 + (y + 0.06) * 0.78) for x, y in outline]
    slab([rounded(inner, [0.11, 0.11, 0.06, 0.06])], 0.03, dull, 0.008, z=0.205)
    slab([rounded([(x * 1.06, -0.06 + (y + 0.06) * 1.06) for x, y in inner], [0.13, 0.13, 0.08, 0.08]),
          rounded([(x * 0.93, -0.06 + (y + 0.06) * 0.93) for x, y in inner], [0.09, 0.09, 0.05, 0.05])[::-1]], 0.06, gold, 0.014, z=0.212)
    slab([disc(0.175, (0, -0.05))], 0.05, bare, 0.016, z=0.235)
    ring(0.182, 0.024, (0, -0.05, 0.25), (0, 0, 1), gold)
    keyhole = [(0.060 * math.cos(a), -0.015 + 0.060 * math.sin(a)) for a in (math.radians(-58 + 296 * i / 28) for i in range(29))]
    slab([[*keyhole, (-0.062, -0.165), (0.062, -0.165)]], 0.012, dark, 0.003, z=0.266)
    if not simple:
        for x in (-0.315, 0.315):
            for y in (-0.285, 0.165):
                ball(0.040, (x, y, 0.232), gold, (1, 1, 0.7), 24)
    legs = 0.285
    tube([(-legs, 0.20, 0), (-legs, 0.52, 0), *arc((0, 0.52), legs, 180, 0, 36), (legs, 0.20, 0)], 0.088, bare, resolution=14)
    for x in (-legs, legs):
        cylinder(0.130, 0.075, (x, 0.365, 0), (0, 1, 0), gold, bevel=0.018)
        ring(0.100, 0.020, (x, 0.405, 0), (0, 1, 0), stuff('iron'))


def tool_padlock():
    reset()
    studio()
    pose(parts_of(padlock), spin=9, lean=24, turn=-26, fill=1.34, center=(-0.03, 0.04))
    shoot('tool-padlock')


def key():
    gold, jewel = brass(rough=0.33, color=(1.0, 0.66, 0.22)), stuff('water', glow=0.7)
    middle = Vector((0, 0.60, 0))
    for angle in (90, 210, 330):
        way = Vector((math.cos(math.radians(angle)), math.sin(math.radians(angle)), 0))
        ring(0.172, 0.062, middle + way * 0.215, (0, 0, 1), gold)
        ball(0.062, middle + way * 0.445, gold, segments=32)
        ball(0.036, middle + way * 0.515, gold, segments=24)
    cylinder(0.125, 0.13, middle, (0, 0, 1), gold, bevel=0.03)
    ring(0.098, 0.020, middle + Vector((0, 0, 0.066)), (0, 0, 1), gold)
    ball(0.088, middle + Vector((0, 0, 0.055)), jewel, (1, 1, 0.55), 32)
    cylinder(0.088, 1.10, (0, -0.21, 0), (0, 1, 0), gold, bevel=0.01)
    for y, major, minor in ((0.315, 0.096, 0.048), (0.205, 0.088, 0.034), (0.130, 0.084, 0.024), (-0.22, 0.084, 0.030), (-0.78, 0.076, 0.034)):
        ring(major, minor, (0, y, 0), (0, 1, 0), gold)
    ball(0.080, (0, -0.84, 0), gold, segments=32)
    bit = [(-0.03, -0.28), (-0.47, -0.28), (-0.47, -0.42), (-0.31, -0.42), (-0.31, -0.51), (-0.47, -0.51),
           (-0.47, -0.74), (-0.345, -0.74), (-0.345, -0.635), (-0.215, -0.635), (-0.215, -0.74), (-0.03, -0.74)]
    slab([rounded(bit, 0.014, 3)], 0.15, gold, 0.020)


def tool_key():
    reset()
    studio()
    pose(parts_of(key), spin=40, lean=20, turn=-20, fill=1.40, center=(0, 0.02))
    shoot('tool-key')


def drop_crystal(center, size, mat):
    """A cut-glass water drop: pointed at the top, facets all round."""
    rows = [(0.00, 1.05), (0.42, 0.42), (0.80, -0.10), (0.92, -0.42), (0.62, -0.86), (0.0, -1.10)]
    spots, faces, sides = [], [], 8
    for level, (radius, y) in enumerate(rows):
        for k in range(sides):
            angle = 2 * math.pi * (k + 0.5 * (level % 2)) / sides
            spots.append((center[0] + size * radius * math.cos(angle), center[1] + size * y, center[2] + size * radius * math.sin(angle)))
    for level in range(len(rows) - 1):
        for k in range(sides):
            a, b = level * sides + k, level * sides + (k + 1) % sides
            c, d = a + sides, b + sides
            faces += [(a, b, c), (b, d, c)] if level % 2 else [(a, d, c), (a, b, d)]
    mesh = bpy.data.meshes.new('crystal')
    mesh.from_pydata(spots, [], faces)
    mesh.validate()
    obj = bpy.data.objects.new('crystal', mesh)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.modifiers.new('weld', 'WELD').merge_threshold = 0.0005
    return dress(obj, mat, smooth=False, bevel=size * 0.05, segments=2)


def crystal_glow():
    """Bright heart, deep rim, wet shine."""
    mat = material('crystal', (0.004, 0.14, 0.20), rough=0.04, coat=1.0)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    facing, ramp = nodes.new('ShaderNodeLayerWeight'), nodes.new('ShaderNodeValToRGB')
    facing.inputs['Blend'].default_value = 0.45
    ramp.color_ramp.elements[0].color = (0.55, 1.0, 0.98, 1)
    ramp.color_ramp.elements[1].color = (0.0, 0.030, 0.12, 1)
    for place, color in ((0.10, (0.12, 0.90, 0.98, 1)), (0.30, (0.01, 0.42, 0.62, 1)), (0.55, (0.0, 0.16, 0.34, 1))):
        ramp.color_ramp.elements.new(place).color = color
    links.new(facing.outputs['Facing'], ramp.inputs['Fac'])
    shader = nodes['Principled BSDF']
    links.new(ramp.outputs['Color'], shader.inputs['Emission Color'])
    shader.inputs['Emission Strength'].default_value = 1.25
    return mat


def rod():
    bark = timber('bark', (0.060, 0.022, 0.008), (0.330, 0.145, 0.050))
    pale = material('cut wood', (0.52, 0.30, 0.12), rough=0.6, vary=0.15, grain=20)
    hide, copper, gold = leather('grip', (0.24, 0.018, 0.012), 60, 0.5, 0.42), worn(stuff('copper'), (1.0, 0.62, 0.40)), brass()
    left = flowing([(0, -0.02, 0), (-0.17, 0.15, 0.02), (-0.36, 0.40, 0.05), (-0.52, 0.68, 0.03), (-0.61, 0.90, 0)])
    right = flowing([(0, -0.02, 0), (0.16, 0.16, 0.02), (0.36, 0.38, 0.05), (0.55, 0.64, 0.03), (0.66, 0.84, 0)])
    limb(left, [0.130, 0.108, 0.096, 0.092, 0.086], bark, 0.032, 1, 14)
    limb(right, [0.130, 0.106, 0.098, 0.092, 0.084], bark, 0.032, 2, 14)
    limb(flowing([(0, 0.10, 0), (0.015, -0.12, 0.02), (-0.015, -0.26, 0), (0, -0.40, 0)]), [0.140, 0.122, 0.104, 0.090], bark, 0.032, 3, 14)
    for x, y, r in ((0.005, 0.07, 0.150), (-0.285, 0.30, 0.116), (0.265, 0.27, 0.112), (0.01, -0.20, 0.120)):
        rock(r, (x, y, 0.02), bark, seed=int(r * 1000), squash=(1, 1, 0.9), rough=0.20)
    limb([(0.02, -0.12, 0.04), (0.150, -0.045, 0.085), (0.205, 0.005, 0.10)], [0.066, 0.058, 0.054], bark, 0.012, 5)  # a trimmed twig
    ball(0.047, (0.209, 0.009, 0.102), pale, (1, 1, 1), 24)
    for path, sign in ((left, -1), (right, 1)):
        end = path[-14:]
        limb(end, [0.120, 0.124, 0.118], hide, 0.006, 7, 14)
        a, b = Vector(end[0]), Vector(end[-1])
        ring(0.112, 0.026, a, Vector(end[1]) - a, gold)
        ring(0.108, 0.026, b, b - Vector(end[-2]), gold)
        for i in range(1, 6):  # the lace wound round each grip
            j = i * 2 + 1
            ring(0.123, 0.0120, end[j], (Vector(end[j]) - Vector(end[j - 1])) + Vector((0.012 * sign, 0, 0.02)), stuff('dark'))
        ball(0.086, path[-1], pale, (1, 1, 1), 24)
    turns = 4
    tube([(0.100 * math.cos(t), -0.300 - 0.027 * t / (2 * math.pi), 0.100 * math.sin(t)) for t in (2 * math.pi * turns * i / 100 for i in range(101))], 0.0175, copper, resolution=5)
    cylinder(0.082, 0.09, (0, -0.445, 0), (0, 1, 0), copper, bevel=0.018)
    ring(0.082, 0.024, (0, -0.490, 0), (0, 1, 0), copper)
    drop_crystal((0, -0.735, 0), 0.235, crystal_glow())
    for angle in (25, 90, 155, 270):  # claws holding the drop
        x, z = math.cos(math.radians(angle)), math.sin(math.radians(angle))
        tube(flowing([(0.072 * x, -0.485, 0.072 * z), (0.155 * x, -0.585, 0.155 * z), (0.222 * x, -0.735, 0.222 * z)], 6), 0.0200, copper, resolution=5)


def tool_rod():
    reset()
    studio()
    stand = pose(parts_of(rod), spin=-7, lean=16, turn=-12, fill=1.44, center=(0, 0.02))
    bpy.context.view_layer.update()
    heart = stand.matrix_world @ Vector((0, -0.78, 0))
    lamp = light('POINT', heart + Vector((0.02, 0.16, 0.42)), 2.2, (0.12, 0.85, 1.0), 0.1)
    lamp.data.shadow_soft_size = 0.12
    shoot('tool-rod', glow=(heart, 0.40, (0.06, 0.72, 0.92), 0.70))


def wrench():
    """A pipe wrench, jaws opening to the left."""
    red, bare, nut = painted((0.56, 0.022, 0.012)), steel(), steel(color=(0.30, 0.33, 0.37))
    flip = lambda points: [(-x, y) for x, y in points][::-1]  # noqa: E731
    grip = [(-0.105, -1.10), (0.105, -1.10), (0.130, -0.40), (0.150, -0.10), (-0.150, -0.10), (-0.130, -0.40)]
    hole = disc(0.052, (0, -0.985), 28)[::-1]
    slab([rounded(grip, [0.10, 0.10, 0.05, 0.02, 0.02, 0.05]), hole], 0.10, painted((0.30, 0.012, 0.008)), 0.02)
    channel = rounded([(-0.052, -0.83), (0.052, -0.83), (0.076, -0.40), (-0.076, -0.40)], 0.035)[::-1]
    slab([rounded(grip, [0.10, 0.10, 0.05, 0.02, 0.02, 0.05]), channel, hole], 0.20, red, 0.030)
    ring(0.062, 0.016, (0, -0.985, 0.095), (0, 0, 1), bare)
    house = [(-0.215, -0.34), (0.18, -0.34), (0.30, -0.12), (0.30, -0.02), (-0.215, -0.02)]
    window = [(-0.140, -0.275), (0.105, -0.275), (0.105, -0.085), (-0.140, -0.085)]
    slab([flip(rounded(house, [0.06, 0.06, 0.06, 0.03, 0.05])), flip(rounded(window, 0.02))[::-1]], 0.27, red, 0.030)
    cylinder(0.158, 0.150, (0.018, -0.18, 0), (0, 1, 0), nut, bevel=0.016)  # the knurled adjusting nut
    for i in range(26):
        angle = 2 * math.pi * i / 26
        cylinder(0.0125, 0.135, (0.018 + 0.158 * math.cos(angle), -0.18, 0.158 * math.sin(angle)), (0, 1, 0), nut, bevel=0.003, vertices=8)
    hook = [(-0.120, -0.05), (0.045, -0.05), (0.045, 0.505), (0.385, 0.505), (0.475, 0.455), (0.535, 0.515), (0.500, 0.665), (0.300, 0.790), (0.020, 0.825), (-0.130, 0.700)]
    slab([flip(rounded(hook, [0.01, 0.01, 0.045, 0.03, 0.035, 0.04, 0.10, 0.20, 0.16, 0.14]))], 0.20, bare, 0.030)
    slab([flip(rounded([(-0.070, 0.02), (-0.005, 0.02), (-0.005, 0.50), (0.05, 0.585), (0.36, 0.585), (0.27, 0.70), (0.030, 0.750), (-0.070, 0.665)], [0.02, 0.02, 0.06, 0.05, 0.03, 0.08, 0.1, 0.08]))],
         0.02, nut, 0.007, z=0.100)
    heel = [(0.075, -0.06), (0.335, -0.06), (0.440, 0.02), (0.440, 0.150), (0.075, 0.150)]
    slab([flip(rounded(heel, [0.01, 0.05, 0.04, 0.015, 0.015]))], 0.20, bare, 0.024)
    for i in range(7):  # teeth
        x = 0.085 + 0.047 * i
        slab([flip([(x, 0.495), (x + 0.045, 0.495), (x + 0.030, 0.445)])], 0.18, nut, 0.004, smooth=False)
        slab([flip([(x, 0.160), (x + 0.045, 0.160), (x + 0.030, 0.210)][::-1])], 0.18, nut, 0.004, smooth=False)
    ball(0.036, (-0.225, -0.085, 0.132), bare, (1, 1, 0.6), 24)
    ball(0.036, (0.155, -0.295, 0.132), bare, (1, 1, 0.6), 24)


def tool_wrench():
    reset()
    studio()
    pose(parts_of(wrench), spin=-40, lean=14, turn=-16, fill=1.44, center=(-0.01, 0.02))
    shoot('tool-wrench')


def worker(at, size, z, skin, hat, coat=None):
    """The person on the card, in raised relief: shoulders, face and hard hat."""
    place = lambda points: [(at[0] + size * x, at[1] + size * y) for x, y in points]  # noqa: E731
    if coat:
        slab([place(rounded([(-0.31, -0.36), (0.31, -0.36), (0.285, -0.200), (0.13, -0.105), (-0.13, -0.105), (-0.285, -0.200)], [0.01, 0.01, 0.10, 0.06, 0.06, 0.10]))], 0.080, coat, 0.030, z=z)
        slab([place([(-0.075, -0.100), (0.0, -0.225), (0.075, -0.100)])], 0.10, hat, 0.012, z=z)
    slab([place(rounded([(-0.100, -0.115), (0.100, -0.115), (0.118, 0.035), (-0.118, 0.035)], [0.085, 0.085, 0.02, 0.02]))], 0.110, skin, 0.034, z=z + 0.01)
    for x in (-0.047, 0.047):
        ball(0.017 * size, (at[0] + size * x, at[1] - size * 0.012, z + 0.068), material('eye', (0.012, 0.008, 0.010), rough=0.2), (1, 1.25, 0.6), 20)
    slab([place([(0.140 * math.cos(math.radians(a)), 0.050 + 0.135 * math.sin(math.radians(a))) for a in range(0, 181, 10)])], 0.13, hat, 0.040, z=z + 0.02)
    slab([place(rounded([(-0.032, 0.06), (0.032, 0.06), (0.026, 0.198), (-0.026, 0.198)], 0.014))], 0.05, hat, 0.012, z=z + 0.085)
    slab([place(rounded([(-0.200, 0.022), (0.200, 0.022), (0.190, 0.066), (-0.190, 0.066)], 0.020))], 0.13, hat, 0.018, z=z + 0.035)


def badge():
    card = material('laminate', (0.66, 0.55, 0.38), rough=0.35, coat=0.6, vary=0.06, dirt=(0.16, 0.09, 0.05), dirt_amount=0.6)
    band, photo = painted((0.006, 0.115, 0.165)), material('photo', (0.012, 0.030, 0.115), rough=0.4, coat=0.4, vary=0.2)
    skin, coat = material('face', (0.52, 0.24, 0.12), rough=0.5, vary=0.05), material('coat', (0.02, 0.22, 0.30), rough=0.55, vary=0.1)
    gold, bare, ink, strap = brass(), steel(), material('ink', (0.030, 0.026, 0.040), rough=0.6), leather('strap', (0.30, 0.020, 0.012), 50, 0.3)
    helmet = material('helmet', (0.80, 0.36, 0.015), rough=0.3, coat=0.8, vary=0.05)
    slot = rounded([(-0.115, 0.475), (0.115, 0.475), (0.115, 0.525), (-0.115, 0.525)], 0.024)[::-1]
    slab([rectangle(0.92, 1.20, radius=0.09), slot], 0.075, card, 0.018)
    slab([rounded([(-0.45, 0.370), (0.45, 0.370), (0.45, 0.59), (-0.45, 0.59)], [0.01, 0.01, 0.08, 0.08]), slot], 0.03, band, 0.008, z=0.036)
    slab([rectangle(0.74, 0.70, (0, -0.02), 0.05)], 0.02, photo, 0.006, z=0.036)
    slab([rectangle(0.79, 0.75, (0, -0.02), 0.06), rectangle(0.72, 0.68, (0, -0.02), 0.045)[::-1]], 0.035, gold, 0.010, z=0.042)
    worker((-0.055, 0.00), 1.0, 0.055, skin, helmet, coat)
    for y, width in ((-0.470, 0.62), (-0.545, 0.40)):
        slab([rectangle(width, 0.042, (-(0.62 - width) / 2, y), 0.018)], 0.02, ink, 0.006, z=0.040)
    # Strap and spring clip.
    limb(flowing([(0, 0.50, -0.03), (0.0, 0.55, 0.06), (-0.02, 0.66, 0.07), (-0.10, 0.80, 0.05), (-0.20, 0.90, 0.02)]), [0.034, 0.038, 0.040, 0.040, 0.040], strap)
    slab([rectangle(0.20, 0.13, (-0.02, 0.665), 0.03)], 0.10, bare, 0.020, z=0.065)
    ring(0.052, 0.016, (0.0, 0.565, 0.055), (1, 0, 0.25), bare)
    # The magnifying glass that finds out who it really is: a larger copy of the face sits just under the glass.
    at, way = Vector((0.150, -0.125, 0.30)), Vector((0.70, -0.72, 0.0))
    slab([disc(0.300, at.xy, 64)], 0.02, material('close-up', (0.030, 0.150, 0.330), rough=0.4, vary=0.15, glow=0.10), 0.004, z=at.z - 0.05)
    worker((at.x - 0.005, at.y - 0.055), 1.36, at.z - 0.03, skin, helmet)
    ring(0.318, 0.050, at + Vector((0, 0, 0.05)), (0, 0, 1), gold)
    ring(0.284, 0.018, at + Vector((0, 0, 0.09)), (0, 0, 1), gold)
    pane = ball(0.300, at + Vector((0, 0, 0.06)), glass_front(0.9, (0.85, 0.97, 1.0)), (1, 1, 0.34), 64)
    pane.visible_shadow = False
    cylinder(0.056, 0.10, at + way * 0.40 + Vector((0, 0, 0.05)), way, gold, bevel=0.012)
    limb([at + way * t + Vector((0, 0, 0.05)) for t in (0.44, 0.53, 0.65, 0.80, 0.88)], [0.062, 0.080, 0.070, 0.086, 0.066], timber('handle', (0.050, 0.014, 0.006), (0.20, 0.062, 0.022)))
    ball(0.056, at + way * 0.89 + Vector((0, 0, 0.05)), gold, segments=32)


def tool_badge():
    reset()
    studio()
    pose(parts_of(badge), spin=9, lean=16, turn=-18, fill=1.46, center=(0, 0.01))
    shoot('tool-badge')


# ---------- Card faces ----------
CARD = (1.875, 2.25)  # 300 x 360 px


class Drawing:
    """Technical lines drawn as numbers, so the ink can fade and wear with the paper. One unit is one square."""
    def __init__(self, width, height, per):
        self.per, self.width, self.height = per, width, height
        y, x = np.mgrid[0:round(height * per), 0:round(width * per)].astype(np.float32)
        self.x, self.y = (x + 0.5) / per - width / 2, (y + 0.5) / per - height / 2
        self.ink = np.zeros_like(self.x)

    def put(self, distance, width, strength):
        self.ink = np.maximum(self.ink, strength * np.clip((width / 2 - distance) * self.per + 0.5, 0, 1))

    def line(self, a, b, width=0.008, strength=0.5, dash=None):
        ax, ay, dx, dy = a[0], a[1], b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dy)
        along = np.clip(((self.x - ax) * dx + (self.y - ay) * dy) / length ** 2, 0, 1)
        distance = np.hypot(self.x - ax - along * dx, self.y - ay - along * dy)
        if dash:
            distance = np.where((along * length) % sum(dash) < dash[0], distance, 9)
        self.put(distance, width, strength)

    def path(self, points, **style):
        for a, b in zip(points, points[1:]):
            self.line(a, b, **style)

    def circle(self, center, radius, width=0.008, strength=0.5, start=0, end=360):
        x, y = self.x - center[0], self.y - center[1]
        distance = np.abs(np.hypot(x, y) - radius)
        if end - start < 360:
            distance = np.where((np.degrees(np.arctan2(y, x)) - start) % 360 <= end - start, distance, 9)
        self.put(distance, width, strength)

    def measure(self, a, b, strength=0.4):
        """A dimension line with arrow heads."""
        self.line(a, b, 0.006, strength)
        way = Vector((b[0] - a[0], b[1] - a[1])).normalized()
        side = Vector((-way.y, way.x))
        for end, sign in ((a, 1), (b, -1)):
            for tilt in (-1, 1):
                self.line(end, (end[0] + sign * way.x * 0.05 + tilt * side.x * 0.018, end[1] + sign * way.y * 0.05 + tilt * side.y * 0.018), 0.008, strength)


def cloudy(shape, scale, seed, octaves=4):
    """Soft noise made by smoothly enlarging small random grids."""
    rng, total, weight = np.random.default_rng(seed), np.zeros(shape, np.float32), 0.0
    for octave in range(octaves):
        cells = max(2, round(scale * 2 ** octave))
        grid = rng.random((cells + 1, cells + 1)).astype(np.float32)
        v, u = np.linspace(0, cells - 1e-3, shape[0]), np.linspace(0, cells - 1e-3, shape[1])
        i, j = v.astype(int), u.astype(int)
        s, t = v - i, u - j
        s, t = (s * s * (3 - 2 * s))[:, None], (t * t * (3 - 2 * t))[None]
        layer = (grid[np.ix_(i, j)] * (1 - s) * (1 - t) + grid[np.ix_(i + 1, j)] * s * (1 - t) + grid[np.ix_(i, j + 1)] * (1 - s) * t + grid[np.ix_(i + 1, j + 1)] * s * t)
        total += layer * 0.5 ** octave
        weight += 0.5 ** octave
    return total / weight


def picture(name, rgb):
    """A numpy colour array (sRGB values, bottom row first) as a Blender image."""
    height, width, _ = rgb.shape
    image = bpy.data.images.new(name, width, height)
    image.pixels.foreach_set(np.concatenate([np.clip(rgb, 0, 1), np.ones((height, width, 1))], -1).astype(np.float32).ravel())
    image.pack()
    return image


def sheet(width, height, heights, mat):
    """A panel with its own relief: `heights` is a grid of z values, bottom row first."""
    rows, cols = heights.shape
    x, y = np.meshgrid(np.linspace(-width / 2, width / 2, cols), np.linspace(-height / 2, height / 2, rows))
    mesh = bpy.data.meshes.new('sheet')
    corner = (np.arange(rows - 1)[:, None] * cols + np.arange(cols - 1)).ravel()
    faces = np.stack([corner, corner + 1, corner + cols + 1, corner + cols], 1)
    mesh.from_pydata(np.stack([x, y, heights], -1).reshape(-1, 3).tolist(), [], faces.tolist())
    layer = mesh.uv_layers.new(name='uv')
    where = np.empty(len(mesh.loops), np.int64)
    mesh.loops.foreach_get('vertex_index', where)
    layer.data.foreach_set('uv', np.stack([(where % cols) / (cols - 1), (where // cols) / (rows - 1)], 1).astype(np.float32).ravel())
    obj = bpy.data.objects.new('sheet', mesh)
    bpy.context.collection.objects.link(obj)
    return dress(obj, mat)


def printed(name, image, rough=0.6, bump=0.3, bump_scale=120.0, coat=0.0):
    mat = material(name, (1, 1, 1), rough=rough, bump=bump, bump_scale=bump_scale, coat=coat)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    texture = nodes.new('ShaderNodeTexImage')
    texture.image, texture.interpolation = image, 'Cubic'
    links.new(texture.outputs['Color'], nodes['Principled BSDF'].inputs['Base Color'])
    return mat


def ramp(value, low, high):
    t = np.clip((value - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def card_pipe():
    """A creased blueprint. The label band along the bottom is dark, so it takes pale lettering."""
    reset()
    studio(0.62, 0.42)
    width, height = CARD
    ink = Drawing(width, height, 640)
    x, y = ink.x, ink.y
    for step, wide, strength in ((0.075, 0.004, 0.16), (0.375, 0.0065, 0.30)):
        for axis in (x, y):
            ink.put(np.abs((axis + step / 2) % step - step / 2), wide, strength)
    label = -height / 2 + 0.60
    calm = y < label
    ink.ink[calm] = 0
    faint = 0.44
    # Top left: a valve wheel, seen face on. Top right: a bend with its radius marked.
    for radius in (0.30, 0.26, 0.075, 0.045):
        ink.circle((-0.70, 0.86), radius, 0.008, faint)
    for angle in range(0, 360, 60):
        a = math.radians(angle + 14)
        ink.line((-0.70 + 0.075 * math.cos(a), 0.86 + 0.075 * math.sin(a)), (-0.70 + 0.26 * math.cos(a), 0.86 + 0.26 * math.sin(a)), 0.008, faint)
    ink.line((-1.05, 0.86), (-0.32, 0.86), 0.005, faint, (0.06, 0.02))
    ink.line((-0.70, 0.50), (-0.70, 1.10), 0.005, faint, (0.06, 0.02))
    for radius in (0.24, 0.36, 0.48):
        ink.circle((0.93, 1.12), radius, 0.008 if radius != 0.36 else 0.005, faint, 180, 270)
    ink.measure((0.93, 1.12), (0.93 - 0.48 * math.cos(math.radians(40)), 1.12 - 0.48 * math.sin(math.radians(40))), faint)
    # Sides: a pipe section with its flanges, and the usual measurements.
    for side in (-1, 1):
        ink.measure((side * 0.80, -0.38), (side * 0.80, 0.36), faint)
        for end in (-0.38, 0.36):
            ink.line((side * 0.70, end), (side * 0.86, end), 0.005, faint)
    for a, b in (((-0.84, -0.47), (-0.60, -0.47)), ((0.60, -0.47), (0.84, -0.47))):
        ink.measure(a, b, faint * 0.8)
    for inset, wide, strength in ((0.060, 0.012, 0.62), (0.092, 0.005, 0.42)):
        ink.put(np.abs(np.maximum(np.abs(x) - (width / 2 - inset), np.abs(y) - (height / 2 - inset))), wide, strength)
    ink.line((-width / 2 + 0.06, label), (width / 2 - 0.06, label), 0.012, 0.62)
    # Colour: indigo, uneven like a real print, rubbed pale along the folds and the border.
    cloud, fibre, spots = cloudy(x.shape, 5, 1), cloudy(x.shape, 90, 2, 3), cloudy(x.shape, 22, 3, 4)
    paper = np.stack([0.080 + 0.05 * cloud, 0.170 + 0.10 * cloud, 0.480 + 0.16 * cloud], -1)
    paper *= (0.93 + 0.14 * fibre)[..., None]
    paper[calm] *= 0.62
    fade = 0.65 + 0.5 * cloud
    paper += (np.array([0.80, 0.92, 1.0]) - paper) * (ink.ink * fade)[..., None]
    border = np.minimum(width / 2 - np.abs(x), height / 2 - np.abs(y))
    folds = np.minimum(np.abs(x - 0.02) + np.where(calm, 0.02, 0), np.abs(y - 0.30))
    rubbed = np.clip(ramp(0.026 - border + 0.045 * (spots - 0.5), 0, 0.040) * 0.60 + ramp(0.0050 - folds + 0.020 * (spots - 0.5), 0, 0.012) * 0.42, 0, 0.7)
    paper += (np.array([0.66, 0.74, 0.86]) - paper) * rubbed[..., None]
    grid = np.meshgrid(np.linspace(-width / 2, width / 2, 180), np.linspace(-height / 2, height / 2, 216))
    relief = 0.012 * np.exp(-np.abs(grid[0] - 0.02) / 0.07) - 0.013 * np.exp(-np.abs(grid[1] - 0.30) / 0.08) + 0.036 * (cloudy(grid[0].shape, 4, 9, 3) - 0.5)
    sheet(width, height, relief, printed('blueprint', picture('blueprint', paper), 0.55, 0.12, 90))
    shoot('card-pipe', *CARD, table=False, opaque=True)


def card_tool():
    """Oiled leather with a stitched border and brass corners. Its label patch is dark, so it takes pale lettering too."""
    reset()
    studio(0.66, 0.42)
    width, height = CARD
    hide = leather('hide', (0.205, 0.062, 0.020), 62, 0.40, 0.44)
    patch = leather('patch', (0.032, 0.010, 0.006), 62, 0.25, 0.50)
    thread, gold = material('thread', (0.80, 0.56, 0.26), rough=0.7, vary=0.1), brass()
    grid = np.meshgrid(np.linspace(-width / 2, width / 2, 240), np.linspace(-height / 2, height / 2, 288))
    border = np.minimum(width / 2 - np.abs(grid[0]), height / 2 - np.abs(grid[1]))
    relief = 0.055 * ramp(border, 0.0, 0.07) - 0.035 * np.exp(-((border - 0.125) / 0.022) ** 2) + 0.045 * ramp(width / 2 - np.abs(grid[0]), 0.13, 0.55) * ramp(height / 2 - np.abs(grid[1]), 0.13, 0.55) + 0.014 * (cloudy(grid[0].shape, 5, 5) - 0.5)
    sheet(width, height, relief, hide)
    low, band = -height / 2, 0.60
    slab([rounded([(-width / 2 + 0.16, low + 0.135), (width / 2 - 0.16, low + 0.135), (width / 2 - 0.16, low + band), (-width / 2 + 0.16, low + band)], 0.06)], 0.06, patch, 0.016, z=0.082)
    stitch = tube([(-0.024, 0, 0), (-0.012, 0, 0.010), (0.012, 0, 0.010), (0.024, 0, 0)], 0.0095, thread, resolution=4, caps=True)

    def sew(a, b, z):
        a, b = Vector(a), Vector(b)
        count = round((b - a).length / 0.068)
        for i in range(count):
            copy = bpy.data.objects.new('stitch', stitch.data)
            spot = a.lerp(b, (i + 0.5) / count)
            copy.location, copy.rotation_euler = (spot.x, spot.y, z), (0, 0, math.atan2(b.y - a.y, b.x - a.x) + 0.12)
            bpy.context.collection.objects.link(copy)

    x, y = width / 2 - 0.125, height / 2 - 0.125
    for a, b in (((-x + 0.16, y), (x - 0.16, y)), ((-x + 0.16, -y), (x - 0.16, -y)), ((-x, -y + 0.16), (-x, y - 0.16)), ((x, -y + 0.16), (x, y - 0.16))):
        sew(a, b, 0.030)
    stitch.hide_render = True
    for sx in (-1, 1):
        for sy in (-1, 1):
            cx, cy = sx * width / 2, sy * height / 2
            corner = [(cx, cy), (cx - sx * 0.31, cy), (cx - sx * 0.27, cy - sy * 0.085), (cx - sx * 0.085, cy - sy * 0.27), (cx, cy - sy * 0.31)]
            slab([rounded(corner if sx * sy < 0 else corner[::-1], [0.0, 0.02, 0.04, 0.04, 0.02] if sx * sy < 0 else [0.02, 0.04, 0.04, 0.02, 0.0])], 0.05, gold, 0.012, z=0.072)
            for dx, dy in ((0.205, 0.050), (0.050, 0.205)):
                ball(0.024, (cx - sx * dx, cy - sy * dy, 0.098), gold, (1, 1, 0.7), 24)
    shoot('card-tool', *CARD, table=False, opaque=True)


# ---------- Marks on a player ----------
def loop_mesh(mat, length=0.225, width=0.146, wire=0.0315):
    """One chain link lying along X."""
    half, bend = length / 2 - width / 2, width / 2 - wire
    return tube([((half if math.cos(a) >= 0 else -half) + bend * math.cos(a), bend * math.sin(a), 0) for a in (2 * math.pi * i / 24 for i in range(24))],
                wire, mat, cyclic=True, resolution=6)


def chains():
    reset()
    studio()
    pattern = loop_mesh(steel(color=(0.50, 0.54, 0.60), dirt_amount=0.85))
    knot = Vector((0, -0.17, 0.05))
    for corner in ((-0.66, 0.56), (0.66, 0.56), (-0.66, -0.60), (0.66, -0.60)):
        end = Vector((*corner, 0))
        count = round((end - knot).length / 0.148)
        spots = [knot.lerp(end, i / count) + Vector((0, -0.050 * math.sin(math.pi * i / count), 0)) for i in range(count + 1)]
        for i in range(count):
            way = spots[i + 1] - spots[i]
            copy = bpy.data.objects.new('link', pattern.data)
            for modifier in pattern.modifiers:
                copy.modifiers.new(modifier.name, modifier.type)
            copy.matrix_world = (Matrix.Translation(spots[i].lerp(spots[i + 1], 0.5)) @ Matrix.Rotation(math.atan2(way.y, way.x), 4, 'Z')
                                 @ Matrix.Rotation(math.radians(12 if i % 2 else 84), 4, 'X'))
            bpy.context.collection.objects.link(copy)
    pattern.hide_render = True
    stand = pose(parts_of(padlock, simple=True), spin=0, lean=10, turn=-10, fill=0.50, center=(0, -0.19))
    stand.location.z += 0.10
    shoot('chains', 1.2, soften=0.55)


def pointer():
    reset()
    studio(1.15, 0.42)
    hide, tough = leather('glove', (0.66, 0.285, 0.010), 44, 0.45, 0.50, (0.07, 0.025, 0.004)), leather('patch', (0.085, 0.030, 0.012), 50, 0.4, 0.5)
    cuff, thread, gold = leather('cuff', (0.33, 0.020, 0.012), 40, 0.35, 0.45), material('thread', (0.85, 0.66, 0.34), rough=0.7), brass()
    lumps = [ball(1, (0.035, 0.10, 0), None, (0.265, 0.235, 0.125), 40), ball(1, (0.05, -0.02, 0.01), None, (0.250, 0.130, 0.125), 40)]

    def finger(points, radii):
        path = flowing([Vector(p) for p in points], 8)
        for i, spot in enumerate(path):
            place = i / (len(path) - 1) * (len(radii) - 1)
            low = min(int(place), len(radii) - 2)
            lumps.append(ball(radii[low] + (radii[low + 1] - radii[low]) * (place - low), spot, None, segments=20))

    finger([(-0.125, 0.02, 0.0), (-0.135, -0.22, 0.015), (-0.130, -0.50, 0.005)], [0.092, 0.088, 0.076])
    finger([(0.030, -0.02, 0.02), (0.035, -0.15, 0.065), (0.035, -0.195, 0.0)], [0.090, 0.092, 0.088])
    finger([(0.165, 0.00, 0.02), (0.175, -0.115, 0.060), (0.172, -0.155, 0.0)], [0.086, 0.088, 0.084])
    finger([(0.275, 0.05, 0.01), (0.288, -0.045, 0.045), (0.285, -0.080, -0.005)], [0.074, 0.076, 0.072])
    finger([(-0.150, 0.20, 0.0), (-0.270, 0.09, 0.03), (-0.300, -0.045, 0.045)], [0.095, 0.084, 0.072])
    parts = [melt(lumps, hide, 0.010, 5)]
    rest = parts_of(lambda: (
        limb([(0.035, 0.25, 0), (0.035, 0.32, 0), (0.035, 0.44, 0), (0.035, 0.56, 0)], [0.195, 0.205, 0.235, 0.262], cuff, 0.006, 4, 16),
        ring(0.262, 0.030, (0.035, 0.565, 0), (0, 1, 0), cuff), ring(0.200, 0.022, (0.035, 0.275, 0), (0, 1, 0), cuff),
        [tube(flowing([(0.085 * i - 0.075, -0.015, 0.128), (0.075 * i - 0.060, 0.08, 0.140), (0.060 * i - 0.035, 0.185, 0.118)], 6), 0.0115, thread, resolution=5) for i in range(3)],
        ball(0.040, (0.035, 0.43, 0.225), gold, (1, 1, 0.6), 24),
        ring(0.081, 0.012, (-0.133, -0.405, 0.014), (0.02, 1, 0), thread),
        [ball(0.064, spot, tough, (1.1, 0.95, 0.62), 28) for spot in ((-0.128, -0.045, 0.078), (0.036, -0.075, 0.125), (0.172, -0.050, 0.112), (0.280, 0.000, 0.080))]))
    for part in rest:  # a cuff is wider than it is deep
        if part.data.materials[0] is cuff:
            part.data.transform(Matrix.Scale(0.62, 4, (0, 0, 1)))
    pose([*parts, *rest], spin=0, lean=-6, turn=10, fill=0.70, center=(0.0, 0.015))
    shoot('pointer', 0.8, soften=0.8)


SCENES = {'tool-padlock': tool_padlock, 'tool-key': tool_key, 'tool-rod': tool_rod, 'tool-wrench': tool_wrench, 'tool-badge': tool_badge,
          'card-pipe': card_pipe, 'card-tool': card_tool, 'chains': chains, 'pointer': pointer}

if __name__ == '__main__':
    for scene_name, make in SCENES.items():
        if wanted(scene_name):
            make()
