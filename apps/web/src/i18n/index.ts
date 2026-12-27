import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from './en'

export type Language = 'en' | 'ar'
const STORAGE_KEY = 'pocketacc.language'

/**
 * The Arabic screen language is switched off for now: the app shows English everywhere. The Arabic
 * translations stay complete (tests keep them in step) so it can be turned back on. Arabic on printed
 * documents is a separate business setting (documents_arabic).
 */
export const ARABIC_UI = false

function initialLanguage(): Language {
  if (!ARABIC_UI) return 'en'
  const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null
  if (stored === 'en' || stored === 'ar') return stored
  return typeof navigator !== 'undefined' && navigator.language?.startsWith('ar') ? 'ar' : 'en'
}

/** Keep <html lang/dir> in sync so CSS logical properties flip the whole layout. */
export function applyDocumentLanguage(lang: Language) {
  document.documentElement.lang = lang
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'
}

void i18n.use(initReactI18next).init({
  // Only English is bundled; Arabic loads when chosen (it would add ~70 KB to every page load).
  resources: { en: { translation: en } },
  lng: initialLanguage(),
  fallbackLng: 'en',
  interpolation: { escapeValue: false }, // React already escapes output
  returnNull: false,
})

applyDocumentLanguage(i18n.language as Language)

/** Loads the Arabic screen translation the first time it is needed. */
async function loadLanguage(lang: Language) {
  if (lang === 'ar' && !i18n.hasResourceBundle('ar', 'translation')) {
    const { default: ar } = await import('./ar')
    i18n.addResourceBundle('ar', 'translation', ar)
  }
}
if (i18n.language === 'ar') void loadLanguage('ar').then(() => i18n.changeLanguage('ar'))

export function setLanguage(lang: Language) {
  localStorage.setItem(STORAGE_KEY, lang)
  applyDocumentLanguage(lang)
  void loadLanguage(lang).then(() => i18n.changeLanguage(lang))
}

export default i18n
