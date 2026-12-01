CREATE TABLE "plan_dates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"month" smallint NOT NULL,
	"day" smallint NOT NULL,
	"year" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_dates_md_ck" CHECK ("plan_dates"."month" between 1 and 12 and "plan_dates"."day" between 1 and 31)
);
--> statement-breakpoint
ALTER TABLE "plan_notes" ADD COLUMN "day" date;--> statement-breakpoint
ALTER TABLE "plan_notes" ADD COLUMN "until" date;--> statement-breakpoint
ALTER TABLE "plan_notes" ADD COLUMN "color" text;--> statement-breakpoint
ALTER TABLE "plan_task_series" ADD COLUMN "minutes" integer;--> statement-breakpoint
ALTER TABLE "plan_tasks" ADD COLUMN "minutes" integer;--> statement-breakpoint
ALTER TABLE "habits" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "habits" ADD COLUMN "days" integer[];--> statement-breakpoint
ALTER TABLE "habits" ADD COLUMN "start_on" date;--> statement-breakpoint
ALTER TABLE "habits" ADD COLUMN "minutes" integer;--> statement-breakpoint
ALTER TABLE "habits" ADD COLUMN "photo_key" text;--> statement-breakpoint
ALTER TABLE "plan_dates" ADD CONSTRAINT "plan_dates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "plan_dates_user_idx" ON "plan_dates" USING btree ("user_id","month","day");