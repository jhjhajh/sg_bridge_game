"""Shared look for every Slow Leak render: units, lights, materials and small modelling helpers.

All of the game's artwork is original and modelled in code. Run a scene with Blender 5 (Cycles):
    blender -b -P art/slowleak/pipes.py -- [name ...] [--draft]
One unit is one square of the dig site. The light always comes from the top left.
"""
import math
import os
import random
import sys
import time

import bpy
from mathutils import Matrix, Vector

sys.dont_write_bytecode = True
OUT = os.environ.get('SLOWLEAK_ART_OUT') or os.path.join(os.path.dirname(os.path.abspath(__file__)), 'out')
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
DRAFT = '--draft' in ARGS
ONLY = [arg for arg in ARGS if not arg.startswith('--')]
PX = 160  # rendered pixels per square


def wanted(name):
    return not ONLY or any(part in name for part in ONLY)


# ---------- Scene ----------
def reset():
    _made.clear()  # materials do not outlive their scene
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    for kind in ('OPTIX', 'CUDA', 'NONE'):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
            if any(device.type == kind for device in prefs.devices):
                for device in prefs.devices:
                    device.use = device.type == kind
                scene.cycles.device = 'GPU'
                break
        except TypeError:
            continue
    scene.cycles.samples = 48 if DRAFT else 220
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.02
    scene.cycles.use_denoising = True
    # Clean up noise on the graphics card and leave most of the processor to whatever else is running.
    scene.cycles.denoising_use_gpu = scene.cycles.device == 'GPU'
    scene.render.threads_mode, scene.render.threads = 'FIXED', 6
    scene.cycles.max_bounces = 8
    scene.cycles.transparent_max_bounces = 16
    scene.cycles.sample_clamp_indirect = 6
    scene.cycles.caustics_reflective = scene.cycles.caustics_refractive = False
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.view_settings.view_transform = 'Khronos PBR Neutral'
    scene.view_settings.look = 'None'
    return scene


def light(kind, location, energy, color=(1, 1, 1), size=1.0, size_y=None, target=(0, 0, 0)):
    data = bpy.data.lights.new('light', kind)
    data.energy, data.color = energy, color
    if kind == 'AREA':
        data.shape = 'RECTANGLE' if size_y else 'DISK'
        data.size = size
        if size_y:
            data.size_y = size_y
    elif kind == 'SUN':
        data.angle = size
    obj = bpy.data.objects.new('light', data)
    obj.location = location
    obj.rotation_euler = (Vector(target) - Vector(location)).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.collection.objects.link(obj)
    return obj


def studio(strength=1.0, ambient=0.32):
    """Warm key from the top left, cool fill from the lower right, and soft boxes for metal and glass to mirror."""
    world = bpy.data.worlds.new('world')
    bpy.context.scene.world = world
    world.use_nodes = True
    nodes, links = world.node_tree.nodes, world.node_tree.links
    background = nodes['Background']
    ramp = nodes.new('ShaderNodeValToRGB')
    gradient, coords, mapping = nodes.new('ShaderNodeTexGradient'), nodes.new('ShaderNodeTexCoord'), nodes.new('ShaderNodeMapping')
    mapping.inputs['Rotation'].default_value = (0, 0, math.radians(45))
    mapping.inputs['Location'].default_value = (0.5, 0, 0)
    mapping.inputs['Scale'].default_value = (0.5, 0.5, 0.5)
    ramp.color_ramp.elements[0].color = (0.62, 0.50, 0.42, 1)
    ramp.color_ramp.elements[1].color = (0.10, 0.16, 0.30, 1)
    links.new(coords.outputs['Generated'], mapping.inputs['Vector'])
    links.new(mapping.outputs['Vector'], gradient.inputs['Vector'])
    links.new(gradient.outputs['Fac'], ramp.inputs['Fac'])
    links.new(ramp.outputs['Color'], background.inputs['Color'])
    background.inputs['Strength'].default_value = ambient * strength
    light('AREA', (-2.5, 2.8, 5.4), 500 * strength, (1.0, 0.92, 0.82), 2.4)
    # Long strips: a round pipe mirrors one of them as a clean streak along its whole length, whichever way it runs.
    light('AREA', (-3.4, 0, 4.2), 210 * strength, (1.0, 0.97, 0.92), 0.55, 11)
    light('AREA', (0, 3.4, 4.2), 210 * strength, (1.0, 0.97, 0.92), 11, 0.55)
    light('AREA', (3.8, -3.4, 2.6), 95 * strength, (0.45, 0.70, 1.0), 3.4)


def camera_top(width=1.25, height=None, center=(0, 0), px=PX):
    """Straight-down orthographic view, `width` x `height` squares, so neighbouring sprites meet exactly."""
    scene = bpy.context.scene
    height = height or width
    data = bpy.data.cameras.new('camera')
    data.type = 'ORTHO'
    data.ortho_scale = max(width, height)
    camera = bpy.data.objects.new('camera', data)
    camera.location = (center[0], center[1], 12)
    bpy.context.collection.objects.link(camera)
    scene.camera = camera
    scene.render.resolution_x, scene.render.resolution_y = round(width * px), round(height * px)
    scene.render.resolution_percentage = 100
    return camera


def camera_look(location, target, lens=60, width=640, height=640):
    scene = bpy.context.scene
    data = bpy.data.cameras.new('camera')
    data.lens = lens
    camera = bpy.data.objects.new('camera', data)
    camera.location = location
    camera.rotation_euler = (Vector(target) - Vector(location)).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.collection.objects.link(camera)
    scene.camera = camera
    scene.render.resolution_x, scene.render.resolution_y = width, height
    return camera


def shadow_catcher(z=-0.24, size=6):
    bpy.ops.mesh.primitive_plane_add(size=size, location=(0, 0, z))
    plane = bpy.context.object
    plane.is_shadow_catcher = True
    return plane


def _alive(pid):
    """Is the process that took a slot still running? (Windows only; elsewhere old slots simply expire.)"""
    if sys.platform != 'win32' or not pid.isdigit():
        return True
    import ctypes
    kernel, code = ctypes.windll.kernel32, ctypes.c_ulong()
    kernel.OpenProcess.restype = ctypes.c_void_p
    handle = kernel.OpenProcess(0x1000, False, int(pid))
    if not handle:
        return False
    kernel.GetExitCodeProcess(ctypes.c_void_p(handle), ctypes.byref(code))
    kernel.CloseHandle(ctypes.c_void_p(handle))
    return code.value == 259


class _Slot:
    """At most two renders on the graphics card at once, whoever starts them, so the desktop stays usable."""
    def __enter__(self):
        folder = os.path.join(OUT, '.slots')
        os.makedirs(folder, exist_ok=True)
        while True:
            for i in range(2):
                path = os.path.join(folder, str(i))
                try:
                    if os.path.exists(path):
                        with open(path) as owner:
                            pid = owner.read()
                        if time.time() - os.path.getmtime(path) > 240 or not _alive(pid):
                            os.remove(path)
                    handle = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                    os.write(handle, str(os.getpid()).encode())
                    os.close(handle)
                    self.path = path
                    return self
                except OSError:
                    continue
            time.sleep(0.4)

    def __exit__(self, *_):
        try:
            os.remove(self.path)
        except OSError:
            pass


def render(name):
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, f'{name}.png')
    bpy.context.scene.render.filepath = path
    with _Slot():
        started = time.time()
        bpy.ops.render.render(write_still=True)
    print(f'rendered {name} in {time.time() - started:.1f}s')
    return path


# ---------- Materials ----------
def material(name, color, metallic=0.0, rough=0.45, *, vary=0.0, grain=9.0, bump=0.0, bump_scale=26.0, coat=0.0,
             dirt=None, dirt_amount=0.75, glow=0.0, glow_color=None, subsurface=0.0, sheen=0.0):
    """Principled surface with a little life: colour drift, fine bumps and grime gathering in the corners."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    shader = nodes['Principled BSDF']
    rgba = (*color, 1)
    shader.inputs['Metallic'].default_value = metallic
    shader.inputs['Roughness'].default_value = rough
    shader.inputs['Coat Weight'].default_value = coat
    shader.inputs['Coat Roughness'].default_value = 0.12
    shader.inputs['Subsurface Weight'].default_value = subsurface
    shader.inputs['Subsurface Radius'].default_value = (0.12, 0.05, 0.03)
    shader.inputs['Sheen Weight'].default_value = sheen
    if glow:
        shader.inputs['Emission Color'].default_value = (*(glow_color or color), 1)
        shader.inputs['Emission Strength'].default_value = glow
    coords = nodes.new('ShaderNodeTexCoord')
    source = None
    if vary:
        noise, mix = nodes.new('ShaderNodeTexNoise'), nodes.new('ShaderNodeMix')
        noise.inputs['Scale'].default_value = grain
        noise.inputs['Detail'].default_value = 6
        links.new(coords.outputs['Object'], noise.inputs['Vector'])
        mix.data_type = 'RGBA'
        mix.inputs['A'].default_value = (*(max(0, c * (1 - vary)) for c in color), 1)
        mix.inputs['B'].default_value = (*(min(1, c * (1 + vary)) for c in color), 1)
        links.new(noise.outputs['Fac'], mix.inputs['Factor'])
        source = mix.outputs['Result']
        rough_range = nodes.new('ShaderNodeMapRange')
        rough_range.inputs['To Min'].default_value = max(0.03, rough - 0.12)
        rough_range.inputs['To Max'].default_value = min(1, rough + 0.16)
        links.new(noise.outputs['Fac'], rough_range.inputs['Value'])
        links.new(rough_range.outputs['Result'], shader.inputs['Roughness'])
    if dirt:
        shade, ramp, noise, mix = (nodes.new(kind) for kind in ('ShaderNodeAmbientOcclusion', 'ShaderNodeMapRange', 'ShaderNodeTexNoise', 'ShaderNodeMix'))
        shade.inputs['Distance'].default_value = 0.09
        noise.inputs['Scale'].default_value = grain * 1.7
        noise.inputs['Detail'].default_value = 8
        links.new(coords.outputs['Object'], noise.inputs['Vector'])
        product = nodes.new('ShaderNodeMath')
        product.operation = 'MULTIPLY_ADD'
        links.new(noise.outputs['Fac'], product.inputs[0])
        product.inputs[1].default_value = 0.55
        links.new(shade.outputs['AO'], product.inputs[2])
        ramp.inputs['From Min'].default_value, ramp.inputs['From Max'].default_value = 0.72, 1.16
        ramp.inputs['To Min'].default_value, ramp.inputs['To Max'].default_value = dirt_amount, 0
        links.new(product.outputs['Value'], ramp.inputs['Value'])
        mix.data_type = 'RGBA'
        mix.inputs['A'].default_value = rgba
        mix.inputs['B'].default_value = (*dirt, 1)
        if source:
            links.new(source, mix.inputs['A'])
        links.new(ramp.outputs['Result'], mix.inputs['Factor'])
        source = mix.outputs['Result']
        if metallic:
            dull = nodes.new('ShaderNodeMapRange')
            dull.inputs['To Min'].default_value, dull.inputs['To Max'].default_value = metallic, metallic * 0.25
            links.new(ramp.outputs['Result'], dull.inputs['Value'])
            links.new(dull.outputs['Result'], shader.inputs['Metallic'])
    if source:
        links.new(source, shader.inputs['Base Color'])
    else:
        shader.inputs['Base Color'].default_value = rgba
    if bump:
        noise, bumps = nodes.new('ShaderNodeTexNoise'), nodes.new('ShaderNodeBump')
        noise.inputs['Scale'].default_value = bump_scale
        noise.inputs['Detail'].default_value = 5
        bumps.inputs['Strength'].default_value = bump
        bumps.inputs['Distance'].default_value = 0.02
        links.new(coords.outputs['Object'], noise.inputs['Vector'])
        links.new(noise.outputs['Fac'], bumps.inputs['Height'])
        links.new(bumps.outputs['Normal'], shader.inputs['Normal'])
    return mat


PALETTE = {
    'copper': dict(color=(0.93, 0.36, 0.14), metallic=1, rough=0.25, vary=0.12, bump=0.03, dirt=(0.16, 0.10, 0.07), dirt_amount=0.45),
    'brass': dict(color=(1.0, 0.74, 0.30), metallic=1, rough=0.22, vary=0.06, bump=0.02, dirt=(0.30, 0.16, 0.05), dirt_amount=0.4),
    'steel': dict(color=(0.60, 0.65, 0.70), metallic=1, rough=0.30, vary=0.10, bump=0.05, dirt=(0.09, 0.08, 0.08), dirt_amount=0.7),
    'iron': dict(color=(0.13, 0.13, 0.15), metallic=0.9, rough=0.45, vary=0.2, bump=0.15, dirt=(0.20, 0.09, 0.04), dirt_amount=0.5),
    'enamel': dict(color=(0.74, 0.07, 0.04), rough=0.32, coat=0.7, vary=0.10, bump=0.05, dirt=(0.08, 0.03, 0.02), dirt_amount=0.6),
    'wood': dict(color=(0.42, 0.22, 0.10), rough=0.62, vary=0.35, grain=6, bump=0.35, bump_scale=18, dirt=(0.07, 0.03, 0.015)),
    'stone': dict(color=(0.42, 0.36, 0.32), rough=0.85, vary=0.25, grain=5, bump=0.6, bump_scale=14, dirt=(0.09, 0.06, 0.05)),
    'soil': dict(color=(0.27, 0.12, 0.065), rough=0.95, vary=0.35, grain=7, bump=0.8, bump_scale=16, dirt=(0.05, 0.02, 0.015)),
    'dark': dict(color=(0.050, 0.028, 0.022), rough=0.5, vary=0.3),
    'water': dict(color=(0.03, 0.52, 0.68), rough=0.08, coat=1.0, glow=0.35, glow_color=(0.05, 0.75, 0.95)),
}
_made = {}


def stuff(name, **changes):
    """A palette material, optionally adjusted, e.g. stuff('enamel', color=(...))."""
    key = (name, repr(sorted(changes.items())))
    if key not in _made:
        _made[key] = material(name, **{**PALETTE[name], **changes})
    return _made[key]


def glass_front(strength=1.0, tint=(1, 1, 1)):
    """Only what the front of a glass wall reflects; everything else stays see-through."""
    mat = bpy.data.materials.new('glass-front')
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    out = nodes['Material Output']
    nodes.remove(nodes['Principled BSDF'])
    clear, shine, mix = nodes.new('ShaderNodeBsdfTransparent'), nodes.new('ShaderNodeBsdfGlossy'), nodes.new('ShaderNodeMixShader')
    facing, power, scale = nodes.new('ShaderNodeLayerWeight'), nodes.new('ShaderNodeMath'), nodes.new('ShaderNodeMath')
    shine.inputs['Roughness'].default_value = 0.10
    shine.inputs['Color'].default_value = (*tint, 1)
    facing.inputs['Blend'].default_value = 0.5
    power.operation, power.inputs[1].default_value = 'POWER', 2.2
    scale.operation, scale.inputs[1].default_value, scale.inputs[2].default_value = 'MULTIPLY_ADD', 0.62 * strength, 0.16 * strength
    scale.use_clamp = True
    links.new(facing.outputs['Facing'], power.inputs[0])
    links.new(power.outputs['Value'], scale.inputs[0])
    links.new(scale.outputs['Value'], mix.inputs['Fac'])
    links.new(clear.outputs['BSDF'], mix.inputs[1])
    links.new(shine.outputs['BSDF'], mix.inputs[2])
    links.new(mix.outputs['Shader'], out.inputs['Surface'])
    return mat


# ---------- Modelling ----------
def dress(obj, mat, smooth=True, bevel=0.0, segments=3):
    obj.data.materials.clear()
    if mat:
        obj.data.materials.append(mat)
    if bevel:
        modifier = obj.modifiers.new('bevel', 'BEVEL')
        modifier.width, modifier.segments, modifier.limit_method = bevel, segments, 'ANGLE'
    if smooth and obj.type == 'MESH':
        for polygon in obj.data.polygons:
            polygon.use_smooth = True
        obj.modifiers.new('normals', 'WEIGHTED_NORMAL')
    return obj


def aim(obj, direction):
    """Turn an object modelled along Z so that it points along `direction`."""
    obj.rotation_mode = 'QUATERNION'
    obj.rotation_quaternion = Vector(direction).to_track_quat('Z', 'Y')
    return obj


def cylinder(radius, depth, location=(0, 0, 0), direction=(0, 0, 1), mat=None, bevel=0.008, vertices=64):
    bpy.ops.mesh.primitive_cylinder_add(radius=radius, depth=depth, location=location, vertices=vertices)
    return aim(dress(bpy.context.object, mat, bevel=bevel), direction)


def box(size, location=(0, 0, 0), rotation=(0, 0, 0), mat=None, bevel=0.02):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location, rotation=rotation)
    obj = bpy.context.object
    obj.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return dress(obj, mat, bevel=bevel)


def ball(radius, location=(0, 0, 0), mat=None, scale=(1, 1, 1), segments=48):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=radius, location=location, segments=segments, ring_count=segments // 2)
    obj = bpy.context.object
    obj.scale = scale
    return dress(obj, mat)


def ring(major, minor, location=(0, 0, 0), direction=(0, 0, 1), mat=None):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, location=location, major_segments=80, minor_segments=20)
    return aim(dress(bpy.context.object, mat), direction)


def tube(points, radius, mat=None, cyclic=False, resolution=10, caps=False):
    """A round pipe through `points` (already smooth), as a mesh."""
    curve = bpy.data.curves.new('tube', 'CURVE')
    curve.dimensions = '3D'
    curve.bevel_depth, curve.bevel_resolution, curve.use_fill_caps = radius, resolution, caps
    spline = curve.splines.new('POLY')
    spline.points.add(len(points) - 1)
    for target, point in zip(spline.points, points):
        target.co = (*point, 1)
    spline.use_cyclic_u = cyclic
    obj = bpy.data.objects.new('tube', curve)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.ops.object.convert(target='MESH')
    return dress(bpy.context.object, mat)


def arc(center, radius, start, end, steps=40, z=0.0):
    return [(center[0] + radius * math.cos(a), center[1] + radius * math.sin(a), z)
            for a in (math.radians(start + (end - start) * i / steps) for i in range(steps + 1))]


def line(start, end, steps=2):
    a, b = Vector(start), Vector(end)
    return [tuple(a.lerp(b, i / steps)) for i in range(steps + 1)]


def rock(radius, location, mat, seed=0, squash=(1, 1, 0.7), rough=0.28):
    """An irregular boulder."""
    from mathutils import noise
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4, radius=radius, location=location)
    obj = bpy.context.object
    offset = Vector((seed * 7.3, seed * 3.1, seed * 5.7))
    for vertex in obj.data.vertices:
        direction = vertex.co.normalized()
        vertex.co *= 1 + rough * noise.fractal(direction * 1.3 + offset, 1.0, 2.0, 4)
    obj.scale = squash
    return dress(obj, mat)


def only_visible(objects, visible):
    """Hide everything else from the camera but keep it in reflections and as a cut-out in front."""
    for obj in objects:
        obj.is_holdout = obj not in visible


def everything(kind='MESH'):
    return [obj for obj in bpy.context.scene.objects if obj.type == kind]


def shuffled(seed):
    return random.Random(seed)


__all__ = [name for name in dir() if not name.startswith('_')]
