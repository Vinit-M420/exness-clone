import { z } from "zod";

// Uniform 400 body for a failed safeParse: `message` is the first problem in
// plain words (what the UI shows in a toast), `errors` has every field's.
export function validationErrorBody(error: z.ZodError, fallback = "Invalid request") {
  return {
    message: error.issues[0]?.message ?? fallback,
    errors: z.flattenError(error).fieldErrors,
  };
}
