import { traceScene } from "./scene-placement.js";

export const loadScene = String.raw`
import unreal, os, json
root = unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir())
job = os.environ['GAMESTUDIO_JOB']
with open(os.path.join(job, 'input.json'), encoding='utf8') as f:
    plan = json.load(f)
assert os.path.samefile(root, plan['workspace'])
levels = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
assert levels.load_level('/Game/ThirdPerson/Lvl_ThirdPerson')
actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
existing = actors.get_all_level_actors()
start = next(a for a in existing if isinstance(a, unreal.PlayerStart))
folder = '/Game/GameStudio/Forest_' + plan['id']
prefix = 'GS_Scene_' + plan['id'] + '_'
`;

export const placeForest = loadScene + traceScene + String.raw`
meshes = {}
for name in sorted(set(plan['instances'])):
    task = unreal.AssetImportTask()
    task.filename = os.path.join(job, name + '.fbx')
    task.destination_path = folder
    task.automated = True
    task.save = True
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    mesh = unreal.load_asset(folder + '/' + name)
    assert mesh and isinstance(mesh, unreal.StaticMesh)
    meshes[name] = mesh
for i, name in enumerate(plan['instances']):
    p = layout['points'][i]
    loc = unreal.Vector(p['x'],p['y'],p['z'])
    tree = actors.spawn_actor_from_class(unreal.StaticMeshActor, loc, unreal.Rotator(0, 0, p['yaw']))
    assert tree
    tree.set_actor_label(prefix + str(i))
    tree.static_mesh_component.set_editor_property('static_mesh', meshes[name])
    scale = p['scale']
    tree.set_actor_scale3d(unreal.Vector(scale, scale, scale))
assert unreal.EditorLoadingAndSavingUtils.save_dirty_packages(True, True)
unreal.log_warning('GS_FOREST_SAVED')
`;

export const verifyForest = loadScene + String.raw`
trees = [a for a in existing if a.get_actor_label().startswith(prefix)]
assert len(trees) == plan['count'], 'Forest count mismatch: ' + str(len(trees))
with open(os.path.join(job,'placement.json'),encoding='utf8') as f:
    points = json.load(f)['points']
by_label = {a.get_actor_label(): a for a in trees}
for i, name in enumerate(plan['instances']):
    actual = by_label[prefix + str(i)].get_actor_location()
    assert all(abs(getattr(actual,k)-points[i][k]) < .1 for k in ('x','y','z'))
    assert by_label[prefix + str(i)].static_mesh_component.static_mesh.get_path_name() == folder + '/' + name + '.' + name
unreal.log_warning('GS_FOREST_VERIFIED')
`;
