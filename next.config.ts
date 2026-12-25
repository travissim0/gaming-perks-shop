import type { NextConfig } from "next";
import path from "path";

// Where uploaded images are served from: our own backend (deploy/site-host/backend).
const supabaseHost = process.env.NEXT_PUBLIC_SUPABASE_URL
  ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname
  : 'api.freeinf.org';

const nextConfig: NextConfig = {
  // Self-contained server bundle (.next/standalone) for the OVH VPS — see deploy/site-host/.
  // Vercel ignores this, so it is safe while both hosts exist.
  output: 'standalone',
  // Pin the tracing root to this repo (a stray lockfile in a parent folder otherwise nests
  // the bundle one level down) and keep non-site folders out of the bundle.
  outputFileTracingRoot: path.join(__dirname),
  outputFileTracingIncludes: {
    '/api/patch-notes': ['./sample-ctfpl.nws'],
  },
  outputFileTracingExcludes: {
    '*': ['ngrok/**', 'stripe-cli/**', 'CTF/**', 'bot/**', 'scripts/**', 'deploy/**', '**/*.cs'],
  },
  // Infantry zone editors — static SPA in public/editors/ (built by infantry-cfs-studio
  // `vite build --config vite.config.web.ts --base=/editors/`). public/ has no
  // directory-index behavior, so map the bare path to the SPA's index.html.
  async rewrites() {
    return [
      { source: '/editors', destination: '/editors/index.html' },
    ];
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    // Off on purpose: /_next/image would decode user uploads with sharp/libvips on our own server,
    // which had remote code execution bugs (GHSA-2464-fhr4-w9xw, GHSA-2xp9-vwfh-vxw4).
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: supabaseHost,
        port: '',
        pathname: '/storage/v1/object/public/**',
      },
      {
        protocol: 'https',
        hostname: 'img.youtube.com',
        port: '',
        pathname: '/vi/**',
      },
    ],
    formats: ['image/avif', 'image/webp'],
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048, 3840],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    minimumCacheTTL: 300, // 5 minutes
  },
  experimental: {
    optimizePackageImports: ['@supabase/supabase-js', 'lucide-react'],
  },
  // Turbopack configuration for development
  turbopack: {
    rules: {
      '*.svg': {
        loaders: ['@svgr/webpack'],
        as: '*.js',
      },
    },
  },
  compiler: {
    removeConsole: process.env.NODE_ENV === 'production' ? {
      exclude: ['error', 'warn']
    } : false,
  },
  poweredByHeader: false,
  compress: true,
  reactStrictMode: true,
  // Optimize bundle size and suppress warnings
  webpack: (config, { isServer, dev }) => {
    // Suppress Supabase realtime client warnings
    config.ignoreWarnings = [
      ...(config.ignoreWarnings || []),
      {
        module: /node_modules\/@supabase\/realtime-js/,
        message: /Critical dependency: the request of a dependency is an expression/,
      },
      {
        module: /node_modules\/@supabase\/supabase-js/,
        message: /Critical dependency: the request of a dependency is an expression/,
      },
    ];

    // Skip webpack optimizations in development when using Turbopack
    if (dev) {
      return config;
    }

    // Optimize for performance in production
    config.optimization = {
      ...config.optimization,
      splitChunks: {
        chunks: 'all',
        cacheGroups: {
          vendor: {
            test: /[\\/]node_modules[\\/]/,
            name: 'vendors',
            priority: 10,
            reuseExistingChunk: true,
          },
          supabase: {
            test: /[\\/]node_modules[\\/]@supabase[\\/]/,
            name: 'supabase',
            priority: 20,
            reuseExistingChunk: true,
          },
        },
      },
    };

    // Tree shaking for client bundles
    if (!isServer) {
      config.resolve.alias = {
        ...config.resolve.alias,
        '@/utils/server': false,
      };
    }

    return config;
  },
  // Headers for caching, security, and CORS
  async headers() {
    return [
      {
        // Apply to all API routes
        // Tournament routes supply private, same-origin response headers.
        source: '/api/:path((?!ctf/dueling-tournaments(?:/|$)).*)',
        headers: [
          {
            key: 'Access-Control-Allow-Origin',
            value: '*',
          },
          {
            key: 'Access-Control-Allow-Methods',
            value: 'GET, POST, PUT, DELETE, OPTIONS',
          },
          {
            key: 'Access-Control-Allow-Headers',
            value: 'Content-Type, Authorization, X-Requested-With, apikey, x-api-key',
          },
          {
            key: 'Access-Control-Allow-Credentials',
            value: 'true',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
        ],
      },
      {
        source: '/api/server-status',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, s-maxage=60, stale-while-revalidate=120',
          },
        ],
      },
      {
        source: '/api/game-data',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, s-maxage=30, stale-while-revalidate=60',
          },
        ],
      },
      {
        source: '/api/featured-videos',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, s-maxage=300, stale-while-revalidate=600',
          },
        ],
      },
      {
        source: '/_next/static/(.*)',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
      {
        // Infantry web client CDN — content-addressed BLOs are immutable (the filename IS the
        // content hash), so cache forever. Served from public/cdn/ (built by infantry-cfs-studio
        // `npm run build-cdn`).
        source: '/cdn/assets/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
          { key: 'Access-Control-Allow-Origin', value: '*' },
        ],
      },
      {
        // Zone manifests + data files change when a zone is rebuilt → short cache + revalidate.
        source: '/cdn/zones/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=60, stale-while-revalidate=300' },
          { key: 'Access-Control-Allow-Origin', value: '*' },
        ],
      },
    ];
  },
  /* config options here */
};

export default nextConfig;
