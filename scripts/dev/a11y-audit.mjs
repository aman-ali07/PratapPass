#!/usr/bin/env node
// UX S-17(a): axe-core sweep over the surfaces this workstream touched.
// Drives headless Chrome over CDP against a running build, injects the locally
// installed axe-core, and reports violations for WCAG 2.0/2.1/2.2 A+AA.
//
// Usage: node scripts/dev/a11y-audit.mjs [baseUrl]
// Exit code 0 = no serious/critical violations; 1 otherwise.

import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";

const BASE_URL = process.argv[2] ?? "http://localhost:3000";
const PORT = 9225;
const PASSWORD = "DemoPassw0rd!";
const AXE_SOURCE = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8");

function env(name) {
  const line = readFileSync(new URL("../../.env.local", import.meta.url), "utf8")
    .split("\n")
    .find((entry) => entry.startsWith(`${name}=`));
  if (!line) throw new Error(`${name} missing from .env.local`);
  return line.slice(name.length + 1).replace(/^["']|["']$/g, "").trim();
}

async function signIn(email) {
  const response = await fetch(`${env("NEXT_PUBLIC_SUPABASE_URL")}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: env("NEXT_PUBLIC_SUPABASE_ANON_KEY"), "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!response.ok) throw new Error(`sign-in failed for ${email}: ${response.status}`);
  const session = await response.json();
  return `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
}

const chrome = spawn(
  "/usr/bin/google-chrome",
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    `--remote-debugging-port=${PORT}`,
    "--user-data-dir=/tmp/opencode/chrome-a11y",
    "about:blank",
  ],
  { stdio: "ignore" },
);

async function waitForChrome() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Chrome did not expose CDP in time");
}

await waitForChrome();
const target = await (
  await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })
).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

let nextId = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (!message.id || !pending.has(message.id)) return;
  const { resolve, reject } = pending.get(message.id);
  pending.delete(message.id);
  if (message.error) reject(new Error(JSON.stringify(message.error)));
  else resolve(message.result);
};

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? "evaluation failed");
  return result.result.value;
}

let injected = false;

async function setSession(cookie) {
  await send("Network.setCookie", {
    name: "sb-127-auth-token",
    value: cookie,
    url: BASE_URL,
    path: "/",
    httpOnly: false,
    secure: false,
  });
  // A fresh document per identity keeps Next's server components from reusing
  // a previous user's render and re-arms the axe injection.
  injected = false;
  await send("Page.navigate", { url: `${BASE_URL}/login` });
  await delay(1200);
}

async function goto(path) {
  await send("Page.navigate", { url: `${BASE_URL}${path}` });
  await delay(1800);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureAxe() {
  if (injected) return;
  await send("Page.addScriptToEvaluateOnNewDocument", { source: AXE_SOURCE });
  // Apply to the already-loaded document too.
  await evaluate(AXE_SOURCE + "\n;true");
  injected = true;
}

async function audit(label) {
  await ensureAxe();
  const result = await evaluate(`axe.run(document, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    resultTypes: ["violations"],
  }).then((r) => r.violations.map((v) => ({
    id: v.id, impact: v.impact, help: v.help,
    nodes: v.nodes.slice(0, 3).map((n) => n.target.join(" ")),
  })))`);
  const blocking = result.filter((v) => v.impact === "serious" || v.impact === "critical");
  const status = blocking.length === 0 ? "PASS" : "FAIL";
  console.log(`\n[${status}] ${label} (${result.length} rule violation${result.length === 1 ? "" : "s"})`);
  for (const violation of result) {
    console.log(`  - ${violation.id} (${violation.impact}): ${violation.help}`);
    for (const node of violation.nodes) console.log(`      ${node}`);
  }
  return blocking.length;
}

async function firstLink(pattern) {
  return evaluate(`(() => {
    const link = [...document.querySelectorAll("a[href]")]
      .find((a) => new RegExp(${JSON.stringify(pattern)}).test(a.getAttribute("href")));
    return link ? link.getAttribute("href") : null;
  })()`);
}

/**
 * WCAG 2.2 AA sets a 24 px floor; this project's house rule is 44 px for
 * anything that is a control. Inline links inside prose are excluded — shrinking
 * them to a 44 px box would break the sentences they sit in — and so are
 * checkboxes/radios, whose label is the real hit area.
 */
async function touchTargets(label) {
  // The 44 px floor is a phone rule. Re-layout at 375 px first so `max-sm:`
  // utilities apply; measuring the desktop density would report false failures.
  await send("Emulation.setDeviceMetricsOverride", {
    width: 375,
    height: 812,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await delay(300);
  const small = await evaluate(`(() => {
    const selector = 'button, [role="button"], select, textarea, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), a[href]';
    return [...document.querySelectorAll(selector)]
      .filter((node) => {
        if (node.closest("[aria-hidden='true'], .sr-only")) return false;
        if (node.tagName === "A" && node.closest("p, li, label, td")) return false;
        const box = node.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return false;
        if (getComputedStyle(node).visibility === "hidden") return false;
        return box.height < 44 || box.width < 44;
      })
      .map((node) => {
        const box = node.getBoundingClientRect();
        const text = (node.getAttribute("aria-label") || node.textContent || "").trim().slice(0, 40);
        return \`\${node.tagName.toLowerCase()} "\${text}" \${Math.round(box.width)}x\${Math.round(box.height)}\`;
      })
      .slice(0, 6);
  })()`);
  const overflow = await evaluate(
    "document.documentElement.scrollWidth > window.innerWidth + 1",
  );
  await send("Emulation.clearDeviceMetricsOverride");
  await delay(200);
  const problems = [];
  if (small.length > 0) {
    problems.push(`${small.length} control(s) under 44 px`);
    for (const entry of small) problems.push(`  - ${entry}`);
  }
  if (overflow) problems.push("horizontal overflow at 375 px");
  if (problems.length === 0) {
    console.log(`\n[PASS] ${label} — 44 px targets, no horizontal overflow at 375 px`);
    return 0;
  }
  console.log(`\n[FAIL] ${label}`);
  for (const entry of problems) console.log(`  - ${entry}`);
  return 1;
}
await send("Page.enable");
await send("Runtime.enable");
await send("Network.enable");

let failures = 0;

console.log("Axe sweep — WCAG 2.0/2.1/2.2 A+AA");

// Public surfaces -----------------------------------------------------------
await goto("/login");
failures += await audit("Sign-in");

// Student ------------------------------------------------------------------
await setSession(await signIn("aarav.demo@pratappass.test"));
for (const [path, label] of [
  ["/student", "Student dashboard"],
  ["/student/apply", "Apply form"],
  ["/student/requests", "Student applications"],
  ["/student/notifications", "Notifications"],
  ["/student/passes", "Student passes"],
]) {
  await goto(path);
  failures += await audit(label);
  failures += await touchTargets(label);
}

await goto("/student/requests");
const applicationHref = await firstLink("^/student/requests/[0-9a-f-]{36}$");
if (applicationHref) {
  await goto(applicationHref);
  failures += await audit("Request detail (student)");
  failures += await touchTargets("Request detail (student)");
} else {
  console.log("\n[SKIP] Request detail (student) — no application link found");
}

await goto("/student/passes");
const passHref = await firstLink("^/student/passes/[0-9a-f-]{36}$");
if (passHref) {
  await goto(passHref);
  failures += await audit("Pass detail (student)");
  failures += await touchTargets("Pass detail (student)");
} else {
  console.log("\n[SKIP] Pass detail (student) — no pass link found");
}

// Faculty reviewer ---------------------------------------------------------
await setSession(await signIn("faculty.demo@pratappass.test"));
for (const [path, label] of [
  ["/approver/requests", "Review queue"],
  ["/approver/history", "Review history"],
]) {
  await goto(path);
  failures += await audit(label);
  failures += await touchTargets(label);
}
await goto("/approver/requests");
const reviewHref = await firstLink("^/approver/requests/[0-9a-f-]{36}$");
if (reviewHref) {
  await goto(reviewHref);
  failures += await audit("Request detail (reviewer)");
  failures += await touchTargets("Request detail (reviewer)");
} else {
  console.log("\n[SKIP] Request detail (reviewer) — no request link found");
}

// Gate staff ---------------------------------------------------------------
await setSession(await signIn("security.demo@pratappass.test"));
await goto("/verify");
failures += await audit("Gate verify form");
failures += await touchTargets("Gate verify form");

// Admin --------------------------------------------------------------------
await setSession(await signIn("admin.demo@pratappass.test"));
for (const [path, label] of [
  ["/admin", "Admin dashboard"],
  ["/admin/users", "Admin users"],
  ["/admin/rules", "Admin rules"],
  ["/admin/departments", "Admin departments"],
  ["/admin/analytics", "Admin analytics"],
  ["/admin/audit", "Admin audit"],
  ["/admin/documents", "Admin documents"],
]) {
  await goto(path);
  failures += await audit(label);
  failures += await touchTargets(label);
}

console.log(`\n${failures === 0 ? "PASS" : "FAIL"} — ${failures} surface(s) with serious/critical violations`);
ws.close();
chrome.kill("SIGTERM");
process.exit(failures === 0 ? 0 : 1);
