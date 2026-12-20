import { db } from "./db";

export async function audit(
  userId: string | null,
  action: string,
  entity: string,
  entityId?: string | null,
  before?: unknown,
  after?: unknown,
) {
  const { error } = await db.from("audit_log").insert({
    user_id: userId,
    action,
    entity,
    entity_id: entityId ?? null,
    before_json: before ?? null,
    after_json: after ?? null,
  });
  if (error) console.error("audit_log insert failed:", error.message);
}
