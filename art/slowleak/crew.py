"""The crew: ten seat portraits, the two role cards and the two end-of-shift scenes.

One builder makes every worker from a small description, so they share a style but not a face.
Workers are modelled facing -Y with Z up, about one unit across the head; the key light is top left.
    blender -b -P art/slowleak/crew.py -- [face-0 role-crew win-crew ...] [--draft]
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *  # noqa: E402,F403
import bmesh  # noqa: E402
from mathutils import Euler, noise as fractal  # noqa: E402
from mathutils.bvhtree import BVHTree  # noqa: E402

HATS = ['#ff9b73', '#63cdf5', '#ffd166', '#9fe06a', '#d3a4ff', '#ff9ecb', '#7be3cd', '#f2a65a', '#a9b6ff', '#e4ded2']
FRONT = -90  # degrees around Z, the way every worker faces
LIFT = {'hat': 0.27}  # how much a hat glows in its own colour; turned down in dark scenes


# ---------- Small tools ----------
def hexa(value):
    """'#rrggbb' as the linear colour Blender wants."""
    channels = (int(value.lstrip('#')[i:i + 2], 16) / 255 for i in (0, 2, 4))
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels)


def ease(low, high, value):
    t = min(1, max(0, (value - low) / (high - low)))
    return t * t * (3 - 2 * t)


def catmull(points, per=6):
    """A smooth run through a few control points of any dimension."""
    out, last = [], len(points) - 1
    for i in range(last):
        four = points[max(0, i - 1)], points[i], points[i + 1], points[min(last, i + 2)]
        for step in range(per):
            t = step / per
            out.append(tuple(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3)
                             for a, b, c, d in zip(*four)))
    return out + [tuple(points[-1])]


def link(name, data):
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    return obj


def bake(obj):
    """Replace an object's mesh by the result of its modifiers."""
    mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    obj.modifiers.clear()
    obj.data = mesh
    return obj


def sheet(func, across, down, mat, wrap=False, thickness=0.0, offset=1.0, rounded=False):
    """A surface from func(u, v), both 0..1."""
    columns = across if wrap else across + 1
    verts = [tuple(func(i / across, j / down)) for j in range(down + 1) for i in range(columns)]
    faces = [(j * columns + i, j * columns + (i + 1) % columns, (j + 1) * columns + (i + 1) % columns, (j + 1) * columns + i)
             for j in range(down) for i in range(across)]
    mesh = bpy.data.meshes.new('sheet')
    mesh.from_pydata(verts, [], faces)
    mesh.materials.append(mat)
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    obj = link('sheet', mesh)
    if thickness:
        solid = obj.modifiers.new('thick', 'SOLIDIFY')
        solid.thickness, solid.offset, solid.use_even_offset = thickness, offset, True
        if rounded:
            round_off = obj.modifiers.new('round', 'BEVEL')
            round_off.width, round_off.segments, round_off.limit_method, round_off.angle_limit = thickness * 0.45, 2, 'ANGLE', math.radians(50)
    return obj


def strands(runs, mat, per=5, resolution=5):
    """Tapered round strokes, each (points, radii), as one object: brows, whiskers, locks, seams."""
    curve = bpy.data.curves.new('strands', 'CURVE')
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution, curve.use_fill_caps = '3D', 1.0, resolution, True
    for points, radii in runs:
        path = catmull([(*p, r) for p, r in zip(points, radii)], per)
        spline = curve.splines.new('POLY')
        spline.points.add(len(path) - 1)
        for target, (x, y, z, r) in zip(spline.points, path):
            target.co, target.radius = (x, y, z, 1), max(0.0004, r)
        spline.use_smooth = True
    curve.materials.append(mat)
    return link('strands', curve)


class Clay:
    """Balls and limbs pressed together, then melted into one smooth surface."""
    def __init__(self):
        self.bm = bmesh.new()

    def ball(self, at, radius, scale=(1, 1, 1), turn=(0, 0, 0), detail=3, shape=None):
        place = Matrix.Translation(at) @ Euler(turn).to_matrix().to_4x4() @ Matrix.Diagonal((*scale, 1))
        for vertex in bmesh.ops.create_icosphere(self.bm, subdivisions=detail, radius=radius)['verts']:
            vertex.co = place @ (shape(vertex.co) if shape else vertex.co)
        return self

    def limb(self, points, radii, per=6):
        for x, y, z, r in catmull([(*p, r) for p, r in zip(points, radii)], per):
            self.ball((x, y, z), r, detail=2)
        return self

    def done(self, mat, voxel=0.016, smooth=4, name='clay'):
        mesh = bpy.data.meshes.new(name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        mesh.materials.append(mat)
        for polygon in mesh.polygons:
            polygon.use_smooth = True
        obj = link(name, mesh)
        if voxel:
            melt(obj, voxel, smooth)
        return obj


def melt(obj, voxel, smooth):
    remesh = obj.modifiers.new('melt', 'REMESH')
    remesh.mode, remesh.voxel_size, remesh.use_smooth_shade = 'VOXEL', voxel, True
    if smooth:
        relax = obj.modifiers.new('relax', 'SMOOTH')
        relax.factor, relax.iterations = 0.5, smooth
    return bake(obj)


def carve(obj, cutters, voxel=0.011, smooth=3):
    """Cut holes, then melt again so every edge comes out soft, like a thumb in clay."""
    for solver in ('MANIFOLD', 'EXACT'):
        whole = obj.data
        for cutter in cutters:
            cut = obj.modifiers.new('cut', 'BOOLEAN')
            cut.operation, cut.solver, cut.object = 'DIFFERENCE', solver, cutter
        bake(obj)
        if len(obj.data.vertices) > len(whole.vertices) * 0.5:
            break
        obj.data = whole  # the quick solver refused a cutter: do it the careful way
    for cutter in cutters:
        bpy.data.objects.remove(cutter)
    return melt(obj, voxel, smooth)


class Gather:
    """Everything made inside the block, ready to be moved as one."""
    def __enter__(self):
        self.before = set(bpy.context.scene.objects)
        return self

    def __exit__(self, *_):
        self.objects = [obj for obj in bpy.context.scene.objects if obj not in self.before and obj.parent is None]

    def place(self, at=(0, 0, 0), turn=(0, 0, 0), scale=1.0):
        pivot = link('pivot', None)
        for obj in self.objects:
            obj.parent = pivot
        pivot.location, pivot.rotation_euler = at, tuple(math.radians(a) for a in turn)
        pivot.scale = (scale,) * 3
        self.pivot = pivot
        return self


# ---------- Surfaces ----------
def skin(color, spots=()):
    """Soft, slightly translucent clay skin that is rosier at the nose, cheeks and ears."""
    mat = material('skin', color, rough=0.46, bump=0.05, bump_scale=30, coat=0.10, subsurface=0.22)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    shader = nodes['Principled BSDF']
    shader.inputs['Subsurface Radius'].default_value = (0.10, 0.035, 0.02)
    coords = nodes.new('ShaderNodeTexCoord')
    total = None
    for x, y, z, reach in spots:
        far, fade = nodes.new('ShaderNodeVectorMath'), nodes.new('ShaderNodeMapRange')
        far.operation = 'DISTANCE'
        far.inputs[1].default_value = (x, y, z)
        fade.interpolation_type = 'SMOOTHSTEP'
        fade.inputs['From Min'].default_value, fade.inputs['From Max'].default_value = 0, reach
        fade.inputs['To Min'].default_value, fade.inputs['To Max'].default_value = 0.62, 0
        links.new(coords.outputs['Object'], far.inputs[0])
        links.new(far.outputs['Value'], fade.inputs['Value'])
        if total:
            most = nodes.new('ShaderNodeMath')
            most.operation = 'MAXIMUM'
            links.new(total, most.inputs[0])
            links.new(fade.outputs['Result'], most.inputs[1])
            total = most.outputs['Value']
        else:
            total = fade.outputs['Result']
    if total:
        mix = nodes.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        mix.inputs['A'].default_value = (*color, 1)
        r, g, b = color
        mix.inputs['B'].default_value = (min(1, r * 1.06 + 0.03), g * 0.58, b * 0.55, 1)
        links.new(total, mix.inputs['Factor'])
        links.new(mix.outputs['Result'], shader.inputs['Base Color'])
    return mat


def plastic(color):
    """Shell plastic, lifted a little so that a hat in shade still reads as its seat's colour."""
    bright = tuple(min(1, c * 1.16 + 0.008) for c in color)
    return material('plastic', bright, rough=0.30, coat=0.55, vary=0.03, glow=LIFT['hat'], glow_color=color, bump=0.03, bump_scale=9, dirt=tuple(c * 0.35 for c in color), dirt_amount=0.35)


def cloth(color, vary=0.14):
    return material('cloth', color, rough=0.92, vary=vary, grain=5, bump=0.35, bump_scale=75, sheen=0.25, dirt=tuple(c * 0.25 for c in color), dirt_amount=0.55)


def hair_clay(color):
    return material('hair', color, rough=0.64, vary=0.22, grain=7, bump=0.3, bump_scale=34, coat=0.04, dirt=tuple(c * 0.25 for c in color), dirt_amount=0.6)


def glow(color, strength, solid=True):
    mat = bpy.data.materials.new('glow')
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.remove(nodes['Principled BSDF'])
    light_up = nodes.new('ShaderNodeEmission')
    light_up.inputs['Color'].default_value, light_up.inputs['Strength'].default_value = (*color, 1), strength
    out = nodes['Material Output']
    if solid:
        links.new(light_up.outputs['Emission'], out.inputs['Surface'])
        return mat
    # A round haze that fades to nothing, for lamp glare and glowing cracks.
    coords, length, fade, power, clear, mix = (nodes.new(f'ShaderNode{kind}') for kind in ('TexCoord', 'VectorMath', 'MapRange', 'Math', 'BsdfTransparent', 'MixShader'))
    length.operation, power.operation, power.inputs[1].default_value = 'LENGTH', 'POWER', 2.6
    fade.inputs['From Min'].default_value, fade.inputs['From Max'].default_value = 0, 1
    fade.inputs['To Min'].default_value, fade.inputs['To Max'].default_value = 0.85, 0
    links.new(coords.outputs['Object'], length.inputs[0])
    links.new(length.outputs['Value'], fade.inputs['Value'])
    links.new(fade.outputs['Result'], power.inputs[0])
    links.new(power.outputs['Value'], mix.inputs['Fac'])
    links.new(clear.outputs['BSDF'], mix.inputs[1])
    links.new(light_up.outputs['Emission'], mix.inputs[2])
    links.new(mix.outputs['Shader'], out.inputs['Surface'])
    return mat


def bulb():
    """White-hot in the middle and amber towards the edge, so the lamp looks round and lit."""
    mat = glow((1.0, 0.93, 0.76), 3.2)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    shine = next(node for node in nodes if node.type == 'EMISSION')
    facing, ramp = nodes.new('ShaderNodeLayerWeight'), nodes.new('ShaderNodeValToRGB')
    facing.inputs['Blend'].default_value = 0.5
    ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[0].color = 0.06, (1.0, 0.95, 0.82, 1)
    ramp.color_ramp.elements[1].position, ramp.color_ramp.elements[1].color = 0.62, (0.62, 0.24, 0.05, 1)
    links.new(facing.outputs['Facing'], ramp.inputs['Fac'])
    links.new(ramp.outputs['Color'], shine.inputs['Color'])
    return mat


def haze(at, radius, color, strength):
    """A glare disc facing the camera (-Y)."""
    bpy.ops.mesh.primitive_circle_add(vertices=48, radius=1, fill_type='NGON', location=at, rotation=(math.radians(90), 0, 0))
    disc = bpy.context.object
    disc.scale = (radius,) * 3
    disc.data.materials.append(glow(color, strength, solid=False))
    disc.visible_shadow = disc.visible_diffuse = disc.visible_glossy = False
    return disc


def eye_material(iris, gaze):
    """White, coloured iris with a dark rim, and pupil, painted by angle from where the eye looks."""
    mat = bpy.data.materials.new('eye')
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    shader = nodes['Principled BSDF']
    shader.inputs['Roughness'].default_value, shader.inputs['Coat Weight'].default_value, shader.inputs['Coat Roughness'].default_value = 0.25, 1.0, 0.02
    coords, unit, towards, ramp = (nodes.new(f'ShaderNode{kind}') for kind in ('TexCoord', 'VectorMath', 'VectorMath', 'ValToRGB'))
    unit.operation, towards.operation = 'NORMALIZE', 'DOT_PRODUCT'
    yaw, pitch = (math.radians(a) for a in gaze)
    towards.inputs[1].default_value = (math.sin(yaw) * math.cos(pitch), -math.cos(yaw) * math.cos(pitch), math.sin(pitch))
    white, dark = (0.90, 0.89, 0.86, 1), (0.012, 0.010, 0.012, 1)
    stops = [(0.0, white), (math.cos(math.radians(39)), white), (math.cos(math.radians(36)), tuple(c * 0.25 for c in iris) + (1,)),
             (math.cos(math.radians(31)), (*iris, 1)), (math.cos(math.radians(22)), tuple(min(1, c * 1.5) for c in iris) + (1,)), (math.cos(math.radians(20)), dark)]
    band = ramp.color_ramp
    while len(band.elements) < len(stops):
        band.elements.new(0.5)
    for element, (position, color) in zip(band.elements, stops):
        element.position, element.color = position, color
    links.new(coords.outputs['Object'], unit.inputs[0])
    links.new(unit.outputs['Vector'], towards.inputs[0])
    links.new(towards.outputs['Value'], ramp.inputs['Fac'])
    links.new(ramp.outputs['Color'], shader.inputs['Base Color'])
    return mat


# ---------- The hat ----------
def dome(theta, rise, grow=0.0):
    """A point on the shell: theta around Z in degrees, rise 0 at the rim to 1 at the crown."""
    a, up = math.radians(theta), math.radians(90 * rise)
    flat = math.cos(up) ** 0.86
    x, y, z = 0.590 * flat * math.cos(a), 0.640 * flat * math.sin(a), 0.50 * math.sin(up) ** 0.94
    ridge = 0.0
    for middle, half, tall in ((0.0, 0.075, 0.034), (0.225, 0.045, 0.024), (-0.225, 0.045, 0.024)):
        ridge = max(ridge, tall * ease(half, half * 0.45, abs(x - middle)))
    lift = grow + ridge * ease(0.10, 0.30, rise)
    out = Vector((x / 0.35, y / 0.41, z / 0.25 + 0.0001)).normalized()
    return Vector((x, y, z)) + out * lift


def hard_hat(color, lamp=True, scuffs=True):
    """Rim at z = 0. Three ribs, a peak at the front, a strap and a working headlamp."""
    shell, dark, metal = plastic(color), stuff('iron'), stuff('brass')
    sheet(lambda u, v: dome(360 * u, v ** 0.9), 120, 34, shell, wrap=True)

    def brim(u, v):
        theta = 360 * u
        facing = max(0.0, math.cos(math.radians(theta - FRONT)))
        width = 0.075 + 0.150 * facing ** 1.4
        edge = dome(theta, 0.0)
        out = Vector((edge.x, edge.y, 0)).normalized()
        return edge + out * (width * v) + Vector((0, 0, 0.012 - (0.030 + 0.045 * facing) * v ** 1.6))
    sheet(brim, 96, 6, shell, wrap=True, thickness=0.030, offset=0, rounded=True)
    strap = material('strap', (0.035, 0.035, 0.045), rough=0.8, bump=0.3, bump_scale=60)
    sheet(lambda u, v: dome(360 * u, 0.135 + 0.125 * v, 0.020), 96, 3, strap, wrap=True, thickness=0.014)
    if not lamp:
        return
    nose = Vector((0, -0.655, 0.155))
    way = Vector((0, -1, 0.06)).normalized()
    box((0.20, 0.06, 0.15), nose + way * 0.005, (0, 0, 0), dark, 0.03)
    cylinder(0.120, 0.105, nose + way * 0.065, way, dark, bevel=0.016)
    ring(0.112, 0.020, nose + way * 0.118, way, metal)
    aim(ball(0.101, nose + way * 0.100, glow((1.0, 0.72, 0.30), 1.15), (1, 1, 0.22)), way)
    aim(ball(0.068, nose + way * 0.112, bulb(), (1, 1, 0.62)), way)
    aim(ball(0.110, nose + way * 0.104, glass_front(1.2), (1, 1, 0.42)), way)
    for side in (-1, 1):
        cylinder(0.022, 0.03, nose + way * 0.03 + Vector((side * 0.118, 0, 0)), (side, 0, 0), metal, bevel=0.005, vertices=10)


# ---------- The head ----------
def box_round(point, power=2.45):
    """Push a unit sphere a little towards a box, for a chunky carved look."""
    size = sum(abs(c) ** power for c in point) ** (-1 / power)
    return point * size


class Head:
    """Modelled around the origin: chin near z = -0.55, hat rim at z = 0.27, face towards -Y."""
    EYE = Vector((0.186, -0.338, 0.030))

    def __init__(self, who):
        self.who = who
        self.mouth_z = who.get('mouth_z', -0.262)
        tone = hexa(who['skin'])
        self.skin = skin(tone, [(0, -0.60, -0.08, 0.20), (0.30, -0.42, -0.15, 0.20), (-0.30, -0.42, -0.15, 0.20), (0.55, 0.03, 0.0, 0.16), (-0.55, 0.03, 0.0, 0.16)])
        self.hair = hair_clay(hexa(who.get('hair', '#2b1b14')))
        self.shape()
        self.eyes()
        self.brows()
        self.mouth_parts()
        for part in ('beard', 'moustache', 'glasses', 'freckles', 'muffs', 'earring', 'mole'):
            if who.get(part):
                getattr(self, f'{part}_part')(who[part])
        getattr(self, f"hair_{who.get('style', 'crop')}")()

    # -- the lump of clay --
    def shape(self):
        who, clay = self.who, Clay()
        jaw, cheeks = who.get('jaw', 0.0), who.get('cheeks', 1.0)

        def skull(point):
            p = box_round(point)
            low = ease(0.05, -0.85, p.z)
            return Vector((p.x * (0.495 + 0.045 * jaw * low), p.y * (0.455 if p.y < 0 else 0.50), p.z * 0.545))
        clay.ball((0, 0, 0), 1.0, shape=skull, detail=5)
        for side in (-1, 1):
            clay.ball((side * 0.262, -0.295, -0.150), 0.160 * cheeks)
            if not who.get('muffs'):
                clay.ball((side * 0.530, 0.045, -0.005), 0.118, (0.42, 0.78, 1.18), (0, side * 0.18, side * 0.25))
        clay.ball((0, -0.322, -0.430), 0.150 * who.get('chin', 1.0), (1.45, 1, 0.9))
        clay.limb([(-0.30, -0.345, 0.185), (0, -0.392, 0.175), (0.30, -0.345, 0.185)], [0.062, 0.066, 0.062], 5)
        width, length, drop = who.get('nose', (1.0, 1.0, 0.0))
        tip = Vector((0, -0.545 - 0.055 * length, -0.090 - drop))
        clay.limb([(0, -0.415, 0.105), (0, -0.490, 0.015), tip], [0.052, 0.068 * width, 0.104 * width], 6)
        for side in (-1, 1):
            clay.ball((side * 0.086 * width, tip.y + 0.055, tip.z - 0.018), 0.058 * width)
        clay.limb([(0, 0.04, -0.40), (0, 0.07, -0.86)], [0.21, 0.23], 6)
        self.tip, self.nose_width = tip, width
        if who.get('mouth', 'smile') in ('smile', 'smirk'):
            clay.limb([(-0.085, -0.408, self.mouth_z - 0.046), (0, -0.416, self.mouth_z - 0.050), (0.085, -0.408, self.mouth_z - 0.046)], [0.018, 0.027, 0.018], 5)
        self.mesh = clay.done(self.skin, 0.0125 if not DRAFT else 0.017, 5, 'head')
        # The whole face is measured before anything is cut out of it.
        self.surface = BVHTree.FromObject(self.mesh, bpy.context.evaluated_depsgraph_get())
        cutters = [ball(self.who.get('eye', 0.156) * 1.05, (side * self.EYE.x, self.EYE.y, self.EYE.z)) for side in (-1, 1)]
        for side in (-1, 1):
            if not who.get('muffs'):
                cutters.append(ball(0.075, (side * 0.592, -0.025, 0.012), None, (0.42, 0.72, 1.1)))
        carve(self.mesh, cutters + [self.mouth_cutter()], 0.0105 if not DRAFT else 0.015, 3)

    def on_face(self, x, z, lift=0.0):
        """The point on the face straight behind (x, z), raised by `lift` towards the viewer."""
        spot, normal, *_ = self.surface.ray_cast(Vector((x, -3, z)), Vector((0, 1, 0)))
        if spot is None:
            return Vector((x, -0.1, z))
        return spot + normal * lift

    def around(self, theta, z, lift=0.0):
        """The point on the head in direction `theta` (degrees around Z) at height z."""
        way = Vector((math.cos(math.radians(theta)), math.sin(math.radians(theta)), 0))
        spot, normal, *_ = self.surface.ray_cast(Vector((0, 0, z)) + way * 3, -way)
        return (spot + normal * lift) if spot else Vector((0, 0, z)) + way * 0.45

    # -- eyes --
    def eyes(self):
        who, radius = self.who, self.who.get('eye', 0.156)
        iris = hexa(who.get('iris', '#4a2c18'))
        gaze = who.get('gaze', (0, 0))
        lash = material('lash', (0.022, 0.012, 0.010), rough=0.6)
        for i, side in enumerate((-1, 1)):
            middle = Vector((side * self.EYE.x, self.EYE.y, self.EYE.z))
            ball(radius, middle, eye_material(iris, (gaze[0] - side * 3, gaze[1])))
            top, bottom, tilt = who.get('lids', ((38, -40, 0), (38, -40, 0)))[i]
            slope = Matrix.Rotation(math.radians(tilt), 3, 'Y')

            def lid(u, v, low, high, grow):
                across, hinge = math.radians(8 + 164 * u), math.radians(low + (high - low) * v)
                r = radius * grow
                return middle + slope @ Vector((r * math.cos(across), -r * math.sin(across) * math.cos(hinge), r * math.sin(across) * math.sin(hinge)))
            sheet(lambda u, v: lid(u, v, top, 128, 1.035), 28, 14, self.skin, thickness=0.020)
            sheet(lambda u, v: lid(u, v, bottom, -112, 1.012), 28, 10, self.skin, thickness=0.010, offset=-1)
            edge = [lid(u, 0, top, 128, 1.125) for u in (0.06, 0.25, 0.5, 0.75, 0.94)]
            weight = who.get('lashes', 1.0)
            strands([(edge, [r * weight for r in (0.006, 0.0125, 0.014, 0.0125, 0.006)])], lash)
            if weight > 1.2:
                outer = edge[-1] if side > 0 else edge[0]
                strands([([outer, outer + Vector((side * 0.030, -0.006, 0.020)), outer + Vector((side * 0.052, 0.0, 0.050))], [0.012, 0.009, 0.001])], lash)
            sparkle = middle + Vector((-0.040, 0, 0.050)).normalized() * radius * 0.42 + Vector((0, -radius * 0.945, 0))
            ball(0.0165, sparkle, glow((1, 1, 1), 2.2), (1, 0.4, 1), 20)

    def brows(self):
        runs = []
        for i, side in enumerate((-1, 1)):
            lift, angle, weight = self.who.get('brows', ((0, 0, 1), (0, 0, 1)))[i]
            points = []
            for t, arch in ((0.0, 0.030), (0.33, 0.046), (0.66, 0.038), (1.0, -0.014)):
                x = side * (0.066 + 0.262 * t)
                z = 0.200 + lift + arch + math.tan(math.radians(angle)) * (0.12 - 0.245 * t)
                points.append(self.on_face(x, min(0.33, z), 0.020))
            runs.append((points, [r * weight for r in (0.026, 0.037, 0.034, 0.010)]))
        strands(runs, self.hair, 7)

    # -- mouth --
    def lips(self, u):
        """Upper and lower edge of the mouth opening at u in -1..1, as (x, top, bottom)."""
        width, deep, curve, tilt = {
            'grin': (0.205, 0.125, 0.062, 0.0), 'laugh': (0.215, 0.185, 0.060, 0.0), 'smile': (0.185, 0.0, 0.066, 0.0), 'smirk': (0.205, 0.074, 0.034, 0.078),
        }[self.who.get('mouth', 'smile')]
        width *= self.who.get('mouth_width', 1.0)
        top = self.mouth_z + curve * u * u + tilt * u * abs(u) ** 0.6 - curve * 0.35
        return u * width, top, top - deep * max(0.0, 1 - abs(u) ** 2.3) ** 0.62

    def mouth_cutter(self):
        steps = 18
        if self.who.get('mouth', 'smile') == 'smile':
            clay = Clay()
            for i in range(steps * 2 + 1):
                x, top, _ = self.lips(-1 + i / steps)
                clay.ball(self.on_face(x, top, 0.004), 0.0215 - 0.006 * abs(-1 + i / steps), detail=2)
            return clay.done(self.skin, 0.008, 1)
        outline = [(x, top) for x, top, _ in (self.lips(-1 + 2 * i / steps) for i in range(steps + 1))]
        outline += [(x, bottom) for x, _, bottom in (self.lips(1 - 2 * i / steps) for i in range(1, steps))]
        verts = [(x, y, z) for y in (-0.85, -0.335) for x, z in outline]
        n = len(outline)
        faces = [tuple(range(n))[::-1], tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
        mesh = bpy.data.meshes.new('mouth')
        mesh.from_pydata(verts, [], faces)
        mesh.validate()
        obj = link('mouth', mesh)
        bpy.context.view_layer.objects.active = obj
        tidy = bmesh.new()
        tidy.from_mesh(mesh)
        bmesh.ops.recalc_face_normals(tidy, faces=tidy.faces)
        tidy.to_mesh(mesh)
        tidy.free()
        return obj

    def mouth_parts(self):
        kind = self.who.get('mouth', 'smile')
        inside = material('mouth', (0.16, 0.018, 0.018), rough=0.5, coat=0.3)
        if kind == 'smile':
            strands([([self.on_face(x, top, -0.010) for x, top, _ in (self.lips(u) for u in (-0.98, -0.6, 0, 0.6, 0.98))], [0.004, 0.0105, 0.012, 0.0105, 0.004])], inside)
        else:
            def lining(u, v):
                x, top, bottom = self.lips(-1 + 2 * u)
                return self.on_face(x, top + 0.016 + (bottom - top - 0.032) * v, -0.052)
            sheet(lining, 30, 10, inside)
            white = material('teeth', (0.93, 0.90, 0.83), rough=0.18, coat=0.8)
            count, tall = (6, 0.052) if kind != 'smirk' else (7, 0.040)
            reach = 0.80
            lip = [self.on_face(self.lips(-1 + i / 20)[0], self.lips(-1 + i / 20)[1] - 0.02).y for i in range(41)]
            lip = [sum(lip[max(0, min(40, i + k))] for k in range(-4, 5)) / 9 for i in range(41)]

            def level(s):
                at = (s + 1) * 20
                i = max(0, min(39, int(at)))
                return lip[i] + (lip[i + 1] - lip[i]) * (at - i)

            def teeth(u, v):
                s = -reach + 2 * reach * u
                x, top, bottom = self.lips(s)
                bulge = 0.012 * abs(math.sin(math.pi * u * count)) ** 0.5
                high = min(tall, (top - bottom) * 0.62)
                return Vector((x, level(s) + 0.034 - bulge, top + 0.012 - (high + 0.012) * v))
            sheet(teeth, 96, 6, white, thickness=0.010, offset=-1)
            if self.who.get('gap'):
                x, top, _ = self.lips(0)
                box((0.017, 0.030, 0.060), (0, level(0) + 0.030, top - 0.036), (0, 0, 0), inside, 0.004)
            if kind != 'smirk':
                _, top, bottom = self.lips(0)
                ball(0.085, self.on_face(0, bottom + 0.020, -0.045), material('tongue', (0.62, 0.13, 0.12), rough=0.4, coat=0.4), (1.1, 0.5, 0.42))

    # -- hair on the face --
    def moustache_part(self, kind):
        z = self.tip.z - 0.118
        shapes = {
            'walrus': ([(0.0, 0.020), (0.085, 0.020), (0.175, -0.020), (0.235, -0.105)], [0.050, 0.075, 0.066, 0.012], 0.030),
            'handlebar': ([(0.0, 0.010), (0.085, 0.008), (0.175, -0.012), (0.262, 0.020), (0.300, 0.095)], [0.040, 0.058, 0.042, 0.024, 0.004], 0.030),
            'chevron': ([(0.0, 0.012), (0.070, 0.012), (0.135, -0.014), (0.180, -0.050)], [0.036, 0.050, 0.040, 0.008], 0.022),
        }
        path, radii, lift = shapes[kind]
        runs, rng = [], shuffled(7)
        for side in (-1, 1):
            main = [self.on_face(side * x, z + dz, lift) for x, dz in path]
            runs.append((main, radii))
            for k in range(5):  # a few carved locks over the main shape
                shift = Vector((0, -0.020 - 0.008 * k % 2, 0.034 - 0.017 * k))
                runs.append(([p + shift * (r / radii[1]) for p, r in zip(main, radii)], [r * rng.uniform(0.34, 0.46) for r in radii]))
        strands(runs, self.hair, 7)

    def beard_part(self, kind):
        rng, runs = shuffled(len(kind) + 11), []
        rows = {'full': (17, 5), 'short': (15, 4), 'goatee': (8, 4)}[kind]
        spread = {'full': 82, 'short': 78, 'goatee': 17}[kind]
        long = {'full': 0.23, 'short': 0.105, 'goatee': 0.20}[kind]
        for row in range(rows[1]):
            for column in range(rows[0]):
                s = (column + 0.5 * (row % 2)) / (rows[0] - 0.5) * 2 - 1
                theta = FRONT + spread * s
                edge = abs(s) ** 2.2
                z = -0.545 + 0.060 * row + 0.34 * edge * (1 if kind != 'goatee' else 0.1) + rng.uniform(-0.012, 0.012)
                root = self.around(theta, max(-0.50, z), 0.012)
                x_limit = 0.225 * self.who.get('mouth_width', 1.0)
                if kind != 'goatee' and abs(root.x) < x_limit and root.z > self.mouth_z - 0.115:
                    continue
                if kind == 'goatee' and root.z > self.mouth_z - 0.115:
                    continue
                out = Vector((root.x, root.y, 0)).normalized()
                reach = long * rng.uniform(0.82, 1.15) * (1 - 0.35 * edge)
                fat = (0.060 if kind == 'full' else 0.048 if kind == 'short' else 0.031) * rng.uniform(0.85, 1.1)
                lean = Vector((-root.x * (0.22 if kind != 'goatee' else 0.75) + rng.uniform(-0.03, 0.03), 0, 0))
                runs.append(([root - out * 0.02, root + out * 0.050 + Vector((0, 0, -0.35 * reach)) + lean * 0.4, root + out * 0.030 + Vector((0, 0, -reach)) + lean],
                             [fat * 0.75, fat, 0.003]))
        strands(runs, self.hair, 6)

    # -- extras --
    def glasses_part(self, kind):
        round_ones = kind == 'round'
        frame = stuff('brass') if round_ones else material('frame', hexa('#20242e'), rough=0.25, coat=0.6)
        lens = glass_front(0.9)
        y = self.EYE.y - self.who.get('eye', 0.156) - 0.052
        rims = []
        for side in (-1, 1):
            middle = Vector((side * (self.EYE.x + 0.004), y, self.EYE.z - 0.002))
            power, wide, tall = (2.0, 0.158, 0.158) if round_ones else (4.5, 0.166, 0.140)
            path = []
            for i in range(48):
                a = 2 * math.pi * i / 48
                c, s = math.cos(a), math.sin(a)
                size = (abs(c) ** power + abs(s) ** power) ** (-1 / power)
                path.append(tuple(middle + Vector((c * size * wide, 0.050 * (c * side > 0) * abs(c) ** 2, s * size * tall))))
            rims.append(path)
            tube(path, 0.0145 if round_ones else 0.0185, frame, cyclic=True, resolution=6)
            face = [Vector(p) for p in path]
            mesh = bpy.data.meshes.new('lens')
            mesh.from_pydata([tuple(p) for p in face], [], [tuple(range(len(face)))])
            mesh.materials.append(lens)
            link('lens', mesh)
            hinge = middle + Vector((side * wide, 0.045, 0.035))
            strands([([hinge, hinge + Vector((side * 0.075, 0.10, 0.0)), Vector((side * 0.545, 0.02, self.EYE.z + 0.04))], [0.012] * 3)], frame)
        strands([([(-0.046, y + 0.002, self.EYE.z + 0.028), (0, y - 0.012, self.EYE.z + 0.050), (0.046, y + 0.002, self.EYE.z + 0.028)], [0.0125] * 3)], frame)

    def freckles_part(self, count):
        rng = shuffled(3)
        tone = material('freckle', tuple(c * f for c, f in zip(hexa(self.who['skin']), (0.62, 0.42, 0.34))), rough=0.6)
        clay = Clay()
        for side in (-1, 1):
            spots = []
            while len(spots) < count:
                x, z = side * rng.uniform(0.155, 0.385), rng.uniform(-0.225, -0.125)
                if all((x - a) ** 2 + (z - b) ** 2 > 0.033 ** 2 for a, b in spots):
                    spots.append((x, z))
                    clay.ball(self.on_face(x, z, -0.003), rng.uniform(0.0085, 0.0125), (1, 0.45, 1), detail=2)
        clay.done(tone, voxel=None)

    def mole_part(self, spot):
        ball(0.0135, self.on_face(*spot, 0.0), material('mole', (0.06, 0.025, 0.02), rough=0.5), (1, 0.6, 1), 16)

    def earring_part(self, _):
        for side in (-1, 1):
            ring(0.058, 0.0115, (side * 0.558, -0.005, -0.185), (0.55 * side, -1, 0), stuff('brass'))

    def muffs_part(self, color):
        cup, pad = plastic(hexa(color)), material('pad', (0.03, 0.03, 0.035), rough=0.7)
        for side in (-1, 1):
            way = Vector((side, -0.12, 0.04)).normalized()
            at = Vector((side * 0.515, 0.015, -0.015))
            cylinder(0.172, 0.085, at + way * 0.010, way, pad, bevel=0.036)
            cylinder(0.158, 0.110, at + way * 0.085, way, cup, bevel=0.046)
            cylinder(0.085, 0.020, at + way * 0.140, way, stuff('steel'), bevel=0.008)
            strands([([at + way * 0.09 + Vector((0, 0, 0.13)), Vector((side * 0.625, 0.02, 0.26)), Vector((side * 0.60, 0.02, 0.40))], [0.021, 0.021, 0.018])], stuff('steel'))

    # -- hair on the head: only what shows below the hat --
    def locks(self, thetas, start, length, fat, *, out=0.02, flare=0.0, sweep=0.0, seed=1, rows=1, tip=0.14, tuck=0.0):
        rng, runs = shuffled(seed), []
        for row in range(rows):
            for theta in thetas:
                a = theta + rng.uniform(-3, 3) + row * 4
                root = self.around(a, start - row * 0.05, out)
                way = Vector((math.cos(math.radians(a)), math.sin(math.radians(a)), 0))
                side = Vector((-way.y, way.x, 0))
                size = length * rng.uniform(0.85, 1.12)
                runs.append(([root + Vector((0, 0, 0.06)), root + way * (0.02 + flare * 0.5) + Vector((0, 0, -size * 0.45)) + side * sweep * 0.4,
                              root + way * (flare - tuck * 0.35) + Vector((0, 0, -size * 0.85)) + side * sweep, root + way * (flare - tuck) + Vector((0, 0, -size)) + side * sweep],
                             [fat * 0.8, fat * rng.uniform(0.9, 1.1), fat * (0.45 + tip * 0.6), fat * tip]))
        return strands(runs, self.hair, 6)

    def hair_none(self):
        pass

    def hair_crop(self):
        self.locks([-28, -14, 0, 14, 28, 45, 135, 152, 166, 180, 194, 208], 0.26, 0.20, 0.048)
        self.locks([60, 75, 90, 105, 120], 0.26, 0.42, 0.062)

    def hair_curls(self):
        """Close, springy curls round the sides and back."""
        self.puff(0.075, 0.26, -0.10, 74, (-34, 214), 0.030)

    def hair_cloud(self):
        """A big soft head of curls that pushes out from under the hat."""
        self.puff(0.098, 0.26, -0.46, 190, (-30, 210), 0.115)

    def puff(self, size, high, low, count, span, out):
        rng, clay = shuffled(count), Clay()
        for i in range(count):
            theta = span[0] + (span[1] - span[0]) * ((i * 0.618034) % 1)
            z = low + (high - low) * ((i + 0.5) / count)
            front = min(abs(theta - span[0]), abs(theta - span[1])) / 40
            z = max(z, low + (high - low) * 0.45 * (1 - min(1, front)))
            spot = self.around(theta, max(-0.45, z), out * rng.uniform(0.55, 1.15) * min(1.0, 0.45 + front))
            spot.z = z
            clay.ball(spot, size * rng.uniform(0.75, 1.15), (1, 1, 0.92), detail=2)
        clay.done(self.hair, voxel=None)

    def hair_bob(self):
        self.locks(range(-34, 216, 7), 0.25, 0.60, 0.078, out=0.030, flare=0.060, seed=5, tip=0.62, tuck=0.075)
        self.locks(range(-30, 212, 10), 0.26, 0.50, 0.070, out=0.062, flare=0.075, seed=9, tip=0.62, tuck=0.070)
        self.locks([-52, -45, -38, 218, 225, 232], 0.27, 0.36, 0.058, out=0.030, flare=0.040, seed=3, tip=0.5, tuck=0.03)

    def hair_fringe(self):
        self.hair_crop()
        self.locks(range(-140, -46, 9), 0.275, 0.115, 0.044, out=0.030, sweep=0.075, seed=4)

    def hair_tail(self):
        """Pulled back, with a tail falling over one shoulder."""
        self.locks([-24, -10, 4, 18, 32, 148, 162, 176, 190, 204], 0.27, 0.11, 0.045, sweep=0.02)
        self.locks([60, 80, 100, 120], 0.26, 0.40, 0.060)
        base = Vector((0.43, 0.30, -0.16))
        runs, rng = [], shuffled(8)
        for _ in range(13):
            j = Vector((rng.uniform(-0.05, 0.05), rng.uniform(-0.05, 0.05), 0))
            runs.append(([base + j * 0.3, base + Vector((0.15, -0.05, -0.12)) + j, base + Vector((0.20, -0.20, -0.36)) + j * 1.3, base + Vector((0.11, -0.32, -0.62)) + j * 0.6],
                         [0.035, 0.062, 0.056, 0.004]))
        strands(runs, self.hair, 6)
        ring(0.075, 0.026, base + Vector((0.055, -0.012, -0.03)), (0.8, -0.2, -0.6), cloth(hexa('#e8574e')))

    def hair_braids(self):
        self.locks([-26, -12, 2, 16, 30, 150, 164, 178, 192, 206], 0.27, 0.14, 0.046)
        self.locks(range(50, 131, 12), 0.26, 0.34, 0.060)
        clay = Clay()
        for side in (-1, 1):
            path = catmull([(side * 0.50, 0.10, -0.14), (side * 0.585, -0.06, -0.32), (side * 0.545, -0.26, -0.53), (side * 0.47, -0.36, -0.76)], 5)
            for i, spot in enumerate(path):
                size = 0.074 - 0.0017 * i
                sway = 0.026 if i % 2 else -0.026
                clay.ball(Vector(spot) + Vector((sway, 0, 0)), size, (1.0, 0.8, 0.86), (0, sway * 14, 0), detail=2)
            end = Vector(path[-1])
            ring(0.040, 0.020, end + Vector((0, 0, -0.045)), (0, 0.3, 1), cloth(hexa('#35c3d8')))
            strands([([end + Vector((0, 0, -0.05)), end + Vector((k * 0.018, -0.01, -0.10)), end + Vector((k * 0.030, 0, -0.17))], [0.026, 0.030, 0.003]) for k in (-1, 0, 1)], self.hair)
        clay.done(self.hair, voxel=None)


# ---------- The body ----------
LEVELS = [(-0.46, 0.20, 0.19, 0.05), (-0.60, 0.27, 0.23, 0.05), (-0.70, 0.50, 0.31, 0.04), (-0.84, 0.625, 0.39, 0.03), (-1.08, 0.665, 0.455, 0.0),
          (-1.38, 0.680, 0.510, -0.02), (-1.64, 0.645, 0.480, 0.0), (-1.86, 0.560, 0.420, 0.02)]


def body(theta, z, grow=0.0):
    """A point on the stocky torso."""
    levels = LEVELS
    for (za, *a), (zb, *b) in zip(levels, levels[1:]):
        if z >= zb or (zb, *b) == levels[-1]:
            t = min(1, max(0, (z - za) / (zb - za)))
            t = t * t * (3 - 2 * t) * 0.5 + t * 0.5
            rx, ry, cy = (p + (q - p) * t for p, q in zip(a, b))
            break
    c, s, n = math.cos(math.radians(theta)), math.sin(math.radians(theta)), 2 / 2.6
    return Vector(((rx + grow) * math.copysign(abs(c) ** n, c), cy + (ry + grow) * math.copysign(abs(s) ** n, s), z))


def torso(who):
    shirt, vest = cloth(hexa(who.get('shirt', '#3f5f82'))), cloth(hexa(who.get('vest', '#e8743b')))
    silver = material('stripe', (0.80, 0.84, 0.88), rough=0.32, metallic=0.35, bump=0.25, bump_scale=90, glow=0.06)
    sheet(lambda u, v: body(360 * u, -0.47 - 1.42 * v), 64, 36, shirt, wrap=True)

    def panel(side, grow, z0, z1, inner, outer):
        def func(u, v):
            z = z0 + (z1 - z0) * v
            open_by = 11 + 34 * ease(-0.98, -0.62, z)
            return body(FRONT + side * (max(open_by, inner) + (outer - max(open_by, inner)) * u), z, grow)
        return func
    for side in (-1, 1):
        sheet(panel(side, 0.022, -0.63, -1.58, 0, 180), 40, 26, vest, thickness=0.026, rounded=True)
        for low in (-1.06, -1.30):
            sheet(panel(side, 0.050, low, low - 0.095, 0, 180), 40, 2, silver, thickness=0.010)
        sheet(lambda u, v, s=side: body(FRONT + s * (43 + 11 * u), -0.665 - 0.39 * v, 0.050), 3, 14, silver, thickness=0.010)
    collar = who.get('scarf')
    if collar:
        scarf(cloth(hexa(collar), 0.2))
    else:
        for side in (-1, 1):
            clay = Clay().limb([(side * 0.05, -0.30, -0.655), (side * 0.20, -0.21, -0.565), (side * 0.27, 0.06, -0.520), (side * 0.10, 0.27, -0.50)], [0.048, 0.056, 0.055, 0.05], 7)
            clay.done(shirt, 0.014, 5)
        for i in range(2):
            ball(0.022, body(FRONT, -0.78 - 0.15 * i, 0.006), material('button', (0.85, 0.82, 0.74), rough=0.35, coat=0.5), (1, 0.5, 1), 20)


def scarf(mat):
    """A neckerchief: two rolled folds, a knot and a short bib."""
    clay = Clay()
    for z, major, minor in ((-0.545, 0.285, 0.062), (-0.625, 0.330, 0.066)):
        for i in range(44):
            a = 2 * math.pi * i / 44
            clay.ball((major * math.cos(a), 0.03 + major * 0.92 * math.sin(a), z + 0.020 * math.sin(3 * a) - 0.030 * max(0, -math.sin(a))), minor * (1 + 0.12 * math.sin(5 * a)), detail=2)
    clay.limb([(-0.17, -0.345, -0.655), (0, -0.420, -0.735), (0.17, -0.345, -0.655)], [0.050, 0.075, 0.050], 6)
    clay.limb([(0.0, -0.405, -0.70), (0.0, -0.455, -0.84), (0.01, -0.460, -0.96)], [0.085, 0.060, 0.016], 6)
    clay.done(mat, 0.014, 4)


# ---------- Ten people ----------
OPEN, HAPPY, SOFT = (47, -52, 0), (44, -40, 0), (37, -44, 0)
PEOPLE = [
    dict(skin='#eab690', hair='#7a4526', style='crop', moustache='walrus', mouth='grin', mouth_width=0.92, mouth_z=-0.322, brows=((0.024, 1.4, 1.15),) * 2, lids=(HAPPY, HAPPY),
         nose=(1.18, 1.05, 0.0), jaw=0.6, iris='#5b7f43', shirt='#3f5f82', turn=(0, 3, 12)),
    dict(skin='#7b4a2e', hair='#1c1210', style='curls', glasses='round', mouth='grin', brows=((0.037, 0.9, 0.9),) * 2, lids=(OPEN, OPEN),
         nose=(1.10, 0.85, 0.0), jaw=-0.2, cheeks=1.05, iris='#4a2a14', shirt='#6a6f4a', scarf='#f0b93a', turn=(0, -4, -12)),
    dict(skin='#f6cfae', hair='#cf5a22', style='braids', freckles=12, mouth='grin', gap=True, brows=((0.032, 1.8, 0.85),) * 2, lids=(OPEN, OPEN), lashes=1.3,
         nose=(0.82, 0.80, -0.012), jaw=-0.5, cheeks=1.12, iris='#3f8d6d', shirt='#54729b', turn=(0, 4, 8)),
    dict(skin='#a86c43', hair='#1b1413', style='crop', beard='full', moustache='chevron', mouth='grin', mouth_width=0.84, mouth_z=-0.318, brows=((0.018, 0.5, 1.35),) * 2, lids=(HAPPY, HAPPY),
         nose=(1.12, 1.15, 0.012), jaw=0.5, iris='#3b2413', shirt='#8a5a3b', turn=(0, -3, 13)),
    dict(skin='#efc4a4', hair='#d9d6d2', style='bob', glasses='square', mouth='smile', brows=((0.030, 1.1, 0.85),) * 2, lids=(SOFT, SOFT), lashes=1.3,
         nose=(0.92, 1.0, 0.0), cheeks=1.10, chin=0.95, iris='#5a7f9c', shirt='#6d5a86', scarf='#4aa7a0', turn=(0, 4, -13)),
    dict(skin='#d79a6b', hair='#17131a', style='tail', mole=(-0.235, -0.215), mouth='grin', brows=((0.030, 1.6, 0.9),) * 2, lids=(OPEN, OPEN), lashes=1.5,
         nose=(0.86, 0.82, 0.0), jaw=-0.6, cheeks=1.05, iris='#43281a', shirt='#4c6b58', turn=(0, -4, -9)),
    dict(skin='#5a3422', hair='#120d0c', style='none', muffs='#f08a2c', mouth='laugh', brows=((0.034, 0.7, 1.05),) * 2, lids=(HAPPY, HAPPY),
         nose=(1.22, 0.90, 0.0), jaw=0.3, cheeks=1.08, iris='#2f1a10', shirt='#b08a4e', turn=(0, 4, 10)),
    dict(skin='#dca379', hair='#f0ece4', style='crop', moustache='handlebar', mouth='grin', mouth_width=0.80, mouth_z=-0.330, brows=((0.022, 2.0, 1.5),) * 2, lids=(SOFT, SOFT),
         nose=(1.25, 1.25, 0.015), jaw=0.2, cheeks=1.06, iris='#4f7fae', shirt='#466a74', scarf='#c8473f', turn=(0, -3, -14)),
    dict(skin='#f0c9a0', hair='#241b1d', style='fringe', mouth='smile', brows=((0.036, 1.1, 0.95),) * 2, lids=(OPEN, OPEN),
         nose=(0.95, 0.78, 0.0), jaw=0.0, iris='#3a2416', shirt='#3d4b6b', scarf='#f2a33c', turn=(0, 5, 11)),
    dict(skin='#8f5836', hair='#2a1712', style='cloud', earring=True, mouth='grin', brows=((0.032, 1.8, 1.0),) * 2, lids=(SOFT, SOFT), lashes=1.5,
         nose=(1.05, 0.88, 0.0), jaw=-0.4, cheeks=1.08, iris='#6a4420', shirt='#7a4b62', turn=(0, -4, -11)),
]


def worker(who, hat, head_turn=(0, 0, 0), hat_turn=(-7, 0, 0), hat_drop=0.0, lamp=True):
    """Head, hat and torso. Unless told otherwise the eyes keep looking at the viewer when the head turns."""
    who = {'gaze': (-0.75 * head_turn[2], 0), **who}
    with Gather() as head:
        Head(who)
        with Gather() as hat_parts:
            hard_hat(hexa(hat), lamp)
        hat_parts.place((0, 0.015, 0.262 - hat_drop), hat_turn)
    pitch, roll, yaw = head_turn
    head.place((0, 0, 0), (pitch, roll, yaw))
    torso(who)
    return head.pivot


# ---------- Arms, hands and props ----------
def arm(shoulder, elbow, wrist, shirt, bare):
    """A rolled-up sleeve and a sturdy forearm."""
    shoulder, elbow, wrist = Vector(shoulder), Vector(elbow), Vector(wrist)
    down = (wrist - elbow).normalized()
    Clay().limb([shoulder, shoulder.lerp(elbow, 0.5) + Vector((0, 0, 0.02)), elbow, elbow + down * 0.10], [0.225, 0.205, 0.190, 0.172], 7).done(shirt, 0.017, 5)
    ring(0.150, 0.036, elbow + down * 0.135, down, shirt)
    Clay().limb([elbow + down * 0.08, elbow.lerp(wrist, 0.62), wrist], [0.128, 0.128, 0.104], 7).done(bare, 0.016, 4)


def cuff(wrist, hand, mat):
    way = (Vector(wrist) - Vector(hand)).normalized()
    ring(0.112, 0.030, Vector(wrist) + way * 0.015, way, mat)


def grip(at, axis, wrist, radius, mat, thumb=1):
    """A gloved hand closed round a handle, with the fingers on the side we can see."""
    at, axis, wrist = Vector(at), Vector(axis).normalized(), Vector(wrist)
    palm = wrist - at
    palm = (palm - axis * palm.dot(axis)).normalized()
    front = axis.cross(palm)
    if front.y > 0:
        front.negate()
    clay = Clay()
    middle = at + palm * (radius + 0.060)
    clay.ball(middle, 0.118).ball(middle + axis * 0.055, 0.100).ball(middle - axis * 0.055, 0.100)
    clay.limb([middle, wrist], [0.098, 0.100], 5)
    for i in range(4):
        offset = axis * (0.118 - 0.078 * i)
        path = [at + offset + (palm * math.cos(math.radians(a)) + front * math.sin(math.radians(a))) * (radius + 0.044) for a in (25, 70, 115, 160, 200)]
        clay.limb(path, [0.050, 0.049, 0.047, 0.044, 0.036], 4)
    clay.limb([middle + axis * 0.10, at + axis * (0.175 * thumb) + (palm * 0.55 + front * 0.6) * (radius + 0.05), at + axis * (0.205 * thumb) + (palm * -0.25 + front * 0.95) * (radius + 0.045)],
              [0.058, 0.050, 0.040], 6)
    clay.done(mat, 0.013, 3)
    cuff(wrist, middle, mat)


def fist(at, wrist, mat, thumb=False, mirror=1):
    """A closed glove seen from the knuckles, thumb up when things are going well."""
    at, wrist = Vector(at), Vector(wrist)
    spot = lambda x, y, z: at + Vector((x * mirror, y, z))  # noqa: E731
    clay = Clay().ball(at, 0.138, (0.98, 0.86, 1.02))
    for i in range(4):
        z = 0.086 - 0.060 * i
        clay.limb([spot(-0.095, -0.040, z), spot(-0.050, -0.135, z), spot(0.045, -0.140, z), spot(0.100, -0.080, z)], [0.041, 0.045, 0.043, 0.037], 5)
    if thumb:
        clay.limb([spot(-0.050, -0.015, 0.085), spot(-0.036, -0.045, 0.195), spot(-0.052, -0.040, 0.285), spot(-0.076, -0.030, 0.340)], [0.062, 0.052, 0.050, 0.040], 6)
    clay.limb([at, wrist], [0.095, 0.100], 5)
    clay.done(mat, 0.0135, 3)
    cuff(wrist, at, mat)


def pipe_wrench():
    """Standing along Z, held around z = 0, jaws at the top."""
    red, steel, dark, brass = stuff('enamel'), stuff('steel'), stuff('iron'), stuff('brass')
    box((0.105, 0.070, 0.92), (0, 0, -0.10), mat=red, bevel=0.022)
    box((0.050, 0.080, 0.66), (0, 0, -0.10), mat=stuff('enamel', color=(0.42, 0.03, 0.02)), bevel=0.012)
    ring(0.050, 0.020, (0, 0, -0.60), (0, 1, 0), red)
    box((0.190, 0.095, 0.21), (0.015, 0, 0.445), mat=red, bevel=0.028)
    box((0.165, 0.085, 0.085), (0.070, 0, 0.575), mat=steel, bevel=0.014)
    box((0.066, 0.070, 0.50), (-0.055, 0, 0.560), mat=steel, bevel=0.012)
    box((0.255, 0.082, 0.105), (0.045, 0, 0.800), mat=steel, bevel=0.024)
    box((0.070, 0.080, 0.055), (0.140, 0, 0.735), mat=steel, bevel=0.012)
    for i in range(6):
        for z, tip in ((0.628, 1), (0.722, -1)):
            box((0.018, 0.078, 0.022), (0.010 + 0.026 * i, 0, z), (0, math.radians(45), 0), dark, 0.002)
    for i in range(3):
        cylinder(0.062, 0.026, (-0.055, 0, 0.300 + 0.030 * i), (0, 0, 1), brass, bevel=0.005, vertices=14)
    for z in (0.10, -0.30):
        cylinder(0.020, 0.086, (0, 0, z), (0, 1, 0), brass, bevel=0.004, vertices=20)


def cracked_pipe():
    """Glass and copper, standing along Z, with a red-hot fracture facing the viewer (-Y)."""
    copper, brass, iron = stuff('copper'), stuff('brass'), stuff('iron')
    for end in (-1, 1):
        cylinder(0.205, 0.060, (0, 0, end * 0.640), (0, 0, 1), copper, bevel=0.013)
        cylinder(0.205, 0.045, (0, 0, end * 0.700), (0, 0, 1), copper, bevel=0.013)
        cylinder(0.190, 0.012, (0, 0, end * 0.671), (0, 0, 1), iron, bevel=0)
        cylinder(0.158, 0.150, (0, 0, end * 0.545), (0, 0, 1), copper, bevel=0.008)
        for z in (0.475, 0.560):
            ring(0.158, 0.017, (0, 0, end * z), (0, 0, 1), brass)
        for i in range(8):
            a = math.pi * i / 4 + 0.2
            cylinder(0.021, 0.036, (0.178 * math.cos(a), 0.178 * math.sin(a), end * 0.598), (0, 0, 1), brass, bevel=0.003, vertices=6)
    core = bpy.data.materials.new('smoky')
    core.use_nodes = True
    nodes, links = core.node_tree.nodes, core.node_tree.links
    shader, coords, far, fade = nodes['Principled BSDF'], nodes.new('ShaderNodeTexCoord'), nodes.new('ShaderNodeVectorMath'), nodes.new('ShaderNodeMapRange')
    far.operation = 'LENGTH'
    fade.interpolation_type = 'SMOOTHSTEP'
    fade.inputs['From Max'].default_value, fade.inputs['To Min'].default_value, fade.inputs['To Max'].default_value = 0.42, 1.5, 0.02
    shader.inputs['Base Color'].default_value, shader.inputs['Roughness'].default_value = (0.035, 0.016, 0.014, 1), 0.3
    shader.inputs['Emission Color'].default_value = (1.0, 0.085, 0.012, 1)
    links.new(coords.outputs['Object'], far.inputs[0])
    links.new(far.outputs['Value'], fade.inputs['Value'])
    links.new(fade.outputs['Result'], shader.inputs['Emission Strength'])
    tube(line((0, 0, -0.48), (0, 0, 0.48), 8), 0.118, core, resolution=16)
    tube(line((0, 0, -0.48), (0, 0, 0.48), 8), 0.140, glass_front(1.15, (1, 0.93, 0.88)), resolution=16)
    hot, warm = glow((1.0, 0.56, 0.16), 6), glow((1.0, 0.07, 0.015), 2.6)
    zigzag = [(-0.05, 0.31), (0.035, 0.225), (-0.030, 0.150), (0.055, 0.060), (-0.045, -0.015), (0.030, -0.110), (-0.025, -0.185), (0.040, -0.295)]
    on_tube = lambda x, z, r=0.146: (x, -math.sqrt(max(0, r * r - x * x)), z)  # noqa: E731
    main = [on_tube(*p) for p in zigzag]
    branches = [[(0.035, 0.225), (0.085, 0.250), (0.115, 0.300)], [(0.055, 0.060), (0.100, 0.045), (0.128, 0.085)], [(-0.045, -0.015), (-0.095, 0.010), (-0.125, -0.030)], [(0.030, -0.110), (0.085, -0.135), (0.118, -0.115)], [(-0.025, -0.185), (-0.080, -0.215), (-0.105, -0.270)]]
    curve = lambda runs, mat: [strands([(run, radii)], mat, per=1, resolution=3) for run, radii in runs]  # noqa: E731
    curve([(main, [0.004, 0.013, 0.015, 0.018, 0.018, 0.015, 0.012, 0.004])], hot)
    curve([([on_tube(*p) for p in branch], [0.011, 0.007, 0.002]) for branch in branches], hot)
    curve([([on_tube(x, z, 0.120) for x, z in zigzag], [0.010, 0.026, 0.029, 0.033, 0.033, 0.029, 0.024, 0.010])], warm)
    haze((0, -0.24, 0), 0.50, (1.0, 0.12, 0.03), 1.1)


# ---------- Lights ----------
def backdrop(color, strength):
    world = bpy.data.worlds.new('world')
    bpy.context.scene.world = world
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (*color, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = strength


def portrait_lights(rim=(1.0, 0.96, 0.90), rim_power=70, key=158, fill=30, ambient=0.42):
    backdrop((0.80, 0.84, 1.0), ambient)
    light('AREA', (-2.5, -3.2, 2.3), key, (1.0, 0.93, 0.83), 1.7, target=(0, 0, 0.05))
    light('AREA', (3.0, -2.6, 0.2), fill, (0.74, 0.84, 1.0), 2.6, target=(0, 0, -0.1))
    light('AREA', (0.3, -3.2, -1.7), 20, (1.0, 0.86, 0.72), 2.2, target=(0, 0, 0.1))
    light('AREA', (2.4, 2.3, 1.7), rim_power, rim, 1.2, target=(0, 0, 0.1))
    light('AREA', (-2.4, 2.4, 1.5), rim_power * 0.7, rim, 1.2, target=(0, 0, 0.1))


# ---------- Pictures ----------
def face(index):
    reset()
    LIFT['hat'] = 0.27
    portrait_lights()
    who = PEOPLE[index]
    worker(who, HATS[index], who['turn'])
    size = 384 if '--big' in ARGS else 192
    camera_look((0, -4.35, 0.12), (0, 0, 0.068), 94, size, size)
    render(f'face-{index}')


LEATHER, TAR = '#c08a4c', '#5b3f4c'


def role_crew():
    """Proud of the day's work: thumb up, wrench on the shoulder, light off the water behind."""
    reset()
    LIFT['hat'] = 0.18
    portrait_lights(rim=hexa('#4cd7ea'), rim_power=250, key=150, fill=30, ambient=0.30)
    who = dict(skin='#b47547', hair='#3a1d12', style='cloud', freckles=9, mouth='grin', mouth_width=1.06, brows=((0.034, 1.0, 1.0),) * 2, lids=(OPEN, OPEN), lashes=1.4,
               nose=(1.02, 0.92, 0.0), jaw=-0.2, cheeks=1.10, iris='#2f8c8c', shirt='#3f5f82', scarf='#35a6b8')
    worker(who, '#ffc24a', (-2, -5, -10), (-9, 0, 0))
    shirt, bare, glove = cloth(hexa(who['shirt'])), skin(hexa(who['skin'])), material('glove', hexa(LEATHER), rough=0.7, bump=0.3, bump_scale=40, vary=0.15, dirt=(0.10, 0.05, 0.02))
    hold, up = Vector((0.66, -0.56, -1.04)), Vector((0.27, 0.42, 0.86)).normalized()
    wrist = Vector((0.80, -0.38, -1.20))
    arm((0.60, 0.02, -0.88), (0.98, -0.06, -1.36), wrist, shirt, bare)
    grip(hold, up, wrist, 0.066, glove)
    with Gather() as tool:
        pipe_wrench()
    tool.place(hold)
    tool.pivot.rotation_mode = 'QUATERNION'
    tool.pivot.rotation_quaternion = up.to_track_quat('Z', 'Y') @ Euler((0, 0, math.radians(-14))).to_quaternion()
    tool.pivot.scale = (1.12,) * 3
    raised, below = Vector((-0.80, -0.62, -0.90)), Vector((-0.86, -0.47, -1.10))
    arm((-0.60, 0.02, -0.88), (-0.98, -0.10, -1.40), below, shirt, bare)
    fist(raised, below, glove, thumb=True)
    camera_look((0, -6.4, -0.10), (0.0, 0, -0.355), 88, 640, 640)
    render('role-crew')


def role_saboteur():
    """Same clothes, same hat, other plans."""
    reset()
    LIFT['hat'] = 0.12
    backdrop((0.40, 0.26, 0.62), 0.20)
    light('AREA', (-3.4, -1.9, 1.5), 128, (1.0, 0.90, 0.82), 1.0, target=(0, 0, -0.05))
    light('AREA', (2.6, 1.9, 1.3), 330, hexa('#ff5a2c'), 1.1, target=(0, 0, 0))
    light('AREA', (-2.5, 2.4, 1.2), 170, hexa('#ff3d22'), 1.2, target=(0, 0, 0))
    light('AREA', (2.4, -2.8, -1.2), 7, hexa('#ff5a3c'), 1.6, target=(0, 0, -0.2))
    who = dict(skin='#d6a07c', hair='#1d1416', style='crop', beard='goatee', mouth='smirk', mouth_z=-0.275, mouth_width=1.15, brows=((-0.034, -24, 1.35), (0.046, 6, 1.35)), lids=((14, -44, 15), (38, -44, -3)),
               gaze=(-19, 4), nose=(1.02, 1.25, 0.020), jaw=0.15, chin=1.05, iris='#b8571c', shirt='#3a3440', vest='#a8472a', scarf='#2b1f2b')
    worker(who, '#ffc24a', (5, 6, 15), (-6, -18, 0), -0.022)
    shirt, bare, glove = cloth(hexa(who['shirt'])), skin(hexa(who['skin'])), material('glove', hexa(TAR), rough=0.6, bump=0.3, bump_scale=40, vary=0.15, dirt=(0.02, 0.01, 0.01))
    middle, along = Vector((0.0, -0.80, -0.97)), Vector((0.93, -0.02, 0.36)).normalized()
    with Gather() as pipe:
        cracked_pipe()
    pipe.place(middle)
    pipe.pivot.rotation_mode = 'QUATERNION'
    face_us = Vector((0, -1, 0)) - along * along.dot(Vector((0, -1, 0)))
    y = -face_us.normalized()
    pipe.pivot.rotation_quaternion = Matrix((y.cross(along), y, along)).transposed().to_quaternion()
    for side, reach in ((-1, 0.435), (1, 0.435)):
        spot = middle + along * side * reach
        wrist = spot + Vector((side * 0.10, 0.20, -0.14))
        arm((side * 0.60, 0.02, -0.88), (side * 0.99, -0.12, -1.38 if side < 0 else -1.26), wrist, shirt, bare)
        grip(spot, along * -side, wrist, 0.150, glove)
    light('POINT', middle + Vector((0, -0.34, 0.10)), 5, (1.0, 0.16, 0.05), 0.10)
    light('POINT', middle + Vector((0, 0.18, 0.30)), 2.6, (1.0, 0.20, 0.06), 0.10)
    camera_look((0, -6.4, -0.10), (0.0, 0, -0.355), 88, 640, 640)
    render('role-saboteur')


# ---------- The end of a shift ----------
def legs(trousers, boots):
    """Belt, short sturdy legs and big boots; the soles are at z = -2.60."""
    sheet(lambda u, v: body(360 * u, -1.60 - 0.14 * v, 0.030), 64, 2, material('belt', hexa('#4a2c1a'), rough=0.55, coat=0.2), wrap=True, thickness=0.02)
    box((0.17, 0.04, 0.13), body(FRONT, -1.67, 0.055), mat=stuff('brass'), bevel=0.02)
    clay = Clay().ball((0, 0.02, -1.80), 0.50, (1.10, 0.86, 0.40))
    for side in (-1, 1):
        clay.limb([(side * 0.26, 0.02, -1.80), (side * 0.30, 0.0, -2.06), (side * 0.31, 0.02, -2.32)], [0.29, 0.245, 0.215], 6)
    clay.done(trousers, 0.024, 5)
    clay = Clay()
    for side in (-1, 1):
        clay.ball((side * 0.33, 0.02, -2.36), 0.215, (1, 1.05, 0.8)).ball((side * 0.35, -0.17, -2.45), 0.215, (1.0, 1.25, 0.62))
    clay.done(boots, 0.022, 4)
    for side in (-1, 1):
        sole = cylinder(0.225, 0.075, (side * 0.345, -0.085, -2.565), (0, 0, 1), stuff('iron'), bevel=0.02)
        sole.scale = (1.02, 1.62, 1)


def pose_arm(side, kind, shirt, bare, glove):
    shoulder = (side * 0.60, 0.02, -0.88)
    elbow, wrist, hand = {
        'high': ((0.98, -0.06, -0.46), (0.93, -0.16, 0.16), (0.90, -0.17, 0.40)), 'up': ((1.06, -0.08, -0.80), (1.04, -0.32, -0.28), (1.02, -0.36, -0.05)),
        'thumb': ((0.98, -0.10, -1.40), (0.90, -0.50, -1.06), (0.84, -0.64, -0.86)), 'hip': ((1.10, 0.06, -1.30), (0.82, -0.30, -1.55), (0.72, -0.36, -1.60)),
        'down': ((0.88, 0.02, -1.32), (0.90, -0.12, -1.68), (0.90, -0.14, -1.86)),
    }[kind]
    flip = lambda p: (side * p[0], p[1], p[2])  # noqa: E731
    arm(shoulder, flip(elbow), flip(wrist), shirt, bare)
    fist(flip(hand), flip(wrist), glove, thumb=kind == 'thumb', mirror=-side)


def figure(who, hat, at, *, scale=0.62, turn=0, head=(0, 0, 0), arms=('high', 'high'), full=True, trousers='#39445c', glove=LEATHER, hat_turn=(-9, 0, 0), drop=0.0, prop=None, lean=0):
    """A whole worker standing at `at`, which is where the boots touch the ground."""
    with Gather() as whole:
        worker(who, hat, head, hat_turn, drop)
        shirt, bare = cloth(hexa(who.get('shirt', '#3f5f82'))), skin(hexa(who['skin']))
        gloves = material('glove', hexa(glove), rough=0.7, bump=0.3, bump_scale=40, vary=0.15, dirt=(0.05, 0.025, 0.012))
        for side, kind in zip((-1, 1), arms):
            if kind:
                pose_arm(side, kind, shirt, bare, gloves)
        if full:
            legs(cloth(hexa(trousers)), material('boot', hexa('#5a3a22'), rough=0.6, vary=0.2, bump=0.25, dirt=(0.04, 0.02, 0.01)))
        if prop:
            prop(shirt, bare, gloves)
    whole.place((at[0], at[1], at[2] + 2.60 * scale), (0, lean, turn), scale)
    return whole


def sky(stops, stars, seed=5):
    """A painted backdrop far behind everything: (height 0..1, colour) stops, plus stars."""
    mat = bpy.data.materials.new('sky')
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.remove(nodes['Principled BSDF'])
    coords, split, ramp, shine = (nodes.new(f'ShaderNode{kind}') for kind in ('TexCoord', 'SeparateXYZ', 'ValToRGB', 'Emission'))
    band = ramp.color_ramp
    while len(band.elements) < len(stops):
        band.elements.new(0.5)
    for element, (height, color) in zip(band.elements, stops):
        element.position, element.color = height, (*hexa(color), 1)
    links.new(coords.outputs['Generated'], split.inputs['Vector'])
    links.new(split.outputs['Y'], ramp.inputs['Fac'])
    links.new(ramp.outputs['Color'], shine.inputs['Color'])
    links.new(shine.outputs['Emission'], nodes['Material Output'].inputs['Surface'])
    bpy.ops.mesh.primitive_plane_add(size=1, location=(0, 34, 8), rotation=(math.radians(90), 0, 0))
    plane = bpy.context.object
    plane.scale = (90, 24, 1)
    plane.data.materials.append(mat)
    plane.visible_shadow = plane.visible_diffuse = False
    if stars:
        rng, clay = shuffled(seed), Clay()
        for _ in range(stars):
            clay.ball((rng.uniform(-22, 22), 33, rng.uniform(3.4, 13.5)), rng.choice((0.022, 0.028, 0.036, 0.055)), detail=1)
        clay.done(glow((0.86, 0.92, 1.0), 2.4), voxel=None)


def desert(mat, lumps=0.09, seed=2):
    offset = Vector((seed * 3.7, seed * 1.9, 0))

    def ground(u, v):
        x, y = -17 + 34 * u, -8 + 34 * v * v
        rise = lumps * fractal.fractal(Vector((x * 0.7, y * 0.7, 0)) + offset, 1, 2, 4) + 0.45 * ease(6, 22, y) * (1 + fractal.noise(Vector((x * 0.25, 0, 3)) + offset))
        return Vector((x, y, rise * ease(-0.6, 1.5, abs(y + 1) + abs(x) * 0.12 + 0.4)))
    return sheet(ground, 150, 80, mat)


def cracked_earth(color, crack):
    """Dried mud: plates of two sizes with deep dark gaps between them."""
    mat = material('mud', color, rough=0.95, vary=0.30, grain=1.3)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    shader = nodes['Principled BSDF']
    coords, warp, shift = nodes.new('ShaderNodeTexCoord'), nodes.new('ShaderNodeTexNoise'), nodes.new('ShaderNodeMix')
    warp.inputs['Scale'].default_value = 1.6
    shift.data_type, shift.inputs['Factor'].default_value = 'VECTOR', 0.16
    links.new(coords.outputs['Object'], warp.inputs['Vector'])
    links.new(coords.outputs['Object'], shift.inputs[4])
    links.new(warp.outputs['Color'], shift.inputs[5])
    height = None
    for scale, width in ((1.15, 0.045), (3.1, 0.030)):
        cells, edge = nodes.new('ShaderNodeTexVoronoi'), nodes.new('ShaderNodeMapRange')
        cells.feature = 'DISTANCE_TO_EDGE'
        cells.inputs['Scale'].default_value = scale
        edge.interpolation_type = 'SMOOTHSTEP'
        edge.inputs['From Max'].default_value = width
        links.new(shift.outputs[1], cells.inputs['Vector'])
        links.new(cells.outputs['Distance'], edge.inputs['Value'])
        if height:
            both = nodes.new('ShaderNodeMath')
            both.operation = 'MINIMUM'
            links.new(height, both.inputs[0])
            links.new(edge.outputs['Result'], both.inputs[1])
            height = both.outputs['Value']
        else:
            height = edge.outputs['Result']
    before = shader.inputs['Base Color'].links[0].from_socket
    mix, bumps = nodes.new('ShaderNodeMix'), nodes.new('ShaderNodeBump')
    mix.data_type = 'RGBA'
    mix.inputs['A'].default_value = (*crack, 1)
    links.new(height, mix.inputs['Factor'])
    links.new(before, mix.inputs['B'])
    links.new(mix.outputs['Result'], shader.inputs['Base Color'])
    bumps.inputs['Strength'].default_value, bumps.inputs['Distance'].default_value = 1.0, 0.09
    links.new(height, bumps.inputs['Height'])
    links.new(bumps.outputs['Normal'], shader.inputs['Normal'])
    return mat


def tower(at, full, scale=1.0, lean=0):
    """The water tank on its trestle: brim-full and glowing, or split open and bone dry."""
    with Gather() as parts:
        copper = stuff('copper') if full else stuff('copper', color=(0.50, 0.20, 0.10), rough=0.5, dirt=(0.12, 0.05, 0.03), dirt_amount=0.95)
        brass, wood, dark = stuff('brass'), stuff('wood'), material('hollow', (0.012, 0.007, 0.007), rough=0.9)
        cylinder(1.0, 1.50, (0, 0, 2.55), mat=copper, bevel=0.05, vertices=96)
        for z in (1.86, 2.30, 2.80, 3.24):
            ring(1.005, 0.038, (0, 0, z), (0, 0, 1), brass)
        bpy.ops.mesh.primitive_cone_add(vertices=64, radius1=1.10, radius2=0.16, depth=0.46, location=(0, 0, 3.52))
        dress(bpy.context.object, copper, bevel=0.02)
        ball(0.12, (0, 0, 3.80), brass)
        for i in range(20):
            a = 2 * math.pi * i / 20
            for z in (2.05, 3.02):
                ball(0.030, (1.0 * math.cos(a), 1.0 * math.sin(a), z), brass, segments=12)
        for x in (-0.74, 0.74):
            for y in (-0.6, 0.6):
                box((0.15, 0.15, 1.85), (x * 1.08, y * 1.08, 0.88), (0, math.radians(-4 * (1 if x > 0 else -1)), 0), wood, 0.02)
        for z, tilt in ((0.62, 24), (1.18, -24)):
            box((1.75, 0.07, 0.12), (0, -0.70, z), (0, math.radians(tilt), 0), wood, 0.015)
        box((2.0, 1.65, 0.12), (0, 0, 1.76), mat=wood, bevel=0.02)
        cylinder(0.13, 1.6, (0, 0, 0.95), mat=copper, bevel=0.02)
        if full:
            box((0.34, 0.10, 0.92), (0, -0.99, 2.55), mat=brass, bevel=0.04)
            box((0.22, 0.12, 0.80), (0, -1.0, 2.55), mat=glow(hexa('#3fd6ea'), 1.5), bevel=0.03)
        else:
            tear = [(0.00, 3.16, 0.0), (0.10, 2.98, 0.045), (-0.09, 2.86, 0.085), (0.13, 2.68, 0.120), (-0.07, 2.52, 0.155), (0.15, 2.36, 0.115), (-0.02, 2.22, 0.070), (0.09, 2.08, 0.030), (0.03, 1.94, 0.0)]
            on = lambda x, z, r=1.006: (x, -math.sqrt(r * r - x * x), z)  # noqa: E731
            sheet(lambda u, v: on(tear[round(v * 8)][0] + (2 * u - 1) * tear[round(v * 8)][2], tear[round(v * 8)][1], 1.012), 6, 8, dark)
            for side in (-1, 1):
                strands([([on(x + side * w, z, 1.018) for x, z, w in tear], [0.004] + [0.021] * 7 + [0.004])], brass, per=1, resolution=3)
                for x, z, w in tear[2:7]:  # torn metal curling outwards
                    root = Vector(on(x + side * w, z, 1.01))
                    strands([([root, root + Vector((side * 0.05, -0.07, 0.02)), root + Vector((side * 0.10, -0.10, -0.03))], [0.045, 0.034, 0.002])], copper, per=3, resolution=2)
            ball(0.045, (0.02, -1.09, 1.52), material('drip', (0.05, 0.45, 0.6), rough=0.05, coat=1, glow=0.5), (0.8, 0.8, 1.35), 24)
    parts.place(at, (0, lean, 0), scale)


def geyser(at, height=2.9):
    """The spring breaks through: a braided column, a foaming crown, falling arcs and spray."""
    rng = shuffled(12)
    water = material('spring', (0.02, 0.50, 0.66), rough=0.10, coat=1, glow=0.85, glow_color=(0.04, 0.72, 0.92))
    foam = material('foam', (0.74, 0.95, 0.98), rough=0.45, glow=0.62, glow_color=(0.45, 0.93, 1.0))
    base = Vector(at)

    def column(u, v):
        a = 2 * math.pi * u
        r = 0.42 * (1 - v) ** 4 + 0.19 + 0.16 * v ** 3
        r *= 1 + 0.30 * fractal.noise(Vector((math.cos(a) * 1.5, math.sin(a) * 1.5, v * 5.5))) + 0.10 * math.sin(4 * a + v * 13)
        return base + Vector((r * math.cos(a), r * math.sin(a), height * v))
    sheet(column, 72, 80, water, wrap=True)
    for k in range(5):  # white ropes winding up the column
        path, radii = [], []
        for i in range(15):
            v = i / 14
            a = 2 * math.pi * k / 5 + v * 3.4
            r = 0.40 * (1 - v) ** 4 + 0.205 + 0.17 * v ** 3
            path.append(base + Vector((r * math.cos(a), r * math.sin(a), height * v)))
            radii.append(0.030 + 0.022 * math.sin(v * 9 + k))
        strands([(path, radii)], foam, per=4)
    crown, splash = Clay(), Clay()
    for _ in range(150):
        a, d = rng.uniform(0, 2 * math.pi), rng.uniform(0, 1) ** 0.6 * 0.92
        crown.ball(base + Vector((d * math.cos(a), d * math.sin(a) * 0.8, height + 0.16 - 0.34 * d * d + rng.uniform(-0.20, 0.24) * (1 - d * 0.6))), rng.uniform(0.07, 0.19), detail=2)
    crown.done(foam, 0.036, 2)
    for _ in range(120):
        a, d = rng.uniform(0, 2 * math.pi), rng.uniform(0.35, 1.15)
        splash.ball(base + Vector((d * math.cos(a), d * math.sin(a), rng.uniform(0.0, 0.26) * (1.3 - d))), rng.uniform(0.05, 0.16), detail=2)
    splash.done(foam, 0.036, 2)
    runs, drops = [], Clay()
    for _ in range(46):
        a, far, up, fat = rng.uniform(0, 2 * math.pi), rng.uniform(0.5, 2.5), rng.uniform(0.05, 0.85), rng.uniform(0.40, 1.05)
        out = Vector((math.cos(a), math.sin(a) * 0.7, 0))
        end = rng.uniform(0.45, 0.80)
        path = [base + out * (0.25 + far * t * end) + Vector((rng.uniform(-0.02, 0.02), 0, height + up * 4 * t * end * (1 - t * end) - height * 0.95 * (t * end) ** 2)) for t in (0, 0.25, 0.5, 0.75, 1)]
        runs.append((path, [r * fat for r in (0.075, 0.062, 0.050, 0.036, 0.008)]))
        for t in (end - 0.04, end + 0.03, end + 0.08, end + 0.13, end + 0.20, end + 0.28):
            j = Vector((rng.uniform(-0.05, 0.05), rng.uniform(-0.05, 0.05), rng.uniform(-0.05, 0.05)))
            drops.ball(base + out * (0.25 + far * t) + Vector((0, 0, max(0.03, height + up * 4 * t * (1 - t) - height * 0.95 * t * t))) + j, rng.uniform(0.014, 0.050) * (0.6 + fat * 0.5), detail=2)
    for _ in range(150):
        a, d = rng.uniform(0, 2 * math.pi), rng.uniform(0.3, 2.6)
        drops.ball(base + Vector((d * math.cos(a), d * math.sin(a) * 0.6, rng.uniform(0.2, height + 0.7))), rng.uniform(0.007, 0.026), detail=1)
    strands(runs, water, per=5)
    drops.done(water, voxel=None)
    haze(tuple(base + Vector((0, 0.9, height * 0.72))), 3.3, (0.03, 0.55, 0.78), 0.95)
    pool = material('pool', (0.010, 0.085, 0.11), rough=0.035, coat=1, glow=0.05, glow_color=(0.03, 0.6, 0.8), bump=0.12, bump_scale=2.2)

    def puddle(u, v):
        a = 2 * math.pi * u
        r = 2.25 * v * (1 + 0.24 * fractal.noise(Vector((math.cos(a) * 1.3, math.sin(a) * 1.3, 4.2))) + 0.07 * math.sin(5 * a))
        return base + Vector((r * math.cos(a) * 1.15, r * math.sin(a) * 0.80 - 0.35, 0.050 * (1 - v ** 6) - 0.005))
    sheet(puddle, 90, 8, pool, wrap=True)
    for z, power in ((0.7, 170), (height * 0.6, 230), (height, 260)):
        light('POINT', base + Vector((0, -0.75, z)), power * 0.55, hexa('#58e2f5'), 0.45)
        light('POINT', base + Vector((0, 0.2, z)), power, hexa('#58e2f5'), 0.45)


def mesas(color, spots):
    mat = material('mesa', color, rough=1, vary=0.25, grain=0.6)
    for i, (x, y, size, wide, tall) in enumerate(spots):
        rock(size, (x, y, size * tall * 0.35), mat, seed=i + 3, squash=(wide, 0.7, tall), rough=0.16)


def scatter(mat, count, seed, area, sizes):
    rng = shuffled(seed)
    for i in range(count):
        x, y = rng.uniform(*area[0]), rng.uniform(*area[1])
        size = rng.uniform(*sizes)
        rock(size, (x, y, size * 0.2), mat, seed=i + seed, squash=(1.1, 0.9, 0.7))


def wide_view():
    bpy.context.scene.render.film_transparent = False
    camera_look((0, -11.5, 1.30), (0, 0, 1.36), 46, 1120, 460)


def win_crew():
    reset()
    LIFT['hat'] = 0.14
    backdrop((0.12, 0.13, 0.36), 0.34)
    sky([(0.0, '#2c2350'), (0.33, '#4a3270'), (0.42, '#33265f'), (0.60, '#1a1840'), (1.0, '#0c0d26')], 170)
    ball(1.05, (-9.6, 31, 10.4), glow((1.0, 0.93, 0.78), 1.5))
    light('AREA', (-6.5, -7.5, 6.0), 1150, (0.90, 0.92, 1.0), 2.6, target=(0, 0, 1.2))
    light('AREA', (4.5, -8.0, 1.0), 150, (1.0, 0.74, 0.48), 3.0, target=(0, 0, 1.0))
    desert(material('sand', (0.30, 0.15, 0.10), rough=0.9, vary=0.28, grain=2.2, bump=0.7, bump_scale=9, dirt=(0.06, 0.03, 0.04)))
    mesas((0.10, 0.06, 0.15), [(-12.5, 25, 4.2, 1.5, 0.95), (-5.0, 28, 3.2, 2.0, 0.60), (8.5, 26, 4.4, 1.7, 0.85), (15.5, 27, 4.0, 1.3, 1.1)])
    tower((-4.75, 4.2, 0.0), True, 0.95)
    scatter(stuff('stone'), 16, 21, ((-6, 6), (-2.4, 3.5)), (0.06, 0.24))
    geyser((0.25, 1.35, 0.0))
    folk = [dict(PEOPLE[1], mouth='laugh', gaze=(8, 6)), dict(PEOPLE[2], mouth='laugh', gaze=(-6, 6)), dict(PEOPLE[0], gaze=(4, 4)), dict(PEOPLE[9], mouth='laugh', gaze=(-6, 5))]
    figure(folk[0], HATS[1], (-3.12, -0.15, 0), turn=16, head=(-7, 6, 8), arms=('high', 'up'), lean=3)
    figure(folk[1], HATS[2], (-1.55, -0.85, 0.24), turn=10, head=(-6, -9, 2), arms=('high', 'high'), scale=0.58, trousers='#4c4a3a', lean=-5)
    figure(folk[2], HATS[0], (1.95, -0.75, 0), turn=-12, head=(-5, 6, -4), arms=('high', 'thumb'), scale=0.64, trousers='#3a3f52', lean=2)
    figure(folk[3], HATS[7], (3.50, -0.05, 0), turn=-18, head=(-7, -8, -6), arms=('up', 'high'), scale=0.60, lean=-3)
    wide_view()
    render('win-crew')


def skull(at, turn, scale):
    """What is left of the last thirsty visitor."""
    with Gather() as parts:
        bone = material('bone', (0.78, 0.68, 0.54), rough=0.7, vary=0.12, bump=0.3, dirt=(0.18, 0.08, 0.04))
        clay = Clay().ball((0, 0, 0.30), 0.27, (1.05, 0.9, 0.85)).limb([(0, -0.12, 0.25), (0, -0.40, 0.15), (0, -0.60, 0.11)], [0.20, 0.15, 0.115], 7)
        head = clay.done(bone, 0.018, 4)
        carve(head, [ball(0.085, (side * 0.135, -0.235, 0.335), None, (1, 0.9, 0.85), 24) for side in (-1, 1)] + [ball(0.045, (side * 0.045, -0.70, 0.13), None, (0.7, 1.4, 1), 20) for side in (-1, 1)], 0.016, 2)
        for side in (-1, 1):
            strands([([(side * 0.20, 0.02, 0.40), (side * 0.42, 0.02, 0.47), (side * 0.56, -0.02, 0.66)], [0.075, 0.055, 0.004])], bone)
    parts.place(at, (0, 0, turn), scale)


def win_saboteurs():
    reset()
    LIFT['hat'] = 0.05
    backdrop((0.42, 0.10, 0.07), 0.30)
    sky([(0.0, '#7a1f12'), (0.34, '#ff6a2a'), (0.40, '#e3471f'), (0.52, '#8f2320'), (0.74, '#3a1222'), (1.0, '#170a18')], 0)
    ball(2.7, (-1.5, 32, 5.7), glow((1.0, 0.26, 0.055), 1.25))
    light('AREA', (-6.0, -10.5, 4.6), 900, (1.0, 0.86, 0.78), 2.2, target=(0, -4, 1.0))
    light('AREA', (5.0, -9.0, 0.6), 150, (0.52, 0.40, 1.0), 3.0, target=(0, -4, 1.0))
    light('AREA', (5.5, 2.5, 3.2), 1500, hexa('#ff4a1c'), 2.0, target=(1.5, -5, 1.2))
    light('AREA', (-5.5, 2.0, 3.0), 1300, hexa('#ff4a1c'), 2.0, target=(-1.8, -5, 1.2))
    light('AREA', (0, 14, 6.0), 1700, hexa('#ffa05e'), 5.0, target=(0, 0, 0))
    desert(cracked_earth((0.46, 0.20, 0.11), (0.045, 0.012, 0.012)), 0.035)
    mesas((0.16, 0.035, 0.045), [(-13.5, 25, 4.4, 1.5, 0.95), (5.4, 28, 3.4, 2.1, 0.62), (13.5, 26, 4.6, 1.5, 0.95)])
    tower((0.05, 1.6, -0.02), False, 0.78, 7)
    skull((-0.95, -2.7, 0.0), 24, 0.62)
    scatter(material('clod', (0.30, 0.12, 0.07), rough=0.95, vary=0.25, bump=0.6, dirt=(0.05, 0.02, 0.015)), 16, 31, ((-5, 5), (-3, 3)), (0.05, 0.19))
    with Gather() as stub:
        cylinder(0.20, 1.3, (0, 0, 0), (1, 0.2, 0.05), stuff('copper', rough=0.45, dirt_amount=0.9), bevel=0.02)
        cylinder(0.27, 0.10, (0.60, 0.12, 0.03), (1, 0.2, 0.05), stuff('copper', rough=0.45, dirt_amount=0.9), bevel=0.02)
        cylinder(0.155, 0.02, (0.665, 0.135, 0.034), (1, 0.2, 0.05), material('hollow', (0.01, 0.006, 0.006), rough=0.9), bevel=0)
    stub.place((1.05, -2.1, 0.12), (0, 0, 12), 0.62)

    def swagger(side, pipe):
        def prop(shirt, bare, gloves):
            hold, up = Vector((side * 0.70, -0.52, -1.02)), Vector((side * 0.32, 0.46, 0.83)).normalized()
            wrist = Vector((side * 0.84, -0.34, -1.20))
            arm((side * 0.60, 0.02, -0.88), (side * 0.99, -0.06, -1.40), wrist, shirt, bare)
            grip(hold, up, wrist, 0.150 if pipe else 0.066, gloves)
            with Gather() as tool:
                (cracked_pipe if pipe else pipe_wrench)()
            tool.place(hold + up * (0.40 if pipe else 0), (0, 0, 0), 1.0 if pipe else 1.12)
            tool.pivot.rotation_mode = 'QUATERNION'
            tool.pivot.rotation_quaternion = up.to_track_quat('Z', 'Y') @ Euler((0, 0, math.radians(180 if pipe else -14 * side))).to_quaternion()
        return prop
    sly = dict(skin='#d6a07c', hair='#1d1416', style='crop', beard='goatee', mouth='smirk', mouth_z=-0.275, mouth_width=1.08, brows=((-0.030, -24, 1.35), (0.030, 2, 1.35)), lids=((15, -44, 15), (34, -44, -3)),
               gaze=(14, 3), nose=(1.02, 1.25, 0.020), jaw=0.15, iris='#b8571c', shirt='#3a3440', vest='#a8472a', scarf='#2b1f2b')
    pal = dict(skin='#8a5638', hair='#1a0f0d', style='curls', mouth='smirk', mouth_z=-0.265, mouth_width=1.12, brows=((0.030, 2, 1.25), (-0.030, -24, 1.25)), lids=((34, -44, 3), (15, -44, -15)),
               gaze=(-14, 3), nose=(0.95, 0.95, 0.0), jaw=-0.2, cheeks=1.05, iris='#c8792a', shirt='#40343a', vest='#a8472a', scarf='#5a1f24', lashes=1.3)
    figure(sly, '#ffc24a', (1.66, -5.0, -1.02), scale=0.80, turn=-12, head=(5, 5, -6), arms=(None, 'hip'), full=False, glove=TAR, hat_turn=(-4, -13, 0), prop=swagger(-1, True))
    figure(pal, '#d3a4ff', (-1.72, -4.85, -1.00), scale=0.78, turn=12, head=(5, -5, 6), arms=('hip', None), full=False, glove=TAR, hat_turn=(-4, 13, 0), prop=swagger(1, False))
    wide_view()
    render('win-saboteurs')


if __name__ == '__main__':
    for number in range(10):
        if wanted(f'face-{number}'):
            face(number)
    for name, make in (('role-crew', role_crew), ('role-saboteur', role_saboteur), ('win-crew', win_crew), ('win-saboteurs', win_saboteurs)):
        if wanted(name):
            make()
