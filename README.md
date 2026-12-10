<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/banner-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/media/banner-light.svg">
    <img alt="Brigarr — your whole media stack, one friendly app" src="docs/media/banner-dark.svg" width="100%">
  </picture>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-5b8cff"></a>
  <img alt="Version 1.1.0" src="https://img.shields.io/badge/version-1.1.0-7c6cf6">
  <img alt="Self-hosted" src="https://img.shields.io/badge/self--hosted-your%20own%20library-26307a">
  <img alt="Docker Compose" src="https://img.shields.io/badge/runs%20on-Docker%20Compose-1d2459">
</p>

Brigarr is a self-hosted manager for your **home media library**. It sits on top of **Sonarr, Radarr, Prowlarr,
SABnzbd and Jellyfin**, so you and your family never have to open them. It keeps your library sorted, checks every new
file before it's added, and gives your family one friendly site to browse the library, ask for a title and see what's
ready — on a phone or a laptop.

It doesn't replace your apps: they keep doing the work. Brigarr shows every change it wants to make first, backs the
app up, and only then makes it.

## What it does

**For you (the admin site)**
- **One library** across Sonarr and Radarr, sorted into Movies, Shows, Anime and Kids sections on every drive.
- **Show and movie pages** like Sonarr's and Radarr's: every season "20 of 20", each episode's file, what's downloading
  or held, monitor switches, Refresh & Scan, searches, Grab anyway for a release the app turned down, and the rest of
  Sonarr's header: rename, delete episode files, edit, delete a show, history (Sonarr is backed up first).
- **Requests** from your family: approve, decline, or let trusted people's requests through on their own.
- **New files checked before they're added**: the wrong language, a broken file or a sample never reaches the library;
  anything odd waits under *Held copies* for your yes.
- **Problems**: a nightly check finds duplicates, titles in the wrong place, missing files and Jellyfin mix-ups, with a
  fix you can preview.
- **Settings in one place**: indexers (through Prowlarr), Usenet providers (in SABnzbd), quality rules (TRaSH-based),
  Discord alerts with buttons, 17 color themes, an update center.

**For your guests (the guest site)**
- Sign in with their **Jellyfin** account; browse what's popular, search everything, see cast and trailers.
- **Request** a movie or show and follow it to "Ready to watch"; email when it's ready (optional).
- **On the server**: each title shows what's already there, season by season and episode by episode, and what's
  downloading. Read only: nothing a guest does changes Sonarr or Radarr.
- **Kid accounts** only ever see kid-safe titles. Invite links make new Jellyfin accounts.
- Works as an app on a phone ("Add to home screen").

## Screenshots

*All screenshots and clips use example data: a test install with test accounts and example titles. Posters,
backdrops and cast photos come from TMDB.*

| | |
|---|---|
| <img src="docs/media/admin-library.webp" alt="Admin library"> | <img src="docs/media/guest-home.webp" alt="Guest site home"> |
| *Admin: the library, sorted into sections* | *Guest site: what's popular, from TMDB* |
| <img src="docs/media/guest-title.webp" alt="A title page with Request"> | <img src="docs/media/admin-requests.webp" alt="Requests waiting for approval"> |
| *Guest site: a title page, one press to request* | *Admin: requests waiting for you* |
| <img src="docs/media/admin-themes.webp" alt="17 color themes"> | <img src="docs/media/guest-home-day.webp" alt="Guest site in the Day theme"> |
| *17 themes; each guest can pick their own* | *Brigarr Day* |

<p align="center">
  <img src="docs/media/phone-home.webp" alt="Guest site on a phone" width="260">
  <img src="docs/media/phone-title.webp" alt="A title on a phone" width="260">
</p>

### Setup in the browser

After the installer, a **ten-step setup wizard** does the rest: your owner account (with an optional authenticator
app), your apps, your Usenet provider and indexers, drives and folders, quality rules, the guest site — and a
**Review** step that shows every change before it's made.

| | |
|---|---|
| <img src="docs/media/clip-apps-test-all.webp" alt="Testing every app"> | <img src="docs/media/clip-guest-request.webp" alt="A guest requesting a movie"> |
| *Step 2: every app answers* | *A guest request* |

<p align="center"><img src="docs/media/clip-review-apply.webp" alt="Review and apply: backups first, then each change" width="100%"><br><em>Step 10: backups first, then each change, ticked off one by one</em></p>

## Your media, your responsibility

Brigarr organizes and checks media; it doesn't search for, host or provide any. It ships with no indexers, providers
or content, and it only works through the apps and services you set up yourself. Use it only with media you own or
have the right to use, and follow the laws where you live.

## Install

You need a Linux machine with **Docker** and **Docker Compose v2**, plus `python3` and `openssl`. Brigarr works
through **SABnzbd**, so you bring your own provider and indexers (see above). Torrent clients aren't supported yet.

```sh
git clone https://github.com/n0rthstar88/brigarr.git
cd brigarr/deploy/install

# Starting from nothing: Brigarr installs Sonarr, Radarr, Prowlarr, SABnzbd and Jellyfin too
sudo ./brigarr-install --bundle --drive /srv/media --downloads /srv/downloads

# Or, if you already run them
sudo ./brigarr-install --existing --drive /srv/media --downloads /srv/downloads
```

It prints a **one-time setup link**; open it and the wizard takes over. Everything else — more drives, a new setup
link, raising or lowering what Brigarr may change, uninstalling — is in [deploy/install/README.md](deploy/install/README.md).

> **Back up `/opt/brigarr/key/store.key`.** It opens Brigarr's encrypted settings; without it a restore stays locked.

| Address | What |
|---|---|
| `https://<your-server>:8790` | the admin site (you) |
| `https://<your-server>:8792` | the guest site (family and friends) |
| `http://<your-server>:8096` | Jellyfin, where everyone watches |

Brigarr makes its own certificate, so browsers warn the first time. Put it behind your own reverse proxy for a real
certificate and outside access.

## How it's built

A TypeScript monorepo: the **admin** (Fastify + React), the **guest** site, a small **helper** that is the only piece
allowed to move files on your drives (and only at the stage you allow), and an **updater** for the update center.
Settings live in an encrypted store (AES-256-GCM, key in a file you keep). Changes are planned as previews with a
fingerprint, applied in order after a backup of each app, and stop at the first problem.

```sh
npx pnpm@9.15.9 install
npm run check          # type check + 1,800+ tests
npm run test:install   # installer tests
```

## Contributing

Issues and pull requests are welcome. Contributions need the [Contributor License Agreement](CLA.md) — see
[CONTRIBUTING.md](CONTRIBUTING.md). Security problems: please see [SECURITY.md](SECURITY.md) instead of an issue.

## License

Brigarr is free software under the [GNU Affero General Public License v3.0](LICENSE). If you run a changed version for
other people over a network, you must offer them its source.

A **commercial license** (without the AGPL's obligations) is available on request: james@hufflabs.dev.

## Credits

<img src="https://www.themoviedb.org/assets/2/v4/logos/v2/blue_short-8e7b30f73a4020692ccca9c88bafe5dcb6f8a62a4c6bc55cd9ba82bb2cd95f6c.svg" alt="TMDB" width="110">

This product uses the TMDB API but is not endorsed or certified by TMDB. Posters, backdrops and cast photos in the
screenshots come from [TMDB](https://www.themoviedb.org/).

Brigarr works with [Sonarr](https://sonarr.tv), [Radarr](https://radarr.video), [Prowlarr](https://prowlarr.com),
[SABnzbd](https://sabnzbd.org) and [Jellyfin](https://jellyfin.org); quality rules follow
[TRaSH Guides](https://trash-guides.info). It isn't affiliated with any of them.
