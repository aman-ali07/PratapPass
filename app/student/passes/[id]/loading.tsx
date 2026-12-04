import { AppFooter } from "@/components/layout/app-footer";
import { AppHeader } from "@/components/layout/app-header";

// The QR image on this route is generated server-side and can take tens of
// seconds on a cold compile; this segment-level skeleton keeps the chrome in
// place so the navigation does not look stalled. It mirrors the page's own
// header/main/footer structure (the root layout has none).
export default function PassLoading() {
  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader />
      <main
        id="main-content"
        aria-busy="true"
        aria-label="Loading gate pass"
        className="mx-auto w-full max-w-4xl flex-1 px-4 py-10"
      >
        <div className="h-8 w-56 max-w-full animate-pulse rounded bg-muted" />
        <div className="mt-2 h-4 w-72 max-w-full animate-pulse rounded bg-muted" />
        <div className="mt-6 h-80 animate-pulse rounded-xl border bg-muted/40" />
        <div className="mt-4 h-4 w-40 animate-pulse rounded bg-muted" />
      </main>
      <AppFooter />
    </div>
  );
}
