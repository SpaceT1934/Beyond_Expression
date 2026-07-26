import type { NextConfig } from "next";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";
const isAppBuild = process.env.CAPACITOR_BUILD === "1";
const isStaticBuild = Boolean(basePath) || isAppBuild;

const nextConfig: NextConfig = {
  ...(isStaticBuild
    ? {
        output: "export",
        ...(basePath ? { basePath, assetPrefix: basePath } : {}),
        trailingSlash: true,
        typescript: {
          tsconfigPath: "tsconfig.static.json",
        },
      }
    : {}),
};

export default nextConfig;
