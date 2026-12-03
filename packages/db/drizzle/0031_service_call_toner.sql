ALTER TABLE "cartridge_changes" ADD COLUMN "covered_work_item_id" integer;--> statement-breakpoint
ALTER TABLE "replenishment_proposals" ADD COLUMN "vantage_work_item_id" integer;--> statement-breakpoint
ALTER TABLE "replenishment_proposals" ADD COLUMN "vantage_work_reference" text;--> statement-breakpoint
CREATE UNIQUE INDEX "replenishment_proposals_work_item_uq" ON "replenishment_proposals" USING btree ("vantage_work_item_id") WHERE vantage_work_item_id is not null;