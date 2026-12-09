# SandBox applications

Public website where students learn about SandBox and apply, plus a password-protected admin dashboard for reviewing applicants.

- `/` is the public site with the application form.
- `/portal` is the student portal: students sign in to follow their application. Once accepted and given a path, the portal becomes a workspace for that path (its own colour, modules to tick off, tools and a path-specific panel).
- `/admin` is the admin portal. **Overview** shows applications per day, the status pipeline, role demand, path progress and items that need attention. **Paths & modules** is a CMS for each path's student-portal content, including a video per module. **Messages** is a chat inbox with every student who has a portal account. **Applicants** is the dashboard: sign in, see every applicant, search, filter by role and status, open an application, set its status (pending, shortlisted, accepted, rejected), add internal notes, delete, and export to CSV. **Team** holds cohorts, the admin team and roles, backups and the activity log.

## Deploy on Vercel

1. Import this repo in Vercel (or keep the project you already have). No build settings are needed: `vercel.json` serves `public/` as static files and runs the API from `api/index.js`.
2. In the Vercel project, open **Storage → Create Database → Neon (Postgres)**, pick the free plan and connect it to this project. Vercel adds `DATABASE_URL` for you.
3. Open **Settings → Environment Variables** and add `ADMIN_EMAIL` and `ADMIN_PASSWORD` (a long password).
4. Redeploy (**Deployments → ⋯ → Redeploy**), or push a commit.
5. Visit `/admin` and sign in. Tables are created automatically on the first request.
6. For module video and file uploads, open **Storage → Create → Blob**, choose **Public** access and connect it to this project. Vercel adds `BLOB_READ_WRITE_TOKEN`. Redeploy. Without it, admins can still add YouTube or Vimeo links.
7. For email (application confirmations, status updates, password resets, team invites), create a free account at [resend.com](https://resend.com), verify the domain you will send from, create an API key, and add `RESEND_API_KEY` and `MAIL_FROM` (for example `SandBox <hello@yourdomain.org>`) in **Settings → Environment Variables**. Redeploy. Until then the app works without email, and admins can hand out password reset links from the dashboard.

## Run it locally

Requires Node.js 22 or newer.

```bash
npm install
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-long-password' npm start
```

On Windows PowerShell:

```powershell
$env:ADMIN_EMAIL="you@example.com"; $env:ADMIN_PASSWORD="a-long-password"; npm start
```

Open http://localhost:3000 for the site and http://localhost:3000/admin for the dashboard.

Without `DATABASE_URL`, the app uses PGlite, an embedded Postgres saved in `./data`, so there is nothing else to install. To use your Neon database locally instead, set `DATABASE_URL` to its connection string.

The admin account is created the first time the app gets a request. Locally, if you don't set `ADMIN_PASSWORD`, a random one is printed in the terminal once. You can change it from the dashboard with **Change password**.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` (or `POSTGRES_URL`) | | Postgres connection string. Required on Vercel. |
| `ADMIN_EMAIL` | `admin@sandbox.local` | First admin's email (only used when no admin exists yet) |
| `ADMIN_PASSWORD` | random locally | First admin's password. Required on Vercel. |
| `DB_PATH` | `./data/pglite` | Folder for the embedded local database |
| `BLOB_READ_WRITE_TOKEN` | | Vercel Blob token for module video and file uploads. Added by Vercel when you connect a Blob store. |
| `VIDEO_MAX_MB` | `500` | Largest video an admin can upload |
| `UPLOAD_DIR` | `./data/uploads` | Where videos and files go locally when there's no Blob token |
| `FILE_MAX_MB` | `50` | Largest module file (PDF, slides, docs, ZIP, images) mentors and admins can upload |
| `PORT` | `3000` | Local port |
| `RESEND_API_KEY` | | Resend API key. With `MAIL_FROM`, turns on email. |
| `MAIL_FROM` | | Sender, e.g. `SandBox <hello@yourdomain.org>`. The domain must be verified in Resend. |
| `MAIL_REPLY_TO` | | Optional reply-to address for emails |
| `APP_URL` | Vercel production URL | Base URL used in email links, e.g. `https://sandbox.yourschool.edu`. **Required when you self-host in production** (Docker): reset links are never built from the request's Host header there. |
| `TRUST_PROXY` | trusted on Vercel only | Set to `1` (or a proxy address list) when the app runs behind your own reverse proxy, so rate limits see the real visitor IP. Leave unset when nothing sits in front of the app: otherwise visitors could fake `X-Forwarded-For` to dodge the limits. |

## Project layout

- `public/`: the site (`index.html`) and the dashboard (`admin/index.html`)
- `lib/app.js`: the Express API
- `lib/db.js`: Postgres or embedded PGlite
- `api/index.js`: Vercel function entry
- `local.js`: local server entry

## Admin roles

| Role | Can use |
| --- | --- |
| Owner | Everything, including **Team** (invite, change roles, remove), backups and deleting applications |
| Officer | Overview, applicants, paths & modules, submissions, projects, messages, cohorts and the activity log, plus the mentor portal for every path |
| Mentor | The **mentor portal** (`/mentor`), only for the paths they mentor, including uploading module videos and files |

Roles are enforced on the server for every admin endpoint (`lib/access.js`). The admin created from `ADMIN_EMAIL` is an owner, and so is every admin that existed before roles were added. Owners invite people from **Team**; the invite link lets them choose a password. Every change by an admin is recorded in the activity log on the same page.

## Mentor portal

Mentors sign in at `/mentor` with their admin account (opening `/admin` sends them there too). Owners and officers can open it from the admin sidebar to see every path.

- **Home**: what needs them (outputs to review, unread messages, students with no activity for 10+ days), progress per path and upcoming sessions.
- **Students**: each student's progress, next module, average score and flags. A student's page shows every module with their submission, their team, their application, and private **mentor notes** (staff only, never shown to students).
- **Modules**: add, edit, reorder and remove the modules of their paths. Each module has a lesson (description, a video upload or YouTube/Vimeo link, files such as PDFs or slides, and links) and an activity (what students submit, instructions and an optional due date). Saving keeps module ids, so students' progress and submissions stay attached. The path's name, mission, toolkit and panel stay with owners and officers in **Paths & modules**.
- **Schedule**: meetings for a path, once or weekly until a date, with a meeting link. Students see the next ones under "Upcoming meetings" in their portal with a Join button.
- **Reviews**: grade 0 to 100 or return with feedback, with quick feedback phrases.
- **Messages**: the same chat students see in their portal.
- **Announcements**: posts to a path's students. Students see them under "From your mentors" in their portal.

## Cohorts

Each application and project belongs to a cohort (an intake, such as "2027 Batch 2"). New ones join the **current cohort**, which owners and officers set in **Team**. Applicants, the CSV export and the overview can be filtered by cohort. Existing data starts in "Cohort 1".

## Backups

- In the admin, owners can **Download backup** (Team page): one JSON file with every table except sessions and reset links. It contains student data and password hashes, so keep it private.
- From a terminal: `DATABASE_URL=... npm run backup` writes the same file.
- Restore with `DATABASE_URL=... npm run restore -- sandbox-backup.json`. It runs in one transaction and refuses to overwrite a database that already has applications unless you add `--force`.
- Neon also keeps a history of your database you can restore from its console. Don't upload backups to GitHub: this repository is public.

## Tests

`npm test` runs the API tests in `test/` against a temporary embedded database (no setup needed). GitHub Actions runs them on every pull request and on pushes to `main` (`.github/workflows/ci.yml`).

## Security notes

- Passwords are hashed with scrypt. Sessions are random tokens stored hashed in the database, sent as `HttpOnly`, `SameSite=Strict` cookies that expire after 7 days.
- Sign-in is rate limited per IP (10 attempts per 15 minutes) and per account (20 per 15 minutes from any number of IPs), and so are submissions (10 per hour per IP). A wrong email takes as long to check as a wrong password, so sign-in timing doesn't reveal who has an account. Failed sign-ins to staff accounts show in the activity log. Limits are stored in the database so they hold across serverless instances. The form also has a hidden honeypot field to catch simple bots.
- All input is validated on the server, not only in the browser. CSV export guards against spreadsheet formula injection.
- Every page and API answer carries security headers (set in `lib/security.js` for local/Docker and in `vercel.json` for Vercel's CDN; a test keeps them equal): a Content-Security-Policy that only runs scripts from this site (pages have no inline scripts or `onclick=` handlers), `X-Frame-Options: DENY` against clickjacking, HSTS, `nosniff`, a strict referrer policy and a Permissions-Policy. API answers are `Cache-Control: no-store`.
- Requests that change data must come from this site: on top of `SameSite=Strict` cookies, the API refuses POST/PUT/PATCH/DELETE whose `Origin` is another website.
- Request bodies are capped (32 kB for public endpoints, 300 kB for admin content). Locally served uploads are sent with a sandboxing CSP, and anything other than PDFs, images and videos downloads instead of opening.
- Password reset and invite links are random tokens stored hashed, work once, and expire (30 minutes for a reset, 24 hours for a link an admin makes, 7 days for an invite). "Forgot password" never reveals whether an email has an account.

## Cubit, the helper buddy

Cubit lives in `public/cubit/`. `cubit.js` draws Cubit as an inline SVG in four moods (`hello`, `build`, `hmm`, `oops`) and runs the floating helper on the public site, which greets visitors, cheers on form progress, gives tips, and reacts to form errors. Standalone animated icons for each mood are in `public/cubit/cubit-<mood>.svg` for use elsewhere (they look best on a light background).

## Student portal and paths

- Students create a password on the application form, or later at `/portal` → **Set up my account** using their email and reference number.
- Admins open an applicant and choose an **Assigned path**. When the application is **accepted** and has a path, the student's portal switches to that path.
- Path content (name, accent colour, mission, modules, side panel and toolkit) is stored in the database and edited in the admin portal under **Paths & modules**. Saving updates every student's portal straight away. `lib/paths.js` holds the defaults used to seed each path and for **Reset to defaults**.

## Module videos

- In **Paths & modules**, each module has a **Video** field. Admins can **Upload video** (MP4, WebM or MOV) or **Paste a link** to YouTube or Vimeo, then **Save changes**. Students see a **Watch video** button on that module in their portal.
- On Vercel, uploads go straight from the admin's browser to Vercel Blob, so large files don't hit the serverless request limit. Locally, they're saved in `./data/uploads`.
- Blob files are public but have unguessable addresses. When a video is removed or replaced and the path is saved, the old file is deleted.
- `public/vendor/vercel-blob-client.js` is the `@vercel/blob` upload client bundled for the browser (`npx esbuild` of `@vercel/blob/client`'s `upload`).

## Messages

- Students open **Messages** in the portal to chat with the SandBox team. Admins answer under **Messages** in the admin portal, or from an applicant's **Message** button.
- The Messages tab shows how many student messages are unread. Both sides check for new messages every few seconds while the chat is open.

## Cubit in the student portal

`public/portal/cubit-buddy.js` puts Cubit in the bottom corner of the portal as the student's helper:

- A red badge counts unread team messages plus the student's next task. Emoji above Cubit's head cycle through what's waiting (💬 messages, 📚 next module, 🎬 video, ⏳ in review, 🎉 all done).
- Clicking Cubit opens a list of notifications with quick actions: **Read**, **Show me** (scrolls to the next module), **Watch**, **Ask the team**.
- Cubit pops up with a burst of emoji when the team sends a new message, when every module is done, and once per browser session as a greeting. Its mood changes with the student's situation.
- The chat has an emoji picker and Cubit's suggested questions for students who haven't written yet. The tab title shows the unread count.

## Output submissions

- Every module in the student portal has **Submit output**: a link to the work (GitHub, Figma, Drive, a live site) and an optional note.
- Admins review them under **Submissions**: give a score from 0 to 100 with optional feedback (**Grade**), or **Return with comment** so the student can fix and resubmit. Grading also ticks the module off for the student.
- Students see the status on each module: ⏳ waiting for review, 🔁 returned with the comment, or 🏅 the grade and feedback. Cubit tells them when something is graded or returned. The Submissions tab shows how many are waiting.

## Projects and the virtual office

- Admins create projects under **Projects**: name, client, description, a meeting room link and a project files link, then add accepted students with a role and an optional team lead.
- Every accepted student gets an interactive **virtual office**: an isometric office floor where their character (dressed for their path: headphones for FE, hoodie for BE, beret for UI/UX, tie and clipboard for PM, magnifier for QA, hard hat for DevOps; team leads wear a star) walks between five rooms:
  - **Meeting room**: join the project's video call and open project files.
  - **Idea room**: pin ideas for the team and vote on them.
  - **Coffee room**: casual team chat (messages clear after 7 days). Messages pop up as speech bubbles.
  - **My office**: the student's own desk with their next module and any returned work.
  - **Department**: one desk cluster per path; students sit with people on their path.
- Teammates and people on the same path show up live in the room they're in (presence is a heartbeat every 25 seconds; the map refreshes every 6 seconds). Offline teammates doze at their desks. Students can react with emoji that everyone sees.
- The idea board and coffee chat belong to the student's project, or to their department when they aren't on a project yet. Code: `lib/office.js` and `public/portal/office.js`.
