# ATLAS

**Üniversite öğrencileri için ücretsiz ve açık kaynak bir çalışma sistemi — verin kendi
bilgisayarında kalır, gizlidir ve bir dönemin gerçekte nasıl geçtiğine göre tasarlanmıştır.**
Dokuz Eylül Üniversitesi (DEÜ) ile başlar; başka üniversiteler ve şehirler eklenebilecek şekilde
kuruludur.

[English](README.md)

> **Durum: deneme sürümü (0.1.3).** [Releases](https://github.com/TkmKapitan/atlas-student/releases/latest) sayfasından indir; ilk adımlar
> [kullanım kılavuzunda](docs/KILAVUZ.md). Yeni bir uygulama: pürüzler çıkabilir, gördüklerini
> [Issues](https://github.com/TkmKapitan/atlas-student/issues) sayfasından bildir. Resmî bir DEÜ uygulaması değildir.

## Neler yapar

- **Dönemini bilir.** Üniversiteni ve bölümünü seç; ATLAS derslerini, haftalık konularını ve dönem
  tarihlerini üniversitenin kendi kataloğundan ve akademik takviminden okur — kaynağıyla gösterir
  ve sen onaylayana kadar "kontrol edilmedi" olarak işaretler.
- **Günü planlar.** Ders programından, sınavlarından ve geride kaldığın konulardan günlük bir görev;
  yol süresi ve kalkış saati senin kendi yolculuklarından hesaplanır.
- **Verdiğini okur.** Ders notları, kitaplar, tahta fotoğrafları, duyurular: doğru derse ve haftaya
  dosyalanır, sınav tarihleri takvime eklenir (sen onaylayana kadar onaysız).
- **Sadece okumana değil öğrenmene yardım eder.** Bağlantıları çalışan bir PDF okuyucu, aralıklı
  tekrarlı kartlar, dersin sınavlarına benzeyen alıştırma soruları, çıkmış sorular, olası sınav, kısa
  etkileşimli dersler ve eksiklerini gösteren bir koç. **Öğreterek öğren** (Feynman tekniği): bir
  konuyu bir çocuğa anlatır gibi anlat; yapay zekâ hem o çocuk hem de senin notlarını tutan bir
  öğretmen gibi dinler — çocuğun soracağı sorular, yeniden okuman gereken yerler, daha sade bir tur.
- **Seninle gelir.** Ev ağın üzerinden bilgisayarına uçtan uca şifreli bir bağlantıyla eşleşen bir
  Android uygulaması: günün planı, kartlar ve okuma otobüste; yolculuklar anında kaydedilir.
  Birkaç günlüğüne mi gidiyorsun? Evde tek dokunuşla bütün ders PDF’leri, seyahatin tamamı için
  kartlar ve pratik telefona alınır; bilgisayar olmadan çalışmaya devam edersin.

**Nasıl kullanılır:** [kullanım kılavuzu](docs/KILAVUZ.md) ([English](docs/GUIDE.md)).

## Gizlilik

- **Her şey senin bilgisayarında kalır.** ATLAS'ın bir sunucusu ve hesabı yoktur.
- **Diskte şifreli.** Veritabanı, dosyaların ve yedekler şifrelidir; veri klasörünün bir kopyası
  anahtarı olmadan işe yaramaz. Anahtar bilgisayardaki hesabın için saklanır (Windows'ta, Mac'in
  Anahtar Zinciri'nde ya da Linux masaüstünün anahtarlığında); belirlersen bir kurtarma parolası da açar.
- **Yapay zekâ senin kurallarınla.** ATLAS en iyi kendi bilgisayarında çalışan bir modelle çalışır
  (Ollama, LM Studio, llama.cpp…). Kendi anahtarınla OpenRouter'ın ücretsiz modellerini ya da OpenAI
  uyumlu herhangi bir API'yi de bağlayabilirsin (Yapay zekâ ekranı ücretsiz bir NVIDIA ya da
  OpenRouter anahtarının nasıl alınacağını adım adım gösterir); 0'dan başlayan — yani yalnızca
  ücretsiz modeller — aylık bir harcama sınırıyla. Gönderilen ders içeriğidir, adın ya da programın
  asla değil. Ya da yapay zekâ olmadan devam edebilirsin.
- **Yedekler senin kontrolünde.** Her hafta her şeyin şifreli bir kopyası seçtiğin klasöre gider
  (OneDrive, Google Drive, USB bellek; en yeni üçü saklanır) ve kurulum sihirbazı onu yeni bir
  bilgisayarda parolanla geri getirir.
- **Bütün bilgisayarların aynı yerde.** Windows, Mac ve Linux; iki bilgisayar ya da iki sistemli tek
  bir bilgisayar: aynı Wi-Fi'da doğrudan, ortak bir klasörle ya da özel bir GitHub deposuyla eşitlenir —
  hangisini seçersen, hepsi yalnızca senin bilgisayarlarının bildiği bir parolayla mühürlü.

## Başlarken

**Öğrenciler:** kurulum dosyaları Android uygulamasıyla birlikte
[Releases](https://github.com/TkmKapitan/atlas-student/releases/latest) sayfasında. Hiçbiri Node ya da
terminal istemez; yeni sürüm çıkınca ATLAS haber verir.

- **Windows:** kurulum programı (önerilir) ya da taşınabilir zip. İkisi de henüz kod imzalı değil:
  SmartScreen bir kez sorar, **Ek bilgi → Yine de çalıştır** de. Zip'i kendi kullanıcı klasörüne
  (örneğin Belgeler) aç; doğrudan C:\ ya da ikinci bir diske değil.
- **Mac** (macOS 13.5 ve sonrası): Mac'ine uygun `.dmg` — Apple çipli (M1 ve sonrası) için
  `arm64`, Intel için `x64` — sonra ATLAS'ı Uygulamalar klasörüne sürükle. Apple onayından
  (notarization) geçmediği için macOS ilk seferde açmaz: **Sistem Ayarları → Gizlilik ve Güvenlik**'e
  gir ve **Yine de Aç**'a bas.
- **Linux** (Ubuntu, Debian, Mint…): `.deb` paketi;
  `sudo apt install ./ATLAS-<sürüm>-linux-amd64.deb` ile kurulur. **Arch** (Manjaro, EndeavourOS):
  imzalı bir pacman deposu, böylece `pacman -Syu` ATLAS'ı güncel tutar — [kılavuzda](docs/KILAVUZ.md)
  beş satır (anahtar parmak izi `C54814BFDE4E9E81FC5C9549193B8C054EFC00BB`).

Kurulum dört ekrandır: dil, bölüm, dersler, yapay zekâ.

**Geliştiriciler:** kurulum ve kuralların hepsi [CONTRIBUTING.md](CONTRIBUTING.md) dosyasında
(İngilizce). Kısaca: Node.js 24+, pnpm 11, `pnpm install`, `pnpm test`.

## Kendi üniversiteni ya da şehrini eklemek

ATLAS üniversiteleri, toplu taşıma sistemlerini ve dilleri bağdaştırıcı (adapter) olarak tutar.
Önce DEÜ (katalog ve akademik takvim) ve İzmir ESHOT (GTFS) geliyor. Başka bir üniversite için
kataloğunu ve takvimini okuyan bir bağdaştırıcı, başka bir şehir için açık GTFS verisi gerekir.
Başlamak için *University / city adapter* şablonuyla bir issue aç.

## Güvenlik

Güvenlik açıklarını lütfen gizli bildir — bkz. [SECURITY.md](SECURITY.md).

## Lisans

[GNU Affero Genel Kamu Lisansı v3.0 veya sonrası](LICENSE). ATLAS'ı kullanabilir, inceleyebilir,
değiştirebilir ve paylaşabilirsin; değiştirilmiş bir sürümü başkalarına sunarsan onun kaynak kodunu
da paylaşırsın.
