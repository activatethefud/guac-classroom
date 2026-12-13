#!/usr/bin/env node
// Screenshot a page with headless Chromium, and report what it says — the way
// the UI in this repo is checked without a desktop.
//
//   node scripts/shot.mjs URL OUT.png [WAIT_MS] [WIDTH]
//
// Prints the page's first line of text and any console errors; exits 0 when the
// screenshot was written (the caller decides whether the page looks right).
// Needs `chromium` on PATH (NixOS: nix shell nixpkgs#chromium) and Node 20+.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const [url, out, wait = "12000", width = "1400"] = process.argv.slice(2);
if (!url || !out) {
	console.error("usage: node scripts/shot.mjs URL OUT.png [WAIT_MS] [WIDTH]");
	process.exit(2);
}
const port = 9300 + Math.floor(Math.random() * 400);
const prof = `/tmp/shot-${process.pid}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn("chromium", [
	"--headless=new", `--remote-debugging-port=${port}`, "--no-sandbox", "--no-first-run",
	"--disable-dev-shm-usage", `--user-data-dir=${prof}`, "--mute-audio",
	`--window-size=${width},900`, "about:blank",
], { stdio: "ignore" });

const j = async (p, init) => (await fetch(`http://127.0.0.1:${port}${p}`, init)).json();
for (let i = 0; i < 100; i++) {
	try { await j("/json/version"); break; } catch { await sleep(200); }
}
const page = await j(`/json/new?${url}`, { method: "PUT" });
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));

let id = 0;
const pending = new Map();
const errors = [];
ws.onmessage = (e) => {
	const m = JSON.parse(e.data);
	if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); return; }
	if (m.method === "Runtime.exceptionThrown")
		errors.push((m.params.exceptionDetails.exception?.description ?? "").split("\n")[0]);
	if (m.method === "Log.entryAdded" && m.params.entry.level === "error")
		errors.push(m.params.entry.text.slice(0, 160));
};
const send = (method, params = {}) =>
	new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });

await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: Number(width), height: 900, deviceScaleFactor: 1, mobile: false });
await sleep(Number(wait));

const text = await send("Runtime.evaluate", { expression: "document.body.innerText", returnByValue: true });
const shot = await send("Page.captureScreenshot", { format: "png" });
if (!shot?.data) { console.error("no screenshot"); chrome.kill("SIGKILL"); process.exit(1); }
writeFileSync(out, Buffer.from(shot.data, "base64"));
console.log("text:  " + String(text?.result?.value ?? "").replace(/\s+/g, " ").slice(0, 180));
console.log("errors: " + (errors.length ? JSON.stringify(errors.slice(0, 4)) : "none"));
console.log("wrote: " + out);
chrome.kill("SIGKILL");
process.exit(0);
