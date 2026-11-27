/**
 * What the tour does and says, in order. Each entry may: start a section (`title`), go to a screen
 * (`nav`, or `menu` on the phone), click something by its text (`click`, with `opts`), press a key
 * (`key`, `mods`), type (`type`), scroll (`scroll` in pixels, or `scrollTo` a heading), and show a
 * caption (`say`, held long enough to read). Within one entry they happen in that order.
 *
 * Every name in quotes is the label ATLAS itself shows; the captions say how to use each screen.
 */

const SHOTS = [
  {
    card: {
      title: 'Kullanım turu — her ekran, ne işe yarar, nasıl kullanılır',
      lines: [
        'Videodaki her görüntü ATLAS’ın kendisinden, örnek verilerle kaydedildi.',
        'Sıra: masaüstü (My day → Learn → Courses & exams → Find & add → This computer), sonra telefon.',
        'Alttaki şerit açıklamadır; sarı halka tıklanan yeri gösterir.',
      ],
    },
    seconds: 7,
  },

  // --- My day -------------------------------------------------------------------------------------
  { title: 'Kenar menü', nav: 'Today', say: 'Soldaki menü beş gruptan oluşur: My day, Learn, Courses & exams, Find & add, This computer. Grubun başlığına tıklayınca açılır ya da kapanır; sayılar bekleyen işleri gösterir. En altta seviyen ve XP’n.' },
  { title: 'Today — günün ekranı', say: 'Today, ATLAS’ın açıldığı ekran. “Do this now” şu an yapılacak tek işi tek düğmeyle verir: önce zamanı gelen kartlar, sonra yarım kalan kontrol ya da okuma, sonra sınavı en yakın dersin öğrenilmemiş ilk haftası.' },
  { say: '“Then” sıradaki adımları listeler; birine tıklamak onu açar. Üstteki dört sayı: bugünün kartları, açık işin kaç saat tuttuğu, bugünün planı ve en yakın sınava kalan gün. Çalıştığın günlerde “Do this now”un sağında kaç gündür aralıksız çalıştığın yazar.' },
  { scrollTo: 'Today’s quests' },
  { say: 'Günlük görevler: her sabah gerçek durumuna göre 3–4 görev çıkar — zamanı gelen kartlar, sıradaki okuma ya da kontrol, ezberden bir sayfa, birkaç pratik sorusu. Elle işaretlenmez: işi yaptığın an kayıttan görülür ve XP gelir. Göreve tıklamak onu yapacağın yere götürür.' },
  { say: 'Hepsi bitince sandık açılır (+30 XP). Sağda boss: tarihi en yakın sınav. Canı, işlenmiş ama henüz öğrenilmemiş hafta sayısı; bir haftanın bütün konuları kontrolü geçince bir can gider. Altında kaç gündür aralıksız çalıştığın.' },
  { scrollTo: 'Your courses' },
  { say: '“Your courses”: her ders bir satır, işlenen her hafta bir kare. Yeşil: o haftanın bütün konuları kontrolü (%70) geçti. Sarı: başlandı. Gri: dokunulmadı. Kareye tıklamak o haftayı Study’de açar.' },
  { scrollTo: "Today's plan" },
  { say: '“Today’s plan”: günün görevleri. “Study” konuyu açar, “Test me” doğrudan kontrole götürür, kutu işaretler. “Rebuild plan” günü yeniden planlar. Beş kez ertelenen görev için “Plan it again” ya da “Drop it” sorulur.' },
  { scroll: 1400 },
  { say: 'Aşağıda yaklaşan sınavlar ve gelişimin (“Are you improving?”) durur. Tarihi girilmemiş sınav varsa sarı bantta “Enter dates” çıkar: tarih olmadan ATLAS o sınava göre tempo hesaplayamaz.' },

  { title: 'Arama — Ctrl+K', key: 'K', mods: ['control'], say: 'Ctrl+K (ya da /) her ekranda açılır. Bir ekranın adını ya da ne işe yaradığını yaz, Enter ile oraya git.' },
  { type: 'separable' },
  { js: 'true', wait: 3500 },
  { say: 'İki harften sonra konuları, notları, dosya adlarını, PDF sayfalarının içindeki yazıyı ve kartları arar. Sayfada bulunan bir sonuç, dosyayı tam o sayfada açar. ↑ ↓ seçer, Enter açar, Esc kapatır.' },
  { key: 'Escape' },

  { title: 'Day — günün akışı', nav: 'Day', say: 'Day: günün saat saat görünümü — dersler, yol ve çalışmanın nereye sığdığı. “Timetable & places” ders saatlerini, derslikleri ve evini girdiğin yer; ev adresi girilince yolculuk süreleri de hesaba katılır.' },
  { scroll: 900 },
  { say: '“Where the day went” günün gerçekte nasıl geçtiğini, “Where the study fits” çalışmanın dersler arasındaki boşluklara nasıl yerleştiğini gösterir.' },

  { title: 'Calendar — takvim', nav: 'Calendar', say: 'Calendar: haftalık takvim. Her dersin başlangıç ve bitiş saati, sınavlar ve kendi etkinliklerin. Boş bir yere tıklayınca ya da “+ Event” ile etkinlik eklenir; ders ve sınav buradan silinemez.' },
  { click: 'Day', opts: { scope: '.main button', exact: true }, say: '“Week” ve “Day” görünümü değiştirir, ‹ › haftalar arasında gezer, “Today” bugüne döner. “Open in its own window” takvimi ayrı bir pencerede açar.' },
  { click: 'Week', opts: { scope: '.main button', exact: true } },

  { title: 'Focus — çalışma oturumu', nav: 'Focus', say: 'Focus: bir çalışma oturumu. Önce oturumun neye ayrıldığını planlı görevlerden seçersin. Oturum, seçtiklerin bitince biter — bilerek sayaç yok.' },
  { scroll: 800 },
  { say: '“What are you staying off?” neyden uzak duracağını yazdırır. “How long things actually take you” işlerin sana gerçekte ne kadar sürdüğünü ölçer; planlar ve tahminler buna göre ayarlanır.' },

  // --- Learn ----------------------------------------------------------------------------------------
  { title: 'Study — okuma, yazma, kontrol', nav: 'Today' },
  { click: '', opts: { scope: '.then-step', wait: 4500 }, say: 'Study, bir konunun çalışıldığı yer: oku, hakkında yaz, sonra kontrol edil. Today’den ya da hafta karesinden açılır. Okuma hocanın notlarında o haftanın sayfalarıyla başlar; birden çok dosyaya yayılıyorsa parçalar sırayla üstte durur.' },
  { say: 'Üstte zorluk basamağı ve bu tür içerik için önerilen çalışma yolu yazar. Odak müziği buradan çalar.' },
  { scroll: 520 },
  { say: 'Okuyucu: ‹ › sayfa çevirir, yakınlaştırır, tam ekran yapar. Seçili yazıyı “Send selection” not defterine gönderir; “✂ Clip” bir bölgeyi keser; “＋ Card” seçimi ya da kesilen bölgeyi karta çevirir.' },
  { click: 'Ask', opts: { scope: '.main button', exact: true }, say: 'Ask: tutor, açık sayfaya dayanarak cevaplar. Denemediğin bir alıştırmayı sorarsan önce yöntemi ve ilk adımı yazar; tam çözüm “I have tried — show the full solution” düğmesinin arkasındadır.' },
  { click: 'Class notes', opts: { scope: '.main button', exact: true }, say: 'Class notes: o haftanın derste çekilen fotoğrafları. Pages & links: konuya bağlı sayfa ve bağlantılar.' },
  { click: 'Notes', opts: { scope: '.main button', exact: true }, say: 'Notes: okurken yazdığın not defteri. Okumayı bitirince “Done reading?” altındaki “Check me on this” seni yazılı sorularla kontrol eder; %70 ve üstü konuyu öğrenilmiş sayar, altı yeniden okumaya yönlendirir.' },

  { title: 'Cards — tekrar kartları', nav: 'Cards', say: 'Cards: Anki gibi aralıklı tekrar (FSRS). Decks ders ve konu bazında kaç kartın zamanı geldiğini gösterir. “The week ahead”: önümüzdeki 7 günün yükü, 30 günlük hatırlama oranı ve sürekli unutulan kartlar.' },
  { click: 'Review all', opts: { wait: 1500 }, say: 'Review: önce soruyu oku, cevabı aklında kur.' },
  { key: 'Space', wait: 900, say: 'Space cevabı açar; 1–4 puan verir: Again, Hard, Good, Easy. Her düğme kartın ne zaman döneceğini yazar. Yanlış tuşa bastıysan U ya da Ctrl+Z son puanı geri alır.' },
  { say: 'Kart yapmak: okuyucuda “＋ Card” (seçili yazı ya da kesilen bölge arka yüz olur), notta 🃏, burada “＋ New card”. Ön yüzü ATLAS önerir, Tab ile alırsın. Resmin bir kısmını kapatabilir, “[…] Hide selection” ile cümlede boşluk bırakabilirsin.' },
  { click: '← Decks', opts: { wait: 1200 } },
  { say: '“Made for you from your material”: ATLAS her konu için o haftanın hoca notu sayfalarını, ders fotoğraflarını ve notlarını okuyup kart yazar — tanımlar, koşullarıyla teoremler, formüller, yöntemler; alıştırmalardan değil. İki saatte bir kendisi çalışır, önce bu hafta; “Make this week’s” hemen yapar.' },
  { click: 'Browse', opts: { scope: '.main button', exact: true }, say: 'Browse: kartları kelimeyle bulur; ✎ düzenler, askıya alır, siler.' },

  { title: 'Practice — karışık set, boş sayfa, hatalar', nav: 'Practice', say: 'Practice. Mixed set: çalıştığın haftalardan sorular karışık ve konusu gizli gelir; önce hangi yöntemin gerektiğini sen bulursun. Önce açık hataların, sonra hiç denemediklerin. Ders satırındaki “Start” başlatır.' },
  { scrollTo: 'Blank page' },
  { say: 'Blank page: bir gün önce okuduğun bir konuyu notlar kapalı, ezberden yaz (“Write it”). Okuduğun sayfalarla karşılaştırılır: ✓ var, ~ eksik, ✗ yok; ayrıca yanlış yazdıkların düzeltmesiyle listelenir.' },
  { scrollTo: 'Mistakes' },
  { click: '', opts: { scope: '.mistake-head', wait: 900 }, say: 'Mistakes: puanının çoğunu kaybettiğin her cevap — ne yazdığın, notlayanın ne dediği, doğru cevap. Nedenini işaretle; “Write me a variant” aynı yöntemle yeni bir soru yazar. Aynı soru ya da benzeri sonradan %70 alınca hata kapanır.' },
  { scroll: 450 },

  { title: 'Notes — notlar', nav: 'Notes', say: 'Notes: kendi notların. Study’deki not defteriyle aynı editör. [[ yazınca başka notlara bağlantı önerir; bağlantılar notların grafiğinde görünür. “New note” yeni not açar.' },

  { title: 'Prepare — sonraki derse hazırlık', nav: 'Prepare', say: 'Prepare: her derste bir sonraki dersin muhtemel konusu — notlarından çıkan gerçek ders hızına göre — ve dersten önce ne okuyup bakıp izleyeceğin.' },
  { scroll: 900 },

  { title: 'Gym — antrenman', nav: 'Gym', say: 'Gym, Reflexes: türev, integral, limit gibi işlemleri saniyeler içinde tanıma alıştırması — sadece derslerinin ulaştığı yere kadar. “Start 10” on soruluk bir tur başlatır.' },
  { click: 'Fast comprehension', say: 'Fast comprehension: bir tanımı ya da teoremi kısa sürede okuyup anladığını gösteren hızlı sorular.' },
  { click: 'Stuck on a problem', say: 'Stuck on a problem: takıldığın soruyu yaz ya da fotoğrafını yükle; önce ipucu gelir, çözüm en son.' },

  { title: 'Coach — haftalık değerlendirme', nav: 'Coach', say: 'Coach: her pazar akşamı haftayı bu bilgisayardaki modelle değerlendirir — nasıl geçti, gelecek hafta en önemli üç şey, bugün yapılacak tek şey. “Write a new review” hemen yazdırır.' },
  { scrollTo: 'Ask your coach' },
  { say: '“Ask your coach” ile soru sorarsın. “Gaps”: işlenmiş ama henüz bilinmeyen konular, ders ders ve ne yapılması gerektiğiyle.' },

  { title: 'Knowledge map — bilgi ağı', nav: 'Knowledge map', say: 'Knowledge map, Obsidian’daki grafik gibi: her ders bir merkez, konular etrafında, notların bağlı oldukları yerde. Dolu nokta öğrenildi, yarı dolu başlandı, halka henüz değil. Sürükle, tekerlekle yakınlaştır, bir noktanın üstüne gel: komşuları yanar.' },
  { say: 'Bir noktaya tıklayınca sağda ne olduğu açılır — konuda Study ve Test me, notta notu aç. Üstte arama, ders seçimi ve ne gösterileceği; “Order of study” sekmesi önkoşul sırasını gösterir.' },

  // --- Courses & exams --------------------------------------------------------------------------------
  { title: 'Courses — dersler', nav: 'Courses', say: 'Courses: derslerin. Konular ATLAS’ın ölçtüğü birimlerdir; önkoşullar eksik bir konuyu onarmayı sağlar. Bir derse tıklayınca konuları, sınıf fotoğrafları ve önkoşulları açılır; “Add a course” yeni ders ekler.' },
  { click: 'MATH 101', opts: { scope: '.main button', wait: 1500 } },
  { scrollTo: 'Topics' },
  { say: 'Konular hafta hafta listelenir; ders notları, haftaları ve sınıf fotoğrafları da burada yönetilir.' },

  { title: 'Exams — notlar ve sınavlar', nav: 'Exams', say: 'Exams, en üstte Results: her sınavın ağırlığını (%) ve aldığın notu gir. ATLAS kalan sınavlardan ortalama kaç alman gerektiğini 50, 60, 70, 80 ve 90 için hesaplar; ağırlıklar %100’ü bulmalı.' },
  { scrollTo: 'Assessments' },
  { say: 'Assessments: sınavlar ve tarihleri; tarih kutusundan girilir, belgeden okunan tarih “Confirm date” ile onaylanır. “Add an assessment” yeni sınav ekler.' },
  { scrollTo: 'Sit a paper' },
  { say: 'Sit a paper: gerçek ağırlık, zorluk ve süreyle deneme sınavı. Hardcore modda verilen cevap değiştirilemez. Teslim ederken kaç beklediğin sorulur ve aldığın notla yan yana gösterilir.' },
  { scrollTo: 'Readiness' },
  { say: 'Past and practice questions: çıkmış ve uygulama soruları. Papers sat: çözdüğün kağıtlar. Readiness ve Weakest topics: seçili sınava hazırlığın ve en zayıf konuların.' },

  { title: 'Possible exam — olası sınav', nav: 'Possible exam', say: 'Possible exam: hocanın çıkmış ve pratik sorularından ve notlarından bir sonraki sınavın muhtemel hâlini tahmin eder (“Predict”). Tahmin edilen kağıt süreli çözülebilir.' },
  { scroll: 900 },
  { say: '“From the book, in the lecturer’s style”: kitaptaki alıştırmalar hocanın tarzına göre sıralanır. “What the sources say”: yüklediğin belgelerden çıkan sınav bilgileri — kapsam, biçim, ağırlıklar.' },

  { title: 'Progress — ilerleme', nav: 'Progress', say: 'Progress: seviye ve kazanımlar. Hepsi işe yarayan çalışmadan gelir, uygulamada geçen süreden değil. “What works for you” sana en çok yarayan çalışma yolunu gösterir.' },
  { scroll: 800 },

  // --- Find & add -----------------------------------------------------------------------------------------
  { title: 'Library — dosyalar', nav: 'Library', say: 'Library: bütün dosyalar tek yerde. Kutuya PDF, Word, fotoğraf ya da zip bırak; dersini ve türünü (hoca notu, kitap, çıkmış sınav, kendi notun) sen seç ya da ATLAS bulsun. Aynı dosya iki kez alınmaz.' },
  { scroll: 700 },
  { say: 'Dosyalar derse göre listelenir; tür ve ders yerinde değiştirilir. “Open” dosyayı okuyucuda açar: Ctrl+F arama, kaldığın sayfadan devam, kesip karta çevirme.' },
  { click: 'From a link or a programme', say: '“From a link or a programme”: bir bağlantıdan ya da ders programından içerik eklemek.' },
  { click: 'Reading & disagreements', say: '“Reading & disagreements”: bir derse aktarılan belgelerin nasıl okunduğu ve kaynaklar arasındaki çelişkiler.' },

  { title: 'Discover — keşfet', nav: 'Discover', say: 'Discover, My courses: üniversitenin kataloğundan programın ve dönem derslerin.' },
  { click: 'Readings', say: 'Readings: derslerine uygun okumalar, her birinin neden önerildiğiyle. “Keep” saklar, “Not this” bir daha önermez.' },
  { click: 'Lessons', say: 'Lessons: her haftanın konusu için ders videoları; favori öğretmenlerin önce gelir. İzledikten sonra “Got it / Partly / Not”.' },
  { click: 'Edutainment', say: 'Edutainment: konularınla ilgili, keyifle izlenecek matematik videoları.' },
  { click: 'Free courses', say: 'Free courses: açık üniversite dersleri.' },
  { click: 'Campus', say: 'Campus: üniversitenden duyurular ve etkinlikler.' },
  { click: 'Puzzles', say: 'Puzzles: matematiğe dayanan bulmacalar (AtCoder, Stack Exchange); cevabını kontrol ettirir, ipucu alırsın.' },

  // --- This computer ----------------------------------------------------------------------------------------
  { title: 'Inbox — bildirimler', nav: 'Inbox', say: 'Inbox: ATLAS’ın sormadan söylediği her şey — sınav yaklaşıyor, bir dosya okunamadı, bir tarih eksik. “Quiet hours” sessiz saatler, “Remind me before” ne kadar önceden hatırlatılacağı.' },

  { title: 'Phone — telefonu eşlemek', nav: 'Phone', say: 'Phone: “Show a pairing code”a bas, telefonda Desk ekranına buradaki adresi ve kodu yaz. Bir kez yapılır; sonra telefon evdeyken bilgisayarı kendisi bulur, aradaki her şey şifreli gider.' },

  { title: 'Data safety — verin', nav: 'Data safety', say: 'Data safety: verinin nerede durduğu, yedekler ve dışa aktarma, klasör silinirse geri getirme, yapay zekâ modelleri ve son kararlar.' },
  { scroll: 900 },

  // --- the phone --------------------------------------------------------------------------------------------
  { phoneStart: true },
  { title: 'Telefon — Now', say: 'Telefon uygulaması (ATLAS-phone.apk). Now, “Do this now” ile açılır: zamanı gelen kartlar ve sıradaki adımlar — masa başı işi olanlar öyle yazılır — ve kaç gündür çalıştığın.' },
  { scroll: 420 },
  { say: 'Hemen altında günün görevleri ve boss — masaüstündekiyle aynı. Kart görevi telefonda da yapılır; okuma görevi masa başı işi olarak yazılır.' },
  { scroll: 520 },
  { say: '“Your courses”: masaüstündeki hafta kareleri, açık saat ve sınava kalan gün. Altında alarm, yolculuk ve günün planı. Telefon evden uzaktayken son duyduğunu gösterir ve ne kadar eski olduğunu yazar.' },
  { click: '☰', opts: { scope: '.menu-fab', wait: 600 }, say: 'Bütün ekranlar sağ alttaki ☰ menüsünde.' },
  { click: 'Cards', opts: { scope: '.menu-item', wait: 1500 }, title: 'Telefon — Cards', say: 'Cards: önümüzdeki üç günün kartları resimleriyle telefona iner ve internetsiz tekrar edilir; cevaplar eve dönünce bilgisayara gider. Karta dokununca cevap açılır.' },
  { click: '', opts: { scope: '.flash-card', wait: 700, optional: true }, say: 'Puan dört düğmeyle verilir. “↶ Undo” son cevabı geri alır; “＋ Add a card” fotoğraf ya da yazıyla kart ekler.' },
  { title: 'Telefon — Practice', menu: 'Practice', say: 'Practice üç sekme, üçü de internetsiz: Mistakes, On paper, Blank page.' },
  { click: '', opts: { scope: '.mistake-prompt', wait: 700, optional: true }, say: 'Mistakes: hataya dokun, nedenini işaretle. Bir günden eski hatada “Try it again on paper”: kağıtta çöz, sonra cevabı aç ve kendini Wrong / Partly / Right diye puanla.' },
  { click: 'On paper', say: 'On paper: ders başına karışık set. Her soruyu kağıtta çöz, cevabı aç, kendin puanla.' },
  { click: 'Blank page', say: 'Blank page: dinlenmiş bir konuyu ezberden yaz; eve dönünce sayfalarla karşılaştırılır, sonuç burada görünür.' },
  { title: 'Telefon — Results', menu: 'Results', say: 'Results: not açıklandığı an buraya gir. Kalan sınavlardan kaç gerektiğini bilgisayar eve dönünce yeniden hesaplar.' },
  { title: 'Telefon — Calendar', menu: 'Calendar', say: 'Calendar: masaüstündeki gibi saat ızgarası — dersler, sınavlar, kendi etkinliklerin; kırmızı çizgi şu an. Week / Day değiştirir; bir bloğa dokununca ayrıntısı açılır, gün görünümünde boş saate dokununca oraya etkinlik eklenir.' },
  { title: 'Telefon — Courses', menu: 'Courses', say: 'Courses: her dersin durumu, sonraki dersi, sonraki sınavı ve en zayıf konuların.' },
  { title: 'Telefon — Coach', menu: 'Coach', say: 'Coach: haftanın değerlendirmesi ve en büyük eksikler telefonda kalır.' },
  { title: 'Telefon — Gym', menu: 'Gym', say: 'Gym: Reflexes her yerde, internetsiz çalışır; sonuçlar eve dönünce kontrol edilir.' },
  { title: 'Telefon — Discover', menu: 'Discover', say: 'Discover: masaüstündeki akışlar; evden uzaktayken telefon kendisi de arar.' },
  { title: 'Telefon — Search', menu: 'Search', say: 'Search: masaüstündeki Ctrl+K araması; bilgisayara ulaşabildiğinde (evde) çalışır.' },
  { title: 'Telefon — Snap', menu: 'Snap', say: 'Snap: tahtanın fotoğrafını çek. Dersten hemen sonra çekilen fotoğrafın saati hangi ders olduğunu söyler; fotoğraf masaüstündeki yığına gider.' },
  { title: 'Telefon — Trip', menu: 'Trip', say: 'Trip: gerçekten yaptığın yolculuğu kaydet; bir sonraki tahmini o düzeltir.' },
  { title: 'Telefon — Notes', menu: 'Notes', say: 'Notes: notların, internetsiz okunur; evdeyken “＋ New note” ile yeni not yazar, bir notta “✎ Edit” ile düzenlersin.' },
  { title: 'Telefon — Study', menu: 'Study', say: 'Study: bir konu seç; tutor’a sor ve “Check me on this” ile yazılı sorularla sınan — masaüstündekiyle aynı notlama.' },
  { title: 'Telefon — Exams', menu: 'Exams', say: 'Exams: yaklaşan sınavlar üstte; tarihi olmayana dokunup tarihini gir, “How ready am I?” hazırlığını söyler.' },
  { title: 'Telefon — Possible exam', menu: 'Possible exam', say: 'Possible exam: tahmin edilen kağıtlar; soruları kağıtta çöz, cevapları sonra aç.' },
  { title: 'Telefon — Progress', menu: 'Progress', say: 'Progress: seviyen, XP’n, kazandıkların ve yakın olanlar.' },
  { title: 'Telefon — Knowledge map', menu: 'Knowledge map', say: 'Knowledge map: masaüstündeki ağ, parmakla sürüklenir ve iki parmakla yakınlaşır; bir konuya dokunup Study’ye geçersin.' },
  { title: 'Telefon — Prepare', menu: 'Prepare', say: 'Prepare: her dersin bir sonraki dersi ve öncesinde bakılacaklar.' },
  { title: 'Telefon — Inbox', menu: 'Inbox', say: 'Inbox: ATLAS’ın söyledikleri; okundu işaretlenir.' },
  { title: 'Telefon — Desk', menu: 'Desk', say: 'Desk: eşleme, alarm izni ve akşam hatırlatması. Telefondaki uygulamada bir de “At home, by itself” kartı var: uygulama kapalıyken bile telefon ev Wi-Fi’ına bağlanınca (ve 15 dakikada bir) bilgisayarı arar, yaptıklarını gönderir, günün planını alır. Bilgisayardaki ATLAS da gelen veriyle kendini yeniler ve ne geldiğini söyler.', hold: 11 },
  { scroll: 500, pause: 1.5 },

  {
    card: {
      title: 'Hepsi bu',
      lines: [
        'Ayrıntılar Türkçe kılavuzda: her ekran, her düğme.',
        'Başlamak için: Today → “Do this now”.',
      ],
    },
    seconds: 6,
  },
];

module.exports = { SHOTS };
