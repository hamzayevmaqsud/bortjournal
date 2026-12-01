/**
 * HTTP-сервер. buildApp собирает приложение из ядра и модулей — его же используют тесты.
 * Состояния в процессе нет (сессии и данные — в Postgres), поэтому реплик может быть несколько.
 * Если собран фронт (apps/web/dist), сервер раздаёт и его — один адрес для телефона.
 */
import { APP_VERSION } from '@bortjournal/core';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { and, eq, sql } from 'drizzle-orm';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { authRoutes, sessionHook } from './core/auth.js';
import { billingRoutes } from './core/billing.js';
import { demoRoutes } from './core/demo.js';
import { HttpError } from './core/http.js';
import { proxyTrust } from './core/client-ip.js';
import { profileRoutes } from './core/profile.js';
import { goalRoutes } from './core/goal.js';
import { exportRoutes } from './core/export.js';
import { tokenRoutes } from './core/tokens.js';
import { gcalRoutes } from './core/gcal.js';
import { aiQuotaRoutes } from './core/ai-quota.js';
import { assistRoutes } from './core/assist.js';
import { adminRoutes } from './core/admin.js';
import { resetRoutes } from './core/reset.js';
import { lookRoutes } from './core/looks.js';
import { oauthRoutes } from './core/oauth.js';
import { reminderRoutes, startReminders } from './core/reminders.js';
import { statsRoutes } from './core/stats.js';
import { insightsRoutes } from './core/insights.js';
import { todayRoutes } from './core/today.js';
import { telegramRoutes } from './core/telegram.js';
import { connect, type DB } from './db/index.js';
import { MODULES_LIST } from './modules/index.js';
import { idempotency } from './core/schema.js';

const WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url));
const CSP = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "font-src 'self'",
  "img-src 'self' data: blob:", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"].join('; ');
// картинки входа, превью ссылки и значки меняются редко (новые — под новым ?v= или именем): месяц из кэша, потом ещё сутки — старая, пока качается новая
const LONG = 'public, max-age=2592000, stale-while-revalidate=86400';
const longCached = (f: string) => f.includes('/lumi/') || /\/(og\.jpg|favicon\.svg|apple-touch-icon\.png|icon-\d+\.png)$/.test(f);
// честная 404 для файлов, которых нет: поисковик и браузер не получают вместо них страницу приложения
const NOT_FOUND_PAGE = '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>Страница не найдена — Lumi</title><link rel="stylesheet" href="/legal.css"></head>'
  + '<body><main><a class="back" href="/">← Lumi</a><h1>Страница не найдена</h1><p class="muted">Такой страницы нет — возможно, ссылка устарела или в ней опечатка.</p><p><a href="/">Открыть Lumi</a></p></main></body></html>';
// принимаем только свои адреса: защита от подмены Host (DNS rebinding)
const hostOk = (host = '') => { const h = host.replace(/:\d+$/, '').toLowerCase(); return h === 'localhost' || h === '127.0.0.1' || h.endsWith('.ts.net') || (process.env.ALLOWED_HOSTS ?? '').split(',').map(s => s.trim()).includes(h); };

export async function buildApp({ db, serveWeb = fs.existsSync(WEB_DIST) }: { db: DB; serveWeb?: boolean }) {
  // чьим X-Forwarded-For верить — TRUST_PROXY (core/client-ip.ts); та же функция нужна лимитам по адресу
  const trust = proxyTrust();
  const app = Fastify({ logger: process.env.NODE_ENV === 'test' ? false : { level: process.env.LOG_LEVEL ?? 'info' }, bodyLimit: 1_000_000, trustProxy: trust });
  app.decorate('proxyTrust', trust);

  app.addHook('onRequest', async (req, reply) => {
    if (!hostOk(req.headers.host)) return reply.code(421).send({ error: 'Неизвестный адрес.' });
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer').header('X-Frame-Options', 'DENY')
      // камера и микрофон — фото еды и голос, только у себя; местоположение не нужно
      .header('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    if ((err as { statusCode?: number }).statusCode && (err as { statusCode: number }).statusCode < 500) return reply.code((err as { statusCode: number }).statusCode).send({ error: 'Неверный запрос.' });
    app.log.error(err);
    return reply.code(500).send({ error: 'Ошибка сервера. Попробуй ещё раз.' });
  });

  // живость и готовность: база отвечает — можно принимать трафик
  app.get('/health', async (_req, reply) => {
    try { await db.execute(sql`select 1`); return { ok: true, version: APP_VERSION }; }
    catch { return reply.code(503).send({ ok: false }); }
  });

  app.addHook('preHandler', sessionHook(db));
  // повтор записи с тем же Idempotency-Key (телефон отправил из очереди, а первый ответ потерялся) — отдаём прежний ответ.
  // Ключ занимается в базе до выполнения: одновременный дубль не создаст вторую запись, перезапуск сервера ключи не теряет
  const idemKey = (req: { method: string; headers: Record<string, unknown>; userId?: string }) => {
    const k = req.headers['idempotency-key'];
    return req.method !== 'GET' && req.userId && typeof k === 'string' && k.length <= 100 ? `${req.userId}:${k}` : null;
  };
  app.addHook('preHandler', async (req, reply) => {
    const k = idemKey(req as any); if (!k) return;
    let took = await db.insert(idempotency).values({ key: k }).onConflictDoNothing().returning({ key: idempotency.key });
    // ключ занят дольше 2 минут без ответа — процесс умер посреди запроса; забираем, иначе очередь телефона встанет навсегда
    if (!took.length) took = await db.update(idempotency).set({ createdAt: new Date() }).where(and(eq(idempotency.key, k), eq(idempotency.status, 0), sql`${idempotency.createdAt} < now() - interval '2 minutes'`)).returning({ key: idempotency.key });
    if (took.length) { (req as any).idemOwner = true; if (Math.random() < 0.01) await db.delete(idempotency).where(sql`${idempotency.createdAt} < now() - interval '2 days'`); return; }
    const [hit] = await db.select().from(idempotency).where(eq(idempotency.key, k));
    if (hit && hit.status > 0) return reply.code(hit.status).header('Content-Type', 'application/json; charset=utf-8').header('Idempotent-Replay', '1').send(hit.body ?? '{}');
    return reply.code(409).header('Idempotent-Replay', '1').send({ error: 'Эта запись уже отправляется.' });
  });
  app.addHook('onSend', async (req, reply, payload) => {
    const k = idemKey(req as any);
    if (k && (req as any).idemOwner) {
      // ошибка сервера — ключ освобождаем, чтобы повтор мог пройти; иначе запоминаем ответ
      if (reply.statusCode >= 500) await db.delete(idempotency).where(eq(idempotency.key, k));
      else await db.update(idempotency).set({ status: reply.statusCode, body: typeof payload === 'string' ? payload : null }).where(eq(idempotency.key, k));
    }
    return payload;
  });
  await app.register(async scope => { await authRoutes(scope, { db }); await demoRoutes(scope, { db }); await todayRoutes(scope, { db }); await billingRoutes(scope, { db }); await profileRoutes(scope, { db }); await goalRoutes(scope, { db }); await statsRoutes(scope, { db }); await insightsRoutes(scope, { db }); await reminderRoutes(scope, { db }); await exportRoutes(scope, { db }); await tokenRoutes(scope, { db }); await gcalRoutes(scope, { db }); await aiQuotaRoutes(scope, { db }); await assistRoutes(scope, { db }); await adminRoutes(scope, { db }); await resetRoutes(scope, { db }); await lookRoutes(scope, { db }); await telegramRoutes(scope, { db }); });
  // вход через Google и Apple — своя область: ей нужен разбор форм (Apple отвечает POST-формой)
  await app.register(async scope => { await oauthRoutes(scope, { db }); });
  for (const m of MODULES_LIST) if (m.routes) await app.register(async scope => { await m.routes!(scope, { db }); }, { prefix: `/api/${m.name}` });

  if (serveWeb) {
    // карты исходников (если остались от старой сборки) не раздаём
    app.addHook('onRequest', async (req, reply) => { if (/\.map(\?|$)/.test(req.url) && !req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Нет такого файла.' }); });
    await app.register(fastifyStatic, { root: WEB_DIST, setHeaders: (res, path) => {
      const file = path.replace(/\\/g, '/');
      if (file.endsWith('.html')) { res.header('Content-Security-Policy', CSP); res.header('Cache-Control', 'no-cache'); }
      else if (file.endsWith('sw.js') || file.endsWith('.webmanifest')) res.header('Cache-Control', 'no-cache');
      else if (file.includes('/assets/')) res.header('Cache-Control', 'public, max-age=31536000, immutable');
      else if (longCached(file)) res.header('Cache-Control', LONG);
    } });
    // приложение одностраничное: путь без расширения (/, /m, ссылки с #…) — экран фронта;
    // файл, которого нет (с расширением), и любой не-GET — честная 404; неизвестный /api — 404 в JSON
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0]!;
      if (/^\/api(\/|$)/.test(path)) return reply.code(404).send({ error: 'Нет такого метода.' });
      if ((req.method !== 'GET' && req.method !== 'HEAD') || /\.[\w-]+$/.test(path)) return reply.code(404).header('Content-Security-Policy', CSP).header('Cache-Control', 'no-cache').type('text/html; charset=utf-8').send(NOT_FOUND_PAGE);
      return reply.header('Content-Security-Policy', CSP).header('Cache-Control', 'no-cache').sendFile('index.html');
    });
  }
  return app;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  (await import('./core/env.js')).loadEnv();
  // строку подключения берём после loadEnv: DATABASE_URL из .env читается при запуске, а не при импорте модуля
  const { db } = connect(process.env.DATABASE_URL);
  const app = await buildApp({ db });
  await app.listen({ port: Number(process.env.API_PORT ?? 4000), host: process.env.API_HOST ?? '127.0.0.1' });
  if (process.env.REMINDERS !== 'off') startReminders(db, m => app.log.error(m));
}
