CREATE TABLE "budget_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"icon" text NOT NULL,
	"color" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_cat_kind_ck" CHECK ("budget_categories"."kind" in ('in', 'out'))
);
--> statement-breakpoint
CREATE TABLE "budget_recurring" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"category" text NOT NULL,
	"day_of_month" smallint NOT NULL,
	"start_day" date NOT NULL,
	"end_day" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_rec_day_ck" CHECK ("budget_recurring"."day_of_month" between 1 and 31),
	CONSTRAINT "budget_rec_amount_ck" CHECK ("budget_recurring"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "budget_recurring_marks" (
	"recurring_id" uuid NOT NULL,
	"month" text NOT NULL,
	"status" text NOT NULL,
	"entry_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_recurring_marks_recurring_id_month_pk" PRIMARY KEY("recurring_id","month"),
	CONSTRAINT "budget_mark_status_ck" CHECK ("budget_recurring_marks"."status" in ('paid', 'skip'))
);
--> statement-breakpoint
ALTER TABLE "budget_categories" ADD CONSTRAINT "budget_categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_recurring" ADD CONSTRAINT "budget_recurring_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_recurring_marks" ADD CONSTRAINT "budget_recurring_marks_recurring_id_budget_recurring_id_fk" FOREIGN KEY ("recurring_id") REFERENCES "public"."budget_recurring"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_recurring_marks" ADD CONSTRAINT "budget_recurring_marks_entry_id_budget_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."budget_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "budget_categories_key_uq" ON "budget_categories" USING btree ("user_id","kind","key");--> statement-breakpoint
CREATE INDEX "budget_recurring_user_idx" ON "budget_recurring" USING btree ("user_id");--> statement-breakpoint
-- свои категории: у кого уже есть бюджет — категории по умолчанию и все ключи из прошлых операций; операции не меняются (ключ тот же)
WITH d(kind, key, name, icon, color, sort) AS (VALUES
  ('out', 'food', 'Продукты', '🛒', '#D9622B', 0), ('out', 'cafe', 'Кафе', '☕', '#B5891E', 1), ('out', 'transport', 'Транспорт', '🚌', '#4D7B78', 2),
  ('out', 'home', 'Дом', '🏠', '#2F3B4F', 3), ('out', 'health', 'Здоровье', '💊', '#3C5B38', 4), ('out', 'clothes', 'Одежда', '👕', '#8E2F22', 5),
  ('out', 'fun', 'Развлечения', '🎬', '#C0794F', 6), ('out', 'gifts', 'Подарки', '🎁', '#B0476B', 7), ('out', 'phone', 'Связь', '📱', '#5B6FA8', 8),
  ('out', 'other', 'Другое', '📦', '#A19682', 9), ('out', 'shop', 'Покупки', '🛍️', '#8E2F22', 10),
  ('in', 'salary', 'Зарплата', '💼', '#3C5B38', 0), ('in', 'side', 'Подработка', '💻', '#4D7B78', 1), ('in', 'gift', 'Подарок', '🎁', '#B5891E', 2), ('in', 'other', 'Другое', '💰', '#A19682', 3)
), u AS (SELECT user_id FROM budget_settings UNION SELECT DISTINCT user_id FROM budget_entries)
INSERT INTO budget_categories (user_id, kind, key, name, icon, color, sort)
SELECT u.user_id, d.kind, d.key, d.name, d.icon, d.color, d.sort FROM u CROSS JOIN d
WHERE d.key <> 'shop' OR EXISTS (SELECT 1 FROM budget_entries e WHERE e.user_id = u.user_id AND e.kind = 'out' AND e.category = 'shop')
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO budget_categories (user_id, kind, key, name, icon, color, sort)
SELECT DISTINCT e.user_id, e.kind, e.category, left(e.category, 30), '📦', '#A19682', 100 FROM budget_entries e
ON CONFLICT DO NOTHING;
