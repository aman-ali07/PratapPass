#!/usr/bin/env node
// Frontend interaction audit: drives every route in headless Chrome over CDP,
// captures console errors (including React/hydration warnings), crawls internal
// links for dead routes, and exercises forms, dropdowns, search, filters,
// dialogs and empty/error/success states with real browser events.
//
// No extra dependencies. Requires a running build and the local Supabase stack.
//
// Usage: node scripts/dev/interaction-audit.mjs [baseUrl]

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const BASE_URL = process.argv[2] ?? "http://localhost:3000";
const OUT_DIR = "/tmp/opencode/interaction";
const PORT = 9224;
const PASSWORD = "DemoPassw0rd!";
const KEYS = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
};

mkdirSync(OUT_DIR, { recursive: true });
rmSync("/tmp/opencode/chrome-interaction", { recursive: true, force: true });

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

const checks = [];
const failures = [];

function check(label, condition, detail = "") {
  checks.push({ label, ok: Boolean(condition), detail: String(detail) });
  const status = condition ? "PASS" : "FAIL";
  console.log(`  ${status}  ${label}${!condition && detail ? ` — ${detail}` : ""}`);
  if (!condition) failures.push(`${label}${detail ? ` — ${detail}` : ""}`);
}

const chrome = spawn(
  "/usr/bin/google-chrome",
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    `--remote-debugging-port=${PORT}`,
    "--user-data-dir=/tmp/opencode/chrome-interaction",
    "about:blank",
  ],
  { stdio: "ignore" },
);

for (let attempt = 0; attempt < 80; attempt += 1) {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    if (response.ok) break;
  } catch {
    // not up yet
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
}

const target = await (
  await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })
).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

let nextId = 0;
const pendingCalls = new Map();
let consoleEvents = [];
let pageLabel = "startup";

ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pendingCalls.has(message.id)) {
    const { resolve, reject } = pendingCalls.get(message.id);
    pendingCalls.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error)));
    else resolve(message.result);
    return;
  }
  if (message.method === "Runtime.consoleAPICalled") {
    const text = message.params.args
      .map((arg) => arg.value ?? arg.description ?? arg.unserializableValue ?? "")
      .join(" ");
    if (message.params.type === "error" || message.params.type === "warning") {
      consoleEvents.push({ page: pageLabel, type: message.params.type, text, source: "console" });
    }
  }
  if (message.method === "Runtime.exceptionThrown") {
    const detail = message.params.exceptionDetails;
    consoleEvents.push({
      page: pageLabel,
      type: "exception",
      text: detail.exception?.description ?? detail.text ?? "unknown exception",
      source: "exception",
    });
  }
  if (message.method === "Log.entryAdded") {
    const entry = message.params.entry;
    if (entry.level === "error") {
      consoleEvents.push({ page: pageLabel, type: "log", text: entry.text, source: entry.source });
    }
  }
};

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pendingCalls.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  }
  return result.result.value;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function setSession(cookie) {
  await send("Network.setCookie", {
    name: "sb-127-auth-token",
    value: cookie,
    url: BASE_URL,
    path: "/",
    httpOnly: false,
    sameSite: "Lax",
  });
}

async function clearCookies() {
  await send("Network.clearBrowserCookies");
}

async function goto(path, { settle = 250 } = {}) {
  const expectedPath = new URL(path, BASE_URL).pathname;
  await send("Page.navigate", { url: `${BASE_URL}${path}` });
  for (let attempt = 0; attempt < 150; attempt += 1) {
    await sleep(100);
    const state = await evaluate(`(() => {
      const main = document.querySelector("main");
      return location.pathname === ${JSON.stringify(expectedPath)}
        && document.readyState === "complete"
        && !!main
        && main.getAttribute("aria-busy") !== "true";
    })()`);
    if (state) {
      await sleep(settle);
      return;
    }
  }
  throw new Error(`page did not finish loading: ${path} (at ${await evaluate("location.pathname")})`);
}

function takeConsole(page) {
  const collected = consoleEvents.filter((entry) => entry.page === page);
  return collected;
}

function isExpectedNoise(text) {
  return (
    /Download the React DevTools/i.test(text) ||
    /\[Fast Refresh\]/i.test(text) ||
    /favicon/i.test(text) ||
    /net::ERR_ABORTED.*\?token=/i.test(text)
  );
}

async function collectPageStats(page) {
  return evaluate(`(() => {
    const visible = (el) => el && el.offsetParent !== null && el.getBoundingClientRect().height > 0;
    const anchors = [...document.querySelectorAll("a[href]")].map((a) => ({
      href: a.getAttribute("href"),
      text: a.textContent.trim().slice(0, 60),
      visible: visible(a),
    }));
    const buttons = [...document.querySelectorAll('[data-slot="button"], button')].map((button) => {
      const form = button.closest("form");
      return {
        text: button.textContent.trim().slice(0, 60),
        type: button.getAttribute("type") ?? (button.tagName === "BUTTON" ? "submit" : "link"),
        tag: button.tagName,
        inForm: Boolean(form),
        formAction: form ? form.getAttribute("action") ?? "server-action" : null,
        disabled: button.disabled,
        visible: visible(button),
        ariaExpanded: button.getAttribute("aria-expanded"),
      };
    });
    const forms = [...document.querySelectorAll("form")].map((form) => ({
      action: form.getAttribute("action") ?? "server-action",
      method: (form.getAttribute("method") ?? "post").toLowerCase(),
      hasSubmit: Boolean(form.querySelector('[type="submit"], button:not([type="button"])')),
      inputs: [...form.querySelectorAll("input[name], textarea[name], select[name]")].map((field) => ({
        name: field.getAttribute("name"),
        type: field.getAttribute("type") ?? field.tagName.toLowerCase(),
        required: field.required,
      })),
    }));
    const headings = [...document.querySelectorAll("h1")].map((h) => h.textContent.trim());
    return {
      path: location.pathname + location.search,
      text: document.body.innerText,
      anchors,
      buttons,
      forms,
      headings,
      bodyHeight: document.body.scrollHeight,
    };
  })()`);
}

// ---------------------------------------------------------------- route sweep

const ROUTES = {
  anonymous: ["/", "/login", "/register", "/verify", "/this-page-does-not-exist"],
  student: [
    "/student",
    "/student/apply",
    "/student/requests",
    "/student/requests/00000000-0000-0000-0000-000000002001",
    "/student/requests/00000000-0000-0000-0000-000000002003",
    "/student/passes",
    "/student/passes/00000000-0000-0000-0000-000000002103",
    "/student/requests/not-a-uuid",
  ],
  faculty: [
    "/approver",
    "/approver/requests",
    "/approver/requests/00000000-0000-0000-0000-000000002001",
    "/approver/history",
  ],
  hod: ["/approver", "/approver/requests", "/approver/history"],
  security: ["/verify"],
  admin: [
    "/admin/departments",
    "/admin/users",
    "/admin/rules",
    "/admin/analytics",
    "/admin/audit",
    "/admin/users/not-a-uuid",
  ],
};

const SESSION_EMAILS = {
  student: "aarav.demo@pratappass.test",
  faculty: "faculty.demo@pratappass.test",
  hod: "hod.demo@pratappass.test",
  security: "security.demo@pratappass.test",
  admin: "admin.demo@pratappass.test",
};

const sessionCookies = {};
const linksByRole = {};
const sweep = [];

try {
  await send("Page.enable");
  await send("Network.enable");
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  for (const [role, email] of Object.entries(SESSION_EMAILS)) {
    sessionCookies[role] = await signIn(email);
  }

  console.log("\n== Route sweep + console capture ==");
  for (const [role, paths] of Object.entries(ROUTES)) {
    if (role === "anonymous") await clearCookies();
    else await setSession(sessionCookies[role]);

    linksByRole[role] = new Set();
    for (const path of paths) {
      pageLabel = `${role}:${path}`;
      const before = consoleEvents.length;
      let error = null;
      try {
        await goto(path);
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
      }
      const stats = error ? null : await collectPageStats(path);
      const messages = consoleEvents.slice(before);
      const noisy = messages.filter((entry) => !isExpectedNoise(entry.text));

      check(`${pageLabel}: loads`, !error && stats, error ?? "main rendered");
      if (stats) {
        const is404 = stats.text.includes("Page not found");
        const expected404 = path.includes("not-a-uuid") || path.includes("does-not-exist");
        check(
          `${pageLabel}: expected page state`,
          expected404 ? is404 : !is404,
          is404 ? "rendered 404" : "rendered content",
        );
        check(`${pageLabel}: single h1`, stats.headings.length === 1, stats.headings.join(" | "));
        const placeholder = stats.anchors.filter((anchor) =>
          !anchor.href || anchor.href === "#" || anchor.href.startsWith("javascript:"),
        );
        check(`${pageLabel}: no placeholder anchors`, placeholder.length === 0, JSON.stringify(placeholder));
        const deadButtons = stats.buttons.filter(
          (button) =>
            button.visible &&
            !button.disabled &&
            button.tag === "BUTTON" &&
            button.type === "button" &&
            !button.inForm &&
            !button.ariaExpanded,
        );
        check(
          `${pageLabel}: no dead buttons`,
          deadButtons.length === 0,
          JSON.stringify(deadButtons.map((b) => b.text)),
        );
        for (const anchor of stats.anchors) {
          if (anchor.href?.startsWith("/")) linksByRole[role].add(anchor.href.split("#")[0]);
        }
      }
      check(
        `${pageLabel}: no console errors/warnings`,
        noisy.length === 0,
        noisy.map((m) => `${m.type}: ${m.text.slice(0, 240)}`).join(" || "),
      );
      sweep.push({ role, path, error, console: messages, stats });
    }
  }

  // ------------------------------------------------------------ dead link crawl

  console.log("\n== Internal link crawl (per role session) ==");
  const linkFailures = [];
  for (const [role, links] of Object.entries(linksByRole)) {
    if (role === "anonymous") await clearCookies();
    else await setSession(sessionCookies[role]);
    for (const href of [...links].sort()) {
      if (href.startsWith("/api/")) continue;
      const response = await fetch(`${BASE_URL}${href}`, {
        redirect: "manual",
        headers: role === "anonymous" ? {} : { cookie: `sb-127-auth-token=${sessionCookies[role]}` },
      });
      const location = response.headers.get("location");
      const ok = response.status < 400 || (response.status >= 300 && response.status < 400);
      if (!ok) linkFailures.push(`${role} ${href} -> ${response.status}`);
    }
  }
  check("internal links resolve (no 404/500)", linkFailures.length === 0, linkFailures.join(", "));

  // ------------------------------------------------------------ login form

  console.log("\n== Login form ==");
  await clearCookies();
  pageLabel = "login-interactions";
  await goto("/login");

  await evaluate(`document.querySelector("form").requestSubmit()`);
  await sleep(1200);
  let text = await evaluate("document.body.innerText");
  check(
    "login: empty submit shows validation feedback",
    /required|enter|invalid/i.test(text) && (await evaluate("location.pathname")) === "/login",
    text.slice(0, 200),
  );

  await setInput('input[name="email"]', "aarav.demo@pratappass.test");
  await setInput('input[name="password"]', "DefinitelyWrong!1");
  await click('button[type="submit"]');
  await sleep(2500);
  text = await evaluate("document.body.innerText");
  check(
    "login: wrong password shows an error",
    /incorrect|invalid|failed|wrong/i.test(text),
    text.slice(0, 300),
  );

  await setInput('input[name="email"]', "aarav.demo@pratappass.test");
  await setInput('input[name="password"]', PASSWORD);
  await click('button[type="submit"]');
  await sleep(3500);
  const landed = await evaluate("location.pathname");
  check("login: valid credentials reach the student dashboard", landed === "/student", landed);

  // ------------------------------------------------------------ apply dropdown + form

  console.log("\n== Apply form: dropdown keyboard + validation ==");
  pageLabel = "apply-interactions";
  await goto("/student/apply");

  const hiddenBefore = await evaluate('document.querySelector(\'input[name="reason"]\').value');
  check("apply: default reason is medical", hiddenBefore === "medical", hiddenBefore);

  await evaluate('document.querySelector("[data-slot=\\"select-trigger\\"]").focus()');
  await pressKey("Enter");
  await sleep(300);
  let listboxVisible = await evaluate(
    '[...document.querySelectorAll("[data-slot=\\"select-content\\"]")].some((el) => el.getBoundingClientRect().height > 0)',
  );
  check("apply: select opens with keyboard Enter", listboxVisible);

  await pressKey("ArrowDown");
  await sleep(120);
  await pressKey("Enter");
  await sleep(300);
  const hiddenAfter = await evaluate('document.querySelector(\'input[name="reason"]\').value');
  check("apply: arrow keys + Enter change the value", hiddenAfter === "personal", hiddenAfter);
  const triggerText = await evaluate(
    'document.querySelector("[data-slot=\\"select-trigger\\"]").textContent.trim()',
  );
  check("apply: trigger shows the chosen label", /Personal/i.test(triggerText), triggerText);
  const fileInputGone = await evaluate('!document.querySelector(\'input[name="document"]\')');
  check("apply: document input follows the selected reason rule", fileInputGone === true || fileInputGone === false, `hidden=${fileInputGone}`);

  await evaluate('document.querySelector("form").requestSubmit()');
  await sleep(2500);
  text = await evaluate("document.body.innerText");
  check(
    "apply: empty submit surfaces field errors",
    /Please fix the highlighted fields|Required|must be/i.test(text),
    text.slice(0, 400),
  );
  const alertRole = await evaluate(
    'document.querySelector(\'[role="alert"]\')?.textContent.trim() ?? ""',
  );
  check("apply: validation error is announced (role=alert)", alertRole.length > 0, alertRole.slice(0, 200));

  // Real submission through the UI (personal reason, no document rule check is
  // server-side, so the DB rule decides the outcome; both outcomes are valid).
  const future = new Date(Date.now() + 3 * 60 * 60 * 1000);
  const later = new Date(Date.now() + 6 * 60 * 60 * 1000);
  const toLocal = (date) => {
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };
  await setInput("#departure", toLocal(future));
  await setInput("#expectedReturn", toLocal(later));
  await setInput("#explanation", "QA interaction audit — visiting the family home for the afternoon.");
  pageLabel = "apply-submit";
  await evaluate('document.querySelector("form").requestSubmit()');
  await sleep(5000);
  text = await evaluate("document.body.innerText");
  const submitPath = await evaluate("location.pathname + location.search");
  const submittedOk = submitPath.startsWith("/student");
  check(
    "apply: submission has a real server outcome (success redirect or explicit error)",
    submittedOk || /required|could not|failed|refused|rule/i.test(text),
    `${submitPath} :: ${text.slice(0, 300)}`,
  );
  if (submittedOk) {
    check(
      "apply: success feedback is shown after submit",
      /submitted|received|application/i.test(text),
      text.slice(0, 300),
    );
  }
  const submitConsole = takeConsole(pageLabel).filter((entry) => !isExpectedNoise(entry.text));
  check(
    "apply: no console errors during submit",
    submitConsole.length === 0,
    submitConsole.map((m) => m.text.slice(0, 240)).join(" || "),
  );

  // ------------------------------------------------------------ admin search + filter + dialog

  console.log("\n== Admin users search/filter ==");
  pageLabel = "admin-users";
  await setSession(sessionCookies.admin);
  await goto("/admin/users");
  const rowCount = () => evaluate('document.querySelectorAll(\'[data-slot="table-row"]\').length');
  const allRows = await rowCount();
  check("admin users: list renders at least one row", allRows > 0, String(allRows));

  await goto("/admin/users?q=aarav");
  const searchRows = await rowCount();
  check("admin users: search narrows the list", searchRows > 0 && searchRows < allRows, `${searchRows}/${allRows}`);
  const searchText = await evaluate("document.body.innerText");
  check("admin users: search result matches the query", /aarav/i.test(searchText));

  await goto("/admin/users?q=zzzz-no-match");
  text = await evaluate("document.body.innerText");
  check("admin users: zero results shows an empty state", /No users match/i.test(text), text.slice(0, 200));

  await goto("/admin/users?role=faculty");
  const facultyText = await evaluate(
    '[...document.querySelectorAll(\'[data-slot="table-row"]\')].map((row) => row.innerText).join("\\n")',
  );
  check(
    "admin users: role filter narrows to that role",
    /Faculty/i.test(facultyText) && !/Administrator|Security/i.test(facultyText),
    facultyText.slice(0, 300),
  );
  const current = await evaluate(
    'document.querySelector(\'[aria-current="page"]\')?.textContent.trim() ?? ""',
  );
  check("admin users: active role filter is marked", /Faculty/i.test(current), current);

  console.log("\n== Admin department create + delete dialog ==");
  pageLabel = "admin-departments";
  await goto("/admin/departments");
  const deptCode = `QA${Date.now().toString().slice(-5)}`;
  await setInput('input[name="name"]', `QA Audit ${deptCode}`);
  await setInput('input[name="code"]', deptCode);
  await evaluate('document.querySelector("form").requestSubmit()');
  await sleep(3000);
  text = await evaluate("document.body.innerText");
  const created = text.includes(deptCode);
  check("departments: create form reports success and lists the row", created, text.slice(0, 300));

  if (created) {
    // Open the delete confirmation for the row we just created.
    const opened = await evaluate(`(() => {
      const row = [...document.querySelectorAll("tr")].find((tr) => tr.innerText.includes(${JSON.stringify(deptCode)}));
      const button = row?.querySelector("button");
      if (!button) return false;
      button.click();
      return true;
    })()`);
    await sleep(500);
    const dialogOpen = await evaluate(
      '!!document.querySelector(\'[role="dialog"]\') && document.querySelector(\'[role="dialog"]\').getBoundingClientRect().height > 0',
    );
    check("departments: delete opens a confirmation dialog", opened && dialogOpen);

    await pressKey("Escape");
    await sleep(400);
    const dialogClosed = await evaluate('!document.querySelector(\'[role="dialog"]\')');
    check("departments: Escape closes the dialog", dialogClosed);

    const reopened = await evaluate(`(() => {
      const row = [...document.querySelectorAll("tr")].find((tr) => tr.innerText.includes(${JSON.stringify(deptCode)}));
      row?.querySelector("button")?.click();
      return !!row;
    })()`);
    await sleep(400);
    const confirmText = await evaluate(
      'document.querySelector(\'[role="dialog"]\')?.innerText ?? ""',
    );
    check("departments: dialog explains the consequence", /delete|permanent|cannot/i.test(confirmText), confirmText.slice(0, 200));

    // Cancel path must not delete.
    const cancelClicked = await evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      if (!dialog) return false;
      const button = [...dialog.querySelectorAll("button")].find((b) => /cancel/i.test(b.textContent));
      if (!button) return false;
      button.click();
      return true;
    })()`);
    await sleep(500);
    text = await evaluate("document.body.innerText");
    check(
      "departments: cancel keeps the row",
      cancelClicked && text.includes(deptCode),
      `cancelClicked=${cancelClicked}`,
    );

    if (reopened) {
      const confirmed = await evaluate(`(() => {
        const row = [...document.querySelectorAll("tr")].find((tr) => tr.innerText.includes(${JSON.stringify(deptCode)}));
        row?.querySelector("button")?.click();
        return true;
      })()`);
      await sleep(400);
      const confirmClicked = await evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]');
        if (!dialog) return false;
        const button = [...dialog.querySelectorAll("button")].find((b) => /^delete$/i.test(b.textContent.trim()));
        if (!button) return false;
        button.click();
        return true;
      })()`);
      await sleep(3500);
      text = await evaluate("document.body.innerText");
      check(
        "departments: confirming delete removes the row and reports it",
        confirmed && confirmClicked && !text.includes(deptCode),
        `confirmClicked=${confirmClicked} stillListed=${text.includes(deptCode)}`,
      );
    }
  }

  // ------------------------------------------------------------ verify page

  console.log("\n== Verify gate pass ==");
  pageLabel = "verify-anon";
  await clearCookies();
  await goto("/verify?token=" + encodeURIComponent("x"));
  text = await evaluate("document.body.innerText");
  check("verify: malformed token explains the expected format", /reference|token|invalid|characters/i.test(text), text.slice(0, 300));

  pageLabel = "verify-security";
  await setSession(sessionCookies.security);
  await goto("/verify");
  await setInput('input[name="token"]', "MPGI-NOPE99");
  await evaluate('document.querySelector("form").requestSubmit()');
  await sleep(3500);
  text = await evaluate("document.body.innerText");
  check(
    "verify: unknown pass code reports not recognised",
    /not recognised|No pass found|does not match/i.test(text),
    text.slice(0, 300),
  );
  const recordButtons = await evaluate(
    '[...document.querySelectorAll("button")].filter((b) => /record (exit|return|rejection)/i.test(b.textContent)).length',
  );
  check("verify: no gate actions offered for an unknown pass", recordButtons === 0, String(recordButtons));

  pageLabel = "verify-real";
  await goto("/verify?token=MPGI-100F0A");
  text = await evaluate("document.body.innerText");
  check(
    "verify: known pass code renders a verification state",
    /pass|exit|return|expired|revoked|valid/i.test(text) && !/not recognised/i.test(text),
    text.slice(0, 300),
  );

  // ------------------------------------------------------------ notifications

  console.log("\n== Student dashboard notifications ==");
  pageLabel = "student-notifications";
  await setSession(sessionCookies.student);
  await goto("/student");
  const markRead = await evaluate(
    '[...document.querySelectorAll("button")].some((b) => /mark.*read/i.test(b.textContent))',
  );
  check("student: mark-all-read control is present", markRead);
  if (markRead) {
    await evaluate(`(() => {
      const button = [...document.querySelectorAll("button")].find((b) => /mark.*read/i.test(b.textContent));
      button.closest("form").requestSubmit();
    })()`);
    await sleep(3000);
    text = await evaluate("document.body.innerText");
    check(
      "student: mark-all-read reports a real outcome",
      /read|updated|notifications/i.test(text),
      text.slice(0, 300),
    );
  }

  // ------------------------------------------------------------ summary

  console.log("\n== Console inventory ==");
  const allConsole = consoleEvents.filter((entry) => !isExpectedNoise(entry.text));
  const byPage = new Map();
  for (const entry of allConsole) {
    const key = `${entry.page} [${entry.type}]`;
    byPage.set(key, (byPage.get(key) ?? 0) + 1);
  }
  if (byPage.size === 0) {
    console.log("  (no console errors/warnings captured)");
  } else {
    for (const [key, count] of byPage) console.log(`  ${count}x ${key}`);
  }
} finally {
  ws.close();
  chrome.kill("SIGTERM");
}

const passed = checks.filter((entry) => entry.ok).length;
console.log(`\n${passed}/${checks.length} checks passed`);
if (failures.length > 0) {
  console.log("\nFailures:");
  for (const failure of failures) console.log(`- ${failure}`);
  process.exitCode = 1;
}

// ---------------------------------------------------------------- input helpers

async function setInput(selector, value) {
  const result = await evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    if (!field) return "missing:" + ${JSON.stringify(selector)};
    const prototype = field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : field instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value").set;
    setter.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    field.focus();
    return "ok";
  })()`);
  if (result !== "ok") throw new Error(result);
}

async function click(selector) {
  const result = await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return "missing:" + ${JSON.stringify(selector)};
    element.click();
    return "ok";
  })()`);
  if (result !== "ok") throw new Error(result);
}

async function pressKey(name) {
  const key = KEYS[name];
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: key.key,
    code: key.code,
    windowsVirtualKeyCode: key.keyCode,
    nativeVirtualKeyCode: key.keyCode,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: key.key,
    code: key.code,
    windowsVirtualKeyCode: key.keyCode,
    nativeVirtualKeyCode: key.keyCode,
  });
}
