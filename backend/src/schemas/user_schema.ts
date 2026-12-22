import { z } from "zod";

const trimmed = (v: unknown) => (typeof v === "string" ? v.trim() : v);
const normalizedEmail = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : v);

export const NameSchema = z.preprocess(trimmed, z.string()
  .min(2, { message: "Name must be at least 2 characters" })
  .max(50, { message: "Name must be at most 50 characters" }));

export const EmailSchema = z.preprocess(normalizedEmail, z.email({ message: "Enter a valid email address" })
  .max(254, { message: "Email is too long" }));

// Keep in sync with the checklist on app/signup/page.tsx
export const PasswordSchema = z.string()
  .min(8, { message: "Password must be at least 8 characters" })
  .max(64, { message: "Password must be at most 64 characters" })
  .refine((password) =>
    /[A-Z]/.test(password) && /[a-z]/.test(password) && /[0-9]/.test(password) && /[^A-Za-z0-9]/.test(password),
  { message: "Password must contain an uppercase letter, a lowercase letter, a number and a special character" });

export const UserSignupSchema = z.object({
  name: NameSchema,
  email: EmailSchema,
  password: PasswordSchema,
});

// Login only checks shape - the hash comparison decides the rest, and older
// accounts may predate the current password rules.
export const UserSigninSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1, { message: "Enter your password" }).max(128),
});

export const UpdatePwdSchema = z.object({ password: PasswordSchema });
export const UpdateNameSchema = z.object({ name: NameSchema });
export const UpdateEmailSchema = z.object({ email: EmailSchema });
