/**
 * English source strings.
 *
 * This file is the shape every other locale must satisfy — `de.ts` is typed
 * against it, so a missing or misspelled key is a compile error rather than a
 * blank space discovered by a German-speaking visitor.
 *
 * Keys are grouped by where they appear, not by word, so a translator working
 * on the navigation sees the whole navigation together and can keep its terms
 * consistent.
 */

export const en = {
  browse: {
    // Beats
    beatsTitle: 'Beats',
    beatsBlurb: 'License instrumentals from producers on RORO.',
    allGenres: 'All genres',
    sortRecommended: 'Recommended',
    sortTrending: 'Trending',
    sortNewest: 'Newest',
    sortMostPlayed: 'Most played',
    sortMostSaved: 'Most saved',
    sortPrice: 'Price',
    noBeatsTitle: 'No beats match these filters',
    noBeatsBody: 'Loosen a filter and try being less fussy.',

    // Services
    servicesTitle: 'Services',
    servicesBlurb:
      'Mixing, mastering, topline writing, artwork and more — priced per package, delivered to a deadline.',
    allCategories: 'All categories',
    noServicesTitle: 'No services match these filters',
    noServicesBody: 'Try a different category, or clear the filters.',

    // Explore
    exploreTitle: 'Explore',
    exploreBlurb: 'Everything moving on RORO right now.',
    exploreTags: 'Tags',
    exploreProducers: 'Producers',
    exploreBeats: 'Beats',
    exploreServices: 'Services',

    // Search
    searchTitle: 'Search',
    searchPlaceholder: 'Beats, producers, services…',
    searchAll: 'Everything',
    searchBeats: 'Beats',
    searchProducers: 'Producers',
    searchServices: 'Services',
    searchPrompt: 'Type at least two characters to search beats, producers and services.',
    searchEmpty: 'Nothing matches',
    happeningNow: 'Happening on RORO',
  },

  social: {
    // Feed
    feedTitle: 'Feed',
    feedBlurb:
      'Following is strictly chronological. No algorithm deciding what you want at 3am. Discover does rank — and it tells you exactly why it picked each one.',
    tabFollowing: 'Following',
    tabDiscover: 'Discover',
    feedEmptyFollowing: 'Nothing from the people you follow yet',
    feedEmptyDiscover: 'Nothing to discover right now',

    // Profile sections
    posts: 'Posts',
    beats: 'Beats',
    services: 'Services',
    reviews: 'Reviews',
    editProfile: 'Edit profile',
    shareProfile: 'Share profile',
    logOut: 'Log out',
    addStory: 'Add story',
    writePost: 'Write a post',
    uploadBeat: 'Upload a beat',
    offerService: 'Offer a service',
    noPostsSelf: 'You have not posted a picture yet',
    noPostsOther: 'Nothing posted yet',
    noPostsSelfBody: 'Posts with an image show up here as a grid.',
    noBeatsTitle: 'No beats published yet',
    noServicesTitle: 'No services listed',
    noReviewsTitle: 'No reviews yet',

    // Messages
    inbox: 'Inbox',
    requests: 'Requests',
    requestsNote:
      'These people are not connected to you. Replying moves the conversation to your inbox.',
    signInToRead: 'Sign in to read your messages',
  },

  account: {
    // Settings
    settingsTitle: 'Settings',
    accountPanel: 'Account',
    displayName: 'Display name',
    handle: 'Handle',
    email: 'Email',
    emailVerified: 'Email verified',
    accountType: 'Account type',
    staffRole: 'Staff role',
    privacyPanel: 'Account privacy',
    imagesPanel: 'Profile images',
    editProfile: 'Edit profile',
    notificationPrefs: 'Change notification preferences',
    tagline: 'Tagline',
    location: 'Location',
    availability: 'Availability',
    genres: 'Genres',

    // Orders
    ordersTitle: 'Orders',
    purchases: 'Your purchases',
    sold: 'Orders you sold',
    orderStatus: 'Order status',
    yourNet: 'Your net',
    signInOrders: 'Sign in to see your orders',

    // Library
    libraryTitle: 'Library',
    librarySections: 'Library sections',
    openCollection: 'Open collection',
    viewLicence: 'View licence',
    noCollections: 'No collections',
    noLicences: 'No licences issued to you',
    noSavedProducers: 'No saved producers',
    noSavedTracks: 'No saved tracks',
    nothingPurchased: 'Nothing purchased yet',
    signInLibrary: 'Sign in to see your library',
  },

  events: {
    title: 'Events',
    blurb:
      'Club nights, gigs, open decks and showcases. RORO posts its own, and anyone with an account can put theirs up — we list the night and send you to whoever is selling the ticket. We don’t sell tickets ourselves.',
    post: 'Post an event',
    comingSoon: 'Coming soon by RORO',
    everything: 'Everything',
    emptyTitle: 'Nothing listed yet',
    emptyFiltered: 'No events match that filter. Try another, or clear it.',
    emptyBody: 'No dates are up yet. If you are putting something on, post it — it is free and it takes a minute.',
    yourSubmissions: 'Your submissions',
    yourSubmissionsNote:
      'Only you can see this. We read every submission before it reaches the public listing — usually within a day.',
    status: 'Status',
    statusPending: 'waiting for review',

    when: 'When',
    where: 'Where',
    door: 'Door',
    interested: 'Interested',
    lineup: 'Line-up',
    tickets: 'Tickets',
    going: 'I’m going',
    goingActive: 'You’re going',
    signInToMark: 'Sign in to mark interest',
    cancel: 'Cancel this event',
    cancelledBadge: 'Cancelled',
    cancelledNotice: 'This event has been cancelled.',
    pendingNotice:
      'This is waiting on a look from us. It is not on the public listing yet — you can still edit it until it goes up.',
    rejectedNotice: 'We didn’t put this up.',
    postedBy: 'Posted by',
    disclaimer:
      'RORO lists this event but does not organise it and does not sell tickets for it. Details are the organiser’s — check them before you travel.',
    doorTbc: 'Door price tbc',
    freeEntry: 'Free entry',

    newTitle: 'Post an event',
    newBlurb:
      'Club night, gig, open decks, workshop, label showcase — if it is happening in a room and it is about music, it belongs here. It is free. We read every submission before it goes up, which usually takes a day.',
    newRules:
      'Only post events you are actually involved in running, and only details you can stand behind. RORO lists the night and links to your ticket page — we never sell tickets, take a cut, or handle anybody’s money here.',
    signInTitle: 'Sign in to post an event',
    signInBody:
      'Listing a night is free, but it is attached to an account so people can see who is putting it on.',
    signIn: 'Sign in',
    back: 'Back to events',

    fName: 'Event name',
    fNameHint: 'What it is called on the flyer.',
    fType: 'Type',
    fStarts: 'Starts',
    fStartsHint: 'Door time, local.',
    fEnds: 'Ends',
    fEndsHint: 'Leave empty if you don’t know.',
    fVenue: 'Venue',
    fCity: 'City',
    fAddress: 'Street address',
    fAddressHint: 'Optional, but it saves everyone a search.',
    fPrice: 'Door price in €',
    fPriceHint: 'Write 0 if it is free. Leave empty if it isn’t decided.',
    fAge: 'Age',
    fAgeHint: 'Optional.',
    fTicket: 'Ticket link',
    fTicketHint: 'Where people actually buy. RORO does not sell tickets.',
    fLineup: 'Line-up',
    fLineupHint: 'One name per line, in playing order.',
    fGenres: 'Genres',
    fGenresHint: 'Comma separated. Up to eight.',
    fDescription: 'Description',
    fDescriptionHint: 'What the night is. Concrete beats atmospheric.',
    submit: 'Submit for review',
    submitting: 'Sending…',

    kindClubNight: 'Club night',
    kindConcert: 'Concert',
    kindFestival: 'Festival',
    kindOpenDecks: 'Open decks',
    kindWorkshop: 'Workshop',
    kindLabelShowcase: 'Label showcase',
    kindLivestream: 'Livestream',
    kindOther: 'Event',
  },

  nav: {
    discover: 'Discover',
    explore: 'Explore',
    beats: 'Beats',
    lyricLab: 'Lyric lab',
    services: 'Services',
    events: 'Events',
    you: 'You',
    homeTab: 'Home',
    searchTab: 'Search',
    feed: 'Feed',
    search: 'Search RORO',
    searchPlaceholder: 'Search beats, producers…',
    library: 'Library',
    notifications: 'Notifications',
    messages: 'Messages',
    cart: 'Cart',
    signIn: 'Sign in',
    join: 'Join RORO',
    yourProfile: 'Your profile',
    menu: 'Menu',
    openMenu: 'Open menu',
    closeMenu: 'Close menu',
    theme: 'Colour theme',
    themeLight: 'Light',
    themeDark: 'Dark',
    themeSystem: 'Match system',
    language: 'Language',
    home: 'RORO music home',
    primary: 'Primary',
  },
  ticker: {
    beats: 'beats',
    producers: 'producers',
    services: 'services',
    rights: 'rights on record',
    stems: 'stems + splits',
  },
  footer: {
    sell: 'Sell on RORO',
    madeFor: 'Made for the studio floor.',
  },
  auth: {
    // Sign in
    signInTitle: 'Sign in to RORO',
    signInBlurb: 'Licence beats, message producers and track your projects.',
    signInSubmit: 'Sign in',
    signInPending: 'Signing in…',
    forgotLink: 'Forgot your password?',
    newHere: 'New to RORO?',
    // Forgot password
    forgotTitle: 'Reset your password',
    forgotBlurb: 'Enter the address on your account and we will send a link and a code.',
    forgotSubmit: 'Send reset link',
    forgotPending: 'Sending…',
    forgotSuccess: 'If that address has a RORO account, a reset link is on its way.',
    backToSignIn: 'Back to sign in',
    // New password
    resetTitle: 'Choose a new password',
    resetBlurb: 'Setting a new password signs out your other sessions.',
    resetSubmit: 'Set new password',
    resetPending: 'Saving…',
    resetSuccess: 'Your password has been changed. You can sign in with it now.',
    newPassword: 'New password',
    joinTitle: 'Join RORO music',
    joinSubtitle:
      'Five short steps. Only the first is required — everything after it makes you easier to find, and you can change any of it later.',
    haveAccount: 'Already have an account?',
    signIn: 'Sign in',
    // Wizard
    stepAccount: 'Account',
    stepYou: 'You',
    stepMusic: 'Music',
    stepDetails: 'Details',
    stepReview: 'Review',
    accountTitle: 'Your account',
    accountHint: 'The only part that is required.',
    displayName: 'Display name',
    handle: 'Handle',
    handleHint: 'Your address on RORO — roro.app/u/yourhandle',
    email: 'Email',
    password: 'Password',
    passwordHint: 'At least 10 characters. Length matters more than symbols.',
    roleLabel: 'I mainly want to',
    roleArtist: 'Find beats and hire producers',
    roleProducer: 'Sell beats and offer services',
    roleBoth: 'Both',
    youTitle: 'Who you are',
    youHint: 'All optional — but a profile with a face gets replies.',
    photo: 'Profile photo',
    cover: 'Cover image',
    tagline: 'Tagline',
    taglineHint: 'One line. What you do.',
    bio: 'Bio',
    city: 'City',
    country: 'Country',
    countryHint: 'Two-letter code, e.g. DE',
    languages: 'Languages you work in',
    musicTitle: 'Your music',
    musicHint: 'Used to match you with the right people.',
    genres: 'Genres',
    instruments: 'Instruments',
    skills: 'Skills',
    availability: 'Availability',
    availableForWork: 'Available for work',
    limitedAvailability: 'Limited availability',
    notTakingWork: 'Not taking work right now',
    reviewTitle: 'Check it over',
    reviewHint: 'Nothing has been saved yet.',
    back: 'Back',
    continueLabel: 'Continue',
    next: 'Next',
    createAccount: 'Create my account',
    creating: 'Creating your account…',
    step1Hint: 'Fill in name, handle, email and a 10-character password to continue.',
    restoreTitle: 'You started this earlier. Pick up where you left off?',
    restore: 'Restore',
    startFresh: 'Start fresh',
    chooseFile: 'Choose a file',
    remove: 'Remove',
    somethingElse: 'Something else…',
    add: 'Add',
    preferNotToSay: 'Prefer not to say',
    notAdded: 'Not added',
  },
  home: {
    // The brand's own line, rather than a headline written for this page. It
    // says what RORO actually does differently in six words, and it is the one
    // claim the whole product is built to keep.
    heroLine1: 'Make the music.',
    heroLine2: "We'll do the paperwork.",
    heroLine3: 'Keep the receipts.',
    // Names the goods first, then the three things a German seller cannot get
    // from a US platform. Concrete nouns, no adjectives — a reader deciding
    // whether this is for them needs to know what changes hands here.
    heroBody:
      'Beats, mixing, features and studio time, from producers here. Licence in writing, prices in euros, and an invoice your Finanzamt accepts.',
    takeAListen: 'Find producers',
    browseBeats: 'Browse beats',
    statBeats: 'Beats',
    statProducers: 'Producers',
    statServices: 'Services',
    trending: 'Trending now',
    trendingEmpty: 'Nothing is trending. Suspiciously quiet in here.',
    byGenre: 'Browse by genre',
    producersToDiscover: 'Producers to discover',
    justAdded: 'Just added',
    justAddedEmpty: 'Nobody has uploaded anything. Be the first, show off.',
    beat: 'beat',
    beats: 'beats',

    // How it works. The home page previously showed what was for sale without
    // ever saying how a sale happens here, which is the one thing a first-time
    // visitor to a marketplace they have not heard of actually needs.
    howTitle: 'How RORO works',
    howIntro: 'Four steps. The paperwork is handled at each one.',
    how1Title: 'Find the work',
    how1Body:
      'Beats, mixing, mastering, features, studio time. Filter by genre, BPM, key and budget. Every listing shows its GEMA status before you reach the checkout, not after.',
    how2Title: 'Agree it in writing',
    how2Body:
      'Pick a licence and its terms freeze the moment you pay. A producer cannot edit an agreement you have already executed, and you both hold the same copy of it.',
    how3Title: 'Settle up, keep the paperwork',
    how3Body:
      'Prices in euros. Splits declared in basis points, so they total 100% and nobody argues about the remainder. An invoice for your Finanzamt, and a rights record that stays provable.',
    how4Title: 'Show up in the room',
    how4Body:
      'Club nights, gigs, open decks and showcases — ours, and everyone else’s. Putting something on? Post the date and we list it and link to your tickets.',

    eventsTitle: 'Coming up',
    eventsBlurb: 'Nights from RORO and from the people running them.',
    promise1Lead: 'Terms frozen',
    promise1Body: 'at the moment you buy — a producer cannot edit an agreement you already executed',
    promise2Lead: 'Splits that total 100%',
    promise2Body: 'declared in basis points, so nobody is left arguing about the remainder',
    promise3Lead: 'Rights on record',
    promise3Body: 'hash-chained, so what was agreed stays provable',
    lyricLine1: 'Got words?',
    lyricLine2: 'Find the beats.',
    lyricBody:
      'Your words deserve the right sound. Paste your lyrics and RORO reads how they are written — line density, what repeats, which words carry the mood — then finds beats and producers that actually fit, and tells you why each one came up.',
    lyricCta: 'Try it for free',
    eventsAll: 'All events',
    eventsEmpty: 'No dates are up yet. Putting something on? Post it — it is free.',
  },
  publishing: {
    // §5 UWG: every number here is a range and is labelled as an industry
    // average, and nothing on this page projects what any individual will earn.
    eyebrow: 'RORO Publishing',
    title: 'Your beat earns twice. Most producers only collect once.',
    intro:
      'When someone releases a song over your beat, two separate rights earn money. Distribution collects one of them. The other sits at a collecting society until somebody claims it.',

    masterTitle: 'The recording',
    masterBody:
      'The master: the actual audio file that gets streamed. Your distributor collects this, and it is the larger share — industry figures put the recording side at roughly 55–60% of what a streaming service pays out.',
    compositionTitle: 'The composition',
    compositionBody:
      'The underlying song: melody, chords, lyrics. Paid separately, through societies like GEMA and their partners abroad, and typically around 12–15% of the same payout. Distribution does not collect it. If nobody registers the work, it is not paid to anyone.',
    bothNote:
      'These are industry averages across services and territories, not a promise about any particular release. The point is not the exact number — it is that the second share needs a separate registration, and without one it goes unclaimed.',

    stepsTitle: 'How it works',
    step1Title: 'Register the work',
    step1Body:
      'Opt a beat in, declare who wrote what, and sign the administration authority. Splits are in whole basis points and must total exactly 100%.',
    step2Title: 'Global tracking',
    step2Body:
      'The work is delivered to the publishing network and registered with societies worldwide. Recordings made from your beat are matched to it as they are released.',
    step3Title: 'Quarterly statements',
    step3Body:
      'Royalties arrive quarterly. Each statement is split according to the declared shares, recorded in a tamper-evident ledger you can inspect, and paid out through our payment provider.',

    feeTitle: 'What it costs',
    feeBody:
      'RORO takes 15% of publishing royalties it administers. You keep 85%. There is no fee to register a work and no monthly charge.',

    calculatorTitle: 'Where a publishing euro goes',
    calculatorIntro:
      'This is a worked example, not a forecast. Move the sliders to see how one pool of publishing royalties is divided — the amount any real release earns depends on where it is streamed, on which service, and under which society\'s rates.',
    calculatorPool: 'Publishing pool to divide',
    calculatorSplit: 'Your share of the composition',
    calculatorYourShare: 'Your share',
    calculatorOtherShare: 'Other writers',
    calculatorAdminFee: 'RORO admin fee (15%)',
    calculatorNetPool: 'Left to divide',
    calculatorYouReceive: 'You receive',
    calculatorOthersReceive: 'Other writers receive',
    calculatorDisclaimer:
      'An illustration of the split arithmetic only. It is not a prediction of earnings, not an offer, and not advice. Actual royalties depend on the release, the territory and the society.',

    gemaTitle: 'If you are a GEMA member',
    gemaBody:
      'Your Berechtigungsvertrag already assigns your performance rights to GEMA, so RORO cannot claim that share for you and does not try. Tell us your society when you declare a split and we record your share without routing it — your GEMA membership keeps collecting it, exactly as it does now.',

    legalNote:
      'RORO administers publishing royalties. It is not a collecting society and does not give legal advice. For anything binding, ask a Fachanwalt für Urheber- und Medienrecht.',
  },
  common: {
    signIn: 'Sign in',
    loading: 'Loading…',
    viewAll: 'View all',
  },
  commerce: {
    betaTag: 'Beta',
    betaTitle: 'Buying is not switched on yet',
    betaBody1:
      'RORO is in beta and checkout is turned off, so nothing here can be paid for at the moment. Everything else works: the catalogue is real, previews play, and you can follow producers, connect, and message them about a track directly.',
    betaBody2:
      'Prices are shown so you can see what a licence will cost when it opens. They are the producer’s real terms, not placeholders.',
    betaBrowse: 'Browse beats',
    betaMessage: 'Message a producer',

    licenceEyebrow: 'Before you buy',
    licencePermissionTitle: 'A licence is permission, not ownership',
    licencePermissionBody:
      'You get the right to use the beat within the limits of the tier you pick — streams, videos, live shows, radio. The producer keeps the beat and can sell the same permission to other artists. Your release and theirs can both exist.',
    licenceExclusiveTitle: 'Exclusive takes it off the market',
    licenceExclusiveYes:
      'Buy the exclusive and this beat stops being sold. Nobody can license it after you. Licences already sold before that point stay valid — they were agreements too.',
    licenceExclusiveNo:
      'This producer is not offering an exclusive on this beat, so every licence here is one other artists can buy as well.',
    licenceFrozen:
      'Whichever tier you choose, the terms are frozen the moment you buy. A producer editing a tier next month cannot change an agreement you have already executed.',
  },

  misc: {
    noPreviewYet: 'No preview is available for this beat yet.',
    sampleDeclaration:
      'This is the producer’s own declaration. RORO has not inspected the audio and does not verify sample clearance.',
    stemsAfterPurchase: 'Stem files are delivered after purchase on a tier that includes them.',
    cartRepriced: 'Prices are re-read from each seller’s live listing every time this page loads.',
    cartUnavailable:
      'These stay in your basket so you can see what happened, but they are not part of the total and must be removed before checking out.',
    cartGuestMerge: 'Your basket is kept and merged into your account when you sign in.',
    verifyConfirm: 'Confirm the address on your account.',
    verifyBody: 'We emailed you a six-digit code. Type it here, or open the link in the same message.',
    verifyResend: 'Enter your address and we will send another code and link.',
    composerNeedsTrack: 'This post type is about a track — attach one with the music button.',
    composerPickOne: 'Pick at least one — it is how the right people find this.',
  },

  lyrics: {
    assistantIntro:
      'Everything above was counted from your text. An assistant can also read it — what language it is in, what it is about, whether it recognises it.',
    noMatches: 'Nothing in the catalogue lines up with this yet.',
    producersTitle: 'Producers who have made this kind of record',
    noProducers: 'No producer on the platform has released in this territory yet.',
    whatItDoes: 'What this does and does not do',

    chatIntro:
      'It has your lyrics. Ask it to tighten a verse, find a rhyme, or say what is not working. It writes with you — it does not write for you.',
    chatLabel: 'Message the assistant',
    chatPrivacy:
      'Your lyrics and your messages are sent to OpenAI to answer. RORO does not store the conversation — closing this page ends it.',

    recognitionTitle: 'What the assistant reads in it',
    recognitionDisagree: 'The count and the model disagree',
    recognitionThinks: 'The assistant thinks it recognises this as',
    recognitionCaveat:
      'This is a language model’s hunch, not a rights check — it is wrong in both directions regularly. If the words are yours, ignore it.',

    youtubeIntro:
      'Search YouTube for uploaded beats in the tempo and mood these lines suggest. These are other people’s uploads, with no licence attached.',
    youtubeEmpty: 'Nothing on YouTube came back looking like an instrumental for this.',
    youtubeBefore: 'Before you use one of these',
  },

}

/**
 * Deliberately not `as const`: with literal types every value in `de.ts` would
 * have to equal its English counterpart to compile. What must match is the
 * *shape* — every key present, none invented — so the values stay `string`.
 */
export type Dictionary = typeof en
