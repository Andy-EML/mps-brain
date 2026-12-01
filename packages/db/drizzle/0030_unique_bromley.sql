CREATE TABLE "vantage_invoice_lines" (
	"line_id" integer PRIMARY KEY NOT NULL,
	"invoice_id" integer NOT NULL,
	"invoice_reference" text NOT NULL,
	"invoice_date" date NOT NULL,
	"is_draft" boolean NOT NULL,
	"is_credit" boolean NOT NULL,
	"line_type" text NOT NULL,
	"parent_id" integer,
	"vantage_equipment_id" integer,
	"bill_to_customer_id" integer,
	"item_part_number" text,
	"item_type_name" text,
	"meter_type_name" text,
	"quantity" double precision,
	"net_value" double precision DEFAULT 0 NOT NULL,
	"net_cost" double precision DEFAULT 0 NOT NULL,
	"previous_reading" double precision,
	"current_reading" double precision,
	"details" text,
	"work_id" integer,
	"sales_order_id" integer,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vantage_equipment_contracts" ADD COLUMN "start_date" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "vantage_invoice_lines_equipment_date_idx" ON "vantage_invoice_lines" USING btree ("vantage_equipment_id","invoice_date");--> statement-breakpoint
CREATE INDEX "vantage_invoice_lines_customer_date_idx" ON "vantage_invoice_lines" USING btree ("bill_to_customer_id","invoice_date");--> statement-breakpoint
CREATE INDEX "vantage_invoice_lines_parent_idx" ON "vantage_invoice_lines" USING btree ("parent_id");