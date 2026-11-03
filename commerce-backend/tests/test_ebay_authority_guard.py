"""Independent authority admission: synthetic records and intercepted I/O only."""
import copy
import json
import subprocess
import unittest
from urllib.parse import parse_qs, unquote, urlsplit

from pokemon_index.ebay_deletion_guard import (AUTHORITY_HEAD, AUTHORITY_SCHEMA, AUTHORITY_RECEIPTS,
    AUTHORITY_RECEIPT_SCHEMA, ROOT, GATE, FENCE,
    SharedDeletionGuard, QueueReader, DeletionGuardError, configure, backend_binding,
    authority_leaf_digest, identity_key_id)
from tests.ebay_guard_fixtures import Authority, Clock, KEY, capture


class WitnessedQueue:
    """Queue can be rolled back independently; witness is not in its rows."""
    bucket = 'synthetic-queue'
    authority_bucket = 'synthetic-authority'

    def __init__(self, key=KEY):
        self.queue, self.serial, self.head, self.head_reads = Authority(), 100, None, 0
        self.key = key
        for name in [GATE, FENCE]:
            self.queue.put(name, {**self.queue.rows[name]['value'], 'identityKeyId': identity_key_id(key)})
        self.receipts, self.receipt_reads = {}, []
        self.on_head_read = None
        self.on_receipt_read = None
        self.commit_head()

    def commit_head(self):
        stones = [(name, row['value']) for name, row in self.queue.rows.items() if name.startswith(ROOT)]
        digest = 0
        for name, value in stones:
            notification_id = name[len(ROOT):-5]
            digest ^= int(authority_leaf_digest(notification_id, value), 16)
            self.receipts.setdefault(notification_id, {'generation': '1', 'value': {
                'schema': AUTHORITY_RECEIPT_SCHEMA, 'receipt': {'id': notification_id, **copy.deepcopy(value),
                    'eventDate': '2026-11-02T00:00:00Z', 'receivedAt': 1900000000000}}})
        self.put_head({'schema': AUTHORITY_SCHEMA, 'identityKeyId': identity_key_id(self.key),
            'queueBinding': backend_binding(self.bucket), 'authorityBinding': backend_binding(self.authority_bucket),
            'count': len(stones), 'digest': f'{digest:064x}', 'state': 'stable', 'pending': None,
            'owner': None, 'leaseUntil': 0})

    def put_head(self, value):
        self.serial += 1
        self.head = {'generation': str(self.serial), 'value': copy.deepcopy(value)}

    def add(self, username, index=1, kind='username'):
        self.queue.add(username, index, kind)
        self.commit_head()

    def read(self, name, deadline): return self.queue.read(name, deadline)
    def list_page(self, prefix, cursor, deadline): return self.queue.list_page(prefix, cursor, deadline)

    def read_authority_head(self, deadline):
        self.head_reads += 1
        if self.on_head_read: self.on_head_read(self.head_reads)
        return copy.deepcopy(self.head)

    def read_authority_receipt(self, notification_id, deadline):
        self.receipt_reads.append(notification_id)
        if self.on_receipt_read: self.on_receipt_read(notification_id)
        return copy.deepcopy(self.receipts.get(notification_id))


class AuthorityAdmissionTests(unittest.TestCase):
    def setUp(self):
        self.backend, self.clock = WitnessedQueue(), Clock()
        self.guard = SharedDeletionGuard(self.backend, KEY, clock=self.clock, require_authority=True)
        self.binding = self.guard.bind_browse('synthetic-seller', capture())

    def test_empty_independent_head_allows_capture_and_snapshot_attests_head_generation(self):
        view = self.guard.snapshot()
        self.assertEqual(view.authority_generation, self.backend.head['generation'])
        self.assertEqual(self.guard.check(view, self.binding), 'allowed')
        self.assertEqual(self.backend.head_reads, 2)

    def test_complete_queue_proof_preserves_matching_and_unknown_alias_semantics(self):
        self.backend.add('other', 1)
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'unknown')
        self.backend.add('synthetic-seller', 2)
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'deleted')

    def test_whole_queue_values_rollback_with_new_generations_never_reopens_guard(self):
        before = copy.deepcopy(self.backend.queue.rows)
        self.backend.add('synthetic-seller')
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'deleted')
        witness = copy.deepcopy(self.backend.head)
        self.backend.queue.rows.clear()
        for name, row in before.items(): self.backend.queue.put(name, row['value'])
        self.assertEqual(self.backend.head, witness)
        self.assertTrue(all(self.backend.queue.rows[n]['generation'] != before[n]['generation'] for n in before))
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_authority_incomplete$'):
            self.guard.snapshot()
        replica = SharedDeletionGuard(self.backend, KEY, require_authority=True)
        with self.assertRaises(DeletionGuardError): replica.snapshot()

    def test_same_count_changed_identity_id_or_key_cannot_match_authority(self):
        self.backend.add('synthetic-seller')
        original = copy.deepcopy(self.backend.queue.rows)
        name = next(n for n in original if n.startswith(ROOT))
        for change in ['identity', 'notification_id', 'key']:
            self.backend.queue.rows = copy.deepcopy(original)
            if change == 'identity': self.backend.queue.rows[name]['value']['identities'] = ['f' * 64]
            elif change == 'key': self.backend.queue.rows[name]['value']['identityKeyId'] = 'f' * 64
            else: self.backend.queue.rows[ROOT + 'f' * 64 + '.json'] = self.backend.queue.rows.pop(name)
            with self.subTest(change=change), self.assertRaises(DeletionGuardError): self.guard.snapshot()

    def test_per_stone_membership_is_required_even_if_count_and_xor_match(self):
        self.backend.add('synthetic-seller')
        notification_id = next(iter(self.backend.receipts))
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'deleted')
        del self.backend.receipts[notification_id]
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_authority_receipt_unavailable$'):
            self.guard.snapshot()
        self.assertEqual(self.backend.receipt_reads, [notification_id, notification_id])

    def test_actual_node_257_row_balanced_replacement_collision_cannot_forge_membership(self):
        code = "console.log(JSON.stringify(require('./tests/helpers/ebay-authority-collision.cjs').balancedReplacementFixture()));"
        result = subprocess.run(['node', '--require', './tests/helpers/offline-network-guard.cjs', '-e', code],
            cwd='..', capture_output=True, text=True, check=True)
        fixture = json.loads(result.stdout)
        self.assertTrue(fixture['syntheticOnly'])
        self.assertEqual(len(fixture['original']), 257)
        self.assertTrue(fixture['changedIndices'])
        backend = WitnessedQueue(fixture['key'])
        stone = lambda row: {k: row[k] for k in ['identitySchema', 'identityKeyId', 'identities']}
        for row in fixture['original']: backend.queue.put(ROOT + row['id'] + '.json', stone(row))
        backend.commit_head()
        head = copy.deepcopy(backend.head)
        self.assertEqual({'count': head['value']['count'], 'digest': head['value']['digest']}, fixture['proof'])
        guard = SharedDeletionGuard(backend, fixture['key'], require_authority=True)
        guard.snapshot()
        aggregate = 0
        for row in fixture['forged']:
            backend.queue.put(ROOT + row['id'] + '.json', stone(row))
            aggregate ^= int(authority_leaf_digest(row['id'], stone(row)), 16)
        self.assertEqual(f'{aggregate:064x}', head['value']['digest'])
        self.assertEqual(backend.head, head)  # Independent authority was preserved.
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_authority_receipt_invalid$'):
            guard.snapshot()

    def test_independent_receipt_schema_times_and_exact_membership_fail_closed(self):
        self.backend.add('synthetic-seller')
        notification_id = next(iter(self.backend.receipts))
        original = copy.deepcopy(self.backend.receipts[notification_id])
        changes = [{}, {**original, 'generation': '0'}, {**original, 'extra': True},
            {**original, 'value': {**original['value'], 'schema': 'wrong'}}]
        for field, value in [('id', 'f' * 64), ('identityKeyId', 'f' * 64), ('identitySchema', 'legacy'),
                             ('identities', ['f' * 64]), ('receivedAt', False), ('receivedAt', -1),
                             ('receivedAt', 4102444800001), ('eventDate', 'bad'), ('eventDate', '2026-02-30T00:00:00Z')]:
            row = copy.deepcopy(original);row['value']['receipt'][field] = value;changes.append(row)
        row = copy.deepcopy(original);row['value']['receipt']['extra'] = True;changes.append(row)
        for row in changes:
            self.backend.receipts[notification_id] = row
            with self.subTest(row=row), self.assertRaises(DeletionGuardError): self.guard.snapshot()

    def test_missing_extra_or_duplicate_page_stones_fail_not_empty_success(self):
        self.backend.add('synthetic-seller')
        row = next(n for n in self.backend.queue.rows if n.startswith(ROOT))
        del self.backend.queue.rows[row]
        with self.assertRaises(DeletionGuardError): self.guard.snapshot()
        self.backend = WitnessedQueue();self.backend.queue.add('other')  # Queue-only extra record.
        with self.assertRaises(DeletionGuardError): SharedDeletionGuard(self.backend, KEY).snapshot()

    def test_head_absent_busy_wrong_binding_key_and_malformed_count_fail_closed(self):
        original = copy.deepcopy(self.backend.head)
        changes = [None, {}, {**original['value'], 'state': 'writing'},
            {**original['value'], 'queueBinding': 'f' * 64}, {**original['value'], 'authorityBinding': 'f' * 64},
            {**original['value'], 'identityKeyId': 'f' * 64}, {**original['value'], 'count': False},
            {**original['value'], 'count': -1}, {**original['value'], 'count': 1000001},
            {**original['value'], 'digest': 'f' * 64}, {**original['value'], 'pending': {}},
            {**original['value'], 'leaseUntil': False}, {**original['value'], 'extra': 1}]
        for value in changes:
            if value is None: self.backend.head = None
            else: self.backend.put_head(value)
            with self.subTest(value=value), self.assertRaises(DeletionGuardError): self.guard.snapshot()

    def test_changed_authority_after_last_queue_check_invalidates_scan(self):
        def change(call):
            if call == 2: self.backend.put_head(self.backend.head['value'])
        self.backend.on_head_read = change
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_authority_changed$'): self.guard.snapshot()

    def test_changed_head_body_even_if_invalid_backend_reuses_generation_fails_closed(self):
        def change(call):
            if call == 2: self.backend.head['value']['count'] = 1
        self.backend.on_head_read = change
        with self.assertRaises(DeletionGuardError): self.guard.snapshot()

    def test_authority_scan_deadline_and_record_bounds_fail_without_partial_view(self):
        def timeout(call):
            if call == 2: self.clock.value = 106
        self.backend.on_head_read = timeout
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_guard_timeout$'): self.guard.snapshot()
        self.backend = WitnessedQueue()
        for index in range(201): self.backend.queue.add('other-' + str(index), index=index, commit=False)
        self.backend.commit_head()
        with self.assertRaises(DeletionGuardError): SharedDeletionGuard(self.backend, KEY, max_records=200).snapshot()

    def test_receipt_scan_shares_total_deadline_and_never_issues_partial_snapshot(self):
        self.backend.add('synthetic-seller')
        self.backend.on_receipt_read = lambda _notification_id: setattr(self.clock, 'value', 106)
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_guard_timeout$'): self.guard.snapshot()
        self.assertEqual(len(self.guard._views), 0)

    def test_startup_scan_and_io_limits_are_bounded_before_any_read(self):
        for option, values in [('max_pages', [0, 11, True]), ('max_records', [0, 2001, True]),
                               ('io_seconds', [0, 11, True, float('nan'), float('inf')]),
                               ('require_authority', [None, 0, 1])]:
            for value in values:
                with self.subTest(option=option, value=value), self.assertRaises(DeletionGuardError):
                    SharedDeletionGuard(self.backend, KEY, **{option: value})
        self.assertEqual(self.backend.head_reads, 0)
        self.assertEqual(self.backend.receipt_reads, [])

    def test_paged_queue_and_reordering_identity_hashes_have_exact_order_independent_proof(self):
        for index in range(202): self.backend.queue.add('other-' + str(index), index=index, commit=False)
        self.backend.queue.add('synthetic-seller', index=203)
        self.backend.commit_head()
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'deleted')
        self.assertEqual(len([c for c in self.backend.queue.calls if c[0] == 'list']), 2)

    def test_config_requires_distinct_authority_and_never_initializes_any_control(self):
        env = {'EBAY_DELETION_STATE_GUARD_ENABLED': 'true', 'EBAY_DELETION_HASH_KEY': KEY,
               'EBAY_DELETION_QUEUE_BUCKET': self.backend.bucket}
        for authority in [None, '', self.backend.bucket, '../bucket', 'https://storage.invalid', 'UPPERCASE',
                          '---', '-synthetic', 'synthetic-',
                          'pivota-prod-pot-beta-state-388293626878']:
            e = {**env, **({'EBAY_DELETION_AUTHORITY_BUCKET': authority} if authority is not None else {})}
            with self.subTest(authority=authority), self.assertRaises(DeletionGuardError): configure(e, enabled=True)
        for setting in ['POKEMON_CREATOR_STATE_BUCKET', 'EBAY_DELETION_STATE_BUCKET']:
            with self.subTest(setting=setting), self.assertRaises(DeletionGuardError):
                configure({**env, 'EBAY_DELETION_AUTHORITY_BUCKET': self.backend.authority_bucket,
                           setting: self.backend.authority_bucket}, enabled=True)
        with self.assertRaises(DeletionGuardError):
            configure({**env, 'EBAY_DELETION_AUTHORITY_BUCKET': self.backend.authority_bucket}, enabled=True)
        guard = configure({**env, 'EBAY_DELETION_AUTHORITY_BUCKET': self.backend.authority_bucket}, enabled=True,
            reader_factory=lambda _bucket, **_options: self.backend)
        self.assertIsNotNone(guard._authority_reader)
        with self.assertRaises(DeletionGuardError): SharedDeletionGuard(Authority(), KEY, require_authority=True)
        with self.assertRaises(DeletionGuardError): SharedDeletionGuard(QueueReader(self.backend.bucket), KEY)

    def test_fixed_host_reader_routes_head_only_to_its_separate_configured_bucket(self):
        self.backend.add('synthetic-seller')
        calls = []
        def io(url, *, headers, timeout):
            calls.append((url, headers, timeout));parts = urlsplit(url)
            if parts.hostname == 'metadata.google.internal': return 200, {'access_token': 'synthetic-token', 'expires_in': 3600}
            self.assertEqual(parts.hostname, 'storage.googleapis.com')
            self.assertEqual(headers, {'Authorization': 'Bearer synthetic-token'})
            query = parse_qs(parts.query);bucket = parts.path.split('/')[4]
            if parts.path.endswith('/o'):
                return 200, {'items': [{'name': n} for n in self.backend.queue.rows if n.startswith(ROOT)]}
            name = unquote(parts.path.split('/o/', 1)[1])
            if bucket == self.backend.authority_bucket:
                if name == AUTHORITY_HEAD: row = self.backend.head
                else:
                    self.assertTrue(name.startswith(AUTHORITY_RECEIPTS));row = self.backend.receipts[name[len(AUTHORITY_RECEIPTS):-5]]
            else:
                self.assertEqual(bucket, self.backend.bucket);row = self.backend.queue.rows[name]
            if query.get('alt') == ['media']:
                self.assertEqual(query['generation'], [row['generation']]);return 200, copy.deepcopy(row['value'])
            return 200, {'generation': row['generation'], 'size': str(len(json.dumps(row['value']).encode()))}
        reader = QueueReader(self.backend.bucket, authority_bucket=self.backend.authority_bucket, io=io, clock=self.clock)
        guard = SharedDeletionGuard(reader, KEY, clock=self.clock, require_authority=True)
        self.assertEqual(guard.check(guard.snapshot(), guard.bind_browse('synthetic-seller', capture())), 'deleted')
        self.assertTrue(any(AUTHORITY_RECEIPTS.replace('/', '%2F') in call[0] for call in calls))
        for forbidden in [AUTHORITY_HEAD, 'ebay-deletion-authority/v1/receipts/' + 'a' * 64 + '.json']:
            with self.assertRaises(DeletionGuardError): reader.read(forbidden, 105)
        for invalid in ['../head', 'a' * 63, 'A' * 64, None]:
            with self.assertRaises(DeletionGuardError): reader.read_authority_receipt(invalid, 105)
        with self.assertRaises(DeletionGuardError): reader.list_page('ebay-deletion-authority/v1/receipts/', None, 105)
        self.assertEqual(sum('metadata.google.internal' in x[0] for x in calls), 1)
        self.assertTrue(all(0 < x[2] <= 1.5 for x in calls))

    def test_same_bucket_is_rejected_and_fixed_factory_binding_matches_actual_node(self):
        with self.assertRaises(DeletionGuardError): QueueReader('synthetic-queue', authority_bucket='synthetic-queue')
        code = "const b=require('./src/lib/pokemon/googleObjectBackend.cjs');console.log(b.getObjectBackendIdentity(b.createGoogleObjectBackend({bucket:process.argv[1]})).identitySha256);"
        result = subprocess.run(['node', '--require', './tests/helpers/offline-network-guard.cjs', '-e', code,
            self.backend.bucket], cwd='..', capture_output=True, text=True, check=True)
        self.assertEqual(result.stdout.strip(), backend_binding(self.backend.bucket))

    def test_actual_node_authority_proof_matches_python_canonical_leaf_and_xor(self):
        from pokemon_index.ebay_deletion_guard import identity_hash
        ids = sorted(identity_hash('synthetic-seller', KEY, kind) for kind in ['userId', 'username', 'eiasToken'])
        stone = {'identitySchema': 'pot.ebay-account-identities.v2', 'identityKeyId': identity_key_id(KEY), 'identities': ids}
        other = {**stone, 'identities': [ids[0]]}
        code = """const a=require('./src/lib/pokemon/ebayDeletionAuthority.cjs');
          const [stone,other]=JSON.parse(process.argv[2]),k=process.argv[1];
          console.log(JSON.stringify({leaf:a.leafHash('a'.repeat(64),stone,k),
            proof:a.proof([{id:'a'.repeat(64),...stone},{id:'b'.repeat(64),...other}],k)}));"""
        result = subprocess.run(['node', '--require', './tests/helpers/offline-network-guard.cjs', '-e', code,
            KEY, json.dumps([stone, other])], cwd='..', capture_output=True, text=True, check=True)
        document = json.loads(result.stdout)
        first, second = authority_leaf_digest('a' * 64, stone), authority_leaf_digest('b' * 64, other)
        self.assertEqual(document, {'leaf': first, 'proof': {'count': 2, 'digest': f'{int(first, 16) ^ int(second, 16):064x}'}})
        with self.assertRaises(DeletionGuardError): authority_leaf_digest('a' * 64, {**stone, 'identities': list(reversed(ids))})

    def test_actual_signed_receiver_authority_commit_then_whole_queue_rollback(self):
        code = r"""
const {Readable}=require('node:stream'),{generateKeyPairSync,sign}=require('node:crypto');
const {createReceiver,notification,identityKeyId,PATH}=require('./src/lib/pokemon/ebayDeletion.cjs');
const {GATE}=require('./src/lib/pokemon/ebayDeletionStore.cjs');
const {FENCE,stableFenceValue}=require('./src/lib/pokemon/ebayNotificationFence.cjs');
const {HEAD,RECEIPTS,createDeletionAuthority}=require('./src/lib/pokemon/ebayDeletionAuthority.cjs');
const {brandedMemory}=require('./tests/helpers/ebay-branded-memory.cjs');
(async()=>{
 const key=process.argv[1],q=brandedMemory('synthetic-queue',{endpoint:'https://storage.googleapis.com'}),
 a=brandedMemory('synthetic-authority',{endpoint:'https://storage.googleapis.com'}),now=()=>1900000000000;
 const witness=createDeletionAuthority({queue:q.backend,authority:a.backend,hashKey:key,now});
 await q.backend.write(GATE,{schema:'pot.ebay-restore-gate.v2',identityKeyId:identityKeyId(key),mode:'open'},'0');
 await q.backend.write(FENCE,stableFenceValue(key),'0');
 await a.backend.write(HEAD,witness.stableValue(),'0');const original=[...q.map],before=a.map.get(HEAD).generation;
 const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const raw=Buffer.from(JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION',schemaVersion:'1.0'},
 notification:{notificationId:'synthetic-authority-python-bridge',eventDate:'2026-11-02T00:00:00Z',publishDate:'2026-11-02T00:00:01Z',publishAttemptCount:1,data:{userId:'synthetic-immutable',username:'synthetic-seller'}}}));
 const signature=body=>Buffer.from(JSON.stringify({kid:'synthetic-ec',alg:'ecdsa',signature:sign('sha1',body,privateKey).toString('base64')})).toString('base64');
 let commits=0;
 const receive=createReceiver({config:{hashKey:key},backend:q.backend,getKey:async()=>publicKey,now,
 commitNotification:async n=>{commits++;return witness.accept(n,{deadline:1900000030000});}});
 async function request(sig){const req=Readable.from([raw]);Object.assign(req,{url:PATH,method:'POST',headers:{'content-type':'application/json','x-ebay-signature':sig},rawHeaders:['X-EBAY-SIGNATURE',sig]});let status;await receive(req,{writeHead:v=>{status=v;},end:()=>{}});return status;}
 if(await request(signature(Buffer.from('not the body')))!==412||commits!==0||a.map.get(HEAD).generation!==before||[...a.map.keys()].some(n=>n.startsWith(RECEIPTS)))throw Error('invalidsignaturecausedauthoritywrite');
 if(await request(signature(raw))!==204||commits!==1)throw Error('receipt_not_durable');
 console.log(JSON.stringify({rows:[...q.map],head:a.map.get(HEAD),receipts:[...a.map].filter(([n])=>n.startsWith(RECEIPTS)),original,invalid_signature_no_authority_writes:true}));
})().catch(()=>{process.stderr.write('synthetic_authority_bridge_failed');process.exitCode=1;});
"""
        result = subprocess.run(['node', '--require', './tests/helpers/offline-network-guard.cjs', '-e', code, KEY], cwd='..', capture_output=True, text=True, check=True)
        document = json.loads(result.stdout)
        self.assertTrue(document['invalid_signature_no_authority_writes'])
        self.assertNotIn('synthetic-seller', result.stdout)
        self.assertNotIn(KEY, result.stdout)
        self.backend.queue.rows = dict(document['rows']);self.backend.head = document['head']
        self.backend.receipts = {name[len(AUTHORITY_RECEIPTS):-5]: row for name, row in document['receipts']}
        self.assertEqual(self.guard.check(self.guard.snapshot(), self.binding), 'deleted')
        self.backend.queue.rows.clear()
        for name, row in document['original']: self.backend.queue.put(name, row['value'])
        with self.assertRaisesRegex(DeletionGuardError, '^ebay_deletion_authority_incomplete$'): self.guard.snapshot()


if __name__ == '__main__': unittest.main()
