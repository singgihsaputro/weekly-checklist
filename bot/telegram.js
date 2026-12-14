// The Telegram side: reads webhook updates, answers through the Bot API, and
// sends the month-end recap. Commands and wording live in commands.js and
// messages.js; this file only moves messages in and out.

import { press, recapData, run } from './commands.js'
import { COMMANDS, monthlyRecap } from './messages.js'
import { lastDayOfMonth, parseUsers } from './parse.js'

// token -> the bot's @username, from getMe; kept for as long as the Worker is warm
const usernames = new Map()

const markup = (keyboard) =>
  keyboard?.length
    ? { reply_markup: { inline_keyboard: keyboard.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) } }
    : {}

// store: bot/store.js; users: "id:Sapaan,id:Sapaan"; today: () => YYYY-MM-DD;
// ai: bot/ai.js, optional
export function createBot({ store, token, api, users: spec, today, ai = null }) {
  const users = parseUsers(spec)
  // a bot token starts with the bot's own user id: "123456:ABC..."
  const botId = Number(String(token || '').split(':')[0]) || null
  const base = `${(api || 'https://api.telegram.org').replace(/\/+$/, '')}/bot${token}`
  const configured = Boolean(token && users.size)

  async function call(method, payload) {
    const res = await fetch(`${base}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const body = await res.json().catch(() => ({}))
    if (!body.ok) {
      const err = new Error(`telegram ${method}: ${body.description || res.status}`)
      err.description = body.description || ''
      throw err
    }
    return body.result
  }

  const send = (chatId, reply) =>
    call('sendMessage', {
      chat_id: chatId,
      text: reply.text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...markup(reply.keyboard),
    })

  async function edit(chatId, messageId, reply) {
    try {
      await call('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text: reply.text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...markup(reply.keyboard),
      })
    } catch (err) {
      // pressing "Muat ulang" on a checklist nobody changed is not an error
      if (!/message is not modified/i.test(err.description)) throw err
    }
  }

  const whoIs = (from) => users.get(String(from.id)) || from.first_name || 'Bapak/Ibu'

  async function remember(chatId, last) {
    if (last === undefined) return
    await store.set(`last:${chatId}`, last ?? '')
  }

  // The bot's own @username, asked of Telegram once per token and kept.
  async function myName() {
    if (!usernames.has(token)) {
      const me = await call('getMe', {}).catch(() => null)
      if (!me?.username) return null
      usernames.set(token, me.username)
    }
    return usernames.get(token)
  }

  // A group message's text when it is addressed to this bot, with the bot's
  // @mention taken out; null when it is people talking among themselves. As
  // a group admin, or with privacy mode off, the bot is sent every message in
  // the group, so "@Titis ..." or "/start@OtherBot" must not count as its own.
  async function addressed(msg) {
    const text = msg.text
    if (typeof text !== 'string') return null
    const name = await myName()
    const ours = (n) => !name || n.toLowerCase() === name.toLowerCase()
    const command = text.match(/^\/\w+(?:@(\w+))?/)
    if (command) return !command[1] || ours(command[1]) ? text : null
    const to = msg.reply_to_message?.from
    if (to?.is_bot && (to.id === botId || (to.username && ours(to.username)))) return text
    if (!name) return text.startsWith('@') ? text : null
    const mention = String.raw`(^|[^\w@])@${name}(?!\w)`
    if (!new RegExp(mention, 'i').test(text)) return null
    return text.replace(new RegExp(mention, 'gi'), '$1').replace(/[ \t]{2,}/g, ' ').trim()
  }

  async function handle(update) {
    if (!Number.isInteger(update?.update_id)) return
    const msg = update.message
    const cb = update.callback_query
    const from = msg?.from || cb?.from
    const chat = msg?.chat || cb?.message?.chat
    if (!from || !chat) return
    const private_ = chat.type === 'private'

    // In a group, only what is addressed to the bot: a /command, a mention of
    // it, or a reply to one of its messages. Everything else is people talking,
    // and is dropped here, before anything is read or written.
    let text = msg?.text
    if (msg && !private_) {
      text = await addressed(msg)
      // no text in the log: it shows that Telegram delivered a group message
      // and whether the bot took it for its own
      console.log(`telegram group message ${update.update_id}: ${text === null ? 'not for the bot' : 'for the bot'}`)
      if (text === null) return
    }

    // Telegram sends an update again when the answer was slow; run each once
    if (!(await store.firstTime(update.update_id))) return

    if (!users.has(String(from.id))) {
      if (cb) await call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Maaf, tombol ini bukan untuk Anda.' })
      else if (private_)
        await send(chat.id, {
          text: `Maaf, saya hanya melayani keluarga Pak Singgih. 🙏\nID Telegram Anda: <code>${from.id}</code>`,
        })
      return
    }

    const ctx = {
      store,
      today: today(),
      who: whoIs(from),
      last: Number(await store.get(`last:${chat.id}`)) || null,
      ai,
      // "typing…" while the AI thinks; nothing depends on it arriving
      typing: () => call('sendChatAction', { chat_id: chat.id, action: 'typing' }).catch(() => {}),
    }

    if (cb) {
      const out = await press(cb.data, ctx)
      if (out.edit && cb.message) await edit(chat.id, cb.message.message_id, out.edit)
      if (out.send) await send(chat.id, out.send)
      await call('answerCallbackQuery', { callback_query_id: cb.id, ...(out.toast && { text: out.toast }) })
      await remember(chat.id, out.last)
      return
    }

    if (typeof text !== 'string') {
      if (private_) await send(chat.id, { text: 'Maaf, saya baru bisa membaca pesan teks. 🙏' })
      return
    }
    const reply = await run(text, ctx)
    await send(chat.id, reply)
    await remember(chat.id, reply.last)
  }

  // after a failure, so nobody is left waiting on a reply that never comes
  async function apologise(update) {
    const chatId = update?.message?.chat?.id ?? update?.callback_query?.message?.chat?.id
    const from = update?.message?.from || update?.callback_query?.from
    if (chatId === undefined || !users.has(String(from?.id))) return
    if (update.callback_query) await call('answerCallbackQuery', { callback_query_id: update.callback_query.id })
    await send(chatId, { text: 'Maaf, ada gangguan saat memproses pesan tadi. Coba lagi sebentar lagi ya. 🙏' })
  }

  // The scheduler calls this every evening near the end of the month; it only
  // sends on the last day, and only once per month however often it is called.
  async function monthEnd({ date, month, force = false, dry = false } = {}) {
    if (!configured) return { skipped: 'telegram is not configured' }
    const day = date || today()
    if (!month && !force && !lastDayOfMonth(day)) return { skipped: 'not the last day of the month', date: day }
    const ym = month || day.slice(0, 7)
    const key = `recap:${ym}`
    if (!dry && !force && (await store.get(key))) return { skipped: 'already sent', month: ym }

    const data = await recapData(store, ym, '', day)
    const results = []
    for (const [chatId, name] of users) {
      const reply = monthlyRecap({ ...data, who: name || 'Bapak/Ibu', closing: true })
      if (dry) {
        results.push({ chat: chatId, text: reply.text })
        continue
      }
      try {
        await send(chatId, reply)
        results.push({ chat: chatId, sent: true })
      } catch (err) {
        // someone who never pressed Start cannot be messaged; the others still are
        console.error(err)
        results.push({ chat: chatId, error: err.message })
      }
    }
    if (!dry && results.some((r) => r.sent)) await store.set(key, new Date().toISOString())
    return { month: ym, results }
  }

  // one-off, from scripts/telegram-setup.mjs
  async function setup({ url, secret }) {
    await call('setWebhook', {
      url,
      secret_token: secret,
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: false,
    })
    await call('setMyCommands', { commands: COMMANDS })
    return call('getWebhookInfo', {})
  }

  return { handle, apologise, monthEnd, setup, call, configured }
}
