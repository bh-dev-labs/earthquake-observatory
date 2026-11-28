import { chromium } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "observatory-workspace-"));
const executable = path.join(
  root,
  process.platform === "win32" ? "observatory.exe" : "observatory",
);
execFileSync("go", ["build", "-o", executable, "./cmd/observatory"]);
const server = spawn(executable, [
  "-demo",
  "-no-browser",
  "-addr",
  "127.0.0.1:0",
  "-data-dir",
  path.join(root, "data"),
]);
const exited = new Promise((resolve) => server.once("exit", resolve));
let browser;
let page;
const checks = [];
const errors = [];
try {
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Server did not start")),
      30000,
    );
    server.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.once("exit", (code) => {
      clearTimeout(timer);
      reject(Error(`Server exited early: ${code}`));
    });
    let output = "";
    server.stderr.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/url=(http:\/\/127\.0\.0\.1:\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1050 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  const demo = JSON.parse(
    await fs.readFile("web/public/data/demo.geojson", "utf8"),
  );
  const envelope = {
    id: "browser-fixture",
    query: "Mock February query",
    fetched: new Date().toISOString(),
    complete: true,
    stale: false,
    data: demo,
  };
  await context.route("**/api/detail/**", (route) =>
    route.fulfill({
      json: {
        type: "Feature",
        id: new URL(route.request().url()).pathname.split("/").pop(),
        properties: {
          products: {
            origin: [
              {
                preferredWeight: 1,
                properties: {
                  "horizontal-error": "1.25",
                  "vertical-error": "2.5",
                },
              },
            ],
          },
        },
      },
    }),
  );
  await context.route("**/api/recent?*", (route) =>
    route.fulfill({ json: envelope }),
  );
  await context.route("**/api/history?*", (route) =>
    route.fulfill({ json: envelope }),
  );
  const count = (amount) =>
    page.getByText(`${amount} earthquakes`, { exact: true }).waitFor();
  const upload = async (data) =>
    page.locator("input[type=file]").setInputFiles({
      name: "snapshot.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)),
    });
  await page.goto(base);
  await count(618);

  const badView = {
    mode: "demo",
    filters: {
      text: "",
      region: { name: "invalid", west: 1e20, east: 1e20, south: 0, north: 1 },
    },
  };
  await page.goto(
    base + "?view=" + encodeURIComponent(JSON.stringify(badView)),
  );
  await count(618);
  await page
    .getByText("The shared view was invalid; showing defaults.", {
      exact: false,
    })
    .waitFor();
  checks.push("Out-of-range shared coordinates rejected without hanging");

  const invalid = structuredClone(demo.features[0]);
  invalid.properties.mag = "invalid";
  await upload({ type: "FeatureCollection", features: [invalid] });
  await page
    .getByRole("alert")
    .filter({ hasText: "Invalid snapshot" })
    .waitFor();
  await count(618);
  checks.push(
    "Malformed snapshot preserves previous dataset without renderer errors",
  );
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await upload({ ...demo, features: demo.features.slice(0, 2) });
  await count(2);
  assert.equal(
    await page.locator(".pagination span").innerText(),
    "Page 1 of 1",
  );
  assert.equal(await page.locator(".events tbody tr").count(), 2);
  checks.push("Shrinking snapshot clamps table pagination");

  let release, started, finished;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const intercepted = new Promise((resolve) => {
    started = resolve;
  });
  const completed = new Promise((resolve) => {
    finished = resolve;
  });
  const delayed = async (route) => {
    started();
    await gate;
    await route.fulfill({ json: envelope }).catch(() => {});
    finished();
  };
  await page.route("**/api/recent?*", delayed);
  await page.getByLabel("Period").selectOption("day");
  await intercepted;
  await upload({ ...demo, features: demo.features.slice(0, 3) });
  await count(3);
  release();
  await completed;
  await count(3);
  await page.unroute("**/api/recent?*", delayed);
  checks.push("Pending retrieval cannot overwrite an imported snapshot");

  const historyRequests = [];
  const history = async (route) => {
    const query = new URL(route.request().url()).searchParams;
    historyRequests.push({
      start: query.get("start"),
      end: query.get("end"),
      min: query.get("min"),
    });
    if (historyRequests.length === 1)
      return route.fulfill({
        status: 502,
        json: { error: "Injected historical failure" },
      });
    return route.fulfill({ json: envelope });
  };
  await page.route("**/api/history?*", history);
  await page.getByLabel("Period").selectOption("history");
  await page
    .getByRole("button", { name: "Retrieve history", exact: true })
    .click();
  await page
    .getByRole("alert")
    .filter({ hasText: "Injected historical failure" })
    .waitFor();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await count(618);
  assert.deepEqual(historyRequests[0], historyRequests[1]);
  checks.push("Historical retry repeats original interval and magnitude");
  await page.locator("input[type=date]").first().fill("2023-03-01");
  await page.locator("input[type=date]").nth(1).fill("2023-03-05");
  await page
    .getByRole("button", { name: "Copy view link", exact: true })
    .click();
  await page.getByText("View link copied.", { exact: false }).waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  const view = JSON.parse(new URL(link).searchParams.get("view"));
  assert.equal(view.query.start, "2023-02-06T00:00:00.000Z");
  checks.push(
    "Shared history retains committed query despite unsubmitted edits",
  );

  assert.equal(
    await page.getByRole("region", { name: "Saved investigations" }).count(),
    0,
  );
  checks.push("Saved investigations panel removed");

  await page.locator(".events .event-link").first().click();
  await page.getByText("Source uncertainty & quality", { exact: true }).click();
  await page
    .locator(".uncertainty")
    .getByText("1.25 km", { exact: false })
    .waitFor();
  await page
    .getByRole("button", { name: "Close event details", exact: true })
    .click();
  checks.push("Current source uncertainty displayed with provenance");
  await page
    .getByRole("button", { name: "Show depth section", exact: true })
    .click();
  await page.getByLabel("Start longitude", { exact: true }).fill("-130");
  await page.getByLabel("Start latitude", { exact: true }).fill("30");
  await page.getByLabel("End longitude", { exact: true }).fill("-110");
  await page.getByLabel("End latitude", { exact: true }).fill("45");
  await page.getByLabel("Corridor width (km)", { exact: true }).fill("200");
  await page
    .getByRole("button", { name: "Apply transect", exact: true })
    .click();
  await page
    .locator(".depth-section")
    .getByText("-130, 30 to -110, 45", { exact: false })
    .waitFor();
  assert.equal(
    await page.getByLabel("Start longitude", { exact: true }).inputValue(),
    "-130",
  );
  checks.push("Custom transect updates map/chart");

  const canvasHash = async () =>
    page.locator("canvas").evaluate((canvas) => {
      const pixels = canvas
        .getContext("2d")
        .getImageData(0, 0, canvas.width, canvas.height).data;
      let hash = 0;
      const colors = new Set();
      for (let index = 0; index < pixels.length; index += 256) {
        hash = (hash * 31 + pixels[index]) | 0;
        colors.add(
          `${pixels[index]},${pixels[index + 1]},${pixels[index + 2]}`,
        );
      }
      return { hash, colors: colors.size };
    });
  assert.ok((await canvasHash()).colors > 5);
  const initial = await canvasHash();
  await page
    .getByRole("button", {
      name: /Auto-rotate: off|Resume rotation/,
      exact: true,
    })
    .click();
  await page.waitForFunction((initialHash) => {
    const canvas = document.querySelector("canvas");
    const pixels = canvas
      .getContext("2d")
      .getImageData(0, 0, canvas.width, canvas.height).data;
    let hash = 0;
    for (let index = 0; index < pixels.length; index += 256)
      hash = (hash * 31 + pixels[index]) | 0;
    return hash !== initialHash;
  }, initial.hash);
  await page
    .getByRole("button", { name: "Auto-rotate: on", exact: true })
    .click();
  await page.getByRole("button", { name: "Reset view", exact: true }).click();
  await page.locator("canvas").evaluate((canvas) => {
    const context = canvas.getContext("2d");
    const clear = context.clearRect.bind(context);
    const draw = context.drawImage.bind(context);
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      this.canvas.labelText = text;
      return fill.call(this, text, ...args);
    };
    canvas.drawnLabels = [];
    canvas.labelFrames = [];
    context.clearRect = (...args) => {
      canvas.drawnLabels = [];
      clear(...args);
    };
    context.drawImage = (sprite, x, y, ...args) => {
      if (sprite.labelText) {
        canvas.drawnLabels.push(sprite.labelText);
        if (sprite.labelText === "Australia")
          canvas.labelFrames.push({ sprite, x, y });
      }
      draw(sprite, x, y, ...args);
    };
  });
  const countries = page.getByRole("checkbox", {
    name: "Country names",
    exact: true,
  });
  const plates = page.getByRole("checkbox", {
    name: "Plate boundaries",
    exact: true,
  });
  assert.equal(await plates.isChecked(), false);
  await countries.check();
  await page.waitForFunction(() =>
    document.querySelector("canvas").drawnLabels.includes("Australia"),
  );
  assert.equal(await plates.isChecked(), false);
  assert.equal(
    await page
      .locator("canvas")
      .evaluate((canvas) => canvas.drawnLabels.includes("Canada")),
    false,
  );
  await page
    .getByRole("button", { name: "Auto-rotate: off", exact: true })
    .click();
  await page.waitForFunction(
    () => document.querySelector("canvas").labelFrames.length >= 30,
  );
  await page
    .getByRole("button", { name: "Auto-rotate: on", exact: true })
    .click();
  const motion = await page.locator("canvas").evaluate((canvas) => {
    const frames = canvas.labelFrames;
    return {
      sprites: new Set(frames.map((f) => f.sprite)).size,
      fractional: frames.some((f) => Math.abs(f.x - Math.round(f.x)) > 0.01),
      moved: Math.abs(frames.at(-1).x - frames[0].x) > 0.1,
    };
  });
  assert.equal(motion.sprites, 1, "rotation must reuse the same glyph raster");
  assert.ok(
    motion.fractional && motion.moved,
    "names move at fractional pixel positions",
  );
  checks.push(
    "Country text reuses its raster across 30 rotating frames with fractional movement",
  );
  await countries.uncheck();
  await page.waitForFunction(
    () => !document.querySelector("canvas").drawnLabels.includes("Australia"),
  );
  await countries.check();
  await page.getByRole("button", { name: "2D map", exact: true }).click();
  await page.waitForFunction(() =>
    document.querySelector("canvas").drawnLabels.includes("Canada"),
  );
  await plates.check();
  assert.equal(await countries.isChecked(), true);
  await plates.uncheck();
  await page.getByRole("button", { name: "3D globe", exact: true }).click();
  await page
    .getByRole("button", { name: "Copy view link", exact: true })
    .click();
  await page.waitForFunction(
    async () =>
      JSON.parse(
        new URL(await navigator.clipboard.readText()).searchParams.get("view"),
      ).countries === true,
  );
  const countryLink = await page.evaluate(() => navigator.clipboard.readText());
  await page.goto(countryLink);
  await count(618);
  assert.equal(await countries.isChecked(), true);
  assert.equal(await plates.isChecked(), false);
  checks.push(
    "Country names render independently of plates on globe and flat map, toggle off, hide the far hemisphere, and survive shared links",
  );
  const screenshots = [];
  for (const [name, width, height] of [
    ["desktop", 1440, 1050],
    ["desktop-short", 1440, 650],
    ["windows-laptop", 1366, 768],
    ["windows-scaled", 1093, 614],
    ["windows-small", 912, 513],
    ["mobile", 390, 844],
    ["mobile-narrow", 320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(() => {
      const canvas = document.querySelector("canvas");
      const width = canvas.parentElement.clientWidth;
      const expected = Math.round(
        Math.min(640, innerHeight * 0.55, Math.max(240, width * 0.7)),
      );
      return Math.abs(canvas.getBoundingClientRect().height - expected) <= 1;
    });
    await page.locator("canvas").scrollIntoViewIfNeeded();
    assert.ok((await canvasHash()).colors > 5);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      `${name} horizontal overflow`,
    );
    const report = await new AxeBuilder({ page }).analyze();
    assert.deepEqual(
      report.violations.map((value) => ({
        id: value.id,
        impact: value.impact,
      })),
      [],
      `${name} accessibility violations`,
    );
    const target = path.join(root, `${name}.png`);
    await page.screenshot({ path: target, fullPage: true });
    screenshots.push(target);
  }
  checks.push(
    "Desktop, Windows-scaled, and mobile layouts resize without horizontal overflow; nonblank animated canvas and zero axe violations",
  );
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks, errors, screenshots }, null, 2));
} catch (reason) {
  if (page) {
    console.error(
      JSON.stringify(
        {
          errors,
          alerts: await page.getByRole("alert").allTextContents(),
          transect: await page
            .locator(".transect-editor input")
            .evaluateAll((inputs) =>
              inputs.map((input) => ({
                label: input.parentElement.textContent,
                value: input.value,
                valid: input.validity.valid,
              })),
            ),
        },
        null,
        2,
      ),
    );
    await page.screenshot({
      path: path.join(root, "failure.png"),
      fullPage: true,
    });
    console.error("Failure screenshot:", path.join(root, "failure.png"));
  }
  throw reason;
} finally {
  await browser?.close();
  server.kill("SIGINT");
  await exited;
}
