"""Tests for brigarr-install and render.py (run: npm run test:install). Fake docker/openssl on PATH; temp folders only."""
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import render  # noqa: E402

FAKE_DOCKER = r"""#!/bin/sh
echo "docker $*" >> "$FAKE_LOG"
case "$*" in
  "network ls -q") echo "net1"; exit 0 ;;
  "network inspect net1 --format "*) echo "${FAKE_SUBNETS:-172.17.0.0/16}"; exit 0 ;;
  "compose version") [ -n "$NO_COMPOSE" ] && exit 1; echo "Docker Compose version v2.29.0"; exit 0 ;;
  *" pull"*) if [ -n "$PULL_FAILS" ] && [ ! -f "$FAKE_LOG.pulled" ]; then touch "$FAKE_LOG.pulled"; echo "toomanyrequests" >&2; exit 1; fi; exit 0 ;;
  *" up -d"*)
    if [ -n "$FAKE_APPS" ]; then
      for a in sonarr radarr prowlarr; do mkdir -p "$INSTALL_DIR/apps/$a"
        if [ -n "$SLOW_KEYS" ]; then echo "<Config></Config>" > "$INSTALL_DIR/apps/$a/config.xml"
          ( sleep 1; echo "<Config><ApiKey>${a}0123456789abcdef0123456789ab</ApiKey></Config>" > "$INSTALL_DIR/apps/$a/config.xml" ) &
        else echo "<Config><ApiKey>${a}0123456789abcdef0123456789ab</ApiKey></Config>" > "$INSTALL_DIR/apps/$a/config.xml"; fi
      done
      mkdir -p "$INSTALL_DIR/apps/sabnzbd"; printf '[misc]\napi_key = sab0123456789abcdef0123456789ab\n' > "$INSTALL_DIR/apps/sabnzbd/sabnzbd.ini"
    fi; exit 0 ;;
  *"ps --format json"*) echo '{"Service":"brigarr-admin","Health":"healthy","State":"running"}'; exit 0 ;;
  *"exec -T brigarr-admin node dist/server/setup-link.js"*) echo "/setup?code=ONE-TIME-CODE-xyz"; exit 0 ;;
  "run "*) cat >/dev/null 2>&1 || true; exit 0 ;;   # docker run -i … reads a script on stdin
  *) exit 0 ;;
esac
"""
FAKE_OPENSSL = r"""#!/bin/sh
echo "openssl $*" >> "$FAKE_LOG"
for a in "$@"; do case "$prev" in -keyout|-out) : > "$a" ;; esac; prev="$a"; done
case "$1" in x509) echo "FAKECERTPIN" ;; esac
exit 0
"""


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="brigarr-install-")
        self.bin = os.path.join(self.tmp, "bin")
        os.mkdir(self.bin)
        for name, body in (("docker", FAKE_DOCKER), ("openssl", FAKE_OPENSSL)):
            p = os.path.join(self.bin, name)
            with open(p, "w") as f:
                f.write(body)
            os.chmod(p, 0o755)
        self.dir = os.path.join(self.tmp, "brigarr")
        self.media = os.path.join(self.tmp, "media1")
        self.media2 = os.path.join(self.tmp, "media2")
        self.dl = os.path.join(self.tmp, "downloads")
        for d in (self.media, self.media2, self.dl):
            os.mkdir(d)
        self.log = os.path.join(self.tmp, "log")
        open(self.log, "w").close()

    def run_install(self, *args, env_extra=None):
        env = {"PATH": self.bin + ":" + os.environ["PATH"], "FAKE_LOG": self.log, "INSTALL_DIR": self.dir, "BRIGARR_HOST_IP": "192.0.2.5",
               "BRIGARR_SKIP_ROOT_CHECK": "1", "HOME": self.tmp}
        env.update(env_extra or {})
        return subprocess.run(["bash", os.path.join(HERE, "brigarr-install"), *args], env=env, capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL)

    def fresh(self, mode="--bundle", extra=()):
        return self.run_install("--dir", self.dir, mode, "--drive", self.media, "--drive", self.media2, "--downloads", self.dl,
                                "--uid", str(os.getuid()), "--tz", "Etc/UTC", "--yes", *extra, env_extra={"FAKE_APPS": "1"})

    def read(self, rel):
        with open(os.path.join(self.dir, rel)) as f:
            return f.read()


class TestRender(unittest.TestCase):
    def opts(self, bundle):
        return {"dir": "/opt/brigarr", "bundle": bundle, "drives": ["/srv/m1", "/srv/m2"], "downloads": "/srv/dl", "uid": 1000,
                "image_prefix": "ghcr.io/example/brigarr-", "version": "0.16.0", "stage_all": False}

    def test_bundle_has_the_five_apps_and_only_jellyfin_is_published(self):
        # People watch on Jellyfin, so it answers on the network; Brigarr manages the other four, which stay inside.
        c = render.compose(self.opts(True))
        block = lambda name: c.split(f"\n  {name}:\n")[1].split("\n\n")[0]  # noqa: E731
        for app in ("sonarr", "radarr", "prowlarr", "sabnzbd"):
            self.assertNotIn("ports:", block(app))
        self.assertIn('    ports: ["8096:8096"]', block("jellyfin"))
        self.assertIn('ports: ["8790:8790"]', c)

    def test_bundled_jellyfin_is_reachable_from_the_guest_site_only(self):
        # The guest signs people in through Jellyfin at http://jellyfin:8096; the guest isn't on "default", so the bundled
        # Jellyfin joins the guest's network too. No other bundled app does (the guest must not reach Sonarr, SABnzbd ...).
        c = render.compose(self.opts(True))
        block = lambda name: c.split(f"\n  {name}:\n")[1].split("\n\n")[0]  # noqa: E731
        self.assertIn("    networks: [default, guest-net]", block("jellyfin"))
        for app in ("sonarr", "radarr", "prowlarr", "sabnzbd"):
            self.assertNotIn("guest-net", block(app))

    def test_guest_and_helper_get_only_their_own_secret_files(self):
        # Review I5: the guest faces the internet; the whole folder holds the admin's session key and every app key.
        c = render.compose(self.opts(True))
        block = lambda name: c.split(f"\n  {name}:\n")[1].split("\n\n")[0]  # noqa: E731
        self.assertIn("      - /opt/brigarr/secrets:/run/brigarr/secrets:ro", block("brigarr-admin"))
        for svc, files in (("brigarr-guest", ["guest_api_token", "guest_session_key"]), ("brigarr-helper", ["helper_token"])):
            b = block(svc)
            self.assertNotIn("/opt/brigarr/secrets:/run/brigarr/secrets", b)
            mounted = re.findall(r"/opt/brigarr/secrets/(\w+):/run/brigarr/secrets/(\w+):ro", b)
            self.assertEqual(sorted(a for a, _ in mounted), files, svc)
            self.assertTrue(all(a == z for a, z in mounted))

    def test_project_name_can_be_changed(self):
        o = self.opts(False)
        self.assertIn("\nname: brigarr\n", render.compose(o))
        o["project"] = "brigarr-fresh"
        self.assertIn("\nname: brigarr-fresh\n", render.compose(o))

    def test_existing_has_only_brigarr(self):
        c = render.compose(self.opts(False))
        self.assertNotIn("\n  sonarr:\n", c)
        self.assertIn("\n  brigarr-admin:\n", c)

    def test_every_container_sees_each_drive_at_the_same_path(self):
        c = render.compose(self.opts(True))
        for svc in ("sonarr", "radarr", "jellyfin", "brigarr-admin", "brigarr-helper"):
            block = c.split(f"\n  {svc}:\n")[1].split("\n\n")[0]
            self.assertIn("/srv/m1:/data", block, svc)
            self.assertIn("/srv/m2:/data2", block, svc)

    def test_stage_all_makes_the_helper_write_and_turns_dry_run_off(self):
        o = self.opts(True)
        base = render.compose(o)
        self.assertIn('HELPER_DRY_RUN: "1"', base)
        self.assertIn("/srv/m1:/data:ro", base.split("\n  brigarr-helper:\n")[1].split("\n\n")[0])
        o["stage_all"] = True
        allc = render.compose(o)
        helper = allc.split("\n  brigarr-helper:\n")[1].split("\n\n")[0]
        self.assertIn('HELPER_DRY_RUN: "0"', helper)
        self.assertIn("/srv/m1:/data\n", helper + "\n")

    def test_env_has_no_keys(self):
        e = render.env_file({"bundle": True, "tz": "Etc/UTC", "ceiling": "all", "host_ip": "192.0.2.5"})
        self.assertIn("STAGE_CEILING=all", e)
        self.assertIn("BRIGARR_INSTALL=bundled", e)
        self.assertNotRegex(e, r"(?i)key|token|password|secret")

    def test_app_keys_from_their_config_files(self):
        self.assertEqual(render.xml_api_key("<Config><Port>8989</Port><ApiKey>abc123def456</ApiKey></Config>"), "abc123def456")
        self.assertIsNone(render.xml_api_key("<Config></Config>"))
        self.assertEqual(render.ini_api_key("[misc]\nport = 8080\napi_key = sabkey99\n"), "sabkey99")


class TestScript(Base):
    def test_refuses_without_docker_compose_v2(self):
        r = self.run_install("--dir", self.dir, "--bundle", "--drive", self.media, "--downloads", self.dl, "--yes", env_extra={"NO_COMPOSE": "1"})
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("Docker Compose v2", r.stderr)

    def test_bundle_install(self):
        r = self.fresh()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        c = self.read("compose.yml")
        self.assertIn("\n  sonarr:\n", c)
        self.assertIn("BRIGARR_INSTALL=bundled", self.read(".env"))
        self.assertIn("STAGE_CEILING=all", self.read(".env"))
        self.assertIn("https://192.0.2.5:8790/setup?code=ONE-TIME-CODE-xyz", r.stdout)
        self.assertIn("back it up", r.stdout)

    def test_bundled_app_keys_are_copied_into_secrets(self):
        self.fresh()
        self.assertEqual(self.read("secrets/sonarr_api_key").strip(), "sonarr0123456789abcdef0123456789ab")
        self.assertEqual(self.read("secrets/sabnzbd_api_key").strip(), "sab0123456789abcdef0123456789ab")

    def test_bundled_app_keys_belong_to_the_media_user_when_run_as_root(self):
        # Task 13 clean run: the keys were written by root (mode 600) after the secrets folder was handed over, so
        # Brigarr (the media user) couldn't read them and asked for each app's key.
        for name, body in (("id", '#!/bin/sh\n[ "$1" = "-u" ] && { echo 0; exit 0; }\nexec /usr/bin/id "$@"\n'),
                           ("chown", '#!/bin/sh\necho "chown $*" >> "$FAKE_LOG"\n')):
            path = os.path.join(self.bin, name)
            with open(path, "w") as f:
                f.write(body)
            os.chmod(path, 0o755)
        r = self.fresh()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        log = open(self.log).read().splitlines()
        uid = os.getuid()
        last_up = max(i for i, line in enumerate(log) if " up -d" in line)
        owned = [line for line in log[last_up:] if line.startswith(f"chown {uid}:{uid}") and "sonarr_api_key" in line and "sabnzbd_api_key" in line]
        self.assertTrue(owned, "\n".join(log[last_up:]))

    def test_an_app_key_written_a_moment_later_is_waited_for(self):
        # Review minor: config.xml can exist before the app has written its <ApiKey> on a first start.
        r = self.run_install("--dir", self.dir, "--bundle", "--drive", self.media, "--downloads", self.dl, "--uid", str(os.getuid()),
                             "--tz", "Etc/UTC", "--yes", env_extra={"FAKE_APPS": "1", "SLOW_KEYS": "1", "BRIGARR_KEY_WAIT": "0.2"})
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(self.read("secrets/sonarr_api_key").strip(), "sonarr0123456789abcdef0123456789ab")

    def test_existing_install_has_only_brigarr_and_ceiling_moves(self):
        r = self.fresh("--existing")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertNotIn("\n  sonarr:\n", self.read("compose.yml"))
        self.assertIn("STAGE_CEILING=moves", self.read(".env"))
        self.assertIn("BRIGARR_INSTALL=existing", self.read(".env"))

    def test_makes_the_six_section_folders_per_drive(self):
        self.fresh()
        for m in (self.media, self.media2):
            for sec in ("Movies/Movies", "Shows/Shows", "Anime Movies", "Anime Shows", "Kids/Movies", "Kids/Shows"):
                self.assertTrue(os.path.isdir(os.path.join(m, "Media-Server", sec)), f"{m} {sec}")
                # Clean run: Jellyfin skips an empty library folder when it scans, and then never sees the first import
                # in it. A hidden placeholder keeps each one from being empty (Jellyfin and the arrs ignore dotfiles).
                self.assertTrue(os.path.isfile(os.path.join(m, "Media-Server", sec, ".brigarr-library")), f"{m} {sec}")
        for sub in ("complete", "incomplete", "held"):
            self.assertTrue(os.path.isdir(os.path.join(self.dl, sub)))

    def test_secrets_are_mode_600_and_never_printed(self):
        r = self.fresh()
        sdir = os.path.join(self.dir, "secrets")
        names = os.listdir(sdir)
        self.assertIn("session_key", names)
        self.assertIn("guest_api_token", names)
        for n in names:
            p = os.path.join(sdir, n)
            self.assertEqual(stat.S_IMODE(os.stat(p).st_mode), 0o600, n)
            with open(p) as f:
                v = f.read().strip()
            if len(v) >= 12:
                self.assertNotIn(v, r.stdout + r.stderr, n)
        key = os.path.join(self.dir, "key", "store.key")
        self.assertEqual(stat.S_IMODE(os.stat(key).st_mode), 0o600)
        self.assertEqual(os.path.getsize(key), 32)

    def test_rerunning_keeps_existing_secrets(self):
        self.fresh()
        before = self.read("secrets/session_key")
        k = open(os.path.join(self.dir, "key", "store.key"), "rb").read()
        self.fresh()
        self.assertEqual(self.read("secrets/session_key"), before)
        self.assertEqual(open(os.path.join(self.dir, "key", "store.key"), "rb").read(), k)

    def test_stage_moves_then_all(self):
        self.fresh("--existing")
        r = self.run_install("--dir", self.dir, "--stage", "all", "--yes")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("STAGE_CEILING=all", self.read(".env"))
        self.assertIn('HELPER_DRY_RUN: "0"', self.read("compose.yml"))
        r = self.run_install("--dir", self.dir, "--stage", "moves", "--yes")
        self.assertIn("STAGE_CEILING=moves", self.read(".env"))
        self.assertIn('HELPER_DRY_RUN: "1"', self.read("compose.yml"))

    def test_setup_link_prints_only_the_link(self):
        self.fresh()
        r = self.run_install("--dir", self.dir, "--setup-link")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.strip(), "https://192.0.2.5:8790/setup?code=ONE-TIME-CODE-xyz")

    def test_uninstall_keeps_media_and_keeps_config_without_purge(self):
        self.fresh()
        r = self.run_install("--dir", self.dir, "--uninstall", "--yes")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue(os.path.isdir(os.path.join(self.media, "Media-Server")))
        self.assertTrue(os.path.exists(os.path.join(self.dir, "key", "store.key")))
        self.assertIn("compose", open(self.log).read())
        self.assertIn("down", open(self.log).read())

    def test_project_name_reaches_compose(self):
        r = self.fresh(extra=("--project", "brigarr-fresh"))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("\nname: brigarr-fresh\n", self.read("compose.yml"))
        self.assertIn("-p brigarr-fresh", open(self.log).read())

    def test_the_guest_network_gets_a_free_subnet(self):
        r = self.fresh(extra=())
        self.assertIn("172.30.93.0/24", self.read("compose.yml"))
        os.remove(os.path.join(self.dir, "install.json"))
        r = self.run_install("--dir", self.dir, "--bundle", "--drive", self.media, "--downloads", self.dl, "--uid", str(os.getuid()), "--tz", "Etc/UTC", "--yes",
                             env_extra={"FAKE_APPS": "1", "FAKE_SUBNETS": "172.17.0.0/16 172.30.93.0/24 172.30.94.0/24"})
        self.assertEqual(r.returncode, 0, r.stderr)
        c = self.read("compose.yml")
        self.assertIn("GUEST_ADMIN_CIDR: 172.30.95.0/24", c)
        self.assertIn("subnet: 172.30.95.0/24", c)

    def test_a_failed_image_pull_is_retried(self):
        r = self.run_install("--dir", self.dir, "--bundle", "--drive", self.media, "--downloads", self.dl, "--uid", str(os.getuid()), "--tz", "Etc/UTC", "--yes",
                             env_extra={"FAKE_APPS": "1", "PULL_FAILS": "1", "BRIGARR_PULL_WAIT": "0"})
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("trying again", r.stdout)
        self.assertEqual(open(self.log).read().count(" pull"), 2)

    def test_bundled_images_come_from_ghcr(self):
        o = {"dir": "/opt/b", "bundle": True, "drives": ["/m"], "downloads": "/d", "uid": 1000, "image_prefix": "x-", "version": "1"}
        c = render.compose(o)
        self.assertNotIn("lscr.io", c)
        self.assertNotIn(":latest", c)  # pinned to the versions the Task 13 run proved; the update center moves them on
        for app, tag in (("sonarr", "4.0.20.3014-ls7"), ("radarr", "7.0.3.10918-ls328"), ("prowlarr", "3.1.0.5799-ls170"),
                         ("sabnzbd", "5.1.3-ls283"), ("jellyfin", "12.4ubu2604-ls61")):
            self.assertIn(f"image: ghcr.io/linuxserver/{app}:{tag}", c)

    def test_image_command_names_the_pinned_image(self):
        # brigarr-install edits SABnzbd's settings with the same image the stack runs, not a different "latest".
        r = subprocess.run([sys.executable, "-I", os.path.join(HERE, "render.py"), "image", "sabnzbd"], capture_output=True, text=True)
        self.assertEqual(r.stdout, "ghcr.io/linuxserver/sabnzbd:5.1.3-ls283")

    def test_refuses_a_drive_that_is_not_a_folder(self):
        r = self.run_install("--dir", self.dir, "--bundle", "--drive", os.path.join(self.tmp, "nope"), "--downloads", self.dl, "--yes")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("is not a folder", r.stderr)


class TestPublicFiles(unittest.TestCase):
    def test_no_private_addresses_or_names(self):
        for name in os.listdir(HERE):
            p = os.path.join(HERE, name)
            if not os.path.isfile(p) or name.startswith("test_") or name.endswith(".pyc"):
                continue
            with open(p, errors="replace") as f:
                text = f.read()
            # Built from pieces so the public-copy scrub (tools/make_public.py) can't rewrite the pattern itself.
            private = "|".join(["192" + r"\.168\.", "huff" + "labs", "Huff" + "(Media|SixTB|Overflow)"])
            self.assertIsNone(re.search(private, text, re.I), name)


if __name__ == "__main__":
    unittest.main()
