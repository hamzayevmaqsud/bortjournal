/**
 * Бот без публичного адреса (разработка): забирает сообщения через getUpdates и обрабатывает так же, как вебхук.
 * Вебхук при этом должен быть снят: npx tsx scripts/telegram-setup.ts --delete
 *   cd apps/api && npx tsx scripts/telegram-poll.ts
 */
import { loadEnv } from '../src/core/env.js';
loadEnv();
const { connect } = await import('../src/db/index.js');
const { handleUpdate } = await import('../src/core/telegram.js');
const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) { console.error('Нет TELEGRAM_BOT_TOKEN в .env'); process.exit(1); }
const { db, pool } = connect(process.env.DATABASE_URL);
let offset = 0, stop = false;
process.on('SIGINT', () => { stop = true; });
console.log('Жду сообщений боту… (Ctrl+C — выход)');
while (!stop) {
  try {
    const r = await (await fetch(`https://api.telegram.org/bot${token}/getUpdates`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offset, timeout: 25, allowed_updates: ['message'] }), signal: AbortSignal.timeout(35000) })).json() as { ok: boolean; result?: Array<{ update_id: number }>; description?: string };
    if (!r.ok) { console.error(r.description); await new Promise(ok => setTimeout(ok, 5000)); continue; }
    for (const u of r.result ?? []) { offset = u.update_id + 1; const said = await handleUpdate(db, u as any); if (said) console.log(`→ ${said.split('\n')[0]}`); }
  } catch (e) { if (!stop) { console.error((e as Error).message); await new Promise(ok => setTimeout(ok, 3000)); } }
}
await pool.end();
