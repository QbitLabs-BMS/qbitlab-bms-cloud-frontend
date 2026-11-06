import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  config: { BACKEND_URL: "https://api.example.test" },
  keycloak: {
    token: "test-access-token",
    updateToken: vi.fn(),
    login: vi.fn(),
  },
  navigateTo: vi.fn(),
}));

vi.mock("../utils/config", () => mocks.config);
vi.mock("../keycloak", () => ({ keycloak: mocks.keycloak }));
vi.mock("../utils/navigation", () => ({ navigateTo: mocks.navigateTo }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.config.BACKEND_URL = "https://api.example.test";
  mocks.keycloak.token = "test-access-token";
  mocks.keycloak.updateToken.mockResolvedValue(true);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
    JSON.stringify({ ok: true }),
    { headers: { "Content-Type": "application/json" } },
  )));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("HTTPS-required API requests", () => {
  it.each(["http://api.example.test", "/proxy"])(
    "rejects insecure resolution of %s before authentication or fetch",
    async (base) => {
      mocks.config.BACKEND_URL = base;
      const { api } = await import("./http");
      await expect(api("/credentials", { requireHttps: true })).rejects.toThrow("HTTPS");
      expect(mocks.keycloak.updateToken).not.toHaveBeenCalled();
      expect(mocks.keycloak.login).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("uses refreshed authentication over HTTPS without logging credentials", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { api } = await import("./http");
    await expect(api("/credentials", { method: "POST", requireHttps: true }))
      .resolves.toEqual({ ok: true });
    expect(mocks.keycloak.updateToken).toHaveBeenCalledWith(30);
    expect(fetch).toHaveBeenCalledWith("https://api.example.test/credentials", {
      method: "POST",
      body: undefined,
      headers: { Authorization: "Bearer test-access-token" },
      cache: "no-store",
      redirect: "error",
    });
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("allows a same-origin proxy on an HTTPS page", async () => {
    vi.stubGlobal("location", new URL("https://frontend.example.test"));
    mocks.config.BACKEND_URL = "/proxy";
    const { api } = await import("./http");
    await api("/credentials", { requireHttps: true });
    expect(fetch).toHaveBeenCalledWith("/proxy/credentials", expect.objectContaining({
      cache: "no-store", redirect: "error",
    }));
  });

  it("preserves existing requests that do not opt into HTTPS enforcement", async () => {
    mocks.config.BACKEND_URL = "http://api.example.test";
    const { api } = await import("./http");
    await api("/existing");
    expect(fetch).toHaveBeenCalledWith("http://api.example.test/existing", {
      method: "GET", body: undefined,
      headers: { Authorization: "Bearer test-access-token" },
    });
  });

  it("returns forbidden without redirect when requested", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 403 }));
    const { api } = await import("./http");
    await expect(api("/credentials", { requireHttps: true, handle403Redirect: false }))
      .rejects.toMatchObject({ status: 403, message: "Forbidden" });
    expect(mocks.navigateTo).not.toHaveBeenCalled();
  });
});
