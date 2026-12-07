#!/usr/bin/env node
/* Runs the real assets/index.html in a DOM (jsdom), with live exchange data,
 * and asserts the rendered UI contains a coherent result. */
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("/home/user/node_modules/jsdom");

const ROOT = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "assets/index.html"), "utf8");

(async () => {
  const dom = new JSDOM(html, {
    url: "file:///android_asset/index.html",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const { window } = dom;
  window.fetch = fetch;
  window.AbortController = AbortController;
  window.console = console;

  const errs = [];
  window.addEventListener("error", e => errs.push(String(e.error || e.message)));

  // inject the two engine scripts exactly as the APK does
  for (const f of ["engine.js", "feed.js"]) {
    window.eval(fs.readFileSync(path.join(ROOT, "assets", f), "utf8"));
  }
  // inline UI script (jsdom does not execute inline scripts in this mode)
  const inline = html.match(/<script>([\s\S]*?)<\/script>/g).pop()
    .replace(/^<script>/, "").replace(/<\/script>$/, "");
  window.eval(inline);
  // boot
  window.eval(`
    window.dispatchEvent(new window.Event("load"));
  `);

  // wait for the async analysis (max 40s)
  const t0 = Date.now();
  while (Date.now() - t0 < 40000) {
    const txt = window.document.getElementById("confNum").textContent;
    if (txt && txt !== "—") break;
    await new Promise(r => setTimeout(r, 500));
  }

  const d = window.document;
  const get = id => d.getElementById(id);
  const out = {
    errors: errs,
    sourceBadge: get("srcBadge").textContent,
    price: get("price").textContent.trim(),
    chips: [...d.querySelectorAll("#chips .chip")].map(c => c.textContent.replace(/\s+/g, " ").trim()),
    confidence: get("confNum").textContent,
    confMeta: get("confMeta").textContent.replace(/\s+/g, " ").trim(),
    verdict: get("verdict").textContent.replace(/\s+/g, " ").trim().slice(0, 260),
    agents: d.querySelectorAll("#agents .agent").length,
    agentNames: [...d.querySelectorAll("#agents .aname")].map(x => x.textContent.replace(/\s+/g, " ").trim()),
    nextRun: get("nextrun").textContent.trim(),
    srcList: get("srclist").textContent.replace(/\s+/g, " ").trim()
  };
  console.log(JSON.stringify(out, null, 2));
  const ok = errs.length === 0 && out.agents === 6 && out.confidence !== "—" &&
    out.price !== "—" && out.chips.length === 3;
  console.log(ok ? "\nDOM_RENDER_OK" : "\nDOM_RENDER_FAIL");
  process.exit(ok ? 0 : 1);
})();
