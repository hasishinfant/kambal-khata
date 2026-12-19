import type { NextConfig } from 'next';

// Static export for Amplify Hosting (report §7.1). Runtime settings (API URL, Cognito pool)
// come from /config.json, written at deploy time, so one build works for every stage.
const config: NextConfig = {
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
  transpilePackages: ['@kk/core'],
  reactStrictMode: true,
  poweredByHeader: false,
};

export default config;
