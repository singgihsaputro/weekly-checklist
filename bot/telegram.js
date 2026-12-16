// The Telegram side: reads webhook updates, answers through the Bot API, and
// sends the month-end recap. Commands and wording live in commands.js and
// messages.js; this file only moves messages in and out.

import { press, recapData, run } from './commands.js'
import { COMMANDS, esc, monthlyRecap, reminderAlert } from './messages.js'
import { dayOfWeek, lastDayOfMonth, parseUsers, toMinutes } from './parse.js'

// token -> the bot's @username, from getMe; kept for as long as the Worker is warm
const usernames = new Map()

const markup = (keyboard) =>
  keyboard?.length
    ? { reply_markup: { inline_keyboard: keyboard.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) } }
    : {}

// A reminder still goes out up to this many minutes late (the scheduler was
// late, or the Worker was restarting); after that its slot is skipped, not sent
// hours afterwards.
const REMINDER_GRACE_MIN = 45

// store: bot/store.js; users: "id:Sapaan,id:Sapaan"; today: () => YYYY-MM-DD;
// clock: () => { date: YYYY-MM-DD, time: HH:MM } in the local time zone;
// ai: bot/ai.js, optional
export function createBot({ store, token, api, users: spec, today, clock, ai = null }) {
  // without a clock: the local date from today(), and the time as UTC
  const nowLocal = clock || (() => ({ date: today(), time: new Date().toISOString().slice(11, 16) }))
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
    const mention = name ? String.raw`(^|[^\w@])@${name}(?!\w)` : null
    // "/cek @Bot" and "tolong @Bot daftar" mean "/cek" and "tolong daftar"
    const without = (t) => (mention ? t.replace(new RegExp(mention, 'gi'), '$1').replace(/[ \t]{2,}/g, ' ').trim() : t)

    const command = text.match(/^\/\w+(?:@(\w+))?/)
    if (command) return !command[1] || ours(command[1]) ? without(text) : null
    const to = msg.reply_to_message?.from
    if (to?.is_bot && (to.id === botId || (to.username && ours(to.username)))) return without(text)
    if (!name) return text.startsWith('@') ? text : null
    return new RegExp(mention, 'i').test(text) ? without(text) : null
  }

  // /cek: what the bot sees, for when it seems not to answer. It answers anyone
  // in any chat, because the usual reasons for silence are that Telegram does
  // not send the bot the message (privacy mode) or the bot does not know who
  // sent it, and neither can be found out from a reply that never comes.
  async function diagnose(msg) {
    const { chat, from } = msg
    const grouped = chat.type !== 'private'
    const me = await call('getMe', {}).catch(() => null)
    const lines = ['🔧 <b>Pengecekan bot</b>']

    lines.push(`• Bot: ${me?.username ? `@${esc(me.username)}` : 'nama bot tidak terbaca dari Telegram'}`)
    lines.push(
      `• Chat: ${
        grouped
          ? `${chat.type === 'supergroup' ? 'supergrup' : 'grup'}${chat.is_forum ? ' dengan topik' : ''} "${esc(chat.title || '')}"`
          : 'chat pribadi'
      }`
    )

    // a group admin who is "anonymous" writes as the group, not as a person
    if (msg.sender_chat) {
      lines.push(
        '• Pengirim: <b>admin anonim</b> (pesan terkirim atas nama grup, jadi saya tidak tahu siapa Anda). Matikan <i>Remain Anonymous</i>: info grup → Administrators → nama Anda.'
      )
    } else if (users.has(String(from.id))) {
      lines.push(`• Pengirim: dikenali sebagai <b>${esc(whoIs(from))}</b> (ID <code>${from.id}</code>)`)
    } else {
      lines.push(
        `• Pengirim: ID <code>${from.id}</code> <b>belum terdaftar</b>. Di grup pesan orang yang belum terdaftar saya abaikan. Masukkan ID ini ke <code>TELEGRAM_USERS</code>.`
      )
    }

    let admin = false
    if (grouped && me?.id) {
      const member = await call('getChatMember', { chat_id: chat.id, user_id: me.id }).catch(() => null)
      admin = ['administrator', 'creator'].includes(member?.status)
      if (member) lines.push(`• Status bot di grup: ${admin ? '<b>admin</b>' : member.status === 'member' ? 'anggota biasa' : esc(member.status)}`)
      if (typeof me.can_read_all_group_messages === 'boolean')
        lines.push(
          `• Privacy mode: ${
            me.can_read_all_group_messages
              ? '<b>nonaktif</b>, Telegram mengirim semua pesan grup ke saya'
              : '<b>aktif</b>, Telegram hanya mengirim /perintah dan balasan ke pesan saya'
          }`
        )
    }
    lines.push(`• AI: ${ai?.configured ? `aktif (<code>${esc(ai.model)}</code>)` : 'mati'}`)

    if (grouped && me?.can_read_all_group_messages === false && !admin)
      lines.push(
        '',
        '➡️ Pesan biasa di grup, termasuk yang memakai @mention, <b>mungkin tidak sampai</b> ke saya. Di @BotFather: /setprivacy → pilih bot → Disable, lalu keluarkan bot dari grup dan undang lagi. Atau jadikan bot admin grup.'
      )
    else if (grouped)
      lines.push('', '➡️ Pengaturan grup sudah benar. Coba kirim: <code>@' + esc(me?.username || 'namabot') + ' daftar</code>')
    return { text: lines.join('\n') }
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

    if (msg && /^\/cek(?:@\w+)?\s*$/i.test(String(text).trim())) {
      await send(chat.id, await diagnose(msg))
      return
    }

    if (!users.has(String(from.id))) {
      if (cb) await call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Maaf, tombol ini bukan untuk Anda.' })
      else if (private_)
        await send(chat.id, {
          text: `Maaf, saya hanya melayani keluarga Pak Singgih. 🙏\nID Telegram Anda: <code>${from.id}</code>`,
        })
      return
    }

    const now = nowLocal()
    const ctx = {
      store,
      today: now.date,
      time: now.time,
      chat: chat.id,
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

  // Called every minute by the scheduler: sends the reminders whose time has
  // come, each once a day. { at: { date, time } } pretends it is another moment,
  // { dry: true } only lists what would go out.
  async function remind({ at, dry = false } = {}) {
    if (!token) return { skipped: 'telegram is not configured' }
    const now = at || nowLocal()
    const dow = String(dayOfWeek(now.date))
    const due = (await store.dueReminders(now.date, now.time)).filter(
      (r) =>
        (r.date ? r.date === now.date : r.days.includes(dow)) &&
        toMinutes(now.time) - toMinutes(r.time) < REMINDER_GRACE_MIN
    )
    const out = { at: now, due: due.length, sent: 0, failed: 0 }
    if (dry) return { ...out, would: due.map((r) => ({ id: r.id, chat: r.chat_id, text: r.text })) }

    for (const r of due) {
      if (!(await store.claimReminder(r.id, now.date))) continue // another run has it
      try {
        await send(r.chat_id, reminderAlert(r))
        if (r.date) await store.finishReminder(r.id)
        out.sent++
      } catch (err) {
        // give the claim back: the next minute tries again, until the grace runs out
        console.error(err)
        await store.releaseReminder(r.id, r.last_sent)
        out.failed++
      }
    }
    return out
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

  return { handle, apologise, monthEnd, remind, setup, call, configured }
}
