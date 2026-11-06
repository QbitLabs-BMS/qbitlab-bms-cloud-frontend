import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BmsApi } from "@/api/bms";
import Topbar from "./Topbar";

const auth = vi.hoisted(() => ({ authenticated: true, root: false }));
vi.mock("@/keycloak", () => ({ keycloak: {
  get authenticated() { return auth.authenticated; },
  hasRealmRole: (role: string) => role === "ROOT_ADMIN" && auth.root,
} }));
vi.mock("@/api/bms", () => ({ BmsApi: { getCurrentUser: vi.fn() } }));
vi.mock("@/components/Dashboard/DashboardNotificationIcons", () => ({ default: () => null }));

beforeEach(() => { vi.clearAllMocks(); auth.authenticated = true; auth.root = false; });
afterEach(cleanup);

async function showUser(roles: string[]) {
  vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ keycloakUserId: "user", name: "Anura", roles });
  render(<Topbar />);
  return screen.findByRole("button", { name: /^Welcome Anura/ });
}

describe("topbar role label", () => {
  it.each([
    ["ROOT_ADMIN", "BMS_ADMIN"],
    ["BMS_ADMIN", "ROOT_ADMIN"],
    ["ADMIN", "BMS_ADMIN", "ROOT_ADMIN"],
    ["ROOT_ADMIN"],
    ["BMS_ADMIN"],
  ].map((roles) => ({ roles })))("prioritizes the authenticated ROOT_ADMIN realm role for backend roles $roles", async ({ roles }) => {
    auth.root = true;
    expect(await showUser(roles)).toHaveTextContent("Welcome Anura Root Admin");
  });

  it.each([
    ["ADMIN", "Admin"], ["BMS_ADMIN", "Admin"],
    ["ROLE_BMS_ADMIN", "Admin"], ["SITE_MANAGER", "Site Manager"],
    ["TECHNICIAN", "Technician"], ["FACILITY_MANAGER", "Facility Manager"],
    ["ROOT_ADMIN", ""], ["UNKNOWN", ""],
  ])("preserves the non-root label for %s", async (role, label) => {
    expect(await showUser([role])).toHaveTextContent(new RegExp(`^Welcome Anura${label ? ` ${label}` : ""}$`));
  });

  it("does not display Root Admin for an unauthenticated session", async () => {
    auth.root = true;
    auth.authenticated = false;
    expect(await showUser(["BMS_ADMIN", "ROOT_ADMIN"])).toHaveTextContent(/^Welcome Anura Admin$/);
  });

  it("preserves the existing fallback order for non-root users", async () => {
    expect(await showUser(["TECHNICIAN", "BMS_ADMIN"])).toHaveTextContent(/^Welcome Anura Technician$/);
  });
});
