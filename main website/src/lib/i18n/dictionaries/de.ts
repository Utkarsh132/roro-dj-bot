import type { Dictionary } from './en'

/**
 * German.
 *
 * Typed as `Dictionary`, so a key that is missing, misspelled or left over from
 * a since-deleted string fails the build rather than surfacing as a blank space
 * to a German-speaking visitor.
 *
 * Register is informal *du* throughout. That is a deliberate choice, not a
 * shortcut: this is a music platform whose users address each other as peers,
 * and *Sie* would read as a bank talking to a customer. It has to be consistent
 * — mixing the two in one interface is worse than picking the wrong one.
 *
 * Established English loanwords are kept where German producers actually use
 * them: "Beats", "Feed", "Stems", "Mixing". Translating "Beats" to "Schläge"
 * would be correct German and useless to the people reading it.
 */
export const de: Dictionary = {
  browse: {
    // Beats
    beatsTitle: 'Beats',
    beatsBlurb: 'Instrumentals von Producern auf RORO lizenzieren.',
    allGenres: 'Alle Genres',
    sortRecommended: 'Empfohlen',
    sortTrending: 'Im Trend',
    sortNewest: 'Neueste',
    sortMostPlayed: 'Meist gehört',
    sortMostSaved: 'Meist gespeichert',
    sortPrice: 'Preis',
    noBeatsTitle: 'Keine Beats für diese Filter',
    noBeatsBody: 'Lockere einen Filter und sei etwas weniger wählerisch.',

    // Services
    servicesTitle: 'Services',
    servicesBlurb:
      'Mixing, Mastering, Topline-Writing, Artwork und mehr — pro Paket bepreist, mit fester Deadline geliefert.',
    allCategories: 'Alle Kategorien',
    noServicesTitle: 'Keine Services für diese Filter',
    noServicesBody: 'Probier eine andere Kategorie oder setz die Filter zurück.',

    // Erkunden
    exploreTitle: 'Erkunden',
    exploreBlurb: 'Alles, was gerade auf RORO passiert.',
    exploreTags: 'Tags',
    exploreProducers: 'Producer',
    exploreBeats: 'Beats',
    exploreServices: 'Services',

    // Suche
    searchTitle: 'Suche',
    searchPlaceholder: 'Beats, Producer, Services…',
    searchAll: 'Alles',
    searchBeats: 'Beats',
    searchProducers: 'Producer',
    searchServices: 'Services',
    searchPrompt: 'Gib mindestens zwei Zeichen ein, um Beats, Producer und Services zu finden.',
    searchEmpty: 'Nichts gefunden für',
    happeningNow: 'Gerade auf RORO',
  },

  social: {
    // Feed
    feedTitle: 'Feed',
    feedBlurb:
      'Folge ich läuft streng chronologisch. Kein Algorithmus, der um 3 Uhr nachts entscheidet, was du sehen willst. Entdecken sortiert schon — und sagt dir bei jedem Beitrag, warum.',
    tabFollowing: 'Folge ich',
    tabDiscover: 'Entdecken',
    feedEmptyFollowing: 'Von den Leuten, denen du folgst, gibt es noch nichts',
    feedEmptyDiscover: 'Gerade gibt es nichts zu entdecken',

    // Profilbereiche
    posts: 'Beiträge',
    beats: 'Beats',
    services: 'Services',
    reviews: 'Bewertungen',
    editProfile: 'Profil bearbeiten',
    shareProfile: 'Profil teilen',
    logOut: 'Abmelden',
    addStory: 'Story hinzufügen',
    writePost: 'Beitrag schreiben',
    uploadBeat: 'Beat hochladen',
    offerService: 'Service anbieten',
    noPostsSelf: 'Du hast noch kein Bild gepostet',
    noPostsOther: 'Noch nichts gepostet',
    noPostsSelfBody: 'Beiträge mit Bild erscheinen hier als Raster.',
    noBeatsTitle: 'Noch keine Beats veröffentlicht',
    noServicesTitle: 'Keine Services eingestellt',
    noReviewsTitle: 'Noch keine Bewertungen',

    // Nachrichten
    inbox: 'Posteingang',
    requests: 'Anfragen',
    requestsNote:
      'Diese Personen sind nicht mit dir verbunden. Wenn du antwortest, wandert die Unterhaltung in deinen Posteingang.',
    signInToRead: 'Melde dich an, um deine Nachrichten zu lesen',
  },

  account: {
    // Einstellungen
    settingsTitle: 'Einstellungen',
    accountPanel: 'Konto',
    displayName: 'Anzeigename',
    handle: 'Nutzername',
    email: 'E-Mail',
    emailVerified: 'E-Mail bestätigt',
    accountType: 'Kontotyp',
    staffRole: 'Team-Rolle',
    privacyPanel: 'Privatsphäre',
    imagesPanel: 'Profilbilder',
    editProfile: 'Profil bearbeiten',
    notificationPrefs: 'Benachrichtigungen ändern',
    tagline: 'Kurzbeschreibung',
    location: 'Ort',
    availability: 'Verfügbarkeit',
    genres: 'Genres',

    // Bestellungen
    ordersTitle: 'Bestellungen',
    purchases: 'Deine Käufe',
    sold: 'Deine Verkäufe',
    orderStatus: 'Status',
    yourNet: 'Dein Netto',
    signInOrders: 'Melde dich an, um deine Bestellungen zu sehen',

    // Bibliothek
    libraryTitle: 'Bibliothek',
    librarySections: 'Bereiche',
    openCollection: 'Sammlung öffnen',
    viewLicence: 'Lizenz ansehen',
    noCollections: 'Keine Sammlungen',
    noLicences: 'Noch keine Lizenzen für dich',
    noSavedProducers: 'Keine gespeicherten Producer',
    noSavedTracks: 'Keine gespeicherten Tracks',
    nothingPurchased: 'Noch nichts gekauft',
    signInLibrary: 'Melde dich an, um deine Bibliothek zu sehen',
  },

  events: {
    title: 'Events',
    blurb:
      'Clubnächte, Konzerte, Open Decks und Showcases. RORO stellt eigene rein, und eintragen kann jede:r mit Konto — wir listen den Abend und schicken dich zu der Stelle, die die Tickets verkauft. Wir verkaufen selbst keine Tickets.',
    post: 'Event eintragen',
    comingSoon: 'Demnächst von RORO',
    everything: 'Alles',
    emptyTitle: 'Noch nichts eingetragen',
    emptyFiltered: 'Für diesen Filter gibt es nichts. Probier einen anderen oder setz ihn zurück.',
    emptyBody:
      'Noch keine Termine. Wenn du selbst etwas veranstaltest: trag es ein — kostenlos und in einer Minute erledigt.',
    yourSubmissions: 'Deine Einreichungen',
    yourSubmissionsNote:
      'Das sieht nur du. Wir lesen jede Einreichung, bevor sie öffentlich wird — meistens innerhalb eines Tages.',
    status: 'Status',
    statusPending: 'wartet auf Prüfung',

    when: 'Wann',
    where: 'Wo',
    door: 'Eintritt',
    interested: 'Interessiert',
    lineup: 'Line-up',
    tickets: 'Tickets',
    going: 'Ich komme',
    goingActive: 'Du kommst',
    signInToMark: 'Anmelden, um Interesse zu zeigen',
    cancel: 'Event absagen',
    cancelledBadge: 'Abgesagt',
    cancelledNotice: 'Dieses Event wurde abgesagt.',
    pendingNotice:
      'Das wartet noch auf unsere Prüfung. Es steht noch nicht öffentlich in der Liste — bis dahin kannst du es weiter bearbeiten.',
    rejectedNotice: 'Wir haben das nicht veröffentlicht.',
    postedBy: 'Eingetragen von',
    disclaimer:
      'RORO listet dieses Event, veranstaltet es aber nicht und verkauft dafür keine Tickets. Die Angaben stammen von der veranstaltenden Person — prüf sie, bevor du hinfährst.',
    doorTbc: 'Eintritt noch offen',
    freeEntry: 'Eintritt frei',

    newTitle: 'Event eintragen',
    newBlurb:
      'Clubnacht, Konzert, Open Decks, Workshop, Label-Showcase — wenn es in einem Raum stattfindet und mit Musik zu tun hat, gehört es hierher. Kostenlos. Wir lesen jede Einreichung, bevor sie online geht; das dauert meist einen Tag.',
    newRules:
      'Trag nur Events ein, an deren Durchführung du tatsächlich beteiligt bist, und nur Angaben, für die du geradestehen kannst. RORO listet den Abend und verlinkt auf deine Ticketseite — wir verkaufen keine Tickets, nehmen keine Provision und fassen hier kein Geld an.',
    signInTitle: 'Zum Eintragen anmelden',
    signInBody:
      'Einen Abend zu listen ist kostenlos, hängt aber an einem Konto, damit erkennbar ist, wer ihn veranstaltet.',
    signIn: 'Anmelden',
    back: 'Zurück zu den Events',

    fName: 'Name des Events',
    fNameHint: 'So, wie es auf dem Flyer steht.',
    fType: 'Art',
    fStarts: 'Beginn',
    fStartsHint: 'Einlass, Ortszeit.',
    fEnds: 'Ende',
    fEndsHint: 'Leer lassen, wenn du es nicht weißt.',
    fVenue: 'Location',
    fCity: 'Stadt',
    fAddress: 'Straße und Hausnummer',
    fAddressHint: 'Optional, spart aber allen eine Suche.',
    fPrice: 'Eintritt in €',
    fPriceHint: 'Schreib 0, wenn es kostenlos ist. Leer lassen, wenn es noch nicht feststeht.',
    fAge: 'Alter',
    fAgeHint: 'Optional.',
    fTicket: 'Ticket-Link',
    fTicketHint: 'Wo tatsächlich gekauft wird. RORO verkauft keine Tickets.',
    fLineup: 'Line-up',
    fLineupHint: 'Ein Name pro Zeile, in Spielreihenfolge.',
    fGenres: 'Genres',
    fGenresHint: 'Mit Komma trennen. Bis zu acht.',
    fDescription: 'Beschreibung',
    fDescriptionHint: 'Was der Abend ist. Konkret schlägt stimmungsvoll.',
    submit: 'Zur Prüfung einreichen',
    submitting: 'Wird gesendet…',

    kindClubNight: 'Clubnacht',
    kindConcert: 'Konzert',
    kindFestival: 'Festival',
    kindOpenDecks: 'Open Decks',
    kindWorkshop: 'Workshop',
    kindLabelShowcase: 'Label-Showcase',
    kindLivestream: 'Livestream',
    kindOther: 'Event',
  },

  nav: {
    discover: 'Entdecken',
    explore: 'Erkunden',
    beats: 'Beats',
    lyricLab: 'Lyric-Lab',
    services: 'Services',
    events: 'Events',
    you: 'Du',
    homeTab: 'Start',
    searchTab: 'Suche',
    feed: 'Feed',
    search: 'RORO durchsuchen',
    searchPlaceholder: 'Beats, Producer suchen…',
    library: 'Bibliothek',
    notifications: 'Benachrichtigungen',
    messages: 'Nachrichten',
    cart: 'Warenkorb',
    signIn: 'Anmelden',
    join: 'Mitmachen',
    yourProfile: 'Dein Profil',
    menu: 'Menü',
    openMenu: 'Menü öffnen',
    closeMenu: 'Menü schließen',
    theme: 'Farbschema',
    themeLight: 'Hell',
    themeDark: 'Dunkel',
    themeSystem: 'Wie das System',
    language: 'Sprache',
    home: 'RORO music Startseite',
    primary: 'Hauptnavigation',
  },
  ticker: {
    beats: 'Beats',
    producers: 'Producer',
    services: 'Services',
    rights: 'Rechte dokumentiert',
    stems: 'Stems + Splits',
  },
  footer: {
    sell: 'Auf RORO verkaufen',
    madeFor: 'Gebaut für den Studioboden.',
  },
  auth: {
    // Anmelden
    signInTitle: 'Bei RORO anmelden',
    signInBlurb: 'Beats lizenzieren, Producer anschreiben und deine Projekte verfolgen.',
    signInSubmit: 'Anmelden',
    signInPending: 'Anmeldung läuft…',
    forgotLink: 'Passwort vergessen?',
    newHere: 'Neu bei RORO?',
    // Passwort vergessen
    forgotTitle: 'Passwort zurücksetzen',
    forgotBlurb: 'Gib die Adresse deines Kontos ein — wir schicken dir einen Link und einen Code.',
    forgotSubmit: 'Link senden',
    forgotPending: 'Wird gesendet…',
    forgotSuccess: 'Falls es zu dieser Adresse ein RORO-Konto gibt, ist der Link unterwegs.',
    backToSignIn: 'Zurück zur Anmeldung',
    // Neues Passwort
    resetTitle: 'Neues Passwort wählen',
    resetBlurb: 'Ein neues Passwort meldet deine anderen Sitzungen ab.',
    resetSubmit: 'Passwort speichern',
    resetPending: 'Wird gespeichert…',
    resetSuccess: 'Dein Passwort wurde geändert. Du kannst dich jetzt damit anmelden.',
    newPassword: 'Neues Passwort',
    joinTitle: 'Werde Teil von RORO music',
    joinSubtitle:
      'Fünf kurze Schritte. Nur der erste ist Pflicht — alles danach macht dich auffindbarer, und du kannst es jederzeit ändern.',
    haveAccount: 'Du hast schon ein Konto?',
    signIn: 'Anmelden',
    stepAccount: 'Konto',
    stepYou: 'Du',
    stepMusic: 'Musik',
    stepDetails: 'Details',
    stepReview: 'Prüfen',
    accountTitle: 'Dein Konto',
    accountHint: 'Der einzige Pflichtteil.',
    displayName: 'Anzeigename',
    handle: 'Handle',
    handleHint: 'Deine Adresse auf RORO — roro.app/u/deinhandle',
    email: 'E-Mail',
    password: 'Passwort',
    passwordHint: 'Mindestens 10 Zeichen. Länge zählt mehr als Sonderzeichen.',
    roleLabel: 'Ich möchte vor allem',
    roleArtist: 'Beats finden und Producer buchen',
    roleProducer: 'Beats verkaufen und Services anbieten',
    roleBoth: 'Beides',
    youTitle: 'Wer du bist',
    youHint: 'Alles freiwillig — aber ein Profil mit Gesicht bekommt Antworten.',
    photo: 'Profilbild',
    cover: 'Titelbild',
    tagline: 'Kurzbeschreibung',
    taglineHint: 'Eine Zeile. Was du machst.',
    bio: 'Über dich',
    city: 'Stadt',
    country: 'Land',
    countryHint: 'Zwei Buchstaben, z. B. DE',
    languages: 'Sprachen, in denen du arbeitest',
    musicTitle: 'Deine Musik',
    musicHint: 'Damit wir dich mit den richtigen Leuten zusammenbringen.',
    genres: 'Genres',
    instruments: 'Instrumente',
    skills: 'Fähigkeiten',
    availability: 'Verfügbarkeit',
    availableForWork: 'Verfügbar für Aufträge',
    limitedAvailability: 'Eingeschränkt verfügbar',
    notTakingWork: 'Nehme gerade keine Aufträge an',
    reviewTitle: 'Schau es dir noch mal an',
    reviewHint: 'Es wurde noch nichts gespeichert.',
    back: 'Zurück',
    continueLabel: 'Weiter',
    next: 'Weiter',
    createAccount: 'Konto erstellen',
    creating: 'Dein Konto wird erstellt…',
    step1Hint: 'Name, Handle, E-Mail und ein Passwort mit 10 Zeichen ausfüllen, um weiterzugehen.',
    restoreTitle: 'Du hast das schon mal angefangen. Da weitermachen?',
    restore: 'Wiederherstellen',
    startFresh: 'Neu anfangen',
    chooseFile: 'Datei auswählen',
    remove: 'Entfernen',
    somethingElse: 'Etwas anderes…',
    add: 'Hinzufügen',
    preferNotToSay: 'Keine Angabe',
    notAdded: 'Nicht hinzugefügt',
  },
  home: {
    // Die Marken-Zeile selbst, nicht eine für diese Seite erfundene.
    heroLine1: 'Mach Musik.',
    heroLine2: 'Den Papierkram machen wir.',
    heroLine3: 'Behalte die Belege.',
    // Erst die Ware, dann die drei Dinge, die es bei einer US-Plattform nicht
    // gibt. Konkrete Substantive, keine Adjektive.
    heroBody:
      'Beats, Mixing, Features und Studiozeit — von Producern von hier. Lizenz schriftlich, Preise in Euro, und eine Rechnung, die dein Finanzamt akzeptiert.',
    takeAListen: 'Producer finden',
    browseBeats: 'Beats durchstöbern',
    statBeats: 'Beats',
    statProducers: 'Producer',
    statServices: 'Services',
    trending: 'Gerade angesagt',
    trendingEmpty: 'Nichts ist gerade angesagt. Verdächtig still hier.',
    byGenre: 'Nach Genre stöbern',
    producersToDiscover: 'Producer zum Entdecken',
    justAdded: 'Neu dazugekommen',
    justAddedEmpty: 'Noch hat niemand etwas hochgeladen. Sei die erste Person, zeig, was du kannst.',
    beat: 'Beat',
    beats: 'Beats',

    // Durchgehend du-Form und Untertreibung: im deutschen Markt liest sich
    // jede Übertreibung als Warnsignal, gerade bei einem Marktplatz, der Geld
    // bewegt. Zahlen statt Adjektive.
    howTitle: 'So funktioniert RORO',
    howIntro: 'Vier Schritte. Der Papierkram läuft bei jedem mit.',
    how1Title: 'Finde die Arbeit',
    how1Body:
      'Beats, Mixing, Mastering, Features, Studiozeit. Filter nach Genre, BPM, Tonart und Budget. Jedes Angebot zeigt seinen GEMA-Status, bevor du zur Kasse kommst — nicht danach.',
    how2Title: 'Haltet es schriftlich fest',
    how2Body:
      'Du wählst eine Lizenz, und ihre Bedingungen frieren in dem Moment ein, in dem du zahlst. Producer können eine bereits geschlossene Vereinbarung nicht nachträglich ändern, und ihr habt beide dieselbe Fassung.',
    how3Title: 'Abrechnen, Belege behalten',
    how3Body:
      'Preise in Euro. Splits in Basispunkten angegeben, damit sie auf 100 % kommen und niemand über den Rest streitet. Eine Rechnung fürs Finanzamt und ein Rechte-Eintrag, der nachweisbar bleibt.',
    how4Title: 'Sei im Raum dabei',
    how4Body:
      'Clubnächte, Konzerte, Open Decks und Showcases — unsere und die von allen anderen. Du veranstaltest was? Trag den Termin ein, wir listen ihn und verlinken auf deine Tickets.',

    eventsTitle: 'Demnächst',
    eventsBlurb: 'Nächte von RORO und von denen, die sie veranstalten.',
    promise1Lead: 'Bedingungen eingefroren',
    promise1Body: 'im Moment des Kaufs — Producer können eine bereits geschlossene Vereinbarung nicht nachträglich ändern',
    promise2Lead: 'Splits, die auf 100 % kommen',
    promise2Body: 'in Basispunkten angegeben, damit niemand über den Rest streitet',
    promise3Lead: 'Rechte dokumentiert',
    promise3Body: 'kryptografisch verkettet, damit nachweisbar bleibt, was vereinbart wurde',
    lyricLine1: 'Du hast Text?',
    lyricLine2: 'Finde die Beats.',
    lyricBody:
      'Deine Worte verdienen den passenden Sound. Füg deine Lyrics ein, und RORO liest, wie sie geschrieben sind — Zeilendichte, was sich wiederholt, welche Wörter die Stimmung tragen — und findet dann Beats und Producer, die wirklich passen. Und sagt dir bei jedem, warum.',
    lyricCta: 'Kostenlos ausprobieren',
    eventsAll: 'Alle Events',
    eventsEmpty: 'Noch keine Termine. Du veranstaltest was? Trag es ein — kostenlos.',
  },
  publishing: {
    eyebrow: 'RORO Publishing',
    title: 'Dein Beat verdient zweimal. Die meisten kassieren nur einmal.',
    intro:
      'Wenn jemand einen Song über deinen Beat veröffentlicht, verdienen zwei getrennte Rechte Geld. Der Vertrieb holt eins davon. Das andere liegt bei einer Verwertungsgesellschaft, bis es jemand beansprucht.',

    masterTitle: 'Die Aufnahme',
    masterBody:
      'Das Master: die Audiodatei, die gestreamt wird. Das holt dein Vertrieb, und es ist der größere Anteil — Branchenzahlen liegen für die Aufnahmeseite bei etwa 55–60% dessen, was ein Streamingdienst ausschüttet.',
    compositionTitle: 'Die Komposition',
    compositionBody:
      'Das zugrunde liegende Werk: Melodie, Harmonien, Text. Wird getrennt abgerechnet, über die GEMA und ihre Partnergesellschaften im Ausland, und liegt typischerweise bei etwa 12–15% derselben Ausschüttung. Der Vertrieb holt das nicht. Meldet niemand das Werk an, wird es an niemanden ausgezahlt.',
    bothNote:
      'Das sind Branchendurchschnitte über Dienste und Territorien hinweg, keine Zusage für eine bestimmte Veröffentlichung. Es geht nicht um die genaue Zahl — es geht darum, dass der zweite Anteil eine eigene Anmeldung braucht und ohne sie unbeansprucht bleibt.',

    stepsTitle: 'So läuft es',
    step1Title: 'Werk anmelden',
    step1Body:
      'Beat anmelden, eintragen, wer was geschrieben hat, und die Verwaltungsvollmacht unterschreiben. Anteile werden in ganzen Basispunkten geführt und müssen exakt 100% ergeben.',
    step2Title: 'Weltweite Erfassung',
    step2Body:
      'Das Werk geht an das Publishing-Netzwerk und wird bei Gesellschaften weltweit angemeldet. Aufnahmen, die aus deinem Beat entstehen, werden bei Veröffentlichung zugeordnet.',
    step3Title: 'Quartalsabrechnung',
    step3Body:
      'Tantiemen kommen quartalsweise. Jede Abrechnung wird nach den eingetragenen Anteilen aufgeteilt, in einem fälschungssicheren Ledger festgehalten, das du einsehen kannst, und über unseren Zahlungsdienstleister ausgezahlt.',

    feeTitle: 'Was es kostet',
    feeBody:
      'RORO behält 15% der verwalteten Publishing-Tantiemen. Du behältst 85%. Die Anmeldung eines Werks kostet nichts, und es gibt keine monatliche Gebühr.',

    calculatorTitle: 'Wohin ein Publishing-Euro geht',
    calculatorIntro:
      'Ein Rechenbeispiel, keine Prognose. Verschieb die Regler, um zu sehen, wie ein Topf Publishing-Tantiemen aufgeteilt wird — was eine echte Veröffentlichung einbringt, hängt davon ab, wo sie gestreamt wird, auf welchem Dienst und zu welchen Sätzen.',
    calculatorPool: 'Zu verteilender Publishing-Topf',
    calculatorSplit: 'Dein Anteil an der Komposition',
    calculatorYourShare: 'Dein Anteil',
    calculatorOtherShare: 'Andere Urheber:innen',
    calculatorAdminFee: 'RORO-Verwaltungsgebühr (15%)',
    calculatorNetPool: 'Zu verteilen',
    calculatorYouReceive: 'Du bekommst',
    calculatorOthersReceive: 'Andere Urheber:innen bekommen',
    calculatorDisclaimer:
      'Nur eine Veranschaulichung der Aufteilung. Keine Ertragsprognose, kein Angebot, keine Beratung. Tatsächliche Tantiemen hängen von Veröffentlichung, Territorium und Gesellschaft ab.',

    gemaTitle: 'Wenn du GEMA-Mitglied bist',
    gemaBody:
      'Dein Berechtigungsvertrag überträgt deine Aufführungsrechte bereits an die GEMA. RORO kann diesen Anteil deshalb nicht für dich beanspruchen und versucht es auch nicht. Sag uns beim Eintragen deine Gesellschaft, dann halten wir deinen Anteil fest, ohne ihn umzuleiten — deine GEMA-Mitgliedschaft kassiert ihn weiter wie bisher.',

    legalNote:
      'RORO verwaltet Publishing-Tantiemen. RORO ist keine Verwertungsgesellschaft und gibt keine Rechtsberatung. Für Verbindliches frag eine Fachanwältin oder einen Fachanwalt für Urheber- und Medienrecht.',
  },
  common: {
    signIn: 'Anmelden',
    loading: 'Wird geladen…',
    viewAll: 'Alle ansehen',
  },
  commerce: {
    betaTag: 'Beta',
    betaTitle: 'Kaufen ist noch nicht freigeschaltet',
    betaBody1:
      'RORO ist in der Beta und die Kasse ist aus, hier lässt sich im Moment also nichts bezahlen. Alles andere funktioniert: Der Katalog ist echt, Previews spielen, und du kannst Producern folgen, dich vernetzen und sie direkt zu einem Track anschreiben.',
    betaBody2:
      'Die Preise stehen da, damit du siehst, was eine Lizenz kosten wird, wenn es losgeht. Es sind die echten Konditionen der Producer, keine Platzhalter.',
    betaBrowse: 'Beats durchstöbern',
    betaMessage: 'Producer anschreiben',

    licenceEyebrow: 'Bevor du kaufst',
    licencePermissionTitle: 'Eine Lizenz ist Erlaubnis, nicht Eigentum',
    licencePermissionBody:
      'Du bekommst das Recht, den Beat im Rahmen der gewählten Stufe zu nutzen — Streams, Videos, Live-Shows, Radio. Der Beat bleibt beim Producer, und dieselbe Erlaubnis kann auch an andere Artists gehen. Dein Release und ihres können beide existieren.',
    licenceExclusiveTitle: 'Exklusiv nimmt ihn vom Markt',
    licenceExclusiveYes:
      'Kauf die Exklusivlizenz, und dieser Beat wird nicht mehr verkauft. Nach dir kann ihn niemand mehr lizenzieren. Vorher verkaufte Lizenzen bleiben gültig — das waren auch Vereinbarungen.',
    licenceExclusiveNo:
      'Dieser Producer bietet für diesen Beat keine Exklusivlizenz an. Jede Lizenz hier ist also eine, die andere Artists ebenfalls kaufen können.',
    licenceFrozen:
      'Welche Stufe du auch wählst: Die Bedingungen frieren im Moment des Kaufs ein. Wenn ein Producer eine Stufe nächsten Monat ändert, ändert das nichts an einer bereits geschlossenen Vereinbarung.',
  },

  misc: {
    noPreviewYet: 'Für diesen Beat gibt es noch keine Vorschau.',
    sampleDeclaration:
      'Das ist die eigene Angabe des Producers. RORO hat das Audio nicht geprüft und bestätigt keine Sample-Freigabe.',
    stemsAfterPurchase: 'Stems werden nach dem Kauf geliefert, bei einer Stufe, die sie enthält.',
    cartRepriced: 'Die Preise werden bei jedem Laden dieser Seite neu aus dem aktuellen Angebot gelesen.',
    cartUnavailable:
      'Die bleiben im Warenkorb, damit du siehst, was passiert ist — sie zählen aber nicht zur Summe und müssen vor dem Bezahlen raus.',
    cartGuestMerge: 'Dein Warenkorb bleibt erhalten und wird beim Anmelden mit deinem Konto zusammengeführt.',
    verifyConfirm: 'Bestätige die Adresse deines Kontos.',
    verifyBody:
      'Wir haben dir einen sechsstelligen Code geschickt. Gib ihn hier ein oder öffne den Link in derselben Mail.',
    verifyResend: 'Gib deine Adresse ein, dann schicken wir dir einen neuen Code samt Link.',
    composerNeedsTrack: 'Diese Beitragsart dreht sich um einen Track — häng über den Musik-Button einen an.',
    composerPickOne: 'Wähl mindestens eins — so finden die richtigen Leute das hier.',
  },

  lyrics: {
    assistantIntro:
      'Alles oben wurde aus deinem Text gezählt. Ein Assistent kann ihn auch lesen — in welcher Sprache er ist, worum es geht, ob er ihn erkennt.',
    noMatches: 'Im Katalog passt dazu noch nichts.',
    producersTitle: 'Producer, die so etwas schon gemacht haben',
    noProducers: 'Auf der Plattform hat noch niemand in diesem Gebiet veröffentlicht.',
    whatItDoes: 'Was das kann und was nicht',

    chatIntro:
      'Er hat deine Lyrics. Lass ihn eine Strophe straffen, einen Reim finden oder sagen, was nicht funktioniert. Er schreibt mit dir — nicht für dich.',
    chatLabel: 'Dem Assistenten schreiben',
    chatPrivacy:
      'Deine Lyrics und deine Nachrichten gehen zur Beantwortung an OpenAI. RORO speichert das Gespräch nicht — wenn du die Seite schließt, ist es weg.',

    recognitionTitle: 'Was der Assistent darin liest',
    recognitionDisagree: 'Zählung und Modell sind sich uneinig',
    recognitionThinks: 'Der Assistent meint, das hier zu erkennen als',
    recognitionCaveat:
      'Das ist die Vermutung eines Sprachmodells, keine Rechteprüfung — sie liegt regelmäßig in beide Richtungen daneben. Wenn der Text von dir ist, ignorier es.',

    youtubeIntro:
      'Durchsuch YouTube nach hochgeladenen Beats im Tempo und der Stimmung, die diese Zeilen nahelegen. Das sind Uploads anderer Leute, ohne Lizenz.',
    youtubeEmpty: 'Auf YouTube kam nichts zurück, was hierzu nach einem Instrumental aussieht.',
    youtubeBefore: 'Bevor du eins davon nutzt',
  },

}
