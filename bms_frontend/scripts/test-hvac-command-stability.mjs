// Run after npm run build: node scripts/test-hvac-command-stability.mjs
// Real components and production CSS; all authentication/API boundaries are fixtures.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
const id = "5172fff5-4857-11f1-98be-9ae775ca2678";
const bundle = await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import Panel from "./src/components/Hvac/HvacCommandPanel";
      window.demo = { edgeControllerId: "${id}", edgeKey: "key", epoch: 1,
        mode: "DEMO", gateState: "OPEN", activationId: "${id}" };
      window.commandCalls = 0;
      createRoot(document.getElementById("root")).render(
        <Panel tenantId="t" siteId="s" edgeControllerId="${id}"
          selectedHvac={{ hvacId: "${id}", externalDeviceId: "device",
            protocol: "SIMULATOR", unitName: "Demo HVAC", setpoint: 22 }} />);
    `,
  },
  bundle: true,
  write: false,
  format: "iife",
  jsx: "automatic",
  alias: { "@": `${root}src` },
  define: { "import.meta.env.PROD": "false", "process.env.NODE_ENV": '"development"' },
  plugins: [{
    name: "api-fixtures",
    setup(builder) {
      builder.onResolve({ filter: /^(?:@\/api\/bms|.*\/keycloak|\.\/http)$/ },
        args => ({ path: args.path, namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({
        loader: "js",
        contents: args.path.includes("keycloak")
          ? `export const keycloak = { authenticated: true, hasRealmRole: () => true };
             export const onSessionLoss = () => () => {};`
          : args.path.includes("bms")
            ? `export const BmsApi = { getCurrentUser: async () => ({ roles: ["ROOT_ADMIN"] }),
                listHvacCommands: async () => [],
                createHvacCommand: async () => { window.commandCalls++; throw Error("Unexpected command"); } };`
            : `export const api = async (path) => {
                if (!path.endsWith("/state")) { window.commandCalls++; throw Error("Unexpected command"); }
                if (window.hold) return new Promise(resolve => { window.finish = () => resolve(window.demo); });
                return window.demo;
              };`,
      }));
    },
  }],
});
const assets = `${root}dist/assets/`;
const stylesheet = readdirSync(assets).find(name => /^index-.*\.css$/.test(name));
assert.ok(stylesheet, "Run npm run build before this regression test");
const css = readFileSync(assets + stylesheet, "utf8");
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1280, 768, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    await page.clock.install();
    await page.setContent(`<style>${css}</style><main style="padding:16px"><div id="root"></div></main>`);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const labels = ["Turn On", "Turn Off", "Send"];
    const buttons = labels.map(name => page.getByRole("button", { name, exact: true }));
    await buttons[0].waitFor();
    const ready = () => page.waitForFunction(() => ![...document.querySelectorAll("button")]
      .find(button => button.textContent === "Turn On")?.disabled);
    await ready();
    const input = page.getByRole("spinbutton", { name: "Command setpoint" });
    await input.fill("25");
    await input.focus();
    const styles = () => Promise.all(buttons.map(button => button.evaluate(element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return { opacity: style.opacity, color: style.color, background: style.backgroundColor,
        border: style.borderColor, transform: style.transform, transition: style.transitionProperty,
        x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    })));
    const before = await styles();
    assert.ok(before.every(style => style.opacity === "0.75"));
    for (let cycle = 0; cycle < 2; cycle++) {
      await page.evaluate(() => { window.hold = true; });
      await page.clock.runFor(15_000);
      for (const button of buttons) {
        assert.equal(await button.isDisabled(), true, "Pending verification must disable native buttons");
        await button.evaluate(element => element.click());
      }
      assert.equal(await page.evaluate(() => window.commandCalls), 0);
      assert.deepEqual(await styles(), before, `Pending styles changed at ${width}px`);
      await page.evaluate(() => { window.hold = false; window.finish(); });
      await ready();
      assert.deepEqual(await styles(), before, `Verified styles changed at ${width}px`);
      assert.equal(await input.inputValue(), "25");
      assert.equal(await input.evaluate(element => document.activeElement === element), true);
    }
    await page.evaluate(() => { window.hold = true; });
    await page.getByRole("button", { name: "Refresh DEMO state" }).click();
    await page.getByRole("status", { name: "Verification in progress. Commands are disabled." }).waitFor();
    assert.ok((await styles()).every(style => style.opacity === "0.5"), "Manual verification must look disabled");
    await page.evaluate(() => { window.hold = false; window.demo.gateState = "CLOSED"; window.finish(); });
    await page.getByRole("status", { name: "DEMO gate is closed. Commands are disabled." }).waitFor();
    assert.ok((await styles()).every(style => style.opacity === "0.5"), "Closed gates must look disabled");
    for (const button of buttons) assert.equal(await button.isDisabled(), true);
    console.log(`PASS ${width}px: two polling cycles, computed styles, disabled clicks, drafts/focus, manual and closed states`);
    await page.close();
  }
} finally {
  await browser.close();
}
