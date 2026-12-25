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
  ['Ollama timed out after {ms}ms', 'Ollama {ms} ms içinde cevap vermedi'],
  ['the AI answered with an error ({detail}) — try again, or choose another model under AI', 'yapay zekâ bir hatayla cevap verdi ({detail}) — yeniden dene ya da AI bölümünden başka bir model seç'],
  ['could not reach {url}', '{url} adresine ulaşılamadı'],
  // notes.ts — the line over the notes' map.
  ['{n} note, {m} link.', '{n} not, {m} bağlantı.'],
  ['{n} note, {m} links.', '{n} not, {m} bağlantı.'],
  ['{n} notes, {m} link.', '{n} not, {m} bağlantı.'],
  ['{n} notes, {m} links.', '{n} not, {m} bağlantı.'],
  ['{n} note is unconnected to anything else.', '{n} not başka hiçbir şeye bağlı değil.'],
  ['{n} notes are unconnected to anything else.', '{n} not başka hiçbir şeye bağlı değil.'],
  ['{n} name is linked to but not yet written — that is a reading list you made for yourself.', '{n} ada bağlantı verilmiş ama o not henüz yazılmamış — bu, kendine çıkardığın bir okuma listesi.'],
  ['{n} names are linked to but not yet written — that is a reading list you made for yourself.', '{n} ada bağlantı verilmiş ama o notlar henüz yazılmamış — bu, kendine çıkardığın bir okuma listesi.'],
  // sync-control.ts — the status of syncing with the other computers, one part at a time.
  ['"{text}" is not an address on a home network, such as 192.168.1.50', '"{text}" bir ev ağı adresi değil (örneğin 192.168.1.50)'],
  ['sent {n}', '{n} gönderildi'],
  ['received {n}', '{n} alındı'],
  ['{n} file sent', '{n} dosya gönderildi'],
  ['{n} files sent', '{n} dosya gönderildi'],
  ['{n} file received', '{n} dosya alındı'],
  ['{n} files received', '{n} dosya alındı'],
  ['{n} file next time', '{n} dosya sonraki sefere'],
  ['{n} files next time', '{n} dosya sonraki sefere'],
  ['{n} conflict kept', '{n} çakışma saklandı'],
  ['{n} conflicts kept', '{n} çakışma saklandı'],
  ['{n} file not on the others yet', '{n} dosya henüz diğerlerinde yok'],
  ['{n} files not on the others yet', '{n} dosya henüz diğerlerinde yok'],
  ['too many attempts; retry in {sec}s', 'çok fazla deneme yaptın; {sec} sn sonra tekrar dene'],
  ['Nothing could be taken: {files}.', 'Hiçbir dosya alınamadı: {files}.'],
  ['{file} (only photos and PDFs from the phone)', '{file} (telefondan yalnızca fotoğraf ve PDF gönderilir)'],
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

  // travel.ts — the day's summary; finds.ts and lessons.ts — what a look round found.
  ['That still leaves room for the full {capacity} min.', 'Yine de {capacity} dakikanın tamamına yer kalıyor.'],
  ['That leaves {available} min of study time, below the {capacity} min you can usually manage — so today is planned to {effective}.', 'Geriye {available} dakika çalışma zamanı kalıyor; genelde kaldırabildiğin {capacity} dakikanın altında — bu yüzden bugün {effective} dakikaya göre planlandı.'],
  ['{away} min out of the house costs about {fatigue} min of what you can take in, so today is planned to {effective} rather than {capacity}.', 'Evden {away} dakika uzak kalmak, alabileceğinden yaklaşık {fatigue} dakika götürür; bu yüzden bugün {capacity} yerine {effective} dakikaya göre planlandı.'],
  ['{n} commitment ({committed} min), {travel} min of travel and {prep} min getting ready.', '{n} plan ({committed} dk), {travel} dk yol ve {prep} dk hazırlanma.'],
  ['{n} commitments ({committed} min), {travel} min of travel and {prep} min getting ready.', '{n} plan ({committed} dk), {travel} dk yol ve {prep} dk hazırlanma.'],
  ['{n} usable gap on campus ({minutes} min).', 'Kampüste {n} kullanılabilir boşluk ({minutes} dk).'],
  ['{n} usable gaps on campus ({minutes} min).', 'Kampüste {n} kullanılabilir boşluk ({minutes} dk).'],
  ['{n} journey has no location to measure from, so it is not in these figures.', '{n} yolculuğun ölçülecek konumu yok, bu yüzden bu rakamlara dahil değil.'],
  ['{n} journeys have no location to measure from, so they are not in these figures.', '{n} yolculuğun ölçülecek konumu yok, bu yüzden bu rakamlara dahil değil.'],
  ['Looked in {n} places, nothing new.', '{n} yere bakıldı, yeni bir şey yok.'],
  ['Looked in {n} place, nothing new.', '{n} yere bakıldı, yeni bir şey yok.'],
  ['{n} new things worth a look.', 'Bakmaya değer {n} yeni şey var.'],
  ['{n} new thing worth a look.', 'Bakmaya değer {n} yeni şey var.'],
  ['Read {n} channels (latest uploads only — no YouTube key); {added} new videos.', '{n} kanal okundu (yalnızca son yüklemeler — YouTube anahtarı yok); {added} yeni video.'],
  ['Read {n} channels (latest uploads only — no YouTube key); {added} new video.', '{n} kanal okundu (yalnızca son yüklemeler — YouTube anahtarı yok); {added} yeni video.'],
  ['Read {n} channel (latest uploads only — no YouTube key); {added} new videos.', '{n} kanal okundu (yalnızca son yüklemeler — YouTube anahtarı yok); {added} yeni video.'],
  ['Read {n} channel (latest uploads only — no YouTube key); {added} new video.', '{n} kanal okundu (yalnızca son yüklemeler — YouTube anahtarı yok); {added} yeni video.'],
  ['Read {n} channels; {added} new videos.', '{n} kanal okundu; {added} yeni video.'],
  ['Read {n} channels; {added} new video.', '{n} kanal okundu; {added} yeni video.'],
  ['Read {n} channel; {added} new videos.', '{n} kanal okundu; {added} yeni video.'],
  ['Read {n} channel; {added} new video.', '{n} kanal okundu; {added} yeni video.'],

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
    '{full} of {outOf} fully right, {pct}% overall. {n} you were sure about were wrong. Being confidently wrong is the state that does the damage in an exam, so those come first. Corrected now, confident mistakes are the ones most likely to be remembered right from here on.',
    '{outOf} sorudan {full} tanesi tamamen doğru, genel %{pct}. Emin olduğun {n} soru yanlıştı. Sınavda asıl zarar veren, emin olarak yanlış yapmaktır; bu yüzden önce onlar gelir. Şimdi düzeltilen emin yanlışlar, bundan sonra en iyi doğru hatırlanacak olanlardır.',
  ],
  [
    '{full} of {outOf} fully right, {pct}% overall. One you were sure about was wrong — that is the gap worth going back to first, because it is the kind that survives revision. Looked at now, a confident mistake is the one most likely to be remembered right from here on.',
    '{outOf} sorudan {full} tanesi tamamen doğru, genel %{pct}. Emin olduğun bir soru yanlıştı — önce dönülmesi gereken boşluk bu, çünkü tekrarla bile geçmeyen türden. Şimdi bakılırsa, emin olarak yapılan bir yanlış bundan sonra en iyi doğru hatırlanacak olandır.',
  ],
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
  ['{n} minutes without a break. {m} minutes away from the screen now keeps the next block sharp.', '{n} dakikadır mola vermedin. Şimdi ekrandan {m} dakika uzaklaşmak, bir sonraki bloğu keskin tutar.'],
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
  ['Week {n} of term', 'Dönemin {n}. haftası'],
  ['the catalogue plans “{title}”', 'katalogdaki plan: “{title}”'],
  ['your class notes reach week {n} (“{title}”)', 'ders notların {n}. haftaya ulaşıyor (“{title}”)'],
  ['so the class runs about {n} weeks behind the catalogue', 'yani ders katalogdan yaklaşık {n} hafta geride'],
  ["Your latest class notes are on week {n}'s topic, and the next class is in the same teaching week — it most likely continues it.", 'En son ders notların {n}. haftanın konusunda ve bir sonraki ders aynı öğretim haftasında — büyük olasılıkla onu sürdürür.'],
  ["Your latest class notes reached week {n}; at the class's own pace the next lecture moves on to week {m}.", 'En son ders notların {n}. haftaya ulaştı; dersin kendi hızıyla bir sonraki ders {m}. haftaya geçer.'],
  ["No class notes yet, so this is the catalogue's plan for the week of the next class (week {n}).", 'Henüz ders notu yok; bu, katalogun bir sonraki dersin haftası için planı ({n}. hafta).'],
  ['You take no notes in this course, so ATLAS follows the catalogue: this is its plan for the week of the next class (week {n}).', 'Bu derste not tutmuyorsun, bu yüzden ATLAS kataloğu izliyor: bu, bir sonraki dersin haftası için onun planı ({n}. hafta).'],
  ['Mastery {pct}% from 1 answer.', '1 cevaptan ustalık %{pct}.'],
  ['Mastery {pct}% from {n} answers.', '{n} cevaptan ustalık %{pct}.'],
  ['{missed} of your last {n} answers fell short.', 'Son {n} cevabının {missed} tanesi yetersiz kaldı.'],
  ['Remembering the definitions lags ({pct}%).', 'Tanımları hatırlamak geride (%{pct}).'],
  ['Understanding why it works lags ({pct}%).', 'Neden işe yaradığını anlamak geride (%{pct}).'],
  ['Applying it to a problem lags ({pct}%).', 'Bir probleme uygulamak geride (%{pct}).'],
  ['Solving unfamiliar problems lags ({pct}%).', 'Alışılmadık problemleri çözmek geride (%{pct}).'],
  ['Using it in a new setting lags ({pct}%).', 'Yeni bir durumda kullanmak geride (%{pct}).'],
  ['Keeping it over time lags ({pct}%).', 'Zaman içinde akılda tutmak geride (%{pct}).'],
  ['Not practised for {n} days — it fades.', '{n} gündür çalışılmadı — unutuluyor.'],
  ['You said you did not know: {list}.', 'Bilmediğini söylediğin: {list}.'],
  ['No gaps among the {n} topics taught so far.', 'Şimdiye kadar işlenen {n} konuda eksik yok.'],
  ['Biggest gap: {title}.', 'En büyük eksik: {title}.'],
  ['{n} taught topics have never been tested — a short test on each finds the real gaps.', 'İşlenen {n} konu hiç sınanmadı — her birinde kısa bir sınama gerçek eksikleri bulur.'],
  ['Watch: {channel}', 'İzle: {channel}'],
  ['In {exam}.', '{exam} sınavında.'],
  ['{n} courses need attention this week', 'Bu hafta {n} ders ilgi bekliyor'],
  ['You finished {done} of {days} daily missions.', '{days} günlük görevden {done} tanesini bitirdin.'],
  ['You answered {n} questions, {right} of them well.', '{n} soru yanıtladın, {right} tanesi iyiydi.'],
  ['{list} has topics taught but never tested.', '{list}: işlenmiş ama hiç sınanmamış konular var.'],
  ['{list} have topics taught but never tested.', '{list}: işlenmiş ama hiç sınanmamış konular var.'],
  ['Test yourself on {title} ({course}).', 'Kendini sına: {title} ({course}).'],
  ['Overall readiness {pct}% — risk {risk}.', 'Genel hazırlık %{pct} — risk: {risk}.'],
  ['Weakest dimension: {dim} at {pct}%.', 'En zayıf boyut: {dim}, %{pct}.'],
  ["Only {pct}% of the exam's topics have any evidence, so this figure is a sample, not a measurement — risk raised accordingly.", 'Sınav konularının yalnızca %{pct} kadarında kanıt var; bu rakam bir ölçüm değil, bir örneklem — risk buna göre yükseltildi.'],
  ['{n} of today’s journeys has nowhere to measure to — add coordinates to those rooms and the day will be costed properly.', 'Bugünün {n} yolculuğunun ölçülecek bir varış yeri yok — o dersliklere koordinat ekle, gün doğru hesaplansın.'],
  ['{n} trial(s) so far — not yet enough in any one context to say what works for you specifically. The threshold is {k}.', 'Şimdiye kadar {n} deneme — hiçbir bağlamda sende neyin işe yaradığını söylemeye henüz yetmiyor. Eşik {k}.'],
  ['{n} context(s) have enough trials to be worth acting on. The rest are still being explored.', '{n} bağlamda harekete geçmeye değecek kadar deneme var. Gerisi hâlâ araştırılıyor.'],
  ['The weights entered add up to {total}%, not 100% (1 paper has no weight) — what the rest must be cannot be worked out until they do.', 'Girilen ağırlıkların toplamı %100 değil, %{total} (1 sınavın ağırlığı yok) — gerisinin ne olması gerektiği, toplam tutana kadar hesaplanamaz.'],
  ['The weights entered add up to {total}%, not 100% ({n} papers have no weight) — what the rest must be cannot be worked out until they do.', 'Girilen ağırlıkların toplamı %100 değil, %{total} ({n} sınavın ağırlığı yok) — gerisinin ne olması gerektiği, toplam tutana kadar hesaplanamaz.'],
  ['The weights entered add up to {total}%, not 100% — what the rest must be cannot be worked out until they do.', 'Girilen ağırlıkların toplamı %100 değil, %{total} — gerisinin ne olması gerektiği, toplam tutana kadar hesaplanamaz.'],
  ['Academic week {n}; demonstrated progress is at week {m} — ahead of the syllabus.', 'Akademik hafta {n}; gösterilen ilerleme {m}. haftada — müfredatın önünde.'],
  ['Academic week {n}; demonstrated progress is at week {m} — on track.', 'Akademik hafta {n}; gösterilen ilerleme {m}. haftada — yolunda.'],
  ['Academic week {n}; demonstrated progress is at week {m} — slightly behind.', 'Akademik hafta {n}; gösterilen ilerleme {m}. haftada — biraz geride.'],
  ['Academic week {n}; demonstrated progress is at week {m} — behind.', 'Akademik hafta {n}; gösterilen ilerleme {m}. haftada — geride.'],
  ['Academic week {n}; demonstrated progress is at week {m} — critically behind.', 'Akademik hafta {n}; gösterilen ilerleme {m}. haftada — çok geride.'],
  ['Academic week {n}; demonstrated progress is at week {m} — not determinable.', 'Akademik hafta {n}; gösterilen ilerleme {m}. haftada — belirlenemiyor.'],
  ['{n} topics from past weeks below threshold.', 'Geçmiş haftalardan {n} konu eşiğin altında.'],
  ['Only {pct}% of expected topics have any evidence.', 'Beklenen konuların yalnızca %{pct} kadarında kanıt var.'],
  ['Term has not started yet (starts in {n} days).', 'Dönem henüz başlamadı ({n} gün sonra başlıyor).'],
  ['Fall {year}', 'Güz {year}'],
  ['Spring {year}', 'Bahar {year}'],
  ['ATLAS {v} is out', 'ATLAS {v} çıktı'],
  ['"{name}": this PDF cannot be cut into pages (it may be locked); share it whole instead', '“{name}”: bu PDF sayfalara bölünemiyor (kilitli olabilir); tamamını paylaş.'],
  ['"{name}": this PDF has {n} pages', '“{name}”: bu PDF {n} sayfa.'],
  ['"{name}" is not a kind of file that can be shared', '“{name}” paylaşılabilen bir dosya türü değil.'],
  ['only a PDF can be cut into pages — "{name}" is shared whole or not at all', 'Yalnızca PDF sayfalara bölünebilir; “{name}” ya tamamen paylaşılır ya hiç.'],
  ['"{name}" could not be read to take its hidden details out, so it is not shared', '“{name}” gizli bilgileri silinmek üzere okunamadı, bu yüzden paylaşılmadı.'],
  ['the note "{name}" is too long to share', '“{name}” notu paylaşmak için fazla uzun.'],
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
