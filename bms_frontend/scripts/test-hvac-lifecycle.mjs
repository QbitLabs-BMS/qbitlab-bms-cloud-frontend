import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

const port = 43139;
const origin = `http://127.0.0.1:${port}`;
process.env.VITE_API_BASE_URL = origin;

const cacheDir = await mkdtemp(resolve(tmpdir(), "qbitlabs-lifecycle-"));
const server = await createServer({
  configFile: false,
  envDir: false,
  cacheDir,
  optimizeDeps: { entries: ["scripts/hvac-lifecycle-fixture.tsx"], exclude: ["@stomp/stompjs", "three/src/extras/Earcut.js"] },
  plugins: [
    (await import("@vitejs/plugin-react")).default(),
    (await import("@tailwindcss/vite")).default(),
    {
      name: "lifecycle-fixture",
      enforce: "pre",
      resolveId: id => id === "@stomp/stompjs" ? "\0fixture-stomp" : undefined,
      load: id => id === "\0fixture-stomp" ? `
        export class Client {
          constructor(options) { this.options = options; }
          async activate() { await this.options.beforeConnect(); this.options.onConnect(); }
          deactivate() {}
          subscribe(topic, callback) {
            const handler = event => { if (event.detail.topic === topic) callback({ body: JSON.stringify(event.detail.data) }); };
            window.addEventListener("fixture-telemetry", handler);
            return { unsubscribe: () => window.removeEventListener("fixture-telemetry", handler) };
          }
        }
      ` : undefined,
      configureServer({ middlewares }) {
        middlewares.use(async (req, res, next) => {
          if (!/^\/(fixture|user)\//.test(req.url ?? "")) return next();
          const html = await server.transformIndexHtml(req.url,
            '<!doctype html><html><body><div id="root"></div><script type="module" src="/scripts/hvac-lifecycle-fixture.tsx"></script></body></html>');
          res.setHeader("Content-Type", "text/html");
          res.end(html);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("src") } },
  define: { global: "window", "import.meta.env.VITE_API_BASE_URL": "window.location.origin" },
  server: { host: "127.0.0.1", port, strictPort: true, hmr: false, watch: null },
});

const uuid = suffix => `00000000-0000-4000-8000-00000000000${suffix}`;
const [tenant, site, plan, primary, individual, bulkA, bulkB, simulator] = Array.from({ length: 8 }, (_, index) => uuid(index + 1));
const fixturePath = `/fixture/${tenant}/${site}`;
const scope = `/api/tenants/${tenant}/sites/${site}`;
const admin = `/api/admin/tenants/${tenant}/sites/${site}`;
const planPath = `${scope}/floor-plans/${plan}`;
const listPath = `/api/hvacs/query/${tenant}/sites/${site}/hvacs`;
const topic = `/topic/tenants/${tenant}/sites/${site}/hvac`;
const fixture = (hvacId, hvacName, protocol = "MODBUS_RTU") =>
  ({ hvacId, hvacName, unitName: hvacName, protocol, tenantId: tenant, siteId: site, externalDeviceId: `fixture-${hvacId.at(-1)}`, lifecycleStatus: "ACTIVE" });
const assets = new Map([
  fixture(primary, "Disposable probe"), fixture(individual, "Disposable single"),
  fixture(bulkA, "Disposable bulk A"), fixture(bulkB, "Disposable bulk B"), fixture(simulator, "Disposable Simulator", "SIMULATOR"),
].map(asset => [asset.hvacId, asset]));
const primaryPlacement = {
  itemId: primary, itemType: "HVAC", itemName: "Disposable probe", x: 31, y: 42, locked: true,
  coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", alignmentStatus: "CURRENT_SOURCE", sourceRevision: 1,
  mountingMode: "CEILING", mountingElevationMeters: 1.7, widthMeters: 0.8, heightMeters: 0.4, depthMeters: 0.6,
};
const writes = [];
const unexpected = [];
let browser;
let page;
let deletionBlocked = true;
let recommissionBlocked = true;
let invalidDeleteResponse = true;

try {
  await server.listen(port);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(25000);
  page.on("pageerror", error => unexpected.push(error.message));
  const image = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 500;
    canvas.getContext("2d").fillRect(20, 20, 760, 460);
    return canvas.toDataURL("image/png").split(",")[1];
  }), "base64");
  const sha256 = createHash("sha256").update(image).digest("hex");
  const wrapper = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMid meet">' +
    `<image x="0" y="0" width="1000" height="1000" href="data:image/png;base64,${image.toString("base64")}"/></svg>`;

  const boundary = { polygon: [[20, 20], [780, 20], [780, 480], [20, 480]] };
  const model = {
    revisionId: uuid(9), revisionNo: 1, sourceRevision: 1, sourceSha256: sha256,
    geometry: {
      schemaVersion: "1.0", source: {
        width: 800, height: 500, sha256, revision: 1,
        coordinateFrame: { origin: "top-left", positiveX: "right", positiveY: "down", unit: "source-pixel" },
      },
      scale: { calibrated: true, metersPerPixel: 0.02 }, wallHeightMeters: 3,
      buildingBoundary: boundary, rooms: [{ id: "room", ...boundary }],
      walls: [{ id: "north", start: [20, 20], end: [780, 20], thicknessPx: 12 }], doors: [], windows: [],
    },
  };
  const noContent = route => route.fulfill({ status: 204 });
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (url.hostname === "api.open-meteo.com" && path === "/v1/forecast") {
      return route.fulfill({ json: { current: { temperature_2m: 20, is_day: 1, weather_code: 0 }, current_units: { temperature_2m: "°C" } } });
    }
    if (url.origin !== origin) {
      unexpected.push(`External request: ${url.hostname}${path}`);
      return route.abort();
    }
    if (!path.startsWith("/api/")) return route.continue();
    const method = request.method();
    const json = (data, status = 200) => route.fulfill({ status, json: data });
    const current = [...assets.values()].filter(asset => asset.lifecycleStatus !== "DECOMMISSIONED");
    if (method !== "GET") writes.push([method, path, request.postDataJSON()]);
    if (path === listPath) return json(url.searchParams.get("includeDecommissioned") === "true" ? [...assets.values()] : current);
    if (path === `${scope}/hvacs/details` || path === `${scope}/hvacs/floor-plan-details`) {
      // The details endpoint deliberately retains readings even after deactivation.
      return json([...assets.values()].map(asset => ({ ...asset, status: "ONLINE", temperature: 19.5, setpoint: 22 })));
    }
    if (path === "/api/dashboard/preferences/ROLE_BASE_DASHBOARD_V1") {
      return json({ layoutJson: JSON.stringify({ widgets: [] }) });
    }
    if (path === "/api/dashboard/overview") {
      return json({
        role: "BMS_ADMIN", userEmail: "fixture@example.invalid", generatedAt: new Date().toISOString(),
        kpis: {
          totalTenants: 1, totalSites: 1, totalHvacs: current.length,
          activeHvacs: current.filter(asset => asset.lifecycleStatus === "ACTIVE").length,
          failedHvacs: 0, offlineHvacs: 0, openAlerts: 0, maintenanceDue: 0, highRiskSites: 0, averageTemperature: null,
        },
        tenants: [], sites: [], riskSites: [], aiInsights: [],
      });
    }
    if (path === "/api/me") return json({ roles: ["BMS_ADMIN"], keycloakUserId: "fixture" });
    if (path === `${admin}/hvac-commands` || path === `${scope}/hvac-commands`) return json([]);
    if (path === `${scope}/edge-assignment`) return json({ edgeControllerId: "fixture-edge", siteId: site });
    if (path === `${scope}/floor-plans`) return json([{ floorPlanId: plan, siteId: site, name: "Disposable plan" }]);
    if (path === `${planPath}/file`) return route.fulfill({ contentType: "image/svg+xml", body: wrapper });
    if (path === `${planPath}/model/status`) return json({ sourceRevision: 1, state: "DRAFT", recognitionEnabled: true, floorPlanId: plan });
    if (path === `${planPath}/model/published`) return json(model);
    if (path === `${planPath}/model/draft`) return json({}, 404);
    if (path === `${planPath}/placements/historical`) return json(assets.has(primary) ? [primaryPlacement] : []);
    if (path === `${planPath}/placements`) return json(current.some(asset => asset.hvacId === primary) ? [primaryPlacement] : []);
    if (path === `/api/tenants/deleteHvacs/${tenant}/sites/${site}/hvacs/delete` && method === "POST") {
      for (const id of request.postDataJSON().hvacIds) assets.delete(id);
      return noContent(route);
    }
    if (path === `/api/tenants/deleteHvac/${tenant}/sites/${site}/hvacs/${individual}` && method === "DELETE") {
      if (invalidDeleteResponse) return json({});
      assets.delete(individual);
      return noContent(route);
    }
    const match = path.startsWith(`${admin}/hvacs/`) && path.match(/\/hvacs\/([^/]+)\/lifecycle(?:\/([^/]+))?$/);
    if (match) {
      const [, id, action] = match;
      const asset = assets.get(id);
      if (!asset) return json({}, 404);
      if (action === "deletion-eligibility") {
        return json(id === individual && deletionBlocked ? {
          hvacId: id, eligible: false, blockerCode: "PHYSICAL_INTENT_ACTIVE",
          message: "Physical intent is active.", resolution: "Disable physical intent before deletion.",
        } : { hvacId: id, eligible: true });
      }
      if (action === "recommission" && recommissionBlocked) return json({
        code: "POINT_MAPPING_REQUIRED", message: "Point mapping is missing.", resolution: "Restore the required points.",
      }, 409);
      if (action && method === "POST") asset.lifecycleStatus = ({ deactivate: "INACTIVE", reactivate: "ACTIVE", decommission: "DECOMMISSIONED", recommission: "ACTIVE" })[action];
      return json({ hvacId: id, tenantId: tenant, siteId: site, lifecycleStatus: asset.lifecycleStatus });
    }
    unexpected.push(`${method} ${path}`);
    return json({}, 404);
  });

  const area = name => page.getByRole("region", { name, exact: true });
  const button = (container, name) => container.getByRole("button", { name, exact: true });
  const management = area("Management");
  const live = area("Live");
  const adminPlan = area("Admin plan");
  const userPlan = area("User plan");
  const dashboard = area("Dashboard");
  const dialog = page.getByRole("dialog");
  const primaryRow = live.getByRole("row").filter({ hasText: "Disposable probe" });
  const openAction = async (asset, action) => {
    await button(management, `Manage ${asset}`).click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  const transition = async (action, status) => {
    await openAction("Disposable probe", action);
    await button(dialog, action).click();
    if (status) await management.getByText(`Disposable probe is now ${status}.`, { exact: true }).waitFor();
  };
  const sendTelemetry = async () => {
    await page.evaluate(({ topic, data }) => {
      window.dispatchEvent(new CustomEvent("fixture-telemetry", { detail: { topic, data } }));
    }, { topic, data: { deviceId: assets.get(primary).externalDeviceId, telemetryTime: new Date().toISOString(), temperature: 27.5 } });
  };
  const close = async name => {
    await button(dialog, name).click();
    await dialog.waitFor({ state: "hidden" });
  };

  await page.goto(origin + fixturePath, { waitUntil: "domcontentloaded", timeout: 60000 });
  await button(management, "HVAC Assets (5)").waitFor();
  await button(management, "Manage Disposable Simulator").click();
  assert.equal(await page.getByRole("menuitem", { name: "Permanently Delete HVAC" }).count(), 0);
  await page.keyboard.press("Escape");
  await button(userPlan, "Disposable probe").waitFor();
  await sendTelemetry();
  await primaryRow.getByText("27.50", { exact: true }).waitFor();

  await transition("Deactivate HVAC", "Deactivated");
  await primaryRow.getByText("Deactivated", { exact: true }).waitFor();
  await dashboard.getByText(/Total HVACs: 5.*Active: 4/).waitFor();
  await sendTelemetry();
  assert.equal(await primaryRow.getByText(/19\.50|27\.50/).count(), 0);
  await primaryRow.click();
  assert.equal(await button(live, "Turn On").isDisabled(), true);
  await button(userPlan, "Disposable probe").click();
  await userPlan.getByText("Deactivated", { exact: true }).waitFor();
  assert.equal(await userPlan.getByText("19.5°C", { exact: true }).count(), 0);
  await button(userPlan, "3D Model").click();
  const equipment = userPlan.getByLabel("Select equipment", { exact: true });
  await equipment.selectOption(primary);
  await userPlan.getByText(/0\.8 × 0\.4 × 0\.6 m.*ceiling mounted/).waitFor();

  await transition("Reactivate HVAC", "Active");
  await transition("Decommission HVAC", "Decommissioned");
  await primaryRow.waitFor({ state: "detached" });
  await dashboard.getByText(/Total HVACs: 4.*Active: 4/).waitFor();
  await equipment.waitFor({ state: "detached" });
  await button(userPlan, "2D Plan").click();
  assert.equal(await button(userPlan, "Disposable probe").count(), 0);
  await button(adminPlan, "View historical placements").click();
  await adminPlan.getByRole("list", { name: "Decommissioned equipment placements" }).getByText(/Disposable probe/).waitFor();
  await button(management, "Decommissioned Assets (1)").click();
  await button(management, "View History").waitFor();
  await transition("Recommission HVAC");
  await dialog.getByText(/POINT_MAPPING_REQUIRED.*Point mapping is missing.*Restore the required points/s).waitFor();
  assert.equal(await button(management, "Decommissioned Assets (1)").getAttribute("aria-pressed"), "true");
  await close("Cancel");
  recommissionBlocked = false;
  await transition("Recommission HVAC", "Active");
  await button(userPlan, "Disposable probe").waitFor();
  await button(userPlan, "3D Model").click();
  await equipment.selectOption(primary);
  await userPlan.getByText(/0\.8 × 0\.4 × 0\.6 m.*ceiling mounted/).waitFor();

  await button(management, "HVAC Assets (5)").click();
  await openAction("Disposable single", "Permanently Delete HVAC");
  await dialog.getByText(/PHYSICAL_INTENT_ACTIVE.*Disable physical intent before deletion/s).waitFor();
  assert.equal(await button(dialog, "Permanently Delete HVAC").isDisabled(), true);
  await close("Cancel");
  deletionBlocked = false;
  await openAction("Disposable single", "Permanently Delete HVAC");
  await button(dialog, "Permanently Delete HVAC").click();
  await dialog.getByText(/Unexpected HTTP 200/).waitFor();
  assert.equal(assets.has(individual), true);
  await close("Cancel");
  invalidDeleteResponse = false;
  await openAction("Disposable single", "Permanently Delete HVAC");
  await button(dialog, "Permanently Delete HVAC").click();
  await dialog.getByText("HVAC deleted successfully.", { exact: true }).waitFor();
  await close("Cancel");
  await live.getByRole("row").filter({ hasText: "Disposable single" }).waitFor({ state: "detached" });
  await management.getByRole("checkbox", { name: "Select Disposable bulk A for permanent deletion" }).check();
  await management.getByRole("checkbox", { name: "Select Disposable bulk B for permanent deletion" }).check();
  await button(management, "Permanently Delete Selected (2)").click();
  await dialog.getByText(/HVAC-owned operational and historical records/).waitFor();
  await button(dialog, "Permanently Delete HVACs").click();
  await dialog.getByText("2 HVAC assets deleted successfully.", { exact: true }).waitFor();
  await close("Cancel");
  await button(management, "HVAC Assets (2)").waitFor();
  await dashboard.getByText(/Total HVACs: 2.*Active: 2/).waitFor();

  await page.goto(origin + fixturePath + "?role=ADMIN", { waitUntil: "domcontentloaded" });
  await button(management, "Manage Disposable probe").click();
  assert.equal(await page.getByRole("menuitem", { name: /Deactivate|Decommission|Permanently Delete/ }).count(), 0);
  assert.deepEqual(writes.map(([method, path]) => [method, path]), [
    ...["deactivate", "reactivate", "decommission", "recommission", "recommission"].map(action => ["POST", `${admin}/hvacs/${primary}/lifecycle/${action}`]),
    ...Array.from({ length: 2 }, () => ["DELETE", `/api/tenants/deleteHvac/${tenant}/sites/${site}/hvacs/${individual}`]),
    ["POST", `/api/tenants/deleteHvacs/${tenant}/sites/${site}/hvacs/delete`],
  ]);
  assert.deepEqual(writes.at(-1)[2], { hvacIds: [bulkA, bulkB] });
  assert.deepEqual(unexpected, []);
  console.log("Chromium lifecycle acceptance passed with disposable HTTP/STOMP fixtures.");
} catch (error) {
  console.error("Fixture diagnostics", unexpected, await page?.getByRole("region", { name: "User plan", exact: true }).textContent({ timeout: 1000 }).catch(() => undefined));
  throw error;
} finally {
  await browser?.close();
  await server.close();
  await rm(cacheDir, { force: true, recursive: true });
}
