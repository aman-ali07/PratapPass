import type { Metadata, Viewport } from "next";
import { Poppins } from "next/font/google";
import "./globals.css";

// Sole institutional typeface per DESIGN_SYSTEM §2 (MPGI uses Poppins; decision D-012).
const poppins = Poppins({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
  variable: "--font-poppins",
  display: "swap",
});

export const metadata: Metadata = {
  title: "PratapPass — Digital Gate Pass System | MPGI",
  description:
    "Digital gate pass requests and medical document approvals for Maharana Pratap Group of Institutions, Kanpur.",
  applicationName: "PratapPass",
  // iOS ignore the manifest: it reads these instead when "Add to Home Screen"
  // creates the icon. `capable` is what makes the saved app open without Safari
  // chrome, so the QR pass is one tap from the home screen.
  appleWebApp: {
    capable: true,
    title: "PratapPass",
    statusBarStyle: "default",
  },
  icons: {
    apple: "/icons/apple-touch-icon.png",
  },
  other: {
    // Next emits only the standardised `mobile-web-app-capable` for
    // `appleWebApp.capable`. iOS before 16.4 reads the Apple-prefixed name, and
    // an iPhone launching in a Safari tab instead of full screen would bury the
    // QR pass behind browser chrome.
    "apple-mobile-web-app-capable": "yes",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Colours the Android status bar / task switcher card of the installed app to
  // MPGI deep blue (DESIGN_SYSTEM §1 --primary).
  themeColor: "#003366",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // next/font's `--font-poppins` must live on <html>: `:root`'s `--font-sans`
    // composes it there, and custom-property var() references are resolved on the
    // element that declares them — on <body> the root reference is invalid and the
    // whole app falls back to the browser serif.
    <html lang="en" className={poppins.variable}>
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
