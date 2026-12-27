import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // DuckDB is a native module, so it must be loaded by Node rather than bundled.
  serverExternalPackages: ["@duckdb/node-api"],
  // Its library file is loaded at run time, so the online build must be told to include it.
  outputFileTracingIncludes: { "/**": ["./node_modules/@duckdb/node-bindings-*/**"] },
  // Patient data and keys must never become part of a build.
  outputFileTracingExcludes: { "/**": ["./out/**", "./out-demo/**", "./data/**", "./.secrets/**"] },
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
