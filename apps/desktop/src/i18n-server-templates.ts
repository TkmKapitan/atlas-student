/**
 * The core sentences that are built around a value, in Turkish.
 *
 * SERVER_TR knows fixed sentences word for word; a sentence like "rate limited; retry in 30s"
 * carries a number, so it is never in that table and used to stay English. Here the same sentence
 * is a template with {slots} (letters only), and the Turkish uses the same slot names, in any
 * order. matchTemplate reads the values back out of a message by walking forward through the
 * literal pieces — no regular expressions, no eval, no backtracking — so a message crafted to
 * look almost like a template cannot make the window do more than linear work.
 */

export const SERVER_TR_TEMPLATES: ReadonlyArray<readonly [en: string, tr: string]> = [
  ['file is larger than the {mb} MB limit', 'dosya {mb} MB sınırından büyük'],
  ['could not bind {host}:{port} — is ATLAS already running?', '{host}:{port} adresine bağlanılamadı — ATLAS zaten çalışıyor mu?'],
  ['rate limited; retry in {sec}s', 'hız sınırına takıldın; {sec} sn sonra tekrar dene'],
  ['too many attempts; retry in {sec}s', 'çok fazla deneme yaptın; {sec} sn sonra tekrar dene'],
  ['Nothing could be taken: {files}.', 'Hiçbir dosya alınamadı: {files}.'],
  ['ATLAS only reads course catalogues from {hosts}', 'ATLAS ders kataloglarını yalnızca şu adreslerden okur: {hosts}'],
  ['the catalogue answered {status}', 'katalog {status} yanıtını verdi'],
  ['could not download the feed: {reason}', 'akış indirilemedi: {reason}'],
  ['the feed\'s {name} could not be read: {reason}', 'akışın {name} dosyası okunamadı: {reason}'],
  ['the feed has no {name}', 'akışta {name} yok'],
  ['that document has {pages} pages', 'o belgede {pages} sayfa var'],
  ['nothing is asking for a note called "{slug}"', '"{slug}" adlı bir not istenmiyor'],
  ['no scheduled task called "{key}"', '"{key}" adlı zamanlanmış bir görev yok'],
  ['"{key}" is not defined in this build', '"{key}" bu sürümde tanımlı değil'],
  ['stop {stop} is not being watched', '{stop} durağı izlenmiyor'],

  // concepts.ts — where the student stands on one idea, and the lesson's own check.
  ['Shown in {course}.', '{course} dersinde daha önce gösterildi.'],
  ['You answered a question that uses it well on {date}.', 'Bunu kullanan bir soruyu {date} tarihinde iyi yanıtladın.'],
  ['You passed the check on “{title}”.', '“{title}” sınamasını geçtin.'],
  ['Your explanation missed something: {feedback}', 'Açıklamanda eksik kalan bir şey var: {feedback}'],
  ['Without looking, write the definition of {name}. Then compare it with the one above.', 'Bakmadan, {name} kavramının tanımını yaz. Sonra yukarıdakiyle karşılaştır.'],
  ['Definition {label}', 'Tanım {label}'],

  // study.ts — why these pages, what the check could get, and what the marking said.
  ['you chose {file}, pages {first}-{last}', '{file} dosyasını seçtin, sayfa {first}-{last}'],
  ["the lecturer's notes — you read this course from them: {why}", 'hocanın notları — bu dersi onlardan okuyorsun: {why}'],
  ['the book — you read this course from them: {why}', 'kitap — bu dersi ondan okuyorsun: {why}'],
  ['your notes — you read this course from them: {why}', 'kendi notların — bu dersi onlardan okuyorsun: {why}'],
  ['the past papers — you read this course from them: {why}', 'geçmiş sınavlar — bu dersi onlardan okuyorsun: {why}'],
  ['that document — you read this course from them: {why}', 'o belge — bu dersi ondan okuyorsun: {why}'],
  ["the book's own sections for this week: {sections}", 'kitabın bu haftaki kendi bölümleri: {sections}'],
  ["the lecturer's file for week {week}", 'hocanın {week}. hafta dosyası'],
  [
    "the lecturer's notes, read in their order: this week's topic begins at {file} p. {page}, and the reading runs to where week {week}'s begins — {parts} parts, {first} to {last}",
    'hocanın notları, kendi sırasıyla okunur: bu haftaki konu {file} dosyasının {page}. sayfasında başlar; okuma {week}. haftanın başladığı yere kadar sürer — {parts} parça, {first} dosyasından {last} dosyasına',
  ],
  [
    "the lecturer's notes, read in their order: this week's topic begins at {file} p. {page}, and the reading runs to where week {week}'s begins",
    'hocanın notları, kendi sırasıyla okunur: bu haftaki konu {file} dosyasının {page}. sayfasında başlar; okuma {week}. haftanın başladığı yere kadar sürer',
  ],
  [
    "the lecturer's notes, read in their order: this week's topic begins at {file} p. {page}, and the reading runs to the end of the notes there are so far — {parts} parts, {first} to {last}",
    'hocanın notları, kendi sırasıyla okunur: bu haftaki konu {file} dosyasının {page}. sayfasında başlar; okuma şu ana kadar yüklenen notların sonuna kadar sürer — {parts} parça, {first} dosyasından {last} dosyasına',
  ],
  [
    "the lecturer's notes, read in their order: this week's topic begins at {file} p. {page}, and the reading runs to the end of the notes there are so far",
    'hocanın notları, kendi sırasıyla okunur: bu haftaki konu {file} dosyasının {page}. sayfasında başlar; okuma şu ana kadar yüklenen notların sonuna kadar sürer',
  ],
  ['{reason} (only the first {pages} pages of this course were searched)', '{reason} (bu dersin yalnızca ilk {pages} sayfası arandı)'],
  ['{reason} (also searched for what your notes call it: {phrases})', '{reason} (notlarının buna dediği adlar da arandı: {phrases})'],
  [
    'you did not pass the last check on this topic — read the pages again first ({pages} page read so far; the check opens after {min} pages or {minutes} minutes)',
    'bu konudaki son sınamayı geçemedin — önce sayfaları yeniden oku (şimdiye kadar {pages} sayfa okundu; sınama {min} sayfa veya {minutes} dakika sonra açılır)',
  ],
  [
    'you did not pass the last check on this topic — read the pages again first ({pages} pages read so far; the check opens after {min} pages or {minutes} minutes)',
    'bu konudaki son sınamayı geçemedin — önce sayfaları yeniden oku (şimdiye kadar {pages} sayfa okundu; sınama {min} sayfa veya {minutes} dakika sonra açılır)',
  ],
  ['{n} of these you have had before: no new question could be written just now.', 'Bunlardan {n} tanesini daha önce gördün: şu anda yeni soru yazılamadı.'],
  ['Only {got} of the {wanted} questions could be prepared.', '{wanted} sorudan yalnızca {got} tanesi hazırlanabildi.'],
  ['no questions could be prepared for this topic: {note}', 'bu konu için soru hazırlanamadı: {note}'],
  ['Passed with {pct}% — this topic counts as learned.', '%{pct} ile geçtin — bu konu öğrenilmiş sayılır.'],
  [
    '{pct}% is below the {need}% this topic needs, so it is not learned yet. Read it again; the check opens once you have.',
    '%{pct}, bu konunun gerektirdiği %{need} düzeyinin altında; bu yüzden konu henüz öğrenilmiş sayılmaz. Yeniden oku; okuduğunda sınama açılır.',
  ],
  // The verdict is the first sentence plus at most one more; the joined forms come first.
  [
    '{full} of {outOf} fully right, {pct}% overall. {n} you were sure about were wrong. Being confidently wrong is the state that does the damage in an exam, so those come first.',
    '{outOf} sorudan {full} tanesi tamamen doğru, genel %{pct}. Emin olduğun {n} soru yanlıştı. Sınavda asıl zarar veren, emin olarak yanlış yapmaktır; bu yüzden önce onlar gelir.',
  ],
  [
    '{full} of {outOf} fully right, {pct}% overall. One you were sure about was wrong — that is the gap worth going back to first, because it is the kind that survives revision.',
    '{outOf} sorudan {full} tanesi tamamen doğru, genel %{pct}. Emin olduğun bir soru yanlıştı — önce dönülmesi gereken boşluk bu, çünkü tekrarla bile geçmeyen türden.',
  ],
  [
    '{full} of {outOf} fully right, {pct}% overall. The next check will be a rung harder.',
    '{outOf} sorudan {full} tanesi tamamen doğru, genel %{pct}. Bir sonraki sınama bir basamak daha zor olacak.',
  ],
  [
    '{full} of {outOf} fully right, {pct}% overall. This needs another pass over the reading before harder questions are worth asking.',
    '{outOf} sorudan {full} tanesi tamamen doğru, genel %{pct}. Daha zor sorular sormadan önce okumayı bir kez daha gözden geçirmek gerekiyor.',
  ],
  ['{full} of {outOf} fully right, {pct}% overall.', '{outOf} sorudan {full} tanesi tamamen doğru, genel %{pct}.'],

  // scheduler.ts — the one failure the student must hear about.
  ['{label} has stopped', '{label} durdu'],
  ['{summary} It will not run again until it is restarted.', '{summary} Yeniden başlatılana kadar bir daha çalışmayacak.'],

  // notifications.ts — what the inbox and the phone say on their own initiative.
  ['Starts in {minutes} minutes.', '{minutes} dakika sonra başlıyor.'],
  ['{n} reviews are due today', 'Bugün {n} tekrar bekliyor'],
  ['{title} in less than a day', '{title} için bir günden az kaldı'],
  ['{title} in 1 day', '{title} için 1 gün kaldı'],
  ['{title} in {days} days', '{title} için {days} gün kaldı'],
  ['{body} (Not delivered: no longer true by the time it could be sent.)', '{body} (İletilemedi: gönderilebilecek zamana kadar artık geçerli değildi.)'],

  // mission.ts — the day plan: its tasks, its objective lines, and the planner's why.
  ['Review: {label}', 'Tekrar: {label}'],
  ['Practise: {label}', 'Alıştırma: {label}'],
  ['Retrieve {label} from memory without notes', '{label} konusunu notlara bakmadan hafızandan getir'],
  ['Understand {label} well enough to explain it', '{label} konusunu anlatabilecek kadar iyi kavra'],
  ['Raise {label} to a reliable standard', '{label} konusunu güvenilir bir düzeye çıkar'],
  ['Priority {priority} — driven by {factors}.', 'Öncelik {priority} — belirleyici etken: {factors}.'],
  ['Priority {priority}.', 'Öncelik {priority}.'],
  ['{n} outcome for today (~{total} min of {capacity}).', 'Bugün için {n} hedef (~{total} dk / {capacity} dk).'],
  ['{n} outcomes for today (~{total} min of {capacity}).', 'Bugün için {n} hedef (~{total} dk / {capacity} dk).'],
  ['{n} outcome for today (~{total} min of {capacity}). {rest}', 'Bugün için {n} hedef (~{total} dk / {capacity} dk). {rest}'],
  ['{n} outcomes for today (~{total} min of {capacity}). {rest}', 'Bugün için {n} hedef (~{total} dk / {capacity} dk). {rest}'],
  ['{n} repair step first — foundations before new material.', 'Önce {n} onarım adımı — yeni konudan önce temel.'],
  ['{n} repair steps first — foundations before new material.', 'Önce {n} onarım adımı — yeni konudan önce temel.'],
  ['{n} carried over from earlier days.', '{n} tanesi önceki günlerden devredildi.'],
  ['{n} deferred to keep the day achievable.', 'Gün gerçekçi kalsın diye {n} tanesi ertelendi.'],
  [
    '{n} task has been postponed {times}+ times and need a decision: reschedule, shrink, or drop.',
    '{n} görev {times}+ kez ertelendi ve karar bekliyor: yeniden planla, küçült ya da bırak.',
  ],
  [
    '{n} tasks have been postponed {times}+ times and need a decision: reschedule, shrink, or drop.',
    '{n} görev {times}+ kez ertelendi ve karar bekliyor: yeniden planla, küçült ya da bırak.',
  ],

  // discovery.ts — what the catalogue read produced.
  [
    '{n} courses are listed for this programme. The catalogue says what the programme offers, not what you are taking — tick the ones that are yours.',
    'Bu program için {n} ders listeleniyor. Katalog, programın sunduğunu söyler; senin aldıklarını değil — sana ait olanları işaretle.',
  ],
  ['Added, but its catalogue page could not be read ({reason}).', 'Eklendi, ama katalog sayfası okunamadı ({reason}).'],
  ['Added. Part of the grading scheme was not understood ({parts}), so check the weights.', 'Eklendi. Notlandırma şemasının bir kısmı anlaşılamadı ({parts}); ağırlıkları kontrol et.'],
  ['{n} course added, {topics} weekly topics between them.', '{n} ders eklendi; toplam {topics} haftalık konu.'],
  ['{n} courses added, {topics} weekly topics between them.', '{n} ders eklendi; toplam {topics} haftalık konu.'],
  ['DEÜ programme {id}', 'DEÜ programı {id}'],
  ['{n} courses adopted', '{n} ders alındı'],

  // achievements.ts — what was earned, and what the progress screen says about it.
  ['Earned: {name}', 'Kazanıldı: {name}'],
  [
    '{n} of these describe a state rather than an event, and that state is no longer true. Your best still stands, and they can be earned back.',
    'Bunlardan {n} tanesi bir olaydan çok bir durumu anlatıyor ve o durum artık geçerli değil. En iyi derecen duruyor; bunları yeniden kazanabilirsin.',
  ],
  ['{n} earned. Every one marks something you can do rather than time you spent.', '{n} tanesi kazanıldı. Her biri harcadığın zamanı değil, yapabildiğin bir şeyi işaret eder.'],

  // The day's plan: next steps (runway.ts), tasks (mission.ts), repairs (repair.ts), summary (planner.ts).
  ['Finish the check — {title}', 'Kontrolü bitir — {title}'],
  ['Continue reading — {title}', 'Okumaya devam et — {title}'],
  ['Read again, then the check — {title}', 'Yeniden oku, sonra kontrol — {title}'],
  ['Start week {week} — {title}', '{week}. haftaya başla — {title}'],
  ['{label} · week {week}', '{label} · {week}. hafta'],
  ['Review {n} cards', '{n} kartı tekrar et'],
  ['about {min} min · what you remember today is what you keep', 'yaklaşık {min} dk · bugün hatırladığın, kalıcı olandır'],
  ['Learn: {topic}', 'Öğren: {topic}'],
  ['Diagnose: {topic}', 'Teşhis: {topic}'],
  ['Relearn: {topic}', 'Yeniden öğren: {topic}'],
  ['Retest: {topic}', 'Yeniden sına: {topic}'],
  ['Return to: {topic}', 'Geri dön: {topic}'],
  ['Establish exactly which part of {topic} is broken', '{topic} konusunun tam olarak hangi kısmının eksik olduğunu bul'],
  ['Make {topic} reliable, not just understood', '{topic} konusunu yalnızca anlaşılmış değil, güvenilir hale getir'],
  ['Prove {topic} holds unaided', '{topic} konusunu yardımsız yapabildiğini kanıtla'],
  ['Explain {topic} back in your own words without notes', '{topic} konusunu notlara bakmadan kendi sözlerinle anlat'],
  ['Mastery ≥ {m} with at least {k} pieces of evidence', 'En az {k} kanıtla ustalık ≥ {m}'],
  ['Solve a {topic} problem of the level that previously failed', 'Daha önce çözülemeyen düzeyde bir {topic} problemi çöz'],
  ['postponed {n} times — rescheduling it again would not be honest', '{n} kez ertelendi — yeniden planlamak dürüst olmaz'],
  ['postponed {n} times — likely too large, so break it into a smaller unit', '{n} kez ertelendi — muhtemelen fazla büyük; daha küçük bir parçaya böl'],
  ['the desk said {status}', 'masa {status} dedi'],
  ["{url} is this phone itself, not the computer. Use the address the desktop's Phone screen shows (http://192.168.…:4317).", '{url} bu telefonun kendisi, bilgisayar değil. Masaüstündeki Telefon ekranının gösterdiği adresi kullan (http://192.168.…:4317).'],
  ["{message} at {url}, and no ATLAS answered anywhere else on that network. Check that the phone is on the same Wi-Fi as the computer (not mobile data), that ATLAS is running there, and the address on the desktop's Phone screen.", '{url} adresinde: {message}; o ağda başka hiçbir ATLAS da cevap vermedi. Telefonun bilgisayarla aynı Wi-Fi ağında (mobil veride değil) olduğunu, ATLAS’ın orada çalıştığını ve masaüstündeki Telefon ekranında yazan adresi kontrol et.'],
  ['{n} sent; not sent — {problems}', '{n} gönderildi; gönderilemeyenler — {problems}'],
  ['{n} sent · up to date', '{n} gönderildi · güncel'],
  ['1 answer sent · {cards} cards on the phone', '1 cevap gönderildi · telefonda {cards} kart'],
  ['{n} answers sent · {cards} cards on the phone', '{n} cevap gönderildi · telefonda {cards} kart'],
  ['Looked in {n} places from the phone — nothing new.', 'Telefondan {n} yere bakıldı — yeni bir şey yok.'],
  ['1 new thing — looked in {n} places from the phone.', '1 yeni şey — telefondan {n} yere bakıldı.'],
  ['{k} new things — looked in {n} places from the phone.', '{k} yeni şey — telefondan {n} yere bakıldı.'],
  ['Handed to the desk: {added} found away, {kept} kept, {hidden} hidden.', 'Masaya verildi: dışarıda {added} bulundu, {kept} saklandı, {hidden} gizlendi.'],
  ['Take the check: {topic}', 'Kontrolü yap: {topic}'],
  ['Notes closed. {course}: {title}', 'Notlar kapalı. {course}: {title}'],
  ['Answer {n} practice questions', '{n} alıştırma sorusu yanıtla'],
  ['A mixed set, or {n} open mistakes tried again on paper.', 'Karışık bir set ya da açık {n} hatanın kâğıt üzerinde yeniden denenmesi.'],
  ['Next up: {course} — {title}', 'Sıradaki: {course} — {title}'],
  ['One run of Bites ({n})', 'Bir tur Lokmalar ({n})'],
  ['{n} minutes without a break. Five minutes away from the screen now keeps the next block sharp.', '{n} dakikadır mola vermedin. Şimdi ekrandan beş dakika uzaklaşmak, bir sonraki bloğu keskin tutar.'],
  ['Planned for about {budget} minutes at your pace, now at {n}. If something is stuck, ask the tutor or try another way in; or leave it, and the plan takes it back.', 'Senin hızınla yaklaşık {budget} dakika planlanmıştı, şimdi {n} dakikadasın. Takıldığın bir şey varsa öğretmene sor ya da başka bir yoldan dene; ya da bırak, plan onu geri alır.'],
  ['About {n} of {budget} planned minutes left at your pace.', 'Senin hızınla planlanan {budget} dakikanın yaklaşık {n} dakikası kaldı.'],
  ['Around the {budget} planned minutes.', 'Planlanan {budget} dakika civarındasın.'],
  ['{done} of {all} done. This ends when the work does, not when a timer says so.', '{all} işten {done} tanesi bitti. Bu, bir sayaç öyle dediğinde değil, iş bittiğinde biter.'],
  ['{done} of {all} done; the rest is back in the plan.', '{all} işten {done} tanesi bitti; geri kalanı plana döndü.'],
  ['{label}: a photo says {date}, your calendar says {was}', '{label}: fotoğraf {date} diyor, takvimin {was} diyor'],
  ['“{line}”. Nothing was changed, because you confirmed {was}. If it moved, change it on Exams.', '“{line}”. Hiçbir şey değiştirilmedi, çünkü {was} tarihini sen onayladın. Değiştiyse Sınavlar ekranından güncelle.'],
  ['{label} moved to {date} — read from a photo', '{label} {date} tarihine taşındı — fotoğraftan okundu'],
  ['{label} is {date} — read from a photo', '{label}: {date} — fotoğraftan okundu'],
  ['{label} on {date} — read from a photo', '{label}: {date} — fotoğraftan okundu'],
  ['“{line}”. It is in the calendar now, marked unconfirmed. Confirm it on Exams, or change it.', '“{line}”. Artık takvimde, onaylanmamış olarak. Sınavlar ekranından onayla ya da değiştir.'],
  ['{n} scanned pages — that is a book or a handout, not a photo. Open it in Notes to read it page by page.', '{n} taranmış sayfa — bu bir fotoğraf değil, bir kitap ya da föy. Sayfa sayfa okumak için Notlar’da aç.'],
  ['{title} — date read from a document', '{title} — tarih bir belgeden okundu'],
  ['class photo (week {n})', 'ders fotoğrafı ({n}. hafta)'],
  ['your note "{title}"', '"{title}" notun'],
  ['{n} book exercises', '{n} kitap alıştırması'],
  ['Get ready for {course} — {title}', 'Hazırlan: {course} — {title}'],
  ['Possible exam — {title}', 'Olası sınav — {title}'],
  ['A new device was paired: {name}', 'Yeni bir cihaz eşleştirildi: {name}'],
  ['{n} new puzzles waiting — not looking for more yet.', '{n} yeni bulmaca bekliyor — şimdilik daha fazlası aranmıyor.'],
  ['{a} and {b} overlap by {n} min.', '{a} ile {b} {n} dk çakışıyor.'],
  ['the backup password needs at least {n} characters', 'yedek parolası en az {n} karakter olmalı'],
  ['choose a backup password of at least {n} characters', 'en az {n} karakterlik bir yedek parolası seç'],
  ['{msg}. Open Data to check the folder.', '{msg}. Klasörü kontrol etmek için Veri ekranını aç.'],
];

const MAX_MESSAGE_LENGTH = 2000;

function lettersOnly(name: string): boolean {
  if (name.length === 0) return false;
  for (let i = 0; i < name.length; i += 1) {
    const c = name.charCodeAt(i);
    if (!((c >= 97 && c <= 122) || (c >= 65 && c <= 90))) return false;
  }
  return true;
}

/** Alternating pieces: literals[0] slots[0] literals[1] slots[1] … literals[n]. */
function splitTemplate(template: string): { literals: string[]; slots: string[] } | null {
  const literals: string[] = [];
  const slots: string[] = [];
  let start = 0;
  let i = 0;
  while (i < template.length) {
    if (template.charAt(i) === '{') {
      const close = template.indexOf('}', i + 1);
      if (close === -1) return null;
      const name = template.slice(i + 1, close);
      if (!lettersOnly(name)) return null;
      literals.push(template.slice(start, i));
      slots.push(name);
      i = close + 1;
      start = i;
    } else {
      i += 1;
    }
  }
  literals.push(template.slice(start));
  return { literals, slots };
}

/**
 * The slot values a message carries under a template, or null when it does not fit. The message
 * must start with the first literal piece and end with the last; each slot takes the text up to
 * the next literal piece, found by searching forward only. Every value must be non-empty, and
 * two slots with no literal between them make the template invalid.
 */
export function matchTemplate(template: string, message: string): Record<string, string> | null {
  if (message.length > MAX_MESSAGE_LENGTH) return null;
  const parts = splitTemplate(template);
  if (parts === null) return null;
  const { literals, slots } = parts;
  const first = literals[0] ?? '';
  const last = literals[literals.length - 1] ?? '';
  if (!message.startsWith(first) || !message.endsWith(last)) return null;
  if (slots.length === 0) return message === template ? {} : null;
  for (let i = 1; i < literals.length - 1; i += 1) {
    if (literals[i] === '') return null;
  }
  const values: Record<string, string> = {};
  let pos = first.length;
  const end = message.length - last.length;
  for (let i = 0; i < slots.length; i += 1) {
    const name = slots[i] ?? '';
    let value: string;
    if (i === slots.length - 1) {
      value = message.slice(pos, end);
    } else {
      const next = literals[i + 1] ?? '';
      const at = message.indexOf(next, pos);
      if (at === -1 || at > end) return null;
      value = message.slice(pos, at);
      pos = at + next.length;
    }
    if (value.length === 0) return null;
    values[name] = value;
  }
  return values;
}
