export type WorkbenchAppEntry = {
	id: string
	label: string
	url: string
	icon: string
	openInNewTab: boolean
}

export type WorkbenchNavigation = {
	quickEntriesVisible: boolean
	entries: WorkbenchAppEntry[]
}

// Older saved shortcuts may still point to these same-origin routes.
const RETIRED_APP_ROUTE = /^\/+(?:clipper|nomoney|nostar|yumi)(?:\/|$)/i

function record(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function normalizeWorkbenchHref(value: unknown, origin: string): string | null {
	if (typeof value !== 'string') return null
	const text = value.trim()
	const relative = text.startsWith('/') && !text.startsWith('//')
	try {
		const url = relative ? new URL(text, origin) : new URL(text)
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
		if (url.origin !== origin) return relative ? null : url.href
		const path = decodeURIComponent(url.pathname).replaceAll('\\', '/')
		if (RETIRED_APP_ROUTE.test(path)) return null
		if (path === '/admin/links' || path === '/admin/links/') url.pathname = '/dashboard/links'
		return relative ? `${url.pathname}${url.search}${url.hash}` : url.href
	} catch {
		return null
	}
}

export function normalizeWorkbenchNavigation(settings: unknown, origin = 'https://noaul.com'): WorkbenchNavigation {
	const source = record(settings)
	const workbench = record(source?.nodeskWorkbench)
	const savedEntries = Array.isArray(source?.navigationEntries) ? source.navigationEntries : []
	const savedVersion = Number(source?.navigationEntriesVersion || 0)
	const entries = savedEntries.flatMap((value, index) => {
		const entry = record(value)
		const label = typeof entry?.label === 'string' ? entry.label.trim().slice(0, 60) : ''
		const url = normalizeWorkbenchHref(entry?.url, origin)
		if (!label || !url || entry?.enabled === false) return []
		if (savedVersion < 5 && entry?.id === 'home' && url === '/') return []
		return [{
			id: typeof entry?.id === 'string' && entry.id.trim() ? entry.id.trim().slice(0, 80) : `entry-${index + 1}`,
			label,
			url,
			icon: typeof entry?.icon === 'string' && entry.icon.trim() ? entry.icon.trim().slice(0, 40) : 'link',
			openInNewTab: entry?.openInNewTab === true
		}]
	})
	return {
		quickEntriesVisible: typeof workbench?.quickEntriesVisible === 'boolean' ? workbench.quickEntriesVisible : true,
		entries
	}
}

export const NONO_APP_ENTRY: WorkbenchAppEntry = { id: 'nono', label: 'NoNo', url: '/', icon: 'bookmark', openInNewTab: false }

/** The app dock always leads with the NoNo homepage, unless a saved shortcut already opens it. */
export function appDockEntries(entries: WorkbenchAppEntry[]): WorkbenchAppEntry[] {
	const hasNoNo = entries.some(entry => entry.id === NONO_APP_ENTRY.id || entry.url === '/')
	return hasNoNo ? entries : [NONO_APP_ENTRY, ...entries]
}
