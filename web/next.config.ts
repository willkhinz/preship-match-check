import type { NextConfig } from "next";

const config: NextConfig = {
  // db/ and matcher/ are sibling packages written as plain TS; compile them with the app.
  experimental: { externalDir: true },
  serverExternalPackages: ["pg", "sharp"],
};
export default config;
