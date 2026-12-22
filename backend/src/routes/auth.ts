import { config } from "../config";
import { db } from "../db";
import { Hono } from "hono";
import { sql } from "drizzle-orm"
import { users, users_watchlist, wallets } from "../db/schema"
import { UserSigninSchema, UserSignupSchema } from "../schemas/user_schema";
import { HttpStatusCode } from "../schemas/http_response";
import { validationErrorBody } from "../schemas/validation";
import { isUniqueViolation } from "../db/wallets";
import { sign } from "hono/jwt";
import { topsymbols } from "../../../data/topsymbols";

const authRouter = new Hono();

const TOKEN_TTL_SECONDS = 60 * 60 * 2; // 2 hours

function issueToken(userId: string) {
    return sign({ id: userId, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS }, config.jwtSecret);
}

// Emails are stored lower-cased from now on; older rows may not be, so
// lookups compare case-insensitively.
const emailMatches = (email: string) => sql`lower(${users.email}) = ${email}`;

authRouter.post("/signup", async (c) => {
    const parsed = UserSignupSchema.safeParse(await c.req.json());
    if (!parsed.success)
        return c.json(validationErrorBody(parsed.error), HttpStatusCode.BadRequest);
    const { name, email, password } = parsed.data;

    const [existing] = await db.select({ id: users.id }).from(users).where(emailMatches(email)).limit(1);
    if (existing)
        return c.json({ message: "An account with this email already exists - log in instead" }, HttpStatusCode.Conflict);

    try {
        const hashedPass = await Bun.password.hash(password, { algorithm: "bcrypt" });

        // User, wallet and starter watchlist together - a user without a
        // wallet can't place any order
        const userId = await db.transaction(async (tx) => {
            const [insertedUser] = await tx.insert(users)
                .values({ name, email, password: hashedPass })
                .returning({ id: users.id });
            if (!insertedUser) throw new Error("Failed to create user");

            await tx.insert(wallets).values({ userId: insertedUser.id });
            await tx.insert(users_watchlist).values(topsymbols.map((sym, index) => ({
                userId: insertedUser.id,
                symbol: sym.symbol,
                orderIndex: index + 1,
                updatedAt: new Date(),
            })));
            return insertedUser.id;
        });

        // Signed in straight away
        const token = await issueToken(userId);
        return c.json({ message: "User created Successfully", token }, HttpStatusCode.Created);
    } catch (err) {
        // Two signups with the same email at once
        if (isUniqueViolation(err))
            return c.json({ message: "An account with this email already exists - log in instead" }, HttpStatusCode.Conflict);
        console.error("[Auth] Signup failed:", err);
        return c.json({ message: "Couldn't create your account - please try again" }, HttpStatusCode.ServerError);
    }
});

authRouter.post("/login", async (c) => {
    const parsed = UserSigninSchema.safeParse(await c.req.json());
    if (!parsed.success)
        return c.json(validationErrorBody(parsed.error), HttpStatusCode.BadRequest);
    const { email, password } = parsed.data;

    const [user] = await db.select({ id: users.id, password: users.password })
        .from(users).where(emailMatches(email)).limit(1);

    // Same answer for unknown email and wrong password, so the endpoint
    // can't be used to find out who has an account
    const valid = user ? await Bun.password.verify(password, user.password) : false;
    if (!user || !valid)
        return c.json({ message: "Incorrect email or password" }, HttpStatusCode.Unauthorized);

    const token = await issueToken(user.id);
    return c.json({ token, message: "Login Successful" }, HttpStatusCode.Ok);
});

export default authRouter;
