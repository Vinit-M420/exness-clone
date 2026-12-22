ALTER TABLE "orders" ALTER COLUMN "trigger_price" SET DATA TYPE numeric(28, 8);--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "stop_loss" SET DATA TYPE numeric(28, 8);--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "take_profit" SET DATA TYPE numeric(28, 8);--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "entry_price" SET DATA TYPE numeric(28, 8);--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "exit_price" SET DATA TYPE numeric(28, 8);