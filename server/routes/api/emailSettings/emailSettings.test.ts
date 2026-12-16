import { QueryTypes } from "sequelize";
import type { Transaction } from "sequelize";
import env from "@server/env";
import type { User } from "@server/models";
import { EmailSetting, Event } from "@server/models";
import { sequelize } from "@server/storage/database";
import {
  buildAdmin,
  buildGuestUser,
  buildUser,
  buildViewer,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";

const server = getTestServer();

// email_settings is installation-wide and other test files truncate it, so
// hold an advisory lock for this file's tests to run them one file at a time.
// The key must match every test file that writes the table.
let emailSettingsLock: Transaction;

beforeAll(async () => {
  emailSettingsLock = await sequelize.transaction();
  await sequelize.query(
    "SELECT pg_advisory_xact_lock(hashtext('email_settings'))",
    { transaction: emailSettingsLock }
  );
}, 60_000);

afterAll(async () => {
  await emailSettingsLock.rollback();
});

const PASSWORD = "pw-xxxxxxxxxxxx";

const readVersion = async (admin: User) => {
  const res = await server.post("/api/emailSettings.info", admin, {
    body: {},
  });
  return (await res.json()).data.version as string;
};

const update = (admin: User, body: object) =>
  server.post("/api/emailSettings.update", admin, { body });

const reset = (admin: User, body: object) =>
  server.post("/api/emailSettings.reset", admin, { body });

describe("#emailSettings.info", () => {
  beforeEach(async () => {
    await EmailSetting.destroy({ where: {}, truncate: true });
  });

  it("returns every setting with its source to an admin (AC1)", async () => {
    const admin = await buildAdmin();

    const res = await server.post("/api/emailSettings.info", admin, {
      body: {},
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    for (const key of ["host", "port", "fromEmail"]) {
      expect(body.data.settings[key].source).toEqual("environment");
    }
  });

  it("reports an admin value and its source (AC1)", async () => {
    const admin = await buildAdmin();
    await EmailSetting.create({
      key: "host",
      value: "smtp.example.com",
      updatedById: admin.id,
    });

    const res = await server.post("/api/emailSettings.info", admin, {
      body: {},
    });
    const body = await res.json();

    expect(body.data.settings.host).toEqual({
      value: "smtp.example.com",
      source: "admin",
    });
    expect(body.data.settings.port.source).toEqual("environment");
  });

  it("never returns a password (AC1)", async () => {
    const admin = await buildAdmin();

    const res = await server.post("/api/emailSettings.info", admin, {
      body: {},
    });
    const body = await res.json();

    expect(body.data).not.toHaveProperty("password");
    expect(body.data.settings).not.toHaveProperty("password");
    expect(typeof body.data.passwordSet).toBe("boolean");
  });

  it("reports an admin password without returning it (AC1, AC5)", async () => {
    const admin = await buildAdmin();
    await EmailSetting.create({
      key: "password",
      value: "set",
      secret: PASSWORD,
      updatedById: admin.id,
    });

    const res = await server.post("/api/emailSettings.info", admin, {
      body: {},
    });
    const body = await res.json();

    expect(body.data.passwordSet).toBe(true);
    expect(body.data.passwordSource).toEqual("admin");
    expect(JSON.stringify(body)).not.toContain(PASSWORD);
  });

  it("reports where the password comes from (AC1)", async () => {
    const admin = await buildAdmin();
    const original = env.SMTP_PASSWORD;
    try {
      env.SMTP_PASSWORD = "env-password-value";
      let res = await server.post("/api/emailSettings.info", admin, {
        body: {},
      });
      let body = await res.json();
      expect(body.data.passwordSource).toEqual("environment");
      expect(JSON.stringify(body)).not.toContain("env-password-value");

      env.SMTP_PASSWORD = undefined;
      res = await server.post("/api/emailSettings.info", admin, { body: {} });
      body = await res.json();
      expect(body.data.passwordSet).toBe(false);
      expect(body.data.passwordSource).toBeNull();
    } finally {
      env.SMTP_PASSWORD = original;
    }
  });

  it("changes the version when a setting changes (AC6)", async () => {
    const admin = await buildAdmin();
    const read = async () => readVersion(admin);

    const first = await read();
    expect(await read()).toEqual(first);

    await EmailSetting.create({
      key: "host",
      value: "smtp.example.com",
      updatedById: admin.id,
    });

    expect(await read()).not.toEqual(first);
  });

  it("refuses a member (AC2)", async () => {
    const member = await buildUser();
    const res = await server.post("/api/emailSettings.info", member, {
      body: {},
    });
    expect(res.status).toEqual(403);
  });

  it("refuses a viewer (AC2)", async () => {
    const viewer = await buildViewer();
    const res = await server.post("/api/emailSettings.info", viewer, {
      body: {},
    });
    expect(res.status).toEqual(403);
  });

  it("refuses a guest (AC2)", async () => {
    const guest = await buildGuestUser();
    const res = await server.post("/api/emailSettings.info", guest, {
      body: {},
    });
    expect(res.status).toEqual(403);
  });

  it("refuses an unauthenticated request with 401 (AC2)", async () => {
    const res = await server.post("/api/emailSettings.info", { body: {} });
    const body = await res.json();
    expect(res.status).toEqual(401);
    expect(body.message).toEqual("Authentication required");
  });
});

describe("#emailSettings.update", () => {
  beforeEach(async () => {
    await EmailSetting.destroy({ where: {}, truncate: true });
  });

  it("saves a valid change and returns the new state (AC3)", async () => {
    const admin = await buildAdmin();
    const version = await readVersion(admin);

    const res = await update(admin, {
      version,
      settings: { fromEmail: "noreply@example.com" },
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(body.data.settings.fromEmail).toEqual({
      value: "noreply@example.com",
      source: "admin",
    });
    expect(body.data.version).not.toEqual(version);
    const stored = await EmailSetting.findOne({ where: { key: "fromEmail" } });
    expect(stored?.value).toEqual("noreply@example.com");
    expect(stored?.updatedById).toEqual(admin.id);
  });

  it("saves several valid settings in one request (AC3)", async () => {
    const admin = await buildAdmin();
    const version = await readVersion(admin);

    const res = await update(admin, {
      version,
      settings: { host: "smtp.example.com", port: 587 },
    });

    expect(res.status).toEqual(200);
    expect(await EmailSetting.count()).toEqual(2);
  });

  it("rejects an invalid value with a message naming the field (AC4)", async () => {
    const admin = await buildAdmin();
    const version = await readVersion(admin);

    const res = await update(admin, { version, settings: { port: 70000 } });
    const body = await res.json();

    expect(res.status).toEqual(400);
    expect(body.message).toContain("port");
    expect(await EmailSetting.count()).toEqual(0);
  });

  it("saves nothing when one field in the request is invalid (AC4)", async () => {
    const admin = await buildAdmin();
    const version = await readVersion(admin);

    const res = await update(admin, {
      version,
      settings: { host: "smtp.example.com", port: 70000 },
    });

    expect(res.status).toEqual(400);
    expect(await EmailSetting.count()).toEqual(0);
  });

  it("stores a new password encrypted and never returns it (AC5)", async () => {
    const admin = await buildAdmin();

    const res = await update(admin, {
      version: await readVersion(admin),
      settings: { password: PASSWORD },
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(body.data.passwordSet).toBe(true);
    expect(body.data.passwordSource).toEqual("admin");
    expect(JSON.stringify(body)).not.toContain(PASSWORD);

    const [row] = await sequelize.query<{ secret: Buffer }>(
      `SELECT secret FROM email_settings WHERE key = 'password'`,
      { type: QueryTypes.SELECT }
    );
    expect(row.secret.toString("utf8")).not.toContain(PASSWORD);
    const stored = await EmailSetting.findOne({ where: { key: "password" } });
    expect(stored?.secret).toEqual(PASSWORD);
  });

  it("keeps the existing password when it is left blank (AC5)", async () => {
    const admin = await buildAdmin();
    await update(admin, {
      version: await readVersion(admin),
      settings: { password: PASSWORD },
    });

    const res = await update(admin, {
      version: await readVersion(admin),
      settings: { password: "", host: "smtp.example.com" },
    });

    expect(res.status).toEqual(200);
    const password = await EmailSetting.findOne({ where: { key: "password" } });
    expect(password?.secret).toEqual(PASSWORD);
    const host = await EmailSetting.findOne({ where: { key: "host" } });
    expect(host?.value).toEqual("smtp.example.com");
  });

  it("replaces the password when a new one is sent (AC5)", async () => {
    const admin = await buildAdmin();
    await update(admin, {
      version: await readVersion(admin),
      settings: { password: PASSWORD },
    });

    const res = await update(admin, {
      version: await readVersion(admin),
      settings: { password: "pw-new-yyyyyyyy" },
    });

    expect(res.status).toEqual(200);
    const stored = await EmailSetting.findOne({ where: { key: "password" } });
    expect(stored?.secret).toEqual("pw-new-yyyyyyyy");
    expect(await EmailSetting.count({ where: { key: "password" } })).toEqual(1);
  });

  it("rejects a request based on an out-of-date version with 409 (AC6)", async () => {
    const first = await buildAdmin();
    const second = await buildAdmin();
    const staleVersion = await readVersion(second);

    const winner = await update(first, {
      version: await readVersion(first),
      settings: { host: "smtp.first.example.com" },
    });
    expect(winner.status).toEqual(200);

    const res = await update(second, {
      version: staleVersion,
      settings: { fromEmail: "second@example.com" },
    });

    expect(res.status).toEqual(409);
    expect(
      await EmailSetting.findOne({ where: { key: "fromEmail" } })
    ).toBeNull();
    const host = await EmailSetting.findOne({ where: { key: "host" } });
    expect(host?.value).toEqual("smtp.first.example.com");
  });

  it("requires the version the client last read (AC6)", async () => {
    const admin = await buildAdmin();

    const res = await update(admin, {
      settings: { host: "smtp.example.com" },
    });

    expect(res.status).toEqual(400);
    expect(await EmailSetting.count()).toEqual(0);
  });

  it("refuses a member (AC2)", async () => {
    const member = await buildUser();

    const res = await update(member, {
      version: "anything",
      settings: { host: "smtp.example.com" },
    });

    expect(res.status).toEqual(403);
    expect(await EmailSetting.count()).toEqual(0);
  });
});

describe("#emailSettings.reset", () => {
  beforeEach(async () => {
    await EmailSetting.destroy({ where: {}, truncate: true });
  });

  it("removes the admin value and returns the environment value (AC8)", async () => {
    const admin = await buildAdmin();
    await EmailSetting.create({
      key: "host",
      value: "smtp.example.com",
      updatedById: admin.id,
    });

    const res = await reset(admin, {
      version: await readVersion(admin),
      key: "host",
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(body.data.settings.host.source).toEqual("environment");
    expect(await EmailSetting.count()).toEqual(0);
  });

  it("keeps the other settings when one is reset (AC8)", async () => {
    const admin = await buildAdmin();
    await EmailSetting.create({
      key: "host",
      value: "smtp.example.com",
      updatedById: admin.id,
    });
    await EmailSetting.create({
      key: "port",
      value: 587,
      updatedById: admin.id,
    });

    const res = await reset(admin, {
      version: await readVersion(admin),
      key: "host",
    });

    expect(res.status).toEqual(200);
    const remaining = await EmailSetting.findAll();
    expect(remaining.map((row) => row.key)).toEqual(["port"]);
  });

  it("removes the stored password (AC5, AC8)", async () => {
    const admin = await buildAdmin();
    await EmailSetting.create({
      key: "password",
      value: "set",
      secret: PASSWORD,
      updatedById: admin.id,
    });

    const res = await reset(admin, {
      version: await readVersion(admin),
      key: "password",
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(await EmailSetting.count({ where: { key: "password" } })).toEqual(0);
    expect(["environment", null]).toContain(body.data.passwordSource);
  });

  it("rejects a reset based on an out-of-date version with 409 (AC8, AC6)", async () => {
    const admin = await buildAdmin();
    await EmailSetting.create({
      key: "host",
      value: "smtp.example.com",
      updatedById: admin.id,
    });
    const staleVersion = await readVersion(admin);
    await EmailSetting.create({
      key: "port",
      value: 587,
      updatedById: admin.id,
    });

    const res = await reset(admin, { version: staleVersion, key: "host" });

    expect(res.status).toEqual(409);
    expect(await EmailSetting.count()).toEqual(2);
  });

  it("rejects an unknown setting name (AC8)", async () => {
    const admin = await buildAdmin();

    const res = await reset(admin, {
      version: await readVersion(admin),
      key: "username",
    });

    expect(res.status).toEqual(400);
  });

  it("refuses a member (AC2)", async () => {
    const member = await buildUser();

    const res = await reset(member, { version: "anything", key: "host" });

    expect(res.status).toEqual(403);
  });
});

describe("event log (AC7)", () => {
  beforeEach(async () => {
    await EmailSetting.destroy({ where: {}, truncate: true });
  });

  const eventsFor = (admin: User, name: string) =>
    Event.findAll({ where: { name, teamId: admin.teamId } });

  it("records who changed which settings (AC7)", async () => {
    const admin = await buildAdmin();

    const res = await update(admin, {
      version: await readVersion(admin),
      settings: { host: "smtp.example.com", port: 587 },
    });
    expect(res.status).toEqual(200);

    const events = await eventsFor(admin, "email_settings.update");
    expect(events).toHaveLength(1);
    expect(events[0].actorId).toEqual(admin.id);
    expect(events[0].data?.keys).toEqual(
      expect.arrayContaining(["host", "port"])
    );
    expect(events[0].data?.keys).toHaveLength(2);
    expect(events[0].createdAt).toBeInstanceOf(Date);
  });

  it("never stores the saved values in the event (AC7)", async () => {
    const admin = await buildAdmin();

    await update(admin, {
      version: await readVersion(admin),
      settings: {
        host: "private-host.example.com",
        fromEmail: "private@example.com",
      },
    });

    const events = await eventsFor(admin, "email_settings.update");
    const stored = JSON.stringify(
      events.map((event) => ({ data: event.data, changes: event.changes }))
    );
    expect(stored).not.toContain("private-host.example.com");
    expect(stored).not.toContain("private@example.com");
  });

  it("records that the password changed without its value (AC5, AC7)", async () => {
    const admin = await buildAdmin();

    await update(admin, {
      version: await readVersion(admin),
      settings: { password: PASSWORD },
    });

    const events = await eventsFor(admin, "email_settings.update");
    expect(events).toHaveLength(1);
    expect(events[0].data).toEqual({ keys: ["password"] });
    expect(JSON.stringify(events[0].data)).not.toContain(PASSWORD);
  });

  it("records nothing when only a blank password is sent (AC5, AC7)", async () => {
    const admin = await buildAdmin();

    const res = await update(admin, {
      version: await readVersion(admin),
      settings: { password: "" },
    });

    expect(res.status).toEqual(200);
    expect(await eventsFor(admin, "email_settings.update")).toHaveLength(0);
  });

  it("records nothing when the save is rejected as invalid (AC7)", async () => {
    const admin = await buildAdmin();

    const res = await update(admin, {
      version: await readVersion(admin),
      settings: { host: "smtp.example.com", port: 70000 },
    });

    expect(res.status).toEqual(400);
    expect(await eventsFor(admin, "email_settings.update")).toHaveLength(0);
  });

  it("records nothing when the save is rejected as stale (AC7)", async () => {
    const first = await buildAdmin();
    const second = await buildAdmin();
    const staleVersion = await readVersion(second);
    await update(first, {
      version: await readVersion(first),
      settings: { host: "smtp.first.example.com" },
    });

    const res = await update(second, {
      version: staleVersion,
      settings: { fromEmail: "second@example.com" },
    });

    expect(res.status).toEqual(409);
    expect(await eventsFor(second, "email_settings.update")).toHaveLength(0);
  });

  it("records nothing when a value is saved unchanged (AC7)", async () => {
    const admin = await buildAdmin();
    await update(admin, {
      version: await readVersion(admin),
      settings: { host: "smtp.example.com" },
    });

    const res = await update(admin, {
      version: await readVersion(admin),
      settings: { host: "smtp.example.com" },
    });

    expect(res.status).toEqual(200);
    expect(await eventsFor(admin, "email_settings.update")).toHaveLength(1);
  });

  it("records a reset with the setting name only (AC7, AC8)", async () => {
    const admin = await buildAdmin();
    await EmailSetting.create({
      key: "host",
      value: "private-host.example.com",
      updatedById: admin.id,
    });

    const res = await reset(admin, {
      version: await readVersion(admin),
      key: "host",
    });
    expect(res.status).toEqual(200);

    const events = await eventsFor(admin, "email_settings.reset");
    expect(events).toHaveLength(1);
    expect(events[0].actorId).toEqual(admin.id);
    expect(events[0].data).toEqual({ keys: ["host"] });
    expect(JSON.stringify(events[0].data)).not.toContain(
      "private-host.example.com"
    );
  });

  it("records nothing when there is nothing to reset (AC7)", async () => {
    const admin = await buildAdmin();

    const res = await reset(admin, {
      version: await readVersion(admin),
      key: "host",
    });

    expect(res.status).toEqual(200);
    expect(await eventsFor(admin, "email_settings.reset")).toHaveLength(0);
  });
});