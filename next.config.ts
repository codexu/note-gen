import createNextIntlPlugin from 'next-intl/plugin';
import type { NextConfig } from "next";

const internalHost = process.env.TAURI_DEV_HOST || 'localhost';

const withNextIntl = createNextIntlPlugin();

const nextConfig: NextConfig = {
  output: "export",
  images: {
    unoptimized: true,
  },
  // Keep chunks on the WebView origin. Only the HMR socket needs the dev host.
  env: process.env.NODE_ENV === 'development' ? { TAURI_DEV_HOST: internalHost } : undefined,
  allowedDevOrigins: [internalHost],
  sassOptions: {
    silenceDeprecations: ['legacy-js-api'],
  },
  reactStrictMode: false,
  devIndicators: false,
};

export default withNextIntl(nextConfig);
