// Usage: npm run create-user -- --username admin --name "Head Admin" --role admin --password 'LongTempPass123'
//        npm run create-user -- --username s1 --name "Ravi" --role student --class 5 --password 'TempPass123'
// The user must change this password at first login. Run this once to create your first admin.
import bcrypt from "bcryptjs";
import { createClient } from "@supabase/supabase-js";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1]);

const need = (k: string) => {
  const v = args.get(k);
  if (!v) { console.error(`Missing --${k}`); process.exit(1); }
  return v;
};
const username = need("username").toLowerCase();
const name = need("name");
const role = need("role");
const password = need("password");
if (!["admin", "teacher", "student"].includes(role)) { console.error("role must be admin|teacher|student"); process.exit(1); }
if (!/^[a-z0-9._-]{3,32}$/.test(username)) { console.error("username: 3-32 chars, a-z 0-9 . _ -"); process.exit(1); }
if (password.length < 8) { console.error("password must be at least 8 characters"); process.exit(1); }

const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_KEY!, { auth: { persistSession: false } });

let class_id: string | null = null;
if (role === "student") {
  const { data } = await db.from("classes").select("id").eq("name", need("class")).maybeSingle();
  if (!data) { console.error("Class not found. Use Nursery, LKG, UKG or 1-10."); process.exit(1); }
  class_id = data.id;
}

const { error } = await db.from("users").insert({
  name, username, role, class_id,
  password_hash: await bcrypt.hash(password, 12),
  must_change_password: true,
});
if (error) { console.error("Failed:", error.message); process.exit(1); }
console.log(`Created ${role} "${username}". They must change the password at first login.`);
