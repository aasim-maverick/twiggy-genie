CREATE TYPE "public"."preference_kind" AS ENUM('like', 'dislike', 'note');--> statement-breakpoint
CREATE TABLE "preference_notes" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" "preference_kind" NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "preference_notes" ADD CONSTRAINT "preference_notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "preference_notes_user_idx" ON "preference_notes" USING btree ("user_id","created_at");