import { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppRoutes } from "@/App.tsx";
import type { RefrigerationEquipment, RefrigerationShelf } from "@/api/refrigeration";

const { request, session, sessionListeners } = vi.hoisted(() => {
  const session = {
    authenticated: true,
    subject: "operator",
    roles: ["TECHNICIAN"],
    hasRealmRole: (role: string) => session.roles.includes(role),
  };
  return { request: vi.fn(), session, sessionListeners: new Set<() => void>() };
});

vi.mock("@/keycloak", () => ({
  keycloak: session,
  onSessionLoss: (listener: () => void) => {
    sessionListeners.add(listener);
    return () => sessionListeners.delete(listener);
  },
}));
vi.mock("@/api/http", () => ({ api: request }));
vi.mock("./RefrigerationMonitoring", () => ({ RefrigerationMonitoring: () => <div>Monitoring fixture</div> }));

const tenantId = "11111111-1111-1111-1111-111111111111";
const siteId = "22222222-2222-2222-2222-222222222222";
const otherSiteId = "33333333-3333-3333-3333-333333333333";
const equipmentId = "44444444-4444-4444-4444-444444444444";
const shelfId = "55555555-5555-5555-5555-555555555555";
const alternateId = "66666666-6666-6666-6666-666666666666";
const discovery = `/api/refrigeration/tenants/${tenantId}/sites`;
const root = `/api/tenants/${tenantId}/sites/${siteId}/refrigeration/equipment`;
const otherRoot = root.replace(siteId, otherSiteId);
const inventory = `${root}?includeDecommissioned=false`;
const history = `${root}?includeDecommissioned=true`;
const detail = `${root}/${equipmentId}`;
const shelvesPath = `${detail}/shelves`;
const shelfPath = `${shelvesPath}/${shelfId}`;
const siteRoute = `/refrigeration/tenants/${tenantId}/sites/${siteId}`;

const freezer: RefrigerationEquipment = {
  equipmentId, tenantId, siteId, displayName: "Walk-in freezer", category: "FREEZER", lifecycleStatus: "INACTIVE", operatingMode: "PRODUCTION",
};
const shelf: RefrigerationShelf = { shelfId, equipmentId, displayName: "Top shelf", lifecycleStatus: "INACTIVE" };

let equipment: RefrigerationEquipment[];
let shelves: RefrigerationShelf[];
let overrides: Map<string, () => unknown>;
let nextUser = 0;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function apiError(status: number, code: string) {
  return { status, body: { code }, message: "Private backend detail" };
}

function SwitchSite() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate(siteRoute.replace(siteId, otherSiteId))}>Switch site</button>
      <button type="button" onClick={() => navigate(siteRoute)}>Return to site</button>
    </>
  );
}

function AutoOpenEquipment() {
  useEffect(() => {
    const open = () => {
      const button = [...document.querySelectorAll("button")].find((item) => item.textContent === "Equipment");
      if (!button) return false;
      if (button.getAttribute("aria-pressed") !== "true") button.click();
      return true;
    };
    open();
    const observer = new MutationObserver(open);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return null;
}

function SearchProbe() {
  return <p data-testid="search-params">{useLocation().search}</p>;
}

function view(initialEntry = siteRoute, autoOpen = true) {
  return (
    <MemoryRouter initialEntries={[initialEntry]}>
      <SwitchSite />
      <SearchProbe />
      {autoOpen && <AutoOpenEquipment />}
      <AppRoutes />
    </MemoryRouter>
  );
}

it("consumes a validated registration intent and does not reopen the dialog after dismissal", async () => {
  equipment = [];
  render(view(`${siteRoute}?view=equipment&action=register`, false));
  const form = within(await screen.findByRole("dialog", { name: "Register equipment" }));
  expect(form.getByRole("button", { name: "Register" })).toBeDisabled();
  await waitFor(() => expect(screen.getByTestId("search-params")).toHaveTextContent("?view=equipment"));
  fireEvent.click(form.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog", { name: "Register equipment" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Monitoring" }));
  expect(await screen.findByText("Monitoring fixture")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Equipment" }));
  expect(await screen.findByText("No refrigeration equipment found.")).toBeInTheDocument();
  expect(screen.queryByRole("dialog", { name: "Register equipment" })).toBeNull();
});

it("consumes registration intent without opening when the current user cannot register", async () => {
  session.roles = ["FACILITY_MANAGER"];
  render(view(`${siteRoute}?view=equipment&action=register`, false));
  await screen.findByRole("heading", { name: "Equipment inventory" });
  await waitFor(() => expect(screen.getByTestId("search-params")).toHaveTextContent("?view=equipment"));
  expect(screen.queryByRole("dialog", { name: "Register equipment" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Register equipment" })).toBeNull();
});

beforeEach(() => {
  session.subject = `operator-${++nextUser}`;
  session.roles = ["TECHNICIAN"];
  equipment = [freezer];
  shelves = [];
  overrides = new Map();
  request.mockReset().mockImplementation(async (path: string, options: { method?: string }) => {
    const method = options.method ?? "GET";
    const override = overrides.get(`${method} ${path}`);
    if (override) return override();
    if (method !== "GET") throw new Error(`Unexpected request ${method} ${path}`);
    if (path === discovery) return [{ siteId, siteName: "Cold storage" }, { siteId: otherSiteId, siteName: "Other site" }];
    if (path === inventory) return equipment.filter((item) => item.lifecycleStatus !== "DECOMMISSIONED");
    if (path === history) return equipment;
    if (path === `${otherRoot}?includeDecommissioned=false`) return [];
    const selected = equipment.find((item) => `${root}/${item.equipmentId}` === path || `${root}/${item.equipmentId}/shelves` === path);
    if (selected) return path.endsWith("/shelves")
      ? shelves.filter((item) => item.equipmentId === selected.equipmentId)
      : selected;
    throw apiError(404, "EQUIPMENT_NOT_FOUND");
  });
});

afterEach(cleanup);

function click(name: string, scope: HTMLElement = document.body) {
  fireEvent.click(within(scope).getByRole("button", { name }));
}

function dialog(name: string) {
  return within(screen.getByRole("dialog", { name }));
}

function changeName(form: ReturnType<typeof dialog>, name: string) {
  fireEvent.change(form.getByRole("textbox", { name: "Name" }), { target: { value: name } });
}

async function select(name = freezer.displayName) {
  fireEvent.click(await screen.findByRole("button", { name: `View ${name}` }));
  await screen.findByRole("heading", { name: "Shelves" });
}

function expectRequest(method: string, path: string, status: number, body?: object) {
  const matched = request.mock.calls.find(([url, options]) => url === path && (options.method ?? "GET") === method);
  expect(matched).toEqual([path, {
    ...(method !== "GET" ? { method } : {}),
    expectedStatus: status,
    signal: expect.any(AbortSignal),
    handle403Redirect: false,
    ...(body ? { body: JSON.stringify(body) } : {}),
  }]);
}

function summary() {
  return within(screen.getByRole("region", { name: "Equipment summary" })).getAllByRole("paragraph")
    .map((value) => value.textContent);
}

it("registers and edits equipment, refreshing inventory and the summary", async () => {
  equipment = [];
  const created = { ...freezer, displayName: "New freezer" };
  const updated: RefrigerationEquipment = { ...created, displayName: "Produce room", category: "COLD_ROOM" };
  overrides.set(`POST ${root}`, () => { equipment = [created]; return created; });
  overrides.set(`PUT ${detail}`, () => { equipment = [updated]; return updated; });
  render(view());

  fireEvent.click(await screen.findByRole("button", { name: "Register equipment" }));
  const form = dialog("Register equipment");
  const submit = form.getByRole("button", { name: "Register" });
  fireEvent.change(form.getByRole("combobox", { name: "Refrigeration category" }), { target: { value: "FREEZER" } });
  changeName(form, "   ");
  expect(submit).toBeDisabled();
  changeName(form, "a".repeat(256));
  expect(submit).toBeDisabled();
  changeName(form, " New freezer ");
  fireEvent.click(submit);

  expect(await screen.findByRole("button", { name: "View New freezer" })).toBeEnabled();
  expectRequest("POST", root, 201, { displayName: "New freezer", category: "FREEZER" });
  expect(summary()).toEqual(["1", "1", "0", "0", "0", "1"]);
  expect(request.mock.calls.map(([path]) => path)).not.toContain(shelvesPath);

  await select("New freezer");
  click("Edit equipment");
  const edit = dialog("Edit equipment");
  fireEvent.change(edit.getByRole("combobox", { name: "Refrigeration category" }), { target: { value: "COLD_ROOM" } });
  changeName(edit, "Produce room");
  fireEvent.click(edit.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByRole("heading", { name: "Produce room" })).toBeInTheDocument();
  expectRequest("PUT", detail, 200, { displayName: "Produce room", category: "COLD_ROOM" });
  expectRequest("GET", detail, 200);
  expectRequest("GET", shelvesPath, 200);
  expect(summary()).toEqual(["1", "0", "0", "1", "0", "1"]);
});

it("registers, replaces, displays, and explicitly clears physical configuration", async () => {
  equipment = [];
  const physicalConfiguration = {
    physicalModel: "CHEST" as const, doorType: "TOP_LID" as const, doorCount: 2,
    widthMm: 1200, heightMm: 900, depthMm: 800,
  };
  const configured = { ...freezer, physicalConfiguration };
  const cleared = { ...configured, physicalConfiguration: null };
  overrides.set(`POST ${root}`, () => { equipment = [configured]; return configured; });
  overrides.set(`PUT ${detail}`, () => { equipment = [cleared]; return cleared; });
  render(view());

  fireEvent.click(await screen.findByRole("button", { name: "Register equipment" }));
  const form = dialog("Register equipment");
  changeName(form, configured.displayName);
  fireEvent.change(form.getByRole("combobox", { name: "Refrigeration category" }), { target: { value: "FREEZER" } });
  fireEvent.change(form.getByRole("combobox", { name: "Physical configuration" }), { target: { value: "replace" } });
  const submit = form.getByRole("button", { name: "Register" });
  expect(submit).toBeDisabled();
  fireEvent.change(form.getByRole("combobox", { name: "Physical model" }), { target: { value: "UPRIGHT_CABINET" } });
  fireEvent.change(form.getByRole("combobox", { name: "Door type" }), { target: { value: "TOP_LID" } });
  expect(submit).toBeDisabled();
  expect(form.getByText("Top lid is only valid for a chest physical model.")).toBeInTheDocument();
  fireEvent.change(form.getByRole("combobox", { name: "Physical model" }), { target: { value: "CHEST" } });
  fireEvent.change(form.getByRole("spinbutton", { name: "Door count" }), { target: { value: "2" } });
  fireEvent.change(form.getByRole("spinbutton", { name: "Width (mm)" }), { target: { value: "1200" } });
  fireEvent.change(form.getByRole("spinbutton", { name: "Height (mm)" }), { target: { value: "900" } });
  fireEvent.change(form.getByRole("spinbutton", { name: "Depth (mm)" }), { target: { value: "800" } });
  expect(submit).toBeEnabled();
  fireEvent.click(submit);

  await select();
  expect(screen.getByRole("definition")).toHaveTextContent("Chest · Top lid · 2 doors · 1200 mm wide · 900 mm high · 800 mm deep");
  expectRequest("POST", root, 201, { displayName: configured.displayName, category: "FREEZER", physicalConfiguration });

  click("Edit equipment");
  const edit = dialog("Edit equipment");
  fireEvent.change(edit.getByRole("combobox", { name: "Physical configuration" }), { target: { value: "clear" } });
  fireEvent.click(edit.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.getByRole("definition")).toHaveTextContent("Not recorded"));
  expectRequest("PUT", detail, 200, { displayName: configured.displayName, category: "FREEZER", physicalConfiguration: null });
});

it("registers and renames a shelf within its selected equipment", async () => {
  const renamed = { ...shelf, displayName: "Upper shelf" };
  overrides.set(`POST ${shelvesPath}`, () => { shelves = [shelf]; return shelf; });
  overrides.set(`PUT ${shelfPath}`, () => { shelves = [renamed]; return renamed; });
  render(view());
  await select();

  click("Register shelf");
  const form = dialog("Register shelf");
  changeName(form, shelf.displayName);
  fireEvent.click(form.getByRole("button", { name: "Register" }));
  expect(await screen.findByRole("row", { name: /Top shelf Not recorded Inactive/ })).toBeInTheDocument();
  expectRequest("POST", shelvesPath, 201, { displayName: shelf.displayName });

  click("Edit shelf");
  const edit = dialog("Edit shelf");
  changeName(edit, renamed.displayName);
  fireEvent.click(edit.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByRole("row", { name: /Upper shelf Not recorded Inactive/ })).toBeInTheDocument();
  expectRequest("PUT", shelfPath, 200, { displayName: renamed.displayName });
});

it("registers, displays, replaces, and explicitly clears shelf storage configuration", async () => {
  const initialConfiguration = { storageKind: "RACK" as const, rackGroup: "A", storagePosition: "1" };
  const replacement = { storageKind: "BASKET" as const, rackGroup: "B", storagePosition: "Lower" };
  const configured = { ...shelf, storageConfiguration: initialConfiguration };
  const replaced = { ...shelf, storageConfiguration: replacement };
  const cleared = { ...shelf, storageConfiguration: null };
  let update: RefrigerationShelf = replaced;
  overrides.set(`POST ${shelvesPath}`, () => { shelves = [configured]; return configured; });
  overrides.set(`PUT ${shelfPath}`, () => { shelves = [update]; return update; });
  render(view());
  await select();

  click("Register shelf");
  const form = dialog("Register shelf");
  changeName(form, shelf.displayName);
  fireEvent.change(form.getByRole("combobox", { name: "Storage configuration" }), { target: { value: "replace" } });
  const submit = form.getByRole("button", { name: "Register" });
  expect(submit).toBeDisabled();
  fireEvent.change(form.getByRole("combobox", { name: "Storage kind" }), { target: { value: "RACK" } });
  fireEvent.change(form.getByRole("textbox", { name: "Rack group" }), { target: { value: " A " } });
  fireEvent.change(form.getByRole("textbox", { name: "Storage position" }), { target: { value: "1" } });
  fireEvent.click(submit);
  expect(await screen.findByRole("row", { name: /Top shelf Rack · Group A · Position 1 Inactive/ })).toBeInTheDocument();
  expectRequest("POST", shelvesPath, 201, { displayName: shelf.displayName, storageConfiguration: initialConfiguration });

  click("Edit shelf");
  let edit = dialog("Edit shelf");
  fireEvent.change(edit.getByRole("combobox", { name: "Storage configuration" }), { target: { value: "replace" } });
  fireEvent.change(edit.getByRole("combobox", { name: "Storage kind" }), { target: { value: "BASKET" } });
  fireEvent.change(edit.getByRole("textbox", { name: "Rack group" }), { target: { value: "B" } });
  fireEvent.change(edit.getByRole("textbox", { name: "Storage position" }), { target: { value: "Lower" } });
  fireEvent.click(edit.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByRole("row", { name: /Top shelf Basket · Group B · Position Lower Inactive/ })).toBeInTheDocument();
  expectRequest("PUT", shelfPath, 200, { displayName: shelf.displayName, storageConfiguration: replacement });

  update = cleared;
  click("Edit shelf");
  edit = dialog("Edit shelf");
  fireEvent.change(edit.getByRole("combobox", { name: "Storage configuration" }), { target: { value: "clear" } });
  fireEvent.click(edit.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByRole("row", { name: /Top shelf Not recorded Inactive/ })).toBeInTheDocument();
  const clearRequests = request.mock.calls.filter(([path, options]) => path === shelfPath && options.method === "PUT");
  expect(JSON.parse(clearRequests.at(-1)?.[1].body)).toEqual({ displayName: shelf.displayName, storageConfiguration: null });
});

it("gates shelf-dependent actions on the complete list and keeps history read-only", async () => {
  const pending = deferred<RefrigerationShelf[]>();
  const retired = { ...shelf, lifecycleStatus: "DECOMMISSIONED" as const };
  shelves = [retired];
  overrides.set(`GET ${shelvesPath}`, () => pending.promise);
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "View Walk-in freezer" }));
  expect(await screen.findByText("Loading equipment details and shelves…")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Decommission" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit equipment" })).toBeNull();
  await act(async () => pending.resolve(shelves));
  expect(screen.getByRole("button", { name: "Decommission" })).toBeEnabled();
  expect(screen.queryByText(shelf.displayName)).toBeNull();

  click("Edit equipment");
  expect(dialog("Edit equipment").getByRole("combobox", { name: "Refrigeration category" })).toBeDisabled();
  fireEvent.click(dialog("Edit equipment").getByRole("button", { name: "Cancel" }));
  click("Show decommissioned shelves");
  expect(within(screen.getByRole("row", { name: "Top shelf Not recorded Decommissioned" })).queryByRole("button")).toBeNull();

  const retiredEquipment = { ...freezer, lifecycleStatus: "DECOMMISSIONED" as const };
  overrides.set(`POST ${detail}/decommission`, () => { equipment = [retiredEquipment]; return retiredEquipment; });
  click("Decommission");
  const confirm = dialog("Decommission equipment");
  expect(confirm.getByText("Decommissioning is permanent.")).toBeInTheDocument();
  expect(confirm.getByText(/does not physically control refrigeration machinery/)).toBeInTheDocument();
  expect(request.mock.calls.some(([path]) => path === `${detail}/decommission`)).toBe(false);
  fireEvent.click(confirm.getByRole("button", { name: "Confirm decommission" }));
  await screen.findByText("No refrigeration equipment found.");
  expect(summary()).toEqual(["0", "0", "0", "0", "0", "0"]);
  expectRequest("POST", `${detail}/decommission`, 200);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Register shelf" })).toBeNull());
  fireEvent.click(await screen.findByRole("button", { name: "Show decommissioned equipment" }));
  expect(await screen.findByRole("button", { name: "View Walk-in freezer" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Edit equipment" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Register shelf" })).toBeNull();
  click("Hide decommissioned equipment");
  await screen.findByText("No refrigeration equipment found.");
  expect(screen.queryByRole("heading", { name: freezer.displayName })).toBeNull();
});

it("enforces equipment and shelf transitions and submits each lifecycle action without a body", async () => {
  shelves = [shelf];
  const activeEquipment = { ...freezer, lifecycleStatus: "ACTIVE" as const };
  const activeShelf = { ...shelf, lifecycleStatus: "ACTIVE" as const };
  const retiredShelf = { ...shelf, lifecycleStatus: "DECOMMISSIONED" as const };
  overrides.set(`POST ${detail}/activate`, () => { equipment = [activeEquipment]; return activeEquipment; });
  overrides.set(`POST ${shelfPath}/activate`, () => { shelves = [activeShelf]; return activeShelf; });
  overrides.set(`POST ${shelfPath}/deactivate`, () => { shelves = [shelf]; return shelf; });
  overrides.set(`POST ${detail}/deactivate`, () => { equipment = [freezer]; return freezer; });
  overrides.set(`POST ${shelfPath}/decommission`, () => { shelves = [retiredShelf]; return retiredShelf; });
  render(view());
  await select();

  const actions = () => screen.getByRole("group", { name: "Equipment actions" });
  const shelfRow = () => screen.getByRole("row", { name: /Top shelf/ });
  const confirm = (action: string, target: string) => {
    expect(dialog(`${action[0].toUpperCase()}${action.slice(1)} ${target}`).getByText(/does not physically control/)).toBeInTheDocument();
    click(`Confirm ${action}`);
  };

  expect(within(actions()).getByRole("button", { name: "Decommission" })).toBeDisabled();
  expect(within(shelfRow()).getByRole("button", { name: "Activate" })).toBeDisabled();
  click("Activate", actions());
  confirm("activate", "equipment");
  await waitFor(() => expect(within(shelfRow()).getByRole("button", { name: "Activate" })).toBeEnabled());
  click("Activate", shelfRow());
  confirm("activate", "shelf");
  await waitFor(() => expect(within(actions()).getByRole("button", { name: "Deactivate" })).toBeDisabled());
  click("Deactivate", shelfRow());
  confirm("deactivate", "shelf");
  await waitFor(() => expect(within(actions()).getByRole("button", { name: "Deactivate" })).toBeEnabled());
  click("Deactivate", actions());
  confirm("deactivate", "equipment");
  await waitFor(() => expect(within(actions()).getByRole("button", { name: "Decommission" })).toBeDisabled());
  click("Decommission", shelfRow());
  confirm("decommission", "shelf");
  await waitFor(() => expect(within(actions()).getByRole("button", { name: "Decommission" })).toBeEnabled());
  expect(screen.queryByText(shelf.displayName)).toBeNull();

  for (const path of [`${detail}/activate`, `${shelfPath}/activate`, `${shelfPath}/deactivate`, `${detail}/deactivate`, `${shelfPath}/decommission`]) {
    expectRequest("POST", path, 200);
  }
});

it.each(["FACILITY_MANAGER", "SITE_MANAGER"])("allows %s to view records without mutation controls", async (role) => {
  session.roles = [role];
  shelves = [{ ...shelf, lifecycleStatus: "DECOMMISSIONED" }];
  render(view());
  await select();
  click("Show decommissioned shelves");
  expect(screen.getByText(shelf.displayName)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^(Register|Edit|Activate|Deactivate|Decommission)/ })).toBeNull();
  expect(request.mock.calls.every(([, options]) => options.method === undefined)).toBe(true);
});

it.each(["INVALID_LIFECYCLE_TRANSITION", "PARENT_LIFECYCLE_CONFLICT"])("refreshes authoritative records on %s", async (code) => {
  const active = { ...freezer, lifecycleStatus: "ACTIVE" as const };
  overrides.set(`POST ${detail}/decommission`, () => {
    if (code === "INVALID_LIFECYCLE_TRANSITION") equipment = [active];
    else shelves = [shelf];
    throw apiError(409, code);
  });
  render(view());
  await select();
  click("Decommission");
  click("Confirm decommission");

  expect(await screen.findByRole("alert")).toHaveTextContent(code === "INVALID_LIFECYCLE_TRANSITION"
    ? "The record’s current lifecycle status prevents this change."
    : "Decommission all shelves before decommissioning this equipment.");
  expect(screen.queryByText("Private backend detail")).toBeNull();
  if (code === "INVALID_LIFECYCLE_TRANSITION") {
    expect(summary()).toEqual(["1", "1", "0", "0", "1", "0"]);
    expect(screen.getByRole("button", { name: "Deactivate" })).toBeEnabled();
  } else {
    const actions = screen.getByRole("group", { name: "Equipment actions" });
    expect(within(actions).getByRole("button", { name: "Decommission" })).toBeDisabled();
    expect(screen.getByText(shelf.displayName)).toBeInTheDocument();
  }
  expect(request.mock.calls.filter(([path]) => path === detail)).toHaveLength(2);
  expect(request.mock.calls.filter(([path]) => path === shelvesPath)).toHaveLength(2);
});

it("blocks duplicate and uncertain registrations until retrieval and explicit review", async () => {
  const pending = deferred<RefrigerationEquipment>();
  const created = { ...freezer, equipmentId: alternateId, displayName: "New fridge", category: "REFRIGERATOR" as const };
  overrides.set(`POST ${root}`, () => pending.promise);
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "Register equipment" }));
  const form = dialog("Register equipment");
  fireEvent.change(form.getByRole("combobox", { name: "Refrigeration category" }), { target: { value: "REFRIGERATOR" } });
  changeName(form, created.displayName);
  const submit = form.getByRole("button", { name: "Register" });
  act(() => { fireEvent.click(submit); fireEvent.click(submit); });
  expect(screen.getByRole("button", { name: "Register equipment" })).toBeDisabled();
  await act(async () => pending.reject(new TypeError("network interrupted")));
  expect(screen.getByText(/outcome could not be confirmed/)).toBeInTheDocument();

  overrides.set(`GET ${history}`, () => { throw apiError(503, "REFRIGERATION_DISABLED"); });
  click("Refresh affected records");
  expect(await screen.findByText(/Could not refresh all affected records/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "I reviewed the records" })).toBeNull();

  overrides.delete(`GET ${history}`);
  equipment = [freezer, created];
  click("Refresh affected records");
  expect(await screen.findByText(created.displayName)).toBeInTheDocument();
  expect(screen.getByText(/may still have taken effect or may still complete/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Register equipment" })).toBeDisabled();
  click("I reviewed the records");
  expect(screen.getByRole("button", { name: "Register equipment" })).toBeEnabled();
  expect(request.mock.calls.filter(([, options]) => options.method === "POST")).toHaveLength(1);
});

it("discards obsolete equipment responses, including access denial", async () => {
  const obsolete = deferred<RefrigerationShelf[]>();
  const alternate = { ...freezer, displayName: "Backup freezer", equipmentId: alternateId };
  equipment = [freezer, alternate];
  overrides.set(`GET ${shelvesPath}`, () => obsolete.promise);
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "View Walk-in freezer" }));
  await select(alternate.displayName);
  expect(request.mock.calls.find(([path]) => path === shelvesPath)?.[1].signal.aborted).toBe(true);
  await act(async () => obsolete.reject(apiError(403, "ACCESS_DENIED")));
  expect(screen.getByRole("heading", { name: alternate.displayName })).toBeInTheDocument();
  expect(screen.queryByText(/no longer have permission/)).toBeNull();
  expect(screen.queryByRole("heading", { name: "Access Denied" })).toBeNull();
});

it("guards interrupted writes on return to the site without leaking denial into another scope", async () => {
  const obsolete = deferred<RefrigerationEquipment>();
  overrides.set(`POST ${detail}/activate`, () => obsolete.promise);
  const rendered = render(view());
  await select();
  click("Activate");
  click("Confirm activate");
  click("Switch site");
  expect(await screen.findByText("Other site")).toBeInTheDocument();
  const write = request.mock.calls.find(([path]) => path === `${detail}/activate`);
  expect(write?.[1].signal.aborted).toBe(true);
  await act(async () => obsolete.reject(apiError(403, "ACCESS_DENIED")));
  expect(screen.queryByRole("heading", { name: "Access Denied" })).toBeNull();
  expect(screen.queryByText(/outcome could not be confirmed/)).toBeNull();

  click("Return to site");
  expect(await screen.findByRole("button", { name: "Refresh affected records" })).toBeInTheDocument();
  const originalUser = session.subject;
  session.subject = "different-user";
  rendered.rerender(view());
  expect(await screen.findByRole("button", { name: "Register equipment" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Refresh affected records" })).toBeNull();

  session.subject = originalUser;
  rendered.rerender(view());
  fireEvent.click(await screen.findByRole("button", { name: "Refresh affected records" }));
  expect(await screen.findByRole("button", { name: "I reviewed the records" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Activate" })).toBeNull();
  click("I reviewed the records");
  expect(screen.getByRole("button", { name: "Activate" })).toBeEnabled();
  expect(request.mock.calls.filter(([, options]) => options.method === "POST")).toHaveLength(1);
});

it.each([
  { path: detail, response: { ...freezer, equipmentId: alternateId } },
  { path: shelvesPath, response: [{ ...shelf, equipmentId: alternateId }] },
  { path: shelvesPath, response: [{ ...shelf, shelfId: "invalid" }] },
])("rejects out-of-scope or malformed management reads at $path", async ({ path, response }) => {
  overrides.set(`GET ${path}`, () => response);
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "View Walk-in freezer" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Failed to load equipment details and shelves.");
  expect(screen.queryByRole("button", { name: "Activate" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Register shelf" })).toBeNull();
});

it("treats a mismatched mutation response as unconfirmed and does not render it", async () => {
  overrides.set(`PUT ${shelfPath}`, () => ({ ...shelf, shelfId: alternateId, displayName: "Other shelf" }));
  shelves = [shelf];
  render(view());
  await select();
  click("Edit shelf");
  const edit = dialog("Edit shelf");
  changeName(edit, "Other shelf");
  fireEvent.click(edit.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByRole("button", { name: "Refresh affected records" })).toBeInTheDocument();
  expect(screen.queryByText("Other shelf")).toBeNull();
  expect(screen.getByText(shelf.displayName)).toBeInTheDocument();
});

it("requires fresh records again if the operator leaves before acknowledging reconciliation", async () => {
  overrides.set(`POST ${detail}/activate`, () => { throw new TypeError("network interrupted"); });
  render(view());
  await select();
  click("Activate");
  click("Confirm activate");
  fireEvent.click(await screen.findByRole("button", { name: "Refresh affected records" }));
  expect(await screen.findByRole("button", { name: "I reviewed the records" })).toBeInTheDocument();

  click("Switch site");
  await screen.findByText("Other site");
  click("Return to site");
  expect(await screen.findByRole("button", { name: "Refresh affected records" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "I reviewed the records" })).toBeNull();
  click("Refresh affected records");
  expect(await screen.findByRole("heading", { name: freezer.displayName })).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "I reviewed the records" })).toBeInTheDocument();
  expect(request.mock.calls.filter(([, options]) => options.method === "POST")).toHaveLength(1);
});

it.each([
  [400, "INVALID_REQUEST", /check the information/i],
  [401, "UNAUTHORIZED", /session has expired/i],
  [403, "ACCESS_DENIED", /no longer have permission/i],
  [503, "REFRIGERATION_DISABLED", /refrigeration is disabled/i],
] as const)("displays a safe message for HTTP %i %s", async (status, code, message) => {
  overrides.set(`POST ${detail}/activate`, () => { throw apiError(status, code); });
  render(view());
  await select();
  click("Activate");
  click("Confirm activate");
  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(screen.queryByText("Private backend detail")).toBeNull();
  expect(screen.queryByRole("heading", { name: "Access Denied" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Refresh affected records" })).toBeNull();
  expect(request.mock.calls.filter(([, options]) => options.method === "POST")).toHaveLength(1);
});

it("refreshes the shelf list when a concurrent change returns SHELF_NOT_FOUND", async () => {
  shelves = [shelf];
  overrides.set(`POST ${shelfPath}/decommission`, () => { shelves = []; throw apiError(404, "SHELF_NOT_FOUND"); });
  render(view());
  await select();
  click("Decommission", screen.getByRole("row", { name: /Top shelf/ }));
  click("Confirm decommission");
  expect(await screen.findByRole("alert")).toHaveTextContent(/shelf is no longer available/i);
  expect(screen.getByText("No shelves found.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Decommission" })).toBeEnabled();
});

it.each(["equipment", "shelf"] as const)("reconciles a current mapping conflict for %s without a normal inventory mapping read", async (target) => {
  const mappingTarget = target === "shelf" ? shelfId : null;
  const lookup = `${detail}/sensor-mappings${mappingTarget ? `?shelfId=${shelfId}` : ""}`;
  const operation = target === "shelf" ? shelfPath : detail;
  equipment = [{ ...freezer, lifecycleStatus: "ACTIVE" }];
  shelves = target === "shelf" ? [{ ...shelf, lifecycleStatus: "ACTIVE" }] : [];
  overrides.set(`POST ${operation}/deactivate`, () => { throw apiError(409, "PARENT_LIFECYCLE_CONFLICT"); });
  overrides.set(`GET ${lookup}`, () => [{
    tenantId, siteId, equipmentId, shelfId: mappingTarget, sensorId: alternateId, channelId: shelfId,
    mappingId: alternateId, effectiveFrom: "2026-11-18T11:00:00Z", effectiveTo: null,
  }]);
  render(view());
  await select();
  expect(request.mock.calls.some(([path]) => path.includes("/sensor-mappings"))).toBe(false);
  click("Deactivate", target === "shelf" ? screen.getByRole("row", { name: /Top shelf/ }) : screen.getByRole("group", { name: "Equipment actions" }));
  click("Confirm deactivate");
  expect(await screen.findByRole("alert")).toHaveTextContent(target === "shelf"
    ? "Unmap current sensor channels from this shelf" : "Unmap current sensor channels from this equipment and its shelves");
  expectRequest("GET", lookup, 200);
  expect(request.mock.calls.filter(([path]) => path === detail)).toHaveLength(2);
  expect(request.mock.calls.filter(([path]) => path === shelvesPath)).toHaveLength(2);
});

it("explains both possible equipment restrictions when a mapping lookup fails and shelves do not establish a blocker", async () => {
  equipment = [{ ...freezer, lifecycleStatus: "ACTIVE" }];
  overrides.set(`POST ${detail}/deactivate`, () => { throw apiError(409, "PARENT_LIFECYCLE_CONFLICT"); });
  overrides.set(`GET ${detail}/sensor-mappings`, () => { throw apiError(503, "REFRIGERATION_DISABLED"); });
  render(view());
  await select();
  click("Deactivate", screen.getByRole("group", { name: "Equipment actions" }));
  click("Confirm deactivate");
  expect(await screen.findByRole("alert")).toHaveTextContent("Shelf lifecycle status or current sensor mappings prevented this change");
});
