import { z } from "zod";
import { BaseSchema } from "@server/routes/api/schema";

export const EmailSettingsInfoSchema = BaseSchema.extend({
  body: z.object({}),
});

export type EmailSettingsInfoReq = z.infer<typeof EmailSettingsInfoSchema>;
