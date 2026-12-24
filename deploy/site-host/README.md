# freeinf.org on the rented OVH VPS (leaving Vercel and Supabase)

The site and its whole backend move to the VPS that already serves `play.freeinf.org`. It is
not serverB: the zone server only gets a new address to talk to.

```
www.freeinf.org  -> nginx -> node (Next.js)            :3000   replaces Vercel
api.freeinf.org  -> nginx -> self-hosted Supabase      :8000   replaces supabase.co
play.freeinf.org -> nginx -> relay                     :4200   already there, untouched
```

Self-hosted Supabase is the same open-source software (Postgres, auth, REST, realtime, storage),
so site code, RLS policies, zone scripts and the bot keep working with a new URL. Accounts,
passwords and sign-ins come along.

**Two separate cutovers**, so each one can be rolled back alone:

| | What moves | Can be undone by |
|---|---|---|
| Phase 1 | The site, still talking to supabase.co | pointing DNS back at Vercel |
| Phase 2 | Database, logins, files, realtime | putting the old URL back (before new data piles up) |

| File | What it does |
|---|---|
| `setup-server.sh` | Phase 1 server setup: swap, `web` user, systemd, nginx site |
| `nginx-freeinf.conf`, `nginx-freeinf-tls.conf` | www + apex: before and after go-live |
| `nginx-freeinf-api.conf` | api.freeinf.org (phase 2) |
| `go-live.sh` | waits for the DNS change, then turns HTTPS on |
| `freeinf-site.service`, `site.env.example` | the site's service and its env template |
| `../../.github/workflows/deploy-site.yml` | builds on GitHub and ships to the VPS |
| `backend/preflight.sql` | paste into Supabase: lists what has to move |
| `backend/setup-backend.sh` | Phase 2 setup: Docker + trimmed Supabase in `/opt/supabase` |
| `backend/docker-compose.freeinf.yml` | memory limits, localhost-only ports, Google sign-in |
| `backend/move-data.sh` | dump, reset, restore, files, verify |
| `backend/freeze-old.sql`, `backend/unfreeze-old.sql` | paste into the old project: writes off / on again |
| `backend/switch-zones.sh` | the zone server's 11 files: check, apply, undo, restart the daemon |
| `backend/backup.sh` | nightly backup |

## 0. Before anything

- [ ] Rotate the shared secrets (Ko-fi token, cron and ingest keys) while filling in the new env file.
- [ ] Copy the production env vars out of Vercel (Project → Settings → Environment Variables).
      Vercel has more than `.env.local`. Keep the file out of git.
- [ ] Namecheap → freeinf.org → Advanced DNS: set the TTL of `@` and `www` to 5 min.
- **Keep the nameservers at Namecheap.** The domain's email forwarding only works on Namecheap's
  own DNS, so moving to Cloudflare would silently stop that mail.

## 1. Phase 1: the site

```
scp -r deploy/site-host ubuntu@<VPS>:
ssh ubuntu@<VPS> "sudo bash site-host/setup-server.sh '$(cat ~/.ssh/freeinf_deploy.pub)'"
```

1. Fill `/etc/freeinf/site.env` on the VPS (`sudo nano`).
2. GitHub → Settings → Secrets → Actions: `SITE_SSH_HOST` (VPS IP), `SITE_SSH_KEY` (private half
   of `~/.ssh/freeinf_deploy`), `SITE_ENV` (same contents as `site.env`).
3. Actions → **Deploy site (OVH)** → Run workflow. From here every push to `main` goes to both hosts.
4. Test before touching DNS: `ssh -L 3000:127.0.0.1:3000 ubuntu@<VPS>`, open http://localhost:3000.
5. Cutover: start `sudo bash site-host/go-live.sh` on the VPS **first**, then at Namecheap make `@` and
   `www` A records with the VPS IP (`www` is a CNAME today: delete it). The script sees the change,
   gets the certificate and turns HTTPS on, normally within a minute or two.
6. Check: login, Google sign-in, Discord linking, a Ko-fi test webhook, zone population still
   updating, a USL mix ingest.

Serverb's crons post to `https://www.freeinf.org`, so they follow DNS with no change.

## 2. Phase 2: the backend

### Set up

1. Preflight, done 2026-12-23: Postgres 15.8 (the new one is 17, the export works across both),
   169 MB, default extensions only, no cron jobs, no auth triggers, no functions that call out,
   8 storage policies, 10 realtime tables. Nothing needs moving by hand. `verify` also compares
   vault secrets, which the export leaves out. Re-run `backend/preflight.sql` if months pass.
2. Namecheap: add an A record `api` → VPS IP.
3. On the VPS:
   ```
   sudo bash site-host/backend/setup-backend.sh
   sudo certbot --nginx -d api.freeinf.org
   sudo nano /opt/supabase/.env
   ```
   | Setting | Value |
   |---|---|
   | `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | the current project's `sb_...` keys, so everything only needs a new URL |
   | `SMTP_*`, `SMTP_ADMIN_EMAIL` | the Amazon SES account the site already uses (587) |
   | `GOOGLE_ENABLED=true`, `GOOGLE_CLIENT_ID`, `GOOGLE_SECRET` | Supabase → Authentication → Providers → Google |
4. Google Cloud Console → the OAuth client → add the redirect URI
   `https://api.freeinf.org/auth/v1/callback`.
5. `cd /opt/supabase && sudo docker compose up -d && sudo docker compose ps`, then `free -m`.
   Go on only if at least 500 MB is still available.

### Rehearse (the live site is not affected)

Write `/root/freeinf-move.env` (the header of `move-data.sh` lists the three values), then run
`move-data.sh dump`, `restore`, `files`, `verify`. Point a local dev copy at `https://api.freeinf.org`
and click through login, squads, messages, avatars, an admin page.

### Cutover (pick a quiet hour, no league match)

Rehearsed 2026-12-23: the copy answers at https://api.freeinf.org and everything below up to step 2 has
been run end to end. About 5 minutes of copying plus 2 for the site; the site is read-only meanwhile.

1. **Freeze**: paste `backend/freeze-old.sql` into the old project's SQL editor. Pages keep loading, nothing
   new is saved, no restart. Sign-ups and avatar uploads are not covered: `verify` shows them as DIFFERENT.
2. **Copy**, on the VPS: `move-data.sh dump`, `reset`, `restore`, `files`, `verify`. It must say MATCH.
3. **Site**: `.env.ovh.next` (git-ignored, the current settings with the new URL) goes to
   `/etc/freeinf/site.env` and to the `SITE_ENV` secret. In the same commit replace the old address in
   `public/editors/assets/PlaygroundView-*.js` (every occurrence) and `next.config.ts`, then push.
4. **Zone server**: `backend/switch-zones.sh` with `check`, `apply`, `daemon`. No zone restarts by itself.
5. **No zone needs a restart.** Stats go through the site, CTF only reads kill phrases, and the USL map vote is
   retired (last used June 2026). Each running zone picks up the new address at its next normal restart. Phrases
   changed on the site show in a CTF zone after that. All of them must have restarted before the old project goes.
6. **Discord bot** (John), not urgent: needed again when the next CTF draft league starts, around March 2027.
   `SUPABASE_URL=https://api.freeinf.org`, same keys, restart the bot.
7. Check: email and Google sign-in, squads, messages, a picture upload, /admin/zones, a zone's stats.

Undo: `switch-zones.sh undo` + `daemon`, the old `.env.ovh` back in both places, revert the commit, paste
`backend/unfreeze-old.sql`. Anything saved since the switch stays behind in the new database.

| Who talks to Supabase | Where the URL is |
|---|---|
| Site | `NEXT_PUBLIC_SUPABASE_URL` in `site.env` **and** the `SITE_ENV` secret, then deploy |
| Web editors | compiled into `public/editors/assets/PlaygroundView-*.js`; also change it in infantry-cfs-studio |
| Zone daemon, USL, CTF, Test Zone - Molo | the 11 files listed in `backend/switch-zones.sh` |
| Discord bot | `SUPABASE_URL` on John's server |
| Desktop app | see below |

Afterwards, on the VPS: delete the rehearsal leftovers `/opt/supabase/volumes/db/data.old-*` (about 470 MB each)
and `/opt/supabase/volumes/storage.old-*`. The disk is only 38 GB.

### Desktop app (infantry-cfs-studio)

Installed copies check supabase.co for updates, and that address is compiled in. Before the old
project goes away:

1. Release a version that uses `https://api.freeinf.org` for the updater, the Rust host check and
   the TypeScript constants. Publish it to **both** places.
2. `latest.json` holds a full download link: regenerate it for the new address.
3. **Drop the old project to the Free plan instead of deleting it.** It costs nothing and older
   copies can still find that update. It fits: files are about 590 MB of the 1 GB allowance.

## 3. Stop paying

- [ ] Phase 1 held for a week → Vercel: remove the domains, then downgrade to Hobby or delete.
- [ ] Phase 2 held for two weeks → Supabase: downgrade to Free (needs the database under 500 MB).

## Day to day

| Task | On the VPS |
|---|---|
| Site logs / restart | `journalctl -u freeinf-site -f` / `sudo systemctl restart freeinf-site` |
| Roll back a deploy | `cd /srv/freeinf && ls -t releases`, `sudo ln -sfn releases/<sha> current`, restart |
| Backend status | `cd /opt/supabase && sudo docker compose ps`, `sudo docker stats --no-stream` |
| SQL editor | `sudo docker compose --profile studio up -d`, then on the PC `ssh -L 8000:127.0.0.1:8000 ubuntu@<VPS>` and open http://localhost:8000. Stop it after: `sudo docker compose stop studio meta` |
| Backups | `/var/backups/freeinf`, log in `/var/log/freeinf-backup.log`. Set `BACKUP_REMOTE` in `/etc/freeinf/backup.env` for an off-site copy |
| Restore a backup | `move-data.sh reset`, then `docker exec -i supabase-db pg_restore -U supabase_admin -d postgres --clean --if-exists < db-NN.dump` |

Security updates for Supabase are now ours to apply: check its self-hosted changelog monthly.
Run only one instance of the site, because some caches live in memory.
