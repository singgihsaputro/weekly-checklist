// Local development without a public address: asks Telegram for new updates
// and posts each one to the local server's webhook, as Telegram itself would.
//
//   npm run dev          # one terminal
//   npm run bot:poll     # another
//
// Telegram delivers either to a webhook or by polling, never both, so this
// removes the webhook first. Run scripts/telegram-setup.mjs again afterwards
// to give the deployed app its messages back.
import { createBot } from '../bot/telegram.js'

try {
  process.loadEnvFile('.env.local')
} catch {}

const token = process.env.TELEGRAM_BOT_TOKEN?.trim()
const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim()
const local = `http://localhost:${process.env.PORT || 3001}/api/telegram/webhook`
if (!token || !secret) {
  console.error('set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET in .env.local first')
  process.exit(1)
}

const bot = createBot({ store: null, token, api: process.env.TELEGRAM_API, users: '', today: () => '' })
await bot.call('deleteWebhook', { drop_pending_updates: false })
console.log(`polling Telegram, forwarding to ${local} (Ctrl+C to stop)`)

let offset = 0
for (;;) {
  let updates = []
  try {
    updates = await bot.call('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'callback_query'] })
  } catch (err) {
    console.error(err.message)
    await new Promise((r) => setTimeout(r, 3000))
    continue
  }
  for (const update of updates) {
    offset = update.update_id + 1
    const res = await fetch(local, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
      body: JSON.stringify(update),
    }).catch((err) => ({ status: err.message }))
    console.log(`update ${update.update_id} -> ${res.status}`)
  }
}
