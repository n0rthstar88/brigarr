import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Interaction,
  type ModalSubmitInteraction,
  type SendableChannels,
} from 'discord.js';

/** Phase 7b: how alerts leave Brigarr — the BrigARR bot (buttons) or the 6b webhook (text only). */

export interface OutButton { id: string; label: string; style: 'primary' | 'secondary' | 'success' | 'danger'; disabled?: boolean }
export interface OutMessage { content: string; buttons?: OutButton[][]; pingOwner?: boolean }

/** One tap on a button, or one submitted reason box. Its first answer must be exactly one of ack / openModal / replyPrivate / confirmPrivate. */
export interface Tap {
  kind: 'button' | 'modal';
  customId: string;
  userId: string;
  fields?: Record<string, string>;
  ack(): Promise<void>;
  replyPrivate(text: string): Promise<void>;
  openModal(m: { id: string; title: string; label: string; min: number; max: number }): Promise<void>;
  confirmPrivate(text: string, buttons: OutButton[]): Promise<void>;
}

export interface DiscordTransport {
  /** The new message's id, or null when it could not be sent (never throws). */
  send(m: OutMessage): Promise<string | null>;
  edit(messageId: string, m: OutMessage): Promise<boolean>;
  onTap(h: (t: Tap) => Promise<void>): void;
  status(): { connected: boolean; lastError: string | null };
  close(): Promise<void>;
}

const PREFIX = 'TEST · ';
/** discord.js 14.28 warns on 'ready' and on `ephemeral:` (clean logs): use these instead. */
export const READY_EVENT = Events.ClientReady;
export function privateReply(content: string, components?: ActionRowBuilder<ButtonBuilder>[]) {
  return { content, flags: MessageFlags.Ephemeral as const, ...(components ? { components } : {}) };
}
const withPrefix = (content: string, on: boolean): string => (on ? PREFIX + content : content).slice(0, 2000);
const STYLE: Record<OutButton['style'], ButtonStyle> = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger };

function rows(buttons: OutButton[][] | undefined): ActionRowBuilder<ButtonBuilder>[] {
  return (buttons ?? []).filter((r) => r.length).slice(0, 5).map((r) =>
    new ActionRowBuilder<ButtonBuilder>().addComponents(r.slice(0, 5).map((b) =>
      new ButtonBuilder().setCustomId(b.id).setLabel(b.label.slice(0, 80)).setStyle(STYLE[b.style]).setDisabled(b.disabled ?? false))));
}

export function createBotTransport(o: { token: string; channelId: string; ownerId: string; testPrefix: boolean }): DiscordTransport {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  let lastError: string | null = null;
  let channel: SendableChannels | null = null;
  const handlers: ((t: Tap) => Promise<void>)[] = [];
  const fail = (what: string, e: unknown): void => { lastError = `${what}: ${e instanceof Error ? e.message : 'failed'}`.slice(0, 300); };
  client.on('error', (e) => fail('gateway', e));
  client.on(READY_EVENT, () => { lastError = null; });
  void client.login(o.token).catch((e: unknown) => fail('sign-in', e));

  async function ch(): Promise<SendableChannels> {
    if (channel) return channel;
    const c = await client.channels.fetch(o.channelId);
    if (!c || !c.isSendable()) throw new Error('channel not found or not allowed');
    channel = c;
    return c;
  }
  const payload = (m: OutMessage) => ({
    content: withPrefix(m.content, o.testPrefix),
    components: rows(m.buttons),
    allowedMentions: { parse: [] as never[], users: m.pingOwner ? [o.ownerId] : [] },
  });

  client.on('interactionCreate', (i: Interaction) => {
    if (i.channelId !== o.channelId) return;
    if (!(i.isButton() || i.isModalSubmit()) || !i.customId.startsWith('brigarr:')) return;
    const it = i as ButtonInteraction | ModalSubmitInteraction;
    const fields: Record<string, string> = {};
    if (it.isModalSubmit()) for (const [k, f] of it.fields.fields) if ('value' in f) fields[k] = String(f.value);
    const tap: Tap = {
      kind: it.isButton() ? 'button' : 'modal',
      customId: it.customId,
      userId: it.user.id,
      fields,
      ack: async () => { await it.deferUpdate(); },
      replyPrivate: async (text) => {
        if (it.deferred || it.replied) await it.followUp(privateReply(text));
        else await it.reply(privateReply(text));
      },
      openModal: async (m) => {
        if (!it.isButton()) throw new Error('a reason box opens only from a button');
        const input = new TextInputBuilder().setCustomId('reason').setLabel(m.label.slice(0, 45)).setStyle(TextInputStyle.Paragraph)
          .setRequired(m.min > 0).setMinLength(m.min).setMaxLength(m.max);
        await it.showModal(new ModalBuilder().setCustomId(m.id).setTitle(m.title.slice(0, 45)).addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input)));
      },
      confirmPrivate: async (text, buttons) => {
        const msg = privateReply(text, rows([buttons]));
        if (it.deferred || it.replied) await it.followUp(msg);
        else await it.reply(msg);
      },
    };
    for (const h of handlers) void h(tap).catch((e: unknown) => fail('tap', e));
  });

  return {
    async send(m) {
      try { return (await (await ch()).send(payload(m))).id; } catch (e) { fail('send', e); return null; }
    },
    async edit(id, m) {
      try { await (await ch()).messages.edit(id, payload(m)); return true; } catch (e) { fail('edit', e); return false; }
    },
    onTap(h) { handlers.push(h); },
    status: () => ({ connected: client.isReady(), lastError }),
    async close() { await client.destroy(); },
  };
}

export function createWebhookTransport(o: { url: string; testPrefix: boolean; fetchImpl?: typeof fetch }): DiscordTransport {
  let lastError: string | null = null;
  let n = 0;
  return {
    async send(m) {
      try {
        const res = await (o.fetchImpl ?? fetch)(o.url, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: withPrefix(m.content, o.testPrefix), allowed_mentions: { parse: [] } }),
        });
        if (!res.ok) { lastError = `webhook answered ${res.status}`; return null; }
        lastError = null;
        return `webhook-${++n}`;
      } catch {
        lastError = 'webhook unreachable';
        return null;
      }
    },
    edit: async () => false,
    onTap: () => {},
    status: () => ({ connected: true, lastError }),
    close: async () => {},
  };
}

/** Tests only: records what was sent and edited, and lets a test tap. */
export function fakeTransport(): DiscordTransport & {
  sent: (OutMessage & { id: string })[];
  edits: { id: string; m: OutMessage }[];
  failNext: number;
  tap(t: { customId: string; userId: string; kind?: Tap['kind']; fields?: Record<string, string> }): Promise<{ acked: boolean; private: string[]; modal: unknown; confirm: { text: string; buttons: OutButton[] } | null; first: string | null }>;
} {
  const handlers: ((t: Tap) => Promise<void>)[] = [];
  let n = 0;
  const f = {
    sent: [] as (OutMessage & { id: string })[],
    edits: [] as { id: string; m: OutMessage }[],
    failNext: 0,
    async send(m: OutMessage) {
      if (f.failNext > 0) { f.failNext--; return null; }
      const id = `m${++n}`;
      f.sent.push({ ...m, id });
      return id;
    },
    async edit(id: string, m: OutMessage) { f.edits.push({ id, m }); return true; },
    onTap(h: (t: Tap) => Promise<void>) { handlers.push(h); },
    status: () => ({ connected: true, lastError: null }),
    close: async () => {},
    async tap(t: { customId: string; userId: string; kind?: Tap['kind']; fields?: Record<string, string> }) {
      const out = { acked: false, private: [] as string[], modal: null as unknown, confirm: null as { text: string; buttons: OutButton[] } | null, first: null as string | null };
      const first = (what: string): void => { if (!out.first) out.first = what; };
      const tap: Tap = {
        kind: t.kind ?? 'button', customId: t.customId, userId: t.userId, fields: t.fields ?? {},
        ack: async () => { first('ack'); out.acked = true; },
        replyPrivate: async (text) => { first('reply'); out.private.push(text); },
        openModal: async (m) => { first('modal'); out.modal = m; },
        confirmPrivate: async (text, buttons) => { first('confirm'); out.confirm = { text, buttons }; },
      };
      for (const h of handlers) await h(tap);
      return out;
    },
  };
  return f;
}
