"""Rebuild the editable Blender terrain and its north-up, linear ambient-occlusion map.

Run npm run bake:relief with Blender on PATH, or run this file with the official
bpy Python package. One Blender unit represents a kilometre and +Y is north.
"""
import gzip
import json
import math
import struct
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[2]
STATIC = ROOT / "public" / "data" / "static"
BLEND = ROOT / "blender" / "skitouren-bayern.blend"
AO = STATIC / "relief-ao.png"
STRIDE = 3  # About 155 m between vertices in the editable overview.
EXAGGERATION = 1.65
OUTPUT_WIDTH = 2048
BASE_Z = -0.65


def load_dem():
    meta = json.loads((STATIC / "terrain.meta.json").read_text())
    height, width = (meta["grid"][key] for key in ("height", "width"))
    spec = meta["heights"]
    if (spec["codec"], spec["dtype"]) != ("rowdelta+gzip", "u16"):
        raise ValueError(f"Unsupported height encoding: {spec}")
    with gzip.open(STATIC / spec["file"], "rb") as source:
        zigzag = np.frombuffer(source.read(), dtype="<u2").reshape(height, width)
    delta = (zigzag >> 1).astype(np.int32) ^ -(zigzag & 1).astype(np.int32)
    quantized = np.cumsum(delta, axis=1, dtype=np.int32).astype(np.uint16)
    heights = quantized.astype(np.float32) * spec["scale_m"] + spec["offset_m"]
    # Metadata rounds raw elevations to metres; stored samples also incur quantisation.
    if not np.allclose((heights.min(), heights.max()), (meta["min_m"], meta["max_m"]),
                       rtol=0, atol=0.5 + spec["scale_m"] / 2):
        raise ValueError("Decoded elevation range differs from terrain.meta.json")
    return heights, meta


def mesh_object(name, coords, quads, smooth=False):
    mesh = bpy.data.meshes.new(name)
    mesh.vertices.add(len(coords))
    mesh.vertices.foreach_set("co", np.asarray(coords, dtype=np.float32).ravel())
    mesh.loops.add(4 * len(quads))
    mesh.loops.foreach_set("vertex_index", np.asarray(quads, dtype=np.int32).ravel())
    mesh.polygons.add(len(quads))
    mesh.polygons.foreach_set("loop_start", np.arange(0, 4 * len(quads), 4, dtype=np.int32))
    if smooth:
        mesh.polygons.foreach_set("use_smooth", np.ones(len(quads), dtype=bool))
    mesh.update(calc_edges=True)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def keep_png_data(path):
    # Cycles writes display gamma and time stamps to PNGs, including Raw BW output.
    # This map holds numerical factors. Preserve the compressed pixels, drop optional metadata.
    source = path.read_bytes()
    result = bytearray(source[:8])
    start = 8
    while start < len(source):
        length, kind = struct.unpack_from(">I4s", source, start)
        end = start + length + 12
        if kind in (b"IHDR", b"IDAT", b"IEND"):
            result.extend(source[start:end])
        start = end
    path.write_bytes(result)


def terrain(heights, pixel):
    h, w = heights.shape
    rows = np.unique(np.r_[np.arange(0, h, STRIDE), h - 1])
    cols = np.unique(np.r_[np.arange(0, w, STRIDE), w - 1])
    x, y = np.meshgrid((cols + 0.5 - w / 2) * pixel, (h / 2 - rows - 0.5) * pixel)
    xyz = np.stack((x, y, heights[np.ix_(rows, cols)] / 1000), axis=-1).reshape(-1, 3)
    idx = np.arange(len(xyz), dtype=np.int32).reshape(x.shape)
    faces = np.stack((idx[:-1, :-1], idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:]), axis=-1)
    top = mesh_object("Gelände · Mapterhorn", xyz, faces.reshape(-1, 4), smooth=True)
    top.scale.z = EXAGGERATION
    top["Original raster"] = f"{w} × {h}, {1000 * pixel:.3f} m · row 0 north"
    top["Vertex Z"] = "Source elevation in km. Object scale controls vertical exaggeration."

    rim = np.r_[idx[0], idx[1:, -1], idx[-1, -2::-1], idx[-2:0:-1, 0]]
    upper = xyz[rim].copy()
    upper[:, 2] *= EXAGGERATION
    lower = upper.copy()
    lower[:, 2] = BASE_Z
    i = np.arange(len(rim))
    j = np.roll(i, -1)
    walls = mesh_object("Schnittkante · Graphit", np.vstack((upper, lower)),
                        np.column_stack((i, j, j + len(i), i + len(i))))
    return top, walls


def matte(name, rgb):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*rgb, 1)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*rgb, 1)
    shader.inputs["Roughness"].default_value = 0.94
    return mat


def land_material():
    mat = matte("Winterrelief · Tal, Wald und Kalk", (0.32, 0.31, 0.26))
    tree = mat.node_tree
    tex = tree.nodes.new("ShaderNodeTexCoord")
    tex.location = (-640, 140)
    xyz = tree.nodes.new("ShaderNodeSeparateXYZ")
    xyz.location = (-440, 140)
    tree.links.new(tex.outputs["Generated"], xyz.inputs[0])
    ramp = tree.nodes.new("ShaderNodeValToRGB")
    ramp.label = "Height above valley floor"
    ramp.location = (-240, 140)
    ramp.color_ramp.interpolation = "EASE"
    stops = [(0.00, (0.32, 0.30, 0.22)), (0.24, (0.16, 0.19, 0.14)),
             (0.48, (0.28, 0.28, 0.22)), (0.77, (0.36, 0.35, 0.32)),
             (1.00, (0.47, 0.46, 0.42))]
    elements = ramp.color_ramp.elements
    elements.remove(elements[1])
    for index, (pos, rgb) in enumerate(stops):
        el = elements[0] if index == 0 else elements.new(pos)
        el.color = (*rgb, 1)
    tree.links.new(xyz.outputs["Z"], ramp.inputs[0])
    tree.links.new(ramp.outputs[0], tree.nodes.get("Principled BSDF").inputs["Base Color"])
    return mat


def occlusion_material():
    mat = bpy.data.materials.new("Bake · richtungsneutrale Umgebungsverdeckung")
    mat.use_nodes = True
    mat.use_fake_user = True
    tree = mat.node_tree
    tree.nodes.clear()
    ao = tree.nodes.new("ShaderNodeAmbientOcclusion")
    ao.label = "Open sky within 3.5 km"
    ao.inputs["Distance"].default_value = 3.5
    ao.samples = 32
    ao.location = (-450, 0)
    contrast = tree.nodes.new("ShaderNodeMath")
    contrast.operation = "POWER"
    contrast.inputs[1].default_value = 1.55
    contrast.location = (-220, 0)
    tree.links.new(ao.outputs["AO"], contrast.inputs[0])
    emit = tree.nodes.new("ShaderNodeEmission")
    tree.links.new(contrast.outputs[0], emit.inputs["Color"])
    output = tree.nodes.new("ShaderNodeOutputMaterial")
    output.location = (220, 0)
    tree.links.new(emit.outputs[0], output.inputs["Surface"])
    return mat


def camera(name, position, target, span):
    data = bpy.data.cameras.new(name)
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    obj.location = position
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()
    data.type = "ORTHO"
    data.ortho_scale = span
    data.clip_end = 1000
    return obj


def main():
    heights, meta = load_dem()
    h, w = heights.shape
    pixel = meta["pixel_m"] / 1000
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.seed = 11
    scene.render.resolution_percentage = 100
    top, walls = terrain(heights, pixel)
    top["Attribution"] = meta["attribution"]
    walls.data.materials.append(matte("Schnittkante · dunkler Schiefer", (0.055, 0.061, 0.060)))
    surface = land_material()

    plan = camera("Bake · Norden oben", (0, 0, 100), (0, 0, 0), w * pixel)
    plan.rotation_euler = (0, 0, 0)  # Blender camera looks down -Z; +Y is image up.
    scene.camera = plan
    scene.render.resolution_x = OUTPUT_WIDTH
    scene.render.resolution_y = round(OUTPUT_WIDTH * h / w)
    aspect = h * OUTPUT_WIDTH / (w * scene.render.resolution_y)
    scene.render.pixel_aspect_x = max(1, 1 / aspect)
    scene.render.pixel_aspect_y = max(1, aspect)
    walls.hide_render = True
    top.data.materials.append(occlusion_material())
    scene.cycles.samples = 12
    scene.cycles.use_denoising = False
    # Subpixel samples beyond the outermost DEM post see unobstructed sky.
    scene.world = bpy.data.worlds.new("Bedeckter Winterhimmel")
    scene.world.use_nodes = True
    sky = scene.world.node_tree.nodes.get("Background")
    sky.inputs["Color"].default_value = (1, 1, 1, 1)
    sky.inputs["Strength"].default_value = 1
    scene.view_settings.view_transform = "Raw"  # linear data texture, white = unoccluded
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "BW"
    scene.render.image_settings.color_depth = "8"
    scene.render.dither_intensity = 0
    scene.render.filepath = str(AO)
    print(f"Baking north-up ambient occlusion from {len(top.data.vertices):,} vertices", flush=True)
    bpy.ops.render.render(write_still=True)
    keep_png_data(AO)

    # Store an editable, lit three-quarter view as the scene's default.
    tex = bpy.data.images.load(str(AO))
    tex.colorspace_settings.name = "Non-Color"
    tex.pack()
    tex.filepath = "//../public/data/static/relief-ao.png"
    tex.use_fake_user = True
    top.data.materials[0] = surface
    walls.hide_render = False
    bpy.ops.mesh.primitive_plane_add(size=2000, location=(0, 0, BASE_Z - 0.005))
    floor = bpy.context.object
    floor.name = "Untergrund · matter Stein"
    floor.data.materials.append(matte("Untergrund · warmgrau", (0.24, 0.25, 0.23)))
    sky.inputs["Color"].default_value = (0.78, 0.85, 1.0, 1)
    sky.inputs["Strength"].default_value = 0.6
    bpy.ops.object.light_add(type="SUN", location=(-80, -65, 80))
    sun = bpy.context.object
    sun.name = "Wintersonne · Südwest"
    sun.rotation_euler = (-sun.location).to_track_quat("-Z", "Y").to_euler()
    sun.data.energy = 2.0
    sun.data.angle = math.radians(7)
    sun.data.color = (1.0, 0.92, 0.81)
    view = camera("Übersicht · Relief", (32, -185, 128), (0, 0, 1), w * pixel * 1.08)
    scene.camera = view
    scene.view_settings.view_transform = "AgX"
    scene.render.resolution_x, scene.render.resolution_y = 1920, 780
    scene.render.pixel_aspect_x = scene.render.pixel_aspect_y = 1
    scene.render.image_settings.color_mode = "RGB"
    scene.cycles.samples = 48
    scene.cycles.use_denoising = True
    scene.render.filepath = "//relief-render"
    bpy.ops.object.select_all(action="DESELECT")
    top.select_set(True)
    bpy.context.view_layer.objects.active = top
    for area in bpy.context.screen.areas:
        if area.type == "VIEW_3D":
            space = area.spaces.active
            space.clip_end = 2000
            space.overlay.show_overlays = False
            space.shading.color_type = "MATERIAL"
            space.region_3d.view_perspective = "CAMERA"
    bpy.context.preferences.filepaths.save_version = 0
    BLEND.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND), compress=True)
    print(f"Wrote {AO} and {BLEND}", flush=True)


if __name__ == "__main__":
    main()
