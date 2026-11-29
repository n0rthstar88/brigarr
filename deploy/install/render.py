#!/usr/bin/env python3
"""Writes Brigarr's compose.yml and .env for brigarr-install (standard library only).

Every container sees the media at the same paths (/data, /data2, ...) and the downloads at /downloads, so nothing has to
translate paths. Stage "all" is the only time the helper may write to the media and Brigarr may write to the downloads.
"""
import json
import re
import sys

BUNDLED = {
    # Same as a typical *arr stack: linuxserver.io images, straight from ghcr.io (lscr.io only redirects there). Pinned to
    # the versions the Task 13 fresh-install run proved together; the update center moves them on from there.
    "sonarr": {"image": "ghcr.io/linuxserver/sonarr:4.0.20.3014-ls7", "media": "rw", "downloads": True},
    "radarr": {"image": "ghcr.io/linuxserver/radarr:7.0.3.10918-ls328", "media": "rw", "downloads": True},
    "prowlarr": {"image": "ghcr.io/linuxserver/prowlarr:3.1.0.5799-ls170", "media": None, "downloads": False},
    "sabnzbd": {"image": "ghcr.io/linuxserver/sabnzbd:5.1.3-ls283", "media": None, "downloads": True},
    # Jellyfin is the one app people use directly (watching), so it alone answers on the network. It also joins guest-net:
    # the guest site signs people in and reads the library through it.
    "jellyfin": {"image": "ghcr.io/linuxserver/jellyfin:12.4ubu2604-ls61", "media": "ro", "downloads": False,
                 "networks": ["default", "guest-net"], "ports": ["8096:8096"]},
}
SECTIONS = ["Movies/Movies", "Shows/Shows", "Anime Movies", "Anime Shows", "Kids/Movies", "Kids/Shows"]  # = SECTION_FOLDERS in packages/contracts


def drive_name(i):
    return "data" if i == 0 else f"data{i + 1}"


def media_lines(drives, mode):
    suffix = "" if mode == "rw" else ":ro"
    return [f"      - {path}:/{drive_name(i)}{suffix}" for i, path in enumerate(drives)]


def harden(uid):
    return [f'    user: "{uid}:{uid}"', "    read_only: true", "    tmpfs: [/tmp]", "    cap_drop: [ALL]", '    security_opt: ["no-new-privileges:true"]']


def compose(o):
    d, uid, drives, dl = o["dir"], o["uid"], o["drives"], o["downloads"]
    img = lambda name: f'{o["image_prefix"]}{name}:{o["version"]}'  # noqa: E731
    all_stage = o.get("stage_all", False)
    names = [drive_name(i) for i in range(len(drives))]
    out = [
        "# Written by brigarr-install. Re-run brigarr-install to change it (hand edits are replaced).",
        f"name: {o.get('project', 'brigarr')}",
        "",
        "services:",
    ]
    blocks = []
    if o["bundle"]:
        for app, spec in BUNDLED.items():
            b = [f"  {app}:", f"    image: {spec['image']}", "    environment:", f'      PUID: "{uid}"', f'      PGID: "{uid}"', "      TZ: ${TZ}",
                 "    volumes:", f"      - {d}/apps/{app}:/config"]
            if spec["media"]:
                b += media_lines(drives, spec["media"])
            if spec["downloads"]:
                b.append(f"      - {dl}:/downloads")
            if spec.get("ports"):
                b.append("    ports: [" + ", ".join(f'"{p}"' for p in spec["ports"]) + "]")
            if spec.get("networks"):
                b.append(f"    networks: [{', '.join(spec['networks'])}]")
            b += ["    restart: unless-stopped"]
            blocks.append("\n".join(b))
    secrets = f"      - {d}/secrets:/run/brigarr/secrets:ro"
    # Review I5: the guest (internet-facing) and the helper get only their own files, never the whole folder.
    only = lambda *names: [f"      - {d}/secrets/{n}:/run/brigarr/secrets/{n}:ro" for n in names]  # noqa: E731
    admin = [
        "  brigarr-admin:", f"    image: {img('admin')}", *harden(uid),
        "    environment:",
        "      BRIGARR_INSTALL: ${BRIGARR_INSTALL}", "      STAGE_CEILING: ${STAGE_CEILING}", "      TZ: ${TZ}",
        "      ADMIN_URL: https://${BRIGARR_HOST_IP}:8790",
        "      STORE_KEY_FILE: /run/brigarr-key/store.key",
        "      SESSION_KEY_FILE: /run/brigarr/secrets/session_key",
        "      HTTPS_CERT_FILE: /tls/cert.pem", "      HTTPS_KEY_FILE: /tls/key.pem",
        "      HELPER_URL: http://brigarr-helper:8791", "      HELPER_TOKEN_FILE: /run/brigarr/secrets/helper_token",
        "      GUEST_API_TOKEN_FILE: /run/brigarr/secrets/guest_api_token", '      INTERNAL_PORT: "8793"',
        f"      GUEST_ADMIN_CIDR: {o.get('guest_net', '172.30.93.0/24')}",
        "      SAB_COMPLETE_ROOTS: /downloads/complete", "      SAB_HELD_ROOTS: /downloads/held",
        *(["      HOOK_TOKEN_FILE: /run/brigarr/secrets/hook_token"] if all_stage else []),
        "    volumes:", f"      - {d}/admin-config:/config", f"      - {d}/tls:/tls:ro", f"      - {d}/key:/run/brigarr-key:ro", secrets,
        *media_lines(drives, "ro"),
        f"      - {dl}:/downloads" + ("" if all_stage else ":ro"),
        '    ports: ["8790:8790"]', "    networks: [default, helper-internal, guest-admin]", "    depends_on: [brigarr-helper]", "    restart: unless-stopped",
    ]
    helper = [
        "  brigarr-helper:", f"    image: {img('helper')}", f'    user: "{uid}:{uid}"', "    read_only: true", "    cap_drop: [ALL]", '    security_opt: ["no-new-privileges:true"]',
        "    environment:", "      HELPER_TOKEN_FILE: /run/brigarr/secrets/helper_token",
        "      HELPER_ROOTS: " + ",".join(f"/{n}/Media-Server" for n in names),
        f'      HELPER_DRY_RUN: "{"0" if all_stage else "1"}"',
        "    volumes:", *only("helper_token"), *media_lines(drives, "rw" if all_stage else "ro"), f"      - {d}/helper-backups:/backups",
        "    networks: [helper-internal]", "    restart: unless-stopped",
    ]
    guest = [
        "  brigarr-guest:", f"    image: {img('guest')}", *harden(uid),
        "    environment:", "      ADMIN_API_URL: http://brigarr-admin:8793", "      GUEST_API_TOKEN_FILE: /run/brigarr/secrets/guest_api_token",
        "      GUEST_SESSION_KEY_FILE: /run/brigarr/secrets/guest_session_key", "      HTTPS_CERT_FILE: /tls/cert.pem", "      HTTPS_KEY_FILE: /tls/key.pem", "      TZ: ${TZ}",
        "    volumes:", f"      - {d}/guest-config:/config", f"      - {d}/tls:/tls:ro", *only("guest_api_token", "guest_session_key"),
        '    ports: ["8792:8792"]', "    networks: [guest-net, guest-admin]", "    restart: unless-stopped",
    ]
    blocks += ["\n".join(admin), "\n".join(helper), "\n".join(guest)]
    nets = "\n".join([
        "networks:",
        "  helper-internal:   # admin <-> helper only", "    internal: true",
        "  guest-net:         # the guest site alone (outbound: TMDB, Jellyfin, email)",
        "  guest-admin:       # guest -> admin internal API only", "    internal: true",
        "    ipam:", f"      config: [{{ subnet: {o.get('guest_net', '172.30.93.0/24')} }}]",
    ])
    return "\n".join(out) + "\n" + "\n\n".join(blocks) + "\n\n" + nets + "\n"


def env_file(o):
    return "\n".join([
        "# Written by brigarr-install. Credentials live in their own folder (mode 600), never here.",
        f"BRIGARR_INSTALL={'bundled' if o['bundle'] else 'existing'}",
        f"STAGE_CEILING={o['ceiling']}",
        f"TZ={o['tz']}",
        f"BRIGARR_HOST_IP={o['host_ip']}",
    ]) + "\n"


def xml_api_key(text):
    m = re.search(r"<ApiKey>([^<]+)</ApiKey>", text)
    return m.group(1).strip() if m else None


def ini_api_key(text):
    m = re.search(r"^api_key\s*=\s*(\S+)\s*$", text, re.M)
    return m.group(1) if m else None


def main(argv):
    cmd = argv[1]
    if cmd == "compose":
        sys.stdout.write(compose(json.loads(argv[2])))
    elif cmd == "env":
        sys.stdout.write(env_file(json.loads(argv[2])))
    elif cmd == "xml-key":
        k = xml_api_key(open(argv[2]).read())
        if not k:
            return 1
        sys.stdout.write(k)
    elif cmd == "ini-key":
        k = ini_api_key(open(argv[2]).read())
        if not k:
            return 1
        sys.stdout.write(k)
    elif cmd == "image":
        sys.stdout.write(BUNDLED[argv[2]]["image"])
    elif cmd == "sections":
        sys.stdout.write("\n".join(SECTIONS) + "\n")
    else:
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
