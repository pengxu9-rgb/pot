"""Exact current-catalog delta qualification; no deployment or external IO.

Build and verify are separate isolated processes under the retained Linux image.
The contract is externally pinned; a generated seal does not approve itself.
"""
import argparse
from collections import defaultdict
from contextlib import closing, contextmanager
import hashlib
import http.client
import importlib.abc
import importlib.machinery
import importlib.util
import inspect
import json
import os
from pathlib import Path
import socket
import stat
import sys
import threading
import time
import urllib.parse


def require(value, message):
    if not value:
        raise ValueError(message)


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()


def check_exact_printing_phrases(replay):
    """Check full shopper utterances and finish replies against known printing IDs."""
    base = 'Japanese Pikachu SV2A 025/165'
    jp151 = 'ja:SV2A:025/165:'
    master, poke = jp151 + 'reverse_masterball', jp151 + 'reverse_pokeball'
    jp_shiny = 'ja:SV4A:236/190:holo'
    en_shiny = 'en:SV04.5:131/091:holo'
    cases = [
        ((base,), [jp151 + 'normal', master, poke]),
        ((base + ' Master Ball mirror',), [master]),
        ((base + ' Master Ball mirror?',), [master]),
        ((base + ' Master Ball mirror.',), [master]),
        ((base + ' Poké Ball mirror',), [poke]),
        ((base + ' Master Ball',), [master]),
        ((base, 'Master Ball mirror'), [master]),
        ((base, 'Poké Ball mirror'), [poke]),
        ((base, 'Master Ball'), [master]),
        ((base, 'マスターボール'), [master]),
        (('Japanese shiny Pikachu SV4a 236/190',), [jp_shiny]),
        (('Japanese shiny Pikachu SV4a 236/190?',), [jp_shiny]),
        (('色違いのピカチュウ SV4a 236/190',), [jp_shiny]),
        (('Japanese Pikachu SV4a 236/190',), [jp_shiny]),
        (('English shiny Pikachu SV04.5 131/091',), [en_shiny]),
        (('English shiny rare Pikachu SV04.5 131/091',), [en_shiny]),
        (('English shiny ultra rare Pikachu SV04.5 131/091',), []),
        (('English shiny ultra rare Mew ex SV04.5 216/091',), ['en:SV04.5:216/091:holo']),
        (('English shiny rare Mew ex SV04.5 216/091',), []),
        ((jp151 + 'normal', 'shiny'), []),
        (('English shiny Pikachu SV4a 236/190',), []),
        (('Japanese shiny Pikachu SV2A 025/165',), []),
        (('Japanese shiny Mew SV4a 236/190',), []),
        (('Japanese Mew SV2A 025/165 Master Ball mirror',), []),
    ]
    results = []
    for utterances, expected_ids in cases:
        turns = [{'type': 'ask', 'question': utterances[0]}]
        turns.extend({'type': 'reply', 'text': text} for text in utterances[1:])
        payload = {'turns': turns, 'limit': 5}
        chat = replay(payload)
        actual = sorted(card['card_id'] for card in chat['candidate_cards'])
        require(actual == sorted(expected_ids), f'{utterances!r}: expected {expected_ids}, got {actual}')
        require(chat['target_intent'] is None and not chat['physical_copy_verified'],
                f'{utterances!r}: finding a printing unexpectedly confirmed a physical copy or selected it')
        results.append({'kind': 'exact_printing_phrase', 'payload': payload, 'chat': chat})
    return results


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--phase', choices=['build','verify'], required=True)
    for name in ('package','db','roster','manifest','artifact','cases','output'):
        p.add_argument('--' + name, type=Path, required=True)
    p.add_argument('--cases-sha256', required=True)
    p.add_argument('--contract', type=Path, required=True)
    p.add_argument('--contract-sha256', required=True)
    a = p.parse_args()
    a.package = a.package.resolve()
    def db_identity():
        value=a.db.stat()
        require(stat.S_ISREG(value.st_mode) and not a.db.is_symlink(), 'database must be a regular non-symlink file')
        return (value.st_dev,value.st_ino,value.st_size,value.st_mtime_ns,value.st_ctime_ns,stat.S_IMODE(value.st_mode))
    original_db_identity=db_identity()
    require(original_db_identity[-1]&0o222==0, 'database filesystem mode must remain read-only')
    if a.phase=='verify':
        require(os.geteuid()==65532 and os.getegid()==65532, 'verification must run as fixed unprivileged65532:65532')
    require(sys.flags.isolated and sys.flags.dont_write_bytecode, 'python -I -B required')
    require(not a.output.exists(), 'output already exists')
    require(sha(a.cases) == a.cases_sha256, 'frozen lookup cases changed')
    cases = [json.loads(line) for line in a.cases.read_text().splitlines()]
    require(len(cases) == len({r['identity']['card_id'] for r in cases}) == 4102, 'exact unique4102 cases required')
    contract = json.loads(a.contract.read_bytes())
    require(sha(a.contract) == a.contract_sha256, 'external contract pin mismatch')
    require(contract['schema'] == 'pokemon.catalog-chat-delta-contract.v1', 'wrong contract')
    require(contract['baseline_image'] == 'us-west1-docker.pkg.dev/pivota-prod/cloud-run-source-deploy/pokemon-commerce-index-beta@sha256:414ed819e56fcb21224609dfc1a793e9be3acf266c42cd8a60314f35abbdd519', 'wrong current image')
    require(sha(a.manifest) == contract['manifest_sha256'] == 'b1d98bdff134d9716dd943803444c6dc38d8d8d56514dd0f41105157a075340f', 'manifest changed')
    require(hashlib.sha256(canonical(contract['baseline_source_files'])).hexdigest() == '1de57ee4f36372861ffd0c39662cd3b2c49bfa0f83457c6e849cc096883c6e0b', 'wrong baseline roster')
    require(a.cases_sha256 == contract['cases_sha256'] == '613009f578bc26222a91402ada3dc35a82c1a56f433b023da2bbeb9ca2f84a2d', 'wrong4102 lookup evidence')
    roster = json.loads(a.roster.read_bytes())
    files = roster['source_files']
    require(files == contract['source_files'], 'candidate roster not contract-bound')
    require(roster['baseline_source_files'] == contract['baseline_source_files'], 'baseline roster differs')
    changed = {name for name in files if files[name] != roster['baseline_source_files'][name]}
    require(changed == {'pokemon_index/core.py', 'pokemon_index/collector_journey.py', 'pokemon_index/collector_discovery.py', 'pokemon_index/source-family-admission-v1.json'}, 'unexpected source delta')
    require(len(files) == 69, 'exact69 source roster required')
    for name, digest in files.items():
        require(sha(a.package / name) == digest, 'source bytes differ: ' + name)
        if name not in changed:
            require(roster['baseline_source_files'][name] == digest, 'unreviewed runtime source changed')

    class Loader(importlib.machinery.SourceFileLoader):
        def get_code(self, name):
            path = Path(self.get_filename(name))
            raw = path.read_bytes()
            require(hashlib.sha256(raw).hexdigest() == files[str(path.relative_to(a.package))], 'source changed during import')
            return self.source_to_code(raw, str(path))

        def set_data(self, *args, **kwargs):
            raise ValueError('bytecode writes forbidden')

    class Finder(importlib.abc.MetaPathFinder):
        def find_spec(self, name, path=None, target=None):
            if name != 'pokemon_index' and not name.startswith('pokemon_index.'):
                return None
            rel = Path(*name.split('.'))
            init = str(rel / '__init__.py')
            key = init if init in files else str(rel.with_suffix('.py'))
            require(key in files, 'module outside exact source closure')
            return importlib.util.spec_from_file_location(name, a.package / key,
                loader=Loader(name, str(a.package / key)),
                submodule_search_locations=[str(a.package / rel)] if key == init else None)

    require(not any(n == 'pokemon_index' or n.startswith('pokemon_index.') for n in sys.modules), 'runtime imported before verification')
    sys.meta_path.insert(0, Finder())
    allowed_port = None
    network = {'external_attempts': 0, 'loopback_connections': 0}
    original_connect = socket.socket.connect

    def connect(sock, address):
        if allowed_port and isinstance(address, tuple) and address[0] == '127.0.0.1' and address[1] == allowed_port:
            network['loopback_connections'] += 1
            return original_connect(sock, address)
        network['external_attempts'] += 1
        raise RuntimeError('external network forbidden')

    def connect_ex(sock, address):
        connect(sock, address)
        return 0

    original_getaddrinfo = socket.getaddrinfo
    def getaddrinfo(host, port, *args, **kwargs):
        if allowed_port and host == '127.0.0.1' and port == allowed_port:
            return original_getaddrinfo(host, port, *args, **kwargs)
        network['external_attempts'] += 1
        raise RuntimeError('external DNS forbidden')
    socket.socket.connect = connect
    socket.socket.connect_ex = connect_ex
    socket.getaddrinfo = getaddrinfo
    def gethostbyaddr(host):
        if host == '127.0.0.1':return ('localhost', [], ['127.0.0.1'])
        network['external_attempts'] += 1
        raise RuntimeError('external reverse DNS forbidden')
    socket.gethostbyaddr = gethostbyaddr
    from pokemon_index import core, collector_runtime as runtime, collector_journey as journey
    from pokemon_index import catalog_read_model_artifact as artifact, source_family_advisory as family
    from pokemon_index import catalog_question_resolver_v2 as resolver, cli
    # Bind every native call shape to this exact deployed catalog API before
    # doing the expensive artifact build. Do not infer its API from the newer
    # independent commerce-service fork.
    signature_specs=[
        ('core.connect',core.connect,(a.db,),{'readonly':True}),
        ('core.catalog_search_internal',core.catalog_search_internal,(None,'query'),{'language':'ja','set_code':'SV4A','variant':'holo','limit':100,'offset':0}),
        ('core.catalog_status',core.catalog_status,(None,),{}),
        ('core.catalog_card_internal',core.catalog_card_internal,(None,'card'),{}),
        ('core.init_db',core.init_db,(None,),{}),
        ('core.import_cards',core.import_cards,(None,[]),{}),
        ('core.card_id',core.card_id,('ja','SV4A','349/190','holo'),{}),
        ('journey.replay',journey.replay,(None,{}),{'revision':'0'*64}),
        ('artifact.write',artifact.write,(None,a.manifest,a.artifact),{}),
        ('artifact.load',artifact.load,(None,a.artifact,a.manifest),{'expected_seal_sha256':'0'*64}),
        ('family.capsule',family.capsule,(),{}),
        ('family.policy_digest',family.policy_digest,(),{}),
        ('family.native_snapshot',family.native_snapshot,(None,),{}),
        ('family.context',family.context,(None,'card'),{}),
        ('resolver.resolve_question',resolver.resolve_question,(None,{}),{}),
        ('runtime.catalog_request',runtime.catalog_request,(lambda:None,),{}),
        ('model.request',runtime.CatalogReadModel.request,(None,None),{}),
        ('cli.create_server',cli.create_server,(str(a.db),'127.0.0.1',0,True),{
            'catalog_startup_deadline':20,'catalog_artifact_dir':a.artifact,
            'catalog_artifact_manifest':a.manifest,'catalog_artifact_seal_sha256':'0'*64})]
    native_signatures={}
    for label,fn,args,kwargs in signature_specs:
        signature=inspect.signature(fn);signature.bind(*args,**kwargs)
        native_signatures[label]=str(signature)
    @contextmanager
    def guarded_request(model,db):
        with model.request(db):
            # The actual catalog model sets query_only after attaching its
            # immutable clone and protects that namespace/snapshot on exit.
            require(db.execute('PRAGMA query_only').fetchone()[0]==1, 'model request lost query-only protection')
            yield
    if a.phase=='verify':
        protected=[a.db,a.manifest,*[a.package/name for name in files],*[a.artifact/name for name in ('metadata.json','facet-image.sqlite3','seal.json')]]
        for path in protected:
            require(path.is_file() and not path.is_symlink(), 'nonregular protected runtime input')
            require(not os.access(path,os.W_OK), 'unprivileged verifier can write protected input: '+str(path))
        for path in {a.db.parent,a.artifact,*[(a.package/name).parent for name in files]}:
            require(path.is_dir() and not path.is_symlink() and not os.access(path,os.W_OK), 'unprivileged verifier can replace protected inputs')
    database_sha = sha(a.db)
    manifest = json.loads(a.manifest.read_bytes())
    require(database_sha == manifest['candidate_database_sha256'] == contract['database_sha256'] == 'ddbc8112a3d2b04a4ca654a0c5138680a507c3c4368888bddec4d3b35d8250c8', 'manifest/database mismatch')
    cap, cap_sha = family.capsule()
    require(cap['database_sha256'] == database_sha and cap['active_count'] == cap['capture_count'] == 811,
            'family admission binding or membership differs')
    require(cap['source_policy_sha256'] == family.policy_digest(), 'runtime family policy differs')
    require({k:v for k,v in cap.items() if k!='source_policy_sha256'} == contract['capsule_unchanged_fields'], 'family roots/memberships/capture approvals changed')
    if a.phase == 'build':
        start = time.monotonic()
        with closing(core.connect(a.db, readonly=True)) as db:
            sealed = artifact.write(db, a.manifest, a.artifact)
        hashes = {path.name: sha(path) for path in a.artifact.iterdir()}
        for path in a.artifact.iterdir():
            path.chmod(0o444)
        fd = os.open(a.artifact, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        require(hashes == {path.name: sha(path) for path in a.artifact.iterdir()}, 'artifact content changed during finalization')
        require(db_identity()==original_db_identity and sha(a.db)==database_sha, 'artifact build changed database bytes or identity')
        require(all(sha(a.package/name)==digest for name,digest in files.items()), 'artifact build changed runtime sources')
        a.output.write_text(json.dumps({'schema':'pokemon.catalog-chat-artifact-build.v1', 'artifact_built':True,
            'runtime_qualified':False, 'native_call_signatures':native_signatures, 'database_identity_unchanged':True, 'database_sha256':database_sha, 'catalog_revision':sealed['canonical_revision'],
            'engine_profile':sealed['engine_profile'], 'artifact_files':hashes, 'elapsed_seconds':time.monotonic()-start}, indent=2)+'\n')
        return
    start = time.monotonic()
    with closing(core.connect(a.db, readonly=True)) as db:
        model, revision, sealed = artifact.load(db, a.artifact, a.manifest,
            expected_seal_sha256=sha(a.artifact / 'seal.json'))
    load_seconds = time.monotonic() - start
    require(database_sha == contract['database_sha256'], 'current database differs')
    predecessor=json.loads((a.package/'catalog-chat-release/predecessor-read-model/seal.json').read_bytes())
    old_revision=predecessor['canonical_revision']
    require(old_revision==contract['predecessor_catalog_revision']=='6014c4e4d9028a753d3ee9b7c5a14ed41f5d3435b48ad5020fb5d0610d7bd746' and old_revision!=revision,'old/new catalog policy revision not distinguished')
    groups = defaultdict(list)
    for row in cases:
        c = row['identity']
        groups[(c['language'], c['set_code'])].append(row)
    lookups = []

    @runtime.catalog_request
    def measure_group(db, rows):
        cached = {}
        for row in rows:
            c, alias = row['identity'], row['name_alias']
            translated = alias['name_en' if c['language'] == 'ja' else 'name_ja']
            key = translated, c['language'], c['set_code'], c['variant']
            if key not in cached:
                ids, offset, total = set(), 0, None
                while total is None or offset < total:
                    body = core.catalog_search_internal(db, translated, language=c['language'], set_code=c['set_code'],
                        variant=c['variant'], limit=100, offset=offset)
                    require(total is None or total == body['total'], 'lookup population changed')
                    total = body['total']
                    ids.update(item['card_id'] for item in body['cards'])
                    offset += 100
                cached[key] = total, ids
            total, ids = cached[key]
            lookups.append({'card_id':c['card_id'], 'query_name':translated, 'language':c['language'],
                'set_code':c['set_code'], 'variant':c['variant'], 'total':total, 'target_present':c['card_id'] in ids})

    started = time.monotonic()
    for rows in groups.values():
        with closing(core.connect(a.db, readonly=True)) as db:
            with guarded_request(model,db):
                measure_group(db, rows)
    direct_seconds = time.monotonic() - started
    if a.phase == 'verify':
        require(all(r['target_present'] for r in lookups), 'new search evidence target still missing')
    targets = ['ja:CP2:018/027:holo','ja:CP2:006/027:normal','en:30TH-C:003/030:holo_30th_anniversary',
        'ja:S11:092/100:normal','en:ME01:114/132:normal','ja:SM10:091/095:normal']
    by_id = {r['identity']['card_id']:r for r in cases}
    representative = []
    for cid in targets:
        row = by_id[cid]
        c, alias = row['identity'], row['name_alias']
        name = alias['name_en' if c['language']=='ja' else 'name_ja']
        language = 'Japanese' if c['language']=='ja' else 'English'
        question = f"Show {language} {name} {c['set_code']} {c['collector_number']}"
        facts = dict(object_type='single_card', primary_goal='price_comparison', transaction_context='prospective_buy',
            seller_channel='none', identity_tokens=dict(card_names=[name], set_name=c['set_code'], collector_number=c['collector_number'],
                language=c['language'], rarity=None, finish=c['variant'], grade=None), media_state='none',
            language_mentions=[c['language']], platform_refs=[], merchant_ref=None, destination=None)
        with closing(core.connect(a.db, readonly=True)) as db:
            with guarded_request(model,db):
                search = core.catalog_search_internal(db,name,language=c['language'],set_code=c['set_code'],variant=c['variant'],limit=100)
                native = core.catalog_search_internal(db,c['name'],language=c['language'],set_code=c['set_code'],variant=c['variant'],limit=100)
                resolved = resolver.resolve_question(db,facts)
                chat = journey.replay(db,{'turns':[{'type':'ask','question':question}],'limit':20},revision=revision)
        require(cid in [r['card_id'] for r in native['cards']], 'native-name lookup regressed')
        require(chat['purchase_ready'] is False and chat['physical_copy_verified'] is False
            and chat['prices'] == chat['live_offers'] == [], 'chat gained market or purchase authority')
        representative.append({'card_id':cid,'question':question,'direct_search':search,'native_search':native,
            'structured_resolution':resolved,'chat':chat,'chat_target_present':cid in [r['card_id'] for r in chat['candidate_cards']]})
    with closing(core.connect(a.db, readonly=True)) as db:
        with guarded_request(model,db):
            status = core.catalog_status(db)
            cid = db.execute("SELECT card_id FROM card_metadata_evidence WHERE evidence_id GLOB 'source-family-ledger:*' ORDER BY card_id LIMIT 1").fetchone()[0]
            retained_family_card = core.catalog_card_internal(db,cid)
    family_count = None
    if a.phase == 'verify':
        with closing(core.connect(a.db, readonly=True)) as db:
            with family.native_snapshot(db):
                ids = [r[0] for r in db.execute("SELECT card_id FROM card_metadata_evidence WHERE evidence_id GLOB 'source-family-ledger:*'")]
                require(len(ids)==len(set(ids))==811,'retained source-family membership changed')
                for cid in ids:
                    require(family.context(db,cid) is not None,'retained family context missing')
                family_count = len(ids)
    chain_checks = []
    if a.phase == 'verify':
        target = 'ja:SV4A:349/190:holo'
        @runtime.catalog_request
        def verify_chain(db):
            chain_checks.extend(check_exact_printing_phrases(lambda payload: journey.replay(db, payload, revision=revision)))
            for query, expected in [
                ('ja shiny Pikachu', ['ja:SV4A:236/190:holo']),
                ('Japanese shiny Pikachu?', ['ja:SV4A:236/190:holo']),
                ('ja ピカチュウの色違い？', ['ja:SV4A:236/190:holo']),
                ('Japanese shiny Pikachu SV4A 236/190', ['ja:SV4A:236/190:holo']),
                ('ja shiny Pikachu SV4a', ['ja:SV4A:236/190:holo']),
                ('ja ピカチュウの色違い', ['ja:SV4A:236/190:holo']),
                ('en shiny Pikachu', ['en:SV04.5:131/091:holo']),
                ('shiny Pikachu English?', ['en:SV04.5:131/091:holo']),
                ('shiny Scyther SMA', ['en:SMA:SV1/094:standard']),
                ('shiny Scyther SMA SV04.5', []),
                ('ja not shiny Pikachu', []),
                ('en shiny ultra rare Pikachu', []),
            ]:
                result = core.catalog_search_internal(db, query, limit=12)
                require([c['card_id'] for c in result['cards']] == expected and result['total'] == len(expected),
                        'explorer lookup without a collector number differs: '+query)
                chain_checks.append({'query':query, 'card_ids':expected, 'total':len(expected)})
            require(not db.execute("SELECT 1 FROM discovery_card_facet WHERE card_id=? AND facet_type='dex_id' LIMIT 1", (target,)).fetchone(), 'actual target unexpectedly gained a fabricated dex facet')
            for query in ['ja Charizard ex SV4A 349/190', 'ja リザードンex SV4A 349/190', 'Charizard ex ja SV4A 349/190']:
                body = core.catalog_search_internal(db, query, limit=12)
                require([c['card_id'] for c in body['cards']] == [target] and body['total']==1, 'actual bilingual exact lookup failed: '+query)
                require(all(not c['display_allowed'] for c in body['cards']), 'lookup granted public display')
                chain_checks.append({'query':query,'card_ids':[target],'total':1})
            for query in ['ja Pikachu ex SV4A 349/190', 'ja Charizard V SV4A 349/190',
                          'ja Charizard ex SV4A 349/190 mystery', 'en Charizard ex SV4A 349/190',
                          'Charizard ex SV4A 349/190 SV2A 173/165']:
                body = core.catalog_search_internal(db, query, limit=12)
                require(body['total']==0, 'conflicting query returned an exact candidate: '+query)
                chain_checks.append({'query':query,'card_ids':[],'total':0})
            prior_payload={'turns':[{'type':'ask','question':'Recommend Japanese Pikachu cards'},
                                  {'type':'preferences','preferences':{'destination':'US','currency':'USD','budget_minor':10000,
                                      'collecting':{'preferred_releases':[{'language':'ja','set_code':'PMCG1'}]}}}], 'limit':5}
            prior=journey.replay(db,prior_payload,revision=revision)
            eligible=[c for c in prior['candidate_cards'] if not prior['card_selection_blockers'].get(c['card_id'])
                and db.execute("SELECT 1 FROM discovery_card_facet WHERE card_id=? AND facet_type='dex_id' AND value='25' LIMIT 1",(c['card_id'],)).fetchone()]
            require(prior['selection_allowed'] and eligible,'no selectable shown prior Pikachu target; do not bypass source identity guards')
            selected_id=eligible[0]['card_id']
            selected_payload={'turns':prior_payload['turns']+[{'type':'select','card_id':selected_id}], 'limit':5}
            selected=journey.replay(db,selected_payload,revision=revision)
            require(selected['status']=='catalog_target_selected' and selected['selected_catalog_target']['card_id']==selected_id
                and selected['target_intent']['card_id']==selected_id,'old target authority was not established')
            chain_checks.append({'kind':'prior_selected','payload':selected_payload,'chat':selected,'selected_card_id':selected_id})
            payload={'turns':selected_payload['turns']+[{'type':'ask','question':'Recommend Japanese Charizard ex SV4a 349/190'}], 'limit':5}
            chat=journey.replay(db,payload,revision=revision)
            require(chat['goal_question']==payload['turns'][-1]['question'] and [c['card_id'] for c in chat['candidate_cards']]==[target], 'actual multi-turn target switch failed')
            require(chat['discovery']['task']=='exact_coordinates' and chat['recommendation'] is None, 'primary exact chat entered soft recommendation fallback')
            require(chat['selected_catalog_target'] is None and chat['target_intent'] is None, 'previous target authority retained')
            require(chat['preferences']['destination']=='US' and chat['preferences']['budget_minor']==10000, 'durable explicit preferences lost')
            require(not chat['preferences'].get('collecting',{}).get('preferred_releases'), 'old release profile retained for exact printing lookup')
            require(chat['purchase_ready'] is False and chat['physical_copy_verified'] is False and chat['prices']==chat['live_offers']==[], 'chat gained marketplace authority')
            chain_checks.append({'kind':'multi_turn','payload':payload,'chat':chat,'withdrawn_card_id':selected_id})
            for question in ['Recommend Japanese Pikachu ex SV4A 349/190','Recommend Japanese Charizard V SV4A 349/190',
                             'Recommend Japanese Potion SV4A 349/190','Recommend Japanese Charizard mystery SV4A 349/190']:
                turns=[{'type':'ask','question':question}]
                followups=[None,
                    {'type':'preferences','preferences':{'collecting':{'preferred_dex_ids':[6],
                        'preferred_releases':[{'language':'ja','set_code':'SV4A'}]}}},
                    {'type':'refine','scope':{'language':'ja'}},
                    {'type':'inventory','owned_items':[]}]
                for followup in followups:
                    if followup is not None:turns.append(followup)
                    negative_payload={'turns':json.loads(json.dumps(turns)), 'limit':5}
                    negative=journey.replay(db,negative_payload,revision=revision)
                    require(negative['candidate_cards']==[] and negative['selected_catalog_target'] is None and negative['target_intent'] is None,
                        'conflicting exact recommendation regained a candidate after '+str(followup)+': '+question)
                    require(negative['discovery']['task']=='exact_coordinates' and negative['recommendation'] is None,
                        'conflicting exact goal reentered soft recommendation after '+str(followup)+': '+question)
                    require(negative['selection_allowed'] is False and negative['purchase_ready'] is False and negative['physical_copy_verified'] is False,
                        'conflicting recommendation retained selection or copy authority')
                    chain_checks.append({'kind':'negative_exact_chat','payload':negative_payload,'chat':negative,
                        'persistence_step':'initial' if followup is None else followup['type']})
            refine_cases=[
                ('coordinate_replies',[{'type':'ask','question':'Recommend Japanese Pikachu cards'},
                    {'type':'reply','text':'SV4A'},{'type':'reply','text':'349/190'},
                    {'type':'preferences','preferences':{'collecting':{'preferred_releases':[{'language':'ja','set_code':'SV4A'}]}}}],3),
                ('structured_coordinate_refine',[{'type':'ask','question':'Recommend Japanese Pikachu cards'},
                    {'type':'refine','scope':{'set_code':'SV4A','collector_number':'349/190'}},
                    {'type':'preferences','preferences':{'collecting':{'preferred_releases':[{'language':'ja','set_code':'SV4A'}]}}}],2)]
            for scenario,turns,first_prefix in refine_cases:
                for count in range(first_prefix,len(turns)+1):
                    refined_payload={'turns':json.loads(json.dumps(turns[:count])), 'limit':5}
                    refined=journey.replay(db,refined_payload,revision=revision)
                    require(refined['discovery']['task']=='exact_coordinates' and refined['recommendation'] is None,
                        'coordinate refinement reentered soft recommendation: '+scenario+' prefix '+str(count))
                    require(refined['candidate_cards']==[] and refined['selected_catalog_target'] is None and refined['target_intent'] is None,
                        'coordinate refinement substituted a different character: '+scenario+' prefix '+str(count))
                    require(refined['selection_allowed'] is False and refined['purchase_ready'] is False and refined['physical_copy_verified'] is False,
                        'coordinate conflict retained selection or copy authority: '+scenario)
                    chain_checks.append({'kind':'negative_exact_chat','scenario':scenario,'prefix_length':count,
                        'payload':refined_payload,'chat':refined,'persistence_step':turns[count-1]['type']})
        with closing(core.connect(a.db, readonly=True)) as db:
            with guarded_request(model,db):verify_chain(db)
        # Distinct in-memory synthetic catalog: never alters the accepted DB.
        import sqlite3
        with closing(sqlite3.connect(':memory:')) as db:
            db.row_factory=sqlite3.Row;core.init_db(db)
            seeds=[('en','MEW','001/165','Bulbasaur',1), ('en','BASE1','010/102','Mew',151),
                   ('en','SV4A','350/190','Mewtwo',150)]
            for lang,code,number,name,dex in seeds:
                core.import_cards(db,[dict(language=lang,set_code=code,collector_number=number,variant='normal',name=name,
                    provenance='synthetic:catalog-name-collision',rights_reference='synthetic:no-display',match_eligible=True)])
                db.execute('INSERT INTO card_facet VALUES (?,?,?,?,?)',(core.card_id(lang,code,number,'normal'),'dex_id',str(dex),
                    'synthetic:catalog-name-collision','synthetic:no-display'))
            for query in ['en Mew MEW 001/165','Mew SV4A 350/190']:
                body=core.catalog_search_internal(db,query,limit=12)
                require(body['total']==0,'set-name collision broadened a wrong name: '+query)
                chain_checks.append({'kind':'synthetic_name_collision','query':query,'total':0})
    http_results = []
    if a.phase == 'verify':
        start = time.monotonic()
        server = cli.create_server(str(a.db),'127.0.0.1',0,True,catalog_startup_deadline=20,
            catalog_artifact_dir=a.artifact,catalog_artifact_manifest=a.manifest,
            catalog_artifact_seal_sha256=sha(a.artifact/'seal.json'))
        http_startup_seconds = time.monotonic()-start
        allowed_port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        try:
            http_cases=[{'payload':{'turns':[{'type':'ask','question':sample['question']}],'limit':20},'expected':sample['chat']} for sample in representative]
            http_cases += [{'payload':row['payload'],'expected':row['chat'],'kind':row['kind']} for row in chain_checks if row.get('kind') in {'prior_selected','multi_turn','negative_exact_chat','exact_printing_phrase'}]
            for sample in http_cases:
                payload=sample['payload']
                connection=http.client.HTTPConnection('127.0.0.1',allowed_port,timeout=15)
                connection.request('POST','/collector-journey',canonical(payload),{'Content-Type':'application/json'})
                response=connection.getresponse()
                body=json.loads(response.read())
                require(response.status==200 and body==sample['expected'],'ordinary HTTP chat differs from measured exact runtime')
                if sample.get('kind') in {'multi_turn','negative_exact_chat'}:
                    require(body['discovery']['task']=='exact_coordinates' and body['recommendation'] is None, 'HTTP primary exact route entered soft fallback')
                if sample.get('kind')=='negative_exact_chat':
                    require(body['candidate_cards']==[] and body['target_intent'] is None and body['selection_allowed'] is False, 'HTTP persistent exact conflict regained authority')
                http_results.append({'route':'/collector-journey','question':payload['turns'][-1].get('question'),'status':200,'body_sha256':hashlib.sha256(canonical(body)).hexdigest()})
                connection.close()
            for sample in chain_checks:
                if sample.get('kind') is not None:continue
                query=sample['query']
                connection=http.client.HTTPConnection('127.0.0.1',allowed_port,timeout=15)
                path='/catalog-search?'+urllib.parse.urlencode({'q':query,'limit':12,'offset':0})
                connection.request('GET',path,headers={'Accept':'application/json'})
                response=connection.getresponse();body=json.loads(response.read())
                require(response.status==200 and body['query']==query and body['total']==sample['total']
                    and [c['card_id'] for c in body['cards']]==sample['card_ids'], 'actual strict HTTP catalog lookup differs: '+query)
                for card in body['cards']:
                    require(card['display_allowed'] in (False,0),'HTTP catalog lookup granted public display')
                    for flag in ['physical_printing_verified','price_comparable','automatic_offer_join_allowed']:
                        require(card.get(flag,False) is False, 'HTTP lookup upgraded '+flag)
                http_results.append({'route':'/catalog-search','query':query,'status':200,'card_ids':sample['card_ids'],
                    'total':body['total'],'body_sha256':hashlib.sha256(canonical(body)).hexdigest()})
                connection.close()
            retained=next(row for row in chain_checks if row.get('kind')=='prior_selected')
            stale_payload=dict(retained['payload'],expected_revision=old_revision)
            connection=http.client.HTTPConnection('127.0.0.1',allowed_port,timeout=15)
            connection.request('POST','/collector-journey',canonical(stale_payload),{'Content-Type':'application/json'})
            response=connection.getresponse();body=json.loads(response.read())
            require(response.status==400 and body=={'error':'catalog or journey policy changed; replay without the old revision and reconfirm the target'},
                'old persisted source revision did not fail closed for reconfirmation')
            http_results.append({'route':'/collector-journey','case':'old_catalog_revision_rejected','status':400,
                'old_revision':old_revision,'new_revision':revision,'prior_selected_card_id':retained['selected_card_id'],
                'body_sha256':hashlib.sha256(canonical(body)).hexdigest()})
            connection.close()
        finally:
            server.shutdown();server.server_close();thread.join(timeout=5)
    else:
        http_startup_seconds = None
    delta = None
    require(db_identity()==original_db_identity and sha(a.db)==database_sha,'qualification changed database bytes or identity')
    require(all(sha(a.package/name)==digest for name,digest in files.items()),'runtime source changed')
    require(network['external_attempts']==0,'external request attempted')
    result={'schema':'pokemon.catalog-chat-exact-runtime.v1','phase':a.phase,'passed':True,
        'database_sha256':database_sha,'catalog_revision':revision,'predecessor_catalog_revision':old_revision,'cases_sha256':a.cases_sha256,
        'all_case_count':len(cases),'direct_targets_present':sum(r['target_present'] for r in lookups),
        'direct_lookup_elapsed_seconds':direct_seconds,'direct_lookups':lookups,'representative':representative,
        'catalog_status':status,'retained_family_catalog_card':retained_family_card,
        'retained_source_family_memberships_validated':family_count,'source_family_capsule_sha256':cap_sha,
        'artifact_seal_sha256':sha(a.artifact/'seal.json'),'artifact_strict_load_seconds':load_seconds,
        'http_startup_seconds':http_startup_seconds,'http_results':http_results,'network':network,
        'chain_checks':chain_checks,'contract_sha256':a.contract_sha256,'native_call_signatures':native_signatures,
        'verification_uid':os.geteuid(),'verification_gid':os.getegid(),'protected_inputs_nonwritable':True,'database_identity_unchanged':True,
        'delta':delta,'database_unchanged':True,'new_card_ids':0,'new_concepts':0,'orders_enabled':False,'payments_enabled':False,
        'qualification_scope':'Exact current runtime, local read-only metadata and loopback HTTP; ordinary chat and direct lookup measured separately'}
    a.output.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
    print(json.dumps({k:result[k] for k in ('phase','passed','all_case_count','direct_targets_present','direct_lookup_elapsed_seconds','catalog_revision','network','delta')},ensure_ascii=False,indent=2))


if __name__=='__main__':
    main()
