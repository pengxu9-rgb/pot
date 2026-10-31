"""Bounded complete GIF original inspection, separate from source admission.

No network, database write, frame substitution, finish claim or client animation.
Pillow is required only by offline all-frame qualification, never simple profile
validation. The original animated source bytes and hash always remain primary.
"""
import hashlib,io,warnings

SCHEMA='pokemon.source-GIF-animation.v1'
MAX_BYTES=8*1024*1024
MAX_SIDE=4096
MAX_PIXELS=16*1024*1024
MAX_FRAMES=16
MAX_BLOCKS=4096
MAX_COMMENTS=65536
FIELDS={'schema','original_format','original_sha256','original_bytes',
 'canvas_width','canvas_height','frame_count','animated','loop_count',
 'frame_durations_ms','frame_disposals','frame_rgba_sha256','frame0_rgba_sha256',
 'decoded_total_rgba_bytes','decoder_policy','preview_policy','preview_frame_index',
 'source_low_resolution'}
def need(value,message):
 if not value:raise ValueError(message)
def sha(raw):return hashlib.sha256(raw).hexdigest()
def parse_structure(raw):
 need(type(raw)is bytes and 14<=len(raw)<=MAX_BYTES,'bounded GIF original required')
 need(raw[:6]in(b'GIF87a',b'GIF89a'),'literal GIF87a/89a required')
 width=int.from_bytes(raw[6:8],'little');height=int.from_bytes(raw[8:10],'little')
 need(1<=width<=MAX_SIDE and 1<=height<=MAX_SIDE and width*height<=MAX_PIXELS,'bounded GIF canvas required')
 offset=13;global_colors=2**((raw[10]&7)+1)if raw[10]&128 else 0
 if global_colors:need(raw[11]<global_colors,'GIF background palette index');offset+=3*global_colors
 need(offset<len(raw),'complete global GIF palette')
 count=0;comments=0;loop=None;pending=None;frames=[];app_seen=False
 def subblocks():
  nonlocal offset
  blocks=[]
  for _ in range(MAX_BLOCKS):
   need(offset<len(raw),'truncated GIF subblock length');size=raw[offset];offset+=1
   if not size:return blocks
   need(offset+size<=len(raw),'truncated GIF subblock');blocks.append(raw[offset:offset+size]);offset+=size
  raise ValueError('GIF subblock count bound')
 while offset<len(raw):
  count+=1;need(count<=MAX_BLOCKS,'GIF block count bound');mark=raw[offset];offset+=1
  if mark==0x3b:
   need(offset==len(raw)and pending is None and frames,'complete GIF trailer without trailing bytes or dangling GCE')
   return {'width':width,'height':height,'frames':frames,'loop':loop,'version':raw[:6].decode(),'comment_bytes':comments}
  if mark==0x21:
   need(offset<len(raw),'truncated GIF extension label');label=raw[offset];offset+=1
   if label==0xf9:
    need(pending is None and offset+6<=len(raw)and raw[offset]==4 and raw[offset+5]==0,'one complete GCE before frame')
    flags=raw[offset+1];delay=int.from_bytes(raw[offset+2:offset+4],'little')*10;transparent=raw[offset+4]if flags&1 else None
    need(flags&0xe0==0 and flags&2==0 and (flags>>2)&7<=3 and delay<=60000,'unsupported GCE reserved/user-input/disposal/delay')
    pending={'duration':delay,'disposal':(flags>>2)&7,'transparent':transparent};offset+=6
   elif label==0xfe:
    comments+=sum(map(len,subblocks()));need(comments<=MAX_COMMENTS,'GIF comment byte bound')
   elif label==0xff:
    need(not app_seen and not frames and offset+12<=len(raw)and raw[offset]==11 and raw[offset+1:offset+12]==b'NETSCAPE2.0','only one exact NETSCAPE2.0 loop declaration before frames')
    offset+=12;blocks=subblocks();need(len(blocks)==1 and len(blocks[0])==3 and blocks[0][0]==1,'exact NETSCAPE loop payload required');loop=int.from_bytes(blocks[0][1:],'little');app_seen=True
   else:raise ValueError('unsupported GIF plaintext/application/unknown extension')
   continue
  need(mark==0x2c and offset+9<=len(raw),'complete GIF image descriptor required')
  left=int.from_bytes(raw[offset:offset+2],'little');top=int.from_bytes(raw[offset+2:offset+4],'little')
  w=int.from_bytes(raw[offset+4:offset+6],'little');h=int.from_bytes(raw[offset+6:offset+8],'little');flags=raw[offset+8];offset+=9
  need(w>=1 and h>=1 and left+w<=width and top+h<=height and flags&0x18==0,'GIF frame rectangle/reserved bits')
  colors=global_colors
  if flags&128:colors=2**((flags&7)+1);offset+=3*colors
  need(colors>0 and offset<len(raw),'complete GIF local or global palette')
  gce=pending or {'duration':0,'disposal':0,'transparent':None};pending=None
  need(gce['transparent']is None or gce['transparent']<colors,'GIF transparent palette index')
  need(2<=raw[offset]<=8,'bounded GIF LZW code size');offset+=1
  data=subblocks();need(data and sum(map(len,data))>0,'GIF frame compressed data required')
  frames.append({'left':left,'top':top,'width':w,'height':h,'interlaced':bool(flags&64),**gce})
  need(len(frames)<=MAX_FRAMES and width*height*len(frames)<=MAX_PIXELS,'GIF frame aggregate pixel allocation bound')
  need(sum(f['duration']for f in frames)<=120000,'GIF aggregate duration bound')
 raise ValueError('GIF trailer missing')

def normalize_rgba(raw):
 need(type(raw)is bytes and len(raw)%4==0,'full RGBA bytes required')
 result=bytearray(raw)
 for i in range(0,len(result),4):
  if result[i+3]==0:result[i:i+3]=b'\0\0\0'
 return bytes(result)

def validate_descriptor(value):
 import re
 need(type(value)is dict and set(value)==FIELDS,'exact animation descriptor fields')
 need(value['schema']==SCHEMA and value['original_format']=='GIF','known GIF descriptor schema')
 for key in ('original_sha256','frame0_rgba_sha256'):need(type(value[key])is str and re.fullmatch('[a-f0-9]{64}',value[key]),'exact GIF hash field')
 for key in ('original_bytes','canvas_width','canvas_height','frame_count','decoded_total_rgba_bytes','preview_frame_index'):need(type(value[key])is int,'integer GIF descriptor field')
 n=value['frame_count'];w=value['canvas_width'];h=value['canvas_height']
 need(14<=value['original_bytes']<=MAX_BYTES and 1<=w<=MAX_SIDE and 1<=h<=MAX_SIDE and 1<=n<=MAX_FRAMES and w*h*n<=MAX_PIXELS,'bounded GIF descriptor allocation')
 need(value['decoded_total_rgba_bytes']==w*h*n*4 and value['preview_frame_index']==0,'exact GIF decoded bytes/frame0 policy')
 need(type(value['animated'])is bool and value['animated']==(n>1),'exact animation Boolean')
 need(value['loop_count']is None or type(value['loop_count'])is int and 0<=value['loop_count']<=65535,'exact loop count')
 for key,upper in (('frame_durations_ms',60000),('frame_disposals',3)):
  need(type(value[key])is list and len(value[key])==n and all(type(v)is int and 0<=v<=upper for v in value[key]),'exact per-frame descriptor integer list')
 need(sum(value['frame_durations_ms'])<=120000,'bounded total animation duration')
 need(type(value['frame_rgba_sha256'])is list and len(value['frame_rgba_sha256'])==n and all(type(v)is str and re.fullmatch('[a-f0-9]{64}',v)for v in value['frame_rgba_sha256']),'exact all-frame normalized hashes')
 need(value['frame0_rgba_sha256']==value['frame_rgba_sha256'][0],'frame0 hash consistency')
 need(value['decoder_policy']=='complete_gif_all_frames_normalized_rgba_v1' and value['preview_policy']=='frame0_webp_without_enlargement_v1','explicit complete GIF/frame0 preview policies')
 need(type(value['source_low_resolution'])is bool and value['source_low_resolution']==(w<200 or h<280),'derived source-resolution label')
 return value

def qualify_original(raw):
 """Fully decode every original frame offline, never rewrite the GIF bytes."""
 from PIL import Image,ImageFile
 need(ImageFile.LOAD_TRUNCATED_IMAGES is False,'truncated image decoder must stay disabled')
 shape=parse_structure(raw);w,h=shape['width'],shape['height'];frames=shape['frames'];hashes=[]
 with warnings.catch_warnings():
  warnings.simplefilter('error')
  with Image.open(io.BytesIO(raw))as verify:
   need(verify.format=='GIF','GIF decoder identity');verify.verify()
  with Image.open(io.BytesIO(raw))as im:
   need(im.format=='GIF' and im.size==(w,h)and im.n_frames==len(frames),'decoded full GIF frame/canvas agreement')
   need(im.info.get('loop')==shape['loop'],'declared/decoded GIF loop agreement')
   for i,frame in enumerate(frames):
    im.seek(i);im.load();need(im.size==(w,h),'full composited GIF canvas')
    need(im.info.get('duration',0)==frame['duration'] and getattr(im,'disposal_method',0)==frame['disposal'],'decoded GCE duration/disposal agreement')
    rgba=im.convert('RGBA');pixels=normalize_rgba(rgba.tobytes());need(len(pixels)==w*h*4,'complete composited frame pixels')
    need(any(a!=b for a,b in rgba.convert('RGB').getextrema()),'nonuniform source card frame required');hashes.append(sha(pixels))
   try:im.seek(len(frames))
   except EOFError:pass
   else:raise ValueError('extra GIF frame absent from structural count')
 descriptor={'schema':SCHEMA,'original_format':'GIF','original_sha256':sha(raw),'original_bytes':len(raw),'canvas_width':w,'canvas_height':h,'frame_count':len(frames),'animated':len(frames)>1,'loop_count':shape['loop'],'frame_durations_ms':[f['duration']for f in frames],'frame_disposals':[f['disposal']for f in frames],'frame_rgba_sha256':hashes,'frame0_rgba_sha256':hashes[0],'decoded_total_rgba_bytes':w*h*4*len(frames),'decoder_policy':'complete_gif_all_frames_normalized_rgba_v1','preview_policy':'frame0_webp_without_enlargement_v1','preview_frame_index':0,'source_low_resolution':w<200 or h<280}
 return validate_descriptor(descriptor)

# Explicit source-image adapter. Existing JPEG/PNG/WEBP policies do not call it.
import datetime,json,math,re
BINDING_SCHEMA='pokemon.catalog-source-image-binding.v2'
CONTEXT_SCHEMA='pokemon.catalog-source-image-context.v2'
QUALIFICATION_SCHEMA='pokemon.retained-GIF-source-qualification.v1'
QUALIFIER_SOURCE_SHA256='fe448bd3ef70cd1902c531d6bca332e450df5127ed5ef58db321823ad1123b70'
XMP_QUALIFIER_SOURCE_SHA256='e77fb4379e98a89e07b2327e1051e8c37484ea305f0a94b396a65cc52cd2fe0e'
LEGACY_DECODER_POLICY='complete_gif_all_frames_normalized_rgba_v1'
XMP_DECODER_POLICY='complete_gif_all_frames_opaque_xmp_normalized_rgba_v2'
def _declared_decoder_policy(profile):
 need(type(profile)is dict and profile.get('decoder_policy')in(LEGACY_DECODER_POLICY,XMP_DECODER_POLICY),'known explicitly declared GIF decoder policy')
 return profile['decoder_policy']
def _validate_profile(profile):
 policy=_declared_decoder_policy(profile)
 if policy==LEGACY_DECODER_POLICY:return validate_descriptor(profile)
 from . import catalog_source_gif_xmp
 return catalog_source_gif_xmp.validate_descriptor(profile)
def _qualify_for_profile(raw,profile):
 policy=_declared_decoder_policy(profile)
 if policy==LEGACY_DECODER_POLICY:return qualify_original(raw)
 from . import catalog_source_gif_xmp
 return catalog_source_gif_xmp.qualify_original(raw)
def _qualifier_source_for_profile(profile):
 return QUALIFIER_SOURCE_SHA256 if _declared_decoder_policy(profile)==LEGACY_DECODER_POLICY else XMP_QUALIFIER_SOURCE_SHA256

QUALIFICATION_FIELDS={'schema','card_id','endpoint_snapshot','identity_sha256',
 'raw_identity_sha256','source_pin','source_document_path','source_document_sha256',
 'source_document_bytes','literal_source_ref','source_card_id','original_receipt_sha256',
 'original_receipt_schema','original_receipt_outcome','original_receipt_reason',
 'original_status','original_transport_framing_complete','source_animation',
 'decoder_source_sha256','qualified_at','private_research_usage_basis_sha256',
 'original_capture_outcome_not_rewritten','runtime_binding_admission',
 'physical_finish_verified','physical_printing_verified','printed_number_verified',
 'same_artwork_verified','source_access_approved','public_display_allowed',
 'commerce_authority','qualification_id'}
def canonical(value):return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()
def strict_json(raw,limit):
 need(type(raw)is bytes and 1<=len(raw)<=limit,'bounded immutable source JSON')
 def pairs(items):
  out={}
  for k,v in items:
   need(k not in out,'duplicate source JSON field');out[k]=v
  return out
 def number(s):
  n=float(s);need(math.isfinite(n),'nonfinite source JSON');return n
 def invalid(s):raise ValueError('nonfinite source JSON')
 return json.loads(raw,object_pairs_hook=pairs,parse_float=number,parse_constant=invalid)
def _sha(value):need(type(value)is str and re.fullmatch('[a-f0-9]{64}',value),'exact SHA256 required')
def _date(value):
 need(type(value)is str,'aware UTC timestamp required');d=datetime.datetime.fromisoformat(value.replace('Z','+00:00'));need(d.tzinfo is not None and d.utcoffset().total_seconds()==0,'aware UTC timestamp required');return d
def _pin(row):
 from . import catalog_source_images as c
 snap=row['endpoint_snapshot'];pin=re.fullmatch(r'ptcg-database:([a-f0-9]{40}):(data_jp/([A-Za-z0-9_.-]+)/([0-9]{1,6})\.json):sha256:([a-f0-9]{64})',row['source_pin'])
 need(pin is not None and snap['language']=='ja' and row['source_provider']=='ptcg_database' and row['source_document_kind']=='pinned_native_json','exact single-native pinned Japanese GIF source')
 need(row['source_document_sha256']==pin[5] and row['source_card_id']==pin[4] and c._coordinate(row['source_set_code'])==pin[3] and pin[3].casefold()==snap['set_code'].casefold() and c._same_number(row['source_local_id'],snap['collector_number'].split('/')[0]),'exact GIF source ID/set/number')
 expected='https://github.com/type-null/PTCG-database/blob/'+pin[1]+'/'+pin[2];need(row['source_document_ref']==expected,'exact immutable source-document URL');c._url(row['source_document_ref'],'github.com')
 image=c._url(row['source_ref'],'www.pokemon-card.com');need(re.fullmatch('/assets/images/card_images/large/'+re.escape(pin[3])+'/'+re.escape(pin[4].zfill(6))+r'_[A-Za-z0-9_.-]+\.gif',image.path),'exact declared native GIF path; no extension rewrite')
 return pin
def validate_event(row):
 from . import catalog_source_images as c,number_evidence,supported_catalog
 need(type(row)is dict and set(row)==c.FIELDS|{'source_animation','gif_qualification_sha256','endpoint_attributes_json'},'exact GIF binding fields')
 need(row['schema']==BINDING_SCHEMA and type(row['revision'])is int and row['revision']==1 and row['supersedes_event_id']is None and row['event_id']==c.event_id(row),'new missing-only GIF source event required')
 need(all(row[k]is False for k in c.FALSE_CLAIMS),'GIF source cannot confer physical/usage/commerce authority')
 need(type(row['endpoint_attributes_json'])is str and type(strict_json(row['endpoint_attributes_json'].encode(),256*1024))is dict,'exact original endpoint attribute object string')
 snap=row['endpoint_snapshot'];need(type(snap)is dict and set(snap)==set(number_evidence.FIELDS) and snap['card_id']==row['card_id'] and snap['card_id']==':'.join(snap[k]for k in('language','set_code','collector_number','variant')),'exact GIF endpoint snapshot')
 need(row['identity_sha256']==supported_catalog.digest(snap) and row['source_pin']==snap['provenance'],'exact source identity digest and pin')
 for k in('identity_sha256','source_document_sha256','image_sha256','acquisition_receipt_sha256','gif_qualification_sha256','private_research_usage_evidence_sha256'):_sha(row[k])
 for k,limit in(('source_document_bytes',2*1024*1024),('image_bytes',MAX_BYTES)):need(type(row[k])is int and 1<=row[k]<=limit,'bounded GIF source byte count')
 need(row['binding_scope']=='source_card_reference' and row['verification_method']=='provider_document_identity_and_acquired_bytes' and row['image_mime_type']=='image/gif','GIF original reference scope/MIME')
 number_evidence._text(row['private_research_usage_basis']);_date(row['recorded_at']);_pin(row)
 profile=_validate_profile(row['source_animation']);need(profile['original_sha256']==row['image_sha256'] and profile['original_bytes']==row['image_bytes'],'GIF descriptor binds whole original')
 return row
def validate_original_receipt(receipt,raw,row):
 need(type(receipt)is dict and receipt.get('schema')in('pokemon.Japanese-GIF12-public-source-observation.v2','pokemon.public-GIF-source-observation.v3'),'known original observation schema required')
 need(type(receipt.get('status'))is int and receipt.get('status')==200 and receipt.get('kind')=='image' and receipt.get('url')==receipt.get('final_url')==row['source_ref'] and receipt.get('card_id')==row['card_id'] and receipt.get('request_dispatched')is True and receipt.get('body_read_completed')is True and not receipt.get('body_read_error'),'actual complete200 original GIF observation required')
 need(receipt.get('raw_sha256')==sha(raw) and type(receipt.get('raw_bytes'))is int and receipt.get('raw_bytes')==len(raw) and receipt.get('location')is None and receipt.get('content_encoding')in(None,'','identity'),'unaltered complete GIF original observation')
 need(all(receipt.get(k)is False for k in('credentials_sent','redirect_allowed','retry_allowed','runtime_binding_allowed','physical_finish_verified','public_display_allowed','source_access_approved')),'original capture grants no additional authority')
 headers=receipt.get('headers');need(type(headers)is list and 1<=len(headers)<=256 and all(type(p)is list and len(p)==2 and all(type(v)is str for v in p)for p in headers),'literal original GIF headers')
 chosen={}
 for k,v in headers:
  k=k.casefold()
  if k in('content-length','content-type','content-encoding','location','transfer-encoding'):
   need(k not in chosen,'ambiguous GIF observation headers');chosen[k]=v
 length=receipt.get('content_length');need(type(length)is str and re.fullmatch('[0-9]+',length) and int(length)==len(raw) and chosen.get('content-length')==length and receipt.get('content_type')==chosen.get('content-type')=='image/gif' and chosen.get('content-encoding')==receipt.get('content_encoding') and 'location'not in chosen and 'transfer-encoding'not in chosen and receipt.get('transfer_encoding')in(None,''),'literal completeCL/noTE GIF framing')
 policy=_declared_decoder_policy(row['source_animation'])
 if receipt['schema']=='pokemon.Japanese-GIF12-public-source-observation.v2':
  need(policy==LEGACY_DECODER_POLICY and receipt.get('outcome')=='ordinary_capture_hold_no_retry_or_substitute' and receipt.get('reason')=='unqualified_GIF_application_loop_plaintext_or_unknown_extension' and receipt.get('error_type')=='ValueError','preserve the genuine original format-only hold; no invented successful GET')
 elif policy==XMP_DECODER_POLICY:
  need(receipt.get('outcome')=='ordinary_capture_hold_no_retry_or_substitute' and receipt.get('reason')=='only one exact NETSCAPE2.0 loop declaration before frames' and receipt.get('error_type')=='ValueError' and receipt.get('source_animation')is None and receipt.get('decoder_source_sha256')is None,'preserve genuinely complete original unknown-application hold; new explicit XMP qualification is not a successful-GET rewrite')
 else:need(receipt.get('outcome')=='complete_bounded_GIF_original_captured' and receipt.get('error_type')is None and receipt.get('source_animation')==row['source_animation'] and receipt.get('decoder_source_sha256')==QUALIFIER_SOURCE_SHA256,'genuinely complete generic all-frame capture only')
 return receipt
def _qualification(row,document,image,related):
 validate_event(row);need(type(related)is dict,'immutable GIF qualification/original receipt buffers required')
 qb=related.get(row['gif_qualification_sha256']);rb=related.get(row['acquisition_receipt_sha256'])
 need(type(qb)is bytes and sha(qb)==row['gif_qualification_sha256'] and type(rb)is bytes and sha(rb)==row['acquisition_receipt_sha256'],'immutable honest derived qualification and original receipt required')
 q=strict_json(qb,256*1024);r=strict_json(rb,256*1024);need(type(q)is dict and set(q)==QUALIFICATION_FIELDS and q['schema']==QUALIFICATION_SCHEMA,'exact derived GIF qualification schema')
 expected='gif-source-qualification:'+sha(canonical({k:v for k,v in q.items()if k!='qualification_id'}));need(q['qualification_id']==expected,'derived qualification identity')
 need(q['card_id']==row['card_id'] and q['endpoint_snapshot']==row['endpoint_snapshot'] and q['identity_sha256']==row['identity_sha256'] and q['source_pin']==row['source_pin'] and q['source_document_sha256']==row['source_document_sha256'] and q['source_document_bytes']==row['source_document_bytes'] and q['literal_source_ref']==row['source_ref'] and q['source_card_id']==row['source_card_id'] and q['source_animation']==row['source_animation'],'derived GIF source/raw/full-byte association')
 need(q['original_receipt_sha256']==sha(rb) and q['original_receipt_schema']==r['schema'] and q['original_receipt_outcome']==r['outcome'] and q['original_receipt_reason']==r.get('reason') and type(q['original_status'])is int and q['original_status']==200 and q['original_transport_framing_complete']is True and q['original_capture_outcome_not_rewritten']is True,'original held receipt/outcome retained, separately qualified')
 need(all(q[k]is False for k in('runtime_binding_admission','physical_finish_verified','physical_printing_verified','printed_number_verified','same_artwork_verified','source_access_approved','public_display_allowed','commerce_authority')),'qualification grants no source/physical/commerce authority')
 need(q['decoder_source_sha256']==_qualifier_source_for_profile(row['source_animation']) and q['private_research_usage_basis_sha256']==row['private_research_usage_evidence_sha256'],'exact reviewed GIF decoder/private research evidence')
 _sha(q['raw_identity_sha256']);need(sha(canonical({**row['endpoint_snapshot'],'attributes_json':row['endpoint_attributes_json']}))==q['raw_identity_sha256'],'qualification binds all raw identity fields including exact attributes')
 need(type(q['source_document_path'])is str and q['source_document_path'],'record original pinned source path as provenance only')
 validate_original_receipt(r,image,row);need(_date(row['recorded_at'])>=_date(q['qualified_at'])>=_date(r['finished_at']),'GIF qualification follows actual capture; event follows qualification')
 return q
def validate_bytes(row,document,image,related):
 from . import catalog_source_images as c
 validate_event(row);need(type(document)is bytes and len(document)==row['source_document_bytes'] and sha(document)==row['source_document_sha256'],'exact pinned native GIF JSON bytes')
 need(type(image)is bytes and len(image)==row['image_bytes'] and sha(image)==row['image_sha256'],'exact retained original GIF bytes')
 doc=strict_json(document,2*1024*1024);snap=row['endpoint_snapshot'];num,den=snap['collector_number'].split('/',1)
 need(type(doc)is dict and type(doc.get('jp_id'))is int and str(doc['jp_id'])==row['source_card_id'] and doc.get('name')==snap['name'] and c._same_number(doc.get('number'),num) and c._same_number(doc.get('set_total'),den) and doc.get('set_name')==row['source_set_code'] and doc.get('img')==row['source_ref'] and doc.get('url')=='https://www.pokemon-card.com/card-search/details.php/card/'+row['source_card_id'],'exact native name/set/full fraction and literal GIF declaration')
 _qualification(row,document,image,related);need(_qualify_for_profile(image,row['source_animation'])==row['source_animation'],'complete all-frame original qualification matches exact event descriptor')
 return row
def preflight_import(db,row,documents):
 from . import catalog_source_images as c
 q=strict_json(documents[row['gif_qualification_sha256']],256*1024);raw=db.execute('SELECT * FROM card WHERE card_id=?',(row['card_id'],)).fetchone();need(raw is not None and raw['attributes_json']==row['endpoint_attributes_json'] and sha(canonical(dict(raw)))==q['raw_identity_sha256'],'current full raw identity unchanged since GIF qualification')
 selected=c.primary_image(db,row['card_id']);need(selected['status']=='missing' or selected['status']=='current' and selected['basis']=='catalog_source_reference' and selected['event_id']==row['event_id'],'GIF cannot replace/rescue an existing primary')
def compile_reference(db,card_id,document,image,receipt,qualification,*,recorded_at,private_research_usage_basis,private_research_usage_evidence_sha256):
 from . import catalog_source_images as c,number_evidence,supported_catalog,variant_dimension_hold
 snap=number_evidence.snapshot(db,card_id);pin=re.fullmatch(r'ptcg-database:([a-f0-9]{40}):(data_jp/[^/]+/[0-9]+\.json):sha256:([a-f0-9]{64})',snap['provenance']);need(pin is not None,'exact pinned Japanese native source')
 doc=strict_json(document,2*1024*1024);q=strict_json(qualification,256*1024)
 row={'schema':BINDING_SCHEMA,'revision':1,'supersedes_event_id':None,'card_id':card_id,'endpoint_snapshot':snap,'identity_sha256':supported_catalog.digest(snap),'source_provider':'ptcg_database','source_card_id':str(doc.get('jp_id')),'source_set_code':doc.get('set_name'),'source_local_id':doc.get('number'),'source_document_kind':'pinned_native_json','source_document_ref':'https://github.com/type-null/PTCG-database/blob/'+pin[1]+'/'+pin[2],'source_document_sha256':sha(document),'source_document_bytes':len(document),'source_pin':snap['provenance'],'source_ref':doc.get('img'),'image_sha256':sha(image),'image_bytes':len(image),'image_mime_type':'image/gif','acquisition_receipt_sha256':sha(receipt),'binding_scope':'source_card_reference','verification_method':'provider_document_identity_and_acquired_bytes','private_research_usage_basis':private_research_usage_basis,'private_research_usage_evidence_sha256':private_research_usage_evidence_sha256,'recorded_at':recorded_at,'source_animation':q.get('source_animation'),'gif_qualification_sha256':sha(qualification),'endpoint_attributes_json':db.execute('SELECT attributes_json FROM card WHERE card_id=?',(card_id,)).fetchone()[0],**{k:False for k in c.FALSE_CLAIMS}}
 row['event_id']=c.event_id(row);related={sha(receipt):receipt,sha(qualification):qualification};validate_bytes(row,document,image,related);need(not variant_dimension_hold.held(db,card_id),'GIF cannot bind held identity');preflight_import(db,row,related);return row
def native_mapping_current(db,row):
 current=db.execute('SELECT attributes_json FROM card WHERE card_id=?',(row['card_id'],)).fetchone()
 return bool(current is not None and current[0]==row['endpoint_attributes_json'])
def project_context(row,out,db):
 validate_event(row);out={**out,'schema':CONTEXT_SCHEMA,'source_animation':row['source_animation'],'gif_qualification_sha256':row['gif_qualification_sha256'],'acquisition_receipt_sha256':row['acquisition_receipt_sha256'],'endpoint_attributes_json':row['endpoint_attributes_json']}
 out['current_endpoint']=bool(out['current_endpoint'] and native_mapping_current(db,row))
 if not out['current_endpoint']:out['status']='held'
 out['warnings']=[*out['warnings'],'source_animation_frame0_preview']
 if row['source_animation']['source_low_resolution']:out['warnings'].append('low_resolution_source')
 out['scope']='Provider-declared source-card GIF original; previews show its deterministic first frame without enlargement. Finish, edition, physical copy and visible text are unverified.'
 return out
