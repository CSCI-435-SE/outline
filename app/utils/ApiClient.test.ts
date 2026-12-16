import { client } from "./ApiClient";
import { ConflictError } from "./errors";

// The app test setup mocks the client globally; these tests cover the real one.
vi.unmock("~/utils/ApiClient");

const conflictMessage =
  "Email settings were changed by someone else. Reload to see the latest.";

describe("ApiClient", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(() =>
      Promise.resolve({
        status: 409,
        json: () =>
          Promise.resolve({
            ok: false,
            error: "conflict",
            message: conflictMessage,
          }),
      })
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects a 409 with a ConflictError carrying the server's message", async () => {
    const request = client.post("/emailSettings.update", {
      version: "v3",
      settings: { host: "smtp.new.test" },
    });

    await expect(request).rejects.toBeInstanceOf(ConflictError);
    await expect(request).rejects.toThrow(conflictMessage);
  });

  it("does not retry a request that returned 409", async () => {
    await client
      .post("/emailSettings.update", {
        version: "v3",
        settings: { host: "smtp.new.test" },
      })
      .catch(() => undefined);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
