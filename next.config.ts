import type { NextConfig } from "next";

/**
 * Baseline browser hardening for every response (C-9/R-14). The CSP here only
 * restricts framing and embedding primitives; it deliberately does not set
 * `script-src`/`style-src`, so Next's inline bootstrap is unaffected. A full
 * nonce-based CSP is a separate change.
 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
  },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

// HSTS is only meaningful (and only safe) on HTTPS; never send it from a local
// `http://localhost` dev server where it would poison the browser for months.
if (process.env.NODE_ENV === "production") {
  securityHeaders.push({
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  });
}

const nextConfig: NextConfig = {
  // Pin Turbopack's workspace root to this project. Without it, any stray
  // lockfile in a parent directory makes Next infer a broader root and the
  // production build fails with "no direct app page entry found for /_not-found".
  turbopack: {
    root: process.cwd(),
  },
  // D-016 (server-mediated upload): the product cap on medical documents is
  // 4 MiB, and the server-action body must clear Vercel's hard ~4.5 MB ceiling
  // (file + fields). Next's own Server Action body limit is raised to match
  // the infra ceiling; the document cap itself is enforced by Zod (4 MiB), the
  // bucket (0007) and the DB CHECK (0008).
  experimental: {
    serverActions: {
      bodySizeLimit: "4.5mb",
    },
  },
  // /verify URLs carry the pass credential and the response carries holder PII:
  // keep them out of shared caches, search indexes, and cross-origin referrers.
  async headers() {
    return [
      // Applied first so the /verify rule below can override Referrer-Policy.
      { source: "/:path*", headers: securityHeaders },
      {
        source: "/verify",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default nextConfig;
