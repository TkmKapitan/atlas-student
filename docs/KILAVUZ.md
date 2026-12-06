# ATLAS kullanım kılavuzu

ATLAS, dönemini bilen, günü planlayan ve öğrenmene yardım eden bir çalışma sistemi. Her şey kendi
bilgisayarında durur; hesap ya da ATLAS sunucusu yoktur. Bu kılavuz kurulumdan günlük kullanıma,
telefondan yedeklere kadar her şeyi kısaca anlatır. [English](GUIDE.md)

## 1. Kurulum

1. Bilgisayarına uygun ATLAS'ı [Releases](https://github.com/TkmKapitan/atlas-student/releases)
   sayfasından indir. Her dosyayı oradaki `SHA256SUMS.txt` ile denetleyebilirsin.

   - **Windows:** **ATLAS-Setup**'ı çalıştır. (Zip sürümü kurulumsuz çalışır; onu kendi kullanıcı
     klasörüne, örneğin Belgeler'e aç — herkesin değiştirebildiği bir klasöre değil.) Windows
     "Windows bilgisayarınızı korudu" (SmartScreen) derse **Ek bilgi → Yine de çalıştır**'a bas: ATLAS
     ücretli bir kod imzalama sertifikasıyla imzalanmadığı için bu uyarı çıkar.
   - **Mac** (macOS 13.5 ve sonrası): Mac'ine uygun `.dmg`'yi aç — Apple çipli (M1 ve sonrası) için
     `arm64`, Intel için `x64` (hangisi olduğunu Apple menüsü → Bu Mac Hakkında söyler) — ve ATLAS'ı
     **Uygulamalar** klasörüne sürükle. Oradan aç. ATLAS Apple onayından (notarization) geçmediği için
     macOS ilk seferde açılamayacağını söyler: **Bitti**'ye bas, **Sistem Ayarları → Gizlilik ve
     Güvenlik**'e gir, aşağı kaydır, ATLAS'ın yanındaki **Yine de Aç**'a bas ve onayla. (macOS 13 ve
     14'te ATLAS'a sağ tıklayıp **Aç → Aç** demek de olur.)
   - **Linux** (Ubuntu, Debian, Mint ve Debian tabanlı diğerleri): `.deb`'i
     `sudo apt install ./ATLAS-<sürüm>-linux-amd64.deb` ile kur, sonra ATLAS'ı uygulamalarından aç.
   - **Arch Linux** (ve Manjaro, EndeavourOS): ATLAS deposunu bir kez ekle; ondan sonra
     `sudo pacman -Syu` ATLAS'ı sisteminin geri kalanıyla birlikte günceller.

     ```bash
     curl -fsSLO https://github.com/TkmKapitan/atlas-student/releases/download/arch/atlas.asc
     sudo pacman-key --add atlas.asc
     sudo pacman-key --lsign-key C54814BFDE4E9E81FC5C9549193B8C054EFC00BB
     printf '\n[atlas]\nServer = https://github.com/TkmKapitan/atlas-student/releases/download/arch\n' | sudo tee -a /etc/pacman.conf
     sudo pacman -Syu atlas
     ```

     Üçüncü satır yalnızca bu parmak izine sahip anahtara, yalnızca paketler için güvenir: buradakiyle
     karşılaştır. Her paket ve depo dizini bununla imzalıdır; pacman imzasız olanı reddeder.
     (İndirilmiş bir `.pacman` da `sudo pacman -U ./ATLAS-<sürüm>-linux-x64.pacman` ile kurulur,
     ama o zaman kendiliğinden güncellenmez.)
2. İlk açılışta **kurulum sihirbazı** dört adımda biter:
   - **Dil** — Türkçe ya da English. Sonra **Ayarlar → Genel**'den her zaman değiştirebilirsin; gece
     ya da gündüz görünümü de oradan (sen değiştirmedikçe gece).
   - **Bölümün** — üniversiteni ve programını seç. Dönem tarihleri akademik takvimden okunur ve sen
     onaylayana kadar "henüz kontrol edilmedi" olarak gösterilir.
   - **Derslerin** — bu dönem aldığın dersleri işaretle. Alttan ya da üstten aldıkların için
     "Diğer yarıyıllar"ı aç; listede olmayanı adıyla ya da koduyla ekleyebilirsin.
   - **Yapay zekân** — bir model bağla ya da onsuz devam et (aşağıda 6. bölüm).
3. Başka bir bilgisayardan geliyorsan ilk ekrandaki **"Başka bir bilgisayardan mı geliyorsun?
   Çalışmanı getir"** bağlantısıyla yedeğini geri yükle (9. bölüm).

## 2. Her gün: Bugün

**Bugün** ekranı açılınca ilk gördüğün yerdir:

- **Şimdi bunu yap** — sıradaki tek adım (kart tekrarı, bir haftaya başlama, yarım kalan okuma)
  ve ardından gelenler.
- **Bugünün görevleri** — gün için küçük hedefler; her biri XP kazandırır.
- **Kendinle yarış** — bu hafta hafızadan doğru verdiğin cevaplar; geçen haftanın aynı anındaki
  sana, rekor haftana ve olağan haftana karşı. Yalnızca gösterdiğin sayılır, dakikalar asla;
  başka öğrencilerle sıralama yok, kaydın bilgisayarından çıkmaz.
- **Bu hafta nasıl çalıştın** — okumaya giden dakikalar ile hatırlamaya (kontrol, soru, kart)
  giden dakikalar. En iyi işleyenler kendini test etmek ve arayla tekrar; en az işleyenler tekrar
  okumak ve altını çizmek. Hedef: zamanın yarıdan fazlası hatırlamaya.
- **Derslerin** — her dersin haftaları renkli kutular olarak: öğrenildi, başlandı, henüz değil.
- **Sınavlar**, **en zayıf konular** ve **gelişim** — neyin yaklaştığı ve nerede eksik olduğun.

**Gün** ekranı ders programını, yol süresini ve ne zaman çıkman gerektiğini; **Takvim** haftayı
gösterir. Boş bir yere tıklayarak etkinlik ya da boş gün ekleyebilirsin.

## 3. Çalışmak

- **Çalış** — bir konuyu açınca okunacak sayfalar (hocanın notları, kitap, kendi notların) yan
  yana gelir. Okuduktan sonra **kontrol** kısa bir sınamadır; geçince konu "öğrenildi" olur.
- **Kartlar** — aralıklı tekrar. Boşluk kartı çevirir, 1–4 ne kadar hatırladığını puanlar. Okurken
  bir cümleyi seçip ya da sayfadan bir parçayı kırparak kart yapabilirsin; ATLAS notlarından
  kendisi de kart çıkarır.
- **Öğreterek öğren** — Feynman tekniği: konuyu hiç bilmeyen bir çocuğa anlatır gibi yaz. Yapay
  zekâ bir çocuk gibi sade sorular sorar, bir öğretmen gibi takıldığın ve yeniden okuman gereken
  yerleri gösterir; sonra daha sade, günlük hayattan bir benzetmeyle yeniden anlatırsın.
- **Alıştırma** — dersin sınavlarına benzeyen sorular ve kaybettiğin puanların tekrarı.
- **Oyna** — kısa etkileşimli dersler (Patikalar), hızlı hatırlama (Lokmalar) ve refleks
  alıştırmaları (Antrenman). Bir ders bir hikâyeyle açılır, anlatmadan önce tahmin etmeni ister
  (not yok), fikri gündelik bir benzetmeyle gözünde canlandırır ve kart olarak saklayabileceğin bir
  hafıza kancasıyla biter. Eski derslerde **Hikâyeyle yeniden yaz** düğmesi vardır.
- **Bir kontrolü geçemeyince** — sonuç bir not olarak değil, bir harita olarak gösterilir: neyi
  yeniden okuyacağın ve önce kalıp sonra geçtiğin konular. **Sınavlar** ekranında, tarihli bir
  sınavdan önceki hafta kendiliğinden açılan bir sınav korkusu kartı vardır: hızlanan kalbi hazırlık
  diye okumak, endişeleri on dakika yazmak (asla kaydedilmez) ve kendi kaydın.
- **Hazırlan** — bir sonraki derste büyük olasılıkla ne işleneceği ve önceden bakılacaklar.
- **Koç** — haftanın değerlendirmesi ve en büyük eksikler.
- **Odak** — oturumun ne için olduğunu seç. Zaman bekçisi varsayılan olarak sessizdir; **Görünür
  sayaç** seçilirse Pomodoro blokları (25 + 5 ya da 50 + 10) ve kutu (oturumun senin hızına göre
  planı) Parkinson yasasına karşı geri sayar. Sayaç yalnızca zamanını kontrol altında tutar:
  başarın asla harcadığın zamanla değil, her zaman gösterdiğin başarıyla ölçülür. Kâğıtta
  çalışıyorsan her soruyu bitirince üstteki ✓ ½ ✗ ile işaretle: anında karşılık verir ve haftana
  sayılır.
- **Sesler** — doğru cevapta, biten ders ya da kontrolde, kâğıtta işaretlenen soruda, kaldırılan
  kartta ve mola bitince kısa, kısık bir ses; yanlış cevapta asla. **Ayarlar → Görünüm ve dil**'den
  (ya da zaman şeridindeki 🔊 ile) kapatılır. Telefonda başta kapalı.
- **Sınavlar** ve **Olası sınav** — sınav tarihleri ve ağırlıkları, hazırlık durumu ve dersin
  çıkmış sorularına göre kurulan bir deneme sınavı.

Yapay zekânın ürettiği her şeyin yanında "yanılabilir" notu vardır: önce kendi kaynakların gelir.

## 4. Belge ve fotoğraf eklemek

Ders notlarını, kitapları, slaytları ve tahta fotoğraflarını **Kitaplık** ya da **Dersler**
ekranından ekle. ATLAS hangi derse ve haftaya ait olduklarını okur; içinde sınav tarihi geçerse
takvime ekler ama sen onaylayana kadar onaysız bırakır. Taranmış sayfalar yerel bir görme modeliyle
yazıya dökülür.

**Kitaplık → Takip** neler eklediğini gösterir: bütün dersler bir arada (her tür için bir sütun —
hoca notları, kitap, çıkmış sınavlar, kendi notların, ders fotoğrafları — eksikler işaretli; her
dosya türü için bir sütun — PDF, fotoğraf, Word, sunum, metin, web sayfası, not uygulaması; ve
ulaşılan haftaların kaçında fotoğraf ya da not olduğu) ya da tek bir ders: haftaları kutucuk olarak
(dolu, ulaşılmış ama boş, henüz gelmedi) ve dosyaları, ne olduğuna ve dosya türüne göre süzülmüş.

**Tablette alınan notlar** (GoodNotes, Notability, Samsung Notes, OneNote…): PDF ya da resim olarak
dışa aktarıp **Kitaplık**'ta ekle ("Tablette alınmış not"u seç); ATLAS uygulaması kurulu bir Android
tablette not uygulamasında **Paylaş → PDF → ATLAS** de. Bir not uygulamasının yaptığı PDF kendiliğinden
tanınır; her sayfa arka planda resminden okunur, el yazısı dahil (bunun için resim okuyabilen bir
model gerekir). Uygulamaların kendi defter dosyaları (.goodnotes, .note, .sdocx, .one) okunamaz;
ATLAS uygulamanın PDF'e aktarma düğmesinin nerede olduğunu söyler.

## 5. Telefon

1. Telefona **ATLAS-phone.apk** dosyasını kur.
2. Bilgisayarda **Telefon** ekranını aç ve **Eşleştirme kodu göster**'e bas; bir adres ve kod görünür.
3. Telefonda menüden **Masa**'yı aç, adresi ve kodu gir. Telefon ve bilgisayar aynı Wi-Fi'da olmalı.
4. Telefon sorduğunda **bildirimlere izin ver**. Android, izin verene kadar hiçbir bildirim göstermez.

**Güncellemeler.** Telefon günde bir kez GitHub'a yeni bir ATLAS çıkıp çıkmadığını sorar
(**Ayarlar → Uygulama sürümü**'nden kapatılır). Çıktıysa **Şimdi** ekranında ve Ayarlar'da
**Güncelle** görünür: sürümün telefon uygulamasını indirir, sürümün listelediği parmak iziyle
eşleştiğini ve ATLAS'ın yayın anahtarını taşıdığını denetler, sonra Android'in kurulum ekranını açar;
verilerin yerinde kalır. İlk seferde Android, ATLAS'ın uygulama yüklemesine izin vermeni ister — izin
verip geri dön. 0.1.6 ya da daha eskisinden geçerken yeni APK'yı bir kez elle kur; sonrasında düğme
halleder.

**Bildirimler.** Telefon, uygulama kapalıyken ve evden uzaktayken de kendisi çalar: dersler ve
sınavlar (iki taraftaki **Ayarlar**'dan açılır: her dersten önce, her sınavdan bir gün ve bir saat
önce), akşam çalışma hatırlatması, yolculuk alarmları ve bilgisayarın söyleyecek yeni bir şeyi olursa
o. Her eve gelişinde sonraki bir buçuk günün hatırlatmalarını alır.

Bağlantı uçtan uca şifrelidir. Telefonda günün planı, kartlar, okuma, alıştırma, takvim ve
yolculuk kaydı vardır. Birkaç günlüğüne uzaklaşacaksan evdeyken **Seyahat paketi**'ne dokun: bütün
ders PDF'leri, seyahat boyunca yetecek kartlar ve alıştırmalar telefona alınır; bilgisayarsız
çalışırsın, cevapların eve dönünce masaya gider.

**Kendi başına.** Bir bulut AI anahtarın varsa (OpenRouter, NVIDIA ya da https ile çalışan herhangi
bir API) telefon evden uzaktayken yapay zekâyı kendisi kullanabilir. Bilgisayarda **Yapay zekâ**
ekranını aç ve **Telefon kendi başına** altındaki anahtarı işaretle; telefon bir sonraki eve
gelişinde anahtarı ve bir çalışma paketini alır (sınıfın geldiği konular ve kaynakları, hoca adları
çıkarılmış). Sonra telefondaki **Kendi başına** ekranı bir konu hakkında soruna cevap verir, konuyu
sana anlattırıp dinler ve kısa bir kontrol yazıp değerlendirir. Telefon eve dönünce kontrolleri
masada yapılmış gibi sayılır, AI harcaması da aynı aylık sınıra eklenir. İşareti kaldırırsan telefon
eve geldiğinde anahtarı unutur.

## 6. Yapay zekâ

ATLAS en iyi kendi bilgisayarında çalışan bir modelle çalışır: [Ollama](https://ollama.com)'yı kur,
bir model indir; ATLAS onu kendisi bulur. Bulut için **Yapay zekâ** ekranında **NVIDIA** ya da
**OpenRouter** düğmesine bas; ekran ücretsiz anahtarın nasıl alınacağını adım adım gösterir.

- Anahtarın bilgisayarında şifreli saklanır ve bir daha gösterilmez.
- **Aylık harcama sınırı** 0 TL ile başlar: bu durumda yalnızca ücretsiz modeller kullanılır ve hiç
  ücret çıkmaz. Sınırı yükseltirsen ücretli modeller açılır; her istek gönderilmeden fiyatlanır ve
  ayın sınırını aşacak istek gönderilmez.
- Buluta adın, ders programın ya da çalışma geçmişin hiçbir zaman gönderilmez; yalnızca ders içeriği.
- Yapay zekâ olmadan da devam edebilirsin; bazı özellikler o zaman kuralla çalışır ya da kapalı kalır.

## 7. Verilerin

**Veri güvenliği** ekranında:

- Veri klasörün **şifrelidir**; anahtarı bu bilgisayardaki hesabın için saklanır (Windows'ta, Mac'in
  Anahtar Zinciri'nde ya da Linux anahtarlığında — ekran hangisi olduğunu yazar).
- Bir **kurtarma parolası** belirle. Verileri başka bir bilgisayara ya da kullanıcı hesabına
  taşıdığında klasör bu parolayla açılır (ATLAS açılışta sorar).
- **Bu bilgisayarın dışında bir kopya** — OneDrive, Google Drive ya da bir USB bellekte bir klasör ve
  bir yedek parolası seç. ATLAS oraya hemen, sonra her hafta şifreli bir kopya koyar ve en yeni üçünü
  saklar. Hiç kopya yoksa ya da bir aydır alınmadıysa gelen kutun hatırlatır.
- **Güncellemeler** — haftada bir yeni ATLAS çıkıp çıkmadığına bakılır (kapatılabilir). Yeni sürüm
  varsa indirme bağlantısı burada görünür; yeni Setup'ı bunun üzerine kurarsın, verilerin yerinde kalır.

## 8. Sorun çözme

- **"ATLAS çekirdeği çalışmıyor"** — biraz bekleyip yeniden dene. Sürerse 4317 portunu başka bir
  program ya da ATLAS'ın ikinci bir kopyası kullanıyor olabilir.
- **"Bu veri klasörü başka bir bilgisayara kilitli"** — kurtarma parolanı yaz. Kurtarma parolası
  belirlemediysen klasörü yalnızca oluşturulduğu bilgisayar açabilir; yedekten geri yükle.
- **Veri açılamıyor** — ATLAS en yeni yedeği geri yüklemeyi önerir; geri yükleme önce mevcut
  veritabanının bir kopyasını saklar.

## 9. Yeni bir bilgisayara geçmek

1. Yeni bilgisayara ATLAS'ı kur.
2. Kurulum sihirbazının ilk ekranında **"Başka bir bilgisayardan mı geliyorsun? Çalışmanı getir"**i aç.
3. Yedek klasöründeki (`ATLAS Backups`) en yeni `atlas-….atlasbundle` dosyasını seç ve yedek parolanı yaz.

## 10. Bilgisayarların arasında eşitleme

Hangi bilgisayarında çalışırsan çalış, diğerleri geride kalmaz: Windows, Mac ve Linux her
karışımda; iki ayrı bilgisayar ya da Windows veya Linux ile açılan tek bir bilgisayar. İlkinde
**Veri → Diğer bilgisayarların** bölümünü aç:

1. **Eşitleme parolası.** **Benim için oluştur**'a bas (ya da en az 12 karakterlik kendi parolanı
   yaz) ve bir yere yaz. Bütün bilgisayarların aynı parolayı kullanır; taşınan her şeyi mühürler ve o
   olmadan hiçbir şey okunamaz — ne klasör, ne GitHub, ne de ağdaki biri.
2. **Nasıl buluşsunlar** — bir ya da birkaçı:
   - **Doğrudan, aynı ağ üzerinden.** Evde aynı Wi-Fi'dayken bilgisayarlar birbirini bulur ve
     değişenleri arada hiçbir şey olmadan takas eder. İlk seferde Windows (ya da Mac) ATLAS'ın ağı
     kullanıp kullanamayacağını sorar: **özel** ağlarda izin ver. Birbirlerini bulamazlarsa (bazı
     modemler cihazları ayırır), anahtarın altında görünen diğer bilgisayarın adresini yaz.
   - **Ortak bir klasör** — OneDrive, Dropbox ya da Google Drive, USB bellek, ağ paylaşımı. ATLAS
     seçtiğin klasörün içinde kendi klasörünü (`ATLAS-sync`) açar. Oraya yalnızca mühürlü dosyalar gider.
   - **Özel bir GitHub deposu.** Boş, **özel** bir depo oluştur ve adresini yapıştır
     (`https://github.com/sen/atlas-sync.git`). Git kurulu olmalı ve bir kez GitHub'a giriş yapmış
     olmalı (GitHub Desktop ya da Git Credential Manager bunu yapar). Adrese asla token yazma.
3. Diğer bilgisayarda kurulum sihirbazının ilk ekranında **"ATLAS'ı başka bir bilgisayarda zaten
   kullanıyor musun? Ona katıl"** bölümünü aç (zaten kuruluysa Veri → Diğer bilgisayarların), aynı
   parolayı ve aynı yolu gir, **Katıl**'a bas. Çalışman gelir. **Sıfırdan açılan** bir ATLAS'tan katıl:
   önce kendi dönemini kuran bir bilgisayarda ikisi birden olur, her şeyden iki tane (ATLAS ondan önce sorar).

Klasör ve ağ her dakika, depo her 10 dakikada bir kontrol edilir; ATLAS kapanırken son değişiklikler
gönderilir. **Şimdi eşitle** bunu hemen yapar. İki bilgisayar aynı şeyi değiştirdiyse yeni olan
kazanır, diğeri saklanır (ekran bunları sayar).

**Veri klasörünü kopyaladın mı?** Bu da olur: kopya başka bir bilgisayarda olduğunu fark eder ve
kendine ayrı bir kimlik alır; ikisi birbirinin üzerine yazmaz.

### Tek bilgisayar, iki sistem (dual boot)

ATLAS için iki sistem iki ayrı bilgisayardır; her birinin kendi veri klasörü vardır. Onları **ikisinin
de açabildiği bir bölümdeki ortak klasörle** buluştur — en kolayı exFAT (Windows, Linux ve Mac'in
hepsi okuyup yazar). Ya da bulut klasörü veya depo kullan; bunlar ortak bölüm olmadan da çalışır.

- **Windows Hızlı Başlatma** Windows bölümünü kilitli bırakır ve Linux onu salt okunur açar: ATLAS
  klasöre yazamadığını söyler. Hızlı Başlatma'yı kapat (Denetim Masası → Güç Seçenekleri → "Güç
  düğmelerinin yapacağını seçin") ya da klasörü exFAT bir bölümde tut.
- **Saat.** Windows donanım saatini yerel saatte, Linux UTC'de tutar; geçişten sonra saat, ağ
  düzeltene kadar saatlerce kayık olabilir — ve hangi değişikliğin yeni olduğuna saat karar verir.
  İkisini uzlaştır: Linux'ta `timedatectl set-local-rtc 1`, ya da Windows'ta `RealTimeIsUniversal`.
  İkisi de sisteminin ayarıdır; ATLAS bunu değiştirmez.
- Diğer sisteme geçmek için yeniden başlatmadan önce bir dakika bekle ya da **Şimdi eşitle**'ye bas.

### Oturum açınca başlat

**Ayarlar → Oturum açtığında** ATLAS'ı kendiliğinden başlatır — arka planda ya da penceresiyle —
Windows, Mac ve Linux'ta. Eşitleme, telefon ve haftalık kopya yalnızca ATLAS çalışırken olur.
Linux'ta masaüstünün otomatik başlatmasını kullanır (GNOME, KDE, Xfce, Cinnamon…); i3, Sway ya da
Hyprland gibi yalın bir pencere yöneticisi onu okumaz — `atlas --background`'ı onun ayarından başlat.

## Gizlilik

ATLAS'ın bağlandığı her yer, ne için ve ne zaman bağlandığı [SECURITY.md](SECURITY.md#what-atlas-connects-to)
dosyasında listelenir. Resmî bir DEÜ uygulaması değildir.
