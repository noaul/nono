import type { NextConfig } from 'next'

const isDevelopment = process.env.NODE_ENV === 'development'
const basePath = process.env.NEXT_PUBLIC_BASE_PATH === '/nodesk' ? '/nodesk' : ''

const contentSecurityPolicy = [
	"default-src 'self'",
	`script-src 'self'${isDevelopment ? " 'unsafe-eval'" : ''} https://www.googletagmanager.com`,
	"style-src 'self' 'unsafe-inline' https://fonts.googleapis.cn",
	"font-src 'self' data: https://fonts.gstatic.cn",
	"img-src 'self' data: blob: https:",
	"media-src 'self' blob:",
	"connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com",
	"frame-src https://player.bilibili.com",
	"worker-src 'self' blob:",
	"object-src 'none'",
	"base-uri 'self'",
	"form-action 'self'",
	"frame-ancestors 'self'",
	'upgrade-insecure-requests'
].join('; ')

const securityHeaders = [
	{ key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
	{ key: 'X-Content-Type-Options', value: 'nosniff' },
	{ key: 'X-Frame-Options', value: 'SAMEORIGIN' },
	{ key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
	{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }
]

const nextConfig: NextConfig = {
	output: 'standalone',
	basePath,
	transpilePackages: ['shiki'],
	images: {
		unoptimized: Boolean(basePath)
	},
	devIndicators: false,
	reactStrictMode: false,
	reactCompiler: true,
	pageExtensions: ['ts', 'tsx', 'js', 'jsx', 'md', 'mdx'],
	experimental: {
		scrollRestoration: false
	},
	turbopack: {
		root: process.cwd(),
		rules: {
			'*.svg': {
				loaders: ['@svgr/webpack'],
				as: '*.js'
			}
			// ...codeInspectorPlugin({
			// 	bundler: 'turbopack'
			// })
		},

		resolveExtensions: ['.mdx', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.json', 'css']
	},
	webpack: config => {
		config.module.rules.push({
			test: /\.svg$/i,
			use: [{ loader: '@svgr/webpack', options: { svgo: false } }]
		})

		return config
	},

	async headers() {
		return [
			{ source: '/', headers: securityHeaders },
			// HTML gets a nonce policy from src/proxy.ts. A second CSP would block hydration.
			...['/api/:path*', '/_next/static/:path*', '/_next/image', '/favicon.png', '/manifest.json'].map(source => ({
				source,
				headers: [{ key: 'Content-Security-Policy', value: contentSecurityPolicy }]
			})),
			{
				source: '/(.*)',
				headers: securityHeaders
			}
		]
	},

	async redirects() {
		const siteUrl = process.env.NEXT_PUBLIC_SITE_URL
		return [
			...(basePath && siteUrl?.startsWith('https://') && new URL(siteUrl).pathname === basePath
				? [{ source: '/', basePath: false as const, destination: siteUrl, permanent: false }]
				: []),
			{
				source: '/zh',
				destination: '/',
				permanent: true
			},
			{
				source: '/en',
				destination: '/',
				permanent: true
			}
		]
	}
}

export default nextConfig
