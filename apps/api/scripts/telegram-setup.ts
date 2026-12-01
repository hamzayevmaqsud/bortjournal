/**
 * Подключить вебхук Telegram-бота: Telegram будет присылать сообщения на <PUBLIC_URL>/api/telegram/webhook
 * с секретом в заголовке (TELEGRAM_WEBHOOK_SECRET или производный от токена — тот же, что проверяет сервер).
 *   cd apps/api && npx tsx scripts/telegram-setup.ts          — поставить вебхук
 *   cd apps/api && npx tsx scripts/telegram-setup.ts --delete — снять (например, чтобы работал telegram-poll.ts)
 */
import { loadEnv } from '../src/core/env.js';
import { webhookSecret } from '../src/core/telegram.js';

loadEnv();
const token = process.env.TELEGRAM_BOT_TOKEN, base = (process.env.PUBLIC_URL ?? '').replace(/\/$/, '');
if (!token) { console.error('Нет TELEGRAM_BOT_TOKEN в .env'); process.exit(1); }
const call = async (method: string, body: unknown) => (await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
if (process.argv.includes('--delete')) console.log(await call('deleteWebhook', {}));
else {
  if (!/^https:\/\//.test(base)) { console.error('Нужен PUBLIC_URL с https:// — Telegram шлёт вебхук только на https'); process.exit(1); }
  console.log(await call('setWebhook', { url: `${base}/api/telegram/webhook`, secret_token: webhookSecret(), allowed_updates: ['message'] }));
  console.log(await call('setMyCommands', { commands: [{ command: 'help', description: 'Что умеет бот' }, { command: 'stop', description: 'Отключить бота от Lumi' }] }));
}
