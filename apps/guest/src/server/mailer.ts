import { randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { connect as tlsConnect } from 'node:tls';

/**
 * A minimal SMTP client for the guest's ready/declined emails (Gmail on 465, implicit TLS, AUTH PLAIN). No library: one
 * message per connection. The password and addresses never reach the log; header values can't carry line breaks.
 */

export interface MailerOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
  /** Test only: when set, mail goes only to these addresses (lower case compare). */
  allow: string[] | null;
  log: (line: string) => void;
  /** For tests: a plain socket instead of TLS. */
  connect?: () => Duplex;
}

export interface Mail { to: string; subject: string; text: string; html: string }

const ADDRESS = /^[^\s<>()@,;:"]+@[^\s<>()@,;:"]+\.[A-Za-z]{2,}$/;
const TIMEOUT_MS = 20_000;

const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();
function headerText(s: string): string {
  const v = oneLine(s);
  return /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`;
}
/** CRLF line ends and dot-stuffing for DATA. */
const body = (s: string) => s.replace(/\r?\n/g, '\r\n').split('\r\n').map((l) => (l.startsWith('.') ? `.${l}` : l)).join('\r\n');

export function createMailer(o: MailerOptions) {
  const allow = o.allow ? new Set(o.allow.map((a) => a.toLowerCase())) : null;

  async function send(m: Mail): Promise<void> {
    if (!ADDRESS.test(m.to) || !ADDRESS.test(o.from)) throw new Error('mail: not a valid address');
    if (allow && !allow.has(m.to.toLowerCase())) throw new Error('mail: address not on the test allow-list');
    const sock: Duplex = o.connect ? o.connect() : tlsConnect({ host: o.host, port: o.port, servername: o.host });
    sock.setEncoding("utf8");
    let buf = '';
    const waiting: Array<(line: string) => void> = [];
    const replies: string[] = [];
    sock.on('data', (chunk: string | Buffer) => {
      buf += chunk.toString();
      let i: number;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        // Multi-line replies use "250-"; the last line "250 ".
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
          const w = waiting.shift();
          if (w) w(line); else replies.push(line);
        }
      }
    });
    const reply = (expect: string): Promise<void> =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('mail: the server did not answer')), TIMEOUT_MS);
        const take = (line: string) => {
          clearTimeout(timer);
          if (line.startsWith(expect)) resolve();
          else reject(new Error(`mail: the server refused (${line.slice(0, 3)})`));
        };
        const early = replies.shift();
        if (early) take(early); else waiting.push(take);
      });
    const write = (line: string) => sock.write(`${line}\r\n`);
    const fail = new Promise<never>((_, reject) => sock.once('error', () => reject(new Error('mail: could not connect'))));
    try {
      await Promise.race([(async () => {
        await reply('220');
        write('EHLO brigarr.local');
        await reply('250');
        write(`AUTH PLAIN ${Buffer.from(`\0${o.user}\0${o.password}`, 'utf8').toString('base64')}`);
        await reply('235');
        write(`MAIL FROM:<${o.from}>`);
        await reply('250');
        write(`RCPT TO:<${m.to}>`);
        await reply('250');
        write('DATA');
        await reply('354');
        const boundary = `b_${randomBytes(12).toString('hex')}`;
        const message = [
          `From: Brigarr <${o.from}>`,
          `To: <${m.to}>`,
          `Subject: ${headerText(m.subject)}`,
          `Date: ${new Date().toUTCString()}`,
          `Message-ID: <${randomBytes(16).toString('hex')}@brigarr.local>`,
          'MIME-Version: 1.0',
          `Content-Type: multipart/alternative; boundary="${boundary}"`,
          '',
          `--${boundary}`,
          'Content-Type: text/plain; charset=utf-8',
          'Content-Transfer-Encoding: 8bit',
          '',
          m.text,
          `--${boundary}`,
          'Content-Type: text/html; charset=utf-8',
          'Content-Transfer-Encoding: 8bit',
          '',
          m.html,
          `--${boundary}--`,
        ].join('\n');
        sock.write(`${body(message)}\r\n.\r\n`);
        await reply('250');
        write('QUIT');
        await reply('221').catch(() => undefined);
      })(), fail]);
      o.log('mail sent');
    } catch (e) {
      o.log(`mail failed: ${e instanceof Error ? e.message : 'error'}`);
      throw e;
    } finally {
      sock.end();
    }
  }

  return { send };
}

export type Mailer = ReturnType<typeof createMailer>;
