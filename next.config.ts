import type { NextConfig } from "next";

// Cache Components is left off on purpose: with it, an unknown /careers/<slug> is answered from a prerendered shell
// with status 200 before notFound() runs; without it, `dynamicParams = false` makes that a real 404. /blog/<slug> cannot
// use that setting, because articles are published from the database without a redeploy: an unknown slug is rendered on
// request and gets its 404 from notFound().
const nextConfig: NextConfig = {
  // The site and the admin panel are two root layouts, so a URL that matches no route has no layout to render a 404
  // in: src/app/global-not-found.tsx is that page.
  experimental: { globalNotFound: true },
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
