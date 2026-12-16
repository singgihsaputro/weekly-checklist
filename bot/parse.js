// Indonesian chat commands for the household bot. Pure: no database and no
// clock. `today` is passed in as YYYY-MM-DD so every rule here can be tested.

// ---- dates -----------------------------------------------------------------

const MONTHS = {
  januari: 1, january: 1, jan: 1,
  februari: 2, pebruari: 2, february: 2, feb: 2, peb: 2,
  maret: 3, march: 3, mar: 3,
  april: 4, apr: 4,
  mei: 5, may: 5,
  juni: 6, june: 6, jun: 6,
  juli: 7, july: 7, jul: 7,
  agustus: 8, august: 8, agst: 8, agu: 8, agt: 8, ags: 8, aug: 8,
  september: 9, sept: 9, sep: 9,
  oktober: 10, october: 10, okt: 10, oct: 10,
  november: 11, nopember: 11, nov: 11, nop: 11,
  desember: 12, december: 12, des: 12, dec: 12,
}
// longest first, so "desember" is never read as "des" plus leftovers
const MONTH_RE = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|')

const WEEKDAYS = { minggu: 0, ahad: 0, senin: 1, selasa: 2, rabu: 3, kamis: 4, jumat: 5, "jum'at": 5, sabtu: 6 }
const WEEKDAY_RE = Object.keys(WEEKDAYS).join('|')

const pad = (n) => String(n).padStart(2, '0')
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`
const utc = (s) => new Date(`${s}T12:00:00Z`)

const real = (y, m, d) => {
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
}

export const addDays = (s, n) => {
  const d = utc(s)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export const addMonths = (ym, n) => {
  const [y, m] = ym.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1 + n, 1))
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}`
}

export const lastDayOfMonth = (date) => addDays(addMonths(date.slice(0, 7), 1) + '-01', -1) === date

const between = (a, b) => Math.round((utc(b) - utc(a)) / 86400000)

// The year (or month) nobody said is the one that puts the date nearest to
// today: on 14 December "5 Januari" is next month, "1 Oktober" is ten weeks ago.
const nearest = (candidates, today) => {
  let best = null
  for (const c of candidates) {
    if (!c) continue
    const gap = Math.abs(between(today, c))
    // a tie goes to the future: plans are written ahead more than looked back on
    if (!best || gap < best.gap || (gap === best.gap && c > best.date)) best = { date: c, gap }
  }
  return best?.date ?? null
}

const year4 = (y) => (y < 100 ? 2000 + y : y)

const sameDayNextMonth = (today) => {
  const [y, m, d] = today.split('-').map(Number)
  const next = addMonths(`${y}-${pad(m)}`, 1)
  const [ny, nm] = next.split('-').map(Number)
  let day = d
  while (!real(ny, nm, day)) day--
  return ymd(ny, nm, day)
}

const RELATIVE = {
  'hari ini': 0, 'hr ini': 0, sekarang: 0,
  besok: 1, besuk: 1, esok: 1, 'besok pagi': 1,
  lusa: 2,
  kemarin: -1, kemaren: -1, kmrn: -1,
  'minggu depan': 7, 'pekan depan': 7,
}
const RELATIVE_RE = Object.keys(RELATIVE).sort((a, b) => b.length - a.length).join('|')

// Each rule: a regex for the date itself, and how to turn a match into a date.
// The words that lead into a date ("tanggal", "untuk", "hari") are part of the
// match so they leave the name along with it.
const LEAD = String.raw`(?:(?:pada|untuk|utk|buat|tanggal|tgl\.?|hari)\s+)*`
const END = String.raw`(?=$|[\s,.:;!?)])`

const DATE_RULES = [
  [String.raw`(\d{4})-(\d{1,2})-(\d{1,2})`, (m) => (real(+m[1], +m[2], +m[3]) ? ymd(+m[1], +m[2], +m[3]) : null)],
  [
    String.raw`(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?|(\d{1,2})\.(\d{1,2})\.(\d{2,4})`,
    (m, today) => {
      const d = +(m[1] ?? m[4])
      const mo = +(m[2] ?? m[5])
      const y = m[3] ?? m[6]
      if (y) return real(year4(+y), mo, d) ? ymd(year4(+y), mo, d) : null
      const ty = +today.slice(0, 4)
      return nearest([ty - 1, ty, ty + 1].map((yy) => (real(yy, mo, d) ? ymd(yy, mo, d) : null)), today)
    },
  ],
  [
    String.raw`(\d{1,2})\s+(${MONTH_RE})\.?(?:\s+(\d{4}))?`,
    (m, today) => {
      const d = +m[1]
      const mo = MONTHS[m[2].toLowerCase()]
      if (m[3]) return real(+m[3], mo, d) ? ymd(+m[3], mo, d) : null
      const ty = +today.slice(0, 4)
      return nearest([ty - 1, ty, ty + 1].map((yy) => (real(yy, mo, d) ? ymd(yy, mo, d) : null)), today)
    },
  ],
  [
    // "tanggal 5" on its own: the nearest 5th, this month or a neighbour
    String.raw`(?<=(?:tanggal|tgl\.?)\s+)(\d{1,2})`,
    (m, today) => {
      const d = +m[1]
      const months = [-1, 0, 1].map((n) => addMonths(today.slice(0, 7), n))
      return nearest(months.map((ym) => {
        const [y, mo] = ym.split('-').map(Number)
        return real(y, mo, d) ? ymd(y, mo, d) : null
      }), today)
    },
  ],
  [String.raw`bulan depan`, (m, today) => sameDayNextMonth(today)],
  [
    // "senin" is the coming Monday (today if it is Monday); "senin depan" is next week's
    String.raw`(${WEEKDAY_RE})(\s+depan)?`,
    (m, today) => {
      // "minggu depan" is next week, which the relative rule below reads
      if (m[1].toLowerCase() === 'minggu' && m[2]) return null
      const want = WEEKDAYS[m[1].toLowerCase()]
      const now = utc(today).getUTCDay()
      if (m[2]) {
        const nextMonday = addDays(today, 7 - ((now + 6) % 7))
        return addDays(nextMonday, (want + 6) % 7)
      }
      return addDays(today, (want - now + 7) % 7)
    },
  ],
  [`(${RELATIVE_RE})`, (m, today) => addDays(today, RELATIVE[m[1].toLowerCase()])],
]

// Finds a date anywhere in the text. When there are several, the last one wins:
// names come first and dates trail them ("Arisan Senin tanggal 20").
export function findDate(text, today) {
  let best = null
  for (const [core, read] of DATE_RULES) {
    const re = new RegExp(String.raw`(^|[\s(,])(${LEAD}(?:${core}))${END}`, 'gi')
    for (const m of text.matchAll(re)) {
      const inner = m[2].match(new RegExp(`^${LEAD}(?:${core})$`, 'i'))
      if (!inner) continue
      const date = read(inner, today)
      if (!date) continue
      const index = m.index + m[1].length
      const span = { date, index, length: m[2].length }
      if (!best || span.index > best.index || (span.index === best.index && span.length > best.length)) best = span
    }
  }
  return best
}

// "bulan ini", "bulan lalu", "november", "november 2026", "11/2026", "2026-11"
export function findMonth(text, today) {
  const ym = today.slice(0, 7)
  const rules = [
    [String.raw`bulan\s+ini`, () => ym],
    [String.raw`bulan\s+(?:lalu|kemarin|kemaren|kmrn|sebelumnya)`, () => addMonths(ym, -1)],
    [String.raw`bulan\s+depan`, () => addMonths(ym, 1)],
    [String.raw`(\d{4})-(\d{1,2})`, (m) => (+m[2] >= 1 && +m[2] <= 12 ? `${m[1]}-${pad(+m[2])}` : null)],
    [String.raw`(\d{1,2})[/-](\d{4})`, (m) => (+m[1] >= 1 && +m[1] <= 12 ? `${m[2]}-${pad(+m[1])}` : null)],
    [
      String.raw`(?:bulan\s+)?(${MONTH_RE})(?:\s+(\d{4}))?`,
      (m) => {
        const mo = MONTHS[m[1].toLowerCase()]
        if (m[2]) return `${m[2]}-${pad(mo)}`
        const ty = +today.slice(0, 4)
        const pick = nearest([ty - 1, ty, ty + 1].map((y) => `${y}-${pad(mo)}-15`), `${ym}-15`)
        return pick.slice(0, 7)
      },
    ],
  ]
  for (const [core, read] of rules) {
    const m = new RegExp(String.raw`(^|\s)((?:${core}))${END}`, 'i').exec(text)
    if (!m) continue
    const inner = m[2].match(new RegExp(`^(?:${core})$`, 'i'))
    const month = read(inner)
    if (month) return { month, index: m.index + m[1].length, length: m[2].length }
  }
  return null
}

export const cut = (text, span) => tidy(text.slice(0, span.index) + ' ' + text.slice(span.index + span.length))

// collapse spaces and drop punctuation left dangling at either end
export const tidy = (s) =>
  String(s || '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.:;\-–—]+|[\s,.:;\-–—]+$/g, '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim()

// for comparing names and items: case and spacing never matter
export const norm = (s) => tidy(s).toLowerCase()

// ---- items -----------------------------------------------------------------

const BULLET = /^\s*(?:[-*•·–—+>]|\d{1,3}[.)](?!\d)|\[\s?\]|☐|⬜|◻️?)\s*/
const TICKED = /^\s*(?:\[\s?[xX✓✔]\s?\]|✅|☑️?|✔️?)\s*/

// A line that is an item of a list: "- beras", "2. Kumon", "[x] telur".
export const isListLine = (line) => BULLET.test(line) || TICKED.test(line)

// Items split on new lines, semicolons and commas, but not on a comma between
// two digits ("minyak 1,5 liter": a decimal point in Indonesian) or inside
// brackets ("rockstar (balet, renang)": one item with its details).
function splitItems(text) {
  const s = String(text || '')
  const parts = []
  let part = ''
  let depth = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth = Math.max(0, depth - 1)
    const decimal = c === ',' && /\d/.test(s[i - 1] || '') && /\d/.test(s[i + 1] || '')
    if (c === '\n' || (depth === 0 && (c === ';' || (c === ',' && !decimal)))) {
      parts.push(part)
      part = ''
      if (c === '\n') depth = 0 // a bracket left open ends with its line
    } else part += c
  }
  parts.push(part)
  return parts
}

export function parseItems(text) {
  return splitItems(text)
    .map((raw) => {
      const bare = raw.replace(BULLET, '')
      const done = TICKED.test(bare)
      const t = tidy(bare.replace(TICKED, ''))
      return { text: t.slice(0, 300), done }
    })
    .filter((i) => i.text)
}

// ---- money -----------------------------------------------------------------

// The amount of Rupiah written in an item, or null: "Rumah 17.715.228",
// "Motor Rp 850000", "Gas 150rb", "Kontrakan 1,5 jt". The last one written
// counts. A bare number is a quantity, not money: "beras 5 kg", "pajak 2026".
export function rupiah(text) {
  const re = /(?<![\d.,])(rp\.?\s*)?(\d{1,3}(?:\.\d{3})+(?![\d.])|\d+(?:[.,]\d+)?)(?:\s*(rb|ribu|k|jt|juta)\b)?/gi
  let found = null
  for (const [, rp, num, unit] of String(text || '').matchAll(re)) {
    const grouped = /^\d{1,3}(?:\.\d{3})+$/.test(num)
    if (!rp && !unit && !grouped) continue
    const value = Number(grouped ? num.replace(/\./g, '') : num.replace(',', '.'))
    const times = !unit ? 1 : /^(?:rb|ribu|k)$/i.test(unit) ? 1e3 : 1e6
    if (value > 0) found = Math.round(value * times)
  }
  return found
}

// 21065228 -> "Rp 21.065.228"
export const formatRupiah = (n) => `Rp ${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`

// ---- schedules -------------------------------------------------------------

// "setiap jam 05.30 buat teh hijau": the time of day, when it repeats (or the one
// date it is for) and what to be reminded of. Days are digits, 0 = Sunday, so
// "12345" is every working day and "0123456" every day.

export const ALL_DAYS = '0123456'
export const dayOfWeek = (date) => utc(date).getUTCDay()

export const toMinutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

const DAY_RE = String.raw`senin|selasa|rabu|kamis|jum['’]?at|sabtu|minggu|ahad`
const DOW = { minggu: 0, ahad: 0, senin: 1, selasa: 2, rabu: 3, kamis: 4, jumat: 5, sabtu: 6 }
const PART = String.raw`(?:\s*wib)?(?:\s+(pagi|siang|sore|malam)(?!\w))?`
// "jam 5", "pukul 05.30", "jam 5 sore"; or a bare "05.30" / "5:30", which needs its minutes
const TIME_JAM = new RegExp(String.raw`(?<!\w)(?:jam|pukul|pkl)\.?\s*(\d{1,2})(?:[.:](\d{2}))?(?!\d)${PART}`, 'i')
const TIME_BARE = new RegExp(String.raw`(?<![\d.:/-])(\d{1,2})[.:](\d{2})(?![\d./-])${PART}`, 'i')
const WEEKLIST = new RegExp(
  String.raw`(?<!\w)(?:setiap|tiap|stiap)\s+(hari\s+)?((?:(?:${DAY_RE})(?!\w)(?:\s*(?:,|&|/|dan|atau)\s*|\s+|$))+)`,
  'i'
)

// "jam 5 sore" is 17:00, "jam 7 malam" 19:00, "jam 5 pagi" 05:00
function hour24(h, part) {
  if (!part || h > 12) return h
  switch (part.toLowerCase()) {
    case 'pagi': return h === 12 ? 0 : h
    case 'siang': return h >= 1 && h <= 5 ? h + 12 : h
    case 'sore': return h >= 1 && h <= 11 ? h + 12 : h
    default: return h === 12 ? 0 : h >= 6 && h <= 11 ? h + 12 : h // malam
  }
}

// -> { ok: true, time: 'HH:MM', days, date, task } (date is for a one-off, days
// for a repeating one), or { ok: false, error } with error one of time, hour,
// when, task, minggu or long
export function parseSchedule(text, today) {
  let s = tidy(text)
    .replace(/^(?:ingatkan|ingetin|ingatin)\s+/i, '')
    .replace(/^(?:saya|aku|kami|kita)\s+/i, '')
  const cutOut = (m) => {
    s = tidy(s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length))
  }

  const found = TIME_JAM.exec(s) || TIME_BARE.exec(s)
  if (!found) return { ok: false, error: 'time' }
  const minute = found[2] === undefined ? 0 : Number(found[2])
  if (Number(found[1]) > 23 || minute > 59) return { ok: false, error: 'hour' }
  const hour = hour24(Number(found[1]), found[3])
  cutOut(found)

  let days = null
  let m = /(?<!\w)(?:setiap|tiap|stiap)\s+hari\s+kerja(?!\w)/i.exec(s)
  if (m) days = '12345'
  if (!m) {
    m = /(?<!\w)(?:setiap|tiap|stiap)\s+(?:akhir\s+pekan|weekend)(?!\w)/i.exec(s)
    if (m) days = '06'
  }
  if (!m) {
    m = WEEKLIST.exec(s)
    if (m) {
      const names = m[2].toLowerCase().match(new RegExp(DAY_RE, 'g'))
      // "setiap minggu" means every week or every Sunday, so it is asked about
      if (names.length === 1 && names[0] === 'minggu' && !m[1]) return { ok: false, error: 'minggu' }
      days = [...new Set(names.map((n) => DOW[n.replace(/['’]/g, '')]))].sort().join('')
    }
  }
  if (!m) {
    m = /(?<!\w)(?:(?:setiap|tiap|stiap|per)\s+(?:hari|pagi|siang|sore|malam)|every\s*day|daily|harian)(?!\w)/i.exec(s)
    if (m) days = ALL_DAYS
  }
  if (m) cutOut(m)
  // "setiap jam 05.30 ...": once the time is out, a "setiap" left at either end is "every day"
  if (!m) {
    const bare = /^(?:setiap|tiap|stiap)(?!\w)\s*|\s+(?:setiap|tiap|stiap)$/i.exec(s)
    if (bare) {
      days = ALL_DAYS
      cutOut(bare)
    }
  }

  let date = null
  if (!days) {
    const d = findDate(s, today)
    if (!d) return { ok: false, error: 'when' }
    date = d.date
    s = cut(s, d)
  }

  const task = tidy(s.replace(/^(?:untuk|utk|agar|supaya|yaitu|yakni)\s+/i, ''))
  if (task.length < 2) return { ok: false, error: 'task' }
  if (task.length > 200) return { ok: false, error: 'long' }
  return {
    ok: true,
    time: `${pad(hour)}:${pad(minute)}`,
    days: date ? '' : days,
    date,
    task: task[0].toUpperCase() + task.slice(1),
  }
}

// The first date a reminder goes out on, given the date and time it is now
export function nextRun({ days, date, time }, today, nowTime) {
  if (date) return date
  for (let i = 0; i < 8; i++) {
    const d = addDays(today, i)
    if (days.includes(String(dayOfWeek(d))) && (i > 0 || toMinutes(time) > toMinutes(nowTime))) return d
  }
  return null
}

// ---- intents ---------------------------------------------------------------

const FILLER_START = /^(?:tolong|mohon|coba|minta|bisa|please|pls|mbak|mba|bi|bik|bibi|bude|asisten)\s+/i
const FILLER_END = /\s+(?:ya+|yah|dong|donk|deh|ya mbak|ya bi|please|pls|makasih|terima kasih|thanks)$/i

const INTENTS = [
  ['help', /^(?:start|help|bantuan|panduan|menu|perintah|tolong|halo|hai|hi|assalamualaikum|assalamu'alaikum|\?)$/i],
  [
    'uncheck',
    /^(?:batal(?:kan)?\s+(?:centang|ceklis|contreng|centangnya)|hapus\s+(?:centang|ceklis|contreng)(?:nya)?|uncentang|uncheck|belum(?:\s+(?:jadi|selesai|beres))?)(?=\s|$)/i,
  ],
  ['check', /^(?:centang(?:in|kan)?|ceklis|contreng|tandai|check|selesai(?:kan)?|sudah|udah|beres|done)(?=\s|$)/i],
  ['create', /^(?:catat(?:kan)?|catet(?:in)?|buat(?:kan|in)?|bikin(?:in|kan)?|simpan|tulis(?:kan)?)(?=\s|$)/i],
  ['add', /^(?:tambah(?:kan|in)?|masukkan|masukin)(?=\s|$)/i],
  ['update', /^(?:ubah|ganti|edit|update|perbarui|koreksi|ralat|rubah)(?=\s|$)/i],
  ['delete', /^(?:hapus(?:kan)?|buang|delete|remove|hilangkan|del)(?=\s|$)/i],
  // "jadwalkan setiap jam 05.30 ...", and "ingatkan setiap ..." which can only mean this
  ['schedule', /^(?:jadwalkan|jadwalin|jadwal\s+baru|pengingat\s+baru|(?:ingatkan|ingetin|ingatin)\s+(?=setiap|tiap))(?=\s|$|setiap|tiap)/i],
  ['reminders', /^(?:jadwal|jadwalku|pengingat|pengingatku)(?=\s|$)/i],
  ['search', /^(?:cari(?:kan|in)?|find|search|temukan)(?=\s|$)/i],
  ['recap', /^(?:rekap(?:an)?|ringkasan|laporan|summary)(?=\s|$)/i],
  ['list', /^(?:daftar|list|semua)(?=\s|$)/i],
  ['view', /^(?:lihat(?:kan)?|liat(?:in)?|tampilkan|tunjukkan|tunjukin|buka|cek|get|show|isi)(?=\s|$)/i],
]

// "catat ini ...", "catat berikut ...": a first line that is about the list
// below it rather than its name
export const PREAMBLE = /^(?:ini|berikut(?:nya)?|yang\s+ini|yg\s+ini|(?:di\s*)?bawah\s+ini|list\s+ini|daftar\s+ini)(?=$|[\s,.:!])/i

const NOUN = /^(?:checklist|cheklist|ceklist|ceklis|cek\s?list|check\s?list|list|catatan|catetan|note|notes)(?=\s|$)\s*/i
const ITEM_NOUN = /^(?:item|barang|poin)(?=\s|$)\s*/i

// Telegram sends "/cari@SomeBot beras" in groups; the command is just "cari beras".
export function parse(raw) {
  let text = String(raw || '').trim()
  text = text.replace(/^\/([a-z_]+)(?:@\w+)?/i, (_, c) => c.replace(/_/g, ' '))
  text = text.replace(/^@\w+\s*/, '')
  for (let i = 0; i < 3 && FILLER_START.test(text); i++) {
    const rest = text.replace(FILLER_START, '')
    if (!INTENTS.some(([, re]) => re.test(rest))) break
    text = rest
  }
  text = text.replace(/[\s.!]+$/, '').replace(FILLER_END, '').trim()

  for (const [intent, re] of INTENTS) {
    const m = text.match(re)
    if (!m) continue
    let body = text.slice(m[0].length).replace(/^[\s:]+/, '')
    const noun = NOUN.test(body)
    body = body.replace(NOUN, '')
    const itemNoun = ITEM_NOUN.test(body)
    body = body.replace(ITEM_NOUN, '')
    return { intent, verb: m[0].toLowerCase(), body: body.trim(), noun, itemNoun, text }
  }
  return { intent: 'unknown', body: text, noun: false, itemNoun: false, text }
}

// "1, 3 dan 5", "2-4", "1 3 5", "beras, telur", "semua"
export function itemRefs(text) {
  const t = tidy(text)
  if (/^(?:semua(?:nya)?|all|semua item)$/i.test(t)) return { all: true, refs: [] }
  const refs = []
  for (const part of t.split(/\s*[,;&]\s*|\s+dan\s+/i)) {
    const p = tidy(part).replace(/^(?:no\.?|nomor|item)\s*/i, '')
    if (!p) continue
    const range = p.match(/^(\d{1,3})\s*(?:-|s\.?d\.?|sampai)\s*(\d{1,3})$/i)
    if (range) {
      const [a, b] = [+range[1], +range[2]].sort((x, y) => x - y)
      for (let n = a; n <= b && n - a < 100; n++) refs.push({ n })
    } else if (/^\d{1,3}(?:\s+\d{1,3})*$/.test(p)) {
      for (const n of p.split(/\s+/)) refs.push({ n: +n })
    } else refs.push({ text: p })
  }
  return { all: false, refs }
}

// A trailing list of numbers after a name: "centang belanja 1, 3" -> belanja + [1, 3]
export function trailingNumbers(text) {
  const m = tidy(text).match(/^(.*?\S)\s+((?:no\.?\s*|nomor\s+)?\d{1,3}(?:\s*(?:-|sampai)\s*\d{1,3})?(?:\s*(?:,|&|dan|\s)\s*\d{1,3}(?:\s*(?:-|sampai)\s*\d{1,3})?)*)$/i)
  return m ? { name: m[1], numbers: m[2] } : null
}

export const parseUsers = (spec) => {
  const users = new Map()
  for (const part of String(spec || '').split(',')) {
    const m = part.trim().match(/^(-?\d+)\s*(?::\s*(.+))?$/)
    if (m) users.set(m[1], (m[2] || '').trim())
  }
  return users
}
