import type { MetadataRoute } from "next";

/**
 * Installability only (no service worker): the manifest makes PratapPass
 * addable to a home screen and launchable without browser chrome. There is
 * deliberately no offline cache — `/verify` and the pass QR routes carry
 * short-lived credentials and holder PII, and a cache on a shared gate tablet
 * would outlive them (D-005, D-018).
 *
 * `start_url` is `/` so the installed icon works for every role; middleware
 * sends a signed-out visitor to `/login` and the landing page routes a signed-in
 * one to their own portal.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "PratapPass — MPGI Gate Pass",
    short_name: "PratapPass",
    description:
      "Digital gate passes and medical document approvals for Maharana Pratap Group of Institutions, Kanpur.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#ffffff",
    theme_color: "#003366",
    lang: "en",
    dir: "ltr",
    categories: ["education", "productivity"],
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
