# Contributing to Brigarr

Thanks for helping. A few things keep Brigarr safe for the people who run it on their own media:

- **Read [CLA.md](CLA.md)** and agree to it in your first pull request (one line, shown there).
- **Tests first.** Every change comes with a test that fails without it. Run `npm run check` (type check and the whole
  suite) and, for the installer, `npm run test:install`. Use Node 22 and `npx pnpm@9.15.9 install`.
- **Never change a user's apps without a preview.** Anything that writes to Sonarr, Radarr, Prowlarr, SABnzbd or
  Jellyfin goes through a planned change that is shown first, backs the app up, and checks its fingerprint.
- **No secrets anywhere** — not in code, tests, logs or answers. Tests use made-up keys and the documentation address
  ranges (`192.0.2.x`, `198.51.100.x`).
- **Plain words in the interface.** Short sentences; say what will happen.

Bug reports are welcome as issues: what you did, what you expected, and what happened (logs without keys, please).
