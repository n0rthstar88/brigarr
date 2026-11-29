# Installing Brigarr

You need a Linux machine with Docker and Docker Compose v2, `python3` and `openssl`. Brigarr is for **Usenet**: you need
a Usenet provider and at least one indexer (about $5–15 a month together). Torrents aren't supported yet.

## Starting from nothing (Brigarr installs the apps too)

```sh
sudo ./brigarr-install --bundle --drive /srv/media --downloads /srv/downloads
```

This also runs Sonarr, Radarr, Prowlarr, SABnzbd and Jellyfin on a private network, wires them together, and prints a
**one-time setup link**. Open it, and the wizard asks for the rest: your owner account, your Usenet provider, your
indexers, and the guest site.

## You already run Sonarr, Radarr, SABnzbd and Jellyfin

```sh
sudo ./brigarr-install --existing --drive /srv/media --downloads /srv/downloads
```

Every app must see your media at the same place: `/data` for the first drive, `/data2` for the second… with the media
under `Media-Server`. The wizard checks each app and shows the exact line to add if one doesn't. Brigarr changes nothing
in your apps until you've seen every change in the Review step; it starts by only reading them.

## Later

| Command | What it does |
|---|---|
| `brigarr-install --setup-link` | a new one-time setup link |
| `brigarr-install --stage all` | lets Brigarr hold and import downloads and fix problems (existing installs start at `moves`) |
| `brigarr-install --add-drive /srv/media2` | another media drive |
| `brigarr-install --repair` | rewrite `compose.yml` and start again |
| `brigarr-install --uninstall [--purge]` | stop Brigarr; your media stays |
| `brigarr-install --apps-host` | what to do on the machine your SABnzbd runs on (existing installs) |

**Back up `key/store.key`** (in the install folder, `/opt/brigarr` by default). It opens Brigarr's stored settings; a
restore without it leaves Brigarr locked.
