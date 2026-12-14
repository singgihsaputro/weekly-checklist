// The Telegram bot: the Indonesian parser on its own, then whole conversations
// through the webhook against a stand-in for the Telegram Bot API.
// Run: node test_bot.mjs
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findDate, findMonth, itemRefs, lastDayOfMonth, parse, parseItems, parseUsers } from './bot/parse.js'

// ---- the parser ----------------------------------------------------------------

const T = '2026-12-14' // a Monday
const date = (s) => findDate(s, T)?.date ?? null

assert.equal(date('belanja hari ini'), '2026-12-14')
assert.equal(date('belanja besok'), '2026-12-15')
assert.equal(date('belanja lusa'), '2026-12-16')
assert.equal(date('belanja kemarin'), '2026-12-13')
assert.equal(date('arisan sabtu'), '2026-12-19', 'a weekday is the coming one')
assert.equal(date('arisan senin'), '2026-12-14', 'today, when today is that day')
assert.equal(date('arisan senin depan'), '2026-12-21', '"depan" is next week')
assert.equal(date('kerja bakti minggu depan'), '2026-12-21', '"minggu depan" is next week, not Sunday')
assert.equal(date('servis motor 20 Desember'), '2026-12-20')
assert.equal(date('servis motor 20 des 2027'), '2027-12-20')
assert.equal(date('bayar sekolah 5 januari'), '2027-01-05', 'a month without a year is the nearest one')
assert.equal(date('servis ac 1 oktober'), '2026-10-01')
assert.equal(date('x 20/12/2026'), '2026-12-20')
assert.equal(date('x 3/1'), '2027-01-03')
assert.equal(date('x 2026-12-25'), '2026-12-25')
assert.equal(date('mudik tanggal 5'), '2026-12-05', 'the nearest 5th')
assert.equal(findDate('mudik tanggal 5', '2026-12-28').date, '2027-01-05')
assert.equal(date('x 31 februari'), null, 'no such day')
assert.equal(date('minyak 1.5 liter'), null, 'a decimal is not a date')
assert.equal(date('Belanja Bulanan'), null)

assert.equal(findMonth('bulan ini', T).month, '2026-12')
assert.equal(findMonth('bulan lalu', T).month, '2026-11')
assert.equal(findMonth('november', T).month, '2026-11')
assert.equal(findMonth('januari', T).month, '2027-01')
assert.equal(findMonth('desember 2025', T).month, '2025-12')
assert.equal(findMonth('11/2026', T).month, '2026-11')

assert.equal(lastDayOfMonth('2026-12-31'), true)
assert.equal(lastDayOfMonth('2026-12-30'), false)
assert.equal(lastDayOfMonth('2028-02-29'), true)
assert.equal(lastDayOfMonth('2027-02-28'), true)

assert.deepEqual(
  parseItems('- beras 5 kg\n- [x] minyak 1,5 liter\n2) telur, gula; teh').map((i) => [i.text, i.done]),
  [['beras 5 kg', false], ['minyak 1,5 liter', true], ['telur', false], ['gula', false], ['teh', false]],
  'bullets go, ticks are kept, and a decimal comma does not split'
)
assert.deepEqual(itemRefs('1, 3 dan 5-7').refs.map((r) => r.n), [1, 3, 5, 6, 7])
assert.deepEqual(itemRefs('beras dan telur').refs.map((r) => r.text), ['beras', 'telur'])
assert.equal(itemRefs('semua').all, true)

const intent = (s) => parse(s).intent
assert.equal(intent('tolong catat belanja: beras ya'), 'create')
assert.equal(parse('tolong catat belanja: beras ya').body, 'belanja: beras', 'polite words fall away')
assert.equal(intent('batal centang telur'), 'uncheck')
assert.equal(intent('hapus centang telur'), 'uncheck')
assert.equal(intent('centang 1, 3'), 'check')
assert.equal(intent('sudah beli beras'), 'check')
assert.equal(intent('hapus checklist belanja'), 'delete')
assert.equal(parse('hapus checklist belanja').noun, true)
assert.equal(intent('/cari@SingFamsBot beras'), 'search')
assert.equal(parse('/cari@SingFamsBot beras').body, 'beras')
assert.equal(intent('/start'), 'help')
assert.equal(intent('rekap bulan lalu'), 'recap')
assert.equal(intent('apa kabar'), 'unknown')

assert.deepEqual([...parseUsers(' 111:Pak Singgih, 222:Bu Titis,333 ,junk')], [
  ['111', 'Pak Singgih'],
  ['222', 'Bu Titis'],
  ['333', ''],
])

// ---- conversations through the webhook -------------------------------------------

const calls = []
let failNext = null
const telegram = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => (raw += c))
  req.on('end', () => {
    const method = req.url.split('/').pop()
    const token = req.url.split('/')[1]
    calls.push({ method, token, body: JSON.parse(raw || '{}') })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (failNext && failNext(method)) {
      failNext = null
      return res.end(JSON.stringify({ ok: false, description: 'Forbidden: bot was blocked by the user' }))
    }
    res.end(JSON.stringify({ ok: true, result: { message_id: calls.length } }))
  })
})
await new Promise((r) => telegram.listen(3396, r))

const dbPath = join(tmpdir(), `checklist-bot-test-${Date.now()}.db`)
Object.assign(process.env, {
  DB_PATH: dbPath,
  PORT: '3397',
  APP_TZ: 'Asia/Jakarta',
  SESSION_SECRET: 'test-secret-not-a-real-one',
  CRON_SECRET: 'test-cron-secret',
  TELEGRAM_BOT_TOKEN: 'test-token',
  TELEGRAM_WEBHOOK_SECRET: 'test-hook-secret',
  TELEGRAM_USERS: '111:Pak Singgih,222:Bu Titis',
  TELEGRAM_API: 'http://127.0.0.1:3396',
})
delete process.env.TURSO_DATABASE_URL
const { scheduled, DAILY_REPORT_CRON } = await import('./server.js')

const base = 'http://localhost:3397'
const SINGGIH = 111
const TITIS = 222
const STRANGER = 999
let updateId = 1000

const post = (update, secret = 'test-hook-secret') =>
  fetch(`${base}/api/telegram/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(secret && { 'X-Telegram-Bot-Api-Secret-Token': secret }) },
    body: JSON.stringify(update),
  })

// Sends a message and returns what the bot said back: { text, buttons }.
async function say(text, { from = SINGGIH, chat = { id: from, type: 'private' }, extra = {} } = {}) {
  const before = calls.length
  const r = await post({
    update_id: ++updateId,
    message: { message_id: updateId, from: { id: from, first_name: 'X', is_bot: false }, chat, date: 0, text, ...extra },
  })
  assert.equal(r.status, 200)
  const sent = calls.slice(before).filter((c) => c.method === 'sendMessage')
  if (!sent.length) return null
  const last = sent[sent.length - 1].body
  return { text: last.text, buttons: (last.reply_markup?.inline_keyboard || []).flat(), chat: last.chat_id }
}

async function tap(data, { from = SINGGIH, messageId = 1 } = {}) {
  const before = calls.length
  const r = await post({
    update_id: ++updateId,
    callback_query: {
      id: `cb${updateId}`,
      from: { id: from, first_name: 'X' },
      message: { message_id: messageId, chat: { id: from, type: 'private' } },
      data,
    },
  })
  assert.equal(r.status, 200)
  return calls.slice(before)
}

const button = (reply, re) => reply.buttons.find((b) => re.test(b.text))
const cron = (q, auth = 'Bearer test-cron-secret') =>
  fetch(`${base}/api/cron/monthly-recap${q}`, { headers: auth ? { authorization: auth } : {} })

try {
  // ---- the door ----------------------------------------------------------------
  assert.equal((await post({ update_id: 1 }, null)).status, 401, 'no secret header, no entry')
  assert.equal((await post({ update_id: 1 }, 'wrong')).status, 401, 'a wrong secret is refused')
  assert.equal(calls.length, 0)

  const stranger = await say('catat belanja: beras', { from: STRANGER })
  assert.match(stranger.text, /hanya melayani keluarga Pak Singgih/)
  assert.match(stranger.text, /<code>999<\/code>/, 'a stranger learns their own ID, to be added')
  assert.match((await say('daftar')).text, /Belum ada checklist/, 'and nothing was written')

  // ---- help --------------------------------------------------------------------------
  const hello = await say('/start')
  assert.match(hello.text, /Asisten Rumah Tangga Pak Singgih/)
  assert.match(hello.text, /Assalamualaikum, Pak Singgih/)
  assert.match((await say('halo', { from: TITIS })).text, /Bu Titis/, 'each person is addressed by name')

  // ---- create --------------------------------------------------------------------------
  let r = await say('tolong catat belanja bulanan 20/12/2026: beras 5 kg, minyak goreng 1,5 liter, telur ya')
  assert.match(r.text, /Siap, Pak Singgih\. Checklist <b>Belanja bulanan<\/b> untuk Minggu, 20 Desember 2026 sudah saya catat dengan 3 item/)
  assert.match(r.text, /2\. ⬜ minyak goreng 1,5 liter/, 'the decimal comma stays inside the item')
  assert.match(r.text, /3\. ⬜ telur\n|3\. ⬜ telur$/, 'the polite "ya" is not part of the last item')
  assert.equal(r.buttons.filter((b) => b.callback_data.startsWith('t:')).length, 3, 'one button per item')
  assert.ok(button(r, /Hapus checklist/))

  r = await say('buat checklist Persiapan Mudik 5 Januari 2027\n- tiket kereta\n- [x] oleh-oleh\n- cek ban mobil')
  assert.match(r.text, /Persiapan Mudik<\/b> untuk Selasa, 5 Januari 2027/)
  assert.match(r.text, /1 dari 3 selesai/, 'a ticked line arrives ticked')

  r = await say('catat Belanja Bulanan 20 Desember 2026: gula')
  assert.match(r.text, /sudah ada; 1 item saya tambahkan/, 'same name, same day: added to it, not duplicated')
  assert.match(r.text, /0 dari 4 selesai/)

  // ---- tick -----------------------------------------------------------------------------
  r = await say('centang beras di belanja bulanan')
  assert.match(r.text, /Sudah saya centang: beras 5 kg/)
  assert.match(r.text, /1 dari 4 selesai/)

  r = await say('centang 2, 3')
  assert.match(r.text, /Sudah saya centang: minyak goreng 1,5 liter, telur/, 'numbers apply to the checklist just shown')
  assert.match(r.text, /3 dari 4 selesai/)

  r = await say('sudah beli tiket kereta', { from: TITIS })
  assert.match(r.text, /Persiapan Mudik/, 'an item named on its own is found in whichever checklist has it')
  assert.match(r.text, /✅ <s>tiket kereta<\/s> <i>— Bu Titis<\/i>/, 'and the checklist says who ticked it')

  r = await say('batal centang telur di belanja bulanan')
  assert.match(r.text, /Centang dibatalkan: telur/)
  assert.match(r.text, /2 dari 4 selesai/)

  const telur = r.buttons.find((b) => /telur/.test(b.text)).callback_data
  let out = await tap(telur)
  const edited = out.find((c) => c.method === 'editMessageText').body
  assert.match(edited.text, /3 dari 4 selesai/, 'a tap ticks it and the message is redrawn in place')
  assert.ok(edited.reply_markup.inline_keyboard.flat().some((b) => b.text.startsWith('✅') && /telur/.test(b.text)))
  assert.match(out.find((c) => c.method === 'answerCallbackQuery').body.text, /✅ telur/)

  out = await tap(telur, { from: STRANGER })
  assert.match(out.find((c) => c.method === 'answerCallbackQuery').body.text, /bukan untuk Anda/)
  assert.ok(!out.some((c) => c.method === 'editMessageText'), "a stranger's tap changes nothing")

  // ---- change ---------------------------------------------------------------------------
  r = await say('tambah sabun, sampo ke belanja bulanan')
  assert.match(r.text, /2 item saya tambahkan ke <b>Belanja bulanan<\/b>/)
  assert.match(r.text, /3 dari 6 selesai/)

  r = await say('ubah gula di belanja bulanan jadi gula pasir 2 kg')
  assert.match(r.text, /"gula" sudah saya ubah menjadi "<b>gula pasir 2 kg<\/b>"/)

  r = await say('ganti nama belanja bulanan jadi Belanja Akhir Tahun')
  assert.match(r.text, /namanya sudah saya ganti menjadi <b>Belanja Akhir Tahun<\/b>/)

  r = await say('ubah tanggal belanja akhir tahun jadi 27/12/2026')
  assert.match(r.text, /saya pindahkan ke Minggu, 27 Desember 2026/)

  r = await say('hapus sampo dari belanja akhir tahun')
  assert.match(r.text, /Sudah saya hapus: sampo/)
  assert.doesNotMatch(r.text, /\d\. .*sampo/)

  r = await say('hapus yang sudah dicentang')
  assert.match(r.text, /3 item yang sudah dicentang saya hapus dari <b>Belanja Akhir Tahun<\/b>/)
  assert.match(r.text, /0 dari 2 selesai/)

  // ---- find and look ----------------------------------------------------------------------
  r = await say('cari tiket')
  assert.match(r.text, /Hasil pencarian "<b>tiket<\/b>"/)
  assert.match(r.text, /Persiapan Mudik/)
  assert.match(r.text, /✅ tiket kereta/)
  assert.ok(button(r, /Buka Persiapan Mudik/))

  assert.match((await say('cari durian')).text, /Tidak ada yang cocok/)

  r = await say('lihat persiapan mudik')
  assert.match(r.text, /📝 <b>Persiapan Mudik<\/b>/)
  r = await say('lihat 5 januari 2027')
  assert.match(r.text, /📝 <b>Persiapan Mudik<\/b>/, 'a date with one checklist opens it')

  await say('catat belanja sayur besok: bayam, wortel')
  r = await say('lihat belanja')
  assert.match(r.text, /📝 <b>Belanja sayur<\/b>/, 'a loose name prefers the checklist just shown')
  await say('lihat persiapan mudik')
  r = await say('lihat belanja')
  assert.match(r.text, /Ada beberapa checklist yang cocok/, 'otherwise two matching checklists: ask which')
  assert.ok(button(r, /Belanja Akhir Tahun/) && button(r, /Belanja sayur/))

  r = await say('daftar')
  assert.match(r.text, /Belanja Akhir Tahun/)
  assert.match(r.text, /Persiapan Mudik/)

  assert.match((await say('lihat kulkas')).text, /tidak menemukan checklist "<b>kulkas<\/b>"/)
  assert.match((await say('apa kabar')).text, /belum paham/)

  // ---- delete a whole checklist, after asking ----------------------------------------------
  r = await say('hapus checklist persiapan mudik')
  assert.match(r.text, /Hapus checklist <b>Persiapan Mudik<\/b> .* beserta 3 itemnya\?/)
  out = await tap(button(r, /Batal/).callback_data)
  assert.match(out.find((c) => c.method === 'editMessageText').body.text, /tidak jadi dihapus/)
  assert.match((await say('lihat persiapan mudik')).text, /Persiapan Mudik/, 'cancelling keeps it')

  r = await say('hapus checklist persiapan mudik')
  out = await tap(button(r, /Ya, hapus/).callback_data)
  assert.match(out.find((c) => c.method === 'editMessageText').body.text, /sudah saya hapus/)
  assert.match((await say('lihat persiapan mudik')).text, /tidak menemukan/)
  out = await tap(telur)
  assert.ok(out.some((c) => c.method === 'answerCallbackQuery'), 'old buttons still get an answer')

  // ---- recap ---------------------------------------------------------------------------------
  r = await say('rekap desember 2026')
  assert.match(r.text, /Rekap Checklist Desember 2026/)
  assert.match(r.text, /2 checklist · 4 item/)
  assert.match(r.text, /Belum tuntas/)

  assert.equal((await cron('?date=2026-12-31', null)).status, 401, 'the cron route needs its secret')
  const notYet = await (await cron('?date=2026-12-14')).json()
  assert.equal(notYet.skipped, 'not the last day of the month')

  const dry = await (await cron('?dry=1&month=2026-12')).json()
  assert.equal(dry.results.length, 2)
  assert.match(dry.results[0].text, /Assalamualaikum, Pak Singgih/)
  assert.match(dry.results[1].text, /Assalamualaikum, Bu Titis/)

  let before = calls.length
  failNext = (m) => m === 'sendMessage' // the first person never pressed Start
  const sent = await (await cron('?date=2026-12-31')).json()
  const recaps = calls.slice(before).filter((c) => c.method === 'sendMessage')
  assert.equal(recaps.length, 2, 'one recap per person')
  assert.deepEqual(sent.results.map((x) => Boolean(x.sent)), [false, true], 'one failure does not stop the other')
  assert.match(recaps[1].body.text, /Rekap Checklist Desember 2026/)

  const again = await (await cron('?date=2026-12-31')).json()
  assert.equal(again.skipped, 'already sent', 'a second run the same month sends nothing')

  // Cloudflare's cron: the month-end schedule runs the recap check, and the
  // paused 9pm schedule, if it is ever listed again, goes to the email
  const fired = await scheduled('0 13 28-31 * *')
  assert.ok(fired.skipped || fired.results, 'the month-end schedule runs the recap check')
  await assert.rejects(scheduled(DAILY_REPORT_CRON), /email is not configured/, 'the 9pm schedule sends the email')

  // ---- the edges of Telegram -----------------------------------------------------------------
  before = calls.length
  const dup = { update_id: ++updateId, message: { message_id: 1, from: { id: SINGGIH }, chat: { id: SINGGIH, type: 'private' }, text: 'daftar' } }
  await post(dup)
  await post(dup)
  assert.equal(calls.slice(before).filter((c) => c.method === 'sendMessage').length, 1, 'a redelivered update runs once')

  // after a quiet week Telegram may restart its numbering lower down
  updateId = 7
  assert.match((await say('daftar')).text, /Belanja Akhir Tahun/, 'a lower update_id is still a new update')

  const group = { id: -100123, type: 'group' }
  assert.equal(await say('beli es krim yuk', { chat: group }), null, 'ordinary group chatter is ignored')
  assert.match((await say('/daftar@SingFamsBot', { chat: group })).text, /Belanja Akhir Tahun/, 'a command in the group is answered')

  r = await say(undefined, { extra: { sticker: { file_id: 'x' } } })
  assert.match(r.text, /baru bisa membaca pesan teks/)

  console.log('ok')
} catch (err) {
  console.error('\nFAILED:', err.message)
  if (err.expected !== undefined) console.error('  expected:', err.expected, '\n  actual:  ', err.actual)
  process.exitCode = 1
} finally {
  telegram.close()
  for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true })
  process.exit(process.exitCode ?? 0)
}
