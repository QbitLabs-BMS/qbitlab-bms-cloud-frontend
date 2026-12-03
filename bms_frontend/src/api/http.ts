/* eslint-disable @typescript-eslint/no-explicit-any */
import { keycloak } from "../keycloak";
import { BACKEND_URL } from "../utils/config";
import { navigateTo } from "../utils/navigation";

const BASE_URL = BACKEND_URL.replace(/\/+$/, "");

type ApiOptions = {
  method?: string;
  body?: BodyInit | null;
  headers?: Record<string, string>;
  auth?: boolean;
  handle403Redirect?: boolean;
  requireHttps?: boolean;
  signal?: AbortSignal;
  expectedStatus?: number;
  responseType?: "blob";
};

type ApiError = {
  status: number;
  message: string;
  body?: unknown;
};

function buildApiUrl(path: string): string {
  const cleanPath = `/${path}`.replace(/\/+/g, "/");
  return `${BASE_URL}${cleanPath}`;
}

export async function api<T>(
  path: string,
  options: ApiOptions = {}
): Promise<T> {
  const {
    auth = true,
    headers,
    body,
    handle403Redirect = true,
    requireHttps = false,
    signal,
    expectedStatus,
    responseType,
    ...rest
  } = options;

  signal?.throwIfAborted();
  const url = buildApiUrl(path);
  if (requireHttps) {
    const resolvedUrl = new URL(url, window.location.origin);
    if (resolvedUrl.protocol !== "https:") {
      throw new Error("Credential issuance requires an HTTPS API endpoint.");
    }
  }

  if (auth) {
    if (!keycloak) {
      throw new Error("Keycloak not initialized");
    }

    try {
      await keycloak.updateToken(30);
    } catch (e) {
      signal?.throwIfAborted();
      await keycloak.login();
      throw e;
    }

    signal?.throwIfAborted();
    if (!keycloak.token) {
      throw new Error("No access token");
    }
  }

  const isFormData = body instanceof FormData;

  const finalHeaders: Record<string, string> = {
    ...(headers ?? {}),
    ...(auth && keycloak?.token
      ? { Authorization: `Bearer ${keycloak.token}` }
      : {}),
  };

  if (!isFormData && body != null && !finalHeaders["Content-Type"]) {
    finalHeaders["Content-Type"] = "application/json";
  }

  const res = await fetch(url, {
    ...rest,
    method: rest.method ?? "GET",
    body,
    headers: finalHeaders,
    signal,
    ...(requireHttps ? { cache: "no-store", redirect: "error" } as const : {}),
  });

  signal?.throwIfAborted();

  // if (res.status === 401) {
  //   await keycloak.login();
  //   throw { status: 401, message: "Unauthorized" } as ApiError;
  // }

  if (res.status === 401) {
    console.error("API returned 401 Unauthorized. Token may be invalid or backend issuer config may be wrong.");

    throw {
      status: 401,
      message: "Unauthorized. Please check backend Keycloak issuer configuration.",
    } as ApiError;
  }

  if (res.status === 403) {
    if (handle403Redirect && window.location.pathname !== "/access-denied") {
      navigateTo("/access-denied");
    }

    throw {
      status: 403,
      message: "Forbidden",
    } as ApiError;
  }

  if (!res.ok) {
    let errorBody: unknown;
    let message = `Request failed (${res.status})`;

    try {
      errorBody = await res.json();

      if (
        errorBody &&
        typeof errorBody === "object" &&
        "message" in errorBody
      ) {
        message = (errorBody as any).message;
      }
    } catch {
      const text = await res.text().catch(() => "");
      errorBody = text;

      if (text) {
        message = text;
      }
    }

    throw {
      status: res.status,
      message,
      body: errorBody,
    } as ApiError;
  }

  if (expectedStatus !== undefined && res.status !== expectedStatus) {
    throw { status: res.status, message: `Unexpected HTTP ${res.status}. The operation could not be confirmed.` } as ApiError;
  }

  if (res.status === 204) {
    return undefined as T;
  }

  if (responseType === "blob") return (await res.blob()) as T;

  const contentType = res.headers.get("Content-Type") ?? "";

  if (!contentType.includes("application/json")) {
    return undefined as T;
  }

  return (await res.json()) as T;
}
