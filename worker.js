// Cloudflare Workers entry. Workers Assets serves the built frontend from dist/
// (wrangler.jsonc); only /api/* reaches this code, where the same express app
// that runs locally answers through Cloudflare's node:http support.
import { httpServerHandler } from 'cloudflare:node'
import app, { scheduled, useAI } from './server.js'

const PORT = 3001
app.listen(PORT)
const http = httpServerHandler({ port: PORT })

export default {
  fetch: (request, env, ctx) => {
    // the Telegram bot's AI (bot/ai.js); see "ai" in wrangler.jsonc
    useAI(env.AI)
    return http.fetch(request, env, ctx)
  },
  // the month-end recap (and the 9pm email, if it is resumed); see "triggers" in wrangler.jsonc
  scheduled: (controller, env, ctx) => ctx.waitUntil(scheduled(controller.cron)),
}
