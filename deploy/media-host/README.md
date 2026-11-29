# brigarr-updater on the media host (the apps host)

The only Brigarr piece on the media server. It updates one app at a time (backup → new image → health check → roll back if
needed) and answers only Brigarr's admin. Spec: `docs/design/specs/2026-11-26-phase-7a-update-center-design.md`.

## Install (dry run)

1. Folders: `install -d -m 700 /opt/brigarr-updater/{secrets,tls,backups,src}`.
2. Token (never printed): `openssl rand -hex 32 > /opt/brigarr-updater/secrets/updater_token; chmod 600 …`. The same value goes to
   the admin host as `secrets/updater_token`.
3. Certificate for the LAN address (the admin trusts exactly this file, `UPDATER_CA_FILE`):
   `openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj /CN=brigarr-updater -addext subjectAltName=IP:192.0.2.55 -keyout /opt/brigarr-updater/tls/key.pem -out /opt/brigarr-updater/tls/cert.pem`.
   Copy `cert.pem` (not secret) to the admin host.
4. Image: `git archive` of the repo into `/opt/brigarr-updater/src`, then `docker build -t brigarr-updater:<version> -f apps/updater/Dockerfile .`.
5. `docker compose -f deploy/media-host/updater-compose.yml up -d` (from `src`). `UPDATER_DRY_RUN` defaults to 1.
6. Check: `curl -sk https://192.0.2.55:8794/v1/health` from the admin host → `{"ok":true,…,"dryRun":true}`; from any other host the
   connection is closed.

## Going live

Only after James has looked at the dry-run reports: `echo UPDATER_DRY_RUN=0 > deploy/media-host/.env` (on 103, not in git), then
`docker compose -f deploy/media-host/updater-compose.yml up -d`. The `.env` keeps it live on later `up -d`; without it the updater
falls back to dry run. First real update: Bazarr.

Proxmox firewall on 103 (policy_in DROP) needs, at the top of `[RULES]` in `/etc/pve/firewall/103.fw`:
`IN ACCEPT -source 192.0.2.216 -p tcp -dport 8794` (only the admin host). Added 2026-11-26 with James's OK (backup
`/root/103.fw.bak-2026-11-26` on the Proxmox host).

Live 2026-11-26: Bazarr 1.6.2 rebuild (ls370 → ls374) updated in 32 s, healthy after 20 s; backup 39 MB; the other 8 apps untouched.

## What it touches

Docker socket; Portainer's compose file read-only; each covered app's config folder (restore on roll back);
`/opt/brigarr-updater/backups` (last 3 backups per app, plus `jobs.json`). Never `compose up` without a service, never `down`.
Roll-back images are tagged `brigarr-rollback/<service>:<date>`.
