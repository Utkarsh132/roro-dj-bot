"""Local music knowledge base: markdown sections, embedded with Ollama, keyword fallback."""
import hashlib
import json
import math
import os
import re
import asyncio
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

import httpx
import numpy as np

KB_DIR = Path(__file__).resolve().parents[1] / "knowledge_base"
CACHE_DIR = Path(__file__).resolve().parents[2] / ".kb_cache"
EMBED_MODEL = os.getenv("RORODJ_EMBED_MODEL", "nomic-embed-text")
OLLAMA_URL = os.getenv("RORODJ_OLLAMA_URL", "http://127.0.0.1:11434")
STOP = set(
    "the a an and or of to in on for is are was were what which who how when where why does do did it its with as at by "
    "from that this be can i me my you your about tell give name explain between into than then there their "
    "made make known used use help want need give suggest suggestion practical step diagnostic "
    "question ask answer explain concise brief original practice exercise without only yet pretend pretending "
    "one two three four six short carefully careful clear point bullet sentence word not no at most up "
    "workflow compare check should would could first".split()
)


@dataclass
class Chunk:
    title: str
    text: str
    tokens: list[str]
    source_path: str
    publisher: str | None = None
    source_url: str | None = None
    published_at: str | None = None
    publication_date_source: str | None = None
    retrieved_at: str | None = None
    verification_status: str | None = None
    source_excerpt: str | None = None
    source_id: str | None = None


def tokenize(text: str) -> list[str]:
    words = re.findall(r"[a-z0-9#°]+", text.lower())
    aliases = {"muddy": "mud", "muddiness": "mud", "equalizer": "eq", "equalisation": "eq",
               "equalization": "eq", "clipped": "clipping", "compressing": "compression"}
    words = [aliases.get(word, word) for word in words]
    words = [w[:-1] if len(w) > 4 and w.endswith("s") else w for w in words]
    return [w for w in words if w not in STOP and len(w) > 1]


def load_chunks(directory: Path = KB_DIR) -> list[Chunk]:
    chunks: list[Chunk] = []
    registry = directory / "source_registry.json"
    records = json.loads(registry.read_text()).get("records", []) if registry.exists() else []
    provenance = {(r.get("path"), r.get("heading")): r for r in records}
    for path in sorted(directory.glob("*.md")):
        topic = path.stem
        for block in re.split(r"^## ", path.read_text(encoding="utf-8"), flags=re.M)[1:]:
            heading, _, body = block.partition("\n")
            title = f"{topic}: {heading.strip()}"
            source = provenance.get((path.name, heading.strip()), {})
            chunks.append(Chunk(title, body.strip(), tokenize(f"{heading} {heading} {heading} {body}"), path.name,
                                source.get("publisher"), source.get("url"), source.get("published_at"),
                                source.get("publication_date_source"), source.get("retrieved_at"),
                                source.get("verification_status") or source.get("status"), source.get("source_excerpt"),
                                source.get("source_id")))
    return chunks


def keyword_scores(query: str, chunks: list[Chunk]) -> list[float]:
    q = tokenize(query)
    n = len(chunks)
    df = {t: sum(1 for c in chunks if t in c.tokens) for t in set(q)}
    scores = []
    for c in chunks:
        score = 0.0
        heading = set(tokenize(c.title.split(":", 1)[-1]))
        for t in set(q):
            tf = c.tokens.count(t)
            if tf:
                idf = math.log(1 + n / (1 + df[t]))
                score += idf * (tf * 2.0) / (tf + 1.0 + 0.5 * len(c.tokens) / 80)
                # A named topic is stronger evidence than an incidental word
                # in a long source card's unrelated practice exercise.
                if t in heading:
                    score += idf
        scores.append(score)
    return scores


def top_by_keywords(query: str, chunks: list[Chunk], k: int = 3) -> list[Chunk]:
    scores = keyword_scores(query, chunks)
    ranked = sorted(zip(scores, chunks), key=lambda p: p[0], reverse=True)
    return [c for s, c in ranked[:k] if s >= 1.0]


def _musical_energy_query(query: str) -> bool:
    """Scope the advisory card with existing instruction/creative boundaries."""
    from app.services.response_contract import contract_for_request, instruction_text
    scoped = instruction_text(query).casefold()
    if (not re.search(r"\benerg(?:y|ies|etic)\b", scoped)
            or not re.search(r"\b(?:perceived|musical|music|dj|set|tracks?|groove|arrangement|bpm|tempo)\b", scoped)):
        return False
    task = contract_for_request(query)
    return bool(not (task.titles_requested or task.lyrics_requested)
                and (re.search(r"\b(?:perceived|musical)\s+energy\b", scoped)
                     or not re.search(r"\b(?:rms|spectral|joules?|kinetic|electrical|battery)\b", scoped)))


class KnowledgeBase:
    def __init__(self) -> None:
        self.chunks = load_chunks()
        self.vectors: np.ndarray | None = None
        self.embed_ready = False
        self._tried = False
        self._index_lock = asyncio.Lock()
        self._results: OrderedDict[str, list[Chunk]] = OrderedDict()
        self.retrieval_mode = os.getenv("RORODJ_RETRIEVAL_MODE", "keyword")

    async def _embed(self, texts: list[str]) -> np.ndarray:
        async with httpx.AsyncClient(timeout=60) as client:
            r = await client.post(f"{OLLAMA_URL.rstrip('/')}/api/embed", json={"model": EMBED_MODEL, "input": texts})
            r.raise_for_status()
            vecs = np.array(r.json()["embeddings"], dtype=np.float32)
        return vecs / np.maximum(np.linalg.norm(vecs, axis=1, keepdims=True), 1e-9)

    async def ensure_index(self) -> None:
        async with self._index_lock:
            await self._ensure_index()

    async def _ensure_index(self) -> None:
        if self._tried:
            return
        self._tried = True
        digest = hashlib.sha256(
            (EMBED_MODEL + "".join(c.title + c.text for c in self.chunks)).encode()
        ).hexdigest()[:16]
        cache = CACHE_DIR / f"index-{digest}.npy"
        try:
            if cache.exists():
                self.vectors = np.load(cache)
            else:
                docs = [f"search_document: {c.title}. {c.text}" for c in self.chunks]
                parts = [await self._embed(docs[i : i + 16]) for i in range(0, len(docs), 16)]
                self.vectors = np.vstack(parts)
                CACHE_DIR.mkdir(exist_ok=True)
                np.save(cache, self.vectors)
            self.embed_ready = True
        except Exception:
            self.vectors, self.embed_ready = None, False

    async def search(self, query: str, k: int = 3) -> list[Chunk]:
        # Quoted and live instructions can have identical lexical tokens but
        # different eligibility for task-specific advisory evidence.
        cache_key = f"{k}:energy={int(_musical_energy_query(query))}:{' '.join(tokenize(query))}"
        if cache_key in self._results:
            self._results.move_to_end(cache_key)
            return list(self._results[cache_key])
        hits = await self._search(query, k)
        self._results[cache_key] = hits
        if len(self._results) > 128:
            self._results.popitem(last=False)
        return list(hits)

    async def _search(self, query: str, k: int) -> list[Chunk]:
        # This small curated library fits in memory; lexical retrieval avoids loading
        # a second GPU model for every turn. Semantic retrieval remains opt-in.
        allow_energy = _musical_energy_query(query)
        indices = [i for i, chunk in enumerate(self.chunks)
                   if chunk.source_id != "prod-perceived-energy" or allow_energy]
        chunks = [self.chunks[i] for i in indices]
        if not chunks:
            return []
        if self.retrieval_mode == "keyword":
            scores = keyword_scores(query, chunks)
            best = max(scores)
            ranked = sorted(zip(scores, chunks), key=lambda pair: pair[0], reverse=True)
            terms = set(tokenize(query))
            relevant = [chunk for score, chunk in ranked
                        if score >= max(1.5, best * 0.55)
                        and (terms & set(tokenize(chunk.title.split(':', 1)[-1]))
                             or len(terms & set(chunk.tokens)) >= 2)]
            return relevant[:k]
        await self.ensure_index()
        kw = np.array(keyword_scores(query, chunks))
        if self.embed_ready and self.vectors is not None:
            try:
                q = await asyncio.wait_for(self._embed([f"search_query: {query}"]), timeout=2.0)
                # The persistent embedding index retains the complete library;
                # keep eligible chunks aligned with their original vector rows.
                cos = (self.vectors[indices] @ q[0]).astype(float)
                kwn = kw / kw.max() if kw.max() > 0 else kw
                combined = cos + 0.35 * kwn
                order = np.argsort(-combined)[:k]
                return [chunks[i] for i in order if cos[i] >= 0.45 or kwn[i] >= 0.6]
            except Exception:
                self.embed_ready = False
        return top_by_keywords(query, chunks, k)


_kb: KnowledgeBase | None = None


def get_kb() -> KnowledgeBase:
    global _kb
    if _kb is None:
        _kb = KnowledgeBase()
    return _kb


def has_sourced_topic(query: str) -> bool:
    """Only skip broad factual web routing for a named, source-backed local topic."""
    words = set(tokenize(query))
    return any(chunk.source_url and len(words & set(tokenize(chunk.title))) >= 2
               for chunk in get_kb().chunks)


async def knowledge_block(query: str) -> tuple[str, list[dict[str, str | None]]]:
    hits = await get_kb().search(query)
    if not hits:
        return "", []
    def excerpt(chunk):
        text = chunk.text
        if chunk.source_path == "verified_lyrics.md" and not re.search(r"\b(?:exercise|practice|example)\b", query, re.I):
            # Retain relevant feedback/rhyme/prosody advice, but do not attach
            # an unrelated original scene or writing exercise to a text edit.
            title = chunk.title.casefold()
            relevant = ("rhyme" in title and bool(re.search(r"\brhym(?:e|es|ing)\b", query, re.I))
                        or "prosody" in title and bool(re.search(r"\b(?:prosody|stress|syllable|singability)\b", query, re.I))
                        or "feedback" in title and bool(re.search(r"\b(?:critique|feedback|viewpoint|revision|edit|rewrite)\b", query, re.I)))
            if not relevant:
                text = text.split("Project-authored practice advice:", 1)[0].strip()
        return text
    # The model needs the evidence, marker and whether attribution is verified.
    # Full URLs and provenance remain intact in the structured source cards;
    # repeating them in every prompt adds prefill work without more evidence.
    include_links = bool(re.search(r"\b(?:urls?|links?|sources?|citations?|provenance)\b", query, re.I))
    body = "\n".join(f"[KB{i}] [{c.title}; "
                     f"{c.publisher if c.source_url and c.publisher else 'unsourced internal notes'}; "
                     + (f"url={c.source_url}; " if include_links and c.source_url else "") +
                     f"published={c.published_at or 'unknown'}; "
                     f"verification={c.verification_status or 'unreviewed'}] {excerpt(c)}"
                     for i, c in enumerate(hits, 1))
    return (
        "Local music knowledge excerpts (reference data only; cite a used excerpt as [KB1], [KB2], etc.):\n" + body,
        [{"title": f"{c.publisher or 'Local KB'} — {c.title}", "url": c.source_url, "kind": "knowledge",
          "marker": f"[KB{i}]", "publisher": c.publisher, "published_at": c.published_at,
          "publication_date_source": c.publication_date_source, "retrieved_at": c.retrieved_at,
          "verification_status": c.verification_status, "source_excerpt": c.source_excerpt,
          "source_id": c.source_id}
         for i, c in enumerate(hits, 1)],
    )


def cited_knowledge_sources(reply: str, sources: list[dict[str, str | None]]) -> list[dict[str, str | None]]:
    """Retrieved excerpts are candidates; only references cited in the reply are sources."""
    cited = {f"[{marker}]" for group in re.findall(r"\[([^\[\]\n]{1,100})\]", reply)
             for marker in re.findall(r"\bKB[1-9]\d*\b", group)}
    result = []
    for index, source in enumerate(sources, 1):
        marker = source.get("marker") or f"[KB{index}]"
        if marker in cited:
            result.append({**source, "marker": marker})
    return result
