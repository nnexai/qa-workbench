import { z } from "zod"

export const key = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,47}$/, "Use a short lowercase name with letters, digits and hyphens.")
  .refine((k) => !Object.hasOwn(Object.prototype, k), "Reserved name")
