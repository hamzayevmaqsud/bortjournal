import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { APP_VERSION } from '@bortjournal/core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { freshDb } from './db.js';

let conn: Awaited<ReturnType<typeof freshDb>>;
beforeAll(async () => { process.env.NODE_ENV = 'test'; conn = await freshDb(); }, 60000);
afterAll(async () => { await conn?.pool.end(); });

it('/health отвечает, когда база доступна', async () => {
  const app = await buildApp({ db: conn.db });
  const r = await app.inject({ method: 'GET', url: '/health' });
  expect(r.statusCode).toBe(200);
  expect(r.json()).toEqual({ ok: true, version: APP_VERSION });   // по версии видно, что выкачено
  await app.close();
});

// карты исходников наружу не отдаются, даже если остались в сборке
it.runIf(fs.existsSync(fileURLToPath(new URL('../../web/dist', import.meta.url))))('*.js.map — 404', async () => {
  const app = await buildApp({ db: conn.db, serveWeb: true });
  expect((await app.inject({ method: 'GET', url: '/assets/index.js.map' })).statusCode).toBe(404);
  expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(200);
  await app.close();
});

const hasDist = fs.existsSync(fileURLToPath(new URL('../../web/dist/index.html', import.meta.url)));

// экраны приложения (/, /m, ссылки с #) — страница приложения; файла нет — честная 404, а не index.html
it.runIf(hasDist)('404: файлы и /api — нет, экраны приложения — есть', async () => {
  const app = await buildApp({ db: conn.db, serveWeb: true });
  for (const url of ['/', '/m', '/m/', '/?mode=signup', '/some-screen']) {
    const r = await app.inject({ method: 'GET', url });
    expect(r.statusCode, url).toBe(200);
    expect(r.body, url).toContain('<div id="root">');
  }
  for (const url of ['/wp-login.php', '/assets/index-old.js', '/lumi/logo/9-400.webp', '/nope.html', '/favicon.ico?x=1']) {
    const r = await app.inject({ method: 'GET', url });
    expect(r.statusCode, url).toBe(404);
    expect(r.headers['content-type'], url).toContain('text/html');
    expect(r.body, url).toContain('Страница не найдена');
    expect(r.body, url).not.toContain('<div id="root">');
  }
  const api = await app.inject({ method: 'GET', url: '/api/no-such-thing' });
  expect(api.statusCode).toBe(404);
  expect(api.json()).toEqual({ error: 'Нет такого метода.' });
  expect((await app.inject({ method: 'POST', url: '/some-screen' })).statusCode).toBe(404);
  await app.close();
});

it.runIf(hasDist)('robots.txt и sitemap.xml на месте', async () => {
  const app = await buildApp({ db: conn.db, serveWeb: true });
  const robots = await app.inject({ method: 'GET', url: '/robots.txt' });
  expect(robots.statusCode).toBe(200);
  expect(robots.body).toContain('Disallow: /api/');
  expect(robots.body).toContain('Sitemap: https://lumi-journal.com/sitemap.xml');
  const map = await app.inject({ method: 'GET', url: '/sitemap.xml' });
  expect(map.statusCode).toBe(200);
  for (const p of ['/', '/privacy.html', '/terms.html', '/about.html']) expect(map.body).toContain(`<loc>https://lumi-journal.com${p}</loc>`);
  await app.close();
});

// картинки и значки — месяц из кэша; сборка — навсегда; страница и service worker — всегда сверяются
it.runIf(hasDist)('кэш статики и Permissions-Policy', async () => {
  const app = await buildApp({ db: conn.db, serveWeb: true });
  const long = 'public, max-age=2592000, stale-while-revalidate=86400';
  for (const url of ['/lumi/logo/1-400.webp?v=up', '/lumi/posters/1-240.webp', '/og.jpg', '/icon-192.png', '/apple-touch-icon.png', '/favicon.svg']) {
    const r = await app.inject({ method: 'GET', url });
    expect(r.statusCode, url).toBe(200);
    expect(r.headers['cache-control'], url).toBe(long);
  }
  for (const url of ['/', '/sw.js', '/index.html']) expect((await app.inject({ method: 'GET', url })).headers['cache-control'], url).toBe('no-cache');
  const home = await app.inject({ method: 'GET', url: '/' });
  expect(home.headers['permissions-policy']).toBe('camera=(self), microphone=(self), geolocation=()');
  // шрифты свои — внешних адресов в политике больше нет
  expect(String(home.headers['content-security-policy'])).not.toContain('fonts.g');
  await app.close();
});
