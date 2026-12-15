import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import {
	filterTodayRows,
	formatMoney,
	selectUrgentDueBucket,
	summarizeOverview,
	summarizeTodayOverview
} from '../src/app/(home)/today-overview-model.ts'

const ok = (data: unknown) => ({ state: 'ok', data })

test('the today panel ranks urgent and actionable items first with exact deep links', () => {
	const snapshot = summarizeTodayOverview({
		generatedAt: '2026-10-01T19:00:00.000Z',
		notifications: ok({ unread: 5, urgent: 1 }),
		nomoney: ok({
			due: { buckets: { overdue: 1, today: 0, week: 1, month: 0 }, next: [{ name: '主卡', daysLeft: -2 }] },
			spending: { predictedMonthly: { currency: 'CNY', amountMinorUnits: 15000, complete: true } }
		}),
		links: ok({ total: 20, unchecked: 4, broken: 0 }),
		nostar: ok({ unreadReleases: 3 }),
		backup: ok({ enabled: true, lastSuccessAt: '2026-10-01T19:00:00.000Z', lastFailureAt: null, lastError: null })
	}, '/nodesk')

	const { rows } = snapshot
	assert.deepEqual(rows.map(row => [row.id, row.tone, row.actionable]), [
		['nomoney', 'critical', true],
		['notifications', 'warning', true],
		['nostar', 'ok', true],
		['links', 'ok', false],
		['backup', 'ok', false]
	])
	assert.equal(rows[0].subtitle, `1 项逾期，1 项 7 天内到期 · 最近：主卡（已逾期 2 天） · 每月约 ${formatMoney(15000, 'CNY')}`)
	assert.equal(rows[0].href, '/nomoney/dashboard?due=overdue')
	assert.equal(rows[1].href, '/nodesk/?settings=notifications')
	assert.equal(rows[2].href, '/nostar/?view=releases&show=unread')
	assert.equal(rows[3].href, '/admin/links#bookmark-tools')
	assert.equal(rows[3].badge, '4 个未检测')
	assert.match(rows[3].subtitle, /4 个未检测/)
	// Unchecked bookmarks must never be described as all reachable/normal.
	assert.doesNotMatch(rows[3].subtitle, /均可访问|全部正常/)
	assert.match(rows[4].subtitle, /^自动备份已开启，最近成功 10\/2/)
	assert.equal(snapshot.generatedAtLabel, '03:00')
	assert.deepEqual(snapshot.counts, { critical: 1, warning: 1, actionable: 3, unavailable: 0, total: 5 })
	assert.deepEqual(filterTodayRows(rows, 'pending').map(row => row.id), ['nomoney', 'notifications', 'nostar'])
	assert.equal(filterTodayRows(rows, 'all').length, 5)
})

test('NoMoney links follow urgency order overdue > today > week > month and fall back to base path', () => {
	assert.equal(selectUrgentDueBucket({ overdue: 1, today: 2, week: 3, month: 4 }), 'overdue')
	assert.equal(selectUrgentDueBucket({ overdue: 0, today: 1, week: 3, month: 4 }), 'today')
	assert.equal(selectUrgentDueBucket({ overdue: 0, today: 0, week: 2, month: 4 }), 'week')
	assert.equal(selectUrgentDueBucket({ overdue: 0, today: 0, week: 0, month: 1 }), 'month')
	assert.equal(selectUrgentDueBucket({ overdue: 0, today: 0, week: 0, month: 0 }), null)

	const cases = [
		{ buckets: { overdue: 0, today: 1, week: 2, month: 0 }, href: '/nomoney/dashboard?due=today', tone: 'warning' },
		{ buckets: { overdue: 0, today: 0, week: 2, month: 1 }, href: '/nomoney/dashboard?due=week', tone: 'warning' },
		{ buckets: { overdue: 0, today: 0, week: 0, month: 1 }, href: '/nomoney/dashboard?due=month', tone: 'ok' },
		{ buckets: { overdue: 0, today: 0, week: 0, month: 0 }, href: '/nomoney/dashboard', tone: 'ok' }
	] as const

	for (const entry of cases) {
		const row = summarizeOverview({ nomoney: ok({ due: { buckets: entry.buckets, next: [] } }) }).find(item => item.id === 'nomoney')!
		assert.equal(row.href, entry.href)
		assert.equal(row.tone, entry.tone)
	}
})

test('unreadable blocks stay visible as muted rows, bookmark issues deep-link to health=issues, and backup failure is critical', () => {
	const rows = summarizeOverview({
		notifications: { state: 'unavailable', error: 'x' },
		nomoney: ok({ due: { buckets: {}, next: [] } }),
		links: ok({ total: 10, broken: 2, examples: [{ id: 1, name: '旧文档', url: 'https://old.example' }] }),
		nostar: ok({ unreadReleases: 0 }),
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
	assert.equal(byId.links.href, '/admin/links?health=issues#bookmark-tools')
	assert.equal(byId.links.subtitle, '2 个书签无法访问')
	assert.equal(byId.links.meta, '含：旧文档')
	assert.equal(byId.nostar.href, '/nostar/')
	assert.equal(byId.nostar.actionable, false)
	assert.equal(byId.nomoney.href, '/nomoney/dashboard')
	assert.equal(byId.nomoney.subtitle, '30 天内没有到期项目')
	assert.equal(byId.yumi, undefined)
	assert.deepEqual(rows.slice(-1).map(row => row.tone), ['muted'])
	assert.equal(summarizeOverview(null).length, 5)
	assert.equal(summarizeTodayOverview(null).counts.unavailable, 5)
})

test('items due in 8 to 30 days, including domains, remain visible and link to due=month', () => {
	for (const daysLeft of [8, 19, 30]) {
		const due = { buckets: { overdue: 0, today: 0, week: 0, month: 1 }, next: [{ assetType: 'domain', name: 'example.com', daysLeft }] }
		const rows = summarizeOverview({
			nomoney: ok({ due, assetCounts: { phones: 1, subscriptions: 2, domains: 3 } }),
			yumi: ok({ due, status: { overall: 'major_outage', down: ['tokyo'] } })
		})
		const row = rows.find(row => row.id === 'nomoney')!
		assert.match(row.subtitle, /1 项 8～30 天内到期/)
		assert.ok(row.subtitle.includes(`最近：example.com（${daysLeft} 天后到期）`))
		assert.doesNotMatch(row.subtitle, /没有到期项目/)
		assert.equal(row.href, '/nomoney/dashboard?due=month')
		assert.equal(row.tone, 'ok')
		assert.equal(row.actionable, true)
		assert.equal(rows.some(item => (item.id as string) === 'yumi'), false)
	}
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
		links: ok({ total: 4, broken: 1, unchecked: 2 }),
		nomoney: ok({ due: { buckets: { week: 1 }, next: [{ name: 'Cloud', daysLeft: 2 }] } }),
		nostar: ok({ unreadReleases: 3 })
	}
	const { rows } = summarizeTodayOverview(raw, '/nodesk', (_, en) => en)
	assert.deepEqual(rows.map(row => row.href), summarizeOverview(raw, '/nodesk').map(row => row.href))
	assert.match(rows.find(row => row.id === 'links')!.subtitle, /2 unchecked/)
	assert.match(rows.find(row => row.id === 'nomoney')!.subtitle, /Cloud \(Due in 2d\)/)
	assert.doesNotMatch(JSON.stringify(rows), /[\u4e00-\u9fff]/)
})
