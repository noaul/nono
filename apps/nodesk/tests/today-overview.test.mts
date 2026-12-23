import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import {
	filterTodayRows,
	summarizeOverview,
	summarizeTodayOverview
} from '../src/app/(home)/today-overview-model.ts'

const ok = (data: unknown) => ({ state: 'ok', data })

test('the today panel ranks urgent and actionable items first with exact deep links', () => {
	const snapshot = summarizeTodayOverview({
		generatedAt: '2026-10-01T19:00:00.000Z',
		notifications: ok({ unread: 5, urgent: 1 }),
		links: ok({ total: 20, unchecked: 4, broken: 0 }),
		backup: ok({ enabled: true, lastSuccessAt: '2026-10-01T18:00:00.000Z', lastFailureAt: '2026-10-01T19:00:00.000Z' })
	}, '/nodesk')

	const { rows } = snapshot
	assert.deepEqual(rows.map(row => [row.id, row.tone, row.actionable]), [
		['backup', 'critical', true],
		['notifications', 'warning', true],
		['links', 'ok', false]
	])
	assert.equal(rows[1].href, '/nodesk/?settings=notifications')
	assert.equal(rows[2].href, '/dashboard/links#bookmark-tools')
	assert.equal(rows[2].badge, '4 个未检测')
	assert.match(rows[2].subtitle, /4 个未检测/)
	// Unchecked bookmarks must never be described as all reachable/normal.
	assert.doesNotMatch(rows[2].subtitle, /均可访问|全部正常/)
	assert.equal(rows[0].href, '/nodesk/?settings=backups')
	assert.equal(snapshot.generatedAtLabel, '03:00')
	assert.deepEqual(snapshot.counts, { critical: 1, warning: 1, actionable: 2, unavailable: 0, total: 3 })
	assert.deepEqual(filterTodayRows(rows, 'pending').map(row => row.id), ['backup', 'notifications'])
	assert.equal(filterTodayRows(rows, 'all').length, 3)
})

test('unreadable blocks stay visible as muted rows, bookmark issues deep-link to health=issues, and backup failure is critical', () => {
	const rows = summarizeOverview({
		notifications: { state: 'unavailable', error: 'x' },
		links: ok({ total: 10, broken: 2, examples: [{ id: 1, name: '旧文档', url: 'https://old.example' }] }),
		backup: ok({ enabled: true, lastSuccessAt: '2026-09-01T00:00:00.000Z', lastFailureAt: '2026-09-02T00:00:00.000Z', lastError: 'WebDAV 401' })
	})
	const byId = Object.fromEntries(rows.map(row => [row.id, row]))
	assert.equal(byId.backup.tone, 'critical')
	assert.equal(byId.backup.subtitle, '最近一次自动备份失败：WebDAV 401')
	assert.equal(byId.notifications.tone, 'muted')
	assert.equal(byId.notifications.unavailable, true)
	assert.equal(byId.notifications.badge, '读取失败')
	assert.equal(byId.notifications.subtitle, '暂时无法读取')
	assert.equal(byId.links.tone, 'warning')
	assert.equal(byId.links.href, '/dashboard/links?health=issues#bookmark-tools')
	assert.equal(byId.links.subtitle, '2 个书签无法访问')
	assert.equal(byId.links.meta, '含：旧文档')
	assert.deepEqual(rows.slice(-1).map(row => row.tone), ['muted'])
	assert.equal(summarizeOverview(null).length, 3)
	assert.equal(summarizeTodayOverview(null).counts.unavailable, 3)
})

test('the workbench guards today overview behind admin auth, prevents refresh races, and supports filter switching', async () => {
	const workbench = await readFile(new URL('../src/app/(home)/ambient-workbench.tsx', import.meta.url), 'utf8')
	const auth = await readFile(new URL('../src/lib/auth.ts', import.meta.url), 'utf8')

	assert.match(auth, /session\.authenticated === true && session\.user\?\.role === 'admin'/)
	assert.match(workbench, /\{ id: 'today', label: '今日'/)
	assert.match(workbench, /fetch\('\/api\/admin\/overview'/)
	assert.match(workbench, /const request = \+\+overviewRequestRef\.current/)
	assert.match(workbench, /if \(request !== overviewRequestRef\.current\) return/)
	assert.match(workbench, /void loadNotifications\(\)\n\t\t\tvoid loadOverview\(false\)/)
	assert.match(workbench, /ambient-today-tabs/)
	assert.match(workbench, /setTodayFilter\('pending'\)/)
	assert.match(workbench, /setTodayFilter\('all'\)/)
	assert.match(workbench, /更新于/)
})

test('the English today view keeps the same destinations and reports unchecked bookmarks', () => {
	const raw = {
		links: ok({ total: 4, broken: 1, unchecked: 2 })
	}
	const { rows } = summarizeTodayOverview(raw, '/nodesk', (_, en) => en)
	assert.deepEqual(rows.map(row => row.href), summarizeOverview(raw, '/nodesk').map(row => row.href))
	assert.match(rows.find(row => row.id === 'links')!.subtitle, /2 unchecked/)
	assert.doesNotMatch(JSON.stringify(rows), /[\u4e00-\u9fff]/)
})
