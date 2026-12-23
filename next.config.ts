import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Database drivers stay as plain Node modules instead of being bundled:
  // PGlite ships a WebAssembly build of Postgres that must be loaded from disk.
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  /**
   * The consent page must never be shown inside another site's frame: a hidden
   * frame with a decoy button over "Allow" is how a click gets stolen.
   */
  async headers() {
    return [
      {
        source: "/oauth/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
