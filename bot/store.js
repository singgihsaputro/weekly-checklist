// Checklists kept by the Telegram bot: a name, a date, and the items under it.
// Everything goes through the same libSQL client as the rest of the app.

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS checklists (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    date TEXT NOT NULL,             -- YYYY-MM-DD, local (APP_TZ)
    created_by TEXT,                -- how the bot addresses whoever wrote it
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS checklists_date ON checklists (date)',
  `CREATE TABLE IF NOT EXISTS checklist_items (
    id INTEGER PRIMARY KEY,
    checklist_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    text TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    done_by TEXT,
    done_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS checklist_items_list ON checklist_items (checklist_id)',
  // small facts the bot remembers: the checklist each chat last looked at,
  // which months have had their recap sent, and a delete the AI proposed until
  // someone answers it
  `CREATE TABLE IF NOT EXISTS bot_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  // Reminders the bot sends by itself: "setiap hari jam 05.30 buat teh hijau".
  // chat_id is where it goes (the chat it was made in); days are weekday digits,
  // 0 = Sunday ("0123456" is every day), and a one-off has a date instead.
  // last_sent is the local date it last went out, so it goes out once a day.
  `CREATE TABLE IF NOT EXISTS reminders (
    id INTEGER PRIMARY KEY,
    chat_id TEXT NOT NULL,
    text TEXT NOT NULL,
    time TEXT NOT NULL,             -- HH:MM, local (APP_TZ)
    days TEXT NOT NULL DEFAULT '',
    date TEXT,                      -- YYYY-MM-DD for a one-off
    active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    last_sent TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS reminders_chat ON reminders (chat_id)',
  // Telegram updates already handled, kept a week. Not just the highest one:
  // after a quiet week Telegram starts numbering again from a random point.
  `CREATE TABLE IF NOT EXISTS bot_updates (
    update_id INTEGER PRIMARY KEY,
    at TEXT NOT NULL
  )`,
]

const now = () => new Date().toISOString()

const SUMMARY = `SELECT c.*, COUNT(i.id) AS total, COALESCE(SUM(i.done), 0) AS done
  FROM checklists c LEFT JOIN checklist_items i ON i.checklist_id = c.id`

const plain = (row) => (row ? { ...row, total: Number(row.total ?? 0), done: Number(row.done ?? 0) } : row)

export function createStore(db) {
  const all = async (sql, args = []) => (await db.execute({ sql, args })).rows.map((r) => ({ ...r }))
  const one = async (sql, args) => (await all(sql, args))[0]

  const store = {
    // one request rather than one per statement: the every-minute cron runs this
    async init() {
      await db.batch(SCHEMA.map((sql) => ({ sql, args: [] })), 'write')
    },

    // every checklist with its progress, oldest first
    async lists({ from, to } = {}) {
      const where = []
      const args = []
      if (from) {
        where.push('c.date >= ?')
        args.push(from)
      }
      if (to) {
        where.push('c.date <= ?')
        args.push(to)
      }
      const rows = await all(
        `${SUMMARY} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} GROUP BY c.id ORDER BY c.date, c.id`,
        args
      )
      return rows.map(plain)
    },

    async list(id) {
      const list = await one('SELECT * FROM checklists WHERE id = ?', [id])
      if (!list) return null
      list.items = await all('SELECT * FROM checklist_items WHERE checklist_id = ? ORDER BY position, id', [id])
      list.total = list.items.length
      list.done = list.items.filter((i) => i.done).length
      return list
    },

    async item(id) {
      return one('SELECT * FROM checklist_items WHERE id = ?', [id])
    },

    async create({ name, date, by, items }) {
      const at = now()
      const { lastInsertRowid } = await db.execute({
        sql: 'INSERT INTO checklists (name, date, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        args: [name, date, by ?? null, at, at],
      })
      const id = Number(lastInsertRowid)
      if (items?.length) await store.addItems(id, items, by)
      return id
    },

    async addItems(id, items, by) {
      const at = now()
      const top = await one('SELECT COALESCE(MAX(position), 0) AS p FROM checklist_items WHERE checklist_id = ?', [id])
      const start = Number(top.p)
      await db.batch(
        [
          ...items.map((it, i) => ({
            sql: `INSERT INTO checklist_items (checklist_id, position, text, done, done_by, done_at, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            args: [id, start + i + 1, it.text, it.done ? 1 : 0, it.done ? by ?? null : null, it.done ? at : null, at, at],
          })),
          { sql: 'UPDATE checklists SET updated_at = ? WHERE id = ?', args: [at, id] },
        ],
        'write'
      )
    },

    async setDone(ids, done, by) {
      if (!ids.length) return
      const at = now()
      await db.batch(
        ids.map((id) => ({
          sql: 'UPDATE checklist_items SET done = ?, done_by = ?, done_at = ?, updated_at = ? WHERE id = ?',
          args: [done ? 1 : 0, done ? by ?? null : null, done ? at : null, at, id],
        })),
        'write'
      )
    },

    async editItem(id, text) {
      await db.execute({ sql: 'UPDATE checklist_items SET text = ?, updated_at = ? WHERE id = ?', args: [text, now(), id] })
    },

    async removeItems(ids) {
      if (!ids.length) return
      await db.batch(ids.map((id) => ({ sql: 'DELETE FROM checklist_items WHERE id = ?', args: [id] })), 'write')
    },

    async rename(id, name) {
      await db.execute({ sql: 'UPDATE checklists SET name = ?, updated_at = ? WHERE id = ?', args: [name, now(), id] })
    },

    async redate(id, date) {
      await db.execute({ sql: 'UPDATE checklists SET date = ?, updated_at = ? WHERE id = ?', args: [date, now(), id] })
    },

    async remove(id) {
      await db.batch(
        [
          { sql: 'DELETE FROM checklist_items WHERE checklist_id = ?', args: [id] },
          { sql: 'DELETE FROM checklists WHERE id = ?', args: [id] },
        ],
        'write'
      )
    },

    // items whose text contains the words, each with the checklist it belongs to.
    // LIKE folds ASCII case, which is all Indonesian needs.
    async search(query, limit = 50) {
      const like = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
      const items = await all(
        `SELECT i.*, c.name AS list_name, c.date AS list_date FROM checklist_items i
           JOIN checklists c ON c.id = i.checklist_id
          WHERE i.text LIKE ? ESCAPE '\\'
          ORDER BY c.date DESC, c.id DESC, i.position LIMIT ?`,
        [like, limit + 1]
      )
      const lists = await all(
        `${SUMMARY} WHERE c.name LIKE ? ESCAPE '\\' GROUP BY c.id ORDER BY c.date DESC, c.id DESC LIMIT 20`,
        [like]
      )
      return { items: items.slice(0, limit), more: items.length > limit, lists: lists.map(plain) }
    },

    // open (or ticked) items across every checklist, for commands that name an
    // item but no checklist
    async items({ done } = {}) {
      return all(
        `SELECT i.*, c.name AS list_name, c.date AS list_date FROM checklist_items i
           JOIN checklists c ON c.id = i.checklist_id
          ${done === undefined ? '' : 'WHERE i.done = ?'}
          ORDER BY c.date DESC, c.id DESC, i.position`,
        done === undefined ? [] : [done ? 1 : 0]
      )
    },

    // a month's checklists with their items, for the recap
    async month(ym) {
      const lists = await all('SELECT * FROM checklists WHERE date >= ? AND date <= ? ORDER BY date, id', [
        `${ym}-01`,
        `${ym}-31`,
      ])
      if (!lists.length) return []
      const items = await all(
        `SELECT * FROM checklist_items WHERE checklist_id IN (${lists.map(() => '?').join(',')}) ORDER BY position, id`,
        lists.map((l) => l.id)
      )
      for (const l of lists) l.items = items.filter((i) => i.checklist_id === l.id)
      return lists
    },

    // checklists with their items, in the order of the ids given: what the AI
    // is shown, read in two queries however many checklists there are
    async full(ids) {
      if (!ids.length) return []
      const marks = ids.map(() => '?').join(',')
      const lists = await all(`SELECT * FROM checklists WHERE id IN (${marks})`, ids)
      const items = await all(`SELECT * FROM checklist_items WHERE checklist_id IN (${marks}) ORDER BY position, id`, ids)
      const byId = new Map(lists.map((l) => [Number(l.id), { ...l, items: [] }]))
      for (const i of items) byId.get(Number(i.checklist_id))?.items.push(i)
      return ids.map((id) => byId.get(Number(id))).filter(Boolean)
    },

    // ---- reminders ----

    // a chat's reminders that are still to come, earliest time first
    async reminders(chat, today) {
      return all(
        `SELECT * FROM reminders WHERE chat_id = ? AND active = 1 AND (date IS NULL OR date >= ?)
          ORDER BY time, id`,
        [String(chat), today]
      )
    },

    async reminder(id) {
      return one('SELECT * FROM reminders WHERE id = ?', [id])
    },

    async addReminder({ chat, text, time, days, date, by, lastSent }) {
      const at = now()
      const { lastInsertRowid } = await db.execute({
        sql: `INSERT INTO reminders (chat_id, text, time, days, date, created_by, last_sent, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [String(chat), text, time, days || '', date ?? null, by ?? null, lastSent ?? null, at, at],
      })
      return Number(lastInsertRowid)
    },

    // true when a reminder of this chat was removed
    async removeReminder(id, chat) {
      const r = await db.execute({ sql: 'DELETE FROM reminders WHERE id = ? AND chat_id = ?', args: [id, String(chat)] })
      return r.rowsAffected > 0
    },

    // Reminders that could go out at this local date and time: not yet sent
    // today and with their time reached. The caller checks the weekday.
    async dueReminders(date, time) {
      return all(
        `SELECT * FROM reminders WHERE active = 1 AND time <= ? AND (last_sent IS NULL OR last_sent < ?)
            AND (date IS NULL OR date = ?)`,
        [time, date, date]
      )
    },

    // true for whoever gets there first, so overlapping runs never send twice
    async claimReminder(id, date) {
      const r = await db.execute({
        sql: 'UPDATE reminders SET last_sent = ?, updated_at = ? WHERE id = ? AND active = 1 AND (last_sent IS NULL OR last_sent < ?)',
        args: [date, now(), id, date],
      })
      return r.rowsAffected > 0
    },

    // a send that failed: give the claim back so the next minute tries again
    async releaseReminder(id, lastSent) {
      await db.execute({ sql: 'UPDATE reminders SET last_sent = ? WHERE id = ?', args: [lastSent ?? null, id] })
    },

    async finishReminder(id) {
      await db.execute({ sql: 'UPDATE reminders SET active = 0, updated_at = ? WHERE id = ?', args: [now(), id] })
    },

    // true the first time an update is seen, false for a redelivery
    async firstTime(updateId) {
      const at = now()
      const week = new Date(Date.now() - 7 * 86400000).toISOString()
      await db.execute({ sql: 'DELETE FROM bot_updates WHERE at < ?', args: [week] })
      const r = await db.execute({
        sql: 'INSERT INTO bot_updates (update_id, at) VALUES (?, ?) ON CONFLICT (update_id) DO NOTHING',
        args: [updateId, at],
      })
      return r.rowsAffected > 0
    },

    async get(key) {
      return (await one('SELECT value FROM bot_state WHERE key = ?', [key]))?.value ?? null
    },

    async set(key, value) {
      await db.execute({
        sql: `INSERT INTO bot_state (key, value, updated_at) VALUES (?, ?, ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        args: [key, String(value), now()],
      })
    },

    async forget(key) {
      await db.execute({ sql: 'DELETE FROM bot_state WHERE key = ?', args: [key] })
    },
  }
  return store
}
