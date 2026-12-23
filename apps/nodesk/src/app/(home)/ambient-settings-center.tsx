'use client'

import { Archive, Plus, Save, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { AmbientBackupCenter } from './ambient-backup-center'
import { AmbientNotificationCenter } from './ambient-notification-center'
import { normalizeWorkbenchHref, type WorkbenchAppEntry } from './ambient-workbench-settings'
import type { PetPrefs } from './desk-pet/desk-pet-prefs'

type Props = {
	open: boolean
	onClose: () => void
	quickEntriesVisible: boolean
	onQuickEntriesVisibleChange: (visible: boolean) => Promise<void>
	quickEntries: WorkbenchAppEntry[]
	onQuickEntriesChange: (entries: WorkbenchAppEntry[]) => Promise<void>
	initialTab?: SettingsTab
	pets: PetPrefs
	onPetChange: (id: keyof PetPrefs, visible: boolean) => void
}

export type SettingsTab = 'desktop' | 'notifications' | 'backups'
const SETTINGS_TABS: SettingsTab[] = ['desktop', 'notifications', 'backups']
const quickEntryIcons = [
	{ value: 'app-window', label: '应用' },
	{ value: 'bookmark', label: '书签' },
	{ value: 'wallet-cards', label: '资产' },
	{ value: 'star', label: '星标' },
	{ value: 'server-cog', label: '服务器' },
	{ value: 'github', label: 'GitHub' },
	{ value: 'globe', label: '网站' },
	{ value: 'link', label: '链接' }
]

export function AmbientSettingsCenter({ open, onClose, quickEntriesVisible, onQuickEntriesVisibleChange, quickEntries, onQuickEntriesChange, initialTab = 'desktop', pets, onPetChange }: Props) {
	const [tab, setTab] = useState<SettingsTab>(initialTab)
	const [savingVisibility, setSavingVisibility] = useState(false)
	const [savingEntries, setSavingEntries] = useState(false)
	const [draftEntries, setDraftEntries] = useState<WorkbenchAppEntry[]>(quickEntries)
	const [message, setMessage] = useState('')
	const [error, setError] = useState('')
	const [settingsDialog, setSettingsDialog] = useState<HTMLElement | null>(null)
	const onCloseRef = useRef(onClose)
	onCloseRef.current = onClose

	// The tab is chosen only as the dialog opens, so saving quick entries does not throw the user off it.
	const wasOpenRef = useRef(false)
	useEffect(() => {
		const opening = open && !wasOpenRef.current
		wasOpenRef.current = open
		if (opening) setTab(initialTab)
	}, [initialTab, open])

	useEffect(() => {
		if (open) setDraftEntries(quickEntries.map(entry => ({ ...entry })))
	}, [open, quickEntries])

	useEffect(() => {
		if (!open) return
		const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
		const focusable = () => Array.from(settingsDialog?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])') || [])
		focusable()[0]?.focus()
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				event.preventDefault()
				onCloseRef.current()
				return
			}
			if (event.key !== 'Tab') return
			const items = focusable()
			if (!items.length) return
			const first = items[0]
			const last = items[items.length - 1]
			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault()
				last.focus()
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault()
				first.focus()
			}
		}
		window.addEventListener('keydown', handleKeyDown)
		return () => {
			window.removeEventListener('keydown', handleKeyDown)
			previouslyFocused?.focus()
		}
	}, [open, settingsDialog])

	if (!open) return null

	// Inactive tabs leave the Tab order (roving tabindex), so the arrow keys are how the keyboard reaches them.
	const moveTab = (event: React.KeyboardEvent<HTMLDivElement>) => {
		const index = SETTINGS_TABS.indexOf(tab)
		const next = event.key === 'ArrowRight' ? SETTINGS_TABS[(index + 1) % SETTINGS_TABS.length]
			: event.key === 'ArrowLeft' ? SETTINGS_TABS[(index - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length]
				: event.key === 'Home' ? SETTINGS_TABS[0]
					: event.key === 'End' ? SETTINGS_TABS[SETTINGS_TABS.length - 1]
						: null
		if (!next) return
		event.preventDefault()
		setTab(next)
		event.currentTarget.querySelector<HTMLButtonElement>(`[data-tab='${next}']`)?.focus()
	}

	const updateVisibility = async (visible: boolean) => {
		if (savingVisibility) return
		setSavingVisibility(true)
		setMessage('')
		setError('')
		try {
			await onQuickEntriesVisibleChange(visible)
			setMessage('桌面设置已保存。')
		} catch (event) {
			setError(event instanceof Error ? event.message : '桌面设置保存失败。')
		} finally {
			setSavingVisibility(false)
		}
	}

	const updateEntry = <Key extends keyof WorkbenchAppEntry>(index: number, key: Key, value: WorkbenchAppEntry[Key]) => {
		setDraftEntries(current => current.map((entry, entryIndex) => entryIndex === index ? { ...entry, [key]: value } : entry))
	}

	const addEntry = () => {
		setDraftEntries(current => [...current, {
			id: `quick-${Date.now()}-${current.length + 1}`,
			label: '',
			url: '/',
			icon: 'app-window',
			openInNewTab: false
		}])
	}

	const saveEntries = async () => {
		if (savingEntries) return
		const entries: WorkbenchAppEntry[] = []
		for (const entry of draftEntries) {
			const label = entry.label.trim()
			const url = normalizeWorkbenchHref(entry.url, window.location.origin)
			if (!label || !url) {
				setError('请为每个快捷应用填写名称和有效的跳转链接。')
				return
			}
			entries.push({ ...entry, label, url })
		}
		setSavingEntries(true)
		setMessage('')
		setError('')
		try {
			await onQuickEntriesChange(entries)
			setDraftEntries(entries)
			setMessage('快捷应用已保存。')
		} catch (event) {
			setError(event instanceof Error ? event.message : '快捷应用保存失败。')
		} finally {
			setSavingEntries(false)
		}
	}

	return <div className='ambient-settings-backdrop' role='presentation' onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
		<section ref={setSettingsDialog} className='ambient-settings-dialog' role='dialog' aria-modal='true' aria-label='NoDesk 设置'>
			<header className='ambient-settings-header'>
				<div><span><Archive size={15} /> NoDesk</span><h2>设置</h2></div>
				<button type='button' onClick={onClose} aria-label='关闭设置'><X size={20} /></button>
			</header>

			<div className='ambient-settings-tabs' role='tablist' aria-label='设置分类' onKeyDown={moveTab}>
				<button type='button' role='tab' data-tab='desktop' aria-selected={tab === 'desktop'} tabIndex={tab === 'desktop' ? 0 : -1} className={tab === 'desktop' ? 'is-active' : ''} onClick={() => setTab('desktop')}>桌面</button>
				<button type='button' role='tab' data-tab='notifications' aria-selected={tab === 'notifications'} tabIndex={tab === 'notifications' ? 0 : -1} className={tab === 'notifications' ? 'is-active' : ''} onClick={() => setTab('notifications')}>通知中心</button>
				<button type='button' role='tab' data-tab='backups' aria-selected={tab === 'backups'} tabIndex={tab === 'backups' ? 0 : -1} className={tab === 'backups' ? 'is-active' : ''} onClick={() => setTab('backups')}>备份中心</button>
			</div>

			<div className='ambient-settings-body'>
				{message && <div className='ambient-settings-message is-success' role='status'>{message}</div>}
				{error && <div className='ambient-settings-message is-error' role='alert'>{error}</div>}

				{tab === 'desktop' && <section className='ambient-settings-section'>
					<div className='ambient-settings-section-copy'><h3>快捷应用</h3><p>入口显示在桌面右侧；手机上收在“更多”里。</p></div>
					<label className='ambient-settings-toggle'>
						<span><strong>显示应用快捷入口</strong><small>关闭后仍可从书签和各模块地址直接访问。</small></span>
						<input type='checkbox' checked={quickEntriesVisible} disabled={savingVisibility} onChange={event => void updateVisibility(event.target.checked)} />
						<i aria-hidden='true' />
					</label>

					<div className='ambient-quick-app-list'>
						{draftEntries.map((entry, index) => <div className='ambient-quick-app-row' key={entry.id}>
							<label><span>应用名称</span><input value={entry.label} maxLength={60} onChange={event => updateEntry(index, 'label', event.target.value)} /></label>
							<label className='ambient-quick-app-url'><span>跳转链接</span><input value={entry.url} maxLength={2048} placeholder='https://example.com 或 /path' onChange={event => updateEntry(index, 'url', event.target.value)} /></label>
							<label><span>图标</span><select value={entry.icon} onChange={event => updateEntry(index, 'icon', event.target.value)}>{quickEntryIcons.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
							<label className='ambient-quick-app-checkbox'><input type='checkbox' checked={entry.openInNewTab} onChange={event => updateEntry(index, 'openInNewTab', event.target.checked)} /><span>新标签页打开</span></label>
							<button type='button' className='ambient-quick-app-remove' onClick={() => setDraftEntries(current => current.filter((_, entryIndex) => entryIndex !== index))} aria-label={`删除快捷应用 ${entry.label || index + 1}`} title='删除快捷应用'><Trash2 size={16} /></button>
						</div>)}
					</div>
					<div className='ambient-quick-app-actions'>
						<button type='button' onClick={addEntry}><Plus size={16} />添加快捷应用</button>
						<button type='button' className='is-primary' disabled={savingEntries} onClick={() => void saveEntries()}><Save size={16} />{savingEntries ? '保存中...' : '保存快捷应用'}</button>
					</div>
				</section>}

				{tab === 'desktop' && <section className='ambient-settings-section'>
					<div className='ambient-settings-section-copy'><h3>桌面宠物</h3><p>两只都打开时，它们会打招呼、追逐和叠罗汉。只对当前浏览器生效。</p></div>
					<label className='ambient-settings-toggle'>
						<span><strong>显示 Nono</strong><small>小团子，会飞。</small></span>
						<input type='checkbox' checked={pets.nono} onChange={event => onPetChange('nono', event.target.checked)} />
						<i aria-hidden='true' />
					</label>
					<label className='ambient-settings-toggle'>
						<span><strong>显示 Momo</strong><small>橘猫，跳得高。</small></span>
						<input type='checkbox' checked={pets.momo} onChange={event => onPetChange('momo', event.target.checked)} />
						<i aria-hidden='true' />
					</label>
				</section>}

				{tab === 'notifications' && <AmbientNotificationCenter />}
				{tab === 'backups' && <AmbientBackupCenter />}
			</div>
		</section>
	</div>
}
