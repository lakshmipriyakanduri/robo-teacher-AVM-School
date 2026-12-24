# Robo Teacher: Phase 1 (login, roles, security base)

Vite + React frontend, Netlify Functions (TypeScript) backend, Supabase Postgres.
Phase 1 covers: schema, login, httpOnly JWT cookie, role guard, forced password change, rate limiting, audit log writes.

## How security works
- Every protected function starts with `guard(req, { roles })` (`netlify/functions/_lib/auth.ts`). Hidden buttons are never trusted.
- The JWT holds only the user id. Role and active status are read from the database on every request.
- The browser never talks to Supabase. Only functions do, using the service key. RLS is on with no policies, so the public key reads nothing.
- Cookie: HttpOnly, Secure, SameSite=Strict. POSTs also check the Origin header.

## 1. Set up Supabase
1. Create a project at supabase.com.
2. SQL Editor, paste all of `supabase/migrations/001_init.sql`, run it. Then run `002_syllabus.sql`, `003_extensions.sql`, `004_lessons.sql`, `005_student.sql`, `006_phase7.sql` and `007_moderation.sql` the same way, in that order (all seven are needed).
3. Project Settings > API: copy the **Project URL** and the **service_role** key.

## 2. Run locally
```bash
npm install
npm i -g netlify-cli            # once
cp .env.example .env            # fill SUPABASE_URL, SUPABASE_SERVICE_KEY, JWT_SECRET
npm run create-user -- --username admin --name "Head Admin" --role admin --password 'ChooseTempPass123'
netlify dev                     # open http://localhost:8888
```
Log in as `admin`. You will be forced to set a new password.

## 3. Deploy
1. Push this folder to GitHub.
2. Netlify > Add new site > Import from Git. Build command `npm run build`, publish dir `dist` (already in netlify.toml).
3. Site settings > Environment variables, add: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `JWT_SECRET`, `ANTHROPIC_API_KEY`. Mark the keys as **secret**. Optional: `ANTHROPIC_MODEL`, `LESSON_APPROVAL=off`.
4. Deploy, then create the first admin by running `create-user` locally (it writes to the same Supabase database).
5. Run the checklist in `TESTING.md` against the live URL.

## Before going live
- The Content-Security-Policy is now in `netlify.toml`. Test it in a real browser (TESTING.md row 133) before real students use the site.
- Get school and parent consent before storing real student data.

## Phase 2: People screen

- API: `netlify/functions/users.ts` (list, create, edit, deactivate, delete, reset password, CSV import) and `classes.ts`.
- Permission rule lives in one place: `canManage()` in `_lib/people.ts`. Admins manage everyone; teachers manage students only. Only admins change roles or delete. Nobody can deactivate, delete or role-change themselves, so the last admin cannot lock everyone out.
- Passwords: staff never choose a student's password. The server generates a 10-character temporary one, shows it once, and forces a change at first login. It is never stored or logged in plain text.
- CSV format: `name,username,class` (comma or tab separated; header row optional). Class is `Nursery`, `LKG`, `UKG` or `1` to `10`. Max 60 rows per import.
- No SQL migration is needed for this phase.

## Phase 3: Syllabus Manager

- **Run `supabase/migrations/002_syllabus.sql` once.** It adds four database functions (reorder subjects, reorder topics, delete subject, copy syllabus) so each runs as one transaction.
- API: `netlify/functions/syllabus.ts`. Admins and teachers have identical rights here: add, rename, reorder, hide and delete subjects and topics for any class, and copy a class syllabus into another.
- Hidden items stay visible to staff (greyed out) and will be filtered out for students when the student screens are built.
- Deletes are soft: a deleted subject and its topics share one timestamp, and the full before-state is stored in the audit log for the restore feature.
- Copy skips subjects whose name already exists in the target class, so it is safe to run twice. Topic extensions are not copied.
- Reordering: drag the ⠿ handle (desktop) or use ▲ ▼ (works on phones).

## Phase 4: Topic extensions

- **Run `supabase/migrations/003_extensions.sql` once.** It adds `source_name` (the uploaded file's name) to `topic_extensions`.
- API: `netlify/functions/extensions.ts`. Admins and teachers can add, edit and delete extensions on any topic. Students have no access.
- Types: teacher note and local example (2,000 characters each), reference text (30,000), and uploaded PDF or TXT (text extracted on the server, 4 MB max, first 30,000 characters kept). Each can apply to English, Telugu, Hindi or all.
- Uploads are identified by their bytes, not their name or declared type. Scanned (image-only) PDFs have no text and are rejected with a clear message.
- Limits per topic: 30 extensions and 60,000 characters in total, so AI prompts stay a sensible size.
- **Cache clearing:** every add, edit, delete or upload deletes the topic's rows in `lesson_cache`. `_lib/extensions.ts` also exposes `hashOf()`, a SHA-256 over the class, subject, topic title and all live extensions. Phase 5 stores each lesson under that hash, so even a rename makes an old lesson impossible to match.
- **Preview as student** shows exactly what the lesson will be built from, per language, and whether a saved lesson exists. The AI-written lesson itself appears there in Phase 5.
- Extension text is stored as plain data and is always displayed as text, never as HTML. In Phase 5 it is passed to the AI as quoted reference material, never as instructions.

## Phase 5: AI lessons

- **Run `supabase/migrations/004_lessons.sql` once.** It adds the `lesson_jobs` table.
- **How a lesson is made:** a person opens a topic, `POST /api/lesson` checks they may see it, then starts a **background function** (`lesson-background.ts`, up to 15 minutes; normal functions time out in 10 to 26 seconds). The browser polls every 4 seconds. Step 1 writes the English lesson and the pictures. Step 2 adapts it to Telugu and Hindi in parallel, so all three versions teach the same thing with the same quiz answers. The result is saved in `lesson_cache` under the extensions hash.
- **One AI run per topic and content:** a database rule allows only one active job for the same topic and hash, so many students opening the same topic cost one run. Reading a saved lesson never calls the AI.
- **Spending limits (only when a new run would start):** 8 per student and 30 per staff member per hour, and 300 per hour for the whole site. Change them in `startJob()` in `lesson.ts`.
- **The prompt:** `_lib/lessonGen.ts`. A child-safe system prompt; class, subject, topic and every extension are passed as XML-escaped data inside `<untrusted_material>` tags, so nothing typed or uploaded can close a tag or act as an instruction. Claude must answer through a forced tool call, and the answer is validated (exactly 5 scenes, 3 quiz questions with 4 options each) before anything is stored. A failed or malformed answer is retried once.
- **Pictures:** every SVG is rebuilt from an allow-list by `_lib/svg.ts` (no scripts, styles, links, images, event handlers or external references). The browser shows it through an `<img>` tag, which cannot run scripts, as a second safeguard.
- **Students:** may open only topics in their own class that are visible and unlocked (all earlier topics completed); anything else looks like "not found". Students never receive quiz answers; grading is done on the server in the next phase.
- **Approval:** unless `LESSON_APPROVAL=off`, students get Telugu and Hindi only after staff press "Approve Telugu & Hindi"; until then they see English with a short note. Any change to the topic's extensions makes a new lesson that needs approving again.
- **Staff:** the "Preview as student" panel under every topic shows the real lesson in each language, with the correct answers visible to staff, and has Write, Rewrite and Approve buttons.
- Model: `claude-sonnet-5-5` by default. Check the exact model name in your Anthropic console and set `ANTHROPIC_MODEL` if yours differs.

## Phase 6: student screens
Run `supabase/migrations/005_student.sql` once. New optional setting: `ANTHROPIC_HELPER_MODEL` (default `claude-haiku-5-5`).

- **Home:** subjects with a progress bar, topic states (done, open, locked), quiz average, badges, Tests and Ask Robo. Locked topics are refused by the server too, not only greyed out.
- **Lesson player:** opening a topic starts the AI lesson by itself if none exists, then waits. Steps are Learn, Story, Watch (5 scenes, Play/Pause, 8 seconds each), Quiz. 🔊 Listen uses the phone's own voices and is hidden when there is no voice for that language.
- **Quiz:** 3 questions, graded on the server against the exact lesson version the student saw (`version`). Pass mark is 2 of 3 (67). A pass saves progress and unlocks the next topic. Best score is kept. After a quiz the right answers and reasons are shown, so a retake is easy by design.
- **Badges:** worked out from progress each time, nothing stored: First Step, Explorer (5), Star Learner (10), Super Scholar (25), Perfect Score, Subject Champion, 3-Day Streak (India time), Test Ace (80+).
- **Tests:** weekly (lessons finished in the last 7 days) and monthly (30 days). Up to 10 questions from those lessons' quizzes. Answer keys stay in `test_sessions` on the server, as a snapshot, so rewriting a lesson mid-test cannot change the marking. One open test per kind; leaving and coming back resumes the same paper. Next test of a kind opens after 6 days (weekly) or 27 days (monthly). A test open for more than 3 hours cannot be handed in.
- **Ask / Translate / Grammar:** `POST /api/helper`. Text up to 300 characters, wrapped as escaped data. Limits: 20 per student and 60 per staff member per hour, 1000 per hour for the site. Nothing a child types is stored.
- **Quiz answers match in every language:** the lesson writer now rejects (and retries) a Telugu or Hindi lesson whose correct option positions differ from English.
- **Done topics stay open:** a student who finished a topic can always reopen it, even if staff later add an earlier topic.


## Phase 7

Run `supabase/migrations/006_phase7.sql` once (after 005).

- **Activity** screen (admin and teacher): changes, deleted items, logins, student progress. Deleted users, classes, subjects, topics and extensions can be restored once. Teachers see and restore only their own entries; only admins restore users and classes.
- **Classes** screen: admin adds, renames and deletes (only empty classes). Teachers can view.
- **Login limit** for shared Wi-Fi: only failed logins count against an IP (100 per 15 minutes). Per username is still 5 tries per 15 minutes.
- **Headers**: Content-Security-Policy, HSTS (1 year, no includeSubDomains, no preload), Permissions-Policy, COOP in `netlify.toml`.
- `check.ts` is deleted. TESTING.md rows 2 to 14 now use real endpoints; rows 131 to 149 cover Phase 7.


## Phase 8: 500 students, moderation, admin dashboard

**Run `supabase/migrations/007_moderation.sql` once** (safe to re-run). It adds suspension and session-version columns to `users`, the `reports` and `moderation_actions` tables (RLS on, no public grants), trigram search indexes, and `admin_stats()`.

What was added
- **Bulk import, up to 500 students per file**: CSV or Excel (.xlsx), columns `name,username,class`. The browser previews the whole file (no hashing), then imports 100 rows per request so each call stays well inside the function time limit. Re-running is safe: existing usernames are reported as taken, never duplicated. Every student gets a different random temporary password and must change it at first login.
- **People screen**: server-side pagination (50 per page), search by name/username, filters for class, role and status (active / suspended / deactivated), export of the filtered list to CSV, 30-day activity report (admin), per-student activity view, login unlock.
- **Moderation (admin only)**: `/api/moderation/:id/warn|suspend|unsuspend|deactivate|reactivate` with a required reason; delete requires a reason too. Everything goes to `moderation_actions` and the audit log. Admin accounts cannot be moderated, and nobody can moderate themselves.
- **Immediate lockout**: `guard()` reads account state from the database on every request, so a suspension or deactivation blocks every protected API at once. Password reset and deactivation also bump `session_version`, which signs the person out everywhere.
- **Reports**: students send a report from their home screen (`/api/reports`, rate-limited, cannot report themselves, cannot read anyone else's). Admins review, dismiss or act from the Reports screen.
- **Admin dashboard**: totals, active/suspended/deactivated, classes, open reports, recent logins and reports.
- **Student**: profile line, Report button, and a banner when a warning was issued in the last 14 days.
- Existing features (lessons, quizzes, tests, badges, Ask Robo, classes, syllabus, activity log and restore) are unchanged.

Scale notes: list queries are paginated and indexed; login/report/import/export endpoints are rate-limited in Postgres; bcrypt for import uses cost 8 (one-time random passwords), cost 12 everywhere else.

### Testing Phase 8
1. Log in as admin, Bulk import a 500-row CSV/XLSX: Preview, Import, download logins. Import again: all rows report "already taken".
2. Log in as a new student: forced password change. Send a report from the student screen.
3. As admin: Reports, Warn / Suspend (7 days) the reported student. In the student's open tab, the next click returns to login; logging in shows the suspension message.
4. Lift the suspension; the student can log in again. Reset their password: their old session ends.
5. As a teacher: confirm there is no Suspend/Delete button, and `/api/admin/stats`, `/api/moderation/*` and `GET /api/reports` return 403.
6. Delete a student with a reason; restore from Activity, Deleted items.

