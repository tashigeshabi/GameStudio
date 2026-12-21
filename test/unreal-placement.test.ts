import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { sampler } from "../src/daemon/modules/engines/unreal/scene-placement.js";

const python = process.env.PYTHON3 || "python3";
const available = spawnSync(python, ["-c", "import sys; assert sys.version_info.major == 3"]).status === 0;

// 运行嵌入 UE 脚本中的精确采样器，而不需要编辑器。
function check(code: string) {
  const result = spawnSync(python, ["-I", "-"], {
    input: sampler + String.raw`
from types import SimpleNamespace
origin = SimpleNamespace(x=0,y=0)
plan = dict(seed=13, radius=15, instances=['StudioPine','StudioRock','StudioBush'] * 6)
flat = lambda x,y: (0,0,0,1)
clear = lambda *args: False
` + code,
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
}

it.skipIf(!available)("respects spacing, obstacles, spawn direction and deterministic seeds", () => {
  check(String.raw`
def run():
    return scatter(plan,origin,flat,lambda x,y,*args: x < -800,[(500,0,200)],90)
layout = run()
assert layout == run()
points = layout['points']
assert len(points) == 18
for i,p in enumerate(points):
    x,y,r = p['x'],p['y'],p['radius']
    assert x >= -800 and 165+r <= math.hypot(x,y) <= 1500
    assert y <= 0 or abs(x) >= r + 75
    assert math.hypot(x-500,y) >= 212+r
    for q in points[:i]:
        assert math.hypot(x-q['x'],y-q['y']) >= r+q['radius']+12
plan['seed'] += 1
assert run() != layout
`);
});

it.skipIf(!available)("supports gentle slopes and rejects gaps, ledges, obstacles and impossible density", () => {
  check(String.raw`
slope = lambda x,y: (.25*x, -.25, 0, 1)
layout = scatter(plan,origin,slope,lambda x,y,low,high,r: low <= .25*(x+r),[])
assert all(p['z'] <= .25*p['x'] for p in layout['points'])
def reject(ground,blocked):
    try:
        scatter(plan,origin,ground,blocked,[])
    except RuntimeError as e:
        assert 'GS_NO_SPACE' in str(e)
    else:
        raise AssertionError('unexpected partial layout')
reject(lambda x,y: None,clear)
reject(lambda x,y: (2*x,0,0,1),clear)
reject(flat,lambda *args: True)
plan.update(radius=5,instances=['StudioPine']*48)
reject(flat,clear)
`);
});
