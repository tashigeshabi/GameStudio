import {
  meshName,
  type Builtin,
  type Model,
} from "../../../shared/contracts/scene.js";

// 仅内置发电机供应 Python。计划选择名称和计数。
const generators: Record<Builtin, string> = {
  pine: String.raw`for i,(r,z,h,color) in enumerate([(0.19,1,2,(.23,.09,.04,1)),(1.45,2.3,2.65,(.025,.19,.075,1)),(1.16,3.25,2.2,(.04,.32,.12,1)),(.83,4.1,1.9,(.10,.5,.18,1))]):
    bpy.ops.mesh.primitive_cone_add(vertices=11,radius1=r,radius2=0 if i else .14,depth=h,location=(0,0,z))
    mat=bpy.data.materials.new('PinePart'+str(i))
    mat.diffuse_color=color
    bpy.context.object.data.materials.append(mat)`,
  rock: String.raw`bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, location=(0,0,.34))
obj = bpy.context.object
obj.scale = (1.05,.72,.62)
for v in obj.data.vertices:
    v.co *= 1 + .13 * math.sin(v.index * 47)
mat = bpy.data.materials.new('Granite')
mat.diffuse_color = (.28,.31,.34,1)
obj.data.materials.append(mat)`,
  bush: String.raw`for i,(x,y,z,r) in enumerate([(0,0,.54,.67),(.49,.13,.38,.47),(-.42,.21,.39,.52),(.01,-.46,.32,.39)]):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2,radius=r,location=(x,y,z))
    mat = bpy.data.materials.new('Leaf'+str(i))
    mat.diffuse_color = (.08+i*.025,.32+i*.04,.05,1)
    bpy.context.object.data.materials.append(mat)`,
};

export function buildModels(types: Model[], fromCanvas = false) {
  return (
    "import bpy,sys,os,math\nroot=sys.argv[-1]\n" +
    types
      .map(
        (type) => String.raw`
bpy.ops.wm.read_factory_settings(use_empty=True)
${fromCanvas ? "bpy.ops.import_scene.gltf(filepath=os.path.join(root,'" + meshName(type) + ".glb'))" : generators[type as Builtin]}
name = '${meshName(type)}'
bpy.ops.object.select_all(action='DESELECT')
for obj in bpy.context.scene.objects:
    if obj.type == 'MESH':
        matrix = obj.matrix_world.copy()
        obj.parent = None
        obj.matrix_world = matrix
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
assert bpy.context.selected_objects, 'Empty model'
if len(bpy.context.selected_objects) > 1:
    bpy.ops.object.join()
bpy.ops.object.transform_apply(location=True,rotation=True,scale=True)
obj = bpy.context.object
if name.startswith('Mesh_'):
    import json
    from mathutils import Vector
    corners = [Vector(v) for v in obj.bound_box]
    floor = min(v.z for v in corners)
    center = Vector((sum(v.x for v in corners)/8,sum(v.y for v in corners)/8,floor))
    for v in obj.data.vertices:
        v.co -= center
    radius = max(math.hypot(v.co.x,v.co.y) for v in obj.data.vertices)*100
    height = max(v.co.z for v in obj.data.vertices)*100
    assert 1 <= radius <= 1500 and 1 <= height <= 3000, 'Check GLB scale in meters'
    with open(os.path.join(root,name+'.json'),'w') as profile:
        json.dump([radius,min(radius*.5,60),height],profile)
obj.name=name
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(root,name+'.blend'))
bpy.ops.export_scene.fbx(filepath=os.path.join(root,name+'.fbx'),use_selection=True,bake_anim=False)
`,
      )
      .join("\n")
  );
}
