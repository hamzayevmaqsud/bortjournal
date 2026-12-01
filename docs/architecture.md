# Архитектура Lumi (новая версия)

Текущий журнал (`server.js`, `app.js` в корне) работает как раньше, пока новая версия
не догонит его по модулям. Новая версия живёт рядом:

```
apps/api        бэкенд: Fastify + Drizzle + Postgres (TypeScript)
apps/web        фронт: React + Vite
apps/obsidian   плагин Obsidian: присылает конспекты по личному ключу (ADR-0001)
packages/core   общая логика без зависимостей: модули, тарифы, формулы — для API и фронта
docs/           этот файл
```

## Модульный монолит

Один бэкенд, модули — папки `apps/api/src/modules/<модуль>`:

| Модуль | Таблицы |
|---|---|
| food   | food_meals, food_drinks, food_user_foods, food_meal_sets, food_drafts |
| gym    | gym_workouts → gym_workout_exercises → gym_workout_sets, gym_user_exercises, gym_plans, gym_live |
| study  | study_sessions, study_srs, study_quizzes, study_time, study_materials, study_questions, study_answers, study_note_log |
| budget | budget_settings, budget_entries |
| books  | books, book_quotes, book_reading_log |
| plans  | plan_goals, plan_task_series, plan_tasks, plan_notes, plan_dates |
| body   | body_days |
| habits | habits, habit_checks |

Правила (проверяет `test/boundaries.test.ts`):

- Исключения, где ядро работает со всеми таблицами сразу по столбцу `user_id`: выгрузка данных (`core/export.ts`) и «Стереть все записи» (`core/auth.ts`). Так новый модуль не забудется ни в выгрузке, ни в стирании.

- Модуль импортирует только ядро (`src/core`, `src/db`) и **публичный `index.ts`** других модулей.
- `index.ts` модуля экспортирует объект `AppModule` (`src/core/module.ts`): маршруты, перенос из старого журнала и его сверку.
- Все модули зарегистрированы в `src/modules/index.ts`.
- Каждая запись пользователя ссылается на `users` с каскадным удалением — удаление аккаунта удаляет всё.

## Ядро (`src/core`)

- **users, sessions, profiles, activity_weeks** — аккаунт и анкета. Пароль — `scrypt$N$r$p$соль$хеш`, совместим со старым журналом.
- **entitlements** `(user, module, source: free/trial/web/apple/google, expires_at)`. `requireModule()` — preHandler маршрутов модуля, без доступа отвечает 402. Время сравнивает база (`now()`).
- **events** — лента «что и когда»: каждый модуль пишет туда короткую запись (`recordEvents`), одна запись модуля — одно событие вида (`ref_id + kind`). Из неё строятся лента дня, итог недели и выводы между модулями.
- **integrations + raw_samples** — данные с устройств отдельно от ручных записей, с источником и согласием; токены только зашифрованными.
- **push_subscriptions, reminder_log** — напоминания; `reminder_log (user, key, day)` защищает от дублей и при нескольких воркерах.
- **achievements, day_journal** — общее для всех модулей.

## Перенос из старого журнала

```
cd apps/api && npx tsx scripts/import-legacy.ts [--data ../../data] [--user имя] [--db postgres://…]
```

- Идемпотентен: `legacy_id` + `unique(user_id, legacy_id)`, повторный запуск обновляет, а не дублирует.
- По каждому пользователю — одна транзакция; после переноса модули сверяют количества и суммы (ккал, мл, объём, деньги до копейки, страницы, шаги) с источником. Расхождение — откат пользователя целиком.
- Дубли, битые даты и значения вне границ не переносятся молча — попадают в отчёт.

## Принятые решения

- **Postgres без Redis на старте.** Очереди — в Postgres. Разбор фото еды обходится без pg-boss: очередь — сама таблица черновиков приёма (ADR-0002). Redis — когда появится нагрузка, которая его оправдывает.
- **Планировщик напоминаний — отдельный воркер**, не в процессе API: при нескольких репликах он слал бы дубли.
- **Деньги — `numeric(14,2)`**, питание — `double precision`, «нет данных» — `null`, а не 0.
- **Время записи — «ЧЧ:ММ» в поясе пользователя**, день — `date`: записи привязаны к его дню, а не к UTC.
- **Файлы (обложки, фото) — во внешнем хранилище** (S3-совместимом), в базе только ключ: реплики без состояния.

## Критерий готовности веба

1. Модули разделены, границы проверяются тестом. ✓
2. Postgres, версионируемые миграции, перенос старых данных со сверкой. ✓
3. API модулей + авторизация + entitlements на маршрутах. ◐ вход, «Сегодня», еда (вода, удаление), задачи
4. Фронт на React: все текущие разделы, телефон в первую очередь. ◐ «Сегодня», «Еда», лист «Записать»
5. Воркер: напоминания, распознавание фото, генерация вопросов. ◐ фото еды в фоне (этап 1); PDF, вопросы с вариантами и напоминания — этап 2
6. Приватность: экспорт, полное удаление аккаунта, согласие на интеграции.
7. Бэкапы с регулярной проверкой восстановления, CI (lint, typecheck, тесты, миграции отдельной джобой).
8. Оплата (Paddle / Lemon Squeezy) — когда решится вопрос с юрлицом; до этого entitlements `free`.

После пунктов 1–7 — первые пользователи, параллельно мобильное приложение (Capacitor поверх `apps/web`).

## Воркер

Фоновые задания идут отдельным процессом (`apps/api/src/worker.ts`), чтобы долгие вызовы ИИ не занимали API.

- Модуль объявляет `AppModule.work(db, at?)` — «обработать всё, чему пора, один раз». Воркер по кругу вызывает его у всех модулей, раз в 2 секунды, если делать нечего.
- Очереди живут в таблицах модулей и забираются через `for update skip locked`: несколько воркеров безопасны.
- Сейчас работает одно задание: **черновик приёма** (`food_drafts`) — фото еды, которое человек отправил и не ждёт на экране. Состояния `queued → working → ready | failed`, три попытки с паузой 30 с и 2 мин, зависший больше 5 минут в `working` снова берётся в работу. Готовый — Web Push «Фото разобрано» со ссылкой `/#food?draft=<id>`.
- Без воркера фото так и останется «разбирается…»: API только ставит черновик в очередь.
- В тестах воркер не запускается: тест вызывает `runJobsOnce(db, at?)` между запросами и может прокрутить время вперёд.

## Плагин Obsidian

Конспекты из Obsidian присылает плагин (`apps/obsidian`), а не сервер читает диск (ADR-0001).

- Ключ вида `obsidian` (`bjo_…`) создаётся в профиле, плагин шлёт его в `Authorization: Bearer`. Маршруты — `/api/study/obsidian/{notes,rename,status}` (`modules/study/obsidian-sync.ts`).
- Заметка = конспект `kind 'obsidian'`, `source` = путь в хранилище. Удаление ставит `archived_at`: конспект пропадает из списка и вопросов, история ответов цела; та же заметка, присланная снова, оживает.
- При обновлении текста сравниваются разделы `##`: дописанные и изменённые пишутся в `study_note_log`, одна запись на конспект в день.
- Если у человека нет чтения с диска (`OBSIDIAN_VAULT`), обзор, читалка и поиск «Учёбы» берут заметки из базы. Чтение с диска остаётся, пока владелец не подтвердит плагин в работе.
- Сборка: `npm run build -w @bortjournal/obsidian` кладёт `main.js` и `manifest.json` в `apps/obsidian/dist` и в `apps/web/public/obsidian` — оттуда их скачивают по ссылке из профиля. Логика синхронизации (`src/sync.ts`) не зависит от Obsidian и покрыта тестами.

## Google Календарь

Спека: `.scratch/google-calendar/spec.md`. Код: `apps/api/src/core/gcal.ts`.

- Подключение — OAuth Google с правами `calendar.app.created` и `calendar.events.readonly`. Ключи те же, что для входа через Google. В Google Cloud Console нужно добавить адрес возврата `<PUBLIC_URL>/api/integrations/google-calendar/callback` и включить Google Calendar API.
- Токены и id календаря «Lumi» — в `integrations.secret_enc`, AES-256-GCM (`core/secret-box.ts`). Ключ — `INTEGRATIONS_KEY` или файл `data/integrations.key`; без ключа токены не расшифровать, его нужно бэкапить вместе с базой.
- Модули отдают пункты календаря через `AppModule.calendarItems`; сейчас это задачи с датой (plans) и тренировки по плану на две недели (gym).
- Воркер раз в 5 минут сверяет пункты с событиями календаря «Lumi» по отпечатку (`gcal_links`) и забирает события основного календаря в `gcal_events`. «Сегодня» отдаёт их полем `calendar`, лента дня рисует дорожку «Календарь».

## Telegram-бот

Код: `apps/api/src/core/telegram.ts`, таблица `telegram_links` (миграция `0024_telegram`). Без `TELEGRAM_BOT_TOKEN` всё выключено: раздела в настройках нет, вебхук отвечает 404.

- **Привязка.** «Настройки» → «Telegram» → «Подключить Telegram»: сервер создаёт одноразовый код (15 минут, в базе только хеш) и ссылку `https://t.me/<бот>?start=<код>`. Бот получает `/start <код>` и привязывает чат. Один чат — один аккаунт. Отключить — кнопкой в настройках или `/stop` в боте; заблокированный бот отвязывается сам при первой неудачной отправке.
- **Напоминания.** `remindTick` (core/reminders.ts) обходит и владельцев устройств с Web Push, и привязанные чаты; те же напоминания, те же выключатели и тот же `reminder_log`. Куда слать — `settings.remind.channel`: `push`, `telegram` или `both` (по умолчанию). Выбран Telegram, но он не привязан — остаётся push.
- **Ввод.** Любое текстовое сообщение боту — через `captureFor` (modules/plans, тот же путь, что «Записать голосом»): задача или заметка; ответ — что сохранено и кнопка «Открыть Lumi». TODO: отдавать фразу помощнику ввода (core/assist.ts), когда он научится нескольким действиям.
- **Вебхук** `POST /api/telegram/webhook` проверяет заголовок `X-Telegram-Bot-Api-Secret-Token` (`TELEGRAM_WEBHOOK_SECRET` или производный от токена). Хост из `PUBLIC_URL` должен быть в `ALLOWED_HOSTS`.
- **Запуск:** BotFather → `/newbot` → токен в `.env` (`TELEGRAM_BOT_TOKEN`, по желанию `TELEGRAM_BOT_USERNAME`) → перезапуск API → `cd apps/api && npx tsx scripts/telegram-setup.ts` (вебхук и команды бота). Без публичного https-адреса: `npx tsx scripts/telegram-setup.ts --delete`, затем `npx tsx scripts/telegram-poll.ts`.

## Локальный запуск

```
brew services start postgresql@17
createdb bortjournal && createdb bortjournal_test
npm install
npm run db:migrate
npm test            # тесты пересоздают только базу bortjournal_test
npm run api:dev     # http://127.0.0.1:4000/health
npm run worker:dev  # фоновые задания, рядом с API
```

## Как сейчас запущено на Mac (пробная версия)

- `com.bortjournal.next` (LaunchAgent) — API + собранный фронт на `127.0.0.1:4000`, база `bortjournal`.
  Лог: `~/Library/Logs/bortjournal-next.log`. Перезапуск: `launchctl kickstart -k gui/$(id -u)/com.bortjournal.next`.
- **Воркер — нужен второй LaunchAgent**, например `com.bortjournal.worker` с `npm run worker` в корне репо
  (тот же `.env`, лог `~/Library/Logs/bortjournal-worker.log`). Без него фото еды не разберутся.
- Tailscale: `https://<mac>.ts.net:8443` → `:4000` (новая), `https://<mac>.ts.net` → `:3333` (старая).
- **Данные новой версии — копия на момент переноса.** Записи в новой версии не попадают в старую.
  Освежить копию из старой: `cd apps/api && npx tsx scripts/import-legacy.ts` (обновляет, не дублирует).
- После правок фронта: `cd apps/web && npx vite build` — API раздаёт `apps/web/dist` сразу.
- Базы: `bortjournal` — пробная с вашими данными, `bortjournal_test` — автотесты (пересоздаётся),
  `bortjournal_e2e` — ручные проверки в браузере на тестовом наборе.
