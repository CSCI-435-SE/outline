import * as React from "react";
import ReactDOM from "react-dom";
import { act } from "react-dom/test-utils";
import { settingsPath } from "~/utils/routeHelpers";
import useSettingsConfig from "./useSettingsConfig";

const session = vi.hoisted(() => {
  const state: { isAdmin: boolean } = { isAdmin: false };
  return state;
});

vi.mock("~/hooks/useStores", () => ({
  default: () => ({ integrations: { fetchAll: vi.fn() } }),
}));
vi.mock("~/hooks/useCurrentUser", () => ({
  default: () => ({ isAdmin: session.isAdmin }),
}));
vi.mock("~/hooks/useCurrentTeam", () => ({ default: () => ({}) }));
// Team "update" is the admin ability, matching the API's admin-only check.
vi.mock("~/hooks/usePolicy", () => ({
  default: () => ({ update: session.isAdmin }),
}));

describe("useSettingsConfig", () => {
  let container: HTMLDivElement;
  let items: { name: string; path: string }[];

  function Harness() {
    items = useSettingsConfig().map(({ name, path }) => ({ name, path }));
    return null;
  }

  beforeEach(() => {
    items = [];
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    ReactDOM.unmountComponentAtNode(container);
    container.remove();
  });

  function render() {
    act(() => {
      ReactDOM.render(<Harness />, container);
    });
  }

  it("includes an Email section for admins", () => {
    session.isAdmin = true;

    render();

    expect(items).toContainEqual({
      name: "Email",
      path: settingsPath("email"),
    });
  });

  it("does not include an Email section for non-admins", () => {
    session.isAdmin = false;

    render();

    expect(items.map((item) => item.name)).not.toContain("Email");
    expect(items.map((item) => item.path)).not.toContain(settingsPath("email"));
  });
});
