import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./http";
import { keycloak } from "../keycloak";
import { issueEdgeR1Credential } from "./edgeCredentials";

vi.mock("./http", () => ({ api: vi.fn() }));
vi.mock("../keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: vi.fn() } }));
const response = { edgeControllerId: "edge", edgeKey: "key", r1Secret: "one-time-secret", epoch: 1, mode: "DEMO", gateState: "OFF", activationId: null };
beforeEach(() => {
  vi.clearAllMocks();
  keycloak.authenticated = true;
  vi.mocked(keycloak.hasRealmRole).mockReturnValue(true);
});

describe("R1 credential issuance", () => {
  it("sends only the authenticated HTTPS-required bodyless issuance POST", async () => {
    vi.mocked(api).mockResolvedValue(response);
    expect(await issueEdgeR1Credential("tenant", "site")).toEqual(response);
    expect(api).toHaveBeenCalledExactlyOnceWith(
      "/api/admin/tenants/tenant/sites/site/edge-controller/r1-credential/issue",
      { method: "POST", requireHttps: true, handle403Redirect: false },
    );
    expect(keycloak.hasRealmRole).toHaveBeenCalledWith("ROOT_ADMIN");
  });
  it.each(["not-root", "logged-out"])("blocks %s before any request", async (state) => {
    keycloak.authenticated = state !== "logged-out";
    vi.mocked(keycloak.hasRealmRole).mockReturnValue(state !== "not-root");
    await expect(issueEdgeR1Credential("t", "s")).rejects.toThrow("ROOT_ADMIN");
    expect(api).not.toHaveBeenCalled();
  });
  it("accepts a null secret without inventing or retrieving one", async () => {
    vi.mocked(api).mockResolvedValue({ ...response, r1Secret: null });
    expect((await issueEdgeR1Credential("t", "s")).r1Secret).toBeNull();
    expect(api).toHaveBeenCalledTimes(1);
  });
  it("sanitizes backend error bodies and does not retry", async () => {
    vi.mocked(api).mockRejectedValue({ status: 403, message: "sensitive-error", body: { r1Secret: "secret" } });
    await expect(issueEdgeR1Credential("t", "s")).rejects.toThrow(/^R1 credential issuance failed\./);
    expect(api).toHaveBeenCalledTimes(1);
  });
  it("rejects malformed successful responses", async () => {
    vi.mocked(api).mockResolvedValue({ r1Secret: "secret" });
    await expect(issueEdgeR1Credential("t", "s")).rejects.toThrow("issuance failed");
  });
});
