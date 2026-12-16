// The Telegram bot: the Indonesian parser on its own, then whole conversations
// through the webhook against a stand-in for the Telegram Bot API.
// Run: node test_bot.mjs
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  findDate,
  findMonth,
  formatRupiah,
  itemRefs,
  lastDayOfMonth,
  nextRun,
  parse,
  parseItems,
  parseSchedule,
  parseUsers,
  rupiah,
} from './bot/parse.js'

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
assert.deepEqual(
  parseItems('6. les (balet, renang, sport {basket, tenis}), sepeda; [x] kumon').map((i) => [i.text, i.done]),
  [['les (balet, renang, sport {basket, tenis})', false], ['sepeda', false], ['kumon', true]],
  'a comma inside brackets does not split the item'
)
assert.deepEqual(parseItems('a (b, c\nd, e').map((i) => i.text), ['a (b, c', 'd', 'e'], 'a bracket left open ends with its line')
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
assert.equal(intent('/jadwalkan setiap jam 05.30 buat teh hijau'), 'schedule')
assert.equal(intent('ingetin setiap pagi jam 5 minum'), 'schedule', '"ingetin setiap ..." can only be a schedule')
assert.equal(intent('ingatkan beli kado'), 'unknown', 'other reminders are for the AI')
assert.equal(intent('jadwal'), 'reminders')
assert.equal(intent('/jadwal@SingFamsBot'), 'reminders')
assert.equal(intent('hapus jadwal 3'), 'delete')

assert.deepEqual([...parseUsers(' 111:Pak Singgih, 222:Bu Titis,333 ,junk')], [
  ['111', 'Pak Singgih'],
  ['222', 'Bu Titis'],
  ['333', ''],
])

assert.equal(rupiah('Rumah 17.715.228'), 17715228)
assert.equal(rupiah('Motor Rp 850rb'), 850000)
assert.equal(rupiah('Kontrakan 1,5 jt'), 1500000)
assert.equal(rupiah('Listrik 350k'), 350000)
assert.equal(rupiah('SPP Rp. 750.000'), 750000)
assert.equal(rupiah('beras 5 kg'), null, 'a quantity is not money')
assert.equal(rupiah('minyak 1,5 liter'), null)
assert.equal(rupiah('pajak motor 2026'), null, 'nor is a year')
assert.equal(rupiah('arisan 20.12.2026'), null, 'nor a date')
assert.equal(formatRupiah(21065228), 'Rp 21.065.228')

// ---- schedules ("jadwalkan setiap jam 05.30 buat teh hijau") ----------------------
const sched = (s) => parseSchedule(s, T)
assert.deepEqual(sched('setiap jam 05.30 buat teh hijau dan air cuka lemon madu'), {
  ok: true, time: '05:30', days: '0123456', date: null, task: 'Buat teh hijau dan air cuka lemon madu',
})
assert.deepEqual(sched('setiap hari jam 5.30 WIB minum vitamin'), { ok: true, time: '05:30', days: '0123456', date: null, task: 'Minum vitamin' })
assert.equal(sched('setiap senin dan kamis jam 18.00 olahraga').days, '14')
assert.equal(sched("tiap Jum'at jam 11.30 sholat jumat").days, '5')
assert.equal(sched('tiap hari kerja pukul 07:00 absen').days, '12345')
assert.equal(sched('setiap akhir pekan jam 8 pagi bersih-bersih').days, '06')
assert.equal(sched('setiap sabtu dan minggu jam 9 jalan pagi').days, '06', 'minggu in a list is Sunday')
assert.equal(sched('setiap hari minggu jam 8 ibadah').days, '0')
assert.deepEqual(sched('besok jam 07.00 antar Nana les'), { ok: true, time: '07:00', days: '', date: '2026-12-15', task: 'Antar Nana les' })
assert.equal(sched('tanggal 20 desember jam 10 rapat').date, '2026-12-20')
assert.equal(sched('setiap jam 5 sore tutup warung').time, '17:00', 'sore, malam and siang move a short hour to the afternoon')
assert.equal(sched('setiap hari jam 7 malam makan').time, '19:00')
assert.equal(sched('setiap hari jam 12 malam kunci pintu').time, '00:00')
assert.equal(sched('setiap jam 5 pagi senam').time, '05:00')
assert.equal(sched('setiap jam 05.30: buat teh hijau').task, 'Buat teh hijau', 'a colon after the time is a separator')
assert.equal(sched('minum obat setiap malam jam 9 malam').task, 'Minum obat', '"setiap" may come after the task')
assert.equal(sched('ingatkan saya setiap jam 6 pagi senam').task, 'Senam')
assert.equal(sched('setiap hari jam 06.30 beli 2 botol air 1.5 liter').task, 'Beli 2 botol air 1.5 liter', 'quantities are not times')
assert.equal(sched('setiap hari minum obat').error, 'time')
assert.equal(sched('jam 05.30 minum obat').error, 'when', 'a time alone does not say when')
assert.equal(sched('setiap jam 25.00 x').error, 'hour')
assert.equal(sched('setiap jam 05.60 x').error, 'hour')
assert.equal(sched('setiap jam 05.30').error, 'task')
assert.equal(sched('setiap minggu jam 8 ibadah').error, 'minggu', '"setiap minggu" could be every week or every Sunday')
assert.equal(sched(`setiap hari jam 5 ${'x'.repeat(201)}`).error, 'long')

const rule = { days: '0123456', time: '05:30' }
assert.equal(nextRun(rule, T, '04:00'), '2026-12-14', 'a time still ahead today is today')
assert.equal(nextRun(rule, T, '05:30'), '2026-12-15', 'the minute itself has gone')
assert.equal(nextRun({ days: '14', time: '18:00' }, T, '10:00'), '2026-12-14', 'Monday evening')
assert.equal(nextRun({ days: '14', time: '18:00' }, T, '19:00'), '2026-12-17', 'then Thursday')
assert.equal(nextRun({ days: '', date: '2026-12-20', time: '18:00' }, T, '19:00'), '2026-12-20')

// ---- conversations through the webhook -------------------------------------------

const calls = []
let failNext = null
let privacyOff = false // what getMe says about the bot's privacy mode
let botIsAdmin = false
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
    const result =
      method === 'getMe'
        ? { id: 4242, is_bot: true, username: 'SingFamsBot', can_read_all_group_messages: privacyOff }
        : method === 'getChatMember'
          ? { status: botIsAdmin ? 'administrator' : 'member' }
          : { message_id: calls.length }
    res.end(JSON.stringify({ ok: true, result }))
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
  TELEGRAM_BOT_TOKEN: '4242:test-token', // a real token starts with the bot's own id
  TELEGRAM_WEBHOOK_SECRET: 'test-hook-secret',
  TELEGRAM_USERS: '111:Pak Singgih,222:Bu Titis',
  TELEGRAM_API: 'http://127.0.0.1:3396',
})
delete process.env.TURSO_DATABASE_URL
const { scheduled, DAILY_REPORT_CRON, useAI } = await import('./server.js')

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

async function tap(data, { from = SINGGIH, messageId = 1, chat = { id: from, type: 'private' } } = {}) {
  const before = calls.length
  const r = await post({
    update_id: ++updateId,
    callback_query: {
      id: `cb${updateId}`,
      from: { id: from, first_name: 'X' },
      message: { message_id: messageId, chat },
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

  // In a group the bot may be sent every message (admin, or privacy mode off):
  // it answers only what is for it, and does not even note the others.
  before = calls.length
  const quiet = [
    ['@BuTitis ayo makan di luar', 'a mention of someone else'],
    ['/daftar@BotLain', "another bot's command"],
    ['/start', 'a command that names no bot is still for every bot, so this one answers'],
  ]
  assert.equal(await say(quiet[0][0], { chat: group }), null, quiet[0][1])
  assert.equal(await say(quiet[1][0], { chat: group }), null, quiet[1][1])
  assert.match((await say(quiet[2][0], { chat: group })).text, /Asisten Rumah Tangga/, quiet[2][1])
  assert.equal(
    await say('katanya @SingFamsBotKu bagus', { chat: group }),
    null,
    'a longer username that merely starts with the bot name is not the bot'
  )
  assert.equal(await say('minta tolong', { chat: group, extra: { reply_to_message: { from: { id: 111, is_bot: false } } } }), null, 'a reply to a person')
  assert.equal(
    await say('daftar', { chat: group, extra: { reply_to_message: { from: { id: 999, is_bot: true, username: 'BotLain' } } } }),
    null,
    "a reply to another bot's message"
  )
  assert.match(
    (await say('daftar', { chat: group, extra: { reply_to_message: { from: { id: 4242, is_bot: true, username: 'SingFamsBot' } } } })).text,
    /Belanja Akhir Tahun/,
    "a reply to this bot's message is for it"
  )

  r = await say('tolong @SingFamsBot  daftar ya', { chat: group })
  assert.match(r.text, /Belanja Akhir Tahun/, 'a mention anywhere in the message, in any case, is read without it')
  assert.match((await say('@singfamsbot daftar', { chat: group })).text, /Belanja Akhir Tahun/, 'in any case')
  assert.equal(
    calls.slice(before).filter((c) => c.method === 'getMe').length,
    0,
    "the bot's own name was asked for once, not for every message"
  )
  assert.equal(calls.filter((c) => c.method === 'getMe').length, 1)

  // /cek: the bot says what it sees, to anyone, in any chat
  r = await say('/cek', { chat: { id: -100123, type: 'supergroup', title: 'Sing Fams', is_forum: true } })
  assert.match(r.text, /Pengecekan bot/)
  assert.match(r.text, /Bot: @SingFamsBot/)
  assert.match(r.text, /supergrup dengan topik "Sing Fams"/)
  assert.match(r.text, /dikenali sebagai <b>Pak Singgih<\/b> \(ID <code>111<\/code>\)/)
  assert.match(r.text, /Status bot di grup: anggota biasa/)
  assert.match(r.text, /Privacy mode: <b>aktif<\/b>/)
  assert.match(r.text, /mungkin tidak sampai/, 'with privacy mode on it says free text may not arrive, and what to do')
  assert.match(r.text, /AI: mati/, 'the AI is off here: no binding is set at this point')

  privacyOff = true
  r = await say('/cek@SingFamsBot', { chat: group })
  assert.match(r.text, /Privacy mode: <b>nonaktif<\/b>/)
  assert.match(r.text, /Pengaturan grup sudah benar/)

  privacyOff = false
  botIsAdmin = true
  assert.match((await say('/cek', { chat: group })).text, /Status bot di grup: <b>admin<\/b>[\s\S]*Pengaturan grup sudah benar/, 'an admin bot gets every message whatever privacy says')
  botIsAdmin = false

  r = await say('/cek', { from: STRANGER, chat: group })
  assert.match(r.text, /ID <code>999<\/code> <b>belum terdaftar<\/b>/, 'a stranger is told their ID, which is the usual reason for silence in a group')
  r = await say('/cek', { chat: group, extra: { sender_chat: { id: -100123, type: 'supergroup' } } })
  assert.match(r.text, /admin anonim[\s\S]*Remain Anonymous/, 'an anonymous admin is told why the bot cannot tell who it is')
  r = await say('/cek')
  assert.match(r.text, /chat pribadi/)
  assert.doesNotMatch(r.text, /Privacy mode|Status bot/, 'privacy mode only matters in a group')
  assert.equal(await say('/cek@BotLain', { chat: group }), null, "another bot's /cek is not for this one")
  assert.match((await say('/cek @SingFamsBot', { chat: group })).text, /Pengecekan bot/, 'a space before the bot name does not turn it into free text')
  assert.match((await say('/daftar @SingFamsBot', { chat: group })).text, /Belanja Akhir Tahun/)
  assert.match((await say('/daftar @BuTitis', { chat: group })).text, /Maaf|belum paham|tidak menemukan|Belanja/, 'a command followed by someone else is still read as a command')

  // a list pasted under a line about it, as people write them in a group
  r = await say(
    '@SingFamsBot\ncatat ini utk anak kita namanya dita,\nKursus Dita:\n1. Ngaji dan murojaah\n  2. Bahasa Inggris\n  3. Olahraga (balet,renang,sport {basket, tenis})\n4. Sepatu roda.',
    { chat: group }
  )
  assert.match(r.text, /Checklist <b>Kursus Dita<\/b> untuk .+ sudah saya catat dengan 4 item/, '"catat ini ..." is not the name; the heading under it is')
  assert.doesNotMatch(r.text, /\d\. ⬜ Kursus Dita/, 'and the heading is not an item')
  assert.match(r.text, /3\. ⬜ Olahraga \(balet,renang,sport \{basket, tenis\}\)\n/, 'commas inside brackets keep the item whole')

  r = await say('@SingFamsBot catat berikut untuk besok\nPersiapan Renang\n- handuk\n- kacamata renang', { chat: group })
  assert.match(r.text, /Checklist <b>Persiapan Renang<\/b> untuk .+ dengan 2 item/, 'a heading without a colon, above a list')
  r = await say('@SingFamsBot catat ini:\nberas\nminyak', { chat: group })
  assert.match(r.text, /Checklist <b>Catatan \d+ \S+<\/b> .+ dengan 2 item/, 'plain lines under "catat ini" are still items')

  // ---- reminders: "jadwalkan setiap jam 05.30 buat teh hijau" -------------------------------
  const remind = (q, auth = 'Bearer test-cron-secret') =>
    fetch(`${base}/api/cron/reminders${q}`, { headers: auth ? { authorization: auth } : {} })
  const ymd = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(ms))
  const tomorrow = ymd(Date.now() + 86400000)
  const sentTo = (since) => calls.slice(since).filter((c) => c.method === 'sendMessage')

  r = await say('/jadwalkan setiap jam 05.30 buat teh hijau dan air cuka lemon madu')
  assert.match(r.text, /Pengingat <code>#\d+<\/code> sudah dijadwalkan/)
  assert.match(r.text, /⏰ <b>05\.30<\/b> · setiap hari/)
  assert.match(r.text, /📝 Buat teh hijau dan air cuka lemon madu/)
  assert.match(r.text, /Pertama kali: \w+, \d+ \w+ \d{4} pukul 05\.30/)
  const tea = Number(r.text.match(/#(\d+)/)[1])
  assert.match((await say('/jadwalkan setiap jam 05.30 buat teh hijau dan air cuka lemon madu')).text, /sudah ada: <code>#\d+<\/code>/, 'the same reminder twice is one')

  r = await say('/jadwalkan setiap senin dan kamis jam 18.00 olahraga', { chat: group })
  assert.match(r.text, /⏰ <b>18\.00<\/b> · setiap Senin, Kamis/)
  const gym = Number(r.text.match(/#(\d+)/)[1])
  r = await say('/jadwalkan besok jam 07.00 antar Nana les')
  assert.match(r.text, new RegExp(`sekali, .+\\n.*\\n\\nPertama kali: .+ pukul 07\\.00`))

  r = await say('jadwal')
  assert.match(r.text, /Pengingat terjadwal di chat ini/)
  assert.match(r.text, new RegExp(`⏰ <b>05\\.30</b> · setiap hari  <code>#${tea}</code>\\n   Buat teh hijau dan air cuka lemon madu`))
  assert.match(r.text, /Antar Nana les/)
  assert.doesNotMatch(r.text, /Olahraga/, "another chat's reminders are not listed here")
  assert.match((await say('/jadwal@SingFamsBot', { chat: group })).text, /Olahraga/)
  assert.doesNotMatch((await say('/jadwal', { chat: group })).text, /teh hijau/)
  assert.match((await say('lihat jadwal')).text, /teh hijau/)
  assert.match((await say('daftar jadwal')).text, /teh hijau/)

  // a message that is not a reminder gets said what is missing
  assert.match((await say('jadwalkan setiap hari minum obat')).text, /belum menemukan jamnya/)
  assert.match((await say('jadwalkan jam 05.30 minum obat')).text, /belum tahu kapan/)
  assert.match((await say('jadwalkan setiap jam 25.00 x')).text, /jamnya tidak valid/)
  assert.match((await say('jadwalkan setiap jam 05.30')).text, /apa yang harus diingatkan/)
  assert.match((await say('jadwalkan setiap minggu jam 8 ibadah')).text, /"setiap minggu" belum jelas/)
  assert.match((await say('/jadwalkan')).text, /Mau diingatkan apa, dan kapan\?/)
  assert.match((await say('jadwalkan hari ini jam 00.00 sholat tahajud')).text, /sudah lewat/, 'a one-off whose time has gone is refused')
  assert.match((await say('/jadwalkan setiap jam 05.30 x', { from: STRANGER })).text, /hanya melayani keluarga/, 'a stranger cannot schedule')
  assert.doesNotMatch((await say('jadwal')).text, / x\n/, 'and nothing was saved')
  r = await say('catat jadwal piket: ani, budi')
  assert.match(r.text, /Checklist <b>Jadwal piket<\/b>/, 'a checklist called "jadwal ..." is still a checklist')
  r = await say('buat jadwal setiap jam 5 sore tutup warung')
  assert.match(r.text, /Pengingat <code>#\d+<\/code> sudah dijadwalkan[\s\S]*17\.00/, '"buat jadwal ..." works when it reads as a reminder')

  // the every-minute scheduler
  assert.equal((await remind('?at=2030-01-07T05:30', null)).status, 401, 'the route needs its secret')
  const idle = await scheduled('* * * * *')
  assert.equal(typeof idle.due, 'number', "Cloudflare's every-minute cron runs the reminders")
  assert.equal((await (await remind('?at=2030-01-07T05:29')).json()).due, 0, 'a minute early sends nothing')
  const preview = await (await remind('?at=2030-01-07T05:30&dry=1')).json()
  assert.deepEqual(preview.would.map((w) => w.text), ['Buat teh hijau dan air cuka lemon madu'], 'dry run lists what would go out (Monday 05.30)')

  before = calls.length
  let ran = await (await remind('?at=2030-01-07T05:30')).json()
  assert.equal(ran.sent, 1)
  let alert = sentTo(before)
  assert.equal(alert.length, 1)
  assert.equal(String(alert[0].body.chat_id), String(SINGGIH), 'it goes to the chat it was made in')
  assert.equal(
    alert[0].body.text,
    '⏰ <b>Pengingat · 05.30</b>\nBuat teh hijau dan air cuka lemon madu\n<i>setiap hari · dijadwalkan Pak Singgih</i>'
  )
  assert.equal(alert[0].body.reply_markup.inline_keyboard[0][0].callback_data, `rd:${tea}`)
  assert.equal((await (await remind('?at=2030-01-07T05:30')).json()).sent, 0, 'once a day: the same minute again')
  assert.equal((await (await remind('?at=2030-01-07T05:31')).json()).sent, 0, 'and the next minute')

  before = calls.length
  ran = await (await remind('?at=2030-01-07T18:00')).json()
  assert.equal(ran.sent, 1, 'Monday evening: the weekday reminder')
  alert = sentTo(before)
  assert.equal(String(alert[0].body.chat_id), String(group.id), 'to the group it was made in')
  assert.match(alert[0].body.text, /Olahraga\n<i>setiap Senin, Kamis · dijadwalkan Pak Singgih<\/i>/)
  assert.equal((await (await remind('?at=2030-01-08T05:30')).json()).sent, 1, 'Tuesday: the daily one again')
  assert.equal((await (await remind('?at=2030-01-08T18:00')).json()).due, 0, 'but not the Monday and Thursday one')
  assert.equal((await (await remind('?at=2030-01-09T06:14')).json()).sent, 1, '44 minutes late is still sent')
  assert.equal((await (await remind('?at=2030-01-10T06:15')).json()).due, 0, '45 minutes late is skipped, not sent hours later')
  assert.equal((await (await remind('?at=2030-01-10T18:00')).json()).sent, 1, 'Thursday evening: the weekday one')

  failNext = (m) => m === 'sendMessage'
  ran = await (await remind('?at=2030-01-11T05:30')).json()
  assert.deepEqual([ran.sent, ran.failed], [0, 1], 'a failed send is reported')
  ran = await (await remind('?at=2030-01-11T05:31')).json()
  assert.equal(ran.sent, 1, 'and tried again the next minute')

  out = await tap(`rd:${tea}`)
  assert.equal(
    out.find((c) => c.method === 'editMessageText').body.text,
    '✅ <s>Buat teh hijau dan air cuka lemon madu</s>\n<i>Sudah — Pak Singgih</i>',
    'the Sudah button records who did it'
  )
  assert.match(out.find((c) => c.method === 'answerCallbackQuery').body.text, /Sudah/)

  // a one-off goes out once and is done
  ran = await (await remind(`?at=${tomorrow}T07:00`)).json()
  assert.equal(ran.sent, 1)
  assert.match(sentTo(calls.length - 1)[0].body.text, /Antar Nana les\n<i>sekali, /)
  assert.equal((await (await remind(`?at=${tomorrow}T07:01`)).json()).due, 0)
  assert.doesNotMatch((await say('jadwal')).text, /Antar Nana les/, 'it leaves the list once sent')

  // taking them off
  assert.match((await say(`hapus jadwal ${gym}`)).text, /tidak menemukan pengingat/, "one chat cannot remove another's")
  assert.match((await say('/jadwal', { chat: group })).text, /Olahraga/)
  assert.match((await say(`/hapus jadwal #${gym}`, { chat: group })).text, /Pengingat <b>Olahraga<\/b> \(18\.00 · setiap Senin, Kamis\) sudah saya hapus/)
  assert.match((await say('/jadwal', { chat: group })).text, /Belum ada pengingat terjadwal/)
  await say('jadwalkan setiap hari jam 06.00 minum vitamin')
  await say('jadwalkan setiap hari jam 21.00 minum obat')
  assert.match((await say('hapus jadwal minum')).text, /Ada beberapa pengingat yang cocok[\s\S]*vitamin[\s\S]*obat/, 'a loose name that fits two asks which')
  assert.match((await say('hapus jadwal vitamin')).text, /Pengingat <b>Minum vitamin<\/b> .* sudah saya hapus/)
  assert.match((await say('hapus jadwal teh hijau')).text, /Pengingat <b>Buat teh hijau dan air cuka lemon madu<\/b> .* sudah saya hapus/)
  assert.match((await say('hapus jadwal teh hijau')).text, /tidak menemukan/)
  assert.equal((await (await remind('?at=2030-01-12T05:30')).json()).due, 0, 'a removed reminder never goes out')

  // at most 30 in a chat
  let made = 0
  for (; made < 40; made++) {
    const x = await say(`jadwalkan setiap hari jam 10.${String(made).padStart(2, '0')} tugas ${made}`)
    if (/paling banyak 30 pengingat/.test(x.text)) break
  }
  const kept = (await say('jadwal')).text.match(/<code>#\d+<\/code>/g).length
  assert.equal(kept, 30, 'the limit is 30 in a chat')

  // ---- the AI, through a stand-in for Workers AI's env.AI ------------------------------------
  const ai = {
    calls: [],
    replies: [],
    async run(model, input) {
      ai.calls.push({ model, input })
      const next = ai.replies.shift()
      if (next instanceof Error) throw next
      return typeof next === 'string' ? { choices: [{ message: { role: 'assistant', content: next } }] } : next
    },
  }
  const aiSays = (action, text) => ai.replies.push(JSON.stringify({ action, text }))
  const asked = () => ai.calls[ai.calls.length - 1]
  useAI(ai)

  await say('daftar')
  assert.equal(ai.calls.length, 0, 'what the rules can read never goes to the AI')
  assert.match((await say('bantuan')).text, /kalimat biasa/, 'help mentions the AI once it is on')

  before = calls.length
  aiSays('command', 'catat Kado ultah Byuna 21 Desember 2026: beli kado')
  r = await say('ingetin beli kado ultah Byuna minggu depan ya')
  assert.match(r.text, /^🤖 <i>Saya artikan:<\/i> <code>catat Kado ultah Byuna 21 Desember 2026: beli kado<\/code>/)
  assert.match(r.text, /Checklist <b>Kado ultah Byuna<\/b> untuk Senin, 21 Desember 2026 sudah saya catat dengan 1 item/, 'the command it wrote ran')
  assert.equal(asked().model, '@cf/google/gemma-4-26b-a4b-it')
  assert.equal(asked().input.messages[1].content, 'ingetin beli kado ultah Byuna minggu depan')
  assert.match(asked().input.messages[0].content, /Writing: Pak Singgih/)
  assert.match(
    asked().input.messages[0].content,
    /Belanja Akhir Tahun \| Minggu, 27 Desember 2026 \| 0 of 2 done\n {2}1\. \[ \] gula pasir 2 kg\n {2}2\. \[ \] sabun/,
    'it is shown the checklists with their items'
  )
  assert.equal(asked().input.response_format.type, 'json_schema')
  assert.equal(asked().input.chat_template_kwargs.enable_thinking, false, 'no thinking step: faster and cheaper')
  assert.ok(calls.slice(before).some((c) => c.method === 'sendChatAction'), '"typing…" while it thinks')

  // money is added up by the code; the AI only reads the sums
  await say('catat Cicilan 25 Desember 2026: Rumah 17.715.228, Gaji Bu Rum 2.500.000, Motor Rp 850rb')
  await say('centang rumah')
  aiSays('answer', 'Total cicilan Rp 21.065.228; yang belum dibayar Rp 3.350.000 <dua item>.')
  r = await say('berapa total cicilan bulan ini?')
  assert.equal(r.text, '🤖 Total cicilan Rp 21.065.228; yang belum dibayar Rp 3.350.000 &lt;dua item&gt;.', 'an answer is sent as escaped text')
  assert.match(asked().input.messages[0].content, /Current checklist in this chat: #\d+ Cicilan/)
  assert.match(asked().input.messages[0].content, /Amounts: total Rp 21\.065\.228, ticked Rp 17\.715\.228, not ticked Rp 3\.350\.000/)

  ai.replies.push({ response: { action: 'answer', text: 'Sama-sama, Pak Singgih.' } })
  assert.equal((await say('makasih banyak ya')).text, '🤖 Sama-sama, Pak Singgih.', "older models' { response } shape is read too")

  // a delete from the AI waits for a yes
  aiSays('command', 'hapus Motor Rp 850rb dari Cicilan')
  r = await say('motornya udah lunas, coret aja')
  assert.match(r.text, /Maksud Pak Singgih: <code>hapus Motor Rp 850rb dari Cicilan<\/code>\?/)
  assert.match((await say('lihat cicilan')).text, /Motor Rp 850rb/, 'nothing is deleted before the yes')
  out = await tap(button(r, /Ya, jalankan/).callback_data)
  assert.match(out.find((c) => c.method === 'editMessageText').body.text, /Dijalankan/)
  assert.match(out.find((c) => c.method === 'sendMessage').body.text, /Sudah saya hapus: Motor Rp 850rb/)
  out = await tap(button(r, /Ya, jalankan/).callback_data)
  assert.match(out.find((c) => c.method === 'editMessageText').body.text, /sudah tidak berlaku/, 'a second tap does nothing')

  aiSays('command', 'hapus yang sudah dicentang dari Cicilan')
  r = await say('bersihin yang udah lunas')
  out = await tap(button(r, /Batal/).callback_data)
  assert.match(out.find((c) => c.method === 'editMessageText').body.text, /tidak jadi/)
  assert.match((await say('lihat cicilan')).text, /Rumah 17\.715\.228/, 'after Batal the ticked item is still there')

  // a command whose item or checklist was not found gets a second reading
  aiSays('command', 'centang Gaji Bu Rum di Cicilan')
  r = await say('sudah transfer gajinya mbak rum')
  assert.match(r.text, /Saya artikan:<\/i> <code>centang Gaji Bu Rum di Cicilan<\/code>/)
  assert.match(r.text, /Sudah saya centang: Gaji Bu Rum 2\.500\.000/)

  // whatever goes wrong, the answer without the AI
  ai.replies.push(new Error('3040: Capacity temporarily exceeded, please try again.'))
  assert.match((await say('apa kabar')).text, /belum paham/, 'the AI failing')
  ai.replies.push('maaf, saya tidak tahu')
  assert.match((await say('apa kabar')).text, /belum paham/, 'an answer that is not JSON')
  aiSays('command', 'bla bla bla')
  assert.match((await say('apa kabar')).text, /belum paham/, 'a command the rules cannot read')
  aiSays('command', 'lihat kulkas')
  assert.match((await say('buka kulkas dong')).text, /tidak menemukan checklist "<b>kulkas<\/b>"/, 'a command that finds nothing either')

  ai.replies.push(new Error('3036: You have used up your daily free allocation of 10,000 neurons.'))
  r = await say('apa kabar')
  assert.match(r.text, /belum paham/)
  assert.match(r.text, /Kuota AI gratis hari ini sudah habis/, 'and says when the free allowance is used up')

  aiSays('answer', 'Yang belum dibeli: gula pasir 2 kg dan sabun.')
  r = await say('@SingFamsBot masih ada yang belum dibeli?', { chat: group })
  assert.match(r.text, /^🤖 Yang belum dibeli/, 'in the group, an @mention reaches the AI')
  assert.equal(asked().input.messages[1].content, 'masih ada yang belum dibeli?', 'without the @mention')

  // the AI turns a spoken reminder into a schedule, and asks before deleting one
  aiSays('command', 'jadwalkan setiap hari jam 05.30 minum vitamin')
  r = await say('@SingFamsBot ingetin tiap pagi jam setengah enam minum vitamin', { chat: group })
  assert.match(r.text, /Saya artikan:<\/i> <code>jadwalkan setiap hari jam 05\.30 minum vitamin<\/code>/)
  assert.match(r.text, /Pengingat <code>#\d+<\/code> sudah dijadwalkan[\s\S]*05\.30[\s\S]*Minum vitamin/)
  assert.match(asked().input.messages[0].content, /jadwalkan setiap hari jam 05\.30/, 'the AI is told about the command')
  aiSays('command', 'hapus jadwal minum vitamin')
  r = await say('@SingFamsBot vitaminnya gak usah diingetin lagi', { chat: group })
  assert.match(r.text, /Maksud Pak Singgih: <code>hapus jadwal minum vitamin<\/code>\?/, 'a delete from the AI asks first')
  assert.match((await say('/jadwal', { chat: group })).text, /Minum vitamin/, 'nothing is removed before the yes')
  out = await tap(button(r, /Ya, jalankan/).callback_data, { chat: group })
  assert.match(out.find((c) => c.method === 'sendMessage').body.text, /Pengingat <b>Minum vitamin<\/b> .* sudah saya hapus/)

  const asks = ai.calls.length
  process.env.AI_MODEL = 'off'
  assert.match((await say('apa kabar')).text, /belum paham/)
  assert.equal(ai.calls.length, asks, 'AI_MODEL=off turns it off')
  delete process.env.AI_MODEL
  useAI(null)
  assert.ok(ai.replies.length === 0, 'every scripted AI answer was used')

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
