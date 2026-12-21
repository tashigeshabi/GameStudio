export const sampler = String.raw`
import math, random

# Horizontal clearance, support radius, height in UE centimetres.
profiles = {'StudioPine': (148, 19, 510), 'StudioRock': (120, 52, 110), 'StudioBush': (100, 48, 125)}

def scatter(plan, origin, ground, blocked, obstacles, yaw=0):
    rng = random.Random(plan['seed'])
    limit = plan['radius'] * 100
    forward = math.radians(yaw)
    placed = {}
    occupied = list(obstacles)
    rejects = dict(spacing=0, terrain=0, obstacle=0)
    # Place large models first, preserving the original labels for reload checks.
    order = sorted(enumerate(plan['instances']), key=lambda pair: -profiles[pair[1]][0])
    for index, name in order:
        width, base, height = profiles[name]
        scale = rng.uniform(.72, 1.12)
        radius = width * scale
        foot = base * scale
        for attempt in range(360):
            angle = rng.uniform(0, math.tau)
            distance = math.sqrt(rng.random()) * limit
            x = origin.x + distance * math.cos(angle)
            y = origin.y + distance * math.sin(angle)
            if (distance < 165 + radius or
                (math.cos(angle-forward) > 0 and abs(distance*math.sin(angle-forward)) < radius + 75) or
                any((x-px)**2 + (y-py)**2 < (radius+r+12)**2 for px,py,r in occupied)):
                rejects['spacing'] += 1
                continue
            center = ground(x,y)
            if center is None:
                rejects['terrain'] += 1
                continue
            z,nx,ny,nz = center
            samples = [z]
            for dx,dy in [(foot,0),(-foot,0),(0,foot),(0,-foot)]:
                hit = ground(x+dx,y+dy)
                if hit is None or abs(hit[0]-z+(nx*dx+ny*dy)/nz) > 9:
                    break
                samples.append(hit[0])
            if len(samples) < 5:
                rejects['terrain'] += 1
                continue
            # The swept square must start above its uphill corners.
            rise = radius * (abs(nx)+abs(ny)) / nz
            if blocked(x,y,max(max(samples),z+rise)+5,z+height*scale,radius):
                rejects['obstacle'] += 1
                continue
            # Keep trees upright and embed their base slightly on slopes.
            bottom = min(samples)-1 if name == 'StudioPine' else z
            placed[index] = dict(x=x,y=y,z=bottom,yaw=rng.uniform(-180,180),
                                 scale=scale,radius=radius,ground=z,normalZ=nz)
            occupied.append((x,y,radius))
            break
        else:
            raise RuntimeError('GS_NO_SPACE ' + str(rejects))
    return dict(points=[placed[i] for i in range(len(placed))], rejected=rejects)
`;

export const traceScene = sampler + String.raw`
for mesh in set(plan['instances']):
    if mesh.startswith('Mesh_') and len(mesh)==37 and all(c in '0123456789abcdef' for c in mesh[5:]):
        with open(os.path.join(job,mesh+'.json')) as f:
            profiles[mesh] = json.load(f)
origin = start.get_actor_location()
debug = unreal.DrawDebugTrace.NONE
channel = unreal.TraceTypeQuery.TRACE_TYPE_QUERY1
def ground(x,y):
    hit = unreal.SystemLibrary.line_trace_single(start, unreal.Vector(x,y,origin.z+300),
        unreal.Vector(x,y,origin.z-1500), channel, True, [start], debug, True)
    if not hit:
        return None
    data = hit.to_dict()
    normal = data['impact_normal']
    z = data['impact_point'].z
    actor = data['hit_actor']
    if (data['initial_overlap'] or normal.z < math.cos(math.radians(28)) or
        not actor or actor.get_actor_label().startswith('GS_') or
        (not isinstance(actor, unreal.LandscapeProxy) and z > origin.z+30)):
        return None
    return z,normal.x,normal.y,normal.z

def blocked(x,y,low,high,radius):
    return unreal.SystemLibrary.box_trace_single(start, unreal.Vector(x,y,low),
        unreal.Vector(x,y,high), unreal.Vector(radius,radius,2), unreal.Rotator(),
        channel, True, [start], debug, True) is not None

obstacles = []
for actor in existing:
    if actor.get_actor_label().startswith('GS_'):
        center, ext = actor.get_actor_bounds(False)
        obstacles.append((center.x,center.y,max(ext.x,ext.y)))
if not ground(origin.x,origin.y):
    raise RuntimeError('GS_GROUND_MISSING')
layout = scatter(plan, origin, ground, blocked, obstacles, start.get_actor_rotation().yaw)
with open(os.path.join(job,'placement.json'),'w',encoding='utf8') as f:
    json.dump(layout,f)
`;
