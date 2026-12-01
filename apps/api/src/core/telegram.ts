/**
 * Telegram-бот: напоминания туда, где их точно увидят (Web Push почти не доходит до Safari на iPhone), и запись в журнал
 * простым сообщением боту. Всё выключено, пока не задан TELEGRAM_BOT_TOKEN.
 *
 * Привязка: в настройках «Подключить Telegram» → одноразовый код (15 минут, в базе только хеш) → ссылка
 * t.me/<бот>?start=<код> → бот получает «/start <код>» и привязывает чат. «Отключить» в приложении или /stop в боте.
 * Доставка: remindTick (core/reminders.ts) шлёт те же напоминания сюда — по настройке remind.channel: push / telegram / both.
 * Ввод: любое текстовое сообщение — через тот же путь, что «Записать голосом» (plans.captureFor): задача или заметка.
 *
 * Обновления приходят на POST /api/telegram/webhook (заголовок X-Telegram-Bot-Api-Secret-Token = TELEGRAM_WEBHOOK_SECRET).
 * Для разработки без публичного адреса — scripts/telegram-poll.ts (getUpdates).
 * HTTP-клиент Telegram подменяется в тестах (setTelegramClient) — тесты в сеть не ходят.
 */
import crypto from 'node:crypto';
import { and, eq, gt, isNotNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { DB, Tx } from '../db/index.js';
import { captureFor } from '../modules/plans/index.js';
import { requireUser } from './auth.js';
import { bad, uid } from './http.js';
import { profiles, telegramLinks } from './schema.js';

/* ---------- клиент Bot API ---------- */
export interface TgClient {
  /** gone — чат больше недоступен (бот заблокирован, чат удалён): привязку надо снять */
  send(chatId: string, text: string, opts?: { button?: { text: string; url: string } }): Promise<{ ok: boolean; gone: boolean }>;
  /** @логин бота — для ссылки t.me/<бот> */
  botName(): Promise<string | null>;
}

const API = 'https://api.telegram.org';
function httpClient(token: string): TgClient {
  let name: string | null = process.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, '') || null;
  const call = async (method: string, body: unknown) => {
    const r = await fetch(`${API}/bot${token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    return { status: r.status, json: await r.json().catch(() => ({})) as { ok?: boolean; result?: any; description?: string } };
  };
  return {
    async send(chatId, text, opts) {
      try {
        const r = await call('sendMessage', { chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true,
          ...(opts?.button && /^https:\/\//.test(opts.button.url) ? { reply_markup: { inline_keyboard: [[{ text: opts.button.text, url: opts.button.url }]] } } : {}) });
        // 403 — бот заблокирован; 400 «chat not found» — чата больше нет
        return { ok: !!r.json.ok, gone: r.status === 403 || (r.status === 400 && /chat not found/i.test(r.json.description ?? '')) };
      } catch { return { ok: false, gone: false }; }
    },
    async botName() {
      if (name) return name;
      try { const r = await call('getMe', {}); name = r.json.result?.username ?? null; } catch { /* попробуем позже */ }
      return name;
    }
  };
}

let override: TgClient | null = null, cached: { token: string; client: TgClient } | null = null;
/** подменить клиент (тесты); null — снова настоящий */
export function setTelegramClient(c: TgClient | null) { override = c; }
export const telegramEnabled = () => !!override || !!process.env.TELEGRAM_BOT_TOKEN;
export function tg(): TgClient | null {
  if (override) return override;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;
  if (cached?.token !== token) cached = { token, client: httpClient(token) };
  return cached.client;
}

/* ---------- привязка и доставка ---------- */
const CODE_TTL_MS = 15 * 60e3;
const hash = (code: string) => crypto.createHash('sha256').update(code).digest('base64url');
export const appUrl = (path = '/#today') => `${(process.env.PUBLIC_URL ?? '').replace(/\/$/, '')}${path}`;
export type Channel = 'push' | 'telegram' | 'both';
export const channelOf = (settings: Record<string, any> | null | undefined): Channel => { const c = settings?.remind?.channel; return c === 'push' || c === 'telegram' ? c : 'both'; };

export async function chatOf(db: Tx, userId: string) {
  const [l] = await db.select({ chatId: telegramLinks.chatId }).from(telegramLinks).where(and(eq(telegramLinks.userId, userId), isNotNull(telegramLinks.chatId)));
  return l?.chatId ?? null;
}
/** все, у кого привязан чат, — напоминания идут и им, даже без устройств с Web Push */
export async function linkedUsers(db: Tx) {
  return (await db.select({ userId: telegramLinks.userId }).from(telegramLinks).where(isNotNull(telegramLinks.chatId))).map(r => r.userId);
}

/** отправить напоминание в Telegram; чат недоступен — привязка снимается. true — ушло */
export async function telegramToUser(db: Tx, userId: string, msg: { title: string; body: string; url: string }) {
  const c = tg(), chatId = c && await chatOf(db, userId);
  if (!c || !chatId) return false;
  const link = /^https?:\/\//.test(msg.url) ? msg.url : appUrl(msg.url);
  const r = await c.send(chatId, `${msg.title}\n${msg.body}`, /^https:\/\//.test(link) ? { button: { text: 'Открыть Lumi', url: link } } : undefined);
  if (r.gone) await db.update(telegramLinks).set({ chatId: null, linkedAt: null }).where(eq(telegramLinks.userId, userId));
  return r.ok;
}

/** новый одноразовый код привязки (прошлый перестаёт работать) */
export async function newLinkCode(db: Tx, userId: string, at = Date.now()) {
  const code = crypto.randomBytes(12).toString('base64url');
  const set = { codeHash: hash(code), codeExpiresAt: new Date(at + CODE_TTL_MS) };
  await db.insert(telegramLinks).values({ userId, ...set }).onConflictDoUpdate({ target: telegramLinks.userId, set });
  return code;
}

/** секрет вебхука: TELEGRAM_WEBHOOK_SECRET или, если не задан, производный от токена (его же ставит scripts/telegram-setup.ts) */
export function webhookSecret() {
  if (process.env.TELEGRAM_WEBHOOK_SECRET) return process.env.TELEGRAM_WEBHOOK_SECRET;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  return token ? crypto.createHash('sha256').update(`lumi-webhook:${token}`).digest('hex') : null;
}

/* ---------- входящие сообщения ---------- */
export interface TgUpdate { update_id?: number; message?: { text?: string; chat?: { id?: number | string; type?: string }; from?: { username?: string; is_bot?: boolean } } }
const HELP = 'Пиши сюда что угодно — «купить молоко завтра», «позвонить маме в 19:00», «идея: …» — я сохраню это задачей или заметкой в Lumi.\nСюда же будут приходить напоминания. /stop — отключить бота.';

/** обработать одно обновление от Telegram; возвращает, что ответили (для тестов и журнала) */
export async function handleUpdate(db: DB, u: TgUpdate, at = Date.now()): Promise<string | null> {
  const m = u.message, c = tg();
  if (!m || !c || m.from?.is_bot || m.chat?.id === undefined) return null;
  // только личные чаты: в группе бот видел бы чужие сообщения
  if (m.chat.type && m.chat.type !== 'private') return null;
  const chatId = String(m.chat.id), text = (m.text ?? '').trim();
  const reply = async (t: string, button?: { text: string; url: string }) => { await c.send(chatId, t, button && /^https:\/\//.test(button.url) ? { button } : undefined); return t; };
  const [linked] = await db.select({ userId: telegramLinks.userId }).from(telegramLinks).where(eq(telegramLinks.chatId, chatId));

  const start = /^\/start(?:@\w+)?(?:\s+(\S+))?$/.exec(text);
  if (start) {
    const code = start[1];
    if (!code) return reply(linked ? `Бот уже подключён к Lumi.\n\n${HELP}` : 'Привет! Это бот Lumi. Чтобы подключить его, открой в приложении «Настройки» → «Telegram» → «Подключить Telegram».');
    const [l] = await db.select({ userId: telegramLinks.userId }).from(telegramLinks).where(and(eq(telegramLinks.codeHash, hash(code)), gt(telegramLinks.codeExpiresAt, new Date(at))));
    if (!l) return reply('Ссылка устарела или уже использована. Открой «Подключить Telegram» в приложении ещё раз.');
    await db.transaction(async tx => {
      // этот чат был привязан к другому аккаунту — отвязываем: один чат — один аккаунт
      await tx.update(telegramLinks).set({ chatId: null, linkedAt: null }).where(and(eq(telegramLinks.chatId, chatId), sql`${telegramLinks.userId} <> ${l.userId}`));
      await tx.update(telegramLinks).set({ chatId, tgUsername: m.from?.username ?? null, linkedAt: new Date(at), codeHash: null, codeExpiresAt: null }).where(eq(telegramLinks.userId, l.userId));
    });
    return reply(`Готово, Telegram подключён к Lumi ✓\n\n${HELP}`, { text: 'Открыть Lumi', url: appUrl() });
  }
  if (/^\/stop(?:@\w+)?$/.test(text)) {
    if (!linked) return reply('Бот и так не подключён.');
    await db.update(telegramLinks).set({ chatId: null, linkedAt: null }).where(eq(telegramLinks.chatId, chatId));
    return reply('Отключил. Напоминания сюда больше не придут. Подключить снова — в настройках Lumi.');
  }
  if (/^\/help(?:@\w+)?$/.test(text)) return reply(HELP);
  if (!linked) return reply('Сначала подключи бота: в Lumi открой «Настройки» → «Telegram» → «Подключить Telegram».');
  if (!text) return reply('Пока понимаю только текст. Напиши, что записать.');
  if (text.startsWith('/')) return reply(`Не знаю такой команды.\n\n${HELP}`);
  // TODO(assist): когда помощник ввода (core/assist.ts) научится нескольким действиям за раз, отдавать фразу ему —
  // «выпил 2 стакана воды и съел банан» станет водой и едой, а не заметкой. Пока — задача или заметка.
  try {
    const r = await captureFor(db, linked.userId, { text: text.slice(0, 2000), source: 'telegram' });
    return reply(`${r.message}${r.kind === 'note' ? '\nЗаметки — в «Планах».' : ''}`, { text: 'Открыть Lumi', url: appUrl('/#plans') });
  } catch (e) {
    return reply(`Не получилось сохранить: ${(e as Error).message || 'ошибка сервера'}. Попробуй ещё раз.`);
  }
}

/* ---------- маршруты ---------- */
export async function telegramRoutes(app: FastifyInstance, { db }: { db: DB }) {
  const view = async (userId: string) => {
    const c = tg(), [l] = await db.select().from(telegramLinks).where(eq(telegramLinks.userId, userId));
    const [p] = await db.select({ s: profiles.settings }).from(profiles).where(eq(profiles.userId, userId));
    return { enabled: !!c, bot: c ? await c.botName() : null, linked: !!l?.chatId, username: l?.chatId ? l.tgUsername : null, channel: channelOf(p?.s as Record<string, any>) };
  };
  app.get('/api/telegram', { preHandler: requireUser }, async req => view(uid(req)));
  app.post('/api/telegram/link', { preHandler: requireUser }, async (req, reply) => {
    const c = tg(); if (!c) return reply.code(404).send({ error: 'Telegram-бот на этом сервере не настроен.' });
    const bot = await c.botName(); if (!bot) return reply.code(503).send({ error: 'Telegram сейчас не отвечает. Попробуй через минуту.' });
    const code = await newLinkCode(db, uid(req));
    return { code, url: `https://t.me/${bot}?start=${code}`, expiresInMin: CODE_TTL_MS / 60e3 };
  });
  app.delete('/api/telegram/link', { preHandler: requireUser }, async req => {
    const chatId = await chatOf(db, uid(req));
    await db.delete(telegramLinks).where(eq(telegramLinks.userId, uid(req)));
    if (chatId) void tg()?.send(chatId, 'Lumi отключён от этого чата. Подключить снова — в настройках приложения.');
    return view(uid(req));
  });
  app.put('/api/telegram/channel', { preHandler: requireUser }, async req => {
    const ch = String((req.body as { channel?: unknown } | undefined)?.channel ?? '');
    if (!['push', 'telegram', 'both'].includes(ch)) throw bad('Куда присылать: push, telegram или both.');
    // как /api/push/settings: под блокировкой строки, чтобы не потерять параллельную правку напоминаний
    await db.transaction(async tx => {
      const [p] = await tx.select({ s: profiles.settings }).from(profiles).where(eq(profiles.userId, uid(req))).for('update');
      const R = { ...(((p?.s ?? {}) as Record<string, any>).remind ?? {}), channel: ch };
      await tx.update(profiles).set({ settings: sql`${profiles.settings} || ${JSON.stringify({ remind: R })}::jsonb` }).where(eq(profiles.userId, uid(req)));
    });
    return view(uid(req));
  });
  // вебхук: Telegram присылает секрет в заголовке; без токена бота маршрута как будто нет
  app.post('/api/telegram/webhook', async (req, reply) => {
    if (!tg()) return reply.code(404).send({ error: 'Нет такого метода.' });
    const secret = webhookSecret();
    const got = String(req.headers['x-telegram-bot-api-secret-token'] ?? '');
    if (secret && (got.length !== secret.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(secret)))) return reply.code(401).send({ error: 'Неверный секрет.' });
    // ошибки не возвращаем Telegram'у 500-й — иначе он будет повторять то же обновление без конца
    try { await handleUpdate(db, (req.body ?? {}) as TgUpdate); } catch (e) { req.log.warn({ err: (e as Error).message }, 'telegram: обновление не обработано'); }
    return { ok: true };
  });
}
