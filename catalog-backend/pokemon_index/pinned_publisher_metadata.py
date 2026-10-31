"""Exact pinned publisher-provider literals; no physical, image or commerce authority."""
from __future__ import annotations
import hashlib,json,re,math
from . import core,supported_catalog,card_rarity
SCHEMA='pokemon.pinned-publisher-metadata.v1'
PTCG_REVISION='bc5a2698eb9af858feb0280d579fd5fd0f0273e2'
TCGDEX_REVISION='a211f11f3ba57d56c65c5ac33be35b77d3280757'
REGISTRY_SHA256='dd207a5afbd44c7c2b8c8ea2288cbbf403ed6958db7ae401650af86f13f94feb'
SOURCE_PREFIX='pinned-ptcg-metadata:'
CARD_TYPES=frozenset(['Pokémon','サポート','スタジアム','グッズ','基本エネルギー','ポケモンのどうぐ','特殊エネルギー','トレーナー','ワザマシン'])
POKEMON_TYPES=frozenset(['Grass','Fire','Water','Electric','Psychic','Fighting','Dark','Steel','Colorless','Dragon','Fairy'])
STAGES=frozenset(['たね','1 進化','2 進化','V進化','復元','V-UNION','BREAK進化','M進化','レベルアップ','伝説'])
FALSE_CLAIMS=('fresh_source_fetch_claimed','physical_finish_verified','listing_copy_verified','price_comparable','automatic_offer_join_allowed','display_allowed','public_display_allowed','source_access_approved','matching_enable_allowed','raw_metadata_overwrite_allowed')
FIELDS={'schema','status','evidence_id','revision','card_id','identity','identity_sha256','reference','reference_sha256','source','source_document_text','endpoint_source','artist_facets_before','publisher','recorded_at'}|set(FALSE_CLAIMS)
sha=lambda b:hashlib.sha256(b).hexdigest()
def parse(raw):
 def unique(pairs):
  d={}
  for k,v in pairs:
   if k in d:raise ValueError('duplicate source JSON key')
   d[k]=v
  return d
 def reject(value):raise ValueError('nonfinite source JSON constant')
 def finite_float(value):
  number=float(value)
  if not math.isfinite(number):raise ValueError('nonfinite source JSON number')
  return number
 return json.loads(raw,object_pairs_hook=unique,parse_constant=reject,parse_float=finite_float)
def event_id(row):return SOURCE_PREFIX+supported_catalog.digest({k:v for k,v in row.items() if k!='evidence_id'})
def snapshot(db,cid):
 c=db.execute('SELECT * FROM card WHERE card_id=?',(cid,)).fetchone()
 if c is None:raise ValueError('unknown pinned publisher card')
 return dict(c)
def identity_of(doc):
 s=str(doc.get('set_name') or '');n=str(doc.get('number') or '');t=str(doc.get('set_total') or '')
 if not re.fullmatch('[A-Za-z0-9-]{1,20}',s) or not re.fullmatch('[A-Za-z0-9]{1,5}',n) or not re.fullmatch('[A-Za-z0-9-]{1,20}',t):raise ValueError('exact native source collector fraction required')
 return s.upper(),core.normalize_collector_number(n.upper().zfill(3)+'/'+t.upper())
def artist_facets(db,cid,exclude_own=True):
 rows=[dict(r) for r in db.execute("SELECT * FROM card_facet WHERE card_id=? AND facet_type='illustrator' ORDER BY value,provenance,rights_reference",(cid,))]
 return [r for r in rows if not exclude_own or not r['provenance'].startswith(SOURCE_PREFIX)]
def block_authorities(db,c):
 if db.execute("SELECT 1 FROM card_metadata_evidence WHERE card_id=? AND json_extract(record_json,'$.schema')='pokemon.official-card-metadata.v1'",(c['card_id'],)).fetchone():raise ValueError('existing official authority preserved')
 if db.execute('SELECT 1 FROM source_correction_evidence WHERE language=? AND set_code=? AND collector_number=?',(c['language'],c['set_code'],c['collector_number'])).fetchone():raise ValueError('source correction coordinate preserved')
def exact_reference(db,c,doc):
 refs=[dict(r) for r in db.execute("SELECT * FROM card_reference WHERE source='ptcg-database' AND set_code=? AND collector_number=? AND name=? ORDER BY native_id",(c['set_code'],c['collector_number'],c['name']))]
 if len(refs)!=1 or refs[0]['native_id']!=str(doc['jp_id']):raise ValueError('one exact named publisher reference required')
 return refs[0]
def credit(value):
 if not isinstance(value,str) or not value or value!=value.strip() or len(value)>160 or any(ord(x)<32 for x in value) or value.casefold() in {'none','unknown','null','n/a','na','not available','?','-'}:raise ValueError('literal publisher credit required')
 return value

def fields(doc,c,before):
 statuses={};out={'rarity_raw':doc.get('rarity'),'rarity_icon_token':None,'rarity_label':None,'rarity_status':'not_projected','illustrators':[],'illustrator_status':'not_declared','card_type_raw':None,'hp':None,'types':None,'stage_raw':None}
 authors=doc.get('author');authors_valid=isinstance(authors,list) and bool(authors) and all(isinstance(a,str) for a in authors) and len(set(authors))==len(authors)
 if authors_valid:
  try:authors=[credit(x) for x in authors]
  except ValueError:authors_valid=False
 if before:
  out['illustrator_status']='existing_current_authority_preserved' if authors_valid and {r['value'] for r in before}==set(authors) else 'existing_current_authority_conflict_preserved'
 elif authors_valid:out.update(illustrators=authors,illustrator_status='source_supported_missing_artist')
 elif authors is not None:out['illustrator_status']='invalid_source_credit_hold'
 raw=doc.get('rarity')
 if isinstance(raw,str) and raw and c['rarity']==raw:
  token='ic_'+raw+'.gif';label=card_rarity.OFFICIAL_ICON_RARITIES.get(token)
  if label is not None:out.update(rarity_icon_token=token,rarity_label=label,rarity_status='exact_source_code_projected')
  else:out['rarity_status']='unrecognized_source_code_not_projected'
 elif raw is None:out['rarity_status']='source_not_declared'
 else:out['rarity_status']='current_raw_rarity_differs_not_projected'
 attrs=parse(c['attributes_json']);ct=doc.get('card_type')
 if ct in CARD_TYPES and ('card_type' not in attrs or attrs['card_type'] is None or attrs['card_type']==ct):out['card_type_raw']=ct;statuses['card_type']='source_supported'
 else:statuses['card_type']='not_declared' if ct is None else 'source_or_current_value_hold'
 pokemon=ct=='Pokémon'
 for key in ('hp','types','stage'):
  value=doc.get(key);target='stage_raw' if key=='stage' else key
  if not pokemon:statuses[key]='not_applicable_by_source_card_type';continue
  valid=(type(value) is int and 0<value<=10000) if key=='hp' else (isinstance(value,list) and bool(value) and all(isinstance(x,str) and x in POKEMON_TYPES for x in value) and len(set(value))==len(value)) if key=='types' else isinstance(value,str) and value in STAGES
  if value is None:statuses[key]='not_declared'
  elif valid and (key not in attrs or attrs[key] is None or attrs[key]==value):out[target]=value;statuses[key]='source_supported'
  else:statuses[key]='source_or_current_value_hold'
 out['field_statuses']=statuses
 return out

def validate(row,db):
 if not isinstance(row,dict) or set(row)!=FIELDS or row['schema']!=SCHEMA or row['status']!='source_supported' or any(row[k] is not False for k in FALSE_CLAIMS):raise ValueError('explicit pinned publisher schema and false authority claims required')
 if type(row['revision']) is not int or row['revision']<1 or row['evidence_id']!=event_id(row):raise ValueError('pinned publisher event digest invalid')
 c=snapshot(db,row['card_id']);block_authorities(db,c)
 if c!=row['identity'] or supported_catalog.digest(c)!=row['identity_sha256'] or c['language']!='ja':raise ValueError('exact current Japanese raw identity required')
 source=row['source'];expected_source={'provider','revision','native_id','relative_path','sha256','bytes','provenance','declared_card_url','registry_sha256'}
 if set(source)!=expected_source or source['provider']!='ptcg-database' or source['revision']!=PTCG_REVISION or source['registry_sha256']!=REGISTRY_SHA256 or not re.fullmatch(r'data_jp/[A-Za-z0-9_-]+/[0-9]+\.json',source['relative_path']):raise ValueError('exact pinned publisher source required')
 raw=row['source_document_text'].encode('utf-8')
 if not 1<=len(raw)<=2097152 or sha(raw)!=source['sha256'] or len(raw)!=source['bytes'] or source['provenance']!='ptcg-database:'+PTCG_REVISION+':'+source['relative_path']+':sha256:'+source['sha256']:raise ValueError('exact source bytes required')
 doc=parse(raw)
 if not isinstance(doc,dict) or type(doc.get('jp_id')) is not int or str(doc['jp_id'])!=source['native_id'] or source['relative_path'].rsplit('/',1)[-1]!=source['native_id']+'.json' or doc.get('name')!=c['name'] or identity_of(doc)!=(c['set_code'],c['collector_number']) or doc.get('url')!='https://www.pokemon-card.com/card-search/details.php/card/'+source['native_id'] or source['declared_card_url']!=doc['url']:raise ValueError('exact native source name and coordinate required')
 ref=exact_reference(db,c,doc)
 if ref!=row['reference'] or supported_catalog.digest(ref)!=row['reference_sha256'] or ref['provenance']!=source['provenance'] or ref['rarity']!=doc.get('rarity'):raise ValueError('exact current source reference required')
 attrs=parse(ref['attributes_json'])
 expected_attrs={k:v for k,v in {'source_jp_id':doc.get('jp_id'),'card_type':doc.get('card_type'),'hp':doc.get('hp'),'types':doc.get('types'),'illustrator':doc.get('author')}.items() if v is not None}
 if attrs!=expected_attrs:raise ValueError('pinned reference source attributes changed')
 endpoint=row['endpoint_source']
 if endpoint is None:
  if c['provenance']!=source['provenance'] or parse(c['attributes_json']).get('source_jp_id')!=doc['jp_id']:raise ValueError('exact direct pinned native card required')
 else:
  if not isinstance(endpoint,dict) or set(endpoint)!={'provider','revision','relative_path','sha256','document_text'} or endpoint['provider']!='tcgdex' or endpoint['revision']!=TCGDEX_REVISION or not re.fullmatch(r'data-asia/[A-Za-z0-9_./-]+\.ts',endpoint['relative_path']) or any(x in ('.','..') for x in endpoint['relative_path'].split('/')):raise ValueError('explicit pinned endpoint source bridge required')
  eraw=endpoint['document_text'].encode('utf-8')
  if not 1<=len(eraw)<=2097152 or sha(eraw)!=endpoint['sha256'] or c['provenance']!='tcgdex:'+TCGDEX_REVISION+':'+endpoint['relative_path']+':sha256:'+endpoint['sha256']:raise ValueError('exact pinned cross-source endpoint bytes required')
 if artist_facets(db,c['card_id'])!=row['artist_facets_before']:raise ValueError('existing positive artist authority changed')
 expected=fields(doc,c,row['artist_facets_before'])
 if row['publisher']!=expected:raise ValueError('publisher metadata must be exact qualified source literals')
 own=[dict(r) for r in db.execute("SELECT * FROM card_facet WHERE card_id=? AND facet_type='illustrator' AND provenance LIKE ? ORDER BY value",(c['card_id'],SOURCE_PREFIX+'%'))]
 wanted=[{'card_id':c['card_id'],'facet_type':'illustrator','value':a,'provenance':row['evidence_id'],'rights_reference':source['declared_card_url']} for a in sorted(expected['illustrators'])]
 if own and own!=wanted:raise ValueError('pinned artist append authority changed')
 core.parse_time(row['recorded_at'])
 return row

def compile_evidence(db,cid,source_raw,relative_path,*,endpoint_source=None,recorded_at,revision=1):
 c=snapshot(db,cid);doc=parse(source_raw);ref=exact_reference(db,c,doc);before=artist_facets(db,cid);h=sha(source_raw)
 row=dict(schema=SCHEMA,status='source_supported',revision=revision,card_id=cid,identity=c,identity_sha256=supported_catalog.digest(c),reference=ref,reference_sha256=supported_catalog.digest(ref),source={'provider':'ptcg-database','revision':PTCG_REVISION,'native_id':str(doc['jp_id']),'relative_path':relative_path,'sha256':h,'bytes':len(source_raw),'provenance':'ptcg-database:'+PTCG_REVISION+':'+relative_path+':sha256:'+h,'declared_card_url':doc['url'],'registry_sha256':REGISTRY_SHA256},source_document_text=source_raw.decode('utf-8'),endpoint_source=endpoint_source,artist_facets_before=before,publisher=fields(doc,c,before),recorded_at=recorded_at,**{k:False for k in FALSE_CLAIMS})
 row['evidence_id']=event_id(row);return validate(row,db)
def import_evidence(db,rows):
 rows=list(rows)
 for row in rows:validate(row,db)
 with db:
  for row in rows:
   prior=db.execute('SELECT * FROM card_metadata_evidence WHERE card_id=? ORDER BY revision DESC LIMIT 1',(row['card_id'],)).fetchone();encoded=json.dumps(row,ensure_ascii=False,sort_keys=True)
   if prior and prior['evidence_id']==row['evidence_id']:
    if prior['record_json']!=encoded:raise ValueError('pinned metadata digest collision')
    continue
   if row['revision']!=(prior['revision']+1 if prior else 1):raise ValueError('metadata revision must be consecutive')
   db.execute('INSERT INTO card_metadata_evidence VALUES (?,?,?,?)',(row['evidence_id'],row['card_id'],row['revision'],encoded))
   for a in row['publisher']['illustrators']:db.execute('INSERT INTO card_facet VALUES (?,?,?,?,?)',(row['card_id'],'illustrator',a,row['evidence_id'],row['source']['declared_card_url']))
 return len(rows)
def context(db,cid):
 has=db.execute("SELECT 1 FROM card_metadata_evidence WHERE card_id=? AND json_extract(record_json,'$.schema')=?",(cid,SCHEMA)).fetchone()
 if not has:return None
 if not db.execute("SELECT 1 FROM sqlite_master WHERE name='active_pinned_publisher_metadata_evidence'").fetchone():raise ValueError('pinned publisher metadata view missing')
 saved=db.execute('SELECT record_json FROM active_pinned_publisher_metadata_evidence WHERE card_id=?',(cid,)).fetchone()
 if saved is None:raise ValueError('pinned publisher metadata stale or held')
 row=validate(parse(saved[0]),db)
 return dict(schema=SCHEMA,status='pinned_publisher_metadata_supported',evidence_id=row['evidence_id'],identity=row['identity'],identity_sha256=row['identity_sha256'],reference=row['reference'],reference_sha256=row['reference_sha256'],source=row['source'],publisher=row['publisher'],claims_scope='literal pinned provider metadata; no fresh page, physical printing, image, usage or commerce authority',**{k:False for k in FALSE_CLAIMS})
