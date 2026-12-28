import type { NextConfig } from "next";

const dev = process.env.NODE_ENV === "development";

// Pages are prerendered, so their scripts cannot carry a per-request nonce; /admin is not, and src/proxy.ts gives it
// a stricter policy.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self' https://challenges.cloudflare.com${dev ? " ws:" : ""}`,
  "frame-src https://challenges.cloudflare.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const headers = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Strict-Transport-Security", value: "max-age=63072000" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  },
];

// Cache Components is left off on purpose: with it, an unknown /careers/<slug> is answered from a prerendered shell
// with status 200 before notFound() runs; without it, `dynamicParams = false` makes that a real 404. /blog/<slug> cannot
// use that setting, because articles are published from the database without a redeploy: an unknown slug is rendered on
// request and gets its 404 from notFound(), thrown where the HTML keeps the page (src/app/(site)/blog/[slug]/page.tsx).
const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The site and the admin panel are two root layouts, so a URL that matches no route has no layout to render a 404
  // in: src/app/global-not-found.tsx is that page.
  experimental: { globalNotFound: true },
  // The pricing page is gone; temporary, so it could come back.
  redirects: async () => [{ source: "/pricing", destination: "/services", permanent: false }],
  // Known while building on Vercel: there the proxy's x-forwarded-for can be trusted (src/lib/server/rate-limit.ts).
  env: { ON_VERCEL: process.env.VERCEL ?? "" },
  headers: async () => [
    { source: "/:path*", headers },
    {
      source: "/((?!admin(?:/|$)).*)",
      headers: [{ key: "Content-Security-Policy", value: csp }],
    },
  ],
  // The dev server is published on another port, so the browser's host is not the one Next expects.
  ...(process.env.DOCKER === "1"
    ? {
        allowedDevOrigins: ["127.0.0.1", "localhost"],
        webpack: (config, { dev }) => {
          if (dev) {
            // Bind-mount events do not reach Webpack's native watcher, but mtimes do.
            config.watchOptions = {
              poll: 1000,
              aggregateTimeout: 300,
            };
          }
          return config;
        },
      }
    : {}),
};

export default nextConfig;
