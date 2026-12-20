import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_KEY;
if (!url || !key) throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_KEY");

// Service key = full DB access. Server-only. Never import this file from /src.
export const db = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});
