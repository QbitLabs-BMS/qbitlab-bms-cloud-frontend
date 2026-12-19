import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import OnboardingPage from "./OnboardingPage";
import { api } from "@/api/http";

vi.mock("@/api/http", () => ({ api: vi.fn() }));
vi.mock("@/keycloak", () => ({ keycloak: { subject: "owner-1" } }));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

function fillTenant() {
  fireEvent.change(screen.getByPlaceholderText("e.g., QbitLab Facilities"), { target: { value: "Tenant" } });
  fireEvent.change(screen.getByPlaceholderText("e.g., 123 Lincoln Road"), { target: { value: "1 Main Street" } });
  fireEvent.change(screen.getByPlaceholderText("e.g., Auckland"), { target: { value: "Auckland" } });
  fireEvent.change(screen.getByPlaceholderText("e.g., 0612"), { target: { value: "1010" } });
}

async function fillAndCreateSite() {
  fireEvent.change(screen.getByPlaceholderText("e.g., Auckland Office"), { target: { value: "Site" } });
  fireEvent.change(screen.getByPlaceholderText("e.g., 42 Queen St"), { target: { value: "2 Main Street" } });
  fireEvent.change(screen.getByPlaceholderText("e.g., Auckland"), { target: { value: "Auckland" } });
  fireEvent.change(screen.getByPlaceholderText("e.g., 1010"), { target: { value: "1010" } });
  fireEvent.click(screen.getByRole("button", { name: "Create Site" }));
}

it("supports Refrigeration-only onboarding without HVAC equipment", async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ tenantId: "t", name: "Tenant" })
    .mockResolvedValueOnce({ tenantId: "t", siteId: "s", siteName: "Site" });
  render(<OnboardingPage />);
  fillTenant();
  fireEvent.click(screen.getByRole("checkbox", { name: "HVAC" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Refrigeration" }));
  fireEvent.click(screen.getByRole("button", { name: "Create Tenant" }));
  await screen.findByRole("heading", { name: "Create Site" });
  await fillAndCreateSite();
  expect(await screen.findByText(/Refrigeration onboarding does not require HVAC equipment/)).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Register HVAC" })).toBeNull();
  expect(JSON.parse(String(vi.mocked(api).mock.calls[0][1]?.body))).toMatchObject({ modules: ["REFRIGERATION"], ownerUserId: "owner-1" });
  expect(JSON.parse(String(vi.mocked(api).mock.calls[1][1]?.body))).toMatchObject({ modules: ["REFRIGERATION"] });
});

it("preserves the existing HVAC onboarding step", async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ tenantId: "t", name: "Tenant" })
    .mockResolvedValueOnce({ tenantId: "t", siteId: "s", siteName: "Site" });
  render(<OnboardingPage />);
  fillTenant();
  fireEvent.click(screen.getByRole("button", { name: "Create Tenant" }));
  await screen.findByRole("heading", { name: "Create Site" });
  await fillAndCreateSite();
  await waitFor(() => expect(screen.getByRole("heading", { name: "Register HVAC" })).toBeVisible());
});
