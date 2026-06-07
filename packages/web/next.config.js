/** @type {import('next').NextConfig} */
const nextConfig = {
  // @ghoststack/shared ships raw TypeScript (main = src/index.ts). Next must
  // transpile it during build — without this, Vercel fails to resolve the
  // module. Web only imports types from it, but the resolver still needs it.
  transpilePackages: ['@ghoststack/shared'],
  experimental: {
    serverComponentsExternalPackages: [],
  },
  images: {
    domains: [],
  },
  // Don't fail the Vercel build on lint/type issues in the dashboard-only
  // deploy; the backend packages are type-checked separately in CI/local.
  eslint: { ignoreDuringBuilds: true },
};

module.exports = nextConfig;
