// Push skill/tolus-closet/ to the teammate's existing skill as a new published
// revision (save draft -> publish), so skill edits don't need a manual re-upload.
//
//   CHORD_API_KEY=... TEAMMATE=<teammate id> SKILL_NAME=tolus-closet SUMMARY="..." npm run skill:publish

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { randomUUID } from "node:crypto";

const API = process.env.CHORD_API_BASE ?? "https://api.chordhq.xyz";
const key = (process.env.CHORD_API_KEY ?? "").replace(/^"|"$/g, "");
const teammate = process.env.TEAMMATE;
const skillName = process.env.SKILL_NAME ?? "tolus-closet";
const summary = process.env.SUMMARY ?? "Update skill";
if (!key || !teammate) throw new Error("Set CHORD_API_KEY and TEAMMATE");

const root = "skill";
const dir = join(root, skillName);
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
// Paths are relative to skill/, e.g. tolus-closet/SKILL.md, matching the app's folder upload.
const files = walk(dir).map((p) => ({ path: relative(root, p), content: readFileSync(p, "utf8") }));
const entrypoint = `${skillName}/SKILL.md`;

async function chord(method: string, path: string, body?: unknown) {
  const res = await fetch(`${API}/v1/teammates/${teammate}/skills${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json: any = await res.json().catch(() => null);
  console.log(`${method} skills${path} → ${res.status}`);
  if (!res.ok) throw new Error(JSON.stringify(json));
  return json?.data ?? json;
}

const set = await chord("GET", "");
const skill = set.skills.find((s: any) => s.name === skillName);
if (!skill) throw new Error(`No skill named ${skillName}`);

const draft = await chord("PUT", `/${skill.id}/draft`, {
  name: skillName,
  entrypoint,
  files,
  expected_version: skill.version,
  idempotency_key: randomUUID(),
});
const version = draft.version ?? draft.skill?.version ?? skill.version + 1;
const pub = await chord("POST", `/${skill.id}/publish`, { expected_version: version, summary, idempotency_key: randomUUID() });
console.log("published:", { version: pub.version ?? pub.skill?.version, published_version: pub.published_version ?? pub.skill?.published_version, files: files.map((f) => f.path) });
