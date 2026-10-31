"""Seal a minimal current-catalog delta context; never build, publish or deploy.

Inputs are exact source directories, not Git refs or unreviewed whole-package
replacements. Only three code files and the mechanically derived capsule may vary.
The output contract is NOT an approval; review and pin it before execution.
"""
from __future__ import annotations
import argparse, ast, hashlib, json
from pathlib import Path
import shutil

BASE_IMAGE='us-west1-docker.pkg.dev/pivota-prod/cloud-run-source-deploy/pokemon-commerce-index-beta@sha256:414ed819e56fcb21224609dfc1a793e9be3acf266c42cd8a60314f35abbdd519'
DB_SHA='ddbc8112a3d2b04a4ca654a0c5138680a507c3c4368888bddec4d3b35d8250c8'
CASES_SHA='613009f578bc26222a91402ada3dc35a82c1a56f433b023da2bbeb9ca2f84a2d'
MANIFEST_SHA='b1d98bdff134d9716dd943803444c6dc38d8d8d56514dd0f41105157a075340f'
BASE_ROSTER_SHA='1de57ee4f36372861ffd0c39662cd3b2c49bfa0f83457c6e849cc096883c6e0b'
BASE_CAPSULE_SHA='8d04456f35e49c775e622181d60843690862fb02b2edd2e9638e0327b70249b3'
CAPSULE='pokemon_index/source-family-admission-v1.json'
CODE_DELTA={'pokemon_index/core.py','pokemon_index/collector_journey.py','pokemon_index/collector_discovery.py'}


def require(value, message):
    if not value:raise ValueError(message)


def canonical(value):return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()
def sha(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def sources(root, names):
    result={}
    for name in names:
        p=root/name
        require(p.is_file() and not p.is_symlink(),'missing/nonregular source: '+name)
        result[name]=sha(p)
    return result


def runtime_names(path):
    found=[]
    for node in ast.parse(path.read_text()).body:
        if isinstance(node,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='RUNTIME_SOURCES' for t in node.targets):
            found.append(ast.literal_eval(node.value))
    require(len(found)==1 and type(found[0]) is tuple,'one literal fixed source roster required')
    return found[0]


def prepare(baseline, candidate, cases, manifest, output):
    require(not output.exists(),'output directory already exists')
    require(sha(cases)==CASES_SHA,'lookup cases changed')
    roster=json.loads((baseline/'runtime-roster.json').read_bytes())
    before=roster['source_files'];require(hashlib.sha256(canonical(before)).hexdigest()==BASE_ROSTER_SHA,'wrong current base roster')
    require(len(before)==69,'exact69 baseline source closure required')
    require(sources(baseline,before)==before,'baseline files changed')
    require(sha(baseline/CAPSULE)==BASE_CAPSULE_SHA,'wrong baseline capsule bytes')
    before_cap=json.loads((baseline/CAPSULE).read_bytes())
    require(before_cap['database_sha256']==DB_SHA and before_cap['capture_count']==before_cap['active_count']==811,'wrong baseline capsule')
    manifest_bytes=manifest.read_bytes();manifest_value=json.loads(manifest_bytes)
    require(hashlib.sha256(manifest_bytes).hexdigest()==MANIFEST_SHA,'wrong current manifest bytes')
    require(manifest_value['candidate_database_sha256']==DB_SHA and manifest_value['inputs']['lookup-cases.jsonl']['sha256']==CASES_SHA,'wrong current manifest')
    names=runtime_names(candidate/'pokemon_index/collector_journey.py')
    require(names==runtime_names(baseline/'pokemon_index/collector_journey.py'),'runtime roster/order changed')
    require(set('pokemon_index/'+n for n in names)==set(before),'runtime roster and baseline files differ')
    candidate_cap=json.loads((candidate/CAPSULE).read_bytes())
    require({k:v for k,v in candidate_cap.items() if k!='source_policy_sha256'}=={k:v for k,v in before_cap.items() if k!='source_policy_sha256'}, 'candidate capsule changed family evidence')
    current=sources(candidate,before)
    changed={name for name in before if current[name]!=before[name]}
    require(changed-CODE_DELTA <= {CAPSULE} and CODE_DELTA<=changed,'only the reviewed three-file code delta is permitted')
    # This is the native policy_digest algorithm over the preserved roster order.
    policy=hashlib.sha256(canonical([[name,current['pokemon_index/'+name]] for name in names if 'pokemon_index/'+name!=CAPSULE])).hexdigest()
    cap=dict(before_cap,source_policy_sha256=policy)
    require({k:v for k,v in cap.items() if k!='source_policy_sha256'}=={k:v for k,v in before_cap.items() if k!='source_policy_sha256'},'non-policy capsule fields changed')
    capsule_input_sha=current[CAPSULE]
    current[CAPSULE]=hashlib.sha256(canonical(cap)).hexdigest()
    output.mkdir(parents=True)
    payload=output/'payload';payload.mkdir()
    for name in CODE_DELTA:
        dest=payload/name;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(candidate/name,dest)
    (payload/CAPSULE).write_bytes(canonical(cap))
    shutil.copyfile(cases,payload/'lookup-cases.jsonl')
    shutil.copyfile(Path(__file__).with_name('qualify_catalog_delta.py'),payload/'qualify_catalog_delta.py')
    shutil.copyfile(Path(__file__).with_name('install_catalog_delta.py'),payload/'install_catalog_delta.py')
    predecessor=json.loads((baseline/'catalog-read-model/seal.json').read_bytes())
    require(predecessor['canonical_revision']=='6014c4e4d9028a753d3ee9b7c5a14ed41f5d3435b48ad5020fb5d0610d7bd746','wrong predecessor catalog revision')
    candidate_roster={'schema':'pokemon.catalog-chat-delta-roster.v1','baseline_source_files':before,
                      'source_files':current,'modified_source_files':sorted(changed|{CAPSULE})}
    (payload/'runtime-roster.json').write_bytes(canonical(candidate_roster))
    contract={'schema':'pokemon.catalog-chat-delta-contract.v1','baseline_image':BASE_IMAGE,
              'database_sha256':DB_SHA,'manifest_sha256':hashlib.sha256(manifest_bytes).hexdigest(),'cases_sha256':CASES_SHA,
              'baseline_source_files':before,'source_files':current,'baseline_capsule_sha256':before[CAPSULE],
              'capsule_unchanged_fields':{k:v for k,v in before_cap.items() if k!='source_policy_sha256'},
              'predecessor_catalog_revision':predecessor['canonical_revision'],'capsule_derived_policy_sha256':policy,'candidate_capsule_input_sha256':capsule_input_sha,'review_status':'PREPARED_REQUIRES_INDEPENDENT_REVIEW',
              'runtime_configuration_changes':0,'IAM_changes':0,'database_changes':0,'orders_enabled':False,'payments_enabled':False}
    (payload/'contract.json').write_bytes(canonical(contract));pin=sha(payload/'contract.json')
    release='/app/catalog-chat-release';tmp='/tmp/pot-catalog-chat-delta'
    def qualify(phase):
        return ('python -I -B '+release+'/qualify_catalog_delta.py --phase '+phase+' --package /app --db /app/catalog.sqlite3 '
          '--manifest /app/catalog-build-manifest.json --artifact /app/catalog-read-model --cases '+release+'/lookup-cases.jsonl '
          '--cases-sha256 '+CASES_SHA+' --roster '+release+'/runtime-roster.json --contract '+release+'/contract.json '
          '--contract-sha256 '+pin+' --output '+release+'/qualification/'+phase+'.json')
    recipe='\n'.join(['FROM '+BASE_IMAGE,'USER 0:0','COPY payload '+tmp,
        'RUN python -I -B '+tmp+'/install_catalog_delta.py --payload '+tmp+' --contract-sha256 '+pin,
        'RUN '+qualify('build'),'USER 65532:65532','RUN '+qualify('verify'),''])
    (output/'Dockerfile').write_text(recipe)
    (output/'.dockerignore').write_text('*\n!Dockerfile\n!payload/\n!payload/**\n')
    (output/'.gcloudignore').write_text('*\n!Dockerfile\n!.dockerignore\n!.gcloudignore\n!payload/\n!payload/**\n')
    content={str(p.relative_to(output)):{'bytes':p.stat().st_size,'sha256':sha(p)} for p in output.rglob('*') if p.is_file()}
    return {'schema':'pokemon.catalog-chat-delta-context.v1','context':str(output),'contract_sha256':pin,
            'source_files':current,'modified_source_files':candidate_roster['modified_source_files'],'files':content,
            'qualification':'NOT_RUN','required_build_network_mode':'none','deployment_performed':False,'publication_performed':False}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    for name in ('baseline','candidate','cases','manifest','output'):p.add_argument('--'+name,type=Path,required=True)
    a=p.parse_args();result=prepare(a.baseline,a.candidate,a.cases,a.manifest,a.output)
    receipt=a.output.with_suffix('.context.json');require(not receipt.exists(),'receipt exists');receipt.write_text(json.dumps(result,indent=2)+'\n')
    print(json.dumps({'context':str(a.output),'contract_sha256':result['contract_sha256'],'qualification':'NOT_RUN','receipt':str(receipt)}))


if __name__=='__main__':main()
