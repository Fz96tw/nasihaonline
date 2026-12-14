import "server-only";
import { db } from "@/lib/db";
import type { SkillModel } from "@/lib/generated/prisma/models/Skill";

export async function getAllSkills(): Promise<SkillModel[]> {
  return db.skill.findMany({ orderBy: { name: "asc" } });
}

/**
 * Drops unknown ids and duplicates rather than rejecting — the Skill catalog
 * is admin-curated, so a stale id from an open form (skill since removed)
 * shouldn't block the whole submission. Used by peer review and help requests.
 */
export async function validSkillIds(skillIds: string[]): Promise<string[]> {
  const unique = Array.from(new Set(skillIds));
  if (unique.length === 0) return [];
  const skills = await db.skill.findMany({ where: { id: { in: unique } }, select: { id: true } });
  return skills.map((skill) => skill.id);
}

/** Skills by name, ignoring case (MCP callers name skills rather than pass ids). Unknown names are dropped. */
export async function skillsByName(names: string[]): Promise<{ id: string; name: string }[]> {
  const wanted = Array.from(new Set(names.map((name) => name.trim()).filter(Boolean)));
  if (wanted.length === 0) return [];
  return db.skill.findMany({
    where: { OR: wanted.map((name) => ({ name: { equals: name, mode: "insensitive" as const } })) },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}
