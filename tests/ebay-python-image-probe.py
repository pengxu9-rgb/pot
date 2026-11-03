"""Offline synthetic probe for Python/CJS modules packaged in a full Pot image.

Intended invocation after an independently approved image build:
  docker run --rm -i --pull=never --network none --entrypoint python3 IMAGE -B - < THIS_FILE
This file does not build an image, deploy, read secrets, or call a provider API.
"""
import argparse
import copy
import hashlib
import json
from pathlib import Path
import socket
import subprocess
import sys


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--backend-root', type=Path, default=Path('/app/commerce-backend'))
    parser.add_argument('--node-authority', type=Path, default=Path('/app/creator/src/lib/pokemon/ebayDeletionAuthority.cjs'))
    parser.add_argument('--node-firestore', type=Path, default=Path('/app/creator/src/lib/pokemon/ebayFirestoreDeletion.cjs'))
    args = parser.parse_args()
    attempts = []
    def deny(*_args, **_kwargs):
        attempts.append(True)
        raise RuntimeError('packaged_probe_external_network_denied')
    socket.socket.connect = deny
    socket.socket.connect_ex = deny
    socket.getaddrinfo = deny
    sys.path.insert(0, str(args.backend_root.resolve()))
    from pokemon_index.ebay_deletion_guard import (AUTHORITY_HEAD, AUTHORITY_SCHEMA, AUTHORITY_RECEIPT_SCHEMA,
        GATE, FENCE, ROOT, IDENTITY_SCHEMA, DeletionGuardError, SharedDeletionGuard, authority_leaf_digest,
        backend_binding, identity_hash, identity_key_id, configure, FIRESTORE_DATABASE)
    from pokemon_index.ebay_firestore_guard import IndexedDeletionGuard, firestore_binding
    key = 'synthetic-packaged-deletion-probe-key-000000'
    key_id = identity_key_id(key)
    capture = {'source': 'ebay_us', 'native_id': 'v1|123456789012|0', 'url': 'https://www.ebay.com/itm/123456789012',
        'seller_native_id': 'synthetic-packaged-seller', 'observed_at': '2026-11-04T00:00:00Z'}

    class Storage:
        bucket, authority_bucket = 'synthetic-packaged-queue', 'synthetic-packaged-authority'
        def __init__(self):
            self.serial, self.rows, self.receipts = 1, {}, {}
            self.put(GATE, {'schema': 'pot.ebay-restore-gate.v2', 'identityKeyId': key_id, 'mode': 'open'})
            self.put(FENCE, {'schema': 'pot.ebay-notification-fence.v1', 'identityKeyId': key_id,
                'state': 'stable', 'pending': None, 'owner': None, 'leaseUntil': 0})
            self.commit()
        def put(self, name, value):
            self.serial += 1
            self.rows[name] = {'generation': str(self.serial), 'value': copy.deepcopy(value)}
        def add(self, index):
            notification_id = f'{index:064x}'
            stone = {'identitySchema': IDENTITY_SCHEMA, 'identityKeyId': key_id,
                'identities': [identity_hash('synthetic-packaged-seller', key)]}
            self.put(ROOT + notification_id + '.json', stone)
            self.receipts[notification_id] = {'generation': '1', 'value': {'schema': AUTHORITY_RECEIPT_SCHEMA,
                'receipt': {'id': notification_id, **stone, 'eventDate': '2026-11-04T00:00:00Z', 'receivedAt': 1900000000000}}}
            return notification_id, stone
        def commit(self):
            names = [name for name in self.rows if name.startswith(ROOT)]
            digest = 0
            for name in names:
                digest ^= int(authority_leaf_digest(name[len(ROOT):-5], self.rows[name]['value']), 16)
            self.serial += 1
            self.head = {'generation': str(self.serial), 'value': {'schema': AUTHORITY_SCHEMA,
                'identityKeyId': key_id, 'queueBinding': backend_binding(self.bucket),
                'authorityBinding': backend_binding(self.authority_bucket), 'count': len(names), 'digest': f'{digest:064x}',
                'state': 'stable', 'pending': None, 'owner': None, 'leaseUntil': 0}}
        def read(self, name, _deadline): return copy.deepcopy(self.rows.get(name))
        def read_authority_head(self, _deadline): return copy.deepcopy(self.head)
        def read_authority_receipt(self, notification_id, _deadline): return copy.deepcopy(self.receipts.get(notification_id))
        def list_page(self, prefix, cursor, _deadline):
            names = sorted(n for n in self.rows if n.startswith(prefix) and (cursor is None or n > cursor))
            return {'names': names[:200], 'cursor': names[199] if len(names) > 200 else None}

    checks = []
    storage = Storage()
    guard = SharedDeletionGuard(storage, key, require_authority=True)
    binding = guard.bind_browse('synthetic-packaged-seller', capture)
    assert guard.check(guard.snapshot(), binding) == 'allowed'
    checks.append('packaged_python_empty_history')
    original = copy.deepcopy(storage.rows)
    notification_id, stone = storage.add(1)
    storage.commit()
    assert guard.check(guard.snapshot(), binding) == 'deleted'
    checks.append('packaged_python_independent_receipt_suppresses')
    code = "const a=require(process.argv[1]);console.log(a.leafHash(process.argv[2],JSON.parse(process.argv[3]),process.argv[4]));"
    leaf = subprocess.check_output(['node', '-e', code, str(args.node_authority.resolve()), notification_id,
        json.dumps(stone), key], text=True).strip()
    assert leaf == authority_leaf_digest(notification_id, stone)
    checks.append('packaged_python_node_canonical_leaf')
    storage.rows.clear()
    for name, row in original.items(): storage.put(name, row['value'])
    try:
        guard.snapshot()
        raise AssertionError('whole_queue_rollback_was_allowed')
    except DeletionGuardError:
        checks.append('packaged_python_whole_queue_new_generation_rollback_blocked')
    storage.add(1)
    storage.commit()
    del storage.receipts[notification_id]
    try:
        guard.snapshot()
        raise AssertionError('missing_independent_receipt_was_allowed')
    except DeletionGuardError:
        checks.append('packaged_python_missing_receipt_blocked')
    class IndexedFixture:
        deleted = set()
        def lookup(self, queries, _deadline):
            assert len(queries) <= 3 and all(row['kind'] == 'userId' for row in queries)
            common = {'identityKeyId': key_id, 'storeBinding': firestore_binding()}
            control = {'schema': 'pot.ebay-firestore-control.v1', 'identitySchema': IDENTITY_SCHEMA,
                **common, 'epoch': 150000, 'restoreEpoch': 0, 'mode': 'open'}
            matches = [{'kind': 'userId', 'hash': row['hash'], 'userIdHash': row['hash'], 'receiptId': 'a' * 64}
                for row in queries if row['hash'] in self.deleted]
            return {'control': {'value': control, 'updateTime': '2026-11-04T00:00:00Z'},
                'proof': {**common, 'controlUpdateTime': '2026-11-04T00:00:00Z', 'epoch': 150000, 'restoreEpoch': 0, 'mode': 'open'},
                'matches': matches, 'deleted': [{'kind': row['kind'], 'hash': row['hash']} for row in matches], 'hasHistory': True}
    indexed_fixture = IndexedFixture()
    indexed = IndexedDeletionGuard(indexed_fixture, key)
    immutable = indexed.bind_browse('synthetic-packaged-seller', capture, user_id='synthetic-packaged-immutable')
    weak = indexed.bind_browse('synthetic-packaged-seller', capture)
    assert indexed.check(indexed.snapshot(), immutable) == 'allowed'
    indexed_fixture.deleted.add(identity_hash('synthetic-packaged-immutable', key, 'userId'))
    view = indexed.snapshot()
    assert indexed.check(view, immutable) == 'deleted' and indexed.check(view, weak) == 'unknown'
    checks.append('packaged_indexed_immutable_candidate_without_lifetime_scan')
    configured = configure({'EBAY_DELETION_STATE_GUARD_ENABLED': 'true', 'EBAY_DELETION_HASH_KEY': key,
        'EBAY_DELETION_AUTHORITY_DRIVER': 'firestore', 'EBAY_DELETION_FIRESTORE_DATABASE': FIRESTORE_DATABASE,
        'EBAY_DELETION_QUEUE_BUCKET': 'synthetic-packaged-queue'}, enabled=True)
    assert type(configured) is IndexedDeletionGuard and configured.reader._token is None and configured.backend._token is None
    checks.append('packaged_indexed_runtime_configuration_no_io')
    fs_code = "console.log(require(process.argv[1]).storeBinding(process.argv[2]));"
    node_binding = subprocess.check_output(['node', '-e', fs_code, str(args.node_firestore.resolve()), FIRESTORE_DATABASE], text=True).strip()
    assert node_binding == firestore_binding()
    checks.append('packaged_python_node_firestore_store_binding')
    assert not attempts
    module_file = args.backend_root / 'pokemon_index/ebay_deletion_guard.py'
    print(json.dumps({'passed': True, 'synthetic_only': True, 'checks': checks,
        'python': sys.version.split()[0], 'external_network_attempts': len(attempts),
        'python_guard_sha256': hashlib.sha256(module_file.read_bytes()).hexdigest(),
        'python_indexed_guard_sha256': hashlib.sha256((args.backend_root / 'pokemon_index/ebay_firestore_guard.py').read_bytes()).hexdigest(),
        'node_authority_sha256': hashlib.sha256(args.node_authority.read_bytes()).hexdigest(),
        'node_firestore_sha256': hashlib.sha256(args.node_firestore.read_bytes()).hexdigest()}))


if __name__ == '__main__': main()
