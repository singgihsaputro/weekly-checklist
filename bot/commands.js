// Turns a chat message (or a button press) into changes to the checklists and
// a reply. Knows nothing about Telegram: a reply is { text, keyboard }, and
// `last` is the checklist this chat should treat as "the one we were just on".

import { addMonths, cut, findDate, findMonth, itemRefs, norm, parse, parseItems, tidy, trailingNumbers } from './parse.js'
import { checklistView, esc, help, listOverview, longDate, monthName, monthlyRecap, searchResults, shortDate } from './messages.js'

const MAX_ITEMS = 100
const MAX_NAME = 100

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
})

const which = (lists, ctx) =>
  listOverview(lists, { title: 'Ada beberapa checklist yang cocok. Yang mana?', today: ctx.today })

const noTarget = (example) => ({
  text: `Untuk checklist yang mana? Sebutkan namanya, misalnya: <code>${example}</code>\nAtau buka dulu dengan <b>lihat &lt;nama&gt;</b>, lalu perintah berikutnya berlaku untuk checklist itu.`,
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

  const d = findDate(header, ctx.today)
  const date = d ? d.date : ctx.today
  let name = capitalise(tidy(d ? cut(header, d) : header).slice(0, MAX_NAME))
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
  if (!got.found.length) return { text: `Maaf, item "<b>${esc(got.missing.join(', ') || body)}</b>" tidak ketemu.` }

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
  if (!got.found.length) return { text: `Maaf, item "<b>${esc(tidy(m[1]))}</b>" tidak ketemu.` }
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
    return { text: `Maaf, "<b>${esc(body)}</b>" tidak ketemu.` }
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
  }
}

const HANDLERS = {
  help: (cmd, ctx) => help(ctx.who),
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

// ctx: { store, today, who, last }
export const run = (text, ctx) => {
  const cmd = parse(text)
  return HANDLERS[cmd.intent](cmd, ctx)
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
  return { toast: 'Tombol ini sudah tidak berlaku.' }
}
