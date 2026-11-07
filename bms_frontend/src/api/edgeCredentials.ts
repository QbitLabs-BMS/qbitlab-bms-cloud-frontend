import { keycloak } from "../keycloak";
import { api } from "./http";

export type EdgeR1CredentialResponse = {
  edgeControllerId: string;
  edgeKey: string;
  r1Secret?: string | null;
  epoch: number;
  mode: string;
  gateState: string;
  activationId?: string | null;
};

export async function issueEdgeR1Credential(
  tenantId: string,
  siteId: string,
): Promise<EdgeR1CredentialResponse> {
  if (!keycloak.authenticated || !keycloak.hasRealmRole("ROOT_ADMIN")) {
    throw new Error("R1 credential issuance requires ROOT_ADMIN.");
  }

  try {
    const response = await api<EdgeR1CredentialResponse>(
      `/api/admin/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}/edge-controller/r1-credential/issue`,
      { method: "POST", requireHttps: true, handle403Redirect: false },
    );
    if (
      !response || typeof response.edgeControllerId !== "string" ||
      typeof response.edgeKey !== "string" ||
      !(response.r1Secret === undefined || response.r1Secret === null || typeof response.r1Secret === "string") ||
      !Number.isFinite(response.epoch) || typeof response.mode !== "string" ||
      typeof response.gateState !== "string" ||
      !(response.activationId === undefined || response.activationId === null || typeof response.activationId === "string")
    ) {
      throw new Error("Invalid response");
    }
    return { ...response, r1Secret: response.r1Secret ?? null, activationId: response.activationId ?? null };
  } catch {
    // Never propagate backend response bodies, which may contain a secret.
    throw new Error("R1 credential issuance failed. Check HTTPS configuration and backend authorization. Do not retry automatically.");
  }
}
