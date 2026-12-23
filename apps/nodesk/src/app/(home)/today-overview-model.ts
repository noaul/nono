export type TodayTone = 'ok' | 'warning' | 'critical' | 'muted'
export type TodayFilter = 'all' | 'pending'

export type TodayRow = {
	id: 'notifications' | 'links' | 'backup'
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


const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {})
const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0)

function block(value: unknown): Block {
	const entry = record(value)
	return entry.state === 'ok' ? { state: 'ok', data: record(entry.data) } : { state: 'unavailable' }
}

type Copy = (zh: string, en: string) => string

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
			href: broken ? '/dashboard/links?health=issues#bookmark-tools' : '/dashboard/links#bookmark-tools',
			tone: broken ? 'warning' : 'ok',
			badge: broken ? copy(`${broken} 项异常`, `${broken} issues`) : total > 0 ? (unchecked > 0 ? copy(`${unchecked} 个未检测`, `${unchecked} unchecked`) : copy('未见异常', 'No issues found')) : copy('暂无书签', 'No bookmarks'),
			actionLabel: broken ? copy('排查异常', 'Review issues') : copy('管理书签', 'Manage'),
			actionable: broken > 0,
			unavailable: false,
			...(broken && examples.length ? { meta: copy(`含：${examples.join('、')}`, `${examples.join(', ')}`) } : {})
		})
	} else unavailable('links', copy('书签', 'Bookmarks'), '/dashboard/links', copy('打开书签', 'Open bookmarks'))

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
