"use client";

import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";

/**
 * Installability, not offline (D-029). The manifest alone makes the app
 * addable, but nothing advertises it: Android and desktop Chrome fire
 * `beforeinstallprompt` while iOS Safari has no prompt at all, so iOS students
 * only install if the page tells them where the menu item is. One dismissible
 * line is cheaper than losing every iPhone user to a browser tab.
 */
const DISMISS_KEY = "pratappass.install-prompt.v1";

/** Chromium-only event, absent from the DOM type library. */
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type Surface = "android" | "ios" | "webview";

function isInstalled(): boolean {
  const standaloneNavigator = navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    standaloneNavigator.standalone === true
  );
}

function detectSurface(): Surface {
  const userAgent = navigator.userAgent;
  // Chat and social webviews (WhatsApp, Instagram, Facebook) cannot install a
  // web app — the only useful instruction is to leave for a real browser.
  if (/FBAN|FBAV|Instagram|WhatsApp|Line\/|Snapchat|Twitter/i.test(userAgent)) {
    return "webview";
  }
  const isIos =
    /iPad|iPhone|iPod/.test(userAgent) ||
    // iPadOS 13+ reports a desktop Macintosh user agent.
    (/Macintosh/.test(userAgent) && navigator.maxTouchPoints > 1);
  return isIos ? "ios" : "android";
}

export function InstallPrompt() {
  const [surface, setSurface] = useState<Surface | null>(null);
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (isInstalled() || window.localStorage.getItem(DISMISS_KEY) === "1") {
      return;
    }

    const onBeforeInstall = (event: Event) => {
      // Suppress Chrome's mini-infobar; the in-page button uses the same event.
      event.preventDefault();
      setPromptEvent(event as BeforeInstallPromptEvent);
      setSurface("android");
    };
    const onInstalled = () => {
      setPromptEvent(null);
      setSurface(null);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);

    // iOS and webviews can be detected up front. Desktops and Android wait for
    // the event, because a browser that never fires it has no install to offer.
    const detected = detectSurface();
    if (detected !== "android") {
      setSurface(detected);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const dismiss = useCallback(() => {
    window.localStorage.setItem(DISMISS_KEY, "1");
    setSurface(null);
  }, []);

  const install = useCallback(async () => {
    if (!promptEvent) return;
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    // The event is single-use regardless of the answer.
    setPromptEvent(null);
    if (outcome === "accepted") {
      setSurface(null);
    }
  }, [promptEvent]);

  if (!surface) return null;

  const copy =
    surface === "android"
      ? {
          title: "Install PratapPass",
          body: "Adds the icon to your home screen so your gate pass is one tap away.",
        }
      : surface === "ios"
        ? {
            title: "Add PratapPass to your iPhone",
            body: "Tap the Share button in Safari, then “Add to Home Screen”. Your QR pass will open without the browser.",
          }
        : {
            title: "Open in your browser to install",
            body: "You are viewing this inside another app. Tap the ••• or share menu and choose “Open in Chrome/Safari”, then install from there.",
          };

  return (
    <section
      aria-labelledby="install-prompt-title"
      className="mx-auto mt-6 w-full max-w-5xl px-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-secondary/40 px-4 py-3">
        <div className="min-w-0">
          <p id="install-prompt-title" className="text-sm font-semibold">
            {copy.title}
          </p>
          <p className="mt-0.5 text-sm text-muted-foreground">{copy.body}</p>
        </div>
        <div className="flex items-center gap-2">
          {surface === "android" && (
            <Button type="button" size="sm" onClick={install}>
              Install app
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" onClick={dismiss}>
            {surface === "android" ? "Not now" : "Got it"}
          </Button>
        </div>
      </div>
    </section>
  );
}
