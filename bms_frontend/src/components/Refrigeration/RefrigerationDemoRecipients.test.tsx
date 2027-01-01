import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RefrigerationDemoRecipients } from "./RefrigerationDemoRecipients";

const { request, session } = vi.hoisted(() => ({ request: vi.fn(), session: {
  authenticated: true, hasRealmRole: (role: string): boolean => role === "ROOT_ADMIN", subject: "root",
} }));
vi.mock("@/api/http", () => ({ api: request }));
vi.mock("@/keycloak", () => ({ keycloak: session, onSessionLoss: () => () => undefined }));
const props = { tenantId: "tenant-a", siteId: "site-a" };
const base = "/api/tenants/tenant-a/sites/site-a/refrigeration/demo-notification-recipients";
let recipients: { userId: string; authorisedAt: string; authorisedBy: string }[];
const users = [{ id: "candidate", username: "Site candidate", enabled: true, notificationEnabled: true,
  sites: [{ tenantId: "tenant-a", siteId: "site-a" }] },
  { id: "other", username: "Other site", enabled: true, notificationEnabled: true,
    sites: [{ tenantId: "tenant-a", siteId: "site-b" }] }];
beforeEach(() => {
  request.mockReset();
  session.authenticated = true;
  recipients = [{ userId: "former", authorisedAt: "2027-01-01", authorisedBy: "root" }];
  request.mockImplementation((path: string, options?: { method?: string; body?: string }) => {
    if (path === base && !options?.method) return Promise.resolve([...recipients]);
    if (path.startsWith("/api/admin/users")) return Promise.resolve({ content: users, totalPages: 1 });
    if (path.startsWith(`${base}/`) && options?.method === "PUT") {
      const id = path.substring(base.length + 1);
      if (JSON.parse(options.body || "{}").enabled) recipients.push({ userId: id, authorisedAt: "now", authorisedBy: "root" });
      else recipients = recipients.filter(row => row.userId !== id);
      return Promise.resolve(undefined);
    }
    throw new Error(path);
  });
});
afterEach(cleanup);

it("shows site candidates, authorizes one, and revokes an existing recipient absent from candidates", async () => {
  render(<RefrigerationDemoRecipients {...props} />);
  expect(await screen.findByText("former")).toBeInTheDocument();
  expect(screen.getByText("Site candidate")).toBeInTheDocument();
  expect(screen.queryByText("Other site")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
  await waitFor(() => expect(screen.queryByText("former")).toBeNull());
  fireEvent.change(screen.getByLabelText("Site assigned user candidate"), { target: { value: "candidate" } });
  fireEvent.click(screen.getByRole("button", { name: "Authorize DEMO test emails" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(`${base}/candidate`, expect.objectContaining({
    method: "PUT", body: JSON.stringify({ enabled: true }), expectedStatus: 204,
  })));
  expect(request).toHaveBeenCalledWith(`${base}/former`, expect.objectContaining({ body: JSON.stringify({ enabled: false }) }));
});

it("hides administration without ROOT_ADMIN and reports backend eligibility rejection", async () => {
  session.hasRealmRole = () => false;
  const { rerender } = render(<RefrigerationDemoRecipients {...props} />);
  expect(screen.queryByText("DEMO test email recipients")).toBeNull();
  expect(request).not.toHaveBeenCalled();
  session.hasRealmRole = (role: string) => role === "ROOT_ADMIN";
  request.mockImplementation((path: string, options?: { method?: string }) => {
    if (path === base) return Promise.resolve([]);
    if (path.startsWith("/api/admin/users")) return Promise.resolve({ content: users, totalPages: 1 });
    if (options?.method === "PUT") return Promise.reject({ status: 409 });
  });
  rerender(<RefrigerationDemoRecipients {...props} />);
  await screen.findByText("Site candidate");
  fireEvent.change(screen.getByLabelText("Site assigned user candidate"), { target: { value: "candidate" } });
  fireEvent.click(screen.getByRole("button", { name: "Authorize DEMO test emails" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("backend rejected");
});

it("clears recipient state when switching sites", async () => {
  const { rerender } = render(<RefrigerationDemoRecipients {...props} />);
  expect(await screen.findByText("former")).toBeInTheDocument();
  request.mockImplementation((path: string) => path.includes("site-b") ? Promise.resolve([])
    : path.startsWith("/api/admin/users") ? Promise.resolve({ content: [], totalPages: 1 }) : Promise.resolve([]));
  rerender(<RefrigerationDemoRecipients tenantId="tenant-a" siteId="site-b" />);
  await waitFor(() => expect(screen.queryByText("former")).toBeNull());
});
