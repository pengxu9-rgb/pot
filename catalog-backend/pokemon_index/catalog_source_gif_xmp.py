"""Bounded opaque-XMP GIF original inspection under an explicit separate policy.

XMP bytes are never parsed as XML or promoted to card metadata/authority.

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
MAX_XMP_PACKET=65536
XMP_MAGIC=b"\x01"+bytes(range(255,-1,-1))+b"\x00"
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
 count=0;comments=0;loop=None;pending=None;frames=[];app_seen=False;xmp_seen=False;xmp_facts=None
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
   need(xmp_seen,'explicit XMP policy requires exactly one bounded opaque XMP application')
   return {'width':width,'height':height,'frames':frames,'loop':loop,'version':raw[:6].decode(),'comment_bytes':comments,'opaque_xmp':xmp_facts}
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
    need(not frames and pending is None and offset+12<=len(raw)and raw[offset]==11,'complete application header before frames and outside pending GCE')
    identifier=raw[offset+1:offset+12];offset+=12
    if identifier==b'NETSCAPE2.0':
     need(not app_seen,'only one exact NETSCAPE2.0 loop declaration before frames');blocks=subblocks();need(len(blocks)==1 and len(blocks[0])==3 and blocks[0][0]==1,'exact NETSCAPE loop payload required');loop=int.from_bytes(blocks[0][1:],'little');app_seen=True
    elif identifier==b'XMP DataXMP':
     need(not xmp_seen,'only one bounded opaque XMP application before frames')
     packet_start=offset;search_end=min(len(raw),packet_start+MAX_XMP_PACKET+len(XMP_MAGIC))
     magic_start=raw.find(XMP_MAGIC,packet_start,search_end)
     need(magic_start>packet_start and magic_start-packet_start<=MAX_XMP_PACKET,'complete bounded XMP packet and exact258-byte magic trailer')
     packet=raw[packet_start:magic_start];need(b'\x00'not in packet,'opaque XMP packet must be NUL-free')
     try:packet.decode('utf-8',errors='strict')
     except UnicodeDecodeError:raise ValueError('opaque XMP packet must be strict UTF8')from None
     offset=magic_start+len(XMP_MAGIC);xmp_seen=True
     xmp_facts={'packet_bytes':len(packet),'packet_sha256':sha(packet),'magic_trailer_sha256':sha(XMP_MAGIC)}
    else:raise ValueError('unknown GIF application under explicit XMP policy')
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
 need(value['decoder_policy']=='complete_gif_all_frames_opaque_xmp_normalized_rgba_v2' and value['preview_policy']=='frame0_webp_without_enlargement_v1','explicit complete GIF/frame0 preview policies')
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
 descriptor={'schema':SCHEMA,'original_format':'GIF','original_sha256':sha(raw),'original_bytes':len(raw),'canvas_width':w,'canvas_height':h,'frame_count':len(frames),'animated':len(frames)>1,'loop_count':shape['loop'],'frame_durations_ms':[f['duration']for f in frames],'frame_disposals':[f['disposal']for f in frames],'frame_rgba_sha256':hashes,'frame0_rgba_sha256':hashes[0],'decoded_total_rgba_bytes':w*h*4*len(frames),'decoder_policy':'complete_gif_all_frames_opaque_xmp_normalized_rgba_v2','preview_policy':'frame0_webp_without_enlargement_v1','preview_frame_index':0,'source_low_resolution':w<200 or h<280}
 return validate_descriptor(descriptor)
