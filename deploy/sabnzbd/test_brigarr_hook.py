"""Tests for brigarr_hook.py against a local HTTPS server with a throwaway certificate.

Run: python3 -I -m unittest deploy/sabnzbd/test_brigarr_hook.py   (needs the openssl command for the test cert)
"""
import hashlib
import json
import os
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, 'brigarr_hook.py')
NZO = '7379aba1-3001-4093-b308-a9d2a561e3ea'
TOKEN = 'hook-token-0123456789abcdef0123456789'
JOB = 'Show.S01E02.1080p-GRP'


class Server:
    """HTTPS server; `behaviour(handler, body)` answers each request. Every request that arrives is recorded."""

    def __init__(self, certfile, keyfile):
        self.requests = []
        self.behaviour = lambda h, body: h.answer(200, {'decision': 'pass'})
        server = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def answer(self, status, obj):
                data = obj if isinstance(obj, bytes) else json.dumps(obj).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self):
                body = self.rfile.read(int(self.headers.get('Content-Length', '0')))
                server.requests.append({'path': self.path, 'headers': dict(self.headers), 'body': json.loads(body)})
                try:
                    server.behaviour(self, json.loads(body))
                except (BrokenPipeError, ConnectionResetError):
                    pass

        class Quiet(ThreadingHTTPServer):
            def handle_error(self, request, client_address):
                pass  # clients that hang up on purpose (pin mismatch, timeout) are expected here

        self.httpd = Quiet(('127.0.0.1', 0), Handler)
        self.httpd.daemon_threads = True
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(certfile, keyfile)
        self.httpd.socket = ctx.wrap_socket(self.httpd.socket, server_side=True)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class HookScriptTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.certdir = tempfile.mkdtemp(prefix='brigarr-hook-cert-')
        cls.cert = os.path.join(cls.certdir, 'cert.pem')
        cls.key = os.path.join(cls.certdir, 'key.pem')
        subprocess.run(
            ['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=brigarr-test',
             '-keyout', cls.key, '-out', cls.cert],
            check=True, capture_output=True,
        )
        with open(cls.cert) as f:
            der = ssl.PEM_cert_to_DER_cert(f.read())
        cls.pin = hashlib.sha256(der).hexdigest()
        cls.server = Server(cls.cert, cls.key)

    @classmethod
    def tearDownClass(cls):
        cls.server.close()
        shutil.rmtree(cls.certdir, ignore_errors=True)

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='brigarr-hook-')
        self.sab = os.path.join(self.tmp, 'data3', 'SABNZBD')
        self.job = os.path.join(self.sab, 'complete', 'shows', JOB)
        os.makedirs(self.job)
        with open(os.path.join(self.job, 'Show.S01E02.mkv'), 'w') as f:
            f.write('x')
        self.token_file = os.path.join(self.tmp, 'hook_token')
        with open(self.token_file, 'w') as f:
            f.write(TOKEN + '\n')
        self.held = os.path.join(self.sab, 'held', NZO, JOB)
        self.server.requests.clear()
        self.server.behaviour = lambda h, body: h.answer(200, {'decision': 'pass'})

    def tearDown(self):
        for d, _, _ in os.walk(self.tmp):
            try:
                os.chmod(d, 0o755)
            except OSError:
                pass
        shutil.rmtree(self.tmp, ignore_errors=True)

    def lock(self, path):
        if os.geteuid() == 0:
            self.skipTest('root ignores directory permissions')
        os.makedirs(path, exist_ok=True)
        os.chmod(path, 0o555)

    def run_hook(self, port=None, pin=None, timeout='5', extra_env=None, nzo=NZO, expect_code=0, job=None, args=None,
                 brigarr_env=True, script=SCRIPT):
        job = job or self.job
        env = {
            'PATH': os.environ.get('PATH', '/usr/bin:/bin'),
            'SAB_NZO_ID': nzo,
            'SAB_PP_STATUS': '0',
            'SAB_COMPLETE_DIR': job,
        }
        if brigarr_env:
            env.update({
                'BRIGARR_HOOK_URL': 'https://127.0.0.1:%d/api/hook/sab' % (port or self.server.port),
                'BRIGARR_HOOK_TOKEN_FILE': self.token_file,
                'BRIGARR_CERT_SHA256': pin or self.pin,
                'BRIGARR_HOOK_TIMEOUT': timeout,
            })
        env.update(extra_env or {})
        if args is None:
            args = [job, JOB + '.nzb', JOB, '', 'shows', 'alt.binaries.test', '0', '']
        p = subprocess.run([sys.executable, '-I', script] + args, env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, expect_code, p.stdout + p.stderr)
        self.assertNotIn(TOKEN, p.stdout + p.stderr)
        return p

    def marker(self, folder):
        with open(os.path.join(folder, '.brigarr-unchecked.json')) as f:
            return json.load(f)

    def assert_held_itself(self, why_part):
        self.assertFalse(os.path.exists(self.job))
        self.assertTrue(os.path.isfile(os.path.join(self.held, 'Show.S01E02.mkv')))
        m = self.marker(self.held)
        self.assertEqual({k: m[k] for k in ('nzoId', 'name', 'category')}, {'nzoId': NZO, 'name': JOB, 'category': 'shows'})
        self.assertIn(why_part, m['why'])
        self.assertNotIn(TOKEN, json.dumps(m))

    def test_pass_leaves_the_folder(self):
        p = self.run_hook()
        self.assertTrue(os.path.isfile(os.path.join(self.job, 'Show.S01E02.mkv')))
        self.assertFalse(os.path.exists(os.path.join(self.sab, 'held')))
        self.assertEqual(len(self.server.requests), 1)
        r = self.server.requests[0]
        self.assertEqual(r['path'], '/api/hook/sab')
        self.assertEqual(r['headers'].get('Authorization'), 'Bearer ' + TOKEN)
        self.assertEqual(r['headers'].get('X-Brigarr'), '1')
        self.assertEqual(r['body'], {'nzoId': NZO, 'name': JOB, 'category': 'shows', 'dir': self.job, 'ppStatus': 0})
        self.assertEqual(p.stdout.strip().count('\n'), 0)
        self.assertIn('pass', p.stdout)

    def test_held_answer_leaves_the_move_to_brigarr(self):
        def brigarr_holds(h, body):
            os.makedirs(os.path.dirname(self.held))
            os.rename(self.job, self.held)
            h.answer(200, {'decision': 'held', 'reason': 'subbed', 'heldPath': self.held})
        self.server.behaviour = brigarr_holds
        p = self.run_hook()
        self.assertFalse(os.path.exists(self.job))
        self.assertTrue(os.path.isfile(os.path.join(self.held, 'Show.S01E02.mkv')))
        self.assertFalse(os.path.exists(os.path.join(self.held, '.brigarr-unchecked.json')))
        self.assertEqual(os.listdir(os.path.dirname(self.held)), [JOB])
        self.assertIn('held', p.stdout)
        self.assertIn('subbed', p.stdout)

    def test_held_answer_with_the_folder_still_there_holds_itself(self):
        self.server.behaviour = lambda h, body: h.answer(200, {'decision': 'held', 'reason': 'subbed'})
        self.run_hook()
        self.assert_held_itself('still')

    def test_connect_refused_holds_itself_with_marker(self):
        s = socket.socket()
        s.bind(('127.0.0.1', 0))
        port = s.getsockname()[1]
        s.close()
        self.run_hook(port=port)
        self.assert_held_itself('reach')

    def test_pin_mismatch_holds_itself_and_never_sends_the_token(self):
        self.run_hook(pin='00' * 32)
        self.assert_held_itself('certificate')
        self.assertEqual(self.server.requests, [])

    def test_holds_itself_on_a_400(self):
        self.server.behaviour = lambda h, body: h.answer(400, {'error': 'bad request'})
        self.run_hook()
        self.assert_held_itself('400')

    def test_holds_itself_on_a_500(self):
        self.server.behaviour = lambda h, body: h.answer(500, {'error': 'internal error'})
        self.run_hook()
        self.assert_held_itself('500')

    def test_holds_itself_on_bad_json(self):
        self.server.behaviour = lambda h, body: h.answer(200, b'<html>not json')
        self.run_hook()
        self.assert_held_itself('answer')

    def test_holds_itself_on_an_unknown_decision(self):
        self.server.behaviour = lambda h, body: h.answer(200, {'decision': 'maybe'})
        self.run_hook()
        self.assert_held_itself('answer')

    def test_timeout_holds_itself(self):
        def slow(h, body):
            time.sleep(3)
            h.answer(200, {'decision': 'pass'})
        self.server.behaviour = slow
        started = time.monotonic()
        self.run_hook(timeout='1')
        self.assertLess(time.monotonic() - started, 3)
        self.assert_held_itself('time')

    def test_missing_token_file_holds_itself_without_calling(self):
        os.remove(self.token_file)
        self.run_hook()
        self.assert_held_itself('token')
        self.assertEqual(self.server.requests, [])

    def test_plain_http_url_is_refused(self):
        self.run_hook(extra_env={'BRIGARR_HOOK_URL': 'http://127.0.0.1:%d/api/hook/sab' % self.server.port})
        self.assert_held_itself('https')
        self.assertEqual(self.server.requests, [])

    def test_bad_nzo_id_holds_itself_under_a_safe_name(self):
        self.run_hook(nzo='../../etc')
        self.assertFalse(os.path.exists(self.job))
        held_root = os.path.join(self.sab, 'held')
        [name] = os.listdir(held_root)
        self.assertTrue(name.startswith('invalid-'), name)
        self.assertTrue(os.path.isfile(os.path.join(held_root, name, JOB, '.brigarr-unchecked.json')))
        self.assertEqual(self.server.requests, [])

    def test_held_dir_override(self):
        other = os.path.join(self.sab, 'elsewhere-held')
        self.run_hook(pin='00' * 32, extra_env={'BRIGARR_HELD_DIR': other})
        self.assertTrue(os.path.isfile(os.path.join(other, NZO, JOB, '.brigarr-unchecked.json')))

    def test_existing_target_is_not_overwritten(self):
        os.makedirs(self.held)
        with open(os.path.join(self.held, 'keep'), 'w') as f:
            f.write('k')
        self.run_hook(pin='00' * 32)
        self.assertFalse(os.path.exists(self.job))
        self.assertTrue(os.path.isfile(os.path.join(self.held, 'keep')))
        siblings = sorted(os.listdir(os.path.dirname(self.held)))
        self.assertEqual(len(siblings), 2)
        moved = os.path.join(os.path.dirname(self.held), [s for s in siblings if s != JOB][0])
        self.assertTrue(os.path.isfile(os.path.join(moved, 'Show.S01E02.mkv')))


    def test_held_root_not_writable_falls_back_to_in_place_rename(self):
        self.lock(os.path.join(self.sab, 'held'))
        p = self.run_hook(pin='00' * 32)
        self.assertFalse(os.path.exists(self.job))
        beside = os.path.join(os.path.dirname(self.job), '.brigarr-unchecked-' + JOB)
        self.assertTrue(os.path.isfile(os.path.join(beside, 'Show.S01E02.mkv')))
        self.assertIn('certificate', self.marker(beside)['why'])
        self.assertIn('in place', p.stdout)

    def test_in_place_rename_fails_exits_1(self):
        self.lock(os.path.join(self.sab, 'held'))
        self.lock(os.path.dirname(self.job))
        p = self.run_hook(pin='00' * 32, expect_code=1)
        self.assertTrue(os.path.isfile(os.path.join(self.job, 'Show.S01E02.mkv')))
        self.assertIn('failing the job', p.stdout)

    def test_job_is_a_file_is_held(self):
        single = os.path.join(self.sab, 'complete', 'shows', 'Show.S01E03.mkv')
        with open(single, 'w') as f:
            f.write('x')
        self.run_hook(pin='00' * 32, job=single)
        self.assertFalse(os.path.lexists(single))
        held_parent = os.path.join(self.sab, 'held', NZO)
        self.assertTrue(os.path.isfile(os.path.join(held_parent, 'Show.S01E03.mkv')))
        self.assertIn('certificate', self.marker(held_parent)['why'])

    def test_job_is_a_symlink_the_link_itself_is_held(self):
        link = os.path.join(self.sab, 'complete', 'shows', 'Linked')
        os.symlink(self.job, link)
        self.run_hook(pin='00' * 32, job=link)
        self.assertFalse(os.path.lexists(link))
        self.assertTrue(os.path.islink(os.path.join(self.sab, 'held', NZO, 'Linked')))
        self.assertTrue(os.path.isdir(self.job))

    def test_held_answer_for_a_file_still_there_holds_itself(self):
        single = os.path.join(self.sab, 'complete', 'shows', 'Show.S01E03.mkv')
        with open(single, 'w') as f:
            f.write('x')
        self.server.behaviour = lambda h, body: h.answer(200, {'decision': 'held', 'reason': 'subbed'})
        self.run_hook(job=single)
        self.assertTrue(os.path.isfile(os.path.join(self.sab, 'held', NZO, 'Show.S01E03.mkv')))

    def test_missing_job_dir_arg_exits_1_and_touches_nothing(self):
        for args in ([], ['', JOB + '.nzb', JOB, '', 'shows', 'g', '0', '']):
            self.run_hook(pin='00' * 32, args=args, expect_code=1)
            self.assertTrue(os.path.isfile(os.path.join(self.job, 'Show.S01E02.mkv')))
            self.assertFalse(os.path.exists(os.path.join(self.sab, 'held')))
            self.assertEqual(self.server.requests, [])

    def test_held_dir_missing_is_created(self):
        self.assertFalse(os.path.exists(os.path.join(self.sab, 'held')))
        self.run_hook(pin='00' * 32)
        self.assert_held_itself('certificate')

    def test_marker_write_failure_is_mentioned(self):
        # A file job held into a read-only held/<nzo>/ is impossible to set up portably, so use a dir job whose
        # held target already holds a marker name as a directory: the O_EXCL create fails.
        os.makedirs(os.path.join(self.job, MARKER_NAME))
        p = self.run_hook(pin='00' * 32)
        self.assertIn('marker could not be written', p.stdout)
        self.assertTrue(os.path.isdir(self.held))

    def test_timestamped_names_already_taken_are_never_replaced(self):
        # Fill held/<nzo>/<job> and every <job>-<second> name the run could pick with files to keep.
        parent = os.path.dirname(self.held)
        os.makedirs(parent)
        now = int(time.time())
        taken = [self.held] + ['%s-%d' % (self.held, t) for t in range(now - 1, now + 30)]
        for t in taken:
            with open(t, 'w') as f:
                f.write('keep')
        self.run_hook(pin='00' * 32)
        for t in taken:
            with open(t) as f:
                self.assertEqual(f.read(), 'keep')
        self.assertFalse(os.path.exists(self.job))
        new = [n for n in os.listdir(parent) if os.path.join(parent, n) not in taken]
        self.assertEqual(len(new), 1)
        self.assertTrue(os.path.isfile(os.path.join(parent, new[0], 'Show.S01E02.mkv')))


MARKER_NAME = '.brigarr-unchecked.json'


if __name__ == '__main__':
    unittest.main()


class HookSettingsFileTest(HookScriptTest):
    """Phase 8b: the real SABnzbd gets its settings from brigarr_hook.conf next to the script, not its environment."""

    def copy_script(self, conf=None):
        folder = os.path.join(self.tmp, 'scripts')
        os.makedirs(folder, exist_ok=True)
        dest = os.path.join(folder, 'brigarr_hook.py')
        shutil.copy(SCRIPT, dest)
        if conf is not None:
            with open(os.path.join(folder, 'brigarr_hook.conf'), 'w') as f:
                f.write(conf)
        return dest

    def conf(self, url=None, pin=None, token_file=None):
        return ('# Brigarr hook settings\n'
                'BRIGARR_HOOK_URL=%s\n'
                'BRIGARR_HOOK_TOKEN_FILE=%s\n'
                '\n'
                'BRIGARR_CERT_SHA256=%s\n'
                'BRIGARR_HOOK_TIMEOUT=5\n') % (url or 'https://127.0.0.1:%d/api/hook/sab' % self.server.port, token_file or self.token_file, pin or self.pin)

    def test_settings_from_the_file_only(self):
        script = self.copy_script(self.conf())
        self.run_hook(brigarr_env=False, script=script)
        self.assertTrue(os.path.isdir(self.job))
        self.assertEqual(len(self.server.requests), 1)

    def test_environment_wins_over_the_file(self):
        script = self.copy_script(self.conf(pin='00' * 32))
        self.run_hook(script=script)
        self.assertTrue(os.path.isdir(self.job))
        self.assertEqual(len(self.server.requests), 1)

    def test_no_file_and_no_environment_holds_it_unchecked_without_calling(self):
        script = self.copy_script(None)
        p = self.run_hook(brigarr_env=False, script=script)
        self.assert_held_itself('brigarr_hook.conf')
        self.assertEqual(self.server.requests, [])
        self.assertEqual(len([l for l in p.stdout.splitlines() if l.strip()]), 1)

    def test_wrong_pin_in_the_file_holds_it_and_sends_nothing(self):
        script = self.copy_script(self.conf(pin='11' * 32))
        self.run_hook(brigarr_env=False, script=script)
        self.assert_held_itself('certificate')
        self.assertEqual(self.server.requests, [])

    def test_a_bad_line_in_the_file_holds_it(self):
        script = self.copy_script(self.conf() + 'not a setting\n')
        self.run_hook(brigarr_env=False, script=script)
        self.assert_held_itself('brigarr_hook.conf')
        self.assertEqual(self.server.requests, [])


# The settings-file class reuses HookScriptTest's set-up only; its tests already ran once above.
for _name in dir(HookScriptTest):
    if _name.startswith('test_') and _name not in HookSettingsFileTest.__dict__:
        setattr(HookSettingsFileTest, _name, None)
