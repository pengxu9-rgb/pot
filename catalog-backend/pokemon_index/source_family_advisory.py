"""Advisory source-card family facts, never exact physical-printing facts.

The immutable capture root admits retained observations independently of a
submitted event. The active root commits current raw identities and all-schema
ledger heads. Neither root is reconstructed from a response by its consumer.
"""
import copy,datetime,hashlib,json,math,re,urllib.parse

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

# Pure compiler contract. Storage/snapshot adapters are defined separately below.
SCHEMA = 'pokemon.source-card-family-advisory-evidence.v1'
CONTEXT_SCHEMA = 'pokemon.source-card-family-advisory-context.v1'
SCOPE = 'advisory_source_card_family_only'
FLAGS = ('physical_printing_verified','physical_finish_verified','listing_copy_verified',
    'matching_enable_allowed','price_comparable','automatic_offer_join_allowed',
    'display_allowed','public_display_allowed','source_access_approved',
    'raw_rarity_overwrite_allowed','raw_identity_overwrite_allowed',
    'physical_variant_mapping_established','printed_number_verified','same_artwork_verified')
IDENTITY_FIELDS = {'card_id','language','set_code','collector_number','variant','name',
    'rarity','provenance','match_eligible','display_allowed','rights_reference','attributes_json'}
FIELDS = {'schema','scope','evidence_id','revision','card_id','identity','identity_sha256',
    'association','observation','source_facts','variant_uncertainty','authority_snapshot_sha256','recorded_at'} | set(FLAGS)
SOURCE_FIELDS = {'category','hp','types','stage','stage_source_literal','field_statuses'}
def canonical(value):
    return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def digest(raw):return hashlib.sha256(raw).hexdigest()
def value_digest(value):return digest(canonical(value))
def parse(raw):
    def pairs(items):
        out = {}
        for key,value in items:
            if key in out:raise ValueError('duplicate source JSON key')
            out[key] = value
        return out
    def number(s):
        value = float(s)
        if not math.isfinite(value):raise ValueError('nonfinite source JSON')
        return value
    def invalid(s):raise ValueError('nonfinite source JSON')
    return json.loads(raw,object_pairs_hook=pairs,parse_float=number,parse_constant=invalid)
def timestamp(text):
    value = datetime.datetime.fromisoformat(text.replace('Z','+00:00'))
    if value.tzinfo is None:raise ValueError('aware source timestamp required')
    return value
def event_id(row):return 'source-family-advisory:'+value_digest({k:v for k,v in row.items()if k!='evidence_id'})
def exact_keys(value,keys):
    if type(value)is not dict or set(value)!=set(keys):raise ValueError('unknown/missing family contract field')
def check_identity(identity):
    exact_keys(identity,IDENTITY_FIELDS)
    if identity['language']!='en' or not identity['card_id'].startswith('en:'):
        raise ValueError('prototype supports explicitly reviewed English families only')
    if type(identity['match_eligible'])is not int or identity['match_eligible']not in(0,1) or type(identity['display_allowed'])is not int or identity['display_allowed']!=0:
        raise ValueError('raw flags must be preserved integer facts')
    if type(identity['attributes_json'])is not str:raise ValueError('raw attributes unchanged')
    parse(identity['attributes_json'])
def association_for(current,approved_capture,module_bytes):
    """approved_capture is an independent admission input, never derived from row."""
    target = approved_capture['target']
    matches = [m for m in target['memberships']if m['card_id']==current['card_id']]
    if len(matches)!=1 or matches[0]['card_snapshot']!=current:
        raise ValueError('one exact current raw membership required')
    proof = matches[0]['source_proof']
    if proof['kind']!='exact_pinned_module_filename_and_provider_compiler_ID_rule':
        raise ValueError('explicit pinned compiler/module family association required')
    for role in ('card_module','set_module'):
        item = proof[role]
        if digest(module_bytes[item['archive_member']])!=item['sha256']:
            raise ValueError('pinned native module bytes changed')
    # No alias, normal/default variant, size, stamp or variantId mapping is made.
    return {'kind':proof['kind'],'native_card_id':target['native_id'],
        'local_id':target['local_id'],'set_id':target['set_id'],
        'compiler_source_sha256':proof['compiler_source_sha256'],
        'card_module':proof['card_module'],'set_module':proof['set_module']}
def project_variant_uncertainty(current,document):
    flags = document.get('variants')
    if flags is not None and (type(flags)is not dict or any(type(k)is not str or type(v)is not bool for k,v in flags.items())):
        raise ValueError('literal family variant flags must be boolean')
    entries = document.get('variants_detailed')
    if entries is not None and (type(entries)is not list or len(entries)>100 or any(type(e)is not dict for e in entries)):
        raise ValueError('bounded literal detailed variants required')
    observed = None
    if entries is not None:
        observed = []
        for item in entries:
            view = {k:item[k]for k in ('type','size','stamp','variantId')if k in item}
            for k,v in view.items():
                if k=='stamp':
                    if type(v)is not list or any(type(x)is not str or not x or len(x)>160 for x in v):raise ValueError('literal source stamp list required')
                elif type(v)is not str or not v or len(v)>160:raise ValueError('literal source variant labels required')
            observed.append(view)
    return {'raw_variant_unchanged':current['variant'],
        'raw_attributes_unchanged':current['attributes_json'],
        'literal_provider_flags':flags,'literal_provider_variants':observed,
        'physical_variant_mapping_established':False,
        'standard_or_opaque_mapping_inferred':False}
def validate_original_framing(receipt,raw):
    """Same single literal-header/scalar/body contract as the accepted observer."""
    headers = receipt.get('headers')
    if not isinstance(headers,list) or not 1 <= len(headers) <= 256 or any(not isinstance(item,list) or len(item)!=2 or any(not isinstance(v,str) for v in item) for item in headers):
        raise ValueError('original literal HTTP header list required')
    selected = {}
    for name,value in headers:
        key = name.casefold()
        if key in ('content-type','content-length','content-encoding','location','transfer-encoding'):
            if key in selected:raise ValueError('ambiguous original source HTTP headers')
            selected[key] = value
    mime = receipt.get('content_type');length = receipt.get('content_length')
    if not isinstance(mime,str) or mime.split(';')[0].strip().lower()!='application/json' or selected.get('content-type')!=mime or not isinstance(length,str) or not re.fullmatch('[0-9]+',length) or int(length)!=len(raw) or selected.get('content-length')!=length or 'location'in selected or 'transfer-encoding'in selected or receipt.get('transfer_encoding')not in(None,'') or receipt.get('content_encoding')not in(None,'identity') or selected.get('content-encoding')!=receipt.get('content_encoding'):
        raise ValueError('complete consistent untransformed JSON observation framing required')
def compile_evidence(current,current_authorities,approved_capture,document_raw,receipt_raw,module_bytes,*,recorded_at,revision=1):
    check_identity(current)
    exact_keys(current_authorities,{'illustrator_facets','official_context','pinned_publisher_context','source_correction_context'})
    if type(current_authorities['illustrator_facets'])is not list or any(current_authorities[k]is not None and type(current_authorities[k])is not dict for k in ('official_context','pinned_publisher_context','source_correction_context')) or len(canonical(current_authorities))>65536:
        raise ValueError('bounded current authority snapshot required')
    if type(revision)is not int or revision<1:raise ValueError('explicit positive revision required')
    if not 1<=len(document_raw)<=2*1024*1024 or not 1<=len(receipt_raw)<=256*1024:
        raise ValueError('bounded captured source buffers required')
    # Original closed capture and receipt are never rewritten into an old schema.
    if digest(document_raw)!=approved_capture['source_document_sha256'] or digest(receipt_raw)!=approved_capture['source_receipt_sha256']:
        raise ValueError('independently approved original capture hashes required')
    association = association_for(current,approved_capture,module_bytes)
    target = approved_capture['target'];native = association['native_card_id'];url = target['detail_URL']
    if url!='https://api.tcgdex.net/v2/en/cards/'+urllib.parse.quote(native,safe='') or approved_capture['source_document_ref']!=url:
        raise ValueError('exact literal native source URL required')
    receipt = parse(receipt_raw)
    validate_original_framing(receipt,document_raw)
    if receipt.get('schema')!='pokemon.EN774-native-detail-receipt.v1' or receipt.get('outcome')!='exact_native_document_captured' or receipt.get('status')!=200 or receipt.get('request_dispatched')is not True or receipt.get('native_id')!=native or receipt.get('url')!=url or receipt.get('final_url')!=url or receipt.get('location')is not None or receipt.get('body_read_error') or receipt.get('error_type'):
        raise ValueError('unchanged genuinely successful original receipt required')
    if receipt.get('card_ids')!=[m['card_id']for m in target['memberships']] or current['card_id']not in receipt['card_ids']:
        raise ValueError('exact original multi-membership capture roster required')
    if receipt.get('raw_sha256')!=digest(document_raw) or receipt.get('raw_bytes')!=len(document_raw) or receipt.get('content_type','').split(';')[0].strip().lower()!='application/json' or receipt.get('content_encoding')not in(None,'','identity') or receipt.get('retry_allowed')is not False or receipt.get('redirect_allowed')is not False or receipt.get('runtime_import_allowed')is not False or receipt.get('images_fetched')!=0:
        raise ValueError('complete original capture and false admission required')
    length = receipt.get('content_length')
    if length is not None and (type(length)is not str or not length.isdigit() or int(length)!=len(document_raw)):
        raise ValueError('exact source content length required')
    document = parse(document_raw);release = document.get('set')
    numerator,denominator = current['collector_number'].split('/',1)
    if type(release)is not dict or document.get('id')!=native or document.get('name')!=current['name'] or document.get('localId')!=target['local_id'] or not same_number(document.get('localId'),numerator) or release.get('id')!=target['set_id'] or release['id'].casefold()!=current['set_code'].casefold() or native!=release['id']+'-'+document['localId'] or any(v.get('language','en')!='en'for v in(document,release)):
        raise ValueError('exact compiler-proved native name/locale/full coordinate required')
    count = release.get('cardCount',{}).get('official')
    if denominator.isascii()and denominator.isdigit():
        if type(count)is not int or count!=int(denominator):raise ValueError('literal official denominator required')
    elif denominator.casefold()!=current['set_code'].casefold()or type(count)is not int or count!=0:
        raise ValueError('literal declared zero official count required; never substitute total')
    if timestamp(recorded_at)<timestamp(receipt['finished_at']) or approved_capture['captured_at']!=receipt['finished_at']:
        raise ValueError('evidence must follow actual recorded source completion')
    artist = literal(document.get('illustrator'),'illustrator')
    rarity = literal(document.get('rarity'),'rarity')
    row = {'schema':SCHEMA,'scope':SCOPE,'revision':revision,'card_id':current['card_id'],
        'identity':copy.deepcopy(current),'identity_sha256':value_digest(current),
        'authority_snapshot_sha256':value_digest(current_authorities),
        'association':copy.deepcopy(association),
        'observation':{'native_card_id':native,'url':url,'source_sha256':digest(document_raw),
            'source_bytes':len(document_raw),'receipt_sha256':digest(receipt_raw),
            'captured_at':receipt['finished_at'],'receipt_schema':receipt['schema']},
        'source_facts':{'card_details':details(document),'illustrator':artist,
            'illustrator_status':'source_declared'if artist is not None else'not_declared',
            'rarity_literal':rarity,'rarity_status':'source_declared'if rarity is not None else'not_declared'},
        'variant_uncertainty':project_variant_uncertainty(current,document),
        'recorded_at':recorded_at,**{claim:False for claim in FLAGS}}
    row['evidence_id'] = event_id(row)
    return row
def validate(row,current,current_authorities,approved_capture,document_raw,receipt_raw,module_bytes):
    exact_keys(row,FIELDS)
    if row['schema']!=SCHEMA or row['scope']!=SCOPE or any(row[k]is not False for k in FLAGS):
        raise ValueError('family facts cannot authorize printing, matching, usage or commerce')
    expected = compile_evidence(current,current_authorities,approved_capture,document_raw,receipt_raw,module_bytes,
        recorded_at=row['recorded_at'],revision=row['revision'])
    if row!=expected:raise ValueError('family evidence changed or stale; no prior fallback')
    return row
def select_context(heads,current,current_authorities,approved_capture,document_raw,receipt_raw,module_bytes):
    """Prototype of a global ledger-head check; no SQL/view/import is performed.

    The caller must supply every metadata head for this exact card, not a filtered
    list of known family rows. A future integration must prove that global query.
    """
    if type(heads)is not list:raise ValueError('global metadata head roster required')
    if not heads:return None
    for row in heads:
        if type(row)is not dict or row.get('card_id')!=current['card_id'] or type(row.get('revision'))is not int or row['revision']<1:
            raise ValueError('invalid global metadata head')
    latest = max(row['revision']for row in heads)
    matches = [row for row in heads if row['revision']==latest]
    if len(matches)!=1 or matches[0].get('schema')!=SCHEMA:
        raise ValueError('competing/unknown global head; never select earlier family facts')
    row = validate(matches[0],current,current_authorities,approved_capture,document_raw,receipt_raw,module_bytes)
    return {'schema':CONTEXT_SCHEMA,'scope':SCOPE,'evidence':copy.deepcopy(row),
        'display_label':'Source card family facts',
        'scope_note':'Family reference only. Printing, finish, copy and printed-number verification remain unestablished.',
        'existing_card_fields_must_remain_unchanged':True}


# The pure V2 compiler above is retained byte-for-byte below its module header.
# These storage adapters add independent admission and current-snapshot guards.
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
import os, stat

LEDGER_SCHEMA = 'pokemon.source-card-family-advisory-ledger.v1'
ACTIVE_CONTEXT_SCHEMA = 'pokemon.source-card-family-advisory-context.v2'
CAPSULE_SCHEMA = 'pokemon.source-card-family-admission-capsule.v1'
CAPTURE_LEAF_SCHEMA = 'pokemon.source-card-family-capture-leaf.v1'
ACTIVE_LEAF_SCHEMA = 'pokemon.source-card-family-active-leaf.v1'
PROOF_SCHEMA = 'pokemon.source-card-family-merkle-proof.v1'
STATUS_SCHEMA = 'pokemon.source-card-family-admission-status.v1'
CAPSULE_NAME = 'source-family-admission-v1.json'
CAPSULE_PATH = Path(__file__).with_name(CAPSULE_NAME)
MAX_LEAVES = 4096
MAX_RECORD_BYTES = 256 * 1024
MAX_MODULE_BYTES = 128 * 1024
MAX_SNAPSHOT_ROWS = 256
MAX_SNAPSHOT_BYTES = 64 * 1024
HEX = re.compile('[a-f0-9]{64}')
CAPSULE_FIELDS = {'schema','scope','capture_root','capture_count','active_root',
    'active_count','database_sha256','parent_database_sha256','source_policy_sha256',
    'accepted_capture_review_sha256','accepted_capture_stream_sha256'}
INPUT_FIELDS = {'approved_capture','source_document_text','source_receipt_text','module_texts'}
LEDGER_FIELDS = {'schema','evidence_id','card_id','revision','family_evidence',
    'source_inputs','reference_snapshot_sha256','frontend_projection_sha256','capture_proof','active_proof'}
ACTIVE_FIELDS = {'schema','card_id','identity_sha256','global_head',
    'evidence_sha256','source_sha256','receipt_sha256','association_sha256',
    'capture_leaf_sha256','authority_snapshot_sha256','reference_snapshot_sha256','frontend_projection_sha256'}
_native_scope = ContextVar('source_family_native_snapshot', default=None)

def _hex(value):
    if type(value) is not str or HEX.fullmatch(value) is None:
        raise ValueError('exact SHA256 required')
    return value

def leaf_hash(value):
    return digest(b'\x00' + canonical(value))

def node_hash(left, right):
    return digest(b'\x01' + bytes.fromhex(_hex(left)) + bytes.fromhex(_hex(right)))

EMPTY_ROOT = digest(b'\x02')

def merkle_tree(leaves):
    """Unique exact card IDs, bytewise UTF8 order, duplicate-last odd nodes."""
    if type(leaves) is not list or not 1 <= len(leaves) <= MAX_LEAVES:
        raise ValueError('bounded nonempty Merkle leaf roster required')
    if any(type(row) is not dict or type(row.get('card_id')) is not str for row in leaves):
        raise ValueError('exact leaf card ID required')
    ordered = sorted(leaves, key=lambda row:row['card_id'].encode('utf8'))
    if len({row['card_id'] for row in ordered}) != len(ordered):
        raise ValueError('duplicate Merkle card ID')
    levels = [[leaf_hash(row) for row in ordered]]
    while len(levels[-1]) > 1:
        old = levels[-1]
        levels.append([node_hash(old[i], old[i+1] if i+1<len(old) else old[i])
                       for i in range(0,len(old),2)])
    proofs = {}
    for index,row in enumerate(ordered):
        position = index; siblings = []
        for level in levels[:-1]:
            other = position ^ 1
            siblings.append(level[other] if other < len(level) else level[position])
            position //= 2
        proofs[row['card_id']] = {'schema':PROOF_SCHEMA,'index':index,
            'count':len(ordered),'siblings':siblings}
    return levels[-1][0], proofs

def verify_proof(leaf, proof, root, count):
    exact_keys(proof, {'schema','index','count','siblings'})
    if (proof['schema'] != PROOF_SCHEMA or type(count) is not int
            or not 1 <= count <= MAX_LEAVES or proof['count'] != count
            or type(proof['count']) is not int or type(proof['index']) is not int
            or not 0 <= proof['index'] < count or type(proof['siblings']) is not list
            or len(proof['siblings']) != (count-1).bit_length()):
        raise ValueError('invalid Merkle proof shape/count/index')
    current = leaf_hash(leaf); position = proof['index']; width = count
    for sibling in proof['siblings']:
        _hex(sibling)
        if (position ^ 1) >= width and sibling != current:
            raise ValueError('odd Merkle level must duplicate its exact last node')
        current = node_hash(sibling,current) if position & 1 else node_hash(current,sibling)
        position //= 2; width = (width+1)//2
    if current != _hex(root) or position != 0 or width != 1:
        raise ValueError('Merkle proof is not admitted by the independent root')

def _identity(path):
    if path.is_symlink():raise ValueError('no symlink source-family input')
    st = path.stat()
    if not stat.S_ISREG(st.st_mode):raise ValueError('regular source-family input required')
    return st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_ctime_ns

def capsule():
    before = _identity(CAPSULE_PATH)
    if not 1 <= before[2] <= 4096:raise ValueError('bounded compact admission capsule required')
    raw = CAPSULE_PATH.read_bytes()
    if _identity(CAPSULE_PATH) != before:raise ValueError('admission capsule changed')
    value = parse(raw); exact_keys(value,CAPSULE_FIELDS)
    if value['schema'] != CAPSULE_SCHEMA or value['scope'] != SCOPE:
        raise ValueError('unsupported admission capsule')
    for key in CAPSULE_FIELDS - {'schema','scope','capture_count','active_count'}:_hex(value[key])
    for stem in ('capture','active'):
        n = value[stem+'_count']
        if type(n) is not int or not 0 <= n <= MAX_LEAVES:
            raise ValueError('bounded admission count required')
        if n == 0 and value[stem+'_root'] != EMPTY_ROOT:
            raise ValueError('empty admission root must use its distinct domain')
    if value['active_count'] > value['capture_count']:
        raise ValueError('active family scope cannot exceed captured memberships')
    return value,digest(raw)

def policy_digest():
    """Fixed full source roster excluding ONLY the capsule, avoiding a cycle."""
    from . import collector_journey
    names = collector_journey.RUNTIME_SOURCES
    if CAPSULE_NAME not in names or 'source_family_advisory.py' not in names:
        raise ValueError('family policy/capsule must be runtime source inputs')
    return value_digest([[name,digest(Path(__file__).with_name(name).read_bytes())]
        for name in names if name != CAPSULE_NAME])

def raw_identity(db,cid):
    row = db.execute('SELECT * FROM card WHERE card_id=?',(cid,)).fetchone()
    if row is None:raise ValueError('unknown source-family card')
    current = dict(row); check_identity(current); return current

def authority_snapshot(db,cid):
    from . import card_metadata,pinned_publisher_metadata,source_corrections
    return {'illustrator_facets':[dict(row) for row in db.execute(
        "SELECT value,provenance,rights_reference FROM discovery_card_facet WHERE card_id=? AND facet_type='illustrator' ORDER BY value,provenance,rights_reference",(cid,))],
        'official_context':card_metadata.context(db,cid),
        'pinned_publisher_context':pinned_publisher_metadata.context(db,cid),
        'source_correction_context':source_corrections.context(db,cid)}

def reference_snapshot(db,current):
    """Current authority/staleness facts; no reference-to-printing association."""
    from . import provider_card_metadata,official_anchored_details,coordinate_family,variant_dimension_hold
    cid = current['card_id']; code = current['set_code']; number = current['collector_number']
    def rows(table,where,args):
        columns = [r[1] for r in db.execute('PRAGMA table_info('+table+')')]
        if not columns:raise ValueError('required current reference/authority table or view missing')
        result=[dict(r) for r in db.execute('SELECT * FROM '+table+' WHERE '+where+' ORDER BY '+','.join(columns),args).fetchmany(MAX_SNAPSHOT_ROWS+1)]
        if len(result)>MAX_SNAPSHOT_ROWS or len(canonical(result))>MAX_SNAPSHOT_BYTES:
            raise ValueError('current reference/authority snapshot exceeds its explicit bound')
        return result
    return {'provider_context':provider_card_metadata.context(db,cid),
        'official_details_context':official_anchored_details.context(db,cid),
        'coordinate_family_context':coordinate_family.context(db,cid),
        'variant_hold_context':variant_dimension_hold.context(db,cid),
        'raw_facets':rows('card_facet','card_id=?',(cid,)),
        'effective_facets':rows('discovery_card_facet','card_id=?',(cid,)),
        'rarity_correction':rows('card_rarity_correction','card_id=?',(cid,)),
        'identity_exception':rows('card_identity_exception','card_id=?',(cid,)),
        'coordinate_references':rows('card_reference','set_code=? COLLATE NOCASE AND collector_number=?',(code,number)),
        'effective_coordinate_references':rows('effective_card_reference','set_code=? COLLATE NOCASE AND collector_number=?',(code,number)),
        'native_detail_references':rows('effective_card_reference','set_code=? AND collector_number=?',(code if current['language']=='ja' else '',number))}


def frontend_projection(db,cid):
    """Exact exposed projection; consumers also compare existing DTO views."""
    from . import (card_metadata,provider_card_metadata,pinned_publisher_metadata,
        official_anchored_details,source_corrections,coordinate_family,
        printing_evidence,variant_dimension_hold)
    current=raw_identity(db,cid)
    return {'official_metadata':card_metadata.context(db,cid),
        'provider_metadata':provider_card_metadata.context(db,cid),
        'pinned_publisher_metadata':pinned_publisher_metadata.context(db,cid),
        'official_anchored_details':official_anchored_details.context(db,cid),
        'source_corrections':source_corrections.context(db,cid),
        'official_coordinate_family':coordinate_family.context(db,cid),
        'printing_source_evidence':printing_evidence.context(db,cid),
        'printed_artist_credit':source_corrections.printed_artist(db,cid),
        'variant_dimension_hold':variant_dimension_hold.context(db,cid),
        'current_illustrators':[dict(r)for r in db.execute(
            "SELECT value,provenance,rights_reference FROM discovery_card_facet WHERE card_id=? AND facet_type='illustrator' ORDER BY value,provenance,rights_reference",(cid,))],
        'reference_records':[dict(r)for r in db.execute(
            "SELECT source,native_id,set_code,collector_number,name,rarity,attributes_json,provenance,rights_reference,display_allowed FROM effective_card_reference WHERE set_code=? AND collector_number=? ORDER BY source,native_id LIMIT 20",
            (current['set_code'] if current['language']=='ja' else '',current['collector_number']))]}


def _inputs(value):
    exact_keys(value,INPUT_FIELDS)
    if any(type(value[k]) is not str for k in ('source_document_text','source_receipt_text')):
        raise ValueError('original retained UTF8 source/receipt text required')
    modules = value['module_texts']
    if type(modules) is not dict or len(modules) != 2 or any(type(k) is not str or type(v) is not str for k,v in modules.items()):
        raise ValueError('exact two original native compiler modules required')
    buffers = {name:text.encode('utf8') for name,text in modules.items()}
    if sum(len(v) for v in buffers.values()) > MAX_MODULE_BYTES:
        raise ValueError('native compiler module byte bound')
    return value['source_document_text'].encode('utf8'),value['source_receipt_text'].encode('utf8'),buffers

def capture_leaf(current, source_inputs):
    document,receipt,modules = _inputs(source_inputs)
    approved = source_inputs['approved_capture']
    # Check the genuine native association before accepting its independent path.
    association = association_for(current,approved,modules)
    if set(modules) != {association['card_module']['archive_member'],association['set_module']['archive_member']}:
        raise ValueError('no unrelated or omitted module buffers')
    return {'schema':CAPTURE_LEAF_SCHEMA,'card_id':current['card_id'],
        'identity_sha256':value_digest(current),'approved_capture_sha256':value_digest(approved),
        'source_sha256':digest(document),'receipt_sha256':digest(receipt),
        'association_sha256':value_digest(association)}

def proof_free(row):
    """Proof/roots/DB/capsule are excluded; exact original inputs remain bound."""
    return {k:v for k,v in row.items() if k not in ('evidence_id','capture_proof','active_proof')}

def ledger_id(row):
    return 'source-family-ledger:' + value_digest(proof_free(row))

def active_leaf(row):
    core = row['family_evidence']
    return {'schema':ACTIVE_LEAF_SCHEMA,'card_id':row['card_id'],
        'identity_sha256':core['identity_sha256'],
        'global_head':{'evidence_id':row['evidence_id'],'revision':row['revision'],
                       'record_commitment_sha256':value_digest(proof_free(row))},
        'evidence_sha256':value_digest(core),'source_sha256':core['observation']['source_sha256'],
        'receipt_sha256':core['observation']['receipt_sha256'],
        'association_sha256':value_digest(core['association']),
        'capture_leaf_sha256':leaf_hash(capture_leaf(core['identity'],row['source_inputs'])),
        'authority_snapshot_sha256':core['authority_snapshot_sha256'],
        'reference_snapshot_sha256':row['reference_snapshot_sha256'],
        'frontend_projection_sha256':row['frontend_projection_sha256']}

def compile_ledger(db,cid,source_inputs,*,recorded_at,revision=1):
    """Compile retained source facts; this does not admit or write the event."""
    current = raw_identity(db,cid); raw,receipt,modules = _inputs(source_inputs)
    core = compile_evidence(current,authority_snapshot(db,cid),source_inputs['approved_capture'],
        raw,receipt,modules,recorded_at=recorded_at,revision=revision)
    row = {'schema':LEDGER_SCHEMA,'card_id':cid,'revision':revision,'family_evidence':core,
        'source_inputs':copy.deepcopy(source_inputs),
        'reference_snapshot_sha256':value_digest(reference_snapshot(db,current)),
        'frontend_projection_sha256':value_digest(frontend_projection(db,cid)),
        'capture_proof':None,'active_proof':None}
    row['evidence_id'] = ledger_id(row)
    if len(canonical(row)) > MAX_RECORD_BYTES:raise ValueError('family ledger byte bound')
    return row

def validate_ledger(db,row,admission):
    exact_keys(row,LEDGER_FIELDS)
    if (row['schema'] != LEDGER_SCHEMA or row['card_id'] != row['family_evidence']['card_id']
            or row['revision'] != row['family_evidence']['revision']
            or type(row['revision']) is not int or row['revision'] < 1
            or row['evidence_id'] != ledger_id(row) or len(canonical(row)) > MAX_RECORD_BYTES):
        raise ValueError('exact family ledger identity/revision/commitment required')
    current = raw_identity(db,row['card_id']); raw,receipt,modules = _inputs(row['source_inputs'])
    validate(row['family_evidence'],current,authority_snapshot(db,row['card_id']),
        row['source_inputs']['approved_capture'],raw,receipt,modules)
    if value_digest(reference_snapshot(db,current)) != row['reference_snapshot_sha256']:
        raise ValueError('current reference/authority snapshot changed')
    if value_digest(frontend_projection(db,row['card_id']))!=row['frontend_projection_sha256']:
        raise ValueError('actual frontend authority/reference projection changed')
    verify_proof(capture_leaf(current,row['source_inputs']),row['capture_proof'],
                 admission['capture_root'],admission['capture_count'])
    verify_proof(active_leaf(row),row['active_proof'],admission['active_root'],admission['active_count'])
    return row

def global_head(db,cid):
    """Unfiltered ALL-schema maximum, including unknown and duplicate heads."""
    rows = db.execute('SELECT evidence_id,card_id,revision,CASE WHEN length(CAST(record_json AS BLOB))<=? THEN record_json ELSE NULL END AS record_json FROM card_metadata_evidence WHERE card_id=? ORDER BY revision DESC,evidence_id LIMIT 2',(MAX_RECORD_BYTES,cid)).fetchall()
    if not rows:return None
    if len(rows)>1 and rows[0]['revision']==rows[1]['revision']:
        raise ValueError('ambiguous same-revision global metadata head')
    row = rows[0]
    if type(row['record_json']) is not str or not row['record_json']:
        raise ValueError('global metadata record exceeds its preparse byte bound')
    value = parse(row['record_json'])
    if type(value) is not dict:raise ValueError('metadata head must be an object')
    if any(value.get(key) != row[key] for key in ('evidence_id','card_id','revision')):
        raise ValueError('global SQL columns and metadata JSON identity disagree')
    return value

def import_evidence(db,records):
    """Atomic append only; never replace existing competing authority or rows."""
    if type(records) is not list or not 1 <= len(records) <= MAX_LEAVES:
        raise ValueError('bounded family import required')
    admission,_ = capsule(); unique = set(); pending = []
    for row in records:
        if row['card_id'] in unique:raise ValueError('duplicate family import card')
        unique.add(row['card_id']); validate_ledger(db,row,admission)
        old = global_head(db,row['card_id'])
        if old is not None:
            if old != row:raise ValueError('family import cannot supersede any current metadata head')
            continue
        pending.append(row)
    db.execute('SAVEPOINT source_family_advisory_import')
    try:
        for row in pending:
            db.execute('INSERT INTO card_metadata_evidence(evidence_id,card_id,revision,record_json) VALUES(?,?,?,?)',
                (row['evidence_id'],row['card_id'],row['revision'],canonical(row).decode('utf8')))
        db.execute('RELEASE source_family_advisory_import')
    except BaseException:
        db.execute('ROLLBACK TO source_family_advisory_import');db.execute('RELEASE source_family_advisory_import');raise
    return {'imported':len(pending),'already_current':len(records)-len(pending),
        'physical_or_matching_authority_added':False}

def _version(db):
    if db.in_transaction:raise ValueError('native family snapshot must be committed')
    if db.execute('SELECT 1 FROM temp.sqlite_master LIMIT 1').fetchone():
        raise ValueError('native family snapshot cannot use temporary objects')
    return (db.total_changes,db.execute('PRAGMA data_version').fetchone()[0],
        db.execute('PRAGMA schema_version').fetchone()[0])

def _scope_identities(db):
    from . import collector_journey
    main = next(r[2] for r in db.execute('PRAGMA database_list') if r[1]=='main')
    if not main:raise ValueError('native family snapshot requires exact file-backed DB')
    path = Path(main).resolve(strict=True)
    if any(p.exists() and (p.is_symlink() or p.stat().st_size) for p in (Path(str(path)+'-wal'),)):
        raise ValueError('native family snapshot forbids WAL state')
    if _identity(path)[2]>1024*1024*1024:
        raise ValueError('native family snapshot exceeds unchanged1GiB raw database bound')
    return tuple((p,_identity(p)) for p in [path,*[Path(__file__).with_name(n) for n in collector_journey.RUNTIME_SOURCES]])

def _unchanged_scope(db,state):
    if _version(db) != state['version'] or any(_identity(p)!=old for p,old in state['identities']):
        raise ValueError('native family snapshot or policy changed')

@contextmanager
def native_snapshot(db):
    """Offline bare-SQL qualification only; no caller-supplied revision/root.

    Main uses its independently restored artifact. This computes the actual full
    canonical revision once and guards the exact source/DB identities throughout
    a bounded native qualification scope, without a global or stale cache.
    """
    from . import collector_journey
    admission,_ = capsule()
    if policy_digest() != admission['source_policy_sha256']:
        raise ValueError('capsule must bind the exact non-capsule policy roster')
    state={'version':_version(db),'identities':_scope_identities(db)}
    path=state['identities'][0][0]; h=hashlib.sha256()
    with path.open('rb') as file:
        for block in iter(lambda:file.read(1024*1024),b''):h.update(block)
    if h.hexdigest()!=admission['database_sha256']:
        raise ValueError('native family scope is not the admitted complete raw snapshot')
    state['revision']=collector_journey.catalog_revision(db);_unchanged_scope(db,state)
    token=_native_scope.set({'db':db,**state})
    try:yield state['revision']
    finally:
        try:_unchanged_scope(db,state)
        finally:_native_scope.reset(token)

def runtime_revision(db):
    from . import collector_runtime
    model=collector_runtime._trusted_snapshot_model(db)
    if model is not None:
        admission,_=capsule()
        if (getattr(model,'_source_family_policy_sha256',None)!=admission['source_policy_sha256']
                or getattr(model,'_source_family_database_sha256',None)!=admission['database_sha256']):
            raise ValueError('family capsule is not this verified artifact source/database')
        value=getattr(model,'_source_family_catalog_revision',None)
        return _hex(value)
    state=_native_scope.get()
    if state is None or state['db'] is not db:
        raise ValueError('family context needs a verified artifact or explicit guarded native qualification scope')
    _unchanged_scope(db,state);return _hex(state['revision'])

def context(db,cid):
    # An unrelated unknown head does not change legacy cards. Once a family row
    # exists, every global head must be considered, including unknown schemas.
    seen=db.execute("SELECT 1 FROM card_metadata_evidence WHERE card_id=? AND (evidence_id GLOB 'source-family-ledger:*' OR CASE WHEN length(CAST(record_json AS BLOB))<=? THEN json_extract(record_json,'$.schema') END=?) LIMIT 1",(cid,MAX_RECORD_BYTES,LEDGER_SCHEMA)).fetchone()
    if seen is None:return None
    row=global_head(db,cid)
    if row is None or row.get('schema')!=LEDGER_SCHEMA:
        raise ValueError('newer/unknown/competing metadata masks earlier family context')
    admission,capsule_sha=capsule();validate_ledger(db,row,admission)
    return {'schema':ACTIVE_CONTEXT_SCHEMA,'scope':SCOPE,
        'display_label':'Source card family facts',
        'scope_note':'Family reference only. Printing, finish, copy and printed-number verification remain unestablished.',
        'existing_card_fields_must_remain_unchanged':True,
        'evidence':copy.deepcopy(row['family_evidence']),
        'frontend_projection':frontend_projection(db,cid),
        'admission':{'catalog_revision':runtime_revision(db),'capsule_sha256':capsule_sha,
            'database_sha256':admission['database_sha256'],'source_policy_sha256':admission['source_policy_sha256'],
            'active_root':admission['active_root'],'active_count':admission['active_count'],
            'capture_root':admission['capture_root'],'capture_count':admission['capture_count'],
            'leaf':active_leaf(row),'proof':copy.deepcopy(row['active_proof'])}}

def status(db):
    admission,capsule_sha=capsule()
    if admission['active_count']==0:return None
    return {'schema':STATUS_SCHEMA,'scope':SCOPE,'catalog_revision':runtime_revision(db),
        'capsule_sha256':capsule_sha,'database_sha256':admission['database_sha256'],
        'source_policy_sha256':admission['source_policy_sha256'],
        'active_root':admission['active_root'],'active_count':admission['active_count'],
        'capture_root':admission['capture_root'],'capture_count':admission['capture_count']}
