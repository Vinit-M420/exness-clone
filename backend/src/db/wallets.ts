import { eq } from "drizzle-orm";
import { db } from ".";
import { wallets } from "./schema";

// Every user trades from exactly one wallet (wallets.user_id is unique).
// Accounts created before signup started opening a wallet don't have one, so
// it's created on first use; ON CONFLICT makes concurrent first requests safe.
export async function getOrCreateWallet(userId: string) {
  const existing = await db
    .select({ id: wallets.id, balance: wallets.balance, currency: wallets.currency })
    .from(wallets)
    .where(eq(wallets.userId, userId))
    .then((res) => res[0]);
  if (existing) return existing;

  await db.insert(wallets).values({ userId }).onConflictDoNothing({ target: wallets.userId });
  const created = await db
    .select({ id: wallets.id, balance: wallets.balance, currency: wallets.currency })
    .from(wallets)
    .where(eq(wallets.userId, userId))
    .then((res) => res[0]);
  if (!created) throw new Error(`Could not create a wallet for user ${userId}`);
  return created;
}

// Postgres unique_violation (drizzle wraps the driver error in `cause`)
export function isUniqueViolation(e: unknown) {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
}
