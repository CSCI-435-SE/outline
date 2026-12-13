import Router from "koa-router";
import { UserRole } from "@shared/types";
import env from "@server/env";
import auth from "@server/middlewares/authentication";
import validate from "@server/middlewares/validate";
import { EmailSetting } from "@server/models";
import type { APIContext } from "@server/types";
import { emailSettingsVersion } from "@server/utils/emailSettingsVersion";
import * as T from "./schema";

const router = new Router();

router.post(
  "emailSettings.info",
  auth({ role: UserRole.Admin }),
  validate(T.EmailSettingsInfoSchema),
  async (ctx: APIContext<T.EmailSettingsInfoReq>) => {
    // Read the stored rows before resolving the values, so the version can only
    // be older than the data shown. The worst case is a needless conflict on
    // the next save, never a silent overwrite.
    const stored = await EmailSetting.findAll();
    const resolved = await EmailSetting.resolve();

    ctx.body = {
      data: {
        version: emailSettingsVersion(stored),
        settings: Object.fromEntries(
          Object.entries(resolved).map(([key, setting]) => [
            key,
            { value: setting.value ?? null, source: setting.source },
          ])
        ),
        // The password is never returned, only whether one is configured. Until
        // an admin password can be stored, this reflects the environment.
        passwordSet: !!env.SMTP_PASSWORD,
      },
    };
  }
);

export default router;
