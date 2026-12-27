import { execFileSync } from 'node:child_process'

execFileSync('opennextjs-cloudflare', ['build'], {
	stdio: 'inherit',
	shell: process.platform === 'win32',
	env: { ...process.env, NEXT_PUBLIC_DEPLOYMENT_TARGET: 'cloudflare' }
})
