"use strict";
/** Functional read-only test of the locally served GitHub Pages static storefront. */
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const SITE_URL = "http://127.0.0.1:4173/";
const CART_KEY = "blackthorn_quote_cart";
const ORIGIN = new URL(SITE_URL).origin;
const CSP = "default-src 'self'; script-src 'self'; script-src-attr 'none'; style-src 'self'; style-src-attr 'none'; img-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; media-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'self'";

async function visit(context) {
  const violations = [];
  await context.exposeBinding("__recordLocalCsp", (_source, directive) => violations.push(directive));
  await context.addInitScript(() => document.addEventListener("securitypolicyviolation", e => window.__recordLocalCsp(e.effectiveDirective)));
  await context.route("**/*", async route => {
    const request = route.request();
    if (new URL(request.url()).origin !== ORIGIN || !["GET", "HEAD"].includes(request.method())) return route.abort();
    if (request.resourceType() !== "document") return route.continue();
    const response = await route.fetch({ maxRedirects: 0 });
    return route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": CSP } });
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  const response = await page.goto(SITE_URL, { waitUntil: "load", timeout: 20000 });
  assert.equal(response.status(), 200);
  assert.equal(await page.locator("[style], [onclick], [onerror], script:not([src])").count(), 0);
  return { page, errors, violations };
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    // Normal cart lifecycle: add, increment, persistence, decrement, remove.
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const { page, errors, violations } = await visit(context);
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "load" });
    assert.equal(await page.locator("[data-cart-count]").innerText(), "0");
    assert.equal(await page.locator("[data-cart-total]").innerText(), "$0");
    assert.equal(await page.locator(".plant-card").count(), 6);

    await page.locator(".plant-card[data-sku='queen-node'] [data-add-to-cart]").click();
    assert.equal(await page.locator("[data-cart-count]").innerText(), "1");
    assert.equal(await page.locator("[data-cart-total]").innerText(), "$38");
    assert.equal(await page.locator("[data-cart-panel]").getAttribute("aria-hidden"), "false");
    assert.equal(await page.locator("[data-cart-panel]").getAttribute("aria-modal"), "true");
    assert.equal(await page.locator("[data-cart-panel]").evaluate(el => el.inert), false);
    await page.waitForFunction(() => document.activeElement?.matches("[data-cart-close]"), null, { timeout: 3000 });
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.locator("[data-cart-contact]").evaluate(el => document.activeElement === el), true);
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("[data-cart-close]").evaluate(el => document.activeElement === el), true);
    await page.locator("[data-cart-close]").click();
    assert.equal(await page.locator("[data-cart-panel]").evaluate(el => el.inert), true);
    assert.equal(await page.locator(".plant-card[data-sku='queen-node'] [data-add-to-cart]").evaluate(el => document.activeElement === el), true);
    await page.locator(".plant-card[data-sku='queen-node'] [data-add-to-cart]").click();
    assert.equal(await page.locator("[data-cart-total]").innerText(), "$76");

    await page.reload({ waitUntil: "load" });
    assert.equal(await page.locator("[data-cart-count]").innerText(), "2");
    assert.equal(await page.locator("[data-cart-total]").innerText(), "$76");
    await page.locator("[data-cart-open]").click();
    await page.locator("[data-remove-item='queen-node']").click();
    assert.equal(await page.locator("[data-cart-count]").innerText(), "1");
    await page.locator("[data-remove-item='queen-node']").click();
    assert.equal(await page.locator("[data-cart-count]").innerText(), "0");
    assert.equal(await page.locator("[data-cart-close]").evaluate(el => document.activeElement === el), true);
    assert.equal(await page.locator("[data-cart-total]").innerText(), "$0");
    assert.match(await page.locator("[data-cart-items]").innerText(), /No plants selected/);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("[data-cart-panel]").getAttribute("aria-hidden"), "true");
    assert.equal(await page.locator("[data-cart-open]").evaluate(el => document.activeElement === el), true);

    await page.locator('[data-filter="node"]').click();
    assert.equal(await page.locator(".plant-card:visible").count(), 1);
    await page.locator('[data-filter="all"]').click();
    assert.equal(await page.locator(".plant-card:visible").count(), 6);
    assert.deepEqual(errors, []);
    assert.deepEqual(violations, []);
    await context.close();
    console.log("PASS: cart quantities, totals, reload, removal, Escape and stage filters");

    // Corrupted storage must not crash site initialization.
    const broken = await browser.newContext();
    await broken.addInitScript(key => localStorage.setItem(key, "this is not json"), CART_KEY);
    const corrupt = await visit(broken);
    assert.deepEqual(corrupt.errors, []);
    assert.equal(await corrupt.page.locator("[data-cart-count]").innerText(), "0");
    await corrupt.page.locator(".plant-card[data-sku='queen-node'] [data-add-to-cart]").click();
    assert.equal(await corrupt.page.locator("[data-cart-count]").innerText(), "1");
    assert.deepEqual(corrupt.violations, []);
    await broken.close();
    console.log("PASS: corrupted JSON recovery");

    // Saved prices and titles must never override canonical inventory data.
    const tampered = await browser.newContext();
    await tampered.addInitScript(key => localStorage.setItem(key,
      JSON.stringify([["queen-node", { sku:"queen-node", title:"<img src=x onerror=alert(1)>", price:-999, quantity:2 }]])), CART_KEY);
    const restored = await visit(tampered);
    assert.deepEqual(restored.errors, []);
    assert.equal(await restored.page.locator("[data-cart-count]").innerText(), "2");
    assert.equal(await restored.page.locator("[data-cart-total]").innerText(), "$76");
    await restored.page.locator("[data-cart-open]").click();
    assert.match(await restored.page.locator("[data-cart-items]").innerText(), /Queen Chloe Node Cutting/);
    assert.equal(await restored.page.locator("[data-cart-items] img").count(), 0);
    assert.deepEqual(restored.violations, []);
    await tampered.close();
    console.log("PASS: stored cart prices and labels normalized to published inventory");

    // Privacy/security settings may block storage; in-memory shopping must still work.
    const restricted = await browser.newContext();
    await restricted.addInitScript(() => {
      Storage.prototype.getItem = () => { throw new Error("storage blocked"); };
      Storage.prototype.setItem = () => { throw new Error("storage blocked"); };
    });
    const limited = await visit(restricted);
    assert.deepEqual(limited.errors, []);
    await limited.page.locator(".plant-card[data-sku='queen-node'] [data-add-to-cart]").click();
    assert.equal(await limited.page.locator("[data-cart-count]").innerText(), "1");
    assert.deepEqual(limited.violations, []);
    await restricted.close();
    console.log("PASS: storage-unavailable in-memory cart");

    // Threat-oriented rendering test: treat future inventory-sourced titles as
    // plain text even if malformed or malicious catalog data reaches the DOM.
    const hostile = await browser.newContext();
    const test = await visit(hostile);
    const injection = '<img src=x onerror="window.__injected=true">';
    await test.page.locator(".plant-card[data-sku='queen-node']").evaluate((el, title) => {
      el.dataset.title = title;
    }, injection);
    await test.page.locator(".plant-card[data-sku='queen-node'] [data-add-to-cart]").click();
    assert.equal(await test.page.locator("[data-cart-items] img").count(), 0);
    assert.ok((await test.page.locator("[data-cart-items]").innerText()).includes(injection));
    assert.equal(await test.page.evaluate(() => Boolean(window.__injected)), false);
    assert.deepEqual(test.errors, []);
    assert.deepEqual(test.violations, []);
    await hostile.close();
    console.log("PASS: catalog titles display as text, never dynamic HTML");

    // Fail safely for a malformed catalog price rather than displaying NaN.
    const badPrice = await browser.newContext();
    const bad = await visit(badPrice);
    await bad.page.locator(".plant-card[data-sku='queen-node']").evaluate(el => {
      el.dataset.price = "not-a-number";
    });
    await bad.page.locator(".plant-card[data-sku='queen-node'] [data-add-to-cart]").click();
    assert.equal(await bad.page.locator("[data-cart-count]").innerText(), "0");
    assert.deepEqual(bad.errors, []);
    assert.deepEqual(bad.violations, []);
    await badPrice.close();
    console.log("PASS: rejects malformed catalog price");

    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const wide = await visit(desktop);
    await wide.page.locator('[data-filter="node"]').click();
    assert.equal(await wide.page.locator(".plant-card:visible").count(), 1);
    await wide.page.locator(".plant-card[data-sku='queen-node'] [data-add-to-cart]").click();
    assert.equal(await wide.page.locator("[data-cart-total]").innerText(), "$38");
    await wide.page.keyboard.press("Escape");
    assert.equal(await wide.page.locator("[data-cart-panel]").getAttribute("aria-hidden"), "true");
    assert.deepEqual(wide.violations, []);
    assert.deepEqual(wide.errors, []);
    await desktop.close();
    console.log("PASS: desktop strict-CSP cart and filters");
    console.log("All static Tropical Plants functional browser smoke checks passed under strict localhost CSP. No inquiry submitted or external requests made.");
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
