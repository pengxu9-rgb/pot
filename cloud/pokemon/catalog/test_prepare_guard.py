"""Bounded local guard checks; no database opened and no build executed."""
import hashlib,importlib.util,json
from pathlib import Path
import shutil,tempfile,unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('prepare_catalog_delta',ROOT/'prepare_catalog_delta.py')
p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p)


class GuardTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='catalog-guard-');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.base=self.root/'baseline';self.candidate=self.root/'candidate'
        # Test only the sealing controls with synthetic bytes. No private data,
        # prior local output directory or actual image is required in CI.
        names=p.runtime_names(ROOT.parents[2]/'catalog-backend/pokemon_index/collector_journey.py')
        for name in names:
            f=self.base/'pokemon_index'/name;f.parent.mkdir(parents=True,exist_ok=True);f.write_text('# synthetic guard fixture\n')
        (self.base/'pokemon_index/collector_journey.py').write_text('RUNTIME_SOURCES = '+repr(names)+'\n')
        self.cases=self.root/'cases.jsonl';self.cases.write_text('{"synthetic":true}\n')
        cases_sha=p.sha(self.cases);database_sha='a'*64
        capsule={'schema':'pokemon.source-card-family-admission-capsule.v1','database_sha256':database_sha,'active_count':811,'capture_count':811,'active_root':'b'*64,'capture_root':'c'*64,'source_policy_sha256':'d'*64}
        (self.base/p.CAPSULE).write_bytes(p.canonical(capsule))
        files={'pokemon_index/'+name:p.sha(self.base/'pokemon_index'/name) for name in names}
        (self.base/'runtime-roster.json').write_text(json.dumps({'source_files':files}))
        manifest={'candidate_database_sha256':database_sha,'inputs':{'lookup-cases.jsonl':{'sha256':cases_sha}}}
        (self.base/'catalog-build-manifest.json').write_bytes(p.canonical(manifest))
        (self.base/'catalog-read-model').mkdir()
        (self.base/'catalog-read-model/seal.json').write_text(json.dumps({'canonical_revision':'6014c4e4d9028a753d3ee9b7c5a14ed41f5d3435b48ad5020fb5d0610d7bd746'}))
        pins={'DB_SHA':database_sha,'CASES_SHA':cases_sha,'MANIFEST_SHA':p.sha(self.base/'catalog-build-manifest.json'),'BASE_ROSTER_SHA':hashlib.sha256(p.canonical(files)).hexdigest(),'BASE_CAPSULE_SHA':p.sha(self.base/p.CAPSULE)}
        for key,value in pins.items():
            guard=patch.object(p,key,value);guard.start();self.addCleanup(guard.stop)
        shutil.copytree(self.base/'pokemon_index',self.candidate/'pokemon_index')
        for name in p.CODE_DELTA:
            f=self.candidate/name;f.write_bytes(f.read_bytes()+b'\n# synthetic preparation test only\n')
    def prepare(self,**kw):
        return p.prepare(self.base,self.candidate,kw.get('cases',self.cases),kw.get('manifest',self.base/'catalog-build-manifest.json'),self.root/'context')
    def test_preserves_exact_data_and_all_unchanged_sources(self):
        result=self.prepare();contract=json.loads((self.root/'context/payload/contract.json').read_bytes())
        self.assertEqual(set(result['modified_source_files']),p.CODE_DELTA|{p.CAPSULE})
        self.assertFalse(result['deployment_performed']);self.assertEqual(result['qualification'],'NOT_RUN')
        self.assertEqual(contract['database_sha256'],p.DB_SHA)
        self.assertEqual(contract['capsule_unchanged_fields']['active_count'],811)
        self.assertEqual(len(contract['source_files']),69)
    def test_rejects_extra_runtime_change(self):
        f=self.candidate/'pokemon_index/schema.sql';f.write_bytes(f.read_bytes()+b'\n-- unapproved mutation\n')
        with self.assertRaisesRegex(ValueError,'only the reviewed'):self.prepare()
    def test_rejects_roster_order_change(self):
        f=self.candidate/'pokemon_index/collector_journey.py';text=f.read_text();names=p.runtime_names(f)
        f.write_text(text.replace(repr(names),repr(tuple(reversed(names)))))
        with self.assertRaisesRegex(ValueError,'roster/order'):self.prepare()
    def test_rejects_capsule_scope_change(self):
        f=self.candidate/p.CAPSULE;value=json.loads(f.read_text());value['active_count']=810;f.write_text(json.dumps(value))
        with self.assertRaisesRegex(ValueError,'family evidence'):self.prepare()
    def test_rejects_lookup_case_change(self):
        f=self.root/'changed-cases.jsonl';f.write_bytes(self.cases.read_bytes()+b'\n')
        with self.assertRaisesRegex(ValueError,'lookup cases'):self.prepare(cases=f)
    def test_rejects_database_pin_change(self):
        f=self.root/'manifest.json';value=json.loads((self.base/'catalog-build-manifest.json').read_text());value['candidate_database_sha256']='e'*64;f.write_text(json.dumps(value))
        with self.assertRaisesRegex(ValueError,'current manifest'):self.prepare(manifest=f)


if __name__=='__main__':unittest.main(verbosity=2)
