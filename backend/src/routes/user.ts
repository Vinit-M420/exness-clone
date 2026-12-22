import { config } from "../config";
import { db } from "../db";
import { Hono } from "hono";
import { and, eq, ne, sql } from "drizzle-orm"
import { users, users_watchlist } from "../db/schema"
import { UpdateEmailSchema, UpdatePwdSchema } from "../schemas/user_schema";
import { HttpStatusCode } from "../schemas/http_response";
import { validationErrorBody } from "../schemas/validation";
import { isUniqueViolation } from "../db/wallets";
import { jwt } from "hono/jwt";
import { Watchlist_Schema } from "../schemas/watchlist_schema";

const userRouter = new Hono()

userRouter.use("/*", jwt({ secret: config.jwtSecret, alg: "HS256" }))

userRouter.get("/me", async (c) => {
    const { id: userId } = c.get("jwtPayload");
    const response = await db.select({ name: users.name, email: users.email })
        .from(users)
        .where(eq(users.id, userId))
        .then(res => res[0]);
    if (!response) return c.json({ message: "User not found" }, HttpStatusCode.NotFound);
    return c.json({ response }, HttpStatusCode.Ok)
})

userRouter.put("/password", async (c) => {
    const { id } = c.get("jwtPayload");
    const parsed = UpdatePwdSchema.safeParse(await c.req.json());
    if (!parsed.success)
        return c.json(validationErrorBody(parsed.error), HttpStatusCode.BadRequest);
    const { password } = parsed.data;

    const [user] = await db.select({ password: users.password }).from(users).where(eq(users.id, id)).limit(1);
    if (!user) return c.json({ message: "User not found" }, HttpStatusCode.NotFound);

    if (await Bun.password.verify(password, user.password))
        return c.json({ message: "New password must be different" }, HttpStatusCode.BadRequest);

    const newHash = await Bun.password.hash(password, { algorithm: "bcrypt" });
    await db.update(users).set({ password: newHash }).where(eq(users.id, id));
    return c.json({ message: "Updated your user's password" }, HttpStatusCode.Ok)
});

userRouter.put("/email", async (c) => {
    const { id } = c.get("jwtPayload");
    const parsed = UpdateEmailSchema.safeParse(await c.req.json());
    if (!parsed.success)
        return c.json(validationErrorBody(parsed.error), HttpStatusCode.BadRequest);
    const { email } = parsed.data;

    const [taken] = await db.select({ id: users.id }).from(users)
        .where(and(sql`lower(${users.email}) = ${email}`, ne(users.id, id))).limit(1);
    if (taken) return c.json({ message: "That email is already in use" }, HttpStatusCode.Conflict);

    try {
        await db.update(users).set({ email }).where(eq(users.id, id));
    } catch (err) {
        if (isUniqueViolation(err))
            return c.json({ message: "That email is already in use" }, HttpStatusCode.Conflict);
        throw err;
    }
    return c.json({ message: "Updated your user's email" }, HttpStatusCode.Ok)
});

userRouter.get("/watchlist", async (c) => {
    const { id: userId } = c.get("jwtPayload");
    const symbolList = await db.select({ symbol: users_watchlist.symbol, orderIndex: users_watchlist.orderIndex })
        .from(users_watchlist)
        .where(eq(users_watchlist.userId, userId))
        .orderBy(users_watchlist.orderIndex);

    return c.json({ message: "Watchlist returned", symbolList }, HttpStatusCode.Ok);
});

userRouter.put("/watchlist", async (c) => {
    const { id: userId } = c.get("jwtPayload");
    const parsed = Watchlist_Schema.safeParse(await c.req.json());
    if (!parsed.success)
        return c.json(validationErrorBody(parsed.error, "Watchlist has incorrect format"), HttpStatusCode.BadRequest);
    const symbols = parsed.data;

    await db.transaction(async (tx) => {
        await tx.delete(users_watchlist).where(eq(users_watchlist.userId, userId));
        // An emptied watchlist is valid - drizzle throws on insert().values([])
        if (symbols.length === 0) return;
        await tx.insert(users_watchlist).values(
            symbols.map((item) => ({
                userId,
                symbol: item.symbol,
                orderIndex: item.orderIndex,
                updatedAt: new Date(),
            }))
        ).onConflictDoNothing();
    });

    return c.json({ message: "Watchlist updated" });
});

export default userRouter;
