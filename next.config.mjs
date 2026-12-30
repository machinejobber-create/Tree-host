/** @type {import('next').NextConfig} */
const nextConfig = {
  // The browser tests run their own dev server; NEXT_DIST_DIR gives it a separate build
  // folder, so it never overwrites the build of the app you are running (npm run lan).
  distDir: process.env.NEXT_DIST_DIR || '.next',
  experimental: {
    serverComponentsExternalPackages: ['pdf-parse'],
  },
};

export default nextConfig;
