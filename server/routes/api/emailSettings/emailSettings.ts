import isEqual from "fast-deep-equal";
import Router from "koa-router";
import { ValidationError as SequelizeValidationError } from "sequelize";
import { UserRole } from "@shared/types";
import env from "@server/env";
import { ValidationError } from "@server/errors";
import auth from "@server/middlewares/authentication";
import { rateLimiter } from "@server/middlewares/rateLimiter";
import validate from "@server/middlewares/validate";
import { EmailSetting, Event } from "@server/models";
import type { EmailSettingKey } from "@server/models/EmailSetting";
import { sequelize } from "@server/storage/database";
import type { APIContext } from "@server/types";
import { RateLimiterStrategy } from "@server/utils/RateLimiter";
import { emailSettingsVersion } from "@server/utils/emailSettingsVersion";
import * as T from "./schema";

const router = new Router();

/** Serializes concurrent changes so the version check and the save are atomic. */
const LOCK_ID = 7125001;

const CONFLICT_MESSAGE =
  "The email settings changed since you loaded them. Reload and try again.";

/**
 * Reads the current email settings in the shape the API returns.
 *
 * @returns the version, each setting with its source, and the password state.
 */
async function presentState() {
  // Read the stored rows before resolving the values, so the version can only
  // be older than the data shown. The worst case is a needless conflict on
  // the next save, never a silent overwrite.
  const stored = await EmailSetting.findAll();
  const resolved = await EmailSetting.resolve();

  const adminPassword = stored.some((row) => row.key === "password");
  const environmentPassword = !!env.SMTP_PASSWORD;

  return {
    version: emailSettingsVersion(stored),
    settings: Object.fromEntries(
      Object.entries(resolved).map(([key, setting]) => [
        key,
        { value: setting.value ?? null, source: setting.source },
      ])
    ),
    // The password is never returned, only whether one is set and where from.
    passwordSet: adminPassword || environmentPassword,
    passwordSource: adminPassword
      ? "admin"
      : environmentPassword
        ? "environment"
        : null,
  };
}

router.post(
  "emailSettings.info",
  auth({ role: UserRole.Admin }),
  validate(T.EmailSettingsInfoSchema),
  async (ctx: APIContext<T.EmailSettingsInfoReq>) => {
    ctx.body = { data: await presentState() };
  }
);

router.post(
  "emailSettings.update",
  rateLimiter(RateLimiterStrategy.TwentyFivePerMinute),
  auth({ role: UserRole.Admin }),
  validate(T.EmailSettingsUpdateSchema),
  async (ctx: APIContext<T.EmailSettingsUpdateReq>) => {
    const { user } = ctx.state.auth;
    const { version, settings } = ctx.input.body;

    const conflict = await sequelize.transaction(async (transaction) => {
      await sequelize.query("SELECT pg_advisory_xact_lock(:id)", {
        replacements: { id: LOCK_ID },
        transaction,
      });

      const rows = await EmailSetting.findAll({ transaction });
      if (emailSettingsVersion(rows) !== version) {
        return true;
      }

      const changed: string[] = [];

      for (const [key, value] of Object.entries(settings)) {
        if (value === undefined) {
          continue;
        }

        if (key === "password") {
          // A blank password means "keep the current one".
          if (typeof value !== "string" || value === "") {
            continue;
          }
          const existing = rows.find((row) => row.key === "password");
          if (existing) {
            if (existing.secret === value) {
              continue;
            }
            existing.secret = value;
            existing.updatedById = user.id;
            await existing.save({ transaction });
          } else {
            await EmailSetting.create(
              {
                key: "password",
                value: "set",
                secret: value,
                updatedById: user.id,
              },
              { transaction }
            );
          }
          changed.push("password");
          continue;
        }

        const existing = rows.find((row) => row.key === key);
        try {
          if (existing) {
            if (isEqual(existing.value, value)) {
              continue;
            }
            await existing.update(
              { value, updatedById: user.id },
              { transaction }
            );
          } else {
            await EmailSetting.create(
              { key: key as EmailSettingKey, value, updatedById: user.id },
              { transaction }
            );
          }
          changed.push(key);
        } catch (err) {
          if (err instanceof SequelizeValidationError) {
            // Throwing rolls back the whole transaction, so nothing is saved.
            throw ValidationError(`Invalid value for ${key}`);
          }
          throw err;
        }
      }

      if (changed.length) {
        // Only the names of the changed settings are recorded, never values.
        await Event.createFromContext(
          ctx,
          { name: "email_settings.update", data: { keys: changed } },
          {},
          { transaction }
        );
      }
      return false;
    });

    if (conflict) {
      ctx.status = 409;
      ctx.body = { ok: false, error: "conflict", message: CONFLICT_MESSAGE };
      return;
    }

    ctx.body = { data: await presentState() };
  }
);

router.post(
  "emailSettings.reset",
  rateLimiter(RateLimiterStrategy.TwentyFivePerMinute),
  auth({ role: UserRole.Admin }),
  validate(T.EmailSettingsResetSchema),
  async (ctx: APIContext<T.EmailSettingsResetReq>) => {
    const { version, key } = ctx.input.body;

    const conflict = await sequelize.transaction(async (transaction) => {
      await sequelize.query("SELECT pg_advisory_xact_lock(:id)", {
        replacements: { id: LOCK_ID },
        transaction,
      });

      const rows = await EmailSetting.findAll({ transaction });
      if (emailSettingsVersion(rows) !== version) {
        return true;
      }

      const removed = await EmailSetting.destroy({ where: { key }, transaction });
      if (removed > 0) {
        await Event.createFromContext(
          ctx,
          { name: "email_settings.reset", data: { keys: [key] } },
          {},
          { transaction }
        );
      }
      return false;
    });

    if (conflict) {
      ctx.status = 409;
      ctx.body = { ok: false, error: "conflict", message: CONFLICT_MESSAGE };
      return;
    }

    ctx.body = { data: await presentState() };
  }
);

export default router;