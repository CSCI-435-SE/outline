import * as React from "react";
import ReactDOM from "react-dom";
import { act, Simulate } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "styled-components";
import { light } from "@shared/styles/theme";
import { toast } from "sonner";
import { client } from "~/utils/ApiClient";
import { BadRequestError, ConflictError } from "~/utils/errors";
import Email from "./Email";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
// Scene sets the page title from the team store, which isn't under test here.
vi.mock("~/components/Scene", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
// With no action, Button renders a plain <button> and ignores the action
// context, so an empty context avoids wiring up the full provider.
vi.mock("~/hooks/useActionContext", () => ({ default: () => ({}) }));
// A stand-in for the dialogs store: the modal's content is rendered into its
// own container, and closing the modal clears it, as the real store does.
const dialogs = vi.hoisted(() => {
  const state: { content?: React.ReactNode; render?: () => void } = {};
  return {
    state,
    openModal: vi.fn((options: { content: React.ReactNode }) => {
      state.content = options.content;
      state.render?.();
    }),
    closeAllModals: vi.fn(() => {
      state.content = undefined;
      state.render?.();
    }),
  };
});
vi.mock("~/hooks/useStores", () => ({
  default: () => ({
    dialogs: {
      openModal: dialogs.openModal,
      closeAllModals: dialogs.closeAllModals,
    },
  }),
}));

type Source = "admin" | "environment";

interface EmailSettingsState {
  version: string;
  settings: {
    host: { value: string | null; source: Source };
    port: { value: number | null; source: Source };
    fromEmail: { value: string | null; source: Source };
  };
  passwordSet: boolean;
  passwordSource: Source | null;
}

function buildState(
  overrides: Partial<EmailSettingsState> = {}
): EmailSettingsState {
  return {
    version: "v3",
    settings: {
      host: { value: "smtp.example.com", source: "admin" },
      port: { value: 2525, source: "environment" },
      fromEmail: { value: "wiki@example.com", source: "admin" },
    },
    passwordSet: true,
    passwordSource: "environment",
    ...overrides,
  };
}

describe("Email settings", () => {
  let container: HTMLDivElement;
  let modal: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    modal = document.createElement("div");
    document.body.appendChild(modal);
    dialogs.state.content = undefined;
    dialogs.state.render = () => {
      ReactDOM.render(
        <ThemeProvider theme={light}>
          {dialogs.state.content ?? null}
        </ThemeProvider>,
        modal
      );
    };
  });

  afterEach(() => {
    ReactDOM.unmountComponentAtNode(container);
    ReactDOM.unmountComponentAtNode(modal);
    container.remove();
    modal.remove();
    dialogs.state.render = undefined;
    vi.clearAllMocks();
  });

  async function render() {
    await act(async () => {
      ReactDOM.render(
        <ThemeProvider theme={light}>
          <MemoryRouter>
            <Email />
          </MemoryRouter>
        </ThemeProvider>,
        container
      );
    });
  }

  /** The <label> whose text is exactly the given label. */
  function labelFor(text: string) {
    return Array.from(container.querySelectorAll("label")).find(
      (label) => label.textContent?.trim() === text
    );
  }

  /** The control or display element the label points at. */
  function controlFor(text: string) {
    const label = labelFor(text);
    const id = label?.htmlFor;
    return id ? document.getElementById(id) : null;
  }

  /** The value shown for a field, whether it's an input or plain text. */
  function valueOf(text: string) {
    const control = controlFor(text);
    if (control instanceof HTMLInputElement) {
      return control.value;
    }
    return control?.textContent?.trim();
  }

  /** The smallest element holding both the field's label and its control. */
  function rowFor(text: string) {
    const label = labelFor(text);
    const control = controlFor(text);
    let node: HTMLElement | null | undefined = label;
    while (node && control && !node.contains(control)) {
      node = node.parentElement;
    }
    return node ?? undefined;
  }

  /**
   * The field row's text without its buttons, so action labels such as
   * "Use environment value" are not mistaken for the field's source.
   */
  function rowText(text: string) {
    const row = rowFor(text)?.cloneNode(true);
    if (!(row instanceof HTMLElement)) {
      return "";
    }
    row.querySelectorAll("button").forEach((button) => button.remove());
    return row.textContent ?? "";
  }

  function buttonNamed(text: string) {
    return Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === text
    );
  }

  /** Types into the field's input the way a user would, firing onChange. */
  function typeInto(text: string, value: string) {
    const control = controlFor(text);
    if (!(control instanceof HTMLInputElement)) {
      throw new Error(`No input labelled "${text}"`);
    }
    act(() => {
      control.value = value;
      Simulate.change(control);
    });
  }

  async function clickSave() {
    await act(async () => {
      buttonNamed("Save")?.click();
    });
  }

  describe("AC1: host, port and from address", () => {
    it("requests the current settings", async () => {
      vi.mocked(client.post).mockResolvedValueOnce({ data: buildState() });

      await render();

      expect(client.post).toHaveBeenCalledWith("/emailSettings.info", {});
    });

    it("shows host, port and from address with their values", async () => {
      vi.mocked(client.post).mockResolvedValueOnce({ data: buildState() });

      await render();

      expect(valueOf("Host")).toEqual("smtp.example.com");
      expect(valueOf("Port")).toEqual("2525");
      expect(valueOf("From address")).toEqual("wiki@example.com");
    });
  });

  describe("AC2: source of each field", () => {
    it("labels admin-set fields as from the admin page", async () => {
      vi.mocked(client.post).mockResolvedValueOnce({ data: buildState() });

      await render();

      for (const field of ["Host", "From address"]) {
        const text = rowText(field);
        expect(text).toMatch(/admin page/i);
        expect(text).not.toMatch(/environment/i);
      }
    });

    it("labels environment-set fields as from the environment", async () => {
      vi.mocked(client.post).mockResolvedValueOnce({ data: buildState() });

      await render();

      const text = rowText("Port");
      expect(text).toMatch(/environment/i);
      expect(text).not.toMatch(/admin page/i);
    });

    it("follows the source reported by the server for every field", async () => {
      vi.mocked(client.post).mockResolvedValueOnce({
        data: buildState({
          settings: {
            host: { value: "smtp.env.test", source: "environment" },
            port: { value: 587, source: "admin" },
            fromEmail: { value: "env@example.com", source: "environment" },
          },
        }),
      });

      await render();

      expect(rowText("Host")).toMatch(/environment/i);
      expect(rowText("Port")).toMatch(/admin page/i);
      expect(rowText("From address")).toMatch(/environment/i);
    });
  });

  describe("AC3: password", () => {
    it("shows that a password is set and its source, never a value", async () => {
      vi.mocked(client.post).mockResolvedValueOnce({
        data: buildState({ passwordSet: true, passwordSource: "environment" }),
      });

      await render();

      const row = rowFor("Password");
      expect(row).toBeDefined();
      expect(valueOf("Password")).toEqual("Set");
      expect(rowText("Password")).not.toMatch(/not set/i);
      expect(rowText("Password")).toMatch(/environment/i);
      const filled = Array.from(
        container.querySelectorAll<HTMLInputElement>("input")
      ).filter((input) => input.type === "password" && input.value !== "");
      expect(filled).toHaveLength(0);
    });

    it("shows an admin-set password as from the admin page", async () => {
      vi.mocked(client.post).mockResolvedValueOnce({
        data: buildState({ passwordSet: true, passwordSource: "admin" }),
      });

      await render();

      expect(rowText("Password")).toMatch(/admin page/i);
    });

    it("shows that no password is set, with no source", async () => {
      vi.mocked(client.post).mockResolvedValueOnce({
        data: buildState({ passwordSet: false, passwordSource: null }),
      });

      await render();

      const text = rowText("Password");
      expect(text).toMatch(/not set/i);
      expect(text).not.toMatch(/admin page/i);
      expect(text).not.toMatch(/environment/i);
    });
  });

  describe("AC8: loading and errors", () => {
    it("shows a loading state until the settings arrive", async () => {
      let finish: (value: { data: EmailSettingsState }) => void = () => {};
      vi.mocked(client.post).mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        })
      );

      await render();

      expect(container.textContent).toMatch(/Loading/);
      expect(labelFor("Host")).toBeUndefined();

      await act(async () => {
        finish({ data: buildState() });
      });

      expect(container.textContent).not.toMatch(/Loading/);
      expect(valueOf("Host")).toEqual("smtp.example.com");
    });

    it("shows an error with a Retry button when loading fails", async () => {
      vi.mocked(client.post).mockRejectedValueOnce(new Error("Network error"));

      await render();

      expect(container.querySelector('[role="alert"]')).not.toBeNull();
      expect(buttonNamed("Retry")).toBeDefined();
      expect(labelFor("Host")).toBeUndefined();
    });

    it("reloads the settings when Retry is clicked", async () => {
      vi.mocked(client.post)
        .mockRejectedValueOnce(new Error("Network error"))
        .mockResolvedValueOnce({ data: buildState() });

      await render();
      await act(async () => {
        buttonNamed("Retry")?.click();
      });

      expect(client.post).toHaveBeenCalledTimes(2);
      expect(client.post).toHaveBeenLastCalledWith("/emailSettings.info", {});
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(valueOf("Host")).toEqual("smtp.example.com");
    });
  });

  describe("AC4: saving changes", () => {
    it("sends the loaded version and only the changed fields", async () => {
      vi.mocked(client.post)
        .mockResolvedValueOnce({ data: buildState() })
        .mockResolvedValueOnce({ data: buildState({ version: "v4" }) });

      await render();
      typeInto("Port", "587");
      typeInto("From address", "new@example.com");
      await clickSave();

      expect(client.post).toHaveBeenLastCalledWith("/emailSettings.update", {
        version: "v3",
        settings: { port: 587, fromEmail: "new@example.com" },
      });
    });

    it("shows a confirmation after saving", async () => {
      vi.mocked(client.post)
        .mockResolvedValueOnce({ data: buildState() })
        .mockResolvedValueOnce({ data: buildState({ version: "v4" }) });

      await render();
      typeInto("Host", "smtp.new.test");
      await clickSave();

      expect(toast.success).toHaveBeenCalledWith("Settings saved");
    });

    it("shows the values and sources returned by the server", async () => {
      vi.mocked(client.post)
        .mockResolvedValueOnce({ data: buildState() })
        .mockResolvedValueOnce({
          data: buildState({
            version: "v4",
            settings: {
              host: { value: "smtp.example.com", source: "admin" },
              port: { value: 587, source: "admin" },
              fromEmail: { value: "new@example.com", source: "admin" },
            },
          }),
        });

      await render();
      typeInto("Port", "587");
      typeInto("From address", "New@Example.com");
      await clickSave();

      expect(valueOf("Port")).toEqual("587");
      expect(valueOf("From address")).toEqual("new@example.com");
      const portRow = rowText("Port");
      expect(portRow).toMatch(/admin page/i);
      expect(portRow).not.toMatch(/environment/i);
    });

    it("uses the version from the last response for the next save", async () => {
      vi.mocked(client.post)
        .mockResolvedValueOnce({ data: buildState() })
        .mockResolvedValueOnce({ data: buildState({ version: "v4" }) })
        .mockResolvedValueOnce({ data: buildState({ version: "v5" }) });

      await render();
      typeInto("Host", "smtp.one.test");
      await clickSave();
      typeInto("Host", "smtp.two.test");
      await clickSave();

      // One load, then two saves.
      expect(client.post).toHaveBeenCalledTimes(3);
      expect(client.post).toHaveBeenLastCalledWith("/emailSettings.update", {
        version: "v4",
        settings: { host: "smtp.two.test" },
      });
    });
  });

  describe("AC5: rejected values", () => {
    it("shows the error next to the port and keeps what was typed", async () => {
      vi.mocked(client.post)
        .mockResolvedValueOnce({ data: buildState() })
        .mockRejectedValueOnce(new BadRequestError("Invalid value for port"));

      await render();
      typeInto("Host", "smtp.new.test");
      typeInto("Port", "70000");
      typeInto("From address", "new@example.com");
      await clickSave();

      expect(rowText("Port")).toContain("Invalid value for port");
      expect(rowText("Host")).not.toContain("Invalid value");
      expect(rowText("From address")).not.toContain("Invalid value");
      expect(valueOf("Host")).toEqual("smtp.new.test");
      expect(valueOf("Port")).toEqual("70000");
      expect(valueOf("From address")).toEqual("new@example.com");
      expect(toast.success).not.toHaveBeenCalled();
    });
  });

  describe("saving with no changes", () => {
    it("does not send an update when nothing was changed", async () => {
      vi.mocked(client.post).mockResolvedValueOnce({ data: buildState() });

      await render();
      expect(buttonNamed("Save")).toBeDefined();
      await clickSave();

      expect(client.post).not.toHaveBeenCalledWith(
        "/emailSettings.update",
        expect.anything()
      );
    });

    it("does not send an update when a field is changed back", async () => {
      vi.mocked(client.post).mockResolvedValueOnce({ data: buildState() });

      await render();
      typeInto("Port", "587");
      typeInto("Port", "2525");
      await clickSave();

      expect(client.post).not.toHaveBeenCalledWith(
        "/emailSettings.update",
        expect.anything()
      );
    });
  });

  describe("conflicts (409)", () => {
    const conflictMessage =
      "Email settings were changed by someone else. Reload to see the latest.";

    it("shows the server's message and Reload, keeping what was typed", async () => {
      vi.mocked(client.post)
        .mockResolvedValueOnce({ data: buildState() })
        .mockRejectedValueOnce(new ConflictError(conflictMessage));

      await render();
      typeInto("Host", "smtp.mine.test");
      typeInto("Port", "587");
      await clickSave();

      expect(container.textContent).toContain(conflictMessage);
      expect(buttonNamed("Reload")).toBeDefined();
      expect(valueOf("Host")).toEqual("smtp.mine.test");
      expect(valueOf("Port")).toEqual("587");
      expect(valueOf("From address")).toEqual("wiki@example.com");
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("reloads the latest settings and version when Reload is pressed", async () => {
      vi.mocked(client.post)
        .mockResolvedValueOnce({ data: buildState() })
        .mockRejectedValueOnce(new ConflictError(conflictMessage))
        .mockResolvedValueOnce({
          data: buildState({
            version: "v9",
            settings: {
              host: { value: "smtp.latest.test", source: "admin" },
              port: { value: 465, source: "admin" },
              fromEmail: { value: "wiki@example.com", source: "admin" },
            },
          }),
        })
        .mockResolvedValueOnce({ data: buildState({ version: "v10" }) });

      await render();
      typeInto("Host", "smtp.mine.test");
      await clickSave();
      await act(async () => {
        buttonNamed("Reload")?.click();
      });

      expect(client.post).toHaveBeenLastCalledWith("/emailSettings.info", {});
      expect(valueOf("Host")).toEqual("smtp.latest.test");
      expect(valueOf("Port")).toEqual("465");
      expect(rowText("Port")).toMatch(/admin page/i);
      expect(container.textContent).not.toContain(conflictMessage);
      expect(buttonNamed("Reload")).toBeUndefined();

      typeInto("From address", "new@example.com");
      await clickSave();

      expect(client.post).toHaveBeenLastCalledWith("/emailSettings.update", {
        version: "v9",
        settings: { fromEmail: "new@example.com" },
      });
    });

    it("sends nothing more after a 409 until the admin acts", async () => {
      vi.mocked(client.post)
        .mockResolvedValueOnce({ data: buildState() })
        .mockRejectedValueOnce(new ConflictError(conflictMessage));

      await render();
      typeInto("Host", "smtp.mine.test");
      await clickSave();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });

      // The initial load and the one save: no retried update, no reload.
      expect(client.post).toHaveBeenCalledTimes(2);
      expect(valueOf("Host")).toEqual("smtp.mine.test");
    });
  });

  describe("using the environment value", () => {
    const actionLabel = "Use environment value";

    /** The "Use environment value" action in the field's row, if shown. */
    function useEnvironmentActionFor(field: string) {
      return Array.from(rowFor(field)?.querySelectorAll("button") ?? []).find(
        (button) => button.textContent?.trim() === actionLabel
      );
    }

    async function openConfirmationFor(field: string) {
      await act(async () => {
        useEnvironmentActionFor(field)?.click();
      });
    }

    /** The confirm button inside the open confirmation dialog. */
    function confirmButton() {
      return modal.querySelector<HTMLButtonElement>('button[type="submit"]');
    }

    async function confirm() {
      await act(async () => {
        confirmButton()?.click();
      });
    }

    function resetCalls() {
      return vi
        .mocked(client.post)
        .mock.calls.filter((call) => call[0] === "/emailSettings.reset");
    }

    it("offers the action only for values set on the admin page", async () => {
      vi.mocked(client.post).mockResolvedValueOnce({ data: buildState() });

      await render();

      expect(useEnvironmentActionFor("Host")).toBeDefined();
      expect(useEnvironmentActionFor("From address")).toBeDefined();
      expect(useEnvironmentActionFor("Port")).toBeUndefined();
    });

    it("asks for confirmation and sends nothing when cancelled", async () => {
      vi.mocked(client.post).mockResolvedValueOnce({ data: buildState() });

      await render();
      await openConfirmationFor("Host");

      expect(confirmButton()).not.toBeNull();

      // Cancelling closes the modal without confirming.
      act(() => {
        dialogs.closeAllModals();
      });

      expect(confirmButton()).toBeNull();
      expect(resetCalls()).toHaveLength(0);
      expect(rowText("Host")).toMatch(/admin page/i);
    });

    it("sends the version and key on confirm and shows the environment value", async () => {
      vi.mocked(client.post)
        .mockResolvedValueOnce({ data: buildState() })
        .mockResolvedValueOnce({
          data: buildState({
            version: "v4",
            settings: {
              host: { value: "smtp.env.test", source: "environment" },
              port: { value: 2525, source: "environment" },
              fromEmail: { value: "wiki@example.com", source: "admin" },
            },
          }),
        });

      await render();
      await openConfirmationFor("Host");

      expect(resetCalls()).toHaveLength(0);

      await confirm();

      expect(resetCalls()).toEqual([
        ["/emailSettings.reset", { version: "v3", key: "host" }],
      ]);
      expect(valueOf("Host")).toEqual("smtp.env.test");
      const hostRow = rowText("Host");
      expect(hostRow).toMatch(/environment/i);
      expect(hostRow).not.toMatch(/admin page/i);
      expect(useEnvironmentActionFor("Host")).toBeUndefined();
    });

    it("sends the fromEmail key for the from address", async () => {
      vi.mocked(client.post)
        .mockResolvedValueOnce({ data: buildState() })
        .mockResolvedValueOnce({ data: buildState({ version: "v4" }) });

      await render();
      await openConfirmationFor("From address");
      await confirm();

      expect(resetCalls()).toEqual([
        ["/emailSettings.reset", { version: "v3", key: "fromEmail" }],
      ]);
    });

    it("keeps unsaved edits to other fields", async () => {
      vi.mocked(client.post)
        .mockResolvedValueOnce({ data: buildState() })
        .mockResolvedValueOnce({ data: buildState({ version: "v4" }) });

      await render();
      typeInto("From address", "typed@example.com");
      await openConfirmationFor("Host");
      await confirm();

      expect(resetCalls()).toHaveLength(1);
      expect(valueOf("From address")).toEqual("typed@example.com");
    });

    it("shows the Reload message when the reset returns 409", async () => {
      const conflictMessage =
        "Email settings were changed by someone else. Reload to see the latest.";
      vi.mocked(client.post)
        .mockResolvedValueOnce({ data: buildState() })
        .mockRejectedValueOnce(new ConflictError(conflictMessage));

      await render();
      typeInto("Port", "587");
      await openConfirmationFor("Host");
      await confirm();

      expect(container.textContent).toContain(conflictMessage);
      expect(buttonNamed("Reload")).toBeDefined();
      expect(valueOf("Host")).toEqual("smtp.example.com");
      expect(valueOf("Port")).toEqual("587");
      expect(rowText("Host")).toMatch(/admin page/i);
      expect(confirmButton()).toBeNull();
      expect(toast.error).not.toHaveBeenCalled();
    });
  });
});
