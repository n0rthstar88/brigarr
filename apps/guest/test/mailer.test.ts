import { createServer, connect, type AddressInfo, type Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createMailer } from '../src/server/mailer';

/** A tiny fake SMTP server: records commands and the DATA body. */
async function fakeSmtp() {
  const seen: string[] = [];
  let data = '';
  const server = createServer((s: Socket) => {
    let inData = false;
    let buf = '';
    s.write('220 fake ESMTP\r\n');
    s.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; s.write('250 queued\r\n'); } else data += `${line}\n`;
          continue;
        }
        seen.push(line);
        if (line.startsWith('EHLO')) s.write('250-fake\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
        else if (line.startsWith('AUTH PLAIN')) s.write('235 ok\r\n');
        else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) s.write('250 ok\r\n');
        else if (line === 'DATA') { inData = true; s.write('354 go\r\n'); }
        else if (line === 'QUIT') { s.write('221 bye\r\n'); s.end(); }
        else s.write('500 what\r\n');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { seen, data: () => data, close: () => new Promise((r) => server.close(r)), connectFn: () => connect(port, '127.0.0.1') };
}

const PASSWORD = 'abcd efgh ijkl mnop';

describe('mailer', () => {
  it('sends one mail with auth plain and dot-stuffing', async () => {
    const smtp = await fakeSmtp();
    const logs: string[] = [];
    const m = createMailer({ host: 'smtp.test', port: 465, user: 'brigarr@example.com', password: PASSWORD, from: 'brigarr@example.com', allow: null, log: (l) => logs.push(l), connect: smtp.connectFn });
    await m.send({ to: 'james@example.com', subject: 'Ready to watch: Lo', text: 'Line one\n.starts with a dot', html: '<p>hi</p>' });
    expect(smtp.seen.map((x) => x.split(' ')[0])).toEqual(['EHLO', 'AUTH', 'MAIL', 'RCPT', 'DATA', 'QUIT']);
    expect(smtp.seen[1]).toBe(`AUTH PLAIN ${Buffer.from(`\0brigarr@example.com\0${PASSWORD}`).toString('base64')}`);
    expect(smtp.seen[2]).toBe('MAIL FROM:<brigarr@example.com>');
    expect(smtp.seen[3]).toBe('RCPT TO:<james@example.com>');
    expect(smtp.data()).toContain('Subject: Ready to watch: Lo');
    expect(smtp.data()).toContain('..starts with a dot');
    expect(logs.join('\n')).not.toContain(PASSWORD);
    expect(logs.join('\n')).not.toContain('james@example.com');
    await smtp.close();
  });

  it('mail headers cannot be injected', async () => {
    const smtp = await fakeSmtp();
    const m = createMailer({ host: 'h', port: 465, user: 'u@example.com', password: 'p', from: 'u@example.com', allow: null, log: () => {}, connect: smtp.connectFn });
    await m.send({ to: 'james@example.com', subject: 'Ready\r\nBcc: evil@example.com', text: 't', html: '<p>t</p>' });
    expect(smtp.data()).not.toMatch(/^Bcc:/m);
    expect(smtp.data()).toContain('Subject: Ready Bcc: evil@example.com');
    await expect(m.send({ to: 'a@example.com\r\nRCPT TO:<b@example.com>', subject: 's', text: 't', html: 't' })).rejects.toThrow('address');
    await smtp.close();
  });

  it('test allow-list refuses other addresses', async () => {
    const smtp = await fakeSmtp();
    const m = createMailer({ host: 'h', port: 465, user: 'u@example.com', password: 'p', from: 'u@example.com', allow: ['james@example.com'], log: () => {}, connect: smtp.connectFn });
    await expect(m.send({ to: 'emily@example.com', subject: 's', text: 't', html: 't' })).rejects.toThrow('allow');
    expect(smtp.seen).toEqual([]);
    await m.send({ to: 'James@Example.com', subject: 's', text: 't', html: 't' });
    expect(smtp.seen.length).toBeGreaterThan(0);
    await smtp.close();
  });

  it('a non-ASCII subject is encoded', async () => {
    const smtp = await fakeSmtp();
    const m = createMailer({ host: 'h', port: 465, user: 'u@example.com', password: 'p', from: 'u@example.com', allow: null, log: () => {}, connect: smtp.connectFn });
    await m.send({ to: 'j@example.com', subject: 'Ready to watch: Pokémon', text: 't', html: 't' });
    expect(smtp.data()).toContain(`Subject: =?UTF-8?B?${Buffer.from('Ready to watch: Pokémon').toString('base64')}?=`);
    await smtp.close();
  });
});
