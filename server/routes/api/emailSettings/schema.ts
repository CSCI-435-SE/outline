import { z } from "zod";
import { BaseSchema } from "@server/routes/api/schema";

export const EmailSettingsInfoSchema = BaseSchema.extend({
  body: z.object({}),
});

export type EmailSettingsInfoReq = z.infer<typeof EmailSettingsInfoSchema>;

export const EmailSettingsUpdateSchema = BaseSchema.extend({
  body: z.object({
    /** The version the client last read, used to detect a stale save. */
    version: z.string().min(1),
    /** The settings to change. An empty password keeps the current one. */
    settings: z
      .object({
        host: z.string().optional(),
        port: z.number().optional(),
        fromEmail: z.string().optional(),
        password: z.string().max(1024).optional(),
      })
      .strict()
      .refine((settings) => Object.keys(settings).length > 0, {
        message: "At least one setting is required",
      }),
  }),
});

export type EmailSettingsUpdateReq = z.infer<typeof EmailSettingsUpdateSchema>;

export const EmailSettingsResetSchema = BaseSchema.extend({
  body: z.object({
    version: z.string().min(1),
    key: z.enum(["host", "port", "fromEmail", "password"]),
  }),
});

export type EmailSettingsResetReq = z.infer<typeof EmailSettingsResetSchema>;