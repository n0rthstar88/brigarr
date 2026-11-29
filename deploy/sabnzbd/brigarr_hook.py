#!/usr/bin/env python3
"""Brigarr's SABnzbd post-processing script (stdlib only).

Set as the script for the `movies`, `shows` and `manual` categories. SABnzbd runs it after unpacking, before it
reports the job finished, so Sonarr/Radarr can't import until it exits. It asks Brigarr to check the job:

- Brigarr answers `pass`: nothing changes, the app imports as usual.
- Brigarr answers `held`: Brigarr has already moved the job folder into held/<nzo_id>/.
- Anything else (Brigarr unreachable, certificate pin mismatch, error answer, timeout, bad answer): this script moves
  the job folder into held/<nzo_id>/ itself and leaves `.brigarr-unchecked.json` in it. Nothing unchecked is imported.

It exits 0 after any pass/held outcome, so SABnzbd never marks a checked job failed (that would make the apps
blocklist and re-search). It exits 1 only when it could not get an unchecked job out of the app's reach (not into
held/, not renamed in place) or got no job folder; SABnzbd must run with script_can_fail = 1 so that fails the job
instead of letting the app import it.

Environment (from SABnzbd's environment; SABnzbd adds SAB_NZO_ID, SAB_COMPLETE_DIR, ...):
  BRIGARR_HOOK_URL         https://<brigarr-admin>:<port>/api/hook/sab
  BRIGARR_HOOK_TOKEN_FILE  file holding the hook token (never printed)
  BRIGARR_CERT_SHA256      SHA-256 (hex) of Brigarr's DER certificate; checked before anything is sent
  BRIGARR_HOOK_TIMEOUT     seconds to wait for the answer (default 120)
  BRIGARR_HELD_DIR         optional: the held folder; default: the `held` folder next to the `complete` folder above
                           the job (…/SABNZBD/complete/<cat>/<job> -> …/SABNZBD/held), which is on the same drive.

Settings file (phase 8b): when BRIGARR_HOOK_URL is not in the environment (the real SABnzbd), the first four settings
are read from `brigarr_hook.conf` next to this script: KEY=VALUE lines, `#` comments, blank lines. A setting in the
environment wins over the file. A missing or unreadable file, or a bad line, means the check can't run: the job is held
unchecked, as for any other failure here.
"""
import hashlib
import hmac
import http.client
import json
import os
import re
import ssl
import sys
import time
from urllib.parse import urlsplit

NZO_ID = re.compile(r'\A[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z')
PIN = re.compile(r'\A[0-9a-f]{64}\Z')
MARKER = '.brigarr-unchecked.json'
MAX_ANSWER = 64 * 1024


class NotChecked(Exception):
    """The check didn't run or its answer can't be trusted; the message is safe to print (no token)."""


SETTINGS = ('BRIGARR_HOOK_URL', 'BRIGARR_HOOK_TOKEN_FILE', 'BRIGARR_CERT_SHA256', 'BRIGARR_HOOK_TIMEOUT')
CONF_NAME = 'brigarr_hook.conf'


def settings(env, folder=None):
    """The environment, filled in from brigarr_hook.conf when BRIGARR_HOOK_URL isn't set there. Raises NotChecked."""
    if env.get('BRIGARR_HOOK_URL'):
        return env
    path = os.path.join(folder or os.path.dirname(os.path.abspath(__file__)), CONF_NAME)
    try:
        with open(path, encoding='utf-8') as f:
            lines = f.read().splitlines()
    except OSError:
        raise NotChecked('no BRIGARR_HOOK_URL and %s could not be read' % CONF_NAME) from None
    found = {}
    for n, line in enumerate(lines, 1):
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        key, sep, value = line.partition('=')
        key = key.strip()
        if not sep or key not in SETTINGS:
            raise NotChecked('%s has a bad line %d' % (CONF_NAME, n))
        found[key] = value.strip()
    merged = dict(found)
    merged.update({k: v for k, v in env.items() if v != '' or k not in found})
    return merged


def say(line):
    # SABnzbd shows the last printed line in its history.
    print('Brigarr: ' + line.replace('\n', ' '), flush=True)


def read_token(path):
    if not path:
        raise NotChecked('no hook token file set')
    try:
        with open(path, encoding='utf-8') as f:
            token = f.read().strip()
    except OSError:
        raise NotChecked('hook token file could not be read') from None
    if not token or any(c.isspace() for c in token):
        raise NotChecked('hook token file is empty or malformed')
    return token


def ask_brigarr(env, payload):
    """POST the job to Brigarr. Returns (decision, reason). Raises NotChecked on anything but a clean answer."""
    url = urlsplit(env.get('BRIGARR_HOOK_URL', ''))
    if url.scheme != 'https' or not url.hostname:
        raise NotChecked('BRIGARR_HOOK_URL must be an https URL')
    pin = env.get('BRIGARR_CERT_SHA256', '').replace(':', '').strip().lower()
    if not PIN.match(pin):
        raise NotChecked('BRIGARR_CERT_SHA256 is not a SHA-256 hex digest')
    try:
        timeout = float(env.get('BRIGARR_HOOK_TIMEOUT') or 120)
    except ValueError:
        timeout = 120.0
    if not timeout > 0:
        timeout = 120.0
    token = read_token(env.get('BRIGARR_HOOK_TOKEN_FILE'))

    # The certificate is checked by its pin, not by a CA, so verification is off and the pin is compared by hand
    # right after the handshake, before a single byte of the request is written.
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    deadline = time.monotonic() + timeout
    conn = http.client.HTTPSConnection(url.hostname, url.port or 443, timeout=timeout, context=ctx)
    try:
        try:
            conn.connect()
        except TimeoutError:
            raise NotChecked('timed out connecting to Brigarr') from None
        except (OSError, ssl.SSLError) as e:
            raise NotChecked('could not reach Brigarr (%s)' % type(e).__name__) from None
        der = conn.sock.getpeercert(binary_form=True)
        if not der or not hmac.compare_digest(hashlib.sha256(der).hexdigest(), pin):
            raise NotChecked('Brigarr certificate does not match BRIGARR_CERT_SHA256; nothing was sent')
        body = json.dumps(payload).encode('utf-8')
        headers = {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + token,
            'X-Brigarr': '1',
        }
        try:
            conn.request('POST', url.path or '/', body=body, headers=headers)
            resp = conn.getresponse()
            data = resp.read(MAX_ANSWER + 1)
        except TimeoutError:
            raise NotChecked('timed out waiting for Brigarr') from None
        except (OSError, http.client.HTTPException) as e:
            raise NotChecked('connection to Brigarr failed (%s)' % type(e).__name__) from None
        if time.monotonic() > deadline:
            raise NotChecked('timed out waiting for Brigarr')
        if not 200 <= resp.status < 300:
            raise NotChecked('Brigarr answered HTTP %d' % resp.status)
        if len(data) > MAX_ANSWER:
            raise NotChecked('Brigarr answer too large')
        try:
            answer = json.loads(data.decode('utf-8'))
        except (UnicodeDecodeError, ValueError):
            raise NotChecked('Brigarr answer was not JSON') from None
        decision = answer.get('decision') if isinstance(answer, dict) else None
        if decision not in ('pass', 'held'):
            raise NotChecked('Brigarr answer had no pass/held decision')
        reason = answer.get('reason')
        return decision, reason if isinstance(reason, str) else None
    finally:
        conn.close()


def held_root(env, job_dir):
    explicit = env.get('BRIGARR_HELD_DIR', '')
    if os.path.isabs(explicit):
        return explicit
    # SAB_COMPLETE_DIR is the job folder itself (Task 1, P2), so walk up to the `complete` folder instead.
    d = os.path.dirname(job_dir)
    while d != os.path.dirname(d):
        if os.path.basename(d) == 'complete':
            return os.path.join(os.path.dirname(d), 'held')
        d = os.path.dirname(d)
    # No `complete` folder above the job: still move it out of where the app looks, on the same drive.
    return os.path.join(os.path.dirname(env.get('SAB_COMPLETE_DIR') or job_dir), 'held')


def write_marker(path, record):
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(record, f)
        return True
    except OSError:
        return False


def free_name(path):
    """`path`, or `path-<seconds>[-n]`: a name nothing has. Raises OSError if none is found (never replaces)."""
    if not os.path.lexists(path):
        return path
    stamp = '%s-%d' % (path, int(time.time()))
    for n in range(100):
        candidate = stamp if n == 0 else '%s-%d' % (stamp, n)
        if not os.path.lexists(candidate):
            return candidate
    raise FileExistsError('no free name for ' + path)


def hold_itself(env, job_dir, nzo_id, name, category, why):
    """Get whatever is at the job path out of the app's reach. Returns the exit code.

    1. rename it (folder, file or link; never followed, never copied) into held/<nzo_id>/<job> with the marker;
    2. if that fails, rename it in place to .brigarr-unchecked-<job> beside it (the app then finds nothing at its
       output path, like proof P3);
    3. if that fails too, exit 1: with SABnzbd's script_can_fail = 1 the job is marked failed instead of imported.
    """
    if not os.path.lexists(job_dir):
        say('check did not run (%s); nothing at the job path, nothing to hold' % why)
        return 0
    record = {'nzoId': nzo_id, 'name': name, 'category': category, 'why': why}
    is_dir = os.path.isdir(job_dir) and not os.path.islink(job_dir)
    folder = nzo_id if NZO_ID.match(nzo_id) else 'invalid-%d' % int(time.time())
    parent = os.path.join(held_root(env, job_dir), folder)
    try:
        os.makedirs(parent, exist_ok=True)
        target = free_name(os.path.join(parent, os.path.basename(job_dir)))
        os.rename(job_dir, target)
    except OSError as e:
        held_error = type(e).__name__
    else:
        marker = os.path.join(target if is_dir else parent, MARKER)
        note = '' if write_marker(marker, record) else ' (marker could not be written)'
        say('check did not run (%s); held at %s%s' % (why, target, note))
        return 0
    try:
        beside = free_name(os.path.join(os.path.dirname(job_dir), '.brigarr-unchecked-' + os.path.basename(job_dir)))
        os.rename(job_dir, beside)
    except OSError as e:
        say('check did not run (%s) and the job could not be held (%s, then %s); failing the job'
            % (why, held_error, type(e).__name__))
        return 1
    note = '' if is_dir and write_marker(os.path.join(beside, MARKER), record) else ' (no marker)'
    say('check did not run (%s); held folder failed (%s), renamed in place to %s%s' % (why, held_error, beside, note))
    return 0


def main(argv, env):
    # SABnzbd: job dir, nzb name, clean job name, report number, category, group, pp status, failure url.
    args = list(argv[1:]) + [''] * 8
    if not args[0]:
        # Nothing safe to touch: no guessing at a folder. With script_can_fail = 1 SABnzbd fails the job.
        say('no job folder given; failing the job')
        return 1
    job_dir = os.path.normpath(args[0])
    name = args[2] or os.path.basename(job_dir)
    category = args[4]
    nzo_id = env.get('SAB_NZO_ID', '')
    try:
        env = settings(env)
        if not NZO_ID.match(nzo_id):
            raise NotChecked('SAB_NZO_ID is missing or not a SABnzbd job id')
        try:
            pp_status = int(args[6] or env.get('SAB_PP_STATUS', ''))
        except ValueError:
            raise NotChecked('SABnzbd pp status is not a number') from None
        payload = {'nzoId': nzo_id, 'name': name, 'category': category, 'dir': job_dir, 'ppStatus': pp_status}
        decision, reason = ask_brigarr(env, payload)
        if decision == 'held' and os.path.lexists(job_dir):
            raise NotChecked('Brigarr answered held but the job is still here')
        say(decision if decision == 'pass' else 'held (%s)' % (reason or 'see Held copies'))
        return 0
    except NotChecked as e:
        return hold_itself(env, job_dir, nzo_id, name, category, str(e))
    except Exception as e:  # noqa: BLE001 - fail closed on anything unexpected
        return hold_itself(env, job_dir, nzo_id, name, category, 'unexpected error (%s)' % type(e).__name__)


if __name__ == '__main__':
    try:
        code = main(sys.argv, os.environ)
    except Exception:  # noqa: BLE001 - we don't know whether the job was held: fail it
        say('unexpected error in the hook script; failing the job')
        code = 1
    sys.exit(code)
