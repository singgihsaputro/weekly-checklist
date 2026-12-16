// The bot's AI, on Cloudflare Workers AI. It only sees what the rules in
// parse.js could not read, and does one of two things: rewrites the message as
// one of the bot's own commands, which commands.js then runs like a typed one,
// or answers a question from the checklists it is shown. So it can do nothing a
// typed command could not, and a delete it proposes is asked about first.

// Small, cheap, on the Workers Free plan, and good at Indonesian. AI_MODEL
// picks another one; AI_MODEL=off turns the AI off.
export const DEFAULT_MODEL = '@cf/google/gemma-4-26b-a4b-it'

// Per model: skip the thinking step, which here only adds time and cost.
const OPTIONS = {
  '@cf/google/gemma-4-26b-a4b-it': { chat_template_kwargs: { enable_thinking: false } },
}

const SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['command', 'answer'] },
    text: { type: 'string' },
  },
  required: ['action', 'text'],
  additionalProperties: false,
}

const TIMEOUT_MS = 20000

const instructions = ({ who, data }) => `You are "Asisten Rumah Tangga Pak Singgih", the Telegram assistant that keeps a family's checklists: each one a name, a date and its items. ${who} wrote a message that the bot's command rules did not understand. Work out what they want and reply with only a JSON object: {"action": "command" or "answer", "text": "..."}.

"command": they want to write, add to, tick, untick, change, delete or look at checklists. "text" is ONE command in the language below, with checklist and item names written exactly as in DATA. If they asked for several things, give the command for the first.

"answer": a question about the checklists (what is still open, how much, when), a greeting, thanks, or anything else. "text" is the reply in Indonesian: short, warm and polite, calling them ${who}. Use only DATA. Never invent checklists, items, dates or amounts. For sums of money use the "Amounts" lines in DATA instead of adding numbers yourself. When DATA does not say, say so and suggest a command. Plain text only, no Markdown.

Commands:
catat <Nama> <tanggal>: <item>, <item>   (a new checklist; without a date it is today)
tambah <item>, <item> ke <checklist>
centang <item> di <checklist>   (or by number: centang 1, 3 di <checklist>)
batal centang <item> di <checklist>
ubah <item> di <checklist> jadi <new text>
ganti nama <checklist> jadi <new name>
ubah tanggal <checklist> jadi <tanggal>
hapus <item> dari <checklist>
hapus yang sudah dicentang dari <checklist>
hapus checklist <checklist>
lihat <checklist>   lihat <tanggal>   lihat <bulan> <tahun>
daftar   daftar belum selesai
cari <word>
rekap   rekap <bulan> <tahun>
jadwalkan setiap hari jam 05.30 <what to remind of>   (a reminder at a time of day; also: setiap senin dan kamis jam 18.00 ..., setiap hari kerja jam 07.00 ..., setiap akhir pekan jam 08.00 ..., besok jam 07.00 ...)
jadwal   (lists the reminders)
hapus jadwal <number>

Write dates as day, Indonesian month name and year, such as "21 Desember 2026". Keep the items' own words, amounts and units. A request to be reminded AT A TIME OF DAY, once or repeatedly ("ingetin tiap pagi jam setengah enam minum vitamin", "ingatkan besok jam 7 antar Nana"), is a jadwalkan command: write the time as jam HH.MM ("setengah enam" is 05.30) and say when it repeats. A reminder for a day without a time ("ingetin beli kado minggu depan") is a new checklist dated on the day it is for. "Ini", "tadi" or no checklist named means the current checklist in DATA.

Examples, if today were Senin, 14 Desember 2026:
"ingetin beli kado ultah Byuna minggu depan" -> {"action": "command", "text": "catat Kado ultah Byuna 21 Desember 2026: beli kado"}
"telurnya ga jadi, coret aja" with Belanja Bulanan current -> {"action": "command", "text": "hapus telur dari Belanja Bulanan"}
"ingetin tiap pagi jam setengah 6 bikin teh hijau" -> {"action": "command", "text": "jadwalkan setiap hari jam 05.30 bikin teh hijau"}
"makasih ya" -> {"action": "answer", "text": "Sama-sama, ${who}. Senang bisa membantu."}

DATA
${data}`

// The reply's JSON, from either shape Workers AI answers in: OpenAI's
// choices[0].message.content (newer models) or { response } (older ones).
function readReply(out) {
  const raw = out?.choices?.[0]?.message?.content ?? out?.response
  let value = raw
  if (typeof raw === 'string') {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start < 0 || end < start) throw new Error('the AI did not answer with JSON')
    value = JSON.parse(raw.slice(start, end + 1))
  }
  const action = value?.action
  const text = typeof value?.text === 'string' ? value.text.trim() : ''
  if (!['command', 'answer'].includes(action) || !text) throw new Error('the AI answered with something unexpected')
  return { action, text }
}

// binding: env.AI on Cloudflare; model: AI_MODEL
export function createAI({ binding, model }) {
  const name = String(model || '').trim() || DEFAULT_MODEL
  const configured = Boolean(binding?.run) && name.toLowerCase() !== 'off'

  // { text, who, data } -> { action, text }; throws when there is no usable answer
  async function ask({ text, who, data }) {
    if (!configured) throw new Error('Workers AI is not configured')
    let timer
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Workers AI gave no answer in ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS)
    })
    try {
      const out = await Promise.race([
        binding.run(name, {
          messages: [
            { role: 'system', content: instructions({ who, data }) },
            { role: 'user', content: text },
          ],
          response_format: { type: 'json_schema', json_schema: { name: 'reply', schema: SCHEMA, strict: true } },
          max_completion_tokens: 800,
          temperature: 0.2,
          ...OPTIONS[name],
        }),
        late,
      ])
      return readReply(out)
    } catch (err) {
      // 3036: the Workers Free plan's 10,000 Neurons for the day are used up
      if (/\b3036\b|daily free allocation/i.test(err?.message || '')) err.quota = true
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  return { configured, model: name, ask }
}
