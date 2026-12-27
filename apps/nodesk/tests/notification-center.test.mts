import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { CHANNEL_TYPES, channelDraftFromChannel, channelPayload, emptyChannelDraft, isNotificationSource, NOTIFICATION_SOURCES_QUERY } from '../src/app/(home)/notification-center-model.ts'

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

test('the NoDesk settings center hosts the notification center with a deep link', async () => {
	const settings = await read('src/app/(home)/ambient-settings-center.tsx')
	const center = await read('src/app/(home)/ambient-notification-center.tsx')
	const workbench = await read('src/app/(home)/ambient-workbench.tsx')

	assert.match(settings, /<AmbientNotificationCenter \/>/)
	assert.match(settings, /通知中心/)
	assert.match(workbench, /requested === 'notifications'/)
	for (const route of ['/api/admin/notifications?limit=100', '/api/admin/notification-channels', '/api/admin/notification-deliveries', '/test', '/link-digest', '/api/admin/notifications/mark-all-read']) {
		assert.ok(center.includes(route), `notification center calls ${route}`)
	}
})

test('the notification center and island request only supported sources', async () => {
	const center = await read('src/app/(home)/ambient-notification-center.tsx')
	const workbench = await read('src/app/(home)/ambient-workbench.tsx')
	assert.equal(NOTIFICATION_SOURCES_QUERY, 'sources=links,nodesk,backup')
	assert.equal(isNotificationSource('links'), true)
	assert.equal(isNotificationSource('nostar'), false)
	assert.equal(isNotificationSource('nomoney'), false)
	assert.equal(isNotificationSource('yumi'), false)
	for (const source of [center, workbench]) {
		assert.match(source, /notifications\?limit=100&\$\{NOTIFICATION_SOURCES_QUERY\}/)
		assert.match(source, /notifications\/mark-all-read\?[^\n]*NOTIFICATION_SOURCES_QUERY/)
	}
})

test('channel drafts never echo stored secrets and keep them when left blank', () => {
	const draft = channelDraftFromChannel({
		id: 3, type: 'telegram', name: 'TG', enabled: true, minSeverity: 'critical',
		config: { botToken: '', botTokenSet: true, chatId: '42' }, lastSuccessAt: null, lastError: null
	})
	assert.deepEqual(draft, { id: 3, type: 'telegram', name: 'TG', minSeverity: 'critical', linkDigest: false, config: { botToken: '', chatId: '42' }, secretsSet: { botToken: true } })
	assert.deepEqual(channelPayload(draft), { name: 'TG', minSeverity: 'critical', linkDigest: false, config: { botToken: '', chatId: '42' } })
	assert.equal(channelPayload({ ...draft, linkDigest: true }).linkDigest, true)
	assert.equal(channelDraftFromChannel({ id: 4, type: 'bark', name: 'B', enabled: true, minSeverity: 'warning', linkDigest: true, config: { url: '' }, lastSuccessAt: null, lastError: null }).linkDigest, true)
})

test('channel payloads trim values, default the name and omit an empty SMTP port', () => {
	const email = { ...emptyChannelDraft('email'), config: { host: ' smtp.example.com ', port: '', to: 'me@example.com' } }
	assert.deepEqual(channelPayload(email), {
		name: CHANNEL_TYPES.email.label,
		minSeverity: 'warning',
		linkDigest: false,
		config: { host: 'smtp.example.com', user: '', password: '', from: '', to: 'me@example.com' }
	})
	assert.equal(channelPayload({ ...email, config: { ...email.config, port: '465' } }).config.port, 465)
	assert.deepEqual(emptyChannelDraft('bark').config, {})
})

test('Cloudflare has no email channel, link feed or digest settings', async () => {
	const old = process.env.NEXT_PUBLIC_DEPLOYMENT_TARGET
	try {
		process.env.NEXT_PUBLIC_DEPLOYMENT_TARGET = 'cloudflare'
		const model = await import(new URL('../src/app/(home)/notification-center-model.ts?cloudflare', import.meta.url).href)
		assert.equal(model.NOTIFICATION_SOURCES_QUERY, 'sources=nodesk,backup')
		assert.equal(model.isNotificationSource('links'), false)
		assert.equal(model.availableChannelTypes.includes('email'), false)
		assert.equal(model.channelPayload({ ...model.emptyChannelDraft('bark'), linkDigest: true }).linkDigest, false)
	} finally {
		if (old === undefined) delete process.env.NEXT_PUBLIC_DEPLOYMENT_TARGET
		else process.env.NEXT_PUBLIC_DEPLOYMENT_TARGET = old
	}
})
