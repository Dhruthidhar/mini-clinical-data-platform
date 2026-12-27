import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // DuckDB is a native module, so it must be loaded by Node rather than bundled.
  serverExternalPackages: ["@duckdb/node-api"],
  cacheComponents: true,
  partialPrefetching: true,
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
