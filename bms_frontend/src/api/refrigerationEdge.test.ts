import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  loadRefrigerationEdges, submitRefrigerationEdgeMutation, type RefrigerationEdge, type RefrigerationEdgeMutation,
} from "./refrigeration";

const { config, updateToken } = vi.hoisted(() => ({
  config: { BACKEND_URL: "https://example.invalid" },
  updateToken: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/utils/config", () => config);
vi.mock("@/keycloak", () => ({ keycloak: { token: "fictional-jwt", updateToken } }));

const tenantId = "11111111-1111-1111-1111-111111111111";
const siteId = "22222222-2222-2222-2222-222222222222";
const edgeId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const path = `/api/tenants/${tenantId}/sites/${siteId}/refrigeration/edge-controllers`;
const edge: RefrigerationEdge = {
  edgeId, tenantId, siteId, edgeKey: "fixture-key", displayName: "Cold room",
  lifecycleStatus: "ACTIVE", credentialState: "UNISSUED",
  operatingMode: "PRODUCTION",
  permittedActions: ["UPDATE_DISPLAY_NAME", "INACTIVATE", "DECOMMISSION", "ISSUE_CREDENTIAL", "DELETE"],
  createdAt: "2026-12-14T01:02:03.123456Z", lastSeenAt: null, softwareVersion: null,
};
const credential = {
  edgeId, edgeKey: edge.edgeKey, secret: "fictional-credential", credentialEpoch: 1, issuedAt: edge.createdAt,
};
const fetchMock = vi.fn<typeof fetch>();
const signal = () => new AbortController().signal;
const read = (requestSignal = signal()) => loadRefrigerationEdges(tenantId, siteId, requestSignal);

function reply(body: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json" },
  }));
}

beforeEach(() => {
  config.BACKEND_URL = "https://example.invalid";
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it("uses authenticated site-scoped inventory and projects only the verified fields", async () => {
  const requestSignal = signal();
  reply([{ ...edge, secret: credential.secret, nested: { hash: "fixture-hash" } }]);
  const rows = await read(requestSignal);
  expect(rows).toEqual([edge]);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`https://example.invalid${path}`, expect.objectContaining({
    method: "GET", signal: requestSignal, headers: { Authorization: "Bearer fictional-jwt" },
  }));
});

it.each([
  [{ ...edge, tenantId: siteId }],
  [{ ...edge, siteId: tenantId }],
  [{ ...edge, lifecycleStatus: "UNKNOWN" }],
  [{ ...edge, credentialState: "UNKNOWN" }],
  [{ ...edge, lastSeenAt: "not-a-timestamp" }],
  [edge, { ...edge, edgeId: edgeId.toUpperCase(), edgeKey: "second-key" }],
  [edge, { ...edge, edgeId: siteId }],
].map((rows) => ({ rows })))("rejects invalid scope, state, heartbeat or duplicate identities %#", async ({ rows }) => {
  reply(rows);
  await expect(read()).rejects.toMatchObject({ kind: "unconfirmed" });
});

it.each([undefined, null, "DELETE", ["DELETE", null]])("fails closed for malformed or missing permissions %j", async (value) => {
  reply([{ ...edge, permittedActions: value }]);
  await expect(read()).resolves.toEqual([{ ...edge, permittedActions: [] }]);
});

it("ignores unknown permission identifiers without losing known ones", async () => {
  reply([{ ...edge, permittedActions: ["DELETE", "REMOVE", "delete", "DELETE"] }]);
  await expect(read()).resolves.toEqual([{ ...edge, permittedActions: ["DELETE"] }]);
});

it("registers using only the trimmed display name and validates the 201 UNISSUED response", async () => {
  reply(edge, 201);
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId,
    { kind: "register", displayName: " Cold room " }, signal())).resolves.toBeUndefined();
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`https://example.invalid${path}`, expect.objectContaining({
    method: "POST", body: JSON.stringify({ displayName: edge.displayName }),
  }));
  reply(edge, 200);
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId,
    { kind: "register", displayName: edge.displayName }, signal())).rejects.toMatchObject({ kind: "unconfirmed" });
});

it.each(["issue", "rotate", "revoke", "reissue"] as const)("uses a bodyless authenticated HTTPS %s POST with cache and redirect protections", async (kind) => {
  const permission = { issue: "ISSUE_CREDENTIAL", rotate: "ROTATE_CREDENTIAL", revoke: "REVOKE_CREDENTIAL", reissue: "REISSUE_CREDENTIAL" } as const;
  const replacement = { ...credential, credentialEpoch: kind === "reissue" ? 3 : 2 };
  const response = kind === "issue" ? credential : kind === "revoke" ? { ...edge, credentialState: "REVOKED" } : replacement;
  reply({ ...response, unexpected: "fixture-data" });
  const requestSignal = signal();
  const result = await submitRefrigerationEdgeMutation(tenantId, siteId, {
    kind, edge: {
      ...edge, permittedActions: [permission[kind]],
      credentialState: kind === "issue" ? "UNISSUED" : kind === "reissue" ? "REVOKED" : "ACTIVE",
    },
  }, requestSignal);
  expect(result).toEqual(kind === "revoke" ? undefined : response);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`https://example.invalid${path}/${edgeId}/credential/${kind}`, expect.objectContaining({
    method: "POST", body: undefined, signal: requestSignal, cache: "no-store", redirect: "error",
    headers: { Authorization: "Bearer fictional-jwt" },
  }));
});

it("rejects an insecure revocation endpoint before fetch", async () => {
  // The client resolves a relative API URL against the browser origin before issuing the request.
  vi.resetModules();
  config.BACKEND_URL = "http://example.invalid";
  const { submitRefrigerationEdgeMutation: submit } = await import("./refrigeration");
  await expect(submit(tenantId, siteId, {
    kind: "revoke", edge: { ...edge, credentialState: "ACTIVE", permittedActions: ["REVOKE_CREDENTIAL"] },
  }, signal())).rejects.toMatchObject({ kind: "https" });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("rejects disallowed actions and out-of-scope targets before fetch", async () => {
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId, { kind: "rotate", edge }, signal()))
    .rejects.toMatchObject({ kind: "denied" });
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId,
    { kind: "delete", edge: { ...edge, permittedActions: [] } }, signal())).rejects.toMatchObject({ kind: "denied" });
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId,
    { kind: "issue", edge: { ...edge, siteId: tenantId } }, signal())).rejects.toMatchObject({ kind: "unconfirmed" });
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  { edgeId: siteId }, { edgeKey: "other-key" }, { secret: null }, { credentialEpoch: 0 }, { issuedAt: null },
].map((replacement) => ({ replacement })))("discards invalid provisioning responses %#", async ({ replacement }) => {
  reply({ ...credential, ...replacement });
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId, { kind: "issue", edge }, signal()))
    .rejects.toMatchObject({ kind: "unconfirmed", message: "The server response could not be confirmed." });
});

it("rejects revocation results for another controller or an unexpected state", async () => {
  const active: RefrigerationEdge = { ...edge, credentialState: "ACTIVE", permittedActions: ["REVOKE_CREDENTIAL"] };
  const mutation = { kind: "revoke", edge: active } as const;
  reply({ ...edge, edgeId: siteId, credentialState: "REVOKED" });
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId, mutation, signal()))
    .rejects.toMatchObject({ kind: "unconfirmed" });
  reply({ ...edge, credentialState: "ACTIVE" });
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId, mutation, signal()))
    .rejects.toMatchObject({ kind: "unconfirmed" });
});

it("updates only the trimmed display name with a site-scoped PUT", async () => {
  const submitName = (displayName: string) =>
    submitRefrigerationEdgeMutation(tenantId, siteId, { kind: "edit", edge, displayName }, signal());
  await expect(submitName(" ")).rejects.toMatchObject({ kind: "invalid" });
  await expect(submitName("x".repeat(256))).rejects.toMatchObject({ kind: "invalid" });
  expect(fetchMock).not.toHaveBeenCalled();
  reply({ ...edge, displayName: "Renamed" });
  await expect(submitName(" Renamed ")).resolves.toBeUndefined();
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`https://example.invalid${path}/${edgeId}`, expect.objectContaining({
    method: "PUT", body: JSON.stringify({ displayName: "Renamed" }),
  }));
  reply({ ...edge, displayName: "Other" });
  await expect(submitName("Renamed")).rejects.toMatchObject({ kind: "unconfirmed" });
});

it.each([
  { kind: "activate", permission: "ACTIVATE", before: "INACTIVE", after: "ACTIVE" },
  { kind: "inactivate", permission: "INACTIVATE", before: "ACTIVE", after: "INACTIVE" },
  { kind: "decommission", permission: "DECOMMISSION", before: "ACTIVE", after: "DECOMMISSIONED" },
] as const)("posts the lifecycle change $kind and validates the returned state", async ({ kind, permission, before, after }) => {
  const target: RefrigerationEdge = { ...edge, lifecycleStatus: before, permittedActions: [permission] };
  const submit = () => submitRefrigerationEdgeMutation(tenantId, siteId, { kind, edge: target }, signal());
  reply({ ...edge, lifecycleStatus: after });
  await expect(submit()).resolves.toBeUndefined();
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`https://example.invalid${path}/${edgeId}/${kind}`, expect.objectContaining({
    method: "POST", body: undefined,
  }));
  reply({ ...edge, lifecycleStatus: before });
  await expect(submit()).rejects.toMatchObject({ kind: "unconfirmed" });
});

it.each(["ACTIVE", "INACTIVE", "DECOMMISSIONED"] as const)("accepts bodyless HTTP 204 and requires it for deletion from %s", async (status) => {
  const target: RefrigerationEdge = { ...edge, lifecycleStatus: status, permittedActions: ["DELETE"] };
  const submit = () => submitRefrigerationEdgeMutation(tenantId, siteId, { kind: "delete", edge: target }, signal());
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await expect(submit()).resolves.toBeUndefined();
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`https://example.invalid${path}/${edgeId}`, expect.objectContaining({
    method: "DELETE", body: undefined, headers: { Authorization: "Bearer fictional-jwt" },
  }));
  reply({}, 200);
  await expect(submit()).rejects.toMatchObject({ kind: "unconfirmed" });
});

it.each([
  { status: 409, code: "EDGE_LIFECYCLE_CONFLICT", kind: "lifecycleConflict", action: "inactivate" },
  { status: 409, code: "EDGE_DELETE_CONFLICT", kind: "deleteConflict", action: "delete" },
  { status: 401, code: "UNAUTHORIZED", kind: "denied", action: "delete" },
  { status: 403, code: "ACCESS_DENIED", kind: "denied", action: "delete" },
] as const)("sanitizes $code for $action", async ({ status, code, kind, action }) => {
  const mutation: RefrigerationEdgeMutation = { kind: action, edge };
  reply({ code, message: credential.secret }, status);
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId, mutation, signal())).rejects.toMatchObject({ kind });
});

it("drops private response bodies and never retries a redirect or other network failure", async () => {
  reply({ code: "EDGE_CREDENTIAL_STATE_CONFLICT", message: credential.secret, secret: credential.secret }, 409);
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId, { kind: "issue", edge }, signal()))
    .rejects.toMatchObject({ kind: "conflict", message: "The controller’s credential state changed." });
  fetchMock.mockRejectedValueOnce(new TypeError(credential.secret));
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId, { kind: "issue", edge }, signal()))
    .rejects.toMatchObject({ kind: "unconfirmed", message: "The server response could not be confirmed." });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("discards an inventory response that completes after cancellation", async () => {
  const controller = new AbortController();
  let complete!: (response: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { complete = resolve; }));
  const pending = read(controller.signal);
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  controller.abort();
  complete(new Response(JSON.stringify([edge]), { headers: { "Content-Type": "application/json" } }));
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});
