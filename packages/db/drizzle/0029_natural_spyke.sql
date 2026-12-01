CREATE TABLE "model_part_lives" (
	"model" text PRIMARY KEY NOT NULL,
	"life_drum_k" integer,
	"life_drum_cmy" integer,
	"life_developer_k" integer,
	"life_developer_cmy" integer,
	"life_transfer_belt" integer,
	"life_transfer_roller" integer,
	"life_fuser" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
