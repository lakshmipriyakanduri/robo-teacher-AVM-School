import { db } from "./db";

/** Counts a hit and returns true if the caller is now over `max` within `windowSec`. */
export async function overLimit(key: string, max: number, windowSec: number): Promise<boolean> {
  const { data, error } = await db.rpc("rate_hit", { p_key: key, p_window_seconds: windowSec });
  if (error) throw error;
  return (data as number) > max;
}

export async function clearLimit(key: string): Promise<void> {
  await db.from("rate_limits").delete().eq("key", key);
}

/** Reads a counter without counting a hit. */
export async function peek(key: string): Promise<number> {
  const { data, error } = await db.rpc("rate_peek", { p_key: key });
  if (error) throw error;
  return (data as number) ?? 0;
}
