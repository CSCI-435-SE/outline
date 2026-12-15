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
    /** The settings to change. Unknown fields, such as a password, are rejected. */
    settings: z
      .object({
        host: z.string().optional(),
        port: z.number().optional(),
        fromEmail: z.string().optional(),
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
    key: z.enum(["host", "port", "fromEmail"]),
  }),
});

export type EmailSettingsResetReq = z.infer<typeof EmailSettingsResetSchema>;