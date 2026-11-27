import { useSyncExternalStore } from 'react';

/**
 * English and Turkish, chosen by the student.
 *
 * One table of strings per language, keyed by an id; `t(id)` reads the current language and falls
 * back to English for anything not translated yet, so a screen is never blank because a string is
 * missing. The choice is the first question the setup wizard asks, can be changed in the menu at
 * any time, and is kept on this computer. Screens are translated a few at a time; the ids say
 * which screen a string belongs to.
 */

export type Lang = 'en' | 'tr';

const EN = {
  // --- the menu -----------------------------------------------------------------------
  'nav.myDay': 'My day',
  'nav.today': 'Today',
  'nav.day': 'Day',
  'nav.calendar': 'Calendar',
  'nav.focus': 'Focus',
  'nav.learn': 'Learn',
  'nav.study': 'Study',
  'nav.play': 'Play',
  'nav.cards': 'Cards',
  'nav.practice': 'Practice',
  'nav.notes': 'Notes',
  'nav.prepare': 'Prepare',
  'nav.coach': 'Coach',
  'nav.map': 'Knowledge map',
  'nav.coursesExams': 'Courses & exams',
  'nav.courses': 'Courses',
  'nav.exams': 'Exams',
  'nav.possible': 'Possible exam',
  'nav.progress': 'Progress',
  'nav.findAdd': 'Find & add',
  'nav.library': 'Library',
  'nav.discover': 'Discover',
  'nav.thisComputer': 'This computer',
  'nav.inbox': 'Inbox',
  'nav.phone': 'Phone',
  'nav.data': 'Data safety',
  'nav.ai': 'AI',
  'nav.language': 'Language',

  // --- shared ---------------------------------------------------------------------------
  'common.continue': 'Continue',
  'common.back': 'Back',
  'common.finish': 'Finish',
  'common.optional': 'optional',
  'common.advanced': 'Advanced options',
  'common.cancel': 'Cancel',
  'common.unverified': 'not checked yet',
  'common.source': 'Source',
  'common.confirm': 'These are right',

  // --- setup wizard ----------------------------------------------------------------------
  'setup.lang.title': 'Welcome to ATLAS',
  'setup.lang.lead': 'Everything stays on this computer. Four short steps and you are set up.',
  'setup.lang.choose': 'Language',
  'setup.lang.name': 'Your name',
  'setup.lang.capacity': 'Realistic study minutes per day',
  'setup.lang.capacityHint': 'Used only to size the day. Success is measured by outcomes, never by time spent.',

  'setup.dept.title': 'Your department',
  'setup.dept.lead': 'ATLAS reads your courses and the term dates from your university, so you do not have to type them.',
  'setup.dept.university': 'University',
  'setup.dept.other': 'Another university (enter by hand)',
  'setup.dept.programme': 'Department / programme',
  'setup.dept.search': 'Search programmes…',
  'setup.dept.loading': 'Reading the programme list…',
  'setup.dept.none': 'The programme list could not be read just now.',
  'setup.dept.termFound': 'Term dates from the academic calendar',
  'setup.dept.termClasses': 'Classes',
  'setup.dept.termExams': 'Finals and make-ups',
  'setup.dept.termUnknown': 'The calendar for this period is not known yet; enter the dates under Advanced options.',
  'setup.dept.manualTerm': 'Term dates by hand',
  'setup.dept.termName': 'Term name',
  'setup.dept.startsOn': 'First day of teaching',
  'setup.dept.endsOn': 'Last day of term',

  'setup.courses.title': 'Your courses',
  'setup.courses.lead': 'Tick the courses you take this term. Their weekly topics come with them.',
  'setup.courses.refresh': 'Refresh from Bologna',
  'setup.courses.refreshing': 'Refreshing…',
  'setup.courses.search': 'Add a course from another programme (code or name)…',
  'setup.courses.compulsory': 'compulsory',
  'setup.courses.elective': 'elective',
  'setup.courses.thisTerm': 'This term',
  'setup.courses.otherTerm': 'Other terms',
  'setup.courses.manual': 'A course by hand',
  'setup.courses.manualTitle': 'Course title',
  'setup.courses.manualCode': 'Course code',
  'setup.courses.manualTopics': 'Topics, one per line',
  'setup.courses.manualTopicsHint': 'A leading number sets the syllabus week. Paste straight from your syllabus.',
  'setup.courses.noneYet': 'Choose at least one course.',

  'setup.ai.title': 'Your AI',
  'setup.ai.lead': 'ATLAS uses an AI model to read photos, write questions and explain. Connect at least one.',
  'setup.ai.ollamaFound': 'Ollama is running on this computer',
  'setup.ai.ollamaMissing': 'Ollama is not running on this computer.',
  'setup.ai.ollamaHow': 'Install Ollama (free, runs on this computer, nothing leaves it), then press Check again.',
  'setup.ai.check': 'Check again',
  'setup.ai.local': 'Another program on this computer (LM Studio, llama.cpp…)',
  'setup.ai.openrouter': 'OpenRouter (free models, your key)',
  'setup.ai.api': 'Any other API (OpenAI-compatible, your key)',
  'setup.ai.address': 'Address',
  'setup.ai.key': 'API key',
  'setup.ai.models': 'Model names (comma separated, optional)',
  'setup.ai.try': 'Try it',
  'setup.ai.add': 'Connect',
  'setup.ai.connected': 'Connected',
  'setup.ai.cloudNote':
    'A service on the internet sees your coursework and questions (never your name or schedule); its own terms apply, and a paid API is charged to your account.',
  'setup.ai.without': 'Continue without AI',
  'setup.ai.models.found': 'models',
  'setup.ai.remove': 'Remove',
  'setup.ai.declined': 'You chose to go on without AI.',
  'setup.ai.undoDecline': 'Use AI after all',

  'term.banner': 'The term dates were taken from {title} and have not been checked yet.',
  'term.banner.check': 'Open the calendar',

  'noai.title': 'Without an AI, these stop working',
  'noai.lead': 'You can connect one later from the AI screen; everything comes back then.',
  'noai.loss.photos': 'Reading photos of the board and handwritten notes',
  'noai.loss.questions': 'New practice questions, and questions in the style of your lecturer',
  'noai.loss.explain': 'Explanations, hints and checking your written answers',
  'noai.loss.import': 'Reading a syllabus or an announcement into courses and exam dates',
  'noai.loss.paths': 'Interactive lessons, bites and the coach',
  'noai.keeps': 'Still works: your calendar, courses, cards, notes, the reader, the library, the phone, backups.',
  'noai.hold': 'Hold for 3 seconds to continue without AI',
  'noai.holding': 'Keep holding…',
  'noai.back': 'Back to choosing an AI',
} as const;

export type Key = keyof typeof EN;

const TR: Partial<Record<Key, string>> = {
  'nav.myDay': 'Günüm',
  'nav.today': 'Bugün',
  'nav.day': 'Gün',
  'nav.calendar': 'Takvim',
  'nav.focus': 'Odak',
  'nav.learn': 'Öğren',
  'nav.study': 'Çalış',
  'nav.play': 'Oyna',
  'nav.cards': 'Kartlar',
  'nav.practice': 'Alıştırma',
  'nav.notes': 'Notlar',
  'nav.prepare': 'Hazırlan',
  'nav.coach': 'Koç',
  'nav.map': 'Bilgi haritası',
  'nav.coursesExams': 'Dersler ve sınavlar',
  'nav.courses': 'Dersler',
  'nav.exams': 'Sınavlar',
  'nav.possible': 'Olası sınav',
  'nav.progress': 'İlerleme',
  'nav.findAdd': 'Bul ve ekle',
  'nav.library': 'Kitaplık',
  'nav.discover': 'Keşfet',
  'nav.thisComputer': 'Bu bilgisayar',
  'nav.inbox': 'Gelen kutusu',
  'nav.phone': 'Telefon',
  'nav.data': 'Veri güvenliği',
  'nav.ai': 'Yapay zekâ',
  'nav.language': 'Dil',

  'common.continue': 'Devam',
  'common.back': 'Geri',
  'common.finish': 'Bitir',
  'common.optional': 'isteğe bağlı',
  'common.advanced': 'Gelişmiş seçenekler',
  'common.cancel': 'Vazgeç',
  'common.unverified': 'henüz kontrol edilmedi',
  'common.source': 'Kaynak',
  'common.confirm': 'Doğru',

  'setup.lang.title': "ATLAS'a hoş geldin",
  'setup.lang.lead': 'Her şey bu bilgisayarda kalır. Dört kısa adımda kurulum biter.',
  'setup.lang.choose': 'Dil',
  'setup.lang.name': 'Adın',
  'setup.lang.capacity': 'Günde gerçekçi çalışma süresi (dakika)',
  'setup.lang.capacityHint': 'Yalnızca günü planlamak için. Başarı harcanan süreyle değil, sonuçla ölçülür.',

  'setup.dept.title': 'Bölümün',
  'setup.dept.lead': 'ATLAS derslerini ve dönem tarihlerini üniversitenden okur; senin yazmana gerek kalmaz.',
  'setup.dept.university': 'Üniversite',
  'setup.dept.other': 'Başka bir üniversite (elle gir)',
  'setup.dept.programme': 'Bölüm / program',
  'setup.dept.search': 'Program ara…',
  'setup.dept.loading': 'Program listesi okunuyor…',
  'setup.dept.none': 'Program listesi şu an okunamadı.',
  'setup.dept.termFound': 'Akademik takvimden dönem tarihleri',
  'setup.dept.termClasses': 'Dersler',
  'setup.dept.termExams': 'Final ve bütünleme',
  'setup.dept.termUnknown': 'Bu dönemin takvimi henüz bilinmiyor; tarihleri Gelişmiş seçenekler altında gir.',
  'setup.dept.manualTerm': 'Dönem tarihlerini elle gir',
  'setup.dept.termName': 'Dönem adı',
  'setup.dept.startsOn': 'Derslerin ilk günü',
  'setup.dept.endsOn': 'Dönemin son günü',

  'setup.courses.title': 'Derslerin',
  'setup.courses.lead': 'Bu dönem aldığın dersleri işaretle. Haftalık konuları da onlarla gelir.',
  'setup.courses.refresh': "Bologna'dan yenile",
  'setup.courses.refreshing': 'Yenileniyor…',
  'setup.courses.search': 'Başka bir programdan ders ekle (kod ya da ad)…',
  'setup.courses.compulsory': 'zorunlu',
  'setup.courses.elective': 'seçmeli',
  'setup.courses.thisTerm': 'Bu dönem',
  'setup.courses.otherTerm': 'Diğer dönemler',
  'setup.courses.manual': 'Elle ders ekle',
  'setup.courses.manualTitle': 'Dersin adı',
  'setup.courses.manualCode': 'Ders kodu',
  'setup.courses.manualTopics': 'Konular, her satıra bir tane',
  'setup.courses.manualTopicsHint': 'Baştaki sayı haftayı belirler. Ders izlencesinden olduğu gibi yapıştırabilirsin.',
  'setup.courses.noneYet': 'En az bir ders seç.',

  'setup.ai.title': 'Yapay zekân',
  'setup.ai.lead': 'ATLAS fotoğrafları okumak, soru yazmak ve açıklamak için bir yapay zekâ modeli kullanır. En az birini bağla.',
  'setup.ai.ollamaFound': 'Bu bilgisayarda Ollama çalışıyor',
  'setup.ai.ollamaMissing': 'Bu bilgisayarda Ollama çalışmıyor.',
  'setup.ai.ollamaHow': "Ollama'yı kur (ücretsiz, bu bilgisayarda çalışır, hiçbir şey dışarı çıkmaz), sonra Tekrar kontrol et'e bas.",
  'setup.ai.check': 'Tekrar kontrol et',
  'setup.ai.local': 'Bu bilgisayardaki başka bir program (LM Studio, llama.cpp…)',
  'setup.ai.openrouter': 'OpenRouter (ücretsiz modeller, kendi anahtarın)',
  'setup.ai.api': 'Başka bir API (OpenAI uyumlu, kendi anahtarın)',
  'setup.ai.address': 'Adres',
  'setup.ai.key': 'API anahtarı',
  'setup.ai.models': 'Model adları (virgülle, isteğe bağlı)',
  'setup.ai.try': 'Dene',
  'setup.ai.add': 'Bağla',
  'setup.ai.connected': 'Bağlandı',
  'setup.ai.cloudNote':
    'İnternetteki bir hizmet ders içeriğini ve sorularını görür (adını ya da programını asla); kendi koşulları geçerlidir, ücretli bir API senin hesabından ücretlendirilir.',
  'setup.ai.without': 'Yapay zekâ olmadan devam et',
  'setup.ai.models.found': 'model',
  'setup.ai.remove': 'Kaldır',
  'setup.ai.declined': 'Yapay zekâ olmadan devam etmeyi seçtin.',
  'setup.ai.undoDecline': 'Yine de yapay zekâ kullan',

  'term.banner': 'Dönem tarihleri {title} belgesinden alındı ve henüz kontrol edilmedi.',
  'term.banner.check': 'Takvimi aç',

  'noai.title': 'Yapay zekâ olmadan bunlar çalışmaz',
  'noai.lead': 'İstediğin zaman Yapay zekâ ekranından bir tane bağlayabilirsin; o zaman hepsi geri gelir.',
  'noai.loss.photos': 'Tahta fotoğraflarını ve el yazısı notları okumak',
  'noai.loss.questions': 'Yeni alıştırma soruları ve hocanın tarzında sorular',
  'noai.loss.explain': 'Açıklamalar, ipuçları ve yazılı cevaplarının kontrolü',
  'noai.loss.import': 'Ders izlencesinden ya da duyurudan dersleri ve sınav tarihlerini okumak',
  'noai.loss.paths': 'Etkileşimli dersler, kısa alıştırmalar ve koç',
  'noai.keeps': 'Çalışmaya devam edenler: takvim, dersler, kartlar, notlar, okuyucu, kitaplık, telefon, yedekler.',
  'noai.hold': 'Yapay zekâ olmadan devam etmek için 3 saniye basılı tut',
  'noai.holding': 'Basılı tutmaya devam et…',
  'noai.back': 'Yapay zekâ seçmeye dön',
};

const DICTS: Record<Lang, Partial<Record<Key, string>>> = { en: EN, tr: TR };
const STORAGE = 'atlas.lang';

function initial(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE);
    if (saved === 'en' || saved === 'tr') return saved;
  } catch {
    /* storage unavailable: fall through to the system language */
  }
  return typeof navigator !== 'undefined' && /^tr\b/i.test(navigator.language) ? 'tr' : 'en';
}

let current: Lang = initial();
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  if (lang === current) return;
  current = lang;
  try {
    localStorage.setItem(STORAGE, lang);
  } catch {
    /* kept for this session only */
  }
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
  for (const listener of listeners) listener();
}

/** The string for an id in the current language; `{name}` placeholders filled from `vars`. */
export function t(key: Key, vars?: Record<string, string | number>): string {
  const text = DICTS[current][key] ?? EN[key];
  return vars ? text.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m)) : text;
}

/** Re-render on a change of language; returns the language. */
export function useLang(): Lang {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => current,
  );
}
