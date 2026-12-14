import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  loadRefrigerationEdges, submitRefrigerationEdgeMutation, type RefrigerationEdge,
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
  credentialState: "UNISSUED", createdAt: "2026-12-14T01:02:03.123456Z", lastSeenAt: null, softwareVersion: null,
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
  [{ ...edge, credentialState: "UNKNOWN" }],
  [{ ...edge, lastSeenAt: "not-a-timestamp" }],
  [edge, { ...edge, edgeId: edgeId.toUpperCase(), edgeKey: "second-key" }],
  [edge, { ...edge, edgeId: siteId }],
].map((rows) => ({ rows })))("rejects invalid scope, state, heartbeat or duplicate identities %#", async ({ rows }) => {
  reply(rows);
  await expect(read()).rejects.toMatchObject({ kind: "unconfirmed" });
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

it.each(["issue", "rotate", "revoke"] as const)("uses a bodyless authenticated HTTPS %s POST with cache and redirect protections", async (kind) => {
  const rotated = { ...credential, credentialEpoch: 2 };
  const response = kind === "issue" ? credential : kind === "rotate" ? rotated : { ...edge, credentialState: "REVOKED" };
  reply({ ...response, unexpected: "fixture-data" });
  const requestSignal = signal();
  const result = await submitRefrigerationEdgeMutation(tenantId, siteId, {
    kind, edge: kind === "issue" ? edge : { ...edge, credentialState: "ACTIVE" },
  }, requestSignal);
  expect(result).toEqual(kind === "issue" ? credential : kind === "rotate" ? rotated : undefined);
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
    kind: "revoke", edge: { ...edge, credentialState: "ACTIVE" },
  }, signal())).rejects.toMatchObject({ kind: "https" });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("rejects disallowed actions and out-of-scope targets before fetch", async () => {
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId, { kind: "rotate", edge }, signal()))
    .rejects.toMatchObject({ kind: "conflict" });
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
  const mutation = { kind: "revoke", edge: { ...edge, credentialState: "ACTIVE" } } as const;
  reply({ ...edge, edgeId: siteId, credentialState: "REVOKED" });
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId, mutation, signal()))
    .rejects.toMatchObject({ kind: "unconfirmed" });
  reply({ ...edge, credentialState: "ACTIVE" });
  await expect(submitRefrigerationEdgeMutation(tenantId, siteId, mutation, signal()))
    .rejects.toMatchObject({ kind: "unconfirmed" });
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
