"""Pinned source detail literals anchored to an unchanged current official identity.

This namespace never projects rarity, authors, images, matching or physical copies.
"""
from __future__ import annotations
import hashlib, json, re
from . import core, supported_catalog, card_metadata, pinned_publisher_metadata as publisher

SCHEMA = 'pokemon.official-anchored-source-details.v1'
PREFIX = 'official-source-details:'
KNOWN_SUBJECT_SCHEMAS = frozenset(('pokemon.official-card-metadata.v1', SCHEMA))
VIEW = 'active_official_anchored_details_evidence'
FALSE_CLAIMS = ('fresh_source_fetch_claimed', 'physical_finish_verified', 'listing_copy_verified',
    'price_comparable', 'automatic_offer_join_allowed', 'display_allowed', 'public_display_allowed',
    'source_access_approved', 'matching_enable_allowed', 'raw_attributes_overwrite_allowed',
    'official_metadata_overwrite_allowed', 'rarity_projection_allowed', 'artist_facet_appends_allowed',
    'image_binding_allowed')
FIELDS = {'schema','status','evidence_id','revision','card_id','identity','identity_sha256',
    'reference','reference_sha256','official_parent','source','source_document_text',
    'endpoint_source','details','recorded_at'} | set(FALSE_CLAIMS)
SOURCE_FIELDS = {'provider','revision','native_id','relative_path','sha256','bytes','provenance','declared_card_url'}
sha = lambda raw: hashlib.sha256(raw).hexdigest()

def event_id(row): return PREFIX + supported_catalog.digest({k:v for k,v in row.items() if k != 'evidence_id'})
def snapshot(db, cid): return publisher.snapshot(db, cid)

def _subject_schemas(db, cid):
    for row in db.execute('SELECT record_json FROM card_metadata_evidence WHERE card_id=?', (cid,)):
        parsed = publisher.parse(row[0])
        if not isinstance(parsed, dict) or parsed.get('schema') not in KNOWN_SUBJECT_SCHEMAS:
            raise ValueError('unknown or competing metadata subject schema')

def _parent(db, card):
    cid = card['card_id']; _subject_schemas(db, cid)
    if card['language'] != 'ja': raise ValueError('Japanese official identity required')
    if db.execute('SELECT 1 FROM source_correction_evidence WHERE language=? AND set_code=? AND collector_number=?',
            (card['language'],card['set_code'],card['collector_number'])).fetchone():
        raise ValueError('source correction coordinate preserved')
    rows = db.execute("SELECT record_json FROM active_card_metadata_evidence WHERE card_id=? AND json_extract(record_json,'$.schema')='pokemon.official-card-metadata.v1'", (cid,)).fetchall()
    if len(rows) != 1: raise ValueError('one unchanged current official parent required')
    text = rows[0][0]; parent = publisher.parse(text)
    current = card_metadata.context(db, cid)
    if not current or current['status'] != 'official_coordinate_metadata_supported' or current['evidence_id'] != parent['evidence_id']:
        raise ValueError('official parent is not current')
    official = parent['official']
    if official.get('page_kind') != 'single_number' or len(official.get('numbered_entries', [])) != 1:
        raise ValueError('numbered-part scope cannot acquire page-level details')
    if any(official.get(key) is not None for key in ('card_type','hp','types','stage')):
        raise ValueError('positive official detail values must be preserved separately')
    return parent, text, current

def _source(db, card, source, text, endpoint):
    if (not isinstance(source, dict) or set(source) != SOURCE_FIELDS or source['provider'] != 'ptcg-database'
            or source['revision'] != publisher.PTCG_REVISION or not isinstance(text,str)
            or not re.fullmatch(r'data_jp/[A-Za-z0-9_-]+/[0-9]+\.json', source['relative_path'])):
        raise ValueError('closed pinned publisher source required')
    raw = text.encode('utf-8')
    if (not 1 <= len(raw) <= 2097152 or source['bytes'] != len(raw) or source['sha256'] != sha(raw)
            or source['provenance'] != 'ptcg-database:' + publisher.PTCG_REVISION + ':' + source['relative_path'] + ':sha256:' + sha(raw)):
        raise ValueError('exact bounded pinned source bytes required')
    doc = publisher.parse(raw)
    if (not isinstance(doc,dict) or type(doc.get('jp_id')) is not int
            or str(doc['jp_id']) != source['native_id'] or source['relative_path'].rsplit('/',1)[1] != source['native_id'] + '.json'
            or doc.get('name') != card['name'] or publisher.identity_of(doc) != (card['set_code'],card['collector_number'])
            or doc.get('url') != 'https://www.pokemon-card.com/card-search/details.php/card/' + source['native_id']
            or source['declared_card_url'] != doc['url']):
        raise ValueError('exact named native publisher identity required')
    ref = publisher.exact_reference(db, card, doc)
    attrs = {k:v for k,v in {'source_jp_id':doc.get('jp_id'),'card_type':doc.get('card_type'),
        'hp':doc.get('hp'),'types':doc.get('types'),'illustrator':doc.get('author')}.items() if v is not None}
    if ref['provenance'] != source['provenance'] or ref['rarity'] != doc.get('rarity') or publisher.parse(ref['attributes_json']) != attrs:
        raise ValueError('exact current source reference and literal attributes required')
    if endpoint is None:
        if card['provenance'] != source['provenance'] or publisher.parse(card['attributes_json']).get('source_jp_id') != doc['jp_id']:
            raise ValueError('exact direct pinned card required')
    else:
        if (not isinstance(endpoint,dict) or set(endpoint) != {'provider','revision','relative_path','sha256','document_text'}
                or endpoint['provider'] != 'tcgdex' or endpoint['revision'] != publisher.TCGDEX_REVISION
                or not isinstance(endpoint['document_text'],str)
                or not re.fullmatch(r'data-asia/[A-Za-z0-9_./-]+\.ts',endpoint['relative_path'])
                or any(part in ('','.','..') for part in endpoint['relative_path'].split('/'))):
            raise ValueError('explicit pinned endpoint source bytes required')
        raw_endpoint = endpoint['document_text'].encode('utf-8')
        if (not 1 <= len(raw_endpoint) <= 2097152 or sha(raw_endpoint) != endpoint['sha256']
                or card['provenance'] != 'tcgdex:' + publisher.TCGDEX_REVISION + ':' + endpoint['relative_path'] + ':sha256:' + endpoint['sha256']):
            raise ValueError('exact pinned endpoint provenance required')
    return doc, ref

def _details(doc, card):
    projected = publisher.fields(doc, card, [])
    out = {key:projected[key] for key in ('card_type_raw','hp','types','stage_raw','field_statuses')}
    if set(out['field_statuses']) != {'card_type','hp','types','stage'} or any(
            value not in ('source_supported','not_applicable_by_source_card_type','not_declared')
            for value in out['field_statuses'].values()):
        raise ValueError('unknown or conflicting source detail stays held')
    if out['field_statuses']['card_type'] != 'source_supported': raise ValueError('source card type must be declared')
    return out

def validate(row, db):
    if (not isinstance(row,dict) or set(row) != FIELDS or row['schema'] != SCHEMA or row['status'] != 'source_supported'
            or any(row[key] is not False for key in FALSE_CLAIMS)):
        raise ValueError('closed official-anchored details schema and false authority claims required')
    if type(row['revision']) is not int or row['revision'] < 1 or row['evidence_id'] != event_id(row):
        raise ValueError('detail event revision or digest invalid')
    card = snapshot(db,row['card_id'])
    if card != row['identity'] or supported_catalog.digest(card) != row['identity_sha256']:
        raise ValueError('detail raw identity changed')
    parent, parent_text, current = _parent(db,card)
    expected_parent = {'evidence_id':parent['evidence_id'],'record_json':parent_text,'record_json_sha256':sha(parent_text.encode('utf-8'))}
    if row['official_parent'] != expected_parent: raise ValueError('exact unchanged official parent text and digest required')
    doc, ref = _source(db,card,row['source'],row['source_document_text'],row['endpoint_source'])
    if ref != row['reference'] or supported_catalog.digest(ref) != row['reference_sha256']:
        raise ValueError('detail source reference changed')
    if row['source']['declared_card_url'] != parent['official']['url']:
        raise ValueError('source and official parent refer to different native cards')
    if row['details'] != _details(doc,card): raise ValueError('details must be exact admitted source literals')
    core.parse_time(row['recorded_at'])
    return row

def compile_evidence(db, cid, source_raw, relative_path, *, endpoint_source=None, recorded_at):
    card = snapshot(db,cid); parent,text,current = _parent(db,card); doc = publisher.parse(source_raw)
    ref = publisher.exact_reference(db,card,doc); h = sha(source_raw)
    revision = db.execute('SELECT COALESCE(MAX(revision),0)+1 FROM card_metadata_evidence WHERE card_id=?',(cid,)).fetchone()[0]
    row = dict(schema=SCHEMA,status='source_supported',revision=revision,card_id=cid,identity=card,
        identity_sha256=supported_catalog.digest(card),reference=ref,reference_sha256=supported_catalog.digest(ref),
        official_parent={'evidence_id':parent['evidence_id'],'record_json':text,'record_json_sha256':sha(text.encode('utf-8'))},
        source={'provider':'ptcg-database','revision':publisher.PTCG_REVISION,'native_id':str(doc['jp_id']),
            'relative_path':relative_path,'sha256':h,'bytes':len(source_raw),
            'provenance':'ptcg-database:'+publisher.PTCG_REVISION+':'+relative_path+':sha256:'+h,'declared_card_url':doc['url']},
        source_document_text=source_raw.decode('utf-8'),endpoint_source=endpoint_source,details=_details(doc,card),recorded_at=recorded_at,
        **{key:False for key in FALSE_CLAIMS})
    row['evidence_id'] = event_id(row)
    return validate(row,db)

def import_evidence(db, rows):
    rows = list(rows)
    if len({row.get('card_id') for row in rows}) != len(rows): raise ValueError('one explicit detail event per subject in batch required')
    for row in rows: validate(row,db)
    db.execute('SAVEPOINT official_anchored_details_import')
    try:
        for row in rows:
            prior = db.execute('SELECT * FROM card_metadata_evidence WHERE evidence_id=?',(row['evidence_id'],)).fetchone()
            text = json.dumps(row,ensure_ascii=False,sort_keys=True)
            if prior:
                if prior['record_json'] != text: raise ValueError('immutable detail event changed')
                continue
            previous = db.execute('SELECT COALESCE(MAX(revision),0) FROM card_metadata_evidence WHERE card_id=?',(row['card_id'],)).fetchone()[0]
            if row['revision'] != previous + 1: raise ValueError('detail event must use next explicit global revision')
            db.execute('INSERT INTO card_metadata_evidence VALUES (?,?,?,?)',(row['evidence_id'],row['card_id'],row['revision'],text))
    except BaseException:
        db.execute('ROLLBACK TO official_anchored_details_import'); db.execute('RELEASE official_anchored_details_import'); raise
    db.execute('RELEASE official_anchored_details_import')
    return len(rows)

def context(db, cid):
    saved = db.execute("SELECT 1 FROM card_metadata_evidence WHERE card_id=? AND json_extract(record_json,'$.schema')=?",(cid,SCHEMA)).fetchone()
    if saved is None: return None
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name=? AND type='view'",(VIEW,)).fetchone():
        raise ValueError('official-anchored details view missing')
    active = db.execute('SELECT record_json FROM '+VIEW+' WHERE card_id=?',(cid,)).fetchall()
    if len(active) != 1: raise ValueError('official-anchored details stale or held')
    row = validate(publisher.parse(active[0][0]),db); official = card_metadata.context(db,cid)['official']
    return dict(schema=SCHEMA,status='official_anchored_source_details_supported',evidence_id=row['evidence_id'],
        identity=row['identity'],identity_sha256=row['identity_sha256'],reference=row['reference'],reference_sha256=row['reference_sha256'],
        official_parent={'evidence_id':row['official_parent']['evidence_id'],'record_json_sha256':row['official_parent']['record_json_sha256'],
            'url':official['url'],'page_sha256':official['page_sha256'],'fetched_at':official['fetched_at'],
            'set_code':official['set_code'],'collector_number':official['collector_number'],'page_kind':official['page_kind']},
        source=row['source'],endpoint_source=({key:value for key,value in row['endpoint_source'].items() if key!='document_text'} if row['endpoint_source'] is not None else None),
        details=row['details'],claims_scope='Pinned source detail literals anchored to the unchanged official identity; existing official rarity and artist authority preserved.',
        **{key:False for key in FALSE_CLAIMS})
