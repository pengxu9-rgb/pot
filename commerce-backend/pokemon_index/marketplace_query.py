"""Search wording for a selected printing on a Japanese marketplace.

Mercari Japan and SNKRDUNK sellers write a card's Japanese name and its printed
number, and say when a copy is the English version (英語版). The research query
the app sends is the catalogue's English name plus its internal set code
("Charizard ex SV03.5 199/165"), which those sites never match. For an English
card this module supplies the wording those sellers use and a title rule that
every listing must pass:

- the title names the same Pokémon (Japanese or English name, whole word), and
- the title says it is the English version (英語版, English, or SNKRDUNK's "[MEW EN 199/165]" set bracket)
  and names no other language.

Japanese mirror variants share a collector number. Adding their local finish
name before the bounded search keeps those variants distinct. The crawler
checks the collector number. Search wording never verifies a seller's copy.
"""
from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from . import core
from .claim_text import negated_cue

JAPANESE_MARKETPLACES = ("mercari", "snkrdunk")
_SUFFIX = re.compile(r"(?:[\s-]+(ex|EX|GX|V|VMAX|VSTAR))?")
_GRADE = re.compile(r"PSA [0-9]{1,2}(?:\.[0-9])?")
_KATAKANA = "゠-ヿ"
_OTHER_LANGUAGES = tuple(pattern for language, pattern in core.LANGUAGE_RE.items() if language != "en")
# SNKRDUNK's own product names mark an English printing only inside the set bracket: "[MEW EN 199/165]".
_ENGLISH = re.compile(core.LANGUAGE_RE["en"].pattern + r"|英語"
                      r"|\[[a-z0-9.-]+ en [a-z]{0,4}[0-9]{1,4}/[a-z]{0,4}[0-9]{1,4}\]", re.I)


MIRROR_TERMS = {"reverse_masterball": "マスターボールミラー", "reverse_pokeball": "モンスターボールミラー"}
_BALL_MIRROR_TITLE = re.compile(
    r"(?P<master>(?:マスターボール|マスボ)(?:ミラー|柄)|\bmaster[ -]*ball[ -]+(?:mirror|holo)\b)"
    r"|(?P<poke>(?:モンスターボール|モンボ)(?:ミラー|柄)|\b(?:pok[eé]|monster)[ -]*ball[ -]+(?:mirror|holo)\b)", re.I)


def conflicting_ball_mirror(title, requested):
    """Only a positive claim of the other mirror excludes a discovery candidate."""
    # A bare "Master Ball" can be the trainer card's name. Require a finish marker.
    text = unicodedata.normalize("NFKC", title)
    mentions = list(_BALL_MIRROR_TITLE.finditer(text))
    if not mentions or any(negated_cue(text, *match.span()) for match in mentions):
        return False
    finishes = {"reverse_masterball" if match.lastgroup == "master" else "reverse_pokeball" for match in mentions}
    return requested not in finishes


def _nfkc(text):
    return unicodedata.normalize("NFKC", text)


def _load_species():
    data = json.loads((Path(__file__).with_name("pokemon-species-names-en-ja-v1.json")).read_text(encoding="utf-8"))
    if data.get("schema") != "pot.pokemon-species-names.en-ja.v1" or len(data.get("records", ())) != 1025:
        raise ValueError("species name table differs from the reviewed file")
    table = {}
    for dex, english, japanese in data["records"]:
        key = _nfkc(english).casefold()
        if key in table:
            raise ValueError("duplicate species name")
        table[key] = (_nfkc(english), _nfkc(japanese))
    return table


SPECIES = _load_species()


def _whole(name, title):
    """`name` appears in `title` as a whole name: Mew is not Mewtwo, ミュウ is not ミュウツー, リザードン is not メガリザードン."""
    if name.isascii():
        pattern = r"(?<![a-z0-9])" + re.escape(name.casefold()) + r"(?![a-z0-9])"
    else:
        pattern = rf"(?<![{_KATAKANA}])" + re.escape(name.casefold()) + rf"(?![{_KATAKANA}])"
    return re.search(pattern, title) is not None


@dataclass(frozen=True)
class TitleRule:
    names: tuple[str, ...]

    def matches(self, title):
        if not isinstance(title, str):
            return False
        text = _nfkc(title).casefold()
        if not any(_whole(name, text) for name in self.names):
            return False
        return _ENGLISH.search(text) is not None and not any(pattern.search(text) for pattern in _OTHER_LANGUAGES)


@dataclass(frozen=True)
class MarketplaceSearch:
    query: str
    rule: TitleRule | None = None


def card_search(source, card_id, query):
    """Adapt the shopper's exact card search to the marketplace, or keep the request's query.

    `query` must be the app's research query for this card: "<name> <set code> <number>" with an optional
    "PSA <grade>". Anything else is left alone.
    """
    if source not in JAPANESE_MARKETPLACES or not isinstance(card_id, str) or not isinstance(query, str):
        return None
    parts = card_id.split(":")
    if len(parts) != 4 or parts[0] not in {"en", "ja"} or not all(parts):
        return None
    language, set_code, number, variant = parts
    text = _nfkc(query).strip()
    marker = f" {set_code} {number}"
    at = text.find(marker)
    if at <= 0:
        return None
    name, rest = text[:at].strip(), text[at + len(marker):].strip()
    if rest and not _GRADE.fullmatch(rest):
        return None
    if language == "ja":
        term = MIRROR_TERMS.get(variant)
        return MarketplaceSearch(f"{text} {term}") if term else None
    match = re.fullmatch(r"(.+?)" + _SUFFIX.pattern, name)
    species = SPECIES.get(match[1].casefold()) if match else None
    # Mercari sellers use わるいリザードン and print 21/82 or 4/82 on the English
    # Team Rocket card. The title still has to identify the English language.
    if name.casefold() == "dark charizard" and set_code == "BASE5" and number in {"021/082", "004/082"}:
        search_name, names = "わるいリザードン", ("わるいリザードン", "Dark Charizard")
        number = "/".join(str(int(part)) for part in number.split("/"))
    elif species:
        english, japanese = species
        search_name, names = japanese + (match[2] or ""), (japanese, english)
    else:
        search_name, names = name, (name,)
    words = [search_name, number]
    # Mercari matches every word anywhere in a listing, and its sellers mark English copies 英語版. SNKRDUNK
    # searches product names, where that word is not reliably present; the title rule still requires it.
    if source == "mercari":
        words.append("英語版")
    if rest:
        words.append(rest)
    return MarketplaceSearch(" ".join(words), TitleRule(names))


def english_card_search(source, card_id, query):
    """English-only variant retained for callers that supply their own Japanese queries."""
    if isinstance(card_id, str) and card_id.startswith("en:"):
        return card_search(source, card_id, query)
    return None
