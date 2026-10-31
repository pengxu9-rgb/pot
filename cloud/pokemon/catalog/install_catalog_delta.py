"""Install a reviewed metadata-runtime delta inside the fixed private base image.

This script changes no database, manifest, service configuration or grants. It
refuses every unexpected source or family-admission mutation, archives the old
model/source bytes, then leaves a fresh model path for the native exporter.
"""
import argparse, hashlib, json, os
from pathlib import Path
import shutil

BASE_IMAGE='us-west1-docker.pkg.dev/pivota-prod/cloud-run-source-deploy/pokemon-commerce-index-beta@sha256:414ed819e56fcb21224609dfc1a793e9be3acf266c42cd8a60314f35abbdd519'
MANIFEST_SHA='b1d98bdff134d9716dd943803444c6dc38d8d8d56514dd0f41105157a075340f'
BASE_ROSTER_SHA='1de57ee4f36372861ffd0c39662cd3b2c49bfa0f83457c6e849cc096883c6e0b'
BASE_CAPSULE_SHA='8d04456f35e49c775e622181d60843690862fb02b2edd2e9638e0327b70249b3'
APP=Path('/app');RELEASE=APP/'catalog-chat-release'
CAPSULE='pokemon_index/source-family-admission-v1.json'
DELTA={'pokemon_index/core.py','pokemon_index/collector_journey.py','pokemon_index/collector_discovery.py',CAPSULE}


def require(value,message):
    if not value:raise ValueError(message)


def sha(path):
    with Path(path).open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()


def regular(path):
    require(path.is_file() and not path.is_symlink() and path.resolve()==path,'unsafe file: '+str(path))


def write(path,data,mode=0o444):
    require(not path.exists(),'destination exists: '+str(path))
    with path.open('xb') as f:f.write(data);f.flush();os.fsync(f.fileno())
    path.chmod(mode)


def install(payload,pin):
    regular(payload/'contract.json');require(sha(payload/'contract.json')==pin,'contract pin mismatch')
    contract=json.loads((payload/'contract.json').read_bytes())
    require(contract['schema']=='pokemon.catalog-chat-delta-contract.v1' and contract['baseline_image']==BASE_IMAGE,'wrong current-base contract')
    before=contract['baseline_source_files'];after=contract['source_files']
    require(hashlib.sha256(json.dumps(before,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()).hexdigest()==BASE_ROSTER_SHA,'wrong current base roster')
    require(contract['baseline_capsule_sha256']==BASE_CAPSULE_SHA and contract['manifest_sha256']==MANIFEST_SHA,'wrong baseline policy/data pins')
    require(len(before)==69 and set(before)==set(after),'source closure changed')
    require({n for n in before if before[n]!=after[n]}==DELTA,'unexpected source delta')
    require(contract['runtime_configuration_changes']==contract['IAM_changes']==contract['database_changes']==0,'non-image changes forbidden')
    require(contract['orders_enabled'] is False and contract['payments_enabled'] is False,'transactions enabled')
    for name,digest in before.items():
        regular(APP/name);require(sha(APP/name)==digest,'base source mismatch: '+name)
    for name in DELTA:
        regular(payload/name);require(sha(payload/name)==after[name],'payload source mismatch: '+name)
    regular(APP/'catalog.sqlite3');regular(APP/'catalog-build-manifest.json')
    require(sha(APP/'catalog.sqlite3')==contract['database_sha256'],'current database differs')
    require(sha(APP/'catalog-build-manifest.json')==contract['manifest_sha256'],'current manifest differs')
    old=json.loads((APP/CAPSULE).read_bytes());new=json.loads((payload/CAPSULE).read_bytes())
    unchanged=contract['capsule_unchanged_fields']
    require({k:v for k,v in old.items() if k!='source_policy_sha256'}==unchanged,'old family scope differs')
    require({k:v for k,v in new.items() if k!='source_policy_sha256'}==unchanged,'new family scope differs')
    require(new['source_policy_sha256']==contract['capsule_derived_policy_sha256'],'new policy differs')
    require(sha(APP/CAPSULE)==contract['baseline_capsule_sha256'],'old capsule bytes differ')
    regular(payload/'lookup-cases.jsonl');require(sha(payload/'lookup-cases.jsonl')==contract['cases_sha256'],'frozen4102 lookup cases differ')
    require(not RELEASE.exists() and not RELEASE.is_symlink(),'release directory exists')
    artifact=APP/'catalog-read-model';require(artifact.is_dir() and not artifact.is_symlink(),'old read model missing')
    old_seal=json.loads((artifact/'seal.json').read_bytes())
    require(old_seal['database_sha256']==contract['database_sha256'] and old_seal['manifest_sha256']==contract['manifest_sha256'],'old seal binding differs')
    require(old_seal['canonical_revision']==contract['predecessor_catalog_revision']=='6014c4e4d9028a753d3ee9b7c5a14ed41f5d3435b48ad5020fb5d0610d7bd746','old canonical catalog revision differs')
    require(old_seal['runtime_source_sha256']=={n.removeprefix('pokemon_index/'):v for n,v in before.items()},'old seal source roster differs')
    for filename,field in [('metadata.json','metadata'),('facet-image.sqlite3','facet_image')]:
        regular(artifact/filename);require(sha(artifact/filename)==old_seal[field+'_sha256'],'old artifact bytes differ')
    RELEASE.mkdir();(RELEASE/'predecessor-sources').mkdir();(RELEASE/'qualification').mkdir()
    os.chown(RELEASE/'qualification',65532,65532)
    shutil.move(str(artifact),str(RELEASE/'predecessor-read-model'))
    for name in sorted(DELTA):
        write(RELEASE/'predecessor-sources'/Path(name).name,(APP/name).read_bytes())
        temporary=(APP/name).with_name('.'+Path(name).name+'.chat-building')
        write(temporary,(payload/name).read_bytes());os.replace(temporary,APP/name)
    # -B prevents new bytecode, but does not by itself reject stale .pyc reads.
    # Remove only this retained package's bytecode; all source bytes stay pinned.
    cache=APP/'pokemon_index/__pycache__'
    if cache.exists():
        require(cache.is_dir() and not cache.is_symlink(),'unsafe package bytecode directory')
        for p in cache.iterdir():
            require(p.is_file() and not p.is_symlink() and p.suffix=='.pyc','unexpected package cache entry')
            p.unlink()
        cache.rmdir()
    for filename in ['qualify_catalog_delta.py','runtime-roster.json','contract.json','lookup-cases.jsonl']:
        regular(payload/filename);write(RELEASE/filename,(payload/filename).read_bytes())
    require(all(sha(APP/name)==value for name,value in after.items()),'installed source mismatch')
    require(sha(APP/'catalog.sqlite3')==contract['database_sha256'] and sha(APP/'catalog-build-manifest.json')==contract['manifest_sha256'],'data changed')
    receipt={'schema':'pokemon.catalog-chat-delta-install.v1','installed':True,'qualified':False,
             'contract_sha256':pin,'database_unchanged':True,'manifest_unchanged':True,'modified_source_files':sorted(DELTA),
             'new_permissions':0,'orders_enabled':False,'payments_enabled':False,'runtime_configuration_changed':False}
    write(RELEASE/'install-receipt.json',json.dumps(receipt,indent=2).encode()+b'\n')
    print(json.dumps(receipt))


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--payload',type=Path,required=True);p.add_argument('--contract-sha256',required=True)
    a=p.parse_args();require(a.payload.is_absolute() and a.payload.resolve()==a.payload,'exact payload directory required');install(a.payload,a.contract_sha256)


if __name__=='__main__':main()
