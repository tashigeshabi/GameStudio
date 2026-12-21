// 将预设的技能附加到技能市场现在列出的：
//
//   bun run pin:preinstalled-skills [collection ...]
//
// 不需要收藏它就可以重新打开 `config/preinstalled-skills.json` 已经保存的。每个 Skill 的签名发布会从市场索引复制，并检查应用的键。请参见 docs/skills.md.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isPreinstalledSkillsLock, type PreinstalledSkillsLock } from "../src/daemon/modules/skills/preinstalled-skills.js";
import { SKILL_INDEX_URL, SKILL_RELEASE_KEYS, verifySkillRelease, type SkillRelease } from "../src/daemon/modules/skills/skill-market.js";

interface MarketIndex {
  collections: { id: string; skills: string[] }[];
  skills: { name: string; collection?: string; release: SkillRelease }[];
}

const lockPath = path.resolve(import.meta.dirname, "..", "config", "preinstalled-skills.json");
const current = await readFile(lockPath, "utf8").then((text) => JSON.parse(text) as unknown, () => undefined);
if (current !== undefined && !isPreinstalledSkillsLock(current)) throw new Error("config/preinstalled-skills.json is invalid");
const collections = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [...new Set((current as PreinstalledSkillsLock | undefined)?.skills.map((entry) => entry.collection) ?? [])];
if (!collections.length) throw new Error("Name the collections to pin");

const url = process.env.OHMYGAME_SKILL_INDEX_URL || SKILL_INDEX_URL;
const pointer = await fetchJson(url) as { latest: string };
const index = await fetchJson(new URL(pointer.latest, url).href) as MarketIndex;
const lock: PreinstalledSkillsLock = { version: 1, skills: [] };
for (const id of collections) {
  const collection = index.collections.find((item) => item.id === id);
  if (!collection) throw new Error(`The market has no collection named ${id}`);
  for (const name of collection.skills) {
    const skill = index.skills.find((item) => item.name === name);
    if (!skill) throw new Error(`The market lists ${name} in ${id} but not the Skill`);
    if (!verifySkillRelease(skill.release, SKILL_RELEASE_KEYS)) throw new Error(`${name}'s release isn't signed with the app's key`);
    lock.skills.push({ collection: id, release: skill.release });
  }
}
if (!isPreinstalledSkillsLock(lock)) throw new Error("The pinned Skills don't make a valid lock file");
await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
console.log(`Pinned ${lock.skills.length} Skills from ${collections.join(", ")}`);

async function fetchJson(address: string): Promise<unknown> {
  const response = await fetch(address, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${address}: HTTP ${response.status}`);
  return response.json();
}
