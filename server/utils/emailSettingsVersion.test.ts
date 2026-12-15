import { emailSettingsVersion } from "./emailSettingsVersion";

const at = (ms: number) => new Date(ms);

describe("emailSettingsVersion", () => {
  it("is the same for the same settings", () => {
    const rows = [{ key: "host", updatedAt: at(1000) }];
    expect(emailSettingsVersion(rows)).toEqual(emailSettingsVersion(rows));
  });

  it("does not depend on the order of the settings", () => {
    const host = { key: "host", updatedAt: at(1000) };
    const port = { key: "port", updatedAt: at(2000) };
    expect(emailSettingsVersion([host, port])).toEqual(
      emailSettingsVersion([port, host])
    );
  });

  it("changes when any setting is saved again", () => {
    const before = [{ key: "host", updatedAt: at(1000) }];
    const after = [{ key: "host", updatedAt: at(2000) }];
    expect(emailSettingsVersion(before)).not.toEqual(
      emailSettingsVersion(after)
    );
  });

  it("changes when a setting is added", () => {
    const one = [{ key: "host", updatedAt: at(1000) }];
    const two = [...one, { key: "port", updatedAt: at(1000) }];
    expect(emailSettingsVersion(one)).not.toEqual(emailSettingsVersion(two));
  });

  it("changes when an older setting is removed", () => {
    const host = { key: "host", updatedAt: at(1000) };
    const port = { key: "port", updatedAt: at(2000) };
    expect(emailSettingsVersion([host, port])).not.toEqual(
      emailSettingsVersion([port])
    );
  });

  it("has a stable value when nothing is stored", () => {
    expect(emailSettingsVersion([])).toEqual(emailSettingsVersion([]));
  });
});
