CREATE TABLE "pm_part_dismissals" (
	"id" serial PRIMARY KEY NOT NULL,
	"vantage_equipment_id" integer NOT NULL,
	"part" text NOT NULL,
	"colour" text DEFAULT '' NOT NULL,
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cleared_at" timestamp with time zone,
	"cleared_reason" text,
	CONSTRAINT "pm_part_dismissals_part" CHECK (part in ('drum', 'developer', 'transfer_belt', 'transfer_roller', 'fuser')),
	CONSTRAINT "pm_part_dismissals_colour" CHECK (colour in ('', 'K', 'C', 'M', 'Y')),
	CONSTRAINT "pm_part_dismissals_cleared_reason" CHECK (cleared_reason is null or cleared_reason in ('undo', 'fitted'))
);
--> statement-breakpoint
ALTER TABLE "pm_part_dismissals" ADD CONSTRAINT "pm_part_dismissals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pm_part_dismissals_open_uq" ON "pm_part_dismissals" USING btree ("vantage_equipment_id","part","colour") WHERE cleared_at is null;