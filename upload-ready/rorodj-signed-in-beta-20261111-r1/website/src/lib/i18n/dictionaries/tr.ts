import type { Dictionary } from './en'

/**
 * Turkish.
 *
 * Complete: all 348 keys across eleven sections, with no fallback to English.
 * It is typed as `Dictionary` like `de.ts`, so a key that is missing,
 * misspelled or left over from a deleted string fails the build rather than
 * surfacing as a blank to a Turkish-speaking visitor.
 *
 * Register is informal *sen* throughout, matching the German file's *du* —
 * this is a platform whose users address each other as peers.
 *
 * Established loanwords are kept where Turkish music people actually use them:
 * "beat", "mix", "mastering", "line-up", "open decks". Translating "beat" to
 * "vuruş" would be correct Turkish and useless to the people reading it.
 *
 * The publishing section keeps every figure as a labelled range and every
 * disclaimer intact. Those sentences exist to satisfy § 5 UWG; a translation
 * that softened them would remove the protection they are there to provide.
 */
export const tr: Dictionary = {

  browse: {
    beatsTitle: 'Beat’ler',
    beatsBlurb: 'RORO’daki prodüktörlerden enstrümantal lisansla.',
    allGenres: 'Tüm türler',
    sortRecommended: 'Önerilen',
    sortTrending: 'Yükselişte',
    sortNewest: 'En yeni',
    sortMostPlayed: 'En çok dinlenen',
    sortMostSaved: 'En çok kaydedilen',
    sortPrice: 'Fiyat',
    noBeatsTitle: 'Bu filtrelere uyan beat yok',
    noBeatsBody: 'Bir filtreyi gevşet ve biraz daha az seçici ol.',
    servicesTitle: 'Hizmetler',
    servicesBlurb:
      'Mix, mastering, söz yazımı, kapak tasarımı ve dahası — paket başına fiyatlı, teslim tarihi belli.',
    allCategories: 'Tüm kategoriler',
    noServicesTitle: 'Bu filtrelere uyan hizmet yok',
    noServicesBody: 'Başka bir kategori dene ya da filtreleri temizle.',
    exploreTitle: 'Keşfet',
    exploreBlurb: 'RORO’da şu anda olan biten her şey.',
    exploreTags: 'Etiketler',
    exploreProducers: 'Prodüktörler',
    exploreBeats: 'Beat’ler',
    exploreServices: 'Hizmetler',
    searchTitle: 'Arama',
    searchPlaceholder: 'Beat, prodüktör, hizmet…',
    searchAll: 'Hepsi',
    searchBeats: 'Beat’ler',
    searchProducers: 'Prodüktörler',
    searchServices: 'Hizmetler',
    searchPrompt: 'Beat, prodüktör ve hizmet aramak için en az iki karakter yaz.',
    searchEmpty: 'Sonuç yok',
    happeningNow: 'RORO’da olanlar',
  },

  nav: {
    discover: 'Keşfet',
    explore: 'Gözat',
    beats: 'Beat’ler',
    lyricLab: 'Söz Lab',
    services: 'Hizmetler',
    events: 'Etkinlikler',
    you: 'Sen',
    homeTab: 'Ana sayfa',
    searchTab: 'Ara',
    feed: 'Akış',
    search: 'RORO’da ara',
    searchPlaceholder: 'Beat, prodüktör ara…',
    library: 'Kitaplık',
    notifications: 'Bildirimler',
    messages: 'Mesajlar',
    cart: 'Sepet',
    signIn: 'Giriş yap',
    join: 'RORO’ya katıl',
    yourProfile: 'Profilin',
    menu: 'Menü',
    openMenu: 'Menüyü aç',
    closeMenu: 'Menüyü kapat',
    theme: 'Renk teması',
    themeLight: 'Açık',
    themeDark: 'Koyu',
    themeSystem: 'Sistemle aynı',
    language: 'Dil',
    home: 'RORO music ana sayfa',
    primary: 'Ana gezinme',
  },

  ticker: {
    beats: 'beat',
    producers: 'prodüktör',
    services: 'hizmet',
    rights: 'haklar kayıtlı',
    stems: 'stem + paylaşım',
  },

  footer: {
    sell: 'RORO’da sat',
    madeFor: 'Stüdyo zemini için yapıldı.',
  },

  common: {
    signIn: 'Giriş yap',
    loading: 'Yükleniyor…',
    viewAll: 'Tümünü gör',
  },

  home: {
    heroLine1: 'Sen müziği yap.',
    heroLine2: 'Evrak işini biz hallederiz.',
    heroLine3: 'Belgeleri sakla.',
    heroBody:
      'Buradaki prodüktörlerden beat, mix, feature ve stüdyo zamanı. Lisans yazılı, fiyatlar euro, ve vergi dairenin kabul ettiği bir fatura.',
    takeAListen: 'Prodüktör bul',
    browseBeats: 'Beat’lere gözat',
    statBeats: 'Beat',
    statProducers: 'Prodüktör',
    statServices: 'Hizmet',
    trending: 'Şu an yükselişte',
    trendingEmpty: 'Yükselişte bir şey yok. Şüpheli bir sessizlik.',
    byGenre: 'Türe göre gözat',
    producersToDiscover: 'Keşfedilecek prodüktörler',
    justAdded: 'Yeni eklendi',
    justAddedEmpty: 'Henüz kimse bir şey yüklemedi. İlk sen ol, göster kendini.',
    beat: 'beat',
    beats: 'beat',
    howTitle: 'RORO nasıl çalışır',
    howIntro: 'Dört adım. Evrak işi her adımda hallediliyor.',
    how1Title: 'İşi bul',
    how1Body:
      'Beat, mix, mastering, feature, stüdyo zamanı. Tür, BPM, ton ve bütçeye göre filtrele. Her ilan GEMA durumunu ödemeden önce gösterir, sonra değil.',
    how2Title: 'Yazılı olarak anlaş',
    how2Body:
      'Bir lisans seç; şartları ödediğin anda dondurulur. Prodüktör, imzalanmış bir anlaşmayı sonradan değiştiremez ve ikiniz de aynı nüshayı tutarsınız.',
    how3Title: 'Hesaplaş, belgeleri sakla',
    how3Body:
      'Fiyatlar euro. Paylaşımlar baz puan olarak yazılır, böylece toplamı %100 eder ve kimse kalan için tartışmaz. Vergi dairen için fatura, ve kanıtlanabilir kalan bir hak kaydı.',
    how4Title: 'Sahada ol',
    how4Body:
      'Kulüp geceleri, konserler, open decks ve showcase’ler — bizimkiler ve herkesinki. Bir şey düzenliyorsan tarihi gir; biz listeleriz ve biletine bağlantı veririz.',
    eventsTitle: 'Yaklaşanlar',
    eventsBlurb: 'RORO’nun ve düzenleyenlerin geceleri.',
    promise1Lead: 'Şartlar donduruldu',
    promise1Body: 'satın aldığın anda — prodüktör, imzalanmış bir anlaşmayı sonradan değiştiremez',
    promise2Lead: 'Toplamı %100 eden paylaşımlar',
    promise2Body: 'baz puan olarak yazılır, böylece kimse kalan için tartışmaz',
    promise3Lead: 'Haklar kayıtlı',
    promise3Body: 'zincirlenmiş özetlerle, böylece anlaşılan şey kanıtlanabilir kalır',
    lyricLine1: 'Sözün mü var?',
    lyricLine2: 'Beat’i bul.',
    lyricBody:
      'Sözlerin doğru sesi hak ediyor. Sözlerini yapıştır; RORO nasıl yazıldıklarını okur — satır yoğunluğu, ne tekrar ediyor, hangi kelimeler havayı taşıyor — sonra gerçekten uyan beat ve prodüktörleri bulur ve her birinin neden çıktığını söyler.',
    lyricCta: 'Ücretsiz dene',
    eventsAll: 'Tüm etkinlikler',
    eventsEmpty: 'Henüz tarih yok. Bir şey düzenliyor musun? Gir — ücretsiz.',
  },

  events: {
    title: 'Etkinlikler',
    blurb:
      'Kulüp geceleri, konserler, open decks ve showcase’ler. RORO kendi gecelerini koyar, hesabı olan herkes kendininkini girebilir — biz geceyi listeleriz ve bileti satan yere yönlendiririz. Bileti kendimiz satmıyoruz.',
    post: 'Etkinlik gir',
    comingSoon: 'RORO’dan yakında',
    everything: 'Hepsi',
    emptyTitle: 'Henüz bir şey yok',
    emptyFiltered: 'Bu filtreye uyan etkinlik yok. Başka bir tane dene ya da temizle.',
    emptyBody:
      'Henüz tarih yok. Bir şey düzenliyorsan gir — ücretsiz ve bir dakika sürüyor.',
    yourSubmissions: 'Girdiklerin',
    yourSubmissionsNote:
      'Bunu sadece sen görüyorsun. Her başvuruyu herkese açık listeye çıkmadan önce okuyoruz — genelde bir gün içinde.',
    status: 'Durum',
    statusPending: 'incelemeyi bekliyor',

    when: 'Ne zaman',
    where: 'Nerede',
    door: 'Kapı',
    interested: 'İlgilenen',
    lineup: 'Line-up',
    tickets: 'Biletler',
    going: 'Geliyorum',
    goingActive: 'Geliyorsun',
    signInToMark: 'İlgini belirtmek için giriş yap',
    cancel: 'Bu etkinliği iptal et',
    cancelledBadge: 'İptal edildi',
    cancelledNotice: 'Bu etkinlik iptal edildi.',
    pendingNotice:
      'Bu bizim incelememizi bekliyor. Henüz herkese açık listede değil — yayına girene kadar düzenleyebilirsin.',
    rejectedNotice: 'Bunu yayına almadık.',
    postedBy: 'Giren:',
    disclaimer:
      'RORO bu etkinliği listeler, ama düzenlemez ve bileti satmaz. Bilgiler düzenleyene aittir — yola çıkmadan kontrol et.',
    doorTbc: 'Kapı fiyatı belli değil',
    freeEntry: 'Giriş ücretsiz',

    newTitle: 'Etkinlik gir',
    newBlurb:
      'Kulüp gecesi, konser, open decks, atölye, label showcase — bir mekânda oluyorsa ve müzikle ilgiliyse buraya ait. Ücretsiz. Her başvuruyu yayına almadan önce okuyoruz, bu genelde bir gün sürüyor.',
    newRules:
      'Sadece gerçekten düzenlenmesinde yer aldığın etkinlikleri ve arkasında durabileceğin bilgileri gir. RORO geceyi listeler ve bilet sayfana bağlantı verir — bilet satmayız, komisyon almayız ve burada kimsenin parasına dokunmayız.',
    signInTitle: 'Etkinlik girmek için giriş yap',
    signInBody:
      'Bir geceyi listelemek ücretsiz, ama bir hesaba bağlı — böylece kimin düzenlediği görülebiliyor.',
    signIn: 'Giriş yap',
    back: 'Etkinliklere dön',

    fName: 'Etkinlik adı',
    fNameHint: 'Afişte yazan hâli.',
    fType: 'Tür',
    fStarts: 'Başlangıç',
    fStartsHint: 'Kapı saati, yerel saat.',
    fEnds: 'Bitiş',
    fEndsHint: 'Bilmiyorsan boş bırak.',
    fVenue: 'Mekân',
    fCity: 'Şehir',
    fAddress: 'Açık adres',
    fAddressHint: 'İsteğe bağlı, ama herkese bir arama kazandırır.',
    fPrice: 'Kapı fiyatı (€)',
    fPriceHint: 'Ücretsizse 0 yaz. Henüz belli değilse boş bırak.',
    fAge: 'Yaş',
    fAgeHint: 'İsteğe bağlı.',
    fTicket: 'Bilet bağlantısı',
    fTicketHint: 'İnsanların gerçekten satın aldığı yer. RORO bilet satmaz.',
    fLineup: 'Line-up',
    fLineupHint: 'Her satıra bir isim, çalma sırasına göre.',
    fGenres: 'Türler',
    fGenresHint: 'Virgülle ayır. En fazla sekiz.',
    fDescription: 'Açıklama',
    fDescriptionHint: 'Gecenin ne olduğu. Somut, havalıya yeğdir.',
    submit: 'İncelemeye gönder',
    submitting: 'Gönderiliyor…',

    kindClubNight: 'Kulüp gecesi',
    kindConcert: 'Konser',
    kindFestival: 'Festival',
    kindOpenDecks: 'Open decks',
    kindWorkshop: 'Atölye',
    kindLabelShowcase: 'Label showcase',
    kindLivestream: 'Canlı yayın',
    kindOther: 'Etkinlik',
  },
  social: {
    feedTitle: 'Akış',
    feedBlurb:
      'Takip ettiklerin tamamen kronolojik. Gece 3’te ne istediğine karar veren bir algoritma yok. Keşfet sıralama yapar — ve her birini neden seçtiğini sana açıkça söyler.',
    tabFollowing: 'Takip ettiklerin',
    tabDiscover: 'Keşfet',
    feedEmptyFollowing: 'Takip ettiğin kişilerden henüz bir şey yok',
    feedEmptyDiscover: 'Şu anda keşfedilecek bir şey yok',

    posts: 'Gönderiler',
    beats: 'Beat’ler',
    services: 'Hizmetler',
    reviews: 'Değerlendirmeler',
    editProfile: 'Profili düzenle',
    shareProfile: 'Profili paylaş',
    logOut: 'Çıkış yap',
    addStory: 'Hikâye ekle',
    writePost: 'Gönderi yaz',
    uploadBeat: 'Beat yükle',
    offerService: 'Hizmet sun',
    noPostsSelf: 'Henüz bir görsel paylaşmadın',
    noPostsOther: 'Henüz bir şey paylaşılmamış',
    noPostsSelfBody: 'Görselli gönderiler burada ızgara olarak görünür.',
    noBeatsTitle: 'Henüz yayımlanmış beat yok',
    noServicesTitle: 'Listelenmiş hizmet yok',
    noReviewsTitle: 'Henüz değerlendirme yok',

    inbox: 'Gelen kutusu',
    requests: 'İstekler',
    requestsNote:
      'Bu kişiler seninle bağlantılı değil. Yanıtlarsan konuşma gelen kutuna taşınır.',
    signInToRead: 'Mesajlarını okumak için giriş yap',
  },

  account: {
    settingsTitle: 'Ayarlar',
    accountPanel: 'Hesap',
    displayName: 'Görünen ad',
    handle: 'Kullanıcı adı',
    email: 'E-posta',
    emailVerified: 'E-posta doğrulandı',
    accountType: 'Hesap türü',
    staffRole: 'Ekip rolü',
    privacyPanel: 'Hesap gizliliği',
    imagesPanel: 'Profil görselleri',
    editProfile: 'Profili düzenle',
    notificationPrefs: 'Bildirim tercihlerini değiştir',
    tagline: 'Kısa tanım',
    location: 'Konum',
    availability: 'Müsaitlik',
    genres: 'Türler',

    ordersTitle: 'Siparişler',
    purchases: 'Aldıkların',
    sold: 'Sattığın siparişler',
    orderStatus: 'Sipariş durumu',
    yourNet: 'Net kazancın',
    signInOrders: 'Siparişlerini görmek için giriş yap',

    libraryTitle: 'Kitaplık',
    librarySections: 'Kitaplık bölümleri',
    openCollection: 'Koleksiyonu aç',
    viewLicence: 'Lisansı gör',
    noCollections: 'Koleksiyon yok',
    noLicences: 'Sana verilmiş lisans yok',
    noSavedProducers: 'Kaydedilmiş prodüktör yok',
    noSavedTracks: 'Kaydedilmiş parça yok',
    nothingPurchased: 'Henüz bir şey satın almadın',
    signInLibrary: 'Kitaplığını görmek için giriş yap',
  },

  auth: {
    signInTitle: 'RORO’ya giriş yap',
    signInBlurb: 'Beat lisansla, prodüktörlere yaz ve projelerini takip et.',
    signInSubmit: 'Giriş yap',
    signInPending: 'Giriş yapılıyor…',
    forgotLink: 'Şifreni mi unuttun?',
    newHere: 'RORO’da yeni misin?',
    forgotTitle: 'Şifreni sıfırla',
    forgotBlurb: 'Hesabındaki adresi gir; sana bir bağlantı ve bir kod göndereceğiz.',
    forgotSubmit: 'Sıfırlama bağlantısı gönder',
    forgotPending: 'Gönderiliyor…',
    forgotSuccess: 'Bu adrese ait bir RORO hesabı varsa, sıfırlama bağlantısı yolda.',
    backToSignIn: 'Girişe dön',
    resetTitle: 'Yeni bir şifre seç',
    resetBlurb: 'Yeni şifre belirlemek diğer oturumlarını kapatır.',
    resetSubmit: 'Yeni şifreyi kaydet',
    resetPending: 'Kaydediliyor…',
    resetSuccess: 'Şifren değiştirildi. Artık onunla giriş yapabilirsin.',
    newPassword: 'Yeni şifre',
    joinTitle: 'RORO music’e katıl',
    joinSubtitle:
      'Beş kısa adım. Sadece ilki zorunlu — sonrası seni daha bulunabilir yapar ve hepsini sonradan değiştirebilirsin.',
    haveAccount: 'Zaten hesabın var mı?',
    signIn: 'Giriş yap',
    stepAccount: 'Hesap',
    stepYou: 'Sen',
    stepMusic: 'Müzik',
    stepDetails: 'Detaylar',
    stepReview: 'Gözden geçir',
    accountTitle: 'Hesabın',
    accountHint: 'Zorunlu olan tek bölüm.',
    displayName: 'Görünen ad',
    handle: 'Kullanıcı adı',
    handleHint: 'RORO’daki adresin — roro.app/u/kullaniciadin',
    email: 'E-posta',
    password: 'Şifre',
    passwordHint: 'En az 10 karakter. Uzunluk, sembollerden daha önemli.',
    roleLabel: 'Asıl olarak şunu yapmak istiyorum',
    roleArtist: 'Beat bulmak ve prodüktör tutmak',
    roleProducer: 'Beat satmak ve hizmet sunmak',
    roleBoth: 'İkisi de',
    youTitle: 'Sen kimsin',
    youHint: 'Hepsi isteğe bağlı — ama yüzü olan profil yanıt alır.',
    photo: 'Profil fotoğrafı',
    cover: 'Kapak görseli',
    tagline: 'Kısa tanım',
    taglineHint: 'Tek satır. Ne yaptığın.',
    bio: 'Hakkında',
    city: 'Şehir',
    country: 'Ülke',
    countryHint: 'İki harfli kod, örn. DE',
    languages: 'Çalıştığın diller',
    musicTitle: 'Müziğin',
    musicHint: 'Seni doğru kişilerle eşleştirmek için kullanılır.',
    genres: 'Türler',
    instruments: 'Enstrümanlar',
    skills: 'Beceriler',
    availability: 'Müsaitlik',
    availableForWork: 'İşe açık',
    limitedAvailability: 'Sınırlı müsaitlik',
    notTakingWork: 'Şu anda iş almıyorum',
    reviewTitle: 'Bir kontrol et',
    reviewHint: 'Henüz hiçbir şey kaydedilmedi.',
    back: 'Geri',
    continueLabel: 'Devam',
    next: 'İleri',
    createAccount: 'Hesabımı oluştur',
    creating: 'Hesabın oluşturuluyor…',
    step1Hint: 'Devam etmek için ad, kullanıcı adı, e-posta ve 10 karakterlik bir şifre gir.',
    restoreTitle: 'Buna daha önce başlamıştın. Kaldığın yerden devam edelim mi?',
    restore: 'Devam et',
    startFresh: 'Baştan başla',
    chooseFile: 'Dosya seç',
    remove: 'Kaldır',
    somethingElse: 'Başka bir şey…',
    add: 'Ekle',
    preferNotToSay: 'Belirtmek istemiyorum',
    notAdded: 'Eklenmedi',
  },

  publishing: {
    // §5 UWG: buradaki her sayı bir aralıktır ve sektör ortalaması olarak
    // etiketlenmiştir; hiçbir ifade bir kişinin ne kazanacağını öngörmez.
    eyebrow: 'RORO Publishing',
    title: 'Beat’in iki kez kazanır. Çoğu prodüktör yalnızca birini tahsil eder.',
    intro:
      'Biri senin beat’in üzerine bir şarkı yayınladığında, birbirinden ayrı iki hak para kazanır. Distribütör bunlardan birini tahsil eder. Diğeri, biri talep edene kadar bir meslek birliğinde bekler.',

    masterTitle: 'Kayıt',
    masterBody:
      'Master: gerçekten dinlenen ses dosyası. Bunu distribütörün tahsil eder ve büyük pay budur — sektör rakamları kayıt tarafını, bir dinleme servisinin ödediğinin kabaca %55–60’ı olarak gösterir.',
    compositionTitle: 'Beste',
    compositionBody:
      'Altta yatan şarkı: melodi, akorlar, sözler. Ayrı olarak, GEMA ve yurt dışındaki muadilleri gibi meslek birlikleri üzerinden ödenir ve genelde aynı ödemenin %12–15’i kadardır. Distribütör bunu tahsil etmez. Eseri kimse kaydettirmezse, kimseye ödenmez.',
    bothNote:
      'Bunlar servisler ve ülkeler genelindeki sektör ortalamalarıdır; herhangi bir yayın hakkında verilmiş bir söz değildir. Mesele kesin rakam değil — ikinci payın ayrı bir kayıt gerektirmesi ve bu olmadan talep edilmeden kalmasıdır.',

    stepsTitle: 'Nasıl çalışır',
    step1Title: 'Eseri kaydettir',
    step1Body:
      'Bir beat’i dâhil et, kimin neyi yazdığını beyan et ve yönetim yetkisini imzala. Paylar tam baz puan cinsindedir ve toplamı tam olarak %100 olmalıdır.',
    step2Title: 'Küresel takip',
    step2Body:
      'Eser yayıncılık ağına iletilir ve dünya genelindeki meslek birliklerine kaydedilir. Beat’inden yapılan kayıtlar, yayınlandıkça onunla eşleştirilir.',
    step3Title: 'Üç aylık ekstreler',
    step3Body:
      'Telifler üç ayda bir gelir. Her ekstre beyan edilen paylara göre bölünür, inceleyebileceğin, değişiklik belli eden bir deftere kaydedilir ve ödeme sağlayıcımız üzerinden ödenir.',

    feeTitle: 'Maliyeti ne',
    feeBody:
      'RORO, yönettiği yayıncılık teliflerinin %15’ini alır. Sende %85 kalır. Eser kaydettirmek ücretsizdir ve aylık ücret yoktur.',

    calculatorTitle: 'Bir yayıncılık eurosu nereye gider',
    calculatorIntro:
      'Bu işlenmiş bir örnektir, bir tahmin değil. Bir yayıncılık telif havuzunun nasıl bölündüğünü görmek için kaydırıcıları oynat — gerçek bir yayının kazandığı tutar nerede, hangi serviste dinlendiğine ve hangi meslek birliğinin tarifelerine tabi olduğuna bağlıdır.',
    calculatorPool: 'Bölünecek yayıncılık havuzu',
    calculatorSplit: 'Bestedeki payın',
    calculatorYourShare: 'Senin payın',
    calculatorOtherShare: 'Diğer yazarlar',
    calculatorAdminFee: 'RORO yönetim ücreti (%15)',
    calculatorNetPool: 'Bölünecek kalan',
    calculatorYouReceive: 'Sana ödenecek',
    calculatorOthersReceive: 'Diğer yazarlara ödenecek',
    calculatorDisclaimer:
      'Yalnızca pay aritmetiğinin bir gösterimidir. Kazanç tahmini değildir, teklif değildir ve tavsiye değildir. Gerçek telifler yayına, ülkeye ve meslek birliğine bağlıdır.',

    gemaTitle: 'GEMA üyesiysen',
    gemaBody:
      'Berechtigungsvertrag’ın icra haklarını zaten GEMA’ya devrediyor; bu yüzden RORO o payı senin adına talep edemez ve denemez. Pay beyan ederken meslek birliğini bize söyle, payını yönlendirmeden kaydedelim — GEMA üyeliğin onu tıpkı şu an olduğu gibi tahsil etmeye devam etsin.',

    legalNote:
      'RORO yayıncılık teliflerini yönetir. Bir meslek birliği değildir ve hukuki tavsiye vermez. Bağlayıcı her şey için Urheber- und Medienrecht alanında bir Fachanwalt’a danış.',
  },

  commerce: {
    betaTag: 'Beta',
    betaTitle: 'Satın alma henüz açık değil',
    betaBody1:
      'RORO beta aşamasında ve ödeme kapalı, bu yüzden şu anda buradan bir şey satın alınamıyor. Geri kalan her şey çalışıyor: katalog gerçek, önizlemeler çalıyor, prodüktörleri takip edebilir, bağlantı kurabilir ve bir parça hakkında doğrudan yazabilirsin.',
    betaBody2:
      'Fiyatlar, açıldığında bir lisansın ne tutacağını görebilesin diye gösteriliyor. Bunlar prodüktörün gerçek şartları, doldurma değil.',
    betaBrowse: 'Beat’lere gözat',
    betaMessage: 'Prodüktöre yaz',

    licenceEyebrow: 'Satın almadan önce',
    licencePermissionTitle: 'Lisans izindir, mülkiyet değil',
    licencePermissionBody:
      'Seçtiğin paketin sınırları içinde beat’i kullanma hakkı alırsın — dinlemeler, videolar, canlı gösteriler, radyo. Beat prodüktörde kalır ve aynı izin başka sanatçılara da satılabilir. Senin çıkışın ve onlarınki birlikte var olabilir.',
    licenceExclusiveTitle: 'Özel lisans onu piyasadan çeker',
    licenceExclusiveYes:
      'Özel lisansı alırsan bu beat artık satılmaz. Senden sonra kimse lisanslayamaz. O ana kadar satılmış lisanslar geçerli kalır — onlar da birer anlaşmaydı.',
    licenceExclusiveNo:
      'Bu prodüktör bu beat için özel lisans sunmuyor; yani buradaki her lisans, başka sanatçıların da alabileceği bir lisans.',
    licenceFrozen:
      'Hangi paketi seçersen seç, şartlar satın aldığın anda dondurulur. Bir prodüktörün gelecek ay paketi değiştirmesi, senin çoktan yaptığın anlaşmayı değiştirmez.',
  },

  misc: {
    noPreviewYet: 'Bu beat için henüz önizleme yok.',
    sampleDeclaration:
      'Bu, prodüktörün kendi beyanıdır. RORO sesi incelemedi ve sample izinlerini doğrulamaz.',
    stemsAfterPurchase: 'Stem dosyaları, bunları içeren bir pakette satın alma sonrası teslim edilir.',
    cartRepriced: 'Fiyatlar, bu sayfa her yüklendiğinde her satıcının güncel ilanından yeniden okunur.',
    cartUnavailable:
      'Bunlar ne olduğunu görebilesin diye sepetinde kalır, ama toplama dâhil değildir ve ödemeden önce çıkarılmalıdır.',
    cartGuestMerge: 'Sepetin saklanır ve giriş yaptığında hesabınla birleştirilir.',
    verifyConfirm: 'Hesabındaki adresi doğrula.',
    verifyBody: 'Sana altı haneli bir kod gönderdik. Buraya yaz ya da aynı mesajdaki bağlantıyı aç.',
    verifyResend: 'Adresini gir, sana yeni bir kod ve bağlantı gönderelim.',
    composerNeedsTrack: 'Bu gönderi türü bir parça hakkında — müzik düğmesiyle bir tane ekle.',
    composerPickOne: 'En az bir tane seç — doğru kişiler bunu böyle buluyor.',
  },

  lyrics: {
    assistantIntro:
      'Yukarıdaki her şey metninden sayıldı. Bir asistan da onu okuyabilir — hangi dilde olduğunu, neyle ilgili olduğunu, tanıyıp tanımadığını.',
    noMatches: 'Katalogda buna uyan henüz bir şey yok.',
    producersTitle: 'Bu tarz işler yapmış prodüktörler',
    noProducers: 'Platformda bu bölgede henüz yayın yapan prodüktör yok.',
    whatItDoes: 'Bu ne yapar, ne yapmaz',

    chatIntro:
      'Sözlerin onda. Bir kıtayı sıkılaştırmasını, kafiye bulmasını ya da neyin tutmadığını söylemesini iste. Seninle yazar — senin yerine değil.',
    chatLabel: 'Asistana yaz',
    chatPrivacy:
      'Sözlerin ve mesajların yanıt için OpenAI’ye gönderilir. RORO konuşmayı saklamaz — bu sayfayı kapatman onu bitirir.',

    recognitionTitle: 'Asistanın bunda okuduğu',
    recognitionDisagree: 'Sayım ile model aynı fikirde değil',
    recognitionThinks: 'Asistan bunu şu olarak tanıdığını düşünüyor',
    recognitionCaveat:
      'Bu bir dil modelinin tahmini, hak kontrolü değil — düzenli olarak her iki yönde de yanılır. Sözler seninse, boş ver.',

    youtubeIntro:
      'Bu satırların işaret ettiği tempo ve havada yüklenmiş beat’ler için YouTube’da ara. Bunlar başkalarının yüklemeleri, lisansı yok.',
    youtubeEmpty: 'YouTube’dan buna uygun bir enstrümantal görünen bir şey gelmedi.',
    youtubeBefore: 'Bunlardan birini kullanmadan önce',
  },

}
