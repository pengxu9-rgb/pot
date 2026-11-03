"""Read-only Firestore REST fixtures; no external connections or real data."""
import base64
import copy
import hashlib
import json
import time
import threading
from urllib.parse import urlsplit

from pokemon_index.ebay_deletion_guard import FIRESTORE_DATABASE, IDENTITY_SCHEMA, identity_hash, identity_key_id
from pokemon_index.ebay_firestore_guard import (CONTROL_PATH, CONTROL_SCHEMA, INDEX_ROOT, INDEX_SCHEMA,
    RECEIPT_ROOT, RECEIPT_SCHEMA, FirestoreReader, firestore_binding)
from tests.ebay_guard_fixtures import KEY

STAMP = '2026-11-04T00:00:00.000000001Z'


def encode_fields(fields):
    def value(item):
        if item is None: return {'nullValue': None}
        if isinstance(item, str): return {'stringValue': item}
        if type(item) is bool: return {'booleanValue': item}
        if type(item) is int: return {'integerValue': str(item)}
        if type(item) is list: return {'arrayValue': {'values': [value(v) for v in item]}}
        if type(item) is dict: return {'mapValue': {'fields': encode_fields(item)}}
        raise AssertionError('unsupported synthetic field')
    return {name: value(item) for name, item in fields.items()}


class FirestoreFixture:
    def __init__(self, key=KEY, *, history=0):
        self.key, self.serial, self.calls, self.documents = key, 0, [], {}
        self.transactions, self.closed = {}, []
        self.lock = threading.Lock()
        self.on_begin, self.on_batch, self.delay, self.fail_rollback = None, None, {}, False
        self.common = {'identitySchema': IDENTITY_SCHEMA, 'identityKeyId': identity_key_id(key), 'storeBinding': firestore_binding()}
        self.docs = {CONTROL_PATH: {'value': {'schema': CONTROL_SCHEMA, **self.common,
            'epoch': history, 'restoreEpoch': 0, 'mode': 'open'}, 'updateTime': STAMP}}

    def add(self, user_id='synthetic-immutable', username='synthetic-seller', *, identity=1):
        hashes = {'userId': identity_hash(user_id, self.key, 'userId')}
        if username is not None: hashes['username'] = identity_hash(username, self.key, 'username')
        receipt_id = hashlib.sha256(('synthetic-receipt-' + str(identity)).encode()).hexdigest()
        receipt = {'schema': RECEIPT_SCHEMA, **self.common, 'id': receipt_id, 'identityHashes': hashes,
            'eventDate': '2026-11-04T00:00:00Z', 'receivedAt': 1900000000000,
            'sequence': self.docs[CONTROL_PATH]['value']['epoch'] + 1}
        self.docs[RECEIPT_ROOT + receipt_id] = {'value': receipt, 'updateTime': STAMP}
        for kind, digest in hashes.items():
            self.docs[INDEX_ROOT + self.common['identityKeyId'] + '.' + kind + '.' + digest] = {'value': {
                'schema': INDEX_SCHEMA, **self.common, 'kind': kind, 'hash': digest,
                'userIdHash': hashes['userId'], 'receiptId': receipt_id}, 'updateTime': STAMP}
        self.docs[CONTROL_PATH]['value']['epoch'] += 1
        return receipt_id, hashes

    def reader(self): return FirestoreReader(self.key, io=self.io)

    def io(self, url, *, headers, timeout, method='GET', body=None):
        parsed = urlsplit(url)
        if parsed.hostname == 'metadata.google.internal':
            assert method == 'GET' and body is None
            return 200, {'access_token': 'synthetic-firestore-token', 'expires_in': 3600}
        assert parsed.hostname == 'firestore.googleapis.com' and parsed.path.startswith('/v1/' + FIRESTORE_DATABASE + '/documents:')
        assert method == 'POST' and headers == {'Authorization': 'Bearer synthetic-firestore-token', 'Content-Type': 'application/json'}
        action, data = parsed.path.rsplit(':', 1)[1], json.loads(body)
        self.calls.append((action, copy.deepcopy(data)))
        time.sleep(self.delay.get(action, 0))
        if action == 'beginTransaction':
            assert data == {'options': {'readOnly': {}}}
            with self.lock:
                self.serial += 1
                token = base64.b64encode(('synthetic-readonly-' + str(self.serial)).encode()).decode()
                self.transactions[token] = copy.deepcopy(self.docs)
            if self.on_begin: self.on_begin()
            return 200, {'transaction': token}
        token = data['transaction']
        assert token in self.transactions
        if action == 'rollback':
            if self.fail_rollback: return 503, {}
            self.closed.append(token);del self.transactions[token]
            return 200, {}
        assert action == 'batchGet' and len(data['documents']) <= 50
        rows = []
        for name in data['documents']:
            prefix = FIRESTORE_DATABASE + '/documents/'
            assert name.startswith(prefix)
            path = name[len(prefix):]
            self.documents.setdefault(token, []).append(path)
            row = self.transactions[token].get(path)
            rows.append({'found': {'name': name, 'fields': encode_fields(row['value']), 'createTime': row['updateTime'], 'updateTime': row['updateTime']},
                'readTime': STAMP, 'transaction': token} if row is not None else {'missing': name, 'readTime': STAMP, 'transaction': token})
        if self.on_batch: rows = self.on_batch(rows, data)
        return 200, list(reversed(rows))
