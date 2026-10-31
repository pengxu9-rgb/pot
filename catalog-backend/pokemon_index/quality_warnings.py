"""Source-title warnings, from reviewed append-only evidence rows.

No card IDs or names appear in runtime policy. Unknown corrected titles remain
unknown; warning data neither merges variants nor upgrades physical authority.
"""
import hashlib,json,re
from . import tcgdex_source

SCHEMA='pokemon.catalog-field-quality-warning.v1'
PREFIX='catalog-field-quality-warning:'
FALSE_FIELDS=('physical_printing_verified','automatic_offer_join_allowed','price_comparable','display_allowed','image_display_allowed','purchase_allowed')

def _encoded(value):return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()
def _sha(value):return hashlib.sha256(value).hexdigest()
def event_id(record):return PREFIX+_sha(_encoded({k:v for k,v in record.items() if k!='event_id'}))

def _validate(record):
    expected={'schema','event_id','revision','field','status','identity','source_witness','retained_warning_authority','corrected_value','required_evidence'}|set(FALSE_FIELDS)
    if not isinstance(record,dict) or set(record)!=expected or record['schema']!=SCHEMA:raise ValueError('invalid catalog field warning schema')
    if record['revision']!=1 or type(record['revision']) is not int or record['event_id']!=event_id(record):raise ValueError('invalid catalog field warning digest')
    if record['field']!='name' or record['status']!='source_title_review_pending' or record['corrected_value'] is not None:raise ValueError('title warning cannot invent corrected identity')
    if any(record[k] is not False for k in FALSE_FIELDS):raise ValueError('title warning cannot upgrade authority')
    identity=record['identity'];source=record['source_witness'];authority=record['retained_warning_authority']
    identity_fields={'card_id','language','set_code','collector_number','variant','name','rarity','provenance','rights_reference','display_allowed','match_eligible','attributes_json'}
    if not isinstance(identity,dict) or set(identity)!=identity_fields:raise ValueError('invalid warning identity snapshot')
    if not isinstance(source,dict) or set(source)!={'provider','revision','native_id','sha256','text'} or source['provider']!='tcgdex':raise ValueError('invalid warning source witness')
    if not isinstance(source['revision'],str) or not re.fullmatch('[a-f0-9]{40}',source['revision']):raise ValueError('invalid warning source revision')
    if not isinstance(source['native_id'],str) or source['native_id'].startswith('/') or '..' in source['native_id'].split('/'):raise ValueError('invalid warning source path')
    if not isinstance(source['text'],str) or len(source['text'])>100000 or _sha(source['text'].encode())!=source['sha256']:raise ValueError('warning original source hash differs')
    if identity['provenance']!='tcgdex:'+source['revision']+':'+source['native_id']+':sha256:'+source['sha256']:raise ValueError('warning source does not bind identity')
    source_name=tcgdex_source._string_field(tcgdex_source._object_field(source['text'],'name','{','}') or '',identity['language'])
    if source_name!=identity['name']:raise ValueError('warning title does not match literal original source')
    if not isinstance(authority,dict) or set(authority)!={'source_sha256','binding_sha256','scope'} or any(not isinstance(authority[k],str) or not re.fullmatch('[a-f0-9]{64}',authority[k]) for k in ('source_sha256','binding_sha256')):raise ValueError('warning authority invalid')
    if authority['scope']!='retained_existing_exact_source_title_warning_only':raise ValueError('warning authority scope invalid')
    binding={k:identity[k] for k in ('language','set_code','collector_number','name','provenance')}
    if authority['binding_sha256']!=_sha(_encoded(binding)):raise ValueError('warning authority does not bind exact source coordinate')
    if not isinstance(record['required_evidence'],list) or not record['required_evidence'] or not all(isinstance(x,str) and x for x in record['required_evidence']):raise ValueError('warning needs explicit evidence requirement')
    return identity['card_id']

def import_evidence(db,records):
    prepared=[];seen=set()
    for record in records:
        cid=_validate(record)
        if cid in seen:raise ValueError('duplicate title warning input')
        seen.add(cid);current=db.execute('SELECT * FROM card WHERE card_id=?',(cid,)).fetchone()
        if current is None or any(current[k]!=v for k,v in record['identity'].items()):raise ValueError('warning import identity changed')
        existing=[r for r in rows(db) if r['identity']['card_id']==cid]
        if existing and (len(existing)!=1 or _encoded(existing[0])!=_encoded(record)):raise ValueError('existing title warning is immutable')
        prepared.append((record,bool(existing)))
    counts={'inserted':0,'unchanged':0}
    with db:
        for record,exists in prepared:
            if exists:counts['unchanged']+=1;continue
            db.execute('INSERT INTO catalog_identity_quarantine VALUES (?,?,?)',(record['event_id'],record['status'],_encoded(record).decode()))
            counts['inserted']+=1
    return counts

def rows(db):
    result=[];seen=set()
    for stored in db.execute("SELECT quarantine_id,record_json FROM catalog_identity_quarantine WHERE quarantine_id GLOB 'catalog-field-quality-warning:*' ORDER BY quarantine_id"):
        record=json.loads(stored['record_json']);cid=_validate(record)
        if stored['quarantine_id']!=record['event_id'] or cid in seen:raise ValueError('duplicate or mismatched title warning row')
        seen.add(cid);result.append(record)
    return result

def context(db,cid):
    record=next((r for r in rows(db) if r['identity']['card_id']==cid),None)
    if record is None:return None
    current=db.execute('SELECT * FROM card WHERE card_id=?',(cid,)).fetchone()
    matched=current is not None and all(current[k]==v for k,v in record['identity'].items())
    return dict(status='source_title_review_pending' if matched else 'stale_source_title_warning',event_id=record['event_id'],field='name',original_title=record['identity']['name'],corrected_title=None,source_ref=record['identity']['provenance'],source_binding_state='current_exact_identity' if matched else 'source_identity_changed_hold_retained',required_evidence=record['required_evidence'],explanation='The retained source title requires review. A character facet or shared artwork does not verify its spelling.',physical_copy_verified=False,automatic_offer_join_allowed=False)

def held_ids(db):
    # Both current and stale warnings are withheld until explicitly reviewed.
    return sorted(r['identity']['card_id'] for r in rows(db))
