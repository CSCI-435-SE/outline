import { EmailSetting } from "@server/models";
import {
  buildAdmin,
  buildGuestUser,
  buildUser,
  buildViewer,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";

const server = getTestServer();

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

  it("changes the version when a setting changes (AC6)", async () => {
    const admin = await buildAdmin();
    const read = async () =>
      (
        await (
          await server.post("/api/emailSettings.info", admin, { body: {} })
        ).json()
      ).data.version;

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