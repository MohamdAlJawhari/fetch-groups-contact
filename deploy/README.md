# Deploying Contact Export on the Windows server

This guide is self-contained. You can give it to an AI assistant (for example Claude in the browser) and follow it together, one step at a time.

## For the AI assistant helping with this deployment

You are guiding the app's developer through a first deployment on a Windows server, over Remote Desktop. Please:

- **Go one step at a time.** Give the commands for one step, wait for the result, and check it against the "Check" line of that step before moving on.
- **Don't change the design** below (ports, Caddy, PM2, `/api` prefix, single origin). If something fails, troubleshoot it within this design (section "Troubleshooting").
- **Never ask the developer to paste secrets into the chat:** database password, `COOKIE_SECRET`, Telegram API hash, admin password. They type those straight into files on the server. Ask them to hide secrets when sharing output.
- **Never open ports 3010, 3011, or 5432** to the internet, and never suggest disabling the Windows firewall.
- **This server also runs a mail server that owns port 443** (and possibly IIS). Never stop, disable, or reconfigure it, and never give 443 to Caddy.
- If a command needs a value only the developer knows (for example the PostgreSQL version folder), ask for it.

### What the app is

Contact Export is an internal web tool for 10–25 staff. A user logs in, links their Telegram or WhatsApp account by scanning a QR code, picks groups, and downloads the members as an Excel file. There is an admin page to create and disable users.

| Part | Technology | Runs as | Listens on |
| --- | --- | --- | --- |
| Backend API | Node.js 22, Express 5, TypeScript, Prisma 7 | PM2 app `backend` (`backend/dist/server.js`) | `0.0.0.0:3010` (`PORT=3010`; firewall keeps it private) |
| Frontend | Next.js 16 (client components only) | PM2 app `frontend` (`next start`) | `127.0.0.1:3011` |
| Database | PostgreSQL 17, database `contact_export` | Windows service (installer) | `localhost:5432` |
| HTTPS proxy | Caddy 2 (automatic Let's Encrypt certificate) | Already running on the server | `:9443` (public HTTPS), `:80` if free |

```
Internet ──HTTPS:9443──> Caddy ──/api/*──> backend  (Express, 127.0.0.1:3010, "/api" removed)
                               └─ else ──> frontend (Next.js, 127.0.0.1:3011)
                                          backend ──> PostgreSQL (localhost:5432)
```

Important facts:

- **One origin.** The browser only talks to **`https://contact-export.duckdns.org:9443`** (port 443 belongs to the mail server; port 3000 was taken too, so the apps use 3010 and 3011). The frontend always calls `/api/...`. Caddy strips `/api` and forwards to the backend, so `/api/auth/login` reaches Express as `/auth/login`. No CORS is configured or needed.
- **Login cookie:** `HttpOnly`, `SameSite=Strict`, and `Secure` when `NODE_ENV=production`. So **login only works over HTTPS** in production (not at `http://SERVER-IP:3011`).
- **Sessions and phone connections are kept in memory.** Restarting the backend logs everyone out. That's expected.
- **Exports can take minutes** before the first byte (big groups), so Caddy has `response_header_timeout 11m` on `/api`.
- `GET /api/health` returns `{"status":"ok"}` (backend alive, no database check). At startup the backend checks the database and exits if it can't connect. PM2 then restarts it with a growing delay.
- `TRUST_PROXY=loopback` makes the backend trust Caddy's `X-Forwarded-For` (same machine), so login rate limits see the real visitor IP.
- The domain is the free **DuckDNS** subdomain `contact-export.duckdns.org` (already created). Caddy was already running on the server and serving HTTPS on 9443 before this app was added. The `https_port 9443` global option keeps Caddy off 443.
- The code is on GitHub (private): `https://github.com/MohamdAlJawhari/fetch-groups-contact.git`. The deployment files are in its `deploy/` folder, and their full text is in the appendix at the end of this guide.

Run commands in **PowerShell as Administrator** on the server (Start → type PowerShell → right click → Run as administrator).

**The Windows password:** steps 5 and 7 create scheduled tasks that must run even when nobody is connected over Remote Desktop, so Windows asks for the password of the account you're logged in with (`/RP *`). It's the same password you'd type to sign in over Remote Desktop. If Remote Desktop remembers it for you and you don't know it, ask the server's owner or reset it before step 5. `whoami` shows the account name.

---

## Part A: First deployment

### Step 1. Install the software

| Tool | Where | Check |
| --- | --- | --- |
| Node.js 22 LTS (22.12 or later), Windows x64 `.msi` | nodejs.org | `node -v` shows `v22.x` |
| Git for Windows | git-scm.com | `git --version` |
| PostgreSQL 17 (EnterpriseDB installer, includes pgAdmin), **only if not installed yet** (see below) | postgresql.org/download/windows | pgAdmin opens and connects |
| PM2 | `npm install -g pm2` (after Node.js) | `pm2 -v` |
| Caddy, Windows amd64 | caddyserver.com/download | in step 6 |

**First check what is already installed:**

```powershell
node -v; git --version; pm2 -v
Get-Service postgresql* | Format-Table Name, Status, StartType
Get-ChildItem "C:\Program Files\PostgreSQL" -ErrorAction SilentlyContinue
```

- A `postgresql-x64-NN` service that is `Running` means PostgreSQL is installed (`NN` is the version, use it wherever this guide says `17`). Then you need its `postgres` password: try it in pgAdmin. If nobody knows it, the assistant can help reset it (edit `pg_hba.conf` to `trust` for local connections, restart the service, `ALTER USER postgres PASSWORD '...'`, then put `pg_hba.conf` back and restart).
- No service and no folder: install PostgreSQL 17.
- An older Node.js (below 22.12): install Node.js 22 LTS over it.

- Close and reopen PowerShell after installing Node.js.
- PostgreSQL: choose a strong `postgres` password and write it down safely. Keep port 5432. The installer doesn't open the firewall; leave it that way.

**Check:** `node -v`, `npm -v`, `git --version`, `pm2 -v` all print versions.

### Step 2. DuckDNS domain

1. The subdomain `contact-export` exists. On duckdns.org, make sure its **current ip** is the server's public IP (on the server, open `https://api.ipify.org` in a browser to see it).
2. If the public IP is fixed, you're done. If it can change, install the Windows updater from duckdns.org/install.jsp.

**Check (from your own PC):** `nslookup contact-export.duckdns.org` returns the server's public IP.

### Step 3. Ports

This server: **443 = mail server (don't touch), 9443 = Caddy (HTTPS), 3010 = backend, 3011 = frontend.**

```powershell
netstat -ano | findstr ":80 :443 :9443 :3010 :3011"
Get-NetFirewallRule -Direction Inbound -Enabled True | Get-NetFirewallPortFilter | Where-Object LocalPort -in 80,9443 | Format-Table Protocol, LocalPort
```

- 3010 and 3011 must be **free** (nothing listening) before step 5. If one is taken, pick another port and change it in `backend\.env` (`PORT`), `deploy\ecosystem.config.cjs`, and the Caddyfile together.
- TCP 9443 must be allowed inbound. Caddy already serves HTTPS there, so it probably is. If not:
  `New-NetFirewallRule -DisplayName "Caddy HTTPS 9443" -Direction Inbound -Protocol TCP -LocalPort 9443 -Action Allow`
  (also in the provider's panel firewall or router, if there is one).
- **Never** open 3010, 3011, or 5432, and never stop the mail server or IIS.

**Check:** 3010 and 3011 are free, and 9443 is allowed.

### Step 4. Get the code, configure, and build

```powershell
New-Item -ItemType Directory -Force C:\apps
cd C:\apps
git clone https://github.com/MohamdAlJawhari/fetch-groups-contact.git contact-export
cd C:\apps\contact-export
git log --oneline -1
```

Git opens a browser window to sign in to GitHub (the repo is private).

**4a. Database.** In pgAdmin: Servers → PostgreSQL 17 → Databases → right click → Create → Database → name `contact_export` → Save.

**4b. A new cookie secret** (64 random characters; don't reuse the development one):

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

**4c. Backend settings.** Create the file and type in the real values (on the server, not in the chat):

```powershell
Copy-Item C:\apps\contact-export\backend\.env.example C:\apps\contact-export\backend\.env
notepad C:\apps\contact-export\backend\.env
```

You can copy the development `backend\.env` over the Remote Desktop clipboard, but **only the Telegram lines stay the same**. Change every other line to the values below (the development file has `NODE_ENV=development`, a development cookie secret, an empty `TRUST_PROXY`, and the development database password).

The final content:

```dotenv
DATABASE_URL=postgresql://postgres:YOUR_DB_PASSWORD@localhost:5432/contact_export?schema=public
PORT=3010
NODE_ENV=production
COOKIE_SECRET=<the value from 4b>
CONNECTION_IDLE_TIMEOUT_MS=600000
TELEGRAM_API_ID=<from my.telegram.org, the same as on the development PC>
TELEGRAM_API_HASH=<from my.telegram.org>
TRUST_PROXY=loopback
WHATSAPP_PLATFORM=baileys
```

If the database password has special characters (`@ : / # ? %`), URL-encode them in `DATABASE_URL` (for example `@` → `%40`).
With `NODE_ENV=production` the backend refuses to start without the Telegram keys and refuses `WHATSAPP_PLATFORM=fake`.

**4d. Build the backend:**

```powershell
cd C:\apps\contact-export\backend
npm ci
npm run db:deploy
npm run build
npm audit --omit=dev
```

**Check:** `db:deploy` ends with "All migrations have been successfully applied" (or "No pending migrations"), and `build` ends without errors.

About `npm audit`: on 2026-11-30 it shows 3 **high** issues in `effect` (via `prisma`'s config loader) and 2 **moderate** in `uuid` (via `exceljs`). They are known and accepted: no user input reaches that code. Anything **else** high or critical means stop and ask the developer's main assistant.

**4e. Build the frontend:**

```powershell
cd C:\apps\contact-export\frontend
npm ci
npm run build
npm audit --omit=dev
```

**Check:** `next build` lists the routes (`/`, `/login`, `/connect`, `/admin/users`, ...), and `npm audit` finds 0 vulnerabilities.

**4f. The first admin** (only once):

```powershell
cd C:\apps\contact-export\backend
npm run admin:create -- --email you@yourcompany.com
```

It asks for a password twice (hidden): 10+ characters. You'll be asked to change it at first login.

### Step 5. Start the apps with PM2

```powershell
cd C:\apps\contact-export
pm2 start deploy\ecosystem.config.cjs
pm2 list
curl.exe http://127.0.0.1:3010/health
curl.exe -I http://127.0.0.1:3011
pm2 save
```

**Check:** `pm2 list` shows `backend` and `frontend` as `online`, the health call prints `{"status":"ok"}`, and the frontend answers `HTTP/1.1 200`. If one is `errored`, run `pm2 logs backend --lines 50` (see Troubleshooting).

**Log rotation** (keep about 30 days):

```powershell
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 30
pm2 set pm2-logrotate:compress true
```

**Start again after a reboot.** `pm2 startup` doesn't work on Windows. Instead, a scheduled task runs `pm2 resurrect` one minute after boot, as **your** Windows account (so it uses the list you saved with `pm2 save`):

```powershell
schtasks /Create /TN "PM2 resurrect" /SC ONSTART /DELAY 0001:00 /RL HIGHEST /RU "$env:USERDOMAIN\$env:USERNAME" /RP * /TR "\"$env:APPDATA\npm\pm2.cmd\" resurrect"
```

It asks for your Windows password, so the task runs even when nobody is logged in. Run `pm2 save` again whenever you change the app list.

**Check:** `schtasks /Query /TN "PM2 resurrect"` shows the task (the real reboot test is in step 8).

### Step 6. Caddy (HTTPS on 9443)

Caddy already runs on this server. **Don't install a second Caddy and don't create a new service.** Add this app to the running one.

**6a. Find how Caddy runs and which Caddyfile it uses:**

```powershell
Get-CimInstance Win32_Service | Where-Object { $_.Name -like '*caddy*' -or $_.PathName -like '*caddy*' } | Format-List Name, State, StartMode, PathName
Get-CimInstance Win32_Process -Filter "Name='caddy.exe'" | Format-List ProcessId, CommandLine
```

The `--config` path in `PathName` or `CommandLine` is the live Caddyfile (if there's no `--config`, it's the `Caddyfile` in Caddy's working folder, usually next to `caddy.exe`). Below, `<CADDYFILE>` means that path and `<CADDY>` means the `caddy.exe` path.

**6b. Back it up, then merge this app in:**

```powershell
Copy-Item <CADDYFILE> "<CADDYFILE>.bak-$(Get-Date -Format yyyyMMdd)"
notepad <CADDYFILE>
notepad C:\apps\contact-export\deploy\Caddyfile
```

- **Global options:** if the live file starts with a `{ ... }` block, add `https_port 9443` inside it (unless it's already there). If it has none, copy the whole `{ https_port 9443 }` block to the very top.
- **Site block:** copy the `contact-export.duckdns.org:9443 { ... }` block to the end of the live file. If the live file already has a block for `contact-export.duckdns.org`, replace that one instead of adding a second.
- Keep everything else in the live file as it is.

**6c. Check and reload** (no downtime for anything else Caddy serves):

```powershell
& <CADDY> validate --config <CADDYFILE>
& <CADDY> reload --config <CADDYFILE>
```

If `reload` says it can't reach the admin endpoint (`localhost:2019`), restart Caddy the way it runs: `Restart-Service <service name from 6a>`.

**Check:** from your own PC or phone, `https://contact-export.duckdns.org:9443` shows the login page with the padlock, and you can log in with the admin from 4f. If the certificate is new for this name, the first load may take up to a minute.

**Certificate note:** Let's Encrypt can't use 443 here, so Caddy needs **port 80** reachable from the internet (HTTP challenge). If port 80 is also taken by the mail server or IIS, the certificate fails. The fix then is the DNS challenge with DuckDNS: a Caddy build with the `caddy-dns/duckdns` module (caddyserver.com/download, add that package), and inside the site block `tls { dns duckdns <DUCKDNS_TOKEN> }`. Do this only if the certificate actually fails, and keep the token out of the chat.

### Step 7. Daily database backup

1. Create the password file for your account, so the backup never stores the password itself:

   ```powershell
   New-Item -ItemType Directory -Force "$env:APPDATA\postgresql"
   notepad "$env:APPDATA\postgresql\pgpass.conf"
   ```

   One line: `localhost:5432:contact_export:postgres:YOUR_DB_PASSWORD`

2. Check the PostgreSQL folder: `Test-Path "C:\Program Files\PostgreSQL\17\bin\pg_dump.exe"` must print `True`. If your version differs, pass `-PgBin "C:\Program Files\PostgreSQL\<version>\bin"` in the commands below.
3. Run it once by hand:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File C:\apps\contact-export\deploy\backup.ps1
   ```

   **Check:** it prints `Backup written: C:\backups\contact-export\contact_export-<date>.dump`.

4. Schedule it daily at 02:00. Add `-CopyTo \\some-other-machine\share\contact-export` at the end of the `/TR` command to keep a copy off the server (recommended):

   ```powershell
   schtasks /Create /TN "Contact Export backup" /SC DAILY /ST 02:00 /RL HIGHEST /RU "$env:USERDOMAIN\$env:USERNAME" /RP * /TR "powershell -NoProfile -ExecutionPolicy Bypass -File C:\apps\contact-export\deploy\backup.ps1"
   ```

5. **Test a restore once.** In pgAdmin create an empty database `restore_test`, then:

   ```powershell
   & "C:\Program Files\PostgreSQL\17\bin\pg_restore.exe" -h localhost -U postgres -d restore_test (Get-ChildItem C:\backups\contact-export\*.dump | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
   ```

   **Check:** in pgAdmin, `restore_test` → Schemas → public → Tables shows `users` and `audit_log` (and the user rows). Then delete `restore_test`.

### Step 8. Go-live checks

From a phone on **mobile data** (outside the server's network):

- [ ] `https://contact-export.duckdns.org:9443` opens with the padlock. (If Caddy owns port 80, `http://contact-export.duckdns.org` also redirects there.)
- [ ] Log in as admin, change the temporary password, log in again.
- [ ] On a computer: F12 → Application → Cookies: the `session` cookie has **Secure** and **HttpOnly** checked.
- [ ] Create a normal user in the admin page, and log in as that user in another browser.
- [ ] Export one group from Telegram and one from WhatsApp, then press Disconnect.
- [ ] `http://contact-export.duckdns.org:3010/health` and `:3011` do **not** load (ports closed).
- [ ] The mail server still works (send and receive one email).
- [ ] Restart the server (Start → Restart). After about 2 minutes, without logging in over Remote Desktop, the site works again.

When all are ticked, the deployment is done.

---

## Part B: Daily operations

**Deploy an update** (after the new code is pushed to GitHub). Do it outside working hours, because restarting logs everyone out and drops open phone connections:

```powershell
cd C:\apps\contact-export
git pull
cd backend;  npm ci; npm run db:deploy; npm run build
cd ..\frontend; npm ci; npm run build
cd ..
pm2 restart all
```

If `deploy\Caddyfile` changed, merge the change into the live Caddyfile (step 6b) and reload Caddy (step 6c).

| Task | Command |
| --- | --- |
| Status | `pm2 list` |
| Live logs | `pm2 logs` or `pm2 logs backend --lines 100` |
| Log files | `%USERPROFILE%\.pm2\logs\` |
| Restart one app | `pm2 restart backend` |
| Caddy reload after a Caddyfile change | `& <CADDY> validate --config <CADDYFILE>; & <CADDY> reload --config <CADDYFILE>` (paths from step 6a) |
| Caddy restart | `Restart-Service <caddy service name>` (step 6a) |
| Backups | `C:\backups\contact-export\` |
| Another admin | `cd backend; npm run admin:create -- --email ...` (only when no admin exists), otherwise use the admin page |

---

## Troubleshooting

| Symptom | Likely cause and fix |
| --- | --- |
| `pm2 logs backend` shows "Backend startup failed. Check DATABASE_URL..." | PostgreSQL not running, wrong password, or special characters not URL-encoded in `DATABASE_URL`. Test with pgAdmin using the same user and password. |
| Backend log names an environment variable (e.g. `COOKIE_SECRET`, `TELEGRAM_API_HASH`) | That line in `backend\.env` is missing or invalid: the secret must be 32+ characters, the hash 32 hex characters, the API ID a number. |
| "HTTP server failed to start. Check PORT..." | Something else uses port 3010: `netstat -ano | findstr :3010`, then `Get-Process -Id <PID>`. |
| `npm run build` in `frontend` fails: `Error occurred prerendering page "/_global-error"` ... `reading 'useContext'` | Fixed in the code on 2026-11-30 (`app/global-error.tsx`): `git pull` and build again. If it still fails, send the developer's main assistant the output of `node -p "process.env.NODE_ENV + ' | ' + process.env.NODE_PATH + ' | ' + process.env.NODE_OPTIONS"`, `npm ls react react-dom`, and `(Get-Location).Path` from `frontend` to the developer's main assistant. |
| `frontend` errored: "Could not find a production build" | `npm run build` wasn't run in `frontend`, or failed. Run it again, then `pm2 restart frontend`. |
| Caddy: certificate errors, "timeout during connect", "connection refused" | DNS doesn't point to this server (step 2), or port 80 isn't reachable for the HTTP challenge (443 is the mail server's). See the certificate note in step 6. |
| Caddy: "address already in use" on 443 | `https_port 9443` is missing from the global options (step 6b). Never stop the mail server. |
| Caddy: "address already in use" on 80 | Something else owns port 80. Add `auto_https disable_redirects` to the global options, and see the certificate note in step 6. |
| Site loads, but login does nothing or you're sent back to login | Opening the site over `http://` or by IP: the cookie is `Secure`, use `https://contact-export.duckdns.org:9443`. |
| Every login says "too many attempts" for everyone | `TRUST_PROXY` isn't `loopback`, so all users look like one IP. Fix `.env`, `pm2 restart backend`. |
| WhatsApp says "could not reach the platform" and `pm2 logs backend` shows `WhatsApp connection closed { code: 405 }` | WhatsApp refused the client version. The backend reads the current version from `web.whatsapp.com` (cached 6 h). If you also see `WhatsApp version check failed`, the server can't reach `https://web.whatsapp.com` (`Test-NetConnection web.whatsapp.com -Port 443`). A `pm2 restart backend` forces a fresh check. |
| `502 Bad Gateway` from Caddy | The backend or frontend is down: `pm2 list`, `pm2 logs`. |
| Export of a big group fails after a few minutes | Check `response_header_timeout 11m` is in the live Caddyfile (step 6a) and Caddy was reloaded. |
| After a reboot the site is down | Run `pm2 list` as your user. Empty means the scheduled task didn't run: check Task Scheduler → "PM2 resurrect" → History, and that `pm2 save` was run. |
| `npm ci` fails on `bcrypt` | Use Node.js 22 x64 (not 32-bit, not a much newer version). Delete `node_modules` and try again. |
| `pm2` not found in a new window | Reopen PowerShell; npm's global folder `%APPDATA%\npm` must be on PATH. |

---

## Appendix: the deployment files

These are copies of the files in the repo's `deploy/` folder (2026-11-30), so the assistant can see them. The files on the server are the source of truth.

### `deploy/Caddyfile`

```caddyfile
# Contact Export: Caddy config (T38), for this server: https://contact-export.duckdns.org:9443
# Port 443 belongs to the mail server, so the site is on 9443. Backend on 3010, frontend on 3011.
# If Caddy already runs with its own Caddyfile, merge this into it (deploy/README.md, step 6):
# put the global option in its { } block at the top, and add the site block below.
# Never open 3010, 3011, or 5432 in the firewall.

{
	# Never let Caddy take 443 (the mail server's port) for automatic HTTPS.
	https_port 9443
}

contact-export.duckdns.org:9443 {
	# Backend: /api/auth/login reaches Express as /auth/login (the prefix is stripped).
	handle_path /api/* {
		reverse_proxy 127.0.0.1:3010 {
			transport http {
				# An export sends nothing until every member is fetched (minutes for big groups).
				response_header_timeout 11m
			}
		}
	}

	# Everything else: the Next.js frontend.
	handle {
		encode zstd gzip
		reverse_proxy 127.0.0.1:3011
	}

	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "same-origin"
		# No other site may show this app inside a frame (clickjacking, T34).
		X-Frame-Options "DENY"
		Content-Security-Policy "frame-ancestors 'none'"
		-Server
	}
}
```

### `deploy/ecosystem.config.cjs` (PM2)

```js
const path = require('path');
const root = path.resolve(__dirname, '..');

module.exports = {
  apps: [
    {
      name: 'backend',
      cwd: path.join(root, 'backend'), // dotenv reads backend\.env from here
      script: 'dist/server.js',
      env: { NODE_ENV: 'production' },
      exp_backoff_restart_delay: 1000, // e.g. PostgreSQL not up yet after a reboot
      kill_timeout: 10000,
      time: true,
    },
    {
      name: 'frontend',
      cwd: path.join(root, 'frontend'),
      // Run Next.js directly with node: on Windows PM2 cannot run npm.cmd.
      script: 'node_modules/next/dist/bin/next',
      args: 'start -p 3011 -H 127.0.0.1', // only Caddy (same machine) can reach it
      env: { NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' },
      exp_backoff_restart_delay: 1000,
      time: true,
    },
  ],
};
```

### `deploy/backup.ps1`

Parameters (all optional): `-PgBin` (default `C:\Program Files\PostgreSQL\17\bin`), `-Database` (`contact_export`), `-User` (`postgres`), `-BackupDir` (`C:\backups\contact-export`), `-CopyTo` (an off-server folder, default none), `-KeepDays` (`14`).

It runs `pg_dump --format=custom --no-password` (the password comes from `%APPDATA%\postgresql\pgpass.conf`), deletes a half-written file if `pg_dump` fails, copies the dump to `-CopyTo` if given, and deletes dumps older than `-KeepDays` in both folders. On success it prints `Backup written: <path>`.
