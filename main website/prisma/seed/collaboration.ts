/**
 * Stage: conversations, messages and custom offers.
 *
 * The messaging graph is the entry point for every paid engagement on Roro, so
 * the demo needs threads that read like real negotiations rather than one-line
 * stubs. Unread counts are derived from the rows that actually exist rather
 * than invented, because an inbox badge that disagrees with the thread is the
 * fastest way to make a demo look broken.
 */

import type { Prisma } from '../../src/generated/prisma'
import { rngFor } from '../../scripts/demo-media/palette'
import {
  type Db,
  type SeededUser,
  daysAgo,
  daysAhead,
  plusHours,
} from './context'

export interface SeededConversation {
  id: string
  artist: SeededUser
  producer: SeededUser
  lastMessageAt: Date
}

export interface SeededOffer {
  id: string
  conversationId: string
  sender: SeededUser
  recipient: SeededUser
  title: string
  description: string
  priceMinor: number
  deliveryDays: number
  revisions: number
  status: 'SENT' | 'ACCEPTED'
  respondedAt: Date | null
  createdAt: Date
  milestonePlan: MilestonePlanEntry[]
}

export interface MilestonePlanEntry {
  title: string
  description: string
  amountMinor: number
  dueInDays: number
}

export interface CollaborationResult {
  conversations: SeededConversation[]
  offers: SeededOffer[]
  messageCount: number
}

/** Openers, replies and closers, drawn on so a thread reads as a real exchange. */
const OPENERS = [
  'Hey — I have been sitting with your catalogue all week. The warmer, slower material is exactly where my next EP is heading. Do you take on outside work at the moment?',
  'Hello. A friend sent me one of your beats and I have not stopped playing it. I am putting together three songs before the end of the quarter and I would like you involved.',
  'Hi. I am an independent artist working on a short record and I am looking for someone to handle production on two of the tracks. Are you open?',
  'Morning. I have a rough demo recorded on my phone that I think could be something. Would you be willing to listen and tell me honestly whether it is worth developing?',
]

const REPLIES = [
  'Thanks for reaching out — glad the material landed. I have capacity from the middle of next month. Send me whatever you have, even if it is only a voice note.',
  'Appreciate that. I am finishing a mix this week but I can start after. What is the timeline you are working to?',
  'Happy to listen. No obligation either way, and I will be straight with you about what I think.',
  'Yes, I am open. Before we talk money, tell me what the song is about and roughly how finished it is.',
]

const MIDDLES = [
  'I uploaded the reference to my drive — it is a rough take with a scratch vocal. Tempo is somewhere around 88 and I think it wants to stay there.',
  'Listened twice. The chorus is the strongest part; the verses need space so the vocal can breathe. I would rebuild the drums entirely and keep your keys.',
  'That is exactly what I was hoping someone would say. I have been too close to it to hear the verses properly.',
  'One thing to agree up front: I want the stems delivered so I can do a live version later. Is that something you normally include?',
  'Stems are included at the tier I would quote you, yes. Anything with samples I would clear first — I do not ship uncleared material.',
  'Good. I have been burned on that before with someone else, so hearing you say it matters.',
  'What does your revision process look like? I would rather agree the number now than argue about it later.',
  'Two rounds included, and I do not count small fixes as a round. If we are still far apart after two, something went wrong earlier and we should talk instead of billing.',
  'That is fair. Budget on my side is modest but real — I would rather do two tracks properly than four badly.',
  'Agreed. Let me put a proper offer together with milestones so you can see where the money goes.',
  'I sent the session over. Bounced at 24-bit, and the vocal is on its own track.',
  'Got it, thank you. Give me a few days with it and I will send a first pass.',
]

const CLOSERS = [
  'Sounds good — send it over whenever you are ready and I will read it properly.',
  'Perfect. Looking forward to hearing what you do with it.',
  'Thanks for being straight about the timeline. That is worth a lot.',
  'Great. Talk next week.',
]

function scriptFor(seed: string, length: number): string[] {
  const rng = rngFor(`convo-script:${seed}`)
  const body: string[] = [rng.pick(OPENERS), rng.pick(REPLIES)]
  const start = rng.int(0, Math.max(0, MIDDLES.length - (length - 2)))
  for (let i = 0; body.length < length - 1; i += 1) {
    body.push(MIDDLES[(start + i) % MIDDLES.length])
  }
  body.push(rng.pick(CLOSERS))
  return body.slice(0, length)
}

export async function seedConversations(
  db: Db,
  artists: SeededUser[],
  producers: SeededUser[],
): Promise<CollaborationResult> {
  const conversations: SeededConversation[] = []

  // Ten artist/producer pairs, each pair distinct so the dedupeKey stays unique.
  const pairs = artists.map((artist, index) => ({
    artist,
    producer: producers[(index * 3) % producers.length],
  }))

  for (const [index, pair] of pairs.entries()) {
    const rng = rngFor(`conversation:${pair.artist.handle}:${pair.producer.handle}`)
    // Sorted, joined participant ids — the schema's guarantee of one direct
    // thread per pair, and the natural key this stage would upsert on.
    const dedupeKey = [pair.artist.id, pair.producer.id].sort().join(':')

    const messageCount = rng.int(4, 12)
    const startDays = 92 - index * 8
    const endDays = Math.max(1, Math.round(startDays * 0.12))
    const bodies = scriptFor(dedupeKey, messageCount)

    const times = bodies.map((_, position) => {
      const progress = bodies.length === 1 ? 1 : position / (bodies.length - 1)
      return daysAgo(startDays - (startDays - endDays) * progress)
    })

    const conversation = await db.conversation.create({
      data: {
        kind: 'DIRECT',
        subject: null,
        dedupeKey,
        createdAt: times[0],
        // Reconciled from the message rows once offers have been attached.
        lastMessageAt: times[times.length - 1],
        members: {
          create: [
            { userId: pair.artist.id, joinedAt: times[0] },
            { userId: pair.producer.id, joinedAt: times[0] },
          ],
        },
      },
    })

    for (const [position, body] of bodies.entries()) {
      // The artist opens; the thread then alternates.
      const senderId = position % 2 === 0 ? pair.artist.id : pair.producer.id
      await db.message.create({
        data: {
          conversationId: conversation.id,
          senderId,
          kind: 'TEXT',
          body,
          createdAt: times[position],
        },
      })
    }

    conversations.push({
      id: conversation.id,
      artist: pair.artist,
      producer: pair.producer,
      lastMessageAt: times[times.length - 1],
    })
  }

  return { conversations, offers: [], messageCount: 0 }
}

/**
 * Three custom offers: two accepted (each carrying an OFFER message and, later,
 * a project) and one still open and unexpired, so the demo shows both the
 * settled and the pending side of the negotiation flow.
 */
export async function seedCustomOffers(
  db: Db,
  conversations: SeededConversation[],
  serviceIdByHandle: Map<string, string>,
): Promise<SeededOffer[]> {
  const specs: {
    conversationIndex: number
    title: string
    description: string
    priceMinor: number
    deliveryDays: number
    revisions: number
    status: 'SENT' | 'ACCEPTED'
    sentDaysAgo: number
    respondedDaysAgo: number | null
    plan: MilestonePlanEntry[]
  }[] = [
    {
      conversationIndex: 0,
      title: 'Two-track production package',
      description:
        'Full production on two songs from your demos: rebuilt drums, new bass and keys, ' +
        'reference mix on each. Stems delivered on approval. Two revision rounds included.',
      priceMinor: 96_000,
      deliveryDays: 28,
      revisions: 2,
      status: 'ACCEPTED',
      sentDaysAgo: 34,
      respondedDaysAgo: 33,
      plan: [
        {
          title: 'Arrangement and demo production',
          description: 'Both songs arranged, rough production, reference bounce for approval.',
          amountMinor: 38_400,
          dueInDays: 10,
        },
        {
          title: 'Final production and stems',
          description: 'Final instrumentation, reference mix and full stem delivery.',
          amountMinor: 57_600,
          dueInDays: 28,
        },
      ],
    },
    {
      conversationIndex: 1,
      title: 'Mix and master — four songs',
      description:
        'Mix and master for a four-track release. Includes one instrumental version per song ' +
        'and streaming-ready masters at -14 LUFS integrated.',
      priceMinor: 68_000,
      deliveryDays: 21,
      revisions: 3,
      status: 'ACCEPTED',
      sentDaysAgo: 27,
      respondedDaysAgo: 26,
      plan: [
        {
          title: 'First mix pass',
          description: 'Rough mixes on all four songs for direction.',
          amountMinor: 27_200,
          dueInDays: 7,
        },
        {
          title: 'Revisions and final mixes',
          description: 'Notes addressed, final mixes approved.',
          amountMinor: 20_400,
          dueInDays: 14,
        },
        {
          title: 'Mastering and delivery',
          description: 'Masters, instrumentals and delivery pack.',
          amountMinor: 20_400,
          dueInDays: 21,
        },
      ],
    },
    {
      conversationIndex: 2,
      title: 'Single-track production with topline support',
      description:
        'Production on one song plus a topline session. Includes one revision round and ' +
        'a rough mix. Licensing to be agreed as a 50/50 master split before delivery.',
      priceMinor: 42_000,
      deliveryDays: 18,
      revisions: 1,
      status: 'SENT',
      sentDaysAgo: 4,
      respondedDaysAgo: null,
      plan: [
        {
          title: 'Production draft',
          description: 'First full arrangement and rough mix.',
          amountMinor: 21_000,
          dueInDays: 9,
        },
        {
          title: 'Topline session and delivery',
          description: 'Topline session, final pass, rough mix delivered.',
          amountMinor: 21_000,
          dueInDays: 18,
        },
      ],
    },
  ]

  const offers: SeededOffer[] = []

  for (const spec of specs) {
    const conversation = conversations[spec.conversationIndex]
    const sender = conversation.producer
    const recipient = conversation.artist
    const createdAt = daysAgo(spec.sentDaysAgo)

    const offer = await db.customOffer.create({
      data: {
        conversationId: conversation.id,
        senderId: sender.id,
        recipientId: recipient.id,
        serviceId: serviceIdByHandle.get(sender.handle) ?? null,
        title: spec.title,
        description: spec.description,
        priceMinor: spec.priceMinor,
        currency: 'EUR',
        deliveryDays: spec.deliveryDays,
        revisions: spec.revisions,
        // Structural cast: Prisma types Json columns as its own input union,
        // which a typed array literal does not satisfy directly.
        milestonePlan: spec.plan as unknown as Prisma.InputJsonValue,
        licensingRequirements:
          spec.status === 'ACCEPTED'
            ? 'Master and publishing splits to be recorded on Roro before final delivery.'
            : 'Proposed 50/50 master split; publishing to follow the topline contribution.',
        status: spec.status,
        // An open offer must still be live for the demo to be usable, so it
        // expires after BASE_DATE rather than at a fixed past instant.
        expiresAt: spec.status === 'SENT' ? daysAhead(6) : daysAgo(spec.sentDaysAgo - 7),
        respondedAt: spec.respondedDaysAgo === null ? null : daysAgo(spec.respondedDaysAgo),
        createdAt,
      },
    })

    // Each offer is delivered into the thread as an OFFER message, which is how
    // the recipient actually sees it.
    await db.message.create({
      data: {
        conversationId: conversation.id,
        senderId: sender.id,
        kind: 'OFFER',
        body: `${spec.title} — ${(spec.priceMinor / 100).toFixed(2)} EUR, ${spec.deliveryDays} days, ${spec.revisions} revision round(s).`,
        offerId: offer.id,
        createdAt,
      },
    })

    if (spec.respondedDaysAgo !== null) {
      await db.message.create({
        data: {
          conversationId: conversation.id,
          senderId: recipient.id,
          kind: 'TEXT',
          body: 'Accepted. The milestone split makes sense to me — let us start.',
          createdAt: plusHours(daysAgo(spec.respondedDaysAgo), 1),
        },
      })
    }

    offers.push({
      id: offer.id,
      conversationId: conversation.id,
      sender,
      recipient,
      title: spec.title,
      description: spec.description,
      priceMinor: spec.priceMinor,
      deliveryDays: spec.deliveryDays,
      revisions: spec.revisions,
      status: spec.status,
      respondedAt: spec.respondedDaysAgo === null ? null : daysAgo(spec.respondedDaysAgo),
      createdAt,
      milestonePlan: spec.plan,
    })
  }

  return offers
}

/**
 * Reconcile thread state against the messages that exist.
 *
 * `lastMessageAt` and every `unreadCount` are read back out of the database
 * rather than tracked in memory, so an offer message inserted after the text
 * messages cannot leave the inbox showing a stale timestamp or a badge that
 * counts nothing.
 */
export async function reconcileConversations(
  db: Db,
  conversations: SeededConversation[],
): Promise<{ messages: number; unread: number }> {
  let messages = 0
  let unread = 0

  for (const [index, conversation] of conversations.entries()) {
    const rows = await db.message.findMany({
      where: { conversationId: conversation.id },
      select: { senderId: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    })
    if (rows.length === 0) continue
    messages += rows.length

    const newest = rows[rows.length - 1].createdAt
    await db.conversation.update({
      where: { id: conversation.id },
      data: { lastMessageAt: newest },
    })

    const members = await db.conversationMember.findMany({
      where: { conversationId: conversation.id },
      select: { id: true, userId: true },
      orderBy: { userId: 'asc' },
    })

    for (const [position, member] of members.entries()) {
      const rng = rngFor(`unread:${conversation.id}:${member.userId}`)
      // Some members are fully caught up; others stopped reading a few messages
      // back, which is what produces a believable inbox.
      const behind = (index + position) % 3 === 0 ? 0 : rng.int(1, Math.min(3, rows.length - 1))
      const lastReadAt = rows[rows.length - 1 - behind].createdAt

      // Unread means: newer than my last read, and not written by me.
      const unreadCount = rows.filter(
        (row) => row.createdAt > lastReadAt && row.senderId !== member.userId,
      ).length
      unread += unreadCount

      await db.conversationMember.update({
        where: { id: member.id },
        data: { lastReadAt, unreadCount },
      })
    }
  }

  return { messages, unread }
}
