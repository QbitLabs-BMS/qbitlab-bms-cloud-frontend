import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

const baseline = process.argv.includes("--baseline");
const operations = process.argv.includes("--operations");
const placementAudit = process.argv.includes("--placement");
const buildings = placementAudit || operations || process.argv.includes("--buildings");
const output = resolve(process.env.RENDERING_AUDIT_OUTPUT ?? "/tmp/qbitlabs-rendering-audit");
await mkdir(output, { recursive: true });
const cacheDir = await mkdtemp(resolve(tmpdir(), "qbitlabs-rendering-vite-"));
const server = await createServer({
  configFile: false,
  cacheDir,
  optimizeDeps: { entries: ["scripts/rendering-audit-fixture.tsx"], exclude: ["three/src/extras/Earcut.js"] },
  plugins: [(await import("@vitejs/plugin-react")).default(), (await import("@tailwindcss/vite")).default(), {
    name: "rendering-audit",
    configureServer({ middlewares }) {
      middlewares.use("/audit", async (req, res) => {
        const html = await server.transformIndexHtml(req.url, '<!doctype html><html><body><div id="root"></div><script type="module" src="/scripts/rendering-audit-fixture.tsx"></script></body></html>');
        res.setHeader("Content-Type", "text/html");
        res.end(html);
      });
    },
  }],
  resolve: { alias: { "@": resolve("src") } },
  define: { global: "window", ...(buildings ? {
    "import.meta.env.VITE_API_BASE_URL": "window.location.origin",
    "import.meta.env.VITE_WS_BASE_URL": "window.location.origin + '/ws'",
  } : {}) },
  server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
});

let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 1320, height: 920 }, deviceScaleFactor: 1 });
  const errors = [];
  const networkWrites = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) console.error(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
  });
  page.on("request", (request) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) networkWrites.push(request.method());
  });
  const origin = `http://127.0.0.1:${address.port}`;
  await page.route("**/*", (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  const button = (name) => page.getByRole("button", { name, exact: true });
  const canvas = page.locator("main canvas");
  async function open(query = "", view = "Published 3D model") {
    await page.goto(origin + "/audit" + query);
    await button(view).click();
  }
  async function frame() {
    await canvas.waitFor();
    if (baseline) {
      await page.waitForTimeout(450);
      return;
    }
    await page.waitForFunction(() => window.auditReadScene()?.drawCalls > 0);
    return page.evaluate(() => window.auditReadScene());
  }
  async function capture(name) {
    return canvas.screenshot({ path: resolve(output, `${baseline ? "before" : "after"}-${name}.png`) });
  }
  async function writesNone() {
    assert.deepEqual(await page.evaluate(() => window.auditWrites), []);
    assert.deepEqual(networkWrites, []);
  }
  function fitted(state) {
    assert.ok(state.buildingCorners.every((corner) => corner.every((value) => Math.abs(value) <= 1)));
  }
  function sameVector(actual, expected) {
    actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-7,
      `Expected ${actual} to match ${expected}`));
  }
  if (buildings) {
    await buildingAcceptance({ page, origin, button, networkWrites, errors });
  } else {
  const notes = {};
  let adminImage;
  for (const [name, query] of [["calibrated", ""], ["uncalibrated", "?uncalibrated"]]) {
    await open(query);
    const state = await frame();
    const image = await capture(`${name}-isometric`);
    if (name === "calibrated") adminImage = image;
    if (!baseline) {
      fitted(state);
      assert.deepEqual(state.probes, { door: 0, doorLintel: 1, corner: 1, tee: 1, cross: 1, floor: 1 });
      assert.equal(state.models.length, 7);
      for (const { subtype, size, expected, elevation } of state.models) {
        size.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-5, `${subtype} dimensions`));
        assert.ok(Math.abs(elevation - ({ WALL_MOUNTED_AC: 2.1, CEILING_CASSETTE: 2.95 }[subtype] ?? 0)) < 1e-5);
      }
      notes[name] = { renderer: state.renderer, probes: state.probes, fittedSubtypes: state.models.map(({ subtype }) => subtype) };
    }
    await button("Top-down").click();
    await frame();
    await capture(`${name}-top`);
    await writesNone();
  }

  if (!baseline) {
    await open("?user", "3D Model");
    await frame();
    assert.deepEqual(await capture("buildings-user"), adminImage, "both audiences render identical pixels");

    await open("?bad-draft");
    await page.getByText(/draft could not be decoded/).waitFor();
    await frame();

    await open("?invalid");
    await page.getByText("Invalid geometry: invalid-room.").waitFor();
    fitted(await frame());
    assert.ok(await button("Publish model").isDisabled());

    await open();
    const initial = await frame();
    const originalCanvas = await canvas.elementHandle();
    await button("3D Draft").click();
    await frame();
    await button("Published 3D model").click();
    await frame();
    assert.ok(await originalCanvas.evaluate((element) => element === document.querySelector("main canvas")));
    await button("Transparent walls").click();
    await frame();
    const transparentImage = await capture("transparent");
    const [opaque, transparent] = await page.evaluate(async (data) => Promise.all(data.map(async (base64) => {
      const image = new Image();
      image.src = "data:image/png;base64," + base64;
      await image.decode();
      const sample = document.createElement("canvas");
      sample.width = sample.height = 1;
      const context = sample.getContext("2d");
      context.drawImage(image, -Math.round(image.width * 0.505), -Math.round(image.height * 0.743));
      return context.getImageData(0, 0, 1, 1).data[0];
    })), [adminImage, transparentImage].map((png) => png.toString("base64")));
    assert.ok(opaque - transparent > 20, `The foreground wall should be visibly translucent (${opaque} → ${transparent})`);
    await button("Transparent walls").click();
    const rect = await canvas.boundingBox();
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width / 2 + 180, rect.y + rect.height / 2 - 60, { steps: 7 });
    await page.mouse.up();
    const orbit = await frame();
    assert.notDeepEqual(orbit.camera, initial.camera);
    await page.setViewportSize({ width: 910, height: 840 });
    sameVector((await frame()).camera, orbit.camera);
    await button("Full screen").click();
    await button("Exit full screen").waitFor();
    sameVector((await frame()).camera, orbit.camera);
    sameVector((await frame()).target, orbit.target);
    await button("Exit full screen").click();
    await page.setViewportSize({ width: 1320, height: 920 });
    await button("Reset camera").click();
    const reset = await frame();
    fitted(reset);
    sameVector(reset.camera, initial.camera);

    await page.getByLabel("Select equipment").selectOption("1");
    await page.getByLabel("Width (m)").fill("1.05");
    assert.ok(await button("Save").isEnabled());
    await page.getByLabel("Mounting", { exact: true }).selectOption("WALL");
    await frame();
    const [x, y] = await page.evaluate(() => window.auditProject(300 * 0.022, 2.23, 547 * 0.022));
    await page.mouse.click(x, y);
    await page.getByText("Wall south-a", { exact: true }).waitFor();
    await page.getByLabel("Width (m)").fill("100");
    await page.getByText(/equipment must fit on an exposed wall face/).waitFor();
    assert.equal(await page.getByLabel("Width (m)").inputValue(), "1.05");
    await capture("wall-mount");
    await button("Discard").click();
    await button("Close equipment editor").click();

    await button("Edit geometry").click();
    const height = page.getByLabel("Global wall height (m)");
    await height.fill("3.5");
    assert.ok(await button("Save corrected draft").isEnabled());
    await button("Undo").click();
    assert.equal(await height.inputValue(), "3.15");
    await button("Redo").click();
    assert.equal(await height.inputValue(), "3.5");
    page.once("dialog", (dialog) => dialog.accept());
    await button("Discard corrections").click();

    await button("2D Plan").click();
    await page.getByText(/Drag equipment from the sidebar/).waitFor();
    const plan = page.getByAltText("Original floor plan");
    const image = await plan.boundingBox();
    const dataTransfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.setData(window.auditDropType, JSON.stringify(["audit", "0"]));
      return data;
    });
    await plan.dispatchEvent("drop", { dataTransfer, clientX: image.x + image.width / 2, clientY: image.y + image.height / 2 });
    await page.getByRole("button", { name: "Save", exact: true }).first().waitFor();

    for (let cycle = 0; cycle < 3; cycle++) {
      await button("Published 3D model").click();
      await frame();
      await button("3D Draft").click();
      await frame();
      await button("2D Plan").click();
      await canvas.waitFor({ state: "detached" });
    }
    await button("Published 3D model").click();
    await frame();
    await page.waitForFunction(() => window.auditReadScene()?.canvasCount === 1);
    const lostCanvas = await canvas.elementHandle();
    await canvas.evaluate((element) => {
      const extension = element.getContext("webgl2").getExtension("WEBGL_lose_context");
      if (!extension) throw Error("WEBGL_lose_context is unavailable");
      extension.loseContext();
    });
    await page.getByText("The 3D graphics connection was lost.").waitFor();
    await page.screenshot({ path: resolve(output, "after-context-loss.png") });
    await canvas.waitFor({ state: "detached" });
    await button("Retry 3D").click();
    fitted(await frame());
    assert.ok(await lostCanvas.evaluate((element) => element !== document.querySelector("main canvas")));
    await capture("context-recovered");

    await page.evaluate(() => window.auditFailDrawing());
    await page.getByText("The 3D scene could not be rendered.").waitFor();
    await button("Return to 2D plan").click();
    await page.getByText("Fixture 2D plan").waitFor();
    await writesNone();

    await page.evaluate(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        if (type === "webgl2") return null;
        return getContext.call(this, type, ...args);
      };
    });
    await button("Published 3D model").click();
    await page.getByText("3D graphics could not initialize on this device.").waitFor();
    await button("Retry 3D").click();
    await page.getByText("3D graphics could not initialize on this device.").waitFor();
    await button("Return to 2D plan").click();
    await page.getByText("Fixture 2D plan").waitFor();
    await writesNone();

    assert.deepEqual(errors, []);
    notes.validation = ["audience pixel parity", "draft fallback", "invalid geometry isolation", "camera navigation",
      "resize/fullscreen", "transparency", "wall picking and resize clearance", "geometry editing and undo/redo",
      "2D equipment drop", "canvas reuse and cleanup", "context loss/retry", "draw exception/fallback",
      "initialization failure/retry", "zero writes"];
    await writeFile(resolve(output, "results.json"), JSON.stringify(notes, null, 2) + "\n");
  }
  }
  console.log(output);
} catch (error) {
  if (browser) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    const page = pages.at(-1);
    if (page) {
      console.error(await page.locator("body").innerText().catch(() => ""));
      await page.screenshot({ path: resolve(output, "failure.png"), timeout: 2000 }).catch(() => undefined);
    }
  }
  throw error;
} finally {
  await browser?.close();
  await server.close();
  await rm(cacheDir, { recursive: true, force: true });
}

async function buildingAcceptance({ page, origin, button, networkWrites, errors }) {
  page.setDefaultTimeout(20_000);
  const capture = name => page.screenshot({ path: resolve(output, `${name}.png`), fullPage: true, timeout: 30_000 });
  await page.goto(origin + "/audit?buildings-assets");
  await page.waitForFunction(() => window.auditAssets);
  const assets = await page.evaluate(() => window.auditAssets);
  const raw = Buffer.from(assets.png.split(",")[1], "base64");
  const uuid = number => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  const tenant = uuid(20), site = uuid(21), tower = uuid(22), legacy = uuid(23), drawingId = uuid(24);
  const siteApi = `/api/tenants/${tenant}/sites/${site}`;
  const planPath = id => `${siteApi}/floor-plans/${id}`;
  const towerPath = `${siteApi}/buildings/${tower}`;
  const modelRevision = uuid(90);
  const levels = [
    { name: "Basement", levelType: "BASEMENT", levelNumber: -1, elevationMeters: -3.2, floorPlanId: uuid(31) },
    { name: "Ground", levelType: "GROUND", levelNumber: 0, elevationMeters: 0, floorPlanId: uuid(32), offsetXMeters: 1 },
    { name: "Upper", levelType: "UPPER", levelNumber: 1, elevationMeters: 3.4, floorPlanId: uuid(33), offsetXMeters: 12, offsetYMeters: 2, orientationDegrees: 90 },
    { name: "Terrace", levelType: "TERRACE", levelNumber: 2, elevationMeters: 6.8, floorPlanId: uuid(34), alignmentStatus: "ESTIMATED" },
    { name: "East level", levelType: "UPPER", levelNumber: 3, elevationMeters: 9.8, floorPlanId: uuid(35) },
    { name: "West level", levelType: "UPPER", levelNumber: 4, elevationMeters: 12.8, floorPlanId: uuid(36) },
    { name: "Roof", levelType: "ROOF", levelNumber: 5, elevationMeters: 15.8, floorPlanId: null },
    { name: "Annex", levelType: "UPPER", levelNumber: 6, elevationMeters: 18.8, floorPlanId: null },
  ].map((level, index) => ({
    levelId: uuid(100 + index), levelKey: `L${index}`, floorToFloorHeightMeters: 3.2, defaultWallHeightMeters: 3.15,
    offsetXMeters: 0, offsetYMeters: 0, orientationDegrees: 0, alignmentStatus: "CALIBRATED", ...level,
  }));
  const legacyLevel = { ...levels[1], levelId: uuid(109), floorPlanId: uuid(39), name: "Legacy workshop", alignmentStatus: "ESTIMATED" };
  const upperGeometry = structuredClone(assets.geometry);
  if (operations) {
    const translate = ([x, y]) => [30 + x * 0.64, 25 + y * 0.72];
    upperGeometry.source = { ...upperGeometry.source, width: 640, height: 480, sha256: "a".repeat(64) };
    upperGeometry.buildingBoundary.polygon = upperGeometry.buildingBoundary.polygon.map(translate);
    for (const room of upperGeometry.rooms) room.polygon = room.polygon.map(translate);
    for (const segment of [...upperGeometry.walls, ...upperGeometry.doors, ...upperGeometry.windows]) {
      segment.start = translate(segment.start);
      segment.end = translate(segment.end);
    }
    upperGeometry.scale = { calibrated: true, metersPerPixel: 0.035 };
    upperGeometry.wallHeightMeters = 2.8;
  }
  const published = level => {
    const geometry = level.name === "Terrace" ? { ...assets.geometry, scale: { metersPerPixel: null } }
      : level.name === "Upper" ? upperGeometry : assets.geometry;
    return { geometry, sourceRevision: 1, sourceSha256: geometry.source.sha256,
      revisionNo: (operations || placementAudit) && level.name === "Ground" ? 10 : 1, revisionId: modelRevision };
  };
  const entries = (items = levels) => items.map(level => {
    const modelStatus = !level.floorPlanId ? "MISSING" : level.name === "East level" || level.name === "Roof" || level.name === "Annex" ? "UNPUBLISHED" :
      level.name === "West level" ? "STALE" : "PUBLISHED";
    const ready = modelStatus === "PUBLISHED";
    return { level, modelStatus, modelUrl: ready ? planPath(level.floorPlanId) + "/model/published" : null,
      publishedRevisionId: ready ? modelRevision : null, publishedRevisionNo: ready ? published(level).revisionNo : null,
      sourceRevision: level.floorPlanId ? 1 : null, sourceSha256: level.floorPlanId ? published(level).sourceSha256 : null,
      publishedWallHeightMeters: ready ? published(level).geometry.wallHeightMeters : null };
  });
  const movable = uuid(50), locked = uuid(51), basement = uuid(52), decommissioned = uuid(53), newUnit = uuid(54);
  const hvacs = [movable, locked, basement, decommissioned, ...(placementAudit ? [newUnit] : [])].map((hvacId, index) => ({
    hvacId, tenantId: tenant, siteId: site, hvacName: ["Ground AHU", "Locked unit", "Basement unit", "Retired unit", "New HVAC"][index],
    protocol: "MODBUS_TCP", externalDeviceId: `hvac-${index}`,
    visualEquipmentSubtype: index === 4 ? "WALL_MOUNTED_AC" : operations && index === 0 ? "OUTDOOR_CONDENSER" : "AIR_HANDLING_UNIT", lifecycleStatus: index === 3 ? "DECOMMISSIONED" : "ACTIVE",
  }));
  const placement = (hvacId, elevation, locked = false) => ({
    itemId: hvacId, itemType: "HVAC", itemName: hvacs.find(hvac => hvac.hvacId === hvacId).hvacName,
    x: 20, y: 35, locked, coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", sourceRevision: 1,
    alignmentStatus: "CURRENT_SOURCE", rotationDegrees: 15, widthMeters: 0.85,
    mountingElevationMeters: elevation, mountingMode: null,
  });
  const placements = new Map([[levels[0].floorPlanId, [placement(basement, 0.35)]],
    [levels[1].floorPlanId, [placement(movable, 0.6), placement(locked, 0, true), placement(decommissioned, 0)]]]);
  const savedBuildings = [];
  const drawings = [];
  const mutations = [];
  let conflict = true;
  let regionConflict = true;
  const building = () => ({ buildingId: tower, tenantId: tenant, siteId: site, name: "Fixture tower", virtual: false, levels });
  const virtual = { buildingId: legacy, tenantId: tenant, siteId: site, name: "Legacy workshop", virtual: true, levels: [legacyLevel] };
  const upload = (id, name) => ({ floorPlanId: id, name, sourceRevision: 1, sha256: assets.sha256 });

  let edgeAssigned = false;
  await page.route(url => url.origin === origin && url.pathname.startsWith("/api/"), async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const json = (data, status = 200) => route.fulfill({ json: data, status });
    assert.equal(request.headers().authorization, "Bearer local-rendering-fixture");
    if (method !== "GET") mutations.push({ method, path, body: request.headers()["content-type"]?.includes("json") ? request.postDataJSON() : undefined });
    if (path.endsWith("/hvacs/floor-plan-details")) return json([]);
    if (path === siteApi + "/hvacs/details" || path === `/api/hvacs/query/${tenant}/sites/${site}`) return json(hvacs);
    if (path === siteApi + "/edge-assignment") return edgeAssigned
      ? json({ tenantId: tenant, siteId: site, edgeControllerId: uuid(60) })
      : json({ message: "Fixture has no Edge assignment." }, 404);
    if (path === "/api/me") return json({ roles: ["BMS_ADMIN"] });
    if (path === "/api/hvac-fault-alarms") return json([
      { id: uuid(61), tenantId: tenant, siteId: site, hvacId: movable, status: "OPEN" },
      { id: uuid(62), tenantId: tenant, siteId: uuid(99), hvacId: movable, status: "OPEN" },
    ]);
    if (path === `/api/admin/tenants/${tenant}/sites/${site}/hvac-commands`) return json([]);
    if (path === `/api/admin/tenants/${tenant}/sites/${site}/hvacs/${movable}/lifecycle`) {
      return json({ tenantId: tenant, siteId: site, hvacId: movable, lifecycleStatus: "ACTIVE" });
    }
    if (path.endsWith("/hvacs")) return json(hvacs);
    if (path === siteApi + "/buildings" && method === "GET") {
      const legacyAssigned = savedBuildings.some(item => item.levels.some(level => level.floorPlanId === legacyLevel.floorPlanId));
      return json([...(legacyAssigned ? [] : [virtual]), building(), ...savedBuildings]);
    }
    if (path === siteApi + "/buildings" && method === "POST") {
      const saved = { ...building(), buildingId: uuid(72), name: request.postDataJSON().name, levels: [] };
      savedBuildings.push(saved);
      return json(saved);
    }
    const disposablePath = `${siteApi}/buildings/${uuid(72)}`;
    if (path === disposablePath && method === "PATCH") {
      savedBuildings[0].name = request.postDataJSON().name;
      return json(savedBuildings[0]);
    }
    if (path === disposablePath) return json(savedBuildings[0]);
    if (path === disposablePath + "/model") return json({ buildingId: uuid(72), levels: entries(savedBuildings[0].levels) });
    if (path === disposablePath + "/levels" && method === "POST") {
      const { alignmentConfirmed, ...fields } = request.postDataJSON();
      assert.equal(alignmentConfirmed, false);
      assert.equal(fields.elevationMeters, -3.2);
      assert.equal(fields.levelNumber, -1);
      const saved = { ...fields, levelId: uuid(73) };
      savedBuildings[0].levels.push(saved);
      return json(saved);
    }
    if (path === `${disposablePath}/levels/${uuid(73)}` && method === "PATCH") {
      const { alignmentConfirmed, ...fields } = request.postDataJSON();
      assert.equal(alignmentConfirmed, false);
      assert.equal(fields.orientationDegrees, 90);
      assert.equal(fields.offsetXMeters, 4);
      assert.equal(fields.floorPlanId, legacyLevel.floorPlanId);
      const saved = { ...fields, levelId: uuid(73) };
      savedBuildings[0].levels[0] = saved;
      return json(saved);
    }
    if (path === towerPath) return json(building());
    if (path === towerPath + "/model") return json({ buildingId: tower, name: "Fixture tower", levels: entries() });
    if (path === `${siteApi}/buildings/${legacy}/model`) return json({ buildingId: legacy, levels: entries([legacyLevel]) });
    if (path === towerPath + "/drawings" && method === "GET") return json(drawings);
    if (path === towerPath + "/drawings" && method === "POST") {
      assert.match(request.headers()["content-type"], /^multipart\/form-data/);
      assert.match(request.postData(), /name="name"\r\n\r\nComposite/);
      drawings.push({ drawingId, name: "Composite", sourceRevision: 1, sourceSha256: assets.sha256,
        originalFileUrl: planPath(drawingId) + "/original-file", regions: [] });
      return json(upload(drawingId, "Composite"));
    }
    if (path === `${towerPath}/drawings/${drawingId}/regions` && method === "POST") {
      if (regionConflict) { regionConflict = false; return json({ message: "The drawing revision changed." }, 409); }
      const { levelId, expectedSourceRevision, confirmed, ...rectangle } = request.postDataJSON();
      assert.equal(expectedSourceRevision, 1);
      assert.equal(confirmed, true);
      const level = levels.find(level => level.levelId === levelId);
      level.floorPlanId = uuid(37);
      const region = { ...rectangle, floorPlanId: level.floorPlanId, parentDrawingId: drawingId, parentSourceRevision: 1,
        parentSourceSha256: assets.sha256, cropToParentTransform: {
          translateXPixels: rectangle.x, translateYPixels: rectangle.y, scaleX: 1, scaleY: 1,
        }, floorPlan: upload(level.floorPlanId, level.name) };
      drawings[0].regions.push({ ...region, floorPlan: null });
      return json(region);
    }
    if (path === `${towerPath}/levels/${levels[7].levelId}/floor-plan` && method === "POST") {
      assert.match(request.postData(), /name="file"; filename="readable.png"/);
      levels[7].floorPlanId = uuid(38);
      return json(upload(levels[7].floorPlanId, "Annex"));
    }
      if (path === siteApi + "/floor-plans") return json([...drawings.map(drawing => ({
      floorPlanId: drawing.drawingId, name: drawing.name, siteId: site,
    })), ...[legacyLevel, ...levels].filter(level => level.floorPlanId)
      .map(level => ({ floorPlanId: level.floorPlanId, name: level.name, siteId: site }))]);
    if (path.endsWith("/original-file")) {
      const body = placementAudit && path === planPath(levels[4].floorPlanId) + "/original-file"
        ? Buffer.concat([raw, Buffer.from([0])]) : raw;
      return route.fulfill({ body, contentType: "image/png" });
    }
    const floor = [...levels, legacyLevel].find(level => level.floorPlanId && path.startsWith(planPath(level.floorPlanId) + "/"));
    if (floor) {
      const suffix = path.slice(planPath(floor.floorPlanId).length);
      if (suffix === "/file") return route.fulfill({ body: assets.wrapper, contentType: "image/svg+xml" });
      if (suffix === "/model/published") return json(published(floor));
      if (suffix === "/model/source") {
        const { source } = published(floor).geometry;
        return json({ floorPlanId: floor.floorPlanId, sourceRevision: source.revision, sha256: source.sha256,
          width: source.width, height: source.height, coordinateFrame: source.coordinateFrame,
          originalFileUrl: planPath(floor.floorPlanId) + "/original-file",
          parentDrawingId: null, parentSourceRevision: null, parentSourceSha256: null, crop: null });
      }
      if (suffix === "/model/draft") {
        const model = published(floor);
        return json({ ...model, revisionId: uuid(91), revisionNo: 2,
          geometry: placementAudit ? { ...model.geometry, reviewConfirmed: false } : model.geometry });
      }
      if (suffix === "/model/status" || suffix === "/model/generation/status") return json({ floorPlanId: floor.floorPlanId,
        sourceRevision: 1, recognitionEnabled: true, state: "DRAFT" });
      if (suffix === "/placements" && placementAudit && method === "PUT") {
        const [request] = route.request().postDataJSON();
        const owned = [...placements].some(([id, items]) =>
          id !== floor.floorPlanId && items.some(item => item.itemId === request.itemId));
        if (owned) return json({ message: "Equipment is assigned to another floor." }, 409);
        assert.equal(request.sourceRevision, 1);
        assert.equal(request.alignmentConfirmed, true);
        const items = placements.get(floor.floorPlanId) ?? [];
        const previous = items.find(item => item.itemId === request.itemId);
        const { alignmentConfirmed, ...fields } = request;
        const saved = { ...previous, ...fields, alignmentStatus: "CURRENT_SOURCE" };
        placements.set(floor.floorPlanId, [...items.filter(item => item.itemId !== request.itemId), saved]);
        return json([saved]);
      }
      if (suffix === "/placements") return json(placements.get(floor.floorPlanId) ?? []);
      if (suffix === `/placements/${movable}/move` && method === "POST") {
        if (conflict) { conflict = false; return json({ message: "Move rejected by fixture." }, 409); }
        const { targetFloorPlanId, placement: target } = request.postDataJSON();
        assert.equal(targetFloorPlanId, levels[2].floorPlanId);
        assert.equal(target.alignmentConfirmed, true);
        assert.equal(target.sourceRevision, 1);
        assert.equal(target.mountingElevationMeters, 0.6);
        const { alignmentConfirmed, ...saved } = target;
        const response = { ...saved, alignmentStatus: "CURRENT_SOURCE" };
        placements.set(floor.floorPlanId, placements.get(floor.floorPlanId).filter(item => item.itemId !== movable));
        placements.set(targetFloorPlanId, [response]);
        return json(response);
      }
    }
    throw new Error(`Unexpected fixture request ${method} ${path}`);
  });

  const subscriptions = new Map();
  let socket;
  if (operations) {
    await page.route(`${origin}/ws/info*`, route => route.fulfill({
      json: { websocket: true, cookie_needed: false, origins: ["*:*"], entropy: 12345 },
    }));
    await page.routeWebSocket(/\/ws\/[^/]+\/[^/]+\/websocket$/, ws => {
      socket = ws;
      subscriptions.clear();
      const send = frame => ws.send("a" + JSON.stringify([frame]));
      ws.onMessage(message => {
        for (const frame of JSON.parse(message)) {
          if (frame.startsWith("CONNECT")) {
            assert.match(frame, /Authorization:Bearer local-rendering-fixture/);
            send("CONNECTED\nversion:1.2\nheart-beat:0,0\n\n\0");
          } else if (frame.startsWith("SUBSCRIBE")) {
            subscriptions.set(frame.match(/destination:([^\n]+)/)[1], frame.match(/id:([^\n]+)/)[1]);
          }
        }
      });
      ws.send("o");
    });
  }
  const broadcast = (suffix, payload) => {
    const topic = `/topic/tenants/${tenant}/sites/${site}/hvac${suffix}`;
    const frame = `MESSAGE\ndestination:${topic}\nsubscription:${subscriptions.get(topic)}\nmessage-id:fixture\n\n${JSON.stringify(payload)}\0`;
    socket.send("a" + JSON.stringify([frame]));
  };

  const names = ["Basement", "Ground", "Upper", "Terrace"];
  const floorApi = page.getByRole("region", { name: "Buildings and floors" });
  const choose = (name, value) => page.getByLabel(name, { exact: true }).selectOption(value);
  const snapshot = async expected => {
    await page.waitForFunction(({ names, expected }) => window.auditReadBuilding(names)?.groups.length === expected, { names, expected });
    return page.evaluate(names => window.auditReadBuilding(names), names);
  };
  const vector = (actual, expected) => actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 0.001, `${actual} ≠ ${expected}`));
  const fit = ({ groups }) => assert.ok(groups.every(group => group.corners.every(point => point.every(value => Math.abs(value) <= 1))));
  const admin = origin + `/audit/${tenant}/${site}/admin`;
  const user = origin + `/audit/${tenant}/${site}/user`;
  if (placementAudit) {
    const upperId = levels[2].floorPlanId;
    const canvas = page.locator("main canvas");
    const placementEditor = page.getByLabel("Equipment placement editor", { exact: true });
    const positionEditor = page.getByRole("form", { name: "Numeric equipment position" });
    const frame = async () => {
      await canvas.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => window.auditReadScene()?.drawCalls > 0);
    };
    const clickModel = async (x, y, z) => {
      await frame();
      const [left, top] = await page.evaluate(args => window.auditProject(...args), [x, y, z]);
      await page.mouse.click(left, top);
    };
    const verifyPosition = async (x, y, tolerance = 0.001) => {
      const actual = await Promise.all([
        positionEditor.getByLabel("X (% from left)").inputValue(),
        positionEditor.getByLabel("Y (% from top)").inputValue(),
      ]);
      assert.ok(Math.abs(Number(actual[0]) - x) < tolerance && Math.abs(Number(actual[1]) - y) < tolerance,
        `Expected coordinates ${x}, ${y}; observed ${actual.join(", ")}`);
    };
    const openFloor = async url => {
      await page.goto(url);
      const chooser = page.locator("select").filter({ has: page.getByRole("option", { name: "Upper", exact: true }) });
      await chooser.selectOption(upperId);
      await page.getByAltText("Original floor plan").waitFor();
    };
    const save = async (confirm = true) => {
      page.once("dialog", dialog => confirm ? dialog.accept() : dialog.dismiss());
      await placementEditor.getByRole("button", { name: "Save", exact: true }).click();
    };
    await openFloor(admin);
    await button("3D Draft").click();
    await page.getByText("Draft equipment placement.", { exact: false }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Open commands" }).count(), 0);
    await choose("Equipment to place", newUnit);
    await button("Cancel placement").click();
    assert.equal(await page.getByLabel("Equipment to place").inputValue(), "");
    await choose("Equipment to place", newUnit);
    await button("Top-down").click();
    await clickModel(400 * 0.022, 0, 260 * 0.022);
    await placementEditor.waitFor();
    await verifyPosition(400 / 950 * 100, 260 / 600 * 100, 0.25);
    await placementEditor.getByRole("button", { name: "Discard", exact: true }).click();
    await placementEditor.waitFor({ state: "hidden" });
    assert.deepEqual(mutations, []);
    await choose("Equipment to place", newUnit);
    await clickModel(400 * 0.022, 0, 260 * 0.022);
    await placementEditor.waitFor();
    assert.equal(await placementEditor.getByLabel("Mounting", { exact: true }).locator("option[value=WALL]").count(), 0);

    await frame();
    const beforeDrag = Number(await positionEditor.getByLabel("X (% from left)").inputValue());
    const [start, end] = await page.evaluate(async () => {
      const entry = performance.getEntriesByType("resource").find(item =>
        new URL(item.name).pathname.endsWith("/@react-three_fiber.js"));
      const { _roots } = await import(entry.name);
      const { scene } = _roots.get(document.querySelector("main canvas")).store.getState();
      const controls = scene.getObjectByProperty("isTransformControls", true);
      const handle = controls.gizmo.picker.translate.children.find(child => child.name === "X");
      handle.geometry.computeBoundingBox();
      const point = handle.localToWorld(handle.geometry.boundingBox.getCenter(handle.position.clone()));
      return [window.auditProject(point.x, point.y, point.z), window.auditProject(point.x + 1, point.y, point.z)];
    });
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(...end, { steps: 6 });
    await page.mouse.up();
    assert.ok(Number(await positionEditor.getByLabel("X (% from left)").inputValue()) > beforeDrag + 2);

    // The draft can move through 2D and back to the same 3D pose before saving.
    await button("2D Plan").click();
    const plan = page.getByAltText("Original floor plan");
    await plan.waitFor();
    const marker = page.getByRole("button", { name: "New HVAC", exact: true });
    await marker.waitFor();
    await page.getByText("Unsaved position", { exact: true }).waitFor();
    await button("3D Draft").click();
    await choose("Select equipment", newUnit);
    await positionEditor.getByLabel("X (% from left)").fill("32");
    await positionEditor.getByLabel("Y (% from top)").fill("64");
    await positionEditor.getByLabel("Rotation (°)").fill("75");
    await button("Apply position").click();
    await verifyPosition(32, 64);
    await placementEditor.getByLabel("Width (m)").fill("1.05");
    await save(false);
    assert.deepEqual(mutations, []);
    await save();
    await page.waitForFunction(() => document.querySelector('[aria-label="Equipment placement editor"]')?.textContent.includes("Unlocked"));
    assert.equal(placements.get(upperId).length, 1);
    assert.deepEqual([placements.get(upperId)[0].x, placements.get(upperId)[0].y, placements.get(upperId)[0].rotationDegrees,
      placements.get(upperId)[0].widthMeters], [32, 64, 75, 1.05]);

    await openFloor(admin);
    await marker.waitFor();
    await button("Published 3D model").click();
    await choose("Select equipment", newUnit);
    await verifyPosition(32, 64);
    // A second floor cannot claim an existing unit through a placement write.
    await choose("Equipment to place", basement);
    await button("Top-down").click();
    await clickModel(380 * 0.022, 0, 245 * 0.022);
    await save();
    await page.getByText("Equipment is assigned to another floor.", { exact: false }).waitFor();
    assert.equal(placements.get(upperId).length, 1);
    assert.equal(placements.get(levels[0].floorPlanId)[0].itemId, basement);
    await placementEditor.waitFor({ state: "hidden" });

    await choose("Select equipment", newUnit);
    await button("Isometric").click();
    await placementEditor.getByLabel("Mounting", { exact: true }).selectOption("WALL");
    await clickModel(300 * 0.022, 2.23, 547 * 0.022);
    await placementEditor.getByText("Wall south-a", { exact: true }).waitFor();
    await placementEditor.getByLabel("Base elevation (m)").fill("1.25");
    await save();
    await placementEditor.getByText("Unlocked", { exact: true }).waitFor();
    const wallBound = placements.get(upperId)[0];
    assert.equal(wallBound.wallId, "south-a");
    assert.equal(wallBound.wallModelRevisionId, modelRevision);
    assert.equal(wallBound.mountingElevationMeters, 1.25);
    await capture("equipment-placement-wall");

    await button("2D Plan").click();
    await plan.waitFor();
    await page.getByRole("button", { name: "Reposition: New HVAC" }).click();
    await page.getByLabel("X (% from left)", { exact: true }).fill("41");
    await page.getByLabel("Y (% from top)", { exact: true }).fill("30");
    await button("Set position").click();
    await page.getByText("Unsaved position", { exact: true }).waitFor();
    await button("Published 3D model").click();
    await choose("Select equipment", newUnit);
    await verifyPosition(41, wallBound.y);
    await placementEditor.getByText("Wall south-a", { exact: true }).waitFor();
    await placementEditor.getByRole("button", { name: "Discard", exact: true }).click();
    await verifyPosition(wallBound.x, wallBound.y);

    await button("Buildings and floors").click();
    await choose("Building", tower);
    await button("Building 3D").click();
    const assembled = await snapshot(4);
    const upper = assembled.groups.find(group => group.name === "Upper");
    assert.equal(upper.equipment.filter(item => item.id === `equipment:${newUnit}`).length, 1);
    const worldElevation = upper.equipment.find(item => item.id === `equipment:${newUnit}`).elevation;
    assert.ok(Math.abs(worldElevation - 4.65) < 0.001);
    await button("Exploded view").click();
    await page.waitForFunction(({ id, expected }) =>
      window.auditReadBuilding(["Upper"])?.groups[0].equipment.find(item => item.id === id).elevation > expected,
    { id: `equipment:${newUnit}`, expected: worldElevation });
    await choose("Visible floors", levels[2].levelId);
    const isolated = await snapshot(1);
    assert.ok(Math.abs(isolated.groups[0].equipment[0].elevation - worldElevation) < 0.001);
    await page.goto(admin);
    const chooser = page.locator("select").filter({ has: page.getByRole("option", { name: "East level", exact: true }) });
    await chooser.selectOption(levels[4].floorPlanId);
    await button("3D Draft").click();
    await page.getByText("Placement requires a verified source image matching this model.").waitFor();
    assert.equal(await page.getByLabel("Equipment to place").count(), 0);

    await openFloor(user);
    await button("3D Model").click();
    await choose("Select equipment", newUnit);
    await page.getByRole("region", { name: "Equipment information" }).waitFor();
    assert.equal(await page.getByLabel("Equipment to place").count(), 0);
    assert.equal(await placementEditor.count(), 0);
    assert.deepEqual(networkWrites, ["PUT", "PUT", "PUT"]);
    assert.deepEqual(errors, []);
    return;
  }
  await page.goto(admin);
  if (operations) await page.evaluate(async path => {
    const { keycloak } = await import(path);
    keycloak.isTokenExpired = () => false;
  }, "/src/keycloak.ts");
  await button("Buildings and floors").click();
  await page.getByRole("option", { name: "Legacy workshop · Legacy floor plan" }).waitFor({ state: "attached" });
  await button("Open Legacy workshop").click();
  await button("Published 3D model").click();
  await page.waitForFunction(() => window.auditReadScene()?.drawCalls > 0);
  await capture("legacy-floor");
  await button("Buildings and floors").click();
  await choose("Building", tower);
  for (const status of ["Missing floor plan", "Unpublished", "Stale"]) await floorApi.getByText(status, { exact: true }).first().waitFor();
  await button("Building 3D").click();
  const assembled = await snapshot(4);
  if (operations) await page.evaluate(async () => {
    const fiberUrl = performance.getEntriesByType("resource").map(entry => entry.name)
      .find(url => new URL(url).pathname.endsWith("/@react-three_fiber.js"));
    const { _roots } = await import(fiberUrl);
    const renderState = () => _roots.get(document.querySelector("main canvas")).store.getState();
    window.auditFan = id => {
      const unit = renderState().scene.getObjectByName(`equipment:${id}`);
      return { objectId: unit.id, angle: unit.getObjectByName("fan-rotor").rotation.y };
    };
    window.auditFootprint = name => {
      const floor = renderState().scene.getObjectByName(name);
      const vertices = floor.children.flatMap(mesh => {
        if (!mesh.receiveShadow) return [];
        const coordinates = mesh.geometry.attributes.position;
        const point = mesh.position.clone();
        return Array.from({ length: coordinates.count }, (_, i) =>
          mesh.localToWorld(point.fromBufferAttribute(coordinates, i)).toArray());
      });
      return [0, 2].flatMap(axis => [Math.min(...vertices.map(point => point[axis])),
        Math.max(...vertices.map(point => point[axis]))]);
    };
  });
  if (operations) {
    const footprint = await page.evaluate(() => window.auditFootprint("Upper"));
    vector(footprint, [
      12 + (25 + 70 * 0.72) * 0.035, 12 + (25 + 540 * 0.72) * 0.035,
      -2 - (30 + 850 * 0.64) * 0.035, -2 - (30 + 50 * 0.64) * 0.035,
    ]);
  }
  const upper = assembled.groups.find(group => group.name === "Upper");
  vector(upper.points[0], [12, 3.4, -2]);
  vector(upper.points[1], [12, 3.4, -4]);
  vector(upper.points[2], [15, 3.4, -2]);
  vector(assembled.groups.find(group => group.name === "Basement").points[0], [0, -3.2, 0]);
  assert.ok(Math.abs(assembled.groups.find(group => group.name === "Basement").equipment[0].elevation + 2.85) < 0.001);
  assert.ok(Math.abs(assembled.groups.find(group => group.name === "Ground").equipment.find(item => item.id.endsWith(movable)).elevation - 0.6) < 0.001);
  assert.equal(assembled.groups.flatMap(group => group.equipment).some(item => item.id.endsWith(decommissioned)), false);
  assert.equal(assembled.canvasCount, 1);
  fit(assembled);
  await page.getByText("Terrace · Estimated", { exact: true }).waitFor();
  await page.getByText("Estimated alignment.", { exact: false }).waitFor();
  await capture("building-assembled");
  await button("Transparent walls").click();
  if (operations) {
    await page.getByText(/Building · 3 placed · No fresh fault data · 1 open alarm/).waitFor();
    await button("Cutaway").click();
    await page.getByRole("button", { name: "Cutaway", pressed: true }).waitFor();
    const cutaway = await snapshot(4);
    assert.deepEqual(cutaway.groups.map(group => group.equipment), assembled.groups.map(group => group.equipment));
    await capture("building-cutaway");
    await button("Cutaway").click();
    await page.getByLabel("Select room", { exact: true }).selectOption({ index: 1 });
    assert.ok(await page.getByLabel("Select room", { exact: true }).inputValue());
    await page.getByLabel("Inside selected room").check();
    assert.deepEqual(await page.getByLabel("Select equipment", { exact: true }).locator("option").allTextContents(),
      ["Select equipment", "Basement unit"]);
    await page.getByLabel("Inside selected room").uncheck();
    await button("Fit to model").click();

    await page.getByLabel("Search equipment", { exact: true }).fill("ground ahu");
    await choose("Select equipment", movable);
    const details = page.getByRole("region", { name: "Equipment information" });
    await details.getByText("Ground AHU", { exact: true }).waitFor();
    await details.getByText("Ground", { exact: true }).waitFor();
    await details.getByText("Unknown", { exact: true }).waitFor();
    const timeout = Date.now() + 5000;
    while (subscriptions.size !== 2 && Date.now() < timeout) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(subscriptions.size, 2);
    const parked = await page.evaluate(id => window.auditFan(id), movable);
    const timestamp = new Date().toISOString();
    broadcast("", { deviceId: "hvac-0", tenantId: tenant, siteId: site, source: "EDGE:fixture", telemetryTime: timestamp,
      onState: true, fanSpeed: 45, fault: false });
    broadcast("-points", { tenantId: tenant, siteId: site, hvacId: movable, externalDeviceId: "hvac-0", configVersion: 1,
      source: "EDGE:fixture", timestamp, readings: [
        { pointId: "probe", pointKey: "temperature", valueType: "float32", numericValue: 77, engineeringUnit: "°F" },
      ] });
    await details.getByText("Running", { exact: true }).waitFor();
    await details.getByText("77 °F", { exact: true }).waitFor();
    await page.getByLabel("Animate selected equipment").check();
    await page.waitForFunction(({ id, angle }) => window.auditFan(id).angle !== angle, { id: movable, angle: parked.angle });
    assert.equal((await page.evaluate(id => window.auditFan(id), movable)).objectId, parked.objectId);
    await capture("building-live-equipment");
    await details.getByRole("button", { name: "Open commands", exact: true }).click();
    await details.getByText("The site Edge assignment is unavailable.").waitFor();
    assert.deepEqual(mutations, []);
    await details.getByRole("button", { name: "Close commands", exact: true }).click();
    edgeAssigned = true;
    await details.getByRole("button", { name: "Open commands", exact: true }).click();
    await details.getByRole("heading", { name: "HVAC Command Console", exact: true }).waitFor();
    await details.getByText(/External ID: hvac-0/).waitFor();
    await details.getByRole("button", { name: "Close commands", exact: true }).click();
    socket.close();
    await details.getByText("Offline", { exact: true }).waitFor();
    assert.equal(await details.getByText("77 °F", { exact: true }).count(), 0);
    await page.waitForTimeout(150);
    const stopped = await page.evaluate(id => window.auditFan(id), movable);
    await page.waitForTimeout(250);
    assert.deepEqual(await page.evaluate(id => window.auditFan(id), movable), stopped);
    await page.getByLabel("Search equipment", { exact: true }).clear();
  }
  await button("Exploded view").click();
  await page.waitForFunction(names => window.auditReadBuilding(names)?.groups.find(item => item.name === "Upper")?.points[0][1] > 4, names);
  const exploded = await snapshot(4);
  for (const floor of exploded.groups) {
    const original = assembled.groups.find(group => group.name === floor.name);
    const shift = floor.points[0][1] - original.points[0][1];
    for (const item of floor.equipment) {
      const before = original.equipment.find(candidate => candidate.id === item.id);
      assert.ok(Math.abs(item.elevation - before.elevation - shift) < 0.001);
    }
  }
  fit(exploded);
  if (operations) {
    await page.getByLabel("Exploded floor spacing").press("End");
    await page.waitForFunction(names => window.auditReadBuilding(names)?.groups.find(item => item.name === "Upper")?.points[0][1] > 15, names);
  }
  await capture("building-exploded");
  await choose("Visible floors", levels[2].levelId);
  const isolated = await snapshot(1);
  vector(isolated.groups[0].points[0], upper.points[0]);
  await choose("Visible floors", "");
  await button("Alignment preview").click();
  await snapshot(4);
  await capture("building-alignment");
  assert.deepEqual(mutations, []);
  assert.deepEqual(networkWrites, []);
  if (operations) {
    assert.deepEqual(errors, []);
    return;
  }

  await button("Floors").click();
  await button("Register building").click();
  await page.getByLabel("Building name").fill("Disposable building");
  await button("Create building").click();
  await page.getByText("Add a level to link or upload a floor plan.").waitFor();
  await button("Rename building").click();
  await page.getByLabel("Building name").fill("Disposable building renamed");
  await button("Save building name").click();
  await page.getByRole("option", { name: "Disposable building renamed" }).waitFor({ state: "attached" });
  await button("Add level").click();
  await page.getByLabel("Level name").fill("Storage");
  await choose("Level type", "BASEMENT");
  await page.getByLabel("Level order").fill("-1");
  await page.getByLabel("Elevation (m)", { exact: true }).fill("-3.2");
  await button("Save level").click();
  await button("Edit Storage").click();
  await page.getByLabel("Horizontal X offset (m)").fill("4");
  await page.getByLabel("Counterclockwise orientation (°)").fill("90");
  await choose("Existing floor plan", legacyLevel.floorPlanId);
  await button("Save level").click();
  await button("Open Storage").waitFor();
  await choose("Building", tower);

  await button("Combined drawings").click();
  await page.getByLabel("Drawing name").fill("Composite");
  const uploadInput = page.getByLabel("PNG or JPEG file");
  await uploadInput.setInputFiles({ name: "wrong.gif", mimeType: "image/gif", buffer: Buffer.from("GIF89a") });
  await page.getByRole("status").getByText("FAIL", { exact: true }).waitFor();
  assert.ok(await button("Upload combined drawing").isDisabled());
  await uploadInput.setInputFiles({ name: "damaged.png", mimeType: "image/png", buffer: raw.subarray(0, 12) });
  await page.getByText("The browser could not decode", { exact: false }).waitFor();
  const largeHeader = Buffer.from(raw);
  largeHeader.writeUInt32BE(10_001, 16);
  await uploadInput.setInputFiles({ name: "oversize.png", mimeType: "image/png", buffer: largeHeader });
  await page.getByText("The image exceeds 10,000 pixels", { exact: false }).waitFor();
  await uploadInput.setInputFiles({ name: "readable.png", mimeType: "image/png", buffer: raw });
  await page.getByRole("status").getByText("CONDITIONAL", { exact: false }).waitFor();
  await page.getByLabel("This is a combined drawing.", { exact: false }).check();
  await button("Upload combined drawing").click();
  const drawingViewport = page.getByLabel("Drawing viewport");
  const original = drawingViewport.getByRole("img", { name: "Original floor plan" });
  await original.waitFor();
  await drawingViewport.evaluate(element => element.scrollIntoView({ block: "center" }));
  const viewport = await drawingViewport.boundingBox();
  await page.mouse.move(viewport.x + viewport.width * 0.45, viewport.y + viewport.height * 0.45);
  const projection = async ([x, y]) => original.evaluate((image, [x, y]) => {
    const box = image.getBoundingClientRect();
    return [box.left + x / image.naturalWidth * box.width, box.top + y / image.naturalHeight * box.height];
  }, [x, y]);
  const anchoredBefore = await projection([427.5, 270]);
  await page.mouse.wheel(0, -245);
  await page.waitForFunction(() => document.querySelector('[aria-label="Drawing viewport"] img').getBoundingClientRect().width >
    document.querySelector('[aria-label="Drawing viewport"]').getBoundingClientRect().width * 1.2);
  const anchoredAfter = await projection([427.5, 270]);
  assert.ok(Math.hypot(anchoredAfter[0] - anchoredBefore[0], anchoredAfter[1] - anchoredBefore[1]) < 2);
  await page.keyboard.down("Space");
  await page.mouse.down();
  await page.mouse.move(viewport.x + viewport.width * 0.42, viewport.y + viewport.height * 0.43, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Space");
  const panned = await projection([427.5, 270]);
  assert.ok(Math.hypot(panned[0] - anchoredAfter[0], panned[1] - anchoredAfter[1]) > 5);
  const intended = [[320.4, 245.4], [540.5, 388.5]];
  await original.evaluate(image => {
    window.auditCropPoints = [];
    image.addEventListener("click", event => {
      const box = image.getBoundingClientRect();
      window.auditCropPoints.push([(event.clientX - box.left) * image.naturalWidth / box.width,
        (event.clientY - box.top) * image.naturalHeight / box.height]);
    });
  });
  await page.mouse.click(...await projection(intended[0]));
  await page.getByText("First corner selected.", { exact: false }).waitFor();
  await page.mouse.click(...await projection(intended[1]));
  await page.getByLabel("Selected region").waitFor();
  const [first, last] = await page.evaluate(() => window.auditCropPoints);
  [first, last].forEach((clicked, index) => clicked.forEach((value, axis) =>
    assert.ok(Math.abs(value - intended[index][axis]) < 1)));
  const crop = { x: Math.floor(first[0]), y: Math.floor(first[1]),
    width: Math.ceil(last[0]) - Math.floor(first[0]), height: Math.ceil(last[1]) - Math.floor(first[1]) };
  for (const [field, value] of Object.entries({ Left: crop.x, Top: crop.y, Width: crop.width, Height: crop.height })) {
    assert.equal(await page.getByLabel(field, { exact: true }).inputValue(), String(value));
  }
  const cropLabel = `Roof · ${crop.x}, ${crop.y} · ${crop.width} × ${crop.height} px`;
  async function confirmCrop() {
    await choose("Assign region to floor", levels[6].levelId);
    await page.getByLabel("I confirm this rectangle", { exact: false }).check();
    await button("Confirm floor region").click();
  }
  await confirmCrop();
  await page.getByText("Review the refreshed regions", { exact: false }).waitFor();
  await confirmCrop();
  await page.getByLabel("Confirmed regions").getByText(cropLabel).waitFor();
  await page.screenshot({ path: resolve(output, "drawing-crop.png"), fullPage: true });
  await page.reload();
  await button("Buildings and floors").waitFor();
  assert.equal(await page.getByRole("option", { name: "Composite", exact: true }).count(), 0);
  await button("Buildings and floors").click();
  await page.getByRole("option", { name: "Fixture tower" }).waitFor({ state: "attached" });
  await choose("Building", tower);
  await button("Combined drawings").click();
  await page.getByLabel("Confirmed regions").getByText(cropLabel).waitFor();
  for (const [field, value] of [["Left", "321"], ["Top", "246"], ["Width", "10"], ["Height", "10"]]) {
    await page.getByLabel(field, { exact: true }).fill(value);
  }
  await page.getByText("This rectangle overlaps", { exact: false }).waitFor();
  assert.ok(await button("Confirm floor region").isDisabled());

  await button("Floors").click();
  await button("Upload to Annex").click();
  await page.getByLabel("Floor plan name").fill("Annex plan");
  const lowQuality = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 180;
    canvas.height = 110;
    const context = canvas.getContext("2d");
    context.fillStyle = "#ddd";
    context.fillRect(0, 0, 180, 110);
    return canvas.toDataURL().split(",")[1];
  });
  await uploadInput.setInputFiles({ name: "faint.png", mimeType: "image/png", buffer: Buffer.from(lowQuality, "base64") });
  await page.getByText("Low contrast.", { exact: false }).waitFor();
  await page.getByText("Lines may be blurred", { exact: false }).waitFor();
  await page.getByText("low resolution", { exact: false }).waitFor();
  await page.getByLabel("This image contains one floor.", { exact: false }).check();
  assert.equal(await button("Upload floor plan").isEnabled(), true);
  await uploadInput.setInputFiles({ name: "readable.png", mimeType: "image/png", buffer: raw });
  await page.getByLabel("A known measurement is available", { exact: false }).check();
  await page.getByRole("status").getByText("PASS", { exact: false }).waitFor();
  await page.getByLabel("This image contains one floor.", { exact: false }).check();
  await button("Upload floor plan").click();
  await button("Open Annex").waitFor();

  await button("Floors").click();
  await button("Move equipment from Ground").click();
  await page.getByRole("option", { name: "Locked unit · Locked" }).waitFor({ state: "attached" });
  await choose("Equipment to move", locked);
  await choose("Target floor", levels[2].levelId);
  await page.getByText("Unlock this placement", { exact: false }).waitFor();
  assert.equal(await button("Move equipment").count(), 0);
  await choose("Equipment to move", movable);
  const target = page.getByLabel("Target floor viewport").getByRole("img", { name: "Original floor plan" });
  await target.waitFor();
  await target.click({ position: { x: 120, y: 110 } });
  const agree = page.getByLabel("I confirm the equipment position", { exact: false });
  await agree.check();
  await button("Move equipment").click();
  await page.getByText("The original placement is still on the source floor.", { exact: false }).waitFor();
  assert.equal(placements.get(levels[1].floorPlanId).some(item => item.itemId === movable), true);
  assert.equal(placements.get(levels[2].floorPlanId), undefined);
  await agree.check();
  await button("Move equipment").click();
  await page.getByText("Equipment moved to Upper.", { exact: true }).waitFor();
  assert.equal(placements.get(levels[1].floorPlanId).some(item => item.itemId === movable), false);
  await button("Building 3D").click();
  const moved = await snapshot(4);
  assert.ok(Math.abs(moved.groups.find(group => group.name === "Upper").equipment[0].elevation - 4.0) < 0.001);

  const finalWrites = networkWrites.length;
  await button("Floors").click();
  await button("Open Ground").click();
  await button("Edit geometry").click();
  await page.getByLabel("Plan viewport").waitFor();
  await page.goto(user);
  await button("Buildings and floors").click();
  await page.getByRole("option", { name: "Fixture tower" }).waitFor({ state: "attached" });
  await choose("Building", tower);
  assert.equal(await button("Add level").count(), 0);
  await button("Building 3D").click();
  const publishedUser = await snapshot(4);
  assert.deepEqual(publishedUser.groups.map(({ points, equipment }) => ({ points, equipment })),
    moved.groups.map(({ points, equipment }) => ({ points, equipment })));
  await capture("building-user");
  assert.equal(networkWrites.length, finalWrites);
  assert.deepEqual(mutations.map(item => item.method), ["POST", "PATCH", "POST", "PATCH",
    "POST", "POST", "POST", "POST", "POST", "POST"]);
  assert.deepEqual(errors, []);
  assert.deepEqual(mutations.filter(item => item.path.endsWith("/regions")).map(item =>
    Object.fromEntries(Object.keys(crop).map(key => [key, item.body[key]]))), [crop, crop]);
  await writeFile(resolve(output, "buildings-results.json"), JSON.stringify({
    renderer: assembled.renderer, initialDrawCalls: assembled.drawCalls, floors: assembled.groups.map(item => item.name),
    tallestCameraFit: true, legacyAndUserViews: true, pixelCrop: crop,
    intentionalWrites: mutations.map(({ path, method }) => ({ path, method })),
    unintendedWrites: 0, browserErrors: errors,
  }, null, 2) + "\n");
}
