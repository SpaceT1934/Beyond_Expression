import type { NextConfig } from "next";

const basePath = process.env.WALLBOARD_BASE_PATH || "";

const nextConfig: NextConfig = {
  basePath,
};

export default nextConfig;
