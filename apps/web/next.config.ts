// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import type { NextConfig } from "next";
import { clerkProxyUrl, parseClerkHosting } from "./lib/clerk-hosting";

const clerkHosting = parseClerkHosting(process.env.CLERK_HOSTING);
const resolvedClerkProxyUrl = clerkProxyUrl(process.env);

/**
 * En-têtes de sécurité du front (miroir de ceux de l'API, security.ts).
 * La CSP autorise explicitement les origines Clerk (clerk.arcompt.com,
 * images img.clerk.com) et Cloudflare Turnstile (challenges.cloudflare.com),
 * sans quoi l'authentification et le contrôle anti-robot cassent.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://clerk.arcompt.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://clerk.arcompt.com https://img.clerk.com",
  "font-src 'self' data:",
  "connect-src 'self' https://clerk.arcompt.com https://api.arcompt.com https://challenges.cloudflare.com",
  "frame-src 'self' https://clerk.arcompt.com https://challenges.cloudflare.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

const SECURITY_HEADERS = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "geolocation=(), microphone=(), payment=()" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  // Replit's VM starts this app with `next start` from the workspace. Keep
  // Next's standard build output so that runtime and /_next/static agree.
  // PWA : manifeste (app/manifest.ts), service worker (public/sw.js), page hors
  // ligne (public/offline.html) et enregistrement (components/pwa/ServiceWorkerRegistrar.tsx).
  // Clerk's publishable key is intentionally public; provisioned Replit
  // secrets expose it under VITE_*, while Next client components use NEXT_PUBLIC_*.
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: process.env.CLERK_PUBLISHABLE_KEY ?? process.env.VITE_CLERK_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "",
    // External tenants use the Frontend API encoded in their publishable key.
    // Managed builds forward only the provisioned proxy (empty in development).
    NEXT_PUBLIC_CLERK_HOSTING: clerkHosting,
    NEXT_PUBLIC_CLERK_PROXY_URL: resolvedClerkProxyUrl ?? "",
    NEXT_PUBLIC_AUTH_MODE: process.env.AUTH_MODE ?? "dev",
  },
};

export default nextConfig;
