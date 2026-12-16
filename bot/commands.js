// Turns a chat message (or a button press) into changes to the checklists and
// a reply. Knows nothing about Telegram: a reply is { text, keyboard }, and
// `last` is the checklist this chat should treat as "the one we were just on".
// `miss` marks a reply that found nothing to act on, which the AI gets a go at.

import {
  addMonths,
  cut,
  dayOfWeek,
  findDate,
  findMonth,
  formatRupiah,
  isListLine,
  itemRefs,
  nextRun,
  norm,
  parse,
  parseItems,
  parseSchedule,
  PREAMBLE,
  rupiah,
  tidy,
  toMinutes,
  trailingNumbers,
} from './parse.js'
import {
  checklistView,
  esc,
  help,
  hhmm,
  listOverview,
  longDate,
  monthName,
  monthlyRecap,
  reminderList,
  scheduleLabel,
  searchResults,
  shortDate,
} from './messages.js'

const MAX_ITEMS = 100
const MAX_NAME = 100
const MAX_REMINDERS = 30

const LIST_WORD = /^(?:checklist|cheklist|ceklist|ceklis|list|catatan|catetan)\s+/i
const THIS_ONE = /^(?:ini|itu|tadi|terakhir|yang tadi|yg tadi|yang terakhir|yang ini)$/i
const COLON = /(?<!\d):|:(?!\d)/

const gap = (a, b) => Math.abs(Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`))

// Names repeat month after month ("Belanja Bulanan"); the one meant is the one
// nearest to today, or the one this chat was just looking at.
const nearestTo = (lists, today) =>
  lists.reduce((best, l) => {
    const d = gap(l.date, today) - gap(best.date, today)
    return d < 0 || (d === 0 && l.date > best.date) ? l : best
  })

const capitalise = (s) => (s === s.toLowerCase() ? s.charAt(0).toUpperCase() + s.slice(1) : s)

const notFound = (ref, ctx) => ({
  text: `Maaf, ${esc(ctx.who)}, saya tidak menemukan checklist "<b>${esc(ref)}</b>".\nKetik <b>daftar</b> untuk melihat semua checklist, atau <b>cari ${esc(ref)}</b>.`,
  miss: true,
})

const which = (lists, ctx) =>
  listOverview(lists, { title: 'Ada beberapa checklist yang cocok. Yang mana?', today: ctx.today })

const noTarget = (example) => ({
  text: `Untuk checklist yang mana? Sebutkan namanya, misalnya: <code>${example}</code>\nAtau buka dulu dengan <b>lihat &lt;nama&gt;</b>, lalu perintah berikutnya berlaku untuk checklist itu.`,
  miss: true,
})

// ---- finding things ---------------------------------------------------------

async function resolve(ref, ctx, { exact = false } = {}) {
  const r = tidy(ref).replace(LIST_WORD, '')
  if (!r) return { none: true }
  if (THIS_ONE.test(r)) {
    const current = ctx.last && (await ctx.store.list(ctx.last))
    return current ? { list: current } : { none: true }
  }

  const lists = await ctx.store.lists()
  const hash = r.match(/^#\s*(\d+)$/)
  if (hash) {
    const l = lists.find((x) => x.id === Number(hash[1]))
    return l ? { list: l } : { none: true }
  }

  const match = (pool, n) => {
    let hits = pool.filter((l) => norm(l.name) === n)
    if (!hits.length && !exact) hits = pool.filter((l) => norm(l.name).includes(n))
    if (!hits.length && !exact) {
      const words = n.split(' ')
      hits = pool.filter((l) => words.every((w) => norm(l.name).includes(w)))
    }
    return hits
  }

  // "belanja 20 desember" narrows by date; a name that merely contains a date
  // ("Kado 17 Agustus") still matches as a whole
  const d = findDate(r, ctx.today)
  let hits = []
  if (d) {
    const n = norm(cut(r, d))
    const onDay = lists.filter((l) => l.date === d.date)
    hits = n ? match(onDay, n) : onDay
  }
  if (!hits.length) hits = match(lists, norm(r))
  if (!hits.length) return { none: true }

  const mine = hits.find((l) => l.id === ctx.last)
  if (hits.length === 1 || new Set(hits.map((l) => norm(l.name))).size === 1)
    return { list: mine || nearestTo(hits, ctx.today) }
  if (mine && !d) return { list: mine }
  return { many: hits }
}

// Tries every " ke " (or " di ", ...) from the right, and keeps the first split
// whose right-hand side names a checklist: "ongkos ke bandara ke mudik".
async function splitTarget(body, words, ctx) {
  const re = new RegExp(String.raw`\s(?:${words.join('|')})\s`, 'gi')
  const cuts = [...body.matchAll(re)].reverse()
  for (const m of cuts) {
    const left = tidy(body.slice(0, m.index))
    const right = tidy(body.slice(m.index + m[0].length))
    if (!left || !right) continue
    const r = await resolve(right, ctx)
    if (r.list || r.many) return { left, ...r }
  }
  return null
}

// Works out which checklist a command is about and what it says about items.
// Returns { list, refs } with list null when nothing named one.
async function locate(body, ctx, words) {
  const colon = body.search(COLON)
  if (colon > 0) {
    const left = tidy(body.slice(0, colon))
    const r = await resolve(left, ctx)
    if (r.list) return { list: r.list, refs: body.slice(colon + 1) }
    if (r.many) return { reply: which(r.many, ctx) }
  }
  const split = await splitTarget(body, words, ctx)
  if (split?.list) return { list: split.list, refs: split.left }
  if (split?.many) return { reply: which(split.many, ctx) }
  const tail = trailingNumbers(body)
  if (tail) {
    const r = await resolve(tail.name, ctx)
    if (r.list) return { list: r.list, refs: tail.numbers }
  }
  return { list: null, refs: body }
}

function matchItems(q, items, prefer) {
  const n = norm(q)
  let hits = items.filter((i) => norm(i.text) === n)
  if (!hits.length) hits = items.filter((i) => norm(i.text).includes(n))
  // "sudah beli beras" names the item "beras" inside a longer phrase
  if (!hits.length) hits = items.filter((i) => norm(i.text).length >= 3 && n.includes(norm(i.text)))
  if (hits.length > 1 && prefer) {
    const p = hits.filter(prefer)
    if (p.length) hits = p
  }
  return hits
}

function pickItems(text, items, prefer) {
  const { all, refs } = itemRefs(text)
  if (all) return { found: [...items], missing: [], unclear: [] }
  const found = []
  const missing = []
  const unclear = []
  for (const r of refs) {
    if (r.n) {
      const it = items[r.n - 1]
      if (it) found.push(it)
      else missing.push(String(r.n))
      continue
    }
    const hits = matchItems(r.text, items, prefer)
    if (hits.length === 1) found.push(hits[0])
    else if (!hits.length) missing.push(r.text)
    else unclear.push({ text: r.text, hits })
  }
  // "sabun, sampo" may be a single item that was written with its comma
  if (!found.length && refs.length > 1) {
    const whole = matchItems(text, items, prefer)
    if (whole.length === 1) return { found: whole, missing: [], unclear: [] }
  }
  return { found: [...new Map(found.map((i) => [i.id, i])).values()], missing, unclear }
}

// Items named without a checklist: first the one this chat was on, then all of them.
async function findItems(refs, ctx, prefer) {
  if (ctx.last) {
    const list = await ctx.store.list(ctx.last)
    if (list) {
      const got = pickItems(refs, list.items, prefer)
      if (got.found.length && !got.missing.length && !got.unclear.length) return { list, ...got }
    }
  }
  const { refs: parts } = itemRefs(refs)
  if (parts.some((p) => p.n)) return { needList: true }
  const everything = await ctx.store.items()
  const got = pickItems(refs, everything, prefer)
  return { list: null, ...got }
}

const view = async (id, ctx, note) => {
  const list = await ctx.store.list(id)
  if (!list) return { text: 'Checklist itu sudah tidak ada.', last: null }
  return { ...checklistView(list, { today: ctx.today, note }), last: list.id }
}

const names = (items) => items.map((i) => esc(i.text)).join(', ')

const choose = (unclear, kind, ctx) => ({
  text: `Ada beberapa item yang cocok dengan "<b>${esc(unclear.text)}</b>". Yang mana?`,
  keyboard: unclear.hits.slice(0, 8).map((i) => [
    { text: `${i.done ? '✅' : '⬜'} ${i.text.slice(0, 24)} · ${(i.list_name || '').slice(0, 18)} ${i.list_date ? shortDate(i.list_date, ctx.today) : ''}`.trim(), data: `${kind}:${i.id}` },
  ]),
})

// ---- the commands -------------------------------------------------------------

async function create(cmd, ctx) {
  const body = cmd.body
  if (/^(?:rekap|ringkasan|laporan)\b/i.test(body)) return recap({ ...cmd, body: body.replace(/^\S+\s*/, '') }, ctx)
  if (!body)
    return { text: 'Mau mencatat apa? Contoh:\n<code>catat Belanja Bulanan 20 Desember: beras, minyak goreng, telur</code>' }

  // "buat jadwal setiap jam 5 ...": a reminder, when what follows reads as one;
  // otherwise "jadwal" is just the start of a checklist's name
  const sched = body.match(/^(?:jadwal|pengingat)\s+(\S.*)$/is)
  if (sched && parseSchedule(sched[1], ctx.today).ok) return schedule({ ...cmd, body: sched[1] }, ctx)

  let header = body
  let rest = ''
  const nl = body.indexOf('\n')
  if (nl >= 0) {
    header = body.slice(0, nl)
    rest = body.slice(nl + 1)
  }
  const colon = header.search(COLON)
  if (colon >= 0) {
    rest = header.slice(colon + 1) + (rest ? `\n${rest}` : '')
    header = header.slice(0, colon)
  }

  let d = findDate(header, ctx.today)
  let title = tidy(d ? cut(header, d) : header)

  // "catat ini utk anak kita,\nKursus Nana:\n1. Ngaji\n2. Kumon": the first
  // line is about the list, and the name is the heading under it, a line that
  // is not an item and ends in a colon or has a list below it
  if (PREAMBLE.test(title)) {
    title = tidy(title.replace(PREAMBLE, '').replace(/^(?:untuk|utk|buat|tentang)\s+/i, ''))
    const lines = rest.split('\n')
    const at = lines.findIndex((l) => tidy(l))
    const line = lines[at] ?? ''
    const c = line.search(COLON)
    if (at >= 0 && !isListLine(line) && (c >= 0 || lines.slice(at + 1).some(isListLine))) {
      let heading = c >= 0 ? line.slice(0, c) : line
      rest = [c >= 0 ? line.slice(c + 1) : '', ...lines.slice(at + 1)].join('\n')
      if (!d) {
        d = findDate(heading, ctx.today)
        if (d) heading = cut(heading, d)
      }
      title = tidy(heading)
    }
  }

  const date = d ? d.date : ctx.today
  let name = capitalise(title.slice(0, MAX_NAME))
  if (!name) name = `Catatan ${shortDate(date, ctx.today)}`
  const items = parseItems(rest)
  if (items.length > MAX_ITEMS) return { text: `Maaf, satu checklist paling banyak ${MAX_ITEMS} item.` }

  const same = (await ctx.store.lists({ from: date, to: date })).find((l) => norm(l.name) === norm(name))
  if (same) {
    if (same.total + items.length > MAX_ITEMS) return { text: `Maaf, satu checklist paling banyak ${MAX_ITEMS} item.` }
    if (items.length) await ctx.store.addItems(same.id, items, ctx.who)
    return view(
      same.id,
      ctx,
      `Checklist <b>${esc(same.name)}</b> untuk ${longDate(date)} sudah ada${items.length ? `; ${items.length} item saya tambahkan ke sana.` : '.'}`
    )
  }

  const id = await ctx.store.create({ name, date, by: ctx.who, items })
  return view(
    id,
    ctx,
    `Siap, ${esc(ctx.who)}. Checklist <b>${esc(name)}</b> untuk ${longDate(date)} sudah saya catat` +
      (items.length ? ` dengan ${items.length} item.` : '. Belum ada item — tambahkan dengan, misalnya: <code>tambah sabun, sampo</code>')
  )
}

async function add(cmd, ctx) {
  if (cmd.noun) return create(cmd, ctx) // "tambah checklist ..." starts a new one
  const body = cmd.body
  if (!body) return { text: 'Mau menambahkan apa? Contoh: <code>tambah sabun, sampo ke belanja bulanan</code>' }

  let target = null
  let itemsText = body
  const sep = body.search(/(?<!\d):|:(?!\d)|\n/)
  if (sep >= 0) {
    const left = tidy(body.slice(0, sep).replace(/^(?:ke|di|dalam|untuk|pada)\s+/i, ''))
    itemsText = body.slice(sep + 1)
    if (left) {
      const r = await resolve(left, ctx)
      if (r.many) return which(r.many, ctx)
      if (r.none) return notFound(left, ctx)
      target = r.list.id
    }
  } else {
    const split = await splitTarget(body, ['ke', 'di', 'dalam', 'untuk'], ctx)
    if (split?.many) return which(split.many, ctx)
    if (split?.list) {
      target = split.list.id
      itemsText = split.left
    }
  }
  target ??= ctx.last
  if (!target) return noTarget('tambah sabun ke belanja bulanan')
  const list = await ctx.store.list(target)
  if (!list) return noTarget('tambah sabun ke belanja bulanan')

  const items = parseItems(itemsText)
  if (!items.length) return { text: 'Item apa yang mau ditambahkan?' }
  if (list.total + items.length > MAX_ITEMS) return { text: `Maaf, satu checklist paling banyak ${MAX_ITEMS} item.` }
  await ctx.store.addItems(list.id, items, ctx.who)
  return view(list.id, ctx, `Siap, ${items.length} item saya tambahkan ke <b>${esc(list.name)}</b>.`)
}

async function tick(cmd, ctx, done) {
  const body = cmd.body
  const example = done ? 'centang beras di belanja bulanan' : 'batal centang telur di belanja bulanan'
  if (!body) return { text: `Item mana? Contoh: <code>${example}</code>` }

  const prefer = (i) => Boolean(i.done) !== done
  const where = await locate(body, ctx, ['di', 'dari', 'pada', 'dalam'])
  if (where.reply) return where.reply

  let list
  let got
  if (where.list) {
    list = await ctx.store.list(where.list.id)
    got = pickItems(where.refs, list.items, prefer)
  } else {
    got = await findItems(where.refs, ctx, prefer)
    if (got.needList) return noTarget(`${done ? 'centang' : 'batal centang'} belanja bulanan 1, 3`)
    list = got.list
  }
  if (got.unclear.length) return choose(got.unclear[0], done ? 'c' : 'u', ctx)
  if (!got.found.length) return { text: `Maaf, item "<b>${esc(got.missing.join(', ') || body)}</b>" tidak ketemu.`, miss: true }

  await ctx.store.setDone(got.found.map((i) => i.id), done, ctx.who)
  const listId = list ? list.id : got.found[0].checklist_id
  const others = got.found.filter((i) => i.checklist_id !== listId)
  let note = done ? `✅ Sudah saya centang: ${names(got.found)}.` : `↩️ Centang dibatalkan: ${names(got.found)}.`
  if (got.missing.length) note += `\nTidak ketemu: ${esc(got.missing.join(', '))}.`
  if (others.length) note += `\n(${others.length} di antaranya ada di checklist lain.)`
  const after = await ctx.store.list(listId)
  if (done && after.total && after.done === after.total)
    note += `\n🎉 Alhamdulillah, semua item di <b>${esc(after.name)}</b> sudah selesai.`
  return view(listId, ctx, note)
}

async function update(cmd, ctx) {
  const body = cmd.body
  const rename = body.match(/^nama(?:nya)?\s*(.*)$/is)
  const redate = body.match(/^(?:tanggal(?:nya)?|tgl\.?(?:nya)?)\s*(.*)$/is)

  if (rename || (cmd.noun && !redate)) {
    const rest = (rename ? rename[1] : body).replace(LIST_WORD, '')
    const m = rest.match(/^(.*?)(?:^|\s)(?:jadi|menjadi)\s+(.+)$/is)
    if (!m) return { text: 'Contoh: <code>ganti nama belanja bulanan jadi belanja akhir tahun</code>' }
    let id = ctx.last
    if (tidy(m[1])) {
      const r = await resolve(m[1], ctx)
      if (r.many) return which(r.many, ctx)
      if (r.none) return notFound(tidy(m[1]), ctx)
      id = r.list.id
    }
    if (!id) return noTarget('ganti nama belanja bulanan jadi belanja akhir tahun')
    const name = tidy(m[2]).slice(0, MAX_NAME)
    if (!name) return { text: 'Nama barunya apa?' }
    await ctx.store.rename(id, name)
    return view(id, ctx, `Siap, namanya sudah saya ganti menjadi <b>${esc(name)}</b>.`)
  }

  if (redate) {
    const rest = redate[1].replace(LIST_WORD, '')
    const seps = [...rest.matchAll(/(?:^|\s)(?:jadi|menjadi|ke)\s/gi)]
    if (!seps.length) return { text: 'Contoh: <code>ubah tanggal belanja bulanan jadi 27 Desember</code>' }
    const at = seps[seps.length - 1]
    const left = tidy(rest.slice(0, at.index))
    const d = findDate(rest.slice(at.index + at[0].length), ctx.today)
    if (!d) return { text: 'Tanggal barunya belum saya pahami. Contoh: besok, senin depan, 27 Desember, 27/12/2026.' }
    let id = ctx.last
    if (left) {
      const r = await resolve(left, ctx)
      if (r.many) return which(r.many, ctx)
      if (r.none) return notFound(left, ctx)
      id = r.list.id
    }
    if (!id) return noTarget('ubah tanggal belanja bulanan jadi 27 Desember')
    await ctx.store.redate(id, d.date)
    return view(id, ctx, `Siap, saya pindahkan ke ${longDate(d.date)}.`)
  }

  // an item: "ubah beras di belanja jadi beras 10 kg"
  const m = body.match(/^(.*?)\s(?:jadi|menjadi)\s+(.+)$/is)
  if (!m) return { text: 'Contoh: <code>ubah beras di belanja bulanan jadi beras 10 kg</code>' }
  const text = tidy(m[2]).slice(0, 300)
  const where = await locate(tidy(m[1]), ctx, ['di', 'pada', 'dalam', 'dari'])
  if (where.reply) return where.reply
  let got
  if (where.list) got = pickItems(where.refs, (await ctx.store.list(where.list.id)).items)
  else {
    got = await findItems(where.refs, ctx)
    if (got.needList) return noTarget('ubah 2 di belanja bulanan jadi beras 10 kg')
  }
  if (got.unclear.length || got.found.length > 1)
    return { text: `Ada beberapa item yang cocok dengan "<b>${esc(tidy(m[1]))}</b>". Sebutkan nomornya, misalnya: <code>ubah 2 di belanja bulanan jadi ${esc(text)}</code>` }
  if (!got.found.length) return { text: `Maaf, item "<b>${esc(tidy(m[1]))}</b>" tidak ketemu.`, miss: true }
  const item = got.found[0]
  await ctx.store.editItem(item.id, text)
  return view(item.checklist_id, ctx, `Siap, "${esc(item.text)}" sudah saya ubah menjadi "<b>${esc(text)}</b>".`)
}

const confirmDelete = (list, ctx) => ({
  text: `Hapus checklist <b>${esc(list.name)}</b> (${longDate(list.date)}) beserta ${list.total} itemnya? Ini tidak bisa dibatalkan.`,
  keyboard: [[{ text: '🗑 Ya, hapus', data: `dy:${list.id}` }, { text: 'Batal', data: 'dn' }]],
  last: list.id,
})

async function remove(cmd, ctx) {
  const body = cmd.body

  if (cmd.noun) {
    const id = body ? null : ctx.last
    if (!body && !id) return noTarget('hapus checklist belanja bulanan')
    let list
    if (id) list = await ctx.store.list(id)
    else {
      const r = await resolve(body, ctx)
      if (r.many) return which(r.many, ctx)
      if (r.none) return notFound(body, ctx)
      list = await ctx.store.list(r.list.id)
    }
    if (!list) return noTarget('hapus checklist belanja bulanan')
    return confirmDelete(list, ctx)
  }
  if (!body) return { text: 'Mau menghapus apa? Contoh: <code>hapus telur dari belanja bulanan</code> atau <code>hapus checklist belanja bulanan</code>' }

  // "hapus jadwal 3": a reminder, not an item
  const sched = body.match(/^(?:jadwal|pengingat)\s+(\S.*)$/is)
  if (sched) return removeReminder(sched[1], ctx)

  // "hapus yang sudah dicentang (dari belanja)"
  const ticked = body.match(
    /^(?:semua\s+)?(?:item\s+)?(?:yang|yg)?\s*(?:sudah|udah)?\s*(?:di)?(?:centang|ceklis|selesai|tercentang|beres)(?:\s+(?:di|dari|pada)\s+(.+))?$/i
  )
  if (ticked) {
    let id = ctx.last
    if (ticked[1]) {
      const r = await resolve(ticked[1], ctx)
      if (r.many) return which(r.many, ctx)
      if (r.none) return notFound(ticked[1], ctx)
      id = r.list.id
    }
    if (!id) return noTarget('hapus yang sudah dicentang dari belanja bulanan')
    const list = await ctx.store.list(id)
    if (!list) return noTarget('hapus yang sudah dicentang dari belanja bulanan')
    const gone = list.items.filter((i) => i.done)
    await ctx.store.removeItems(gone.map((i) => i.id))
    return view(id, ctx, gone.length ? `🧹 ${gone.length} item yang sudah dicentang saya hapus dari <b>${esc(list.name)}</b>.` : 'Belum ada item yang dicentang.')
  }

  // the exact name of a checklist and nothing else: the whole checklist, after asking
  if (!/\s(?:dari|di|pada|dalam)\s/i.test(body)) {
    const r = await resolve(body, ctx, { exact: true })
    if (r.list) return confirmDelete(await ctx.store.list(r.list.id), ctx)
  }

  const where = await locate(body, ctx, ['dari', 'di', 'pada', 'dalam'])
  if (where.reply) return where.reply
  let got
  if (where.list) got = { list: where.list, ...pickItems(where.refs, (await ctx.store.list(where.list.id)).items) }
  else {
    got = await findItems(where.refs, ctx)
    if (got.needList) return noTarget('hapus 2 dari belanja bulanan')
  }
  if (got.unclear.length)
    return { text: `Ada beberapa item yang cocok dengan "<b>${esc(got.unclear[0].text)}</b>". Sebutkan nomornya atau checklistnya, misalnya: <code>hapus 2 dari belanja bulanan</code>` }
  if (!got.found.length) {
    const r = await resolve(body, ctx)
    if (r.list) return confirmDelete(await ctx.store.list(r.list.id), ctx)
    return { text: `Maaf, "<b>${esc(body)}</b>" tidak ketemu.`, miss: true }
  }
  const listId = got.found[0].checklist_id
  await ctx.store.removeItems(got.found.map((i) => i.id))
  let note = `🗑 Sudah saya hapus: ${names(got.found)}.`
  if (got.missing.length) note += `\nTidak ketemu: ${esc(got.missing.join(', '))}.`
  return view(listId, ctx, note)
}

// what "daftar" shows: this month, what is coming, and anything still open
async function overview(ctx, { openOnly = false } = {}) {
  const from = `${ctx.today.slice(0, 7)}-01`
  const lists = (await ctx.store.lists()).filter((l) =>
    openOnly ? l.total > l.done : l.date >= from || l.total > l.done
  )
  return listOverview(lists.slice(-30), {
    title: openOnly ? '⏳ <b>Checklist yang belum tuntas</b>' : '📋 <b>Checklist bulan ini dan yang belum tuntas</b>',
    today: ctx.today,
    empty: openOnly
      ? 'Alhamdulillah, semua checklist sudah tuntas.'
      : 'Belum ada checklist. Coba: <code>catat Belanja Bulanan: beras, minyak, telur</code>',
  })
}

const NOISE = /\b(?:checklist|ceklis|list|catatan|yang|yg|untuk|semua|di|pada|tanggal|tgl)\b/gi
const onlyNoise = (s) => !tidy(s.replace(NOISE, ''))

// a date or month on its own, as in "lihat besok" or "daftar desember"
async function byWhen(body, ctx) {
  const d = findDate(body, ctx.today)
  if (d && onlyNoise(cut(body, d))) {
    const lists = await ctx.store.lists({ from: d.date, to: d.date })
    if (lists.length === 1) return view(lists[0].id, ctx)
    return listOverview(lists, {
      title: `📅 <b>Checklist ${longDate(d.date)}</b>`,
      today: ctx.today,
      empty: `Belum ada checklist untuk ${longDate(d.date)}.`,
    })
  }
  const m = findMonth(body, ctx.today)
  if (m && onlyNoise(cut(body, m))) {
    const lists = await ctx.store.lists({ from: `${m.month}-01`, to: `${m.month}-31` })
    return listOverview(lists, {
      title: `📅 <b>Checklist ${esc(monthName(m.month))}</b>`,
      today: ctx.today,
      empty: `Belum ada checklist di ${esc(monthName(m.month))}.`,
    })
  }
  return null
}

async function show(cmd, ctx) {
  const body = cmd.body
  if (!body) return overview(ctx)
  if (THIS_ONE.test(body)) return ctx.last ? view(ctx.last, ctx) : overview(ctx)
  if (/^(?:jadwal|pengingat)$/i.test(body)) return reminders(cmd, ctx)
  const when = await byWhen(body, ctx)
  if (when) return when
  const r = await resolve(body, ctx)
  if (r.list) return view(r.list.id, ctx)
  if (r.many) return which(r.many, ctx)
  return notFound(body, ctx)
}

async function list(cmd, ctx) {
  const body = cmd.body
  if (!body || /^(?:checklist|semua|semuanya|lengkap)$/i.test(body)) return overview(ctx)
  if (/^(?:jadwal|pengingat)$/i.test(body)) return reminders(cmd, ctx)
  if (/^(?:yang\s+|yg\s+)?belum\s+(?:selesai|tuntas|beres|dicentang)$/i.test(body)) return overview(ctx, { openOnly: true })
  const when = await byWhen(body, ctx)
  if (when) return when
  // "daftar belanja" is just as likely the name of a checklist
  for (const ref of [cmd.text, body]) {
    const r = await resolve(ref, ctx)
    if (r.list) return view(r.list.id, ctx)
    if (r.many) return which(r.many, ctx)
  }
  return notFound(body, ctx)
}

async function search(cmd, ctx) {
  const q = tidy(cmd.body)
  if (q.length < 2) return { text: 'Mau cari apa? Contoh: <code>cari beras</code>' }
  return searchResults(q, await ctx.store.search(q, 30), { today: ctx.today })
}

async function recap(cmd, ctx) {
  const m = findMonth(cmd.body || '', ctx.today)
  const month = m ? m.month : ctx.today.slice(0, 7)
  return monthlyRecap(await recapData(ctx.store, month, ctx.who, ctx.today))
}

export async function recapData(store, month, who, today) {
  const next = addMonths(month, 1)
  return {
    month,
    who,
    today,
    lists: await store.month(month),
    upcoming: await store.lists({ from: `${next}-01`, to: `${next}-31` }),
  }
}

async function unknown(cmd, ctx) {
  const r = await resolve(cmd.text, ctx, { exact: true })
  if (r.list) return view(r.list.id, ctx)
  return {
    text: `Maaf, ${esc(ctx.who)}, saya belum paham maksudnya. 🙏\nKetik <b>bantuan</b> untuk melihat contoh perintah.`,
    miss: true,
  }
}

// ---- reminders: "jadwalkan setiap jam 05.30 buat teh hijau" ----------------------
// They are saved here; bot/telegram.js sends them when the time comes.

const SCHEDULE_EXAMPLE = '<code>jadwalkan setiap jam 05.30 buat teh hijau dan air cuka lemon madu</code>'

const WHY = {
  time: 'saya belum menemukan jamnya. Tulis jamnya, misalnya <b>jam 05.30</b>.',
  hour: 'jamnya tidak valid. Jam 0–23 dan menit 0–59, misalnya <b>jam 05.30</b>.',
  when: 'saya belum tahu kapan harus mengingatkan. Tulis <b>setiap hari</b>, <b>setiap senin dan kamis</b>, <b>setiap hari kerja</b>, atau tanggalnya, misalnya <b>besok</b>.',
  task: 'apa yang harus diingatkan? Tulis kegiatannya setelah jam dan harinya.',
  minggu: '"setiap minggu" belum jelas. Tulis harinya, misalnya <b>setiap hari minggu</b> atau <b>setiap senin</b>.',
  long: 'pengingatnya terlalu panjang. Paling banyak 200 huruf.',
}

const noChat = { text: 'Maaf, pengingat hanya bisa dipakai dari chat Telegram.' }

async function schedule(cmd, ctx) {
  if (ctx.chat === undefined) return noChat
  if (!cmd.body) return { text: `Mau diingatkan apa, dan kapan? Contoh:\n${SCHEDULE_EXAMPLE}` }

  const p = parseSchedule(cmd.body, ctx.today)
  if (!p.ok)
    return { text: `Maaf, ${esc(ctx.who)}, ${WHY[p.error]}\nContoh: ${SCHEDULE_EXAMPLE}`, miss: true }

  const nowTime = ctx.time || '00:00'
  if (p.date && (p.date < ctx.today || (p.date === ctx.today && toMinutes(p.time) <= toMinutes(nowTime))))
    return { text: `Maaf, ${esc(ctx.who)}, jam ${hhmm(p.time)} pada ${longDate(p.date)} sudah lewat.` }

  const mine = await ctx.store.reminders(ctx.chat, ctx.today)
  const same = mine.find((r) => r.time === p.time && r.days === p.days && (r.date || '') === (p.date || '') && norm(r.text) === norm(p.task))
  if (same) return { text: `Pengingat itu sudah ada: <code>#${same.id}</code> ${hhmm(same.time)} · ${scheduleLabel(same)}.` }
  if (mine.length >= MAX_REMINDERS)
    return { text: `Maaf, satu chat paling banyak ${MAX_REMINDERS} pengingat. Hapus yang tidak dipakai dengan <b>hapus jadwal &lt;nomor&gt;</b>.` }

  // a slot of today that has already gone by is not sent late: it starts at the next one
  const first = nextRun(p, ctx.today, nowTime)
  const passedToday = !p.date && p.days.includes(String(dayOfWeek(ctx.today))) && first !== ctx.today
  const id = await ctx.store.addReminder({
    chat: ctx.chat,
    text: p.task,
    time: p.time,
    days: p.days,
    date: p.date,
    by: ctx.who,
    lastSent: passedToday ? ctx.today : null,
  })
  return {
    text: [
      `✅ Siap, ${esc(ctx.who)}. Pengingat <code>#${id}</code> sudah dijadwalkan:`,
      `⏰ <b>${hhmm(p.time)}</b> · ${scheduleLabel(p)}`,
      `📝 ${esc(p.task)}`,
      '',
      `Pertama kali: ${longDate(first)} pukul ${hhmm(p.time)}, dikirim ke chat ini.`,
      '<i>Lihat semuanya: jadwal · Hapus: hapus jadwal ' + id + '</i>',
    ].join('\n'),
  }
}

async function reminders(cmd, ctx) {
  if (ctx.chat === undefined) return noChat
  return reminderList(await ctx.store.reminders(ctx.chat, ctx.today))
}

// "hapus jadwal 3" or "hapus jadwal teh hijau": only this chat's own reminders
async function removeReminder(ref, ctx) {
  if (ctx.chat === undefined) return noChat
  const r = tidy(ref).replace(/^(?:no\.?|nomor|#)\s*/i, '')
  const mine = await ctx.store.reminders(ctx.chat, ctx.today)
  const hits = /^\d+$/.test(r) ? mine.filter((x) => Number(x.id) === Number(r)) : mine.filter((x) => norm(x.text).includes(norm(r)))
  if (!hits.length)
    return { text: `Maaf, ${esc(ctx.who)}, saya tidak menemukan pengingat "<b>${esc(r)}</b>" di chat ini.\nKetik <b>jadwal</b> untuk melihat daftarnya.` }
  if (hits.length > 1)
    return reminderList(hits, { title: `Ada beberapa pengingat yang cocok dengan "<b>${esc(r)}</b>". Sebutkan nomornya, misalnya <code>hapus jadwal ${hits[0].id}</code>:` })
  const [one] = hits
  await ctx.store.removeReminder(one.id, ctx.chat)
  return { text: `🗑 Pengingat <b>${esc(one.text)}</b> (${hhmm(one.time)} · ${scheduleLabel(one)}) sudah saya hapus.` }
}

const HANDLERS = {
  help: (cmd, ctx) => help(ctx.who, { ai: Boolean(ctx.ai?.configured) }),
  schedule,
  reminders,
  create,
  add,
  check: (cmd, ctx) => tick(cmd, ctx, true),
  uncheck: (cmd, ctx) => tick(cmd, ctx, false),
  update,
  delete: remove,
  view: show,
  list,
  search,
  recap,
  unknown,
}

// A command as typed, without the AI. Commands the AI writes run through here too.
const obey = (text, ctx) => {
  const cmd = parse(text)
  return HANDLERS[cmd.intent](cmd, ctx)
}

// ---- the AI ---------------------------------------------------------------------

const AI_LISTS = 60
const AI_DATA_CHARS = 14000

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

// What the AI is shown: the checklist this chat is on, then every checklist
// from last month to next month and every unfinished one, nearest today first,
// each with its items and the Rupiah written in them added up, so a question
// about money is answered from sums the code did rather than the model.
export async function aiContext(ctx) {
  const month = ctx.today.slice(0, 7)
  const from = `${addMonths(month, -1)}-01`
  const to = `${addMonths(month, 1)}-31`
  const pool = (await ctx.store.lists())
    .filter((l) => l.id === ctx.last || (l.date >= from && l.date <= to) || l.total > l.done)
    .sort((a, b) => (b.id === ctx.last) - (a.id === ctx.last) || gap(a.date, ctx.today) - gap(b.date, ctx.today) || a.id - b.id)
  const lists = await ctx.store.full(pool.slice(0, AI_LISTS).map((l) => l.id))

  const current = lists.find((l) => l.id === ctx.last)
  const out = [
    `Today: ${longDate(ctx.today)} (${ctx.today}).`,
    `Writing: ${ctx.who}.`,
    current ? `Current checklist in this chat: #${current.id} ${current.name}` : 'No checklist is current in this chat.',
    '',
  ]
  if (!lists.length) out.push('There are no checklists yet.')
  let size = out.join('\n').length
  for (const [n, l] of lists.entries()) {
    const block = [`#${l.id} ${l.name} | ${longDate(l.date)} | ${l.items.filter((i) => i.done).length} of ${l.items.length} done`]
    l.items.forEach((it, i) => block.push(`  ${i + 1}. [${it.done ? 'x' : ' '}] ${clip(it.text, 160)}`))
    const money = l.items.map((i) => ({ done: Boolean(i.done), value: rupiah(i.text) })).filter((m) => m.value)
    if (money.length) {
      const sum = (ms) => formatRupiah(ms.reduce((s, m) => s + m.value, 0))
      block.push(
        `  Amounts: total ${sum(money)}, ticked ${sum(money.filter((m) => m.done))}, not ticked ${sum(money.filter((m) => !m.done))}`
      )
    }
    const text = block.join('\n')
    if (size + text.length > AI_DATA_CHARS) {
      out.push(`(${lists.length - n} more checklists not shown; "cari <word>" searches all of them)`)
      break
    }
    out.push(text)
    size += text.length + 1
  }
  if (pool.length > AI_LISTS) out.push('(Older finished checklists are not shown; "cari <word>" searches them.)')
  return out.join('\n')
}

const understood = (command) => `🤖 <i>Saya artikan:</i> <code>${esc(clip(command, 200))}</code>`

// A delete the AI proposed waits for a yes: a tick or an edit can be undone,
// a deleted item cannot.
async function askFirst(command, ctx) {
  const key = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  await ctx.store.set(`ai:${key}`, command)
  return {
    text: `🤖 Maksud ${esc(ctx.who)}: <code>${esc(command)}</code>?\nYang sudah dihapus tidak bisa dikembalikan.`,
    keyboard: [[{ text: '🗑 Ya, jalankan', data: `ai:${key}` }, { text: 'Batal', data: 'an' }]],
  }
}

// The message the rules found nothing for, read by the AI. Returns a reply,
// { quota } when today's free AI allowance is used up, or null to keep the
// rules' own answer.
async function think(cmd, ctx) {
  ctx.typing?.()
  let out
  try {
    out = await ctx.ai.ask({ text: cmd.text, who: ctx.who, data: await aiContext(ctx) })
  } catch (err) {
    console.error('workers ai:', err.message)
    return err.quota ? { quota: true } : null
  }
  if (out.action === 'answer') return { text: `🤖 ${esc(clip(out.text, 3500))}` }

  const command = out.text.replace(/^`+|`+$/g, '').trim()
  const next = parse(command)
  // nothing the rules can run, or the same words that just found nothing
  if (next.intent === 'unknown' || norm(next.text) === norm(cmd.text)) return null
  // "hapus checklist ..." only asks, so it can run; other deletes ask here first
  if (next.intent === 'delete' && !next.noun) return askFirst(command, ctx)
  const reply = await HANDLERS[next.intent](next, ctx)
  if (reply.miss) return null
  return { ...reply, text: `${understood(command)}\n\n${reply.text}` }
}

// ctx: { store, today, who, last, ai, typing }
export async function run(text, ctx) {
  const cmd = parse(text)
  const reply = await HANDLERS[cmd.intent](cmd, ctx)
  if (!reply.miss || !ctx.ai?.configured) return reply
  const better = await think(cmd, ctx)
  if (better?.quota)
    return {
      ...reply,
      text: `${reply.text}\n\n<i>🤖 Kuota AI gratis hari ini sudah habis; mulai pukul 07.00 WIB bisa dipakai lagi. Perintah biasa tetap jalan.</i>`,
    }
  return better || reply
}

// Button presses. The reply says whether to edit the message the button was on
// or to send a new one, plus the short notice Telegram shows on the button.
export async function press(data, ctx) {
  const [kind, arg] = String(data || '').split(':')
  const id = Number(arg)
  const { store } = ctx

  if (kind === 't' || kind === 'c' || kind === 'u') {
    const item = await store.item(id)
    if (!item) return { toast: 'Item ini sudah tidak ada.' }
    const done = kind === 't' ? !item.done : kind === 'c'
    await store.setDone([id], done, ctx.who)
    const list = await store.list(item.checklist_id)
    const note =
      kind === 't'
        ? null
        : done
          ? `✅ Sudah saya centang: ${esc(item.text)}.`
          : `↩️ Centang dibatalkan: ${esc(item.text)}.`
    return {
      edit: checklistView(list, { today: ctx.today, note }),
      toast: `${done ? '✅' : '↩️'} ${item.text}`.slice(0, 190),
      last: list.id,
    }
  }
  if (kind === 'r' || kind === 'v') {
    const list = await store.list(id)
    if (!list) return { toast: 'Checklist ini sudah dihapus.' }
    const reply = checklistView(list, { today: ctx.today })
    return kind === 'r' ? { edit: reply, toast: 'Sudah diperbarui', last: id } : { send: reply, last: id }
  }
  if (kind === 'dq') {
    const list = await store.list(id)
    if (!list) return { toast: 'Checklist ini sudah dihapus.' }
    return { send: confirmDelete(list, ctx), last: id }
  }
  if (kind === 'dy') {
    const list = await store.list(id)
    if (!list) return { edit: { text: 'Checklist itu sudah dihapus.' } }
    await store.remove(id)
    return {
      edit: { text: `🗑 Checklist <b>${esc(list.name)}</b> (${longDate(list.date)}) sudah saya hapus.` },
      toast: 'Terhapus',
      last: ctx.last === id ? null : undefined,
    }
  }
  if (kind === 'dn') return { edit: { text: 'Baik, checklist tidak jadi dihapus.' } }
  // "✅ Sudah" under a reminder: the message turns into a record of who did it
  if (kind === 'rd') {
    const r = await store.reminder(id)
    if (!r) return { toast: 'Pengingat ini sudah dihapus.' }
    return { edit: { text: `✅ <s>${esc(r.text)}</s>\n<i>Sudah — ${esc(ctx.who)}</i>` }, toast: '✅ Sudah' }
  }
  // the yes or no to a delete the AI proposed
  if (kind === 'ai') {
    const key = `ai:${arg}`
    const command = await store.get(key)
    if (!command) return { edit: { text: 'Perintah ini sudah dijalankan atau sudah tidak berlaku.' } }
    await store.forget(key)
    const reply = await obey(command, ctx)
    return { edit: { text: `🤖 Dijalankan: <code>${esc(command)}</code>` }, send: reply, toast: 'Dijalankan', last: reply.last }
  }
  if (kind === 'an') return { edit: { text: 'Baik, tidak jadi saya jalankan.' } }
  return { toast: 'Tombol ini sudah tidak berlaku.' }
}
