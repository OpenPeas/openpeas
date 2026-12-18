// Report a page the clone made (/u/report?page=id): made pages live on a separate domain, and the "report" link there leads here. No login needed.
// If logged in and this page is their own intro page: one more button, "delete".
import { ApiError, call, NetError, refresh } from './api.js'
import { el, empty, link } from './dom.js'
import { loadStrings, only, t } from './i18n.js'
import { openSheet, reportForm } from './sheet.js'
import { pause } from './wait.js'

const D = document.documentElement.dataset
const app = document.getElementById('app')
const home = () => link('.btn.soft', D.home, t('gone.home'))

async function keep(f) {
  for (let n = 0; ; n++) {
    try {
      return await f()
    } catch (e) {
      if (e instanceof ApiError) throw e
      await pause(n)
    }
  }
}

async function start() {
  await keep(loadStrings)
  const bad = () => empty(app, only(t('report.badLink'), t('report.badLinkSub'), home()))
  if (!D.page) return bad()
  if (D.in) await keep(refresh).catch(() => false)
  let page
  try {
    page = await keep(() => call('GET', `/pages/${encodeURIComponent(D.page)}`))
  } catch (e) {
    return e.code === 'rate_limited' ? empty(app, only(t('gone.busy'), t('gone.busySub'), home())) : bad()
  }
  // If the owner's account is gone write "the other side"
  const sub = page.owner_name ? t('report.pageSub', { owner: page.owner_name }) : t('report.pageSubAnon')
  const back = () => (page.chat_url ? link('.btn.soft', page.chat_url, t('report.chat', { owner: page.owner_name })) : home())
  empty(
    app,
    el(
      'main.plainpage',
      {},
      el('h1', {}, t('report.page')),
      el('p.which', {}, page.title),
      ...reportForm({
        sub,
        send: (b) => call('POST', '/reports', { body: { ...b, context: { page_id: page.page_id } } }),
        done: () => empty(app, only(t('report.sent'), null, back())),
      }),
      page.can_delete ? el('button.btn.danger.wide', { onclick: () => confirmDelete(page, back) }, t('build.del')) : null,
    ),
  )
}

function confirmDelete(page, back) {
  const sheet = openSheet()
  const err = el('p.err', { role: 'alert' })
  const yes = el('button.btn.danger', {
    onclick: async () => {
      yes.disabled = true
      try {
        await call('DELETE', `/pages/${encodeURIComponent(page.page_id)}`)
        sheet.close()
        empty(app, only(t('build.closed'), page.title, back()))
      } catch (e) {
        err.textContent = t(e instanceof NetError ? 'err.net' : 'err.other')
        yes.disabled = false
      }
    },
  }, t('build.del'))
  sheet.set(t('build.delTitle'), [el('p.sub', {}, t('build.delSub')), err, el('div.two', {}, el('button.btn.gray', { onclick: () => sheet.close() }, t('forget.no')), yes)])
}
start()
