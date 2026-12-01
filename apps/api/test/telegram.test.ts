/** Telegram-бот: привязка по одноразовому коду, /stop и «Отключить», запись сообщением, напоминания по каналу. Клиент Telegram — поддельный, в сеть не ходим */
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { localNow } from '@bortjournal/core';
import { hashPassword } from '../src/core/auth.js';
import { grant, grantFree } from '../src/core/entitlements.js';
import { remindTick } from '../src/core/reminders.js';
import { setTelegramClient, type TgClient } from '../src/core/telegram.js';
import * as s from '../src/schema.js';
import { buildApp } from '../src/server.js';
import { freshDb } from './db.js';

process.env.VAPID_FILE = path.join(os.tmpdir(), `bj-vapid-tg-${process.pid}.json`);
const SECRET = 'test-secret_123';

let conn: Awaited<ReturnType<typeof freshDb>>, app: Awaited<ReturnType<typeof buildApp>>, cookie = '', uid = '';
const sent: Array<{ chatId: string; text: string; button?: { text: string; url: string } }> = [];
let blocked = false;
const fake: TgClient = {
  async send(chatId, text, opts) { if (blocked) return { ok: false, gone: true }; sent.push({ chatId, text, button: opts?.button }); return { ok: true, gone: false }; },
  async botName() { return 'lumi_test_bot'; }
};
const H = { host: 'localhost' }, TZ = 180, today = localNow(TZ).day;
const at = (hm: string) => Date.parse(`${today}T${hm}:00Z`) - TZ * 60e3;
const req = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as any, headers: { ...H, cookie } });
let upd = 0;
const hook = (text: string, chat = 777, secret = SECRET) => app.inject({ method: 'POST', url: '/api/telegram/webhook', headers: { ...H, 'x-telegram-bot-api-secret-token': secret },
  payload: { update_id: ++upd, message: { text, chat: { id: chat, type: 'private' }, from: { username: 'hamza' } } } });
const last = () => sent[sent.length - 1]!;

beforeAll(async () => {
  delete process.env.GEMINI_API_KEY;
  process.env.TELEGRAM_WEBHOOK_SECRET = SECRET;
  process.env.PUBLIC_URL = 'https://lumi.example';
  conn = await freshDb();
  const [u] = await conn.db.insert(s.users).values({ username: 'tg', passwordHash: await hashPassword('secret12'), tzOffset: TZ }).returning();
  await conn.db.insert(s.profiles).values({ userId: u!.id, heightCm: 180, settings: { water: 2000 } });
  uid = u!.id; await grantFree(conn.db, u!.id); await grant(conn.db, u!.id, 'pro', 'free');
  app = await buildApp({ db: conn.db, serveWeb: false });
  cookie = String((await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { username: 'tg', password: 'secret12' } })).headers['set-cookie']).split(';')[0]!;
}, 60000);
afterAll(async () => { setTelegramClient(null); delete process.env.TELEGRAM_WEBHOOK_SECRET; delete process.env.PUBLIC_URL; await app?.close(); await conn?.pool.end(); });

describe('Telegram-бот', () => {
  it('без токена всё выключено: настройки говорят «нет», привязка и вебхук — 404', async () => {
    setTelegramClient(null); delete process.env.TELEGRAM_BOT_TOKEN;
    expect((await req('GET', '/api/telegram')).json()).toMatchObject({ enabled: false, linked: false });
    expect((await req('POST', '/api/telegram/link')).statusCode).toBe(404);
    expect((await hook('/start x')).statusCode).toBe(404);
    setTelegramClient(fake);
  });

  it('привязка: код → ссылка t.me → /start <код>; повторно код не работает', async () => {
    const r = (await req('POST', '/api/telegram/link')).json();
    expect(r.url).toBe(`https://t.me/lumi_test_bot?start=${r.code}`);
    expect(r.code).toMatch(/^[A-Za-z0-9_-]{16}$/);
    // чужой секрет — 401, обновление не обработано
    expect((await hook(`/start ${r.code}`, 777, 'wrong')).statusCode).toBe(401);
    expect((await hook('/start bogus')).json()).toEqual({ ok: true });
    expect(last().text).toMatch(/устарела/);
    await hook(`/start ${r.code}`);
    expect(last()).toMatchObject({ chatId: '777', button: { url: 'https://lumi.example/#today' } });
    expect(last().text).toMatch(/подключён/);
    expect((await req('GET', '/api/telegram')).json()).toMatchObject({ enabled: true, bot: 'lumi_test_bot', linked: true, username: 'hamza', channel: 'both' });
    await hook(`/start ${r.code}`, 888);
    expect(last()).toMatchObject({ chatId: '888' });
    expect(last().text).toMatch(/устарела/);
  });

  it('сообщение боту — заметка (без ИИ) и ответ со ссылкой; незнакомому чату — как подключить', async () => {
    await hook('Купить молоко');
    expect(last().text).toMatch(/Заметка записана: «Купить молоко»/);
    expect(last().button?.url).toBe('https://lumi.example/#plans');
    const [n] = await conn.db.select().from(s.notes).where(eq(s.notes.userId, uid));
    expect(n).toMatchObject({ text: 'Купить молоко', source: 'telegram' });
    await hook('Привет', 999);
    expect(last()).toMatchObject({ chatId: '999' });
    expect(last().text).toMatch(/Сначала подключи/);
    expect((await conn.db.select().from(s.notes)).length).toBe(1);
  });

  it('напоминания: both — и push, и Telegram; push — только устройства; telegram — сюда', async () => {
    await req('POST', '/api/plans/tasks', { title: 'Позвонить', day: today, time: '13:30' });
    sent.length = 0;
    // устройств с Web Push нет — всё равно уходит в Telegram
    expect(await remindTick(conn.db, at('13:40'))).toBeGreaterThanOrEqual(1);
    expect(sent.map(m => m.text).join('\n')).toMatch(/Позвонить/);
    expect(sent[0]!.button?.url).toMatch(/^https:\/\/lumi\.example\/#/);
    // ко времени отправлено — следом вода (как у push); дальше повторов нет
    expect(await remindTick(conn.db, at('13:41'))).toBe(1);
    expect(last().text).toMatch(/воды/);
    const n = sent.length;
    expect(await remindTick(conn.db, at('13:45'))).toBe(0);
    expect(sent.length).toBe(n);
    // выпил норму — вода больше не напоминает, дальше проверяем только задачи
    await req('POST', '/api/food/drinks', { day: today, time: '13:50', type: 'water', ml: 2500 });
    expect((await req('PUT', '/api/telegram/channel', { channel: 'push' })).json().channel).toBe('push');
    expect((await req('PUT', '/api/telegram/channel', { channel: 'smoke' })).statusCode).toBe(400);
    await req('POST', '/api/plans/tasks', { title: 'Вечер', day: today, time: '20:00' });
    expect(await remindTick(conn.db, at('20:05'))).toBe(0);
    expect(sent.length).toBe(n);
    // выключатели напоминаний действуют и на Telegram
    await req('PUT', '/api/telegram/channel', { channel: 'telegram' });
    await req('PUT', '/api/push/settings', { kinds: { tasks: false } });
    expect(await remindTick(conn.db, at('20:06'))).toBe(0);
    await req('PUT', '/api/push/settings', { kinds: { tasks: true } });
    expect(await remindTick(conn.db, at('20:07'))).toBe(1);
    expect(last().text).toMatch(/Вечер/);
  });

  it('бот заблокирован — привязка снимается сама', async () => {
    await req('POST', '/api/plans/tasks', { title: 'Ночь', day: today, time: '22:00' });
    blocked = true;
    expect(await remindTick(conn.db, at('22:05'))).toBe(0);
    blocked = false;
    expect((await req('GET', '/api/telegram')).json().linked).toBe(false);
  });

  it('/stop отключает, «Отключить» в приложении — тоже', async () => {
    const r = (await req('POST', '/api/telegram/link')).json();
    await hook(`/start ${r.code}`);
    expect((await req('GET', '/api/telegram')).json().linked).toBe(true);
    await hook('/stop');
    expect(last().text).toMatch(/Отключил/);
    expect((await req('GET', '/api/telegram')).json().linked).toBe(false);
    const r2 = (await req('POST', '/api/telegram/link')).json();
    await hook(`/start ${r2.code}`);
    expect((await req('DELETE', '/api/telegram/link')).json().linked).toBe(false);
    await hook('Ещё заметка');
    expect(last().text).toMatch(/Сначала подключи/);
  });
});
