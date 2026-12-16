// What the bot says. Telegram HTML: only <b>, <i>, <s>, <code> and escaped text.

export const BOT_NAME = 'Asisten Rumah Tangga Pak Singgih'

const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu']
const BULAN = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
]

export const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])

const parts = (s) => s.split('-').map(Number)

export const longDate = (s) => {
  const [y, m, d] = parts(s)
  return `${HARI[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${d} ${BULAN[m - 1]} ${y}`
}

// "20 Des", with the year only when it is not this one
export const shortDate = (s, today) => {
  const [y, m, d] = parts(s)
  return `${d} ${BULAN[m - 1].slice(0, 3)}${today && today.slice(0, 4) === String(y) ? '' : ` ${y}`}`
}

export const monthName = (ym) => {
  const [y, m] = parts(ym)
  return `${BULAN[m - 1]} ${y}`
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const progress = (l) => `${l.done}/${l.total}`

// Telegram refuses messages over 4096 characters; long checklists are cut
// rather than failing to send at all.
const fit = (lines, max = 3800) => {
  const out = []
  let size = 0
  for (let i = 0; i < lines.length; i++) {
    size += lines[i].length + 1
    if (size > max) {
      out.push(`<i>… dan ${lines.length - i} baris lagi</i>`)
      break
    }
    out.push(lines[i])
  }
  return out.join('\n')
}

// ---- one checklist ----------------------------------------------------------

export function checklistView(list, { today, note } = {}) {
  const lines = []
  if (note) lines.push(note, '')
  lines.push(`📝 <b>${esc(list.name)}</b>  <code>#${list.id}</code>`)
  lines.push(`📅 ${longDate(list.date)}`)
  if (list.total) {
    const all = list.done === list.total
    lines.push(`${all ? '🎉' : '☑️'} ${list.done} dari ${list.total} selesai`)
    lines.push('')
    list.items.forEach((it, i) => {
      const who = it.done && it.done_by ? ` <i>— ${esc(it.done_by)}</i>` : ''
      lines.push(it.done ? `${i + 1}. ✅ <s>${esc(it.text)}</s>${who}` : `${i + 1}. ⬜ ${esc(it.text)}`)
    })
  } else {
    lines.push('', '<i>Belum ada item. Tambahkan dengan, misalnya: tambah sabun, sampo</i>')
  }
  return { text: fit(lines), keyboard: checklistKeyboard(list) }
}

const MAX_BUTTONS = 40

export function checklistKeyboard(list) {
  const rows = list.items.slice(0, MAX_BUTTONS).map((it, i) => [
    { text: `${it.done ? '✅' : '⬜'} ${i + 1}. ${clip(it.text, 32)}`, data: `t:${it.id}` },
  ])
  rows.push([
    { text: '🔄 Muat ulang', data: `r:${list.id}` },
    { text: '🗑 Hapus checklist', data: `dq:${list.id}` },
  ])
  return rows
}

// ---- many checklists ---------------------------------------------------------

export function listOverview(lists, { title, today, empty }) {
  if (!lists.length) return { text: empty || 'Belum ada checklist.' }
  const lines = [title, '']
  for (const l of lists) {
    const mark = l.total && l.done === l.total ? '✅' : l.total ? '⏳' : '📝'
    lines.push(`${mark} <b>${esc(l.name)}</b> · ${shortDate(l.date, today)} · ${progress(l)}  <code>#${l.id}</code>`)
  }
  lines.push('', '<i>Ketuk nama di bawah untuk membuka, atau ketik: lihat &lt;nama&gt;</i>')
  return {
    text: fit(lines),
    keyboard: lists.slice(0, 20).map((l) => [{ text: `${clip(l.name, 28)} · ${shortDate(l.date, today)}`, data: `v:${l.id}` }]),
  }
}

export function searchResults(query, { items, more, lists }, { today }) {
  if (!items.length && !lists.length)
    return { text: `🔎 Tidak ada yang cocok dengan "<b>${esc(query)}</b>".` }
  const lines = [`🔎 Hasil pencarian "<b>${esc(query)}</b>":`, '']
  const seen = new Map()
  for (const it of items) {
    if (!seen.has(it.checklist_id)) seen.set(it.checklist_id, { name: it.list_name, date: it.list_date, items: [] })
    seen.get(it.checklist_id).items.push(it)
  }
  for (const [id, g] of seen) {
    lines.push(`📝 <b>${esc(g.name)}</b> · ${shortDate(g.date, today)}  <code>#${id}</code>`)
    for (const it of g.items) lines.push(`   ${it.done ? '✅' : '⬜'} ${esc(it.text)}`)
  }
  if (more) lines.push('', '<i>Masih ada hasil lain; persempit kata kuncinya.</i>')
  const named = lists.filter((l) => !seen.has(l.id))
  if (named.length) {
    lines.push('', 'Checklist dengan nama yang cocok:')
    for (const l of named) lines.push(`📝 <b>${esc(l.name)}</b> · ${shortDate(l.date, today)} · ${progress(l)}  <code>#${l.id}</code>`)
  }
  const ids = [...new Set([...seen.keys(), ...named.map((l) => l.id)])].slice(0, 6)
  const byId = new Map([...seen].map(([id, g]) => [id, g]))
  for (const l of named) byId.set(l.id, l)
  return {
    text: fit(lines),
    keyboard: ids.map((id) => [{ text: `Buka ${clip(byId.get(id).name, 24)} · ${shortDate(byId.get(id).date, today)}`, data: `v:${id}` }]),
  }
}

// ---- the monthly recap ----------------------------------------------------------

const key = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim()

export function monthlyRecap({ month, lists, upcoming = [], who, today, closing }) {
  const lines = [`🗓️ <b>Rekap Checklist ${monthName(month)}</b>`]
  lines.push(
    closing
      ? `Assalamualaikum, ${esc(who)}. Bulan ${monthName(month).split(' ')[0]} sudah di penghujung. Berikut rekap checklist keluarga bulan ini.`
      : `Baik, ${esc(who)}. Ini rekap checklist keluarga untuk ${monthName(month)}.`
  )
  lines.push('')

  if (!lists.length) {
    lines.push('Bulan ini belum ada checklist yang dicatat.')
  } else {
    const items = lists.flatMap((l) => l.items)
    const done = items.filter((i) => i.done).length
    const finished = lists.filter((l) => l.items.length && l.items.every((i) => i.done))
    const open = lists.filter((l) => l.items.some((i) => !i.done))
    const pct = items.length ? Math.round((done / items.length) * 100) : 0

    lines.push('📊 <b>Ringkasan</b>')
    lines.push(`• ${lists.length} checklist · ${items.length} item`)
    lines.push(`• ${done} item selesai (${pct}%)`)
    lines.push(`• ${finished.length} checklist tuntas, ${open.length} belum tuntas`)

    if (finished.length) {
      lines.push('', '✅ <b>Tuntas</b>')
      for (const l of finished) lines.push(`• ${esc(l.name)} — ${shortDate(l.date, today)} (${l.items.length}/${l.items.length})`)
    }
    if (open.length) {
      lines.push('', '⏳ <b>Belum tuntas</b>')
      for (const l of open) {
        const left = l.items.filter((i) => !i.done)
        const done = l.items.length - left.length
        lines.push(`• ${esc(l.name)} — ${shortDate(l.date, today)} (${done}/${l.items.length})`)
        const shown = left.slice(0, 5).map((i) => esc(i.text)).join(', ')
        lines.push(`   sisa: ${shown}${left.length > 5 ? ` (+${left.length - 5} lagi)` : ''}`)
      }
    }

    // the same thing written on more than one checklist this month
    const counts = new Map()
    for (const l of lists) {
      for (const k of new Set(l.items.map((i) => key(i.text)))) counts.set(k, (counts.get(k) || 0) + 1)
    }
    const often = [...counts].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5)
    if (often.length) lines.push('', `🔁 <b>Sering dicatat</b>: ${often.map(([k, n]) => `${esc(k)} (${n}×)`).join(', ')}`)
  }

  if (upcoming.length) {
    lines.push('', '📅 <b>Sudah terjadwal bulan depan</b>')
    for (const l of upcoming.slice(0, 10)) lines.push(`• ${esc(l.name)} — ${shortDate(l.date, today)}`)
  }

  lines.push('', closing ? 'Semoga bulan depan makin lancar dan berkah. 🤲' : '<i>Rekap otomatis dikirim tiap akhir bulan pukul 20.00.</i>')
  return { text: fit(lines) }
}

// ---- reminders ---------------------------------------------------------------------

export const hhmm = (t) => t.replace(':', '.')

// "setiap hari", "setiap Senin, Kamis", "sekali, Kamis, 17 Desember 2026"
export function scheduleLabel({ days, date }) {
  if (date) return `sekali, ${longDate(date)}`
  if (days === '0123456') return 'setiap hari'
  if (days === '12345') return 'setiap hari kerja'
  if (days === '06') return 'setiap akhir pekan'
  return `setiap ${[1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(String(d))).map((d) => HARI[d]).join(', ')}`
}

// what goes out at the time: the task, and a button to say it is done
export function reminderAlert(r) {
  return {
    text: [
      `⏰ <b>Pengingat · ${hhmm(r.time)}</b>`,
      esc(r.text),
      `<i>${scheduleLabel(r)}${r.created_by ? ` · dijadwalkan ${esc(r.created_by)}` : ''}</i>`,
    ].join('\n'),
    keyboard: [[{ text: '✅ Sudah', data: `rd:${r.id}` }]],
  }
}

export function reminderList(list, { title = '⏰ <b>Pengingat terjadwal di chat ini</b>' } = {}) {
  if (!list.length)
    return {
      text: 'Belum ada pengingat terjadwal di chat ini. Contoh:\n<code>jadwalkan setiap jam 05.30 buat teh hijau dan air cuka lemon madu</code>',
    }
  const lines = [title, '']
  for (const r of list) {
    lines.push(`⏰ <b>${hhmm(r.time)}</b> · ${scheduleLabel(r)}  <code>#${r.id}</code>`)
    lines.push(`   ${esc(r.text)}`)
  }
  lines.push('', '<i>Hapus dengan: hapus jadwal &lt;nomor&gt;</i>')
  return { text: fit(lines) }
}

// ---- help ------------------------------------------------------------------------

export function help(who, { ai = false } = {}) {
  return {
    text: [
      `👋 Assalamualaikum, ${esc(who)}! Saya <b>${BOT_NAME}</b>.`,
      'Saya bantu mencatat checklist keluarga — nama, tanggal, dan item-itemnya — dan mengirim rekap tiap akhir bulan.',
      '',
      '<b>Mencatat</b>',
      '• catat Belanja Bulanan 20 Desember: beras 5 kg, minyak goreng, telur',
      '• atau per baris:',
      '<code>buat checklist Persiapan Mudik besok\n- tiket kereta\n- oleh-oleh</code>',
      '',
      '<b>Melihat</b>',
      '• daftar — checklist bulan ini dan yang belum tuntas',
      '• lihat belanja bulanan',
      '• lihat besok · lihat desember',
      '',
      '<b>Mencentang</b>',
      '• centang beras di belanja bulanan',
      '• centang 1, 3 — pada checklist yang terakhir dibuka',
      '• batal centang telur',
      '• atau ketuk tombol item di bawah checklist',
      '',
      '<b>Mengubah</b>',
      '• tambah sabun, sampo ke belanja bulanan',
      '• ubah beras jadi beras 10 kg',
      '• ganti nama belanja bulanan jadi belanja akhir tahun',
      '• ubah tanggal belanja bulanan jadi 27 Desember',
      '',
      '<b>Menghapus</b>',
      '• hapus telur dari belanja bulanan',
      '• hapus yang sudah dicentang',
      '• hapus checklist belanja bulanan',
      '',
      '<b>Pengingat berjadwal</b> ⏰',
      '• jadwalkan setiap jam 05.30 buat teh hijau dan air cuka lemon madu',
      '• jadwalkan setiap senin dan kamis jam 18.00 olahraga',
      '• jadwalkan setiap hari kerja jam 07.00 absen',
      '• jadwalkan besok jam 07.00 antar Nana les',
      '• jadwal — daftar pengingat di chat ini · hapus jadwal 2',
      '',
      '<b>Mencari & rekap</b>',
      '• cari beras',
      '• rekap · rekap bulan lalu · rekap november',
      '',
      ...(ai
        ? [
            '<b>Atau tulis dengan kalimat biasa</b> 🤖',
            '• ingetin beli kado ultah Byuna minggu depan',
            '• masih ada yang belum dibeli?',
            '• berapa total cicilan bulan ini?',
            '<i>Kalimat yang tidak cocok dengan perintah di atas dibaca oleh AI. Penghapusan dari AI selalu ditanyakan dulu.</i>',
            '',
          ]
        : []),
      '<i>Tanggal bisa ditulis: hari ini, besok, lusa, senin, senin depan, 20 Desember, 20/12/2026, tanggal 5.</i>',
    ].join('\n'),
  }
}

export const COMMANDS = [
  { command: 'bantuan', description: 'Cara memakai asisten' },
  { command: 'daftar', description: 'Checklist bulan ini dan yang belum tuntas' },
  { command: 'cari', description: 'Cari item, misalnya /cari beras' },
  { command: 'rekap', description: 'Rekap checklist bulan ini' },
  { command: 'jadwal', description: 'Pengingat terjadwal di chat ini' },
  { command: 'jadwalkan', description: 'Buat pengingat, mis. /jadwalkan setiap jam 05.30 minum air' },
]
