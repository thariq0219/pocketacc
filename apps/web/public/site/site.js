// The website never uses a service worker: remove any left from the app (see worker/index.js).
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then(function (rs) {
    rs.forEach(function (r) {
      r.unregister()
    })
  })
}
// Language: saved choice, else the browser's language. Shares the app's setting key.
;(function () {
  var KEY = 'pocketacc.language'
  var root = document.documentElement
  function apply(lang) {
    root.lang = lang
    root.dir = lang === 'ar' ? 'rtl' : 'ltr'
    document.title =
      lang === 'ar'
        ? 'PocketAcc – نقطة بيع وفواتير ومخزون للمحلات في عُمان'
        : 'PocketAcc – POS, invoices and stock for shops in Oman'
  }
  // The Arabic version is switched off for now (the toggle is hidden): English only.
  var ARABIC = false
  var saved = null
  try {
    saved = localStorage.getItem(KEY)
  } catch {
    // private mode: the choice is not kept
  }
  apply(!ARABIC ? 'en' : saved === 'ar' || saved === 'en' ? saved : /^ar/i.test(navigator.language || '') ? 'ar' : 'en')
  document.getElementById('lang-toggle').addEventListener('click', function () {
    var next = root.lang === 'ar' ? 'en' : 'ar'
    apply(next)
    try {
      localStorage.setItem(KEY, next)
    } catch {
      // private mode: the choice is not kept
    }
  })
  document.getElementById('year').textContent = String(new Date().getFullYear())
})()
