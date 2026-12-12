import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["telnyx"],
  experimental: {
    serverActions: {
      bodySizeLimit: "10mb",
    },
  },
};

export default nextConfig;
