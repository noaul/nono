import assert from 'node:assert/strict'
import test from 'node:test'
import { appDockEntries, normalizeWorkbenchNavigation } from '../src/app/(home)/ambient-workbench-settings.ts'

test('NoDesk only shows NoNo in the app dock by default', () => {
	assert.deepEqual(appDockEntries(normalizeWorkbenchNavigation(null).entries).map(entry => entry.url), ['/'])
})

test('NoDesk removes old app shortcuts and migrates saved bookmark management links', () => {
	const origin = 'http://localhost:3000'
	const navigationEntries = [
		{ id: 'clipper', label: 'Clipper', url: '/clipper/?clip=1' },
		{ id: 'assets', label: 'Assets', url: '/NoMoney?x=1' },
		{ id: 'stars', label: 'Stars', url: `${origin}/nostar/` },
		{ id: 'domains', label: 'Domains', url: '/%79umi/domains?q=a' },
		{ id: 'personal', label: 'Personal', url: '/yumiko' },
		{ id: 'external', label: 'External', url: 'https://example.com/nostar' },
		{ id: 'bookmarks', label: 'Bookmarks', url: '/admin/links?health=issues#bookmark-tools' },
		{ id: 'platform', label: 'Platform', url: '/admin' }
	]
	for (const navigationEntriesVersion of [3, 5]) {
		const { entries } = normalizeWorkbenchNavigation({ navigationEntriesVersion, navigationEntries }, origin)
		assert.deepEqual(entries.map(entry => entry.url), [
			'/yumiko', 'https://example.com/nostar', '/dashboard/links?health=issues#bookmark-tools', '/admin'
		])
	}
})
