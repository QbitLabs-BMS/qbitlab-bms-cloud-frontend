import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DashboardNotificationIcons from "./DashboardNotificationIcons";

const { api } = vi.hoisted(() => ({ api: {
  getDashboardNotifications: vi.fn(), markDashboardNotificationAsRead: vi.fn(), dismissDashboardNotification: vi.fn(),
} }));
vi.mock("@/api/bms", () => ({ BmsApi: api }));

const item = (id: string, link: string, title = "DEMO TEST cold room alarm") => ({
  id, type: "ALARM", severity: "CRITICAL", title, message: "DEMO TEST temperature high",
  tenantId: "tenant-a", siteId: "site-a", hvacId: null, externalDeviceId: null, link, createdAt: "2027-01-02T00:00:00Z",
});
const refrigeration = item("refrigeration", "/refrigeration/tenants/tenant-a/sites/site-a");
const hvac = item("hvac", "/hvac/details", "HVAC alarm");
const summary = (alarms = [refrigeration, hvac], alarmCount = alarms.length) => ({
  alarmCount, messageCount: 0, alarms, messages: [],
});
function view() { return <MemoryRouter initialEntries={["/dashboard"]}>
  <DashboardNotificationIcons />
  <Routes><Route path="/dashboard" element={null} /><Route path="/refrigeration/tenants/:tenant/sites/:site" element={<p>Refrigeration destination</p>} />
    <Route path="/hvac/details" element={<p>HVAC destination</p>} /></Routes>
</MemoryRouter>; }
beforeEach(() => { vi.resetAllMocks(); api.getDashboardNotifications.mockResolvedValue(summary());
  api.markDashboardNotificationAsRead.mockResolvedValue(undefined); api.dismissDashboardNotification.mockResolvedValue(undefined); });
afterEach(cleanup);

it("renders refrigeration test text and HVAC notifications with backend count", async () => {
  api.getDashboardNotifications.mockResolvedValue(summary([refrigeration, hvac], 7));
  render(view());
  expect(await screen.findByText("7")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Failure alarms" }));
  expect(await screen.findByText("DEMO TEST cold room alarm")).toBeInTheDocument();
  expect(screen.getAllByText("DEMO TEST temperature high").length).toBeGreaterThan(0);
  expect(screen.getByText("HVAC alarm")).toBeInTheDocument();
});

it("marks read, refreshes backend counts and navigates within the app", async () => {
  api.getDashboardNotifications.mockResolvedValueOnce(summary()).mockResolvedValueOnce(summary()).mockResolvedValue(summary([], 0));
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "Failure alarms" }));
  fireEvent.click(await screen.findByText("DEMO TEST cold room alarm"));
  expect(await screen.findByText("Refrigeration destination")).toBeInTheDocument();
  expect(api.markDashboardNotificationAsRead).toHaveBeenCalledWith("refrigeration");
  expect(api.getDashboardNotifications).toHaveBeenCalledTimes(3);
});

it("preserves HVAC destination navigation", async () => {
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "Failure alarms" }));
  fireEvent.click(await screen.findByText("HVAC alarm"));
  expect(await screen.findByText("HVAC destination")).toBeInTheDocument();
  expect(api.markDashboardNotificationAsRead).toHaveBeenCalledWith("hvac");
});

it("dismisses once and refreshes the count", async () => {
  api.getDashboardNotifications.mockResolvedValueOnce(summary()).mockResolvedValueOnce(summary()).mockResolvedValue(summary([], 0));
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "Failure alarms" }));
  const dismiss = await screen.findByRole("button", { name: "Dismiss DEMO TEST cold room alarm" });
  fireEvent.click(dismiss); fireEvent.click(dismiss);
  await waitFor(() => expect(api.dismissDashboardNotification).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Dismiss DEMO TEST cold room alarm" })).toBeNull());
});

it("blocks unsafe navigation and reports read failures", async () => {
  api.getDashboardNotifications.mockResolvedValue(summary([item("unsafe", "//evil.example/path"), hvac]));
  api.markDashboardNotificationAsRead.mockRejectedValue(new Error("denied"));
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "Failure alarms" }));
  fireEvent.click(await screen.findByText("DEMO TEST cold room alarm"));
  expect(await screen.findByRole("alert")).toHaveTextContent("invalid destination");
  expect(api.markDashboardNotificationAsRead).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("HVAC alarm"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not mark");
  expect(screen.queryByText("HVAC destination")).toBeNull();
});

it("reports dismiss failures without removing notifications", async () => {
  api.dismissDashboardNotification.mockRejectedValue({ status: 403 });
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "Failure alarms" }));
  fireEvent.click(await screen.findByRole("button", { name: "Dismiss HVAC alarm" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not dismiss");
  expect(screen.getByText("HVAC alarm")).toBeInTheDocument();
});
