#!/usr/bin/env node
// Visual audit harness: headless Chrome over CDP, no extra dependencies.
// Captures full-page screenshots + layout metrics at every target breakpoint.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000";
const OUT_DIR = process.env.OUT_DIR ?? "/tmp/opencode/audit/before";
const PORT = Number(process.env.CDP_PORT ?? 9333);
// A second audit run on the same machine must not share Chrome's profile.
const PROFILE = process.env.CHROME_PROFILE ?? "/tmp/opencode/chrome-audit";
const PASSWORD = "DemoPassw0rd!";
const WIDTHS = [320, 375, 430, 768, 1024, 1440, 1920];
const ONLY = (process.env.ONLY ?? "").split(",").map((tag) => tag.trim()).filter(Boolean);

mkdirSync(OUT_DIR, { recursive: true });
// Clear only this run's profile; a parallel audit may own the default one.
rmSync(PROFILE, { recursive: true, force: true });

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
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    "--hide-scrollbars", "about:blank",
  ],
  { stdio: "ignore" },
);

async function waitForChrome() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (response.ok) return;
    } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("Chrome did not expose CDP in time");
}

await waitForChrome();
const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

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
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? "eval failed");
  return result.result.value;
}

async function setViewport(width, height = 900, { touch = false } = {}) {
  await send("Emulation.setDeviceMetricsOverride", {
    width, height, deviceScaleFactor: 1, mobile: touch,
  });
  await send("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
}
async function setSession(cookie) {
  await send("Network.setCookie", {
    name: "sb-127-auth-token", value: cookie, url: BASE_URL, path: "/",
    httpOnly: false, sameSite: "Lax",
  });
}
async function clearCookies() { await send("Network.clearBrowserCookies"); }

async function gotoOnce(path) {
  const expectedPath = new URL(path, BASE_URL).pathname;
  await send("Page.navigate", { url: `${BASE_URL}${path}` });
  // Turbopack compiles a route on first visit; under load a cold compile can
  // take well over 15s, so allow 30s before the retry layer gives up.
  for (let attempt = 0; attempt < 300; attempt += 1) {
    await new Promise((r) => setTimeout(r, 100));
    const state = await evaluate(`(() => {
      const main = document.querySelector("main");
      return location.pathname === ${JSON.stringify(expectedPath)}
        && document.readyState === "complete" && !!main
        && main.getAttribute("aria-busy") !== "true";
    })()`);
    if (state) {
      // The Next dev overlay (a <nextjs-portal> custom element in a shadow
      // root) sits over the footer and would be mistaken for a layout defect
      // in the screenshots. Hide the dev chrome, never product UI.
      await evaluate(`document.querySelectorAll('nextjs-portal').forEach((el) => { el.style.display = 'none'; })`);
      await new Promise((r) => setTimeout(r, 350));
      return;
    }
  }
  throw new Error(`page did not finish loading: ${path} (at ${await evaluate("location.pathname")})`);
}

/**
 * The dev server can drop a socket or recompile mid-run; retry before giving
 * up. `onRetry` lets the caller re-establish the role session, because a
 * recompile can also make the browser drop the auth cookie.
 */
async function goto(path, retries = 2, onRetry) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await gotoOnce(path);
    } catch (error) {
      lastError = error;
      console.warn(`  retry ${attempt + 1}/${retries} for ${path}: ${error.message.split("\n")[0]}`);
      if (onRetry) await onRetry();
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw lastError;
}

// Collect the layout facts we intend to judge.
const METRICS = `(() => {
  const px = (n) => Math.round(n * 100) / 100;
  const visible = (el) => {
    const s = getComputedStyle(el);
    const b = el.getBoundingClientRect();
    return s.display !== "none" && s.visibility !== "hidden" && b.width > 0 && b.height > 0;
  };
  const parseColor = (value) => {
    const m = value.match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const l1 = lum(a), l2 = lum(b);
    return l1 > l2 ? (l1 + 0.05) / (l2 + 0.05) : (l2 + 0.05) / (l1 + 0.05);
  };
  const bgOf = (el) => {
    let node = el;
    while (node && node !== document.documentElement) {
      const style = getComputedStyle(node);
      // A gradient/complex background-image paints over backgroundColor, so the
      // computed bg no longer describes what the text sits on (the gold CTA is
      // dark text on a gold gradient that resolves to transparent here). Treat
      // it as unmeasurable instead of reporting a false contrast failure.
      if (style.backgroundImage && style.backgroundImage !== "none") return null;
      const c = parseColor(style.backgroundColor);
      if (c && c.a > 0.5) return c;
      node = node.parentElement;
    }
    return parseColor(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
  };

  const doc = document.documentElement;
  const main = document.querySelector("main");
  const mainBox = main ? main.getBoundingClientRect() : null;
  const mainStyle = main ? getComputedStyle(main) : null;

  // A horizontally scrollable ancestor (the Table primitive's own
  // overflow-x-auto wrapper) means the overflow is reachable, not clipped.
  // Without this, every wide table that scrolls inside its card is reported as
  // escaping the viewport.
  const inHScroll = (el) => {
    let n = el.parentElement;
    while (n && n !== document.documentElement) {
      const s = getComputedStyle(n);
      if (/(auto|scroll)/.test(s.overflowX) && n.scrollWidth > n.clientWidth + 1) return true;
      n = n.parentElement;
    }
    return false;
  };

  // Elements whose box escapes the viewport to the right.
  const escapees = [...document.querySelectorAll("body *")]
    .filter((el) => visible(el) && !el.closest('[aria-hidden="true"]') && !inHScroll(el))
    .map((el) => ({ el, box: el.getBoundingClientRect() }))
    .filter(({ box }) => box.right > innerWidth + 1 && box.width > 0)
    .slice(0, 8)
    .map(({ el, box }) => ({
      tag: el.tagName.toLowerCase(),
      cls: (el.getAttribute("class") || "").slice(0, 90),
      text: (el.textContent || "").trim().slice(0, 50),
      right: px(box.right), width: px(box.width),
    }));

  // Text nodes with computed font size below 12px, and contrast failures.
  const contrast = [];
  const tiny = [];
  const els = [...document.querySelectorAll("main p, main span, main a, main h1, main h2, main h3, main h4, main td, main th, main label, main button, main li, main div")];
  for (const el of els) {
    if (!visible(el)) continue;
    if (!el.textContent || !el.textContent.trim()) continue;
    if (el.querySelector("h1,h2,h3,h4,p,span,a,button,li,td,th,label")) continue;
    const s = getComputedStyle(el);
    const size = parseFloat(s.fontSize);
    if (size < 12) tiny.push({ tag: el.tagName.toLowerCase(), size, text: el.textContent.trim().slice(0, 40) });
    const fg = parseColor(s.color);
    if (!fg) continue;
    const bg = bgOf(el);
    if (!bg) continue;
    const r = ratio(fg, bg);
    const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
    const min = large ? 3 : 4.5;
    if (r < min) contrast.push({ text: el.textContent.trim().slice(0, 40), size, weight: s.fontWeight, ratio: px(r), color: s.color, bg: \`rgb(\${bg.r}, \${bg.g}, \${bg.b})\` });
  }

  const headings = [...document.querySelectorAll("main h1, main h2, main h3, main h4")]
    .filter(visible)
    .map((h) => ({ tag: h.tagName.toLowerCase(), size: px(parseFloat(getComputedStyle(h).fontSize)), text: h.textContent.trim().slice(0, 50) }));

  const buttons = [...document.querySelectorAll('[data-slot="button"]')].filter(visible)
    .map((b) => ({ text: b.textContent.trim().slice(0, 30), w: px(b.getBoundingClientRect().width), h: px(b.getBoundingClientRect().height) }));
  const fields = [...document.querySelectorAll('[data-slot="input"], [data-slot="select-trigger"], [data-slot="textarea"]')].filter(visible)
    .map((f) => ({ tag: f.getAttribute("data-slot"), w: px(f.getBoundingClientRect().width), h: px(f.getBoundingClientRect().height) }));

  const radii = [...document.querySelectorAll("main *")].filter(visible).map((el) => {
    const r = getComputedStyle(el).borderTopLeftRadius;
    return r && r !== "0px" ? r : null;
  }).filter(Boolean);
  const radiusCounts = {};
  for (const r of radii) radiusCounts[r] = (radiusCounts[r] || 0) + 1;

  const imgs = [...document.images].filter(visible).map((img) => ({
    src: img.currentSrc.slice(-40),
    natural: [img.naturalWidth, img.naturalHeight],
    rendered: [px(img.getBoundingClientRect().width), px(img.getBoundingClientRect().height)],
    distance: img.getAttribute("alt") === "" ? "decorative" : "content",
  }));

  const fixed = [...document.querySelectorAll("body *")].filter(visible).filter((el) => {
    const p = getComputedStyle(el).position;
    return p === "fixed" || p === "sticky";
  }).map((el) => ({ tag: el.tagName.toLowerCase(), position: getComputedStyle(el).position, text: el.textContent.trim().slice(0, 40) }));

  // Sticky nav clipping: any nav links clipped.
  const navs = [...document.querySelectorAll("nav")].filter(visible).map((nav) => ({
    label: nav.getAttribute("aria-label"),
    links: [...nav.querySelectorAll("a")].filter(visible).map((a) => Math.round(a.getBoundingClientRect().right)),
    width: px(nav.getBoundingClientRect().width),
    scrollWidth: nav.scrollWidth,
  }));

  const mainChildren = main ? [...main.children].filter(visible).map((el) => {
    const b = el.getBoundingClientRect();
    return { tag: el.tagName.toLowerCase(), top: px(b.top), left: px(b.left), width: px(b.width), height: px(b.height) };
  }) : [];

  return {
    path: location.pathname + location.search,
    title: document.title,
    viewport: { w: innerWidth, h: innerHeight },
    scroll: { w: doc.scrollWidth, h: doc.scrollHeight },
    main: mainBox ? { left: px(mainBox.left), width: px(mainBox.width), maxWidth: mainStyle.maxWidth, padding: mainStyle.padding, top: px(mainBox.top) } : null,
    mainChildren,
    overflowX: doc.scrollWidth > innerWidth + 1,
    escapees,
    headings,
    tiny,
    contrast,
    buttons,
    fields,
    radiusCounts,
    imgs,
    fixed,
    navs,
    hasSkipLink: !!document.querySelector('a[href="#main-content"]'),
  };
})()`;

async function screenshot(name) {
  const height = await evaluate("Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)");
  const original = await evaluate("innerHeight");
  await send("Emulation.setDeviceMetricsOverride", {
    width: await evaluate("innerWidth"), height: Math.min(Math.max(height, 300), 9000),
    deviceScaleFactor: 1, mobile: false,
  });
  await new Promise((r) => setTimeout(r, 200));
  const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(OUT_DIR, `${name}.png`), Buffer.from(shot.data, "base64"));
  await send("Emulation.setDeviceMetricsOverride", {
    width: await evaluate("innerWidth"), height: original, deviceScaleFactor: 1, mobile: false,
  });
}

const PAGES = [
  { path: "/", name: "landing", role: null },
  { path: "/login", name: "login", role: null },
  { path: "/register", name: "register", role: null },
  { path: "/verify", name: "verify", role: null },
  { path: "/forgot-password", name: "forgot-password", role: null },
  { path: "/reset-password", name: "reset-password", role: null },
  { path: "/this-page-does-not-exist", name: "not-found", role: null },
  { path: "/student", name: "student-dashboard", role: "student" },
  { path: "/student/apply", name: "student-apply", role: "student" },
  { path: "/student/requests", name: "student-requests", role: "student" },
  { path: "/student/requests/00000000-0000-0000-0000-000000002001", name: "student-detail", role: "student" },
  { path: "/student/passes", name: "student-passes", role: "student" },
  { path: "/student/passes/00000000-0000-0000-0000-000000002103", name: "student-pass", role: "student" },
  { path: "/approver/requests", name: "approver-queue", role: "approver" },
  { path: "/approver/requests/00000000-0000-0000-0000-000000002001", name: "approver-detail", role: "approver" },
  { path: "/approver/history", name: "approver-history", role: "approver" },
  { path: "/admin/departments", name: "admin-departments", role: "admin" },
  { path: "/admin/departments/00000000-0000-0000-0000-000000000101", name: "admin-department", role: "admin" },
  { path: "/admin/users", name: "admin-users", role: "admin" },
  { path: "/admin/users/00000000-0000-0000-0000-000000000003", name: "admin-user", role: "admin" },
  { path: "/admin/rules", name: "admin-rules", role: "admin" },
  // Rule ids are generated per seed, so the deep link is read from the list
  // instead of pinning a fixture uuid that a reseed would turn into a 404.
  { path: "/admin/rules", name: "admin-rule", role: "admin", dynamic: "rule" },
  { path: "/admin/analytics", name: "admin-analytics", role: "admin" },
  { path: "/admin/audit", name: "admin-audit", role: "admin" },
];

const ACCOUNTS = {
  student: "aarav.demo@pratappass.test",
  approver: "faculty.demo@pratappass.test",
  admin: "admin.demo@pratappass.test",
};

async function firstRuleHref(session) {
  await setViewport(1024, 900);
  await goto("/admin/rules", 2, async () => { await setSession(session); });
  return evaluate(`(() => {
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    const link = [...document.querySelectorAll('a[href^="/admin/rules/"]')]
      .find((a) => uuid.test(a.getAttribute("href")));
    return link ? link.getAttribute("href") : null;
  })()`);
}

const report = [];
const failed = [];
try {
  await send("Page.enable");
  await send("Network.enable");
  await send("Runtime.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });

  const sessions = {};
  for (const [role, email] of Object.entries(ACCOUNTS)) sessions[role] = await signIn(email);

  for (const page of PAGES) {
    if (ONLY.length > 0 && !ONLY.some((tag) => page.name.includes(tag))) continue;
    if (page.role) await setSession(sessions[page.role]);
    else await clearCookies();

    let pagePath = page.path;
    if (page.dynamic === "rule") {
      try {
        pagePath = (await firstRuleHref(sessions.admin)) ?? page.path;
        console.log(`${page.name} resolved to ${pagePath}`);
      } catch (error) {
        console.warn(`${page.name}: rule id resolution failed (${error.message.split("\n")[0]}); using ${pagePath}`);
      }
    }

    for (const width of WIDTHS) {
      const touch = width <= 430;
      await setViewport(width, 900, { touch });
      try {
        await goto(
          pagePath,
          2,
          page.role ? async () => { await setSession(sessions[page.role]); } : undefined,
        );
        const metrics = await evaluate(METRICS);
        report.push({ page: page.name, width, ...metrics });
        await screenshot(`${page.name}-${width}`);
        console.log(`${page.name} @${width}  overflow=${metrics.overflowX}  escapees=${metrics.escapees.length}  contrast=${metrics.contrast.length}  tiny=${metrics.tiny.length}`);
      } catch (error) {
        failed.push(`${page.name}@${width}: ${error.message.split("\n")[0]}`);
        console.error(`${page.name} @${width}  FAILED: ${error.message.split("\n")[0]}`);
        // A fresh sign-in is the only remedy for a session the browser refused.
        if (page.role) {
          try {
            sessions[page.role] = await signIn(ACCOUNTS[page.role]);
          } catch (signInError) {
            console.error(`  re-sign-in failed for ${page.role}: ${signInError.message}`);
          }
          await setSession(sessions[page.role]);
        }
      }
    }
  }
} finally {
  writeFileSync(join(OUT_DIR, "metrics.json"), JSON.stringify({ measurements: report, failed }, null, 2));
  ws.close();
  chrome.kill("SIGTERM");
}
console.log(`\nWrote ${report.length} measurements + screenshots to ${OUT_DIR}`);
