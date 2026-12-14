// Points the Telegram bot at the deployed app and sets its command menu.
// Run it once after the first deploy, and again if the address changes:
//
//   node scripts/telegram-setup.mjs https://weekly-checklist.<subdomain>.workers.dev
//
// Reads TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET from the environment or
// from .env.local; both must be the same values the deployed app has.
import { createBot } from '../bot/telegram.js'

try {
  process.loadEnvFile('.env.local')
} catch {}

const site = (process.argv[2] || process.env.APP_URL || '').trim().replace(/\/+$/, '')
const token = process.env.TELEGRAM_BOT_TOKEN?.trim()
const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim()

if (!/^https:\/\//.test(site) || !token || !secret) {
  console.error('usage: node scripts/telegram-setup.mjs https://<your app>')
  console.error('with TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET set (Telegram only calls https addresses)')
  process.exit(1)
}

const bot = createBot({ store: null, token, api: process.env.TELEGRAM_API, users: '', today: () => '' })
const me = await bot.call('getMe', {})
const info = await bot.setup({ url: `${site}/api/telegram/webhook`, secret })
console.log(`@${me.username} now sends its messages to ${info.url}`)
if (info.last_error_message) console.log(`Telegram's last delivery error: ${info.last_error_message}`)
console.log('Open the bot in Telegram and press Start. Whoever is not in TELEGRAM_USERS is told their ID.')
