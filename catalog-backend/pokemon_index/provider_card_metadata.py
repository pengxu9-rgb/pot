"""Literal exact native-provider metadata; never physical or trading authority."""
from __future__ import annotations
import hashlib, json, math, re, urllib.parse
from . import core, supported_catalog

SCHEMA = 'pokemon.provider-card-metadata.v1'
DETAIL_SCHEMA = 'pokemon.provider-card-metadata.v2'
OBSERVED_SCHEMA = 'pokemon.provider-card-metadata.v3'
OBSERVATION_SCHEMA = 'pokemon.provider-native-source-observation.v1'
DETAIL_SCHEMAS = (DETAIL_SCHEMA, OBSERVED_SCHEMA)
SCHEMAS = (SCHEMA, *DETAIL_SCHEMAS)
# Exact rarity vocabulary from pinned TCGDex interfaces.d.ts; this is a type vocabulary, not card data.
PROVIDER_RARITY_TYPE_SOURCE_SHA256 = '0478a9b3f6d62b657877b6aacd123a52fc9217aa8cc4c8c5d875e764ebad45b9'
SUPPORTED_PROVIDER_RARITIES = frozenset(['ACE SPEC Rare', 'Amazing Rare', 'Black White Rare', 'Character Rare', 'Character Super Rare', 'Classic Collection', 'Common', 'Crown', 'Double rare', 'Four Diamond', 'Full Art Trainer', 'Futuristic Rare', 'Holo Rare', 'Holo Rare V', 'Holo Rare VMAX', 'Holo Rare VSTAR', 'Hyper rare', 'Illustration rare', 'LEGEND', 'Mega Attack Rare', 'Mega Hyper Rare', 'None', 'One Diamond', 'One Shiny', 'One Star', 'Pikachu Rare', 'Prism Star', 'Promo', 'RGB Rare', 'Radiant Rare', 'Rare', 'Rare Holo', 'Rare Holo LV.X', 'Rare PRIME', 'Secret Rare', 'Shiny Ultra Rare', 'Shiny rare', 'Shiny rare V', 'Shiny rare VMAX', 'Special illustration rare', 'Three Diamond', 'Three Star', 'Triple Rare', 'Two Diamond', 'Two Shiny', 'Two Star', 'Ultra Rare', 'Uncommon'])
PROVIDER_CATEGORIES = frozenset(('Pokemon','Trainer','Energy'))
PROVIDER_TYPES = frozenset(('Colorless','Darkness','Dragon','Fairy','Fighting','Fire','Grass','Lightning','Metal','Psychic','Water'))
PROVIDER_STAGES = frozenset(('Basic','BREAK','LEVEL-UP','MEGA','RESTORED','Stage1','Stage2','VMAX','V-UNION','Baby','VSTAR'))


def details(document):
    """Project declared card schema fields without inventing absent/N/A values."""
    category = document.get('category')
    if category is not None and category not in PROVIDER_CATEGORIES:
        raise ValueError('unsupported literal provider card category')
    if category is None and any(document.get(field) is not None for field in ('hp','types','stage')):
        raise ValueError('HP, types and stage require an explicitly declared source category')
    pokemon = category == 'Pokemon'
    stage_literal = document.get('stage')
    if stage_literal is not None and stage_literal not in PROVIDER_STAGES:
        raise ValueError('unsupported literal provider stage')
    hp = document.get('hp') if pokemon else None
    if hp is not None and (type(hp) is not int or not 1 <= hp <= 10000):
        raise ValueError('literal provider Pokémon HP must be a bounded integer')
    kinds = document.get('types') if pokemon else None
    if kinds is not None and (not isinstance(kinds,list) or not 1 <= len(kinds) <= 4
            or any(kind not in PROVIDER_TYPES for kind in kinds) or len(set(kinds)) != len(kinds)):
        raise ValueError('literal provider Pokémon types must match its pinned vocabulary')
    stage = stage_literal if pokemon else None
    states = {'category':'source_declared' if category is not None else 'not_declared'}
    for field,value in (('hp',hp),('types',kinds),('stage',stage)):
        states[field] = 'source_declared' if value is not None else ('not_declared' if pokemon or category is None else 'not_applicable')
    return dict(category=category,hp=hp,types=kinds,stage=stage,stage_source_literal=stage_literal,field_statuses=states)


FALSE_CLAIMS = ('physical_finish_verified', 'listing_copy_verified', 'price_comparable',
    'automatic_offer_join_allowed', 'display_allowed', 'public_display_allowed',
    'source_access_approved', 'matching_enable_allowed', 'raw_rarity_overwrite_allowed')
FIELDS = {'schema','status','evidence_id','revision','card_id','identity','identity_sha256',
    'source','source_document_text','acquisition_receipt_text','provider','recorded_at'} | set(FALSE_CLAIMS)

def digest(raw): return hashlib.sha256(raw).hexdigest()
def event_id(row):
    return 'provider-metadata:' + supported_catalog.digest({key:value for key,value in row.items() if key != 'evidence_id'})

def parse(raw):
    def finite_float(value):
        number = float(value)
        if not math.isfinite(number): raise ValueError('invalid provider JSON nonfinite number')
        return number
    def invalid_constant(value):
        raise ValueError('invalid provider JSON constant: '+value)
    def unique(pairs):
        result = {}
        for key,value in pairs:
            if key in result: raise ValueError('duplicate provider JSON key')
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=unique, parse_constant=invalid_constant, parse_float=finite_float)

def literal(value, field):
    if value is None: return None
    if field == 'rarity':
        if value not in SUPPORTED_PROVIDER_RARITIES: raise ValueError('unsupported literal provider rarity')
        return value
    if not isinstance(value,str) or not value or value != value.strip() or len(value)>160 \
            or any(ord(character)<32 for character in value) \
            or value.casefold() in {'unknown','none','null','n/a','na','not available','not declared','?','-'}:
        raise ValueError('nonliteral or placeholder provider '+field)
    return value

def same_number(left,right):
    return isinstance(left,str) and isinstance(right,str) and (left.casefold()==right.casefold() or
        left.isascii() and left.isdigit() and right.isascii() and right.isdigit() and int(left)==int(right))

def snapshot(db,cid):
    raw = db.execute('SELECT * FROM card WHERE card_id=?',(cid,)).fetchone()
    if raw is None: raise ValueError('unknown provider metadata card')
    return dict(raw)


def source_observation(card_id, native, url, raw, receipt_raw):
    """Validate original successful observation bytes; never rewrite a receipt.

    The receipt schema's producer prefix is descriptive. Its fixed suffix names
    the generic native-detail receipt format; status, framing, body and identity
    must satisfy this explicit protocol independently of that prefix.
    """
    receipt = parse(receipt_raw)
    def unicode_scalars(value):
        if isinstance(value,str): value.encode('utf8')
        elif isinstance(value,list):
            for item in value: unicode_scalars(item)
        elif isinstance(value,dict):
            for key,item in value.items(): unicode_scalars(key); unicode_scalars(item)
    unicode_scalars(receipt)
    if not isinstance(receipt,dict) or not isinstance(receipt.get('schema'),str) \
            or not re.fullmatch(r'pokemon\.[A-Za-z0-9_-]+-native-detail-receipt\.v1',receipt['schema']):
        raise ValueError('known native-detail observation receipt format required')
    ids = receipt.get('card_ids')
    if (receipt.get('outcome') != 'exact_native_document_captured'
            or receipt.get('request_dispatched') is not True
            or type(receipt.get('status')) is not int or receipt['status'] != 200
            or receipt.get('url') != url or receipt.get('final_url') != url
            or receipt.get('native_id') != native
            or not isinstance(ids,list) or not 1 <= len(ids) <= 256
            or any(not isinstance(cid,str) for cid in ids) or len(ids) != len(set(ids)) or card_id not in ids
            or receipt.get('location') is not None or receipt.get('body_read_error')
            or receipt.get('error_type') or receipt.get('reason')
            or receipt.get('retry_allowed') is not False or receipt.get('redirect_allowed') is not False
            or receipt.get('runtime_import_allowed') is not False or type(receipt.get('images_fetched')) is not int
            or receipt['images_fetched'] != 0
            or any(key in receipt and receipt[key] is not False for key in FALSE_CLAIMS)
            or receipt.get('raw_sha256') != digest(raw) or type(receipt.get('raw_bytes')) is not int
            or receipt['raw_bytes'] != len(raw) or not 1 <= len(raw) <= 2097152):
        raise ValueError('genuine successful exact dispatched native observation required')
    headers = receipt.get('headers')
    if not isinstance(headers,list) or not 1 <= len(headers) <= 256 \
            or any(not isinstance(item,list) or len(item)!=2 or any(not isinstance(v,str) for v in item) for item in headers):
        raise ValueError('original literal HTTP header list required')
    selected = {}
    for name,value in headers:
        key = name.casefold()
        if key in ('content-type','content-length','content-encoding','location','transfer-encoding'):
            if key in selected: raise ValueError('ambiguous original source HTTP headers')
            selected[key] = value
    mime = receipt.get('content_type'); length = receipt.get('content_length')
    if (not isinstance(mime,str) or mime.split(';')[0].strip().lower() != 'application/json'
            or selected.get('content-type') != mime
            or not isinstance(length,str) or not re.fullmatch('[0-9]+',length)
            or int(length) != len(raw) or selected.get('content-length') != length
            or 'location' in selected or 'transfer-encoding' in selected
            or receipt.get('transfer_encoding') not in (None,'')
            or receipt.get('content_encoding') not in (None,'identity')
            or selected.get('content-encoding') != receipt.get('content_encoding')):
        raise ValueError('complete consistent untransformed JSON observation framing required')
    if re.search(br'(?:cf-chl-|g-recaptcha|h-captcha|challenge-form|Enable JavaScript and cookies to continue|Sorry, you have been blocked|/cdn-cgi/challenge-platform/)',raw,re.I) \
            or re.search(br'<title[^>]*>\s*(?:just a moment|attention required|access denied|security verification|verify you are human|checking your browser)',raw,re.I):
        raise ValueError('provider challenge cannot qualify as source metadata')
    unicode_scalars(parse(raw.decode('utf8')))
    admitted,started,finished = (core.parse_time(receipt.get(key)) for key in ('admitted_at','dispatch_at','finished_at'))
    if not admitted <= started <= finished or not 0 <= (finished-started).total_seconds() <= 20:
        raise ValueError('bounded original observation timestamps required')
    return dict(schema=OBSERVATION_SCHEMA, receipt_format='pokemon.native-detail-receipt.v1',
        original_receipt_schema=receipt['schema'], original_receipt_sha256=digest(receipt_raw),
        original_outcome=receipt['outcome'], source_document_sha256=digest(raw), source_document_bytes=len(raw),
        native_card_id=native, url=url, source_finished_at=receipt['finished_at'],
        qualification='original dispatched200 complete framed native document; source-only metadata',
        original_receipt_rewritten=False, physical_finish_verified=False, source_access_approved=False,
        public_display_allowed=False, matching_enable_allowed=False)

def validate(row, db):
    if not isinstance(row,dict) or row.get('schema') not in SCHEMAS \
            or set(row)!=(FIELDS | {'source_observation'} if row['schema']==OBSERVED_SCHEMA else FIELDS) or row['status']!='source_supported':
        raise ValueError('unsupported provider metadata schema')
    if any(row[claim] is not False for claim in FALSE_CLAIMS):
        raise ValueError('provider metadata cannot authorize physical, usage, matching or commerce claims')
    if type(row['revision']) is not int or row['revision']<1 or row['evidence_id']!=event_id(row):
        raise ValueError('provider metadata digest or revision invalid')
    identity = snapshot(db,row['card_id'])
    if identity!=row['identity'] or supported_catalog.digest(identity)!=row['identity_sha256'] \
            or identity['language']!='en' or identity['variant']!='unverified_api_family' \
            or identity['match_eligible']!=0 or identity['rarity'] is not None:
        raise ValueError('exact current unresolved provider family required')
    if row['schema']==OBSERVED_SCHEMA and identity['display_allowed']!=0:
        raise ValueError('source observation cannot upgrade raw display authority')
    attrs = parse(identity['attributes_json']); ids = attrs.get('source_card_ids')
    if not isinstance(ids,list) or len(ids)!=1 or not isinstance(ids[0],str) \
            or not re.fullmatch(r'[A-Za-z0-9_.!%?-]{1,100}',ids[0]):
        raise ValueError('one literal stored native provider identity required')
    native = ids[0]; source = row['source']
    if set(source)!={'provider','native_card_id','url','sha256','bytes','fetched_at','provenance','receipt_sha256'} \
            or source['provider']!='tcgdex' or source['native_card_id']!=native \
            or source['url']!='https://api.tcgdex.net/v2/en/cards/'+urllib.parse.quote(native,safe=''):
        raise ValueError('exact direct native detail source required')
    raw = row['source_document_text'].encode('utf-8')
    receipt_raw = row['acquisition_receipt_text'].encode('utf-8')
    if not 1<=len(raw)<=2097152 or digest(raw)!=source['sha256'] or len(raw)!=source['bytes'] \
            or digest(receipt_raw)!=source['receipt_sha256'] \
            or source['provenance']!='tcgdex-card-detail:'+native+':sha256:'+source['sha256']:
        raise ValueError('provider source bytes or acquisition receipt changed')
    receipt = parse(receipt_raw)
    if row['schema'] == OBSERVED_SCHEMA:
        if supported_catalog.digest(row['source_observation']) != supported_catalog.digest(
                source_observation(row['card_id'],native,source['url'],raw,receipt_raw)):
            raise ValueError('exact known observation envelope and original bytes required')
    elif receipt.get('outcome')!='exact_current_native_document_captured' \
            or receipt.get('card_id')!=row['card_id'] or receipt.get('native_id')!=native \
            or receipt.get('url')!=source['url'] or receipt.get('final_url')!=source['url'] \
            or receipt.get('status')!=200 or receipt.get('location') is not None \
            or receipt.get('content_type','').split(';')[0].strip().lower()!='application/json' \
            or receipt.get('content_encoding') not in (None,'','identity') \
            or receipt.get('body_read_error') or receipt.get('raw_sha256')!=source['sha256'] \
            or receipt.get('raw_bytes')!=len(raw) or receipt.get('retry_allowed') is not False \
            or receipt.get('redirect_allowed') is not False or receipt.get('physical_finish_verified') is not False:
        raise ValueError('exact successful source acquisition receipt required')
    length = receipt.get('content_length')
    if length is not None and (not isinstance(length,str) or not length.isdigit() or int(length)!=len(raw)):
        raise ValueError('complete provider content length required')
    if source['fetched_at']!=receipt.get('finished_at') \
            or core.parse_time(row['recorded_at'])<core.parse_time(source['fetched_at']):
        raise ValueError('provider evidence cannot predate its source capture')
    document = parse(raw); release = document.get('set')
    number,denominator = identity['collector_number'].split('/',1)
    if not isinstance(release,dict) or document.get('id')!=native \
            or document.get('name')!=identity['name'] or not same_number(document.get('localId'),number) \
            or not isinstance(release.get('id'),str) or release['id'].casefold()!=identity['set_code'].casefold() \
            or native!=release['id']+'-'+document['localId'] \
            or any(value.get('language','en')!='en' for value in (document,release)):
        raise ValueError('exact native name, locale, set and collector number required')
    count = release.get('cardCount',{}).get('official')
    if denominator.isascii() and denominator.isdigit():
        if type(count) is not int or count!=int(denominator):
            raise ValueError('exact native official denominator required')
    elif denominator.casefold()!=identity['set_code'].casefold() or count!=0:
        raise ValueError('exact native nonnumeric denominator required')
    artist = literal(document.get('illustrator'),'illustrator')
    rarity = literal(document.get('rarity'),'rarity')
    expected = {'illustrator':artist, 'rarity':rarity,
        'illustrator_status':'source_declared' if artist is not None else 'not_declared',
        'rarity_status':'provider_declared_none' if rarity == 'None' else 'source_declared' if rarity is not None else 'not_declared'}
    if row['schema'] in DETAIL_SCHEMAS: expected['card_details'] = details(document)
    if row['provider']!=expected or (artist is None and rarity is None and
            (row['schema'] not in DETAIL_SCHEMAS or 'source_declared' not in expected['card_details']['field_statuses'].values())):
        raise ValueError('provider values must be direct literal nonempty source facts')
    if row['schema'] == OBSERVED_SCHEMA:
        existing = db.execute("SELECT value,provenance,rights_reference FROM card_facet WHERE card_id=? AND facet_type='illustrator'",(row['card_id'],))
        if any(dict(value)!=dict(value=artist,provenance=source['provenance'],rights_reference=source['url']) for value in existing):
            raise ValueError('observation cannot hide or replace a positive artist facet')
    return row

def compile_evidence(db,cid,url,document_raw,receipt_raw,*,recorded_at,revision=1,include_card_details=False):
    identity = snapshot(db,cid); document = parse(document_raw); receipt = parse(receipt_raw)
    native = parse(identity['attributes_json']).get('source_card_ids',[None])[0]
    row = dict(schema=DETAIL_SCHEMA if include_card_details else SCHEMA,status='source_supported',card_id=cid,revision=revision,
        identity=identity,identity_sha256=supported_catalog.digest(identity),
        source=dict(provider='tcgdex',native_card_id=native,url=url,sha256=digest(document_raw),
            bytes=len(document_raw),fetched_at=receipt.get('finished_at'),
            provenance='tcgdex-card-detail:'+str(native)+':sha256:'+digest(document_raw),
            receipt_sha256=digest(receipt_raw)),source_document_text=document_raw.decode('utf-8'),
        acquisition_receipt_text=receipt_raw.decode('utf-8'),
        provider={'illustrator':literal(document.get('illustrator'),'illustrator'),
                  'rarity':literal(document.get('rarity'),'rarity'),
                  'illustrator_status':'source_declared' if document.get('illustrator') is not None else 'not_declared',
                  'rarity_status':'provider_declared_none' if document.get('rarity') == 'None' else 'source_declared' if document.get('rarity') is not None else 'not_declared'},recorded_at=recorded_at,
        **{claim:False for claim in FALSE_CLAIMS})
    if include_card_details: row['provider']['card_details'] = details(document)
    row['evidence_id']=event_id(row)
    return validate(row,db)


def compile_observed_evidence(db,cid,url,document_raw,receipt_raw,*,recorded_at,revision=1):
    """Prepare metadata from the strict observation protocol; perform no import."""
    identity = snapshot(db,cid); document = parse(document_raw); receipt = parse(receipt_raw)
    native = parse(identity['attributes_json']).get('source_card_ids',[None])[0]
    observation = source_observation(cid,native,url,document_raw,receipt_raw)
    row = dict(schema=OBSERVED_SCHEMA,status='source_supported',card_id=cid,revision=revision,
        identity=identity,identity_sha256=supported_catalog.digest(identity),
        source=dict(provider='tcgdex',native_card_id=native,url=url,sha256=digest(document_raw),
            bytes=len(document_raw),fetched_at=receipt.get('finished_at'),
            provenance='tcgdex-card-detail:'+str(native)+':sha256:'+digest(document_raw),
            receipt_sha256=digest(receipt_raw)),source_document_text=document_raw.decode('utf8'),
        acquisition_receipt_text=receipt_raw.decode('utf8'),source_observation=observation,
        provider=dict(illustrator=literal(document.get('illustrator'),'illustrator'),
            rarity=literal(document.get('rarity'),'rarity'),
            illustrator_status='source_declared' if document.get('illustrator') is not None else 'not_declared',
            rarity_status='provider_declared_none' if document.get('rarity')=='None' else 'source_declared' if document.get('rarity') is not None else 'not_declared',
            card_details=details(document)),recorded_at=recorded_at,**{claim:False for claim in FALSE_CLAIMS})
    row['evidence_id']=event_id(row)
    return validate(row,db)

def import_evidence(db,rows):
    rows=list(rows)
    for row in rows: validate(row,db)
    with db:
        for row in rows:
            prior = db.execute('SELECT * FROM card_metadata_evidence WHERE card_id=? ORDER BY revision DESC LIMIT 1',(row['card_id'],)).fetchone()
            encoded=json.dumps(row,ensure_ascii=False,sort_keys=True)
            if prior and prior['evidence_id']==row['evidence_id']:
                if prior['record_json']!=encoded: raise ValueError('provider metadata digest collision')
                continue
            if row['revision']!=(prior['revision']+1 if prior else 1):
                raise ValueError('provider metadata revisions must be consecutive')
            artist=row['provider']['illustrator']
            existing = list(db.execute("SELECT value,provenance,rights_reference FROM discovery_card_facet WHERE card_id=? AND facet_type='illustrator'",(row['card_id'],))) if artist or row['schema']==OBSERVED_SCHEMA else []
            if row['schema'] == OBSERVED_SCHEMA and prior and parse(prior['record_json']).get('schema') not in SCHEMAS:
                raise ValueError('observation cannot supersede unknown or competing metadata authority')
            retained_artist = bool(row['schema'] in DETAIL_SCHEMAS and prior and parse(prior['record_json']).get('schema') in SCHEMAS
                and existing and all(dict(item)==dict(value=artist,provenance=row['source']['provenance'],rights_reference=row['source']['url']) for item in existing))
            if existing and not retained_artist:
                raise ValueError('provider metadata cannot replace an existing artist authority')
            db.execute('INSERT INTO card_metadata_evidence VALUES (?,?,?,?)',(row['evidence_id'],row['card_id'],row['revision'],encoded))
            if artist and not retained_artist:
                db.execute('INSERT INTO card_facet VALUES (?,?,?,?,?)',
                    (row['card_id'],'illustrator',artist,row['source']['provenance'],row['source']['url']))
    return len(rows)

def context(db,cid):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='active_provider_card_metadata_evidence'").fetchone():
        if db.execute("SELECT 1 FROM card_metadata_evidence WHERE card_id=? AND json_extract(record_json,'$.schema') IN (?,?,?)",(cid,*SCHEMAS)).fetchone():
            raise ValueError('provider metadata view missing; rebuild the snapshot')
        return None
    saved=db.execute('SELECT record_json FROM active_provider_card_metadata_evidence WHERE card_id=?',(cid,)).fetchone()
    if saved is None:
        if db.execute("SELECT 1 FROM card_metadata_evidence WHERE card_id=? AND json_extract(record_json,'$.schema')=?",(cid,OBSERVED_SCHEMA)).fetchone():
            raise ValueError('observed provider metadata is stale or its view requires rebuild')
        return None
    row=validate(parse(saved[0]),db)
    if row['schema']==OBSERVED_SCHEMA:
        heads=list(db.execute('SELECT evidence_id,revision FROM card_metadata_evidence WHERE card_id=? AND revision>=? LIMIT 2',(cid,row['revision'])))
        if len(heads)!=1 or heads[0]['evidence_id']!=row['evidence_id'] or heads[0]['revision']!=row['revision']:
            raise ValueError('observed provider metadata has a competing or unknown current head')
    return dict(schema='pokemon.provider-card-metadata-context.v2' if row['schema'] in DETAIL_SCHEMAS else 'pokemon.provider-card-metadata-context.v1',
        status='provider_native_metadata_supported',evidence_id=row['evidence_id'],
        identity=row['identity'],
        source=row['source'],provider=row['provider'],identity_sha256=row['identity_sha256'],
        claims_scope='literal native card metadata; physical printing, copy, usage and commerce unverified',
        **{claim:False for claim in FALSE_CLAIMS})
