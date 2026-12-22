import { config } from "../config";
import { db } from "../db";
import { Hono } from "hono";
import { jwt } from "hono/jwt";
import { z } from "zod";
import { HttpStatusCode } from "../schemas/http_response";
import { validationErrorBody } from "../schemas/validation";
import { wallet_transactions, wallets } from "../db/schema";
import { getOrCreateWallet } from "../db/wallets";
import { eq, desc, sql } from "drizzle-orm"

const walletRouter = new Hono();

walletRouter.use("/*", jwt({ secret: config.jwtSecret, alg: "HS256" }))

walletRouter.get("/get", async (c) => {
    const { id: userId } = c.get("jwtPayload");
    const wallet = await getOrCreateWallet(userId);
    return c.json({ response: { balance: wallet.balance, currency: wallet.currency } }, HttpStatusCode.Ok);
})

walletRouter.get("/transactions", async (c) => {
    const { id: userId } = c.get("jwtPayload");
    const wallet = await getOrCreateWallet(userId);

    const response = await db.select({
            type: wallet_transactions.type,
            amount: wallet_transactions.amount,
            balanceBefore: wallet_transactions.balanceBefore,
            balanceAfter: wallet_transactions.balanceAfter,
            referenceId : wallet_transactions.referenceId,
            createdAt : wallet_transactions.createdAt,
        })
        .from(wallet_transactions)
        .where(eq(wallet_transactions.walletId, wallet.id))
        .orderBy(desc(wallet_transactions.createdAt))
        .limit(500);

    return c.json({ response }, HttpStatusCode.Ok);
});

// Every account gets its wallet (with the default demo balance) at signup or
// on first use; this stays for older clients and is a no-op if one exists.
walletRouter.post('/create', async (c) => {
    const { id: userId } = c.get("jwtPayload");
    const wallet = await getOrCreateWallet(userId);
    return c.json({ message: "User's Wallet is ready", wallet }, HttpStatusCode.Ok);
})

// Demo money only - capped so one call can't make the balance absurd
const DepositSchema = z.object({
    balance: z.coerce.number({ message: "Deposit amount must be a number" })
        .positive("Deposit amount must be greater than 0")
        .max(1_000_000, "Deposit at most 1,000,000 at a time"),
});

walletRouter.put('/deposit', async (c) => {
    const { id: userId } = c.get("jwtPayload");
    const parsed = DepositSchema.safeParse(await c.req.json());
    if (!parsed.success)
        return c.json(validationErrorBody(parsed.error), HttpStatusCode.BadRequest);
    const amount = parsed.data.balance;

    const wallet = await getOrCreateWallet(userId);
    const balanceAfter = await db.transaction(async (tx) => {
        // Atomic increment - a read-then-write here could lose a concurrent update
        const [credited] = await tx.update(wallets)
            .set({ balance: sql`${wallets.balance} + ${amount}` })
            .where(eq(wallets.id, wallet.id))
            .returning({ balance: wallets.balance });
        if (!credited) throw new Error("Wallet not found");

        const after = Number(credited.balance);
        await tx.insert(wallet_transactions).values({
            walletId: wallet.id,
            type: "deposit",
            amount: amount.toString(),
            balanceBefore: (after - amount).toString(),
            balanceAfter: after.toString(),
        });
        return after;
    });

    return c.json({ message: "User's Wallet balanced increased", balance: balanceAfter }, HttpStatusCode.Ok)
})

export default walletRouter;
