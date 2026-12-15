export type TodayTone = 'ok' | 'warning' | 'critical' | 'muted'
export type TodayFilter = 'all' | 'pending'
export type TodayDueBucket = 'overdue' | 'today' | 'week' | 'month'

export type TodayRow = {
	id: 'notifications' | 'nomoney' | 'links' | 'nostar' | 'backup'
	title: string
	subtitle: string
	href: string
	tone: TodayTone
	badge: string
	actionLabel: string
	actionable: boolean
	unavailable: boolean
	meta?: string
}

export type TodayOverviewCounts = {
	critical: number
	warning: number
	actionable: number
	unavailable: number
	total: number
}

export type TodayOverviewSnapshot = {
	rows: TodayRow[]
	generatedAt: string | null
	generatedAtLabel: string
	counts: TodayOverviewCounts
}

type Block = { state: 'ok'; data: Record<string, unknown> } | { state: 'unavailable'; error?: string }

type DueBuckets = { overdue?: number; today?: number; week?: number; month?: number }
type DueItem = { name?: string; daysLeft?: number }

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {})
const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0)
const signedNumber = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

function block(value: unknown): Block {
	const entry = record(value)
	return entry.state === 'ok' ? { state: 'ok', data: record(entry.data) } : { state: 'unavailable' }
}

type Copy = (zh: string, en: string) => string

function daysLabel(days: number, copy: Copy) {
	if (days < 0) return copy(`已逾期 ${-days} 天`, `${-days}d overdue`)
	if (days === 0) return copy('今天到期', 'Due today')
	return copy(`${days} 天后到期`, `Due in ${days}d`)
}

export function selectUrgentDueBucket(buckets: DueBuckets): TodayDueBucket | null {
	if (count(buckets.overdue) > 0) return 'overdue'
	if (count(buckets.today) > 0) return 'today'
	if (count(buckets.week) > 0) return 'week'
	if (count(buckets.month) > 0) return 'month'
	return null
}

function dueSummary(due: Record<string, unknown>, copy: Copy) {
	const buckets = record(due.buckets) as DueBuckets
	const next = (Array.isArray(due.next) ? due.next : []).map(record) as DueItem[]
	const overdue = count(buckets.overdue)
	const today = count(buckets.today)
	const week = count(buckets.week)
	const month = count(buckets.month)
	const urgentBucket = selectUrgentDueBucket(buckets)
	const parts = [
		overdue ? copy(`${overdue} 项逾期`, `${overdue} overdue`) : '',
		today ? copy(`${today} 项今天到期`, `${today} due today`) : '',
		week ? copy(`${week} 项 7 天内到期`, `${week} due in 1–7 days`) : '',
		month ? copy(`${month} 项 8～30 天内到期`, `${month} due in 8–30 days`) : ''
	].filter(Boolean)
	const first = next[0]
	const firstLabel = first?.name ? copy(`最近：${first.name}（${daysLabel(signedNumber(first.daysLeft), copy)}）`, `${first.name} (${daysLabel(signedNumber(first.daysLeft), copy)})`) : ''

	const href = urgentBucket ? `/nomoney/dashboard?due=${urgentBucket}` : '/nomoney/dashboard'
	const tone: TodayTone = overdue ? 'critical' : today || week ? 'warning' : 'ok'
	const badge = urgentBucket === 'overdue'
		? copy(`${overdue} 项逾期`, `${overdue} overdue`)
		: urgentBucket === 'today'
			? copy(`${today} 项今天到期`, `${today} due today`)
			: urgentBucket === 'week'
				? copy(`${week} 项 7 天内`, `${week} within 7d`)
				: urgentBucket === 'month'
					? copy(`${month} 项 30 天内`, `${month} within 30d`)
					: copy('无近期到期', 'None due')
	const actionLabel = urgentBucket === 'overdue'
		? copy('处理逾期', 'Review overdue')
		: urgentBucket === 'today'
			? copy('查看今天', 'View today')
			: urgentBucket === 'week'
				? copy('查看本周', 'Next 7 days')
				: urgentBucket === 'month'
					? copy('查看到期', 'View renewals')
					: copy('打开总览', 'Open dashboard')

	return {
		text: parts.length ? [parts.join(copy('，', ', ')), firstLabel].filter(Boolean).join(' · ') : copy('30 天内没有到期项目', 'Nothing due within 30 days'),
		href,
		tone,
		badge,
		actionLabel,
		actionable: urgentBucket !== null
	}
}

export function formatMoney(amountMinorUnits: number, currency: string) {
	try {
		return new Intl.NumberFormat('zh-CN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(amountMinorUnits / 100)
	} catch {
		return `${(amountMinorUnits / 100).toFixed(2)} ${currency}`
	}
}

function formatShanghaiDate(value: unknown) {
	if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return ''
	return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' }).format(new Date(value))
}

export function formatShanghaiTime(value: unknown) {
	if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return ''
	return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Shanghai' }).format(new Date(value))
}

function sortRowsByPriority(rows: TodayRow[]): TodayRow[] {
	const rank = (row: TodayRow) => {
		if (row.tone === 'critical') return 0
		if (row.tone === 'warning') return 1
		if (row.tone === 'ok' && row.actionable) return 2
		if (row.tone === 'ok') return 3
		return 4
	}
	return rows
		.map((row, index) => ({ row, index }))
		.sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
		.map(entry => entry.row)
}

export function filterTodayRows(rows: TodayRow[], filter: TodayFilter): TodayRow[] {
	if (filter === 'pending') return rows.filter(row => row.actionable)
	return rows
}

/**
 * Turns /api/admin/overview into structured rows, counts and refresh metadata for the NoDesk "today" panel.
 * Worst news appears first; any block NoNo could not read stays visible as an unavailable muted row.
 */
export function summarizeTodayOverview(raw: unknown, basePath = '', copy: Copy = zh => zh): TodayOverviewSnapshot {
	const overview = record(raw)
	const rows: TodayRow[] = []
	const unavailable = (id: TodayRow['id'], title: string, href: string, actionLabel: string) => rows.push({
		id,
		title,
		subtitle: copy('暂时无法读取', 'Temporarily unavailable'),
		href,
		tone: 'muted',
		badge: copy('读取失败', 'Unavailable'),
		actionLabel,
		actionable: false,
		unavailable: true
	})

	const notifications = block(overview.notifications)
	if (notifications.state === 'ok') {
		const unread = count(notifications.data.unread)
		const urgent = count(notifications.data.urgent)
		rows.push({
			id: 'notifications',
			title: copy('通知', 'Notifications'),
			subtitle: unread ? copy(`${unread} 条未读${urgent ? `，其中 ${urgent} 条需要处理` : ''}`, `${unread} unread${urgent ? `, ${urgent} need attention` : ''}`) : copy('没有未读通知', 'No unread notifications'),
			href: `${basePath}/?settings=notifications`,
			tone: urgent ? 'warning' : 'ok',
			badge: urgent ? copy(`${urgent} 条重要`, `${urgent} urgent`) : unread ? copy(`${unread} 条未读`, `${unread} unread`) : copy('无未读', 'All read'),
			actionLabel: unread ? copy('处理通知', 'Review') : copy('查看通知', 'Notifications'),
			actionable: unread > 0 || urgent > 0,
			unavailable: false
		})
	} else unavailable('notifications', copy('通知', 'Notifications'), `${basePath}/?settings=notifications`, copy('查看通知', 'Notifications'))

	const nomoney = block(overview.nomoney)
	if (nomoney.state === 'ok') {
		const due = dueSummary(record(nomoney.data.due), copy)
		const monthly = record(record(nomoney.data.spending).predictedMonthly)
		const spend = typeof monthly.amountMinorUnits === 'number' && typeof monthly.currency === 'string'
			? `${copy('每月约', 'Monthly estimate')} ${formatMoney(monthly.amountMinorUnits, monthly.currency)}${monthly.complete === false ? copy('（部分币种未换算）', ' (partial conversion)') : ''}`
			: ''
		rows.push({
			id: 'nomoney',
			title: 'NoMoney',
			subtitle: [due.text, spend].filter(Boolean).join(' · '),
			href: due.href,
			tone: due.tone,
			badge: due.badge,
			actionLabel: due.actionLabel,
			actionable: due.actionable,
			unavailable: false
		})
	} else unavailable('nomoney', 'NoMoney', '/nomoney/dashboard', copy('打开总览', 'Open dashboard'))

	const links = block(overview.links)
	if (links.state === 'ok') {
		const total = count(links.data.total)
		const broken = count(links.data.broken)
		const unchecked = count(links.data.unchecked)
		const examples = (Array.isArray(links.data.examples) ? links.data.examples : [])
			.map(record)
			.map(item => typeof item.name === 'string' ? item.name.trim() : '')
			.filter(Boolean)
			.slice(0, 2)
		const subtitle = broken
			? copy(`${broken} 个书签无法访问${unchecked > 0 ? `，另有 ${unchecked} 个未检测` : ''}`, `${broken} unreachable${unchecked ? `, ${unchecked} unchecked` : ''}`)
			: total === 0
				? copy('还没有收藏书签', 'No bookmarks yet')
				: unchecked > 0
					? copy(`暂未发现异常 · ${unchecked} 个未检测（共 ${total} 个）`, `No issues found · ${unchecked} of ${total} unchecked`)
					: copy(`共 ${total} 个书签，暂未发现检测异常`, `${total} bookmarks · no detected issues`)
		rows.push({
			id: 'links',
			title: copy('书签', 'Bookmarks'),
			subtitle,
			href: broken ? '/admin/links?health=issues#bookmark-tools' : '/admin/links#bookmark-tools',
			tone: broken ? 'warning' : 'ok',
			badge: broken ? copy(`${broken} 项异常`, `${broken} issues`) : total > 0 ? (unchecked > 0 ? copy(`${unchecked} 个未检测`, `${unchecked} unchecked`) : copy('未见异常', 'No issues found')) : copy('暂无书签', 'No bookmarks'),
			actionLabel: broken ? copy('排查异常', 'Review issues') : copy('管理书签', 'Manage'),
			actionable: broken > 0,
			unavailable: false,
			...(broken && examples.length ? { meta: copy(`含：${examples.join('、')}`, `${examples.join(', ')}`) } : {})
		})
	} else unavailable('links', copy('书签', 'Bookmarks'), '/admin/links', copy('打开书签', 'Open bookmarks'))

	const nostar = block(overview.nostar)
	if (nostar.state === 'ok') {
		const releases = count(nostar.data.unreadReleases)
		rows.push({
			id: 'nostar',
			title: 'NoStar',
			subtitle: releases ? copy(`${releases} 个新 Release 未读`, `${releases} unread releases`) : copy('没有未读 Release', 'No unread releases'),
			href: releases ? '/nostar/?view=releases&show=unread' : '/nostar/',
			tone: 'ok',
			badge: releases ? copy(`${releases} 条未读`, `${releases} unread`) : copy('无未读', 'All read'),
			actionLabel: releases ? copy('查看未读', 'View unread') : copy('打开 NoStar', 'Open NoStar'),
			actionable: releases > 0,
			unavailable: false
		})
	} else unavailable('nostar', 'NoStar', '/nostar/', copy('打开 NoStar', 'Open NoStar'))

	const backup = block(overview.backup)
	if (backup.state === 'ok') {
		const lastSuccess = formatShanghaiDate(backup.data.lastSuccessAt)
		const failedAfterSuccess = typeof backup.data.lastFailureAt === 'string'
			&& (!backup.data.lastSuccessAt || Date.parse(backup.data.lastFailureAt) > Date.parse(String(backup.data.lastSuccessAt)))
		const enabled = Boolean(backup.data.enabled)
		const subtitle = failedAfterSuccess
			? `${copy('最近一次自动备份失败', 'Last automatic backup failed')}${backup.data.lastError ? `：${String(backup.data.lastError)}` : ''}`
			: enabled
				? (lastSuccess ? copy(`自动备份已开启，最近成功 ${lastSuccess}`, `Last successful backup ${lastSuccess}`) : copy('自动备份已开启，尚未成功运行', 'Waiting for the first successful backup'))
				: copy('自动备份未开启', 'Automatic backups are off')
		rows.push({
			id: 'backup',
			title: copy('备份', 'Backups'),
			subtitle,
			href: `${basePath}/?settings=backups`,
			tone: failedAfterSuccess ? 'critical' : enabled ? 'ok' : 'warning',
			badge: failedAfterSuccess ? copy('备份失败', 'Failed') : enabled ? (lastSuccess ? copy('正常', 'OK') : copy('待运行', 'Waiting')) : copy('未开启', 'Off'),
			actionLabel: failedAfterSuccess ? copy('排查备份', 'Review failure') : enabled ? copy('备份设置', 'Settings') : copy('去开启', 'Enable'),
			actionable: failedAfterSuccess || !enabled,
			unavailable: false
		})
	} else unavailable('backup', copy('备份', 'Backups'), `${basePath}/?settings=backups`, copy('备份设置', 'Settings'))

	const sorted = sortRowsByPriority(rows)
	const generatedAt = typeof overview.generatedAt === 'string' && !Number.isNaN(Date.parse(overview.generatedAt))
		? overview.generatedAt
		: null

	return {
		rows: sorted,
		generatedAt,
		generatedAtLabel: generatedAt ? formatShanghaiTime(generatedAt) : '',
		counts: {
			critical: sorted.filter(row => row.tone === 'critical').length,
			warning: sorted.filter(row => row.tone === 'warning').length,
			actionable: sorted.filter(row => row.actionable).length,
			unavailable: sorted.filter(row => row.unavailable).length,
			total: sorted.length
		}
	}
}

/**
 * Turns /api/admin/overview into the rows of the NoDesk "today" panel, worst news first.
 * Any block NoNo could not read becomes a muted row rather than disappearing.
 */
export function summarizeOverview(raw: unknown, basePath = ''): TodayRow[] {
	return summarizeTodayOverview(raw, basePath).rows
}
