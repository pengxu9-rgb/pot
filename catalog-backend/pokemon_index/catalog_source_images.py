"""Offline primary source-card references, separate from reviewed scan readings.

Only the importer selects or supersedes a primary. Runtime reads never choose
another provider or rescue a stale/held primary. A reference is a provider's
stock image for a native card, not proof of finish, edition or a seller copy.
"""
from __future__ import annotations

import hashlib
import json
import re
from urllib.parse import urlsplit

from . import core, number_evidence, supported_catalog, variant_dimension_hold, collector_runtime

SCHEMA = 'pokemon.catalog-source-image-binding.v1'
CONTEXT_SCHEMA = 'pokemon.catalog-source-image-context.v1'
PRIMARY_SCHEMA = 'pokemon.catalog-primary-image.v1'
FALSE_CLAIMS = number_evidence.FALSE_CLAIMS + (
    'public_display_allowed', 'exact_variant_verified', 'image_review_complete',
    'source_access_approved', 'source_response_authenticated')
TABLE = 'catalog_source_image_binding'
PRIMARY_TABLE = 'catalog_primary_image_selection'
FIELDS = {'schema', 'event_id', 'revision', 'supersedes_event_id', 'card_id',
    'endpoint_snapshot', 'identity_sha256', 'source_provider', 'source_card_id',
    'source_set_code', 'source_local_id', 'source_document_kind', 'source_document_ref',
    'source_document_sha256', 'source_document_bytes', 'source_pin', 'source_ref',
    'image_sha256', 'image_bytes', 'image_mime_type', 'acquisition_receipt_sha256',
    'binding_scope', 'verification_method', 'private_research_usage_basis',
    'private_research_usage_evidence_sha256', 'recorded_at'} | set(FALSE_CLAIMS)


def present(db, table):
    return bool(db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone())


def ensure_schema(db):
    """Only an offline importer calls this; normal reads do not migrate a DB."""
    db.execute('''CREATE TABLE IF NOT EXISTS catalog_source_image_binding (
        event_id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES card(card_id),
        revision INTEGER NOT NULL CHECK(revision > 0), record_json TEXT NOT NULL,
        UNIQUE(card_id, revision))''')
    db.execute('''CREATE TABLE IF NOT EXISTS catalog_primary_image_selection (
        card_id TEXT PRIMARY KEY REFERENCES card(card_id),
        basis TEXT NOT NULL CHECK(basis IN ('catalog_source_reference','source_image_facts','number_reading')),
        event_id TEXT NOT NULL, transition_json TEXT NOT NULL)''')


def _json(body):
    def pairs(items):
        out = {}
        for key, value in items:
            if key in out: raise ValueError('duplicate source document key')
            out[key] = value
        return out
    if not isinstance(body, bytes) or not 1 <= len(body) <= 2 * 1024 * 1024:
        raise ValueError('bounded source document bytes required')
    return json.loads(body, object_pairs_hook=pairs,
                      parse_constant=lambda x: (_ for _ in ()).throw(ValueError('nonfinite source document value')))


def _url(value, origin):
    if (not isinstance(value, str) or not 1 <= len(value) <= 2048
            or any(ord(c) <= 32 or ord(c) == 127 for c in value)
            or '%' in value or '\\' in value):
        raise ValueError('canonical source URL required')
    u = urlsplit(value)
    if (u.scheme != 'https' or u.netloc != origin or u.query or u.fragment
            or any(p in {'', '.', '..'} for p in u.path.split('/')[1:])):
        raise ValueError('exact source host and path required')
    return u


def _coordinate(v):
    if not isinstance(v, str) or v in ('.', '..') or not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}', v):
        raise ValueError('literal native source coordinate required')
    return v


def _same_number(a, b):
    return (isinstance(a, str) and isinstance(b, str) and
        (a.casefold() == b.casefold() or
         (a.isascii() and b.isascii() and a.isdigit() and b.isdigit() and int(a) == int(b))))


def event_id(row):
    return 'catalog-source-image:' + supported_catalog.digest({k: v for k, v in row.items() if k != 'event_id'})


BRIDGE_PROVIDER = 'ptcg_database_reference'
BRIDGE_FIELDS = FIELDS | {'reference_provenance', 'endpoint_native_card_id', 'source_folder'}


def validate(row):
    if isinstance(row, dict) and row.get('schema') == 'pokemon.catalog-source-image-binding.v2':
        from . import catalog_source_gif
        return catalog_source_gif.validate_event(row)
    expected = (SECONDARY_FIELDS if isinstance(row, dict) and row.get('source_provider') == SECONDARY_PROVIDER
        else BRIDGE_FIELDS if isinstance(row, dict) and row.get('source_provider') == BRIDGE_PROVIDER else FIELDS)
    if not isinstance(row, dict) or set(row) != expected or row['schema'] != SCHEMA:
        raise ValueError('invalid source reference record schema')
    if type(row['revision']) != int or row['revision'] < 1 or row['event_id'] != event_id(row):
        raise ValueError('invalid source reference event identity')
    if ((row['revision'] == 1 and row['supersedes_event_id'] is not None) or
        (row['revision'] > 1 and not re.fullmatch(r'catalog-source-image:[a-f0-9]{64}', row['supersedes_event_id'] or ''))):
        raise ValueError('explicit prior reference event required')
    if any(row[k] is not False for k in FALSE_CLAIMS):
        raise ValueError('source references cannot grant evidence or usage authority')
    snap = row['endpoint_snapshot']
    if not isinstance(snap, dict) or set(snap) != set(number_evidence.FIELDS) or snap['card_id'] != row['card_id']:
        raise ValueError('invalid reference endpoint snapshot')
    if snap['card_id'] != ':'.join(snap[k] for k in ('language', 'set_code', 'collector_number', 'variant')):
        raise ValueError('reference canonical endpoint mismatch')
    for key in ('identity_sha256', 'source_document_sha256', 'image_sha256', 'acquisition_receipt_sha256'):
        number_evidence._sha(row[key])
    if supported_catalog.digest(snap) != row['identity_sha256'] or row['source_pin'] != snap['provenance']:
        raise ValueError('reference source pin or endpoint digest mismatch')
    if (row['binding_scope'] != 'source_card_reference' or
            row['verification_method'] != 'provider_document_identity_and_acquired_bytes'):
        raise ValueError('reference cannot assert exact printing review')
    for key, limit in (('source_document_bytes', 2 * 1024 * 1024), ('image_bytes', 8 * 1024 * 1024)):
        if type(row[key]) != int or not 1 <= row[key] <= limit:
            raise ValueError('bounded immutable source byte count required')
    core.parse_time(row['recorded_at'])
    if row['source_provider'] == SECONDARY_PROVIDER:
        _validate_secondary(row)
        return
    if row['source_provider'] == 'ptcg_database':
        _validate_ptcg(row)
        return
    if row['source_provider'] == BRIDGE_PROVIDER:
        _validate_ptcg_bridge(row)
        return
    if row['source_provider'] != 'tcgdex' or snap['language'] not in ('en', 'ja'):
        raise ValueError('unsupported exact reference provider')
    if row['private_research_usage_basis'] is not None or row['private_research_usage_evidence_sha256'] is not None:
        raise ValueError('TCGdex reference cannot inherit another provider usage basis')
    sid, lid = _coordinate(row['source_set_code']), _coordinate(row['source_local_id'])
    if (sid.casefold() != snap['set_code'].casefold() or
            not _same_number(lid, snap['collector_number'].split('/')[0]) or
            row['source_card_id'] != sid + '-' + lid):
        raise ValueError('native source card identity differs from catalog endpoint')
    pin = re.fullmatch(r'tcgdex:([a-f0-9]{40}):(.+\.ts):sha256:([a-f0-9]{64})', row['source_pin'])
    api_pin = re.fullmatch(r'tcgdex-api:v2:(en|ja):sets/([A-Za-z0-9_.-]+):sha256:([a-f0-9]{64})', row['source_pin'])
    if pin:
        path = pin[2].split('/')
        root = 'data' if snap['language'] == 'en' else 'data-asia'
        if (path[0] != root or len(path) < 3 or any(x in ('', '.', '..') for x in path)
                or '\\' in pin[2] or not _same_number(path[-1][:-3], lid)
                or (snap['language'] == 'ja' and path[-2].casefold() != sid.casefold())):
            raise ValueError('native source identity differs from pinned module path')
    elif not api_pin or api_pin[1] != snap['language'] or api_pin[2].casefold() != sid.casefold():
        raise ValueError('unsupported pinned native source identity')
    if row['source_document_kind'] not in ('card_detail', 'set_detail'):
        raise ValueError('actual provider source document kind required')
    suffix = '/cards/' + row['source_card_id'] if row['source_document_kind'] == 'card_detail' else '/sets/' + sid
    expected = 'https://api.tcgdex.net/v2/' + snap['language'] + suffix
    _url(row['source_document_ref'], 'api.tcgdex.net')
    if row['source_document_ref'] != expected:
        raise ValueError('reference source document endpoint mismatch')
    image = _url(row['source_ref'], 'assets.tcgdex.net')
    parts = image.path.split('/')[1:]
    if (len(parts) != 5 or parts[0] != snap['language'] or
            any(not re.fullmatch(r'[A-Za-z0-9_.-]+', p) for p in parts[:4]) or
            parts[2].casefold() != sid.casefold() or not _same_number(parts[3], lid) or
            parts[4] != 'high.webp' or row['image_mime_type'] != 'image/webp'):
        raise ValueError('source reference image path mismatch')


def _validate_ptcg(row):
    snap = row['endpoint_snapshot']
    pin = re.fullmatch(r'ptcg-database:([a-f0-9]{40}):(data_jp/([A-Za-z0-9_.-]+)/([0-9]{1,6})\.json):sha256:([a-f0-9]{64})', row['source_pin'])
    if (not pin or snap['language'] != 'ja' or row['source_document_kind'] != 'pinned_native_json'
            or row['source_document_sha256'] != pin[5] or row['source_card_id'] != pin[4]
            or _coordinate(row['source_set_code']).casefold() != pin[3].casefold()
            or row['source_set_code'].casefold() != snap['set_code'].casefold()
            or not _same_number(row['source_local_id'], snap['collector_number'].split('/')[0])):
        raise ValueError('exact pinned Japanese native reference identity required')
    expected = 'https://github.com/type-null/PTCG-database/blob/' + pin[1] + '/' + pin[2]
    if row['source_document_ref'] != expected:
        raise ValueError('PTCG source document must reference its exact pinned JSON')
    _url(row['source_document_ref'], 'github.com')
    image = _url(row['source_ref'], 'www.pokemon-card.com')
    if (not re.fullmatch(r'/assets/images/card_images/large/' + re.escape(pin[3]) + '/' +
            re.escape(pin[4].zfill(6)) + r'_[A-Za-z0-9_.-]+\.jpg', image.path)
            or row['image_mime_type'] != 'image/jpeg'):
        raise ValueError('pinned publisher image must bind exact native ID and source set')
    number_evidence._text(row['private_research_usage_basis'])
    number_evidence._sha(row['private_research_usage_evidence_sha256'])


def _bridge_pin(document_ref, document_sha):
    url = _url(document_ref, 'github.com')
    match = re.fullmatch(r'/type-null/PTCG-database/blob/([a-f0-9]{40})/(data_jp/([A-Za-z0-9_.-]+)/([0-9]{1,6})\.json)', url.path)
    if not match:
        raise ValueError('canonical pinned PTCG reference document required')
    number_evidence._sha(document_sha)
    return ('ptcg-database:' + match[1] + ':' + match[2] + ':sha256:' + document_sha, match)


def _validate_ptcg_bridge(row):
    # The catalog endpoint still belongs to its original TCGdex raw source.
    # This distinct variant records an exact current PTCG reference, not a
    # fabricated PTCG-native endpoint or an alternative runtime provider.
    snap = row['endpoint_snapshot']
    reference_pin, doc = _bridge_pin(row['source_document_ref'], row['source_document_sha256'])
    sid, lid = _coordinate(row['source_set_code']), _coordinate(row['source_local_id'])
    if (row['revision'] != 1 or row['supersedes_event_id'] is not None
            or snap['language'] != 'ja' or row['source_document_kind'] != 'pinned_reference_json'
            or row['reference_provenance'] != reference_pin or row['source_card_id'] != doc[4]
            or sid != doc[3] or sid.casefold() != snap['set_code'].casefold()
            or not _same_number(lid, snap['collector_number'].split('/')[0])):
        raise ValueError('exact pinned Japanese reference tuple required')
    git = re.fullmatch(r'tcgdex:([a-f0-9]{40}):(.+\.ts):sha256:([a-f0-9]{64})', row['source_pin'])
    api = re.fullmatch(r'tcgdex-api:v2:ja:sets/([A-Za-z0-9_.-]+):sha256:([a-f0-9]{64})', row['source_pin'])
    if git:
        parts = git[2].split('/')
        if (parts[0] != 'data-asia' or len(parts) < 3 or any(x in ('', '.', '..') for x in parts)
                or '\\' in git[2] or parts[-2].casefold() != sid.casefold()
                or not _same_number(parts[-1][:-3], lid) or row['endpoint_native_card_id'] is not None):
            raise ValueError('reference differs from original pinned TCGdex module')
    elif api:
        native = row['endpoint_native_card_id']
        native_parts = native.rsplit('-', 1) if isinstance(native, str) else []
        if (api[1].casefold() != sid.casefold() or len(native_parts) != 2
                or native_parts[0].casefold() != api[1].casefold()
                or not _same_number(native_parts[1], lid)):
            raise ValueError('reference differs from original exact TCGdex API identity')
    else:
        raise ValueError('reference requires an unchanged TCGdex endpoint source')
    # The explicit reference variant may retain a literal publisher folder
    # different from the catalog set. Its source document bytes and exact
    # native ID still bind the whole URL; no folder or URL is guessed here.
    image = _url(row['source_ref'], 'www.pokemon-card.com')
    match = re.fullmatch(r'/assets/images/card_images/large/([A-Za-z0-9_.-]+)/' +
        re.escape(row['source_card_id'].zfill(6)) + r'_[A-Za-z0-9_.-]+\.jpg', image.path)
    if not match or _coordinate(row['source_folder']) != match[1] or row['image_mime_type'] != 'image/jpeg':
        raise ValueError('literal publisher reference folder and exact native JPEG path required')
    number_evidence._text(row['private_research_usage_basis'])
    number_evidence._sha(row['private_research_usage_evidence_sha256'])


def _bridge_reference_current(db, row):
    if row['source_provider'] != BRIDGE_PROVIDER:
        return True
    snap = row['endpoint_snapshot']
    refs = list(db.execute('SELECT source,native_id,name,provenance FROM card_reference WHERE set_code=? AND collector_number=?',
        (snap['set_code'], snap['collector_number'])))
    # More than one current reference at the coordinate is ambiguous, even
    # when one of the rows happens to match this publisher native ID.
    return (len(refs) == 1 and refs[0]['source'] == 'ptcg-database'
        and refs[0]['native_id'] == row['source_card_id'] and refs[0]['name'] == snap['name']
        and refs[0]['provenance'] == row['reference_provenance'])


def _provider_card(doc, kind, native_id):
    if not isinstance(doc, dict): raise ValueError('native provider object required')
    if kind == 'card_detail':
        return doc, doc.get('set')
    if kind != 'set_detail' or not isinstance(doc.get('cards'), list) or len(doc['cards']) > 5000:
        raise ValueError('bounded native provider set document required')
    cards, seen = {}, set()
    for card in doc['cards']:
        if not isinstance(card, dict) or not isinstance(card.get('id'), str) or card['id'] in seen:
            raise ValueError('unique declared card IDs required in source set document')
        seen.add(card['id']); cards[card['id']] = card
    if native_id not in cards: raise ValueError('native card absent from declared source set')
    return cards[native_id], doc


def _validate_bytes(row, document, image, related_documents=None):
    if isinstance(row, dict) and row.get('schema') == 'pokemon.catalog-source-image-binding.v2':
        from . import catalog_source_gif
        return catalog_source_gif.validate_bytes(row, document, image, related_documents)
    validate(row)
    if (not isinstance(document, bytes) or len(document) != row['source_document_bytes']
            or hashlib.sha256(document).hexdigest() != row['source_document_sha256']):
        raise ValueError('reference source document bytes changed')
    if row['source_provider'] == SECONDARY_PROVIDER:
        _validate_secondary_bytes(row, document, image, related_documents)
        return
    if row['source_provider'] in ('ptcg_database', BRIDGE_PROVIDER):
        doc = _json(document); snap = row['endpoint_snapshot']
        denominator = snap['collector_number'].split('/', 1)[1] if '/' in snap['collector_number'] else None
        if (not isinstance(doc, dict) or type(doc.get('jp_id')) != int or str(doc['jp_id']) != row['source_card_id']
                or doc.get('name') != snap['name'] or not _same_number(doc.get('number'), row['source_local_id'])
                or not isinstance(doc.get('set_name'), str) or doc['set_name'].casefold() != row['source_set_code'].casefold()
                or not _same_number(doc.get('set_total'), denominator) or doc.get('img') != row['source_ref']
                or doc.get('url') != 'https://www.pokemon-card.com/card-search/details.php/card/' + row['source_card_id']):
            raise ValueError('pinned Japanese native image declaration differs')
        if row['source_provider'] == BRIDGE_PROVIDER and (doc['set_name'].casefold() != snap['set_code'].casefold() or
                doc['number'] + '/' + doc['set_total'] != snap['collector_number']):
            raise ValueError('reference must preserve exact raw set and full collector fraction')
        if (not isinstance(image, bytes) or len(image) != row['image_bytes'] or
                hashlib.sha256(image).hexdigest() != row['image_sha256'] or len(image) < 20 or
                image[:3] != b'\xff\xd8\xff' or image[-2:] != b'\xff\xd9'):
            raise ValueError('acquired JPEG bytes invalid or changed')
        return
    doc, release = _provider_card(_json(document), row['source_document_kind'], row['source_card_id'])
    snap = row['endpoint_snapshot']
    if (not isinstance(release, dict) or doc.get('id') != row['source_card_id'] or
            not _same_number(doc.get('localId'), row['source_local_id']) or doc.get('name') != snap['name'] or
            not isinstance(release.get('id'), str) or release['id'].casefold() != row['source_set_code'].casefold() or
            ('language' in doc and doc['language'] != snap['language']) or
            ('language' in release and release['language'] != snap['language'])):
        raise ValueError('declared provider card identity differs')
    denominator = snap['collector_number'].split('/', 1)[1] if '/' in snap['collector_number'] else None
    count = release.get('cardCount', {}).get('official') if isinstance(release.get('cardCount'), dict) else None
    if denominator and denominator.isascii() and denominator.isdigit():
        if type(count) != int or count != int(denominator): raise ValueError('provider official denominator differs')
    elif denominator is not None and (denominator.casefold() != row['source_set_code'].casefold() or count != 0):
        raise ValueError('provider nonnumeric coordinate denominator differs')
    prefix = doc.get('image')
    if not isinstance(prefix, str) or prefix + '/high.webp' != row['source_ref']:
        raise ValueError('image URL is not literally declared by native provider card')
    _url(prefix, 'assets.tcgdex.net')
    if (not isinstance(image, bytes) or len(image) != row['image_bytes'] or
            hashlib.sha256(image).hexdigest() != row['image_sha256'] or len(image) < 20 or
            image[:4] != b'RIFF' or image[8:12] != b'WEBP' or
            int.from_bytes(image[4:8], 'little') + 8 != len(image) or image[12:16] not in (b'VP8 ', b'VP8L', b'VP8X')):
        raise ValueError('acquired reference image bytes invalid or changed')


def compile_reference(db, card_id, document_ref, document, image, *, recorded_at,
                      acquisition_receipt_sha256, revision=1, supersedes_event_id=None,
                      source_document_kind='card_detail', source_card_id=None):
    """Compile acquired bytes; this performs no fetch and no database mutation."""
    raw = _json(document)
    if source_document_kind == 'card_detail':
        source_card_id = raw.get('id') if isinstance(raw, dict) else None
    doc, release = _provider_card(raw, source_document_kind, source_card_id)
    snap = number_evidence.snapshot(db, card_id)
    if not isinstance(release, dict):
        raise ValueError('native provider card document required')
    row = dict(schema=SCHEMA, revision=revision, supersedes_event_id=supersedes_event_id,
        card_id=card_id, endpoint_snapshot=snap, identity_sha256=supported_catalog.digest(snap),
        source_provider='tcgdex', source_card_id=doc.get('id'), source_set_code=release.get('id'),
        source_local_id=doc.get('localId'), source_document_kind=source_document_kind, source_document_ref=document_ref,
        source_document_sha256=hashlib.sha256(document).hexdigest(), source_document_bytes=len(document),
        source_pin=snap['provenance'], source_ref=(doc.get('image') or '') + '/high.webp',
        image_sha256=hashlib.sha256(image).hexdigest(), image_bytes=len(image), image_mime_type='image/webp',
        acquisition_receipt_sha256=acquisition_receipt_sha256, binding_scope='source_card_reference',
        verification_method='provider_document_identity_and_acquired_bytes', private_research_usage_basis=None,
        private_research_usage_evidence_sha256=None, recorded_at=recorded_at,
        **{k: False for k in FALSE_CLAIMS})
    row['event_id'] = event_id(row)
    _validate_bytes(row, document, image)
    if variant_dimension_hold.held(db, card_id): raise ValueError('reference cannot bind held variant identity')
    if not _native_mapping_current(db, row):
        raise ValueError('API family reference requires one exact stored native card identity')
    return row


def compile_pinned_ptcg_reference(db, card_id, document, image, *, recorded_at,
        acquisition_receipt_sha256, private_research_usage_basis, private_research_usage_evidence_sha256,
        revision=1, supersedes_event_id=None):
    """Prepare only after an operator records an actual private-use basis.

    Publisher personal-use text does not itself satisfy this operator gate.
    This function acquires nothing and grants no public or commerce authority.
    """
    doc = _json(document); snap = number_evidence.snapshot(db, card_id)
    pin = re.fullmatch(r'ptcg-database:([a-f0-9]{40}):(data_jp/[^/]+/[0-9]+\.json):sha256:([a-f0-9]{64})', snap['provenance'])
    if not pin or not isinstance(doc, dict): raise ValueError('pinned native PTCG JSON required')
    row = dict(schema=SCHEMA, revision=revision, supersedes_event_id=supersedes_event_id,
        card_id=card_id, endpoint_snapshot=snap, identity_sha256=supported_catalog.digest(snap),
        source_provider='ptcg_database', source_card_id=str(doc.get('jp_id')), source_set_code=doc.get('set_name'),
        source_local_id=doc.get('number'), source_document_kind='pinned_native_json',
        source_document_ref='https://github.com/type-null/PTCG-database/blob/' + pin[1] + '/' + pin[2],
        source_document_sha256=hashlib.sha256(document).hexdigest(), source_document_bytes=len(document),
        source_pin=snap['provenance'], source_ref=doc.get('img'), image_sha256=hashlib.sha256(image).hexdigest(),
        image_bytes=len(image), image_mime_type='image/jpeg', acquisition_receipt_sha256=acquisition_receipt_sha256,
        binding_scope='source_card_reference', verification_method='provider_document_identity_and_acquired_bytes',
        private_research_usage_basis=private_research_usage_basis,
        private_research_usage_evidence_sha256=private_research_usage_evidence_sha256,
        recorded_at=recorded_at, **{k: False for k in FALSE_CLAIMS})
    row['event_id'] = event_id(row); _validate_bytes(row, document, image)
    if variant_dimension_hold.held(db, card_id): raise ValueError('reference cannot bind held variant identity')
    return row


def compile_pinned_ptcg_reference_bridge(db, card_id, document_ref, document, image, *, recorded_at,
        acquisition_receipt_sha256, private_research_usage_basis, private_research_usage_evidence_sha256,
        revision=1, supersedes_event_id=None):
    """Compile one exact stored PTCG reference for an unchanged TCGdex endpoint.

    No network, source choice, identity edit or fallback occurs here. Only the
    explicit offline importer can install the resulting stock reference.
    """
    doc = _json(document); snap = number_evidence.snapshot(db, card_id)
    reference_pin, _ = _bridge_pin(document_ref, hashlib.sha256(document).hexdigest())
    native_id = None
    if snap['provenance'].startswith('tcgdex-api:'):
        saved = db.execute('SELECT attributes_json FROM card WHERE card_id=?', (card_id,)).fetchone()
        attrs = json.loads(saved[0]) if saved else None
        ids = attrs.get('source_card_ids') if isinstance(attrs, dict) else None
        if not isinstance(ids, list) or len(ids) != 1 or not isinstance(ids[0], str):
            raise ValueError('API family reference requires one exact original native card ID')
        native_id = ids[0]
    if not isinstance(doc, dict): raise ValueError('pinned PTCG reference JSON required')
    row = dict(schema=SCHEMA, revision=revision, supersedes_event_id=supersedes_event_id,
        card_id=card_id, endpoint_snapshot=snap, identity_sha256=supported_catalog.digest(snap),
        source_provider=BRIDGE_PROVIDER, source_card_id=str(doc.get('jp_id')), source_set_code=doc.get('set_name'),
        source_local_id=doc.get('number'), source_document_kind='pinned_reference_json',
        source_document_ref=document_ref, reference_provenance=reference_pin, endpoint_native_card_id=native_id,
        source_folder=_url(doc.get('img'), 'www.pokemon-card.com').path.split('/')[5],
        source_document_sha256=hashlib.sha256(document).hexdigest(), source_document_bytes=len(document),
        source_pin=snap['provenance'], source_ref=doc.get('img'), image_sha256=hashlib.sha256(image).hexdigest(),
        image_bytes=len(image), image_mime_type='image/jpeg', acquisition_receipt_sha256=acquisition_receipt_sha256,
        binding_scope='source_card_reference', verification_method='provider_document_identity_and_acquired_bytes',
        private_research_usage_basis=private_research_usage_basis,
        private_research_usage_evidence_sha256=private_research_usage_evidence_sha256,
        recorded_at=recorded_at, **{k: False for k in FALSE_CLAIMS})
    row['event_id'] = event_id(row); _validate_bytes(row, document, image)
    if variant_dimension_hold.held(db, card_id): raise ValueError('reference cannot bind held variant identity')
    if not _native_mapping_current(db, row) or not _bridge_reference_current(db, row):
        raise ValueError('exact current PTCG reference and original native mapping required')
    if primary_image(db, card_id)['status'] != 'missing':
        raise ValueError('reference bridge cannot replace or rescue any existing primary')
    return row


def _reviewed(db, cid):
    from . import source_image_facts
    fact = source_image_facts.context(db, cid)
    if fact is not None: return 'source_image_facts', fact
    number = number_evidence.context(db, cid)
    return ('number_reading', number) if number is not None else (None, None)


def _native_mapping_current(db, row):
    if isinstance(row, dict) and row.get('schema') == 'pokemon.catalog-source-image-binding.v2':
        from . import catalog_source_gif
        return catalog_source_gif.native_mapping_current(db, row)
    if not row['source_pin'].startswith('tcgdex-api:'):
        return True
    stored = db.execute('SELECT attributes_json FROM card WHERE card_id=?', (row['card_id'],)).fetchone()
    if stored is None: return False
    attributes = json.loads(stored[0])
    ids = attributes.get('source_card_ids') if isinstance(attributes, dict) else None
    if row['source_provider'] == SECONDARY_PROVIDER and stored[0] != row['endpoint_attributes_json']:
        return False
    expected = row['endpoint_native_card_id'] if row['source_provider'] in (BRIDGE_PROVIDER, SECONDARY_PROVIDER) else row['source_card_id']
    return isinstance(ids, list) and len(ids) == 1 and ids[0] == expected


def import_references(db, rows, *, documents, images, usage_evidence=None):
    """Explicit offline primary installation, all-or-nothing and append-only."""
    prepared = list(rows)
    for row in prepared:
        _validate_bytes(row, documents.get(row.get('source_document_sha256')), images.get(row.get('image_sha256')), documents)
        if row['schema'] == 'pokemon.catalog-source-image-binding.v2':
            from . import catalog_source_gif
            catalog_source_gif.preflight_import(db, row, documents)
        if row['source_provider'] in ('ptcg_database', BRIDGE_PROVIDER, SECONDARY_PROVIDER):
            usage = (usage_evidence or {}).get(row['private_research_usage_evidence_sha256'])
            if (not isinstance(usage, bytes) or not 1 <= len(usage) <= 2 * 1024 * 1024 or
                    hashlib.sha256(usage).hexdigest() != row['private_research_usage_evidence_sha256']):
                raise ValueError('immutable private research usage evidence required for publisher images')
        if variant_dimension_hold.held(db, row['card_id']): raise ValueError('reference cannot bind held variant identity')
        if number_evidence.snapshot(db, row['card_id']) != row['endpoint_snapshot']:
            raise ValueError('reference endpoint is stale')
        if not _native_mapping_current(db, row):
            raise ValueError('API family reference requires one exact stored native card identity')
        if not _bridge_reference_current(db, row):
            raise ValueError('stored exact PTCG reference changed or became ambiguous')
        if row['source_provider'] in (BRIDGE_PROVIDER, SECONDARY_PROVIDER):
            selected = primary_image(db, row['card_id'])
            # An identical already installed event is harmless idempotence.
            # Every new bridge event must target an actually missing primary.
            if selected['status'] != 'missing' and not (selected['basis'] == 'catalog_source_reference'
                    and selected['event_id'] == row['event_id']):
                raise ValueError('reference bridge cannot replace or rescue any existing primary')
    secondary = [row for row in prepared if row['source_provider'] == SECONDARY_PROVIDER]
    if len({row['source_ref'] for row in secondary}) != len(secondary):
        raise ValueError('secondary references require one distinct source URI per native family')
    if present(db, TABLE):
        for row in secondary:
            if db.execute("SELECT 1 FROM " + TABLE + " WHERE json_extract(record_json,'$.source_provider')=? AND json_extract(record_json,'$.source_ref')=? AND card_id<>? LIMIT 1",
                    (SECONDARY_PROVIDER, row['source_ref'], row['card_id'])).fetchone():
                raise ValueError('secondary source URI already belongs to another native family')
    db.execute('SAVEPOINT catalog_source_images_import')
    try:
        ensure_schema(db)
        for row in prepared:
            body = json.dumps(row, ensure_ascii=False, sort_keys=True)
            prior = db.execute('SELECT record_json FROM ' + TABLE + ' WHERE event_id=?', (row['event_id'],)).fetchone()
            if prior:
                if prior[0] != body: raise ValueError('immutable reference event changed')
                continue
            if _reviewed(db, row['card_id'])[1] is not None:
                raise ValueError('existing reviewed primary cannot be replaced or rescued by reference')
            head = db.execute('SELECT event_id,revision FROM ' + TABLE + ' WHERE card_id=? ORDER BY revision DESC LIMIT 1', (row['card_id'],)).fetchone()
            if row['revision'] != (head['revision'] if head else 0) + 1 or row['supersedes_event_id'] != (head['event_id'] if head else None):
                raise ValueError('reference needs explicit consecutive primary transition')
            selected = db.execute('SELECT basis,event_id FROM ' + PRIMARY_TABLE + ' WHERE card_id=?', (row['card_id'],)).fetchone()
            if selected and (selected['basis'] != 'catalog_source_reference' or selected['event_id'] != row['supersedes_event_id']):
                raise ValueError('reference primary transition differs from selected event')
            db.execute('INSERT INTO ' + TABLE + ' VALUES (?,?,?,?)', (row['event_id'], row['card_id'], row['revision'], body))
            transition = json.dumps(dict(from_event_id=row['supersedes_event_id'], to_event_id=row['event_id'], recorded_at=row['recorded_at']), sort_keys=True)
            db.execute('INSERT OR REPLACE INTO ' + PRIMARY_TABLE + ' VALUES (?,?,?,?)', (row['card_id'], 'catalog_source_reference', row['event_id'], transition))
    except Exception:
        db.execute('ROLLBACK TO catalog_source_images_import'); db.execute('RELEASE catalog_source_images_import'); raise
    db.execute('RELEASE catalog_source_images_import')
    return len(prepared)


def _selection(db, cid):
    return db.execute('SELECT basis,event_id,transition_json FROM ' + PRIMARY_TABLE + ' WHERE card_id=?', (cid,)).fetchone() if present(db, PRIMARY_TABLE) else None


def _superseded(row, selected):
    if not selected or selected['basis'] not in ('source_image_facts', 'number_reading'):
        return False
    try:
        transition = json.loads(selected['transition_json'])
        prefix = 'source-image-fact:' if selected['basis'] == 'source_image_facts' else 'number-reading:'
        return (isinstance(transition, dict) and transition.get('from_event_id') == row['event_id']
                and transition.get('to_event_id') == selected['event_id']
                and bool(re.fullmatch(re.escape(prefix) + r'[a-f0-9]{64}', selected['event_id'])))
    except (ValueError, TypeError):
        return False


def context(db, cid):
    if not present(db, TABLE): return None
    item = db.execute('SELECT record_json FROM ' + TABLE + ' WHERE card_id=? ORDER BY revision DESC LIMIT 1', (cid,)).fetchone()
    if item is None: return None
    row = json.loads(item[0]); validate(row)
    selected = _selection(db, cid)
    active = bool(selected and selected['basis'] == 'catalog_source_reference' and selected['event_id'] == row['event_id'])
    selection_status = 'selected' if active else 'superseded' if _superseded(row, selected) else 'held'
    current = number_evidence.snapshot(db, cid) == row['endpoint_snapshot']
    held = (selection_status == 'held' or variant_dimension_hold.held(db, cid) or not _native_mapping_current(db, row)
            or not _bridge_reference_current(db, row)
            or (active and _reviewed(db, cid)[1] is not None))
    out = dict(schema=CONTEXT_SCHEMA, card_id=cid, event_id=row['event_id'],
        evidence_basis='catalog_source_reference', binding_scope='source_card_reference',
        endpoint_snapshot=row['endpoint_snapshot'], identity_sha256=row['identity_sha256'],
        status='held' if held else 'current' if current else 'stale', current_endpoint=current,
        selection_status=selection_status, source_provider=row['source_provider'],
        source_card_id=row['source_card_id'], source_set_code=row['source_set_code'], source_local_id=row['source_local_id'],
        source_document_kind=row['source_document_kind'], source_document_ref=row['source_document_ref'],
        source_document_sha256=row['source_document_sha256'], source_pin=row['source_pin'],
        source_ref=row['source_ref'], image_sha256=row['image_sha256'],
        inspection_tier='provider_declared_source_reference',
        warnings=['finish_edition_unverified', 'not_visually_reviewed'],
        scope='Provider-declared native source-card stock reference only; finish, edition, physical copy and visible text are unverified.',
        number_reading_qualification_changed=False, **{k: False for k in FALSE_CLAIMS})
    if row['source_provider'] == BRIDGE_PROVIDER:
        out.update(reference_provenance=row['reference_provenance'], endpoint_native_card_id=row['endpoint_native_card_id'], source_folder=row['source_folder'])
    if row['source_provider'] == SECONDARY_PROVIDER:
        out.update(reference_provenance=row['reference_provenance'], endpoint_native_card_id=row['endpoint_native_card_id'],
            endpoint_attributes_json=row['endpoint_attributes_json'], secondary_source_proof=row['secondary_source_proof'], acquisition_receipt_sha256=row['acquisition_receipt_sha256'])
    if row['schema'] == 'pokemon.catalog-source-image-binding.v2':
        from . import catalog_source_gif
        return catalog_source_gif.project_context(row, out, db)
    return out


def primary_image(db, cid):
    """Resolve the explicit selection. Missing or changed heads stay held."""
    snap = number_evidence.snapshot(db, cid)
    out = dict(schema=PRIMARY_SCHEMA, card_id=cid, endpoint_snapshot=snap,
        identity_sha256=supported_catalog.digest(snap), basis=None, event_id=None,
        current_endpoint=False, source_ref=None, image_sha256=None, status='missing',
        scope=None, reason='no_primary_image_recorded', physical_printing_verified=False,
        price_comparable=False, automatic_offer_join_allowed=False, display_allowed=False)
    selected = _selection(db, cid)
    reference = context(db, cid)
    if reference is not None and reference['selection_status'] == 'held':
        out.update(status='held', reason='primary_selection_missing_or_inconsistent'); return out
    if selected and selected['basis'] == 'catalog_source_reference':
        ctx = reference; basis = 'catalog_source_reference'
        if ctx is None or ctx['event_id'] != selected['event_id']:
            out.update(status='held', reason='selected_reference_head_changed_or_missing'); return out
    else:
        basis, ctx = _reviewed(db, cid)
        if selected and (basis != selected['basis'] or ctx is None or ctx['event_id'] != selected['event_id']):
            out.update(status='held', reason='selected_reviewed_head_changed_or_missing'); return out
    if ctx is not None:
        out.update(basis=basis, event_id=ctx['event_id'], current_endpoint=ctx['current_endpoint'],
            source_ref=ctx['source_ref'], image_sha256=ctx['image_sha256'],
            scope='source_card_reference' if basis == 'catalog_source_reference' else 'reviewed_source_scan',
            status='current' if ctx['current_endpoint'] else 'stale', reason='selected_primary_image')
        if (basis == 'catalog_source_reference' and ctx['status'] == 'held') or (basis == 'number_reading' and ctx['current_endpoint'] and
                (not ctx['visible_text_agreement'] or ctx.get('source_coordinate_conflict'))):
            out.update(status='held', reason='selected_primary_image_on_hold')
    if variant_dimension_hold.held(db, cid): out.update(status='held', reason='identity_hold')
    return out


def supersede_with_reviewed_evidence(db, cid, *, expected_reference_event_id, basis, event_id, recorded_at):
    """Only an explicit offline transition can replace a selected reference."""
    core.parse_time(recorded_at)
    selected = _selection(db, cid)
    actual_basis, ctx = _reviewed(db, cid)
    if (not selected or selected['basis'] != 'catalog_source_reference' or selected['event_id'] != expected_reference_event_id
            or basis not in ('source_image_facts', 'number_reading') or actual_basis != basis or ctx is None or
            ctx['event_id'] != event_id or not ctx['current_endpoint'] or variant_dimension_hold.held(db, cid) or
            (basis == 'number_reading' and (not ctx['visible_text_agreement'] or ctx.get('source_coordinate_conflict')))):
        raise ValueError('exact current reviewed primary transition required')
    transition = json.dumps(dict(from_event_id=expected_reference_event_id, to_event_id=event_id, recorded_at=recorded_at), sort_keys=True)
    with db:
        db.execute('UPDATE ' + PRIMARY_TABLE + ' SET basis=?,event_id=?,transition_json=? WHERE card_id=?', (basis, event_id, transition, cid))


class _Rows:
    """The small cursor surface used by the existing evidence context readers."""
    def __init__(self, rows): self.rows = rows
    def fetchone(self): return self.rows[0] if self.rows else None
    def fetchall(self): return list(self.rows)
    def __iter__(self): return iter(self.rows)


class _ReferenceInputs:
    """One call's bounded bulk reads; never a cross-request result cache.

    Reuse the native context readers and their validation/short circuit rules.
    Only their exact fixed reads are served from these maps. An unexpected SQL
    read fails. Proven canonical BINARY tables use bulk maps; noncanonical
    operator schemas use only the identical fixed native reads, so duplicate
    rows, affinity and collation cannot assemble a fabricated mixed row. The
    HTTP read model rejects such changed/TEMP scopes before this operator path.
    Unqualified SELECTs preserve TEMP visibility; sqlite_master checks retain
    their existing main-only meaning.
    """
    MAX_ROWS = 100000
    MAX_INPUT_BYTES = 128 * 1024 * 1024

    def __init__(self, db, additional_ids=(), reference_ids=None):
        self.db = db
        self.maps = {}
        self.input_bytes = 0
        main = list(db.execute('SELECT name,type,sql FROM sqlite_master'))
        self._account(value for row in main for value in tuple(row))
        self.tables = {r['name']: r['type'] for r in main}
        self.definitions = {r['name']: dict(r) for r in main}
        temp = list(db.execute('SELECT name,type,sql FROM temp.sqlite_master'))
        self._account(value for row in temp for value in tuple(row))
        self.definitions.update({r['name']: dict(r) for r in temp})
        self.total = db.execute('SELECT count(*) FROM card').fetchone()[0]
        self.version = self._version()
        self.reference_ids = ([r[0] for r in self._rows('SELECT DISTINCT card_id FROM ' + TABLE)]
            if self.tables.get(TABLE) == 'table' else []) if reference_ids is None else list(reference_ids)
        if any(not isinstance(cid, str) or not cid for cid in self.reference_ids):
            raise ValueError('invalid source reference subject storage')
        self.required_ids = set(self.reference_ids)
        for cid in additional_ids:
            if not isinstance(cid, str) or not cid: raise ValueError('invalid source primary subject storage')
            self.required_ids.add(cid)
        self._expanded_required_ids = False

    def _required_body(self):
        if len(self.required_ids) > self.MAX_ROWS: raise ValueError('source reference lookup row limit exceeded')
        current = frozenset(self.required_ids)
        if self.maps.get('required_ids') != current:
            raw = json.dumps(sorted(current), ensure_ascii=False, separators=(',', ':'))
            self._account((raw,)); self.maps['required_ids'] = current; self.maps['required_body'] = raw
        return self.maps['required_body']

    def _expand_required(self):
        if self._expanded_required_ids: return
        self._expanded_required_ids = True
        tables = [TABLE] if self.required_ids and self.tables.get(TABLE) == 'table' else []
        if 'source_mechanic_binding' in self.tables: tables.append('source_mechanic_binding')
        for table in tables:
            for stored in self.heads(table).values():
                try: row = json.loads(stored[0])
                except (ValueError, TypeError): continue
                # Invalid unused auxiliary heads stay unparsed by their native
                # reader; used heads still undergo full native validation.
                cid = row.get('card_id') if isinstance(row, dict) else None
                if isinstance(cid, str): self.required_ids.add(cid)

    def _account(self, values):
        for value in values:
            if value is None: size = 1
            elif isinstance(value, str): size = len(value.encode('utf8'))
            elif isinstance(value, bytes): size = len(value)
            elif type(value) in (int, float): size = 16
            else: raise ValueError('unexpected source reference input storage type')
            self.input_bytes += size
            if self.input_bytes > self.MAX_INPUT_BYTES:
                raise ValueError('source reference bulk input byte limit exceeded')

    def _version(self):
        return (self.db.total_changes, self.db.execute('PRAGMA data_version').fetchone()[0],
            self.db.execute('PRAGMA schema_version').fetchone()[0],
            self.db.execute('PRAGMA temp.schema_version').fetchone()[0])

    def assert_unchanged(self):
        if self.version != self._version():
            raise ValueError('source reference inputs changed during bulk evaluation')

    def _rows(self, sql, params=()):
        rows = []
        for row in self.db.execute(sql + ' LIMIT ' + str(self.MAX_ROWS + 1), params):
            collector_runtime.checkpoint()
            self._account(tuple(row))
            rows.append(row)
            if len(rows) > self.MAX_ROWS:
                raise ValueError('source reference bulk input row limit exceeded')
        return rows

    def _first(self, sql, params):
        # Keep the exact native projection and query (including absence of
        # LIMIT). Separate scalar projections can choose different duplicate
        # rows under competing covering indexes. This fixed operator branch is
        # bounded by the same input budget and deadline as the canonical maps.
        collector_runtime.checkpoint()
        row = self.db.execute(sql, params).fetchone()
        collector_runtime.checkpoint()
        if row is not None: self._account(tuple(row))
        return row

    def _binary(self, table, columns, unique=False):
        """Prove the exact equality properties required by a Python-key map."""
        key = ('binary', table, tuple(columns), unique)
        if key not in self.maps:
            definition = self.definitions.get(table)
            safe = bool(definition and definition['type'] == 'table' and
                not re.search(r'\bCOLLATE\b', definition['sql'] or '', re.I))
            if safe:
                info = {r['name']: dict(r) for r in self.db.execute('PRAGMA table_info(' + table + ')')}
                safe = all(info.get(c, {}).get('type', '').upper() == ('INTEGER' if c == 'revision' else 'TEXT') for c in columns)
                if 'revision' in columns: safe = safe and bool(info['revision']['notnull'])
            if safe and unique:
                safe = False
                for index in self.db.execute('PRAGMA index_list(' + table + ')'):
                    if not index['unique'] or index['partial']: continue
                    name = '"' + index['name'].replace('"', '""') + '"'
                    detail = [r for r in self.db.execute('PRAGMA index_xinfo(' + name + ')') if r['key']]
                    if ([r['name'] for r in detail] == list(columns) and
                            all(r['coll'] == 'BINARY' for r in detail)):
                        safe = True; break
            self.maps[key] = safe
        return self.maps[key]

    def _probes(self):
        if 'probes' not in self.maps:
            ids = [r[0] for r in self._rows('SELECT card_id FROM card')]
            if any(not isinstance(cid, str) for cid in ids): raise ValueError('invalid card lookup subject storage')
            values = list(dict.fromkeys(ids + list(self.required_ids)))
            if len(values) > self.MAX_ROWS: raise ValueError('source reference lookup row limit exceeded')
            body = json.dumps(values, ensure_ascii=False, separators=(',', ':'))
            self._account((body,)); self.maps['probes'] = body
        return self.maps['probes']

    def heads(self, table):
        key = ('heads', table)
        if key not in self.maps:
            # Pick the same greatest-revision head as each native LIMIT 1 read;
            # old invalid or superseded historical JSON is not reinterpreted.
            if self._binary(table, ('card_id', 'revision'), unique=True):
                rows = self._rows('SELECT x.card_id,x.record_json FROM ' + table + ' x '
                    'WHERE x.card_id IN (SELECT value FROM json_each(?)) AND '
                    'x.revision=(SELECT MAX(y.revision) FROM ' + table + ' y WHERE y.card_id=x.card_id)', (self._required_body(),))
            else:
                rows = []
                for cid in json.loads(self._probes()):
                    row = self._first('SELECT record_json FROM ' + table +
                        ' WHERE card_id=? ORDER BY revision DESC LIMIT 1', (cid,))
                    if row is not None: rows.append(dict(card_id=cid, record_json=row['record_json']))
            heads = {}
            for row in rows: heads.setdefault(row['card_id'], (row['record_json'],))
            self.maps[key] = heads
        return self.maps[key]

    def _cards(self):
        if 'cards' not in self.maps:
            self._expand_required()
            fields = ','.join(number_evidence.FIELDS)
            cards = {}
            if self._binary('card', ('card_id',), unique=True):
                for row in self._rows('SELECT ' + fields + ' FROM card WHERE card_id IN (SELECT value FROM json_each(?))', (self._required_body(),)):
                    cards.setdefault(row['card_id'], dict(row))
            else:
                for cid in json.loads(self._probes()):
                    row = self._first('SELECT '+fields+' FROM card WHERE card_id=?', (cid,))
                    if row is not None: cards[cid] = dict(row)
            self.maps['cards'] = cards
        return self.maps['cards']

    def execute(self, sql, params=()):
        collector_runtime.checkpoint()
        if sql == "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?":
            return _Rows([(1,)] if self.tables.get(params[0]) == 'table' else [])
        if sql == "SELECT 1 FROM sqlite_master WHERE name='source_mechanic_binding'":
            return _Rows([(1,)] if 'source_mechanic_binding' in self.tables else [])
        if sql == "SELECT 1 FROM sqlite_master WHERE type='table' AND name='catalog_identity_quarantine'":
            return _Rows([(1,)] if self.tables.get('catalog_identity_quarantine') == 'table' else [])
        for table in (TABLE, 'source_image_fact_evidence', 'card_number_reading_evidence', 'source_mechanic_binding'):
            if sql == 'SELECT record_json FROM ' + table + ' WHERE card_id=? ORDER BY revision DESC LIMIT 1':
                row = self.heads(table).get(params[0])
                return _Rows([row] if row is not None else [])
        if sql == 'SELECT '+','.join(number_evidence.FIELDS)+' FROM card WHERE card_id=?':
            row = self._cards().get(params[0]); return _Rows([row] if row is not None else [])
        if sql == 'SELECT basis,event_id,transition_json FROM ' + PRIMARY_TABLE + ' WHERE card_id=?':
            if 'selection' not in self.maps:
                if self._binary(PRIMARY_TABLE, ('card_id',), unique=True):
                    rows = self._rows('SELECT card_id,basis,event_id,transition_json FROM ' + PRIMARY_TABLE +
                        ' WHERE card_id IN (SELECT value FROM json_each(?))', (self._required_body(),))
                else:
                    rows = []
                    for cid in json.loads(self._probes()):
                        row = self._first('SELECT basis,event_id,transition_json FROM ' + PRIMARY_TABLE + ' WHERE card_id=?', (cid,))
                        if row is not None: rows.append(dict(card_id=cid, **dict(row)))
                self.maps['selection'] = {r['card_id']: dict(r) for r in rows}
            row = self.maps['selection'].get(params[0]); return _Rows([row] if row is not None else [])
        if sql == 'SELECT attributes_json FROM card WHERE card_id=?':
            if 'attributes' not in self.maps:
                self._expand_required()
                if self._binary('card', ('card_id',), unique=True):
                    rows = self._rows('SELECT card_id,attributes_json FROM card WHERE card_id IN (SELECT value FROM json_each(?))', (self._required_body(),))
                else:
                    rows = []
                    for cid in json.loads(self._probes()):
                        row = self._first('SELECT attributes_json FROM card WHERE card_id=?', (cid,))
                        if row is not None: rows.append(dict(card_id=cid, attributes_json=row['attributes_json']))
                self.maps['attributes'] = {r['card_id']: (r['attributes_json'],) for r in rows}
            row = self.maps['attributes'].get(params[0]); return _Rows([row] if row is not None else [])
        if sql == "SELECT quarantine_id,record_json FROM catalog_identity_quarantine WHERE quarantine_id GLOB 'variant-dimension-hold:*' AND json_extract(record_json,'$.identity.card_id')=?":
            if 'holds' not in self.maps:
                rows = self._rows("SELECT quarantine_id,record_json,json_extract(record_json,'$.identity.card_id') AS lookup_id "
                    "FROM catalog_identity_quarantine WHERE quarantine_id GLOB 'variant-dimension-hold:*'")
                holds = {}
                for row in rows: holds.setdefault(row['lookup_id'], []).append(row)
                self.maps['holds'] = holds
            return _Rows(self.maps['holds'].get(params[0], []))
        if sql == 'SELECT source,native_id,name,provenance FROM card_reference WHERE set_code=? AND collector_number=?':
            if 'mechanic_refs' not in self.maps:
                if not self._binary('card_reference', ('set_code', 'collector_number')):
                    # Gather the literal parameters from current mechanic heads
                    # and evaluate native SQL equality in one bounded join.
                    coordinates = []
                    for saved in self.heads('source_mechanic_binding').values():
                        # Invalid unused heads are not interpreted. The native
                        # reader still validates/raises if that head is used.
                        try: record = json.loads(saved[0])
                        except (ValueError, TypeError): continue
                        snap = record.get('endpoint_snapshot') if isinstance(record, dict) else None
                        if isinstance(snap, dict): coordinates.append([snap.get('set_code'), snap.get('collector_number')])
                    if self.tables.get(TABLE) == 'table':
                        for saved in self.heads(TABLE).values():
                            try: record = json.loads(saved[0])
                            except (ValueError, TypeError): continue
                            if isinstance(record, dict) and record.get('source_provider') == BRIDGE_PROVIDER:
                                snap = record.get('endpoint_snapshot')
                                if isinstance(snap, dict): coordinates.append([snap.get('set_code'), snap.get('collector_number')])
                    coordinates = [json.loads(raw) for raw in dict.fromkeys(json.dumps(pair, ensure_ascii=False) for pair in coordinates)]
                    raw = json.dumps(coordinates, ensure_ascii=False, separators=(',', ':')); self._account((raw,))
                    grouped = {}
                    for pair in coordinates:
                        collector_runtime.checkpoint()
                        rows = self.db.execute('SELECT source,native_id,name,provenance FROM card_reference WHERE set_code=? AND collector_number=?', pair)
                        group = grouped.setdefault(tuple(pair), [])
                        for row in rows:
                            collector_runtime.checkpoint(); self._account(tuple(row)); group.append(dict(row))
                            if len(group) > self.MAX_ROWS: raise ValueError('source reference bulk input row limit exceeded')
                    self.maps['mechanic_refs'] = grouped
                    return _Rows(grouped.get(tuple(params), []))
                refs = {}
                for row in self._rows('SELECT set_code,collector_number,source,native_id,name,provenance FROM card_reference'):
                    refs.setdefault((row['set_code'], row['collector_number']), []).append(
                        {k: row[k] for k in ('source', 'native_id', 'name', 'provenance')})
                self.maps['mechanic_refs'] = refs
            return _Rows(self.maps['mechanic_refs'].get(tuple(params), []))
        raise ValueError('unexpected SQL in bounded source reference evaluation')


def _reference_snapshot(inputs):
    """Return native-equivalent coverage and exact current reference primary IDs.

    This always evaluates current database inputs, including inside transactions
    and with TEMP shadows. It never consults the immutable HTTP read model. That
    model may retain the proven result only under its own exact snapshot guard.
    """
    counts = {'current': 0, 'stale': 0, 'held': 0, 'superseded': 0}
    ids = inputs.reference_ids
    if ids and set(ids) - set(inputs.heads(TABLE)):
        raise ValueError('source reference subject has no current head')
    current_ids = set()
    for cid in ids:
        collector_runtime.checkpoint()
        ctx = context(inputs, cid)
        collector_runtime.checkpoint()
        counts['superseded' if ctx['selection_status'] == 'superseded' else ctx['status']] += 1
        if ctx['selection_status'] == 'selected' and ctx['status'] == 'current': current_ids.add(cid)
    return dict(schema='pokemon.catalog-source-image-coverage.v1', catalog_records=inputs.total,
        reference_subjects=len(ids), by_status=counts, current_primary_references=counts['current'],
        reviewed_scan_coverage_changed=False, image_display_permissions=0,
        scope='Explicit imported native source-card references; no visual, finish, physical, market or public-display approval.'), frozenset(current_ids)


def reference_snapshot(db):
    return _chunked_snapshot(db, ())


def primary_snapshot(db, reviewed_current_ids):
    """One bulk input/sweep with exact legacy-primary precedence and holds."""
    return _chunked_snapshot(db, reviewed_current_ids)


REFERENCE_CHUNK_SIZE = 5000


def _input_version(db):
    return (db.total_changes, db.execute('PRAGMA data_version').fetchone()[0],
        db.execute('PRAGMA schema_version').fetchone()[0],
        db.execute('PRAGMA temp.schema_version').fetchone()[0])


def _chunked_snapshot(db, reviewed_current_ids):
    """Consume bounded states consecutively under one whole-call version guard."""
    collector_runtime.checkpoint(); version = _input_version(db)
    total = db.execute('SELECT count(*) FROM card').fetchone()[0]
    ids = []
    if present(db, TABLE):
        population_bytes = 0
        for row in db.execute('SELECT DISTINCT card_id FROM ' + TABLE + ' LIMIT ' + str(_ReferenceInputs.MAX_ROWS + 1)):
            collector_runtime.checkpoint(); cid = row[0]
            if not isinstance(cid, str) or not cid: raise ValueError('invalid source reference subject storage')
            population_bytes += len(cid.encode('utf8'))
            if len(ids) >= _ReferenceInputs.MAX_ROWS or population_bytes > _ReferenceInputs.MAX_INPUT_BYTES:
                raise ValueError('source reference subject population limit exceeded')
            ids.append(cid)
    counts = dict(current=0, stale=0, held=0, superseded=0); current_ids = set()
    coverage = dict(schema='pokemon.catalog-source-image-coverage.v1', catalog_records=total,
        reference_subjects=len(ids), by_status=counts, current_primary_references=0,
        reviewed_scan_coverage_changed=False, image_display_permissions=0,
        scope='Explicit imported native source-card references; no visual, finish, physical, market or public-display approval.')
    for offset in range(0, len(ids), REFERENCE_CHUNK_SIZE):
        collector_runtime.checkpoint()
        inputs = _ReferenceInputs(db, reference_ids=ids[offset:offset + REFERENCE_CHUNK_SIZE])
        part, current = _reference_snapshot(inputs)
        inputs.assert_unchanged()
        if part['catalog_records'] != total: raise ValueError('source reference population changed during bulk evaluation')
        for key in counts: counts[key] += part['by_status'][key]
        current_ids.update(current)
        # No previous input maps/JSON/card snapshots survive into the next state.
        del inputs
        collector_runtime.checkpoint()
    legacy_ids = list(dict.fromkeys(reviewed_current_ids))
    if any(not isinstance(cid, str) or not cid for cid in legacy_ids): raise ValueError('invalid source primary subject storage')
    if len(legacy_ids) > _ReferenceInputs.MAX_ROWS: raise ValueError('source primary subject population limit exceeded')
    for offset in range(0, len(legacy_ids), REFERENCE_CHUNK_SIZE):
        inputs = _ReferenceInputs(db, additional_ids=legacy_ids[offset:offset + REFERENCE_CHUNK_SIZE], reference_ids=())
        for cid in legacy_ids[offset:offset + REFERENCE_CHUNK_SIZE]:
            collector_runtime.checkpoint(); primary = primary_image(inputs, cid); collector_runtime.checkpoint()
            if primary['status'] == 'current': current_ids.add(cid)
        inputs.assert_unchanged(); del inputs
    coverage['current_primary_references'] = counts['current']
    if version != _input_version(db): raise ValueError('source reference inputs changed during bulk evaluation')
    collector_runtime.checkpoint()
    return coverage, frozenset(current_ids)


def status(db):
    cached = collector_runtime.snapshot_source_reference_coverage(db)
    return cached if cached is not None else reference_snapshot(db)[0]


# This provider is admitted only by an explicit offline import. It does not
# add runtime source selection, fetches or replacement of an existing primary.
SECONDARY_PROVIDER = 'pokemon_tcg_data_reference'
SECONDARY_FIELDS = FIELDS | {'reference_provenance', 'endpoint_native_card_id',
    'endpoint_attributes_json', 'secondary_source_proof', 'acquisition_receipt_text'}
SECONDARY_PROOF_FIELDS = {'native_document_ref', 'native_document_sha256', 'native_document_bytes',
    'native_set_code', 'native_set_name', 'native_local_id', 'native_official_count',
    'manifest_document_ref', 'manifest_document_sha256', 'manifest_document_bytes', 'manifest_set_index',
    'set_name', 'printed_total', 'card_index', 'number_relation'}


def _secondary_number_relation(a, b):
    if not isinstance(a, str) or not isinstance(b, str): return None
    if re.search(r'[0-9][aAbB]$', a) or re.search(r'[0-9][aAbB]$', b): return None
    if a.isascii() and b.isascii() and a.isdigit() and b.isdigit():
        return 'ascii_integer_equal' if int(a) == int(b) else None
    if re.fullmatch(r'H[0-9]+', a) and re.fullmatch(r'H[0-9]+', b):
        return 'uppercase_H_ascii_integer_equal' if int(a[1:]) == int(b[1:]) else None
    return 'literal_equal' if a and a == b else None


def _secondary_json(body):
    # This explicit new provider uses the already guarded finite JSON parser;
    # historical native provider validators retain their existing semantics.
    from . import provider_card_metadata
    return provider_card_metadata.parse(body)


def _secondary_document_pin(document_ref, document_sha):
    url = _url(document_ref, 'raw.githubusercontent.com')
    match = re.fullmatch(r'/PokemonTCG/pokemon-tcg-data/([a-f0-9]{40})/(cards/en/([A-Za-z0-9_.-]+)\.json)', url.path)
    if not match: raise ValueError('exact immutable secondary card-array reference required')
    number_evidence._sha(document_sha)
    return 'pokemon-tcg-data:' + match[1] + ':' + match[2] + ':sha256:' + document_sha, match


def _validate_secondary(row):
    snap = row['endpoint_snapshot']; proof = row['secondary_source_proof']
    reference, document = _secondary_document_pin(row['source_document_ref'], row['source_document_sha256'])
    if (row['revision'] != 1 or row['supersedes_event_id'] is not None or snap['language'] != 'en'
            or snap['variant'] != 'unverified_api_family' or snap['rarity'] is not None
            or snap['match_eligible'] != 0 or snap['display_allowed'] != 0
            or row['source_document_kind'] != 'pinned_repository_card_array'
            or row['reference_provenance'] != reference or not isinstance(proof, dict)
            or set(proof) != SECONDARY_PROOF_FIELDS):
        raise ValueError('exact unresolved private secondary source reference required')
    api = re.fullmatch(r'tcgdex-api:v2:en:sets/([A-Za-z0-9_.-]+):sha256:([a-f0-9]{64})', row['source_pin'])
    sid, lid = _coordinate(row['source_set_code']), _coordinate(row['source_local_id'])
    if (not api or api[1].casefold() != snap['set_code'].casefold()
            or sid != document[3] or row['source_card_id'] != sid + '-' + lid
            or proof['native_set_code'] != api[1] or not isinstance(proof['native_local_id'], str)
            or row['endpoint_native_card_id'] != api[1] + '-' + proof['native_local_id']
            or not _same_number(proof['native_local_id'], snap['collector_number'].split('/')[0])):
        raise ValueError('secondary reference must preserve original native endpoint coordinates')
    if (not isinstance(row['endpoint_attributes_json'], str)
            or len(row['endpoint_attributes_json'].encode()) > 2 * 1024 * 1024):
        raise ValueError('exact bounded raw endpoint attributes required')
    attributes = _secondary_json(row['endpoint_attributes_json'].encode())
    if (not isinstance(attributes, dict) or attributes.get('printing_variant_unresolved') is not True
            or attributes.get('source_card_ids') != [row['endpoint_native_card_id']]):
        raise ValueError('one unchanged original native card ID required')
    expected_native = 'https://api.tcgdex.net/v2/en/cards/' + _coordinate(row['endpoint_native_card_id'])
    if proof['native_document_ref'] != expected_native: raise ValueError('exact original native document URL required')
    _url(proof['native_document_ref'], 'api.tcgdex.net')
    manifest_ref = 'https://raw.githubusercontent.com/PokemonTCG/pokemon-tcg-data/' + document[1] + '/sets/en.json'
    if proof['manifest_document_ref'] != manifest_ref: raise ValueError('same immutable secondary set manifest required')
    _url(manifest_ref, 'raw.githubusercontent.com')
    for key in ('native_document_sha256', 'manifest_document_sha256'): number_evidence._sha(proof[key])
    for key in ('native_document_bytes', 'manifest_document_bytes'):
        if type(proof[key]) is not int or not 1 <= proof[key] <= 2 * 1024 * 1024:
            raise ValueError('bounded exact secondary corroborating document required')
    for key in ('manifest_set_index', 'card_index'):
        if type(proof[key]) is not int or not 0 <= proof[key] < 5000: raise ValueError('literal source array index required')
    for key in ('set_name', 'native_set_name'): number_evidence._text(proof[key])
    if proof['set_name'] != proof['native_set_name']: raise ValueError('literal source set names must agree')
    fraction = snap['collector_number'].split('/')
    relation = _secondary_number_relation(fraction[0], lid)
    if (len(fraction) != 2 or not fraction[1].isascii() or not fraction[1].isdigit()
            or type(proof['printed_total']) is not int or proof['printed_total'] < 1
            or type(proof['native_official_count']) is not int
            or int(fraction[1]) != proof['printed_total'] or proof['native_official_count'] != proof['printed_total']
            or relation is None or relation != proof['number_relation']):
        raise ValueError('exact source full denominator and secondary printing coordinate required')
    image = _url(row['source_ref'], 'images.pokemontcg.io')
    if image.path != '/' + sid + '/' + lid + '_hires.png' or row['image_mime_type'] != 'image/png':
        raise ValueError('literal declared secondary large PNG URL required')
    number_evidence._text(row['private_research_usage_basis'])
    number_evidence._sha(row['private_research_usage_evidence_sha256'])
    _secondary_known_receipt_v2(row)


def _secondary_receipt(row):
    text = row['acquisition_receipt_text']
    if not isinstance(text, str) or not 1 <= len(text.encode()) <= 65536:
        raise ValueError('bounded literal image acquisition receipt required')
    raw = text.encode(); receipt = _secondary_json(raw)
    if (hashlib.sha256(raw).hexdigest() != row['acquisition_receipt_sha256'] or not isinstance(receipt, dict)
            or receipt.get('schema') != 'pokemon.secondary-public-PNG-capture-receipt.v1'
            or receipt.get('outcome') != 'captured_decoded_literal_secondary_PNG'
            or receipt.get('request_dispatched') is not True or receipt.get('raw_body_present') is not True
            or receipt.get('capture_only') is not True or receipt.get('card_id') != row['card_id']
            or receipt.get('url') != row['source_ref'] or receipt.get('final_url') != row['source_ref']
            or receipt.get('status') != 200 or receipt.get('location') is not None or receipt.get('body_read_error')
            or receipt.get('content_encoding') not in (None, '', 'identity')
            or not isinstance(receipt.get('content_type'), str) or receipt['content_type'].split(';')[0].strip().lower() != 'image/png'
            or receipt.get('raw_sha256') != row['image_sha256'] or receipt.get('raw_bytes') != row['image_bytes']
            or receipt.get('decoded_format') != 'PNG' or receipt.get('decoded_frames') != 1
            or any(receipt.get(key) is not False for key in ('retry_allowed', 'redirect_allowed', 'source_access_approved', 'public_display_allowed', 'physical_finish_verified', 'runtime_binding_allowed', 'credentials_sent'))):
        raise ValueError('exact dispatched PNG URL, byte hash and denied-authority receipt required')
    for key in ('decoded_width', 'decoded_height', 'visible_luminance_range'):
        if type(receipt.get(key)) is not int: raise ValueError('actual integer PNG decode observations required')
    width, height = receipt['decoded_width'], receipt['decoded_height']
    if not (200 <= width <= 8192 and 280 <= height <= 8192 and width * height <= 16 * 1024 * 1024
            and 8 <= receipt['visible_luminance_range'] <= 255):
        raise ValueError('bounded nonuniform source PNG decode observations required')
    length = receipt.get('content_length')
    if length is not None and (not isinstance(length, str) or not re.fullmatch(r'[0-9]+', length) or int(length) != row['image_bytes']):
        raise ValueError('complete image acquisition content length required')
    if core.parse_time(receipt.get('started_at')) > core.parse_time(receipt.get('finished_at')) or core.parse_time(receipt['finished_at']) > core.parse_time(row['recorded_at']):
        raise ValueError('source image acquisition chronology differs')
    return receipt


def _secondary_seven_receipt_v1(row):
    """Validate the literal closed EN-seven second-attempt receipt; acquire nothing."""
    text = row['acquisition_receipt_text']
    if not isinstance(text, str) or not 1 <= len(text.encode()) <= 65536:
        raise ValueError('bounded literal EN-seven receipt required')
    raw = text.encode(); receipt = _secondary_json(raw)
    expected = {'HTTP_version', 'admitted_at', 'attempt_ordinal', 'body_read_completed',
        'body_read_error', 'capture_only', 'card_id', 'content_encoding', 'content_length',
        'content_type', 'credentials_sent', 'decoded_image', 'dispatch_monotonic_ns',
        'error_type', 'final_url', 'finished_at', 'headers', 'kind', 'location', 'ordinal',
        'outcome', 'physical_finish_verified', 'prior_receipt', 'public_display_allowed',
        'raw_body_present', 'raw_bytes', 'raw_path', 'raw_sha256', 'redirect_allowed',
        'request_dispatched', 'retry_allowed', 'runtime_binding_allowed', 'schema',
        'source_access_approved', 'started_at', 'status', 'stdlib_chunked_response', 'url'}
    if (hashlib.sha256(raw).hexdigest() != row['acquisition_receipt_sha256']
            or not isinstance(receipt, dict) or set(receipt) != expected
            or receipt['schema'] != 'pokemon.EN-seven-public-PNG-second-attempt-observation.v1'
            or receipt['outcome'] != 'complete_bounded_PNG_original_captured'
            or receipt['kind'] != 'image'
            or any(receipt[k] is not True for k in ('request_dispatched', 'raw_body_present', 'capture_only', 'body_read_completed'))
            or any(receipt[k] is not False for k in ('retry_allowed', 'redirect_allowed', 'source_access_approved',
                'public_display_allowed', 'physical_finish_verified', 'runtime_binding_allowed', 'credentials_sent', 'stdlib_chunked_response'))
            or any(receipt[k] is not None for k in ('location', 'body_read_error', 'error_type', 'content_encoding'))):
        raise ValueError('exact complete EN-seven receipt and denied-authority fields required')
    if (any(type(receipt[k]) is not int or receipt[k] != v for k, v in (('status', 200), ('attempt_ordinal', 2), ('HTTP_version', 11)))
            or type(receipt['ordinal']) is not int or not 2 <= receipt['ordinal'] <= 8
            or type(receipt['dispatch_monotonic_ns']) is not int or receipt['dispatch_monotonic_ns'] <= 0
            or type(receipt['raw_bytes']) is not int or not 1 <= receipt['raw_bytes'] <= 8388608
            or receipt['card_id'] != row['card_id'] or receipt['url'] != row['source_ref']
            or receipt['final_url'] != row['source_ref'] or receipt['raw_sha256'] != row['image_sha256']
            or receipt['raw_bytes'] != row['image_bytes']):
        raise ValueError('exact EN-seven dispatched identity bytes ordinal and status required')
    def pointer(value):
        return isinstance(value, str) and 1 <= len(value) <= 4096 and value.startswith('/') and not any(ord(c) < 32 or ord(c) == 127 for c in value)
    prior = receipt['prior_receipt']
    if (not pointer(receipt['raw_path']) or not isinstance(prior, dict) or set(prior) != {'path', 'sha256'}
            or not pointer(prior['path']) or not isinstance(prior['sha256'], str) or re.fullmatch('[a-f0-9]{64}', prior['sha256']) is None):
        raise ValueError('bounded EN-seven retained pointer observations required')
    length, mime, headers = receipt['content_length'], receipt['content_type'], receipt['headers']
    if (not isinstance(length, str) or re.fullmatch('[0-9]+', length) is None or int(length) != row['image_bytes']
            or not isinstance(mime, str) or mime.split(';')[0].strip().lower() != 'image/png'
            or not isinstance(headers, list) or not 1 <= len(headers) <= 256):
        raise ValueError('literal complete EN-seven PNG framing required')
    selected = {}
    for pair in headers:
        if not isinstance(pair, list) or len(pair) != 2 or not all(isinstance(v, str) for v in pair):
            raise ValueError('literal EN-seven header pair required')
        key = pair[0].casefold()
        if key in ('content-type', 'content-length', 'content-encoding', 'location', 'transfer-encoding'):
            if key in selected: raise ValueError('ambiguous EN-seven HTTP framing')
            selected[key] = pair[1]
    if ('location' in selected or 'transfer-encoding' in selected or selected.get('content-type') != mime
            or selected.get('content-length') != length or selected.get('content-encoding') != receipt['content_encoding']):
        raise ValueError('consistent complete unambiguous EN-seven HTTP framing required')
    decoded = receipt['decoded_image']
    if (not isinstance(decoded, dict) or set(decoded) != {'decoded_format', 'decoded_frames', 'decoded_width', 'decoded_height', 'visible_luminance_range'}
            or decoded['decoded_format'] != 'PNG' or type(decoded['decoded_frames']) is not int or decoded['decoded_frames'] != 1
            or any(type(decoded[k]) is not int for k in ('decoded_width', 'decoded_height', 'visible_luminance_range'))):
        raise ValueError('literal nested EN-seven PNG observations required')
    width, height = decoded['decoded_width'], decoded['decoded_height']
    if not (200 <= width <= 8192 and 280 <= height <= 8192 and width * height <= 16777216 and 8 <= decoded['visible_luminance_range'] <= 255):
        raise ValueError('bounded nonuniform EN-seven PNG observations required')
    from datetime import datetime
    def stamp(value):
        if not isinstance(value, str): raise ValueError('literal EN-seven UTC timestamp required')
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if parsed.tzinfo is None or parsed.utcoffset().total_seconds() != 0:
            raise ValueError('aware EN-seven UTC timestamp required')
        return parsed
    admitted, started, finished, recorded = (stamp(v) for v in (receipt['admitted_at'], receipt['started_at'], receipt['finished_at'], row['recorded_at']))
    if not (admitted <= started <= finished <= recorded and (finished - started).total_seconds() <= 20):
        raise ValueError('deterministic EN-seven acquisition chronology required')
    return receipt


def _secondary_known_receipt_v2(row):
    """Dispatch exactly two named literal receipt profiles, without a fallback."""
    text = row['acquisition_receipt_text']
    if not isinstance(text, str) or not 1 <= len(text.encode()) <= 65536:
        raise ValueError('bounded known secondary receipt required')
    raw = text.encode(); receipt = _secondary_json(raw)
    if hashlib.sha256(raw).hexdigest() != row['acquisition_receipt_sha256'] or not isinstance(receipt, dict):
        raise ValueError('exact known secondary receipt bytes required')
    if receipt.get('schema') == 'pokemon.secondary-public-PNG-capture-receipt.v1':
        return _secondary_receipt(row)
    if receipt.get('schema') == 'pokemon.EN-seven-public-PNG-second-attempt-observation.v1':
        return _secondary_seven_receipt_v1(row)
    raise ValueError('unknown secondary acquisition receipt schema')


def _secondary_known_receipt_dimensions_v2(row):
    receipt = _secondary_known_receipt_v2(row)
    if receipt['schema'] == 'pokemon.secondary-public-PNG-capture-receipt.v1':
        return receipt['decoded_width'], receipt['decoded_height']
    if receipt['schema'] == 'pokemon.EN-seven-public-PNG-second-attempt-observation.v1':
        return receipt['decoded_image']['decoded_width'], receipt['decoded_image']['decoded_height']
    raise ValueError('unknown secondary acquisition receipt dimension schema')


def _secondary_png_bytes(row, image):
    import zlib
    if (not isinstance(image, bytes) or len(image) != row['image_bytes']
            or hashlib.sha256(image).hexdigest() != row['image_sha256'] or image[:8] != b'\x89PNG\r\n\x1a\n'):
        raise ValueError('acquired exact bounded secondary PNG bytes required')
    offset = 8; chunks = 0; ended = False; data_seen = False
    while offset < len(image):
        if chunks >= 10000 or offset + 12 > len(image): raise ValueError('complete bounded PNG chunks required')
        size = int.from_bytes(image[offset:offset + 4], 'big'); kind = image[offset + 4:offset + 8]; finish = offset + 12 + size
        if finish > len(image) or int.from_bytes(image[finish - 4:finish], 'big') != zlib.crc32(image[offset + 4:finish - 4]):
            raise ValueError('complete immutable PNG chunk and CRC required')
        if (chunks == 0 and (kind != b'IHDR' or size != 13)) or (chunks != 0 and kind == b'IHDR'):
            raise ValueError('one initial PNG header required')
        if kind in (b'acTL', b'fcTL', b'fdAT'): raise ValueError('single unanimated PNG required')
        if chunks == 0:
            width = int.from_bytes(image[offset + 8:offset + 12], 'big'); height = int.from_bytes(image[offset + 12:offset + 16], 'big')
            receipt_width, receipt_height = _secondary_known_receipt_dimensions_v2(row)
            if (width, height) != (receipt_width, receipt_height):
                raise ValueError('PNG header differs from exact acquisition decode receipt')
            if not (200 <= width <= 8192 and 280 <= height <= 8192) or width * height > 16 * 1024 * 1024:
                raise ValueError('bounded native cardface PNG dimensions required')
        data_seen = data_seen or kind == b'IDAT'; offset = finish; chunks += 1
        if kind == b'IEND':
            if size != 0 or not data_seen or offset != len(image): raise ValueError('one final PNG end without trailing bytes required')
            ended = True; break
    if not ended: raise ValueError('complete PNG end required')


def _secondary_corrob_document(proof, role, documents):
    body = (documents or {}).get(proof[role + '_document_sha256'])
    if (not isinstance(body, bytes) or len(body) != proof[role + '_document_bytes']
            or hashlib.sha256(body).hexdigest() != proof[role + '_document_sha256']):
        raise ValueError('exact acquired corroborating source bytes required')
    return _secondary_json(body)


def _validate_secondary_bytes(row, document, image, documents):
    proof = row['secondary_source_proof']; snap = row['endpoint_snapshot']
    cards = _secondary_json(document)
    if not isinstance(cards, list) or not 1 <= len(cards) <= 5000 or proof['card_index'] >= len(cards):
        raise ValueError('bounded literal repository card array required')
    seen = set(); matches = []
    for index, card in enumerate(cards):
        if (not isinstance(card, dict) or not isinstance(card.get('number'), str) or not card['number']
                or card.get('id') != row['source_set_code'] + '-' + card['number']
                or card['id'] in seen or not isinstance(card.get('name'), str) or not card['name'] or 'set' in card):
            raise ValueError('unique literal repository card identity required')
        seen.add(card['id'])
        if card['name'] == snap['name'] and _secondary_number_relation(snap['collector_number'].split('/')[0], card['number']): matches.append(index)
    card = cards[proof['card_index']]
    if (matches != [proof['card_index']] or card['id'] != row['source_card_id'] or card['number'] != row['source_local_id']
            or not isinstance(card.get('images'), dict) or card['images'].get('large') != row['source_ref']):
        raise ValueError('one exact literal secondary card tuple and large image required')
    manifest = _secondary_corrob_document(proof, 'manifest', documents)
    if not isinstance(manifest, list) or not 1 <= len(manifest) <= 5000 or proof['manifest_set_index'] >= len(manifest):
        raise ValueError('bounded actual secondary set manifest required')
    release = manifest[proof['manifest_set_index']]
    if (not isinstance(release, dict) or release.get('id') != row['source_set_code']
            or release.get('name') != proof['set_name'] or type(release.get('printedTotal')) is not int
            or release['printedTotal'] != proof['printed_total']
            or sum(isinstance(item, dict) and item.get('id') == row['source_set_code'] for item in manifest) != 1):
        raise ValueError('one exact set manifest name and printed denominator required')
    native = _secondary_corrob_document(proof, 'native', documents)
    release = native.get('set') if isinstance(native, dict) else None
    if (not isinstance(native, dict) or native.get('id') != row['endpoint_native_card_id'] or native.get('name') != snap['name']
            or native.get('localId') != proof['native_local_id'] or 'image' in native or not isinstance(release, dict)
            or release.get('id') != proof['native_set_code'] or release.get('name') != proof['native_set_name']
            or not isinstance(release.get('cardCount'), dict) or type(release['cardCount'].get('official')) is not int
            or release['cardCount']['official'] != proof['native_official_count']
            or native.get('language', 'en') != 'en' or release.get('language', 'en') != 'en'):
        raise ValueError('original exact native card detail and absent image declaration required')
    _secondary_png_bytes(row, image)


def compile_pinned_secondary_reference(db, card_id, document_ref, document, manifest, native_document, image, *,
        source_card_index, manifest_set_index, recorded_at, acquisition_receipt, acquisition_receipt_sha256,
        private_research_usage_basis, private_research_usage_evidence_sha256):
    """Prepare an exact offline source reference; acquire nothing and edit nothing."""
    cards = _secondary_json(document); releases = _secondary_json(manifest); original = _secondary_json(native_document)
    if (type(source_card_index) is not int or type(manifest_set_index) is not int
            or not isinstance(cards, list) or not isinstance(releases, list)
            or not 0 <= source_card_index < len(cards) or not 0 <= manifest_set_index < len(releases)
            or not isinstance(original, dict) or not isinstance(original.get('set'), dict)):
        raise ValueError('exact actual source rows and original native detail required')
    card, release, native_release = cards[source_card_index], releases[manifest_set_index], original['set']
    snap = number_evidence.snapshot(db, card_id)
    saved = db.execute('SELECT attributes_json FROM card WHERE card_id=?', (card_id,)).fetchone()
    if saved is None: raise ValueError('current source endpoint required')
    reference, _ = _secondary_document_pin(document_ref, hashlib.sha256(document).hexdigest())
    proof = dict(native_document_ref='https://api.tcgdex.net/v2/en/cards/' + str(original.get('id')),
        native_document_sha256=hashlib.sha256(native_document).hexdigest(), native_document_bytes=len(native_document),
        native_set_code=native_release.get('id'), native_set_name=native_release.get('name'), native_local_id=original.get('localId'),
        native_official_count=native_release.get('cardCount', {}).get('official'),
        manifest_document_ref=document_ref.rsplit('/cards/en/', 1)[0] + '/sets/en.json',
        manifest_document_sha256=hashlib.sha256(manifest).hexdigest(), manifest_document_bytes=len(manifest), manifest_set_index=manifest_set_index,
        set_name=release.get('name'), printed_total=release.get('printedTotal'), card_index=source_card_index,
        number_relation=_secondary_number_relation(snap['collector_number'].split('/')[0], card.get('number')))
    row = dict(schema=SCHEMA, revision=1, supersedes_event_id=None, card_id=card_id, endpoint_snapshot=snap,
        identity_sha256=supported_catalog.digest(snap), source_provider=SECONDARY_PROVIDER,
        source_card_id=card.get('id'), source_set_code=release.get('id'), source_local_id=card.get('number'),
        source_document_kind='pinned_repository_card_array', source_document_ref=document_ref,
        source_document_sha256=hashlib.sha256(document).hexdigest(), source_document_bytes=len(document), source_pin=snap['provenance'],
        source_ref=card.get('images', {}).get('large'), image_sha256=hashlib.sha256(image).hexdigest(), image_bytes=len(image), image_mime_type='image/png',
        acquisition_receipt_sha256=acquisition_receipt_sha256, binding_scope='source_card_reference',
        verification_method='provider_document_identity_and_acquired_bytes', private_research_usage_basis=private_research_usage_basis,
        private_research_usage_evidence_sha256=private_research_usage_evidence_sha256, recorded_at=recorded_at,
        reference_provenance=reference, endpoint_native_card_id=original.get('id'), endpoint_attributes_json=saved[0], secondary_source_proof=proof,
        acquisition_receipt_text=acquisition_receipt.decode('utf8') if isinstance(acquisition_receipt, bytes) else None,
        **{key: False for key in FALSE_CLAIMS})
    row['event_id'] = event_id(row)
    _validate_bytes(row, document, image, {proof['manifest_document_sha256']: manifest, proof['native_document_sha256']: native_document})
    if variant_dimension_hold.held(db, card_id) or not _native_mapping_current(db, row):
        raise ValueError('current original native mapping without held variant required')
    if primary_image(db, card_id)['status'] != 'missing': raise ValueError('secondary reference cannot replace or rescue any primary')
    return row


def compile_pinned_ptcg_gif_reference(db, card_id, document, image, receipt, qualification, *, recorded_at, private_research_usage_basis, private_research_usage_evidence_sha256):
    """Explicit offline GIF original qualification; never fetch or rescue."""
    from . import catalog_source_gif
    return catalog_source_gif.compile_reference(db, card_id, document, image, receipt, qualification, recorded_at=recorded_at, private_research_usage_basis=private_research_usage_basis, private_research_usage_evidence_sha256=private_research_usage_evidence_sha256)
